// NPCs: they walk around; when attacked, fighters punch back, the shooter
// keeps its distance and shoots, civilians run away. Gunshots scare them.
// The people of the city get a character at random (again each time they come back):
// most run away, some fight back with their fists, a few pull out a hidden pistol and shoot.
import { Scene, Vector3, ShadowGenerator } from '@babylonjs/core';
import { NPC, WEAPONS, PLAYER } from './config';
import { Actor, HitKind, loadCharacter } from './character';
import { meleeHit, fireBullet, castShot, sfx, effects, onNoise } from './combat';
import { Gun, makeGun, placeGun, muzzleWorld } from './weapons';
import type { Player } from './player';

type Role = 'fighter' | 'shooter' | 'civilian' | 'cop';
type State = 'wander' | 'flee' | 'fight' | 'dead' | 'arrest' | 'off' | 'cower';

/** Shared with the police (police.ts): the wanted level, what happens on an arrest, who attacked whom. */
export const npcPolice = {
  wanted: 0,
  onArrest: null as (() => void) | null,
  onAttacked: null as ((victim: Npc, from: Actor | null, killed: boolean) => void) | null,
};

export class Npc extends Actor {
  role: Role = 'civilian';
  state: State = 'wander';
  home = new Vector3();
  goal: Vector3 | null = null;
  waitT = Math.random() * 3;
  stateT = 0;
  threat = new Vector3();
  attackCd = 1;
  gun: Gun | null = null;
  aimAt = new Vector3();
  aimW = 0;
  deadT = 0;
  enemy: Actor | null = null;
  /** A person of the city (random character), not a cop nor the boxer. */
  citizen = false;
  /** Carries the gun in sight (soldier, police); the others hide it until they need it. */
  openCarry = false;
  /** 0..1: a brave fighter does not run away from a gun. */
  brave = Math.random();

  /** Makes it a person of the city: a hidden pistol, a character drawn at random. */
  async makeCitizen(scene: Scene, shadows: ShadowGenerator | null): Promise<void> {
    this.citizen = true;
    this.openCarry = this.role === 'shooter'; // the soldier keeps his rifle-like pistol in hand
    if (!this.gun) this.gun = await makeGun(scene, shadows, WEAPONS.find((w) => w.id === 'pistol')!);
    this.rollTemper();
  }

  /** Who is this person? Most run away, some punch back, a few shoot. */
  private rollTemper(): void {
    if (!this.citizen || this.openCarry) return;
    const r = Math.random();
    this.role = r < 0.45 ? 'civilian' : r < 0.78 ? 'fighter' : 'shooter';
    this.brave = Math.random();
  }

  static async create(scene: Scene, shadows: ShadowGenerator | null, url: string, role: Role, x: number, z: number): Promise<Npc> {
    const model = await loadCharacter(scene, shadows, url);
    const n = new Npc(scene, model, new Vector3(x, 0.2, z), NPC.maxHealth);
    n.role = role;
    n.home = new Vector3(x, 0, z);
    n.yaw = Math.random() * 6.28;
    if (role === 'shooter' || role === 'cop') n.gun = await makeGun(scene, shadows, WEAPONS.find((w) => w.id === 'pistol')!);
    return n;
  }

  /** Called once all NPCs exist: they hear gunshots. */
  static listen(npcs: Npc[]): void {
    onNoise((pos, from, radius) => {
      for (const n of npcs) {
        if (!n.alive || n === from || Vector3.Distance(n.feet, pos) > (radius ?? NPC.alertRadius)) continue;
        // a gunshot: people run away. Only the one who is attacked (and is a tough guy) fights back
        // some freeze first (crouched, hands over the head or the ears), then run away
        if (n.role !== 'cop' && n.state !== 'fight') {
          if (n.role === 'civilian' && n.state === 'wander' && !n.downed && Vector3.Distance(n.feet, pos) < 18 && Math.random() < 0.45) n.cower(pos);
          else if (n.state !== 'cower') n.flee(pos);
        }
      }
    });
  }

  flee(from: Vector3): void {
    this.state = 'flee';
    this.stateT = 0;
    this.threat.copyFrom(from);
  }

  private cowerClip = 'Cower';
  private cowerT = 4;
  /** Scared stiff by a gunshot: crouches and protects the head, then runs away. */
  cower(from: Vector3): void {
    this.state = 'cower';
    this.stateT = 0;
    this.threat.copyFrom(from);
    this.cowerClip = Math.random() < 0.5 ? 'Cower' : 'CoverEars';
    this.cowerT = 3 + Math.random() * 4;
  }

  fight(enemy: Actor): void {
    if (this.role === 'civilian') return this.flee(enemy.feet);
    this.state = 'fight';
    this.stateT = 0;
    this.enemy = enemy;
  }

  step(dt: number, player: Player): void {
    if (this.state === 'off') return; // a police officer not on duty
    this.hurtT += dt;
    this.stateT += dt;
    if (this.state === 'dead') {
      this.deadT += dt;
      this.tickAction(dt);
      if (!this.action && this.thenClip) { this.startAction(this.thenClip, { hold: true, lockMove: true }); this.thenClip = ''; }
      if (this.deadT > (this.role === 'cop' ? 15 : NPC.respawnTime)) { if (this.role === 'cop' || this.sport) this.offDuty(); else this.respawn(); }
      return;
    }
    let wish = Vector3.Zero();
    const p = this.feet;
    // badly hurt: a broken arm drops the gun, no legs = on the ground
    if (this.gun && this.broken.has('armR')) { this.gun.holder.setEnabled(false); this.savedGun = this.gun; this.gun = null; this.flee(this.feet); }
    if (this.moveFactor === 0) {
      if (!this.downed) { this.downed = true; this.startAction('FallFlat', { hold: true, lockMove: true }); }
      this.tickAction(dt);
      this.move(dt, Vector3.Zero());
      this.downT += dt;
      if (this.downT > 45) { if (this.role === 'cop') this.offDuty(); else this.respawn(); } // taken away by the ambulance
      return;
    }
    this.downT = 0;

    if (this.state === 'wander') {
      if (!this.goal) {
        this.waitT -= dt;
        if (this.waitT <= 0) {
          const a = Math.random() * Math.PI * 2, r = Math.random() * NPC.wanderRadius;
          this.goal = this.home.add(new Vector3(Math.cos(a) * r, 0, Math.sin(a) * r));
        }
      } else {
        const d = this.goal.subtract(p); d.y = 0;
        if (d.length() < 0.6 || this.stateT > 20) { this.goal = null; this.waitT = 2 + Math.random() * 4; this.stateT = 0; }
        else wish = d.normalize().scale(NPC.walkSpeed);
      }
    } else if (this.state === 'cower') {
      wish = Vector3.Zero();
      if (this.stateT > this.cowerT) this.flee(this.threat);
    } else if (this.state === 'flee') {
      const d = p.subtract(this.threat); d.y = 0;
      wish = d.normalize().scale(NPC.runSpeed);
      if (this.stateT > 7) { this.state = 'wander'; this.stateT = 0; this.home.copyFrom(p); }
    } else if (this.state === 'arrest') {
      wish = this.arrest(dt, player);
    } else if (this.state === 'fight') {
      const e = this.enemy;
      const cop = this.role === 'cop';
      const gone = !e || !e.alive || (!e.enabled && !cop) || Vector3.Distance(e.feet, p) > (cop ? 90 : 35);
      if (gone) { if (this.stateT > 3) { this.state = 'wander'; this.stateT = 0; } }
      else if (this.role === 'fighter') wish = this.fightMelee(dt, e!);
      else if (this.role === 'cop' && (e as Player).driving) { const d = e!.feet.subtract(p); d.y = 0; wish = d.length() > 8 ? d.normalize().scale(NPC.runSpeed) : Vector3.Zero(); this.fightGun(dt, e!, player); }
      else wish = this.fightGun(dt, e!, player);
    }

    if (this.action?.lockMove) wish = Vector3.Zero();
    if (wish.lengthSquared() > 0.01 && !(this.state === 'fight' && (this.role === 'shooter' || this.role === 'cop'))) this.turnToward(Math.atan2(wish.x, wish.z), dt, 8);
    const dmg = this.tickAction(dt);
    if (dmg) meleeHit(this, dmg, !!this.action?.low, this.enemy);
    this.move(dt, wish);
    this.chooseAnimation();
  }

  // ---------------------------------------------------------------- police
  private arrestT = 0;
  /** One star: runs to the player, gun out, and arrests him when close (no shooting). */
  private arrest(dt: number, player: Player): Vector3 {
    const target = player.feet;
    const d = target.subtract(this.feet); d.y = 0;
    const dist = d.length();
    this.aimAt.copyFrom(target.add(new Vector3(0, 1.3, 0)));
    if (dist > 1.6 || player.driving) { this.arrestT = 0; return d.normalize().scale(dist > 5 ? NPC.runSpeed : 2); }
    this.turnToward(Math.atan2(d.x, d.z), dt, 10);
    this.arrestT += dt;
    if (this.arrestT > 1.2 && player.alive) { this.arrestT = 0; npcPolice.onArrest?.(); }
    return Vector3.Zero();
  }

  /** On duty: appears at `at` (next to its car), goes after the player. */
  onDuty(at: Vector3, player: Player): void {
    this.health = this.maxHealth;
    this.clearWounds(); this.clearInjuries(); this.downed = false; this.action = null;
    if (this.savedGun) { this.gun = this.savedGun; this.savedGun = null; }
    this.model.body.setEnabled(true);
    this.enabled = true;
    this.cc.setPosition(at.add(new Vector3(0, PLAYER.height / 2 + 0.3, 0)));
    this.cc.setVelocity(Vector3.Zero());
    this.home.copyFrom(at);
    this.enemy = player;
    this.state = this.sport ? 'fight' : npcPolice.wanted >= 2 ? 'fight' : 'arrest';
    this.stateT = 0;
    this.syncBody();
  }

  /** Back to the station: hidden, not simulated. */
  offDuty(): void {
    this.state = 'off';
    this.enabled = false;
    this.cc.setPosition(new Vector3(this.home.x, -300, this.home.z));
    this.model.body.setEnabled(false);
    this.gun?.holder.setEnabled(false);
    this.action = null;
  }

  private fightMelee(dt: number, e: Actor): Vector3 {
    const d = e.feet.subtract(this.feet); d.y = 0;
    const dist = d.length();
    this.attackCd -= dt;
    if (dist > 1.25) {
      return d.normalize().scale(dist > 3 ? NPC.runSpeed : 1.8);
    }
    this.turnToward(Math.atan2(d.x, d.z), dt, 10);
    if (this.attackCd <= 0 && !this.action) {
      const cross = Math.random() < 0.5;
      this.startAction(cross ? 'JabCross' : 'LeadJab', { speed: 1.4, hits: [cross ? 0.5 : 0.32], damage: NPC.punchDamage, dur: cross ? 0.85 : 0.65 });
      this.attackCd = 1.1 + Math.random() * 0.9;
    }
    return Vector3.Zero();
  }

  private fightGun(dt: number, e: Actor, _player: Player): Vector3 {
    const d = e.feet.subtract(this.feet); d.y = 0;
    const dist = d.length();
    const dir = d.normalize();
    this.turnToward(Math.atan2(dir.x, dir.z), dt, 8);
    this.attackCd -= dt;
    const chest = e.feet.add(new Vector3(0, 1.3, 0));
    this.aimAt.copyFrom(chest);
    if (this.gun && this.attackCd <= 0 && !this.action && this.aimW > 0.8) {
      this.attackCd = 0.6 + Math.random() * 0.5;
      const muzzle = muzzleWorld(this.gun);
      const see = castShot(muzzle, chest.subtract(muzzle).normalize(), dist + 2, this);
      if (see.actor === e) {
        // most shots miss on purpose: aim around the target
        const miss = Math.random() > (this.role === 'cop' ? 0.15 + 0.1 * npcPolice.wanted : NPC.shotHitChance); // more stars: better shots
        const target = miss ? chest.add(new Vector3((Math.random() - 0.5) * 2.5, (Math.random() - 0.3) * 1.5, (Math.random() - 0.5) * 2.5)) : chest;
        fireBullet(muzzle, target, 0.004, 120, NPC.shotDamage, this, false);
      }
    }
    if (dist > 14) return dir.scale(NPC.runSpeed);
    if (dist < 5) return dir.scale(-1.6);
    return Vector3.Zero();
  }

  private chooseAnimation(): void {
    if (this.action) return;
    const v = this.velocity, hs = Math.hypot(v.x, v.z);
    if (this.airTime > 0.25) return this.anim.play('Falling');
    if ((this.state === 'fight' && (this.role === 'shooter' || this.role === 'cop')) || (this.state === 'arrest' && this.velocity.length() < 0.5)) {
      if (hs < 0.4) return this.anim.play('Idle'); // arms raised in code (pistolArms)
      const f = this.forward, ahead = v.x * f.x + v.z * f.z;
      return this.anim.play(ahead > 0 ? 'Running' : 'JogBack');
    }
    if (this.state === 'cower') return this.anim.play(this.cowerClip);
    if (hs < 0.4) return this.anim.play(this.state === 'fight' ? 'FightIdle' : 'Idle');
    if (this.moveFactor < 1) return this.anim.play('ZombieStumbling', Math.max(0.6, Math.min(1.4, hs / 0.7))); // broken leg: limps
    if (hs < 2.6) return this.anim.play('Walk', Math.max(0.6, Math.min(1.5, hs / 1.4)));
    return this.anim.play('Running', Math.max(0.7, Math.min(1.3, hs / 4.6)));
  }

  downed = false;
  /** A sports opponent (the boxing ring): hitting him is no crime. */
  sport = false;
  /** Not while aiming a pistol (both hands on it). */
  get holdsWound(): boolean { return super.holdsWound && !(this.gun && this.state === 'fight'); }
  private downT = 0;
  private savedGun: Gun | null = null;

  hit(damage: number, dir: Vector3, kind: HitKind, from: Actor | null, _point?: Vector3): void {
    if (!this.alive) return;
    if (dir.lengthSquared() > 0.01) this.lastHitDir = dir.normalizeToNew();
    // the boxer blocks a blow now and then (guard up)
    if (this.sport && kind === 'melee' && !this.action && Math.random() < 0.3) {
      this.startAction('LeftBlock', { speed: 1.6, dur: 0.5, lockMove: true });
      damage *= 0.15;
      sfx.punch(false);
    }
    this.health = Math.max(0, this.health - damage);
    this.hurtT = 0;
    if (kind !== 'bullet' && kind !== 'fall' && kind !== 'bleed') this.push(dir.scale(kind === 'car' ? 9 : 3.5).add(new Vector3(0, kind === 'car' ? 4 : 0, 0)));
    npcPolice.onAttacked?.(this, from, this.health <= 0);
    if (this.health <= 0) return this.die(kind);
    if (!this.downed && (kind !== 'bullet' || damage >= 20 || Math.random() < 0.5)) {
      // the reaction depends on where it hurts
      const head = this.lastZone === 'head';
      const clip = head ? (damage > 25 ? 'MediumHitToHead' : Math.random() < 0.4 ? 'HitFace' : 'LightHitToHead') : Math.random() < 0.5 ? 'HeadHit' : 'BigKidneyHit';
      this.startAction(clip, { speed: 1.4, dur: 0.6, lockMove: true });
    }
    if (from && !(from instanceof Npc)) {
      // a stray NPC bullet does not start a feud. Fists against a gun: only the brave ones stay;
      // badly hurt, almost everyone runs away (the cops do not)
      const armedFoe = (from as Player).armed === true;
      const scared = this.citizen && ((this.role === 'fighter' && armedFoe && this.brave < 0.6) || (this.health < this.maxHealth * 0.3 && this.brave < 0.8));
      if (scared) this.flee(from.feet); else this.fight(from);
    }
    if (this.role === 'civilian') this.flee(from ? from.feet : this.feet.subtract(dir));
  }

  private thenClip = '';
  private die(kind: HitKind = 'bullet'): void {
    this.state = 'dead';
    this.deadT = 0;
    const [first, then, speed] = this.chooseDeath(kind);
    this.thenClip = then;
    this.startAction(first, { hold: !then, lockMove: true, speed, ...(then ? { dur: 1.6 } : {}) });
    sfx.hurt();
    const at = this.feet.clone();
    setTimeout(() => effects.bloodPool(at), 1200);
    // the capsule leaves: the body stays where it fell, nothing blocks on it
    this.enabled = false;
    this.cc.setPosition(new Vector3(this.home.x, -200, this.home.z));
    this.gun?.holder.setEnabled(false);
  }

  private respawn(): void {
    this.health = this.maxHealth;
    this.state = 'wander';
    this.action = null;
    this.enemy = null;
    this.goal = null;
    this.enabled = true;
    this.clearWounds();
    this.clearInjuries();
    this.downed = false;
    if (this.savedGun) { this.gun = this.savedGun; this.savedGun = null; }
    this.rollTemper(); // someone else comes back
    this.cc.setPosition(this.home.add(new Vector3(0, PLAYER.height / 2 + 0.3, 0)));
    this.cc.setVelocity(Vector3.Zero());
    this.syncBody();
    this.anim.play('Idle');
  }

  /** Every rendered frame. */
  render(dt: number): void {
    this.anim.update(dt);
    this.updateWounds(dt);
    if (!this.gun) return;
    const aiming = (this.state === 'fight' || this.state === 'arrest') && !this.action;
    this.aimW += ((aiming ? 1 : 0) - this.aimW) * Math.min(1, dt * 6);
    // an officer at the station: no gun lying around; a hidden pistol only comes out to shoot
    const shown = this.alive && this.state !== 'off' && (this.role === 'cop' || this.openCarry || (this.role === 'shooter' && this.state === 'fight'));
    this.gun.holder.setEnabled(shown);
    if (shown) this.placeHeldGun();
  }

  /** Gun in the hand while fighting, in the thigh holster otherwise. */
  placeHeldGun(): void {
    if (!this.gun) return;
    if (this.aimW > 0.3) {
      const pose = this.gunPose(false, this.aimAt, this.aimW);
      placeGun(this.gun, pose.grip, pose.dir);
    } else {
      const hip = Vector3.Lerp(this.bonePos('RightUpLeg'), this.bonePos('RightLeg'), 0.3);
      const right = new Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
      placeGun(this.gun, hip.add(right.scale(0.11)), this.forward.scale(0.15).add(new Vector3(0, -1, 0)).normalize());
    }
  }
}
