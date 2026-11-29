// Body armour from the gun shop: a bulletproof vest and a ballistic helmet.
// - Vest: stops handgun bullets on the chest, the belly and the back (you still feel the blow),
//   rifle bullets lose most of their power; knives and blades do much less. It wears out (0..100).
// - Helmet: stops a handgun bullet on the top, the sides and the back of the skull (not in the face),
//   and protects from blows on the head. It wears out too.
// Kept from one game to the next; lost when you die.
import { Scene, Color3, PBRMaterial, MeshBuilder, TransformNode, Mesh } from '@babylonjs/core';
import { SETTINGS } from './config';
import type { CharacterModel } from './character';

export interface Armour { vest: number; helmet: number }

export function loadArmour(): Armour {
  try { const a = JSON.parse(SETTINGS.get('armour', '{}')); return { vest: Number(a.vest) || 0, helmet: Number(a.helmet) || 0 }; } catch { return { vest: 0, helmet: 0 }; }
}
export function saveArmour(a: Armour): void { SETTINGS.set('armour', JSON.stringify(a)); }

let vestRoot: TransformNode | null = null, helmetRoot: TransformNode | null = null;

function mat(scene: Scene, name: string, hex: string, rough: number): PBRMaterial {
  const m = new PBRMaterial(name, scene);
  m.albedoColor = Color3.FromHexString(hex).toLinearSpace(); m.roughness = rough; m.metallic = 0;
  return m;
}

/** Shows the vest / helmet on the character (built in the bones' own space: Y up, Z forward, metres). */
export function showArmour(scene: Scene, model: CharacterModel, a: Armour): void {
  vestRoot?.dispose(false, true); vestRoot = null;
  helmetRoot?.dispose(false, true); helmetRoot = null;
  const add = (m: Mesh, mt: PBRMaterial, parent: TransformNode) => { m.material = mt; m.parent = parent; m.isPickable = false; return m; };
  const spine = model.nodes.get('Spine1'), head = model.nodes.get('Head'), top = model.nodes.get('HeadTop_End');
  const k = Math.max(0.15, top ? top.position.length() : 0.23) / 0.23; // 1 for Adam, smaller for a smaller body
  if (a.vest > 0 && spine) {
    const root = new TransformNode('vest', scene); root.parent = spine;
    root.scaling.set(k, Math.sqrt(k), k);
    const cloth = mat(scene, 'vestCloth', '#2f3328', 0.85), strap = mat(scene, 'vestStrap', '#1b1d18', 0.7);
    // the body of the vest: an oval tube from the belt to under the arms
    const body = add(MeshBuilder.CreateCylinder('vestBody', { diameter: 1, height: 0.4, tessellation: 24 }, scene), cloth, root);
    body.scaling.set(0.4, 1, 0.29);
    body.position.set(0, 0.06, 0.02);
    // the plates in front and behind (a bit thicker)
    for (const z of [0.155, -0.12]) {
      const plate = add(MeshBuilder.CreateBox('vestPlate', { width: 0.27, height: 0.3, depth: 0.03 }, scene), cloth, root);
      plate.position.set(0, 0.1, z);
    }
    // pouches on the belly
    for (const x of [-0.08, 0, 0.08]) {
      const pouch = add(MeshBuilder.CreateBox('vestPouch', { width: 0.065, height: 0.09, depth: 0.04 }, scene), strap, root);
      pouch.position.set(x, -0.06, 0.17);
    }
    // shoulder straps
    for (const x of [-0.1, 0.1]) {
      const s = add(MeshBuilder.CreateBox('vestStrap', { width: 0.065, height: 0.025, depth: 0.27 }, scene), strap, root);
      s.position.set(x, 0.275, 0.02);
    }
    vestRoot = root;
  }
  if (a.helmet > 0 && head) {
    const root = new TransformNode('helmet', scene); root.parent = head;
    const shell = mat(scene, 'helmetShell', '#3b4031', 0.6);
    shell.backFaceCulling = false;
    const dome = add(MeshBuilder.CreateSphere('helmetDome', { diameterX: 0.25, diameterY: 0.29, diameterZ: 0.285, segments: 20, slice: 0.56 }, scene), shell, root);
    dome.position.set(0, 0.1, 0.012);
    const rim = add(MeshBuilder.CreateTorus('helmetRim', { diameter: 0.25, thickness: 0.016, tessellation: 28 }, scene), shell, root);
    rim.scaling.z = 1.13;
    rim.position.set(0, 0.085, 0.012);
    const strapM = mat(scene, 'helmetStrap', '#151515', 0.8);
    for (const x of [-0.105, 0.105]) { // chin straps
      const s = add(MeshBuilder.CreateBox('chinStrap', { width: 0.008, height: 0.12, depth: 0.018 }, scene), strapM, root);
      s.position.set(x, 0.03, 0.03);
    }
    root.scaling.setAll(k); // on a smaller head (Lucia), smaller
    helmetRoot = root;
  }
}

/** The helmet hides the cap / hat (they do not fit together). */
export const wearsHelmet = () => !!helmetRoot;

/** First-person aim: nothing on the head in front of the camera. */
export function showHelmet(on: boolean): void {
  if (helmetRoot && helmetRoot.isEnabled(false) !== on) helmetRoot.setEnabled(on);
}
