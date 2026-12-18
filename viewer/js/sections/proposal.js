// "The proposal": a readable summary of docs/latex/proposal.tex (revision 3), with its preliminary findings
// shown as live numbers read from the result files, the blueprint, the three protection approaches the
// proposal will test, links to the PDFs, and a version timeline built from the result files.
// No result is typed here: every number comes from viewer/data/ or ../docs/ / ../config/ at runtime.
import { el, C, fmt, pct, isNum, badge, load } from '../util.js';
import { BarPlot } from '../plot.js';
import { real, panel, stat } from '../stages/common.js';
import { getJSON, TIMING_URL, ALT_URL, ALT_CONFIG_URL, weakestGroup, groupName } from './improvements.js';

const get = (o, ...p) => p.reduce((a, k) => (a == null ? undefined : a[k]), o);
export const PROPOSAL_PDF = '../docs/latex/proposal.pdf';
export const REPORT_PDF = '../docs/latex/report.pdf';
export const BLUEPRINT_SVG = '../docs/design/blueprint_r3.svg';

/** Every number the section shows (null = TBD). Pure, so it can be tested in Node. */
export function proposalModel({ res, v2, v3, v4, u4, v5, up, timing, alt }) {
  const abl = Object.fromEntries((get(res, 'ablation') || []).map((r) => [r.id, r]));
  const d200 = get(res, 'direction', 'sisfall_200hz', '1s_before_impact_marker');
  const P2 = get(v2, 'waist_preimpact'), P3 = get(v3, 'preimpact', 'test'), P4 = get(v4, 'preimpact', 'test');
  const ad = get(v5, 'selection', 'adopted');
  const t4 = ad ? get(v5, 'test', 'by_candidate', ad, 'trig4') : null;
  const b4 = get(v5, 'test', 'baselines', 'trig4');
  const weak = weakestGroup(get(t4, 'by_group'));
  const src = get(timing, 'sources', 'v4') ? 'v4' : get(timing, 'sources', 'v3') ? 'v3' : 'v2';
  const S = get(timing, 'sources', src);
  const chosen = (rows) => Object.values(rows || {}).find((r) => r && r.chosen);
  return {
    nTest: (get(res, 'test_participants') || []).length || null,
    base: { gbmSens: get(abl, 'waist_gbm', 'sensitivity_fall'), thrSens: get(abl, 'waist_threshold', 'sensitivity_fall'), gbmFA: get(abl, 'waist_gbm', 'false_prompts_per_hour'),
      gbmAuroc: get(abl, 'waist_gbm', 'auroc_window'), gbmCue: get(abl, 'waist_gbm', 'cue_minus_impact_marker_s', 'median'), target: get(res, 'fa_target_alert_per_hour'),
      dir1: get(d200, 'accuracy'), dir1Maj: get(d200, 'chance_majority') },
    v2: { auroc: get(v2, 'waist_gbm_v2', 'auroc_window'), pre: get(P2, 'pre_impact_fraction'), n: get(P2, 'n_falls'), ft: get(P2, 'false_triggers'), hours: get(P2, 'monitored_hours_ordinary'), lead: get(P2, 'lead_s', 'median') },
    v3: { pre: get(P3, 'pre_impact_fraction'), n: get(P3, 'n_falls'), lead: get(P3, 'lead_s', 'median'), dirTrig: get(v3, 'direction', 'at_trigger', 'accuracy'),
      dirTrigMaj: get(v3, 'direction', 'at_trigger', 'majority_baseline_accuracy'), dir1: get(chosen(get(v3, 'direction', 'rows')), 'by_offset', '-1.0s', 'accuracy'),
      dir1Maj: get(chosen(get(v3, 'direction', 'rows')), 'by_offset', '-1.0s', 'majority_baseline_accuracy'), features: get(v3, 'direction', 'choice', 'features') },
    v4: { pre: get(P4, 'pre_impact_fraction'), n: get(P4, 'n_falls'), lead: get(P4, 'lead_s', 'median'), atLeast02: get(P4, 'lead_at_least', '0.2'), ft: get(P4, 'false_triggers'),
      hours: get(P4, 'monitored_hours_ordinary'), dirTrig: get(v4, 'direction', 'at_trigger', 'accuracy'), dirTrigMaj: get(v4, 'direction', 'at_trigger', 'majority_baseline_accuracy'),
      upW: get(u4, 'alert_rows', 'waist_v4', 'sensitivity_fall'), upWC: get(u4, 'alert_rows', 'waist_camera_v4', 'sensitivity_fall'),
      upWFA: get(u4, 'alert_rows', 'waist_v4', 'false_prompts_per_hour'), upWCFA: get(u4, 'alert_rows', 'waist_camera_v4', 'false_prompts_per_hour'),
      upPreWC: get(u4, 'preimpact_rows', 'waist_camera', 'pre_impact_fraction') },
    v5: { adopted: ad, avgOf: get(v5, 'candidates', ad, 'average_of'), acc: get(t4, 'accuracy'), n: get(t4, 'n'), maj: get(b4, 'majority'), act: get(b4, 'activity_only'),
      latP: get(t4, 'lateral_precision'), latR: get(t4, 'lateral_recall'), weak, weakAcc: weak ? get(t4, 'by_group', weak, 'accuracy') : null, weakN: weak ? get(t4, 'by_group', weak, 'n') : null },
    onset: get(up, 'onset_to_impact', 'all', 'median'),
    rev21: { total: get(timing, 'rev21', 'total_s'), inTime: get(S, 'rev21_falls_in_time'), n: get(S, 'n_falls'), src },
    stagingS: get(timing, 'rev3', 'staging_s'),
    ceiling: get(alt, 'ceiling_share'),
    air: (() => { const r = (get(alt, 'airbag', 'rows') || []).filter((x) => isNum(x.inflation_s)).sort((x, y) => x.inflation_s - y.inflation_s); return r.length ? { fast: r[0], slow: r[r.length - 1], ble: get(alt, 'airbag', 'ble_latency_s') } : null; })(),
    proj: { half: get(alt, 'projectile', 'needed', '0.5'), threeQ: get(alt, 'projectile', 'needed', '0.75'), dist: get(alt, 'projectile', 'distance_m') },
  };
}

// ------------------------------------------------------------------ DOM helpers
const para = (text) => el('p.ss-p', { text });
const small = (text) => el('p.ss-p.ss-small', { text });
const li = (text) => el('li', { text });
const chip = (label, text) => el('span.ss-chip', badge(label), el('span', { text }));
/** Expandable summary card (native <details>: keyboard and screen-reader friendly). */
function fold(title, lead, open, ...body) {
  return el('details.ss-fold', { open: open || null },
    el('summary', el('span.ss-fold-t', { text: title }), el('span.ss-fold-l', { text: lead })),
    el('div.ss-fold-b', ...body));
}

export async function render(host) {
  const [res, v2, v3, v4, u4, v5, up, timing, alt, altCfg, popt] = await Promise.all([
    load('real/results.json'), real('v2/results_v2.json'), real('v3/results_v3.json'), real('v4/results_v4.json'), real('v4/results_v4_upfall.json'),
    real('v5/results_v5.json'), real('upfall/results_upfall.json'), getJSON(TIMING_URL), getJSON(ALT_URL), getJSON(ALT_CONFIG_URL),
    getJSON('../docs/design/projectile_opt.json')]);
  const ok = (r) => (r && r.label === 'RECORDED' ? r : null);
  const M = proposalModel({ res: ok(res), v2: ok(v2), v3: ok(v3), v4: ok(v4), u4: ok(u4), v5: ok(v5), up: ok(up), timing, alt });

  const sec = el('section.ss-sec#ss-proposal', { 'aria-labelledby': 'ss-proposal-h' });
  sec.append(el('header.ss-head',
    el('div.ss-kicker', { text: 'Engineering research proposal · design revision 3' }),
    el('h2#ss-proposal-h', { text: 'The proposal' }),
    el('p.ss-lede', { text: 'Steady Step: early fall protection from a parked assistive robot. Our preliminary results on public fall recordings already warn before impact in most falls and name the direction of the fall; the robot, the cushion carts, the hip airbag belt and the projectile launcher are the hardware this proposal will build and bench-test. The cards summarise the written proposal; the full text and the technical report are linked here.' }),
    el('div.ss-links',
      el('a.btn.primary', { href: PROPOSAL_PDF, target: '_blank', rel: 'noopener', text: 'Proposal (PDF)' }),
      el('a.btn', { href: REPORT_PDF, target: '_blank', rel: 'noopener', text: 'Technical report (PDF)' }),
      el('a.btn', { href: '../docs/latex/steady_step_proposal.tex', download: 'steady_step_proposal.tex', text: 'Proposal (TeX)' }))));
  host.append(sec);

  // ---------------------------------------------------------------- summary cards
  const cards = el('div.ss-folds');
  sec.append(cards);
  cards.append(
    fold('Rationale and goal', 'warn early, then have protection already in place', true,
      para('Getting out of a chair begins with a deliberate forward lean. A robot that reacts to every lean would interrupt someone each time they stand; one that recognises a fall only after impact has missed its chance to help. The project asks whether a parked assistive robot can recognise a developing fall early, tell which way the person is falling, and make sure a protective surface is already in place when it matters.'),
      para('Goal: a parked robot that places low-pressure cushions on the floor beside the chair before the person stands, keeps them there through the rise, and retracts them once the person has walked away. An earlier version launched a cushion at the moment a fall was detected; the preliminary work showed the warning comes early enough to speak and to log the direction, but racing a cushion across the floor in the last fraction of a second is the wrong job for the hardware. The robot will not catch or hold a person.'),
      para('Staged cushions are the primary design, and we will test them against two alternatives: a wearable hip airbag belt that carries the waist sensor, runs the fall trigger itself and connects to the robot over Bluetooth, and a projectile launch that fires a folded cushion toward the predicted landing zone, examined so far only as a best-case physics simulation and to be tested on the bench.')),
    fold('Research questions', 'three questions, five expectations', true,
      el('ol.ss-list',
        li('Can a waist motion sensor, together with a camera, detect a developing fall and its direction before impact, with few false prompts during ordinary activity?'),
        li('Can cushions staged beside the chair cover the landing points of sideways falls during chair rises without becoming a trip hazard?'),
        li('How do staged cushions, a wearable airbag and a launched cushion compare in the share of falls each could protect in time, and at what cost in false activations and safety?')),
      el('div.ss-sub', { text: 'We expect that' }),
      el('ul.ss-list',
        li('a dedicated pre-impact trigger will warn before impact in most falls;'),
        li('signed motion features will identify the fall direction well above chance at the moment the trigger fires;'),
        li('staged cushions will cover the lateral landing zone in a large majority of staged chair-rise falls;'),
        li('an airbag belt triggered on the body will protect most sideways falls in time;'),
        li('a launched cushion will need launch speeds that are hard to make safe near a person.'))),
    fold('Prototype and materials', 'parked base, waist sensor, depth camera, cushion carts; airbag belt and launcher as alternatives', false,
      para('A parked robot base with its drive motors disabled, a belt-mounted accelerometer and gyroscope, a depth camera tracking body keypoints, and an onboard computer. A speaker and display give spoken warnings, dismiss and help controls, and an assist-mode switch.'),
      para('Two low motorised cushion carts dock beside the base, each carrying a sealed, pre-inflated, low-pressure cushion folded in three panels. When assist mode is on and the camera sees the person seated, each cart drives slowly along a side lane to its spot beside the chair and unfolds its cushion outward with a slow motorised hinge. The carts use no springs, gas inflators or pyrotechnics; the cushions stay at floor level with bevelled, high-contrast edges.'),
      isNum(M.stagingS) ? chip('DESIGN', `staging designed to take about ${fmt(M.stagingS, 1)} s, well before the rise`) : null,
      para('A slower risk model decides when to enter an alert state; a separate pre-impact trigger, evaluated ten times per second, gives the spoken cue and records the predicted direction. Hardware interlocks on the emergency stop and the assist-mode switch cut cart power; the carts stop on contact and whenever the camera sees a person in their path. All processing is local.'),
      para('Wearable hip airbag (second approach): a belt with the same waist sensor, a small processor running the pre-impact trigger, and two folded airbags that inflate over the hips. The belt decides on its own, so no radio link sits between detecting a fall and inflating; over Bluetooth Low Energy the robot arms and disarms it, and the belt reports each trigger, the predicted side and its battery and cartridge status.'),
      para('Projectile launcher (bench study): a launcher at the robot\'s front corner would fire a folded cushion toward the predicted landing zone. It has not been built or tested; the best-case physics simulation sets the targets for its bench tests.')),
    fold('Design and test procedure', 'label, compare, build, replay', false,
      el('ol.ss-steps',
        el('li', el('strong', { text: 'Prepare and label the recordings. ' }), 'UP-Fall (waist sensor and cameras), SisFall (waist sensor, including older adults\' ordinary activities), UR Fall and UMAFall. Two team members mark the first loss of balance, the first impact and the direction blind, with a tool that never shows model output. Splits are by participant.'),
        el('li', el('strong', { text: 'Compare motion-detection models. ' }), 'A waist-acceleration threshold, gradient-boosted trees on waist motion, and the same with camera features, each run in time order on information available at that moment. Thresholds are chosen on validation participants and locked before final testing.'),
        el('li', el('strong', { text: 'Develop the fast trigger and direction predictor. ' }), 'A pre-impact trigger on one-second windows ten times per second; a direction classifier at the moment it fires, compared with always guessing the most common direction and with guessing from the activity before the fall. Team recordings add left/right labels and more chair-rise falls.'),
        el('li', el('strong', { text: 'Build and test the cushion carts. ' }), 'With no people present: staging time and cushion position on a floor grid, weighted-dummy drops onto bare floor and onto the cushion, step-over height and edge visibility, and path-stop checks; the earlier spring-sled launcher is timed for comparison.'),
        el('li', el('strong', { text: 'Test the airbag belt. ' }), 'Trigger-to-full-bag time with a high-speed camera, dummy drops wearing the belt (peak hip acceleration with and without the bag), false inflations per hour when everyday activity is replayed through the belt\'s trigger, and protection with the robot out of Bluetooth range.'),
        el('li', el('strong', { text: 'Bench-test a projectile launcher. ' }), 'On an empty floor: trigger-to-landing time, landing position and orientation on a grid, and impact energy into a weighted dummy in the landing zone (the hazard to a person). It refuses to fire when its path is not clear and is never fired toward a person.'),
        el('li', el('strong', { text: 'Replay the complete system. ' }), 'Ordinary chair rises, staged losses of balance and interrupted camera tracking run through the parked robot, with staging, cue and trigger timestamped so processing delays count against the system.'))),
    fold('Analysis and design decision', 'decided by rules fixed before the test set is scored', false,
      para('Primary measure: the share of staged lateral chair-rise falls whose landing point lies on a staged cushion. For each rise we also record whether staging finished before the person left the seat.'),
      para('Secondary measures: false prompts per hour of ordinary activity, the share of falls warned before impact, direction accuracy against the majority and activity-only baselines, staging time, dummy peak acceleration with and without the cushion, and the trip and path-stop checks, with confidence intervals and repeated trials from the same participant accounted for.'),
      el('div.ss-rule', el('strong', { text: 'Decision rule. ' }), 'Keep the staged-cushion design if the cushions cover the landing point in a predefined minimum share of held-out lateral chair-rise falls, staging finishes before seat-off in every replayed rise, and the carts never move with a person in their path or with assist mode off. The numerical thresholds are fixed before the test set is evaluated. The airbag belt is kept as a second approach if its measured inflation time and false-inflation rate meet thresholds fixed in advance and it still protects with the robot out of range. The projectile launcher is carried forward only if the bench tests show impact energy at the landing zone below a predefined safety limit while reaching a predefined share of falls in time; otherwise it is documented as unsuitable near people. If a condition fails, we document it and fall back to the cue-only design. Even a success would show feasibility under controlled conditions, not injury prevention in real falls.')),
    fold('Risk, privacy and team', 'no people near moving hardware; nothing leaves the robot but a check-in request', false,
      para('Carts, cushions, the belt and the launcher are never tested with people present: impact tests use a weighted dummy and a supervised drop rig. Team recordings of staged falls take place separately on protective mats under adult-sponsor supervision. Drive motors stay disabled; the emergency stop and assist-mode switch cut power independently of the software. The main new hazards are tested directly: a cushion as a trip obstacle, a cart near a seated person, an unwanted airbag inflation (counted in replay and bench tests before anyone wears the belt) and a projectile in flight (only ever fired on an empty floor at a dummy). The belt\'s Bluetooth link is paired to one robot and carries only event data. Any future use around older adults needs further safety evaluation, ethics review and informed consent.'),
      para('All inference stays local, on the robot\'s onboard computer and on the belt. Raw video is never transmitted; a caregiver notification carries only the event time and a request to check in.'),
      para('The student team divides sensor integration, event labelling, model development, cart construction, airbag-belt integration, launcher bench tests and analysis; the adult sponsor reviews the carts and drop rig before bench testing; a design log records every threshold change, mechanical change and unexpected cart movement.')));

  // ---------------------------------------------------------------- three tested approaches
  sec.append(approaches(altCfg, M));

  // ---------------------------------------------------------------- live preliminary findings
  const fp = panel('Preliminary findings (live from the result files)', 'RECORDED');
  fp.classList.add('ss-findings');
  const B = M.base, V4 = M.v4, V5 = M.v5;
  fp.append(small(`Public recordings only, not the prototype. SisFall numbers are on ${fmt(M.nTest, 0)} held-out test participants.`));
  fp.append(el('div.ss-stats',
    stat('Falls detected, waist-only trees', pct(B.gbmSens, 1), `vs ${pct(B.thrSens, 1)} for a waist-acceleration threshold; ${fmt(B.gbmFA, 2)} false prompts / h`, 'RECORDED'),
    stat('Warned before impact (v4 trigger)', pct(V4.pre, 1), `of ${fmt(V4.n, 0)} held-out falls; first trigger (v2): ${pct(M.v2.pre, 1)}`, 'RECORDED'),
    stat('Median head start', isNum(V4.lead) ? `${fmt(V4.lead, 2)} s` : 'TBD', `${pct(V4.atLeast02, 1)} of falls caught at least 0.2 s early`, 'RECORDED'),
    stat('False triggers, ordinary activity', isNum(V4.ft) ? String(V4.ft) : 'TBD', `in ${fmt(V4.hours, 2)} h of the held-out participants' everyday activity`, 'RECORDED'),
    stat('Direction right at the trigger', pct(V5.acc, 1), `${V5.adopted || 'TBD'}${Array.isArray(V5.avgOf) ? ` (${V5.avgOf.join(' + ')})` : ''}; most common direction ${pct(V5.maj, 1)}, activity only ${pct(V5.act, 1)}`, 'RECORDED'),
    stat('Camera added (UP-Fall)', `${pct(V4.upW, 1)} → ${pct(V4.upWC, 1)}`, `falls detected, waist → waist + camera; ${fmt(V4.upWFA, 2)} → ${fmt(V4.upWCFA, 2)} false prompts / h`, 'RECORDED'),
    stat('Fall start to impact (UP-Fall)', isNum(M.onset) ? `${fmt(M.onset, 2)} s` : 'TBD', 'median from the annotated start of the fall', 'RECORDED'),
    stat('Staged carts: timing ceiling', pct(M.ceiling, 1), 'falls the trigger catches before impact; landing on the cushion TBD', 'SIMULATED'),
    stat('Airbag belt in time', M.air ? `${pct(M.air.fast.share_on_belt, 1)} – ${pct(M.air.slow.share_on_belt, 1)}` : 'TBD', M.air ? `inflation ${fmt(M.air.fast.inflation_s, 2)} – ${fmt(M.air.slow.inflation_s, 2)} s (PLACEHOLDER sweep); via the robot ${pct(M.air.fast.share_via_robot, 1)} – ${pct(M.air.slow.share_via_robot, 1)}` : '', 'SIMULATED'),
    stat('Projectile: half the falls needs', M.proj.half && isNum(M.proj.half.v0_drag) ? `${fmt(M.proj.half.v0_drag * 3.6, 0)} km/h` : 'TBD', M.proj.half ? `${fmt(M.proj.half.ke_launch_j, 0)} J at launch over ${fmt(M.proj.dist, 2)} m; three quarters: ${M.proj.threeQ ? `${fmt(M.proj.threeQ.v0_drag * 3.6, 0)} km/h, ${fmt(M.proj.threeQ.ke_launch_j, 0)} J` : 'TBD'}. Not tested.` : '', 'SIMULATED'),
    stat('Projectile: optimal launch angle', popt && popt.optimal ? `${fmt(popt.optimal.theta, 1)}°` : 'TBD', popt && popt.optimal ? `${fmt(popt.optimal.v0 * 3.6, 0)} km/h, ${pct(popt.optimal.coverage, 0)} of recorded falls in time, on target ${pct(popt.optimal.p_hit, 1)}; best-case simulation, bench tests planned` : '', 'SIMULATED'),
    stat('Why staging wins', 'no race', isNum(M.rev21.inTime) ? `staged cushions are beside the chair before the rise; a cushion launched at fall time (PLACEHOLDER ${fmt(M.rev21.total, 2)} s) would reach ${M.rev21.inTime} of ${fmt(M.rev21.n, 0)} held-out falls in time` : '', 'SIMULATED')));
  fp.append(small('Each value is read from the result and design files when the page loads (the same files the LaTeX proposal quotes through scripts/make_numbers.py). The three SIMULATED comparisons use placeholder inputs and are not measurements. The "fall-time launch" figure is why revision 3 stages the cushions in advance.'));
  sec.append(fp);

  // ---------------------------------------------------------------- blueprint
  const bpPanel = panel('Blueprint (design revision 3)', 'DESIGN');
  bpPanel.classList.add('ss-blueprint');
  bpPanel.append(el('a.ss-bp-link', { href: BLUEPRINT_SVG, target: '_blank', rel: 'noopener', 'aria-label': 'Open the blueprint full size' },
    el('img', { src: BLUEPRINT_SVG, alt: 'Steady Step blueprint: plan view, robot elevation and cushion section. All dimensions are design targets.' })));
  bpPanel.append(small('Plan view, robot elevation and cushion section, generated from the design file by scripts/design_r3.py. All dimensions are design targets; nothing is measured. There is no support arm. Click to open full size.'));
  sec.append(bpPanel);

  // ---------------------------------------------------------------- timeline
  sec.append(timeline(M));
}

// ------------------------------------------------------------------ the three approaches as tested arms
function approaches(cfg, M) {
  const A = get(cfg, 'airbag') || {}, P = get(cfg, 'projectile') || {};
  const bt = A.bluetooth || {};
  const box = panel('Three protection approaches the proposal will test', 'DESIGN');
  box.classList.add('ss-arms-panel');
  box.append(small('All three are proposals. The staged carts are the main design; the hip airbag belt is a second approach to be tested side by side; the projectile launch is a bench-only best-case study. None has been built or tested yet.'));
  const list = (items) => el('ul.ss-list', ...(items || []).map((t) => li(t)));
  box.append(el('div.ss-arms3',
    el('article.ss-arm',
      el('div.ss-arm-top', badge('DESIGN'), el('strong', { text: '1. Staged cushion carts (primary)' })),
      para('Two slow carts place low-pressure cushions beside the chair while the person is seated, hold them through the rise and retract them once the person has walked away. Nothing moves at fall time; the trigger only gives the spoken cue.'),
      isNum(M.ceiling) ? chip('SIMULATED', `timing ceiling: every fall the trigger catches before impact, ${pct(M.ceiling, 1)} of held-out falls (from RECORDED head starts); landing on the cushion TBD`) : null,
      el('div.ss-sub', { text: 'Bench tests' }),
      list(['staging time and final cushion position on a floor grid (no person present)', 'dummy drop onto bare floor vs onto the cushion', 'step-over height and edge visibility', 'carts stop for an obstacle, a mannequin, the e-stop and assist mode off'])),
    el('article.ss-arm',
      el('div.ss-arm-top', badge('DESIGN'), el('strong', { text: '2. Wearable hip airbag belt (second approach)' })),
      para(A.what || 'TBD'),
      el('div.ss-sub', { text: `Bluetooth: ${bt.link || 'TBD'}` }),
      el('div.ss-bt',
        el('div', el('span.ss-bt-k', { text: 'carries' }), list(bt.carries)),
        el('div', el('span.ss-bt-k', { text: 'never carries' }), list(bt.never_carries))),
      bt.why_not_in_trigger_path ? small(`Why the radio is not in the trigger path: ${bt.why_not_in_trigger_path}`) : null,
      isNum(bt.latency_s) ? chip('SIMULATED', `assumed radio latency ${fmt(bt.latency_s, 2)} s, to be measured`) : null,
      A.inflation_note ? chip('PLACEHOLDER', A.inflation_note) : null,
      el('div.ss-sub', { text: 'Bench tests' }), list(A.tests)),
    el('article.ss-arm.ss-arm-proj',
      el('div.ss-arm-top', badge('DESIGN'), el('strong', { text: '3. Projectile launch (bench-only study)' })),
      para(P.what || 'TBD'),
      el('div.ss-flag', { text: 'Not built and not tested yet: we intend to test it on the bench, never toward a person.' }),
      P.status ? small(`Status: ${P.status}.`) : null,
      el('div.ss-sub', { text: 'Best-case assumptions of the physics simulation' }), list(P.best_case_assumptions),
      P.values_note ? chip('PLACEHOLDER', P.values_note) : null,
      el('div.ss-sub', { text: 'Bench tests' }), list(P.tests))));
  box.append(small('The "Potential improvements" section above lets you move the airbag inflation time and the projectile flight time and see how many falls each would reach in time, next to the staged carts.'));
  return box;
}

// ------------------------------------------------------------------ version timeline
function timeline(M) {
  const B = M.base;
  const steps = [
    { id: 'baseline', name: 'Baseline', what: 'Alert model only: waist-acceleration threshold against gradient-boosted trees on waist-motion windows; direction from orientation-free features (size of the motion, not its sign).',
      facts: [['falls detected (trees / threshold)', `${pct(B.gbmSens, 1)} / ${pct(B.thrSens, 1)}`], ['false prompts per hour (trees)', fmt(B.gbmFA, 2)],
        ['cue minus impact marker, median', isNum(B.gbmCue) ? `${fmt(B.gbmCue, 2, { sign: true })} s${B.gbmCue > 0 ? ' (after impact)' : ''}` : 'TBD'], ['direction 1 s before impact (most common)', `${pct(B.dir1, 0)} (${pct(B.dir1Maj, 0)})`]] },
    { id: 'v2', name: 'v2', what: 'Pre-registered improvements: change-since-previous-window features and tuned boosting; first dedicated pre-impact trigger, because the alert came after impact.',
      facts: [['alert AUROC (baseline → v2)', `${fmt(B.gbmAuroc, 3)} → ${fmt(M.v2.auroc, 3)}`], ['held-out falls triggered before impact', `${pct(M.v2.pre, 1)} of ${fmt(M.v2.n, 0)}`],
        ['median head start', isNum(M.v2.lead) ? `${fmt(M.v2.lead, 2)} s` : 'TBD'], ['false triggers', isNum(M.v2.ft) ? `${M.v2.ft} in ${fmt(M.v2.hours, 2)} h` : 'TBD']] },
    { id: 'v3', name: 'v3', what: `Signed waist features along each sensor axis, so the models can tell which way the trunk moves (direction features: ${M.v3.features || 'TBD'}). Design revision 3 (staged cushions) followed from these head starts.`,
      facts: [['held-out falls triggered before impact', `${pct(M.v3.pre, 1)} of ${fmt(M.v3.n, 0)}`], ['median head start', isNum(M.v3.lead) ? `${fmt(M.v3.lead, 2)} s` : 'TBD'],
        ['direction 1 s before impact', pct(M.v3.dir1, 0)], ['direction at the v3 trigger moments (most common)', `${pct(M.v3.dirTrig, 0)} (${pct(M.v3.dirTrigMaj, 0)})`]] },
    { id: 'v4', name: 'v4', what: 'Context features (how each feature changed over the previous second); fuller UP-Fall waist and waist + camera models and a UP-Fall pre-impact trigger.',
      facts: [['held-out falls triggered before impact', `${pct(M.v4.pre, 1)} of ${fmt(M.v4.n, 0)}`], ['median head start', isNum(M.v4.lead) ? `${fmt(M.v4.lead, 2)} s` : 'TBD'],
        ['direction at the v4 trigger moments (most common)', `${pct(M.v4.dirTrig, 0)} (${pct(M.v4.dirTrigMaj, 0)})`], ['UP-Fall falls detected, waist → waist + camera', `${pct(M.v4.upW, 1)} → ${pct(M.v4.upWC, 1)}`]] },
    { id: 'v5', name: 'v5', what: `Direction scored for every model at the same moments, where the deployed v4 trigger fires; adopted ${M.v5.adopted || 'TBD'}${Array.isArray(M.v5.avgOf) ? `, an average of ${M.v5.avgOf.join(' and ')} (a small 1D network on the raw waist signal and trees)` : ''}.`,
      facts: [['direction at the v4 trigger moments', `${pct(M.v5.acc, 1)} of ${fmt(M.v5.n, 0)}`], ['always the most common direction', pct(M.v5.maj, 1)], ['activity only', pct(M.v5.act, 1)],
        ['sideways falls: precision / recall', `${pct(M.v5.latP, 0)} / ${pct(M.v5.latR, 0)}`]] },
  ];
  const box = panel('Version timeline: baseline → v2 → v3 → v4 → v5', 'RECORDED');
  box.classList.add('ss-timeline');
  box.append(small('From v2 on, each version was registered in a configuration file before it was fitted, and every choice was made without the test participants. Select a version to see what changed; the numbers are read from that version\'s result file.'));
  const rail = el('ol.ss-rail', { role: 'list' });
  const detail = el('div.ss-tl-detail', { 'aria-live': 'polite' });
  const btns = [];
  const show = (i) => {
    btns.forEach((b, k) => { b.classList.toggle('on', k === i); b.setAttribute('aria-pressed', String(k === i)); });
    const s = steps[i];
    detail.replaceChildren(el('h4', { text: s.name }), para(s.what),
      el('dl.ss-facts', ...s.facts.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })])));
  };
  steps.forEach((s, i) => {
    const b = el('button.ss-node', { type: 'button', 'aria-pressed': 'false', onclick: () => show(i) }, el('span.ss-dot'), el('span', { text: s.name }));
    b.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); const j = (i + (e.key === 'ArrowRight' ? 1 : steps.length - 1)) % steps.length; btns[j].focus(); show(j); }
    });
    btns.push(b);
    rail.append(el('li', b));
  });
  box.append(rail, detail);
  show(steps.length - 1);

  const grid = el('div.ss-tl-plots');
  box.append(grid);
  const g1 = el('div'), g2 = el('div');
  grid.append(g1, g2);
  new BarPlot(g1, { label: 'RECORDED', title: 'Held-out SisFall falls triggered before impact', height: 260, vLabel: 'share of falls', vFmt: (v) => pct(v, 0), vMax: 1 })
    .set({ categories: ['v2', 'v3', 'v4'], legend: false, valueLabels: true, valueFmt: (v) => pct(v, 1), series: [{ name: 'triggered before impact', color: C.cyan, values: [M.v2.pre, M.v3.pre, M.v4.pre] }] });
  new BarPlot(g2, { label: 'RECORDED', title: 'Direction accuracy, each at its own moment', sub: ' not one trend: the moments differ', height: 260, vLabel: 'accuracy', vFmt: (v) => pct(v, 0), vMax: 1 })
    .set({ categories: ['baseline, 1 s before', 'v3, 1 s before', 'v3, v3 trigger', 'v4, v4 trigger', `v5 ${M.v5.adopted || ''}, v4 trigger`], horizontal: true, legend: true, valueLabels: true, valueFmt: (v) => pct(v, 0),
      series: [{ name: 'model', color: C.violet, values: [B.dir1, M.v3.dir1, M.v3.dirTrig, M.v4.dirTrig, M.v5.acc] },
        { name: 'most common direction', color: C.faint, values: [B.dir1Maj, M.v3.dir1Maj, M.v3.dirTrigMaj, M.v4.dirTrigMaj, M.v5.maj] }] });
  box.append(small('Direction is measured at different moments in different versions (a fixed time before impact, or the moments a particular trigger fires), so compare bars only with their own "most common direction" bar.'));
  return box;
}
