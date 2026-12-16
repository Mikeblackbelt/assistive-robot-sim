// Automated QA for the walkthrough page (headless Chrome via puppeteer-core).
//
//   node viewer/qa.mjs                      # check the page as served from viewer/
//   node viewer/qa.mjs --shots <dir>        # also save full-page screenshots (1920x1080, 1366x768)
//   node viewer/qa.mjs --fixtures <dir>     # answer data/real/* requests from <dir> (test files)
//   --sizes 1920x1080,1366x768  --stages raw,eeg  (per-stage screenshots with --shots)
//
// Chrome: env CHROME_PATH, else the default Windows / macOS / Linux install paths.
// Asserts: every stage section renders; the pipeline bar jumps to each stage; every canvas
// plot carries a visible SIMULATED / RECORDED / SOURCED / TBD badge inside its frame; no
// "NaN" / "undefined" text in the stages; the code modal lists each stage's entries; no
// console errors except 404s for files that do not exist yet (real/*, scene3d, vendor, video).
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

const srv = await serve(ROOT);
const base = `http://127.0.0.1:${srv.address().port}/`;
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
    if (args.fixtures) {
      const fx = path.resolve(String(args.fixtures));
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        const m = /\/data\/real\/([^?]+)/.exec(req.url());
        if (!m) return req.continue();
        const f = path.join(fx, m[1]);
        if (fs.existsSync(f)) req.respond({ status: 200, contentType: f.endsWith('.json') ? 'application/json' : 'text/plain', body: fs.readFileSync(f) });
        else req.respond({ status: 404, body: 'not found' });
      });
    }
    await page.goto(base, { waitUntil: 'networkidle0', timeout: 90000 });
    await page.waitForFunction(() => document.body.dataset.ready === '1', { timeout: 60000 });
    const tag = `${w}x${h}`;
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
    const orphanCanvas = await page.$$eval('main canvas', (cs) => cs.filter((c) => !c.closest('[data-plot], figure.plot')).length);
    check(orphanCanvas === 0, `[${tag}] every canvas sits inside a labelled plot frame (${orphanCanvas} orphan)`);
    const counts = await page.$$eval('main [data-plot] .plot-badge .badge, main figure.plot .plot-badge .badge', (bs) => bs.reduce((a, b) => { a[b.textContent] = (a[b.textContent] || 0) + 1; return a; }, {}));
    console.log(`     badge counts: ${JSON.stringify(counts)}`);
    // no NaN / undefined text
    const txt = await page.$eval('#stages', (n) => n.innerText);
    const badTxt = (txt.match(/.{0,40}\b(NaN|undefined|Infinity|null)\b.{0,40}/g) || []);
    check(badTxt.length === 0, `[${tag}] no NaN / undefined / Infinity / null text in the stages${badTxt.length ? ': ' + badTxt.slice(0, 3).join(' | ') : ''}`);
    // pipeline bar jumps
    let jumpsOk = true;
    const jumpFail = [];
    for (const id of ids) {
      await page.click(`#pbar-list li[data-stage="${id}"] button`);
      await new Promise((r) => setTimeout(r, 900));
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
      const f = path.join(dir, `full_${tag}${args.fixtures ? '_fixtures' : ''}.png`);
      await page.screenshot({ path: f, fullPage: true });
      console.log('     screenshot ' + f);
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
  srv.close();
}
console.log(failures.length ? `\n${failures.length} check(s) FAILED` : '\nall checks passed');
process.exit(failures.length ? 1 : 0);
