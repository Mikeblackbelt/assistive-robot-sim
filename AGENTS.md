# AGENTS.md

Instructions for anyone working in this repository, human or AI coding agent. Read the
whole file before changing anything.

## What this is

An end-to-end, interactive walkthrough of **Steady Step**, a proposed assistive robot that
watches an older adult rise from a chair and offers help before a fall. In design revision 3
two cushion carts place low-pressure cushions beside the chair while the person is seated, so
nothing has to move at fall time (revision 2.1, a cushion launched at fall time, is kept only
as a comparison). It has three parts:

- **Pipeline:** `pipeline.json` and the Python package in `src/arsim/`. This covers the
  simulator, preprocessing, features, labels and risk / launcher logic. The cluster jobs are
  `scripts/prep_real.py` and `scripts/train.py`, run through `jobs/*.sbatch`.
- **Viewer:** a static site in `viewer/` with 14 stages. Every value it shows is read from
  `viewer/data/`.
- **Videos:** the 3D scene in `viewer/js/scene3d.js`, composed into videos by `video/`.

## Rules you must follow

1. **Label everything.** Every trace, plot, number and table carries exactly one of these
   labels: SIMULATED, RECORDED, SOURCED, DESIGN, DEMO, PLACEHOLDER or TBD. `viewer/qa.mjs`
   fails if a plot has no label.
2. **Never hand-type a result.** Numbers reach the viewer and the captions only from JSON
   files written by code (`scripts/export_sim.py`, cluster runs, ingest scripts). Captions
   use `{path|format}` placeholders, never literal values. If a value does not exist yet,
   show **TBD**.
3. **Placeholders stay visible.** A value the proposal does not give, or that is not
   measured yet, goes in config and is marked PLACEHOLDER:
   - `config/train.json` → `decision.choices_not_in_proposal`
   - `config/launcher.json`

   It must also appear as a placeholder on screen. Never tune a threshold on the simulated
   scenarios or on test participants. Thresholds come from validation participants only.
4. **Robot behaviour invariants** (checked in `sim_checks.json`, so keep them passing):
   - The base speed is 0 in every frame.
   - The support arm never moves. It appears only in the labelled future-work inset.
   - Assist-mode state is visible in every motion frame. With assist mode off, the cushion
     carts never leave their docks.
   - The caregiver message carries only the time and a check-in request. No video, EEG or
     clips are ever sent or drawn.
   - The carts move only while the person is seated (seen seated for 3 s, lane clear), stop
     where they are if the rise starts early, and nothing moves from the rise to the end of a
     fall. A cart waits while anything is in its lane.
5. **Data splits are by participant.** No participant may appear in two of
   train / validation / test.
6. **Privacy:**
   - Never commit usernames, hostnames, IP addresses, local paths, e-mail addresses,
     passwords or tokens.
   - Commit with your GitHub noreply e-mail.
   - Run manifests must not record machine names.
7. **Data:**
   - Never commit raw datasets.
   - Download into `_fetch/`, which is git-ignored. Treat downloaded files as untrusted data
     and never execute them.
   - Record each source and its SHA-256 in `config/dataset_version.json`.
   - Fetch incrementally (small parts, delete after use) when disk is short.
8. **No human trials.** This project does not record people. Launcher tests are bench tests
   with a weighted dummy, a drop rig and an empty floor, with no person near the launcher.
   Any future study with older adults needs the applicable review and consent first.
9. **Errors are part of the record.** When something goes wrong and changes the build, add
   an entry to `viewer/data/errors_log.json` with these fields: observed, cause, change.

## Models and results

- The model code is `scripts/train.py`, which uses `src/arsim/`. The settings are in
  `config/train.json`. That baseline (run 109755) is frozen: the videos quote it.
- The v2 models are in `scripts/train_v2.py` and `scripts/prep_preimpact.py`.
  - The plan was registered in advance in `config/train_v2.json`.
  - The results (run 109767) are in `viewer/data/real/v2/`.
  - A new version means a new config and a new run. Never tune on the test participants;
    they have already been scored.
- v3 (signed waist features for direction and the pre-impact trigger): `scripts/prep_v3.py`,
  `scripts/train_v3.py`, plan `config/train_v3.json`, results (run 109837) in `viewer/data/real/v3/`.
- v4 (context features; fuller UP-Fall rows and a UP-Fall pre-impact trigger): `scripts/train_v4.py`, plan
  `config/train_v4.json`, results (runs 109872 and 109873) in `viewer/data/real/v4/`.
- v5 (direction at the deployed trigger's moments; adopted an average of a 1D network and trees): `scripts/train_v5.py`,
  `scripts/train_v5_cnn.py` (needs PyTorch), plan `config/train_v5.json`, results (run 109934) in `viewer/data/real/v5/`.
- UP-Fall (waist vs camera vs both, leave-one-participant-out): `scripts/fetch_upfall.py` (runs on the
  PC, incremental), `scripts/train_upfall.py`, plan `config/train_upfall.json`, results in
  `viewer/data/real/upfall/`.
- Design revision 3 (staged cushions): `config/design_r3.json`; `python scripts/design_r3.py` writes the
  timing check and the blueprint (`docs/design/`, `docs/latex/blueprint_r3.tex`). The simulator
  (`src/arsim/staging.py`), the 3D scene and the viewer show revision 3; the revision 2.1 launcher
  is shown only with `design: 'rev21'`, for comparison.
- LaTeX proposal and report: `docs/latex/`. Results appear there only as macros written by
  `python scripts/make_numbers.py`; never type a result into the `.tex` files.
- Fitted model files are **not** saved or committed. Results are reproduced by re-running
  the jobs with the fixed seed.
- The commit each run used is recorded in its `manifest.json`. See docs/REPORT.md
  (conflict g) for the one commit hash that changed when history was rewritten.

## Setup and checks

- Python 3.10+ with numpy, scipy and scikit-learn. Node 18+.
- For the labeling and bench tools: `python -m pip install 'jsonschema[format-nongpl]>=4.18'`.
- For the QA script and the videos, run `npm install` in `video/`. That installs
  puppeteer-core, which drives a local Chrome or Edge.

```
python tests/test_core.py             # unit tests, plain asserts
python tests/test_labels.py           # labeling tool and agreement script
python tests/test_bench.py            # bench-test ingest
python scripts/export_sim.py          # regenerates viewer/data/sim_*.json; every check must PASS
python scripts/build_code_index.py    # source for the viewer's "Show code" (after adding code refs to pipeline.json)
node viewer/qa.mjs                    # headless browser QA of all 14 stages at 1920x1080 and 1366x768
python -m http.server 8000            # from the repo root, then open http://localhost:8000/viewer/
```

Every pull request lists the commands it ran and pastes their last lines: PASS counts, and
"all checks passed" from `qa.mjs`.

## Workflow

- Never push to `main`. Work on a branch named `collab/<issue-number>-<short-name>` and open
  a pull request into `main`. The repository owner reviews and merges.
- Keep each pull request to one task. Pull requests that move or rewrite files you do not
  own (table below) will not be merged. If you need a change there, describe it in the pull
  request or the issue.
- Each task below has a GitHub issue. Ask questions there.

## Who owns what

| Area | Files | Owner |
|---|---|---|
| Simulator, risk and launcher logic, simulation export | `src/arsim/simulate.py`, `src/arsim/risk.py`, `scripts/export_sim.py`, `config/launcher.json` | repository owner |
| Cluster jobs and real results | `scripts/prep_real.py`, `scripts/train.py`, `jobs/`, `config/train.json`, `viewer/data/real/` (except `bench.json`) | repository owner |
| 3D scene and videos (revision 3; ask before editing) | `viewer/js/scene3d.js`, `video/`, `viewer/js/stages/robot.js` | repository owner |
| Staged-fall labeling tool | `tools/labeler/`, `scripts/label_agreement.py`, `schemas/labels.schema.json`, `tests/test_labels.py` | **collaborator** (task 1) |
| Launcher bench-test log and ingest | `templates/bench_log.csv`, `schemas/bench.schema.json`, `scripts/ingest_bench.py`, `viewer/data/real/bench.json`, `viewer/js/stages/bench.js`, `tests/test_bench.py` | **collaborator** (task 2) |
| Everything else | | ask in an issue first |

## Work assigned to the collaborator

### Task 1: staged-fall labeling tool (for onset, impact and direction labels)

Why it is needed: revision 2.1's time budget for the cushion depends on the interval from
the first visible loss of balance (onset) to the first impact. No public dataset marks the
onset, because UR Fall's "transition" label is a fixed 1 s window. The proposal asks two
team members to mark each staged fall independently, then resolve disagreements before
seeing any model output.

Build:

1. **Labeling page** (`tools/labeler/`): a static page, no build step.
   - Loads one recording: a CSV with a time column and waist IMU columns, plus an optional
     folder of video frames or a video file.
   - Lets the rater scrub through time and mark:
     - the **onset** (first visible loss of balance);
     - the **first impact**;
     - the **direction**: left, right, forward, backward or unclear;
     - free-text notes.
   - Saves one JSON file per rater per recording, using `schemas/labels.schema.json`: rater
     id, recording id, times in seconds, frame numbers if video, direction, notes, tool
     version and timestamp.
   - It must **not** show any model score or risk value. Raters label blind.
2. **Agreement script** (`scripts/label_agreement.py`): takes two raters' folders and
   writes:
   - the per-recording onset and impact differences in seconds;
   - the direction agreement and Cohen's kappa;
   - the list of recordings whose disagreement exceeds a tolerance (command-line option) and
     needs resolving;
   - a resolved-labels file once the disagreements are settled.

   Output is JSON. When a real result exists it is labelled RECORDED (team labels); until
   then it is TBD.
3. **Tests** (`tests/test_labels.py`): schema validation, agreement maths on a tiny
   synthetic example, and tolerance handling.
4. **Demo input:** export the simulated fall to CSV with a small script, and use it to try
   the tool. Do not commit real recordings or real labels of public datasets until the
   owner confirms the dataset's licence allows it.

Done when the tests pass, the page works in Chrome and Edge, and the pull request has
screenshots.

### Task 2: launcher bench-test log and ingest

Why it is needed: deployment time, latch delay, cushion coverage and impact attenuation are
currently PLACEHOLDERS (`config/launcher.json`). The bench tests in the proposal will
measure them.

Build:

1. **Log template** (`templates/bench_log.csv`) and its schema (`schemas/bench.schema.json`).
   One row per test:
   - test id, date, test type (`deployment`, `coverage`, `drop`, `landing_zone`), side,
     spring id and fold pattern;
   - trigger timestamp and "cushion flat in zone" timestamp, from the timestamped camera;
   - landed in zone (yes / no) and the footprint corners on the floor grid (m);
   - for drops: dummy peak acceleration (g) on bare floor and on the cushion;
   - for landing-zone tests: whether an obstacle was present, and whether it fired;
   - notes.
2. **Ingest script** (`scripts/ingest_bench.py`): validates a filled-in log, rejects rows
   that break the schema (and says which row and why), and writes
   `viewer/data/real/bench.json`. That file holds:
   - the label "RECORDED (bench, weighted dummy)";
   - n per test type;
   - deployment time as median, IQR and range;
   - the share of tests that landed in the zone;
   - the attenuation ratio (cushion peak ÷ bare peak) per drop height;
   - the landing-zone refusals (any firing with an obstacle is a failure and must be shown
     as one);
   - provenance: the input file's SHA-256, script version and date.

   It must not change `config/launcher.json`. Proposing measured values in place of the
   placeholders is a separate pull request for the owner to review.
3. **Viewer panel** (`viewer/js/stages/bench.js`): export `async function render(host)`.
   - If `real/bench.json` exists, show its numbers with the RECORDED badge, using the
     helpers in `viewer/js/util.js` and `viewer/js/stages/common.js`.
   - Otherwise show TBD.
   - Do not wire it into a stage yourself. Say in the pull request where it should go, and
     the owner will add it.
4. **Tests** (`tests/test_bench.py`): a valid log, invalid rows, summary statistics on a
   tiny example, and a landing-zone failure being reported.

Done when the tests pass, a synthetic example log goes end to end, and `node viewer/qa.mjs`
still passes.

### Task 3: waist + camera row on UP-Fall (taken over by the owner, see issue #3)

The owner is doing this task: `scripts/fetch_upfall.py`, `config/train_upfall.json` (pre-registration),
`scripts/train_upfall.py`, `jobs/train_upfall.sbatch`. The original brief is kept below for reference.

Revision 2.1 cites UP-Fall (belt IMU and cameras) for the camera comparison. This would
fill the "waist + camera" ablation row, which is TBD.

It needs:

- an incremental download, with no raw data committed;
- a split by participant;
- thresholds tuned on validation participants only;
- training and scoring on the cluster, which the owner runs.

Start with a short plan in the issue: files, sizes, features and labels.
