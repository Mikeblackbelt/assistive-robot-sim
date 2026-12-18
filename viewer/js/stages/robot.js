import { el, C, seg, badge, fmt, isNum, kv, LEVEL_NAMES, LEVEL_COLORS, tickIndex } from '../util.js';
import { Plot } from '../plot.js';
import { drawFrame, bounds } from '../skeleton.js';
import { sim, real, checks, timeControl, panel, stat } from './common.js';
import { render as renderBench } from './bench.js';

export const what = `
<p>The simulated scene follows <strong>design revision 3: staged cushions</strong>. The robot is <strong>parked in front of the chair</strong>, facing the person. Two low cushion carts sit in docks at its sides. Nothing is thrown or launched: the cushions are put in place <strong>before the person stands</strong>.</p>
<ul>
<li><strong>Staging, while the person is seated:</strong> when assist mode is on, the camera has seen the person seated in the chair for the confirmation time, and both cart lanes are clear, the carts drive slowly along the side lanes to the chair and unfold their cushions outward, one on each side. A cart waits while anything is in its lane.</li>
<li><strong>Hold through the rise:</strong> while the person sits and rises, the cushions stay where they are. If the rise starts before staging has finished, the carts stop where they are.</li>
<li><strong>Ordinary and unsteady rise:</strong> the score runs as before. In the unsteady rise it reaches Alert and the robot asks a question; the person recovers and nothing moves.</li>
<li><strong>Sideways fall:</strong> <strong>nothing moves at fall time</strong>. The pre-impact trigger gives a spoken cue and logs the predicted side, which is later compared with the cushion the person landed on. A detected fall sends the caregiver message: the time and a check-in request only, never video or EEG.</li>
<li><strong>Afterwards:</strong> the carts return to their docks once the person has walked away from the chair for a while, or when assist mode is turned off, and only when their path is clear.</li>
</ul>
<p>Throughout, <strong>assist mode is on</strong> (with it off, the carts never move), the <strong>base stays parked</strong> (speed 0 in every frame) and the <strong>support arm stays folded</strong>; the arm is future work. The revision 2.1 launcher, which slid a cushion out when the fast trigger fired, appears below only as the earlier design, for comparison.</p>`;

export const why = `
<p>In revision 2.1 the cushion was launched once a sideways fall was detected, so the latch and the deployment had to fit inside the trigger's head start: a fraction of a second, with placeholder timings. Revision 3 takes that race away. The cushions are already beside the chair when the person stands, nothing moves near a falling person, and the trigger only speaks and logs.</p>
<p>Cart speed, cushion size and unfold time are <strong>DESIGN</strong> targets chosen before any bench test (config/design_r3.json); none is measured. The score and the trigger thresholds in this scene are hand-written illustrative rules (SIMULATED), set before the scenarios were run, not trained or tuned. How long the person sat before the clip starts is a SIMULATED assumption.</p>`;

const SIDES = ['left', 'right'];
/** Distance each cart has travelled from its dock (m), summed from its simulated x / y track. */
function travelled(sd) {
  const out = new Array(sd.x.length);
  let acc = 0;
  for (let i = 0; i < sd.x.length; i++) {
    if (i > 0 && isNum(sd.x[i]) && isNum(sd.x[i - 1]) && isNum(sd.y[i]) && isNum(sd.y[i - 1])) acc += Math.hypot(sd.x[i] - sd.x[i - 1], sd.y[i] - sd.y[i - 1]);
    out[i] = acc;
  }
  return out;
}
/** Contiguous runs where either cart is moving: [[t0, t1], ...]. */
function movingRuns(st) {
  const runs = [];
  let start = null;
  for (let i = 0; i < st.t.length; i++) {
    const m = SIDES.some((s) => st.sides[s] && st.sides[s].moving[i] === 1);
    if (m && start == null) start = st.t[i];
    if (!m && start != null) { runs.push([start, st.t[i]]); start = null; }
  }
  if (start != null) runs.push([start, st.t[st.t.length - 1]]);
  return runs;
}
const sideName = (v) => (v ? String(v) : 'none');
const secs = (v, d = 1) => fmt(v, d, { unit: 's' });

export async function render(host) {
  const data = { ordinary: await sim('ordinary'), unsteady: await sim('unsteady'), fall: await sim('fall') };
  if (!data.ordinary || !data.unsteady || !data.fall) { host.append(el('div.pending', 'sim_ordinary.json / sim_unsteady.json / sim_fall.json not available')); return; }
  const [results, v2] = await Promise.all([real('results.json'), real('v2/results_v2.json')]);
  // check lists from sim_checks.json, split by design revision
  const isR3 = (c) => /\bcarts?\b|staged|staging|anything moves/.test(c);
  const isR21 = (c) => !isR3(c) && /launch|sled|cushion|landing|fast trigger/.test(c);
  const isCore = (c) => !isR3(c) && !isR21(c) && /robot base speed|assist mode on|peak illustrative risk|caregiver/.test(c);
  const [checksR3, checksR21, checksCore] = await Promise.all([checks(isR3), checks(isR21), checks(isCore)]);

  let scenario = 'fall';
  let d = data[scenario];
  const NAMES = { ordinary: 'ordinary rise', unsteady: 'unsteady rise', fall: 'sideways fall' };

  // ------------------------------------------------ scene + overlay
  const stageBox = el('div.robot-stage', { 'data-plot': '1', style: { height: 'clamp(340px, 46vh, 520px)' } });
  const canvas = el('canvas.scene', { 'aria-label': 'Robot scene' });
  const levelChip = el('span.chip.lvl0', { text: 'level: none' });
  const assist = el('span.assist', { text: 'ASSIST MODE: ON' });
  const cushionChip = el('span.chip.lvl0', { text: 'cushions: docked' });
  const bubble = el('div.prompt-bubble', { role: 'status', 'aria-live': 'polite' });
  const hud = el('div.hud');
  const modeTag = el('span.hud', { text: 'loading scene…' });
  const overlay = el('div.robot-overlay',
    el('div.tl', levelChip, assist, cushionChip, bubble),
    el('div.tr', el('div.plot-badge', { style: { position: 'static' } }, badge('SIMULATED')), modeTag),
    el('div.bl', hud));
  stageBox.append(canvas, overlay);

  const views = el('div.views');
  const xray = el('button.btn', { type: 'button', text: 'X-ray: off', 'aria-pressed': 'false' });
  const bar = el('div.toolbar', el('span.lbl', 'scenario'),
    seg([['ordinary', 'Ordinary rise (quiet pass)'], ['unsteady', 'Unsteady rise (recovers)'], ['fall', 'Sideways fall']], scenario,
      (v) => { scenario = v; d = data[v]; prepStaging(); loadScene(); buildRibbon(); buildStaging(); tc.set(v === 'ordinary' ? 0 : 11); }),
    el('span.lbl', 'view'), views);
  host.append(bar, stageBox);

  // ------------------------------------------------ 3D scene (other module) with 2D fallback
  let scene = null;
  try {
    const mod = await import('../scene3d.js');
    if (typeof mod.createRobotScene !== 'function') throw new Error('createRobotScene missing');
    scene = await mod.createRobotScene(canvas, { pixelRatio: Math.min(2, devicePixelRatio || 1), hud: false });
    if (!scene || typeof scene.render !== 'function') throw new Error('scene API missing');
    modeTag.textContent = '3D scene';
  } catch (e) {
    scene = null;
    modeTag.textContent = '2D fallback view (3D scene not available)';
    console.info('scene3d not available, using 2D fallback:', e && e.message);
  }
  if (scene) {
    for (const v of (Array.isArray(scene.views) ? scene.views : ['wide', 'closeup', 'xray', 'explode', 'safety'])) {
      const b = el('button.btn', { type: 'button', text: v });
      b.addEventListener('click', () => { try { scene.setView(v); scene.render(); } catch (e) { console.warn(e); } });
      views.append(b);
    }
    xray.addEventListener('click', () => {
      const on = xray.getAttribute('aria-pressed') !== 'true';
      xray.setAttribute('aria-pressed', String(on)); xray.textContent = 'X-ray: ' + (on ? 'on' : 'off');
      try { scene.setXray(on); scene.render(); } catch (e) { console.warn(e); }
    });
    views.append(xray);
  } else views.append(el('span.note', 'views need the 3D scene'));

  const fb = { b: null };
  function loadScene() {
    fb.b = bounds(d.cam.kp);
    if (scene) {
      try { scene.load(d); } catch (e) { console.warn('scene3d load failed, switching to 2D', e); scene = null; modeTag.textContent = '2D fallback view'; }
    }
  }
  const size = { w: 0, h: 0 };
  new ResizeObserver(() => {
    const r = stageBox.getBoundingClientRect();
    size.w = Math.round(r.width); size.h = Math.round(r.height);
    if (scene) { try { scene.resize(size.w, size.h); } catch (e) { console.warn(e); } }

    paint(tc ? tc.t : 0);
  }).observe(stageBox);

  let canvas2d = canvas;
  function drawFallback(t) {
    const dpr = devicePixelRatio || 1;
    let g = canvas2d.getContext('2d');
    if (!g) {
      // the 3D module already took a WebGL context on this canvas: swap in a fresh one
      const fresh = el('canvas.scene', { 'aria-label': 'Robot scene (2D fallback)' });
      canvas2d.replaceWith(fresh); canvas2d = fresh;
      g = fresh.getContext('2d');
    }
    if (canvas2d.width !== Math.round(size.w * dpr)) { canvas2d.width = Math.round(size.w * dpr); canvas2d.height = Math.round(size.h * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { w, h } = size;
    g.clearRect(0, 0, w, h);
    const i = Math.max(0, Math.min(d.cam.n - 1, Math.round((t - d.cam.t0) * d.cam.rate_hz)));
    const pw = Math.min(w * 0.62, h * 1.1);
    g.save(); g.translate((w - pw) / 2 - w * 0.08, 0);
    const geo = drawFrame(g, pw, h - 40, d.cam.kp[i], d.cam.conf[i], d.cam.bones, 'front', fb.b);
    g.restore();
    // parked robot glyph (illustration of the robot; not to scale)
    const x = (w - pw) / 2 - w * 0.08 + pw + 30, floor = h - 40 - 18;
    const s = geo.s;
    const lvl = state.level;
    g.strokeStyle = C.slate; g.lineWidth = 1.5; g.fillStyle = 'rgba(141,180,255,0.08)';
    const bw = 0.5 * s, bh = 0.18 * s, colH = 0.75 * s;
    g.beginPath(); g.roundRect(x, floor - bh, bw, bh, 6); g.fill(); g.stroke();
    g.beginPath(); g.arc(x + bw * 0.22, floor, 0.05 * s, 0, Math.PI * 2); g.arc(x + bw * 0.78, floor, 0.05 * s, 0, Math.PI * 2); g.stroke();
    g.strokeRect(x + bw * 0.4, floor - bh - colH, bw * 0.2, colH);
    const sx = x + bw * 0.1, sy = floor - bh - colH - 0.22 * s;
    g.fillStyle = lvl >= 2 ? (lvl === 3 ? 'rgba(255,127,106,0.25)' : 'rgba(243,181,74,0.22)') : 'rgba(79,214,236,0.12)';
    g.beginPath(); g.roundRect(sx, sy, bw * 0.8, 0.22 * s, 5); g.fill(); g.stroke();
    g.strokeStyle = C.muted; g.beginPath(); g.moveTo(x + bw * 0.4, floor - bh - colH * 0.6); g.lineTo(x + bw * 0.15, floor - bh - colH * 0.45); g.lineTo(x + bw * 0.38, floor - bh - colH * 0.3); g.stroke();
    g.font = '11px Consolas, monospace'; g.fillStyle = C.muted; g.textAlign = 'left';
    g.fillText('robot (parked, arm folded, cart docks)', x - 10, sy - 10);
    g.fillText(cushionChip.textContent, x - 10, sy - 24);
  }

  // ------------------------------------------------ staging series (revision 3) from robot.staging
  const stg = { st: null, dist: {} };
  function prepStaging() {
    const st = d.robot && d.robot.staging;
    stg.st = st && Array.isArray(st.t) && st.sides ? st : null;
    stg.dist = {};
    if (stg.st) for (const s of SIDES) if (stg.st.sides[s]) stg.dist[s] = travelled(stg.st.sides[s]);
  }
  function cushionsAt(t) {
    const st = stg.st;
    if (!st) return { text: 'cushions: n/a', cls: 'lvl0', moving: false };
    const i = Math.max(0, tickIndex(st.t, t));
    const per = SIDES.filter((s) => st.sides[s]).map((s) => {
      const sd = st.sides[s];
      const u = sd.unfold[i], mv = sd.moving[i] === 1, dist = stg.dist[s][i];
      const word = mv ? (isNum(u) && u > 0 ? 'unfolding' : 'driving') : isNum(u) && u >= 1 ? 'staged' : isNum(dist) && dist > 0.01 ? 'stopped' : 'docked';
      return { s, word, mv };
    });
    const moving = per.some((p) => p.mv);
    const same = per.every((p) => p.word === per[0].word);
    const text = 'cushions: ' + (same ? `${per[0].word} (${per.map((p) => p.s).join(' + ')})` : per.map((p) => `${p.s} ${p.word}`).join(' · '));
    const cls = per.every((p) => p.word === 'staged') ? 'ok' : moving ? 'lvl2' : 'lvl0';
    return { text, cls, moving };
  }

  // ------------------------------------------------ state from the scenario file
  const state = { level: 0 };
  function stateAt(t) {
    const i = tickIndex(d.risk.t, t);
    const fi = Math.max(0, Math.min(d.cam.n - 1, Math.round((t - d.cam.t0) * d.cam.rate_hz)));
    const k = Math.max(0, i);
    const trg = d.robot.trigger;
    return {
      i, t, level: i >= 0 ? d.risk.level[i] : 0, risk: i >= 0 ? d.risk.risk[i] : null, bg: i >= 0 ? d.risk.background[i] : null,
      assist: d.robot.assist_mode[k] === 1, speed: d.robot.base_speed_mps[k], care: i >= 0 && d.risk.caregiver[i] === 1,
      hips: d.cam.conf[fi][8] > 0, prompt: i >= 0 && d.risk.level[i] >= 2 ? d.robot.prompt : null,
      cushions: cushionsAt(t),
      trigger: trg && isNum(trg.trigger_s) && t >= trg.trigger_s ? trg : null,
    };
  }
  function paint(t) {
    const s = stateAt(t);
    state.level = s.level;
    levelChip.className = 'chip lvl' + s.level;
    levelChip.textContent = 'level: ' + LEVEL_NAMES[s.level];
    assist.className = 'assist' + (s.assist ? '' : ' off');
    assist.textContent = 'ASSIST MODE: ' + (s.assist ? 'ON' : 'OFF');
    cushionChip.className = 'chip ' + s.cushions.cls;
    cushionChip.textContent = s.cushions.text;
    bubble.classList.toggle('show', !!s.prompt);
    bubble.textContent = s.prompt ? `Robot: “${s.prompt}”` : '';
    hud.replaceChildren(
      el('span', 't ', el('b', { text: t.toFixed(1) + ' s' })), ' · risk ', el('b', { text: s.risk == null ? `— (first score at ${d.risk.t[0]} s)` : s.risk.toFixed(3) }),
      ' · base ', el('b', { text: isNum(s.speed) && s.speed === 0 ? 'parked (0.00 m/s)' : fmt(s.speed, 2, { unit: 'm/s' }) }),
      ' · arm ', el('b', { text: d.robot.arm }),
      ' · ', el('b', { text: s.hips ? 'camera OK' : 'Camera: hips not visible', style: { color: s.hips ? C.text : C.amber } }),
      ' · ', el('b', { text: s.cushions.text }),
      ...(s.trigger ? [el('span', ' · trigger: ', el('b', { text: `spoken cue, predicted side ${sideName(s.trigger.side)} logged`, style: { color: C.coral } }))] : []),
      ...(s.level === 3 ? [el('span', ' · Act: ', el('b', { text: 'logged', style: { color: C.coral } }))] : []),
      ...(s.care ? [el('span', ' · ', el('b', { text: 'caregiver notified (time + check-in only)' }))] : []));
    if (scene) {
      try { scene.setTime(t); scene.render(); } catch (e) { console.warn('scene3d render failed, switching to 2D', e); scene = null; modeTag.textContent = '2D fallback view'; }
    }
    if (!scene && size.w) drawFallback(t);
    if (ribbon) ribbon.setCursor(t);
    if (stagePlot) stagePlot.setCursor(t);
  }

  // ------------------------------------------------ risk ribbon
  const ribbonHost = el('div');
  let ribbon = null;
  function buildRibbon() {
    ribbonHost.replaceChildren();
    const th = d.risk.thresholds;
    ribbon = new Plot(ribbonHost, { label: 'SIMULATED', title: 'Risk ribbon', sub: '(illustrative rule, 1 s updates)', height: 170, xLabel: 'time (s)', yLabel: 'risk', yMin: 0, yMax: 1.05, xMin: 0, xMax: d.duration_s });
    ribbon.strip({ x: d.risk.t, w: 1, align: 'end', values: d.risk.level, color: (v) => (v ? LEVEL_COLORS[v] : null), height: 7, top: true });
    ribbon.line({ x: d.risk.t, y: d.risk.background, color: C.muted, name: 'background (30 s average)', dash: [3, 3], width: 1.2 });
    ribbon.line({ x: d.risk.t, y: d.risk.risk, color: C.cyan, name: 'risk', width: 2, step: true, fill: 'rgba(79,214,236,0.08)' });
    ribbon.hline({ y: th.monitor, color: C.amberPale, label: `Monitor ${th.monitor}`, noRange: true });
    ribbon.hline({ y: th.alert, color: C.amber, label: `Alert ${th.alert}`, noRange: true });
    ribbon.hline({ y: th.act, color: C.coral, label: `Act ${th.act}`, noRange: true });
    if (isNum(d.risk.cue_s)) ribbon.vline({ x: d.risk.cue_s, color: C.amber, label: `Alert question ${d.risk.cue_s} s` });
    const trg = d.robot.trigger;
    if (trg && isNum(trg.trigger_s)) ribbon.vline({ x: trg.trigger_s, color: C.coral, label: `trigger: cue + side ${trg.trigger_s.toFixed(2)} s`, labelOffset: 16 });
    if (d.truth && isNum(d.truth.impact_mark)) ribbon.vline({ x: d.truth.impact_mark, color: C.text, label: `impact ${d.truth.impact_mark.toFixed(2)} s`, dash: [4, 3] });
    ribbon.legendItem('level strip: Monitor / Alert / Act', C.amber);
    ribbon.draw();
  }

  // ------------------------------------------------ revision 3: staging timeline (SIMULATED)
  const stagingHost = el('div');
  let stagePlot = null;
  function buildStaging() {
    stagingHost.replaceChildren();
    stagePlot = null;
    const st = stg.st, T = d.truth || {}, R = d.robot;
    const box = panel(`Revision 3: cushion staging timeline (simulated ${NAMES[scenario]})`, 'SIMULATED');
    box.dataset.qa = 'staging';
    stagingHost.append(box);
    if (!st) { box.append(el('div.pending', 'robot.staging is not in this scenario file: TBD')); return; }
    const ev = st.events || {};
    const t0 = st.t[0], t1 = st.t[st.t.length - 1];
    const dmax = Math.max(0.1, ...SIDES.filter((s) => stg.dist[s]).map((s) => stg.dist[s][stg.dist[s].length - 1]));
    const plotHost = el('div');
    box.append(plotHost);
    stagePlot = new Plot(plotHost, {
      label: st.label === 'SIMULATED' ? 'SIMULATED' : 'TBD', title: 'Cart distance from its dock and cushion unfold, against scenario time',
      sub: `(0.1 s ticks; the clip starts at 0 s, the person was seated from ${secs(st.seated_since_s)})`, height: 260,
      xLabel: 'scenario time (s)', yLabel: 'distance from dock (m)', xMin: t0, xMax: t1, yMin: 0, yMax: dmax * 1.12,
      y2: { label: 'unfold (0 folded, 1 open)', color: C.mint, min: 0, max: 1.12 },
    });
    for (const [a, b] of movingRuns(st)) stagePlot.band({ x0: a, x1: b, color: 'rgba(243,181,74,0.07)', label: 'carts moving', labelColor: C.amber, noRange: true });
    if (isNum(T.rise_start) && isNum(T.rise_end)) stagePlot.band({ x0: T.rise_start, x1: T.rise_end, color: 'rgba(141,180,255,0.10)', label: 'rise', labelColor: C.blue, noRange: true });
    const sty = { left: { c: C.cyan, dash: null, u: C.mint, ud: [2, 3] }, right: { c: C.amber, dash: [6, 4], u: C.coral, ud: [6, 3] } };
    for (const s of SIDES) {
      if (!st.sides[s]) continue;
      stagePlot.line({ x: st.t, y: stg.dist[s], color: sty[s].c, dash: sty[s].dash, width: 2, name: `${s} cart distance (m)`, fmt: (v) => fmt(v, 2) + ' m' });
    }
    for (const s of SIDES) {
      if (!st.sides[s]) continue;
      stagePlot.line({ x: st.t, y: st.sides[s].unfold, y2: true, color: sty[s].u, dash: sty[s].ud, width: 1.6, name: `${s} unfold`, fmt: (v) => fmt(v, 2) });
    }
    const vl = (x, color, label, dash) => { if (isNum(x) && x >= t0 && x <= t1) stagePlot.vline({ x, color, label: `${label} ${secs(x, 2)}`, dash }); };
    vl(ev.start_s, C.mint, 'seated confirmed, carts start');
    vl(ev.staged_s, C.slate, 'cushions staged');
    vl(T.rise_start, C.blue, 'rise starts');
    vl(R.trigger && R.trigger.trigger_s, C.coral, 'trigger: cue + side');
    vl(T.impact_mark, C.text, 'impact', [4, 3]);
    vl(R.fall_detected_s, C.violet, 'fall detected: caregiver message');
    vl(ev.retract_start_s, C.muted, 'retract starts');
    stagePlot.draw();
    if (tc) stagePlot.setCursor(tc.t);

    // derived from the series above: margin before the rise, movement after it
    const rise = T.rise_start;
    let afterRise = 0;
    if (isNum(rise)) for (let i = 0; i < st.t.length; i++) if (st.t[i] >= rise) for (const s of SIDES) if (st.sides[s] && st.sides[s].moving[i] === 1) afterRise++;
    const trg = R.trigger;
    const holds = Array.isArray(st.holds) ? st.holds : [];
    const reasons = [...new Set(holds.map((h) => h.reason).filter(Boolean))];
    const cm = R.caregiver_message;
    box.append(el('div.stat-row', { style: { marginTop: '10px' } },
      stat('carts start', secs(ev.start_s), `after the person is seen seated for ${secs(st.rules && st.rules.seat_confirm_s)} with assist mode on`),
      stat('cushions staged', secs(ev.staged_s), `left ${secs(ev.staged_left_s)} · right ${secs(ev.staged_right_s)}`),
      stat('staged before the rise by', isNum(rise) && isNum(ev.staged_s) ? secs(rise - ev.staged_s) : 'TBD', `rise starts at ${secs(rise)}`),
      stat('cart or hinge movement after the rise starts', isNum(rise) ? `${afterRise} ticks` : 'TBD', 'counted from the moving flags of both carts'),
      stat('pre-impact trigger', trg && isNum(trg.trigger_s) ? secs(trg.trigger_s, 2) : 'did not fire',
        trg && isNum(trg.trigger_s) ? `spoken cue; predicted side ${sideName(trg.side)} logged${T.fall_side ? `, simulated fall side ${T.fall_side}` : ''}; no hardware released` : 'no cue, nothing logged'),
      stat('caregiver message', isNum(R.fall_detected_s) ? secs(R.fall_detected_s) : 'not sent',
        cm ? `carries: ${(cm.fields || []).join(' + ')}; never: ${(cm.excluded || []).join(', ')}` : 'TBD')));
    box.append(el('p.note', { style: { marginTop: '8px' }, text: `Waits for a blocked lane in this scenario: ${holds.length ? `${holds.length} held ticks (${reasons.join(', ')})` : 'none'}. Seated from ${secs(st.seated_since_s)}: ${st.seated_since_note || 'SIMULATED assumption'}. Speeds, sizes and unfold time: ${st.design || 'config/design_r3.json'}.` }));

    const rules = st.rules || {};
    const rp = panel('Staging rules', 'DESIGN', kv([
      ['seated before the carts start', secs(rules.seat_confirm_s)],
      ['retract after the person is farther than', isNum(rules.away_m) && isNum(rules.away_s) ? `${fmt(rules.away_m, 1)} m from the chair for ${secs(rules.away_s)}` : 'TBD'],
      ['path clear means', rules.path_clear || 'TBD'],
      ['floor-level keypoint below', fmt(rules.floor_z_m, 2, { unit: 'm' })],
      ['source', rules.source || 'TBD'],
    ]));
    const grid = el('div.grid2', { style: { marginTop: '12px' } }, rp, el('div', el('p.note', 'Revision 3 checks'), checksR3));
    stagingHost.append(grid);
  }

  // ------------------------------------------------ earlier design (revision 2.1): launch timing, for comparison
  const timingHost = el('div');
  function buildTiming() {
    timingHost.replaceChildren();
    const F = data.fall.robot.launcher, T = data.fall.truth;
    timingHost.append(el('h3', { text: 'Earlier design (revision 2.1), for comparison', style: { fontSize: '15px', marginTop: '22px' } }),
      el('p.note', { text: `${data.fall.robot.launcher_note || 'revision 2.1, kept for comparison only'}. In revision 2.1 a spring sled slid a cushion toward the predicted landing zone when the fast trigger fired; the panels below show why that race was tight.` }));
    if (!F) { timingHost.append(el('div.pending', 'robot.launcher is not in sim_fall.json: TBD')); return; }
    const verdict = !isNum(F.margin_s) ? 'not launched'
      : F.margin_s >= 0 ? `${fmt(F.margin_s, 2)} s early` : `${fmt(-F.margin_s, 2)} s late`;
    const simP = panel('Earlier design (revision 2.1), for comparison: launch timing in the simulated sideways fall', 'SIMULATED',
      el('div.stat-row',
        stat('fast trigger', fmt(F.trigger_s, 2, { unit: 's' }), `roll rate ${fmt(F.roll_rate_dps, 0)} deg/s, camera lean ${fmt(Math.abs(F.camera_side_lean_deg), 0)} deg`),
        stat('impact mark', fmt(T.impact_mark, 2, { unit: 's' }), 'first floor contact, by construction'),
        stat('time budget', fmt(F.budget_s, 2, { unit: 's' }), 'impact − trigger: the most latch + deployment may take'),
        stat('latch + deployment', fmt(F.latch_delay_s + F.deploy_s, 2, { unit: 's' }), `PLACEHOLDER: ${fmt(F.latch_delay_s, 2)} s latch + ${fmt(F.deploy_s, 2)} s deployment, never measured`),
        stat('cushion in place', verdict, `vs the impact mark, using the placeholder values · launched ${sideName(F.side)}, simulated fall side ${sideName(T.fall_side)}`)),
      el('p.note', F.in_time_note || ''));
    const row = results && (results.ablation || []).find((r) => r.id === 'waist_gbm');
    const c = row && row.cue_minus_impact_marker_s;
    const rec = panel('Earlier design (revision 2.1), for comparison: head start on real waist data', 'RECORDED',
      c ? el('p', `On SisFall test participants, the waist-only model's cue came after the automatic impact marker in ${c.after} of ${c.n} detected falls (median ${fmt(c.median, 2, { sign: true, unit: 's' })}).`)
        : el('p.pending', 'results.json not available: TBD'),
      (() => {
        const P = v2 && v2.waist_preimpact;
        if (!P || !P.lead_s) return el('p.pending', 'Pre-impact model (v2): TBD');
        const need = F.latch_delay_s + F.deploy_s;
        const enough = (P.lead_s.values || []).filter((v) => v >= need).length;
        return el('p', `A pre-impact model that updates every ${fmt(P.hop_s, 1)} s (v2, waist only, no camera) triggered before the impact marker in ${fmt(100 * P.pre_impact_fraction, 1)}% of ${P.n_falls} test falls, with ${P.false_triggers} false triggers in ${fmt(P.monitored_hours_ordinary, 1)} h of everyday activity. Median head start: ${fmt(P.lead_s.median, 2)} s. Only ${enough} of ${P.n_falls} falls gave at least the ${fmt(need, 2)} s that the placeholder latch + deployment would take. Revision 3 removes this race: the cushions are staged before the rise.`);
      })());
    timingHost.append(el('div.grid2', simP, rec), el('p.note', { style: { marginTop: '10px' } }, 'Revision 2.1 checks (earlier design)'), checksR21);
  }

  const tc = timeControl({ min: 0, max: data.unsteady.duration_s, value: 0, speed: 1, onTime: (t) => paint(t) });
  host.append(el('div.toolbar', el('span.lbl', 'time'), tc.node), ribbonHost, stagingHost);
  prepStaging();
  loadScene();
  buildRibbon();
  buildStaging();
  buildTiming();
  tc.set(11);
  host.append(el('p.note', 'Levels come straight from the scenario file (risk.level). The cushion state comes from robot.staging (0.1 s ticks from before the clip starts), the trigger from robot.trigger and the caregiver message from robot.fall_detected_s. In the unsteady rise and the fall the score jumps from Monitor directly to Act at the Alert question: the Alert rule needs two sustained updates, and on the second one the Act rule (score above Act and fast trunk motion) is already met.'));
  host.append(el('p.note', 'Robot invariants (every revision)'), checksCore);
  host.append(timingHost);
  await renderBench(host);
}
