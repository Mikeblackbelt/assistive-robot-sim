// Timeline scrubber for the live simulation: a range input over a track that shows the time before
// the recording, cart movement and the risk levels, with event markers read from the scenario file.
import { el } from '../util.js';

const INSET = 7; // half the range thumb width (px): markers line up with the thumb centre

export function timeline({ onSeek, onStep }) {
  let min = -1, max = 1;
  const range = el('input.ltl-range', { type: 'range', min, max, step: 0.01, value: 0, 'aria-label': 'Scenario time in seconds' });
  const track = el('div.ltl-track');
  const marks = el('div.ltl-marks');
  const axis = el('div.ltl-axis', { 'aria-hidden': 'true' });
  const node = el('div.ltl', marks, el('div.ltl-rail', track, range), axis);
  const frac = (t) => (Math.min(max, Math.max(min, t)) - min) / (max - min || 1);
  const leftCss = (t) => `calc(${INSET}px + (100% - ${2 * INSET}px) * ${frac(t).toFixed(5)})`;
  let markers = [];

  range.addEventListener('input', () => onSeek(+range.value, 'range'));
  range.addEventListener('keydown', (e) => {
    // arrows step by 0.1 s (shift: 1 s); handled here so the native step does not apply twice
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault(); e.stopPropagation();
      onStep((e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 1) * (e.shiftKey ? 1 : 0.1));
    }
  });

  function setRange(a, b) {
    min = a; max = b;
    range.min = a; range.max = b;
    axis.replaceChildren();
    const span = b - a;
    const step = [1, 2, 3, 6, 12].find((s) => span / s <= 9) || 12;
    for (let x = Math.ceil(a / step) * step; x <= b + 1e-9; x += step) {
      axis.append(el('span', { style: { left: leftCss(x) }, text: (x === 0 ? '0 s' : (x > 0 ? x : '−' + Math.abs(x)) + '') }));
    }
  }

  /** bands: [{ t0, t1, cls, title }] drawn on the track. */
  function setBands(bands) {
    track.replaceChildren();
    for (const b of bands) {
      if (!(b.t1 > b.t0)) continue;
      const i = el('i.' + b.cls, { title: b.title || null });
      i.style.left = `calc(${(frac(b.t0) * 100).toFixed(4)}%)`;
      i.style.width = `${((frac(b.t1) - frac(b.t0)) * 100).toFixed(4)}%`;
      track.append(i);
    }
  }

  /** list: [{ key, t, label, color, minor }]; a minor marker is a short tick at the track (no label row), its label in the title */
  function setMarkers(list) {
    marks.replaceChildren();
    markers = list.map((m) => {
      if (m.minor) {
        const wrap = el('div.ltl-mk.minor', { 'data-marker': m.key, 'data-t': String(m.t), title: `${m.label}: ${m.t.toFixed(2)} s`, style: { left: leftCss(m.t), '--c': m.color } }, el('i.ltl-line'));
        marks.append(wrap);
        return { ...m, wrap, lab: null };
      }
      const lab = el('button.ltl-lab', { type: 'button', text: m.label, title: `${m.label}: ${m.t.toFixed(2)} s (click to jump)`,
        'aria-label': `Jump to ${m.label} at ${m.t.toFixed(2)} seconds` });
      lab.addEventListener('click', () => onSeek(m.t, 'marker'));
      const wrap = el('div.ltl-mk', { 'data-marker': m.key, 'data-t': String(m.t), style: { left: leftCss(m.t), '--c': m.color } }, el('i.ltl-line'), lab);
      marks.append(wrap);
      return { ...m, wrap, lab };
    });
    layout();
  }

  // greedy rows so labels never overlap; the line runs from the label down to the track. A label runs
  // right of its marker (left when it would overflow); a marker with preferLeft tries the left side first.
  function layout() {
    const W = marks.clientWidth;
    if (!W) return;
    const used = [];
    const ROW = 17, TOL = 3;
    const fits = (r, a, b) => used[r].every(([p, q]) => b <= p + TOL || a >= q - TOL);
    for (const m of [...markers].sort((p, q) => p.t - q.t)) {
      if (m.minor) continue;
      const x = INSET + (W - 2 * INSET) * frac(m.t);
      const w = m.lab.offsetWidth + 6;
      const right = [x, x + w], left = [x - w, x];
      const cands = m.preferLeft && x - w >= 0 ? [left, right] : [x + w > W ? left : right];
      let r = 0, c = null;
      for (; !c; r++) {
        if (r === used.length) used.push([]);
        c = cands.find(([a, b]) => fits(r, a, b)) || null;
        if (c) break;
      }
      used[r].push(c);
      m.wrap.style.top = r * ROW + 'px';
      m.wrap.classList.toggle('flip', c === left);
    }
    const rows = Math.max(1, used.length);
    for (const m of markers) if (m.minor) m.wrap.style.top = rows * ROW - 2 + 'px';
    marks.style.height = rows * ROW + 8 + 'px';
  }
  new ResizeObserver(() => layout()).observe(marks);

  return {
    node, range, setRange, setBands, setMarkers, layout,
    set(t) { const v = String(Math.round(t * 100) / 100); if (range.value !== v) range.value = v; range.setAttribute('aria-valuetext', `${t.toFixed(1)} seconds`); },
  };
}
