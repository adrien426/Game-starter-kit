// The player: movement relative to the camera, weapons (fists, pistol, rifle),
// punch combo + kick, aiming over the shoulder, health and respawn.
import { applyOutfit, loadOutfit } from './outfit';
import { Armour, loadArmour, saveArmour, showArmour } from './armour';
import type { WoundKind } from './anatomy';
import { Scene, Vector3, ShadowGenerator, TransformNode, Quaternion } from '@babylonjs/core';
import { PLAYER, WEAPONS, COMBAT, PHYSICS, STARTING_WEAPONS, SETTINGS } from './config';
import { Actor, Animator, HitKind, loadCharacter, CURL } from './character';
import { moveAxes, sprint, wasPressed, isDown } from './input';
import { meleeHit, fireBullet, castShot, sfx, effects } from './combat';
import { Gun, makeGun, placeGun, muzzleWorld, setSuppressor, SUPPRESSIBLE } from './weapons';
import { MAP } from './world';
import { NOT_CHARS } from './config';
import { PhysicsEngineV2, PhysicsRaycastResult } from '@babylonjs/core';
import { POOLS } from './water';

export interface PlayerEvents { onHurt?: () => void; onHitTarget?: () => void }

export class Player extends Actor {
  driving = false;
  weaponIndex = 0;
  ammo = WEAPONS.map((w) => ({ mag: w.mag, reserve: w.reserve }));
  guns: (Gun | null)[] = [];
  cooldown = 0;
  reloadT = 0;
  aiming = false;
  aimW = 0;
  aimPoint = new Vector3();
  combatT = 99; // time since the last fight move
  deadT = 0;
  queuedPunch = false;
  shotQueued = 0; // a tap on the trigger waits a little for the aim
  combo = 0;
  /** Climbing out of the water: where the player ends up (on the pier). */
  climbOut: Vector3 | null = null;
  /** Hands up in front of the face (fists): blows from the front do almost nothing. */
  guarding = false;
  /** Crouched behind a car / a wall: direction toward the cover (null: not in cover). */
  cover: Vector3 | null = null;
  private coverRay = new PhysicsRaycastResult();
  nearEdge = false;
  /** First-person aim (V / the "Viser" button): the camera goes to the eyes, a sight in the middle. */
  fpAim = false;
  /** Looking through a scope / zoomed in: the gun is not drawn (it would fill the view). */
  hideGun = false;
  /** Sword / bat / knife swing in progress: time since it started (-1: none). */
  swingT = -1;
  private swingDur = 0.45;
  private swingSide = 1;
  private swingHit = false;
  events: PlayerEvents = {};
  private spawn = new Vector3();
  private wish = new Vector3();

  private shadows: ShadowGenerator | null = null;
  // the player is tougher than the NPCs (else the game is over too fast): a headshot or the heart
  // hurts a lot but does not kill at once, and the bleeding is slower and stops by itself
  lethalDamage = 60;
  bleedScale = 0.5;
  isPlayer = true;
  /** The character file, so each character keeps its own clothes. */
  modelUrl = '';
  /** Bulletproof vest and helmet (0..100 each), see armour.ts. */
  armour: Armour = loadArmour();

  /** Puts on the armour and the clothes of this character (the helmet replaces a cap or a hat). */
  dress(): void {
    const scene = this.model.body.getScene();
    showArmour(scene, this.model, this.armour);
    applyOutfit(scene, this.model, loadOutfit(this.modelUrl));
  }

  /** Weapons with a suppressor on (kept from one game to the next). */
  suppressors = new Set<string>((() => { try { return JSON.parse(SETTINGS.get('suppressors', '[]')) as string[]; } catch { return []; } })());

  /** The gun shop: screws a suppressor on the weapon in hand, or takes it off. Returns what happened (French). */
  async toggleSuppressor(): Promise<string> {
    const g = this.guns[this.weaponIndex];
    if (!g || g.def.melee) return 'Prends d\'abord une arme à feu en main';
    if (!SUPPRESSIBLE.has(g.def.id)) return `Pas de silencieux possible sur : ${g.def.name}`;
    const on = !this.suppressors.has(g.def.id);
    if (on) this.suppressors.add(g.def.id); else this.suppressors.delete(g.def.id);
    SETTINGS.set('suppressors', JSON.stringify([...this.suppressors]));
    await setSuppressor(this.model.body.getScene(), g, on);
    return on ? `🔇 Silencieux vissé sur : ${g.def.name}` : `Silencieux enlevé : ${g.def.name}`;
  }

  giveArmour(kind: 'vest' | 'helmet'): void {
    this.armour[kind] = 100;
    saveArmour(this.armour);
    this.dress();
  }

  private wearOut(kind: 'vest' | 'helmet', by: number, label: string): void {
    this.armour[kind] = Math.max(0, this.armour[kind] - by);
    const i = this.injuries.indexOf(label); if (i >= 0) this.injuries.splice(i, 1);
    this.injuries.push(this.armour[kind] > 0 ? label : kind === 'vest' ? 'Gilet pare-balles détruit' : 'Casque détruit');
    if (this.injuries.length > 8) this.injuries.shift();
    saveArmour(this.armour);
    if (this.armour[kind] === 0) this.dress();
  }

  /** Where the armour covers: 'vest' (chest, belly, back), 'helmet' (skull but not the face) or null. */
  armourAt(p: Vector3, dir?: Vector3): 'vest' | 'helmet' | null {
    const head = this.bonePos('Head'), neck = this.bonePos('Neck');
    if (p.y > head.y - 0.03) { // the head (by height, like anatomy.ts)
      if (this.armour.helmet <= 0) return null;
      const top = this.model.nodes.has('HeadTop_End') ? this.bonePos('HeadTop_End') : head.add(new Vector3(0, 0.23, 0));
      const axis = top.subtract(head), rel = p.subtract(head);
      const height = Vector3.Dot(rel, axis) / axis.lengthSquared(); // 0 jaw .. 1 top of the skull
      const front = Vector3.Dot(rel, this.forward); // the face (below the brow) is not covered
      return height > 0.5 || front < 0.03 ? 'helmet' : null;
    }
    if (p.y > neck.y - 0.02) return null; // the neck (above the collar of the vest): nothing protects it
    const zone = this.hitZone(p, dir);
    if (this.armour.vest > 0 && (zone === 'heart' || zone === 'lungs' || zone === 'belly') && !/Arm|Hand|Leg|Foot/.test(this.closestBone(p))) return 'vest';
    return null;
  }

  /** A bullet: the vest / the helmet stop ordinary bullets (a hard blow all the same); a sniper round goes through, weakened. */
  bulletHit(p: Vector3, gunDamage: number, dir?: Vector3): number {
    const cover = this.armourAt(p, dir);
    if (!cover) return super.bulletHit(p, gunDamage, dir);
    this.lastZone = this.hitZone(p, dir);
    const rifle = gunDamage >= 60; // sniper, railgun: armour-piercing power
    if (cover === 'vest') {
      const stopped = !rifle || this.armour.vest > 50;
      this.wearOut('vest', gunDamage * (rifle ? 1.4 : 0.9), stopped ? 'Balle arrêtée par le gilet' : 'Balle à travers le gilet');
      return stopped ? gunDamage * (rifle ? 0.3 : 0.15) : super.bulletHit(p, gunDamage * 0.45, dir);
    }
    const stopped = !rifle && this.armour.helmet > 0;
    this.wearOut('helmet', gunDamage * 1.3, stopped ? 'Balle arrêtée par le casque' : 'Balle à travers le casque');
    return stopped ? gunDamage * 0.3 : super.bulletHit(p, gunDamage * 0.5, dir);
  }

  /** Knife, sword, bat: the vest and the helmet take most of it. */
  bladeHit(p: Vector3, dir: Vector3, kind: WoundKind, power: number, base: number): number {
    const cover = this.armourAt(p, dir);
    if (!cover) return super.bladeHit(p, dir, kind, power, base);
    this.wearOut(cover, 8 * power, cover === 'vest' ? 'Coup arrêté par le gilet' : 'Coup arrêté par le casque');
    return super.bladeHit(p, dir, 'blunt', power * 0.3, base * 0.5);
  }
  /** Never fully stuck: with both legs broken the player still drags himself along. */
  get moveFactor(): number { const m = super.moveFactor; return m === 0 ? 0.25 : m; }
  /** A hand on the wound only when both hands are free. */
  get holdsWound(): boolean { return super.holdsWound && !this.weapon.model && !this.action; }

  static async create(scene: Scene, shadows: ShadowGenerator | null, spawn: Vector3, onProgress: (t: string) => void, url = PLAYER.model): Promise<Player> {
    onProgress('Chargement du personnage…');
    const model = await loadCharacter(scene, shadows, url);
    const p = new Player(scene, model, spawn, PLAYER.maxHealth);
    p.shadows = shadows;
    p.modelUrl = url;
    p.dress();
    p.spawn = spawn.clone();
    onProgress('Chargement des armes…');
    p.guns = await Promise.all(WEAPONS.map((w) => (w.model ? makeGun(scene, shadows, w) : Promise.resolve(null))));
    await Promise.all(p.guns.map((g) => (g && p.suppressors.has(g.def.id) ? setSuppressor(scene, g, true) : null)));
    return p;
  }

  /** Another character (pause menu): new body and animations, same capsule, weapons and health. */
  async setModel(url: string, stillWanted: () => boolean = () => true): Promise<void> {
    const m = await loadCharacter(this.model.body.getScene(), this.shadows, url);
    if (!stillWanted()) { // another character was picked meanwhile (fast taps)
      for (const g of Object.values(m.groups)) g.dispose();
      m.body.dispose(false, false);
      return;
    }
    const old = this.model; // the current one, after the wait
    m.body.parent = old.body.parent;
    m.body.position.copyFrom(old.body.position);
    m.body.rotation.copyFrom(old.body.rotation);
    for (const g of Object.values(old.groups)) g.dispose();
    old.body.dispose(false, false); // materials are shared with other copies of the model
    this.model = m;
    this.modelUrl = url;
    this.dress();
    this.anim = new Animator(m.groups);
    this.anim.play('Idle');
    this.wounds = [];
    this.action = null;
  }

  get weapon() { return WEAPONS[this.weaponIndex]; }
  get armed() { return !!this.weapon.model && !this.weapon.melee; }
  /** Weapons the player has (more are taken in the gun shop). */
  owned = new Set<string>((() => { // kept from one game to the next
    try { const l = JSON.parse(SETTINGS.get('weapons', '[]')); return Array.isArray(l) ? [...STARTING_WEAPONS, ...l.filter((id: string) => WEAPONS.some((w) => w.id === id))] : STARTING_WEAPONS; }
    catch { return STARTING_WEAPONS; }
  })());
  get ownedIndexes(): number[] { return WEAPONS.map((w, i) => (this.owned.has(w.id) ? i : -1)).filter((i) => i >= 0); }

  /** Gun shop: the weapon is added, loaded, and taken in hand. */
  giveWeapon(id: string): void {
    const i = WEAPONS.findIndex((w) => w.id === id);
    if (i < 0) return;
    this.owned.add(id);
    SETTINGS.set('weapons', JSON.stringify([...this.owned]));
    this.ammo[i] = { mag: WEAPONS[i].mag, reserve: WEAPONS[i].reserve };
    this.selectWeapon(i);
  }
  get position(): Vector3 { return this.model.body.getAbsolutePosition(); }

  selectWeapon(i: number, dir = 1): void {
    const n = WEAPONS.length;
    i = ((i % n) + n) % n;
    for (let k = 0; k < n && !this.owned.has(WEAPONS[i].id); k++) i = (i + dir + n) % n; // skip what we do not have
    if (i === this.weaponIndex) return;
    this.weaponIndex = i;
    this.reloadT = 0;
    this.cooldown = 0.25;
    this.action = null;
  }

  reload(): void {
    const a = this.ammo[this.weaponIndex], w = this.weapon;
    if (!this.armed || this.reloadT > 0 || a.mag >= w.mag || a.reserve <= 0) return;
    this.reloadT = 1.1;
    sfx.reload();
  }

  /** One physics step. camYaw / camPos / camDir come from the camera. */
  step(dt: number, camYaw: number, camPos: Vector3, camDir: Vector3): void {
    if (this.driving) return;
    this.hurtT += dt;
    this.combatT += dt;
    if (!this.alive) {
      this.deadT += dt;
      this.tickAction(dt);
      this.move(dt, Vector3.Zero());
      if (this.deadT > 4) this.respawn();
      return;
    }
    this.bleed = Math.max(0, this.bleed - dt * (0.2 + this.bleed * 0.03)); // the player's wounds stop bleeding after a while
    // broken bones heal after a minute and a half (and at the respawn)
    if (this.broken.size || this.noBreath) { this.fractureT += dt; if (this.fractureT > 90) { this.broken.clear(); this.noBreath = false; } }
    if (this.hurtT > PLAYER.regenDelay) this.health = Math.min(this.maxHealth, this.health + PLAYER.regenRate * dt);

    // ---- weapons
    this.ownedIndexes.forEach((w, k) => { if (wasPressed('Digit' + (k + 1))) this.selectWeapon(w); });
    // X: a tap = next weapon, held = weapon wheel (main.ts)
    if (wasPressed('KeyR')) this.reload();
    if (this.reloadT > 0) {
      this.reloadT -= dt;
      if (this.reloadT <= 0) {
        const a = this.ammo[this.weaponIndex], take = Math.min(this.weapon.mag - a.mag, a.reserve);
        a.mag += take; a.reserve -= take;
      }
    }
    this.cooldown -= dt;
    const fireHeld = isDown('Mouse0'), firePressed = wasPressed('Mouse0'), aimHeld = isDown('Mouse2');
    if (firePressed && this.armed) this.shotQueued = 0.4;
    this.shotQueued -= dt;
    if (wasPressed('KeyV') && this.armed) this.fpAim = !this.fpAim;
    if (!this.armed || this.swimming || !this.alive) this.fpAim = false;
    this.aiming = this.armed && !this.swimming && (this.fpAim || aimHeld || fireHeld || this.shotQueued > 0 || this.cooldown > -0.6);
    // guard: G / the "Garde" button, bare hands only
    this.guarding = isDown('KeyG') && !this.armed && !this.weapon.melee && !this.swimming && (!this.action || this.action.name === 'BodyBlock');
    // cover: T / the "Couvert" button, next to a car or a wall
    if (wasPressed('KeyT')) { if (this.cover) this.cover = null; else this.takeCover(camYaw); }
    if (this.cover && (this.swimming || !this.alive || this.airTime > 0.3)) this.cover = null;
    this.aimW += ((this.aiming ? 1 : 0) - this.aimW) * Math.min(1, dt * 12);

    // aim point: what is under the crosshair
    this.aimPoint.copyFrom(castShot(camPos, camDir, 300, this).point);

    // ---- movement wish (camera relative)
    const { x, y } = moveAxes();
    const fx = Math.sin(camYaw), fz = Math.cos(camYaw);
    this.wish.set(fx * y + fz * x, 0, fz * y - fx * x);
    const amount = Math.min(1, this.wish.length());
    let speed = amount < 0.05 ? 0 : sprint() && !this.aiming && !this.noBreath && this.moveFactor === 1 ? PLAYER.sprintSpeed : amount < 0.5 || this.aiming ? PLAYER.walkSpeed + (this.aiming ? 0.6 : 0) : PLAYER.runSpeed;
    this.swimFast = this.swimming && sprint();
    if (this.swimming) speed = amount < 0.05 ? 0 : this.swimFast ? 3.4 : 1.8;
    if (this.guarding) speed = Math.min(speed, PLAYER.walkSpeed * 0.7);
    if (this.cover) {
      // in cover: only slide along it, crouched; stepping back leaves it
      const n = this.cover, away = -(this.wish.x * n.x + this.wish.z * n.z);
      if ((amount > 0.05 && away > 0.4) || (amount > 0.05 && sprint()) || !this.coverStillThere()) this.cover = null; // walked away, ran off, or past the end of it
      else { const along = this.wish.subtract(n.scale(this.wish.x * n.x + this.wish.z * n.z)); this.wish.copyFrom(along); speed = Math.min(speed, 1.2); }
    }
    if (this.action?.lockMove) speed = 0;
    if (amount > 0.05) this.wish.normalize();
    if (this.aiming) this.turnToward(camYaw, dt, 20);
    else if (amount > 0.05 && !this.action?.lockMove) this.turnToward(Math.atan2(this.wish.x, this.wish.z), dt);

    // ---- fight
    if (this.weapon.melee) {
      // katana, bat, knife: a real swing (arms moved in code, see poseArms), not a punch
      if (firePressed && !this.action && (this.swingT < 0 || this.swingT > this.swingDur * 0.75)) {
        this.yaw = camYaw;
        const id = this.weapon.id;
        this.swingDur = id === 'knife' ? 0.32 : id === 'bat' ? 0.55 : 0.48;
        this.swingSide = this.swingT >= 0 || this.combatT < 0.6 ? -this.swingSide : 1; // combo: back and forth
        this.swingT = 0;
        this.swingHit = false;
        this.combatT = 0;
        sfx.whoosh();
      }
      if (wasPressed('KeyC') && !this.action && this.swingT < 0) {
        this.yaw = camYaw;
        this.startAction('MmaKick', { speed: 1.5, hits: [0.42], damage: COMBAT.kickDamage, lockMove: true, low: true });
        this.combatT = 0;
      }
    } else if (!this.armed) {
      if (firePressed && !this.guarding) {
        if (!this.action) this.punch(camYaw);
        else if (this.action.name !== 'MmaKick') this.queuedPunch = true;
      }
      if (wasPressed('KeyC') && !this.action) {
        this.yaw = camYaw;
        this.startAction('MmaKick', { speed: 1.5, hits: [0.42], damage: COMBAT.kickDamage, lockMove: true, low: true });
        this.combatT = 0;
      }
    } else {
      const w = this.weapon, a = this.ammo[this.weaponIndex];
      const trigger = w.auto ? fireHeld || this.shotQueued > 0 : this.shotQueued > 0;
      if (trigger && this.cooldown <= 0 && this.reloadT <= 0 && this.aimW > 0.6) {
        if (a.mag > 0) {
          a.mag--;
          this.shotQueued = 0;
          this.cooldown = 1 / w.fireRate;
          const gun = this.guns[this.weaponIndex]!;
          // aiming through the sight: the bullet leaves along the line of sight (what you see is what
          // you hit, like aiming down the sights), and a steady aim scatters much less
          const muzzle = this.fpAim ? camPos.add(camDir.scale(0.6)) : muzzleWorld(gun);
          const steady = this.fpAim ? 0.15 : 1;
          let hit = false;
          for (let k = 0; k < (w.pellets ?? 1); k++) { // shotgun: a spray of pellets
            const shaky = (this.broken.has('armR') ? 3 : 1) * (w.twoHands && this.broken.has('armL') ? 2 : 1); // a broken arm shakes
            const res = fireBullet(muzzle, this.aimPoint, (w.spread * shaky + (shaky > 1 ? 0.01 : 0)) * (w.pellets ? 1 : steady), w.range, w.damage, this, w.twoHands, w.flame, !!gun.suppressor);
            hit ||= !!res.actor;
          }
          if (hit) this.events.onHitTarget?.();
          this.combatT = 0;
        } else {
          this.shotQueued = 0;
          sfx.empty();
          this.cooldown = 0.3;
          this.reload();
        }
      }
    }
    if (this.swingT >= 0) {
      this.swingT += dt;
      if (!this.swingHit && this.swingT >= this.swingDur * 0.42) {
        this.swingHit = true;
        const id = this.weapon.id, range = id === 'katana' ? 2.1 : id === 'bat' ? 1.9 : 1.2;
        if (meleeHit(this, this.weapon.damage, false, null, range, id === 'bat' ? 'blunt' : id === 'knife' ? 'stab' : 'blade', id === 'knife' ? 1 : 1.6)) this.events.onHitTarget?.();
      }
      if (this.swingT >= this.swingDur || !this.weapon.melee) this.swingT = -1;
    }
    const dmg = this.tickAction(dt);
    if (dmg) meleeHit(this, dmg, !!this.action?.low);
    if (!this.action && this.queuedPunch) { this.queuedPunch = false; this.punch(camYaw); }

    // ---- in the water next to the pier: Space climbs out onto it (Mixamo "Swimming To Edge")
    if (this.climbOut && !this.action) { // the climb is over: standing on the pier
      this.cc.setPosition(this.climbOut.add(new Vector3(0, PLAYER.height / 2 + 0.05, 0)));
      this.cc.setVelocity(Vector3.Zero());
      this.velocity.setAll(0);
      this.climbOut = null;
      this.swimming = false;
    }
    const edge = this.swimming && !this.action ? this.pierEdge() : null;
    this.nearEdge = !!edge;
    if (edge && wasPressed('Space')) {
      const p = this.position;
      this.yaw = Math.atan2(edge.x - p.x, edge.z - p.z);
      this.climbOut = edge;
      this.startAction('SwimmingToEdge', { speed: 1.5, lockMove: true });
    }

    // ---- jump and move
    const jump = wasPressed('Space') && this.grounded && !this.action ? Math.sqrt(2 * -PHYSICS.gravity * PLAYER.jumpHeight) : 0;
    this.move(dt, this.wish.scale(speed), jump);
    this.chooseAnimation(amount);
  }

  /** After the animations: while climbing out, the body never goes higher than standing on the pier. */
  floatOnWater(): void {
    super.floatOnWater();
    if (this.action?.name !== 'SwimmingToEdge' || !this.climbOut) return;
    const hips = this.bonePos('Hips').y, top = this.climbOut.y + 1.0;
    if (hips > top) this.model.body.position.y -= hips - top;
  }

  /** A point on the pier just above the player when swimming right next to it (else null). */
  private pierEdge(): Vector3 | null {
    const p = this.position;
    // in a pool, next to its side: out onto the deck around it
    for (const pl of POOLS) {
      if (p.x <= pl.x0 || p.x >= pl.x1 || p.z <= pl.z0 || p.z >= pl.z1) continue;
      const dl = p.x - pl.x0, dr = pl.x1 - p.x, dn = p.z - pl.z0, df = pl.z1 - p.z, m = Math.min(dl, dr, dn, df);
      if (m > 1.0) return null;
      const out = 0.7;
      if (m === dl) return new Vector3(pl.x0 - out, pl.deck, p.z);
      if (m === dr) return new Vector3(pl.x1 + out, pl.deck, p.z);
      if (m === dn) return new Vector3(p.x, pl.deck, pl.z0 - out);
      return new Vector3(p.x, pl.deck, pl.z1 + out);
    }
    for (const [x0, z0, x1, z1] of MAP.wood) {
      const cx = Math.max(x0, Math.min(x1, p.x)), cz = Math.max(z0, Math.min(z1, p.z));
      const d = Math.hypot(p.x - cx, p.z - cz);
      if (d > 0 && d < 1.3) {
        // 0.7 m inside the edge, on the boards
        const ix = Math.max(x0 + 0.7, Math.min(x1 - 0.7, cx)), iz = Math.max(z0 + 0.7, Math.min(z1 - 0.7, cz));
        return new Vector3(ix, 0.36, iz);
      }
    }
    return null;
  }

  private punch(camYaw: number): void {
    this.yaw = camYaw; // hits where the camera looks
    const d = this.weapon.melee ? this.weapon.damage : COMBAT.punchDamage; // katana: much harder
    if (this.combatT > 0.9) this.combo = 0;
    if (this.combo === 0) this.startAction('LeadJab', { speed: 1.7, hits: [0.28], damage: d, dur: 0.55 });
    else if (this.combo === 1) this.startAction('JabCross', { speed: 1.7, hits: [0.45], damage: d * 1.2, dur: 0.75 });
    else if (this.combo === 2) this.startAction('FistFightA', { speed: 1.8, hits: [0.35, 0.7, 1.1], damage: d * 1.3, dur: 1.4, lockMove: true });
    // close in: three knees (the middle of the Mixamo "Knee Jab" clip)
    else this.startAction('KneeJab', { speed: 1.5, from: 2.16, dur: 1.6, hits: [0.32, 0.8, 1.29], damage: d * 1.2, lockMove: true, low: true });
    this.combo = (this.combo + 1) % (this.model.groups.KneeJab ? 4 : 3);
    this.combatT = 0;
  }

  /** Is the car / wall still right next to us? (Sliding past its end leaves the cover.) */
  private coverStillThere(): boolean {
    const n = this.cover;
    if (!n) return false;
    const engine = this.model.body.getScene().getPhysicsEngine() as PhysicsEngineV2;
    const from = this.cc.getPosition().add(new Vector3(0, 0.6 - PLAYER.height / 2, 0)); // the capsule: right even just after the snap
    engine.raycastToRef(from, from.add(n.scale(1.1)), this.coverRay, { collideWith: NOT_CHARS });
    return this.coverRay.hasHit;
  }

  /** Looks for a car / a wall next to the player (camera side first) and crouches behind it. */
  private takeCover(camYaw: number): void {
    const engine = this.model.body.getScene().getPhysicsEngine() as PhysicsEngineV2;
    const feet = this.feet;
    let best: { d: number; dir: Vector3; p: Vector3 } | null = null;
    for (let k = 0; k < 12; k++) {
      const a = camYaw + (k * Math.PI * 2) / 12, dir = new Vector3(Math.sin(a), 0, Math.cos(a));
      const from = feet.add(new Vector3(0, 0.6, 0));
      engine.raycastToRef(from, from.add(dir.scale(2.2)), this.coverRay, { collideWith: NOT_CHARS });
      if (!this.coverRay.hasHit) continue;
      const d = Vector3.Distance(from, this.coverRay.hitPointWorld) + (k === 0 ? -0.3 : 0); // in front of the camera: preferred
      if (!best || d < best.d) best = { d, dir, p: this.coverRay.hitPointWorld.clone() };
    }
    if (!best) return;
    const n = best.dir; // toward the cover
    const at = new Vector3(best.p.x - n.x * 0.5, this.cc.getPosition().y, best.p.z - n.z * 0.5);
    this.cc.setPosition(at);
    this.yaw = Math.atan2(n.x, n.z);
    this.cover = n;
  }

  private chooseAnimation(amount: number): void {
    if (this.action) return;
    const v = this.velocity, hs = Math.hypot(v.x, v.z);
    // in cover and not aiming: crouched behind it (first frame of Mixamo "Cover To Stand")
    if (this.cover && !(this.armed && this.aimW > 0.3)) { this.anim.play('CoverToStand', 0.0001); return; }
    if (this.guarding) return this.anim.play('FightIdle');
    if (this.swimming) return hs < 0.5 ? this.anim.play('TreadingWater') : this.anim.play('Swimming2', Math.max(0.6, Math.min(1.8, hs / 1.2))); // still: treading water, head out
    if (this.airTime > 0.15) return this.anim.play('Falling');
    if (this.armed && this.aimW > 0.3) {
      if (hs < 0.4) return this.anim.play(!this.weapon.twoHands ? 'Idle' : this.cooldown > -0.1 ? 'FiringRifle' : 'RifleAimingIdle'); // pistol: arms in code
      // walk / strafe relative to where the body faces
      const f = this.forward, side = v.x * f.z - v.z * f.x, ahead = v.x * f.x + v.z * f.z;
      if (Math.abs(side) > Math.abs(ahead)) return this.anim.play(side > 0 ? 'StrafeRight' : 'StrafeLeft', clamp(hs / 2, 0.7, 1.4));
      return this.anim.play(ahead > 0 ? 'Walk' : 'JogBack', clamp(hs / 1.8, 0.7, 1.4));
    }
    // both legs broken (or the spine): on the ground, dragging himself along with the arms
    if (this.moveFactor === 0.25) return this.anim.play('CrawlHurt', hs > 0.05 ? clamp(hs / 0.5, 0.6, 1.3) : 0.0001);
    if (hs < 0.4) return this.anim.play(!this.armed && this.combatT < 4 ? 'FightIdle' : 'Idle');
    if (this.moveFactor < 1) return this.anim.play('ZombieStumbling', clamp(hs / 0.7, 0.6, 1.4)); // broken leg: limps
    if (hs < 2.6) return this.anim.play('Walk', clamp(hs / 1.5, 0.6, 1.5));
    if (hs < 6) return this.anim.play('Running', clamp(hs / 4.6, 0.7, 1.3));
    void amount;
    return this.anim.play('Sprint', clamp(hs / 7, 0.8, 1.3));
  }

  /** Crash in a vehicle: hurts the driver (hit() ignores him while driving). */
  crashHurt(damage: number): void {
    if (!this.alive) return;
    this.health = Math.max(0, this.health - damage);
    this.hurtT = 0;
    this.events.onHurt?.();
    sfx.hurt();
  }

  hit(damage: number, dir: Vector3, kind: HitKind, _from: Actor | null, _point?: Vector3): void {
    if (!this.alive || this.driving) return;
    if (dir.lengthSquared() > 0.01) this.lastHitDir = dir.normalizeToNew();
    // fists and kicks on the helmet / the vest: softened
    if (kind === 'melee' && _point) { const c = this.armourAt(_point, dir); if (c) damage *= c === 'helmet' ? 0.45 : 0.75; }
    // guard up: the arms take most of a blow from the front, part of one from the side, nothing from behind
    if (kind === 'melee' && this.guarding && this.alive) {
      const facing = Vector3.Dot(dir, this.forward); // -1: the blow comes from straight ahead
      if (facing < 0.35) {
        damage *= facing < -0.2 ? 0.3 : 0.65;
        this.health = Math.max(0, this.health - damage);
        this.hurtT = 0;
        this.events.onHurt?.();
        sfx.punch(false);
        this.push(dir.scale(COMBAT.meleeKnockback * 0.35)); // pushed back a little, still standing
        if (this.health > 0) { this.startAction('BodyBlock', { speed: 1.7, dur: 0.45, lockMove: true }); return; }
      }
    }
    this.health = Math.max(0, this.health - damage);
    this.hurtT = 0;
    this.events.onHurt?.();
    sfx.hurt();
    if (kind !== 'bullet' && kind !== 'fall' && kind !== 'bleed') this.push(dir.scale(kind === 'car' ? 8 : COMBAT.meleeKnockback).add(new Vector3(0, kind === 'car' ? 4 : 0, 0)));
    if (this.health <= 0) {
      this.deadT = 0;
      const [first, , speed] = this.chooseDeath(kind);
      this.startAction(first === 'Defeat' ? 'Dying' : first, { hold: true, lockMove: true, speed });
      effects.bloodPool(this.feet);
    } else if (kind !== 'bullet' || damage >= 20) {
      this.startAction(Math.random() < 0.5 ? 'HeadHit' : 'BigKidneyHit', { speed: 1.5, dur: 0.5, lockMove: true });
    }
  }

  respawn(): void {
    this.health = this.maxHealth;
    this.armour = { vest: 0, helmet: 0 }; // dead: the armour stays behind
    saveArmour(this.armour);
    this.dress();
    this.action = null;
    this.deadT = 0;
    this.cc.setPosition(this.spawn.add(new Vector3(0, PLAYER.height / 2 + 0.05, 0)));
    this.cc.setVelocity(Vector3.Zero());
    this.velocity.setAll(0);
    this.ammo = WEAPONS.map((w) => ({ mag: w.mag, reserve: w.reserve }));
    this.clearWounds();
    this.clearInjuries();
    this.anim.play('Idle');
  }

  /** Every rendered frame: gun in the hand. */
  /** After the animations: pistol stance, then the gun follows the hand. */
  poseArms(): void {
    if (this.guarding && this.alive && !this.driving && this.action?.name !== 'BodyBlock') { // both fists in front of the face (a parry plays the real "Body Block")
      const f = this.forward, right = new Vector3(f.z, 0, -f.x), head = this.bonePos('Head');
      const at = head.add(f.scale(0.22)).add(new Vector3(0, -0.04, 0));
      this.ik2('RightArm', 'RightForeArm', 'RightHand', at.add(right.scale(0.07)), new Vector3(0, -1, 0).add(right.scale(0.6)));
      this.ik2('LeftArm', 'LeftForeArm', 'LeftHand', at.subtract(right.scale(0.07)), new Vector3(0, -1, 0).subtract(right.scale(0.6)));
      this.curlHand('Right'); this.curlHand('Left');
    }
    const g = this.guns[this.weaponIndex];
    if (!g || this.driving || !this.alive) return;
    if (g.def.melee) return this.meleeArms(g);
    if (this.fpAim && this.aimW > 0.5) return this.viewArms(g);
    if (!g.def.twoHands) this.pistolArms(this.aimPoint, this.aimW);
    const pose = this.gunPose(g.def.twoHands, this.aimPoint, this.aimW);
    placeGun(g, pose.grip, pose.dir);
  }

  /**
   * First-person aim: the gun sits in front of the eyes like in a shooting game (low on the
   * right, pointing at the sight), then the hands come and hold it: right hand on the grip,
   * left hand under it (pistol) or on the handguard (two-handed guns).
   */
  private viewArms(g: Gun): void {
    const f = this.forward, worldUp = new Vector3(0, 1, 0);
    const eye = this.bonePos('Head').add(new Vector3(0, 0.09, 0)).add(f.scale(0.16)); // same eye as the camera (main.ts)
    const look = this.aimPoint.subtract(eye).normalize();
    const right = Vector3.Cross(worldUp, look).normalize(), up = Vector3.Cross(look, right).normalize();
    const two = g.def.twoHands;
    const grip = eye.add(look.scale(two ? 0.22 : 0.31)).add(right.scale(two ? 0.1 : 0.06)).subtract(up.scale(two ? 0.115 : 0.1));
    const dir = this.aimPoint.subtract(grip).normalize();
    placeGun(g, grip, dir);
    // the hand: aim the wrist, see where the palm lands, correct (3 times)
    const hold = (side: 'Left' | 'Right', at: Vector3, axis: Vector3, palmTo: Vector3, hint: Vector3) => {
      let target = at.clone();
      // reaching forward, the shoulder comes forward too (like a real arm)
      const sh = this.model.nodes.get(side + 'Shoulder'), arm = this.model.nodes.get(side + 'Arm');
      if (sh && arm) this.aimBone(sh, arm, at, 0.3);
      for (let k = 0; k < 3; k++) {
        this.ik2(side + 'Arm', side + 'ForeArm', side + 'Hand', target, hint);
        this.gripHand(side, axis);
        const palm = this.twistPalm(side, axis, palmTo);
        target = target.add(at.subtract(palm));
      }
      this.curlHand(side);
    };
    const handle = up.add(dir.scale(0.35)).normalize(); // a pistol grip: bottom -> top leans forward
    // right palm against the left side of the grip; left hand: cupped under the right one (pistol)
    // or palm up under the handguard (two-handed guns)
    hold('Right', grip.subtract(up.scale(0.03)), handle, right.scale(-1), up.scale(-1).add(right.scale(0.6)));
    if (two) hold('Left', grip.add(dir.scale(Math.min(0.2, g.def.length * 0.3))).subtract(up.scale(0.035)), dir, up, up.scale(-1).subtract(right.scale(0.6)));
    else hold('Left', grip.subtract(up.scale(0.075)).subtract(right.scale(0.015)), right.scale(-1).add(dir.scale(0.6)).normalize(), up.add(right.scale(0.4)).normalize(), up.scale(-1).subtract(right.scale(0.8)));
  }

  /** Turns the hand around `axis` (the handle) so the palm faces `palmTo`; returns the palm point. */
  private twistPalm(side: 'Left' | 'Right', axis: Vector3, palmTo: Vector3): Vector3 {
    const palmNormal = () => {
      const h = this.bonePos(side + 'Hand'), m = this.bonePos(side + 'HandMiddle1');
      const across = this.bonePos(side + 'HandIndex1').subtract(this.bonePos(side + 'HandPinky1'));
      return { n: Vector3.Cross(m.subtract(h), across).normalize().scale(side === 'Right' ? CURL.palm : -CURL.palm), h, m };
    };
    const hand = this.model.nodes.get(side + 'Hand'), parent = hand?.parent as TransformNode | null;
    const a = axis.normalizeToNew();
    const flat = (v: Vector3) => v.subtract(a.scale(Vector3.Dot(v, a))).normalize();
    if (hand?.rotationQuaternion && parent) {
      // both directions taken into the parent's frame (some bone frames are mirrored: no angles, vectors only)
      const inv = parent.getWorldMatrix().clone().invert();
      const d1 = Vector3.TransformNormal(flat(palmNormal().n), inv).normalize(), d2 = Vector3.TransformNormal(flat(palmTo), inv).normalize();
      const q = new Quaternion();
      Quaternion.FromUnitVectorsToRef(d1, d2, q);
      hand.rotationQuaternion = q.multiply(hand.rotationQuaternion);
    }
    const { n, h, m } = palmNormal();
    return Vector3.Lerp(h, m, 0.75).add(n.scale(0.03));
  }

  /**
   * Sword / bat / knife: guard pose, or the swing. The hands follow an arc in front of
   * the chest (katana: diagonal cut, bat: wide flat swing, knife: a stab), the blade
   * points out from the body along the arc; both hands on the katana and the bat.
   */
  private meleeArms(g: Gun): void {
    const id = g.def.id, f = this.forward, up = new Vector3(0, 1, 0), right = new Vector3(f.z, 0, -f.x);
    const chest = this.bonePos('Spine2');
    const at = (r: number, u: number, fw: number) => chest.add(right.scale(r)).add(up.scale(u)).add(f.scale(fw));
    const s = this.swingSide;
    // [guard, wind-up, end of the cut] (right, up, forward from the chest) and the arc centre
    // the hands always stay in front of the body (never behind the head)
    const K = id === 'bat'
      ? { guard: [0.16, -0.08, 0.24], wind: [0.3 * s, 0.02, 0.12], end: [-0.32 * s, -0.08, 0.42], c: [0, -0.05, -0.15] }
      : id === 'knife'
        ? { guard: [0.2, -0.15, 0.28], wind: [0.22, -0.05, 0.12], end: [0.06, 0.05, 0.6], c: [0.1, -0.05, -0.3] }
        : { guard: [0.05, -0.28, 0.36], wind: [0.18 * s, 0.12, 0.28], end: [-0.18 * s, -0.36, 0.42], c: [0, -0.1, -0.1] };
    const C = at(K.c[0], K.c[1], K.c[2]);
    const P = (k: number[]) => at(k[0], k[1], k[2]);
    // the guard: blade up and forward (katana, knife), bat resting back on the shoulder
    // the guard: katana held in front, point up toward the opponent; bat upright by the right shoulder; knife forward
    const guardDir = id === 'bat' ? up.add(f.scale(-0.2)).add(right.scale(0.3)).normalize() : up.scale(id === 'knife' ? 0.3 : 0.8).add(f).normalize();
    let hand = P(K.guard), dir = guardDir;
    const windDir = id === 'knife' ? f : up.scale(1.2).add(right.scale(0.5 * s)).add(f.scale(-0.15)).normalize(); // raised, not thrown back
    if (this.swingT >= 0) {
      const u = this.swingT / this.swingDur;
      const arc = (a: Vector3, b: Vector3, t: number) => { // around C, so the blade sweeps a circle
        const va = a.subtract(C), vb = b.subtract(C);
        const v = Vector3.Lerp(va.normalizeToNew(), vb.normalizeToNew(), t).normalize().scale(va.length() + (vb.length() - va.length()) * t);
        return C.add(v);
      };
      const out = (p: Vector3) => p.subtract(C).normalize();
      if (u < 0.3) { // wind-up
        const t = smooth(u / 0.3);
        hand = Vector3.Lerp(P(K.guard), P(K.wind), t);
        dir = Vector3.Lerp(guardDir, windDir, t).normalize();
      } else if (u < 0.62) { // the cut: fast
        const t = smooth((u - 0.3) / 0.32);
        hand = id === 'knife' ? Vector3.Lerp(P(K.wind), P(K.end), t) : arc(P(K.wind), P(K.end), t);
        dir = id === 'knife' ? f : Vector3.Lerp(windDir, out(P(K.end)), t).normalize(); // the blade sweeps from up to down-across
      } else { // back to the guard
        const t = smooth((u - 0.62) / 0.38);
        hand = Vector3.Lerp(P(K.end), P(K.guard), t);
        dir = Vector3.Lerp(id === 'knife' ? f : out(P(K.end)), guardDir, t).normalize();
      }
    }
    const elbowDown = up.scale(-0.7);
    this.ik2('RightArm', 'RightForeArm', 'RightHand', hand, elbowDown.add(right.scale(0.7)));
    this.gripHand('Right', dir); // the handle across the palm
    this.curlHand('Right'); // fingers closed on it
    const grip = this.fistCenter('Right'); // the handle goes through the fist
    if (id !== 'knife') { // the other hand just below on the handle: aim the wrist, see where the palm lands, correct
      const low = grip.subtract(dir.scale(0.095));
      let target = low.subtract(grip.subtract(this.bonePos('RightHand')));
      for (let k = 0; k < 3; k++) {
        this.ik2('LeftArm', 'LeftForeArm', 'LeftHand', target, elbowDown.subtract(right.scale(0.7)));
        const palm = this.gripHand('Left', dir);
        target = target.add(low.subtract(palm));
      }
      this.curlHand('Left');
    }
    placeGun(g, grip, dir);
  }

  render(dt = 0): void {
    this.updateWounds(dt);
    this.guns.forEach((g, i) => g?.holder.setEnabled(i === this.weaponIndex && !this.driving && this.alive && !this.hideGun));
    const g = this.guns[this.weaponIndex];
    if (!g || this.driving || g.def.melee) return; // swords: placed in poseArms
    const pose = this.gunPose(g.def.twoHands, this.aimPoint, this.aimW);
    placeGun(g, pose.grip, pose.dir);
  }

  enterCar(seatParent: TransformNode, seat: Vector3, pose = 'SeatedIdle'): void {
    this.driving = true;
    this.enabled = false;
    this.swimming = false;
    this.action = null;
    this.model.body.parent = seatParent;
    this.model.body.position.copyFrom(seat);
    this.model.body.rotation.set(0, 0, 0);
    this.cc.setPosition(new Vector3(0, -200, 0)); // capsule out of the way
    this.anim.play(pose);
  }

  exitCar(at: Vector3, yaw: number): void {
    this.driving = false;
    this.enabled = true;
    this.model.body.parent = null;
    this.cc.setPosition(at.add(new Vector3(0, PLAYER.height / 2 + 0.05, 0)));
    this.cc.setVelocity(Vector3.Zero());
    this.velocity.setAll(0); // no fall damage from the speed before the ride
    this.yaw = yaw;
    this.syncBody();
    this.anim.play('Idle');
  }
}

function smooth(t: number): number {
  t = Math.max(0, Math.min(1, t));
  return t * t * (3 - 2 * t);
}

function clamp(v: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, v));
}
