import { el, C, table, fmt, isNum, kv } from '../util.js';
import { BarPlot } from '../plot.js';
import { real, panel, stat, PENDING } from './common.js';

export const what = `
<p>Recorded training data comes from <strong>SisFall</strong> (waist IMU, 200 Hz): falls, everyday activities, and activity D18 “stumble while walking”, used as the <strong>near-fall</strong> class. SisFall gives one label per trial, so each 4-second window is labelled by rule:</p>
<ul>
<li><strong>ordinary</strong>: every window of an everyday-activity trial (except D18);</li>
<li><strong>fall</strong> / <strong>near-fall</strong>: windows ending close to the trial's <span class="proxy">proxy</span> impact marker;</li>
<li><strong>excluded</strong>: all other windows of fall and near-fall trials (before the event the true onset is unknown; after it the person is on the floor). Excluded windows are not used for training but are scored at the trial level.</li>
</ul>
<p>Participants are then split into train / validation / test <strong>by person</strong>.</p>`;

export const why = `
<p>Splitting by window would put the same person's other windows in training and test, and the score would measure memory of that person rather than generalisation to a new one. Splitting by participant prevents that.</p>
<p>The impact marker is an automatic proxy (largest jolt of the acceleration), <strong>not</strong> the proposal's “first visible loss of balance”, which no public recording marks.</p>`;

const CLASSES = [['ordinary', C.blue], ['near_fall', C.amberPale], ['fall', C.amber], ['excluded', C.faint]];
const older = (s) => /^SE/.test(s);

export async function render(host) {
  const [counts, split, prepMan, trainMan] = await Promise.all([real('sisfall_counts.json'), real('split.json'), real('prep_manifest.json'), real('manifest.json')]);
  const cfg = prepMan && prepMan.config;
  host.append(el('p.note', 'Window rule: a fall or near-fall window is labelled with its class when it ends between ',
    el('b', { text: cfg && isNum(cfg.label_pre_s) ? `${cfg.label_pre_s} s before` : 'PRE_S before' }), ' and ',
    el('b', { text: cfg && isNum(cfg.label_post_s) ? `${cfg.label_post_s} s after` : 'POST_S after' }),
    ' the impact marker', cfg ? ' (values from prep_manifest.json).' : ' (constants in labels.py; the prep manifest is pending).'));

  // class counts
  const g = el('div.grid2');
  host.append(g);
  if (counts && counts.per_subject) {
    const subs = Object.keys(counts.per_subject).sort();
    const tot = (filter) => CLASSES.map(([c]) => subs.filter(filter).reduce((a, s) => a + (counts.per_subject[s][c] || 0), 0));
    const bp = new BarPlot(g, { label: 'RECORDED', title: 'SisFall windows per class', sub: 'young (SA) vs older (SE) participants', height: 230, vLabel: 'windows' });
    bp.set({ categories: CLASSES.map(([c]) => c.replace('_', '-')), legend: true, valueLabels: true, series: [
      { name: 'young (SA)', color: C.cyan, values: tot((s) => !older(s)) },
      { name: 'older (SE)', color: C.violet, values: tot(older) }] });
    const all = tot(() => true);
    g.append(table('RECORDED', [
      { key: 0, label: 'class', cls: 'txt' }, { key: 1, label: 'windows', num: true },
      { key: 2, label: 'share of labelled', num: true },
    ], CLASSES.map(([c], i) => [c, all[i], c === 'excluded' ? '— (not trained on)' : ((all[i] / (all[0] + all[1] + all[2])) * 100).toFixed(1) + '%']),
    { caption: `${subs.length} participants, ${subs.filter(older).length} of them older adults (SE). Counts from sisfall_counts.json.` }));
  } else {
    const bp = new BarPlot(g, { label: 'TBD', title: 'SisFall windows per class', height: 230 });
    bp.setPending(PENDING); bp.set({ categories: CLASSES.map(([c]) => c), series: [{ name: 'windows', color: C.cyan, values: CLASSES.map(() => null) }] });
    g.append(el('div.pending', PENDING + ' (real/sisfall_counts.json)'));
  }

  // participant split
  const box = panel('Train / validation / test split by participant', split ? 'RECORDED' : 'TBD');
  host.append(box);
  if (!split) {
    box.append(el('div.pending', PENDING + ' (real/split.json)'));
    box.append(el('div.grid3', ['train', 'val', 'test'].map((k) => el('div.panel', el('h4', { text: k }), el('p.note', 'TBD')))));
  } else {
    const keys = ['train', 'val', 'test'];
    const sets = keys.map((k) => new Set(split[k] || []));
    const overlaps = [];
    for (let a = 0; a < 3; a++) for (let b = a + 1; b < 3; b++) for (const s of sets[a]) if (sets[b].has(s)) overlaps.push(`${s} (${keys[a]} & ${keys[b]})`);
    const union = new Set(keys.flatMap((k) => split[k] || []));
    const subs = counts ? Object.keys(counts.per_subject) : null;
    const missing = subs ? subs.filter((s) => !union.has(s)) : [];
    box.append(el('div.stat-row',
      stat('participants', String(union.size), subs ? `${subs.length} in the class counts` : '', null),
      stat('older adults (SE)', String([...union].filter(older).length), keys.map((k) => `${k} ${(split[k] || []).filter(older).length}`).join(' · '), null),
      el('div.stat', el('div.k', 'disjoint check'),
        el('div.v', { text: overlaps.length ? 'FAILED' : 'passed', style: { color: overlaps.length ? C.coral : C.ok } }),
        el('div.d', { text: overlaps.length ? 'overlap: ' + overlaps.join(', ') : 'no participant appears in more than one split' + (missing.length ? `; not in any split: ${missing.join(', ')}` : '') }))));
    const cols = el('div.grid3');
    keys.forEach((k) => {
      const ids = split[k] || [];
      let wins = null;
      if (counts) wins = ids.reduce((a, s) => { const c = counts.per_subject[s] || {}; return [a[0] + (c.ordinary || 0), a[1] + (c.near_fall || 0), a[2] + (c.fall || 0)]; }, [0, 0, 0]);
      cols.append(el('div.panel', el('h4', { text: `${k}: ${ids.length} participants` }),
        el('div.pids', ids.map((s) => el('span.pid', { class: older(s) ? 'pid older' : 'pid', text: s }))),
        wins ? el('p.note', { style: { marginTop: '8px', marginBottom: 0 }, text: `windows: ordinary ${wins[0]} · near-fall ${wins[1]} · fall ${wins[2]}` }) : null));
    });
    box.append(cols);
    const note = trainMan && trainMan.config && trainMan.config.split && trainMan.config.split.note;
    box.append(el('p.note', { style: { marginTop: '8px' } }, el('span.pid.older', 'SEnn'), ' = older adult. ', note ? `Config note: ${note}.` : ''));
  }

  // prep run manifest
  const pm = panel('Preprocessing run (cluster)', prepMan ? 'RECORDED' : 'TBD');
  host.append(pm);
  if (!prepMan) pm.append(el('div.pending', PENDING + ' (real/prep_manifest.json)'));
  else {
    const hw = prepMan.hardware || {};
    pm.append(kv([
      ['status', prepMan.status], ['SLURM job', hw.slurm_job_id], ['partition', hw.partition], ['CPUs', hw.cpus],
      ['duration', isNum(prepMan.duration_s) ? fmt(prepMan.duration_s, 1, { unit: 's' }) : null], ['config hash', prepMan.config_hash],
      ['dataset version', prepMan.dataset_version ? Object.keys(prepMan.dataset_version).filter((k) => typeof prepMan.dataset_version[k] === 'object').join(', ') : 'not recorded'],
      ['git commit', prepMan.git_commit],
    ]));
  }
}
