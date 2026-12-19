"""Write docs/latex/numbers.tex: every result quoted in the LaTeX report and proposal, as macros.

    python scripts/make_numbers.py

Reads only result files (viewer/data/real/..., docs/design/r3_timing.json). A missing file or value
becomes \\textbf{TBD}, so no result is ever typed into the LaTeX sources by hand.
Use the macros as \\Name{} in the text.
"""
from __future__ import annotations

import json
import os
import re

ROOT = os.path.join(os.path.dirname(__file__), "..")
OUT = os.path.join(ROOT, "docs", "latex", "numbers.tex")
TBD = r"\textbf{TBD}"


def load(rel):
    p = os.path.join(ROOT, rel)
    return json.load(open(p, encoding="utf-8")) if os.path.exists(p) else None


def get(obj, *path):
    for k in path:
        if obj is None:
            return None
        if isinstance(obj, list):
            obj = obj[k] if isinstance(k, int) and k < len(obj) else None
        else:
            obj = obj.get(k)
    return obj


class M:
    def __init__(self):
        self.lines = []
        self.names = set()

    def put(self, name, value, kind="raw", d=1):
        assert re.fullmatch(r"[A-Za-z]+", name), name
        assert name not in self.names, name
        self.names.add(name)
        if value is None:
            s = TBD
        elif kind == "pct":
            s = f"{100 * value:.{d}f}\\%"
        elif kind == "num":
            s = f"{value:.{d}f}"
        elif kind == "sgn":
            s = f"{value:+.{d}f}"
        elif kind == "int":
            s = f"{int(value)}"
        else:
            s = str(value)
        self.lines.append(f"\\newcommand{{\\{name}}}{{{s}}}")

    def ci(self, name, pair, kind="pct", d=1):
        if not pair or pair[0] is None:
            self.put(name, None)
            return
        f = (lambda v: f"{100 * v:.{d}f}") if kind == "pct" else (lambda v: f"{v:.{d}f}")
        unit = r"\%" if kind == "pct" else ""
        self.put(name, f"[{f(pair[0])}{unit}, {f(pair[1])}{unit}]")


def main():
    m = M()
    res = load("viewer/data/real/results.json")
    bci = load("viewer/data/real/v2/baseline_ci.json")
    abl = {r["id"]: r for r in (res or {}).get("ablation", [])}
    thr, gbm = abl.get("waist_threshold"), abl.get("waist_gbm")
    m.put("NTestParticipants", len((res or {}).get("test_participants", [])) or None, "int")
    m.put("BaseThrSens", get(thr, "sensitivity_fall"), "pct")
    m.put("BaseThrFA", get(thr, "false_prompts_per_hour"), "num", 2)
    m.put("BaseGbmSens", get(gbm, "sensitivity_fall"), "pct")
    m.ci("BaseGbmSensCI", get(bci, "rows", "waist_gbm", "sensitivity_fall_ci95"))
    m.put("BaseGbmFA", get(gbm, "false_prompts_per_hour"), "num", 2)
    m.ci("BaseGbmFACI", get(bci, "rows", "waist_gbm", "false_prompts_per_hour_ci95"), "num", 2)
    m.put("BaseGbmCue", get(gbm, "cue_minus_impact_marker_s", "median"), "sgn", 2)
    m.put("BaseGbmAUROC", get(gbm, "auroc_window"), "num", 3)
    m.put("BaseHours", get(gbm, "monitored_hours_ordinary"), "num", 2)
    m.put("FATarget", get(res, "fa_target_alert_per_hour"), "num", 0)
    d200 = get(res, "direction", "sisfall_200hz")
    m.put("DirOneAcc", get(d200, "1s_before_impact_marker", "accuracy"), "pct", 0)
    m.put("DirOneMaj", get(d200, "1s_before_impact_marker", "chance_majority"), "pct", 0)
    m.put("DirAtAcc", get(d200, "at_impact_marker", "accuracy"), "pct", 0)
    um = get(res, "umafall")
    m.put("UmaDirAcc", get(um, "direction", "accuracy"), "pct", 0)
    conf = get(um, "direction", "confusion")
    m.put("UmaDirMaj", (max(sum(r) for r in conf) / sum(sum(r) for r in conf)) if conf else None, "pct", 0)
    m.put("UmaThrFA", get(um, "rows", "waist_threshold", "false_prompts_per_hour"), "num", 0)
    m.put("UmaGbmFA", get(um, "rows", "waist_gbm", "false_prompts_per_hour"), "num", 0)

    v2 = load("viewer/data/real/v2/results_v2.json")
    a, p, c = get(v2, "waist_gbm_v2"), get(v2, "waist_preimpact"), get(v2, "waist_tilt_rule")
    m.put("VtwoSens", get(a, "sensitivity_fall"), "pct")
    m.ci("VtwoSensCI", get(a, "sensitivity_fall_ci95"))
    m.put("VtwoNear", get(a, "sensitivity_near_fall"), "pct")
    m.put("VtwoFA", get(a, "false_prompts_per_hour"), "num", 2)
    m.ci("VtwoFACI", get(a, "false_prompts_per_hour_ci95"), "num", 2)
    m.put("VtwoAUROC", get(a, "auroc_window"), "num", 3)
    m.put("VtwoCue", get(a, "cue_minus_impact_marker_s", "median"), "sgn", 2)
    m.put("VtwoCueBefore", get(a, "cue_minus_impact_marker_s", "before"), "int")
    m.put("VtwoCueAfter", get(a, "cue_minus_impact_marker_s", "after"), "int")
    m.put("PreFrac", get(p, "pre_impact_fraction"), "pct")
    m.ci("PreFracCI", get(p, "pre_impact_ci95"))
    m.put("PreNFalls", get(p, "n_falls"), "int")
    m.put("PreLeadN", get(p, "lead_s", "n"), "int")
    m.put("PreLeadMed", get(p, "lead_s", "median"), "num", 2)
    m.put("PreLeadQa", get(p, "lead_s", "q25"), "num", 2)
    m.put("PreLeadQb", get(p, "lead_s", "q75"), "num", 2)
    for key, nm in (("0.1", "One"), ("0.2", "Two"), ("0.3", "Three"), ("0.5", "Five")):
        m.put(f"PreLeadAtLeast{nm}", get(p, "lead_at_least", key), "pct")
    m.put("PreFT", get(p, "false_triggers"), "int")
    m.put("PreHours", get(p, "monitored_hours_ordinary"), "num", 2)
    m.ci("PreFTCI", get(p, "false_triggers_per_hour_ci95"), "num", 2)
    m.put("PreNear", get(p, "near_fall_trigger_fraction"), "pct")
    m.put("PreLat", get(p, "lateral_falls", "pre_impact_fraction"), "pct")
    m.put("PreOOF", get(p, "non_test_out_of_fold", "pre_impact_fraction"), "pct")
    m.put("PreOOFFA", get(p, "non_test_out_of_fold", "false_triggers_per_hour"), "num", 2)
    m.put("TiltPre", get(c, "pre_impact_fraction"), "pct")
    m.put("TiltFA", get(c, "false_triggers_per_hour"), "num", 2)

    # v3
    v3 = load("viewer/data/real/v3/results_v3.json")
    if v3 and v3.get("label") != "RECORDED":
        v3 = None
    D = get(v3, "direction")
    m.put("VthreeDirFeatures", get(D, "choice", "features"))
    rows = get(D, "rows") or {}
    chosen = next((r for r in rows.values() if r.get("chosen")), None)
    base = rows.get("base")
    for off, nm in (("-1.0s", "One"), ("-0.5s", "Half"), ("-0.2s", "Fifth"), ("+0.0s", "Zero")):
        r = get(chosen, "by_offset", off)
        m.put(f"DirThree{nm}", get(r, "accuracy"), "pct", 0)
        m.ci(f"DirThree{nm}CI", get(r, "accuracy_ci95_participant_bootstrap"), "pct", 0)
        m.put(f"DirThree{nm}Maj", get(r, "majority_baseline_accuracy"), "pct", 0)
        m.put(f"DirThree{nm}Bal", get(r, "balanced_accuracy"), "pct", 0)
        m.put(f"DirThree{nm}LatP", get(r, "lateral_precision"), "pct", 0)
        m.put(f"DirThree{nm}LatR", get(r, "lateral_recall"), "pct", 0)
        m.put(f"DirBase{nm}", get(base, "by_offset", off, "accuracy"), "pct", 0)
    m.put("DirThreeN", get(chosen, "by_offset", "-1.0s", "n"), "int")
    at = get(D, "at_trigger")
    m.put("DirTrig", get(at, "accuracy"), "pct", 0)
    m.ci("DirTrigCI", get(at, "accuracy_ci95_participant_bootstrap"), "pct", 0)
    m.put("DirTrigN", get(at, "n"), "int")
    m.put("DirTrigMaj", get(at, "majority_baseline_accuracy"), "pct", 0)
    m.put("DirTrigLatP", get(at, "lateral_precision"), "pct", 0)
    m.put("DirTrigLatR", get(at, "lateral_recall"), "pct", 0)
    U = get(v3, "umafall_direction", "by_offset")
    for off, nm in (("-1.0s", "One"), ("+0.0s", "Zero")):
        m.put(f"UmaThree{nm}", get(U, off, "accuracy"), "pct", 0)
        m.ci(f"UmaThree{nm}CI", get(U, off, "accuracy_ci95_participant_bootstrap"), "pct", 0)
        m.put(f"UmaThree{nm}Maj", get(U, off, "majority_baseline_accuracy"), "pct", 0)
    E = get(v3, "preimpact")
    m.put("PreThreeFeatures", get(E, "choice", "features"))
    T = get(E, "test")
    m.put("PreThreeFrac", get(T, "pre_impact_fraction"), "pct")
    m.ci("PreThreeFracCI", get(T, "pre_impact_ci95"))
    m.put("PreThreeLeadMed", get(T, "lead_s", "median"), "num", 2)
    m.put("PreThreeLeadN", get(T, "lead_s", "n"), "int")
    m.put("PreThreeFT", get(T, "false_triggers"), "int")
    m.ci("PreThreeFTCI", get(T, "false_triggers_per_hour_ci95"), "num", 2)
    m.put("PreThreeAtLeastTwo", get(T, "lead_at_least", "0.2"), "pct")
    P = get(v3, "performance")
    m.put("PerfFeatMs", get(P, "features_ms_per_window"), "num", 2)
    m.put("PerfPreMs", get(P, "preimpact_score_ms_per_window"), "num", 2)
    m.put("PerfDirMs", get(P, "direction_score_ms_per_window"), "num", 2)
    m.put("PerfPreKB", get(P, "preimpact_model_kb"), "num", 0)
    m.put("PerfDirKB", get(P, "direction_model_kb"), "num", 0)

    # UP-Fall
    up = load("viewer/data/real/upfall/results_upfall.json")
    if up and up.get("label") != "RECORDED":
        up = None
    for row, nm in (("waist_gbm", "W"), ("camera_gbm", "C"), ("waist_camera_gbm", "WC")):
        r = get(up, "rows", row)
        m.put(f"Up{nm}Sens", get(r, "sensitivity_fall"), "pct")
        m.ci(f"Up{nm}SensCI", get(r, "sensitivity_fall_ci95"))
        m.put(f"Up{nm}FA", get(r, "false_prompts_per_hour"), "num", 2)
        m.ci(f"Up{nm}FACI", get(r, "false_prompts_per_hour_ci95"), "num", 2)
        m.put(f"Up{nm}AUROC", get(r, "auroc_window"), "num", 3)
        m.put(f"Up{nm}CueOnset", get(r, "cue_minus_onset_s", "median"), "sgn", 2)
        m.put(f"Up{nm}Before", get(r, "share_of_all_falls_cued_before_impact_marker"), "pct")
    m.put("UpNFalls", get(up, "rows", "waist_gbm", "n_falls"), "int")
    m.put("UpHours", get(up, "rows", "waist_gbm", "everyday_hours"), "num", 2)
    o = get(up, "onset_to_impact", "all")
    for k, nm in (("median", "Med"), ("q25", "Qa"), ("q75", "Qb"), ("p10", "Pten"), ("n", "N")):
        m.put(f"OnsetImpact{nm}", get(o, k), "int" if k == "n" else "num", 2)
    m.put("OnsetImpactLat", get(up, "onset_to_impact", "by_fall_type", "sideward", "median"), "num", 2)
    m.put("OnsetImpactLatPten", get(up, "onset_to_impact", "by_fall_type", "sideward", "p10"), "num", 2)
    G = load("viewer/data/real/v3/results_v3_upfall.json")
    for row, nm in (("waist", "W"), ("waist+camera", "WC")):
        m.put(f"UpDir{nm}", get(G, "rows", row, "-0.2s", "accuracy"), "pct", 0)
        m.put(f"UpDir{nm}Maj", get(G, "rows", row, "-0.2s", "majority_baseline_accuracy"), "pct", 0)

    # v4 (config/train_v4.json)
    v4 = load("viewer/data/real/v4/results_v4.json")
    if v4 and v4.get("label") != "RECORDED":
        v4 = None
    D4 = get(v4, "direction")
    m.put("DirFourFeatures", get(D4, "choice", "features"))
    rows4 = get(D4, "rows") or {}
    ch4 = next((r for r in rows4.values() if r.get("chosen")), None)
    for off, nm in (("-1.0s", "One"), ("-0.5s", "Half"), ("-0.2s", "Fifth"), ("+0.0s", "Zero")):
        r = get(ch4, "by_offset", off)
        m.put(f"DirFour{nm}", get(r, "accuracy"), "pct", 0)
        m.ci(f"DirFour{nm}CI", get(r, "accuracy_ci95_participant_bootstrap"), "pct", 0)
        m.put(f"DirFour{nm}Maj", get(r, "majority_baseline_accuracy"), "pct", 0)
        m.put(f"DirFour{nm}LatP", get(r, "lateral_precision"), "pct", 0)
        m.put(f"DirFour{nm}LatR", get(r, "lateral_recall"), "pct", 0)
    at4 = get(D4, "at_trigger")
    m.put("DirFourTrig", get(at4, "accuracy"), "pct", 0)
    m.ci("DirFourTrigCI", get(at4, "accuracy_ci95_participant_bootstrap"), "pct", 0)
    m.put("DirFourTrigN", get(at4, "n"), "int")
    m.put("DirFourTrigMaj", get(at4, "majority_baseline_accuracy"), "pct", 0)
    m.put("DirFourTrigLatP", get(at4, "lateral_precision"), "pct", 0)
    m.put("DirFourTrigLatR", get(at4, "lateral_recall"), "pct", 0)
    U4 = get(v4, "umafall_direction", "by_offset")
    for off, nm in (("-1.0s", "One"), ("+0.0s", "Zero")):
        m.put(f"UmaFour{nm}", get(U4, off, "accuracy"), "pct", 0)
        m.ci(f"UmaFour{nm}CI", get(U4, off, "accuracy_ci95_participant_bootstrap"), "pct", 0)
    E4 = get(v4, "preimpact")
    m.put("PreFourFeatures", get(E4, "choice", "features"))
    T4 = get(E4, "test")
    m.put("PreFourFrac", get(T4, "pre_impact_fraction"), "pct")
    m.ci("PreFourFracCI", get(T4, "pre_impact_ci95"))
    m.put("PreFourLeadMed", get(T4, "lead_s", "median"), "num", 2)
    m.put("PreFourLeadN", get(T4, "lead_s", "n"), "int")
    m.put("PreFourFT", get(T4, "false_triggers"), "int")
    m.ci("PreFourFTCI", get(T4, "false_triggers_per_hour_ci95"), "num", 2)
    m.put("PreFourAtLeastTwo", get(T4, "lead_at_least", "0.2"), "pct")
    m.put("PreFourNear", get(T4, "near_fall_trigger_fraction"), "pct")
    m.put("PreFourLat", get(T4, "lateral_falls", "pre_impact_fraction"), "pct")
    m.put("PreFourOOF", get(E4, "non_test_out_of_fold", "pre_impact_fraction"), "pct")
    m.put("PreFourOOFFA", get(E4, "non_test_out_of_fold", "false_triggers_per_hour"), "num", 2)
    m.put("PreThreeOOF", get(v3, "preimpact", "non_test_out_of_fold", "pre_impact_fraction"), "pct")
    m.put("PreThreeOOFFA", get(v3, "preimpact", "non_test_out_of_fold", "false_triggers_per_hour"), "num", 2)
    u4 = load("viewer/data/real/v4/results_v4_upfall.json")
    if u4 and u4.get("label") != "RECORDED":
        u4 = None
    for row, nm in (("waist_v4", "W"), ("waist_camera_v4", "WC")):
        r = get(u4, "alert_rows", row)
        m.put(f"UpFour{nm}Sens", get(r, "sensitivity_fall"), "pct")
        m.ci(f"UpFour{nm}SensCI", get(r, "sensitivity_fall_ci95"))
        m.put(f"UpFour{nm}FA", get(r, "false_prompts_per_hour"), "num", 2)
        m.ci(f"UpFour{nm}FACI", get(r, "false_prompts_per_hour_ci95"), "num", 2)
        m.put(f"UpFour{nm}AUROC", get(r, "auroc_window"), "num", 3)
        m.put(f"UpFour{nm}Before", get(r, "share_of_all_falls_cued_before_impact_marker"), "pct")
        rr = [p["rounds"] for p in (get(r, "per_participant") or [])]
        m.put(f"UpFour{nm}RoundsLo", min(rr) if rr else None, "int")
        m.put(f"UpFour{nm}RoundsHi", max(rr) if rr else None, "int")
    for row, nm in (("waist", "W"), ("waist_camera", "WC")):
        r = get(u4, "preimpact_rows", row)
        m.put(f"UpPre{nm}Frac", get(r, "pre_impact_fraction"), "pct")
        m.ci(f"UpPre{nm}FracCI", get(r, "pre_impact_ci95"))
        m.put(f"UpPre{nm}FA", get(r, "false_triggers_per_hour"), "num", 2)
        m.ci(f"UpPre{nm}FACI", get(r, "false_triggers_per_hour_ci95"), "num", 2)
        m.put(f"UpPre{nm}LeadMed", get(r, "lead_s", "median"), "num", 2)
        m.put(f"UpPre{nm}Side", get(r, "by_fall_type", "sideward", "pre_impact"), "int")
    m.put("UpPreSideN", get(u4, "preimpact_rows", "waist", "by_fall_type", "sideward", "n"), "int")
    m.put("UpPreHours", get(u4, "preimpact_rows", "waist", "everyday_window_hours"), "num", 2)

    # v5 (config/train_v5.json): direction at the deployed trigger's moments
    v5 = load("viewer/data/real/v5/results_v5.json")
    if v5 and v5.get("label") != "RECORDED":
        v5 = None
    sel5 = get(v5, "selection")
    ad = get(sel5, "adopted")
    m.put("DirFiveAdopted", ad)
    m.put("DirFiveAvgOf", " and ".join(get(v5, "candidates", "D", "average_of") or []) or None)
    oo = get(sel5, "out_of_fold") or {}
    m.put("DirFiveOOF", get(oo, ad, "accuracy"), "pct", 1)
    m.put("DirFiveOOFRef", max((get(oo, k, "accuracy") or 0) for k in ("A3", "A4")) if oo else None, "pct", 1)
    m.put("DirFiveOOFN", get(oo, ad, "n"), "int")
    tb = get(v5, "test", "by_candidate") or {}
    t4 = get(tb, ad, "trig4")
    m.put("DirFiveTrig", get(t4, "accuracy"), "pct", 1)
    m.ci("DirFiveTrigCI", get(t4, "accuracy_ci95_participant_bootstrap"), "pct", 1)
    m.put("DirFiveTrigN", get(t4, "n"), "int")
    m.put("DirFiveTrigLatP", get(t4, "lateral_precision"), "pct", 0)
    m.put("DirFiveTrigLatR", get(t4, "lateral_recall"), "pct", 0)
    for nm, key in (("Three", "A3"), ("Four", "A4"), ("BThree", "B3"), ("BFour", "B4"), ("Cnn", "C")):
        m.put(f"DirFive{nm}AtFour", get(tb, key, "trig4", "accuracy"), "pct", 1)
        m.put(f"DirFive{nm}AtThree", get(tb, key, "trig3", "accuracy"), "pct", 1)
    m.put("DirFiveAtThree", get(tb, ad, "trig3", "accuracy"), "pct", 1)
    m.put("DirFiveOne", get(tb, ad, "offsets", "-1.0s", "accuracy"), "pct", 0)
    pdiff = get(v5, "test", "paired_difference_at_v4_trigger") or {}
    for r_, nm in (("A4", "Four"), ("A3", "Three")):
        d_ = pdiff.get(f"{ad}-{r_}")
        m.put(f"DirFiveVs{nm}", get(d_, "difference") * 100 if d_ else None, "sgn", 1)
        ci_ = get(d_, "ci95_participant_bootstrap")
        m.put(f"DirFiveVs{nm}CI", f"[{100 * ci_[0]:+.1f}, {100 * ci_[1]:+.1f}]" if ci_ else None)
    bl = get(v5, "test", "baselines", "trig4")
    m.put("DirFiveMaj", get(bl, "majority"), "pct", 0)
    m.put("DirFiveAct", get(bl, "activity_only"), "pct", 0)
    for g_, nm in (("getting_up", "GetUp"), ("sitting_down", "SitDown"), ("seated", "Seated"), ("walking", "Walk")):
        m.put(f"DirFive{nm}", get(t4, "by_group", g_, "accuracy"), "pct", 0)
        m.put(f"DirFive{nm}N", get(t4, "by_group", g_, "n"), "int")
        m.put(f"DirFive{nm}Act", get(bl, "activity_only_by_group", g_), "pct", 0)
    m.put("DirFiveGetUpBThree", get(tb, "B3", "trig4", "by_group", "getting_up", "accuracy"), "pct", 0)
    m.put("CnnMs", get(v5, "candidates", "C", "score_ms_per_window_one_thread"), "num", 2)
    m.put("CnnKB", get(v5, "candidates", "C", "model_kb_float32"), "num", 0)
    m.put("CnnParams", get(v5, "candidates", "C", "parameters"), "int")

    # alternatives under study (config/design_alternatives.json, scripts/alternatives_physics.py): best case, not tested
    al = load("docs/design/alternatives.json")
    m.put("AltCeiling", get(al, "ceiling_share"), "pct", 0)
    pj = get(al, "projectile") or {}
    m.put("ProjDist", get(pj, "distance_m"), "num", 1)
    m.put("ProjMass", get(pj, "mass_kg"), "num", 1)
    for share, nm in (("0.5", "Half"), ("0.75", "ThreeQ")):
        nd = get(pj, "needed", share)
        m.put(f"Proj{nm}Flight", get(nd, "max_flight_s"), "num", 2)
        m.put(f"Proj{nm}Kmh", (get(nd, "v0_drag") or 0) * 3.6 if nd else None, "num", 0)
        m.put(f"Proj{nm}KE", get(nd, "ke_launch_j"), "num", 0)
    rows = {round(r["flight_s"], 2): r for r in (get(pj, "rows") or [])}
    r20 = rows.get(0.2)
    m.put("ProjTwoShare", get(r20, "share_in_time"), "pct", 0)
    m.put("ProjTwoKmh", get(r20, "drag", "v0") * 3.6 if r20 else None, "num", 0)
    m.put("ProjTwoKE", get(r20, "drag", "ke_launch_j"), "num", 0)
    ab = {round(r["inflation_s"], 2): r for r in (get(al, "airbag", "rows") or [])}
    for t_, nm in ((0.08, "Fast"), (0.2, "Slow")):
        r = ab.get(t_)
        m.put(f"Air{nm}S", t_ if r else None, "num", 2)
        m.put(f"Air{nm}Belt", get(r, "share_on_belt"), "pct", 0)
        m.put(f"Air{nm}Robot", get(r, "share_via_robot"), "pct", 0)
    m.put("AirBleMs", (get(al, "airbag", "ble_latency_s") or 0) * 1000 if al else None, "num", 0)

    # projectile launch angle (scripts/projectile_opt.py): best-case simulation, not tested
    po = load("docs/design/projectile_opt.json")
    o = get(po, "optimal")
    m.put("PoAngle", get(o, "theta"), "num", 1)
    m.put("PoKmh", (get(o, "v0") or 0) * 3.6 if o else None, "num", 0)
    m.put("PoMps", get(o, "v0"), "num", 1)
    m.put("PoTotal", get(o, "total_s"), "num", 2)
    m.put("PoFlight", get(o, "T"), "num", 2)
    m.put("PoCov", get(o, "coverage"), "pct", 0)
    m.put("PoHit", get(o, "p_hit"), "pct", 1)
    m.put("PoELand", get(o, "e_land"), "num", 0)
    m.put("PoECap", get(po, "limits", "max_landing_energy_j"), "num", 0)
    m.put("PoVmax", (get(po, "limits", "max_launch_speed_mps") or 0) * 3.6 if po else None, "num", 0)
    m.put("PoSigTh", get(po, "limits", "angle_error_deg"), "num", 0)
    m.put("PoSigV", (get(po, "limits", "speed_error_frac") or 0) * 100 if po else None, "num", 0)
    m.put("PoNAngles", get(po, "n_within_limits"), "int")
    a_ = get(po, "most_accurate")
    m.put("PoLobAngle", get(a_, "theta"), "num", 1)
    m.put("PoLobTotal", get(a_, "total_s"), "num", 2)
    m.put("PoLobCov", get(a_, "coverage"), "pct", 0)
    sw = {c["max_landing_energy_j"]: c for c in (get(po, "energy_cap_sweep") or [])}
    c150 = sw.get(150)
    m.put("PoCapHi", 150 if c150 else None, "int")
    m.put("PoCapHiCov", get(c150, "coverage"), "pct", 0)
    m.put("PoCapHiAngle", get(c150, "theta"), "num", 1)
    su = get(po, "surrogate")
    m.put("SuN", get(su, "n_train"), "int")
    m.put("SuNTest", get(su, "n_test"), "int")
    m.put("SuAngMae", get(su, "angle_mae_deg"), "num", 2)
    m.put("SuMissMed", (get(su, "miss_median_m") or 0) * 100 if su else None, "num", 0)
    m.put("SuMissP", (get(su, "miss_p95_m") or 0) * 100 if su else None, "num", 0)
    m.put("SuWithin", get(su, "within_tolerance"), "pct", 0)
    m.put("SuInTime", get(su, "in_time_agreement"), "pct", 1)
    m.put("SuBatchUs", get(su, "batch_us_per_situation"), "num", 0)

    # machine-learning pipeline details (for the proposal's method description)
    fn = get(v3, "feature_names") or []
    sig = [n for n in fn if n.startswith(("g0_", "g1_", "dg_", "rot_", "rot25_", "wpk_", "a10_"))]
    m.put("NFeatSigned", len(sig) if fn else None, "int")
    m.put("NFeatBase", (len(fn) - len(sig)) if fn else None, "int")
    m.put("NFeatAll", len(fn) if fn else None, "int")
    m.put("PreFourRounds", get(v4, "preimpact", "choice", "best_round"), "int")
    m.put("DirFourRounds", get(v4, "direction", "choice", "best_round"), "int")
    m.put("NDirFallsTrain", get(v4, "direction", "n_falls_train"), "int")
    m.put("NDirFallsTest", get(v4, "direction", "n_falls_test"), "int")
    bB = get(v5, "candidates", (get(v5, "candidates", "D", "average_of") or [None, None])[1])
    m.put("DirTreeRounds", get(bB, "best_round"), "int")
    m.put("CnnEpoch", get(v5, "candidates", "C", "best_epoch"), "int")
    m.put("CnnTrainWin", get(v5, "candidates", "C", "n_train_windows_non_test"), "int")
    v2r = load("viewer/data/real/v2/results_v2.json")
    m.put("NNonTest", len(get(v2r, "non_test_participants") or []) or None, "int")

    # design
    t = load("docs/design/r3_timing.json")
    src = get(t, "sources", "v4") or get(t, "sources", "v3") or get(t, "sources", "v2")
    m.put("RevTwoTotal", get(t, "rev21", "total_s"), "num", 2)
    m.put("RevTwoInTime", get(src, "rev21_falls_in_time"), "int")
    m.put("RevTwoInTimeN", get(src, "n_falls"), "int")
    m.put("RevTwoInTimeShare", get(src, "rev21_share_of_falls_in_time"), "pct")
    m.put("MechHalf", get(src, "mechanism_time_for_share", "0.5"), "num", 2)
    m.put("MechQuarter", get(src, "mechanism_time_for_share", "0.25"), "num", 2)
    m.put("TimingSource", next((k for k in ("v4", "v3", "v2") if get(t, "sources", k)), None))
    m.put("StageS", get(t, "rev3", "staging_s"), "num", 1)

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    head = ["% Generated by scripts/make_numbers.py from the result files. Do not edit by hand.",
            "% A value shown as TBD has no result file yet."]
    open(OUT, "w", encoding="utf-8").write("\n".join(head + m.lines) + "\n")
    print(f"{len(m.lines)} macros, {sum(TBD in x for x in m.lines)} TBD -> {OUT}")


if __name__ == "__main__":
    main()
