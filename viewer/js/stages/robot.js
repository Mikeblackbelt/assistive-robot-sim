import { el, C, seg, badge, fmt, isNum, LEVEL_NAMES, LEVEL_COLORS, tickIndex } from '../util.js';
import { Plot } from '../plot.js';
import { drawFrame, bounds } from '../skeleton.js';
import { sim, real, checks, timeControl, panel, stat } from './common.js';
import { render as renderBench } from './bench.js';

export const what = `
<p>The simulated scene puts the score to work, following proposal revision 2.1 (cushion launcher). The robot is <strong>parked in front of the chair</strong>, facing the person, outside the forward landing zone. Its two front-corner bays each hold a pre-inflated floor cushion on a spring sled.</p>
<ul>
<li><strong>Ordinary rise:</strong> the score stays low, the launcher stays disarmed and the robot stays quiet.</li>
<li><strong>Unsteady rise:</strong> sway grows and the score reaches Alert. The robot asks a question and <strong>arms</strong> the launcher on the side the person leans toward. The person recovers, the fast trigger never fires and <strong>nothing is launched</strong>.</li>
<li><strong>Sideways fall:</strong> the same rise, but the body keeps rotating. While the launcher is armed, the <strong>fast trigger</strong> checks every IMU sample: waist roll rate above a threshold for a short hold, the camera confirming a sideways lean on the same side, and a clear landing zone. When all three hold, the sled slides the cushion along the floor toward the predicted landing zone.</li>
</ul>
<p>Throughout, <strong>assist mode is on</strong> (with it off, the launcher stays disarmed), the <strong>base stays parked</strong> (speed 0 in every frame) and the <strong>support arm stays folded</strong>; the arm is future work. Act is logged and counts toward the caregiver rule; the launch does not wait for it.</p>`;

export const why = `
<p>A cushion only helps if it is flat on the floor before the person lands. The simulated fall makes that time budget visible: from the fast trigger to the impact mark there is only a fraction of a second. The latch delay and deployment time in this scene are <strong>placeholders</strong>; the proposal measures them on the bench, with a weighted dummy and no people near the launcher.</p>
<p>The score and the trigger thresholds in this scene are hand-written illustrative rules (SIMULATED), set before the scenarios were run, not trained or tuned. The fall, its impact mark and its landing points are simulated by construction.</p>`;

export async function render(host) {
  const data = { ordinary: await sim('ordinary'), unsteady: await sim('unsteady'), fall: await sim('fall') };
  if (!data.ordinary || !data.unsteady || !data.fall) { host.append(el('div.pending', 'sim_ordinary.json / sim_unsteady.json / sim_fall.json not available')); return; }
  const [results, v2] = await Promise.all([real('results.json'), real('v2/results_v2.json')]);
  let scenario = 'fall';
  let d = data[scenario];

  // ------------------------------------------------ scene + overlay
  const stageBox = el('div.robot-stage', { 'data-plot': '1', style: { height: 'clamp(340px, 46vh, 520px)' } });
  const canvas = el('canvas.scene', { 'aria-label': 'Robot scene' });
  const levelChip = el('span.chip.lvl0', { text: 'level: none' });
  const assist = el('span.assist', { text: 'ASSIST MODE: ON' });
  const launchChip = el('span.chip.lvl0', { text: 'launcher: disarmed' });
  const bubble = el('div.prompt-bubble', { role: 'status', 'aria-live': 'polite' });
  const hud = el('div.hud');
  const modeTag = el('span.hud', { text: 'loading scene…' });
  const overlay = el('div.robot-overlay',
    el('div.tl', levelChip, assist, launchChip, bubble),
    el('div.tr', el('div.plot-badge', { style: { position: 'static' } }, badge('SIMULATED')), modeTag),
    el('div.bl', hud));
  stageBox.append(canvas, overlay);

  const views = el('div.views');
  const xray = el('button.btn', { type: 'button', text: 'X-ray: off', 'aria-pressed': 'false' });
  const bar = el('div.toolbar', el('span.lbl', 'scenario'),
    seg([['ordinary', 'Ordinary rise (quiet pass)'], ['unsteady', 'Unsteady rise (recovers)'], ['fall', 'Sideways fall']], scenario,
      (v) => { scenario = v; d = data[v]; loadScene(); buildRibbon(); buildTiming(); tc.set(v === 'ordinary' ? 0 : 11); }),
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
    g.fillText('robot (parked, arm folded, cushion bays)', x - 10, sy - 10);
  }

  // ------------------------------------------------ state from the scenario file
  const state = { level: 0 };
  function stateAt(t) {
    const i = tickIndex(d.risk.t, t);
    const fi = Math.max(0, Math.min(d.cam.n - 1, Math.round((t - d.cam.t0) * d.cam.rate_hz)));
    const k = Math.max(0, i);
    return {
      i, t, level: i >= 0 ? d.risk.level[i] : 0, risk: i >= 0 ? d.risk.risk[i] : null, bg: i >= 0 ? d.risk.background[i] : null,
      assist: d.robot.assist_mode[k] === 1, speed: d.robot.base_speed_mps[k], care: i >= 0 && d.risk.caregiver[i] === 1,
      hips: d.cam.conf[fi][8] > 0, prompt: i >= 0 && d.risk.level[i] >= 2 ? d.robot.prompt : null,
      launch: launcherAt(t, i),
    };
  }
  // launcher state from the scenario file: armed per 1 s tick, launch events at sensor rate
  function launcherAt(t, i) {
    const L = d.robot.launcher;
    if (!L) return { state: 'n/a' };
    if (isNum(L.in_place_s) && t >= L.in_place_s) return { state: 'in place', side: L.side };
    if (isNum(L.launch_release_s) && t >= L.launch_release_s) return { state: 'launching', side: L.side };
    if (isNum(L.trigger_s) && t >= L.trigger_s) return { state: 'triggered', side: L.side };
    if (i >= 0 && L.armed[i] === 1) return { state: 'armed', side: L.armed_side[i] };
    return { state: 'disarmed' };
  }
  function paint(t) {
    const s = stateAt(t);
    state.level = s.level;
    levelChip.className = 'chip lvl' + s.level;
    levelChip.textContent = 'level: ' + LEVEL_NAMES[s.level];
    assist.className = 'assist' + (s.assist ? '' : ' off');
    assist.textContent = 'ASSIST MODE: ' + (s.assist ? 'ON' : 'OFF');
    const ls = s.launch.state;
    launchChip.className = 'chip ' + (ls === 'disarmed' || ls === 'n/a' ? 'lvl0' : ls === 'armed' ? 'lvl2' : 'lvl3');
    launchChip.textContent = 'launcher: ' + ls + (s.launch.side ? ' · ' + s.launch.side : '');
    bubble.classList.toggle('show', !!s.prompt);
    bubble.textContent = s.prompt ? `Robot: “${s.prompt}”` : '';
    hud.replaceChildren(
      el('span', 't ', el('b', { text: t.toFixed(1) + ' s' })), ' · risk ', el('b', { text: s.risk == null ? `— (first score at ${d.risk.t[0]} s)` : s.risk.toFixed(3) }),
      ' · base ', el('b', { text: isNum(s.speed) && s.speed === 0 ? 'parked (0.00 m/s)' : fmt(s.speed, 2, { unit: 'm/s' }) }),
      ' · arm ', el('b', { text: d.robot.arm }),
      ' · ', el('b', { text: s.hips ? 'camera OK' : 'Camera: hips not visible', style: { color: s.hips ? C.text : C.amber } }),
      ' · launcher ', el('b', { text: ls + (s.launch.side ? ' (' + s.launch.side + ')' : '') }),
      ...(s.level === 3 ? [el('span', ' · Act: ', el('b', { text: 'logged', style: { color: C.coral } }))] : []),
      ...(s.care ? [el('span', ' · ', el('b', { text: 'caregiver notified (time + check-in only)' }))] : []));
    if (scene) {
      try { scene.setTime(t); scene.render(); } catch (e) { console.warn('scene3d render failed, switching to 2D', e); scene = null; modeTag.textContent = '2D fallback view'; }
    }
    if (!scene && size.w) drawFallback(t);
    if (ribbon) ribbon.setCursor(t);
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
    if (d.risk.cue_s != null) ribbon.vline({ x: d.risk.cue_s, color: C.amber, label: `cue + armed ${d.risk.cue_s} s` });
    const L = d.robot.launcher;
    if (L && isNum(L.trigger_s)) ribbon.vline({ x: L.trigger_s, color: C.coral, label: `trigger ${L.trigger_s.toFixed(2)} s`, labelOffset: 16 });
    if (d.truth && isNum(d.truth.impact_mark)) ribbon.vline({ x: d.truth.impact_mark, color: C.text, label: `impact ${d.truth.impact_mark.toFixed(2)} s`, dash: [4, 3] });
    ribbon.legendItem('level strip: Monitor / Alert / Act', C.amber);
    ribbon.draw();
  }
  // ------------------------------------------------ launch timing (simulated fall) next to the real finding
  const timingHost = el('div');
  function buildTiming() {
    timingHost.replaceChildren();
    const F = data.fall.robot.launcher, T = data.fall.truth;
        const verdict = !isNum(F.margin_s) ? 'not launched'
      : F.margin_s >= 0 ? `${fmt(F.margin_s, 2)} s early` : `${fmt(-F.margin_s, 2)} s late`;
    const sim = panel('Launch timing in the simulated sideways fall', 'SIMULATED',
      el('div.stat-row',
        stat('fast trigger', fmt(F.trigger_s, 2, { unit: 's' }), `roll rate ${fmt(F.roll_rate_dps, 0)} deg/s, camera lean ${fmt(Math.abs(F.camera_side_lean_deg), 0)} deg`),
        stat('impact mark', fmt(T.impact_mark, 2, { unit: 's' }), 'first floor contact, by construction'),
        stat('time budget', fmt(F.budget_s, 2, { unit: 's' }), 'impact − trigger: the most latch + deployment may take'),
        stat('latch + deployment', fmt(F.latch_delay_s + F.deploy_s, 2, { unit: 's' }), `PLACEHOLDER: ${fmt(F.latch_delay_s, 2)} s latch + ${fmt(F.deploy_s, 2)} s deployment, to be measured on the bench`),
        stat('cushion in place', verdict, `vs the impact mark, using the placeholder values · launched ${F.side}, simulated fall side ${T.fall_side}`)),
      el('p.note', F.in_time_note));
    const row = results && (results.ablation || []).find((r) => r.id === 'waist_gbm');
    const c = row && row.cue_minus_impact_marker_s;
    const rec = panel('On real waist data', 'RECORDED',
      c ? el('p', `On SisFall test participants, the waist-only model's cue came after the automatic impact marker in ${c.after} of ${c.n} detected falls (median ${fmt(c.median, 2, { sign: true, unit: 's' })}). The launcher's fast trigger needs the camera and the team's own onset labels to do better; its real timing is TBD.`)
        : el('p.pending', 'results.json not available: TBD'),
      (() => {
        const P = v2 && v2.waist_preimpact;
        if (!P || !P.lead_s) return el('p.pending', 'Pre-impact model (v2): TBD');
        const need = F.latch_delay_s + F.deploy_s;
        const enough = (P.lead_s.values || []).filter((v) => v >= need).length;
        return el('p', `A pre-impact model that updates every ${fmt(P.hop_s, 1)} s (v2, waist only, no camera) triggered before the impact marker in ${fmt(100 * P.pre_impact_fraction, 1)}% of ${P.n_falls} test falls, with ${P.false_triggers} false triggers in ${fmt(P.monitored_hours_ordinary, 1)} h of everyday activity. Median head start: ${fmt(P.lead_s.median, 2)} s. Only ${enough} of ${P.n_falls} falls gave at least the ${fmt(need, 2)} s that the placeholder latch + deployment would take (stage 9).`);
      })());
    timingHost.append(el('div.grid2', sim, rec));
  }
  const tc = timeControl({ min: 0, max: data.unsteady.duration_s, value: 0, speed: 1, onTime: (t) => paint(t) });
  host.append(el('div.toolbar', el('span.lbl', 'time'), tc.node), ribbonHost);
  loadScene();
  buildRibbon();
  buildTiming();
  tc.set(11);
  host.append(timingHost);
  await renderBench(host);
  host.append(el('p.note', 'Levels come straight from the scenario file (risk.level); the launcher state comes from robot.launcher (armed per 1 s update, trigger and placement at sensor rate). In the unsteady rise and the fall the score jumps from Monitor directly to Act at the cue: the Alert rule needs two sustained updates, and on the second one the Act rule (score above Act and fast trunk motion) is already met.'));
  host.append(await checks((c) => /robot base speed|assist mode|peak illustrative risk|launch|cushion|landing|sled|caregiver/.test(c)));
}
