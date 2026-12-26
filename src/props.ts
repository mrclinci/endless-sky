import * as THREE from 'three';
import { part, merge, cyl, cone, ico, box } from './geom';

const TRUNK = 0x8a5a3b;

export function roundTree() {
  return merge([
    part(cyl(0.5, 0.8, 5, 6), TRUNK, { p: [0, 2.5, 0] }),
    part(ico(3.6, 0), 0x5fbf45, { p: [0, 7, 0] }),
    part(ico(2.6, 0), 0x78d150, { p: [1.6, 8.6, 0.6] }),
  ]);
}
export function pineTree() {
  return merge([
    part(cyl(0.4, 0.6, 3, 6), TRUNK, { p: [0, 1.5, 0] }),
    part(cone(3.6, 5, 7), 0x2f8a4a, { p: [0, 5, 0] }),
    part(cone(2.8, 4.4, 7), 0x38a056, { p: [0, 7.6, 0] }),
    part(cone(1.9, 3.6, 7), 0x44b061, { p: [0, 10, 0] }),
  ]);
}
export function snowPine() {
  return merge([
    part(cyl(0.4, 0.6, 3, 6), TRUNK, { p: [0, 1.5, 0] }),
    part(cone(3.6, 5, 7), 0x2f7a4a, { p: [0, 5, 0] }),
    part(cone(2.8, 4.4, 7), 0xeaf4ff, { p: [0, 7.6, 0] }),
    part(cone(1.9, 3.6, 7), 0xffffff, { p: [0, 10, 0] }),
  ]);
}
export function palmTree() {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 5; i++) parts.push(part(cyl(0.35, 0.45, 2.2, 6), 0xa0784f, { p: [i * 0.25, 1.1 + i * 2.1, 0], r: [0, 0, -0.08 * i] }));
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    parts.push(part(box(0.6, 0.15, 4.2), 0x3fae3a, { p: [1.2 + Math.cos(a) * 2, 10.4, Math.sin(a) * 2], r: [0.35 * Math.sin(a), -a + Math.PI / 2, 0.35 * Math.cos(a)] }));
  }
  parts.push(part(ico(0.5, 0), 0x7a5230, { p: [1.2, 10.1, 0] }));
  return merge(parts);
}
export function cactus() {
  return merge([
    part(cyl(0.7, 0.8, 7, 7), 0x4f9e48, { p: [0, 3.5, 0] }),
    part(cyl(0.45, 0.5, 2.4, 6), 0x4f9e48, { p: [1.3, 3.2, 0], r: [0, 0, Math.PI / 2] }),
    part(cyl(0.45, 0.45, 2.4, 6), 0x4f9e48, { p: [2.3, 4.4, 0] }),
    part(cyl(0.4, 0.45, 2, 6), 0x4f9e48, { p: [-1.1, 4.4, 0], r: [0, 0, Math.PI / 2] }),
    part(cyl(0.4, 0.4, 2, 6), 0x4f9e48, { p: [-2, 5.3, 0] }),
    part(ico(0.4, 0), 0xff7aa8, { p: [0, 7.1, 0] }),
  ]);
}
export function rock() {
  return merge([part(new THREE.DodecahedronGeometry(2.2, 0), 0xa59a90, { p: [0, 0.8, 0], s: [1.4, 0.8, 1] })]);
}
export function building() {
  // unit box sitting on y=0; height scaled per instance
  return merge([
    part(box(1, 1, 1), 0xffffff, { p: [0, 0.5, 0] }),
    part(box(0.7, 0.04, 0.7), 0xdddddd, { p: [0, 1.02, 0] }),
  ]);
}

/** Lambert with procedural windows computed from world position (no textures, no stretching). */
export function buildingMaterial(): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWp;\nvarying vec3 vWn;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        vec4 wp4 = vec4(transformed,1.0);
        #ifdef USE_INSTANCING
          wp4 = instanceMatrix * wp4;
        #endif
        wp4 = modelMatrix * wp4;
        vWp = wp4.xyz;
        #ifdef USE_INSTANCING
          vWn = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
        #else
          vWn = normalize(mat3(modelMatrix) * objectNormal);
        #endif`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWp;\nvarying vec3 vWn;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        if (abs(vWn.y) < 0.5) {
          float hz = abs(vWn.x) > 0.5 ? vWp.z : vWp.x;
          float wy = step(0.45, fract(vWp.y / 5.0)) * step(fract(vWp.y / 5.0), 0.85);
          float wx = step(0.3, fract(hz / 4.0)) * step(fract(hz / 4.0), 0.8);
          float win = wy * wx;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.55, 0.78, 0.95), win * 0.75);
        }`);
  };
  return m;
}
