"""Best-case physics and timing for the two alternatives under study (config/design_alternatives.json).

    python scripts/alternatives_physics.py      -> docs/design/alternatives.json

Nothing here is measured. Inputs:
- RECORDED: the head starts of the v4 pre-impact trigger on the held-out SisFall falls, as the coverage curve
  C(tau) in docs/design/r3_timing.json (share of falls whose head start is at least tau).
- SIMULATED: the pelvis landing point of the simulated sideways fall (viewer/data/sim_fall.json).
- PLACEHOLDER: masses, drag, launch height, latch, settle and inflation times (config/design_alternatives.json).

Projectile: point mass from the launch point to the landing point in flight time T, (a) without drag
(closed form) and (b) with quadratic drag F = -1/2 rho Cd A |v| v (RK4, initial velocity found by Newton
iteration on the miss distance). Total time tau = latch + T + settle; the share of falls it would reach in
time is C(tau). Airbag: tau = inflation time (trigger on the belt), and, for comparison, inflation + the
Bluetooth latency if the robot had to command it.
"""
from __future__ import annotations

import json
import math
import os

import numpy as np

ROOT = os.path.join(os.path.dirname(__file__), "..")
G = 9.81


def load(rel):
    return json.load(open(os.path.join(ROOT, rel), encoding="utf-8"))


def coverage_fn(curve):
    xs = np.array([p["mechanism_s"] for p in curve], float)
    ys = np.array([p["share_of_falls"] for p in curve], float)
    return lambda tau: float(np.interp(tau, xs, ys))


def no_drag(d, h0, T):
    vx = d / T
    vz = (0.5 * G * T * T - h0) / T
    vz_end = vz - G * T
    v0 = math.hypot(vx, vz)
    apex = h0 + (vz * vz / (2 * G) if vz > 0 else 0.0)
    return dict(v0=v0, angle_deg=math.degrees(math.atan2(vz, vx)), v_impact=math.hypot(vx, vz_end), apex_m=apex)


def fly(v, h0, T, k, dt=2e-4):
    """Integrate x, z with quadratic drag (k = rho Cd A / (2 m)) for time T; return the end state."""
    s = np.array([0.0, h0, v[0], v[1]])

    def f(s):
        sp = math.hypot(s[2], s[3])
        return np.array([s[2], s[3], -k * sp * s[2], -G - k * sp * s[3]])
    n = max(1, int(round(T / dt)))
    h = T / n
    apex = h0
    for _ in range(n):
        a = f(s); b = f(s + h / 2 * a); c = f(s + h / 2 * b); e = f(s + h * c)
        s = s + h / 6 * (a + 2 * b + 2 * c + e)
        apex = max(apex, s[1])
    return s, apex


def with_drag(d, h0, T, k):
    nd = no_drag(d, h0, T)
    v = np.array([d / T, nd["v0"] * math.sin(math.radians(nd["angle_deg"]))])
    for _ in range(40):
        s, apex = fly(v, h0, T, k)
        miss = np.array([s[0] - d, s[1]])
        if np.hypot(*miss) < 1e-6:
            break
        J = np.zeros((2, 2))
        for j in range(2):
            dv = np.zeros(2); dv[j] = 1e-4
            s2, _ = fly(v + dv, h0, T, k)
            J[:, j] = (np.array([s2[0] - d, s2[1]]) - miss) / 1e-4
        v = v - np.linalg.solve(J, miss)
    s, apex = fly(v, h0, T, k)
    return dict(v0=float(np.hypot(*v)), angle_deg=math.degrees(math.atan2(v[1], v[0])),
                v_impact=float(math.hypot(s[2], s[3])), apex_m=float(apex), miss_m=float(math.hypot(s[0] - d, s[1])))


def trajectory(v, h0, T, k, n=40):
    pts, s = [], np.array([0.0, h0, v[0], v[1]])
    for i in range(n + 1):
        t = T * i / n
        e, _ = fly(v, h0, t, k) if t > 0 else (s, h0)
        pts.append([round(float(e[0]), 4), round(float(e[1]), 4)])
    return pts


def main():
    alt = load("config/design_alternatives.json")
    r3 = load("docs/design/r3_timing.json")
    src = r3["sources"].get("v4") or r3["sources"].get("v3")
    C = coverage_fn(src["curve"])
    fall = load("viewer/data/sim_fall.json")
    P, A = alt["projectile"], alt["airbag"]
    lx, ly = P["launch_point_xy"]
    tx, ty = fall["truth"]["landing_points"]["pelvis"]
    d = math.hypot(tx - lx, ty - ly)
    h0, m = P["launch_height_m"], P["mass_kg"]
    k = P["air_density_kgm3"] * P["drag_cd"] * P["frontal_area_m2"] / (2 * m)
    rows = []
    for T in P["flight_time_grid_s"]:
        nd, wd = no_drag(d, h0, T), with_drag(d, h0, T, k)
        tau = P["latch_s"] + T + P["settle_s"]
        rows.append(dict(flight_s=T, total_s=round(tau, 3), share_in_time=C(tau),
                         no_drag=dict(nd, ke_launch_j=0.5 * m * nd["v0"] ** 2, ke_impact_j=0.5 * m * nd["v_impact"] ** 2),
                         drag=dict(wd, ke_launch_j=0.5 * m * wd["v0"] ** 2, ke_impact_j=0.5 * m * wd["v_impact"] ** 2)))
    # shortest flight time that reaches half / three quarters of the falls (best case), from a fine grid
    fine = np.round(np.arange(0.03, 0.8, 0.005), 3)
    need = {}
    for share in (0.5, 0.75):
        ok = [T for T in fine if C(P["latch_s"] + T + P["settle_s"]) >= share]
        if ok:
            T = max(ok)
            wd = with_drag(d, h0, T, k)
            need[str(share)] = dict(max_flight_s=float(T), v0_drag=wd["v0"], ke_launch_j=0.5 * m * wd["v0"] ** 2)
    ex = rows[[r["flight_s"] for r in rows].index(0.2)] if 0.2 in [r["flight_s"] for r in rows] else rows[len(rows) // 2]
    wd = with_drag(d, h0, ex["flight_s"], k)
    traj = dict(flight_s=ex["flight_s"], drag=trajectory(np.array([wd["v0"] * math.cos(math.radians(wd["angle_deg"])),
                                                                   wd["v0"] * math.sin(math.radians(wd["angle_deg"]))]), h0, ex["flight_s"], k))
    air = []
    for t_inf in A["inflation_s_sweep"]:
        air.append(dict(inflation_s=t_inf, share_on_belt=C(t_inf), share_via_robot=C(t_inf + A["bluetooth"]["latency_s"])))
    out = dict(
        label="SIMULATED best case (physics) with PLACEHOLDER inputs; coverage uses RECORDED head starts. Not tested.",
        head_start_source=f"docs/design/r3_timing.json sources ({'v4' if r3['sources'].get('v4') else 'v3'}): RECORDED head starts on held-out SisFall falls",
        ceiling_share=C(0.0), n_falls=src["n_falls"],
        projectile=dict(distance_m=d, launch_xy=[lx, ly], target_xy=[tx, ty], launch_height_m=h0, mass_kg=m,
                        drag_k_per_m=k, latch_s=P["latch_s"], settle_s=P["settle_s"], rows=rows, needed=need, trajectory=traj,
                        assumptions=P["best_case_assumptions"], status=P["status"]),
        airbag=dict(rows=air, ble_latency_s=A["bluetooth"]["latency_s"], trigger_location=A["trigger_location"]),
        staged_carts=dict(share_in_time=C(0.0), note="staged before the rise: no mechanism time at fall time, so every fall the trigger "
                                                       "catches is covered in time (the trigger is only needed for the cue)"))
    os.makedirs(os.path.join(ROOT, "docs", "design"), exist_ok=True)
    json.dump(out, open(os.path.join(ROOT, "docs", "design", "alternatives.json"), "w"), indent=1)
    print(f"distance {d:.2f} m, ceiling {C(0.0):.3f}")
    for r in rows:
        print(f"flight {r['flight_s']:.2f} s  total {r['total_s']:.2f} s  in time {r['share_in_time']:.2f}  "
              f"v0 {r['drag']['v0']:.1f} m/s ({r['drag']['v0'] * 3.6:.0f} km/h)  KE {r['drag']['ke_launch_j']:.0f} J  apex {r['drag']['apex_m']:.2f} m")
    for a in air:
        print(f"airbag inflation {a['inflation_s']:.2f} s: on belt {a['share_on_belt']:.2f}, via robot {a['share_via_robot']:.2f}")
    print("needed:", {k_: {kk: round(vv, 2) for kk, vv in v.items()} for k_, v in need.items()})


if __name__ == "__main__":
    main()
