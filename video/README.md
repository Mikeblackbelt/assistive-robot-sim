# Steady Step videos (design revision 3)

`video.html` composes the 3D scene (`../viewer/js/scene3d.js`, revision 3: staged cushion carts) with a 2D
overlay canvas (captions, pills, sensor strips, cart telemetry, risk ribbon, trigger panel, result tiles and
charts) and an HTML math layer (`math-panels.js`, KaTeX, formulas from `../docs/video_math.json`) at
1920x1080. It exposes `window.renderFrame(i)` (frame-exact, no internal clock) and
`window.videoInfo = { fps: 30, frames }` for the cut chosen with `?cut=hero` (150 s) or `?cut=60` (60 s).

- `storyboard.json`: timed scenes for both cuts (scenario-clock mapping, camera keyframes, overlay pieces,
  math cards and the scrolling formula column). Scenes must tile each cut exactly; `video.js` checks it.
- `captions.json`: captions per cut. Data values are placeholders such as `{k.trig.s|s2}` or
  `{v4.preimpact.test.pre_impact_fraction|pct}`, filled by `captions-lib.js`, which both the burned-in
  captions and the `.srt` writer use, so they cannot differ. The context holds the simulation files, the
  recorded results (`v4`, `v4up`, `v5`, `upfall`), the design timing (`r3`) and the two proposals
  (`alt` = `docs/design/alternatives.json`, `altcfg` = `config/design_alternatives.json`,
  `popt` = `docs/design/projectile_opt.json`), plus lookups derived from them under `k` (see `buildCtx`;
  `k.bag` and `k.proj` hold the proposal settings and timings for the simulated fall). No number is typed in
  the captions or the storyboard.
- Proposals: both cuts also show the two PROPOSED protections (not built or tested; bench tests planned),
  after the staged carts, which stay the primary design. A scene with `"protection": "airbag"` or
  `"projectile"` replays the simulated fall with that plan from `viewer/js/live/protection.js` (the website's
  code), a PROPOSED chip in the top bar and a live overlay card (`propCard`). The settings are the config's
  own PLACEHOLDER choices (middle of the inflation sweep, a fast flight time from the grid), picked in
  `buildCtx`; `video.js` stops if either plan does not arrive before the simulated impact. The projectile
  replay uses that fast setting for this simulated fall; the optimised launch angle (within the PLACEHOLDER
  limits) and the learned controller come from `docs/design/projectile_opt.json` and are labelled as such.
  The cushion is aimed at the empty floor where the hips will land, never at a person.
- Labels: the 3D scene, its streams and the trigger / caregiver panels are SIMULATED; result tiles, charts
  and model formulas are RECORDED (public datasets); cart speed, staging time and interlocks are DESIGN;
  the revision 2.1 latch and deployment times are PLACEHOLDER. Each panel carries its own badge.
- Fonts: Barlow Semi Condensed (SIL OFL, `vendor/fonts/`) under the family name `SS Sans`, loaded before
  the scene is created so that Windows and Linux lay text out the same way. KaTeX is vendored in `vendor/katex/`.
- `render.mjs`: starts a small local static server (`viewer/`, `video/` and an allow-list of single files:
  `docs/video_math.json`, `docs/design/r3_timing.json`, `docs/design/alternatives.json`,
  `docs/design/projectile_opt.json`, `config/design_alternatives.json`), opens the page in headless Chrome or Edge through `puppeteer-core`,
  screenshots every frame and pipes the JPEGs into ffmpeg (libx264, yuv420p, 30 fps, `+faststart`).
  `render_chunked.mjs` renders in chunks of 300 frames, each in a fresh browser, and joins them.

```
cd video
npm run render:60      # -> out/cut_60s.mp4  + out/cut_60s.srt
npm run render:hero    # -> out/hero_2m30.mp4 + out/hero_2m30.srt
npm run srt            # only the .srt files (fails on TBD / NaN / undefined / null in a caption)
node render.mjs --cut hero --frame 1830 --png <file.png>   # one still, for checks
```

Needs Node 18+, ffmpeg on PATH, `puppeteer-core` resolvable from here, and Chrome or Edge
(set `CHROME_PATH` to override auto-detection; add `--gl swiftshader` if hardware WebGL is unavailable).
`out/` is git-ignored; the earlier revision 2.1 renders are kept there as `rev21_*`.

Open `video.html?cut=60&t=37` in a browser served over http to scrub (arrow keys step a frame, shift+arrow a second).
`scene-test.html?s=fall&t=12.2&view=staging` is a dev page for the 3D scene alone.
