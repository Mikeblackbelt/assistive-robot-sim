// Steady Step videos: composes the 3D scene (viewer/js/scene3d.js, design revision 3: staged cushion
// carts) with a 2D overlay canvas and the KaTeX math layer (math-panels.js).
// Every frame is a pure function of the frame index: window.renderFrame(i). No timers, no clock.
// Every number drawn comes from data files (simulation JSON, recorded results, design timing),
// read at load time; captions come from captions.json through captions-lib.js (placeholders).
// Labels: the 3D scene and its streams are SIMULATED; result panels are RECORDED; design numbers
// are DESIGN; unmeasured mechanism values are PLACEHOLDER. Each panel carries its own badge.
// The two PROPOSED protections (hip airbag belt, projectile launch; not built or tested, bench tests
// planned) are shown with the plans of viewer/js/live/protection.js, as on the website.
import { createRobotScene, stagingMessage } from '../viewer/js/scene3d.js';
import { protectionPlan } from '../viewer/js/live/protection.js';
import { resolve, buildCtx, fmt, getPath } from './captions-lib.js';
import { loadMathContext, createMathLayer } from './math-panels.js';

const W = 1920, H = 1080;
const COL = {
  cyan: '#38d6ff', cyanDim: 'rgba(56,214,255,0.55)', amber: '#ffb547', coral: '#ff8a6e',
  text: '#eef4fb', muted: '#8fa4bf', faint: 'rgba(143,164,191,0.45)', panel: 'rgba(12,22,40,0.72)',
  panelEdge: 'rgba(120,190,255,0.22)', white: '#ffffff', green: '#7be3b0',
};
const FONT = '"SS Sans", Bahnschrift, "Segoe UI", system-ui, sans-serif';
const MONO = '"SS Sans", Bahnschrift, Consolas, "Cascadia Mono", monospace';
const LEVEL_COL = [COL.cyanDim, COL.cyan, COL.amber, COL.coral];
const BADGE = {
  SIMULATED: [COL.white, 'rgba(255,255,255,0.7)'], RECORDED: [COL.cyan, 'rgba(56,214,255,0.8)'],
  DESIGN: [COL.amber, 'rgba(255,181,71,0.8)'], PLACEHOLDER: [COL.coral, 'rgba(255,138,110,0.8)'],
};

const q = new URLSearchParams(location.search);
const CUT = q.get('cut') === 'hero' ? 'hero' : '60';

// ---------------------------------------------------------------- fonts first (canvas text and the
// scene's text sprites are drawn with them, so they must be loaded before anything is created)
const WEIGHTS = [400, 500, 600, 700];
await Promise.all(WEIGHTS.map((w) => document.fonts.load(`${w} 32px "SS Sans"`, 'Steady Step 0123')));
{
  const ok = [...document.fonts].filter((f) => f.family.replace(/["']/g, '') === 'SS Sans' && f.status === 'loaded');
  if (ok.length < WEIGHTS.length) throw new Error(`video: vendored font SS Sans not loaded (${ok.length}/${WEIGHTS.length} faces)`);
}

// ---------------------------------------------------------------- data (same list as make_srt.mjs)
const DATA_FILES = {
  ordinary: '../viewer/data/sim_ordinary.json', unsteady: '../viewer/data/sim_unsteady.json', fall: '../viewer/data/sim_fall.json',
  sources: '../viewer/data/sources.json', features: '../viewer/data/sim_features.json',
  v4: '../viewer/data/real/v4/results_v4.json', v4up: '../viewer/data/real/v4/results_v4_upfall.json',
  v5: '../viewer/data/real/v5/results_v5.json', upfall: '../viewer/data/real/upfall/results_upfall.json',
  r3: '../docs/design/r3_timing.json',
  alt: '../docs/design/alternatives.json', altcfg: '../config/design_alternatives.json', popt: '../docs/design/projectile_opt.json',
};
const getJSON = async (u) => {
  const r = await fetch(u, { cache: 'no-store' });
  if (!r.ok) throw new Error(`video: ${u} -> HTTP ${r.status}`);
  return r.json();
};
const roots = Object.fromEntries(await Promise.all(Object.entries(DATA_FILES).map(async ([k, u]) => [k, await getJSON(u)])));
const [board, caps, manifest] = await Promise.all([getJSON('storyboard.json'), getJSON('captions.json'), getJSON('../docs/video_math.json')]);
const { ordinary, unsteady, fall, sources, features } = roots;
const DATA = { ordinary, unsteady, fall };
const ctx = buildCtx(roots);
const cut = board.cuts[CUT];
const FPS = board.fps;
const captions = caps[CUT].map((c) => ({ ...c, resolved: resolve(c.text, ctx) }));
const R = (s) => resolve(s, ctx);

// protection plans for the simulated fall (the proposals), with the settings buildCtx picked from the config;
// the videos say they arrive in time, so stop here if they do not
const PROT = {};
for (const mode of ['airbag', 'projectile']) {
  const settings = { inflationS: ctx.k.bag && ctx.k.bag.inflation, viaRobot: false, flightS: ctx.k.proj && ctx.k.proj.flight };
  const p = protectionPlan({ mode, d: fall, alt: roots.altcfg, timing: roots.r3, settings });
  if (p.status !== 'ok' || p.inTime !== true) throw new Error(`video: the ${mode} plan is not in time for the simulated fall (${p.status}, margin ${p.marginS})`);
  PROT[mode] = p;
}

const glCanvas = document.getElementById('gl');
const ov = document.getElementById('ov');
const g = ov.getContext('2d');
const api = await createRobotScene(glCanvas, { pixelRatio: 1, hud: false, design: 'rev3' });
api.resize(W, H);
api.setInset(false);   // the support-arm inset is not used in these cuts
const gl = api.renderer.getContext();
const dbg = gl.getExtension('WEBGL_debug_renderer_info');
window.glRenderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'webgl';

// math layer (HTML, above the overlay canvas)
const mctx = await loadMathContext(manifest, { baseCtx: ctx });
const layer = await createMathLayer(document.getElementById('stage'), { manifest, resolve: (s) => resolve(s, mctx) });

// ---------------------------------------------------------------- helpers
const clamp = (x, a, b) => Math.min(Math.max(x, a), b);
const ease = (u) => { u = clamp(u, 0, 1); return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2; };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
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
  if (!keys || keys.length < 2) return 0;
  for (let i = 1; i < keys.length; i++) {
    if (u < keys[i][0] || i === keys.length - 1) {
      const [t0, v0] = keys[i - 1], [t1, v1] = keys[i];
      return (v1 - v0) / Math.max(t1 - t0, 1e-9);
    }
  }
  return 0;
}
// scene time at which the (monotone) sim mapping reaches scenario time v, or null
function invSim(keys, v) {
  if (v === null || !keys || keys.length < 2) return null;
  for (let i = 1; i < keys.length; i++) {
    const [t0, v0] = keys[i - 1], [t1, v1] = keys[i];
    if (v1 > v0 && v >= v0 && v <= v1) return t0 + (t1 - t0) * (v - v0) / (v1 - v0);
  }
  return null;
}
// step keys [[t, value], ...]: the value of the last key at or before u
function stepKey(keys, u, def = null) {
  if (!keys || !keys.length) return def;
  let v = def;
  for (const [t, x] of keys) if (u >= t) v = x;
  return v;
}
// opacity of an element shown from `at` (fade in) until `until` (fade out), scene time u
function appear(u, at = 0, until = null, din = 0.6, dout = 0.4) {
  const a = clamp((u - at) / din, 0, 1);
  const b = until === null || until === undefined ? 1 : clamp((until - u) / dout, 0, 1);
  return ease(Math.min(a, b));
}
const minus = (s) => String(s).replace(/^-/, '−');

function rr(x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); }
function panel(x, y, w, h, { alpha = 1, edge = COL.panelEdge, fill = COL.panel, r = 16 } = {}) {
  g.save(); g.globalAlpha *= alpha;
  rr(x, y, w, h, r); g.fillStyle = fill; g.fill();
  g.strokeStyle = edge; g.lineWidth = 1.5; g.stroke();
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
// small label badge; align 'right' draws it ending at x. Returns its width.
function badge(label, x, y, { size = 15, align = 'left' } = {}) {
  const [fg, edge] = BADGE[label] || BADGE.SIMULATED;
  const w = measure(label, size, 700) + 20;
  const bx = align === 'right' ? x - w : x;
  g.save(); rr(bx, y, w, size + 12, 8); g.fillStyle = 'rgba(8,15,28,0.85)'; g.fill(); g.strokeStyle = edge; g.lineWidth = 1.6; g.stroke(); g.restore();
  text(label, bx + 10, y + size + 3, { size, weight: 700, color: fg });
  return w;
}
// panel title row with badges on the right
function header(x, y, w, title, badges = [], { size = 20, color = COL.muted } = {}) {
  text(title, x + 22, y + 34, { size, weight: 700, color });
  let bx = x + w - 18;
  for (const b of [...badges].reverse()) bx -= badge(b, bx, y + 14, { align: 'right' }) + 8;
}
const n2 = (v) => (v === null || v === undefined ? '—' : Number(v).toFixed(2));

// deterministic film grain tile (seeded LCG; no Math.random)
const grain = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const cg = c.getContext('2d'); const img = cg.createImageData(256, 256);
  let s = 1234567;
  for (let i = 0; i < img.data.length; i += 4) {
    s = (1103515245 * s + 12345) >>> 0;
    const v = (s >>> 16) & 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
  }
  cg.putImageData(img, 0, 0);
  return g.createPattern(c, 'repeat');
})();

// ---------------------------------------------------------------- sensor strips (SIMULATED)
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
      ch: [0, 1, 2].map((k) => (i) => d.imu.gyro[i][k]), names: ['roll', 'pitch', 'yaw'] },
    { label: 'Depth camera · MidHip / Neck height (m)', rate: `${d.cam.rate_hz} fps`, stream: d.cam,
      ch: [(i) => (d.cam.conf[i][8] > 0 ? d.cam.kp[i][8][2] : null), (i) => (d.cam.conf[i][1] > 0 ? d.cam.kp[i][1][2] : null)], names: ['MidHip', 'Neck'] },
  ];
  for (const s of STRIPS[name]) {
    const all = s.ch.map((f) => Array.from({ length: s.stream.n }, (_, i) => f(i)));
    s.range = rangeOf(all);
  }
}
const SHADES = [COL.cyan, '#8fe6ff', '#2a8fb0'];

function drawStrips(d, name, simT, alpha) {
  if (alpha <= 0.01) return;
  const x = 1392, y = 214, w = 448, h = 560;
  const win = features.window_s;
  g.save(); g.globalAlpha = alpha;
  panel(x, y, w, h);
  header(x, y, w, `SENSOR STREAMS · last ${win} s`, ['SIMULATED'], { size: 19 });
  const strips = STRIPS[name];
  const sh = (h - 64) / strips.length;
  const t1 = simT, t0 = simT - win;
  strips.forEach((s, k) => {
    const sy = y + 58 + k * sh, px0 = x + 20, px1 = x + w - 20, py0 = sy + 30, py1 = sy + sh - 12;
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
    let lx = px0 + 2;
    s.names.forEach((nm, ci) => { text(nm, lx, py1 - 4, { size: 15, color: SHADES[ci % 3], font: MONO, alpha: 0.9 }); lx += measure(nm, 15, 500, MONO) + 12; });
    if (t0 < 0 && t1 > 0 && k === 0) text('(recording starts)', X(0) + 6, py0 + 16, { size: 14, color: COL.muted });
  });
  g.restore();
}

// ---------------------------------------------------------------- top bar
function drawTopBar(s, st, simT, speed) {
  let x = 80;
  x += pill(x, 40, s.pill ? R(s.pill) : 'SIMULATED') + 14;
  if (st) x += pill(x, 40, st.assistMode ? 'ASSIST MODE: ON' : 'ASSIST MODE: OFF', { fg: COL.cyan, border: 'rgba(56,214,255,0.85)' }) + 14;
  if (s.protection) pill(x, 40, 'PROPOSED · bench tests planned', { fg: COL.amber, border: 'rgba(255,181,71,0.85)' });
  if (st) {
    const m = s.protection ? protMessage(PROT[s.protection], st, simT) : stagingMessage(st);
    let y2x = 80;
    y2x += pill(80, 104, m.hud, { fg: m.col, border: m.col, size: 21 }) + 12;
    if (!st.hipsVisible) pill(y2x, 104, 'Camera: hips not visible', { fg: COL.text, border: 'rgba(238,244,251,0.6)', size: 21 });
  }
  if (s.clock) {
    const sp = Math.abs(speed) < 1e-6 ? 'paused' : `${speed.toFixed(speed < 0.995 ? 2 : 1)}×`;
    const label = `${s.scenario.toUpperCase()} SCENARIO   ·   t = ${minus(simT.toFixed(2))} s   ·   ${sp}`;
    const w = measure(label, 24, 600, MONO) + 36;
    panel(W - 80 - w, 40, w, 48, { r: 12 });
    text(label, W - 80 - w / 2, 72, { size: 24, weight: 600, align: 'center', font: MONO, color: COL.text });
  }
}

// ---------------------------------------------------------------- proposals (SIMULATED, PLACEHOLDER inputs)
// status line for the proposal scenes (the same states as scene3d.js protectionMessage)
function protMessage(plan, st, t) {
  if (!st.assistMode) return { hud: plan.mode === 'airbag' ? 'AIRBAG BELT (proposed): disarmed, assist mode off' : 'PROJECTILE (proposed): disarmed, assist mode off', col: '#9fb2c8' };
  if (plan.mode === 'airbag') {
    const B = plan.airbag;
    if (t < B.startS) return { hud: 'AIRBAG BELT (proposed): armed', col: COL.cyan };
    if (t < B.fullS) return { hud: 'AIRBAG BELT (proposed): inflating', col: COL.amber };
    return { hud: 'AIRBAG BELT (proposed): inflated', col: COL.cyan };
  }
  const P = plan.projectile;
  if (t < P.launchS) return { hud: 'PROJECTILE (proposed): loaded', col: '#9fb2c8' };
  if (t < P.landS) return { hud: 'PROJECTILE (proposed): cushion in flight', col: COL.coral };
  if (t < P.settledS) return { hud: 'PROJECTILE (proposed): cushion landed, settling', col: COL.amber };
  return { hud: 'PROJECTILE (proposed): cushion in place', col: COL.cyan };
}

// a live event line on the scenario clock: span [a, b] filled up to t, labelled markers (alternating above and
// below; their times are in the card's rows), a cursor at t
function eventLine(x, y, w, t0, t1, span, marks, t) {
  const X = (v) => x + clamp((v - t0) / (t1 - t0), 0, 1) * w;
  g.strokeStyle = 'rgba(120,190,255,0.35)'; g.lineWidth = 2; g.beginPath(); g.moveTo(x, y); g.lineTo(x + w, y); g.stroke();
  if (span && t > span[0]) {
    rr(X(span[0]), y - 6, Math.max(2, X(Math.min(t, span[1])) - X(span[0])), 12, 6); g.fillStyle = span[2]; g.fill();
  }
  marks.forEach(([v, lab, col], i) => {
    const on = t >= v - 1e-9;
    g.fillStyle = on ? col : 'rgba(143,164,191,0.5)'; g.beginPath(); g.arc(X(v), y, 6, 0, Math.PI * 2); g.fill();
    text(lab, X(v), i % 2 === 0 ? y - 16 : y + 30, { size: 15, weight: 700, color: on ? col : COL.muted, align: 'center' });
  });
  if (t >= t0 && t <= t1) { g.fillStyle = COL.white; g.fillRect(X(t) - 1.5, y - 14, 3, 28); }
}

function cardRow(x, w, yy, lab, val, col = COL.text) {
  text(lab, x + 24, yy, { size: 20, color: COL.muted });
  text(val, x + w - 24, yy, { size: 22, weight: 700, color: col, align: 'right', font: MONO });
}

function drawAirbagCard(spec, simT, alpha) {
  if (alpha <= 0.01) return;
  const plan = PROT.airbag, B = plan.airbag, K = ctx.k.bag, imp = plan.impactS;
  const { x = 1290, y = 170, w = 550 } = spec;
  const h = 700;
  g.save(); g.globalAlpha = alpha;
  panel(x, y, w, h, { fill: 'rgba(10,18,34,0.9)', edge: 'rgba(255,181,71,0.55)' });
  header(x, y, w, 'HIP AIRBAG BELT · PROPOSED', ['SIMULATED', 'PLACEHOLDER'], { color: COL.amber });
  let yy = y + 68;
  for (const l of wrap(`Decides ${ctx.altcfg.airbag.trigger_location}`, w - 48, 18, 600)) { text(l, x + 24, yy, { size: 18, weight: 600, color: COL.text }); yy += 23; }
  yy += 14;
  cardRow(x, w, yy, 'trigger fires (belt)', `t = ${fmt(B.startS, 'n2')} s`, COL.amber); yy += 31;
  cardRow(x, w, yy, 'inflation setting (PLACEHOLDER)', fmt(B.inflationS, 's2'), COL.coral); yy += 31;
  cardRow(x, w, yy, 'bags full', simT >= B.fullS ? `t = ${fmt(B.fullS, 'n2')} s` : '…', COL.cyan); yy += 31;
  cardRow(x, w, yy, 'impact mark', simT >= imp ? `t = ${fmt(imp, 'n2')} s` : '…'); yy += 31;
  cardRow(x, w, yy, 'full before impact by', simT >= imp ? fmt(plan.marginS, 'ms') : '…', COL.cyan); yy += 20;
  const u = B.fullS > B.startS ? clamp((simT - B.startS) / (B.fullS - B.startS), 0, 1) : 0;
  yy += 26; bar(x + 24, yy, w - 48, 10, u, COL.amber, 'inflation', `${Math.round(100 * u)}%`);
  yy += 54;
  eventLine(x + 50, yy, w - 100, B.startS - 0.03, imp + 0.03, [B.startS, B.fullS, 'rgba(255,181,71,0.75)'],
    [[B.startS, 'trigger', COL.amber], [B.fullS, 'bags full', COL.cyan], [imp, 'impact', COL.white]], simT);
  yy += 46;
  g.strokeStyle = 'rgba(120,190,255,0.16)'; g.beginPath(); g.moveTo(x + 20, yy); g.lineTo(x + w - 20, yy); g.stroke();
  yy += 28;
  text(`${(K.link || 'Bluetooth').toUpperCase()}`, x + 24, yy, { size: 17, weight: 700, color: COL.muted }); yy += 26;
  for (const c of K.carries) {
    const ls = wrap(c, w - 66, 16, 500);
    g.fillStyle = COL.cyan; g.beginPath(); g.arc(x + 32, yy - 5, 3.5, 0, Math.PI * 2); g.fill();
    for (const l of ls) { text(l, x + 44, yy, { size: 16, color: COL.text }); yy += 20; }
    yy += 2;
  }
  yy += 6;
  text(`never carries: ${K.neverList.join(', ')}`, x + 24, yy, { size: 19, weight: 700, color: COL.cyan }); yy += 18;
  g.strokeStyle = 'rgba(120,190,255,0.16)'; g.beginPath(); g.moveTo(x + 20, yy + 10); g.lineTo(x + w - 20, yy + 10); g.stroke();
  yy += 36;
  text(`IN TIME · ${K.nFalls} RECORDED FALLS (held-out, v4)`, x + 24, yy, { size: 17, weight: 700, color: COL.muted });
  badge('RECORDED', x + w - 18, yy - 18, { size: 13, align: 'right' });
  yy += 36;
  bar(x + 24, yy, w - 48, 12, K.onBelt, COL.cyan, `decides on the belt · inflation ${fmt(K.inflation, 's2')}`, fmt(K.onBelt, 'pct'));
  yy += 46;
  bar(x + 24, yy, w - 48, 12, K.viaRobot, 'rgba(143,164,191,0.7)', `if the robot sent the command (+${fmt(K.ble, 'ms')} Bluetooth)`, fmt(K.viaRobot, 'pct'));
  g.restore();
}

function drawProjCard(spec, simT, alpha) {
  if (alpha <= 0.01) return;
  const plan = PROT.projectile, P = plan.projectile, imp = plan.impactS;
  const { x = 1290, y = 170, w = 550 } = spec;
  const h = 500;
  g.save(); g.globalAlpha = alpha;
  panel(x, y, w, h, { fill: 'rgba(10,18,34,0.9)', edge: 'rgba(255,181,71,0.55)' });
  header(x, y, w, 'PROJECTILE LAUNCH · PROPOSED', ['SIMULATED', 'PLACEHOLDER'], { color: COL.amber });
  let yy = y + 70;
  for (const l of wrap('Aimed at the empty floor where the hips will land, never at a person. Bench tests planned.', w - 48, 18, 600)) { text(l, x + 24, yy, { size: 18, weight: 600, color: COL.text }); yy += 23; }
  yy += 18;
  const ph = simT < P.launchS ? ['LOADED', '#9fb2c8'] : simT < P.landS ? ['IN FLIGHT', COL.coral] : simT < P.settledS ? ['LANDED · SETTLING', COL.amber] : ['IN PLACE', COL.cyan];
  cardRow(x, w, yy, 'cushion', ph[0], ph[1]); yy += 34;
  cardRow(x, w, yy, 'launch (trigger + latch)', `t = ${fmt(P.launchS, 'n2')} s`, COL.amber); yy += 34;
  cardRow(x, w, yy, 'flight setting (PLACEHOLDER)', fmt(P.flightS, 's2'), COL.coral); yy += 34;
  cardRow(x, w, yy, 'launch angle · speed', `${fmt(P.angleDeg, 'd1')} · ${fmt(P.v0, 'n1')} m/s`); yy += 34;
  cardRow(x, w, yy, 'flat in place', simT >= P.settledS ? `t = ${fmt(P.settledS, 'n2')} s` : '…', COL.cyan); yy += 34;
  cardRow(x, w, yy, 'impact mark', simT >= imp ? `t = ${fmt(imp, 'n2')} s` : '…'); yy += 34;
  cardRow(x, w, yy, 'in place before impact by', simT >= imp ? fmt(plan.marginS, 'ms') : '…', COL.cyan); yy += 60;
  eventLine(x + 50, yy, w - 100, plan.triggerS - 0.02, imp + 0.03, [P.launchS, P.landS, 'rgba(255,138,110,0.75)'],
    [[plan.triggerS, 'trigger', COL.amber], [P.landS, 'lands', COL.coral], [P.settledS, 'flat', COL.cyan], [imp, 'impact', COL.white]], simT);
  yy += 56;
  for (const l of wrap('Fast setting for this simulated fall. The optimised angle (next) trades some speed to keep the landing energy within the PLACEHOLDER limit.', w - 48, 16, 500)) { text(l, x + 24, yy, { size: 16, color: COL.muted }); yy += 21; }
  g.restore();
}
const PROP_CARDS = { airbag: drawAirbagCard, projectile: drawProjCard };

// ---------------------------------------------------------------- risk ribbon (SIMULATED rule)
function drawRibbon(d, simT, range, markers, st) {
  const x = 80, y = 930, w = W - 160, h = 116;
  panel(x, y, w, h);
  const r = d.risk, thr = r.thresholds;
  const px0 = x + 250, px1 = x + w - 190, py0 = y + 14, py1 = y + h - 26;
  const [ta, tb] = range;
  const X = (t) => px0 + (t - ta) / (tb - ta) * (px1 - px0);
  const Y = (v) => py1 - clamp(v, 0, 1) * (py1 - py0);
  text('ILLUSTRATIVE RISK', x + 20, y + 36, { size: 20, weight: 700, color: COL.muted });
  badge('SIMULATED', x + 20, y + 46, { size: 13 });
  const c = LEVEL_COL[st.level];
  text(st.risk === null ? '—' : n2(st.risk), x + 20, y + 104, { size: 30, weight: 700, color: c, font: MONO });
  text(st.levelName, x + 98, y + 102, { size: 22, weight: 600, color: c });
  g.strokeStyle = 'rgba(120,190,255,0.16)'; g.lineWidth = 1;
  for (let t = Math.ceil(ta); t <= tb; t += 1) {
    g.beginPath(); g.moveTo(X(t), py1); g.lineTo(X(t), py1 + (t % 2 === 0 ? 8 : 4)); g.stroke();
    if (t % 2 === 0) text(`${t} s`, X(t), py1 + 22, { size: 14, color: COL.muted, align: 'center', font: MONO });
  }
  [['monitor', 'Monitor', COL.cyan], ['alert', 'Alert', COL.amber], ['act', 'Act', COL.coral]].forEach(([k, lab, col]) => {
    const yy = Y(thr[k]);
    g.save(); g.setLineDash([7, 6]); g.strokeStyle = col; g.globalAlpha = 0.7; g.lineWidth = 1.4;
    g.beginPath(); g.moveTo(px0, yy); g.lineTo(px1, yy); g.stroke(); g.restore();
    text(`${lab} ${thr[k]}`, px1 + 12, yy + 6, { size: 17, weight: 600, color: col, font: MONO });
  });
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
  const mark = (t, col, label, dashed, row) => {
    if (t === null || t === undefined || simT < t || t < ta || t > tb) return;
    g.save(); g.strokeStyle = col; g.lineWidth = 2; if (dashed) g.setLineDash([5, 5]);
    g.beginPath(); g.moveTo(X(t), py0 - 4); g.lineTo(X(t), py1); g.stroke(); g.restore();
    const lw = measure(label, 16, 600) + 16;
    const lx = clamp(X(t) - lw / 2, px0, px1 - lw);
    rr(lx, y - 30 - row * 32, lw, 26, 6); g.fillStyle = 'rgba(8,15,28,0.9)'; g.fill(); g.strokeStyle = col; g.lineWidth = 1.2; g.stroke();
    text(label, lx + 8, y - 12 - row * 32, { size: 16, weight: 600, color: col });
  };
  const tr = d.robot.trigger || {};
  if (markers.includes('cue')) mark(r.cue_s, COL.coral, `Alert prompt · t = ${fmt(r.cue_s, 's1')}`, false, 0);
  if (markers.includes('onset')) mark(d.truth.onset_mark, COL.white, `onset mark · ${fmt(d.truth.onset_mark, 's2')}`, true, 1);
  if (markers.includes('trigger')) mark(num(tr.trigger_s), COL.amber, `pre-impact trigger · t = ${fmt(tr.trigger_s, 's2')} · ${fmt(tr.side, 'upper')}`, false, 0);
  if (markers.includes('impact')) mark(d.truth.impact_mark, COL.white, `impact mark · ${fmt(d.truth.impact_mark, 's2')}`, true, 1);
  if (markers.includes('detected')) mark(num(d.robot.fall_detected_s), COL.cyan, `fall detected · t = ${fmt(d.robot.fall_detected_s, 's1')}`, false, 0);
  if (simT >= ta && simT <= tb) { g.fillStyle = COL.cyan; g.fillRect(X(simT) - 1, py0 - 4, 2, py1 - py0 + 8); }
}

function drawLevelChip(st, x, y) {
  const c = LEVEL_COL[st.level];
  const label = st.risk === null ? 'LEVEL: —  (first update not yet)' : `LEVEL: ${st.levelName.toUpperCase()}   risk ${n2(st.risk)}`;
  const w = measure(label, 24, 700, MONO) + 40;
  panel(x, y, w, 48, { r: 12, edge: c });
  g.fillStyle = c; rr(x, y, 8, 48, 4); g.fill();
  text(label, x + 24, y + 33, { size: 24, weight: 700, color: st.level >= 2 ? c : COL.text, font: MONO });
}

function drawPrompt(st, anchors, pos, alpha = 1) {
  if (!st || !st.prompt || alpha <= 0.01) return;
  g.save(); g.globalAlpha *= alpha;
  const a = anchors.display;
  const col = LEVEL_COL[st.level];
  const label = `“${st.prompt}”`;
  const tw = measure(label, 32, 600);
  const bw = Math.max(tw, measure('ROBOT · Alert prompt (voice + screen)', 18, 700)) + 48, bh = 92;
  const [bx, by] = pos;
  panel(bx, by, bw, bh, { edge: col, fill: 'rgba(10,18,34,0.9)' });
  text('ROBOT · Alert prompt (voice + screen)', bx + 24, by + 30, { size: 18, weight: 700, color: col });
  text(label, bx + 24, by + 70, { size: 32, weight: 600, color: COL.white });
  if (a && a.visible) {
    g.strokeStyle = col; g.lineWidth = 2; g.beginPath();
    g.moveTo(clamp(a.x, bx + 20, bx + bw - 20), by + (a.y < by ? 0 : bh)); g.lineTo(a.x, a.y); g.stroke();
    g.fillStyle = col; g.beginPath(); g.arc(a.x, a.y, 5, 0, Math.PI * 2); g.fill();
  }
  g.restore();
}

// ---------------------------------------------------------------- cushion carts panel (SIMULATED)
const STG = (() => {
  const S = fall.robot.staging, ev = S.events || {};
  const n = S.t.length, t0 = S.t[0], dt = (S.t[n - 1] - t0) / (n - 1);
  const out = { t0, t1: S.t[n - 1], ev, seated: num(S.seated_since_s), sides: {} };
  for (const side of ['left', 'right']) {
    const s = S.sides[side];
    const ts = num(ev[`staged_${side}_s`]);
    const i = ts === null ? n - 1 : clamp(Math.round((ts - t0) / dt), 0, n - 1);
    out.sides[side] = { x0: s.x[0], xs: s.x[i] };
  }
  return out;
})();

function bar(x, y, w, h, frac, col, label, valueText) {
  rr(x, y, w, h, h / 2); g.fillStyle = 'rgba(120,190,255,0.10)'; g.fill();
  if (frac > 0.002) { rr(x, y, Math.max(h, w * clamp(frac, 0, 1)), h, h / 2); g.fillStyle = col; g.fill(); }
  text(label, x, y - 8, { size: 17, color: COL.muted });
  text(valueText, x + w, y - 8, { size: 17, weight: 700, color: COL.text, align: 'right', font: MONO });
}

function drawCartPanel(st, simT, alpha, d) {
  if (alpha <= 0.01 || !st.staging.available) return;
  const x = 1392, y = 214, w = 448, h = 600;
  g.save(); g.globalAlpha = alpha;
  panel(x, y, w, h);
  header(x, y, w, 'CUSHION CARTS', ['SIMULATED']);
  const sg = st.staging;
  const phCol = sg.phase === 'staged' ? COL.cyan : sg.phase === 'docked' ? COL.muted : COL.amber;
  text('phase', x + 22, y + 78, { size: 18, color: COL.muted });
  text(sg.phase.toUpperCase() + (sg.held ? ` · WAITING (${sg.holdReason})` : ''), x + 90, y + 79, { size: 24, weight: 700, color: phCol, font: MONO });
  let yy = y + 112;
  for (const side of ['left', 'right']) {
    const c = sg[side], geo = STG.sides[side];
    const prog = Math.abs(geo.x0 - geo.xs) > 1e-6 ? (geo.x0 - c.x) / (geo.x0 - geo.xs) : 0;
    text(`${side.toUpperCase()} CART`, x + 22, yy + 24, { size: 20, weight: 700, color: COL.text });
    const mv = c.moving ? 'MOVING' : 'STILL';
    text(mv, x + w - 22, yy + 24, { size: 18, weight: 700, color: c.moving ? COL.amber : COL.muted, align: 'right', font: MONO });
    text(`x ${minus(c.x.toFixed(2))} m   y ${minus(c.y.toFixed(2))} m`, x + 22, yy + 50, { size: 17, color: COL.muted, font: MONO });
    bar(x + 22, yy + 82, w - 44, 10, prog, COL.cyan, 'lane travel', `${Math.round(100 * clamp(prog, 0, 1))}%`);
    bar(x + 22, yy + 124, w - 44, 10, c.unfold, COL.amber, 'cushion unfolded', `${Math.round(100 * c.unfold)}%`);
    yy += 150;
  }
  // staging timeline on the scenario clock
  const ta = STG.t0, tb = Math.max(num(d.truth.rise_start) || 0, num(STG.ev.staged_s) || 0) + 2;
  const tx0 = x + 44, tx1 = x + w - 44, ty = y + h - 74;
  const X = (t) => tx0 + (t - ta) / (tb - ta) * (tx1 - tx0);
  text('staging timeline · scenario clock (s)', x + 22, ty - 48, { size: 17, color: COL.muted });
  g.strokeStyle = 'rgba(120,190,255,0.35)'; g.lineWidth = 2; g.beginPath(); g.moveTo(tx0, ty); g.lineTo(tx1, ty); g.stroke();
  const evs = [[STG.seated, 'seated', COL.muted], [num(STG.ev.start_s), 'carts leave', COL.amber], [num(STG.ev.staged_s), 'in place', COL.cyan], [num(d.truth.rise_start), 'rise', COL.white]];
  evs.forEach(([t, lab, col], i) => {
    if (t === null) return;
    g.fillStyle = col; g.beginPath(); g.arc(X(t), ty, 5, 0, Math.PI * 2); g.fill();
    const up = i % 2 === 0;
    text(lab, X(t), up ? ty - 14 : ty + 26, { size: 15, weight: 600, color: col, align: 'center' });
    text(minus(t.toFixed(1)), X(t), up ? ty + 26 : ty + 44, { size: 14, color: COL.muted, align: 'center', font: MONO });
  });
  if (simT >= ta && simT <= tb) { g.fillStyle = COL.cyan; g.fillRect(X(simT) - 1.5, ty - 12, 3, 24); }
  g.restore();
}

// ---------------------------------------------------------------- pre-impact trigger panel (SIMULATED)
function drawTriggerPanel(d, st, simT, alpha) {
  if (alpha <= 0.01) return;
  const tr = d.robot.trigger || {}, imp = num(d.truth.impact_mark), ts = num(tr.trigger_s);
  if (ts === null) return;
  const x = 1250, y = 214, w = 590, h = 430;
  g.save(); g.globalAlpha = alpha;
  panel(x, y, w, h, { fill: 'rgba(10,18,34,0.9)', edge: 'rgba(255,181,71,0.55)' });
  header(x, y, w, 'PRE-IMPACT TRIGGER', ['SIMULATED'], { color: COL.amber });
  const row = (lab, val, yy, col = COL.text, note = '') => {
    text(lab, x + 24, yy, { size: 22, color: COL.muted });
    text(val, x + w - 24, yy, { size: 24, weight: 700, color: col, align: 'right', font: MONO });
    if (note) text(note, x + 24, yy + 22, { size: 15, color: COL.muted });
  };
  row('trigger fires', `t = ${fmt(ts, 's2')}`, y + 84, COL.amber);
  row('spoken cue', 'given', y + 128, COL.text, 'releases no hardware');
  row('predicted side (logged)', fmt(tr.side, 'upper'), y + 184, COL.amber);
  const after = imp !== null && simT >= imp;
  row('impact mark', after ? `t = ${fmt(imp, 's2')}` : '…', y + 238, COL.text, 'by construction');
  row('head start (impact − trigger)', after ? fmt(imp - ts, 's2') : '…', y + 294, COL.cyan);
  row('landed on', after ? `${fmt(d.truth.fall_side, 'upper')} STAGED CUSHION` : '…', y + 340, COL.cyan);
  const mv = st.staging.moving;
  row('carts moving now', mv ? 'YES' : 'NO · nothing moves', y + 390, mv ? COL.coral : COL.cyan);
  g.restore();
}

function drawCaregiver(d, simT, alpha, pos = [80, 300]) {
  if (alpha <= 0.01) return;
  const [x, y] = pos, w = 560, h = 250;
  const cm = d.robot.caregiver_message || { fields: [], excluded: [] };
  g.save(); g.globalAlpha = alpha;
  panel(x, y, w, h, { fill: 'rgba(14,26,46,0.92)', edge: 'rgba(238,244,251,0.35)' });
  header(x, y, w, 'CAREGIVER MESSAGE', ['SIMULATED']);
  text('Check-in request', x + 24, y + 92, { size: 34, weight: 700, color: COL.white });
  g.strokeStyle = COL.text; g.lineWidth = 2.5; g.beginPath(); g.arc(x + 38, y + 128, 12, 0, Math.PI * 2); g.stroke();
  g.beginPath(); g.moveTo(x + 38, y + 128); g.lineTo(x + 38, y + 120); g.moveTo(x + 38, y + 128); g.lineTo(x + 45, y + 131); g.stroke();
  text(`Time of the event (fall detected at t = ${fmt(d.robot.fall_detected_s, 's1')})`, x + 62, y + 136, { size: 22, color: COL.text });
  g.strokeStyle = 'rgba(238,244,251,0.18)'; g.beginPath(); g.moveTo(x + 24, y + 160); g.lineTo(x + w - 24, y + 160); g.stroke();
  g.strokeStyle = COL.cyan; g.lineWidth = 2.5; rr(x + 26, y + 180, 26, 18, 3); g.stroke();
  g.beginPath(); g.moveTo(x + 22, y + 204); g.lineTo(x + 58, y + 174); g.stroke();
  text(`Never sent: ${cm.excluded.join(', ')}`, x + 70, y + 198, { size: 24, weight: 700, color: COL.cyan });
  text(`Sent: ${cm.fields.join(' + ')} only`, x + 24, y + 234, { size: 18, color: COL.muted });
  g.restore();
}

function lockIcon(x, y, col) {
  g.save(); g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 3;
  g.beginPath(); g.arc(x + 11, y + 8, 8, Math.PI, 0); g.stroke();
  rr(x, y + 8, 22, 18, 3); g.fill(); g.restore();
}

function drawCallouts(list, anchors, u, s) {
  for (const c of list || []) {
    const sim = (p) => (p ? invSim(s.sim, num(getPath(ctx, p))) : null);
    const k = appear(u, c.atSim ? sim(c.atSim) ?? c.at : c.at, c.untilSim ? sim(c.untilSim) ?? c.until : c.until);
    if (k <= 0) continue;
    const a = anchors[c.anchor];
    if (!a) continue;
    const title = R(c.title), body = R(c.text);
    const tw = Math.max(measure(title, 24, 700), measure(body, 20, 500)) + 40 + (c.icon ? 34 : 0) + (c.badge ? measure(c.badge, 13, 700) + 30 : 0);
    const [bx, by] = c.pos;
    const left = bx + tw / 2 < a.x;
    g.save(); g.globalAlpha = k;
    g.strokeStyle = COL.cyan; g.lineWidth = 1.6;
    const ex = left ? bx + tw : bx, ey = by + 36;
    g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(ex + (left ? 24 : -24), ey); g.lineTo(ex, ey); g.stroke();
    g.fillStyle = COL.cyan; g.beginPath(); g.arc(a.x, a.y, 5, 0, Math.PI * 2); g.fill();
    g.strokeStyle = 'rgba(56,214,255,0.35)'; g.beginPath(); g.arc(a.x, a.y, 12, 0, Math.PI * 2); g.stroke();
    panel(bx, by, tw, 74, { edge: 'rgba(56,214,255,0.45)' });
    let ix = bx + 20;
    if (c.icon === 'lock') { lockIcon(ix, by + 12, COL.cyan); ix += 34; }
    text(title, ix, by + 32, { size: 24, weight: 700, color: COL.white });
    text(body, ix, by + 60, { size: 20, color: COL.cyan });
    if (c.badge) badge(c.badge, bx + tw - 14, by + 12, { size: 13, align: 'right' });
    g.restore();
  }
}

// ---------------------------------------------------------------- result tiles and plots
function drawTile(t, alpha) {
  if (alpha <= 0.01) return;
  const { x, y, w, h } = t;
  const col = COL[t.color || 'cyan'] || COL.cyan;
  g.save(); g.globalAlpha = alpha;
  panel(x, y, w, h, { fill: 'rgba(10,18,34,0.88)', edge: 'rgba(56,214,255,0.4)' });
  g.fillStyle = col; rr(x, y + 16, 6, h - 32, 3); g.fill();
  let bx = x + w - 16;
  for (const b of [...(t.badges || ['RECORDED'])].reverse()) bx -= badge(b, bx, y + 14, { size: 14, align: 'right' }) + 8;
  text(R(t.kicker), x + 26, y + 36, { size: 18, weight: 700, color: COL.muted });
  const big = R(t.value);
  const bs = t.size || 92;
  text(big, x + 24, y + 38 + bs * 0.92, { size: bs, weight: 700, color: col });
  const vw = measure(big, bs, 700);
  if (t.unit) text(R(t.unit), x + 34 + vw, y + 38 + bs * 0.92, { size: 26, weight: 600, color: COL.text });
  let yy = y + 38 + bs * 0.92 + 36;
  for (const l of wrap(R(t.label), w - 52, 22, 600)) { text(l, x + 26, yy, { size: 22, weight: 600, color: COL.text }); yy += 28; }
  if (t.sub) for (const l of wrap(R(t.sub), w - 52, 17, 500)) { text(l, x + 26, yy + 2, { size: 17, color: COL.muted }); yy += 22; }
  g.restore();
}

function axesBox(x0, y0, x1, y1) {
  g.strokeStyle = 'rgba(120,190,255,0.22)'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(x0, y0); g.lineTo(x0, y1); g.lineTo(x1, y1); g.stroke();
}

function plotLeadHist(p, k) {
  const T = ctx.v4.preimpact.test, L = T.lead_s, vals = L.values;
  const { x, y, w, h } = p;
  panel(x, y, w, h, { fill: 'rgba(10,18,34,0.86)' });
  header(x, y, w, 'HEAD START BEFORE IMPACT · v4 trigger', ['RECORDED']);
  text(`SisFall test falls caught before impact: ${L.n} of ${T.n_falls} (participants never used in training)`, x + 22, y + 62, { size: 16, color: COL.muted });
  const bw = 0.05, nb = Math.ceil((Math.max(...vals) + 1e-9) / bw);
  const cnt = new Array(nb).fill(0);
  for (const v of vals) cnt[Math.min(nb - 1, Math.floor(v / bw))]++;
  const cmax = Math.max(...cnt);
  const px0 = x + 60, px1 = x + w - 24, py0 = y + 86, py1 = y + h - 44;
  axesBox(px0, py0, px1, py1);
  const X = (t) => px0 + t / (nb * bw) * (px1 - px0);
  const Y = (c) => py1 - c / cmax * (py1 - py0);
  for (let i = 0; i < nb; i++) {
    const kk = clamp(k * nb * 1.2 - i, 0, 1);
    if (kk <= 0) continue;
    const yy = py1 - (py1 - Y(cnt[i])) * ease(kk);
    g.fillStyle = 'rgba(56,214,255,0.75)'; g.fillRect(X(i * bw) + 1.5, yy, X(bw) - X(0) - 3, py1 - yy);
  }
  for (let t = 0; t <= nb * bw + 1e-9; t += 0.1) {
    text(t.toFixed(1), X(t), py1 + 20, { size: 14, color: COL.muted, align: 'center', font: MONO });
  }
  text('seconds before impact', (px0 + px1) / 2, py1 + 38, { size: 14, color: COL.muted, align: 'center' });
  text(`${cmax}`, px0 - 8, py0 + 10, { size: 13, color: COL.muted, align: 'right', font: MONO });
  text('0', px0 - 8, py1, { size: 13, color: COL.muted, align: 'right', font: MONO });
  if (k > 0.6) {
    const a = ease((k - 0.6) / 0.3);
    g.save(); g.globalAlpha *= a; g.strokeStyle = COL.amber; g.lineWidth = 2.5; g.setLineDash([6, 5]);
    g.beginPath(); g.moveTo(X(L.median), py0 - 4); g.lineTo(X(L.median), py1); g.stroke(); g.restore();
    text(`median ${fmt(L.median, 'ms')}`, X(L.median) + 10, py0 + 18, { size: 18, weight: 700, color: COL.amber, alpha: a });
  }
}

function plotDirection(p, k) {
  const D = ctx.k.dir;
  const { x, y, w, h } = p;
  panel(x, y, w, h, { fill: 'rgba(10,18,34,0.86)' });
  header(x, y, w, 'FALL DIRECTION AT THE TRIGGER MOMENT', ['RECORDED']);
  text(`forward / backward / lateral · ${D.model.n} trigger moments · ${D.model.n_participants} SisFall test participants · participant-bootstrap 95% CI`, x + 22, y + 62, { size: 16, color: COL.muted });
  const rows = [
    { lab: `v5 adopted model ${D.adopted} (${D.averageOf} average)`, v: D.model.accuracy, ci: D.model.accuracy_ci95_participant_bootstrap, col: COL.cyan },
    { lab: `v4 direction model (${D.reference})`, v: D.ref.accuracy, ci: D.ref.accuracy_ci95_participant_bootstrap, col: '#7fb4d9' },
    { lab: 'v3 direction model (A3)', v: D.v3.accuracy, ci: D.v3.accuracy_ci95_participant_bootstrap, col: '#5f86ad' },
  ];
  if (D.baselinesEqual) rows.push({ lab: 'most common direction (= activity-only baseline)', v: D.majority, ci: null, col: COL.muted });
  else rows.push({ lab: 'most common direction', v: D.majority, ci: null, col: COL.muted }, { lab: 'activity-only baseline', v: D.activity, ci: null, col: COL.muted });
  const lx = x + 22, bx0 = x + 22, bx1 = x + w - 110;
  const X = (v) => bx0 + v * (bx1 - bx0);
  let yy = y + 96;
  g.strokeStyle = 'rgba(120,190,255,0.12)'; g.lineWidth = 1;
  for (const gv of [0.25, 0.5, 0.75, 1]) { g.beginPath(); g.moveTo(X(gv), yy - 6); g.lineTo(X(gv), yy + rows.length * 58 - 14); g.stroke(); }
  rows.forEach((r, i) => {
    const kk = ease(clamp(k * 1.6 - i * 0.18, 0, 1));
    text(r.lab, lx, yy + 14, { size: 18, weight: 600, color: COL.text });
    rr(bx0, yy + 22, (X(r.v) - bx0) * kk, 18, 5); g.fillStyle = r.col; g.fill();
    if (r.ci && kk > 0.95) {
      g.strokeStyle = COL.white; g.lineWidth = 2;
      g.beginPath(); g.moveTo(X(r.ci[0]), yy + 31); g.lineTo(X(r.ci[1]), yy + 31);
      g.moveTo(X(r.ci[0]), yy + 24); g.lineTo(X(r.ci[0]), yy + 38); g.moveTo(X(r.ci[1]), yy + 24); g.lineTo(X(r.ci[1]), yy + 38); g.stroke();
    }
    text(fmt(r.v, 'p1'), x + w - 22, yy + 38, { size: 22, weight: 700, color: r.col === COL.muted ? COL.muted : COL.white, align: 'right', font: MONO, alpha: kk });
    yy += 58;
  });
  // paired differences (forest plot)
  const fy = yy + 18;
  text('paired difference, same trigger moments (percentage points)', lx, fy, { size: 17, weight: 700, color: COL.muted });
  const diffs = [[`${D.adopted} − ${D.reference} (vs v4 model)`, D.vsRef]];
  const lo = Math.min(-0.02, ...diffs.map(([, d]) => d.lo)), hi = Math.max(0.05, ...diffs.map(([, d]) => d.hi));
  const fx0 = x + 300, fx1 = x + w - 250;
  const F = (v) => fx0 + (v - lo) / (hi - lo) * (fx1 - fx0);
  g.strokeStyle = 'rgba(238,244,251,0.5)'; g.lineWidth = 1.5; g.setLineDash([4, 4]);
  g.beginPath(); g.moveTo(F(0), fy + 12); g.lineTo(F(0), fy + 102); g.stroke(); g.setLineDash([]);
  text('0', F(0), fy + 118, { size: 13, color: COL.muted, align: 'center', font: MONO });
  diffs.forEach(([lab, d], i) => {
    const yy2 = fy + 38 + i * 44;
    const kk = ease(clamp(k * 1.6 - 0.8 - i * 0.2, 0, 1));
    const col = d.excludesZero ? COL.cyan : COL.muted;
    text(lab, lx, yy2 + 6, { size: 17, weight: 600, color: COL.text });
    g.save(); g.globalAlpha *= kk;
    g.strokeStyle = col; g.lineWidth = 3; g.beginPath(); g.moveTo(F(d.lo), yy2); g.lineTo(F(d.hi), yy2); g.stroke();
    g.fillStyle = col; g.beginPath(); g.arc(F(d.difference), yy2, 7, 0, Math.PI * 2); g.fill();
    text(`${fmt(d.difference, 'sp1')} [${fmt(d.lo, 'sp1')}, ${fmt(d.hi, 'sp1')}]`, fx1 + 18, yy2 - 2, { size: 17, weight: 700, color: COL.white, font: MONO });
    text(d.excludesZero ? 'gain confirmed: 95% interval above 0' : '95% interval', fx1 + 18, yy2 + 18, { size: 15, weight: 600, color: col });
    g.restore();
  });
}

function plotUpfall(p, k) {
  const U = ctx.k.up;
  const { x, y, w, h } = p;
  panel(x, y, w, h, { fill: 'rgba(10,18,34,0.86)' });
  header(x, y, w, 'UP-FALL \u00b7 WAIST vs WAIST + CAMERA \u00b7 v4', ['RECORDED']);
  const rows = [['waist IMU', U.waist, '#7fb4d9'], ['waist IMU + camera', U.both, COL.cyan]];
  const px0 = x + 70, px1 = x + w - 30, py0 = y + 140, py1 = y + h - 150;
  axesBox(px0, py0, px1, py1);
  const Y = (v) => py1 - v * (py1 - py0);
  for (const gv of [0.25, 0.5, 0.75, 1]) {
    g.strokeStyle = 'rgba(120,190,255,0.10)'; g.beginPath(); g.moveTo(px0, Y(gv)); g.lineTo(px1, Y(gv)); g.stroke();
    text(`${Math.round(gv * 100)}%`, px0 - 8, Y(gv) + 5, { size: 13, color: COL.muted, align: 'right', font: MONO });
  }
  text(`fall trials that raised an Alert (of ${U.waist.n_falls}), Wilson 95% CI`, x + 22, y + 62, { size: 16, color: COL.muted });
  text(`${ctx.upfall.n_participants} participants, each scored by a model that never saw them`, x + 22, y + 84, { size: 16, color: COL.muted });
  text(ctx.v4up.note, x + 22, y + 106, { size: 16, color: COL.muted });
  const slotW = (px1 - px0) / rows.length;
  rows.forEach(([lab, r, col], i) => {
    const kk = ease(clamp(k * 1.5 - i * 0.25, 0, 1));
    const cx = px0 + slotW * (i + 0.5), bw2 = slotW * 0.42;
    const top = py1 - (py1 - Y(r.sensitivity_fall)) * kk;
    rr(cx - bw2 / 2, top, bw2, py1 - top, 6); g.fillStyle = col; g.fill();
    if (kk > 0.95) {
      const [a, b] = r.sensitivity_fall_ci95;
      g.strokeStyle = COL.white; g.lineWidth = 2; g.beginPath();
      g.moveTo(cx, Y(a)); g.lineTo(cx, Y(b)); g.moveTo(cx - 10, Y(a)); g.lineTo(cx + 10, Y(a)); g.moveTo(cx - 10, Y(b)); g.lineTo(cx + 10, Y(b)); g.stroke();
      text(fmt(r.sensitivity_fall, 'p1'), cx, Y(b) - 12, { size: 24, weight: 700, color: COL.white, align: 'center', font: MONO });
    }
    text(lab, cx, py1 + 26, { size: 19, weight: 700, color: COL.text, align: 'center' });
    text(`window AUROC ${fmt(r.auroc_window, 'n3')}`, cx, py1 + 52, { size: 17, color: COL.cyan, align: 'center', font: MONO, alpha: kk });
    text(`${fmt(r.false_prompts_per_hour, 'n2')} false prompts/h [${fmt(r.false_prompts_per_hour_ci95[0], 'n2')}, ${fmt(r.false_prompts_per_hour_ci95[1], 'n2')}]`, cx, py1 + 76, { size: 15, color: COL.muted, align: 'center', font: MONO, alpha: kk });
  });
  text('side by side only: no paired test of the difference is reported', x + 22, y + h - 22, { size: 15, color: COL.muted });
}

function plotCoverage(p, k) {
  const r3 = ctx.r3, S = r3.sources;
  const { x, y, w, h } = p;
  panel(x, y, w, h, { fill: 'rgba(10,18,34,0.86)' });
  header(x, y, w, 'LAUNCH COVERAGE C(t) · share of test falls a launch would reach in time', ['RECORDED', 'PLACEHOLDER'], { size: 17 });
  const curves = [['v2', S.v2, 'rgba(95,134,173,0.6)'], ['v3', S.v3, 'rgba(127,180,217,0.75)'], ['v4', S.v4, COL.cyan]];
  const tmax = Math.max(...S.v4.curve.map((c) => c.mechanism_s));
  const px0 = x + 70, px1 = x + w - 30, py0 = y + 80, py1 = y + h - 70;
  axesBox(px0, py0, px1, py1);
  const X = (t) => px0 + t / tmax * (px1 - px0);
  const Y = (v) => py1 - v * (py1 - py0);
  for (const gv of [0.25, 0.5, 0.75, 1]) {
    g.strokeStyle = 'rgba(120,190,255,0.10)'; g.beginPath(); g.moveTo(px0, Y(gv)); g.lineTo(px1, Y(gv)); g.stroke();
    text(`${Math.round(gv * 100)}%`, px0 - 8, Y(gv) + 5, { size: 13, color: COL.muted, align: 'right', font: MONO });
  }
  for (let t = 0; t <= tmax + 1e-9; t += 0.1) text(t.toFixed(1), X(t), py1 + 20, { size: 13, color: COL.muted, align: 'center', font: MONO });
  text('mechanism time after the trigger, t (s)', (px0 + px1) / 2, py1 + 40, { size: 14, color: COL.muted, align: 'center' });
  const tcut = k * tmax * 1.05;
  curves.forEach(([lab, s, col], ci) => {
    g.strokeStyle = col; g.lineWidth = ci === 2 ? 3 : 1.8; g.beginPath();
    let started = false;
    for (const c of s.curve) {
      if (c.mechanism_s > tcut) break;
      if (!started) { g.moveTo(X(c.mechanism_s), Y(c.share_of_falls)); started = true; } else g.lineTo(X(c.mechanism_s), Y(c.share_of_falls));
    }
    g.stroke();
    text(`${lab} trigger`, px1 - 8, py0 + 18 + ci * 20, { size: 14, weight: 600, color: col, align: 'right' });
  });
  const tot = r3.rev21.total_s, share = S.v4.rev21_share_of_falls_in_time;
  if (tcut >= tot) {
    const a = ease(clamp((tcut - tot) / 0.08, 0, 1));
    g.save(); g.globalAlpha *= a;
    g.strokeStyle = COL.coral; g.lineWidth = 2; g.setLineDash([6, 5]);
    g.beginPath(); g.moveTo(X(tot), py0); g.lineTo(X(tot), py1); g.stroke(); g.setLineDash([]);
    g.fillStyle = COL.coral; g.beginPath(); g.arc(X(tot), Y(share), 7, 0, Math.PI * 2); g.fill();
    text(`rev 2.1 latch + deploy = ${fmt(tot, 's2')} (PLACEHOLDER)`, X(tot) - 12, py0 + 64, { size: 16, weight: 700, color: COL.coral, align: 'right' });
    text(`C = ${fmt(share, 'pct')}  (${S.v4.rev21_falls_in_time} of ${S.v4.n_falls})`, X(tot) - 12, py0 + 94, { size: 18, weight: 700, color: COL.coral, align: 'right' });
    g.restore();
  }
}

function drawRules(rl, alpha) {
  if (alpha <= 0.01) return;
  const { x, y, w } = rl;
  const items = rl.items.map((it) => ({ head: R(it.head), lines: wrap(R(it.text), w - 60, 18, 500), badge: it.badge }));
  const h = 70 + items.reduce((s, it) => s + 36 + it.lines.length * 23, 0);
  g.save(); g.globalAlpha = alpha;
  panel(x, y, w, h, { fill: 'rgba(10,18,34,0.88)' });
  header(x, y, w, R(rl.title), rl.badges || ['DESIGN']);
  let yy = y + 78;
  for (const it of items) {
    g.fillStyle = COL.cyan; g.beginPath(); g.arc(x + 30, yy - 7, 5, 0, Math.PI * 2); g.fill();
    text(it.head, x + 46, yy, { size: 22, weight: 700, color: COL.white });
    if (it.badge) badge(it.badge, x + w - 18, yy - 20, { size: 13, align: 'right' });
    yy += 26;
    for (const l of it.lines) { text(l, x + 46, yy, { size: 18, color: COL.muted }); yy += 23; }
    yy += 10;
  }
  g.restore();
}

const PLOTS = { leadHist: plotLeadHist, direction: plotDirection, upfall: plotUpfall, coverage: plotCoverage };

// ---------------------------------------------------------------- captions and cards
function drawBrand(main, sub, a) {
  g.save(); g.globalAlpha = a;
  const y0 = 470;
  g.fillStyle = COL.cyan; g.fillRect(W / 2 - 50, y0 - 120, 100, 4);
  text(main, W / 2, y0, { size: 132, weight: 700, align: 'center', color: COL.white });
  wrap(sub, 1400, 40, 500).forEach((l, i) => text(l, W / 2, y0 + 86 + i * 54, { size: 40, weight: 500, align: 'center', color: COL.cyan }));
  g.restore();
}

function drawCaption(T, bottom) {
  const c = captions.find((k) => T >= k.start && T < k.end);
  if (!c) return;
  const a = clamp(Math.min((T - c.start) / 0.25, (c.end - T) / 0.25), 0, 1);
  const style = c.style || 'lower';
  if (style === 'brand') {
    const [main, ...rest] = c.resolved.split('\n');
    drawBrand(main, rest.join(' '), a);
    return;
  }
  g.save(); g.globalAlpha = a;
  if (style === 'close') {
    const [tag, line, ...rest] = c.resolved.split('\n');
    g.fillStyle = COL.cyan; g.fillRect(W / 2 - 50, 150, 100, 4);
    text(tag, W / 2, 268, { size: 112, weight: 700, align: 'center', color: COL.white });
    let yy = 340;
    wrap(line, 1600, 30, 600).forEach((l) => { text(l, W / 2, yy, { size: 30, weight: 600, align: 'center', color: COL.cyan }); yy += 42; });
    if (rest.length) { yy += 6; wrap(rest.join(' '), 1600, 24, 500).forEach((l) => { text(l, W / 2, yy, { size: 24, align: 'center', color: COL.text }); yy += 34; }); }
    yy += 30;
    text('DATASETS', 240, yy, { size: 18, weight: 700, color: COL.muted }); yy += 30;
    for (const it of sources.datasets) {
      text(it.name, 240, yy, { size: 21, weight: 700, color: COL.text });
      yy += 26;
      for (const l of wrap(it.citation, 1440, 18, 400)) { text(l, 240, yy, { size: 18, color: COL.muted }); yy += 23; }
      yy += 10;
    }
  } else {
    const size = 40;
    const lines = wrap(c.resolved, 1480, size, 600);
    const lh = 52, bh = lines.length * lh + 28;
    const bw = Math.max(...lines.map((l) => measure(l, size, 600))) + 64;
    const by = bottom - bh;
    rr(W / 2 - bw / 2, by, bw, bh, 14); g.fillStyle = 'rgba(5,10,20,0.86)'; g.fill();
    lines.forEach((l, i) => text(l, W / 2, by + 50 + i * lh, { size, weight: 600, align: 'center', color: COL.white }));
  }
  g.restore();
}

// math layer items for scene s at scene time u; fadeMul follows the canvas scene fade
function mathSpec(s, u, fadeMul) {
  return (s.math || []).map((it) => {
    const o = { ...it };
    delete o.at; delete o.until;
    o.u = appear(u, it.at ?? 0, it.until ?? null, 0.7, 0.5) * fadeMul;
    if (it.type === 'column') {
      o.scroll = Array.isArray(it.scroll) ? pw(it.scroll, u, 0) : (it.scroll ?? 0);
      o.highlight = Array.isArray(it.highlight) ? stepKey(it.highlight, u, null) : (it.highlight ?? null);
    } else {
      o.highlight = Array.isArray(it.highlight) ? stepKey(it.highlight, u, null) : (it.highlight ?? null);
    }
    return o;
  });
}

// ---------------------------------------------------------------- frame
let loaded = null, protNow = 'carts';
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
  // protection shown in this scene: the staged carts (default) or one of the proposals (scene state, so set per scene)
  const prot = s.protection || 'carts';
  if (prot !== protNow) { api.setProtection(prot === 'carts' ? null : PROT[prot]); protNow = prot; }
  const simT = pw(s.sim, u);
  const speed = slope(s.sim, u);
  const [va, vb, bl] = camAt(s, u);
  api.setViewBlend(va, vb, bl).setXray(pw(s.xray, u, 0)).setExplode(pw(s.explode, u, 0)).setOrbit(pw(s.orbit, u, 0)).setTime(simT);
  api.setInset(false);
  api.render();
  const st = api.getState();
  const anchors = api.getAnchors();

  g.clearRect(0, 0, W, H);
  const vg = g.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, H * 0.95);
  vg.addColorStop(0, 'rgba(5,9,18,0)'); vg.addColorStop(1, 'rgba(5,9,18,0.55)');
  g.fillStyle = vg; g.fillRect(0, 0, W, H);
  const dim = pw(s.dim, u, 0);
  if (dim > 0) { g.fillStyle = `rgba(7,12,22,${dim})`; g.fillRect(0, 0, W, H); }

  // events on the scenario clock -> scene time (the mapping is monotone)
  const tr = d.robot.trigger || {};
  const uTrig = invSim(s.sim, num(tr.trigger_s));
  const uDet = invSim(s.sim, num(d.robot.fall_detected_s));

  if (s.strips) drawStrips(d, s.scenario, simT, pw(s.strips, u, 0) * (s.triggerPanel && uTrig !== null ? 1 - ease(clamp((u - uTrig + 0.45) / 0.35, 0, 1)) : 1));
  if (s.carts) drawCartPanel(st, simT, pw(s.carts, u, 0), d);
  if (s.ribbon) drawRibbon(d, simT, s.ribbon.range || [s.sim[0][1], s.sim[s.sim.length - 1][1]], s.ribbon.markers || [], st);
  if (s.levelChip) drawLevelChip(st, 80, 170);
  // the caregiver card takes the prompt's place once the fall is detected
  if (s.prompt) drawPrompt(st, anchors, s.prompt, s.caregiver && uDet !== null ? 1 - appear(u, uDet - 0.3, null, 0.3) : 1);
  if (s.triggerPanel && uTrig !== null) drawTriggerPanel(d, st, simT, appear(u, uTrig - 0.1, s.triggerPanel.until ?? null, 0.35));
  if (s.caregiver && uDet !== null) drawCaregiver(d, simT, appear(u, uDet + (s.caregiver.delay || 0)), s.caregiver.pos);
  drawCallouts(s.callouts, anchors, u, s);
  if (s.propCard && s.protection) PROP_CARDS[s.protection](s.propCard, simT, appear(u, s.propCard.at ?? 0, s.propCard.until ?? null));
  for (const p of s.plots || []) {
    const a = appear(u, p.at ?? 0, p.until ?? null);
    if (a <= 0.01) continue;
    g.save(); g.globalAlpha = a; PLOTS[p.type](p, clamp((u - (p.at ?? 0)) / (p.grow ?? 2.5), 0, 1)); g.restore();
  }
  for (const t of s.tiles || []) drawTile(t, appear(u, t.at ?? 0, t.until ?? null));
  if (s.rules) drawRules(s.rules, appear(u, s.rules.at ?? 0, s.rules.until ?? null));
  drawCaption(T, s.captionBottom || (s.ribbon ? 842 : 1010));

  // joinPrev / joinNext: a hard cut between two scenes (no dip to dark, e.g. under one caption)
  const fin = s.joinPrev ? 0 : s.start === 0 ? clamp(1 - u / 0.6, 0, 1) : clamp(1 - u / 0.35, 0, 1);
  const fout = s.joinNext ? 0 : s.end >= cut.duration ? clamp(1 - (s.end - T) / 0.8, 0, 1) : clamp(1 - (s.end - T) / 0.35, 0, 1);
  const fade = Math.max(fin, fout);
  if (fade > 0) { g.fillStyle = `rgba(6,10,18,${fade})`; g.fillRect(0, 0, W, H); }
  drawTopBar(s, st, simT, speed);

  g.save(); g.globalAlpha = 0.03; g.globalCompositeOperation = 'overlay';
  g.fillStyle = grain; g.fillRect(0, 0, W, H);
  g.restore();

  layer.render(mathSpec(s, u, 1 - fade));
}

// every scene tiles [0, duration) exactly (a gap would silently show the last scene)
{
  const sc = cut.scenes;
  if (sc[0].start !== 0 || sc[sc.length - 1].end !== cut.duration) throw new Error('storyboard: scenes must cover 0..duration');
  for (let k = 1; k < sc.length; k++) if (sc[k].start !== sc[k - 1].end) throw new Error(`storyboard: gap or overlap before scene ${sc[k].id}`);
}

window.videoInfo = { fps: FPS, frames: Math.round(cut.duration * FPS), cut: CUT };
window.renderFrame = async (i) => {
  drawFrame(i); // synchronous; the screenshot that follows captures it (preserveDrawingBuffer)
};
await layer.ready();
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
