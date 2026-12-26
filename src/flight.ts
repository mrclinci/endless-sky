import { obstacleHeight, heightAt } from './terrain';
import { clamp, damp, lerp } from './noise';
import type { AircraftDef } from './aircraft';

export interface SphereObstacle { x: number; y: number; z: number; r: number; }
export interface Attractor { x: number; y: number; z: number; }

export type ControlMode = 'easy' | 'free';

const CLEAR = 32;          // minimum clearance over anything (units)
const CRUISE_AGL = 85;     // preferred height above the ground in Super Easy
const CEILING = 820;

/**
 * Arcade flight model with a protective "guardian" assistant.
 * The aircraft can never hit anything: terrain, water and buildings are looked
 * up ahead and the aircraft climbs early and gently; a last-resort floor keeps it
 * above everything even in the worst case.
 */
export class Flight {
  x = 0; y = 120; z = 0;
  yaw = 0;       // heading; forward = (sin yaw, 0, cos yaw)
  pitch = 0;     // + nose up
  bank = 0;      // + right wing down
  speed = 60;
  vy = 0;
  trick = -1;    // barrel roll progress (-1 = none)
  trickRoll = 0;
  turbo = 0;     // 0..1 smoothed
  mode: ControlMode = 'easy';
  def!: AircraftDef;
  targetAlt = 120;
  avoidYaw = 0;
  // diagnostics for testing
  minClearance = Infinity;
  assistActive = 0;

  setAircraft(def: AircraftDef) { this.def = def; }

  get fx() { return Math.sin(this.yaw); }
  get fz() { return Math.cos(this.yaw); }

  startTrick() { if (this.trick < 0) this.trick = 0; }

  /** Highest obstacle along the predicted path for the next few seconds. */
  private lookAhead(yawRate: number): number {
    let m = -Infinity;
    const sp = Math.max(this.speed, 40);
    let yaw = this.yaw, x = this.x, z = this.z, t = 0;
    while (t <= 4.6) {                    // ~4.5 s ahead, dense near the aircraft
      const dt = t < 2 ? 0.1 : 0.2;
      const h = obstacleHeight(x, z);
      m = Math.max(m, t < 2.5 ? h : h - 6);
      // side samples for wingspan / turn uncertainty
      const w = 16 + t * 6;
      const sx = Math.cos(yaw) * w, sz = -Math.sin(yaw) * w;
      m = Math.max(m, obstacleHeight(x + sx, z + sz) - 3, obstacleHeight(x - sx, z - sz) - 3);
      yaw += yawRate * dt;
      x += Math.sin(yaw) * sp * dt; z += Math.cos(yaw) * sp * dt;
      t += dt;
    }
    return m;
  }

  update(dt: number, steer: number, pitchIn: number, turbo: boolean, spheres: SphereObstacle[], attract: Attractor | null) {
    const d = this.def;
    dt = Math.min(dt, 0.05);
    // ---- speed (never stalls) ----
    this.turbo += ((turbo ? 1 : 0) - this.turbo) * damp(turbo ? 2.2 : 1.4, dt);
    const targetSpeed = d.speed * (1 + this.turbo * 0.85) * (1 - Math.max(0, this.pitch) * 0.25);
    this.speed += (targetSpeed - this.speed) * damp(1.2, dt);
    this.speed = Math.max(this.speed, d.speed * 0.75);

    // ---- obstacle spheres (floating islands, balloons): steer around ----
    let avoidYawTarget = 0, sphereAlt: number | null = null;
    const fx = this.fx, fz = this.fz;
    for (const s of spheres) {
      const dx = s.x - this.x, dz = s.z - this.z;
      const ahead = dx * fx + dz * fz;
      if (ahead < -s.r || ahead > 500 + s.r) continue;
      const side = dx * fz - dz * fx; // + means obstacle on the left (x is left)
      const margin = s.r + 30;
      const lateral = Math.abs(side);
      if (lateral > margin) continue;
      const dy = this.y - s.y;
      if (Math.abs(dy) > margin) continue;
      const urgency = clamp(1 - ahead / (500 + s.r), 0, 1) * (1 - lateral / margin);
      // turn away from it (towards the side we are already on)
      avoidYawTarget += (side >= 0 ? -1 : 1) * urgency * 0.9;
      // and pass over or under
      const over = s.y + s.r + 35, under = s.y - s.r - 35;
      const groundHere = obstacleHeight(s.x, s.z) + CLEAR + 20;
      const want = dy > -s.r * 0.3 || under < groundHere ? over : under;
      sphereAlt = sphereAlt === null ? want : Math.max(sphereAlt, want);
    }
    this.avoidYaw += (avoidYawTarget - this.avoidYaw) * damp(3, dt);

    // ---- gentle helper: drift towards a ring if it is roughly ahead ----
    let attractYaw = 0, attractAlt: number | null = null;
    if (attract) {
      const dx = attract.x - this.x, dz = attract.z - this.z;
      const dist = Math.hypot(dx, dz);
      const ang = Math.atan2(dx, dz) - this.yaw;
      const a = Math.atan2(Math.sin(ang), Math.cos(ang));
      if (dist < 700 && Math.abs(a) < 0.45 && dist > 15) {
        attractYaw = clamp(a * 0.9, -0.3, 0.3) * (Math.abs(steer) < 0.25 ? 1 : 0.3);
        attractAlt = attract.y;
      }
    }

    // ---- roll / heading ----
    let steerEff = this.trick >= 0 ? 0 : steer;
    const bankTarget = steerEff * d.bank;
    this.bank += (bankTarget - this.bank) * damp(d.agility * (Math.abs(bankTarget) < Math.abs(this.bank) ? 0.8 : 1), dt);
    this.bank = clamp(this.bank, -1.2, 1.2); // recover from any extreme angle
    const yawRate = -d.turn * Math.sin(this.bank) / Math.sin(d.bank) + this.avoidYaw + attractYaw;
    this.yaw += yawRate * dt;

    // ---- altitude assistant ----
    const ground = heightAt(this.x, this.z);
    const ahead = this.lookAhead(yawRate);
    const safeFloor = Math.max(ahead, obstacleHeight(this.x, this.z)) + CLEAR;
    let desiredVy: number;
    const climbMax = 26 + this.speed * 0.25;
    if (this.mode === 'easy') {
      let alt = Math.max(safeFloor + 12, Math.max(ground, 0) + CRUISE_AGL);
      if (attractAlt !== null) alt = Math.max(safeFloor + 4, lerp(alt, attractAlt, 0.85));
      if (sphereAlt !== null) alt = Math.max(safeFloor, sphereAlt);
      alt = Math.min(alt, Math.max(CEILING, safeFloor + 10));
      this.targetAlt += (alt - this.targetAlt) * damp(alt > this.targetAlt ? 2.0 : 0.6, dt);
      desiredVy = clamp((this.targetAlt - this.y) * 0.9, -climbMax * 0.8, climbMax);
    } else {
      desiredVy = pitchIn * climbMax;
      if (sphereAlt !== null) desiredVy = clamp((sphereAlt - this.y) * 0.8, -climbMax, climbMax);
      if (this.y > CEILING + 150) desiredVy = Math.min(desiredVy, -(this.y - CEILING - 150) * 0.5);
      this.targetAlt = this.y;
    }
    // the guardian: never go below the safe floor
    const deficit = safeFloor - this.y;
    if (deficit > -15) {
      const need = clamp((deficit + 15) * 1.5, 0, climbMax * 2.2);
      if (need > desiredVy) { desiredVy = lerp(desiredVy, need, clamp((deficit + 15) / 20, 0, 1)); this.assistActive = 1; }
    } else this.assistActive = Math.max(0, this.assistActive - dt);

    if (this.trick >= 0) desiredVy = Math.max(desiredVy, 6);

    const pitchTarget = clamp(Math.atan2(desiredVy, this.speed), -0.42, 0.75);
    this.pitch += (pitchTarget - this.pitch) * damp(deficit > -15 ? 4.5 : 2.6, dt);
    this.vy = this.speed * Math.sin(this.pitch);

    // ---- integrate ----
    const hs = this.speed * Math.cos(this.pitch);
    this.x += Math.sin(this.yaw) * hs * dt;
    this.z += Math.cos(this.yaw) * hs * dt;
    this.y += this.vy * dt;

    // last-resort floor: physically impossible to touch anything
    const hardFloor = obstacleHeight(this.x, this.z) + 12;
    if (this.y < hardFloor) { this.y = lerp(this.y, hardFloor, 0.5); if (this.y < hardFloor - 2) this.y = hardFloor - 2; }
    for (const s of spheres) {
      const dx = this.x - s.x, dy = this.y - s.y, dz = this.z - s.z;
      const dd = Math.hypot(dx, dy, dz), rr = s.r + 8;
      if (dd < rr && dd > 0.01) { const k = (rr - dd) / dd; this.x += dx * k; this.y += dy * k; this.z += dz * k; }
    }
    this.minClearance = Math.min(this.minClearance, this.y - obstacleHeight(this.x, this.z));

    // ---- barrel roll ----
    if (this.trick >= 0) {
      this.trick += dt / 1.7;
      const t = clamp(this.trick, 0, 1);
      const e = t * t * (3 - 2 * t);
      this.trickRoll = e * Math.PI * 2;
      if (this.trick >= 1) { this.trick = -1; this.trickRoll = 0; }
    }
  }
}
