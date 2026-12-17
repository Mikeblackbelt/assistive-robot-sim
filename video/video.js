// Composes the 3D scene (viewer/js/scene3d.js) with a 2D overlay for the SIMULATED walkthrough
// videos. Every frame is a pure function of the frame index: window.renderFrame(i).
// Every number drawn comes from viewer/data (simulation JSON, sources.json) or from the
// storyboard's clock mapping; captions come from captions.json through captions-lib.js.
import { createRobotScene } from '../viewer/js/scene3d.js';
import { resolve, buildCtx, fmt } from './captions-lib.js';

const W = 1920, H = 1080;
const COL = {
  cyan: '#38d6ff', cyanDim: 'rgba(56,214,255,0.55)', amber: '#ffb547', coral: '#ff8a6e',
  text: '#eef4fb', muted: '#8fa4bf', faint: 'rgba(143,164,191,0.45)', panel: 'rgba(12,22,40,0.66)',
  panelEdge: 'rgba(120,190,255,0.22)', white: '#ffffff',
};
const FONT = 'Bahnschrift, "Segoe UI", system-ui, sans-serif';
const MONO = 'Bahnschrift, Consolas, "Cascadia Mono", monospace';
const LEVEL_COL = [COL.cyanDim, COL.cyan, COL.amber, COL.coral];

const q = new URLSearchParams(location.search);
const CUT = q.get('cut') === 'hero' ? 'hero' : '60';

const getJSON = async (u) => (await fetch(u, { cache: 'no-store' })).json();
const [board, caps, ordinary, unsteady, fall, sources, features, results] = await Promise.all([
  getJSON('storyboard.json'), getJSON('captions.json'), getJSON('../viewer/data/sim_ordinary.json'),
  getJSON('../viewer/data/sim_unsteady.json'), getJSON('../viewer/data/sim_fall.json'), getJSON('../viewer/data/sources.json'),
  getJSON('../viewer/data/sim_features.json'), getJSON('../viewer/data/real/results.json'),
]);
const DATA = { ordinary, unsteady, fall };
const ctx = buildCtx({ ordinary, unsteady, fall, sources, features, results });
const cut = board.cuts[CUT];
const FPS = board.fps;
const captions = caps[CUT].map((c) => ({ ...c, resolved: resolve(c.text, ctx) }));
const R = (s) => resolve(s, ctx);

const glCanvas = document.getElementById('gl');
const ov = document.getElementById('ov');
const g = ov.getContext('2d');
const api = await createRobotScene(glCanvas, { pixelRatio: 1, hud: false });
api.resize(W, H);
const gl = api.renderer.getContext();
const dbg = gl.getExtension('WEBGL_debug_renderer_info');
window.glRenderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'webgl';

// ---------------------------------------------------------------- helpers
const clamp = (x, a, b) => Math.min(Math.max(x, a), b);
const ease = (u) => { u = clamp(u, 0, 1); return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2; };
function pw(keys, u, def = 0) {
  if (!keys || !keys.length) return def;
  if (u <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (u <= keys[i][0]) {
      const [t0, v0] = keys[i - 1], [t1, v1] = keys[i];
      return v0 + (v1 - v0) * (u - t0) / Math.max(t1 - t0, 1e-9);
    }
  }
  return keys[keys.length - 1][1];
}
function slope(keys, u) {
  for (let i = 1; i < keys.length; i++) {
    if (u < keys[i][0] || i === keys.length - 1) {
      const [t0, v0] = keys[i - 1], [t1, v1] = keys[i];
      return (v1 - v0) / Math.max(t1 - t0, 1e-9);
    }
  }
  return 0;
}
function rr(x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); }
function panel(x, y, w, h, { alpha = 1, edge = COL.panelEdge, fill = COL.panel, r = 16 } = {}) {
  g.save(); g.globalAlpha *= alpha;
  rr(x, y, w, h, r); g.fillStyle = fill; g.fill();
  g.strokeStyle = edge; g.lineWidth = 1.5; g.stroke();
  // glass highlight
  const hl = g.createLinearGradient(0, y, 0, y + 40);
  hl.addColorStop(0, 'rgba(255,255,255,0.07)'); hl.addColorStop(1, 'rgba(255,255,255,0)');
  rr(x + 1, y + 1, w - 2, Math.min(40, h - 2), r); g.fillStyle = hl; g.fill();
  g.restore();
}
function text(s, x, y, { size = 28, weight = 500, color = COL.text, align = 'left', base = 'alphabetic', font = FONT, alpha = 1 } = {}) {
  g.save(); g.globalAlpha *= alpha;
  g.font = `${weight} ${size}px ${font}`; g.fillStyle = color; g.textAlign = align; g.textBaseline = base;
  g.fillText(s, x, y); g.restore();
}
function measure(s, size, weight = 500, font = FONT) { g.font = `${weight} ${size}px ${font}`; return g.measureText(s).width; }
function wrap(s, maxW, size, weight = 500) {
  g.font = `${weight} ${size}px ${FONT}`;
  const out = [];
  for (const para of s.split('\n')) {
    let cur = '';
    for (const w of para.split(/\s+/)) {
      const t = cur ? cur + ' ' + w : w;
      if (g.measureText(t).width > maxW && cur) { out.push(cur); cur = w; } else cur = t;
    }
    out.push(cur);
  }
  return out;
}
function pill(x, y, label, { fg = COL.white, border = 'rgba(255,255,255,0.7)', size = 26, bg = 'rgba(8,15,28,0.82)' } = {}) {
  const w = measure(label, size, 700) + 34;
  g.save(); rr(x, y, w, size + 22, 12); g.fillStyle = bg; g.fill(); g.strokeStyle = border; g.lineWidth = 2; g.stroke(); g.restore();
  text(label, x + 17, y + size + 4, { size, weight: 700, color: fg });
  return w;
}
const n1 = (v) => (v === null || v === undefined ? '—' : Number(v).toFixed(1));
const n2 = (v) => (v === null || v === undefined ? '—' : Number(v).toFixed(2));

// deterministic film grain tiles (seeded LCG; no Math.random)
const grainTiles = [0].map((k) => {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const cg = c.getContext('2d'); const img = cg.createImageData(256, 256);
  let s = 1234567 + k * 7919;
  for (let i = 0; i < img.data.length; i += 4) {
    s = (1103515245 * s + 12345) >>> 0;
    const v = (s >>> 16) & 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
  }
  cg.putImageData(img, 0, 0);
  return g.createPattern(c, 'repeat');
});

// stream helpers
function series(stream, get, t0, t1) {
  const out = [];
  const a = Math.max(0, Math.floor((t0 - stream.t0) * stream.rate_hz));
  const b = Math.min(stream.n - 1, Math.ceil((t1 - stream.t0) * stream.rate_hz));
  for (let i = a; i <= b; i++) out.push([stream.t0 + i / stream.rate_hz, get(i)]);
  return out;
}
function rangeOf(arrs, lo = 0.005, hi = 0.995) {
  const v = arrs.flat().filter((x) => x !== null && Number.isFinite(x)).sort((a, b) => a - b);
  const a = v[Math.floor(lo * (v.length - 1))], b = v[Math.floor(hi * (v.length - 1))];
  const pad = (b - a) * 0.12 || 1;
  return [a - pad, b + pad];
}
const STRIPS = {};
for (const [name, d] of Object.entries(DATA)) {
  STRIPS[name] = [
    { label: 'Waist IMU · acceleration (g)', rate: `${d.imu.rate_hz} Hz`, stream: d.imu,
      ch: [0, 1, 2].map((k) => (i) => d.imu.acc[i][k]), names: ['x', 'y', 'z'] },
    { label: 'Waist IMU · gyro (deg/s)', rate: `${d.imu.rate_hz} Hz`, stream: d.imu,
      ch: [0, 1].map((k) => (i) => d.imu.gyro[i][k]), names: ['roll', 'pitch'] },
    { label: 'EEG AF7 / AF8 (µV, raw)', rate: `${d.eeg.rate_hz} Hz`, stream: d.eeg,
      ch: [(i) => d.eeg.AF7[i], (i) => d.eeg.AF8[i]], names: ['AF7', 'AF8'] },
    { label: 'Camera · MidHip / Neck height (m)', rate: `${d.cam.rate_hz} fps`, stream: d.cam,
      ch: [(i) => (d.cam.conf[i][8] > 0 ? d.cam.kp[i][8][2] : null), (i) => (d.cam.conf[i][1] > 0 ? d.cam.kp[i][1][2] : null)], names: ['MidHip', 'Neck'] },
    { label: 'Insole load L / R (× body wt)', rate: `${d.insole.rate_hz} Hz (assumed)`, stream: d.insole,
      ch: [(i) => d.insole.load_l[i], (i) => d.insole.load_r[i]], names: ['L', 'R'] },
  ];
  for (const s of STRIPS[name]) {
    const all = s.ch.map((f) => Array.from({ length: s.stream.n }, (_, i) => f(i)));
    s.range = rangeOf(all);
  }
}
const SHADES = [COL.cyan, '#8fe6ff', '#2a8fb0'];

// launcher state from the scenario file: armed per 1 s tick, launch events at sensor rate
function launcherAt(d, t) {
  const L = d.robot.launcher;
  if (!L) return null;
  if (L.in_place_s !== null && t >= L.in_place_s) return { state: 'CUSHION IN PLACE', side: L.side, col: COL.coral };
  if (L.trigger_s !== null && t >= L.trigger_s) return { state: 'LAUNCHED', side: L.side, col: COL.coral };
  let i = -1;
  for (let k = 0; k < d.risk.t.length; k++) if (d.risk.t[k] <= t + 1e-9) i = k;
  if (i >= 0 && L.armed[i] === 1) return { state: 'ARMED', side: L.armed_side[i], col: COL.amber };
  return { state: 'DISARMED', side: null, col: COL.muted };
}

// ---------------------------------------------------------------- overlay pieces
function drawTopBar(scene, st, simT, speed, d) {
  let x = 80;
  x += pill(x, 40, 'SIMULATED') + 14;
  if (st) x += pill(x, 40, st.assistMode ? 'ASSIST MODE: ON' : 'ASSIST MODE: OFF', { fg: COL.cyan, border: 'rgba(56,214,255,0.85)' }) + 14;
  const ls = st && d ? launcherAt(d, simT) : null;
  if (ls) pill(x, 40, `LAUNCHER: ${ls.state}${ls.side ? ' · ' + ls.side.toUpperCase() : ''}`, { fg: ls.col, border: ls.col });
  if (st && !st.hipsVisible) pill(80, 104, 'Camera: hips not visible', { fg: COL.text, border: 'rgba(238,244,251,0.6)', size: 24 });
  if (['sensing', 'scenario', 'timeline', 'safety'].includes(scene.kind)) {
    const sp = Math.abs(speed) < 1e-6 ? 'paused' : `${speed.toFixed(speed < 0.995 ? 2 : 1)}×`;
    const label = `${scene.scenario.toUpperCase()} SCENARIO   ·   t = ${simT.toFixed(2)} s   ·   ${sp}`;
    const w = measure(label, 24, 600, MONO) + 36;
    panel(W - 80 - w, 40, w, 48, { r: 12 });
    text(label, W - 80 - w / 2, 72, { size: 24, weight: 600, align: 'center', font: MONO, color: COL.text });
  }
}

function drawLevelChip(st, x, y) {
  if (!st) return;
  const c = LEVEL_COL[st.level];
  const label = st.risk === null ? 'LEVEL: —  (first update not yet)' : `LEVEL: ${st.levelName.toUpperCase()}   risk ${n2(st.risk)}`;
  const w = measure(label, 26, 700, MONO) + 40;
  panel(x, y, w, 50, { r: 12, edge: c });
  g.fillStyle = c; rr(x, y, 8, 50, 4); g.fill();
  text(label, x + 24, y + 34, { size: 26, weight: 700, color: st.level >= 2 ? c : COL.text, font: MONO });
  if (st.level >= 3) text(`Act: logged · base parked (${n1(st.baseSpeed)} m/s)`, x + 4, y + 80, { size: 22, color: COL.coral });
}

function drawStrips(d, name, simT, alpha) {
  if (alpha <= 0.01) return;
  const x = 1392, y = 124, w = 448, h = 608;
  const win = features.window_s;
  g.save(); g.globalAlpha = alpha;
  panel(x, y, w, h);
  text(`SENSOR STREAMS · last ${win} s (feature window)`, x + 20, y + 36, { size: 20, weight: 700, color: COL.muted });
  const strips = STRIPS[name];
  const sh = (h - 60) / strips.length;
  const t1 = simT, t0 = simT - win;
  strips.forEach((s, k) => {
    const sy = y + 56 + k * sh, px0 = x + 20, px1 = x + w - 20, py0 = sy + 30, py1 = sy + sh - 12;
    text(s.label, px0, sy + 22, { size: 19, weight: 600, color: COL.text });
    text(s.rate, px1, sy + 22, { size: 18, color: COL.muted, align: 'right', font: MONO });
    g.strokeStyle = 'rgba(120,190,255,0.12)'; g.lineWidth = 1;
    g.strokeRect(px0, py0, px1 - px0, py1 - py0);
    const [lo, hi] = s.range;
    const X = (t) => px0 + (t - t0) / win * (px1 - px0);
    const Y = (v) => py1 - (v - lo) / (hi - lo) * (py1 - py0);
    g.save(); g.beginPath(); g.rect(px0, py0, px1 - px0, py1 - py0); g.clip();
    s.ch.forEach((f, ci) => {
      const pts = series(s.stream, f, Math.max(t0, 0), t1);
      const step = Math.max(1, Math.floor(pts.length / 700));
      g.strokeStyle = SHADES[ci % 3]; g.lineWidth = 1.6; g.beginPath();
      let pen = false;
      for (let i = 0; i < pts.length; i += step) {
        const [t, v] = pts[i];
        if (v === null || !Number.isFinite(v)) { pen = false; continue; }
        if (!pen) { g.moveTo(X(t), Y(v)); pen = true; } else g.lineTo(X(t), Y(v));
      }
      g.stroke();
    });
    g.restore();
    // channel legend
    let lx = px0 + 2;
    s.names.forEach((nm, ci) => { text(nm, lx, py1 - 4, { size: 15, color: SHADES[ci % 3], font: MONO, alpha: 0.9 }); lx += measure(nm, 15, 500, MONO) + 12; });
    if (t0 < 0 && k === 0) text('(scenario starts)', px0 + (0 - t0) / win * (px1 - px0) + 6, py0 + 16, { size: 14, color: COL.muted });
  });
  g.restore();
}

function drawRibbon(d, simT, range, markers) {
  const x = 80, y = 930, w = W - 160, h = 116;
  panel(x, y, w, h);
  const r = d.risk, thr = r.thresholds;
  const px0 = x + 250, px1 = x + w - 190, py0 = y + 14, py1 = y + h - 26;
  const [ta, tb] = range;
  const X = (t) => px0 + (t - ta) / (tb - ta) * (px1 - px0);
  const Y = (v) => py1 - clamp(v, 0, 1) * (py1 - py0);
  text('ILLUSTRATIVE RISK', x + 20, y + 40, { size: 20, weight: 700, color: COL.muted });
  text('SIMULATED rule, updated every 1 s', x + 20, y + 66, { size: 17, color: COL.muted });
  const st = api.getState();
  const c = LEVEL_COL[st.level];
  text(st.risk === null ? '—' : n2(st.risk), x + 20, y + 104, { size: 30, weight: 700, color: c, font: MONO });
  text(st.levelName, x + 98, y + 102, { size: 22, weight: 600, color: c });
  // time axis
  g.strokeStyle = 'rgba(120,190,255,0.16)'; g.lineWidth = 1;
  for (let t = Math.ceil(ta); t <= tb; t += 1) {
    g.beginPath(); g.moveTo(X(t), py1); g.lineTo(X(t), py1 + (t % 2 === 0 ? 8 : 4)); g.stroke();
    if (t % 2 === 0) text(`${t} s`, X(t), py1 + 22, { size: 14, color: COL.muted, align: 'center', font: MONO });
  }
  // thresholds (from data)
  [['monitor', 'Monitor', COL.cyan], ['alert', 'Alert', COL.amber], ['act', 'Act', COL.coral]].forEach(([k, lab, col]) => {
    const yy = Y(thr[k]);
    g.save(); g.setLineDash([7, 6]); g.strokeStyle = col; g.globalAlpha = 0.7; g.lineWidth = 1.4;
    g.beginPath(); g.moveTo(px0, yy); g.lineTo(px1, yy); g.stroke(); g.restore();
    text(`${lab} ${thr[k]}`, px1 + 12, yy + 6, { size: 17, weight: 600, color: col, font: MONO });
  });
  // background (30 s average) and fast score as steps, only up to the current time
  const steps = (vals, style) => {
    g.save(); Object.assign(g, style); g.beginPath();
    let started = false;
    for (let i = 0; i < r.t.length; i++) {
      const t = r.t[i];
      if (t > simT || t > tb) break;
      const tn = Math.min(i + 1 < r.t.length ? r.t[i + 1] : tb, simT, tb);
      const ts = Math.max(t, ta);
      if (tn < ta) continue;
      if (!started) { g.moveTo(X(ts), Y(vals[i])); started = true; } else g.lineTo(X(ts), Y(vals[i]));
      g.lineTo(X(tn), Y(vals[i]));
    }
    g.stroke(); g.restore();
  };
  // level-coloured fill under the fast score
  for (let i = 0; i < r.t.length; i++) {
    const t = r.t[i];
    if (t > simT) break;
    const tn = Math.min(i + 1 < r.t.length ? r.t[i + 1] : tb, simT, tb);
    const ts = Math.max(t, ta);
    if (tn <= ts) continue;
    g.fillStyle = LEVEL_COL[r.level[i]]; g.globalAlpha = 0.18;
    g.fillRect(X(ts), Y(r.risk[i]), X(tn) - X(ts), py1 - Y(r.risk[i]));
    g.globalAlpha = 1;
  }
  steps(r.background, { strokeStyle: 'rgba(143,164,191,0.7)', lineWidth: 1.5 });
  steps(r.risk, { strokeStyle: COL.text, lineWidth: 2.6 });
  // markers
  const mark = (t, col, label, dashed, row) => {
    if (t === null || t === undefined || simT < t || t < ta || t > tb) return;
    g.save(); g.strokeStyle = col; g.lineWidth = 2; if (dashed) g.setLineDash([5, 5]);
    g.beginPath(); g.moveTo(X(t), py0 - 4); g.lineTo(X(t), py1); g.stroke(); g.restore();
    if (!label) return; // line only (its value is shown in the launch-timing panel)
    const lw = measure(label, 16, 600) + 16;
    const lx = clamp(X(t) - lw / 2, px0, px1 - lw);
    rr(lx, y - 30 - row * 30, lw, 26, 6); g.fillStyle = 'rgba(8,15,28,0.9)'; g.fill(); g.strokeStyle = col; g.lineWidth = 1.2; g.stroke();
    text(label, lx + 8, y - 12 - row * 30, { size: 16, weight: 600, color: col });
  };
  if (markers.includes('naive')) mark(r.naive_cue_s, COL.muted, `naive rule (${r.naive_rule}) would prompt · t = ${fmt(r.naive_cue_s, 's1')}`, true, 0);
  if (markers.includes('cue')) mark(r.cue_s, COL.coral, `cue · t = ${fmt(r.cue_s, 's1')}`, false, 0);
  if (markers.includes('onset')) mark(d.truth.onset_mark, COL.white, `onset mark · t = ${fmt(d.truth.onset_mark, 's2')} (by construction)`, true, 1);
  const L = d.robot.launcher;
  if (L && markers.includes('trigger')) mark(L.trigger_s, COL.amber, `fast trigger · t = ${fmt(L.trigger_s, 's2')}`, false, 0);
  if (markers.includes('impact')) mark(d.truth.impact_mark, COL.white, `impact mark · t = ${fmt(d.truth.impact_mark, 's2')} (by construction)`, true, 1);
  if (L && markers.includes('inplace')) mark(L.in_place_s, COL.coral, null, false, 2);
  // now cursor
  if (simT >= ta && simT <= tb) { g.fillStyle = COL.cyan; g.fillRect(X(simT) - 1, py0 - 4, 2, py1 - py0 + 8); }
}

function drawPrompt(st, anchors, u, pos) {
  if (!st || !st.prompt) return;
  const a = anchors.display;
  const col = LEVEL_COL[st.level];
  const label = `“${st.prompt}”`;
  const tw = measure(label, 34, 600);
  const bw = tw + 48, bh = 96;
  const bx = pos ? pos[0] : clamp(a.x - bw / 2, 80, 1360 - bw), by = pos ? pos[1] : clamp(a.y - bh - 90, 290, H - bh - 300);
  panel(bx, by, bw, bh, { edge: col, fill: 'rgba(10,18,34,0.9)' });
  text('ROBOT · voice prompt + screen', bx + 24, by + 30, { size: 18, weight: 700, color: col });
  text(label, bx + 24, by + 72, { size: 34, weight: 600, color: COL.white });
  g.strokeStyle = col; g.lineWidth = 2; g.beginPath();
  g.moveTo(clamp(a.x, bx + 20, bx + bw - 20), by + bh); g.lineTo(a.x, a.y); g.stroke();
  g.fillStyle = col; g.beginPath(); g.arc(a.x, a.y, 5, 0, Math.PI * 2); g.fill();
}

function lockIcon(x, y, col) {
  g.save(); g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 3;
  g.beginPath(); g.arc(x + 11, y + 8, 8, Math.PI, 0); g.stroke();
  rr(x, y + 8, 22, 18, 3); g.fill(); g.restore();
}

function drawCallouts(list, anchors, u, maxX = W - 60) {
  for (const c of list || []) {
    const k = clamp((u - c.at) / 0.6, 0, 1);
    if (k <= 0) continue;
    const a = anchors[c.anchor];
    if (!a) continue;
    const title = R(c.title), body = R(c.text);
    const tw = Math.max(measure(title, 26, 700), measure(body, 21, 500)) + 40 + (c.icon ? 34 : 0);
    let bx, by;
    if (c.pos) { bx = c.pos[0]; by = c.pos[1]; } else {
      bx = clamp(a.x + c.dx - (c.dx < 0 ? tw : 0), 60, maxX - tw); by = clamp(a.y + c.dy - 38, 130, H - 260);
    }
    const left = c.pos ? bx + tw / 2 < a.x : c.dx < 0;
    g.save(); g.globalAlpha = ease(k);
    g.strokeStyle = COL.cyan; g.lineWidth = 1.6;
    const ex = left ? bx + tw : bx, ey = by + 38;
    g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(ex + (left ? 24 : -24), ey); g.lineTo(ex, ey); g.stroke();
    g.fillStyle = COL.cyan; g.beginPath(); g.arc(a.x, a.y, 5, 0, Math.PI * 2); g.fill();
    g.strokeStyle = 'rgba(56,214,255,0.35)'; g.beginPath(); g.arc(a.x, a.y, 12, 0, Math.PI * 2); g.stroke();
    panel(bx, by, tw, 78, { edge: 'rgba(56,214,255,0.45)' });
    let ix = bx + 20;
    if (c.icon === 'lock') { lockIcon(ix, by + 14, COL.cyan); ix += 34; }
    text(title, ix, by + 34, { size: 26, weight: 700, color: COL.white });
    text(body, ix, by + 64, { size: 21, color: COL.cyan });
    g.restore();
  }
}

function drawLaunchPanel(d, u, at) {
  const k = clamp((u - at) / 0.6, 0, 1);
  const L = d.robot.launcher;
  if (k <= 0 || !L || L.trigger_s === null) return;
  const x = W - 80 - 590, y = 130, w = 590, h = 330;
  g.save(); g.globalAlpha = ease(k);
  panel(x, y, w, h, { fill: 'rgba(10,18,34,0.9)', edge: 'rgba(255,181,71,0.55)' });
  text('LAUNCH TIMING · SIMULATED', x + 24, y + 40, { size: 20, weight: 700, color: COL.amber });
  const row = (lab, val, yy, col = COL.text, note = '') => {
    text(lab, x + 24, yy, { size: 22, color: COL.muted });
    text(val, x + w - 24, yy, { size: 24, weight: 700, color: col, align: 'right', font: MONO });
    if (note) text(note, x + 24, yy + 24, { size: 16, color: COL.muted });
  };
  row('fast trigger', fmt(L.trigger_s, 's2'), y + 84);
  row('impact mark', fmt(d.truth.impact_mark, 's2'), y + 126, COL.text, 'by construction');
  row('time budget (impact − trigger)', fmt(L.budget_s, 's2'), y + 186, COL.cyan);
  row('latch + deployment', fmt(L.latch_delay_s + L.deploy_s, 's2'), y + 228, COL.amber, 'PLACEHOLDER: to be measured on the bench');
  const late = L.margin_s < 0;
  row('cushion in place', `${fmt(Math.abs(L.margin_s), 's2')} ${late ? 'LATE' : 'EARLY'}`, y + 290, late ? COL.coral : COL.cyan);
  g.restore();
}

function drawCaregiver(u, at, d) {
  const k = clamp((u - at) / 0.6, 0, 1);
  if (k <= 0) return;
  const x = 80, y = 236, w = 540, h = 268;
  g.save(); g.globalAlpha = ease(k);
  panel(x, y, w, h, { fill: 'rgba(14,26,46,0.9)', edge: 'rgba(238,244,251,0.35)' });
  text('CAREGIVER MESSAGE · format', x + 24, y + 38, { size: 19, weight: 700, color: COL.muted });
  text('Check-in request', x + 24, y + 86, { size: 34, weight: 700, color: COL.white });
  // clock icon
  g.strokeStyle = COL.text; g.lineWidth = 2.5; g.beginPath(); g.arc(x + 38, y + 122, 12, 0, Math.PI * 2); g.stroke();
  g.beginPath(); g.moveTo(x + 38, y + 122); g.lineTo(x + 38, y + 114); g.moveTo(x + 38, y + 122); g.lineTo(x + 45, y + 125); g.stroke();
  text('Time of the event', x + 62, y + 130, { size: 24, color: COL.text });
  g.strokeStyle = 'rgba(238,244,251,0.18)'; g.beginPath(); g.moveTo(x + 24, y + 156); g.lineTo(x + w - 24, y + 156); g.stroke();
  // crossed camera / wave icon
  g.strokeStyle = COL.cyan; g.lineWidth = 2.5; rr(x + 26, y + 176, 26, 18, 3); g.stroke();
  g.beginPath(); g.moveTo(x + 22, y + 200); g.lineTo(x + 58, y + 170); g.stroke();
  text('No video or EEG sent', x + 70, y + 194, { size: 26, weight: 700, color: COL.cyan });
  const fd = d && d.robot.fall_detected_s;
  text(fd !== null && fd !== undefined ? `Simulated fall: flagged after the detected fall (t = ${fmt(fd, 's1')}).` : `Not triggered in this simulated scene (caregiver flag max = ${ctx.caregiverMax}).`, x + 24, y + 238, { size: 17, color: COL.muted });
  g.restore();
}

function drawTimeline(d, cursor, range) {
  const x = 150, y = 140, w = W - 300, h = 650;
  panel(x, y, w, h, { fill: 'rgba(10,18,34,0.86)' });
  text(d.robot.launcher && d.robot.launcher.trigger_s !== null ? 'WARNING AND LAUNCH TIMING · one clock (robot time)' : 'EARLY-WARNING TIMING · one clock (robot time)', x + 32, y + 50, { size: 30, weight: 700, color: COL.white });
  const banner = 'SIMULATED — by construction; shows how timing is scored, not that it works';
  const bw = measure(banner, 20, 700) + 32;
  rr(x + w - bw - 32, y + 22, bw, 40, 10); g.fillStyle = 'rgba(255,255,255,0.06)'; g.fill(); g.strokeStyle = 'rgba(255,255,255,0.6)'; g.lineWidth = 1.5; g.stroke();
  text(banner, x + w - bw - 16, y + 49, { size: 20, weight: 700, color: COL.white });
  const [ta, tb] = range;
  const px0 = x + 220, px1 = x + w - 170;
  const X = (t) => px0 + (t - ta) / (tb - ta) * (px1 - px0);
  // upper: IMU roll rate; lower: risk steps with thresholds
  const u0 = y + 120, u1 = y + 330, l0 = y + 370, l1 = y + 560;
  text('Waist IMU', x + 32, u0 + 30, { size: 22, weight: 700, color: COL.text });
  text('roll rate (deg/s)', x + 32, u0 + 56, { size: 18, color: COL.muted });
  text(`${d.imu.rate_hz} Hz`, x + 32, u0 + 80, { size: 18, color: COL.muted, font: MONO });
  text('Risk score', x + 32, l0 + 30, { size: 22, weight: 700, color: COL.text });
  text('illustrative, 1 s updates', x + 32, l0 + 56, { size: 18, color: COL.muted });
  g.strokeStyle = 'rgba(120,190,255,0.14)'; g.lineWidth = 1; g.strokeRect(px0, u0, px1 - px0, u1 - u0); g.strokeRect(px0, l0, px1 - px0, l1 - l0);
  for (let t = Math.ceil(ta); t <= tb; t++) {
    g.beginPath(); g.moveTo(X(t), l1); g.lineTo(X(t), l1 + 8); g.stroke();
    text(`${t}`, X(t), l1 + 28, { size: 16, color: COL.muted, align: 'center', font: MONO });
  }
  text('t (s)', px0 - 14, l1 + 28, { size: 16, color: COL.muted, align: 'right', font: MONO });
  const pts = series(d.imu, (i) => d.imu.gyro[i][0], ta, Math.min(cursor, tb));
  const all = series(d.imu, (i) => d.imu.gyro[i][0], ta, tb).map((p) => p[1]);
  const m = Math.max(...all.map(Math.abs)) * 1.1 || 1;
  const Yu = (v) => (u0 + u1) / 2 - v / m * (u1 - u0) / 2;
  g.strokeStyle = 'rgba(120,190,255,0.18)'; g.beginPath(); g.moveTo(px0, Yu(0)); g.lineTo(px1, Yu(0)); g.stroke();
  g.strokeStyle = COL.cyan; g.lineWidth = 1.6; g.beginPath();
  pts.forEach(([t, v], i) => (i ? g.lineTo(X(t), Yu(v)) : g.moveTo(X(t), Yu(v)))); g.stroke();
  const r = d.risk, thr = r.thresholds;
  const Yl = (v) => l1 - clamp(v, 0, 1) * (l1 - l0);
  [['monitor', 'Monitor', COL.cyan], ['alert', 'Alert', COL.amber], ['act', 'Act', COL.coral]].forEach(([k, lab, col]) => {
    g.save(); g.setLineDash([7, 6]); g.strokeStyle = col; g.globalAlpha = 0.65; g.beginPath(); g.moveTo(px0, Yl(thr[k])); g.lineTo(px1, Yl(thr[k])); g.stroke(); g.restore();
    text(`${lab} ${thr[k]}`, px1 + 12, Yl(thr[k]) + 6, { size: 17, weight: 600, color: col, font: MONO });
  });
  g.strokeStyle = COL.text; g.lineWidth = 2.6; g.beginPath();
  let st = false;
  for (let i = 0; i < r.t.length; i++) {
    const t = r.t[i]; if (t > Math.min(cursor, tb)) break;
    const tn = Math.min(i + 1 < r.t.length ? r.t[i + 1] : tb, cursor, tb), ts = Math.max(t, ta);
    if (tn < ta) continue;
    if (!st) { g.moveTo(X(ts), Yl(r.risk[i])); st = true; } else g.lineTo(X(ts), Yl(r.risk[i]));
    g.lineTo(X(tn), Yl(r.risk[i]));
  }
  g.stroke();
  // onset mark and cue on the same clock
  const onset = d.truth.onset_mark, cue = r.cue_s;
  const vline = (t, col, dashed, label, side) => {
    if (t === null || cursor < t) return;
    g.save(); g.strokeStyle = col; g.lineWidth = 2.5; if (dashed) g.setLineDash([8, 6]);
    g.beginPath(); g.moveTo(X(t), u0 - 8); g.lineTo(X(t), l1); g.stroke(); g.restore();
    text(label, X(t) + (side > 0 ? 10 : -10), u0 + 26, { size: 20, weight: 700, color: col, align: side > 0 ? 'left' : 'right' });
  };
  vline(cue, COL.coral, false, `CUE ${fmt(cue, 's1')}`, -1);
  vline(onset, COL.white, true, `ONSET MARK ${fmt(onset, 's2')}`, 1);
  const L = d.robot.launcher;
  if (L && L.trigger_s !== null) {
    const v2 = (t, col, dashed, label, side) => {
      if (t === null || cursor < t) return;
      g.save(); g.strokeStyle = col; g.lineWidth = 2.5; if (dashed) g.setLineDash([8, 6]);
      g.beginPath(); g.moveTo(X(t), u0 - 8); g.lineTo(X(t), l1); g.stroke(); g.restore();
      text(label, X(t) + (side > 0 ? 10 : -10), u0 + 56, { size: 20, weight: 700, color: col, align: side > 0 ? 'left' : 'right' });
    };
    v2(L.trigger_s, COL.amber, false, `FAST TRIGGER ${fmt(L.trigger_s, 's2')}`, -1);
    v2(d.truth.impact_mark, COL.white, true, `IMPACT MARK ${fmt(d.truth.impact_mark, 's2')}`, 1);
    if (cursor >= d.truth.impact_mark) {
      const k = clamp((cursor - d.truth.impact_mark) / 1.0, 0, 1);
      const yb = y + 610;
      g.save(); g.globalAlpha = ease(k); g.strokeStyle = COL.amber; g.lineWidth = 2;
      g.beginPath(); g.moveTo(X(L.trigger_s), yb - 10); g.lineTo(X(L.trigger_s), yb); g.lineTo(X(d.truth.impact_mark), yb); g.lineTo(X(d.truth.impact_mark), yb - 10); g.stroke();
      text(`budget ${fmt(L.budget_s, 's2')}`, (X(L.trigger_s) + X(d.truth.impact_mark)) / 2, yb + 28, { size: 22, weight: 700, color: COL.amber, align: 'center' });
      g.restore();
    }
  }
  if (cue !== null && onset !== null && cursor >= Math.max(cue, onset)) {
    const k = clamp((cursor - Math.max(cue, onset)) / 1.0, 0, 1);
    const yb = y + 610;
    g.save(); g.globalAlpha = ease(k);
    g.strokeStyle = COL.text; g.lineWidth = 2;
    g.beginPath(); g.moveTo(X(cue), yb - 10); g.lineTo(X(cue), yb); g.lineTo(X(onset), yb); g.lineTo(X(onset), yb - 10); g.stroke();
    const lab = `lead ${fmt(r.lead_s, 's2')}`;
    text(lab, (X(cue) + X(onset)) / 2, yb + 28, { size: 22, weight: 700, color: COL.text, align: 'center' });
    const cls = fmt(r.timing, 'upper');
    const cw = measure(cls, 40, 800) + 48;
    rr(x + w - cw - 40, y + 590, cw, 56, 12); g.fillStyle = 'rgba(56,214,255,0.12)'; g.fill(); g.strokeStyle = COL.cyan; g.lineWidth = 2; g.stroke();
    text(cls, x + w - cw / 2 - 40, y + 632, { size: 40, weight: 800, color: COL.cyan, align: 'center' });
    text('classification (from the data):', x + w - cw - 56, y + 626, { size: 18, color: COL.muted, align: 'right' });
    g.restore();
  }
  text('Rule: only a cue before the onset mark counts as early warning; a cue after it counts as detection.', x + 32, y + 96, { size: 19, color: COL.muted });
  g.fillStyle = COL.cyan; g.fillRect(X(clamp(cursor, ta, tb)) - 1, u0 - 8, 2, l1 - u0 + 8);
}

function drawCaption(T, hasRibbon) {
  const c = captions.find((k) => T >= k.start && T < k.end);
  if (!c) return;
  const a = clamp(Math.min((T - c.start) / 0.25, (c.end - T) / 0.25), 0, 1);
  const style = c.style || 'lower';
  g.save(); g.globalAlpha = a;
  if (style === 'title') {
    const lines = wrap(c.resolved, 1400, 64, 700);
    const lh = 80, y0 = 520 - (lines.length * lh) / 2;
    g.fillStyle = COL.cyan; g.fillRect(W / 2 - 40, y0 - 50, 80, 3);
    lines.forEach((l, i) => text(l, W / 2, y0 + i * lh + 56, { size: 64, weight: 700, align: 'center', color: COL.white }));
  } else if (style === 'stat') {
    const [main, ...rest] = c.resolved.split('\n');
    const lines = wrap(main, 1400, 62, 700);
    const lh = 78, y0 = 480 - (lines.length * lh) / 2;
    g.fillStyle = COL.amber; g.fillRect(W / 2 - 40, y0 - 50, 80, 3);
    lines.forEach((l, i) => text(l, W / 2, y0 + i * lh + 56, { size: 62, weight: 700, align: 'center', color: COL.white }));
    rest.forEach((l, i) => text(l, W / 2, y0 + lines.length * lh + 70 + i * 40, { size: 30, align: 'center', color: COL.muted }));
  } else if (style === 'credits' || style === 'close') {
    let yy = 200;
    if (style === 'close') {
      const [tag, ...rest] = c.resolved.split('\n');
      text(tag, W / 2, 230, { size: 60, weight: 700, align: 'center', color: COL.white });
      yy = 330;
      wrap(rest.join(' '), 1500, 28, 600).forEach((l) => { text(l, W / 2, yy, { size: 28, weight: 600, align: 'center', color: COL.cyan }); yy += 40; });
    } else {
      wrap(c.resolved, 1500, 34, 700).forEach((l) => { text(l, W / 2, yy, { size: 34, weight: 700, align: 'center', color: COL.white }); yy += 46; });
    }
    yy += 26;
    const items = [{ name: sources.stat.source, citation: sources.stat.url }, ...sources.datasets];
    const sz = style === 'close' ? 19 : 22;
    for (const it of items) {
      text(it.name, 240, yy, { size: sz + 2, weight: 700, color: COL.text });
      yy += sz + 8;
      for (const l of wrap(it.citation, 1440, sz, 400)) { text(l, 240, yy, { size: sz, color: COL.muted }); yy += sz + 6; }
      yy += 12;
    }
  } else {
    const size = 42;
    const lines = wrap(c.resolved, 1500, size, 600);
    const lh = 54, bh = lines.length * lh + 30;
    const bw = Math.max(...lines.map((l) => measure(l, size, 600))) + 64;
    const by = (hasRibbon ? 878 : 1010) - bh;
    rr(W / 2 - bw / 2, by, bw, bh, 14); g.fillStyle = 'rgba(5,10,20,0.84)'; g.fill();
    lines.forEach((l, i) => text(l, W / 2, by + 52 + i * lh, { size, weight: 600, align: 'center', color: COL.white }));
  }
  g.restore();
}

// ---------------------------------------------------------------- frame
let loaded = null;
function sceneAt(T) {
  const sc = cut.scenes;
  for (const s of sc) if (T >= s.start && T < s.end) return s;
  return sc[sc.length - 1];
}
function camAt(s, u) {
  const k = s.cam;
  let i = 0;
  for (let j = 0; j < k.length; j++) if (k[j][0] <= u) i = j;
  const [t, v, dur] = k[i];
  if (i > 0 && dur && u < t + dur) return [k[i - 1][1], v, (u - t) / dur];
  return [v, v, 1];
}

function drawFrame(i) {
  const T = i / FPS;
  const s = sceneAt(T);
  const u = T - s.start;
  const d = DATA[s.scenario];
  if (loaded !== d) { api.load(d); loaded = d; }
  const simT = pw(s.sim, u);
  const speed = slope(s.sim, u);
  const [va, vb, bl] = camAt(s, u);
  api.setViewBlend(va, vb, bl).setXray(pw(s.xray, u, 0)).setExplode(pw(s.explode, u, 0)).setOrbit(pw(s.orbit, u, 0)).setTime(simT);
  if (s.inset && u >= s.inset.at) api.setInset({ x: s.inset.x, y: s.inset.y, w: s.inset.w, h: s.inset.h }); else api.setInset(false);
  api.render();
  const st = api.getState();
  const anchors = api.getAnchors();

  g.clearRect(0, 0, W, H);
  // vignette + dim
  const vg = g.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, H * 0.95);
  vg.addColorStop(0, 'rgba(5,9,18,0)'); vg.addColorStop(1, 'rgba(5,9,18,0.55)');
  g.fillStyle = vg; g.fillRect(0, 0, W, H);
  const dim = pw(s.dim, u, 0);
  if (dim > 0) { g.fillStyle = `rgba(7,12,22,${dim})`; g.fillRect(0, 0, W, H); }

  if (s.kind === 'sensing' || s.kind === 'scenario') drawStrips(d, s.scenario, simT, pw(s.strips, u, 0));
  if (s.kind === 'sensing') drawCallouts(s.callouts, anchors, u, 1372);
  if (s.kind === 'scenario') {
    const rng = [s.sim[0][1], s.sim[s.sim.length - 1][1]];
    drawRibbon(d, simT, rng, s.markers || []);
    drawLevelChip(st, 80, 168);
    if (s.prompt) drawPrompt(st, anchors, u, s.promptPos);
    if (s.launchPanel !== undefined) drawLaunchPanel(d, u, s.launchPanel);
  }
  if (s.kind === 'timeline') drawTimeline(d, simT, s.range);
  if (s.kind === 'safety') {
    drawCallouts(s.callouts, anchors, u);
    drawCaregiver(u, s.caregiver, d);
    if (s.inset && u >= s.inset.at) {
      const r = s.inset;
      g.strokeStyle = COL.amber; g.lineWidth = 2; g.setLineDash([10, 6]); g.strokeRect(r.x - 3, r.y - 3, r.w + 6, r.h + 6); g.setLineDash([]);
    }
  }
  drawCaption(T, s.kind === 'scenario');

  // fade through dark between scenes (pills stay on top: SIMULATED is always visible)
  const fin = s.start === 0 ? clamp(1 - u / 0.6, 0, 1) : clamp(1 - u / 0.35, 0, 1);
  const fout = s.end >= cut.duration ? clamp(1 - (s.end - T) / 0.8, 0, 1) : clamp(1 - (s.end - T) / 0.35, 0, 1);
  const fade = Math.max(fin, fout);
  if (fade > 0) { g.fillStyle = `rgba(6,10,18,${fade})`; g.fillRect(0, 0, W, H); }
  drawTopBar(s, st, simT, speed, d);

  // grain: static and subtle (per-frame noise would bloat the encode)
  g.save(); g.globalAlpha = 0.03; g.globalCompositeOperation = 'overlay';
  g.fillStyle = grainTiles[0]; g.fillRect(0, 0, W, H);
  g.restore();
}

window.videoInfo = { fps: FPS, frames: Math.round(cut.duration * FPS), cut: CUT };
window.renderFrame = async (i) => {
  drawFrame(i); // synchronous; the screenshot that follows captures it (preserveDrawingBuffer)
};
await document.fonts.ready;
window.videoReady = true;

// interactive scrubbing when opened directly in a browser
if (!navigator.webdriver) {
  let f = Math.round(Number(q.get('t') || 0) * FPS);
  const show = () => { f = clamp(f, 0, window.videoInfo.frames - 1); drawFrame(f); document.title = `${CUT} · ${(f / FPS).toFixed(2)} s`; };
  addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') f += e.shiftKey ? FPS : 1;
    if (e.key === 'ArrowLeft') f -= e.shiftKey ? FPS : 1;
    show();
  });
  show();
}
