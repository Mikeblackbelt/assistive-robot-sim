"""Pre-impact windows for SisFall (cluster job, see jobs/train_v2.sbatch).

    python scripts/prep_preimpact.py --raw <data/raw> --trials <data/proc/sisfall_trials.json> --out <dir> [--smoke]

For every SisFall trial: 1 s windows of the 200 Hz waist IMU every 0.1 s. Every feature uses only
samples inside its window, so nothing after the window's end time leaks in (filters run inside the
window). Writes preimpact_windows.npz with X, names, te (window end, s), trial (index into
sisfall_trials.json). Labels are assigned by train_v2.py from the pre-registered config.

Extra features beside motion.imu_window_features:
  vz_end        vertical velocity over the last 0.5 s (m/s, negative = moving down), from the
                acceleration along the window's gravity direction minus 1 g, not detrended
  svm_last      mean |a| over the last 0.1 s (g); low values mean free fall
  tilt_rate_max max over the last 0.25 s of the trunk tilt rate (deg/s): angular speed about
                horizontal axes (component of the gyro vector perpendicular to gravity)
  tilt_rate_hold min over the last 0.1 s of the tilt rate: "tilt rate above X for 0.1 s" is
                tilt_rate_hold > X (the waist-only fast-trigger rule)
  gyro_max_last max |w| over the last 0.25 s (deg/s)
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from multiprocessing import Pool

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
from arsim import datasets as D  # noqa: E402
from arsim import motion as M  # noqa: E402

WINDOW_S, HOP_S = 1.0, 0.1


def extra_features(a, g, fs):
    gd = M.gravity_dir(a, fs)
    a_vert = np.sum(a * gd, axis=1) - 1.0
    n05 = int(0.5 * fs)
    vz = float(np.sum(a_vert[-n05:]) * 9.81 / fs)
    w_par = np.sum(g * gd, axis=1, keepdims=True) * gd
    tilt = np.linalg.norm(g - w_par, axis=1)
    n25, n10 = int(0.25 * fs), int(0.1 * fs)
    return dict(vz_end=vz, svm_last=float(np.linalg.norm(a[-n10:], axis=1).mean()),
                tilt_rate_max=float(tilt[-n25:].max()), tilt_rate_hold=float(tilt[-n10:].min()),
                gyro_max_last=float(np.linalg.norm(g[-n25:], axis=1).max()))


def trial_windows(args):
    k, path = args
    acc, gyro = D.read_sisfall_file(path)
    fs = D.SISFALL_FS
    g_ref = acc[: int(fs)].mean(0)
    g_ref /= np.linalg.norm(g_ref) + 1e-9
    rows = []
    for s, e in M.sliding_windows(len(acc), fs, WINDOW_S, HOP_S):
        a, g = acc[s:e], gyro[s:e]
        f = M.imu_window_features(a, g, fs, g_ref=g_ref)
        f.update(extra_features(a, g, fs))
        rows.append((e / fs, f))
    return k, rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", required=True)
    ap.add_argument("--trials", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--smoke", action="store_true")
    a = ap.parse_args()
    trials = json.load(open(a.trials))
    index = D.sisfall_index(os.path.join(a.raw, "sisfall"))
    # the trial ids must match sisfall_trials.json (same sorted index as prep_real.py)
    for t in trials:
        r = index[t["trial"]] if not a.smoke else None
        if r is not None:
            assert (r["subject"], r["code"], r["trial"]) == (t["subject"], t["code"], t["rep"]), t
    if a.smoke:
        keep = {"SA01", "SA02", "SA03", "SA05", "SA06", "SE01", "SE02", "SE06"}
        pos = {(r["subject"], r["code"], r["trial"]): r for r in index}
        jobs = [(t["trial"], pos[(t["subject"], t["code"], t["rep"])]["path"]) for t in trials if t["subject"] in keep]
    else:
        jobs = [(t["trial"], index[t["trial"]]["path"]) for t in trials]
    os.makedirs(a.out, exist_ok=True)
    X, te, tid, names = [], [], [], None
    with Pool(int(os.environ.get("SLURM_CPUS_PER_TASK", "4"))) as pool:
        for i, (k, rows) in enumerate(pool.imap(trial_windows, jobs, chunksize=4)):
            if names is None and rows:
                names = list(rows[0][1].keys())
            for t_end, f in rows:
                X.append([f[n] for n in names])
                te.append(t_end)
                tid.append(k)
            if i % 500 == 0:
                print(f"{i + 1}/{len(jobs)} trials", flush=True)
    np.savez_compressed(os.path.join(a.out, "preimpact_windows.npz"), X=np.array(X, np.float32),
                        names=np.array(names), te=np.array(te, np.float32), trial=np.array(tid, np.int32),
                        window_s=WINDOW_S, hop_s=HOP_S)
    print(f"wrote {len(te)} windows from {len(jobs)} trials", flush=True)


if __name__ == "__main__":
    main()
