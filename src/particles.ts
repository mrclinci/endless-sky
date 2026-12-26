import * as THREE from 'three';

/** Camera-facing soft particles in a single draw call (smoke, sparkles, mist). */
export class Particles {
  mesh: THREE.Mesh;
  private geo: THREE.InstancedBufferGeometry;
  private pos: Float32Array; private vel: Float32Array; private col: Float32Array; private size: Float32Array;
  private life: Float32Array; private maxLife: Float32Array; private grow: Float32Array; private alpha0: Float32Array;
  private iPos: THREE.InstancedBufferAttribute; private iCol: THREE.InstancedBufferAttribute; private iSize: THREE.InstancedBufferAttribute;
  private n = 0;
  cap: number;
  constructor(cap: number, additive: boolean) {
    this.cap = cap;
    const base = new THREE.PlaneGeometry(1, 1);
    const g = (this.geo = new THREE.InstancedBufferGeometry());
    g.index = base.index; g.setAttribute('position', base.attributes.position); g.setAttribute('uv', base.attributes.uv);
    this.pos = new Float32Array(cap * 3); this.vel = new Float32Array(cap * 3); this.col = new Float32Array(cap * 4);
    this.size = new Float32Array(cap); this.life = new Float32Array(cap); this.maxLife = new Float32Array(cap); this.grow = new Float32Array(cap); this.alpha0 = new Float32Array(cap);
    this.iPos = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.iCol = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.iSize = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('iPos', this.iPos); g.setAttribute('iCol', this.iCol); g.setAttribute('iSize', this.iSize);
    g.instanceCount = 0;
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: true,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog]),
      vertexShader: `attribute vec3 iPos; attribute vec4 iCol; attribute float iSize; varying vec4 vCol; varying vec2 vUv;
        #include <fog_pars_vertex>
        void main(){ vCol=iCol; vUv=uv; vec4 mvPosition=modelViewMatrix*vec4(iPos,1.0); mvPosition.xy+=position.xy*iSize; gl_Position=projectionMatrix*mvPosition;
        #include <fog_vertex>
        }`,
      fragmentShader: `varying vec4 vCol; varying vec2 vUv;
        #include <fog_pars_fragment>
        void main(){ float d=length(vUv-0.5)*2.0; float a=smoothstep(1.0,0.2,d); gl_FragColor=vec4(vCol.rgb, vCol.a*a); if(gl_FragColor.a<0.004) discard;
        #include <fog_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
  }
  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, c: THREE.Color, alpha: number, size: number, grow: number, life: number) {
    if (this.n >= this.cap) return;
    const i = this.n++;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.col[i * 4] = c.r; this.col[i * 4 + 1] = c.g; this.col[i * 4 + 2] = c.b; this.alpha0[i] = alpha;
    this.size[i] = size; this.grow[i] = grow; this.life[i] = 0; this.maxLife[i] = life;
  }
  update(dt: number) {
    let j = 0;
    const P = this.pos, V = this.vel, C = this.col;
    const ip = this.iPos.array as Float32Array, ic = this.iCol.array as Float32Array, is = this.iSize.array as Float32Array;
    for (let i = 0; i < this.n; i++) {
      this.life[i] += dt;
      if (this.life[i] >= this.maxLife[i]) continue;
      if (j !== i) {
        P[j * 3] = P[i * 3]; P[j * 3 + 1] = P[i * 3 + 1]; P[j * 3 + 2] = P[i * 3 + 2];
        V[j * 3] = V[i * 3]; V[j * 3 + 1] = V[i * 3 + 1]; V[j * 3 + 2] = V[i * 3 + 2];
        C[j * 4] = C[i * 4]; C[j * 4 + 1] = C[i * 4 + 1]; C[j * 4 + 2] = C[i * 4 + 2];
        this.alpha0[j] = this.alpha0[i]; this.size[j] = this.size[i]; this.grow[j] = this.grow[i]; this.life[j] = this.life[i]; this.maxLife[j] = this.maxLife[i];
      }
      const drag = Math.exp(-dt * 1.2);
      V[j * 3] *= drag; V[j * 3 + 1] *= drag; V[j * 3 + 2] *= drag;
      P[j * 3] += V[j * 3] * dt; P[j * 3 + 1] += V[j * 3 + 1] * dt; P[j * 3 + 2] += V[j * 3 + 2] * dt;
      this.size[j] += this.grow[j] * dt;
      const t = this.life[j] / this.maxLife[j];
      const a = this.alpha0[j] * Math.min(1, t * 8) * (1 - t) * (1 - t);
      ip[j * 3] = P[j * 3]; ip[j * 3 + 1] = P[j * 3 + 1]; ip[j * 3 + 2] = P[j * 3 + 2];
      ic[j * 4] = C[j * 4]; ic[j * 4 + 1] = C[j * 4 + 1]; ic[j * 4 + 2] = C[j * 4 + 2]; ic[j * 4 + 3] = a;
      is[j] = this.size[j];
      j++;
    }
    this.n = j;
    this.geo.instanceCount = j;
    this.iPos.needsUpdate = true; this.iCol.needsUpdate = true; this.iSize.needsUpdate = true;
    this.iPos.clearUpdateRanges(); this.iPos.addUpdateRange(0, j * 3);
    this.iCol.clearUpdateRanges(); this.iCol.addUpdateRange(0, j * 4);
    this.iSize.clearUpdateRanges(); this.iSize.addUpdateRange(0, j);
  }
}
