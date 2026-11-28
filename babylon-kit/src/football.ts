// Football mode: walk into the yellow square by the stadium and a match starts.
// 5 against 5 (4 players + keeper): you control your own character, your three
// team-mates and both keepers are AI. The ball is a Havok sphere; the player who
// owns it "dribbles" it (the ball is steered in front of his feet), passes and
// shots are kicks with a computed speed and lift.
import {
  Scene, Vector3, Mesh, MeshBuilder, PhysicsAggregate, PhysicsShapeType, PBRMaterial, StandardMaterial, Color3,
  ShadowGenerator, TransformNode, LoadAssetContainerAsync, AbstractMesh, Node, UniversalCamera,
} from '@babylonjs/core';
import { FOOTBALL, PHYSICS } from './config';
import { Actor, loadCharacter } from './character';
import { isDown, wasPressed, moveAxes, clearPressed } from './input';
import type { Player } from './player';

const CLIPS = ['Idle', 'Jog', 'Sprint', 'Running', 'Kick', 'Header', 'Tackle', 'Dive', 'Victory', 'Defeat', 'Falling', 'Walk'];
const UP = new Vector3(0, 1, 0);
const [CX, CZ] = FOOTBALL.center;
const [PL, PW] = FOOTBALL.pitch;
const R = FOOTBALL.ball.radius;

type Role = 'gk' | 'def' | 'mid' | 'att';
type Phase = 'off' | 'intro' | 'play' | 'goal' | 'end';

/** An AI footballer (Ch38 model in team colours). */
class Baller extends Actor {
  team = 0;
  role: Role = 'mid';
  home = new Vector3(); // formation spot, team frame (x toward the goal it attacks)
  decideT = Math.random();
  passCd = 0;
  holdT = 0; // keeper: time with the ball in hands
}

const sound = (file: string, vol: number, loop = false): HTMLAudioElement => {
  const a = new Audio(file);
  a.volume = vol; a.loop = loop;
  return a;
};
const play = (a: HTMLAudioElement) => { a.currentTime = 0; a.play().catch(() => {}); };

export class Match {
  phase: Phase = 'off';
  get active(): boolean { return this.phase !== 'off'; }
  private ballers: Baller[] = [];
  private loading = false;
  private ball!: Mesh;
  private ballAgg!: PhysicsAggregate;
  private owner: Actor | null = null;
  private lastTeam = 0;
  private kickCd = new Map<Actor, number>();
  private score = [0, 0];
  private clock = FOOTBALL.matchSeconds;
  private t = 0;
  private kickoffTeam = 0;
  private kickoffWait = 0; // the other team waits until the kick-off is played
  private charge = -1; // shot charge time, -1 = not charging
  private ring!: Mesh;
  private camPos = new Vector3();
  private camLook = new Vector3();
  private returnPos = new Vector3();
  private sfx = { whistle: sound('sounds/whistle.mp3', 0.6), roar: sound('sounds/roar.mp3', 0.7), chant: sound('sounds/chant.mp3', 0.3, true) };
  private ui = {
    root: document.getElementById('fb')!, score: document.getElementById('fb-score')!, banner: document.getElementById('fb-banner')!,
    end: document.getElementById('fb-end')!, endText: document.getElementById('fb-end-text')!, charge: document.getElementById('fb-charge-bar')!,
  };
  private bannerT = 0;
  camYaw = 0; // controls are relative to the match camera
  /** Where the player stands after the match. */
  exitPos = new Vector3(FOOTBALL.entry[0] + 5, 0.2, FOOTBALL.entry[1]);

  constructor(private scene: Scene, private shadows: ShadowGenerator | null, private human: Player, private cam: UniversalCamera) {
    document.getElementById('fb-quit')!.addEventListener('click', () => this.stop());
    document.getElementById('fb-again')!.addEventListener('click', () => { this.ui.end.hidden = true; this.newMatch(); });
    document.getElementById('fb-leave')!.addEventListener('click', () => this.stop());
    // tap during the intro: skip it
    this.ui.banner.addEventListener('pointerdown', () => { if (this.phase === 'intro') this.t = 99; });
  }

  // ------------------------------------------------------------ start / stop

  async start(): Promise<void> {
    if (this.active || this.loading) return;
    this.loading = true;
    this.returnPos.copyFrom(this.exitPos);
    try { await this.build(); } finally { this.loading = false; }
    this.human.selectWeapon(0);
    this.human.health = this.human.maxHealth;
    this.ui.root.hidden = false;
    document.body.classList.add('in-match');
    this.newMatch();
    play(this.sfx.chant);
  }

  stop(): void {
    if (!this.active) return;
    this.phase = 'off';
    this.ui.root.hidden = true;
    this.ui.end.hidden = true;
    document.body.classList.remove('in-match');
    this.sfx.chant.pause();
    for (const b of this.ballers) { b.model.body.dispose(false, true); b.cc.setPosition(new Vector3(0, -300, 0)); for (const g of Object.values(b.model.groups)) g.dispose(); }
    this.ballers = [];
    this.ballAgg.dispose(); this.ball.dispose(false, true);
    this.ring.dispose();
    this.human.action = null;
    this.human.cc.setPosition(this.returnPos.add(new Vector3(0, 1, 0)));
    this.human.cc.setVelocity(Vector3.Zero());
    this.human.velocity.setAll(0);
    this.human.yaw = Math.PI / 2;
    clearPressed();
  }

  private async build(): Promise<void> {
    const scene = this.scene;
    // ball: a Havok sphere wearing the "classique" ball of Fc27
    const ball = MeshBuilder.CreateSphere('ball', { diameter: R * 2, segments: 12 }, scene);
    ball.isVisible = false;
    ball.position.set(CX, R + 0.05, CZ);
    const c = await LoadAssetContainerAsync('models/football/balls.glb', scene);
    const inst = c.instantiateModelsToScene((n) => n, false, { doNotInstantiate: true });
    const root = inst.rootNodes[0] as TransformNode;
    const keep = root.getDescendants(false).find((n: Node) => n.name === 'classique') as TransformNode | undefined;
    const skin = keep ?? root;
    skin.computeWorldMatrix(true);
    const { min, max } = skin.getHierarchyBoundingVectors(true);
    const size = Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
    const holder = new TransformNode('ballSkin', scene);
    holder.parent = ball;
    holder.scaling.setAll((R * 2) / size);
    skin.setParent(null);
    skin.position.subtractInPlace(min.add(max).scale(0.5));
    skin.parent = holder;
    if (skin !== root) root.dispose(false, false);
    skin.getChildMeshes(false).forEach((m: AbstractMesh) => { this.shadows?.addShadowCaster(m, false); m.isPickable = false; });
    this.ballAgg = new PhysicsAggregate(ball, PhysicsShapeType.SPHERE, { mass: FOOTBALL.ball.mass, restitution: 0.55, friction: 0.7, radius: R }, scene);
    this.ballAgg.body.setLinearDamping(0.32);
    this.ballAgg.body.setAngularDamping(0.6);
    this.ball = ball;

    // the human's marker
    this.ring = MeshBuilder.CreateTorus('fbRing', { diameter: 1.1, thickness: 0.07, tessellation: 32 }, scene);
    const rm = new StandardMaterial('fbRing', scene);
    rm.emissiveColor = new Color3(1, 0.85, 0.1); rm.disableLighting = true;
    this.ring.material = rm;
    this.ring.isPickable = false;

    // 9 AI players: 3 team-mates + keeper, 4 opponents + keeper
    const spots: [number, Role, number, number][] = [
      [0, 'gk', -50, 0], [0, 'def', -26, -13], [0, 'def', -26, 13], [0, 'mid', -13, 0],
      [1, 'gk', -50, 0], [1, 'def', -26, -13], [1, 'def', -26, 13], [1, 'mid', -13, 0], [1, 'att', -4, 0],
    ];
    this.ballers = await Promise.all(spots.map(async ([team, role, hx, hz]) => {
      const model = await loadCharacter(scene, this.shadows, 'models/football/footballer.glb', CLIPS);
      this.dressKit(model.meshes, team, role === 'gk');
      const b = new Baller(scene, model, this.toWorld(team, hx, hz), 100);
      b.team = team; b.role = role; b.home.set(hx, 0, hz);
      return b;
    }));
  }

  /** The white Ch38 kit takes the team colours (keepers in green). */
  private dressKit(meshes: AbstractMesh[], team: number, gk: boolean): void {
    const k = FOOTBALL.teams[team];
    const col = (hex: string) => Color3.FromHexString(hex).toLinearSpace().scale(1.35); // the texture is light grey
    for (const m of meshes) {
      const part = /Shirt/i.test(m.name) ? 'shirt' : /Shorts/i.test(m.name) ? 'shorts' : /Socks/i.test(m.name) ? 'socks' : '';
      if (!part || !m.material) continue;
      const mat = (m.material as PBRMaterial).clone(m.material.name + '-' + team + part) as PBRMaterial;
      const hex = gk ? (part === 'shirt' ? (team ? '#f2c40f' : '#18a558') : '#202020') : (k as Record<string, string>)[part];
      mat.albedoColor = col(hex);
      m.material = mat;
    }
  }

  // ------------------------------------------------------------ pitch frames

  /** Team frame (x toward the goal the team attacks) -> world. */
  private toWorld(team: number, x: number, z: number): Vector3 {
    const s = team === 0 ? 1 : -1;
    return new Vector3(CX + s * x, 0.2, CZ + s * z);
  }

  private teamX(team: number, p: Vector3): number { return (p.x - CX) * (team === 0 ? 1 : -1); }

  private goalCenter(team: number): Vector3 { // the goal this team attacks
    return new Vector3(CX + (team === 0 ? 1 : -1) * PL / 2, 0, CZ);
  }

  private teamOf(a: Actor): number { return a instanceof Baller ? a.team : 0; }
  private members(team: number): Actor[] { return [...(team === 0 ? [this.human as Actor] : []), ...this.ballers.filter((b) => b.team === team)]; }
  private keeper(team: number): Baller | undefined { return this.ballers.find((b) => b.team === team && b.role === 'gk'); }

  // ------------------------------------------------------------ match flow

  private newMatch(): void {
    this.score = [0, 0];
    this.clock = FOOTBALL.matchSeconds;
    this.kickoffTeam = 0;
    this.phase = 'intro';
    this.t = 0;
    this.showBanner(`${FOOTBALL.teams[0].name} contre ${FOOTBALL.teams[1].name}`, 5);
    play(this.sfx.roar);
    this.placeForKickoff();
  }

  private placeForKickoff(): void {
    const kt = this.kickoffTeam;
    const put = (a: Actor, p: Vector3, yaw: number) => {
      a.cc.setPosition(p.add(new Vector3(0, 1, 0)));
      a.cc.setVelocity(Vector3.Zero());
      a.velocity.setAll(0);
      a.yaw = yaw; a.action = null;
      a.syncBody();
    };
    for (const b of this.ballers) {
      let { x, z } = b.home;
      if (b.role === 'att') x = b.team === kt ? -0.6 : -10;
      put(b, this.toWorld(b.team, x, z), b.team === 0 ? Math.PI / 2 : -Math.PI / 2);
    }
    put(this.human, this.toWorld(0, kt === 0 ? -0.6 : -10, kt === 0 ? 0 : 6), Math.PI / 2);
    this.ballAgg.body.disablePreStep = false;
    this.ball.position.set(CX, R + 0.02, CZ);
    this.ballAgg.body.setLinearVelocity(Vector3.Zero());
    this.ballAgg.body.setAngularVelocity(Vector3.Zero());
    this.scene.onAfterPhysicsObservable.addOnce(() => { this.ballAgg.body.disablePreStep = true; });
    this.owner = kt === 0 ? this.human : this.ballers.find((b) => b.team === 1 && b.role === 'att')!;
    this.kickoffWait = 4;
    this.lastTeam = kt;
    this.kickCd.clear();
  }

  private showBanner(text: string, secs: number): void {
    this.ui.banner.textContent = text;
    this.ui.banner.hidden = false;
    this.bannerT = secs;
  }

  private goal(team: number): void {
    this.score[team]++;
    this.phase = 'goal';
    this.t = 0;
    this.owner = null;
    play(this.sfx.roar);
    this.showBanner(team === 0 ? 'BUT !!!' : `But des ${FOOTBALL.teams[1].name}…`, 3);
    for (const a of this.members(team)) a.startAction('Victory', { speed: 1.2, dur: 2.6 });
    this.kickoffTeam = 1 - team;
  }

  private endMatch(): void {
    this.phase = 'end';
    this.owner = null;
    play(this.sfx.whistle);
    const [a, b] = this.score;
    this.ui.endText.textContent = a > b ? `Victoire ! ${a} – ${b}` : a < b ? `Défaite… ${a} – ${b}` : `Match nul ${a} – ${b}`;
    this.ui.end.hidden = false;
    for (const m of [...this.members(0), ...this.members(1)]) {
      const won = this.teamOf(m) === 0 ? a > b : b > a;
      m.startAction(won ? 'Victory' : 'Defeat', { hold: true, speed: 1 });
    }
  }

  // ------------------------------------------------------------ ball

  private get ballPos(): Vector3 { return this.ball.position; }

  private kick(a: Actor, vel: Vector3, anim = 'Kick'): void {
    this.owner = null;
    this.kickoffWait = 0;
    this.lastTeam = this.teamOf(a);
    this.kickCd.set(a, 0.4);
    this.ballAgg.body.setLinearVelocity(vel);
    this.ballAgg.body.setAngularVelocity(Vector3.Cross(UP, vel).scale(1 / R * 0.5));
    if (anim) a.startAction(anim, { speed: anim === 'Header' ? 1.4 : 1.8, dur: 0.45 });
  }

  /** Lofted kick to a point: horizontal speed `speed`, lift so it gets there at height `h`. */
  private kickTo(a: Actor, target: Vector3, speed: number, h: number, anim = 'Kick'): void {
    const b = this.ballPos;
    const d = new Vector3(target.x - b.x, 0, target.z - b.z);
    const dist = d.length();
    if (dist < 0.01) return;
    const t = dist / speed;
    const vy = Math.max(0, (h - b.y) / t + 0.5 * -PHYSICS.gravity * t * 0.85);
    this.kick(a, d.scale(speed / dist).add(new Vector3(0, Math.min(vy, 14), 0)), anim);
  }

  private pass(a: Actor, to: Actor): void {
    const lead = to.velocity.scale(Vector3.Distance(a.feet, to.feet) / FOOTBALL.passSpeed);
    const target = to.feet.add(lead);
    const dist = Vector3.Distance(a.feet, target);
    const speed = Math.min(24, Math.max(9, dist * 0.7 + 7));
    this.kickTo(a, target, speed, dist > 28 ? 1.2 : R);
    if (to instanceof Baller) to.passCd = 0.5;
  }

  private shoot(a: Actor, power: number, aimZ = 0): void {
    const team = this.teamOf(a), g = this.goalCenter(team);
    const half = FOOTBALL.goal.width / 2 - 0.45;
    const z = Math.max(-half, Math.min(half, aimZ * half + (Math.random() - 0.5) * 2.2 * (1.2 - power)));
    const y = 0.3 + Math.random() * 1.6 * power;
    const [s0, s1] = FOOTBALL.shotSpeed;
    this.kickTo(a, new Vector3(g.x, 0, g.z + z), s0 + (s1 - s0) * power, y);
  }

  /** Best team-mate to pass to, in front of `a`'s facing direction. */
  private bestMate(a: Actor, dir: Vector3, preferHuman = false): Actor | null {
    let best: Actor | null = null, bs = -Infinity;
    for (const m of this.members(this.teamOf(a))) {
      if (m === a || (m instanceof Baller && m.role === 'gk')) continue;
      const d = m.feet.subtract(a.feet); d.y = 0;
      const dist = d.length();
      if (dist < 4 || dist > 45) continue;
      let s = Vector3.Dot(d.normalize(), dir) * 2 - dist / 30 + this.teamX(this.teamOf(a), m.feet) / 40;
      s -= this.pressure(m.feet, this.teamOf(a)) * 0.6;
      if (preferHuman && m === this.human) s += 1.2;
      if (s > bs) { bs = s; best = m; }
    }
    return best;
  }

  /** How many opponents are close to a point (0..). */
  private pressure(p: Vector3, team: number): number {
    let n = 0;
    for (const o of this.members(1 - team)) {
      const d = Math.hypot(o.feet.x - p.x, o.feet.z - p.z);
      if (d < 4) n += (4 - d) / 4;
    }
    return n;
  }

  private stepBall(dt: number): void {
    for (const [a, t] of this.kickCd) this.kickCd.set(a, t - dt);
    const b = this.ballPos, body = this.ballAgg.body;
    const v = body.getLinearVelocity();
    const o = this.owner;
    if (o) {
      const gk = o instanceof Baller && o.role === 'gk';
      // dribble: the ball is kept just in front of the feet (in the hands for a keeper)
      const f = o.forward, ov = o.velocity;
      const target = o.feet.add(f.scale(gk ? 0.35 : 0.55 + Math.hypot(ov.x, ov.z) * 0.06));
      target.y = gk ? 1.05 : R;
      const want = target.subtract(b).scale(12).add(new Vector3(ov.x, 0, ov.z));
      if (want.length() > 16) want.normalize().scaleInPlace(16);
      body.setLinearVelocity(want);
      body.setAngularVelocity(Vector3.Cross(UP, new Vector3(ov.x, 0, ov.z)).scale(1 / R));
      if (Vector3.Distance(target, b) > 2.5) this.owner = null; // lost it (blocked)
      return;
    }
    // loose ball: the closest player near it takes it
    let best: Actor | null = null, bd = 0.8;
    const speed = v.length();
    for (const a of [this.human as Actor, ...this.ballers]) {
      if ((this.kickCd.get(a) ?? 0) > 0 || a.action?.name === 'Victory') continue;
      const gk = a instanceof Baller && a.role === 'gk';
      const d = Math.hypot(a.feet.x - b.x, a.feet.z - b.z);
      const reach = gk ? 1.3 : 0.8;
      if (d < reach && d < bd + (gk ? 0.5 : 0) && b.y < (gk ? 2.3 : 0.75) && (speed < 17 || gk)) { best = a; bd = d; }
    }
    if (best) {
      if (best instanceof Baller && best.role === 'gk') {
        if (speed > 9 && Math.random() < 0.3) { this.kickCd.set(best, 0.6); best.startAction('Dive', { speed: 1.6, dur: 0.9, lockMove: true }); return; } // missed save
        if (speed > 7) best.startAction('Dive', { speed: 1.6, dur: 0.9, lockMove: true });
        best.holdT = 0;
      }
      this.owner = best;
      this.lastTeam = this.teamOf(best);
    }
  }

  private checkBall(): void {
    const b = this.ballPos;
    const lx = b.x - CX, lz = b.z - CZ;
    const G = FOOTBALL.goal;
    if (Math.abs(lx) > PL / 2 + R) {
      const team = lx > 0 ? 0 : 1; // the team attacking that goal
      if (Math.abs(lz) < G.width / 2 && b.y < G.height) return this.goal(team);
      // over the goal line: goal kick, or corner if the defenders touched it last
      const defenders = 1 - team;
      if (this.lastTeam === defenders) this.restart(team, new Vector3(CX + Math.sign(lx) * (PL / 2 - 0.6), R, CZ + Math.sign(lz || 1) * (PW / 2 - 0.6)));
      else this.restart(defenders, b.clone(), true);
      return;
    }
    if (Math.abs(lz) > PW / 2 + R) this.restart(1 - this.lastTeam, new Vector3(b.x, R, CZ + Math.sign(lz) * (PW / 2 - 0.4)));
  }

  /** Ball out: it goes to the nearest player of `team` (to the keeper for a goal kick). */
  private restart(team: number, at: Vector3, goalKick = false): void {
    if (goalKick) at = new Vector3(CX + Math.sign(at.x - CX) * (PL / 2 - 5.5), R, CZ);
    const body = this.ballAgg.body;
    body.disablePreStep = false;
    this.ball.position.copyFrom(at);
    body.setLinearVelocity(Vector3.Zero());
    body.setAngularVelocity(Vector3.Zero());
    this.scene.onAfterPhysicsObservable.addOnce(() => { body.disablePreStep = true; });
    let taker: Actor | null = goalKick ? this.keeper(team) ?? null : null;
    if (!taker) {
      let bd = Infinity;
      for (const m of this.members(team)) {
        if (m instanceof Baller && m.role === 'gk') continue;
        const d = Vector3.Distance(m.feet, at);
        if (d < bd) { bd = d; taker = m; }
      }
    }
    if (taker) {
      taker.cc.setPosition(at.add(new Vector3(0, 1, 0)));
      taker.cc.setVelocity(Vector3.Zero());
      const toC = new Vector3(CX - at.x, 0, CZ - at.z);
      taker.yaw = Math.atan2(toC.x, toC.z);
      taker.syncBody();
      this.owner = taker;
      this.lastTeam = team;
      if (taker instanceof Baller) { taker.decideT = 0.6; taker.holdT = 0; }
    }
  }

  // ------------------------------------------------------------ players

  private stepHuman(dt: number, camYaw: number): void {
    const h = this.human;
    h.tickAction(dt);
    const a = moveAxes();
    const sprint = isDown('ShiftLeft') || isDown('ShiftRight');
    const fwd = new Vector3(Math.sin(camYaw), 0, Math.cos(camYaw)), right = new Vector3(Math.cos(camYaw), 0, -Math.sin(camYaw));
    const dir = fwd.scale(a.y).add(right.scale(a.x));
    const amount = Math.min(1, dir.length());
    let wish = Vector3.Zero();
    const locked = h.action?.lockMove || h.action?.name === 'Victory' || this.phase !== 'play';
    if (amount > 0.1 && !locked) {
      dir.normalize();
      h.turnToward(Math.atan2(dir.x, dir.z), dt, 12);
      wish = dir.scale(amount * (sprint ? FOOTBALL.sprint : FOOTBALL.run) * (this.owner === h ? 0.92 : 1));
    }
    if (h.action?.name === 'Tackle') wish = h.forward.scale(6 * Math.max(0, 1 - h.action.t / 0.7));
    h.move(dt, wish, 0);
    if (!h.action) {
      const hs = Math.hypot(h.velocity.x, h.velocity.z);
      h.anim.play(hs < 0.4 ? 'Idle' : hs < 6 ? 'Jog' : 'Sprint', hs < 0.4 ? 1 : Math.max(0.8, Math.min(1.4, hs / (hs < 6 ? 4.5 : 7))));
    }
    if (this.phase !== 'play') return;

    // shoot: hold to charge (tap = soft, ~0.8 s = full power)
    const shootDown = isDown('Mouse0') || isDown('KeyE');
    if ((wasPressed('Mouse0') || wasPressed('KeyE')) && this.charge < 0) this.charge = 0;
    if (this.charge >= 0) {
      this.charge += dt;
      if (!shootDown || this.charge > 0.9) {
        const power = Math.min(1, 0.25 + this.charge / 0.8);
        this.charge = -1;
        this.humanShoot(power, a.x);
      }
    }
    this.ui.charge.parentElement!.style.visibility = this.charge >= 0 ? 'visible' : 'hidden';
    this.ui.charge.style.width = this.charge >= 0 ? `${Math.min(100, (0.25 + this.charge / 0.8) * 100)}%` : '0%';
    if (wasPressed('KeyC')) {
      if (this.owner === h) {
        const mate = this.bestMate(h, h.forward);
        if (mate) this.pass(h, mate); else this.kickTo(h, h.feet.add(h.forward.scale(18)), 13, R);
      } else if (this.owner instanceof Baller && this.owner.team === 0) {
        this.pass(this.owner, h); // "give it to me!"
      }
    }
    if (wasPressed('Space') && !h.action) {
      h.startAction('Tackle', { speed: 1.4, dur: 0.75, lockMove: true });
      const o = this.owner;
      if (o && this.teamOf(o) === 1 && Vector3.Distance(o.feet, h.feet) < 2.4 && Math.random() < 0.8) {
        this.owner = null;
        this.kickCd.set(o, 1.2);
        o.startAction('Falling', { speed: 1.5, dur: 0.8, lockMove: true });
      }
    }
  }

  private humanShoot(power: number, side: number): void {
    const h = this.human, b = this.ballPos;
    const near = Math.hypot(b.x - h.feet.x, b.z - h.feet.z);
    if (this.owner === h) {
      const g = this.goalCenter(0);
      const toGoal = new Vector3(g.x - h.feet.x, 0, g.z - h.feet.z);
      if (Vector3.Dot(toGoal.normalizeToNew(), h.forward) > 0.2 && toGoal.length() < 40) this.shoot(h, power, side);
      else this.kickTo(h, h.feet.add(h.forward.scale(10 + power * 30)), 12 + power * 14, power > 0.7 ? 2.5 : R);
    } else if (!this.owner && near < 1.4 && b.y > 1 && b.y < 2.6 && (this.kickCd.get(h) ?? 0) <= 0) {
      // header toward the goal
      const g = this.goalCenter(0);
      this.kickTo(h, Vector3.Distance(g, h.feet) < 25 ? g.add(new Vector3(0, 0, (Math.random() - 0.5) * 5)) : h.feet.add(h.forward.scale(15)), 13, 1.2, 'Header');
    } else if (!h.action) {
      h.startAction('Kick', { speed: 1.8, dur: 0.45 });
    }
  }

  private stepAI(b: Baller, dt: number): void {
    b.tickAction(dt);
    b.passCd -= dt;
    b.decideT -= dt;
    const team = b.team, ball = this.ballPos;
    const ballX = this.teamX(team, ball), ballZ = (ball.z - CZ) * (team === 0 ? 1 : -1);
    const o = this.owner;
    const weHave = !!o && this.teamOf(o) === team;
    let target: Vector3;
    let fast = false;

    if (this.phase !== 'play') {
      target = b.feet.clone();
    } else if (b.role === 'gk') {
      if (o === b) {
        // keeper with the ball: wait a little, then throw / kick it long to a team-mate
        b.holdT += dt;
        target = this.toWorld(team, -PL / 2 + 1.5, 0);
        if (b.holdT > 1.3) {
          const mate = this.bestMate(b, new Vector3(team === 0 ? 1 : -1, 0, 0), true);
          if (mate) this.pass(b, mate); else this.kickTo(b, this.toWorld(team, 0, 0), 20, 3);
        }
      } else {
        // between the ball and the middle of the goal; come out if the ball is loose and close
        const z = Math.max(-2.8, Math.min(2.8, ballZ * 0.3));
        target = this.toWorld(team, -PL / 2 + 1.2, z);
        if (!o && ballX < -PL / 2 + 14 && Math.abs(ballZ) < 12) { target = ball.clone(); fast = true; }
      }
    } else if (o === b) {
      // with the ball: dribble to the goal, pass under pressure, shoot when close
      const g = this.goalCenter(team);
      const toGoal = new Vector3(g.x - b.feet.x, 0, g.z - b.feet.z);
      const dist = toGoal.length();
      target = b.feet.add(toGoal.normalize().scale(4)).add(new Vector3(0, 0, -(b.feet.z - CZ) * 0.15));
      if (b.decideT <= 0) {
        b.decideT = 0.35 + Math.random() * 0.4;
        const press = this.pressure(b.feet.add(b.forward.scale(1.5)), team);
        if (dist < 22 && (press > 0.5 || dist < 15 || Math.random() < 0.35)) this.shoot(b, 0.55 + Math.random() * 0.4, (Math.random() - 0.5) * 1.6);
        else if (press > 0.6 || Math.random() < 0.12) {
          const mate = this.bestMate(b, b.forward, team === 0);
          if (mate) this.pass(b, mate);
        }
      }
    } else if (weHave) {
      // team-mate has it: move up into space
      const x = Math.max(-PL / 2 + 8, Math.min(PL / 2 - 8, b.home.x + 18 + ballX * 0.55));
      target = this.toWorld(team, x, b.home.z * 1.1 + ballZ * 0.25);
    } else {
      // defending: the closest outfield player goes for the ball, the others close the space
      const chaser = this.kickoffWait > 0 ? null : this.closestTo(team, ball);
      if (chaser === b) {
        target = ball.clone(); fast = true;
        if (o && Vector3.Distance(o.feet, b.feet) < 1.0 && Math.random() < dt * 0.9 && !b.action) {
          b.startAction('Tackle', { speed: 1.4, dur: 0.7, lockMove: true });
          this.owner = null;
          this.kickCd.set(o, 1);
        }
      } else {
        const x = Math.max(-PL / 2 + 4, Math.min(PL / 2 - 10, b.home.x + ballX * 0.5));
        target = this.toWorld(team, x, b.home.z * 0.8 + ballZ * 0.4);
      }
    }

    // move
    const d = target.subtract(b.feet); d.y = 0;
    const dist = d.length();
    let wish = Vector3.Zero();
    if (!b.action?.lockMove && b.action?.name !== 'Victory' && dist > 0.4) {
      const speed = (fast || o === b ? FOOTBALL.sprint * 0.9 : FOOTBALL.run * 0.85) * Math.min(1, dist / 3 + 0.3);
      wish = d.scale(speed / dist);
      b.turnToward(Math.atan2(d.x, d.z), dt, 9);
    } else if (dist <= 0.4 && this.phase === 'play') {
      const tb = ball.subtract(b.feet);
      b.turnToward(Math.atan2(tb.x, tb.z), dt, 5);
    }
    if (b.action?.name === 'Tackle') wish = b.forward.scale(5 * Math.max(0, 1 - b.action.t / 0.7));
    b.move(dt, wish, 0);
    if (!b.action) {
      const hs = Math.hypot(b.velocity.x, b.velocity.z);
      b.anim.play(hs < 0.4 ? 'Idle' : hs < 6 ? 'Jog' : 'Sprint', hs < 0.4 ? 1 : Math.max(0.8, Math.min(1.4, hs / (hs < 6 ? 4.5 : 7))));
    }
  }

  private closestTo(team: number, p: Vector3): Actor | null {
    let best: Actor | null = null, bd = Infinity;
    for (const m of this.members(team)) {
      if (m === this.human || (m instanceof Baller && m.role === 'gk')) continue;
      const d = Vector3.Distance(m.feet, p);
      if (d < bd) { bd = d; best = m; }
    }
    return best;
  }

  // ------------------------------------------------------------ loop

  /** Physics step (60 Hz). */
  step(dt: number): void {
    const camYaw = this.camYaw;
    if (!this.active) return;
    this.t += dt;
    if (this.phase === 'intro' && this.t > 6) { this.phase = 'play'; this.t = 0; play(this.sfx.whistle); this.ui.banner.hidden = true; }
    if (this.phase === 'goal' && this.t > 3.2) { this.placeForKickoff(); this.phase = 'play'; play(this.sfx.whistle); }
    if (this.phase === 'play') {
      this.kickoffWait -= dt;
      this.clock -= dt;
      if (this.clock <= 0) { this.clock = 0; this.endMatch(); }
    }
    this.stepHuman(dt, camYaw);
    for (const b of this.ballers) this.stepAI(b, dt);
    if (this.phase === 'play') { this.stepBall(dt); this.checkBall(); }
    else if (this.owner) this.stepBall(dt);
  }

  /** Each rendered frame: camera, HUD. */
  render(dt: number): void {
    this.camYaw = this.renderCam(dt);
  }

  private renderCam(dt: number): number {
    for (const b of this.ballers) b.anim.update(dt);
    const h = this.human;
    this.ring.position.set(h.feet.x, h.feet.y + 0.05, h.feet.z);
    // HUD
    const m = Math.floor(this.clock / 60), s = Math.floor(this.clock % 60);
    const text = `${FOOTBALL.teams[0].name} ${this.score[0]} – ${this.score[1]} ${FOOTBALL.teams[1].name} · ${m}:${String(s).padStart(2, '0')}`;
    if (this.ui.score.textContent !== text) this.ui.score.textContent = text;
    if (this.bannerT > 0) { this.bannerT -= dt; if (this.bannerT <= 0 && this.phase !== 'intro') this.ui.banner.hidden = true; }

    // camera
    const portrait = innerHeight > innerWidth;
    let yaw: number;
    const cam = this.cam;
    if (this.phase === 'intro') {
      // tour of the stadium
      const a = -1.2 + this.t * 0.45;
      this.camPos.set(CX + Math.sin(a) * 95, 38 - this.t * 3, CZ + Math.cos(a) * 75);
      this.camLook.set(CX, 0, CZ);
      cam.position.copyFrom(this.camPos);
      cam.setTarget(this.camLook);
      return Math.PI / 2;
    }
    const focus = Vector3.Lerp(this.ballPos, h.feet, 0.35);
    let pos: Vector3, look: Vector3;
    if (portrait) {
      // behind the player, attacking up the screen
      yaw = Math.PI / 2;
      pos = new Vector3(focus.x - 10, 9, focus.z);
      look = new Vector3(focus.x + 1.5, 0, focus.z); // the player sits mid-screen, above the buttons
    } else {
      // TV camera along the side, close to the action
      yaw = 0;
      pos = new Vector3(focus.x, 9.5, focus.z - 15);
      look = new Vector3(focus.x, 0, focus.z + 2);
    }
    const k = Math.min(1, dt * 3.5);
    this.camPos = Vector3.Lerp(this.camPos.lengthSquared() ? this.camPos : pos, pos, k);
    this.camLook = Vector3.Lerp(this.camLook.lengthSquared() ? this.camLook : look, look, k);
    cam.position.copyFrom(this.camPos);
    cam.setTarget(this.camLook);
    return yaw;
  }

  /** For tests. */
  get state() { return { phase: this.phase, score: this.score, clock: this.clock, owner: this.owner === this.human ? 'human' : this.owner ? `${this.teamOf(this.owner)}` : null, ball: this.ballPos.asArray() }; }
}
