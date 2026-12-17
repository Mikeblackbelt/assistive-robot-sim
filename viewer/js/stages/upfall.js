// UP-Fall rows (pre-registered in config/train_upfall.json, written by scripts/train_upfall.py on the cluster).
// Shown inside stage 9 after the v2 section. Every value is read from viewer/data/real/upfall/.
import { el, C, table, fmt, pct, isNum } from '../util.js';
import { BarPlot } from '../plot.js';
import { real, panel } from './common.js';

const ci = (a, f) => (Array.isArray(a) && isNum(a[0]) ? `[${f(a[0])}, ${f(a[1])}]` : '');
const p1 = (v) => pct(v, 1);
const small = (t) => el('span', { text: t, style: { color: C.muted, fontSize: '11.5px' } });
const two = (a, b) => el('span', { style: { display: 'inline-block', textAlign: 'right' } }, a, el('br'), small(b));
const NAMES = { waist_gbm: 'Waist only (GBM)', camera_gbm: 'Camera only (GBM)', waist_camera_gbm: 'Waist + camera (GBM)' };

export async function upfallSection(host) {
  const r = await real('upfall/results_upfall.json');
  host.append(el('h3', { text: 'UP-Fall: waist vs camera vs both (pre-registered)', style: { fontSize: '15px', marginTop: '22px' } }));
  if (!r || r.label !== 'RECORDED') { host.append(el('div.pending', 'TBD: the UP-Fall run has not finished (real/upfall/results_upfall.json).')); return; }
  host.append(el('p.note', el('b', 'What the camera is here: '),
    'UP-Fall publishes one optical-flow value per camera per frame (two fixed cameras). Its 20×20 grid repeats the same value in all 400 cells, so this row tests a camera motion signal, not a pose or silhouette model. ',
    `${r.n_participants} young adults, leave-one-participant-out: each person is scored once by a model and threshold chosen without them. Same windows for all three rows; Alert threshold tuned for ${fmt(r.fa_target_alert_per_hour, 1)} false prompt per hour (PLACEHOLDER), as for SisFall.`));
  const rows = Object.entries(r.rows).map(([id, v]) => Object.assign({ _id: id }, v));
  const cueCell = (v) => {
    const c = v.cue_minus_impact_marker_s;
    return c && isNum(c.median) ? two(`${fmt(c.median, 2, { sign: true })} s`, `before ${c.before} / at or after ${c.at_or_after} of ${c.n}`) : 'TBD';
  };
  const onCell = (v) => {
    const c = v.cue_minus_onset_s;
    return c && isNum(c.median) ? two(`${fmt(c.median, 2, { sign: true })} s`, `IQR ${fmt(c.q25, 2)} – ${fmt(c.q75, 2)}`) : 'TBD';
  };
  host.append(table('RECORDED', [
    { key: (v) => two(NAMES[v._id] || v._id, (v.inputs || []).join(' + ')), label: 'row', cls: 'txt namecol' },
    { key: (v) => two(p1(v.sensitivity_fall), `${ci(v.sensitivity_fall_ci95, p1)} · ${v.falls_detected} of ${v.n_falls}`), label: 'falls detected [95% CI]', num: true },
    { key: (v) => two(`${fmt(v.false_prompts_per_hour, 2)} / h`, `${ci(v.false_prompts_per_hour_ci95, (x) => fmt(x, 2))} · ${v.false_prompts} in ${fmt(v.everyday_hours, 2)} h`), label: 'false prompts/h [95% CI]', num: true },
    { key: onCell, label: 'cue − annotated onset', num: true, def: 'Median cue time minus the first frame the dataset tags as falling, on detected falls.' },
    { key: cueCell, label: 'cue − impact marker', num: true, def: 'Median cue time minus the peak belt acceleration inside the falling segment (automatic marker).' },
    { key: (v) => two(p1(v.share_of_all_falls_cued_before_impact_marker), ci(v.share_of_all_falls_cued_before_impact_marker_ci95, p1)), label: 'all falls cued before impact', num: true },
    { key: (v) => fmt(v.auroc_window, 3), label: 'AUROC (win.)', num: true },
  ], rows, { className: 'ablation' }));

  const types = Object.keys((rows[0] || {}).by_fall_type || {});
  if (types.length) {
    const bp = new BarPlot(host, { label: 'RECORDED', title: 'Falls detected, by fall type', height: 220, vLabel: 'share of falls', vFmt: (v) => pct(v, 0) });
    const col = { waist_gbm: C.cyan, camera_gbm: C.violet, waist_camera_gbm: C.amber };
    bp.set({ categories: types, legend: true, valueLabels: false,
      series: rows.map((v) => ({ name: NAMES[v._id] || v._id, color: col[v._id] || C.blue,
        values: types.map((t) => (v.by_fall_type[t].n ? v.by_fall_type[t].detected / v.by_fall_type[t].n : null)) })) });
  }

  const o = r.onset_to_impact;
  if (o) {
    const trows = [Object.assign({ _t: 'all falls' }, o.all), ...Object.entries(o.by_fall_type).map(([t, v]) => Object.assign({ _t: t }, v))];
    host.append(panel('Annotated onset to impact: the time a launch has at most', 'RECORDED',
      el('p.note', { text: `Model-free. Onset = the first frame UP-Fall's annotators tagged as falling; impact = the peak belt acceleration after it (automatic marker, ~18 frames per second). This is the whole fall; a trigger always comes later than the onset. The dataset's falling tag itself lasts a median ${fmt(o.falling_tag_duration_s.median, 2)} s.` }),
      table('RECORDED', [
        { key: '_t', label: 'fall type', cls: 'txt' },
        { key: 'n', label: 'falls', num: true },
        { key: (v) => `${fmt(v.median, 2)} s`, label: 'median', num: true },
        { key: (v) => `${fmt(v.q25, 2)} – ${fmt(v.q75, 2)} s`, label: 'IQR', num: true },
        { key: (v) => `${fmt(v.min, 2)} – ${fmt(v.max, 2)} s`, label: 'range', num: true },
      ], trows)));
  }
}
