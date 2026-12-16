// 2D skeleton playback (front and side views) from the simulated depth-camera keypoints.
// Axes of the data: x forward, y to the person's left, z up (metres).
import { el, badge, C, isNum } from './util.js';

export function bounds(kp) {
  const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: 0, z1: -Infinity };
  for (const fr of kp) for (const p of fr) {
    if (!p || !isNum(p[0])) continue;
    b.x0 = Math.min(b.x0, p[0]); b.x1 = Math.max(b.x1, p[0]);
    b.y0 = Math.min(b.y0, p[1]); b.y1 = Math.max(b.y1, p[1]);
    b.z1 = Math.max(b.z1, p[2]);
  }
  return b;
}

/** Draw one frame. view: 'front' (screen x = +y) or 'side' (screen x = +x). */
export function drawFrame(g, w, h, frame, conf, bones, view, b, opts = {}) {
  const pad = 18;
  const hx = view === 'side' ? [b.x0 - 0.15, b.x1 + 0.15] : [Math.min(b.y0, -b.y1) - 0.35, Math.max(b.y1, -b.y0) + 0.35];
  const vz = [0, b.z1 + 0.12];
  const s = Math.min((w - 2 * pad) / (hx[1] - hx[0]), (h - 2 * pad) / (vz[1] - vz[0]));
  const ox = w / 2 - ((hx[0] + hx[1]) / 2) * s;
  const oy = h - pad;
  const P = (p) => [ox + (view === 'side' ? p[0] : p[1]) * s, oy - p[2] * s];
  // floor
  g.strokeStyle = C.axis; g.lineWidth = 1;
  g.beginPath(); g.moveTo(pad / 2, oy + 0.5); g.lineTo(w - pad / 2, oy + 0.5); g.stroke();
  g.strokeStyle = C.grid;
  for (let k = 1; k < 8; k++) { const y = oy - k * 0.25 * s; if (y < pad) break; g.beginPath(); g.moveTo(pad / 2, y); g.lineTo(w - pad / 2, y); g.stroke(); }
  // vertical reference through the mid-hip (helps see lean)
  const hip = frame[8];
  if (hip && isNum(hip[0])) {
    const [hxp] = P(hip);
    g.setLineDash([3, 4]); g.strokeStyle = 'rgba(148,182,222,0.25)';
    g.beginPath(); g.moveTo(hxp, oy); g.lineTo(hxp, pad); g.stroke(); g.setLineDash([]);
  }
  const ok = (i) => frame[i] && isNum(frame[i][0]) && (!conf || conf[i] > 0);
  g.lineCap = 'round';
  for (const [a, c] of bones) {
    if (!ok(a) || !ok(c)) continue;
    const [x1, y1] = P(frame[a]), [x2, y2] = P(frame[c]);
    const left = isLeft(a) || isLeft(c);
    g.strokeStyle = opts.color || (left ? C.cyan : C.blue);
    g.globalAlpha = view === 'side' && left ? 0.55 : 1;
    g.lineWidth = 2.4;
    g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
  }
  g.globalAlpha = 1;
  for (let i = 0; i < frame.length; i++) {
    if (!ok(i)) continue;
    const [x, y] = P(frame[i]);
    g.fillStyle = i === 8 ? C.text : C.slate;
    g.beginPath(); g.arc(x, y, i === 0 ? 4 : 2.2, 0, Math.PI * 2); g.fill();
  }
  g.font = '11px Consolas, monospace'; g.fillStyle = C.muted; g.textAlign = 'left'; g.textBaseline = 'top';
  g.fillText(view === 'side' ? 'side view (x forward →)' : 'front view (person’s left →)', 8, 8);
  return { s, ox, oy, P };
}
const LEFT = new Set([5, 6, 7, 12, 13, 14, 16, 18, 19, 20, 21]);
const isLeft = (i) => LEFT.has(i);

/** Front + side skeleton player inside a labelled frame. Returns {setTime(t), node}. */
export function skeletonPlayer(host, cam, { label = 'SIMULATED', height = 260, title } = {}) {
  const fig = el('figure.plot', { 'data-plot': '1' });
  const head = el('div.plot-head', el('div.plot-title', { text: title || 'Depth-camera keypoints' }));
  const status = el('div.plot-legend');
  head.append(status);
  const body = el('div.plot-body', { style: { height: height + 'px' } });
  const cv = el('canvas');
  body.append(cv, el('div.plot-badge', badge(label)));
  fig.append(head, body);
  host.append(fig);
  const b = bounds(cam.kp);
  let t = 0, w = 0, h = 0, dpr = 1;
  const draw = () => {
    if (!w) return;
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const i = Math.max(0, Math.min(cam.n - 1, Math.round((t - cam.t0) * cam.rate_hz)));
    const half = w / 2;
    g.save(); g.beginPath(); g.rect(0, 0, half, h); g.clip();
    drawFrame(g, half, h, cam.kp[i], cam.conf[i], cam.bones, 'front', b);
    g.restore();
    g.strokeStyle = 'rgba(148,182,222,0.16)'; g.beginPath(); g.moveTo(half + .5, 10); g.lineTo(half + .5, h - 10); g.stroke();
    g.save(); g.translate(half, 0); g.beginPath(); g.rect(0, 0, half, h); g.clip();
    drawFrame(g, half, h, cam.kp[i], cam.conf[i], cam.bones, 'side', b);
    g.restore();
    const hips = cam.conf[i][8] > 0;
    status.replaceChildren(el('span', { text: `frame ${i + 1} / ${cam.n}` }),
      el('span', { text: hips ? 'hips visible' : 'Camera: hips not visible', style: { color: hips ? C.muted : C.amber } }));
  };
  new ResizeObserver(() => {
    const r = body.getBoundingClientRect();
    dpr = devicePixelRatio || 1; w = Math.round(r.width); h = Math.round(r.height);
    cv.width = w * dpr; cv.height = h * dpr; draw();
  }).observe(body);
  return { node: fig, setTime(x) { t = x; draw(); } };
}
