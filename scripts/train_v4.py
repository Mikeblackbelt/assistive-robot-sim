"""v4: context features for SisFall direction and pre-impact; richer, uncapped UP-Fall rows and a UP-Fall
pre-impact trigger.

Pre-registered in config/train_v4.json. Parts (see that file):
  D4  SisFall direction, grid {base+signed (v3 choice), base+signed+context} x learning rate
  E4  SisFall pre-impact model, grid {v2+signed (v3 choice), v2+signed+context}
  F4  UMAFall direction within the dataset, fixed model, the D4 feature set
  U1  UP-Fall Alert rows with orientation-free + pre-impact extras + signed waist features, round cap 2000
  U2  UP-Fall pre-impact rows (waist, waist + camera), leave-one-participant-out

    python scripts/train_v4.py --part sisfall --data <proc> --v3 <proc-v3> --out <dir> --config config/train_v4.json [--smoke]
    python scripts/train_v4.py --part upfall --upfall <data/upfall> --out <dir> --config config/train_v4.json [--smoke]

A smoke run checks the pipeline with small caps and never scores held-out participants (SisFall test,
UMAFall, or the outer UP-Fall participant). Outputs: results_v4.json or results_v4_upfall.json,
metrics.jsonl, manifest.json.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

import numpy as np
from sklearn.metrics import roc_auc_score

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..", "src"))
sys.path.insert(0, HERE)
import train as T  # noqa: E402
import train_upfall as U  # noqa: E402
import train_v2 as V  # noqa: E402
import train_v3 as W  # noqa: E402
from arsim import labels as L  # noqa: E402
from arsim.manifest import Run, dump  # noqa: E402
from arsim.motion import imu_window_features  # noqa: E402
from prep_preimpact import extra_features  # noqa: E402
from prep_v3 import signed_features  # noqa: E402

DIRS = W.DIRS


def lag_index(te, tid, step, tol=0.02):
    """Index of the window in the same trial that ended `step` s earlier (within tol), or -1.

    (train_v2.context pairs neighbouring windows only, which works for its 1 s hop but finds no partner
    at the 0.1 s hop of these windows; this looks back by time instead.)"""
    prev = np.full(len(te), -1)
    for k in np.unique(tid):
        m = np.nonzero(tid == k)[0]
        m = m[np.argsort(te[m])]
        t = te[m]
        j = np.clip(np.searchsorted(t, t - step - tol), 0, len(t) - 1)
        ok = np.abs(t[j] - (t - step)) <= tol
        prev[m[ok]] = m[j[ok]]
    return prev


def feature_matrix(X, names, te, tid, which, step):
    """Columns of one feature set; '+context' appends the change since the window ending `step` s earlier
    (NaN when the trial has no such window, which the gradient-boosted trees handle natively)."""
    base = which.replace("+context", "")
    M = np.asarray(X[:, W.columns(names, base)], np.float32)
    if which.endswith("+context"):
        prev = lag_index(te, tid, step)
        D = np.full(M.shape, np.nan, np.float32)
        ok = prev >= 0
        D[ok] = M[ok] - M[prev[ok]]
        M = np.hstack([M, D])
    return M


def waist_v4(acc, gyro, fs):
    f = imu_window_features(acc, gyro, fs)
    f.update(extra_features(acc, gyro, fs))
    f.update(signed_features(acc, gyro, fs))
    return f


def pool_triggers(per, lead_thresholds):
    """Pool per-participant trigger outcomes (each scored with its own outer-fold threshold)."""
    falls = [f for p in per for f in p["falls"]]
    ep = sum(p["false_triggers"] for p in per)
    hours = sum(p["hours"] for p in per)
    n = len(falls)
    npre = sum(f["pre_impact"] for f in falls)
    leads = [f["lead_s"] for f in falls if f["lead_s"] is not None]
    return dict(n_falls=n, pre_impact=int(npre), pre_impact_fraction=npre / n if n else None,
                pre_impact_ci95=V.wilson_ci(npre, n), any_trigger_fraction=(sum(f["any"] for f in falls) / n) if n else None,
                early_trigger_fraction=(sum(f["early"] for f in falls) / n) if n else None,
                false_triggers=int(ep), everyday_window_hours=round(hours, 3),
                false_triggers_per_hour=ep / hours if hours else None, false_triggers_per_hour_ci95=V.poisson_ci(ep, hours),
                lead_s=dict(n=len(leads), median=float(np.median(leads)) if leads else None,
                            q25=float(np.percentile(leads, 25)) if leads else None,
                            q75=float(np.percentile(leads, 75)) if leads else None),
                lead_at_least={str(x): (sum(1 for v in leads if v >= x) / n if n else None) for x in lead_thresholds})


# ------------------------------------------------------------------ SisFall: D4, E4, F4
def sisfall(a, cfg, run):
    Dc, B = cfg["direction"], cfg["preimpact"]
    seed, step = cfg["seed"], Dc["context_step_s"]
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
    run.log(event="split", test=sorted(test_subj), non_test=len(non_subj), windows=int(len(te)))
    reps = Dc["bootstrap_resamples"] if not a.smoke else 50
    cache = {}

    def F(which):
        key = which.replace("v2", "base")
        if key not in cache:
            cache[key] = feature_matrix(X, names, te, tid, key, step)
        return cache[key]

    res = dict(label="RECORDED" if not a.smoke else "SMOKE (not reported)", version="v4",
               dataset="SisFall (waist device, 200 Hz)", test_participants=sorted(test_subj),
               test_set_note=cfg["preregistration"]["test_set_history"])

    # ---------------- D4: direction
    labels = {t["trial"]: T.SISFALL_DIRECTION[t["code"]] for t in trials
              if t["kind"] == "fall" and t["code"] in T.SISFALL_DIRECTION and t["marker_s"] is not None}
    idx, y, ktr, offs = W.offset_samples(te, tid, labels, markers, Dc["offsets_s"], Dc["offset_match_tolerance_s"])
    g = np.array([trials[t]["subject"] for t in ktr])
    is_test = np.isin(g, list(test_subj))
    cap = Dc["max_iter_cap"] if not a.smoke else 40
    grid = []
    for feats in Dc["grid"]["features"]:
        Xd = F(feats)[idx]
        for lr in Dc["grid"]["learning_rate"]:
            best, loss = W.grouped_cv_multi(dict(Dc, learning_rate=lr), Xd[~is_test], y[~is_test], g[~is_test], subj_folds, seed, cap)
            grid.append(dict(features=feats, learning_rate=lr, best_round=best, cv_log_loss=loss, reached_cap=best == cap))
            run.log(event="direction_cv", features=feats, lr=lr, best_round=best, cv_log_loss=round(loss, 5))
    choice = min(grid, key=lambda r: r["cv_log_loss"])
    majority = int(np.bincount(y[~is_test], minlength=3).argmax())
    models, rows = {}, {}
    if not a.smoke:
        for feats in Dc["grid"]["features"]:
            r = min((x for x in grid if x["features"] == feats), key=lambda x: x["cv_log_loss"])
            Xd = F(feats)[idx]
            c = W.clf_multi(dict(Dc, learning_rate=r["learning_rate"]), seed, r["best_round"]).fit(Xd[~is_test], y[~is_test])
            models[feats] = c
            pred = c.predict(Xd[is_test])
            per = {}
            for o in Dc["offsets_s"]:
                m = offs[is_test] == o
                per[f"{o:+.1f}s"] = W.direction_metrics(y[is_test][m], pred[m], g[is_test][m], majority, reps, seed)
            rows[feats] = dict(features=feats, learning_rate=r["learning_rate"], best_round=r["best_round"],
                               chosen=(feats == choice["features"] and r["learning_rate"] == choice["learning_rate"]), by_offset=per)
            run.log(event="direction_test", features=feats, acc={kk: v.get("accuracy") for kk, v in per.items()})
    res["direction"] = dict(grid=grid, choice=choice, majority_class_training=DIRS[majority],
                            n_falls_test=int(len(set(ktr[is_test].tolist()))), n_falls_train=int(len(set(ktr[~is_test].tolist()))),
                            rows=rows, offsets_s=Dc["offsets_s"],
                            note="one model for all offsets; offset = window end minus the impact marker; "
                                 "context = change since the window ending 1 s earlier in the same trial")

    # ---------------- E4: pre-impact model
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
        best, curve = V.cv_curve(B, F(feats), py, subj, folds, seed, capB, run, f"preimpact_{feats}")
        gridE.append(dict(features=feats, best_round=best, cv_log_loss=float(curve[best - 1]), reached_cap=best == capB))
    chE = min(gridE, key=lambda r: r["cv_log_loss"])
    XE = F(chE["features"])
    oof = V.oof_scores(B, chE["best_round"], XE, py, p_fit, subj, subj_folds, seed)
    ser = V.trigger_series(oof[~p_test], tid[~p_test], te[~p_test])
    trials_by = {t["trial"]: t for t in trials}
    thr, tcurve = V.tune_trigger(ser, B["hold_steps"], kinds, markers, trials_by, hop, B, B["fa_target_per_hour"], run, "preimpact_v4")
    oof_res, _ = V.evaluate_triggers(ser, thr, B["hold_steps"], kinds, markers, trials_by, hop, B)
    res["preimpact"] = dict(grid=gridE, choice=chE, threshold=thr, non_test_out_of_fold=oof_res)
    if not a.smoke:
        final = V.gbm(B, seed, chE["best_round"]).fit(XE[p_fit], py[p_fit])
        s = final.predict_proba(XE[p_test])[:, 1]
        resE, fallsE = V.evaluate_triggers(V.trigger_series(s, tid[p_test], te[p_test]), thr, B["hold_steps"],
                                           kinds, markers, trials_by, hop, B)
        res["preimpact"]["test"] = resE
        run.log(event="scored_test", model="preimpact_v4", fa_per_h=resE["false_triggers_per_hour"], pre_impact=resE["pre_impact_fraction"])
        cD, XD = models[choice["features"]], F(choice["features"])
        at = []
        for f in fallsE:
            k_ = f["trial"]
            if not f["pre_impact"] or k_ not in labels:
                continue
            m = np.nonzero(tid == k_)[0]
            j = m[np.argmin(np.abs(te[m] - (markers[k_] - f["lead_s"])))]
            at.append((DIRS.index(labels[k_]), int(cD.predict(XD[j:j + 1])[0]), trials[k_]["subject"]))
        if at:
            yy, pp, gg = (np.array(v) for v in zip(*at))
            res["direction"]["at_trigger"] = dict(W.direction_metrics(yy, pp, gg, majority, reps, seed),
                                                  note="window ending when the v4 pre-impact trigger fired, test falls caught before the marker")

    # ---------------- F4: UMAFall direction within the dataset (fixed model, D4 feature set)
    up = os.path.join(a.v3, "umafall_v3.npz")
    if os.path.exists(up):
        uz = np.load(up)
        um = json.load(open(os.path.join(a.v3, "umafall_v3_trials.json")))
        ute, utid = uz["te"].astype(float), uz["trial"]
        uidx, uy, ut, uo = W.offset_samples(ute, utid, {t["trial"]: t["direction"] for t in um},
                                            {t["trial"]: t["marker_s"] for t in um}, Dc["offsets_s"], Dc["offset_match_tolerance_s"])
        ug = np.array([um[t]["subject"] for t in ut])
        if a.smoke:
            res["umafall_direction"] = dict(smoke=True, n_samples=int(len(uy)))
        else:
            UX = feature_matrix(uz["X"], list(uz["names"]), ute, utid, choice["features"], step)[uidx]
            fx = Dc["external_fixed_model"]
            res["umafall_direction"] = dict(
                features=choice["features"], model=fx, n_falls=len(set(ut.tolist())), n_participants=int(len(np.unique(ug))),
                by_offset=W.lopo_direction(dict(Dc, **fx), UX, uy, ug, uo, fx["max_iter"], reps, seed, Dc["offsets_s"]),
                note="leave-one-participant-out within UMAFall (its own sensor axes); not a transfer from SisFall")
            run.log(event="umafall_direction", acc={kk: v.get("accuracy") for kk, v in res["umafall_direction"]["by_offset"].items()})
    dump(res, os.path.join(a.out, "results_v4.json"), indent=1)


# ------------------------------------------------------------------ UP-Fall: U1, U2
def alert_rows(D, rows, Xs, gcfg, dec, kin, cap, seed, outer, everyone, activity, duration, subj, smoke, run, results, path):
    for row, parts in rows.items():
        X = np.hstack([Xs[p] for p in parts])
        scores = np.full(len(X), np.nan)
        per = []
        for s in outer:
            held = subj == s
            tr = ~held
            best, oof = U.inner(gcfg, X[tr], D["y"][tr], subj[tr], set(everyone) - {s}, kin, cap, seed)
            ser = U.series_by_trial(D["te"][tr], oof, D["tid"][tr])
            thr, how = U.tune_threshold(ser, dec["sustain_windows"], activity, D["events"], duration, dec["fa_target_alert_per_hour"])
            if smoke:   # the held-out participant is never scored in a smoke run
                run.log(event="alert_outer_smoke", row=row, participant=int(s), rounds=best, search=how)
                continue
            lab = tr & (D["y"] >= 0)
            clf = U.gbm(gcfg, seed, best).fit(X[lab], D["y"][lab])
            scores[held] = clf.predict_proba(X[held])[:, 1]
            d = U.decide(U.series_by_trial(D["te"][held], scores[held], D["tid"][held]), thr, dec["sustain_windows"],
                         activity, D["events"], duration)
            per.append(dict(participant=int(s), rounds=best, reached_cap=best == cap, threshold=thr, threshold_search=how,
                            false_prompts=d["false_prompts"], hours=d["hours"], detected=dict(d["detected"]),
                            early=dict(d["early"]), cue=dict(d["cue"])))
            run.log(event="alert_outer", row=row, participant=int(s), rounds=best, falls=len(d["detected"]),
                    detected=int(sum(d["detected"].values())), false_prompts=d["false_prompts"])
        if smoke:
            results["alert_rows"][row] = dict(inputs=parts, smoke="pipeline ran; held-out outcomes not computed")
        else:
            pooled = dict(false_prompts=sum(p["false_prompts"] for p in per), hours=sum(p["hours"] for p in per),
                          detected={k: v for p in per for k, v in p["detected"].items()},
                          early={k: v for p in per for k, v in p["early"].items()},
                          cue={k: v for p in per for k, v in p["cue"].items()})
            summ = U.summarize(pooled, activity, None, D["events"])
            m = np.isfinite(scores) & (D["y"] >= 0)
            summ["auroc_window"] = float(roc_auc_score(D["y"][m], scores[m]))
            summ["inputs"] = parts
            summ["outer_folds_at_round_cap"] = int(sum(p["reached_cap"] for p in per))
            summ["per_participant"] = [{k: v for k, v in p.items() if k not in ("detected", "early", "cue")} for p in per]
            results["alert_rows"][row] = summ
            run.log(event="alert_row_done", row=row, sensitivity=summ["sensitivity_fall"],
                    fa_per_h=summ["false_prompts_per_hour"], auroc=summ["auroc_window"])
        dump(results, path, indent=1)   # checkpoint after every row


def preimpact_rows(cfg, frames, trials, activity, smoke, run, results, path):
    P, Q = cfg["preimpact"], cfg["upfall_preimpact"]
    seed = cfg["seed_upfall"]
    D = U.build_windows(frames, trials, dict(window_s=Q["window_s"], hop_s=Q["hop_s"], min_frames=Q["min_frames"]), waist_fn=waist_v4)
    ev = D["events"]
    tid, te = D["tid"], D["te"]
    subj_of = {t["trial"]: t["subject"] for t in trials}
    subj = np.array([subj_of[k] for k in tid])
    isfall = np.array([activity[k] in U.FALLS for k in tid])
    keep = ~isfall | np.array([k in ev for k in tid])
    kinds = {int(k): ("fall" if activity[k] in U.FALLS else "ordinary") for k in np.unique(tid)}
    markers = {k: ev[k]["impact_s"] for k in ev}
    tinfo = {int(k): dict(group="young", code=f"UP{activity[k]}") for k in np.unique(tid)}
    pm = np.array([markers.get(k, np.nan) for k in tid], float)
    lo, hi = Q["positive_end_rel_marker_s"]
    pos = isfall & keep & (te - pm >= lo) & (te - pm <= hi)
    lab = keep & (~isfall | pos)
    y = pos.astype(int)
    hop = Q["hop_s"]
    Pc = dict(P, count_as_pre_impact_rel_marker_s=Q["count_as_pre_impact_rel_marker_s"])
    cap = P["max_iter_cap"] if not smoke else 30
    kin = Q["inner_folds"] if not smoke else 2
    everyone = sorted(set(subj.tolist()))
    outer = everyone[:3] if smoke else everyone
    run.log(event="preimpact_windows", n=int(len(y)), positive=int(y.sum()), everyday=int(np.sum(~isfall)),
            falls=len(ev), dropped_fall_trials_without_events=int(len({k for k in tid if activity[k] in U.FALLS} - set(ev))))
    Xs = {"waist": D["W"], "camera": D["C"]}
    for row, parts in Q["rows"].items():
        X = np.hstack([Xs[p] for p in parts]).astype(np.float32)
        per = []
        scores = np.full(len(X), np.nan)
        for s in outer:
            train, held = keep & (subj != s), keep & (subj == s)
            fit_rows = train & lab
            order = np.random.default_rng(seed).permutation(sorted(set(everyone) - {s}))
            folds = [set(order[i::kin]) for i in range(kin)]
            fidx = [(np.nonzero(fit_rows & ~np.isin(subj, list(f)))[0], np.nonzero(fit_rows & np.isin(subj, list(f)))[0]) for f in folds]
            best, _ = V.cv_curve(P, X, y, subj, fidx, seed, cap, run, f"upfall_pre_{row}_{s}")
            oof = V.oof_scores(P, best, X, y, fit_rows, subj, folds, seed)
            ser = V.trigger_series(oof[train], tid[train], te[train])
            thr, _ = V.tune_trigger(ser, Q["hold_steps"], kinds, markers, tinfo, hop, Pc, Q["fa_target_per_hour"], run, f"upfall_pre_{row}_{s}")
            if smoke:
                run.log(event="pre_outer_smoke", row=row, participant=int(s), rounds=best)
                continue
            clf = V.gbm(P, seed, best).fit(X[fit_rows], y[fit_rows])
            scores[held] = clf.predict_proba(X[held])[:, 1]
            r, falls = V.evaluate_triggers(V.trigger_series(scores[held], tid[held], te[held]), thr, Q["hold_steps"],
                                           kinds, markers, tinfo, hop, Pc)
            hours = float(np.sum(held & ~isfall)) * hop / 3600.0
            for f in falls:
                f["activity"] = int(activity[f["trial"]])
            per.append(dict(participant=int(s), rounds=best, reached_cap=best == cap, threshold=thr,
                            false_triggers=int(r["false_triggers"]), hours=hours, falls=falls))
            run.log(event="pre_outer", row=row, participant=int(s), rounds=best, falls=len(falls),
                    pre_impact=int(sum(f["pre_impact"] for f in falls)), false_triggers=int(r["false_triggers"]))
        if smoke:
            results["preimpact_rows"][row] = dict(inputs=parts, smoke="pipeline ran; held-out outcomes not computed")
        else:
            summ = pool_triggers(per, P["lead_thresholds_s"])
            allf = [f for p in per for f in p["falls"]]
            summ["by_fall_type"] = {U.FALLS[a_]: dict(n=sum(f["activity"] == a_ for f in allf),
                                                      pre_impact=int(sum(f["pre_impact"] for f in allf if f["activity"] == a_)))
                                    for a_ in U.FALLS}
            m = np.isfinite(scores) & lab
            summ["auroc_window"] = float(roc_auc_score(y[m], scores[m]))
            summ["inputs"] = parts
            summ["outer_folds_at_round_cap"] = int(sum(p["reached_cap"] for p in per))
            summ["per_participant"] = [{k: v for k, v in p.items() if k != "falls"} for p in per]
            results["preimpact_rows"][row] = summ
            run.log(event="pre_row_done", row=row, pre_impact=summ["pre_impact_fraction"], fa_per_h=summ["false_triggers_per_hour"])
        dump(results, path, indent=1)


def upfall(a, cfg, run):
    ucfg = json.load(open(os.path.join(os.path.dirname(os.path.abspath(a.config)), "train_upfall.json")))
    frames = dict(np.load(os.path.join(a.upfall, "upfall_frames.npz")))
    trials = json.load(open(os.path.join(a.upfall, "upfall_trials.json")))["trials"]
    activity = {t["trial"]: t["activity"] for t in trials}
    duration = {t["trial"]: t["duration_s"] for t in trials}
    path = os.path.join(a.out, "results_v4_upfall.json")
    results = dict(label="SMOKE (not reported)" if a.smoke else "RECORDED", version="v4", dataset="UP-Fall",
                   note="leave-one-participant-out; every choice inside the inner folds", alert_rows={}, preimpact_rows={},
                   fa_target_per_hour=ucfg["decision"]["fa_target_alert_per_hour"], fa_target_is_placeholder=True)
    # U1
    D = U.build_windows(frames, trials, ucfg["windows"], waist_fn=waist_v4)
    subj = np.array([{t["trial"]: t["subject"] for t in trials}[k] for k in D["tid"]])
    everyone = sorted(set(subj.tolist()))
    outer = everyone[:3] if a.smoke else everyone
    gcfg = dict(ucfg["gbm"], round_cap=cfg["upfall_alert"]["round_cap"])
    cap = gcfg["round_cap"] if not a.smoke else 40
    kin = ucfg["evaluation"]["inner_folds"] if not a.smoke else 2
    results["feature_names_waist"] = D["names_w"]
    run.log(event="alert_windows", n=int(len(D["y"])), waist_features=len(D["names_w"]))
    alert_rows(D, cfg["upfall_alert"]["rows"], {"waist": D["W"], "camera": D["C"]}, gcfg, ucfg["decision"], kin, cap,
               cfg["seed_upfall"], outer, everyone, activity, duration, subj, a.smoke, run, results, path)
    del D
    # U2
    preimpact_rows(cfg, frames, trials, activity, a.smoke, run, results, path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--part", default="sisfall", choices=["sisfall", "upfall"])
    ap.add_argument("--data")
    ap.add_argument("--v3")
    ap.add_argument("--upfall")
    ap.add_argument("--out", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--smoke", action="store_true")
    a = ap.parse_args()
    cfg = json.load(open(a.config))
    os.makedirs(a.out, exist_ok=True)
    ds = os.path.join(a.data, "DATASET_VERSION.json") if a.data else os.path.join(a.upfall, "upfall_trials.json")
    with Run(a.out, cfg, dataset_file=ds) as run:
        (sisfall if a.part == "sisfall" else upfall)(a, cfg, run)


if __name__ == "__main__":
    main()
