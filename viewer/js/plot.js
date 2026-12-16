// Small canvas plotting module (devicePixelRatio aware).
// Every plot carries a data-label badge (SIMULATED / RECORDED / SOURCED / TBD) pinned inside
// its frame: the label is a required constructor option.
//
//   const p = new Plot(host, { label: 'SIMULATED', title, xLabel, yLabel, height });
//   p.line({ t0, dt, y, color, name }) | p.line({ x, y, ... })
//   p.band({ x0, x1, color, label }) p.vline({ x, label }) p.hline({ y, label })
//   p.scatter({ x, y, shape }) p.strip({ x, w, values, color })
//   p.draw()          static layers (cached offscreen)
//   p.setCursor(x)    cheap overlay redraw (playheads, sliding windows)
//   new BarPlot(host, { label, ... }).set({ categories, series, horizontal, errors })

import { el, badge, C, isNum } from './util.js';

const FONT = '11px "Cascadia Mono", Consolas, ui-monospace, monospace';
const LABELS = new Set(['SIMULATED', 'RECORDED', 'SOURCED', 'TBD', 'DEMO', 'DESIGN']);

function niceStep(range, target) {
  const raw = range / Math.max(1, target);
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p;
}
function ticks(min, max, target) {
  if (!(max > min)) return [min];
  const s = niceStep(max - min, target);
  const out = [];
  for (let v = Math.ceil(min / s - 1e-9) * s; v <= max + s * 1e-6; v += s) out.push(+v.toFixed(12));
  return out;
}
function tickFmt(v, step) {
  if (v === 0) return '0';
  if (step < 1e-3) return v.toExponential(1);
  const d = step >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(step) + 1e-9));
  return v.toFixed(d);
}

class Frame {
  constructor(host, o) {
    if (!o || !LABELS.has(String(o.label).toUpperCase())) throw new Error('Plot needs a data label');
    this.o = Object.assign({ height: 220 }, o);
    this.o.pad = Object.assign({ l: 52, r: 14, t: 30, b: 32 }, o.pad || {});
    this.fig = el('figure.plot', { 'data-plot': '1' });
    this.head = el('div.plot-head');
    this.titleEl = el('div.plot-title');
    this.setTitle(o.title, o.sub);
    this.legendEl = el('div.plot-legend');
    this.head.append(this.titleEl, this.legendEl);
    this.body = el('div.plot-body', { style: { height: this.o.height + 'px' } });
    this.canvas = el('canvas', { role: 'img', 'aria-label': o.title || 'plot' });
    this.badgeHost = el('div.plot-badge');
    this.badgeHost.append(badge(o.label));
    this.tip = el('div.plot-tip');
    this.pendingEl = null;
    this.body.append(this.canvas, this.badgeHost, this.tip);
    this.fig.append(this.head, this.body);
    if (o.foot) this.fig.append(el('div.plot-foot', o.foot));
    if (o.title == null && o.legend === false) this.head.style.display = 'none';
    host.append(this.fig);
    this.w = 0; this.h = 0;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.body);
  }
  setTitle(t, sub) {
    this.titleEl.textContent = t || '';
    if (sub) this.titleEl.append(el('small', { text: sub }));
  }
  setLabel(label) {
    this.o.label = label;
    this.badgeHost.replaceChildren(badge(label));
  }
  setPending(msg) {
    if (this.pendingEl) { this.pendingEl.remove(); this.pendingEl = null; }
    if (msg) {
      this.pendingEl = el('div.plot-pending', el('span', { text: msg }));
      this.body.append(this.pendingEl);
      this.setLabel('TBD');
    }
  }
  resize() {
    const r = this.body.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(10, Math.round(r.width)), h = Math.max(10, Math.round(r.height));
    if (w === this.w && h === this.h && this.dpr === dpr) return;
    this.w = w; this.h = h; this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    this.draw();
  }
  ctx() {
    const g = this.canvas.getContext('2d');
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    return g;
  }
}

export class Plot extends Frame {
  constructor(host, o) {
    super(host, o);
    this.layers = [];
    this.cursor = null;
    this.dyn = [];
    this.static = document.createElement('canvas');
    if (o.hover !== false) this.bindHover();
  }
  clear() { this.layers = []; this.legendEl.replaceChildren(); return this; }
  add(kind, o) {
    this.layers.push(Object.assign({ kind }, o));
    if (o.name && o.legend !== false) {
      const i = el('i', { style: { background: o.color || C.cyan }, class: o.dash ? 'dash' : null });
      if (o.dash) i.style.color = o.color || C.cyan;
      this.legendEl.append(el('span', i, o.name));
    }
    return this;
  }
  line(o) { return this.add('line', o); }
  band(o) { return this.add('band', o); }
  vline(o) { return this.add('vline', o); }
  hline(o) { return this.add('hline', o); }
  scatter(o) { return this.add('scatter', o); }
  strip(o) { return this.add('strip', o); }
  text(o) { return this.add('text', o); }
  legendItem(name, color, dash) {
    const i = el('i', { style: { background: color }, class: dash ? 'dash' : null });
    if (dash) i.style.color = color;
    this.legendEl.append(el('span', i, name));
  }

  xs(L) {
    if (L.x) return L.x;
    const n = L.y.length, out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = L.t0 + i * L.dt;
    return out;
  }
  range() {
    const o = this.o;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const L of this.layers) {
      if (L.kind === 'line' || L.kind === 'scatter') {
        const n = L.y.length;
        const lx0 = L.x ? L.x[0] : L.t0, lx1 = L.x ? L.x[n - 1] : L.t0 + (n - 1) * L.dt;
        if (L.x) for (const v of L.x) { if (isNum(v)) { if (v < x0) x0 = v; if (v > x1) x1 = v; } }
        else { x0 = Math.min(x0, lx0); x1 = Math.max(x1, lx1); }
        for (let i = 0; i < n; i++) {
          const v = L.y[i];
          if (!isNum(v) || (o.yLog && v <= 0)) continue;
          if (L.y2) { if (v < z0) z0 = v; if (v > z1) z1 = v; } else { if (v < y0) y0 = v; if (v > y1) y1 = v; }
        }
      } else if (L.kind === 'hline' && !L.noRange) {
        if (L.y2) { z0 = Math.min(z0, L.y); z1 = Math.max(z1, L.y); } else { y0 = Math.min(y0, L.y); y1 = Math.max(y1, L.y); }
      } else if (L.kind === 'band' && !L.noRange) { x0 = Math.min(x0, L.x0); x1 = Math.max(x1, L.x1); }
    }
    if (isNum(o.xMin)) x0 = o.xMin; if (isNum(o.xMax)) x1 = o.xMax;
    if (isNum(o.yMin)) y0 = o.yMin; if (isNum(o.yMax)) y1 = o.yMax;
    if (o.y2) { if (isNum(o.y2.min)) z0 = o.y2.min; if (isNum(o.y2.max)) z1 = o.y2.max; }
    if (!isFinite(x0)) { x0 = 0; x1 = 1; }
    if (!isFinite(y0)) { y0 = o.yLog ? 0.1 : 0; y1 = o.yLog ? 10 : 1; }
    if (x1 === x0) x1 = x0 + 1;
    if (y1 === y0) { y1 = y0 + 1; y0 = y0 - 1; }
    if (!o.yLog && !isNum(o.yMin) && !isNum(o.yMax)) { const pd = (y1 - y0) * 0.06; y0 -= pd; y1 += pd; }
    if (!isFinite(z0)) { z0 = 0; z1 = 1; }
    return { x0, x1, y0, y1, z0, z1 };
  }

  draw() {
    if (!this.w) return;
    const { w, h, dpr } = this;
    const S = this.static;
    S.width = this.canvas.width; S.height = this.canvas.height;
    const g = S.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const o = this.o, pad = Object.assign({}, o.pad);
    if (o.y2) pad.r = Math.max(pad.r, 50);
    const R = this.range();
    this.R = R;
    const px0 = pad.l, px1 = w - pad.r, py0 = pad.t, py1 = h - pad.b;
    this.box = { px0, px1, py0, py1 };
    const ly0 = o.yLog ? Math.log10(R.y0) : R.y0, ly1 = o.yLog ? Math.log10(R.y1) : R.y1;
    const X = (x) => px0 + ((x - R.x0) / (R.x1 - R.x0)) * (px1 - px0);
    const Y = (y) => py1 - (((o.yLog ? Math.log10(y) : y) - ly0) / (ly1 - ly0)) * (py1 - py0);
    const Y2 = (y) => py1 - ((y - R.z0) / (R.z1 - R.z0)) * (py1 - py0);
    this.X = X; this.Y = Y; this.Y2 = Y2;
    this.invX = (px) => R.x0 + ((px - px0) / (px1 - px0)) * (R.x1 - R.x0);

    // grid + axes
    g.font = FONT; g.lineWidth = 1;
    const xt = ticks(R.x0, R.x1, Math.max(3, Math.floor((px1 - px0) / 90)));
    const xs = xt.length > 1 ? xt[1] - xt[0] : 1;
    g.strokeStyle = C.grid; g.fillStyle = C.muted; g.textAlign = 'center'; g.textBaseline = 'top';
    for (const v of xt) {
      const x = Math.round(X(v)) + 0.5;
      if (x < px0 - 0.5 || x > px1 + 0.5) continue;
      g.beginPath(); g.moveTo(x, py0); g.lineTo(x, py1); g.stroke();
      g.fillText(o.xFmt ? o.xFmt(v) : tickFmt(v, xs), x, py1 + 6);
    }
    let yt;
    if (o.yLog) {
      yt = [];
      for (let e = Math.floor(ly0); e <= Math.ceil(ly1); e++) yt.push(Math.pow(10, e));
    } else yt = o.yTicks || ticks(R.y0, R.y1, Math.max(2, Math.floor((py1 - py0) / 46)));
    const ys = yt.length > 1 ? Math.abs(yt[1] - yt[0]) : 1;
    g.textAlign = 'right'; g.textBaseline = 'middle';
    for (const v of yt) {
      const y = Math.round(Y(v)) + 0.5;
      if (y < py0 - 0.5 || y > py1 + 0.5) continue;
      g.strokeStyle = C.grid; g.beginPath(); g.moveTo(px0, y); g.lineTo(px1, y); g.stroke();
      g.fillText(o.yFmt ? o.yFmt(v) : (o.yLog ? (v >= 1000 || v < 0.01 ? '1e' + Math.round(Math.log10(v)) : String(+v.toPrecision(3))) : tickFmt(v, ys)), px0 - 6, y);
    }
    if (o.y2) {
      const zt = ticks(R.z0, R.z1, Math.max(2, Math.floor((py1 - py0) / 46)));
      const zs = zt.length > 1 ? zt[1] - zt[0] : 1;
      g.textAlign = 'left';
      g.fillStyle = o.y2.color || C.muted;
      for (const v of zt) { const y = Y2(v); if (y >= py0 - 1 && y <= py1 + 1) g.fillText(tickFmt(v, zs), px1 + 6, y); }
    }
    g.strokeStyle = C.axis;
    g.beginPath(); g.moveTo(px0 + 0.5, py0); g.lineTo(px0 + 0.5, py1 + 0.5); g.lineTo(px1, py1 + 0.5); g.stroke();
    g.fillStyle = C.muted; g.textAlign = 'right'; g.textBaseline = 'alphabetic';
    if (o.xLabel) g.fillText(o.xLabel, px1, h - 3);
    if (o.yLabel) {
      g.save(); g.translate(11, py0); g.rotate(-Math.PI / 2); g.textAlign = 'right'; g.textBaseline = 'middle';
      g.fillText(o.yLabel, 0, 0); g.restore();
    }
    if (o.y2 && o.y2.label) {
      g.save(); g.translate(w - 8, py0); g.rotate(-Math.PI / 2); g.textAlign = 'right'; g.textBaseline = 'middle';
      g.fillStyle = o.y2.color || C.muted; g.fillText(o.y2.label, 0, 0); g.restore();
    }

    g.save();
    g.beginPath(); g.rect(px0, py0 - 1, px1 - px0, py1 - py0 + 2); g.clip();
    const labelRows = [];
    for (const L of this.layers) {
      if (L.kind === 'band') this.drawBand(g, L, X, py0, py1);
      if (L.kind === 'strip') this.drawStrip(g, L, X, py0, py1);
    }
    for (const L of this.layers) if (L.kind === 'hline') this.drawHline(g, L, L.y2 ? Y2 : Y, px0, px1);
    for (const L of this.layers) if (L.kind === 'line') this.drawLine(g, L, X, L.y2 ? Y2 : Y);
    for (const L of this.layers) if (L.kind === 'scatter') this.drawScatter(g, L, X, L.y2 ? Y2 : Y);
    g.restore();
    for (const L of this.layers) if (L.kind === 'vline') this.drawVline(g, L, X, py0, py1, labelRows);
    for (const L of this.layers) if (L.kind === 'band' && L.label) this.bandLabel(g, L, X, py0, labelRows);
    for (const L of this.layers) if (L.kind === 'text') {
      g.fillStyle = L.color || C.text2; g.font = FONT; g.textAlign = L.align || 'left'; g.textBaseline = 'middle';
      g.fillText(L.text, X(L.x), (L.y2 ? Y2 : Y)(L.y));
    }
    this.render();
  }

  drawBand(g, L, X, py0, py1) {
    const a = X(L.x0), b = X(L.x1);
    g.fillStyle = L.color || 'rgba(79,214,236,0.08)';
    g.fillRect(a, py0, b - a, py1 - py0);
    if (L.edge) {
      g.strokeStyle = L.edge; g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(a + .5, py0); g.lineTo(a + .5, py1); g.moveTo(b - .5, py0); g.lineTo(b - .5, py1); g.stroke();
      g.setLineDash([]);
    }
  }
  bandLabel(g, L, X, py0, rows) {
    const a = Math.max(X(L.x0), this.box.px0), b = Math.min(X(L.x1), this.box.px1);
    if (b < this.box.px0 || a > this.box.px1) return;
    g.font = FONT; g.fillStyle = L.labelColor || C.text2; g.textAlign = 'left'; g.textBaseline = 'top';
    this.placeLabel(g, L.label, a + 4, py0 + 3, rows, L.labelColor || C.text2);
  }
  placeLabel(g, text, x, y, rows, color) {
    const w = g.measureText(text).width + 8, hgt = 15;
    if (x + w > this.box.px1) x = Math.max(this.box.px0 + 2, this.box.px1 - w);
    let row = 0;
    while (rows.some((r) => r.row === row && !(x + w < r.x || x > r.x + r.w))) row++;
    rows.push({ x, w, row });
    const yy = y + row * hgt;
    g.fillStyle = 'rgba(8,14,24,0.82)';
    g.fillRect(x - 3, yy - 1, w - 2, hgt - 1);
    g.fillStyle = color; g.textAlign = 'left'; g.textBaseline = 'top';
    g.fillText(text, x + 1, yy + 1);
  }
  drawStrip(g, L, X, py0, py1) {
    const hgt = L.height || 8, y = L.top ? py0 : py1 - hgt;
    for (let i = 0; i < L.x.length; i++) {
      const c = typeof L.color === 'function' ? L.color(L.values[i], i) : L.color;
      if (!c) continue;
      const a = X(L.x[i] - (L.align === 'end' ? L.w : 0)), b = X(L.x[i] + (L.align === 'end' ? 0 : L.w));
      g.fillStyle = c; g.fillRect(a, y, Math.max(1, b - a - 1), hgt);
    }
  }
  drawHline(g, L, Y, px0, px1) {
    const y = Math.round(Y(L.y)) + 0.5;
    g.strokeStyle = L.color || C.amber; g.lineWidth = L.width || 1;
    g.setLineDash(L.dash === false ? [] : (L.dash || [5, 4]));
    g.beginPath(); g.moveTo(px0, y); g.lineTo(px1, y); g.stroke(); g.setLineDash([]);
    if (L.label) {
      g.font = FONT; g.textAlign = 'right'; g.textBaseline = 'bottom';
      const tw = g.measureText(L.label).width;
      g.fillStyle = 'rgba(8,14,24,0.8)'; g.fillRect(px1 - tw - 8, y - 15, tw + 6, 13);
      g.fillStyle = L.color || C.amber; g.fillText(L.label, px1 - 4, y - 2);
    }
  }
  drawVline(g, L, X, py0, py1, rows) {
    const x = Math.round(X(L.x)) + 0.5;
    if (x < this.box.px0 - 1 || x > this.box.px1 + 1) return;
    g.strokeStyle = L.color || C.text2; g.lineWidth = L.width || 1.2;
    g.setLineDash(L.dash || []);
    g.beginPath(); g.moveTo(x, py0); g.lineTo(x, py1); g.stroke(); g.setLineDash([]);
    if (L.label) { g.font = FONT; this.placeLabel(g, L.label, x + 4, py0 + 3 + (L.labelOffset || 0), rows, L.color || C.text2); }
  }
  drawLine(g, L, X, Y) {
    const ys = L.y, n = ys.length;
    const xs = L.x;
    const gx = (i) => (xs ? xs[i] : L.t0 + i * L.dt);
    g.strokeStyle = L.color || C.cyan; g.lineWidth = L.width || 1.3; g.lineJoin = 'round';
    g.globalAlpha = L.alpha ?? 1;
    g.setLineDash(L.dash || []);
    const pxSpan = this.box.px1 - this.box.px0;
    const R = this.R;
    // decimate long series to min/max per pixel column
    let i0 = 0, i1 = n - 1;
    if (!xs) { i0 = Math.max(0, Math.floor((R.x0 - L.t0) / L.dt) - 1); i1 = Math.min(n - 1, Math.ceil((R.x1 - L.t0) / L.dt) + 1); }
    const visible = i1 - i0 + 1;
    g.beginPath();
    if (visible > pxSpan * 2.5 && !L.step) {
      let col = null, mn = 0, mx = 0, first = true, broke = true;
      const flush = () => {
        if (col == null) return;
        if (broke) { g.moveTo(col, Y(mn)); broke = false; } else g.lineTo(col, Y(mn));
        g.lineTo(col, Y(mx));
      };
      for (let i = i0; i <= i1; i++) {
        const v = ys[i];
        if (!isNum(v)) { flush(); col = null; broke = true; continue; }
        const c = Math.round(X(gx(i)));
        if (c !== col) { flush(); col = c; mn = mx = v; } else { if (v < mn) mn = v; if (v > mx) mx = v; }
        first = false;
      }
      flush();
    } else {
      let pen = false, prevY = null;
      for (let i = i0; i <= i1; i++) {
        const v = ys[i];
        if (!isNum(v) || (this.o.yLog && v <= 0)) { pen = false; continue; }
        const x = X(gx(i)), y = Y(v);
        if (!pen) { g.moveTo(x, y); pen = true; }
        else if (L.step) { g.lineTo(x, prevY); g.lineTo(x, y); }
        else g.lineTo(x, y);
        prevY = y;
      }
    }
    g.stroke();
    if (L.fill) {
      // area under the curve (to y=fillTo)
      g.lineTo(X(gx(i1)), Y(L.fillTo ?? 0)); g.lineTo(X(gx(i0)), Y(L.fillTo ?? 0)); g.closePath();
      g.fillStyle = L.fill; g.fill();
    }
    g.setLineDash([]); g.globalAlpha = 1;
  }
  drawScatter(g, L, X, Y) {
    const r = L.r || 3.5;
    g.fillStyle = L.color || C.cyan; g.strokeStyle = L.stroke || L.color || C.cyan; g.lineWidth = 1.2;
    for (let i = 0; i < L.y.length; i++) {
      const xv = L.x ? L.x[i] : L.t0 + i * L.dt, yv = L.y[i];
      if (!isNum(xv) || !isNum(yv)) continue;
      const x = X(xv), y = Y(yv);
      g.beginPath();
      if (L.shape === 'tri') { g.moveTo(x, y - r * 1.2); g.lineTo(x + r, y + r * 0.8); g.lineTo(x - r, y + r * 0.8); g.closePath(); }
      else if (L.shape === 'tridown') { g.moveTo(x, y + r * 1.2); g.lineTo(x + r, y - r * 0.8); g.lineTo(x - r, y - r * 0.8); g.closePath(); }
      else if (L.shape === 'diamond') { g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath(); }
      else if (L.shape === 'tick') { g.moveTo(x, y - r * 1.6); g.lineTo(x, y + r * 1.6); g.stroke(); continue; }
      else g.arc(x, y, r, 0, Math.PI * 2);
      if (L.hollow) g.stroke(); else g.fill();
    }
  }

  setCursor(x, extra) { this.cursor = x; this.dyn = extra || []; this.render(); }
  render() {
    if (!this.w) return;
    const g = this.canvas.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    g.drawImage(this.static, 0, 0);
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const { px0, px1, py0, py1 } = this.box || {};
    if (!this.box) return;
    for (const d of this.dyn) {
      if (d.kind === 'band') {
        const a = Math.max(px0, this.X(d.x0)), b = Math.min(px1, this.X(d.x1));
        g.fillStyle = d.color; g.fillRect(a, py0, b - a, py1 - py0);
        if (d.edge) { g.strokeStyle = d.edge; g.lineWidth = 1; g.strokeRect(a + .5, py0 + .5, b - a - 1, py1 - py0 - 1); }
        if (d.label) { g.font = FONT; g.fillStyle = d.edge || C.text; g.textAlign = 'left'; g.textBaseline = 'bottom'; g.fillText(d.label, a + 4, py1 - 4); }
      }
    }
    if (isNum(this.cursor)) {
      const x = Math.round(this.X(this.cursor)) + 0.5;
      if (x >= px0 && x <= px1) {
        g.strokeStyle = this.o.cursorColor || C.text; g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(x, py0); g.lineTo(x, py1); g.stroke();
        g.fillStyle = this.o.cursorColor || C.text;
        g.beginPath(); g.moveTo(x - 5, py0); g.lineTo(x + 5, py0); g.lineTo(x, py0 + 6); g.closePath(); g.fill();
      }
    }
    if (this.hoverX != null) {
      g.strokeStyle = 'rgba(227,234,243,0.35)'; g.lineWidth = 1; g.setLineDash([2, 3]);
      g.beginPath(); g.moveTo(this.hoverX + .5, py0); g.lineTo(this.hoverX + .5, py1); g.stroke(); g.setLineDash([]);
    }
  }
  bindHover() {
    this.canvas.addEventListener('mousemove', (e) => {
      if (!this.box) return;
      const r = this.canvas.getBoundingClientRect();
      const px = e.clientX - r.left, py = e.clientY - r.top;
      const { px0, px1 } = this.box;
      if (px < px0 || px > px1) { this.hideTip(); return; }
      const xv = this.invX(px);
      const lines = [];
      for (const L of this.layers) {
        if ((L.kind !== 'line' && L.kind !== 'scatter') || !L.name || L.hover === false) continue;
        let i;
        if (L.x) {
          let best = -1, bd = Infinity;
          for (let k = 0; k < L.x.length; k++) { const d = Math.abs(L.x[k] - xv); if (d < bd) { bd = d; best = k; } }
          i = best;
          if (L.kind === 'scatter' && Math.abs(this.X(L.x[i]) - px) > 12) continue;
        } else i = Math.round((xv - L.t0) / L.dt);
        if (i < 0 || i >= L.y.length || !isNum(L.y[i])) continue;
        const v = L.y[i];
        lines.push(`<span style="color:${L.color || C.cyan}">■</span> ${L.name}: <b>${(L.fmt ? L.fmt(v) : +v.toPrecision(4))}</b>`);
      }
      if (!lines.length) { this.hideTip(); return; }
      const xl = this.o.xHover ? this.o.xHover(xv) : `${this.o.xLabel || 'x'} = ${+xv.toPrecision(4)}`;
      this.tip.innerHTML = `<div>${xl}</div>` + lines.join('<br>');
      this.tip.style.display = 'block';
      const tw = this.tip.offsetWidth;
      this.tip.style.left = (px + 14 + tw > this.w ? px - tw - 14 : px + 14) + 'px';
      this.tip.style.top = Math.max(4, py - 20) + 'px';
      this.hoverX = Math.round(px);
      this.render();
    });
    this.canvas.addEventListener('mouseleave', () => this.hideTip());
  }
  hideTip() { this.tip.style.display = 'none'; if (this.hoverX != null) { this.hoverX = null; this.render(); } }
}

/** Bar chart: categorical axis, grouped series, optional error bars, horizontal option. */
export class BarPlot extends Frame {
  constructor(host, o) {
    super(host, Object.assign({ pad: { l: 52, r: 14, t: 30, b: 40 } }, o));
    this.data = null;
  }
  set(d) {
    this.data = d;
    this.legendEl.replaceChildren();
    if (d.series.length > 1 || d.legend) for (const s of d.series) {
      this.legendEl.append(el('span', el('i', { style: { background: s.color } }), s.name));
    }
    this.draw();
    return this;
  }
  draw() {
    if (!this.w || !this.data) return;
    const g = this.ctx();
    const { w, h } = this;
    g.clearRect(0, 0, w, h);
    const d = this.data, o = this.o;
    const pad = Object.assign({}, o.pad);
    g.font = FONT;
    if (d.horizontal) pad.l = Math.max(pad.l, Math.min(220, 14 + Math.max(...d.categories.map((c) => g.measureText(c).width))));
    const px0 = pad.l, px1 = w - pad.r, py0 = pad.t, py1 = h - pad.b;
    let vmax = -Infinity, vmin = 0;
    for (const s of d.series) s.values.forEach((v, i) => {
      if (!isNum(v)) return;
      const e = s.errors && isNum(s.errors[i]) ? s.errors[i] : 0;
      if (v + e > vmax) vmax = v + e;
      if (v - e < vmin) vmin = v - e;
    });
    if (d.stacked) vmax = Math.max(...d.categories.map((_, i) => d.series.reduce((a, s) => a + (isNum(s.values[i]) ? s.values[i] : 0), 0)));
    if (!isFinite(vmax) || vmax <= vmin) vmax = vmin + 1;
    if (isNum(o.vMax)) vmax = o.vMax;
    const vt = ticks(vmin, vmax, d.horizontal ? Math.floor((px1 - px0) / 90) : Math.floor((py1 - py0) / 46));
    vmax = Math.max(vmax, vt[vt.length - 1]);
    const vs = vt.length > 1 ? vt[1] - vt[0] : 1;
    const nC = d.categories.length, nS = d.stacked ? 1 : d.series.length;
    const V = d.horizontal ? (v) => px0 + ((v - vmin) / (vmax - vmin)) * (px1 - px0) : (v) => py1 - ((v - vmin) / (vmax - vmin)) * (py1 - py0);
    g.lineWidth = 1; g.fillStyle = C.muted;
    for (const v of vt) {
      const p = Math.round(V(v)) + 0.5;
      g.strokeStyle = C.grid; g.beginPath();
      if (d.horizontal) { g.moveTo(p, py0); g.lineTo(p, py1); } else { g.moveTo(px0, p); g.lineTo(px1, p); }
      g.stroke();
      g.textAlign = d.horizontal ? 'center' : 'right'; g.textBaseline = d.horizontal ? 'top' : 'middle';
      const lab = o.vFmt ? o.vFmt(v) : tickFmt(v, vs);
      if (d.horizontal) g.fillText(lab, p, py1 + 6); else g.fillText(lab, px0 - 6, p);
    }
    const span = d.horizontal ? py1 - py0 : px1 - px0;
    const slot = span / nC, bw = Math.min(42, (slot * 0.72) / nS);
    for (let c = 0; c < nC; c++) {
      const mid = (d.horizontal ? py0 : px0) + slot * (c + 0.5);
      let acc = 0;
      d.series.forEach((s, k) => {
        const v = s.values[c];
        if (!isNum(v)) {
          if (!d.stacked) {
            g.fillStyle = C.faint; g.textAlign = 'center'; g.textBaseline = 'middle';
            const off = (k - (nS - 1) / 2) * bw;
            if (d.horizontal) g.fillText('TBD', px0 + 16, mid + off); else g.fillText('TBD', mid + off, py1 - 8);
          }
          return;
        }
        const off = d.stacked ? 0 : (k - (nS - 1) / 2) * bw;
        const a = V(d.stacked ? acc : Math.max(0, vmin)), b = V((d.stacked ? acc : 0) + v);
        g.fillStyle = s.color;
        if (d.horizontal) g.fillRect(Math.min(a, b), mid + off - bw / 2 + 1, Math.abs(b - a), bw - 2);
        else g.fillRect(mid + off - bw / 2 + 1, Math.min(a, b), bw - 2, Math.abs(b - a));
        if (s.errors && isNum(s.errors[c]) && s.errors[c] > 0) {
          const e0 = V(v - s.errors[c]), e1 = V(v + s.errors[c]);
          g.strokeStyle = C.text; g.beginPath();
          if (d.horizontal) { g.moveTo(e0, mid + off); g.lineTo(e1, mid + off); g.moveTo(e0, mid + off - 3); g.lineTo(e0, mid + off + 3); g.moveTo(e1, mid + off - 3); g.lineTo(e1, mid + off + 3); }
          else { g.moveTo(mid + off, e0); g.lineTo(mid + off, e1); }
          g.stroke();
        }
        if (d.valueLabels) {
          g.fillStyle = C.text2; g.font = FONT;
          const txt = d.valueFmt ? d.valueFmt(v) : String(v);
          const eEnd = s.errors && isNum(s.errors[c]) ? V(v + s.errors[c]) : Math.max(a, b);
          if (d.horizontal) { g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(txt, Math.max(a, b, eEnd) + 5, mid + off); }
          else { g.textAlign = 'center'; g.textBaseline = 'bottom'; g.fillText(txt, mid + off, Math.min(a, b) - 3); }
        }
        acc += v;
      });
      g.fillStyle = C.text2; g.font = FONT;
      if (d.horizontal) { g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillText(d.categories[c], px0 - 8, mid); }
      else { g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText(d.categories[c], mid, py1 + 6); }
    }
    g.strokeStyle = C.axis; g.beginPath(); g.moveTo(px0 + .5, py0); g.lineTo(px0 + .5, py1 + .5); g.lineTo(px1, py1 + .5); g.stroke();
    if (o.vLabel) {
      g.fillStyle = C.muted; g.textAlign = 'right'; g.textBaseline = 'alphabetic';
      if (d.horizontal) g.fillText(o.vLabel, px1, h - 3);
      else { g.save(); g.translate(11, py0); g.rotate(-Math.PI / 2); g.textBaseline = 'middle'; g.fillText(o.vLabel, 0, 0); g.restore(); }
    }
  }
}
