import { el, C, table, fmt, isNum } from '../util.js';
import { Plot, BarPlot } from '../plot.js';
import { sim, real, panel, stat, PENDING } from './common.js';

export const what = `
<p>One clock for everything: the sensor trace, the moment balance is visibly lost (the <strong>onset mark</strong>) and the moment the robot speaks (the <strong>cue</strong>). Following the proposal, a cue <strong>before</strong> the onset mark counts as early warning; a cue <strong>at or after</strong> it counts only as detection.</p>
<p>In the simulator the onset mark is defined by construction (first time the sideways lean passes a set angle). In recorded data no such human mark exists, so two proxies are shown and labelled as proxies.</p>
<p>The sideways fall adds the <strong>impact</strong>. The plot marks the pre-impact trigger, which gives the spoken cue and logs the predicted side, and the impact mark. In revision 3 the cushions were staged beside the chair before the rise, so nothing has to move inside this gap; it only has to be long enough for the cue.</p>`;

export const why = `
<p>“Prediction” only means something if the warning comes first. Showing cue and onset on one clock makes the claim checkable, and keeping the recorded proxies separate stops a detection result from being presented as early warning.</p>`;

function scenarioPlot(host, d, sc) {
  const dt = 1 / d.imu.rate_hz;
  const r = d.risk;
  const p = new Plot(host, { label: 'SIMULATED', title: { unsteady: 'Unsteady rise (recovers)', fall: 'Sideways fall', ordinary: 'Ordinary rise' }[d.scenario] || d.scenario, sub: 'waist IMU roll rate + sideways lean', height: 230, xLabel: 'time (s)', yLabel: 'roll rate (deg/s)', yMin: sc.r0, yMax: sc.r1, y2: { label: 'sideways lean (deg)', color: C.violet, min: sc.l0, max: sc.l1 } });
  p.line({ t0: d.imu.t0, dt, y: d.imu.gyro.map((g) => g[0]), color: C.cyan, name: `roll rate (IMU, ${d.imu.rate_hz} Hz)`, width: 1 });
  p.line({ x: r.t, y: r.lean_deg, color: C.violet, name: 'sideways lean (1 s updates)', y2: true, width: 1.6 });
  p.strip({ x: r.t, w: 1, align: 'end', values: r.level, color: (v) => [null, 'rgba(246,212,142,0.55)', C.amber, C.coral][v], height: 6, top: true });
  if (d.truth.onset_mark != null) p.vline({ x: d.truth.onset_mark, color: C.violet, dash: [4, 3], label: `onset mark ${fmt(d.truth.onset_mark, 2)} s` });
  if (r.cue_s != null) p.vline({ x: r.cue_s, color: C.coral, width: 2, label: `cue ${fmt(r.cue_s, 1)} s`, labelOffset: 16 });
  const L = d.robot && (d.robot.trigger || d.robot.launcher);
  if (L && isNum(L.trigger_s)) p.vline({ x: L.trigger_s, color: C.amber, width: 2, label: `pre-impact trigger ${fmt(L.trigger_s, 2)} s`, labelOffset: 32 });
  if (isNum(d.truth.impact_mark)) p.vline({ x: d.truth.impact_mark, color: C.text, dash: [4, 3], label: `impact mark ${fmt(d.truth.impact_mark, 2)} s`, labelOffset: 48 });
  if (r.naive_cue_s != null && d.scenario !== 'fall') p.vline({ x: r.naive_cue_s, color: C.amberPale, dash: [2, 3], label: `naive lean rule would prompt (${r.naive_cue_s} s)` });
  p.draw();
  let chip;
  if (r.timing) chip = el('span.timing-chip.' + r.timing, { text: `${r.timing.toUpperCase()}: cue ${fmt(Math.abs(r.lead_s), 2)} s ${r.timing === 'before' ? 'before' : r.timing === 'after' ? 'after' : 'at'} the onset mark` });
  else chip = el('span.timing-chip.none', { text: r.cue_s == null && d.truth.onset_mark == null ? 'no onset, no cue: quiet pass (correct)' : 'no classification' });
  const budget = L && isNum(L.trigger_s) && isNum(d.truth.impact_mark) ? el('span.timing-chip.none', { text: `trigger → impact: ${fmt(d.truth.impact_mark - L.trigger_s, 2)} s for the spoken cue (cushions already staged)` }) : null;
  return el('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', marginTop: '8px' } }, chip, budget,
    el('span.note', { text: d.truth.onset_rule ? `onset rule: ${d.truth.onset_rule}` : '' }));
}

export async function render(host) {
  const [o, u, f, res] = await Promise.all([sim('ordinary'), sim('unsteady'), sim('fall'), real('results.json')]);
  const g = el('div.grid2');
  host.append(g);
  // one scale for the two rises, so the quiet rise is not magnified; the fall gets its own scale
  const both = [o, u].filter(Boolean);
  const rr = both.flatMap((d) => d.imu.gyro.map((x) => x[0])).filter(isNum);
  const ll = both.flatMap((d) => d.risk.lean_deg).filter(isNum);
  const pad = (a, b) => [a - (b - a) * 0.06, b + (b - a) * 0.06];
  const [r0, r1] = pad(Math.min(...rr), Math.max(...rr));
  const [l0, l1] = pad(Math.min(0, ...ll), Math.max(...ll));
  for (const d of both) {
    const cell = el('div');
    g.append(cell);
    cell.append(scenarioPlot(cell, d, { r0, r1, l0, l1 }));
  }
  host.append(el('p.note', 'Both panels use the same axes, so the ordinary rise looks as quiet as it is.'));
  if (f) {
    const fr = f.imu.gyro.map((x) => x[0]).filter(isNum), fl = f.risk.lean_deg.filter(isNum);
    const [fr0, fr1] = pad(Math.min(...fr), Math.max(...fr));
    const [fl0, fl1] = pad(Math.min(0, ...fl), Math.max(...fl));
    const cell = el('div');
    host.append(cell);
    cell.append(scenarioPlot(cell, f, { r0: fr0, r1: fr1, l0: fl0, l1: fl1 }));
    host.append(el('p.note', 'Sideways fall (SIMULATED, own axes: the roll rate during the fall is much larger). The onset mark, impact mark and fall side are set by construction; the trigger thresholds were set before the run (stage 8).'));
  }
  host.append(el('p.note', 'SIMULATED, by construction: the unsteady scenario was built so that sway grows before the lean, so a cue before the mark is expected here and says nothing about real people. The level strip on top of each plot shows Monitor / Alert / Act.'));

  // recorded counterparts
  const rg = el('div.grid2');
  host.append(el('h3', { text: 'Recorded counterparts (proxies)', style: { fontSize: '15px' } }), rg);
  const ur = res && res.urfall;
  const up = panel('UR Fall: cue vs the “transition” label', ur ? 'RECORDED' : 'TBD');
  rg.append(up);
  if (ur) {
    const oti = ur.onset_to_impact;
    const ref = Object.values(ur.rows).map((r) => r.timing_reference).find(Boolean);
    if (oti && oti.finding) {
      up.append(el('div.finding', el('b', 'Label check: '), oti.finding));
      if (isNum(oti.transition_to_impact_median_s)) up.append(el('p.note', { style: { marginTop: '8px' }, text: `Transition label start to impact over ${oti.n} falls: median ${fmt(oti.transition_to_impact_median_s, 3)} s (range ${fmt(oti.transition_to_impact_min_s, 3)}–${fmt(oti.transition_to_impact_max_s, 3)} s); label length ${(oti.transition_frames_values || []).join(', ')} frames. Onset-to-impact measurable: ${oti.measurable ? 'yes' : 'no'}.` }));
    }
    up.append(el('p.note', el('span.proxy', 'proxy'), ' ', `Reference: ${ref || 'first “transition” frame'}. Plotted: label start − cue (positive = cue before the label start); this is not lead time, which stays TBD. Cross-validation is by sequence (same people may be in train and test).`));
    const names = Object.keys(ur.rows);
    const bp = new BarPlot(up, { label: 'RECORDED', title: 'Alerted falls: cue vs transition-label start (proxy)', height: 200, vLabel: 'falls' });
    bp.set({ categories: names, legend: true, valueLabels: true, series: [
      { name: 'before', color: C.mint, values: names.map((n) => ur.rows[n].timing_counts && ur.rows[n].timing_counts.before) },
      { name: 'at', color: C.slate, values: names.map((n) => ur.rows[n].timing_counts && ur.rows[n].timing_counts.at) },
      { name: 'after', color: C.amber, values: names.map((n) => ur.rows[n].timing_counts && ur.rows[n].timing_counts.after) }] });
    const leads = names.flatMap((n) => (ur.rows[n].timing || []).map((x) => x.lead_s)).filter(isNum);
    const lx0 = Math.min(0, ...leads), lx1 = Math.max(0, ...leads), lpad = Math.max(0.1, (lx1 - lx0) * 0.08);
    const sp = new Plot(up, { label: 'RECORDED', xMin: lx0 - lpad, xMax: lx1 + lpad, title: 'Cue vs transition-label start, per alerted fall', height: 150, xLabel: 'label start − cue (s), positive = cue before', yLabel: '', yMin: -0.5, yMax: names.length - 0.5, yTicks: names.map((_, k) => k), yFmt: (v) => names[v] || '', pad: { l: 130 } });
    names.forEach((n, k) => {
      const tm = ur.rows[n].timing || [];
      sp.scatter({ x: tm.map((x) => x.lead_s), y: tm.map(() => k), color: [C.blue, C.cyan, C.violet][k % 3], shape: 'tick', r: 3, name: n, legend: false });
    });
    sp.vline({ x: 0, color: C.muted, dash: [3, 3], label: 'transition label start (proxy)' });
    sp.draw();
  } else { up.append(el('div.pending', PENDING + ' (results.urfall)')); }

  const sp2 = panel('SisFall: cue minus impact marker', res ? 'RECORDED' : 'TBD');
  rg.append(sp2);
  sp2.append(el('p', el('span.proxy', 'proxy'), ' ', el('span.note', 'cue − automatic impact marker on fall trials: negative = cue before the largest jolt. The marker is near impact, not the start of the loss of balance, so a cue before it is not early warning in the proposal’s sense.')));
  const rows = res ? (res.ablation || []).filter((r) => r.status !== 'TBD' && r.cue_minus_impact_marker_s) : [];
  if (rows.length) {
    const qs = rows.flatMap((r) => [r.cue_minus_impact_marker_s.q25, r.cue_minus_impact_marker_s.q75, r.cue_minus_impact_marker_s.median]).filter(isNum);
    const qx0 = Math.min(0, ...qs), qx1 = Math.max(0, ...qs), qpad = Math.max(0.1, (qx1 - qx0) * 0.08);
    const p = new Plot(sp2, { label: 'RECORDED', xMin: qx0 - qpad, xMax: qx1 + qpad, title: 'Median and interquartile range', height: 150, xLabel: 'cue − impact marker (s)', yMin: -0.5, yMax: rows.length - 0.5, yTicks: rows.map((_, k) => k), yFmt: (v) => (rows[v] ? rows[v].id : ''), pad: { l: 130 } });
    rows.forEach((r, k) => {
      const c = r.cue_minus_impact_marker_s;
      if (isNum(c.q25) && isNum(c.q75)) p.line({ x: [c.q25, c.q75], y: [k, k], color: C.cyan, width: 5, alpha: 0.5 });
      if (isNum(c.median)) p.scatter({ x: [c.median], y: [k], color: C.cyan, r: 5, shape: 'diamond', name: r.id + ' median', legend: false });
    });
    p.vline({ x: 0, color: C.muted, dash: [3, 3], label: 'impact marker' });
    p.draw();
    sp2.append(table(null, [
      { key: 'name', label: 'model', cls: 'txt' },
      { key: (r) => r.cue_minus_impact_marker_s.n, label: 'n', num: true },
      { key: (r) => fmt(r.cue_minus_impact_marker_s.median, 2, { sign: true, unit: 's' }), label: 'median', num: true },
      { key: (r) => `${r.cue_minus_impact_marker_s.before} / ${r.cue_minus_impact_marker_s.at} / ${r.cue_minus_impact_marker_s.after}`, label: 'before / at / after', num: true },
    ], rows));
  } else {
    const p = new Plot(sp2, { label: 'TBD', title: 'Median and interquartile range', height: 150 });
    p.setPending(PENDING); p.draw();
  }
  host.append(el('div.stat-row', stat('lead time (proposal definition)', 'TBD', 'needs a human-marked first visible loss of balance: the team’s own onset labels of staged falls', 'TBD')));
}
