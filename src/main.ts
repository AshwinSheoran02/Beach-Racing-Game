import * as T from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
  FPS_CAP,
  Pipeline,
  addSky,
  fx,
  makeWater,
  coastDistance,
  islandGeometry,
  sunDir,
  surfaceMaterial,
} from "./effects";
import { Dust, Tracks, contactShadow } from "./ground";
import { Palms, type Parts, WHEELS, carModel, numberTexture } from "./models";
import "./style.css";
const $ = (id: string) => document.getElementById(id)!;
const clamp = T.MathUtils.clamp,
  lerp = T.MathUtils.lerp,
  TAU = Math.PI * 2;
const wrap = (n: number, m = 1) => ((n % m) + m) % m,
  angle = (n: number) => wrap(n + Math.PI, TAU) - Math.PI;
let seed = 42;
function rand() {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
}
const scene = new T.Scene();
const renderer = new T.WebGLRenderer({
  canvas: $("game") as HTMLCanvasElement,
  antialias: false, // the pipeline renders with its own MSAA target
});
const camera = new T.PerspectiveCamera(60, innerWidth / innerHeight, 0.2, 1100);
scene.add(new T.HemisphereLight(0xe6f2ff, 0xe8cfa4, 0.6));
const sun = new T.DirectionalLight();
scene.add(sun);
scene.add(sun.target);
const mats = new Map<string, T.MeshStandardMaterial>();
function mat(c: string) {
  if (!mats.has(c)) mats.set(c, surfaceMaterial(c));
  return mats.get(c)!;
}
const batches = new Map<string, T.BufferGeometry[]>();
function mesh(
  g: T.BufferGeometry,
  c: string,
  x = 0,
  y = 0,
  z = 0,
  parent: T.Object3D = scene,
) {
  const m = new T.Mesh(g, mat(c));
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}
function box(
  c: string,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  parent: T.Object3D = scene,
) {
  return mesh(new T.BoxGeometry(w, h, d), c, x, y, z, parent);
}
function staticGroup(g: T.Group) {
  g.updateMatrixWorld(true);
  g.traverse((o) => {
    if (o instanceof T.Mesh) {
      const c = (o.material as T.MeshStandardMaterial).color.getHexString();
      const geo = o.geometry.clone().applyMatrix4(o.matrixWorld);
      if (!batches.has(c)) batches.set(c, []);
      batches.get(c)!.push(geo);
    }
  });
}
function bake() {
  for (const [c, geos] of batches) {
    const m = new T.Mesh(
      mergeGeometries(geos.map((g) => (g.index ? g.toNonIndexed() : g))),
      mat("#" + c),
    );
    m.castShadow = true;
    m.receiveShadow = true;
    scene.add(m);
  }
  batches.clear();
}
const curve = new T.CatmullRomCurve3(
  [
    [-15, 0, 90],
    [60, 0, 90],
    [112, 0, 58],
    [120, 0, -5],
    [110, 0, -75],
    [70, 0, -110],
    [25, 0, -95],
    [-5, 0, -56],
    [-50, 0, -70],
    [-100, 0, -105],
    [-132, 0, -68],
    [-120, 0, -15],
    [-82, 0, 12],
    [-110, 0, 55],
    [-70, 0, 92],
  ].map((p) => new T.Vector3(...(p as [number, number, number]))),
  true,
  "catmullrom",
  0.45,
);
const length = curve.getLength(),
  N = 900,
  half = 9;
function height(u: number) {
  return u > 0.4 && u < 0.53 ? Math.sin(((u - 0.4) / 0.13) * Math.PI) * 2.7 : 0;
}
/** Height of the driving surface above the centre line: sand, or planks. */
function surfaceLift(u: number) {
  const planks = Math.min(
    clamp((u - 0.4035) / 0.002, 0, 1),
    clamp((0.5255 - u) / 0.002, 0, 1),
  );
  return 0.035 + 0.135 * planks;
}
function point(u: number) {
  u = wrap(u);
  const p = curve.getPointAt(u);
  p.y = height(u);
  return p;
}
function tangent(u: number) {
  return curve.getTangentAt(wrap(u)).setY(0).normalize();
}
function location(u: number, lane = 0) {
  const p = point(u),
    t = tangent(u);
  return p.add(new T.Vector3(t.z, 0, -t.x).multiplyScalar(lane));
}
const samples = Array.from({ length: N }, (_, i) => point(i / N));
function nearest(p: T.Vector3) {
  let best = Infinity,
    idx = 0;
  for (let i = 0; i < N; i++) {
    const q = samples[i],
      d = (q.x - p.x) ** 2 + (q.z - p.z) ** 2;
    if (d < best) {
      best = d;
      idx = i;
    }
  }
  const u = idx / N,
    t = tangent(u),
    q = samples[idx];
  return {
    u,
    dist: Math.sqrt(best),
    lane: (p.x - q.x) * t.z - (p.z - q.z) * t.x,
    t,
    p: q,
  };
}
function ribbon(width: number, c: string, offset = 0) {
  const v: number[] = [],
    ix: number[] = [];
  for (let i = 0; i <= N; i++) {
    const u = i / N,
      p = point(u),
      t = tangent(u);
    for (const side of [-1, 1])
      v.push(p.x + t.z * width * side, p.y + offset, p.z - t.x * width * side);
    if (i < N) {
      const a = i * 2;
      ix.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute(v, 3));
  g.setIndex(ix);
  g.computeVertexNormals();
  const m = mesh(g, c);
  m.receiveShadow = true;
  return m;
}
mesh(islandGeometry(), "#f3dcae").castShadow = false;
const water = makeWater();
scene.add(water);
ribbon(11, "#eed3a0", 0.015);
ribbon(9, "#e4c08a", 0.035);
// Interrupted edge ribbons provide an unmistakable racing route.
for (let i = 0; i < 230; i++) {
  const u = i / 230,
    t = tangent(u);
  for (const side of [-1, 1]) {
    const p = location(u, side * 9.4);
    const g = new T.Group();
    const b = box(
      i % 2 ? "#fff0c9" : "#f18866",
      p.x,
      p.y + 0.12,
      p.z,
      0.34,
      0.2,
      (length / 230) * 0.83,
      g,
    );
    b.rotation.y = Math.atan2(t.x, t.z);
    staticGroup(g);
  }
}
const palms = new Palms();
function umbrella(x: number, z: number, c: string) {
  const g = new T.Group();
  box("#f2e5c1", x, 1.6, z, 0.12, 3.2, 0.12, g);
  mesh(new T.ConeGeometry(2.3, 0.9, 10), c, x, 3.5, z, g);
  for (let k = -1; k <= 1; k += 2) {
    const chair = box("#fff0d6", x + k * 1.2, 0.6, z + 2, 0.8, 0.15, 1.8, g);
    chair.rotation.x = -0.2;
    box("#b78959", x + k * 1.2, 0.3, z + 2, 0.12, 0.6, 1.3, g);
  }
  box("#e87560", x, 0.35, z + 1, 0.7, 0.7, 0.5, g);
  staticGroup(g);
}
function hut(x: number, z: number, c: string) {
  const g = new T.Group();
  box("#ad8659", x, 0.6, z, 8, 1, 6, g);
  box(c, x, 2.4, z, 6.5, 3.2, 4.8, g);
  const roof = mesh(new T.ConeGeometry(5.4, 2.7, 4), "#b58750", x, 5.2, z, g);
  roof.rotation.y = Math.PI / 4;
  box("#244e59", x, 2.6, z + 2.45, 1.8, 2.4, 0.12, g);
  for (const dx of [-2.3, 2.3])
    box("#e2f5e2", x + dx, 2.9, z + 2.48, 1.3, 1.2, 0.12, g);
  staticGroup(g);
}
for (let i = 0; i < 100; i++) {
  const x = -145 + rand() * 287,
    z = -140 + rand() * 270;
  if (nearest(new T.Vector3(x, 0, z)).dist > 15) {
    const size = 0.8 + rand() * 0.45;
    if (coastDistance(x, z) < -4) palms.add(x, z, size);
  }
}
for (let i = 0; i < 13; i++)
  umbrella(
    141 + rand() * 8,
    -90 + i * 14,
    ["#f08372", "#5bc6bb", "#ffdc79"][i % 3],
  );
for (let i = 0; i < 6; i++)
  hut(-45 + i * 16, 118, ["#70bfb6", "#f49a79", "#f0cd75"][i % 3]);
for (let i = 0; i < 45; i++) {
  const x = -160 + rand() * 65,
    z = -140 + rand() * 90;
  if (nearest(new T.Vector3(x, 0, z)).dist < 14) continue;
  const g = new T.Group();
  const r = mesh(
    new T.DodecahedronGeometry(2 + rand() * 6, 0),
    "#939d92",
    x,
    1,
    z,
    g,
  );
  r.scale.set(1, 0.8, 1.1);
  staticGroup(g);
}
// Raised boardwalk and railings.
for (let i = 0; i < 95; i++) {
  const u = 0.405 + i * 0.00125,
    p = point(u),
    t = tangent(u),
    g = new T.Group();
  const b = box(
    i % 3 ? "#ac8155" : "#b98f5e",
    p.x,
    p.y + 0.08,
    p.z,
    18,
    0.18,
    length * 0.0012,
    g,
  );
  b.rotation.y = Math.atan2(t.x, t.z);
  if (i % 4 === 0)
    for (const side of [-1, 1]) {
      const q = location(u, side * 10);
      box("#f2dfb4", q.x, q.y + 0.9, q.z, 0.25, 1.8, 0.25, g);
      const rail = box(
        "#b2865b",
        q.x,
        q.y + 1.4,
        q.z,
        0.22,
        0.18,
        length * 0.005,
        g,
      );
      rail.rotation.y = b.rotation.y;
    }
  staticGroup(g);
}
// Lifeguard stations, surfboards, spectators and festive route flags.
for (const z of [-25, 55]) {
  const g = new T.Group();
  for (const x of [145, 149])
    for (const dz of [-2, 2]) box("#eee4bd", x, 2, z + dz, 0.24, 4, 0.24, g);
  box("#f7e5b1", 147, 4, z, 5, 0.25, 5, g);
  box("#f6faf0", 147, 5, z, 4, 2, 3, g);
  box("#f18169", 147, 6.3, z, 5, 0.35, 4, g);
  box("#e6775b", 147, 5.2, z + 1.53, 0.35, 1.3, 0.08, g);
  box("#e6775b", 147, 5.2, z + 1.54, 1.2, 0.35, 0.08, g);
  staticGroup(g);
}
const flags: T.Mesh[] = [];
for (let i = 0; i < 42; i++) {
  const u = i / 42;
  for (const side of [-1, 1]) {
    const p = location(u, side * 11.8),
      g = new T.Group();
    box("#f8eaca", p.x, p.y + 1.8, p.z, 0.13, 3.6, 0.13, g);
    staticGroup(g);
    const f = mesh(
      new T.PlaneGeometry(1.5, 0.75),
      "#ef806c",
      p.x + 0.75,
      p.y + 3.15,
      p.z,
    );
    (f.material as T.MeshStandardMaterial).side = T.DoubleSide;
    flags.push(f);
  }
}
for (let i = 0; i < 24; i++) {
  const g = new T.Group(),
    x = -50 + i * 4,
    z = 106 + rand() * 3;
  mesh(new T.SphereGeometry(0.3, 6, 5), "#d49b72", x, 1.65, z, g);
  box(
    ["#ef826d", "#58a9bb", "#fff3ce"][i % 3],
    x,
    1.05,
    z,
    0.55,
    0.85,
    0.35,
    g,
  );
  for (const d of [-0.17, 0.17])
    box("#426575", x + d, 0.35, z, 0.16, 0.65, 0.2, g);
  staticGroup(g);
}
for (let i = 0; i < 12; i++) {
  const g = new T.Group(),
    z = -80 + i * 17;
  const surf = mesh(
    new T.SphereGeometry(1, 8, 6),
    ["#f8a263", "#5ab9b7", "#f5edcd"][i % 3],
    137,
    1.2,
    z,
    g,
  );
  surf.scale.set(0.45, 1.8, 0.13);
  surf.rotation.z = 0.25;
  mesh(new T.SphereGeometry(0.45, 8, 6), "#ffcf68", 139, 0.5, z + 3, g);
  staticGroup(g);
}
for (let i = 0; i < 9; i++) {
  const g = new T.Group(),
    x = 190 + rand() * 170,
    z = -180 + rand() * 360;
  const hull = mesh(new T.SphereGeometry(1, 8, 5), "#f8f1d3", x, 0, z, g);
  hull.scale.set(2, 0.8, 5);
  box("#8b755c", x, 4, z, 0.15, 8, 0.15, g);
  const sail = mesh(new T.ConeGeometry(3, 6, 3), "#fff3cf", x, 4.5, z, g);
  sail.scale.z = 0.05;
  staticGroup(g);
}
for (let i = 0; i < 30; i++) {
  const g = new T.Group();
  mesh(new T.SphereGeometry(0.4, 6, 5), "#f6c764", 173, 0.1, -150 + i * 10, g);
  staticGroup(g);
}
// Start arch and checker stripe.
const startPoint = point(0),
  st = tangent(0),
  arch = new T.Group();
arch.position.copy(startPoint);
arch.rotation.y = Math.atan2(st.x, st.z);
for (const x of [-11, 11]) box("#1b6570", x, 4, 0, 0.6, 8, 0.6, arch);
box("#1b6570", 0, 7.5, 0, 22, 1.7, 0.6, arch);
const sign = document.createElement("canvas");
sign.width = 1024;
sign.height = 128;
const sc = sign.getContext("2d")!;
sc.fillStyle = "#175863";
sc.fillRect(0, 0, 1024, 128);
sc.fillStyle = "#ffe3a0";
sc.font = "900 64px Arial";
sc.textAlign = "center";
sc.fillText("SUNCOAST  /  SPRINT", 512, 85);
const signTexture = new T.CanvasTexture(sign);
signTexture.colorSpace = T.SRGBColorSpace;
const sm = new T.Mesh(
  new T.PlaneGeometry(20, 2.5),
  new T.MeshBasicMaterial({
    map: signTexture,
    color: new T.Color(2.2, 2.2, 2.2), // bright enough for the lettering to bloom
    side: T.DoubleSide,
  }),
);
sm.position.set(0, 7.5, -0.34);
sm.rotation.y = Math.PI;
arch.add(sm);
scene.add(arch);
for (let j = 0; j < 2; j++)
  for (let i = 0; i < 18; i++) {
    const q = location(j * 0.001, i - 8.5),
      g = new T.Group();
    const b = box(
      (i + j) % 2 ? "#fff4db" : "#354e4d",
      q.x,
      0.08,
      q.z,
      1,
      0.05,
      length * 0.001,
      g,
    );
    b.rotation.y = arch.rotation.y;
    staticGroup(g);
  }
bake();
palms.build(scene, surfaceMaterial);
// Gulls: a small body with two flapping wings each.
const birds = new T.Group(),
  wings: { l: T.Object3D; r: T.Object3D; phase: number }[] = [];
for (let i = 0; i < 12; i++) {
  const g = new T.Group(),
    body = mesh(new T.SphereGeometry(0.2, 8, 6), "#f7f6f0", 0, 0, 0, g);
  body.scale.set(0.8, 0.7, 2.6);
  mesh(new T.ConeGeometry(0.07, 0.24, 6), "#f0a030", 0, 0, 0.6, g).rotation.x =
    Math.PI / 2;
  const wing = (side: number) => {
    const w = new T.Group(),
      s = new T.Shape(),
      tip = new T.Shape();
    s.moveTo(0, 0.24).lineTo(0.75, 0.32).lineTo(1.35, 0.02);
    s.lineTo(1.3, -0.16).lineTo(0.7, -0.08).lineTo(0, -0.24);
    tip.moveTo(1.35, 0.02).lineTo(1.75, -0.34).lineTo(1.3, -0.16);
    for (const [shape, c] of [
      [s, "#fbfaf5"],
      [tip, "#3a3d42"],
    ] as const) {
      const m = mesh(new T.ShapeGeometry(shape), c, 0, 0, 0, w);
      m.rotation.x = Math.PI / 2;
      (m.material as T.MeshStandardMaterial).side = T.DoubleSide;
    }
    w.scale.x = side;
    g.add(w);
    return w;
  };
  wings.push({ l: wing(-1), r: wing(1), phase: rand() * TAU });
  const a = (i / 12) * TAU + rand() * 0.4,
    far = 45 + rand() * 60;
  g.position.set(Math.sin(a) * far, 22 + rand() * 14, Math.cos(a) * far);
  g.rotation.y = a + Math.PI / 2;
  birds.add(g);
}
function flap() {
  for (const w of wings) {
    // A few beats, then a glide.
    const beat = clamp(Math.sin(worldTime * 0.7 + w.phase) * 2 + 0.8, 0, 1),
      lift = 0.16 + Math.sin(worldTime * 9 + w.phase * 5) * 0.55 * beat;
    w.r.rotation.z = lift;
    w.l.rotation.z = -lift;
  }
}
scene.add(birds);
const CAR_PARTS: Record<string, string> = {
  glass: "#17323d",
  trim: "#2b2f33",
  gap: "#0b0d0f",
  head: "#fff4bb",
  tail: "#f56254",
  tyre: "#24272a",
  rim: "#efe6d2",
  chrome: "#c9ced2",
  caliper: "#f2b632",
  stripe: "#fff3d6",
};
function makeCar(paint: string, number: number) {
  const g = new T.Group(),
    body = new T.Group();
  g.add(body);
  const brakeLight = surfaceMaterial(CAR_PARTS.tail),
    decal = new T.MeshStandardMaterial({
      map: numberTexture(number),
      roughness: 0.35,
    });
  const add = (parts: Parts, parent: T.Object3D) => {
    for (const [name, geo] of parts) {
      const m = mesh(geo, CAR_PARTS[name] ?? paint, 0, 0, 0, parent);
      if (name === "tail") m.material = brakeLight;
      if (name === "decal") m.material = decal;
    }
  };
  // Detailed and distant versions, swapped by distance in render().
  const near: T.Object3D[] = [],
    far: T.Object3D[] = [];
  const both = (a: Parts, b: Parts, parent: T.Object3D) => {
    for (const [parts, list] of [
      [a, near],
      [b, far],
    ] as const) {
      const level = new T.Group();
      add(parts, level);
      parent.add(level);
      list.push(level);
    }
  };
  both(carModel.body, carModel.bodyFar, body);
  g.add(contactShadow());
  const wheels: T.Group[] = [],
    tires: T.Group[] = [];
  for (const z of [-WHEELS.z, WHEELS.z])
    for (const side of [-1, 1]) {
      const w = new T.Group(),
        tire = new T.Group(),
        flip = new T.Group();
      w.position.set(side * WHEELS.x, WHEELS.y, z);
      flip.scale.x = side; // the Blender wheel faces +x
      w.add(flip);
      flip.add(tire);
      g.add(w);
      both(carModel.wheel, carModel.wheelFar, tire);
      wheels.push(w);
      tires.push(tire);
    }
  scene.add(g);
  return { g, body, wheels, tires, brakeLight, near, far };
}
/** Sprung body: each value is an offset with its own velocity. */
type Sway = {
  roll: number;
  rollV: number;
  pitch: number;
  pitchV: number;
  heave: number;
  heaveV: number;
  speed: number; // last step's speed and height, to find accelerations
  y: number;
};
const still = (): Sway => ({
  roll: 0,
  rollV: 0,
  pitch: 0,
  pitchV: 0,
  heave: 0,
  heaveV: 0,
  speed: 0,
  y: 0,
});
type Car = {
  sway: Sway;
  name: string;
  color: string;
  model: ReturnType<typeof makeCar>;
  p: T.Vector3;
  yaw: number;
  speed: number;
  vel: T.Vector3;
  u: number;
  total: number;
  next: number;
  lap: number;
  lapStart: number;
  laps: number[];
  finish: number | null;
  lane: number;
  skill: number;
  steer: number;
  slip: number; // angle between where the nose points and where the car goes
  slide: number; // the drifting part of that angle, and how fast it changes
  slideV: number;
  lean: number; // the small part from ordinary steering
  drift: number; // -1 or 1 while drifting, otherwise 0
  charge: number; // seconds spent in the current drift
};
const colors = [
    "#ff8a34",
    "#6bbec2",
    "#f3cb5f",
    "#a58fce",
    "#4f94d0",
    "#e6e7cc",
  ],
  names = ["YOU", "MAYA", "KAI", "RIO", "NOVA", "FINN"];
const paints = [
  "#ff7414",
  "#1fa79f",
  "#f6c12b",
  "#8a62c8",
  "#2f80d2",
  "#f2ede0",
];
const cars: Car[] = names.map((name, i) => ({
  sway: still(),
  name,
  color: colors[i],
  model: makeCar(paints[i], i + 1),
  p: new T.Vector3(),
  yaw: 0,
  speed: 0,
  vel: new T.Vector3(),
  u: 0,
  total: 0,
  next: 0,
  lap: 0,
  lapStart: 0,
  laps: [],
  finish: null,
  lane: ((i % 3) - 1) * 3.8,
  skill: 0.95 + i * 0.007,
  steer: 0,
  slip: 0,
  slide: 0,
  slideV: 0,
  lean: 0,
  drift: 0,
  charge: 0,
}));
const player = cars[0];
let state: "title" | "countdown" | "race" | "finish" = "title",
  paused = false,
  elapsed = 0,
  countdown = 3.7,
  lastBeep = 4,
  worldTime = 0,
  noticeTime = 0,
  lastRank = 6;
const keys = new Set<string>();
let autoTest = false;
addEventListener("keydown", (e) => {
  if (
    ["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(
      e.code,
    )
  )
    e.preventDefault();
  keys.add(e.code);
  if (e.code === "KeyR" && state === "race") recover(player);
  if (e.code === "Escape" && (state === "race" || state === "countdown"))
    togglePause();
});
addEventListener("keyup", (e) => keys.delete(e.code));
addEventListener("blur", () => {
  keys.clear();
  if (state === "race" && !paused) togglePause();
});
function togglePause() {
  paused = !paused;
  $("pause").hidden = !paused;
  audio.level(paused ? 0 : 0.045);
}
const chase = { yaw: 0, dist: 9, height: 3, side: 0 };
function reset() {
  elapsed = 0;
  countdown = 3.7;
  lastBeep = 4;
  paused = false;
  lastRank = 6;
  for (let i = 0; i < 6; i++) {
    const c = cars[i],
      u = 1 - (14 + Math.floor(i / 2) * 6) / length;
    c.p.copy(location(u, i % 2 ? 3 : -3));
    c.yaw = Math.atan2(tangent(u).x, tangent(u).z);
    c.speed = 0;
    c.vel.set(0, 0, 0);
    c.u = u;
    c.total = u - 1;
    c.next = 0;
    c.lap = 0;
    c.lapStart = 0;
    c.laps = [];
    c.finish = null;
    c.steer = c.slip = c.drift = c.charge = 0;
    c.slide = c.slideV = c.lean = 0;
    c.p.y += surfaceLift(u);
    c.sway = still();
    c.sway.y = c.p.y;
    c.model.g.position.copy(c.p);
    c.model.g.rotation.y = c.yaw;
  }
  chase.yaw = player.yaw;
  chase.dist = 9;
  tracks.clear();
}
function start() {
  audio.init();
  reset();
  state = "countdown";
  $("title").hidden = true;
  $("results").hidden = true;
  $("pause").hidden = true;
  $("hud").hidden = false;
}
$("play").onclick = start;
$("again").onclick = start;
$("restart").onclick = start;
$("resume").onclick = () => togglePause();
function recover(c: Car) {
  const maxU =
    c.next === 0
      ? c.lap === 0
        ? 1 - 8 / length
        : 0.98
      : (c.next - 1) / 12 + 0.012;
  const u = wrap(c.lap === 0 && c.next === 0 ? maxU : Math.min(c.u, maxU));
  c.p.copy(location(u, c === player ? 0 : c.lane));
  const t = tangent(u);
  c.yaw = Math.atan2(t.x, t.z);
  c.speed = c.slip = c.drift = c.charge = 0;
  c.slide = c.slideV = c.lean = 0;
  c.vel.set(0, 0, 0);
  c.u = u;
  if (c === player) notice("BACK ON TRACK");
}
function notice(s: string) {
  $("notice").textContent = s;
  noticeTime = 2.5;
}
class Sound {
  ctx: AudioContext | null = null;
  osc: OscillatorNode | null = null;
  gain: GainNode | null = null;
  noiseGain: GainNode | null = null;
  muted = false;
  init() {
    if (this.ctx) {
      this.ctx.resume();
      return;
    }
    const ctx = (this.ctx = new AudioContext());
    const osc = (this.osc = ctx.createOscillator()),
      gain = (this.gain = ctx.createGain());
    osc.type = "sawtooth";
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 500;
    gain.gain.value = 0.04;
    osc.connect(filter).connect(gain).connect(ctx.destination);
    osc.start();
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate),
      data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++)
      data[i] = (Math.random() * 2 - 1) * 0.3;
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;
    const ng = (this.noiseGain = ctx.createGain());
    ng.gain.value = 0.025;
    const nf = ctx.createBiquadFilter();
    nf.type = "lowpass";
    nf.frequency.value = 650;
    noise.connect(nf).connect(ng).connect(ctx.destination);
    noise.start();
  }
  level(v: number) {
    if (this.gain)
      this.gain.gain.setTargetAtTime(
        this.muted ? 0 : v,
        this.ctx!.currentTime,
        0.1,
      );
  }
  tone(freq: number, dur = 0.15, volume = 0.12) {
    if (!this.ctx || this.muted) return;
    const o = this.ctx.createOscillator(),
      g = this.ctx.createGain();
    o.frequency.value = freq;
    o.connect(g).connect(this.ctx.destination);
    g.gain.setValueAtTime(volume, this.ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + dur);
    o.start();
    o.stop(this.ctx.currentTime + dur);
  }
  update(speed: number, drift: boolean) {
    if (!this.ctx) return;
    this.osc!.frequency.setTargetAtTime(
      45 + Math.abs(speed) * 4.5,
      this.ctx.currentTime,
      0.08,
    );
    this.level(paused ? 0 : 0.025 + Math.abs(speed) * 0.0006);
    this.noiseGain!.gain.setTargetAtTime(
      this.muted || paused ? 0 : drift ? 0.12 : 0.025,
      this.ctx.currentTime,
      0.15,
    );
  }
}
const audio = new Sound();
$("sound").onclick = () => {
  audio.init();
  audio.muted = !audio.muted;
  $("sound").textContent = audio.muted ? "SOUND OFF" : "SOUND ON";
};
const dustCount = 300,
  dustGeo = new T.BufferGeometry(),
  dustPos = new Float32Array(dustCount * 3),
  dustLife = new Float32Array(dustCount);
dustPos.fill(-1000);
dustGeo.setAttribute("position", new T.BufferAttribute(dustPos, 3));
const dust = new Dust(sunDir);
const tracks = new Tracks(12000);
tracks.mesh.renderOrder = 1;
scene.add(tracks.mesh, dust.mesh);
const spot = new T.Vector3(),
  fling = new T.Vector3(),
  across = new T.Vector3();
/** Tracks, dust and flung sand from the four wheels. */
function groundEffects(c: Car, dt: number, planks: boolean, braking: boolean) {
  const nose = c.yaw + c.slip,
    s = Math.sin(nose),
    k = Math.cos(nose),
    v = Math.abs(c.speed),
    slide = clamp(Math.abs(c.slip) / 0.45, 0, 1),
    mine = c === player ? 1 : 0.45;
  across.set(k, 0, -s);
  for (const end of [-1, 1])
    for (const side of [-1, 1]) {
      spot
        .copy(c.p)
        .addScaledVector(across, side * WHEELS.x)
        .add(fling.set(s, 0, k).multiplyScalar(end * WHEELS.z));
      spot.y += 0.006;
      const press =
        v < 0.5
          ? 0
          : planks
            ? slide > 0.4
              ? 0.55
              : 0
            : clamp(0.42 + slide * 0.58 + (braking ? 0.25 : 0), 0, 1);
      // Front wheels only leave their own line when the car is sideways.
      if (c === player || end < 0)
        tracks.lay(
          `${c.name}${end}${side}`,
          spot,
          across,
          0.2 + slide * 0.1,
          end > 0 ? press * (0.35 + 0.65 * slide) : press,
        );
      if (end > 0 || v < 4) continue;
      const amount = (planks ? 0.12 : 1) * mine,
        rate = amount * (v * 0.55 + slide * 62 + (braking ? 12 : 0));
      if (Math.random() < rate * dt) {
        fling
          .copy(c.vel)
          .multiplyScalar(0.28 - slide * 0.1)
          .addScaledVector(
            across,
            Math.sign(c.slip) * -slide * 3.5 + (Math.random() - 0.5) * 2,
          );
        fling.y = 0.7 + Math.random() * (0.8 + slide * 1.3);
        dust.emit(
          spot,
          fling,
          0.75 + Math.random() * 0.5 + slide * 0.75,
          0.26 + slide * 0.3,
          0.7 + Math.random() * 0.5 + slide * 0.6,
        );
      }
      if (Math.random() < amount * (v * 0.35 + slide * 75) * dt) {
        fling
          .copy(c.vel)
          .multiplyScalar(0.45 + Math.random() * 0.2)
          .addScaledVector(
            across,
            Math.sign(c.slip) * -slide * 4 + (Math.random() - 0.5) * 2.5,
          );
        fling.y = 1.6 + Math.random() * (1.5 + slide * 2.2);
        dust.emit(
          spot,
          fling,
          0.035 + Math.random() * 0.05,
          0.95,
          0.45 + Math.random() * 0.35,
          true,
        );
      }
    }
}
function aiInput(c: Car) {
  const look = clamp(7 + c.speed * 0.5, 9, 24),
    u = c.u + look / length;
  let lane = c.lane + Math.sin(elapsed * 0.45 + cars.indexOf(c) * 1.9) * 0.8;
  for (const other of cars) {
    if (other === c) continue;
    let ahead = wrap(other.u - c.u) * length;
    if (ahead > 0 && ahead < 15 && Math.abs(nearest(other.p).lane - lane) < 2.5)
      lane = clamp(lane + (lane > 0 ? -3 : 3), -6, 6);
  }
  const target = location(u, lane),
    desired = Math.atan2(target.x - c.p.x, target.z - c.p.z),
    error = angle(desired - c.yaw);
  const bend = Math.abs(
    angle(
      Math.atan2(tangent(c.u + 0.035).x, tangent(c.u + 0.035).z) -
        Math.atan2(tangent(c.u).x, tangent(c.u).z),
    ),
  );
  const targetSpeed = clamp(36 - bend * 24, 17, 36) * c.skill;
  return {
    throttle: c.speed < targetSpeed ? 1 : 0,
    brake: c.speed > targetSpeed + 2 ? 0.55 : 0,
    steer: clamp(error * 2, -1, 1),
    drift: false,
  };
}
function input() {
  return {
    throttle: keys.has("KeyW") || keys.has("ArrowUp") ? 1 : 0,
    brake: keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0,
    steer:
      (keys.has("KeyA") || keys.has("ArrowLeft") ? 1 : 0) -
      (keys.has("KeyD") || keys.has("ArrowRight") ? 1 : 0),
    drift: keys.has("Space"),
  };
}
let impactCooldown = 0;
/** Development only: lets a trained network drive a car by name. */
const brains = new Map<string, (c: Car) => ReturnType<typeof input>>();
/** Weight transfer. The body leans out of bends, dives under braking, squats
 *  under power and settles with a small bounce, while the wheels stay down. */
function suspension(c: Car, turn: number, dt: number) {
  const w = c.sway,
    v = Math.abs(c.speed),
    surge = clamp((c.speed - w.speed) / dt, -34, 34),
    lift = clamp((c.p.y - w.y) / dt, -6, 6);
  w.speed = c.speed;
  w.y = c.p.y;
  const roll = clamp(c.speed * turn * 0.0031 + c.slip * 0.05, -0.115, 0.115),
    pitch = clamp(-surge * 0.0024, -0.05, 0.08);
  // Soft springs, lightly damped, so each change overshoots once or twice.
  w.rollV += ((roll - w.roll) * 62 - w.rollV * 5.2) * dt;
  w.pitchV += ((pitch - w.pitch) * 78 - w.pitchV * 5.6) * dt;
  const x = c.p.x * 0.9,
    z = c.p.z * 0.9,
    rough = Math.sin(x + Math.sin(z * 1.3)) * Math.sin(z * 1.1 - x * 0.4);
  w.heaveV += (-w.heave * 120 - w.heaveV * 8 + (rough * v) / 9 - lift * 2) * dt;
  w.rollV += Math.sin(x * 1.7 + z) * v * 0.0022 * dt * 10;
  w.roll += w.rollV * dt;
  w.pitch += w.pitchV * dt;
  w.heave = clamp(w.heave + w.heaveV * dt, -0.07, 0.07);
  const b = c.model.body,
    pivot = 0.5; // tilt about the axles, not the ground
  b.rotation.set(w.pitch, 0, w.roll);
  b.position.set(Math.sin(w.roll) * pivot, w.heave, -Math.sin(w.pitch) * pivot);
}
function drive(c: Car, dt: number) {
  const brain = import.meta.env.DEV ? brains.get(c.name) : undefined;
  let inp = brain
    ? brain(c)
    : c !== player || autoTest || c.finish !== null
      ? aiInput(c)
      : input();
  const n = nearest(c.p),
    hard = c.u > 0.405 && c.u < 0.523,
    off = n.dist > 9;
  c.steer = lerp(c.steer, inp.steer, 1 - Math.exp(-9 * dt));
  const acc =
    inp.throttle * 18 -
    inp.brake * (c.speed > 1 ? 30 : 10) -
    c.speed * (off ? 0.9 : 0.14);
  c.speed = clamp(c.speed + acc * dt, -8, off ? 25 : 42);
  // Drifting: hold Space while steering. The back steps out on a damped spring,
  // so the slide takes a moment to build, holds, and settles again on its own.
  // The slide angle also bends the car's path, which is what makes it turn
  // tighter. Steer in to tighten, let the wheel go to hold the angle, steer the
  // other way to swing the car across into a slide on the other side.
  if (!c.drift && inp.drift && Math.abs(inp.steer) > 0.2 && c.speed > 12) {
    c.drift = Math.sign(inp.steer);
    c.charge = 0;
  }
  if (c.drift && (!inp.drift || c.speed < 8)) {
    if (c.charge > 0.6 && c.speed > 12)
      c.speed = Math.min(
        off ? 25 : 42,
        c.speed + Math.min(4, 1 + c.charge * 1.6),
      );
    c.drift = 0;
  }
  const pace = Math.abs(c.speed),
    grip =
      c.steer *
      clamp(pace / 9, 0, 1) *
      (1.65 - Math.min(pace, 42) * 0.017) *
      Math.sign(c.speed);
  let aim = 0, // slide angle the spring pulls towards
    stiff = 3.9,
    damp = 0.82;
  if (c.drift) {
    c.charge += dt;
    let into = c.steer * c.drift; // 1 steering in, -1 steering out
    if (into < -0.55 && c.charge > 0.4 && Math.abs(c.slide) < 0.36) {
      c.drift = -c.drift;
      c.charge = 0;
      into = -into;
    }
    const ease = clamp(c.charge / 0.45, 0, 1);
    aim = c.drift * (0.5 + into * 0.24) * ease * ease * (3 - 2 * ease);
    stiff = 5.6;
    damp = 0.88;
  } else if (inp.drift && c.speed > 1 && Math.abs(inp.steer) <= 0.2)
    c.speed = Math.max(0, c.speed - 14 * dt); // handbrake in a straight line
  c.slideV +=
    ((aim - c.slide) * stiff * stiff - c.slideV * 2 * damp * stiff) * dt;
  c.slide += c.slideV * dt;
  if (!c.drift && Math.abs(c.slide) < 0.002 && Math.abs(c.slideV) < 0.01)
    c.slide = c.slideV = 0;
  const sliding = clamp(Math.abs(c.slide) / 0.5, 0, 1);
  c.speed -= c.speed * 0.42 * Math.abs(c.slide) * dt;
  const turn =
    grip * (1 - 0.45 * sliding) + c.slide * 1.95 * clamp(pace / 16, 0.6, 1);
  c.lean +=
    (c.steer * clamp(c.speed / 42, 0, 1) * 0.1 * (1 - sliding) - c.lean) *
    (1 - Math.exp(-5 * dt));
  c.slip = c.slide + c.lean;
  c.yaw += turn * dt;
  const desired = new T.Vector3(
    Math.sin(c.yaw) * c.speed,
    0,
    Math.cos(c.yaw) * c.speed,
  );
  c.vel.lerp(
    desired,
    1 - Math.exp(-((hard ? 10 : 7) - 1.5 * sliding) * dt),
  );
  c.p.addScaledVector(c.vel, dt);
  const next = nearest(c.p);
  if (next.dist > 11.1) {
    const outward = new T.Vector3(next.t.z, 0, -next.t.x).multiplyScalar(
      Math.sign(next.lane),
    );
    c.p.copy(next.p).addScaledVector(outward, 11.05);
    const vn = c.vel.dot(outward);
    if (vn > 2) c.sway.rollV -= Math.sign(next.lane) * Math.min(0.5, vn * 0.05);
    if (vn > 0) c.vel.addScaledVector(outward, -vn * 1.25);
    c.speed *= 1 - Math.min(0.25, dt * 4);
    c.yaw += angle(Math.atan2(next.t.x, next.t.z) - c.yaw) * dt * 2;
    if (c === player && impactCooldown <= 0) {
      audio.tone(70, 0.12, 0.16);
      impactCooldown = 0.5;
    }
  }
  c.p.y = height(next.u) + surfaceLift(next.u);
  const du = angle((next.u - c.u) * TAU) / TAU;
  if (Math.abs(du) < 0.03) c.total += du;
  c.u = next.u;
  // Ordered checkpoint gates: crossing forward only, no lap credit from resets.
  const prevU = wrap(c.u - du),
    gate = c.next / 12,
    dist = wrap(gate - prevU);
  if (
    c.finish === null &&
    du > 0 &&
    du < 0.03 &&
    dist <= du + 0.00001 &&
    next.dist < 11.3
  ) {
    if (c.next === 0) {
      if (c.lap > 0) {
        const lapTime = elapsed - c.lapStart;
        c.laps.push(lapTime);
        if (c === player) {
          audio.tone(720, 0.22);
          notice(
            c.lap === 2
              ? "FINAL LAP"
              : `LAP ${c.lap === 3 ? 3 : c.lap + 1} · ${format(lapTime)}`,
          );
        }
      }
      c.lap++;
      c.lapStart = elapsed;
      if (c.lap > 3 && c.finish === null) {
        c.finish = elapsed;
        if (c === player) finishRace();
      }
    }
    c.next = (c.next + 1) % 12;
  }
  const m = c.model;
  m.g.position.copy(c.p);
  m.g.rotation.y = c.yaw + c.slip;
  suspension(c, turn, dt);
  m.brakeLight.emissiveIntensity = lerp(
    m.brakeLight.emissiveIntensity,
    inp.brake ? 9 : 1.6,
    dt * 14,
  );
  for (let i = 0; i < 4; i++) {
    m.wheels[i].rotation.y =
      i >= 2 ? clamp(c.steer * 0.4 - c.slip * 1.1, -0.55, 0.55) : 0;
    m.tires[i].rotation.x += (c.speed * dt) / WHEELS.r;
  }
  groundEffects(c, dt, hard, inp.brake > 0 && c.speed > 6);
}
function rank() {
  return [...cars].sort((a, b) =>
    a.finish !== null && b.finish !== null
      ? a.finish - b.finish
      : a.finish !== null
        ? -1
        : b.finish !== null
          ? 1
          : progress(b) - progress(a),
  );
}
function progress(c: Car) {
  return c.lap === 0
    ? c.total
    : ((c.lap - 1) * 12 + (c.next === 0 ? 12 : c.next) - 1) / 12 +
        clamp(wrap(c.u - (c.next === 0 ? 11 : c.next - 1) / 12), 0, 1 / 12);
}
function format(t: number) {
  return `${Math.floor(t / 60)
    .toString()
    .padStart(2, "0")}:${(t % 60).toFixed(2).padStart(5, "0")}`;
}
function finishRace() {
  state = "finish";
  $("results").hidden = false;
  $("hud").hidden = true;
  const r = rank().indexOf(player) + 1;
  $("resultTitle").textContent =
    r === 1 ? "Hello, champion." : r <= 3 ? "Podium paradise." : "What a ride.";
  $("summary").textContent =
    `${r}${r === 1 ? "st" : r === 2 ? "nd" : r === 3 ? "rd" : "th"} place · ${format(player.finish!)} total · ${format(Math.min(...player.laps))} best lap`;
  audio.tone(523, 0.3);
  setTimeout(() => audio.tone(659, 0.3), 180);
  setTimeout(() => audio.tone(784, 0.6), 360);
  updateResults();
}
function updateResults() {
  $("standings").innerHTML = rank()
    .map(
      (c, i) =>
        `<div class="row ${c === player ? "you" : ""}"><b>${i + 1}</b><span style="color:${c.color}">●</span><span>${c.name}</span><b>${c.finish !== null ? format(c.finish) : "RACING · LAP " + Math.min(3, Math.max(1, c.lap))}</b></div>`,
    )
    .join("");
}
const map = $("map") as HTMLCanvasElement,
  mc = map.getContext("2d")!;
function drawMap() {
  mc.clearRect(0, 0, 220, 190);
  const xy = (p: T.Vector3) => [110 + p.x * 0.57, 95 + p.z * 0.57];
  mc.beginPath();
  samples.forEach((p, i) => {
    const [x, y] = xy(p);
    i ? mc.lineTo(x, y) : mc.moveTo(x, y);
  });
  mc.closePath();
  mc.strokeStyle = "#edd7a580";
  mc.lineWidth = 9;
  mc.stroke();
  mc.strokeStyle = "#ffffff50";
  mc.lineWidth = 1;
  mc.stroke();
  for (const c of [...cars.slice(1), player]) {
    const [x, y] = xy(c.p);
    mc.beginPath();
    mc.arc(x, y, c === player ? 5 : 3.5, 0, TAU);
    mc.fillStyle = c === player ? "#fff" : c.color;
    mc.fill();
    if (c === player) {
      mc.strokeStyle = "#ffdc80";
      mc.lineWidth = 2;
      mc.stroke();
    }
  }
  mc.font = "bold 9px Arial";
  mc.fillStyle = "#ffe6a3";
  mc.fillText("SUNCOAST / 01", 13, 20);
}
function hud() {
  const r = rank().indexOf(player) + 1;
  $("position").textContent = String(r);
  if (r < lastRank && state === "race") notice("↑ POSITION GAINED");
  lastRank = r;
  $("lap").textContent = `LAP ${Math.min(3, Math.max(1, player.lap))} / 3`;
  $("time").textContent = format(elapsed);
  $("lapTime").textContent = format(elapsed - player.lapStart);
  $("best").textContent = player.laps.length
    ? format(Math.min(...player.laps))
    : "—";
  $("speed").textContent = String(Math.round(Math.abs(player.speed) * 3.6));
  $("speedbar").style.transform =
    `scaleX(${Math.max(0.03, Math.abs(player.speed) / 42)})`;
  $("surface").textContent =
    player.u > 0.405 && player.u < 0.523
      ? "WOODEN BOARDWALK"
      : Math.abs(player.slide) > 0.2
        ? "DRIFTING"
        : "BEACH SAND";
  drawMap();
}
function step(dt: number) {
  if (paused) return;
  worldTime += dt;
  impactCooldown -= dt;
  noticeTime -= dt;
  if (noticeTime <= 0) $("notice").textContent = "";
  if (state === "countdown") {
    countdown -= dt;
    const num = Math.ceil(countdown);
    $("count").textContent = num > 0 ? String(Math.min(3, num)) : "GO!";
    if (num !== lastBeep && num <= 3) {
      audio.tone(num > 0 ? 440 : 880, num > 0 ? 0.13 : 0.4);
      lastBeep = num;
    }
    if (countdown <= 0) {
      state = "race";
      elapsed = 0;
    }
  }
  if (state === "race" || state === "finish") {
    elapsed += dt;
    if (countdown > -0.8) {
      countdown -= dt;
      if (countdown < -0.8) $("count").textContent = "";
    }
    for (const c of cars) drive(c, dt);
    for (let i = 0; i < 6; i++)
      for (let j = i + 1; j < 6; j++) {
        const a = cars[i],
          b = cars[j],
          d = a.p.distanceTo(b.p);
        if (d < 2.25 && d > 0.001) {
          const n = a.p.clone().sub(b.p).normalize(),
            push = (2.25 - d) * 0.5;
          a.p.addScaledVector(n, push);
          b.p.addScaledVector(n, -push);
          a.speed *= 0.994;
          b.speed *= 0.994;
          for (const [hit, dir] of [
            [a, 1],
            [b, -1],
          ] as const)
            hit.sway.rollV +=
              dir * 0.09 * (n.x * Math.cos(hit.yaw) - n.z * Math.sin(hit.yaw));
          a.vel.addScaledVector(n, 1);
          b.vel.addScaledVector(n, -1);
          if (i === 0 && impactCooldown <= 0) {
            audio.tone(85, 0.1, 0.12);
            impactCooldown = 0.4;
          }
        }
      }
  }
  dust.update(dt);
  tracks.update(worldTime);
}
addSky(scene, renderer);
const pipeline = new Pipeline(renderer, scene, camera, sun, [
  water,
  dust.mesh,
  tracks.mesh,
  palms.group,
  ...cars.map((c) => c.model.g), // too far inland to matter in the reflection
]);
const sunFocus = new T.Vector3();
let last = performance.now(),
  frame = 0;
function render(now: number) {
  // Frame cap, with a little slack for the display's own timing.
  if (FPS_CAP && now - last < 1000 / FPS_CAP - 5) return;
  const dt = clamp((now - last) / 1000, 0, 0.1);
  last = now;
  const parts = Math.max(1, Math.ceil(dt * 60 - 0.01));
  for (let i = 0; i < parts; i++) step(dt / parts);
  if (state === "title") {
    camera.position.set(77 + Math.sin(now * 0.00007) * 5, 14, 115);
    camera.lookAt(122, 1, 40);
    sunFocus.set(112, 0, 55);
  } else {
    const speed = Math.abs(player.speed),
      forward = new T.Vector3(Math.sin(player.yaw), 0, Math.cos(player.yaw));
    // Close chase camera. It sits on the direction of travel, so a drift shows
    // the car's flank, and it moves in and down while sliding.
    const slide = clamp(Math.abs(player.slip) / 0.5, 0, 1),
      ease = (rate: number) => 1 - Math.exp(-dt * rate);
    chase.yaw += angle(player.yaw - chase.yaw) * ease(7);
    chase.dist = lerp(chase.dist, 5.9 + speed * 0.028 - slide * 1.5, ease(3.5));
    chase.height = lerp(
      chase.height,
      2.55 + speed * 0.008 - slide * 0.55,
      ease(3.5),
    );
    chase.side = lerp(chase.side, player.slip * 1.5, ease(4));
    const back = new T.Vector3(Math.sin(chase.yaw), 0, Math.cos(chase.yaw));
    camera.position
      .copy(player.p)
      .addScaledVector(back, -chase.dist)
      .add(
        new T.Vector3(back.z * -chase.side, chase.height, back.x * chase.side),
      );
    const look = player.p.clone().addScaledVector(back, 5);
    look.y += 0.95;
    camera.lookAt(look);
    camera.fov = lerp(camera.fov, 60 + speed * 0.28, dt * 3);
    camera.updateProjectionMatrix();
    sunFocus.copy(player.p).addScaledVector(forward, 45);
  }
  palms.update(camera, sunFocus);
  for (const c of cars) {
    const close = c === player || c.p.distanceTo(camera.position) < 24;
    c.model.near.forEach((o) => (o.visible = close));
    c.model.far.forEach((o) => (o.visible = !close));
  }
  pipeline.aimSun(sunFocus);
  flags.forEach((f, i) => (f.rotation.y = Math.sin(worldTime * 2 + i) * 0.22));
  birds.rotation.y = worldTime * 0.045;
  flap();
  birds.position.x = Math.sin(worldTime * 0.05) * 50;
  if (frame++ % 3 === 0) {
    hud();
    if (state === "finish") updateResults();
  }
  audio.update(player.speed, player.drift !== 0);
  pipeline.render(worldTime, dt);
}
addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  pipeline.resize();
});
reset();
renderer.setAnimationLoop(render);
// Explicit test harness: only enabled with ?test=1, never active in normal play.
if (
  import.meta.env.DEV &&
  new URLSearchParams(window.location.search).has("test")
)
  (window as any).__race = {
    scene, camera, sun, birds, flags, tracks, dust, location, tangent, point, trackLength: length, chase, water, notice,
    fx, // set any strength to 0 to compare with and without that effect
    pipeline,
    render,
    car: () => cars[1].p,
    me: player,
    cars,
    brains,
    palms,
    nearest,
    player,
    clock: () => worldTime,
    hold: () => renderer.setAnimationLoop(null),
    start,
    step: (seconds: number) => {
      for (let i = 0; i < seconds * 60; i++) step(1 / 60);
      hud();
    },
    auto: (v: boolean) => (autoTest = v),
    keys: (list: string[]) => {
      keys.clear();
      list.forEach((k) => keys.add(k));
    },
    recover: () => recover(player),
    snapshot: () => ({
      state,
      elapsed,
      cars: cars.map((c) => ({
        name: c.name,
        lap: c.lap,
        next: c.next,
        u: c.u,
        speed: c.speed,
        finish: c.finish,
        laps: c.laps,
        progress: progress(c),
        distance: nearest(c.p).dist,
      })),
      rank: rank().map((c) => c.name),
    }),
    teleport: (u: number, lane: number) => {
      player.p.copy(location(u, lane));
    },
    pause: () => {
      paused = false;
      $("pause").hidden = true;
    },
  };
if (
  import.meta.env.DEV &&
  new URLSearchParams(window.location.search).has("test")
) {
  const panel = document.createElement("div");
  panel.style.cssText =
    "position:absolute;bottom:60px;left:260px;z-index:100;display:flex;gap:3px";
  document.body.append(panel);
  const testButton = (name: string, fn: () => void) => {
    const b = document.createElement("button");
    b.textContent = name;
    b.style.cssText = "padding:7px;font-size:9px";
    b.onclick = () => {
      paused = false;
      fn();
      hud();
      status.textContent = JSON.stringify((window as any).__race.snapshot());
    };
    panel.append(b);
  };
  const status = document.createElement("pre");
  status.id = "test-status";
  status.style.cssText =
    "position:absolute;top:160px;left:10px;font-size:9px;max-width:280px;max-height:150px;overflow:hidden;white-space:pre-wrap;pointer-events:none;background:#1239";
  document.body.append(status);
  testButton("AUTO", () => (autoTest = !autoTest));
  testButton("+30 SEC", () => {
    for (let i = 0; i < 1800; i++) step(1 / 60);
  });
  testButton("+120 SEC", () => {
    for (let i = 0; i < 7200; i++) step(1 / 60);
  });
  testButton("THROTTLE", () => {
    autoTest = false;
    keys.clear();
    keys.add("KeyW");
    for (let i = 0; i < 120; i++) step(1 / 60);
    keys.clear();
  });
  testButton("BRAKE", () => {
    keys.clear();
    keys.add("KeyS");
    for (let i = 0; i < 120; i++) step(1 / 60);
    keys.clear();
  });
  testButton("DRIFT LEFT", () => {
    keys.clear();
    keys.add("KeyW");
    keys.add("KeyA");
    keys.add("Space");
    for (let i = 0; i < 60; i++) step(1 / 60);
    keys.clear();
  });
  testButton("STEER RIGHT", () => {
    keys.clear();
    keys.add("KeyW");
    keys.add("KeyD");
    for (let i = 0; i < 60; i++) step(1 / 60);
    keys.clear();
  });
  testButton("OFF TRACK", () => player.p.copy(location(player.u, 20)));
  testButton("RESET", () => recover(player));
  testButton("SKIP GATE", () => player.p.copy(location(0.8, 0)));
}
