import * as THREE from 'three';
import { damp, lerp } from './noise';
import { obstacleHeight } from './terrain';
import type { Flight } from './flight';

export type CamMode = 'chase' | 'cockpit' | 'cinematic';

/** Comfortable cameras: smooth follow, mostly level horizon, no shake. */
export class CameraRig {
  cam: THREE.PerspectiveCamera;
  mode: CamMode = 'chase';
  reducedMotion = false;
  private pos = new THREE.Vector3(); private look = new THREE.Vector3();
  private camYaw = 0; private roll = 0; private orbit = 0; private t = 0;
  private init = false;
  constructor(aspect: number) {
    this.cam = new THREE.PerspectiveCamera(62, aspect, 0.3, 6000);
    this.cam.rotation.order = 'YXZ';
  }
  snap() { this.init = false; }

  update(dt: number, f: Flight, plane: THREE.Object3D, cockpit: THREE.Vector3, scale: number) {
    this.t += dt;
    const c = this.cam;
    const P = new THREE.Vector3(f.x, f.y, f.z);
    if (!this.init) { this.camYaw = f.yaw; }
    // yaw that lags gently behind the plane for a smooth, wide view of turns
    let dy = f.yaw - this.camYaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.camYaw += dy * damp(this.reducedMotion ? 2.0 : 2.6, dt);
    const fwd = new THREE.Vector3(Math.sin(this.camYaw), 0, Math.cos(this.camYaw));
    const turbo = f.turbo;
    if (this.mode === 'chase') {
      const dist = (22 + turbo * 6) * scale, h = 6.5 * scale;
      const want = P.clone().addScaledVector(fwd, -dist); want.y += h - Math.sin(f.pitch) * dist * 0.5;
      const minY = obstacleHeight(want.x, want.z) + 6; if (want.y < minY) want.y = minY;
      if (!this.init) { this.pos.copy(want); this.init = true; }
      this.pos.lerp(want, damp(5, dt));
      const lookAt = P.clone().addScaledVector(fwd, 30); lookAt.y += 2.5 * scale + Math.sin(f.pitch) * 12;
      this.look.lerp(lookAt, damp(8, dt));
      if (this.look.lengthSq() === 0) this.look.copy(lookAt);
      c.position.copy(this.pos);
      c.lookAt(this.look);
      this.roll = lerp(this.roll, this.reducedMotion ? 0 : -f.bank * 0.12, damp(3, dt));
      c.rotateZ(this.roll);
      c.fov = lerp(c.fov, 62 + (this.reducedMotion ? 0 : turbo * 8), damp(2, dt));
    } else if (this.mode === 'cockpit') {
      plane.updateMatrixWorld();
      const p = cockpit.clone().multiplyScalar(scale).add(new THREE.Vector3(0, 0.35 * scale, -0.6 * scale)).applyMatrix4(plane.matrixWorld);
      c.position.copy(p);
      this.init = true;
      c.rotation.set(f.pitch, f.yaw + Math.PI, 0, 'YXZ');
      const rollK = this.reducedMotion ? 0.15 : 0.35;
      this.roll = lerp(this.roll, -(f.bank + f.trickRoll) * rollK, damp(6, dt));
      c.rotateZ(this.roll);
      c.fov = lerp(c.fov, 70, damp(2, dt));
    } else {
      // cinematic: slow orbit with gentle height changes
      this.orbit += dt * (this.reducedMotion ? 0.08 : 0.14);
      const r = 38 * scale + Math.sin(this.t * 0.11) * 10;
      const a = this.camYaw + Math.PI * 0.75 + Math.sin(this.orbit) * 1.6;
      const want = P.clone().add(new THREE.Vector3(Math.sin(a) * r, 8 + Math.sin(this.t * 0.17) * 7, Math.cos(a) * r));
      const minY = obstacleHeight(want.x, want.z) + 8; if (want.y < minY) want.y = minY;
      if (!this.init) { this.pos.copy(want); this.init = true; }
      this.pos.lerp(want, damp(2.5, dt));
      this.look.lerp(P, damp(6, dt));
      c.position.copy(this.pos);
      c.lookAt(this.look);
      c.fov = lerp(c.fov, 55, damp(2, dt));
    }
    c.updateProjectionMatrix();
  }
}
