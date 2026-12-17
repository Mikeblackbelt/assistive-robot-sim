#!/bin/bash
# UP-Fall job (CPU only): waist, camera and waist + camera rows, leave-one-participant-out.
# Pre-registered in config/train_upfall.json. Input relayed from the PC (scripts/fetch_upfall.py --combine):
#   $ARSIM_ROOT/data/upfall/upfall_frames.npz and upfall_trials.json
# Submit from the project root on the cluster:  cd "$ARSIM_ROOT" && sbatch code/jobs/train_upfall.sbatch
# Smoke run (participants 1-3 as outer folds, small caps; not reported):
#   SMOKE=1 sbatch --time=00:20:00 code/jobs/train_upfall.sbatch
#SBATCH --job-name=arsim-upfall
#SBATCH --partition=partnsf
#SBATCH --qos=qosnsf
#SBATCH --cpus-per-task=8
#SBATCH --mem=12G
#SBATCH --time=03:00:00
#SBATCH --output=logs/%x-%j.out
#SBATCH --error=logs/%x-%j.err
set -euo pipefail
ROOT="${ARSIM_ROOT:-/scratch/$USER/arsim}"
cd "$ROOT"
export OMP_NUM_THREADS="${SLURM_CPUS_PER_TASK:-8}"
PY="$ROOT/venv/bin/python"
OUT="$ROOT/runs/upfall${SMOKE:+-smoke}-${SLURM_JOB_ID}"
mkdir -p "$OUT"
echo "job $SLURM_JOB_ID on $(hostname -s) commit $(cat code/COMMIT)"
"$PY" code/scripts/train_upfall.py --data "$ROOT/data/upfall" --out "$OUT" \
  --config code/config/train_upfall.json ${SMOKE:+--smoke} > "$OUT/run.log" 2>&1
echo "done -> $OUT"
