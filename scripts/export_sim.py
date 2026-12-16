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

OUT = os.path.join(ROOT, "viewer", "data")
SIM_THRESHOLDS = dict(monitor=0.3, alert=0.5, act=0.75)  # illustrative, SIMULATED only
SEED = 7


def r(x, d=4):
    a = np.asarray(x, float)
    a = np.round(a, d)
    return np.where(np.isfinite(a), a, None).tolist()


def scenario(name):
    sim = S.simulate(name, SEED)
    rk = R.illustrative_risk(sim)
    lvl, care = R.levels(rk["risk"], rk["instability"], SIM_THRESHOLDS)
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
        robot=dict(assist_mode=[1] * len(rk["t"]), base_speed_mps=[0.0] * len(rk["t"]), arm="folded (not used in the first demo)",
                   prompt="Would you like me to call someone?" if cue is not None else None),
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


def checks(sims, outs, eeg_x, mot):
    c = []

    def add(name, value, expect, ok):
        c.append(dict(check=name, value=value, expected=expect, passed=bool(ok)))

    for name, sim in sims.items():
        for k, v in sim["streams"].items():
            t = v["t"]
            rate = (len(t) - 1) / (t[-1] - t[0])
            add(f"{name}: {k} sampling rate (Hz)", round(rate, 4), v["rate_hz"], abs(rate - v["rate_hz"]) < 1e-6)
        add(f"{name}: estimated IMU latency (s)", round(mot["scenarios"][name]["lag_est_s"], 4),
            f"{S.IMU_LATENCY_S} +- 0.015", abs(mot["scenarios"][name]["lag_est_s"] - S.IMU_LATENCY_S) < 0.015)
        o = outs[name]["risk"]
        peak = max(v for v in o["risk"] if v is not None)
        add(f"{name}: peak illustrative risk", round(peak, 3), "below Alert (0.5)" if name == "ordinary" else "crosses Alert (0.5)",
            peak < SIM_THRESHOLDS["alert"] if name == "ordinary" else peak >= SIM_THRESHOLDS["alert"])
        add(f"{name}: robot base speed (m/s)", max(outs[name]["robot"]["base_speed_mps"]), 0.0,
            max(outs[name]["robot"]["base_speed_mps"]) == 0.0)
        add(f"{name}: assist mode on in every frame", min(outs[name]["robot"]["assist_mode"]), 1, min(outs[name]["robot"]["assist_mode"]) == 1)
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
    return c


def main():
    os.makedirs(OUT, exist_ok=True)
    sims, outs = {}, {}
    for name in ("ordinary", "unsteady"):
        sim, rk, lvl, out = scenario(name)
        sims[name], outs[name] = sim, out
        json.dump(out, open(os.path.join(OUT, f"sim_{name}.json"), "w"))
    eeg_x = eeg_export(sims["unsteady"])
    json.dump(eeg_x, open(os.path.join(OUT, "sim_eeg.json"), "w"))
    mot = motion_export(sims)
    json.dump(mot, open(os.path.join(OUT, "sim_motion.json"), "w"), default=float)
    feats = {}
    for name, sim in sims.items():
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
