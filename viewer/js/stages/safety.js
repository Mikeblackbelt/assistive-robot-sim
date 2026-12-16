import { el, C, badge } from '../util.js';
import { sim, panel, checks } from './common.js';

export const what = `
<ul>
<li><strong>On-device lock:</strong> raw camera video and raw EEG never leave the robot. Only derived features and alerts do.</li>
<li><strong>Assist mode:</strong> the robot never moves toward the user unless assist mode is on, and the display always shows its state.</li>
<li><strong>Hardware e-stop</strong> on the robot body cuts motor power, independent of the software.</li>
<li><strong>Speed cap</strong> at walking pace whenever the base moves.</li>
<li><strong>Consent:</strong> written informed consent from every volunteer, guardian consent for minors, and IRB approval before any recording.</li>
<li><strong>Encrypted storage</strong> for features and logs, and a <strong>delete-my-data</strong> control.</li>
<li><strong>Caregiver message</strong> only after a fall or more than 60 s at Act: the time and a check-in request, nothing else.</li>
<li><strong>Support arm:</strong> future work; it will be tested with a weighted dummy before any person.</li>
</ul>`;

export const why = `
<p>The people this robot serves are the ones most hurt by a machine that moves at the wrong moment or leaks what it sees. Each rule removes one way the project could do harm, and each is visible in the demo rather than promised in a document.</p>`;

export async function render(host) {
  const u = await sim('unsteady');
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
  g2.append(panel('Checks on the simulated demo', 'SIMULATED', await checks((c) => /robot base speed|assist mode/.test(c))));
  void badge;
}
