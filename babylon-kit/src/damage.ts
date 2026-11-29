// Visible damage for any vehicle (helicopter, aeroplane): a hit dents the body
// around the point of impact, past 40 % it smokes (grey, then thick black).
// The same idea as the cars (vehicle.ts), as a small helper.
import { Vector3, TransformNode, Mesh, VertexBuffer, VertexData, ParticleSystem, Color4, Node } from '@babylonjs/core';
import { particleTexture, effects, sfx } from './combat';

export class Damage {
  /** 0 = new, 1 = wrecked. */
  value = 0;
  private dentable: { m: Mesh; pos: Float32Array; nrm: Float32Array | null }[] | null = null;
  private smoke: ParticleSystem | null = null;
  private prevV = new Vector3();
  private skip = 30; // the first steps (falling onto the ground at the start) do not count

  /** root: the model; keep: nodes not to dent (rotor...); smokeLocal: where it smokes (chassis space). */
  constructor(private root: TransformNode, private chassis: TransformNode, private keep: (n: Node) => boolean, private smokeLocal: Vector3, private size: number) {}

  /** Each step: a sudden change of speed = a crash. Returns how hard (m/s lost), 0 if none. */
  check(v: Vector3): number {
    const dv = this.prevV.subtract(v);
    this.prevV.copyFrom(v);
    if (this.skip > 0) { this.skip--; return 0; }
    const hard = dv.length();
    if (hard < 4.5) return 0;
    this.hit(dv.normalize(), hard);
    return hard;
  }

  /** dir: toward the obstacle (world), hard: speed lost (m/s). */
  hit(dir: Vector3, hard: number): void {
    this.value = Math.min(1, this.value + (hard - 3) * 0.03);
    const mtx = this.chassis.computeWorldMatrix(true);
    const centre = Vector3.TransformCoordinates(this.smokeLocal.scale(0.6), mtx);
    const p = centre.add(dir.scale(this.size * 0.45));
    sfx.crash(Math.min(1, hard / 20));
    effects.burst(p, 'spark');
    this.dent(p, dir, Math.min(0.3, 0.015 * hard), 0.6 + Math.min(0.8, hard * 0.03));
    if (this.value > 0.4 && !this.smoke) this.startSmoke();
    this.updateSmoke();
  }

  /** Every frame: the smoke follows the vehicle. */
  update(): void {
    if (!this.smoke) return;
    Vector3.TransformCoordinatesToRef(this.smokeLocal, this.chassis.computeWorldMatrix(true), this.smoke.emitter as Vector3);
  }

  repair(): void {
    this.value = 0;
    this.smoke?.dispose();
    this.smoke = null;
    for (const { m, pos, nrm } of this.dentable ?? []) {
      m.updateVerticesData(VertexBuffer.PositionKind, Float32Array.from(pos));
      if (nrm) m.updateVerticesData(VertexBuffer.NormalKind, Float32Array.from(nrm));
      m.refreshBoundingInfo();
    }
  }

  private dent(p: Vector3, dir: Vector3, depth: number, radius: number): void {
    if (!this.dentable) {
      const kept = (n: Node | null): boolean => !!n && (this.keep(n) || kept(n.parent));
      this.dentable = [];
      for (const m of this.root.getChildMeshes(false)) {
        if (!(m instanceof Mesh) || kept(m) || !m.getVerticesData(VertexBuffer.PositionKind)) continue;
        m.makeGeometryUnique();
        const pos = Float32Array.from(m.getVerticesData(VertexBuffer.PositionKind)!);
        const nrm = m.getVerticesData(VertexBuffer.NormalKind);
        m.setVerticesData(VertexBuffer.PositionKind, Float32Array.from(pos), true);
        if (nrm) m.setVerticesData(VertexBuffer.NormalKind, Float32Array.from(nrm), true);
        this.dentable.push({ m, pos, nrm: nrm ? Float32Array.from(nrm) : null });
      }
    }
    for (const { m } of this.dentable) {
      const inv = m.computeWorldMatrix(true).clone().invert();
      const lp = Vector3.TransformCoordinates(p, inv);
      const ld = Vector3.TransformNormal(dir.scale(depth), inv);
      const lr = Vector3.TransformNormal(new Vector3(radius, 0, 0), inv).length();
      const pos = m.getVerticesData(VertexBuffer.PositionKind) as Float32Array;
      const moved: number[] = [];
      for (let i = 0; i < pos.length; i += 3) {
        const dx = pos[i] - lp.x, dy = pos[i + 1] - lp.y, dz = pos[i + 2] - lp.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= lr * lr) continue;
        const f = (1 - Math.sqrt(d2) / lr) ** 2 * (0.75 + 0.5 * Math.sin(i * 12.9898));
        pos[i] += ld.x * f; pos[i + 1] += ld.y * f; pos[i + 2] += ld.z * f;
        moved.push(i);
      }
      if (!moved.length) continue;
      m.updateVerticesData(VertexBuffer.PositionKind, pos);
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
    const ps = new ParticleSystem('vehSmoke', 150, this.chassis.getScene());
    ps.particleTexture = particleTexture();
    ps.emitter = Vector3.TransformCoordinates(this.smokeLocal, this.chassis.computeWorldMatrix(true));
    ps.minEmitBox = new Vector3(-0.3, 0, -0.3); ps.maxEmitBox = new Vector3(0.3, 0, 0.3);
    ps.minSize = 0.5; ps.maxSize = 1.5;
    ps.minLifeTime = 1.2; ps.maxLifeTime = 2.6;
    ps.minEmitPower = 0.4; ps.maxEmitPower = 1;
    ps.direction1 = new Vector3(-0.3, 1, -0.3); ps.direction2 = new Vector3(0.3, 1.6, 0.3);
    ps.gravity = new Vector3(0, 0.6, 0);
    ps.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    ps.start();
    this.smoke = ps;
  }

  private updateSmoke(): void {
    if (!this.smoke) return;
    const k = Math.max(0, (this.value - 0.4) / 0.6);
    const c = 0.75 - 0.65 * k;
    this.smoke.color1 = new Color4(c, c, c, 0.45 + 0.3 * k);
    this.smoke.color2 = new Color4(c * 0.8, c * 0.8, c * 0.8, 0.35 + 0.3 * k);
    this.smoke.colorDead = new Color4(c, c, c, 0);
    this.smoke.emitRate = 10 + 50 * k;
  }
}
