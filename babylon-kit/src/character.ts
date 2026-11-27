// Shared by the player and the NPCs: loading a Mixamo character, retargeting
// the shared animation library, cross-fading, Havok character controller
// movement, health, one-shot actions (punches, hit reactions, death).
import {
  Scene, Vector3, Quaternion, TransformNode, AnimationGroup, AssetContainer, LoadAssetContainerAsync,
  ShadowGenerator, PhysicsCharacterController, CharacterSupportedState, AbstractMesh, Node,
  Mesh, MeshBuilder, PBRMaterial, Color3,
} from '@babylonjs/core';
import { effects } from './combat';
import { GLTFLoaderAnimationStartMode } from '@babylonjs/loaders/glTF';
import { ANIMATIONS_URL, PHYSICS, PLAYER, CHAR_GROUP, WATER } from './config';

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
}

/** Loads (or clones) a character and binds the animation library to its bones. */
export async function loadCharacter(scene: Scene, shadows: ShadowGenerator | null, url: string): Promise<CharacterModel> {
  const [c, lib] = await Promise.all([load(scene, url), load(scene, ANIMATIONS_URL)]);
  const inst = c.instantiateModelsToScene((n) => n, false, { doNotInstantiate: true });
  const root = inst.rootNodes[0] as TransformNode;
  const body = new TransformNode('character', scene);
  root.parent = body;
  const nodes = new Map<string, TransformNode>();
  root.getDescendants(false).forEach((n: Node) => { if (n instanceof TransformNode && !nodes.has(n.name)) nodes.set(n.name, n); });
  root.getChildMeshes(false).forEach((m: AbstractMesh) => {
    m.receiveShadows = true;
    m.alwaysSelectAsActiveMesh = true; // skinned meshes have stale bounds
    shadows?.addShadowCaster(m, false);
  });

  const restY = nodes.get('Hips')?.position.y ?? 1;
  const groups: Record<string, AnimationGroup> = {};
  for (const g of lib.animationGroups) {
    const ag = g.clone(g.name, (t: { name: string }) => nodes.get(t.name) ?? t, true, true);
    for (const ta of ag.targetedAnimations) {
      // the library stores the hips height normalized (1 = rest height)
      if (ta.target?.name === 'Hips' && ta.animation.targetProperty === 'position') {
        ta.animation.setKeys(ta.animation.getKeys().map((k) => ({ ...k, value: (k.value as Vector3).scale(restY) })));
      }
    }
    groups[g.name] = ag;
  }
  return { body, nodes, groups };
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

  play(name: string, speed = 1, loop = true, restart = false): void {
    const g = this.groups[name];
    if (!g) return;
    g.speedRatio = speed;
    if (this.current === name && !restart) return;
    this.current = name;
    if (restart || !this.weights.has(g)) {
      g.stop();
      g.start(loop, speed);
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
}

export type HitKind = 'melee' | 'bullet' | 'car';

// Body parts for wounds: [bone, next bone, flesh radius (m)]
const WOUND_BONES: [string, string, number][] = [
  ['Head', 'HeadTop_End', 0.09], ['Neck', 'Head', 0.06],
  ['Spine2', 'Neck', 0.15], ['Spine1', 'Spine2', 0.14], ['Spine', 'Spine1', 0.14], ['Hips', 'Spine', 0.15],
  ['LeftArm', 'LeftForeArm', 0.06], ['LeftForeArm', 'LeftHand', 0.05],
  ['RightArm', 'RightForeArm', 0.06], ['RightForeArm', 'RightHand', 0.05],
  ['LeftUpLeg', 'LeftLeg', 0.085], ['LeftLeg', 'LeftFoot', 0.06],
  ['RightUpLeg', 'RightLeg', 0.085], ['RightLeg', 'RightFoot', 0.06],
];
let woundMat: PBRMaterial | null = null;
let woundEdgeMat: PBRMaterial | null = null;
const MAX_WOUNDS = 14;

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
  jumpLock = 0; // after a jump, ignore the ground for a moment (else the take-off is cancelled)
  velocity = new Vector3();
  enabled = true; // false: not simulated (driving, dead and hidden...)
  radius = PLAYER.radius;
  height = PLAYER.height;
  private desired = new Vector3();
  wounds: Mesh[] = [];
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
  get feet(): Vector3 { return this.model.body.getAbsolutePosition(); }
  get forward(): Vector3 { return new Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }

  /** Moves toward a horizontal velocity (wish = direction * speed). */
  move(dt: number, wish: Vector3, jumpSpeed = 0): void {
    const cc = this.cc;
    const support = cc.checkSupport(dt, DOWN);
    this.jumpLock -= dt;
    this.grounded = support.supportedState === CharacterSupportedState.SUPPORTED && this.jumpLock <= 0;
    this.airTime = this.grounded ? 0 : this.airTime + dt;
    const current = cc.getVelocity();
    const forward = this.forward;
    let out: Vector3;
    // deep water: swim at the surface (head out), slowly
    const depth = WATER.level - (cc.getPosition().y - PLAYER.height / 2);
    this.swimming = depth > 1.3;
    if (this.swimming) {
      this.grounded = false;
      this.airTime = 0;
      this.desired.copyFrom(wish);
      if (this.desired.length() > 1.8) this.desired.normalize().scaleInPlace(1.8);
      out = cc.calculateMovement(dt, forward, UP, current, Vector3.ZeroReadOnly, this.desired, UP);
      out.y = Math.max(-1.5, Math.min(1.5, (depth - 1.4) * 3));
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
    const a: Action = { name, t: 0, dur: o.dur ?? clipLength(g) / speed, speed, hitIndex: 0, ...o };
    this.action = a;
    this.anim.play(name, speed, false, true);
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
   * Bullet wound at a world point: a dark wet spot glued to the closest bone,
   * so it follows the body when it moves (and stays on the dead body).
   */
  addWound(hit: Vector3): void {
    const scene = this.model.body.getScene();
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
    // on the skin: from the bone axis toward the impact, at the flesh radius
    const n = hit.subtract(best.c);
    if (n.lengthSquared() < 1e-6) n.copyFrom(this.forward.scale(-1));
    n.normalize();
    const world = best.c.add(n.scale(best.r * 0.92));
    if (!woundMat) {
      woundMat = new PBRMaterial('wound', scene);
      woundMat.albedoColor = new Color3(0.16, 0.005, 0.005);
      woundMat.roughness = 0.25; // wet
      woundMat.metallic = 0;
      woundEdgeMat = new PBRMaterial('woundEdge', scene);
      woundEdgeMat.albedoColor = new Color3(0.4, 0.02, 0.02);
      woundEdgeMat.roughness = 0.5;
      woundEdgeMat.metallic = 0;
    }
    // bone space (the bone is under the glTF mirror node: do the maths in its space)
    const inv = best.bone.computeWorldMatrix(true).clone().invert();
    const local = Vector3.TransformCoordinates(world, inv);
    const nLocal = Vector3.TransformNormal(n, inv).normalize();
    const holder = new Mesh('wound', scene);
    holder.parent = best.bone;
    holder.position.copyFrom(local);
    holder.rotationQuaternion = new Quaternion();
    Quaternion.FromUnitVectorsToRef(new Vector3(0, 0, 1), nLocal, holder.rotationQuaternion);
    const s = 1 / Math.max(1e-6, Vector3.TransformNormal(new Vector3(1, 0, 0), best.bone.getWorldMatrix()).length()); // undo bone scale
    // stain (flat, irregular) + darker hole in the middle
    const stain = MeshBuilder.CreateSphere('stain', { diameter: 0.15 + Math.random() * 0.07, segments: 6 }, scene);
    stain.parent = holder;
    stain.scaling.set(s * (0.8 + Math.random() * 0.4), s * (0.8 + Math.random() * 0.4), s * 0.12);
    stain.rotation.z = Math.random() * Math.PI;
    stain.material = woundEdgeMat;
    const hole = MeshBuilder.CreateSphere('hole', { diameter: 0.055, segments: 6 }, scene);
    hole.parent = holder;
    hole.scaling.set(s, s, s * 0.5);
    hole.position.z = 0.004 * s;
    hole.material = woundMat;
    for (const m of [stain, hole]) { m.isPickable = false; m.alwaysSelectAsActiveMesh = true; }
    this.wounds.push(holder);
    if (this.wounds.length > MAX_WOUNDS) this.wounds.shift()!.dispose();
  }

  clearWounds(): void {
    for (const w of this.wounds) w.dispose();
    this.wounds = [];
  }

  /** The wounded bleed a little (drops falling from a wound). */
  updateWounds(dt: number): void {
    if (!this.wounds.length || !this.alive || this.health > this.maxHealth * 0.6) return;
    this.dripT -= dt;
    if (this.dripT > 0) return;
    this.dripT = 0.25 + Math.random() * 0.5;
    const w = this.wounds[Math.floor(Math.random() * this.wounds.length)];
    effects.burst(w.getAbsolutePosition().clone(), 'drip');
  }

  /** Bends the upper body to aim up / down (call after the animations). */
  bendSpine(pitch: number): void {
    for (const name of ['Spine1', 'Spine2']) {
      const n = this.model.nodes.get(name);
      if (!n?.rotationQuaternion) continue;
      n.rotationQuaternion.multiplyInPlace(Quaternion.RotationAxis(Vector3.Right(), pitch / 2));
    }
  }
}
