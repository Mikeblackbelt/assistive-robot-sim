// Protection plans for the live simulation: which protection is shown and when it is in place.
//
//   carts      - design revision 3 (DESIGN): two carts stage the cushions while the person is seated;
//   airbag     - PROPOSED, not built or tested: a wearable hip airbag belt; the belt runs the trigger and
//                talks to the robot over Bluetooth LE (config/design_alternatives.json "airbag");
//   projectile - PROPOSED, best-case physics only, not built or tested (bench tests planned, never toward
//                a person): a folded cushion fired from the robot's front corner to the simulated pelvis
//                landing point (config/design_alternatives.json "projectile").
//
// Pure functions only (no DOM): the inputs are the parsed scenario file (viewer/data/sim_*.json), the
// parsed config/design_alternatives.json, the parsed docs/design/r3_timing.json and the user's settings.
// Nothing here is a typed result: times, sizes and masses come from those files; only the slider ranges
// below are chosen here (to sweep around the config's PLACEHOLDER values).
//
// The projectile physics is a line-by-line port of scripts/alternatives_physics.py: a point mass from the
// launch point to the landing point in flight time T, with quadratic drag F = -1/2 rho Cd A |v| v (RK4 with
// dt = 2e-4 s, launch velocity found by Newton iteration on the miss distance, finite-difference Jacobian).

export const G = 9.81; // m/s^2, as scripts/alternatives_physics.py

/** Slider ranges (s): chosen for the page, around the PLACEHOLDER sweep / grid of the config. */
export const RANGES = {
  inflation: { min: 0.04, max: 0.3, step: 0.01 },
  flight: { min: 0.06, max: 0.5, step: 0.01 },
};
export const MODES = ['carts', 'airbag', 'projectile'];

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const get = (o, ...p) => p.reduce((a, k) => (a == null ? undefined : a[k]), o);

// ------------------------------------------------------------------ projectile physics (port)
/** Drag-free closed form (alternatives_physics.no_drag). */
export function noDrag(d, h0, T) {
  const vx = d / T;
  const vz = (0.5 * G * T * T - h0) / T;
  const vzEnd = vz - G * T;
  const v0 = Math.hypot(vx, vz);
  const apex = h0 + (vz > 0 ? (vz * vz) / (2 * G) : 0);
  return { v0, angleDeg: (Math.atan2(vz, vx) * 180) / Math.PI, vImpact: Math.hypot(vx, vzEnd), apex };
}

/**
 * Integrate x, z with quadratic drag (k = rho Cd A / (2 m)) for time T from [0, h0] at velocity v = [vx, vz]
 * (alternatives_physics.fly). Returns { s: [x, z, vx, vz], apex }; with `record` > 0 also
 * path: [[t, x, z], ...] every `record` steps (and the end point).
 */
export function fly(v, h0, T, k, dt = 2e-4, record = 0) {
  let s = [0, h0, v[0], v[1]];
  const f = (q) => { const sp = Math.hypot(q[2], q[3]); return [q[2], q[3], -k * sp * q[2], -G - k * sp * q[3]]; };
  const n = Math.max(1, Math.round(T / dt));
  const h = T / n;
  let apex = h0;
  const path = record ? [[0, s[0], s[1]]] : null;
  for (let i = 0; i < n; i++) {
    const a = f(s);
    const b = f(s.map((x, j) => x + (h / 2) * a[j]));
    const c = f(s.map((x, j) => x + (h / 2) * b[j]));
    const e = f(s.map((x, j) => x + h * c[j]));
    s = s.map((x, j) => x + (h / 6) * (a[j] + 2 * b[j] + 2 * c[j] + e[j]));
    apex = Math.max(apex, s[1]);
    if (record && ((i + 1) % record === 0 || i === n - 1)) path.push([(i + 1) * h, s[0], s[1]]);
  }
  return { s, apex, path };
}

/** Launch velocity that lands at horizontal distance d (z = 0) after T, with drag (alternatives_physics.with_drag). */
export function withDrag(d, h0, T, k) {
  const nd = noDrag(d, h0, T);
  let v = [d / T, nd.v0 * Math.sin((nd.angleDeg * Math.PI) / 180)];
  for (let it = 0; it < 40; it++) {
    const { s } = fly(v, h0, T, k);
    const miss = [s[0] - d, s[1]];
    if (Math.hypot(miss[0], miss[1]) < 1e-6) break;
    const J = [[0, 0], [0, 0]];
    for (let j = 0; j < 2; j++) {
      const dv = [0, 0]; dv[j] = 1e-4;
      const s2 = fly([v[0] + dv[0], v[1] + dv[1]], h0, T, k).s;
      J[0][j] = (s2[0] - d - miss[0]) / 1e-4;
      J[1][j] = (s2[1] - miss[1]) / 1e-4;
    }
    // v -= J^-1 miss (2 x 2)
    const det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
    if (!fin(det) || det === 0) break;
    v = [v[0] - (J[1][1] * miss[0] - J[0][1] * miss[1]) / det, v[1] - (-J[1][0] * miss[0] + J[0][0] * miss[1]) / det];
  }
  const { s, apex } = fly(v, h0, T, k);
  return {
    v: v.slice(), v0: Math.hypot(v[0], v[1]), angleDeg: (Math.atan2(v[1], v[0]) * 180) / Math.PI,
    vImpact: Math.hypot(s[2], s[3]), apex, miss: Math.hypot(s[0] - d, s[1]),
  };
}

// ------------------------------------------------------------------ coverage of RECORDED head starts
/**
 * C(tau): share of the RECORDED held-out falls whose head start is at least tau, linearly interpolated on the
 * coverage curve of docs/design/r3_timing.json (the source alternatives_physics.py uses: v4, else v3).
 * Like numpy.interp it holds the end values outside the curve; `beyond` says tau is past its last point.
 */
export function coverageFrom(timing) {
  const srcs = get(timing, 'sources') || {};
  const key = Array.isArray(get(srcs, 'v4', 'curve')) ? 'v4' : Array.isArray(get(srcs, 'v3', 'curve')) ? 'v3' : null;
  if (!key) return null;
  const pts = srcs[key].curve.filter((q) => fin(q.mechanism_s) && fin(q.share_of_falls))
    .map((q) => ({ x: q.mechanism_s, y: q.share_of_falls })).sort((a, b) => a.x - b.x);
  if (!pts.length) return null;
  const at = (tau) => {
    if (!fin(tau)) return { share: null, beyond: false };
    if (tau <= pts[0].x) return { share: pts[0].y, beyond: false };
    const last = pts[pts.length - 1];
    if (tau > last.x + 1e-12) return { share: last.y, beyond: true };
    for (let i = 1; i < pts.length; i++) {
      if (tau <= pts[i].x + 1e-12) {
        const a = pts[i - 1], b = pts[i];
        const u = b.x === a.x ? 1 : (tau - a.x) / (b.x - a.x);
        return { share: a.y + u * (b.y - a.y), beyond: false };
      }
    }
    return { share: last.y, beyond: false };
  };
  return { source: key, nFalls: srcs[key].n_falls, file: srcs[key].file || null, ceiling: pts[0].y, curveEnd: pts[pts.length - 1].x, at };
}

// ------------------------------------------------------------------ plans
/** Default settings: the middle of the config's PLACEHOLDER inflation sweep and a flight-time grid value. */
export function defaultSettings(alt) {
  const sw = (get(alt, 'airbag', 'inflation_s_sweep') || []).filter(fin);
  const grid = (get(alt, 'projectile', 'flight_time_grid_s') || []).filter(fin);
  const mid = (a, fb) => (a.length ? a[Math.floor((a.length - 1) / 2)] : fb);
  // flight: a fast value from the grid (about a third of the way in), so the demo fall opens on a launch that arrives in time
  const fast = (a, fb) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) / 3)] : fb);
  return { inflationS: mid(sw, 0.12), viaRobot: false, flightS: fast(grid, 0.12) };
}

function assistAt(d, t) {
  const R = d && d.risk, A = d && d.robot && d.robot.assist_mode;
  if (!R || !Array.isArray(R.t) || !Array.isArray(A)) return null;
  let idx = -1;
  for (let i = 0; i < R.t.length; i++) if (R.t[i] <= t + 1e-9) idx = i; else break;
  return A[Math.max(0, idx)] === 1;
}

const pathCache = new Map();

/**
 * The plan for one mode on one scenario. Fields (null when not applicable):
 *   mode, status: 'ok' | 'no-trigger' | 'assist-off' | 'no-config' | 'no-target',
 *   triggerS, side, impactS, headStart (impact mark - trigger), startS (mechanism starts), readyS (fully
 *   protective), marginS (impactS - readyS), inTime, tau (mechanism time from the trigger, for the coverage),
 *   coverage { share, beyond, nFalls, source }, events [{ key, t, label }],
 *   airbag { inflationS, viaRobot, bleS, startS, fullS } | projectile { ...physics, launchS, landS, settledS,
 *   path: { t: Float64Array, x, y, z } (data frame, seconds from launch) } | carts { stagedS, riseS }.
 */
export function protectionPlan({ mode, d, alt, timing, settings }) {
  const m = MODES.includes(mode) ? mode : 'carts';
  const set = { ...defaultSettings(alt), ...(settings || {}) };
  const T = get(d, 'robot', 'trigger') || {};
  const tr = get(d, 'truth') || {};
  const triggerS = fin(T.trigger_s) ? T.trigger_s : null;
  const impactS = fin(tr.impact_mark) ? tr.impact_mark : null;
  const cov = coverageFrom(timing);
  const plan = {
    mode: m, status: 'ok', triggerS, side: T.side || null, impactS,
    headStart: triggerS !== null && impactS !== null ? impactS - triggerS : null,
    startS: null, readyS: null, marginS: null, inTime: null, tau: null, coverage: null, events: [],
    airbag: null, projectile: null, carts: null,
  };
  const covAt = (tau) => (cov ? { ...cov.at(tau), nFalls: cov.nFalls, source: cov.source, ceiling: cov.ceiling } : null);
  if (m === 'carts') {
    const ev = get(d, 'robot', 'staging', 'events') || {};
    plan.carts = { stagedS: fin(ev.staged_s) ? ev.staged_s : null, riseS: fin(tr.rise_start) ? tr.rise_start : null };
    plan.readyS = plan.carts.stagedS;
    plan.tau = 0;
    plan.coverage = covAt(0);
    if (triggerS === null) plan.status = 'no-trigger';
    if (impactS !== null && plan.readyS !== null) { plan.marginS = impactS - plan.readyS; plan.inTime = plan.marginS >= 0; }
    return plan;
  }
  const A = get(alt, m);
  if (!A) { plan.status = 'no-config'; return plan; }
  if (m === 'airbag') {
    const ble = get(A, 'bluetooth', 'latency_s');
    const inf = fin(set.inflationS) ? set.inflationS : null;
    const via = !!set.viaRobot;
    plan.tau = inf !== null ? inf + (via && fin(ble) ? ble : 0) : null;
    plan.airbag = { inflationS: inf, viaRobot: via, bleS: fin(ble) ? ble : null, startS: null, fullS: null };
  } else {
    const flight = fin(set.flightS) ? set.flightS : null;
    const latch = A.latch_s, settle = A.settle_s;
    plan.tau = [flight, latch, settle].every(fin) ? latch + flight + settle : null;
    // the launcher's place is known without a trigger (drawn loaded); the path only after one
    const lp0 = A.launch_point_xy;
    plan.projectile = { flightS: flight, latchS: fin(latch) ? latch : null, settleS: fin(settle) ? settle : null,
      launchXY: Array.isArray(lp0) && lp0.every(fin) ? lp0.slice() : null, h0: fin(A.launch_height_m) ? A.launch_height_m : null, path: null };
  }
  plan.coverage = covAt(plan.tau);
  if (triggerS === null) { plan.status = 'no-trigger'; return plan; }
  if (assistAt(d, triggerS) === false) { plan.status = 'assist-off'; return plan; }

  if (m === 'airbag') {
    const B = plan.airbag;
    if (B.inflationS === null) { plan.status = 'no-config'; return plan; }
    B.startS = triggerS + (B.viaRobot && B.bleS !== null ? B.bleS : 0);
    B.fullS = B.startS + B.inflationS;
    plan.startS = B.startS; plan.readyS = B.fullS;
    plan.events = [
      { key: 'bag_start', t: B.startS, label: 'airbag inflating' },
      { key: 'bag_full', t: B.fullS, label: 'airbag full' },
    ];
  } else {
    const P = plan.projectile;
    const lp = A.launch_point_xy, h0 = A.launch_height_m, mass = A.mass_kg;
    const tgt = get(tr, 'landing_points', 'pelvis');
    if (!Array.isArray(tgt) || !tgt.every(fin)) { plan.status = 'no-target'; return plan; }
    if (!Array.isArray(lp) || !lp.every(fin) || ![h0, mass, A.drag_cd, A.frontal_area_m2, A.air_density_kgm3, P.flightS, P.latchS, P.settleS].every(fin)) {
      plan.status = 'no-config'; return plan;
    }
    const dist = Math.hypot(tgt[0] - lp[0], tgt[1] - lp[1]);
    const k = (A.air_density_kgm3 * A.drag_cd * A.frontal_area_m2) / (2 * mass);
    const key = [dist, h0, P.flightS, k].join('|');
    let sol = pathCache.get(key);
    if (!sol) {
      const wd = withDrag(dist, h0, P.flightS, k);
      const rec = Math.max(1, Math.round(P.flightS / 2e-4 / 120)); // ~120 recorded points along the path
      const { path } = fly(wd.v, h0, P.flightS, k, 2e-4, rec);
      sol = { wd, path };
      if (pathCache.size > 64) pathCache.clear();
      pathCache.set(key, sol);
    }
    const ux = (tgt[0] - lp[0]) / dist, uy = (tgt[1] - lp[1]) / dist;
    const n = sol.path.length;
    const path = { t: new Float64Array(n), x: new Float64Array(n), y: new Float64Array(n), z: new Float64Array(n) };
    sol.path.forEach(([t, x, z], i) => { path.t[i] = t; path.x[i] = lp[0] + ux * x; path.y[i] = lp[1] + uy * x; path.z[i] = Math.max(0, z); });
    const wd = sol.wd;
    Object.assign(P, {
      launchXY: lp.slice(), targetXY: tgt.slice(), h0, mass, k, dist, dir: [ux, uy],
      v0: wd.v0, angleDeg: wd.angleDeg, apex: wd.apex, vImpact: wd.vImpact, miss: wd.miss,
      keLaunch: 0.5 * mass * wd.v0 * wd.v0, keImpact: 0.5 * mass * wd.vImpact * wd.vImpact,
      launchS: triggerS + P.latchS, path,
    });
    P.landS = P.launchS + P.flightS;
    P.settledS = P.landS + P.settleS;
    plan.startS = P.launchS; plan.readyS = P.settledS;
    plan.events = [
      { key: 'launch', t: P.launchS, label: 'launch' },
      { key: 'land', t: P.landS, label: 'lands' },
      { key: 'settled', t: P.settledS, label: 'settled' },
    ];
  }
  if (impactS !== null) { plan.marginS = impactS - plan.readyS; plan.inTime = plan.marginS >= 0; }
  return plan;
}

/** Position of the projectile cushion at scene time t: { phase: 'loaded' | 'flight' | 'landed' | 'settled', x, y, z, settle (0..1) }. */
export function projectileAt(plan, t) {
  const P = plan && plan.projectile;
  if (!P || !P.path) return null;
  const { path } = P;
  const n = path.t.length;
  if (t < P.launchS) return { phase: 'loaded', x: path.x[0], y: path.y[0], z: path.z[0], settle: 0, u: 0 };
  const tau = t - P.launchS;
  if (tau >= P.flightS) {
    const settle = P.settleS > 0 ? Math.min(1, (t - P.landS) / P.settleS) : 1;
    return { phase: settle >= 1 ? 'settled' : 'landed', x: path.x[n - 1], y: path.y[n - 1], z: 0, settle, u: 1 };
  }
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (path.t[mid] <= tau) lo = mid; else hi = mid; }
  const a = path.t[hi] > path.t[lo] ? (tau - path.t[lo]) / (path.t[hi] - path.t[lo]) : 0;
  const L = (arr) => arr[lo] + (arr[hi] - arr[lo]) * a;
  return { phase: 'flight', x: L(path.x), y: L(path.y), z: L(path.z), settle: 0, u: tau / P.flightS };
}

/** Airbag inflation fraction at scene time t (0 folded .. 1 full); null without a deployment. */
export function airbagAt(plan, t) {
  const B = plan && plan.airbag;
  if (!B || !fin(B.startS) || !fin(B.fullS)) return null;
  if (t < B.startS) return 0;
  return B.fullS > B.startS ? Math.min(1, (t - B.startS) / (B.fullS - B.startS)) : 1;
}
