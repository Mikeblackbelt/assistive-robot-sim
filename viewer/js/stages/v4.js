// v4 results (pre-registered in config/train_v4.json, written by scripts/train_v4.py on the cluster).
// Shown inside stage 9 after the UP-Fall section. Every value is read from viewer/data/real/v4/ (and the
// earlier result files it is compared with).
import { el, C, table, fmt, pct, isNum } from '../util.js';
import { BarPlot } from '../plot.js';
import { real, panel } from './common.js';

const ci = (a, d = 0) => (Array.isArray(a) && isNum(a[0]) ? `[${pct(a[0], d)}, ${pct(a[1], d)}]` : '');
const ci2 = (a) => (Array.isArray(a) && isNum(a[0]) ? `[${fmt(a[0], 2)}, ${fmt(a[1], 2)}]` : '');
const small = (t) => el('span', { text: t, style: { color: C.muted, fontSize: '11.5px' } });
const two = (a, b) => el('span', { style: { display: 'inline-block', textAlign: 'right' } }, a, el('br'), small(b));

export async function v4Section(host) {
  const [r, u, v3, up] = await Promise.all([real('v4/results_v4.json'), real('v4/results_v4_upfall.json'),
    real('v3/results_v3.json'), real('upfall/results_upfall.json')]);
  host.append(el('h3', { text: 'v4: context features, and fuller UP-Fall models with a pre-impact trigger (pre-registered)', style: { fontSize: '15px', marginTop: '22px' } }));
  if (!r || r.label !== 'RECORDED') { host.append(el('div.pending', 'TBD: the v4 run has not finished (real/v4/results_v4.json).')); return; }
  host.append(el('p.note', el('b', 'What changed: '), 'each window also sees how its features changed since the window one second earlier ("context"). On UP-Fall the waist rows gained the signed and pre-impact features and the cap on boosting rounds was raised (it had been reached), and a pre-impact trigger was trained as on SisFall. The v3 settings stayed in every grid; all choices were made without the test participants.'));

  const D = r.direction;
  const offs = D.offsets_s.map((o) => `${o >= 0 ? '+' : ''}${o.toFixed(1)}s`);
  const rows = Object.values(D.rows);
  const bp = new BarPlot(host, { label: 'RECORDED', title: 'Direction accuracy, SisFall test falls: v3 features vs v3 + context', height: 230, vLabel: 'accuracy', vFmt: (v) => pct(v, 0) });
  const col = { 'base+signed': C.cyan, 'base+signed+context': C.amber };
  bp.set({ categories: offs.map((o) => (o === '+0.0s' ? 'at marker' : `${o.replace('-', '').replace('s', '')} s before`)), legend: true, valueLabels: false,
    series: [...rows.map((x) => ({ name: `${x.features === 'base+signed' ? 'v3 features (base+signed)' : x.features}${x.chosen ? ' (chosen)' : ''}`, color: col[x.features] || C.violet, values: offs.map((o) => x.by_offset[o].accuracy) })),
      { name: 'always the most common direction', color: C.faint, values: offs.map((o) => rows[0].by_offset[o].majority_baseline_accuracy) }] });
  const at = D.at_trigger;
  if (at) host.append(el('p.note', { text: `At the moment the v4 pre-impact trigger fired (${at.n} test falls caught before the marker): ${pct(at.accuracy, 0)} correct ${ci(at.accuracy_ci95_participant_bootstrap)}, against ${pct(at.majority_baseline_accuracy, 0)} for always the most common direction; lateral precision ${pct(at.lateral_precision, 0)}, recall ${pct(at.lateral_recall, 0)}. The v4 trigger fires earlier and on more falls than v3's, so this is not the same set of moments as the v3 figure.` }));
  const U = r.umafall_direction && r.umafall_direction.by_offset;
  if (U) host.append(el('p.note', { text: `Within UMAFall (leave-one-participant-out, ${r.umafall_direction.features}): ${pct(U['-1.0s'].accuracy, 0)} one second before impact, ${pct(U['+0.0s'].accuracy, 0)} at the marker (most common direction: ${pct(U['-1.0s'].majority_baseline_accuracy, 0)}).` }));

  const P3 = v3 && v3.preimpact, P4 = r.preimpact;
  if (P4 && P4.test) {
    const prow = (name, p) => ({ name, how: `${p.choice.features}, ${p.choice.best_round} rounds`, oof: p.non_test_out_of_fold, ...p.test });
    host.append(panel('Pre-impact trigger, SisFall: v3 vs v4', 'RECORDED', table('RECORDED', [
      { key: (x) => two(x.name, x.how), label: 'trigger (waist only)', cls: 'txt namecol' },
      { key: (x) => two(pct(x.pre_impact_fraction, 1), `${ci(x.pre_impact_ci95, 1)} of ${x.n_falls}`), label: 'test falls triggered before impact', num: true },
      { key: (x) => two(`${fmt(x.lead_s.median, 2)} s`, `IQR ${fmt(x.lead_s.q25, 2)}–${fmt(x.lead_s.q75, 2)} · n ${x.lead_s.n}`), label: 'head start', num: true },
      { key: (x) => pct(x.lead_at_least['0.2'], 1), label: '≥ 0.2 s early', num: true },
      { key: (x) => two(`${fmt(x.false_triggers_per_hour, 2)} / h`, `${x.false_triggers} in ${fmt(x.monitored_hours_ordinary, 2)} h`), label: 'false triggers', num: true },
      { key: (x) => pct(x.near_fall_trigger_fraction, 0), label: 'near-falls triggered', num: true },
      { key: (x) => two(pct(x.oof.pre_impact_fraction, 1), `${fmt(x.oof.false_triggers_per_hour, 2)} / h`), label: 'non-test, out of fold', num: true },
    ], [P3 && P3.test ? prow('v3', P3) : null, prow('v4', P4)].filter(Boolean), { className: 'ablation' })));
  }

  if (!u || u.label !== 'RECORDED') { host.append(el('div.pending', 'TBD: the v4 UP-Fall run has not finished (real/v4/results_v4_upfall.json).')); return; }
  const A = u.alert_rows || {}, Q = u.preimpact_rows || {};
  const arow = (name, x, how) => (x ? { name, how, ...x } : null);
  host.append(panel('UP-Fall Alert rows: issue #3 rows vs v4 (leave-one-participant-out)', 'RECORDED', table('RECORDED', [
    { key: (x) => two(x.name, x.how), label: 'row', cls: 'txt namecol' },
    { key: (x) => two(pct(x.sensitivity_fall, 1), `${ci(x.sensitivity_fall_ci95, 1)} of ${x.n_falls}`), label: 'falls detected', num: true },
    { key: (x) => two(`${fmt(x.false_prompts_per_hour, 2)} / h`, ci2(x.false_prompts_per_hour_ci95)), label: 'false prompts', num: true },
    { key: (x) => fmt(x.auroc_window, 3), label: 'AUROC', num: true },
    { key: (x) => pct(x.share_of_all_falls_cued_before_impact_marker, 1), label: 'cued before impact', num: true },
  ], [arow('waist (issue #3)', up && up.rows.waist_gbm, 'orientation-free, cap 400'),
    arow('waist v4', A.waist_v4, '+ signed + pre-impact features, cap 2000'),
    arow('waist + camera (issue #3)', up && up.rows.waist_camera_gbm, 'orientation-free, cap 400'),
    arow('waist + camera v4', A.waist_camera_v4, '+ signed + pre-impact features, cap 2000')].filter(Boolean), { className: 'ablation' })));
  host.append(panel('UP-Fall pre-impact trigger (new in v4)', 'RECORDED', table('RECORDED', [
    { key: (x) => x.name, label: 'trigger', cls: 'txt namecol' },
    { key: (x) => two(pct(x.pre_impact_fraction, 1), `${ci(x.pre_impact_ci95, 1)} of ${x.n_falls}`), label: 'falls triggered before impact', num: true },
    { key: (x) => two(`${fmt(x.lead_s.median, 2)} s`, `IQR ${fmt(x.lead_s.q25, 2)}–${fmt(x.lead_s.q75, 2)} · n ${x.lead_s.n}`), label: 'head start', num: true },
    { key: (x) => two(`${fmt(x.false_triggers_per_hour, 2)} / h`, `${x.false_triggers} in ${fmt(x.everyday_window_hours, 2)} h`), label: 'false triggers', num: true },
    { key: (x) => `${x.by_fall_type.sideward.pre_impact} / ${x.by_fall_type.sideward.n}`, label: 'sideward falls before impact', num: true },
  ], [arow('waist', Q.waist), arow('waist + camera', Q.waist_camera)].filter(Boolean), { className: 'ablation' })));
  host.append(el('p.note', { text: 'Both UP-Fall changes (more features and a higher round cap) were made together, so their separate shares of the gain are not known. UP-Fall participants were scored before (issue #3); v4 was pre-registered to be reported whatever its result.' }));
}
