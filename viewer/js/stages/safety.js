import { el, C, badge, fmt, isNum } from '../util.js';
import { sim, panel, checks } from './common.js';

export const what = `
<ul>
<li><strong>On-device lock:</strong> raw camera video and raw EEG never leave the robot. Only derived features and alerts do.</li>
<li><strong>Assist mode:</strong> every action needs the user-set assist mode, and the display always shows its state. With it off, the cushion carts stay in their docks <em>in hardware</em>.</li>
<li><strong>Hardware interlocks:</strong> the e-stop and the assist-mode switch both cut power to the cart motors, in series, independent of the software.</li>
<li><strong>Base parked:</strong> drive motors disabled in this build; the robot carries no one's weight, and the carts move only along their side lanes, never toward the person.</li>
<li><strong>Staged, not launched:</strong> sealed, low-pressure, pre-inflated cushions on slow motorized carts, placed beside the chair while the person is seated. Nothing moves at fall time. No springs, gas inflators or pyrotechnics.</li>
<li><strong>Clear-path rule:</strong> a cart moves only while the camera sees its lane clear; it stops on contact (bump strip) and waits for anything in its path. If the rise starts before staging is done, the carts stop where they are.</li>
<li><strong>No human trials in this project:</strong> cart and cushion tests use a weighted dummy, a drop rig and a mannequin in the lane, with no person present. Every staging event is logged. The adult sponsor reviews the carts and drop rig first.</li>
<li><strong>Trip hazard:</strong> a staged cushion is low (DESIGN thickness), bevelled and high-contrast, and retracts once the person has walked away; step-over and edge-visibility checks are part of the bench tests.</li>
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

  // cart interlocks, read from the simulated fall (revision 3)
  if (f && f.robot.staging) {
    const S = f.robot.staging, T = f.robot.trigger || {}, msg = f.robot.caregiver_message;
    host.append(panel('Cushion carts: interlocks in the simulated fall', 'SIMULATED',
      el('ul',
        el('li', `Carts start only with assist mode on and the person seen seated: start ${fmt(S.events.start_s, 1, { unit: 's' })}, both cushions staged ${fmt(S.events.staged_s, 1, { unit: 's' })} (scenario clock; the rise starts at ${fmt(f.truth.rise_start, 1, { unit: 's' })}).`),
        el('li', `Pre-impact trigger at ${fmt(T.trigger_s, 2, { unit: 's' })} on the ${T.side || 'TBD'} side: spoken cue and a log entry only; no hardware moves.`),
        el('li', 'Same fall with assist mode off: the carts never leave the docks; an object in a lane makes that cart wait (checks below).'),
        el('li', `Caregiver flag after the detected fall at ${fmt(f.robot.fall_detected_s, 1, { unit: 's' })} — ${f.robot.fall_detected_rule}. Message fields: ${msg ? msg.fields.join(' + ') : 'TBD'}; never sent: ${msg ? msg.excluded.join(', ') : 'TBD'}.`)),
      await checks((c) => /carts|staged|lane|assist mode OFF: cart|anything moves|caregiver/.test(c))));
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
