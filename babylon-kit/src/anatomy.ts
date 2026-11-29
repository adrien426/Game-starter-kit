// The inside of the body: what a bullet, a blade or a bat really damages.
//
// The skeleton of the character (Mixamo bones) is the frame. From it the real
// anatomy is placed: the bones (skull: frontal, parietal, temporal, occipital;
// face: nose, eye sockets, cheekbones, jaw; the 33 vertebrae C1-C7, T1-T12,
// L1-L5, sacrum, coccyx; the 24 ribs, sternum, clavicles, shoulder blades,
// pelvis, humerus, radius / ulna, wrist / hand bones, femur, kneecap, tibia /
// fibula, ankle / foot bones), the organs (brain, eyes, trachea, oesophagus,
// heart, lungs, diaphragm, liver, gall bladder, spleen, stomach, pancreas,
// kidneys, intestines, bladder), the vessels (carotids, jugulars, subclavian,
// aorta, vena cava, iliac, brachial, femoral, popliteal), the nerves (spinal
// cord, brachial plexus, radial / ulnar / median, sciatic, femoral) and the
// joints with their ligaments (shoulder, elbow, wrist, hip, knee, ankle).
//
// The path of the hit through the body tells what it crosses: a bullet goes
// through, a knife only reaches what is close under the skin, a sword cuts a
// few centimetres deep, a bat breaks bones but cuts nothing.
import { Vector3 } from '@babylonjs/core';
import type { Actor } from './character';

export type WoundKind = 'bullet' | 'blade' | 'stab' | 'blunt';
/** What no longer works: a leg / an arm (broken bone, cut nerve, torn ligament), the pelvis, the spine. */
export type Limb = 'legL' | 'legR' | 'armL' | 'armR' | 'pelvis' | 'spine';

export interface Wound {
  damage: number; // health lost at once
  bleed: number; // extra bleeding (health per second)
  lethal: boolean; // brain, heart, spinal cord in the neck: dead at once
  labels: string[]; // what was hit, in French, for the screen
  breaks: Limb[]; // what no longer works
  noBreath?: boolean; // lung, trachea, diaphragm: out of breath
  cause?: 'head' | 'heart' | 'spine' | 'bleed' | 'body'; // how it kills (for the fall)
}

const near = (path: Vector3[], p: Vector3) => Math.min(...path.map((q) => Vector3.Distance(q, p)));
const nearSeg = (path: Vector3[], a: Vector3, b: Vector3) => {
  const ab = b.subtract(a), l2 = Math.max(1e-6, ab.lengthSquared());
  return Math.min(...path.map((q) => {
    const t = Math.max(0, Math.min(1, Vector3.Dot(q.subtract(a), ab) / l2));
    return Vector3.Distance(q, a.add(ab.scale(t)));
  }));
};
/** 0 at a, 1 at b: where p is along a -> b. */
const along = (p: Vector3, a: Vector3, b: Vector3) => {
  const ab = b.subtract(a);
  return Math.max(0, Math.min(1, Vector3.Dot(p.subtract(a), ab) / Math.max(1e-6, ab.lengthSquared())));
};

/**
 * What a hit does inside the body.
 * entry: where it touched the body; d: its direction; power: ~1 for a pistol, 2+ for a rifle / sniper.
 */
export function woundFromHit(a: Actor, entry: Vector3, d: Vector3, kind: WoundKind, power: number): Wound {
  const B = (n: string) => a.bonePos(n);
  const f = a.forward, right = new Vector3(f.z, 0, -f.x);
  // how deep it goes: a bullet crosses the body, a knife ~13 cm, a sword cut ~9 cm, a bat stays outside
  const depth = kind === 'bullet' ? 0.7 : kind === 'stab' ? 0.13 : kind === 'blade' ? 0.09 : 0.02;
  const path: Vector3[] = [];
  for (let i = 0; i <= 16; i++) path.push(entry.add(d.scale((depth * i) / 16)));
  const w: Wound = { damage: 0, bleed: 0, lethal: false, labels: [], breaks: [], cause: 'body' };
  const add = (label: string, dmg: number, bleed = 0) => { w.labels.push(label); w.damage += dmg; w.bleed += bleed; };
  const kill = (label: string, cause: Wound['cause']) => { w.labels.push(label); w.lethal = true; w.cause = cause; };
  const cuts = kind !== 'blunt';
  const front = Vector3.Dot(entry.subtract(B('Spine1')), f) > 0; // came in from the front
  const sideOf = (p: Vector3, c: Vector3) => (Vector3.Dot(p.subtract(c), right) > 0 ? 'droit' : 'gauche');

  // which part of the body it entered (closest bone, relative to the thickness)
  let zone = a.hitZone(entry);
  let part = a.closestBone(entry);
  // the neck and the head by height (the chest capsule reaches up to the neck)
  const yN = B('Neck').y, yH = B('Head').y;
  const axisD = Math.hypot(entry.x - B('Neck').x, entry.z - B('Neck').z);
  if (axisD < 0.16 && !/Arm|Hand/.test(part)) {
    if (entry.y > yH - 0.03) { zone = 'head'; part = 'Head'; } else if (entry.y > yN) { zone = 'head'; part = 'Neck'; }
  }
  const back = f.scale(-0.06); // the spine is at the back of the trunk

  // ------------------------------------------------------------------ head
  if (zone === 'head' && part !== 'Neck') {
    const head = B('Head'), top = a.model.nodes.has('HeadTop_End') ? B('HeadTop_End') : head.add(new Vector3(0, 0.2, 0));
    const h = along(entry, head, top); // 0 jaw .. 1 top of the skull
    const rel = entry.subtract(Vector3.Lerp(head, top, h));
    const fw = Vector3.Dot(rel, f), sd = Vector3.Dot(rel, right);
    const s = sd > 0 ? 'droit' : 'gauche', sF = sd > 0 ? 'droite' : 'gauche';
    let bone: string;
    if (fw > 0.03 && h < 0.28) bone = 'Mâchoire (mandibule)';
    else if (fw > 0.03 && h < 0.42) bone = Math.abs(sd) < 0.02 ? 'Nez et maxillaire' : 'Pommette ' + sF + ' (os zygomatique)';
    else if (fw > 0.03 && h < 0.55) bone = Math.abs(sd) < 0.025 ? 'Nez' : 'Œil ' + s + ' (orbite)';
    else if (fw > 0.02) bone = 'Os frontal (front)';
    else if (fw < -0.03) bone = 'Os occipital (arrière du crâne)';
    else if (h > 0.75) bone = 'Os pariétal (haut du crâne)';
    else bone = 'Os temporal ' + s + ' (tempe)';
    const face = /Mâchoire|Nez|Pommette/.test(bone);
    if (kind === 'blunt') {
      if (face) add(bone + ' : fracture', 22 * power, 1.5);
      else add(power > 1.2 ? bone + ' : fracture · commotion' : 'Commotion cérébrale', power > 1.2 ? 55 : 30, 1);
      return w;
    }
    // a bullet through the skull reaches the brain: dead. Only the jaw or a cheekbone can be survived
    if (kind === 'bullet' && !/Mâchoire|Pommette/.test(bone)) { kill(bone + ' · cerveau', 'head'); return w; }
    const brain = Vector3.Lerp(head, top, 0.6);
    if (near(path, brain) < 0.075) { kill(bone + ' · cerveau', 'head'); return w; }
    add(bone + (cuts && kind !== 'bullet' ? ' : entaille' : ' : fracture'), kind === 'bullet' ? 30 : 18, 3);
    return w;
  }
  // ------------------------------------------------------------------ neck
  if (part === 'Neck') {
    const n0 = B('Neck'), n1 = B('Head');
    const lvl = Math.min(7, Math.max(1, Math.round(7 - along(entry, n0, n1) * 6))); // C7 at the bottom, C1 under the skull
    if (kind === 'blunt') { add(`Vertèbre cervicale C${lvl} · ligaments du cou`, 35); return w; }
    if (nearSeg(path, n0.add(back), n1.add(back)) < 0.035) { kill(`Moelle épinière (C${lvl})`, 'spine'); return w; }
    const fwd = f.scale(0.035);
    if (nearSeg(path, n0.add(fwd), n1.add(fwd)) < 0.018) add('Trachée : il étouffe', 20, 6), (w.noBreath = true);
    for (const sgn of [-1, 1]) {
      const o = right.scale(0.03 * sgn).add(f.scale(0.015));
      if (nearSeg(path, n0.add(o), n1.add(o)) < 0.016) add(`Carotide ${sgn > 0 ? 'droite' : 'gauche'} : hémorragie massive`, 20, 16);
      const j = right.scale(0.04 * sgn);
      if (nearSeg(path, n0.add(j), n1.add(j)) < 0.014) add(`Veine jugulaire ${sgn > 0 ? 'droite' : 'gauche'}`, 12, 8);
    }
    if (!w.labels.length) add('Cou : muscles (sterno-cléido-mastoïdien)', 14, 2);
    return w;
  }

  // ------------------------------------------------------------------ trunk
  if (zone === 'heart' || zone === 'lungs' || zone === 'belly' || part === 'Hips' || part === 'Spine') {
    const hips = B('Hips'), sp = B('Spine'), s1 = B('Spine1'), s2 = B('Spine2'), neck = B('Neck');
    const spineA = hips.add(back), spineB = neck.add(back);
    const hT = along(entry, hips, neck); // 0 pelvis .. 1 base of the neck
    const vert = hT > 0.5 ? `T${Math.min(12, Math.max(1, Math.round(12 - (hT - 0.5) / 0.5 * 11)))}`
      : hT > 0.2 ? `L${Math.min(5, Math.max(1, Math.round(5 - (hT - 0.2) / 0.3 * 4)))}` : 'Sacrum';
    const s = sideOf(entry, sp), sF = s === 'droit' ? 'droite' : 'gauche';
    if (kind === 'blunt') {
      if (part === 'Hips') { add('Bassin fracturé (os iliaque)', 25); w.breaks.push('pelvis'); }
      else if (hT > 0.45) add(power > 1.2 ? `Côtes ${s === 'droit' ? 'droites' : 'gauches'} cassées` : 'Coup dans les côtes', power > 1.2 ? 22 : 12);
      else add('Coup au ventre (organes secoués)', 16, 0.5);
      if (!front && Math.random() < 0.25 * power) { add(`Vertèbre ${vert} fêlée`, 10); }
      return w;
    }
    // ---- organs and vessels on the path
    const heart = Vector3.Lerp(s1, s2, 0.55).subtract(right.scale(0.04)).add(f.scale(0.04));
    if (near(path, heart) < 0.06) { kill('Cœur', 'heart'); return w; }
    if (nearSeg(path, spineA, spineB) < 0.028) {
      if (hT > 0.85) { kill(`Moelle épinière (${vert})`, 'spine'); return w; }
      add(`Colonne vertébrale (${vert}) · moelle épinière : paralysé`, 30, 2); w.breaks.push('spine');
    } else if (nearSeg(path, spineA, spineB) < 0.05) add(`Vertèbre ${vert} touchée`, 10);
    const aA = sp.add(f.scale(-0.02)), aB = s2.add(f.scale(-0.02));
    if (nearSeg(path, aA, aB) < 0.02) add('Aorte : hémorragie massive', 25, 20);
    else if (nearSeg(path, aA.add(right.scale(0.03)), aB.add(right.scale(0.03))) < 0.02) add('Veine cave : hémorragie massive', 20, 14);
    const lungY = Vector3.Lerp(s1, s2, 0.75);
    for (const sg of [-1, 1]) {
      const sideW = sg > 0 ? 'droit' : 'gauche';
      if (near(path, lungY.add(right.scale(0.09 * sg)).add(f.scale(0.01))) < 0.08) { add(`Poumon ${sideW} perforé (pneumothorax)`, 18, 4); w.noBreath = true; }
      if (near(path, Vector3.Lerp(sp, s1, 0.35).add(right.scale(0.065 * sg)).add(f.scale(-0.05))) < 0.045) add(`Rein ${sideW}`, 15, 4);
      if (near(path, Vector3.Lerp(s2, neck, 0.7).add(right.scale(0.09 * sg)).add(f.scale(0.03))) < 0.03) add(`Artère sous-clavière ${sg > 0 ? 'droite' : 'gauche'}`, 14, 10);
      if (part === 'Hips' && near(path, Vector3.Lerp(hips, B(sg > 0 ? 'RightUpLeg' : 'LeftUpLeg'), 0.5).add(f.scale(0.02))) < 0.03) add(`Artère iliaque ${sg > 0 ? 'droite' : 'gauche'}`, 15, 12);
    }
    const diaph = Vector3.Lerp(sp, s1, 0.9);
    if (nearSeg(path, diaph.subtract(right.scale(0.1)), diaph.add(right.scale(0.1))) < 0.03) { add('Diaphragme', 10, 1); w.noBreath = true; }
    const liver = Vector3.Lerp(sp, s1, 0.85).add(right.scale(0.07)).add(f.scale(0.03));
    if (near(path, liver) < 0.08) add('Foie : hémorragie', 20, 6);
    if (near(path, liver.add(f.scale(0.04)).subtract(new Vector3(0, 0.05, 0))) < 0.025) add('Vésicule biliaire', 8, 1);
    if (near(path, Vector3.Lerp(sp, s1, 0.85).subtract(right.scale(0.08))) < 0.05) add('Rate : hémorragie', 18, 5);
    if (near(path, Vector3.Lerp(sp, s1, 0.7).subtract(right.scale(0.05)).add(f.scale(0.05))) < 0.05) add('Estomac', 12, 1.5);
    if (near(path, Vector3.Lerp(sp, s1, 0.55).add(f.scale(-0.01))) < 0.04) add('Pancréas', 15, 3);
    if (near(path, Vector3.Lerp(hips, sp, 0.7).add(f.scale(0.05))) < 0.1) add('Intestins', 12, 1.5);
    if (near(path, hips.add(f.scale(0.06)).subtract(new Vector3(0, 0.03, 0))) < 0.04) add('Vessie', 10, 1);
    // ---- bones of the trunk on the way
    if (part !== 'Hips' && hT > 0.45) {
      const topCh = Vector3.Distance(entry, neck) < 0.13;
      const rib = Math.min(12, Math.max(1, Math.round(12 - (hT - 0.45) / 0.5 * 11)));
      if (topCh && front) add(`Clavicule ${sF} cassée`, 8);
      else if (!front && Math.abs(Vector3.Dot(entry.subtract(s2), right)) > 0.06 && hT > 0.7) add(`Omoplate ${sF} (scapula) cassée`, 8);
      else if (front && Math.abs(Vector3.Dot(entry.subtract(s1), right)) < 0.03) add('Sternum fracturé', 8);
      else if (kind === 'bullet' || Math.random() < 0.4) add(`${rib}${rib === 1 ? 're' : 'e'} côte ${sF} cassée`, 6);
    }
    if (part === 'Hips') {
      if (!front && hT < 0.12) add('Coccyx', 6);
      if (kind === 'bullet' && nearSeg(path, B('LeftUpLeg'), B('RightUpLeg')) < 0.06) { add('Bassin fracturé (os iliaque)', 15); w.breaks.push('pelvis'); }
      else if (!w.labels.length) add('Fessier ' + s, 8, 0.8);
    }
    if (!w.labels.length) add(zone === 'belly' ? 'Abdominaux' : front ? `Pectoral ${s}` : 'Muscles du dos', 10, 0.8);
    return w;
  }

  // ------------------------------------------------------------------ limbs
  const leg = /Leg/.test(part);
  const base = part.replace(/^(Left|Right)/, ''), sideName = /Left/.test(part) ? 'gauche' : 'droit';
  const limb: Limb = leg ? (sideName === 'gauche' ? 'legL' : 'legR') : sideName === 'gauche' ? 'armL' : 'armR';
  const NEXT: Record<string, string> = { UpLeg: 'Leg', Leg: 'Foot', Arm: 'ForeArm', ForeArm: 'Hand' };
  const A = B(part), Z = B(part.replace(base, NEXT[base] ?? base));
  const t = along(entry, A, Z), upper = base === 'UpLeg' || base === 'Arm';
  const inner = right.scale(sideName === 'gauche' ? 0.03 : -0.03); // toward the middle of the body
  const behind = Vector3.Dot(entry.subtract(Vector3.Lerp(A, Z, t)), f) < 0;
  const S = sideName, SF = sideName === 'gauche' ? 'gauche' : 'droite';
  let jointHit = '';
  // the joints at the ends of the bone, with their ligaments
  if (t < 0.12 || t > 0.9) {
    jointHit = base === 'UpLeg' ? (t < 0.12 ? `Hanche ${SF} (tête du fémur)` : `Genou ${S} : rotule et ligaments croisés`)
      : base === 'Leg' ? (t < 0.12 ? `Genou ${S} : ménisque et ligaments` : `Cheville ${SF} : ligaments, os du pied`)
        : base === 'Arm' ? (t < 0.12 ? `Épaule ${SF} : coiffe des rotateurs` : `Coude ${S} : ligaments`)
          : (t < 0.12 ? `Coude ${S}` : `Poignet ${S} : os du carpe, main`);
  }
  const boneName = base === 'UpLeg' ? 'Fémur' : base === 'Leg' ? (behind ? 'Péroné' : 'Tibia') : base === 'Arm' ? 'Humérus' : t > 0.5 ? 'Radius et cubitus' : 'Cubitus';
  const dBone = nearSeg(path, A, Z);
  const breaks = kind === 'blunt' ? Math.random() < 0.35 * power : kind === 'blade' ? Math.random() < 0.35 : dBone < (upper ? 0.03 : 0.025) || (kind === 'bullet' && Math.random() < 0.12 * power);
  if (jointHit) {
    add(jointHit + ' : touché', 12, cuts ? 1 : 0); w.breaks.push(limb);
  } else if (breaks) {
    add(`${boneName} ${S} cassé${boneName.includes(' et ') ? 's' : ''}`, kind === 'blunt' ? 12 : 10, cuts ? 1 : 0); w.breaks.push(limb);
  }
  if (cuts) {
    // vessels and nerves run on the inner side / behind
    const artery = base === 'UpLeg' ? 'fémorale' : base === 'Leg' ? 'poplitée' : base === 'Arm' ? 'brachiale' : 'radiale';
    const ar = base === 'Leg' ? Vector3.Lerp(A, Z, 0.08).add(f.scale(-0.04)) : null; // behind the knee
    if (ar ? near(path, ar) < 0.03 : nearSeg(path, A.add(inner), Vector3.Lerp(A, Z, 0.7).add(inner)) < 0.022) {
      add(`Artère ${artery} ${SF} : hémorragie ${base === 'UpLeg' ? 'massive' : 'forte'}`, 10, base === 'UpLeg' ? 10 : base === 'Arm' ? 6 : 4);
    }
    const nerve = base === 'UpLeg' ? (behind ? 'Nerf sciatique' : 'Nerf fémoral') : base === 'Leg' ? 'Nerf fibulaire' : base === 'Arm' ? (t < 0.25 ? 'Plexus brachial' : 'Nerf radial') : t > 0.5 ? 'Nerf médian' : 'Nerf cubital';
    const nerveP = base === 'UpLeg' && behind ? f.scale(-0.04) : inner.scale(0.7);
    if (nearSeg(path, A.add(nerveP), Z.add(nerveP)) < 0.015) { add(`${nerve} ${S} coupé : ${leg ? 'la jambe' : 'la main'} ne répond plus`, 8); if (!w.breaks.includes(limb)) w.breaks.push(limb); }
  }
  if (!w.labels.length) {
    const muscle = base === 'UpLeg' ? (behind ? 'Ischio-jambiers' : 'Quadriceps') : base === 'Leg' ? 'Mollet' : base === 'Arm' ? (behind ? 'Triceps' : 'Biceps') : 'Avant-bras';
    add(`${muscle} ${muscle === 'Ischio-jambiers' ? S + 's' : S}`, kind === 'blunt' ? 8 : 7, cuts ? 0.8 : 0);
  }
  return w;
}
