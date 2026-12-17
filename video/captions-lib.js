// Shared by video.js (browser) and make_srt.mjs (node), so burned-in captions and .srt files
// are produced by the same code from the same data. Caption text never contains typed data
// values: it uses placeholders {path|format} resolved against the simulation JSON files.
//
//   {unsteady.risk.cue_s|s1}        -> "10.0 s"
//   {ordinary.cam.names.length}     -> "25"
//   {unsteady.risk.timing|upper}    -> "BEFORE"

export function getPath(ctx, p) {
  let v = ctx;
  for (const k of p.split('.')) {
    if (v === null || v === undefined) return undefined;
    v = v[k];
  }
  return v;
}

export function fmt(v, f) {
  if (v === null || v === undefined) return null;
  if (!f) return typeof v === 'number' ? String(+v.toFixed(3)) : String(v);
  const m = /^([sn])(\d)$/.exec(f);
  if (m) return Number(v).toFixed(+m[2]) + (m[1] === 's' ? ' s' : '');
  if (f === 'upper') return String(v).toUpperCase();
  if (f === 'lower') return String(v).toLowerCase();
  if (f === 'pct') return Math.round(100 * v) + '%';
  return String(v);
}

export function resolve(text, ctx) {
  return text.replace(/\{([a-zA-Z0-9_.]+)(?:\|([a-z0-9]+))?\}/g, (_, p, f) => {
    const out = fmt(getPath(ctx, p), f);
    if (out === null) throw new Error(`caption placeholder {${p}} has no value in the data`);
    return out;
  });
}

export function buildCtx({ ordinary, unsteady, fall, sources, features = null, results = null }) {
  const sims = [ordinary, unsteady, fall];
  const L = fall.robot.launcher, ft = L.config.fast_trigger;
  const Lu = unsteady.robot.launcher;
  const gbm = results && (results.ablation || []).find((r) => r.id === 'waist_gbm');
  return {
    ordinary, unsteady, fall, sources,
    rates: ordinary.rates_hz,
    datasets: sources.datasets.map((d) => d.name).join('; '),
    baseSpeedMax: Math.max(...sims.flatMap((s) => s.robot.base_speed_mps)).toFixed(1),
    caregiverMax: Math.max(...[ordinary, unsteady].flatMap((s) => s.risk.caregiver)),
    window_s: features ? features.window_s : null,
    launch: {
      thr: ft.roll_rate_dps, hold: ft.hold_s, cam: ft.camera_side_lean_deg,
      armed: L.armed_s, armedSide: L.armed_side.find(Boolean) || null, trigger: L.trigger_s, impact: fall.truth.impact_mark, inPlace: L.in_place_s,
      budget: L.budget_s, deploy: L.deploy_s, latch: L.latch_delay_s, side: L.side, fallSide: fall.truth.fall_side,
      gap: L.margin_s === null ? null : Math.abs(L.margin_s),
      relation: L.margin_s === null ? null : (L.margin_s < 0 ? 'after' : 'before'),
      caregiver: fall.robot.fall_detected_s,
    },
    unsteadyLaunch: {
      armedSide: Lu.armed_side.find(Boolean) || null,
      outcome: Lu.trigger_s === null ? 'the fast trigger never fires and nothing is launched' : `the fast trigger fires at ${Lu.trigger_s.toFixed(2)} s`,
    },
    real: gbm && gbm.cue_minus_impact_marker_s ? gbm.cue_minus_impact_marker_s : null,
  };
}

function ts(s) {
  const ms = Math.round(s * 1000);
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), sec = Math.floor((ms % 60000) / 1000);
  const p = (x, n = 2) => String(x).padStart(n, '0');
  return `${p(h)}:${p(m)}:${p(sec)},${p(ms % 1000, 3)}`;
}

export function toSrt(list, ctx) {
  return list.map((c, i) => `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${resolve(c.text, ctx)}\n`).join('\n');
}
