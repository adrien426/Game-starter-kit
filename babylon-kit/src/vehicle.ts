// Ray-cast vehicle on a Havok rigid body: 4 suspension rays, springs, dampers,
// anti-roll bars and a tyre model (grip circle) -> cars that roll, drift and jump.
import {
  Scene, Vector3, Quaternion, TransformNode, AssetContainer, LoadAssetContainerAsync, ShadowGenerator,
  PhysicsBody, PhysicsMotionType, PhysicsShapeContainer, PhysicsShapeBox, PhysicsRaycastResult, PhysicsEngineV2,
  PBRMaterial, Color3, Color4, Material, Node, AbstractMesh, MeshBuilder, Mesh, Matrix, VertexBuffer, VertexData, ParticleSystem, PointLight,
} from '@babylonjs/core';
import { sfx, effects, particleTexture } from './combat';
import { bulletHole, pickVehicle, makeFire, explosion } from './damage';
import { CARS, CarType, SUSPENSION, PHYSICS, NOT_CHARS, CHAR_GROUP, CAR_BLOCKER_GROUP, WATER, NITRO } from './config';
import type { PhysicsShape } from '@babylonjs/core';

/** What the player can drive: cars, the motorbike, the helicopter, the boat. */
export interface VehicleControls { throttle: number; steer: number; handbrake: boolean; up: boolean; down: boolean; boost?: boolean }
export interface Vehicle {
  kind: 'car' | 'bike' | 'heli' | 'boat' | 'plane';
  name: string;
  riderPose?: string; // animation of the driver (default: seated)
  size: [number, number, number]; // width, height, length
  roof: number; // the driver's head stays under it
  camDistance: number;
  chassis: TransformNode;
  seatParent: TransformNode;
  body: PhysicsBody;
  speed: number; // m/s, forward
  readonly position: Vector3;
  readonly yaw: number;
  seat(): Vector3;
  exitPoint(): Vector3;
  step(dt: number, ctl: VehicleControls | null, engine: PhysicsEngineV2): void;
  reset(scene: Scene): void;
}

/**
 * Invisible ANIMATED copy of a vehicle's shapes that follows it and only touches the
 * characters: nobody walks through it, and when it moves it pushes them (the real
 * body ignores the characters: for the physics they would be unmovable walls).
 */
export function makeBlocker(scene: Scene, chassis: TransformNode, shapes: PhysicsShape[]): PhysicsBody {
  const node = new TransformNode('blocker', scene);
  node.position.copyFrom(chassis.position);
  node.rotationQuaternion = (chassis.rotationQuaternion ?? Quaternion.Identity()).clone();
  const c = new PhysicsShapeContainer(scene);
  for (const p of shapes) { p.filterMembershipMask = CAR_BLOCKER_GROUP; p.filterCollideMask = CHAR_GROUP; c.addChild(p); }
  c.filterMembershipMask = CAR_BLOCKER_GROUP;
  c.filterCollideMask = CHAR_GROUP;
  const b = new PhysicsBody(node, PhysicsMotionType.ANIMATED, false, scene);
  b.shape = c;
  return b;
}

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
  flat?: boolean; // tyre shot: it rolls on the rim
}

export class Car implements Vehicle {
  get riderPose(): string { return this.def.rider === 'standing' ? 'Idle' : 'SeatedIdle'; }
  nitro = 1; // tank, 0..1
  boosting = false;
  /** 0 = new, 1 = wreck: less power, smoke. Crashes add to it, the garage repairs it. */
  damage = 0;
  prevV = new Vector3(); // velocity at the last step (crash detection)
  private skipImpact = 2;
  private dentable: { m: Mesh; pos: Float32Array; nrm: Float32Array | null }[] | null = null;
  private smoke: ParticleSystem | null = null;
  private smokeAt = new Vector3();
  def: CarType;
  kind: 'car' | 'bike';
  name: string;
  size: [number, number, number];
  roof: number;
  camDistance: number;
  lean!: TransformNode; // bike: leans in turns (the rider too)
  lean_ = 0;
  bikeWheels: { f?: TransformNode; r?: TransformNode } = {};
  crank?: TransformNode; // bicycle: pedals, turn with the rear wheel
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
    this.kind = def.bike ? 'bike' : 'car';
    this.name = def.name;
    this.size = def.size;
    this.roof = def.roof;
    this.camDistance = def.bike ? 5.5 : 7.5;
    this.chassis = chassis;
    this.body = body;
    this.root = root;
  }

  static async create(scene: Scene, shadows: ShadowGenerator | null, type: string, x: number, z: number, heading: number): Promise<Car> {
    const def = CARS[type];
    const c = await loadType(scene, def.model);
    const inst = c.instantiateModelsToScene((n) => n, false, { doNotInstantiate: true });
    const root = inst.rootNodes[0] as TransformNode; // glTF __root__ (mirrors X)
    if (def.mergeParts) {
      // a model made of dozens of small parts: one mesh per group (body, wheelF, wheelR)
      root.computeWorldMatrix(true);
      for (const g of root.getChildren() as TransformNode[]) {
        const parts = g.getChildMeshes(false).filter((m): m is Mesh => m instanceof Mesh && m.getTotalVertices() > 0);
        if (parts.length < 2) continue;
        const merged = Mesh.MergeMeshes(parts, true, true, undefined, false, true);
        if (merged) { merged.name = g.name + '-merged'; merged.setParent(g); }
      }
    }
    const chassis = new TransformNode('car-' + type, scene);
    chassis.position.set(x, 0.05, z);
    chassis.rotationQuaternion = Quaternion.FromEulerAngles(0, heading, 0);
    const lean = new TransformNode('lean', scene);
    lean.parent = chassis;
    root.parent = lean;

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
      m.hasVertexAlpha = false; // the vertex colours carry a near-zero alpha: windows were invisible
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

    // the NSX model has no roof between its windows, and its cabin floor uses the
    // grey underbody texture (it looked like the road): add the missing pieces
    const patch = (name: string, part: [number, number, number, number] | undefined, mat: Material, t: number) => {
      if (!part) return;
      const [y, z0, z1, w] = part;
      const b = MeshBuilder.CreateBox(name, { width: w, height: t, depth: z1 - z0 }, scene);
      b.position.set(0, y, (z0 + z1) / 2);
      b.material = mat; b.parent = lean; b.isPickable = false;
      b.receiveShadows = true; shadows?.addShadowCaster(b, false);
    };
    const cabin = new PBRMaterial('cabinFloor', scene);
    cabin.albedoColor = new Color3(0.03, 0.03, 0.035); cabin.roughness = 0.9; cabin.metallic = 0;
    const roofMat = new PBRMaterial('roofPanel', scene); // black glossy roof, like the real car
    roofMat.albedoColor = new Color3(0.012, 0.012, 0.014); roofMat.metallic = 0.3; roofMat.roughness = 0.18;
    roofMat.clearCoat.isEnabled = true;
    patch('roofPanel', def.roofPanel, roofMat, 0.04);
    patch('cabinFloor', def.cabinFloor, cabin, 0.05);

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
    const blocker = makeBlocker(scene, chassis, boxes());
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
    car.lean = lean;
    if (def.bike) {
      const find = (n: string) => root.getDescendants(false).find((x: Node) => x.name === n) as TransformNode | undefined;
      car.bikeWheels = { f: find('wheelF'), r: find('wheelR') };
      car.crank = find('crank');
      // the glTF loader drives nodes by quaternion: drop it so .rotation (spin) is used
      for (const n of [car.bikeWheels.f, car.bikeWheels.r, car.crank]) {
        if (n?.rotationQuaternion) { n.rotation = n.rotationQuaternion.toEulerAngles(); n.rotationQuaternion = null; }
      }
    }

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
  step(dt: number, ctl: VehicleControls | null, engine: PhysicsEngineV2): void {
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

    const throttle = this.wrecked ? 0 : ctl?.throttle ?? 0; // burnt out: the engine is dead
    const steerTarget = (ctl?.steer ?? 0) * S.maxSteer / (1 + Math.abs(speed) / 16);
    this.steer += Math.sign(steerTarget - this.steer) * Math.min(Math.abs(steerTarget - this.steer), dt * S.steerSpeed);

    const g = -PHYSICS.gravity;
    const k = (def.mass * g) / 4 / S.sag; // spring rate: S.sag of compression at rest
    const c = 2 * S.damping * Math.sqrt((k * def.mass) / 4);
    const maxLen = S.rest + def.wheelRadius;
    // nitro: burns while held with the throttle on, refills slowly
    this.boosting = !def.noNitro && !!ctl?.boost && throttle > 0 && this.nitro > 0.02;
    this.nitro = Math.max(0, Math.min(1, this.nitro + (this.boosting ? -NITRO.burn : NITRO.refill) * dt));
    const top = def.topSpeedKmh / 3.6 * (this.boosting ? NITRO.topSpeed : 1) * (1 - 0.4 * this.damage);
    this.detectImpact(mtx, up);
    const forwardBrake = (throttle < 0 && speed > 0.8) || (throttle > 0 && speed < -0.8);
    this.braking = forwardBrake || !!ctl?.handbrake;

    // pass 1: suspension rays
    const hits: { point: Vector3; normal: Vector3; load: number }[] = [];
    for (const wh of this.wheels) {
      const a = Vector3.TransformCoordinates(wh.attach, mtx);
      const wr = def.wheelRadius * (wh.flat ? 0.62 : 1); // a flat tyre: the car sits lower on that corner
      const ml = S.rest + wr;
      engine.raycastToRef(a, a.subtract(up.scale(ml)), this.ray, { ignoreBody: this.body, collideWith: NOT_CHARS });
      if (this.ray.hasHit) {
        const dist = Vector3.Distance(a, this.ray.hitPointWorld);
        wh.compression = ml - dist;
        wh.susp = dist - wr;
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
      const grip = def.grip * (handbrake ? 0.35 : 1) * (wh.flat ? 0.5 : 1);
      const maxF = grip * fs;
      const mQ = def.mass / 4;

      // lateral: tyre force grows with the slip angle, up to the grip limit at ~7 deg
      const slip = Math.atan2(vS, Math.max(Math.abs(vF), 3));
      let fLat = -Math.max(-1, Math.min(1, slip / S.peakSlip)) * maxF;
      // longitudinal
      let fLong = -vF * (wh.flat ? 260 : 20); // rolling resistance (much more on a flat tyre)
      if (!ctl && Math.abs(speed) > 1.5) fLong = -vF * 60; // driver jumped out: it rolls on and slows down
      else if (!ctl) fLong = (-vF * mQ * 0.9) / dt; // parked
      else if (handbrake) fLong = (-Math.sign(vF) * S.brakeForce) / 2;
      else if (forwardBrake) fLong = (-Math.sign(vF) * S.brakeForce * Math.abs(throttle)) / 4;
      else if (throttle !== 0) {
        const share = wh.front ? 0.35 : 0.65; // all-wheel drive, more to the rear
        const limit = throttle > 0 ? Math.max(0, 1 - speed / top) : Math.max(0, 1 + speed / 12);
        fLong += throttle * def.engineForce * (throttle > 0 ? (this.boosting ? NITRO.force : 1) : 0.5) * share * 0.5 * limit * (1 - 0.6 * this.damage);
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

    // under water: heavy drag, the engine drowns
    const sub = WATER.level - this.chassis.position.y;
    this.body.setLinearDamping(sub > 0.3 ? 1.5 : 0.02);

    if (def.bike) this.bikeStep(dt, fwd, right);

    // visuals: suspension, steering (mirrored glTF space), rolling
    for (const wh of this.wheels) {
      wh.pivot.position.y = wh.attach.y - wh.susp;
      wh.pivot.rotation.y = wh.front ? -this.steer : 0;
      wh.spinNode.rotation.x = wh.spin;
    }
    if (this.tail) this.tail.emissiveColor.set(this.braking ? 2.5 : 0.5, 0.02, 0.02);
    if (this.smoke) {
      const [, Hh, L] = def.size;
      Vector3.TransformCoordinatesFromFloatsToRef(0, Hh * 0.75, L * 0.3, mtx, this.smokeAt);
      (this.smoke.emitter as Vector3).copyFrom(this.smokeAt);
    }
    // the character blocker follows the car (it moves with a velocity: it pushes)
    this.blocker?.setTargetTransform(this.chassis.position, this.chassis.rotationQuaternion!);
  }

  /**
   * Motorbike: the physics body stays upright (roll corrected every step), only the
   * model leans into the turn, like a rider would.
   */
  private bikeStep(dt: number, fwd: Vector3, right: Vector3): void {
    const w = this.body.getAngularVelocity();
    const roll = Math.asin(Math.max(-1, Math.min(1, Vector3.Dot(right, UP))));
    const rollRate = Vector3.Dot(w, fwd);
    const pitchRate = Vector3.Dot(w, right);
    // upright: cancel the roll, calm down wheelies / nose dives
    w.addInPlace(fwd.scale((-roll * 10 - rollRate) * Math.min(1, dt * 12)));
    w.addInPlace(right.scale(-pitchRate * Math.min(1, dt * 3)));
    this.body.setAngularVelocity(w);
    // visual lean toward the inside of the turn
    const target = -this.steer * Math.min(1, Math.abs(this.speed) / 8) * 1.4;
    this.lean_ += (Math.max(-0.7, Math.min(0.7, target)) - this.lean_) * Math.min(1, dt * 5);
    this.lean.rotation.z = this.lean_;
    const { f, r } = this.bikeWheels;
    if (f) { f.rotation.x = this.wheels[0].spin; f.rotation.y = -this.steer; }
    if (r) r.rotation.x = this.wheels[2].spin;
    if (this.crank) this.crank.rotation.x = this.wheels[2].spin * 0.45; // gear: the pedals turn slower than the wheel
  }

  get seatParent(): TransformNode { return this.lean; }

  // ------------------------------------------------------------ damage

  /** A sudden loss of horizontal speed = a crash (wall, pole, other car). */
  private detectImpact(mtx: Matrix, up: Vector3): void {
    const v = this.v;
    const dv = this.prevV.subtract(v);
    dv.subtractInPlace(up.scale(Vector3.Dot(dv, up))); // landings do not count
    this.prevV.copyFrom(v);
    if (this.skipImpact > 0) { this.skipImpact--; return; }
    const hard = dv.length();
    if (hard < 4) return;
    this.impact(dv.normalize(), hard, mtx);
  }

  /** dir: toward the obstacle (world), hard: speed lost in m/s. */
  /** Called on every crash (the driver gets hurt, the camera shakes). */
  onCrash: ((hard: number) => void) | null = null;

  impact(dir: Vector3, hard: number, mtx = this.chassis.computeWorldMatrix(true)): void {
    this.onCrash?.(hard);
    this.damage = Math.min(1, this.damage + (hard - 3) * 0.022);
    // contact point on the car's box, on the side of the obstacle
    const [W, Hh, L] = this.def.size;
    const inv = mtx.clone().invert();
    const l = Vector3.TransformNormal(dir, inv);
    l.y = 0;
    const t = Math.min(W / 2 / Math.max(1e-3, Math.abs(l.x)), L / 2 / Math.max(1e-3, Math.abs(l.z)));
    const p = Vector3.TransformCoordinates(new Vector3(l.x * t, Hh * 0.5, l.z * t), mtx);
    sfx.crash(Math.min(1, hard / 20));
    effects.burst(p, 'spark');
    if (!this.def.bike) this.dent(p, dir, Math.min(0.22, 0.012 * hard), 0.45 + Math.min(0.5, hard * 0.025));
    if (this.damage > 0.4 && !this.smoke) this.startSmoke();
    if (this.smoke) this.updateSmoke();
  }

  /** Pushes the body's vertices around p inward (a dent). */
  private dent(p: Vector3, dir: Vector3, depth: number, radius: number): void {
    if (!this.dentable) {
      // the bodywork: every mesh but the wheels; own geometry (clones share it)
      const underWheel = (n: Node | null): boolean => !!n && (/^wheel/i.test(n.name) || underWheel(n.parent));
      this.dentable = [];
      for (const m of this.root.getChildMeshes(false)) {
        if (!(m instanceof Mesh) || underWheel(m) || !m.getVerticesData(VertexBuffer.PositionKind)) continue;
        m.makeGeometryUnique();
        const pos = Float32Array.from(m.getVerticesData(VertexBuffer.PositionKind)!);
        const nrm = m.getVerticesData(VertexBuffer.NormalKind);
        m.setVerticesData(VertexBuffer.PositionKind, Float32Array.from(pos), true);
        if (nrm) m.setVerticesData(VertexBuffer.NormalKind, Float32Array.from(nrm), true);
        this.dentable.push({ m, pos, nrm: nrm ? Float32Array.from(nrm) : null });
      }
    }
    for (const { m } of this.dentable) {
      const wm = m.computeWorldMatrix(true), inv = wm.clone().invert();
      const lp = Vector3.TransformCoordinates(p, inv);
      const ld = Vector3.TransformNormal(dir.scale(depth), inv);
      const lr = Vector3.TransformNormal(new Vector3(radius, 0, 0), inv).length();
      const pos = m.getVerticesData(VertexBuffer.PositionKind) as Float32Array;
      const moved: number[] = [];
      for (let i = 0; i < pos.length; i += 3) {
        const dx = pos[i] - lp.x, dy = pos[i + 1] - lp.y, dz = pos[i + 2] - lp.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= lr * lr) continue;
        const f = (1 - Math.sqrt(d2) / lr) ** 2 * (0.75 + 0.5 * Math.sin(i * 12.9898)); // a bit uneven: crumpled
        pos[i] += ld.x * f; pos[i + 1] += ld.y * f; pos[i + 2] += ld.z * f;
        moved.push(i);
      }
      if (!moved.length) continue;
      m.updateVerticesData(VertexBuffer.PositionKind, pos);
      // new normals for the dented area only, turned like the old ones (the model is mirrored)
      const idx = m.getIndices(), old = m.getVerticesData(VertexBuffer.NormalKind);
      if (idx && old) {
        const n = new Float32Array(pos.length);
        VertexData.ComputeNormals(pos, idx, n);
        for (const i of moved) {
          const sgn = n[i] * old[i] + n[i + 1] * old[i + 1] + n[i + 2] * old[i + 2] < 0 ? -1 : 1;
          old[i] = n[i] * sgn; old[i + 1] = n[i + 1] * sgn; old[i + 2] = n[i + 2] * sgn;
        }
        m.updateVerticesData(VertexBuffer.NormalKind, old);
      }
      m.refreshBoundingInfo();
    }
  }

  private startSmoke(): void {
    const ps = new ParticleSystem('carSmoke', 120, this.chassis.getScene());
    ps.particleTexture = particleTexture();
    ps.emitter = this.smokeAt.clone();
    ps.minEmitBox = new Vector3(-0.25, 0, -0.2); ps.maxEmitBox = new Vector3(0.25, 0, 0.2);
    ps.minSize = 0.4; ps.maxSize = 1.1;
    ps.minLifeTime = 1.2; ps.maxLifeTime = 2.4;
    ps.minEmitPower = 0.4; ps.maxEmitPower = 1;
    ps.direction1 = new Vector3(-0.3, 1, -0.3); ps.direction2 = new Vector3(0.3, 1.6, 0.3);
    ps.gravity = new Vector3(0, 0.6, 0);
    ps.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    ps.start();
    this.smoke = ps;
  }

  private updateSmoke(): void {
    if (!this.smoke) return;
    const k = Math.max(0, (this.damage - 0.4) / 0.6); // light grey -> thick black
    const c = 0.75 - 0.65 * k;
    this.smoke.color1 = new Color4(c, c, c, 0.45 + 0.3 * k);
    this.smoke.color2 = new Color4(c * 0.8, c * 0.8, c * 0.8, 0.35 + 0.3 * k);
    this.smoke.colorDead = new Color4(c, c, c, 0);
    this.smoke.emitRate = 8 + 40 * k;
  }

  // ------------------------------------------------------------ police / AI
  /** Controls given by a computer driver (police), used when nobody drives it. */
  ai: VehicleControls | null = null;
  private sirenParts: { red: Mesh; blue: Mesh; light: PointLight } | null = null;

  /** Puts the car somewhere else at once (police: from the station to the road). */
  teleport(x: number, z: number, heading: number): void {
    const scene = this.chassis.getScene();
    this.body.disablePreStep = false;
    this.chassis.position.set(x, 0.3, z);
    this.chassis.rotationQuaternion = Quaternion.FromEulerAngles(0, heading, 0);
    this.body.setLinearVelocity(Vector3.Zero());
    this.body.setAngularVelocity(Vector3.Zero());
    this.prevV.setAll(0);
    this.skipImpact = 10;
    scene.onAfterPhysicsObservable.addOnce(() => { this.body.disablePreStep = true; });
  }

  /** Light bar on the roof: red and blue, flashing (t = time). */
  siren(on: boolean, t = 0): void {
    if (!this.sirenParts) {
      if (!on) return;
      const scene = this.chassis.getScene();
      const mk = (name: string, c: Color3, x: number) => {
        const m = MeshBuilder.CreateBox(name, { width: 0.42, height: 0.12, depth: 0.22 }, scene);
        const mat = new PBRMaterial(name, scene); mat.albedoColor = c.scale(0.4); mat.emissiveColor = c;
        m.material = mat; m.parent = this.lean; m.position.set(x, this.roof + 0.02, -0.1); m.isPickable = false;
        return m;
      };
      const light = new PointLight('sirenLight', new Vector3(0, this.roof + 0.4, 0), scene);
      light.parent = this.lean; light.range = 18; light.intensity = 0;
      this.sirenParts = { red: mk('sirenRed', new Color3(1, 0.05, 0.05), -0.24), blue: mk('sirenBlue', new Color3(0.1, 0.3, 1), 0.24), light };
    }
    const { red, blue, light } = this.sirenParts;
    const phase = Math.floor(t * 6) % 2 === 0;
    (red.material as PBRMaterial).emissiveColor = on && phase ? new Color3(1, 0.05, 0.05) : new Color3(0.15, 0, 0);
    (blue.material as PBRMaterial).emissiveColor = on && !phase ? new Color3(0.1, 0.3, 1) : new Color3(0, 0, 0.15);
    light.intensity = on ? 6 : 0;
    light.diffuse = phase ? new Color3(1, 0.1, 0.1) : new Color3(0.2, 0.3, 1);
  }

  // ------------------------------------------------------------ bullets
  wrecked = false;
  private fire: ParticleSystem | null = null;
  private holes: Mesh[] = [];
  private brokenGlass = new Map<AbstractMesh, { n: number; mat: Material }>();
  /** Called when it blows up (the driver inside...). */
  onExplode: (() => void) | null = null;

  /**
   * A bullet on the car, like the real thing: a hole in the bodywork (and a small dent),
   * a window cracks then shatters, a tyre goes flat, the engine (front) smokes then dies,
   * the fuel tank (rear) can catch fire; wrecked: it burns and explodes.
   */
  shot(p: Vector3, dir: Vector3, power: number): void {
    const scene = this.chassis.getScene();
    const hit = pickVehicle(scene, p, dir, this.root);
    const mtx = this.chassis.computeWorldMatrix(true);
    const local = Vector3.TransformCoordinates(hit.point, mtx.clone().invert());
    const [, , L] = this.def.size;
    // a tyre?
    for (const wh of this.wheels) {
      const c = new Vector3(wh.attach.x, wh.attach.y - wh.susp, wh.attach.z);
      if (Vector3.Distance(local, c) < this.def.wheelRadius + 0.08) {
        if (!wh.flat) { wh.flat = true; sfx.crash(0.25); effects.burst(hit.point, 'dust'); }
        return;
      }
    }
    // a window?
    const mat = hit.mesh?.material;
    if (hit.mesh && mat && mat.name === 'carGlass') {
      const g = this.brokenGlass.get(hit.mesh) ?? { n: 0, mat };
      const n = ++g.n;
      this.brokenGlass.set(hit.mesh, g);
      effects.burst(hit.point, 'dust');
      if (n === 1) { // cracked: whitish, less see-through
        const cracked = (mat as PBRMaterial).clone('crackedGlass');
        cracked.albedoColor = new Color3(0.55, 0.6, 0.62); cracked.alpha = 0.75; cracked.roughness = 0.6;
        hit.mesh.material = cracked;
      } else if (n >= 3) hit.mesh.setEnabled(false); // shattered: gone
      sfx.crash(0.2);
      return;
    }
    // the bodywork: a hole and a tiny dent
    effects.burst(hit.point, 'spark');
    if (hit.mesh) this.holes.push(bulletHole(scene, hit.point, hit.normal, hit.mesh as unknown as TransformNode));
    if (this.holes.length > 60) this.holes.shift()?.dispose();
    this.dent(hit.point, dir, 0.012, 0.12);
    // where: the engine at the front, the fuel tank at the rear
    const engineHit = local.z > L * 0.22, tankHit = local.z < -L * 0.25 && local.y < this.def.size[1] * 0.5;
    this.damage = Math.min(1, this.damage + 0.012 * power * (engineHit ? 3 : tankHit ? 2.5 : 1));
    if (this.damage > 0.4 && !this.smoke) this.startSmoke();
    this.updateSmoke();
    if (this.damage >= 1 && !this.wrecked) this.explode();
  }

  /** On fire, then boom: black and burnt, the engine dead, everyone around hurt and thrown back. */
  explode(): void {
    if (this.wrecked) return;
    this.wrecked = true;
    const scene = this.chassis.getScene();
    const mtx = this.chassis.computeWorldMatrix(true);
    const centre = Vector3.TransformCoordinates(new Vector3(0, this.def.size[1] * 0.5, 0), mtx);
    explosion(scene, centre);
    this.body.applyImpulse(new Vector3((Math.random() - 0.5) * 1.5, 3.5, (Math.random() - 0.5) * 1.5).scale(this.def.mass), centre.add(new Vector3(0.1, 0, 0.15))); // jumps up, may tip over
    for (const m of this.root.getChildMeshes(false)) { // burnt
      const pm = m.material as PBRMaterial | null;
      if (!pm || !(pm instanceof PBRMaterial)) continue;
      const b = pm.clone(pm.name + '-burnt');
      b.albedoColor = new Color3(0.05, 0.045, 0.04); b.albedoTexture = null; b.metallic = 0.2; b.roughness = 0.9; b.emissiveColor = Color3.Black();
      m.material = b;
    }
    this.fire = makeFire(scene, centre.clone());
    const o = scene.onBeforeRenderObservable.add(() => {
      if (!this.fire) { scene.onBeforeRenderObservable.remove(o); return; }
      Vector3.TransformCoordinatesToRef(new Vector3(0, this.def.size[1] * 0.6, 0), this.chassis.computeWorldMatrix(true), this.fire.emitter as Vector3);
    });
    setTimeout(() => { this.fire?.stop(); }, 25000); // burns out
    this.onExplode?.();
  }

  /** Garage: dents and smoke gone. */
  repair(): void {
    if (this.wrecked) return; // a burnt wreck cannot be repaired
    for (const wh of this.wheels) wh.flat = false;
    for (const h of this.holes) h.dispose();
    this.holes = [];
    for (const [m, g] of this.brokenGlass) { m.setEnabled(true); m.material = g.mat; }
    this.brokenGlass.clear();
    this.damage = 0;
    this.smoke?.dispose();
    this.smoke = null;
    for (const { m, pos, nrm } of this.dentable ?? []) {
      m.updateVerticesData(VertexBuffer.PositionKind, Float32Array.from(pos));
      if (nrm) m.updateVerticesData(VertexBuffer.NormalKind, Float32Array.from(nrm));
      m.refreshBoundingInfo();
    }
  }

  /** Put the car back on its wheels, same place, same heading. */
  reset(scene: Scene): void {
    const yaw = this.yaw;
    this.body.disablePreStep = false;
    this.chassis.position.y += 1.2;
    this.chassis.rotationQuaternion = Quaternion.FromEulerAngles(0, yaw, 0);
    this.body.setLinearVelocity(Vector3.Zero());
    this.body.setAngularVelocity(Vector3.Zero());
    this.skipImpact = 3; // the stop is not a crash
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
