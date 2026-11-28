// Turns a car glb (separate wheel meshes) into the kit's car convention:
// a "body" node + ONE "wheel" node (centred, rim facing +X), forward = +Z, ground at 0,
// wheelbase centred on z = 0; materials renamed by role (PAINT / GLASS / HEAD / TAIL).
// usage: node carify.mjs in.glb out.glb '{"length":4.5,"axis":"z","flip":false,
//   "wheel":"Tire|Wheel","template":"FL","roles":{"GLASS":"^Glass$"},"textures":{"matName":"file.png"}}'
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import fs from 'fs';
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const [src, dst, optJson] = process.argv.slice(2);
const opt = JSON.parse(optJson);
const doc = await io.read(src);
const root = doc.getRoot(), scene = root.listScenes()[0];
const mul = (a, b) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
const tr = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const items = [];
scene.traverse((n) => { if (n.getMesh()) items.push({ n, w: n.getWorldMatrix(), b: getBounds(n) }); });
const sb = getBounds(scene);
const along = { x: 0, y: 1, z: 2 }[opt.axis ?? 'z'];
const s = opt.length ? opt.length / (sb.max[along] - sb.min[along]) : 1;
let R = tr(0, 0, 0);
if (opt.axis === 'x') R = [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1];
if (opt.flip) R = mul([-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1], R);
const c = [(sb.min[0] + sb.max[0]) / 2, sb.min[1], (sb.min[2] + sb.max[2]) / 2];
let T = mul([s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1], mul(R, tr(-c[0], -c[1], -c[2])));
// bounds of a node after T (8 corners)
const tb = (it) => {
  const m = mul(T, it.w), mesh = it.n.getMesh();
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (const p of mesh.listPrimitives()) {
    const a = p.getAttribute('POSITION'), v = [0, 0, 0];
    for (let i = 0; i < a.getCount(); i++) {
      a.getElement(i, v);
      for (let r = 0; r < 3; r++) { const q = m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r]; lo[r] = Math.min(lo[r], q); hi[r] = Math.max(hi[r], q); }
    }
  }
  return { lo, hi, ctr: lo.map((v, i) => (v + hi[i]) / 2) };
};
const wre = new RegExp(opt.wheel, 'i'), tre = new RegExp(opt.template, 'i');
const wheels = items.filter((it) => wre.test(it.n.getName()));
const tmpl = wheels.find((it) => tre.test(it.n.getName()));
if (!tmpl) throw new Error('no template wheel');
let wb = wheels.map(tb);
const zs = wb.map((b) => b.ctr[2]);
const zMid = (Math.max(...zs) + Math.min(...zs)) / 2;
T = mul(tr(0, 0, -zMid), T); // wheelbase centred
wb = wheels.map(tb);
const t = tb(tmpl);
const radius = (t.hi[1] - t.lo[1]) / 2;
const info = {
  scale: +s.toFixed(4),
  wheelRadius: +radius.toFixed(3), wheelX: +Math.abs(t.ctr[0]).toFixed(3), wheelY: +t.ctr[1].toFixed(3),
  wheelZ: +((Math.max(...wb.map((b) => b.ctr[2])) - Math.min(...wb.map((b) => b.ctr[2]))) / 2).toFixed(3),
  wheelWidth: +(t.hi[0] - t.lo[0]).toFixed(3),
};
const body = doc.createNode('body');
for (const it of items) {
  if (wheels.includes(it)) continue;
  body.addChild(doc.createNode(it.n.getName()).setMesh(it.n.getMesh()).setMatrix(mul(T, it.w)));
}
// the template wheel, centred, rim outward on +X
let wm = mul(tr(-t.ctr[0], -t.ctr[1], -t.ctr[2]), mul(T, it2w(tmpl)));
function it2w(it) { return it.w; }
if (t.ctr[0] < 0) wm = mul([-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1], wm);
const wheel = doc.createNode('wheel').setMesh(tmpl.n.getMesh()).setMatrix(wm);
for (const n of [...scene.listChildren()]) scene.removeChild(n);
for (const n of root.listNodes()) if (n !== body && n !== wheel && !body.listChildren().includes(n)) n.dispose();
scene.addChild(body); scene.addChild(wheel);
// materials by role, textures from files
for (const m of root.listMaterials()) {
  for (const [role, re] of Object.entries(opt.roles ?? {})) if (new RegExp(re, 'i').test(m.getName())) m.setName(role);
}
for (const tex of root.listTextures()) {
  const mat = root.listMaterials().find((m) => m.getBaseColorTexture() === tex);
  const f = opt.textures?.[tex.getName()] ?? (mat && opt.textures?.[mat.getName()]);
  if (f) { tex.setImage(fs.readFileSync(f)); tex.setMimeType('image/png'); tex.setURI(''); }
}
await io.write(dst, doc);
const fb = getBounds(doc.getRoot().listScenes()[0]);
info.size = [fb.max[0] - fb.min[0], fb.max[1] - fb.min[1], fb.max[2] - fb.min[2]].map((v) => +v.toFixed(2));
console.log(JSON.stringify(info));
