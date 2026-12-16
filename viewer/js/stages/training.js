import { el, C, load, seg, table, fmt, isNum, kv, badge } from '../util.js';
import { Plot } from '../plot.js';
import { panel, stat, PENDING } from './common.js';

export const what = `
<p>The model is <strong>gradient-boosted trees</strong> (scikit-learn HistGradientBoosting) on the waist-IMU window features, trained as a batch job on the cluster (arrow). The job logs the training and validation loss after every boosting round to <code>metrics.jsonl</code>, and writes a <strong>run manifest</strong>: seed, config hash, dataset version, code commit, hardware and duration.</p>
<p>The best number of rounds is the one with the lowest validation loss; the final model is refit with exactly that many rounds. A small <strong>smoke run</strong> on a handful of participants checked the whole chain first.</p>`;

export const why = `
<p>A result is only worth reporting if it can be reproduced. The manifest pins every input that could change the numbers; the per-round log shows whether the model was still improving or had started to overfit (validation loss rising while training loss keeps falling).</p>`;

function groupRounds(ev) {
  const by = {};
  for (const e of ev) if (e.event === 'round') (by[e.model] = by[e.model] || []).push(e);
  for (const k in by) by[k].sort((a, b) => a.round - b.round);
  return by;
}

function lossPlot(host, rounds, stop, label, title, height = 250) {
  const p = new Plot(host, { label, title, height, xLabel: 'boosting round', yLabel: 'log loss', y2: { label: 'val AUROC', color: C.mint } });
  if (!rounds || !rounds.length) { p.setPending(PENDING); p.draw(); return p; }
  const x = rounds.map((r) => r.round);
  p.line({ x, y: rounds.map((r) => r.train_loss), color: C.cyan, name: 'train loss', width: 1.6 });
  p.line({ x, y: rounds.map((r) => r.val_loss), color: C.amber, name: 'validation loss', width: 1.6 });
  const au = rounds.filter((r) => isNum(r.val_auroc));
  if (au.length) p.scatter({ x: au.map((r) => r.round), y: au.map((r) => r.val_auroc), y2: true, color: C.mint, r: 3, name: 'val AUROC' });
  if (stop) {
    const last = x[x.length - 1];
    const noStop = isNum(stop.stopped_at) && stop.stopped_at >= last;
    if (isNum(stop.best_round) && stop.best_round >= last) p.vline({ x: stop.best_round, color: C.text, label: `lowest validation loss at the last round (${stop.best_round}): no early stop` });
    else if (isNum(stop.best_round)) p.vline({ x: stop.best_round, color: C.text, label: `lowest validation loss: round ${stop.best_round}` });
    if (!noStop && isNum(stop.stopped_at))
      p.vline({ x: stop.stopped_at, color: C.muted, dash: [4, 3], label: `patience ${stop.patience} would stop at ${stop.stopped_at}`, labelOffset: 16 });
  }
  p.draw();
  return p;
}

/** Plain statement of what the early-stopping event says (never presented as a chosen stop when none happened). */
function stopNote(stop, rounds) {
  const last = rounds && rounds.length ? rounds[rounds.length - 1].round : null;
  const box = el('div.stat-row');
  let headline, detail;
  if (isNum(last) && stop.best_round >= last && stop.stopped_at >= last) {
    headline = `No early stop within ${last} rounds`;
    detail = `Validation loss was still falling at the last round (lowest ${stop.best_val_loss} at round ${stop.best_round}); the patience-${stop.patience} rule never triggered, so the final model uses all ${stop.best_round} rounds. More rounds might still help.`;
  } else if (isNum(last) && stop.stopped_at >= last) {
    headline = `Lowest validation loss at round ${stop.best_round} of ${last}`;
    detail = `The patience-${stop.patience} rule did not trigger within ${last} rounds; the final model is refit with ${stop.best_round} rounds (validation loss ${stop.best_val_loss}).`;
  } else {
    headline = `Lowest validation loss at round ${stop.best_round}`;
    detail = `A patience-${stop.patience} rule would have stopped at round ${stop.stopped_at}; the fit logs all rounds and the final model is refit with ${stop.best_round} rounds (validation loss ${stop.best_val_loss}).`;
  }
  box.append(el('div.stat', { 'data-labeled': '1' }, el('div.k', 'early stopping (metrics.jsonl)'), el('div.v', { text: headline }), el('div.d', { text: detail }),
    el('div', { style: { position: 'absolute', top: '8px', right: '8px' } }, badge('RECORDED'))));
  return box;
}

export async function render(host) {
  const live = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } });
  host.append(live);
  let model = null;
  let timer = 0;

  async function draw(fresh) {
    const [ev, man, prepMan, jobs, sev, sman] = await Promise.all(
      ['real/metrics.jsonl', 'real/manifest.json', 'real/prep_manifest.json', 'real/jobs.json', 'real/smoke_metrics.jsonl', 'real/smoke_manifest.json'].map((p) => load(p, { fresh })));
    live.replaceChildren();
    const have = Array.isArray(ev) && ev.length > 0;
    const finished = have && ev.some((e) => e.event === 'run_end');
    if (!have && !man) live.append(el('div.pending', PENDING + ': the layout below fills in when real/metrics.jsonl and real/manifest.json are copied from the cluster.'));
    else if (!finished) live.append(el('div.pending', 'Run in progress: this view re-reads metrics.jsonl every 20 s.'));

    const hw = (man && man.hardware) || {};
    const rounds = have ? groupRounds(ev) : {};
    const models = Object.keys(rounds);
    if (!model || !models.includes(model)) model = models[0] || null;
    const L = man || have ? 'RECORDED' : 'TBD';
    const gpuCount = hw.gpu_count;
    live.append(el('div.stat-row',
      stat('SLURM job', hw.slurm_job_id || 'TBD', hw.slurm_job_name || '', L),
      stat('partition', hw.partition || 'TBD', '', L),
      stat('GPU', isNum(gpuCount) ? `${gpuCount}` : 'TBD', hw.gpu_type || '', L),
      stat('CPUs', hw.cpus || 'TBD', hw.cpu_model || '', L),
      stat('rounds logged', models.length ? models.map((m) => `${rounds[m].length}`).join(' / ') : 'TBD', models.join(' / '), L),
      stat('status', man ? man.status : (have ? (finished ? 'finished' : 'running') : 'TBD'), man && isNum(man.duration_s) ? `duration ${fmt(man.duration_s, 1)} s` : '', L)));
    if (isNum(gpuCount) && gpuCount === 0) live.append(el('p.note', el('b', 'CPU-only job: '), `the manifest records gpu_count ${gpuCount}. Gradient-boosted trees train quickly on CPU cores, so no GPU was reserved.`));

    const tb = el('div.toolbar');
    if (models.length > 1) tb.append(el('span.lbl', 'model'), seg(models.map((m) => [m, m]), model, (v) => { model = v; draw(false); }));
    live.append(tb);
    const stop = have ? ev.find((e) => e.event === 'early_stopping' && e.model === model) : null;
    const g = el('div.grid2', { style: { gridTemplateColumns: 'minmax(0,1.5fr) minmax(0,1fr)' } });
    live.append(g);
    lossPlot(g, model ? rounds[model] : null, stop, L, model ? `Loss per boosting round: ${model}` : 'Loss per boosting round');
    // event log
    const evBox = el('div.tbl-wrap', { 'data-labeled': '1' });
    evBox.append(el('div.tbl-head', el('span.tbl-title', 'Run events (metrics.jsonl)'), badge(L)));
    const evScroll = el('div.tbl-scroll', { style: { maxHeight: '252px' } });
    evBox.append(evScroll);
    const evRows = have ? ev.filter((e) => e.event !== 'round') : [];
    const t = el('table', el('thead', el('tr', el('th.num', { class: 'num', text: 't (s)' }), el('th', { text: 'event' }), el('th', { text: 'details' }))));
    const body = el('tbody');
    for (const e of evRows) {
      const rest = Object.entries(e).filter(([k]) => !['t', 'event'].includes(k)).map(([k, v]) => `${k}=${typeof v === 'number' ? +v.toPrecision(4) : Array.isArray(v) ? v.join(',') : v}`).join('  ');
      body.append(el('tr', el('td.num', { class: 'num', text: fmt(e.t, 1) }), el('td', { text: e.event }), el('td', { text: rest, style: { whiteSpace: 'normal', minWidth: '240px', overflowWrap: 'anywhere' } })));
    }
    if (!evRows.length) body.append(el('tr', el('td', { colspan: 3, text: 'TBD: no events yet', class: 'tbd' })));
    t.append(body);
    evScroll.append(t);
    g.append(evBox);
    if (stop) live.append(stopNote(stop, rounds[model]));

    // manifest
    const mg = el('div.grid2');
    live.append(mg);
    const mp = panel('Run manifest', man ? 'RECORDED' : 'TBD');
    mg.append(mp);
    if (!man) mp.append(el('div.pending', PENDING + ' (real/manifest.json)'));
    else {
      let dv = man.dataset_version, dvFrom = 'manifest.json';
      if (!dv && prepMan && prepMan.dataset_version) { dv = prepMan.dataset_version; dvFrom = 'prep_manifest.json (training manifest has none)'; }
      const dvText = dv ? Object.entries(dv).filter(([, v]) => v && typeof v === 'object').map(([k, v]) => `${k}${v.commit ? ' commit ' + String(v.commit).slice(0, 10) : ''}${v.archive_sha256 ? ' sha256 ' + String(v.archive_sha256).slice(0, 12) + '…' : ''}`).join(' · ') : 'not recorded';
      const sw = man.software ? Object.entries(man.software).map(([k, v]) => `${k} ${v}`).join(' · ') : null;
      mp.append(kv([
        ['seed', man.seed], ['config hash', man.config_hash], ['dataset version', dvText + (dv ? ` (from ${dvFrom})` : '')],
        ['git commit', man.git_commit], ['SLURM job', hw.slurm_job_id], ['partition', hw.partition], ['CPUs', hw.cpus],
        ['GPU count / type', `${hw.gpu_count ?? 'TBD'} / ${hw.gpu_type ?? 'TBD'}`], ['CPU model', hw.cpu_model], ['software', sw],
        ['duration', isNum(man.duration_s) ? fmt(man.duration_s, 1, { unit: 's' }) : null], ['status', man.status],
      ]));
    }
    const jp = panel('Cluster jobs', jobs ? 'RECORDED' : 'TBD');
    live.append(jp);
    if (jobs && Array.isArray(jobs.jobs)) {
      jp.append(table(null, [
        { key: 'id', label: 'job ID' }, { key: 'name', label: 'name' }, { key: 'kind', label: 'kind' },
        { key: 'status', label: 'status', fmt: (v) => el('span.chip.' + (/COMPLETE/i.test(v) ? 'ok' : /FAIL|CANCEL|TIMEOUT/i.test(v) ? 'fail' : 'cyan'), { text: v }) },
        { key: 'elapsed', label: 'elapsed', num: true },
        { key: (r) => r.outputs || [`exit ${r.exit_code}`, `${r.cpus} CPU`, `${r.gpus} GPU`].join(' · '), label: 'exit · CPUs · GPUs', cls: 'wrap' },
      ], jobs.jobs));
      jp.append(el('p.note', { style: { marginTop: '8px' }, text: [jobs.source, jobs.partition ? `partition ${jobs.partition}` : '', isNum(jobs.gpus_requested) ? `GPUs requested: ${jobs.gpus_requested}` : ''].filter(Boolean).join(' · ') }));
    } else jp.append(el('div.pending', PENDING + ' (real/jobs.json)'));

    // smoke run
    const sp = panel('Smoke run (small first run)', sman || sev ? 'RECORDED' : 'TBD');
    mg.append(sp);
    const sg = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } });
    sp.append(sg);
    const srounds = Array.isArray(sev) ? groupRounds(sev) : {};
    const sm = Object.keys(srounds)[0];
    lossPlot(sg, sm ? srounds[sm] : null, sm ? sev.find((e) => e.event === 'early_stopping' && e.model === sm) : null, sm ? 'RECORDED' : 'TBD', sm ? `Smoke run loss: ${sm}` : 'Smoke run loss', 200);
    if (sman) {
      const sh = sman.hardware || {};
      sg.append(kv([['SLURM job', sh.slurm_job_id], ['status', sman.status], ['duration', isNum(sman.duration_s) ? fmt(sman.duration_s, 1, { unit: 's' }) : null],
        ['rounds (max_iter)', sman.config && sman.config.gbm ? sman.config.gbm.max_iter : null], ['config hash', sman.config_hash], ['git commit', sman.git_commit]]));
    } else sg.append(el('div.pending', PENDING + ' (real/smoke_manifest.json)'));

    clearTimeout(timer);
    if (have && !finished) timer = setTimeout(() => draw(true), 20000);
  }
  await draw(false);
}
