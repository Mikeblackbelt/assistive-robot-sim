"""Risk score timing and the three response levels.

The level logic (`levels`) is shared by the simulator and by the real evaluation:

  Monitor  risk >= thr_monitor                     -> log only
  Alert    risk >= thr_alert on 2 consecutive 1 s updates (sustained)
                                                     -> voice prompt + display cue
  Act      risk >= thr_act AND motion instability   -> logged; counts toward the caregiver
                                                       rule. The base stays parked and the
                                                       support arm is future work.

Revision 2.1 adds a cushion launcher (`launcher`), which does NOT wait for Act:
  Alert (or Act) with assist mode on  -> the launcher on the predicted side is ARMED
  Launch: while armed, a sensor-rate fast trigger (waist roll rate above a threshold for
          a short hold, plus a camera-confirmed sideways lean on the same side, evaluated
          on every IMU sample) AND a clear landing zone -> launch on that side.
          Forward and backward falls get the cue only (two side bays cannot cover them).
  Caregiver: user presses Help; in the full design also a detected fall or Act level for
             more than 60 s -> time + check-in request only. No video, no EEG.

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


def side_of(lat_deg):
    """Camera sideways trunk lean (deg, positive toward +y = the person's left)."""
    return "left" if lat_deg > 0 else "right"


def launcher(t_imu, roll_rate, t_cam, lat_deg, fwd_deg, t_ticks, level, assist, cfg, zone_clear=True):
    """Revision 2.1 launcher state machine on the robot clock. Pure function of its inputs.

    t_imu, roll_rate : IMU sample times (robot clock) and waist roll rate (deg/s, positive =
                       rotating toward the person's right)
    t_cam, lat_deg, fwd_deg : camera frame times and trunk lean (deg) sideways (positive =
                       toward the left) and forward
    t_ticks, level, assist : 1 s risk updates, their level (0-3) and the assist-mode switch
    cfg : config/launcher.json
    zone_clear : bool or callable(side, t) -> bool (landing-zone check)
    """
    ft = cfg["fast_trigger"]
    t_ticks, level, assist = np.asarray(t_ticks, float), np.asarray(level), np.asarray(assist)
    lat_deg, fwd_deg = np.asarray(lat_deg, float), np.asarray(fwd_deg, float)
    armed_tick = (level >= 2) & (assist == 1)
    armed_side = []
    for tk, a in zip(t_ticks, armed_tick):
        m = (t_cam > tk - 1.0) & (t_cam <= tk) & np.isfinite(lat_deg)
        armed_side.append(side_of(float(np.mean(lat_deg[m]))) if (a and m.any()) else None)
    armed_s = float(t_ticks[np.argmax(armed_tick)]) if armed_tick.any() else None

    def tick_at(tt):
        i = np.searchsorted(t_ticks, tt, side="right") - 1
        return i

    trig = None
    run_start, run_sign = None, 0
    for tt, w in zip(t_imu, roll_rate):
        sgn = int(np.sign(w)) if abs(w) > ft["roll_rate_dps"] else 0
        if sgn == 0:
            run_start, run_sign = None, 0
            continue
        if sgn != run_sign:
            run_start, run_sign = tt, sgn
        if tt - run_start < ft["hold_s"]:
            continue
        k = tick_at(tt)
        if k < 0 or not armed_tick[k] or assist[k] != 1:
            continue
        j = np.searchsorted(t_cam, tt, side="right") - 1
        if j < 0 or not np.isfinite(lat_deg[j]):
            continue
        side = "right" if sgn > 0 else "left"
        cam_ok = abs(lat_deg[j]) > ft["camera_side_lean_deg"] and side_of(lat_deg[j]) == side
        lateral = abs(lat_deg[j]) > abs(fwd_deg[j])
        clear = zone_clear(side, tt) if callable(zone_clear) else bool(zone_clear)
        if cam_ok and lateral and clear:
            trig = dict(trigger_s=float(tt), side=side, roll_rate_dps=float(w), camera_side_lean_deg=float(lat_deg[j]),
                        camera_forward_lean_deg=float(fwd_deg[j]))
            break
    out = dict(armed=armed_tick.astype(int).tolist(), armed_side=armed_side, armed_s=armed_s,
               trigger_s=None, side=None, launch_release_s=None, in_place_s=None,
               latch_delay_s=cfg["latch_delay_s"], deploy_s=cfg["deploy_s"])
    if trig:
        out.update(trig)
        out["launch_release_s"] = trig["trigger_s"] + cfg["latch_delay_s"]
        out["in_place_s"] = out["launch_release_s"] + cfg["deploy_s"]
    return out


def detect_fall(t_imu, acc_g, t_cam, hip_z, peak_g=3.0, lying_z=0.4, lying_s=2.0):
    """Full-design caregiver trigger (SIMULATED): an acceleration peak above peak_g followed
    by the hips staying below lying_z for lying_s. Returns the detection time or None."""
    mag = np.linalg.norm(np.asarray(acc_g, float), axis=1)
    for i in np.nonzero(mag > peak_g)[0]:
        t0 = t_imu[i]
        m = (t_cam >= t0) & (t_cam <= t0 + lying_s + 0.5)
        low = np.isfinite(hip_z[m]) & (hip_z[m] < lying_z)
        tt = t_cam[m]
        run = None
        for a, b in zip(tt, low):
            if b:
                run = a if run is None else run
                if a - run >= lying_s:
                    return float(a)
            else:
                run = None
    return None
