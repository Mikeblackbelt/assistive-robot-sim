// Write video/out/hero_2m30.srt and video/out/cut_60s.srt from video/captions.json.
//   node video/make_srt.mjs
// The context is built from the same files as video.js (loadData below lists them), through the
// same captions-lib buildCtx / resolve, so the .srt text equals the burned-in captions.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCtx, toSrt } from './captions-lib.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

// Same list as DATA_FILES in video.js (paths from the repository root).
export const DATA_FILES = {
  ordinary: 'viewer/data/sim_ordinary.json',
  unsteady: 'viewer/data/sim_unsteady.json',
  fall: 'viewer/data/sim_fall.json',
  sources: 'viewer/data/sources.json',
  features: 'viewer/data/sim_features.json',
  v4: 'viewer/data/real/v4/results_v4.json',
  v4up: 'viewer/data/real/v4/results_v4_upfall.json',
  v5: 'viewer/data/real/v5/results_v5.json',
  upfall: 'viewer/data/real/upfall/results_upfall.json',
  r3: 'docs/design/r3_timing.json',
  alt: 'docs/design/alternatives.json',
  altcfg: 'config/design_alternatives.json',
  popt: 'docs/design/projectile_opt.json',
};

export function loadCtx() {
  const roots = {};
  for (const [k, rel] of Object.entries(DATA_FILES)) roots[k] = read(rel);
  return buildCtx(roots);
}

export function writeSrtFiles(outDir = path.join(HERE, 'out')) {
  const ctx = loadCtx();
  const caps = read('video/captions.json');
  fs.mkdirSync(outDir, { recursive: true });
  const files = { hero: 'hero_2m30.srt', '60': 'cut_60s.srt' };
  for (const [cut, name] of Object.entries(files)) {
    const srt = toSrt(caps[cut], ctx);
    const bad = /TBD|NaN|undefined|null|\[object/.exec(srt);
    if (bad) throw new Error(`${name}: caption text contains "${bad[0]}"`);
    fs.writeFileSync(path.join(outDir, name), srt, 'utf8');
  }
  return Object.values(files).map((f) => path.join(outDir, f));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const f of writeSrtFiles()) console.log('wrote', path.relative(process.cwd(), f));
}
