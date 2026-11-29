// Aeroplane: a Havok body with a simple but real flight model.
// - The engine pushes along the nose (throttle lever: W raises it, S lowers it, then brakes).
// - The wings lift with the square of the speed: at the take-off speed the lift equals the weight.
// - The air resists with the square of the speed (it gives the top speed).
// - In the air the plane goes where its nose points; Space pulls the nose up, Shift pushes it down,
//   A / D bank it and a banked plane turns (it levels itself when you let go).
// - On the ground three wheels (springs, like a car) carry it; it steers with the nose wheel.
// - A hard hit on the ground or a building = crash: smoke, the engine stops.
import {
  Scene, Vector3, Quaternion, TransformNode, LoadAssetContainerAsync, ShadowGenerator, AbstractMesh, Node,
  PhysicsBody, PhysicsMotionType, PhysicsShapeContainer, PhysicsShapeBox, PhysicsEngineV2, PhysicsRaycastResult, PBRMaterial, Material,
} from '@babylonjs/core';
import { PLANES, PlaneType, NOT_CHARS, PHYSICS } from './config';
import { Vehicle, VehicleControls, makeBlocker } from './vehicle';
import { Damage } from './damage';

const UP = new Vector3(0, 1, 0);
const FWD = new Vector3(0, 0, 1);
const RIGHT = new Vector3(1, 0, 0);

export class Plane implements Vehicle {
  kind = 'plane' as const;
  name = '';
  roof = 9;
  camDistance = 18;
  size: [number, number, number] = [9, 3, 10];
  speed = 0;
  /** Throttle lever 0..1. */
  power = 0;
  crashed = false;
  grounded = 0; // wheels on the ground (0..3)
  def!: PlaneType;
  chassis!: TransformNode;
  body!: PhysicsBody;
  onCrash: (speed: number) => void = () => {};
  private blocker!: PhysicsBody;
  private prop?: TransformNode;
  private ray = new PhysicsRaycastResult();
  private lastV = 0;
  /** Dents and smoke, like the cars. */
  damage!: Damage;

  static async create(scene: Scene, shadows: ShadowGenerator | null, type: string, x: number, z: number, heading: number): Promise<Plane> {
    const p = new Plane();
    const def = PLANES[type];
    p.def = def; p.name = def.name; p.roof = def.roof;
    p.camDistance = 8 + def.length;
    const c = await LoadAssetContainerAsync(def.model, scene);
    const inst = c.instantiateModelsToScene((n) => n, false, { doNotInstantiate: true });
    const root = inst.rootNodes[0] as TransformNode;
    p.prop = root.getDescendants(false).find((n: Node) => n.name === 'prop') as TransformNode | undefined;
    if (p.prop?.rotationQuaternion) { p.prop.rotation = p.prop.rotationQuaternion.toEulerAngles(); p.prop.rotationQuaternion = null; }
    root.getChildMeshes(false).forEach((m: AbstractMesh) => {
      m.hasVertexAlpha = false;
      m.receiveShadows = true;
      shadows?.addShadowCaster(m, false);
      const mat = m.material as PBRMaterial | null;
      if (!mat) return;
      mat.backFaceCulling = false;
      if (/window/i.test(mat.name) || /window/i.test(mat.albedoTexture?.name ?? '')) { mat.alpha = 0.55; mat.transparencyMode = Material.MATERIAL_ALPHABLEND; return; }
      // the rest is solid (the models are exported as "blend", which made them see-through)
      mat.alpha = 1;
      mat.transparencyMode = Material.MATERIAL_OPAQUE;
      mat.useAlphaFromAlbedoTexture = false;
    });
    const chassis = new TransformNode('plane-' + type, scene);
    chassis.position.set(x, 0.05, z);
    chassis.rotationQuaternion = Quaternion.FromEulerAngles(0, heading, 0);
    const holder = new TransformNode('planeModel', scene);
    holder.parent = chassis;
    holder.rotation.x = -(def.pitchFix ?? 0); // the model sits level on its wheels
    root.parent = holder;
    const L = def.length, S = def.span, [fy0, fy1] = def.body;
    p.size = [S, fy1, L];
    const shapes = (): PhysicsShapeBox[] => [
      new PhysicsShapeBox(new Vector3(0, (fy0 + fy1) / 2, 0), Quaternion.Identity(), new Vector3(def.width, fy1 - fy0, L * 0.92), scene), // fuselage
      new PhysicsShapeBox(new Vector3(0, def.wingY, def.wingZ), Quaternion.Identity(), new Vector3(S * 0.96, 0.2, def.chord), scene), // wings
    ];
    const shape = new PhysicsShapeContainer(scene);
    for (const s of shapes()) { s.filterCollideMask = NOT_CHARS; shape.addChild(s); }
    shape.filterCollideMask = NOT_CHARS;
    shape.material = { friction: 0.5, restitution: 0.05 };
    const b = new PhysicsBody(chassis, PhysicsMotionType.DYNAMIC, false, scene);
    b.shape = shape;
    b.setMassProperties({ mass: def.mass, centerOfMass: new Vector3(0, (fy0 + fy1) / 2, def.wingZ) });
    b.setAngularDamping(0.6);
    b.setLinearDamping(0);
    p.chassis = chassis;
    p.body = b;
    p.blocker = makeBlocker(scene, chassis, shapes());
    p.damage = new Damage(root, chassis, (n) => n === p.prop, new Vector3(0, fy1 * 0.8, L * 0.3), L * 0.5);
    return p;
  }

  get position(): Vector3 { return this.chassis.position; }
  get seatParent(): TransformNode { return this.chassis; }
  get yaw(): number {
    const f = Vector3.TransformNormal(FWD, this.chassis.getWorldMatrix());
    return Math.atan2(f.x, f.z);
  }
  /** Speed in km/h shown on screen, and the altitude. */
  get altitude(): number { return Math.max(0, this.chassis.position.y); }

  step(dt: number, ctl: VehicleControls | null, engine: PhysicsEngineV2): void {
    const def = this.def, m = def.mass, g = -PHYSICS.gravity;
    const mtx = this.chassis.computeWorldMatrix(true);
    const fwd = Vector3.TransformNormal(FWD, mtx).normalize();
    const up = Vector3.TransformNormal(UP, mtx).normalize();
    const right = Vector3.TransformNormal(RIGHT, mtx).normalize();
    const v = this.body.getLinearVelocity().clone();
    const w = this.body.getAngularVelocity().clone();
    const com = Vector3.TransformCoordinates(new Vector3(0, (def.body[0] + def.body[1]) / 2, def.wingZ), mtx);
    const vF = Vector3.Dot(v, fwd);
    this.speed = vF;
    this.blocker.setTargetTransform(this.chassis.position, this.chassis.rotationQuaternion!);

    // bumps dent it; a big loss of speed in one step (it hit something hard) = crash
    const sp = v.length();
    this.damage.check(v);
    this.damage.update();
    if (!this.crashed && this.lastV > 22 && this.lastV - sp > 14) { this.crashed = true; this.power = 0; this.damage.value = 1; this.damage.hit(v.normalizeToNew(), 30); this.onCrash(this.lastV); }
    this.lastV = sp;

    // throttle lever and propeller
    const thr = ctl?.throttle ?? 0;
    if (!ctl || this.crashed) this.power = Math.max(0, this.power - dt * 0.5);
    else if (thr > 0.1) this.power = Math.min(1, this.power + dt * 0.6);
    else if (thr < -0.1) this.power = Math.max(0, this.power - dt * 0.8);
    if (this.prop) this.prop.rotation.z += (this.power * 50 + (this.power > 0.02 ? 8 : 0)) * dt;

    // wheels: three springs (nose / tail + two mains)
    this.grounded = 0;
    const k = (m * g) / def.gear.length / 0.15, c = 2 * 0.6 * Math.sqrt((k * m) / def.gear.length);
    for (const gp of def.gear) {
      const top = Vector3.TransformCoordinates(new Vector3(gp[0], gp[1] + 0.6, gp[2]), mtx);
      const end = top.add(up.scale(-0.8));
      engine.raycastToRef(top, end, this.ray, { collideWith: NOT_CHARS, ignoreBody: this.body } as never);
      if (!this.ray.hasHit) continue;
      const comp = 0.8 - Vector3.Distance(top, this.ray.hitPointWorld); // > 0: the wheel is pushed in
      if (comp <= 0) continue;
      this.grounded++;
      const pv = v.add(Vector3.Cross(w, this.ray.hitPointWorld.subtract(com)));
      const f = Math.max(0, k * Math.min(comp, 0.5) - c * Vector3.Dot(pv, up));
      this.body.applyImpulse(up.scale(f * dt), this.ray.hitPointWorld);
    }
    const onGround = this.grounded > 0;

    const vTO = def.takeoffKmh / 3.6, vTop = def.topSpeedKmh / 3.6;
    const fly = Math.min(1, Math.max(0, (vF - vTO * 0.5) / (vTO * 0.5)));
    // in the air the plane follows its nose (before the forces of this step, which add to it)
    if (!onGround && fly > 0) {
      const nv = Vector3.Lerp(v, fwd.scale(v.length()), Math.min(1, dt * 1.6 * fly));
      this.body.setLinearVelocity(nv.normalize().scale(v.length())); // turns the speed, keeps its size
    }

    // engine, air drag, lift
    const thrust = this.power * def.thrust;
    const dragK = def.thrust / (vTop * vTop);
    const force = fwd.scale(thrust - Math.sign(vF) * dragK * vF * vF);
    // full lift a bit under the take-off speed: once up, the plane holds in the air
    const vL = vTO * 0.7;
    const pull = ctl && !this.crashed && ctl.up ? 1 : 0; // pulling: the wings give more than the weight
    const lift = Math.min(m * g * (1 + 0.35 * pull), (m * g * vF * Math.abs(vF)) / (vL * vL)) * (this.crashed ? 0.3 : 1);
    force.addInPlace(up.scale(Math.max(0, lift)));
    if (onGround) {
      // tyres: no sliding sideways, rolling drag, brakes with S once the engine is idle
      const vS = Vector3.Dot(v, right);
      force.addInPlace(right.scale(-vS * m * 3));
      const brake = thr < -0.1 && this.power < 0.05 ? 1 : 0;
      force.addInPlace(fwd.scale(-vF * m * (0.03 + brake * 0.9)));
    }
    this.body.applyImpulse(force.scale(dt), com);

    // controls: pitch (Space up / Shift down), roll (A / D), the bank turns the plane
    const pitchIn = ctl && !this.crashed ? (ctl.up ? 1 : 0) - (ctl.down ? 1 : 0) : 0;
    const steer = ctl && !this.crashed ? ctl.steer : 0;
    const bank = Math.atan2(Vector3.Dot(right, UP), Vector3.Dot(up, UP)); // > 0: right wing up
    const ctrl = Math.min(1, Math.abs(vF) / (vTO * 0.8));
    let want: Vector3;
    if (onGround) {
      // rolling: the nose wheel steers; the nose can lift once fast enough (rotation)
      const rot = vF > vTO * 0.75 ? Math.max(0, pitchIn) * 0.6 : 0;
      want = UP.scale(steer * Math.min(1, Math.abs(vF) / 6) * 0.7 * Math.sign(vF || 1)).add(right.scale(-rot));
      want.addInPlace(fwd.scale(-bank * 2)); // keep the wings level on the ground
    } else {
      const rollRate = steer !== 0 ? -steer * 1.5 : bank * 1.2; // let go: levels itself
      // the nose goes up / down, but not too steep (else the plane stalls and falls)
      const noseUp = Math.asin(Math.max(-1, Math.min(1, fwd.y)));
      let pitchRate = (pitchIn > 0 && noseUp > 0.45) || (pitchIn < 0 && noseUp < -0.5) ? 0 : pitchIn * 0.55;
      if (pitchIn === 0) pitchRate = -noseUp * 0.5; // let go: the nose comes back level (easy to fly)
      const turn = -Math.sin(bank) * (g / Math.max(15, Math.abs(vF))) * 1.2; // a banked plane turns
      want = right.scale(-pitchRate * ctrl).add(fwd.scale(rollRate * ctrl)).add(UP.scale(turn * ctrl));
      // without lift the nose drops slowly (stall)
      if (fly < 0.3) want.addInPlace(right.scale(0.4 * (1 - fly)));
    }
    this.body.setAngularVelocity(Vector3.Lerp(w, want, Math.min(1, dt * (onGround ? 6 : 3.5))));
  }

  reset(scene: Scene): void {
    const yaw = this.yaw;
    this.body.disablePreStep = false;
    this.chassis.position.y = Math.max(this.chassis.position.y, 0) + 1;
    this.chassis.rotationQuaternion = Quaternion.FromEulerAngles(0, yaw, 0);
    this.body.setLinearVelocity(Vector3.Zero());
    this.body.setAngularVelocity(Vector3.Zero());
    this.crashed = false;
    this.damage.repair();
    this.power = 0;
    this.lastV = 0;
    scene.onAfterPhysicsObservable.addOnce(() => { this.body.disablePreStep = true; });
  }

  seat(): Vector3 {
    const s = this.def.seat;
    return new Vector3(-s[0], s[1], s[2]);
  }

  exitPoint(): Vector3 {
    return Vector3.TransformCoordinates(new Vector3(-Math.sign(this.def.seat[0] || 1) * (this.def.width / 2 + 1.2), 0.2, this.def.seat[2] - 0.5), this.chassis.getWorldMatrix());
  }
}
