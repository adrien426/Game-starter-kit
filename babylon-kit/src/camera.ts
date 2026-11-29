// Third-person camera: mouse / touch orbit, never goes through walls
// (a physics ray pulls it closer), auto-aligns behind the car.
import { Scene, UniversalCamera, Vector3, PhysicsRaycastResult, PhysicsBody, PhysicsEngineV2 } from '@babylonjs/core';
import { CAMERA, COMBAT, NOT_CHARS } from './config';
import { consumeLook, look } from './input';

export class FollowCam {
  cam: UniversalCamera;
  yaw = 0;
  pitch = 0.22;
  boost = 0; // nitro: 0..1, widens the view (speed feeling)
  shake = 0; // crash: 0..1, shakes the view for a moment
  scope = 0; // sniper scope: 0..1
  fp = 0; // first-person aim: 0..1 (the camera goes to the eyes)
  /** Zoom while aiming in first person: 1 (eyes), 2, 4, 8 (like binoculars / a scope). */
  aimZoom = 1;
  private zoomNow = 1;
  viewYawOffset = 0; // turns only the view around the target (tests, photo mode)
  private dist = CAMERA.distance;
  private zoom = 1;
  private smoothDist = CAMERA.distance;
  private ray = new PhysicsRaycastResult();
  private pos = new Vector3();
  private target = new Vector3();

  constructor(private scene: Scene) {
    this.cam = new UniversalCamera('cam', new Vector3(0, 3, -6), scene);
    this.cam.inputs.clear();
    this.cam.minZ = 0.08;
    this.cam.maxZ = 1500;
    this.cam.fov = 1.0;
  }

  /**
   * @param target point to look at (world)
   * @param car when driving: its heading, speed and body (ignored by the wall ray)
   */
  update(dt: number, target: Vector3, car?: { yaw: number; speed: number; body: PhysicsBody; dist?: number }, aim = 0, eye?: Vector3): void {
    const l = consumeLook();
    // aiming in first person: the mouse wheel zooms in / out (x1 .. x8), smoothly
    if (this.fp > 0.5 && l.wheel) { this.aimZoom = Math.max(1, Math.min(8, this.aimZoom * (l.wheel < 0 ? 2 : 0.5))); l.wheel = 0; }
    if (this.fp < 0.5) this.aimZoom = 1;
    this.zoomNow += (this.aimZoom - this.zoomNow) * Math.min(1, dt * 8);
    this.cam.fov = (1.0 + this.boost * 0.18) * (1 - this.scope * 0.7) * (1 - this.fp * 0.25) / (1 + (this.zoomNow - 1) * this.fp);
    const touch = matchMedia('(pointer: coarse)').matches;
    const s = touch ? CAMERA.touchSensitivity / 2.4 : CAMERA.sensitivity;
    const zs = s / (1 + (this.zoomNow - 1) * this.fp); // zoomed in: the view turns slower (precise aim)
    this.yaw += l.dx * zs;
    this.pitch = Math.max(CAMERA.minPitch, Math.min(CAMERA.maxPitch, this.pitch + l.dy * zs));
    this.zoom = Math.max(0.5, Math.min(2.5, this.zoom * (1 + l.wheel * 0.1)));

    if (car) {
      // behind the car after 1.2 s without touching the mouse
      if (performance.now() - look.lastMove > 1200 && car.speed > 2) {
        let d = car.yaw - this.yaw;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        this.yaw += d * Math.min(1, dt * 2.5);
        this.pitch += (0.18 - this.pitch) * Math.min(1, dt * 1.5);
      }
    }
    let want = Math.min(car?.dist ? car.dist * 1.6 : CAMERA.maxDistance, (car ? car.dist ?? CAMERA.carDistance : CAMERA.distance) * this.zoom);
    want += (COMBAT.aimDistance - want) * aim; // closer while aiming

    this.target.copyFrom(target);
    // over the right shoulder while aiming
    this.target.addInPlace(new Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw)).scale(COMBAT.aimShoulder * aim));
    const cp = Math.cos(this.pitch);
    const vy = this.yaw + this.viewYawOffset;
    const dir = new Vector3(-Math.sin(vy) * cp, Math.sin(this.pitch), -Math.cos(vy) * cp);
    const end = this.target.add(dir.scale(want));

    // wall check: the camera stays in front of the first obstacle
    let d = want;
    const engine = this.scene.getPhysicsEngine() as PhysicsEngineV2 | null;
    if (engine) {
      engine.raycastToRef(this.target, end, this.ray, car ? { ignoreBody: car.body, collideWith: NOT_CHARS } : { collideWith: NOT_CHARS });
      if (this.ray.hasHit) d = Math.max(0.35, Vector3.Distance(this.target, this.ray.hitPointWorld) - 0.3);
    }
    // closer at once (no clipping), farther smoothly
    this.smoothDist = d < this.smoothDist ? d : this.smoothDist + (d - this.smoothDist) * Math.min(1, dt * 4);
    this.dist = this.smoothDist;
    this.pos.copyFrom(this.target).addInPlace(dir.scale(this.dist));
    this.cam.position.copyFrom(this.pos);
    if (this.shake > 0) {
      const s = this.shake * this.shake * 0.35;
      this.cam.position.addInPlace(new Vector3((Math.random() - 0.5) * s, (Math.random() - 0.5) * s, (Math.random() - 0.5) * s));
      this.shake = Math.max(0, this.shake - dt * 1.8);
    }
    this.cam.minZ = this.fp > 0.5 ? 0.02 : 0.08; // first person: the gun and the hands are very close
    if (eye && this.fp > 0.001) {
      // first person: from the eyes, looking where the sight is
      this.cam.position = Vector3.Lerp(this.cam.position, eye, this.fp);
      this.cam.setTarget(Vector3.Lerp(this.target, eye.add(this.direction.scale(30)), this.fp));
      return;
    }
    this.cam.setTarget(this.target);
  }

  /** Direction of the crosshair (from yaw / pitch, not the photo offset). */
  get direction(): Vector3 {
    const cp = Math.cos(this.pitch);
    return new Vector3(Math.sin(this.yaw) * cp, -Math.sin(this.pitch), Math.cos(this.yaw) * cp);
  }

  /** Start of the crosshair ray: the camera position without the photo offset. */
  get aimOrigin(): Vector3 {
    return this.viewYawOffset && this.fp < 0.5 ? this.target.subtract(this.direction.scale(this.dist)) : this.cam.position;
  }
}
