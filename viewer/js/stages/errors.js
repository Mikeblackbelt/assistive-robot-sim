import { el, C, load, table, fmt, isNum, badge } from '../util.js';
import { Plot } from '../plot.js';
import { real, panel, PENDING } from './common.js';

export const what = `
<p>Two kinds of error are recorded here. First, mistakes we made while <strong>building</strong> the pipeline: what we observed, what caused it, and what we changed. Second, the trained model's own <strong>test-set errors</strong>: false prompts on everyday trials and missed falls or near-falls.</p>`;

export const why = `
<p>Each build error became a numeric check that now runs every time, so the same mistake cannot return silently. The model's errors show where it would annoy or fail a real user, which activity types cause false prompts, and which falls it misses; those are the cases volunteer recordings must cover.</p>`;

export async function render(host) {
  const [log, errs, th] = await Promise.all([load('errors_log.json'), real('errors.json'), real('thresholds.json')]);
  const lp = el('div', { 'data-labeled': '1' });
  host.append(el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } }, el('h3', { text: 'Build errors and the changes they forced', style: { fontSize: '15px' } }), badge('RECORDED'), el('span.note', { text: log ? log.label : '' })), lp);
  if (log && log.errors) {
    const g = el('div.grid3');
    for (const e of log.errors) {
      g.append(el('div.err-card',
        el('div.where', { text: e.where }),
        el('div.row', el('b', 'observed'), el('span', { text: e.observed })),
        el('div.row', el('b', 'cause'), el('span', { text: e.cause })),
        el('div.row.change', el('b', 'change'), el('span', { text: e.change }))));
    }
    lp.append(g);
  } else lp.append(el('div.pending', 'errors_log.json not available'));

  const mp = panel('Model errors on the test participants (waist GBM)', errs ? 'RECORDED' : 'TBD');
  host.append(mp);
  if (!errs || !Array.isArray(errs.wrong)) {
    mp.append(el('div.pending', PENDING + ' (real/errors.json)'));
    const p = new Plot(mp, { label: 'TBD', title: 'Score over a wrongly handled trial', height: 200, xLabel: 'time (s)', yLabel: 'score' });
    p.setPending(PENDING); p.draw();
    return;
  }
  const fp = errs.wrong.filter((w) => w.kind === 'ordinary' && w.alerted);
  const miss = errs.wrong.filter((w) => w.kind !== 'ordinary' && !w.alerted);
  const byCode = {};
  for (const w of fp) byCode[w.code] = (byCode[w.code] || 0) + 1;
  mp.append(el('div.stat-row',
    el('div.stat', el('div.k', 'false prompts (everyday trials)'), el('div.v', { text: String(fp.length) }), el('div.d', { text: Object.entries(byCode).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([c, n]) => `${c}×${n}`).join('  ') || '—' })),
    el('div.stat', el('div.k', 'missed falls / near-falls'), el('div.v', { text: String(miss.length) }), el('div.d', { text: miss.map((w) => `${w.code} ${w.subject}`).slice(0, 6).join(', ') || '—' }))));
  const alertThr = th && th.models && th.models.waist_gbm ? th.models.waist_gbm.alert : null;
  const withSeries = errs.wrong.filter((w) => errs.series && errs.series[String(w.trial)]);
  const plotHost = el('div');
  let cur = withSeries[0];
  const sel = el('select', { 'aria-label': 'error trial' }, withSeries.map((w, k) => el('option', { value: k, text: `${w.kind === 'ordinary' ? 'false prompt' : 'missed'} · ${w.code} ${w.subject} R${String(w.rep).padStart(2, '0')}` })));
  const draw = () => {
    plotHost.replaceChildren();
    if (!cur) return;
    const s = errs.series[String(cur.trial)];
    const p = new Plot(plotHost, { label: 'RECORDED', title: `${cur.code} ${cur.subject}: ${cur.kind === 'ordinary' ? 'everyday activity that triggered a prompt' : cur.kind + ' that was missed'}`, height: 210, xLabel: 'window end (s)', yLabel: 'model score', yMin: 0, yMax: 1.02 });
    p.line({ x: s.t, y: s.score, color: C.cyan, name: 'score', width: 1.8, step: true });
    if (isNum(alertThr)) p.hline({ y: alertThr, color: C.amber, label: `Alert threshold ${fmt(alertThr, 3)}` });
    if (isNum(cur.cue)) p.vline({ x: cur.cue, color: C.coral, label: `cue ${cur.cue} s` });
    if (isNum(cur.marker)) p.vline({ x: cur.marker, color: C.violet, dash: [4, 3], label: 'impact marker (proxy)', labelOffset: 16 });
    p.draw();
  };
  sel.addEventListener('change', () => { cur = withSeries[+sel.value]; draw(); });
  if (withSeries.length) mp.append(el('div.toolbar', el('span.lbl', 'trial'), sel), plotHost);
  draw();
  mp.append(el('div', { style: { marginTop: '12px' } }, table('RECORDED', [
    { key: 'subject', label: 'participant' }, { key: 'code', label: 'activity' }, { key: 'rep', label: 'rep', num: true },
    { key: 'kind', label: 'true class' },
    { key: (r) => (r.alerted ? 'prompted' : 'no prompt'), label: 'robot' },
    { key: (r) => fmt(r.cue, 1, { na: '—', unit: 's' }), label: 'cue', num: true },
    { key: (r) => fmt(r.marker, 2, { na: '—', unit: 's' }), label: 'impact marker', num: true },
    { key: 'episodes', label: 'Alert episodes', num: true },
  ], errs.wrong, { title: 'Every wrongly handled test trial', maxHeight: 260 })));
  mp.append(el('p.note', { text: `Score traces are stored for the first ${Object.keys(errs.series || {}).length} errors only.` }));
}
