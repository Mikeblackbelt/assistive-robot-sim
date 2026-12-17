# Final report

Every number quoted here is copied from a file written by a run, and the file is
named next to it. The viewer reads those files directly; nothing in it is typed by hand.

## 1. Files

| Path | What |
|---|---|
| `pipeline.json` | The pipeline as data: 14 stages with inputs, outputs, data files, code references and rubric tags |
| `src/arsim/simulate.py` | Seeded chair-rise simulator: IMU 200 Hz, EEG 500 Hz (AF7/AF8), 25 keypoints at 30 fps, insoles at 100 Hz (assumed); three scenarios: ordinary rise, unsteady rise that recovers, sideways fall (rigid-body topple, impact by construction) |
| `src/arsim/eeg.py` | 1–45 Hz bandpass, 60 Hz notch, EOG derived from AF7/AF8, blink regression, muscle flag, 4 s window features |
| `src/arsim/motion.py` | Cross-sensor alignment and resampling, sit-to-stand segmentation, gait events, IMU / camera / insole window features |
| `src/arsim/features.py` | Feature-level fusion on shared 1 s ticks; the definition of every feature |
| `src/arsim/labels.py` | Window labels (impact-marker proxy) and the participant split (disjointness asserted) |
| `src/arsim/risk.py` | Monitor / Alert / Act logic, 30 s background smoothing, caregiver rule, before/at/after timing; illustrative SIMULATED rule; revision 2.1 launcher state machine (armed at Alert, sensor-rate fast trigger, lateral-only, landing-zone gate) and simulated fall detection |
| `src/arsim/datasets.py` | SisFall, UR Fall, UMAFall and EDF (EEGMMIDB) loaders |
| `src/arsim/manifest.py` | Run manifest and JSON-lines metrics log (strict JSON) |
| `scripts/export_sim.py` | Simulated stages, the simulated landing-zone check and cushion sweep, plus numeric checks (`viewer/data/sim_checks.json`) |
| `scripts/prep_real.py`, `scripts/train.py` | Cluster preprocessing and training/evaluation jobs |
| `scripts/build_code_index.py` | Source shown by the viewer's "Show code" |
| `jobs/prep.sbatch`, `jobs/train.sbatch` | SLURM job scripts (CPU only) |
| `config/train.json`, `config/dataset_version.json` | Training config (false-alarm target is a PLACEHOLDER); dataset sources and SHA-256 checksums |
| `config/launcher.json` | Revision 2.1 launcher values used only in the SIMULATED scenes: fast-trigger thresholds, latch delay, deployment time and geometry, all PLACEHOLDERS |
| `tests/test_core.py` | 8 unit tests (the launcher rules added for revision 2.1); the first 7 also run on the cluster before every job |
| `viewer/` | Interactive walkthrough; `viewer/data/` holds simulated files and `viewer/data/real/` cluster outputs |
| `video/` | 3D scene storyboard, captions, renderer; `video/out/hero_2m30.mp4`, `cut_60s.mp4` and `.srt` files |

## 2. Cluster jobs (arrow, partition partnsf, CPU only, no GPU reserved)

| Job | Kind | Status | Elapsed |
|---|---|---|---|
| 109477 | preprocessing, small run (6 SisFall participants) | COMPLETED | 00:01:03 |
| 109480 | training, small run | FAILED (KeyError in the UMAFall check) | 00:00:20 |
| 109481 | preprocessing, full | COMPLETED | 00:01:45 |
| 109482 | training, small run after the fix | COMPLETED | 00:00:18 |
| 109484 | training + evaluation, full | COMPLETED | 00:01:40 |
| 109755 | training + evaluation, full re-run after the UR Fall denominator fix (results shown) | COMPLETED | 00:01:36 |

Source: `sacct --parsable2` output (`runs/sacct_jobs.txt` on the cluster), converted to `viewer/data/real/jobs.json` by `scripts/jobs_from_sacct.py`. The SisFall, direction and UMAFall results of 109755 are identical to 109484 (fixed seed). Commits are recorded in each
`manifest.json`.

Cluster storage: scratch holds `data/` (1.2 GB: raw archives and their unpacked copies), `runs/` (10 MB),
`venv/` and `code/`. Scratch is purged after about 10 days. Every run output the viewer uses is
already copied into this repository under `viewer/data/real/`.

## 2b. Checks run

- `tests/test_core.py`: 8/8 pass on the laptop (7/7 on the cluster before the cluster jobs; the launcher test was
  added afterwards and needs no cluster run).
- `scripts/export_sim.py`: all 46 simulation checks pass (`viewer/data/sim_checks.json`). They cover sampling
  rates, IMU latency recovered within 15 ms, the ordinary rise staying below Alert and the unsteady rise
  crossing it, base speed 0 and assist mode on in all three scenarios, the naive lean rule firing on the
  ordinary rise only, blinks found, 60 Hz removed, gait steps, and the launcher: no arming or launch in the
  ordinary rise, no launch in the unsteady rise that recovers, a launch on the simulated fall's side before the
  impact mark only while armed with assist mode on, no launch with assist mode off or a blocked landing zone,
  clearance of the sled paths from the chair, feet, parked rollator and robot, sled height below the knee, the
  landing points on the cushion footprint, and the caregiver flag after the detected fall.
- `viewer/qa.mjs`: passes at 1920x1080 and 1366x768. All 14 stages render, all 37 plots carry a
  SIMULATED/RECORDED badge, no NaN/undefined/null text, no layout overflow, and no console errors.
- Videos: `ffprobe` gives h264, 1920x1080, 30 fps, yuv420p. Sampled frames were inspected by eye.

## 3. What is recorded and what is simulated

- RECORDED: SisFall waist IMU (all 38 participants), UR Fall (waist accelerometer and depth silhouette
  features), UMAFall (waist sensor, cross-dataset check), PhysioNet EEGMMIDB (AF7/AF8 at rest, not fall data).
- SIMULATED: chair-rise scenes, the 25-keypoint camera stream, 500 Hz EEG, insoles, the robot, the illustrative risk
  rule and its thresholds, the cushion launcher (fast trigger, landing-zone check, cushion travel), the sideways
  fall and its impact mark, and the timeline in stage 11 (cue before the onset mark by construction).

## 4. Placeholders (TBD)

- Ablation rows waist + camera (GBM), + insoles, + EEG. No public recording used here pairs those sensors with falls. Revision 2.1 cites UP-Fall (belt sensor plus cameras) for the camera row; it was not fetched in this build.
- Lead time before the first visible loss of balance, for every row. No dataset has hand-marked onsets. SisFall
  uses an automatic impact marker. UR Fall's "transition" label turned out to be a fixed 30-frame window ending at
  impact (`results.json` → `urfall.onset_to_impact`), so it is a proxy too.
- The false-alarm target (1 per hour) is a placeholder. The proposal does not give one. Also our own choices, marked as placeholders in `config/train.json` → `decision.choices_not_in_proposal` and on stage 8:
  Monitor at 10x the target rate, Act at 0.25x, "sustained" = 2 consecutive updates, "motion instability" = gyro speed above
  the 99th percentile of training everyday windows. On SisFall that gate came out at about 700 deg/s (`thresholds.json` →
  `instability_gyro_dps`), because SisFall's everyday activities include jogging, so the Act level almost never fires on
  recorded data. The gate needs recalibrating on older adults' own everyday activity.
- Insole sampling rate (100 Hz) is assumed.
- Team names and roles are placeholders (`deliverables.json`).
- Robot prototype and launcher: not built. Deployment time, latch delay, cushion coverage and impact attenuation
  are bench tests still to run (weighted dummy, drop rig, no people near the launcher). The scene uses the
  PLACEHOLDERS in `config/launcher.json`. With them, the simulated fall's cushion is in place after the impact mark
  (`sim_fall.json` → `robot.launcher.margin_s`); the trigger-to-impact budget is `robot.launcher.budget_s`.
- Fast-trigger thresholds (roll rate, hold, camera sideways lean): placeholders, set by hand before the scenarios
  were run and not tuned on them; the proposal tunes them on the validation group. False launches per hour on
  recorded data: TBD (SisFall has no camera).
- Fall side (left vs right): not labelled in public data; it needs the team's own direction labels.
- Studies with older adults: future work, only after the applicable review and consent (revision 2.1 has no
  human trials).

## 5. Conflicts and how each was handled

(a) **Act response.** The spec's Act level moves the base and extends the arm; the demo keeps the base parked.
The demo follows the narrative. At Act the robot holds position, which for a parked base means it stays
where it is. Base speed is 0 in every simulated frame, and a numeric check verifies it. The arm stays folded,
and an extended arm appears only in an inset labelled as future work, tested separately with a weighted
dummy.

(b) **Caregiver alert.** The spec's alert includes a clip; the narrative sends only time and a check-in request.
The narrative wins. The caregiver card shows only the time and a check-in request, says "No video or EEG
sent", and no clip is drawn anywhere.

(c) **No measured results, real errors or EEG dataset in the proposal.**
- Results come from public datasets run on the cluster, with every limit labelled.
- EEG preprocessing is shown on real AF7/AF8 recordings (EEGMMIDB), with a note that these are not fall data.
- The + EEG row stays TBD until volunteer recordings exist.
- Real errors come from this project's own runs: failed job 109480, the UR Fall label finding, the alignment
  sign error, the simulator walking jolt, the dropped upload, and the test-set trials the model got wrong.

(d) **Arrow reachability.** Arrow was reachable, so no stage is simulated for lack of compute. The simulated
stages are simulated because no recording with those sensors exists. Arrow did not download anything itself
(outbound connection tests from the cluster are not allowed). Datasets were fetched on the laptop,
uploaded in 8 MB checksummed parts, and deleted locally.

(e) **Revision 2.1 (cushion launch, fast trigger).** The user moved the proposal to revision 2.1 and asked for
the walkthrough to follow it. The robot stage, timeline, safety, thresholds, question and finished stages and
both videos now show the launcher. What changed and what was kept:
- The robot is parked in front of the chair (2.8 m, beyond a forward fall), with two front-corner bays. The
  revision 1 scene's long forward walk would have gone through it, so the simulated walk is now three short steps.
- A third scenario, a simulated sideways fall, shows a launch. The unsteady rise arms the launcher but recovers
  without a launch. The fast-trigger thresholds were set before the scenarios ran; the outcome is reported as is.
- The support arm still never moves and appears only in the labelled future inset, as the original brief requires.
  Act no longer means "hold position": per revision 2.1 it is logged and counts toward the caregiver rule.
- The caregiver message still carries only the time and a check-in request. The simulated fall now triggers it
  (full-design rule: detected fall).
- Credits stay CDC, SisFall, UR Fall and UMAFall, the sources actually used. Revision 2.1 cites UP-Fall, which
  this build did not use.

(f) **Data published in this repository.** The compute node name was removed from the three committed run
manifests (`hardware.node` reads "withheld"). Future runs no longer record it.

(g) **Git history.** The repository has no remote. The early commits that recorded the compute node's name were
rewritten so no commit contains it; the file contents of the latest commit did not change.
Rewriting changed the hashes of commits made after the first run outputs were added. The full run's manifest
(`viewer/data/real/manifest.json`, job 109755) records commit `81441a0`, which is now `423c303` in this
repository; the two have identical file trees (checked with `git diff` against a pre-rewrite backup). The
preprocessing and smoke manifests record `625eb39` and `1f745d0`, which were not rewritten.
