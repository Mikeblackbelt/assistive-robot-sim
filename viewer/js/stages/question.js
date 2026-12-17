import { el, load, badge, C } from '../util.js';
import { Plot } from '../plot.js';
import { sim, panel, numIn, maskByHips } from './common.js';

export const what = `
<p><strong>The question:</strong> can a home assistive robot notice that a person is becoming unsteady, early enough to offer help, while staying quiet during ordinary movement? And (proposal revision 2.1) does that leave enough time to slide a floor cushion into the predicted landing zone before the person lands?</p>
<p>The robot scores a waist IMU and a depth camera every second; a frontal EEG headband and pressure insoles are candidates for a later comparison, and this walkthrough processes them too. When the score is high and sustained, the robot <strong>asks</strong> a short spoken question and <strong>arms</strong> a cushion launcher on the predicted side. A separate fast trigger, checked at sensor rate, decides whether to launch. The base stays parked and nothing ever touches the person (stage 10).</p>`;

export const why = `
<p>Falls are common in older adults, and most of what a sensor sees in a day is ordinary movement. A system that prompts on every chair rise would soon be ignored or switched off.</p>
<p>Precedent: family members and aides already walk beside seniors on stairs and steady them when needed. The robot is meant to be a quieter, always-available version of that person, and the community it serves (older adults living alone and their caregivers) decides how much it may do.</p>`;

export async function render(host) {
  const src = await load('sources.json');
  const top = el('div.grid2');
  // CDC stat (SOURCED)
  if (src && src.stat) {
    const s = src.stat;
    const m = /(\d+)\s+in\s+(\d+)/.exec(s.text) || [];
    const k = +m[1], n = +m[2];
    const people = el('div.people', { 'aria-hidden': 'true' });
    if (k && n && n <= 12) for (let i = 0; i < n; i++) people.append(el('i', { class: i < k ? 'on' : null }));
    top.append(panel('How common are falls?', 'SOURCED',
      el('div.cdc', el('div', el('div.figure', { text: m[0] || '' }), people),
        el('div', el('p', { text: s.text, style: { fontSize: '16px', color: C.text } }),
          el('p.note', { text: s.detail }),
          el('p.note', 'Source: ', el('a', { href: s.url, target: '_blank', rel: 'noopener', text: s.source }))))));
  } else top.append(panel('How common are falls?', 'TBD', el('p.note', 'sources.json not available')));

  // ordinary forward lean looks alarming to a sensor (SIMULATED)
  const [ord, mot] = await Promise.all([sim('ordinary'), load('sim_motion.json')]);
  const box = panel('An ordinary chair rise can look alarming', null);
  top.append(box);
  if (ord && mot) {
    const sc = mot.scenarios.ordinary;
    const thr = numIn(ord.risk.naive_rule);
    box.append(el('p.note', { style: { marginTop: '-2px' } },
      'Forward trunk lean during a normal chair rise. A naive rule (“', el('b', { text: ord.risk.naive_rule }), '”) fires on it, which would be a false prompt.'));
    const p = new Plot(box, { label: 'SIMULATED', height: 190, xLabel: 'time (s)', yLabel: 'deg', title: 'Ordinary rise: forward trunk lean (camera)' });
    p.line({ t0: sc.cam_t0, dt: 1 / sc.cam_rate_hz, y: maskByHips(sc.trunk_fwd_deg, ord.cam), color: C.cyan, name: 'forward lean (blank while hips are hidden)' });
    if (thr != null) p.hline({ y: thr, color: C.amberPale, label: `naive rule: ${thr} deg` });
    p.band({ x0: ord.truth.rise_start, x1: ord.truth.rise_end, color: 'rgba(79,214,236,0.07)', label: 'chair rise (truth)' });
    if (ord.risk.naive_cue_s != null) p.vline({ x: ord.risk.naive_cue_s, color: C.amber, dash: [4, 3], label: `naive rule fires at ${ord.risk.naive_cue_s} s` });
    p.draw();
    const peak = Math.max(...ord.risk.risk.filter((v) => v != null));
    box.append(el('p.note', { style: { marginTop: '8px' } },
      'The project’s rule ignores forward lean: its peak illustrative risk on this rise is ',
      el('b', { text: peak.toFixed(3) }), `, below the simulated Alert threshold of ${ord.risk.thresholds.alert}.`));
  }
  host.append(top);
}
