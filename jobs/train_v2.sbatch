#!/bin/bash
# v2 job (CPU only): pre-impact windows from raw SisFall, then train_v2.py (pre-registered in config/train_v2.json).
# Submit from the project root on the cluster:  cd "$ARSIM_ROOT" && sbatch code/jobs/train_v2.sbatch
# Smoke run (a few participants for the pre-impact part, small caps):
#   SMOKE=1 sbatch --time=00:20:00 code/jobs/train_v2.sbatch
#SBATCH --job-name=arsim-v2
#SBATCH --partition=partnsf
#SBATCH --qos=qosnsf
#SBATCH --cpus-per-task=8
#SBATCH --mem=24G
#SBATCH --time=04:00:00
#SBATCH --output=logs/%x-%j.out
#SBATCH --error=logs/%x-%j.err
set -euo pipefail
ROOT="${ARSIM_ROOT:-/scratch/$USER/arsim}"
cd "$ROOT"
export OMP_NUM_THREADS="${SLURM_CPUS_PER_TASK:-8}"
PY="$ROOT/venv/bin/python"
PRE="$ROOT/data/proc-pre${SMOKE:+-smoke}"
OUT="$ROOT/runs/v2${SMOKE:+-smoke}-${SLURM_JOB_ID}"
mkdir -p "$OUT" "$PRE"
echo "job $SLURM_JOB_ID on $(hostname -s) commit $(cat code/COMMIT)"
if [ ! -f "$PRE/preimpact_windows.npz" ]; then
  "$PY" code/scripts/prep_preimpact.py --raw "$ROOT/data/raw" --trials "$ROOT/data/proc/sisfall_trials.json" \
    --out "$PRE" ${SMOKE:+--smoke} > "$OUT/prep.log" 2>&1
fi
"$PY" code/scripts/train_v2.py --data "$ROOT/data/proc" --pre "$PRE" --out "$OUT" \
  --config code/config/train_v2.json ${SMOKE:+--smoke} > "$OUT/run.log" 2>&1
echo "done -> $OUT"
