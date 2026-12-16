"""Window labels and participant-level splits.

The proposal labels windows by the FIRST VISIBLE LOSS OF BALANCE, marked by a person
watching each recording. No public dataset used here has that mark:

  * SisFall gives one label per trial. We place an automatic EVENT MARKER at the
    peak acceleration magnitude (impact for falls, the stumble's largest jolt for
    near-falls). This is a PROXY, called "impact marker" everywhere, never "onset".
  * UR Fall has a per-frame camera label, but its "transition" label (label 0) is a
    fixed 30-frame (1.0 s) window ending at the impact in every fall, so it is also a
    proxy (impact - 1 s), not an independent visible-onset mark.

Window label rules (window end time te, 4 s windows, 1 s hop):
  ordinary   every window of an everyday-activity trial (except D18)
  fall       fall trial, te within [marker - 1 s, marker + 2 s]
  near_fall  D18 "stumble while walking", te within [marker - 1 s, marker + 2 s]
  excluded   all other windows of fall / near-fall trials (before the event the true
             onset is unknown; after it the person is on the floor). Excluded windows are
             not used for training but ARE scored at the trial level.
"""
from __future__ import annotations

import hashlib

import numpy as np

PRE_S, POST_S = 1.0, 2.0


def event_marker(acc, fs):
    svm = np.linalg.norm(acc, axis=1)
    return float(np.argmax(np.abs(svm - 1.0)) / fs)


def window_label(kind, te, marker):
    if kind == "ordinary":
        return "ordinary"
    if marker - PRE_S <= te <= marker + POST_S:
        return kind
    return "excluded"


def split_participants(subjects, fallers, seed, frac=(0.6, 0.2, 0.2), force_test=()):
    """Deterministic participant split, stratified by group (young fallers / older
    fallers / older non-fallers). Every participant lands in exactly one split."""
    subjects = sorted(set(subjects))
    rng = np.random.default_rng(seed)
    out = {"train": [], "val": [], "test": []}
    for s in force_test:
        out["test"].append(s)
    strata = {}
    for s in subjects:
        if s in force_test:
            continue
        key = ("SE" if s.startswith("SE") else "SA") + ("F" if s in fallers else "N")
        strata.setdefault(key, []).append(s)
    for key in sorted(strata):
        members = list(strata[key])
        rng.shuffle(members)
        n = len(members)
        n_val = max(1, int(round(frac[1] * n))) if n >= 3 else 0
        n_test = max(1, int(round(frac[2] * n))) if n >= 3 else 0
        out["test"] += members[:n_test]
        out["val"] += members[n_test:n_test + n_val]
        out["train"] += members[n_test + n_val:]
    for k in out:
        out[k] = sorted(out[k])
    a, b, c = (set(out[k]) for k in ("train", "val", "test"))
    assert not (a & b) and not (a & c) and not (b & c), "participant appears in two splits"
    assert a | b | c == set(subjects), "participant missing from splits"
    return out


def stable_hash(obj) -> str:
    import json
    return hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()[:16]
