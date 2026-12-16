"""Run manifest + JSON-lines metrics log, written by every preprocessing/training run.

manifest.json: seed, config hash, dataset version, git commit, hardware, duration.
metrics.jsonl: one JSON object per line, each with a wall-clock timestamp.
No usernames or host addresses are written: hardware is described by the SLURM job
fields, CPU model and GPU count only.
"""
from __future__ import annotations

import hashlib
import json
import os
import platform
import time


def _cpu_model():
    try:
        for line in open("/proc/cpuinfo"):
            if line.startswith("model name"):
                return line.split(":", 1)[1].strip()
    except OSError:
        pass
    return platform.processor() or "unknown"


def _versions():
    out = {"python": platform.python_version()}
    for mod in ("numpy", "scipy", "sklearn", "pandas"):
        try:
            out[mod] = __import__(mod).__version__
        except Exception:  # noqa: BLE001
            pass
    return out


def _commit():
    here = os.path.dirname(os.path.abspath(__file__))
    for p in (os.path.join(here, "..", "..", "COMMIT"),):
        if os.path.exists(p):
            return open(p).read().strip()
    return "unknown"


def clean(obj):
    """Recursively replace NaN/inf with None and numpy scalars with Python ones, so every
    file is strict JSON (browsers reject NaN)."""
    import math
    if isinstance(obj, dict):
        return {str(k): clean(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [clean(v) for v in obj]
    if hasattr(obj, "item") and not isinstance(obj, (str, bytes)):
        try:
            obj = obj.item()
        except (ValueError, AttributeError):
            obj = obj.tolist()
            return clean(obj)
    if isinstance(obj, float) and not math.isfinite(obj):
        return None
    return obj


def dump(obj, path, **kw):
    with open(path, "w") as fh:
        json.dump(clean(obj), fh, allow_nan=False, **kw)


class Run:
    def __init__(self, out_dir, config, dataset_file=None, seed=None):
        self.out = out_dir
        os.makedirs(out_dir, exist_ok=True)
        self.config = config
        self.seed = seed if seed is not None else config.get("seed")
        self.dataset = json.load(open(dataset_file)) if dataset_file and os.path.exists(dataset_file) else None
        self.t0 = time.time()
        self._fh = open(os.path.join(out_dir, "metrics.jsonl"), "w")

    def log(self, **kw):
        kw = {"t": round(time.time() - self.t0, 3), **kw}
        self._fh.write(json.dumps(clean(kw), allow_nan=False) + "\n")
        self._fh.flush()

    def __enter__(self):
        self.log(event="run_start")
        return self

    def __exit__(self, exc_type, exc, tb):
        status = "completed" if exc_type is None else f"failed: {exc_type.__name__}: {exc}"
        self.log(event="run_end", status=status)
        self._fh.close()
        cfg_json = json.dumps(self.config, sort_keys=True)
        manifest = dict(
            seed=self.seed,
            config=self.config,
            config_hash=hashlib.sha256(cfg_json.encode()).hexdigest()[:16],
            dataset_version=self.dataset,
            git_commit=_commit(),
            hardware=dict(
                slurm_job_id=os.environ.get("SLURM_JOB_ID"),
                slurm_job_name=os.environ.get("SLURM_JOB_NAME"),
                partition=os.environ.get("SLURM_JOB_PARTITION"),
                node=os.environ.get("SLURMD_NODENAME"),
                cpus=os.environ.get("SLURM_CPUS_PER_TASK"),
                gpu_count=len([g for g in os.environ.get("CUDA_VISIBLE_DEVICES", "").split(",") if g.strip()]),
                gpu_type=os.environ.get("ARSIM_GPU_TYPE", "none (CPU job: gradient boosting needs no GPU)"),
                cpu_model=_cpu_model(),
            ),
            software=_versions(),
            started_unix=round(self.t0, 1),
            duration_s=round(time.time() - self.t0, 1),
            status=status,
        )
        dump(manifest, os.path.join(self.out, "manifest.json"), indent=1)
        return False
