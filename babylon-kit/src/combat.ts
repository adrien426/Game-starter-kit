// Combat: bullets (physics ray + capsule test on characters), melee hits,
// effects (muzzle flash, tracer, sparks, blood) and synthesized sounds.
import {
  Scene, Vector3, Color3, Color4, MeshBuilder, Mesh, StandardMaterial, ParticleSystem, DynamicTexture,
  PointLight, PhysicsRaycastResult, PhysicsEngineV2, PhysicsMotionType, PhysicsBody,
} from '@babylonjs/core';
import { COMBAT, NOT_CHARS, SETTINGS } from './config';
import type { Actor, HitKind } from './character';
import type { WoundKind } from './anatomy';

/** Bullets on vehicles: main.ts finds the vehicle from its physics body (returns true if it was one). */
/** Other things bullets can hit (sharks...): a ray test (distance or -1) and what happens. */
export const shotTargets: { ray(o: Vector3, d: Vector3, max: number): number; hit(p: Vector3, d: Vector3, damage: number, shooter: Actor | null): void }[] = [];

export const vehicleShots = { onHit: null as ((body: PhysicsBody, p: Vector3, dir: Vector3, damage: number, shooter: Actor | null) => boolean) | null };

/** What the player's last hit did (shown under the crosshair). */
export const hitInfo = { text: '', t: 99, kill: false };
function tellHit(shooter: Actor | null, target: Actor): void {
  if (!shooter?.isPlayer || !target.lastWound) return;
  const w = target.lastWound;
  hitInfo.text = w.labels.join(' · ');
  hitInfo.kill = !target.alive;
  hitInfo.t = 0;
}

export interface Damageable extends Actor {
  hit(damage: number, dir: Vector3, kind: HitKind, from: Actor | null, point?: Vector3): void;
}

export const actors: Damageable[] = [];
let scene: Scene;
const ray = new PhysicsRaycastResult();

// ---------------------------------------------------------------- noise (AI hearing)
type NoiseListener = (pos: Vector3, from: Actor | null, radius?: number) => void;
const listeners: NoiseListener[] = [];
export function onNoise(l: NoiseListener): void { listeners.push(l); }
function noise(pos: Vector3, from: Actor | null, radius?: number): void { for (const l of listeners) l(pos, from, radius); }

// ---------------------------------------------------------------- hits

/** Distance along the ray where it enters the actor's capsule, or -1. */
function rayCapsule(o: Vector3, d: Vector3, maxT: number, a: Actor): number {
  const feet = a.feet;
  const r = a.radius + 0.05;
  const p0 = feet.add(new Vector3(0, r, 0));
  const p1 = feet.add(new Vector3(0, a.height - r, 0));
  // closest points between the ray segment and the capsule axis
  const u = d.scale(maxT), v = p1.subtract(p0), w = o.subtract(p0);
  const A = Vector3.Dot(u, u), B = Vector3.Dot(u, v), C = Vector3.Dot(v, v), D = Vector3.Dot(u, w), E = Vector3.Dot(v, w);
  const den = A * C - B * B;
  let s = den > 1e-6 ? (B * E - C * D) / den : 0;
  s = Math.max(0, Math.min(1, s));
  let t = (B * s + E) / C;
  t = Math.max(0, Math.min(1, t));
  s = Math.max(0, Math.min(1, (B * t - D) / A));
  const pc = o.add(u.scale(s)), qc = p0.add(v.scale(t));
  const dist = Vector3.Distance(pc, qc);
  if (dist > r) return -1;
  return Math.max(0, s * maxT - Math.sqrt(r * r - dist * dist));
}

export interface ShotResult { point: Vector3; actor: Damageable | null; dist: number }

/** First thing on the ray: the world (physics) or a character (capsule). */
export function castShot(o: Vector3, d: Vector3, range: number, ignore: Actor | null): ShotResult {
  const engine = scene.getPhysicsEngine() as PhysicsEngineV2;
  const end = o.add(d.scale(range));
  engine.raycastToRef(o, end, ray, { collideWith: NOT_CHARS });
  let dist = ray.hasHit ? Vector3.Distance(o, ray.hitPointWorld) : range;
  let actor: Damageable | null = null;
  for (const a of actors) {
    if (a === ignore || !a.alive || !a.enabled) continue;
    if (rayCapsule(o, d, dist, a) < 0) continue; // nowhere near
    const t = a.rayBody(o, d, dist); // the body itself (skeleton)
    if (t >= 0 && t < dist) { dist = t; actor = a; }
  }
  return { point: o.add(d.scale(dist)), actor, dist };
}

/** Fires one bullet. Returns what it hit. */
/** quiet: a suppressor (a soft "pfft", almost no flash, heard only close by). */
export function fireBullet(muzzle: Vector3, target: Vector3, spread: number, range: number, damage: number, shooter: Actor | null, rifle: boolean, flame = false, quiet = false): ShotResult {
  const d = target.subtract(muzzle).normalize();
  d.x += (Math.random() - 0.5) * spread * 2;
  d.y += (Math.random() - 0.5) * spread * 2;
  d.z += (Math.random() - 0.5) * spread * 2;
  d.normalize();
  const res = castShot(muzzle, d, range, shooter);
  if (!quiet) effects.muzzle(muzzle);
  if (flame) effects.burst(Vector3.Lerp(muzzle, res.point, Math.random()), 'spark'); // a jet of fire, no bullet trail
  else effects.tracer(muzzle, res.point);
  if (quiet) sfx.shotQuiet();
  else if (!flame || Math.random() < 0.3) sfx.shot(rifle);
  noise(muzzle, shooter, quiet ? 6 : undefined);
  // an animal in the way (closer than what the ray hit)
  for (const t of shotTargets) {
    const dt = t.ray(muzzle, d, res.dist);
    if (dt >= 0 && dt < res.dist) {
      const p = muzzle.add(d.scale(dt));
      t.hit(p, d, damage, shooter);
      effects.burst(p, 'blood');
      return { point: p, actor: null, dist: dt };
    }
  }
  if (res.actor) {
    res.actor.addWound(res.point);
    res.actor.hit(res.actor.bulletHit(res.point, damage, d), d, 'bullet', shooter, res.point); // what it crossed inside the body
    tellHit(shooter, res.actor);
    effects.burst(res.point, 'blood');
  } else if (res.dist < range) {
    // push crates and cars
    const engine = scene.getPhysicsEngine() as PhysicsEngineV2;
    engine.raycastToRef(muzzle, muzzle.add(d.scale(res.dist + 0.05)), ray, { collideWith: NOT_CHARS });
    // a vehicle: holes, windows, tyres, engine, fuel tank (vehicle.ts)
    if (!(ray.hasHit && ray.body && !flame && vehicleShots.onHit?.(ray.body, ray.hitPointWorld.clone(), d, damage, shooter))) effects.burst(res.point, 'spark');
    if (ray.hasHit && ray.body && ray.body.getMotionType() === PhysicsMotionType.DYNAMIC) {
      ray.body.applyImpulse(d.scale(COMBAT.bulletImpulse), ray.hitPointWorld);
    }
  }
  return res;
}

/** Punch / kick in front of the attacker. Returns true if something was hit. */
/** only: if set, nobody else can be hit (NPCs never hit each other). */
export function meleeHit(attacker: Actor, damage: number, low: boolean, only: Actor | null = null, range = COMBAT.punchRange, kind: WoundKind | null = null, power = 1): boolean {
  const center = attacker.feet.add(new Vector3(0, low ? 0.8 : 1.3, 0)).add(attacker.forward.scale(range * 0.6));
  let touched = false;
  for (const a of actors) {
    if (a === attacker || !a.alive || !a.enabled || (only && a !== only)) continue;
    const p = a.feet;
    const dy = center.y - p.y;
    const flat = Math.hypot(center.x - p.x, center.z - p.z);
    if (dy > -0.2 && dy < a.height + 0.2 && flat < a.radius + 0.6 + (range - COMBAT.punchRange) * 0.6) {
      const dir = attacker.forward;
      let dmg = damage;
      if (kind) {
        // a sword / knife / bat: where it lands on the body (anatomy.ts)
        const parts = kind === 'blunt' ? ['Head', 'Spine2', 'Spine1', 'LeftArm', 'RightArm', 'LeftUpLeg', 'RightLeg']
          : kind === 'stab' ? ['Spine1', 'Spine', 'Spine2', 'Spine1', 'LeftArm', 'Neck']
            : ['Neck', 'Spine2', 'Spine1', 'Spine', 'LeftArm', 'RightArm', 'LeftForeArm', 'RightUpLeg'];
        const bone = parts[Math.floor(Math.random() * parts.length)];
        const p = a.bonePos(bone).add(dir.scale(-0.08));
        dmg = a.bladeHit(p, dir, kind, power, damage * 0.4);
        if (kind !== 'blunt') a.addWound(p);
      }
      a.hit(dmg, dir, 'melee', attacker);
      tellHit(attacker, a);
      effects.burst(center, damage > 25 || (kind && kind !== 'blunt') ? 'blood' : 'dust');
      touched = true;
    }
  }
  // dynamic boxes
  const engine = scene.getPhysicsEngine() as PhysicsEngineV2;
  const from = attacker.feet.add(new Vector3(0, low ? 0.6 : 1.2, 0));
  engine.raycastToRef(from, from.add(attacker.forward.scale(range)), ray, { collideWith: NOT_CHARS });
  if (ray.hasHit && ray.body && ray.body.getMotionType() === PhysicsMotionType.DYNAMIC) {
    ray.body.applyImpulse(attacker.forward.add(new Vector3(0, 0.3, 0)).scale(damage * 4), ray.hitPointWorld);
    touched = true;
  }
  if (touched) sfx.punch(damage > 25);
  else sfx.whoosh();
  return touched;
}

// ---------------------------------------------------------------- effects

const effects = {
  flash: null as PointLight | null,
  flashT: 0,
  tracers: [] as { m: Mesh; t: number }[],
  systems: {} as Record<string, ParticleSystem>,
  pools: [] as { m: Mesh; t: number; size: number; stretch: number }[],

  muzzle(p: Vector3) {
    if (!this.flash) return;
    this.flash.position.copyFrom(p);
    this.flash.intensity = 30;
    this.flashT = 0.05;
  },
  tracer(a: Vector3, b: Vector3) {
    const len = Vector3.Distance(a, b);
    if (len < 0.5) return;
    const m = MeshBuilder.CreateCylinder('tracer', { height: len, diameter: 0.025, tessellation: 4 }, scene);
    m.position = a.add(b).scale(0.5);
    m.lookAt(b);
    m.rotate(Vector3.Right(), Math.PI / 2);
    m.material = tracerMat;
    m.isPickable = false;
    this.tracers.push({ m, t: 0.06 });
  },
  burst(p: Vector3, kind: 'blood' | 'spark' | 'dust' | 'drip') {
    const ps = this.systems[kind];
    if (!ps) return;
    (ps.emitter as Vector3).copyFrom(p);
    ps.manualEmitCount = kind === 'blood' ? 24 : kind === 'drip' ? 3 : 14;
    ps.start();
  },
  bloodPool(p: Vector3) {
    const m = MeshBuilder.CreateDisc('blood', { radius: 1, tessellation: 20 }, scene);
    m.rotation.x = Math.PI / 2;
    m.position.set(p.x, p.y + 0.02, p.z);
    m.scaling.setAll(0.05);
    m.rotation.y = Math.random() * Math.PI;
    m.material = bloodMat;
    m.isPickable = false;
    // a modest stain, a bit oval
    this.pools.push({ m, t: 0, size: 0.28 + Math.random() * 0.14, stretch: 0.7 + Math.random() * 0.5 });
    if (this.pools.length > 12) this.pools.shift()!.m.dispose();
  },
  update(dt: number) {
    if (this.flash) {
      this.flashT -= dt;
      if (this.flashT <= 0) this.flash.intensity = 0;
    }
    this.tracers = this.tracers.filter((tr) => {
      tr.t -= dt;
      if (tr.t <= 0) { tr.m.dispose(); return false; }
      return true;
    });
    for (const p of this.pools) {
      p.t += dt;
      const s = Math.min(p.size, 0.05 + p.t * 0.06);
      p.m.scaling.set(s * p.stretch, s, 1);
    }
  },
};
export { effects };

let tracerMat: StandardMaterial;
let bloodMat: StandardMaterial;

function dotTexture(): DynamicTexture {
  const t = new DynamicTexture('dot', { width: 64, height: 64 }, scene, false);
  const g = t.getContext() as CanvasRenderingContext2D;
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 64, 64);
  t.hasAlpha = true;
  t.update();
  return t;
}

function makeSystem(name: string, c1: Color4, c2: Color4, size: [number, number], speed: [number, number], gravity: number, additive: boolean): ParticleSystem {
  const ps = new ParticleSystem(name, 200, scene);
  ps.particleTexture = dotTex;
  ps.emitter = Vector3.Zero();
  ps.minEmitBox = ps.maxEmitBox = Vector3.Zero();
  ps.color1 = c1; ps.color2 = c2; ps.colorDead = new Color4(c2.r, c2.g, c2.b, 0);
  ps.minSize = size[0]; ps.maxSize = size[1];
  ps.minLifeTime = 0.15; ps.maxLifeTime = 0.45;
  ps.minEmitPower = speed[0]; ps.maxEmitPower = speed[1];
  ps.direction1 = new Vector3(-1, 0.4, -1); ps.direction2 = new Vector3(1, 1.4, 1);
  ps.gravity = new Vector3(0, gravity, 0);
  ps.emitRate = 0;
  ps.targetStopDuration = 0.5;
  ps.disposeOnStop = false;
  ps.blendMode = additive ? ParticleSystem.BLENDMODE_ADD : ParticleSystem.BLENDMODE_STANDARD;
  return ps;
}
let dotTex: DynamicTexture;
/** Soft round sprite shared by the particle effects (smoke of damaged cars too). */
export const particleTexture = (): DynamicTexture => dotTex;

// ---------------------------------------------------------------- sounds (synthesized, no files)

let ctx: AudioContext | null = null;
function audio(): AudioContext | null {
  if (!ctx) { try { ctx = new AudioContext(); } catch { return null; } }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}
function noiseBuffer(a: AudioContext, dur: number): AudioBuffer {
  const b = a.createBuffer(1, Math.floor(a.sampleRate * dur), a.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 2);
  return b;
}
/** Sound on / off (pause menu). */
export const audioState = { muted: SETTINGS.get('sound', 'on') === 'off' };

function play(dur: number, freq: number, gain: number, type: BiquadFilterType = 'lowpass'): void {
  if (audioState.muted) return;
  const a = audio();
  if (!a) return;
  const src = a.createBufferSource();
  src.buffer = noiseBuffer(a, dur);
  const f = a.createBiquadFilter();
  f.type = type; f.frequency.value = freq;
  const g = a.createGain();
  g.gain.value = gain;
  src.connect(f).connect(g).connect(a.destination);
  src.start();
}
export const sfx = {
  shot: (rifle: boolean) => play(rifle ? 0.18 : 0.28, rifle ? 2600 : 1800, rifle ? 0.5 : 0.7),
  shotQuiet: () => { play(0.07, 1100, 0.22, 'bandpass'); play(0.03, 3500, 0.1, 'highpass'); },
  punch: (hard: boolean) => play(0.12, hard ? 500 : 700, 0.9),
  whoosh: () => play(0.15, 1400, 0.15, 'bandpass'),
  empty: () => play(0.04, 4000, 0.2, 'highpass'),
  reload: () => { play(0.06, 3000, 0.3, 'highpass'); setTimeout(() => play(0.06, 2500, 0.3, 'highpass'), 350); },
  hurt: () => play(0.1, 300, 0.6),
  crash: (hard: number) => { play(0.35, 380, Math.min(1, 0.4 + hard)); play(0.25, 1600, Math.min(0.6, 0.2 + hard * 0.5), 'bandpass'); },
};

// ---------------------------------------------------------------- init

export function initCombat(s: Scene): void {
  scene = s;
  tracerMat = new StandardMaterial('tracer', scene);
  tracerMat.emissiveColor = new Color3(1, 0.85, 0.5);
  tracerMat.disableLighting = true;
  bloodMat = new StandardMaterial('bloodPool', scene);
  bloodMat.diffuseColor = new Color3(0.1, 0.0, 0.0);
  bloodMat.specularColor = new Color3(0.15, 0.1, 0.1);
  bloodMat.zOffset = -2;
  const flash = new PointLight('muzzleFlash', Vector3.Zero(), scene);
  flash.diffuse = new Color3(1, 0.75, 0.4);
  flash.range = 8;
  flash.intensity = 0;
  effects.flash = flash;
  dotTex = dotTexture();
  effects.systems.blood = makeSystem('blood', new Color4(0.55, 0.02, 0.02, 1), new Color4(0.3, 0, 0, 1), [0.04, 0.12], [1, 3], -9, false);
  effects.systems.spark = makeSystem('spark', new Color4(1, 0.9, 0.5, 1), new Color4(1, 0.5, 0.1, 1), [0.03, 0.07], [2, 5], -9, true);
  effects.systems.drip = makeSystem('drip', new Color4(0.45, 0.01, 0.01, 1), new Color4(0.25, 0, 0, 1), [0.025, 0.05], [0.05, 0.3], -9, false);
  effects.systems.drip.direction1 = new Vector3(-0.2, -1, -0.2);
  effects.systems.drip.direction2 = new Vector3(0.2, -0.5, 0.2);
  effects.systems.drip.maxLifeTime = 0.8;
  effects.systems.dust = makeSystem('dust', new Color4(0.9, 0.9, 0.85, 0.6), new Color4(0.7, 0.7, 0.65, 0.3), [0.1, 0.25], [0.5, 1.5], 0, false);
  addEventListener('pointerdown', () => audio(), { once: true });
  addEventListener('keydown', () => audio(), { once: true });
}
