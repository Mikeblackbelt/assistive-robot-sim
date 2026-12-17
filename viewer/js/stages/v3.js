// v3 results (pre-registered in config/train_v3.json, written by scripts/train_v3.py on the cluster).
// Shown inside stage 9 after the v2 section. Every value is read from viewer/data/real/v3/.
import { el, C, table, fmt, pct, isNum } from '../util.js';
import { BarPlot } from '../plot.js';
import { real, panel } from './common.js';

const ci = (a) => (Array.isArray(a) && isNum(a[0]) ? `[${pct(a[0], 0)}, ${pct(a[1], 0)}]` : '');
const small = (t) => el('span', { text: t, style: { color: C.muted, fontSize: '11.5px' } });
const two = (a, b) => el('span', { style: { display: 'inline-block', textAlign: 'right' } }, a, el('br'), small(b));

export async function v3Section(host) {
  const [r, v2] = await Promise.all([real('v3/results_v3.json'), real('v2/results_v2.json')]);
  host.append(el('h3', { text: 'v3: signed waist features for direction and the pre-impact trigger (pre-registered)', style: { fontSize: '15px', marginTop: '22px' } }));
  if (!r || r.label !== 'RECORDED') { host.append(el('div.pending', 'TBD: the v3 run has not finished (real/v3/results_v3.json).')); return; }
  host.append(el('p.note', el('b', 'What changed: '), 'the earlier models only saw orientation-free features (|a|, |ω|, how much the trunk tilted), which cannot say which way it moves. v3 adds signed features along each sensor axis. Every choice was made on the non-test participants; the test participants were scored once.'));

  const D = r.direction;
  const offs = D.offsets_s.map((o) => `${o >= 0 ? '+' : ''}${o.toFixed(1)}s`);
  const rows = Object.values(D.rows);
  const bp = new BarPlot(host, { label: 'RECORDED', title: 'Direction accuracy (forward / backward / lateral), SisFall test falls', height: 230, vLabel: 'accuracy', vFmt: (v) => pct(v, 0) });
  const col = { base: C.blue, 'base+signed': C.cyan, signed: C.violet };
  bp.set({ categories: offs.map((o) => (o === '+0.0s' ? 'at marker' : `${o.replace('-', '').replace('s', '')} s before`)), legend: true, valueLabels: false,
    series: [...rows.map((x) => ({ name: `${x.features}${x.chosen ? ' (chosen)' : ''}`, color: col[x.features] || C.amber, values: offs.map((o) => x.by_offset[o].accuracy) })),
      { name: 'always the most common direction', color: C.faint, values: offs.map((o) => rows[0].by_offset[o].majority_baseline_accuracy) }] });
  const at = D.at_trigger;
  if (at) host.append(el('p.note', { text: `At the moment the v3 pre-impact trigger fired (${at.n} test falls caught before the marker): ${pct(at.accuracy, 0)} correct ${ci(at.accuracy_ci95_participant_bootstrap)} (participant bootstrap), against ${pct(at.majority_baseline_accuracy, 0)} for always the most common direction. Lateral: precision ${pct(at.lateral_precision, 0)}, recall ${pct(at.lateral_recall, 0)}. Left vs right is not labelled in these datasets (TBD: team labels).` }));
  const U = r.umafall_direction && r.umafall_direction.by_offset;
  if (U) host.append(el('p.note', { text: `Within UMAFall (its own sensor axes, leave-one-participant-out): ${pct(U['-1.0s'].accuracy, 0)} one second before impact, ${pct(U['+0.0s'].accuracy, 0)} at the marker (most common direction: ${pct(U['-1.0s'].majority_baseline_accuracy, 0)}).` }));

  const P2 = v2 && v2.waist_preimpact, P3 = r.preimpact && r.preimpact.test;
  if (P3) {
    const prow = (name, p, how) => ({ name, how, ...p });
    host.append(panel('Pre-impact trigger: v2 vs v3', 'RECORDED', table('RECORDED', [
      { key: (x) => two(x.name, x.how), label: 'trigger (waist only)', cls: 'txt namecol' },
      { key: (x) => two(pct(x.pre_impact_fraction, 1), `${ci(x.pre_impact_ci95)} of ${x.n_falls}`), label: 'falls triggered before impact', num: true },
      { key: (x) => two(`${fmt(x.lead_s.median, 2)} s`, `IQR ${fmt(x.lead_s.q25, 2)}–${fmt(x.lead_s.q75, 2)} · n ${x.lead_s.n}`), label: 'head start', num: true },
      { key: (x) => pct(x.lead_at_least['0.2'], 1), label: '≥ 0.2 s early', num: true },
      { key: (x) => two(`${fmt(x.false_triggers_per_hour, 2)} / h`, `${x.false_triggers} in ${fmt(x.monitored_hours_ordinary, 2)} h`), label: 'false triggers', num: true },
    ], [prow('v2', P2, 'orientation-free features'), prow('v3', P3, `${r.preimpact.choice.features}, ${r.preimpact.choice.best_round} rounds`)].filter((x) => x.lead_s), { className: 'ablation' })));
  }
  const pf = r.performance;
  if (pf) host.append(el('p.note', { text: `Compute (${pf.hardware}): features ${fmt(pf.features_ms_per_window, 2)} ms, pre-impact score ${fmt(pf.preimpact_score_ms_per_window, 2)} ms, direction ${fmt(pf.direction_score_ms_per_window, 2)} ms per 1 s window; models ${fmt(pf.preimpact_model_kb, 0)} KB and ${fmt(pf.direction_model_kb, 0)} KB.` }));
}
