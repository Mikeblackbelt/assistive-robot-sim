import { el, load } from '../util.js';
import { panel } from './common.js';

export const what = `
<p>Where the project stands: what is done, what is in progress and what is still TBD, who does what, the challenges that remain, one real error we hit, and the videos of the walkthrough.</p>`;

export const why = `
<p>An honest status is part of the result. The waist-only rows and the forward / backward / lateral direction predictor are measured on public recordings. The camera, insole and EEG rows, the true lead time, the launcher's time budget and left vs right all need synchronized camera data and the team's own labels. The robot and the launcher are not built: their deployment time, coverage and impact attenuation are bench tests still to run, with a weighted dummy and no people near the launcher.</p>`;

const STATUS = { done: 'status-done', 'in progress': 'status-progress', TBD: 'status-tbd' };

async function exists(url) {
  try { const r = await fetch(url, { method: 'HEAD', cache: 'no-cache' }); return r.ok; } catch { return false; }
}

export async function render(host) {
  const [dl, log, src] = await Promise.all([load('deliverables.json'), load('errors_log.json'), load('sources.json')]);
  const g = el('div.grid2');
  host.append(g);
  const dp = panel('Deliverables', 'STATUS');
  g.append(dp);
  if (dl) {
    for (const d of dl.deliverables) {
      dp.append(el('div', { style: { display: 'grid', gridTemplateColumns: '110px 1fr', gap: '10px', padding: '8px 0', borderBottom: '1px solid var(--line)' } },
        el('span', el('span.chip.' + (STATUS[d.status] || 'status-tbd'), { text: d.status })),
        el('div', el('div', { text: d.item, style: { fontWeight: 600 } }), el('div.note', { text: d.note }))));
    }
  } else dp.append(el('div.pending', 'deliverables.json not available'));

  const right = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } });
  g.append(right);
  if (dl) {
    right.append(panel('Team roles', null, el('ul', dl.roles.map((r) => el('li', { text: r.role + (r.placeholder ? '  (placeholder)' : '') })))));
    right.append(panel('Challenges', null, el('ul', dl.challenges.map((c) => el('li', { text: c })))));
  }
  if (log && log.errors && log.errors.length) {
    const e = log.errors[0];
    right.append(panel('A real error we hit', 'RECORDED',
      el('p', { text: e.observed }), el('p.note', el('b', 'Cause: '), e.cause), el('p.note', el('b', 'Change: '), e.change),
      el('p.note', 'All build errors are in stage 12.')));
  }

  // videos
  const vg = el('div.grid2');
  host.append(vg);
  for (const [file, cap] of [['hero_2m30.mp4', 'Walkthrough video (long)'], ['cut_60s.mp4', 'Walkthrough video (short cut)']]) {
    const cands = [`video/out/${file}`, `../video/out/${file}`];
    let url = null;
    for (const c of cands) if (await exists(c)) { url = c; break; }
    const card = el('div.video-card', { 'data-labeled': '1' });
    if (url) card.append(el('video', { src: url, controls: true, preload: 'metadata' }));
    else card.append(el('div.missing', { text: `video/out/${file}: not rendered yet` }));
    card.append(el('div.cap', el('span', { text: cap }), url ? el('a', { href: url, text: 'open' }) : el('span.note', 'not rendered yet')));
    vg.append(card);
  }

  // credits
  if (src) {
    host.append(panel('Credits: data', 'SOURCED', el('ul', src.datasets.map((d) => el('li', el('b', { text: d.name + ': ' }), d.citation, ' ', el('a', { href: d.url, target: '_blank', rel: 'noopener', text: 'link' }), el('div.note', { text: 'Used for: ' + d.use })))),
      el('p.note', 'Software: NumPy, SciPy and scikit-learn for processing and training; three.js for the 3D scene; this page uses no other libraries. Falls statistic: ', el('a', { href: src.stat.url, target: '_blank', rel: 'noopener', text: src.stat.source }), '.')));
  }
}
