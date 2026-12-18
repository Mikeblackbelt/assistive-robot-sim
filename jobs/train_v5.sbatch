#!/bin/bash
# v5 job (CPU only, no GPU), pre-registered in config/train_v5.json: direction at the deployed trigger's moments.
# Three steps: prep and final in the project environment; the network (candidate C) in an environment that
# has PyTorch, set with TORCH_PY (default: the second environment on this cluster account).
# Submit from the project root on the cluster:  cd "$ARSIM_ROOT" && sbatch code/jobs/train_v5.sbatch
# Smoke run (smoke windows, small caps, 2 epochs; test participants dropped from the sample list):
#   SMOKE=1 sbatch --time=00:30:00 code/jobs/train_v5.sbatch
#SBATCH --job-name=arsim-v5
#SBATCH --partition=partnsf
#SBATCH --qos=qosnsf
#SBATCH --cpus-per-task=8
#SBATCH --mem=32G
#SBATCH --time=02:00:00
#SBATCH --output=logs/%x-%j.out
#SBATCH --error=logs/%x-%j.err
set -euo pipefail
ROOT="${ARSIM_ROOT:-/scratch/$USER/arsim}"
cd "$ROOT"
export OMP_NUM_THREADS="${SLURM_CPUS_PER_TASK:-8}"
PY="$ROOT/venv/bin/python"
TPY="${TORCH_PY:-$ROOT/../tusz_v2/venv/bin/python}"
PRE="$ROOT/data/proc-v3"
if [ -n "${SMOKE:-}" ] && [ -f "$ROOT/data/proc-v3-smoke/sisfall_v3.npz" ]; then PRE="$ROOT/data/proc-v3-smoke"; fi
OUT="$ROOT/runs/v5${SMOKE:+-smoke}-${SLURM_JOB_ID}"
mkdir -p "$OUT"
echo "job $SLURM_JOB_ID on $(hostname -s) commit $(cat code/COMMIT)"
COMMON=(--data "$ROOT/data/proc" --v3 "$PRE" --out "$OUT" --config code/config/train_v5.json ${SMOKE:+--smoke})
"$PY" code/scripts/train_v5.py prep "${COMMON[@]}" > "$OUT/prep.log" 2>&1
"$TPY" code/scripts/train_v5_cnn.py --samples "$OUT/samples_v5.npz" --trials "$ROOT/data/proc/sisfall_trials.json" \
  --raw "$ROOT/data/raw" --out "$OUT" --config code/config/train_v5.json ${SMOKE:+--smoke} > "$OUT/cnn.log" 2>&1
"$PY" code/scripts/train_v5.py final "${COMMON[@]}" > "$OUT/final.log" 2>&1
echo "done -> $OUT"
