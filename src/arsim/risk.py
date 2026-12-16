"""Risk score timing and the three response levels.

The level logic (`levels`) is shared by the simulator and by the real evaluation:

  Monitor  risk >= thr_monitor                     -> log only
  Alert    risk >= thr_alert on 2 consecutive 1 s updates (sustained)
                                                     -> voice prompt + display cue
  Act      risk >= thr_act AND motion instability   -> robot slows and holds position
                                                       (first demo: base stays parked;
                                                       support arm is future work)
  Caregiver: fall detected, or Act level for more than 60 s -> time + check-in request
             only. No video, no EEG.

Background smoothing: 30 s exponential moving average, shown behind the fast score.
Short window: decisions use the fast score from the latest 1 s update, to catch sudden
changes (the proposal asks for a shorter window to be tested; this is that window).

`illustrative_risk` is NOT a trained model. It is a hand-written rule used only in the
SIMULATED scenes so the viewer has a score to draw. Trained scores come from train.py.
"""
from __future__ import annotations

import numpy as np

SUSTAIN_TICKS = 2
CAREGIVER_ACT_S = 60.0
BG_TAU_S = 30.0


def ema(x, dt=1.0, tau=BG_TAU_S):
    out = np.empty(len(x))
    a = dt / (tau + dt)
    acc = x[0] if len(x) else 0.0
    for i, v in enumerate(x):
        acc = acc + a * (v - acc)
        out[i] = acc
    return out


def levels(risk, instability, thr):
    """Per-tick level: 0 none, 1 Monitor, 2 Alert, 3 Act. Also the caregiver flag."""
    risk = np.asarray(risk, float)
    lvl = np.zeros(len(risk), int)
    lvl[risk >= thr["monitor"]] = 1
    above = risk >= thr["alert"]
    run = 0
    act_run = 0.0
    care = np.zeros(len(risk), bool)
    for i in range(len(risk)):
        run = run + 1 if above[i] else 0
        if run >= SUSTAIN_TICKS:
            lvl[i] = 2
        if risk[i] >= thr["act"] and instability[i]:
            lvl[i] = 3
        act_run = act_run + 1.0 if lvl[i] == 3 else 0.0
        care[i] = act_run > CAREGIVER_ACT_S
    return lvl, care


def first_cue(t_ticks, lvl, level=2):
    idx = np.nonzero(np.asarray(lvl) >= level)[0]
    return float(t_ticks[idx[0]]) if len(idx) else None


def classify_timing(cue_t, onset_t, tol=0.0):
    """Proposal rule: only a cue BEFORE the onset mark counts as early warning; a cue after
    it counts as detection."""
    if cue_t is None or onset_t is None:
        return None, None
    lead = onset_t - cue_t
    if lead > tol:
        return "before", lead
    if abs(lead) <= tol:
        return "at", lead
    return "after", lead


def illustrative_risk(sim, calib_s=5.0):
    """SIMULATED rule, updated every 1 s from the latest 2 s of waist IMU data:

        lean  = sideways tilt of the gravity direction vs the person's calibration (deg)
        sway  = RMS sideways (roll) angular rate / the person's calibration RMS
        risk  = 1 - exp(-(lean/7)^2 - (max(0, sway - 1)/4)^2)

    It deliberately ignores forward lean: an ordinary chair rise leans far forward.
    Also returns a NAIVE rule (camera forward trunk lean > 30 deg in the last 1 s) to
    show why that matters."""
    from .motion import trunk_angles
    cam = sim["streams"]["cam"]
    fwd_cam, _ = trunk_angles(np.where(np.isfinite(cam["kp"]), cam["kp"], 0.0))
    imu = sim["streams"]["imu"]
    t, acc, gyro = imu["t"], imu["acc"], imu["gyro"]
    fs = imu["rate_hz"]
    cal = t < t[0] + calib_s
    g_ref = acc[cal].mean(0)
    g_ref /= np.linalg.norm(g_ref)
    roll_ref = np.degrees(np.arctan2(g_ref[1], g_ref[2]))
    sway_ref = np.sqrt(np.mean(gyro[cal, 0] ** 2)) + 1e-6
    ticks = np.arange(np.ceil(t[0] + 2.0), t[-1] + 1e-9, 1.0)
    risk, naive, inst, lean_l, sway_l = [], [], [], [], []
    for tk in ticks:
        m = (t > tk - 2.0) & (t <= tk)
        a = acc[m].mean(0)
        roll = np.degrees(np.arctan2(a[1], a[2])) - roll_ref
        mc = (cam["t"] > tk - 1.0) & (cam["t"] <= tk) & (cam["conf"][:, 8] > 0.5)
        pitch = float(np.max(fwd_cam[mc])) if mc.any() else 0.0
        sway = np.sqrt(np.mean(gyro[m, 0] ** 2)) / sway_ref
        r = 1 - np.exp(-(roll / 7.0) ** 2 - (max(0.0, sway - 1) / 4.0) ** 2)
        risk.append(r)
        naive.append(1.0 if abs(pitch) > 30 else 0.0)
        inst.append(bool(np.max(np.abs(gyro[m, 0])) > 15.0))
        lean_l.append(roll)
        sway_l.append(sway)
    risk = np.array(risk)
    return dict(t=ticks, risk=risk, background=ema(risk), naive=np.array(naive),
                instability=np.array(inst), lean_deg=np.array(lean_l), sway_ratio=np.array(sway_l))
