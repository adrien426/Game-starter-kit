// The map: ground, roads, a house you can walk into (two floors, stairs, a door
// that opens), a garage, tall buildings, a ramp, crates, trees and street lamps.
import {
  Scene, Mesh, MeshBuilder, Vector2, Vector3, Quaternion, Color3, PBRMaterial, Texture, DynamicTexture,
  PhysicsAggregate, PhysicsBody, PhysicsShapeType, PhysicsMotionType,
  PointLight, TransformNode, LoadAssetContainerAsync, ShadowGenerator, AbstractMesh, Material, StandardMaterial,
} from '@babylonjs/core';
import { WaterMaterial } from '@babylonjs/materials/water';
import { WATER, QUALITY, FOOTBALL, WEAPONS, SEA, AIRPORT, POLICE } from './config';
import { makeGun, placeGun } from './weapons';
import { POOLS } from './water';

export interface World {
  update(dt: number, playerPos: Vector3): void;
  hint: string; // e.g. "elevator: stay on it"
}

let scene: Scene;
let shadows: ShadowGenerator | null;

/** Street lamps: a fast car knocks them over. */
export interface Lamp { pole: Mesh; head: Mesh; agg: PhysicsAggregate; x: number; z: number; broken: boolean }
export const lamps: Lamp[] = [];

/** The lamp falls: its fixed collider becomes a free body pushed by the car. */
export function breakLamp(l: Lamp, push: Vector3): void {
  if (l.broken) return;
  l.broken = true;
  l.agg.dispose();
  l.head.setParent(l.pole);
  const agg = new PhysicsAggregate(l.pole, PhysicsShapeType.CYLINDER, { mass: 60, friction: 0.6, restitution: 0.1 }, scene);
  // pushed at the bottom: the top swings and it falls in the car's direction
  agg.body.setLinearVelocity(push.scale(0.6).add(new Vector3(0, 1.5, 0)));
  agg.body.setAngularVelocity(new Vector3(push.z, 0, -push.x).scale(0.35));
  l.agg = agg;
}

// ---------------------------------------------------------------- map data (mini-map, GPS)

/** Axis-aligned rectangle on the ground: x0, z0, x1, z1 (meters). */
export type Rect = [number, number, number, number];
export interface MapIcon { x: number; z: number; label: string; color: string; name: string }
/** What the mini-map draws, filled while the world is built. */
export const MAP = {
  land: [] as Rect[],
  sand: [] as Rect[],
  roads: [] as Rect[],
  walks: [] as Rect[],
  buildings: [] as Rect[],
  wood: [] as Rect[],
  pads: [] as { x: number; z: number; r: number }[],
  /** Road centre lines for the GPS: [x0, z0, x1, z1]. */
  lanes: [] as Rect[],
  icons: [] as MapIcon[],
  /** Sea: everything east of this x. */
  coastX: WATER.coastX,
  bounds: [-300, -300, WATER.coastX + 160, 300] as Rect,
};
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
  // moved with setTargetTransform: the body reaches it with a velocity (pushes what it touches)
  doors.push({ mesh, body: agg.body, hinge: hinge.clone(), width, angle: 0 });
}

function makeHouse(): void {
  const x0 = 15, x1 = 29, z0 = 17, z1 = 27, H = 3.2, T = 0.25;
  MAP.buildings.push([x0, z0, x1, z1]);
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
  MAP.buildings.push([x0, z0, x1, z1]);
  const m = colorMat('brick', '#8c5a46', 0.9);
  const conc = texMat('conc', 'conc.jpg');
  boxMinMax('gFloor', x0, 0, z0 - 2, x1, 0.04, z1, conc, { tile: 4 });
  wall('x', z1, x0, x1, 0, H, [], m);
  wall('z', x0, z0, z1, 0, H, [win(21, 24)], m);
  wall('z', x1, z0, z1, 0, H, [], m);
  boxMinMax('gRoof', x0 - 0.2, H, z0 - 0.5, x1 + 0.2, H + 0.25, z1 + 0.2, colorMat('roof', '#5b5f66', 0.8));
  function win(a: number, b: number): Opening { return { a, b, bottom: 1.2, top: 2.4 }; }
}

// ---------------------------------------------------------------- towers you can enter

interface SlidingDoor { panels: { mesh: Mesh; body: PhysicsBody; closed: Vector3; open: Vector3 }[]; center: Vector3; t: number }
interface Elevator { mesh: Mesh; body: PhysicsBody; x: number; z: number; half: number; bottom: number; top: number; y: number; target: number; wait: number; armed: boolean }
const slidingDoors: SlidingDoor[] = [];
const elevators: Elevator[] = [];

/**
 * Tower: a lobby you can walk into (automatic glass door, reception, sofas, plants,
 * ceiling lights) and an elevator at the back that takes you to the roof.
 * Built in a local frame (front = local -Z, toward the nearest road), turned by
 * quarter turns so every box stays axis-aligned.
 */
function makeTower(x: number, z: number, w: number, d: number, h: number, variant: number): void {
  // which side faces the nearest road (roads run along x = 0 and z = 0)
  const k = Math.abs(z) - d / 2 < Math.abs(x) - w / 2 ? (z > 0 ? 0 : 2) : (x > 0 ? 1 : 3);
  const hw = k % 2 ? d / 2 : w / 2, hd = k % 2 ? w / 2 : d / 2;
  MAP.buildings.push([x - hw, z - hd, x + hw, z + hd]);
  const toWorld = (lx: number, lz: number): [number, number] =>
    k === 0 ? [x + lx, z + lz] : k === 1 ? [x + lz, z - lx] : k === 2 ? [x - lx, z - lz] : [x - lz, z + lx];
  const B = (name: string, lx0: number, y0: number, lz0: number, lx1: number, y1: number, lz1: number, mat: Material, o: BoxOpts = {}) => {
    const [ax, az] = toWorld(lx0, lz0), [bx, bz] = toWorld(lx1, lz1);
    return boxMinMax(name, Math.min(ax, bx), y0, Math.min(az, bz), Math.max(ax, bx), y1, Math.max(az, bz), mat, o);
  };
  const T = 0.35, LH = 4.6;
  const facade = facadeMat(variant);
  const stone = colorMat('lobbyStone', '#bdb6aa', 0.6);
  const floorMat = colorMat('lobbyFloor', '#a39d92', 0.3); // polished stone
  const glass = colorMat('glass', '#6f8fa8', 0.04, 0.1, 0.28);
  const dark = colorMat('dark', '#30343b', 0.6);
  const shaftX = 1.45, SZ0 = hd - T - 2.9, SZ1 = hd - T; // elevator shaft (local)

  // floor
  B('lobbyFloor', -hw, 0, -hd, hw, 0.08, hd, floorMat, { tile: 2, shadow: false });
  // walls of the lobby (front: door + shop windows, sides: windows, back: solid)
  const wallL = (axis: 'x' | 'z', c: number, s0: number, s1: number, ops: Opening[]) => {
    const seg = (a: number, b: number, y0: number, y1: number, m: Material = stone, t = T) => {
      if (b - a < 0.01 || y1 - y0 < 0.01) return;
      if (axis === 'x') B('lobbyWall', a, y0, c - t / 2, b, y1, c + t / 2, m, { tile: 2.5, shadow: m !== glass });
      else B('lobbyWall', c - t / 2, y0, a, c + t / 2, y1, b, m, { tile: 2.5, shadow: m !== glass });
    };
    let cur = s0;
    for (const op of [...ops].sort((p, q) => p.a - q.a)) {
      seg(cur, op.a, 0, LH);
      seg(op.a, op.b, 0, op.bottom);
      seg(op.a, op.b, op.top, LH);
      if (op.bottom > 0) seg(op.a, op.b, op.bottom, op.top, glass, 0.05);
      cur = op.b;
    }
    seg(cur, s1, 0, LH);
  };
  const shop = (a: number, b: number): Opening => ({ a, b, bottom: 0.45, top: 3.9 });
  wallL('x', -hd + T / 2, -hw, hw, [shop(-hw + 0.9, -2.3), { a: -1.7, b: 1.7, bottom: 0, top: 3.3 }, shop(2.3, hw - 0.9)]);
  wallL('x', hd - T / 2, -hw, hw, []);
  wallL('z', -hw + T / 2, -hd + T, hd - T, [shop(-hd + 1.2, Math.min(hd - 4.5, -hd + 8))]);
  wallL('z', hw - T / 2, -hd + T, hd - T, [shop(-hd + 1.2, Math.min(hd - 4.5, -hd + 8))]);

  // ceiling, floors above (solid), roof: all with a hole for the elevator shaft
  const withHole = (name: string, y0: number, y1: number, m: Material, tile: number, shadow = true) => {
    B(name, -hw, y0, -hd, hw, y1, SZ0, m, { tile, shadow });
    B(name, -hw, y0, SZ0, -shaftX, y1, hd, m, { tile, shadow });
    B(name, shaftX, y0, SZ0, hw, y1, hd, m, { tile, shadow });
    B(name, -shaftX, y0, SZ1, shaftX, y1, hd, m, { tile, shadow });
  };
  withHole('ceiling', LH, LH + 0.3, stone, 3, false);
  withHole('tower', LH + 0.3, h, facade, 12);
  const roofMat = colorMat('roof', '#5b5f66', 0.8);
  withHole('roof', h, h + 0.4, roofMat, 3);
  // parapet and railings around the shaft on the roof
  B('parapet', -hw, h + 0.4, -hd, hw, h + 1.4, -hd + 0.25, roofMat);
  B('parapet', -hw, h + 0.4, hd - 0.25, hw, h + 1.4, hd, roofMat);
  B('parapet', -hw, h + 0.4, -hd, -hw + 0.25, h + 1.4, hd, roofMat);
  B('parapet', hw - 0.25, h + 0.4, -hd, hw, h + 1.4, hd, roofMat);
  B('rail', -shaftX - 0.08, h + 0.4, SZ0, -shaftX, h + 1.4, SZ1, dark);
  B('rail', shaftX, h + 0.4, SZ0, shaftX + 0.08, h + 1.4, SZ1, dark);
  // shaft walls in the lobby, with the elevator doorway
  const steel = colorMat('steel', '#9aa3ad', 0.25, 0.9);
  B('shaft', -shaftX - 0.2, 0, SZ0, -shaftX, LH, SZ1, steel);
  B('shaft', shaftX, 0, SZ0, shaftX + 0.2, LH, SZ1, steel);
  B('shaft', -shaftX - 0.2, 2.7, SZ0 - 0.2, shaftX + 0.2, LH, SZ0, steel);
  B('shaft', -shaftX - 0.2, 0, SZ0 - 0.2, -1.0, 2.7, SZ0, steel);
  B('shaft', 1.0, 0, SZ0 - 0.2, shaftX + 0.2, 2.7, SZ0, steel);

  // the elevator platform (moves with the player on it)
  const [ex, ez] = toWorld(0, (SZ0 + SZ1) / 2);
  const plat = MeshBuilder.CreateBox('elevator', { width: 2.75, height: 0.2, depth: 2.75 }, scene);
  plat.position.set(ex, 0, ez);
  plat.material = colorMat('elevatorFloor', '#3c4148', 0.4, 0.6);
  plat.receiveShadows = true;
  const pa = new PhysicsAggregate(plat, PhysicsShapeType.BOX, { mass: 0 }, scene);
  pa.body.setMotionType(PhysicsMotionType.ANIMATED);
  // moved with setTargetTransform: the controller rides it smoothly
  const glow = MeshBuilder.CreateBox('elevatorLight', { width: 2.0, height: 0.04, depth: 2.0 }, scene);
  glow.parent = plat;
  glow.position.y = 0.1;
  const gm = colorMat('elevatorGlow', '#bfe3ff', 0.5);
  gm.emissiveColor = new Color3(0.35, 0.55, 0.75);
  glow.material = gm;
  elevators.push({ mesh: plat, body: pa.body, x: ex, z: ez, half: 1.3, bottom: -0.02, top: h + 0.3, y: -0.02, target: -0.02, wait: 0, armed: true });

  // furniture: reception desk, sofas, plants, rug, ceiling lights
  const wood = woodMat();
  const fabric = colorMat('lobbyFabric', ['#7a3b3b', '#3d6e8f', '#556b2f', '#5b4a7a'][variant % 4], 0.95);
  B('desk', hw - 4.6, 0.08, -hd + 2.6, hw - 1.4, 1.1, -hd + 3.4, wood, {});
  B('deskTop', hw - 4.7, 1.1, -hd + 2.5, hw - 1.3, 1.16, -hd + 3.5, colorMat('granite', '#202226', 0.15), {});
  B('sofa', -hw + 1.0, 0.08, -2.2, -hw + 2.0, 0.55, 2.2, fabric, {});
  B('sofaBack', -hw + 0.6, 0.08, -2.2, -hw + 1.0, 1.05, 2.2, fabric, {});
  B('table', -hw + 2.6, 0.08, -1.0, -hw + 3.8, 0.5, 1.0, dark, {});
  B('rug', -hw + 0.8, 0.08, -3, -hw + 5, 0.1, 3, colorMat('rug', '#8c7a5b', 1), { physics: false, shadow: false });
  const leaves = colorMat('leaves', '#2f6b2a', 0.9);
  for (const [px, pz] of [[-hw + 1, -hd + 1], [hw - 1, -hd + 1], [-hw + 1, hd - 1.2], [hw - 1, hd - 1.2]]) {
    const [wx, wz] = toWorld(px, pz);
    const pot = MeshBuilder.CreateCylinder('pot', { height: 0.6, diameterTop: 0.6, diameterBottom: 0.45 }, scene);
    pot.position.set(wx, 0.38, wz);
    pot.material = stone;
    new PhysicsAggregate(pot, PhysicsShapeType.CYLINDER, { mass: 0 }, scene);
    const leaf = MeshBuilder.CreateSphere('plant', { diameter: 1.1, segments: 6 }, scene);
    leaf.position.set(wx, 1.15, wz);
    leaf.scaling.y = 1.3;
    leaf.material = leaves;
  }
  const lamp = colorMat('ceilingLight', '#fffaf0', 0.5);
  lamp.emissiveColor = new Color3(1, 0.95, 0.85);
  for (let lx = -hw + 3; lx <= hw - 3; lx += 4.5)
    for (let lz = -hd + 3; lz <= SZ0 - 1; lz += 4.5)
      B('ceilingLight', lx - 0.8, LH - 0.04, lz - 0.8, lx + 0.8, LH, lz + 0.8, lamp, { physics: false, shadow: false });

  // automatic sliding glass doors
  const panelMat = colorMat('doorGlass', '#8fb3c9', 0.05, 0.2, 0.35);
  const frame = colorMat('doorFrame', '#2b2f36', 0.35, 0.9);
  const [dcx, dcz] = toWorld(0, -hd + T / 2);
  const door: SlidingDoor = { panels: [], center: new Vector3(dcx, 1.0, dcz), t: 0 };
  for (const side of [-1, 1]) {
    const [cx, cz] = toWorld(side * 0.85, -hd + T / 2);
    const [ox, oz] = toWorld(side * 2.35, -hd + T / 2);
    const m = MeshBuilder.CreateBox('slideDoor', k % 2 ? { width: 0.06, height: 3.2, depth: 1.7 } : { width: 1.7, height: 3.2, depth: 0.06 }, scene);
    m.position.set(cx, 1.68, cz);
    m.material = panelMat;
    const fr = MeshBuilder.CreateBox('doorFrame', k % 2 ? { width: 0.08, height: 0.12, depth: 1.7 } : { width: 1.7, height: 0.12, depth: 0.08 }, scene);
    fr.parent = m;
    fr.position.y = 1.55;
    fr.material = frame;
    const agg = new PhysicsAggregate(m, PhysicsShapeType.BOX, { mass: 0 }, scene);
    agg.body.setMotionType(PhysicsMotionType.ANIMATED);
    door.panels.push({ mesh: m, body: agg.body, closed: new Vector3(cx, 1.68, cz), open: new Vector3(ox, 1.68, oz) });
  }
  slidingDoors.push(door);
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
  MAP.land.push([-300, -300, X1, 300]);
  // roads are drawn just above the ground (the ground carries the physics)
  const road = (x0: number, z0: number, x1: number, z1: number) => {
    MAP.roads.push([x0, z0, x1, z1]);
    boxMinMax('road', x0, 0, z0, x1, 0.012, z1, asphalt, { tile: 8, physics: false, shadow: false });
  };
  road(-300, -6, X1 - 4, 6);
  road(-6, -300, 6, 300);
  road(6, -19, 20, -9); // parking
  road(33, 6, 40, 18); // garage drive
  MAP.lanes.push([-300, 0, X1 - 4, 0], [0, -300, 0, 300], [0, -14, 18, -14], [36.5, 0, 36.5, 22]);
  MAP.icons.push(
    { x: 13, z: -22, label: 'P', color: '#3d7bd9', name: 'Parking' },
    { x: 36.5, z: 24, label: 'G', color: '#e08a1e', name: 'Garage' },
    { x: 22, z: 30, label: '⌂', color: '#4caf50', name: 'Maison' },
  );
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
  const walk = (x0: number, z0: number, x1: number, z1: number) => {
    MAP.walks.push([Math.min(x0, x1), Math.min(z0, z1), Math.max(x0, x1), Math.max(z0, z1)]);
    boxMinMax('sidewalk', x0, 0, z0, x1, 0.15, z1, pave, { tile: 2, shadow: false });
  };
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
    [88, 50, 16, 16, 34], [25, 62, 20, 14, 20], [62, 62, 16, 16, 52],
    [62, -50, 18, 18, 28], [24, -64, 16, 12, 16],
  ];
  blocks.forEach(([x, z, w, d, h], i) => makeTower(x, z, w, d, h, i));

  // jump ramp, rising toward -Z
  const ramp = colorMat('ramp', '#d35400', 0.5);
  box('ramp', new Vector3(6, 0.4, 12), new Vector3(20, 1.0, -100), ramp, { rotX: 0.2 }); // south of the city, in the open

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
      const agg = new PhysicsAggregate(c, PhysicsShapeType.CYLINDER, { mass: 0 }, scene);
      const h = MeshBuilder.CreateBox('lampHead', { width: 0.5, height: 0.15, depth: 0.3 }, scene);
      h.position.set(x, 5, z);
      h.material = head;
      lamps.push({ pole: c, head: h, agg, x, z, broken: false });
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
  boxMinMax('seabed', X1 + run - 1, -drop - 2, -400, SEA.shelfEnd, -drop, 400, sand, { shadow: false });
  // far out the floor drops to 30 m: room for the submarine, with rocks, corals, weeds and a wreck
  const fall = SEA.deepStart - SEA.shelfEnd, deepDrop = -SEA.deep - drop, fa = Math.atan2(deepDrop, fall);
  box('seaSlope', new Vector3(Math.hypot(fall, deepDrop) + 0.6, 2, 800),
    new Vector3(SEA.shelfEnd + fall / 2 - Math.sin(fa), -drop - deepDrop / 2 - Math.cos(fa), 0), sand, { rotZ: -fa, shadow: false });
  boxMinMax('seabedDeep', SEA.deepStart - 1, SEA.deep - 2, -400, 900, SEA.deep, 400, sand, { shadow: false });
  makeReef();

  // pier on wooden posts
  const wood = woodMat();
  boxMinMax('pier', X1 - 10, 0.12, -24, X1 + 42, 0.36, -20, wood, { tile: 3 });
  // two low steps at the land end: you walk onto the pier, no jump
  boxMinMax('pierStep', X1 - 11.4, 0, -24, X1 - 10, 0.24, -20, wood, { tile: 3, physics: false });
  boxMinMax('pierStep', X1 - 12.8, 0, -24, X1 - 11.4, 0.12, -20, wood, { tile: 3, physics: false });
  // the character controller does not climb box edges well: an invisible ramp under the steps
  const rampLen = 2.8, ra = Math.atan2(0.36, rampLen);
  box('pierRamp', new Vector3(Math.hypot(rampLen, 0.36), 0.1, 4), new Vector3(X1 - 10 - rampLen / 2, 0.18 - 0.05 * Math.cos(ra), -22), wood, { rotZ: ra, shadow: false }).isVisible = false;
  MAP.sand.push([X1, -300, X1 + 4, 300]);
  MAP.wood.push([X1 - 10, -24, X1 + 42, -20]);
  MAP.icons.push({ x: X1 + 24, z: -14, label: '⚓', color: '#1e88e5', name: 'Port' });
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
  MAP.pads.push({ x: 44, z: -48, r: 7 });
  MAP.icons.push({ x: 44, z: -48, label: 'H', color: '#7e57c2', name: 'Héliport' });
  pad.material = colorMat('pad', '#3b3f45', 0.8);
  pad.receiveShadows = true;
  const white = colorMat('line', '#f2f2f2', 0.6);
  boxMinMax('H', 42.2, 0.03, -51, 43, 0.04, -45, white, { physics: false, shadow: false });
  boxMinMax('H', 45, 0.03, -51, 45.8, 0.04, -45, white, { physics: false, shadow: false });
  boxMinMax('H', 43, 0.03, -48.4, 45, 0.04, -47.6, white, { physics: false, shadow: false });
  return mat;
}

/** The airfield: a runway with its markings, a taxiway, a hangar, a control tower, a windsock. */
function makeAirport(): void {
  const { x0, x1, z, width: W } = AIRPORT;
  const asphalt = colorMat('runway', '#3a3d42', 0.85);
  asphalt.zOffset = -2;
  boxMinMax('runway', x0, 0, z - W / 2, x1, 0.02, z + W / 2, asphalt, { physics: false, shadow: false });
  MAP.roads.push([x0, z - W / 2, x1, z + W / 2]);
  const white = colorMat('rwLine', '#f4f4f4', 0.6);
  white.zOffset = -4;
  for (let x = x0 + 30; x < x1 - 30; x += 18) boxMinMax('rwLine', x, 0.02, z - 0.4, x + 9, 0.03, z + 0.4, white, { physics: false, shadow: false });
  for (const xe of [x0 + 4, x1 - 22]) for (let k = -5; k <= 5; k++) if (k) boxMinMax('rwBar', xe, 0.02, z + k * 2.4 - 0.6, xe + 18, 0.03, z + k * 2.4 + 0.6, white, { physics: false, shadow: false });
  // apron, hangar, tower (south of the runway, toward the city), a road to the main avenue
  const a0 = z - W / 2 - 45, a1 = z - W / 2;
  boxMinMax('apron', x0 + 20, 0, a0, x0 + 110, 0.02, a1, asphalt, { physics: false, shadow: false });
  MAP.roads.push([x0 + 20, a0, x0 + 110, a1], [x1 - 6, z - 3, -6, z + 3]);
  boxMinMax('airRoad', x1 - 6, 0, z - 3, -6, 0.02, z + 3, asphalt, { physics: false, shadow: false });
  makeShop(x0 + 22, a0 - 20, x0 + 58, a0, 'maxZ', [x0 + 24, x0 + 56], 8, '#8d969e', '#5f646b', 'HANGAR', ['#102030', '#ffd54f']);
  const tw = colorMat('tower', '#d9dde1', 0.6), glass = colorMat('towerGlass', '#2a4a60', 0.1, 0.3);
  boxMinMax('tower', x0 + 70, 0, a0 - 10, x0 + 76, 14, a0 - 4, tw, {});
  boxMinMax('towerCab', x0 + 68.5, 14, a0 - 11.5, x0 + 77.5, 17.5, a0 - 2.5, glass, {});
  boxMinMax('towerRoof', x0 + 68, 17.5, a0 - 12, x0 + 78, 18, a0 - 2, tw, {});
  const pole = MeshBuilder.CreateCylinder('sockPole', { height: 6, diameter: 0.12 }, scene);
  pole.position.set(x1 - 10, 3, z - W / 2 - 4); pole.material = colorMat('pole2', '#777', 0.5);
  const sock = MeshBuilder.CreateCylinder('sock', { height: 2.4, diameterTop: 0.25, diameterBottom: 0.6, tessellation: 12 }, scene);
  sock.rotation.z = Math.PI / 2; sock.position.set(x1 - 11.2, 5.7, z - W / 2 - 4); sock.material = colorMat('sockMat', '#ff6d00', 0.6);
  MAP.icons.push({ x: (x0 + x1) / 2, z, label: '✈', color: '#546e7a', name: 'Aéroport' });
}

/**
 * Swimming pool, north-west of the centre: a hall with a 22 x 13 m pool. The decks around it are
 * raised (1.6 m) so the pool sits on the ground: stairs at the entrance, the water 1.45 m deep.
 * Swim, sprint to go faster, Space against the side to climb out.
 */
function makePool(): void {
  const [x0, z0, x1, z1] = [-98, 14, -64, 38];
  const H = 6, deck = 1.6, level = 1.45;
  const [px0, pz0, px1, pz1] = [-92, 20, -70, 33]; // the pool
  const wallMat = colorMat('poolWall', '#e8eef2', 0.7);
  const tile = colorMat('poolTile', '#dfe9ee', 0.35);
  const blue = colorMat('poolBlue', '#3aa6d0', 0.25);
  // walls (door toward the road), roof, light
  wall('x', z1, x0, x1, 0, H, [], wallMat);
  wall('z', x0, z0, z1, 0, H, [], wallMat);
  wall('z', x1, z0, z1, 0, H, [], wallMat);
  wall('x', z0, x0, x1, 0, H, [{ a: -84.5, b: -78.5, bottom: 0, top: 3.4 }], wallMat);
  boxMinMax('poolRoof', x0 - 0.3, H, z0 - 0.3, x1 + 0.3, H + 0.3, z1 + 0.3, colorMat('roof', '#5b5f66', 0.8));
  boxMinMax('poolLobby', x0, 0, z0, x1, 0.04, pz0 - 2, tile, { shadow: false });
  // the decks around the pool (raised) and the pool floor
  boxMinMax('poolDeck', x0, 0, pz0 - 2, x1, deck, pz0, tile, { tile: 1 });
  boxMinMax('poolDeck', x0, 0, pz1, x1, deck, z1, tile, { tile: 1 });
  boxMinMax('poolDeck', x0, 0, pz0, px0, deck, pz1, tile, { tile: 1 });
  boxMinMax('poolDeck', px1, 0, pz0, x1, deck, pz1, tile, { tile: 1 });
  boxMinMax('poolFloor', px0, 0, pz0, px1, 0.03, pz1, blue, { shadow: false });
  // blue lines on the floor (lanes)
  const line = colorMat('poolLine', '#1d5f80', 0.4);
  for (let z = pz0 + 2.6; z < pz1 - 1; z += 2.6) boxMinMax('poolLine', px0 + 1.5, 0.03, z - 0.12, px1 - 1.5, 0.04, z + 0.12, line, { physics: false, shadow: false });
  // stairs from the lobby up to the deck (the feet walk on an invisible ramp)
  const run = 3.2, sx0 = -84, sx1 = -79;
  for (let k = 0; k < 8; k++) boxMinMax('poolStep', sx0, 0, pz0 - 2 - run + (k * run) / 8, sx1, (deck * (k + 1)) / 8, pz0 - 2, tile, { physics: false });
  const ra = Math.atan2(deck, run);
  box('poolRamp', new Vector3(sx1 - sx0, 0.1, Math.hypot(run, deck)), new Vector3((sx0 + sx1) / 2, deck / 2 - 0.05, pz0 - 2 - run / 2), tile, { rotX: -ra, shadow: false }).isVisible = false;
  // the water
  const water = MeshBuilder.CreateGround('poolWater', { width: px1 - px0, height: pz1 - pz0 }, scene);
  water.position.set((px0 + px1) / 2, level, (pz0 + pz1) / 2);
  const wm = new StandardMaterial('poolWaterMat', scene);
  wm.diffuseColor = new Color3(0.2, 0.65, 0.85); wm.specularColor = new Color3(0.6, 0.6, 0.6); wm.alpha = 0.55;
  wm.backFaceCulling = false;
  water.material = wm; water.isPickable = false;
  const light = new PointLight('poolLight', new Vector3((x0 + x1) / 2, H - 0.8, (z0 + z1) / 2), scene);
  light.intensity = 40; light.range = 40;
  POOLS.push({ x0: px0, z0: pz0, x1: px1, z1: pz1, level, deck });
  MAP.buildings.push([x0, z0, x1, z1]);
  MAP.icons.push({ x: (x0 + x1) / 2, z: (z0 + z1) / 2, label: '🏊', color: '#0288d1', name: 'Piscine' });
  // a sign over the door
  const sgn = MeshBuilder.CreatePlane('poolSign', { width: 8, height: 1.4 }, scene);
  sgn.position.set(-81.5, H - 0.9, z0 - 0.2);
  const sm = new StandardMaterial('poolSignMat', scene);
  sm.emissiveTexture = signTexture('PISCINE', '#01579b', '#e1f5fe'); sm.diffuseColor = Color3.Black(); sm.disableLighting = true;
  sgn.material = sm; sgn.isPickable = false;
}

/** The boxing hall: a real ring (model from the 3D repository); the pad in front starts a fight. */
export const RING = { x: -119, z: 28, top: 0.912, half: 3.5, pad: new Vector3(-119, 0, 22) };
async function makeBoxingHall(): Promise<void> {
  const [x0, z0, x1, z1] = [-136, 14, -102, 42];
  makeShop(x0, z0, x1, z1, 'minZ', [-123, -115], 7, '#3a3433', '#6d5d52', 'BOXE', ['#1a1a1a', '#ff5252']);
  MAP.icons.push({ x: RING.x, z: RING.z, label: '🥊', color: '#c62828', name: 'Salle de boxe' });
  const c = await LoadAssetContainerAsync('models/arena/boxing_ring.glb', scene);
  c.addAllToScene();
  const holder = new TransformNode('ring', scene);
  holder.position.set(RING.x, 0, RING.z);
  for (const n of c.rootNodes) n.parent = holder;
  c.meshes.forEach((m) => { m.receiveShadows = true; shadows?.addShadowCaster(m, false); m.isPickable = false; if (m.material) m.material.backFaceCulling = false; });
  // the platform you stand on, and the ropes as invisible walls (nobody falls out)
  const inv = colorMat('ringInv', '#000000');
  boxMinMax('ringFloor', RING.x - 3.9, 0, RING.z - 3.9, RING.x + 3.9, RING.top, RING.z + 3.9, inv, { shadow: false }).isVisible = false;
  const h = RING.half + 0.1, y0 = RING.top, y1 = RING.top + 1.6;
  for (const [a, b, cc, dd] of [[-h, -h, h, -h + 0.1], [-h, h - 0.1, h, h], [-h, -h, -h + 0.1, h], [h - 0.1, -h, h, h]]) {
    boxMinMax('rope', RING.x + a, y0, RING.z + b, RING.x + cc, y1, RING.z + dd, inv, { shadow: false }).isVisible = false;
  }
  // the pad in front of the ring
  const padMat = colorMat('ringPad', '#ff5252', 0.5);
  padMat.emissiveColor = new Color3(0.5, 0.08, 0.08);
  const pd = MeshBuilder.CreateGround('ringPad', { width: 1.4, height: 1.4 }, scene);
  pd.position.set(RING.pad.x, 0.08, RING.pad.z); pd.material = padMat; pd.isPickable = false;
  const light = new PointLight('ringLight', new Vector3(RING.x, 6, RING.z), scene);
  light.intensity = 45; light.range = 20;
}

/** Height of the sea floor at x (see makeSea). */
export function seabedAt(x: number): number {
  const X1 = WATER.coastX, drop = 4.6;
  if (x < X1) return 0;
  if (x < X1 + 40) return (-drop * (x - X1)) / 40;
  if (x < SEA.shelfEnd) return -drop;
  if (x < SEA.deepStart) return -drop + ((SEA.deep + drop) * (x - SEA.shelfEnd)) / (SEA.deepStart - SEA.shelfEnd);
  return SEA.deep;
}

/** Under the sea, far out: rocks, corals, weeds, an old wreck and a treasure chest. */
function makeReef(): void {
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const rock = colorMat('rock', '#5d6064', 0.95);
  const corals = ['#ff6f61', '#ffb74d', '#ba68c8', '#4dd0e1', '#f06292'].map((c, i) => colorMat('coral' + i, c, 0.8));
  const weed = colorMat('weed', '#2e7d32', 0.9);
  const rockSrc = MeshBuilder.CreateIcoSphere('rock', { radius: 1, subdivisions: 1 }, scene);
  rockSrc.material = rock; rockSrc.isVisible = false;
  const weedSrc = MeshBuilder.CreateCylinder('weed', { height: 1, diameterTop: 0.02, diameterBottom: 0.12, tessellation: 5 }, scene);
  weedSrc.material = weed; weedSrc.isVisible = false;
  const coralSrc = corals.map((m, i) => { const c = MeshBuilder.CreateSphere('coral' + i, { diameter: 1, segments: 4 }, scene); c.material = m; c.isVisible = false; return c; });
  for (let i = 0; i < 140; i++) {
    const x = SEA.deepStart + 5 + rnd() * 160, z = -110 + rnd() * 220, y = SEA.deep;
    const k = rnd();
    if (k < 0.3) {
      const r = rockSrc.createInstance('rock'); const s = 0.8 + rnd() * 2.5;
      r.position.set(x, y + s * 0.3, z); r.scaling.set(s * (0.8 + rnd() * 0.6), s * 0.7, s); r.rotation.y = rnd() * 6;
    } else if (k < 0.65) {
      for (let j = 0; j < 5; j++) {
        const w = weedSrc.createInstance('weed'); const h = 1.5 + rnd() * 3;
        w.position.set(x + rnd() * 1.5, y + h / 2, z + rnd() * 1.5); w.scaling.set(1, h, 1); w.rotation.z = (rnd() - 0.5) * 0.3;
      }
    } else {
      const c = coralSrc[Math.floor(rnd() * coralSrc.length)].createInstance('coral'); const s = 0.6 + rnd() * 1.4;
      c.position.set(x, y + s * 0.3, z); c.scaling.set(s, s * (0.6 + rnd()), s);
    }
  }
  // the wreck of an old wooden boat, half buried, and a chest
  const wood = colorMat('wreck', '#4e3b2a', 0.95);
  const wx = SEA.deepStart + 40, wz = 10, wy = SEA.deep;
  boxMinMax('wreckHull', wx - 9, wy, wz - 2.5, wx + 9, wy + 2.2, wz - 2.2, wood, {});
  boxMinMax('wreckHull', wx - 9, wy, wz + 2.2, wx + 7, wy + 1.6, wz + 2.5, wood, {});
  boxMinMax('wreckDeck', wx - 9, wy + 0.3, wz - 2.3, wx + 6, wy + 0.5, wz + 2.3, wood, {});
  const mast = MeshBuilder.CreateCylinder('wreckMast', { height: 9, diameter: 0.4 }, scene);
  mast.material = wood; mast.position.set(wx - 2, wy + 3.5, wz); mast.rotation.z = 0.6;
  const chest = colorMat('chest', '#8d6e63', 0.6), gold = colorMat('gold', '#ffca28', 0.25, 0.9);
  boxMinMax('chest', wx + 3, wy + 0.5, wz - 0.5, wx + 4.2, wy + 1.3, wz + 0.4, chest, {});
  boxMinMax('chestGold', wx + 3.05, wy + 1.3, wz - 0.45, wx + 4.15, wy + 1.4, wz + 0.35, gold, { physics: false });
  MAP.icons.push({ x: wx, z: wz, label: '💰', color: '#ffb300', name: 'Épave (sous l\'eau)' });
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

// ---------------------------------------------------------------- football stadium

/** The yellow square that starts a match. */
export const footballEntry = { pos: new Vector3(FOOTBALL.entry[0], 0, FOOTBALL.entry[1]), half: 1.6, mesh: null as Mesh | null };

function pitchTexture(): DynamicTexture {
  const [PL, PW] = FOOTBALL.pitch, M = 3.5; // pitch + margin (m)
  const W = 2048, H = Math.round(W * (PW + 2 * M) / (PL + 2 * M));
  const k = W / (PL + 2 * M);
  const t = new DynamicTexture('pitchTex', { width: W, height: H }, scene, true);
  const g = t.getContext() as CanvasRenderingContext2D;
  // mowing stripes
  for (let i = 0; i < 14; i++) {
    g.fillStyle = i % 2 ? '#3f8a35' : '#468f3a';
    g.fillRect((i * W) / 14, 0, W / 14 + 1, H);
  }
  g.strokeStyle = 'rgba(245,245,245,0.92)';
  g.lineWidth = Math.max(2, 0.12 * k);
  const X = (x: number) => (x + PL / 2 + M) * k, Y = (z: number) => (z + PW / 2 + M) * k;
  const rect = (x0: number, z0: number, x1: number, z1: number) => g.strokeRect(X(x0), Y(z0), X(x1) - X(x0), Y(z1) - Y(z0));
  rect(-PL / 2, -PW / 2, PL / 2, PW / 2);
  g.beginPath(); g.moveTo(X(0), Y(-PW / 2)); g.lineTo(X(0), Y(PW / 2)); g.stroke();
  g.beginPath(); g.arc(X(0), Y(0), 9.15 * k, 0, Math.PI * 2); g.stroke();
  for (const sd of [-1, 1]) {
    const gx = sd * PL / 2;
    rect(Math.min(gx, gx - sd * 16.5), -20.16, Math.max(gx, gx - sd * 16.5), 20.16);
    rect(Math.min(gx, gx - sd * 5.5), -9.16, Math.max(gx, gx - sd * 5.5), 9.16);
    const px = gx - sd * 11;
    g.fillStyle = 'rgba(245,245,245,0.92)';
    g.beginPath(); g.arc(X(px), Y(0), 0.2 * k, 0, Math.PI * 2); g.fill();
    // the "D": part of the 9.15 m circle outside the box
    const a = Math.acos(5.5 / 9.15);
    g.beginPath();
    if (sd > 0) g.arc(X(px), Y(0), 9.15 * k, Math.PI - a, Math.PI + a);
    else g.arc(X(px), Y(0), 9.15 * k, -a, a);
    g.stroke();
  }
  g.fillStyle = 'rgba(245,245,245,0.92)';
  g.beginPath(); g.arc(X(0), Y(0), 0.25 * k, 0, Math.PI * 2); g.fill();
  t.update();
  return t;
}

function netTexture(): DynamicTexture {
  const t = new DynamicTexture('netTex', { width: 128, height: 128 }, scene, true);
  const g = t.getContext() as CanvasRenderingContext2D;
  g.clearRect(0, 0, 128, 128);
  g.strokeStyle = 'rgba(255,255,255,0.9)';
  g.lineWidth = 2;
  for (let i = 0; i <= 128; i += 16) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 128); g.stroke(); g.beginPath(); g.moveTo(0, i); g.lineTo(128, i); g.stroke(); }
  t.hasAlpha = true;
  t.update();
  return t;
}

async function makeStadium(): Promise<void> {
  const [cx, cz] = FOOTBALL.center, [PL, PW] = FOOTBALL.pitch, G = FOOTBALL.goal;
  const [ox0, oz0, ox1, oz1] = FOOTBALL.outer;
  // stands: Fc27's stadium, 68 m wide pitch once scaled
  const c = await LoadAssetContainerAsync('models/football/stadium.glb', scene);
  c.addAllToScene();
  const holder = new TransformNode('stadium', scene);
  const S = 68 / 137;
  holder.position.set(cx, -3.0 * S - 0.06, cz);
  holder.scaling.setAll(S);
  for (const n of c.rootNodes) n.parent = holder;
  holder.computeWorldMatrix(true);
  for (const m of c.meshes) {
    if (/Goal_Post/.test(m.name)) { m.setEnabled(false); continue; }
    m.isPickable = false;
    if (m.material) m.material.backFaceCulling = false;
    // the outer walls are plain white in the model: blue-grey concrete instead
    if (m.material?.name === 'Roof_Walls') { const pm = m.material as PBRMaterial; pm.albedoColor = Color3.FromHexString('#7f8fa3').toLinearSpace(); pm.roughness = 0.85; }
    m.computeWorldMatrix(true);
    m.freezeWorldMatrix(); // never moves: skip its matrix every frame
  }
  // pitch
  const M = 3.5;
  const pitch = MeshBuilder.CreateGround('pitch', { width: PL + 2 * M, height: PW + 2 * M }, scene);
  pitch.position.set(cx, 0.03, cz);
  const pm = new PBRMaterial('pitch', scene);
  pm.albedoTexture = pitchTexture();
  pm.roughness = 0.95; pm.metallic = 0;
  pm.zOffset = -3;
  pitch.material = pm;
  pitch.receiveShadows = true;
  pitch.isPickable = false;
  // grass ring between the pitch and the stands
  boxMinMax('stadiumGrass', ox0 + 2, 0, oz0 + 2, ox1 - 2, 0.02, oz1 - 2, colorMat('stadiumGrass', '#356f2c', 1), { physics: false, shadow: false });

  // goals: posts and bar (they stop the ball), net (the ball stays in)
  const white = colorMat('post', '#f4f4f4', 0.35);
  // net: a mesh texture with holes (alpha test)
  const net = new StandardMaterial('net', scene);
  const nt = netTexture();
  nt.uScale = 8; nt.vScale = 4;
  net.diffuseTexture = nt;
  net.diffuseColor = new Color3(0.95, 0.95, 0.95);
  net.specularColor = Color3.Black();
  net.backFaceCulling = false;
  for (const sd of [-1, 1]) {
    const gx = cx + sd * PL / 2;
    for (const zz of [-G.width / 2, G.width / 2]) {
      const p = MeshBuilder.CreateCylinder('post', { height: G.height, diameter: 0.12, tessellation: 12 }, scene);
      p.position.set(gx, G.height / 2, cz + zz);
      p.material = white; shadows?.addShadowCaster(p, false);
      new PhysicsAggregate(p, PhysicsShapeType.CYLINDER, { mass: 0, restitution: 0.6 }, scene);
    }
    const bar = MeshBuilder.CreateCylinder('bar', { height: G.width + 0.12, diameter: 0.12, tessellation: 12 }, scene);
    bar.rotation.x = Math.PI / 2;
    bar.position.set(gx, G.height, cz);
    bar.material = white; shadows?.addShadowCaster(bar, false);
    new PhysicsAggregate(bar, PhysicsShapeType.CYLINDER, { mass: 0, restitution: 0.6 }, scene);
    // net: back, top, sides (thin boxes: visible net + soft collider)
    const back = gx + sd * G.depth;
    const nb = (name: string, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
      boxMinMax(name, Math.min(x0, x1), y0, Math.min(z0, z1), Math.max(x0, x1), y1, Math.max(z0, z1), net, { shadow: false, friction: 0.9 });
    nb('netBack', back, 0, cz - G.width / 2, back + sd * 0.02, G.height, cz + G.width / 2);
    nb('netTop', gx, G.height, cz - G.width / 2, back, G.height + 0.02, cz + G.width / 2);
    nb('netSide', gx, 0, cz - G.width / 2 - 0.02, back, G.height, cz - G.width / 2);
    nb('netSide', gx, 0, cz + G.width / 2, back, G.height, cz + G.width / 2 + 0.02);
  }
  // invisible boards around the pitch: the ball stays in play
  const inv = colorMat('invisible', '#000000');
  const bx = PL / 2 + 6, bz = PW / 2 + 5;
  for (const [x0, z0, x1, z1] of [[-bx, -bz - 1, bx, -bz], [-bx, bz, bx, bz + 1], [-bx - 1, -bz, -bx, bz], [bx, -bz, bx + 1, bz]]) {
    boxMinMax('board', cx + x0, 0, cz + z0, cx + x1, 4, cz + z1, inv, { shadow: false }).isVisible = false;
  }
  // stadium walls: you cannot walk through the stands
  for (const [x0, z0, x1, z1] of [[ox0, oz0, ox1, oz0 + 2], [ox0, oz1 - 2, ox1, oz1], [ox0, oz0, ox0 + 2, oz1], [ox1 - 2, oz0, ox1, oz1]]) {
    boxMinMax('stadiumWall', x0, 0, z0, x1, 22, z1, inv, { shadow: false }).isVisible = false;
  }

  // entry: driveway from the road, glowing yellow square
  boxMinMax('road', FOOTBALL.entry[0] - 3, 0, cz - 3, -6, 0.012, cz + 3, texMat('asphalt', 'asphalt.jpg', { rough: 0.85 }), { tile: 8, physics: false, shadow: false });
  MAP.roads.push([FOOTBALL.entry[0] - 3, cz - 3, -6, cz + 3]);
  MAP.lanes.push([0, cz, FOOTBALL.entry[0], cz]);
  MAP.buildings.push([ox0, oz0, ox1, oz1]);
  MAP.icons.push({ x: FOOTBALL.entry[0], z: cz, label: '⚽', color: '#2e7d32', name: 'Stade' });
  const sq = MeshBuilder.CreateGround('footballEntry', { width: footballEntry.half * 2, height: footballEntry.half * 2 }, scene);
  sq.position.set(FOOTBALL.entry[0], 0.04, FOOTBALL.entry[1]);
  const ym = new StandardMaterial('entryMat', scene);
  ym.emissiveColor = new Color3(1, 0.85, 0.1); ym.diffuseColor = Color3.Black(); ym.alpha = 0.75; ym.disableLighting = true;
  sq.material = ym;
  sq.isPickable = false;
  const beam = MeshBuilder.CreateCylinder('entryBeam', { height: 4, diameterTop: 3.2, diameterBottom: 3.2, tessellation: 24, cap: Mesh.NO_CAP }, scene);
  beam.position.set(FOOTBALL.entry[0], 2, FOOTBALL.entry[1]);
  const bm = new StandardMaterial('beamMat', scene);
  bm.emissiveColor = new Color3(1, 0.85, 0.2); bm.disableLighting = true; bm.alpha = 0.18; bm.backFaceCulling = false;
  beam.material = bm;
  beam.isPickable = false;
  footballEntry.mesh = sq;
}

// ---------------------------------------------------------------- shops: car showroom, gun shop

/** The police station: front desk, offices, two cells with bars, a blue band outside, parking bays. */
function makePoliceStation(): void {
  const st = POLICE.station, [x0, z0, x1, z1] = [st.x0, st.z0, st.x1, st.z1];
  makeShop(x0, z0, x1, z1, 'maxZ', [34, 38], 4.2, '#d7dde6', '#9aa4b0', 'POLICE', ['#0d47a1', '#ffffff']);
  MAP.icons.push({ x: (x0 + x1) / 2, z: (z0 + z1) / 2, label: '👮', color: '#1565c0', name: 'Commissariat' });
  const blue = colorMat('policeBlue', '#0d47a1', 0.5), white = colorMat('policeWhite', '#f5f7fa', 0.6);
  const dark = colorMat('policeDark', '#263238', 0.6), metal = colorMat('policeMetal', '#90a4ae', 0.35, 0.8);
  const wood = colorMat('policeDesk', '#5d4037', 0.6), screen = colorMat('policeScreen', '#1e88e5', 0.2);
  screen.emissiveColor = new Color3(0.1, 0.35, 0.7);
  // outside: a blue band along the front, parking bays for the cars
  boxMinMax('policeBand', x0, 2.7, z1 + 0.13, x1, 3.1, z1 + 0.2, blue, { physics: false, shadow: false });
  const line = colorMat('bayLine', '#f2f2f2', 0.6); line.zOffset = -4;
  for (const x of [27, 33, 39, 45]) boxMinMax('bayLine', x - 0.07, 0.015, -15.7, x + 0.07, 0.025, -10.3, line, { physics: false, shadow: false });
  // the front desk (with a gap to pass), two computers
  boxMinMax('frontDesk', x0 + 3, 0, -20.6, 34.2, 1.1, -19.8, wood, {});
  boxMinMax('frontDesk', 37.8, 0, -20.6, x1 - 3, 1.1, -19.8, wood, {});
  boxMinMax('deskTop', x0 + 2.9, 1.1, -20.7, 34.3, 1.16, -19.7, white, { physics: false });
  boxMinMax('deskTop', 37.7, 1.1, -20.7, x1 - 2.9, 1.16, -19.7, white, { physics: false });
  for (const x of [31, 41]) {
    boxMinMax('pcScreen', x - 0.3, 1.16, -20.55, x + 0.3, 1.6, -20.5, screen, { physics: false });
    boxMinMax('pcFoot', x - 0.05, 1.16, -20.5, x + 0.05, 1.22, -20.3, dark, { physics: false });
  }
  // offices: desks with screens and chairs
  for (const [x, z] of [[29.5, -23.5], [42.5, -23.5]]) {
    boxMinMax('officeDesk', x - 1, 0, z - 0.5, x + 1, 0.78, z + 0.5, wood, {});
    boxMinMax('officeScreen', x - 0.3, 0.78, z - 0.4, x + 0.3, 1.2, z - 0.35, screen, { physics: false });
    boxMinMax('chair', x - 0.25, 0, z + 0.7, x + 0.25, 0.5, z + 1.2, dark, {});
    boxMinMax('chairBack', x - 0.25, 0.5, z + 1.1, x + 0.25, 1.0, z + 1.2, dark, { physics: false });
  }
  // two cells at the back, with bars (a gap in each = the door, left open)
  const cz0 = z0 + 0.2, cz1 = z0 + 4.2;
  boxMinMax('cellWall', 36 - 0.1, 0, cz0, 36 + 0.1, 3.2, cz1, white, {});
  for (const [ca, cb] of [[x0 + 3, 36], [36, x1 - 3]]) {
    boxMinMax('cellWall', ca - 0.1, 0, cz0, ca + 0.1, 3.2, cz1, white, {});
    boxMinMax('cellBench', ca + 0.4, 0, cz0 + 0.2, cb - 0.6, 0.45, cz0 + 0.8, metal, {});
    for (let x = ca + 0.25; x < cb - 0.1; x += 0.22) {
      if (x > (ca + cb) / 2 - 0.5 && x < (ca + cb) / 2 + 0.5) continue; // the open door
      const bar = MeshBuilder.CreateCylinder('cellBar', { height: 3.2, diameter: 0.05, tessellation: 6 }, scene);
      bar.position.set(x, 1.6, cz1); bar.material = metal; bar.isPickable = false;
    }
    boxMinMax('cellTop', ca, 3.0, cz1 - 0.05, cb, 3.2, cz1 + 0.05, metal, { physics: false });
    const mid = (ca + cb) / 2; // the bars block, except the open door
    boxMinMax('cellBars', ca, 0, cz1 - 0.05, mid - 0.5, 3, cz1 + 0.05, metal, { shadow: false }).isVisible = false;
    boxMinMax('cellBars', mid + 0.5, 0, cz1 - 0.05, cb, 3, cz1 + 0.05, metal, { shadow: false }).isVisible = false;
  }
  // a flag of blue on the wall and a light
  boxMinMax('wallFlag', 34, 2.2, z0 + 4.3, 38, 3.4, z0 + 4.35, blue, { physics: false, shadow: false });
}

/** Shooting range targets: hit one and it breaks, a new one comes up a moment later. */
export interface RangeTarget { mesh: Mesh; post: Mesh; lane: number; up: boolean; t: number }
export const rangeTargets: RangeTarget[] = [];
/** Pads that take you somewhere: stand on it, press F / the button. */
export const pads: { at: Vector3; label: string; to: Vector3; yaw: number }[] = [];

function targetTexture(): DynamicTexture {
  const t = new DynamicTexture('targetTex', { width: 256, height: 256 }, scene, true);
  const g = t.getContext() as CanvasRenderingContext2D;
  g.fillStyle = '#f4f1e8'; g.fillRect(0, 0, 256, 256);
  for (let k = 10; k >= 1; k--) {
    g.beginPath(); g.arc(128, 128, k * 12.6, 0, Math.PI * 2);
    g.fillStyle = k <= 2 ? '#d32f2f' : k % 2 ? '#1b1b1b' : '#f4f1e8'; g.fill();
  }
  t.update();
  return t;
}

/** Shooting range, next to the gun shop: 4 lanes, targets at 10 to 18 m that break and come back. */
function makeRange(): void {
  const [x0, z0, x1, z1] = [50, -30, 75.5, -14];
  makeShop(x0, z0, x1, z1, 'maxZ', [72, 74.8], 4.2, '#4a4f55', '#6b6f74', 'STAND DE TIR', ['#101418', '#ff7043']);
  MAP.icons.push({ x: 62, z: -22, label: '🎯', color: '#e64a19', name: 'Stand de tir' });
  const wood = colorMat('rangeCounter', '#3e2f23', 0.6);
  boxMinMax('rangeCounter', 70.2, 0, z0 + 1.2, 70.8, 1.05, z1 - 2.2, wood, {});
  const sep = colorMat('rangeSep', '#2b2f33', 0.7);
  for (const z of [-25.5, -22.5, -19.5]) boxMinMax('rangeSep', 66, 0, z - 0.05, 70.2, 2.2, z + 0.05, sep, {});
  const back = colorMat('rangeBack', '#5d4037', 0.95); // sand bank behind the targets
  boxMinMax('rangeBank', x0 + 0.3, 0, z0 + 0.3, x0 + 2.5, 2.5, z1 - 0.3, back, {});
  const tex = targetTexture();
  const tm = new StandardMaterial('targetMat', scene);
  tm.diffuseTexture = tex; tm.specularColor = Color3.Black(); tm.emissiveColor = new Color3(0.25, 0.25, 0.25);
  const postMat = colorMat('targetPost', '#6d4c41', 0.8);
  for (let lane = 0; lane < 4; lane++) {
    const post = MeshBuilder.CreateCylinder('targetPost', { height: 1.2, diameter: 0.07 }, scene);
    post.material = postMat; post.isPickable = false;
    const mesh = MeshBuilder.CreateBox('target', { width: 0.06, height: 0.9, depth: 0.9 }, scene); // faces +X (the shooters)
    mesh.material = tm;
    const t: RangeTarget = { mesh, post, lane, up: false, t: 0 };
    rangeTargets.push(t);
    placeTarget(t);
  }
  // pads: from the gun shop to the firing line and back
  const padMat = colorMat('rangePad', '#ff7043', 0.5);
  padMat.emissiveColor = new Color3(0.5, 0.2, 0.08);
  for (const [x, z, label, tx, tz, yaw] of [[77.4, -21, 'Stand de tir', 72.6, -21, -Math.PI / 2], [73.6, -15.4, 'Retour armurerie', 78.6, -21, Math.PI / 2]] as const) {
    const p = MeshBuilder.CreateGround('pad', { width: 1.3, height: 1.3 }, scene);
    p.position.set(x, 0.08, z); p.material = padMat; p.isPickable = false;
    pads.push({ at: p.position.clone(), label, to: new Vector3(tx, 0.2, tz), yaw });
  }
}

/** A new target somewhere on its lane, 10 to 18 m from the firing line. */
export function placeTarget(t: RangeTarget): void {
  const x = 70 - 10 - Math.random() * 8, z = -27 + t.lane * 3 + (Math.random() - 0.5) * 0.8;
  t.post.position.set(x, 0.6, z);
  t.mesh.position.set(x, 1.55, z);
  t.mesh.setEnabled(true);
  t.post.setEnabled(true);
  if (!t.mesh.physicsBody) new PhysicsAggregate(t.mesh, PhysicsShapeType.BOX, { mass: 0 }, scene);
  else { t.mesh.physicsBody.disablePreStep = false; scene.onAfterPhysicsObservable.addOnce(() => { if (t.mesh.physicsBody) t.mesh.physicsBody.disablePreStep = true; }); }
  t.up = true;
}

/** Gun shop: the vest and the helmet, take them on the blue mats. */
export const armourStands: { kind: 'vest' | 'helmet' | 'suppressor'; name: string; at: Vector3 }[] = [];
/** Gun shop: standing on this pad (by the counter) opens the weapon choice. */
export const gunShopCounter = new Vector3();
/** Weapons hanging on the gun shop wall: walk up to one to take it. */
export const wallWeapons: { id: string; name: string; x: number }[] = [];

function signTexture(text: string, bg: string, fg: string): DynamicTexture {
  const t = new DynamicTexture('sign-' + text, { width: 1024, height: 192 }, scene, true);
  const g = t.getContext() as CanvasRenderingContext2D;
  g.fillStyle = bg; g.fillRect(0, 0, 1024, 192);
  g.fillStyle = fg; g.font = '900 120px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 512, 100);
  t.update();
  return t;
}

/** A shop: floor, three walls, a front with an opening (on the min-Z or max-Z side, toward the road), a roof, a lit sign. */
function makeShop(x0: number, z0: number, x1: number, z1: number, front: 'minZ' | 'maxZ', door: [number, number], H: number, wallColor: string, floorColor: string, sign: string, signColors: [string, string]): void {
  const zf = front === 'minZ' ? z0 : z1, zb = front === 'minZ' ? z1 : z0, out = front === 'minZ' ? -1 : 1;
  const m = colorMat('shopWall-' + sign, wallColor, 0.7);
  boxMinMax('shopFloor', x0, 0, z0, x1, 0.06, z1, colorMat('shopFloor-' + sign, floorColor, 0.15), { tile: 3, shadow: false });
  wall('x', zb, x0, x1, 0, H, [], m); // back
  wall('z', x0, z0, z1, 0, H, [], m);
  wall('z', x1, z0, z1, 0, H, [], m);
  wall('x', zf, x0, x1, 0, H, [{ a: door[0], b: door[1], bottom: 0, top: Math.min(H - 0.6, 4.2) }], m); // front, open
  boxMinMax('shopRoof', x0 - 0.3, H, z0 - 0.3, x1 + 0.3, H + 0.3, z1 + 0.3, colorMat('roof', '#5b5f66', 0.8));
  // sign over the entrance
  const s = MeshBuilder.CreatePlane('sign', { width: Math.min(12, x1 - x0 - 2), height: 1.5 }, scene);
  s.position.set((door[0] + door[1]) / 2, H - 0.15, zf + out * 0.2);
  if (out > 0) s.rotation.y = Math.PI; // the plane faces -Z by default
  const sm = new StandardMaterial('signMat-' + sign, scene);
  sm.emissiveTexture = signTexture(sign, signColors[0], signColors[1]);
  sm.diffuseColor = Color3.Black(); sm.disableLighting = true;
  s.material = sm;
  s.isPickable = false;
  // ceiling lights
  const lamp = colorMat('shopLamp', '#ffffff');
  lamp.emissiveColor = new Color3(1, 0.97, 0.9);
  for (let x = x0 + 3; x < x1 - 1; x += 6) boxMinMax('shopLight', x - 1, H - 0.08, (z0 + z1) / 2 - 0.25, x + 1, H - 0.02, (z0 + z1) / 2 + 0.25, lamp, { physics: false, shadow: false });
  const light = new PointLight('shopLight', new Vector3((x0 + x1) / 2, H - 0.6, (z0 + z1) / 2), scene);
  light.intensity = 25; light.range = Math.max(x1 - x0, z1 - z0); light.diffuse = new Color3(1, 0.96, 0.9);
  MAP.buildings.push([x0, z0, x1, z1]);
}

/** Clothes shop: standing on this pad opens the outfit choice. */
export const clothesPad = new Vector3();
export const CLOTHES_SHOP = { x0: 12, z0: 34, x1: 30, z1: 48 };

function makeClothesShop(): void {
  const { x0, z0, x1, z1 } = CLOTHES_SHOP;
  makeShop(x0, z0, x1, z1, 'minZ', [19, 23], 4.2, '#f3e5f5', '#d7ccc8', 'VÊTEMENTS', ['#2a1033', '#f48fb1']);
  MAP.icons.push({ x: (x0 + x1) / 2, z: (z0 + z1) / 2, label: '👕', color: '#ad1457', name: 'Vêtements' });
  // clothes racks along the side walls: a rail and folded-over shirts of every colour
  const metal = colorMat('rail', '#9e9e9e', 0.3);
  const cols = ['#c62828', '#1565c0', '#2e7d32', '#f9a825', '#6a1b9a', '#212121', '#f5f5f5', '#ef6c00', '#00838f', '#ad1457'];
  for (const [xa, xb] of [[x0 + 0.8, x0 + 1.4], [x1 - 1.4, x1 - 0.8]]) {
    for (const [za, zb] of [[z0 + 2, z0 + 6.5], [z0 + 7.5, z1 - 1.5]]) {
      const xm = (xa + xb) / 2;
      boxMinMax('rackPost', xm - 0.03, 0, za, xm + 0.03, 1.6, za + 0.06, metal, { physics: false });
      boxMinMax('rackPost', xm - 0.03, 0, zb - 0.06, xm + 0.03, 1.6, zb, metal, { physics: false });
      boxMinMax('rackRail', xm - 0.02, 1.55, za, xm + 0.02, 1.59, zb, metal);
      for (let z = za + 0.25, k = 0; z < zb - 0.2; z += 0.32, k++) {
        boxMinMax('shirt', xm - 0.24, 0.85, z - 0.05, xm + 0.24, 1.52, z + 0.05, colorMat('shirt' + (k % cols.length), cols[(k + Math.round(za)) % cols.length], 0.9), { physics: false, shadow: false });
      }
    }
  }
  // a big mirror on the back wall and a changing cabin
  const mirror = new StandardMaterial('mirror', scene);
  mirror.diffuseColor = new Color3(0.75, 0.82, 0.88); mirror.emissiveColor = new Color3(0.25, 0.28, 0.3); mirror.specularColor = new Color3(1, 1, 1); mirror.specularPower = 128;
  boxMinMax('mirror', 18.5, 0.3, z1 - 0.22, 23.5, 2.6, z1 - 0.15, mirror, { physics: false });
  const curtain = colorMat('curtain', '#880e4f', 0.95);
  boxMinMax('cabin', 25, 0, z1 - 3.2, 25.08, 2.4, z1 - 0.15, curtain);
  boxMinMax('cabin', 25, 0, z1 - 3.2, 28.5, 2.4, z1 - 3.12, curtain);
  // the pad: stand on it to change clothes
  const padMat = colorMat('clothesPadMat', '#f48fb1', 0.5);
  padMat.emissiveColor = new Color3(0.55, 0.15, 0.3);
  const pad = MeshBuilder.CreateGround('clothesPad', { width: 1.6, height: 1.6 }, scene);
  pad.position.set(21, 0.07, z1 - 4);
  pad.material = padMat;
  pad.isPickable = false;
  clothesPad.copyFrom(pad.position);
}

async function makeShops(): Promise<void> {
  makeClothesShop();
  // car showroom, east of the house: the cars inside are real, take the one you want
  makeShop(46, 11, 100, 32, 'minZ', [47.5, 98.5], 5.2, '#e9ecef', '#f4f5f7', 'SHOWROOM AUTO', ['#101820', '#4fc3f7']);
  MAP.icons.push({ x: 73, z: 21, label: '🚗', color: '#0277bd', name: 'Showroom' });
  // gun shop, by the sea road: every weapon on the back wall
  const [x0, z0, x1, z1] = [76, -28, 96, -14];
  makeShop(x0, z0, x1, z1, 'maxZ', [84.5, 87.5], 4.2, '#3d3a36', '#5a5450', 'ARMURERIE', ['#1a0f0a', '#ffb300']);
  MAP.icons.push({ x: 86, z: -21, label: '🔫', color: '#6d4c41', name: 'Armurerie' });
  // counter
  boxMinMax('counter', 79, 0, -18.4, 84, 1.0, -17.6, colorMat('counter', '#2a2420', 0.5));
  // the weapon wall (all but the fists), two rows, each with its name
  const board = colorMat('board', '#1f1b18', 0.8);
  const shown = WEAPONS.filter((w) => w.model);
  const perRow = Math.ceil(shown.length / 2);
  const step = (x1 - x0 - 2) / perRow;
  for (const [k, w] of shown.entries()) {
    const row = k < perRow ? 0 : 1, col = row ? k - perRow : k;
    const x = x0 + 1 + step * (col + (row ? 1 : 0.5)), y = row ? 1.25 : 2.65; // lower row shifted half a step: one weapon per spot
    wallWeapons.push({ id: w.id, name: w.name, x });
    boxMinMax('rack', x - step * 0.46, y - 0.5, -27.85, x + step * 0.46, y + 0.55, -27.7, board, { physics: false });
    const g = await makeGun(scene, shadows, w);
    g.holder.setEnabled(true);
    g.holder.scaling.scaleInPlace(Math.min(1, (step * 0.85) / w.length)); // long guns a bit smaller to fit
    placeGun(g, new Vector3(x - Math.min(w.length, step * 0.85) * 0.2, y + 0.08, -27.4), new Vector3(1, 0, 0));
    const tag = MeshBuilder.CreatePlane('tag', { width: step * 0.85, height: 0.22 }, scene);
    tag.position.set(x, y - 0.36, -27.68);
    tag.rotation.y = Math.PI;
    const tm = new StandardMaterial('tagMat-' + w.id, scene);
    tm.emissiveTexture = signTexture(w.name.toUpperCase(), '#1f1b18', '#ffb300');
    tm.diffuseColor = Color3.Black(); tm.disableLighting = true;
    tag.material = tm;
    tag.isPickable = false;
  }
  // yellow strip along the wall: stand in front of a weapon to take it
  const strip = colorMat('wallStrip', '#ffb300', 0.6);
  strip.emissiveColor = new Color3(0.3, 0.2, 0);
  boxMinMax('wallStrip', x0 + 0.6, 0.06, -26.9, x1 - 0.6, 0.075, -25.0, strip, { physics: false, shadow: false });
  // the counter pad: stand on it to choose
  const padMat = colorMat('pad', '#ffb300', 0.5);
  padMat.emissiveColor = new Color3(0.55, 0.36, 0);
  const pad = MeshBuilder.CreateGround('shopPad', { width: 1.6, height: 1.2 }, scene);
  pad.position.set(81.5, 0.07, -16.6);
  pad.material = padMat;
  pad.isPickable = false;
  gunShopCounter.copyFrom(pad.position);
  // body armour on the east wall: a vest on a dummy and a helmet on a stand, a blue mat in front of each
  const olive = colorMat('armourOlive', '#3b4031', 0.75), stand = colorMat('armourStand', '#222', 0.5);
  const armMat = colorMat('armourMat', '#1e88e5', 0.5);
  armMat.emissiveColor = new Color3(0.05, 0.2, 0.45);
  for (const [kind, name, z] of [['vest', 'Gilet pare-balles', -22], ['helmet', 'Casque', -18.5], ['suppressor', 'Silencieux', -15.6]] as const) {
    boxMinMax('armourPedestal', 94.9, 0, z - 0.35, 95.6, 0.9, z + 0.35, stand);
    if (kind === 'vest') {
      const torso = MeshBuilder.CreateCylinder('vestDummy', { diameter: 1, height: 0.5, tessellation: 20 }, scene);
      torso.scaling.set(0.29, 1, 0.42); torso.position.set(95.25, 1.2, z); torso.material = olive;
      const neck = MeshBuilder.CreateCylinder('vestDummyNeck', { diameter: 0.1, height: 0.12 }, scene);
      neck.position.set(95.25, 1.5, z); neck.material = stand;
    } else if (kind === 'suppressor') { // a few suppressors lying on the stand
      const blk = colorMat('supShow', '#121214', 0.45);
      for (let k = 0; k < 3; k++) {
        const t = MeshBuilder.CreateCylinder('supShow', { diameter: 0.04, height: 0.18, tessellation: 14 }, scene);
        t.rotation.z = Math.PI / 2; t.rotation.y = 0.2 * (k - 1); t.position.set(95.25, 0.93, z - 0.18 + k * 0.18); t.material = blk;
      }
    } else {
      const dome = MeshBuilder.CreateSphere('helmetShow', { diameterX: 0.27, diameterY: 0.3, diameterZ: 0.25, segments: 16, slice: 0.56 }, scene);
      dome.position.set(95.25, 0.9, z); dome.material = olive;
    }
    const tag = MeshBuilder.CreatePlane('armourTag', { width: 1.2, height: 0.22 }, scene);
    tag.position.set(95.9, 2.0, z); tag.rotation.y = Math.PI / 2;
    const tm = new StandardMaterial('armourTagMat-' + kind, scene);
    tm.emissiveTexture = signTexture(name.toUpperCase(), '#1f1b18', '#4fc3f7');
    tm.diffuseColor = Color3.Black(); tm.disableLighting = true;
    tag.material = tm; tag.isPickable = false;
    const mat = MeshBuilder.CreateGround('armourPad', { width: 1.1, height: 1.1 }, scene);
    mat.position.set(94.1, 0.07, z); mat.material = armMat; mat.isPickable = false;
    armourStands.push({ kind, name, at: mat.position.clone() });
  }
  makeRange();
  // the police station: its cars wait in front, you end up inside when arrested
  makePoliceStation();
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
  await makeStadium();
  await makeShops();
  makeAirport();
  makePool();
  await makeBoxingHall();

  const tmp = new Vector3();
  const world: World = {
    hint: '',
    update(dt, playerPos) {
      world.hint = '';
      if (footballEntry.mesh) {
        const m = footballEntry.mesh.material as StandardMaterial;
        m.alpha = 0.55 + 0.25 * Math.sin(performance.now() / 300);
        if (Vector3.Distance(playerPos, footballEntry.pos) < 12) world.hint = 'Stade : entre dans le carré jaune pour jouer à Fc27';
      }
      // sliding doors open when someone comes close
      for (const sd of slidingDoors) {
        const near = Vector3.Distance(sd.center, playerPos) < 4;
        sd.t = Math.max(0, Math.min(1, sd.t + (near ? 1 : -1) * dt * 1.8));
        const e = sd.t * sd.t * (3 - 2 * sd.t);
        for (const p of sd.panels) p.body.setTargetTransform(Vector3.Lerp(p.closed, p.open, e), Quaternion.Identity());
      }
      // elevators: stay 1 s on the platform and it goes to the other end
      for (const el of elevators) {
        const on = Math.abs(playerPos.x - el.x) < el.half && Math.abs(playerPos.z - el.z) < el.half && Math.abs(playerPos.y - (el.y + 0.1)) < 0.6;
        const moving = el.y !== el.target;
        // after a trip, the player must step off and back on to call it again
        if (!on) { el.wait = 0; el.armed = true; }
        if (on && !moving && el.armed) {
          el.wait += dt;
          world.hint = el.target === el.top ? 'Ascenseur : reste dessus pour descendre' : 'Ascenseur : reste dessus pour monter sur le toit';
          if (el.wait > 1) { el.target = el.target === el.top ? el.bottom : el.top; el.wait = 0; el.armed = false; }
        }
        if (moving) {
          const dy = el.target - el.y;
          el.y += Math.sign(dy) * Math.min(Math.abs(dy), dt * 3.5);
          if (on) world.hint = 'Ascenseur…';
        }
        el.body.setTargetTransform(new Vector3(el.x, el.y, el.z), Quaternion.Identity());
      }
      // low quality sea: ripples slide
      if (sea instanceof StandardMaterial && sea.bumpTexture) { (sea.bumpTexture as Texture).uOffset += dt * 0.01; (sea.bumpTexture as Texture).vOffset += dt * 0.006; }
      for (const d of doors) {
        const center = tmp.set(d.hinge.x + d.width / 2, d.hinge.y, d.hinge.z);
        const near = Vector3.Distance(center, playerPos) < 2.3;
        const target = near ? 1.6 : 0;
        d.angle += Math.sign(target - d.angle) * Math.min(Math.abs(target - d.angle), dt * 2.2);
        // opens inward (+Z): rotation of -angle around Y
        const pos = new Vector3(d.hinge.x + Math.cos(d.angle) * d.width / 2, d.hinge.y + d.mesh.getBoundingInfo().boundingBox.extendSize.y, d.hinge.z + Math.sin(d.angle) * d.width / 2);
        // the ANIMATED body moves there with a velocity: it pushes what it touches
        d.body.setTargetTransform(pos, Quaternion.RotationAxis(Vector3.Up(), -d.angle));
      }
    },
  };
  return world;
}
