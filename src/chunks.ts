import * as THREE from 'three';
import { biomeWeights, heightAt, colorAt, buildingAt, BUILDING_CELL, BIOME_COUNT, Biome } from './terrain';
import { hash2, noise2, smoothstep } from './noise';
import * as P from './props';

export const CHUNK = 400;

type PropKind = 'round' | 'pine' | 'snowpine' | 'palm' | 'cactus' | 'rock' | 'building';
const CAP: Record<PropKind, number> = { round: 140, pine: 140, snowpine: 80, palm: 60, cactus: 50, rock: 40, building: 60 };

interface Chunk {
  key: string; cx: number; cz: number;
  terrain: THREE.Mesh;
  props: Partial<Record<PropKind, THREE.InstancedMesh>>;
  falls: THREE.Mesh[];
}

export class ChunkManager {
  group = new THREE.Group();
  private chunks = new Map<string, Chunk>();
  private geoPool: THREE.BufferGeometry[] = [];
  private instPool: Record<PropKind, THREE.InstancedMesh[]> = { round: [], pine: [], snowpine: [], palm: [], cactus: [], rock: [], building: [] };
  private propGeo: Record<PropKind, THREE.BufferGeometry>;
  private propMat: THREE.MeshLambertMaterial;
  private buildMat: THREE.MeshLambertMaterial;
  private terrainMat: THREE.MeshLambertMaterial;
  fallMat: THREE.ShaderMaterial;
  private fallGeo = new THREE.PlaneGeometry(1, 1, 1, 1);
  radius = 4;
  segments = 24;
  density = 1;
  shadows = true;
  private queue: [number, number][] = [];

  constructor() {
    this.terrainMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.propMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    this.buildMat = P.buildingMaterial();
    this.propGeo = {
      round: P.roundTree(), pine: P.pineTree(), snowpine: P.snowPine(), palm: P.palmTree(),
      cactus: P.cactus(), rock: P.rock(), building: P.building(),
    };
    this.fallMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: true,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uTime: { value: 0 } }]),
      vertexShader: `varying vec2 vUv;
        #include <fog_pars_vertex>
        void main(){ vUv=uv; vec4 mvPosition = modelViewMatrix*vec4(position,1.0); gl_Position=projectionMatrix*mvPosition;
        #include <fog_vertex>
        }`,
      fragmentShader: `uniform float uTime; varying vec2 vUv;
        #include <fog_pars_fragment>
        void main(){
          float x=vUv.x; float edge=smoothstep(0.0,0.18,x)*smoothstep(1.0,0.82,x);
          float s=fract(vUv.y*6.0+uTime*1.3+sin(x*40.0)*0.15);
          float streak=0.65+0.35*sin(x*55.0+s*6.2831);
          vec3 col=mix(vec3(0.55,0.8,1.0),vec3(1.0),streak);
          gl_FragColor=vec4(col, edge*0.85);
          #include <fog_fragment>
        }`,
    });
  }

  setQuality(level: number) {
    this.radius = level >= 2 ? 4 : 3;
    this.density = level >= 2 ? 1 : level === 1 ? 0.7 : 0.45;
    this.shadows = level >= 1;
  }

  /** Call every frame. Builds at most a few chunks per frame so there are never loading pauses. */
  update(px: number, pz: number, fx: number, fz: number, budgetMs = 5) {
    const ax = px + fx * CHUNK * 0.8, az = pz + fz * CHUNK * 0.8; // bias ahead
    const ccx = Math.floor(ax / CHUNK), ccz = Math.floor(az / CHUNK);
    const r = this.radius;
    const want = new Set<string>();
    const missing: [number, number, number][] = [];
    for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
      if (i * i + j * j > r * r + 1) continue;
      const cx = ccx + i, cz = ccz + j, key = cx + ',' + cz;
      want.add(key);
      if (!this.chunks.has(key)) {
        const dx = (cx + 0.5) * CHUNK - px, dz = (cz + 0.5) * CHUNK - pz;
        missing.push([cx, cz, dx * dx + dz * dz]);
      }
    }
    for (const [key, ch] of this.chunks) {
      const [cx, cz] = key.split(',').map(Number);
      if (!want.has(key) && (Math.abs(cx - ccx) > r + 1 || Math.abs(cz - ccz) > r + 1)) this.release(ch);
    }
    missing.sort((a, b) => a[2] - b[2]);
    const t0 = performance.now();
    for (const m of missing) {
      this.build(m[0], m[1]);
      if (performance.now() - t0 > budgetMs) break;
    }
  }

  /** Synchronously build everything around a point (used once before take-off). */
  warm(px: number, pz: number) {
    this.update(px, pz, 0, 1, 1e9);
  }

  get count() { return this.chunks.size; }

  private release(ch: Chunk) {
    this.group.remove(ch.terrain);
    this.geoPool.push(ch.terrain.geometry);
    for (const k of Object.keys(ch.props) as PropKind[]) {
      const im = ch.props[k]!;
      this.group.remove(im);
      this.instPool[k].push(im);
    }
    for (const f of ch.falls) { this.group.remove(f); f.geometry !== this.fallGeo && f.geometry.dispose(); }
    this.chunks.delete(ch.key);
  }

  private getInst(kind: PropKind): THREE.InstancedMesh {
    const im = this.instPool[kind].pop();
    if (im) return im;
    const m = new THREE.InstancedMesh(this.propGeo[kind], kind === 'building' ? this.buildMat : this.propMat, CAP[kind]);
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(CAP[kind] * 3), 3);
    m.frustumCulled = true;
    return m;
  }

  private build(cx: number, cz: number) {
    const N = this.segments, S = CHUNK, x0 = cx * S, z0 = cz * S;
    let geo = this.geoPool.pop();
    const vcount = (N + 1) * (N + 1);
    if (!geo || geo.attributes.position.count !== vcount) {
      geo?.dispose();
      geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(vcount * 3), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(vcount * 3), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(vcount * 3), 3));
      const idx: number[] = [];
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        const a = i * (N + 1) + j, b = a + 1, c = a + N + 1, d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
      geo.setIndex(idx);
    }
    const pos = geo.attributes.position.array as Float32Array;
    const col = geo.attributes.color.array as Float32Array;
    const w = new Float32Array(BIOME_COUNT);
    const hs = new Float32Array(vcount);
    const ws: Float32Array[] = [];
    const step = S / N;
    for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
      const k = i * (N + 1) + j;
      const x = x0 + j * step, z = z0 + i * step;
      biomeWeights(x, z, w);
      const h = heightAt(x, z, w);
      hs[k] = h;
      ws.push(w.slice());
      pos[k * 3] = j * step; pos[k * 3 + 1] = h; pos[k * 3 + 2] = i * step;
    }
    const rgb: [number, number, number] = [0, 0, 0];
    for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
      const k = i * (N + 1) + j;
      const hl = j > 0 ? hs[k - 1] : hs[k], hr = j < N ? hs[k + 1] : hs[k];
      const hu = i > 0 ? hs[k - N - 1] : hs[k], hd = i < N ? hs[k + N + 1] : hs[k];
      const slope = Math.min(1, Math.hypot(hr - hl, hd - hu) / (2 * step) / 1.2);
      colorAt(x0 + j * step, z0 + i * step, hs[k], slope, ws[k], rgb);
      col[k * 3] = rgb[0]; col[k * 3 + 1] = rgb[1]; col[k * 3 + 2] = rgb[2];
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    const mesh = new THREE.Mesh(geo, this.terrainMat);
    mesh.position.set(x0, 0, z0);
    mesh.receiveShadow = this.shadows;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);

    const ch: Chunk = { key: cx + ',' + cz, cx, cz, terrain: mesh, props: {}, falls: [] };
    this.scatter(ch, x0, z0);
    this.waterfalls(ch, x0, z0);
    this.chunks.set(ch.key, ch);
  }

  private scatter(ch: Chunk, x0: number, z0: number) {
    const counts: Record<PropKind, number> = { round: 0, pine: 0, snowpine: 0, palm: 0, cactus: 0, rock: 0, building: 0 };
    const meshes: Partial<Record<PropKind, THREE.InstancedMesh>> = {};
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), color = new THREE.Color();
    const up = new THREE.Vector3(0, 1, 0);
    const w = new Float32Array(BIOME_COUNT);
    const add = (kind: PropKind, x: number, y: number, z: number, sc: number, sy: number, rot: number, c: THREE.Color) => {
      if (counts[kind] >= CAP[kind]) return;
      let im = meshes[kind];
      if (!im) { im = meshes[kind] = this.getInst(kind); }
      q.setFromAxisAngle(up, rot);
      p.set(x, y, z); s.set(sc, sy, sc);
      m4.compose(p, q, s);
      im.setMatrixAt(counts[kind], m4);
      im.setColorAt(counts[kind], c);
      counts[kind]++;
    };
    // vegetation
    const G = 20, step = CHUNK / G;
    for (let i = 0; i < G; i++) for (let j = 0; j < G; j++) {
      const ci = Math.floor(x0 / step) + j, cj = Math.floor(z0 / step) + i;
      if (hash2(ci, cj, 1) > this.density * 0.9) continue;
      const x = x0 + (j + hash2(ci, cj, 2)) * step, z = z0 + (i + hash2(ci, cj, 3)) * step;
      biomeWeights(x, z, w);
      const h = heightAt(x, z, w);
      if (h < 3) continue;
      const dens = noise2(x / 300, z / 300) * 0.5 + 0.5;
      const r = hash2(ci, cj, 4);
      // pick biome by weighted random
      let acc = 0, b = 0; const pick = hash2(ci, cj, 5);
      for (let k = 0; k < BIOME_COUNT; k++) { acc += w[k]; if (pick <= acc) { b = k; break; } }
      const sc = 0.8 + r * 1.2;
      const rot = hash2(ci, cj, 6) * 6.28;
      const tint = 0.85 + hash2(ci, cj, 8) * 0.3;
      color.setRGB(tint, tint, tint);
      // slope check
      const hx = heightAt(x + 4, z), hz = heightAt(x, z + 4);
      const slope = Math.hypot(hx - h, hz - h) / 4;
      if (slope > 0.9) continue;
      switch (b) {
        case Biome.Ocean:
          if (h < 30 && dens > 0.25) add('palm', x, h - 0.3, z, sc, sc, rot, color);
          else if (dens > 0.5) add('round', x, h - 0.3, z, sc, sc, rot, color);
          break;
        case Biome.Mountain:
          if (h > 300) { if (r < 0.2) add('rock', x, h, z, sc, sc, rot, color); }
          else if (h > 180) { if (dens > 0.3) add('snowpine', x, h - 0.3, z, sc, sc, rot, color); }
          else if (dens > 0.2) add('pine', x, h - 0.3, z, sc * 1.2, sc * 1.2, rot, color);
          break;
        case Biome.Valley:
          if (dens > 0.45) add(r < 0.5 ? 'round' : 'pine', x, h - 0.3, z, sc, sc, rot, color);
          else if (r < 0.15) add('round', x, h - 0.3, z, sc, sc, rot, color);
          break;
        case Biome.Desert:
          if (r < 0.3) add('cactus', x, h - 0.2, z, sc, sc, rot, color);
          else if (r < 0.4) add('rock', x, h, z, sc * 1.3, sc, rot, color.setRGB(1.05, 0.8, 0.65));
          break;
        case Biome.City:
          if (r < 0.25) add('round', x, h - 0.3, z, sc * 0.8, sc * 0.8, rot, color);
          break;
      }
    }
    // city buildings on a fixed grid (deterministic so the flight assistant can "see" them)
    const bc0 = Math.floor(x0 / BUILDING_CELL), bz0 = Math.floor(z0 / BUILDING_CELL);
    const cells = Math.ceil(CHUNK / BUILDING_CELL);
    const pastel = [0xffd1dc, 0xc6e2ff, 0xfff1b3, 0xd4f5c9, 0xe8d4ff, 0xffe0c2, 0xf5f5f5, 0xbfeff0];
    for (let i = 0; i < cells; i++) for (let j = 0; j < cells; j++) {
      const cxI = bc0 + j, czI = bz0 + i;
      const bx = (cxI + 0.5) * BUILDING_CELL, bz = (czI + 0.5) * BUILDING_CELL;
      if (bx < x0 || bx >= x0 + CHUNK || bz < z0 || bz >= z0 + CHUNK) continue;
      const b = buildingAt(cxI, czI);
      if (!b) continue;
      const g = heightAt(bx, bz) - 2;
      color.setHex(pastel[Math.floor(hash2(cxI, czI, 11) * pastel.length)]);
      if (counts.building >= CAP.building) break;
      let im = meshes.building;
      if (!im) im = meshes.building = this.getInst('building');
      m4.compose(p.set(bx + b.ox, g, bz + b.oz), q.identity(), s.set(b.w, b.h + 2, b.d));
      im.setMatrixAt(counts.building, m4);
      im.setColorAt(counts.building, color);
      counts.building++;
    }
    for (const k of Object.keys(meshes) as PropKind[]) {
      const im = meshes[k]!;
      im.count = counts[k];
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      im.castShadow = false;
      im.receiveShadow = this.shadows;
      this.group.add(im);
    }
    ch.props = meshes;
  }

  private waterfalls(ch: Chunk, x0: number, z0: number) {
    const r = hash2(ch.cx, ch.cz, 21);
    if (r > 0.45) return;
    const w = new Float32Array(BIOME_COUNT);
    let best = 0, bx = 0, bz = 0, bdx = 0, bdz = 0;
    for (let t = 0; t < 24; t++) {
      const x = x0 + 30 + hash2(ch.cx, ch.cz, 30 + t) * (CHUNK - 60), z = z0 + 30 + hash2(ch.cx, ch.cz, 60 + t) * (CHUNK - 60);
      biomeWeights(x, z, w);
      if (w[Biome.City] > 0.3 || w[Biome.Ocean] > 0.6) continue;
      const h = heightAt(x, z, w);
      if (h < 40) continue;
      const gx = (heightAt(x + 6, z) - heightAt(x - 6, z)) / 12, gz = (heightAt(x, z + 6) - heightAt(x, z - 6)) / 12;
      const g = Math.hypot(gx, gz);
      if (g > best) { best = g; bx = x; bz = z; bdx = -gx / g; bdz = -gz / g; }
    }
    if (best < 0.7) return;
    const top = heightAt(bx, bz);
    // walk downhill to find the bottom
    let x = bx, z = bz, bottom = top;
    for (let k = 0; k < 12; k++) { x += bdx * 6; z += bdz * 6; bottom = Math.min(bottom, heightAt(x, z)); }
    const drop = top - bottom;
    if (drop < 25) return;
    const m = new THREE.Mesh(this.fallGeo, this.fallMat);
    m.scale.set(16, drop + 4, 1);
    m.position.set(bx + bdx * 3, bottom + drop / 2, bz + bdz * 3);
    m.rotation.y = Math.atan2(bdx, bdz);
    m.renderOrder = 2;
    this.group.add(m);
    ch.falls.push(m);
    void smoothstep;
  }
}
