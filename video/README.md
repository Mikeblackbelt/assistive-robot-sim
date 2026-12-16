# SIMULATED walkthrough videos

`video.html` composes the 3D scene (`../viewer/js/scene3d.js`) with a 2D overlay canvas
(captions, risk ribbon, sensor strips, callouts, badges, grain) at 1920x1080. It exposes
`window.renderFrame(i)` (a promise, frame-exact, no internal clock) and
`window.videoInfo = { fps: 30, frames }` for the cut chosen with `?cut=hero` or `?cut=60`.

- `storyboard.json`: timed scenes for both cuts (scenario, scenario-clock mapping, camera keyframes, x-ray/explode, callouts).
- `captions.json`: captions per cut with start/end. Data values are placeholders such as
  `{unsteady.risk.cue_s|s1}` filled from `viewer/data` by `captions-lib.js`, which both the burned-in
  captions and the `.srt` writer use, so they cannot differ.
- `render.mjs`: starts a small local static server (`viewer/` and `video/` only), opens the page in
  headless Chrome or Edge through `puppeteer-core`, screenshots every frame and pipes the JPEGs into
  ffmpeg (libx264, yuv420p, 30 fps, crf 18, `+faststart`). No frames are written to disk.

```
cd video
npm run render:60      # -> out/cut_60s.mp4  + out/cut_60s.srt
npm run render:hero    # -> out/hero_2m30.mp4 + out/hero_2m30.srt
npm run srt            # only the .srt files
node render.mjs --cut hero --frame 900 --png <file.png>   # one still, for checks
```

Needs Node 18+, ffmpeg on PATH, `puppeteer-core` resolvable from here, and Chrome or Edge
(set `CHROME_PATH` to override auto-detection; add `--gl swiftshader` if hardware WebGL is unavailable).
`out/` is git-ignored.

Open `video.html?cut=60&t=37` in a browser served over http to scrub (arrow keys step a frame, shift+arrow a second).
`scene-test.html?s=unsteady&t=11&view=xray` is a dev page for the 3D scene alone.
