// Auto-rig: gives a static T-pose character (no skeleton) the Mixamo skeleton of
// another character, fitted to its body, with automatic skin weights (each vertex
// follows the closest bones). Then every Mixamo animation of the game works on it.
// usage: node autorig.mjs static.glb skeletonSource.glb out.glb '{"tris":30000,"height":1.68}'
import { NodeIO, Document } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer';
await MeshoptDecoder.ready; await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const [srcPath, skelPath, outPath, optJson] = process.argv.slice(2);
const opt = JSON.parse(optJson ?? '{}');
const H = opt.height ?? 1.68;

// ---------- matrices (column-major 4x4)
const mul = (a, b) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
const apply = (m, p) => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
const applyN = (m, p) => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2]);
function inv(a) {
  const r = new Array(16).fill(0);
  const det = a[0] * (a[5] * a[10] - a[6] * a[9]) - a[4] * (a[1] * a[10] - a[2] * a[9]) + a[8] * (a[1] * a[6] - a[2] * a[5]);
  r[0] = (a[5] * a[10] - a[6] * a[9]) / det; r[4] = -(a[4] * a[10] - a[6] * a[8]) / det; r[8] = (a[4] * a[9] - a[5] * a[8]) / det;
  r[1] = -(a[1] * a[10] - a[2] * a[9]) / det; r[5] = (a[0] * a[10] - a[2] * a[8]) / det; r[9] = -(a[0] * a[9] - a[1] * a[8]) / det;
  r[2] = (a[1] * a[6] - a[2] * a[5]) / det; r[6] = -(a[0] * a[6] - a[2] * a[4]) / det; r[10] = (a[0] * a[5] - a[1] * a[4]) / det;
  for (let i = 0; i < 3; i++) r[12 + i] = -(r[i] * a[12] + r[4 + i] * a[13] + r[8 + i] * a[14]);
  r[15] = 1; return r;
}

// ---------- 1. the static model: world vertices, simplified
const src = await io.read(srcPath);
const parts = []; // { mat, pos: Float32Array (world), nrm, uv, idx }
src.getRoot().listScenes()[0].traverse((n) => {
  const mesh = n.getMesh(); if (!mesh) return;
  const w = n.getWorldMatrix();
  for (const p of mesh.listPrimitives()) {
    const P = p.getAttribute('POSITION'), N = p.getAttribute('NORMAL'), T = p.getAttribute('TEXCOORD_0');
    const cnt = P.getCount(); const pos = new Float32Array(cnt * 3), nrm = new Float32Array(cnt * 3), uv = new Float32Array(cnt * 2);
    const v = [0, 0, 0], t2 = [0, 0];
    for (let i = 0; i < cnt; i++) {
      P.getElement(i, v); pos.set(apply(w, v), i * 3);
      if (N) { N.getElement(i, v); const q = applyN(w, v); const l = Math.hypot(...q) || 1; nrm.set(q.map((x) => x / l), i * 3); }
      if (T) { T.getElement(i, t2); uv.set(t2, i * 2); }
    }
    let idx = p.getIndices() ? Uint32Array.from(p.getIndices().getArray()) : Uint32Array.from({ length: cnt }, (_, i) => i);
    // simplify across UV seams (positions merged), then keep only the used vertices
    const remap = MeshoptSimplifier.generatePositionRemap ? MeshoptSimplifier.generatePositionRemap(pos, 3) : null;
    const shared = remap ? idx.map((i) => remap[i]) : idx;
    const target = Math.floor(((opt.tris ?? 30000) * 3) * (idx.length / 3) / Math.max(1, src.getRoot().listMeshes().reduce((s, m) => s + m.listPrimitives().reduce((a, q) => a + (q.getIndices()?.getCount() ?? 0) / 3, 0), 0)));
    // simplify with the texture seams merged (else it cannot reduce), then give each corner
    // back the copy of its vertex whose texture coordinates fit the rest of the triangle
    let [simp] = opt.full ? [idx] : MeshoptSimplifier.simplify(shared, pos, 3, Math.max(300, target - (target % 3)), opt.err ?? 0.02, ['Prune']);
    if (!opt.full && simp.length > target * 1.3) [simp] = MeshoptSimplifier.simplifySloppy(shared, pos, 3, null, Math.max(300, target - (target % 3)), 0.02);
    if (opt.full) { parts.push({ mat: p.getMaterial(), pos, nrm, uv, idx }); continue; }
    const groups = new Map();
    for (let i = 0; i < cnt; i++) { const c = remap ? remap[i] : i; if (!groups.has(c)) groups.set(c, []); const g = groups.get(c); if (g.length < 6) g.push(i); }
    const fixed = new Uint32Array(simp.length);
    for (let t = 0; t < simp.length; t += 3) {
      const C = [0, 1, 2].map((k) => groups.get(simp[t + k]) ?? [simp[t + k]]);
      let best = null, bd = Infinity;
      for (const a of C[0]) for (const b of C[1]) for (const c of C[2]) {
        const d = Math.hypot(uv[a * 2] - uv[b * 2], uv[a * 2 + 1] - uv[b * 2 + 1]) + Math.hypot(uv[b * 2] - uv[c * 2], uv[b * 2 + 1] - uv[c * 2 + 1]) + Math.hypot(uv[c * 2] - uv[a * 2], uv[c * 2 + 1] - uv[a * 2 + 1]);
        if (d < bd) { bd = d; best = [a, b, c]; }
      }
      fixed.set(best, t);
    }
    simp = fixed;
    console.log('part', idx.length / 3, '->', simp.length / 3, 'target', target / 3);
    parts.push({ mat: p.getMaterial(), pos, nrm, uv, idx: simp });
  }
});
// compact each part
for (const pt of parts) {
  const map = new Map(); const pos = [], nrm = [], uv = [];
  const idx = new Uint32Array(pt.idx.length);
  pt.idx.forEach((v, k) => {
    if (!map.has(v)) { map.set(v, map.size); pos.push(pt.pos[v * 3], pt.pos[v * 3 + 1], pt.pos[v * 3 + 2]); nrm.push(pt.nrm[v * 3], pt.nrm[v * 3 + 1], pt.nrm[v * 3 + 2]); uv.push(pt.uv[v * 2], pt.uv[v * 2 + 1]); }
    idx[k] = map.get(v);
  });
  Object.assign(pt, { pos: Float32Array.from(pos), nrm: Float32Array.from(nrm), uv: Float32Array.from(uv), idx });
}
const all = (f) => { for (const pt of parts) for (let i = 0; i < pt.pos.length; i += 3) f(pt, i); };
// bounds, facing, scale: feet at 0, height H, centred, facing +Z
let lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
all((pt, i) => { for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], pt.pos[i + k]); hi[k] = Math.max(hi[k], pt.pos[i + k]); } });
const s = H / (hi[1] - lo[1]);
// torso centre (x, z) from the band 55-65 % of the height
let cx = 0, cz = 0, cn = 0;
all((pt, i) => { const y = (pt.pos[i + 1] - lo[1]) / (hi[1] - lo[1]); if (y > 0.55 && y < 0.65 && Math.abs(pt.pos[i] - (lo[0] + hi[0]) / 2) < (hi[1] - lo[1]) * 0.12) { cx += pt.pos[i]; cz += pt.pos[i + 2]; cn++; } });
cx /= cn; cz /= cn;
// toes point forward: compare the feet with the shins
let fz = 0, fn = 0, sz = 0, sn = 0;
all((pt, i) => { const y = (pt.pos[i + 1] - lo[1]) / (hi[1] - lo[1]); if (y < 0.03) { fz += pt.pos[i + 2]; fn++; } else if (y > 0.12 && y < 0.2) { sz += pt.pos[i + 2]; sn++; } });
const flip = fz / fn < sz / sn; // toes toward -Z: turn around
const norm = (p) => { let x = (p[0] - cx) * s, z = (p[2] - cz) * s; if (flip) { x = -x; z = -z; } return [x, (p[1] - lo[1]) * s, z]; };
all((pt, i) => {
  const q = norm([pt.pos[i], pt.pos[i + 1], pt.pos[i + 2]]); pt.pos.set(q, i);
  if (flip) { pt.nrm[i] = -pt.nrm[i]; pt.nrm[i + 2] = -pt.nrm[i + 2]; }
});
console.log('scale', s.toFixed(5), 'flip', flip);

// ---------- 2. the skeleton, fitted
const sk = await io.read(skelPath);
const skin = sk.getRoot().listSkins()[0];
const joints = skin.listJoints();
const byName = new Map(joints.map((j) => [j.getName(), j]));
const W = new Map(joints.map((j) => [j.getName(), j.getWorldMatrix()]));
const P0 = (n) => { const m = W.get(n); return [m[12], m[13], m[14]]; };
const k = H / (P0('HeadTop_End')[1] + 0.03);
const pos = new Map(joints.map((j) => [j.getName(), P0(j.getName()).map((v) => v * k)]));
// arms: the model's hand reach and arm height
let maxX = 0; all((pt, i) => { if (pt.pos[i + 1] > H * 0.7) maxX = Math.max(maxX, Math.abs(pt.pos[i])); });
const tip = Math.abs(pos.get('LeftHandMiddle4')[0]) + 0.015, sh = Math.abs(pos.get('LeftArm')[0]);
const armK = (maxX - sh) / (tip - sh);
let ay = 0, an = 0, az = 0;
all((pt, i) => { const ax = Math.abs(pt.pos[i]); if (ax > sh + (maxX - sh) * 0.3 && ax < sh + (maxX - sh) * 0.6 && pt.pos[i + 1] > H * 0.65) { ay += pt.pos[i + 1]; az += pt.pos[i + 2]; an++; } });
ay /= an; az /= an;
const leaArmY = (pos.get('LeftForeArm')[1] + pos.get('LeftArm')[1]) / 2, leaArmZ = pos.get('LeftForeArm')[2];
for (const [n, p] of pos) {
  if (!/(Left|Right)(Arm|ForeArm|Hand)/.test(n)) continue;
  const sg = Math.sign(p[0]);
  pos.set(n, [sg * (sh + (Math.abs(p[0]) - sh) * armK), p[1] + (ay - leaArmY) * Math.min(1, (Math.abs(p[0]) - sh + 0.05) / 0.25), p[2] + (az - leaArmZ)]);
}
console.log('k', k.toFixed(3), 'armK', armK.toFixed(3), 'arm dy', (ay - leaArmY).toFixed(3));

// ---------- 3. skin weights: each vertex follows the closest bones (with rules per region)
const DEFORM = [
  ['Hips', 'Spine'], ['Spine', 'Spine1'], ['Spine1', 'Spine2'], ['Spine2', 'Neck'], ['Neck', 'Head'], ['Head', 'HeadTop_End'],
  ...['Left', 'Right'].flatMap((S) => [[S + 'Shoulder', S + 'Arm'], [S + 'Arm', S + 'ForeArm'], [S + 'ForeArm', S + 'Hand'], [S + 'Hand', S + 'HandMiddle4'],
    [S + 'UpLeg', S + 'Leg'], [S + 'Leg', S + 'Foot'], [S + 'Foot', S + 'ToeBase'], [S + 'ToeBase', S + 'Toe_End']]),
];
const jointIndex = new Map(joints.map((j, i) => [j.getName(), i]));
const hipsY = pos.get('Hips')[1], chestY = pos.get('Spine2')[1];
const segD = (p, a, b) => { const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const l2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1e-9; const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / l2));
  return Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t); };
for (const pt of parts) {
  const n = pt.pos.length / 3; pt.j = new Uint16Array(n * 4); pt.w = new Float32Array(n * 4);
  for (let v = 0; v < n; v++) {
    const p = [pt.pos[v * 3], pt.pos[v * 3 + 1], pt.pos[v * 3 + 2]];
    const side = p[0] >= 0 ? 'Left' : 'Right';
    const inArm = Math.abs(p[0]) > sh * 0.95 && p[1] > chestY - 0.1;
    const inLeg = p[1] < hipsY - 0.06 && !inArm;
    const cands = DEFORM.filter(([a]) => {
      if (inArm) return a.startsWith(side) && /Shoulder|Arm|Hand/.test(a) || a === 'Spine2';
      if (inLeg) return a.startsWith(side) && /Leg|Foot|Toe/.test(a) || (a === 'Hips' && p[1] > hipsY - 0.15);
      return !/ForeArm|Hand|Leg$|Foot|Toe/.test(a);
    });
    const ds = cands.map(([a, b]) => [a, segD(p, pos.get(a), pos.get(b))]).sort((x, y) => x[1] - y[1]).slice(0, 3);
    let ws = ds.map(([, d]) => 1 / (d * d + 1e-4) ** 2); const tot = ws.reduce((x, y) => x + y, 0); ws = ws.map((x) => x / tot);
    ds.forEach(([a], i) => { pt.j[v * 4 + i] = jointIndex.get(a); pt.w[v * 4 + i] = ws[i]; });
  }
}

// ---------- 4. write: skeleton nodes (same rotations as the source rig, new positions), skinned mesh
const doc = new Document(); const buf = doc.createBuffer(); const scene = doc.createScene('Scene');
const wNew = new Map();
for (const j of joints) { const m = W.get(j.getName()).slice(); const p = pos.get(j.getName()); m[12] = p[0]; m[13] = p[1]; m[14] = p[2]; wNew.set(j.getName(), m); }
const nodes = new Map();
for (const j of joints) nodes.set(j.getName(), doc.createNode(j.getName()));
for (const j of joints) {
  const parent = j.getParentNode();
  const pn = parent && byName.has(parent.getName()) ? parent.getName() : null;
  const local = pn ? mul(inv(wNew.get(pn)), wNew.get(j.getName())) : wNew.get(j.getName());
  nodes.get(j.getName()).setMatrix(local);
  if (pn) nodes.get(pn).addChild(nodes.get(j.getName())); else scene.addChild(nodes.get(j.getName()));
}
const ibm = new Float32Array(joints.length * 16);
joints.forEach((j, i) => ibm.set(inv(wNew.get(j.getName())), i * 16));
const docSkin = doc.createSkin('LuciaSkin').setInverseBindMatrices(doc.createAccessor().setType('MAT4').setArray(ibm).setBuffer(buf));
joints.forEach((j) => docSkin.addJoint(nodes.get(j.getName())));
docSkin.setSkeleton(nodes.get('Hips'));
const mats = new Map();
for (const [pi, pt] of parts.entries()) {
  const m = pt.mat;
  if (!mats.has(m)) {
    // the source has its colour as "emissive" (unlit): make it a normal coloured material
    const t = m?.getBaseColorTexture() ?? m?.getEmissiveTexture();
    const nm = doc.createMaterial(m?.getName() ?? 'mat').setBaseColorFactor([1, 1, 1, 1]).setRoughnessFactor(0.75).setMetallicFactor(0).setDoubleSided(true); // some faces are turned inside out
    if (t) nm.setBaseColorTexture(doc.createTexture(t.getName()).setImage(t.getImage()).setMimeType(t.getMimeType()));
    mats.set(m, nm);
  }
  const prim = doc.createPrimitive().setMaterial(mats.get(m))
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(pt.pos).setBuffer(buf))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(pt.nrm).setBuffer(buf))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(pt.uv).setBuffer(buf))
    .setAttribute('JOINTS_0', doc.createAccessor().setType('VEC4').setArray(pt.j).setBuffer(buf))
    .setAttribute('WEIGHTS_0', doc.createAccessor().setType('VEC4').setArray(pt.w).setBuffer(buf))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(pt.idx).setBuffer(buf));
  const mesh = doc.createMesh('Lucia_' + pi).addPrimitive(prim);
  scene.addChild(doc.createNode('Lucia_' + pi).setMesh(mesh).setSkin(docSkin));
}
await io.write(outPath, doc);
console.log('verts', parts.reduce((a, p) => a + p.pos.length / 3, 0), 'tris', parts.reduce((a, p) => a + p.idx.length / 3, 0));
