// Write video/out/hero_2m30.srt and video/out/cut_60s.srt from video/captions.json.
//   node video/make_srt.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCtx, toSrt } from './captions-lib.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(HERE, '..', 'viewer', 'data');
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

export function writeSrtFiles(outDir = path.join(HERE, 'out')) {
  const ctx = buildCtx({
    ordinary: read(path.join(DATA, 'sim_ordinary.json')),
    unsteady: read(path.join(DATA, 'sim_unsteady.json')),
    fall: read(path.join(DATA, 'sim_fall.json')),
    sources: read(path.join(DATA, 'sources.json')),
    results: read(path.join(DATA, 'real', 'results.json')),
  });
  const caps = read(path.join(HERE, 'captions.json'));
  fs.mkdirSync(outDir, { recursive: true });
  const files = { hero: 'hero_2m30.srt', '60': 'cut_60s.srt' };
  for (const [cut, name] of Object.entries(files)) {
    fs.writeFileSync(path.join(outDir, name), toSrt(caps[cut], ctx), 'utf8');
  }
  return Object.values(files).map((f) => path.join(outDir, f));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const f of writeSrtFiles()) console.log('wrote', path.relative(process.cwd(), f));
}
