import { clamp } from './noise';

/**
 * Tilt controls for iPad (DeviceOrientation), with touch and keyboard fallbacks.
 * Orientation is converted into a gravity vector in *screen* coordinates, so it
 * works in either landscape direction (and portrait) without special cases.
 */
export class Input {
  steer = 0;        // -1 (left) .. 1 (right)
  pitch = 0;        // -1 (dive) .. 1 (climb)
  turbo = false;
  gyroAvailable = false;
  gyroActive = false;
  sensitivity = 1;  // 0.5 .. 2
  invert = false;   // safety net if a device reports reversed axes
  touchSteer = 0;
  touchPitch = 0;
  private keys = new Set<string>();
  private rawRoll = 0; private rawPitch = 0;
  private hasReading = false;
  private neutralRoll = 0; private neutralPitch = 0.6;
  private calibrating = 0; private calSum = [0, 0, 0];
  private smRoll = 0; private smPitch = 0;
  private lastEvent = 0;
  onTrick?: () => void;
  onCamera?: () => void;

  constructor() {
    window.addEventListener('keydown', (e) => {
      this.keys.add(e.key.toLowerCase());
      if (e.key === 'r' || e.key === 'R') this.onTrick?.();
      if (e.key === 'c' || e.key === 'C') this.onCamera?.();
      if (e.key === ' ') e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));
    window.addEventListener('blur', () => this.keys.clear());
    this.gyroAvailable = typeof window.DeviceOrientationEvent !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0);
  }

  /** Must be called from a user gesture (the Play button) on iOS. */
  async requestGyro(): Promise<boolean> {
    const DOE = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
    if (!this.gyroAvailable) return false;
    try {
      if (DOE && typeof DOE.requestPermission === 'function') {
        const r = await DOE.requestPermission();
        if (r !== 'granted') return false;
      }
    } catch { return false; }
    window.addEventListener('deviceorientation', (e) => this.onOrient(e));
    this.recalibrate();
    return true;
  }

  recalibrate() { this.calibrating = 0.6; this.calSum = [0, 0, 0]; }

  private screenAngle(): number {
    const so = (screen as Screen & { orientation?: { angle: number } }).orientation;
    if (so && typeof so.angle === 'number') return so.angle;
    const wo = (window as unknown as { orientation?: number }).orientation;
    return typeof wo === 'number' ? wo : 0;
  }

  private onOrient(e: DeviceOrientationEvent) {
    if (e.beta === null || e.gamma === null) return;
    const b = (e.beta * Math.PI) / 180, g = (e.gamma * Math.PI) / 180;
    // "up" (opposite gravity) in device coordinates
    const ux = -Math.sin(g) * Math.cos(b), uy = Math.sin(b), uz = Math.cos(g) * Math.cos(b);
    // rotate into screen coordinates
    const a = (this.screenAngle() * Math.PI) / 180;
    const sx = ux * Math.cos(a) - uy * Math.sin(a);
    const sy = ux * Math.sin(a) + uy * Math.cos(a);
    // roll: how much "up" leans sideways on screen; pitch: tilt of the screen toward/away
    this.rawRoll = Math.asin(clamp(-sx, -1, 1));
    this.rawPitch = Math.atan2(sy, uz);
    this.hasReading = true;
    this.gyroActive = true;
    this.lastEvent = performance.now();
  }

  update(dt: number) {
    // calibration: average readings for a short moment after Play / recalibrate
    if (this.hasReading && this.calibrating > 0) {
      this.calibrating -= dt;
      this.calSum[0] += this.rawRoll; this.calSum[1] += this.rawPitch; this.calSum[2]++;
      if (this.calibrating <= 0 && this.calSum[2] > 0) {
        this.neutralRoll = this.calSum[0] / this.calSum[2];
        this.neutralPitch = this.calSum[1] / this.calSum[2];
        this.smRoll = this.smPitch = 0;
      }
    }
    if (performance.now() - this.lastEvent > 1500) this.gyroActive = false;

    let steer = 0, pitch = 0;
    if (this.gyroActive && this.calibrating <= 0) {
      let r = this.rawRoll - this.neutralRoll;
      let p = this.rawPitch - this.neutralPitch;
      p = Math.atan2(Math.sin(p), Math.cos(p));
      // very slow auto re-centering so changes of posture never leave the plane turning forever
      this.neutralRoll += r * Math.min(1, dt / 40);
      this.neutralPitch += p * Math.min(1, dt / 30);
      const sm = 1 - Math.exp(-dt * 9);
      this.smRoll += (r - this.smRoll) * sm;
      this.smPitch += (p - this.smPitch) * sm;
      steer = this.curve(this.smRoll, 0.05, 0.42 / this.sensitivity);
      pitch = this.curve(this.smPitch, 0.07, 0.4 / this.sensitivity);
      if (this.invert) { steer = -steer; pitch = -pitch; }
    }
    // touch fallback adds on top
    steer += this.touchSteer; pitch += this.touchPitch;
    // keyboard for desktop testing
    const k = this.keys;
    if (k.has('arrowleft') || k.has('a')) steer -= 1;
    if (k.has('arrowright') || k.has('d')) steer += 1;
    if (k.has('arrowup') || k.has('w')) pitch -= 1;   // push forward = descend
    if (k.has('arrowdown') || k.has('s')) pitch += 1;
    this.steer = clamp(steer, -1, 1);
    this.pitch = clamp(pitch, -1, 1);
    this.keyTurbo = k.has(' ') || k.has('shift');
  }
  keyTurbo = false;

  /** dead zone + smooth response curve */
  private curve(v: number, dead: number, full: number) {
    const s = Math.sign(v), a = Math.abs(v);
    if (a < dead) return 0;
    const t = clamp((a - dead) / (full - dead), 0, 1);
    return s * (t * 0.6 + t * t * 0.4);
  }
}
