// The player: a Mixamo character (shared animation library) moved by Havok's
// character controller (slides along walls, climbs stairs, never shakes).
import {
  Scene, Vector3, TransformNode, AnimationGroup, LoadAssetContainerAsync, ShadowGenerator,
  PhysicsCharacterController, CharacterSupportedState, AbstractMesh,
} from '@babylonjs/core';
import { GLTFLoaderAnimationStartMode } from '@babylonjs/loaders/glTF';
import { PLAYER, ANIMATIONS_URL, PHYSICS } from './config';
import { moveAxes, sprint, wasPressed } from './input';

const UP = new Vector3(0, 1, 0);
const DOWN = new Vector3(0, -1, 0);
const GRAVITY = new Vector3(0, PHYSICS.gravity, 0);
const NO_AUTOPLAY = { pluginOptions: { gltf: { animationStartMode: GLTFLoaderAnimationStartMode.NONE } } };

/** Cross-fades looping animation groups by weight. */
class Animator {
  private weights = new Map<AnimationGroup, number>();
  current = '';
  constructor(public groups: Record<string, AnimationGroup>, public fade = 0.2) {}

  play(name: string, speed = 1): void {
    const g = this.groups[name];
    if (!g) return;
    g.speedRatio = speed;
    if (this.current === name) return;
    this.current = name;
    if (!this.weights.has(g)) {
      g.start(true, speed);
      g.weight = 0;
      this.weights.set(g, 0);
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

export class Player {
  body: TransformNode; // feet position, facing
  cc: PhysicsCharacterController;
  anim: Animator;
  yaw = 0;
  airTime = 0;
  driving = false;
  private wish = new Vector3();
  private desired = new Vector3();

  private constructor(body: TransformNode, cc: PhysicsCharacterController, anim: Animator) {
    this.body = body;
    this.cc = cc;
    this.anim = anim;
  }

  static async create(scene: Scene, shadows: ShadowGenerator | null, spawn: Vector3, onProgress: (t: string) => void): Promise<Player> {
    onProgress('Chargement du personnage…');
    const c = await LoadAssetContainerAsync(PLAYER.model, scene, NO_AUTOPLAY);
    c.addAllToScene();
    const body = new TransformNode('player', scene);
    c.meshes[0].parent = body; // glTF __root__
    c.meshes.forEach((m: AbstractMesh) => {
      m.receiveShadows = true;
      m.alwaysSelectAsActiveMesh = true; // animated skinned meshes have stale bounds
      shadows?.addShadowCaster(m, false);
    });
    const nodes = new Map(c.transformNodes.map((t) => [t.name, t]));

    onProgress('Chargement des animations…');
    const lib = await LoadAssetContainerAsync(ANIMATIONS_URL, scene, NO_AUTOPLAY);
    const restY = nodes.get('Hips')?.position.y ?? 1;
    const groups: Record<string, AnimationGroup> = {};
    for (const g of lib.animationGroups) {
      // Retarget the library clip on this character's bones (same bone names)
      const ag = g.clone(g.name, (t: { name: string }) => nodes.get(t.name) ?? t, true, true);
      for (const ta of ag.targetedAnimations) {
        // The library stores the hips height normalized (1 = rest height)
        if (ta.target?.name === 'Hips' && ta.animation.targetProperty === 'position') {
          ta.animation.setKeys(ta.animation.getKeys().map((k) => ({ ...k, value: (k.value as Vector3).scale(restY) })));
        }
      }
      groups[g.name] = ag;
    }

    const cc = new PhysicsCharacterController(spawn.add(new Vector3(0, PLAYER.height / 2, 0)),
      { capsuleHeight: PLAYER.height, capsuleRadius: PLAYER.radius }, scene);
    cc.maxStepHeight = PLAYER.maxStepHeight;
    cc.maxSlopeCosine = Math.cos((50 * Math.PI) / 180);
    cc.characterStrength = 400; // can push light boxes, not cars
    const anim = new Animator(groups);
    anim.play('Idle');
    const p = new Player(body, cc, anim);
    p.syncBody();
    return p;
  }

  get position(): Vector3 {
    return this.body.getAbsolutePosition();
  }

  /** Movement relative to the camera yaw, called every physics step. */
  step(dt: number, camYaw: number): void {
    if (this.driving) return;
    const cc = this.cc;
    const support = cc.checkSupport(dt, DOWN);
    const grounded = support.supportedState === CharacterSupportedState.SUPPORTED;
    this.airTime = grounded ? 0 : this.airTime + dt;

    const { x, y } = moveAxes();
    const fx = Math.sin(camYaw), fz = Math.cos(camYaw);
    this.wish.set(fx * y + fz * x, 0, fz * y - fx * x);
    const amount = Math.min(1, this.wish.length());
    const speed = amount < 0.05 ? 0 : sprint() ? PLAYER.sprintSpeed : amount < 0.5 ? PLAYER.walkSpeed : PLAYER.runSpeed;
    if (amount > 0.05) {
      this.wish.normalize();
      const target = Math.atan2(this.wish.x, this.wish.z);
      let d = target - this.yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.yaw += d * Math.min(1, dt * PLAYER.turnSpeed);
    }
    const forward = new Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const current = cc.getVelocity();
    let out: Vector3;

    if (grounded) {
      this.desired.copyFrom(this.wish).scaleInPlace(speed);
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
      if (wasPressed('Space')) out.y = Math.sqrt(2 * -PHYSICS.gravity * PLAYER.jumpHeight);
    } else {
      this.desired.copyFrom(this.wish).scaleInPlace(Math.max(speed, PLAYER.airControl));
      out = cc.calculateMovement(dt, forward, UP, current, Vector3.ZeroReadOnly, this.desired, UP);
      out.y = current.y + PHYSICS.gravity * dt;
      wasPressed('Space');
    }
    cc.setVelocity(out);
    cc.integrate(dt, support, GRAVITY);
    this.syncBody();

    // animation from the real speed (so it matches walls, slopes, pushes)
    const hs = Math.hypot(out.x, out.z);
    if (this.airTime > 0.25) this.anim.play('Falling');
    else if (hs < 0.4) this.anim.play('Idle');
    else if (hs < 2.6) this.anim.play('Walk', clamp(hs / 1.5, 0.6, 1.5));
    else if (hs < 6) this.anim.play('Running', clamp(hs / 4.6, 0.7, 1.3));
    else this.anim.play('Sprint', clamp(hs / 7, 0.8, 1.3));
  }

  syncBody(): void {
    if (this.driving) return;
    this.body.position.copyFrom(this.cc.getPosition()).y -= PLAYER.height / 2 + 0.06; // controller keeps a small gap
    this.body.rotation.y = this.yaw;
  }

  enterCar(seatParent: TransformNode, seat: Vector3): void {
    this.driving = true;
    this.body.parent = seatParent;
    this.body.position.copyFrom(seat);
    this.body.rotation.set(0, 0, 0);
    this.anim.play('SeatedIdle');
  }

  exitCar(at: Vector3, yaw: number): void {
    this.driving = false;
    this.body.parent = null;
    this.cc.setPosition(at.add(new Vector3(0, PLAYER.height / 2 + 0.05, 0)));
    this.cc.setVelocity(Vector3.Zero());
    this.yaw = yaw;
    this.syncBody();
    this.anim.play('Idle');
  }
}

function clamp(v: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, v));
}
