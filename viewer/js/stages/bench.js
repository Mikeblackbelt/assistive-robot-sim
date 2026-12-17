// Standalone until the owner adds this below launch timing in the robot stage.
import { el, fmt, pct, sec, pending, table } from '../util.js';
import { panel, real, stat } from './common.js';

export async function render(host) {
  const data = await real('bench.json');
  const title = 'Launcher bench tests · weighted dummy';
  if (data?.label !== 'RECORDED (bench, weighted dummy)' && data?.label !== 'DEMO') {
    host.append(panel(title, 'TBD', pending('Bench measurements are not yet available.')));
    return;
  }
  const label = data.label === 'DEMO' ? 'DEMO' : 'RECORDED';
  const { n, deployment_s: d, coverage: c, landing_zone: z, provenance: p } = data;
  const box = panel(title, label);
  box.style.display = 'grid';
  box.style.gap = '10px';
  box.style.gridTemplateColumns = 'minmax(0, 1fr)';
  if (z.failures) {
    const tests = z.failures === 1 ? ' test' : ' tests';
    box.append(el('p', { role: 'alert', style: { overflowWrap: 'anywhere' } }, el('span.chip.fail', 'FAIL'),
      ' Fired with an obstacle present in ' + z.failures + tests + ' — ' + z.failed_test_ids.join(', ')));
  }
  box.append(
    el('p.note', [n.deployment + ' deployment', n.coverage + ' coverage', n.drop + ' drop',
      n.landing_zone + ' landing-zone'].join(' · ')),
    el('div.stat-row',
      stat('Median deployment', sec(d.median, 3), d.n
        ? d.n + ' timed · IQR ' + sec(d.iqr, 3) + ' · range ' + d.range.map(t => sec(t, 3)).join(' – ')
        : 'Trigger to cushion flat in zone'),
      stat('Landed in zone', pct(c.share), c.hits + ' of ' + c.n + ' deployment and coverage attempts'),
      stat('Refused with obstacle', z.obstacle_trials ? z.refusals + ' / ' + z.obstacle_trials : 'TBD',
        'Refusals with a clear zone · ' + z.clear_refusals)));
  if (data.attenuation.length) {
    box.append(table(label, [
      { key: 'height_m', label: 'Height (m)', num: true },
      { key: 'n', label: 'Drops', num: true },
      { key: 'median_ratio', label: 'Median peak ratio', num: true, fmt: v => fmt(v, 3) },
      { key: 'ratios', label: 'Cushion ÷ bare per drop', fmt: a => a.map(v => fmt(v, 3)).join(', ') }
    ], data.attenuation, { title: 'Impact attenuation' }));
  } else box.append(el('p.note', 'Impact attenuation · TBD'));
  box.append(el('p.note', { style: { overflowWrap: 'anywhere' },
    text: 'Processed ' + p.date + ' · script ' + p.script_version + ' · input SHA-256 ' + p.sha256 }));
  host.append(box);
}
