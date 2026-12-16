import { el, C, seg, table, lastTime, fmt, isNum } from '../util.js';
import { Plot } from '../plot.js';
import { skeletonPlayer } from '../skeleton.js';
import { sim, real, panel, checks, timeControl, PENDING } from './common.js';

export const what = `
<p>Four sensors stream at their own rates on the robot clock: a <strong>waist IMU</strong> (6-axis, 200 Hz), a frontal <strong>EEG</strong> headband (AF7 and AF8, 500 Hz), a <strong>depth camera</strong> giving 25 body keypoints at 30 fps, and pressure <strong>insoles</strong> (rate not given in the proposal, so the simulator assumes one and says so).</p>
<p>The simulated streams come from one seeded body model of a person rising from a chair, in two scenarios: an <strong>ordinary</strong> rise followed by a short walk, and an <strong>unsteady</strong> rise with growing sideways sway. Below them are <strong>recorded</strong> waist-IMU traces from SisFall.</p>`;

export const why = `
<p>Raw data is where mistakes start: a wrong rate, a missing sample or a clock offset silently corrupts every later stage. Sample counts and first/last timestamps are computed here from each file's start time, rate and length, so they can be checked against the proposal's rates.</p>
<p>The simulated scenes are an illustration only; the recorded SisFall traces show what a real waist sensor sees.</p>`;

export async function render(host) {
  let scenario = 'unsteady';
  const bar = el('div.toolbar', el('span.lbl', 'scenario'),
    seg([['ordinary', 'Ordinary rise'], ['unsteady', 'Unsteady rise']], scenario, (v) => { scenario = v; draw(); }));
  const body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } });
  host.append(bar, body);

  async function draw() {
    const d = await sim(scenario);
    body.replaceChildren();
    if (!d) { body.append(el('div.pending', `sim_${scenario}.json not available`)); return; }
    const streams = [
      ['IMU (waist)', 'acc x,y,z (g) + gyro x,y,z (deg/s)', d.imu, d.imu.stamped_with_latency_s ? `timestamps include a ${d.imu.stamped_with_latency_s} s Bluetooth latency (removed in stage 4)` : ''],
      ['EEG (AF7, AF8)', 'microvolts', d.eeg, ''],
      ['Depth camera', `${d.cam.names.length} keypoints x,y,z (m)`, d.cam, ''],
      ['Insoles (L, R)', 'load + centre of pressure', d.insole, d.insole.rate_assumed ? 'rate ASSUMED (not in the proposal)' : ''],
    ];
    body.append(table('SIMULATED', [
      { key: 0, label: 'stream', cls: 'txt' },
      { key: 1, label: 'channels', cls: 'txt' },
      { key: (r) => r[2].rate_hz, label: 'rate (Hz)', num: true, fmt: (v) => fmt(v, 0) },
      { key: (r) => r[2].n, label: 'samples', num: true },
      { key: (r) => r[2].t0, label: 'first (s)', num: true, fmt: (v) => fmt(v, 3) },
      { key: (r) => lastTime(r[2].t0, r[2].rate_hz, r[2].n), label: 'last (s)', num: true, fmt: (v) => fmt(v, 3) },
      { key: 3, label: 'note', cls: 'txt' },
    ], streams));

    const imuDt = 1 / d.imu.rate_hz;
    const g2 = el('div.grid2');
    const pa = new Plot(g2, { label: 'SIMULATED', title: 'Waist IMU: accelerometer', height: 190, xLabel: 'time (s)', yLabel: 'g' });
    ['x', 'y', 'z'].forEach((ax, k) => pa.line({ t0: d.imu.t0, dt: imuDt, y: d.imu.acc.map((r) => r[k]), color: [C.cyan, C.violet, C.blue][k], name: 'acc ' + ax, width: 1.1 }));
    const pg = new Plot(g2, { label: 'SIMULATED', title: 'Waist IMU: gyroscope', height: 190, xLabel: 'time (s)', yLabel: 'deg/s' });
    ['x (roll)', 'y (pitch)', 'z (yaw)'].forEach((ax, k) => pg.line({ t0: d.imu.t0, dt: imuDt, y: d.imu.gyro.map((r) => r[k]), color: [C.cyan, C.violet, C.blue][k], name: 'gyro ' + ax, width: 1.1 }));
    const pe = new Plot(g2, { label: 'SIMULATED', title: 'EEG (raw, before any filtering)', height: 190, xLabel: 'time (s)', yLabel: 'µV' });
    pe.line({ t0: d.eeg.t0, dt: 1 / d.eeg.rate_hz, y: d.eeg.AF7, color: C.cyan, name: 'AF7', width: 1 });
    pe.line({ t0: d.eeg.t0, dt: 1 / d.eeg.rate_hz, y: d.eeg.AF8, color: C.violet, name: 'AF8', width: 1, alpha: 0.8 });
    const pi = new Plot(g2, { label: 'SIMULATED', title: 'Insoles', sub: d.insole.rate_assumed ? '(rate assumed)' : '', height: 190, xLabel: 'time (s)', yLabel: 'load', y2: { label: 'COP (m)', color: C.muted } });
    const idt = 1 / d.insole.rate_hz;
    pi.line({ t0: d.insole.t0, dt: idt, y: d.insole.load_l, color: C.cyan, name: 'load L' });
    pi.line({ t0: d.insole.t0, dt: idt, y: d.insole.load_r, color: C.blue, name: 'load R' });
    pi.line({ t0: d.insole.t0, dt: idt, y: d.insole.cop_y, color: C.violet, name: 'COP y (sideways)', y2: true, dash: [4, 3] });
    const plots = [pa, pg, pe, pi];
    for (const p of plots) {
      p.band({ x0: d.truth.rise_start, x1: d.truth.rise_end, color: 'rgba(79,214,236,0.06)', noRange: true });
      if (d.truth.onset_mark != null) p.vline({ x: d.truth.onset_mark, color: C.amber, dash: [4, 3], label: 'onset mark' });
      p.draw();
    }
    // skeleton playback with scrubber
    const sk = el('div');
    const player = skeletonPlayer(sk, d.cam, { title: `Depth-camera keypoints (${d.cam.names.length} points, ${d.cam.rate_hz} fps)`, height: 280 });
    const tc = timeControl({ min: 0, max: d.duration_s, value: scenario === 'unsteady' ? 11.5 : 7, onTime: (t) => { player.setTime(t); plots.forEach((p) => p.setCursor(t)); } });
    body.append(el('div.toolbar', el('span.lbl', 'playback'), tc.node), sk, g2);
    body.append(await checks((c) => c.startsWith(scenario + ':') && c.includes('sampling rate')));
  }
  await draw();
  await recorded(host);
}

async function recorded(host) {
  const box = panel('Recorded: SisFall waist IMU (200 Hz)', 'RECORDED');
  host.append(box);
  const ex = await real('sisfall_examples.json');
  const plotHost = el('div.grid2');
  if (!Array.isArray(ex) || !ex.length) {
    box.querySelector('.badge').replaceWith(el('span.badge.TBD', 'TBD'));
    box.append(el('div.pending', PENDING + ' (real/sisfall_examples.json)'));
    const p1 = new Plot(plotHost, { label: 'TBD', title: 'Accelerometer', height: 180, xLabel: 'time (s)', yLabel: 'g' });
    const p2 = new Plot(plotHost, { label: 'TBD', title: 'Gyroscope', height: 180, xLabel: 'time (s)', yLabel: 'deg/s' });
    p1.setPending(PENDING); p2.setPending(PENDING); p1.draw(); p2.draw();
    box.append(plotHost);
    return;
  }
  let i = 0;
  const sel = el('select', { 'aria-label': 'SisFall example' }, ex.map((e, k) => el('option', { value: k, text: `${e.file}: ${e.description}` })));
  const info = el('div');
  box.append(el('div.toolbar', el('span.lbl', 'trial'), sel), info, plotHost);
  const show = () => {
    const e = ex[i];
    plotHost.replaceChildren();
    info.replaceChildren(table('RECORDED', [
      { key: 'file', label: 'file' }, { key: 'source', label: 'source' },
      { key: 'rate_hz', label: 'rate (Hz)', num: true, fmt: (v) => fmt(v, 0) },
      { key: 'n', label: 'samples', num: true },
      { key: 't0', label: 'first (s)', num: true, fmt: (v) => fmt(v, 3) },
      { key: (r) => lastTime(r.t0, r.rate_hz, r.n), label: 'last (s)', num: true, fmt: (v) => fmt(v, 3) },
      { key: 'marker_s', label: 'impact marker (s)', num: true, fmt: (v) => (isNum(v) ? v.toFixed(3) : '— (everyday trial)') },
    ], [e]));
    const dt = 1 / e.rate_hz;
    const pa = new Plot(plotHost, { label: 'RECORDED', title: 'Accelerometer', height: 200, xLabel: 'time (s)', yLabel: 'g' });
    ['x', 'y', 'z'].forEach((ax, k) => pa.line({ t0: e.t0, dt, y: e.acc.map((r) => r[k]), color: [C.cyan, C.violet, C.blue][k], name: 'acc ' + ax, width: 1 }));
    pa.line({ t0: e.t0, dt, y: e.acc.map((r) => Math.hypot(r[0], r[1], r[2])), color: C.text, name: '|a|', width: 1.2 });
    const pg = new Plot(plotHost, { label: 'RECORDED', title: 'Gyroscope', height: 200, xLabel: 'time (s)', yLabel: 'deg/s' });
    ['x', 'y', 'z'].forEach((ax, k) => pg.line({ t0: e.t0, dt, y: e.gyro.map((r) => r[k]), color: [C.cyan, C.violet, C.blue][k], name: 'gyro ' + ax, width: 1 }));
    for (const p of [pa, pg]) {
      if (isNum(e.marker_s)) p.vline({ x: e.marker_s, color: C.amber, dash: [4, 3], label: 'impact marker (automatic proxy)' });
      p.draw();
    }
    plotHost.append(el('p.note', { style: { gridColumn: '1 / -1' } },
      'The ', el('span.proxy', 'proxy'), ' impact marker is placed automatically at the largest jolt of |a| (impact for falls, largest jolt for stumbles). It is ',
      el('b', 'not'), ' the proposal’s “first visible loss of balance”, which no public recording marks.'));
  };
  sel.addEventListener('change', () => { i = +sel.value; show(); });
  show();
}
