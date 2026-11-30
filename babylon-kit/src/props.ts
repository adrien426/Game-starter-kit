// Small models worn on the body (cap, vest...): loaded once, then a copy each time.
import { Scene, TransformNode, AssetContainer, LoadAssetContainerAsync, AbstractMesh, Vector3 } from '@babylonjs/core';

const cache = new Map<string, Promise<AssetContainer>>();

/** A copy of the model under a new node; `size` is its bounding box (model units) and `center` its middle. */
export async function loadProp(scene: Scene, url: string, name: string): Promise<{ root: TransformNode; inner: TransformNode; size: Vector3; center: Vector3; min: Vector3; max: Vector3 }> {
  if (!cache.has(url)) cache.set(url, LoadAssetContainerAsync(url, scene));
  const c = await cache.get(url)!;
  const inst = c.instantiateModelsToScene((n) => name + '-' + n, true, { doNotInstantiate: true });
  const root = new TransformNode(name, scene), inner = new TransformNode(name + 'Inner', scene);
  inner.parent = root;
  for (const r of inst.rootNodes) r.parent = inner;
  inner.computeWorldMatrix(true);
  const { min, max } = inner.getHierarchyBoundingVectors(true);
  inner.getChildMeshes(false).forEach((m: AbstractMesh) => { m.isPickable = false; });
  return { root, inner, size: max.subtract(min), center: min.add(max).scale(0.5), min, max };
}
