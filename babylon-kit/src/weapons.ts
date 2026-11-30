// Guns held in the hand: the model is rescaled to its real length and placed
// each frame at the right hand, pointing where the character aims.
import { Scene, Vector3, TransformNode, AssetContainer, LoadAssetContainerAsync, ShadowGenerator, AbstractMesh, PBRMaterial, Color3 } from '@babylonjs/core';
import type { WeaponDef } from './config';

const containers = new Map<string, Promise<AssetContainer>>();

export interface Gun {
  def: WeaponDef;
  holder: TransformNode;
  muzzleLocal: Vector3;
  /** The end of the barrel (holder space, from the model's front vertices): where a suppressor screws on. */
  barrelTip: Vector3;
  suppressor?: TransformNode;
}

/** Guns a suppressor fits on (not revolvers, shotguns, the minigun, the railgun, the flamethrower). */
export const SUPPRESSIBLE = new Set(['pistol', 'glock', 'smg', 'smg2', 'rifle', 'aug', 'm16', 'carbine', 'sniper', 'sniper2']);

let suppressorModel: Promise<AssetContainer> | null = null;

/** Screws a suppressor (black matte metal) on the barrel, or takes it off. */
export async function setSuppressor(scene: Scene, g: Gun, on: boolean): Promise<void> {
  if (!on) { g.suppressor?.dispose(false, true); g.suppressor = undefined; return; }
  if (g.suppressor) return;
  suppressorModel ??= LoadAssetContainerAsync('models/weapons/suppressor.glb', scene);
  const c = await suppressorModel;
  const inst = c.instantiateModelsToScene((n) => 'sup-' + n, true, { doNotInstantiate: true });
  const node = new TransformNode('suppressor', scene);
  const turn = new TransformNode('suppressorTurn', scene);
  turn.parent = node;
  for (const r of inst.rootNodes) r.parent = turn;
  turn.rotation.y = -Math.PI / 2; // the model lies along +X, thread toward -X: now along +Z, thread back
  turn.computeWorldMatrix(true);
  const { min, max } = turn.getHierarchyBoundingVectors(true);
  const len = max.z - min.z, k = g.holder.scaling.x;
  const want = g.def.twoHands ? 0.2 : 0.16; // m
  const sc = want / len / k;
  turn.scaling.setAll(sc);
  turn.position.set(-(min.x + max.x) / 2 * sc, -(min.y + max.y) / 2 * sc, -min.z * sc - 0.01 / k); // thread a little inside the muzzle
  const black = new PBRMaterial('suppressorMat', scene);
  black.albedoColor = new Color3(0.035, 0.035, 0.04); black.metallic = 0.55; black.roughness = 0.5;
  turn.getChildMeshes(false).forEach((m: AbstractMesh) => {
    const old = m.material as PBRMaterial | null;
    if (old?.bumpTexture) black.bumpTexture = old.bumpTexture;
    m.material = black; m.isPickable = false;
  });
  node.parent = g.holder;
  node.position.copyFrom(g.barrelTip);
  node.setEnabled(true);
  g.suppressor = node;
}

export async function makeGun(scene: Scene, shadows: ShadowGenerator | null, def: WeaponDef): Promise<Gun> {
  if (!containers.has(def.model!)) containers.set(def.model!, LoadAssetContainerAsync(def.model!, scene));
  const c = await containers.get(def.model!)!;
  const inst = c.instantiateModelsToScene((n) => n, false, { doNotInstantiate: true });
  const root = inst.rootNodes[0] as TransformNode;
  // the model turned around if its muzzle / blade points to -Z
  const pivot = new TransformNode('gunPivot-' + def.id, scene);
  root.parent = pivot;
  if (def.flip) pivot.rotation.y = Math.PI;
  pivot.computeWorldMatrix(true);
  const { min, max } = pivot.getHierarchyBoundingVectors(true);
  const size = max.subtract(min), center = min.add(max).scale(0.5);
  const holder = new TransformNode('gun-' + def.id, scene);
  pivot.parent = holder;
  // the hand: guns ~30% from the back, a bit below the centre; a bat / sword / knife on its handle (forward = +Z)
  pivot.position.set(-center.x, -center.y - (def.melee ? 0 : size.y * 0.15), -min.z - size.z * (def.grip ?? 0.3));
  // the end of the barrel: the middle of the most forward vertices (the muzzle)
  holder.computeWorldMatrix(true);
  const pts: Vector3[] = [];
  for (const m of pivot.getChildMeshes(false)) {
    const pos = m.getVerticesData('position');
    if (!pos) continue;
    const wm = m.computeWorldMatrix(true);
    for (let i = 0; i < pos.length; i += 3 * Math.max(1, Math.floor(pos.length / 30000))) pts.push(Vector3.TransformCoordinates(new Vector3(pos[i], pos[i + 1], pos[i + 2]), wm));
  }
  let barrelTip = new Vector3(0, 0, size.z * 0.7);
  if (pts.length) {
    const front = Math.max(...pts.map((v) => v.z)), slice = pts.filter((v) => v.z > front - size.z * 0.025);
    const c = slice.reduce((a, v) => a.addInPlace(v), Vector3.Zero()).scale(1 / slice.length);
    barrelTip = new Vector3(c.x, c.y, front);
  }
  const k = def.length / Math.max(size.x, size.y, size.z);
  holder.scaling.setAll(k);
  pivot.getChildMeshes(false).forEach((m: AbstractMesh) => { shadows?.addShadowCaster(m, false); m.receiveShadows = true; m.isPickable = false; });
  holder.setEnabled(false);
  return { def, holder, muzzleLocal: new Vector3(0, 0.02 / k, size.z * 0.72), barrelTip };
}

/** Puts the gun's grip at `grip`, barrel along `dir`. */
export function placeGun(g: Gun, grip: Vector3, dir: Vector3): void {
  g.holder.position.copyFrom(grip);
  g.holder.lookAt(grip.add(dir));
}

export function muzzleWorld(g: Gun): Vector3 {
  g.holder.computeWorldMatrix(true);
  return Vector3.TransformCoordinates(g.muzzleLocal, g.holder.getWorldMatrix());
}
