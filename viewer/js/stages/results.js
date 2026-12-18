import { el, C, table, fmt, pct, isNum, esc, badge } from '../util.js';
import { Plot, BarPlot } from '../plot.js';
import { real, panel, PENDING } from './common.js';
import { direction } from './direction.js';
import { v2Section } from './v2.js';
import { upfallSection } from './upfall.js';
import { v3Section } from './v3.js';
import { v4Section } from './v4.js';
import { v5Section } from './v5.js';

export const what = `
<p>The test participants are scored <strong>once</strong>, with thresholds fixed on validation. The <strong>ablation table</strong> adds one sensor at a time: waist threshold rule → waist model → + camera → + insoles → + EEG. An extra row (waist model with no new sensor) separates what the model adds from what a sensor adds.</p>
<p>Two smaller checks use other public data: <strong>UR Fall</strong> (waist accelerometer + depth camera) and <strong>UMAFall</strong> (a different waist sensor, people and protocol, models applied unchanged).</p>`;

export const why = `
<p><strong>Each signal must earn its place.</strong> A camera, insoles and an EEG headband all cost money, comfort and privacy; a sensor stays only if its row beats the row above it at the same false-alarm cost. Rows that need volunteer recordings stay <strong>TBD</strong> rather than being filled with guesses.</p>
<p>Sensitivity here means “an Alert at any time during the trial”, which includes alerts after the impact marker; true lead time needs a human-marked first visible loss of balance and is TBD.</p>`;

const sens = (v) => pct(v, 1);
/** Test false prompts per hour, per-group values, and the gap to the validation target. */
function fpCell(r, res) {
  const v = r.false_prompts_per_hour, tgt = res && res.fa_target_alert_per_hour;
  const over = isNum(v) && isNum(tgt) && v > tgt;
  return el('span', { style: { display: 'inline-block', textAlign: 'right' } },
    el('span', { text: fmt(v, 2), style: { color: over ? C.amber : null, fontWeight: over ? 600 : null } }),
    over ? el('span', { text: ` (${fmt(v / tgt, 1)}× target)`, style: { color: C.amber, fontSize: '11.5px' } }) : null, el('br'),
    el('span', { style: { color: C.muted, fontSize: '11.5px' }, text: `young ${fmt(r.false_prompts_per_hour_young, 2, { na: 'n/a' })} · older ${fmt(r.false_prompts_per_hour_older, 2, { na: 'n/a' })}` }));
}
function proxyCell(r) {
  const c = r.cue_minus_impact_marker_s;
  if (!c || !isNum(c.median)) return 'TBD';
  return el('span', { style: { display: 'inline-block', textAlign: 'right' } },
    `${fmt(c.median, 2, { sign: true })} s [${fmt(c.q25, 2, { sign: true })}, ${fmt(c.q75, 2, { sign: true })}]`, el('br'),
    el('span', { style: { color: C.muted, fontSize: '11.5px' }, text: `n ${c.n} · before ${c.before} / at ${c.at} / after ${c.after}` }));
}

export async function render(host) {
  const [res, curves, imp] = await Promise.all([real('results.json'), real('curves.json'), real('importance.json')]);
  // ------------------------------------------------ ablation
  const rows = res && Array.isArray(res.ablation) ? res.ablation : [
    { id: 'waist_threshold', name: 'Waist-only threshold', inputs: ['waist IMU'] }, { id: 'waist_gbm', name: 'Waist-only GBM (added row)', inputs: ['waist IMU'] },
    { id: 'waist_camera_gbm', name: 'Waist + camera (GBM)', inputs: ['waist IMU', 'depth camera'] }, { id: 'plus_insoles', name: '+ insoles', inputs: ['waist IMU', 'depth camera', 'insoles'] },
    { id: 'plus_eeg', name: '+ EEG', inputs: ['waist IMU', 'depth camera', 'insoles', 'EEG'] }].map((r) => Object.assign(r, { status: 'TBD', reason: PENDING }));
  if (!res) host.append(el('div.pending', PENDING + ' (real/results.json): every cell shows TBD.'));
  else host.append(el('p.note', { text: `Dataset: ${res.dataset}. Test participants: ${(res.test_participants || []).join(', ')}. ${res.same_fa_rule ? 'Same false-alarm rule for every row: ' + res.same_fa_rule + '.' : ''}` },
    res.fa_target_is_placeholder ? el('span', ' ', el('span.proxy', 'PLACEHOLDER'), ` target of ${res.fa_target_alert_per_hour} Alert prompts per hour.`) : null));
  const tbdTip = (r) => (r.status === 'TBD' ? `<b>TBD</b>: ${esc(r.reason || PENDING)}` : null);
  const m = (f) => (r) => (r.status === 'TBD' ? 'TBD' : f(r));
  const tbl = table(res ? 'RECORDED' : 'TBD', [
    { key: (r) => (r.status === 'TBD' ? el('span', r.name, el('br'), el('span', { text: r.reason || PENDING, style: { color: C.muted, fontSize: '11.5px', display: 'inline-block', maxWidth: '300px', whiteSpace: 'normal' } })) : r.name), label: 'model / sensors', cls: 'txt namecol', tip: (r) => `<b>${esc(r.name)}</b><br>inputs: ${esc((r.inputs || []).join(', '))}${r.method ? '<br>' + esc(r.method) : ''}` },
    { key: m((r) => sens(r.sensitivity_fall)), label: 'sens. falls', num: true, tip: tbdTip, def: 'Share of test fall trials with an Alert at any time in the trial.' },
    { key: m((r) => sens(r.sensitivity_near_fall)), label: 'sens. near-falls', num: true, tip: tbdTip, def: 'Share of D18 stumble trials with an Alert.' },
    { key: m((r) => pct(r.specificity_trial, 1)), label: 'spec. (trials)', num: true, tip: (r) => tbdTip(r) || `window-level specificity: ${pct(r.specificity_window, 2)}`, def: 'Trial-level: share of everyday-activity trials with no Alert. Hover a cell for window-level specificity.' },
    { key: m((r) => fpCell(r, res)), label: 'false prompts/h (young · older)', num: true, tip: (r) => tbdTip(r) || `${r.false_prompts} prompts over ${fmt(r.monitored_hours_ordinary, 2)} h of everyday activity; young ${fmt(r.false_prompts_per_hour_young, 2, { na: 'n/a' })}/h, older ${fmt(r.false_prompts_per_hour_older, 2, { na: 'n/a' })}/h`, def: 'Alert episodes during everyday-activity trials, per hour of those trials.' },
    { key: () => 'TBD', label: 'lead time', num: true, tip: () => 'TBD: needs a human-marked first visible loss of balance; no public recording has one.', def: 'Proposal metric: time from the cue to the first visible loss of balance.' },
    { key: m(proxyCell), label: 'cue − impact marker (proxy)', num: true, tip: tbdTip, def: 'Cue time minus the automatic impact marker on fall trials: median [IQR]. Negative = cue before the marker. A proxy, not lead time.' },
    { key: m((r) => fmt(r.auroc_window, 3)), label: 'AUROC (win.)', num: true, tip: tbdTip },
  ], rows.map((r) => Object.assign({ _cls: r.status === 'TBD' ? 'tbd-row' : null }, r)), { className: 'ablation' });
  tbl.dataset.qa = 'ablation';
  host.append(tbl);
  if (res) {
    const r0 = res.ablation.find((r) => r.n_trials);
    if (r0) host.append(el('p.note', { text: `Test trials: ${r0.n_trials.ordinary} everyday, ${r0.n_trials.near_fall} near-fall, ${r0.n_trials.fall} fall (${fmt(r0.monitored_hours_ordinary, 2)} h of everyday activity). Young / older = false prompts per hour on young (SA) and older (SE) test participants. Hover headers for definitions and TBD cells for the reason.` }));
    // the false-alarm gap: validation target vs test result, for every measured row
    const meas = res.ablation.filter((r) => r.status !== 'TBD' && isNum(r.false_prompts_per_hour));
    const tgt = res.fa_target_alert_per_hour;
    if (meas.length && isNum(tgt)) {
      const gp = panel('False prompts: validation target vs test result', 'RECORDED');
      gp.append(el('p.note', { text: `Thresholds were set so validation participants stayed at or below ${tgt} Alert prompt per hour${res.fa_target_is_placeholder ? ' (a PLACEHOLDER target)' : ''}. On the unseen test participants the rate is:` }));
      const row = el('div.stat-row');
      row.append(el('div.stat', el('div.k', 'validation target'), el('div.v', { text: `${fmt(tgt, 2)} / h` }), el('div.d', { text: res.fa_target_is_placeholder ? 'PLACEHOLDER: the team must set it' : '' })));
      for (const r of meas) {
        const over = r.false_prompts_per_hour > tgt;
        row.append(el('div.stat', { style: over ? { borderColor: 'rgba(243,181,74,.55)' } : null },
          el('div.k', { text: `test: ${r.name}` }),
          el('div.v', { text: `${fmt(r.false_prompts_per_hour, 2)} / h`, style: { color: over ? C.amber : C.ok } }),
          el('div.d', { text: over ? `${fmt(r.false_prompts_per_hour / tgt, 1)}× the target: ${r.false_prompts} prompts in ${fmt(r.monitored_hours_ordinary, 2)} h of everyday activity` : `at or below the target (${r.false_prompts} prompts in ${fmt(r.monitored_hours_ordinary, 2)} h)` })));
      }
      gp.append(row);
      gp.append(el('p.note', { style: { marginTop: '8px' } }, 'A threshold tuned on a few validation people does not hold its false-alarm rate on new people: the gap is reported, not tuned away on the test set.'));
      host.append(gp);
    }
  }

  await v2Section(host);
  await v3Section(host);
  await upfallSection(host);
  await v4Section(host);
  await v5Section(host);

  // ------------------------------------------------ ROC / PR
  const g = el('div.grid2');
  host.append(g);
  const colors = { waist_threshold: C.blue, waist_gbm: C.cyan };
  const roc = new Plot(g, { label: curves ? 'RECORDED' : 'TBD', title: 'ROC: test windows', height: 250, xLabel: 'false-positive rate', yLabel: 'true-positive rate', xMin: 0, xMax: 1, yMin: 0, yMax: 1 });
  const pr = new Plot(g, { label: curves ? 'RECORDED' : 'TBD', title: 'Precision-recall: test windows', height: 250, xLabel: 'recall', yLabel: 'precision', xMin: 0, xMax: 1, yMin: 0, yMax: 1 });
  if (curves) {
    roc.line({ x: [0, 1], y: [0, 1], color: C.faint, dash: [3, 4], hover: false });
    let prev = null;
    for (const [k, c] of Object.entries(curves)) {
      roc.line({ x: c.fpr, y: c.tpr, color: colors[k] || C.violet, name: `${k} (AUROC ${fmt(c.auroc, 3)})`, width: 1.8 });
      pr.line({ x: c.recall, y: c.precision, color: colors[k] || C.violet, name: k, width: 1.8 });
      prev = c.prevalence;
    }
    if (isNum(prev)) pr.hline({ y: prev, color: C.muted, label: `prevalence ${fmt(prev, 3)} (chance)` });
  } else { roc.setPending(PENDING); pr.setPending(PENDING); }
  roc.draw(); pr.draw();

  // ------------------------------------------------ UR Fall + UMAFall
  const cards = el('div.grid2');
  host.append(cards);
  const ur = res && res.urfall;
  const uc = panel('UR Fall: waist + depth camera', ur ? 'RECORDED' : 'TBD');
  cards.append(uc);
  if (ur) {
    uc.append(el('p.note', { text: `${ur.n_fall} falls and ${ur.n_ordinary} everyday sequences. Sequence-level cross-validation (5 folds, set in train.py): participant IDs are not published, so the same people may appear in training and test folds (participant overlap possible). A sequence is scored only if it holds at least one 2 s window with both sensors; unscored falls count as missed.` }));
    const ref = Object.values(ur.rows).map((r) => r.timing_reference).find(Boolean);
    uc.append(el('p.note', el('span.proxy', 'proxy'), ' ', `Timing reference: ${ref || 'the dataset’s first “transition” frame'}. It is not an onset mark (see stage 11).`));
    uc.append(table(null, [
      { key: 0, label: 'model', cls: 'txt' },
      { key: (r) => sens(r[1].sensitivity_fall) + (r[1].n_fall_scored != null ? ` (${r[1].n_fall_total - r[1].n_fall_scored} unscored = missed)` : ''), label: 'sens. (all falls)', num: true },
      { key: (r) => r[1].n_fall_scored != null ? `${r[1].n_fall_scored} / ${r[1].n_fall_total}` : 'TBD', label: 'falls scored', num: true },
      { key: (r) => pct(r[1].specificity_trial, 1), label: 'spec. (scored seqs)', num: true },
      { key: (r) => `${r[1].false_prompts} in ${fmt(r[1].ordinary_minutes, 1)} min`, label: 'false prompts', num: true },
      { key: (r) => fmt(r[1].auroc_window_oof, 3), label: 'AUROC (oof)', num: true },
      { key: (r) => r[1].timing_counts ? `${r[1].timing_counts.before} / ${r[1].timing_counts.at} / ${r[1].timing_counts.after}` : 'TBD', label: 'vs transition label: before / at / after', num: true },
      { key: (r) => fmt(r[1].lead_s_median_before, 2, { na: '—', unit: 's' }), label: 'median label start − cue (cues before only)', num: true },
    ], Object.entries(ur.rows)));
  } else uc.append(el('div.pending', PENDING));
  const um = res && res.umafall;
  const mc = panel('UMAFall: cross-dataset check', um ? 'RECORDED' : 'TBD');
  cards.append(mc);
  if (um) {
    mc.append(el('p.note', { text: `${um.n_trials} trials from ${um.n_subjects} people, waist sensor at about ${fmt(um.rate_hz, 0)} Hz. Models trained on SisFall's 20 Hz copy (training participants) and thresholds from SisFall validation, applied unchanged. UMAFall has no near-fall class.` }));
    mc.append(table(null, [
      { key: 0, label: 'model', cls: 'txt' },
      { key: (r) => sens(r[1].sensitivity_fall), label: 'sens. (falls)', num: true },
      { key: (r) => pct(r[1].sensitivity_near_fall, 1, 'n/a'), label: 'sens. (near)', num: true },
      { key: (r) => pct(r[1].specificity_trial, 1), label: 'spec.', num: true },
      { key: (r) => fmt(r[1].false_prompts_per_hour, 2), label: 'FP / h', num: true },
      { key: (r) => fmt(r[1].auroc_window, 3), label: 'AUROC', num: true },
    ], Object.entries(um.rows)));
  } else mc.append(el('div.pending', res ? 'UMAFall was not available in this run (results.umafall is empty): TBD' : PENDING));

  // ------------------------------------------------ fall direction
  host.append(direction(res));

  // ------------------------------------------------ importance + 20 Hz
  const ig = el('div.grid2');
  host.append(ig);
  if (Array.isArray(imp) && imp.length) {
    const top = imp.slice(0, 12);
    const bp = new BarPlot(ig, { label: 'RECORDED', pad: { r: 56, b: 40 }, title: 'Permutation importance (validation participants)', sub: 'drop in AUROC when a feature is shuffled', height: 300, vLabel: 'AUROC drop' });
    bp.set({ horizontal: true, categories: top.map((d) => d.feature), series: [{ name: 'importance', color: C.cyan, values: top.map((d) => d.mean), errors: top.map((d) => d.std) }], valueLabels: true, valueFmt: (v) => v.toPrecision(2) });
  } else {
    const bp = new BarPlot(ig, { label: 'TBD', title: 'Permutation importance', height: 300 });
    bp.setPending(PENDING); bp.set({ categories: ['TBD'], series: [{ name: 'importance', color: C.cyan, values: [null] }] });
  }
  const s20 = res && res.sisfall_20hz;
  const p20 = panel('SisFall at 20 Hz (decimated copy for UMAFall)', s20 ? 'RECORDED' : 'TBD');
  ig.append(p20);
  if (s20) {
    p20.append(table(null, [
      { key: 0, label: 'model', cls: 'txt' },
      { key: (r) => sens(r[1].sensitivity_fall), label: 'sens. falls', num: true },
      { key: (r) => sens(r[1].sensitivity_near_fall), label: 'sens. near-falls', num: true },
      { key: (r) => pct(r[1].specificity_trial, 1), label: 'spec.', num: true },
      { key: (r) => fmt(r[1].false_prompts_per_hour, 2), label: 'FP / h', num: true },
      { key: (r) => fmt(r[1].auroc_window, 3), label: 'AUROC', num: true },
    ], Object.entries(s20.rows)), el('p.note', { style: { marginTop: '8px' }, text: `Best round at 20 Hz: ${s20.best_round}. Shows how much the lower rate alone costs before the cross-dataset check.` }));
  } else p20.append(el('div.pending', PENDING));
}
