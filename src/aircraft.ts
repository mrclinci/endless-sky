import * as THREE from 'three';

export type EngineKind = 'prop' | 'bigprop' | 'jet' | 'airliner' | 'future' | 'vintage';

export interface AircraftDef {
  id: string;
  name: string;
  icon: string;
  color: number;
  trim: number;
  speed: number;      // cruise speed (units/s)
  turn: number;       // max yaw rate (rad/s)
  bank: number;       // max bank angle (rad)
  agility: number;    // how quickly it rolls
  engine: EngineKind;
  pitch: number;      // engine sound base pitch
  scale: number;
  build: (m: Mats) => Built;
}

export interface Mats {
  primary: THREE.MeshStandardMaterial;
  trim: THREE.MeshStandardMaterial;
  dark: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
  metal: THREE.MeshStandardMaterial;
  glow: THREE.MeshBasicMaterial;
  blur: THREE.MeshBasicMaterial;
}

export interface Built {
  root: THREE.Group;
  props: THREE.Object3D[];
  ailL: THREE.Object3D[]; ailR: THREE.Object3D[];
  elevator: THREE.Object3D[]; rudder: THREE.Object3D[];
  glows: THREE.Object3D[];
  smoke: THREE.Vector3[];   // local positions where trails come out
  cockpit: THREE.Vector3;   // local cockpit camera position
}

// helpers -------------------------------------------------------------------
type V3 = [number, number, number];
function mesh(g: THREE.BufferGeometry, m: THREE.Material, p: V3 = [0, 0, 0], r: V3 = [0, 0, 0], s: V3 = [1, 1, 1]) {
  const o = new THREE.Mesh(g, m);
  o.position.set(...p); o.rotation.set(...r); o.scale.set(...s);
  o.castShadow = true;
  return o;
}
const B = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const CY = (rt: number, rb: number, h: number, seg = 14) => new THREE.CylinderGeometry(rt, rb, h, seg);
const SP = (r: number) => new THREE.SphereGeometry(r, 16, 12);
const HALF_PI = Math.PI / 2;

/** A surface hinged at its front edge (local origin) */
function hinged(parent: THREE.Object3D, w: number, d: number, t: number, m: THREE.Material, p: V3, axis: 'x' | 'y' = 'x') {
  const pivot = new THREE.Group();
  pivot.position.set(...p);
  const s = axis === 'x' ? mesh(B(w, t, d), m, [0, 0, -d / 2]) : mesh(B(t, w, d), m, [0, 0, -d / 2]);
  pivot.add(s);
  parent.add(pivot);
  return pivot;
}

function fuselage(m: THREE.Material, len: number, r: number, noseR: number, tailR: number) {
  const g = new THREE.Group();
  g.add(mesh(CY(r, r, len * 0.5, 16), m, [0, 0, len * 0.05], [HALF_PI, 0, 0]));
  g.add(mesh(CY(noseR, r, len * 0.2, 16), m, [0, 0, len * 0.4], [HALF_PI, 0, 0]));
  g.add(mesh(CY(r, tailR, len * 0.4, 16), m, [0, 0, -len * 0.4], [HALF_PI, 0, 0]));
  return g;
}

function propeller(M: Mats, r: number, blades = 2) {
  const hub = new THREE.Group();
  hub.add(mesh(SP(r * 0.16), M.trim, [0, 0, 0.05], [0, 0, 0], [1, 1, 1.5]));
  for (let i = 0; i < blades; i++) {
    const b = mesh(B(r * 0.16, r, 0.06), M.dark, [0, 0, 0]);
    b.geometry.translate(0, r / 2, 0);
    b.rotation.z = (i / blades) * Math.PI * 2;
    b.rotation.y = 0.25;
    hub.add(b);
  }
  const disc = new THREE.Mesh(new THREE.CircleGeometry(r * 1.02, 24), M.blur);
  disc.position.z = -0.02;
  hub.add(disc);
  hub.userData.disc = disc;
  return hub;
}

function wheel(M: Mats, p: V3, r = 0.35) {
  return mesh(CY(r, r, 0.22, 12), M.dark, p, [0, 0, HALF_PI]);
}

function tailSet(root: THREE.Group, M: Mats, out: Built, z: number, span: number, finH: number, y = 0) {
  root.add(mesh(B(span, 0.12, 1.1), M.primary, [0, y, z]));
  out.elevator.push(hinged(root, span * 0.95, 0.5, 0.1, M.trim, [0, y, z - 0.55]));
  root.add(mesh(B(0.12, finH, 1.2), M.primary, [0, y + finH / 2, z + 0.05]));
  out.rudder.push(hinged(root, finH * 0.9, 0.55, 0.1, M.trim, [0, y + finH / 2, z - 0.55], 'y'));
}

function wingPair(root: THREE.Group, M: Mats, out: Built, span: number, chord: number, y: number, z: number, opts: { sweep?: number; dihedral?: number; mat?: THREE.Material; ailerons?: boolean } = {}) {
  const half = span / 2;
  for (const side of [1, -1]) {
    const w = new THREE.Group();
    w.position.set(0, y, z);
    w.rotation.z = side * (opts.dihedral ?? 0.04);
    w.rotation.y = side * -(opts.sweep ?? 0);
    const wingM = mesh(B(half, 0.16, chord), opts.mat ?? M.primary, [side * half / 2, 0, 0]);
    w.add(wingM);
    if (opts.ailerons !== false) {
      const a = hinged(w, half * 0.45, chord * 0.3, 0.1, M.trim, [side * half * 0.68, 0, -chord / 2]);
      (side > 0 ? out.ailL : out.ailR).push(a);
    }
    root.add(w);
  }
  out.smoke.push(new THREE.Vector3(half * 0.95, y, z - chord * 0.3), new THREE.Vector3(-half * 0.95, y, z - chord * 0.3));
}

function newBuilt(): Built {
  return { root: new THREE.Group(), props: [], ailL: [], ailR: [], elevator: [], rudder: [], glows: [], smoke: [], cockpit: new THREE.Vector3() };
}

function glowCone(M: Mats, r: number, len: number, p: V3) {
  const g = new THREE.Mesh(new THREE.ConeGeometry(r, len, 12, 1, true), M.glow);
  g.rotation.x = -HALF_PI;
  g.geometry.translate(0, len / 2, 0);
  g.position.set(...p);
  return g;
}

// designs ---------------------------------------------------------------
function buildCub(M: Mats): Built {
  const o = newBuilt(), r = o.root;
  r.add(fuselage(M.primary, 8, 0.75, 0.55, 0.2));
  r.add(mesh(B(1.3, 0.9, 1.6), M.glass, [0, 0.75, 1.0]));
  wingPair(r, M, o, 12, 1.7, 1.25, 0.9, { dihedral: 0.03 });
  r.add(mesh(B(0.1, 1.2, 0.1), M.trim, [1.2, 0.6, 0.9], [0, 0, 0.5]));
  r.add(mesh(B(0.1, 1.2, 0.1), M.trim, [-1.2, 0.6, 0.9], [0, 0, -0.5]));
  tailSet(r, M, o, -3.6, 3.6, 1.6, 0.1);
  const p = propeller(M, 1.3); p.position.set(0, 0, 4.15); r.add(p); o.props.push(p);
  r.add(wheel(M, [0.9, -1.2, 1.6])); r.add(wheel(M, [-0.9, -1.2, 1.6]));
  r.add(mesh(B(0.08, 0.9, 0.08), M.dark, [0.6, -0.8, 1.6], [0, 0, 0.5])); r.add(mesh(B(0.08, 0.9, 0.08), M.dark, [-0.6, -0.8, 1.6], [0, 0, -0.5]));
  o.smoke = [new THREE.Vector3(0, 0, -4)];
  o.cockpit.set(0, 1.0, 1.2);
  return o;
}

function buildAirliner(M: Mats): Built {
  const o = newBuilt(), r = o.root;
  const f = fuselage(M.trim, 16, 1.0, 0.7, 0.35); r.add(f);
  r.add(mesh(B(2.02, 0.35, 10), M.primary, [0, 0.15, 0]));  // livery stripe
  r.add(mesh(B(1.4, 0.4, 1.0), M.glass, [0, 0.55, 7.0], [0.4, 0, 0]));
  for (let i = 0; i < 9; i++) for (const s of [1, -1]) r.add(mesh(SP(0.13), M.glass, [s * 0.99, 0.35, 5 - i * 1.1]));
  wingPair(r, M, o, 17, 2.6, -0.4, 0.4, { sweep: 0.45, dihedral: 0.08, mat: M.trim });
  for (const s of [1, -1]) {
    const e = new THREE.Group(); e.position.set(s * 3.3, -1.0, 1.6);
    e.add(mesh(CY(0.55, 0.5, 2.4, 14), M.primary, [0, 0, 0], [HALF_PI, 0, 0]));
    e.add(mesh(new THREE.CircleGeometry(0.48, 14), M.dark, [0, 0, 1.21]));
    const fan = propeller(M, 0.45, 6); fan.position.z = 1.15; (fan.userData.disc as THREE.Mesh).visible = false; e.add(fan); o.props.push(fan);
    const g = glowCone(M, 0.35, 1.2, [0, 0, -1.2]); e.add(g); o.glows.push(g);
    r.add(e);
  }
  tailSet(r, M, o, -7.2, 6, 3.2, 0.3);
  r.add(wheel(M, [0, -1.25, 5.5], 0.3)); r.add(wheel(M, [1.2, -1.3, 0], 0.4)); r.add(wheel(M, [-1.2, -1.3, 0], 0.4));
  o.cockpit.set(0, 0.6, 7.4);
  return o;
}

function buildAerobatic(M: Mats): Built {
  const o = newBuilt(), r = o.root;
  r.add(fuselage(M.primary, 7, 0.7, 0.6, 0.2));
  r.add(mesh(SP(0.62), M.glass, [0, 0.6, 0.3], [0, 0, 0], [1, 0.8, 1.7]));
  for (let i = 0; i < 3; i++) r.add(mesh(B(1.44, 0.06, 0.3), M.trim, [0, -0.3 + i * 0.3, -1.3 - i * 0.5]));
  wingPair(r, M, o, 9, 1.6, -0.1, 0.6, { dihedral: 0 });
  for (const s of [1, -1]) r.add(mesh(B(1.2, 0.18, 1.62), M.trim, [s * 3.9, -0.1, 0.6]));
  tailSet(r, M, o, -3.1, 3.4, 1.5);
  const p = propeller(M, 1.1, 3); p.position.set(0, 0, 3.6); r.add(p); o.props.push(p);
  r.add(wheel(M, [0.8, -1.0, 1.2])); r.add(wheel(M, [-0.8, -1.0, 1.2]));
  o.cockpit.set(0, 0.85, 0.3);
  return o;
}

function buildFighter(M: Mats): Built {
  const o = newBuilt(), r = o.root;
  r.add(fuselage(M.primary, 11, 0.8, 0.1, 0.65));
  r.add(mesh(new THREE.ConeGeometry(0.42, 2.2, 14), M.trim, [0, 0, 6.5], [HALF_PI, 0, 0]));
  r.add(mesh(SP(0.55), M.glass, [0, 0.62, 2.4], [0, 0, 0], [1, 0.8, 2.6]));
  // delta wings
  for (const s of [1, -1]) {
    const shape = new THREE.Shape();
    shape.moveTo(0, 2.5); shape.lineTo(4.6, -2.2); shape.lineTo(4.6, -3.2); shape.lineTo(0, -3.4);
    const g = new THREE.ExtrudeGeometry(shape, { depth: 0.16, bevelEnabled: false });
    g.rotateX(HALF_PI); g.translate(0, 0.08, 0);
    const w = mesh(g, M.primary, [0, -0.1, -0.3], [0, 0, 0], [s, 1, 1]);
    r.add(w);
    const a = hinged(r, 2.6, 0.7, 0.1, M.trim, [s * 2.9, -0.1, -3.4 + 0.1]); (s > 0 ? o.ailL : o.ailR).push(a);
    // twin tails
    r.add(mesh(B(0.12, 2.0, 1.6), M.primary, [s * 1.0, 1.1, -4.3], [0, 0, s * -0.35]));
    const rd = hinged(r, 1.6, 0.5, 0.1, M.trim, [s * 1.3, 1.1, -5.1], 'y'); rd.rotation.z = s * -0.35; o.rudder.push(rd);
    o.smoke.push(new THREE.Vector3(s * 4.5, -0.1, -3.2));
  }
  o.elevator.push(hinged(r, 4.2, 0.8, 0.1, M.trim, [0, 0, -4.6]));
  r.add(mesh(CY(0.6, 0.55, 0.6, 14), M.metal, [0, 0, -5.6], [HALF_PI, 0, 0]));
  const g = glowCone(M, 0.5, 2.0, [0, 0, -5.9]); r.add(g); o.glows.push(g);
  o.cockpit.set(0, 0.95, 2.8);
  return o;
}

function buildBiplane(M: Mats): Built {
  const o = newBuilt(), r = o.root;
  r.add(fuselage(M.primary, 7.5, 0.75, 0.7, 0.2));
  r.add(mesh(CY(0.8, 0.8, 0.6, 14), M.metal, [0, 0, 3.7], [HALF_PI, 0, 0]));
  r.add(mesh(new THREE.TorusGeometry(0.45, 0.1, 6, 14), M.dark, [0, 0.72, 0], [HALF_PI, 0, 0]));
  wingPair(r, M, o, 10, 1.6, 1.6, 1.2, { mat: M.trim, dihedral: 0.02 });
  wingPair(r, M, o, 9.4, 1.6, -0.5, 1.4, { mat: M.trim, dihedral: 0.06 });
  o.smoke = [o.smoke[0], o.smoke[1]];
  for (const x of [1.6, -1.6, 3.6, -3.6]) r.add(mesh(B(0.1, 2.1, 0.1), M.dark, [x, 0.55, 1.3]));
  tailSet(r, M, o, -3.4, 3.4, 1.6);
  const p = propeller(M, 1.3); p.position.set(0, 0, 4.1); r.add(p); o.props.push(p);
  r.add(wheel(M, [1, -1.4, 1.8], 0.45)); r.add(wheel(M, [-1, -1.4, 1.8], 0.45));
  r.add(mesh(B(2.1, 0.08, 0.08), M.dark, [0, -1.4, 1.8]));
  o.cockpit.set(0, 1.0, -0.1);
  return o;
}

function buildPrivateJet(M: Mats): Built {
  const o = newBuilt(), r = o.root;
  r.add(fuselage(M.trim, 11, 0.8, 0.3, 0.3));
  r.add(mesh(B(1.62, 0.18, 8), M.primary, [0, -0.15, 0]));
  r.add(mesh(B(1.1, 0.35, 0.9), M.glass, [0, 0.45, 4.2], [0.45, 0, 0]));
  for (let i = 0; i < 5; i++) for (const s of [1, -1]) r.add(mesh(SP(0.12), M.glass, [s * 0.79, 0.25, 2.6 - i * 0.9]));
  wingPair(r, M, o, 11, 1.8, -0.45, 0.2, { sweep: 0.35, dihedral: 0.08, mat: M.trim });
  for (const s of [1, -1]) {
    const e = new THREE.Group(); e.position.set(s * 1.25, 0.45, -3.0);
    e.add(mesh(CY(0.4, 0.36, 1.8, 14), M.primary, [0, 0, 0], [HALF_PI, 0, 0]));
    e.add(mesh(B(0.6, 0.12, 0.6), M.trim, [-s * 0.4, 0, 0]));
    const g = glowCone(M, 0.28, 1.0, [0, 0, -0.9]); e.add(g); o.glows.push(g);
    r.add(e);
  }
  // T-tail
  r.add(mesh(B(0.12, 2.4, 1.4), M.trim, [0, 1.4, -4.8], [-0.3, 0, 0]));
  r.add(mesh(B(3.6, 0.12, 1.0), M.trim, [0, 2.55, -5.3]));
  o.elevator.push(hinged(r, 3.4, 0.45, 0.1, M.primary, [0, 2.55, -5.8]));
  o.rudder.push(hinged(r, 2.0, 0.45, 0.1, M.primary, [0, 1.3, -5.5], 'y'));
  o.cockpit.set(0, 0.55, 4.5);
  return o;
}

function buildSeaplane(M: Mats): Built {
  const o = newBuilt(), r = o.root;
  r.add(fuselage(M.primary, 8, 0.8, 0.6, 0.22));
  r.add(mesh(B(1.4, 0.9, 1.7), M.glass, [0, 0.75, 1.0]));
  wingPair(r, M, o, 12.5, 1.8, 1.3, 0.9, { dihedral: 0.03 });
  tailSet(r, M, o, -3.6, 3.8, 1.7, 0.1);
  const p = propeller(M, 1.35); p.position.set(0, 0.1, 4.15); r.add(p); o.props.push(p);
  for (const s of [1, -1]) {
    r.add(mesh(CY(0.38, 0.38, 6, 12), M.trim, [s * 1.4, -1.9, 0.6], [HALF_PI, 0, 0]));
    r.add(mesh(new THREE.ConeGeometry(0.38, 0.9, 12), M.trim, [s * 1.4, -1.9, 4.05], [HALF_PI, 0, 0]));
    r.add(mesh(B(0.1, 1.4, 0.1), M.dark, [s * 1.0, -1.15, 2.0], [0, 0, s * 0.4]));
    r.add(mesh(B(0.1, 1.4, 0.1), M.dark, [s * 1.0, -1.15, -0.8], [0, 0, s * 0.4]));
  }
  o.smoke = [new THREE.Vector3(0, 0, -4)];
  o.cockpit.set(0, 1.05, 1.2);
  return o;
}

function buildFuture(M: Mats): Built {
  const o = newBuilt(), r = o.root;
  r.add(mesh(SP(1.4), M.primary, [0, 0, 0.5], [0, 0, 0], [1, 0.5, 3]));
  r.add(mesh(SP(0.8), M.glass, [0, 0.5, 1.6], [0, 0, 0], [1, 0.7, 1.8]));
  for (const s of [1, -1]) {
    const shape = new THREE.Shape();
    shape.moveTo(0, 2); shape.quadraticCurveTo(3, 0.5, 6, -2.6); shape.lineTo(5.4, -3.2); shape.lineTo(0, -2.4);
    const g = new THREE.ExtrudeGeometry(shape, { depth: 0.18, bevelEnabled: true, bevelSize: 0.08, bevelThickness: 0.06, bevelSegments: 2 });
    g.rotateX(HALF_PI); g.translate(0, 0.09, 0);
    r.add(mesh(g, M.primary, [0, -0.1, 0], [0, 0, 0], [s, 1, 1]));
    const strip = mesh(B(0.2, 0.06, 4.6), M.glow, [s * 3.2, 0.06, -0.8], [0, s * -0.85, 0]); r.add(strip); o.glows.push(strip);
    const a = hinged(r, 2.2, 0.5, 0.1, M.trim, [s * 4.2, -0.1, -2.75]); (s > 0 ? o.ailL : o.ailR).push(a);
    r.add(mesh(B(0.1, 1.6, 1.2), M.trim, [s * 5.6, 0.6, -2.6], [0, 0, s * -0.2]));
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.12, 8, 20), M.glow); ring.position.set(s * 1.1, 0, -3.0); r.add(ring); o.glows.push(ring);
    const g2 = glowCone(M, 0.42, 1.8, [s * 1.1, 0, -3.1]); r.add(g2); o.glows.push(g2);
    o.smoke.push(new THREE.Vector3(s * 5.6, 0, -2.8));
  }
  o.elevator.push(hinged(r, 2.0, 0.5, 0.1, M.trim, [0, 0.1, -2.6]));
  o.rudder.push(hinged(r, 1.0, 0.4, 0.1, M.trim, [0, 0.6, -2.4], 'y'));
  o.cockpit.set(0, 0.95, 1.8);
  return o;
}

export const AIRCRAFT: AircraftDef[] = [
  { id: 'cub', name: 'Sunny', icon: '🛩️', color: 0xffc928, trim: 0xffffff, speed: 62, turn: 0.75, bank: 0.85, agility: 3.2, engine: 'prop', pitch: 1.0, scale: 1, build: buildCub },
  { id: 'airliner', name: 'Jumbo', icon: '✈️', color: 0x3d7dff, trim: 0xffffff, speed: 92, turn: 0.5, bank: 0.6, agility: 2.0, engine: 'airliner', pitch: 0.7, scale: 1.25, build: buildAirliner },
  { id: 'aero', name: 'Twirl', icon: '🌀', color: 0xff4d6d, trim: 0xffffff, speed: 72, turn: 0.95, bank: 1.0, agility: 4.2, engine: 'prop', pitch: 1.3, scale: 1, build: buildAerobatic },
  { id: 'fighter', name: 'Zoom', icon: '⚡', color: 0x7fb7ff, trim: 0xe9f1ff, speed: 110, turn: 0.85, bank: 1.0, agility: 4.0, engine: 'jet', pitch: 1.0, scale: 1, build: buildFighter },
  { id: 'biplane', name: 'Grandpa', icon: '🎩', color: 0xe8503a, trim: 0xfff2cf, speed: 55, turn: 0.8, bank: 0.85, agility: 3.0, engine: 'vintage', pitch: 0.8, scale: 1, build: buildBiplane },
  { id: 'bizjet', name: 'Swish', icon: '💼', color: 0xd4a017, trim: 0xffffff, speed: 98, turn: 0.65, bank: 0.75, agility: 2.8, engine: 'jet', pitch: 1.25, scale: 1, build: buildPrivateJet },
  { id: 'seaplane', name: 'Splash', icon: '🌊', color: 0xff8a2a, trim: 0xffffff, speed: 60, turn: 0.75, bank: 0.85, agility: 3.0, engine: 'bigprop', pitch: 0.9, scale: 1, build: buildSeaplane },
  { id: 'future', name: 'Comet', icon: '🚀', color: 0x9b5cff, trim: 0xdff7ff, speed: 115, turn: 0.95, bank: 0.95, agility: 4.0, engine: 'future', pitch: 1.0, scale: 1, build: buildFuture },
];

export const COLORS = [0xffc928, 0xff4d6d, 0xff8a2a, 0x47d16c, 0x3d7dff, 0x9b5cff, 0xff7ad9, 0x2ed3d3, 0xffffff, 0x444a5a];

export function makeMats(def: AircraftDef, color: number): Mats {
  const glowColor = def.engine === 'future' ? 0x5ff6ff : 0xffa44a;
  return {
    primary: new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.1 }),
    trim: new THREE.MeshStandardMaterial({ color: def.trim, roughness: 0.5, metalness: 0.05 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x2c2f38, roughness: 0.7 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x9fd8ff, roughness: 0.1, metalness: 0.6, emissive: 0x16324a }),
    metal: new THREE.MeshStandardMaterial({ color: 0xb8bec8, roughness: 0.3, metalness: 0.8 }),
    glow: new THREE.MeshBasicMaterial({ color: glowColor, transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
    blur: new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide }),
  };
}

export class Aircraft {
  def: AircraftDef;
  built: Built;
  mats: Mats;
  object = new THREE.Group();
  private t = 0;
  constructor(def: AircraftDef, color: number) {
    this.def = def;
    this.mats = makeMats(def, color);
    this.built = def.build(this.mats);
    this.built.root.scale.setScalar(def.scale);
    this.object.add(this.built.root);
  }
  setColor(c: number) { this.mats.primary.color.setHex(c); }
  /** Animate moving parts. steer/pitch in [-1,1], throttle 0..2 */
  animate(dt: number, steer: number, pitch: number, yawIn: number, throttle: number) {
    this.t += dt;
    const spin = (35 + throttle * 25) * dt;
    for (const p of this.built.props) p.rotation.z += spin;
    const a = steer * 0.45;
    for (const o of this.built.ailL) o.rotation.x = a;
    for (const o of this.built.ailR) o.rotation.x = -a;
    for (const o of this.built.elevator) o.rotation.x = -pitch * 0.4;
    for (const o of this.built.rudder) o.rotation.y = -yawIn * 0.4;
    const flick = 0.85 + Math.sin(this.t * 40) * 0.08 + Math.sin(this.t * 23) * 0.05;
    for (const g of this.built.glows) if ((g as THREE.Mesh).geometry.type === 'ConeGeometry') g.scale.set(1, flick * (0.6 + throttle * 0.6), 1);
    this.mats.glow.opacity = 0.55 + throttle * 0.2;
  }
  dispose() {
    this.object.traverse((o) => { const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose(); });
    Object.values(this.mats).forEach((m) => (m as THREE.Material).dispose());
  }
}
