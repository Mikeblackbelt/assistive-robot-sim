// First screen: the live 3D simulation with a metrics sidebar. Everything shown is SIMULATED and
// read from viewer/data/sim_*.json at load time; the 3D scene is viewer/js/scene3d.js (imported
// dynamically, with a 2D skeleton fallback so the sidebar works without it).
import { el, badge, seg, C } from '../util.js';
import { sim } from '../stages/common.js';
import { drawFrame, bounds } from '../skeleton.js';
import { buildCards, prepStreams, prepStaging, cartAt, movingRuns, tickAt, LEVELS, f } from './metrics.js';
import { timeline } from './timeline.js';
import { protectionPlan, defaultSettings, MODES } from './protection.js';
import { buildProtectionCard, MODE_NAMES } from './protection_card.js';

const SCENARIOS = [['ordinary', 'Ordinary rise'], ['unsteady', 'Unsteady rise'], ['fall', 'Sideways fall']];
const VARIANTS = [['designed', 'As designed'], ['assist_off', 'Assist mode off'], ['lane_blocked', 'Object in the right lane']];
const VIEW_ORDER = ['wide', 'closeup', 'xray', 'staging', 'explode', 'safety'];
const SPEEDS = [[0.25, '0.25×'], [1, '1×'], [2, '2×']];
// protection shown in the scene: the staged carts (DESIGN, revision 3) or one of two PROPOSALS (not built or tested)
const PROTECTIONS = [['carts', 'Staged carts'], ['airbag', 'Hip airbag belt (proposed)'], ['projectile', 'Projectile launch (proposed)']];
// what-if variants that apply to each protection (the blocked lane is about the carts only)
const VARIANTS_FOR = { carts: ['designed', 'assist_off', 'lane_blocked'], airbag: ['designed', 'assist_off'], projectile: ['designed', 'assist_off'] };
/** JSON outside viewer/data (config/, docs/design/, copied into the published site); null when missing. */
async function getJSON(url) {
  try {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) return null;
    const text = await r.text();
    try { return JSON.parse(text); } catch { return JSON.parse(text.replace(/([:\[,]\s*)(-?Infinity|NaN)(?=\s*[,\]}])/g, '$1null')); }
  } catch { return null; }
}
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Shallow copy of the scenario with a what-if staging run swapped in (robot.staging_variants). */
function withVariant(d, key, cache) {
  if (key === 'designed') return d;
  const v = d.robot && d.robot.staging_variants && d.robot.staging_variants[key];
  if (!v) return d;
  const id = d.scenario + '|' + key;
  if (cache.has(id)) return cache.get(id);
  const staging = { ...v, design: v.design || d.robot.staging.design, design_source: v.design_source || d.robot.staging.design_source };
  const robot = { ...d.robot, staging };
  // the assist_off run was simulated with assist mode off: show that state in every frame
  if (key === 'assist_off') robot.assist_mode = d.robot.assist_mode.map(() => 0);
  const out = { ...d, robot };
  cache.set(id, out);
  return out;
}

export async function render(host) {
  const names = SCENARIOS.map(([k]) => k);
  const [loaded, alt, timing] = await Promise.all([Promise.all(names.map((k) => sim(k))),
    getJSON('../config/design_alternatives.json'), getJSON('../docs/design/r3_timing.json')]);
  const data = Object.fromEntries(names.map((k, i) => [k, loaded[i]]));
  host.replaceChildren();
  if (names.some((k) => !data[k])) {
    host.append(el('div.pending', 'sim_ordinary.json / sim_unsteady.json / sim_fall.json not available: the live simulation cannot run.'));
    return;
  }
  const variantCache = new Map();
  const streams = new Map();
  const S = { scenario: 'fall', variant: 'designed', t: 0, playing: false, speed: 1, visible: true, mostly: true, view: 'wide' };
  // protection mode: kept across scenarios and variants; also in the address (?protect=airbag), never in the hash
  const q = new URLSearchParams(location.search).get('protect');
  S.protection = MODES.includes(q) ? q : 'carts';
  S.set = defaultSettings(alt);
  let d = data.fall, P = null, stg = null, tMin = -1, tMax = 1, plan = null;

  // ------------------------------------------------ layout
  const head = el('div.live-head',
    el('div', el('div.live-kicker', el('span', 'Steady Step · live simulation'), el('span.live-head-badge', badge('SIMULATED'), el('span', 'seeded simulator: an illustration, not a measurement'))),
      el('h2#live-title', 'Watch Steady Step while a person sits, stands, wobbles or falls'),
      el('p.live-lede', 'Pick a scenario, press play or drag the timeline. The scene and every number beside it are read from the simulated scenario files; the step-by-step explanation follows below.')));

  const scenSeg = seg(SCENARIOS, S.scenario, (v) => setScenario(v));
  scenSeg.setAttribute('aria-label', 'Scenario');
  const protSeg = seg(PROTECTIONS, S.protection, (v) => setProtection(v));
  protSeg.setAttribute('aria-label', 'Protection: staged carts (design) or a proposal (bench tests planned)');
  protSeg.classList.add('prot-seg');
  // "(proposed)" is dropped on narrower screens (the overlay chip says PROPOSAL); the full name stays in aria-label
  protSeg.querySelectorAll('button').forEach((b, i) => {
    const label = PROTECTIONS[i][1], short = label.replace(/ \(proposed\)$/, '');
    if (short === label) return;
    b.textContent = '';
    b.setAttribute('aria-label', label);
    b.append(short, el('span.opt', { text: ' (proposed)' }));
  });
  const protBox = el('div.ctl-group', el('span.lbl', 'protection'), protSeg);
  const variantBox = el('div.ctl-group', el('span.lbl', 'what if'));
  let variantSeg = null;
  const viewBox = el('div.ctl-group', el('span.lbl', 'view'));
  const controls = el('div.live-controls',
    el('div.ctl-group', el('span.lbl', 'scenario'), scenSeg), protBox, variantBox, viewBox);

  const stageBox = el('div.live-stage', { 'data-plot': '1', tabindex: '0', role: 'region',
    'aria-label': '3D simulation. Space plays or pauses, left and right arrows step 0.1 seconds, shift for 1 second.' });
  let canvas = el('canvas.scene', { 'aria-hidden': 'true' });
  const assistChip = el('span.assist', { text: 'ASSIST MODE: ON' });
  const levelChip = el('span.chip.lvl0', { text: 'level: None' });
  const cushionChip = el('span.chip.lvl0', { text: 'cushions: docked' });
  const propChip = el('span.chip.prop-chip', { hidden: true });
  const bubble = el('div.prompt-bubble', { role: 'status', 'aria-live': 'polite' });
  const modeTag = el('span.hud.live-mode', { text: 'loading scene…' });
  const scenTag = el('span.hud.live-scen');
  const hud = el('div.hud.live-hud', { 'aria-live': 'off' });
  const bigPlay = el('button.live-bigplay', { type: 'button', 'aria-label': 'Play the simulation', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>' });
  stageBox.append(canvas, el('div.robot-overlay',
    el('div.tl', assistChip, levelChip, cushionChip, propChip, bubble),
    el('div.tr', el('div.plot-badge', { style: { position: 'static' } }, badge('SIMULATED')), modeTag, scenTag),
    el('div.bl', hud)), bigPlay);

  const playBtn = el('button.btn.primary.live-play', { type: 'button', 'aria-label': 'Play', text: 'Play' });
  const back = el('button.btn', { type: 'button', 'aria-label': 'Step back 0.1 seconds', text: '−0.1 s' });
  const fwd = el('button.btn', { type: 'button', 'aria-label': 'Step forward 0.1 seconds', text: '+0.1 s' });
  const speedSeg = seg(SPEEDS, S.speed, (v) => { S.speed = v; });
  speedSeg.setAttribute('aria-label', 'Playback speed');
  const clock = el('output.live-clock', { 'aria-live': 'off' });
  const tl = timeline({ onSeek: (t, src) => { if (src !== 'play') setPlaying(false); seek(t); }, onStep: (dt) => step(dt) });
  const note = el('p.live-note');
  const transport = el('div.live-transport',
    el('div.live-transport-row', playBtn, back, fwd, el('span.lbl', 'speed'), speedSeg, clock, el('span.live-keys', 'Keys: space play / pause · ← → step 0.1 s (shift 1 s)')),
    tl.node, note);

  const side = el('aside.live-side', { 'aria-label': 'Live metrics, synced to the scenario time' });
  const cards = buildCards(side);
  const protCard = buildProtectionCard({ onSettings: (p) => { Object.assign(S.set, p); replan(); sideNow(); dirty(); } });
  side.prepend(protCard.node);
  const mainCol = el('div.live-main', controls, stageBox, transport);
  host.append(head, el('div.live-grid', mainCol, side));

  // ------------------------------------------------ 3D scene (dynamic import) or 2D fallback
  let scene = null;
  try {
    const mod = await import('../scene3d.js');
    scene = await mod.createRobotScene(canvas, { pixelRatio: Math.min(2, window.devicePixelRatio || 1), hud: false });
    if (!scene || typeof scene.render !== 'function') throw new Error('scene API missing');
    modeTag.textContent = '3D scene';
    host.dataset.mode = '3d';
  } catch (e) {
    scene = null;
    modeTag.textContent = '2D fallback view (3D scene not available)';
    host.dataset.mode = '2d';
    console.info('live: scene3d not available, using the 2D fallback:', e && e.message);
  }
  const views = scene && Array.isArray(scene.views) ? VIEW_ORDER.filter((v) => scene.views.includes(v)) : [];
  if (views.length) {
    const vs = seg(views.map((v) => [v, v]), S.view, (v) => { S.view = v; try { scene.setView(v); } catch (e) { console.warn(e); } dirty(); });
    vs.setAttribute('aria-label', 'Camera view');
    viewBox.append(vs);
  } else viewBox.append(el('span.note', 'views need the 3D scene'));

  // ------------------------------------------------ scenario / variant
  function buildVariants() {
    variantBox.querySelectorAll('.seg').forEach((n) => n.remove());
    const V = d && data[S.scenario].robot.staging_variants;
    const allow = VARIANTS_FOR[S.protection] || VARIANTS_FOR.carts;
    const opts = VARIANTS.filter(([k]) => allow.includes(k) && (k === 'designed' || (V && V[k])));
    variantBox.hidden = opts.length < 2;
    if (opts.length < 2) { S.variant = 'designed'; return; }
    if (!opts.some(([k]) => k === S.variant)) S.variant = 'designed';
    variantSeg = seg(opts, S.variant, (v) => setVariant(v));
    variantSeg.setAttribute('aria-label', 'What-if variant of the cushion staging');
    variantBox.append(variantSeg);
  }
  function markersFor(dd) {
    const ev = (dd.robot.staging && dd.robot.staging.events) || {}, T = dd.truth || {}, R = dd.robot;
    const carts = S.protection === 'carts';
    const PC = { bag_start: C.amber, bag_full: C.mint, launch: C.coral, land: C.amber, settled: C.mint };
    // the plan's first event carries one label naming all of them; the later ones are ticks at the track
    const evs = !carts && plan && plan.status === 'ok' ? plan.events : [];
    const extra = evs.map((e, i) => [e.key, e.t, i ? e.label : evs.map((x) => x.label).join(' → '), PC[e.key] || C.amber, i > 0]);
    return [
      ['carts_start', ev.start_s, 'carts start', C.mint],
      ['staged', ev.staged_s, 'staged', C.slate],
      ['rise', T.rise_start, 'rise starts', C.blue],
      ['onset', T.onset_mark, 'onset mark', C.violet],
      ['cue', dd.risk.cue_s, 'Alert cue', C.amber],
      ['trigger', R.trigger && R.trigger.trigger_s, 'pre-impact trigger', C.coral],
      ['impact', T.impact_mark, 'impact mark', C.text],
      ['caregiver', R.fall_detected_s, 'fall detected: caregiver', C.violet],
      ['retract', ev.retract_start_s, 'carts return', C.muted],
      ...extra,
    ].filter(([key, t]) => fin(t) && t >= tMin && t <= tMax && (carts || !['carts_start', 'staged', 'retract'].includes(key)))
      .map(([key, t, label, color, minor]) => ({ key, t, label, color, minor: !!minor, preferLeft: PC[key] !== undefined }));
  }
  function bandsFor(dd) {
    const out = [];
    if (tMin < 0) out.push({ t0: tMin, t1: Math.min(0, tMax), cls: 'pre', title: 'before the recording: person seated' });
    if (S.protection === 'carts') for (const [a, b] of movingRuns(stg)) out.push({ t0: a, t1: b, cls: 'move', title: 'carts moving' });
    else if (plan && plan.status === 'ok' && fin(plan.startS) && fin(plan.readyS)) {
      out.push({ t0: plan.startS, t1: Math.max(plan.readyS, plan.startS + 0.02), cls: 'prot' + (plan.inTime === false ? '.late' : ''), title: S.protection === 'airbag' ? 'airbag inflating (proposal)' : 'cushion launched to settled (proposal)' });
    }
    const R = dd.risk;
    for (let i = 0; i < R.t.length; i++) {
      const L = R.level[i];
      if (!(L > 0)) continue;
      out.push({ t0: R.t[i], t1: i + 1 < R.t.length ? R.t[i + 1] : tMax, cls: 'lvl' + L, title: 'risk level ' + LEVELS[L] });
    }
    return out;
  }
  function apply() {
    const base = data[S.scenario];
    if (!(VARIANTS_FOR[S.protection] || []).includes(S.variant)) S.variant = 'designed';
    d = withVariant(base, S.variant, variantCache);
    if (!streams.has(S.scenario)) streams.set(S.scenario, prepStreams(base));
    P = streams.get(S.scenario);
    stg = prepStaging(d.robot.staging);
    const st = d.robot.staging;
    tMin = Math.min(0, st && st.t && st.t.length ? st.t[0] : 0);
    tMax = Math.max(fin(d.duration_s) ? d.duration_s : 0, st && st.t && st.t.length ? st.t[st.t.length - 1] : 0);
    tl.setRange(tMin, tMax);
    const v = d.robot.staging && d.robot.staging.note;
    note.textContent = S.protection !== 'carts'
      ? `${S.protection === 'airbag' ? 'Proposed hip airbag belt: the waist belt runs the trigger and inflates bags over both hips, linked to the robot over Bluetooth LE. Bench tests planned.' : 'Proposed projectile launch: the robot fires the folded cushion to the predicted landing point. Best-case simulation; bench tests planned, never toward a person.'} Timing SIMULATED with PLACEHOLDER inputs: try the sliders in the Protection card.${S.variant === 'assist_off' ? ' What-if: assist mode off, so nothing deploys.' : ''}`
      : S.variant !== 'designed' && v
        ? `What-if (SIMULATED, same rules, different input): ${v}. Only the cart staging was re-simulated; the score, trigger and caregiver message are those of the base fall.${S.variant === 'assist_off' ? ' The assist-mode flag is shown OFF for this run.' : ''}`
        : `Revision 3 as designed: the carts stage the cushions while the person is seated (seen seated ${f(st && st.rules && st.rules.seat_confirm_s, 0, 's')}, lanes clear) and nothing moves from the rise on.`;
    scenTag.textContent = SCENARIOS.find(([k]) => k === S.scenario)[1] + (S.variant !== 'designed' ? ' · ' + VARIANTS.find(([k]) => k === S.variant)[1].toLowerCase() : '');
    host.dataset.scenario = S.scenario; host.dataset.variant = S.variant;
    fb.b = bounds(d.cam.kp);
    if (scene) {
      try { scene.load(d); scene.setView(S.view); } catch (e) { console.warn('live: scene3d load failed, switching to 2D', e); scene = null; modeTag.textContent = '2D fallback view'; host.dataset.mode = '2d'; }
    }
    replan();
    S.t = Math.min(tMax, Math.max(tMin, S.t));
    sideNow();
    dirty();
  }
  function setScenario(v) { S.scenario = v; buildVariants(); apply(); }
  function setVariant(v) { S.variant = v; apply(); }
  // the protection plan for the current scenario, mode and settings -> scene, card and timeline (re-seeks the current time)
  function replan() {
    plan = protectionPlan({ mode: S.protection, d, alt, timing, settings: S.set });
    if (scene && typeof scene.setProtection === 'function') { try { scene.setProtection(plan); } catch (e) { console.warn('live: setProtection failed', e); } }
    protCard.setPlan(plan, { alt, settings: S.set, d });
    tl.setBands(bandsFor(d));
    tl.setMarkers(markersFor(d));
    host.dataset.protection = S.protection;
    const prop = S.protection !== 'carts';
    propChip.hidden = !prop;
    propChip.textContent = S.protection === 'airbag' ? 'PROPOSED · bench tests planned' : 'PROPOSED · best case · bench tests planned';
  }
  function setProtection(v) {
    S.protection = MODES.includes(v) ? v : 'carts';
    try {
      const u = new URL(location.href);
      if (S.protection === 'carts') u.searchParams.delete('protect'); else u.searchParams.set('protect', S.protection);
      history.replaceState(history.state, '', u);
    } catch (e) { /* address not writable (file://): the state alone keeps the mode */ }
    buildVariants();
    apply();
  }

  // ------------------------------------------------ painting
  const fb = { b: null };
  const size = { w: 0, h: 0 };
  function drawFallback(t) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    let g = canvas.getContext('2d');
    if (!g) {
      const fresh = el('canvas.scene', { 'aria-hidden': 'true' });
      canvas.replaceWith(fresh); canvas = fresh; g = fresh.getContext('2d');
    }
    if (canvas.width !== Math.round(size.w * dpr)) { canvas.width = Math.round(size.w * dpr); canvas.height = Math.round(size.h * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, size.w, size.h);
    const cam = d.cam, i = Math.max(0, Math.min(cam.kp.length - 1, Math.round((t - cam.t0) * cam.rate_hz)));
    const pw = Math.min(size.w * 0.7, size.h * 1.1);
    g.save(); g.translate((size.w - pw) / 2, 0);
    drawFrame(g, pw, size.h - 60, cam.kp[i], cam.conf[i], cam.bones, 'front', fb.b);
    g.restore();
  }
  function renderScene() {
    if (!size.w) return;
    if (scene) {
      try { scene.setTime(S.t); scene.render(); return; } catch (e) { console.warn('live: scene3d render failed, switching to 2D', e); scene = null; modeTag.textContent = '2D fallback view'; host.dataset.mode = '2d'; }
    }
    drawFallback(S.t);
  }
  function overlay(t) {
    const R = d.risk, i = tickAt(R.t, t), k = Math.max(0, i);
    const L = i >= 0 ? R.level[i] : 0;
    const on = d.robot.assist_mode[k] === 1;
    assistChip.className = 'assist' + (on ? '' : ' off');
    assistChip.textContent = 'ASSIST MODE: ' + (on ? 'ON' : 'OFF');
    levelChip.className = 'chip lvl' + L;
    levelChip.textContent = 'level: ' + (LEVELS[L] || 'None');
    // cushion summary from the two carts
    const cs = S.protection === 'carts' ? ['left', 'right'].map((s) => cartAt(stg, s, t)).filter(Boolean) : [];
    let txt = 'cushions: n/a', cls = 'lvl0';
    if (S.protection !== 'carts') [txt, cls] = protChip(t);
    else if (cs.length) {
      if (cs.some((c) => c.held)) { txt = 'cushions: waiting (lane not clear)'; cls = 'lvl2'; }
      else if (cs.some((c) => c.moving)) { txt = cs.some((c) => c.phase === 'returning') ? 'cushions: putting away' : 'cushions: getting ready'; cls = 'lvl2'; }
      else if (cs.every((c) => c.phase === 'staged')) { txt = 'cushions: in place'; cls = 'ok'; }
      else if (cs.every((c) => c.phase === 'docked')) { txt = 'cushions: docked' + (on ? '' : ' (assist mode off)'); }
      else txt = 'cushions: ' + cs.map((c, j) => `${j ? 'right' : 'left'} ${c.phase}`).join(' · ');
    }
    cushionChip.className = 'chip ' + cls; cushionChip.textContent = txt;
    const prompt = L >= 2 && d.robot.prompt ? d.robot.prompt : null;
    bubble.classList.toggle('show', !!prompt);
    const bt = prompt ? `Robot: “${prompt}”` : '';
    if (bubble.textContent !== bt) bubble.textContent = bt;
    const T = d.robot.trigger || {};
    const parts = [el('span', 't = ', el('b', { text: f(t, 1, 's') }))];
    if (t < 0) parts.push(el('span', ' · ', el('b', { text: 'seated, before the recording starts' })));
    const v = d.robot.base_speed_mps[k];
    parts.push(el('span', ' · base ', el('b', { text: fin(v) ? (v === 0 ? `parked (${f(v, 2, 'm/s')})` : f(v, 2, 'm/s')) : '—' })),
      el('span', ' · arm ', el('b', { text: String(d.robot.arm || '—').split(' (')[0] })));
    const ci = Math.round((t - P.cam.t0) * P.cam.rate);
    if (ci >= 0 && ci < P.cam.hips.length && !P.cam.hips[ci]) parts.push(el('span', ' · ', el('b', { text: 'Camera: hips not visible', style: { color: C.amber } })));
    const trigTxt = S.protection === 'airbag' ? `side ${T.side || '—'}, belt inflates the hip airbags (proposal)`
      : S.protection === 'projectile' ? `side ${T.side || '—'}, cushion launched (proposal, best case)` : `spoken cue, side ${T.side || '—'} logged`;
    if (fin(T.trigger_s) && t >= T.trigger_s) parts.push(el('span', ' · trigger: ', el('b', { text: plan && plan.status === 'assist-off' && S.protection !== 'carts' ? 'assist mode off, nothing deploys' : trigTxt, style: { color: C.coral } })));
    if (fin(d.robot.fall_detected_s) && t >= d.robot.fall_detected_s) parts.push(el('span', ' · ', el('b', { text: 'caregiver notified (time + check-in only)' })));
    hud.replaceChildren(...parts);
    clock.textContent = `t = ${f(t, 2, 's')}${t < 0 ? ' (before the recording)' : ''}`;
    tl.set(t);
    host.dataset.t = t.toFixed(3);
  }
  function sideNow() {
    overlay(S.t);
    cards.update(S.t, { d, P, stg, plan });
    protCard.update(S.t);
  }
  // overlay chip text for the proposal modes: [text, class]
  function protChip(t) {
    const p = plan;
    if (!p) return ['protection: n/a', 'lvl0'];
    const name = S.protection === 'airbag' ? 'airbags' : 'cushion';
    if (p.status === 'no-trigger') return [`${name}: no trigger, nothing deploys`, 'lvl0'];
    if (p.status === 'assist-off') return [`${name}: disarmed (assist mode off)`, 'lvl0'];
    if (p.status !== 'ok') return [`${name}: TBD`, 'lvl0'];
    const late = p.inTime === false;
    if (S.protection === 'airbag') {
      const B = p.airbag;
      if (t < B.startS) return ['airbags: folded on the belt', 'lvl0'];
      if (t < B.fullS) return [`airbags: inflating ${Math.round(((t - B.startS) / (B.fullS - B.startS)) * 100)}%`, 'lvl2'];
      return [late ? 'airbags: inflated (this setting needs a faster inflation)' : 'airbags: inflated before the impact mark', late ? 'lvl2' : 'ok'];
    }
    const Pp = p.projectile;
    if (t < Pp.launchS) return ['cushion: loaded in the launcher', 'lvl0'];
    if (t < Pp.landS) return ['cushion: in flight', 'lvl2'];
    if (t < Pp.settledS) return ['cushion: landed, settling', 'lvl2'];
    return [late ? 'cushion: in place (this setting needs a faster flight)' : 'cushion: in place before the impact mark', late ? 'lvl2' : 'ok'];
  }

  // ------------------------------------------------ loop: scene at display rate, sidebar ~15 Hz
  let raf = 0, last = 0, lastSide = 0, needRender = true;
  function dirty() { needRender = true; kick(); }
  function kick() { if (!raf && S.visible) raf = requestAnimationFrame(frame); }
  function frame(now) {
    raf = 0;
    if (S.playing) {
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
      last = now;
      S.t += dt * S.speed;
      if (S.t >= tMax) { S.t = tMax; setPlaying(false); sideNow(); }
      needRender = true;
      if (now - lastSide > 66) { lastSide = now; sideNow(); }
    }
    if (needRender) { needRender = false; renderScene(); }
    if (S.playing && S.visible) raf = requestAnimationFrame(frame);
  }
  function setPlaying(on) {
    if (on && S.t >= tMax - 1e-6) S.t = tMin;
    S.playing = on; last = 0;
    playBtn.textContent = on ? 'Pause' : S.t >= tMax - 1e-6 ? 'Replay' : 'Play';
    playBtn.setAttribute('aria-label', on ? 'Pause' : 'Play');
    if (on) S.touched = true;
    bigPlay.hidden = on || S.touched;
    host.dataset.playing = on ? '1' : '0';
    if (on) kick();
  }
  function seek(t) {
    if (!S.touched) { S.touched = true; bigPlay.hidden = true; }
    S.t = Math.min(tMax, Math.max(tMin, t));
    sideNow();
    dirty();
  }
  function step(dt) { setPlaying(false); seek(Math.round((S.t + dt) * 100) / 100); }

  playBtn.addEventListener('click', () => setPlaying(!S.playing));
  bigPlay.addEventListener('click', () => { setPlaying(true); stageBox.focus({ preventScroll: true }); });
  back.addEventListener('click', () => step(-0.1));
  fwd.addEventListener('click', () => step(0.1));

  // keyboard: inside the live section (not on a button, input or the range, which handle their own keys)
  const handleKey = (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return false;
    if (e.key === ' ' || e.key === 'Spacebar') { setPlaying(!S.playing); return true; }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { step((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 0.1)); return true; }
    if (e.key === 'Home') { setPlaying(false); seek(tMin); return true; }
    if (e.key === 'End') { setPlaying(false); seek(tMax); return true; }
    return false;
  };
  host.addEventListener('keydown', (e) => {
    const tg = e.target, tag = tg.tagName;
    if (tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'INPUT' && tg.type !== 'range') return;
    // buttons keep space / enter for clicking; arrows, Home and End still drive the timeline
    if (tag === 'BUTTON' && (e.key === ' ' || e.key === 'Spacebar' || e.key === 'Enter')) return;
    if (tag === 'INPUT' && e.key !== ' ' && e.key !== 'Spacebar') return;
    if (handleKey(e)) e.preventDefault();
  });
  // with nothing focused and the simulation mostly on screen, the same keys drive it
  document.addEventListener('keydown', (e) => {
    if (document.activeElement && document.activeElement !== document.body) return;
    if (!S.mostly || document.querySelector('dialog[open]')) return;
    if (handleKey(e)) e.preventDefault();
  });

  // pause rendering while the simulation is off screen
  new IntersectionObserver((es) => {
    const en = es[es.length - 1];
    S.visible = en.isIntersecting; S.mostly = en.intersectionRatio >= 0.4;
    if (S.visible) { last = 0; needRender = true; kick(); }
  }, { threshold: [0, 0.4] }).observe(stageBox);
  new ResizeObserver(() => {
    const r = stageBox.getBoundingClientRect();
    size.w = Math.round(r.width); size.h = Math.round(r.height);
    if (scene) { try { scene.resize(size.w, size.h); } catch (e) { console.warn(e); } }
    sideNow();
    dirty();
  }).observe(stageBox);

  buildVariants();
  S.t = -Infinity; // start at the beginning of the staging
  apply();
  S.t = tMin;
  sideNow();
  setPlaying(!reduced());
  host.dataset.ready = '1';
}
