"""v5: direction only, measured where the deployed trigger fires (pre-registered in config/train_v5.json).

Three steps, run by jobs/train_v5.sbatch:
  prep   (project environment) refit the v3 and v4 pre-impact models with their recorded rounds and
         thresholds, check that they reproduce runs 109837 and 109872, and write the sample list
         (windows at fixed offsets, dense windows in the last 0.6 s, and trigger moments; out of fold
         for the non-test participants, from the refitted models for the test participants)
  cnn    scripts/train_v5_cnn.py in an environment with PyTorch (candidate C)
  final  (project environment) gradient-boosted candidates A3, A4, B3, B4, the average D, selection on
         the out-of-fold v4 trigger moments, test scoring, paired bootstrap, activity-group check

    python scripts/train_v5.py prep  --data <proc> --v3 <proc-v3> --out <dir> --config config/train_v5.json [--smoke]
    python scripts/train_v5.py final --data <proc> --v3 <proc-v3> --out <dir> --config config/train_v5.json [--smoke]

A smoke run drops the test participants from the sample list, so nothing held out is ever scored.
"""
from __future__ import annotations

import argparse
import json
import os
import pickle
import sys
import time

import numpy as np
from sklearn.metrics import log_loss

HERE = os.path.dirname(__file__)
ROOT = os.path.join(HERE, "..")
sys.path.insert(0, os.path.join(ROOT, "src"))
sys.path.insert(0, HERE)
import train as T  # noqa: E402
import train_v2 as V  # noqa: E402
import train_v3 as W  # noqa: E402
import train_v4 as V4  # noqa: E402
from arsim import labels as L  # noqa: E402
from arsim.manifest import Run, dump  # noqa: E402

DIRS = W.DIRS
CANDS = {"A3": ("base+signed", "off"), "A4": ("base+signed+context", "off"),
         "B3": ("base+signed", "dense"), "B4": ("base+signed+context", "dense")}


def jload(rel):
    return json.load(open(os.path.join(ROOT, rel)))


def group_of(code, groups):
    return next((g for g, cs in groups.items() if code in cs), "other")


def nearest(te_tr, idx_tr, t, tol):
    """Index of the window of one trial whose end is closest to t, or -1 if none within tol."""
    j = int(np.argmin(np.abs(te_tr - t)))
    return int(idx_tr[j]) if abs(te_tr[j] - t) <= tol else -1


def activity_baseline(y_train, g_train, g_eval):
    """Predict, for each evaluated sample, the most common direction of its activity group in training."""
    maj = {g: int(np.bincount(y_train[g_train == g], minlength=3).argmax()) for g in np.unique(g_train)}
    overall = int(np.bincount(y_train, minlength=3).argmax())
    return np.array([maj.get(g, overall) for g in g_eval])


def paired_boot(ok_a, ok_b, groups, reps, seed):
    """Participant-cluster bootstrap 95% interval of mean(ok_a) - mean(ok_b) (same samples)."""
    g = np.unique(groups)
    d = {x: (ok_a[groups == x].sum() - ok_b[groups == x].sum(), (groups == x).sum()) for x in g}
    rng = np.random.default_rng(seed)
    out = []
    for _ in range(reps):
        pick = rng.choice(g, len(g), replace=True)
        out.append(sum(d[x][0] for x in pick) / sum(d[x][1] for x in pick))
    return [float(np.percentile(out, 2.5)), float(np.percentile(out, 97.5))]


def setup(a, cfg):
    trials = json.load(open(os.path.join(a.data, "sisfall_trials.json")))
    npz = np.load(os.path.join(a.v3, "sisfall_v3.npz"))
    X, te, tid = npz["X"], npz["te"].astype(float), npz["trial"]
    names = list(npz["names"])
    subj = np.array([trials[t]["subject"] for t in tid])
    fallers = {t["subject"] for t in trials if t["kind"] == "fall"}
    present = set(subj.tolist())
    split = L.split_participants(present, fallers, cfg["seed"], tuple(cfg["split"]["frac"]),
                                 force_test=[s for s in cfg["split"]["force_test"] if s in present])
    test_subj = set(split["test"])
    non = sorted(present - test_subj)
    k = min(cfg["cv_folds"], len(non))
    subj_folds = [set(non[i::k]) for i in range(k)]
    return trials, X, te, tid, names, subj, test_subj, subj_folds


# ------------------------------------------------------------------ prep
def triggers(tag, B, feats, rounds, thr, F, ctx, smoke, run):
    trials, te, tid, subj, test_subj, subj_folds = ctx
    kinds = {t["trial"]: t["kind"] for t in trials}
    markers = {t["trial"]: t["marker_s"] for t in trials}
    lo, hi = B["positive_end_rel_marker_s"]
    pk = np.array([kinds[t] for t in tid])
    pm = np.array([markers[t] if markers[t] is not None else np.nan for t in tid], float)
    ppos = (pk == "fall") & (te - pm >= lo) & (te - pm <= hi)
    py = ppos.astype(int)
    p_test = np.isin(subj, list(test_subj))
    p_fit = (~p_test) & ((pk == "ordinary") | ppos)
    XE = F(feats)
    rounds = rounds if not smoke else min(rounds, 30)
    oof = V.oof_scores(B, rounds, XE, py, p_fit, subj, subj_folds, 20261216)
    trials_by = {t["trial"]: t for t in trials}
    hop = 0.1
    r_oof, f_oof = V.evaluate_triggers(V.trigger_series(oof[~p_test], tid[~p_test], te[~p_test]), thr, B["hold_steps"],
                                       kinds, markers, trials_by, hop, B)
    out = dict(oof=r_oof, falls_oof=f_oof)
    if not smoke:
        final = V.gbm(B, 20261216, rounds).fit(XE[p_fit], py[p_fit])
        s = final.predict_proba(XE[p_test])[:, 1]
        r_t, f_t = V.evaluate_triggers(V.trigger_series(s, tid[p_test], te[p_test]), thr, B["hold_steps"],
                                       kinds, markers, trials_by, hop, B)
        out.update(test=r_t, falls_test=f_t)
    run.log(event="trigger_refit", model=tag, oof_pre_impact=r_oof["pre_impact_fraction"],
            test_pre_impact=out.get("test", {}).get("pre_impact_fraction"))
    return out


def prep(a, cfg, run):
    trials, X, te, tid, names, subj, test_subj, subj_folds = setup(a, cfg)
    step, tol = cfg["context_step_s"], cfg["match_tolerance_s"]
    cache = {}

    def F(which):
        key = which.replace("v2", "base")
        if key not in cache:
            cache[key] = V4.feature_matrix(X, names, te, tid, key, step)
        return cache[key]

    ctx = (trials, te, tid, subj, test_subj, subj_folds)
    c3, c4 = jload("config/train_v3.json")["preimpact"], jload("config/train_v4.json")["preimpact"]
    r3, r4 = jload("viewer/data/real/v3/results_v3.json"), jload("viewer/data/real/v4/results_v4.json")
    trig = {
        "trig3": triggers("v3", c3, r3["preimpact"]["choice"]["features"], r3["preimpact"]["choice"]["best_round"],
                          r3["preimpact"]["threshold"], F, ctx, a.smoke, run),
        "trig4": triggers("v4", c4, r4["preimpact"]["choice"]["features"], r4["preimpact"]["choice"]["best_round"],
                          r4["preimpact"]["threshold"], F, ctx, a.smoke, run)}
    labels = {t["trial"]: T.SISFALL_DIRECTION[t["code"]] for t in trials
              if t["kind"] == "fall" and t["code"] in T.SISFALL_DIRECTION and t["marker_s"] is not None}
    guard = {}
    if not a.smoke:   # reproduction guard: the refits must match the recorded runs
        for name, rec in (("trig3", r3), ("trig4", r4)):
            got, want = trig[name]["test"], rec["preimpact"]["test"]
            n_lab = sum(1 for f in trig[name]["falls_test"] if f["pre_impact"] and f["trial"] in labels)
            g = dict(pre_impact_got=got["pre_impact_fraction"], pre_impact_recorded=want["pre_impact_fraction"],
                     false_triggers_got=got["false_triggers"], false_triggers_recorded=want["false_triggers"],
                     labelled_at_trigger_got=n_lab, labelled_at_trigger_recorded=rec["direction"]["at_trigger"]["n"])
            g["ok"] = (abs(g["pre_impact_got"] - g["pre_impact_recorded"]) < 1e-9 and g["false_triggers_got"] == g["false_triggers_recorded"]
                       and g["labelled_at_trigger_got"] == g["labelled_at_trigger_recorded"])
            guard[name] = g
        run.log(event="reproduction_guard", **{k: v["ok"] for k, v in guard.items()})
        if not all(v["ok"] for v in guard.values()):
            dump(dict(guard=guard), os.path.join(a.out, "prep_v5.json"), indent=1)
            raise SystemExit("reproduction guard failed: the refitted triggers do not match the recorded runs")

    order = {}
    for i, k in enumerate(tid):
        order.setdefault(int(k), []).append(i)
    order = {k: np.array(v) for k, v in order.items()}
    fold_of = {s: i for i, f in enumerate(subj_folds) for s in f}
    rows = []

    def add(k, t, kind, off):
        m = order.get(int(k))
        if m is None:
            return
        j = nearest(te[m], m, t, tol)
        if j < 0:
            return
        s = trials[k]["subject"]
        if a.smoke and s in test_subj:
            return
        rows.append((j, te[j], DIRS.index(labels[k]), kind, off, k, s, s in test_subj, fold_of.get(s, -1),
                     trials[k]["code"], group_of(trials[k]["code"], cfg["groups"])))

    for k in labels:
        mk = trials[k]["marker_s"]
        for o in cfg["offsets_s"]:
            add(k, mk + o, "off", o)
        for o in cfg["dense_s"]:
            add(k, mk + o, "dense", o)
    for name, r in trig.items():
        for key in ("falls_oof", "falls_test"):
            for f in r.get(key, []):
                if f["pre_impact"] and f["trial"] in labels:
                    add(f["trial"], trials[f["trial"]]["marker_s"] - f["lead_s"], name, -f["lead_s"])
    cols = list(zip(*rows))
    np.savez_compressed(os.path.join(a.out, "samples_v5.npz"), j=np.array(cols[0]), end_s=np.array(cols[1]), y=np.array(cols[2]),
                        kind=np.array(cols[3]), off=np.array(cols[4], float), trial=np.array(cols[5]), subj=np.array(cols[6]),
                        is_test=np.array(cols[7]), fold=np.array(cols[8]), code=np.array(cols[9]), group=np.array(cols[10]))
    summary = dict(n_samples=len(rows), by_kind={k: int(sum(r[3] == k for r in rows)) for k in ("off", "dense", "trig3", "trig4")},
                   guard=guard, smoke=a.smoke,
                   trigger_oof={k: dict(pre_impact_fraction=v["oof"]["pre_impact_fraction"], false_triggers_per_hour=v["oof"]["false_triggers_per_hour"])
                                for k, v in trig.items()})
    dump(summary, os.path.join(a.out, "prep_v5.json"), indent=1)
    run.log(event="samples", **summary["by_kind"])


# ------------------------------------------------------------------ final
def final(a, cfg, run):
    trials, X, te, tid, names, subj, test_subj, subj_folds = setup(a, cfg)
    S = np.load(os.path.join(a.out, "samples_v5.npz"))
    j, y, kind, off, fold, is_test, g, grp, code = (S[k] for k in ("j", "y", "kind", "off", "fold", "is_test", "subj", "group", "code"))
    G = cfg["gbm"]
    seed, reps = cfg["seed"], cfg["bootstrap_resamples"] if not a.smoke else 50
    cap = G["max_iter_cap"] if not a.smoke else 30
    probs, info, models = {}, {}, {}
    for name, (feats, train_kind) in CANDS.items():
        Xc = V4.feature_matrix(X, names, te, tid, feats, cfg["context_step_s"])[j]
        trm = (kind == train_kind) & ~is_test
        best, loss = W.grouped_cv_multi(G, Xc[trm], y[trm], g[trm], subj_folds, seed, cap)
        p = np.full((len(y), 3), np.nan)
        for f in sorted(set(fold[~is_test].tolist())):
            c = W.clf_multi(G, seed, best).fit(Xc[trm & (fold != f)], y[trm & (fold != f)])
            ev = ~is_test & (fold == f)
            p[ev] = c.predict_proba(Xc[ev])
        if not a.smoke:
            c = W.clf_multi(G, seed, best).fit(Xc[trm], y[trm])
            p[is_test] = c.predict_proba(Xc[is_test])
            models[name] = c
        probs[name] = p
        info[name] = dict(features=feats, trained_on=train_kind, best_round=best, cv_log_loss_training_windows=loss, reached_cap=best == cap)
        run.log(event="candidate", name=name, best_round=best, cv_log_loss=round(loss, 5))
    cnn_path = os.path.join(a.out, "cnn_probs.npz")
    probs["C"] = np.load(cnn_path)["probs"]
    info["C"] = json.load(open(os.path.join(a.out, "cnn.json")))
    sel = (kind == "trig4") & ~is_test
    if not sel.any():
        if not a.smoke:
            raise SystemExit("no out-of-fold v4 trigger moments to select on")
        # smoke only: capped trigger models rarely reach the recorded threshold, so check the pipeline on dense windows
        sel = (kind == "dense") & ~is_test
        run.log(event="smoke_selection_on_dense_windows")

    def measure(p, m):
        if not m.any():
            return dict(n=0, log_loss=None, accuracy=None)
        ok = np.isfinite(p[m]).all(1)
        return dict(n=int(m.sum()), log_loss=float(log_loss(y[m][ok], p[m][ok], labels=[0, 1, 2])),
                    accuracy=float(np.mean(p[m].argmax(1) == y[m])))
    oof = {nm: measure(p, sel) for nm, p in probs.items()}
    bestB = min(("B3", "B4"), key=lambda nm: oof[nm]["log_loss"])
    probs["D"] = (probs["C"] + probs[bestB]) / 2
    info["D"] = dict(average_of=["C", bestB])
    oof["D"] = measure(probs["D"], sel)
    chosen = min(oof, key=lambda nm: oof[nm]["log_loss"])
    ref = min(("A3", "A4"), key=lambda nm: oof[nm]["log_loss"])
    margin = cfg["adoption_margin_pct_points"] / 100
    adopted = chosen if (chosen not in ("A3", "A4") and oof[chosen]["accuracy"] - max(oof["A3"]["accuracy"], oof["A4"]["accuracy"]) >= margin) else ref
    run.log(event="selection", chosen_by_log_loss=chosen, adopted=adopted, oof={k: (round(v["log_loss"], 4), round(v["accuracy"], 4)) for k, v in oof.items()})
    tr_all = ~is_test & (kind == "dense")
    res = dict(label="RECORDED" if not a.smoke else "SMOKE (not reported)", version="v5",
               test_set_note=cfg["preregistration"]["test_set_history"], candidates=info,
               selection=dict(measure="out-of-fold log loss at the out-of-fold v4 trigger moments (non-test participants)",
                              out_of_fold=oof, lowest_log_loss=chosen, reference=ref, adopted=adopted,
                              adoption_rule=cfg["preregistration"]["selection_rule"]),
               prep=json.load(open(os.path.join(a.out, "prep_v5.json"))))
    # out-of-fold detail (non-test), including the activity-only baseline per fold
    act_oof = np.full(len(y), -1)
    for f in sorted(set(fold[~is_test].tolist())):
        trn = tr_all & (fold != f)
        ev = ~is_test & (fold == f)
        act_oof[ev] = activity_baseline(y[trn], grp[trn], grp[ev])
    res["out_of_fold_detail"] = {k_: dict(
        activity_only_baseline=float(np.mean(act_oof[m] == y[m])),
        by_candidate={nm: float(np.mean(p[m].argmax(1) == y[m])) for nm, p in probs.items()}, n=int(m.sum()))
        if m.any() else dict(n=0)
        for k_, m in (("trig4", (kind == "trig4") & ~is_test), ("trig3", (kind == "trig3") & ~is_test),
                      ("off_-1.0", (kind == "off") & (off == -1.0) & ~is_test))}
    if not a.smoke:
        maj = int(np.bincount(y[tr_all], minlength=3).argmax())
        act = activity_baseline(y[tr_all], grp[tr_all], grp)
        test = {}
        for nm, p in probs.items():
            pred = p.argmax(1)
            row = {}
            for k_ in ("trig4", "trig3"):
                m = is_test & (kind == k_)
                row[k_] = W.direction_metrics(y[m], pred[m], g[m], maj, reps, seed)
                row[k_]["by_group"] = {gg: dict(n=int((m & (grp == gg)).sum()), accuracy=float(np.mean(pred[m & (grp == gg)] == y[m & (grp == gg)])))
                                       for gg in cfg["groups"] if (m & (grp == gg)).any()}
            row["offsets"] = {f"{o:+.1f}s": W.direction_metrics(y[is_test & (kind == "off") & (off == o)], pred[is_test & (kind == "off") & (off == o)],
                                                                g[is_test & (kind == "off") & (off == o)], maj, reps, seed) for o in cfg["offsets_s"]}
            test[nm] = row
        base = {}
        for k_ in ("trig4", "trig3"):
            m = is_test & (kind == k_)
            base[k_] = dict(majority=float(np.mean(y[m] == maj)), activity_only=float(np.mean(act[m] == y[m])),
                            activity_only_by_group={gg: float(np.mean(act[m & (grp == gg)] == y[m & (grp == gg)]))
                                                    for gg in cfg["groups"] if (m & (grp == gg)).any()})
        m1 = is_test & (kind == "off") & (off == -1.0)
        base["off_-1.0"] = dict(majority=float(np.mean(y[m1] == maj)), activity_only=float(np.mean(act[m1] == y[m1])))
        m = is_test & (kind == "trig4")
        ok = {nm: (p[m].argmax(1) == y[m]).astype(float) for nm, p in probs.items()}
        res["test"] = dict(by_candidate=test, baselines=base,
                           paired_difference_at_v4_trigger={f"{adopted}-{r}": dict(
                               difference=float(ok[adopted].mean() - ok[r].mean()),
                               ci95_participant_bootstrap=paired_boot(ok[adopted], ok[r], g[m], reps, seed)) for r in ("A3", "A4") if r != adopted},
                           note="test participants scored once; trigger moments from the refitted v3 and v4 pre-impact models")
        if adopted in ("B3", "B4"):
            c, n1 = models[adopted], 300
            xx = V4.feature_matrix(X, names, te, tid, CANDS[adopted][0], cfg["context_step_s"])[j[:1]]
            t0 = time.perf_counter()
            for _ in range(n1):
                c.predict_proba(xx)
            res["timing"] = dict(score_ms_per_window_one_process=(time.perf_counter() - t0) / n1 * 1000,
                                 model_kb=len(pickle.dumps(c)) / 1024, note="cluster CPU; feature time as in v3")
        run.log(event="scored_test", adopted=adopted, acc_trig4={nm: round(t["trig4"]["accuracy"], 4) for nm, t in test.items()})
    dump(res, os.path.join(a.out, "results_v5.json"), indent=1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("step", choices=["prep", "final"])
    ap.add_argument("--data", required=True)
    ap.add_argument("--v3", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--smoke", action="store_true")
    a = ap.parse_args()
    cfg = json.load(open(a.config))
    os.makedirs(os.path.join(a.out, a.step), exist_ok=True)
    with Run(os.path.join(a.out, a.step), cfg, dataset_file=os.path.join(a.data, "DATASET_VERSION.json")) as run:
        (prep if a.step == "prep" else final)(a, cfg, run)


if __name__ == "__main__":
    main()
