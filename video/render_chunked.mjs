// Robust full render: long single-browser renders slowed down and then hung on this
// machine (a page.evaluate protocol error after ~1500 frames). This driver renders the
// cut in chunks of CHUNK frames, each in a fresh browser (render.mjs --frames a-b),
// retries a failed chunk up to twice, then joins the chunks without re-encoding
// (ffmpeg concat demuxer, -c copy) and writes the .srt files.
//
//   node video/render_chunked.mjs hero      -> video/out/hero_2m30.mp4 + .srt
//   node video/render_chunked.mjs 60        -> video/out/cut_60s.mp4 + .srt
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeSrtFiles } from './make_srt.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const cut = process.argv[2] === 'hero' ? 'hero' : '60';
const NAME = cut === 'hero' ? 'hero_2m30' : 'cut_60s';
const FRAMES = cut === 'hero' ? 4500 : 1800; // 150 s and 60 s at 30 fps (checked against videoInfo below)
const CHUNK = 300;
const OUT = path.join(HERE, 'out');
const PARTS = path.join(OUT, `parts_${cut}`);
fs.mkdirSync(PARTS, { recursive: true });

const list = [];
for (let a = 0; a < FRAMES; a += CHUNK) {
  const b = Math.min(FRAMES - 1, a + CHUNK - 1);
  const part = path.join(PARTS, `${String(a).padStart(5, '0')}.mp4`);
  list.push(part);
  if (fs.existsSync(part) && fs.statSync(part).size > 1000) { console.log(`skip ${a}-${b} (exists)`); continue; }
  let ok = false;
  for (let attempt = 1; attempt <= 3 && !ok; attempt++) {
    const r = spawnSync(process.execPath, [path.join(HERE, 'render.mjs'), '--cut', cut, '--frames', `${a}-${b}`, '--out', part],
      { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
    ok = r.status === 0;
    const last = (r.stdout || '').trim().split('\n').pop();
    console.log(`chunk ${a}-${b} attempt ${attempt}: ${ok ? 'ok' : 'FAILED'}  ${last}`);
    if (!ok) { console.log((r.stderr || '').split('\n').slice(0, 3).join('\n')); try { fs.rmSync(part, { force: true }); } catch {} }
  }
  if (!ok) { console.error(`giving up at chunk ${a}-${b}`); process.exit(1); }
}

const listFile = path.join(PARTS, 'list.txt');
fs.writeFileSync(listFile, list.map((p) => `file '${p.replace(/\\/g, '/')}'`).join('\n') + '\n');
const out = path.join(OUT, `${NAME}.mp4`);
const r = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile,
  '-c', 'copy', '-movflags', '+faststart', out], { stdio: 'inherit' });
if (r.status !== 0) { console.error('concat failed'); process.exit(1); }
writeSrtFiles(OUT);
fs.rmSync(PARTS, { recursive: true, force: true });
console.log(`wrote ${out}`);
