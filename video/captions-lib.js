// Shared by video.js (browser) and make_srt.mjs (node), so burned-in captions and .srt files
// are produced by the same code from the same data. Caption text never contains typed data
// values: it uses placeholders {path|format} resolved against the data files.
//
//   {fall.robot.trigger.trigger_s|s2}                  -> "12.11 s"
//   {v4.preimpact.test.pre_impact_fraction|pct}        -> "92%"
//   {k.dir.vsRef.difference|sp1}                       -> "+2.3"   (percentage points)
//   {v4.preimpact.test.lead_s.median|ms}               -> "335 ms"
//
// Formats: sN (N decimals + " s"), nN (N decimals), pct (whole percent), pN (percent, N decimals),
// spN (signed percentage points, N decimals), ms (seconds -> whole milliseconds), upper, lower,
// dN (degrees, N decimals, with a true minus sign: -4.5 -> "−4.5°").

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
  if (typeof v === 'number' && !Number.isFinite(v)) return null;
  if (typeof v === 'object') return null;   // never print [object Object]
  if (!f) return typeof v === 'number' ? String(+v.toFixed(3)) : String(v);
  let m = /^([sn])(\d)$/.exec(f);
  if (m) return Number(v).toFixed(+m[2]) + (m[1] === 's' ? ' s' : '');
  m = /^p(\d)$/.exec(f);
  if (m) return (100 * v).toFixed(+m[1]) + '%';
  m = /^sp(\d)$/.exec(f);
  if (m) { const x = 100 * v; return (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(+m[1]); }
  m = /^d(\d)$/.exec(f);
  if (m) { const t = Number(v).toFixed(+m[1]); return (Number(t) < 0 ? '−' + t.slice(1) : t) + '°'; }
  if (f === 'ms') return Math.round(1000 * v) + ' ms';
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

const orList = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} or ${a[a.length - 1]}`);

// The result files are exposed under the math manifest's own root names (v4, v4up, v5, r3) as the
// full parsed JSON, so loadMathContext (video/math-panels.js) re-uses them. Lookups the placeholder
// syntax cannot spell (keys with '-', ',' or spaces) and a few differences of two data values are
// derived under `k` from the data; nothing here is a typed result.
export function buildCtx({ ordinary, unsteady, fall, sources, features = null, v4 = null, v4up = null, v5 = null, upfall = null, r3 = null,
  alt = null, altcfg = null, popt = null }) {
  const sims = [ordinary, unsteady, fall];
  const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const tr = fall.robot.trigger || {};
  const S = fall.robot.staging || {};
  const ev = S.events || {};
  const k = {
    trig: {
      s: num(tr.trigger_s), side: tr.side || null, impact: num(fall.truth.impact_mark), onset: num(fall.truth.onset_mark),
      headStart: num(tr.trigger_s) !== null && num(fall.truth.impact_mark) !== null ? fall.truth.impact_mark - tr.trigger_s : null,
      detected: num(fall.robot.fall_detected_s), cue: num(fall.risk.cue_s), fallSide: fall.truth.fall_side || null,
    },
    stage: {
      start: num(ev.start_s), staged: num(ev.staged_s), rise: num(fall.truth.rise_start),
      before: num(ev.staged_s) !== null && num(fall.truth.rise_start) !== null ? fall.truth.rise_start - ev.staged_s : null,
      seatConfirm: S.rules ? num(S.rules.seat_confirm_s) : null,
      awayM: S.rules ? num(S.rules.away_m) : null, awayS: S.rules ? num(S.rules.away_s) : null,
      pathClear: S.rules ? S.rules.path_clear : null,
      speed: S.design && S.design.cart ? num(S.design.cart.speed_mps) : null,
      stops: S.design && S.design.cart ? S.design.cart.stops : null,
      drive: S.design && S.design.cart ? S.design.cart.drive : null,
      unfold: S.design && S.design.cushion ? S.design.cushion.unfold : null,
      fill: S.design && S.design.cushion ? S.design.cushion.fill : null,
    },
    caregiver: {
      fields: (fall.robot.caregiver_message && fall.robot.caregiver_message.fields || []).join(' and '),
      excluded: orList(fall.robot.caregiver_message && fall.robot.caregiver_message.excluded || []),
    },
  };
  if (v5 && v5.selection && v5.test) {
    const ad = v5.selection.adopted, ref = v5.selection.reference;
    const pd = v5.test.paired_difference_at_v4_trigger || {};
    const sig = (p) => {
      if (!p || !p.ci95_participant_bootstrap) return null;
      const [lo, hi] = p.ci95_participant_bootstrap;
      const excl = lo > 0 || hi < 0;
      return { difference: p.difference, lo, hi, excludesZero: excl,
        verdict: excl ? '95% interval excludes zero' : '95% interval includes zero: not significant' };
    };
    const at = (id) => (v5.test.by_candidate[id] || {}).trig4 || null;
    const base = (v5.test.baselines || {}).trig4 || {};
    k.dir = {
      adopted: ad, reference: ref, model: at(ad), ref: at(ref), v3: at('A3'),
      vsRef: sig(pd[`${ad}-${ref}`]), vsV3: sig(pd[`${ad}-A3`]),
      majority: num(base.majority), activity: num(base.activity_only),
      baselinesEqual: num(base.majority) !== null && base.majority === base.activity_only,
      averageOf: ((v5.candidates[ad] || {}).average_of || []).join(' + '),
      oof: (v5.selection.out_of_fold || {})[ad] || null,
    };
    // the averaged members: the network is the one with a parameter count, the other is the trees
    const mem = ((v5.candidates[ad] || {}).average_of || []).map((id) => ({ id, ...(v5.candidates[id] || {}) }));
    k.dir.cnn = mem.find((m) => typeof m.parameters === 'number') || null;
    k.dir.tree = mem.find((m) => typeof m.parameters !== 'number') || null;
    const pc = (x) => Math.round(100 * x) + '%';
    k.dir.baselineText = k.dir.majority === null ? null : k.dir.baselinesEqual
      ? `${pc(k.dir.majority)}, the same as the activity-only baseline`
      : `${pc(k.dir.majority)}; activity-only baseline: ${pc(k.dir.activity)}`;
  }
  if (v4up && v4up.alert_rows) {
    k.up = { waist: v4up.alert_rows.waist_v4 || null, both: v4up.alert_rows.waist_camera_v4 || null };
  }
  // The two PROPOSED protections (docs/design/alternatives.json, config/design_alternatives.json,
  // docs/design/projectile_opt.json). The settings shown for the simulated fall are the config's own
  // choices, picked the same way as viewer/js/live/protection.js defaultSettings: the middle of the
  // PLACEHOLDER inflation sweep and the value a third of the way into the flight-time grid. video.js passes
  // them to protectionPlan and stops if the plan is not in time.
  if (alt && altcfg) {
    const pick = (a, at) => { const v = (a || []).filter((x) => num(x) !== null).sort((x, y) => x - y); return v.length ? v[Math.floor((v.length - 1) * at)] : null; };
    const near = (rows, key, v) => (rows || []).find((r) => v !== null && Math.abs(r[key] - v) < 1e-9) || null;
    const AB = altcfg.airbag || {}, PB = altcfg.projectile || {};
    const BT = AB.bluetooth || {};
    const inflation = pick(AB.inflation_s_sweep, 1 / 2);
    const flight = pick(PB.flight_time_grid_s, 1 / 3);
    const brow = near(alt.airbag && alt.airbag.rows, 'inflation_s', inflation);
    const prow = near(alt.projectile && alt.projectile.rows, 'flight_s', flight);
    const trig = k.trig.s, imp = k.trig.impact;
    const full = trig !== null && inflation !== null ? trig + inflation : null;
    const lat = num(PB.latch_s), stl = num(PB.settle_s);
    const settled = trig !== null && flight !== null && lat !== null && stl !== null ? trig + lat + flight + stl : null;
    k.bag = {
      inflation, full, margin: full !== null && imp !== null ? imp - full : null,
      ble: num(BT.latency_s), link: BT.link || null,
      carries: BT.carries || [], never: orList(BT.never_carries || []), neverList: BT.never_carries || [],
      onBelt: brow ? brow.share_on_belt : null, viaRobot: brow ? brow.share_via_robot : null,
      nFalls: num(alt.n_falls), ceiling: num(alt.ceiling_share),
    };
    k.proj = {
      flight, latch: lat, settle: stl, settled, margin: settled !== null && imp !== null ? imp - settled : null,
      launch: trig !== null && lat !== null ? trig + lat : null,
      share: prow ? prow.share_in_time : null, row: prow,
      dist: alt.projectile ? num(alt.projectile.distance_m) : null,
    };
    if (popt && popt.optimal) {
      const th = popt.optimal.theta;
      k.proj.opt = popt.optimal;
      k.proj.optDown = Math.abs(th);
      k.proj.optDir = th < 0 ? 'below' : 'above';
      k.proj.optKmh = popt.optimal.v0 * 3.6;
      k.proj.sur = popt.surrogate || null;
    }
  }
  return {
    ordinary, unsteady, fall, sources, v4, v4up, v5, upfall, r3, alt, altcfg, popt, k,
    rates: ordinary.rates_hz,
    datasets: sources.datasets.map((d) => d.name).join('; '),
    baseSpeedMax: Math.max(...sims.flatMap((s) => s.robot.base_speed_mps)).toFixed(1),
    window_s: features ? features.window_s : null,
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
