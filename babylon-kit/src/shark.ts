// Sharks in the sea. They swim around far from the beach; when the player swims out
// there they notice him, come closer, circle, then charge and bite (a real wound that
// bleeds). Shot enough, a shark dies and floats belly up; another one comes later.
// Never in the swimming pools, never near the beach, never against someone in a boat.
import { Scene, Vector3, Quaternion, TransformNode, AnimationGroup, LoadAssetContainerAsync, AssetContainer, AbstractMesh } from '@babylonjs/core';
import { WATER } from './config';
import { seabedAt } from './world';
import { effects, shotTargets, sfx } from './combat';
import type { Player } from './player';
import type { Actor } from './character';

const LENGTH = 3.6; // m, a big shark
const DEEP = -2.6; // only where the sea floor is deeper than this

type State = 'patrol' | 'stalk' | 'charge' | 'retreat' | 'dead';

let container: Promise<AssetContainer> | null = null;

export class Shark {
  holder: TransformNode;
  anim: AnimationGroup | null;
  pos: Vector3;
  yaw = Math.random() * 6.28;
  pitch = 0;
  speed = 2.5;
  health = 160;
  state: State = 'patrol';
  stateT = 0;
  goal = new Vector3();
  private biteCd = 0;
  private roll = 0;
  /** The player swam out: how long he has been in the sharks' water. */
  private noticed = 0;
  onAttack: () => void = () => {};

  private constructor(holder: TransformNode, anim: AnimationGroup | null, private home: Vector3) {
    this.holder = holder;
    this.anim = anim;
    this.pos = home.clone();
    this.newGoal();
  }

  static async create(scene: Scene, x: number, z: number): Promise<Shark> {
    container ??= LoadAssetContainerAsync('models/animals/shark.glb', scene);
    const c = await container;
    const inst = c.instantiateModelsToScene((n) => n, false, { doNotInstantiate: true });
    const holder = new TransformNode('shark', scene);
    const pivot = new TransformNode('sharkPivot', scene), align = new TransformNode('sharkAlign', scene);
    pivot.parent = holder; align.parent = pivot;
    for (const r of inst.rootNodes) r.parent = align;
    // the skeleton decides where the shark really is: centre it between the tip of the head
    // and the end of the tail, head toward +Z, scaled to LENGTH
    const bone = (re: RegExp) => align.getChildTransformNodes(false).find((n) => re.test(n.name));
    const headN = bone(/^Head\.001/), tailN = bone(/Tail_End/);
    if (headN && tailN) {
      headN.computeWorldMatrix(true); tailN.computeWorldMatrix(true);
      const h = headN.getAbsolutePosition().clone(), t = tailN.getAbsolutePosition().clone();
      const dir = h.subtract(t), len = dir.length();
      align.position.copyFrom(Vector3.Lerp(h, t, 0.5).scale(-1));
      pivot.rotationQuaternion = new Quaternion();
      Quaternion.FromUnitVectorsToRef(dir.normalize(), new Vector3(0, 0, 1), pivot.rotationQuaternion);
      pivot.scaling.setAll(LENGTH / len);
    }
    pivot.getChildMeshes(false).forEach((m: AbstractMesh) => { m.isPickable = false; m.alwaysSelectAsActiveMesh = true; });
    const anim = inst.animationGroups[0] ?? null;
    anim?.start(true, 1);
    const s = new Shark(holder, anim, new Vector3(x, -4, z));
    s.place();
    shotTargets.push({ ray: (o, d, max) => s.ray(o, d, max), hit: (p, d, dmg, from) => s.shot(p, d, dmg, from) });
    return s;
  }

  get alive(): boolean { return this.state !== 'dead'; }
  get forward(): Vector3 { const c = Math.cos(this.pitch); return new Vector3(Math.sin(this.yaw) * c, Math.sin(this.pitch), Math.cos(this.yaw) * c); }
  /** The mouth. */
  get head(): Vector3 { return this.pos.add(this.forward.scale(LENGTH * 0.45)); }

  private newGoal(): void {
    for (let k = 0; k < 20; k++) {
      const x = this.home.x + (Math.random() - 0.5) * 120, z = this.home.z + (Math.random() - 0.5) * 120;
      if (seabedAt(x) < DEEP - 1.5) { this.goal.set(x, Math.max(seabedAt(x) + 1.5, WATER.level - 2 - Math.random() * 4), z); return; }
    }
    this.goal.copyFrom(this.home);
  }

  /** Where the swimmer is, if he is in the sharks' water. */
  private prey(player: Player): Vector3 | null {
    if (!player.alive || !player.swimming || player.driving) return null;
    const p = player.feet;
    if (p.x < WATER.coastX + 8 || seabedAt(p.x) > DEEP) return null; // near the beach, or in a pool: safe
    if (Math.abs(p.y - (WATER.level - 1)) > 6) return null;
    return p.add(new Vector3(0, 0.7, 0)); // the body, just under the surface
  }

  step(dt: number, player: Player): void {
    this.stateT += dt;
    this.biteCd -= dt;
    if (this.state === 'dead') return this.stepDead(dt);
    const prey = this.prey(player);
    const dist = prey ? Vector3.Distance(prey, this.pos) : Infinity;
    this.noticed = prey && dist < 55 ? this.noticed + dt : Math.max(0, this.noticed - dt * 2);

    let target = this.goal, speed = 2.5, turn = 0.8;
    if (this.state === 'patrol') {
      if (Vector3.Distance(this.pos, this.goal) < 6 || this.stateT > 40) { this.newGoal(); this.stateT = 0; }
      if (this.noticed > 3) { this.state = 'stalk'; this.stateT = 0; this.onAttack(); }
    } else if (this.state === 'stalk') {
      // circles around the swimmer, closer and closer, then charges
      if (!prey) { this.state = 'patrol'; this.stateT = 0; } else {
        const r = Math.max(5, 14 - this.stateT * 1.2), a = this.stateT * 0.45 + this.yaw * 0;
        target = prey.add(new Vector3(Math.sin(a) * r, -1.5, Math.cos(a) * r));
        speed = 3.8; turn = 1.4;
        if (this.stateT > 6 + Math.random() * 2) { this.state = 'charge'; this.stateT = 0; }
      }
    } else if (this.state === 'charge') {
      if (!prey) { this.state = 'patrol'; this.stateT = 0; } else {
        target = prey; speed = 7.5; turn = 2.6;
        if (Vector3.Distance(this.head, prey) < 1.5 && this.biteCd <= 0) this.bite(player, prey);
        if (this.stateT > 6) { this.state = 'retreat'; this.stateT = 0; }
      }
    } else if (this.state === 'retreat') {
      // swims away after a bite, then comes back
      target = this.pos.add(this.forward.scale(10)).add(new Vector3(0, -1, 0));
      speed = 4.5; turn = 0.6;
      if (this.stateT > 3) { this.state = prey ? 'stalk' : 'patrol'; this.stateT = 0; }
    }
    this.steer(target, speed, turn, dt);
  }

  private bite(player: Player, at: Vector3): void {
    this.biteCd = 2.5;
    const dir = at.subtract(this.pos).normalize();
    // a swimmer's legs and arms hang in the water: that is what gets bitten
    const limbs: [string, string][] = [['LeftLeg', 'LeftFoot'], ['RightLeg', 'RightFoot'], ['LeftUpLeg', 'LeftLeg'], ['RightUpLeg', 'RightLeg'], ['LeftForeArm', 'LeftHand'], ['RightForeArm', 'RightHand']];
    const [a, b] = limbs[Math.floor(Math.random() * limbs.length)];
    const p = Vector3.Lerp(player.bonePos(a), player.bonePos(b), 0.4);
    player.addWound(p);
    const dmg = Math.min(35, player.bladeHit(p, dir, 'blade', 1.3, 10)); // torn flesh: deep cuts and bleeding, but one bite is rarely the end
    player.hit(dmg, dir, 'melee', null, p);
    effects.burst(p, 'blood'); effects.burst(p, 'blood');
    sfx.punch(true);
    this.state = 'retreat'; this.stateT = 0;
  }

  private steer(target: Vector3, speed: number, turn: number, dt: number): void {
    const to = target.subtract(this.pos);
    const wantYaw = Math.atan2(to.x, to.z), wantPitch = Math.max(-0.5, Math.min(0.5, Math.atan2(to.y, Math.hypot(to.x, to.z))));
    let dy = wantYaw - this.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    const step = Math.max(-turn * dt, Math.min(turn * dt, dy));
    this.yaw += step;
    this.roll += (-step / Math.max(dt, 1e-3) * 0.25 - this.roll) * Math.min(1, dt * 3); // leans into the turns
    this.pitch += (wantPitch - this.pitch) * Math.min(1, dt * 1.5);
    this.speed += (speed - this.speed) * Math.min(1, dt * 1.5);
    this.pos.addInPlace(this.forward.scale(this.speed * dt));
    // stays in deep water, under the surface, above the sea floor
    if (seabedAt(this.pos.x) > DEEP) { this.pos.x += 3 * dt; this.yaw += (Math.atan2(1, 0) - this.yaw) * Math.min(1, dt); }
    this.pos.y = Math.min(WATER.level - 0.45, Math.max(seabedAt(this.pos.x) + 0.8, this.pos.y));
    if (this.anim) this.anim.speedRatio = 0.6 + this.speed / 4;
    this.place();
  }

  private place(): void {
    this.holder.position.copyFrom(this.pos);
    this.holder.rotation.set(-this.pitch, this.yaw, this.state === 'dead' ? Math.PI * Math.min(1, this.stateT / 3) : Math.max(-0.5, Math.min(0.5, this.roll)));
  }

  // ---- bullets
  private ray(o: Vector3, d: Vector3, max: number): number {
    if (!this.alive && this.stateT > 20) return -1;
    // a capsule from the tail to the head
    const a = this.pos.subtract(this.forward.scale(LENGTH * 0.4)), b = this.head, r = 0.42;
    const ab = b.subtract(a), w0 = o.subtract(a);
    const B = Vector3.Dot(d, ab), C = Vector3.Dot(ab, ab), D = Vector3.Dot(d, w0), E = Vector3.Dot(ab, w0);
    const den = C - B * B; // d is a unit vector
    let t = den > 1e-6 ? (B * E - C * D) / den : -D;
    t = Math.max(0, Math.min(max, t));
    const p = o.add(d.scale(t));
    const s = Math.max(0, Math.min(1, Vector3.Dot(p.subtract(a), ab) / C));
    const dist = Vector3.Distance(p, a.add(ab.scale(s)));
    return dist < r ? Math.max(0, t - Math.sqrt(r * r - dist * dist)) : -1;
  }

  private shot(_p: Vector3, _d: Vector3, damage: number, _from: Actor | null): void {
    if (!this.alive) return;
    this.health -= damage;
    if (this.health <= 0) { this.state = 'dead'; this.stateT = 0; this.anim?.stop(); return; }
    // hurt: it flees for a while
    this.state = 'retreat'; this.stateT = -2;
    this.noticed = 0;
  }

  private stepDead(dt: number): void {
    // belly up, slowly rising to the surface; another shark comes much later
    this.pos.y = Math.min(WATER.level - 0.25, this.pos.y + dt * 0.6);
    if (Math.random() < dt * 2 && this.stateT < 15) effects.burst(this.pos.add(new Vector3(0, 0.3, 0)), 'drip');
    this.place();
    if (this.stateT > 60) {
      this.health = 160; this.state = 'patrol'; this.stateT = 0;
      this.pos.copyFrom(this.home); this.pos.y = -6;
      this.anim?.start(true, 1);
      this.newGoal();
    }
  }
}
