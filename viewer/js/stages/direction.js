// Fall-direction check (results.json "direction" and results.umafall.direction).
import { el, C, table, fmt, pct, isNum, badge } from '../util.js';
import { panel, PENDING } from './common.js';

const WIN = { '1s_before_impact_marker': '1 s before the impact marker', at_impact_marker: 'at the impact marker' };
const DATA = { sisfall_200hz: 'SisFall test participants, 200 Hz', sisfall_20hz: 'SisFall test participants, 20 Hz copy' };

/** Majority-class share computed from a confusion matrix (rows = true class). */
function majorityShare(cm) {
  const rows = cm.map((r) => r.reduce((a, b) => a + b, 0));
  const n = rows.reduce((a, b) => a + b, 0);
  return n ? Math.max(...rows) / n : null;
}

function confusion(cm, classes) {
  const max = Math.max(...cm.flat());
  const t = el('table', { style: { width: 'auto' } });
  t.append(el('thead', el('tr', el('th', 'true ↓ / predicted →'), ...classes.map((c) => el('th.num', { class: 'num', text: c })))));
  const tb = el('tbody');
  cm.forEach((row, i) => {
    const tr = el('tr', el('th', { text: classes[i], style: { position: 'static' } }));
    row.forEach((v, j) => {
      const a = max ? v / max : 0;
      tr.append(el('td.num', { class: 'num', text: String(v), style: { background: i === j ? `rgba(79,214,236,${0.08 + 0.4 * a})` : `rgba(243,181,74,${0.05 + 0.3 * a})`, color: C.text } }));
    });
    tb.append(tr);
  });
  t.append(tb);
  return t;
}

export function direction(res) {
  const d = res && res.direction;
  const p = panel('Fall direction (added for proposal revision 2, not yet confirmed; forward / backward / lateral from activity codes; left vs right TBD)', d ? 'RECORDED' : 'TBD');
  if (!d) { p.append(el('div.pending', PENDING + ' (results.direction)')); return p; }
  const rows = [];
  for (const [ds, byWin] of Object.entries(d)) {
    if (!byWin || typeof byWin !== 'object') continue;
    for (const [w, v] of Object.entries(byWin)) {
      if (!v || !Array.isArray(v.confusion)) continue;
      rows.push({ data: DATA[ds] || ds, win: WIN[w] || w, acc: v.accuracy, base: isNum(v.chance_majority) ? v.chance_majority : majorityShare(v.confusion), baseFrom: isNum(v.chance_majority) ? 'file' : 'computed', n: v.n_test, ntrain: v.n_train, cm: v.confusion, classes: v.classes });
    }
  }
  const ud = res.umafall && res.umafall.direction;
  if (ud && Array.isArray(ud.confusion)) rows.push({ data: 'UMAFall (other people and device)', win: ud.setting || '', acc: ud.accuracy, base: majorityShare(ud.confusion), baseFrom: 'computed', n: ud.n, cm: ud.confusion, classes: ud.classes });
  p.append(el('p.note', { text: 'A separate gradient-boosted model names the direction of a fall from one waist-IMU window per fall trial (ending 1 s before, or at, the impact marker). It is fitted on the training and validation participants’ falls and scored once on the test participants; the UMAFall row applies the SisFall 20 Hz model unchanged. Classes come from the datasets’ activity codes. The majority-class baseline is what always guessing the most common direction would score.' }));
  p.append(table(null, [
    { key: 'data', label: 'test set', cls: 'txt' },
    { key: 'win', label: 'window', cls: 'wrap' },
    { key: (r) => pct(r.acc, 1), label: 'accuracy', num: true },
    { key: (r) => pct(r.base, 1) + (r.baseFrom === 'computed' ? ' *' : ''), label: 'majority baseline', num: true },
    { key: (r) => (isNum(r.acc) && isNum(r.base) ? fmt((r.acc - r.base) * 100, 1, { sign: true }) + ' pts' : 'TBD'), label: 'above baseline', num: true },
    { key: (r) => (isNum(r.ntrain) ? `${r.n} (train ${r.ntrain})` : String(r.n)), label: 'falls tested', num: true },
  ], rows));
  if (rows.some((r) => r.baseFrom === 'computed')) p.append(el('p.note', '* computed here from the confusion matrix (largest true-class share); the file gives no baseline for this row.'));
  const host = el('div', { style: { display: 'flex', gap: '16px', alignItems: 'flex-start', flexWrap: 'wrap', marginTop: '10px' } });
  const sel = el('select', { 'aria-label': 'confusion matrix' }, rows.map((r, k) => el('option', { value: k, text: `${r.data} · ${r.win}` })));
  const cmBox = el('div.tbl-wrap', { 'data-labeled': '1', style: { flex: '0 0 auto' } });
  const show = () => {
    const r = rows[+sel.value];
    cmBox.replaceChildren(el('div.tbl-head', el('span.tbl-title', 'Confusion matrix'), badge('RECORDED')), el('div.tbl-scroll', confusion(r.cm, r.classes)));
  };
  sel.addEventListener('change', show);
  if (rows.length) { host.append(el('div', el('div.toolbar', el('span.lbl', 'matrix'), sel), cmBox)); show(); }
  host.append(el('p.note', { style: { flex: '1 1 260px', margin: 0 }, text: d.note || '' }));
  p.append(host);
  return p;
}
