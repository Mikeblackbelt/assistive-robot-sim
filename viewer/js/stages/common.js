// Helpers shared by several stages.
import { el, load, badge, isNum } from '../util.js';

export const sim = (name) => load(`sim_${name}.json`);
export const real = (file) => load(`real/${file}`);
export const PENDING = 'Pending: cluster run not yet available';

/** Panel with heading and optional badge. */
export function panel(title, label, ...kids) {
  const p = el('div.panel', { 'data-labeled': label ? '1' : null });
  const h = el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', marginBottom: '8px' } },
    el('h3', { text: title, style: { margin: 0 } }));
  if (label) h.append(badge(label));
  p.append(h, ...kids);
  return p;
}

/** Numeric checks from sim_checks.json whose name matches. */
export async function checks(match) {
  const d = await load('sim_checks.json');
  const box = el('div.checks', { 'data-labeled': '1' });
  box.append(el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
    el('span.note', 'Numeric checks (sim_checks.json, written by scripts/export_sim.py)'), badge(d ? d.label : 'TBD')));
  if (!d) { box.append(el('div.note', 'sim_checks.json not available')); return box; }
  for (const c of d.checks.filter((c) => match(c.check))) {
    box.append(el('div.check',
      el('span.chip.' + (c.passed ? 'ok' : 'fail'), { text: c.passed ? 'PASS' : 'FAIL' }),
      el('span', { text: c.check }),
      el('span.val', { text: `${c.value == null ? 'none' : c.value}  (expected ${c.expected})` })));
  }
  return box;
}

/** Parse the first number from a text field (used for rule thresholds stored as text). */
export function numIn(text) {
  const m = /(-?\d+(?:\.\d+)?)/.exec(String(text || ''));
  return m ? +m[1] : null;
}

export function stat(k, v, d, label) {
  const s = el('div.stat', el('div.k', { text: k }), el('div.v', { text: v }), d ? el('div.d', { text: d }) : null);
  if (label) { s.dataset.labeled = '1'; s.append(el('div', { style: { position: 'absolute', top: '8px', right: '8px' } }, badge(label))); }
  return s;
}

export const levelAt = (risk, t) => {
  let i = -1;
  for (let k = 0; k < risk.t.length; k++) if (risk.t[k] <= t + 1e-9) i = k;
  return i;
};

export const finite = (a) => a.filter(isNum);

/** Play/pause + scrubber driving a time value with requestAnimationFrame. */
export function timeControl({ min, max, value = min, speed = 1, onTime, label = 't' }) {
  let t = value, playing = false, last = 0, raf = 0;
  const btn = el('button.btn', { type: 'button', 'aria-label': 'Play', text: 'Play' });
  const range = el('input', { type: 'range', min, max, step: 0.01, value, 'aria-label': 'time' });
  const out = el('output', { text: `${label} = ${t.toFixed(2)} s` });
  const node = el('div.scrub', btn, range, out);
  const set = (x, fromUser) => {
    t = Math.max(min, Math.min(max, x));
    range.value = t;
    out.textContent = `${label} = ${t.toFixed(2)} s`;
    onTime(t, fromUser);
  };
  const frame = (now) => {
    if (!playing) return;
    const dt = last ? (now - last) / 1000 : 0;
    last = now;
    let nt = t + dt * speed;
    if (nt >= max) nt = min;
    set(nt);
    raf = requestAnimationFrame(frame);
  };
  const play = (on) => {
    playing = on; btn.textContent = on ? 'Pause' : 'Play'; btn.setAttribute('aria-label', on ? 'Pause' : 'Play');
    last = 0; cancelAnimationFrame(raf); if (on) raf = requestAnimationFrame(frame);
  };
  btn.addEventListener('click', () => play(!playing));
  range.addEventListener('input', () => { play(false); set(+range.value, true); });
  // pause automatically when scrolled out of view (saves CPU)
  const io = new IntersectionObserver((es) => { if (!es[0].isIntersecting && playing) play(false); });
  io.observe(node);
  queueMicrotask(() => set(t));
  return { node, set, play, get t() { return t; } };
}

/** Camera trunk lean is undefined while the hips are hidden: blank it (conf of MidHip = 0). */
export function maskByHips(series, cam) {
  return series.map((v, i) => (cam && cam.conf[i] && cam.conf[i][8] > 0 ? v : null));
}
