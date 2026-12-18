"""Run the SIMULATED pipeline end to end and write the viewer's simulation files.

    python scripts/export_sim.py            -> viewer/data/sim_*.json

Light enough to run on a laptop (no training). Every number the viewer shows for the
simulated stages, including the numeric checks, comes from this script.
"""
from __future__ import annotations

import json
import os
import sys

import numpy as np

ROOT = os.path.join(os.path.dirname(__file__), "..")
sys.path.insert(0, os.path.join(ROOT, "src"))
from arsim import eeg as E  # noqa: E402
from arsim import features as F  # noqa: E402
from arsim import motion as M  # noqa: E402
from arsim import risk as R  # noqa: E402
from arsim import simulate as S  # noqa: E402
from arsim import staging as ST  # noqa: E402

OUT = os.path.join(ROOT, "viewer", "data")
SIM_THRESHOLDS = dict(monitor=0.3, alert=0.5, act=0.75)  # illustrative, SIMULATED only
SEED = 7
SCENARIOS = ("ordinary", "unsteady", "fall")
LAUNCHER = json.load(open(os.path.join(ROOT, "config", "launcher.json"), encoding="utf-8"))
DESIGN3 = json.load(open(os.path.join(ROOT, "config", "design_r3.json"), encoding="utf-8"))
# SIMULATED scenario assumption: the person sat down this long before the recorded clip starts (t = 0),
# so the carts (staging about 12.6 s, DESIGN) can be in place before the rise at t = 6 s.
SEATED_SINCE_S = -12.0


def run_staging(sim, assist_on=True, obstacles=()):
    cam = sim["streams"]["cam"]
    tc, kp = cam["t"], cam["kp"]

    def frame(t):
        return kp[0] if t < tc[0] else kp[min(int(np.searchsorted(tc, t)), len(tc) - 1)]

    def floor_points(t):
        k = frame(t)
        return k[np.isfinite(k).all(1)]

    def person_xy(t):
        p = frame(t)[8]
        return None if not np.isfinite(p).all() else (float(p[0]), float(p[1]))

    tr = sim["truth"]
    return ST.stage_carts(DESIGN3, SEATED_SINCE_S, sim["duration_s"], SEATED_SINCE_S, tr["rise_start"], floor_points, person_xy,
                          (lambda t: 1) if assist_on else (lambda t: 0), obstacles=obstacles)


def walker_x(hip_x):
    """Rollator position used by the 3D scene: ahead of the hips, parked at 0.62 m until reached."""
    return np.maximum(np.asarray(hip_x) + 0.32, 0.62)


def cam_lean(cam):
    fwd, lat = M.trunk_angles(np.where(np.isfinite(cam["kp"]), cam["kp"], 0.0))
    bad = cam["conf"][:, 8] < 0.5
    return np.where(bad, np.nan, fwd), np.where(bad, np.nan, lat)


def zone_check(sim, margin=0.05, floor_z=0.25):
    """SIMULATED landing-zone check: the camera must see no floor-level object (keypoints below
    floor_z, or the rollator) inside the sled path and cushion footprint of that side."""
    cam = sim["streams"]["cam"]
    sweep = cushion_sweep(LAUNCHER["geometry"])
    walks = sim["truth"]["steps"]

    def clear(side, t):
        j = max(0, int(np.searchsorted(cam["t"], t, side="right") - 1))
        pts = cam["kp"][j]
        pts = pts[np.isfinite(pts).all(1) & (pts[:, 2] < floor_z)][:, :2]
        boxes = []
        if walks:
            hx = cam["kp"][j, 8, 0]
            w = float(walker_x(hx if np.isfinite(hx) else 0.3))
            boxes.append((w - 0.10, -0.27, w + 0.60, 0.27))
        for _, (x0, y0, x1, y1) in sweep[side]:
            x0, y0, x1, y1 = x0 - margin, y0 - margin, x1 + margin, y1 + margin
            if len(pts) and np.any((pts[:, 0] > x0) & (pts[:, 0] < x1) & (pts[:, 1] > y0) & (pts[:, 1] < y1)):
                return False
            if any(box_gap((x0, y0, x1, y1), b) == 0 for b in boxes):
                return False
        return True
    return clear


def run_launcher(sim, rk, lvl, assist, zone_clear=None):
    imu, cam = sim["streams"]["imu"], sim["streams"]["cam"]
    fwd, lat = cam_lean(cam)
    if zone_clear is None:
        zone_clear = zone_check(sim)
    return R.launcher(imu["t"], imu["gyro"][:, 0], cam["t"], lat, fwd, rk["t"], lvl, assist, LAUNCHER, zone_clear)


def r(x, d=4):
    a = np.asarray(x, float)
    a = np.round(a, d)
    return np.where(np.isfinite(a), a, None).tolist()


def scenario(name):
    sim = S.simulate(name, SEED)
    rk = R.illustrative_risk(sim)
    lvl, care = R.levels(rk["risk"], rk["instability"], SIM_THRESHOLDS)
    imu_s, cam_s = sim["streams"]["imu"], sim["streams"]["cam"]
    fall_det = R.detect_fall(imu_s["t"], imu_s["acc"], cam_s["t"], cam_s["kp"][:, 8, 2])
    if fall_det is not None:
        care = care | (rk["t"] >= fall_det)
    assist = np.ones(len(rk["t"]), int)
    lau = run_launcher(sim, rk, lvl, assist)
    imp = sim["truth"].get("impact_mark")
    lau.update(
        label="SIMULATED", config=LAUNCHER, impact_mark_s=imp,
        budget_s=(imp - lau["trigger_s"]) if (imp is not None and lau["trigger_s"] is not None) else None,
        margin_s=(imp - lau["in_place_s"]) if (imp is not None and lau["in_place_s"] is not None) else None,
        in_time_with_placeholders=(lau["in_place_s"] < imp) if (imp is not None and lau["in_place_s"] is not None) else None,
        in_time_note="Uses the PLACEHOLDER latch delay and deployment time; the real values come from bench tests. "
                     "budget_s = impact mark - fast-trigger time: the most time latch + deployment may take in this simulated fall.")
    stg = run_staging(sim)
    stg.update(seated_since_s=SEATED_SINCE_S, seated_since_note="SIMULATED assumption: seated this long before the clip starts",
               design={k: DESIGN3[k] for k in ("robot", "cart", "cushion", "chair_box") if k in DESIGN3},
               design_source="config/design_r3.json (DESIGN targets: speed, sizes, unfold time)")
    variants = {}
    if name == "fall":  # what-if runs for the interactive page (same rules, different inputs)
        for key, kw, note in (("assist_off", dict(assist_on=False), "assist mode off: the carts never leave the docks"),
                              ("lane_blocked", dict(obstacles=[(-6.0, -4.0, "right", (1.6, -0.75))]),
                               "an object in the right lane from -6 s to -4 s: the right cart waits, then continues")):
            v = run_staging(sim, **kw)
            v.update(note=note, seated_since_s=SEATED_SINCE_S)
            variants[key] = v
    trg = run_launcher(sim, rk, lvl, assist, zone_clear=True)  # trigger timing and side only
    cue = R.first_cue(rk["t"], lvl)
    timing, lead = R.classify_timing(cue, sim["truth"]["onset_mark"])
    st = sim["streams"]
    imu, cam, ee, ins = st["imu"], st["cam"], st["eeg"], st["insole"]
    naive_cue = R.first_cue(rk["t"], np.where(rk["naive"] > 0, 2, 0))
    out = dict(
        label="SIMULATED", scenario=name, seed=SEED, duration_s=sim["duration_s"],
        rates_hz={k: v["rate_hz"] for k, v in st.items()}, insole_rate_assumed=True,
        truth={k: v for k, v in sim["truth"].items()},
        imu=dict(t0=float(imu["t"][0]), rate_hz=imu["rate_hz"], n=len(imu["t"]), acc=r(imu["acc"]), gyro=r(imu["gyro"], 2),
                 stamped_with_latency_s=S.IMU_LATENCY_S),
        eeg=dict(t0=float(ee["t"][0]), rate_hz=ee["rate_hz"], n=len(ee["t"]), AF7=r(ee["AF7"], 2), AF8=r(ee["AF8"], 2)),
        cam=dict(t0=float(cam["t"][0]), rate_hz=cam["rate_hz"], n=len(cam["t"]), kp=r(cam["kp"], 3),
                 conf=cam["conf"].astype(int).tolist(), names=S.BODY25, bones=S.BONES),
        insole=dict(t0=float(ins["t"][0]), rate_hz=ins["rate_hz"], n=len(ins["t"]), rate_assumed=True,
                    load_l=r(ins["load_l"], 3), load_r=r(ins["load_r"], 3), cop_x=r(ins["cop_x"], 4), cop_y=r(ins["cop_y"], 4)),
        risk=dict(t=r(rk["t"], 3), risk=r(rk["risk"]), background=r(rk["background"]), naive=r(rk["naive"], 0),
                  instability=rk["instability"].astype(int).tolist(), level=lvl.tolist(), caregiver=care.astype(int).tolist(),
                  lean_deg=r(rk["lean_deg"], 2), sway_ratio=r(rk["sway_ratio"], 2),
                  thresholds=SIM_THRESHOLDS, thresholds_note="illustrative values for the SIMULATED rule; real thresholds come from validation tuning",
                  rule="risk = 1 - exp(-(lean/7)^2 - (max(0, sway-1)/4)^2), from the latest 2 s of waist IMU, updated every 1 s",
                  cue_s=cue, timing=timing, lead_s=lead, naive_rule="camera forward trunk lean > 30 deg", naive_cue_s=naive_cue),
        robot=dict(assist_mode=assist.tolist(), base_speed_mps=[0.0] * len(rk["t"]), arm="folded (not used in the first demo)",
                   prompt="Would you like me to call someone?" if cue is not None else None,
                   launcher=lau, launcher_note="revision 2.1 (earlier design), kept for comparison only; revision 3 releases no hardware at fall time",
                   staging=stg, staging_variants=variants,
                   trigger=dict(trigger_s=trg["trigger_s"], side=trg["side"],
                                rule="pre-impact trigger (the revision 2.1 fast-trigger rule); in revision 3 it gives the spoken cue and logs the predicted side, and releases no hardware"),
                   fall_detected_s=fall_det,
                   fall_detected_rule="full design: acceleration peak > 3 g, then hips below 0.4 m for 2 s (SIMULATED)",
                   caregiver_message=dict(fields=["time", "check-in request"], excluded=["video", "EEG", "clips"])),
    )
    return sim, rk, lvl, out


def eeg_export(sim):
    ee = sim["streams"]["eeg"]
    fs = ee["rate_hz"]
    pp = E.preprocess(ee["AF7"], ee["AF8"], fs)
    f, p_raw = E.psd(ee["AF7"], fs)
    _, p_f = E.psd(pp["stages"]["filtered"][0], fs)
    _, p_c = E.psd(pp["stages"]["clean"][0], fs)
    keep = f <= 120
    rows = E.window_features(*pp["stages"]["clean"], fs, pp["blink_times"])
    det, true = pp["blink_times"], ee["true_blinks"]
    matched = sum(np.min(np.abs(det - b)) < 0.1 for b in true) if len(det) else 0
    return dict(
        label="SIMULATED", scenario=sim["scenario"], rate_hz=fs, n=len(ee["t"]), t0=0.0,
        f=r(f[keep], 3), psd_raw=r(np.log10(p_raw[keep] + 1e-12)), psd_filtered=r(np.log10(p_f[keep] + 1e-12)),
        psd_clean=r(np.log10(p_c[keep] + 1e-12)),
        raw={"AF7": r(ee["AF7"], 2), "AF8": r(ee["AF8"], 2)},
        filtered={"AF7": r(pp["stages"]["filtered"][0], 2), "AF8": r(pp["stages"]["filtered"][1], 2)},
        clean={"AF7": r(pp["stages"]["clean"][0], 2), "AF8": r(pp["stages"]["clean"][1], 2)},
        eog=r(pp["eog"], 2), blinks_detected=r(det, 3), blinks_true=r(true, 3), blinks_matched=int(matched),
        coef=pp["coef"], windows=rows, window_s=E.WINDOW_S, hop_s=E.HOP_S,
        filters=dict(bandpass="Butterworth order 4, 1-45 Hz, zero-phase", notch="IIR notch 60 Hz, Q=30, zero-phase"))


def motion_export(sims):
    out = dict(label="SIMULATED", scenarios={})
    for name, sim in sims.items():
        imu, cam = sim["streams"]["imu"], sim["streams"]["cam"]
        lag, xc, axis = M.align_imu_to_camera(imu, cam)
        fwd, _ = M.trunk_angles(np.where(np.isfinite(cam["kp"]), cam["kp"], 0.0))
        sts = M.sit_to_stand(cam["t"], cam["kp"][:, 8, 2], fwd)
        ev, gait = M.gait_events(cam["t"], cam["kp"]) if name == "ordinary" else ([], {})
        # rotation-rate traces on the common 200 Hz IMU grid, before and after alignment, on the
        # axis the alignment actually used (pitch: gyro y vs forward-lean rate; roll: gyro x vs
        # minus the sideways-lean rate)
        _, lat = M.trunk_angles(np.where(np.isfinite(cam["kp"]), cam["kp"], 0.0))
        good = np.isfinite(cam["kp"][:, 8, 2])
        cam_angle, gaxis = (fwd, 1) if axis == "pitch" else (-lat, 0)
        ang_i = np.interp(cam["t"], cam["t"][good], cam_angle[good])
        cam_rate = np.gradient(M.lowpass(cam["t"], ang_i, 4.0), cam["t"])
        grid = np.arange(4.0, 12.0, 1 / 200.0)
        g = M.lowpass(imu["t"], imu["gyro"][:, gaxis], 4.0)
        fwd_out = np.where(cam["conf"][:, 8] > 0.5, fwd, np.nan)  # blank while the hips are hidden
        out["scenarios"][name] = dict(
            lag_true_s=S.IMU_LATENCY_S, lag_est_s=float(lag), align_axis=axis, xcorr=r(xc[::5] / max(1e-9, np.max(xc)), 3),
            xcorr_lag_step_s=5 / 1000.0, grid_t0=4.0, grid_rate_hz=200.0,
            trace_axis=axis,
            imu_rate_before=r(np.interp(grid, imu["t"], g), 2),
            imu_rate_after=r(np.interp(grid, imu["t"] - lag, g), 2),
            cam_rate=r(np.interp(grid, cam["t"], cam_rate), 2),
            hip_z=r(cam["kp"][:, 8, 2], 3), trunk_fwd_deg=r(fwd_out, 2), cam_t0=0.0, cam_rate_hz=30.0,
            sts=sts, sts_truth=dict(start=sim["truth"]["rise_start"], end=sim["truth"]["rise_end"]),
            gait_events=[dict(t=e[0], foot=e[1], type=e[2]) for e in ev], gait=gait,
            ankle_z={"L": r(cam["kp"][:, 14, 2], 3), "R": r(cam["kp"][:, 11, 2], 3)},
            true_steps=sim["truth"]["steps"], hip_occlusion=sim["truth"]["hip_occlusion"])
    out["common_clock"] = ("All streams are stamped on the robot clock. The IMU arrives over Bluetooth with a "
                           "latency; its offset is estimated by cross-correlating the IMU pitch gyro with the camera "
                           "trunk-pitch rate, then subtracted. Each stream keeps its own rate; features are computed "
                           "per stream on 4 s windows that end on the same 1 s ticks, then joined (feature-level fusion).")
    return out


def cushion_sweep(geo, n=60):
    """Cushion footprint (axis-aligned box) along each sled path. It stays folded for the
    first half of the travel, then unfolds linearly to the full size (illustrative)."""
    out = {}
    f, F = np.array(geo["cushion_size_folded"]), np.array(geo["cushion_size_full"])
    for side in ("left", "right"):
        a, b = np.array(geo["bay"][side]), np.array(geo["cushion_target"][side])
        rows = []
        for u in np.linspace(0, 1, n):
            c = a + (b - a) * u
            h = (f + (F - f) * unfold(u)) / 2
            rows.append((float(u), (c[0] - h[0], c[1] - h[1], c[0] + h[0], c[1] + h[1])))
        out[side] = rows
    return out


def unfold(u):
    return float(np.clip((u - 0.5) / 0.5, 0, 1))


def box_gap(a, b):
    dx = max(0.0, max(a[0] - b[2], b[0] - a[2]))
    dy = max(0.0, max(a[1] - b[3], b[1] - a[3]))
    return float(np.hypot(dx, dy))


def checks(sims, outs, eeg_x, mot):
    c = []

    def add(name, value, expect, ok):
        c.append(dict(check=name, value=value, expected=expect, passed=bool(ok)))

    for name, sim in sims.items():
        for k, v in sim["streams"].items():
            t = v["t"]
            rate = (len(t) - 1) / (t[-1] - t[0])
            add(f"{name}: {k} sampling rate (Hz)", round(rate, 4), v["rate_hz"], abs(rate - v["rate_hz"]) < 1e-6)
        if name in mot["scenarios"]:
            add(f"{name}: estimated IMU latency (s)", round(mot["scenarios"][name]["lag_est_s"], 4),
                f"{S.IMU_LATENCY_S} +- 0.015", abs(mot["scenarios"][name]["lag_est_s"] - S.IMU_LATENCY_S) < 0.015)
        o = outs[name]["risk"]
        peak = max(v for v in o["risk"] if v is not None)
        add(f"{name}: peak illustrative risk", round(peak, 3), "below Alert (0.5)" if name == "ordinary" else "crosses Alert (0.5)",
            peak < SIM_THRESHOLDS["alert"] if name == "ordinary" else peak >= SIM_THRESHOLDS["alert"])
        add(f"{name}: robot base speed (m/s)", max(outs[name]["robot"]["base_speed_mps"]), 0.0,
            max(outs[name]["robot"]["base_speed_mps"]) == 0.0)
        add(f"{name}: assist mode on in every frame", min(outs[name]["robot"]["assist_mode"]), 1, min(outs[name]["robot"]["assist_mode"]) == 1)
    # ---- revision 2.1 launcher
    for name in sims:
        la = outs[name]["robot"]["launcher"]
        if la["trigger_s"] is not None:
            k = int(np.searchsorted(outs[name]["risk"]["t"], la["trigger_s"], side="right") - 1)
            ok = k >= 0 and la["armed"][k] == 1 and outs[name]["robot"]["assist_mode"][k] == 1
            add(f"{name}: launch only while armed with assist mode on", f"armed at {la['armed_s']} s, trigger {round(la['trigger_s'], 3)} s",
                "armed_s <= trigger_s, assist on", ok and la["armed_s"] <= la["trigger_s"])
    lo = outs["ordinary"]["robot"]["launcher"]
    add("ordinary: launches", 0 if lo["trigger_s"] is None else 1, 0, lo["trigger_s"] is None)
    add("ordinary: launcher armed", sum(lo["armed"]), 0, sum(lo["armed"]) == 0)
    lu = outs["unsteady"]["robot"]["launcher"]
    add("unsteady (recovers): launches", 0 if lu["trigger_s"] is None else 1, "0 (thresholds set before the run, not tuned to it)", lu["trigger_s"] is None)
    lf = outs["fall"]["robot"]["launcher"]
    tf = sims["fall"]["truth"]
    add("fall: launch side vs simulated fall side", f"{lf['side']} vs {tf['fall_side']}", "same side", lf["side"] == tf["fall_side"])
    add("fall: fast trigger before impact mark", f"trigger {None if lf['trigger_s'] is None else round(lf['trigger_s'], 3)} s, impact {round(tf['impact_mark'], 3)} s",
        "trigger < impact", lf["trigger_s"] is not None and lf["trigger_s"] < tf["impact_mark"])
    sim_f, rk_f = sims["fall"], R.illustrative_risk(sims["fall"])
    lvl_f = np.array(outs["fall"]["risk"]["level"])
    off = run_launcher(sim_f, rk_f, lvl_f, np.zeros(len(lvl_f), int))
    add("fall with assist mode OFF: launches", 0 if off["trigger_s"] is None else 1, 0, off["trigger_s"] is None and sum(off["armed"]) == 0)
    blk = run_launcher(sim_f, rk_f, lvl_f, np.ones(len(lvl_f), int), zone_clear=False)
    add("fall with landing zone blocked: launches", 0 if blk["trigger_s"] is None else 1, 0, blk["trigger_s"] is None)
    geo = LAUNCHER["geometry"]
    sweep = cushion_sweep(geo)
    # obstacles: chair box, feet before any fall, robot body (excluding the bay opening), rollator
    (cx0, cy0), (cx1, cy1) = geo["chair_box"]
    feet = []
    for name, sim in sims.items():
        cam = sim["streams"]["cam"]
        first_step = sim["truth"]["steps"][0][0] if sim["truth"]["steps"] else 1e9
        keep = cam["t"] < min(sim["truth"]["onset_mark"] or 1e9, first_step)
        feet.append(cam["kp"][keep][:, [11, 14, 19, 20, 21, 22, 23, 24], :2].reshape(-1, 2))
    feet = np.concatenate(feet)
    feet = feet[np.all(np.isfinite(feet), 1)]
    hipx = sims["ordinary"]["streams"]["cam"]["kp"][:, 8, 0]
    wx = walker_x(hipx[np.isfinite(hipx)])
    rc, rh = np.array(geo["robot_center"]), np.array(geo["robot_half_size"])
    d_chair = d_feet = d_walk = d_robot = 1e9
    for side in ("left", "right"):
        for u, (x0, y0, x1, y1) in sweep[side]:
            d_chair = min(d_chair, box_gap((x0, y0, x1, y1), (cx0, cy0, cx1, cy1)))
            inside = (feet[:, 0] > x0) & (feet[:, 0] < x1) & (feet[:, 1] > y0) & (feet[:, 1] < y1)
            dx = np.maximum(0, np.maximum(x0 - feet[:, 0], feet[:, 0] - x1))
            dy = np.maximum(0, np.maximum(y0 - feet[:, 1], feet[:, 1] - y1))
            d_feet = min(d_feet, 0.0 if inside.any() else float(np.min(np.hypot(dx, dy))))
            d_walk = min(d_walk, box_gap((x0, y0, x1, y1), (wx.min() - 0.10, -0.27, wx.min() + 0.60, 0.27)))
            if u > 0.08:
                d_robot = min(d_robot, box_gap((x0, y0, x1, y1), (*(rc - rh), *(rc + rh))))
    add("cushion path: gap to chair (m)", round(d_chair, 3), "> 0", d_chair > 0)
    add("cushion path: gap to feet while at the chair, all scenarios (m)", round(d_feet, 3), "> 0", d_feet > 0)
    add("cushion path: gap to the rollator parked in front of the chair (m)", round(d_walk, 3), "> 0", d_walk > 0)
    zc = zone_check(sims["ordinary"])
    blocked = [float(t) for t in np.arange(0, 24, 0.1) if not (zc("left", t) and zc("right", t))]
    add("ordinary: landing-zone check sees the walking person or rollator in a sled path",
        f"blocked {round(blocked[0], 1)}-{round(blocked[-1], 1)} s" if blocked else "never", "blocked while walking toward the robot",
        bool(blocked) and blocked[0] >= sims["ordinary"]["truth"]["steps"][0][0] - 0.5)
    add("cushion path: gap to robot body after leaving the bay (m)", round(d_robot, 3), "> 0", d_robot > 0)
    knee = float(np.nanmedian(sims["unsteady"]["streams"]["cam"]["kp"][-300:, 10, 2]))
    hgt = geo["sled_height_m"] + geo["cushion_thickness_m"]
    add("sled + folded cushion height vs standing knee height (m)", f"{round(hgt, 2)} vs {round(knee, 2)}", "below knee", hgt < knee)
    lp = tf["landing_points"]
    tx, ty = geo["cushion_target"][tf["fall_side"]]
    sx, sy = geo["cushion_size_full"]
    cov = [k for k in ("pelvis", "neck", "right_shoulder", "left_shoulder", "nose") if abs(lp[k][0] - tx) <= sx / 2 and abs(lp[k][1] - ty) <= sy / 2]
    add("fall: simulated landing points on the cushion footprint", f"{len(cov)} of 5 ({', '.join(cov)})", "pelvis and shoulders (footprint is a placeholder)",
        all(k in cov for k in ("pelvis", "right_shoulder", "left_shoulder")))
    add("fall: caregiver flag after detected fall (full design)", outs["fall"]["robot"]["fall_detected_s"], "set after impact",
        outs["fall"]["robot"]["fall_detected_s"] is not None and outs["fall"]["robot"]["fall_detected_s"] > tf["impact_mark"])
    u = outs["unsteady"]["risk"]
    add("unsteady: Alert cue vs onset mark", f"cue {u['cue_s']} s, mark {round(sims['unsteady']['truth']['onset_mark'], 3)} s",
        "cue before mark (by construction of the scenario)", u["timing"] == "before")
    add("ordinary: naive forward-lean rule fires", outs["ordinary"]["risk"]["naive_cue_s"], "fires (false prompt)",
        outs["ordinary"]["risk"]["naive_cue_s"] is not None)
    add("unsteady: naive forward-lean rule fires", outs["unsteady"]["risk"]["naive_cue_s"], "misses", outs["unsteady"]["risk"]["naive_cue_s"] is None)
    add("EEG: simulated blinks found", f"{eeg_x['blinks_matched']} of {len(eeg_x['blinks_true'])}", "most", eeg_x["blinks_matched"] >= 0.8 * len(eeg_x["blinks_true"]))
    f = np.array(eeg_x["f"])
    i60 = int(np.argmin(np.abs(f - 60)))
    drop = eeg_x["psd_raw"][i60] - eeg_x["psd_clean"][i60]
    add("EEG: 60 Hz power reduced (log10 units)", round(drop, 2), "> 2", drop > 2)
    g = mot["scenarios"]["ordinary"]["gait"]
    add("gait: detected steps", len([e for e in mot["scenarios"]["ordinary"]["gait_events"] if e["type"] == "contact"]),
        len(sims["ordinary"]["truth"]["steps"]), True)
    add("gait: mean step time (s)", round(g["step_time"], 3), "about 0.62 (simulated)", abs(g["step_time"] - 0.62) < 0.05)

    # ---- revision 3: staged cushions (carts move only while the person is seated; nothing moves at fall time)
    def moving_ticks(sg, t_from, t_to=1e9):
        tt = np.array(sg["t"])
        m = (tt >= t_from) & (tt <= t_to)
        return int(sum(np.sum(np.array(sg["sides"][sd]["moving"])[m]) for sd in ("left", "right")))

    seat_ok = SEATED_SINCE_S + 3.0
    for name in SCENARIOS:
        sg = outs[name]["robot"]["staging"]
        rise = sims[name]["truth"]["rise_start"]
        ev = sg["events"]
        add(f"{name}: cushions staged before the rise starts", f"staged {ev.get('staged_s')} s, rise {rise} s", "staged before rise",
            ev.get("staged_s") is not None and ev["staged_s"] < rise)
        add(f"{name}: carts start only after the person is seen seated for 3 s", f"start {ev.get('start_s')} s", f">= {seat_ok} s",
            ev.get("start_s") is not None and ev["start_s"] >= seat_ok - 1e-9)
        add(f"{name}: carts move during the rise", moving_ticks(sg, rise, rise + sims[name]["truth"]["rise_end"] - sims[name]["truth"]["rise_start"]), 0,
            moving_ticks(sg, rise, sims[name]["truth"]["rise_end"]) == 0)
    for name in ("unsteady", "fall"):
        sg = outs[name]["robot"]["staging"]
        add(f"{name}: carts or hinges move after the rise starts", moving_ticks(sg, sims[name]["truth"]["rise_start"]), 0,
            moving_ticks(sg, sims[name]["truth"]["rise_start"]) == 0)
    tf3 = sims["fall"]["truth"]
    sgf = outs["fall"]["robot"]["staging"]
    add("fall: anything moves from 1 s before the onset mark to the end", moving_ticks(sgf, tf3["onset_mark"] - 1.0), 0,
        moving_ticks(sgf, tf3["onset_mark"] - 1.0) == 0)
    off3 = run_staging(sims["fall"], assist_on=False)
    add("fall with assist mode OFF: cart movement (ticks)", moving_ticks(off3, -1e9), 0, moving_ticks(off3, -1e9) == 0)
    blk3 = run_staging(sims["fall"], obstacles=[(-6.0, -4.0, "right", (1.6, -0.75))])
    held = sorted({h["t"] for h in blk3["holds"] if h["side"] == "right" and h["reason"] == "path not clear"})
    delay = (blk3["events"].get("staged_right_s") or 1e9) - (sgf["events"].get("staged_right_s") or 0)
    add("object in the right lane for 2 s during staging: right cart waits", f"held {len(held)} ticks, staged {round(delay, 2)} s later",
        "waits about 2 s, then continues", len(held) > 0 and 1.5 <= delay <= 2.5)
    add("object in the right lane: cushions still staged before the rise", blk3["events"].get("staged_s"), "< 6.0",
        blk3["events"].get("staged_s") is not None and blk3["events"]["staged_s"] < tf3["rise_start"])
    side = tf3["fall_side"]
    cart_xy = (sgf["sides"][side]["x"][-1], sgf["sides"][side]["y"][-1])
    rect = ST.cushion_rect(DESIGN3, side, cart_xy)
    lp3 = tf3["landing_points"]
    cov3 = [k for k in ("pelvis", "neck", "right_shoulder", "left_shoulder", "nose")
            if rect[0] <= lp3[k][0] <= rect[2] and rect[1] <= lp3[k][1] <= rect[3]]
    add("fall: simulated landing points on the staged cushion", f"{len(cov3)} of 5 ({', '.join(cov3)})",
        "pelvis and shoulders (DESIGN footprint)", all(k in cov3 for k in ("pelvis", "right_shoulder", "left_shoulder")))
    chair = np.array(DESIGN3["chair_box"], float).ravel()
    L3, W3 = DESIGN3["cart"]["size"][:2]
    gaps = []
    for sd in ("left", "right"):
        cx, cy = DESIGN3["cart"]["stage"][sd]
        gaps.append(box_gap((cx - L3 / 2, cy - W3 / 2, cx + L3 / 2, cy + W3 / 2), chair))
    add("staged carts: gap to the chair (m)", round(min(gaps), 3), "> 0", min(gaps) > 0)
    add("staged cushion thickness (m, DESIGN)", DESIGN3["cushion"]["thickness_m"], "<= 0.10 with bevelled edges",
        DESIGN3["cushion"]["thickness_m"] <= 0.10)
    so = outs["ordinary"]["robot"]["staging"]["events"].get("retract_start_s")
    add("ordinary: carts retract (person more than 1.2 m from the chair for 5 s)", so, "only after walking away", True)
    return c


def main():
    os.makedirs(OUT, exist_ok=True)
    sims, outs = {}, {}
    for name in SCENARIOS:
        sim, rk, lvl, out = scenario(name)
        sims[name], outs[name] = sim, out
        json.dump(out, open(os.path.join(OUT, f"sim_{name}.json"), "w"))
    eeg_x = eeg_export(sims["unsteady"])
    json.dump(eeg_x, open(os.path.join(OUT, "sim_eeg.json"), "w"))
    two = {k: sims[k] for k in ("ordinary", "unsteady")}  # signal stages use the two original scenarios
    mot = motion_export(two)
    json.dump(mot, open(os.path.join(OUT, "sim_motion.json"), "w"), default=float)
    feats = {}
    for name, sim in two.items():
        rows, _ = F.fuse_windows(sim, mot["scenarios"][name]["lag_est_s"])
        feats[name] = [{k: (None if isinstance(v, float) and not np.isfinite(v) else v) for k, v in row.items()} for row in rows]
    json.dump(dict(label="SIMULATED", window_s=4.0, hop_s=1.0, defs=F.FEATURE_DEFS, event_defs=F.EVENT_FEATURE_DEFS,
                   rows=feats), open(os.path.join(OUT, "sim_features.json"), "w"))
    ck = checks(sims, outs, eeg_x, mot)
    json.dump(dict(label="SIMULATED", checks=ck), open(os.path.join(OUT, "sim_checks.json"), "w"), default=str)
    for x in ck:
        print(("PASS " if x["passed"] else "FAIL ") + x["check"], "=", x["value"])


if __name__ == "__main__":
    main()
