// Clothes: the colour of the top, the trousers and the shoes, and accessories
// (cap, hat, sunglasses) made here and fixed to the head. Kept per character
// in localStorage ("kit-outfit-<model>").
import { Scene, Vector3, Color3, PBRMaterial, MeshBuilder, TransformNode, Quaternion, AbstractMesh, Mesh, StandardMaterial } from '@babylonjs/core';
import { SETTINGS } from './config';
import type { CharacterModel } from './character';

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
  if (o.acc === 'none') return;
  const head = model.nodes.get('Head'), top = model.nodes.get('HeadTop_End');
  if (!head) return;
  head.computeWorldMatrix(true); top?.computeWorldMatrix(true);
  const hp = head.getAbsolutePosition(), tp = top ? top.getAbsolutePosition() : hp.add(new Vector3(0, 0.2, 0));
  const size = Math.max(0.12, Vector3.Distance(hp, tp)); // base of the skull -> top of the head
  const root = new TransformNode('accessories', scene);
  const body = model.body; body.computeWorldMatrix(true);
  // a "head frame" (up = skull axis, forward = where the body faces), then parented to the head bone
  const up = tp.subtract(hp).normalize();
  const f0 = Vector3.TransformNormal(new Vector3(0, 0, 1), body.getWorldMatrix()).normalize();
  const right = Vector3.Cross(up, f0).normalize();
  const fwd = Vector3.Cross(right, up).normalize();
  root.position.copyFrom(hp);
  root.rotationQuaternion = Quaternion.FromLookDirectionLH(fwd.negate(), up) // this helper points -Z at the direction given;
  const mat = new PBRMaterial('accMat', scene);
  mat.albedoColor = Color3.FromHexString(o.accColor).toLinearSpace(); mat.roughness = 0.7; mat.metallic = 0;
  const dark = new StandardMaterial('glassesMat', scene);
  dark.diffuseColor = new Color3(0.02, 0.02, 0.03); dark.specularColor = new Color3(0.6, 0.6, 0.6);
  const add = (m: Mesh, mt: PBRMaterial | StandardMaterial) => { m.material = mt; m.parent = root; m.isPickable = false; return m; };
  const crown = size * 0.95; // top of the head above the base
  if (o.acc === 'cap' || o.acc === 'capGlasses') {
    const dome = add(MeshBuilder.CreateSphere('capDome', { diameter: size * 1.18, segments: 12, slice: 0.5 }, scene), mat);
    dome.position.set(0, crown * 0.62, -size * 0.04);
    const visor = add(MeshBuilder.CreateCylinder('capVisor', { diameter: size * 1.0, height: 0.012, tessellation: 16, arc: 0.5 }, scene), mat);
    visor.position.set(0, crown * 0.6, size * 0.36); visor.rotation.y = -Math.PI / 2; visor.rotation.x = 0.12;
  }
  if (o.acc === 'hat') {
    const brim = add(MeshBuilder.CreateCylinder('hatBrim', { diameter: size * 1.8, height: 0.015, tessellation: 24 }, scene), mat);
    brim.position.set(0, crown * 0.68, 0);
    const crownM = add(MeshBuilder.CreateCylinder('hatCrown', { diameterTop: size * 0.95, diameterBottom: size * 1.12, height: size * 0.75, tessellation: 20 }, scene), mat);
    crownM.position.set(0, crown * 0.68 + size * 0.37, 0);
  }
  if (o.acc === 'glasses' || o.acc === 'capGlasses') {
    for (const s of [-1, 1]) {
      const lens = add(MeshBuilder.CreateDisc('lens', { radius: size * 0.17, tessellation: 14 }, scene), dark);
      lens.position.set(s * size * 0.19, size * 0.47, size * 0.43); lens.rotation.y = Math.PI;
    }
    const bridge = add(MeshBuilder.CreateBox('bridge', { width: size * 0.18, height: 0.008, depth: 0.008 }, scene), dark);
    bridge.position.set(0, size * 0.5, size * 0.45);
  }
  root.setParent(head);
  accRoot = root;
}

/** First-person aim: the camera is at the eyes, a cap visor would be in the way. */
export function showAccessories(on: boolean): void {
  if (accRoot && accRoot.isEnabled(false) !== on) accRoot.setEnabled(on);
}
