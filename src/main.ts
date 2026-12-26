import * as THREE from 'three';
import './style.css';
import { World } from './world';
import { Flight, type ControlMode } from './flight';
import { Aircraft, AIRCRAFT, COLORS } from './aircraft';
import { CameraRig, type CamMode } from './camera';
import { Input } from './input';
import { Audio } from './audio';
import { comfortAltitude } from './world';

// ------------------------------------------------------------------ settings
interface Settings {
  plane: number; colors: Record<string, number>; mode: ControlMode; camera: CamMode; sensitivity: number; invert: boolean;
  smoke: boolean; rainbowSmoke: boolean; reduced: boolean; quality: 'auto' | 0 | 1 | 2; touchPad: 'auto' | 'on' | 'off';
  vEngine: number; vWind: number; vMusic: number;
}
const DEFAULTS: Settings = {
  plane: 0, colors: {}, mode: 'easy', camera: 'chase', sensitivity: 1, invert: false, smoke: true, rainbowSmoke: true, reduced: false,
  quality: 'auto', touchPad: 'auto', vEngine: 0.6, vWind: 0.5, vMusic: 0.5,
};
const S: Settings = (() => {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('endless-sky') || '{}') }; } catch { return { ...DEFAULTS }; }
})();
const save = () => { try { localStorage.setItem('endless-sky', JSON.stringify(S)); } catch { /* private mode */ } };

// ------------------------------------------------------------------ renderer
const canvas = document.getElementById('game') as HTMLCanvasElement;
const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const world = new World(renderer);
const rig = new CameraRig(innerWidth / innerHeight);
const flight = new Flight();
const input = new Input();
const audio = new Audio();
audio.vol = { engine: S.vEngine, wind: S.vWind, music: S.vMusic };
input.sensitivity = S.sensitivity; input.invert = S.invert;
flight.mode = S.mode;
world.reducedMotion = rig.reducedMotion = S.reduced;
document.body.classList.toggle('reduced', S.reduced);

let quality = S.quality === 'auto' ? (isTouch ? 1 : 2) : S.quality;
function applyQuality() {
  const dpr = window.devicePixelRatio || 1;
  let pr = quality >= 2 ? Math.min(dpr, 2) : quality === 1 ? Math.min(dpr, 1.5) : 1;
  // keep total pixels reasonable on big Retina screens
  const maxPixels = quality >= 2 ? 4.2e6 : quality === 1 ? 2.6e6 : 1.4e6;
  while (pr > 1 && innerWidth * innerHeight * pr * pr > maxPixels) pr -= 0.25;
  renderer.setPixelRatio(pr);
  renderer.setSize(innerWidth, innerHeight, false);
  world.setQuality(quality);
}
applyQuality();
addEventListener('resize', () => { rig.cam.aspect = innerWidth / innerHeight; rig.cam.updateProjectionMatrix(); applyQuality(); updateRotateHint(); });

// ------------------------------------------------------------------ aircraft
let plane: Aircraft;
function colorFor(i: number) { return S.colors[AIRCRAFT[i].id] ?? AIRCRAFT[i].color; }
function setPlane(i: number) {
  S.plane = i; save();
  if (plane) { world.scene.remove(plane.object); plane.dispose(); }
  plane = new Aircraft(AIRCRAFT[i], colorFor(i));
  world.scene.add(plane.object);
  flight.setAircraft(AIRCRAFT[i]);
  audio.setEngine(AIRCRAFT[i].engine, AIRCRAFT[i].pitch);
  rig.snap();
}

// start over the tropical islands, at a comfortable height
flight.x = 0; flight.z = 0; flight.yaw = 0.4;
flight.y = flight.targetAlt = comfortAltitude(0, 0) + 20;
setPlane(Math.min(S.plane, AIRCRAFT.length - 1));
world.chunks.warm(flight.x, flight.z);

// ------------------------------------------------------------------ thumbnails
function makeThumbs(): string[] {
  const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  r.setSize(220, 220); r.outputColorSpace = THREE.SRGBColorSpace; r.toneMapping = THREE.ACESFilmicToneMapping;
  const sc = new THREE.Scene();
  sc.add(new THREE.HemisphereLight(0xffffff, 0x88aacc, 2.2));
  const d = new THREE.DirectionalLight(0xffffff, 2.5); d.position.set(5, 8, 6); sc.add(d);
  const cam = new THREE.PerspectiveCamera(32, 1, 0.1, 200);
  const urls: string[] = [];
  AIRCRAFT.forEach((def, i) => {
    const a = new Aircraft(def, colorFor(i));
    a.object.rotation.set(-0.25, 2.35, 0.25, 'YXZ');
    sc.add(a.object);
    const box = new THREE.Box3().setFromObject(a.object);
    const size = box.getSize(new THREE.Vector3()).length();
    const ctr = box.getCenter(new THREE.Vector3());
    cam.position.set(ctr.x, ctr.y + size * 0.35, ctr.z + size * 1.55); cam.lookAt(ctr);
    r.render(sc, cam);
    urls.push(r.domElement.toDataURL('image/png'));
    sc.remove(a.object); a.dispose();
  });
  r.dispose(); r.forceContextLoss();
  return urls;
}
let thumbs = makeThumbs();

// ------------------------------------------------------------------ UI
const ui = document.getElementById('ui')!;
const h = (html: string) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild as HTMLElement; };
const playSvg = '<svg viewBox="0 0 100 100"><path d="M20 10 L88 50 L20 90 Z" fill="#fff" stroke="#fff" stroke-width="10" stroke-linejoin="round"/></svg>';

const title = h(`<div id="title"><h1>Endless Sky</h1><button id="play" aria-label="Play">${playSvg}</button><div class="planes"></div><div class="colors"></div></div>`);
const rotateHint = h(`<div id="rotate" class="hidden"><div>📱</div></div>`);
const hud = h(`<div id="hud" class="hidden">
  <div id="stars">⭐ 0</div>
  <div class="topbar">
    <button class="small round" id="bCam" aria-label="Camera">🎥</button>
    <button class="small round" id="bSmoke" aria-label="Smoke">💨</button>
    <button class="small round" id="bPlane" aria-label="Planes">✈️</button>
    <button class="small round" id="bSet" aria-label="Settings">⚙️</button>
  </div>
  <button class="small round hidden" id="recal" aria-label="Recalibrate">🎯</button>
  <div class="pad hidden" id="pad">
    <span></span><button class="arrow" id="aUp">▲</button><span></span>
    <button class="arrow" id="aL">◀</button><button class="arrow" id="aDn">▼</button><button class="arrow" id="aR">▶</button>
  </div>
  <button class="round" id="trick" aria-label="Trick">🌀</button>
  <button class="round" id="turbo" aria-label="Turbo">🚀</button>
</div>`);
ui.append(hud, title, rotateHint);
const $ = (id: string) => document.getElementById(id)!;

function tap(el: HTMLElement, fn: () => void) {
  el.addEventListener('pointerdown', (e) => { e.preventDefault(); audio.tap(); fn(); });
}

function fillPicker(root: HTMLElement) {
  const planes = root.querySelector('.planes') as HTMLElement, colors = root.querySelector('.colors') as HTMLElement;
  planes.innerHTML = ''; colors.innerHTML = '';
  AIRCRAFT.forEach((def, i) => {
    const b = h(`<button class="plane${i === S.plane ? ' sel' : ''}" aria-label="${def.name}"><img src="${thumbs[i]}" alt=""></button>`);
    tap(b, () => { if (i !== S.plane) { setPlane(i); sparkleAtPlane(); } refreshPickers(); });
    planes.append(b);
  });
  const cur = colorFor(S.plane);
  COLORS.forEach((c) => {
    const b = h(`<button class="swatch${c === cur ? ' sel' : ''}" style="background:#${c.toString(16).padStart(6, '0')}" aria-label="colour"></button>`);
    tap(b, () => {
      S.colors[AIRCRAFT[S.plane].id] = c; save(); plane.setColor(c);
      thumbs = makeThumbs(); refreshPickers();
    });
    colors.append(b);
  });
}
const pickers: HTMLElement[] = [title];
function refreshPickers() { pickers.forEach(fillPicker); }
fillPicker(title);

function updateRotateHint() {
  rotateHint.classList.toggle('hidden', !(isTouch && innerHeight > innerWidth && !title.classList.contains('hidden')));
}
updateRotateHint();

let playing = false;
tap($('play'), async () => {
  if (playing) return;
  playing = true;
  audio.start();
  audio.setEngine(AIRCRAFT[S.plane].engine, AIRCRAFT[S.plane].pitch);
  await input.requestGyro();
  title.classList.add('hidden'); rotateHint.classList.add('hidden');
  hud.classList.remove('hidden');
  rig.mode = S.camera; rig.snap();
  try { await (document.documentElement as HTMLElement & { requestFullscreen?: () => Promise<void> }).requestFullscreen?.(); } catch { /* iPad Safari: not supported, fine */ }
});

// turbo: hold to boost, or a quick tap for a little burst
let turboHeld = false, turboBurst = 0, turboDown = 0;
const turboBtn = $('turbo');
turboBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); turboHeld = true; turboDown = performance.now(); try { turboBtn.setPointerCapture(e.pointerId); } catch { /* ok */ } });
const turboUp = () => { if (!turboHeld) return; turboHeld = false; if (performance.now() - turboDown < 280) turboBurst = 4; };
turboBtn.addEventListener('pointerup', turboUp); turboBtn.addEventListener('pointercancel', turboUp);

const trick = () => { if (flight.trick < 0) { flight.startTrick(); audio.whoosh(); } };
tap($('trick'), trick);
input.onTrick = trick;
const CAMS: CamMode[] = ['chase', 'cockpit', 'cinematic'];
const nextCam = () => { S.camera = CAMS[(CAMS.indexOf(S.camera) + 1) % 3]; rig.mode = S.camera; rig.snap(); save(); };
tap($('bCam'), nextCam);
input.onCamera = nextCam;
const smokeBtn = $('bSmoke');
const refreshSmoke = () => smokeBtn.classList.toggle('off', !S.smoke);
tap(smokeBtn, () => { S.smoke = !S.smoke; save(); refreshSmoke(); });
refreshSmoke();
tap($('recal'), () => input.recalibrate());

function bindArrow(id: string, set: (on: boolean) => void) {
  const el = $(id);
  el.addEventListener('pointerdown', (e) => { e.preventDefault(); el.classList.add('on'); set(true); try { el.setPointerCapture(e.pointerId); } catch { /* ok */ } });
  const off = () => { el.classList.remove('on'); set(false); };
  el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off);
}
const touch = { l: false, r: false, u: false, d: false };
bindArrow('aL', (v) => (touch.l = v)); bindArrow('aR', (v) => (touch.r = v));
bindArrow('aUp', (v) => (touch.u = v)); bindArrow('aDn', (v) => (touch.d = v));

// plane picker overlay (flying continues underneath)
tap($('bPlane'), () => {
  const ov = h(`<div class="overlay"><div class="panel" style="text-align:center"><button class="close">✕</button><h2>✈️</h2><div class="planes"></div><div style="height:2vmin"></div><div class="colors"></div></div></div>`);
  ui.append(ov); pickers.push(ov); fillPicker(ov);
  tap(ov.querySelector('.close') as HTMLElement, () => { ov.remove(); pickers.splice(pickers.indexOf(ov), 1); });
});

// parent settings
{
  const b = $('bSet'); let timer = 0;
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.style.transition = 'transform .8s'; b.style.transform = 'scale(1.25)'; timer = window.setTimeout(() => { audio.tap(); openSettings(); reset(); }, 800); });
  const reset = () => { clearTimeout(timer); b.style.transform = ''; };
  b.addEventListener('pointerup', reset); b.addEventListener('pointerleave', reset); b.addEventListener('pointercancel', reset);
}
function openSettings() {
  const seg = (key: string, opts: [string, string][], cur: string) =>
    `<div class="seg" data-key="${key}">${opts.map(([v, l]) => `<button data-v="${v}" class="${v === cur ? 'sel' : ''}">${l}</button>`).join('')}</div>`;
  const ov = h(`<div class="overlay"><div class="panel"><button class="close">✕</button><h2>⚙️ Settings</h2>
    <div class="row"><span>Controls</span>${seg('mode', [['easy', '😊 Super Easy'], ['free', '🕊️ Free Flight']], S.mode)}</div>
    <div class="row"><span>Camera</span>${seg('camera', [['chase', '🛩️ Chase'], ['cockpit', '👀 Cockpit'], ['cinematic', '🎬 Cinema']], S.camera)}</div>
    <div class="row"><span>Tilt sensitivity</span><input type="range" min="0.5" max="2" step="0.05" value="${S.sensitivity}" data-k="sensitivity"></div>
    <div class="row"><span>Tilt check</span><div id="tiltbar"><div id="tiltdot"></div></div><button class="small round" id="sRecal" style="position:static">🎯</button></div>
    <div class="row"><span>Flip tilt</span>${seg('invert', [['0', 'Normal'], ['1', 'Flipped']], S.invert ? '1' : '0')}</div>
    <div class="row"><span>Touch arrows</span>${seg('touchPad', [['auto', 'Auto'], ['on', 'Always'], ['off', 'Never']], S.touchPad)}</div>
    <div class="row"><span>🔊 Engine</span><input type="range" min="0" max="1" step="0.05" value="${S.vEngine}" data-k="vEngine"></div>
    <div class="row"><span>🌬️ Wind &amp; sparkles</span><input type="range" min="0" max="1" step="0.05" value="${S.vWind}" data-k="vWind"></div>
    <div class="row"><span>🎵 Music</span><input type="range" min="0" max="1" step="0.05" value="${S.vMusic}" data-k="vMusic"></div>
    <div class="row"><span>Smoke colours</span>${seg('rainbowSmoke', [['1', '🌈 Rainbow'], ['0', '🎨 Plane colour']], S.rainbowSmoke ? '1' : '0')}</div>
    <div class="row"><span>Reduced motion</span>${seg('reduced', [['0', 'Off'], ['1', 'On']], S.reduced ? '1' : '0')}</div>
    <div class="row"><span>Graphics</span>${seg('quality', [['auto', 'Auto'], ['0', 'Low'], ['1', 'Medium'], ['2', 'High']], String(S.quality))}</div>
    <div class="note">Endless Sky · no ads, no accounts, no tracking · works offline. Credits: see CREDITS.txt</div>
  </div></div>`);
  ui.append(ov);
  tap(ov.querySelector('.close') as HTMLElement, () => { ov.remove(); clearInterval(tiltTimer); });
  tap(ov.querySelector('#sRecal') as HTMLElement, () => input.recalibrate());
  ov.querySelectorAll('.seg').forEach((sg) => {
    sg.querySelectorAll('button').forEach((b) => tap(b as HTMLElement, () => {
      sg.querySelectorAll('button').forEach((x) => x.classList.remove('sel')); b.classList.add('sel');
      const k = (sg as HTMLElement).dataset.key!, v = (b as HTMLElement).dataset.v!;
      if (k === 'mode') { S.mode = v as ControlMode; flight.mode = S.mode; flight.targetAlt = flight.y; }
      if (k === 'camera') { S.camera = v as CamMode; if (playing) { rig.mode = S.camera; rig.snap(); } }
      if (k === 'invert') { S.invert = v === '1'; input.invert = S.invert; }
      if (k === 'touchPad') S.touchPad = v as Settings['touchPad'];
      if (k === 'rainbowSmoke') S.rainbowSmoke = v === '1';
      if (k === 'reduced') { S.reduced = v === '1'; world.reducedMotion = rig.reducedMotion = S.reduced; document.body.classList.toggle('reduced', S.reduced); }
      if (k === 'quality') { S.quality = v === 'auto' ? 'auto' : (Number(v) as 0 | 1 | 2); if (S.quality !== 'auto') quality = S.quality; applyQuality(); }
      save();
    }));
  });
  ov.querySelectorAll('input[type=range]').forEach((el) => el.addEventListener('input', () => {
    const inp = el as HTMLInputElement, k = inp.dataset.k as 'sensitivity' | 'vEngine' | 'vWind' | 'vMusic';
    S[k] = Number(inp.value);
    input.sensitivity = S.sensitivity;
    audio.vol = { engine: S.vEngine, wind: S.vWind, music: S.vMusic }; audio.applyVolumes();
    save();
  }));
  const dot = ov.querySelector('#tiltdot') as HTMLElement;
  const tiltTimer = setInterval(() => { dot.style.left = `${93 + input.steer * 93}px`; }, 50);
}

// block page zoom / scroll gestures on iOS
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('touchmove', (e) => { if (!(e.target as HTMLElement).closest('.panel')) e.preventDefault(); }, { passive: false });
document.addEventListener('dblclick', (e) => e.preventDefault());

// ------------------------------------------------------------------ effects
const tmpC = new THREE.Color(), tmpV = new THREE.Vector3();
let smokeAcc = 0, hue = 0;
function emitSmoke(dt: number) {
  const pts = plane.built.smoke;
  smokeAcc += dt * (S.reduced ? 22 : 38);
  plane.object.updateMatrixWorld();
  while (smokeAcc >= 1) {
    smokeAcc -= 1;
    hue = (hue + 0.012) % 1;
    pts.forEach((p, k) => {
      tmpV.copy(p).applyMatrix4(plane.built.root.matrixWorld);
      if (S.rainbowSmoke) tmpC.setHSL((hue + k * 0.15) % 1, 0.85, 0.68); else tmpC.copy(plane.mats.primary.color).lerp(new THREE.Color(0xffffff), 0.35);
      world.smoke.emit(tmpV.x, tmpV.y, tmpV.z, (Math.random() - 0.5) * 2, (Math.random() - 0.2) * 2, (Math.random() - 0.5) * 2, tmpC, 0.55, 1.6, 4.5, S.reduced ? 2.2 : 3.2);
    });
  }
}
function sparkleAtPlane() {
  for (let i = 0; i < 60; i++) {
    tmpC.setHSL(Math.random(), 0.9, 0.7);
    const a = Math.random() * 6.28, b = Math.random() * 3.14, s = 8 + Math.random() * 12;
    world.sparkle.emit(flight.x, flight.y, flight.z, Math.sin(b) * Math.cos(a) * s, Math.cos(b) * s, Math.sin(b) * Math.sin(a) * s, tmpC, 0.9, 2.5, 1, 1.5);
  }
}
const starsEl = $('stars');
world.onRing = (n) => {
  audio.chime(n);
  starsEl.textContent = `⭐ ${n}`;
  starsEl.classList.remove('bump'); void starsEl.offsetWidth; starsEl.classList.add('bump');
};

// ------------------------------------------------------------------ loop
const clock = new THREE.Clock();
let frameTimes: number[] = [], qualityTimer = 0, upgrades = 0, lastSteer = 0;
const planePos = new THREE.Vector3();

function frame() {
  const dt = Math.min(clock.getDelta(), 1 / 15);
  input.update(dt);
  input.touchSteer = (touch.r ? 1 : 0) - (touch.l ? 1 : 0);
  input.touchPitch = (touch.u ? 1 : 0) - (touch.d ? 1 : 0);
  if (turboBurst > 0) turboBurst -= dt;
  const turbo = playing && (turboHeld || turboBurst > 0 || input.keyTurbo);
  turboBtn.classList.toggle('on', turbo);

  // on the title screen the plane flies itself gently
  const steer = playing ? input.steer : Math.sin(clock.elapsedTime * 0.15) * 0.25;
  const pitchIn = playing ? input.pitch : 0;
  flight.update(dt, steer, pitchIn, turbo, world.spheres, world.ringAhead(planePos.set(flight.x, flight.y, flight.z), flight.fx, flight.fz));

  plane.object.position.set(flight.x, flight.y, flight.z);
  plane.object.rotation.set(-flight.pitch, flight.yaw, flight.bank + flight.trickRoll, 'YXZ');
  lastSteer += (steer - lastSteer) * 0.2;
  plane.animate(dt, lastSteer, flight.mode === 'free' ? pitchIn : flight.pitch * 1.5, lastSteer, 1 + flight.turbo);
  plane.mats.glass.visible = !(playing && rig.mode === 'cockpit');

  if (!playing) rig.mode = 'cinematic';
  rig.update(dt, flight, plane.object, plane.built.cockpit, plane.def.scale);
  world.update(dt, planePos.set(flight.x, flight.y, flight.z), flight.fx, flight.fz, rig.cam);
  if (S.smoke && playing) emitSmoke(dt);
  audio.update(dt, flight.speed, flight.turbo, S.vMusic > 0.01);

  // HUD visibility
  if (playing) {
    const showPad = S.touchPad === 'on' || (S.touchPad === 'auto' && !input.gyroActive);
    $('pad').classList.toggle('hidden', !showPad);
    $('aUp').style.visibility = $('aDn').style.visibility = S.mode === 'free' ? 'visible' : 'hidden';
    $('recal').classList.toggle('hidden', !input.gyroActive);
  }

  renderer.render(world.scene, rig.cam);

  // adaptive quality
  if (S.quality === 'auto') {
    frameTimes.push(dt);
    qualityTimer += dt;
    if (qualityTimer > 3) {
      const avg = frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
      if (avg > 1 / 45 && quality > 0) { quality--; applyQuality(); }
      else if (avg < 1 / 58 && quality < 2 && upgrades < 1 && clock.elapsedTime > 20) { quality++; upgrades++; applyQuality(); }
      frameTimes = []; qualityTimer = 0;
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ------------------------------------------------------------------ offline support
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => { /* ignore */ }));
}

// testing hooks (harmless in production)
(window as unknown as Record<string, unknown>).__es = { flight, world, input, rig, renderer, get quality() { return quality; }, setPlane, S };
