// Shared by the player and the NPCs: loading a Mixamo character, retargeting
// the shared animation library, cross-fading, Havok character controller
// movement, health, one-shot actions (punches, hit reactions, death).
import {
  Scene, Vector3, Quaternion, TransformNode, AnimationGroup, AssetContainer, LoadAssetContainerAsync,
  ShadowGenerator, PhysicsCharacterController, CharacterSupportedState, AbstractMesh, Node,
  PBRMaterial, DynamicTexture, MeshUVSpaceRenderer, Material,
} from '@babylonjs/core';
import { effects } from './combat';
import { woundFromHit, Wound, WoundKind, Limb } from './anatomy';
import { waterLevelAt } from './water';
import { GLTFLoaderAnimationStartMode } from '@babylonjs/loaders/glTF';
import { ANIMATIONS_URL, PHYSICS, PLAYER, CHAR_GROUP, WATER, FALL } from './config';

const UP = new Vector3(0, 1, 0);
const DOWN = new Vector3(0, -1, 0);
const GRAVITY = new Vector3(0, PHYSICS.gravity, 0);
const NO_AUTOPLAY = { pluginOptions: { gltf: { animationStartMode: GLTFLoaderAnimationStartMode.NONE } } };

const containers = new Map<string, Promise<AssetContainer>>();
function load(scene: Scene, url: string): Promise<AssetContainer> {
  if (!containers.has(url)) containers.set(url, LoadAssetContainerAsync(url, scene, NO_AUTOPLAY));
  return containers.get(url)!;
}

export interface CharacterModel {
  body: TransformNode; // feet position + facing
  nodes: Map<string, TransformNode>; // bones by name (Hips, RightHand...)
  groups: Record<string, AnimationGroup>;
  meshes: AbstractMesh[]; // skinned meshes (wounds are painted into them)
}

/** Loads (or clones) a character and binds the animation library to its bones. */
export async function loadCharacter(scene: Scene, shadows: ShadowGenerator | null, url: string, only?: string[]): Promise<CharacterModel> {
  const [c, lib] = await Promise.all([load(scene, url), load(scene, ANIMATIONS_URL)]);
  const inst = c.instantiateModelsToScene((n) => n, false, { doNotInstantiate: true });
  const root = inst.rootNodes[0] as TransformNode;
  const body = new TransformNode('character', scene);
  root.parent = body;
  const nodes = new Map<string, TransformNode>();
  root.getDescendants(false).forEach((n: Node) => { if (n instanceof TransformNode && !nodes.has(n.name)) nodes.set(n.name, n); });
  const meshes: AbstractMesh[] = [];
  root.getChildMeshes(false).forEach((m: AbstractMesh) => {
    if (m.getTotalVertices() > 0) meshes.push(m);
    m.receiveShadows = true;
    m.alwaysSelectAsActiveMesh = true; // skinned meshes have stale bounds
    // Some models (James) export the skin as "blend": badly sorted, the face looked see-through
    // when turning. Draw it opaque; the holes of the texture (lashes, hair) are cut out.
    const mat = m.material as PBRMaterial | null;
    if (mat && (mat.transparencyMode === Material.MATERIAL_ALPHABLEND || mat.needAlphaBlending?.())) {
      mat.transparencyMode = mat.albedoTexture ? Material.MATERIAL_ALPHATEST : Material.MATERIAL_OPAQUE;
      mat.alphaCutOff = 0.5;
      mat.forceDepthWrite = true;
    }
    shadows?.addShadowCaster(m, false);
  });

  const restY = nodes.get('Hips')?.position.y ?? 1;
  const groups: Record<string, AnimationGroup> = {};
  for (const g of lib.animationGroups) {
    if (only && !only.includes(g.name)) continue; // footballers need only a few clips
    const ag = g.clone(g.name, (t: { name: string }) => nodes.get(t.name) ?? t, true, true);
    for (const ta of ag.targetedAnimations) {
      // the library stores the hips height normalized (1 = rest height)
      if (ta.target?.name === 'Hips' && ta.animation.targetProperty === 'position') {
        ta.animation.setKeys(ta.animation.getKeys().map((k) => ({ ...k, value: (k.value as Vector3).scale(restY) })));
      }
    }
    groups[g.name] = ag;
  }
  return { body, nodes, groups, meshes };
}

/** Clip length in seconds. */
export function clipLength(g: AnimationGroup): number {
  const fps = g.targetedAnimations[0]?.animation.framePerSecond || 60;
  return (g.to - g.from) / fps;
}

/** Cross-fades animation groups by weight. Loops by default. */
export class Animator {
  private weights = new Map<AnimationGroup, number>();
  current = '';
  constructor(public groups: Record<string, AnimationGroup>, public fade = 0.18) {}

  /** from: start this many seconds into the clip (a part of a long Mixamo clip). */
  play(name: string, speed = 1, loop = true, restart = false, from = 0): void {
    const g = this.groups[name];
    if (!g) return;
    g.speedRatio = speed;
    if (this.current === name && !restart) return;
    this.current = name;
    if (restart || !this.weights.has(g)) {
      g.stop();
      g.start(loop, speed, from ? g.from + ((g.to - g.from) * from) / clipLength(g) : undefined);
      if (!this.weights.has(g)) g.weight = 0;
      this.weights.set(g, g.weight);
    }
  }

  update(dt: number): void {
    const target = this.groups[this.current];
    const step = dt / this.fade;
    for (const [g, w] of this.weights) {
      const nw = g === target ? Math.min(1, w + step) : Math.max(0, w - step);
      if (nw <= 0 && g !== target) { g.stop(); this.weights.delete(g); continue; }
      g.weight = nw;
      this.weights.set(g, nw);
    }
  }
}

/** One-shot move: animation + optional hit moments (seconds). */
export interface Action {
  name: string;
  t: number;
  dur: number; // when the action ends (s)
  speed: number;
  hits?: number[];
  hitIndex?: number;
  damage?: number;
  lockMove?: boolean;
  hold?: boolean; // keep the last frame (death)
  low?: boolean; // kick: hits lower
  from?: number; // start this many seconds into the clip
}

export type HitKind = 'melee' | 'bullet' | 'car' | 'fall' | 'bleed';
export type HitZone = 'head' | 'heart' | 'lungs' | 'belly' | 'arm' | 'leg';

// Body parts for wounds: [bone, next bone, flesh radius (m)]
const WOUND_BONES: [string, string, number][] = [
  ['Head', 'HeadTop_End', 0.09], ['Neck', 'Head', 0.06],
  ['Spine2', 'Neck', 0.15], ['Spine1', 'Spine2', 0.14], ['Spine', 'Spine1', 0.14], ['Hips', 'Spine', 0.15],
  ['LeftArm', 'LeftForeArm', 0.06], ['LeftForeArm', 'LeftHand', 0.05],
  ['RightArm', 'RightForeArm', 0.06], ['RightForeArm', 'RightHand', 0.05],
  ['LeftUpLeg', 'LeftLeg', 0.085], ['LeftLeg', 'LeftFoot', 0.06],
  ['RightUpLeg', 'RightLeg', 0.085], ['RightLeg', 'RightFoot', 0.06],
];
/** Distance along a ray (o + d*t, t <= maxT) to a capsule (segment p0-p1, radius r); -1 if missed. */
export function raySegment(o: Vector3, d: Vector3, maxT: number, p0: Vector3, p1: Vector3, r: number): number {
  const u = d.scale(maxT), v = p1.subtract(p0), w = o.subtract(p0);
  const A = Vector3.Dot(u, u), B = Vector3.Dot(u, v), C = Math.max(1e-9, Vector3.Dot(v, v)), D = Vector3.Dot(u, w), E = Vector3.Dot(v, w);
  const den = A * C - B * B;
  let s = den > 1e-9 ? (B * E - C * D) / den : 0;
  s = Math.max(0, Math.min(1, s));
  let t = (B * s + E) / C;
  t = Math.max(0, Math.min(1, t));
  s = Math.max(0, Math.min(1, (B * t - D) / A));
  const dist = Vector3.Distance(o.add(u.scale(s)), p0.add(v.scale(t)));
  if (dist > r) return -1;
  return Math.max(0, s * maxT - Math.sqrt(r * r - dist * dist));
}

/** Finger bend axis (local) for Mixamo hands. */
export const CURL = { axis: [0, 0, 1], thumb: [0, 0, 1], sign: 1, palm: -1 };

let bloodTex: DynamicTexture | null = null;

/** Blood splatter drawn once: dark wet centre, irregular edge, droplets. */
function bloodTexture(scene: Scene): DynamicTexture {
  if (bloodTex) return bloodTex;
  const S = 256, t = new DynamicTexture('bloodSplat', { width: S, height: S }, scene, true);
  const g = t.getContext() as CanvasRenderingContext2D;
  g.clearRect(0, 0, S, S);
  const blob = (x: number, y: number, r: number, a: number) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(70, 0, 0, ${a})`);
    gr.addColorStop(0.55, `rgba(115, 4, 4, ${a * 0.9})`);
    gr.addColorStop(1, 'rgba(120, 6, 6, 0)');
    g.fillStyle = gr;
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  };
  blob(S / 2, S / 2, S * 0.28, 1);
  for (let i = 0; i < 9; i++) { // irregular edge
    const a = Math.random() * Math.PI * 2, d = S * (0.12 + Math.random() * 0.12);
    blob(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d, S * (0.07 + Math.random() * 0.08), 0.9);
  }
  for (let i = 0; i < 14; i++) { // droplets
    const a = Math.random() * Math.PI * 2, d = S * (0.25 + Math.random() * 0.2);
    blob(S / 2 + Math.cos(a) * d, S / 2 + Math.sin(a) * d, S * (0.012 + Math.random() * 0.025), 0.85);
  }
  g.fillStyle = 'rgba(25, 0, 0, 0.9)'; // the hole
  g.beginPath(); g.arc(S / 2, S / 2, S * 0.045, 0, Math.PI * 2); g.fill();
  t.hasAlpha = true;
  t.update();
  bloodTex = t;
  return t;
}

/** Anything with a capsule that moves with Havok's character controller. */
export class Actor {
  model: CharacterModel;
  cc: PhysicsCharacterController;
  anim: Animator;
  yaw = 0;
  airTime = 0;
  grounded = true;
  health: number;
  maxHealth: number;
  action: Action | null = null;
  hurtT = 0; // time since last damage
  swimming = false;
  /** Sprinting in the water: swims faster. */
  swimFast = false;
  jumpLock = 0; // after a jump, ignore the ground for a moment (else the take-off is cancelled)
  velocity = new Vector3();
  enabled = true; // false: not simulated (driving, dead and hidden...)
  radius = PLAYER.radius;
  height = PLAYER.height;
  private desired = new Vector3();
  wounds: { bone: TransformNode; local: Vector3 }[] = [];
  private dripT = 0;

  constructor(scene: Scene, model: CharacterModel, spawn: Vector3, maxHealth: number) {
    this.model = model;
    this.health = this.maxHealth = maxHealth;
    this.cc = new PhysicsCharacterController(spawn.add(new Vector3(0, PLAYER.height / 2, 0)),
      { capsuleHeight: PLAYER.height, capsuleRadius: PLAYER.radius }, scene);
    this.cc.maxStepHeight = PLAYER.maxStepHeight;
    this.cc.maxSlopeCosine = Math.cos((50 * Math.PI) / 180);
    this.cc.characterStrength = 400; // pushes light boxes, not cars
    // rays (bullets, camera, car wheels) ignore the capsules: hits are tested on the capsule math instead
    this.cc.shape.filterMembershipMask = CHAR_GROUP;
    this.anim = new Animator(model.groups);
    this.anim.play('Idle');
    this.syncBody();
  }

  get alive(): boolean { return this.health > 0; }
  get feet(): Vector3 { this.model.body.computeWorldMatrix(true); return this.model.body.getAbsolutePosition(); } // fresh after a teleport
  get forward(): Vector3 { return new Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }

  /** Damage of a bullet per body part, for a "normal" gun (x weapon power). NPCs: head and heart kill at once. */
  zoneDamage: Record<HitZone, number> = { head: 999, heart: 999, lungs: 34, belly: 30, arm: 12, leg: 10 };
  /** Bleeding (health per second), e.g. after a bullet in the lungs. */
  bleed = 0;

  /**
   * Where a ray (bullet) first touches the body itself: each bone is a capsule as thick as
   * that part of the body (head, neck, chest, arms, legs). -1: it goes past (between the
   * legs, beside the arm...). The big physics capsule is only used to know if it is worth testing.
   */
  rayBody(o: Vector3, d: Vector3, maxT: number): number {
    let best = -1;
    for (const [a, b, r] of WOUND_BONES) {
      if (!this.model.nodes.has(a) || !this.model.nodes.has(b)) continue;
      const pa = this.bonePos(a);
      let pb = this.bonePos(b);
      if (a === 'Spine2') pb = Vector3.Lerp(pa, pb, 0.5); // the top of the chest is rounded: the neck stays thin
      const t = raySegment(o, d, maxT, pa, pb, r * 1.15); // + clothes
      if (t >= 0 && (best < 0 || t < best)) best = t;
    }
    return best;
  }

  /** Which body part a bullet hit: head, heart, lungs, belly, arm or leg (dir: the bullet's path, for the heart). */
  hitZone(p: Vector3, dir?: Vector3): HitZone {
    let best = '', bd = Infinity;
    for (const [a, b, r] of WOUND_BONES) {
      const pa = this.bonePos(a), pb = this.bonePos(b), ab = pb.subtract(pa);
      const t = Math.max(0, Math.min(1, Vector3.Dot(p.subtract(pa), ab) / Math.max(1e-6, ab.lengthSquared())));
      const d = Vector3.Distance(p, pa.add(ab.scale(t))) / r; // relative to the thickness of the part
      if (d < bd) { bd = d; best = a; }
    }
    if (best === 'Head' || best === 'Neck') return 'head';
    if (/Arm/.test(best)) return 'arm';
    if (/Leg/.test(best)) return 'leg';
    if (best === 'Spine2' || best === 'Spine1') {
      // the heart: a little left of the breastbone, inside the chest. The bullet goes through
      // the body: it hits the heart if its path passes close to it (from the front or the back)
      const right = new Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
      const heart = Vector3.Lerp(this.bonePos('Spine1'), this.bonePos('Spine2'), 0.55).subtract(right.scale(0.04)).add(this.forward.scale(0.04));
      const toH = heart.subtract(p);
      const miss = dir ? toH.subtract(dir.scale(Vector3.Dot(toH, dir))).length() : toH.length() - 0.08;
      return miss < 0.065 ? 'heart' : 'lungs';
    }
    return 'belly';
  }

  /** A bullet: what it crosses inside the body (anatomy.ts) gives the damage, the bleeding, the broken bones. */
  bulletHit(p: Vector3, gunDamage: number, dir?: Vector3): number {
    this.lastZone = this.hitZone(p, dir);
    const power = Math.max(0.45, Math.min(2.2, gunDamage / 30)); // pistol ~1, sniper 2.2, a shotgun pellet ~0.5
    const w = woundFromHit(this, p, dir ?? this.forward.scale(-1), 'bullet', power);
    return this.applyWound(w, Math.min(1.6, 0.6 + power * 0.4));
  }

  /** A blow (sword, knife, bat) at this point of the body. */
  bladeHit(p: Vector3, dir: Vector3, kind: WoundKind, power: number, base: number): number {
    return this.applyWound(woundFromHit(this, p, dir, kind, power), 1) + base;
  }

  // ---- injuries (anatomy)
  /** Broken bones / paralysis: what no longer works. */
  broken = new Set<Limb>();
  /** Everything that was hit, most recent last (French, for the screen). */
  injuries: string[] = [];
  noBreath = false;
  lastWound: Wound | null = null;
  /** The player is tougher: nothing kills at once, bleeding is slower. */
  lethalDamage = 9999;
  bleedScale = 1;
  isPlayer = false;

  /** Takes a wound: bleeding, broken bones; returns the damage to apply now. */
  applyWound(w: Wound, scale: number): number {
    this.lastWound = w;
    this.bleed = Math.min(this.bleed + w.bleed * this.bleedScale, 40);
    for (const b of w.breaks) this.broken.add(b);
    if (w.noBreath) this.noBreath = true;
    for (const l of w.labels) { const i = this.injuries.indexOf(l); if (i >= 0) this.injuries.splice(i, 1); this.injuries.push(l); }
    if (this.injuries.length > 8) this.injuries.shift();
    if (w.breaks.length) this.fractureT = 0;
    return w.lethal ? this.lethalDamage : w.damage * scale;
  }
  fractureT = 0;

  clearInjuries(): void {
    this.broken.clear();
    this.injuries = [];
    this.noBreath = false;
    this.bleed = 0;
    this.lastWound = null;
  }

  /** Legs: 1 = fine, a broken leg = limping, both legs / pelvis / spine = cannot walk. */
  get moveFactor(): number {
    const b = this.broken;
    if (b.has('spine') || b.has('pelvis') || (b.has('legL') && b.has('legR'))) return 0;
    return b.has('legL') || b.has('legR') ? 0.4 : 1;
  }

  /**
   * Closes the fingers around a handle (after the animations): each finger joint turns
   * inward, the thumb less. Mixamo hands are open in most clips.
   */
  curlHand(side: 'Left' | 'Right', amount = 1): void {
    const s = 1; // same bend axis on both hands (Mixamo)
    void side;
    for (const fgr of ['Index', 'Middle', 'Ring', 'Pinky', 'Thumb']) {
      for (let j = 1; j <= 3; j++) {
        const n = this.model.nodes.get(`${side}Hand${fgr}${j}`);
        if (!n?.rotationQuaternion) continue;
        const a = (fgr === 'Thumb' ? 0.35 : j === 1 ? 1.25 : 1.0) * amount;
        const ax = fgr === 'Thumb' ? CURL.thumb : CURL.axis;
        n.rotationQuaternion.multiplyInPlace(Quaternion.RotationAxis(new Vector3(ax[0], ax[1], ax[2] * s), a * CURL.sign));
      }
    }
  }

  // ---- how the body falls and how a wounded body holds itself
  /** Direction of the last hit (the body falls away from it). */
  lastHitDir = new Vector3(0, 0, 1);

  /**
   * Picks the fall for this death: shot in the head / heart / spine = the body drops at once
   * (backward if hit from the front, forward from behind); bled out = on the knees first, then down;
   * a car = thrown; a blow = staggers back. Returns [first clip, then clip (or '')].
   */
  chooseDeath(kind: HitKind): [string, string, number] {
    const cause = this.lastWound?.cause ?? 'body';
    const fromBehind = Vector3.Dot(this.lastHitDir, this.forward) > 0.2;
    const r = Math.random;
    if (kind === 'bleed' || cause === 'bleed') return ['Defeat', 'Dying', 1]; // on the knees, then falls
    if (kind === 'car') return ['FallFlat', '', 1.3];
    if (cause === 'head' || cause === 'spine' || cause === 'heart') return [fromBehind ? 'FallFlat' : 'Dying', '', 1.35]; // drops at once
    if (kind === 'melee') return [r() < 0.5 ? 'Dying' : 'FallFlat', '', 1.1];
    return [fromBehind ? 'FallFlat' : r() < 0.7 ? 'Dying' : 'FallFlat', '', 0.9 + r() * 0.3];
  }

  /**
   * After the animations: a dead body gets its own bends (no two the same); a wounded one
   * keeps a hand pressed on its wound, and one lying on the ground moves a little.
   */
  postPose(_time: number): void {
    const a = this.action;
    // dead or lying on the ground: the animation stays as it is (it holds its last frame, so
    // anything added here would pile up every frame)
    if (!this.alive || a?.hold) return;
    // a hand pressed on the last wound of the trunk (the left one: the right may hold a gun)
    if (!this.holdsWound || a) return;
    const wd = [...this.wounds].reverse().find((x) => /Spine|Hips|Neck/.test(x.bone.name));
    if (!wd) return;
    const p = Vector3.TransformCoordinates(wd.local, wd.bone.computeWorldMatrix(true));
    const out = p.subtract(this.bonePos('Spine1')); out.y = 0;
    const target = p.add(out.normalize().scale(0.05));
    if (Vector3.Distance(target, this.bonePos('LeftArm')) < 0.62) this.ik2('LeftArm', 'LeftForeArm', 'LeftHand', target, new Vector3(0, -1, 0).subtract(this.forward.scale(0.3)), 0.9);
  }
  /** Set by the NPC / player: a free hand to press on the wound. */
  get holdsWound(): boolean { return this.alive && this.wounds.length > 0 && this.health < this.maxHealth * 0.85; }

  /** The bone (of the hit list) closest to a point, relative to its thickness. */
  closestBone(p: Vector3): string {
    let best = 'Spine1', bd = Infinity;
    for (const [a, b, r] of WOUND_BONES) {
      if (a === 'Head' && !this.model.nodes.has('HeadTop_End')) continue;
      const pa = this.bonePos(a), pb = this.bonePos(b), ab = pb.subtract(pa);
      const t = Math.max(0, Math.min(1, Vector3.Dot(p.subtract(pa), ab) / Math.max(1e-6, ab.lengthSquared())));
      const d = Vector3.Distance(p, pa.add(ab.scale(t))) / r;
      if (d < bd) { bd = d; best = a; }
    }
    return best;
  }

  lastZone: HitZone | null = null;

  /** Damage taken (overridden by the player and the NPCs). */
  hit(_damage: number, _dir: Vector3, _kind: HitKind, _from: Actor | null, _point?: Vector3): void {}

  /** Moves toward a horizontal velocity (wish = direction * speed). */
  move(dt: number, wish: Vector3, jumpSpeed = 0): void {
    const cc = this.cc;
    const mf = this.moveFactor; // broken leg: limping, cannot jump
    if (mf < 1) { wish = wish.scale(mf); jumpSpeed = 0; }
    const support = cc.checkSupport(dt, DOWN);
    this.jumpLock -= dt;
    if (this.bleed > 0 && this.alive) { // a wound that keeps bleeding
      this.health -= this.bleed * dt;
      if (this.health <= 0) { this.health = 0.01; this.hit(1, Vector3.Zero(), 'bleed', null); }
    }
    const wasAir = !this.grounded;
    this.grounded = support.supportedState === CharacterSupportedState.SUPPORTED && this.jumpLock <= 0;
    // landing: a hard impact hurts (a jump from a roof can kill)
    if (this.grounded && wasAir && this.alive) {
      const impact = -this.velocity.y - FALL.safeSpeed;
      if (impact > 0) this.hit(impact * FALL.damagePerMs, Vector3.Zero(), 'fall', null);
    }
    this.airTime = this.grounded ? 0 : this.airTime + dt;
    const current = cc.getVelocity();
    const forward = this.forward;
    let out: Vector3;
    // deep water: swim at the surface (head out), slowly
    const cp = cc.getPosition();
    const depth = waterLevelAt(cp.x, cp.z) - (cp.y - PLAYER.height / 2); // the sea or a pool
    this.swimming = depth > (this.swimming ? 0.8 : 0.95); // about chest deep: swim (a little hysteresis: no flicker)
    if (this.swimming) {
      this.grounded = false;
      this.airTime = 0;
      this.desired.copyFrom(wish);
      const swimMax = this.swimFast ? 3.4 : 1.8; // sprint: faster crawl
      if (this.desired.length() > swimMax) this.desired.normalize().scaleInPlace(swimMax);
      out = cc.calculateMovement(dt, forward, UP, current, Vector3.ZeroReadOnly, this.desired, UP);
      // the body floats: deep down it comes back up fast (about 5 m/s), at the surface it settles
      out.y = Math.max(-1.5, Math.min(depth > 3 ? 5 : 1.5, (depth - 1.2) * 3));
      cc.setVelocity(out);
      cc.integrate(dt, support, Vector3.ZeroReadOnly);
      this.velocity.copyFrom(out);
      this.syncBody();
      return;
    }
    if (this.grounded) {
      this.desired.copyFrom(wish);
      out = cc.calculateMovement(dt, forward, support.averageSurfaceNormal, current, support.averageSurfaceVelocity, this.desired, UP);
      // keep the speed horizontal on slopes and stairs (from Babylon's sample)
      out.subtractInPlace(support.averageSurfaceVelocity);
      if (out.dot(UP) > 1e-3) {
        const len = out.length();
        out.normalizeFromLength(len);
        const horiz = len / support.averageSurfaceNormal.dot(UP);
        out = support.averageSurfaceNormal.cross(out).cross(UP).scale(horiz);
      }
      out.addInPlace(support.averageSurfaceVelocity);
      if (jumpSpeed > 0) { out.y = jumpSpeed; this.airTime = 0.001; this.jumpLock = 0.25; }
    } else {
      this.desired.copyFrom(wish); // a little air control
      out = cc.calculateMovement(dt, forward, UP, current, Vector3.ZeroReadOnly, this.desired, UP);
      out.y = current.y + PHYSICS.gravity * dt;
    }
    cc.setVelocity(out);
    cc.integrate(dt, support, GRAVITY);
    this.velocity.copyFrom(out);
    this.syncBody();
  }

  /** Knock back (melee, car): the controller keeps sliding with this velocity. */
  push(v: Vector3): void {
    this.cc.setVelocity(this.cc.getVelocity().add(v));
  }

  turnToward(yaw: number, dt: number, speed = PLAYER.turnSpeed): void {
    let d = yaw - this.yaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    this.yaw += d * Math.min(1, dt * speed);
  }

  syncBody(): void {
    if (!this.enabled) return;
    this.model.body.position.copyFrom(this.cc.getPosition()).y -= PLAYER.height / 2 + 0.06; // controller keeps a small gap
    this.model.body.rotation.y = this.yaw;
  }

  startAction(name: string, o: Partial<Action> = {}): Action | null {
    const g = this.model.groups[name];
    if (!g) return null;
    const speed = o.speed ?? 1;
    const a: Action = { name, t: 0, dur: o.dur ?? (clipLength(g) - (o.from ?? 0)) / speed, speed, hitIndex: 0, ...o };
    this.action = a;
    this.anim.play(name, speed, false, true, o.from ?? 0);
    return a;
  }

  /** Advances the action; returns the damage of a hit moment reached this step, or 0. */
  tickAction(dt: number): number {
    const a = this.action;
    if (!a) return 0;
    a.t += dt;
    let dmg = 0;
    if (a.hits && a.hitIndex! < a.hits.length && a.t >= a.hits[a.hitIndex!]) { a.hitIndex!++; dmg = a.damage ?? 0; }
    if (a.t >= a.dur && !a.hold) this.action = null;
    return dmg;
  }

  /** World position of a bone (forces its matrices to be up to date). */
  bonePos(name: string): Vector3 {
    const n = this.model.nodes.get(name);
    if (!n) return this.feet.add(new Vector3(0, 1.4, 0));
    const chain: Node[] = [];
    for (let p: Node | null = n; p; p = p.parent) chain.unshift(p);
    for (const p of chain) (p as TransformNode).computeWorldMatrix(true);
    return n.getAbsolutePosition().clone();
  }

  /**
   * Where the gun goes: grip in the right palm. Aiming a two-handed gun, the barrel
   * goes through the left hand (like a real shooter); aiming a pistol, toward the
   * target; not aiming, pointed at the ground in front ("low ready").
   */
  gunPose(twoHands: boolean, aimAt: Vector3, aimW: number): { grip: Vector3; dir: Vector3 } {
    const grip = Vector3.Lerp(this.bonePos('RightHand'), this.bonePos('RightHandMiddle1'), 0.6);
    let dir: Vector3;
    if (aimW > 0.5) {
      dir = aimAt.subtract(grip).normalize();
      if (twoHands) {
        const left = Vector3.Lerp(this.bonePos('LeftHand'), this.bonePos('LeftHandMiddle1'), 0.6);
        const toLeft = left.subtract(grip);
        if (toLeft.length() > 0.15 && Vector3.Dot(toLeft.normalizeToNew(), dir) > 0.5) dir = toLeft.normalize();
      }
    } else {
      dir = this.forward.add(new Vector3(0, -1.4, 0)).normalize();
    }
    return { grip, dir };
  }

  /**
   * Bullet wound: a blood stain painted INTO the textures of the character
   * (clothes and skin) where the bullet hit (Babylon's MeshUVSpaceRenderer
   * projects a texture in the mesh UV space, skinning included). It is part of
   * the texture, so it follows every movement and stays on the dead body.
   */
  addWound(hit: Vector3): void {
    const scene = this.model.body.getScene();
    // closest body part: the stain is projected on the skin, not on the capsule
    let best: { bone: TransformNode; c: Vector3; r: number; d: number } | null = null;
    for (const [a, b, r] of WOUND_BONES) {
      const bone = this.model.nodes.get(a), next = this.model.nodes.get(b);
      if (!bone || !next) continue;
      const A = this.bonePos(a), B = this.bonePos(b);
      const ab = B.subtract(A), t = Math.max(0, Math.min(1, Vector3.Dot(hit.subtract(A), ab) / Math.max(1e-6, ab.lengthSquared())));
      const c = A.add(ab.scale(t));
      const d = Vector3.Distance(hit, c);
      if (!best || d < best.d) best = { bone, c, r, d };
    }
    if (!best) return;
    const n = hit.subtract(best.c);
    if (n.lengthSquared() < 1e-6) n.copyFrom(this.forward.scale(-1));
    n.normalize();
    const surface = best.c.add(n.scale(best.r));
    const tex = bloodTexture(scene);
    const size = 0.13 + Math.random() * 0.06;
    for (const m of this.model.meshes) {
      if (!m.decalMap) {
        m.decalMap = new MeshUVSpaceRenderer(m, scene, { width: 512, height: 512 });
        const mat = m.material as (PBRMaterial & { decalMap?: { isEnabled: boolean } }) | null;
        if (mat?.decalMap) mat.decalMap.isEnabled = true;
      }
      m.decalMap.renderTexture(tex, surface, n, new Vector3(size, size, best.r * 2.2), Math.random() * Math.PI * 2);
    }
    // remembered (bone space) for the blood drops
    const inv = best.bone.computeWorldMatrix(true).clone().invert();
    this.wounds.push({ bone: best.bone, local: Vector3.TransformCoordinates(surface, inv) });
    if (this.wounds.length > 12) this.wounds.shift();
  }

  clearWounds(): void {
    for (const m of this.model.meshes) m.decalMap?.clear();
    this.wounds = [];
  }

  /** The wounded bleed a little (drops falling from a wound). */
  updateWounds(dt: number): void {
    if (!this.wounds.length || !this.alive || this.health > this.maxHealth * 0.6) return;
    this.dripT -= dt;
    if (this.dripT > 0) return;
    this.dripT = 0.25 + Math.random() * 0.5;
    const w = this.wounds[Math.floor(Math.random() * this.wounds.length)];
    effects.burst(Vector3.TransformCoordinates(w.local, w.bone.getWorldMatrix()), 'drip');
  }

  /**
   * Swimming: the body lies on the water. The swim animation is horizontal, so the
   * model is moved to put the hips just under the surface (call after the animations).
   */
  floatOnWater(): void {
    if (!this.swimming || !this.enabled || this.action?.name === 'SwimmingToEdge') return; // climbing out: the clip lifts the body
    // the head out of the water: treading water (upright) or swimming (lying), chin at the surface
    const head = this.bonePos('Head').y;
    const treading = this.anim.current === 'TreadingWater' || this.anim.current === 'Floating';
    const lp = this.model.body.position;
    this.model.body.position.y += waterLevelAt(lp.x, lp.z) + (treading ? 0.1 : 0.06) - head;
  }

  /** Bends the upper body to aim up / down (call after the animations). */
  /**
   * Two-handed pistol stance (there is no pistol clip): after the animation, the
   * right arm is stretched toward the target and the left hand comes under the
   * right one. w: 0..1 blend with the animation.
   */
  pistolArms(target: Vector3, w: number): void {
    if (w < 0.02) return;
    const N = (n: string) => this.model.nodes.get(n) as TransformNode | undefined;
    const rA = N('RightArm'), rF = N('RightForeArm'), rH = N('RightHand');
    const lA = N('LeftArm'), lF = N('LeftForeArm'), lH = N('LeftHand');
    if (!rA || !rF || !rH || !lA || !lF || !lH) return;
    const straight = (a: TransformNode, f: TransformNode) => {
      const pa = this.bonePos(a.name), pf = this.bonePos(f.name);
      return pf.add(pf.subtract(pa).normalize().scale(0.3));
    };
    this.aimBone(rF, rH, straight(rA, rF), w * 0.9); // nearly straight elbow
    this.aimBone(rA, rH, target, w);
    const hand = this.bonePos('RightHand');
    const right = new Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this.aimBone(lF, lH, straight(lA, lF), w * 0.55); // left elbow a bit bent
    this.aimBone(lA, lH, hand.subtract(right.scale(0.05)).add(new Vector3(0, -0.04, 0)), w);
  }

  /**
   * Two-bone IK (arm or leg): bends `mid` and turns `upper` so that `end` reaches
   * `target`. The elbow / knee stays on the side it already points to, pushed
   * toward `hint` (a world direction) if given.
   */
  ik2(upper: string, mid: string, end: string, target: Vector3, hint?: Vector3, w = 1): void {
    const N = (n: string) => this.model.nodes.get(n) as TransformNode | undefined;
    const A = N(upper), B = N(mid), C = N(end);
    if (!A || !B || !C) return;
    const pa = this.bonePos(upper), pb = this.bonePos(mid), pc = this.bonePos(end);
    const l1 = Vector3.Distance(pa, pb), l2 = Vector3.Distance(pb, pc);
    const d = target.subtract(pa);
    const len = Math.max(Math.abs(l1 - l2) + 1e-3, Math.min(l1 + l2 - 1e-3, d.length()));
    const dir = d.normalize();
    let pole = pb.subtract(pa);
    if (hint) pole.addInPlace(hint.scale(l1));
    pole.subtractInPlace(dir.scale(Vector3.Dot(pole, dir)));
    if (pole.lengthSquared() < 1e-8) pole = Vector3.Cross(dir, Vector3.Right());
    pole.normalize();
    const x = (l1 * l1 - l2 * l2 + len * len) / (2 * len), h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
    this.aimBone(A, B, pa.add(dir.scale(x)).add(pole.scale(h)), w);
    this.aimBone(B, C, pa.add(dir.scale(len)), w);
  }

  /** Turns `bone` (in its parent's frame) so that `tip` moves toward `target`. */
  protected aimBone(bone: TransformNode, tip: TransformNode, target: Vector3, w: number): void {
    const parent = bone.parent as TransformNode | null;
    if (!parent || !bone.rotationQuaternion) return;
    const tipPos = this.bonePos(tip.name); // refreshes the whole chain
    const inv = parent.getWorldMatrix().clone().invert();
    const b = Vector3.TransformCoordinates(bone.getAbsolutePosition(), inv);
    const d1 = Vector3.TransformCoordinates(tipPos, inv).subtract(b).normalize();
    const d2 = Vector3.TransformCoordinates(target, inv).subtract(b).normalize();
    const q = new Quaternion();
    Quaternion.FromUnitVectorsToRef(d1, d2, q);
    const r = Quaternion.Slerp(Quaternion.Identity(), q, w);
    bone.rotationQuaternion = r.multiply(bone.rotationQuaternion); // after the animation's rotation
  }

  /**
   * Turns the wrist so a handle along `dir` lies across the palm (index side toward `dir`).
   * Returns the point in the palm where the handle goes.
   */
  gripHand(side: 'Left' | 'Right', dir: Vector3): Vector3 {
    const hand = this.model.nodes.get(side + 'Hand');
    const parent = hand?.parent as TransformNode | null;
    if (hand?.rotationQuaternion && parent && this.model.nodes.has(side + 'HandIndex1') && this.model.nodes.has(side + 'HandPinky1')) {
      const across = this.bonePos(side + 'HandIndex1').subtract(this.bonePos(side + 'HandPinky1'));
      const inv = parent.getWorldMatrix().clone().invert();
      const d1 = Vector3.TransformNormal(across, inv).normalize(), d2 = Vector3.TransformNormal(dir, inv).normalize();
      const q = new Quaternion();
      Quaternion.FromUnitVectorsToRef(d1, d2, q);
      hand.rotationQuaternion = q.multiply(hand.rotationQuaternion);
    }
    const h = this.bonePos(side + 'Hand'), m = this.bonePos(side + 'HandMiddle1');
    const across = this.bonePos(side + 'HandIndex1').subtract(this.bonePos(side + 'HandPinky1'));
    const normal = Vector3.Cross(m.subtract(h), across).normalize().scale(side === 'Right' ? CURL.palm : -CURL.palm);
    return Vector3.Lerp(h, m, 0.75).add(normal.scale(0.03));
  }

  /** Inside of a closed fist (after curlHand): where a handle passes. */
  fistCenter(side: 'Left' | 'Right'): Vector3 {
    const names = ['Index1', 'Pinky1', 'Middle2', 'Ring2'].map((n) => side + 'Hand' + n).filter((n) => this.model.nodes.has(n));
    if (!names.length) return this.bonePos(side + 'Hand');
    const c = Vector3.Zero();
    for (const n of names) c.addInPlace(this.bonePos(n));
    return c.scale(1 / names.length);
  }

  bendSpine(pitch: number, bones = ['Spine1', 'Spine2']): void {
    for (const name of bones) {
      const n = this.model.nodes.get(name);
      if (!n?.rotationQuaternion) continue;
      n.rotationQuaternion.multiplyInPlace(Quaternion.RotationAxis(Vector3.Right(), pitch / bones.length));
    }
  }
}
