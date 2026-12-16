#!/bin/bash
# Preprocessing job: unpack the recordings and build window features (CPU only).
# Submit from the project root on the cluster:  cd "$ARSIM_ROOT" && sbatch code/jobs/prep.sbatch
# Smoke run:  SMOKE=1 sbatch --time=00:15:00 code/jobs/prep.sbatch
#SBATCH --job-name=arsim-prep
#SBATCH --partition=partnsf
#SBATCH --qos=qosnsf
#SBATCH --cpus-per-task=8
#SBATCH --mem=16G
#SBATCH --time=01:00:00
#SBATCH --output=logs/%x-%j.out
#SBATCH --error=logs/%x-%j.err
set -euo pipefail
ROOT="${ARSIM_ROOT:-/scratch/$USER/arsim}"
cd "$ROOT"
RAW="$ROOT/data/raw"
if [ ! -d "$RAW/sisfall" ]; then
  tar -xmzf "$RAW/sisfall.tar.gz" -C "$RAW" && mv "$RAW"/sisfallData-* "$RAW/sisfall"
fi
if [ ! -d "$RAW/urfall" ]; then tar -xmzf "$RAW/urfall_eeg.tgz" -C "$RAW"; fi
cp code/config/dataset_version.json "$RAW/DATASET_VERSION.json"
OUT="$ROOT/runs/prep${SMOKE:+-smoke}-${SLURM_JOB_ID}"
mkdir -p "$OUT"
cp "$RAW/DATASET_VERSION.json" "$OUT/DATASET_VERSION.json"
echo "job $SLURM_JOB_ID on $(hostname -s) commit $(cat code/COMMIT)"
"$ROOT/venv/bin/python" code/scripts/prep_real.py --raw "$RAW" --out "$OUT" ${SMOKE:+--smoke} > "$OUT/run.log" 2>&1
ln -sfn "$OUT" "$ROOT/data/proc${SMOKE:+-smoke}"
echo "done -> $OUT"
