// Two-wheeler for the kit: forward = +Z, real length, ground at 0, and the triangles of each wheel
// (inside its circle, within "hub" of the centre line) moved under "wheelF" / "wheelR" pivots.
// Works even when the wheels are merged with other parts in one mesh.
// usage: node moto.mjs in.glb out.glb '{"length":2,"axis":"x","flip":false,"across":0,
//   "wheels":[[along,y,r,hub],[along,y,r,hub]]}'   (source coords, first = front)
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const [src, dst, optJson] = process.argv.slice(2);
const opt = JSON.parse(optJson);
const doc = await io.read(src);
const root = doc.getRoot(), scene = root.listScenes()[0], buf = root.listBuffers()[0];
const mul = (a, b) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
const tr = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const apply = (m, p) => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
const sb = getBounds(scene);
const along = { x: 0, y: 1, z: 2 }[opt.axis];
const across = along === 0 ? 2 : 0;
const s = opt.length / (sb.max[along] - sb.min[along]);
let R = tr(0, 0, 0);
if (opt.axis === 'x') R = [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1];
if (opt.flip) R = mul([-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1], R);
const acr = opt.across ?? (sb.min[across] + sb.max[across]) / 2;
const wc = (w) => { const p = [0, 0, 0]; p[along] = w[0]; p[1] = w[1]; p[across] = acr; return p; };
// centre: between the wheels, ground at 0
const mid = wc([(opt.wheels[0][0] + opt.wheels[1][0]) / 2, 0]); mid[1] = sb.min[1];
const T = mul([s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1], mul(R, tr(-mid[0], -mid[1], -mid[2])));
const names = ['wheelF', 'wheelR'];
const groups = { body: doc.createNode('body') };
names.forEach((n, i) => { groups[n] = doc.createNode(n).setTranslation(apply(T, wc(opt.wheels[i]))); });
const items = [];
scene.traverse((n) => { if (n.getMesh()) items.push({ n, w: n.getWorldMatrix() }); });
const counts = { body: 0, wheelF: 0, wheelR: 0 };
for (const { n, w } of items) {
  const meshes = { body: doc.createMesh(n.getName()), wheelF: doc.createMesh(n.getName() + '-wF'), wheelR: doc.createMesh(n.getName() + '-wR') };
  for (const p of n.getMesh().listPrimitives()) {
    const pos = p.getAttribute('POSITION');
    let idx = p.getIndices()?.getArray();
    if (!idx) idx = Uint32Array.from({ length: pos.getCount() }, (_, i) => i);
    const lists = { body: [], wheelF: [], wheelR: [] };
    const v = [0, 0, 0];
    for (let t = 0; t < idx.length; t += 3) {
      const c = [0, 0, 0];
      for (let k = 0; k < 3; k++) { pos.getElement(idx[t + k], v); const q = apply(w, v); c[0] += q[0] / 3; c[1] += q[1] / 3; c[2] += q[2] / 3; }
      let g = 'body';
      opt.wheels.forEach(([wa, wy, wr, hub], i) => {
        if (g === 'body' && Math.hypot(c[along] - wa, c[1] - wy) <= wr * 1.02 && Math.abs(c[across] - acr) <= hub) g = names[i];
      });
      lists[g].push(idx[t], idx[t + 1], idx[t + 2]);
    }
    for (const g of Object.keys(lists)) {
      if (!lists[g].length) continue;
      counts[g] += lists[g].length / 3;
      const np = doc.createPrimitive().setMaterial(p.getMaterial()).setMode(p.getMode());
      for (const sem of p.listSemantics()) np.setAttribute(sem, p.getAttribute(sem));
      np.setIndices(doc.createAccessor().setType('SCALAR').setArray(Uint32Array.from(lists[g])).setBuffer(buf));
      meshes[g].addPrimitive(np);
    }
  }
  for (const g of Object.keys(meshes)) {
    if (!meshes[g].listPrimitives().length) { meshes[g].dispose(); continue; }
    const gt = groups[g].getTranslation();
    groups[g].addChild(doc.createNode(n.getName()).setMesh(meshes[g]).setMatrix(mul(tr(-gt[0], -gt[1], -gt[2]), mul(T, w))));
  }
  n.getMesh().dispose();
}
const keep = new Set([...Object.values(groups), ...Object.values(groups).flatMap((g) => g.listChildren())]);
for (const c of [...scene.listChildren()]) scene.removeChild(c);
for (const n of root.listNodes()) if (!keep.has(n)) n.dispose();
for (const g of Object.values(groups)) scene.addChild(g);
await io.write(dst, doc);
const fb = getBounds(scene);
console.log(JSON.stringify({ scale: +s.toFixed(5), tris: counts, size: [0, 1, 2].map((i) => +(fb.max[i] - fb.min[i]).toFixed(3)),
  wheels: Object.fromEntries(names.map((n, i) => [n, groups[n].getTranslation().map((x) => +x.toFixed(3)).concat([+(opt.wheels[i][2] * s).toFixed(3)])])) }));
