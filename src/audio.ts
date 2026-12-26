import type { EngineKind } from './aircraft';

/** All sound is synthesised live with Web Audio: soft, gentle, never sudden. */
export class Audio {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private engineBus!: GainNode; private windBus!: GainNode; private musicBus!: GainNode; private fxBus!: GainNode;
  private noise!: AudioBuffer;
  private engineNodes: AudioNode[] = [];
  private engineCtl: { setLevel: (speed: number, turbo: number) => void } | null = null;
  private windFilter!: BiquadFilterNode; private windGain!: GainNode;
  private musicTimer = 0; private musicStep = 0;
  vol = { engine: 0.6, wind: 0.5, music: 0.5 };

  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    // iOS: let sound play even when the ring/silent switch is on (Safari 16.4+)
    const nav = navigator as Navigator & { audioSession?: { type: string } };
    try { if (nav.audioSession) nav.audioSession.type = 'playback'; } catch { /* ignore */ }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = (this.ctx = new AC());
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.ratio.value = 6; comp.attack.value = 0.02; comp.release.value = 0.4;
    this.master = ctx.createGain(); this.master.gain.value = 0;
    this.master.connect(comp).connect(ctx.destination);
    this.master.gain.setTargetAtTime(0.8, ctx.currentTime, 1.5); // gentle fade in
    const bus = () => { const g = ctx.createGain(); g.connect(this.master); return g; };
    this.engineBus = bus(); this.windBus = bus(); this.musicBus = bus(); this.fxBus = bus();
    this.applyVolumes();
    // noise buffer
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { last = last * 0.6 + (Math.random() * 2 - 1) * 0.4; d[i] = last; }
    // wind
    const wn = this.noiseSrc();
    this.windFilter = ctx.createBiquadFilter(); this.windFilter.type = 'lowpass'; this.windFilter.frequency.value = 400; this.windFilter.Q.value = 0.7;
    this.windGain = ctx.createGain(); this.windGain.gain.value = 0.1;
    wn.connect(this.windFilter).connect(this.windGain).connect(this.windBus);
    wn.start();
    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.hidden) this.ctx.suspend(); else this.ctx.resume();
    });
  }

  applyVolumes() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.engineBus.gain.setTargetAtTime(this.vol.engine * 0.5, t, 0.2);
    this.windBus.gain.setTargetAtTime(this.vol.wind * 0.6, t, 0.2);
    this.fxBus.gain.setTargetAtTime(Math.max(0.15, this.vol.wind) * 0.6, t, 0.2);
    this.musicBus.gain.setTargetAtTime(this.vol.music * 0.35, t, 0.2);
  }

  private noiseSrc() {
    const s = this.ctx!.createBufferSource(); s.buffer = this.noise; s.loop = true; return s;
  }

  setEngine(kind: EngineKind, pitch: number) {
    const ctx = this.ctx; if (!ctx) return;
    const t = ctx.currentTime;
    // fade out old engine
    const old = this.engineNodes;
    const oldOut = old[old.length - 1] as GainNode | undefined;
    if (oldOut) { oldOut.gain.setTargetAtTime(0, t, 0.3); setTimeout(() => old.forEach((n) => { try { (n as OscillatorNode).stop?.(); } catch { /* */ } n.disconnect(); }), 1500); }
    const nodes: AudioNode[] = [];
    const out = ctx.createGain(); out.gain.value = 0; out.gain.setTargetAtTime(1, t, 0.6);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.5;
    lp.connect(out); out.connect(this.engineBus);
    const osc = (type: OscillatorType, f: number, g: number) => {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f;
      const gg = ctx.createGain(); gg.gain.value = g; o.connect(gg).connect(lp); o.start(); nodes.push(o, gg); return o;
    };
    let set: (speed: number, turbo: number) => void;
    if (kind === 'prop' || kind === 'vintage' || kind === 'bigprop') {
      const base = (kind === 'vintage' ? 52 : kind === 'bigprop' ? 58 : 70) * pitch;
      const o1 = osc(kind === 'vintage' ? 'square' : 'sawtooth', base, 0.28);
      const o2 = osc('triangle', base * 2.01, 0.12);
      lp.frequency.value = kind === 'vintage' ? 420 : 560;
      // propeller "chop"
      const am = ctx.createGain(); am.gain.value = 0.7;
      lp.disconnect(); lp.connect(am).connect(out);
      const lfo = ctx.createOscillator(); lfo.frequency.value = base / 3.2;
      const depth = ctx.createGain(); depth.gain.value = kind === 'vintage' ? 0.35 : 0.22;
      lfo.connect(depth).connect(am.gain); lfo.start();
      nodes.push(am, lfo, depth);
      set = (s, tb) => {
        const f = base * (0.9 + s * 0.0025 + tb * 0.25);
        o1.frequency.setTargetAtTime(f, ctx.currentTime, 0.3); o2.frequency.setTargetAtTime(f * 2.01, ctx.currentTime, 0.3);
        lfo.frequency.setTargetAtTime(f / 3.2, ctx.currentTime, 0.3);
        lp.frequency.setTargetAtTime(480 + tb * 400, ctx.currentTime, 0.3);
      };
    } else if (kind === 'future') {
      const o1 = osc('sine', 110 * pitch, 0.3), o2 = osc('sine', 110.8 * pitch, 0.3), o3 = osc('triangle', 220 * pitch, 0.08);
      lp.frequency.value = 900;
      const vib = ctx.createOscillator(); vib.frequency.value = 0.3; const vg = ctx.createGain(); vg.gain.value = 3;
      vib.connect(vg); vg.connect(o1.frequency); vg.connect(o3.frequency); vib.start(); nodes.push(vib, vg);
      set = (s, tb) => {
        const f = 110 * pitch * (0.9 + s * 0.002 + tb * 0.35);
        o1.frequency.setTargetAtTime(f, ctx.currentTime, 0.4); o2.frequency.setTargetAtTime(f * 1.007, ctx.currentTime, 0.4); o3.frequency.setTargetAtTime(f * 2, ctx.currentTime, 0.4);
      };
    } else {
      // jets: soft roar + gentle whine
      const n = this.noiseSrc();
      const bp = ctx.createBiquadFilter(); bp.type = 'lowpass'; bp.frequency.value = kind === 'airliner' ? 420 : 650;
      const ng = ctx.createGain(); ng.gain.value = 0.9;
      n.connect(bp).connect(ng).connect(lp); n.start(); nodes.push(n, bp, ng);
      const wh = osc('sine', (kind === 'airliner' ? 900 : 1300) * pitch, 0.025);
      const hum = osc('triangle', 60 * pitch, 0.12);
      lp.frequency.value = 1600;
      set = (s, tb) => {
        bp.frequency.setTargetAtTime((kind === 'airliner' ? 380 : 560) + tb * 500, ctx.currentTime, 0.4);
        wh.frequency.setTargetAtTime((kind === 'airliner' ? 900 : 1300) * pitch * (1 + tb * 0.2), ctx.currentTime, 0.4);
        hum.frequency.setTargetAtTime(60 * pitch * (1 + tb * 0.3), ctx.currentTime, 0.4);
        ng.gain.setTargetAtTime(0.8 + tb * 0.35, ctx.currentTime, 0.4);
      };
    }
    nodes.push(lp, out);
    this.engineNodes = nodes;
    this.engineCtl = { setLevel: set };
  }

  update(dt: number, speed: number, turbo: number, music: boolean) {
    const ctx = this.ctx; if (!ctx) return;
    this.engineCtl?.setLevel(speed, turbo);
    const t = ctx.currentTime;
    this.windFilter.frequency.setTargetAtTime(250 + speed * 4 + turbo * 500, t, 0.5);
    this.windGain.gain.setTargetAtTime(0.06 + speed * 0.0016 + turbo * 0.08, t, 0.5);
    if (music) {
      this.musicTimer -= dt;
      if (this.musicTimer <= 0) { this.musicTimer += 0.5; this.musicTick(); }
    }
  }

  // ---- generative, calm music: slow pad chords + sparse pentatonic notes ----
  private chords = [[261.6, 329.6, 392.0], [220.0, 261.6, 329.6], [174.6, 220.0, 261.6], [196.0, 246.9, 293.7]];
  private scale = [523.3, 587.3, 659.3, 784.0, 880.0, 1046.5];
  private musicTick() {
    const ctx = this.ctx!; const t = ctx.currentTime;
    if (this.musicStep % 16 === 0) {
      const ch = this.chords[(this.musicStep / 16) % 4];
      for (const f of ch) this.tone(f / 2, t, 8.5, 0.05, 'triangle', 2.5, this.musicBus);
    }
    if (this.musicStep % 2 === 0 && Math.random() < 0.38) {
      const f = this.scale[Math.floor(Math.random() * this.scale.length)];
      this.tone(f, t, 2.6, 0.035, 'sine', 0.02, this.musicBus);
    }
    this.musicStep++;
  }

  private tone(f: number, t: number, dur: number, vol: number, type: OscillatorType, attack: number, bus: AudioNode) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator(); o.type = type; o.frequency.value = f;
    const g = ctx.createGain(); g.gain.value = 0;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + attack);
    g.gain.setTargetAtTime(0, t + attack, dur / 4);
    o.connect(g).connect(bus);
    o.start(t); o.stop(t + attack + dur + 0.5);
  }

  /** Pleasant sparkle when flying through a ring. */
  chime(n = 0) {
    const ctx = this.ctx; if (!ctx) return;
    const t = ctx.currentTime;
    const base = [523.3, 659.3, 784.0, 1046.5, 1318.5];
    const shift = [1, 1.122, 1.26, 0.89][n % 4];
    [0, 1, 2, 3].forEach((i) => this.tone(base[i + (n % 2)] * shift, t + i * 0.09, 1.6, 0.07, 'sine', 0.01, this.fxBus));
  }

  /** Soft whoosh for tricks. */
  whoosh() {
    const ctx = this.ctx; if (!ctx) return;
    const t = ctx.currentTime;
    const n = this.noiseSrc();
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.2;
    bp.frequency.setValueAtTime(300, t); bp.frequency.linearRampToValueAtTime(1400, t + 0.8); bp.frequency.linearRampToValueAtTime(400, t + 1.6);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.25, t + 0.5); g.gain.linearRampToValueAtTime(0, t + 1.7);
    n.connect(bp).connect(g).connect(this.fxBus); n.start(t); n.stop(t + 1.8);
  }

  /** Soft "pop" for UI taps. */
  tap() {
    const ctx = this.ctx; if (!ctx) return;
    this.tone(880, ctx.currentTime, 0.4, 0.05, 'sine', 0.005, this.fxBus);
  }
}
