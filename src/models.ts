import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";

// Models are made in Blender by the scripts in blender/ and loaded from
// public/models. Each part is keyed by its Blender material name.
export type Parts = Map<string, T.BufferGeometry>;
export const WHEELS = { x: 0.9, y: 0.48, z: 1.26, r: 0.48 };

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
async function load(file: string) {
  const { scene } = await loader.loadAsync(
    `${import.meta.env.BASE_URL}models/${file}`,
  );
  scene.updateMatrixWorld(true);
  const out = new Map<string, Parts>();
  scene.traverse((o) => {
    if (!(o instanceof T.Mesh)) return;
    // One Blender object with several materials arrives as a group of meshes.
    const owner = o.parent && o.parent !== scene ? o.parent : o;
    if (!out.has(owner.name)) out.set(owner.name, new Map());
    const g = new T.BufferGeometry(),
      src = o.geometry as T.BufferGeometry;
    // Undo the compact number formats used in the file.
    for (const name of ["position", "normal", "uv", "color"]) {
      const a = src.getAttribute(name);
      if (!a) continue;
      const v = new Float32Array(a.count * a.itemSize);
      for (let i = 0; i < a.count; i++)
        for (let j = 0; j < a.itemSize; j++)
          v[i * a.itemSize + j] = a.getComponent(i, j);
      g.setAttribute(name, new T.BufferAttribute(v, a.itemSize));
    }
    g.setIndex(src.index);
    g.applyMatrix4(o.matrixWorld);
    out.get(owner.name)!.set((o.material as T.Material).name, g);
  });
  return out;
}
const [car, trees] = await Promise.all([load("car.glb"), load("palms.glb")]);
export const carModel = {
  body: car.get("body")!,
  wheel: car.get("wheel")!,
  bodyFar: car.get("body_far")!,
  wheelFar: car.get("wheel_far")!,
};

export function numberTexture(n: number) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  g.fillStyle = "#f4f2ea";
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = "#15191c";
  g.font = "900 88px Arial";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(String(n), 64, 69);
  const t = new T.CanvasTexture(c);
  t.colorSpace = T.SRGBColorSpace;
  t.anisotropy = 8;
  t.flipY = false;
  return t;
}

/** Palms as instances: detailed near the camera, light further off, and
 *  without shadows once they are beyond the shadow map. */
export class Palms {
  readonly group = new T.Group();
  private spots: { p: T.Vector3; m: T.Matrix4; kind: number }[] = [];
  private sets: T.InstancedMesh[][][] = [];
  add(x: number, z: number, scale: number) {
    const p = new T.Vector3(x, -0.1, z),
      turn = new T.Quaternion().setFromAxisAngle(
        new T.Vector3(0, 1, 0),
        x * 7.3 + z,
      );
    this.spots.push({
      p,
      m: new T.Matrix4().compose(p, turn, new T.Vector3().setScalar(scale)),
      kind: this.spots.length % 3,
    });
  }
  build(scene: T.Scene, material: (name: string) => T.Material) {
    scene.add(this.group);
    const cache = new Map<string, T.Material>(),
      shared = (m: string) => {
        if (!cache.has(m)) cache.set(m, material(m));
        return cache.get(m)!;
      };
    const make = (name: string, shadow: boolean) =>
      [...trees.get(name)!].map(([m, g]) => {
        const mesh = new T.InstancedMesh(g, shared(m), this.spots.length);
        mesh.castShadow = shadow;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false; // culled per tree in update
        this.group.add(mesh);
        return mesh;
      });
    for (let k = 0; k < 3; k++)
      this.sets.push([
        make(`palm${k}`, true),
        make(`palm${k}_far`, true),
        make(`palm${k}_far`, false),
      ]);
  }
  update(camera: T.Camera, sunFocus: T.Vector3) {
    const look = camera.getWorldDirection(new T.Vector3()),
      n = this.sets.map(() => [0, 0, 0]);
    for (const { p, m, kind } of this.spots) {
      const d = p.distanceTo(camera.position),
        ahead = p.clone().sub(camera.position).dot(look);
      if (ahead < -18) continue; // still close enough behind to cast a shadow
      const level = d < 32 ? 0 : p.distanceTo(sunFocus) < 85 ? 1 : 2,
        i = n[kind][level]++;
      for (const mesh of this.sets[kind][level]) mesh.setMatrixAt(i, m);
    }
    this.sets.forEach((s, k) =>
      s.forEach((list, j) =>
        list.forEach((mesh) => {
          mesh.count = n[k][j];
          mesh.visible = mesh.count > 0;
          mesh.instanceMatrix.needsUpdate = true;
        }),
      ),
    );
  }
}
