// Automated QA for the walkthrough page (headless Chrome via puppeteer-core).
//
//   node viewer/qa.mjs                      # check the page as served from viewer/
//   node viewer/qa.mjs --shots <dir> --full # also save full-page screenshots (1920x1080, 1366x768)
//   node viewer/qa.mjs --fixtures <dir>     # answer data/real/* requests from <dir> (test files)
//   --sizes 1920x1080,1366x768  --stages raw,eeg  (per-stage screenshots with --shots)
//   --no3d                                  # withhold js/scene3d.js and check the 2D fallback
//   --base https://<site>                   # check a deployed copy (site root that serves /viewer/ and /video/out/)
//
// Chrome: env CHROME_PATH, else the default Windows / macOS / Linux install paths.
// Asserts: every stage section renders; the pipeline bar jumps to each stage; every canvas
// plot carries a visible SIMULATED / RECORDED / SOURCED / TBD badge inside its frame; no
// "NaN" / "undefined" text in the stages; the code modal lists each stage's entries; no
// console errors except 404s for files that do not exist yet (real/*, scene3d, vendor, video).
// The robot stage's revision 3 staging timeline panel exists with a SIMULATED label and its plot.
// The live simulation (first screen) sits above the intro and the stages, runs the 3D scene,
// every sidebar card carries a SIMULATED badge, the controls drive the cards (trigger fires just
// after robot.trigger.trigger_s, read from the data in the page), and no NaN text appears at any
// sampled time; the improvements / proposal sections exist after the stages (rendered or TBD).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]] : a), []));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.jsonl': 'text/plain', '.mp4': 'video/mp4', '.svg': 'image/svg+xml', '.png': 'image/png' };
function serve(root) {
  const srv = http.createServer((req, res) => {
    const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const p = path.normalize(path.join(root, u === '/' ? 'index.html' : u));
    if (!p.startsWith(root)) { res.writeHead(403); res.end(); return; }
    fs.stat(p, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream', 'Content-Length': st.size });
      if (req.method === 'HEAD') res.end(); else fs.createReadStream(p).pipe(res);
    });
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv)));
}
function chromePath() {
  const c = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return c.find((p) => p && fs.existsSync(p));
}
// js/sections/* and css/sections.css are written separately; until they exist the page shows TBD panels
const ALLOWED_404 = /\/data\/real\/|\/js\/scene3d\.js|\/vendor\/|\/video\/|\/js\/sections\/|\/css\/sections\.css/;

const failures = [];

/** Checks of the live simulation section (run at the top of the page). */
async function liveChecks(page, tag) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForFunction(() => { const l = document.getElementById('live'); return l && l.dataset.ready === '1'; }, { timeout: 30000 }).catch(() => {});
  const info = await page.evaluate(() => {
    const live = document.getElementById('live');
    if (!live) return { ok: false, why: 'no #live section' };
    const after = (a, b) => !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
    const stage = live.querySelector('.live-stage'), side = live.querySelector('.live-side');
    const sr = stage && stage.getBoundingClientRect(), dr = side && side.getBoundingClientRect();
    const bar = document.getElementById('pbar').getBoundingClientRect().bottom;
    return {
      ok: live.dataset.ready === '1', beforeIntro: after(live, document.getElementById('top')), beforeStages: after(live, document.getElementById('stages')),
      top: Math.round(live.getBoundingClientRect().top - bar), stageTop: sr ? Math.round(sr.top) : -1, stageBottom: sr ? Math.round(sr.bottom) : -1,
      sideBySide: !!(sr && dr && dr.left >= sr.right - 1), below: !!(sr && dr && dr.top >= sr.bottom - 1), h: innerHeight, w: innerWidth,
    };
  });
  check(info.ok && info.beforeIntro && info.beforeStages && info.top >= 0 && info.top < 60 && info.stageTop < info.h && (info.stageBottom <= info.h + 2 || info.w <= 1100),
    `[${tag}] live simulation is the first screen, above the intro and the stages, its 3D view inside the first viewport (${JSON.stringify(info)})`);
  if (info.w > 1100) check(info.sideBySide, `[${tag}] live metrics sidebar sits to the right of the scene`);
  else check(info.below, `[${tag}] narrow screen: live metrics stack below the scene`);
  // the 3D scene must really run in the live canvas (or, with --no3d, the 2D fallback is drawn)
  const mode = await page.evaluate(() => {
    const live = document.getElementById('live'), c = live.querySelector('.live-stage canvas');
    const tagText = (live.querySelector('.live-mode') || {}).textContent || '';
    let webgl = false, drawn = false;
    if (c) {
      webgl = !!(c.getContext('webgl2') || c.getContext('webgl'));
      if (!webgl) { const g = c.getContext('2d'); if (g && c.width) { const px = g.getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < px.length; i += 16) if (px[i] > 0) { drawn = true; break; } } }
    }
    return { mode: live.dataset.mode, tagText, webgl, drawn };
  });
  if (args.no3d) check(mode.mode === '2d' && mode.drawn && /2D fallback/.test(mode.tagText), `[${tag}] 3D module withheld: the live canvas draws the 2D fallback (${mode.tagText})`);
  else check(mode.mode === '3d' && mode.webgl && !/fallback/i.test(mode.tagText), `[${tag}] live canvas runs the 3D scene (mode ${mode.mode}, "${mode.tagText}")`);
  // every sidebar card: SIMULATED badge
  const NEED = ['protection', 'imu', 'waist', 'eeg', 'insole', 'risk', 'trigger', 'carts', 'assist', 'caregiver'];
  const cards = await page.$$eval('#live .live-side .lcard', (cs) => cs.map((c) => ({ key: c.dataset.card, badge: ((c.querySelector('.plot-badge .badge') || {}).textContent || '').trim(), canvases: c.querySelectorAll('canvas').length })));
  const badCards = cards.filter((c) => c.badge !== 'SIMULATED');
  check(NEED.every((k) => cards.some((c) => c.key === k)) && badCards.length === 0,
    `[${tag}] ${cards.length} live metric cards (${cards.map((c) => c.key).join(', ')}), each with a SIMULATED badge${badCards.length ? ': bad ' + JSON.stringify(badCards) : ''}`);
  // controls helpers
  const pause = () => page.evaluate(() => { const b = document.querySelector('#live .live-play'); if (document.getElementById('live').dataset.playing === '1') b.click(); });
  const pick = (re) => page.evaluate((src) => { const b = [...document.querySelectorAll('#live .live-controls button')].find((x) => new RegExp(src, 'i').test(x.textContent)); if (b) b.click(); return !!b; }, re);
  const seek = (t) => page.evaluate((t) => { const r = document.querySelector('#live .ltl-range'); r.value = String(t); r.dispatchEvent(new Event('input', { bubbles: true })); return +document.getElementById('live').dataset.t; }, t);
  const state = (k) => page.$eval(`#live .lcard[data-card="${k}"]`, (n) => n.dataset.state || '');
  await pause();
  // pre-impact trigger: time read from the scenario file in the page, then the UI is driven
  await pick('^Sideways fall$');
  const fall = await page.evaluate(async () => {
    const d = await (await fetch('data/sim_fall.json')).json();
    const m = document.querySelector('#live [data-marker="trigger"]'), c = document.querySelector('#live [data-marker="caregiver"]');
    return { ts: d.robot.trigger.trigger_s, side: d.robot.trigger.side, marker: m ? +m.dataset.t : null, fd: d.robot.fall_detected_s, cmarker: c ? +c.dataset.t : null,
      hold: ((d.robot.staging_variants || {}).lane_blocked || {}).holds?.[0] || null };
  });
  check(typeof fall.ts === 'number' && fall.marker === fall.ts, `[${tag}] the timeline's trigger marker sits at robot.trigger.trigger_s (${fall.marker} vs ${fall.ts})`);
  await seek(fall.ts - 0.3);
  const before = await state('trigger');
  await seek(fall.ts + 0.1);
  await page.waitForFunction(() => { const n = document.querySelector('#live .lcard[data-card="trigger"]'); return n && n.dataset.state === 'fired'; }, { timeout: 5000 }).catch(() => {});
  const trg = await page.$eval('#live .lcard[data-card="trigger"]', (n) => ({ state: n.dataset.state, text: n.innerText }));
  check(before === 'waiting' && trg.state === 'fired' && trg.text.includes(fall.side), `[${tag}] seeking the fall to just after the trigger time shows the trigger fired (before: ${before}, after: ${trg.state}, side ${fall.side})`);
  if (typeof fall.fd === 'number') {
    await seek(fall.fd - 0.2); const c0 = await state('caregiver');
    await seek(fall.fd + 0.1); const c1 = await state('caregiver');
    check(c0 === 'not-sent' && c1 === 'sent' && fall.cmarker === fall.fd, `[${tag}] caregiver card switches to sent at robot.fall_detected_s (${c0} -> ${c1})`);
  }
  // what-if variants: assist mode off keeps the carts docked and shows OFF; a blocked lane holds the right cart
  if (await pick('^Assist mode off$')) {
    await seek(5);
    const a = await page.evaluate(() => ({ assist: document.querySelector('#live .lcard[data-card="assist"]').dataset.state, chip: document.querySelector('#live .live-stage .assist').textContent,
      carts: document.querySelector('#live .lcard[data-card="carts"]').innerText, note: document.querySelector('#live .live-note').textContent }));
    check(a.assist === 'off' && /OFF/.test(a.chip) && (a.carts.match(/\bdocked\b/g) || []).length >= 2 && /assist mode off/i.test(a.note), `[${tag}] what-if "assist mode off": assist shown OFF, both carts docked, variant note shown`);
  }
  if (fall.hold && await pick('^Object in the right lane$')) {
    await seek(fall.hold.t);
    const h = await state('carts');
    check(h === 'held', `[${tag}] what-if "object in the right lane": the right cart is held at ${fall.hold.t} s (state ${h})`);
  }
  await pick('^As designed$');
  // keyboard: focus the scene, arrows step, space plays and pauses
  await pause();
  await seek(2);
  await page.focus('#live .live-stage');
  const t0 = await page.$eval('#live', (n) => +n.dataset.t);
  await page.keyboard.press('ArrowRight');
  const t1 = await page.$eval('#live', (n) => +n.dataset.t);
  await page.keyboard.press('Space');
  const p1 = await page.$eval('#live', (n) => n.dataset.playing);
  await page.keyboard.press('Space');
  const p2 = await page.$eval('#live', (n) => n.dataset.playing);
  await page.click('#live button[aria-label="Step forward 0.1 seconds"]');
  const t2 = await page.$eval('#live', (n) => +n.dataset.t);
  await page.keyboard.press('ArrowLeft');
  const t3 = await page.$eval('#live', (n) => +n.dataset.t);
  check(Math.abs(t1 - t0 - 0.1) < 0.011 && p1 === '1' && p2 === '0' && Math.abs(t2 - t3 - 0.1) < 0.011,
    `[${tag}] keyboard: arrow steps 0.1 s (${t0} -> ${t1}), space plays and pauses (${p1}, ${p2}), arrows still step after clicking a button (${t2} -> ${t3})`);
  // no NaN / undefined / null / Infinity text at sampled times in every scenario and variant
  const badLive = [];
  for (const [scen, variants] of [['Ordinary rise', ['']], ['Unsteady rise', ['']], ['Sideways fall', ['As designed', 'Assist mode off', 'Object in the right lane']]]) {
    await pick('^' + scen + '$');
    for (const v of variants) {
      if (v) await pick('^' + v + '$');
      const [lo, hi, occ] = await page.evaluate(async (scen) => {
        const r = document.querySelector('#live .ltl-range');
        const key = document.getElementById('live').dataset.scenario;
        const d = await (await fetch(`data/sim_${key}.json`)).json();
        const o = d.truth && d.truth.hip_occlusion;
        return [+r.min, +r.max, Array.isArray(o) ? (o[0] + o[1]) / 2 : null];
      }, scen);
      const times = [lo, lo + 0.05, -0.01, 0, 0.02, hi];
      for (let k = 1; k < 12; k++) times.push(lo + ((hi - lo) * k) / 12);
      if (occ !== null) times.push(occ);
      for (const t of times) {
        await seek(t);
        const txt = await page.$eval('#live', (n) => n.innerText);
        const m = txt.match(/.{0,30}\b(NaN|undefined|Infinity|null)\b.{0,30}/g);
        if (m) badLive.push(`${scen}${v ? '/' + v : ''} t=${t.toFixed(2)}: ${m[0]}`);
      }
    }
  }
  check(badLive.length === 0, `[${tag}] no NaN / undefined / Infinity / null text in the live section at sampled times (incl. before the recording and hidden hips)${badLive.length ? ': ' + badLive.slice(0, 3).join(' | ') : ''}`);
  await pick('^Sideways fall$');
  await pick('^As designed$');
  await protectionChecks(page, tag, { pick, seek, pause });
  // improvements / proposal mount points after the stages (rendered, or a TBD panel when the module is missing)
  const ex = await page.evaluate(() => ['improvements', 'proposal'].map((id) => {
    const n = document.getElementById(id), st = document.getElementById('stages');
    return { id, exists: !!n, after: !!(n && st && (st.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING)), ready: n && n.dataset.ready, status: n && n.dataset.status, error: n && n.dataset.error, empty: !n || !n.textContent.trim() };
  }));
  const onDisk = (id) => fs.existsSync(path.join(ROOT, 'js', 'sections', id + '.js'));
  const exBad = ex.filter((x) => !x.exists || !x.after || x.ready !== '1' || x.empty || (onDisk(x.id) && x.status !== 'rendered'));
  check(exBad.length === 0, `[${tag}] improvements and proposal sections follow the stages (${ex.map((x) => `${x.id}: ${x.status}${onDisk(x.id) ? '' : ' (module not written yet)'}`).join(', ')})${exBad.length ? ': ' + JSON.stringify(exBad) : ''}`);
}
/**
 * Protection selector: staged carts (default) or the PROPOSED hip airbag belt / projectile launch. Thresholds
 * are read from the data in the page: the head start (impact mark - trigger) of sim_fall.json, the Bluetooth
 * latency and slider ranges of config/design_alternatives.json and the best-case rows of
 * docs/design/alternatives.json.
 */
async function protectionChecks(page, tag, { pick, seek, pause }) {
  const card = () => page.$eval('#live .lcard[data-card="protection"]', (n) => ({ ...n.dataset, text: n.innerText, badge: ((n.querySelector('.lcard-head .plot-badge .badge') || {}).textContent || '').trim() }));
  const chip = () => page.$eval('#live .live-stage .tl', (n) => n.innerText);
  const setSlider = (v) => page.evaluate((v) => { const r = document.querySelector('#live .lcard[data-card="protection"] input[type=range]'); if (!r) return null; r.value = String(v); r.dispatchEvent(new Event('input', { bubbles: true })); return +r.value; }, v);
  const setVia = (on) => page.evaluate((on) => { const c = document.querySelector('#live .lcard[data-card="protection"] input[type=checkbox]'); if (!c) return null; if (c.checked !== on) c.click(); return c.checked; }, on);
  const mode = (re) => pick(re);
  const D = await page.evaluate(async () => {
    const j = async (u) => { const r = await fetch(u); return r.ok ? r.json() : null; };
    const [fall, cfg, alt] = await Promise.all([j('data/sim_fall.json'), j('../config/design_alternatives.json'), j('../docs/design/alternatives.json')]);
    const segs = [...document.querySelectorAll('#live .prot-seg button')].map((b) => b.innerText.trim());
    const r = (sel) => { const n = document.querySelector(sel); return n ? { min: +n.min, max: +n.max, step: +n.step } : null; };
    return { trig: fall.robot.trigger.trigger_s, impact: fall.truth.impact_mark, ble: cfg && cfg.airbag.bluetooth.latency_s, latch: cfg && cfg.projectile.latch_s, settle: cfg && cfg.projectile.settle_s,
      rows: alt ? alt.projectile.rows.map((q) => ({ T: q.flight_s, v0: q.drag.v0 })) : [], segs, url: location.search };
  });
  check(D.segs.length === 3 && /^Staged carts/.test(D.segs[0]) && /^Hip airbag belt \(proposed\)$/.test(D.segs[1]) && /^Projectile launch \(proposed\)$/.test(D.segs[2]),
    `[${tag}] protection selector: ${D.segs.join(' / ')}`);
  const c0 = await card();
  check(c0.badge === 'SIMULATED' && c0.mode === 'carts' && /DESIGN/.test(c0.text), `[${tag}] protection card: SIMULATED badge, default mode staged carts (DESIGN) (${c0.mode}, ${c0.badge})`);
  const head = D.impact - D.trig;
  // ---- hip airbag belt
  await mode('^Hip airbag belt');
  await pause();
  const step = 0.01;
  const fast = Math.floor((head - 1e-6) / step) * step;        // inflates just before the impact mark (on the belt)
  const slow = Math.ceil((head - D.ble + 1e-6) / step) * step; // just too slow once the Bluetooth latency is added
  await setVia(false); const vf = await setSlider(fast.toFixed(2)); const a1 = await card();
  await setSlider(slow.toFixed(2)); const a2 = await card();
  await setVia(true); const a3 = await card();
  check(Math.abs(vf - fast) < 1e-6 && a1.verdict === 'in-time' && a2.verdict === 'in-time' && a3.verdict === 'late' && /LATE/.test(a3.text) && /target the bench tests/.test(a3.text) && /IN TIME/.test(a1.text),
    `[${tag}] airbag (head start ${head.toFixed(3)} s): inflation ${fast.toFixed(2)} s on the belt IN TIME (${a1.verdict}), ${slow.toFixed(2)} s on the belt ${a2.verdict}, through the robot (+${D.ble} s Bluetooth) LATE (${a3.verdict})`);
  check(/never carries/.test(a3.text) && /video, EEG/.test(a3.text) && /PLACEHOLDER/.test(a3.text) && /Proposed · bench tests planned/.test(a3.text) && /PROPOSED/.test(await chip()),
    `[${tag}] airbag card shows the Bluetooth role (never carries video, EEG), PLACEHOLDER inputs and "Proposed · bench tests planned"`);
  await setVia(false);
  const ab = await page.evaluate(() => ({ s: +document.querySelector('#live [data-marker="bag_start"]')?.dataset.t, f: +document.querySelector('#live [data-marker="bag_full"]')?.dataset.t }));
  await seek(((ab.s + ab.f) / 2).toFixed(2));
  const am = await chip(), an = (await card()).now;
  check(Number.isFinite(ab.s) && Number.isFinite(ab.f) && ab.f > ab.s && /airbags: inflating/.test(am) && /inflating/.test(an), `[${tag}] airbag timeline markers (${ab.s} -> ${ab.f} s); mid-inflation the scene chip and the card say inflating (${an})`);
  // keyboard: the slider steps with the arrow keys and the plan follows
  await page.focus('#live .lcard[data-card="protection"] input[type=range]');
  const k0 = await page.$eval('#live .lcard[data-card="protection"]', (n) => n.querySelector('input[type=range]').value);
  await page.keyboard.press('ArrowRight');
  const k1 = await page.$eval('#live .lcard[data-card="protection"]', (n) => ({ v: n.querySelector('input[type=range]').value, out: n.querySelector('output').textContent }));
  check(Math.abs(+k1.v - +k0 - step) < 1e-6 && k1.out.startsWith((+k1.v).toFixed(2)), `[${tag}] keyboard: the inflation slider steps with the arrow keys (${k0} -> ${k1.v}, readout ${k1.out})`);
  // ---- projectile launch
  await mode('^Projectile launch');
  await pause();
  const need = (q) => D.latch + q.T + D.settle;
  const inRow = D.rows.filter((q) => need(q) < head).sort((a, b) => b.T - a.T)[0];
  const lateRow = D.rows.filter((q) => need(q) > head).sort((a, b) => a.T - b.T)[0];
  const pr = [];
  for (const q of [inRow, lateRow]) {
    if (!q) continue;
    await setSlider(q.T); const c = await card();
    pr.push({ T: q.T, v0: +c.v0, ref: q.v0, err: Math.abs(+c.v0 - q.v0) / q.v0, verdict: c.verdict, kmh: /km\/h/.test(c.text) });
  }
  check(pr.length === 2 && pr.every((x) => x.err < 0.02 && x.kmh) && pr[0].verdict === 'in-time' && pr[1].verdict === 'late',
    `[${tag}] projectile: launch speed matches docs/design/alternatives.json within 2% and the verdict flips across the head start ${JSON.stringify(pr.map((x) => ({ T: x.T, v0: +x.v0.toFixed(2), ref: +x.ref.toFixed(2), verdict: x.verdict })))}`);
  const pm = await page.evaluate(() => Object.fromEntries(['launch', 'land', 'settled'].map((k) => [k, +document.querySelector(`#live [data-marker="${k}"]`)?.dataset.t])));
  await seek(((pm.launch + pm.land) / 2).toFixed(2)); const f1 = await chip();
  await seek((pm.settled + 0.3).toFixed(2)); const f2 = await chip();
  const pc = await card();
  check(pm.launch < pm.land && pm.land < pm.settled && /cushion: in flight/.test(f1) && /cushion: in place/.test(f2) && /bench/.test(pc.text + f2) && /never toward a person/.test(pc.text),
    `[${tag}] projectile timeline markers (launch ${pm.launch}, lands ${pm.land}, settled ${pm.settled}); scene chip in flight then in place; "bench only" and "never toward a person" shown`);
  // the mode stays when switching scenarios; with no trigger nothing deploys (both proposals)
  const nd = [];
  for (const [m, re] of [['projectile', '^Projectile launch'], ['airbag', '^Hip airbag belt']]) {
    await mode(re);
    for (const scen of ['Ordinary rise', 'Unsteady rise']) {
      await pick('^' + scen + '$');
      await seek(15);
      const c = await card(), ch = await chip(), dm = await page.$eval('#live', (n) => n.dataset.protection);
      nd.push({ m, scen, ok: dm === m && c.mode === m && c.status === 'no-trigger' && c.verdict === 'none' && /nothing deploys/.test(c.text) && /no trigger, nothing deploys/.test(ch) });
    }
  }
  check(nd.every((x) => x.ok), `[${tag}] the protection mode is kept across scenarios, and with no trigger nothing deploys (${nd.map((x) => `${x.m}/${x.scen}: ${x.ok ? 'ok' : 'FAIL'}`).join(', ')})`);
  // assist mode off: the robot disarms the belt / the launcher, nothing deploys
  await pick('^Sideways fall$');
  if (await pick('^Assist mode off$')) {
    const c = await card();
    check(c.status === 'assist-off' && /nothing deploys/.test(c.text), `[${tag}] what-if assist mode off with the airbag belt: disarmed, nothing deploys (${c.status})`);
    await pick('^As designed$');
  }
  // no NaN / undefined text in every mode, scenario and allowed variant
  const bad = [];
  for (const re of ['^Staged carts', '^Hip airbag belt', '^Projectile launch']) {
    await mode(re);
    for (const scen of ['Ordinary rise', 'Unsteady rise', 'Sideways fall']) {
      await pick('^' + scen + '$');
      const vars = await page.$$eval('#live .live-controls .ctl-group:not([hidden]) .seg button', (bs) => bs.map((b) => b.textContent.trim()).filter((t) => /^(As designed|Assist mode off|Object in the right lane)$/.test(t)));
      for (const v of vars.length ? vars : ['']) {
        if (v) await pick('^' + v + '$');
        for (const t of [-5, 6, D.trig - 0.05, D.trig + 0.08, D.impact + 0.02, 15, 23]) {
          await seek(t.toFixed(2));
          const txt = await page.$eval('#live', (n) => n.innerText);
          const m = txt.match(/.{0,30}\b(NaN|undefined|Infinity|null)\b.{0,30}/g);
          if (m) bad.push(`${re}/${scen}/${v} t=${t.toFixed(2)}: ${m[0]}`);
        }
      }
      await pick('^As designed$');
    }
  }
  check(bad.length === 0, `[${tag}] no NaN / undefined / Infinity / null text in the live section in every protection mode${bad.length ? ': ' + bad.slice(0, 3).join(' | ') : ''}`);
  // back to the default: staged carts, sideways fall, as designed; the address carries no mode
  await mode('^Staged carts');
  await pick('^Sideways fall$'); await pick('^As designed$');
  const back = await page.evaluate(() => ({ m: document.getElementById('live').dataset.protection, carts: document.querySelector('#live .lcard[data-card="carts"]').dataset.state, q: location.search }));
  check(back.m === 'carts' && back.carts !== 'unused' && !/protect=/.test(back.q), `[${tag}] back to staged carts: carts card active again, no ?protect= in the address (${JSON.stringify(back)})`);
}
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) failures.push(msg); };

// serve the repository root (as the README says) so the page can reach ../video/out/
const REPO = path.dirname(ROOT);
// --base <url>: check a deployed copy instead (e.g. the Netlify site), with no local server
const srv = args.base ? null : await serve(REPO);
const base = args.base ? String(args.base).replace(/\/?$/, '/') + 'viewer/index.html' : `http://127.0.0.1:${srv.address().port}/viewer/index.html`;
const browser = await puppeteer.launch({ executablePath: chromePath(), headless: 'new', args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const sizes = (args.sizes ? String(args.sizes) : '1920x1080,1366x768').split(',').map((s) => s.split('x').map(Number));
try {
  for (const [w, h] of sizes) {
    const page = await browser.newPage();
    await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
    const errors = [], missing = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
    page.on('response', (r) => { if (r.status() >= 400) (ALLOWED_404.test(r.url()) ? missing : errors).push(`${r.status()} ${r.url().replace(base, '/')}`); });
    page.on('requestfailed', (r) => { if (!ALLOWED_404.test(r.url())) errors.push('requestfailed ' + r.url()); });
    if (args.fixtures || args.no3d) {
      const fx = args.fixtures ? path.resolve(String(args.fixtures)) : null;
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        if (args.no3d && /\/js\/scene3d\.js/.test(req.url())) return req.respond({ status: 404, body: 'not found' });
        const m = /\/data\/real\/([^?]+)/.exec(req.url());
        if (!m || !fx) return req.continue();
        const f = path.join(fx, m[1]);
        if (fs.existsSync(f)) req.respond({ status: 200, contentType: f.endsWith('.json') ? 'application/json' : 'text/plain', body: fs.readFileSync(f) });
        else req.respond({ status: 404, body: 'not found' });
      });
    }
    await page.goto(base, { waitUntil: 'networkidle0', timeout: 90000 });
    await page.waitForFunction(() => document.body.dataset.ready === '1', { timeout: 60000 });
    const tag = `${w}x${h}`;
    const vids = ['hero_2m30.mp4', 'cut_60s.mp4'].filter((f) => fs.existsSync(path.join(REPO, 'video', 'out', f)));
    if (vids.length) {
      const cards = await page.$$eval('#stage-finished video', (v) => v.map((x) => x.getAttribute('src')));
      check(cards.length === vids.length, `[${tag}] stage 14 embeds the rendered videos (${cards.join(', ') || 'none'})`);
    }
    const pipe = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'pipeline.json'), 'utf8'));
    const ids = pipe.stages.map((s) => s.id);
    const present = await page.$$eval('section.stage', (s) => s.map((x) => [x.dataset.stage, x.dataset.ready]));
    check(present.length === ids.length && ids.every((id) => present.some(([s, r]) => s === id && r === '1')), `[${tag}] all ${ids.length} stage sections exist and rendered`);
    // ---------------------------------------------------------------- live simulation (first screen)
    await liveChecks(page, tag);
    // load every lazy layout by scrolling through the page once
    await page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += 700) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 30)); } window.scrollTo(0, 0); });
    // badges on every plot
    const plots = await page.$$eval('main [data-plot], main figure.plot', (figs) => figs.map((f) => {
      const b = f.querySelector('.plot-badge .badge') || f.querySelector('.badge');
      if (!b) return { ok: false, why: 'no badge', title: f.textContent.slice(0, 60) };
      const fr = f.getBoundingClientRect(), br = b.getBoundingClientRect(), cs = getComputedStyle(b);
      const inside = br.left >= fr.left - 1 && br.right <= fr.right + 1 && br.top >= fr.top - 1 && br.bottom <= fr.bottom + 1;
      const visible = br.width > 0 && br.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0;
      const text = b.textContent.trim();
      return { ok: inside && visible && /^(SIMULATED|RECORDED|SOURCED|TBD|DEMO|DESIGN)$/.test(text), why: `${text} inside=${inside} visible=${visible}`, title: (f.querySelector('.plot-title') || f).textContent.slice(0, 60) };
    }));
    const bad = plots.filter((p) => !p.ok);
    check(plots.length > 20 && bad.length === 0, `[${tag}] ${plots.length} plots, each with a visible data-label badge inside its frame${bad.length ? ': ' + JSON.stringify(bad.slice(0, 5)) : ''}`);
    // stage 10: the revision 3 staging timeline panel is there, labelled SIMULATED, with its plot
    const staging = await page.evaluate(() => {
      const p = document.querySelector('#stage-robot [data-qa="staging"]');
      if (!p) return { ok: false, why: 'panel missing' };
      const b = p.querySelector('.badge'), fig = p.querySelector('figure.plot');
      const fb = fig && fig.querySelector('.plot-badge .badge');
      const why = `panel ${b ? b.textContent.trim() : 'no badge'}, plot ${fb ? fb.textContent.trim() : 'missing'}`;
      return { ok: !!(b && fb && b.textContent.trim() === 'SIMULATED' && fb.textContent.trim() === 'SIMULATED'), why };
    });
    check(staging.ok, `[${tag}] robot stage shows the revision 3 staging timeline labelled SIMULATED (${staging.why})`);
    const orphanCanvas = await page.$$eval('main canvas', (cs) => cs.filter((c) => !c.closest('[data-plot], figure.plot')).length);
    check(orphanCanvas === 0, `[${tag}] every canvas sits inside a labelled plot frame (${orphanCanvas} orphan)`);
    const counts = await page.$$eval('main [data-plot] .plot-badge .badge, main figure.plot .plot-badge .badge', (bs) => bs.reduce((a, b) => { a[b.textContent] = (a[b.textContent] || 0) + 1; return a; }, {}));
    console.log(`     badge counts: ${JSON.stringify(counts)}`);
    // every metric block (stat card, check list, key-value list, table) is labelled in itself or its panel
    const unlabeled = await page.$$eval('#stages .stat, #stages .checks, #stages .kv, #stages .tbl-wrap', (els) => els.filter((e) => {
      const vis = (b) => b && b.getBoundingClientRect().width > 0;
      if (vis(e.querySelector('.badge'))) return false;
      const p = e.closest('.panel');
      return !(p && vis(p.firstElementChild && p.firstElementChild.querySelector('.badge')));
    }).map((e) => (e.textContent || '').trim().slice(0, 50)));
    check(unlabeled.length === 0, `[${tag}] every stat / check list / key-value list / table carries a data label${unlabeled.length ? ': ' + JSON.stringify(unlabeled.slice(0, 5)) : ''}`);
    // nothing wider than the viewport; the ablation table fits without horizontal scrolling
    const widths = await page.evaluate(() => {
      const d = document.documentElement;
      const ab = document.querySelector('[data-qa="ablation"] .tbl-scroll');
      return { doc: d.scrollWidth - d.clientWidth, abl: ab ? ab.scrollWidth - ab.clientWidth : 0 };
    });
    check(widths.doc <= 0 && widths.abl <= 1, `[${tag}] no horizontal overflow (page ${widths.doc}px, ablation table ${widths.abl}px)`);
    if (args.no3d) {
      const drawn = await page.evaluate(() => {
        const c = document.querySelector('#stage-robot .robot-stage canvas');
        const g = c && c.getContext('2d');
        if (!g) return false;
        const px = g.getImageData(0, 0, c.width, c.height).data;
        for (let i = 3; i < px.length; i += 4) if (px[i] > 0) return true;
        return false;
      });
      const mode = await page.$eval('#stage-robot .robot-overlay .tr .hud', (n) => n.textContent);
      check(drawn && /2D fallback/.test(mode), `[${tag}] 3D module withheld: 2D fallback canvas is drawn (${mode})`);
    } else {
      // the 3D scene must actually be in use: a silent fallback is a failure
      await page.$eval('#stage-robot', (n) => n.scrollIntoView());
      await new Promise((r) => setTimeout(r, 1500));
      const mode = await page.$eval('#stage-robot .robot-overlay .tr .hud', (n) => n.textContent).catch(() => '');
      const webgl = await page.evaluate(() => {
        const c = document.querySelector('#stage-robot .robot-stage canvas');
        return !!(c && (c.getContext('webgl2') || c.getContext('webgl')));
      });
      check(!/fallback/i.test(mode) && webgl, `[${tag}] stage 10 runs the 3D scene, not the 2D fallback (mode: "${mode.trim()}")`);
    }
    // no NaN / undefined text
    const txt = await page.$eval('#stages', (n) => n.innerText);
    const badTxt = (txt.match(/.{0,40}\b(NaN|undefined|Infinity|null)\b.{0,40}/g) || []);
    check(badTxt.length === 0, `[${tag}] no NaN / undefined / Infinity / null text in the stages${badTxt.length ? ': ' + badTxt.slice(0, 3).join(' | ') : ''}`);
    // pipeline bar jumps
    let jumpsOk = true;
    const jumpFail = [];
    const navIds = await page.$$eval('#pbar-list li', (ls) => ls.map((l) => l.dataset.stage));
    const extraIds = ['live', 'improvements', 'proposal'];
    check(ids.every((id) => navIds.includes(id)) && extraIds.every((id) => navIds.includes(id)) && navIds[0] === 'live' && navIds.slice(-2).join() === 'improvements,proposal',
      `[${tag}] pipeline bar lists Live, the ${ids.length} stages, Improvements and Proposal (${navIds.length} entries)`);
    for (const id of navIds) {
      await page.click(`#pbar-list li[data-stage="${id}"] button`);
      // wait until smooth scrolling has settled (a fixed delay was too short for long jumps)
      await new Promise((r) => setTimeout(r, 300));
      await page.waitForFunction(() => new Promise((res) => { const y = scrollY; setTimeout(() => res(scrollY === y), 250); }), { timeout: 10000, polling: 300 }).catch(() => {});
      const r = await page.evaluate((id) => {
        const s = (document.getElementById('stage-' + id) || document.getElementById(id)).getBoundingClientRect();
        const bar = document.getElementById('pbar').getBoundingClientRect();
        const cur = document.querySelector('#pbar-list li.current');
        const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 4;
        return { top: s.top, bar: bar.bottom, cur: cur && cur.dataset.stage, atEnd, visible: s.top < innerHeight && s.bottom > bar.bottom };
      }, id);
      const ok = r.cur === id && r.visible && (Math.abs(r.top - r.bar) < 40 || r.atEnd);
      if (!ok) { jumpsOk = false; jumpFail.push(`${id}:${JSON.stringify(r)}`); }
    }
    check(jumpsOk, `[${tag}] pipeline bar jumps to every entry (live, stages, improvements, proposal) and highlights it${jumpFail.length ? ': ' + jumpFail.join(' ') : ''}`);
    // code modal
    const st = pipe.stages.find((s) => s.code.length > 2);
    await page.click(`button[data-code="${st.id}"]`);
    await page.waitForFunction(() => document.querySelectorAll('#cm-body .cm-entry').length > 0, { timeout: 10000 });
    const n = await page.$$eval('#cm-body .cm-entry', (e) => e.length);
    const hl = await page.$$eval('#cm-body .tok-k', (e) => e.length);
    check(n === st.code.length && hl > 0, `[${tag}] code modal for stage ${st.n} lists ${n}/${st.code.length} entries with highlighting`);
    await page.click('#cm-close');
    if (args.shots) {
      const dir = path.resolve(String(args.shots));
      fs.mkdirSync(dir, { recursive: true });
      await page.evaluate(() => window.scrollTo(0, 0));
      await new Promise((r) => setTimeout(r, 400));
      {
        // first screen: the live simulation, paused at a moment just after the pre-impact trigger
        await page.evaluate(() => {
          const b = [...document.querySelectorAll('#live .live-controls button')].find((x) => /fall/i.test(x.textContent));
          if (b) b.click();
          const m = document.querySelector('#live [data-marker="trigger"]');
          const r = document.querySelector('#live .ltl-range');
          if (m && r) { r.value = String(+m.dataset.t + 0.25); r.dispatchEvent(new Event('input', { bubbles: true })); }
        });
        await new Promise((r) => setTimeout(r, 800));
        const f = path.join(dir, `live_${tag}${args.fixtures ? '_fixtures' : ''}.png`);
        await page.screenshot({ path: f });
        console.log('     screenshot ' + f);
        // the safety view (future-work arm inset) under the overlay chips
        const viewBtn = (name) => page.evaluate((name) => { const b = [...document.querySelectorAll('#live .live-controls button')].find((x) => x.textContent.trim() === name); if (b) b.click(); return !!b; }, name);
        if (await viewBtn('safety')) {
          await new Promise((r) => setTimeout(r, 800));
          const g2 = path.join(dir, `live_safety_${tag}${args.fixtures ? '_fixtures' : ''}.png`);
          await page.screenshot({ path: g2 });
          console.log('     screenshot ' + g2);
          await viewBtn('wide');
        }
      }
      if (args.full) {
        const f = path.join(dir, `full_${tag}${args.fixtures ? '_fixtures' : ''}.png`);
        await page.screenshot({ path: f, fullPage: true });
        console.log('     screenshot ' + f);
      }
      for (const id of (String(args.stages || '').split(',').filter(Boolean))) {
        await page.evaluate((id) => document.getElementById('stage-' + id).scrollIntoView(), id);
        await new Promise((r) => setTimeout(r, 500));
        const el = await page.$('#stage-' + id);
        const g = path.join(dir, `stage_${id}_${tag}${args.fixtures ? '_fixtures' : ''}.png`);
        await el.screenshot({ path: g });
        console.log('     screenshot ' + g);
      }
    }
    check(errors.length === 0, `[${tag}] no console / page errors${errors.length ? ': ' + errors.slice(0, 6).join(' | ') : ''}`);
    console.log(`     expected-missing files (404, allowed): ${missing.length ? [...new Set(missing.map((m) => m.split(' ')[1]))].join(', ') : 'none'}`);
    await page.close();
  }
} finally {
  await browser.close();
  if (srv) srv.close();
}
console.log(failures.length ? `\n${failures.length} check(s) FAILED` : '\nall checks passed');
process.exit(failures.length ? 1 : 0);
