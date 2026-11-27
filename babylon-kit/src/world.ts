// The map: ground, roads, a house you can walk into (two floors, stairs, a door
// that opens), a garage, tall buildings, a ramp, crates, trees and street lamps.
import {
  Scene, Mesh, MeshBuilder, Vector2, Vector3, Quaternion, Color3, PBRMaterial, Texture, DynamicTexture,
  PhysicsAggregate, PhysicsBody, PhysicsShapeType, PhysicsMotionType, PhysicsPrestepType,
  PointLight, TransformNode, LoadAssetContainerAsync, ShadowGenerator, AbstractMesh, Material, StandardMaterial,
} from '@babylonjs/core';
import { WaterMaterial } from '@babylonjs/materials/water';
import { WATER, QUALITY } from './config';

export interface World {
  update(dt: number, playerPos: Vector3): void;
}

let scene: Scene;
let shadows: ShadowGenerator | null;
const matCache: Record<string, PBRMaterial> = {};

// ---------------------------------------------------------------- materials

function texMat(name: string, file: string, opts: { rough?: number; color?: Color3 } = {}): PBRMaterial {
  if (matCache[name]) return matCache[name];
  const m = new PBRMaterial(name, scene);
  const t = new Texture(`textures/${file}`, scene);
  t.anisotropicFilteringLevel = 8;
  m.albedoTexture = t;
  if (opts.color) m.albedoColor = opts.color;
  m.metallic = 0;
  m.roughness = opts.rough ?? 0.9;
  return (matCache[name] = m);
}

function colorMat(name: string, color: string, rough = 0.6, metal = 0, alpha = 1): PBRMaterial {
  if (matCache[name]) return matCache[name];
  const m = new PBRMaterial(name, scene);
  m.albedoColor = Color3.FromHexString(color).toLinearSpace();
  m.roughness = rough;
  m.metallic = metal;
  if (alpha < 1) { m.alpha = alpha; m.transparencyMode = Material.MATERIAL_ALPHABLEND; m.backFaceCulling = false; }
  return (matCache[name] = m);
}

/** Wood planks, drawn once. */
function woodMat(): PBRMaterial {
  if (matCache.wood) return matCache.wood;
  const t = new DynamicTexture('woodTex', { width: 512, height: 512 }, scene, true);
  const g = t.getContext() as CanvasRenderingContext2D;
  for (let i = 0; i < 8; i++) {
    const l = 38 + ((i * 37) % 13);
    g.fillStyle = `hsl(28, 45%, ${l}%)`;
    g.fillRect(0, i * 64, 512, 64);
    for (let k = 0; k < 40; k++) { // grain
      g.strokeStyle = `hsla(25, 40%, ${l - 10}%, 0.25)`;
      g.beginPath();
      const y = i * 64 + Math.random() * 64;
      g.moveTo(0, y);
      g.bezierCurveTo(170, y + Math.random() * 6 - 3, 340, y + Math.random() * 6 - 3, 512, y);
      g.stroke();
    }
    g.fillStyle = '#2a1a0e';
    g.fillRect(0, i * 64, 512, 2);
    g.fillRect(((i * 211) % 512), i * 64, 2, 64);
  }
  t.update();
  const m = new PBRMaterial('wood', scene);
  m.albedoTexture = t;
  m.roughness = 0.45;
  m.metallic = 0;
  return (matCache.wood = m);
}

/** Building facade: concrete with reflective windows (4 floors x 4 bays per tile). */
function facadeMat(variant: number): PBRMaterial {
  const key = 'facade' + variant;
  if (matCache[key]) return matCache[key];
  const wall = ['#cfc8bb', '#9aa3ad', '#b9876b', '#e2ddd2'][variant % 4];
  const glass = ['#24384d', '#1d2b33', '#2e3b48', '#1b3346'][variant % 4];
  const S = 512, B = S / 4;
  const albedo = new DynamicTexture(key + 'A', { width: S, height: S }, scene, true);
  const orm = new DynamicTexture(key + 'M', { width: S, height: S }, scene, true);
  const a = albedo.getContext() as CanvasRenderingContext2D;
  const o = orm.getContext() as CanvasRenderingContext2D;
  a.fillStyle = wall; a.fillRect(0, 0, S, S);
  o.fillStyle = 'rgb(255, 225, 0)'; o.fillRect(0, 0, S, S); // G = roughness 0.88, B = metal 0
  for (let fy = 0; fy < 4; fy++) {
    for (let fx = 0; fx < 4; fx++) {
      const x = fx * B + 16, y = fy * B + 22, w = B - 32, h = B - 40;
      a.fillStyle = '#00000030'; a.fillRect(x - 4, y - 4, w + 8, h + 10); // frame shadow
      const gr = a.createLinearGradient(x, y, x + w, y + h);
      gr.addColorStop(0, glass); gr.addColorStop(1, '#05080c');
      a.fillStyle = gr; a.fillRect(x, y, w, h);
      a.fillStyle = '#d9d9d9'; a.fillRect(x + w / 2 - 2, y, 4, h); // mullion
      o.fillStyle = 'rgb(255, 40, 0)'; o.fillRect(x, y, w, h); // glass: smooth (reflects the sky)
    }
    a.fillStyle = '#00000022'; a.fillRect(0, fy * B + B - 6, S, 6); // floor line
  }
  albedo.update(); orm.update();
  const m = new PBRMaterial(key, scene);
  m.albedoTexture = albedo;
  m.metallicTexture = orm;
  m.useRoughnessFromMetallicTextureGreen = true;
  m.useMetallnessFromMetallicTextureBlue = true;
  m.useAmbientOcclusionFromMetallicTextureRed = false;
  m.metallic = 1; m.roughness = 1; // multiplied by the texture
  return (matCache[key] = m);
}

// ---------------------------------------------------------------- geometry

/** UVs in meters (world aligned), so textures keep the same size on every box. */
function metersUV(mesh: Mesh, tile: number, offset: Vector3): void {
  const p = mesh.getVerticesData('position')!;
  const n = mesh.getVerticesData('normal')!;
  const uv: number[] = [];
  for (let i = 0; i < p.length / 3; i++) {
    const x = p[i * 3] + offset.x, y = p[i * 3 + 1] + offset.y, z = p[i * 3 + 2] + offset.z;
    const ax = Math.abs(n[i * 3]), ay = Math.abs(n[i * 3 + 1]);
    if (ax > 0.5) uv.push(z / tile, y / tile);
    else if (ay > 0.5) uv.push(x / tile, z / tile);
    else uv.push(x / tile, y / tile);
  }
  mesh.setVerticesData('uv', uv);
}

interface BoxOpts {
  rotY?: number;
  rotX?: number;
  rotZ?: number;
  physics?: boolean;
  shadow?: boolean;
  tile?: number;
  friction?: number;
}

/** Static box from min/max corners (most of the map is built with this). */
function boxMinMax(name: string, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mat: Material, o: BoxOpts = {}): Mesh {
  const size = new Vector3(Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0));
  const pos = new Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return box(name, size, pos, mat, o);
}

function box(name: string, size: Vector3, pos: Vector3, mat: Material, o: BoxOpts = {}): Mesh {
  const m = MeshBuilder.CreateBox(name, { width: size.x, height: size.y, depth: size.z }, scene);
  if (o.tile) metersUV(m, o.tile, o.rotY || o.rotX || o.rotZ ? Vector3.Zero() : pos);
  m.position.copyFrom(pos);
  m.rotation.set(o.rotX ?? 0, o.rotY ?? 0, o.rotZ ?? 0);
  m.material = mat;
  m.receiveShadows = true;
  if (o.shadow !== false) shadows?.addShadowCaster(m, false);
  if (o.physics !== false) new PhysicsAggregate(m, PhysicsShapeType.BOX, { mass: 0, friction: o.friction ?? 0.8, restitution: 0.05 }, scene);
  m.freezeWorldMatrix();
  m.isPickable = false;
  return m;
}

interface Opening { a: number; b: number; bottom: number; top: number }

/**
 * Wall with holes (doors, windows). Runs along X (axis 'x', at z = c) or along Z
 * (axis 'z', at x = c), from s0 to s1, between heights y0 and y0 + h.
 */
function wall(axis: 'x' | 'z', c: number, s0: number, s1: number, y0: number, h: number, openings: Opening[], mat: Material, T = 0.25): void {
  const glass = colorMat('glass', '#6f8fa8', 0.04, 0.1, 0.28);
  const seg = (a: number, b: number, ya: number, yb: number, m: Material, phys = true, t = T) => {
    if (b - a < 0.01 || yb - ya < 0.01) return;
    if (axis === 'x') boxMinMax('wall', a, ya, c - t / 2, b, yb, c + t / 2, m, { tile: 2.5, physics: phys, shadow: m !== glass });
    else boxMinMax('wall', c - t / 2, ya, a, c + t / 2, yb, b, m, { tile: 2.5, physics: phys, shadow: m !== glass });
  };
  let cur = s0;
  for (const op of [...openings].sort((p, q) => p.a - q.a)) {
    seg(cur, op.a, y0, y0 + h, mat);
    seg(op.a, op.b, y0, y0 + op.bottom, mat);
    seg(op.a, op.b, y0 + op.top, y0 + h, mat);
    if (op.bottom > 0) seg(op.a, op.b, y0 + op.bottom, y0 + op.top, glass, true, 0.04); // window pane
    cur = op.b;
  }
  seg(cur, s1, y0, y0 + h, mat);
}

// ---------------------------------------------------------------- the house

interface Door { mesh: Mesh; body: PhysicsBody; hinge: Vector3; width: number; angle: number }
const doors: Door[] = [];

function makeDoor(hinge: Vector3, width: number, height: number): void {
  const mesh = MeshBuilder.CreateBox('door', { width, height, depth: 0.06 }, scene);
  mesh.material = woodMat();
  mesh.rotationQuaternion = Quaternion.Identity();
  mesh.position.set(hinge.x + width / 2, hinge.y + height / 2, hinge.z);
  mesh.receiveShadows = true;
  shadows?.addShadowCaster(mesh, false);
  const knob = MeshBuilder.CreateSphere('knob', { diameter: 0.08 }, scene);
  knob.parent = mesh; knob.position.set(width / 2 - 0.12, 0, -0.06);
  knob.material = colorMat('brass', '#c9a24a', 0.25, 1);
  const agg = new PhysicsAggregate(mesh, PhysicsShapeType.BOX, { mass: 0 }, scene);
  agg.body.setMotionType(PhysicsMotionType.ANIMATED);
  agg.body.disablePreStep = false;
  agg.body.setPrestepType(PhysicsPrestepType.ACTION); // follows the mesh and pushes what it touches
  doors.push({ mesh, body: agg.body, hinge: hinge.clone(), width, angle: 0 });
}

function makeHouse(): void {
  const x0 = 15, x1 = 29, z0 = 17, z1 = 27, H = 3.2, T = 0.25;
  const plaster = colorMat('plaster', '#e8e1d3', 0.85);
  const inner = { x0: x0 + T / 2, x1: x1 - T / 2, z0: z0 + T / 2, z1: z1 - T / 2 };
  const win = (a: number, b: number): Opening => ({ a, b, bottom: 0.9, top: 2.25 });

  // slabs: ground floor, upper floor (with the stairwell hole), roof
  boxMinMax('floor0', x0, 0, z0, x1, 0.12, z1, woodMat(), { tile: 3 });
  const hole = { x0: 22.6, x1: 27.6, z0: 25.3 };
  const y1 = H - 0.2;
  boxMinMax('floor1', inner.x0, y1, inner.z0, inner.x1, H, hole.z0, woodMat(), { tile: 3 });
  boxMinMax('floor1', inner.x0, y1, hole.z0, hole.x0, H, inner.z1, woodMat(), { tile: 3 });
  boxMinMax('floor1', hole.x1, y1, hole.z0, inner.x1, H, inner.z1, woodMat(), { tile: 3 });
  boxMinMax('roof', x0 - 0.3, 2 * H, z0 - 0.3, x1 + 0.3, 2 * H + 0.25, z1 + 0.3, colorMat('roof', '#5b5f66', 0.8), { tile: 3 });

  for (let f = 0; f < 2; f++) {
    const y = f * H;
    const front = f === 0
      ? [win(16.2, 18.2), { a: 19.0, b: 20.4, bottom: 0, top: 2.3 }, win(22, 24), win(25.5, 27.5)]
      : [win(16.2, 18.2), win(20, 22.5), win(25.5, 27.5)];
    wall('x', z0, x0, x1, y, H, front, plaster, T);
    wall('x', z1, x0, x1, y, H, [win(17, 19), win(23, 25)], plaster, T);
    wall('z', x0, z0 + T / 2, z1 - T / 2, y, H, [win(20, 23)], plaster, T);
    wall('z', x1, z0 + T / 2, z1 - T / 2, y, H, [win(20, 23)], plaster, T);
  }
  // inner wall on the ground floor (kitchen / living room) with a passage
  wall('z', 24.5, inner.z0, 24.2, 0.12, H - 0.32, [{ a: 19.5, b: 20.8, bottom: 0, top: 2.2 }], colorMat('plaster2', '#d6e3e0', 0.85), 0.12);

  // stairs: 18 steps along +X, from the ground to the upper floor
  const N = 18, rise = H / N, x = hole.x0, run = (hole.x1 - hole.x0) / N;
  for (let i = 0; i < N; i++) {
    boxMinMax('step', x + i * run, 0, hole.z0 + 0.1, x + (i + 1) * run, (i + 1) * rise, inner.z1, woodMat(), { tile: 3, physics: false });
  }
  // the steps are only visual: the feet walk on an invisible ramp (smooth, never blocks)
  const len = hole.x1 - hole.x0, h0 = 0.12, slope = Math.atan2(H - h0, len), th = 0.1;
  const ramp = box('stairRamp', new Vector3(Math.hypot(len, H - h0) + 0.1, th, inner.z1 - hole.z0 - 0.1),
    new Vector3(hole.x0 + len / 2 + Math.sin(slope) * th / 2, h0 + (H - h0) / 2 - Math.cos(slope) * th / 2, (hole.z0 + 0.1 + inner.z1) / 2),
    woodMat(), { rotZ: slope, shadow: false });
  ramp.isVisible = false;
  // railings around the stairwell, upstairs
  const metal = colorMat('rail', '#2b2f36', 0.35, 0.9);
  boxMinMax('rail', hole.x0, H, hole.z0 - 0.04, hole.x1, H + 1.0, hole.z0 + 0.04, metal);
  boxMinMax('rail', hole.x0 - 0.04, H, hole.z0, hole.x0 + 0.04, H + 1.0, inner.z1, metal);

  makeDoor(new Vector3(19.0, 0.12, z0), 1.4, 2.16);

  // furniture (static) and a few boxes you can push (dynamic)
  const dark = colorMat('dark', '#30343b', 0.6);
  const fabric = colorMat('fabric', '#3d6e8f', 0.95);
  boxMinMax('counter', inner.x0, 0.12, 22.5, inner.x0 + 0.65, 1.0, inner.z1, colorMat('counter', '#f0f0f0', 0.3), {});
  boxMinMax('counterTop', inner.x0, 1.0, 22.5, inner.x0 + 0.7, 1.05, inner.z1, colorMat('granite', '#202226', 0.15), {});
  boxMinMax('table', 19.6, 0.82, 20.2, 21.6, 0.87, 21.4, woodMat());
  for (const [lx, lz] of [[19.7, 20.3], [21.5, 20.3], [19.7, 21.3], [21.5, 21.3]]) boxMinMax('leg', lx - 0.04, 0.12, lz - 0.04, lx + 0.04, 0.82, lz + 0.04, dark);
  boxMinMax('sofa', 25.2, 0.12, 18.0, 28.4, 0.6, 19.0, fabric);
  boxMinMax('sofaBack', 25.2, 0.6, 17.4, 28.4, 1.15, 17.9, fabric);
  boxMinMax('tv', 25.6, 0.9, 23.9, 27.8, 2.1, 24.0, colorMat('screen', '#050608', 0.1, 0.5));
  boxMinMax('bed', 16.0, H, 18.0, 18.0, H + 0.55, 20.4, colorMat('sheet', '#eceff3', 0.9));
  boxMinMax('pillow', 16.2, H + 0.55, 18.1, 17.8, H + 0.7, 18.6, colorMat('pillow', '#ffffff', 0.9));
  boxMinMax('wardrobe', 21.0, H, inner.z0, 23.0, H + 2.2, inner.z0 + 0.6, woodMat());
  boxMinMax('desk', 26.4, H + 0.74, 18.0, 28.6, H + 0.78, 19.0, woodMat());

  for (let i = 0; i < 4; i++) dynamicBox(new Vector3(17 + i * 0.7, 0.4 + i * 0.01, 19), 0.5, 6, colorMat('carton', '#b08a5a', 0.95));

  // lamps (warm light inside)
  for (const [lx, ly, lz] of [[21, H - 0.35, 21], [26.5, H - 0.35, 21], [20, 2 * H - 0.35, 22]]) {
    const l = new PointLight('lamp', new Vector3(lx, ly, lz), scene);
    l.diffuse = new Color3(1, 0.85, 0.65);
    l.intensity = 9;
    l.range = 9;
    const bulb = MeshBuilder.CreateSphere('bulb', { diameter: 0.25 }, scene);
    bulb.position.set(lx, ly + 0.1, lz);
    const bm = colorMat('bulb', '#fff2d8', 0.5);
    bm.emissiveColor = new Color3(1, 0.9, 0.7);
    bulb.material = bm;
  }
}

function makeGarage(): void {
  const x0 = 31, x1 = 42, z0 = 18, z1 = 28, H = 3.4;
  const m = colorMat('brick', '#8c5a46', 0.9);
  const conc = texMat('conc', 'conc.jpg');
  boxMinMax('gFloor', x0, 0, z0 - 2, x1, 0.04, z1, conc, { tile: 4 });
  wall('x', z1, x0, x1, 0, H, [], m);
  wall('z', x0, z0, z1, 0, H, [win(21, 24)], m);
  wall('z', x1, z0, z1, 0, H, [], m);
  boxMinMax('gRoof', x0 - 0.2, H, z0 - 0.5, x1 + 0.2, H + 0.25, z1 + 0.2, colorMat('roof', '#5b5f66', 0.8));
  function win(a: number, b: number): Opening { return { a, b, bottom: 1.2, top: 2.4 }; }
}

// ---------------------------------------------------------------- city

function dynamicBox(pos: Vector3, s: number, mass: number, mat: Material): void {
  const m = MeshBuilder.CreateBox('crate', { size: s }, scene);
  m.position.copyFrom(pos);
  m.material = mat;
  m.receiveShadows = true;
  shadows?.addShadowCaster(m, false);
  new PhysicsAggregate(m, PhysicsShapeType.BOX, { mass, friction: 0.7, restitution: 0.1 }, scene);
}

function makeCity(): void {
  const grass = texMat('grass', 'grass.jpg', { rough: 1 });
  const asphalt = texMat('asphalt', 'asphalt.jpg', { rough: 0.85 });
  asphalt.zOffset = -2; // drawn over the ground without flickering
  const pave = texMat('pave', 'pave.jpg', { rough: 0.9 });

  const X1 = WATER.coastX; // the land ends here (sea toward +X)
  boxMinMax('ground', -300, -1, -300, X1, 0, 300, grass, { tile: 6, shadow: false, friction: 0.9 });
  // roads are drawn just above the ground (the ground carries the physics)
  const road = (x0: number, z0: number, x1: number, z1: number) =>
    boxMinMax('road', x0, 0, z0, x1, 0.012, z1, asphalt, { tile: 8, physics: false, shadow: false });
  road(-300, -6, X1 - 4, 6);
  road(-6, -300, 6, 300);
  road(6, -19, 20, -9); // parking
  road(33, 6, 40, 18); // garage drive
  const lineMat = colorMat('line', '#f2f2f2', 0.6);
  lineMat.zOffset = -4;
  for (let i = -290; i < 290; i += 6) {
    if (Math.abs(i) > 8) {
      if (i + 3 < X1 - 6) boxMinMax('line', i, 0.012, -0.08, i + 3, 0.02, 0.08, lineMat, { physics: false, shadow: false });
      boxMinMax('line', -0.08, 0.012, i, 0.08, 0.02, i + 3, lineMat, { physics: false, shadow: false });
    }
  }
  for (let k = 0; k < 4; k++) boxMinMax('pline', 7.2 + k * 3.5, 0.012, -18.5, 7.35 + k * 3.5, 0.02, -13, lineMat, { physics: false, shadow: false });

  // sidewalks (15 cm curbs), with gaps at the crossing and the driveways
  const walk = (x0: number, z0: number, x1: number, z1: number) =>
    boxMinMax('sidewalk', x0, 0, z0, x1, 0.15, z1, pave, { tile: 2, shadow: false });
  for (const s of [-1, 1]) {
    walk(-300, s * 6, -9, s * 9);
    walk(9, s * 6, s > 0 ? 33 : X1 - 4, s * 9);
    if (s > 0) walk(40, 6, X1 - 4, 9);
    walk(s * 6, -300, s * 9, s > 0 ? -20 : -9); // gap: parking entrance
    walk(s * 6, 9, s * 9, 300);
  }

  // tall buildings: [x, z, width, depth, height]
  const blocks: [number, number, number, number, number][] = [
    [-25, 25, 16, 16, 30], [-50, 22, 14, 18, 46], [-24, 52, 18, 14, 22], [-52, 54, 16, 16, 34],
    [-25, -25, 16, 16, 18], [-52, -28, 16, 20, 40], [-26, -56, 20, 14, 26],
    [62, 30, 16, 16, 34], [25, 62, 20, 14, 20], [62, 62, 16, 16, 52],
    [62, -50, 18, 18, 28], [24, -64, 16, 12, 16],
  ];
  blocks.forEach(([x, z, w, d, h], i) => {
    box('building', new Vector3(w, h, d), new Vector3(x, h / 2, z), facadeMat(i), { tile: 12 });
    boxMinMax('rooftop', x - w / 2 - 0.2, h, z - d / 2 - 0.2, x + w / 2 + 0.2, h + 0.5, z + d / 2 + 0.2, colorMat('roof', '#5b5f66', 0.8));
  });

  // jump ramp, rising toward -Z
  const ramp = colorMat('ramp', '#d35400', 0.5);
  box('ramp', new Vector3(6, 0.4, 12), new Vector3(42, 1.0, -26), ramp, { rotX: 0.2 });

  // pyramid of crates to crash into
  const crate = colorMat('crate', '#a8743f', 0.9);
  for (let lvl = 0; lvl < 3; lvl++)
    for (let i = 0; i < 3 - lvl; i++)
      for (let j = 0; j < 3 - lvl; j++)
        dynamicBox(new Vector3(24 + i * 1.02 + lvl * 0.51, 0.5 + lvl * 1.0, -36 + j * 1.02 + lvl * 0.51), 1, 40, crate);

  // street lamps
  const pole = colorMat('pole', '#3a3f46', 0.4, 0.8);
  const head = colorMat('lampHead', '#fffbe8', 0.3);
  head.emissiveColor = new Color3(1, 0.95, 0.8);
  for (let i = -90; i <= 90; i += 30) {
    for (const [x, z] of [[i + 15, 7.4], [i, -7.4], [7.4, i + 15], [-7.4, i]]) {
      if (Math.abs(x) < 10 && Math.abs(z) < 10) continue;
      const c = MeshBuilder.CreateCylinder('pole', { height: 5, diameter: 0.16, tessellation: 10 }, scene);
      c.position.set(x, 2.5, z);
      c.material = pole;
      shadows?.addShadowCaster(c, false);
      new PhysicsAggregate(c, PhysicsShapeType.CYLINDER, { mass: 0 }, scene);
      const h = MeshBuilder.CreateBox('lampHead', { width: 0.5, height: 0.15, depth: 0.3 }, scene);
      h.position.set(x, 5, z);
      h.material = head;
    }
  }
}

/** Beach, sea floor, wooden pier, water surface, helipad. */
function makeSea(sky: AbstractMesh | null): WaterMaterial | StandardMaterial {
  const X1 = WATER.coastX;
  const sand = colorMat('sand', '#d9c59b', 0.95);
  // beach: from the grass down under the water, then the sea floor
  const run = 40, drop = 4.6, a = Math.atan2(drop, run);
  box('beach', new Vector3(Math.hypot(run, drop) + 0.4, 1, 800),
    new Vector3(X1 + run / 2 - 0.5 * Math.sin(a), -drop / 2 - 0.5 * Math.cos(a), 0), sand, { rotZ: -a, shadow: false, friction: 0.9 });
  boxMinMax('seabed', X1 + run - 1, -drop - 2, -400, 900, -drop, 400, sand, { shadow: false });

  // pier on wooden posts
  const wood = woodMat();
  boxMinMax('pier', X1 - 10, 0.12, -24, X1 + 42, 0.36, -20, wood, { tile: 3 });
  for (let x = X1 - 6; x <= X1 + 42; x += 4) {
    for (const z of [-23.8, -20.2]) {
      const p = MeshBuilder.CreateCylinder('post', { height: 6, diameter: 0.28, tessellation: 8 }, scene);
      p.position.set(x, -2.8, z);
      p.material = wood;
      shadows?.addShadowCaster(p, false);
    }
  }
  boxMinMax('rail', X1 + 2, 0.36, -24, X1 + 42, 1.3, -23.9, wood, {});

  // water: reflects the sky, animated ripples (cheap version in low quality)
  const water = MeshBuilder.CreateGround('sea', { width: 900, height: 900, subdivisions: 4 }, scene);
  water.position.set(X1 + 440, WATER.level, 0);
  water.isPickable = false;
  let mat: WaterMaterial | StandardMaterial;
  if (QUALITY !== 'low') {
    const wm = new WaterMaterial('sea', scene, new Vector2(1024, 1024));
    wm.bumpTexture = new Texture('textures/waterbump.png', scene);
    wm.windForce = -6;
    wm.waveHeight = 0;
    wm.bumpHeight = 0.18;
    wm.waveLength = 0.08;
    wm.windDirection = new Vector2(1, 0.6);
    wm.waterColor = new Color3(0.03, 0.22, 0.32);
    wm.colorBlendFactor = 0.3;
    wm.backFaceCulling = true;
    if (sky) wm.addToRenderList(sky);
    mat = wm;
  } else {
    const sm = new StandardMaterial('sea', scene);
    sm.diffuseColor = new Color3(0.02, 0.13, 0.2);
    sm.specularColor = new Color3(0.5, 0.5, 0.5);
    sm.specularPower = 64;
    const bump = new Texture('textures/waterbump.png', scene);
    bump.uScale = bump.vScale = 60;
    sm.bumpTexture = bump;
    sm.alpha = 0.92;
    mat = sm;
  }
  water.material = mat;

  // helipad
  const pad = MeshBuilder.CreateCylinder('helipad', { height: 0.03, diameter: 14, tessellation: 40 }, scene);
  pad.position.set(44, 0.015, -48);
  pad.material = colorMat('pad', '#3b3f45', 0.8);
  pad.receiveShadows = true;
  const white = colorMat('line', '#f2f2f2', 0.6);
  boxMinMax('H', 42.2, 0.03, -51, 43, 0.04, -45, white, { physics: false, shadow: false });
  boxMinMax('H', 45, 0.03, -51, 45.8, 0.04, -45, white, { physics: false, shadow: false });
  boxMinMax('H', 43, 0.03, -48.4, 45, 0.04, -47.6, white, { physics: false, shadow: false });
  return mat;
}

async function makeTrees(): Promise<void> {
  const files = ['models/props/palm.glb', 'models/props/tree.glb'];
  const spots: [number, number][] = [];
  for (let i = -80; i <= 80; i += 16) {
    if (Math.abs(i) < 12) continue;
    spots.push([i + 8, -10.2], [-10.2, i + 8]);
    if (i < 0) spots.push([i + 8, 10.2], [10.2, i - 8]);
  }
  // keep the parking lot free
  const free = spots.filter(([x, z]) => !(x > 4 && x < 22 && z > -30 && z < -6));
  spots.length = 0;
  spots.push(...free);
  for (let f = 0; f < files.length; f++) {
    const c = await LoadAssetContainerAsync(files[f], scene);
    spots.forEach(([x, z], i) => {
      if (i % 2 !== f) return;
      const inst = c.instantiateModelsToScene((n) => n, false, { doNotInstantiate: false });
      const holder = new TransformNode('tree', scene);
      const root = inst.rootNodes[0] as TransformNode;
      root.parent = holder;
      holder.position.set(x, 0, z);
      holder.rotation.y = (i * 1.7) % 6.28;
      holder.scaling.setAll(1.5 + ((i * 7) % 5) * 0.12); // ~7 to 9 m tall
      root.getChildMeshes().forEach((m: AbstractMesh) => { m.receiveShadows = true; shadows?.addShadowCaster(m, false); });
      const trunk = MeshBuilder.CreateCylinder('trunk', { height: 3, diameter: 0.4 }, scene);
      trunk.position.set(x, 1.5, z);
      trunk.isVisible = false;
      new PhysicsAggregate(trunk, PhysicsShapeType.CYLINDER, { mass: 0 }, scene);
    });
  }
}

// ---------------------------------------------------------------- build

export async function createWorld(s: Scene, sg: ShadowGenerator | null, sky: AbstractMesh | null = null): Promise<World> {
  scene = s;
  shadows = sg;
  makeCity();
  makeHouse();
  makeGarage();
  const sea = makeSea(sky);
  await makeTrees();

  const tmp = new Vector3();
  return {
    update(dt, playerPos) {
      // low quality sea: ripples slide
      if (sea instanceof StandardMaterial && sea.bumpTexture) { (sea.bumpTexture as Texture).uOffset += dt * 0.01; (sea.bumpTexture as Texture).vOffset += dt * 0.006; }
      for (const d of doors) {
        const center = tmp.set(d.hinge.x + d.width / 2, d.hinge.y, d.hinge.z);
        const near = Vector3.Distance(center, playerPos) < 2.3;
        const target = near ? 1.6 : 0;
        d.angle += Math.sign(target - d.angle) * Math.min(Math.abs(target - d.angle), dt * 2.2);
        // opens inward (+Z): rotation of -angle around Y
        const pos = new Vector3(d.hinge.x + Math.cos(d.angle) * d.width / 2, d.hinge.y + d.mesh.getBoundingInfo().boundingBox.extendSize.y, d.hinge.z + Math.sin(d.angle) * d.width / 2);
        // the ANIMATED body follows the mesh (pre-step ACTION): it pushes what it touches
        d.mesh.position.copyFrom(pos);
        Quaternion.RotationAxisToRef(Vector3.Up(), -d.angle, d.mesh.rotationQuaternion!);
      }
    },
  };
}
