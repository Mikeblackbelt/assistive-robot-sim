"""v3 windows: the v2 pre-impact windows plus signed, axis-resolved features (cluster job, jobs/train_v3.sbatch).

    python scripts/prep_v3.py --raw <data/raw> --trials <data/proc/sisfall_trials.json> --out <dir> [--smoke]

The v1/v2 window features are orientation-invariant (magnitudes such as |a|, |w| and the size of the
tilt change). They cannot say which way the trunk is moving, which is what a direction predictor
needs. v3 adds signed features in the sensor's own axes. Within one dataset the waist device is worn
the same way by everyone, so the model can learn which axis is forward or sideways; across datasets
the axes differ, so v3 evaluates direction within each dataset only.

Signed features (all from samples inside the window, so nothing after its end time leaks in):
  g0_x/y/z      gravity direction (unit mean acceleration) over the window's first 0.2 s
  g1_x/y/z      the same over the last 0.2 s
  dg_x/y/z      g1 - g0: signed tilt change per sensor axis
  rot_x/y/z     integrated angular velocity over the window per axis (deg)
  rot25_x/y/z   integrated angular velocity over the last 0.25 s per axis (deg)
  wpk_x/y/z     signed angular velocity at each axis's largest |w| in the last 0.25 s (deg/s)
  a10_x/y/z     mean acceleration over the last 0.1 s per axis (g)

Writes sisfall_v3.npz (all SisFall trials, 1 s windows every 0.1 s, same windows as v2) and
umafall_v3.npz (UMAFall fall trials with a direction label, 1 s windows every 0.1 s).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from multiprocessing import Pool

import numpy as np

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..", "src"))
sys.path.insert(0, HERE)
from arsim import datasets as D  # noqa: E402
from arsim import labels as L  # noqa: E402
from arsim import motion as M  # noqa: E402
from prep_preimpact import extra_features  # noqa: E402

WINDOW_S, HOP_S = 1.0, 0.1
AX = ("x", "y", "z")
UMAFALL_DIRECTION = {"forwardFall": "forward", "backwardFall": "backward", "lateralFall": "lateral"}


def signed_features(a, g, fs):
    a = np.asarray(a, float)
    g = np.asarray(g, float)
    n = len(a)
    k20, k25, k10 = max(1, int(round(0.2 * fs))), max(1, int(round(0.25 * fs))), max(1, int(round(0.1 * fs)))

    def unit(v):
        return v / (np.linalg.norm(v) + 1e-9)

    g0, g1 = unit(a[:k20].mean(0)), unit(a[-k20:].mean(0))
    rot = g.sum(0) / fs
    rot25 = g[-k25:].sum(0) / fs
    last = g[-k25:]
    wpk = last[np.abs(last).argmax(0), np.arange(3)]
    a10 = a[-k10:].mean(0)
    out = {}
    for name, v in (("g0", g0), ("g1", g1), ("dg", g1 - g0), ("rot", rot), ("rot25", rot25), ("wpk", wpk), ("a10", a10)):
        for i, ax in enumerate(AX):
            out[f"{name}_{ax}"] = float(v[i])
    assert n > 0
    return out


def window_rows(acc, gyro, fs, g_ref):
    rows = []
    for s, e in M.sliding_windows(len(acc), fs, WINDOW_S, HOP_S):
        a, g = acc[s:e], gyro[s:e]
        f = M.imu_window_features(a, g, fs, g_ref=g_ref)
        f.update(extra_features(a, g, fs))
        f.update(signed_features(a, g, fs))
        rows.append((e / fs, f))
    return rows


def sisfall_trial(args):
    k, path = args
    acc, gyro = D.read_sisfall_file(path)
    fs = D.SISFALL_FS
    g_ref = acc[: int(fs)].mean(0)
    g_ref /= np.linalg.norm(g_ref) + 1e-9
    return k, window_rows(acc, gyro, fs, g_ref)


def stack(results, path, extra=None):
    X, te, tid, names = [], [], [], None
    for k, rows in results:
        if names is None and rows:
            names = list(rows[0][1].keys())
        for t_end, f in rows:
            X.append([f[n] for n in names])
            te.append(t_end)
            tid.append(k)
    np.savez_compressed(path, X=np.array(X, np.float32), names=np.array(names), te=np.array(te, np.float32),
                        trial=np.array(tid, np.int32), window_s=WINDOW_S, hop_s=HOP_S, **(extra or {}))
    return len(te)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", required=True)
    ap.add_argument("--trials", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--smoke", action="store_true")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    trials = json.load(open(a.trials))
    index = D.sisfall_index(os.path.join(a.raw, "sisfall"))
    pos = {(r["subject"], r["code"], r["trial"]): r for r in index}
    keep = {"SA01", "SA02", "SA03", "SA05", "SA06", "SE01", "SE02", "SE06"} if a.smoke else None
    jobs = [(t["trial"], pos[(t["subject"], t["code"], t["rep"])]["path"]) for t in trials
            if keep is None or t["subject"] in keep]
    with Pool(int(os.environ.get("SLURM_CPUS_PER_TASK", "4"))) as pool:
        res = list(pool.imap(sisfall_trial, jobs, chunksize=4))
    n = stack(res, os.path.join(a.out, "sisfall_v3.npz"))
    print(f"SisFall: {n} windows from {len(jobs)} trials", flush=True)

    # UMAFall fall trials with a direction label (within-dataset direction evaluation)
    res, meta = [], []
    for tr in D.read_umafall_zip(os.path.join(a.raw, "umafall.zip")):
        if not tr["ok"] or tr["kind"] != "fall" or tr["activity"] not in UMAFALL_DIRECTION:
            continue
        fs = 1.0 / np.median(np.diff(tr["t_acc"]))
        acc = tr["acc"]
        if len(tr["gyr"]) <= 2:
            continue
        gyr = np.column_stack([np.interp(tr["t_acc"], tr["t_gyr"], tr["gyr"][:, i]) for i in range(3)])
        # resample to a uniform grid so windows hold a fixed number of samples
        t = tr["t_acc"] - tr["t_acc"][0]
        tu = np.arange(0, t[-1], 1.0 / round(fs))
        acc_u = np.column_stack([np.interp(tu, t, acc[:, i]) for i in range(3)])
        gyr_u = np.column_stack([np.interp(tu, t, gyr[:, i]) for i in range(3)])
        fsu = float(round(fs))
        if len(tu) < 2 * fsu:
            continue
        k = len(meta)
        marker = L.event_marker(acc_u, fsu)
        g_ref = acc_u[: int(fsu)].mean(0)
        g_ref /= np.linalg.norm(g_ref) + 1e-9
        res.append((k, window_rows(acc_u, gyr_u, fsu, g_ref)))
        meta.append(dict(trial=k, name=tr["name"], subject=tr["subject"], activity=tr["activity"],
                         direction=UMAFALL_DIRECTION[tr["activity"]], rate_hz=fsu, marker_s=float(marker)))
    n = stack(res, os.path.join(a.out, "umafall_v3.npz"))
    json.dump(meta, open(os.path.join(a.out, "umafall_v3_trials.json"), "w"), indent=1)
    print(f"UMAFall: {n} windows from {len(meta)} fall trials", flush=True)


if __name__ == "__main__":
    main()
