import * as T from "three";

/** Tyre tracks: continuous ribbons pressed into the sand behind each wheel. */
const LIFE = 50;
type Trail = {
  p: T.Vector3;
  l: T.Vector3;
  r: T.Vector3;
  strength: number;
  along: number;
};
export class Tracks {
  private pos: T.BufferAttribute;
  private info: T.BufferAttribute;
  private head = 0;
  private trails = new Map<string, Trail>();
  private time = { value: 0 };
  readonly mesh: T.Mesh;
  constructor(private max: number) {
    const g = new T.BufferGeometry(),
      ix = new Uint32Array(max * 6);
    this.pos = new T.BufferAttribute(new Float32Array(max * 12), 3);
    // across (-1 to 1), metres along, strength, time laid
    this.info = new T.BufferAttribute(new Float32Array(max * 16), 4);
    for (const a of [this.pos, this.info]) a.setUsage(T.DynamicDrawUsage);
    for (let i = 0; i < max; i++) {
      const v = i * 4;
      ix.set([v, v + 1, v + 2, v + 1, v + 3, v + 2], i * 6);
    }
    g.setAttribute("position", this.pos);
    g.setAttribute("info", this.info);
    g.setIndex(new T.BufferAttribute(ix, 1));
    this.mesh = new T.Mesh(
      g,
      new T.ShaderMaterial({
        uniforms: { uTime: this.time },
        transparent: true,
        depthWrite: false,
        side: T.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -4,
        vertexShader: `attribute vec4 info; varying vec4 vI; void main(){ vI=info; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
        fragmentShader: /* glsl */ `
varying vec4 vI; uniform float uTime;
void main(){
  float a=abs(vI.x),age=uTime-vI.w;
  float groove=1.-smoothstep(.66,.84,a),berm=smoothstep(.68,.82,a)*(1.-smoothstep(.86,1.,a));
  float tread=smoothstep(.40,.50,abs(fract(vI.y*2.6+a*.55)-.5)*2.);
  float fade=1.-smoothstep(${(LIFE * 0.6).toFixed(1)},${LIFE.toFixed(1)},age);
  float alpha=vI.z*fade*(groove*(.42+.34*tread)+berm*.45);
  if(alpha<.004) discard;
  gl_FragColor=vec4(mix(vec3(.20,.115,.045),vec3(1.,.80,.52),berm),alpha);
}`,
      }),
    );
    this.mesh.frustumCulled = false;
  }
  /** Extend one wheel's track to p. Strength 0 lifts the wheel off. */
  lay(id: string, p: T.Vector3, side: T.Vector3, half: number, k: number) {
    const last = this.trails.get(id);
    if (k <= 0) {
      this.trails.delete(id);
      return;
    }
    const step = last ? last.p.distanceTo(p) : 0;
    if (last && step < 0.32) return;
    const now: Trail = {
      p: p.clone(),
      l: p.clone().addScaledVector(side, -half),
      r: p.clone().addScaledVector(side, half),
      strength: k,
      along: (last?.along ?? 0) + step,
    };
    this.trails.set(id, now);
    if (!last || step > 4) return;
    const i = this.head++ % this.max,
      t = this.time.value;
    last.l.toArray(this.pos.array, i * 12);
    last.r.toArray(this.pos.array, i * 12 + 3);
    now.l.toArray(this.pos.array, i * 12 + 6);
    now.r.toArray(this.pos.array, i * 12 + 9);
    // prettier-ignore
    (this.info.array as Float32Array).set([
      -1, last.along, last.strength, t, 1, last.along, last.strength, t,
      -1, now.along, k, t, 1, now.along, k, t,
    ], i * 16);
    this.pos.addUpdateRange(i * 12, 12);
    this.info.addUpdateRange(i * 16, 16);
    this.pos.needsUpdate = this.info.needsUpdate = true;
  }
  update(time: number) {
    this.time.value = time;
  }
  clear() {
    this.trails.clear();
    (this.info.array as Float32Array).fill(0);
    this.info.clearUpdateRanges();
    this.info.needsUpdate = true;
  }
}

/** Dust clouds and flung grains of sand. */
export class Dust {
  private n = 1300;
  private head = 0;
  private pos = new Float32Array(this.n * 3).fill(-1000);
  private vel = new Float32Array(this.n * 3);
  private look = new Float32Array(this.n * 4); // size, alpha, seed, grain
  private life = new Float32Array(this.n);
  private span = new Float32Array(this.n).fill(1);
  private size = new Float32Array(this.n);
  private strength = new Float32Array(this.n);
  private geo = new T.BufferGeometry();
  readonly mesh: T.Points;
  constructor(sun: T.Vector3) {
    this.geo.setAttribute("position", new T.BufferAttribute(this.pos, 3));
    this.geo.setAttribute("look", new T.BufferAttribute(this.look, 4));
    const pixels = { value: 500 };
    this.mesh = new T.Points(
      this.geo,
      new T.ShaderMaterial({
        uniforms: { uPixels: pixels, uSun: { value: sun } },
        transparent: true,
        depthWrite: false,
        vertexShader: /* glsl */ `
attribute vec4 look; varying vec4 vL; varying vec2 vS; uniform float uPixels; uniform vec3 uSun;
void main(){
  vec4 p=modelViewMatrix*vec4(position,1.); gl_Position=projectionMatrix*p; vL=look;
  vS=normalize((viewMatrix*vec4(uSun,0.)).xy+vec2(0.,1e-3));
  vL.y*=look.w>.5?1.:smoothstep(1.2,3.5,-p.z); // never blind the camera
  gl_PointSize=min(look.x*uPixels*projectionMatrix[1][1]/max(.3,-p.z),420.);
}`,
        fragmentShader: /* glsl */ `
varying vec4 vL; varying vec2 vS;
float h(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float n(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+1.),f.x),f.y); }
void main(){
  vec2 q=(gl_PointCoord*2.-1.)*vec2(1.,-1.); float d=length(q);
  if(d>1.) discard;
  if(vL.w>.5){ gl_FragColor=vec4(.52,.34,.15,vL.y*(1.-smoothstep(.6,1.,d))); return; }
  // Billowing edge, lit from the sun's side and darker underneath.
  float puff=n(q*2.3+vL.z*31.)*.6+n(q*5.+vL.z*57.)*.4;
  float a=smoothstep(1.,.25,d+(puff-.5)*.75);
  float lit=.5+.5*dot(q,vS)+(puff-.5)*.5;
  gl_FragColor=vec4(mix(vec3(.50,.34,.17),vec3(1.05,.88,.62),clamp(lit,0.,1.)),a*vL.y);
}`,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    const s = new T.Vector2();
    this.mesh.onBeforeRender = (r) => {
      pixels.value = r.getDrawingBufferSize(s).y * 0.5;
    };
  }
  emit(
    p: T.Vector3,
    v: T.Vector3,
    size: number,
    alpha: number,
    life: number,
    grain = false,
  ) {
    const i = this.head++ % this.n;
    p.toArray(this.pos, i * 3);
    v.toArray(this.vel, i * 3);
    this.life[i] = this.span[i] = life;
    this.size[i] = size;
    this.strength[i] = alpha;
    this.look[i * 4 + 2] = Math.random();
    this.look[i * 4 + 3] = grain ? 1 : 0;
  }
  update(dt: number) {
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) {
        this.look[i * 4 + 1] = 0;
        this.pos[i * 3 + 1] = -1000;
        continue;
      }
      this.life[i] -= dt;
      const grain = this.look[i * 4 + 3] > 0,
        t = 1 - Math.max(0, this.life[i]) / this.span[i],
        drag = Math.exp(-dt * (grain ? 0.6 : 2.6));
      for (let k = 0; k < 3; k++) {
        this.vel[i * 3 + k] *= drag;
        this.pos[i * 3 + k] += this.vel[i * 3 + k] * dt;
      }
      this.vel[i * 3 + 1] += (grain ? -11 : 0.35) * dt;
      this.look[i * 4] = this.size[i] * (grain ? 1 : 0.4 + 1.6 * Math.sqrt(t));
      this.look[i * 4 + 1] =
        this.strength[i] *
        (grain ? 1 - t * t : Math.min(1, t * 9) * (1 - t) ** 1.3);
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.look.needsUpdate = true;
  }
}

/** Soft dark patch that seats a car on the ground whatever the sun angle. */
export function contactShadow() {
  const m = new T.Mesh(
    new T.PlaneGeometry(3.1, 5.4).rotateX(-Math.PI / 2),
    new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -8,
      vertexShader: `varying vec2 vP; void main(){ vP=position.xz; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: /* glsl */ `
varying vec2 vP;
void main(){
  vec2 q=abs(vP)-vec2(.62,1.55); float d=length(max(q,0.));
  float body=1.-smoothstep(0.,.95,d);
  vec2 w=(abs(vP)-vec2(.90,1.26))/vec2(.34,.50);
  float tyre=exp(-dot(w,w)*1.6);
  gl_FragColor=vec4(.045,.03,.02,clamp(body*body*.62+tyre*.5,0.,.82));
}`,
    }),
  );
  m.position.y = 0.012;
  m.renderOrder = 2;
  return m;
}
