"""Motion preprocessing: cross-sensor alignment and resampling, sit-to-stand
segmentation, gait events, and window features for the waist IMU, the depth-camera
keypoints and the insoles.

Sampling and windowing (stated for every stream):
  IMU      200 Hz  -> features on 4 s windows, 1 s hop (risk updates at 1 Hz)
  camera    30 fps -> resampled to the 200 Hz IMU clock for alignment; features on the
                      same 4 s / 1 s windows
  EEG      500 Hz  -> its own 4 s / 1 s windows (eeg.py), joined on window end time
  insoles  100 Hz  -> (rate assumed, not in the proposal) same 4 s / 1 s windows
Feature-level fusion joins every stream's window on the shared window end time.
"""
from __future__ import annotations

import numpy as np
from scipy import signal

WINDOW_S = 4.0
HOP_S = 1.0


# ---------------------------------------------------------------- alignment
def resample(t_src, x, t_dst):
    """Linear interpolation onto t_dst; NaN where the source is missing or out of range."""
    x = np.asarray(x, float)
    good = np.isfinite(x)
    if good.sum() < 2:
        return np.full(len(t_dst), np.nan)
    y = np.interp(t_dst, t_src[good], x[good], left=np.nan, right=np.nan)
    # do not bridge gaps longer than 2 source samples
    if (~good).any():
        dt = np.median(np.diff(t_src))
        gap_idx = np.nonzero(~good)[0]
        for i in gap_idx:
            y[(t_dst >= t_src[i] - dt) & (t_dst <= t_src[i] + dt)] = np.nan
    return y


def estimate_lag(t_a, a, t_b, b, fs=1000.0, max_lag=0.3):
    """Lag (s) to SUBTRACT from stream a's timestamps so it lines up with b.

    Both signals are put on a common fs grid, z-scored, cross-correlated; the peak
    within +-max_lag is refined by parabolic interpolation."""
    lo, hi = max(t_a[0], t_b[0]), min(t_a[-1], t_b[-1])
    grid = np.arange(lo, hi, 1 / fs)
    ya, yb = resample(t_a, a, grid), resample(t_b, b, grid)
    m = np.isfinite(ya) & np.isfinite(yb)
    ya, yb = ya.copy(), yb.copy()
    ya[~m] = 0
    yb[~m] = 0
    ya = (ya - ya[m].mean()) / (ya[m].std() + 1e-12) * m
    yb = (yb - yb[m].mean()) / (yb[m].std() + 1e-12) * m
    L = int(max_lag * fs)
    full = signal.correlate(ya, yb, mode="full")
    mid = len(yb) - 1
    seg = full[mid - L: mid + L + 1]
    k = int(np.argmax(seg))
    frac = 0.0
    if 0 < k < len(seg) - 1:
        y0, y1, y2 = seg[k - 1], seg[k], seg[k + 1]
        den = y0 - 2 * y1 + y2
        frac = 0.5 * (y0 - y2) / den if den != 0 else 0.0
    return (k - L + frac) / fs, seg


def vertical_acc_from_keypoints(t_cam, hip_z, fs_out=200.0):
    """Second derivative of MidHip height (m/s^2), on a fs_out grid, after a 4 Hz low-pass."""
    grid = np.arange(t_cam[0], t_cam[-1], 1 / fs_out)
    z = resample(t_cam, hip_z, grid)
    good = np.isfinite(z)
    z[~good] = np.interp(grid[~good], grid[good], z[good])
    sos = signal.butter(2, 4.0, fs=fs_out, output="sos")
    z = signal.sosfiltfilt(sos, z)
    return grid, np.gradient(np.gradient(z, grid), grid)


def align_imu_to_camera(imu, cam, max_lag=0.3):
    """Estimate the IMU clock offset against the camera clock.

    Rotation rates do not depend on where a sensor sits on a rigid trunk, so the IMU
    gyroscope is cross-correlated with the camera's trunk rotation rates (Neck-MidHip
    angles, low-passed at 4 Hz, differentiated): pitch-axis gyro vs forward-lean rate and
    roll-axis gyro vs sideways-lean rate (sign flipped: positive roll tilts the trunk
    toward -y). The axis with the stronger correlation peak (the one that actually moved)
    gives the lag to subtract from IMU timestamps. Returns (lag, curve, axis name)."""
    K = cam["kp"]
    fwd, lat = trunk_angles(np.where(np.isfinite(K), K, 0.0))
    good = np.isfinite(K[:, 8, 2]) & np.isfinite(K[:, 1, 2])
    best = None
    for name, cam_angle, axis in (("pitch", fwd, 1), ("roll", -lat, 0)):
        ang = np.interp(cam["t"], cam["t"][good], cam_angle[good])
        rate = np.gradient(lowpass(cam["t"], ang, 4.0), cam["t"])
        g = lowpass(imu["t"], imu["gyro"][:, axis], 4.0)
        lag, seg = estimate_lag(imu["t"], g, cam["t"], rate, max_lag=max_lag)
        if best is None or seg.max() > best[1].max():
            best = (lag, seg, name)
    return best


# ---------------------------------------------------------------- IMU features
def gravity_dir(acc, fs, fc=0.5):
    sos = signal.butter(2, fc, fs=fs, output="sos")
    g = signal.sosfiltfilt(sos, acc, axis=0) if len(acc) > 15 else np.repeat(acc.mean(0, keepdims=True), len(acc), 0)
    return g / (np.linalg.norm(g, axis=1, keepdims=True) + 1e-9)


def imu_window_features(acc, gyro, fs, g_ref=None):
    """Features of one waist-IMU window. acc in g, gyro in deg/s, any sensor orientation.

    svm_*            signal magnitude |a| statistics (g)
    jerk_max         max |d|a|/dt| (g/s)
    freefall_frac    fraction of samples with |a| < 0.6 g
    gyro_max/mean    angular speed |w| (deg/s); gyro_max is the peak trunk velocity
    tilt_change      largest change in the gravity direction inside the window (deg)
    lean_from_ref    angle between the window's mean gravity direction and the person's
                     calibration posture g_ref (deg); NaN without calibration
    sway_amp         std of horizontal acceleration, 0.1-3 Hz (g)
    step_count, step_time, step_time_cv   from peaks of vertical acceleration
    vert_vel_peak    peak vertical velocity from integrated vertical acc (m/s)
    """
    acc = np.asarray(acc, float)
    gyro = np.asarray(gyro, float)
    svm = np.linalg.norm(acc, axis=1)
    gd = gravity_dir(acc, fs)
    a_vert = np.sum(acc * gd, axis=1) - 1.0
    a_hor = np.linalg.norm(acc - (np.sum(acc * gd, axis=1, keepdims=True)) * gd, axis=1)
    ang = np.degrees(np.arccos(np.clip(gd @ gd[0], -1, 1)))
    mean_g = gd.mean(0)
    mean_g /= np.linalg.norm(mean_g) + 1e-9
    lean = float(np.degrees(np.arccos(np.clip(mean_g @ g_ref, -1, 1)))) if g_ref is not None else float("nan")
    gm = np.linalg.norm(gyro, axis=1)
    if len(acc) > 30:
        sos = signal.butter(2, [0.1, 3.0], btype="bandpass", fs=fs, output="sos")
        sway = float(np.std(signal.sosfiltfilt(sos, a_hor)))
        sos2 = signal.butter(2, [0.5, 3.0], btype="bandpass", fs=fs, output="sos")
        av = signal.sosfiltfilt(sos2, a_vert)
    else:
        sway, av = float(np.std(a_hor)), a_vert
    pk, _ = signal.find_peaks(av, height=0.08, distance=int(0.3 * fs))
    st = np.diff(pk) / fs
    vel = np.cumsum(signal.detrend(a_vert) * 9.81) / fs
    vel = signal.detrend(vel)
    return dict(
        svm_mean=float(svm.mean()), svm_std=float(svm.std()), svm_max=float(svm.max()),
        svm_min=float(svm.min()), svm_range=float(svm.max() - svm.min()),
        jerk_max=float(np.max(np.abs(np.diff(svm))) * fs) if len(svm) > 1 else 0.0,
        freefall_frac=float(np.mean(svm < 0.6)),
        gyro_max=float(gm.max()), gyro_mean=float(gm.mean()),
        tilt_change=float(ang.max()), lean_from_ref=lean, sway_amp=sway,
        step_count=int(len(pk)),
        step_time=float(st.mean()) if len(st) else float("nan"),
        step_time_cv=float(st.std() / st.mean()) if len(st) > 1 else float("nan"),
        vert_vel_peak=float(np.max(np.abs(vel))),
    )


def sliding_windows(n, fs, window_s=WINDOW_S, hop_s=HOP_S):
    w, h = int(round(window_s * fs)), int(round(hop_s * fs))
    return [(s, s + w) for s in range(0, n - w + 1, h)]


# ---------------------------------------------------------------- camera features
def sit_to_stand(t, hip_z, pitch_deg):
    """Segment one sit-to-stand from MidHip height and trunk pitch (camera).

    start    beginning of the trunk-flexion run that peaks near seat-off: from the peak
             forward lean (within 1.5 s before / 0.5 s after seat-off), step back to the
             last sample with flexion velocity below 5 deg/s
    seat_off hip rises 3 cm above the seated level (median of first 2 s)
    end      hip reaches 95% of the seated -> standing height change
    """
    z = np.asarray(hip_z, float)
    good = np.isfinite(z)
    z = lowpass(t, np.interp(t, t[good], z[good]), 3.0)
    pitch_deg = lowpass(t, np.nan_to_num(np.asarray(pitch_deg, float)), 2.0)
    seated = np.median(z[t < t[0] + 2.0])
    standing = np.percentile(z, 95)
    i_off = int(np.argmax(z > seated + 0.03))
    i_end = int(np.argmax(z > seated + 0.95 * (standing - seated)))
    pv = np.gradient(pitch_deg, t)
    near = np.nonzero((t >= t[i_off] - 1.5) & (t <= t[i_off] + 0.5))[0]
    i_peak = int(near[np.argmax(pitch_deg[near])]) if len(near) else i_off
    slow = np.nonzero((t <= t[i_peak]) & (pv < 5))[0]
    i_start = int(slow[-1]) + 1 if len(slow) else i_off
    hip_vz = np.gradient(z, t)
    return dict(start=float(t[i_start]), seat_off=float(t[i_off]), end=float(t[i_end]),
                duration=float(t[i_end] - t[i_start]),
                peak_trunk_vel=float(np.max(np.abs(pv[i_start:i_end + 1]))) if i_end > i_start else float("nan"),
                liftoff_vel=float(hip_vz[i_off]))


def lowpass(t, x, fc):
    fs = 1.0 / np.median(np.diff(t))
    sos = signal.butter(2, fc, fs=fs, output="sos")
    return signal.sosfiltfilt(sos, x)


def trunk_angles(K):
    """Sagittal (forward) and lateral trunk lean (deg) from Neck - MidHip."""
    v = K[:, 1] - K[:, 8]
    fwd = np.degrees(np.arctan2(v[:, 0], v[:, 2]))
    lat = np.degrees(np.arctan2(v[:, 1], v[:, 2]))
    return fwd, lat


def gait_events(t, K, lift_z=0.12, contact_z=0.10):
    """Foot contact / lift-off from ankle height (camera), low-passed at 4 Hz, with
    hysteresis: lift when height > lift_z, contact when it falls back below contact_z.
    Returns events and gait features."""
    ev = []
    contact = {}
    for side, idx in (("L", 14), ("R", 11)):
        z = lowpass(t, np.nan_to_num(K[:, idx, 2], nan=0.08), 4.0)
        on = np.ones(len(z), bool)
        state = True
        for i, v in enumerate(z):
            if state and v > lift_z:
                state = False
            elif not state and v < contact_z:
                state = True
            on[i] = state
        contact[side] = on
        d = np.diff(on.astype(int))
        for i in np.nonzero(d == 1)[0]:
            ev.append((float(t[i + 1]), side, "contact"))
        for i in np.nonzero(d == -1)[0]:
            ev.append((float(t[i + 1]), side, "lift"))
    ev.sort()
    strikes = [e for e in ev if e[2] == "contact"]
    st = np.diff([e[0] for e in strikes])
    feats = dict(step_time=float(np.mean(st)) if len(st) else float("nan"),
                 step_time_cv=float(np.std(st) / np.mean(st)) if len(st) > 1 else float("nan"))
    # stride length: same-foot successive contacts
    sl = []
    for side, idx in (("L", 14), ("R", 11)):
        ts = [e[0] for e in strikes if e[1] == side]
        xs = [K[np.searchsorted(t, x), idx, 0] for x in ts]
        sl += list(np.abs(np.diff(xs)))
    feats["stride_length"] = float(np.mean(sl)) if sl else float("nan")
    if strikes:
        m = (t >= strikes[0][0]) & (t <= strikes[-1][0])
        both = contact["L"] & contact["R"]
        feats["double_support"] = float(both[m].mean()) if m.any() else float("nan")
        hy = K[m, 8, 1]
        feats["sway_amplitude"] = float(np.nanmax(hy) - np.nanmin(hy)) if m.any() else float("nan")
    return ev, feats


def camera_window_features(t, K, conf):
    """Per-window camera features. hips_visible=0 marks the window where the camera lost
    the hips; dependent features are NaN and the display names the missing sensor."""
    fwd, lat = trunk_angles(K)
    hips_ok = conf[:, [8, 9, 12]].min(1) > 0.5
    base_mid = 0.5 * (K[:, 11] + K[:, 14])
    com = 0.55 * K[:, 8] + 0.45 * K[:, 1]
    com_disp = np.linalg.norm((com - base_mid)[:, :2], axis=1)
    return dict(lean_fwd_max=float(np.nanmax(fwd)) if hips_ok.any() else float("nan"),
                lean_lat_max=float(np.nanmax(np.abs(lat))) if hips_ok.any() else float("nan"),
                com_disp_max=float(np.nanmax(com_disp)) if hips_ok.any() else float("nan"),
                hips_visible=int(hips_ok.all()))


def insole_window_features(t, load_l, load_r, cop_x, cop_y):
    """COP path length (m), weight-shift asymmetry (|L-R|/(L+R)), time to stable stance (s):
    first time after which COP speed stays below 5 cm/s for 1 s (NaN if never)."""
    dx, dy = np.diff(cop_x), np.diff(cop_y)
    path = float(np.sum(np.hypot(dx, dy)))
    asym = float(np.mean(np.abs(load_l - load_r) / (load_l + load_r + 1e-9)))
    speed = np.hypot(dx, dy) / np.diff(t)
    fs = 1 / np.median(np.diff(t))
    w = int(fs)
    stable = float("nan")
    for i in range(0, len(speed) - w):
        if np.all(speed[i:i + w] < 0.05):
            stable = float(t[i] - t[0])
            break
    return dict(cop_path=path, weight_asym=asym, time_to_stable=stable)
