// Boot: pipeline bar, stage sections, code modal. Stage content lives in js/stages/*.js.
import { el, load, badge } from './util.js';
import { highlight } from './highlight.js';
import * as question from './stages/question.js';
import * as raw from './stages/raw.js';
import * as eeg from './stages/eeg.js';
import * as motion from './stages/motion.js';
import * as features from './stages/features.js';
import * as dataset from './stages/dataset.js';
import * as training from './stages/training.js';
import * as thresholds from './stages/thresholds.js';
import * as results from './stages/results.js';
import * as robot from './stages/robot.js';
import * as timeline from './stages/timeline.js';
import * as errors from './stages/errors.js';
import * as safety from './stages/safety.js';
import * as finished from './stages/finished.js';

const MODULES = { question, raw, eeg, motion, features, dataset, training, thresholds, results, robot, timeline, errors, safety, finished };
const CODE_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M5.5 4 2 8l3.5 4M10.5 4 14 8l-3.5 4"/></svg>';

// Sections outside the 14 stages: the live simulation first, the improvements and the proposal last.
const EXTRA_BEFORE = [{ id: 'live', n: 'L', title: 'Live simulation' }];
const EXTRA_AFTER = [
  { id: 'improvements', n: '+', title: 'Improvements', module: './sections/improvements.js' },
  { id: 'proposal', n: 'P', title: 'Proposal', module: './sections/proposal.js' },
];
/** Scroll target of a pipeline-bar entry: #stage-<id> for the 14 stages, #<id> for the others. */
const targetOf = (id) => document.getElementById('stage-' + id) || document.getElementById(id);

function navItem(id, n, title, aria) {
  const li = el('li', { 'data-stage': id });
  const b = el('button', { type: 'button', title: typeof n === 'number' ? `${n}. ${title}` : title, 'aria-label': aria },
    el('span.n', { text: String(n) }), el('span.t', { text: title }));
  b.addEventListener('click', () => go(id));
  li.append(b);
  return li;
}

/** Mount an optional section module; a missing or failing module leaves a small TBD panel. */
async function mountExtra(x) {
  const host = document.getElementById(x.id);
  if (!host) return;
  try {
    const mod = await import(x.module);
    if (typeof mod.render !== 'function') throw new Error('no render() export');
    await mod.render(host);
    host.dataset.status = 'rendered';
  } catch (e) {
    console.warn(`section ${x.id} not available:`, e && e.message);
    host.replaceChildren(el('div.panel.extra-tbd', { 'data-labeled': '1' },
      el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' } },
        el('h3', { text: x.title, style: { margin: 0 } }), badge('TBD')),
      el('p.note', { text: `TBD: this section has not been published yet (${x.module.replace('./', 'js/')}).`, style: { margin: '8px 0 0' } })));
    host.dataset.status = 'tbd';
    host.dataset.error = String((e && e.message) || e).slice(0, 200);
  }
  host.dataset.ready = '1';
}

async function boot() {
  // the live simulation is the first screen: start it at once, alongside the stages
  const liveHost = document.getElementById('live');
  const liveP = import('./live/hero.js').then((m) => m.render(liveHost)).catch((e) => {
    console.error('live simulation', e);
    liveHost.append(el('div.pending', 'The live simulation failed to load: ' + e.message));
  });
  const pipe = await load('pipeline.json');
  const host = document.getElementById('stages');
  if (!pipe) {
    host.append(el('div.pending', 'pipeline.json could not be loaded. Serve this folder over HTTP (python -m http.server).'));
    return;
  }
  document.getElementById('hero-title').textContent = pipe.title;
  const list = document.getElementById('pbar-list');
  const sections = [];
  for (const x of EXTRA_BEFORE) list.append(navItem(x.id, x.n, x.title, x.title));
  for (const st of pipe.stages) {
    list.append(navItem(st.id, st.n, st.title, `Stage ${st.n}: ${st.title}`));
    sections.push(buildSection(st));
  }
  for (const x of EXTRA_AFTER) list.append(navItem(x.id, x.n, x.title, x.title));
  host.append(...sections.map((s) => s.node));
  // render every stage; one failure must not take down the page
  await Promise.all(sections.map(async (s) => {
    const mod = MODULES[s.stage.id];
    try {
      if (!mod) throw new Error('no renderer for stage ' + s.stage.id);
      s.what.innerHTML = mod.what || '';
      s.why.innerHTML = mod.why || '';
      await mod.render(s.data, { stage: s.stage, head: s.actions, section: s.node });
    } catch (e) {
      console.error('stage', s.stage.id, e);
      s.data.append(el('div.pending', 'This stage failed to render: ' + e.message));
    }
    s.node.dataset.ready = '1';
  }));
  await Promise.all([liveP, ...EXTRA_AFTER.map(mountExtra)]);
  document.body.dataset.ready = '1';
  spy([
    ...EXTRA_BEFORE.map((x) => ({ id: x.id, node: document.getElementById(x.id) })),
    ...sections.map((s) => ({ id: s.stage.id, node: s.node })),
    ...EXTRA_AFTER.map((x) => ({ id: x.id, node: document.getElementById(x.id) })),
  ].filter((x) => x.node));
  if (location.hash) { const t = document.querySelector(location.hash); if (t) t.scrollIntoView(); }
}

function buildSection(st) {
  const node = el('section.stage', { id: 'stage-' + st.id, 'data-stage': st.id, 'aria-labelledby': 'h-' + st.id });
  const actions = el('div.stage-actions');
  const codeBtn = el('button.btn.primary', { type: 'button', 'data-code': st.id, html: CODE_ICON + '<span>Show code</span>' });
  codeBtn.addEventListener('click', () => openCode(st));
  if (!st.code.length) { codeBtn.disabled = true; codeBtn.title = 'No code for this stage'; codeBtn.style.opacity = 0.45; }
  actions.append(el('span.stage-label', { text: st.label }), codeBtn);
  const meta = el('div.stage-meta');
  if (st.inputs.length) meta.append(el('span.io', el('b', 'in '), st.inputs.join(' · ')));
  if (st.outputs.length) meta.append(el('span.io', el('b', 'out '), st.outputs.join(' · ')));
  if (st.rubric && st.rubric.length) meta.append(el('span', { text: 'rubric: ' + st.rubric.join(', ') }));
  const head = el('div.stage-head',
    el('div.stage-num', { text: String(st.n).padStart(2, '0') }),
    el('div.stage-title', el('h2', { id: 'h-' + st.id, text: st.title }), meta),
    actions);
  const what = el('div.part');
  const why = el('div.part.why');
  const data = el('div.stage-data');
  const text = el('div.stage-text',
    el('div', el('div.part-label', 'What happens'), what),
    el('div', el('div.part-label', 'Why it matters'), why));
  const dataWrap = el('div', { style: { minWidth: 0 } }, el('div.part-label', { style: { margin: '18px 22px 0' } }, 'The data at this point'), data);
  node.append(head, el('div.stage-body', text, dataWrap));
  return { node, stage: st, what, why, data, actions };
}

function go(id) {
  const t = targetOf(id);
  if (!t) return;
  t.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  history.replaceState(null, '', '#' + t.id);
  mark(id);
}

let lockUntil = 0;
function mark(id, fromScroll) {
  if (fromScroll && performance.now() < lockUntil) return;
  if (!fromScroll) lockUntil = performance.now() + 900;
  const items = [...document.querySelectorAll('#pbar-list li')];
  const idx = items.findIndex((li) => li.dataset.stage === id);
  items.forEach((li, i) => {
    li.classList.toggle('current', i === idx);
    li.classList.toggle('done', i < idx);
    li.querySelector('button').setAttribute('aria-current', i === idx ? 'step' : 'false');
  });
  document.body.dataset.current = id;
}

/** Scroll spy over [{ id, node }] in page order (live, the stages, improvements, proposal). */
function spy(targets) {
  let raf = 0;
  const update = () => {
    raf = 0;
    const barH = document.getElementById('pbar').offsetHeight;
    const probe = barH + Math.min(240, innerHeight * 0.3);
    let cur = targets[0].id;
    for (const s of targets) if (s.node.getBoundingClientRect().top <= probe) cur = s.id;
    if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) cur = targets[targets.length - 1].id;
    mark(cur, true);
  };
  addEventListener('scroll', () => {
    // while a jump from the bar is still scrolling, keep the clicked entry highlighted
    if (performance.now() < lockUntil) { lockUntil = Math.max(lockUntil, performance.now() + 250); return; }
    if (!raf) raf = requestAnimationFrame(update);
  }, { passive: true });
  addEventListener('resize', update);
  update();
}

// ------------------------------------------------------------------ code modal
async function openCode(st) {
  const dlg = document.getElementById('code-modal');
  const body = document.getElementById('cm-body');
  document.getElementById('cm-title').textContent = `Stage ${st.n} · ${st.title}: code`;
  body.replaceChildren(el('p.note', 'Loading…'));
  dlg.showModal();
  const idx = await load('code_index.json');
  body.replaceChildren(el('p.note', { text: `${st.code.length} entr${st.code.length === 1 ? 'y' : 'ies'} from pipeline.json; source extracted by scripts/build_code_index.py.` }));
  for (const ref of st.code) {
    const ent = idx && idx[ref];
    const box = el('div.cm-entry', el('div.ref', { text: ref }));
    if (ent && typeof ent.source === 'string') {
      const pre = el('pre');
      pre.innerHTML = highlight(ent.source, ent.path || ref);
      box.append(pre);
    } else {
      box.append(el('div.missing', { text: `Source not yet available (${ent ? ent.path : ref} has not been written yet).` }));
    }
    body.append(box);
  }
}
document.getElementById('cm-close').addEventListener('click', () => document.getElementById('code-modal').close());
document.getElementById('code-modal').addEventListener('click', (e) => { if (e.target.id === 'code-modal') e.target.close(); });

boot();
export { badge };
