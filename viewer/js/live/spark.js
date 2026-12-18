// Small canvas sparklines for the live metrics sidebar. Pure drawing: every value comes from the
// scenario file through the caller; nothing here invents a number.
import { el, C } from '../util.js';

const fin = (v) => typeof v === 'number' && Number.isFinite(v);

export function sparkCanvas(height = 54, label = '') {
  return el('canvas.spark', { height, 'aria-hidden': 'true', 'data-label': label || null, style: { height: height + 'px' } });
}

/** Compact tick text for the y labels (from data ranges only). */
function tick(v) {
  if (!fin(v)) return '';
  const a = Math.abs(v);
  return a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2);
}

/**
 * Draw one sparkline.
 * o = { t, win: [a, b], yMin, yMax, unit, recStart, series: [{ t0, rate, arr, color, width, x, step }],
 *       hlines: [{ y, color }], bands: [{ x0, x1, color }] }
 * Series with `x` are tick series (value holds from x[i] until x[i + 1]); the others are uniform
 * samples (t0 + i / rate). The part after the cursor is drawn faint.
 */
export function drawSpark(c, o) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.max(40, c.clientWidth || 260), H = Math.max(20, c.clientHeight || 54);
  const pw = Math.round(W * dpr), ph = Math.round(H * dpr);
  if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
  const g = c.getContext('2d');
  if (!g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const [a, b] = o.win;
  let lo = o.yMin, hi = o.yMax;
  if (!fin(lo) || !fin(hi)) { lo = 0; hi = 1; }
  if (hi - lo < 1e-9) { hi = lo + 1; }
  const X = (t) => ((t - a) / (b - a)) * W;
  const Y = (v) => H - 4 - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * (H - 8);
  // grid frame
  g.strokeStyle = C.grid; g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, H - 0.5); g.lineTo(W, H - 0.5); g.stroke();
  // shaded "before the recording" zone
  if (fin(o.recStart) && a < o.recStart) {
    const x1 = Math.min(W, X(o.recStart));
    g.fillStyle = 'rgba(129,147,171,0.07)';
    g.fillRect(0, 0, x1, H);
    g.save(); g.beginPath(); g.rect(0, 0, x1, H); g.clip();
    g.strokeStyle = 'rgba(129,147,171,0.13)';
    for (let x = -H; x < x1; x += 7) { g.beginPath(); g.moveTo(x, H); g.lineTo(x + H, 0); g.stroke(); }
    g.restore();
    if (x1 > 120) {
      g.fillStyle = C.muted; g.font = '10px Consolas, monospace'; g.textAlign = 'center';
      g.fillText('seated, before the recording', x1 / 2, H / 2 + 3);
    }
  }
  for (const bd of o.bands || []) {
    if (!fin(bd.x0) || !fin(bd.x1) || bd.x1 < a || bd.x0 > b) continue;
    g.fillStyle = bd.color;
    g.fillRect(X(Math.max(a, bd.x0)), 0, X(Math.min(b, bd.x1)) - X(Math.max(a, bd.x0)), H);
  }
  if (lo < 0 && hi > 0) {
    g.strokeStyle = 'rgba(148,182,222,0.16)'; g.setLineDash([2, 3]);
    g.beginPath(); g.moveTo(0, Y(0)); g.lineTo(W, Y(0)); g.stroke(); g.setLineDash([]);
  }
  for (const h of o.hlines || []) {
    if (!fin(h.y)) continue;
    g.strokeStyle = h.color; g.globalAlpha = 0.6; g.setLineDash([3, 3]);
    g.beginPath(); g.moveTo(0, Math.round(Y(h.y)) + 0.5); g.lineTo(W, Math.round(Y(h.y)) + 0.5); g.stroke();
    g.setLineDash([]); g.globalAlpha = 1;
  }
  const t = o.t;
  for (const s of o.series) {
    g.strokeStyle = s.color; g.lineWidth = s.width || 1.3; g.lineJoin = 'round';
    g.globalAlpha = 1; path(g, s, a, Math.min(t, b), X, Y, W);
    if (t < b) { g.globalAlpha = 0.25; path(g, s, Math.max(t, a), b, X, Y, W); }
    g.globalAlpha = 1;
  }
  // cursor
  if (t >= a && t <= b) {
    const x = Math.round(X(t)) + 0.5;
    g.strokeStyle = 'rgba(227,234,243,0.75)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke();
  }
  // y range labels (read from the data range)
  g.font = '9.5px Consolas, monospace'; g.fillStyle = C.faint; g.textAlign = 'left';
  g.fillText(tick(hi) + (o.unit ? ' ' + o.unit : ''), 3, 10);
  g.fillText(tick(lo), 3, H - 6);
}

function path(g, s, ta, tb, X, Y, W) {
  if (!(tb > ta)) return;
  g.beginPath();
  let pen = false;
  if (s.x) {
    const x = s.x, y = s.arr;
    for (let i = 0; i < x.length; i++) {
      const x0 = x[i], x1 = i + 1 < x.length ? x[i + 1] : tb;
      if (x1 <= ta || x0 >= tb) continue;
      const v = y[i];
      if (!fin(v)) { pen = false; continue; }
      const xa = X(Math.max(ta, x0)), xb = X(Math.min(tb, x1)), yy = Y(v);
      if (pen) g.lineTo(xa, yy); else g.moveTo(xa, yy);
      g.lineTo(xb, yy);
      pen = true;
    }
  } else {
    const n = s.arr.length;
    const i0 = Math.max(0, Math.ceil((ta - s.t0) * s.rate));
    const i1 = Math.min(n - 1, Math.floor((tb - s.t0) * s.rate));
    if (i1 < i0) return;
    const step = Math.max(1, Math.floor((i1 - i0) / (W * 1.5)));
    for (let i = i0; i <= i1; i += step) {
      const v = s.arr[i];
      if (!fin(v)) { pen = false; continue; }
      const xx = X(s.t0 + i / s.rate), yy = Y(v);
      if (pen) g.lineTo(xx, yy); else g.moveTo(xx, yy);
      pen = true;
    }
  }
  g.stroke();
}
