"""Loaders for the public recordings used in this project (all RECORDED data).

SisFall      waist device, 200 Hz: ADXL345 accelerometer + ITG3200 gyroscope (+ a second
             accelerometer, unused). 23 young adults (SA01-SA23), 15 older adults
             (SE01-SE15); falls by SA01-SA23 and SE06 only. Trial-level labels.
UR Fall      waist accelerometer (~30 Hz, no gyroscope) + per-frame depth-camera
             silhouette features with a per-frame label (-1 not lying, 0 transition,
             1 lying). 30 falls, 40 ADLs. Participant IDs are not published.
UMAFall      several body sensors incl. waist (accelerometer + gyroscope); 19 subjects.
EEGMMIDB     PhysioNet EEG Motor Movement/Imagery, 64 channels at 160 Hz incl. AF7/AF8.
             Runs R01 (eyes open) and R02 (eyes closed) baselines. NOT fall data: used
             only to run the EEG preprocessing on real frontal EEG.
"""
from __future__ import annotations

import glob
import io
import os
import re
import zipfile

import numpy as np

# ------------------------------------------------------------------ SisFall
SISFALL_FS = 200.0
ACC_SCALE = (2 * 16) / 2 ** 13  # ADXL345: +-16 g, 13 bit -> g per count
GYRO_SCALE = (2 * 2000) / 2 ** 16  # ITG3200: +-2000 deg/s, 16 bit -> deg/s per count
NEAR_FALL_CODES = {"D18"}  # "Stumble while walking"
SIT_TO_STAND_CODES = {"D07", "D08", "D09", "D10"}


def read_sisfall_file(path):
    with open(path, "r", encoding="latin1") as fh:
        txt = fh.read().replace(";", "")
    arr = np.array([float(v) for v in re.split(r"[,\s]+", txt.strip()) if v], float)
    arr = arr[: (len(arr) // 9) * 9].reshape(-1, 9)
    return arr[:, 0:3] * ACC_SCALE, arr[:, 3:6] * GYRO_SCALE


def sisfall_index(root):
    rows = []
    for p in sorted(glob.glob(os.path.join(root, "S[AE][0-9][0-9]", "*.txt"))):
        m = re.match(r"([DF]\d\d)_(S[AE]\d\d)_R(\d\d)\.txt", os.path.basename(p))
        if not m:
            continue
        code, subj, trial = m.group(1), m.group(2), int(m.group(3))
        kind = "fall" if code.startswith("F") else ("near_fall" if code in NEAR_FALL_CODES else "ordinary")
        rows.append(dict(path=p, code=code, subject=subj, trial=trial, kind=kind,
                         group="older" if subj.startswith("SE") else "young"))
    return rows


# ------------------------------------------------------------------ UR Fall
def read_urfall(root):
    """Returns sequences: name, kind, acc (n,3) g, t_acc (s), cam_t (s), cam_feats (n,8),
    cam_label (n,), feature names."""
    names = ["HeightWidthRatio", "MajorMinorRatio", "BoundingBoxOccupancy", "MaxStdXZ",
             "HHmaxRatio", "H", "D", "P40"]
    cam = {}
    for f in ("urfall-cam0-falls.csv", "urfall-cam0-adls.csv"):
        for line in open(os.path.join(root, f)):
            parts = line.strip().split(",")
            if len(parts) < 11:
                continue
            cam.setdefault(parts[0], []).append([float(x) for x in parts[1:11]])
    seqs = []
    for name in sorted(cam):
        a_path = os.path.join(root, f"{name}-acc.csv")
        d_path = os.path.join(root, f"{name}-data.csv")
        if not (os.path.exists(a_path) and os.path.exists(d_path)):
            continue
        acc = np.loadtxt(a_path, delimiter=",")
        sync = np.loadtxt(d_path, delimiter=",")  # frame, time ms, SV
        c = np.array(cam[name])
        frame_t = dict(zip(sync[:, 0].astype(int), sync[:, 1] / 1000.0))
        ok = np.array([int(fr) in frame_t for fr in c[:, 0]])
        c = c[ok]
        seqs.append(dict(name=name, kind="fall" if name.startswith("fall") else "ordinary",
                         t_acc=acc[:, 0] / 1000.0, acc=acc[:, 2:5],
                         cam_t=np.array([frame_t[int(fr)] for fr in c[:, 0]]),
                         cam_label=c[:, 1].astype(int), cam_feats=c[:, 2:10], cam_names=names))
    return seqs


# ------------------------------------------------------------------ UMAFall
def read_umafall_zip(path, sensor_position="WAIST"):
    """Yield trials with the waist sensor's accelerometer (g) and gyroscope (deg/s).

    UMAFall CSV rows: TimeStamp(ms); Sample No; X; Y; Z; Sensor Type; Sensor ID.
    Sensor type 0 = accelerometer, 1 = gyroscope, 2 = magnetometer. The header lists the
    sensor ID for each body position."""
    z = zipfile.ZipFile(path)
    for name in sorted(n for n in z.namelist() if n.endswith(".csv")):
        txt = z.read(name).decode("latin1")
        m = re.search(r"Subject_(\d+)_(ADL|Fall)_(.+?)_(\d+)_\d{4}-\d{2}-\d{2}", name)
        if not m:
            continue
        subj, kind, act, trial = int(m.group(1)), m.group(2), m.group(3), int(m.group(4))
        sid = None
        for line in txt.splitlines():
            if line.startswith("%") and sensor_position in line.upper() and ";" in line:
                nums = re.findall(r";\s*(\d+)\s*;", line)
                if nums:
                    sid = int(nums[0])
        if sid is None:
            # fall back to the documented position table: "% <id>; <position>; ..."
            for line in txt.splitlines():
                mm = re.match(r"%\s*(\d+)\s*;\s*" + sensor_position, line.upper())
                if mm:
                    sid = int(mm.group(1))
        rows = []
        for line in txt.splitlines():
            if line.startswith("%") or not line.strip():
                continue
            p = line.replace(",", ".").split(";")
            if len(p) < 7:
                continue
            try:
                rows.append([float(p[0]), float(p[2]), float(p[3]), float(p[4]), int(float(p[5])), int(float(p[6]))])
            except ValueError:
                continue
        if not rows or sid is None:
            yield dict(name=name, subject=subj, kind=kind, activity=act, trial=trial, ok=False)
            continue
        r = np.array(rows)
        sel = r[:, 5] == sid
        acc = r[sel & (r[:, 4] == 0)]
        gyr = r[sel & (r[:, 4] == 1)]
        yield dict(name=name, subject=subj, kind="fall" if kind == "Fall" else "ordinary", activity=act,
                   trial=trial, ok=len(acc) > 10, t_acc=acc[:, 0] / 1000.0, acc=acc[:, 1:4],
                   t_gyr=gyr[:, 0] / 1000.0, gyr=gyr[:, 1:4])


# ------------------------------------------------------------------ EDF (EEGMMIDB)
def read_edf(path, channels):
    """Minimal EDF reader (no external dependency). Returns fs and a dict of channels
    in physical units (uV for EEGMMIDB)."""
    with open(path, "rb") as fh:
        hdr = fh.read(256)
        n_rec = int(hdr[236:244])
        rec_dur = float(hdr[244:252])
        ns = int(hdr[252:256])
        h2 = fh.read(256 * ns)

        def field(off, width):
            return [h2[off * ns + i * width: off * ns + (i + 1) * width].decode("latin1").strip() for i in range(ns)]

        labels = field(0, 16)
        # offsets in units of ns*width: label16 transducer80 dim8 pmin8 pmax8 dmin8 dmax8 prefilt80 nsamp8
        off = 16 * ns + 80 * ns + 8 * ns
        pmin = [float(h2[off + i * 8: off + (i + 1) * 8]) for i in range(ns)]
        off += 8 * ns
        pmax = [float(h2[off + i * 8: off + (i + 1) * 8]) for i in range(ns)]
        off += 8 * ns
        dmin = [float(h2[off + i * 8: off + (i + 1) * 8]) for i in range(ns)]
        off += 8 * ns
        dmax = [float(h2[off + i * 8: off + (i + 1) * 8]) for i in range(ns)]
        off += 8 * ns + 80 * ns
        nsamp = [int(h2[off + i * 8: off + (i + 1) * 8]) for i in range(ns)]
        raw = np.frombuffer(fh.read(), dtype="<i2")
    rec_len = sum(nsamp)
    raw = raw[: n_rec * rec_len].reshape(n_rec, rec_len)
    out = {}
    starts = np.cumsum([0] + nsamp[:-1])
    for want in channels:
        idx = [i for i, l in enumerate(labels) if l.strip(".").upper() == want.upper()]
        if not idx:
            raise KeyError(f"{want} not in {labels}")
        i = idx[0]
        d = raw[:, starts[i]: starts[i] + nsamp[i]].reshape(-1).astype(float)
        gain = (pmax[i] - pmin[i]) / (dmax[i] - dmin[i])
        out[want] = (d - dmin[i]) * gain + pmin[i]
    fs = nsamp[labels.index([l for l in labels if l.strip(".").upper() == channels[0].upper()][0])] / rec_dur
    return fs, out
