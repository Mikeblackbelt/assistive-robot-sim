// "Protection" card of the live sidebar: the plan of the chosen protection (staged carts, or the PROPOSED hip
// airbag belt / projectile cushion launch, neither built nor tested), its timing against the impact mark, its
// settings (sliders) and, for the chosen setting, the share of RECORDED held-out falls it would reach in time.
// Every value is read from the plan (viewer/js/live/protection.js), the scenario file and
// config/design_alternatives.json; the card head carries SIMULATED (the scene timing), the inputs carry
// PLACEHOLDER, the carts DESIGN and the coverage RECORDED + PLACEHOLDER.
import { el, badge } from '../util.js';
import { f } from './metrics.js';
import { RANGES } from './protection.js';

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const get = (o, ...p) => p.reduce((a, k) => (a == null ? undefined : a[k]), o);
const pct = (v) => (fin(v) ? (v * 100).toFixed(0) + '%' : '—');
const sgn = (v, d = 3) => (fin(v) ? (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d) + ' s' : '—');
export const MODE_NAMES = { carts: 'Staged carts', airbag: 'Hip airbag belt', projectile: 'Projectile launch' };

let uid = 0;
function slider(label, { min, max, step }, onInput) {
  const id = `prot-rng-${++uid}`;
  const input = el('input', { type: 'range', id, min, max, step });
  const out = el('output.prot-out', { for: id, 'aria-live': 'polite' });
  input.addEventListener('input', () => onInput(+input.value));
  return {
    node: el('div.prot-ctrl', el('label', { for: id, text: label }), input, out), input,
    set(v) { const s = String(v); if (input.value !== s) input.value = s; const t = f(v, 2, 's'); out.textContent = t; input.setAttribute('aria-valuetext', t); },
  };
}
function readout(label) {
  const v = el('b.v', { text: '—' });
  return { node: el('div.rd', el('span.k', label), v), set: (txt, cls) => { if (v.textContent !== txt) v.textContent = txt; v.className = 'v' + (cls ? ' ' + cls : ''); } };
}
const tag = (label, text) => el('span.prot-tag', badge(label), el('span', { text }));
function setText(n, txt) { if (n.textContent !== txt) n.textContent = txt; }

/**
 * Build the card. onSettings(partial) is called when a slider / toggle changes.
 * Returns { node, setPlan(plan, { alt, settings, d }), update(t) }.
 */
export function buildProtectionCard({ onSettings }) {
  const node = el('div.lcard.prot', { 'data-plot': '1', 'data-card': 'protection', role: 'group', 'aria-label': 'Protection (SIMULATED timing)' },
    el('div.lcard-head', el('h3', { text: 'Protection' }), el('div.plot-badge', badge('SIMULATED'))));
  const modeLine = el('div.prot-mode');
  const status = el('p.prot-status');
  // controls
  const inf = slider('inflation time', RANGES.inflation, (v) => onSettings({ inflationS: v }));
  const viaId = `prot-via-${++uid}`;
  const via = el('input', { type: 'checkbox', id: viaId });
  via.addEventListener('change', () => onSettings({ viaRobot: via.checked }));
  const viaNode = el('div.prot-check', via, el('label', { for: viaId, text: 'trigger through the robot (adds the Bluetooth latency)' }));
  const fl = slider('flight time', RANGES.flight, (v) => onSettings({ flightS: v }));
  const ctrls = el('div.prot-ctrls');
  const ctrlTag = el('div.prot-ctrl-tag');
  // timing
  const rTrig = readout('trigger'), rHead = readout('head start'), rStart = readout('starts'), rReady = readout('protective at'), rImpact = readout('impact mark');
  const rMargin = readout('margin'), rVerdict = readout('verdict'), rNow = readout('now');
  const bar = el('div.prot-bar', { 'aria-hidden': 'true' });
  const barWin = el('i.win'), barMech = el('i.mech'), barImp = el('i.imp'), barNow = el('i.now');
  bar.append(barWin, barMech, barImp, barNow);
  const barAxis = el('div.prot-bar-axis', { 'aria-hidden': 'true' });
  const targetLine = el('p.lcard-line.prot-target');
  const timing = el('div.prot-timing',
    el('div.rds.r4', rTrig.node, rHead.node, rStart.node, rReady.node), el('div.rds.r4', rImpact.node, rMargin.node, rVerdict.node, rNow.node), bar, barAxis, targetLine);
  // physics (projectile) / Bluetooth (airbag) / design (carts)
  const detail = el('div.prot-detail');
  // coverage of RECORDED held-out falls
  const cov = el('div.prot-cov');
  const foot = el('p.lcard-line.prot-foot');
  node.append(modeLine, status, ctrls, timing, detail, cov, foot);

  let plan = null, alt = null, d = null;

  function setPlan(p, ctx) {
    plan = p; alt = ctx.alt; d = ctx.d;
    const s = ctx.settings || {};
    const m = p.mode;
    node.dataset.mode = m;
    node.dataset.status = p.status;
    const v = p.status === 'ok' && fin(p.marginS) ? (p.inTime ? 'in-time' : 'late') : 'none';
    node.dataset.verdict = m === 'carts' ? (p.status === 'ok' ? 'staged' : 'none') : v;
    node.dataset.margin = fin(p.marginS) ? p.marginS.toFixed(4) : '';
    node.dataset.v0 = fin(get(p, 'projectile', 'v0')) ? p.projectile.v0.toFixed(4) : '';
    node.dataset.share = fin(get(p, 'coverage', 'share')) ? p.coverage.share.toFixed(4) : '';
    // mode line + label
    const A = alt && alt[m];
    modeLine.replaceChildren(el('b', { text: MODE_NAMES[m] }),
      m === 'carts' ? tag('DESIGN', 'revision 3, the primary design')
        : m === 'airbag' ? tag('PLACEHOLDER', 'Proposed · bench tests planned')
          : tag('PLACEHOLDER', 'Proposed · best case · bench tests planned'));
    // status sentence
    const stxt = {
      'no-trigger': 'No pre-impact trigger in this scenario: no trigger, nothing deploys.',
      'assist-off': 'Assist mode is off at the trigger time: ' + (m === 'airbag' ? 'the robot has disarmed the belt over Bluetooth, so' : 'the launcher is disarmed, so') + ' nothing deploys.',
      'no-config': 'config/design_alternatives.json is not available: TBD.',
      'no-target': 'The scenario has no simulated landing point: TBD.',
    }[p.status];
    setText(status, m === 'carts'
      ? (fin(get(p, 'carts', 'stagedS')) ? `Cushions staged at ${f(p.carts.stagedS, 1, 's')}${fin(p.carts.riseS) ? `, before the rise at ${f(p.carts.riseS, 1, 's')}` : ''}: nothing has to move at fall time.${p.status === 'no-trigger' ? ' No trigger in this scenario (the cue is not needed).' : ''}` : 'The carts are not staged in this run.')
      : stxt || (m === 'airbag'
        ? (p.airbag.viaRobot ? 'Shown here with the robot relaying the trigger over Bluetooth, to compare: the belt deciding on its own is faster.' : 'The belt runs the trigger itself and inflates both hip bags at once: no radio link in the way, and it protects either side.')
        : 'The robot fires the folded cushion from its front corner straight to the predicted landing point, where it opens flat.'));
    status.className = 'prot-status' + (stxt ? ' warn' : '');
    // controls
    ctrls.replaceChildren();
    if (m === 'airbag') {
      inf.set(s.inflationS); via.checked = !!s.viaRobot;
      const sw = (get(A, 'inflation_s_sweep') || []).filter(fin).map((x) => f(x, 2)).join(', ');
      setText(ctrlTag, `PLACEHOLDER inflation times (config sweep: ${sw || 'TBD'} s); Bluetooth latency ${f(get(A, 'bluetooth', 'latency_s'), 2, 's')} (SIMULATED, to be measured).`);
      ctrls.append(inf.node, viaNode, ctrlTag);
    } else if (m === 'projectile') {
      fl.set(s.flightS);
      setText(ctrlTag, `PLACEHOLDER: latch ${f(get(A, 'latch_s'), 2, 's')}, settle ${f(get(A, 'settle_s'), 2, 's')}, mass ${f(get(A, 'mass_kg'), 1, 'kg')}, drag Cd ${f(get(A, 'drag_cd'), 1)}, area ${f(get(A, 'frontal_area_m2'), 2, 'm²')}, launch height ${f(get(A, 'launch_height_m'), 2, 'm')}.`);
      ctrls.append(fl.node, ctrlTag);
    }
    ctrls.hidden = m === 'carts';
    // timing rows
    const ok = p.status === 'ok';
    rTrig.set(fin(p.triggerS) ? f(p.triggerS, 2, 's') : 'none');
    rImpact.set(fin(p.impactS) ? f(p.impactS, m === 'carts' ? 2 : 3, 's') : 'none');
    rHead.set(fin(p.headStart) ? f(p.headStart, 3, 's') : '—');
    if (m === 'carts') {
      rStart.set(fin(get(d, 'robot', 'staging', 'events', 'start_s')) ? f(d.robot.staging.events.start_s, 1, 's') : '—');
      rReady.set(fin(p.readyS) ? f(p.readyS, 1, 's') : '—');
    } else {
      rStart.set(ok ? f(p.startS, 3, 's') : '—');
      rReady.set(ok ? f(p.readyS, 3, 's') : '—');
    }
    rMargin.set(fin(p.marginS) && (ok || m === 'carts') ? sgn(p.marginS, m === 'carts' ? 1 : 3) : '—', fin(p.marginS) ? (p.marginS >= 0 ? 'good' : 'warn') : '');
    const verdict = m === 'carts' ? (fin(p.readyS) ? (fin(p.impactS) ? 'IN TIME' : 'staged') : '—') : ok && fin(p.marginS) ? (p.inTime ? 'IN TIME' : 'LATE: go faster') : ok ? 'no impact' : 'no deploy';
    rVerdict.set(verdict, /IN TIME/.test(verdict) ? 'good' : /LATE/.test(verdict) ? 'warn' : '');
    // the slowest setting that still makes it, from the head start (the target the bench tests aim for)
    let target = '';
    if (ok && fin(p.headStart) && m === 'airbag') {
      const mx = p.headStart - (p.airbag.viaRobot && fin(p.airbag.bleS) ? p.airbag.bleS : 0);
      target = p.inTime ? `Inflated ${f(p.marginS, 3, 's')} before the impact mark. Any inflation up to ${f(mx, 3, 's')} makes it in this simulated fall${p.airbag.viaRobot ? ' (through the robot)' : ' (on the belt)'}.`
        : `This setting needs an inflation of ${f(mx, 3, 's')} or less${p.airbag.viaRobot ? ' through the robot (or let the belt decide on its own)' : ''}: that is the target the bench tests will measure.`;
    } else if (ok && fin(p.headStart) && m === 'projectile') {
      const mx = p.headStart - p.projectile.latchS - p.projectile.settleS;
      target = p.inTime ? `In place ${f(p.marginS, 3, 's')} before the impact mark. Any flight time up to ${f(mx, 3, 's')} makes it in this simulated fall.`
        : `This setting needs a flight time of ${f(mx, 3, 's')} or less: that is the target the bench tests will measure.`;
    }
    setText(targetLine, target);
    targetLine.hidden = !target;
    targetLine.className = 'lcard-line prot-target' + (p.inTime === false ? ' warn' : ' good');
    // bar: window from the trigger to the impact mark (head start), the mechanism interval and the cursor
    const showBar = m !== 'carts' && ok && fin(p.triggerS);
    bar.hidden = barAxis.hidden = !showBar;
    if (showBar) {
      const t0 = p.triggerS - 0.03, t1 = Math.max(fin(p.impactS) ? p.impactS : p.readyS, p.readyS) + 0.04;
      const X = (t) => (((t - t0) / (t1 - t0)) * 100).toFixed(2) + '%';
      bar.dataset.t0 = String(t0); bar.dataset.t1 = String(t1);
      if (fin(p.impactS)) { barWin.hidden = barImp.hidden = false; barWin.style.left = X(p.triggerS); barWin.style.width = `calc(${X(p.impactS)} - ${X(p.triggerS)})`; barImp.style.left = X(p.impactS); } else barWin.hidden = barImp.hidden = true;
      barMech.style.left = X(p.startS); barMech.style.width = `calc(${X(p.readyS)} - ${X(p.startS)})`;
      barMech.className = 'mech ' + (p.inTime === false ? 'late' : 'ok');
      barAxis.replaceChildren(
        el('span', { style: { left: X(p.triggerS) }, text: 'trigger' }),
        fin(p.impactS) ? el('span', { style: { left: X(p.impactS) }, text: 'impact' }) : '');
    }
    // details
    detail.replaceChildren();
    if (m === 'projectile' && ok) {
      const P = p.projectile;
      const r = (k, val) => { const x = readout(k); x.set(val); return x.node; };
      detail.append(
        el('div.rds.r4', r('launch speed', f(P.v0, 1, 'm/s')), r('= km/h', f(P.v0 * 3.6, 0)), r('angle', f(P.angleDeg, 1, '°')), r('apex', f(P.apex, 2, 'm'))),
        el('div.rds.r4', r('launch energy', f(P.keLaunch, 0, 'J')), r('landing energy', f(P.keImpact, 0, 'J')), r('distance', f(P.dist, 2, 'm')), r('flight', f(P.flightS, 2, 's'))),
        el('p.lcard-line', { text: 'Best-case physics with air drag (scripts/alternatives_physics.py). The bench tests will measure launch speed, landing spot and landing energy with a weighted dummy.' }),
        el('details.prot-more', el('summary', { text: 'Best-case assumptions' }), el('ul', ...(get(A, 'best_case_assumptions') || []).map((x) => el('li', { text: x })))),
        el('details.prot-more', el('summary', { text: 'Planned bench tests (not done yet)' }), el('ul', ...(get(A, 'tests') || []).map((x) => el('li', { text: x })))));
    } else if (m === 'airbag') {
      const B = get(A, 'bluetooth') || {};
      detail.append(
        el('div.prot-bt',
          el('div', el('span.k', { text: `${B.link || 'Bluetooth'}: carries` }), el('ul', ...(B.carries || []).map((x) => el('li', { text: x })))),
          el('div', el('span.k', { text: 'never carries' }), el('b.never', { text: (B.never_carries || []).join(', ') || '—' }))),
        el('p.lcard-line', { text: `Trigger ${get(A, 'trigger_location') || 'on the belt'}. ${B.why_not_in_trigger_path || ''}` }),
        el('details.prot-more', el('summary', { text: 'Planned bench tests (not done yet)' }), el('ul', ...(get(A, 'tests') || []).map((x) => el('li', { text: x })))));
    } else if (m === 'carts') {
      detail.append(el('p.lcard-line', { text: 'DESIGN (config/design_r3.json): the carts move only while the person is seated, so no mechanism time is needed at fall time; the pre-impact trigger only gives the spoken cue.' }));
    }
    // coverage
    cov.replaceChildren();
    const C = p.coverage;
    if (C && fin(C.share)) {
      const mech = m === 'carts' ? 'no mechanism time at fall time' : `mechanism time ${f(p.tau, 2, 's')} from the trigger`;
      cov.append(
        el('div.prot-cov-row', el('span.prot-cov-k', { text: 'held-out falls reached in time' }), el('b.prot-cov-v', { text: (C.beyond ? '≤ ' : '') + pct(C.share) }),
          el('span.prot-cov-n', { text: fin(C.nFalls) ? `of ${C.nFalls} falls` : '' })),
        el('div.prot-cov-tags', tag('RECORDED', `head starts of the ${C.source || ''} trigger (SisFall, held out)`), tag('PLACEHOLDER', mech)),
        el('p.lcard-line', { text: m === 'carts'
          ? 'The share of falls the trigger catches before the impact mark at all (the ceiling for every option).'
          : `Share of held-out falls whose RECORDED head start is at least the ${mech}; the trigger catches ${pct(C.ceiling)} before the impact mark.` }));
    } else cov.append(el('p.lcard-line', { text: 'Coverage of the recorded falls: TBD (docs/design/r3_timing.json not available).' }));
    setText(foot, m === 'airbag' ? 'Proposed · bench tests planned (inflation time, dummy drops, Bluetooth link loss).'
      : m === 'projectile' ? 'Proposed · best-case simulation · bench tests planned, never toward a person.' : '');
    foot.hidden = m === 'carts';
  }

  function update(t) {
    if (!plan) return;
    const p = plan, m = p.mode, ok = p.status === 'ok';
    let now = '—', cls = '';
    if (m === 'airbag') {
      if (!ok) now = p.status === 'assist-off' ? 'disarmed' : 'armed, folded';
      else if (t < p.airbag.startS) now = 'folded';
      else if (t < p.airbag.fullS) { now = `inflating ${pct((t - p.airbag.startS) / (p.airbag.fullS - p.airbag.startS))}`; cls = 'warn'; }
      else { now = 'inflated'; cls = p.inTime ? 'good' : 'warn'; }
    } else if (m === 'projectile') {
      const P = p.projectile;
      if (!ok) now = p.status === 'assist-off' ? 'disarmed' : 'loaded';
      else if (t < P.launchS) now = t >= p.triggerS ? 'latch releasing' : 'loaded';
      else if (t < P.landS) { now = 'in flight'; cls = 'warn'; }
      else if (t < P.settledS) { now = 'landed, settling'; cls = 'warn'; }
      else { now = 'in place'; cls = p.inTime ? 'good' : 'warn'; }
    } else {
      const st = p.carts && p.carts.stagedS;
      now = fin(st) ? (t >= st ? 'in place' : 'staging') : '—';
    }
    rNow.set(now, cls);
    node.dataset.now = now;
    if (!bar.hidden) {
      const t0 = +bar.dataset.t0, t1 = +bar.dataset.t1;
      const u = (t - t0) / (t1 - t0);
      barNow.hidden = !(u >= 0 && u <= 1);
      if (!barNow.hidden) barNow.style.left = (u * 100).toFixed(2) + '%';
    }
  }

  return { node, setPlan, update };
}
