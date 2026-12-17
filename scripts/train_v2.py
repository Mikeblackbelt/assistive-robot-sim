"""v2 training + evaluation job (cluster, jobs/train_v2.sbatch). Pre-registered in config/train_v2.json.

Every choice (model settings, boosting rounds, thresholds, the Act gate) is made on the 29 non-test
SisFall participants with participant-grouped cross-validation. The 9 test participants (the same
people as in the baseline run 109755) are scored once, at the end, by the chosen configuration.

Parts
  A  waist_gbm_v2      the baseline's Alert model (same windows, labels, sustain and target),
                       with out-of-fold threshold tuning, converged boosting, a small model grid,
                       and the Act gate from older adults' everyday activity
  B  waist_preimpact   new: 1 s windows every 0.1 s, labelled positive in the half second before
                       the impact marker; trigger after 2 consecutive steps above threshold
  C  waist_tilt_rule   new: revision 2.1's fast trigger without its camera gate: trunk tilt rate
                       above a threshold for 0.1 s

Outputs: results_v2.json, thresholds_v2.json, cv_v2.json, metrics.jsonl, manifest.json.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

import numpy as np
from scipy import stats
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import log_loss

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..", "src"))
sys.path.insert(0, HERE)
import train as T  # noqa: E402  (baseline helpers: decisions, summaries, threshold tuning)
from arsim import labels as L  # noqa: E402
from arsim.manifest import Run, dump  # noqa: E402


# ------------------------------------------------------------------ statistics
def poisson_ci(k, hours, conf=0.95):
    """Exact (Garwood) interval for a rate of k events in `hours` hours, per hour."""
    if not hours:
        return [None, None]
    a = 1 - conf
    lo = 0.0 if k == 0 else stats.chi2.ppf(a / 2, 2 * k) / 2
    hi = stats.chi2.ppf(1 - a / 2, 2 * k + 2) / 2
    return [float(lo / hours), float(hi / hours)]


def wilson_ci(x, n, conf=0.95):
    if not n:
        return [None, None]
    z = stats.norm.ppf(1 - (1 - conf) / 2)
    p = x / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return [float(c - h), float(c + h)]


# ------------------------------------------------------------------ models
def gbm(p, seed, n_iter):
    return HistGradientBoostingClassifier(
        max_iter=int(n_iter), learning_rate=p["learning_rate"], max_leaf_nodes=p["max_leaf_nodes"],
        min_samples_leaf=p["min_samples_leaf"], l2_regularization=p["l2_regularization"],
        class_weight="balanced", early_stopping=False, random_state=seed)


def context(X, te, tid, step):
    """Append the change since the window that ended `step` seconds earlier in the same trial."""
    order = np.lexsort((te, tid))
    prev = np.arange(len(X))
    o_t, o_k = te[order], tid[order]
    same = (o_k[1:] == o_k[:-1]) & (np.abs(o_t[1:] - o_t[:-1] - step) < 1e-3)
    prev[order[1:][same]] = order[:-1][same]
    return np.hstack([X, X - X[prev]])


def cv_curve(p, X, y, groups, folds, seed, cap, run, tag):
    """Mean out-of-fold log loss per boosting round over participant-grouped folds."""
    tot = np.zeros(cap)
    n = 0
    for f, (tr, va) in enumerate(folds):
        clf = gbm(p, seed, cap).fit(X[tr], y[tr])
        for i, pr in enumerate(clf.staged_predict_proba(X[va])):
            tot[i] += log_loss(y[va], pr[:, 1], labels=[0, 1]) * len(va)
        n += len(va)
        run.log(event="cv_fold", model=tag, fold=f, n_train=int(len(tr)), n_val=int(len(va)))
    curve = tot / n
    best = int(np.argmin(curve) + 1)
    run.log(event="cv_curve", model=tag, best_round=best, best_loss=round(float(curve[best - 1]), 5),
            cap=cap, reached_cap=bool(best == cap))
    return best, curve


def oof_scores(p, n_iter, X, y, fit_rows, groups, subjects_folds, seed):
    """Score every row of each held-out fold's participants with a model fitted on the other folds."""
    s = np.full(len(X), np.nan)
    for held in subjects_folds:
        out = np.isin(groups, list(held))
        tr = fit_rows & ~out
        clf = gbm(p, seed, n_iter).fit(X[tr], y[tr])
        s[out] = clf.predict_proba(X[out])[:, 1]
    return s


# ------------------------------------------------------------------ dense triggers (B, C)
def trigger_series(score, trial, te):
    out = {}
    for k in np.unique(trial):
        m = np.nonzero(trial == k)[0]
        o = m[np.argsort(te[m])]
        out[int(k)] = (te[o], score[o])
    return out


def fires(s, thr, hold):
    above = s >= thr
    if hold <= 1:
        return above
    run = np.convolve(above.astype(int), np.ones(hold, int), mode="full")[: len(above)]
    return run >= hold


def evaluate_triggers(series, thr, hold, kinds, markers, trials, hop, cfg):
    lo, hi = cfg["count_as_pre_impact_rel_marker_s"]
    falls, nears, ordinary = [], [], []
    episodes, steps = 0, 0
    ep_grp = {"young": [0, 0], "older": [0, 0]}
    for k, (t, s) in series.items():
        f = fires(s, thr, hold)
        kind = kinds[k]
        if kind == "ordinary":
            e = int(np.sum(f[1:] & ~f[:-1]) + (f[0] if len(f) else 0))
            episodes += e
            steps += len(t)
            g = ep_grp[trials[k]["group"]]
            g[0] += e
            g[1] += len(t)
            ordinary.append(k)
        elif kind == "near_fall":
            nears.append(bool(f.any()))
        else:
            m = markers[k]
            rel = t[f] - m
            pre = rel[(rel >= lo) & (rel < hi)]
            falls.append(dict(trial=k, code=trials[k]["code"], any=bool(f.any()),
                              pre_impact=bool(len(pre)), lead_s=float(-pre[0]) if len(pre) else None,
                              early=bool(np.any(rel < lo)),
                              first_rel_s=float(rel[0]) if len(rel) else None))
    hours = steps * hop / 3600.0
    leads = [x["lead_s"] for x in falls if x["lead_s"] is not None]
    n = len(falls)
    npre = sum(x["pre_impact"] for x in falls)
    res = dict(
        n_falls=n, n_near_falls=len(nears), n_ordinary_trials=len(ordinary), monitored_hours_ordinary=round(hours, 3),
        false_triggers=episodes, false_triggers_per_hour=episodes / hours if hours else None,
        false_triggers_per_hour_ci95=poisson_ci(episodes, hours),
        false_triggers_per_hour_young=ep_grp["young"][0] / (ep_grp["young"][1] * hop / 3600) if ep_grp["young"][1] else None,
        false_triggers_per_hour_older=ep_grp["older"][0] / (ep_grp["older"][1] * hop / 3600) if ep_grp["older"][1] else None,
        pre_impact_fraction=npre / n if n else None, pre_impact_ci95=wilson_ci(npre, n),
        any_trigger_fraction=sum(x["any"] for x in falls) / n if n else None,
        early_trigger_fraction=sum(x["early"] for x in falls) / n if n else None,
        lead_s=dict(n=len(leads), median=float(np.median(leads)) if leads else None,
                    q25=float(np.percentile(leads, 25)) if leads else None,
                    q75=float(np.percentile(leads, 75)) if leads else None,
                    values=[round(v, 3) for v in sorted(leads)]),
        lead_at_least={str(x): (sum(1 for v in leads if v >= x) / n if n else None) for x in cfg["lead_thresholds_s"]},
        near_fall_trigger_fraction=float(np.mean(nears)) if nears else None,
    )
    lat = [x for x in falls if T.SISFALL_DIRECTION.get(x["code"]) == "lateral"]
    res["lateral_falls"] = dict(n=len(lat), pre_impact_fraction=(sum(x["pre_impact"] for x in lat) / len(lat)) if lat else None,
                                lead_median_s=float(np.median([x["lead_s"] for x in lat if x["lead_s"] is not None]))
                                if any(x["lead_s"] is not None for x in lat) else None)
    return res, falls


def tune_trigger(series, hold, kinds, markers, trials, hop, cfg, target, run, tag):
    """Lowest threshold whose false triggers per hour (non-test, out of fold) stay at or below target.

    A coarse grid (top decile of everyday-activity scores) is refined wherever the false-trigger
    rate crosses the target: every distinct everyday score between the two neighbouring grid
    points is tried (up to 400), twice. (Run 109766 used the coarse grid only, which skipped
    the whole region where the target is met; see errors_log.json.)"""
    ords = np.concatenate([s for k, (t, s) in series.items() if kinds[k] == "ordinary"])
    top = np.unique(ords)
    memo = {}

    def ev(c):
        c = float(c)
        if c not in memo:
            r, _ = evaluate_triggers(series, c, hold, kinds, markers, trials, hop, cfg)
            memo[c] = dict(thr=c, fa_per_h=r["false_triggers_per_hour"], pre_impact=r["pre_impact_fraction"],
                           lead_median=r["lead_s"]["median"])
        return memo[c]

    for c in np.unique(np.quantile(ords, np.linspace(0.9, 1.0, 300))):
        ev(c)
    ev(ords.max() * 1.0001 + 1e-9)
    for _ in range(2):
        cs = sorted(memo)
        for a, b in zip(cs, cs[1:]):
            if memo[a]["fa_per_h"] > target >= memo[b]["fa_per_h"]:
                between = top[(top > a) & (top < b)]
                if len(between) > 400:
                    between = between[np.linspace(0, len(between) - 1, 400).astype(int)]
                for c in between:
                    ev(c)
    curve = [memo[c] for c in sorted(memo)]
    ok = [p["thr"] for p in curve if p["fa_per_h"] is not None and p["fa_per_h"] <= target]
    thr = float(min(ok)) if ok else float(max(memo))
    run.log(event="trigger_threshold", model=tag, thr=thr, target=target, candidates=len(curve))
    return thr, curve


# ------------------------------------------------------------------ main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--pre", required=True, help="folder with preimpact_windows.npz")
    ap.add_argument("--out", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--smoke", action="store_true")
    a = ap.parse_args()
    cfg = json.load(open(a.config))
    A, B = cfg["alert_model"], cfg["preimpact"]
    if a.smoke:
        A["max_iter_cap"], B["max_iter_cap"], A["cv_folds"] = 25, 20, 2
        A["grid"] = {"learning_rate": [0.1], "features": ["base", "base+context"]}
        cfg["importance_repeats"] = 1
    seed = cfg["seed"]
    os.makedirs(a.out, exist_ok=True)
    with Run(a.out, cfg, dataset_file=os.path.join(a.data, "DATASET_VERSION.json")) as run:
        npz = np.load(os.path.join(a.data, "sisfall_windows_200hz.npz"))
        trials = json.load(open(os.path.join(a.data, "sisfall_trials.json")))
        X0, y, te, tid = npz["X"], npz["y"], npz["te"], npz["trial"]
        names = list(npz["names"])
        subj = np.array([trials[t]["subject"] for t in tid])
        kinds = {t["trial"]: t["kind"] for t in trials}
        markers = {t["trial"]: t["marker_s"] for t in trials}
        groups_of = {t["trial"]: t["group"] for t in trials}
        fallers = {t["subject"] for t in trials if t["kind"] == "fall"}
        present = set(subj)
        split = L.split_participants(present, fallers, seed, tuple(cfg["split"]["frac"]),
                                     force_test=[s for s in cfg["split"]["force_test"] if s in present])
        test_subj = set(split["test"])
        non_subj = sorted(present - test_subj)
        run.log(event="split", test=sorted(test_subj), non_test=len(non_subj))
        # the same participant folds are used for every part
        k = min(A["cv_folds"], len(non_subj))
        subj_folds = [set(non_subj[i::k]) for i in range(k)]
        is_test = np.isin(subj, list(test_subj))
        lab = y != "excluded"
        target = np.isin(y, T.EVENT).astype(int)
        fit_rows = (~is_test) & lab

        def folds_for(groups, rows):
            return [(np.nonzero(rows & ~np.isin(groups, list(h)))[0], np.nonzero(rows & np.isin(groups, list(h)))[0])
                    for h in subj_folds]

        # ---------------- A: Alert model
        feats = {"base": X0, "base+context": context(X0, te, tid, 1.0)}
        grid = []
        for lr in A["grid"]["learning_rate"]:
            for fs in A["grid"]["features"]:
                p = dict(A, learning_rate=lr)
                best, curve = cv_curve(p, feats[fs], target, subj, folds_for(subj, fit_rows), seed,
                                       A["max_iter_cap"], run, f"alert lr={lr} {fs}")
                grid.append(dict(learning_rate=lr, features=fs, best_round=best, cv_log_loss=float(curve[best - 1]),
                                 reached_cap=best == A["max_iter_cap"], curve=[round(float(v), 5) for v in curve[::10]]))
        choice = min(grid, key=lambda g: g["cv_log_loss"])
        pA = dict(A, learning_rate=choice["learning_rate"])
        XA = feats[choice["features"]]
        run.log(event="alert_choice", **{k_: v for k_, v in choice.items() if k_ != "curve"})
        oof = oof_scores(pA, choice["best_round"], XA, target, fit_rows, subj, subj_folds, seed)
        gi = names.index("gyro_max")
        older = np.array([groups_of[t] == "older" for t in tid])
        inst_thr = float(np.quantile(X0[(~is_test) & (y == "ordinary") & older, gi], A["instability_quantile"]))
        inst = X0[:, gi] >= inst_thr
        non = ~is_test
        ser_oof = T.trial_series(oof[non], tid[non], te[non], inst[non])
        thrA, curveA = T.tune_thresholds(ser_oof, kinds, cfg["decision"], run, "waist_gbm_v2")
        final = gbm(pA, seed, choice["best_round"]).fit(XA[fit_rows], target[fit_rows])
        sA = final.predict_proba(XA)[:, 1]
        ser_te = T.trial_series(sA[is_test], tid[is_test], te[is_test], inst[is_test])
        dec = T.run_decisions(ser_te, thrA)
        rowA = T.summarize(dec, kinds, markers)
        mte = is_test & lab
        rowA["auroc_window"] = T.roc_pr(target[mte], sA[mte])["auroc"]
        rowA["specificity_window"] = float(np.mean(sA[mte & (y == "ordinary")] < thrA["alert"]))
        for grp in ("young", "older"):
            ks = {k_: v for k_, v in dec.items() if trials[k_]["group"] == grp}
            if any(kinds[k_] == "ordinary" for k_ in ks):
                rowA[f"false_prompts_per_hour_{grp}"] = T.fa_per_hour(ks, kinds)
        nf = rowA["n_trials"]["fall"]
        nn = rowA["n_trials"]["near_fall"]
        rowA["sensitivity_fall_ci95"] = wilson_ci(round(rowA["sensitivity_fall"] * nf), nf)
        rowA["sensitivity_near_fall_ci95"] = wilson_ci(round(rowA["sensitivity_near_fall"] * nn), nn)
        rowA["false_prompts_per_hour_ci95"] = poisson_ci(rowA["false_prompts"], rowA["monitored_hours_ordinary"])
        rowA["act_trials"] = {c: int(sum(dec[k_]["act"] for k_ in dec if kinds[k_] == c)) for c in ("ordinary", "near_fall", "fall")}
        oof_dec = T.run_decisions(ser_oof, thrA)
        rowA["non_test_out_of_fold"] = dict(false_prompts_per_hour=T.fa_per_hour(oof_dec, kinds),
                                            sensitivity_fall=float(np.mean([d["alerted"] for k_, d in oof_dec.items() if kinds[k_] == "fall"])))
        run.log(event="scored_test", model="waist_gbm_v2", fa_per_h=rowA["false_prompts_per_hour"], sens=rowA["sensitivity_fall"])

        # ---------------- B: pre-impact model
        pz = np.load(os.path.join(a.pre, "preimpact_windows.npz"))
        PX, pte, ptid = pz["X"], pz["te"], pz["trial"]
        pnames = list(pz["names"])
        hop = float(pz["hop_s"])
        psubj = np.array([trials[t]["subject"] for t in ptid])
        pk = np.array([kinds[t] for t in ptid])
        pm = np.array([markers[t] if markers[t] is not None else np.nan for t in ptid], float)
        lo, hi = B["positive_end_rel_marker_s"]
        rel = pte - pm
        ppos = (pk == "fall") & (rel >= lo) & (rel <= hi)
        plab = (pk == "ordinary") | ppos
        py = ppos.astype(int)
        p_test = np.isin(psubj, list(test_subj))
        p_fit = (~p_test) & plab
        run.log(event="preimpact_data", windows=int(len(pte)), positives_non_test=int((ppos & ~p_test).sum()),
                negatives_non_test=int(((pk == "ordinary") & ~p_test).sum()))
        bestB, curveB = cv_curve(B, PX, py, psubj, folds_for(psubj, p_fit), seed, B["max_iter_cap"], run, "preimpact")
        oofB = oof_scores(B, bestB, PX, py, p_fit, psubj, subj_folds, seed)
        nonB = ~p_test
        serB = trigger_series(oofB[nonB], ptid[nonB], pte[nonB])
        thrB, tcurveB = tune_trigger(serB, B["hold_steps"], kinds, markers, trials, hop, B, B["fa_target_per_hour"], run, "preimpact")
        oofB_res, _ = evaluate_triggers(serB, thrB, B["hold_steps"], kinds, markers, trials, hop, B)
        finalB = gbm(B, seed, bestB).fit(PX[p_fit], py[p_fit])
        sB = finalB.predict_proba(PX[p_test])[:, 1]
        serBt = trigger_series(sB, ptid[p_test], pte[p_test])
        resB, fallsB = evaluate_triggers(serBt, thrB, B["hold_steps"], kinds, markers, trials, hop, B)
        run.log(event="scored_test", model="waist_preimpact", fa_per_h=resB["false_triggers_per_hour"],
                pre_impact=resB["pre_impact_fraction"])

        # ---------------- C: waist-only tilt-rate rule (no fitting; threshold on non-test)
        C = cfg["tilt_rule"]
        hold_rule = 1  # the feature tilt_rate_hold already requires the rate for the last 0.1 s
        tr = PX[:, pnames.index("tilt_rate_hold")]
        serC = trigger_series(tr[nonB], ptid[nonB], pte[nonB])
        thrC, tcurveC = tune_trigger(serC, hold_rule, kinds, markers, trials, hop, B, C["fa_target_per_hour"], run, "tilt_rule")
        oofC_res, _ = evaluate_triggers(serC, thrC, hold_rule, kinds, markers, trials, hop, B)
        serCt = trigger_series(tr[p_test], ptid[p_test], pte[p_test])
        resC, fallsC = evaluate_triggers(serCt, thrC, hold_rule, kinds, markers, trials, hop, B)
        run.log(event="scored_test", model="waist_tilt_rule", fa_per_h=resC["false_triggers_per_hour"],
                pre_impact=resC["pre_impact_fraction"])

        results = dict(
            label="RECORDED", dataset="SisFall (waist device, 200 Hz)", version="v2",
            test_participants=sorted(test_subj), non_test_participants=non_subj,
            test_set_note=cfg["preregistration"]["test_set_history"],
            waist_gbm_v2=dict(id="waist_gbm_v2", name="Waist-only GBM v2", inputs=["waist IMU"], status="measured",
                              method=f"gradient-boosted trees, {choice['features']} features, learning rate "
                                     f"{choice['learning_rate']}, {choice['best_round']} rounds chosen by grouped CV; "
                                     "thresholds tuned out of fold on all non-test participants",
                              **rowA),
            waist_preimpact=dict(id="waist_preimpact", name="Waist-only pre-impact model", inputs=["waist IMU"],
                                 status="measured", threshold=thrB, best_round=bestB, hold_steps=B["hold_steps"],
                                 hop_s=hop, window_s=float(pz["window_s"]),
                                 method="gradient-boosted trees on 1 s windows every 0.1 s, positive in the 0.5 s before the "
                                        "impact marker; trigger after 2 consecutive steps above threshold",
                                 non_test_out_of_fold=oofB_res, **resB),
            waist_tilt_rule=dict(id="waist_tilt_rule", name="Waist-only fast-trigger rule (no camera gate)", inputs=["waist IMU"],
                                 status="measured", threshold_dps=thrC, hold_s=C["hold_s"], note=C["note"],
                                 method="trunk tilt rate (angular speed about horizontal axes) above the threshold for 0.1 s",
                                 non_test_out_of_fold=oofC_res, **resC),
            definitions=dict(impact_marker="largest |a| deviation from 1 g in the trial (automatic proxy, not a human mark)",
                             pre_impact=f"first trigger between {B['count_as_pre_impact_rel_marker_s'][0]} s and 0 s "
                                        "relative to the impact marker; lead = marker - trigger time",
                             early_trigger="a trigger more than 1 s before the marker (counted, not credited)",
                             false_triggers="rising edges of the trigger during everyday-activity trials of test participants",
                             fa_target_is_placeholder=True),
            instability_gyro_dps_v2=inst_thr,
        )
        dump(results, os.path.join(a.out, "results_v2.json"))
        dump(dict(alert=dict(models={"waist_gbm_v2": thrA}, curve=curveA, instability_gyro_dps=inst_thr),
                  preimpact=dict(threshold=thrB, curve=tcurveB), tilt_rule=dict(threshold_dps=thrC, curve=tcurveC)),
             os.path.join(a.out, "thresholds_v2.json"))
        dump(dict(alert_grid=grid, alert_choice={k_: v for k_, v in choice.items() if k_ != "curve"},
                  preimpact=dict(best_round=bestB, reached_cap=bestB == B["max_iter_cap"],
                                 curve=[round(float(v), 5) for v in curveB[::10]]),
                  folds=[sorted(f) for f in subj_folds]), os.path.join(a.out, "cv_v2.json"))
        dump(dict(preimpact=fallsB, tilt_rule=fallsC), os.path.join(a.out, "falls_v2.json"))
        run.log(event="written", files=["results_v2.json", "thresholds_v2.json", "cv_v2.json", "falls_v2.json"])


if __name__ == "__main__":
    main()
