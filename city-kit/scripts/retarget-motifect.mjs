// Retargets Motifect animations (Unreal-style skeleton, A-pose) onto the Mixamo skeleton
// (T-pose) used by every character of the game, and writes them as glTF clips in
// source/animations/ (then `npm run build:player` puts them in animations.glb).
//
//   node scripts/retarget-motifect.mjs <motifect.fbx> <ClipName> [mixamo-reference.fbx]
//
// How: for each bone, the world rotation of the source bone "since its rest pose" is applied
// to the target bone, after lining up the two rest poses bone by bone (the arms of an A-pose
// are turned up to the T-pose first), so every bone points where the source bone points.
import { readFileSync, mkdirSync } from 'node:fs';
import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { Document, NodeIO } from '@gltf-transform/core';

const [src, clipName, refPath = 'source/animations-fbx/Running.fbx'] = process.argv.slice(2);
if (!src || !clipName) { console.error('usage: retarget-motifect.mjs <motifect.fbx> <ClipName> [mixamo.fbx]'); process.exit(1); }

const load = (p) => { const b = readFileSync(p); return new FBXLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), ''); };
const clean = (n) => n.replace(/^mixamorig\d*[:_]?/, '');

// Motifect bone -> Mixamo bone
const MAP = { Hips: 'Hips', Spine1: 'Spine', Spine2: 'Spine1', Chest: 'Spine2', Neck1: 'Neck', Head: 'Head' };
for (const s of ['Left', 'Right']) {
  Object.assign(MAP, { [s + 'Shoulder']: s + 'Shoulder', [s + 'Arm']: s + 'Arm', [s + 'ForeArm']: s + 'ForeArm', [s + 'Hand']: s + 'Hand',
    [s + 'Leg']: s + 'UpLeg', [s + 'Shin']: s + 'Leg', [s + 'Foot']: s + 'Foot', [s + 'ToeBase']: s + 'ToeBase' });
  for (const f of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']) for (const i of [1, 2, 3]) MAP[`${s}Hand${f}${i}`] = `${s}Hand${f}${i}`;
}
// the bone each one points to (to line up the rest poses)
const AIM = { Hips: 'Spine', Spine: 'Spine1', Spine1: 'Spine2', Spine2: 'Neck', Neck: 'Head', Head: 'HeadTop_End' };
for (const s of ['Left', 'Right']) {
  Object.assign(AIM, { [s + 'Shoulder']: s + 'Arm', [s + 'Arm']: s + 'ForeArm', [s + 'ForeArm']: s + 'Hand', [s + 'Hand']: s + 'HandMiddle1',
    [s + 'UpLeg']: s + 'Leg', [s + 'Leg']: s + 'Foot', [s + 'Foot']: s + 'ToeBase' });
  for (const f of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']) for (const i of [1, 2]) AIM[`${s}Hand${f}${i}`] = `${s}Hand${f}${i + 1}`;
}
const SRC_AIM = { Hips: 'Spine1', Spine1: 'Spine2', Spine2: 'Chest', Chest: 'Neck1', Neck1: 'Head', Head: 'HeadEnd' };
for (const s of ['Left', 'Right']) {
  Object.assign(SRC_AIM, { [s + 'Shoulder']: s + 'Arm', [s + 'Arm']: s + 'ForeArm', [s + 'ForeArm']: s + 'Hand', [s + 'Hand']: s + 'HandMiddle1',
    [s + 'Leg']: s + 'Shin', [s + 'Shin']: s + 'Foot', [s + 'Foot']: s + 'ToeBase' });
  for (const f of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']) for (const i of [1, 2]) SRC_AIM[`${s}Hand${f}${i}`] = `${s}Hand${f}${i + 1}`;
}

const S = load(src), T = load(refPath);
const bones = (g) => { const m = new Map(); g.traverse((o) => { const n = clean(o.name); if (o.isBone || o.type === 'Object3D' || o.isObject3D) if (!m.has(n)) m.set(n, o); }); return m; };
const sb = bones(S), tb = bones(T);
const clip = S.animations[0];
if (!clip) { console.error('no animation in', src); process.exit(1); }

// rest poses (before any animation)
S.updateMatrixWorld(true); T.updateMatrixWorld(true);
const wq = (o) => o.getWorldQuaternion(new THREE.Quaternion());
const wp = (o) => o.getWorldPosition(new THREE.Vector3());
const sRestQ = new Map(), tRestQ = new Map(), align = new Map();
for (const [sn, tn] of Object.entries(MAP)) {
  const so = sb.get(sn), to = tb.get(tn);
  if (!so || !to) continue;
  sRestQ.set(sn, wq(so)); tRestQ.set(tn, wq(to));
  // rest line-up: turn the target rest direction onto the source rest direction (world)
  const sa = sb.get(SRC_AIM[sn]), ta = tb.get(AIM[tn]);
  const q = new THREE.Quaternion();
  if (sa && ta) q.setFromUnitVectors(wp(to).sub(wp(ta)).negate().normalize(), wp(sa).sub(wp(so)).normalize());
  align.set(tn, q);
}
const sHips = sb.get('Hips'), restHipsY = wp(sHips).y;

// target hierarchy, parents first
const order = [];
const hips = tb.get('Hips');
hips.traverse((o) => { if (tb.get(clean(o.name)) === o) order.push(o); });
const reverse = Object.fromEntries(Object.entries(MAP).map(([a, b]) => [b, a]));

// sample the source clip
const mixer = new THREE.AnimationMixer(S);
mixer.clipAction(clip).play();
const fps = 30, frames = Math.max(2, Math.round(clip.duration * fps) + 1);
const times = new Float32Array(frames);
const rot = new Map(order.map((o) => [clean(o.name), new Float32Array(frames * 4)]));
const hipsY = new Float32Array(frames * 3);
const tRestLocal = new Map(order.map((o) => [clean(o.name), o.quaternion.clone()]));
const hipsParentQ = wq(hips.parent);
for (let f = 0; f < frames; f++) {
  const t = Math.min(clip.duration, f / fps);
  times[f] = t;
  mixer.setTime(t);
  S.updateMatrixWorld(true);
  const world = new Map();
  for (const o of order) {
    const tn = clean(o.name), sn = reverse[tn];
    const parentQ = o === hips ? hipsParentQ : world.get(clean(o.parent.name)) ?? hipsParentQ;
    let g;
    if (sn && sb.get(sn) && sRestQ.has(sn)) {
      // delta of the source bone since its rest, applied to the lined-up target rest
      const delta = wq(sb.get(sn)).multiply(sRestQ.get(sn).clone().invert());
      g = delta.multiply(align.get(tn)).multiply(tRestQ.get(tn));
    } else g = parentQ.clone().multiply(tRestLocal.get(tn));
    world.set(tn, g);
    const local = parentQ.clone().invert().multiply(g);
    local.toArray(rot.get(tn), f * 4);
  }
  hipsY[f * 3 + 1] = wp(sHips).y / restHipsY; // normalized height, in place
}

// write a small glTF: the Mixamo skeleton (names only matter) + the clip
const doc = new Document();
const buf = doc.createBuffer();
const scene = doc.createScene('Scene');
const nodes = new Map();
for (const o of order) {
  const n = doc.createNode(clean(o.name)).setRotation(o.quaternion.toArray()).setTranslation(o === hips ? [0, 1, 0] : o.position.toArray());
  nodes.set(clean(o.name), n);
  const parent = o === hips ? null : nodes.get(clean(o.parent.name));
  parent ? parent.addChild(n) : scene.addChild(n);
}
const anim = doc.createAnimation(clipName);
const input = doc.createAccessor().setType('SCALAR').setArray(times).setBuffer(buf);
const add = (node, path, arr, type) => {
  const out = doc.createAccessor().setType(type).setArray(arr).setBuffer(buf);
  const s = doc.createAnimationSampler().setInput(input).setOutput(out).setInterpolation('LINEAR');
  anim.addSampler(s).addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(s));
};
for (const [n, arr] of rot) add(nodes.get(n), 'rotation', arr, 'VEC4');
add(nodes.get('Hips'), 'translation', hipsY, 'VEC3');
mkdirSync('source/animations', { recursive: true });
await new NodeIO().write(`source/animations/${clipName}.glb`, doc);
console.log('retargeted', clipName, clip.duration.toFixed(2) + 's', frames, 'frames');
