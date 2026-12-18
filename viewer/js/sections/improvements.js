// "Potential improvements": interactive, data-backed what-ifs shown after the 14 stages.
// Every number is read at runtime from viewer/data/, ../docs/design/*.json or ../config/design_alternatives.json
// (copied into the published site by scripts/build_site.py); nothing here is a typed result. The pure helpers
// at the top are exported so they can be tested in Node against the real files.
import { el, C, fmt, pct, isNum, badge, seg, table, load } from '../util.js';
import { Plot, BarPlot } from '../plot.js';
import { real, sim, panel, stat } from '../stages/common.js';

// ------------------------------------------------------------------ data loading outside viewer/data
/** Fetch a JSON file by URL relative to the page (e.g. '../docs/design/r3_timing.json'); null when missing. */
const jsonCache = new Map();
export function getJSON(url) {
  if (!jsonCache.has(url)) jsonCache.set(url, fetchJSON(url));
  return jsonCache.get(url);
}
async function fetchJSON(url) {
  try {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) return null;
    const text = await r.text();
    try { return JSON.parse(text); } catch { return JSON.parse(text.replace(/([:\[,]\s*)(-?Infinity|NaN)(?=\s*[,\]}])/g, '$1null')); }
  } catch { return null; }
}
export const TIMING_URL = '../docs/design/r3_timing.json';
export const ALT_URL = '../docs/design/alternatives.json';
export const ALT_CONFIG_URL = '../config/design_alternatives.json';

// ------------------------------------------------------------------ pure helpers (tested in Node)
const get = (o, ...p) => p.reduce((a, k) => (a == null ? undefined : a[k]), o);
const G = 9.81; // m/s^2, the constant scripts/alternatives_physics.py uses

/** Share of falls with head start >= tau, the rule scripts/design_r3.py uses for the r3_timing curve. */
export function shareAtLeast(leads, n, tau) {
  if (!Array.isArray(leads) || !isNum(n) || n <= 0 || !isNum(tau)) return null;
  let c = 0;
  for (const v of leads) if (isNum(v) && v >= tau - 1e-9) c++;
  return c / n;
}

/**
 * The coverage curve C(tau) from r3_timing.json, extended past its last point with the recorded head starts
 * (same rule as scripts/design_r3.py) only if those head starts reproduce every point of the file's curve.
 * Returns { pts: [{x, y}], fileEnd, extended }.
 */
export function coverageCurve(curve, leads, n, upTo = 1.0, step = 0.01) {
  const pts = (Array.isArray(curve) ? curve : []).filter((q) => isNum(q.mechanism_s) && isNum(q.share_of_falls))
    .map((q) => ({ x: q.mechanism_s, y: q.share_of_falls })).sort((a, b) => a.x - b.x);
  if (!pts.length) return { pts, fileEnd: null, extended: false };
  const fileEnd = pts[pts.length - 1].x;
  const consistent = Array.isArray(leads) && leads.length && isNum(n) && pts.every((q) => Math.abs(shareAtLeast(leads, n, q.x) - q.y) < 1e-9);
  if (!consistent) return { pts, fileEnd, extended: false };
  const out = pts.slice();
  for (let k = Math.round(fileEnd / step) + 1; k * step <= upTo + 1e-9; k++) {
    const x = +(k * step).toFixed(6);
    out.push({ x, y: shareAtLeast(leads, n, x) });
  }
  return { pts: out, fileEnd, extended: true };
}

/** Linear interpolation on a sorted [{x, y}] curve; beyond the end returns { y: last, beyond: true }. */
export function interpAt(pts, x) {
  if (!pts || !pts.length || !isNum(x)) return { y: null, beyond: false };
  if (x <= pts[0].x) return { y: pts[0].y, beyond: false };
  const last = pts[pts.length - 1];
  if (x > last.x + 1e-9) return { y: last.y, beyond: true };
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i].x + 1e-12) {
      const a = pts[i - 1], b = pts[i];
      const f = b.x === a.x ? 1 : (x - a.x) / (b.x - a.x);
      return { y: a.y + f * (b.y - a.y), beyond: false };
    }
  }
  return { y: last.y, beyond: false };
}

/** Head starts per trigger version, from the result file each r3_timing source names. */
export function leadsFor(version, files) {
  const q = version === 'v2' ? get(files.v2, 'waist_preimpact') : get(files[version], 'preimpact', 'test');
  return { leads: get(q, 'lead_s', 'values') || null, n: get(q, 'n_falls') };
}

/** DESIGN formula: staging time = path / speed + unfold. */
export function stagingTime(pathM, speed, unfoldS) {
  return isNum(pathM) && isNum(speed) && speed > 0 && isNum(unfoldS) ? pathM / speed + unfoldS : null;
}
/** Seconds the carts have in the simulation: rise start minus (seated since + seat check). */
export function seatedWindow(staging, truth) {
  const a = get(staging, 'seated_since_s'), c = get(staging, 'rules', 'seat_confirm_s'), r = get(truth, 'rise_start');
  return isNum(a) && isNum(c) && isNum(r) ? r - (a + c) : null;
}
/** Slowest cart speed that still finishes before the rise. */
export function minSpeed(pathM, windowS, unfoldS) {
  return isNum(pathM) && isNum(windowS) && isNum(unfoldS) && windowS > unfoldS ? pathM / (windowS - unfoldS) : null;
}

/** Best pre-impact share among thresholds whose false-trigger rate is at most fa (staircase, no interpolation). */
export function bestPreAt(curve, fa) {
  let best = null;
  for (const q of curve || []) {
    if (!isNum(q.fa_per_h) || !isNum(q.pre_impact) || q.fa_per_h > fa + 1e-12) continue;
    if (!best || q.pre_impact > best.pre_impact) best = q;
  }
  return best;
}
/** Upper envelope of the trade-off for plotting: points with fa > 0, ascending fa, running best share. */
export function faEnvelope(curve) {
  const pts = (curve || []).filter((q) => isNum(q.fa_per_h) && isNum(q.pre_impact) && q.fa_per_h > 0).sort((a, b) => a.fa_per_h - b.fa_per_h);
  const zero = bestPreAt(curve, 0);
  let run = zero ? zero.pre_impact : 0;
  const out = [];
  for (const q of pts) {
    run = Math.max(run, q.pre_impact);
    if (out.length && out[out.length - 1].fa === q.fa_per_h) out[out.length - 1].pre = run; else out.push({ fa: q.fa_per_h, pre: run });
  }
  return out;
}

/** Activity group with the lowest accuracy. */
export function weakestGroup(byGroup) {
  const ks = Object.keys(byGroup || {}).filter((k) => isNum(get(byGroup, k, 'accuracy')));
  return ks.sort((a, b) => byGroup[a].accuracy - byGroup[b].accuracy)[0] || null;
}
export const groupName = (g) => String(g).replace(/_/g, ' ');

/**
 * Projectile path in the vertical plane through launch point and target, from a launch speed and angle:
 * quadratic drag (k = rho Cd A / 2m) integrated with RK4, the model scripts/alternatives_physics.py solves.
 * k = 0 gives the drag-free parabola. Returns [[x, z], ...] with n + 1 points over the flight time T.
 */
export function trajectory(v0, angleDeg, h0, T, k = 0, n = 40, sub = 25) {
  if (![v0, angleDeg, h0, T, k].every(isNum) || T <= 0) return [];
  const a = (angleDeg * Math.PI) / 180;
  let s = [0, h0, v0 * Math.cos(a), v0 * Math.sin(a)];
  const f = (q) => { const sp = Math.hypot(q[2], q[3]); return [q[2], q[3], -k * sp * q[2], -G - k * sp * q[3]]; };
  const add = (q, d, h) => q.map((v, i) => v + h * d[i]);
  const out = [[0, h0]];
  const h = T / (n * sub);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < sub; j++) {
      const k1 = f(s), k2 = f(add(s, k1, h / 2)), k3 = f(add(s, k2, h / 2)), k4 = f(add(s, k3, h));
      s = s.map((v, m) => v + (h / 6) * (k1[m] + 2 * k2[m] + 2 * k3[m] + k4[m]));
    }
    out.push([s[0], s[1]]);
  }
  return out;
}

/** Everything the section displays, as numbers (null = TBD). Used by render() and by the Node test. */
export function improvementsModel({ timing, sim: fall, v2, v3, v4, u4, v5, res, alt, altCfg }) {
  const srcs = get(timing, 'sources') || {};
  const versions = ['v2', 'v3', 'v4'].filter((k) => Array.isArray(get(srcs, k, 'curve')));
  const coverage = {};
  for (const k of versions) {
    const { leads, n } = leadsFor(k, { v2, v3, v4 });
    const c = coverageCurve(srcs[k].curve, leads, isNum(n) ? n : srcs[k].n_falls);
    coverage[k] = { ...c, n: srcs[k].n_falls, caught: srcs[k].n_caught_before_marker, inTime: srcs[k].rev21_falls_in_time, inTimeShare: srcs[k].rev21_share_of_falls_in_time };
  }
  const rev21 = get(timing, 'rev21') || {};
  const rev3 = get(timing, 'rev3') || {};
  const staging = get(fall, 'robot', 'staging');
  const truth = get(fall, 'truth');
  const design = get(staging, 'design') || {};
  const pathM = rev3.path_m;
  const speed = isNum(rev3.speed_mps) ? rev3.speed_mps : get(design, 'cart', 'speed_mps');
  const unfold = isNum(rev3.unfold_s) ? rev3.unfold_s : get(design, 'cushion', 'unfold_s');
  const win = seatedWindow(staging, truth);
  const P3 = get(v3, 'preimpact') || {}, P4 = get(v4, 'preimpact') || {};
  const adopted = get(v5, 'selection', 'adopted');
  const cand = adopted ? get(v5, 'test', 'by_candidate', adopted) : null;
  const B = get(v5, 'test', 'baselines') || {};
  const A = get(u4, 'alert_rows') || {}, Q = get(u4, 'preimpact_rows') || {};
  const proj = get(alt, 'projectile') || null;
  const altSrc = /\((v\d)\)/.exec(String(get(alt, 'head_start_source') || ''));
  return {
    versions, coverage, defaultVersion: versions.includes('v4') ? 'v4' : versions[versions.length - 1] || null,
    rev21Total: rev21.total_s, rev21Latch: rev21.latch_s, rev21Deploy: rev21.deploy_s,
    staging: {
      pathM, speed, unfold, stagingS: rev3.staging_s, formulaAtDesign: stagingTime(pathM, speed, unfold), window: win,
      minSpeed: minSpeed(pathM, win, unfold), seatedSince: get(staging, 'seated_since_s'), seatConfirm: get(staging, 'rules', 'seat_confirm_s'),
      riseStart: get(truth, 'rise_start'), simStart: get(staging, 'events', 'start_s'), simStaged: get(staging, 'events', 'staged_s'),
      awayM: get(staging, 'rules', 'away_m'), awayS: get(staging, 'rules', 'away_s'),
    },
    fa: {
      curve: Array.isArray(P3.curve) ? P3.curve : null, features: get(P3, 'choice', 'features'),
      oof3: P3.non_test_out_of_fold || null, oof4: P4.non_test_out_of_fold || null, features4: get(P4, 'choice', 'features'),
      target: get(res, 'fa_target_alert_per_hour'), hours: get(P3, 'non_test_out_of_fold', 'monitored_hours_ordinary'),
      nFalls: get(P3, 'non_test_out_of_fold', 'n_falls'), nNonTest: (get(v2, 'non_test_participants') || []).length || null,
    },
    dir: { adopted, avgOf: get(v5, 'candidates', adopted, 'average_of'), t4: get(cand, 'trig4'), t3: get(cand, 'trig3'), base4: B.trig4 || null, base3: B.trig3 || null },
    cam: { w: A.waist_v4 || null, wc: A.waist_camera_v4 || null, pw: Q.waist || null, pwc: Q.waist_camera || null },
    older: { young: get(P4, 'non_test_out_of_fold', 'false_triggers_per_hour_young'), older: get(P4, 'non_test_out_of_fold', 'false_triggers_per_hour_older') },
    eeg: (get(res, 'ablation') || []).find((r) => r.id === 'plus_eeg') || null,
    arm: get(fall, 'robot', 'arm'),
    alt: alt ? {
      ceiling: get(alt, 'ceiling_share'), nFalls: get(alt, 'n_falls'), source: altSrc ? altSrc[1] : null,
      rows: (get(proj, 'rows') || []).filter((r) => isNum(r.flight_s) && isNum(get(r, 'drag', 'v0'))),
      needed: get(proj, 'needed') || {}, distance: get(proj, 'distance_m'), h0: get(proj, 'launch_height_m'), mass: get(proj, 'mass_kg'),
      k: get(proj, 'drag_k_per_m'), latch: get(proj, 'latch_s'), settle: get(proj, 'settle_s'),
      storedTraj: get(proj, 'trajectory') || null, assumptions: get(proj, 'assumptions') || get(altCfg, 'projectile', 'best_case_assumptions') || [],
      status: get(proj, 'status') || get(altCfg, 'projectile', 'status'),
      airRows: get(alt, 'airbag', 'rows') || [], ble: get(alt, 'airbag', 'ble_latency_s'),
      bleSource: get(altCfg, 'airbag', 'bluetooth', 'latency_source'), inflSweep: get(altCfg, 'airbag', 'inflation_s_sweep') || [],
      cartsNote: get(alt, 'staged_carts', 'note'),
    } : null,
  };
}

// ------------------------------------------------------------------ small DOM helpers
let uid = 0;
/** Labelled, keyboard-accessible range slider with a live readout. */
function slider({ label, min, max, step, value, format, onInput }) {
  const id = `ss-rng-${++uid}`;
  const input = el('input', { type: 'range', id, min, max, step, value });
  const out = el('output.ss-out', { for: id, 'aria-live': 'polite' });
  const set = (v) => {
    const s = format(+v);
    out.textContent = s;
    input.setAttribute('aria-valuetext', s);
    onInput(+v);
  };
  input.addEventListener('input', () => set(input.value));
  const node = el('div.ss-ctrl', el('label', { for: id, text: label }), input, out);
  return { node, input, init: () => set(input.value) };
}
const para = (text) => el('p.ss-p', { text });
const small = (text) => el('p.ss-p.ss-small', { text });
const next = (...kids) => el('div.ss-next', el('span.ss-next-k', { text: 'Improvement' }), el('div', ...kids));
const chip = (label, text) => el('span.ss-chip', badge(label), el('span', { text }));
function setStat(s, v, d) {
  const vv = s.querySelector('.v');
  vv.textContent = v;
  let dd = s.querySelector('.d');
  if (!dd) { dd = el('div.d'); s.insertBefore(dd, vv.nextSibling || null); }
  dd.textContent = d || '';
}
function card(title, label, wide) {
  const c = panel(title, label);
  c.classList.add('ss-card');
  if (wide) c.classList.add('ss-wide');
  return c;
}

// ------------------------------------------------------------------ render
export async function render(host) {
  const [timing, fall, v2, v3, v4, u4, v5, res, alt, altCfg, popt] = await Promise.all([
    getJSON(TIMING_URL), sim('fall'), real('v2/results_v2.json'), real('v3/results_v3.json'), real('v4/results_v4.json'),
    real('v4/results_v4_upfall.json'), real('v5/results_v5.json'), load('real/results.json'), getJSON(ALT_URL), getJSON(ALT_CONFIG_URL),
    getJSON('../docs/design/projectile_opt.json')]);
  const ok = (r) => (r && r.label === 'RECORDED' ? r : null);
  const M = improvementsModel({ timing, sim: fall, v2: ok(v2), v3: ok(v3), v4: ok(v4), u4: ok(u4), v5: ok(v5), res: ok(res), alt, altCfg });

  const sec = el('section.ss-sec#ss-improvements', { 'aria-labelledby': 'ss-improvements-h' });
  sec.append(el('header.ss-head',
    el('div.ss-kicker', { text: 'After the walkthrough' }),
    el('h2#ss-improvements-h', { text: 'Potential improvements' }),
    el('p.ss-lede', { text: 'Each card turns one finding into a what-if you can move, and ends with the next step it points to. The curves are recorded results read from the result files; the sliders change one design assumption at a time (a mechanism time, a cart speed, a false-trigger budget, an inflation time, a launch angle). Every piece of hardware here is proposed, with bench tests planned.' })));
  const grid = el('div.ss-grid');
  sec.append(grid);
  host.append(sec);
  grid.append(mechanismCard(M), approachesCard(M), angleCard(popt), stagingCard(M), faCard(M), directionCard(M), cameraCard(M));
  sec.append(roadmap(M));
}

// ------------------------------------------------------------------ 1. mechanism speed vs protection
function mechanismCard(M) {
  const cd = card('Mechanism speed vs protection', 'RECORDED', true);
  if (!M.versions.length) { cd.append(el('div.pending', 'TBD: docs/design/r3_timing.json is not available.')); return cd; }
  let ver = M.defaultVersion, tau = isNum(M.rev21Total) ? M.rev21Total : 0.3;
  cd.append(para('If protection were released only when the pre-impact trigger fires, it would have to be in place before impact. For each held-out SisFall test fall the trigger\'s head start before the impact marker is recorded; C(τ) is the share of falls whose head start is at least τ, so a mechanism needing τ seconds from trigger to protection-in-place would reach that share in time.'));
  const ctl = el('div.ss-ctrls');
  cd.append(ctl);
  const plot = new Plot(cd, { label: 'RECORDED', title: 'Share of held-out falls a fall-time mechanism would reach, C(τ)', sub: ' head starts of each pre-impact trigger version', height: 250,
    xLabel: 'trigger to protection in place, τ (s)', yLabel: 'share of falls', xMin: 0, xMax: 1, yMin: 0, yMax: 1, yFmt: (v) => pct(v, 0),
    xHover: (x) => `τ = ${x.toFixed(2)} s`, cursorColor: C.amber });
  const colors = { v2: C.faint, v3: C.violet, v4: C.cyan };
  const draw = () => {
    plot.clear();
    for (const k of M.versions) {
      const c = M.coverage[k];
      plot.line({ x: c.pts.map((q) => q.x), y: c.pts.map((q) => q.y), color: colors[k] || C.blue, width: k === ver ? 2.4 : 1.2, alpha: k === ver ? 1 : 0.6, name: `${k} trigger`, fmt: (v) => pct(v, 1) });
    }
    const cur = M.coverage[ver];
    if (cur && !cur.extended && isNum(cur.fileEnd) && cur.fileEnd < 1) plot.band({ x0: cur.fileEnd, x1: 1, color: 'rgba(129,147,171,0.08)', label: 'beyond the recorded curve', noRange: true });
    if (isNum(M.rev21Total)) plot.vline({ x: M.rev21Total, color: C.coral, dash: [5, 4], label: `revision 2.1 launch total ${fmt(M.rev21Total, 2)} s (PLACEHOLDER)` });
    plot.draw();
    plot.setCursor(tau);
  };
  const sW = stat('Fall-time mechanism taking τ reaches', 'TBD', '', 'RECORDED');
  const sL = stat('Lost to the race', 'TBD', '', 'RECORDED');
  const sS = stat('Staged cushions (revision 3)', 'no race', 'placed while the person is seated; nothing moves at fall time', 'DESIGN');
  const update = () => {
    const c = M.coverage[ver];
    const r = interpAt(c.pts, tau), c0 = interpAt(c.pts, 0).y;
    const nIn = isNum(r.y) && isNum(c.n) ? Math.round(r.y * c.n) : null;
    setStat(sW, r.beyond ? `at most ${pct(r.y, 1)}` : pct(r.y, 1), r.beyond ? `τ is past the end of the recorded curve (${fmt(c.fileEnd, 2)} s)` : `${fmt(nIn, 0)} of ${fmt(c.n, 0)} held-out falls (${ver} trigger)`);
    setStat(sL, isNum(c0) && isNum(r.y) ? pct(c0 - r.y, 1) : 'TBD', `caught before impact by the trigger (${pct(c0, 1)}) but too late for the mechanism`);
    plot.setCursor(tau);
  };
  ctl.append(el('div.ss-ctrl', el('span.ss-lab', { text: 'Head starts from' }), seg(M.versions.map((k) => [k, `${k} trigger`]), ver, (v) => { ver = v; draw(); update(); })));
  const sl = slider({ label: 'Trigger to protection time τ', min: 0.05, max: 1, step: 0.01, value: tau, format: (v) => `${v.toFixed(2)} s`, onInput: (v) => { tau = v; update(); } });
  ctl.append(sl.node);
  cd.append(el('div.stat-row', sW, sL, sS));
  const cur = M.coverage[M.defaultVersion];
  cd.append(small(`How to read it: τ is a what-if. No launcher, belt or cart has been timed on the bench, and the revision 2.1 launch total (latch ${fmt(M.rev21Latch, 2)} s + deployment ${fmt(M.rev21Deploy, 2)} s) is a PLACEHOLDER; at that total the ${M.defaultVersion} trigger's head starts would have reached ${fmt(cur && cur.inTime, 0)} of ${fmt(cur && cur.n, 0)} falls. Even at τ = 0 a fall-time mechanism reaches only the falls the trigger catches before impact. Staged cushions take the timing out of the question: they are on the floor before the person stands, so they do not depend on τ. That is the design argument, not a measurement of the carts: whether a staged cushion is where the person lands is the proposal's primary measure and is TBD (team replays). The head starts come from young adults falling onto mats, with an automatic impact marker.${cur && cur.extended ? ` Past ${fmt(cur.fileEnd, 2)} s the curve is computed from the same recorded head starts with the same rule as the design script.` : ''}`));
  cd.append(next('Time every fall-time mechanism on the bench (trigger to protection in place, timestamped camera) to replace the PLACEHOLDER totals. A faster mechanism only moves the cursor left on this curve; staging removes the race.'));
  sl.init(); draw(); update();
  return cd;
}

// ------------------------------------------------------------------ 2. three approaches compared
function approachesCard(M) {
  const L = M.alt;
  const cd = card('Three ways to protect: staged carts, hip airbag, projectile launch', 'SIMULATED', true);
  if (!L || !L.rows.length) { cd.append(el('div.pending', 'TBD: the best-case physics file is not available (docs/design/alternatives.json).')); return cd; }
  const cov = M.coverage[L.source] || M.coverage[M.defaultVersion];
  const C_ = (tau) => (cov ? interpAt(cov.pts, tau) : { y: null, beyond: false });
  cd.append(para('The proposal compares three ways to have protection in place when a sideways fall lands. Staged cushion carts are the main design, a wearable hip airbag belt is the second approach to be tested, and a cushion fired from the robot as a projectile is kept as a bench-only study. None of the three has been built or tested yet; the team intends to test all three on the bench (no people; weighted dummy, empty floor, never toward a person).'));
  cd.append(el('div.ss-arms',
    el('div.ss-arm', el('div.ss-arm-top', badge('DESIGN'), el('strong', { text: 'Staged carts (primary)' })), para('Placed beside the chair while the person sits. No mechanism time at fall time, so its timing ceiling is every fall the trigger catches before impact (τ = 0).')),
    el('div.ss-arm', el('div.ss-arm-top', badge('DESIGN'), el('strong', { text: 'Hip airbag belt (second approach)' })), para('The belt carries the waist sensor, runs the trigger itself and inflates over both hips, so it needs no aiming. Bluetooth to the robot is kept out of the trigger-to-inflation path.')),
    el('div.ss-arm', el('div.ss-arm-top', badge('DESIGN'), el('strong', { text: 'Projectile launch (bench study)' })), para('A folded cushion fired toward the predicted landing point. Best-case physics only: not built, not tested; we intend to test it on the bench.'))));

  // controls
  const rows = L.rows;
  let ri = Math.max(0, rows.findIndex((r) => L.storedTraj && r.flight_s === L.storedTraj.flight_s));
  const sweep = L.inflSweep.filter(isNum);
  let infl = sweep.length ? sweep[0] : 0.1;
  const ctl = el('div.ss-ctrls');
  cd.append(ctl);
  const two = el('div.ss-two');
  cd.append(two);
  const left = el('div'), right = el('div');
  two.append(left, right);

  // projectile path (SIMULATED best case)
  const tp = new Plot(left, { label: 'SIMULATED', title: 'Projectile path, launch to the simulated landing point', sub: ' best case, PLACEHOLDER mass / drag / height; height axis not to scale', height: 230,
    xLabel: 'distance along the launch line (m)', yLabel: 'height (m)', xMin: 0, xMax: isNum(L.distance) ? Math.ceil(L.distance * 10) / 10 + 0.1 : 2.5, yMin: 0,
    xHover: (x) => `${x.toFixed(2)} m from the launcher` });
  // shares (SIMULATED best case on RECORDED head starts)
  const bp = new BarPlot(right, { label: 'SIMULATED', title: 'Share of held-out falls reached in time (best case)', sub: ' timing from RECORDED head starts; in time is not yet protected', height: 230, vLabel: 'share of falls', vFmt: (v) => pct(v, 0), vMax: 1 });

  const sV = stat('Launch speed needed', 'TBD', '', 'SIMULATED');
  const sE = stat('Launch energy', 'TBD', '', 'SIMULATED');
  const sP = stat('Projectile reaches in time', 'TBD', '', 'SIMULATED');
  const sA = stat('Airbag reaches in time', 'TBD', '', 'SIMULATED');
  const sC = stat('Staged carts: timing ceiling', pct(L.ceiling, 1), 'every fall the trigger catches before impact (τ = 0); landing on the cushion TBD', 'SIMULATED');

  const update = () => {
    const r = rows[ri], d = r.drag, nd = r.no_drag || {};
    tp.clear();
    const path = trajectory(d.v0, d.angle_deg, L.h0, r.flight_s, L.k);
    const free = trajectory(nd.v0, nd.angle_deg, L.h0, r.flight_s, 0);
    if (free.length) tp.line({ x: free.map((q) => q[0]), y: free.map((q) => q[1]), color: C.faint, dash: [4, 4], name: 'without air drag', fmt: (v) => `${v.toFixed(2)} m` });
    if (path.length) tp.line({ x: path.map((q) => q[0]), y: path.map((q) => q[1]), color: C.amber, width: 2.2, name: `with air drag, flight ${fmt(r.flight_s, 2)} s`, fmt: (v) => `${v.toFixed(2)} m` });
    if (path.length) tp.scatter({ x: path.filter((_, i) => i % 5 === 0).map((q) => q[0]), y: path.filter((_, i) => i % 5 === 0).map((q) => q[1]), color: C.amber, r: 2.5 });
    if (isNum(L.distance)) tp.vline({ x: L.distance, color: C.coral, dash: [3, 3], label: 'simulated pelvis landing point' });
    tp.draw();
    const air = C_(infl), viaRobot = isNum(L.ble) ? C_(infl + L.ble) : { y: null };
    bp.set({ categories: ['staged carts', 'airbag (belt decides)', 'airbag via robot (not used)', 'projectile'], horizontal: true, legend: false, valueLabels: true, valueFmt: (v) => pct(v, 0),
      series: [{ name: 'share reached in time', color: C.cyan, values: [L.ceiling, air.y, viaRobot.y, r.share_in_time] }] });
    setStat(sV, `${fmt(d.v0 * 3.6, 0)} km/h`, `${fmt(d.v0, 1)} m/s at ${fmt(d.angle_deg, 1)}°, with drag; ${fmt(L.distance, 2)} m in ${fmt(r.flight_s, 2)} s`);
    setStat(sE, `${fmt(d.ke_launch_j, 0)} J`, `${fmt(d.ke_impact_j, 0)} J still left when it lands (mass ${fmt(L.mass, 1)} kg)`);
    setStat(sP, pct(r.share_in_time, 1), `latch + flight + settle = ${fmt(r.total_s, 2)} s`);
    setStat(sA, air.beyond ? `at most ${pct(air.y, 1)}` : pct(air.y, 1), `inflation ${fmt(infl, 2)} s; via the robot ${pct(viaRobot.y, 1)} (+${fmt(L.ble, 2)} s radio)`);
  };
  const ix = (i) => Math.max(0, Math.min(rows.length - 1, Math.round(i)));
  const slF = slider({ label: 'Projectile flight time', min: 0, max: rows.length - 1, step: 1, value: ri, format: (i) => `${fmt(rows[ix(i)].flight_s, 2)} s`, onInput: (i) => { ri = ix(i); update(); } });
  const lo = sweep.length ? Math.min(...sweep) : 0.05, hi = sweep.length ? Math.max(...sweep) : 0.3;
  const slA = slider({ label: 'Airbag inflation time', min: Math.max(0.02, lo - 0.04), max: hi + 0.1, step: 0.01, value: infl, format: (v) => `${v.toFixed(2)} s`, onInput: (v) => { infl = v; update(); } });
  ctl.append(slF.node, slA.node);
  cd.append(el('div.stat-row', sC, sA, sP, sV, sE));
  const nd = L.needed || {};
  const need = (k) => (nd[k] && isNum(nd[k].v0_drag) ? `${pct(+k, 0)} of falls needs a flight of at most ${fmt(nd[k].max_flight_s, 3)} s: ${fmt(nd[k].v0_drag * 3.6, 0)} km/h and ${fmt(nd[k].ke_launch_j, 0)} J at launch` : null);
  const needs = Object.keys(nd).sort((a, b) => +a - +b).map(need).filter(Boolean);
  if (needs.length) cd.append(small(`Best case, projectile: to reach ${needs.join('; to reach ')}. A fast, heavy object fired across a room toward where a person is about to fall is itself a hazard, which is why it stays a bench-only study.`));
  cd.append(small(`"In time" only means the protection could be in place before impact: whether the person lands on the cushion or bag, and how much it softens the impact, is TBD for all three until the bench and replay tests. Best-case assumptions (SIMULATED): ${L.assumptions.join('; ')}. The physics inputs (mass, drag, launch height, latch and settle times) and the airbag inflation times are PLACEHOLDERS. The airbag's "via robot" bar shows why the belt decides on its own: sending "inflate" over Bluetooth would spend ${fmt(L.ble, 2)} s of the head start${L.bleSource ? ` (${L.bleSource})` : ''}. The paths are recomputed in the page from each row's launch speed and angle with the same drag model as scripts/alternatives_physics.py.`));
  cd.append(next('Bench-test all three before choosing: staging time and cushion position for the carts; inflation time, dummy drops and link-loss behaviour for the belt; trigger-to-landing time, landing position and impact energy for the projectile (empty floor, weighted dummy, never toward a person).'));
  slF.init(); slA.init(); update();
  return cd;
}

// ------------------------------------------------------------------ 3. staging speed
function stagingCard(M) {
  const S = M.staging;
  const cd = card('Staging speed vs time seated', 'DESIGN');
  if (!isNum(S.pathM) || !isNum(S.unfold)) { cd.append(el('div.pending', 'TBD: staging constants are not available (docs/design/r3_timing.json).')); return cd; }
  cd.append(para(`Staging time = path ÷ cart speed + unfold time. The path (${fmt(S.pathM, 3)} m along the side lane) and the unfold time (${fmt(S.unfold, 1)} s, slow motorised hinge) are DESIGN targets from r3_timing.json. The carts start once the camera has seen the person seated for ${fmt(S.seatConfirm, 0)} s, and must finish before the rise.`));
  let v = isNum(S.speed) ? S.speed : 0.25;
  const vMin = 0.1, vMax = 0.6;
  const xs = [], ys = [];
  for (let k = 0; vMin + k * 0.01 <= vMax + 1e-9; k++) { const s = +(vMin + k * 0.01).toFixed(2); xs.push(s); ys.push(stagingTime(S.pathM, s, S.unfold)); }
  const ctl = el('div.ss-ctrls');
  cd.append(ctl);
  const plot = new Plot(cd, { label: 'DESIGN', title: 'Staging time against cart speed', sub: ' DESIGN formula; dashed line SIMULATED', height: 230,
    xLabel: 'cart speed (m/s)', yLabel: 'staging time (s)', xMin: vMin, xMax: vMax, yMin: 0, xHover: (x) => `speed = ${x.toFixed(2)} m/s`, cursorColor: C.amber });
  plot.line({ x: xs, y: ys, color: C.blue, width: 2, name: 'staging time (DESIGN)', fmt: (y) => `${y.toFixed(1)} s` });
  if (isNum(S.window)) plot.hline({ y: S.window, color: C.violet, label: `time the carts have in the simulation: ${fmt(S.window, 1)} s (SIMULATED)` });
  if (isNum(S.speed)) plot.vline({ x: S.speed, color: C.text2, dash: [3, 3], label: 'design speed' });
  plot.draw();
  const sT = stat('Staging time', 'TBD', '', 'DESIGN');
  const sW = stat('Time available in the simulation', isNum(S.window) ? `${fmt(S.window, 1)} s` : 'TBD',
    `seated from t = ${fmt(S.seatedSince, 1)} s, carts start ${fmt(S.seatConfirm, 0)} s later, rise at t = ${fmt(S.riseStart, 1)} s`, 'SIMULATED');
  const sM = stat('Margin before the rise', 'TBD', '', 'DESIGN');
  const update = () => {
    const t = stagingTime(S.pathM, v, S.unfold);
    setStat(sT, `${fmt(t, 1)} s`, `${fmt(S.pathM / v, 1)} s driving + ${fmt(S.unfold, 1)} s unfolding`);
    const m = isNum(S.window) && isNum(t) ? S.window - t : null;
    setStat(sM, isNum(m) ? `${m >= 0 ? '+' : '−'}${fmt(Math.abs(m), 1)} s` : 'TBD', isNum(m) ? (m >= 0 ? 'cushions in place before the rise' : 'the rise comes first: carts stop where they are') : '');
    sM.classList.toggle('ss-bad', isNum(m) && m < 0);
    plot.setCursor(v);
  };
  const sl = slider({ label: 'Cart speed', min: vMin, max: vMax, step: 0.01, value: v, format: (x) => `${x.toFixed(2)} m/s`, onInput: (x) => { v = x; update(); } });
  ctl.append(sl.node);
  cd.append(el('div.stat-row', sT, sW, sM));
  const simNote = isNum(S.simStaged) && isNum(S.riseStart) ? ` In the simulated clip the carts finished at t = ${fmt(S.simStaged, 1)} s, ${fmt(S.riseStart - S.simStaged, 1)} s before the rise.` : '';
  cd.append(small(`The time seated is an assumption of the simulation, not a measurement of how long people sit. Here the slowest cart that still finishes before the rise drives at ${fmt(S.minSpeed, 2)} m/s; someone who stands sooner than assumed would rise before the cushions are in place, and the carts would stop where they are.${simNote}`));
  cd.append(next('Measure staging time and final cushion position on a floor grid (no person present), and record how long people actually sit before rising in the team\'s chair-rise recordings (TBD). A faster cart shortens staging but raises the stakes of the path-stop checks.'));
  sl.init();
  return cd;
}

// ------------------------------------------------------------------ 4. false-trigger trade-off
function faCard(M) {
  const F = M.fa;
  const cd = card('False triggers vs warning before impact', 'RECORDED');
  if (!F.curve) { cd.append(el('div.pending', 'TBD: the v3 out-of-fold trigger curve is not available (real/v3/results_v3.json).')); return cd; }
  const one = isNum(F.hours) && F.hours > 0 ? 1 / F.hours : null;
  cd.append(para(`Lowering the trigger threshold warns before impact on more falls but fires more often during ordinary activity. This curve is the v3 pre-impact trigger (${F.features || 'TBD'} features), scored out of fold on the ${F.nNonTest ? `${F.nNonTest} ` : ''}non-test participants (${fmt(F.nFalls, 0)} falls, ${fmt(F.hours, 1)} h of ordinary activity), which is where its threshold was chosen. The test participants are not used here. The deployed v4 trigger did not write this curve, so only its chosen point is shown.`));
  const env = faEnvelope(F.curve);
  const lo = -1.5, hi = 2;
  const ctl = el('div.ss-ctrls');
  cd.append(ctl);
  const plot = new Plot(cd, { label: 'RECORDED', title: 'Falls warned before impact against false triggers per hour', sub: ' non-test participants, out of fold', height: 240,
    xLabel: 'false triggers per hour (log scale)', yLabel: 'falls warned before impact', xMin: lo, xMax: hi, yMin: 0, yMax: 1,
    xFmt: (x) => String(+(10 ** x).toPrecision(2)), yFmt: (y) => pct(y, 0), xHover: (x) => `${+(10 ** x).toPrecision(2)} false triggers / h`, cursorColor: C.amber });
  plot.line({ x: env.map((q) => Math.log10(q.fa)), y: env.map((q) => q.pre), step: true, color: C.cyan, width: 2, name: 'v3 trigger, best threshold at each budget', fmt: (y) => pct(y, 1) });
  const pt = (o) => (o && isNum(o.false_triggers_per_hour) && o.false_triggers_per_hour > 0 ? [Math.log10(o.false_triggers_per_hour)] : [null]);
  if (F.oof3) plot.scatter({ x: pt(F.oof3), y: [F.oof3.pre_impact_fraction], color: C.violet, r: 5, name: 'v3 chosen threshold', fmt: (y) => pct(y, 1) });
  if (F.oof4) plot.scatter({ x: pt(F.oof4), y: [F.oof4.pre_impact_fraction], color: C.mint, r: 5, shape: 'diamond', name: `v4 chosen threshold (${F.features4 || 'v4'} features)`, fmt: (y) => pct(y, 1) });
  if (isNum(F.target) && F.target > 0) plot.vline({ x: Math.log10(F.target), color: C.coral, dash: [5, 4], label: `provisional target ${fmt(F.target, 0)} / h (PLACEHOLDER)` });
  plot.draw();
  const sB = stat('False-trigger budget', 'TBD', '', 'RECORDED');
  const sP = stat('Falls warned before impact', 'TBD', '', 'RECORDED');
  const z = bestPreAt(F.curve, 0);
  const sZ = stat('With no false trigger at all', z ? pct(z.pre_impact, 1) : 'TBD', `in the ${fmt(F.hours, 1)} h of ordinary activity`, 'RECORDED');
  const update = (s) => {
    const fa = 10 ** s;
    const b = bestPreAt(F.curve, fa);
    const count = isNum(F.hours) ? Math.floor(fa * F.hours + 1e-9) : null;
    setStat(sB, `${+fa.toPrecision(2)} / h`, isNum(count) ? (count === 0 ? `fewer than one in ${fmt(F.hours, 1)} h (one = ${fmt(one, 2)} / h)` : `up to ${count} in ${fmt(F.hours, 1)} h`) : '');
    setStat(sP, b ? pct(b.pre_impact, 1) : 'TBD', b && isNum(F.nFalls) ? `${Math.round(b.pre_impact * F.nFalls)} of ${fmt(F.nFalls, 0)} falls; actual rate at that threshold ${fmt(b.fa_per_h, 2)} / h` : '');
    plot.setCursor(s);
  };
  const s0 = isNum(F.target) && F.target > 0 ? Math.log10(F.target) : 0;
  const sl = slider({ label: 'False triggers allowed per hour', min: lo, max: hi, step: 0.05, value: s0, format: (s) => `${+(10 ** s).toPrecision(2)} / h`, onInput: update });
  ctl.append(sl.node);
  cd.append(el('div.stat-row', sB, sP, sZ));
  const above = F.oof3 && F.oof4 && isNum(F.oof4.pre_impact_fraction) && isNum(F.oof3.pre_impact_fraction) && F.oof4.pre_impact_fraction > F.oof3.pre_impact_fraction
    && Math.abs(F.oof4.false_triggers_per_hour - F.oof3.false_triggers_per_hour) < 1e-9;
  cd.append(small(`The curve is a staircase because ${fmt(F.hours, 1)} h can only hold whole false triggers; below ${fmt(one, 2)} / h the budget means none.${above ? ' The v4 point sits above the v3 point at the same rate: the context features moved the trade-off, not just the threshold.' : ''}`));
  cd.append(next('More hours of ordinary activity, especially from older adults, to pin down rates near the target; a separate threshold for the chair-rise context could trade false triggers where they matter least.'));
  sl.init();
  return cd;
}

// ------------------------------------------------------------------ 5. direction by activity
function directionCard(M) {
  const D = M.dir;
  const cd = card('Fall direction by activity before the fall', 'RECORDED');
  if (!D.adopted || !D.t4 || !D.t4.by_group) { cd.append(el('div.pending', 'TBD: the v5 direction results are not available (real/v5/results_v5.json).')); return cd; }
  cd.append(para(`The adopted direction model (${D.adopted}${Array.isArray(D.avgOf) ? `, an average of ${D.avgOf.join(' and ')}` : ''}) names forward, backward or sideways at the moment the trigger fires, on held-out SisFall test falls. The grey bars are a baseline that only knows the activity before the fall: where the model beats it, it is reading the fall itself.`));
  let which = 'trig4';
  const ctl = el('div.ss-ctrls');
  cd.append(ctl);
  const bp = new BarPlot(cd, { label: 'RECORDED', title: 'Direction accuracy by activity before the fall', height: 270, vLabel: 'accuracy', vFmt: (v) => pct(v, 0), vMax: 1 });
  const weakEl = para('');
  cd.append(weakEl);
  const draw = () => {
    const T = which === 'trig4' ? D.t4 : D.t3, Bs = which === 'trig4' ? D.base4 : D.base3;
    const g = (T && T.by_group) || {}, ab = (Bs && Bs.activity_only_by_group) || {};
    const gs = Object.keys(g);
    bp.set({ categories: gs.map((k) => `${groupName(k)} (n ${g[k].n})`), horizontal: true, legend: true, valueLabels: true, valueFmt: (v) => pct(v, 0),
      series: [{ name: `${D.adopted} (adopted)`, color: C.cyan, values: gs.map((k) => g[k].accuracy) },
        { name: 'activity only (baseline)', color: C.faint, values: gs.map((k) => ab[k]) }] });
    const w = weakestGroup(g);
    weakEl.textContent = w ? `Weakest group: ${groupName(w)}, ${pct(g[w].accuracy, 1)} of ${g[w].n} falls (activity-only baseline ${pct(ab[w], 1)}; overall ${pct(T.accuracy, 1)} against ${pct(Bs && Bs.activity_only, 1)}).${w === 'getting_up' ? ' Getting up is the chair rise this robot watches.' : ''}` : '';
  };
  ctl.append(el('div.ss-ctrl', el('span.ss-lab', { text: 'Moments' }), seg([['trig4', 'v4 trigger (deployed)'], ['trig3', 'v3 trigger']], which, (v) => { which = v; draw(); })));
  draw();
  cd.append(el('div.stat-row',
    stat('Left vs right', 'TBD', 'no left/right labels yet: the team\'s staged falls will add them', 'TBD'),
    stat('Sideways falls called sideways (v4 moments)', pct(D.t4.lateral_recall, 0), `precision ${pct(D.t4.lateral_precision, 0)}`, 'RECORDED')));
  cd.append(next('More chair-rise falls (supervised team recordings onto mats) and left/right labels from the team\'s two blind raters, so the direction model learns the group it is weakest on and can say which side.'));
  return cd;
}

// ------------------------------------------------------------------ 6. camera
function cameraCard(M) {
  const K = M.cam;
  const cd = card('What the camera adds (UP-Fall)', 'RECORDED');
  if (!K.w || !K.wc) { cd.append(el('div.pending', 'TBD: the v4 UP-Fall results are not available (real/v4/results_v4_upfall.json).')); return cd; }
  const up = isNum(K.w.sensitivity_fall) && isNum(K.wc.sensitivity_fall) && K.wc.sensitivity_fall > K.w.sensitivity_fall;
  const fpUp = isNum(K.w.false_prompts_per_hour) && isNum(K.wc.false_prompts_per_hour) && K.wc.false_prompts_per_hour > K.w.false_prompts_per_hour;
  cd.append(para(`UP-Fall recorded a waist sensor and cameras together; each participant was held out in turn. Adding the camera ${up ? 'raised' : 'did not raise'} the share of falls detected, even though the published camera stream held a single motion value per camera. Our depth camera's full body keypoints will give the models far richer input.`));
  const bp = new BarPlot(cd, { label: 'RECORDED', title: 'Waist alone vs waist + camera (v4 models)', height: 220, vLabel: 'share of falls', vFmt: (v) => pct(v, 0), vMax: 1 });
  const cats = [['falls detected', 'sensitivity_fall', false], ['alert before impact', 'share_of_all_falls_cued_before_impact_marker', false], ['trigger before impact', 'pre_impact_fraction', true]];
  const val = (wc, pre, key) => get(wc ? (pre ? K.pwc : K.wc) : (pre ? K.pw : K.w), key);
  bp.set({ categories: cats.map((c) => c[0]), legend: true, valueLabels: true, valueFmt: (v) => pct(v, 0),
    series: [{ name: 'waist', color: C.violet, values: cats.map((c) => val(false, c[2], c[1])) },
      { name: 'waist + camera', color: C.cyan, values: cats.map((c) => val(true, c[2], c[1])) }] });
  const ci = (a, d = 1) => (Array.isArray(a) && isNum(a[0]) && isNum(a[1]) ? `[${pct(a[0], d)}, ${pct(a[1], d)}]` : '');
  const ci2 = (a) => (Array.isArray(a) && isNum(a[0]) && isNum(a[1]) ? `[${fmt(a[0], 2)}, ${fmt(a[1], 2)}]` : '');
  cd.append(table(null, [
    { key: (x) => x.name, label: 'inputs', cls: 'txt' },
    { key: (x) => `${pct(x.a.sensitivity_fall, 1)} ${ci(x.a.sensitivity_fall_ci95)}`, label: 'falls detected [95% CI]', num: true },
    { key: (x) => `${fmt(x.a.false_prompts_per_hour, 2)} ${ci2(x.a.false_prompts_per_hour_ci95)}`, label: 'false prompts / h [95% CI]', num: true },
    { key: (x) => `${pct(x.q && x.q.pre_impact_fraction, 1)} ${ci(x.q && x.q.pre_impact_ci95)}`, label: 'trigger before impact [95% CI]', num: true },
    { key: (x) => `${fmt(x.q && x.q.false_triggers_per_hour, 2)} ${ci2(x.q && x.q.false_triggers_per_hour_ci95)}`, label: 'false triggers / h [95% CI]', num: true },
  ], [{ name: 'waist', a: K.w, q: K.pw }, { name: 'waist + camera', a: K.wc, q: K.pwc }], { className: 'ablation' }));
  cd.append(next('Full body keypoints from the depth camera (trunk lean, hip height, which way the hips move) instead of one motion value per camera; the gain from keypoints is TBD until the team records with the camera.'));
  return cd;
}

// ------------------------------------------------------------------ launch angle (docs/design/projectile_opt.json)
function angleCard(po) {
  const cd = card('Choosing the launch angle (physics + machine learning)', 'SIMULATED', true);
  const o = po && po.optimal, su = po && po.surrogate;
  if (!o || !Array.isArray(po.curve)) { cd.append(el('div.pending', 'TBD: docs/design/projectile_opt.json is not available.')); return cd; }
  cd.append(para(`Proposed · bench tests planned. For every launch angle the simulation (quadratic air drag, RK4) finds the speed that lands the folded cushion on target, then scores it: the share of the RECORDED held-out falls whose head start covers latch + flight + settle, times the chance of landing on the cushion given the launcher's aiming and speed errors. The best angle maximises that product within the safety limits (launch speed, lob height, landing energy ≤ ${fmt(po.limits && po.limits.max_landing_energy_j, 0)} J, all PLACEHOLDER).`));
  const cv = po.curve.filter((r) => isNum(r.theta) && isNum(r.expected));
  const ok = cv.filter((r) => r.within_limits);
  const p = new Plot(cd, { label: 'SIMULATED', title: 'Share of recorded falls protected in time × chance of landing on the cushion, by launch angle', height: 240,
    xLabel: 'launch angle (degrees; negative = aimed slightly downward)', yLabel: 'expected share protected', yMin: 0, yMax: 1, yFmt: (v) => pct(v, 0) });
  p.line({ x: cv.map((r) => r.theta), y: cv.map((r) => r.expected), color: C.muted, name: 'all angles that reach the target', width: 1.2 });
  p.line({ x: ok.map((r) => r.theta), y: ok.map((r) => r.expected), color: C.cyan, name: 'within the safety limits', width: 2.2 });
  p.vline({ x: o.theta, color: C.amber, label: `optimum ${fmt(o.theta, 1)}°` });
  p.draw();
  const sg = el('div.ss-stats');
  sg.append(stat('optimal launch angle', `${fmt(o.theta, 1)}°`, `${fmt(o.v0 * 3.6, 0)} km/h, in place ${fmt(o.total_s, 2)} s after the trigger`, 'SIMULATED'),
    stat('recorded falls reached in time', pct(o.coverage, 0), `landing on target ${pct(o.p_hit, 1)} of the time`, 'SIMULATED'),
    stat('learned controller: angle error', su ? `${fmt(su.angle_mae_deg, 2)}°` : 'TBD', su ? `mean over ${su.n_test} new situations (trained on ${su.n_train})` : '', 'SIMULATED'),
    stat('learned controller: landing miss', su ? `${fmt(su.miss_median_m * 100, 0)} cm` : 'TBD', su ? `median; ${pct(su.within_tolerance, 0)} land within the cushion, ${fmt(su.batch_us_per_situation, 0)} µs per situation` : '', 'SIMULATED'));
  cd.append(sg);
  const sw = Array.isArray(po.energy_cap_sweep) ? po.energy_cap_sweep : [];
  if (sw.length) cd.append(table(null, [
    { key: (x) => `${fmt(x.max_landing_energy_j, 0)} J`, label: 'landing-energy limit (PLACEHOLDER)', cls: 'txt' },
    { key: (x) => `${fmt(x.theta, 2)}°`, label: 'optimal angle', num: true },
    { key: (x) => `${fmt(x.v0 * 3.6, 0)} km/h`, label: 'launch speed', num: true },
    { key: (x) => pct(x.coverage, 0), label: 'recorded falls in time', num: true }], sw, { className: 'ablation' }));
  cd.append(next('Every fall lands at its own distance with its own head start, so a gradient-boosted controller trained on thousands of solved situations picks the angle and speed for each one. The bench tests will measure the launcher\'s real errors and fix the landing-energy limit, which sets the optimum.'));
  return cd;
}

// ------------------------------------------------------------------ 7. roadmap
function roadmap(M) {
  const S = M.staging;
  const items = [
    { label: 'PLACEHOLDER', title: 'Bench-measured latch, deployment and inflation times', text: 'Launch, inflation and settle times are placeholders until the bench tests time them (trigger to protection in place, timestamped camera).',
      data: isNum(M.rev21Total) ? chip('PLACEHOLDER', `revision 2.1 launch: latch ${fmt(M.rev21Latch, 2)} s + deployment ${fmt(M.rev21Deploy, 2)} s`) : null },
    { label: 'DESIGN', title: 'Bench-measured staging time and cushion position', text: 'Time each cart from dock to cushion open and mark the final footprint on a floor grid, with no person present.',
      data: isNum(S.stagingS) ? chip('DESIGN', `target ${fmt(S.stagingS, 1)} s`) : null },
    { label: 'PLACEHOLDER', title: 'Hip airbag belt on the bench', text: 'Inflation time with a high-speed camera, dummy drops wearing the belt, false inflations when ordinary activity is replayed through the belt\'s trigger, and protection with the Bluetooth link lost.' },
    { label: 'PLACEHOLDER', title: 'Projectile launch, bench only', text: 'Trigger-to-landing time, landing position on a floor grid and impact energy into a weighted dummy; refusal when the path is not clear. Never fired toward a person.' },
    { label: 'TBD', title: 'Older-adult recordings', text: 'SisFall\'s falls are young adults falling onto mats; older adults recorded only ordinary activity. The trigger already fires more often for them, so their recordings matter for the false-trigger budget.',
      data: isNum(M.older.older) ? chip('RECORDED', `v4 trigger, non-test out of fold: ${fmt(M.older.older, 2)} / h older vs ${fmt(M.older.young, 2)} / h young`) : null },
    { label: 'TBD', title: 'Per-person calibration', text: 'Learn each person\'s own chair-rise pattern over the first days of use and adapt the trigger threshold within a fixed false-trigger budget. Not designed or tested yet.' },
    { label: 'DESIGN', title: 'Hinge height mid-unfold', text: 'Halfway through unfolding, a cushion panel stands up to about knee height in the illustration. It unfolds outward and only while the person is seated, but the real height and clearance must be checked on the bench.' },
    { label: 'DESIGN', title: 'Retract logic tests', text: 'The carts retract once the person has walked away from the chair or assist mode is off. The rule is simulated; bench tests with a mannequin in the lane are TBD.',
      data: isNum(S.awayM) ? chip('DESIGN', `more than ${fmt(S.awayM, 1)} m from the chair for ${fmt(S.awayS, 0)} s`) : null },
    { label: 'SIMULATED', title: 'EEG', text: `EEG appears only in the simulation so far; real EEG for falls needs volunteer recordings.${M.eeg && M.eeg.reason ? ` Results file: ${M.eeg.reason}` : ''}` },
    { label: 'DESIGN', title: 'Support arm (future work)', text: `The support arm never moves in this design and is shown only in a labelled future-work inset.${M.arm ? ` Simulation: arm ${M.arm}.` : ''}` },
    { label: 'TBD', title: 'Landing-point coverage', text: 'The proposal\'s primary measure: the share of staged sideways chair-rise falls whose landing point lies on a staged cushion, from the team\'s replays.' },
  ];
  const box = el('div.panel.ss-roadmap', { 'data-labeled': '1' });
  const list = el('ol.ss-road');
  let filter = 'all';
  const paint = () => {
    list.replaceChildren(...items.filter((it) => filter === 'all' || it.label === filter).map((it) => el('li.ss-road-item',
      el('div.ss-road-top', badge(it.label), el('strong', { text: it.title })), para(it.text), it.data || null)));
  };
  const labels = ['all', ...new Set(items.map((i) => i.label))];
  box.append(el('div.ss-road-head', el('h3', { text: 'Roadmap: further improvements' }),
    el('div.ss-ctrl', el('span.ss-lab', { text: 'Show' }), seg(labels.map((l) => [l, l]), filter, (v) => { filter = v; paint(); }))));
  box.append(small('Each item carries the label of where it stands today. None of these has a result yet; no number here is a promise.'));
  box.append(list);
  paint();
  return box;
}
