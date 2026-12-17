"""95% intervals for the frozen baseline rows (run 109755), from the counts in viewer/data/real/results.json.

    python scripts/baseline_ci.py   -> viewer/data/real/v2/baseline_ci.json

Same formulas as train_v2.py: exact Poisson (Garwood) for false prompts per hour, Wilson for
sensitivities. Counts are recomputed from the stored rates and trial counts (rounded to whole trials).
"""
import json
import os
import sys

HERE = os.path.dirname(__file__)
sys.path.insert(0, HERE)
from train_v2 import poisson_ci, wilson_ci  # noqa: E402

ROOT = os.path.join(HERE, "..")
res = json.load(open(os.path.join(ROOT, "viewer", "data", "real", "results.json")))
out = dict(label="RECORDED", source="results.json of run 109755 (baseline, frozen)", rows={})
for r in res["ablation"]:
    if r.get("status") != "measured":
        continue
    nf, nn = r["n_trials"]["fall"], r["n_trials"]["near_fall"]
    out["rows"][r["id"]] = dict(
        sensitivity_fall_ci95=wilson_ci(round(r["sensitivity_fall"] * nf), nf),
        sensitivity_near_fall_ci95=wilson_ci(round(r["sensitivity_near_fall"] * nn), nn),
        false_prompts_per_hour_ci95=poisson_ci(r["false_prompts"], r["monitored_hours_ordinary"]))
os.makedirs(os.path.join(ROOT, "viewer", "data", "real", "v2"), exist_ok=True)
json.dump(out, open(os.path.join(ROOT, "viewer", "data", "real", "v2", "baseline_ci.json"), "w"), indent=1)
print(json.dumps(out["rows"], indent=1))
