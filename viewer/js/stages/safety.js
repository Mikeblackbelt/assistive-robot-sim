import { el, C, badge, fmt, isNum } from '../util.js';
import { sim, panel, checks } from './common.js';

export const what = `
<ul>
<li><strong>On-device lock:</strong> raw camera video and raw EEG never leave the robot. Only derived features and alerts do.</li>
<li><strong>Assist mode:</strong> every action needs the user-set assist mode, and the display always shows its state. With it off, the launcher stays disarmed <em>in hardware</em>.</li>
<li><strong>Hardware interlocks:</strong> the e-stop and the assist-mode switch both cut power to the launcher's latch, in series, independent of the software. The e-stop also cuts motor power.</li>
<li><strong>Base parked:</strong> drive motors disabled in this build; the robot carries no one's weight, and the launcher acts only on the floor beside the person, never on the person.</li>
<li><strong>Low-energy launcher:</strong> sealed, low-pressure, pre-inflated cushions on a spring sled that travels at floor level, below knee height. No gas inflators, no pyrotechnics.</li>
<li><strong>Landing-zone check:</strong> the depth camera must see clear floor in the sled path before a launch; forward and backward falls get the spoken cue only.</li>
<li><strong>No human trials in this project:</strong> launcher tests use a weighted dummy, a drop rig and an empty floor, with no person near the launcher. Every launch is logged, the cushion repacked by hand and the sled inspected. The adult sponsor reviews the launcher and drop rig first.</li>
<li><strong>Trip hazard:</strong> a deployed cushion is bright and is retrieved after each test; any future in-home use needs its own review.</li>
<li><strong>Encrypted storage</strong> for features and logs, and a <strong>delete-my-data</strong> control.</li>
<li><strong>Caregiver message</strong> when the user presses Help (in the full design also after a detected fall or more than 60 s at Act): the time and a check-in request, nothing else.</li>
<li><strong>Future studies</strong> with older adults begin only after the applicable review and participant consent. The <strong>support arm</strong> remains future work.</li>
</ul>`;

export const why = `
<p>The people this robot serves are the ones most hurt by a machine that moves at the wrong moment or leaks what it sees. Each rule removes one way the project could do harm, and each is visible in the demo rather than promised in a document.</p>`;

export async function render(host) {
  const [u, f] = await Promise.all([sim('unsteady'), sim('fall')]);
  // data flow / on-device lock
  const flow = panel('On-device lock: what leaves the robot', 'DESIGN',
    el('div.flow',
      el('div.node', el('b', 'SENSORS'), 'depth camera video · raw EEG · IMU · insoles'),
      el('div.arrow', '→'),
      el('div.node.lock', el('b', 'ON THE ROBOT (locked)'), 'filtering, features, risk score; raw video and raw EEG are processed here and never stored off-device'),
      el('div.arrow', '→'),
      el('div.node', el('b', 'MAY LEAVE'), 'derived features · alerts · caregiver check-in (time only)')));
  host.append(flow);

  const g = el('div.grid3');
  host.append(g);
  // assist mode + motion facts from the data
  const am = u ? u.robot.assist_mode : [];
  const sp = u ? u.robot.base_speed_mps : [];
  g.append(panel('Assist mode and motion (demo data)', 'SIMULATED',
    el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' } },
      el('span.assist', { class: u && am.every((v) => v === 1) ? 'assist' : 'assist off', text: u ? `ASSIST MODE: ${am.every((v) => v === 1) ? 'ON in every update' : 'not on in every update'}` : 'ASSIST MODE: TBD' }), el('span.chip.cyan', { text: `base speed max ${u ? Math.max(...sp).toFixed(2) : 'TBD'} m/s` })),
    el('p.note', { text: u ? `Assist mode on in ${am.filter((v) => v === 1).length} of ${am.length} updates of the unsteady scene; support arm: ${u.robot.arm}.` : 'TBD' })));
  // e-stop
  g.append(panel('Hardware e-stop', 'DESIGN',
    el('div', { style: { display: 'flex', gap: '16px', alignItems: 'center' } },
      el('div.estop', { role: 'img', 'aria-label': 'Emergency stop button' }, 'STOP'),
      el('p.note', { style: { margin: 0 } }, 'A physical button that cuts motor power in hardware. It works even if the software has crashed. The only red on this page.'))));
  // caregiver card
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0'), mm = String(now.getMinutes()).padStart(2, '0');
  g.append(panel('Caregiver message (example)', 'DEMO',
    el('div.card-phone',
      el('div.note', 'Caregiver app'),
      el('div.time', { text: `${hh}:${mm}` }),
      el('div.msg', 'Check-in requested'),
      el('div.no', 'No video or EEG sent'))));
  host.append(el('p.note', 'The caregiver card shows only the time and a check-in request; the time here is this computer’s clock, as an example.'));

  // launcher interlocks, read from the simulated fall
  if (f && f.robot.launcher) {
    const L = f.robot.launcher, msg = f.robot.caregiver_message;
    const late = isNum(L.margin_s) && L.margin_s < 0;
    host.append(panel('Cushion launcher: interlocks in the simulated fall', 'SIMULATED',
      el('ul',
        el('li', `Launcher armed only at Alert with assist mode on: first armed at ${fmt(L.armed_s, 1, { unit: 's' })}; fast trigger at ${fmt(L.trigger_s, 2, { unit: 's' })} on the ${L.side} side.`),
        el('li', 'Same fall with assist mode off, or with an object in the landing zone: no launch (checks below).'),
        el('li', `Caregiver flag after the detected fall at ${fmt(f.robot.fall_detected_s, 1, { unit: 's' })} — ${f.robot.fall_detected_rule}. Message fields: ${msg ? msg.fields.join(' + ') : 'TBD'}; never sent: ${msg ? msg.excluded.join(', ') : 'TBD'}.`),
        late ? el('li', el('b', 'Finding: '), `with the placeholder latch and deployment times, the cushion is in place ${fmt(-L.margin_s, 2)} s after the impact mark. A late sled could reach a person already on the floor, so the design needs a rule for a launch that cannot arrive in time (TBD).`) : null),
      await checks((c) => /launch|landing|cushion path|sled|caregiver/.test(c))));
  }

  // delete-my-data demo
  const demoItems = ['feature windows', 'alert log', 'account settings'];
  const list = el('div.demo-data');
  const status = el('p.note', { role: 'status', 'aria-live': 'polite' });
  const fill = () => {
    list.replaceChildren(...demoItems.map((d) => el('div.item', el('span', { text: d }), el('span', { text: 'stored (example)' }))));
    status.textContent = '';
  };
  fill();
  const del = el('button.btn.primary', { type: 'button', text: 'Delete my data (demo)' });
  del.addEventListener('click', () => {
    list.replaceChildren(...demoItems.map((d) => el('div.item', el('span', { text: d, style: { textDecoration: 'line-through' } }), el('span', { text: 'deleted (demo)', style: { color: C.ok } }))));
    status.textContent = 'Demo only: this page stores nothing, so nothing was actually deleted. On the robot the same control erases features and logs.';
  });
  const reset = el('button.btn', { type: 'button', text: 'Reset demo' });
  reset.addEventListener('click', fill);
  const g2 = el('div.grid2');
  host.append(g2);
  g2.append(panel('Delete-my-data control', 'DEMO', list, el('div', { style: { display: 'flex', gap: '8px', marginTop: '10px' } }, del, reset), status));
  g2.append(panel('Checks on the simulated demo', 'SIMULATED', await checks((c) => /robot base speed|assist mode on in every frame/.test(c))));
  void badge;
}
