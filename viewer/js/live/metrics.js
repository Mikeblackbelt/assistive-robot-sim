// Live metrics sidebar: one card per signal or robot state, all read from the scenario file
// (SIMULATED) and synced to the scenario time. Arrays are prepared once per scenario.
import { el, badge, C } from '../util.js';
import { sparkCanvas, drawSpark } from './spark.js';

export const LEVELS = ['None', 'Monitor', 'Alert', 'Act'];
const SIDES = ['left', 'right'];
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => (fin(v) ? v : NaN);
/** Format a live value; anything missing or non-finite shows as an em dash, never NaN. */
export const f = (v, d = 2, unit = '') => (fin(v) ? (v < 0 && +v.toFixed(d) === 0 ? 0 : v).toFixed(d) + (unit ? ' ' + unit : '') : '—');
const fs = (v, d = 2) => (fin(v) ? f(v, d, 's') : '—');

// ------------------------------------------------------------------ preparation (once per scenario)
function range(arrs, robust = false) {
  let vals = [];
  for (const a of arrs) for (let i = 0; i < a.length; i += robust ? 3 : 1) if (fin(a[i])) vals.push(a[i]);
  if (!vals.length) return [0, 1];
  let lo, hi;
  if (robust) {
    vals.sort((p, q) => p - q);
    lo = vals[Math.floor(vals.length * 0.005)]; hi = vals[Math.floor(vals.length * 0.995)];
  } else {
    lo = Infinity; hi = -Infinity;
    for (const v of vals) { if (v < lo) lo = v; if (v > hi) hi = v; }
  }
  const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.1 || 1;
  return [lo - pad, hi + pad];
}

export function prepStreams(d) {
  const I = d.imu, n = I.acc.length;
  const A = [0, 1, 2].map(() => new Float32Array(n)), G = [0, 1, 2].map(() => new Float32Array(n)), M = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = I.acc[i] || [], g = I.gyro[i] || [];
    for (let k = 0; k < 3; k++) { A[k][i] = num(a[k]); G[k][i] = num(g[k]); }
    M[i] = Math.hypot(A[0][i], A[1][i], A[2][i]);
  }
  const Cm = d.cam, nc = Cm.kp.length;
  const P = [0, 1, 2].map(() => new Float32Array(nc)), fwd = new Float32Array(nc), lat = new Float32Array(nc), hips = new Uint8Array(nc);
  for (let i = 0; i < nc; i++) {
    const kp = Cm.kp[i] || [], cf = (Cm.conf && Cm.conf[i]) || [];
    const h = kp[8], nk = kp[1];
    const ok = h && cf[8] > 0 && fin(h[0]) && fin(h[1]) && fin(h[2]);
    hips[i] = ok ? 1 : 0;
    for (let k = 0; k < 3; k++) P[k][i] = ok ? h[k] : NaN;
    // trunk lean from Neck - MidHip, as in src/arsim/motion.py trunk_angles (x forward, y left, z up)
    if (ok && nk && cf[1] > 0 && fin(nk[0]) && fin(nk[2])) {
      const vx = nk[0] - h[0], vy = nk[1] - h[1], vz = nk[2] - h[2];
      fwd[i] = (Math.atan2(vx, vz) * 180) / Math.PI;
      lat[i] = (Math.atan2(vy, vz) * 180) / Math.PI;
    } else { fwd[i] = NaN; lat[i] = NaN; }
  }
  const E = d.eeg;
  const e7 = Float32Array.from(E.AF7, num), e8 = Float32Array.from(E.AF8, num);
  const S = d.insole;
  const ll = Float32Array.from(S.load_l, num), lr = Float32Array.from(S.load_r, num);
  const cx = Float32Array.from(S.cop_x, num), cy = Float32Array.from(S.cop_y, num);
  return {
    imu: { t0: I.t0, rate: I.rate_hz, A, G, M, rA: range([...A, M]), rG: range(G) },
    cam: { t0: Cm.t0, rate: Cm.rate_hz, P, fwd, lat, hips, rP: range(P), rL: range([fwd, lat]) },
    eeg: { t0: E.t0, rate: E.rate_hz, e7, e8, r: range([e7, e8], true) },
    ins: { t0: S.t0, rate: S.rate_hz, assumed: !!S.rate_assumed, ll, lr, cx, cy, r: range([ll, lr]) },
  };
}

/** Sample index of a uniform stream at t, or -1 before its first sample (t0). */
function at(st, t, n) {
  const i = Math.round((t - st.t0) * st.rate);
  if (t < st.t0 - 0.5 / st.rate) return -1;
  return Math.min(n - 1, Math.max(0, i));
}
/** Index of the last tick <= t (or -1). */
export function tickAt(ticks, t) {
  let lo = 0, hi = ticks.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (ticks[m] <= t + 1e-9) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans;
}

// ------------------------------------------------------------------ cart staging (robot.staging or a what-if variant)
export function prepStaging(S) {
  if (!S || !Array.isArray(S.t) || !S.t.length || !S.sides) return null;
  const n = S.t.length, t0 = S.t[0], dt = n > 1 ? (S.t[n - 1] - t0) / (n - 1) : 0.1;
  const sides = {};
  for (const side of SIDES) {
    const s = S.sides[side];
    if (!s || !Array.isArray(s.x) || s.x.length !== n) continue;
    const dist = new Float32Array(n);
    for (let i = 0; i < n; i++) dist[i] = Math.hypot(s.x[i] - s.x[0], s.y[i] - s.y[0]);
    const holds = new Map();
    for (const h of Array.isArray(S.holds) ? S.holds : []) if (h && h.side === side && fin(h.t)) holds.set(Math.round((h.t - t0) / dt), h.reason || 'path not clear');
    sides[side] = { s, dist, holds };
  }
  return { S, n, t0, dt, sides, ev: S.events || {} };
}
function phaseAt(t, start, staged, retract, docked) {
  if (retract !== null && t >= retract) return docked !== null && t >= docked ? 'docked' : 'returning';
  if (staged !== null && t >= staged) return 'staged';
  if (start !== null && t >= start) return 'driving out';
  return 'docked';
}
const nn = (v) => (fin(v) ? v : null);
/** One cart at t: poses interpolated between the 0.1 s samples; phase from the events (as scene3d.js). */
export function cartAt(P, side, t) {
  const c = P && P.sides[side];
  if (!c) return null;
  const f0 = Math.min(Math.max((t - P.t0) / P.dt, 0), P.n - 1);
  const i0 = Math.floor(f0), i1 = Math.min(i0 + 1, P.n - 1), a = f0 - i0;
  const j = a > 1e-6 ? i1 : i0;
  const L = (arr) => arr[i0] + (arr[i1] - arr[i0]) * a;
  const ev = P.ev;
  const startEff = fin(ev.start_s) ? ev.start_s - P.dt : null;
  const retractEff = fin(ev.retract_start_s) ? ev.retract_start_s - P.dt : null;
  const unfold = Math.min(1, Math.max(0, L(c.s.unfold)));
  const reason = c.holds.get(j);
  return {
    dist: L(c.dist), unfold, moving: c.s.moving[j] === 1 || c.s.moving[j] === true,
    held: reason !== undefined, reason: reason || null,
    phase: phaseAt(t, startEff, nn(ev[`staged_${side}_s`]), retractEff, nn(ev[`docked_${side}_s`])),
  };
}
/** Runs where either cart moves: [[t0, t1], ...] (for the timeline track). */
export function movingRuns(P) {
  const runs = [];
  if (!P) return runs;
  let start = null;
  for (let i = 0; i < P.n; i++) {
    const m = SIDES.some((s) => P.sides[s] && (P.sides[s].s.moving[i] === 1 || P.sides[s].s.moving[i] === true));
    const t = P.S.t[i];
    if (m && start === null) start = t - P.dt;
    if (!m && start !== null) { runs.push([start, t - P.dt]); start = null; }
  }
  if (start !== null) runs.push([start, P.S.t[P.n - 1]]);
  return runs;
}

// ------------------------------------------------------------------ card scaffolding
function card(key, title, sub) {
  const node = el('div.lcard', { 'data-plot': '1', 'data-card': key, role: 'group', 'aria-label': title + ' (SIMULATED)' },
    el('div.lcard-head', el('h3', { text: title }), el('div.plot-badge', badge('SIMULATED'))));
  if (sub) node.append(el('p.lcard-sub', { text: typeof sub === 'string' ? sub : '' }));
  return node;
}
/** Subtitle that depends on the data (stream rates are read from the file, never typed). */
function setSub(node, txt) { const p = node.querySelector('.lcard-sub'); if (p && p.textContent !== txt) p.textContent = txt; }
const hz = (r) => (fin(r) ? `${+r.toFixed(1)} Hz` : 'rate TBD');
function readout(label, color) {
  const v = el('b.v', { text: '—' });
  const node = el('div.rd', el('span.k', color ? el('i.dot', { style: { background: color } }) : null, label), v);
  return { node, set: (txt) => { if (v.textContent !== txt) v.textContent = txt; } };
}
function line(cls = 'lcard-line') {
  const n = el('p.' + cls);
  return { node: n, set: (txt) => { if (n.textContent !== txt) n.textContent = txt; } };
}
const setState = (node, s) => { if (node.dataset.state !== s) node.dataset.state = s; };

// ------------------------------------------------------------------ the cards
/**
 * Build every card into `host`. Returns { update(t, ctx), redraw() } where ctx =
 * { d (scenario data, possibly a what-if copy), P (prepStreams), stg (prepStaging) }.
 */
export function buildCards(host) {
  const cards = [];
  const add = (c) => { cards.push(c); host.append(c.node); };
  const pre = (t, st) => t < st.t0 - 0.5 / st.rate;
  const preText = (st) => `Seated: the recording starts at ${f(st.t0, 2)} s; the scene shows the person seated before it.`;

  // --- waist IMU
  {
    const node = card('imu', 'Waist IMU', true);
    const ax = readout('acc x', C.cyan), ay = readout('acc y', C.blue), az = readout('acc z', C.violet), am = readout('|a|', C.amber);
    const gx = readout('gyro x', C.cyan), gy = readout('gyro y', C.blue), gz = readout('gyro z', C.violet);
    const sa = sparkCanvas(50, 'acceleration'), sg = sparkCanvas(42, 'gyroscope');
    const note = line();
    node.append(el('div.rds.r4', ax.node, ay.node, az.node, am.node), sa, el('div.rds.r3', gx.node, gy.node, gz.node), sg, note.node);
    add({
      node, update(t, { P }) {
        const s = P.imu, i = at(s, t, s.M.length);
        setSub(node, `acceleration (g) and gyroscope (deg/s), ${hz(s.rate)}`);
        const v = (arr) => (i < 0 ? NaN : arr[i]);
        ax.set(f(v(s.A[0]), 2)); ay.set(f(v(s.A[1]), 2)); az.set(f(v(s.A[2]), 2)); am.set(f(v(s.M), 2, 'g'));
        gx.set(f(v(s.G[0]), 0)); gy.set(f(v(s.G[1]), 0)); gz.set(f(v(s.G[2]), 0, '°/s'));
        note.set(i < 0 ? preText(s) : 'Last 4 s; the faint part after the cursor is still to come.');
        const win = [t - 4, t + 1];
        drawSpark(sa, { t, win, yMin: s.rA[0], yMax: s.rA[1], unit: 'g', recStart: s.t0, series: [
          { t0: s.t0, rate: s.rate, arr: s.A[0], color: C.cyan, width: 1 }, { t0: s.t0, rate: s.rate, arr: s.A[1], color: C.blue, width: 1 },
          { t0: s.t0, rate: s.rate, arr: s.A[2], color: C.violet, width: 1 }, { t0: s.t0, rate: s.rate, arr: s.M, color: C.amber, width: 1.5 }] });
        drawSpark(sg, { t, win, yMin: s.rG[0], yMax: s.rG[1], unit: '°/s', recStart: s.t0, series: [0, 1, 2].map((k) => ({ t0: s.t0, rate: s.rate, arr: s.G[k], color: [C.cyan, C.blue, C.violet][k], width: 1 })) });
      },
    });
  }

  // --- waist position (pelvis keypoint from the depth camera) + trunk lean / roll
  {
    const node = card('waist', 'Waist position', true);
    const px = readout('x', C.cyan), py = readout('y', C.blue), pz = readout('z (height)', C.mint);
    const lf = readout('lean fwd', C.violet), lr = readout('roll (+ left)', C.amber);
    const sp = sparkCanvas(46, 'pelvis position'), sl = sparkCanvas(40, 'trunk lean');
    const note = line();
    node.append(el('div.rds.r3', px.node, py.node, pz.node), sp, el('div.rds.r2', lf.node, lr.node), sl, note.node);
    add({
      node, update(t, { P }) {
        const s = P.cam, i = at(s, t, s.hips.length);
        setSub(node, `pelvis (MidHip keypoint) from the depth camera, ${hz(s.rate)}; x forward, y left, z up`);
        const v = (arr) => (i < 0 ? NaN : arr[i]);
        const hidden = i >= 0 && !s.hips[i];
        px.set(f(v(s.P[0]), 2, 'm')); py.set(f(v(s.P[1]), 2, 'm')); pz.set(f(v(s.P[2]), 2, 'm'));
        lf.set(f(v(s.fwd), 1, '°')); lr.set(f(v(s.lat), 1, '°'));
        setState(node, i < 0 ? 'before' : hidden ? 'hidden' : 'ok');
        note.set(i < 0 ? preText(s) : hidden ? 'Camera: hips not visible in this frame, so position and lean are blank.' : 'Lean and roll from the Neck to MidHip vector (last 6 s).');
        const win = [t - 6, t + 1.5];
        drawSpark(sp, { t, win, yMin: s.rP[0], yMax: s.rP[1], unit: 'm', recStart: s.t0, series: [0, 1, 2].map((k) => ({ t0: s.t0, rate: s.rate, arr: s.P[k], color: [C.cyan, C.blue, C.mint][k], width: 1.3 })) });
        drawSpark(sl, { t, win, yMin: s.rL[0], yMax: s.rL[1], unit: '°', recStart: s.t0, series: [
          { t0: s.t0, rate: s.rate, arr: s.fwd, color: C.violet, width: 1.3 }, { t0: s.t0, rate: s.rate, arr: s.lat, color: C.amber, width: 1.3 }] });
      },
    });
  }

  // --- EEG
  {
    const node = card('eeg', 'EEG (frontal headband)', true);
    const a7 = readout('AF7', C.cyan), a8 = readout('AF8', C.violet), r7 = readout('AF7 rms'), r8 = readout('AF8 rms');
    const sp = sparkCanvas(58, 'EEG');
    const note = line();
    node.append(el('div.rds.r4', a7.node, a8.node, r7.node, r8.node), sp, note.node);
    const rms = (arr, i, n) => { let q = 0, m = 0; for (let k = Math.max(0, i - n + 1); k <= i; k++) if (fin(arr[k])) { q += arr[k] * arr[k]; m++; } return m ? Math.sqrt(q / m) : NaN; };
    add({
      node, update(t, { P }) {
        const s = P.eeg, i = at(s, t, s.e7.length);
        setSub(node, `AF7 and AF8 now and rms over the last 2 s (µV), ${hz(s.rate)}`);
        a7.set(f(i < 0 ? NaN : s.e7[i], 1)); a8.set(f(i < 0 ? NaN : s.e8[i], 1));
        const w = Math.round(2 * s.rate);
        r7.set(f(i < 0 ? NaN : rms(s.e7, i, w), 1)); r8.set(f(i < 0 ? NaN : rms(s.e8, i, w), 1));
        note.set(i < 0 ? preText(s) : 'Used for context only; EEG never leaves the device.');
        drawSpark(sp, { t, win: [t - 2, t + 0.4], yMin: s.r[0], yMax: s.r[1], unit: 'µV', recStart: s.t0, series: [
          { t0: s.t0, rate: s.rate, arr: s.e7, color: C.cyan, width: 1 }, { t0: s.t0, rate: s.rate, arr: s.e8, color: C.violet, width: 1 }] });
      },
    });
  }

  // --- insoles
  {
    const node = card('insole', 'Insoles', 'load per foot and centre of pressure (m)');
    const ll = readout('load L', C.cyan), lr = readout('load R', C.blue), cx = readout('COP x'), cy = readout('COP y');
    const sp = sparkCanvas(44, 'insole load');
    const note = line();
    node.append(el('div.rds.r4', ll.node, lr.node, cx.node, cy.node), sp, note.node);
    add({
      node, update(t, { P }) {
        const s = P.ins, i = at(s, t, s.ll.length);
        const v = (arr) => (i < 0 ? NaN : arr[i]);
        ll.set(f(v(s.ll), 2)); lr.set(f(v(s.lr), 2)); cx.set(f(v(s.cx), 2)); cy.set(f(v(s.cy), 2));
        note.set(i < 0 ? preText(s) : s.assumed ? 'The insole rate is not in the proposal; the simulator assumes one.' : 'Last 4 s.');
        drawSpark(sp, { t, win: [t - 4, t + 1], yMin: s.r[0], yMax: s.r[1], recStart: s.t0, series: [
          { t0: s.t0, rate: s.rate, arr: s.ll, color: C.cyan, width: 1.4 }, { t0: s.t0, rate: s.rate, arr: s.lr, color: C.blue, width: 1.4 }] });
      },
    });
  }

  // --- illustrative risk score
  {
    const node = card('risk', 'Risk score (illustrative)', true);
    const val = readout('score', C.cyan), lvl = el('span.chip.lvl0', { text: 'None' });
    const lean = readout('lean (score input)'), sway = readout('sway ratio');
    const sp = sparkCanvas(50, 'risk');
    const th = line('lcard-sub');
    const note = line();
    node.append(el('div.rds.r4', val.node, el('div.rd', el('span.k', 'level'), lvl), lean.node, sway.node), sp, th.node, note.node);
    add({
      node, update(t, { d }) {
        const R = d.risk, i = tickAt(R.t, t);
        const dt = R.t.length > 1 ? R.t[1] - R.t[0] : NaN;
        setSub(node, `hand-written rule, updated every ${f(dt, 0, 's')}`);
        const L = i >= 0 ? R.level[i] : 0;
        val.set(i >= 0 ? f(R.risk[i], 3) : '—');
        lean.set(i >= 0 ? f(R.lean_deg[i], 1, '°') : '—'); sway.set(i >= 0 ? f(R.sway_ratio[i], 2) : '—');
        const cls = 'chip lvl' + (fin(L) ? L : 0);
        if (lvl.className !== cls) lvl.className = cls;
        lvl.textContent = LEVELS[L] || 'None';
        setState(node, LEVELS[L] || 'None');
        const T = R.thresholds || {};
        th.set(`Thresholds: Monitor ${f(T.monitor, 2)} · Alert ${f(T.alert, 2)} · Act ${f(T.act, 2)}. Illustrative SIMULATED thresholds, set before the scenarios were run; not trained or tuned.`);
        const prompt = L >= 2 && d.robot.prompt ? `Robot asks: “${d.robot.prompt}”` : '';
        note.set(i < 0 ? `No score yet: the first score is at ${fs(R.t[0], 0)}.` : prompt || (fin(R.cue_s) ? `Alert question in this scenario at ${fs(R.cue_s, 1)}.` : 'No Alert question in this scenario.'));
        drawSpark(sp, { t, win: [t - 12, t + 3], yMin: 0, yMax: 1.05, recStart: 0,
          hlines: [{ y: T.monitor, color: C.amberPale }, { y: T.alert, color: C.amber }, { y: T.act, color: C.coral }],
          series: [{ x: R.t, arr: R.risk, color: C.cyan, width: 1.6 }] });
      },
    });
  }

  // --- pre-impact trigger
  {
    const node = card('trigger', 'Pre-impact trigger', 'spoken cue and logged side only; no hardware is released');
    const SUBS = { carts: 'spoken cue and logged side only; no hardware is released',
      airbag: 'proposal: the belt runs this trigger itself and inflates the hip airbags',
      projectile: 'proposal: the robot releases the cushion launcher (best case, untested)' };
    const AFTER = { carts: 'Nothing moves: the cushions were staged before the rise.',
      airbag: 'Proposal: the belt inflates both hip airbags (see Protection).',
      projectile: 'Proposal: the folded cushion is launched toward the landing point (see Protection).' };
    const st = readout('state'), at_ = readout('fired at'), side = readout('predicted side'), land = readout('simulated fall side');
    const note = line();
    node.append(el('div.rds.r2', st.node, at_.node), el('div.rds.r2', side.node, land.node), note.node);
    add({
      node, update(t, { d, plan }) {
        const T = d.robot.trigger || {}, ts = T.trigger_s, tr = d.truth || {};
        const mode = (plan && plan.mode) || 'carts';
        setSub(node, SUBS[mode] || SUBS.carts);
        if (!fin(ts)) {
          setState(node, 'none'); st.set('does not fire'); at_.set('—'); side.set('—');
          note.set('The trigger does not fire in this scenario: no cue, nothing logged.');
        } else if (t >= ts) {
          setState(node, 'fired'); st.set('fired'); at_.set(fs(ts, 2)); side.set(T.side || '—');
          note.set(`Spoken cue given and predicted side ${T.side || 'unknown'} logged. ${plan && plan.status === 'assist-off' ? 'Assist mode is off: nothing deploys.' : AFTER[mode] || AFTER.carts}`);
        } else {
          setState(node, 'waiting'); st.set('not yet'); at_.set('—'); side.set('—');
          note.set('Watching the waist IMU and camera for a fast sideways fall.');
        }
        land.set(fin(tr.impact_mark) && t >= tr.impact_mark && tr.fall_side ? String(tr.fall_side) : '—');
      },
    });
  }

  // --- cushion carts
  {
    const node = card('carts', 'Cushion carts', 'revision 3: staged while the person is seated');
    const rows = {};
    const tb = el('div.cart-rows');
    for (const s of SIDES) {
      const ph = el('b', { text: '—' }), di = el('span', { text: '—' }), un = el('span', { text: '—' }), mv = el('span.mv', { text: '—' });
      const bar = el('i.ubar', el('i'));
      rows[s] = { ph, di, un, mv, bar };
      tb.append(el('div.cart-row', el('span.side', { text: s }), ph, di, el('span.unf', bar, un), mv));
    }
    const note = line();
    node.append(el('div.cart-row.hdr', el('span', 'side'), el('span', 'phase'), el('span', 'from dock'), el('span', 'unfold'), el('span', 'motion')), tb, note.node);
    add({
      node, update(t, { stg, d, plan }) {
        if (!stg) { note.set('robot.staging is not in this file: TBD'); return; }
        if (plan && plan.mode && plan.mode !== 'carts') {
          for (const s of SIDES) {
            const r = rows[s];
            for (const n of [r.ph, r.di, r.un, r.mv]) if (n.textContent !== '—') n.textContent = '—';
            r.mv.className = 'mv'; r.bar.firstChild.style.width = '0%';
          }
          setState(node, 'unused');
          note.set('Not used with this proposal: the scene shows the proposal instead of the staged carts (the primary design).');
          return;
        }
        let anyMove = false, anyHeld = false;
        for (const s of SIDES) {
          const c = cartAt(stg, s, t), r = rows[s];
          if (!c) continue;
          const set = (n, txt) => { if (n.textContent !== txt) n.textContent = txt; };
          set(r.ph, c.phase); set(r.di, f(c.dist, 2, 'm')); set(r.un, f(c.unfold * 100, 0, '%'));
          set(r.mv, c.held ? `held: ${c.reason}` : c.moving ? 'moving' : 'still');
          r.mv.className = 'mv' + (c.held ? ' held' : c.moving ? ' moving' : '');
          r.bar.firstChild.style.width = (c.unfold * 100).toFixed(1) + '%';
          anyMove = anyMove || c.moving; anyHeld = anyHeld || c.held;
        }
        setState(node, anyHeld ? 'held' : anyMove ? 'moving' : 'still');
        const ev = stg.ev, rise = d.truth && d.truth.rise_start;
        note.set(stg.S.note ? `What-if: ${stg.S.note}.` : fin(ev.staged_s) ? `Staged at ${fs(ev.staged_s, 1)}${fin(rise) ? `, before the rise at ${fs(rise, 1)}` : ''}; nothing moves from the rise on.` : 'The carts are not staged in this run.');
      },
    });
  }

  // --- assist mode and base
  {
    const node = card('assist', 'Assist mode and base', 'robot state at the current 1 s update');
    const am = readout('assist mode'), bs = readout('base speed'), arm = readout('support arm');
    node.append(el('div.rds.r3', am.node, bs.node, arm.node));
    add({
      node, update(t, { d }) {
        const k = Math.max(0, tickAt(d.risk.t, t));
        const on = d.robot.assist_mode[k] === 1;
        am.set(on ? 'ON' : 'OFF'); setState(node, on ? 'on' : 'off');
        const v = d.robot.base_speed_mps[k];
        bs.set(fin(v) ? (v === 0 ? `${f(v, 2, 'm/s')} (parked)` : f(v, 2, 'm/s')) : '—');
        arm.set(String(d.robot.arm || '—').split(' (')[0]);
      },
    });
  }

  // --- caregiver message
  {
    const node = card('caregiver', 'Caregiver message', 'sent after a detected fall');
    const st = readout('state'), fl = readout('carries'), ex = readout('never carries');
    const note = line();
    node.append(el('div.rds.r2', st.node, fl.node), el('div.rds.r2', ex.node), note.node);
    add({
      node, update(t, { d }) {
        const ts = d.robot.fall_detected_s, cm = d.robot.caregiver_message || {};
        const sent = fin(ts) && t >= ts;
        setState(node, sent ? 'sent' : 'not-sent');
        st.set(sent ? `sent at ${fs(ts, 1)}` : 'not sent');
        fl.set((cm.fields || []).join(' + ') || '—');
        ex.set((cm.excluded || []).join(', ') || '—');
        note.set(sent ? 'Only the time and a check-in request. No video, EEG or clips are ever sent.' : fin(ts) ? `Sent once a fall is detected: ${d.robot.fall_detected_rule || 'rule TBD'}.` : 'No fall is detected in this scenario, so nothing is sent.');
      },
    });
  }

  return {
    update(t, ctx) { for (const c of cards) { try { c.update(t, ctx); } catch (e) { console.error('live card', e); } } },
  };
}
