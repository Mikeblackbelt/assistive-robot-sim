"""Preprocessing job (runs on the cluster through jobs/prep.sbatch).

RECORDED data in, window features out:
  SisFall   -> 4 s / 1 s windows of waist-IMU features at 200 Hz, plus a 20 Hz copy
               (decimated) so a model can be tested on UMAFall's 20 Hz waist sensor
  UR Fall   -> 2 s / 1 s windows (sequences are only a few seconds long) of waist
               accelerometer + depth-silhouette features
  UMAFall   -> 4 s / 1 s windows of waist-IMU features at its native ~20 Hz
  EEGMMIDB  -> AF7/AF8 preprocessing + 4 s window features, eyes open vs closed

Writes <out>/metrics.jsonl (progress), <out>/manifest.json, <out>/*.npz and the
viewer files <out>/viewer/*.json.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from multiprocessing import Pool

import numpy as np
from scipy import signal

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
from arsim import datasets as D  # noqa: E402
from arsim import eeg as E  # noqa: E402
from arsim import labels as L  # noqa: E402
from arsim import motion as M  # noqa: E402
from arsim.manifest import Run, dump  # noqa: E402

GYRO_FEATS = {"gyro_max", "gyro_mean"}


def trial_windows(args):
    """Features for every 4 s / 1 s window of one SisFall trial, at 200 Hz and 20 Hz."""
    row, = args
    acc, gyro = D.read_sisfall_file(row["path"])
    fs = D.SISFALL_FS
    marker = L.event_marker(acc, fs) if row["kind"] != "ordinary" else float("nan")
    out = {"200": [], "20": []}
    for rate, a, g, f in (("200", acc, gyro, fs),
                          ("20", signal.decimate(acc, 10, axis=0, zero_phase=True),
                           signal.decimate(gyro, 10, axis=0, zero_phase=True), fs / 10)):
        g_ref = a[: int(f)].mean(0)
        g_ref /= np.linalg.norm(g_ref) + 1e-9
        for s, e in M.sliding_windows(len(a), f):
            te = e / f
            feats = M.imu_window_features(a[s:e], g[s:e], f, g_ref=g_ref)
            out[rate].append((te, L.window_label(row["kind"], te, marker), feats))
    return row, marker, len(acc) / fs, out


def to_arrays(rows, names):
    X = np.array([[r[name] for name in names] for r in rows], np.float32)
    return X


def prep_sisfall(raw, out, run, smoke):
    rows = D.sisfall_index(os.path.join(raw, "sisfall"))
    if smoke:
        keep = {"SA01", "SA02", "SA03", "SA04", "SE01", "SE06"}
        rows = [r for r in rows if r["subject"] in keep]
    run.log(stage="sisfall", event="start", trials=len(rows))
    res = []
    with Pool(int(os.environ.get("SLURM_CPUS_PER_TASK", "4"))) as pool:
        for i, r in enumerate(pool.imap(trial_windows, [(r,) for r in rows], chunksize=8)):
            res.append(r)
            if i % 400 == 0:
                run.log(stage="sisfall", event="progress", done=i + 1, total=len(rows))
    names = list(res[0][3]["200"][0][2].keys())
    trials = []
    for rate in ("200", "20"):
        te, y, X, tid = [], [], [], []
        for k, (row, marker, dur, out_) in enumerate(res):
            for (t_end, lab, feats) in out_[rate]:
                te.append(t_end)
                y.append(lab)
                X.append([feats[n] for n in names])
                tid.append(k)
        np.savez_compressed(os.path.join(out, f"sisfall_windows_{rate}hz.npz"), X=np.array(X, np.float32),
                            names=np.array(names), y=np.array(y), te=np.array(te, np.float32),
                            trial=np.array(tid, np.int32))
    for k, (row, marker, dur, _) in enumerate(res):
        trials.append(dict(trial=k, subject=row["subject"], code=row["code"], rep=row["trial"], kind=row["kind"],
                           group=row["group"], duration_s=round(dur, 3),
                           marker_s=None if np.isnan(marker) else round(marker, 3)))
    dump(trials, os.path.join(out, "sisfall_trials.json"))
    # class counts (viewer stage 6)
    y = np.load(os.path.join(out, "sisfall_windows_200hz.npz"))["y"]
    tid = np.load(os.path.join(out, "sisfall_windows_200hz.npz"))["trial"]
    subj = np.array([trials[t]["subject"] for t in tid])
    counts = {}
    for s in sorted(set(subj)):
        m = subj == s
        counts[s] = {c: int(np.sum(y[m] == c)) for c in ("ordinary", "near_fall", "fall", "excluded")}
    run.log(stage="sisfall", event="done", windows=int(len(y)), trials=len(trials))
    return trials, counts, names


def sisfall_examples(raw, viewer):
    """A few RECORDED raw traces for the viewer: an older adult's chair rise, a lateral
    fall when trying to get up, and a stumble."""
    picks = [("D07", "SE06", 1, "Older adult (SE06, 60): slow sit down and rise from a half-height chair"),
             ("F09", "SE06", 1, "Older adult (SE06, judo expert): lateral fall when trying to get up"),
             ("D18", "SA01", 1, "Young adult (SA01): stumble while walking (near-fall)")]
    ex = []
    for code, subj, rep, desc in picks:
        p = os.path.join(raw, "sisfall", subj, f"{code}_{subj}_R{rep:02d}.txt")
        if not os.path.exists(p):
            continue
        acc, gyro = D.read_sisfall_file(p)
        fs = D.SISFALL_FS
        mk = L.event_marker(acc, fs) if code != "D07" else None
        ex.append(dict(file=os.path.basename(p), description=desc, rate_hz=fs, n=len(acc),
                       t0=0.0, acc=np.round(acc, 4).tolist(), gyro=np.round(gyro, 2).tolist(), marker_s=mk,
                       label="RECORDED", source="SisFall"))
    dump(ex, os.path.join(viewer, "sisfall_examples.json"))


def prep_urfall(raw, out, run):
    seqs = D.read_urfall(os.path.join(raw, "urfall"))
    rows, meta = [], []
    win, hop = 2.0, 1.0
    for k, s in enumerate(seqs):
        fs = 1.0 / np.median(np.diff(s["t_acc"]))
        t0 = max(s["t_acc"][0], s["cam_t"][0])
        onset = impact = lying = None
        n_trans = int(np.sum(s["cam_label"] == 0))
        if s["kind"] == "fall":
            z = np.nonzero(s["cam_label"] == 0)[0]
            onset = float(s["cam_t"][z[0]] - t0) if len(z) else None
            ly = np.nonzero(s["cam_label"] == 1)[0]
            lying = float(s["cam_t"][ly[0]] - t0) if len(ly) else None
            if onset is not None:  # impact: acceleration peak after the camera onset mark
                after = s["t_acc"] - t0 >= onset
                if after.any():
                    svm = np.linalg.norm(s["acc"], axis=1)
                    i = np.nonzero(after)[0][np.argmax(svm[after])]
                    impact = float(s["t_acc"][i] - t0)
        t_end = min(s["t_acc"][-1], s["cam_t"][-1])
        g_ref = s["acc"][: max(2, int(fs))].mean(0)
        g_ref /= np.linalg.norm(g_ref) + 1e-9
        te = t0 + win
        while te <= t_end + 1e-9:
            ma = (s["t_acc"] > te - win) & (s["t_acc"] <= te)
            mc = (s["cam_t"] > te - win) & (s["cam_t"] <= te)
            if ma.sum() >= 8 and mc.sum() >= 4:
                f = M.imu_window_features(s["acc"][ma], np.zeros((ma.sum(), 3)), fs, g_ref=g_ref)
                f = {n: v for n, v in f.items() if n not in GYRO_FEATS}
                cf = s["cam_feats"][mc]
                for j, n in enumerate(s["cam_names"]):
                    f[f"cam_{n}_mean"] = float(cf[:, j].mean())
                    f[f"cam_{n}_last"] = float(cf[-1, j])
                    f[f"cam_{n}_range"] = float(cf[:, j].max() - cf[:, j].min())
                rel = te - t0
                lab = "ordinary" if s["kind"] == "ordinary" else L.window_label("fall", rel, onset if onset is not None else 1e9)
                rows.append((k, rel, lab, f))
            te += hop
        meta.append(dict(seq=k, name=s["name"], kind=s["kind"], acc_rate_hz=round(fs, 1),
                         duration_s=round(t_end - t0, 3), onset_s=onset, impact_s=impact, lying_s=lying,
                         transition_frames=n_trans))
    names = list(rows[0][3].keys())
    np.savez_compressed(os.path.join(out, "urfall_windows.npz"), X=np.array([[r[3][n] for n in names] for r in rows], np.float32),
                        names=np.array(names), y=np.array([r[2] for r in rows]), te=np.array([r[1] for r in rows], np.float32),
                        seq=np.array([r[0] for r in rows], np.int32))
    dump(meta, os.path.join(out, "urfall_seqs.json"))
    run.log(stage="urfall", event="done", sequences=len(meta), windows=len(rows))


def prep_umafall(raw, out, run):
    rows, meta = [], []
    for tr in D.read_umafall_zip(os.path.join(raw, "umafall.zip")):
        if not tr["ok"]:
            meta.append(dict(name=tr["name"], ok=False))
            continue
        k = len(meta)
        t = tr["t_acc"] - tr["t_acc"][0]
        fs = 1.0 / np.median(np.diff(tr["t_acc"]))
        acc = tr["acc"]
        gyr = np.column_stack([np.interp(tr["t_acc"], tr["t_gyr"], tr["gyr"][:, i]) for i in range(3)]) \
            if len(tr["gyr"]) > 2 else np.zeros_like(acc)
        marker = L.event_marker(acc, fs) if tr["kind"] == "fall" else float("nan")
        g_ref = acc[: max(2, int(fs))].mean(0)
        g_ref /= np.linalg.norm(g_ref) + 1e-9
        for s, e in M.sliding_windows(len(acc), fs):
            te = e / fs
            f = M.imu_window_features(acc[s:e], gyr[s:e], fs, g_ref=g_ref)
            rows.append((k, te, L.window_label(tr["kind"], te, marker), f))
        meta.append(dict(name=tr["name"], ok=True, subject=tr["subject"], kind=tr["kind"], activity=tr["activity"],
                         rate_hz=round(fs, 2), duration_s=round(float(t[-1]), 2),
                         marker_s=None if np.isnan(marker) else round(marker, 3)))
    names = list(rows[0][3].keys())
    np.savez_compressed(os.path.join(out, "umafall_windows.npz"), X=np.array([[r[3][n] for n in names] for r in rows], np.float32),
                        names=np.array(names), y=np.array([r[2] for r in rows]), te=np.array([r[1] for r in rows], np.float32),
                        trial=np.array([r[0] for r in rows], np.int32))
    dump(meta, os.path.join(out, "umafall_trials.json"))
    run.log(stage="umafall", event="done", trials=sum(m["ok"] for m in meta), skipped=sum(not m["ok"] for m in meta),
            windows=len(rows))


def prep_eeg(raw, viewer, run):
    """EEGMMIDB S001-S010, R01 eyes open, R02 eyes closed, channels AF7 and AF8 at the
    native 160 Hz (no resampling to 500 Hz: it would add no information)."""
    subjects = [f"S{i:03d}" for i in range(1, 11)]
    per = []
    example = None
    for s in subjects:
        rec = {"subject": s}
        for run_id, cond in (("R01", "eyes_open"), ("R02", "eyes_closed")):
            p = os.path.join(raw, "eegmmidb", f"{s}{run_id}.edf")
            if not os.path.exists(p):
                continue
            fs, ch = D.read_edf(p, ["AF7", "AF8"])
            pp = E.preprocess(ch["AF7"], ch["AF8"], fs)
            rows = E.window_features(*pp["stages"]["clean"], fs, pp["blink_times"])
            rec[cond] = {k: float(np.nanmean([r[k] for r in rows])) for k in
                         ("alpha_power", "theta_beta", "blink_rate", "alpha_asym", "muscle_flag")}
            rec[cond]["n_windows"] = len(rows)
            rec["rate_hz"] = fs
            if s == "S001" and cond == "eyes_open":
                f, p_raw = E.psd(ch["AF7"], fs)
                _, p_f = E.psd(pp["stages"]["filtered"][0], fs)
                _, p_c = E.psd(pp["stages"]["clean"][0], fs)
                seg = slice(int(10 * fs), int(30 * fs))
                example = dict(subject=s, condition=cond, rate_hz=fs, n=len(ch["AF7"]),
                               f=np.round(f, 3).tolist(),
                               psd_raw=np.round(np.log10(p_raw + 1e-12), 4).tolist(),
                               psd_filtered=np.round(np.log10(p_f + 1e-12), 4).tolist(),
                               psd_clean=np.round(np.log10(p_c + 1e-12), 4).tolist(),
                               t0=10.0, seg_rate_hz=fs,
                               raw={c: np.round(ch[c][seg], 2).tolist() for c in ("AF7", "AF8")},
                               filtered={"AF7": np.round(pp["stages"]["filtered"][0][seg], 2).tolist(),
                                         "AF8": np.round(pp["stages"]["filtered"][1][seg], 2).tolist()},
                               clean={"AF7": np.round(pp["stages"]["clean"][0][seg], 2).tolist(),
                                      "AF8": np.round(pp["stages"]["clean"][1][seg], 2).tolist()},
                               eog=np.round(pp["eog"][seg], 2).tolist(),
                               blinks=[float(b) for b in pp["blink_times"] if 10 <= b < 30],
                               coef=pp["coef"], windows=rows)
        per.append(rec)
    both = [r for r in per if "eyes_open" in r and "eyes_closed" in r]
    berger = sum(r["eyes_closed"]["alpha_power"] > r["eyes_open"]["alpha_power"] for r in both)
    out = dict(source="PhysioNet EEGMMIDB v1.0.0 (Schalk et al. 2004; Goldberger et al. 2000)", label="RECORDED",
               channels=["AF7", "AF8"], reference="EEGMMIDB recording reference (not the proposal's mastoid reference)",
               rate_hz=both[0]["rate_hz"] if both else None, resampled=False,
               note="Not fall data. Wet-electrode lab recording at rest, used only to run the EEG preprocessing on "
                    "real frontal EEG. EEG results for falls depend on volunteer recordings (TBD).",
               subjects=per, check=dict(name="alpha power higher with eyes closed than open",
                                        n_subjects=len(both), n_true=int(berger)),
               example=example)
    dump(out, os.path.join(viewer, "eeg_recorded.json"))
    run.log(stage="eeg", event="done", subjects=len(per), alpha_check=f"{berger}/{len(both)}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--smoke", action="store_true")
    a = ap.parse_args()
    viewer = os.path.join(a.out, "viewer")
    os.makedirs(viewer, exist_ok=True)
    cfg = dict(kind="prep", smoke=a.smoke, sisfall_window_s=4.0, hop_s=1.0, urfall_window_s=2.0,
               label_pre_s=L.PRE_S, label_post_s=L.POST_S)
    with Run(a.out, cfg, dataset_file=os.path.join(a.raw, "DATASET_VERSION.json")) as run:
        trials, counts, names = prep_sisfall(a.raw, a.out, run, a.smoke)
        dump(dict(per_subject=counts, feature_names=names, label="RECORDED"), os.path.join(viewer, "sisfall_counts.json"))
        sisfall_examples(a.raw, viewer)
        prep_urfall(a.raw, a.out, run)
        prep_umafall(a.raw, a.out, run)
        prep_eeg(a.raw, viewer, run)


if __name__ == "__main__":
    main()
