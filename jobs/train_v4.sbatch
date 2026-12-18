#!/bin/bash
# v4 job (CPU only), pre-registered in config/train_v4.json. Reuses the v3 windows (data/proc-v3) and UP-Fall frames.
# Submit from the project root on the cluster:
#   cd "$ARSIM_ROOT" && sbatch code/jobs/train_v4.sbatch                                  # SisFall parts D4, E4, F4
#   PART=upfall sbatch --mem=16G --time=12:00:00 code/jobs/train_v4.sbatch               # UP-Fall parts U1, U2
# Smoke run (small caps; held-out participants never scored):  SMOKE=1 sbatch --time=00:40:00 code/jobs/train_v4.sbatch
#SBATCH --job-name=arsim-v4
#SBATCH --partition=partnsf
#SBATCH --qos=qosnsf
#SBATCH --cpus-per-task=8
#SBATCH --mem=32G
#SBATCH --time=03:00:00
#SBATCH --output=logs/%x-%j.out
#SBATCH --error=logs/%x-%j.err
set -euo pipefail
ROOT="${ARSIM_ROOT:-/scratch/$USER/arsim}"
cd "$ROOT"
export OMP_NUM_THREADS="${SLURM_CPUS_PER_TASK:-8}"
PY="$ROOT/venv/bin/python"
PART="${PART:-sisfall}"
OUT="$ROOT/runs/v4-${PART}${SMOKE:+-smoke}-${SLURM_JOB_ID}"
mkdir -p "$OUT"
echo "job $SLURM_JOB_ID part $PART on $(hostname -s) commit $(cat code/COMMIT)"
if [ "$PART" = "upfall" ]; then
  "$PY" code/scripts/train_v4.py --part upfall --upfall "$ROOT/data/upfall" --out "$OUT" \
    --config code/config/train_v4.json ${SMOKE:+--smoke} > "$OUT/run.log" 2>&1
else
  PRE="$ROOT/data/proc-v3"
  if [ -n "${SMOKE:-}" ] && [ -f "$ROOT/data/proc-v3-smoke/sisfall_v3.npz" ]; then PRE="$ROOT/data/proc-v3-smoke"; fi
  "$PY" code/scripts/train_v4.py --part sisfall --data "$ROOT/data/proc" --v3 "$PRE" --out "$OUT" \
    --config code/config/train_v4.json ${SMOKE:+--smoke} > "$OUT/run.log" 2>&1
fi
echo "done -> $OUT"
