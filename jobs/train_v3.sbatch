#!/bin/bash
# v3 job (CPU only): signed waist features (prep_v3.py), then train_v3.py (pre-registered in config/train_v3.json).
# Submit from the project root on the cluster:  cd "$ARSIM_ROOT" && sbatch code/jobs/train_v3.sbatch
# Smoke run (8 participants, small caps, no test or UMAFall scoring):  SMOKE=1 sbatch --time=00:30:00 code/jobs/train_v3.sbatch
# UP-Fall direction (part G), after data/upfall exists:  PART=upfall sbatch --time=00:30:00 code/jobs/train_v3.sbatch
#SBATCH --job-name=arsim-v3
#SBATCH --partition=partnsf
#SBATCH --qos=qosnsf
#SBATCH --cpus-per-task=8
#SBATCH --mem=32G
#SBATCH --time=04:00:00
#SBATCH --output=logs/%x-%j.out
#SBATCH --error=logs/%x-%j.err
set -euo pipefail
ROOT="${ARSIM_ROOT:-/scratch/$USER/arsim}"
cd "$ROOT"
export OMP_NUM_THREADS="${SLURM_CPUS_PER_TASK:-8}"
PY="$ROOT/venv/bin/python"
echo "job $SLURM_JOB_ID on $(hostname -s) commit $(cat code/COMMIT)"
if [ "${PART:-sisfall}" = "upfall" ]; then
  OUT="$ROOT/runs/v3-upfall-${SLURM_JOB_ID}"; mkdir -p "$OUT"
  "$PY" code/scripts/train_v3.py --part upfall --upfall "$ROOT/data/upfall" --out "$OUT" --config code/config/train_v3.json > "$OUT/run.log" 2>&1
  echo "done -> $OUT"; exit 0
fi
PRE="$ROOT/data/proc-v3${SMOKE:+-smoke}"
OUT="$ROOT/runs/v3${SMOKE:+-smoke}-${SLURM_JOB_ID}"
mkdir -p "$OUT" "$PRE"
if [ ! -f "$PRE/sisfall_v3.npz" ]; then
  "$PY" code/scripts/prep_v3.py --raw "$ROOT/data/raw" --trials "$ROOT/data/proc/sisfall_trials.json" \
    --out "$PRE" ${SMOKE:+--smoke} > "$OUT/prep.log" 2>&1
fi
"$PY" code/scripts/train_v3.py --data "$ROOT/data/proc" --v3 "$PRE" --raw "$ROOT/data/raw" --out "$OUT" \
  --config code/config/train_v3.json ${SMOKE:+--smoke} > "$OUT/run.log" 2>&1
echo "done -> $OUT"
