"""Revision 3 (staged cushions): timing check and blueprint, generated from config files only.

    python scripts/design_r3.py

Reads config/design_r3.json and config/launcher.json (design values, PLACEHOLDERS) and the recorded
head starts in viewer/data/real/v2/results_v2.json (and v3 / UP-Fall results when they exist).
Writes
  docs/design/r3_timing.json     revision 2.1 launch time vs recorded head starts; revision 3 staging time
  docs/design/blueprint_r3.svg   plan view, robot elevation, cushion section, title block
  docs/latex/blueprint_r3.tex    the same drawing as TikZ, for the LaTeX report and proposal
No dimension is typed in this script: every number comes from the config files.
"""
from __future__ import annotations

import json
import math
import os

ROOT = os.path.join(os.path.dirname(__file__), "..")


def load(rel):
    p = os.path.join(ROOT, rel)
    return json.load(open(p, encoding="utf-8")) if os.path.exists(p) else None


# ------------------------------------------------------------------ timing
def coverage(leads, n, t):
    return sum(1 for v in leads if v >= t) / n if n else None


def timing(d, launcher):
    out = dict(label="RECORDED head starts vs DESIGN/PLACEHOLDER mechanism times", sources={})
    lat, dep = launcher["latch_delay_s"], launcher["deploy_s"]
    need = lat + dep
    out["rev21"] = dict(latch_s=lat, deploy_s=dep, total_s=need, values="PLACEHOLDERS (config/launcher.json)")
    runs = []
    v2 = load("viewer/data/real/v2/results_v2.json")
    if v2:
        p = v2["waist_preimpact"]
        runs.append(("v2", "viewer/data/real/v2/results_v2.json", p["lead_s"]["values"], p["n_falls"]))
    v3 = load("viewer/data/real/v3/results_v3.json")
    if v3 and v3.get("preimpact", {}).get("test"):
        p = v3["preimpact"]["test"]
        runs.append(("v3", "viewer/data/real/v3/results_v3.json", p["lead_s"]["values"], p["n_falls"]))
    v4 = load("viewer/data/real/v4/results_v4.json")
    if v4 and v4.get("label") == "RECORDED" and v4.get("preimpact", {}).get("test"):
        p = v4["preimpact"]["test"]
        runs.append(("v4", "viewer/data/real/v4/results_v4.json", p["lead_s"]["values"], p["n_falls"]))
    for name, src, leads, n in runs:
        grid = [round(0.01 * i, 2) for i in range(0, 61)]
        out["sources"][name] = dict(
            file=src, n_falls=n, n_caught_before_marker=len(leads),
            rev21_share_of_falls_in_time=coverage(leads, n, need),
            rev21_falls_in_time=sum(1 for v in leads if v >= need),
            curve=[dict(mechanism_s=t, share_of_falls=coverage(leads, n, t)) for t in grid],
            mechanism_time_for_share={str(s): max((t for t in grid if coverage(leads, n, t) >= s), default=None)
                                      for s in (0.5, 0.25, 0.1)})
    up = load("viewer/data/real/upfall/results_upfall.json")
    if up and up.get("onset_to_impact"):
        out["upfall_onset_to_impact"] = up["onset_to_impact"]
    c, cu = d["cart"], d["cushion"]
    (dx, dy), (sx, sy) = c["dock"]["left"], c["stage"]["left"]
    path = abs(dx - sx) + abs(dy - sy)
    out["rev3"] = dict(path_m=path, speed_mps=c["speed_mps"], drive_s=path / c["speed_mps"], unfold_s=cu["unfold_s"],
                       staging_s=path / c["speed_mps"] + cu["unfold_s"], values="DESIGN targets (config/design_r3.json)",
                       note="staging happens while the person is seated, before the rise; nothing moves at fall time")
    return out


# ------------------------------------------------------------------ drawing primitives (metres), two renderers
class Sheet:
    def __init__(self):
        self.items = []

    def rect(self, x0, y0, x1, y1, style="line", label=None):
        self.items.append(("rect", (x0, y0, x1, y1), style, label))

    def line(self, pts, style="line"):
        self.items.append(("line", pts, style, None))

    def circle(self, x, y, r, style="line"):
        self.items.append(("circle", (x, y, r), style, None))

    def text(self, x, y, s, size=9, anchor="middle", style="text"):
        self.items.append(("text", (x, y, s, size, anchor), style, None))

    def dim(self, a, b, s, off=0.12):
        """Dimension line between points a and b, offset perpendicular by off, labelled s."""
        (x0, y0), (x1, y1) = a, b
        L = math.hypot(x1 - x0, y1 - y0) or 1.0
        nx, ny = -(y1 - y0) / L * off, (x1 - x0) / L * off
        self.line([(x0, y0), (x0 + nx * 1.2, y0 + ny * 1.2)], "thin")
        self.line([(x1, y1), (x1 + nx * 1.2, y1 + ny * 1.2)], "thin")
        self.items.append(("dim", ((x0 + nx, y0 + ny), (x1 + nx, y1 + ny)), "dim", None))
        self.text((x0 + x1) / 2 + nx * 1.9, (y0 + y1) / 2 + ny * 1.9, s, 8)


STY_SVG = {"line": 'stroke="#d8e6f5" stroke-width="1.6" fill="none"', "thin": 'stroke="#8fb3d9" stroke-width="0.8" fill="none"',
           "dash": 'stroke="#8fb3d9" stroke-width="1.1" fill="none" stroke-dasharray="6 4"',
           "cushion": 'stroke="#ffd166" stroke-width="1.6" fill="#ffd16633"', "cart": 'stroke="#72e0c0" stroke-width="1.6" fill="#72e0c022"',
           "robot": 'stroke="#d8e6f5" stroke-width="2" fill="#5a7da833"', "chair": 'stroke="#c4a3ff" stroke-width="1.6" fill="#c4a3ff22"',
           "person": 'stroke="#ff9f8a" stroke-width="1.6" fill="#ff9f8a33"', "dim": 'stroke="#8fb3d9" stroke-width="0.9" fill="none"',
           "zone": 'stroke="#ffd166" stroke-width="1" fill="none" stroke-dasharray="3 3"'}
STY_TIKZ = {"line": "draw=ink, line width=0.6pt", "thin": "draw=ink!60, line width=0.3pt", "dash": "draw=ink!70, dashed, line width=0.4pt",
            "cushion": "draw=amber, fill=amber!25, line width=0.6pt", "cart": "draw=mint!70!black, fill=mint!20, line width=0.6pt",
            "robot": "draw=ink, fill=steel!25, line width=0.8pt", "chair": "draw=violet, fill=violet!15, line width=0.6pt",
            "person": "draw=coral, fill=coral!20, line width=0.6pt", "dim": "draw=ink!70, line width=0.3pt, <->",
            "zone": "draw=amber, dashed, line width=0.4pt"}


def esc_tex(s):
    return s.replace("&", r"\&").replace("%", r"\%").replace("_", r"\_").replace("#", r"\#")


def render_svg(panels, w, h, path):
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}" '
           'font-family="Segoe UI, Helvetica, Arial, sans-serif">',
           f'<rect width="{w}" height="{h}" fill="#0f2742"/>',
           '<defs><pattern id="g" width="20" height="20" patternUnits="userSpaceOnUse"><path d="M20 0H0V20" '
           'fill="none" stroke="#1b3a5c" stroke-width="0.6"/></pattern>'
           '<marker id="ah" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">'
           '<path d="M0 0L10 5L0 10z" fill="#8fb3d9"/></marker></defs>',
           f'<rect width="{w}" height="{h}" fill="url(#g)"/>']
    for sheet, (ox, oy, scale, flip) in panels:
        def P(x, y):
            return ox + x * scale, (oy - y * scale) if flip else (oy + y * scale)
        for kind, g, style, label in sheet.items:
            st = STY_SVG.get(style, STY_SVG["line"])
            if kind == "rect":
                (ax, ay), (bx, by) = P(g[0], g[1]), P(g[2], g[3])
                out.append(f'<rect x="{min(ax, bx):.1f}" y="{min(ay, by):.1f}" width="{abs(bx - ax):.1f}" height="{abs(by - ay):.1f}" {st}/>')
            elif kind in ("line", "dim"):
                pts = " ".join(f"{P(*q)[0]:.1f},{P(*q)[1]:.1f}" for q in g)
                mk = ' marker-start="url(#ah)" marker-end="url(#ah)"' if kind == "dim" else ""
                out.append(f'<polyline points="{pts}" {st}{mk}/>')
            elif kind == "circle":
                cx, cy = P(g[0], g[1])
                out.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{g[2] * scale:.1f}" {st}/>')
            elif kind == "text":
                x, y = P(g[0], g[1])
                s = g[2].replace("&", "&amp;").replace("<", "&lt;")
                out.append(f'<text x="{x:.1f}" y="{y:.1f}" font-size="{g[3] * 1.35:.1f}" fill="#e8f1fb" text-anchor="{g[4]}">{s}</text>')
    out.append("</svg>")
    open(path, "w", encoding="utf-8").write("\n".join(out) + "\n")


def render_tikz(panels, w, h, path, width_cm=22.0):
    """Same layout and text proportions as render_svg (which was checked visually): every SVG pixel maps to
    width_cm / w centimetres, and font sizes scale by the same factor, so labels keep their clearances."""
    k = width_cm / w
    kpt = k * 28.4527
    out = [r"% Generated by scripts/design_r3.py from config/design_r3.json; do not edit by hand.",
           r"% Same geometry as docs/design/blueprint_r3.svg; meant for a landscape page (sidewaysfigure).",
           rf"\begin{{tikzpicture}}[x={k:.5f}cm, y={k:.5f}cm, font=\sffamily]",
           rf"\draw[draw=ink!40, line width=0.4pt] (0,0) rectangle ({w},{h});"]
    for sheet, (ox, oy, scale, flip) in panels:
        def P(x, y):
            return ox + x * scale, h - ((oy - y * scale) if flip else (oy + y * scale))
        for kind, g, style, label in sheet.items:
            st = STY_TIKZ.get(style, STY_TIKZ["line"])
            if kind == "rect":
                (ax, ay), (bx, by) = P(g[0], g[1]), P(g[2], g[3])
                out.append(f"\\draw[{st}] ({ax:.1f},{ay:.1f}) rectangle ({bx:.1f},{by:.1f});")
            elif kind in ("line", "dim"):
                out.append(f"\\draw[{st}] " + " -- ".join(f"({P(*q)[0]:.1f},{P(*q)[1]:.1f})" for q in g) + ";")
            elif kind == "circle":
                cx, cy = P(g[0], g[1])
                out.append(f"\\draw[{st}] ({cx:.1f},{cy:.1f}) circle ({g[2] * scale * k:.3f}cm);")
            elif kind == "text":
                x, y = P(g[0], g[1])
                anc = {"middle": "base", "start": "base west", "end": "base east"}[g[4]]
                fs = g[3] * 1.35 * kpt
                bold = r"\bfseries" if g[3] >= 11 else ""
                out.append(f"\\node[inner sep=0pt, anchor={anc}] at ({x:.1f},{y:.1f}) "
                           f"{{\\fontsize{{{fs:.2f}}}{{{fs * 1.2:.2f}}}\\selectfont{bold} {esc_tex(g[2])}}};")
    out.append(r"\end{tikzpicture}")
    open(path, "w", encoding="utf-8").write("\n".join(out) + "\n")


def fmt(v):
    return f"{v:.2f}".rstrip("0").rstrip(".")


def build(d, t):
    r, c, cu = d["robot"], d["cart"], d["cushion"]
    (cx, cy), (hx, hy) = r["center"], r["half_size"]
    (ch0x, ch0y), (ch1x, ch1y) = d["chair_box"]
    L, W, Hc = c["size"]
    ox_, oy_ = cu["size_open"]

    plan = Sheet()
    plan.text(1.2, 2.35, "PLAN VIEW (x forward from the chair, y to the person's left)", 11, "middle")
    plan.rect(ch0x, ch0y, ch1x, ch1y, "chair")
    plan.text((ch0x + ch1x) / 2, 0, "chair", 8)
    plan.circle(d["person_standing_x"], 0, 0.17, "person")
    plan.text(d["person_standing_x"], -0.3, "person (standing)", 8)
    plan.rect(cx - hx, cy - hy, cx + hx, cy + hy, "robot")
    plan.text(cx, cy + 0.05, "robot base", 9)
    plan.text(cx, cy - 0.12, "(parked, drive off)", 7)
    for side, sgn in (("left", 1), ("right", -1)):
        sx, sy = c["stage"][side]
        dx, dy = c["dock"][side]
        plan.rect(dx - L / 2, dy - W / 2, dx + L / 2, dy + W / 2, "dash")
        plan.text(dx, dy + sgn * (W / 2 + 0.1), f"cart dock ({side})", 7)
        plan.line([(dx - L / 2, dy), (sx + L / 2 + 0.05, sy)], "dash")
        inner = sy - sgn * W / 2
        plan.rect(sx - ox_ / 2, inner, sx + ox_ / 2, inner + sgn * oy_, "cushion")
        plan.rect(sx - L / 2, sy - W / 2, sx + L / 2, sy + W / 2, "cart")
        plan.text(sx, inner + sgn * oy_ * 0.62, f"cushion open {fmt(ox_)} x {fmt(oy_)} m", 8)
        plan.text(sx, sy, "cart", 7)
    sx, sy = c["stage"]["left"]
    inner = sy - W / 2
    plan.dim((sx - ox_ / 2, inner + oy_), (sx + ox_ / 2, inner + oy_), f"{fmt(ox_)} m", 0.14)
    plan.dim((sx + ox_ / 2, inner), (sx + ox_ / 2, inner + oy_), f"{fmt(oy_)} m", -0.16)
    plan.dim((ch1x, -1.95), (cx - hx, -1.95), f"{fmt(cx - hx - ch1x)} m", 0.0)
    plan.dim((ch0x - 0.05, ch1y), (ch0x - 0.05, inner), f"gap {fmt(inner - ch1y)} m", 0.12)
    plan.text(1.45, -2.25, f"carts drive in side lanes at {fmt(c['speed_mps'])} m/s; staging about "
                           f"{fmt(t['rev3']['staging_s'])} s while the person is seated", 8)

    elev = Sheet()
    H = r["height_m"]
    elev.text(0.5, H + 0.25, "ROBOT ELEVATION (side)", 11)
    elev.rect(0, 0, 2 * hx, 0.18, "robot")
    elev.rect(0.08, 0.18, 2 * hx - 0.08, H, "line")
    elev.rect(2 * hx - 0.12, r["camera_height_m"] - 0.04, 2 * hx + 0.02, r["camera_height_m"] + 0.04, "cart")
    elev.text(2 * hx + 0.08, r["camera_height_m"], "depth camera", 8, "start")
    elev.rect(2 * hx - 0.09, r["display_height_m"] - 0.12, 2 * hx - 0.07, r["display_height_m"] + 0.12, "chair")
    elev.text(2 * hx + 0.08, r["display_height_m"], "display + speaker", 8, "start")
    elev.text(2 * hx + 0.08, 0.55, "e-stop, assist switch", 8, "start")
    elev.rect(2 * hx + 0.05, 0, 2 * hx + 0.05 + L * 0.35, Hc, "cart")
    elev.text(2 * hx + 0.25, Hc + 0.06, "docked cart (beside base)", 7, "start")
    elev.dim((-0.05, 0), (-0.05, H), f"{fmt(H)} m", 0.1)
    elev.dim((-0.05, 0), (-0.05, r["camera_height_m"]), f"camera {fmt(r['camera_height_m'])} m", 0.32)

    sec = Sheet()
    tk = cu["thickness_m"]
    sec.text(0.65, 0.62, "CUSHION SECTION (staged, open)", 11)
    sec.rect(0, 0, W, Hc, "cart")
    sec.text(W / 2, Hc / 2, "cart", 7)
    panel = oy_ / cu["panels"]
    for i in range(cu["panels"]):
        z = Hc if i == 0 else 0
        x0 = i * panel
        sec.rect(x0, z, x0 + panel, z + tk, "cushion")
    sec.line([(oy_, tk), (oy_ + 0.08, 0)], "line")
    sec.text(oy_ + 0.1, 0.02, "bevelled edge", 7, "start")
    sec.dim((0, -0.05), (oy_, -0.05), f"{fmt(oy_)} m open", 0.12)
    sec.dim((oy_ - 0.05, 0), (oy_ - 0.05, tk), f"{fmt(tk)} m", 0.25)
    sec.text(0.65, 0.42, f"{cu['panels']} panels, slow motorised unfold ({fmt(cu['unfold_s'])} s), no spring launch", 8)

    title = Sheet()
    title.rect(0, 0, 5.2, 0.62, "line")
    title.text(0.1, 0.42, f"{d['name']}, revision {d['revision'].replace(': ', ' (')})", 11, "start")
    title.text(0.1, 0.2, "DESIGN, not measured. Generated from config/design_r3.json by scripts/design_r3.py. "
                         "No support arm.", 8, "start")
    return plan, elev, sec, title


def main():
    d = load("config/design_r3.json")
    launcher = load("config/launcher.json")
    t = timing(d, launcher)
    os.makedirs(os.path.join(ROOT, "docs/design"), exist_ok=True)
    os.makedirs(os.path.join(ROOT, "docs/latex"), exist_ok=True)
    json.dump(t, open(os.path.join(ROOT, "docs/design/r3_timing.json"), "w", encoding="utf-8"), indent=1)
    plan, elev, sec, title = build(d, t)
    # panel placement: (origin x, origin y, scale, flip)
    panels = [(plan, (190, 420, 150, True)), (elev, (930, 470, 200, True)), (sec, (880, 690, 260, True)),
              (title, (40, 885, 150, True))]
    render_svg(panels, 1400, 900, os.path.join(ROOT, "docs/design/blueprint_r3.svg"))
    render_tikz(panels, 1400, 900, os.path.join(ROOT, "docs/latex/blueprint_r3.tex"))
    s = t["sources"]
    for k, v in s.items():
        print(f"{k}: revision 2.1 launch in time for {v['rev21_falls_in_time']} of {v['n_falls']} falls")
    print("revision 3 staging (design):", round(t["rev3"]["staging_s"], 2), "s")


if __name__ == "__main__":
    main()
