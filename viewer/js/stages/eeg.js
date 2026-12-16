import { el, C, load, table, fmt, isNum, esc } from '../util.js';
import { Plot, BarPlot } from '../plot.js';
import { real, panel, checks, timeControl, stat, PENDING } from './common.js';

export const what = `
<p>The two frontal channels are cleaned in three steps: a <strong>1–45 Hz band-pass</strong> (keeps brain rhythms, drops drift and muscle hiss), a <strong>60 Hz notch</strong> (mains hum), and <strong>EOG regression</strong>: blinks are large frontal deflections, so a vertical-EOG channel is derived from AF7 and AF8 and its share is subtracted from each channel by least squares.</p>
<p>The cleaned signal is then cut into <strong>4-second windows</strong> that end on each 1 s tick, and each window becomes a few numbers (alpha power, theta/beta ratio, blink rate, alpha asymmetry, a muscle flag).</p>`;

export const why = `
<p>Untreated, a single blink is larger than everything the brain produces at the forehead, and mains hum dominates the spectrum. Features computed on raw EEG would mostly measure blinks and wiring.</p>
<p>The recorded check uses real frontal EEG at rest (PhysioNet EEGMMIDB): alpha power should rise when the eyes close. It is <strong>not fall data</strong>; whether EEG helps predict falls needs volunteer recordings.</p>`;

function bandFromText(s) {
  const m = /(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*Hz/.exec(s || '');
  return m ? [+m[1], +m[2]] : null;
}
const notchFromText = (s) => { const m = /(\d+(?:\.\d+)?)\s*Hz/.exec(s || ''); return m ? +m[1] : null; };

function spectra(host, d, label, title) {
  const p = new Plot(host, { label, title, height: 210, xLabel: 'frequency (Hz)', yLabel: 'log10 power (µV²/Hz)' });
  const band = bandFromText(d.filters && d.filters.bandpass);
  if (band) p.band({ x0: band[0], x1: band[1], color: 'rgba(79,214,236,0.06)', label: `pass band ${band[0]}–${band[1]} Hz` });
  const nf = notchFromText(d.filters && d.filters.notch);
  if (nf != null && nf <= d.f[d.f.length - 1]) p.vline({ x: nf, color: C.amber, dash: [4, 3], label: `notch ${nf} Hz` });
  p.line({ x: d.f, y: d.psd_raw, color: C.muted, name: 'raw', width: 1.2 });
  p.line({ x: d.f, y: d.psd_filtered, color: C.blue, name: 'band-pass + notch', width: 1.2 });
  p.line({ x: d.f, y: d.psd_clean, color: C.cyan, name: 'after EOG regression', width: 1.6 });
  p.draw();
  return p;
}

export async function render(host) {
  const [d, defs] = await Promise.all([load('sim_eeg.json'), load('sim_features.json')]);
  if (d) {
    host.append(el('p.note', 'Simulated EEG is exported for the ', el('b', { text: d.scenario }), ' scenario only, so this stage has no scenario toggle. ',
      `Filters: ${d.filters.bandpass}; ${d.filters.notch}.`));
    const g = el('div.grid2');
    host.append(g);
    spectra(g, d, 'SIMULATED', 'Spectrum of AF7: raw → filtered → clean');
    // blink artefact before/after
    const dt = 1 / d.rate_hz;
    const all = [...d.blinks_true, ...d.blinks_detected].filter(isNum);
    const x0 = Math.max(0, Math.min(...all) - 1.2), x1 = Math.min(d.n * dt, Math.max(...all) + 1.2);
    const pb = new Plot(g, { label: 'SIMULATED', title: 'Blinks: before and after EOG regression (AF7)', height: 210, xLabel: 'time (s)', yLabel: 'µV', xMin: x0, xMax: x1 });
    pb.line({ t0: d.t0, dt, y: d.filtered.AF7, color: C.slate, name: 'filtered (before)', width: 1.1, alpha: 0.75 });
    pb.line({ t0: d.t0, dt, y: d.clean.AF7, color: C.cyan, name: 'clean (after)', width: 1.2 });
    for (const b of d.blinks_true) pb.vline({ x: b, color: C.violet, dash: [2, 3] });
    pb.legendItem('true blink (simulator)', C.violet, true);
    pb.draw();
    const pe = new Plot(host, { label: 'SIMULATED', title: 'Derived EOG channel with detected blinks', height: 150, xLabel: 'time (s)', yLabel: 'µV', xMin: x0, xMax: x1 });
    pe.line({ t0: d.t0, dt, y: d.eog, color: C.blue, name: 'derived EOG' });
    const peakAt = (t) => d.eog[Math.round((t - d.t0) / dt)];
    pe.scatter({ x: d.blinks_detected, y: d.blinks_detected.map(peakAt), color: C.cyan, shape: 'tridown', r: 5, name: 'detected' });
    for (const b of d.blinks_true) pe.vline({ x: b, color: C.violet, dash: [2, 3] });
    pe.legendItem('true blink', C.violet, true);
    pe.draw();
    host.append(el('div.stat-row',
      stat('blinks found', `${d.blinks_matched} of ${d.blinks_true.length}`, 'a detection within 0.1 s of a true blink counts (tolerance set in export_sim.py)', 'SIMULATED'),
      stat('EOG regression coefficient', `AF7 ${fmt(d.coef.AF7, 2)} · AF8 ${fmt(d.coef.AF8, 2)}`, 'share of the EOG removed from each channel', 'SIMULATED')));

    // sliding 4 s windows
    const pw = new Plot(host, { label: 'SIMULATED', title: `Clean AF7 with the sliding ${d.window_s}-second window (hop ${d.hop_s} s)`, height: 170, xLabel: 'time (s)', yLabel: 'µV' });
    pw.line({ t0: d.t0, dt, y: d.clean.AF7, color: C.cyan, name: 'clean AF7', width: 1 });
    pw.draw();
    const fdefs = (defs && defs.defs) || {};
    const keys = ['alpha_power', 'theta_beta', 'blink_rate', 'alpha_asym', 'muscle_flag'];
    const tblHost = el('div');
    const tc = timeControl({
      min: d.windows[0].t_end, max: d.windows[d.windows.length - 1].t_end, value: d.windows[Math.min(5, d.windows.length - 1)].t_end, speed: 2, label: 'window end',
      onTime: (t) => {
        const k = d.windows.reduce((best, w, i) => (w.t_end <= t + 1e-9 ? i : best), 0);
        const w = d.windows[k];
        pw.setCursor(null, [{ kind: 'band', x0: w.t_start, x1: w.t_end, color: 'rgba(79,214,236,0.13)', edge: C.cyan, label: `window ${w.t_start}–${w.t_end} s` }]);
        tblHost.querySelectorAll('tbody tr').forEach((tr, i) => { tr.style.background = i === k ? 'rgba(79,214,236,0.12)' : ''; });
        const tr = tblHost.querySelectorAll('tbody tr')[k];
        const wrap = tblHost.querySelector('.tbl-scroll');
        if (tr && wrap) wrap.scrollTop = Math.max(0, tr.offsetTop - wrap.clientHeight / 2 + 20);
      },
    });
    tblHost.append(table('SIMULATED', [
      { key: 't_start', label: 'start (s)', num: true, fmt: (v) => fmt(v, 0) },
      { key: 't_end', label: 'end (s)', num: true, fmt: (v) => fmt(v, 0) },
      ...keys.map((k) => ({ key: k, label: k, num: true, def: fdefs[k] ? `<b>${esc(k)}</b> (${esc(fdefs[k][1])})<br>${esc(fdefs[k][2])}` : null, fmt: (v) => fmt(v, 3, { na: '—' }) })),
    ], d.windows, { title: 'Window features of the clean EEG (both channels)', maxHeight: 230 }));
    host.append(el('div.toolbar', el('span.lbl', 'window'), tc.node), tblHost);
    host.append(await checks((c) => c.startsWith('EEG')));
  } else host.append(el('div.pending', 'sim_eeg.json not available'));

  await recorded(host, d && d.filters);
}

async function recorded(host, filters) {
  const r = await real('eeg_recorded.json');
  const box = panel('Recorded: PhysioNet EEGMMIDB, AF7/AF8 at rest', r ? 'RECORDED' : 'TBD');
  host.append(box);
  const g = el('div.grid2');
  if (!r) {
    box.append(el('div.pending', PENDING + ' (real/eeg_recorded.json)'), g);
    const p1 = new Plot(g, { label: 'TBD', title: 'Spectrum of AF7 (recorded)', height: 190, xLabel: 'frequency (Hz)', yLabel: 'log10 power' });
    const p2 = new Plot(g, { label: 'TBD', title: 'Alpha power: eyes open vs closed', height: 190, xLabel: 'subject', yLabel: 'log10 µV²' });
    p1.setPending(PENDING); p2.setPending(PENDING); p1.draw(); p2.draw();
    return;
  }
  box.append(el('p.note', { text: `${r.source}. Channels ${r.channels.join(', ')} at ${fmt(r.rate_hz, 0)} Hz, ${r.resampled ? 'resampled' : 'native rate, not resampled to the headband’s 500 Hz'}. Reference: ${r.reference}.` }),
    el('p.note', el('b', { text: r.note })));
  const ck = r.check || {};
  box.append(el('div.stat-row',
    stat(ck.name || 'alpha check', isNum(ck.n_true) ? `${ck.n_true} of ${ck.n_subjects}` : 'TBD', 'subjects where eyes-closed alpha power exceeds eyes-open', 'RECORDED')));
  box.append(g);
  const ex = r.example;
  if (ex) {
    spectra(g, Object.assign({ filters }, ex), 'RECORDED', `Spectrum of AF7: ${ex.subject}, ${ex.condition.replace('_', ' ')} (to ${ex.f[ex.f.length - 1]} Hz = Nyquist)`);
  } else {
    const p = new Plot(g, { label: 'TBD', title: 'Spectrum (no example in file)', height: 190 }); p.setPending('No example in eeg_recorded.json'); p.draw();
  }
  const subs = (r.subjects || []).filter((s) => s.eyes_open || s.eyes_closed);
  const bp = new BarPlot(g, { label: 'RECORDED', title: 'Mean alpha power per subject', height: 210, vLabel: 'log10 µV²' });
  bp.set({ categories: subs.map((s) => s.subject), legend: true, series: [
    { name: 'eyes open', color: C.blue, values: subs.map((s) => s.eyes_open ? s.eyes_open.alpha_power : null) },
    { name: 'eyes closed', color: C.cyan, values: subs.map((s) => s.eyes_closed ? s.eyes_closed.alpha_power : null) }] });
  if (ex) {
    const dt = 1 / ex.seg_rate_hz;
    const pt = new Plot(box, { label: 'RECORDED', title: `AF7 segment (${ex.subject}, from ${ex.t0} s): filtered vs clean, with detected blinks`, height: 180, xLabel: 'time (s)', yLabel: 'µV' });
    pt.line({ t0: ex.t0, dt, y: ex.filtered.AF7, color: C.muted, name: 'filtered', width: 1 });
    pt.line({ t0: ex.t0, dt, y: ex.clean.AF7, color: C.cyan, name: 'clean', width: 1.2 });
    for (const b of ex.blinks || []) pt.vline({ x: b, color: C.blue, dash: [2, 3] });
    if ((ex.blinks || []).length) pt.legendItem('detected blink (no ground truth in this dataset)', C.blue, true);
    pt.draw();
    box.append(el('p.note', { text: `Full recording: ${ex.n} samples; the trace shows a ${(ex.raw.AF7.length / ex.seg_rate_hz).toFixed(0)} s segment.` }));
  }
}
