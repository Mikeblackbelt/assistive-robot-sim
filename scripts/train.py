"""Training + evaluation job (runs on the cluster through jobs/train.sbatch).

Inputs: the window features written by prep_real.py.
Outputs (all read by the viewer; nothing is typed by hand):
  metrics.jsonl     per boosting round train/validation loss, + events
  manifest.json     seed, config hash, dataset version, commit, hardware, duration
  split.json        participants per split (disjointness asserted)
  thresholds.json   Monitor / Alert / Act thresholds + the validation tuning curves
  results.json      ablation table (SisFall), UR Fall card, UMAFall cross-dataset check
  curves.json       ROC and precision-recall curves on the test participants
  importance.json   permutation importance on validation participants
  errors.json       test trials the model got wrong (for the errors stage)
"""
from __future__ import annotations

import argparse
import json
import os
import sys

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.inspection import permutation_importance
from sklearn.metrics import log_loss, precision_recall_curve, roc_auc_score, roc_curve
from sklearn.model_selection import GroupKFold

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
from arsim import labels as L  # noqa: E402
from arsim import risk as R  # noqa: E402
from arsim.manifest import Run, dump  # noqa: E402

EVENT = ("fall", "near_fall")
# fall direction from the dataset's activity codes (SisFall does not say left vs right)
SISFALL_DIRECTION = {**{c: "forward" for c in ("F01", "F04", "F05", "F08", "F10", "F13")},
                     **{c: "backward" for c in ("F02", "F11", "F14")},
                     **{c: "lateral" for c in ("F03", "F09", "F12", "F15")}}  # F06/F07 vertical: excluded
UMAFALL_DIRECTION = {"forwardFall": "forward", "backwardFall": "backward", "lateralFall": "lateral"}
DIRS = ["forward", "backward", "lateral"]


# ------------------------------------------------------------------ helpers
def gbm(cfg, seed, n_iter=None):
    g = cfg["gbm"]
    return HistGradientBoostingClassifier(
        max_iter=n_iter or g["max_iter"], learning_rate=g["learning_rate"], max_leaf_nodes=g["max_leaf_nodes"],
        min_samples_leaf=g["min_samples_leaf"], l2_regularization=g["l2_regularization"],
        class_weight="balanced", early_stopping=False, random_state=seed)


def trial_series(score, trial, te, inst):
    """Group window scores into per-trial 1 Hz series ordered by window end time."""
    out = {}
    for k in np.unique(trial):
        m = np.nonzero(trial == k)[0]
        o = m[np.argsort(te[m])]
        out[int(k)] = (te[o], score[o], inst[o])
    return out


def run_decisions(series, thr):
    res = {}
    for k, (t, s, ins) in series.items():
        lvl, care = R.levels(s, ins, thr)
        alert = lvl >= 2
        edges = int(np.sum(alert[1:] & ~alert[:-1]) + (alert[0] if len(alert) else 0))
        mon = s >= thr["monitor"]
        mon_edges = int(np.sum(mon[1:] & ~mon[:-1]) + (mon[0] if len(mon) else 0))
        res[k] = dict(alerted=bool(alert.any()), episodes=edges, monitor_episodes=mon_edges,
                      cue=float(t[np.argmax(alert)]) if alert.any() else None,
                      act=bool((lvl == 3).any()), caregiver=bool(care.any()), ticks=len(t))
    return res


def summarize(dec, kinds, markers):
    ordinary = [k for k in dec if kinds[k] == "ordinary"]
    hours = sum(dec[k]["ticks"] for k in ordinary) / 3600.0
    out = dict(n_trials={c: sum(1 for k in dec if kinds[k] == c) for c in ("ordinary", "near_fall", "fall")},
               monitored_hours_ordinary=round(hours, 3))
    for c in ("fall", "near_fall"):
        ks = [k for k in dec if kinds[k] == c]
        out[f"sensitivity_{c}"] = (sum(dec[k]["alerted"] for k in ks) / len(ks)) if ks else None
    out["specificity_trial"] = (1 - sum(dec[k]["alerted"] for k in ordinary) / len(ordinary)) if ordinary else None
    out["false_prompts"] = int(sum(dec[k]["episodes"] for k in ordinary))
    out["false_prompts_per_hour"] = out["false_prompts"] / hours if hours > 0 else None
    # cue time relative to the automatic IMPACT MARKER (proxy; not the proposal's lead time)
    rel = [dec[k]["cue"] - markers[k] for k in dec if kinds[k] == "fall" and dec[k]["alerted"] and markers.get(k) is not None]
    out["cue_minus_impact_marker_s"] = dict(
        n=len(rel), median=float(np.median(rel)) if rel else None,
        q25=float(np.percentile(rel, 25)) if rel else None, q75=float(np.percentile(rel, 75)) if rel else None,
        before=int(sum(r < 0 for r in rel)), at=int(sum(r == 0 for r in rel)), after=int(sum(r > 0 for r in rel)))
    out["lead_time_s"] = None  # TBD: needs a human-marked first visible loss of balance
    return out


def fa_per_hour(dec, kinds, key="episodes"):
    ordinary = [k for k in dec if kinds[k] == "ordinary"]
    hours = sum(dec[k]["ticks"] for k in ordinary) / 3600.0
    return sum(dec[k][key] for k in ordinary) / hours if hours else float("nan")


def tune_thresholds(series, kinds, dcfg, run, model_id):
    """Pick Monitor / Alert / Act on VALIDATION participants for the false-alarm target."""
    allscores = np.concatenate([s for (_, s, _) in series.values()])
    cands = np.unique(np.quantile(allscores, np.linspace(0.5, 1.0, 400)))
    target = dcfg["fa_target_alert_per_hour"]
    curve = []
    for c in cands:
        thr = dict(monitor=c, alert=c, act=np.inf)
        dec = run_decisions(series, thr)
        falls = [k for k in dec if kinds[k] == "fall"]
        nears = [k for k in dec if kinds[k] == "near_fall"]
        curve.append(dict(thr=float(c), alert_fa_per_h=fa_per_hour(dec, kinds),
                          monitor_fa_per_h=fa_per_hour(dec, kinds, "monitor_episodes"),
                          sens_fall=float(np.mean([dec[k]["alerted"] for k in falls])) if falls else None,
                          sens_near_fall=float(np.mean([dec[k]["alerted"] for k in nears])) if nears else None))

    def lowest(key, limit, floor=-np.inf):
        ok = [p["thr"] for p in curve if p[key] <= limit and p["thr"] >= floor]
        return float(min(ok)) if ok else float(cands[-1])

    alert = lowest("alert_fa_per_h", target)
    monitor = min(lowest("monitor_fa_per_h", target * dcfg["monitor_multiplier"]), alert)
    act = lowest("alert_fa_per_h", target * dcfg["act_multiplier"], floor=alert)
    run.log(event="thresholds", model=model_id, monitor=monitor, alert=alert, act=act)
    return dict(monitor=monitor, alert=alert, act=act), curve


def roc_pr(y, s, n=200):
    fpr, tpr, _ = roc_curve(y, s)
    pr, rc, _ = precision_recall_curve(y, s)
    idx = np.unique(np.linspace(0, len(fpr) - 1, min(n, len(fpr))).astype(int))
    idx2 = np.unique(np.linspace(0, len(pr) - 1, min(n, len(pr))).astype(int))
    return dict(auroc=float(roc_auc_score(y, s)), fpr=fpr[idx].round(4).tolist(), tpr=tpr[idx].round(4).tolist(),
                precision=pr[idx2].round(4).tolist(), recall=rc[idx2].round(4).tolist(), prevalence=float(np.mean(y)))


def fit_logged(cfg, seed, Xtr, ytr, Xva, yva, run, model_id):
    """Fit max_iter rounds, log train/validation log loss per round, choose the best round
    (minimum validation loss), note where patience-based early stopping would stop, and
    refit with exactly that many rounds."""
    clf = gbm(cfg, seed).fit(Xtr, ytr)
    best, best_loss, stop_at = 0, np.inf, None
    patience = cfg["gbm"]["patience"]
    for i, (ptr, pva) in enumerate(zip(clf.staged_predict_proba(Xtr), clf.staged_predict_proba(Xva))):
        tl, vl = log_loss(ytr, ptr[:, 1], labels=[0, 1]), log_loss(yva, pva[:, 1], labels=[0, 1])
        rec = dict(event="round", model=model_id, round=i + 1, train_loss=round(tl, 5), val_loss=round(vl, 5))
        if (i + 1) % 10 == 0 or i == 0:
            rec["val_auroc"] = round(float(roc_auc_score(yva, pva[:, 1])), 5)
        run.log(**rec)
        if vl < best_loss - 1e-6:
            best, best_loss = i + 1, vl
        elif stop_at is None and i + 1 - best >= patience:
            stop_at = i + 1
    run.log(event="early_stopping", model=model_id, best_round=best, best_val_loss=round(best_loss, 5),
            stopped_at=stop_at or cfg["gbm"]["max_iter"], patience=patience)
    return gbm(cfg, seed, n_iter=best).fit(Xtr, ytr), best


# ------------------------------------------------------------------ SisFall ablation
def sisfall(cfg, data, out, run, rate="200"):
    npz = np.load(os.path.join(data, f"sisfall_windows_{rate}hz.npz"))
    trials = json.load(open(os.path.join(data, "sisfall_trials.json")))
    X, names, y, te, tid = npz["X"], list(npz["names"]), npz["y"], npz["te"], npz["trial"]
    subj = np.array([trials[t]["subject"] for t in tid])
    kinds = {t["trial"]: t["kind"] for t in trials}
    markers = {t["trial"]: t["marker_s"] for t in trials}
    fallers = {t["subject"] for t in trials if t["kind"] == "fall"}
    present = set(subj)
    split = L.split_participants(present, fallers, cfg["seed"], tuple(cfg["split"]["frac"]),
                                 force_test=[s for s in cfg["split"]["force_test"] if s in present])
    S = {k: np.isin(subj, v) for k, v in split.items()}
    target = np.isin(y, EVENT).astype(int)
    lab = y != "excluded"
    gi = names.index("gyro_max")
    inst_thr = float(np.quantile(X[S["train"] & (y == "ordinary"), gi], cfg["instability_quantile"]))
    inst = X[:, gi] >= inst_thr
    run.log(event="split", rate=rate, **{k: len(v) for k, v in split.items()},
            windows_train=int((S["train"] & lab).sum()), windows_val=int((S["val"] & lab).sum()),
            windows_test=int((S["test"] & lab).sum()))

    model, best = fit_logged(cfg, cfg["seed"], X[S["train"] & lab], target[S["train"] & lab],
                             X[S["val"] & lab], target[S["val"] & lab], run, f"waist_gbm_{rate}hz")
    scores = {"waist_gbm": model.predict_proba(X)[:, 1], "waist_threshold": X[:, names.index("svm_max")]}
    thresholds, curves, rows, roc = {}, {}, {}, {}
    for mid, sc in scores.items():
        ser_val = trial_series(sc[S["val"]], tid[S["val"]], te[S["val"]], inst[S["val"]])
        thr, curve = tune_thresholds(ser_val, kinds, cfg["decision"], run, mid)
        thresholds[mid], curves[mid] = thr, curve
        ser_te = trial_series(sc[S["test"]], tid[S["test"]], te[S["test"]], inst[S["test"]])
        dec = run_decisions(ser_te, thr)
        rows[mid] = summarize(dec, kinds, markers)
        mte = S["test"] & lab
        spec_w = float(np.mean(sc[mte & (y == "ordinary")] < thr["alert"]))
        rows[mid]["specificity_window"] = spec_w
        for grp in ("young", "older"):
            ks = {k: v for k, v in dec.items() if trials[k]["group"] == grp}
            if any(kinds[k] == "ordinary" for k in ks):
                rows[mid][f"false_prompts_per_hour_{grp}"] = fa_per_hour(ks, kinds)
        roc[mid] = roc_pr(target[mte], sc[mte])
        rows[mid]["auroc_window"] = roc[mid]["auroc"]
        if mid == "waist_gbm":
            wrong = [dict(trial=k, subject=trials[k]["subject"], code=trials[k]["code"], rep=trials[k]["rep"],
                          kind=kinds[k], alerted=d["alerted"], cue=d["cue"], marker=markers[k],
                          episodes=d["episodes"])
                     for k, d in dec.items() if (kinds[k] == "ordinary") == d["alerted"]]
            series_wrong = {str(w["trial"]): dict(t=ser_te[w["trial"]][0].tolist(),
                                                  score=np.round(ser_te[w["trial"]][1], 4).tolist())
                            for w in wrong[:40]}
    imp = permutation_importance(model, X[S["val"] & lab], target[S["val"] & lab], scoring="roc_auc",
                                 n_repeats=cfg["importance_repeats"], random_state=cfg["seed"], n_jobs=1)
    importance = sorted(({"feature": n, "mean": float(m), "std": float(s)}
                         for n, m, s in zip(names, imp.importances_mean, imp.importances_std)),
                        key=lambda d: -d["mean"])
    split_of_trial = {t["trial"]: next(k for k, v in split.items() if t["subject"] in v)
                      for t in trials if t["subject"] in present}
    direction = direction_eval(cfg, X, te, tid, trials, split_of_trial, markers, run, external=True)
    return dict(split=split, thresholds=thresholds, curves=curves, rows=rows, roc=roc, importance=importance,
                direction={k: v for k, v in direction.items() if not k.startswith("_")},
                direction_model=direction.get("_model_1s"),
                best_round=best, instability_gyro_dps=inst_thr, feature_names=names,
                errors=dict(wrong=wrong, series=series_wrong), model=model, scores=scores)


# ------------------------------------------------------------------ fall direction
def direction_windows(X, te, tid, direction, markers, offset):
    """One window per fall trial: the window ending `offset` s after the impact marker
    (offset -1.0 = data up to 1 s BEFORE impact, offset 0 = up to the impact)."""
    rows, labs, trials = [], [], []
    for k, d in direction.items():
        m = np.nonzero(tid == k)[0]
        if not len(m) or markers.get(k) is None:
            continue
        j = m[np.argmin(np.abs(te[m] - (markers[k] + offset)))]
        rows.append(j)
        labs.append(DIRS.index(d))
        trials.append(k)
    return np.array(rows, int), np.array(labs, int), trials


def direction_eval(cfg, X, te, tid, trials_meta, split_of_trial, markers, run, external=None):
    """Fall-direction predictor (forward / backward / lateral), trained on training
    participants' fall trials, scored once on held-out test participants."""
    direction = {t["trial"]: SISFALL_DIRECTION[t["code"]] for t in trials_meta
                 if t["kind"] == "fall" and t["code"] in SISFALL_DIRECTION}
    out = {}
    for name, off in (("1s_before_impact_marker", -1.0), ("at_impact_marker", 0.0)):
        idx, y, ks = direction_windows(X, te, tid, direction, markers, off)
        sp = np.array([split_of_trial[k] for k in ks])
        small = dict(cfg)
        small["gbm"] = dict(cfg["gbm"], max_iter=200, min_samples_leaf=10)
        clf = gbm(small, cfg["seed"])
        clf.set_params(class_weight="balanced")
        tr, ts = sp != "test", sp == "test"
        clf.fit(X[idx[tr]], y[tr])
        pred = clf.predict(X[idx[ts]])
        cm = np.zeros((3, 3), int)
        for a, b in zip(y[ts], pred):
            cm[a, b] += 1
        out[name] = dict(accuracy=float(np.mean(pred == y[ts])), n_test=int(ts.sum()), n_train=int(tr.sum()),
                         confusion=cm.tolist(), classes=DIRS,
                         chance_majority=float(np.max(np.bincount(y[ts], minlength=3)) / max(1, ts.sum())))
        if external is not None and name == "1s_before_impact_marker":
            out["_model_1s"] = clf
    run.log(event="direction", **{k: v["accuracy"] for k, v in out.items() if not k.startswith("_")})
    return out


# ------------------------------------------------------------------ UR Fall card
def urfall(cfg, data, run):
    """Sequence-level 5-fold CV (participant IDs are not published, so a participant
    split is impossible and the same people may appear in train and test folds).
    Timing is scored against the first 'transition' frame; that label turns out to be a
    fixed 30-frame window ending at the impact, so timing here is a PROXY (impact - 1 s)."""
    npz = np.load(os.path.join(data, "urfall_windows.npz"))
    seqs = json.load(open(os.path.join(data, "urfall_seqs.json")))
    X, names, y, te, sq = npz["X"], list(npz["names"]), npz["y"], npz["te"], npz["seq"]
    kinds = {s["seq"]: s["kind"] for s in seqs}
    onset = {s["seq"]: s["onset_s"] for s in seqs}
    target = np.isin(y, EVENT).astype(int)
    lab = y != "excluded"
    cam_cols = [i for i, n in enumerate(names) if n.startswith("cam_")]
    waist_cols = [i for i, n in enumerate(names) if not n.startswith("cam_")]
    models = {"waist_threshold": None, "waist_gbm": waist_cols, "waist_camera_gbm": waist_cols + cam_cols}
    no_inst = np.ones(len(y), bool)  # no gyroscope in UR Fall: Act gate not available
    oof = {m: np.zeros(len(y)) for m in models}
    dec_all = {m: {} for m in models}
    gkf = GroupKFold(n_splits=5)
    small = dict(cfg)
    small["gbm"] = dict(cfg["gbm"], max_iter=cfg["urfall_rounds"], min_samples_leaf=10)
    for fold, (tr, ts) in enumerate(gkf.split(X, target, sq)):
        for m, cols in models.items():
            if cols is None:
                s_tr, s_ts = X[tr, names.index("svm_max")], X[ts, names.index("svm_max")]
            else:
                mtr = tr[lab[tr]]
                clf = gbm(small, cfg["seed"]).fit(X[np.ix_(mtr, cols)], target[mtr])
                s_ts = clf.predict_proba(X[np.ix_(ts, cols)])[:, 1]
                # training-fold scores for threshold choice, out-of-fold inside the training folds
                s_tr = np.zeros(len(tr))
                inner = GroupKFold(n_splits=4)
                for a, b in inner.split(tr, target[tr], sq[tr]):
                    ia = tr[a][lab[tr[a]]]
                    c2 = gbm(small, cfg["seed"]).fit(X[np.ix_(ia, cols)], target[ia])
                    s_tr[b] = c2.predict_proba(X[np.ix_(tr[b], cols)])[:, 1]
            ser_tr = trial_series(s_tr, sq[tr], te[tr], no_inst[tr])
            # same false-alarm rule for every row: lowest threshold with ZERO false prompts on
            # the training folds' everyday sequences (only ~4 min of them: a per-hour target
            # cannot be resolved)
            cands = np.unique(s_tr)
            thr_a = float(cands[-1])
            for c in cands:
                d = run_decisions(ser_tr, dict(monitor=c, alert=c, act=np.inf))
                if sum(d[k]["episodes"] for k in d if kinds[k] == "ordinary") == 0:
                    thr_a = float(c)
                    break
            oof[m][ts] = s_ts
            dec_all[m].update(run_decisions(trial_series(s_ts, sq[ts], te[ts], no_inst[ts]),
                                            dict(monitor=thr_a, alert=thr_a, act=np.inf)))
        run.log(event="urfall_fold", fold=fold)
    rows = {}
    for m in models:
        d = dec_all[m]
        falls = [k for k in d if kinds[k] == "fall"]
        ords = [k for k in d if kinds[k] == "ordinary"]
        timing = []
        for k in falls:
            if d[k]["alerted"] and onset[k] is not None:
                cls, lead = R.classify_timing(d[k]["cue"], onset[k])
                timing.append(dict(seq=k, name=seqs[k]["name"], cue_s=d[k]["cue"], transition_start_s=onset[k], timing=cls,
                                   lead_s=round(lead, 3)))
        all_falls = [x["seq"] for x in seqs if x["kind"] == "fall"]
        all_ords = [x["seq"] for x in seqs if x["kind"] == "ordinary"]
        rows[m] = dict(
            # unscored sequences (too short for one 2 s window with both sensors) count as MISSED falls
            sensitivity_fall=float(sum(d[k]["alerted"] for k in falls) / len(all_falls)),
            sensitivity_fall_scored_only=float(np.mean([d[k]["alerted"] for k in falls])),
            n_fall_total=len(all_falls), n_fall_scored=len(falls),
            n_ordinary_total=len(all_ords), n_ordinary_scored=len(ords),
            specificity_trial=float(1 - np.mean([d[k]["alerted"] for k in ords])),
            false_prompts=int(sum(d[k]["episodes"] for k in ords)),
            ordinary_minutes=round(sum(d[k]["ticks"] for k in ords) / 60.0, 2),
            auroc_window_oof=float(roc_auc_score(target[lab], oof[m][lab])),
            timing_reference="first 'transition' frame = impact - 1.0 s (fixed label window; a proxy, not a visible-onset mark)",
            timing_counts={c: sum(1 for x in timing if x["timing"] == c) for c in ("before", "at", "after")},
            lead_s_median_before=float(np.median([x["lead_s"] for x in timing if x["timing"] == "before"]))
            if any(x["timing"] == "before" for x in timing) else None,
            timing=timing)
    o2i = [dict(name=s["name"], onset_s=s["onset_s"], impact_s=s.get("impact_s"), lying_s=s.get("lying_s"),
                transition_frames=s.get("transition_frames"),
                transition_to_impact_s=round(s["impact_s"] - s["onset_s"], 3))
           for s in seqs if s["kind"] == "fall" and s.get("impact_s") is not None and s["onset_s"] is not None]
    vals = np.array([x["transition_to_impact_s"] for x in o2i]) if o2i else np.array([])
    frames = sorted({x["transition_frames"] for x in o2i})
    onset_to_impact = dict(
        measurable=False,
        finding=(f"In all {len(o2i)} falls the dataset's 'transition' label spans {frames} camera frames and ends "
                 "one frame before the acceleration peak. It is a fixed window placed back from the impact, not an "
                 "independent onset mark, so UR Fall cannot measure the onset-to-impact interval. TBD: needs "
                 "human-marked onsets (UP-Fall team labels)."),
        transition_frames_values=frames, n=len(o2i),
        transition_to_impact_median_s=float(np.median(vals)) if len(vals) else None,
        transition_to_impact_min_s=float(vals.min()) if len(vals) else None,
        transition_to_impact_max_s=float(vals.max()) if len(vals) else None, per_fall=o2i)
    return dict(rows=rows, onset_to_impact=onset_to_impact, n_sequences=len(seqs), n_fall=sum(1 for s in seqs if s["kind"] == "fall"),
                n_ordinary=sum(1 for s in seqs if s["kind"] == "ordinary"),
                camera_features=[names[i] for i in cam_cols])


# ------------------------------------------------------------------ UMAFall check
def umafall(cfg, data, run, sis20):
    """External check: models trained on SisFall (20 Hz copy, training participants;
    thresholds from SisFall validation participants), applied unchanged to UMAFall's
    waist sensor. Different people, device, placement and protocol."""
    p = os.path.join(data, "umafall_windows.npz")
    if not os.path.exists(p):
        return None
    npz = np.load(p)
    trials = json.load(open(os.path.join(data, "umafall_trials.json")))
    ok = [t for t in trials if t.get("ok")]
    X, names, y, te, tid = npz["X"], list(npz["names"]), npz["y"], npz["te"], npz["trial"]
    assert names == sis20["feature_names"], "feature order differs between SisFall and UMAFall"
    kinds = {i: t.get("kind", "skipped") for i, t in enumerate(trials)}
    markers = {i: t.get("marker_s") for i, t in enumerate(trials)}
    gi = names.index("gyro_max")
    inst = X[:, gi] >= sis20["instability_gyro_dps"]
    rows = {}
    for mid in ("waist_threshold", "waist_gbm"):
        sc = X[:, names.index("svm_max")] if mid == "waist_threshold" else sis20["model"].predict_proba(X)[:, 1]
        dec = run_decisions(trial_series(sc, tid, te, inst), sis20["thresholds"][mid])
        rows[mid] = summarize(dec, kinds, markers)
        lab = y != "excluded"
        rows[mid]["auroc_window"] = float(roc_auc_score(np.isin(y[lab], EVENT).astype(int), sc[lab]))
    dmodel = sis20.get("direction_model")
    direction = None
    if dmodel is not None:
        dirs = {i: UMAFALL_DIRECTION[t["activity"]] for i, t in enumerate(trials)
                if t.get("ok") and t["kind"] == "fall" and t.get("activity") in UMAFALL_DIRECTION}
        idx, yd, _ = direction_windows(X, te, tid, dirs, markers, -1.0)
        if len(idx):
            pred = dmodel.predict(X[idx])
            cm = np.zeros((3, 3), int)
            for a, b in zip(yd, pred):
                cm[a, b] += 1
            direction = dict(accuracy=float(np.mean(pred == yd)), n=int(len(idx)), confusion=cm.tolist(), classes=DIRS,
                             setting="SisFall 20 Hz direction model, window ending 1 s before the impact marker")
    run.log(event="umafall_done", trials=len(ok))
    return dict(rows=rows, direction=direction, n_trials=len(ok), n_subjects=len({t["subject"] for t in ok}),
                rate_hz=float(np.median([t["rate_hz"] for t in ok])))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--smoke", action="store_true")
    a = ap.parse_args()
    cfg = json.load(open(a.config))
    if a.smoke:
        cfg["gbm"]["max_iter"] = 30
        cfg["urfall_rounds"] = 20
        cfg["importance_repeats"] = 1
    os.makedirs(a.out, exist_ok=True)
    with Run(a.out, cfg, dataset_file=os.path.join(a.data, "DATASET_VERSION.json")) as run:
        sis = sisfall(cfg, a.data, a.out, run, "200")
        sis20 = sisfall(cfg, a.data, a.out, run, "20")
        ur = urfall(cfg, a.data, run)
        uma = umafall(cfg, a.data, run, sis20)
        dcfg = cfg["decision"]
        table = [
            dict(id="waist_threshold", name="Waist-only threshold", inputs=["waist IMU"], status="measured",
                 method="peak acceleration magnitude in the window vs a tuned threshold", **sis["rows"]["waist_threshold"]),
            dict(id="waist_gbm", name="Waist-only GBM (added row)", inputs=["waist IMU"], status="measured",
                 method="gradient-boosted trees on waist-IMU window features; separates the model's effect from the sensor's",
                 **sis["rows"]["waist_gbm"]),
            dict(id="waist_camera_gbm", name="Waist + camera (GBM)", inputs=["waist IMU", "depth camera"], status="TBD",
                 reason="SisFall has no camera. Needs volunteer recordings with the depth camera."),
            dict(id="plus_insoles", name="+ insoles", inputs=["waist IMU", "depth camera", "insoles"], status="TBD",
                 reason="No public recording pairs insoles with these falls. Needs volunteer recordings."),
            dict(id="plus_eeg", name="+ EEG", inputs=["waist IMU", "depth camera", "insoles", "EEG"], status="TBD",
                 reason="No public EEG dataset in the proposal. Needs volunteer recordings."),
        ]
        results = dict(label="RECORDED", dataset="SisFall (waist device, 200 Hz)",
                       fa_target_alert_per_hour=dcfg["fa_target_alert_per_hour"],
                       fa_target_is_placeholder=dcfg["fa_target_is_placeholder"],
                       same_fa_rule="every row's Alert threshold is the lowest one whose validation false prompts per "
                                    "hour stay at or below the target",
                       test_participants=sis["split"]["test"], ablation=table, best_round=sis["best_round"],
                       urfall=ur, umafall=uma,
                       sisfall_20hz=dict(rows=sis20["rows"], best_round=sis20["best_round"]),
                       direction=dict(sisfall_200hz=sis["direction"], sisfall_20hz=sis20["direction"],
                                      note="classes from the datasets' activity codes: forward / backward / lateral. "
                                           "Left vs right is not labelled in SisFall or UMAFall (TBD: team labels)."))
        for name, obj in (("split.json", sis["split"]),
                          ("thresholds.json", dict(models=sis["thresholds"], curves=sis["curves"],
                                                   instability_gyro_dps=sis["instability_gyro_dps"],
                                                   decision=dcfg)),
                          ("results.json", results), ("curves.json", sis["roc"]),
                          ("importance.json", sis["importance"]), ("errors.json", sis["errors"])):
            dump(obj, os.path.join(a.out, name))
        run.log(event="written", files=["split.json", "thresholds.json", "results.json", "curves.json",
                                        "importance.json", "errors.json"])


if __name__ == "__main__":
    main()
