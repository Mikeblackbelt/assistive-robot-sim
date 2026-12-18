"""v5 candidate C: a small 1D convolutional network on the raw SisFall waist signal (CPU only).

Runs in a Python environment that has PyTorch (the project environment does not). It reads only the
sample list written by `train_v5.py prep` and the raw SisFall files, and writes class probabilities:

    python scripts/train_v5_cnn.py --samples <dir>/samples_v5.npz --trials <proc>/sisfall_trials.json \
        --raw <raw> --out <dir> --config config/train_v5.json [--smoke]

Folds, training windows and test participants come from the sample list, so this step makes no
choice of its own except the number of epochs (grouped CV log loss on the training windows).
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time

import numpy as np

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..", "src"))
from arsim import datasets as D  # noqa: E402


def raw_window(acc, gyro, end_idx, n, pool):
    """Samples [end_idx - n, end_idx) of acc and gyro (edge-padded at the start), averaged in blocks of
    `pool` samples; returns an array (6, n // pool)."""
    s = end_idx - n
    x = np.hstack([acc, gyro])[max(0, s):end_idx]
    if s < 0:
        x = np.vstack([np.repeat(x[:1], -s, axis=0), x])
    return x.reshape(n // pool, pool, 6).mean(1).T.astype(np.float32)


def log_loss3(y, p):
    p = np.clip(p, 1e-7, 1.0)
    p = p / p.sum(1, keepdims=True)
    return float(-np.mean(np.log(p[np.arange(len(y)), y])))


def build_net(torch):
    nn = torch.nn
    return nn.Sequential(
        nn.Conv1d(6, 32, 7, padding=3), nn.BatchNorm1d(32), nn.ReLU(),
        nn.Conv1d(32, 64, 5, stride=2, padding=2), nn.BatchNorm1d(64), nn.ReLU(),
        nn.Conv1d(64, 64, 5, stride=2, padding=2), nn.BatchNorm1d(64), nn.ReLU(),
        nn.AdaptiveAvgPool1d(1), nn.Flatten(), nn.Dropout(0.3), nn.Linear(64, 3))


def main():
    import torch
    ap = argparse.ArgumentParser()
    ap.add_argument("--samples", required=True)
    ap.add_argument("--trials", required=True)
    ap.add_argument("--raw", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--smoke", action="store_true")
    a = ap.parse_args()
    cfg = json.load(open(a.config))
    C = cfg["cnn"]
    torch.set_num_threads(C["threads"])
    S = np.load(a.samples, allow_pickle=False)
    trial, end_s, y, kind, fold, is_test = S["trial"], S["end_s"], S["y"], S["kind"], S["fold"], S["is_test"]
    trials = json.load(open(a.trials))
    index = D.sisfall_index(os.path.join(a.raw, "sisfall"))
    pos = {(r["subject"], r["code"], r["trial"]): r["path"] for r in index}
    fs = D.SISFALL_FS
    n = int(round(C["window_s"] * fs))
    pool = int(round(fs / C["rate_hz"]))
    Xs = np.zeros((len(y), 6, n // pool), np.float32)
    t0 = time.time()
    for k in np.unique(trial):
        t = trials[int(k)]
        acc, gyro = D.read_sisfall_file(pos[(t["subject"], t["code"], t["rep"])])
        for i in np.nonzero(trial == k)[0]:
            Xs[i] = raw_window(acc, gyro, int(round(end_s[i] * fs)), n, pool)
    print(f"windows: {len(y)} from {len(np.unique(trial))} trials in {time.time() - t0:.0f} s", flush=True)

    train_kind = kind == "dense"
    max_ep = C["max_epochs"] if not a.smoke else 2
    folds = sorted(set(fold[~is_test].tolist()))

    def fit(rows, epochs, eval_rows, seed):
        torch.manual_seed(seed)
        rng = np.random.default_rng(seed)
        mu = Xs[rows].mean((0, 2), keepdims=True)
        sd = Xs[rows].std((0, 2), keepdims=True) + 1e-6
        xt = torch.from_numpy((Xs[rows] - mu) / sd)
        yt = torch.from_numpy(y[rows].astype(np.int64))
        xe = torch.from_numpy((Xs[eval_rows] - mu) / sd)
        cnt = np.bincount(y[rows], minlength=3).astype(float)
        w = torch.tensor(cnt.sum() / (3 * np.maximum(cnt, 1)), dtype=torch.float32)
        net = build_net(torch)
        opt = torch.optim.AdamW(net.parameters(), lr=1e-3, weight_decay=1e-2)
        lossf = torch.nn.CrossEntropyLoss(weight=w)
        per_epoch = []
        for _ in range(epochs):
            net.train()
            order = rng.permutation(len(rows))
            for b in range(0, len(order), 128):
                idx = torch.from_numpy(order[b:b + 128])
                opt.zero_grad()
                lossf(net(xt[idx]), yt[idx]).backward()
                opt.step()
            net.eval()
            with torch.no_grad():
                per_epoch.append(torch.softmax(net(xe), 1).numpy())
        return net, per_epoch, (mu, sd)

    probs = np.full((len(y), 3), np.nan)
    curves, oof_epochs = [], {}
    for f in folds:
        tr = np.nonzero(train_kind & ~is_test & (fold != f))[0]
        ev = np.nonzero(~is_test & (fold == f))[0]
        _, per, _ = fit(tr, max_ep, ev, C["seed"] + int(f))
        sel = train_kind[ev]
        curves.append([log_loss3(y[ev][sel], p[sel]) * int(sel.sum()) for p in per])
        oof_epochs[int(f)] = (ev, per)
        print(f"fold {f}: train {len(tr)}, held {len(ev)}, best epoch {int(np.argmin(curves[-1])) + 1}", flush=True)
    nsel = sum(int((train_kind & ~is_test & (fold == f)).sum()) for f in folds)
    curve = np.sum(curves, 0) / nsel
    best = int(np.argmin(curve)) + 1
    for f, (ev, per) in oof_epochs.items():
        probs[ev] = per[best - 1]
    out = dict(model="C: 1D CNN on the raw waist signal", architecture=C["layers"], window_s=C["window_s"], rate_hz=C["rate_hz"],
               cv_curve=[round(float(v), 5) for v in curve], best_epoch=best, max_epochs=max_ep,
               n_train_windows_non_test=int((train_kind & ~is_test).sum()), torch=torch.__version__, smoke=a.smoke)
    if not a.smoke:
        tr = np.nonzero(train_kind & ~is_test)[0]
        te = np.nonzero(is_test)[0]
        net, per, (mu, sd) = fit(tr, best, te, C["seed"] + 100)
        probs[te] = per[-1]
        torch.set_num_threads(1)
        x1 = torch.from_numpy((Xs[te[:1]] - mu) / sd)
        reps = 300
        with torch.no_grad():
            t0 = time.perf_counter()
            for _ in range(reps):
                net(x1)
            out["score_ms_per_window_one_thread"] = (time.perf_counter() - t0) / reps * 1000
        out["parameters"] = int(sum(p.numel() for p in net.parameters()))
        out["model_kb_float32"] = out["parameters"] * 4 / 1024
    np.savez_compressed(os.path.join(a.out, "cnn_probs.npz"), probs=probs)
    json.dump(out, open(os.path.join(a.out, "cnn.json"), "w"), indent=1)
    print(json.dumps({k: v for k, v in out.items() if k != "cv_curve"}), flush=True)
    assert math.isfinite(curve[best - 1])


if __name__ == "__main__":
    main()
