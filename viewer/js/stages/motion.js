import { el, C, load, seg, table, fmt, isNum, esc } from '../util.js';
import { Plot } from '../plot.js';
import { sim, panel, checks, maskByHips } from './common.js';

export const what = `
<p><strong>Time alignment.</strong> The IMU reaches the robot over Bluetooth with a delay. Rotation rates are the same anywhere on a rigid trunk, so the IMU gyroscope is cross-correlated with the trunk rotation rate the camera sees; the lag at the correlation peak is subtracted from the IMU timestamps. Each stream is then <strong>resampled</strong> only where needed (here onto a common 200 Hz grid for the comparison) and keeps its own rate otherwise.</p>
<p><strong>Events.</strong> From the camera keypoints: one <strong>sit-to-stand</strong> is segmented (trunk-flexion start, seat-off, standing) and <strong>gait events</strong> (foot lift and contact) are found from ankle height.</p>`;

export const why = `
<p>An offset of a few tens of milliseconds sounds small, but features from different sensors are joined window by window; misaligned streams describe different moments. Segmenting the rise and the steps gives event features (rise duration, step-time variability) that clinicians already use for fall risk.</p>
<p>When the camera loses the hips, the display says so by name and the features from that sensor are marked missing instead of guessed.</p>`;

export async function render(host) {
  const mot = await load('sim_motion.json');
  const feats = await load('sim_features.json');
  if (!mot) { host.append(el('div.pending', 'sim_motion.json not available')); return; }
  let scenario = 'ordinary';
  const bar = el('div.toolbar', el('span.lbl', 'scenario'),
    seg([['ordinary', 'Ordinary rise + walk'], ['unsteady', 'Unsteady rise']], scenario, (v) => { scenario = v; draw(); }));
  const body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } });
  host.append(bar, body);

  async function draw() {
    const s = mot.scenarios[scenario];
    const d = await sim(scenario);
    body.replaceChildren();
    // rates + windowing statement (from the data)
    const rates = d ? d.rates_hz : {};
    const rows = [
      ['Waist IMU', rates.imu, 'own rate; timestamps shifted by the estimated lag', ''],
      ['EEG', rates.eeg, 'own rate', ''],
      ['Depth camera', rates.cam, 'own rate', ''],
      ['Insoles', rates.insole, 'own rate', d && d.insole_rate_assumed ? 'assumed rate' : ''],
    ];
    const win = feats ? `${feats.window_s} s windows, ${feats.hop_s} s hop` : 'TBD';
    body.append(table('SIMULATED', [
      { key: 0, label: 'stream', cls: 'txt' },
      { key: 1, label: 'rate (Hz)', num: true, fmt: (v) => fmt(v, 0) },
      { key: 2, label: 'resampling', cls: 'txt' },
      { key: () => win, label: 'windowing', cls: 'txt' },
      { key: 3, label: 'note', cls: 'txt' },
    ], rows), el('p.note', { text: mot.common_clock }));

    // alignment
    const g = el('div.grid3');
    body.append(el('h3', { text: 'IMU ↔ camera alignment', style: { fontSize: '15px' } }), g);
    const dt = 1 / s.grid_rate_hz;
    let ip = 0;
    s.cam_pitch_rate.forEach((v, i) => { if (isNum(v) && Math.abs(v) > Math.abs(s.cam_pitch_rate[ip] || 0)) ip = i; });
    const tp = s.grid_t0 + ip * dt;
    const zoom = { xMin: tp - 0.6, xMax: tp + 0.6 };
    for (const [key, ttl] of [['imu_pitch_rate_before', 'Before: IMU as stamped'], ['imu_pitch_rate_after', 'After: IMU shifted by the estimate']]) {
      const p = new Plot(g, Object.assign({ label: 'SIMULATED', title: ttl, sub: 'pitch rate, zoomed', height: 200, xLabel: 'time (s)', yLabel: 'deg/s' }, zoom));
      p.line({ t0: s.grid_t0, dt, y: s.cam_pitch_rate, color: C.violet, name: 'camera', width: 1.6 });
      p.line({ t0: s.grid_t0, dt, y: s[key], color: C.cyan, name: 'IMU gyro', width: 1.6 });
      p.draw();
    }
    const n = s.xcorr.length, half = (n - 1) / 2;
    const px = new Plot(g, { label: 'SIMULATED', title: 'Cross-correlation', sub: `${s.align_axis} axis`, height: 200, xLabel: 'lag to subtract (s)', yLabel: 'norm. corr.' });
    px.line({ x: s.xcorr.map((_, i) => (i - half) * s.xcorr_lag_step_s), y: s.xcorr, color: C.cyan, name: 'correlation' });
    px.vline({ x: s.lag_true_s, color: C.violet, dash: [3, 3], label: `true ${fmt(s.lag_true_s, 3)} s` });
    px.vline({ x: s.lag_est_s, color: C.cyan, label: `estimate ${fmt(s.lag_est_s, 3)} s`, labelOffset: 16 });
    px.draw();
    const note = [];
    if (s.align_axis !== 'pitch') note.push(`The ${scenario} rise moves mostly sideways, so the estimate comes from the ${s.align_axis} axis; the two trace panels still show pitch rate, which moves little here.`);
    body.append(el('div.stat-row',
      el('div.stat', el('div.k', 'estimated latency'), el('div.v', { text: fmt(s.lag_est_s * 1000, 1) + ' ms' }), el('div.d', { text: `true ${fmt(s.lag_true_s * 1000, 1)} ms (simulator); error ${fmt(Math.abs(s.lag_est_s - s.lag_true_s) * 1000, 1)} ms` })),
      el('div.stat', el('div.k', 'axis used'), el('div.v', { text: s.align_axis }), el('div.d', { text: 'the axis with the stronger correlation peak' }))),
    ...(note.length ? [el('p.note', { text: note.join(' ') })] : []));

    // sit-to-stand
    const ed = (feats && feats.event_defs) || {};
    const camDt = 1 / s.cam_rate_hz;
    const g2 = el('div.grid2');
    body.append(el('h3', { text: 'Sit-to-stand segmentation', style: { fontSize: '15px' } }), g2);
    const ps = new Plot(g2, { label: 'SIMULATED', title: 'Hip height and trunk lean (camera)', height: 220, xLabel: 'time (s)', yLabel: 'hip height (m)', y2: { label: 'trunk lean (deg)', color: C.violet } });
    ps.line({ t0: s.cam_t0, dt: camDt, y: s.hip_z, color: C.cyan, name: 'MidHip height', width: 1.6 });
    ps.line({ t0: s.cam_t0, dt: camDt, y: d ? maskByHips(s.trunk_fwd_deg, d.cam) : s.trunk_fwd_deg, color: C.violet, name: 'forward lean', y2: true, width: 1.2 });
    ps.band({ x0: s.sts_truth.start, x1: s.sts_truth.end, color: 'rgba(185,165,255,0.07)', edge: 'rgba(185,165,255,0.5)', label: 'truth', labelColor: C.violet });
    ps.vline({ x: s.sts.start, color: C.text, label: 'start' });
    ps.vline({ x: s.sts.seat_off, color: C.text, label: 'seat-off' });
    ps.vline({ x: s.sts.end, color: C.text, label: 'end' });
    if (s.hip_occlusion) ps.band({ x0: s.hip_occlusion[0], x1: s.hip_occlusion[1], color: 'rgba(243,181,74,0.16)', label: 'hips not visible', labelColor: C.amber });
    ps.draw();
    const defTip = (k) => ed[k] ? `<b>${esc(k)}</b> (${esc(ed[k][1])})<br>${esc(ed[k][2])}` : null;
    g2.append(el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
      table('SIMULATED', [
        { key: 0, label: 'marker', cls: 'txt' },
        { key: 1, label: 'detected (s)', num: true, fmt: (v) => fmt(v, 2) },
        { key: 2, label: 'truth (s)', num: true, fmt: (v) => fmt(v, 2, { na: '—' }) },
        { key: (r) => (isNum(r[2]) ? r[1] - r[2] : null), label: 'difference (s)', num: true, fmt: (v) => fmt(v, 2, { na: '—', sign: true }) },
      ], [['start', s.sts.start, s.sts_truth.start], ['seat-off', s.sts.seat_off, null], ['end (95% height)', s.sts.end, s.sts_truth.end]]),
      table('SIMULATED', [
        { key: 0, label: 'event feature', cls: 'txt', tip: (r) => defTip(r[2]) },
        { key: 1, label: 'value', num: true },
      ], [
        ['sts_duration', fmt(s.sts.duration, 2, { unit: 's' }), 'sts_duration'],
        ['peak_trunk_vel', fmt(s.sts.peak_trunk_vel, 1, { unit: 'deg/s' }), 'peak_trunk_vel'],
        ['liftoff_vel', fmt(s.sts.liftoff_vel, 2, { unit: 'm/s' }), 'liftoff_vel'],
      ]),
      el('p.note', 'Truth has no seat-off time; the detector defines it as the hip rising a few centimetres above the seated level.')));

    // gait
    const g3 = el('div.grid2');
    body.append(el('h3', { text: 'Gait events', style: { fontSize: '15px' } }), g3);
    if (s.gait_events.length) {
      const evT = s.gait_events.map((e) => e.t);
      const pg = new Plot(g3, { label: 'SIMULATED', title: 'Ankle height with detected lift / contact', sub: 'walking part', height: 240, xLabel: 'time (s)', yLabel: 'ankle height (m)', xMin: Math.min(...evT) - 0.8, xMax: Math.max(...evT) + 0.8 });
      pg.line({ t0: s.cam_t0, dt: camDt, y: s.ankle_z.L, color: C.cyan, name: 'left ankle' });
      pg.line({ t0: s.cam_t0, dt: camDt, y: s.ankle_z.R, color: C.blue, name: 'right ankle' });
      const zAt = (foot, t) => s.ankle_z[foot][Math.round((t - s.cam_t0) / camDt)];
      const ev = (type) => s.gait_events.filter((e) => e.type === type);
      pg.scatter({ x: ev('lift').map((e) => e.t), y: ev('lift').map((e) => zAt(e.foot, e.t)), shape: 'tri', color: C.violet, r: 4.5, name: 'lift' });
      pg.scatter({ x: ev('contact').map((e) => e.t), y: ev('contact').map((e) => zAt(e.foot, e.t)), shape: 'tridown', color: C.mint, r: 4.5, name: 'contact' });
      pg.strip({ x: s.true_steps.map((st) => st[0]), w: 0.05, values: s.true_steps, color: C.slate, height: 6 });
      pg.legendItem('true step start (strip)', C.slate);
      if (s.hip_occlusion) pg.band({ x0: s.hip_occlusion[0], x1: s.hip_occlusion[1], color: 'rgba(243,181,74,0.14)', label: 'hips not visible', labelColor: C.amber });
      pg.draw();
      const gk = Object.keys(s.gait);
      g3.append(table('SIMULATED', [
        { key: 0, label: 'gait feature', cls: 'txt', tip: (r) => defTip(r[0]) },
        { key: 1, label: 'value', num: true, fmt: (v, r) => (ed[r[0]] ? fmt(v, 3, { unit: ed[r[0]][1] }) : String(v)) },
      ], [...gk.map((k) => [k, s.gait[k]]),
        ['contacts detected', s.gait_events.filter((e) => e.type === 'contact').length],
        ['true steps (simulator)', s.true_steps.length]],
      { caption: 'Hover a feature for its definition.' }));
    } else {
      g3.append(el('p.note', { text: `No walking in the ${scenario} scenario, so there are no gait events.` }));
    }

    // occlusion fallback
    const occ = d && d.truth.hip_occlusion;
    const rowsF = feats ? feats.rows[scenario] || [] : [];
    const lost = rowsF.filter((r) => r.hips_visible === 0).map((r) => r.t_end);
    const card = panel('Display when the camera loses the hips', 'SIMULATED');
    if (occ) {
      card.append(el('div', { style: { display: 'flex', gap: '16px', alignItems: 'center', flexWrap: 'wrap' } },
        el('div.hud', { style: { borderColor: 'rgba(243,181,74,.55)', color: C.amberPale, fontSize: '14px' } }, el('b', { text: 'Camera: hips not visible', style: { color: C.amber } }), el('br'), 'Camera features marked missing; other sensors continue'),
        el('p.note', { style: { margin: 0, flex: '1 1 260px' } }, `Hips hidden from ${occ[0]} to ${occ[1]} s. Feature windows ending at `,
          el('b', { text: lost.length ? lost.join(', ') + ' s' : 'none' }), ' have hips_visible = 0; camera features there are computed only from visible frames, and the display names the missing sensor.')));
    } else card.append(el('p.note', { text: `No occlusion in the ${scenario} scenario (switch to the ordinary rise to see the fallback).` }));
    body.append(card);
    body.append(await checks((c) => c.startsWith(scenario + ': estimated') || (scenario === 'ordinary' && c.startsWith('gait'))));
  }
  await draw();
}
