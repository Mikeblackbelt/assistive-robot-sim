# Steady Step — presentation notes (pitch, judge Q&A, key numbers, backup slides)

Every number here is taken from docs/latex/numbers.tex (generated from the result files) or the config files, and was checked against them. Results are preliminary (public datasets and simulation); the hardware is proposed and not built.

---

## 1. 3-Minute Spoken Pitch Script (~452 words)

One in four U.S. adults aged 65 and older reports a fall every year. Getting out of a chair is especially tricky: every rise begins with a deliberate forward lean, so a simple threshold interrupts ordinary standing, while detecting a fall after impact is too late to help.

That is why we are proposing Steady Step: a parked assistive robot that places protection in position before a fall happens, without ever trying to catch the person. When assist mode is on and a depth camera sees the person seated, two slow motorized carts roll along side lanes and unfold sealed, low-pressure floor cushions beside the chair in about 12.6 seconds—before the person stands. Once they rise, nothing moves at fall time. Instead, a 200-hertz waist motion sensor and 30-frame-per-second camera watch for a developing fall, deliver a spoken warning, and send a caregiver check-in request containing only the timestamp—no video or EEG.

Because the physical robot is proposed and not built yet, all our preliminary results come from public datasets and simulations—nothing has been tested on people. On held-out SisFall participants, our waist-only pre-impact trigger warns before the automatic impact marker in 91.5% of 448 falls, with a median head start of 0.33 seconds and just 2 false triggers in 3.22 hours of everyday activity. At the exact moment that trigger fires, our combined neural-network and tree model predicts whether the fall is forward, backward, or sideways with 85.8% accuracy, far above the 48% baseline for guessing the most common direction or prior activity. And on UP-Fall, combining the waist sensor with even a single motion value per camera achieved 89.8% fall detection at 0.77 false prompts per hour, and 63.9% pre-impact warnings.

Those tight head starts explain why we replaced an earlier reactive sled: at a placeholder 0.52 seconds, a triggered launch would reach only 16.3% of falls in time, whereas staged cushions are already beside the chair, so nothing has to race a sideways fall to the floor. Our proposal will also test two alternatives on the bench. First, a wearable hip airbag belt paired over Bluetooth that decides locally so the 40-millisecond radio link never delays inflation—inflating in time for 68% to 86% of falls in simulation. Second, a projectile-launched cushion: in our physics simulation with air drag under a 60-joule landing-energy cap, the optimal launch angle is minus 4.5 degrees at 44 kilometers per hour, reaching 58% of falls in 0.26 seconds, while a machine-learning controller matches that angle within 0.32 degrees in 88 microseconds.

Next, we will build the prototype and run weighted-dummy drop tests, obstacle-stop checks, blind-labeled team mat recordings for left-versus-right direction, and pre-registered pass-fail decision rules on coverage, false alarms, and safety before selecting our final system. Thank you.

---

## 2. Likely Judge Questions (15 Questions & Answers)

1. **You ran multiple model versions (v1 through v5) on the same 9 held-out SisFall test participants. Didn't you overfit to your test set?**
   Our data split is strictly by participant (29 non-test participants vs. 9 test participants), and every feature set, boosting-round count, and threshold was selected via participant-grouped cross-validation on the 29 non-test participants and pre-registered in `config/` before fitting. Out-of-fold non-test performance improved alongside test performance—for instance, v4 pre-impact warnings rose from 81.6% (v3) to 91.5% out-of-fold at 0.97 false triggers per hour—showing the gain was not a test-set accident. We also keep a full disclosure log of every test-set run, including an earlier threshold-grid bug (job 109766), in `docs/REPORT.md`.

2. **Could your direction classifier just be recognizing the activity before the fall rather than reading the fall itself?**
   We checked for that leakage directly because each SisFall fall code has a single direction. A baseline that predicts the most common direction of the pre-fall activity scores 48% at the v4 trigger moment—identical to always guessing the majority class (48%)—whereas our adopted v5 ensemble scores 85.8% [81.8%, 90.5%] overall and 71% specifically on chair-rise falls (where activity-only scores 49%). Adding signed waist-axis features in v3 is what drove that jump, lifting 1-second-before-impact accuracy from 48% (orientation-free features) to 62%.

3. **Why test on public datasets of young adults falling onto mats instead of older adults?**
   We treat public-dataset results strictly as preliminary feasibility, never as proof of clinical performance with older adults. SisFall does include everyday activities from older adults alongside young-adult mat falls, and UP-Fall records 17 young adults; in fact, our 99th-percentile motion-instability gate calibrated on SisFall reached about 750 deg/s because of young-adult jogging, and moving our Alert model directly to UMAFall jumped false prompts to 33 per hour. Our proposal explicitly requires recalibrating thresholds on older-adult everyday activity, and any future study with older adults would require ethics review and informed consent.

4. **SisFall does not mark when a fall visibly begins. How valid is your "before impact" timing?**
   In SisFall, timing is measured relative to an automatic impact marker (the peak deviation of $|a|$ from 1 g), which is a proxy rather than a human-annotated onset; even UR Fall's published "transition" label turned out to be a fixed 30-frame window ending at impact. On UP-Fall, where onset is annotated, onset-to-impact spans a median of 0.92 s (0.78 s for sideways falls, 10th percentile 0.54 s). To establish true visual onset timing, two team members will independently label first visible loss of balance, first impact, and direction using a blind labeling tool that hides all model outputs, resolving disagreements before seeing predictions.

5. **Your model only classifies forward, backward, and sideways. How do you distinguish left from right?**
   None of the public datasets we used label left versus right falls separately, so our current model predicts lateral falls as one class—achieving 83% precision and 78% recall at the v4 trigger. In our primary revision 3 design, cushions are staged on both sides of the chair ($y = \pm 0.40$ to $\pm 1.70$ m), so the hardware protects either side without needing a left/right decision at fall time. To train and evaluate left-versus-right prediction for directional cues and any launched alternative, our team will record supervised mat falls with explicit left and right labels.

6. **On UP-Fall, why did you only use one motion value per camera?**
   When we fetched UP-Fall, its published "20×20 optical-flow grid" contained the exact same single value in all 400 cells of every frame. Even with just that single scalar per camera, adding camera data to the waist sensor improved v4 Alert detection from 83.9% (0.51 false prompts/h) to 89.8% (0.77/h) and pre-impact warnings from 60.8% (0.20 s lead) to 63.9% (0.23 s lead). Our prototype's 30 fps depth camera tracks full body keypoints, which will give our models far richer trunk and hip kinematics.

7. **Why switch to staged floor cushions instead of launching a cushion when a fall is detected?**
   Falls happen too fast to win a race at fall time: our v4 trigger gives a median 0.33 s head start (67.2% $\ge 0.2$ s), so a placeholder 0.52 s reactive sled would reach only 73 of 448 falls (16.3%). Covering 50% of falls would require total latch-plus-deployment time under 0.31 s, and in our projectile simulation reaching 75% of falls requires firing a 1.0 kg cushion at 92 km/h (324 J)—far too energetic near a falling person. Staging low-pressure cushions while the person is seated (~12.6 s) ensures nothing moves at fall time, so timing never decides whether a sideways fall lands on a cushion.

8. **Why not just build the wearable hip airbag belt instead of a parked robot with floor carts?**
   The hip airbag belt is a promising second approach: deciding locally on the belt removes the 40 ms Bluetooth link from the trigger path and inflates in time for 68% to 86% of falls in simulation (at placeholder 0.20 s to 0.08 s inflation times) without needing to aim. However, a wearable belt depends on the user wearing, charging, and maintaining cartridges, and an unwanted false inflation poses a direct startle or physical risk on the body. By benchmarking both on the bench and in replay, we can directly compare measured inflation speed and false-inflation rates against staged cushions that require nothing worn on the hips to deploy.

9. **Your Alert target is 1 false prompt per hour, yet you reported 2.11 per hour on test. Isn't that too many false alarms?**
   The 2.11/h rate reflects 6 false prompts in 2.84 hours of SisFall test activity, giving a 95% confidence interval of [0.78, 4.60]/h that includes our 1/h placeholder target, while out-of-fold validation rate was 0.99/h. More importantly, our v4 pre-impact trigger produced only 2 false triggers in 3.22 hours (95% CI [0.08, 2.24]/h), and in revision 3 a false trigger only emits a spoken cue without deploying any hardware. For the airbag belt, false inflations per hour will be measured in replay and must meet a pre-registered limit before anyone wears it.

10. **Won't leaving 8 cm cushions beside the chair create a trip hazard or cause carts to hit someone?**
    That is the main hazard introduced by staging, so we mitigate it in both geometry and controls. Carts travel slowly at 0.25 m/s in side lanes ($|y| \approx 0.6\text{--}0.75$ m) outside the front walking path, unfold low-pressure three-panel cushions (1.0 × 1.3 × 0.08 m) in 1.5 s with bevelled high-contrast edges, and use no springs or pyrotechnics. Hardware e-stop and assist-mode relays cut motor power independently of software, bump strips and camera proximity (<0.5 m) halt the carts on any obstacle, and we will test step-over height and mannequin path-stops on the bench.

11. **Have you tested any hardware on people, or do you plan to fire the projectile launcher near volunteers?**
    No hardware has been built or tested on people, and our proposal forbids testing robot carts, drop rigs, or launchers with people present. Staging accuracy, dummy impact attenuation, and path-stop checks will use a weighted dummy and mannequin on a marked floor grid under adult-sponsor supervision, and the projectile launcher will only ever be fired on an empty floor toward a dummy. Team members will only record supervised mat falls for left/right labeling, and any future testing with older adults requires formal ethics approval and consent.

12. **Which numbers in your presentation are real measurements versus simulations or placeholders?**
    We strictly label every value: fall detection (96.4%), pre-impact warning (91.5%, 0.33 s lead), direction accuracy (85.8%), UP-Fall camera gains (89.8%), and CPU timings (3.47–4.55 ms) are **RECORDED** on public datasets. By contrast, all robot dimensions and staging times (12.6 s), airbag inflation sweeps (0.08–0.20 s), and projectile figures (1.0 kg, 0.02 s latch, 60 J limit, $-4.5^\circ$ optimum, 88 µs surrogate) are **DESIGN** targets, **SIMULATED** physics, or **PLACEHOLDER** inputs because no hardware exists yet. Bench tests will replace those placeholders with measured data before any final decision.

13. **How did you pick the projectile launch angle, and what limits it?**
    We integrated quadratic air drag (1 ms RK4 steps) across 223 feasible angles (constrained to $\le 90$ km/h launch speed, $\le 1$ m apex, and $\le 60$ J landing energy) to maximize arrival-in-time share times hit probability under placeholder launcher errors ($1^\circ$ angle/azimuth, 3% speed). Speed dominates arc: a flat $-4.5^\circ$ shot at 44 km/h lands in 0.26 s (58% coverage, 99.8% hit probability, 58 J), whereas a $25.5^\circ$ lob takes 0.62 s (9% coverage) and raising the cap to 150 J reaches 70% at $-7.2^\circ$. A gradient-boosted surrogate trained on 3,000 simulated situations matched the optimizer within 0.32° MAE on 750 new cases (2 cm median miss, 100% within cushion, 88 µs), though bench tests must measure real energy and scatter.

14. **Isn't a robot with depth cameras, neural networks, and motorized carts too complex or computationally expensive?**
    On the compute side, our models are tiny and fast: on a single CPU thread, computing window features takes 3.47 ms, the pre-impact trees take 4.21 ms (1,759 KB), and the v5 1D CNN takes 0.35 ms (128 KB, 32,739 parameters), so running 10 times per second uses a small fraction of one core. Mechanically, revision 3 eliminates the robot's drive motors (staying parked), avoids any catching arm, and replaces high-speed launchers or gas inflators with two slow 0.25 m/s hub-motor carts. Because the physical prototype has not been built yet, we do not have a measured bill-of-materials cost yet and will track hardware cost as part of the build.

15. **How do you protect the privacy of someone using a camera-equipped robot in their home?**
    All camera keypoint tracking and model inference run strictly locally on the onboard computer, so raw video, depth frames, and motion streams never leave the robot. When a fall is detected, the caregiver message sends only the event timestamp and a request to check in—no video clips or EEG data are ever sent or stored for transmission. Similarly, the Bluetooth Low Energy link to the optional airbag belt carries only arm/disarm state, event logs, and battery or cartridge status.

---

## 3. Numbers to Remember (12 Key Figures)

1. **91.5%** (`[88.6%, 93.8%]` of 448 SisFall test falls) — Share of falls where the v4 pre-impact trigger warns before the automatic impact marker.
2. **0.33 s** (`67.2%` $\ge 0.2$ s) — Median head start before impact given by the v4 pre-impact trigger.
3. **2 in 3.22 h** (`[0.08, 2.24]` /h) — False-trigger count of the v4 pre-impact model during everyday activity.
4. **85.8%** (`[81.8%, 90.5%]` vs. `48%` baseline) — Forward/backward/lateral direction accuracy at the v4 trigger moment (v5 ensemble; `83%` lateral precision, `78%` recall).
5. **96.4% at 2.11/h** (`0.990` AUROC) — Waist-only v2 Alert fall-detection sensitivity and SisFall test false-prompt rate (`0.99/h` out-of-fold vs. `1/h` placeholder target).
6. **89.8% at 0.77/h** (`0.994` AUROC) — UP-Fall v4 waist + camera Alert detection (`63.9%` pre-impact warnings at `0.23 s` median lead), even with one motion value per camera.
7. **12.6 s** (DESIGN) — Target staging time for the two `0.25 m/s` carts to park and unfold `1.0 × 1.3 × 0.08 m` low-pressure cushions while seated.
8. **16.3%** (`73` of `448` falls) — Share of falls a `0.52 s` placeholder reactive sled launch would reach in time, explaining the switch to staged cushions (no fall-time race).
9. **86% / 68%** (PLACEHOLDER inflation) — Simulated share of falls a local-trigger hip airbag belt inflates in time for at `0.08 s` vs. `0.20 s` inflation (dropping to `81% / 63%` with `+40 ms` BLE delay).
10. **−4.5° at 44 km/h (58% in 0.26 s)** — Simulated optimal projectile launch angle and speed under a `60 J` landing-energy cap (`99.8%` hit probability; `75%` coverage requires `92 km/h` / `324 J`).
11. **0.32° MAE / 88 µs** (`2 cm` median miss) — Error and runtime of the learned projectile controller across `750` new simulated situations (`100%` within cushion footprint).
12. **0.35 ms / 128 KB** (`3.47–4.55 ms` features/trees) — Single-thread CPU inference time and size of the v5 1D CNN, proving ample onboard compute headroom.

---

## 4. 6-Slide Backup Deck Outline

### Slide 1: The Problem & Why Timing Dictates Design
* 1 in 4 U.S. adults aged 65+ reports a fall each year; chair rises begin with a forward lean that triggers naive rules (31.2% sensitivity at 6.34/h).
* UP-Fall annotated falls have a median onset-to-impact time of only 0.92 s (0.78 s sideways, 10th percentile 0.54 s).
* A placeholder 0.52 s reactive floor launch reaches only 16.3% (73/448) of SisFall falls in time; covering 50% requires $\le 0.31$ s.

### Slide 2: Steady Step Revision 3 — Staged Floor Cushions
* Parked robot base (2.8 m ahead, disabled drive motors) with 200 Hz waist IMU, 30 fps depth camera, and local onboard compute.
* Two slow 0.25 m/s carts stage 1.0 × 1.3 × 0.08 m sealed low-pressure cushions beside the chair in ~12.6 s while seated—nothing moves at fall time.
* Hardware e-stop, assist-mode relay, bump strips, and <0.5 m camera path-stops guard against contact; caregiver alerts send time + check-in request only (no video/EEG).

### Slide 3: Preliminary Fall & Pre-Impact Results (Public Data)
* SisFall Alert v2 (9 held-out participants): 96.4% falls caught, 0.990 AUROC, 2.11/h test false prompts (0.99/h out-of-fold).
* SisFall Pre-impact v4 (448 falls): 91.5% warned before automatic impact marker, 0.33 s median head start, 2 false triggers in 3.22 h.
* UP-Fall v4 (17 participants, LOPO): waist + camera reached 89.8% detection at 0.77/h and 63.9% pre-impact warnings (0.23 s lead) with just 1 scalar/camera.

### Slide 4: Fall Direction Prediction & Compute Budget
* Signed axis features unlock direction: v5 ensemble (1D CNN + trees on last 0.6 s) scores 85.8% at v4 trigger vs. 48% majority and 48% activity-only baselines.
* Sideways falls (protected by staged cushions) achieve 83% precision and 78% recall; chair-rise falls score 71% (n=59, weakest group).
* Ample compute headroom on 1 CPU thread: 3.47 ms features, 4.21 ms pre-impact trees (1,759 KB), and 0.35 ms for the 128 KB v5 1D CNN.

### Slide 5: Alternatives Under Study (Simulation & Config)
* **Wearable hip airbag belt:** decides locally (avoiding 40 ms BLE delay) inflating in time for 86% (0.08 s) or 68% (0.20 s) of falls; BLE carries arming, status, and logs only.
* **Projectile launch (RK4 drag sim):** across 223 angles under a 60 J landing-energy cap, $-4.5^\circ$ at 44 km/h covers 58% in 0.26 s (99.8% hit); 75% requires 92 km/h (324 J).
* **Learned projectile controller:** trained on 3,000 simulated cases, matches optimal angle within 0.32° MAE on 750 new cases (2 cm median miss, 100% on cushion, 88 µs).

### Slide 6: Proposed Bench Tests, Labeling & Decision Rules
* **Blind labeling & team mat falls:** two raters mark onset, impact, and direction blind to models; supervised mat recordings add left-vs-right labels.
* **Hardware bench tests (no people):** dummy-only drop rigs for impact attenuation, floor-grid staging, mannequin path-stops, belt inflation/false-trigger replay, and empty-floor launcher energy tests.
* **Pre-registered decision gates:** numerical thresholds for landing-zone coverage, pre-rise completion, safety stops, false alarms, and launcher energy fixed before test evaluation.
