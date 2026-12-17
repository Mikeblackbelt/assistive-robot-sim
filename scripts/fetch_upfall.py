"""Fetch UP-Fall incrementally (runs on the PC that relays data to the cluster; standard library + numpy).

UP-Fall (Martinez-Villasenor et al., Sensors 2019, doi:10.3390/s19091988) is published as public
Google Drive folders. For every trial (17 participants x 11 activities x 3 trials) this script

  1. downloads the trial CSV (all sensors at the camera rate, ~18 Hz) and CameraResizedOF.csv
     (the published optical-flow values per frame for the two cameras),
  2. records each raw file's Drive id, size and SHA-256,
  3. keeps only: frame timestamps, belt (waist) accelerometer (g) and gyroscope (deg/s), one
     optical-flow value per camera per frame, and the frame-level Tag,
  4. deletes the raw files before the next trial, so at most one trial's raw files are on disk.

The published 20x20 flow grid holds the same value in all 400 cells of a frame, so one value per
camera is kept; the script checks this on every frame and records any exception.

    python scripts/fetch_upfall.py --out _fetch/upfall            # fetch / resume
    python scripts/fetch_upfall.py --out _fetch/upfall --combine  # write upfall_frames.npz + manifest

Raw data is never committed (_fetch/ is ignored). No data licence is stated by the authors; only
aggregate results and the citation are published from this project.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import os
import re
import sys
import time
import urllib.request
from datetime import datetime

import numpy as np

SENSOR_ROOT = "1AItqj3Ue-iv7NSdR7Qta1Ez4spRjCo58"   # Subject/Activity/Trial/<trial>.csv (upstream jpnm561/HAR-UP)
OF_ROOT = "1XDJELfyqXSgjQg-z-s5MHG_YxsSZO5vS"       # Subject/Activity/<trial>CameraResizedOF.csv
LIST_URL = "https://drive.google.com/embeddedfolderview?id={}"
FILE_URL = "https://drive.usercontent.google.com/download?id={}&export=download&confirm=t"
UA = {"User-Agent": "dataset-fetch/1.0"}
BELT = slice(15, 21)  # BeltAccelerometer x,y,z (g), BeltAngularVelocity x,y,z (deg/s)
PAUSE_S = 0.4


def http(url, tries=5):
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r:
                return r.read(), r.headers.get_content_type()
        except Exception as exc:  # noqa: BLE001
            if k == tries - 1:
                raise
            print(f"  retry {k + 1} after {type(exc).__name__}", flush=True)
            time.sleep(5 * 2 ** k)


def listing(fid):
    html = http(LIST_URL.format(fid))[0].decode("utf-8", "replace")
    out = {}
    for kind, i, name in re.findall(r'/(folders|file/d)/([A-Za-z0-9_-]+).*?flip-entry-title">([^<]*)', html, re.S):
        out[name.replace("&amp;", "&")] = i
    time.sleep(PAUSE_S)
    return out


def download(fid):
    for k in range(4):
        data, ctype = http(FILE_URL.format(fid))
        if ctype != "text/html":
            time.sleep(PAUSE_S)
            return data
        print(f"  got an HTML page instead of the file (quota or warning); waiting, try {k + 1}", flush=True)
        time.sleep(60 * (k + 1))
    raise RuntimeError(f"Drive returned HTML for {fid}")


def build_index(out):
    path = os.path.join(out, "index.json")
    part = path + ".partial"
    if os.path.exists(path):
        return json.load(open(path))
    idx = json.load(open(part)) if os.path.exists(part) else {}   # resume after an interruption
    sens, of = listing(SENSOR_ROOT), listing(OF_ROOT)
    for s in range(1, 18):
        sub = f"Subject{s}"
        if any(v["subject"] == s for v in idx.values()):
            continue
        acts_s, acts_o = listing(sens[sub]), listing(of[sub])
        for a in range(1, 12):
            act = f"Activity{a}"
            if act not in acts_s:
                continue
            trials = listing(acts_s[act])
            ofs = listing(acts_o[act]) if act in acts_o else {}
            for t in range(1, 4):
                key = f"{sub}{act}Trial{t}"
                tf = listing(trials[f"Trial{t}"]) if f"Trial{t}" in trials else {}
                idx[key] = dict(subject=s, activity=a, trial=t, sensor_id=tf.get(key + ".csv"),
                                of_id=ofs.get(key + "CameraResizedOF.csv"))
        json.dump(idx, open(part, "w"), indent=1)
        print(f"indexed {sub}", flush=True)
    json.dump(idx, open(path, "w"), indent=1)
    os.remove(part)
    return idx


def parse_time(ts):
    return datetime.fromisoformat(ts).timestamp()


def num(v):
    try:
        return float(v)
    except ValueError:
        return np.nan


def compact(sensor_raw, of_raw):
    rows = list(csv.reader(io.StringIO(sensor_raw.decode("utf-8-sig"))))[2:]
    rows = [r for r in rows if r and r[0]]
    sens = {r[0]: ([num(v) for v in r[BELT]], int(float(r[-1]))) for r in rows}
    of_rows = list(csv.reader(io.StringIO(of_raw.decode("utf-8-sig"))))[1:]
    cam, not_const = {}, 0
    for r in of_rows:
        if not r or not r[0]:
            continue
        v = np.array([num(x) for x in r[1:801]])
        c1, c2 = v[:400], v[400:]
        if np.nanmax(c1) != np.nanmin(c1) or np.nanmax(c2) != np.nanmin(c2):
            not_const += 1
        cam[r[0]] = (float(np.nanmean(c1)), float(np.nanmean(c2)))
    stamps = [ts for ts in (r[0] for r in rows) if ts in cam]
    t = np.array([parse_time(ts) for ts in stamps])
    belt = np.array([sens[ts][0] for ts in stamps], np.float32).reshape(-1, 6)
    return dict(t=t - t[0], t0=stamps[0], acc=belt[:, :3], gyro=belt[:, 3:], cam=np.array([cam[ts] for ts in stamps], np.float32),
                tag=np.array([sens[ts][1] for ts in stamps], np.int16)), \
        dict(n_sensor_rows=len(rows), n_of_rows=len(cam), n_joined=len(stamps), of_frames_not_constant=not_const)


def fetch(out):
    os.makedirs(os.path.join(out, "trials"), exist_ok=True)
    idx = build_index(out)
    man_path = os.path.join(out, "fetch_manifest.json")
    man = json.load(open(man_path)) if os.path.exists(man_path) else {}
    todo = [k for k in idx if k not in man]
    print(f"{len(idx)} trials indexed, {len(todo)} to fetch", flush=True)
    for n, key in enumerate(todo, 1):
        e = idx[key]
        if not e["sensor_id"] or not e["of_id"]:
            man[key] = dict(status="missing", sensor_id=e["sensor_id"], of_id=e["of_id"])
        else:
            sr, orr = download(e["sensor_id"]), download(e["of_id"])
            data, info = compact(sr, orr)
            np.savez_compressed(os.path.join(out, "trials", key + ".npz"), **data)
            man[key] = dict(status="ok", subject=e["subject"], activity=e["activity"], trial=e["trial"],
                            sensor=dict(id=e["sensor_id"], bytes=len(sr), sha256=hashlib.sha256(sr).hexdigest()),
                            of=dict(id=e["of_id"], bytes=len(orr), sha256=hashlib.sha256(orr).hexdigest()), **info)
            del sr, orr
        json.dump(man, open(man_path, "w"), indent=1)
        print(f"[{n}/{len(todo)}] {key} {man[key]['status']} {man[key].get('n_joined', '')}", flush=True)


def combine(out):
    man = json.load(open(os.path.join(out, "fetch_manifest.json")))
    keys = sorted((k for k, v in man.items() if v["status"] == "ok"),
                  key=lambda k: (man[k]["subject"], man[k]["activity"], man[k]["trial"]))
    parts = {f: [] for f in ("t", "acc", "gyro", "cam", "tag", "trial")}
    meta = []
    for i, k in enumerate(keys):
        z = np.load(os.path.join(out, "trials", k + ".npz"))
        for f in ("t", "acc", "gyro", "cam", "tag"):
            parts[f].append(z[f])
        parts["trial"].append(np.full(len(z["t"]), i, np.int32))
        m = man[k]
        meta.append(dict(trial=i, key=k, subject=m["subject"], activity=m["activity"], rep=m["trial"],
                         n_frames=int(len(z["t"])), duration_s=float(z["t"][-1]) if len(z["t"]) else 0.0))
    arr = {f: np.concatenate(v) for f, v in parts.items()}
    path = os.path.join(out, "upfall_frames.npz")
    np.savez_compressed(path, **arr)
    sha = hashlib.sha256(open(path, "rb").read()).hexdigest()
    json.dump(dict(label="RECORDED", source="UP-Fall Detection Dataset (Martinez-Villasenor et al., Sensors 2019, "
                   "doi:10.3390/s19091988), public Google Drive folders of upstream jpnm561/HAR-UP",
                   sensor_root=SENSOR_ROOT, of_root=OF_ROOT, frames_sha256=sha, n_trials=len(meta),
                   missing=sorted(k for k, v in man.items() if v["status"] != "ok"),
                   of_frames_not_constant=int(sum(v.get("of_frames_not_constant", 0) for v in man.values())),
                   trials=meta), open(os.path.join(out, "upfall_trials.json"), "w"), indent=1)
    print(f"combined {len(meta)} trials, {len(arr['t'])} frames -> {path} sha256 {sha}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", required=True)
    ap.add_argument("--combine", action="store_true")
    a = ap.parse_args()
    combine(a.out) if a.combine else fetch(a.out)
    sys.exit(0)
