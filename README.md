# Assistive robot: from raw signals to a quiet offer of help and a floor cushion

An interactive, end-to-end walkthrough of a proposed assistive-living robot that
watches an older adult rise from a chair, offers help **before** a fall and, following
proposal revision 2.1, can slide a pre-inflated floor cushion into the predicted
landing zone of a sideways fall. It covers raw EEG and motion data, preprocessing,
features, training on the cluster, results, the robot's behaviour and launcher, and
the safety design, plus a companion 3D video.

**Honesty rules used everywhere:** every trace and number is labelled SIMULATED or
RECORDED; results come only from files written by cluster runs; anything not yet
measurable is shown as TBD.

## What is real and what is simulated

| Part | Status |
|---|---|
| Chair-rise scenes (ordinary, unsteady, sideways fall), 25-keypoint camera stream, 500 Hz EEG stream, insoles, robot behaviour and cushion launcher | SIMULATED (seeded simulator, `src/arsim/simulate.py`; launcher logic `src/arsim/risk.py`) |
| Waist IMU falls / near-falls / everyday activities | RECORDED: SisFall (38 people, 15 aged 60-75) |
| Waist accelerometer + depth-camera silhouette features | RECORDED: UR Fall Detection Dataset |
| Waist sensor, cross-dataset check | RECORDED: UMAFall |
| Frontal EEG (AF7/AF8) to exercise the EEG preprocessing | RECORDED: PhysioNet EEGMMIDB, at rest, **not fall data** |
| Waist + camera, + insoles, + EEG ablation rows | TBD: need volunteer recordings |
| Lead time before the first visible loss of balance; onset-to-impact budget; left vs right | TBD: needs human-marked onsets, impacts and directions |
| Launcher deployment time, coverage, impact attenuation | TBD: bench tests (weighted dummy, no people); the scene uses PLACEHOLDERS from `config/launcher.json` |

## Reproduce

The labeling and bench tools need `python -m pip install 'jsonschema[format-nongpl]>=4.18'`.

```
python tests/test_core.py                 # unit tests (numpy + scipy)
python tests/test_labels.py               # labeling tool (needs jsonschema)
python tests/test_bench.py                # bench-test ingest (needs jsonschema)
python scripts/export_sim.py              # simulated streams, preprocessing, features, checks
python scripts/build_code_index.py        # source shown by the viewer's "show code"
```

On the cluster (CPU-only jobs, see `jobs/`):

```
cd "$ARSIM_ROOT"                          # holds code/, data/raw/, venv/, logs/, runs/
SMOKE=1 sbatch --time=00:15:00 code/jobs/prep.sbatch     # small run first
sbatch code/jobs/prep.sbatch                             # full preprocessing
SMOKE=1 sbatch --time=00:15:00 code/jobs/train.sbatch    # small training run
sbatch code/jobs/train.sbatch                            # full training + evaluation
```

Each run writes `metrics.jsonl` (JSON lines) and `manifest.json` (seed, config hash,
dataset version, git commit, hardware, duration). Copy a run's outputs into
`viewer/data/real/` (see `docs/REPORT.md`).

View: from the repository root run `python -m http.server 8000`, then open http://localhost:8000/viewer/ (serving from the root lets the viewer reach `video/out/`).

Video: see `video/README.md` (three.js scene rendered frame by frame in headless Chrome,
piped into ffmpeg).

## Layout

```
pipeline.json        the pipeline as data: stages, inputs, outputs, code, rubric tags
src/arsim/           simulator, EEG + motion preprocessing, features, labels, risk logic
scripts/             export_sim.py (local), prep_real.py + train.py (cluster jobs)
jobs/                SLURM job scripts
config/              training config (the false-alarm target is a PLACEHOLDER), launcher placeholders, dataset versions
viewer/              the interactive walkthrough (static site) and its data files
video/               3D video storyboard, captions and renderer
docs/REPORT.md       final report: files, cluster jobs, placeholders, conflicts
```

## Credits

CDC (older adult falls data), SisFall (Sucerquia et al. 2017), UR Fall Detection
Dataset (Kwolek & Kepski 2014), UMAFall (Casilari et al. 2017), PhysioNet EEGMMIDB
(Schalk et al. 2004; Goldberger et al. 2000).

Contributing: read [AGENTS.md](AGENTS.md) first (rules, checks, workflow and assigned tasks).

## License

The code and documentation are released under the [MIT License](LICENSE). Third-party parts keep their own terms:
three.js (`viewer/vendor/`, MIT, see `viewer/vendor/three.LICENSE`), and the derived outputs and example traces from
SisFall, UR Fall, UMAFall and PhysioNet EEGMMIDB in `viewer/data/real/`, which remain under those datasets' terms
(sources and citations in `viewer/data/sources.json`).
