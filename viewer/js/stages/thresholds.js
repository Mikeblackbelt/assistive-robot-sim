import { el, C, table, fmt, isNum, kv } from '../util.js';
import { Plot } from '../plot.js';
import { real, panel, sim, PENDING } from './common.js';

export const what = `
<p>The model gives a score every second; three <strong>thresholds</strong> turn it into the robot's three response levels:</p>
<ul>
<li><strong>Monitor</strong>: score above the Monitor threshold → logged only;</li>
<li><strong>Alert</strong>: score above the Alert threshold on consecutive 1 s updates (sustained) → voice prompt and display cue;</li>
<li><strong>Act</strong>: score above the Act threshold <em>and</em> fast trunk motion → logged, and counts toward the caregiver rule (the base stays parked).</li>
</ul>
<p>Revision 2.1 adds a <strong>fast trigger</strong> for the cushion launcher. It is armed at Alert, then checks every IMU sample instead of waiting for the next 1 s update. Its thresholds (roll rate, hold time and camera sideways lean) are placeholders in this build and are listed below; the proposal chooses them on the validation group and locks them, like the warning thresholds.</p>
<p>Thresholds are tuned on the <strong>validation participants only</strong>: the Alert threshold is the lowest one whose false prompts per hour of everyday activity stay at or below a target.</p>`;

export const why = `
<p>Sensitivity and false alarms trade off along one dial. Choosing the dial on validation people, then scoring once on unseen test people, keeps the reported numbers honest. Every model row in the results uses the same false-alarm rule, so rows are compared at the same cost.</p>`;

const UNITS = { waist_threshold: 'peak |a| (g)', waist_gbm: 'model score (probability)' };

export async function render(host) {
  const [th, man, uns, res, fall] = await Promise.all([real('thresholds.json'), real('manifest.json'), sim('unsteady'), real('results.json'), sim('fall')]);
  const dec = (th && th.decision) || (man && man.config && man.config.decision) || null;
  const target = dec ? dec.fa_target_alert_per_hour : null;
  if (dec) {
    host.append(el('div', { style: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' } },
      el('span.chip.cyan', { text: `false-alarm target: ${fmt(target, 2)} Alert prompts per hour` }),
      dec.fa_target_is_placeholder ? el('span.proxy', 'PLACEHOLDER') : null,
      dec.fa_target_note ? el('span.note', { text: dec.fa_target_note }) : null));
    if (dec.choices_not_in_proposal) {
      host.append(el('div', { 'data-labeled': '1' }, el('p.note', el('span.proxy', 'PLACEHOLDER'), ' Design choices made by this build, not given by the proposal (config/train.json):'),
        el('ul', ...Object.entries(dec.choices_not_in_proposal).map(([k, v]) => el('li', el('code', { text: k }), ' — ', v)))));
    }
    const lc = fall && fall.robot.launcher && fall.robot.launcher.config;
    if (lc && lc.choices_not_in_proposal) {
      host.append(el('div', { 'data-labeled': '1' }, el('p.note', el('span.proxy', 'PLACEHOLDER'), ' Launcher fast trigger and timing, used only in the SIMULATED scenes (config/launcher.json). Set by hand before the scenarios were run, not tuned on them:'),
        el('ul', ...Object.entries(lc.choices_not_in_proposal).map(([k, v]) => el('li', el('code', { text: k }), ' — ', v)))));
    }
    const meas = res && Array.isArray(res.ablation) ? res.ablation.filter((r) => r.status !== 'TBD' && isNum(r.false_prompts_per_hour)) : [];
    if (meas.length && isNum(target)) host.append(el('p.note', 'Afterwards, on the unseen test participants, the same thresholds gave ',
      ...meas.map((r, i) => el('span', i ? '; ' : '', `${r.id} `, el('b', { text: `${fmt(r.false_prompts_per_hour, 2)} / h`, style: { color: r.false_prompts_per_hour > target ? C.amber : C.ok } }))),
      ` against the ${fmt(target, 2)} / h validation target (stage 9).`));
  }
  const g = el('div.grid2');
  host.append(g);
  const models = th ? Object.keys(th.curves || {}) : ['waist_threshold', 'waist_gbm'];
  if (!th) host.insertBefore(el('div.pending', PENDING + ' (real/thresholds.json)'), g);
  for (const m of models) {
    const curve = th ? th.curves[m] : null;
    const chosen = th && th.models ? th.models[m] : null;
    const p = new Plot(g, { label: th ? 'RECORDED' : 'TBD', title: `Validation tuning: ${m}`, height: 260, xLabel: 'threshold: ' + (UNITS[m] || 'score'), yLabel: 'false prompts / h (log)', yLog: true, y2: { label: 'sensitivity', color: C.mint, min: 0, max: 1.05 } });
    if (!curve || !curve.length) { p.setPending(PENDING); p.draw(); continue; }
    const x = curve.map((c) => c.thr);
    p.line({ x, y: curve.map((c) => c.monitor_fa_per_h), color: C.amberPale, name: 'Monitor episodes / h', dash: [4, 3], width: 1.2 });
    p.line({ x, y: curve.map((c) => c.alert_fa_per_h), color: C.amber, name: 'Alert prompts / h', width: 1.8 });
    p.line({ x, y: curve.map((c) => c.sens_fall), color: C.mint, name: 'sensitivity: falls', y2: true, width: 1.4 });
    if (curve.some((c) => isNum(c.sens_near_fall))) p.line({ x, y: curve.map((c) => c.sens_near_fall), color: C.cyan, name: 'sensitivity: near-falls', y2: true, width: 1.2, dash: [2, 2] });
    if (isNum(target) && target > 0) p.hline({ y: target, color: C.text, dash: [6, 4], label: `target ${target}/h${dec.fa_target_is_placeholder ? ' (PLACEHOLDER)' : ''}` });
    if (chosen) {
      p.vline({ x: chosen.monitor, color: C.amberPale, dash: [2, 3], label: 'Monitor' });
      p.vline({ x: chosen.alert, color: C.amber, label: 'Alert' });
      p.vline({ x: chosen.act, color: C.coral, label: 'Act' });
    }
    p.draw();
  }
  host.append(el('p.note', 'Zero false prompts cannot be drawn on a log axis; those points are left out of the curves. Each model has its own threshold scale (g for the threshold rule, probability for the trees), so the two panels are not on a shared axis.'));

  const tg = el('div.grid2');
  host.append(tg);
  const tp = panel('Chosen thresholds per model', th ? 'RECORDED' : 'TBD');
  tg.append(tp);
  if (th && th.models) {
    tp.append(table(null, [
      { key: 0, label: 'model', cls: 'txt' }, { key: 1, label: 'scale', cls: 'txt' },
      { key: (r) => r[2].monitor, label: 'Monitor', num: true, fmt: (v) => fmt(v, 4) },
      { key: (r) => r[2].alert, label: 'Alert', num: true, fmt: (v) => fmt(v, 4) },
      { key: (r) => r[2].act, label: 'Act', num: true, fmt: (v) => fmt(v, 4) },
    ], Object.entries(th.models).map(([m, v]) => [m, UNITS[m] || 'score', v])));
    const extra = [];
    if (isNum(th.instability_gyro_dps)) extra.push(['Act motion gate', `gyro_max ≥ ${fmt(th.instability_gyro_dps, 1)} deg/s (quantile of training everyday windows)`]);
    if (dec) {
      extra.push(['Alert sustain', `${dec.sustain_ticks} consecutive 1 s updates`]);
      extra.push(['Monitor rule', `lowest threshold with Monitor episodes ≤ ${dec.monitor_multiplier} × target`]);
      extra.push(['Act rule', `Alert-rate ≤ ${dec.act_multiplier} × target, and at or above Alert`]);
    }
    tp.append(el('div', { style: { marginTop: '10px' } }, kv(extra)));
  } else tp.append(el('div.pending', PENDING));
  if (uns) tp.append(el('p.note', { style: { marginTop: '8px' }, text: `For comparison, the simulated scenes use illustrative thresholds (Monitor ${uns.risk.thresholds.monitor}, Alert ${uns.risk.thresholds.alert}, Act ${uns.risk.thresholds.act}) on a hand-written rule: ${uns.risk.thresholds_note}.` }));

  const hp = panel('Gradient-boosting hyperparameters', man ? 'RECORDED' : 'TBD');
  tg.append(hp);
  const gbm = man && man.config && man.config.gbm;
  if (gbm) {
    hp.append(table(null, [{ key: 0, label: 'parameter' }, { key: 1, label: 'value', num: true }],
      Object.entries(gbm).map(([k, v]) => [k, String(v)])),
    el('p.note', { style: { marginTop: '8px' }, text: `From manifest.config.gbm (config hash ${man.config_hash}). Class weights are balanced; seed ${man.seed}.` }));
  } else hp.append(el('div.pending', PENDING + ' (real/manifest.json)'));
}
