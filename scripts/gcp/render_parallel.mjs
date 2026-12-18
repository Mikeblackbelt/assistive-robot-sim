// Parallel renderer for the Steady Step SIMULATED walkthrough videos, meant for a many-core
// VM without a GPU (see scripts/gcp/README.md). It changes nothing in video/: every frame range
// is rendered by spawning `video/render.mjs --cut C --frames a-b --out part.mp4` (a fresh browser
// per chunk, as video/render_chunked.mjs does, because one long-lived browser slowed down and hung
// after ~1500 frames), in a pool of --workers processes. The parts of a cut are joined without
// re-encoding (ffmpeg concat demuxer, -c copy) and every part and every joined file is checked
// with ffprobe (packet count = frame count, 1920x1080, frame rate, h264).
//
//   node render_parallel.mjs --video-dir <repo>/video --out <dir> --cuts 60,hero
//        [--workers 8] [--chunk 150] [--crf 18] [--preset medium] [--gl swiftshader]
//        [--chunk-timeout 3600] [--keep-parts]
//   node render_parallel.mjs --video-dir <repo>/video --out <dir> --stills 60:900,hero:2400 [--workers 4]
//   node render_parallel.mjs --video-dir <repo>/video --out <dir> --manifest [--chrome <browser>]
//
// Lists may be separated by ',', '+' or spaces. Frame counts come from video/storyboard.json
// (frames = round(duration * fps), the same formula video.js uses for window.videoInfo).
// Re-running resumes: finished cuts and verified parts are skipped.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// output names used by video/render.mjs and video/make_srt.mjs; other cuts get cut_<name>
const NAMES = { hero: 'hero_2m30', '60': 'cut_60s' };
const W = 1920, H = 1080; // video/render.mjs renders and encodes at this size only
const MAX_CHUNK = 300;
const ATTEMPTS = 3;

const now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const log = (...m) => console.log(now(), ...m);
const splitList = (s) => String(s || '').split(/[\s,+]+/).filter(Boolean);
const tail = (s, n) => String(s || '').trim().split('\n').slice(-n).join(' | ');

function parseArgs(argv) {
  const o = {
    'video-dir': path.resolve(HERE, '..', '..', 'video'), out: null, cuts: '', stills: '', workers: 'auto',
    chunk: 150, crf: 18, preset: 'medium', gl: 'swiftshader', 'chunk-timeout': 3600, chrome: process.env.CHROME_PATH || '',
    'keep-parts': false, manifest: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, '');
    if (k === 'keep-parts' || k === 'manifest') { o[k] = true; continue; }
    if (!(k in o)) throw new Error(`unknown option ${argv[i]}`);
    if (i + 1 >= argv.length) throw new Error(`option ${argv[i]} needs a value`);
    o[k] = argv[++i];
  }
  if (!o.out) throw new Error('--out <dir> is required');
  o.out = path.resolve(o.out);
  o['video-dir'] = path.resolve(o['video-dir']);
  const cpus = os.cpus().length, memGB = os.totalmem() / 2 ** 30;
  // SwiftShader and x264 are both multithreaded: about 4 vCPUs and ~3 GB per worker
  o.workers = o.workers === 'auto' || o.workers === ''
    ? Math.max(1, Math.min(Math.floor(cpus / 4), Math.floor(memGB / 3)))
    : Number(o.workers);
  o.chunk = Number(o.chunk);
  o['chunk-timeout'] = Number(o['chunk-timeout']);
  if (!Number.isInteger(o.workers) || o.workers < 1 || o.workers > 256) throw new Error('--workers must be 1..256 or auto');
  if (!Number.isInteger(o.chunk) || o.chunk < 1 || o.chunk > MAX_CHUNK) throw new Error(`--chunk must be 1..${MAX_CHUNK}`);
  if (!/^\d{1,2}$/.test(String(o.crf))) throw new Error('--crf must be an integer 0..51');
  if (!/^(ultrafast|superfast|veryfast|faster|fast|medium|slow|slower|veryslow)$/.test(o.preset)) throw new Error('--preset is not an x264 preset');
  if (!/^(swiftshader|default)$/.test(o.gl)) throw new Error('--gl must be swiftshader or default');
  if (!(o['chunk-timeout'] > 0)) throw new Error('--chunk-timeout must be > 0 (seconds)');
  return o;
}

// ---------- ffprobe ----------
function ffprobe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v:0',
    '-show_entries', 'stream=codec_name,pix_fmt,width,height,r_frame_rate,avg_frame_rate,nb_frames,nb_read_packets,duration:format=duration,size',
    '-of', 'json', file], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  try {
    const j = JSON.parse(r.stdout);
    const s = (j.streams || [])[0];
    if (!s) return null;
    return {
      codec: s.codec_name, pix_fmt: s.pix_fmt, width: s.width, height: s.height,
      r_frame_rate: s.r_frame_rate, avg_frame_rate: s.avg_frame_rate,
      duration: Number(s.duration ?? j.format?.duration ?? NaN),
      nb_frames: s.nb_frames === undefined ? null : Number(s.nb_frames),
      nb_read_packets: s.nb_read_packets === undefined ? null : Number(s.nb_read_packets),
    };
  } catch { return null; }
}

function checkVideo(file, frames, fps) {
  if (!fs.existsSync(file)) return { ok: false, why: 'missing' };
  const p = ffprobe(file);
  if (!p) return { ok: false, why: 'ffprobe could not read it' };
  const why = [];
  if (p.codec !== 'h264') why.push(`codec ${p.codec}`);
  if (p.width !== W || p.height !== H) why.push(`${p.width}x${p.height}`);
  if (p.r_frame_rate !== `${fps}/1`) why.push(`r_frame_rate ${p.r_frame_rate}`);
  if (p.nb_read_packets !== frames) why.push(`${p.nb_read_packets} frames, expected ${frames}`);
  return { ok: why.length === 0, why: why.join(', '), probe: p };
}

// ---------- child processes ----------
const running = new Set();
let aborted = false;

const GRACE_MS = 10000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function signalTree(ch, sig) {
  try {
    if (process.platform !== 'win32') process.kill(-ch.pid, sig); // render.mjs and its ffmpeg
    else ch.kill(sig);
  } catch { try { ch.kill(sig); } catch { /* gone */ } }
}
// puppeteer launches Chrome detached, in its own process group, and kills that group from its
// SIGTERM handler: so SIGTERM first (no orphaned browsers), SIGKILL after a grace period
function stopTree(ch) {
  signalTree(ch, 'SIGTERM');
  setTimeout(() => { if (running.has(ch)) signalTree(ch, 'SIGKILL'); }, GRACE_MS).unref();
}
function killAll() { for (const ch of running) stopTree(ch); }
async function stopAllAndWait() {
  killAll();
  for (let t = 0; t < GRACE_MS && running.size; t += 250) await sleep(250);
  for (const ch of running) signalTree(ch, 'SIGKILL');
}

for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(sig, async () => {
    if (aborted) return;
    aborted = true; log(`${sig}: stopping workers`);
    await stopAllAndWait();
    process.exit(143);
  });
}

function runNode(args, cwd, logFile, timeoutS) {
  return new Promise((resolve) => {
    const lf = fs.createWriteStream(logFile, { flags: 'a' });
    lf.write(`\n=== ${now()} node ${args.join(' ')}\n`);
    let out = '', done = false, timedOut = false;
    const keep = (d) => { lf.write(d); out = (out + d).slice(-65536); };
    const ch = spawn(process.execPath, args, { cwd, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(ch);
    const timer = setTimeout(() => { timedOut = true; stopTree(ch); }, timeoutS * 1000);
    const end = (code, sig) => {
      if (done) return;
      done = true; clearTimeout(timer); running.delete(ch);
      lf.end(`=== ${now()} exit ${code ?? sig}${timedOut ? ' (timed out)' : ''}\n`);
      resolve({ code, sig, out, timedOut });
    };
    ch.stdout.on('data', keep);
    ch.stderr.on('data', keep);
    ch.on('error', (e) => { keep(String(e)); end(-1, null); });
    ch.on('close', end);
  });
}

async function pool(jobs, n, run) {
  let next = 0, failed = null;
  const lanes = Array.from({ length: Math.min(n, jobs.length) }, async () => {
    while (!failed && !aborted && next < jobs.length) {
      const job = jobs[next++];
      try { await run(job); } catch (e) { if (!failed) { failed = e; aborted = true; killAll(); } }
    }
  });
  await Promise.all(lanes);
  if (failed) throw failed;
}

// ---------- storyboard ----------
function loadBoard(videoDir) {
  const board = JSON.parse(fs.readFileSync(path.join(videoDir, 'storyboard.json'), 'utf8'));
  const fps = Number(board.fps);
  if (!(fps > 0)) throw new Error('storyboard.json has no fps');
  const frames = (cut) => {
    const d = board.cuts?.[cut]?.duration;
    if (typeof d !== 'number') {
      throw new Error(`cut '${cut}' is not in storyboard.json (known: ${Object.keys(board.cuts || {}).join(', ')})`);
    }
    return Math.round(d * fps);
  };
  return { fps, frames };
}

// render.mjs prints: "browser: X  webgl: Y  cut: C  frames: N @ F fps"
function headerOf(out) {
  const m = /webgl: (.*?)\s+cut: (\S+)\s+frames: (\d+)/.exec(out);
  return m ? { webgl: m[1], cut: m[2], frames: Number(m[3]) } : null;
}
function assertCut(h, cut, frames) {
  // video.js and render.mjs silently map an unknown ?cut= to '60': catch that, never retry it
  if (h && (h.cut !== cut || h.frames !== frames)) {
    const e = new Error(`render.mjs rendered cut '${h.cut}' (${h.frames} frames) when asked for '${cut}' (${frames} frames): `
      + 'video/video.js and video/render.mjs must both learn a new cut before it can be rendered');
    e.fatal = true;
    throw e;
  }
}

// ---------- stills ----------
async function renderStills(o) {
  const { frames } = loadBoard(o['video-dir']);
  const dir = path.join(o.out, 'stills');
  const logs = path.join(o.out, 'logs');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(logs, { recursive: true });
  const jobs = splitList(o.stills).map((s) => {
    const m = /^([A-Za-z0-9_-]+):(\d+)$/.exec(s);
    if (!m) throw new Error(`bad still '${s}': use cut:frame, e.g. 60:900`);
    const cut = m[1], frame = Number(m[2]), n = frames(cut);
    if (frame >= n) throw new Error(`still ${s}: cut '${cut}' has frames 0..${n - 1}`);
    return { cut, frame, n, file: path.join(dir, `${cut}_f${String(frame).padStart(5, '0')}.png`) };
  });
  const renderMjs = path.join(o['video-dir'], 'render.mjs');
  log(`stills: ${jobs.length} with ${o.workers} workers, gl ${o.gl}`);
  await pool(jobs, o.workers, async (j) => {
    const p0 = j.file && fs.existsSync(j.file) ? ffprobe(j.file) : null;
    if (p0 && p0.width === W && p0.height === H) { log(`still ${j.cut}:${j.frame} exists, skipped`); return; }
    const tmp = j.file.replace(/\.png$/, '.tmp.png');
    const logFile = path.join(logs, `still_${j.cut}_${j.frame}.log`);
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      fs.rmSync(tmp, { force: true });
      const t0 = Date.now();
      const r = await runNode([renderMjs, '--cut', j.cut, '--frame', String(j.frame), '--png', tmp, '--gl', o.gl],
        o['video-dir'], logFile, Math.min(o['chunk-timeout'], 900));
      if (aborted) throw new Error('aborted');
      const h = headerOf(r.out);
      assertCut(h, j.cut, j.n);
      const p = r.code === 0 && fs.existsSync(tmp) ? ffprobe(tmp) : null;
      if (p && p.width === W && p.height === H) {
        fs.renameSync(tmp, j.file);
        log(`still ${j.cut}:${j.frame} ok in ${((Date.now() - t0) / 1000).toFixed(0)} s  webgl: ${h ? h.webgl : '?'}  -> ${path.relative(o.out, j.file)}`);
        return;
      }
      log(`still ${j.cut}:${j.frame} attempt ${attempt} FAILED (${r.timedOut ? 'timed out' : 'exit ' + (r.code ?? r.sig)}): ${tail(r.out, 3)}`);
    }
    throw new Error(`still ${j.cut}:${j.frame} failed ${ATTEMPTS} times; see ${logFile}`);
  });
}

// ---------- cuts ----------
async function renderCuts(o) {
  const { fps, frames } = loadBoard(o['video-dir']);
  const renderMjs = path.join(o['video-dir'], 'render.mjs');
  const logs = path.join(o.out, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const infoFile = path.join(o.out, 'render_info.json');
  const info = fs.existsSync(infoFile) ? JSON.parse(fs.readFileSync(infoFile, 'utf8')) : { cuts: {} };
  Object.assign(info, { workers: o.workers, chunk: o.chunk, crf: Number(o.crf), preset: o.preset, gl: o.gl, fps, size: `${W}x${H}` });
  const saveInfo = () => fs.writeFileSync(infoFile, JSON.stringify(info, null, 2) + '\n');

  const cuts = [...new Set(splitList(o.cuts))];
  for (const c of cuts) if (!/^[A-Za-z0-9_-]+$/.test(c)) throw new Error(`bad cut name '${c}'`);
  const plan = [];
  const jobs = [];
  for (const cut of cuts) {
    const n = frames(cut);
    const final = path.join(o.out, `${NAMES[cut] || `cut_${cut}`}.mp4`);
    if (checkVideo(final, n, fps).ok) { log(`cut ${cut}: ${path.basename(final)} already verified (${n} frames), skipped`); continue; }
    const parts = path.join(o.out, 'parts', cut);
    fs.mkdirSync(parts, { recursive: true });
    const list = [];
    for (let a = 0; a < n; a += o.chunk) {
      const b = Math.min(n - 1, a + o.chunk - 1);
      const part = path.join(parts, `${String(a).padStart(6, '0')}-${String(b).padStart(6, '0')}.mp4`);
      list.push(part);
      jobs.push({ cut, n, a, b, part, logFile: path.join(logs, `${cut}_${String(a).padStart(6, '0')}-${String(b).padStart(6, '0')}.log`) });
    }
    plan.push({ cut, n, final, parts, list });
    info.cuts[cut] = { ...(info.cuts[cut] || {}), frames: n, chunks: list.length, file: path.basename(final) };
  }
  saveInfo();
  if (!jobs.length) { log('cuts: nothing to render'); return; }

  const total = jobs.reduce((s, j) => s + j.b - j.a + 1, 0);
  log(`cuts: ${plan.map((p) => `${p.cut} (${p.n} frames)`).join(', ')}  -> ${jobs.length} chunks of <= ${o.chunk} frames, `
    + `${o.workers} workers, gl ${o.gl}, crf ${o.crf}, preset ${o.preset}`);
  const t0 = Date.now();
  let doneFrames = 0, doneChunks = 0;
  const tick = (j, s, how) => {
    doneFrames += j.b - j.a + 1; doneChunks++;
    const el = (Date.now() - t0) / 1000;
    const rate = doneFrames / Math.max(el, 1e-3);
    const eta = (total - doneFrames) / Math.max(rate, 1e-6);
    log(`chunk ${j.cut} ${j.a}-${j.b} ${how}${s ? ` in ${s.toFixed(0)} s (${((j.b - j.a + 1) / s).toFixed(2)} fps/worker)` : ''}  `
      + `[${doneChunks}/${jobs.length} chunks, ${doneFrames}/${total} frames, ${rate.toFixed(2)} fps overall, ETA ${(eta / 60).toFixed(1)} min]`);
  };

  await pool(jobs, o.workers, async (j) => {
    const len = j.b - j.a + 1;
    if (checkVideo(j.part, len, fps).ok) { tick(j, 0, 'exists, skipped'); return; }
    const tmp = j.part.replace(/\.mp4$/, '.tmp.mp4');
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      fs.rmSync(tmp, { force: true });
      const t1 = Date.now();
      const r = await runNode([renderMjs, '--cut', j.cut, '--frames', `${j.a}-${j.b}`, '--out', tmp,
        '--gl', o.gl, '--crf', String(o.crf), '--preset', o.preset], o['video-dir'], j.logFile, o['chunk-timeout']);
      if (aborted) throw new Error('aborted');
      const h = headerOf(r.out);
      assertCut(h, j.cut, j.n);
      if (h && !info.webgl) { info.webgl = h.webgl; saveInfo(); log(`webgl renderer: ${h.webgl}`); }
      const chk = r.code === 0 ? checkVideo(tmp, len, fps)
        : { ok: false, why: r.timedOut ? `timed out after ${o['chunk-timeout']} s` : `exit ${r.code ?? r.sig}` };
      if (chk.ok) { fs.renameSync(tmp, j.part); tick(j, (Date.now() - t1) / 1000, `ok (attempt ${attempt})`); return; }
      log(`chunk ${j.cut} ${j.a}-${j.b} attempt ${attempt} FAILED (${chk.why}): ${tail(r.out, 3)}`);
    }
    fs.rmSync(tmp, { force: true });
    throw new Error(`chunk ${j.cut} ${j.a}-${j.b} failed ${ATTEMPTS} times; see ${path.relative(o.out, j.logFile)}`);
  });

  for (const p of plan) {
    const listFile = path.join(p.parts, 'list.txt');
    fs.writeFileSync(listFile, p.list.map((f) => `file '${f.replace(/\\/g, '/')}'`).join('\n') + '\n');
    const tmp = p.final.replace(/\.mp4$/, '.tmp.mp4');
    const r = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile,
      '-c', 'copy', '-movflags', '+faststart', tmp], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`concat of cut ${p.cut} failed: ${tail(r.stderr, 5)}`);
    const chk = checkVideo(tmp, p.n, fps);
    if (!chk.ok) throw new Error(`joined ${path.basename(p.final)} failed its check: ${chk.why}`);
    fs.renameSync(tmp, p.final);
    info.cuts[p.cut] = { ...info.cuts[p.cut], verified: chk.probe, finished: now() };
    saveInfo();
    log(`wrote ${path.relative(o.out, p.final)}: ${chk.probe.nb_read_packets} frames, ${chk.probe.width}x${chk.probe.height}, `
      + `${chk.probe.r_frame_rate} fps, ${chk.probe.duration.toFixed(2)} s, ${(fs.statSync(p.final).size / 2 ** 20).toFixed(1)} MiB`);
    if (!o['keep-parts']) fs.rmSync(p.parts, { recursive: true, force: true });
  }
  try { fs.rmdirSync(path.join(o.out, 'parts')); } catch { /* not empty or absent */ }
  log(`cuts done in ${((Date.now() - t0) / 60000).toFixed(1)} min`);
}

async function writeSrt(o) {
  const { writeSrtFiles } = await import(pathToFileURL(path.join(o['video-dir'], 'make_srt.mjs')).href);
  for (const f of writeSrtFiles(o.out)) log(`wrote ${path.relative(o.out, f)}`);
}

// ---------- manifest ----------
function firstLine(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return r.status === 0 ? String(r.stdout).trim().split('\n')[0] : null;
}

function writeManifest(o) {
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (!(d === o.out && e.name === 'parts')) walk(f); continue; }
      if (/^manifest\.(json|txt)$/.test(e.name) && d === o.out) continue;
      files.push(f);
    }
  };
  walk(o.out);
  files.sort();
  const entries = files.map((f) => {
    const e = { path: path.relative(o.out, f).replace(/\\/g, '/'), bytes: fs.statSync(f).size };
    if (/\.(mp4|png)$/i.test(f)) e.probe = ffprobe(f);
    return e;
  });
  const repo = path.resolve(o['video-dir'], '..');
  const fonts = {};
  for (const fam of ['system-ui', 'sans-serif', 'monospace', 'Bahnschrift', 'Segoe UI', 'Consolas']) fonts[fam] = firstLine('fc-match', [fam]);
  const infoFile = path.join(o.out, 'render_info.json');
  const m = {
    written: now(),
    commit: firstLine('git', ['-C', repo, 'rev-parse', 'HEAD']),
    environment: {
      node: process.version, ffmpeg: firstLine('ffmpeg', ['-hide_banner', '-version']) || firstLine('ffmpeg', ['-version']),
      chrome: o.chrome ? firstLine(o.chrome, ['--version']) : null,
      vcpus: os.cpus().length, mem_gib: +(os.totalmem() / 2 ** 30).toFixed(1), kernel: os.release(),
    },
    fonts_fc_match: fonts,
    render: fs.existsSync(infoFile) ? JSON.parse(fs.readFileSync(infoFile, 'utf8')) : null,
    files: entries,
  };
  fs.writeFileSync(path.join(o.out, 'manifest.json'), JSON.stringify(m, null, 2) + '\n');
  const lines = [`# written ${m.written}  commit ${m.commit}`, `# ${m.environment.chrome}  node ${m.environment.node}  ${m.environment.ffmpeg}`,
    `# fonts (fc-match): ${Object.entries(fonts).map(([k, v]) => `${k} -> ${v}`).join('; ')}`,
    `# webgl: ${m.render?.webgl ?? 'n/a'}`, ''];
  for (const e of entries) {
    const p = e.probe;
    const v = p ? `  ${p.width}x${p.height}  ${p.codec}  r_frame_rate=${p.r_frame_rate}  duration=${Number.isFinite(p.duration) ? p.duration.toFixed(3) : 'n/a'}`
      + `  nb_frames=${p.nb_frames ?? 'n/a'}  packets=${p.nb_read_packets ?? 'n/a'}` : '';
    lines.push(`${String(e.bytes).padStart(12)}  ${e.path}${v}`);
  }
  fs.writeFileSync(path.join(o.out, 'manifest.txt'), lines.join('\n') + '\n');
  log(`wrote manifest.json and manifest.txt (${entries.length} files)`);
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(path.join(o['video-dir'], 'render.mjs'))) throw new Error(`no render.mjs in ${o['video-dir']}`);
  fs.mkdirSync(o.out, { recursive: true });
  if (o.manifest) { writeManifest(o); return; }
  if (!o.stills && !o.cuts) throw new Error('nothing to do: give --cuts, --stills or --manifest');
  if (o.stills) await renderStills(o);
  if (o.cuts) { await renderCuts(o); await writeSrt(o); }
}

main().catch(async (e) => {
  aborted = true;
  console.error(`${now()} ERROR: ${e.message}`);
  await stopAllAndWait();
  process.exit(1);
});
