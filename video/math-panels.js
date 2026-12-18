// Formula panels for the Steady Step videos: an HTML layer (KaTeX) drawn over the 1920x1080 stage.
//
// Every formula comes from docs/video_math.json (the manifest): each one is something the project's
// code computes, or the physics the simulator integrates, and cites its source. Numbers are never typed
// here: the manifest's ⟦slot⟧ tokens are filled with its `values`, which are captions-lib placeholders
// ({path|format}) resolved against the data files at load time. A value that does not resolve is shown
// as TBD. Code and config literals in the formulas are listed per panel under `literals`.
//
// KaTeX 0.16.47 (MIT, see vendor/katex/LICENSE) is vendored in vendor/katex/, so nothing is fetched
// from the network.
//
// API
//   import { loadMathContext, createMathLayer } from './math-panels.js';
//   const mctx  = await loadMathContext(manifest, { baseCtx: ctx });      // ctx from captions-lib buildCtx
//   const layer = await createMathLayer(stageDiv, { manifest, resolve: (s) => resolve(s, mctx) });
//   await layer.ready();             // KaTeX loaded, every formula laid out once, KaTeX fonts loaded (throws if not)
//                                    // also throws if any value is unresolved, unless createMathLayer got allowTBD: true
//   layer.render(frameSpec);         // synchronous; call it inside renderFrame(i) before the screenshot
//
//   manifest: the parsed docs/video_math.json object ({ context, aliases, panels: [...] }). The render
//   server must be able to serve manifest.context files (r3 is docs/design/r3_timing.json), or the caller
//   passes those roots in baseCtx.
//
//   frameSpec: an array of items (or { items: [...] }); an empty array hides the layer.
//     card   { type: 'card', id, x, y, w, u = 1, scale = 1, highlight = null | 'A' | 'B',
//              plugged = true, plain = false, maxH = null }
//     column { type: 'column', ids = 'all' | [id, ...], x, y, w, h, u = 1, scale = 0.8,
//              scroll = 0 (0..1 of the overflow; with loop: any real number, one unit = one pass),
//              scrollPx = null (overrides scroll), loop = false, plugged = true,
//              highlight = null | { id, term: 'A' } }
//     x, y, w, h are stage pixels (top-left origin), u is the opacity (0..1; also a 16 px rise).
//   Each panel carries its label badge (SIMULATED / RECORDED / DESIGN), a PLACEHOLDER badge and note
//   when the manifest marks one, and a one-line source.
//
// Determinism: no CSS transitions, animations or timers. render() sets every style from frameSpec and
// re-uses DOM nodes keyed by content, so any frame can be rendered in any order.
//
// Pure helpers (no DOM, also used by the node parse check): buildMathContext, fillSlots, katexMacros.
import { resolve as capResolve } from './captions-lib.js';

const W = 1920, H = 1080;
const COL = {   // same palette as video.js
  cyan: '#38d6ff', amber: '#ffb547', coral: '#ff8a6e', text: '#eef4fb', muted: '#8fa4bf',
  panel: 'rgba(12,22,40,0.66)', panelEdge: 'rgba(120,190,255,0.22)', white: '#ffffff',
};
const FONT = '"SS Sans", Bahnschrift, "Segoe UI", system-ui, sans-serif';
const BADGE = {
  SIMULATED: { fg: COL.white, edge: 'rgba(255,255,255,0.7)' },
  RECORDED: { fg: COL.cyan, edge: 'rgba(56,214,255,0.75)' },
  DESIGN: { fg: COL.amber, edge: 'rgba(255,181,71,0.75)' },
  PLACEHOLDER: { fg: COL.coral, edge: 'rgba(255,138,110,0.75)' },
};
const HL_TERMS = ['A', 'B', 'C', 'D'];
const SLOT = /⟦([A-Za-z0-9_]+)⟧/g;

// ------------------------------------------------------------------ pure helpers
export function katexMacros(highlight = null, color = COL.amber) {
  const m = {};
  // '#' starts a macro argument, so a literal '#' in the colour is written '##'
  for (const t of HL_TERMS) m[`\\hl${t}`] = t === highlight ? `\\textcolor{${color.replace(/#/g, '##')}}{#1}` : '{#1}';
  return m;
}

const NUMERIC = /^-?\d+(\.\d+)?$/;
function texText(s) {
  return '\\text{' + String(s).replace(/[\\{}$&#^_%~]/g, (c) => ({ '\\': '\\textbackslash{}', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}' }[c] || '\\' + c)) + '}';
}

// Replace ⟦name⟧ in tex with values[name] resolved by resolveFn ("{path|format}" -> string).
// Returns { tex, missing: [name, ...] }. A value that does not resolve becomes \text{TBD}.
export function fillSlots(tex, values, resolveFn) {
  const missing = [];
  const out = String(tex || '').replace(SLOT, (_, name) => {
    const spec = values && values[name];
    if (spec === undefined) throw new Error(`math manifest: slot ⟦${name}⟧ has no entry in values`);
    let v;
    try { v = resolveFn(spec); } catch { v = null; }
    if (v === null || v === undefined || v === '' || /^(NaN|null|undefined)$/.test(v)) { missing.push(name); return '\\text{TBD}'; }
    return NUMERIC.test(v) ? v : texText(v);
  });
  return { tex: out, missing };
}

// Context for the manifest's values: baseCtx (captions-lib buildCtx) plus one root per manifest.context
// entry (the parsed JSON, or null when it could not be loaded) plus manifest.aliases (lookups only).
export function buildMathContext(manifest, roots, baseCtx = {}) {
  const ctx = { ...baseCtx };
  for (const k of Object.keys(manifest.context || {})) if (!(k in ctx) || ctx[k] == null) ctx[k] = roots[k] ?? null;
  const alias = {};
  for (const [name, keys] of Object.entries(manifest.aliases || {})) {
    if (!Array.isArray(keys)) continue;
    let v = ctx;
    for (const raw of keys) {
      if (v === null || v === undefined) break;
      let key = raw;
      if (/\{[^}]+\}/.test(raw)) { try { key = capResolve(raw, ctx); } catch { v = undefined; break; } }
      v = v[key];
    }
    alias[name] = v === undefined ? null : v;
  }
  ctx.alias = alias;
  return ctx;
}

// Browser: fetch every manifest.context file (relative to the repository root) that baseCtx does not
// already hold. A file that cannot be fetched gives a null root, so its values render as TBD.
export async function loadMathContext(manifest, { baseCtx = {}, root = new URL('../', import.meta.url) } = {}) {
  const roots = {};
  await Promise.all(Object.entries(manifest.context || {}).map(async ([k, rel]) => {
    if (baseCtx[k] != null) return;
    try {
      const r = await fetch(new URL(rel, root), { cache: 'no-store' });
      roots[k] = r.ok ? await r.json() : null;
    } catch { roots[k] = null; }
  }));
  return buildMathContext(manifest, roots, baseCtx);
}

// ------------------------------------------------------------------ KaTeX loading
const KATEX_BASE = new URL('./vendor/katex/', import.meta.url);
let katexPromise = null;
function loadKatex() {
  if (katexPromise) return katexPromise;
  const css = new Promise((ok, bad) => {
    const l = document.createElement('link');
    l.rel = 'stylesheet'; l.href = new URL('katex.min.css', KATEX_BASE).href;
    l.onload = ok; l.onerror = () => bad(new Error('math-panels: katex.min.css did not load'));
    document.head.appendChild(l);
  });
  const js = window.katex ? Promise.resolve() : new Promise((ok, bad) => {
    const s = document.createElement('script');
    s.src = new URL('katex.min.js', KATEX_BASE).href;
    s.onload = ok; s.onerror = () => bad(new Error('math-panels: katex.min.js did not load'));
    document.head.appendChild(s);
  });
  katexPromise = Promise.all([css, js]).then(() => window.katex);
  return katexPromise;
}

const STYLE = `
.mp-layer{position:absolute;left:0;top:0;width:${W}px;height:${H}px;pointer-events:none;overflow:hidden;z-index:5;
  font-family:${FONT};color:${COL.text};transition:none;animation:none}
.mp-layer *{transition:none!important;animation:none!important}
.mp-item{position:absolute;box-sizing:border-box}
.mp-card{background:${COL.panel};border:1.5px solid ${COL.panelEdge};border-radius:16px;padding:18px 24px 14px;
  background-image:linear-gradient(rgba(255,255,255,0.07),rgba(255,255,255,0) 40px);overflow:hidden}
.mp-head{display:flex;align-items:center;gap:12px;margin-bottom:10px;white-space:nowrap}
.mp-badge{font-weight:700;font-size:0.62em;letter-spacing:0.04em;padding:3px 10px;border-radius:9px;border:2px solid;
  background:rgba(8,15,28,0.82)}
.mp-title{font-weight:600;font-size:0.8em;color:${COL.cyan};overflow:hidden;text-overflow:ellipsis}
.mp-math{color:${COL.text};white-space:nowrap}
.mp-math .katex-display{margin:0.25em 0}
.mp-plug{color:${COL.cyan};white-space:nowrap;border-top:1px solid rgba(120,190,255,0.16);margin-top:4px;padding-top:2px}
.mp-plug .katex-display{margin:0.2em 0}
.mp-plain{font-size:0.62em;color:${COL.text};opacity:0.85;margin-top:6px;line-height:1.3}
.mp-ph{font-size:0.52em;color:${COL.coral};margin-top:4px}
.mp-src{font-size:0.5em;color:${COL.muted};margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  font-family:"SS Sans",Consolas,"Cascadia Mono",monospace}
.mp-col{overflow:hidden;background:rgba(8,15,28,0.42);border:1.5px solid ${COL.panelEdge};border-radius:16px;
  -webkit-mask-image:linear-gradient(transparent 0,#000 70px,#000 calc(100% - 70px),transparent 100%);
  mask-image:linear-gradient(transparent 0,#000 70px,#000 calc(100% - 70px),transparent 100%)}
.mp-col-inner{position:absolute;left:0;top:0;width:100%;padding:0 22px;box-sizing:border-box}
.mp-col .mp-card{background:none;border:none;border-radius:0;border-bottom:1px solid rgba(120,190,255,0.14);padding:16px 0 12px}
.mp-probe{position:absolute;left:0;top:0;width:${W}px;visibility:hidden;pointer-events:none}
`;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clamp = (x, a, b) => Math.min(Math.max(x, a), b);

// ------------------------------------------------------------------ layer
export async function createMathLayer(container, { manifest, resolve, allowTBD = false }) {
  if (!manifest || !Array.isArray(manifest.panels)) throw new Error('math-panels: manifest.panels missing');
  if (typeof resolve !== 'function') throw new Error('math-panels: resolve must be a function (text) => string');
  const katex = await loadKatex();
  if (!document.getElementById('mp-style')) {
    const st = document.createElement('style'); st.id = 'mp-style'; st.textContent = STYLE; document.head.appendChild(st);
  }
  const layer = document.createElement('div');
  layer.className = 'mp-layer';
  layer.style.display = 'none';
  container.appendChild(layer);

  // resolve every slot once (data does not change during a render)
  const P = new Map();
  const missing = {};
  for (const p of manifest.panels) {
    const a = fillSlots(p.latex, p.values, resolve), b = fillSlots(p.plugged || '', p.values, resolve);
    const miss = [...a.missing, ...b.missing];
    if (miss.length) missing[p.id] = miss.map((n) => p.values[n]);
    P.set(p.id, { ...p, tex: a.tex, ptex: b.tex });
  }
  const order = manifest.panels.map((p) => p.id);

  const texCache = new Map();
  function tex(s, hl) {
    const k = (hl || '') + '\u0000' + s;
    if (!texCache.has(k)) texCache.set(k, katex.renderToString(s, { displayMode: true, throwOnError: true, output: 'html', macros: katexMacros(hl), strict: 'ignore' }));
    return texCache.get(k);
  }
  function badge(label) {
    const b = BADGE[label] || BADGE.SIMULATED;
    return `<span class="mp-badge" style="color:${b.fg};border-color:${b.edge}">${esc(label)}</span>`;
  }
  function cardHTML(id, { highlight = null, plugged = true, plain = false } = {}) {
    const p = P.get(id);
    if (!p) throw new Error(`math-panels: unknown panel id ${id}`);
    return `<div class="mp-card" data-id="${esc(id)}">`
      + `<div class="mp-head">${badge(p.label)}${p.placeholders ? badge('PLACEHOLDER') : ''}<span class="mp-title">${esc(p.title)}</span></div>`
      + `<div class="mp-math">${tex(p.tex, highlight)}</div>`
      + (plugged && p.ptex ? `<div class="mp-plug">${tex(p.ptex, null)}</div>` : '')
      + (plain && p.plain ? `<div class="mp-plain">${esc(p.plain)}</div>` : '')
      + (p.placeholders ? `<div class="mp-ph">PLACEHOLDER: ${esc(p.placeholders)}</div>` : '')
      + `<div class="mp-src">${esc(p.source)}</div></div>`;
  }
  // shrink display math that is wider than its card (a pure function of content and width)
  // (iterated in px: KaTeX output does not shrink exactly in proportion, so one pass can leave it too wide)
  function fit(root) {
    for (const el of root.querySelectorAll('.mp-math, .mp-plug')) {
      el.style.fontSize = '';
      for (let k = 0; k < 8; k++) {
        const avail = el.clientWidth, need = el.scrollWidth;
        if (!(avail > 0 && need > avail + 0.5)) break;
        const cur = parseFloat(getComputedStyle(el).fontSize);
        el.style.fontSize = (cur * (avail / need) * 0.97).toFixed(2) + 'px';
      }
    }
  }

  // fit once per content key, at the first render where the element is laid out (u > 0)
  function refit(el, key) {
    if (el.style.display === 'none' || el.dataset.fitted === key) return;
    fit(el);
    el.dataset.fitted = key;
  }

  const pool = [];
  function slot(i) {
    while (pool.length <= i) {
      const el = document.createElement('div'); el.className = 'mp-item'; layer.appendChild(el); pool.push(el);
    }
    return pool[i];
  }

  function placeCommon(el, it, scaleDef) {
    const u = clamp(it.u ?? 1, 0, 1);
    el.style.display = u > 0 ? 'block' : 'none';
    el.style.left = `${it.x ?? 0}px`;
    el.style.top = `${it.y ?? 0}px`;
    el.style.width = `${it.w ?? 760}px`;
    el.style.opacity = String(u);
    el.style.transform = `translateY(${((1 - u) * 16).toFixed(2)}px)`;
    el.style.fontSize = `${(30 * (it.scale ?? scaleDef)).toFixed(2)}px`;
  }

  function renderCard(el, it) {
    placeCommon(el, it, 1);
    el.style.height = it.maxH ? `${it.maxH}px` : 'auto';
    el.style.overflow = it.maxH ? 'hidden' : 'visible';
    const key = JSON.stringify(['card', it.id, it.highlight || null, it.plugged !== false, !!it.plain, it.w ?? 760, it.scale ?? 1]);
    if (el.dataset.key !== key) {
      el.className = 'mp-item';
      el.innerHTML = cardHTML(it.id, { highlight: it.highlight || null, plugged: it.plugged !== false, plain: !!it.plain });
      el.dataset.key = key;
    }
    refit(el, key);
  }

  function renderColumn(el, it) {
    placeCommon(el, it, 0.8);
    el.style.height = `${it.h ?? 900}px`;
    el.style.overflow = 'hidden';
    const ids = it.ids === 'all' || !it.ids ? order : it.ids;
    const hl = it.highlight || null;
    const key = JSON.stringify(['col', ids, hl, it.plugged !== false, !!it.loop, it.w ?? 760, it.scale ?? 0.8]);
    if (el.dataset.key !== key) {
      el.className = 'mp-item mp-col';
      const one = ids.map((id) => cardHTML(id, { highlight: hl && hl.id === id ? hl.term : null, plugged: it.plugged !== false })).join('');
      el.innerHTML = `<div class="mp-col-inner"><div class="mp-copy">${one}</div>${it.loop ? `<div class="mp-copy">${one}</div>` : ''}</div>`;
      el.dataset.key = key;
    }
    refit(el, key);
    if (el.style.display === 'none') return;
    const inner = el.firstElementChild;
    const copyH = inner.firstElementChild.offsetHeight;
    const viewH = it.h ?? 900;
    let off;
    if (it.scrollPx != null) off = it.scrollPx;
    else if (it.loop) off = (((it.scroll ?? 0) % 1) + 1) % 1 * copyH;
    else off = clamp(it.scroll ?? 0, 0, 1) * Math.max(0, copyH - viewH);
    inner.style.transform = `translateY(${(-off).toFixed(2)}px)`;
  }

  function render(frameSpec) {
    const items = Array.isArray(frameSpec) ? frameSpec : (frameSpec && frameSpec.items) || [];
    layer.style.display = items.length ? 'block' : 'none';
    items.forEach((it, i) => {
      const el = slot(i);
      if (it.type === 'column') renderColumn(el, it); else renderCard(el, it);
    });
    for (let i = items.length; i < pool.length; i++) pool[i].style.display = 'none';
  }

  async function ready() {
    const miss = Object.entries(missing);
    if (miss.length && !allowTBD) {
      throw new Error('math-panels: values with no data (would show TBD): '
        + miss.map(([id, specs]) => `${id}: ${specs.join(', ')}`).join('; ')
        + '. Serve the files in manifest.context or pass allowTBD: true.');
    }
    // lay out every formula once (all highlight variants of the marked terms too), so every KaTeX face is requested
    const probe = document.createElement('div');
    probe.className = 'mp-probe';
    probe.innerHTML = order.map((id) => cardHTML(id, { highlight: 'A', plain: true }) + cardHTML(id, { highlight: 'B' })).join('');
    layer.style.display = 'block';
    layer.appendChild(probe);
    const faces = ['24px KaTeX_Main', 'bold 24px KaTeX_Main', 'italic 24px KaTeX_Main', 'italic 24px KaTeX_Math',
      'bold italic 24px KaTeX_Math', '24px KaTeX_AMS', '24px KaTeX_Caligraphic', '24px KaTeX_Size1', '24px KaTeX_Size2',
      '24px KaTeX_Size3', '24px KaTeX_Size4'];
    await Promise.all(faces.map((f) => document.fonts.load(f, 'xθ∑')));
    await document.fonts.ready;
    probe.remove();
    layer.style.display = 'none';
    const loaded = new Set([...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/["']/g, '')));
    const need = ['KaTeX_Main', 'KaTeX_Math', 'KaTeX_Size1', 'KaTeX_AMS'];
    const lack = need.filter((f) => !loaded.has(f));
    if (lack.length) throw new Error(`math-panels: KaTeX fonts not loaded: ${lack.join(', ')}`);
    return { fonts: [...loaded].filter((f) => f.startsWith('KaTeX')), missing };
  }

  return { ready, render, ids: order, missing, element: layer };
}
