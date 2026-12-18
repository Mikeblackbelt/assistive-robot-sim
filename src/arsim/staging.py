"""Revision 3 cushion-cart staging, SIMULATED. Pure function of its inputs (config/design_r3.json).

Two carts wait in docks beside the parked robot. When assist mode is on and the person has been seen
seated for `seat_confirm_s`, both carts drive along their side lanes (first along x, then a short shift
in y), stop beside the chair and unfold their cushions outward with a slow hinge. They hold while the
person is seated, rising or on the floor: nothing moves at fall time. They fold and return to the docks
only after the person has been more than `away_m` from the chair for `away_s`.

A cart pauses (and resumes later) while its remaining path is not clear: a floor-level keypoint (below
`floor_z` m: feet, a fallen body) or an obstacle inside its lane. If the rise starts before staging has
finished, the carts stop where they are. With assist mode off they never leave the docks (and stop if
already moving).

Frame: metres; x forward from the chair, y to the person's left, z up.
"""
from __future__ import annotations

import numpy as np

DT = 0.1


def _lane_rect(side_xy, goal_xy, size, pad):
    """Axis-aligned rectangle swept by a cart moving between two points (inflated by pad)."""
    (x0, y0), (x1, y1) = side_xy, goal_xy
    hx, hy = size[0] / 2 + pad, size[1] / 2 + pad
    return (min(x0, x1) - hx, min(y0, y1) - hy, max(x0, x1) + hx, max(y0, y1) + hy)


def _inside(pts, rect):
    if pts is None or not len(pts):
        return False
    x0, y0, x1, y1 = rect
    return bool(np.any((pts[:, 0] >= x0) & (pts[:, 0] <= x1) & (pts[:, 1] >= y0) & (pts[:, 1] <= y1)))


def _path(dock, stage):
    """Waypoints: drive along x in the dock's lane, then shift in y to the staging spot."""
    return [tuple(dock), (stage[0], dock[1]), tuple(stage)]


def stage_carts(design, t_start, t_end, seated_since, rise_start, floor_points, person_xy, assist,
                obstacles=(), seat_confirm_s=3.0, away_m=1.2, away_s=5.0, floor_z=0.25, pad=0.1):
    """Simulate both carts on a 0.1 s grid from t_start to t_end.

    floor_points(t) -> array (n, 3) of keypoints at time t (None before the camera stream starts)
    person_xy(t)    -> (x, y) of the pelvis at time t (used for the 'walked away' rule)
    assist(t)       -> 1 when assist mode is on
    obstacles       -> [(t0, t1, side, (x, y))]: a floor-level object in a lane, for the blocked-path check
    """
    c, cu = design["cart"], design["cushion"]
    size, speed, unfold_s = c["size"], c["speed_mps"], cu["unfold_s"]
    chair = np.array(design["chair_box"], float).mean(0)
    t = np.round(np.arange(t_start, t_end + 1e-9, DT), 3)
    out = dict(label="SIMULATED", t=t.tolist(), sides={}, events={}, holds=[],
               rules=dict(seat_confirm_s=seat_confirm_s, away_m=away_m, away_s=away_s, floor_z_m=floor_z,
                          path_clear="no floor-level keypoint or obstacle inside the remaining lane (inflated by "
                                     f"{pad} m)", source="config/design_r3.json behaviour"))
    seated_ok = seated_since + seat_confirm_s
    away_since = None
    for side in ("left", "right"):
        wp = _path(c["dock"][side], c["stage"][side])
        seg = 1          # index of the waypoint the cart is heading to (1, 2); past the last: unfolding
        rseg = 1         # the same while returning, along the reversed waypoints
        pos = np.array(wp[0], float)
        u = 0.0          # cushion unfold fraction (0 folded, 1 open)
        mode = "docked"  # docked, staging, staged, retracting
        X, Y, U, M = [], [], [], []
        for ti in t:
            on = assist(ti) == 1
            moving = False
            pts = floor_points(ti)
            low = pts[pts[:, 2] < floor_z] if pts is not None else None
            obs = [np.array([xy]) for (a, b, s, xy) in obstacles if a <= ti < b and s == side]
            pxy = person_xy(ti)
            if pxy is not None and np.hypot(pxy[0] - chair[0], pxy[1] - chair[1]) > away_m:
                away_since = ti if away_since is None else away_since
            else:
                away_since = None
            if mode == "docked" and on and seated_ok <= ti < rise_start:
                mode = "staging"
                out["events"].setdefault("start_s", float(ti))
            if mode == "staged" and on and away_since is not None and ti - away_since >= away_s:
                mode = "retracting"
                out["events"].setdefault("retract_start_s", float(ti))
            if mode in ("staging", "retracting") and on:
                if mode == "staging" and ti >= rise_start:
                    out["holds"].append(dict(t=float(ti), side=side, reason="rise started before staging finished"))
                elif mode == "staging":
                    if seg < len(wp):
                        goal = np.array(wp[seg], float)
                        rect = _lane_rect(pos, goal, size, pad)
                        if _inside(low, rect) or any(_inside(o, rect) for o in obs):
                            out["holds"].append(dict(t=float(ti), side=side, reason="path not clear"))
                        else:
                            d = goal - pos
                            n = np.linalg.norm(d)
                            stepd = speed * DT
                            pos = goal.copy() if n <= stepd else pos + d / n * stepd
                            moving = True
                            if n <= stepd:
                                seg += 1
                    else:
                        u = min(1.0, u + DT / unfold_s)
                        moving = True
                        if u >= 1.0:
                            mode = "staged"
                            out["events"].setdefault(f"staged_{side}_s", float(ti))
                else:  # retracting: fold first, then drive back along the waypoints in reverse
                    if u > 0:
                        u = max(0.0, u - DT / unfold_s)
                        moving = True
                    else:
                        back = wp[::-1]
                        if rseg >= len(back):
                            mode = "docked"
                            out["events"].setdefault(f"docked_{side}_s", float(ti))
                        else:
                            goal = np.array(back[rseg], float)
                            rect = _lane_rect(pos, goal, size, pad)
                            if _inside(low, rect) or any(_inside(o, rect) for o in obs):
                                out["holds"].append(dict(t=float(ti), side=side, reason="path not clear"))
                            else:
                                d = goal - pos
                                n = np.linalg.norm(d)
                                pos = goal.copy() if n <= speed * DT else pos + d / n * speed * DT
                                moving = True
                                if n <= speed * DT:
                                    rseg += 1
            X.append(round(float(pos[0]), 4))
            Y.append(round(float(pos[1]), 4))
            U.append(round(float(u), 4))
            M.append(int(moving))
        out["sides"][side] = dict(x=X, y=Y, unfold=U, moving=M)
    st = [out["events"].get(f"staged_{s}_s") for s in ("left", "right")]
    out["events"]["staged_s"] = max(st) if all(v is not None for v in st) else None
    return out


def cushion_rect(design, side, cart_xy):
    """Floor footprint of an open cushion for a cart at cart_xy: one panel on the cart, two unfolded outward."""
    cu, c = design["cushion"], design["cart"]
    sx, sy = cu["size_open"]
    inner = cart_xy[1] - np.sign(cart_xy[1]) * c["size"][1] / 2
    y0, y1 = sorted((inner, inner + np.sign(cart_xy[1]) * sy))
    return (cart_xy[0] - sx / 2, y0, cart_xy[0] + sx / 2, y1)


def speed_series(side_dict, dt=DT):
    x, y, u = (np.array(side_dict[k], float) for k in ("x", "y", "unfold"))
    v = np.hypot(np.diff(x), np.diff(y)) / dt
    du = np.abs(np.diff(u)) / dt
    return np.concatenate([[0.0], v]), np.concatenate([[0.0], du])
