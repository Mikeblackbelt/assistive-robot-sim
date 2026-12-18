"""UP-Fall: waist, camera and waist + camera rows (cluster job, jobs/train_upfall.sbatch).

Pre-registered in config/train_upfall.json (issue #3). Input: upfall_frames.npz and upfall_trials.json
from scripts/fetch_upfall.py. Leave-one-participant-out: every participant is scored once by a model
and an Alert threshold chosen on the other 16 (participant-grouped inner folds).

Outputs: results_upfall.json, metrics.jsonl, manifest.json.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import log_loss, roc_auc_score

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..", "src"))
sys.path.insert(0, HERE)
from arsim.manifest import Run, dump  # noqa: E402
from arsim.motion import imu_window_features  # noqa: E402
from train_v2 import poisson_ci, wilson_ci  # noqa: E402

FALLS = {1: "forward, hands", 2: "forward, knees", 3: "backward", 4: "sideward", 5: "sitting into empty chair"}
EVERYDAY = {6: "walking", 7: "standing", 8: "sitting", 9: "picking up an object", 10: "jumping", 11: "lying down"}


# ------------------------------------------------------------------ windows
def camera_features(cam):
    out = {}
    for j in range(cam.shape[1]):
        v = cam[:, j].astype(float)
        out.update({f"cam{j + 1}_mean": float(np.nanmean(v)), f"cam{j + 1}_max": float(np.nanmax(v)),
                    f"cam{j + 1}_min": float(np.nanmin(v)), f"cam{j + 1}_std": float(np.nanstd(v)),
                    f"cam{j + 1}_last": float(v[-1]), f"cam{j + 1}_delta": float(v[-1] - v[0])})
    return out


def trial_events(t, tag, acc, activity):
    """Annotated onset, last 'falling' frame and impact marker of a fall trial (None if not a fall)."""
    if activity not in FALLS:
        return None
    idx = np.nonzero(tag == activity)[0]
    if not len(idx):
        return None
    onset, end = float(t[idx[0]]), float(t[idx[-1]])
    m = (t >= onset) & (t <= end + 1.0)
    svm = np.linalg.norm(acc, axis=1)
    k = np.nonzero(m)[0]
    imp = float(t[k[np.nanargmax(svm[k])]])
    return dict(onset_s=onset, falling_end_s=end, impact_s=imp)


def build_windows(frames, trials, wcfg, subjects=None, waist_fn=None):
    """waist_fn(acc, gyro, fs) -> dict of waist features; default: imu_window_features (the pre-registered rows)."""
    waist_fn = waist_fn or imu_window_features
    W, C, y, te, tid, names_w, names_c = [], [], [], [], [], None, None
    events = {}
    for tr in trials:
        if subjects is not None and tr["subject"] not in subjects:
            continue
        m = frames["trial"] == tr["trial"]
        t, acc, gyro, cam, tag = (frames[f][m] for f in ("t", "acc", "gyro", "cam", "tag"))
        if len(t) < wcfg["min_frames"]:
            continue
        fs = 1.0 / float(np.median(np.diff(t)))
        ev = trial_events(t, tag, acc, tr["activity"])
        if ev:
            events[tr["trial"]] = ev
        s = t[0]
        while s + wcfg["window_s"] <= t[-1] + 1e-9:
            k = np.nonzero((t >= s) & (t < s + wcfg["window_s"]))[0]
            s_next = s + wcfg["hop_s"]
            if len(k) >= wcfg["min_frames"] and np.isfinite(acc[k]).all() and np.isfinite(gyro[k]).all():
                fw = waist_fn(acc[k], gyro[k], fs)
                fc = camera_features(cam[k])
                names_w, names_c = names_w or list(fw), names_c or list(fc)
                W.append([fw[n] for n in names_w])
                C.append([fc[n] for n in names_c])
                if tr["activity"] in FALLS:
                    lab = 1 if np.mean(tag[k] == tr["activity"]) > 0.5 else -1
                else:
                    lab = 0
                y.append(lab)
                te.append(s + wcfg["window_s"])
                tid.append(tr["trial"])
            s = s_next
    return dict(W=np.array(W, float), C=np.array(C, float), y=np.array(y, int), te=np.array(te), tid=np.array(tid),
                names_w=names_w, names_c=names_c, events=events)


# ------------------------------------------------------------------ models and decisions
def gbm(p, seed, n_iter):
    return HistGradientBoostingClassifier(
        max_iter=int(n_iter), learning_rate=p["learning_rate"], max_leaf_nodes=p["max_leaf_nodes"],
        min_samples_leaf=p["min_samples_leaf"], l2_regularization=p["l2_regularization"],
        class_weight="balanced", early_stopping=False, random_state=seed)


def alert_onsets(te, s, thr, sustain):
    """Times at which an Alert episode starts: `sustain` consecutive windows at or above thr."""
    above = s >= thr
    run = np.convolve(above.astype(int), np.ones(sustain, int), mode="full")[: len(above)] >= sustain
    starts = run & ~np.concatenate([[False], run[:-1]])
    return te[starts]


def series_by_trial(te, s, tid):
    out = {}
    for k in np.unique(tid):
        m = np.nonzero(tid == k)[0]
        o = m[np.argsort(te[m])]
        out[int(k)] = (te[o], s[o])
    return out


def decide(series, thr, sustain, activity, events, duration):
    fp, hours, det, early, cues = 0, 0.0, {}, {}, {}
    for k, (te, s) in series.items():
        on = alert_onsets(te, s, thr, sustain)
        if activity[k] in FALLS:
            ev = events.get(k)
            if ev is None:
                continue
            after = on[on >= ev["onset_s"]]
            det[k] = bool(len(after))
            early[k] = int(np.sum(on < ev["onset_s"]))
            cues[k] = float(after[0]) if len(after) else None
        else:
            fp += len(on)
            hours += duration[k] / 3600.0
    return dict(false_prompts=fp, hours=hours, detected=det, early=early, cue=cues)


def tune_threshold(series, sustain, activity, events, duration, target):
    everyday = np.concatenate([s for k, (_, s) in series.items() if activity[k] not in FALLS])
    grid = np.unique(np.quantile(everyday, np.concatenate([np.linspace(0.5, 0.99, 100), np.linspace(0.99, 1.0, 101)])))

    def fa(th):
        d = decide(series, th, sustain, activity, events, duration)
        return d["false_prompts"] / d["hours"]

    ok = [g for g in grid if fa(g) <= target]
    if not ok:
        return float(np.nextafter(everyday.max(), np.inf)), "no grid threshold met the target"
    hi = min(ok)
    lower = grid[grid < hi]
    lo = lower.max() if len(lower) else -np.inf
    cands = np.unique(everyday[(everyday > lo) & (everyday <= hi)])
    for c in cands:  # ascending: the lowest threshold in the bracket that meets the target
        if fa(c) <= target:
            return float(c), "refined"
    return float(hi), "grid"


def inner(p, X, y, groups, subjects, k, cap, seed):
    """Rounds by grouped CV log loss, then out-of-fold scores of every row at those rounds."""
    order = np.random.default_rng(seed).permutation(sorted(subjects))
    folds = [set(order[i::k]) for i in range(k)]
    lab = y >= 0
    tot, n = np.zeros(cap), 0
    for f in folds:
        va = np.isin(groups, list(f))
        clf = gbm(p, seed, cap).fit(X[lab & ~va], y[lab & ~va])
        for i, pr in enumerate(clf.staged_predict_proba(X[lab & va])):
            tot[i] += log_loss(y[lab & va], pr[:, 1], labels=[0, 1]) * int(np.sum(lab & va))
        n += int(np.sum(lab & va))
    best = int(np.argmin(tot / n) + 1)
    oof = np.full(len(X), np.nan)
    for f in folds:
        va = np.isin(groups, list(f))
        oof[va] = gbm(p, seed, best).fit(X[lab & ~va], y[lab & ~va]).predict_proba(X[va])[:, 1]
    return best, oof


def summarize(d, activity, subject_of, events):
    falls = sorted(d["detected"])
    hit = sum(d["detected"][k] for k in falls)
    out = dict(n_falls=len(falls), falls_detected=int(hit), sensitivity_fall=hit / len(falls) if falls else None,
               sensitivity_fall_ci95=wilson_ci(hit, len(falls)),
               false_prompts=int(d["false_prompts"]), everyday_hours=round(d["hours"], 3),
               false_prompts_per_hour=d["false_prompts"] / d["hours"] if d["hours"] else None,
               false_prompts_per_hour_ci95=poisson_ci(d["false_prompts"], d["hours"]),
               fall_trials_with_alert_before_onset=int(sum(d["early"][k] > 0 for k in falls)))
    out["by_fall_type"] = {FALLS[a]: dict(n=sum(activity[k] == a for k in falls),
                                          detected=int(sum(d["detected"][k] for k in falls if activity[k] == a)))
                           for a in FALLS}
    rel_on = [d["cue"][k] - events[k]["onset_s"] for k in falls if d["cue"][k] is not None]
    rel_imp = [d["cue"][k] - events[k]["impact_s"] for k in falls if d["cue"][k] is not None]

    def q(v):
        return dict(n=len(v), median=float(np.median(v)) if v else None,
                    q25=float(np.percentile(v, 25)) if v else None, q75=float(np.percentile(v, 75)) if v else None)

    out["cue_minus_onset_s"] = q(rel_on)
    out["cue_minus_impact_marker_s"] = dict(**q(rel_imp), before=int(sum(r < 0 for r in rel_imp)),
                                            at_or_after=int(sum(r >= 0 for r in rel_imp)))
    out["share_of_all_falls_cued_before_impact_marker"] = (sum(r < 0 for r in rel_imp) / len(falls)) if falls else None
    out["share_of_all_falls_cued_before_impact_marker_ci95"] = wilson_ci(sum(r < 0 for r in rel_imp), len(falls))
    return out


def onset_to_impact(events, activity):
    def stats(v):
        v = np.array(v)
        return dict(n=int(len(v)), median=float(np.median(v)), q25=float(np.percentile(v, 25)),
                    q75=float(np.percentile(v, 75)), p10=float(np.percentile(v, 10)), p90=float(np.percentile(v, 90)),
                    min=float(v.min()), max=float(v.max()))
    all_ = [e["impact_s"] - e["onset_s"] for e in events.values()]
    out = dict(all=stats(all_), by_fall_type={})
    for a, name in FALLS.items():
        v = [e["impact_s"] - e["onset_s"] for k, e in events.items() if activity[k] == a]
        if v:
            out["by_fall_type"][name] = stats(v)
    dur = [e["falling_end_s"] - e["onset_s"] for e in events.values()]
    out["falling_tag_duration_s"] = stats(dur)
    return out


# ------------------------------------------------------------------ main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True, help="folder with upfall_frames.npz and upfall_trials.json")
    ap.add_argument("--out", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--smoke", action="store_true")
    a = ap.parse_args()
    cfg = json.load(open(a.config))
    g, ev_cfg, dec = cfg["gbm"], cfg["evaluation"], cfg["decision"]
    cap, kin = g["round_cap"], ev_cfg["inner_folds"]
    if a.smoke:
        cap, kin = 40, 2
    seed = cfg["seed"]
    with Run(a.out, cfg, dataset_file=os.path.join(a.data, "upfall_trials.json")) as run:
        frames = dict(np.load(os.path.join(a.data, "upfall_frames.npz")))
        meta = json.load(open(os.path.join(a.data, "upfall_trials.json")))
        trials = meta["trials"]
        activity = {t["trial"]: t["activity"] for t in trials}
        subject_of = {t["trial"]: t["subject"] for t in trials}
        duration = {t["trial"]: t["duration_s"] for t in trials}
        D = build_windows(frames, trials, cfg["windows"])
        subj = np.array([subject_of[k] for k in D["tid"]])
        run.log(event="windows", n=int(len(D["y"])), positive=int(np.sum(D["y"] == 1)),
                negative=int(np.sum(D["y"] == 0)), ignored=int(np.sum(D["y"] == -1)), falls_with_events=len(D["events"]))
        everyone = sorted(set(subj.tolist()))
        outer = everyone[:3] if a.smoke else everyone
        Xs = {"waist": D["W"], "camera": D["C"]}
        results = dict(label="SMOKE (not reported)" if a.smoke else "RECORDED", dataset="UP-Fall",
                       n_participants=len(everyone), outer_participants=outer,
                       n_windows=int(len(D["y"])), feature_names=dict(waist=D["names_w"], camera=D["names_c"]),
                       rows={}, onset_to_impact=onset_to_impact(D["events"], activity),
                       fa_target_alert_per_hour=dec["fa_target_alert_per_hour"], fa_target_is_placeholder=True)
        for row, parts in cfg["rows"].items():
            X = np.hstack([Xs[p] for p in parts])
            scores = np.full(len(X), np.nan)
            per = []
            for s in outer:
                held = subj == s
                train_subj = set(everyone) - {s}
                tr = ~held
                best, oof = inner(g, X[tr], D["y"][tr], subj[tr], train_subj, kin, cap, seed)
                ser = series_by_trial(D["te"][tr], oof, D["tid"][tr])
                thr, how = tune_threshold(ser, dec["sustain_windows"], activity, D["events"], duration, dec["fa_target_alert_per_hour"])
                lab = tr & (D["y"] >= 0)
                clf = gbm(g, seed, best).fit(X[lab], D["y"][lab])
                if a.smoke:   # a smoke run checks the pipeline only: the held-out participant is never scored
                    run.log(event="outer_fold_smoke", row=row, participant=int(s), rounds=best, search=how)
                    continue
                scores[held] = clf.predict_proba(X[held])[:, 1]
                held_ser = series_by_trial(D["te"][held], scores[held], D["tid"][held])
                d = decide(held_ser, thr, dec["sustain_windows"], activity, D["events"], duration)
                per.append(dict(participant=int(s), rounds=best, threshold=thr, threshold_search=how, **{
                    k: v for k, v in d.items() if k in ("false_prompts", "hours")},
                    detected=dict(d["detected"]), early=dict(d["early"]), cue=dict(d["cue"])))
                run.log(event="outer_fold", row=row, participant=int(s), rounds=best, threshold=thr, search=how,
                        falls=len(d["detected"]), detected=int(sum(d["detected"].values())), false_prompts=d["false_prompts"])
            if a.smoke:
                results["rows"][row] = dict(inputs=parts, smoke="pipeline ran; held-out outcomes not computed")
                continue
            pooled = dict(false_prompts=sum(p["false_prompts"] for p in per), hours=sum(p["hours"] for p in per),
                          detected={k: v for p in per for k, v in p["detected"].items()},
                          early={k: v for p in per for k, v in p["early"].items()},
                          cue={k: v for p in per for k, v in p["cue"].items()})
            summ = summarize(pooled, activity, subject_of, D["events"])
            m = np.isfinite(scores) & (D["y"] >= 0)
            summ["auroc_window"] = float(roc_auc_score(D["y"][m], scores[m])) if len(np.unique(D["y"][m])) == 2 else None
            summ["inputs"] = parts
            summ["per_participant"] = [{k: v for k, v in p.items() if k not in ("detected", "early", "cue")} for p in per]
            results["rows"][row] = summ
            run.log(event="row_done", row=row, sensitivity=summ["sensitivity_fall"], fa_per_h=summ["false_prompts_per_hour"],
                    auroc=summ["auroc_window"])
        dump(results, os.path.join(a.out, "results_upfall.json"), indent=1)


if __name__ == "__main__":
    main()
