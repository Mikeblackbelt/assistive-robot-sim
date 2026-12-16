import { el, C, load, seg, badge, hoverTip, esc, isNum, LEVEL_NAMES } from '../util.js';
import { sim } from './common.js';

export const what = `
<p>Every second, each stream's latest <strong>4-second window</strong> becomes a short list of numbers, and the lists are joined on the shared window end time (<strong>feature-level fusion</strong>). One row below is one tick; the columns are grouped by sensor.</p>
<p>Hover a column header for its definition and unit. Rows are tinted by the risk level the simulated rule reached at that tick.</p>`;

export const why = `
<p>Models do not see raw waves; they see these numbers. Each one has a plain meaning (peak acceleration, sideways lean, step-time variability, alpha power), so a prompt can be traced back to what changed.</p>
<p>Look at the ordinary rise: forward lean is large, yet the sideways lean and sway stay small. That difference is what separates a normal rise from an unsteady one.</p>`;

const ORDER = ['IMU', 'Camera', 'Insoles', 'EEG'];

export async function render(host) {
  const f = await load('sim_features.json');
  if (!f) { host.append(el('div.pending', 'sim_features.json not available')); return; }
  let scenario = 'unsteady';
  const out = el('div');
  host.append(el('div.toolbar', el('span.lbl', 'scenario'),
    seg([['ordinary', 'Ordinary rise'], ['unsteady', 'Unsteady rise']], scenario, (v) => { scenario = v; draw(); }),
    el('span.chip.lvl1', 'Monitor'), el('span.chip.lvl2', 'Alert'), el('span.chip.lvl3', 'Act')), out);

  const groups = {};
  for (const [k, v] of Object.entries(f.defs)) (groups[v[0]] = groups[v[0]] || []).push(k);
  const gnames = [...ORDER.filter((g) => groups[g]), ...Object.keys(groups).filter((g) => !ORDER.includes(g))];

  async function draw() {
    const rows = f.rows[scenario] || [];
    const s = await sim(scenario);
    const risk = s && s.risk;
    const lvlAt = (t) => { if (!risk) return null; const i = risk.t.findIndex((x) => Math.abs(x - t) < 1e-6); return i < 0 ? null : i; };
    const wrap = el('div.tbl-wrap', { 'data-labeled': '1' });
    wrap.append(el('div.tbl-head', el('span.tbl-title', { text: `Fused window features: ${scenario} rise` }), badge(f.label)));
    const scroll = el('div.tbl-scroll', { style: { maxHeight: '520px' } });
    wrap.append(scroll);
    const t = el('table.feat-table');
    const g1 = el('tr', el('th', { colspan: 3, text: `window end · rule (${f.window_s} s / ${f.hop_s} s)`, class: 'grp' }));
    for (const g of gnames) g1.append(el('th.grp', { colspan: groups[g].length, text: g, class: 'grp gstart' }));
    const h2 = el('tr', el('th', { text: 't_end (s)' }), el('th.num', { text: 'risk' }), el('th', { text: 'level' }));
    for (const g of gnames) groups[g].forEach((k, i) => {
      const d = f.defs[k];
      const th = el('th.num', { text: k, class: 'num' + (i === 0 ? ' gstart' : ''), 'data-def': '1' });
      hoverTip(th, `<b>${esc(k)}</b> · ${esc(d[0])} · ${esc(d[1])}<br>${esc(d[2])}`);
      h2.append(th);
    });
    const tb = el('tbody');
    for (const r of rows) {
      const i = lvlAt(r.t_end);
      const lvl = i == null ? null : risk.level[i];
      const tr = el('tr', { class: lvl ? 'lvl' + lvl : null });
      tr.append(el('td.num', { text: r.t_end.toFixed(0) }),
        el('td.num', { text: i == null ? '—' : risk.risk[i].toFixed(3) }),
        el('td', lvl ? el('span.chip.lvl' + lvl, { text: LEVEL_NAMES[lvl], style: { padding: '2px 5px' } }) : el('span', { text: i == null ? '—' : 'none', style: { color: C.faint } })));
      for (const g of gnames) groups[g].forEach((k, j) => {
        const v = r[k];
        const td = el('td.num', { class: 'num' + (j === 0 ? ' gstart' : '') + (isNum(v) ? '' : ' null'), text: isNum(v) ? (+v.toPrecision(3)).toString() : '—' });
        if (k === 'hips_visible' && v === 0) { td.style.color = C.amber; td.title = 'Camera: hips not visible'; }
        tr.append(td);
      });
      tb.append(tr);
    }
    t.append(el('thead', g1, h2), tb);
    scroll.append(t);
    out.replaceChildren(wrap,
      el('p.note', { style: { marginTop: '8px' } }, '“—” marks a value that cannot be computed in that window (for example step time with fewer than two steps). ',
        risk ? `Risk and level come from the simulated rule in sim_${scenario}.json (illustrative thresholds: Monitor ${risk.thresholds.monitor}, Alert ${risk.thresholds.alert}, Act ${risk.thresholds.act}).` : ''));
  }
  await draw();
}
