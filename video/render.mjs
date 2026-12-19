// Render the SIMULATED walkthrough videos frame by frame and pipe them into ffmpeg.
//
//   node video/render.mjs --cut 60                 -> video/out/cut_60s.mp4 (+ .srt)
//   node video/render.mjs --cut hero               -> video/out/hero_2m30.mp4 (+ .srt)
//   node video/render.mjs --cut hero --frame 900 --png some/dir/f900.png   (one still, for checks)
//   node video/render.mjs --cut 60 --frames 0-299 --out some/dir/part.mp4  (a range)
//   node video/render.mjs --page "scene-test.html?s=unsteady&t=11&view=xray" --frame 0 --png f.png
//
// Browser: env CHROME_PATH, else common Chrome / Edge install paths.
// WebGL: hardware by default; add --gl swiftshader to force the software renderer.
// No frames are written to disk: screenshots go straight into ffmpeg's stdin.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { writeSrtFiles } from './make_srt.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUTS = { hero: 'hero_2m30', '60': 'cut_60s' };

function args() {
  const a = process.argv.slice(2);
  const o = { cut: '60', gl: 'default', jpeg: 92, crf: 20, preset: 'medium' };
  for (let i = 0; i < a.length; i++) {
    const k = a[i].replace(/^--/, '');
    const v = a[i + 1];
    if (['cut', 'frame', 'png', 'frames', 'out', 'gl', 'jpeg', 'crf', 'preset', 'page'].includes(k)) { o[k] = v; i++; }
  }
  return o;
}

function findBrowser() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const c = [
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    local && path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
  ].filter(Boolean);
  for (const p of c) if (fs.existsSync(p)) return p;
  throw new Error('No Chrome/Edge found: set CHROME_PATH');
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
  '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.png': 'image/png', '.svg': 'image/svg+xml', '.md': 'text/plain' };

// tiny static server: only the project's viewer/ and video/ folders, plus an allow-list of single files
// from docs/ and config/ (the formula manifest, the design timing, the two proposals' results and their
// config, which the captions, the overlays and the math panels read)
const DOCS_ALLOWED = ['/docs/video_math.json', '/docs/design/r3_timing.json', '/docs/design/alternatives.json',
  '/docs/design/projectile_opt.json', '/config/design_alternatives.json'];
function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const top = u.split('/')[1];
      const file = path.resolve(ROOT, '.' + u);
      const docOk = DOCS_ALLOWED.includes(u);
      if (!(docOk || ['viewer', 'video'].includes(top)) || !file.startsWith(path.join(ROOT, top)) || file.includes(path.join('video', 'out'))) {
        res.writeHead(404); res.end(); return;
      }
      fs.readFile(file, (err, buf) => {
        if (err) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(buf);
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

function glFlags(mode) {
  const base = ['--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--force-color-profile=srgb',
    '--ignore-gpu-blocklist', '--enable-webgl'];
  if (mode === 'swiftshader') return [...base, '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  return [...base, '--enable-gpu', '--use-angle=default'];
}

async function main() {
  const o = args();
  const cut = o.cut === 'hero' ? 'hero' : '60';
  const srv = await serve();
  const port = srv.address().port;
  const exe = findBrowser();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'arsim-chrome-'));
  const browser = await puppeteer.launch({
    executablePath: exe, headless: true, args: glFlags(o.gl),
    defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 }, userDataDir: profile, protocolTimeout: 120000,
  });
  const finish = async () => {
    await browser.close();
    srv.close();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  const page = await browser.newPage();
  const logs = [];
  page.on('console', (m) => logs.push(`[page ${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`[page error] ${e.message}`));
  const pg = o.page || `video.html?cut=${cut}`;
  await page.goto(`http://127.0.0.1:${port}/video/${pg}`, { waitUntil: 'load' });
  try {
    await page.waitForFunction('window.videoInfo && window.videoReady === true', { timeout: 60000 });
  } catch (e) {
    console.error(logs.join('\n'));
    throw e;
  }
  const info = await page.evaluate(() => ({ ...window.videoInfo, gl: window.glRenderer || '' }));
  console.log(`browser: ${path.basename(exe)}  webgl: ${info.gl}  cut: ${cut}  frames: ${info.frames} @ ${info.fps} fps`);

  const once = async (i, type) => {
    await page.evaluate((k) => window.renderFrame(k), i);
    return page.screenshot(type === 'png' ? { type: 'png' } : { type: 'jpeg', quality: Number(o.jpeg), optimizeForSpeed: true });
  };
  const shot = async (i, type) => {
    try { return await once(i, type); } catch (e) {
      console.log(`frame ${i}: ${e.message.split('\n')[0]} -> retrying once`);
      return once(i, type);
    }
  };

  if (o.frame !== undefined) {
    const buf = await shot(Number(o.frame), 'png');
    fs.writeFileSync(o.png || path.join(HERE, 'out', `frame_${o.frame}.png`), buf);
    if (logs.length) console.log(logs.join('\n'));
    await finish();
    return;
  }

  let a = 0, b = info.frames - 1;
  if (o.frames) [a, b] = o.frames.split('-').map(Number);
  fs.mkdirSync(path.join(HERE, 'out'), { recursive: true });
  if (!o.frames) writeSrtFiles(path.join(HERE, 'out'));
  const out = o.out || path.join(HERE, 'out', `${OUTS[cut]}.mp4`);
  const ff = spawn('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'image2pipe', '-framerate', String(info.fps), '-c:v', 'mjpeg', '-i', '-',
    '-vf', 'scale=in_range=full:out_range=limited,format=yuv420p',
    '-c:v', 'libx264', '-preset', o.preset, '-crf', String(o.crf), '-pix_fmt', 'yuv420p',
    '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-r', String(info.fps), '-s', '1920x1080', '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((res, rej) => ff.on('close', (c) => (c === 0 ? res() : rej(new Error('ffmpeg exit ' + c)))));
  const t0 = Date.now();
  for (let i = a; i <= b; i++) {
    const buf = await shot(i, 'jpeg');
    if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
    if ((i - a) % 150 === 0) {
      const el = (Date.now() - t0) / 1000;
      console.log(`frame ${i}/${b}  ${el.toFixed(0)} s elapsed  ${((i - a + 1) / Math.max(el, 1e-3)).toFixed(2)} fps`);
    }
  }
  ff.stdin.end();
  await done;
  const el = (Date.now() - t0) / 1000;
  console.log(`wrote ${out}  (${b - a + 1} frames in ${el.toFixed(0)} s)`);
  const errs = logs.filter((l) => /error/i.test(l) && !/favicon|status of 404/.test(l));
  if (errs.length) console.log(errs.slice(0, 20).join('\n'));
  await finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
