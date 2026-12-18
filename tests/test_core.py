"""Unit tests for the core pipeline functions. Run: python tests/test_core.py
(plain asserts, no pytest needed; runs on the laptop and on the cluster)."""
import os
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
from arsim import eeg as E  # noqa: E402
from arsim import labels as L  # noqa: E402
from arsim import motion as M  # noqa: E402
from arsim import risk as R  # noqa: E402


def test_split_disjoint_and_complete():
    subs = [f"SA{i:02d}" for i in range(1, 24)] + [f"SE{i:02d}" for i in range(1, 16)]
    fallers = {s for s in subs if s.startswith("SA")} | {"SE06"}
    sp = L.split_participants(subs, fallers, seed=1, force_test=["SE06"])
    allp = sp["train"] + sp["val"] + sp["test"]
    assert sorted(allp) == sorted(subs) and len(allp) == len(set(allp))
    assert "SE06" in sp["test"]
    assert sp == L.split_participants(subs, fallers, seed=1, force_test=["SE06"])  # deterministic


def test_window_labels():
    assert L.window_label("ordinary", 5.0, float("nan")) == "ordinary"
    assert L.window_label("fall", 9.5, 10.0) == "fall"
    assert L.window_label("fall", 12.0, 10.0) == "fall"
    assert L.window_label("fall", 5.0, 10.0) == "excluded"
    assert L.window_label("near_fall", 13.5, 10.0) == "excluded"


def test_filters_remove_mains_and_keep_alpha():
    fs = 500.0
    t = np.arange(0, 20, 1 / fs)
    x = 10 * np.sin(2 * np.pi * 10 * t) + 20 * np.sin(2 * np.pi * 60 * t) + 30 * np.sin(2 * np.pi * 0.2 * t)
    y = E.notch(E.bandpass(x, fs), fs)
    f, p0 = E.psd(x, fs)
    _, p1 = E.psd(y, fs)
    i10, i60 = np.argmin(abs(f - 10)), np.argmin(abs(f - 60))
    assert p1[i60] < 1e-3 * p0[i60]
    assert 0.8 < p1[i10] / p0[i10] < 1.2


def test_eog_regression_removes_blinks():
    fs = 160.0
    rng = np.random.default_rng(0)
    t = np.arange(0, 30, 1 / fs)
    blink = sum(150 * np.exp(-0.5 * ((t - b) / 0.07) ** 2) for b in (3, 8, 14, 21, 27))
    base7, base8 = rng.normal(0, 5, len(t)), rng.normal(0, 5, len(t))
    pp = E.preprocess(base7 + blink, base8 + 1.1 * blink, fs)
    assert len(pp["blink_times"]) == 5
    c7 = pp["stages"]["clean"][0]
    m = np.abs(t - 8) < 0.2
    assert np.max(np.abs(c7[m])) < 0.4 * np.max(np.abs(pp["stages"]["filtered"][0][m]))


def test_imu_features_still_and_fall():
    fs = 200.0
    n = int(4 * fs)
    acc = np.tile([0.0, 0.0, 1.0], (n, 1))
    f = M.imu_window_features(acc, np.zeros((n, 3)), fs, g_ref=np.array([0, 0, 1.0]))
    assert abs(f["svm_max"] - 1) < 1e-6 and f["freefall_frac"] == 0 and f["lean_from_ref"] < 0.05
    acc2 = acc.copy()
    acc2[300:360] = [0, 0, 0.2]  # free fall
    acc2[360:370] = [0, 0, 4.0]  # impact
    f2 = M.imu_window_features(acc2, np.zeros((n, 3)), fs)
    assert f2["svm_max"] >= 4.0 - 1e-6 and f2["freefall_frac"] > 0.05


def test_estimate_lag_recovers_shift():
    fs = 200.0
    t = np.arange(0, 10, 1 / fs)
    sig = np.exp(-0.5 * ((t - 4) / 0.3) ** 2) - np.exp(-0.5 * ((t - 6) / 0.2) ** 2)
    lag, _ = M.estimate_lag(t + 0.05, sig, t, sig)
    assert abs(lag - 0.05) < 0.003


def test_levels_sustain_and_act_gate():
    thr = dict(monitor=0.3, alert=0.5, act=0.8)
    risk = np.array([0.1, 0.6, 0.2, 0.6, 0.6, 0.9, 0.9])
    inst = np.array([0, 0, 0, 0, 0, 0, 1], bool)
    lvl, care = R.levels(risk, inst, thr)
    assert list(lvl) == [0, 1, 0, 1, 2, 2, 3]  # one tick above Alert is not sustained
    assert not care.any()
    assert R.classify_timing(9.0, 10.0)[0] == "before" and R.classify_timing(11.0, 10.0)[0] == "after"


def _launcher_inputs(roll_rate, lat, fwd, level=2, assist=1):
    t_imu = np.arange(0, 3, 1 / 200.0)
    t_cam = np.arange(0, 3, 1 / 30.0)
    t_ticks = np.array([0.0, 1.0, 2.0])
    cfg = dict(fast_trigger=dict(roll_rate_dps=60.0, hold_s=0.1, camera_side_lean_deg=20.0), latch_delay_s=0.02, deploy_s=0.5)
    rr = np.where(t_imu > 1.5, roll_rate, 0.0)
    la = np.where(t_cam > 1.5, lat, 0.0)
    fw = np.where(t_cam > 1.5, fwd, 4.0)
    return (t_imu, rr, t_cam, la, fw, t_ticks, np.full(3, level), np.full(3, assist), cfg)


def test_launcher_rules():
    # sideways fall to the right (positive roll rate, camera lean toward -y): launches on the right
    out = R.launcher(*_launcher_inputs(100.0, -30.0, 5.0))
    assert out["side"] == "right" and 1.6 <= out["trigger_s"] < 1.7
    assert abs(out["in_place_s"] - (out["trigger_s"] + 0.52)) < 1e-9
    # mirror: left
    assert R.launcher(*_launcher_inputs(-100.0, 30.0, 5.0))["side"] == "left"
    # forward fall (forward lean larger than sideways lean): cue only, no launch
    assert R.launcher(*_launcher_inputs(100.0, -25.0, 50.0))["trigger_s"] is None
    # camera lean on the other side from the roll rate: no launch
    assert R.launcher(*_launcher_inputs(100.0, 30.0, 5.0))["trigger_s"] is None
    # not armed (level below Alert), or assist mode off: no launch
    assert R.launcher(*_launcher_inputs(100.0, -30.0, 5.0, level=1))["trigger_s"] is None
    off = R.launcher(*_launcher_inputs(100.0, -30.0, 5.0, assist=0))
    assert off["trigger_s"] is None and sum(off["armed"]) == 0
    # landing zone blocked: no launch
    args = _launcher_inputs(100.0, -30.0, 5.0)
    assert R.launcher(*args, zone_clear=False)["trigger_s"] is None
    # roll rate too brief (shorter than the hold): no launch
    t_imu, rr, *rest = args
    rr = np.where((t_imu > 1.5) & (t_imu < 1.55), 100.0, 0.0)
    assert R.launcher(t_imu, rr, *rest)["trigger_s"] is None


def test_v2_helpers():
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
    import train_v2 as V
    s = np.array([0.1, 0.9, 0.2, 0.9, 0.9, 0.9, 0.1])
    assert V.fires(s, 0.5, 2).tolist() == [False, False, False, False, True, True, False]
    assert V.fires(s, 0.5, 1).sum() == 4
    lo, hi = V.poisson_ci(0, 10.0)
    assert lo == 0.0 and abs(hi - 0.3689) < 1e-3          # 3.689 / 10 h
    lo, hi = V.poisson_ci(6, 2.838)
    assert lo < 6 / 2.838 < hi
    a, b = V.wilson_ci(27, 30)
    assert a < 0.9 < b
    X = np.array([[1.0], [3.0], [10.0], [4.0]])
    te = np.array([5.0, 6.0, 5.0, 7.0], np.float32)
    tid = np.array([0, 0, 1, 0])
    C = V.context(X, te, tid, 1.0)
    assert C[:, 1].tolist() == [0.0, 2.0, 0.0, 1.0]   # change since the window 1 s earlier, same trial only


def test_upfall_helpers():
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
    import train_upfall as U
    te = np.arange(1.0, 3.0, 0.25)
    s = np.array([0.1, 0.9, 0.9, 0.9, 0.2, 0.9, 0.9, 0.1])
    assert U.alert_onsets(te, s, 0.5, 2).tolist() == [1.5, 2.5]          # two episodes, each after 2 windows
    t = np.arange(0, 3.0, 0.05)
    tag = np.where((t >= 1.0) & (t < 1.6), 4, 7)
    acc = np.zeros((len(t), 3)); acc[:, 2] = 1.0; acc[np.argmin(np.abs(t - 1.8)), 2] = 4.0
    ev = U.trial_events(t, tag, acc, 4)
    assert abs(ev["onset_s"] - 1.0) < 1e-9 and abs(ev["impact_s"] - 1.8) < 1e-9
    assert U.trial_events(t, tag, acc, 6) is None                          # everyday activity: no fall events
    # threshold: everyday trial 0 (1 h) has one high run at 0.8; the fall trial 1 peaks at 0.9
    series = {0: (te, np.array([0.1, 0.8, 0.8, 0.1, 0.1, 0.1, 0.1, 0.1])), 1: (te, s)}
    act, dur, events = {0: 6, 1: 4}, {0: 3600.0, 1: 10.0}, {1: dict(onset_s=1.0, impact_s=2.0)}
    thr, _ = U.tune_threshold(series, 2, act, events, dur, 0.5)
    assert thr > 0.8                                                        # 0 false prompts per hour <= 0.5
    d = U.decide(series, thr, 2, act, events, dur)
    assert d["false_prompts"] == 0 and d["detected"] == {1: True}
    c = U.camera_features(np.array([[1.0, 5.0], [3.0, 2.0]]))
    assert c["cam1_max"] == 3.0 and c["cam2_delta"] == -3.0


def test_v3_helpers():
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
    import prep_v3 as P
    import train_v3 as W
    fs = 200.0
    n = 200
    th = np.radians(np.linspace(0, 30, n))                       # tilt 30 deg about the sensor x axis
    acc = np.column_stack([np.zeros(n), np.sin(th), np.cos(th)])
    gyro = np.column_stack([np.full(n, 30.0), np.zeros(n), np.zeros(n)])
    f = P.signed_features(acc, gyro, fs)
    assert f["dg_y"] > 0.3 and abs(f["dg_x"]) < 1e-9              # the tilt shows up, signed, on the right axis
    assert abs(f["rot_x"] - 30.0) < 1e-6 and f["wpk_x"] == 30.0
    f2 = P.signed_features(acc * [1, -1, 1], -gyro, fs)          # mirror image: signs flip
    assert f2["dg_y"] < -0.3 and f2["rot_x"] < 0
    te = np.array([1.0, 1.1, 1.2, 1.3, 5.0, 5.1])
    tid = np.array([0, 0, 0, 0, 1, 1])
    idx, y, tr, off = W.offset_samples(te, tid, {0: "lateral", 1: "forward"}, {0: 1.3, 1: 5.1}, [-0.2, 0.0, -1.0], 0.051)
    assert sorted(zip(tr.tolist(), off.tolist(), idx.tolist())) == [(0, -0.2, 1), (0, 0.0, 3), (1, 0.0, 5)]
    m = W.direction_metrics(np.array([0, 2, 2, 1]), np.array([0, 2, 0, 1]), np.array(["a", "a", "b", "b"]), 0, 20, 0)
    assert m["accuracy"] == 0.75 and m["lateral_precision"] == 1.0 and m["lateral_recall"] == 0.5
    assert m["majority_baseline_accuracy"] == 0.25 and m["lateral_vs_not_accuracy"] == 0.75


def test_v4_helpers():
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
    import train_v4 as V4
    # windows every 0.1 s in two trials; the 1 s lag must find the window ten steps back, never itself
    te = np.concatenate([np.round(np.arange(1.0, 3.01, 0.1), 3), np.round(np.arange(1.0, 1.51, 0.1), 3)])
    tid = np.array([0] * 21 + [1] * 6)
    prev = V4.lag_index(te, tid, 1.0)
    assert prev[10] == 0 and prev[20] == 10 and (prev[:10] == -1).all() and (prev[21:] == -1).all()
    X = np.column_stack([te * 2, te]).astype(np.float32)
    names = ["svm_mean", "g0_x"]                                  # one orientation-free, one signed column
    M = V4.feature_matrix(X, names, te, tid, "base+signed+context", 1.0)
    assert M.shape == (27, 4) and np.isnan(M[:10, 2:]).all()
    assert np.allclose(M[10:21, 2:], [2.0, 1.0])                  # change over one second, not zero
    per = [dict(falls=[dict(pre_impact=True, lead_s=0.3, any=True, early=False),
                       dict(pre_impact=False, lead_s=None, any=True, early=False)], false_triggers=1, hours=0.5),
           dict(falls=[dict(pre_impact=True, lead_s=0.1, any=True, early=True)], false_triggers=0, hours=1.5)]
    r = V4.pool_triggers(per, [0.2])
    assert r["n_falls"] == 3 and r["pre_impact"] == 2 and r["false_triggers_per_hour"] == 0.5
    assert r["lead_s"]["median"] == 0.2 and abs(r["lead_at_least"]["0.2"] - 1 / 3) < 1e-12


def test_v5_helpers():
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
    import train_v5 as V5
    import train_v5_cnn as CN
    te = np.array([1.0, 1.1, 1.2])
    assert V5.nearest(te, np.array([7, 8, 9]), 1.13, 0.051) == 8 and V5.nearest(te, np.array([7, 8, 9]), 1.5, 0.051) == -1
    yb = np.array([0, 0, 2, 1, 1, 1])
    gb = np.array(["walk", "walk", "walk", "seat", "seat", "seat"])
    assert V5.activity_baseline(yb, gb, np.array(["seat", "walk", "jog"])).tolist() == [1, 0, 1]
    ok_a, ok_b = np.array([1, 1, 0, 1.0]), np.array([1, 0, 0, 1.0])
    lo, hi = V5.paired_boot(ok_a, ok_b, np.array(["p", "p", "q", "q"]), 200, 0)
    assert 0 <= lo <= 0.25 <= hi <= 0.5 + 1e-12
    assert V5.group_of("F09", {"getting_up": ["F08", "F09"]}) == "getting_up"
    acc = np.arange(30, dtype=float).reshape(10, 3)
    gyr = -acc
    w = CN.raw_window(acc, gyr, 6, 8, 2)                          # starts 2 samples before the recording: edge-padded
    assert w.shape == (6, 4) and w[0, 0] == 0.0 and w[0, 3] == 13.5 and w[3, 3] == -13.5


if __name__ == "__main__":
    fails = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            try:
                fn()
                print("PASS", name)
            except Exception as e:  # noqa: BLE001
                fails += 1
                print("FAIL", name, repr(e))
    sys.exit(1 if fails else 0)
