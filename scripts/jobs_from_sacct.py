"""Build viewer/data/real/jobs.json from the cluster's job accounting.

On the cluster:  sacct -u $USER -S <start> --name=arsim-prep,arsim-train,arsim-v2,arsim-v3,arsim-upfall,arsim-v4,arsim-v5 -X --parsable2 \
                   --format=JobID,JobName,State,Elapsed,ExitCode,Partition,AllocCPUS,ReqTRES > runs/sacct_jobs.txt
Here:            python scripts/jobs_from_sacct.py <sacct_jobs.txt> <run dirs...>

GPU count comes from ReqTRES (gres/gpu=N; absent means 0). The 'kind' text says whether a run
was a small (smoke) run, taken from the run folder name; 'status' and times are sacct's.
"""
import json
import os
import re
import sys

ROOT = os.path.join(os.path.dirname(__file__), "..")


def main():
    src, run_dirs = sys.argv[1], sys.argv[2:]
    smoke = {}
    for d in run_dirs:
        m = re.search(r"(prep|train|v2|v3|upfall|v3-upfall|v4-sisfall|v4-upfall|v5)(-smoke)?-(\d+)$", os.path.basename(os.path.normpath(d)))
        if m:
            smoke[m.group(3)] = bool(m.group(2))
    lines = [l.rstrip("\n").split("|") for l in open(src) if l.strip()]
    head, rows = lines[0], lines[1:]
    jobs = []
    for r in rows:
        x = dict(zip(head, r))
        gpu = re.search(r"gres/gpu(?::[^=]+)?=(\d+)", x.get("ReqTRES", ""))
        kind = ("preprocessing" if x["JobName"].endswith("prep") else
                "v2: pre-impact windows + grouped-CV training + evaluation" if x["JobName"].endswith("v2") else
                "training + evaluation")
        if x["JobID"] in smoke:
            kind += " (small run)" if smoke[x["JobID"]] else " (full run)"
        jobs.append(dict(id=x["JobID"], name=x["JobName"], kind=kind, status=x["State"], elapsed=x["Elapsed"],
                         exit_code=x["ExitCode"], partition=x["Partition"], cpus=int(x["AllocCPUS"]),
                         gpus=int(gpu.group(1)) if gpu else 0, requested=x.get("ReqTRES", "")))
    out = dict(source="sacct --parsable2 on the cluster (runs/sacct_jobs.txt), converted by scripts/jobs_from_sacct.py",
               gpus_requested=sum(j["gpus"] for j in jobs), jobs=jobs)
    with open(os.path.join(ROOT, "viewer", "data", "real", "jobs.json"), "w") as fh:
        json.dump(out, fh, indent=1)
    print(f"{len(jobs)} jobs")


if __name__ == "__main__":
    main()
