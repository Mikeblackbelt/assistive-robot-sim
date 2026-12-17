// v2 results (pre-registered in config/train_v2.json, written by scripts/train_v2.py on the cluster).
// Shown inside stage 9 after the baseline ablation table. Every value is read from viewer/data/real/v2/.
import { el, C, table, fmt, pct, isNum } from '../util.js';
import { Plot, BarPlot } from '../plot.js';
import { real, panel } from './common.js';

const ci = (a, f) => (Array.isArray(a) && isNum(a[0]) ? `[${f(a[0])}, ${f(a[1])}]` : '');
const p1 = (v) => pct(v, 1);
const small = (t) => el('span', { text: t, style: { color: C.muted, fontSize: '11.5px' } });
const two = (a, b) => el('span', { style: { display: 'inline-block', textAlign: 'right' } }, a, el('br'), small(b));

export async function v2Section(host) {
  const [v2, base, cv, res, thr] = await Promise.all([real('v2/results_v2.json'), real('v2/baseline_ci.json'), real('v2/cv_v2.json'), real('results.json'), real('v2/thresholds_v2.json')]);
  host.append(el('h3', { text: 'v2: improved models (pre-registered)', style: { fontSize: '15px', marginTop: '22px' } }));
  if (!v2) { host.append(el('div.pending', 'TBD: the v2 run has not finished (real/v2/results_v2.json).')); return; }
  host.append(el('p.note', el('b', 'How v2 was chosen: '), v2.test_set_note,
    ' The plan (config/train_v2.json) was committed before the run. The baseline rows above are unchanged.'));

  // ------------------------------------------------ Alert model: baseline vs v2
  const b = res && (res.ablation || []).find((r) => r.id === 'waist_gbm');
  const bci = base && base.rows && base.rows.waist_gbm;
  const a = v2.waist_gbm_v2;
  const rows = [];
  if (b) rows.push(Object.assign({ _name: 'Baseline (run 109755)', _how: 'thresholds from 8 validation participants; 600-round cap reached' }, b, bci || {}));
  rows.push(Object.assign({ _name: 'v2', _how: a.method }, a));
  const cueCell = (r) => {
    const c = r.cue_minus_impact_marker_s;
    return c && isNum(c.median) ? two(`${fmt(c.median, 2, { sign: true })} s`, `before ${c.before} / after ${c.after} of ${c.n}`) : 'TBD';
  };
  const tbl = table('RECORDED', [
    { key: (r) => two(r._name, r._how), label: 'Alert model (waist only)', cls: 'txt namecol' },
    { key: (r) => two(p1(r.sensitivity_fall), ci(r.sensitivity_fall_ci95, p1)), label: 'sens. falls [95% CI]', num: true },
    { key: (r) => two(p1(r.sensitivity_near_fall), ci(r.sensitivity_near_fall_ci95, p1)), label: 'sens. near-falls', num: true },
    { key: (r) => two(`${fmt(r.false_prompts_per_hour, 2)} / h`, `${ci(r.false_prompts_per_hour_ci95, (v) => fmt(v, 2))} · ${r.false_prompts} in ${fmt(r.monitored_hours_ordinary, 2)} h`), label: 'false prompts/h [95% CI]', num: true },
    { key: (r) => two(fmt(r.false_prompts_per_hour_young, 2, { na: 'n/a' }), `older ${fmt(r.false_prompts_per_hour_older, 2, { na: 'n/a' })}`), label: 'young · older /h', num: true },
    { key: cueCell, label: 'cue − impact marker', num: true, def: 'Median cue time minus the automatic impact marker on detected test falls (a proxy, not lead time).' },
    { key: (r) => fmt(r.auroc_window, 3), label: 'AUROC (win.)', num: true },
  ], rows, { className: 'ablation' });
  host.append(tbl);
  const oof = a.non_test_out_of_fold;
  host.append(el('p.note', { text: `Same windows, labels, 2-update sustain and ${fmt((res || {}).fa_target_alert_per_hour, 1)}/h target (PLACEHOLDER) as the baseline. ` +
    (oof ? `On the 29 non-test participants (out of fold, where the thresholds were set): ${fmt(oof.false_prompts_per_hour, 2)} false prompts / h, ${p1(oof.sensitivity_fall)} of falls. ` : '') +
    `Act gate: ${fmt(v2.instability_gyro_dps_v2, 0)} deg/s from older adults' everyday activity; test trials reaching Act: ` +
    (a.act_trials ? `${a.act_trials.fall} falls, ${a.act_trials.near_fall} near-falls, ${a.act_trials.ordinary} everyday.` : 'TBD.') }));

  // ------------------------------------------------ pre-impact detection (revision 2.1 time budget)
  const P = v2.waist_preimpact, R = v2.waist_tilt_rule;
  const leadCell = (r) => (r.lead_s && isNum(r.lead_s.median) ? two(`${fmt(r.lead_s.median, 2)} s`, `IQR ${fmt(r.lead_s.q25, 2)}–${fmt(r.lead_s.q75, 2)} · n ${r.lead_s.n}`) : 'none');
  const pt = table('RECORDED', [
    { key: (r) => two(r.name, r.method), label: 'trigger (waist only)', cls: 'txt namecol' },
    { key: (r) => two(p1(r.pre_impact_fraction), `${ci(r.pre_impact_ci95, p1)} of ${r.n_falls} falls`), label: 'falls triggered before impact [95% CI]', num: true, def: 'First trigger between 1 s before and the automatic impact marker.' },
    { key: leadCell, label: 'lead before marker', num: true, def: 'Impact marker minus trigger time, for falls triggered before it.' },
    { key: (r) => two(`${fmt(r.false_triggers_per_hour, 2)} / h`, `${ci(r.false_triggers_per_hour_ci95, (v) => fmt(v, 2))} · ${r.false_triggers} in ${fmt(r.monitored_hours_ordinary, 2)} h`), label: 'false triggers/h [95% CI]', num: true },
    { key: (r) => two(p1(r.near_fall_trigger_fraction), `early (>1 s before): ${p1(r.early_trigger_fraction)}`), label: 'near-falls triggered', num: true },
    { key: (r) => (r.lateral_falls ? two(p1(r.lateral_falls.pre_impact_fraction), `n ${r.lateral_falls.n} · median lead ${fmt(r.lateral_falls.lead_median_s, 2, { na: 'n/a' })} s`) : 'TBD'), label: 'lateral falls before impact', num: true },
  ], [P, R].filter(Boolean), { className: 'ablation' });
  host.append(panel('Pre-impact detection: the launcher’s recorded time budget', 'RECORDED',
    el('p.note', { text: `Revision 2.1 needs a trigger before the person lands. These two triggers run every ${fmt(P.hop_s, 1)} s on the waist IMU alone (no camera gate), with thresholds set out of fold on the non-test participants for the same placeholder target (${fmt((res || {}).fa_target_alert_per_hour, 1)} per hour), then scored on the test participants.` }),
    pt));
  if (thr && thr.preimpact && thr.preimpact.curve) {
    const pts = (c) => c.filter((q) => isNum(q.fa_per_h) && isNum(q.pre_impact) && q.fa_per_h <= 30).sort((u, w) => u.fa_per_h - w.fa_per_h);
    const a1 = pts(thr.preimpact.curve), a2 = thr.tilt_rule ? pts(thr.tilt_rule.curve) : [];
    const tp = new Plot(host, { label: 'RECORDED', title: 'What a head start costs', sub: '(non-test participants, out of fold: where thresholds are chosen)', height: 250,
      xLabel: 'false triggers per hour of everyday activity', yLabel: 'share of falls triggered before impact', xMin: 0, xMax: 30, yMin: 0, yMax: 1 });
    tp.line({ x: a1.map((q) => q.fa_per_h), y: a1.map((q) => q.pre_impact), color: C.cyan, name: 'pre-impact model', width: 2, step: true });
    if (a2.length) tp.line({ x: a2.map((q) => q.fa_per_h), y: a2.map((q) => q.pre_impact), color: C.amber, name: 'tilt-rate rule', width: 2, step: true });
    const tgt = res && res.fa_target_alert_per_hour;
    if (isNum(tgt)) tp.vline({ x: tgt, color: C.muted, dash: [4, 3], label: `target ${fmt(tgt, 1)}/h (PLACEHOLDER)` });
    tp.draw();
  }
  const xs = Object.keys(P.lead_at_least || {});
  const bp = new BarPlot(host, { label: 'RECORDED', title: 'Share of test falls triggered at least this long before the impact marker', height: 210, vLabel: 'share of falls', vFmt: (v) => pct(v, 0) });
  bp.set({ categories: xs.map((x) => `≥ ${x} s`), legend: true, valueLabels: true, valueFmt: (v) => pct(v, 1),
    series: [{ name: 'pre-impact model', color: C.cyan, values: xs.map((x) => P.lead_at_least[x]) },
      ...(R ? [{ name: 'tilt-rate rule', color: C.amber, values: xs.map((x) => R.lead_at_least[x]) }] : [])] });
  host.append(el('p.note', el('span.proxy', 'proxy'), ' ', `${v2.definitions.impact_marker}. SisFall's falls were performed by young adults onto mats, plus one older adult. A launch helps only if latch + deployment is shorter than the lead; both are still to be measured on the bench (stage 10).`));

  // ------------------------------------------------ model selection
  if (cv) {
    host.append(table('RECORDED', [
      { key: (g) => `${g.features}, lr ${g.learning_rate}`, label: 'Alert model candidate', cls: 'txt' },
      { key: (g) => fmt(g.cv_log_loss, 4), label: 'grouped-CV log loss', num: true },
      { key: (g) => `${g.best_round}${g.reached_cap ? ' (cap)' : ''}`, label: 'best round', num: true },
      { key: (g) => (cv.alert_choice && g.features === cv.alert_choice.features && g.learning_rate === cv.alert_choice.learning_rate ? 'chosen' : ''), label: '', num: true },
    ], cv.alert_grid || [], { caption: `Chosen on the 29 non-test participants (${(cv.folds || []).length} participant-grouped folds). Pre-impact model: ${cv.preimpact.best_round} rounds${cv.preimpact.reached_cap ? ' (cap reached)' : ''}.` }));
  }
}
