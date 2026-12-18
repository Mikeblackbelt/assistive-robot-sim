"""Choosing the projectile launch angle: physics simulation, optimisation and a fast learned surrogate.

    python scripts/projectile_opt.py            -> docs/design/projectile_opt.json

Not tested on hardware: a best-case study for the proposal (config/design_alternatives.json, projectile).

1. Physics. A folded cushion (point mass m, quadratic drag F = -1/2 rho Cd A |v| v) is launched from height h0
   at angle theta and speed v0 along the line to the target. Trajectories are integrated (RK4, dt = 1 ms) for a
   grid of theta and v0 at once; for each one the range R and time T at floor contact, the apex and the
   landing speed are recorded. Range and time depend only on (theta, v0, h0), so one table serves every target.
2. For a target at distance d and each angle, the speed that lands on the target is found by interpolation in
   R(theta, .). Each candidate (theta, v0(theta)) gets:
     total time      tau = latch + T + settle,   in time for a fall if its head start >= tau
     coverage        C(tau) = share of the RECORDED held-out falls with head start >= tau (v4 trigger)
     landing spread  sigma_along = sqrt((dR/dtheta sigma_theta)^2 + (dR/dv0 sigma_v v0)^2),
                     sigma_across = d sigma_azimuth
     hit probability P = erf(a / (sqrt2 sigma_along)) erf(c / (sqrt2 sigma_across)), a, c = half cushion size
     safety limits   v0 <= v_max, apex <= apex_max, landing energy 1/2 m v_land^2 <= E_max  (PLACEHOLDERS)
   The optimal angle maximises the expected share protected, C(tau) * P, over the angles within the limits.
3. Adapting to the situation. Every fall lands at its own distance and leaves its own head start, so the
   best angle changes. The optimiser is run for many sampled situations (distance, launch height, head start);
   the policy is: among the angles within the limits that arrive in time, the one most likely to hit; if
   none arrives in time, the fastest. A gradient-boosted model is trained on those solutions and tested on
   held-out situations by flying its (theta, v0) through the same physics (landing miss, in-time agreement,
   time per query), so the onboard computer can choose an angle in microseconds.
"""
from __future__ import annotations

import json
import math
import os
import time

import numpy as np
from scipy.interpolate import RegularGridInterpolator
from scipy.special import erf

ROOT = os.path.join(os.path.dirname(__file__), "..")
G = 9.81


def load(rel):
    return json.load(open(os.path.join(ROOT, rel), encoding="utf-8"))


def table(h0, k, thetas_deg, speeds, dt=1e-3, t_max=3.0):
    """Integrate every (theta, v0) at once; return R, T, apex, v_land, gamma_land (descent angle) arrays."""
    th = np.radians(thetas_deg)[:, None]
    v = speeds[None, :]
    x = np.zeros((len(thetas_deg), len(speeds)))
    z = np.full_like(x, h0)
    vx, vz = v * np.cos(th) + 0 * x, v * np.sin(th) + 0 * x
    R, T, apex, vl, gl = (np.full_like(x, np.nan) for _ in range(5))
    apex[:] = h0
    alive = np.ones_like(x, bool)

    def acc(vx, vz):
        s = np.hypot(vx, vz)
        return -k * s * vx, -G - k * s * vz
    t = 0.0
    while alive.any() and t < t_max:
        a1 = acc(vx, vz)
        a2 = acc(vx + dt / 2 * a1[0], vz + dt / 2 * a1[1])
        a3 = acc(vx + dt / 2 * a2[0], vz + dt / 2 * a2[1])
        a4 = acc(vx + dt * a3[0], vz + dt * a3[1])
        nx = x + dt / 6 * ((vx) + 2 * (vx + dt / 2 * a1[0]) + 2 * (vx + dt / 2 * a2[0]) + (vx + dt * a3[0]))
        nz = z + dt / 6 * ((vz) + 2 * (vz + dt / 2 * a1[1]) + 2 * (vz + dt / 2 * a2[1]) + (vz + dt * a3[1]))
        nvx = vx + dt / 6 * (a1[0] + 2 * a2[0] + 2 * a3[0] + a4[0])
        nvz = vz + dt / 6 * (a1[1] + 2 * a2[1] + 2 * a3[1] + a4[1])
        hit = alive & (nz <= 0) & (z > 0)
        if hit.any():
            f = z[hit] / (z[hit] - nz[hit])          # linear interpolation to z = 0 inside the step
            R[hit] = x[hit] + f * (nx[hit] - x[hit])
            T[hit] = t + f * dt
            ux, uz = vx[hit] + f * (nvx[hit] - vx[hit]), vz[hit] + f * (nvz[hit] - vz[hit])
            vl[hit] = np.hypot(ux, uz)
            gl[hit] = np.degrees(np.arctan2(-uz, ux))
            alive &= ~hit
        apex = np.where(alive, np.maximum(apex, nz), apex)
        x, z, vx, vz = nx, nz, nvx, nvz
        t += dt
    return dict(R=R, T=T, apex=apex, vland=vl, gamma=gl)


def per_angle(tab, thetas, speeds, d, opt, m):
    """For a target distance d: the landing speed solution for every angle, with its properties."""
    out = []
    dRdth = np.gradient(tab["R"], np.radians(thetas), axis=0)
    dRdv = np.gradient(tab["R"], speeds, axis=1)
    for i, th in enumerate(thetas):
        r = tab["R"][i]
        ok = np.isfinite(r)
        if ok.sum() < 3 or not (np.nanmin(r) <= d <= np.nanmax(r)):
            continue
        rr, vv = r[ok], speeds[ok]
        j = np.nonzero(rr >= d)[0]
        if not len(j) or j[0] == 0:
            continue
        j = j[0]
        w = (d - rr[j - 1]) / (rr[j] - rr[j - 1])           # first crossing (lowest speed reaching d)
        idx = np.nonzero(ok)[0]
        lerp = lambda a: float(a[i, idx[j - 1]] + w * (a[i, idx[j]] - a[i, idx[j - 1]]))
        v0 = float(vv[j - 1] + w * (vv[j] - vv[j - 1]))
        sa = math.hypot(lerp(dRdth) * math.radians(opt["angle_error_deg"]), lerp(dRdv) * opt["speed_error_frac"] * v0)
        sc = d * math.radians(opt["azimuth_error_deg"])
        a, c = opt["landing_tolerance_m"]
        p = float(erf(a / (math.sqrt(2) * max(sa, 1e-9))) * erf(c / (math.sqrt(2) * max(sc, 1e-9))))
        e_land = 0.5 * m * lerp(tab["vland"]) ** 2
        ok_lim = v0 <= opt["max_launch_speed_mps"] and lerp(tab["apex"]) <= opt["max_apex_m"] and e_land <= opt["max_landing_energy_j"]
        out.append(dict(theta=float(th), v0=v0, T=lerp(tab["T"]), apex=lerp(tab["apex"]), v_land=lerp(tab["vland"]),
                        descent_deg=lerp(tab["gamma"]), e_launch=0.5 * m * v0 ** 2, e_land=e_land,
                        sigma_along=sa, sigma_across=sc, p_hit=p, within_limits=bool(ok_lim)))
    return out


def main():
    alt = load("config/design_alternatives.json")["projectile"]
    opt = alt["optimisation"]
    r3 = load("docs/design/r3_timing.json")
    src = r3["sources"]["v4"]
    cx = np.array([q["mechanism_s"] for q in src["curve"]]); cy = np.array([q["share_of_falls"] for q in src["curve"]])
    C = lambda tau: float(np.interp(tau, cx, cy))
    fall = load("viewer/data/sim_fall.json")
    lx, ly = alt["launch_point_xy"]
    tx, ty = fall["truth"]["landing_points"]["pelvis"]
    d0, h0, m = math.hypot(tx - lx, ty - ly), alt["launch_height_m"], alt["mass_kg"]
    k = alt["air_density_kgm3"] * alt["drag_cd"] * alt["frontal_area_m2"] / (2 * m)
    lat, settle = alt["latch_s"], alt["settle_s"]
    a0, a1, da = opt["angle_grid_deg"]; s0, s1, ds = opt["speed_grid_mps"]
    thetas, speeds = np.arange(a0, a1 + 1e-9, da), np.arange(s0, s1 + 1e-9, ds)

    t0 = time.time()
    tab = table(h0, k, thetas, speeds)
    rows = per_angle(tab, thetas, speeds, d0, opt, m)
    for r in rows:
        r["total_s"] = lat + r["T"] + settle
        r["coverage"] = C(r["total_s"])
        r["expected"] = r["coverage"] * r["p_hit"]
    feas = [r for r in rows if r["within_limits"]]
    best = max(feas, key=lambda r: r["expected"]) if feas else None
    fastest = min(feas, key=lambda r: r["total_s"]) if feas else None
    surest = max(feas, key=lambda r: r["p_hit"]) if feas else None
    tab0 = table(h0, 0.0, thetas, speeds)
    rows0 = per_angle(tab0, thetas, speeds, d0, opt, m)
    for r in rows0:
        r["total_s"] = lat + r["T"] + settle
        r["expected"] = C(r["total_s"]) * r["p_hit"]
    feas0 = [r for r in rows0 if r["within_limits"]]
    best0 = max(feas0, key=lambda r: r["expected"]) if feas0 else None
    print(f"nominal table {time.time() - t0:.1f} s; d = {d0:.3f} m; {len(rows)} angles reach the target, {len(feas)} within limits")

    # ---------------- situations and the learned surrogate
    S = opt["situations"]
    rng = np.random.default_rng(20261218)
    hs = np.linspace(S["launch_height_m"][0], S["launch_height_m"][1], 7)
    th_c = np.arange(a0, a1 + 1e-9, 0.5)
    sp_c = np.arange(s0, s1 + 1e-9, 0.1)
    tabs = {round(float(h), 3): table(float(h), k, th_c, sp_c) for h in hs}
    interp = {h: {key: RegularGridInterpolator((th_c, sp_c), np.nan_to_num(t[key], nan=-1.0), bounds_error=False, fill_value=-1.0)
                  for key in ("R", "T")} for h, t in tabs.items()}

    def solve(d, h, budget):
        hk = min(tabs, key=lambda q: abs(q - h))           # nearest height table (grid step about 0.05 m)
        cand = [r for r in per_angle(tabs[hk], th_c, sp_c, d, opt, m) if r["within_limits"]]
        if not cand:
            return None
        for r in cand:
            r["total_s"] = lat + r["T"] + settle
        inn = [r for r in cand if r["total_s"] <= budget]
        r = max(inn, key=lambda q: (q["p_hit"], -q["e_land"])) if inn else min(cand, key=lambda q: q["total_s"])
        return r["theta"], r["v0"], bool(inn), hk

    n = S["n_train"] + S["n_test"]
    X, Y, hk_all = [], [], []
    t0 = time.time()
    while len(X) < n:
        d = rng.uniform(*S["distance_m"]); h = rng.uniform(*S["launch_height_m"]); b = rng.uniform(*S["head_start_s"])
        sol = solve(d, h, b)
        if sol is None:
            continue
        X.append([d, h, b]); Y.append([sol[0], sol[1], float(sol[2])]); hk_all.append(sol[3])
    X, Y = np.array(X), np.array(Y)
    print(f"{n} situations solved in {time.time() - t0:.0f} s")
    from sklearn.ensemble import HistGradientBoostingClassifier, HistGradientBoostingRegressor
    tr, te = np.arange(S["n_train"]), np.arange(S["n_train"], n)
    gb = dict(max_iter=600, learning_rate=0.05, max_leaf_nodes=31, random_state=0)
    m_th = HistGradientBoostingRegressor(**gb).fit(X[tr], Y[tr, 0])
    m_v = HistGradientBoostingRegressor(**gb).fit(X[tr], Y[tr, 1])
    m_in = HistGradientBoostingClassifier(**gb).fit(X[tr], Y[tr, 2].astype(int))
    pth, pv = m_th.predict(X[te]), m_v.predict(X[te])
    pin = m_in.predict(X[te])
    miss, late_wrong = [], 0
    for i, j in enumerate(te):
        it = interp[hk_all[j]]
        R = float(it["R"]([[pth[i], pv[i]]])[0]); T = float(it["T"]([[pth[i], pv[i]]])[0])
        miss.append(abs(R - X[j, 0]) if R > 0 else np.inf)
    miss = np.array(miss)
    t1 = time.perf_counter()
    for i in range(200):
        m_th.predict(X[te[i:i + 1]]); m_v.predict(X[te[i:i + 1]])
    q_ms = (time.perf_counter() - t1) / 200 * 1000
    a_tol = opt["landing_tolerance_m"][0]
    surrogate = dict(model="two gradient-boosted regressors (angle, speed) and one classifier (in time or not); inputs: distance, launch height, head start",
                     n_train=int(len(tr)), n_test=int(len(te)),
                     angle_mae_deg=float(np.mean(np.abs(pth - Y[te, 0]))), speed_mae_mps=float(np.mean(np.abs(pv - Y[te, 1]))),
                     miss_median_m=float(np.median(miss)), miss_p95_m=float(np.percentile(miss, 95)),
                     within_tolerance=float(np.mean(miss <= a_tol)), in_time_agreement=float(np.mean(pin == Y[te, 2])),
                     share_in_time_situations=float(np.mean(Y[:, 2])), query_ms=q_ms,
                     note="SIMULATED: learns the physics optimiser, not real falls; on the robot its inputs (where the person will land, "
                          "how much head start is left) would come from the direction model and the team's recordings (TBD)")
    # how the optimum depends on the landing-energy limit (all other limits as configured)
    cap_sweep = []
    for cap in (15, 30, 45, 60, 90, 150, 250, 400):
        ok = [r for r in rows if r["v0"] <= opt["max_launch_speed_mps"] and r["apex"] <= opt["max_apex_m"] and r["e_land"] <= cap]
        if ok:
            r = max(ok, key=lambda q: q["expected"])
            cap_sweep.append(dict(max_landing_energy_j=cap, theta=r["theta"], v0=round(r["v0"], 3), total_s=round(r["total_s"], 4),
                                  coverage=round(r["coverage"], 4), p_hit=round(r["p_hit"], 4), expected=round(r["expected"], 4)))
    t1 = time.perf_counter()
    m_th.predict(X[te]); m_v.predict(X[te])
    surrogate["batch_us_per_situation"] = (time.perf_counter() - t1) / len(te) * 1e6
    surrogate["single_call_note"] = "one call from Python costs milliseconds of library overhead; on the robot the angle would come from a precomputed table or compiled trees"

    def slim(r):
        return None if r is None else {k_: (round(v, 5) if isinstance(v, float) else v) for k_, v in r.items()}
    curve = [dict(theta=r["theta"], v0=round(r["v0"], 3), total_s=round(r["total_s"], 4), coverage=round(r["coverage"], 4),
                  p_hit=round(r["p_hit"], 4), expected=round(r["expected"], 4), e_land=round(r["e_land"], 2), apex=round(r["apex"], 3),
                  within_limits=r["within_limits"]) for r in rows[::4]]
    out = dict(label="SIMULATED best case with PLACEHOLDER inputs; coverage from RECORDED head starts (v4 trigger, held-out SisFall falls). Not tested.",
               target_distance_m=d0, launch_height_m=h0, drag_k_per_m=k, latch_s=lat, settle_s=settle, limits=opt,
               optimal=slim(best), fastest=slim(fastest), most_accurate=slim(surest), optimal_no_drag=slim(best0),
               n_angles_reaching=len(rows), n_within_limits=len(feas), curve=curve, surrogate=surrogate, energy_cap_sweep=cap_sweep,
               objective="maximise C(latch + T + settle) x P(hit) over angles within the limits")
    json.dump(out, open(os.path.join(ROOT, "docs", "design", "projectile_opt.json"), "w"), indent=1)
    for nm, r in (("optimal", best), ("fastest", fastest), ("most accurate", surest), ("optimal, no drag", best0)):
        if r:
            print(f"{nm:16s} theta {r['theta']:6.2f} deg  v0 {r['v0']:5.2f} m/s ({r['v0'] * 3.6:4.0f} km/h)  T {r['T']:.3f} s  total {r['total_s']:.3f} s  "
                  f"apex {r['apex']:.2f} m  E_land {r['e_land']:5.1f} J  P_hit {r['p_hit']:.3f}  C {C(r['total_s']):.3f}  expected {r['expected']:.3f}")
    print("cap sweep:", [(c["max_landing_energy_j"], c["theta"], round(c["v0"] * 3.6), round(c["coverage"], 3)) for c in cap_sweep])
    print("surrogate:", {k_: (round(v, 4) if isinstance(v, float) else v) for k_, v in surrogate.items() if k_ not in ('note', 'model')})


if __name__ == "__main__":
    main()
