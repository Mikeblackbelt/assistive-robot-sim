// v5 results (pre-registered in config/train_v5.json, written by scripts/train_v5.py and scripts/train_v5_cnn.py on
// the cluster). Shown inside stage 9 after the v4 section. Every value is read from viewer/data/real/v5/.
import { el, C, table, fmt, pct, isNum } from '../util.js';
import { BarPlot } from '../plot.js';
import { real, panel } from './common.js';

const ci = (a, d = 1) => (Array.isArray(a) && isNum(a[0]) && isNum(a[1]) ? `[${pct(a[0], d)}, ${pct(a[1], d)}]` : '');
const pts = (v) => fmt(isNum(v) ? 100 * v : v, 1, { sign: true, unit: 'points' });
const small = (t) => el('span', { text: t, style: { color: C.muted, fontSize: '11.5px' } });
const two = (a, b) => el('span', { style: { display: 'inline-block', textAlign: 'right' } }, a, el('br'), small(b));
const left = (a, b) => el('span', { style: { display: 'inline-block' } }, a, el('br'), small(b));
const group = (g) => String(g).replace(/_/g, ' ');
/** Which earlier model a candidate id stands for (names only; every number comes from the results file). */
const ROLE = { A3: 'the v3 direction model', A4: 'the v4 direction model' };

function describe(id, c) {
  if (!c) return '';
  if (Array.isArray(c.average_of)) return `average of the class probabilities of ${c.average_of.join(' and ')}`;
  if (c.model) return String(c.model).replace(/^[A-Z]\d?:\s*/, '');
  const on = c.trained_on === 'off' ? 'trained on fixed times before impact' : c.trained_on === 'dense' ? 'trained on dense windows just before impact' : `trained on ${c.trained_on}`;
  return `gradient-boosted trees, ${c.features} features, ${on}${ROLE[id] ? ` (${ROLE[id]})` : ''}`;
}

export async function v5Section(host) {
  const r = await real('v5/results_v5.json');
  host.append(el('h3', { text: 'v5: fall direction measured where the deployed trigger fires (pre-registered)', style: { fontSize: '15px', marginTop: '22px' } }));
  if (!r || r.label !== 'RECORDED' || !r.test || !r.test.by_candidate) { host.append(el('div.pending', 'TBD: the v5 run has not finished (real/v5/results_v5.json).')); return; }
  const S = r.selection || {}, T = r.test, B = T.baselines || {};
  const ids = Object.keys(r.candidates || T.by_candidate).filter((k) => T.by_candidate[k]);
  const adopted = S.adopted;
  host.append(el('p.note', el('b', 'What changed: '), 'v4 and v3 had measured direction at different moments, so they could not be compared. v5 scores every direction model at the same moments: the windows that end when the deployed (v4) pre-impact trigger fires. Three new kinds of candidate join the v3 and v4 trees: trees trained on windows ending densely in the last moments before impact (B), a small 1D convolutional network on the raw waist signal (C), and an average of the network and trees (D).'));
  if (r.test_set_note) host.append(el('p.note', { text: r.test_set_note }));
  if (S.measure) host.append(el('p.note', { text: `Selection measure: ${S.measure}. Rule: ${S.adoption_rule || 'TBD'}` }));

  // ------------------------------------------------ candidates table
  const oof = S.out_of_fold || {}, OD = r.out_of_fold_detail || {};
  const rows = ids.map((id) => ({ id, name: `${id}${id === adopted ? ' (adopted)' : ''}${id === S.reference ? ' (reference)' : ''}`, how: describe(id, r.candidates && r.candidates[id]),
    oof: oof[id], t4: T.by_candidate[id].trig4, t3: T.by_candidate[id].trig3, _cls: null }));
  const base = (name, key, oofAcc) => ({ id: key, name, how: key === 'majority' ? 'predicts the most common direction in training' : 'predicts the most common direction of the fall\'s activity group (walking, getting up, ...)',
    oof: isNum(oofAcc) ? { accuracy: oofAcc } : null, t4: { accuracy: B.trig4 && B.trig4[key] }, t3: { accuracy: B.trig3 && B.trig3[key] }, _cls: 'tbd-row' });
  rows.push(base('always the most common direction', 'majority', null),
    base('activity only', 'activity_only', OD.trig4 && OD.trig4.activity_only_baseline));
  const nameCell = (x) => left(x.id === adopted ? el('b', { text: x.name }) : x.name, x.how);
  const accCell = (a) => (a && isNum(a.accuracy) ? two(pct(a.accuracy, 1), a.n ? `${ci(a.accuracy_ci95_participant_bootstrap)} · n ${a.n}` : '') : 'TBD');
  const tbl = table('RECORDED', [
    { key: nameCell, label: 'direction model', cls: 'txt namecol' },
    { key: (x) => (x.oof ? two(fmt(x.oof.log_loss, 3, { na: '—' }), `accuracy ${pct(x.oof.accuracy, 1)}`) : '—'), label: 'non-test, out of fold: log loss', num: true,
      def: 'Selection measure: multi-class log loss (lower is better) at the out-of-fold v4 trigger moments of the non-test participants; accuracy below it.' },
    { key: (x) => accCell(x.t4), label: 'test: at v4 trigger moments', num: true, def: 'Share of test falls caught before impact by the v4 trigger whose direction (forward / backward / lateral) is right, in the window ending when the trigger fires. Brackets: 95% participant bootstrap.' },
    { key: (x) => accCell(x.t3), label: 'test: at v3 trigger moments', num: true, def: 'The same, at the moments the v3 trigger fires (continuity with the v3 figure).' },
    { key: (x) => (x.t4 && isNum(x.t4.lateral_recall) ? two(pct(x.t4.lateral_recall, 0), `precision ${pct(x.t4.lateral_precision, 0)}`) : '—'), label: 'lateral recall (v4 moments)', num: true,
      def: 'Share of sideways test falls called lateral at the v4 trigger moments; precision below.' },
  ], rows, { className: 'ablation' });
  host.append(tbl);
  const ad = adopted && oof[adopted], refs = ['A3', 'A4'].filter((k) => oof[k]);
  if (ad && refs.length) {
    const best = S.reference && oof[S.reference] ? S.reference : refs.reduce((a, b) => ((oof[b].accuracy > oof[a].accuracy) ? b : a));
    host.append(el('p.note', { text: `Why ${adopted} is marked adopted: ${S.lowest_log_loss === adopted ? 'it had the lowest' : 'its'} out-of-fold log loss (${fmt(ad.log_loss, 3)}), and its out-of-fold accuracy (${pct(ad.accuracy, 1)}) was ${pts(ad.accuracy - oof[best].accuracy)} relative to the reference (${best}${ROLE[best] ? `, ${ROLE[best]}` : ''}: ${pct(oof[best].accuracy, 1)}). It need not be the top row on every test column: the test participants only report, they do not choose.` }));
  }

  // ------------------------------------------------ bar plot: all candidates at both trigger sets
  const bp = new BarPlot(host, { label: 'RECORDED', title: 'Direction accuracy on test falls, at the moments each trigger fires', height: 230, vLabel: 'accuracy', vFmt: (v) => pct(v, 0) });
  const cats = [...ids, 'activity only'];
  bp.set({ categories: cats.map((c) => (c === adopted ? `${c} (adopted)` : c)), legend: true, valueLabels: false,
    series: [
      { name: 'at v4 trigger moments', color: C.cyan, values: [...ids.map((id) => T.by_candidate[id].trig4 && T.by_candidate[id].trig4.accuracy), B.trig4 && B.trig4.activity_only] },
      { name: 'at v3 trigger moments', color: C.violet, values: [...ids.map((id) => T.by_candidate[id].trig3 && T.by_candidate[id].trig3.accuracy), B.trig3 && B.trig3.activity_only] }] });

  // ------------------------------------------------ paired difference, with an honest reading of each interval
  const P = T.paired_difference_at_v4_trigger || {};
  const pairs = Object.entries(P).filter(([, v]) => v && isNum(v.difference));
  if (pairs.length) {
    const read = (lo, hi) => (lo <= 0 && hi >= 0 ? 'the interval includes zero: not a significant difference' : lo > 0 ? 'the interval is above zero' : 'the interval is below zero');
    const pr = pairs.map(([k, v]) => {
      const [a, b] = k.split('-');
      const iv = v.ci95_participant_bootstrap || [];
      return { k, a, b, d: v.difference, lo: iv[0], hi: iv[1] };
    });
    const pp = panel('Paired difference at the v4 trigger moments (test participants)', 'RECORDED', table(null, [
      { key: (x) => left(`${x.a} − ${x.b}`, ROLE[x.b] ? `against ${ROLE[x.b]}` : ''), label: 'comparison', cls: 'txt namecol' },
      { key: (x) => pts(x.d), label: 'accuracy difference', num: true },
      { key: (x) => (isNum(x.lo) && isNum(x.hi) ? `[${pts(x.lo)}, ${pts(x.hi)}]` : 'TBD'), label: '95% interval (paired participant bootstrap)', num: true },
      { key: (x) => (isNum(x.lo) && isNum(x.hi) ? read(x.lo, x.hi) : 'TBD'), label: 'reading', cls: 'txt' },
    ], pr, { className: 'ablation' }));
    // the honest note: written from whether each interval crosses zero, not typed
    const v3p = pr.find((x) => x.b === 'A3'), v4p = pr.find((x) => x.b === 'A4');
    const parts = [];
    if (v3p && isNum(v3p.lo) && isNum(v3p.hi)) {
      parts.push(v3p.lo <= 0 && v3p.hi >= 0
        ? `Against the v3 model (A3) the gain of ${v3p.a} is ${pts(v3p.d)}, and its 95% interval includes zero: on these test participants it is not significant.`
        : `Against the v3 model (A3) the difference of ${v3p.a} is ${pts(v3p.d)}, and its 95% interval ${v3p.lo > 0 ? 'is above' : 'is below'} zero.`);
    }
    if (v4p && isNum(v4p.lo) && isNum(v4p.hi)) {
      parts.push(v4p.lo <= 0 && v4p.hi >= 0
        ? `Against the v4 model (A4) the interval also includes zero.`
        : `Against the v4 model (A4), which it replaces, the interval ${v4p.lo > 0 ? 'is above' : 'is below'} zero (${pts(v4p.d)}).`);
    }
    const np = adopted && T.by_candidate[adopted] && T.by_candidate[adopted].trig4 && T.by_candidate[adopted].trig4.n_participants;
    if (isNum(np)) parts.push(`The bootstrap resamples the ${np} test participants in this set, so these intervals are rough.`);
    if (parts.length) pp.append(el('p.note', { style: { marginTop: '8px' }, text: parts.join(' ') }));
    host.append(pp);
  }

  // ------------------------------------------------ baselines and activity groups (leakage check), adopted model
  const A = adopted && T.by_candidate[adopted];
  const g4 = A && A.trig4 && A.trig4.by_group;
  if (g4) {
    const gs = Object.keys(g4);
    const ab = (B.trig4 && B.trig4.activity_only_by_group) || {};
    const a3 = T.by_candidate.A3 && T.by_candidate.A3.trig4 && T.by_candidate.A3.trig4.by_group;
    const grid = el('div.grid2');
    host.append(grid);
    const gp = new BarPlot(grid, { label: 'RECORDED', title: `Direction accuracy by activity before the fall (${adopted}, v4 trigger moments)`, height: 240, vLabel: 'accuracy', vFmt: (v) => pct(v, 0) });
    gp.set({ categories: gs.map((g) => `${group(g)} (n ${g4[g].n})`), legend: true, valueLabels: false,
      series: [
        { name: `${adopted} (adopted)`, color: C.cyan, values: gs.map((g) => g4[g].accuracy) },
        ...(a3 && adopted !== 'A3' ? [{ name: 'A3 (v3 model)', color: C.violet, values: gs.map((g) => a3[g] && a3[g].accuracy) }] : []),
        { name: 'activity only', color: C.faint, values: gs.map((g) => ab[g]) }] });
    const gt = panel('Accuracy by activity group, against the activity-only baseline', 'RECORDED', table(null, [
      { key: (g) => group(g), label: 'activity before the fall', cls: 'txt' },
      { key: (g) => g4[g].n, label: 'n falls', num: true },
      { key: (g) => pct(g4[g].accuracy, 1), label: `${adopted}`, num: true },
      { key: (g) => pct(ab[g], 1), label: 'activity only', num: true },
      { key: (g) => (isNum(g4[g].accuracy) && isNum(ab[g]) ? pts(g4[g].accuracy - ab[g]) : 'TBD'), label: 'vs the baseline', num: true },
    ], gs, { className: 'ablation' }));
    const lo = gs.filter((g) => isNum(g4[g].accuracy)).sort((a, b) => g4[a].accuracy - g4[b].accuracy)[0];
    gt.append(el('p.note', { style: { marginTop: '8px' }, text: `Each SisFall fall type has one direction and one activity before it, so a model could score by recognising the activity. The activity-only baseline is what that alone gives: overall ${pct(B.trig4 && B.trig4.activity_only, 1)} at the v4 trigger moments, ${B.trig4 && isNum(B.trig4.activity_only) && B.trig4.activity_only === B.trig4.majority ? 'no better than' : 'against'} always guessing the most common direction (${pct(B.trig4 && B.trig4.majority, 1)}). ${lo ? `Lowest for ${adopted}: ${group(lo)} (${pct(g4[lo].accuracy, 1)} of ${g4[lo].n}).` : ''} Getting up is the chair rise this robot watches; the chair groups are small, so read them with their n.` }));
    grid.append(gt);
  }

  // ------------------------------------------------ earlier moment, compute cost, note
  const off = A && A.offsets && A.offsets['-1.0s'];
  if (off) host.append(el('p.note', { text: `One second before the impact marker, ${adopted} is right on ${pct(off.accuracy, 1)} of ${off.n} test falls (most common direction: ${pct(off.majority_baseline_accuracy, 1)})${A.trig4 && isNum(A.trig4.accuracy) && isNum(off.accuracy) && off.accuracy < A.trig4.accuracy ? `, against ${pct(A.trig4.accuracy, 1)} at the v4 trigger moments: direction is clearer at the moments the trigger actually fires` : ''}.` }));
  const net = r.candidates && r.candidates.C;
  const usesNet = adopted === 'C' || (r.candidates && r.candidates[adopted] && (r.candidates[adopted].average_of || []).includes('C'));
  if (net && usesNet) host.append(el('p.note', { text: `The network inside ${adopted}: ${net.parameters} parameters (${fmt(net.model_kb_float32, 0)} kB as 32-bit floats), ${fmt(net.score_ms_per_window_one_thread, 2)} ms per window on one CPU thread; epochs chosen by grouped cross-validation (best epoch ${net.best_epoch} of ${net.max_epochs}).` }));
  if (T.note) host.append(el('p.note', { text: `Note from the run: ${T.note}.` }));
}
