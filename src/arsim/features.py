"""Feature-level fusion: every stream's 4 s window joined on the shared window end time
(1 s hop), plus the human-readable definition of every feature (shown on hover)."""
from __future__ import annotations

import numpy as np

from . import eeg as E
from . import motion as M

FEATURE_DEFS = {
    # EEG (AF7/AF8)
    "alpha_power": ("EEG", "log10 uV^2", "Frontal alpha (8-12 Hz) power, mean of AF7 and AF8, Welch PSD of the cleaned 4 s window."),
    "theta_beta": ("EEG", "ratio", "Theta (4-8 Hz) power divided by beta (13-30 Hz) power; rises with drowsiness."),
    "blink_rate": ("EEG", "per min", "Blinks detected on the derived EOG channel inside the window, scaled to per minute."),
    "alpha_asym": ("EEG", "ln ratio", "Frontal alpha asymmetry: ln(alpha AF8) - ln(alpha AF7)."),
    "muscle_flag": ("EEG", "0/1", "1 when 30-45 Hz power exceeds 35% of 1-45 Hz power: muscle artefact flagged, not removed."),
    # waist IMU
    "svm_max": ("IMU", "g", "Peak acceleration magnitude |a| in the window. The waist-threshold baseline uses only this."),
    "svm_min": ("IMU", "g", "Lowest |a|; near 0 g during free fall."),
    "svm_mean": ("IMU", "g", "Mean |a|."),
    "svm_std": ("IMU", "g", "Standard deviation of |a|."),
    "svm_range": ("IMU", "g", "Max minus min |a|."),
    "jerk_max": ("IMU", "g/s", "Largest rate of change of |a|."),
    "freefall_frac": ("IMU", "fraction", "Share of samples with |a| < 0.6 g."),
    "gyro_max": ("IMU", "deg/s", "Peak trunk angular speed |w| (peak trunk velocity). Also gates the Act level."),
    "gyro_mean": ("IMU", "deg/s", "Mean trunk angular speed."),
    "tilt_change": ("IMU", "deg", "Largest change of the gravity direction inside the window."),
    "lean_from_ref": ("IMU", "deg", "Trunk lean: angle between the window's gravity direction and the calibration posture."),
    "sway_amp": ("IMU", "g", "Sway amplitude: std of horizontal acceleration, 0.1-3 Hz."),
    "step_count": ("IMU", "count", "Steps detected as peaks of vertical acceleration (0.5-3 Hz)."),
    "step_time": ("IMU", "s", "Mean time between detected steps."),
    "step_time_cv": ("IMU", "ratio", "Step-time variability: std / mean of step times."),
    "vert_vel_peak": ("IMU", "m/s", "Peak vertical velocity from integrated vertical acceleration (momentum per kg)."),
    # camera
    "lean_fwd_max": ("Camera", "deg", "Largest forward trunk lean (Neck - MidHip vs vertical). Large in every ordinary chair rise."),
    "lean_lat_max": ("Camera", "deg", "Largest sideways trunk lean."),
    "com_disp_max": ("Camera", "m", "Largest horizontal distance of the centre of mass from the middle of the feet."),
    "hips_visible": ("Camera", "0/1", "0 when the camera lost the hips in the window; the display names the missing sensor."),
    # insoles
    "cop_path": ("Insoles", "m", "Centre-of-pressure path length in the window."),
    "weight_asym": ("Insoles", "ratio", "Weight-shift asymmetry |L - R| / (L + R)."),
    "time_to_stable": ("Insoles", "s", "Time until centre-of-pressure speed stays below 5 cm/s for 1 s (blank if never)."),
}

# sit-to-stand and gait features are per event, not per window
EVENT_FEATURE_DEFS = {
    "sts_duration": ("Camera", "s", "Sit-to-stand duration: trunk-flexion start to 95% of standing hip height."),
    "peak_trunk_vel": ("Camera", "deg/s", "Peak trunk flexion/extension velocity during the rise."),
    "liftoff_vel": ("Camera", "m/s", "Hip vertical velocity at seat-off (momentum at lift-off, per kg)."),
    "step_time": ("Camera", "s", "Mean time between successive foot contacts."),
    "step_time_cv": ("Camera", "ratio", "Step-time variability (std / mean)."),
    "stride_length": ("Camera", "m", "Distance between successive contacts of the same foot."),
    "double_support": ("Camera", "fraction", "Share of walking time with both feet on the floor."),
    "sway_amplitude": ("Camera", "m", "Peak-to-peak sideways hip motion while walking."),
}


def fuse_windows(sim, imu_lag_s, calib_s=5.0):
    """One row per 1 s tick: IMU (aligned), camera, EEG and insole features of the 4 s
    window ending at that tick."""
    s = sim["streams"]
    imu, cam, ee, ins = s["imu"], s["cam"], s["eeg"], s["insole"]
    t_imu = imu["t"] - imu_lag_s
    cal = t_imu < calib_s
    g_ref = imu["acc"][cal].mean(0)
    g_ref /= np.linalg.norm(g_ref)
    pp = E.preprocess(ee["AF7"], ee["AF8"], ee["rate_hz"])
    erows = {round(r["t_end"], 3): r for r in E.window_features(*pp["stages"]["clean"], ee["rate_hz"], pp["blink_times"])}
    rows = []
    for te in np.arange(M.WINDOW_S, sim["duration_s"] + 1e-9, M.HOP_S):
        r = {"t_end": float(te)}
        mi = (t_imu > te - M.WINDOW_S) & (t_imu <= te)
        r.update(M.imu_window_features(imu["acc"][mi], imu["gyro"][mi], imu["rate_hz"], g_ref=g_ref))
        mc = (cam["t"] > te - M.WINDOW_S) & (cam["t"] <= te)
        r.update(M.camera_window_features(cam["t"][mc], cam["kp"][mc], cam["conf"][mc]))
        e = erows.get(round(float(te), 3))
        if e:
            r.update({k: e[k] for k in ("alpha_power", "theta_beta", "blink_rate", "alpha_asym", "muscle_flag")})
        mn = (ins["t"] > te - M.WINDOW_S) & (ins["t"] <= te)
        r.update(M.insole_window_features(ins["t"][mn], ins["load_l"][mn], ins["load_r"][mn], ins["cop_x"][mn], ins["cop_y"][mn]))
        rows.append(r)
    return rows, pp
