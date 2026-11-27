// Guns held in the hand: the model is rescaled to its real length and placed
// each frame at the right hand, pointing where the character aims.
import { Scene, Vector3, TransformNode, AssetContainer, LoadAssetContainerAsync, ShadowGenerator, AbstractMesh } from '@babylonjs/core';
import type { WeaponDef } from './config';

const containers = new Map<string, Promise<AssetContainer>>();

export interface Gun {
  def: WeaponDef;
  holder: TransformNode;
  muzzleLocal: Vector3;
}

export async function makeGun(scene: Scene, shadows: ShadowGenerator | null, def: WeaponDef): Promise<Gun> {
  if (!containers.has(def.model!)) containers.set(def.model!, LoadAssetContainerAsync(def.model!, scene));
  const c = await containers.get(def.model!)!;
  const inst = c.instantiateModelsToScene((n) => n, false, { doNotInstantiate: true });
  const root = inst.rootNodes[0] as TransformNode;
  root.computeWorldMatrix(true);
  const { min, max } = root.getHierarchyBoundingVectors(true);
  const size = max.subtract(min), center = min.add(max).scale(0.5);
  const holder = new TransformNode('gun-' + def.id, scene);
  root.parent = holder;
  // grip ~30% from the back of the gun, a bit below the centre (model forward = +Z)
  root.position.set(-center.x, -center.y - size.y * 0.15, -min.z - size.z * 0.3);
  const k = def.length / Math.max(size.x, size.y, size.z);
  holder.scaling.setAll(k);
  root.getChildMeshes(false).forEach((m: AbstractMesh) => { shadows?.addShadowCaster(m, false); m.receiveShadows = true; m.isPickable = false; });
  holder.setEnabled(false);
  return { def, holder, muzzleLocal: new Vector3(0, 0.02 / k, size.z * 0.72) };
}

/** Puts the gun in the hand, pointing toward `aimAt` (or along the forearm). */
export function placeGun(g: Gun, hand: Vector3, forearm: Vector3, aimAt: Vector3 | null, aimW: number): void {
  g.holder.position.copyFrom(hand);
  const along = hand.subtract(forearm).normalize();
  const dir = aimAt && aimW > 0.5 ? aimAt.subtract(hand).normalize() : along;
  g.holder.lookAt(hand.add(dir));
}

export function muzzleWorld(g: Gun): Vector3 {
  g.holder.computeWorldMatrix(true);
  return Vector3.TransformCoordinates(g.muzzleLocal, g.holder.getWorldMatrix());
}
