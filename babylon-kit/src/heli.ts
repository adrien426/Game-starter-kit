// Helicopter: arcade flight on a Havok body. The rotor lifts the weight, the
// controls set a target speed (forward, up / down) and a yaw rate; the body tilts
// toward where it goes. Without a pilot the rotor slows down and it settles.
import {
  Scene, Vector3, Quaternion, TransformNode, LoadAssetContainerAsync, ShadowGenerator, AbstractMesh, Node,
  PhysicsBody, PhysicsMotionType, PhysicsShapeContainer, PhysicsShapeBox, PhysicsEngineV2, PBRMaterial, Material, Color3,
} from '@babylonjs/core';
import { HELI, NOT_CHARS, PHYSICS } from './config';
import { Vehicle, VehicleControls, makeBlocker } from './vehicle';
import { Damage } from './damage';

const UP = new Vector3(0, 1, 0);
const FWD = new Vector3(0, 0, 1);

export class Heli implements Vehicle {
  kind = 'heli' as const;
  name = HELI.name;
  roof = HELI.roof;
  camDistance = 16;
  size: [number, number, number] = [3, 3.2, 12];
  speed = 0;
  rotorSpeed = 0; // 0..1
  chassis!: TransformNode;
  body!: PhysicsBody;
  private blocker!: PhysicsBody;
  private rotor?: TransformNode;
  private tail?: TransformNode;
  private lift = 0; // model origin above the skids
  private com = new Vector3(); // centre of mass, chassis space
  /** Dents and smoke, like the cars; a wrecked helicopter loses its lift. */
  damage!: Damage;
  onCrash: (hard: number) => void = () => {};

  static async create(scene: Scene, shadows: ShadowGenerator | null): Promise<Heli> {
    const h = new Heli();
    const [x, z, heading] = HELI.spawn;
    const c = await LoadAssetContainerAsync(HELI.model, scene);
    const inst = c.instantiateModelsToScene((n) => n, false, { doNotInstantiate: true });
    const root = inst.rootNodes[0] as TransformNode;
    const find = (n: string) => root.getDescendants(false).find((x: Node) => x.name === n) as TransformNode | undefined;
    h.rotor = find('rotor');
    h.tail = find('tail');
    // the glTF loader turns nodes with a quaternion: drop it so .rotation (the spin) is used
    for (const n of [h.rotor, h.tail]) if (n?.rotationQuaternion) { n.rotation = n.rotationQuaternion.toEulerAngles(); n.rotationQuaternion = null; }
    // the model's PAINT is a placeholder colour: real paint (white, glossy)
    const paint = new PBRMaterial('heliPaint', scene);
    paint.albedoColor = Color3.FromHexString('#e9edf1').toLinearSpace();
    paint.metallic = 0.2; paint.roughness = 0.35;
    paint.clearCoat.isEnabled = true;
    paint.backFaceCulling = false;
    root.getChildMeshes(false).forEach((m: AbstractMesh) => {
      m.hasVertexAlpha = false; // vertex colour alpha would make parts see-through
      m.receiveShadows = true;
      shadows?.addShadowCaster(m, false);
      if (m.material?.name.toUpperCase() === 'PAINT') m.material = paint;
      const mat = m.material as PBRMaterial | null;
      if (!mat || mat === paint) return;
      mat.backFaceCulling = false;
      if (/window/i.test(mat.name)) { mat.alpha = 1; mat.transparencyMode = Material.MATERIAL_OPAQUE; mat.roughness = 0.08; mat.metallic = 0.4; }
      else if (mat.transparencyMode === Material.MATERIAL_ALPHABLEND) {
        mat.alpha = 1;
        mat.transparencyMode = mat.albedoTexture ? Material.MATERIAL_ALPHATEST : Material.MATERIAL_OPAQUE;
      }
    });

    // collider from the body's bounds (rotor excluded): cabin + tail boom
    root.computeWorldMatrix(true);
    const body = find('body') ?? root;
    const { min, max } = body.getHierarchyBoundingVectors(true);
    h.lift = -min.y;
    const size = max.subtract(min);
    h.size = [size.x, size.y, size.z];
    const cabinZ0 = min.z + size.z * 0.45;
    const shapes = (): PhysicsShapeBox[] => [
      new PhysicsShapeBox(new Vector3((min.x + max.x) / 2, h.lift + min.y + size.y * 0.42, (cabinZ0 + max.z) / 2), Quaternion.Identity(),
        new Vector3(size.x * 0.75, size.y * 0.8, max.z - cabinZ0), scene),
      new PhysicsShapeBox(new Vector3(0, h.lift + min.y + size.y * 0.65, (min.z + cabinZ0) / 2), Quaternion.Identity(),
        new Vector3(0.6, size.y * 0.35, cabinZ0 - min.z), scene),
    ];

    const chassis = new TransformNode('heli', scene);
    chassis.position.set(x, 0.05, z);
    chassis.rotationQuaternion = Quaternion.FromEulerAngles(0, heading, 0);
    root.parent = chassis;
    root.position.y = h.lift; // skids on the ground at the chassis origin
    const shape = new PhysicsShapeContainer(scene);
    for (const s of shapes()) { s.filterCollideMask = NOT_CHARS; shape.addChild(s); }
    shape.filterCollideMask = NOT_CHARS;
    shape.material = { friction: 0.6, restitution: 0.05 };
    const b = new PhysicsBody(chassis, PhysicsMotionType.DYNAMIC, false, scene);
    b.shape = shape;
    b.setMassProperties({ mass: HELI.mass }); // inertia from the shape (per kg)
    h.com = b.getMassProperties().centerOfMass?.clone() ?? new Vector3();
    b.setAngularDamping(0.8);
    b.setLinearDamping(0.05);
    h.chassis = chassis;
    h.body = b;
    h.blocker = makeBlocker(scene, chassis, shapes());
    h.damage = new Damage(root, chassis, (n) => n === h.rotor || n === h.tail, new Vector3(0, h.lift + max.y * 0.8, (cabinZ0 + max.z) / 2 - 0.5), Math.max(size.x, size.z) * 0.5);
    return h;
  }

  get position(): Vector3 { return this.chassis.position; }
  get seatParent(): TransformNode { return this.chassis; }
  get yaw(): number {
    const f = Vector3.TransformNormal(FWD, this.chassis.getWorldMatrix());
    return Math.atan2(f.x, f.z);
  }

  step(dt: number, ctl: VehicleControls | null, _engine: PhysicsEngineV2): void {
    const mtx = this.chassis.computeWorldMatrix(true);
    const up = Vector3.TransformNormal(UP, mtx).normalize();
    const yaw = this.yaw;
    const fwdFlat = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const rightFlat = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    const v = this.body.getLinearVelocity();
    this.speed = Vector3.Dot(v, fwdFlat);

    // rotor: spins up with a pilot, slows down without
    this.rotorSpeed += ((ctl ? 1 : 0) - this.rotorSpeed) * Math.min(1, dt * (ctl ? 0.6 : 0.25));
    if (this.rotor) this.rotor.rotation.y += this.rotorSpeed * 28 * dt;
    if (this.tail) this.tail.rotation.x += this.rotorSpeed * 45 * dt;
    this.blocker.setTargetTransform(this.chassis.position, this.chassis.rotationQuaternion!);
    const hard = this.damage.check(v);
    if (hard) this.onCrash(hard);
    this.damage.update();
    // a damaged helicopter lifts less (wrecked: it cannot fly any more)
    const power = Math.max(0, (this.rotorSpeed - 0.35) / 0.65) * (this.damage.value >= 1 ? 0 : 1 - this.damage.value * 0.35);
    if (power <= 0) return;

    const m = HELI.mass;
    const throttle = ctl?.throttle ?? 0, turn = ctl?.steer ?? 0;
    const climb = ctl ? (ctl.up ? 1 : 0) - (ctl.down ? 1 : 0) : -0.4;
    // lift = weight (hover), plus a pull toward the wanted speeds
    const wantH = fwdFlat.scale(throttle * HELI.maxSpeed);
    const vH = new Vector3(v.x, 0, v.z);
    const force = new Vector3(0, -PHYSICS.gravity * m, 0)
      .add(wantH.subtract(vH).scale(m * 0.7))
      .add(new Vector3(0, (climb * HELI.maxClimb - v.y) * m * 2.5, 0))
      .scale(power);
    this.body.applyImpulse(force.scale(dt), Vector3.TransformCoordinates(this.com, mtx));

    // attitude: nose down when going forward, bank in turns, yaw with A / D
    const desUp = UP.add(fwdFlat.scale(throttle * 0.28)).add(rightFlat.scale(turn * Math.min(1, Math.abs(this.speed) / 15) * 0.3)).normalize();
    const correct = Vector3.Cross(up, desUp).scale(4);
    const wantW = correct.add(UP.scale(turn * HELI.yawRate));
    const w = this.body.getAngularVelocity();
    this.body.setAngularVelocity(Vector3.Lerp(w, wantW, Math.min(1, dt * 6 * power)));
  }

  reset(scene: Scene): void {
    const yaw = this.yaw;
    this.damage.repair();
    this.body.disablePreStep = false;
    this.chassis.position.y += 1.5;
    this.chassis.rotationQuaternion = Quaternion.FromEulerAngles(0, yaw, 0);
    this.body.setLinearVelocity(Vector3.Zero());
    this.body.setAngularVelocity(Vector3.Zero());
    scene.onAfterPhysicsObservable.addOnce(() => { this.body.disablePreStep = true; });
  }

  seat(): Vector3 {
    const s = HELI.seat;
    return new Vector3(-s[0], s[1] + this.lift, s[2]);
  }

  exitPoint(): Vector3 {
    const local = new Vector3(-Math.sign(HELI.seat[0]) * (this.size[0] / 2 + 0.9), 0.2, HELI.seat[2]);
    return Vector3.TransformCoordinates(local, this.chassis.getWorldMatrix());
  }
}
