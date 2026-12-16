// 3D robot scene for the SIMULATED fall-risk walkthrough (web viewer stage 10 and the videos).
//
//   const api = await createRobotScene(canvas, { pixelRatio: devicePixelRatio });
//   api.load(simJson); api.setView('wide'); api.setTime(t); api.render();
//
// Everything drawn is a pure function of the loaded scenario JSON and of t (seconds on the
// scenario clock): there is no internal clock, so frames can be rendered in any order.
//
// Frames: the data use x forward (the person starts seated at x~0 facing +x), y left, z up.
// All scene objects live in `root`, which maps data (x, y, z) -> three.js (x, z, -y).
//
// Rules this module enforces on its own canvas (the HUD can be turned off by a caller that
// draws them itself, e.g. the video):
//   - a persistent "SIMULATED" label;
//   - the assist-mode state from robot.assist_mode at t;
//   - "Camera: hips not visible" while the camera keypoints for the hips are missing;
//   - the robot base never moves and the support arm stays folded; the extended arm appears
//     only in a small inset labelled as future work.
import * as THREE from '../vendor/three.module.min.js';

const C = {
  bg: 0x0b1220, floor: 0x0d1727, grid: 0x173049, gridMajor: 0x24496b,
  cyan: 0x38d6ff, amber: 0xffb547, coral: 0xff8a6e, estop: 0xd91c1c,
  skin: 0xd9b49a, hair: 0xc9c9c4, cardigan: 0xb8a68a, trousers: 0x5a5560, slipper: 0x6b5446,
  robot: 0x2b3545, robotLight: 0x46566c, robotTop: 0x3a475a, rubber: 0x161b24, grip: 0x8f8678,
};
const LEVEL_NAMES = ['None', 'Monitor', 'Alert', 'Act'];
const ROBOT_POS = { x: 1.0, y: -1.2 };

// ---------------------------------------------------------------- data preparation
const prepCache = new WeakMap();

function prep(d) {
  if (prepCache.has(d)) return prepCache.get(d);
  const cam = d.cam;
  const n = cam.n, K = 25;
  const raw = new Float32Array(n * K * 3);
  const ok = new Uint8Array(n * K);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < K; k++) {
      const p = cam.kp[i][k];
      const good = p && p[0] !== null && p[1] !== null && p[2] !== null && (!cam.conf || cam.conf[i][k] > 0);
      ok[i * K + k] = good ? 1 : 0;
      for (let c = 0; c < 3; c++) raw[(i * K + k) * 3 + c] = good ? p[c] : NaN;
    }
  }
  // fill gaps (hip occlusion) by linear interpolation between the nearest valid frames
  const fill = raw.slice();
  for (let k = 0; k < K; k++) {
    let last = -1;
    for (let i = 0; i <= n; i++) {
      if (i < n && !ok[i * K + k]) continue;
      if (i - last > 1) {
        for (let j = last + 1; j < i; j++) {
          for (let c = 0; c < 3; c++) {
            const a = last >= 0 ? raw[(last * K + k) * 3 + c] : NaN;
            const b = i < n ? raw[(i * K + k) * 3 + c] : NaN;
            let v;
            if (Number.isNaN(a)) v = b; else if (Number.isNaN(b)) v = a;
            else v = a + (b - a) * (j - last) / (i - last);
            fill[(j * K + k) * 3 + c] = v;
          }
        }
      }
      last = i;
    }
  }
  // fixed centred Gaussian window over neighbouring frames (sigma 2 frames) for the solid body;
  // the x-ray skeleton shows the raw keypoints
  const smooth = new Float32Array(fill.length);
  const R = 6, sig = 2.0, w = [];
  for (let o = -R; o <= R; o++) w.push(Math.exp(-0.5 * (o / sig) ** 2));
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < K; k++) {
      for (let c = 0; c < 3; c++) {
        let s = 0, ws = 0;
        for (let o = -R; o <= R; o++) {
          const j = i + o;
          if (j < 0 || j >= n) continue;
          const v = fill[(j * K + k) * 3 + c];
          if (Number.isNaN(v)) continue;
          s += w[o + R] * v; ws += w[o + R];
        }
        smooth[(i * K + k) * 3 + c] = ws > 0 ? s / ws : 0;
      }
    }
  }
  let maxHipX = -Infinity, minHipX = Infinity;
  for (let i = 0; i < n; i++) {
    const x = smooth[(i * K + 8) * 3];
    maxHipX = Math.max(maxHipX, x); minHipX = Math.min(minHipX, x);
  }
  const walks = Array.isArray(d.truth?.steps) && d.truth.steps.length > 0;
  const out = { d, n, K, raw, ok, fill, smooth, maxHipX, minHipX, walks };
  prepCache.set(d, out);
  return out;
}

function frameAt(P, t) {
  const f = (t - P.d.cam.t0) * P.d.cam.rate_hz;
  const fc = Math.min(Math.max(f, 0), P.n - 1);
  const i0 = Math.floor(fc), i1 = Math.min(i0 + 1, P.n - 1);
  return { i0, i1, a: fc - i0, nearest: Math.round(fc) };
}

function kpInto(P, arr, t, out) {
  const { i0, i1, a } = frameAt(P, t);
  for (let k = 0; k < 25; k++) {
    const b0 = (i0 * 25 + k) * 3, b1 = (i1 * 25 + k) * 3;
    out[k].set(
      arr[b0] + (arr[b1] - arr[b0]) * a,
      arr[b0 + 1] + (arr[b1 + 1] - arr[b0 + 1]) * a,
      arr[b0 + 2] + (arr[b1 + 2] - arr[b0 + 2]) * a,
    );
  }
}

function tickIndex(d, t) {
  const ts = d.risk.t;
  let idx = -1;
  for (let i = 0; i < ts.length; i++) if (ts[i] <= t + 1e-9) idx = i; else break;
  return idx;
}

function sampleAt(stream, key, t) {
  const arr = stream[key];
  const f = (t - stream.t0) * stream.rate_hz;
  const i = Math.min(Math.max(Math.round(f), 0), arr.length - 1);
  return arr[i];
}

function rmsAround(stream, key, t, halfS) {
  const arr = stream[key];
  const c = Math.round((t - stream.t0) * stream.rate_hz);
  const h = Math.max(1, Math.round(halfS * stream.rate_hz));
  let s = 0, m = 0;
  for (let i = Math.max(0, c - h); i <= Math.min(arr.length - 1, c + h); i++) {
    const v = arr[i];
    if (v === null) continue;
    s += v; m++;
  }
  const mean = m ? s / m : 0;
  let q = 0;
  for (let i = Math.max(0, c - h); i <= Math.min(arr.length - 1, c + h); i++) {
    const v = arr[i];
    if (v === null) continue;
    q += (v - mean) ** 2;
  }
  return m ? Math.sqrt(q / m) : 0;
}

export function stateAt(d, t) {
  const P = prep(d);
  const idx = tickIndex(d, t);
  const r = d.risk;
  const level = idx >= 0 ? r.level[idx] : 0;
  const risk = idx >= 0 ? r.risk[idx] : null;
  const ai = Math.max(0, idx);
  const assistMode = d.robot.assist_mode[ai] === 1;
  const baseSpeed = d.robot.base_speed_mps[ai];
  const { nearest } = frameAt(P, t);
  const hipsVisible = !!(P.ok[nearest * 25 + 8] && P.ok[nearest * 25 + 9] && P.ok[nearest * 25 + 12]);
  const prompt = level >= 2 && d.robot.prompt ? d.robot.prompt : null;
  return {
    t, tick: idx >= 0 ? r.t[idx] : null, level, levelName: LEVEL_NAMES[level] || 'None', risk,
    background: idx >= 0 ? r.background[idx] : null, assistMode, baseSpeed, prompt, hipsVisible,
    scenario: d.scenario,
  };
}

// ---------------------------------------------------------------- small helpers
const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const toWorld = (v) => V3(v.x, v.z, -v.y);
const Y_AXIS = V3(0, 1, 0);
const _d = V3(), _x = V3(), _y = V3(), _z = V3(), _m = new THREE.Matrix4();
const easeInOut = (u) => { u = Math.min(Math.max(u, 0), 1); return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2; };
const lerp = (a, b, u) => a + (b - a) * u;
const clamp01 = (x) => Math.min(Math.max(x, 0), 1);

function placeLimb(mesh, a, b) {
  _d.subVectors(b, a);
  const L = _d.length();
  mesh.position.addVectors(a, b).multiplyScalar(0.5);
  if (L < 1e-6) { mesh.scale.set(1, 1e-6, 1); return; }
  mesh.quaternion.setFromUnitVectors(Y_AXIS, _d.divideScalar(L));
  mesh.scale.set(1, L, 1);
}

// mesh with a basis: Y primary axis, X orthogonalised against it, Z = X x Y (right-handed)
function placeBasis(mesh, center, X, Y, sx, sy, sz) {
  _y.copy(Y).normalize();
  _x.copy(X).addScaledVector(_y, -X.dot(_y)).normalize();
  _z.crossVectors(_x, _y).normalize();
  mesh.matrix.makeBasis(_x.multiplyScalar(sx), _y.multiplyScalar(sy), _z.multiplyScalar(sz)).setPosition(center);
  mesh.matrixWorldNeedsUpdate = true;
}

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(255,255,255,1)');
  r.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  r.addColorStop(0.6, 'rgba(255,255,255,0.12)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function blobShadowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(0,0,0,0.55)');
  r.addColorStop(0.6, 'rgba(0,0,0,0.2)');
  r.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function textSprite(text, { size = 0.12, color = '#9fc4e4', font = '500 64px Bahnschrift, "Segoe UI", sans-serif' } = {}) {
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  g.font = font;
  const w = Math.ceil(g.measureText(text).width) + 24;
  c.width = w; c.height = 96;
  g.font = font; g.fillStyle = color; g.textBaseline = 'middle';
  g.fillText(text, 12, 50);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
  s.scale.set(size * w / 96, size, 1);
  return s;
}

function roundedRectShape(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function wrapText(g, text, maxW) {
  const words = text.split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const tryL = cur ? cur + ' ' + w : w;
    if (g.measureText(tryL).width > maxW && cur) { lines.push(cur); cur = w; } else cur = tryL;
  }
  if (cur) lines.push(cur);
  return lines;
}

// ---------------------------------------------------------------- robot
function buildRobot({ armExtended = false } = {}) {
  const g = new THREE.Group();
  const mats = [];
  const M = (o) => { const m = new THREE.MeshStandardMaterial(o); mats.push(m); return m; };
  const body = M({ color: C.robot, roughness: 0.45, metalness: 0.35 });
  const bodyLight = M({ color: C.robotLight, roughness: 0.4, metalness: 0.3 });
  const top = M({ color: C.robotTop, roughness: 0.55, metalness: 0.2 });
  const rubber = M({ color: C.rubber, roughness: 0.9, metalness: 0.0 });
  const grip = M({ color: C.grip, roughness: 0.85, metalness: 0.0 });
  const glass = M({ color: 0x05080e, roughness: 0.15, metalness: 0.6 });
  const lightMat = new THREE.MeshBasicMaterial({ color: C.cyan, toneMapped: false });
  mats.push(lightMat);
  const add = (geo, mat, x, y, z, cast = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = cast; m.receiveShadow = true;
    g.add(m);
    return m;
  };
  // low, wide base (rounded rectangle), low centre of gravity
  const baseGeo = new THREE.ExtrudeGeometry(roundedRectShape(0.66, 0.58, 0.17), { depth: 0.13, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 3, curveSegments: 10 });
  add(baseGeo, body, 0, 0, 0.055);
  const plateGeo = new THREE.ExtrudeGeometry(roundedRectShape(0.58, 0.50, 0.14), { depth: 0.012, bevelEnabled: false, curveSegments: 10 });
  add(plateGeo, top, 0, 0, 0.205);
  const bump = new THREE.ExtrudeGeometry(roundedRectShape(0.71, 0.63, 0.19), { depth: 0.035, bevelEnabled: false, curveSegments: 10 });
  add(bump, rubber, 0, 0, 0.03);
  // status light band around the base
  const ringShape = roundedRectShape(0.715, 0.635, 0.19);
  ringShape.holes.push(roundedRectShape(0.69, 0.61, 0.18));
  const ring = add(new THREE.ExtrudeGeometry(ringShape, { depth: 0.012, bevelEnabled: false, curveSegments: 12 }), lightMat, 0, 0, 0.135, false);
  // drive wheels + casters
  const wheelGeo = new THREE.CylinderGeometry(0.075, 0.075, 0.045, 28);
  for (const s of [-1, 1]) add(wheelGeo, rubber, 0.0, s * 0.31, 0.075);
  const casterGeo = new THREE.SphereGeometry(0.03, 16, 12);
  for (const x of [-0.24, 0.24]) add(casterGeo, rubber, x, 0, 0.03);
  // mast with height-adjustable inner column
  const mastX = -0.12;
  add(new THREE.BoxGeometry(0.13, 0.11, 0.5), body, mastX, 0, 0.46);
  add(new THREE.BoxGeometry(0.095, 0.08, 0.22), bodyLight, mastX, 0, 0.81);
  for (let i = 0; i < 5; i++) add(new THREE.BoxGeometry(0.097, 0.082, 0.004), rubber, mastX, 0, 0.73 + i * 0.03, false);
  add(new THREE.BoxGeometry(0.11, 0.1, 0.03), body, mastX, 0, 0.925);
  // handle bar (soft grips), connected to the mast top
  // (cylinders are along local y = the robot's left-right axis unless rotated)
  add(new THREE.CylinderGeometry(0.019, 0.019, 0.5, 20), bodyLight, 0.04, 0, 0.935);
  for (const s of [-1, 1]) {
    add(new THREE.CylinderGeometry(0.026, 0.026, 0.14, 20), grip, 0.04, s * 0.17, 0.935);
    add(new THREE.SphereGeometry(0.021, 16, 12), bodyLight, 0.04, s * 0.25, 0.935);
    add(new THREE.BoxGeometry(0.17, 0.025, 0.025), body, -0.04, s * 0.06, 0.93);
  }
  // e-stop: large red mushroom at the centre of the handle (the only red in the scene)
  const ES = { x: 0.02, y: 0.0, z: 0.0 };
  add(new THREE.BoxGeometry(0.11, 0.1, 0.03), body, 0.0, 0.0, 0.965);
  add(new THREE.CylinderGeometry(0.05, 0.055, 0.035, 28), rubber, ES.x, ES.y, 0.985).rotation.x = Math.PI / 2;
  const estopMat = new THREE.MeshStandardMaterial({ color: C.estop, emissive: C.estop, emissiveIntensity: 0.9, roughness: 0.35 });
  mats.push(estopMat);
  const cap = add(new THREE.CylinderGeometry(0.046, 0.046, 0.022, 28), estopMat, ES.x, ES.y, 1.013);
  cap.rotation.x = Math.PI / 2;
  const dome = add(new THREE.SphereGeometry(0.046, 28, 10, 0, Math.PI * 2, 0, Math.PI / 2), estopMat, ES.x, ES.y, 1.023);
  dome.rotation.x = Math.PI / 2; dome.scale.set(1, 0.4, 1);
  const estopAnchor = new THREE.Object3D(); estopAnchor.position.set(ES.x, ES.y, 1.04); g.add(estopAnchor);
  // neck + depth camera head
  add(new THREE.CylinderGeometry(0.018, 0.018, 0.3, 14), bodyLight, mastX, 0, 1.08).rotation.x = Math.PI / 2;
  const head = new THREE.Group();
  head.position.set(mastX + 0.02, 0, 1.235);
  head.rotation.y = 0.18; // tilted slightly down toward the person
  g.add(head);
  const hb = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.27, 0.07), body);
  hb.castShadow = true; head.add(hb);
  for (const s of [-1, 1]) {
    const endc = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.075, 20), body);
    endc.rotation.z = Math.PI / 2; endc.position.set(0, s * 0.135, 0); head.add(endc);
  }
  const face = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.25, 0.05), glass);
  face.position.set(0.039, 0, 0); head.add(face);
  const lensGeo = new THREE.CylinderGeometry(0.014, 0.014, 0.006, 20);
  const lensRingMat = new THREE.MeshBasicMaterial({ color: C.cyan, toneMapped: false });
  mats.push(lensRingMat);
  for (const y of [-0.085, 0.085, 0.02]) {
    const l = new THREE.Mesh(lensGeo, glass); l.rotation.z = Math.PI / 2; l.position.set(0.043, y, 0); head.add(l);
    const rr = new THREE.Mesh(new THREE.TorusGeometry(0.016, 0.0022, 8, 28), lensRingMat);
    rr.rotation.y = Math.PI / 2; rr.position.set(0.046, y, 0); head.add(rr);
  }
  const camAnchor = new THREE.Object3D(); camAnchor.position.set(0.05, 0, 0); head.add(camAnchor);
  // small display, tilted back, facing forward
  const dispGroup = new THREE.Group();
  dispGroup.position.set(mastX + 0.075, 0, 1.075);
  dispGroup.rotation.y = -0.45;
  g.add(dispGroup);
  const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.25, 0.16), body);
  bezel.castShadow = true; dispGroup.add(bezel);
  const dispCanvas = document.createElement('canvas');
  dispCanvas.width = 640; dispCanvas.height = 400;
  const dispTex = new THREE.CanvasTexture(dispCanvas);
  dispTex.colorSpace = THREE.SRGBColorSpace;
  dispTex.anisotropy = 4;
  const dispMat = new THREE.MeshBasicMaterial({ map: dispTex, toneMapped: false });
  mats.push(dispMat);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.23, 0.144), dispMat);
  screen.rotation.set(Math.PI / 2, Math.PI / 2, 0);
  screen.position.set(0.0065, 0, 0);
  dispGroup.add(screen);
  const displayAnchor = new THREE.Object3D(); displayAnchor.position.set(0.01, 0, 0); dispGroup.add(displayAnchor);
  // support arm on the robot's right side of the mast
  const armGroup = new THREE.Group();
  g.add(armGroup);
  const armMat = bodyLight;
  const padMat = M({ color: 0x9a9286, roughness: 0.9 });
  const link = (a, b, r = 0.022) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 1, 16), armMat);
    placeLimb(m, a, b); m.castShadow = true; armGroup.add(m);
    const j = new THREE.Mesh(new THREE.SphereGeometry(r * 1.35, 16, 12), body);
    j.position.copy(a); j.castShadow = true; armGroup.add(j);
    return m;
  };
  const sh = V3(mastX, -0.085, 0.66);
  let el, wr;
  if (!armExtended) { el = V3(mastX + 0.02, -0.1, 0.36); wr = V3(mastX + 0.055, -0.1, 0.6); }
  else { el = V3(0.18, -0.2, 0.7); wr = V3(0.48, -0.24, 0.82); }
  link(sh, el); link(el, wr, 0.019);
  const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.07, 20, 1, true, 0, Math.PI), padMat);
  cuff.material.side = THREE.DoubleSide;
  cuff.position.copy(wr);
  if (armExtended) cuff.rotation.set(0, 0, Math.PI / 2); else cuff.rotation.set(0, 0, 0);
  cuff.castShadow = true;
  armGroup.add(cuff);
  const armAnchor = new THREE.Object3D(); armAnchor.position.copy(armExtended ? wr : el.clone().lerp(wr, 0.5)); g.add(armAnchor);
  const handleAnchor = new THREE.Object3D(); handleAnchor.position.set(0.04, 0.17, 0.95); g.add(handleAnchor);
  const baseAnchor = new THREE.Object3D(); baseAnchor.position.set(0.25, 0.0, 0.14); g.add(baseAnchor);
  return { group: g, ring, lightMat, lensRingMat, estopMat, dispCanvas, dispTex, head, camAnchor,
    anchors: { estop: estopAnchor, display: displayAnchor, camera: camAnchor, arm: armAnchor, handle: handleAnchor, base: baseAnchor, robotLight: baseAnchor },
    mats };
}

function drawDisplay(canvas, st, colorHex) {
  const g = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  g.fillStyle = '#060b14'; g.fillRect(0, 0, W, H);
  const col = '#' + colorHex.toString(16).padStart(6, '0');
  g.fillStyle = col; g.fillRect(0, 0, W, 14);
  g.textBaseline = 'top';
  g.fillStyle = '#7f93ad'; g.font = '600 26px Bahnschrift, "Segoe UI", sans-serif';
  g.fillText('SIMULATED', 24, 30);
  g.fillStyle = col; g.textAlign = 'right';
  g.fillText(st.assistMode ? 'ASSIST MODE: ON' : 'ASSIST MODE: OFF', W - 24, 30);
  g.textAlign = 'left';
  if (st.prompt) {
    g.fillStyle = '#ffffff'; g.font = '600 50px Bahnschrift, "Segoe UI", sans-serif';
    const lines = wrapText(g, st.prompt, W - 60);
    lines.forEach((l, i) => g.fillText(l, 30, 92 + i * 60));
  } else {
    g.fillStyle = '#d9e6f5'; g.font = '500 44px Bahnschrift, "Segoe UI", sans-serif';
    g.fillText(st.level >= 1 ? 'Monitoring closely' : 'Standing by', 30, 110);
    g.fillStyle = '#6f84a0'; g.font = '400 30px Bahnschrift, "Segoe UI", sans-serif';
    g.fillText('Base parked', 30, 172);
  }
  // privacy controls, always on the robot's own screen
  g.font = '600 26px Bahnschrift, "Segoe UI", sans-serif';
  const btn = (x, w, label, fill) => {
    g.fillStyle = fill; g.strokeStyle = '#38d6ff'; g.lineWidth = 2;
    g.beginPath(); g.roundRect(x, H - 82, w, 56, 12); g.fill(); g.stroke();
    g.fillStyle = '#e8f4ff'; g.fillText(label, x + 18, H - 68);
  };
  btn(24, 250, 'Consent: given', 'rgba(56,214,255,0.12)');
  btn(298, 318, 'Delete my data', 'rgba(255,255,255,0.04)');
}

// ---------------------------------------------------------------- person
function buildPerson() {
  const g = new THREE.Group();
  const mats = [];
  const M = (color, rough = 0.8) => { const m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0 }); mats.push(m); return m; };
  const skin = M(C.skin, 0.65), hair = M(C.hair, 0.95), card = M(C.cardigan, 0.92), trou = M(C.trousers, 0.88), slip = M(C.slipper, 0.9);
  const cardDark = M(0x9c8b70, 0.92);
  const mk = (geo, mat, basis = false) => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = true; m.receiveShadow = true;
    if (basis) m.matrixAutoUpdate = false;
    g.add(m); return m;
  };
  const limb = (r0, r1, mat) => mk(new THREE.CylinderGeometry(r1, r0, 1, 22, 1, false), mat);
  const ball = (r, mat) => { const m = mk(new THREE.SphereGeometry(r, 22, 16), mat); return m; };
  // torso profile (radius, height fraction), lathe around the trunk axis
  const prof = [[0.0, 0], [0.15, 0.0], [0.165, 0.06], [0.16, 0.25], [0.158, 0.45], [0.17, 0.62], [0.19, 0.75], [0.198, 0.82], [0.185, 0.875],
    [0.14, 0.925], [0.085, 0.96], [0.062, 0.985], [0.0, 1.0]]
    .map(([r, y]) => new THREE.Vector2(r, y));
  const P = {
    torso: mk(new THREE.LatheGeometry(prof, 36), card, true),
    collar: mk(new THREE.TorusGeometry(1, 0.22, 10, 32), card, true),
    buttons: [0, 1, 2, 3].map(() => mk(new THREE.SphereGeometry(1, 10, 8), cardDark, true)),
    eyeL: mk(new THREE.SphereGeometry(1, 10, 8), M(0x2b2522, 0.4), true),
    eyeR: mk(new THREE.SphereGeometry(1, 10, 8), M(0x2b2522, 0.4), true),
    browL: mk(new THREE.CapsuleGeometry(0.5, 1, 4, 8), hair, true),
    browR: mk(new THREE.CapsuleGeometry(0.5, 1, 4, 8), hair, true),
    glassL: mk(new THREE.TorusGeometry(1, 0.11, 8, 28), M(0x3a3f4a, 0.4), true),
    glassR: mk(new THREE.TorusGeometry(1, 0.11, 8, 28), M(0x3a3f4a, 0.4), true),
    bridge: limb(0.003, 0.003, M(0x3a3f4a, 0.4)),
    pelvis: mk(new THREE.SphereGeometry(1, 28, 18), trou, true),
    neck: limb(0.056, 0.05, skin),
    head: mk(new THREE.SphereGeometry(1, 36, 26), skin, true),
    hairCap: mk(new THREE.SphereGeometry(1, 36, 18, 0, Math.PI * 2, 0, Math.PI * 0.36), hair, true),
    hairBack: mk(new THREE.SphereGeometry(1, 36, 20, -Math.PI * 0.62, Math.PI * 1.24, 0, Math.PI * 0.66), hair, true),
    nose: mk(new THREE.SphereGeometry(1, 16, 12), skin, true),
    earL: mk(new THREE.SphereGeometry(1, 14, 10), skin, true),
    earR: mk(new THREE.SphereGeometry(1, 14, 10), skin, true),
    upperR: limb(0.052, 0.043, card), upperL: limb(0.052, 0.043, card),
    foreR: limb(0.042, 0.036, card), foreL: limb(0.042, 0.036, card),
    handR: ball(0.036, skin), handL: ball(0.036, skin),
    shR: ball(0.05, card), shL: ball(0.05, card), elR: ball(0.043, card), elL: ball(0.043, card),
    thighR: limb(0.078, 0.058, trou), thighL: limb(0.078, 0.058, trou),
    shankR: limb(0.055, 0.043, trou), shankL: limb(0.055, 0.043, trou),
    hipR: ball(0.08, trou), hipL: ball(0.08, trou), kneeR: ball(0.058, trou), kneeL: ball(0.058, trou),
    ankR: ball(0.043, trou), ankL: ball(0.043, trou),
    footR: mk(new THREE.CapsuleGeometry(0.5, 1, 6, 16), slip, true), footL: mk(new THREE.CapsuleGeometry(0.5, 1, 6, 16), slip, true),
  };
  return { group: g, parts: P, mats };
}

// ---------------------------------------------------------------- walker (rollator)
function buildWalker() {
  const g = new THREE.Group();
  const frame = new THREE.MeshStandardMaterial({ color: 0x8b98a8, roughness: 0.35, metalness: 0.7 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x1c222c, roughness: 0.85 });
  const seat = new THREE.MeshStandardMaterial({ color: 0x3b4658, roughness: 0.8 });
  const tube = (a, b, r = 0.012, mat = frame) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 1, 12), mat);
    placeLimb(m, a, b); m.castShadow = true; g.add(m); return m;
  };
  const wheels = [];
  for (const s of [-1, 1]) {
    const y = s * 0.24;
    tube(V3(0, y, 0.9), V3(0.04, y, 0.12));      // rear post
    tube(V3(0.02, y, 0.62), V3(0.5, y, 0.14));   // front strut
    tube(V3(-0.07, y, 0.9), V3(0.07, y, 0.9), 0.02, dark); // grip
    for (const x of [0.04, 0.5]) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.035, 24), dark);
      w.position.set(x, y, 0.095); w.castShadow = true; g.add(w); wheels.push(w);
    }
  }
  tube(V3(0.08, -0.24, 0.55), V3(0.08, 0.24, 0.55));
  tube(V3(0.3, -0.24, 0.38), V3(0.3, 0.24, 0.38));
  const s = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.42, 0.02), seat);
  s.position.set(0.22, 0, 0.56); s.castShadow = true; g.add(s);
  return { group: g, wheels, mats: [frame, dark, seat] };
}

// ---------------------------------------------------------------- chair
function buildChair() {
  const g = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: 0x6b5a4a, roughness: 0.7 });
  const uph = new THREE.MeshStandardMaterial({ color: 0x46526a, roughness: 0.9 });
  const box = (sx, sy, sz, x, y, z, m) => { const b = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), m); b.position.set(x, y, z); b.castShadow = b.receiveShadow = true; g.add(b); return b; };
  box(0.48, 0.5, 0.07, -0.06, 0, 0.43, uph);
  for (const x of [-0.27, 0.15]) for (const y of [-0.22, 0.22]) box(0.035, 0.035, 0.4, x, y, 0.2, wood);
  box(0.06, 0.5, 0.5, -0.3, 0, 0.75, uph);
  for (const y of [-0.29, 0.29]) { box(0.44, 0.05, 0.035, -0.08, y, 0.64, wood); box(0.03, 0.03, 0.2, 0.1, y, 0.54, wood); }
  return { group: g, mats: [wood, uph] };
}

// ---------------------------------------------------------------- main factory
export async function createRobotScene(canvas, { pixelRatio = 1, hud = true } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(pixelRatio);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.autoClear = false;
  let W = canvas.clientWidth || canvas.width || 1280, H = canvas.clientHeight || canvas.height || 720;
  renderer.setSize(W, H, false);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(C.bg);
  scene.fog = new THREE.Fog(C.bg, 9, 24);
  const camera = new THREE.PerspectiveCamera(34, W / H, 0.05, 80);
  const root = new THREE.Group();
  root.rotation.x = -Math.PI / 2;
  scene.add(root);
  const disposables = [];
  const glowTex = glowTexture();
  disposables.push(glowTex);

  // lights
  scene.add(new THREE.HemisphereLight(0xbcd2ee, 0x0b1220, 0.85));
  const key = new THREE.DirectionalLight(0xfff1df, 2.3);
  key.position.set(2.5, 5, 6); key.target.position.set(2.5, 0, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 0.5, far: 20 });
  key.shadow.bias = -0.0005; key.shadow.normalBias = 0.02; key.shadow.radius = 4;
  root.add(key, key.target);
  const rim = new THREE.DirectionalLight(0x7cc6ff, 1.1);
  rim.position.set(-4, -3, 3.5);
  root.add(rim);
  const fill = new THREE.DirectionalLight(0xd6e4ff, 0.45);
  fill.position.set(6, 2, 1.5);
  root.add(fill);

  // floor, grid, scale marks
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.MeshStandardMaterial({ color: C.floor, roughness: 0.95, metalness: 0 }));
  floor.receiveShadow = true;
  root.add(floor);
  {
    const minor = [], major = [];
    for (let x = -6; x <= 12; x += 0.5) (Number.isInteger(x) ? major : minor).push(x, -7, 0.001, x, 7, 0.001);
    for (let y = -7; y <= 7; y += 0.5) (Number.isInteger(y) ? major : minor).push(-6, y, 0.001, 12, y, 0.001);
    const mkLines = (arr, color, opacity) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      const l = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity }));
      root.add(l);
    };
    mkLines(minor, C.grid, 0.55);
    mkLines(major, C.gridMajor, 0.8);
  }
  const scaleGroup = new THREE.Group();
  root.add(scaleGroup);

  // contact shadows (soft blobs) under feet/robot/chair
  const blobTex = blobShadowTexture();
  disposables.push(blobTex);
  const blob = (sx, sy) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity: 0.9 }));
    m.scale.set(sx, sy, 1); m.position.z = 0.002; root.add(m); return m;
  };

  // robot (parked; never moves)
  const robot = buildRobot();
  root.add(robot.group);
  const yaw = Math.atan2(0 - ROBOT_POS.y, 0.3 - ROBOT_POS.x); // faces the person's start position
  robot.group.position.set(ROBOT_POS.x, ROBOT_POS.y, 0);
  robot.group.rotation.z = yaw;
  const robotBlob = blob(1.0, 0.95);
  robotBlob.position.set(ROBOT_POS.x, ROBOT_POS.y, 0.002);
  const ringGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: C.cyan, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.35 }));
  ringGlow.scale.set(1.3, 1.3, 1);
  ringGlow.position.set(0, 0, 0.13);
  robot.group.add(ringGlow);
  const estopGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: C.estop, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.55 }));
  estopGlow.scale.set(0.22, 0.22, 1);
  estopGlow.position.copy(robot.anchors.estop.position);
  robot.group.add(estopGlow);

  // depth-camera field of view (x-ray / sensing views)
  const frustum = new THREE.Group();
  robot.head.add(frustum);
  {
    const far = 3.0, hw = Math.tan(THREE.MathUtils.degToRad(29)) * far, hh = Math.tan(THREE.MathUtils.degToRad(22)) * far;
    const o = [0.05, 0, 0], c = [[far, hw, hh], [far, -hw, hh], [far, -hw, -hh], [far, hw, -hh]];
    const pts = [];
    for (const p of c) pts.push(...o, ...p);
    for (let i = 0; i < 4; i++) pts.push(...c[i], ...c[(i + 1) % 4]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    frustum.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: C.cyan, transparent: true, opacity: 0.35, depthWrite: false })));
    const fgeo = new THREE.BufferGeometry();
    fgeo.setAttribute('position', new THREE.Float32BufferAttribute([...o, ...c[0], ...c[1], ...o, ...c[1], ...c[2], ...o, ...c[2], ...c[3], ...o, ...c[3], ...c[0]], 3));
    frustum.add(new THREE.Mesh(fgeo, new THREE.MeshBasicMaterial({ color: C.cyan, transparent: true, opacity: 0.035, side: THREE.DoubleSide, depthWrite: false })));
  }

  // chair
  const chair = buildChair();
  chair.group.position.set(-0.02, 0, 0);
  root.add(chair.group);
  blob(0.8, 0.8).position.set(-0.08, 0, 0.002);

  // walker (only in scenarios with a walk)
  const walker = buildWalker();
  root.add(walker.group);
  const walkerBlob = blob(0.8, 0.7);

  // person
  const person = buildPerson();
  root.add(person.group);
  const feetBlob = blob(0.75, 0.6);
  const bodyMats = person.mats;
  bodyMats.forEach((m) => { m.userData.baseOpacity = 1; });

  // worn sensors: waist belt + IMU, headband + AF7/AF8 electrodes
  const sensorMat = new THREE.MeshStandardMaterial({ color: 0x232a35, roughness: 0.6, metalness: 0.2 });
  const belt = new THREE.Mesh(new THREE.TorusGeometry(1, 0.012, 8, 48), sensorMat);
  belt.matrixAutoUpdate = false; person.group.add(belt);
  const imuBox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x2a3444, emissive: C.cyan, emissiveIntensity: 0.0, roughness: 0.4 }));
  imuBox.matrixAutoUpdate = false; person.group.add(imuBox);
  const headband = new THREE.Mesh(new THREE.TorusGeometry(1, 0.11, 10, 48), sensorMat);
  headband.matrixAutoUpdate = false; person.group.add(headband);
  const elecMat = new THREE.MeshStandardMaterial({ color: 0x2a3444, emissive: C.cyan, emissiveIntensity: 0.0, roughness: 0.3 });
  const electrodes = [0, 1].map(() => { const m = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.008, 20), elecMat.clone()); person.group.add(m); return m; });
  const glowSprite = (scale) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: C.cyan, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, opacity: 0 }));
    s.scale.set(scale, scale, 1); s.renderOrder = 20; root.add(s); return s;
  };
  const imuGlow = glowSprite(0.22);
  const elecGlow = [glowSprite(0.12), glowSprite(0.12)];

  // insole pressure maps
  const insoleMat = () => new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uLoad: { value: 0 }, uCop: { value: 0.5 }, uAmt: { value: 0 }, uCyan: { value: new THREE.Color(C.cyan) } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `varying vec2 vUv; uniform float uLoad; uniform float uCop; uniform float uAmt; uniform vec3 uCyan;
      void main(){
        vec2 p = vUv;
        float w = mix(0.30, 0.46, smoothstep(0.05, 0.7, p.x));
        float d = abs(p.y - 0.5) / w;
        float mask = (1.0 - smoothstep(0.86, 1.0, d)) * smoothstep(0.0, 0.07, p.x) * (1.0 - smoothstep(0.9, 1.0, p.x));
        float heel = exp(-(pow(p.x - 0.17, 2.0) / 0.012 + pow(p.y - 0.5, 2.0) / 0.03));
        float fore = exp(-(pow(p.x - 0.70, 2.0) / 0.018 + pow(p.y - 0.5, 2.0) / 0.06));
        float v = clamp(uLoad * 1.6 * ((1.0 - uCop) * heel + uCop * fore + 0.15), 0.0, 1.0);
        vec3 col = mix(vec3(0.08, 0.25, 0.38), uCyan, smoothstep(0.0, 0.5, v));
        col = mix(col, vec3(1.0), smoothstep(0.6, 1.0, v));
        float edge = smoothstep(0.78, 0.86, d) * (1.0 - smoothstep(0.86, 1.0, d));
        col = mix(col, uCyan, edge * 0.8);
        gl_FragColor = vec4(col, mask * (0.7 + 0.3 * smoothstep(0.02, 0.4, v)) * uAmt);
      }`,
  });
  const insoles = [0, 1].map(() => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), insoleMat()); m.matrixAutoUpdate = false; m.renderOrder = 5; root.add(m); return m; });
  const copMarker = new THREE.Mesh(new THREE.RingGeometry(0.025, 0.035, 28), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }));
  copMarker.renderOrder = 6; root.add(copMarker);

  // x-ray skeleton from the raw camera keypoints
  const jointMat = new THREE.MeshBasicMaterial({ color: C.cyan, transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
  const boneMat = new THREE.MeshBasicMaterial({ color: C.cyan, transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
  const joints = new THREE.InstancedMesh(new THREE.SphereGeometry(0.019, 12, 8), jointMat, 25);
  const bones = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.0065, 0.0065, 1, 8), boneMat, 32);
  joints.renderOrder = 10; bones.renderOrder = 9; joints.frustumCulled = bones.frustumCulled = false;
  root.add(joints, bones);

  // exploded-view leader lines
  const leaderMat = new THREE.LineDashedMaterial({ color: C.cyan, dashSize: 0.025, gapSize: 0.02, transparent: true, opacity: 0, depthWrite: false });
  const leaders = [0, 1, 2, 3].map(() => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 3));
    // preallocated; updated in place (computeLineDistances() would allocate a new GL buffer every frame)
    geo.setAttribute('lineDistance', new THREE.Float32BufferAttribute([0, 0], 1));
    const l = new THREE.Line(geo, leaderMat); l.renderOrder = 11; l.frustumCulled = false; root.add(l); return l;
  });

  // anchors (for callouts drawn by the 2D layer)
  const anchor = () => { const o = new THREE.Object3D(); root.add(o); return o; };
  const A = { imu: anchor(), eegAF7: anchor(), eegAF8: anchor(), headband: anchor(), insoleL: anchor(), insoleR: anchor(), hip: anchor(), head: anchor(), walker: anchor(), cop: anchor() };

  // future-arm inset: a separate small scene with the arm extended, clearly labelled
  const inset = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(30, 1.4, 0.05, 20), rect: null, auto: true };
  {
    inset.scene.background = new THREE.Color(0x101a2c);
    const r2 = new THREE.Group(); r2.rotation.x = -Math.PI / 2; inset.scene.add(r2);
    const rb = buildRobot({ armExtended: true });
    rb.lightMat.color.set(C.cyan);
    drawDisplay(rb.dispCanvas, { assistMode: true, level: 0, prompt: null }, C.cyan);
    rb.dispTex.needsUpdate = true;
    r2.add(rb.group);
    inset.robot = rb;
    const fl = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), new THREE.MeshStandardMaterial({ color: 0x0e1a2c, roughness: 1 }));
    r2.add(fl);
    const gl2 = [];
    for (let v = -1.5; v <= 1.5; v += 0.25) gl2.push(v, -1.5, 0.001, v, 1.5, 0.001, -1.5, v, 0.001, 1.5, v, 0.001);
    const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(gl2, 3));
    r2.add(new THREE.LineSegments(gg, new THREE.LineBasicMaterial({ color: 0x24496b })));
    inset.scene.add(new THREE.HemisphereLight(0xcfe0ff, 0x0b1220, 1.3));
    const kl = new THREE.DirectionalLight(0xffffff, 1.8); kl.position.set(2, 3, 4); r2.add(kl);
    inset.camera.position.copy(toWorld(V3(1.5, -1.75, 1.3)));
    inset.camera.lookAt(toWorld(V3(0.2, -0.16, 0.6)));
    // label inside the inset (screen-fixed plane in front of the inset camera)
    const lc = document.createElement('canvas'); lc.width = 1024; lc.height = 176;
    const lg = lc.getContext('2d');
    lg.fillStyle = 'rgba(8,14,26,0.88)'; lg.fillRect(0, 0, 1024, 176);
    lg.fillStyle = '#ffb547'; lg.fillRect(0, 0, 10, 176);
    lg.fillStyle = '#ffffff'; lg.font = '700 52px Bahnschrift, "Segoe UI", sans-serif'; lg.textBaseline = 'top';
    lg.fillText('FUTURE — not in the first demo', 34, 22);
    lg.fillStyle = '#c4d3e6'; lg.font = '500 40px Bahnschrift, "Segoe UI", sans-serif';
    lg.fillText('tested separately with a weighted dummy', 34, 96);
    const lt = new THREE.CanvasTexture(lc); lt.colorSpace = THREE.SRGBColorSpace;
    disposables.push(lt);
    inset.labelTex = lt;
    inset.labelScene = new THREE.Scene();
    inset.labelCam = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1);
    inset.label = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: lt, transparent: true, toneMapped: false, depthTest: false }));
    inset.labelScene.add(inset.label);
  }

  // HUD (SIMULATED, assist mode, hips badge) drawn into this canvas unless the caller draws its own
  const hudState = { enabled: hud, key: '' };
  const hudCanvas = document.createElement('canvas'); hudCanvas.width = 1400; hudCanvas.height = 110;
  const hudTex = new THREE.CanvasTexture(hudCanvas); hudTex.colorSpace = THREE.SRGBColorSpace;
  disposables.push(hudTex);
  const hudScene = new THREE.Scene();
  const hudCam = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1);
  const hudMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: hudTex, transparent: true, toneMapped: false, depthTest: false }));
  hudScene.add(hudMesh);

  function drawHud(st) {
    const key = `${st.assistMode}|${st.hipsVisible}|${st.scenario}`;
    if (key === hudState.key) return;
    hudState.key = key;
    const g = hudCanvas.getContext('2d');
    g.clearRect(0, 0, hudCanvas.width, hudCanvas.height);
    g.font = '700 44px Bahnschrift, "Segoe UI", sans-serif';
    g.textBaseline = 'middle';
    let x = 8;
    const pill = (text, fg, bg, border) => {
      const w = g.measureText(text).width + 48;
      g.fillStyle = bg; g.strokeStyle = border; g.lineWidth = 3;
      g.beginPath(); g.roundRect(x, 14, w, 78, 16); g.fill(); g.stroke();
      g.fillStyle = fg; g.fillText(text, x + 24, 55);
      x += w + 16;
    };
    pill('SIMULATED', '#ffffff', 'rgba(10,18,32,0.85)', 'rgba(255,255,255,0.75)');
    pill(st.assistMode ? 'ASSIST MODE: ON' : 'ASSIST MODE: OFF', '#38d6ff', 'rgba(10,18,32,0.85)', 'rgba(56,214,255,0.8)');
    if (!st.hipsVisible) pill('Camera: hips not visible', '#e8eef6', 'rgba(10,18,32,0.85)', 'rgba(232,238,246,0.6)');
    hudTex.needsUpdate = true;
  }

  // ---------------------------------------------------------------- state
  const S = {
    data: null, P: null, t: 0, viewA: 'wide', viewB: 'wide', blend: 0, orbit: 0,
    xray: 0, explodeOverride: null, dispKey: '',
  };
  const K = Array.from({ length: 25 }, () => V3());
  const Kr = Array.from({ length: 25 }, () => V3());

  const VIEWS = {
    wide(P) {
      const minX = -0.6, maxX = Math.max(P.maxHipX + 0.8, ROBOT_POS.x + 0.6);
      const cx = (minX + maxX) / 2, span = maxX - minX;
      const dist = Math.max(4.6, span * 0.95 + 1.8);
      // framed slightly toward the robot/chair end so overlay panels on the right do not hide them
      return { pos: V3(cx - 0.2, dist * 0.9, dist * 0.4), target: V3(cx - 0.5, -0.35, 0.75), fov: 34 };
    },
    closeup(P, hx) { return { pos: V3(hx + 3.0, 1.35, 1.55), target: V3(hx + 0.25, -0.35, 0.92), fov: 34 }; },
    xray(P, hx) { return { pos: V3(hx + 3.3, 2.15, 1.65), target: V3(hx + 0.1, -0.15, 0.88), fov: 34 }; },
    explode(P, hx) { return { pos: V3(hx + 3.0, 2.6, 1.95), target: V3(hx + 0.0, -0.05, 0.85), fov: 34 }; },
    safety() {
      const f = V3(Math.cos(yaw), Math.sin(yaw), 0), l = V3(-Math.sin(yaw), Math.cos(yaw), 0);
      const pos = V3(ROBOT_POS.x, ROBOT_POS.y, 1.5).addScaledVector(f, 1.55).addScaledVector(l, -1.95);
      const target = V3(ROBOT_POS.x, ROBOT_POS.y, 0.68).addScaledVector(f, 0.15).addScaledVector(l, 0.25);
      return { pos, target, fov: 34 };
    },
  };
  const viewExplode = (v) => (v === 'explode' ? 1 : 0);
  const viewXray = (v) => (v === 'xray' || v === 'explode' ? 1 : 0);

  function hipX(t) {
    if (!S.P) return 0.3;
    const { i0, i1, a } = frameAt(S.P, t);
    const s = S.P.smooth;
    return s[(i0 * 25 + 8) * 3] * (1 - a) + s[(i1 * 25 + 8) * 3] * a;
  }

  function cameraPose() {
    const P = S.P || { maxHipX: 0.3 };
    const hx = S.P ? hipX(S.t) : 0.3;
    const a = VIEWS[S.viewA](P, hx), b = VIEWS[S.viewB](P, hx);
    const u = easeInOut(S.blend);
    const pos = a.pos.clone().lerp(b.pos, u), target = a.target.clone().lerp(b.target, u);
    if (S.orbit) {
      const r = pos.clone().sub(target);
      const ang = THREE.MathUtils.degToRad(S.orbit);
      const c = Math.cos(ang), s = Math.sin(ang);
      pos.set(target.x + r.x * c - r.y * s, target.y + r.x * s + r.y * c, pos.z);
    }
    return { pos, target, fov: lerp(a.fov, b.fov, u) };
  }

  function setBodyOpacity(x) {
    const op = lerp(1, 0.14, x);
    for (const m of bodyMats) {
      const tr = op < 0.999;
      if (m.transparent !== tr) { m.transparent = tr; m.needsUpdate = true; }
      m.opacity = op;
      m.depthWrite = !tr;
    }
    for (const m of [...chair.mats, ...walker.mats]) {
      const o2 = lerp(1, 0.35, x), tr = o2 < 0.999;
      if (m.transparent !== tr) { m.transparent = tr; m.needsUpdate = true; }
      m.opacity = o2; m.depthWrite = !tr;
    }
  }

  // ---------------------------------------------------------------- per-frame update (pure in t)
  function update() {
    const d = S.data;
    if (!d) return null;
    const P = S.P, t = S.t;
    const st = stateAt(d, t);
    const xr = clamp01(S.xray);
    const ex = clamp01(S.explodeOverride !== null ? S.explodeOverride : lerp(viewExplode(S.viewA), viewExplode(S.viewB), easeInOut(S.blend)));
    kpInto(P, P.smooth, t, K);
    kpInto(P, P.raw, t, Kr);
    const pp = person.parts;

    // trunk frame
    const hip = K[8], neck = K[1];
    const up = V3().subVectors(neck, hip).normalize();
    const side = V3().subVectors(K[5], K[2]); side.addScaledVector(up, -side.dot(up)).normalize();
    const fwd = V3().crossVectors(side, up).normalize();
    const base = hip.clone().addScaledVector(up, -0.075);
    const tl = neck.distanceTo(base) + 0.07;
    placeBasis(pp.torso, base, fwd, up, 0.6, tl, 1.0);
    pp.collar.matrix.makeBasis(fwd.clone().multiplyScalar(0.062), side.clone().multiplyScalar(0.07), up.clone().multiplyScalar(0.05)).setPosition(base.clone().addScaledVector(up, tl * 0.965));
    pp.collar.matrixWorldNeedsUpdate = true;
    pp.buttons.forEach((b, i) => placeBasis(b, base.clone().addScaledVector(up, tl * (0.72 - i * 0.14)).addScaledVector(fwd, (i === 0 ? 0.112 : 0.1)), fwd, up, 0.008, 0.008, 0.008));
    placeBasis(pp.pelvis, hip.clone().addScaledVector(up, -0.02), fwd, up, 0.11, 0.1, 0.165);

    // head
    const earMid = V3().addVectors(K[17], K[18]).multiplyScalar(0.5);
    const hu = V3().subVectors(earMid, neck).normalize();
    const hf = V3().subVectors(K[0], earMid); hf.addScaledVector(hu, -hf.dot(hu)).normalize();
    const hs = V3().crossVectors(hu, hf).normalize(); // person's left
    const hc = earMid.clone().addScaledVector(hf, 0.018).addScaledVector(hu, -0.012);
    placeBasis(pp.head, hc, hf, hu, 0.098, 0.116, 0.084);
    placeBasis(pp.hairCap, hc.clone().addScaledVector(hu, 0.008).addScaledVector(hf, -0.012), hf, hu, 0.104, 0.122, 0.091);
    placeBasis(pp.hairBack, hc.clone().addScaledVector(hf, -0.01).addScaledVector(hu, 0.006), hf, hu, 0.1, 0.122, 0.091);
    for (const [E, B, G, sg] of [[pp.eyeL, pp.browL, pp.glassL, 1], [pp.eyeR, pp.browR, pp.glassR, -1]]) {
      const ec = hc.clone().addScaledVector(hf, 0.083).addScaledVector(hu, 0.014).addScaledVector(hs, sg * 0.034);
      placeBasis(E, ec, hf, hu, 0.008, 0.008, 0.008);
      placeBasis(B, ec.clone().addScaledVector(hu, 0.022).addScaledVector(hf, 0.004), hu, hs, 0.008, 0.024, 0.006);
      // glasses: torus in its XY plane -> X = left, Y = up, normal = forward
      G.matrix.makeBasis(hs.clone().multiplyScalar(0.024), hu.clone().multiplyScalar(0.02), hf.clone().multiplyScalar(0.03)).setPosition(ec.clone().addScaledVector(hf, 0.018));
      G.matrixWorldNeedsUpdate = true;
    }
    placeLimb(pp.bridge, hc.clone().addScaledVector(hf, 0.104).addScaledVector(hu, 0.016).addScaledVector(hs, 0.012), hc.clone().addScaledVector(hf, 0.104).addScaledVector(hu, 0.016).addScaledVector(hs, -0.012));
    placeBasis(pp.nose, hc.clone().addScaledVector(hf, 0.092).addScaledVector(hu, -0.008), hf, hu, 0.019, 0.02, 0.014);
    placeBasis(pp.earL, hc.clone().addScaledVector(hs, 0.08).addScaledVector(hf, -0.01), hf, hu, 0.018, 0.03, 0.012);
    placeBasis(pp.earR, hc.clone().addScaledVector(hs, -0.08).addScaledVector(hf, -0.01), hf, hu, 0.018, 0.03, 0.012);
    const headBottom = hc.clone().addScaledVector(hu, -0.07).addScaledVector(hf, -0.025);
    placeLimb(pp.neck, neck.clone().addScaledVector(up, -0.02), headBottom);

    // arms
    for (const [sh, el, wr, U, F, H, SH, EL] of [[2, 3, 4, 'upperR', 'foreR', 'handR', 'shR', 'elR'], [5, 6, 7, 'upperL', 'foreL', 'handL', 'shL', 'elL']]) {
      const s = K[sh].clone().addScaledVector(up, -0.035);
      placeLimb(pp[U], s, K[el]); placeLimb(pp[F], K[el], K[wr]);
      pp[SH].position.copy(s); pp[EL].position.copy(K[el]);
      const dir = V3().subVectors(K[wr], K[el]).normalize();
      pp[H].position.copy(K[wr]).addScaledVector(dir, 0.03);
    }
    // legs
    for (const [h, k, a, T, Sh, HB, KB, AB] of [[9, 10, 11, 'thighR', 'shankR', 'hipR', 'kneeR', 'ankR'], [12, 13, 14, 'thighL', 'shankL', 'hipL', 'kneeL', 'ankL']]) {
      placeLimb(pp[T], K[h], K[k]); placeLimb(pp[Sh], K[k], K[a]);
      pp[HB].position.copy(K[h]); pp[KB].position.copy(K[k]); pp[AB].position.copy(K[a]);
    }
    // slippers (capsule along heel -> toes)
    const footFrames = [];
    for (const [heel, big, small, ank, F] of [[24, 22, 23, 11, 'footR'], [21, 19, 20, 14, 'footL']]) {
      const toe = V3().addVectors(K[big], K[small]).multiplyScalar(0.5);
      const fd = V3().subVectors(toe, K[heel]); fd.z = 0;
      const len = fd.length() + 0.05; fd.normalize();
      const c = V3().addVectors(toe, K[heel]).multiplyScalar(0.5);
      c.z = Math.max(0.038, K[ank].z - 0.04);
      // capsule (radius .5, straight part 1 -> total length 2 in local y): scale y by half the slipper length
      pp[F].matrix.makeBasis(V3(0, 0, 1).multiplyScalar(0.085), fd.clone().multiplyScalar((len + 0.02) / 2), V3().crossVectors(V3(0, 0, 1), fd).normalize().multiplyScalar(0.1)).setPosition(c);
      pp[F].matrixWorldNeedsUpdate = true;
      footFrames.push({ c, fd, len, ank: K[ank] });
    }
    // contact shadow under the feet
    feetBlob.position.set((footFrames[0].c.x + footFrames[1].c.x) / 2, (footFrames[0].c.y + footFrames[1].c.y) / 2, 0.003);

    // walker follows the person's MidHip x, parked in front of the chair until reached
    walker.group.visible = P.walks;
    walkerBlob.visible = P.walks;
    if (P.walks) {
      const hx = hipX(t);
      const wx = Math.max(hx + 0.32, 0.62);
      walker.group.position.set(wx, 0, 0);
      walkerBlob.position.set(wx + 0.25, 0, 0.002);
      const rot = (wx - 0.62) / 0.095;
      for (const w of walker.wheels) w.rotation.y = rot;
      A.walker.position.set(wx, 0.24, 0.9);
    }

    // sensors
    const imuHome = hip.clone().addScaledVector(fwd, -0.122).addScaledVector(up, 0.06);
    const imuPos = imuHome.clone().addScaledVector(fwd, -0.32 * ex).addScaledVector(up, 0.08 * ex);
    placeBasis(imuBox, imuPos, fwd, up, 0.02, 0.05, 0.065);
    _m.makeBasis(fwd.clone().multiplyScalar(0.118), side.clone().multiplyScalar(0.168), up.clone()).setPosition(hip.clone().addScaledVector(up, 0.06));
    belt.matrix.copy(_m); belt.matrixWorldNeedsUpdate = true;
    const bandHome = hc.clone().addScaledVector(hu, 0.045);
    const bandPos = bandHome.clone().addScaledVector(hu, 0.22 * ex);
    // torus lies in its local XY plane: map X->forward, Y->left, Z->head up
    headband.matrix.makeBasis(hf.clone().multiplyScalar(0.099), hs.clone().multiplyScalar(0.086), hu.clone().multiplyScalar(0.12)).setPosition(bandPos);
    headband.matrixWorldNeedsUpdate = true;
    const elecPos = [1, -1].map((s) => bandPos.clone().addScaledVector(hf, 0.088).addScaledVector(hs, s * 0.042));
    electrodes.forEach((e, i) => {
      e.position.copy(elecPos[i]);
      e.quaternion.setFromUnitVectors(Y_AXIS, V3().copy(hf).addScaledVector(hs, (i ? -1 : 1) * 0.45).normalize());
    });
    A.imu.position.copy(imuPos); A.headband.position.copy(bandPos);
    A.eegAF7.position.copy(elecPos[0]); A.eegAF8.position.copy(elecPos[1]);
    A.hip.position.copy(hip); A.head.position.copy(hc);

    // signal-driven glow (cyan = sensing)
    const gyroMag = Math.hypot(...sampleAt(d.imu, 'gyro', t).map((v) => v || 0));
    const imuAct = clamp01(0.35 + gyroMag / 40);
    const sensorShow = Math.max(xr, ex);
    imuBox.material.emissiveIntensity = sensorShow * (0.6 + 1.2 * imuAct);
    imuGlow.position.copy(imuPos); imuGlow.material.opacity = sensorShow * (0.35 + 0.5 * imuAct);
    imuGlow.scale.setScalar(0.16 + 0.1 * imuAct);
    ['AF7', 'AF8'].forEach((ch, i) => {
      const env = clamp01(rmsAround(d.eeg, ch, t, 0.06) / 45);
      electrodes[i].material.emissiveIntensity = sensorShow * (0.5 + 2.0 * env);
      elecGlow[i].position.copy(elecPos[i]);
      elecGlow[i].material.opacity = sensorShow * (0.25 + 0.65 * env);
      elecGlow[i].scale.setScalar(0.07 + 0.08 * env);
    });

    // insoles: per-foot load and centre of pressure
    const loadL = sampleAt(d.insole, 'load_l', t) || 0, loadR = sampleAt(d.insole, 'load_r', t) || 0;
    const copX = sampleAt(d.insole, 'cop_x', t), copY = sampleAt(d.insole, 'cop_y', t);
    [[footFrames[1], loadL, 1], [footFrames[0], loadR, -1]].forEach(([ff, load, s], i) => {
      const heelX = ff.c.x - ff.fd.x * ff.len / 2;
      const rel = copX !== null ? clamp01((copX - heelX) / Math.max(ff.len, 1e-3)) : 0.5;
      const ins = insoles[i];
      ins.material.uniforms.uLoad.value = load;
      ins.material.uniforms.uCop.value = rel;
      ins.material.uniforms.uAmt.value = sensorShow;
      const lft = V3(-ff.fd.y, ff.fd.x, 0);
      const c = V3(ff.c.x, ff.c.y, 0.006).addScaledVector(lft, s * 0.3 * ex).addScaledVector(V3(0, 0, 1), 0.0);
      ins.matrix.makeBasis(ff.fd.clone().multiplyScalar(ff.len + 0.03), lft.clone().multiplyScalar(0.12), V3(0, 0, 1)).setPosition(c);
      ins.matrixWorldNeedsUpdate = true;
      (i === 0 ? A.insoleL : A.insoleR).position.copy(c);
      ins.visible = sensorShow > 0.01;
    });
    if (copX !== null && copY !== null) { copMarker.position.set(copX, copY, 0.008); A.cop.position.copy(copMarker.position); }
    copMarker.material.opacity = 0.85 * sensorShow * (1 - ex);

    // explode leaders: from where each sensor is worn to its exploded position
    const leaderPairs = [[imuHome, imuPos], [bandHome, bandPos],
      [V3(footFrames[1].c.x, footFrames[1].c.y, 0.006), A.insoleL.position], [V3(footFrames[0].c.x, footFrames[0].c.y, 0.006), A.insoleR.position]];
    leaders.forEach((l, i) => {
      const [a, b] = leaderPairs[i];
      const pa = l.geometry.attributes.position;
      pa.setXYZ(0, a.x, a.y, a.z); pa.setXYZ(1, b.x, b.y, b.z); pa.needsUpdate = true;
      const ld = l.geometry.attributes.lineDistance;
      ld.setX(1, a.distanceTo(b)); ld.needsUpdate = true;
    });
    leaderMat.opacity = 0.9 * ex;

    // skeleton (raw keypoints; missing ones hidden)
    const { nearest } = frameAt(P, t);
    const okK = (k) => P.ok[nearest * 25 + k] && Number.isFinite(Kr[k].x);
    const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = V3();
    for (let k = 0; k < 25; k++) {
      mtx.compose(Kr[k], q.identity(), sc.setScalar(okK(k) ? 1 : 0));
      if (!okK(k)) mtx.makeScale(0, 0, 0);
      joints.setMatrixAt(k, mtx);
    }
    const bl = d.cam.bones;
    for (let i = 0; i < 32; i++) {
      if (i >= bl.length || !okK(bl[i][0]) || !okK(bl[i][1])) { bones.setMatrixAt(i, mtx.makeScale(0, 0, 0)); continue; }
      const a = Kr[bl[i][0]], b = Kr[bl[i][1]];
      _d.subVectors(b, a); const L = _d.length();
      q.setFromUnitVectors(Y_AXIS, _d.normalize());
      mtx.compose(V3().addVectors(a, b).multiplyScalar(0.5), q, sc.set(1, L, 1));
      bones.setMatrixAt(i, mtx);
    }
    joints.instanceMatrix.needsUpdate = true; bones.instanceMatrix.needsUpdate = true;
    jointMat.opacity = 0.95 * xr; boneMat.opacity = 0.8 * xr;
    joints.visible = bones.visible = xr > 0.01;
    frustum.visible = sensorShow > 0.01;
    frustum.children.forEach((c, i) => { c.material.opacity = (i === 0 ? 0.22 : 0.03) * sensorShow; });

    setBodyOpacity(xr);
    // belt/headband stay visible as worn hardware; brighten in x-ray
    sensorMat.emissive = sensorMat.emissive || new THREE.Color(); sensorMat.emissive.set(C.cyan); sensorMat.emissiveIntensity = 0.25 * sensorShow;

    // robot status light from the level at t: cyan (none/monitor), amber (alert), coral (act)
    const col = st.level >= 3 ? C.coral : st.level === 2 ? C.amber : C.cyan;
    const pulse = st.level >= 2 ? 0.78 + 0.22 * Math.sin(2 * Math.PI * 1.25 * t) : (st.level === 1 ? 0.85 : 0.6);
    robot.lightMat.color.set(col).multiplyScalar(pulse);
    robot.lensRingMat.color.set(C.cyan).multiplyScalar(0.8);
    ringGlow.material.color.set(col);
    ringGlow.material.opacity = 0.25 + 0.35 * (st.level >= 2 ? pulse : 0.4);
    const dk = `${st.level}|${st.prompt}|${st.assistMode}`;
    if (dk !== S.dispKey) { S.dispKey = dk; drawDisplay(robot.dispCanvas, st, col); robot.dispTex.needsUpdate = true; }
    if (hudState.enabled) drawHud(st);
    return st;
  }

  function insetRect() {
    if (inset.rect === false) return null;
    if (inset.rect) return inset.rect;
    const v = S.blend >= 0.999 ? S.viewB : (S.blend <= 0.001 ? S.viewA : null);
    return v === 'safety' ? defaultInset() : null;
  }
  function defaultInset() {
    const w = Math.round(W * 0.3), h = Math.round(w * 0.68);
    return { x: W - w - Math.round(W * 0.025), y: H - h - Math.round(H * 0.05), w, h };
  }

  function render() {
    update();
    const cp = cameraPose();
    camera.position.copy(toWorld(cp.pos));
    camera.fov = cp.fov;
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    camera.lookAt(toWorld(cp.target));
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, W, H);
    renderer.clear();
    renderer.render(scene, camera);
    const r = insetRect();
    if (r) {
      const y = H - r.y - r.h;
      renderer.setViewport(r.x, y, r.w, r.h); renderer.setScissor(r.x, y, r.w, r.h); renderer.setScissorTest(true);
      renderer.clear();
      inset.camera.aspect = r.w / r.h; inset.camera.updateProjectionMatrix();
      renderer.render(inset.scene, inset.camera);
      const lh = Math.round(r.w * 176 / 1024);
      inset.labelCam.left = 0; inset.labelCam.right = r.w; inset.labelCam.top = r.h; inset.labelCam.bottom = 0; inset.labelCam.updateProjectionMatrix();
      inset.label.scale.set(r.w, lh, 1); inset.label.position.set(r.w / 2, r.h - lh / 2, 0);
      renderer.clearDepth();
      renderer.render(inset.labelScene, inset.labelCam);
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, W, H);
    }
    if (hudState.enabled && S.data) {
      const s = Math.min(Math.max(W / 1900, 0.42), 1.0);
      const hw = 1400 * s * 0.62, hh = 110 * s * 0.62;
      hudCam.left = 0; hudCam.right = W; hudCam.top = H; hudCam.bottom = 0; hudCam.updateProjectionMatrix();
      hudMesh.scale.set(hw, hh, 1);
      hudMesh.position.set(18 * s + hw / 2, H - 16 * s - hh / 2, 0);
      renderer.clearDepth();
      renderer.render(hudScene, hudCam);
    }
  }

  const api = {
    load(json) {
      S.data = json; S.P = prep(json); S.dispKey = ''; hudState.key = '';
      // metre ticks along the walking line (scale only; no data values)
      scaleGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); } });
      scaleGroup.clear();
      const ext = Math.max(1, Math.ceil(S.P.maxHipX + 0.5));
      const pts = [0, 0.95, 0.002, ext, 0.95, 0.002];
      for (let x = 0; x <= ext; x++) pts.push(x, 0.88, 0.002, x, 1.02, 0.002);
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      scaleGroup.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x5f86ad, transparent: true, opacity: 0.8 })));
      const lab = textSprite('1 m', { size: 0.1 });
      lab.position.set(0.5, 1.12, 0.06);
      scaleGroup.add(lab);
      return api;
    },
    setTime(t) { S.t = t; return api; },
    // 'xray' and 'explode' switch x-ray on; leaving them switches it off again unless setXray() chose it
    setView(name) {
      if (!VIEWS[name]) throw new Error('unknown view ' + name);
      S.viewA = S.viewB = name; S.blend = 1; S.explodeOverride = null;
      if (viewXray(name)) { if (S.xray < 1) S.xrayFromView = true; S.xray = 1; } else if (S.xrayFromView) { S.xray = 0; S.xrayFromView = false; }
      return api;
    },
    setXray(on) { S.xray = typeof on === 'number' ? clamp01(on) : (on ? 1 : 0); S.xrayFromView = false; return api; },
    resize(width, height) { W = Math.max(1, Math.round(width)); H = Math.max(1, Math.round(height)); renderer.setSize(W, H, false); return api; },
    render() { render(); return api; },
    getState() { return S.data ? stateAt(S.data, S.t) : null; },
    dispose() {
      scene.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) [].concat(o.material).forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); }); });
      inset.scene.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) [].concat(o.material).forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); }); });
      disposables.forEach((x) => x.dispose());
      renderer.dispose();
    },
    // ---- extras (optional; used by the video) ----
    setViewBlend(from, to, u) { if (!VIEWS[from] || !VIEWS[to]) throw new Error('unknown view'); S.viewA = from; S.viewB = to; S.blend = clamp01(u); return api; },
    setOrbit(deg) { S.orbit = deg || 0; return api; },
    setExplode(x) { S.explodeOverride = x === null || x === undefined ? null : clamp01(x); return api; },
    setInset(rect) { inset.rect = rect; return api; },   // {x,y,w,h} css px, false = never, null = automatic in 'safety'
    setHud(on) { hudState.enabled = !!on; return api; },
    getAnchors() {
      const out = {};
      const all = { ...A, ...robot.anchors };
      const v = V3();
      scene.updateMatrixWorld(true);
      for (const [k, o] of Object.entries(all)) {
        o.getWorldPosition(v);
        const cv = v.clone().applyMatrix4(camera.matrixWorldInverse);
        v.project(camera);
        out[k] = { x: (v.x + 1) / 2 * W, y: (1 - v.y) / 2 * H, visible: cv.z < 0 && Math.abs(v.x) <= 1.05 && Math.abs(v.y) <= 1.05 };
      }
      return out;
    },
    getInsetRect() { return insetRect(); },
    renderer, views: Object.keys(VIEWS), levelNames: LEVEL_NAMES,
  };
  return api;
}
