import { noise2, fbm, ridged, hash2, smoothstep, clamp } from './noise';

export const WATER_LEVEL = 0;
export const BUILDING_CELL = 64;

export enum Biome { Ocean = 0, Mountain = 1, Valley = 2, Desert = 3, City = 4 }
export const BIOME_COUNT = 5;

// Centers in "climate" space. Weighted with a soft kernel for seamless transitions.
const CENTERS: [number, number][] = [
  [0.0, -0.5],  // tropical ocean & islands
  [0.5, 0.25],  // snowy mountains
  [0.0, 0.05],  // green valleys, forests, rivers
  [-0.5, 0.25], // desert & canyons
  [0.05, 0.55], // city
];
// Offset so the journey starts over tropical islands.
const OX = 1830, OZ = -2400;

export function biomeWeights(x: number, z: number, out: Float32Array): Float32Array {
  const a = noise2((x + OX) / 5200, (z + OZ) / 5200) * 0.75 + noise2((x + OX) / 1700, (z + OZ) / 1700) * 0.12;
  const b = noise2((x + OX) / 4300 + 91.7, (z + OZ) / 4300 - 33.1) * 0.75 + noise2((x + OX) / 1500 - 7, (z + OZ) / 1500 + 3) * 0.12;
  let sum = 0;
  for (let i = 0; i < BIOME_COUNT; i++) {
    const dx = a - CENTERS[i][0], dz = b - CENTERS[i][1];
    const w = Math.exp(-(dx * dx + dz * dz) / 0.028);
    out[i] = w; sum += w;
  }
  if (sum < 1e-6) { out.fill(0); out[Biome.Valley] = 1; return out; }
  for (let i = 0; i < BIOME_COUNT; i++) out[i] /= sum;
  return out;
}

const tmpW = new Float32Array(BIOME_COUNT);

function hOcean(x: number, z: number) {
  const n = fbm(x / 650, z / 650, 4);
  const island = smoothstep(0.18, 0.62, n);
  return -40 + island * 105 + fbm(x / 120, z / 120, 2) * 6 * island;
}
function hMountain(x: number, z: number) {
  const r = ridged(x / 1150, z / 1150, 5);
  return 90 + 520 * r * r * r + fbm(x / 300, z / 300, 2) * 25;
}
function hValley(x: number, z: number) {
  let h = 38 + fbm(x / 900, z / 900, 4) * 55 + fbm(x / 220, z / 220, 2) * 8;
  const river = Math.abs(noise2(x / 1600 + 11, z / 1600 - 5));
  h = h * smoothstep(0.02, 0.09, river) + (-10) * (1 - smoothstep(0.02, 0.09, river));
  return h;
}
function hDesert(x: number, z: number) {
  let h = 22 + fbm(x / 500, z / 500, 3) * 14;
  const m = fbm(x / 950 + 4, z / 950 - 8, 3);
  const mesa = smoothstep(0.05, 0.2, m) * 150;
  const terr = Math.floor(mesa / 38) * 38;
  h += terr + (mesa - terr) * 0.35;
  const c = 1 - Math.abs(noise2(x / 1400 - 20, z / 1400 + 13));
  const carve = smoothstep(0.9, 0.97, c);
  return h * (1 - carve) + (-8) * carve;
}
function hCity(x: number, z: number) {
  return 14 + fbm(x / 1200, z / 1200, 2) * 6;
}

/** Ground height (without buildings). */
export function heightAt(x: number, z: number, w: Float32Array = biomeWeights(x, z, tmpW)): number {
  let h = 0;
  if (w[0] > 0.004) h += w[0] * hOcean(x, z);
  if (w[1] > 0.004) h += w[1] * hMountain(x, z);
  if (w[2] > 0.004) h += w[2] * hValley(x, z);
  if (w[3] > 0.004) h += w[3] * hDesert(x, z);
  if (w[4] > 0.004) h += w[4] * hCity(x, z);
  return h;
}

/** Building height on this city cell (0 = no building). Deterministic. */
export function buildingAt(cx: number, cz: number): { h: number; w: number; d: number; ox: number; oz: number } | null {
  const x = (cx + 0.5) * BUILDING_CELL, z = (cz + 0.5) * BUILDING_CELL;
  const w = biomeWeights(x, z, tmpW);
  const city = w[Biome.City];
  if (city < 0.45) return null;
  const r = hash2(cx, cz, 7);
  if (r < 0.22) return null;
  const core = smoothstep(0.45, 0.95, city);
  const tall = hash2(cx, cz, 9);
  const h = 22 + (40 + 210 * tall * tall) * core;
  return {
    h,
    w: 26 + hash2(cx, cz, 3) * 20,
    d: 26 + hash2(cx, cz, 4) * 20,
    ox: (hash2(cx, cz, 5) - 0.5) * 8,
    oz: (hash2(cx, cz, 6) - 0.5) * 8,
  };
}

/** Highest solid thing at (x,z): ground, water surface or building roof. Used by the flight assistant. */
export function obstacleHeight(x: number, z: number): number {
  const w = biomeWeights(x, z, tmpW);
  let h = Math.max(heightAt(x, z, w), WATER_LEVEL);
  if (w[Biome.City] > 0.4) {
    const cx = Math.floor(x / BUILDING_CELL), cz = Math.floor(z / BUILDING_CELL);
    // check this cell and neighbours (conservative)
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const b = buildingAt(cx + i, cz + j);
      if (b) {
        const bx = (cx + i + 0.5) * BUILDING_CELL, bz = (cz + j + 0.5) * BUILDING_CELL;
        const g = heightAt(bx, bz);
        if (Math.abs(x - bx) < BUILDING_CELL * 0.9 && Math.abs(z - bz) < BUILDING_CELL * 0.9) h = Math.max(h, g + b.h);
      }
    }
  }
  return h;
}

// ---------- Colours ----------
type RGB = [number, number, number];
const C = (hex: number): RGB => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
const SAND = C(0xf2dc9b), WET_SAND = C(0xd9be7a), GRASS = C(0x6cc24a), GRASS2 = C(0x9bd65a), FOREST = C(0x3f9a3a);
const ROCK = C(0x9a8f88), ROCK2 = C(0x7e7570), SNOW = C(0xf8fbff), DESERT = C(0xf0b46a), DESERT2 = C(0xd9844a), MESA = C(0xc8643c);
const CITY = C(0xa9c98a), PARK = C(0x7fcf5f), SEABED = C(0x5fc9c0);

export function colorAt(x: number, z: number, h: number, slope: number, w: Float32Array, out: RGB): RGB {
  out[0] = out[1] = out[2] = 0;
  const v = noise2(x / 90, z / 90) * 0.5 + 0.5;
  const add = (c: RGB, k: number) => { out[0] += c[0] * k; out[1] += c[1] * k; out[2] += c[2] * k; };
  const mix = (a: RGB, b: RGB, t: number, k: number) => {
    out[0] += (a[0] + (b[0] - a[0]) * t) * k; out[1] += (a[1] + (b[1] - a[1]) * t) * k; out[2] += (a[2] + (b[2] - a[2]) * t) * k;
  };
  const beach = 1 - smoothstep(2, 9, h);
  // Ocean / tropical
  if (w[0] > 0.004) {
    if (h < -2) add(SEABED, w[0]);
    else { const g: RGB = [0, 0, 0]; mixInto(g, GRASS2, FOREST, v); mixInto(g, g, SAND, beach); add(g, w[0]); }
  }
  if (w[1] > 0.004) {
    const rockT = smoothstep(0.45, 0.8, slope);
    const snowT = smoothstep(260, 340, h + v * 40) * (1 - smoothstep(0.75, 0.95, slope));
    const g: RGB = [0, 0, 0];
    mixInto(g, FOREST, GRASS, smoothstep(60, 200, h) * 0.5);
    mixInto(g, g, v > 0.5 ? ROCK : ROCK2, Math.max(rockT, smoothstep(150, 260, h) * 0.8));
    mixInto(g, g, SNOW, snowT);
    mixInto(g, g, SAND, beach);
    add(g, w[1]);
  }
  if (w[2] > 0.004) {
    const g: RGB = [0, 0, 0];
    mixInto(g, GRASS, GRASS2, v);
    mixInto(g, g, FOREST, smoothstep(0.55, 0.75, noise2(x / 400, z / 400) * 0.5 + 0.5));
    mixInto(g, g, ROCK, smoothstep(0.6, 0.9, slope));
    mixInto(g, g, WET_SAND, beach);
    add(g, w[2]);
  }
  if (w[3] > 0.004) {
    const g: RGB = [0, 0, 0];
    mixInto(g, DESERT, DESERT2, v * 0.6);
    mixInto(g, g, MESA, Math.max(smoothstep(0.35, 0.7, slope), smoothstep(60, 140, h) * 0.6));
    mixInto(g, g, WET_SAND, beach * 0.5);
    add(g, w[3]);
  }
  if (w[4] > 0.004) {
    const g: RGB = [0, 0, 0];
    mixInto(g, CITY, PARK, v * 0.5);
    mixInto(g, g, SAND, beach);
    add(g, w[4]);
  }
  void mix;
  return out;
}
function mixInto(o: RGB, a: RGB, b: RGB, t: number) {
  o[0] = a[0] + (b[0] - a[0]) * t; o[1] = a[1] + (b[1] - a[1]) * t; o[2] = a[2] + (b[2] - a[2]) * t;
}

export { clamp };
