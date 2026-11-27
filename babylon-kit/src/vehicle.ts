// Ray-cast vehicle on a Havok rigid body: 4 suspension rays, springs, dampers,
// anti-roll bars and a tyre model (grip circle) -> cars that roll, drift and jump.
import {
  Scene, Vector3, Quaternion, TransformNode, AssetContainer, LoadAssetContainerAsync, ShadowGenerator,
  PhysicsBody, PhysicsMotionType, PhysicsShapeContainer, PhysicsShapeBox, PhysicsRaycastResult, PhysicsEngineV2,
  PBRMaterial, Color3, Material, Node, AbstractMesh,
} from '@babylonjs/core';
import { CARS, CarType, SUSPENSION, PHYSICS, NOT_CHARS, CHAR_GROUP, CAR_BLOCKER_GROUP } from './config';

const UP = new Vector3(0, 1, 0);
const FWD = new Vector3(0, 0, 1);
const RIGHT = new Vector3(1, 0, 0);
const COM = new Vector3(0, 0.42, 0); // centre of mass, chassis space
const PAINTS = ['#b3261e', '#1f4e8c', '#e0b000', '#20262e', '#e9edf0', '#0f7b6c', '#6a3d9a', '#c2560b'];
let paintIndex = 0;

const containers = new Map<string, Promise<AssetContainer>>();
function loadType(scene: Scene, file: string): Promise<AssetContainer> {
  if (!containers.has(file)) containers.set(file, LoadAssetContainerAsync(file, scene));
  return containers.get(file)!;
}

interface Wheel {
  attach: Vector3; // chassis space (Babylon)
  front: boolean;
  left: boolean;
  pivot: TransformNode; // steering + suspension (glTF space)
  spinNode: TransformNode;
  spin: number;
  compression: number;
  susp: number;
  grounded: boolean;
}

export interface CarControls { throttle: number; steer: number; handbrake: boolean }

export class Car {
  def: CarType;
  chassis: TransformNode;
  body: PhysicsBody;
  root: TransformNode;
  wheels: Wheel[] = [];
  steer = 0;
  speed = 0; // m/s, forward
  braking = false;
  private tail: PBRMaterial | null = null;
  blocker: PhysicsBody | null = null;
  private ray = new PhysicsRaycastResult();
  private v = new Vector3();
  private w = new Vector3();

  private constructor(def: CarType, chassis: TransformNode, body: PhysicsBody, root: TransformNode) {
    this.def = def;
    this.chassis = chassis;
    this.body = body;
    this.root = root;
  }

  static async create(scene: Scene, shadows: ShadowGenerator | null, type: string, x: number, z: number, heading: number): Promise<Car> {
    const def = CARS[type];
    const c = await loadType(scene, def.model);
    const inst = c.instantiateModelsToScene((n) => n, false, { doNotInstantiate: true });
    const root = inst.rootNodes[0] as TransformNode; // glTF __root__ (mirrors X)
    const chassis = new TransformNode('car-' + type, scene);
    chassis.position.set(x, 0.05, z);
    chassis.rotationQuaternion = Quaternion.FromEulerAngles(0, heading, 0);
    root.parent = chassis;

    // materials by role (names from the GTA5 project): paint, glass, lights
    const color = def.police ? '#f4f6f8' : PAINTS[paintIndex++ % PAINTS.length];
    const paint = new PBRMaterial('paint', scene);
    paint.albedoColor = Color3.FromHexString(color).toLinearSpace();
    paint.metallic = 0.6; paint.roughness = 0.32;
    paint.clearCoat.isEnabled = true; paint.clearCoat.roughness = 0.05;
    paint.backFaceCulling = false;
    const glass = new PBRMaterial('carGlass', scene);
    glass.albedoColor = new Color3(0.02, 0.03, 0.04);
    glass.metallic = 0.2; glass.roughness = 0.04; glass.alpha = 0.9; // fairly opaque: the NSX roof uses GLASS
    glass.transparencyMode = Material.MATERIAL_ALPHABLEND; glass.backFaceCulling = false;
    glass.needDepthPrePass = true; // correct sorting of the windows among themselves
    const head = new PBRMaterial('head', scene);
    head.albedoColor = Color3.White(); head.emissiveColor = new Color3(1, 0.95, 0.85);
    const tail = new PBRMaterial('tail', scene);
    tail.albedoColor = new Color3(0.4, 0, 0); tail.emissiveColor = new Color3(0.5, 0.02, 0.02);

    root.getChildMeshes(false).forEach((m: AbstractMesh) => {
      const role = (m.material?.name ?? '').toUpperCase();
      if (role === 'PAINT') m.material = paint;
      else if (role === 'GLASS') m.material = glass;
      else if (role === 'HEAD') m.material = head;
      else if (role === 'TAIL') m.material = tail;
      else if (m.material) {
        const mat = m.material as PBRMaterial;
        mat.backFaceCulling = false; // some car meshes have flipped faces
        // Many parts (interior, doors, rims, lights) are exported as "blend" with no real
        // transparency: blended, they are sorted badly and look see-through. Draw them
        // opaque, or cut out (alpha test) when the texture has holes.
        if (mat.transparencyMode === Material.MATERIAL_ALPHABLEND || mat.alpha < 1) {
          mat.alpha = 1;
          if (mat.albedoTexture) { mat.transparencyMode = Material.MATERIAL_ALPHATEST; mat.alphaCutOff = 0.1; }
          else { mat.transparencyMode = Material.MATERIAL_OPAQUE; mat.useAlphaFromAlbedoTexture = false; }
        }
      }
      m.receiveShadows = true;
      if (role !== 'GLASS') shadows?.addShadowCaster(m, false);
    });

    // physics: lower body + cabin, low centre of mass
    const [W, Hh, L] = def.size;
    const shape = new PhysicsShapeContainer(scene);
    const lowY0 = 0.25, lowY1 = Hh * 0.62;
    const boxes = (): PhysicsShapeBox[] => [
      new PhysicsShapeBox(new Vector3(0, (lowY0 + lowY1) / 2, 0), Quaternion.Identity(), new Vector3(W * 0.92, lowY1 - lowY0, L * 0.96), scene),
      new PhysicsShapeBox(new Vector3(0, (lowY1 + Hh * 0.95) / 2, -L * 0.05), Quaternion.Identity(), new Vector3(W * 0.82, Hh * 0.95 - lowY1, L * 0.5), scene),
    ];
    for (const p of boxes()) { p.filterCollideMask = NOT_CHARS; shape.addChild(p); }

    // Blocker: an invisible ANIMATED copy that follows the car and only touches the
    // characters. They cannot walk through the car, and a moving car pushes them
    // (the real body ignores them: for the physics they would be unmovable walls).
    const blockerNode = new TransformNode('carBlocker', scene);
    blockerNode.position.copyFrom(chassis.position);
    blockerNode.rotationQuaternion = chassis.rotationQuaternion!.clone();
    const blockShape = new PhysicsShapeContainer(scene);
    for (const p of boxes()) { p.filterMembershipMask = CAR_BLOCKER_GROUP; p.filterCollideMask = CHAR_GROUP; blockShape.addChild(p); }
    blockShape.filterMembershipMask = CAR_BLOCKER_GROUP;
    blockShape.filterCollideMask = CHAR_GROUP;
    const blocker = new PhysicsBody(blockerNode, PhysicsMotionType.ANIMATED, false, scene);
    blocker.shape = blockShape;
    shape.material = { friction: 0.3, restitution: 0.1 };
    // the car goes through the characters' capsules: hitting people is handled in main.ts
    shape.filterCollideMask = NOT_CHARS;
    const body = new PhysicsBody(chassis, PhysicsMotionType.DYNAMIC, false, scene);
    body.shape = shape;
    const hy = Hh * 0.7;
    body.setMassProperties({
      mass: def.mass,
      centerOfMass: COM,
      // Havok wants the inertia PER KILOGRAM (it multiplies by the mass itself)
      inertia: new Vector3((hy * hy + L * L) / 12, (W * W + L * L) / 12, (W * W + hy * hy) / 12),
      inertiaOrientation: Quaternion.Identity(),
    });
    body.setLinearDamping(0.02);
    body.setAngularDamping(0.4);

    const car = new Car(def, chassis, body, root);
    car.tail = tail;
    car.blocker = blocker;

    // wheels: the glb has one "wheel" node, cloned on the 4 corners
    const src = root.getDescendants(false).find((n: Node) => n.name === 'wheel') as TransformNode | undefined;
    const attachY = def.wheelY + SUSPENSION.rest - SUSPENSION.sag;
    for (const gz of [def.wheelZ, -def.wheelZ]) {
      for (const gx of [def.wheelX, -def.wheelX]) {
        const pivot = new TransformNode('wheelPivot', scene);
        pivot.parent = root; // glTF space
        pivot.position.set(gx, def.wheelY, gz);
        const spinNode = new TransformNode('wheelSpin', scene);
        spinNode.parent = pivot;
        if (src) {
          const flip = new TransformNode('wheelFlip', scene);
          flip.parent = spinNode;
          if (gx < 0) flip.rotation.y = Math.PI; // rim facing outward
          const wm = car.wheels.length === 3 ? src : (src.clone('wheel', flip) as TransformNode);
          wm.parent = flip;
          wm.position.setAll(0);
          wm.getChildMeshes(false).concat(wm instanceof AbstractMesh ? [wm] : []).forEach((x: AbstractMesh) => shadows?.addShadowCaster(x, false));
        }
        car.wheels.push({
          attach: new Vector3(-gx, attachY, gz), // glTF X is mirrored in Babylon
          front: gz > 0, left: -gx < 0, pivot, spinNode, spin: 0, compression: 0, susp: SUSPENSION.rest - SUSPENSION.sag, grounded: false,
        });
      }
    }
    return car;
  }

  get position(): Vector3 { return this.chassis.position; }

  get yaw(): number {
    const f = Vector3.TransformNormal(FWD, this.chassis.getWorldMatrix());
    return Math.atan2(f.x, f.z);
  }

  /** One physics step. ctl = null: parked (hand brake on). */
  step(dt: number, ctl: CarControls | null, engine: PhysicsEngineV2): void {
    const def = this.def, S = SUSPENSION;
    const mtx = this.chassis.computeWorldMatrix(true);
    const up = Vector3.TransformNormal(UP, mtx).normalize();
    const fwd = Vector3.TransformNormal(FWD, mtx).normalize();
    const right = Vector3.TransformNormal(RIGHT, mtx).normalize();
    this.body.getLinearVelocityToRef(this.v);
    this.body.getAngularVelocityToRef(this.w);
    const com = Vector3.TransformCoordinates(COM, mtx);
    const v = this.v, speed = Vector3.Dot(v, fwd);
    this.speed = speed;

    const throttle = ctl?.throttle ?? 0;
    const steerTarget = (ctl?.steer ?? 0) * S.maxSteer / (1 + Math.abs(speed) / 16);
    this.steer += Math.sign(steerTarget - this.steer) * Math.min(Math.abs(steerTarget - this.steer), dt * S.steerSpeed);

    const g = -PHYSICS.gravity;
    const k = (def.mass * g) / 4 / S.sag; // spring rate: S.sag of compression at rest
    const c = 2 * S.damping * Math.sqrt((k * def.mass) / 4);
    const maxLen = S.rest + def.wheelRadius;
    const top = def.topSpeedKmh / 3.6;
    const forwardBrake = (throttle < 0 && speed > 0.8) || (throttle > 0 && speed < -0.8);
    this.braking = forwardBrake || !!ctl?.handbrake;

    // pass 1: suspension rays
    const hits: { point: Vector3; normal: Vector3; load: number }[] = [];
    for (const wh of this.wheels) {
      const a = Vector3.TransformCoordinates(wh.attach, mtx);
      engine.raycastToRef(a, a.subtract(up.scale(maxLen)), this.ray, { ignoreBody: this.body, collideWith: NOT_CHARS });
      if (this.ray.hasHit) {
        const dist = Vector3.Distance(a, this.ray.hitPointWorld);
        wh.compression = maxLen - dist;
        wh.susp = dist - def.wheelRadius;
        wh.grounded = true;
        hits.push({ point: this.ray.hitPointWorld.clone(), normal: this.ray.hitNormalWorld.clone(), load: 0 });
      } else {
        wh.compression = 0;
        wh.susp = S.rest;
        wh.grounded = false;
        hits.push({ point: a, normal: up, load: 0 });
      }
    }
    // pass 2: forces
    this.wheels.forEach((wh, i) => {
      if (!wh.grounded) { wh.spin += (throttle * 20) * dt; return; }
      const h = hits[i];
      const r = h.point.subtract(com);
      const pv = v.add(Vector3.Cross(this.w, r)); // velocity of the contact point
      let fs = k * wh.compression - c * Vector3.Dot(pv, up);
      // anti-roll bar: the other wheel of the same axle
      const other = this.wheels[i ^ 1];
      fs += (wh.compression - other.compression) * k * S.antiRoll;
      fs = Math.max(0, fs);
      h.load = fs;

      // tyre axes on the ground plane
      let wf = fwd;
      if (wh.front) {
        const q = Quaternion.RotationAxis(up, this.steer);
        wf = fwd.applyRotationQuaternion(q);
      }
      wf = wf.subtract(h.normal.scale(Vector3.Dot(wf, h.normal))).normalize();
      const ws = Vector3.Cross(h.normal, wf).normalize();
      const vF = Vector3.Dot(pv, wf), vS = Vector3.Dot(pv, ws);
      const rear = !wh.front;
      const handbrake = !!ctl?.handbrake && rear;
      const grip = def.grip * (handbrake ? 0.35 : 1);
      const maxF = grip * fs;
      const mQ = def.mass / 4;

      // lateral: tyre force grows with the slip angle, up to the grip limit at ~7 deg
      const slip = Math.atan2(vS, Math.max(Math.abs(vF), 3));
      let fLat = -Math.max(-1, Math.min(1, slip / S.peakSlip)) * maxF;
      // longitudinal
      let fLong = -vF * 20; // rolling resistance
      if (!ctl) fLong = (-vF * mQ * 0.9) / dt; // parked
      else if (handbrake) fLong = (-Math.sign(vF) * S.brakeForce) / 2;
      else if (forwardBrake) fLong = (-Math.sign(vF) * S.brakeForce * Math.abs(throttle)) / 4;
      else if (throttle !== 0) {
        const share = wh.front ? 0.35 : 0.65; // all-wheel drive, more to the rear
        const limit = throttle > 0 ? Math.max(0, 1 - speed / top) : Math.max(0, 1 + speed / 12);
        fLong += throttle * def.engineForce * (throttle > 0 ? 1 : 0.5) * share * 0.5 * limit;
      }
      if (Math.abs(fLong) > Math.abs(vF * mQ / dt) && (forwardBrake || handbrake || !ctl)) fLong = -vF * mQ / dt; // brakes stop, never push back
      // friction circle
      const tot = Math.hypot(fLat, fLong);
      if (tot > maxF && tot > 0) { fLat *= maxF / tot; fLong *= maxF / tot; }

      const impulse = up.scale(fs * dt);
      this.body.applyImpulse(impulse, h.point);
      // tyre forces applied near the centre-of-mass height (less body roll)
      const fp = h.point.add(up.scale(Vector3.Dot(com.subtract(h.point), up) * 0.6));
      this.body.applyImpulse(ws.scale(fLat * dt).add(wf.scale(fLong * dt)), fp);

      wh.spin += (vF / def.wheelRadius) * dt;
    });

    // air drag + a little downforce
    const sp = v.length();
    if (sp > 0.1) this.body.applyImpulse(v.scale(-S.dragCoef * sp * dt), com);
    if (hits.some((_, i) => this.wheels[i].grounded)) this.body.applyImpulse(up.scale(-0.8 * sp * sp * dt), com);

    // visuals: suspension, steering (mirrored glTF space), rolling
    for (const wh of this.wheels) {
      wh.pivot.position.y = wh.attach.y - wh.susp;
      wh.pivot.rotation.y = wh.front ? -this.steer : 0;
      wh.spinNode.rotation.x = wh.spin;
    }
    if (this.tail) this.tail.emissiveColor.set(this.braking ? 2.5 : 0.5, 0.02, 0.02);
    // the character blocker follows the car (it moves with a velocity: it pushes)
    this.blocker?.setTargetTransform(this.chassis.position, this.chassis.rotationQuaternion!);
  }

  /** Put the car back on its wheels, same place, same heading. */
  reset(scene: Scene): void {
    const yaw = this.yaw;
    this.body.disablePreStep = false;
    this.chassis.position.y += 1.2;
    this.chassis.rotationQuaternion = Quaternion.FromEulerAngles(0, yaw, 0);
    this.body.setLinearVelocity(Vector3.Zero());
    this.body.setAngularVelocity(Vector3.Zero());
    scene.onAfterPhysicsObservable.addOnce(() => { this.body.disablePreStep = true; });
  }

  /** Seat of the driver, in chassis space (Babylon). */
  seat(): Vector3 {
    const s = this.def.seat;
    return new Vector3(-s[0], s[1], s[2]);
  }

  /** Where the driver stands after getting out (driver side), world. */
  exitPoint(): Vector3 {
    const side = Math.sign(-this.def.seat[0]) || -1;
    const local = new Vector3(side * (this.def.size[0] / 2 + 0.7), 0.1, this.def.seat[2]);
    return Vector3.TransformCoordinates(local, this.chassis.getWorldMatrix());
  }
}
