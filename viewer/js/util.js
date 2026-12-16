// Shared helpers: DOM building, number formatting, data loading.
// Every number on screen is read from a data file at runtime; these helpers only format.

export const C = {
  cyan: '#4fd6ec', blue: '#8db4ff', violet: '#b9a5ff', mint: '#7fe0b8', slate: '#c7d2e0',
  amber: '#f3b54a', amberPale: '#f6d48e', coral: '#ff7f6a', muted: '#8193ab', faint: '#56677f',
  text: '#e3eaf3', text2: '#b4c2d4', grid: 'rgba(148,182,222,0.10)', axis: 'rgba(148,182,222,0.35)',
};
export const LEVEL_NAMES = ['none', 'Monitor', 'Alert', 'Act'];
export const LEVEL_COLORS = ['rgba(129,147,171,0.25)', C.amberPale, C.amber, C.coral];

/** el('div.cls#id', {attr}, children...) */
export function el(spec, attrs, ...kids) {
  const m = /^([a-z0-9-]+)?((?:[.#][\w-]+)*)$/i.exec(spec) || [];
  const node = document.createElement(m[1] || 'div');
  (m[2] || '').replace(/([.#])([\w-]+)/g, (_, k, v) => {
    if (k === '.') node.classList.add(v); else node.id = v;
    return '';
  });
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    kids.unshift(attrs); attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  append(node, kids);
  return node;
}
function append(node, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    node.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Format a result value. Missing -> 'TBD' (or opts.na). */
export function fmt(v, digits = 2, opts = {}) {
  if (!isNum(v)) return opts.na ?? 'TBD';
  const s = opts.fixed === false ? String(+v.toPrecision(digits)) : v.toFixed(digits);
  return (opts.sign && v > 0 ? '+' : '') + s + (opts.unit ? ' ' + opts.unit : '');
}
export const pct = (v, d = 1, na = 'TBD') => (isNum(v) ? (v * 100).toFixed(d) + '%' : na);
/** For values that are legitimately absent (not applicable), not pending results. */
export const fmtNA = (v, d = 2, unit = '') => fmt(v, d, { na: '—', unit });
export const sec = (v, d = 2, na = 'TBD') => fmt(v, d, { unit: 's', na });

export function badge(label) {
  const l = String(label || 'TBD').toUpperCase();
  const cls = l.split(/[^A-Z]/)[0] || 'TBD';
  return el('span.badge.' + cls, { text: l });
}
export function pending(msg = 'Pending: cluster run not yet available') {
  return el('div.pending', { 'data-pending': '1' }, msg);
}

// ------------------------------------------------------------------ data loading
const cache = new Map();
export const loadLog = [];

function parseJSON(text) {
  try { return JSON.parse(text); } catch (e) {
    // Python's json.dump may write bare NaN / Infinity; browsers reject them.
    const fixed = text.replace(/([:\[,]\s*)(-?Infinity|NaN)(?=\s*[,\]}])/g, '$1null');
    return JSON.parse(fixed);
  }
}
function parseJSONL(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    try { out.push(parseJSON(s)); } catch { /* tolerate a truncated last line while the run writes */ }
  }
  return out;
}

/** Load data/<path>. Returns parsed data or null when missing/unreadable. */
export function load(path, { fresh = false } = {}) {
  if (!fresh && cache.has(path)) return cache.get(path);
  const p = (async () => {
    try {
      const r = await fetch('data/' + path, { cache: 'no-cache' });
      if (!r.ok) { loadLog.push({ path, ok: false, status: r.status }); return null; }
      const text = await r.text();
      const data = path.endsWith('.jsonl') ? parseJSONL(text) : parseJSON(text);
      loadLog.push({ path, ok: true });
      return data;
    } catch (e) {
      loadLog.push({ path, ok: false, error: String(e) });
      return null;
    }
  })();
  cache.set(path, p);
  return p;
}

// ------------------------------------------------------------------ small widgets
export function seg(options, value, onChange) {
  const wrap = el('div.seg', { role: 'group' });
  const btns = options.map(([v, label]) => {
    const b = el('button', { type: 'button', 'aria-pressed': String(v === value), class: v === value ? 'on' : null, text: label });
    b.addEventListener('click', () => {
      btns.forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
      onChange(v);
    });
    return b;
  });
  wrap.append(...btns);
  return wrap;
}

let tipEl = null;
/** Hover tooltip for any element (definitions, TBD reasons). */
export function hoverTip(node, htmlText) {
  if (!tipEl) { tipEl = el('div.tip-pop'); document.body.append(tipEl); }
  node.addEventListener('mouseenter', () => { tipEl.innerHTML = htmlText; tipEl.style.display = 'block'; });
  node.addEventListener('mousemove', (e) => {
    const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    let x = e.clientX + 14, y = e.clientY + 14;
    if (x + w > innerWidth - 8) x = e.clientX - w - 14;
    if (y + h > innerHeight - 8) y = e.clientY - h - 14;
    tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
  });
  node.addEventListener('mouseleave', () => { tipEl.style.display = 'none'; });
  return node;
}
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** A table inside a frame with a pinned data-label badge. cols: [{key,label,num,def,fmt,cls}] */
export function table(label, cols, rows, { caption, groups, className, title, maxHeight } = {}) {
  const wrap = el('div.tbl-wrap', { 'data-labeled': '1' });
  if (label || title) wrap.append(el('div.tbl-head', el('span.tbl-title', { text: title || '' }), label ? badge(label) : null));
  const scroll = el('div.tbl-scroll', { style: maxHeight ? { maxHeight: maxHeight + 'px' } : null });
  wrap.append(scroll);
  const t = el('table', { class: className || null });
  const thead = el('thead');
  if (groups) {
    const tr = el('tr');
    for (const g of groups) tr.append(el('th.grp', { colspan: g.span, text: g.label, class: 'grp' + (g.first ? '' : ' gstart') }));
    thead.append(tr);
  }
  const tr = el('tr');
  for (const c of cols) {
    const th = el('th', { class: [c.num ? 'num' : '', c.gstart ? 'gstart' : ''].join(' ').trim() || null, text: c.label });
    if (c.def) { th.dataset.def = '1'; hoverTip(th, c.def); }
    tr.append(th);
  }
  thead.append(tr);
  const tb = el('tbody');
  for (const r of rows) {
    const row = el('tr', { class: r._cls || null });
    for (const c of cols) {
      const raw = typeof c.key === 'function' ? c.key(r) : r[c.key];
      const txt = c.fmt ? c.fmt(raw, r) : raw;
      const td = el('td', { class: [c.num ? 'num' : '', c.cls || '', c.gstart ? 'gstart' : ''].join(' ').trim() || null });
      if (txt instanceof Node) td.append(txt); else td.textContent = txt == null ? '—' : String(txt);
      if (txt === 'TBD') td.classList.add('tbd');
      if (c.tip && c.tip(r)) hoverTip(td, c.tip(r));
      row.append(td);
    }
    tb.append(row);
  }
  t.append(thead, tb);
  if (caption) t.append(el('caption', { text: caption, style: { captionSide: 'bottom', textAlign: 'left', padding: '8px 10px', color: C.muted, fontSize: '12px' } }));
  scroll.append(t);
  return wrap;
}

export function kv(pairs) {
  const dl = el('dl.kv');
  for (const [k, v] of pairs.filter(Boolean)) dl.append(el('dt', { text: k }), el('dd', v instanceof Node ? v : { text: v == null ? 'TBD' : String(v) }));
  return dl;
}

/** Index of the last tick <= t in a sorted array (or -1). */
export function tickIndex(ticks, t) {
  let lo = 0, hi = ticks.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ticks[mid] <= t + 1e-9) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

export const sum = (a) => a.reduce((s, v) => s + (isNum(v) ? v : 0), 0);
export const lastTime = (t0, rate, n) => t0 + (n - 1) / rate;
