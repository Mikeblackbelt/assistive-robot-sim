#!/bin/bash
# Training + evaluation job (CPU only: gradient boosting needs no GPU, so none is reserved).
# Submit from the project root on the cluster:  cd "$ARSIM_ROOT" && sbatch code/jobs/train.sbatch
# Smoke run:  SMOKE=1 sbatch --time=00:15:00 code/jobs/train.sbatch
#SBATCH --job-name=arsim-train
#SBATCH --partition=partnsf
#SBATCH --qos=qosnsf
#SBATCH --cpus-per-task=8
#SBATCH --mem=16G
#SBATCH --time=02:00:00
#SBATCH --output=logs/%x-%j.out
#SBATCH --error=logs/%x-%j.err
set -euo pipefail
ROOT="${ARSIM_ROOT:-/scratch/$USER/arsim}"
cd "$ROOT"
export OMP_NUM_THREADS="${SLURM_CPUS_PER_TASK:-8}"
OUT="$ROOT/runs/train${SMOKE:+-smoke}-${SLURM_JOB_ID}"
mkdir -p "$OUT"
echo "job $SLURM_JOB_ID on $(hostname -s) commit $(cat code/COMMIT)"
"$ROOT/venv/bin/python" code/scripts/train.py --data "$ROOT/data/proc${SMOKE:+-smoke}" --out "$OUT" \
  --config code/config/train.json ${SMOKE:+--smoke} > "$OUT/run.log" 2>&1
echo "done -> $OUT"
