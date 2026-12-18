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
const ALLOWED_404 = /\/data\/real\/|\/js\/scene3d\.js|\/vendor\/|\/video\//;

const failures = [];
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
    for (const id of ids) {
      await page.click(`#pbar-list li[data-stage="${id}"] button`);
      // wait until smooth scrolling has settled (a fixed delay was too short for long jumps)
      await new Promise((r) => setTimeout(r, 300));
      await page.waitForFunction(() => new Promise((res) => { const y = scrollY; setTimeout(() => res(scrollY === y), 250); }), { timeout: 10000, polling: 300 }).catch(() => {});
      const r = await page.evaluate((id) => {
        const s = document.getElementById('stage-' + id).getBoundingClientRect();
        const bar = document.getElementById('pbar').getBoundingClientRect();
        const cur = document.querySelector('#pbar-list li.current');
        const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 4;
        return { top: s.top, bar: bar.bottom, cur: cur && cur.dataset.stage, atEnd, visible: s.top < innerHeight && s.bottom > bar.bottom };
      }, id);
      const ok = r.cur === id && r.visible && (Math.abs(r.top - r.bar) < 40 || r.atEnd);
      if (!ok) { jumpsOk = false; jumpFail.push(`${id}:${JSON.stringify(r)}`); }
    }
    check(jumpsOk, `[${tag}] pipeline bar jumps to every stage and highlights it${jumpFail.length ? ': ' + jumpFail.join(' ') : ''}`);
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
