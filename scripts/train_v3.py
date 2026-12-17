"""v3: direction from signed waist features, a re-selected pre-impact model, and compute cost.

Pre-registered in config/train_v3.json. Parts (see that file):
  D  SisFall direction at fixed offsets before the impact marker and at the pre-impact trigger
  E  SisFall pre-impact model, feature grid {v2, v2+signed}
  F  UMAFall direction, within the dataset, leave-one-participant-out, fixed model
  G  UP-Fall direction, waist vs waist + camera, leave-one-participant-out (--part upfall)
  P  per-window compute time and model size on the cluster CPU

    python scripts/train_v3.py --data <proc> --v3 <proc-v3> --raw <raw> --out <dir> --config config/train_v3.json [--smoke]
    python scripts/train_v3.py --part upfall --upfall <data/upfall> --out <dir> --config config/train_v3.json

Outputs: results_v3.json (or results_v3_upfall.json), metrics.jsonl, manifest.json.
"""
from __future__ import annotations

import argparse
import json
import os
import pickle
import sys
import time

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import log_loss

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..", "src"))
sys.path.insert(0, HERE)
import train as T  # noqa: E402
import train_v2 as V  # noqa: E402
from arsim import labels as L  # noqa: E402
from arsim.manifest import Run, dump  # noqa: E402

DIRS = ["forward", "backward", "lateral"]
SIGNED_PREFIX = ("g0_", "g1_", "dg_", "rot_", "rot25_", "wpk_", "a10_")


def is_signed(n):
    return n.startswith(SIGNED_PREFIX)


def columns(names, which):
    s = [i for i, n in enumerate(names) if is_signed(n)]
    b = [i for i, n in enumerate(names) if not is_signed(n)]
    return {"base": b, "v2": b, "signed": s, "base+signed": b + s, "v2+signed": b + s}[which]


def clf_multi(p, seed, n_iter):
    return HistGradientBoostingClassifier(
        max_iter=int(n_iter), learning_rate=p["learning_rate"], max_leaf_nodes=p["max_leaf_nodes"],
        min_samples_leaf=p["min_samples_leaf"], l2_regularization=p["l2_regularization"],
        class_weight="balanced", early_stopping=False, random_state=seed)


# ------------------------------------------------------------------ direction samples and metrics
def offset_samples(te, tid, labels, markers, offsets, tol):
    """For each labelled fall and offset: the window ending closest to marker + offset (within tol)."""
    idx, y, trial, off = [], [], [], []
    order = {}
    for i, k in enumerate(tid):
        order.setdefault(int(k), []).append(i)
    for k, lab in labels.items():
        m = order.get(int(k))
        if not m or markers.get(k) is None:
            continue
        m = np.array(m)
        for o in offsets:
            j = m[np.argmin(np.abs(te[m] - (markers[k] + o)))]
            if abs(te[j] - (markers[k] + o)) <= tol:
                idx.append(int(j))
                y.append(DIRS.index(lab))
                trial.append(int(k))
                off.append(float(o))
    return np.array(idx, int), np.array(y, int), np.array(trial, int), np.array(off)


def cluster_boot(correct, groups, reps, seed):
    g = np.unique(groups)
    if len(g) < 2:
        return [None, None]
    by = {x: correct[groups == x] for x in g}
    rng = np.random.default_rng(seed)
    acc = []
    for _ in range(reps):
        pick = rng.choice(g, len(g), replace=True)
        c = np.concatenate([by[x] for x in pick])
        acc.append(c.mean())
    return [float(np.percentile(acc, 2.5)), float(np.percentile(acc, 97.5))]


def direction_metrics(y, pred, groups, majority, reps, seed):
    n = len(y)
    if not n:
        return dict(n=0)
    cm = np.zeros((3, 3), int)
    for a, b in zip(y, pred):
        cm[a, b] += 1
    ok = (y == pred)
    rec = [cm[i, i] / cm[i].sum() if cm[i].sum() else None for i in range(3)]
    lat = DIRS.index("lateral")
    lat_prec = cm[lat, lat] / cm[:, lat].sum() if cm[:, lat].sum() else None
    is_lat, said_lat = y == lat, pred == lat
    base_ok = (y == majority)
    return dict(n=int(n), accuracy=float(ok.mean()), accuracy_ci95_wilson=V.wilson_ci(int(ok.sum()), n),
                accuracy_ci95_participant_bootstrap=cluster_boot(ok.astype(float), groups, reps, seed),
                balanced_accuracy=float(np.mean([r for r in rec if r is not None])),
                recall=dict(zip(DIRS, rec)), lateral_precision=lat_prec, lateral_recall=rec[lat],
                lateral_vs_not_accuracy=float(np.mean(is_lat == said_lat)),
                majority_class=DIRS[majority], majority_baseline_accuracy=float(base_ok.mean()),
                confusion=cm.tolist(), classes=DIRS, n_participants=int(len(np.unique(groups))))


def grouped_cv_multi(p, X, y, groups, folds, seed, cap):
    tot, n = np.zeros(cap), 0
    for held in folds:
        va = np.isin(groups, list(held))
        if not va.any() or va.all():
            continue
        c = clf_multi(p, seed, cap).fit(X[~va], y[~va])
        for i, pr in enumerate(c.staged_predict_proba(X[va])):
            tot[i] += log_loss(y[va], pr, labels=[0, 1, 2]) * int(va.sum())
        n += int(va.sum())
    curve = tot / n
    best = int(np.argmin(curve) + 1)
    return best, float(curve[best - 1])


def lopo_direction(p, X, y, groups, offs, n_iter, reps, seed, offsets):
    pred = np.full(len(y), -1)
    maj = np.full(len(y), -1)
    for s in np.unique(groups):
        te_ = groups == s
        c = clf_multi(p, seed, n_iter).fit(X[~te_], y[~te_])
        pred[te_] = c.predict(X[te_])
        maj[te_] = int(np.bincount(y[~te_], minlength=3).argmax())
    out = {}
    for o in offsets:
        m = offs == o
        if m.any():
            r = direction_metrics(y[m], pred[m], groups[m], 0, reps, seed)
            r["majority_baseline_accuracy"] = float(np.mean(y[m] == maj[m]))
            r["majority_class"] = "most common in the training participants of each fold"
            out[f"{o:+.1f}s"] = r
    return out


# ------------------------------------------------------------------ SisFall parts D, E, F, P
def sisfall_parts(a, cfg, run):
    Dc, B = cfg["direction"], cfg["preimpact"]
    seed = cfg["seed"]
    trials = json.load(open(os.path.join(a.data, "sisfall_trials.json")))
    kinds = {t["trial"]: t["kind"] for t in trials}
    markers = {t["trial"]: t["marker_s"] for t in trials}
    npz = np.load(os.path.join(a.v3, "sisfall_v3.npz"))
    X, te, tid = npz["X"], npz["te"].astype(float), npz["trial"]
    names = list(npz["names"])
    hop = float(npz["hop_s"])
    subj = np.array([trials[t]["subject"] for t in tid])
    fallers = {t["subject"] for t in trials if t["kind"] == "fall"}
    present = set(subj.tolist())
    split = L.split_participants(present, fallers, seed, tuple(cfg["split"]["frac"]),
                                 force_test=[s for s in cfg["split"]["force_test"] if s in present])
    test_subj = set(split["test"])
    non_subj = sorted(present - test_subj)
    k = min(Dc["cv_folds"], len(non_subj))
    subj_folds = [set(non_subj[i::k]) for i in range(k)]
    run.log(event="split", test=sorted(test_subj), non_test=len(non_subj), windows=int(len(te)), features=len(names))
    reps = Dc["bootstrap_resamples"] if not a.smoke else 50
    res = dict(label="RECORDED" if not a.smoke else "SMOKE (not reported)", version="v3",
               dataset="SisFall (waist device, 200 Hz)", test_participants=sorted(test_subj),
               test_set_note=cfg["preregistration"]["test_set_history"], feature_names=names)

    # ---------------- D: direction
    labels = {t["trial"]: T.SISFALL_DIRECTION[t["code"]] for t in trials
              if t["kind"] == "fall" and t["code"] in T.SISFALL_DIRECTION and t["marker_s"] is not None}
    idx, y, ktr, offs = offset_samples(te, tid, labels, markers, Dc["offsets_s"], Dc["offset_match_tolerance_s"])
    g = np.array([trials[t]["subject"] for t in ktr])
    is_test = np.isin(g, list(test_subj))
    cap = Dc["max_iter_cap"] if not a.smoke else 40
    grid = []
    for feats in Dc["grid"]["features"]:
        cols = columns(names, feats)
        for lr in Dc["grid"]["learning_rate"]:
            p = dict(Dc, learning_rate=lr)
            best, loss = grouped_cv_multi(p, X[idx][:, cols][~is_test], y[~is_test], g[~is_test], subj_folds, seed, cap)
            grid.append(dict(features=feats, learning_rate=lr, best_round=best, cv_log_loss=loss, reached_cap=best == cap))
            run.log(event="direction_cv", features=feats, lr=lr, best_round=best, cv_log_loss=round(loss, 5))
    choice = min(grid, key=lambda r: r["cv_log_loss"])
    majority = int(np.bincount(y[~is_test], minlength=3).argmax())
    models = {}
    rows = {}
    if not a.smoke:
        for feats in Dc["grid"]["features"]:   # the chosen setting, plus the best learning rate of every feature set for the ablation
            r = min((x for x in grid if x["features"] == feats), key=lambda x: x["cv_log_loss"])
            cols = columns(names, feats)
            c = clf_multi(dict(Dc, learning_rate=r["learning_rate"]), seed, r["best_round"]).fit(X[idx][:, cols][~is_test], y[~is_test])
            models[feats] = (c, cols)
            pred = c.predict(X[idx][:, cols][is_test])
            per = {}
            for o in Dc["offsets_s"]:
                m = offs[is_test] == o
                per[f"{o:+.1f}s"] = direction_metrics(y[is_test][m], pred[m], g[is_test][m], majority, reps, seed)
            rows[feats] = dict(features=feats, learning_rate=r["learning_rate"], best_round=r["best_round"],
                               chosen=(feats == choice["features"] and r["learning_rate"] == choice["learning_rate"]), by_offset=per)
            run.log(event="direction_test", features=feats, acc={kk: v.get("accuracy") for kk, v in per.items()})
    res["direction"] = dict(grid=grid, choice=choice, majority_class_training=DIRS[majority],
                            n_falls_test=int(len(set(ktr[is_test].tolist()))), n_falls_train=int(len(set(ktr[~is_test].tolist()))),
                            rows=rows, offsets_s=Dc["offsets_s"],
                            note="one model for all offsets; offset = window end minus the impact marker")

    # ---------------- E: pre-impact model, feature grid
    lo, hi = B["positive_end_rel_marker_s"]
    pk = np.array([kinds[t] for t in tid])
    pm = np.array([markers[t] if markers[t] is not None else np.nan for t in tid], float)
    rel = te - pm
    ppos = (pk == "fall") & (rel >= lo) & (rel <= hi)
    plab = (pk == "ordinary") | ppos
    py = ppos.astype(int)
    p_test = np.isin(subj, list(test_subj))
    p_fit = (~p_test) & plab
    folds = [(np.nonzero(p_fit & ~np.isin(subj, list(h)))[0], np.nonzero(p_fit & np.isin(subj, list(h)))[0]) for h in subj_folds]
    capB = B["max_iter_cap"] if not a.smoke else 30
    gridE = []
    for feats in B["grid"]["features"]:
        cols = columns(names, feats)
        best, curve = V.cv_curve(B, X[:, cols], py, subj, folds, seed, capB, run, f"preimpact_{feats}")
        gridE.append(dict(features=feats, best_round=best, cv_log_loss=float(curve[best - 1]), reached_cap=best == capB))
    chE = min(gridE, key=lambda r: r["cv_log_loss"])
    colsE = columns(names, chE["features"])
    oof = V.oof_scores(B, chE["best_round"], X[:, colsE], py, p_fit, subj, subj_folds, seed)
    ser = V.trigger_series(oof[~p_test], tid[~p_test], te[~p_test])
    trials_by = {t["trial"]: t for t in trials}
    thr, tcurve = V.tune_trigger(ser, B["hold_steps"], kinds, markers, trials_by, hop, B, B["fa_target_per_hour"], run, "preimpact_v3")
    oof_res, _ = V.evaluate_triggers(ser, thr, B["hold_steps"], kinds, markers, trials_by, hop, B)
    res["preimpact"] = dict(grid=gridE, choice=chE, threshold=thr, non_test_out_of_fold=oof_res,
                            curve=[dict(thr=q["thr"], fa_per_h=q["fa_per_h"], pre_impact=q["pre_impact"]) for q in tcurve])
    if not a.smoke:
        final = V.gbm(B, seed, chE["best_round"]).fit(X[p_fit][:, colsE], py[p_fit])
        s = final.predict_proba(X[p_test][:, colsE])[:, 1]
        sert = V.trigger_series(s, tid[p_test], te[p_test])
        resE, fallsE = V.evaluate_triggers(sert, thr, B["hold_steps"], kinds, markers, trials_by, hop, B)
        res["preimpact"]["test"] = resE
        run.log(event="scored_test", model="preimpact_v3", fa_per_h=resE["false_triggers_per_hour"], pre_impact=resE["pre_impact_fraction"])
        # direction at the moment the trigger fires (test falls caught before the marker, with a direction label)
        cD, colsD = models[choice["features"]]
        at = []
        for f in fallsE:
            k_ = f["trial"]
            if not f["pre_impact"] or k_ not in labels:
                continue
            t_star = markers[k_] - f["lead_s"]
            m = np.nonzero(tid == k_)[0]
            j = m[np.argmin(np.abs(te[m] - t_star))]
            at.append((DIRS.index(labels[k_]), int(cD.predict(X[j:j + 1, colsD])[0]), trials[k_]["subject"], f["lead_s"]))
        if at:
            yy, pp, gg, ll = (np.array(v) for v in zip(*at))
            res["direction"]["at_trigger"] = dict(direction_metrics(yy, pp, gg, majority, reps, seed),
                                                  note="window ending when the v3 pre-impact trigger fired, test falls caught before the marker")
        models["preimpact"] = (final, colsE)

    # ---------------- F: UMAFall direction within the dataset (fixed model)
    up = os.path.join(a.v3, "umafall_v3.npz")
    if os.path.exists(up):
        uz = np.load(up)
        um = json.load(open(os.path.join(a.v3, "umafall_v3_trials.json")))
        ulab = {t["trial"]: t["direction"] for t in um}
        umk = {t["trial"]: t["marker_s"] for t in um}
        uidx, uy, ut, uo = offset_samples(uz["te"].astype(float), uz["trial"], ulab, umk, Dc["offsets_s"], Dc["offset_match_tolerance_s"])
        ug = np.array([um[t]["subject"] for t in ut])
        fx = Dc["external_fixed_model"]
        ucols = columns(list(uz["names"]), choice["features"])
        if a.smoke:   # pipeline check only: UMAFall participants are not scored in a smoke run
            res["umafall_direction"] = dict(smoke=True, n_samples=int(len(uy)), n_falls=len(set(ut.tolist())))
            run.log(event="umafall_direction_smoke", n_samples=int(len(uy)))
            dump(res, os.path.join(a.out, "results_v3.json"), indent=1)
            return
        n_iter = fx["max_iter"]
        res["umafall_direction"] = dict(
            features=choice["features"], model=fx, n_falls=len(set(ut.tolist())), n_participants=int(len(np.unique(ug))),
            by_offset=lopo_direction(dict(Dc, **fx), uz["X"][uidx][:, ucols], uy, ug, uo, n_iter, reps, seed, Dc["offsets_s"]),
            note="leave-one-participant-out within UMAFall (its own sensor axes); not a transfer from SisFall")
        run.log(event="umafall_direction", acc={kk: v.get("accuracy") for kk, v in res["umafall_direction"]["by_offset"].items()})

    # ---------------- P: compute time and model size (cluster CPU, one thread)
    if not a.smoke and a.raw:
        res["performance"] = performance(a.raw, {"preimpact": models["preimpact"], "direction": models[choice["features"]]}, cfg)
        run.log(event="performance", **{k_: v for k_, v in res["performance"].items() if isinstance(v, (int, float))})
    dump(res, os.path.join(a.out, "results_v3.json"), indent=1)


def performance(raw, models, cfg):
    from threadpoolctl import threadpool_limits
    from arsim import datasets as Dm
    from arsim import motion as M
    from prep_preimpact import extra_features
    from prep_v3 import signed_features
    idx = Dm.sisfall_index(os.path.join(raw, "sisfall"))
    path = next(r["path"] for r in idx if r["code"] == "F09")
    acc, gyro = Dm.read_sisfall_file(path)
    fs = Dm.SISFALL_FS
    w = int(fs)
    n = min(cfg["performance"]["windows_timed"], len(acc) - w)
    starts = np.linspace(0, len(acc) - w - 1, n).astype(int)
    out = dict(hardware="cluster CPU node, one thread (not robot hardware)", windows_timed=int(n), window_samples=w)
    with threadpool_limits(limits=cfg["performance"]["threads"]):
        t0 = time.perf_counter()
        feats = []
        for s in starts:
            a_, g_ = acc[s:s + w], gyro[s:s + w]
            f = M.imu_window_features(a_, g_, fs)
            f.update(extra_features(a_, g_, fs))
            f.update(signed_features(a_, g_, fs))
            feats.append(f)
        out["features_ms_per_window"] = (time.perf_counter() - t0) / n * 1000
        Xp = np.array([[f[k] for k in feats[0]] for f in feats], np.float32)
        for label, (c, cols) in models.items():
            t0 = time.perf_counter()
            for i in range(n):
                c.predict_proba(Xp[i:i + 1][:, cols])
            out[f"{label}_score_ms_per_window"] = (time.perf_counter() - t0) / n * 1000
            out[f"{label}_model_kb"] = len(pickle.dumps(c)) / 1024
    return out


# ------------------------------------------------------------------ G: UP-Fall direction
def upfall_part(a, cfg, run):
    import train_upfall as U
    from prep_preimpact import extra_features
    from prep_v3 import signed_features
    from arsim import motion as M
    Dc = cfg["direction"]
    seed = cfg["seed"]
    frames = dict(np.load(os.path.join(a.upfall, "upfall_frames.npz")))
    meta = json.load(open(os.path.join(a.upfall, "upfall_trials.json")))["trials"]
    lab_of = {1: "forward", 2: "forward", 3: "backward", 4: "lateral"}
    W, C, y, g, o = [], [], [], [], []
    for tr in meta:
        if tr["activity"] not in lab_of:
            continue
        m = frames["trial"] == tr["trial"]
        t, acc, gyro, cam, tag = (frames[f][m] for f in ("t", "acc", "gyro", "cam", "tag"))
        if len(t) < 20 or not np.isfinite(acc).all() or not np.isfinite(gyro).all():
            continue
        ev = U.trial_events(t, tag, acc, tr["activity"])
        if ev is None:
            continue
        fs = 1.0 / float(np.median(np.diff(t)))
        for off in Dc["offsets_s"]:
            end = ev["impact_s"] + off
            k = np.nonzero((t > end - 1.0) & (t <= end))[0]
            if len(k) < 12:
                continue
            f = M.imu_window_features(acc[k], gyro[k], fs)
            f.update(extra_features(acc[k], gyro[k], fs))
            f.update(signed_features(acc[k], gyro[k], fs))
            W.append(list(f.values()))
            C.append(list(U.camera_features(cam[k]).values()))
            y.append(DIRS.index(lab_of[tr["activity"]]))
            g.append(tr["subject"])
            o.append(off)
    W, C, y, g, o = np.array(W), np.array(C), np.array(y), np.array(g), np.array(o)
    fx = Dc["external_fixed_model"]
    reps = Dc["bootstrap_resamples"]
    res = dict(label="RECORDED", dataset="UP-Fall", note="leave-one-participant-out; forward = activities 1-2, backward = 3, lateral = 4",
               n_samples=int(len(y)), n_participants=int(len(np.unique(g))), model=fx, rows={})
    for row, X in (("waist", W), ("waist+camera", np.hstack([W, C])), ("camera", C)):
        res["rows"][row] = lopo_direction(dict(Dc, **fx), X, y, g, o, fx["max_iter"], reps, seed, Dc["offsets_s"])
        run.log(event="upfall_direction", row=row, acc={kk: v.get("accuracy") for kk, v in res["rows"][row].items()})
    dump(res, os.path.join(a.out, "results_v3_upfall.json"), indent=1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--part", default="sisfall", choices=["sisfall", "upfall"])
    ap.add_argument("--data")
    ap.add_argument("--v3")
    ap.add_argument("--raw")
    ap.add_argument("--upfall")
    ap.add_argument("--out", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--smoke", action="store_true")
    a = ap.parse_args()
    cfg = json.load(open(a.config))
    os.makedirs(a.out, exist_ok=True)
    with Run(a.out, cfg, dataset_file=os.path.join(a.data, "DATASET_VERSION.json") if a.data else None) as run:
        if a.part == "sisfall":
            sisfall_parts(a, cfg, run)
        else:
            upfall_part(a, cfg, run)


if __name__ == "__main__":
    main()
