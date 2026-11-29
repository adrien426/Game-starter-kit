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
  const k = def.length / Math.max(size.x, size.y, size.z);
  holder.scaling.setAll(k);
  pivot.getChildMeshes(false).forEach((m: AbstractMesh) => { shadows?.addShadowCaster(m, false); m.receiveShadows = true; m.isPickable = false; });
  holder.setEnabled(false);
  return { def, holder, muzzleLocal: new Vector3(0, 0.02 / k, size.z * 0.72) };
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
