import { el, C, seg, badge, fmt, isNum, LEVEL_NAMES, LEVEL_COLORS, tickIndex } from '../util.js';
import { Plot } from '../plot.js';
import { drawFrame, bounds } from '../skeleton.js';
import { sim, checks, timeControl } from './common.js';

export const what = `
<p>The simulated scene puts the score to work. In the <strong>ordinary rise</strong> the score stays low and the robot stays quiet. In the <strong>unsteady rise</strong> the sideways sway grows, the score crosses the Alert threshold, and the robot <strong>asks</strong> a question instead of acting.</p>
<p>Throughout the demo <strong>assist mode is on</strong>, the <strong>base stays parked</strong> (speed 0 in every frame) and the <strong>support arm stays folded</strong>; it is future work. The Act level means “slow down and hold position”, which for a parked base changes nothing physically.</p>`;

export const why = `
<p>The behaviour is the product: a robot that rolls toward someone who is already unsteady can cause the fall it is meant to prevent. Asking first keeps the person in control, and parking the base keeps the first demo safe enough to run with volunteers.</p>
<p>The score in this scene is an illustrative hand-written rule (SIMULATED), not the trained model.</p>`;

export async function render(host) {
  const data = { ordinary: await sim('ordinary'), unsteady: await sim('unsteady') };
  if (!data.ordinary || !data.unsteady) { host.append(el('div.pending', 'sim_ordinary.json / sim_unsteady.json not available')); return; }
  let scenario = 'unsteady';
  let d = data[scenario];

  // ------------------------------------------------ scene + overlay
  const stageBox = el('div.robot-stage', { 'data-plot': '1', style: { height: 'clamp(340px, 46vh, 520px)' } });
  const canvas = el('canvas.scene', { 'aria-label': 'Robot scene' });
  const levelChip = el('span.chip.lvl0', { text: 'level: none' });
  const assist = el('span.assist', { text: 'ASSIST MODE: ON' });
  const bubble = el('div.prompt-bubble', { role: 'status', 'aria-live': 'polite' });
  const hud = el('div.hud');
  const modeTag = el('span.hud', { text: 'loading scene…' });
  const overlay = el('div.robot-overlay',
    el('div.tl', levelChip, assist, bubble),
    el('div.tr', el('div.plot-badge', { style: { position: 'static' } }, badge('SIMULATED')), modeTag),
    el('div.bl', hud));
  stageBox.append(canvas, overlay);

  const views = el('div.views');
  const xray = el('button.btn', { type: 'button', text: 'X-ray: off', 'aria-pressed': 'false' });
  const bar = el('div.toolbar', el('span.lbl', 'scenario'),
    seg([['ordinary', 'Ordinary rise (quiet pass)'], ['unsteady', 'Unsteady rise']], scenario, (v) => { scenario = v; d = data[v]; loadScene(); buildRibbon(); tc.set(0); }),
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
    g.fillText('robot (parked, arm folded)', x - 10, floor + 0.12 * s + 8);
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
    };
  }
  function paint(t) {
    const s = stateAt(t);
    state.level = s.level;
    levelChip.className = 'chip lvl' + s.level;
    levelChip.textContent = 'level: ' + LEVEL_NAMES[s.level];
    assist.className = 'assist' + (s.assist ? '' : ' off');
    assist.textContent = 'ASSIST MODE: ' + (s.assist ? 'ON' : 'OFF');
    bubble.classList.toggle('show', !!s.prompt);
    bubble.textContent = s.prompt ? `Robot: “${s.prompt}”` : '';
    hud.replaceChildren(
      el('span', 't ', el('b', { text: t.toFixed(1) + ' s' })), ' · risk ', el('b', { text: s.risk == null ? `— (first score at ${d.risk.t[0]} s)` : s.risk.toFixed(3) }),
      ' · base ', el('b', { text: isNum(s.speed) && s.speed === 0 ? 'parked (0.00 m/s)' : fmt(s.speed, 2, { unit: 'm/s' }) }),
      ' · arm ', el('b', { text: d.robot.arm }),
      ' · ', el('b', { text: s.hips ? 'camera OK' : 'Camera: hips not visible', style: { color: s.hips ? C.text : C.amber } }),
      ...(s.level === 3 ? [el('span', ' · Act: ', el('b', { text: 'hold position', style: { color: C.coral } }))] : []),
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
    if (d.risk.cue_s != null) ribbon.vline({ x: d.risk.cue_s, color: C.amber, label: `cue ${d.risk.cue_s} s` });
    ribbon.legendItem('level strip: Monitor / Alert / Act', C.amber);
    ribbon.draw();
  }
  const tc = timeControl({ min: 0, max: data.unsteady.duration_s, value: 0, speed: 1, onTime: (t) => paint(t) });
  host.append(el('div.toolbar', el('span.lbl', 'time'), tc.node), ribbonHost);
  loadScene();
  buildRibbon();
  tc.set(scenario === 'unsteady' ? 11 : 0);
  host.append(el('p.note', 'Levels come straight from the scenario file (risk.level). In the unsteady rise the score jumps from Monitor directly to Act at the cue: the Alert rule needs two sustained updates, and on the second one the Act rule (score above Act and fast trunk motion) is already met.'));
  host.append(await checks((c) => /robot base speed|assist mode|peak illustrative risk/.test(c)));
}
