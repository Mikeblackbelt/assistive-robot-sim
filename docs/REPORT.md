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
| 109755 | training + evaluation, full re-run after the UR Fall denominator fix (baseline results shown) | COMPLETED | 00:01:36 |
| 109765 | v2, small run | COMPLETED | 00:02:21 |
| 109766 | v2, full (threshold-search bug, superseded) | COMPLETED | 00:14:48 |
| 109767 | v2, full re-run (v2 results shown) | COMPLETED | 00:08:35 |
| 109836 | v3, small run (no test or UMAFall scoring) | COMPLETED | 00:03:08 |
| 109837 | v3, full (v3 results shown) | COMPLETED | 00:19:22 |
| 109842 | UP-Fall, small run (held-out participants never scored) | COMPLETED | 00:01:49 |
| 109843 | UP-Fall, full, leave-one-participant-out | COMPLETED | 00:17:11 |
| 109844 | v3 part G, UP-Fall direction | COMPLETED | 00:00:52 |
| 109870 | v4 SisFall, small run (no test or UMAFall scoring) | COMPLETED | 00:00:21 |
| 109871 | v4 UP-Fall, small run (held-out participants never scored) | COMPLETED | 00:09:03 |
| 109872 | v4 SisFall, full (D4, E4, F4) | COMPLETED | 00:12:11 |
| 109873 | v4 UP-Fall, full (U1, U2) | COMPLETED | 01:29:47 |
| 109931 | v5, small run (failed: no trigger moments at smoke caps; fixed in 949b421) | FAILED | 00:00:42 |
| 109932 | v5, full (cancelled: its smoke dependency had failed) | CANCELLED | |
| 109933 | v5, small run (test participants dropped from the sample list) | COMPLETED | 00:00:28 |
| 109934 | v5, full (direction at the deployed trigger's moments) | COMPLETED | 00:07:23 |

Source: `sacct --parsable2` output (`runs/sacct_jobs.txt` on the cluster), converted to `viewer/data/real/jobs.json` by `scripts/jobs_from_sacct.py`. The SisFall, direction and UMAFall results of 109755 are identical to 109484 (fixed seed). Commits are recorded in each
`manifest.json`.

Cluster storage: scratch holds `data/` (1.2 GB: raw archives and their unpacked copies), `runs/` (10 MB),
`venv/` and `code/`. Scratch is purged after about 10 days. Every run output the viewer uses is
already copied into this repository under `viewer/data/real/`.

## 2b. Checks run

- `tests/test_core.py`: 9/9 pass on the laptop and on the cluster (before the v2 jobs).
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

## 6. v2: pre-registered improvements (jobs 109765–109767)

The plan, `config/train_v2.json`, was committed before any v2 model was fitted. Every choice was made on the 29
non-test participants with participant-grouped cross-validation. The choices covered model settings, boosting
rounds, thresholds and the Act gate. The test participants are the same 9 people as in the baseline.
Files: `viewer/data/real/v2/`. Shown on stage 9 below the frozen baseline table, which is unchanged so the
videos still match.

**Alert model (same windows, labels, sustain and 1/h placeholder target as the baseline)**

| | falls caught [95% CI] | near-falls | false prompts/h [95% CI] | cue − impact marker, median (before / after) | AUROC (window) |
|---|---|---|---|---|---|
| Baseline, run 109755 | 96.4% [94.3%, 97.8%] | 80.0% | 2.11 [0.78, 4.60] | +1.31 s (10 / 422) | 0.971 |
| v2, run 109767 | 96.4% [94.3%, 97.8%] | 86.7% | 2.11 [0.78, 4.60] | +0.99 s (27 / 405) | 0.990 |

- **What v2 changed:** base + change-since-previous-window features, learning rate 0.05, and 536 boosting rounds
  chosen by cross-validated log loss. The baseline's 600-round cap had been reached; v2's was not.
- **Better:** window AUROC, near-falls and cue timing.
- **Unchanged:** false prompts on test, still 6 in 2.84 h.
- **Out of fold** (non-test participants, where the thresholds were set): 0.99/h.
- **Why the test gap can't be closed:** both 95% intervals include the 1/h target. The test set has under 3 h of
  everyday activity, so it cannot tell 2/h from 1/h. That gap is noise at this sample size, not something a
  model change can fix.

**Pre-impact triggers (new; waist only, no camera gate, decisions every 0.1 s)**

| | test falls triggered before the impact marker [95% CI] | median lead (IQR) | lead ≥ 0.2 s / ≥ 0.5 s | false triggers/h [95% CI] |
|---|---|---|---|---|
| Pre-impact model | 60.3% [55.7%, 64.7%] of 448 | 0.17 s (0.09–0.26) | 24.3% / 2.2% | 0.00 [0.00, 1.15] (0 in 3.22 h) |
| Tilt-rate rule (revision 2.1's trigger without the camera) | 0.0% | none | 0.0% / 0.0% | 2.17 [0.87, 4.48] |

- **Pre-impact model:** it gives a real but short head start before the automatic impact marker. Near-falls
  triggered it in 0.0% of trials, and lateral falls before impact in
  61.7% (median 0.17 s).
- **Tilt-rate rule:** on the waist alone it is useless at this false-trigger rate. That supports revision 2.1's
  camera gate.
- **For the launcher:** only 2.2% of falls gave at least 0.5 s, so latch + deployment
  must be far below the 0.5 s placeholder.
- **Caveats:** SisFall falls are young adults falling onto mats, and the marker is an automatic proxy.

**Disclosures**
- The test participants were scored by the baseline runs before v2 existed. The v2 small run (109765) also scored
  them as a pipeline check; none of its numbers fed any choice.
- **Run 109766 had a bug** in the trigger threshold search: too coarse a grid. Its pre-impact model chose a
  threshold that caught 1.1% of test falls. The bug was found from the non-test tuning
  curve (a jump from 0 to more than 4 false triggers/h between neighbouring candidates). The search was refined
  with the rule unchanged and re-run as 109767, so parts B and C scored the test participants twice. The first
  run's file is kept as `superseded_109766_results_v2.json`, and the error is logged in `errors_log.json`.

## 7. v3: signed waist features (job 109837)

Pre-registered in `config/train_v3.json` before fitting (commit 2de2e24); smoke run 109836 scored no test participant.
- **Why:** the baseline and v2 direction models only saw orientation-free features (|a|, |w|, size of the tilt
  change), which cannot tell which way the trunk moves. `scripts/prep_v3.py` adds signed features along each
  sensor axis.
- **What was chosen on the non-test participants:** direction model with base + signed features; pre-impact model
  with v2 + signed features (grouped-CV log loss). Results: `viewer/data/real/v3/results_v3.json`; every number is
  quoted in `docs/latex/report.tex` through `docs/latex/numbers.tex` (generated by `scripts/make_numbers.py`).
- **Direction** is scored at fixed offsets before the impact marker, at the moment the pre-impact trigger fires,
  within UMAFall (leave-one-participant-out, its own axes) and within UP-Fall (job 109844). Left vs right stays TBD.
- **Compute cost** is timed on one cluster CPU thread (not robot hardware).
- **Test-set history:** the 9 SisFall test participants have now been scored by the baseline, v2 and v3 runs.

## 8. UP-Fall (jobs 109842 smoke, 109843 full)

Fetched incrementally on the PC (`scripts/fetch_upfall.py`): 558 of 561 trials; the 3 missing ones are listed as
missing in the dataset paper. Raw files were deleted after compaction; SHA-256 of every raw file is in the local
fetch manifest. The published camera "20x20 optical-flow grid" held one value per camera in every frame fetched
(0 exceptions), so the camera row uses one motion value per camera (errors log: upfall-camera-grid).
Results: `viewer/data/real/upfall/`; direction (job 109844): `viewer/data/real/v3/results_v3_upfall.json`.
Disclosures: the pre-registered 400-round cap was reached in 14 of 17 outer folds of the waist-only row and in all 17 of the camera-only row (the waist + camera row stopped earlier), so those two rows may be slightly under-fitted; the cap was not raised within that run (v4, section 10, raised it under a new pre-registration). On UP-Fall most cues still come after the impact marker (see the report's UP-Fall table).

## 9. Design revision 3: staged cushions

`scripts/design_r3.py` compares the revision 2.1 launch time (latch + deployment, PLACEHOLDERS) with the recorded
head starts of the pre-impact model (`docs/design/r3_timing.json`). Too few falls would be covered in time, so
revision 3 moves the cushions beside the chair before the person stands (slow motorised carts; nothing moves at
fall time). Blueprint: `docs/design/blueprint_r3.svg` and `docs/latex/blueprint_r3.tex`, generated from
`config/design_r3.json`. The simulator (`src/arsim/staging.py`, revision 3 checks in `sim_checks.json`), the 3D
scene and the viewer now show revision 3; the videos are re-rendered for revision 3 (the revision 2.1 renders are
kept locally as `video/out/rev21_*`).

## 10. v4: context features; fuller UP-Fall models and a UP-Fall pre-impact trigger (jobs 109870–109873)

Pre-registered in `config/train_v4.json` before any fit (commit dcb07c0); smoke runs 109870 and 109871 scored no
held-out participant. Results: `viewer/data/real/v4/` (`results_v4.json`, `results_v4_upfall.json`); numbers are
quoted in the LaTeX documents through `numbers.tex`.
- **SisFall (D4, E4, F4):** each window also gets the change of every feature since the window ending one second
  earlier ("context"). Grouped CV on the non-test participants chose context for both the direction and the
  pre-impact model; the v3 feature set stayed in both grids, and its v4 refit reproduces the v3 test numbers
  exactly (same seed and data). The pre-impact gain also shows out of fold on the non-test participants.
  Direction improved slightly from half a second out, not at one second (61% vs 62%). At the moment the trigger
  fires it was 84% for v4 against 88% for v3, with lower lateral precision; the v4 trigger fires earlier and on
  more falls, and the direction model also changed, so the drop is not attributed to timing alone.
- **UP-Fall (U1, U2):** the waist rows gained the signed and pre-impact features and a 2000-round cap; both were
  changed together, so their separate shares are unknown (most outer folds stopped well below the new cap,
  which suggests the features did most of the work). U2 adds a pre-impact trigger trained as on SisFall.
  UP-Fall participants had been scored before (issue #3); v4 was pre-registered to be reported whatever its result.
- **Caught before running:** the v2 context helper would have produced all-zero context at a 0.1 s hop
  (errors log: v4-context-lag).
- **Test-set history:** the 9 SisFall test participants have now been scored by the baseline, v2, v3 and v4 runs.
- **Design check:** `scripts/design_r3.py` now uses the v4 head starts; the revision 2.1 launch would still be in time
  for 73 of 448 falls with the placeholder latch and deployment times, so the revision 3 decision stands until the
  bench test measures those times (a faster mechanism would cover more falls).

## 11. v5: direction measured where the trigger fires (jobs 109931–109934)

Pre-registered in `config/train_v5.json` before any fit (commit a7c75ff). Results: `viewer/data/real/v5/`.
- **Reproduction guard passed:** the refitted v3 and v4 pre-impact models reproduced their recorded test counts
  exactly, so every candidate is scored at the same moments (where the v4 trigger fires).
- **The v3 vs v4 'drop' was mostly the moment:** at the v4 trigger moments the v3 direction model scores 85.0% and
  the v4 model 83.6%; at the v3 trigger moments both score 88%.
- **Adopted: D** (average of the 1D network C and trees trained on the last 0.6 s, B3). Out of fold 86.6% vs 84.5%
  for the better of the v3/v4 models (margin 2 points, just met). Test 85.8%; paired difference +2.3 points
  [+0.9, +3.6] vs the v4 model, +0.8 [−0.6, +2.7] vs the v3 model (not significant).
- **Leakage check:** an activity-only baseline scores 48% at the trigger, the same as the majority, so the models
  read the fall. Getting up from a chair (n 59) is the weakest group (71%).
- **Trade-off:** trained on the last 0.6 s, D is worse one second before impact (57%), when no trigger fires.
- **Environment:** the network ran CPU-only in the cluster's second Python environment (PyTorch); everything
  else in the project environment.

## 12. Revision 3 videos (rendered on a cloud VM)

Both cuts were rebuilt for revision 3 (`video/storyboard.json`, `video/captions.json`, `video/video.js`, the math layer
`video/math-panels.js` with the formula manifest `docs/video_math.json`) and rendered on a throwaway Compute Engine VM
(`scripts/gcp/`: Debian 12, Chrome with SwiftShader, 4 parallel workers, 42 chunks of 150 frames, joined without
re-encoding). The VM ran with no service account, a 3 h stop limit, and was deleted after the files were copied back.
The first attempt failed at setup (Debian already has a `render` group; the render user is now `ssrender`).
- `hero_2m30.mp4`: 1920x1080, 30 fps, 4500 frames, 150.000 s; `cut_60s.mp4`: 1920x1080, 30 fps, 1800 frames, 60.000 s
  (ffprobe on the VM and again locally). Text uses the vendored font on every machine; check stills rendered on the VM
  matched the local ones.
- The revision 2.1 renders are kept locally as `video/out/rev21_*`; neither set is committed (`video/out/` is ignored).
- Published with the viewer at https://steady-step-sim.netlify.app (stage 14).
