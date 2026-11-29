// The police and the wanted stars (like GTA).
// - Hurting someone: at least 1 star. Killing: one more. Attacking a police officer: at least 2.
// - Each star sends a police car (siren on) that drives to you; near you two officers get out.
//   1 star: they come to ARREST you (no shooting; stay still next to them and you are arrested,
//   taken to the station, stars gone). 2 stars and more: they shoot, better and better.
// - Get far from every police unit and stay away: the stars go away one by one.
import { Scene, Vector3 } from '@babylonjs/core';
import { POLICE } from './config';
import { Car } from './vehicle';
import { Npc, npcPolice } from './npc';
import type { Player } from './player';
import type { Actor } from './character';

interface Unit { car: Car; cops: Npc[]; phase: 'drive' | 'foot'; t: number; stuck: number; last: Vector3 }

export class Police {
  wanted = 0;
  private calm = 0;
  private units: Unit[] = [];
  private spawnT = 0;
  private time = 0;
  onArrested: () => void = () => {};
  onChange: (stars: number) => void = () => {};

  constructor(private scene: Scene, private cars: Car[], private cops: Npc[], private player: Player, private driving: () => unknown) {
    for (const c of cops) c.offDuty();
    npcPolice.onAttacked = (victim, from, killed) => this.attacked(victim, from, killed);
    npcPolice.onArrest = () => this.arrest();
  }

  /** Someone was hurt: crimes of the player raise the stars. */
  private attacked(victim: Npc, from: Actor | null, killed: boolean): void {
    if (from !== this.player || victim.sport) return; // the boxing ring is no crime
    const cop = victim.role === 'cop';
    let w = Math.max(this.wanted, cop ? 2 : 1);
    if (killed) w = Math.max(w, this.wanted + 1);
    this.set(Math.min(5, w));
  }

  private set(w: number): void {
    if (w === this.wanted) { this.calm = 0; return; }
    this.wanted = w;
    npcPolice.wanted = w;
    this.calm = 0;
    // 2 stars and more: the officers on foot stop arresting and start shooting
    for (const u of this.units) for (const c of u.cops) if (c.state === 'arrest' && w >= 2) c.fight(this.player);
    this.onChange(w);
  }

  private arrest(): void {
    this.endAll();
    this.set(0);
    this.onArrested();
  }

  /** Back to the station, everyone. */
  private endAll(): void {
    for (const u of this.units) {
      for (const c of u.cops) c.offDuty();
      u.car.ai = null; u.car.siren(false);
      const slot = POLICE.station.cars[this.cars.indexOf(u.car) % POLICE.station.cars.length];
      u.car.teleport(slot[0], slot[1], slot[2]);
    }
    this.units = [];
  }

  /** A point on a road about 70 m from the player, to start a police car from. */
  private spawnPoint(): [number, number, number] {
    const p = this.player.position;
    const cands: [number, number, number][] = [];
    for (const s of [-1, 1]) {
      for (const d of [70, 55, 90]) {
        cands.push([p.x + s * d, -3 * s, s > 0 ? -Math.PI / 2 : Math.PI / 2]); // on the east-west avenue
        cands.push([3 * s, p.z + s * d, s > 0 ? Math.PI : 0]); // on the north-south avenue
      }
    }
    const ok = cands.filter(([x, z]) => x > -290 && x < 100 && Math.abs(z) < 290 && Math.hypot(x - p.x, z - p.z) > 40);
    return ok[Math.floor(Math.random() * ok.length)] ?? [p.x + 60, 3, -Math.PI / 2];
  }

  step(dt: number): void {
    this.time += dt;
    const pl = this.player;
    if (!pl.alive && this.wanted > 0) { this.endAll(); this.set(0); }
    // flashing lights
    for (const u of this.units) u.car.siren(true, this.time);
    if (this.wanted === 0) { if (this.units.length) this.endAll(); return; }

    // send units: one per star (4 at most)
    this.spawnT -= dt;
    const want = Math.min(4, this.wanted, this.cars.length);
    if (this.units.length < want && this.spawnT <= 0) {
      const car = this.cars.find((c) => !this.units.some((u) => u.car === c) && !c.wrecked && c !== this.driving());
      const busy = new Set(this.units.flatMap((u) => u.cops));
      const cops = this.cops.filter((c) => c.state === 'off' && !busy.has(c)).slice(0, 2);
      if (car && cops.length) {
        const [x, z, h] = this.spawnPoint();
        car.teleport(x, z, h);
        this.units.push({ car, cops, phase: 'drive', t: 0, stuck: 0, last: new Vector3(x, 0, z) });
      }
      this.spawnT = 4;
    }

    const target = pl.position;
    let near = false;
    for (const u of this.units) {
      u.t += dt;
      const cp = u.car.position;
      const dist = Math.hypot(target.x - cp.x, target.z - cp.z);
      if (dist < 70) near = true;
      if (u.phase === 'drive') {
        // the computer drives: toward the player, slower when close, stop near him
        const to = Math.atan2(target.x - cp.x, target.z - cp.z);
        let da = to - u.car.yaw; da = Math.atan2(Math.sin(da), Math.cos(da));
        const close = dist < 14;
        // wanted speed: fast when far, slowing down to stop ~12 m from the player
        const vWant = Math.max(0, Math.min(22, (dist - 12) * 0.55));
        const behind = Math.abs(da) > 1.6; // the player is behind: reverse while turning
        const throttle = behind ? -0.6 : u.car.speed < vWant ? 1 : u.car.speed > vWant + 1 ? -1 : 0;
        u.car.ai = { throttle, steer: Math.max(-1, Math.min(1, da * 2)) * (behind ? -1 : 1), handbrake: close && Math.abs(u.car.speed) < 2, up: false, down: false };
        // stuck against something: reverse a little
        if (u.t > 3 && Vector3.Distance(cp, u.last) < 1.5 * dt * 60 * 0.02) u.stuck += dt; else u.stuck = Math.max(0, u.stuck - dt);
        u.last.copyFrom(cp);
        if (u.stuck > 2) u.car.ai.throttle = -1;
        if (u.stuck > 3.5) u.stuck = 0;
        if ((close && Math.abs(u.car.speed) < 3) || u.t > 30) {
          // out of the car
          u.phase = 'foot';
          u.car.ai = { throttle: 0, steer: 0, handbrake: true, up: false, down: false };
          const m = u.car.chassis.computeWorldMatrix(true);
          u.cops.forEach((c, i) => c.onDuty(Vector3.TransformCoordinates(new Vector3(i ? -1.6 : 1.6, 0, 0.3), m), pl));
        }
      } else if (u.cops.every((c) => c.state === 'off' || !c.alive)) {
        // both officers down: the unit is done, another one will come
        u.car.ai = null; u.car.siren(false);
        this.units.splice(this.units.indexOf(u), 1);
        break;
      } else {
        for (const c of u.cops) if (c.alive && c.state !== 'off' && Vector3.Distance(c.feet, target) < 70) near = true;
      }
    }
    // far from every unit long enough: one star less
    this.calm = near ? 0 : this.calm + dt;
    if (this.calm > POLICE.escapeTime) { this.calm = 0; this.set(this.wanted - 1); }
  }
}
