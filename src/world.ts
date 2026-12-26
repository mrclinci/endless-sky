import * as THREE from 'three';
import { ChunkManager } from './chunks';
import { Particles } from './particles';
import { heightAt, obstacleHeight, WATER_LEVEL } from './terrain';
import { clamp, damp, lerp } from './noise';
import { Aircraft, AIRCRAFT, COLORS } from './aircraft';
import type { SphereObstacle, Attractor } from './flight';
import { part, merge, ico, cyl, cone } from './geom';
import * as P from './props';

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const RAINBOW = [0xff5e5e, 0xffa94d, 0xffe066, 0x69db7c, 0x4dabf7, 0x9775fa, 0xf783ac];

/** Altitude the Super Easy autopilot would choose here (used to place rings nicely). */
export function comfortAltitude(x: number, z: number) {
  let m = obstacleHeight(x, z);
  for (const [dx, dz] of [[60, 0], [-60, 0], [0, 60], [0, -60]]) m = Math.max(m, obstacleHeight(x + dx, z + dz));
  return Math.max(m + 46, Math.max(heightAt(x, z), WATER_LEVEL) + 85);
}

interface Ring { mesh: THREE.Mesh; active: boolean; pop: number; side: number; }
interface Balloon { obj: THREE.Group; phase: number; vx: number; vz: number; baseY: number; }
interface Flock { center: THREE.Vector3; dir: THREE.Vector3; offsets: THREE.Vector3[]; }
interface Island { obj: THREE.Group; center: THREE.Vector3; }
interface Traffic { plane: Aircraft; dir: THREE.Vector3; speed: number; }

export class World {
  scene = new THREE.Scene();
  chunks = new ChunkManager();
  sun = new THREE.DirectionalLight(0xffffff, 2.2);
  hemi = new THREE.HemisphereLight(0xcfe8ff, 0x6a8a4a, 1.25);
  sky: THREE.Mesh; skyMat: THREE.ShaderMaterial;
  water: THREE.Mesh; waterMat: THREE.MeshStandardMaterial;
  fog = new THREE.Fog(0xbfe6ff, 300, 1500);
  smoke = new Particles(900, false);
  sparkle = new Particles(500, true);
  time = 0.22; // time of day phase
  dayLength = 600; // seconds for a full sunrise → day → sunset → sunrise cycle
  clouds!: THREE.InstancedMesh; private cloudData: { p: THREE.Vector3; puffs: THREE.Vector4[] }[] = [];
  rings: Ring[] = [];
  balloons: Balloon[] = [];
  flocks: Flock[] = []; birdMesh!: THREE.InstancedMesh; birdMat!: THREE.MeshLambertMaterial;
  islands: Island[] = [];
  traffic: Traffic[] = [];
  rainbow: THREE.Mesh; rainbowMat: THREE.ShaderMaterial; private rainbowT = 30; private rainbowOn = false;
  spheres: SphereObstacle[] = [];
  ringCount = 0;
  onRing?: (n: number) => void;
  reducedMotion = false;
  private elapsed = 0;
  private normalTex: THREE.CanvasTexture;
  private cloudCount = 34;

  constructor(renderer: THREE.WebGLRenderer) {
    const s = this.scene;
    s.fog = this.fog;
    s.add(this.hemi);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    const sc = this.sun.shadow.camera;
    sc.left = -70; sc.right = 70; sc.top = 70; sc.bottom = -70; sc.near = 1; sc.far = 600;
    this.sun.shadow.bias = -0.0015; this.sun.shadow.normalBias = 0.6;
    this.sun.shadow.radius = 4;
    s.add(this.sun, this.sun.target);

    // sky dome
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: new THREE.Color() }, horizon: { value: new THREE.Color() }, sunDir: { value: new THREE.Vector3() }, sunCol: { value: new THREE.Color() } },
      vertexShader: `varying vec3 vDir; void main(){ vDir=normalize(position); vec4 p=projectionMatrix*modelViewMatrix*vec4(position,1.0); gl_Position=p.xyww; }`,
      fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform vec3 sunDir; uniform vec3 sunCol; varying vec3 vDir;
        void main(){ float h=max(vDir.y,0.0); vec3 c=mix(horizon, top, smoothstep(0.0, 0.65, pow(h,0.8)));
          if(vDir.y<0.0) c=horizon;
          float sd=max(dot(normalize(vDir),sunDir),0.0);
          c+=sunCol*(pow(sd,600.0)*1.2+pow(sd,12.0)*0.25);
          gl_FragColor=vec4(c,1.0); }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(5000, 32, 16), this.skyMat);
    this.sky.frustumCulled = false; this.sky.renderOrder = -1;
    s.add(this.sky);

    // water with reflections of a sky environment
    this.normalTex = makeWaterNormal();
    this.waterMat = new THREE.MeshStandardMaterial({ color: 0x1fa3c8, roughness: 0.12, metalness: 0.05, transparent: true, opacity: 0.84, normalMap: this.normalTex, normalScale: new THREE.Vector2(0.18, 0.18) });
    this.water = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), this.waterMat);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.y = WATER_LEVEL;
    this.water.receiveShadow = true;
    this.water.renderOrder = 1;
    s.add(this.water);
    this.updateSky();
    const pm = new THREE.PMREMGenerator(renderer);
    const envScene = new THREE.Scene(); envScene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), this.skyMat));
    s.environment = pm.fromScene(envScene, 0.02).texture;
    s.environmentIntensity = 0.55;
    pm.dispose();

    s.add(this.chunks.group);
    s.add(this.smoke.mesh, this.sparkle.mesh);
    this.initClouds();
    this.initRings();
    this.initBalloons();
    this.initBirds();
    this.initIslands();
    this.initTraffic();
    this.rainbowMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, uniforms: { op: { value: 0 } },
      vertexShader: `varying vec2 vP; void main(){ vP=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `uniform float op; varying vec2 vP;
        vec3 hsv(float h){ vec3 k=clamp(abs(mod(h*6.0+vec3(0,4,2),6.0)-3.0)-1.0,0.0,1.0); return k; }
        void main(){ float r=length(vP); float t=(r-560.0)/80.0; if(t<0.0||t>1.0) discard;
          vec3 c=hsv(0.8*(1.0-t)); float a=smoothstep(0.0,0.15,t)*smoothstep(1.0,0.85,t)*op*smoothstep(-30.0,120.0,vP.y);
          gl_FragColor=vec4(c,a*0.45); }`,
    });
    this.rainbow = new THREE.Mesh(new THREE.RingGeometry(560, 640, 96, 1, 0, Math.PI), this.rainbowMat);
    this.rainbow.visible = false; this.rainbow.renderOrder = 0;
    s.add(this.rainbow);
  }

  setQuality(level: number) {
    this.chunks.setQuality(level);
    this.sun.castShadow = level >= 1;
    this.sun.shadow.mapSize.setScalar(level >= 2 ? 1024 : 512);
    if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); (this.sun.shadow as { map: unknown }).map = null; }
    this.cloudCount = level >= 2 ? 34 : level === 1 ? 26 : 18;
    this.clouds.count = this.cloudCount * 7;
    const far = this.chunks.radius * 400 - 120;
    this.fog.far = far; this.fog.near = far * 0.25;
    this.waterMat.normalMap = level >= 1 ? this.normalTex : null; this.waterMat.needsUpdate = true;
  }

  // ------------------------------------------------------------------ sky & light
  updateSky() {
    const ph = this.time * Math.PI * 2;
    const elev = lerp(0.16, 1.05, (Math.sin(ph - Math.PI / 2) + 1) / 2); // low at 0 (sunrise) and 1 (loops softly)
    const golden = 1 - clamp((elev - 0.1) / 0.55, 0, 1);
    const az = ph * 0.5 + 0.6;
    const dir = new THREE.Vector3(Math.cos(elev) * Math.sin(az), Math.sin(elev), Math.cos(elev) * Math.cos(az));
    const isEvening = Math.sin(ph) < 0;
    const dayTop = new THREE.Color(0x3d8fe8), dayHor = new THREE.Color(0xc4e8ff);
    const gTop = new THREE.Color(isEvening ? 0x6a86d8 : 0x5f9ae0), gHor = new THREE.Color(isEvening ? 0xffbf8a : 0xffdcb8);
    const top = dayTop.clone().lerp(gTop, golden), hor = dayHor.clone().lerp(gHor, golden);
    const sunCol = new THREE.Color(0xffffff).lerp(new THREE.Color(isEvening ? 0xffb26b : 0xffc9a3), golden);
    this.skyMat.uniforms.top.value.copy(top);
    this.skyMat.uniforms.horizon.value.copy(hor);
    this.skyMat.uniforms.sunDir.value.copy(dir);
    this.skyMat.uniforms.sunCol.value.copy(sunCol);
    this.fog.color.copy(hor);
    this.sun.color.copy(sunCol);
    this.sun.intensity = lerp(2.4, 1.6, golden);
    this.hemi.color.copy(top).lerp(new THREE.Color(0xffffff), 0.5);
    this.hemi.intensity = lerp(1.3, 1.05, golden);
    this.sunDir.copy(dir);
    if (this.cloudMat) this.cloudMat.emissive.copy(sunCol).multiplyScalar(0.28).lerp(hor, 0.25);
  }
  sunDir = new THREE.Vector3(0, 1, 0);

  // ------------------------------------------------------------------ clouds
  private cloudMat!: THREE.MeshLambertMaterial;
  private initClouds() {
    this.cloudMat = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x666a70 });
    const max = 34 * 7;
    this.clouds = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 2), this.cloudMat, max);
    this.clouds.frustumCulled = false;
    for (let i = 0; i < 34; i++) {
      const puffs: THREE.Vector4[] = [];
      const n = 7, w = rnd(40, 90);
      for (let k = 0; k < n; k++) puffs.push(new THREE.Vector4(rnd(-w, w), rnd(-6, 10) + (k === 0 ? 8 : 0), rnd(-w * 0.45, w * 0.45), rnd(16, 30) * (k === 0 ? 1.4 : 1)));
      this.cloudData.push({ p: new THREE.Vector3(rnd(-2400, 2400), rnd(220, 560), rnd(-2400, 2400)), puffs });
    }
    this.scene.add(this.clouds);
  }
  private updateClouds(dt: number, px: number, pz: number, fx: number, fz: number) {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
    const R = this.chunks.radius * 400 + 300;
    let idx = 0;
    for (let i = 0; i < this.cloudCount; i++) {
      const c = this.cloudData[i];
      c.p.x += 3 * dt; c.p.z += 1.5 * dt;
      const dx = c.p.x - px, dz = c.p.z - pz;
      if (dx * dx + dz * dz > R * R) {
        // respawn ahead, spread to the sides
        const a = Math.atan2(fx, fz) + rnd(-1.2, 1.2), d = R * rnd(0.6, 0.95);
        c.p.set(px + Math.sin(a) * d, rnd(220, 580), pz + Math.cos(a) * d);
        const g = obstacleHeight(c.p.x, c.p.z);
        if (c.p.y < g + 90) c.p.y = g + rnd(100, 200);
      }
      for (const pf of c.puffs) {
        const breathe = 1 + Math.sin(this.elapsed * 0.3 + pf.x) * 0.04;
        p.set(c.p.x + pf.x, c.p.y + pf.y, c.p.z + pf.z);
        sc.set(pf.w * breathe, pf.w * 0.62 * breathe, pf.w * breathe);
        m.compose(p, q, sc);
        this.clouds.setMatrixAt(idx++, m);
      }
    }
    this.clouds.count = idx;
    this.clouds.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------------ rings
  private initRings() {
    const g = new THREE.TorusGeometry(17, 1.5, 10, 40);
    for (let i = 0; i < 4; i++) {
      const c = RAINBOW[i % RAINBOW.length];
      const mat = new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.45, roughness: 0.3, transparent: true, opacity: 1 });
      const mesh = new THREE.Mesh(g, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.rings.push({ mesh, active: false, pop: -1, side: 0 });
    }
  }
  private spawnRing(r: Ring, px: number, pz: number, fx: number, fz: number, dist: number) {
    const lat = rnd(-90, 90);
    const x = px + fx * dist + fz * lat, z = pz + fz * dist - fx * lat;
    const y = comfortAltitude(x, z) + rnd(-5, 25);
    r.mesh.position.set(x, y, z);
    r.mesh.rotation.set(0, Math.atan2(fx, fz), 0);
    r.mesh.scale.setScalar(1);
    (r.mesh.material as THREE.MeshStandardMaterial).opacity = 1;
    (r.mesh.material as THREE.MeshStandardMaterial).color.setHex(RAINBOW[Math.floor(Math.random() * RAINBOW.length)]);
    (r.mesh.material as THREE.MeshStandardMaterial).emissive.copy((r.mesh.material as THREE.MeshStandardMaterial).color);
    r.mesh.visible = true; r.active = true; r.pop = -1; r.side = 0;
  }
  private ringTimer = 2;
  private updateRings(dt: number, plane: THREE.Vector3, fx: number, fz: number) {
    this.ringTimer -= dt;
    const inv = new THREE.Matrix4(), lp = new THREE.Vector3();
    for (const r of this.rings) {
      if (r.pop >= 0) {
        r.pop += dt;
        r.mesh.scale.setScalar(1 + r.pop * 1.2);
        (r.mesh.material as THREE.MeshStandardMaterial).opacity = Math.max(0, 1 - r.pop * 1.4);
        if (r.pop > 0.75) { r.pop = -1; r.mesh.visible = false; r.active = false; }
        continue;
      }
      if (!r.active) {
        if (this.ringTimer <= 0) { this.spawnRing(r, plane.x, plane.z, fx, fz, rnd(700, 950)); this.ringTimer = rnd(3, 7); }
        continue;
      }
      r.mesh.rotation.z += dt * 0.4;
      r.mesh.updateMatrixWorld();
      inv.copy(r.mesh.matrixWorld).invert();
      lp.copy(plane).applyMatrix4(inv);
      const side = Math.sign(lp.z);
      const radial = Math.hypot(lp.x, lp.y);
      if (r.side !== 0 && side !== r.side && radial < 17 * 1.35 && Math.abs(lp.z) < 30) {
        this.collect(r);
        continue;
      }
      r.side = side || r.side;
      const d = r.mesh.position.distanceTo(plane);
      const toRing = (r.mesh.position.x - plane.x) * fx + (r.mesh.position.z - plane.z) * fz;
      if (d > 1800 || (toRing < -150)) { r.active = false; r.mesh.visible = false; }
    }
  }
  private collect(r: Ring) {
    r.pop = 0;
    this.ringCount++;
    const c = new THREE.Color();
    const n = this.reducedMotion ? 40 : 110;
    for (let i = 0; i < n; i++) {
      c.setHex(RAINBOW[i % RAINBOW.length]);
      const a = Math.random() * Math.PI * 2, b = Math.acos(rnd(-1, 1)), sp = rnd(10, 32);
      this.sparkle.emit(r.mesh.position.x, r.mesh.position.y, r.mesh.position.z,
        Math.sin(b) * Math.cos(a) * sp, Math.cos(b) * sp, Math.sin(b) * Math.sin(a) * sp, c, 0.9, rnd(2, 4), 1.5, rnd(1.2, 2.2));
    }
    this.onRing?.(this.ringCount);
  }
  /** Nearest active ring ahead of the plane (used for gentle steering help). */
  ringAhead(plane: THREE.Vector3, fx: number, fz: number): Attractor | null {
    let best: Attractor | null = null, bd = Infinity;
    for (const r of this.rings) {
      if (!r.active || r.pop >= 0) continue;
      const dx = r.mesh.position.x - plane.x, dz = r.mesh.position.z - plane.z;
      const ahead = dx * fx + dz * fz;
      if (ahead < 10) continue;
      if (ahead < bd) { bd = ahead; best = { x: r.mesh.position.x, y: r.mesh.position.y, z: r.mesh.position.z }; }
    }
    return best;
  }

  // ------------------------------------------------------------------ balloons
  private initBalloons() {
    for (let i = 0; i < 5; i++) {
      const g = new THREE.Group();
      const env = new THREE.SphereGeometry(12, 16, 12);
      const cols = new Float32Array(env.attributes.position.count * 3);
      const a = new THREE.Color(RAINBOW[i % 7]), b = new THREE.Color(RAINBOW[(i + 3) % 7]), w = new THREE.Color(0xffffff);
      for (let k = 0; k < env.attributes.position.count; k++) {
        const x = env.attributes.position.getX(k), z = env.attributes.position.getZ(k);
        const seg = Math.floor(((Math.atan2(z, x) + Math.PI) / (Math.PI * 2)) * 8);
        const c = seg % 3 === 0 ? a : seg % 3 === 1 ? b : w;
        cols[k * 3] = c.r; cols[k * 3 + 1] = c.g; cols[k * 3 + 2] = c.b;
      }
      env.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      env.scale(1, 1.2, 1);
      const em = new THREE.Mesh(env, new THREE.MeshLambertMaterial({ vertexColors: true }));
      em.castShadow = true;
      g.add(em);
      const low = new THREE.Mesh(new THREE.CylinderGeometry(6, 2.2, 8, 12, 1, true), new THREE.MeshLambertMaterial({ color: RAINBOW[i % 7], side: THREE.DoubleSide }));
      low.position.y = -14; g.add(low);
      const basket = new THREE.Mesh(new THREE.BoxGeometry(3.6, 2.6, 3.6), new THREE.MeshLambertMaterial({ color: 0x9b6b3d }));
      basket.position.y = -22; g.add(basket);
      g.visible = false;
      this.scene.add(g);
      this.balloons.push({ obj: g, phase: Math.random() * 6, vx: 0, vz: 0, baseY: 0 });
    }
  }
  private placeAhead(px: number, pz: number, fx: number, fz: number, dmin: number, dmax: number, spread = 1.0) {
    const a = Math.atan2(fx, fz) + rnd(-spread, spread), d = rnd(dmin, dmax);
    return [px + Math.sin(a) * d, pz + Math.cos(a) * d];
  }
  private updateBalloons(dt: number, px: number, pz: number, fx: number, fz: number) {
    for (const b of this.balloons) {
      const o = b.obj;
      const dx = o.position.x - px, dz = o.position.z - pz;
      if (!o.visible || dx * dx + dz * dz > 2200 * 2200) {
        const [x, z] = this.placeAhead(px, pz, fx, fz, 900, 2000, 1.3);
        b.baseY = obstacleHeight(x, z) + rnd(110, 260);
        o.position.set(x, b.baseY, z); o.visible = true;
        b.vx = rnd(-3, 3); b.vz = rnd(-3, 3);
      }
      b.phase += dt;
      o.position.x += b.vx * dt; o.position.z += b.vz * dt;
      o.position.y = b.baseY + Math.sin(b.phase * 0.25) * 12;
      o.rotation.y += dt * 0.05;
    }
  }

  // ------------------------------------------------------------------ birds
  private initBirds() {
    const body = merge([
      part(new THREE.ConeGeometry(0.35, 1.6, 5), 0xffffff, { r: [Math.PI / 2, 0, 0] }),
      part(new THREE.BoxGeometry(3.2, 0.06, 0.8), 0xffffff, { p: [0, 0, -0.1] }),
      part(new THREE.BoxGeometry(1.0, 0.05, 0.4), 0xffffff, { p: [0, 0, -0.85] }),
    ]);
    this.birdMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const u = { value: 0 };
    this.birdMat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = u;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          float ax = abs(transformed.x);
          transformed.y += sin(uTime*7.0 + float(gl_InstanceID)*1.9) * ax * 0.55;`);
    };
    this.birdMat.userData.u = u;
    const n = 4 * 7;
    this.birdMesh = new THREE.InstancedMesh(body, this.birdMat, n);
    this.birdMesh.frustumCulled = false;
    const c = new THREE.Color();
    for (let i = 0; i < n; i++) this.birdMesh.setColorAt(i, c.setHSL(i % 7 === 0 ? 0.6 : 0, 0.05, i % 7 === 0 ? 0.35 : 0.95));
    this.scene.add(this.birdMesh);
    for (let f = 0; f < 4; f++) {
      const offsets: THREE.Vector3[] = [];
      for (let k = 0; k < 7; k++) { const row = Math.ceil(k / 2), s = k % 2 ? 1 : -1; offsets.push(new THREE.Vector3(s * row * 4, rnd(-1, 1), -row * 4)); }
      this.flocks.push({ center: new THREE.Vector3(1e9, 0, 0), dir: new THREE.Vector3(1, 0, 0), offsets });
    }
  }
  private updateBirds(dt: number, px: number, pz: number, fx: number, fz: number) {
    (this.birdMat.userData.u as { value: number }).value = this.elapsed;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(2, 2, 2), p = new THREE.Vector3(), e = new THREE.Euler();
    let idx = 0;
    for (const f of this.flocks) {
      const dx = f.center.x - px, dz = f.center.z - pz;
      if (dx * dx + dz * dz > 1800 * 1800) {
        const [x, z] = this.placeAhead(px, pz, fx, fz, 500, 1300, 1.2);
        f.center.set(x, obstacleHeight(x, z) + rnd(70, 160), z);
        const a = rnd(0, Math.PI * 2); f.dir.set(Math.sin(a), 0, Math.cos(a));
      }
      f.center.addScaledVector(f.dir, 14 * dt);
      const yaw = Math.atan2(f.dir.x, f.dir.z);
      q.setFromEuler(e.set(0, yaw, 0));
      for (const o of f.offsets) {
        p.copy(o).applyQuaternion(q).add(f.center);
        p.y += Math.sin(this.elapsed * 0.8 + o.x) * 1.2;
        m.compose(p, q, s);
        this.birdMesh.setMatrixAt(idx++, m);
      }
    }
    this.birdMesh.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------------ floating islands
  private initIslands() {
    const rockG = merge([
      part(cone(60, 95, 9), 0x9c7b5c, { p: [0, -47.5, 0], r: [Math.PI, 0, 0] }),
      part(cone(38, 50, 8), 0x86684d, { p: [12, -60, 8], r: [Math.PI, 0.5, 0] }),
      part(cyl(61, 60, 6, 12), 0x67c94a, { p: [0, -1, 0] }),
      part(ico(9, 0), 0xa59a90, { p: [25, 4, -18] }),
    ]);
    const treeG = P.roundTree();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    for (let i = 0; i < 3; i++) {
      const g = new THREE.Group();
      const rock = new THREE.Mesh(rockG, mat); rock.castShadow = true; rock.receiveShadow = true; g.add(rock);
      const trees = new THREE.InstancedMesh(treeG, mat, 9);
      const m = new THREE.Matrix4();
      for (let k = 0; k < 9; k++) {
        const a = rnd(0, 6.28), d = rnd(5, 48), sc = rnd(1.2, 2.2);
        m.compose(new THREE.Vector3(Math.cos(a) * d, 1.5, Math.sin(a) * d), new THREE.Quaternion(), new THREE.Vector3(sc, sc, sc));
        trees.setMatrixAt(k, m);
      }
      g.add(trees);
      // waterfall pouring off the edge
      const fall = new THREE.Mesh(new THREE.PlaneGeometry(14, 260), this.chunks.fallMat);
      fall.position.set(0, -128, 59); g.add(fall);
      g.visible = false;
      this.scene.add(g);
      this.islands.push({ obj: g, center: new THREE.Vector3() });
    }
  }
  private updateIslands(dt: number, px: number, pz: number, fx: number, fz: number) {
    for (const isl of this.islands) {
      const o = isl.obj;
      const dx = o.position.x - px, dz = o.position.z - pz;
      if (!o.visible || dx * dx + dz * dz > 2600 * 2600) {
        const [x, z] = this.placeAhead(px, pz, fx, fz, 1300, 2300, 1.0);
        const y = Math.max(obstacleHeight(x, z), comfortAltitude(x, z)) + rnd(170, 260);
        o.position.set(x, y, z); o.rotation.y = rnd(0, 6.28); o.visible = true;
      }
      o.position.y += Math.sin(this.elapsed * 0.2 + o.position.x) * 0.6 * dt;
      // mist at the waterfall bottom
      if (!this.reducedMotion && Math.random() < dt * 6) {
        const wp = new THREE.Vector3(0, -250, 59).applyMatrix4(o.matrixWorld);
        this.sparkle.emit(wp.x + rnd(-6, 6), wp.y, wp.z + rnd(-6, 6), rnd(-2, 2), rnd(1, 4), rnd(-2, 2), new THREE.Color(0x9fd8ff), 0.18, 10, 6, 3);
      }
      isl.center.set(o.position.x, o.position.y - 25, o.position.z);
    }
  }

  // ------------------------------------------------------------------ other aircraft
  private initTraffic() {
    for (let i = 0; i < 3; i++) {
      const def = AIRCRAFT[(i * 3 + 1) % AIRCRAFT.length];
      const pl = new Aircraft(def, COLORS[(i * 4 + 2) % COLORS.length]);
      pl.object.visible = false;
      pl.object.traverse((o) => (o.castShadow = false));
      this.scene.add(pl.object);
      this.traffic.push({ plane: pl, dir: new THREE.Vector3(), speed: def.speed * 0.6 });
    }
  }
  private updateTraffic(dt: number, px: number, pz: number, fx: number, fz: number) {
    for (const t of this.traffic) {
      const o = t.plane.object;
      const dx = o.position.x - px, dz = o.position.z - pz;
      if (!o.visible || dx * dx + dz * dz > 2600 * 2600) {
        const [x, z] = this.placeAhead(px, pz, fx, fz, 1200, 2000, 0.9);
        const a = Math.atan2(px - x, pz - z) + rnd(-1.4, 1.4);
        t.dir.set(Math.sin(a), 0, Math.cos(a));
        o.position.set(x, Math.max(comfortAltitude(x, z), 300) + rnd(120, 260), z);
        o.rotation.set(0, a, 0);
        o.visible = true;
      }
      o.position.addScaledVector(t.dir, t.speed * dt);
      const g = comfortAltitude(o.position.x + t.dir.x * 300, o.position.z + t.dir.z * 300) + 120;
      if (o.position.y < g) o.position.y += Math.min(g - o.position.y, 30 * dt);
      t.plane.animate(dt, 0, 0, 0, 0.5);
    }
  }

  // ------------------------------------------------------------------ rainbow
  private updateRainbow(dt: number, px: number, pz: number, fx: number, fz: number) {
    this.rainbowT -= dt;
    if (this.rainbowT <= 0) {
      this.rainbowOn = !this.rainbowOn;
      this.rainbowT = this.rainbowOn ? rnd(50, 80) : rnd(40, 90);
      if (this.rainbowOn) {
        const x = px + fx * 1700, z = pz + fz * 1700;
        this.rainbow.position.set(x, Math.max(heightAt(x, z), 0) - 40, z);
        this.rainbow.rotation.set(0, Math.atan2(fx, fz), 0);
        this.rainbow.visible = true;
      }
    }
    const u = this.rainbowMat.uniforms.op;
    u.value += ((this.rainbowOn ? 1 : 0) - u.value) * damp(0.4, dt);
    if (!this.rainbowOn && u.value < 0.01) this.rainbow.visible = false;
    // keep it in front if the player turns away
    if (this.rainbow.visible) {
      const dx = this.rainbow.position.x - px, dz = this.rainbow.position.z - pz;
      const d = Math.hypot(dx, dz);
      if (d < 900 || d > 3200) this.rainbowOn = false;
    }
  }

  // ------------------------------------------------------------------ frame
  update(dt: number, plane: THREE.Vector3, fx: number, fz: number, camera: THREE.Camera) {
    this.elapsed += dt;
    this.time = (this.time + dt / this.dayLength) % 1;
    this.updateSky();
    this.chunks.update(plane.x, plane.z, fx, fz);
    this.sky.position.copy(camera.position);
    this.water.position.set(Math.round(camera.position.x / 50) * 50, WATER_LEVEL, Math.round(camera.position.z / 50) * 50);
    this.normalTex.offset.set(this.elapsed * 0.006, this.elapsed * 0.01);
    this.chunks.fallMat.uniforms.uTime.value = this.elapsed;
    this.sun.position.copy(plane).addScaledVector(this.sunDir, 300);
    this.sun.target.position.copy(plane);
    this.updateClouds(dt, plane.x, plane.z, fx, fz);
    this.updateRings(dt, plane, fx, fz);
    this.updateBalloons(dt, plane.x, plane.z, fx, fz);
    this.updateBirds(dt, plane.x, plane.z, fx, fz);
    this.updateIslands(dt, plane.x, plane.z, fx, fz);
    this.updateTraffic(dt, plane.x, plane.z, fx, fz);
    this.updateRainbow(dt, plane.x, plane.z, fx, fz);
    this.smoke.update(dt);
    this.sparkle.update(dt);
    // obstacle spheres for the flight assistant
    this.spheres.length = 0;
    for (const i of this.islands) if (i.obj.visible) this.spheres.push({ x: i.center.x, y: i.center.y, z: i.center.z, r: 72 });
    for (const b of this.balloons) if (b.obj.visible) this.spheres.push({ x: b.obj.position.x, y: b.obj.position.y - 6, z: b.obj.position.z, r: 22 });
    for (const t of this.traffic) if (t.plane.object.visible) this.spheres.push({ x: t.plane.object.position.x, y: t.plane.object.position.y, z: t.plane.object.position.z, r: 22 });
    for (const f of this.flocks) this.spheres.push({ x: f.center.x, y: f.center.y, z: f.center.z - 6, r: 18 });
  }
}

function makeWaterNormal(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas'); c.width = c.height = S;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  const h = (x: number, y: number) => {
    let v = 0;
    for (let k = 1; k <= 4; k++) v += Math.sin((x * k * 2 + y * (5 - k)) * (Math.PI * 2 / S) + k) / k + Math.cos((y * k * 3 - x * k) * (Math.PI * 2 / S) + k * 2) / k;
    return v;
  };
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const dx = h(x + 1, y) - h(x - 1, y), dy = h(x, y + 1) - h(x, y - 1);
    const n = new THREE.Vector3(-dx, -dy, 2).normalize();
    const i = (y * S + x) * 4;
    img.data[i] = (n.x * 0.5 + 0.5) * 255; img.data[i + 1] = (n.y * 0.5 + 0.5) * 255; img.data[i + 2] = (n.z * 0.5 + 0.5) * 255; img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(36, 36);
  return t;
}
