"""Seeded, deterministic simulator of one person rising from a chair.

ILLUSTRATION ONLY. Nothing here is a trained model or a recording. The
simulator exists so every pipeline stage has a stream to show, with the
sampling rates of the proposal:

    waist IMU   200 Hz  6-axis (accelerometer in g, gyroscope in deg/s)
    EEG         500 Hz  AF7, AF8 (microvolts, mastoid reference)
    depth cam    30 fps 25 body keypoints (BODY_25 order, metres)
    insoles     100 Hz  ASSUMED rate: the proposal does not give one

All streams are evaluated from one analytic body model on their own
timestamps, so rates and threshold crossings can be checked numerically.

Three scenarios share the same person, room and seed:
    "ordinary": a normal chair rise (forward lean up to ~40 deg), then three short steps
                with a rollator (kept short so the walk stays clear of the parked robot)
    "unsteady": a slow rise with growing sideways sway; a sideways lean to the person's
                right (first visible loss of balance, defined below) and a recovery
    "fall":     the same slow rise, sway and lean, but no recovery: the body topples to the
                person's right like a rigid body pivoting at the feet, and lies on its side.
                Impact = first floor contact (by construction, see FALL_CONTACT_DEG).
"""
from __future__ import annotations

import numpy as np

G = 9.81
RATES = {"imu": 200.0, "eeg": 500.0, "cam": 30.0, "insole": 100.0}
IMU_LATENCY_S = 0.040  # BLE latency added to IMU timestamps; recovered in alignment

BODY25 = [
    "Nose", "Neck", "RShoulder", "RElbow", "RWrist", "LShoulder", "LElbow", "LWrist",
    "MidHip", "RHip", "RKnee", "RAnkle", "LHip", "LKnee", "LAnkle", "REye", "LEye",
    "REar", "LEar", "LBigToe", "LSmallToe", "LHeel", "RBigToe", "RSmallToe", "RHeel",
]
BONES = [
    (1, 0), (1, 2), (2, 3), (3, 4), (1, 5), (5, 6), (6, 7), (1, 8), (8, 9), (9, 10),
    (10, 11), (8, 12), (12, 13), (13, 14), (0, 15), (0, 16), (15, 17), (16, 18),
    (14, 19), (19, 20), (14, 21), (11, 22), (22, 23), (11, 24),
]

# segment lengths (m) for a 1.65 m adult
SHANK, THIGH, TRUNK, NECK_HEAD, UPPER_ARM, FOREARM = 0.42, 0.43, 0.50, 0.22, 0.29, 0.26
HIP_HALF, SHOULDER_HALF, ANKLE_Z = 0.13, 0.19, 0.08

STEP_M = 0.35  # step length with a rollator (m)

SCENARIOS = {
    # t_rise: rise start; dur: rise duration; flex: peak trunk flexion (deg)
    "ordinary": dict(duration=24.0, t_rise=6.0, dur=2.0, flex=40.0, walk=(10.0, 12.2),
                     sway_start=None, onset=None, lean_deg=0.0, hip_occlusion=(15.0, 15.6)),
    # unsteady: slow rise, weak flexion momentum, sway grows, lean to the person's RIGHT
    # (positive roll), then recovery
    "unsteady": dict(duration=24.0, t_rise=6.0, dur=3.2, flex=24.0, walk=None,
                     sway_start=6.8, onset=None, lean_deg=13.0, hip_occlusion=None,
                     lean_t=10.6, recover_t=13.0),
    # fall: identical to "unsteady" until the lean reaches its plateau (lean_t + 0.9 s), then
    # the body keeps rotating to the right under gravity instead of recovering
    "fall": dict(duration=24.0, t_rise=6.0, dur=3.2, flex=24.0, walk=None,
                 sway_start=6.8, onset=None, lean_deg=13.0, hip_occlusion=None,
                 lean_t=10.6, recover_t=None, fall_t=11.5),
}
# rigid body of height 1.65 m pivoting at the feet: theta'' = (3 g / (2 L)) sin(theta)
FALL_K = 3 * G / (2 * 1.65)
FALL_CONTACT_DEG = 74.0  # first floor contact (hip and shoulder reach the floor): impact mark
FALL_STOP_DEG = 80.0  # lying on the side (short of 90 deg because of body thickness)
ONSET_LEAN_DEG = 5.0  # "first visible loss of balance" in the simulator: |roll| > 5 deg


def smoothstep(x):
    x = np.clip(x, 0.0, 1.0)
    return x * x * (3 - 2 * x)


def fall_profile(theta0_deg):
    """Roll (deg) after the fall starts, as (tau, theta) on a 0.1 ms grid, plus the time of
    first floor contact. Starts at rest at theta0, rotates under gravity until FALL_CONTACT_DEG,
    then decelerates uniformly to rest at FALL_STOP_DEG (the impact)."""
    dt = 1e-4
    th, w = np.radians(theta0_deg), 0.0
    taus, ths = [0.0], [th]
    while th < np.radians(FALL_CONTACT_DEG):
        w += FALL_K * np.sin(th) * dt
        th += w * dt
        taus.append(taus[-1] + dt)
        ths.append(th)
    t_contact, th_c, w_c = taus[-1], th, w
    t_stop = 2 * np.radians(FALL_STOP_DEG - FALL_CONTACT_DEG) / w_c
    u = np.arange(dt, t_stop + dt, dt)
    u = np.minimum(u, t_stop)
    taus += list(t_contact + u)
    ths += list(th_c + w_c * u - 0.5 * (w_c / t_stop) * u ** 2)
    return np.array(taus), np.degrees(np.array(ths)), t_contact, t_stop


def _roll_deg(t, sc, rng_phase):
    """Lateral roll of the body about the floor x-axis (deg). Positive roll tilts the body
    toward -y, i.e. to the person's right (x forward, y left, z up)."""
    quiet = 0.4 * np.sin(2 * np.pi * 0.25 * t + rng_phase)  # quiet postural sway
    if sc["sway_start"] is None:
        return quiet
    rec = sc.get("recover_t")
    grow = smoothstep((t - sc["sway_start"]) / 3.0)
    lean = sc["lean_deg"] * smoothstep((t - sc["lean_t"]) / 0.9)
    if rec is not None:
        grow = grow * (1 - smoothstep((t - rec) / 1.5))
        lean = lean * (1 - smoothstep((t - rec) / 1.6))
    sway = 3.2 * grow * np.sin(2 * np.pi * 0.9 * (t - sc["sway_start"]))
    if sc.get("fall_t") is None:
        return quiet + sway + lean
    # fall: the lean is at its plateau (zero rate) at fall_t; from there the pendulum takes over
    tau, th, t_contact, _ = fall_profile(sc["lean_deg"])
    after = t >= sc["fall_t"]
    still = 1 - smoothstep((t - sc["fall_t"] - t_contact) / 0.4)  # sway fades once lying
    fall = np.interp(t - sc["fall_t"], tau, th)
    return np.where(after, (quiet + sway) * still + fall, quiet + sway + lean)


def body_state(t, sc, rng_phase=0.3, steps=None):
    """Pelvis position, trunk pitch, roll and ankle positions at times t (vectorised)."""
    t = np.asarray(t, float)
    s = (t - sc["t_rise"]) / sc["dur"]  # rise progress
    # trunk pitch (deg forward): seated 12, flexion peak during momentum phase, standing 4
    pitch = 12 + (sc["flex"] - 12) * np.exp(-((s - 0.35) / 0.15) ** 2)
    pitch = np.where(s > 0.35, 4 + (sc["flex"] - 4) * np.exp(-((s - 0.35) / 0.22) ** 2), pitch)
    pitch = np.where(s < -0.6, 12.0, pitch)
    # pelvis: seated (x=0.00, z=0.55) -> standing over the feet (x=0.30, z=0.93)
    up = smoothstep((s - 0.30) / 0.60)
    px = 0.30 * smoothstep((s - 0.15) / 0.60)
    pz = 0.55 + 0.38 * up
    py = np.zeros_like(t)
    ax_l = np.full_like(t, 0.38)
    ax_r = np.full_like(t, 0.38)
    az_l = np.full_like(t, ANKLE_Z)
    az_r = np.full_like(t, ANKLE_Z)
    if sc["walk"] is not None and steps is not None:
        # foot x positions: cumulative steps, alternating feet; swing lasts 0.36 s
        fx = {"L": np.full_like(t, 0.38), "R": np.full_like(t, 0.38)}
        fz = {"L": np.full_like(t, ANKLE_Z), "R": np.full_like(t, ANKLE_Z)}
        pos = {"L": 0.38, "R": 0.38}
        for k, (ts, side) in enumerate(steps):
            other = "R" if side == "L" else "L"
            target = pos[other] + STEP_M if k > 0 else pos[side] + STEP_M / 2
            ph = np.clip((t - ts) / 0.36, 0, 1)
            moving = (t >= ts)
            fx[side] = np.where(moving, pos[side] + (target - pos[side]) * smoothstep(ph), fx[side])
            fz[side] = np.where((t >= ts) & (t <= ts + 0.36), ANKLE_Z + 0.07 * np.sin(np.pi * ph), fz[side])
            pos[side] = target
        ax_l, ax_r, az_l, az_r = fx["L"], fx["R"], fz["L"], fz["R"]
        # pelvis progresses at constant speed with smooth 0.6 s speed ramps (no jolts)
        t0, t1 = steps[0][0], steps[-1][0] + 0.36
        v = (0.5 * (pos["L"] + pos["R"]) - 0.30) / (t1 - t0)

        def ramp_int(tau):
            u = np.clip(tau / 0.6, 0, 1)
            return np.where(tau <= 0.6, 0.6 * (u ** 3 - u ** 4 / 2), 0.3 + (tau - 0.6))

        px = np.where(t >= t0, 0.30 + v * (ramp_int(t - t0) - ramp_int(t - t1)), px)
        st = np.mean(np.diff([s_[0] for s_ in steps]))
        env = smoothstep((t - steps[0][0]) / 0.6) * (1 - smoothstep((t - steps[-1][0] - 0.2) / 0.6))
        pz = pz + env * 0.018 * (np.cos(2 * np.pi * (t - steps[0][0]) / st) - 1) / 2
        py = py + env * 0.025 * np.sin(np.pi * (t - steps[0][0]) / st)
    roll = _roll_deg(t, sc, rng_phase)
    return dict(px=px, py=py, pz=pz, pitch=pitch, roll=roll, alx=ax_l, arx=ax_r, alz=az_l, arz=az_r)


def make_steps(sc, rng):
    if sc["walk"] is None:
        return None
    w0, w1 = sc["walk"]
    steps, t, side = [], w0, "R"
    while t < w1 - 0.6:
        steps.append((t, side))
        t += 0.62 + rng.normal(0, 0.025)  # step time 0.62 s, small variability
        side = "L" if side == "R" else "R"
    return steps


def _ik_knee(hip, ankle):
    """Two-link inverse kinematics in the sagittal plane; knee bends forward (+x)."""
    d = hip - ankle
    L = np.clip(np.linalg.norm(d[..., [0, 2]], axis=-1), 1e-6, SHANK + THIGH - 1e-4)
    # angle at ankle between ankle->hip and ankle->knee
    cos_a = (SHANK ** 2 + L ** 2 - THIGH ** 2) / (2 * SHANK * L)
    a = np.arccos(np.clip(cos_a, -1, 1))
    base = np.arctan2(d[..., 2], d[..., 0])  # direction ankle->hip in x-z
    ang = base - a  # rotate toward +x so the knee sits in front
    knee = ankle.copy()
    knee[..., 0] = ankle[..., 0] + SHANK * np.cos(ang)
    knee[..., 2] = ankle[..., 2] + SHANK * np.sin(ang)
    knee[..., 1] = 0.5 * (hip[..., 1] + ankle[..., 1])
    return knee


def _rot_x(points, roll_deg):
    """Rotate points (..., 25, 3) about the floor x-axis by roll (deg)."""
    r = np.deg2rad(roll_deg)[..., None]
    y, z = points[..., 1], points[..., 2]
    out = points.copy()
    out[..., 1] = y * np.cos(r) - z * np.sin(r)
    out[..., 2] = y * np.sin(r) + z * np.cos(r)
    return out


def keypoints(t, sc, steps, rng_phase=0.3):
    """25 keypoints (n, 25, 3) in metres. x forward (toward the robot), y left, z up."""
    b = body_state(t, sc, rng_phase, steps)
    n = len(np.atleast_1d(t))
    K = np.zeros((n, 25, 3))
    P = np.stack([b["px"], b["py"], b["pz"]], -1)
    th = np.deg2rad(b["pitch"])
    trunk = np.stack([np.sin(th), np.zeros(n), np.cos(th)], -1)
    neck = P + TRUNK * trunk
    head_dir = np.stack([np.sin(th * 0.7), np.zeros(n), np.cos(th * 0.7)], -1)
    nose = neck + NECK_HEAD * head_dir + np.array([0.09, 0, -0.02])
    K[:, 8] = P
    K[:, 1] = neck
    K[:, 0] = nose
    for i, sgn in ((9, -1), (12, 1)):  # RHip, LHip
        K[:, i] = P + np.array([0, sgn * HIP_HALF, 0])
    A_r = np.stack([b["arx"], np.full(n, -0.11), b["arz"]], -1)
    A_l = np.stack([b["alx"], np.full(n, 0.11), b["alz"]], -1)
    K[:, 11], K[:, 14] = A_r, A_l
    K[:, 10] = _ik_knee(K[:, 9], A_r)
    K[:, 13] = _ik_knee(K[:, 12], A_l)
    for sh, el, wr, sgn in ((2, 3, 4, -1), (5, 6, 7, 1)):
        S = neck + np.array([0, sgn * SHOULDER_HALF, -0.03])
        arm = np.stack([np.sin(th * 0.4 + 0.15), np.zeros(n), -np.cos(th * 0.4 + 0.15)], -1)
        E = S + UPPER_ARM * arm
        fore = np.stack([np.sin(th * 0.4 + 0.9), np.zeros(n), -np.cos(th * 0.4 + 0.9)], -1)
        K[:, sh], K[:, el], K[:, wr] = S, E, E + FOREARM * fore
    for i, (dx, dy) in zip((15, 16, 17, 18), ((0.0, -0.035), (0.0, 0.035), (-0.08, -0.075), (-0.08, 0.075))):
        K[:, i] = nose + np.array([dx - 0.02, dy, 0.04])
    for ank, big, small, heel, sgn in ((14, 19, 20, 21, 1), (11, 22, 23, 24, -1)):
        A = K[:, ank]
        K[:, big] = A + np.array([0.17, sgn * 0.02, -0.07])
        K[:, small] = A + np.array([0.15, sgn * 0.06, -0.07])
        K[:, heel] = A + np.array([-0.05, 0, -0.07])
    return _rot_x(K, b["roll"]), b


def imu(t_true, sc, steps, rng, rng_phase=0.3):
    """Waist IMU on the lower back. Returns acc (g) and gyro (deg/s), sensor frame:
    x forward, y left, z up when standing upright."""
    dt = 1e-3

    def waist(tt):
        K, b = keypoints(tt, sc, steps, rng_phase)
        return K[:, 8] + np.array([-0.12, 0, 0.05]), b

    p0, b0 = waist(t_true)
    pm, _ = waist(t_true - dt)
    pp, bp = waist(t_true + dt)
    acc_lin = (pp - 2 * p0 + pm) / dt ** 2  # m/s^2, world frame
    f = acc_lin + np.array([0, 0, G])  # specific force
    pitch = np.deg2rad(0.7 * b0["pitch"])  # pelvis follows ~70% of trunk pitch
    roll = np.deg2rad(b0["roll"])
    # world -> sensor: undo roll (about x) then pitch (about y)
    fy = f[:, 1] * np.cos(roll) + f[:, 2] * np.sin(roll)
    fz1 = -f[:, 1] * np.sin(roll) + f[:, 2] * np.cos(roll)
    fx = f[:, 0] * np.cos(pitch) - fz1 * np.sin(pitch)
    fz = f[:, 0] * np.sin(pitch) + fz1 * np.cos(pitch)
    acc = np.stack([fx, fy, fz], -1) / G
    gyro = np.stack([
        (bp["roll"] - b0["roll"]) / dt,
        0.7 * (bp["pitch"] - b0["pitch"]) / dt,
        np.zeros_like(t_true),
    ], -1)
    acc = acc + rng.normal(0, 0.012, acc.shape) + np.array([0.01, -0.006, 0.004])
    gyro = gyro + rng.normal(0, 0.8, gyro.shape) + np.array([0.3, -0.2, 0.1])
    return acc, gyro


def eeg(t, sc, rng):
    """Two frontal channels (uV): 1/f background, alpha, theta, blinks, movement EMG,
    60 Hz mains and slow drift. Returns AF7, AF8, blink times."""
    n = len(t)
    fs = RATES["eeg"]

    def pink(nn):
        X = np.fft.rfft(rng.normal(size=nn))
        f = np.fft.rfftfreq(nn, 1 / fs)
        X[1:] /= np.sqrt(f[1:])
        X[0] = 0
        x = np.fft.irfft(X, nn)
        return x / x.std()

    moving = np.zeros(n)
    s = (t - sc["t_rise"]) / sc["dur"]
    moving += ((s > -0.1) & (s < 1.1)).astype(float)
    if sc["walk"]:
        moving += ((t > sc["walk"][0]) & (t < sc["walk"][1])).astype(float)
    if sc.get("lean_t"):
        end = sc["recover_t"] + 1.5 if sc.get("recover_t") else sc["fall_t"] + 2.5
        moving += ((t > sc["lean_t"]) & (t < end)).astype(float)
    moving = np.clip(moving, 0, 1)
    alpha_amp = 7.0 * (1 - 0.5 * moving)  # alpha drops with activity
    out = []
    blink_times = []
    tt = 1.2 + rng.exponential(3.5)
    while tt < t[-1] - 0.5:
        blink_times.append(tt)
        tt += 1.0 + rng.exponential(3.0)  # ~15 blinks / min
    blinks = np.zeros(n)
    for bt in blink_times:
        blinks += 140 * np.exp(-0.5 * ((t - bt) / 0.07) ** 2)
    emg_base = rng.normal(size=n)
    for ch, (gain, ph, asym) in enumerate(((0.92, 0.0, 1.0), (1.0, 0.6, 1.12))):
        x = 9.0 * pink(n)
        x += asym * alpha_amp * np.sin(2 * np.pi * 10.2 * t + ph) * (1 + 0.3 * np.sin(2 * np.pi * 0.11 * t))
        x += 4.0 * np.sin(2 * np.pi * 6.1 * t + 2 * ph)
        x += 2.5 * np.sin(2 * np.pi * 21.0 * t + ph)
        x += gain * blinks
        x += 10.0 * moving * (0.7 * emg_base + 0.3 * rng.normal(size=n)) * (1 + 0.2 * ch)  # muscle
        x += 12.0 * np.sin(2 * np.pi * 60.0 * t + 0.4)  # mains
        x += 25.0 * np.sin(2 * np.pi * 0.07 * t + ph)  # electrode drift
        out.append(x)
    return out[0], out[1], np.array(blink_times)


def insoles(t, K):
    """Assumed 100 Hz insoles: load share per foot (fraction of body weight) and centre
    of pressure (m) from the centre of mass projected between the feet."""
    com = 0.55 * K[:, 8] + 0.45 * K[:, 1]
    la, ra = K[:, 14], K[:, 11]
    seated = K[:, 8, 2] < 0.70
    lift = np.clip((K[:, 8, 2] - 0.55) / 0.15, 0, 1)
    on_floor_l = (la[:, 2] < 0.10).astype(float)
    on_floor_r = (ra[:, 2] < 0.10).astype(float)
    span = ra[:, 1] - la[:, 1]
    w_r = np.clip((com[:, 1] - la[:, 1]) / np.where(np.abs(span) < 1e-6, 1e-6, span), 0, 1)
    w_r = np.where(on_floor_l == 0, 1.0, np.where(on_floor_r == 0, 0.0, w_r))
    total = np.where(seated, 0.25 + 0.75 * lift, 1.0)
    copx = (1 - w_r) * la[:, 0] + w_r * ra[:, 0] + 0.03
    copy = (1 - w_r) * la[:, 1] + w_r * ra[:, 1]
    return dict(load_l=total * (1 - w_r), load_r=total * w_r, cop_x=copx, cop_y=copy)


def simulate(name: str, seed: int = 7):
    """Generate every stream for one scenario. Deterministic for a given seed."""
    sc = SCENARIOS[name]
    rng = np.random.default_rng(seed)
    steps = make_steps(sc, np.random.default_rng(seed + 1))
    T = sc["duration"]
    out = {"scenario": name, "seed": seed, "duration_s": T, "label": "SIMULATED", "streams": {}}
    # IMU: sample k measured at true time k/200, stamped with BLE latency on the robot clock
    t_imu_true = np.arange(0, T, 1 / RATES["imu"])
    acc, gyro = imu(t_imu_true, sc, steps, rng)
    out["streams"]["imu"] = dict(t=t_imu_true + IMU_LATENCY_S, acc=acc, gyro=gyro, rate_hz=RATES["imu"],
                                 units={"acc": "g", "gyro": "deg/s"})
    t_cam = np.arange(0, T, 1 / RATES["cam"])
    K, b = keypoints(t_cam, sc, steps)
    K = K + rng.normal(0, 0.012, K.shape)  # depth keypoint noise ~1.2 cm
    conf = np.ones(K.shape[:2])
    if sc["hip_occlusion"]:
        o0, o1 = sc["hip_occlusion"]
        m = (t_cam >= o0) & (t_cam < o1)
        conf[np.ix_(m, [8, 9, 12])] = 0.0
        K[np.ix_(m, [8, 9, 12])] = np.nan
    out["streams"]["cam"] = dict(t=t_cam, kp=K, conf=conf, rate_hz=RATES["cam"], names=BODY25, bones=BONES)
    t_eeg = np.arange(0, T, 1 / RATES["eeg"])
    af7, af8, blink_t = eeg(t_eeg, sc, rng)
    out["streams"]["eeg"] = dict(t=t_eeg, AF7=af7, AF8=af8, rate_hz=RATES["eeg"], units="uV", true_blinks=blink_t)
    t_ins = np.arange(0, T, 1 / RATES["insole"])
    Ki, _ = keypoints(t_ins, sc, steps)
    out["streams"]["insole"] = dict(t=t_ins, rate_hz=RATES["insole"], rate_assumed=True, **insoles(t_ins, Ki))
    # ground truth for checks
    t_fine = np.arange(0, T, 1e-3)
    bf = body_state(t_fine, sc, 0.3, steps)
    onset = None
    over = np.nonzero(np.abs(bf["roll"]) > ONSET_LEAN_DEG)[0]
    if len(over):
        onset = float(t_fine[over[0]])
    out["truth"] = dict(
        rise_start=sc["t_rise"], rise_end=sc["t_rise"] + sc["dur"], onset_mark=onset,
        onset_rule=f"first time |sideways lean| > {ONSET_LEAN_DEG} deg (first visible loss of balance, by construction)",
        imu_latency_s=IMU_LATENCY_S, steps=[(float(a), s) for a, s in steps] if steps else [],
        hip_occlusion=sc["hip_occlusion"], max_pitch=float(bf["pitch"].max()), max_roll=float(np.abs(bf["roll"]).max()),
        impact_mark=None, fall_side=None,
    )
    if sc.get("fall_t") is not None:
        _, _, t_contact, t_stop = fall_profile(sc["lean_deg"])
        roll_end = float(bf["roll"][-1])
        Kend, _ = keypoints(np.array([T - 0.01]), sc, steps)
        out["truth"].update(
            impact_mark=float(sc["fall_t"] + t_contact),
            impact_rule=f"first floor contact: body roll reaches {FALL_CONTACT_DEG} deg (by construction)",
            impact_stop_s=float(t_stop),
            fall_side="right" if roll_end > 0 else "left",
            fall_side_rule="sign of the final roll: positive roll tilts the body toward -y, the person's right",
            landing_points={k: [round(float(v), 3) for v in Kend[0, i, :2]] for k, i in
                            (("pelvis", 8), ("neck", 1), ("nose", 0), ("right_shoulder", 2), ("left_shoulder", 5))})
    return out
