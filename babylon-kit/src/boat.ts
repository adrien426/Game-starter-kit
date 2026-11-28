// Speedboat built in code (no model needed) on a Havok body that really floats:
// 8 points under the hull are pushed up by the water in proportion to how deep
// they are (Archimedes), with damping; the water brakes the hull (strongly
// sideways, like a keel); the outboard pushes at the stern and the rudder turns.
import {
  Scene, Vector3, Quaternion, TransformNode, MeshBuilder, ShadowGenerator, PBRMaterial, Color3, Material,
  PhysicsBody, PhysicsMotionType, PhysicsShapeBox, PhysicsShapeContainer, PhysicsEngineV2, LoadAssetContainerAsync, AbstractMesh,
  Ray, PBRMaterial as PBR,
} from '@babylonjs/core';
import { BOATS, BoatType, WATER, NOT_CHARS, PHYSICS } from './config';
import { seabedAt } from './world';
const BOAT = BOATS.vedette; // the speedboat built in code
import { Vehicle, VehicleControls, makeBlocker } from './vehicle';

const UP = new Vector3(0, 1, 0);
const FWD = new Vector3(0, 0, 1);
const RIGHT = new Vector3(1, 0, 0);

function mat(scene: Scene, name: string, color: string, rough: number, metal = 0): PBRMaterial {
  const m = new PBRMaterial(name, scene);
  m.albedoColor = Color3.FromHexString(color).toLinearSpace();
  m.roughness = rough;
  m.metallic = metal;
  m.backFaceCulling = false;
  m.twoSidedLighting = true; // the hull is seen from outside and from inside
  return m;
}

/** Hull, deck, console, windshield, seat, outboard motor. Origin = waterline, centre. */
function buildBoat(scene: Scene, parent: TransformNode, shadows: ShadowGenerator | null): void {
  const L = BOAT.length, B = BOAT.beam;
  const white = mat(scene, 'hull', '#f4f6f8', 0.25);
  white.clearCoat.isEnabled = true;
  const stripe = mat(scene, 'stripe', '#1b4f8a', 0.3);
  const teak = mat(scene, 'teak', '#a0703f', 0.6);
  const dark = mat(scene, 'boatDark', '#1d2127', 0.4, 0.3);
  const glass = mat(scene, 'boatGlass', '#2a3c4a', 0.05, 0.2);
  glass.alpha = 0.45; glass.transparencyMode = Material.MATERIAL_ALPHABLEND;

  const N = 16;
  const halfW = (t: number) => (B / 2) * (t < 0.55 ? 1 : Math.sqrt(Math.max(0.0004, 1 - ((t - 0.55) / 0.45) ** 2)));
  const bowRise = (t: number) => Math.max(0, (t - 0.65) / 0.35) ** 2;
  const keelY = (t: number) => -0.38 + 0.55 * bowRise(t);
  const chineY = (t: number) => -0.08 + 0.4 * bowRise(t);
  const gunY = (t: number) => 0.62 + 0.3 * t * t;
  const hullPaths: Vector3[][] = [], deckPaths: Vector3[][] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N, z = -L / 2 + t * L, w = halfW(t);
    hullPaths.push([
      new Vector3(-w, gunY(t) - 0.12, z), new Vector3(-w * 0.93, chineY(t), z), new Vector3(0, keelY(t), z),
      new Vector3(w * 0.93, chineY(t), z), new Vector3(w, gunY(t) - 0.12, z),
    ]);
    if (t > 0.58) deckPaths.push([new Vector3(-w, gunY(t), z), new Vector3(0, gunY(t) + 0.05, z), new Vector3(w, gunY(t), z)]);
  }
  const hull = MeshBuilder.CreateRibbon('boatHull', { pathArray: hullPaths }, scene);
  hull.material = white;
  // blue band along both sides
  const bandL = MeshBuilder.CreateRibbon('band', { pathArray: hullPaths.map((p, i) => [new Vector3(p[0].x, gunY(i / N), p[0].z), p[0]]) }, scene);
  const bandR = MeshBuilder.CreateRibbon('band', { pathArray: hullPaths.map((p, i) => [new Vector3(p[4].x, gunY(i / N), p[4].z), p[4]]) }, scene);
  bandL.material = bandR.material = stripe;
  const bow = MeshBuilder.CreateRibbon('bowDeck', { pathArray: deckPaths }, scene);
  bow.material = white;
  // stern (transom), floor, console, windshield, seat, motor
  const transom = MeshBuilder.CreateBox('transom', { width: B * 0.98, height: 1.0, depth: 0.08 }, scene);
  transom.position.set(0, 0.12, -L / 2 + 0.04);
  transom.material = white;
  const floor = MeshBuilder.CreateBox('floor', { width: B * 0.86, height: 0.06, depth: L * 0.6 }, scene);
  floor.position.set(0, 0.26, -L * 0.12);
  floor.material = teak;
  const consoleBox = MeshBuilder.CreateBox('console', { width: 0.9, height: 0.85, depth: 0.7 }, scene);
  consoleBox.position.set(-0.35, 0.72, 0.35);
  consoleBox.material = white;
  const wheel = MeshBuilder.CreateTorus('helm', { diameter: 0.38, thickness: 0.04, tessellation: 20 }, scene);
  wheel.position.set(-0.35, 1.2, 0.05);
  wheel.rotation.x = -1.1;
  wheel.material = dark;
  const shield = MeshBuilder.CreateBox('windshield', { width: 1.0, height: 0.45, depth: 0.03 }, scene);
  shield.position.set(-0.35, 1.33, 0.62);
  shield.rotation.x = -0.45;
  shield.material = glass;
  const seat = MeshBuilder.CreateBox('seat', { width: 0.7, height: 0.45, depth: 0.55 }, scene);
  seat.position.set(-0.35, 0.5, -0.75);
  seat.material = mat(scene, 'seat', '#e8e2d4', 0.8);
  const bench = MeshBuilder.CreateBox('bench', { width: B * 0.8, height: 0.42, depth: 0.5 }, scene);
  bench.position.set(0, 0.48, -L / 2 + 0.45);
  bench.material = seat.material;
  const motor = MeshBuilder.CreateBox('outboard', { width: 0.42, height: 1.05, depth: 0.5 }, scene);
  motor.position.set(0, 0.25, -L / 2 - 0.22);
  motor.material = dark;
  const cowl = MeshBuilder.CreateSphere('cowl', { diameter: 0.6, segments: 8 }, scene);
  cowl.scaling.set(0.8, 0.75, 1.05);
  cowl.position.set(0, 0.85, -L / 2 - 0.24);
  cowl.material = dark;
  for (const m of [hull, bandL, bandR, bow, transom, floor, consoleBox, wheel, shield, seat, bench, motor, cowl]) {
    m.parent = parent;
    m.receiveShadows = true;
    m.isPickable = false;
    if (m !== shield) shadows?.addShadowCaster(m, false);
  }
}

export class Boat implements Vehicle {
  kind = 'boat' as const;
  name = BOAT.name;
  roof = 9;
  camDistance = 10;
  size: [number, number, number] = [BOAT.beam, 1.2, BOAT.length];
  def: BoatType = BOAT;
  /** Top of the seat (chassis space): the hips go there. */
  saddle = new Vector3(-0.35, 0.73, -0.75);
  speed = 0;
  steer = 0;
  chassis!: TransformNode;
  body!: PhysicsBody;
  private blocker!: PhysicsBody;
  private points: Vector3[] = [];
  private com = new Vector3(0, 0.05, -0.2);
  /** Submarine: how deep it is going (m under the surface). */
  depth = 0;

  static async create(scene: Scene, shadows: ShadowGenerator | null, type = 'vedette', x = 134, z = -17.4, heading = Math.PI / 2): Promise<Boat> {
    const b = new Boat();
    const def = BOATS[type];
    b.def = def; b.name = def.name;
    b.size = [def.beam, def.height, def.length];
    b.camDistance = 6 + def.length * 0.6;
    const chassis = new TransformNode('boat', scene);
    chassis.position.set(x, WATER.level + 0.15, z);
    chassis.rotationQuaternion = Quaternion.FromEulerAngles(0, heading, 0);
    if (def.model) {
      // a model from the Drive: bottom of the hull "draft" metres under the waterline
      const c = await LoadAssetContainerAsync(def.model, scene);
      const inst = c.instantiateModelsToScene((n) => n, false, { doNotInstantiate: true });
      const root = inst.rootNodes[0] as TransformNode;
      const holder = new TransformNode('boatModel', scene);
      holder.parent = chassis;
      holder.position.y = -def.draft - 0.15;
      if (def.flip) holder.rotation.y = Math.PI;
      root.parent = holder;
      const meshes = root.getChildMeshes(false);
      meshes.forEach((m: AbstractMesh) => {
        m.receiveShadows = true; m.isPickable = false; shadows?.addShadowCaster(m, false);
        m.hasVertexAlpha = false; // vertex colours with alpha made hulls see-through
        const mat = m.material as PBR | null;
        if (!mat) return;
        mat.backFaceCulling = false;
        // "blend" parts without real holes are drawn solid (else they look transparent); windows stay tinted glass
        if (/glass|window|verre|vitre|windshield/i.test(mat.name)) { mat.alpha = Math.max(mat.alpha, 0.55); mat.needDepthPrePass = true; return; }
        if (mat.alpha < 0.05) { // exported fully transparent: a windshield, shown as tinted glass
          mat.alpha = 0.4; mat.transparencyMode = Material.MATERIAL_ALPHABLEND; mat.needDepthPrePass = true; return;
        }
        if (mat.transparencyMode === Material.MATERIAL_ALPHABLEND || mat.alpha < 1) {
          mat.alpha = 1;
          if (mat.albedoTexture) { mat.transparencyMode = Material.MATERIAL_ALPHATEST; mat.alphaCutOff = 0.1; }
          else mat.transparencyMode = Material.MATERIAL_OPAQUE;
        }
      });
      // the seat height: straight down onto the model at the driver's place
      chassis.computeWorldMatrix(true);
      holder.computeWorldMatrix(true);
      meshes.forEach((m) => m.computeWorldMatrix(true));
      const M = chassis.getWorldMatrix();
      const from = Vector3.TransformCoordinates(new Vector3(def.seat[0], def.height + 1, def.seat[2]), M);
      const hit = scene.pickWithRay(new Ray(from, Vector3.TransformNormal(new Vector3(0, -1, 0), M), def.height + 3), (m) => meshes.includes(m));
      // jet-ski: right on the seat; a boat: the ray finds the cockpit floor, the seat cushion is above it
      const floorY = hit?.pickedPoint ? Vector3.TransformCoordinates(hit.pickedPoint, M.clone().invert()).y : def.seat[1];
      b.saddle.set(def.seat[0], def.seatY ?? floorY + (def.handlebar ? 0 : 0.42), def.seat[2]);
    } else buildBoat(scene, chassis, shadows);
    const L = def.length, B = def.beam;
    const shapes = () => [
      new PhysicsShapeBox(new Vector3(0, 0.12, -0.25), Quaternion.Identity(), new Vector3(B * 0.9, 0.9, L * 0.82), scene),
      new PhysicsShapeBox(new Vector3(0, 0.45, L * 0.33), Quaternion.Identity(), new Vector3(B * 0.5, 0.6, L * 0.25), scene),
    ];
    const shape = new PhysicsShapeContainer(scene);
    for (const s of shapes()) { s.filterCollideMask = NOT_CHARS; shape.addChild(s); }
    shape.filterCollideMask = NOT_CHARS;
    shape.material = { friction: 0.4, restitution: 0.05 };
    const body = new PhysicsBody(chassis, PhysicsMotionType.DYNAMIC, false, scene);
    body.shape = shape;
    body.setMassProperties({ mass: def.mass, centerOfMass: b.com });
    b.chassis = chassis;
    b.body = body;
    b.blocker = makeBlocker(scene, chassis, shapes());
    // buoyancy points: under the hull, 2 rows x 4
    for (const zz of [-0.42, -0.15, 0.12, 0.36]) for (const xx of [-0.33, 0.33]) b.points.push(new Vector3(xx * B, -0.25, zz * L));
    return b;
  }

  get position(): Vector3 { return this.chassis.position; }
  get seatParent(): TransformNode { return this.chassis; }
  get yaw(): number {
    const f = Vector3.TransformNormal(FWD, this.chassis.getWorldMatrix());
    return Math.atan2(f.x, f.z);
  }

  step(dt: number, ctl: VehicleControls | null, _engine: PhysicsEngineV2): void {
    const mtx = this.chassis.computeWorldMatrix(true);
    const fwd = Vector3.TransformNormal(FWD, mtx).normalize();
    const right = Vector3.TransformNormal(RIGHT, mtx).normalize();
    const v = this.body.getLinearVelocity(), w = this.body.getAngularVelocity();
    const com = Vector3.TransformCoordinates(this.com, mtx);
    const vF = Vector3.Dot(v, fwd), vS = Vector3.Dot(v, right);
    this.speed = vF;
    this.blocker.setTargetTransform(this.chassis.position, this.chassis.rotationQuaternion!);

    // submarine: Shift dives, Space comes up (and it comes up by itself without a driver)
    if (this.def.sub) {
      const want = ctl ? (ctl.down ? 1 : 0) - (ctl.up ? 1 : 0) : -0.5;
      const room = WATER.level - seabedAt(this.chassis.position.x) - 1.4; // keep off the bottom
      this.depth = Math.max(0, Math.min(Math.max(0, room), this.depth + want * 2.5 * dt));
    }
    // buoyancy: floats with the points ~0.3 m under the surface (a diving submarine: under a deeper "surface")
    const n = this.points.length, g = -PHYSICS.gravity;
    const M = this.def.mass;
    const k = (M * g) / n / 0.3, c = 2 * 0.5 * Math.sqrt((k * M) / n);
    const t = performance.now() / 1000;
    let wet = 0;
    for (const p of this.points) {
      const wp = Vector3.TransformCoordinates(p, mtx);
      const swell = this.depth > 0.5 ? 0 : Math.sin(t * 1.3 + wp.x * 0.15) * 0.06 + Math.sin(t * 0.9 + wp.z * 0.2) * 0.05; // gentle swell
      const surface = WATER.level - this.depth + swell;
      const depth = surface - wp.y;
      if (depth <= 0) continue;
      wet++;
      const pv = v.add(Vector3.Cross(w, wp.subtract(com)));
      const f = Math.max(0, k * Math.min(depth, 0.9) - c * pv.y);
      this.body.applyImpulse(UP.scale(f * dt), wp);
    }
    if (!wet) return; // out of the water (on the beach, flying off a wave)
    const inWater = wet / n;

    // water drag: light forward, strong sideways (keel), damp rotations
    const drag = fwd.scale(-vF * Math.abs(vF) * 14).add(right.scale(-vS * M * 1.6)).scale(inWater);
    this.body.applyImpulse(drag.scale(dt), com);
    // a wide hull is very stable: pull pitch and roll back toward level (a light bow-up when fast)
    const up = Vector3.TransformNormal(UP, mtx).normalize();
    const plane = Math.min(1, Math.abs(vF) / 12) * 0.06;
    const level = UP.add(fwd.scale(-plane)).normalize();
    const wl = this.body.getAngularVelocity();
    const yawRate = wl.y;
    wl.scaleInPlace(1 - Math.min(1, dt * 1.5 * inWater));
    wl.addInPlace(Vector3.Cross(up, level).scale(Math.min(1, dt * 8) * 3 * inWater));
    wl.y = yawRate * (1 - Math.min(1, dt * 1.2 * inWater));
    this.body.setAngularVelocity(wl);

    if (!ctl) return;
    // outboard: thrust at the stern, a bit lower than the centre (the bow rises)
    const throttle = ctl.throttle;
    const top = this.def.topSpeedKmh / 3.6;
    const thrust = throttle * this.def.thrust * (throttle > 0 ? Math.max(0, 1 - vF / top) : 0.4) * inWater;
    // pushed at the centre of mass height (no nose-up flip), along the water surface
    const push = new Vector3(fwd.x, 0, fwd.z).normalize();
    this.body.applyImpulse(push.scale(thrust * dt), com);
    // rudder: turns better when moving
    this.steer += (ctl.steer - this.steer) * Math.min(1, dt * 4);
    const turn = this.steer * Math.min(1, (Math.abs(vF) + Math.abs(throttle) * 2) / 6) * Math.sign(vF + 0.3) * 0.9;
    const w2 = this.body.getAngularVelocity();
    w2.y += (turn - w2.y) * Math.min(1, dt * 3);
    // lean into the turn a little
    w2.addInPlace(fwd.scale(-this.steer * Math.min(1, Math.abs(vF) / 10) * 0.25 * dt * 10 - Vector3.Dot(w2, fwd) * dt * 2));
    this.body.setAngularVelocity(w2);
  }

  reset(scene: Scene): void {
    const yaw = this.yaw;
    this.body.disablePreStep = false;
    this.chassis.position.y = WATER.level + 0.6;
    this.chassis.rotationQuaternion = Quaternion.FromEulerAngles(0, yaw, 0);
    this.body.setLinearVelocity(Vector3.Zero());
    this.body.setAngularVelocity(Vector3.Zero());
    scene.onAfterPhysicsObservable.addOnce(() => { this.body.disablePreStep = true; });
  }

  /** Feet of the driver; the hips are then put on the saddle (main.ts ridePose). */
  seat(): Vector3 { return new Vector3(this.saddle.x, this.saddle.y - 0.45, this.saddle.z); }
  /** Riding pose: on the seat; on a jet-ski, hands on the handlebar. */
  get ride() {
    const s = this.saddle;
    return {
      saddle: [s.x, s.y, s.z] as [number, number, number],
      grips: this.def.handlebar ? [0.3, s.y + 0.32, s.z + 0.72] as [number, number, number] : undefined,
      lean: this.def.handlebar ? 0.35 : 0,
    };
  }

  exitPoint(): Vector3 {
    return Vector3.TransformCoordinates(new Vector3(this.def.beam / 2 + 0.8, 0.4, -0.5), this.chassis.getWorldMatrix());
  }
}
