// Clothes: the colour of the top, the trousers and the shoes, and accessories
// (cap, hat, sunglasses) made here and fixed to the head. Kept per character
// in localStorage ("kit-outfit-<model>").
import { Scene, Vector3, Color3, PBRMaterial, MeshBuilder, TransformNode, Quaternion, AbstractMesh, Mesh } from '@babylonjs/core';
import { SETTINGS } from './config';
import type { CharacterModel } from './character';
import { wearsHelmet, showHelmet } from './armour';
import { loadProp } from './props';

export type Part = 'top' | 'pants' | 'shoes';
export type Accessory = 'none' | 'cap' | 'hat' | 'glasses' | 'capGlasses';
export interface Outfit { top: string; pants: string; shoes: string; acc: Accessory; accColor: string }
export const NO_OUTFIT: Outfit = { top: '', pants: '', shoes: '', acc: 'none', accColor: '#c62828' };
export const COLORS = ['', '#f5f5f5', '#212121', '#c62828', '#1565c0', '#2e7d32', '#f9a825', '#6a1b9a', '#ef6c00', '#00838f', '#ad1457', '#5d4037', '#90a4ae'];

const PARTS: Record<Part, RegExp> = {
  top: /shirt|hoodie|top|jacket|suit|coat|vest|sweat|tshirt|torso|upper/i,
  pants: /pant|jean|trouser|short|lower|legs/i,
  shoes: /shoe|sneaker|boot|heel|feet|foot/i,
};

export function loadOutfit(url: string): Outfit {
  try { return { ...NO_OUTFIT, ...JSON.parse(SETTINGS.get('outfit-' + url, '{}')) }; } catch { return { ...NO_OUTFIT }; }
}
export function saveOutfit(url: string, o: Outfit): void { SETTINGS.set('outfit-' + url, JSON.stringify(o)); }

/** Which clothes this character has as separate pieces (Adam: hoodie, pants, sneakers). */
export function partsOf(model: CharacterModel): Part[] {
  return (Object.keys(PARTS) as Part[]).filter((p) => model.meshes.some((m) => PARTS[p].test(m.name) || PARTS[p].test(m.material?.name ?? '')));
}

/** The cloth textures are dark (jeans, black shoes): the tint is boosted so the colour shows. */
const GAIN: Record<Part, number> = { top: 1.6, pants: 3.2, shoes: 2.2 };

const originals = new WeakMap<AbstractMesh, PBRMaterial>();
let accRoot: TransformNode | null = null;

/** Puts the outfit on the character (colours tint the cloth texture). */
export function applyOutfit(scene: Scene, model: CharacterModel, o: Outfit): void {
  for (const m of model.meshes) {
    const part = (Object.keys(PARTS) as Part[]).find((p) => PARTS[p].test(m.name) || PARTS[p].test(m.material?.name ?? ''));
    if (!part) continue;
    const mat = m.material as PBRMaterial | null;
    if (!mat) continue;
    if (!originals.has(m)) { originals.set(m, mat); m.material = mat.clone(mat.name + '-outfit'); } // own copy: the NPCs keep theirs
    const own = m.material as PBRMaterial;
    const c = o[part];
    own.albedoColor = c ? Color3.FromHexString(c).toLinearSpace().scale(GAIN[part]) : originals.get(m)!.albedoColor.clone();
  }
  // accessories on the head
  accRoot?.dispose(false, true);
  accRoot = null;
  // the helmet goes instead of a cap or a hat (glasses stay)
  const acc: Accessory = wearsHelmet() ? (o.acc === 'glasses' || o.acc === 'capGlasses' ? 'glasses' : 'none') : o.acc;
  if (acc === 'none') return;
  o = { ...o, acc };
  const head = model.nodes.get('Head'), top = model.nodes.get('HeadTop_End');
  if (!head) return;
  // Built straight in the head bone's own space (Mixamo: +Y up the skull, +Z where the face looks,
  // metres): no world matrix needed, so it is right even before the first frame or mid-animation.
  // sizes in metres for a 23 cm head (Head bone -> HeadTop_End), scaled for other heads
  const k = Math.max(0.15, top ? top.position.length() : 0.23) / 0.23;
  const root = new TransformNode('accessories', scene);
  root.parent = head;
  root.scaling.setAll(k);
  const mat = new PBRMaterial('accMat', scene);
  mat.albedoColor = Color3.FromHexString(o.accColor).toLinearSpace(); mat.roughness = 0.75; mat.metallic = 0;
  mat.backFaceCulling = false;
  const dark = new PBRMaterial('glassesMat', scene);
  dark.albedoColor = new Color3(0.01, 0.01, 0.012); dark.roughness = 0.08; dark.metallic = 0.2;
  dark.backFaceCulling = false;
  const frame = new PBRMaterial('glassesFrame', scene);
  frame.albedoColor = new Color3(0.02, 0.02, 0.02); frame.roughness = 0.4;
  const add = (m: Mesh, mt: PBRMaterial) => { m.material = mt; m.parent = root; m.isPickable = false; return m; };
  if (o.acc === 'cap' || o.acc === 'capGlasses') {
    // a real baseball cap (3D repo), tinted with the chosen colour, fitted over the hair
    const mine = root, tint = Color3.FromHexString(o.accColor).toLinearSpace();
    void loadProp(scene, 'models/characters/cap.glb', 'cap').then(({ root: r, inner, min, max, center }) => {
      if (accRoot !== mine) { r.dispose(false, true); return; } // changed meanwhile
      inner.position.set(-center.x, -max.y, -min.z); // top of the crown at 0, back of the cap at 0
      r.scaling.setAll(0.222 / (max.x - min.x));
      r.parent = mine;
      r.position.set(0, 0.275, -0.112);
      inner.getChildMeshes(false).forEach((m) => {
        if (!m.material) return;
        const cm = (m.material as PBRMaterial).clone('capMat');
        cm.albedoColor = tint; cm.backFaceCulling = false;
        m.material = cm;
      });
    });
  }
  if (o.acc === 'hat') {
    const brim = add(MeshBuilder.CreateCylinder('hatBrim', { diameter: 0.34, height: 0.008, tessellation: 32 }, scene), mat);
    brim.position.set(0, 0.155, 0.02);
    const crown = add(MeshBuilder.CreateCylinder('hatCrown', { diameterTop: 0.2, diameterBottom: 0.235, height: 0.13, tessellation: 28 }, scene), mat);
    crown.position.set(0, 0.155 + 0.065, 0.02);
    const band = add(MeshBuilder.CreateCylinder('hatBand', { diameter: 0.237, height: 0.025, tessellation: 28 }, scene), frame);
    band.position.set(0, 0.17, 0.02);
  }
  if (o.acc === 'glasses' || o.acc === 'capGlasses') {
    for (const sx of [-1, 1]) {
      const lens = add(MeshBuilder.CreateDisc('lens', { radius: 0.022, tessellation: 18 }, scene), dark);
      lens.scaling.y = 0.8;
      lens.position.set(sx * 0.031, 0.095, 0.128);
      lens.rotation.y = Math.PI + sx * 0.12; // facing forward, following the face curve
      const rim = add(MeshBuilder.CreateTorus('rim', { diameter: 0.046, thickness: 0.004, tessellation: 18 }, scene), frame);
      rim.scaling.z = 0.8;
      rim.rotation.x = Math.PI / 2;
      rim.position.copyFrom(lens.position);
      const arm = add(MeshBuilder.CreateBox('arm', { width: 0.004, height: 0.006, depth: 0.11 }, scene), frame);
      arm.position.set(sx * 0.07, 0.097, 0.075);
      arm.rotation.y = sx * 0.12;
    }
    const bridge = add(MeshBuilder.CreateBox('bridge', { width: 0.02, height: 0.004, depth: 0.004 }, scene), frame);
    bridge.position.set(0, 0.1, 0.13);
  }
  accRoot = root;
}

/** First-person aim: the camera is at the eyes, a cap visor would be in the way. */
export function showAccessories(on: boolean): void {
  showHelmet(on);
  if (accRoot && accRoot.isEnabled(false) !== on) accRoot.setEnabled(on);
}
