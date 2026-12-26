import * as T from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

// "Realistic effects": procedural noise, normal maps, roughness maps, ambient
// occlusion, soft shadows, subsurface scattering, planar reflection, caustics,
// fresnel rim light, emissive bloom and ACES tone mapping.
// Everything is generated at load time. No image files are used.

export const WATER_Y = -1.1;
export const LAND = { slope: 0.14, top: -0.1 };
// The coastline: bays, headlands and a spit, clear of the track and the huts.
// The east side stays gentle because the beach props line up along it.
const COAST = [
  [151, -70],
  [153, -20],
  [150, 40],
  [158, 88],
  [181, 122],
  [214, 150],
  [226, 172],
  [210, 180],
  [172, 168],
  [128, 152],
  [78, 141],
  [20, 136],
  [-34, 139],
  [-78, 150],
  [-122, 143],
  [-156, 116],
  [-164, 82],
  [-142, 50],
  [-130, 26],
  [-146, 2],
  [-178, -14],
  [-206, -48],
  [-212, -92],
  [-196, -134],
  [-164, -163],
  [-122, -168],
  [-78, -148],
  [-38, -122],
  [0, -119],
  [30, -140],
  [66, -152],
  [108, -146],
  [142, -122],
  [153, -98],
];
// Two islets offshore: centre x, z and radius.
const ISLETS = [
  [-222, 74, 17],
  [22, 214, 12],
];
// Signed distance to the coast in metres, baked once: negative on land.
const FIELD = { n: 320, x: -330, z: -320, size: 640 };
const coastField = (() => {
  const line = new T.CatmullRomCurve3(
    COAST.map(([x, z]) => new T.Vector3(x, 0, z)),
    true,
    "centripetal",
  ).getPoints(520);
  const { n, x: x0, z: z0, size } = FIELD,
    out = new Float32Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = x0 + ((i + 0.5) * size) / n,
        z = z0 + ((j + 0.5) * size) / n;
      let best = 1e9,
        inside = false;
      for (let k = 0; k < line.length - 1; k++) {
        const a = line[k],
          b = line[k + 1],
          ex = b.x - a.x,
          ez = b.z - a.z,
          t = Math.max(
            0,
            Math.min(
              1,
              ((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez || 1),
            ),
          ),
          dx = x - a.x - ex * t,
          dz = z - a.z - ez * t;
        best = Math.min(best, dx * dx + dz * dz);
        if (a.z > z !== b.z > z && x < (ex * (z - a.z)) / ez + a.x)
          inside = !inside;
      }
      let d = Math.sqrt(best) * (inside ? -1 : 1);
      for (const [ix, iz, r] of ISLETS) {
        const a = Math.atan2(z - iz, x - ix);
        d = Math.min(
          d,
          Math.hypot(x - ix, z - iz) -
            r * (1 + 0.22 * Math.sin(a * 2 + ix) + 0.12 * Math.sin(a * 3 + iz)),
        );
      }
      out[j * n + i] = d;
    }
  return out;
})();
/** Distance to the sea in metres at a point on the ground, negative inland. */
export function coastDistance(x: number, z: number) {
  const { n, x: x0, z: z0, size } = FIELD,
    u = Math.max(0, Math.min(n - 1.001, ((x - x0) / size) * n - 0.5)),
    v = Math.max(0, Math.min(n - 1.001, ((z - z0) / size) * n - 0.5)),
    i = Math.floor(u),
    j = Math.floor(v),
    a = u - i,
    b = v - j,
    f = (q: number, w: number) => coastField[w * n + q];
  return (
    (f(i, j) * (1 - a) + f(i + 1, j) * a) * (1 - b) +
    (f(i, j + 1) * (1 - a) + f(i + 1, j + 1) * a) * b
  );
}
const coastTexture = (() => {
  const half = new Uint16Array(coastField.length);
  coastField.forEach((d, i) => (half[i] = T.DataUtils.toHalfFloat(d)));
  const t = new T.DataTexture(
    half,
    FIELD.n,
    FIELD.n,
    T.RedFormat,
    T.HalfFloatType,
  );
  t.magFilter = t.minFilter = T.LinearFilter;
  t.needsUpdate = true;
  return t;
})();
const SHADOW_HALF = 85,
  SHADOW_RANGE = 440;
export const sunDir = new T.Vector3(-66, 100, -72).normalize();
const sunColor = new T.Color("#ffe6bd");

// Shared by every shader. Setting a strength to 0 switches that effect off.
export const fx = {
  uTime: { value: 0 },
  uLand: { value: coastTexture as T.Texture },
  uNormal: { value: 1 },
  uRoughMap: { value: 1 },
  uNoise: { value: 1 },
  uSoft: { value: 1 },
  uScatter: { value: 1 },
  uRim: { value: 1 },
  uCaustic: { value: 1 },
  uReflect: { value: 1 },
  uAO: { value: 1 },
  uBloom: { value: 1 },
};

// ---------------------------------------------------------------- noise ---
const NOISE = /* glsl */ `
float fxHash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
vec2 fxHash2(vec2 p){ float n=fxHash(p); return vec2(n,fxHash(p+n+17.1)); }
float fxNoise(vec2 p){
  vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(fxHash(i),fxHash(i+vec2(1,0)),f.x),mix(fxHash(i+vec2(0,1)),fxHash(i+vec2(1,1)),f.x),f.y);
}
float fxFbm(vec2 p){
  float s=0.,a=.5;
  for(int i=0;i<4;i++){ s+=a*fxNoise(p); p=mat2(1.6,1.2,-1.2,1.6)*p; a*=.5; }
  return s;
}
float fxIGN(vec2 p){ return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715)))); }
`;
const LANDGLSL = /* glsl */ `
uniform sampler2D uLand;
float landDist(vec2 p){ return texture2D(uLand,(p-vec2(${FIELD.x.toFixed(1)},${FIELD.z.toFixed(1)}))/${FIELD.size.toFixed(1)}).r; }
`;

function hash(x: number, y: number, s: number) {
  let h = (x * 374761393 + y * 668265263 + s * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** Value noise that repeats every px by py cells, so textures tile cleanly. */
function noise(x: number, y: number, px: number, py: number, s: number) {
  const ix = Math.floor(x),
    iy = Math.floor(y);
  let fx = x - ix,
    fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const w = (v: number, m: number) => ((v % m) + m) % m;
  const x0 = w(ix, px),
    x1 = w(ix + 1, px),
    y0 = w(iy, py),
    y1 = w(iy + 1, py);
  const a = hash(x0, y0, s),
    b = hash(x1, y0, s),
    c = hash(x0, y1, s),
    d = hash(x1, y1, s);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
function fbm(u: number, v: number, px: number, py: number, s: number, oct = 4) {
  let sum = 0,
    amp = 0.5;
  for (let i = 0; i < oct; i++) {
    sum += amp * noise(u * px, v * py, px, py, s + i);
    px *= 2;
    py *= 2;
    amp *= 0.5;
  }
  return sum;
}

// ------------------------------------------------ normal + roughness maps ---
type Kind = "sand" | "wood" | "rock" | "leaf" | "cloth" | "plain" | "water";
const TAU = Math.PI * 2;
const heights: Record<Kind, (u: number, v: number) => number> = {
  sand: (u, v) => {
    const warp = fbm(u, v, 3, 3, 11, 3);
    const ripple = Math.sin(TAU * (9 * v + 2 * u + warp * 2.4)) * 0.5 + 0.5;
    return (
      ripple * 0.3 * (0.35 + fbm(u, v, 4, 4, 5, 2)) +
      fbm(u, v, 8, 8, 2, 4) * 0.5 +
      noise(u * 170, v * 170, 170, 170, 9) * 0.1
    );
  },
  wood: (u, v) => {
    const grain = fbm(u, v, 2, 36, 21, 4);
    const ring = Math.sin(TAU * (7 * v + fbm(u, v, 2, 5, 25, 2) * 3));
    return grain * 0.8 + ring * 0.08;
  },
  rock: (u, v) => {
    const a = Math.abs(fbm(u, v, 5, 5, 31, 5) * 2 - 1);
    return (1 - a) * 0.8 + fbm(u, v, 20, 20, 37, 3) * 0.3;
  },
  leaf: (u, v) =>
    Math.pow(Math.abs(Math.sin(TAU * 8 * u)), 0.5) * 0.3 +
    fbm(u, v, 24, 4, 41, 3) * 0.5,
  cloth: (u, v) =>
    (Math.sin(TAU * 48 * u) * Math.sin(TAU * 48 * v) + 1) * 0.12 +
    fbm(u, v, 5, 5, 51, 3) * 0.5,
  plain: (u, v) => fbm(u, v, 14, 14, 61, 4) * 0.7,
  water: (u, v) => fbm(u + fbm(u, v, 3, 3, 72, 2) * 0.12, v, 6, 9, 71, 4) * 1.1,
};
// Slope strength of the normal map, then mean and spread of the roughness map.
const mapSettings: Record<Kind, [number, number, number]> = {
  sand: [7, 0.88, 0.35],
  wood: [5, 0.66, 0.6],
  rock: [9, 0.82, 0.45],
  leaf: [5, 0.5, 0.5],
  cloth: [5, 0.85, 0.3],
  plain: [3, 0.62, 0.7],
  water: [9, 0.1, 0.1],
};
const maps = new Map<Kind, { normal: T.DataTexture; rough: T.DataTexture }>();
function surfaceMaps(kind: Kind) {
  const found = maps.get(kind);
  if (found) return found;
  const n = 512,
    h = new Float32Array(n * n),
    [slope, mean, spread] = mapSettings[kind];
  let avg = 0;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++)
      avg += h[y * n + x] = heights[kind](x / n, y / n);
  avg /= n * n;
  const nd = new Uint8Array(n * n * 4),
    rd = new Uint8Array(n * n * 4);
  const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = y * n + x,
        dx = (h[y * n + ((x + 1) % n)] - h[y * n + ((x + n - 1) % n)]) * slope,
        dy = (h[((y + 1) % n) * n + x] - h[((y + n - 1) % n) * n + x]) * slope,
        l = 1 / Math.hypot(dx, dy, 1),
        rel = h[i] - avg;
      nd.set(
        [byte(0.5 - dx * l * 0.5), byte(0.5 - dy * l * 0.5), byte(l), 255],
        i * 4,
      );
      // Green carries roughness (the glTF convention), red carries height.
      rd.set([byte(0.5 + rel), byte(mean - rel * spread), 0, 255], i * 4);
    }
  const make = (d: Uint8Array<ArrayBuffer>) => {
    const t = new T.DataTexture(d, n, n);
    t.wrapS = t.wrapT = T.RepeatWrapping;
    t.magFilter = T.LinearFilter;
    t.minFilter = T.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  };
  const out = { normal: make(nd), rough: make(rd) };
  maps.set(kind, out);
  return out;
}

// --------------------------------------------------------- soft shadows ---
// Contact hardening: find the average blocker, then widen the filter with the
// gap between blocker and receiver.
{
  const src = T.ShaderChunk.shadowmap_pars_fragment;
  const a = src.indexOf("float getShadow("),
    b = src.indexOf("vec2 cubeToUV(");
  if (a < 0 || b < a) throw new Error("three.js shadow chunk has changed");
  T.ShaderChunk.shadowmap_pars_fragment =
    src.slice(0, a) +
    /* glsl */ `
uniform float uSoft;
vec2 fxDisk(int i,float n,float r){ float a=float(i)*2.39996323+r; return vec2(cos(a),sin(a))*sqrt((float(i)+.5)/n); }
float getShadow(sampler2D shadowMap,vec2 shadowMapSize,float shadowIntensity,float shadowBias,float shadowRadius,vec4 shadowCoord){
  vec3 c=shadowCoord.xyz/shadowCoord.w;
  vec3 ddx=dFdx(c),ddy=dFdy(c);
  float det=ddx.x*ddy.y-ddx.y*ddy.x;
  vec2 plane=abs(det)<1e-12?vec2(0.):vec2(ddy.y*ddx.z-ddx.y*ddy.z,ddx.x*ddy.z-ddy.x*ddx.z)/det;
  plane=clamp(plane,-1.2,1.2);
  c.z+=shadowBias;
  if(c.x<=0.||c.x>=1.||c.y<=0.||c.y>=1.||c.z>1.) return 1.;
  float toUv=1./${(SHADOW_HALF * 2).toFixed(1)},rot=6.2831853*fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
  float search=.55*toUv,sum=0.,count=0.;
  if(uSoft>.5){
    for(int i=0;i<10;i++){
      vec2 o=i==0?vec2(0.):fxDisk(i,10.,rot)*search;
      float d=unpackRGBAToDepth(texture2D(shadowMap,c.xy+o)),z=c.z+dot(plane,o);
      if(d<z){ sum+=z-d; count++; }
    }
  }
  float gap=uSoft>.5?sum/max(count,1.)*${SHADOW_RANGE.toFixed(1)}:0.;
  float radius=clamp(gap*.045,.045,.55)*toUv,lit=0.;
  if(uSoft<.5) return mix(1.,step(c.z,unpackRGBAToDepth(texture2D(shadowMap,c.xy))),shadowIntensity);
  for(int i=0;i<20;i++){
    vec2 o=fxDisk(i,20.,rot)*radius;
    lit+=step(c.z+dot(plane,o),unpackRGBAToDepth(texture2D(shadowMap,c.xy+o)));
  }
  lit/=20.;
  vec2 e=smoothstep(vec2(.5),vec2(.42),abs(c.xy-.5));
  return mix(1.,lit,shadowIntensity*e.x*e.y);
}
` +
    src.slice(b);
}

// ------------------------------------------------------ surface material ---
type Surface = {
  kind: Kind;
  scale: number; // texture repeats per metre
  bump: number;
  rough?: number; // offset added to the roughness map
  metal?: number;
  scatter?: number; // strength of light passing through
  rim?: number;
  glow?: number;
  coat?: boolean;
  base?: string; // set when the colour comes from the vertices
  gain?: number;
  tint?: number; // how far the height map varies the colour
};
const SURFACES: [string[], Surface][] = [
  [
    ["#f3dcae", "#eed3a0", "#e4c08a"],
    { kind: "sand", scale: 0.2, bump: 0.8, scatter: 0.05, tint: 0.5 },
  ],
  // Palms carry their colours per vertex, painted in Blender.
  [
    ["leaf"],
    {
      kind: "plain",
      scale: 1,
      bump: 0.1,
      rough: 0,
      scatter: 0.8,
      rim: 0.12,
      tint: 0.2,
      base: "#ffffff",
      gain: 1.5,
    },
  ],
  [
    ["bark"],
    {
      kind: "wood",
      scale: 0.7,
      bump: 0.6,
      rim: 0.15,
      tint: 0.7,
      base: "#ffffff",
      gain: 1.35,
    },
  ],
  [
    [
      "#b58750",
      "#ac8155",
      "#b98f5e",
      "#b2865b",
      "#ad8659",
      "#b78959",
      "#8b755c",
    ],
    { kind: "wood", scale: 0.45, bump: 0.8, rim: 0.35, tint: 0.7 },
  ],
  [["#939d92"], { kind: "rock", scale: 0.16, bump: 1, rim: 0.4, tint: 0.7 }],
  [
    ["#f08372", "#5bc6bb", "#ffdc79", "#ef806c", "#fff3cf"],
    { kind: "cloth", scale: 0.8, bump: 0.35, scatter: 0.5, rim: 0.4 },
  ],
  [["#d49b72"], { kind: "plain", scale: 1, bump: 0.2, scatter: 0.5, rim: 0.7 }],
  // Car: satin toy-like paint to suit the rest of the scenery.
  [
    [
      "#ff7414",
      "#1fa79f",
      "#f6c12b",
      "#8a62c8",
      "#2f80d2",
      "#f2ede0",
      "#fff3d6",
      "#f2b632",
    ],
    {
      kind: "plain",
      scale: 0.5,
      bump: 0.02,
      rough: -0.18,
      rim: 0.45,
      tint: 0.05,
    },
  ],
  [
    ["#17323d"],
    { kind: "plain", scale: 0.3, bump: 0, rough: -0.5, rim: 0.7, tint: 0 },
  ],
  [["#fff4bb"], { kind: "plain", scale: 1, bump: 0, glow: 2.2, tint: 0 }],
  [["#f56254"], { kind: "plain", scale: 1, bump: 0, glow: 2, tint: 0 }],
  [
    ["#24272a", "#2b2f33", "#0b0d0f"],
    { kind: "plain", scale: 2, bump: 0.15, rough: 0.12, rim: 0.3 },
  ],
  [
    ["#efe6d2"],
    { kind: "plain", scale: 2, bump: 0.02, rough: -0.1, rim: 0.4, tint: 0.1 },
  ],
  [
    ["#c9ced2"],
    { kind: "plain", scale: 2, bump: 0.02, rough: -0.3, metal: 0.8, rim: 0.3 },
  ],
  [
    ["#e2f5e2", "#244e59"],
    {
      kind: "plain",
      scale: 0.3,
      bump: 0.02,
      rough: -0.55,
      metal: 0.5,
      rim: 1,
      tint: 0,
    },
  ],
];
const surfaceOf = new Map<string, Surface>();
for (const [cs, s] of SURFACES) for (const c of cs) surfaceOf.set(c, s);
const DEFAULT: Surface = { kind: "plain", scale: 0.4, bump: 0.4, rim: 0.5 };

const SURFACE_PARS = /* glsl */ `
varying vec3 vFxP; varying vec3 vFxN; varying vec3 vFxW;
uniform mat3 normalMatrix;
uniform sampler2D fxNormalMap,fxRoughMap;
uniform float uTime,uNormal,uRoughMap,uNoise,uScatter,uRim,uCaustic;
uniform float fxScale,fxBump,fxRough,fxScatter,fxRimAmt,fxTint;
vec3 fxDelta=vec3(0.);
${NOISE}${LANDGLSL}
float fxWorley(vec2 p,float t){
  vec2 i=floor(p),f=fract(p); float m=1.;
  for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
    vec2 g=vec2(x,y),o=fxHash2(i+g); o=.5+.42*sin(t+6.2831*o);
    vec2 r=g+o-f; m=min(m,dot(r,r));
  }
  return sqrt(m);
}
float fxCaustics(vec2 p,float t){
  p+=.35*vec2(fxNoise(p*.8+t*.25),fxNoise(p*.8+9.-t*.22));
  float a=fxWorley(p*.55,t*1.1),b=fxWorley(p*.8+3.7,t*1.4);
  return pow(a,4.)*2.2+pow(b,4.)*1.6;
}
`;
const SURFACE_MAPS = /* glsl */ `
#include <roughnessmap_fragment>
// Antialiasing can sample just outside a thin leaf, where colours overshoot.
diffuseColor.rgb=clamp(diffuseColor.rgb,0.,1.);
{
  vec3 w=pow(abs(normalize(vFxN+vec3(1e-4))),vec3(4.)); w/=w.x+w.y+w.z;
  vec3 q=vFxP*fxScale;
  vec2 nx=texture2D(fxNormalMap,q.zy).xy*2.-1.,ny=texture2D(fxNormalMap,q.xz).xy*2.-1.,nz=texture2D(fxNormalMap,q.xy).xy*2.-1.;
  fxDelta=(w.x*vec3(0.,nx.y,nx.x)+w.y*vec3(ny.x,0.,ny.y)+w.z*vec3(nz,0.))*fxBump*uNormal;
  vec2 rh=w.x*texture2D(fxRoughMap,q.zy).rg+w.y*texture2D(fxRoughMap,q.xz).rg+w.z*texture2D(fxRoughMap,q.xy).rg;
  roughnessFactor=clamp(mix(roughnessFactor,rh.g+fxRough,uRoughMap),.06,1.);
  diffuseColor.rgb*=1.+(rh.r-.5)*fxTint*uNoise;
  #ifdef FX_SAND
    float big=fxFbm(vFxW.xz*.045),mid=fxFbm(vFxW.xz*.35+8.);
    diffuseColor.rgb*=1.+uNoise*((big-.47)*.42+(mid-.47)*.2);
    // Greyer sand along the beach.
    diffuseColor.rgb*=mix(vec3(1.),vec3(.93,.94,.93),smoothstep(-22.,-9.,landDist(vFxW.xz)+(mid-.5)*6.));
    // Sand darkens and turns glossy where the sea keeps it wet.
    float wet=smoothstep(1.5,5.5,landDist(vFxW.xz)+(mid-.5)*4.)*uNoise;
    diffuseColor.rgb*=mix(vec3(1.),vec3(.72,.69,.65),wet);
    roughnessFactor=mix(roughnessFactor,.22,wet);
    fxDelta*=1.-.75*wet;
  #endif
}
`;
const SURFACE_LIGHT = /* glsl */ `
#include <lights_fragment_begin>
#if NUM_DIR_LIGHTS > 0
{
  vec3 L=directionalLights[0].direction,sunC=directionalLights[0].color,V=geometryViewDir;
  float nv=saturate(dot(geometryNormal,V));
  // Subsurface scattering. The shadow map gives the depth of material that the
  // sun crosses before it reaches this point.
  if(fxScatter*uScatter>0.){
    float thick=0.;
    #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
      vec3 sc=vDirectionalShadowCoord[0].xyz;
      if(sc.x>0.&&sc.x<1.&&sc.y>0.&&sc.y<1.)
        for(int i=0;i<6;i++){
          float d=unpackRGBAToDepth(texture2D(directionalShadowMap[0],sc.xy+fxDisk(i,6.,1.)*.0012));
          thick+=max(0.,sc.z-d)*${SHADOW_RANGE.toFixed(1)}/6.;
        }
    #endif
    float pass=exp(-thick*.9);
    float back=saturate((.35-dot(geometryNormal,L))/1.35);
    float ahead=pow(saturate(dot(V,-normalize(L+geometryNormal*.35))),5.)*1.6;
    vec3 tint=pow(diffuseColor.rgb,vec3(1.05))*vec3(1.35,1.2,.7);
    reflectedLight.directDiffuse+=fxScatter*uScatter*(back+ahead)*pass*tint*sunC*.4;
  }
  // Fresnel rim light, warmer on the side facing the sun.
  float rim=pow(1.-nv,3.5)*fxRimAmt*uRim;
  vec3 up=(viewMatrix*vec4(0.,1.,0.,0.)).xyz;
  vec3 rimC=mix(vec3(.45,.7,.9),sunC*.35,saturate(dot(-V,L)*.5+.5));
  totalEmissiveRadiance+=rim*rimC*(.35+.65*saturate(dot(geometryNormal,up)*.5+.5))*.55;
  // Caustics: focused light on everything under water, and its flicker on
  // hulls and buoys just above the surface.
  float sea=landDist(vFxW.xz);
  if(sea>0.&&uCaustic>0.){
    float deep=${WATER_Y.toFixed(2)}-vFxW.y;
    float under=smoothstep(0.,.35,deep)*exp(-max(deep,0.)*.35);
    float above=(1.-step(0.,deep))*smoothstep(1.8,0.,-deep)*.3*step(6.,sea);
    #ifdef FX_SAND
    above=0.;
    #endif
    if(under+above>.001){
      vec2 cp=vFxW.xz+vFxW.y*vec2(.6,-.5);
      float c=fxCaustics(cp,uTime);
      reflectedLight.directDiffuse+=diffuseColor.rgb*sunC*c*(under*1.5+above)*uCaustic*.55;
    }
  }
}
#endif
`;
export function surfaceMaterial(color: string) {
  const s = surfaceOf.get(color) ?? DEFAULT,
    tex = surfaceMaps(s.kind);
  const params = {
    color: new T.Color(s.base ?? color).multiplyScalar(s.gain ?? 1),
    roughness: 0.8,
    metalness: s.metal ?? 0,
    vertexColors: !!s.base,
  };
  const m = s.coat
    ? new T.MeshPhysicalMaterial({
        ...params,
        clearcoat: 1,
        clearcoatRoughness: 0.08,
      })
    : new T.MeshStandardMaterial(params);
  if (color === "leaf") m.side = m.shadowSide = T.DoubleSide;
  if (s.glow) {
    m.emissive.set(color === "#f56254" ? "#ff1c0c" : color);
    m.emissiveIntensity = s.glow;
  }
  const own = {
    fxNormalMap: { value: tex.normal },
    fxRoughMap: { value: tex.rough },
    fxScale: { value: s.scale },
    fxBump: { value: s.bump },
    fxRough: { value: s.rough ?? 0 },
    fxScatter: { value: s.scatter ?? 0 },
    fxRimAmt: { value: s.rim ?? 0 },
    fxTint: { value: s.tint ?? 0.3 },
  };
  const sand = s.kind === "sand";
  if (sand)
    (m as unknown as { defines: object }).defines = {
      STANDARD: "",
      FX_SAND: "",
    };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, fx, own);
    sh.vertexShader = sh.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vFxP; varying vec3 vFxN; varying vec3 vFxW;",
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvFxP=position; vFxN=normal; vFxW=position;\n#ifdef USE_INSTANCING\nvFxW=(instanceMatrix*vec4(vFxW,1.)).xyz;\n#endif\nvFxW=(modelMatrix*vec4(vFxW,1.)).xyz;",
      );
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\n" + SURFACE_PARS)
      .replace("#include <roughnessmap_fragment>", SURFACE_MAPS)
      .replace(
        "#include <normal_fragment_maps>",
        "#include <normal_fragment_maps>\nnormal=normalize(normal+normalMatrix*fxDelta*faceDirection);",
      )
      .replace("#include <lights_fragment_begin>", SURFACE_LIGHT)
      .replace(
        "#include <opaque_fragment>",
        "outgoingLight=min(max(outgoingLight,vec3(0.)),vec3(12.));\n#include <opaque_fragment>",
      );
  };
  m.customProgramCacheKey = () => "surface" + sand;
  return m;
}

// ------------------------------------------------------------------ sky ---
const SKY_FRAG = /* glsl */ `
varying vec3 vDir; uniform vec3 uSun,uSunColor; uniform float uTime,uDisc;
${NOISE}
void main(){
  vec3 d=normalize(vDir); float h=max(d.y,0.),s=max(dot(d,uSun),0.);
  vec3 c=mix(vec3(.42,.70,.88),vec3(.045,.21,.58),pow(smoothstep(0.,.75,h),.6));
  c+=uSunColor*(pow(s,6.)*.1+pow(s,60.)*.25);
  if(d.y>.015){
    vec2 p=d.xz/(d.y+.12)*1.1+uTime*.006;
    float n=fxFbm(p*1.3+fxFbm(p*2.)*.7),cov=smoothstep(.46,.70,n);
    float shade=fxFbm(p*1.3+uSun.xz*.22+.3);
    vec3 cloud=mix(vec3(1.5,1.43,1.32),vec3(.6,.7,.82),smoothstep(.35,.75,shade*.6+cov*.4));
    c=mix(c,cloud+uSunColor*pow(s,8.)*.5,cov*smoothstep(.015,.16,d.y)*.85);
  }
  c+=uSunColor*smoothstep(.99945,.9998,s)*40.*uDisc;
  gl_FragColor=vec4(c,1.);
}`;
const skyUniforms = {
  uSun: { value: sunDir },
  uSunColor: { value: sunColor },
  uTime: fx.uTime,
  uDisc: { value: 1 },
};
export function addSky(scene: T.Scene, renderer: T.WebGLRenderer) {
  const sky = new T.Mesh(
    new T.SphereGeometry(1, 32, 16),
    new T.ShaderMaterial({
      uniforms: skyUniforms,
      side: T.BackSide,
      depthWrite: false,
      vertexShader: `varying vec3 vDir; void main(){ vDir=position;
        vec4 p=projectionMatrix*vec4(mat3(viewMatrix)*position,1.); gl_Position=p.xyww; }`,
      fragmentShader: SKY_FRAG,
    }),
  );
  sky.frustumCulled = false;
  // Image based light from the same sky, without the disc to avoid speckles.
  const env = new T.Scene();
  env.add(sky);
  skyUniforms.uDisc.value = 0;
  const pmrem = new T.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(env, 0.02).texture;
  scene.environmentIntensity = 0.6;
  pmrem.dispose();
  skyUniforms.uDisc.value = 1;
  sky.renderOrder = -1;
  scene.add(sky);
  return sky;
}

// ---------------------------------------------------------------- water ---
/** The island itself: flat inland, rolling smoothly down to the sea floor. */
export function islandGeometry() {
  const nx = 190,
    nz = 180,
    x0 = -300,
    z0 = -285,
    w = 570,
    h = 570,
    height = (x: number, z: number) => {
      const d = coastDistance(x, z);
      if (d < -14) return LAND.top;
      return Math.max(
        -9,
        LAND.top -
          LAND.slope * 1.8 * Math.log(1 + Math.exp(Math.min(60, d / 1.8))),
      );
    };
  const v: number[] = [],
    m: number[] = [],
    ix: number[] = [],
    normal = new T.Vector3();
  for (let j = 0; j <= nz; j++)
    for (let i = 0; i <= nx; i++) {
      const x = x0 + (w * i) / nx,
        z = z0 + (h * j) / nz;
      v.push(x, height(x, z), z);
      normal
        .set(
          height(x - 1.5, z) - height(x + 1.5, z),
          3,
          height(x, z - 1.5) - height(x, z + 1.5),
        )
        .normalize();
      m.push(normal.x, normal.y, normal.z);
      if (i < nx && j < nz) {
        const a = j * (nx + 1) + i,
          b = a + nx + 1;
        ix.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute(v, 3));
  g.setAttribute("normal", new T.Float32BufferAttribute(m, 3));
  g.setIndex(ix);
  return g;
}
const waterUniforms = {
  ...fx,
  uSun: { value: sunDir },
  uSunColor: { value: sunColor },
  tReflect: { value: null as T.Texture | null },
  tNormal: { value: null as T.Texture | null },
  uMirror: { value: new T.Matrix4() },
};
export function makeWater() {
  waterUniforms.tNormal.value = surfaceMaps("water").normal;
  const g = new T.PlaneGeometry(1400, 1400, 200, 200).rotateX(-Math.PI / 2);
  const m = new T.Mesh(
    g,
    new T.ShaderMaterial({
      uniforms: waterUniforms,
      transparent: true,
      vertexShader: /* glsl */ `
varying vec3 vW; varying vec4 vM; varying float vCrest; uniform mat4 uMirror; uniform float uTime;
${LANDGLSL}
void main(){
  vec4 w=modelMatrix*vec4(position,1.);
  vM=uMirror*w;
  float a=smoothstep(4.,60.,landDist(w.xz));
  vCrest=sin(w.x*.09+uTime*.9)*.6+cos(w.z*.07+w.x*.03+uTime*.8)*.4;
  w.y+=vCrest*.32*a;
  vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w;
}`,
      fragmentShader: /* glsl */ `
varying vec3 vW; varying vec4 vM; varying float vCrest;
uniform sampler2D tReflect,tNormal; uniform vec3 uSun,uSunColor; uniform float uTime,uReflect,uNormal;
${NOISE}${LANDGLSL}
vec2 wn(vec2 p){ return texture2D(tNormal,p).xy*2.-1.; }
void main(){
  vec3 toCam=cameraPosition-vW; float dist=length(toCam); vec3 V=toCam/dist;
  float d=landDist(vW.xz);
  if(d<0.) discard;
  vec2 p=vW.xz; float t=uTime;
  vec2 s=wn(p*.022+t*vec2(.006,.004))*.55+wn(p*.06-t*vec2(.011,-.008))*.5+wn(p.yx*.19+t*vec2(.022,.017))*.4;
  s*=uNormal*.42/(1.+dist*.006);
  vec3 N=normalize(vec3(s.x,1.,s.y));
  float swash=sin(t*.7+fxNoise(p*.05)*5.)*.09;
  float depth=max(0.,d*${LAND.slope.toFixed(3)}-${(LAND.top - WATER_Y).toFixed(2)}+swash);
  float nv=max(dot(N,V),.02);
  float F=.02+.98*pow(1.-nv,5.);
  vec2 uv=vM.xy/vM.w+s*vec2(.16,.22);
  vec3 refl=mix(vec3(.45,.68,.8),min(texture2D(tReflect,clamp(uv,.001,.999)).rgb,vec3(6.)),uReflect);
  vec3 body=mix(vec3(.10,.55,.52),vec3(.008,.13,.24),1.-exp(-depth*.32));
  // Light scattered through the crests.
  body+=vec3(.05,.32,.27)*(pow(max(dot(V,-uSun),0.),3.)+.12)*smoothstep(-.1,1.,vCrest)*smoothstep(8.,60.,d);
  vec3 H=normalize(V+uSun);
  float glint=pow(max(dot(N,H),0.),420.)*7.;
  vec3 c=mix(body,refl,F)+uSunColor*glint;
  float alpha=mix(1.-exp(-depth*.85),1.,F*.9);
  float n=fxFbm(p*.55+vec2(t*.12,0.)),lace=smoothstep(.40,.62,fxFbm(p*1.7-t*.1));
  float wave=sin(d*.42+t*.75+fxNoise(p*.045)*5.);
  float breaker=smoothstep(.86,1.,wave)*smoothstep(48.,12.,d)*smoothstep(.36,.62,n);
  float edge=smoothstep(.34,.04,depth)*smoothstep(0.,.03,depth);
  float foam=clamp(breaker*.8*lace+edge*(.35+.65*lace),0.,1.);
  c=mix(c,vec3(.95,.97,.93),foam);
  c=mix(c,vec3(.42,.70,.88),smoothstep(300.,690.,dist)*.9*smoothstep(.75,.2,V.y)); // hides the edge of the sea plane
  gl_FragColor=vec4(c,max(alpha,foam)*smoothstep(0.,.03,depth));
}`,
    }),
  );
  m.position.set(0, WATER_Y, 0);
  m.renderOrder = 1;
  return m;
}

// ------------------------------------------------------- frame pipeline ---
const QUAD_VERT = `varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,1.,1.); }`;
const HALF_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tDepth; uniform mat4 uInvProj,uProj; uniform vec2 uTexel; uniform float uAO;
${NOISE}
vec3 viewAt(vec2 uv){ vec4 p=uInvProj*vec4(vec3(uv,texture2D(tDepth,uv).x)*2.-1.,1.); return p.xyz/p.w; }
void main(){
  float z=texture2D(tDepth,vUv).x; vec3 P=viewAt(vUv); float jitter=fxIGN(gl_FragCoord.xy);
  // Ambient occlusion: how much nearby geometry rises above the surface.
  float ao=1.;
  if(z<1.&&uAO>0.){
    vec3 r=viewAt(vUv+vec2(uTexel.x,0.))-P,l=P-viewAt(vUv-vec2(uTexel.x,0.));
    vec3 u=viewAt(vUv+vec2(0.,uTexel.y))-P,b=P-viewAt(vUv-vec2(0.,uTexel.y));
    vec3 N=normalize(cross(abs(r.z)<abs(l.z)?r:l,abs(u.z)<abs(b.z)?u:b));
    float R=1.5,px=min(R*uProj[1][1]*.5/-P.z,.16),sum=0.;
    for(int i=0;i<14;i++){
      float a=float(i)*2.39996+jitter*6.2832,q=(float(i)+.5)/14.;
      vec2 o=vec2(cos(a)*uTexel.x/uTexel.y,sin(a))*q*px;
      vec3 v=viewAt(vUv+o)-P; float vv=dot(v,v),f=max(R*R-vv,0.)/(R*R);
      sum+=f*f*max(dot(v,N)-.02-.0015*-P.z,0.)/(sqrt(vv)+.05);
    }
    ao=mix(1.,clamp(1.-sum/14.*4.2,.15,1.),uAO*smoothstep(140.,70.,-P.z));
  }
  gl_FragColor=vec4(ao);
}`;
const MIX_FRAG = /* glsl */ `
varying vec2 vUv; uniform sampler2D tColor,tDepth,tHalf; uniform mat4 uInvProj; uniform vec2 uTexel;
float lin(float z){ vec4 p=uInvProj*vec4(0.,0.,z*2.-1.,1.); return -p.z/p.w; }
void main(){
  float z=texture2D(tDepth,vUv).x,d=lin(z); vec4 s=vec4(0.); float w=0.;
  for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++){
    vec2 u=vUv+vec2(x,y)*uTexel; float k=1./(.0005+abs(lin(texture2D(tDepth,u).x)-d)/d);
    s+=texture2D(tHalf,u)*k; w+=k;
  }
  gl_FragColor=vec4(min(texture2D(tColor,vUv).rgb,vec3(40.))*(s.a/w),1.);
}`;

// Macs and phones run at a steady 30 fps and spend the spare power on picture
// quality. Everything else runs as fast as the display allows.
const agent = navigator.userAgent;
export const PHONE = /iPhone|iPad|iPod|Android/i.test(agent);
export const FPS_CAP = PHONE || /Macintosh|Mac OS X/i.test(agent) ? 30 : 0;

export class Pipeline {
  adaptive = true;
  private scale = Math.min(devicePixelRatio, PHONE ? 1.5 : 1.75);
  private main: T.WebGLRenderTarget;
  private half: T.WebGLRenderTarget;
  private mixed: T.WebGLRenderTarget;
  private mirror: T.WebGLRenderTarget;
  private mirrorCam = new T.PerspectiveCamera();
  private bloom = new UnrealBloomPass(new T.Vector2(4, 4), 0.32, 0.55, 1.35);
  private output = new OutputPass();
  private frames = 0;
  private times: number[] = [];
  private strikes = 0;
  private shared = {
    ...fx,
    tDepth: { value: null as T.Texture | null },
    tColor: { value: null as T.Texture | null },
    tHalf: { value: null as T.Texture | null },
    uInvProj: { value: new T.Matrix4() },
    uProj: { value: new T.Matrix4() },
    uTexel: { value: new T.Vector2() },
  };
  private halfQuad = this.quad(HALF_FRAG);
  private mixQuad = this.quad(MIX_FRAG);

  /** hidden: objects left out of the reflection, such as the water itself. */
  constructor(
    private renderer: T.WebGLRenderer,
    private scene: T.Scene,
    private camera: T.PerspectiveCamera,
    private sun: T.DirectionalLight,
    private hidden: T.Object3D[],
  ) {
    const type = T.HalfFloatType;
    this.main = new T.WebGLRenderTarget(4, 4, { type, samples: 4 });
    this.main.depthTexture = new T.DepthTexture(4, 4, T.UnsignedIntType);
    this.half = new T.WebGLRenderTarget(4, 4, { type, depthBuffer: false });
    this.mixed = new T.WebGLRenderTarget(4, 4, { type, depthBuffer: false });
    this.mirror = new T.WebGLRenderTarget(4, 4, { type });
    this.output.renderToScreen = true;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.92;
    sun.color.copy(sunColor);
    sun.intensity = 4.1;
    sun.castShadow = true;
    sun.shadow.mapSize.setScalar(PHONE ? 2048 : 4096);
    Object.assign(sun.shadow.camera, {
      left: -SHADOW_HALF,
      right: SHADOW_HALF,
      top: SHADOW_HALF,
      bottom: -SHADOW_HALF,
      near: 1,
      far: 1 + SHADOW_RANGE,
    });
    sun.shadow.bias = -0.00012;
    sun.shadow.normalBias = 0.05;
    this.resize();
  }
  private quad(fragmentShader: string) {
    return new FullScreenQuad(
      new T.ShaderMaterial({
        uniforms: this.shared,
        vertexShader: QUAD_VERT,
        fragmentShader,
        depthTest: false,
        depthWrite: false,
        blending: T.NoBlending,
      }),
    );
  }
  resize() {
    this.renderer.setPixelRatio(this.scale);
    this.renderer.setSize(innerWidth, innerHeight);
    const s = this.renderer.getDrawingBufferSize(new T.Vector2()),
      w = Math.max(2, s.x),
      h = Math.max(2, s.y),
      hw = Math.ceil(w / 2),
      hh = Math.ceil(h / 2);
    this.main.setSize(w, h);
    this.mixed.setSize(w, h);
    this.half.setSize(hw, hh);
    this.mirror.setSize(hw, hh);
    this.bloom.setSize(hw, hh);
    this.shared.uTexel.value.set(1 / hw, 1 / hh);
  }
  /** Keep the shadow map around a point, moving in whole texels so it never shimmers. */
  aimSun(centre: T.Vector3) {
    const cam = this.sun.shadow.camera,
      texel = (SHADOW_HALF * 2) / this.sun.shadow.mapSize.x;
    const right = new T.Vector3().crossVectors(cam.up, sunDir).normalize(),
      up = new T.Vector3().crossVectors(sunDir, right);
    const snap = (v: number) => Math.round(v / texel) * texel;
    this.sun.target.position
      .copy(right)
      .multiplyScalar(snap(centre.dot(right)))
      .addScaledVector(up, snap(centre.dot(up)))
      .addScaledVector(sunDir, centre.dot(sunDir));
    this.sun.position
      .copy(this.sun.target.position)
      .addScaledVector(sunDir, 200);
  }
  private renderMirror() {
    const c = this.camera,
      v = this.mirrorCam;
    const flip = (a: T.Vector3) => a.setY(2 * WATER_Y - a.y);
    const look = c.getWorldDirection(new T.Vector3()).add(c.position);
    v.position.copy(flip(c.position.clone()));
    v.up.set(0, 1, 0).applyQuaternion(c.quaternion);
    v.up.y *= -1;
    v.up.negate();
    v.lookAt(flip(look));
    v.updateMatrixWorld();
    v.projectionMatrix.copy(c.projectionMatrix);
    waterUniforms.uMirror.value
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(v.projectionMatrix)
      .multiply(v.matrixWorldInverse);
    // Oblique near plane, so nothing below the water line gets reflected.
    const plane = new T.Plane(new T.Vector3(0, 1, 0), -WATER_Y).applyMatrix4(
      v.matrixWorldInverse,
    );
    const clip = new T.Vector4(
        plane.normal.x,
        plane.normal.y,
        plane.normal.z,
        plane.constant,
      ),
      e = v.projectionMatrix.elements;
    const q = new T.Vector4(
      (Math.sign(clip.x) + e[8]) / e[0],
      (Math.sign(clip.y) + e[9]) / e[5],
      -1,
      (1 + e[10]) / e[14],
    );
    clip.multiplyScalar(2 / clip.dot(q));
    e[2] = clip.x;
    e[6] = clip.y;
    e[10] = clip.z + 1;
    e[14] = clip.w;
    v.projectionMatrixInverse.copy(v.projectionMatrix).invert();
    const was = this.hidden.map((o) => o.visible);
    this.hidden.forEach((o) => (o.visible = false));
    this.renderer.setRenderTarget(this.mirror);
    this.renderer.render(this.scene, v);
    this.hidden.forEach((o, i) => (o.visible = was[i]));
    waterUniforms.tReflect.value = this.mirror.texture;
  }
  render(time: number, frameSeconds: number) {
    const r = this.renderer,
      c = this.camera,
      u = this.shared;
    this.adapt(frameSeconds);
    fx.uTime.value = time;
    c.updateMatrixWorld();
    r.shadowMap.needsUpdate = true; // once per frame, shared by both views
    this.renderMirror();
    r.setRenderTarget(this.main);
    r.render(this.scene, c);
    u.tDepth.value = this.main.depthTexture;
    u.tColor.value = this.main.texture;
    u.tHalf.value = this.half.texture;
    u.uInvProj.value.copy(c.projectionMatrixInverse);
    u.uProj.value.copy(c.projectionMatrix);
    r.setRenderTarget(this.half);
    u.tHalf.value = null; // never read the target being written
    this.halfQuad.render(r);
    u.tHalf.value = this.half.texture;
    r.setRenderTarget(this.mixed);
    this.mixQuad.render(r);
    if (fx.uBloom.value > 0) {
      this.bloom.strength = 0.32 * fx.uBloom.value;
      this.bloom.render(r, this.main, this.mixed, 0, false);
    }
    this.output.render(r, this.main, this.mixed, 0, false);
    r.setRenderTarget(null);
  }
  /** Lower the resolution a step when the machine keeps missing its target.
   *  Uses the median, so loading hitches do not cost picture quality. */
  private adapt(dt: number) {
    if (!this.adaptive || document.hidden || ++this.frames < 60) return;
    this.times.push(dt);
    if (this.times.length < 60) return;
    const median = this.times.sort((a, b) => a - b)[30];
    this.times = [];
    this.strikes = median > (FPS_CAP ? 1 / 26 : 1 / 48) ? this.strikes + 1 : 0;
    if (this.strikes < 2 || this.scale <= 0.7) return;
    this.strikes = 0;
    this.scale = Math.max(0.7, this.scale * 0.85);
    this.resize();
  }
}
