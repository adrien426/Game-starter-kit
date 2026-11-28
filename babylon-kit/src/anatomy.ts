// The inside of the body: what a bullet, a blade or a bat really damages.
// The skeleton of the character gives the bones (skull, cervical / thoracic / lumbar
// vertebrae, ribs, sternum, clavicles, pelvis, humerus, radius / ulna, femur,
// tibia / fibula); the organs and the big arteries are placed from those bones
// (brain, heart, lungs, liver, spleen, kidneys, stomach and intestines, aorta,
// carotids, brachial and femoral arteries, spinal cord). The path of the bullet
// through the body tells what it crosses: a bullet goes through, a knife only
// reaches what is close under the skin, a bat breaks bones but cuts nothing.
import { Vector3 } from '@babylonjs/core';
import type { Actor } from './character';

export type WoundKind = 'bullet' | 'blade' | 'stab' | 'blunt';
export type Limb = 'legL' | 'legR' | 'armL' | 'armR' | 'pelvis' | 'spine';

export interface Wound {
  damage: number; // health lost at once
  bleed: number; // extra bleeding (health per second)
  lethal: boolean; // brain, heart, spinal cord in the neck: dead at once
  labels: string[]; // what was hit, in French, for the screen
  breaks: Limb[]; // what no longer works
  noBreath?: boolean; // a lung: out of breath
}

const near = (path: Vector3[], p: Vector3) => Math.min(...path.map((q) => Vector3.Distance(q, p)));
const nearSeg = (path: Vector3[], a: Vector3, b: Vector3) => {
  const ab = b.subtract(a), l2 = Math.max(1e-6, ab.lengthSquared());
  return Math.min(...path.map((q) => {
    const t = Math.max(0, Math.min(1, Vector3.Dot(q.subtract(a), ab) / l2));
    return Vector3.Distance(q, a.add(ab.scale(t)));
  }));
};

/**
 * What a hit does inside the body.
 * entry: where it touched the body; d: its direction; power: ~1 for a pistol, 2+ for a rifle / sniper.
 */
export function woundFromHit(a: Actor, entry: Vector3, d: Vector3, kind: WoundKind, power: number): Wound {
  const B = (n: string) => a.bonePos(n);
  const f = a.forward, right = new Vector3(f.z, 0, -f.x), up = new Vector3(0, 1, 0);
  // how deep it goes: a bullet crosses the body, a knife ~12 cm, a sword cut ~8 cm, a bat stays outside
  const depth = kind === 'bullet' ? 0.7 : kind === 'stab' ? 0.13 : kind === 'blade' ? 0.09 : 0.02;
  const path: Vector3[] = [];
  for (let i = 0; i <= 14; i++) path.push(entry.add(d.scale((depth * i) / 14)));
  const w: Wound = { damage: 0, bleed: 0, lethal: false, labels: [], breaks: [] };
  const add = (label: string, dmg: number, bleed = 0) => { w.labels.push(label); w.damage += dmg; w.bleed += bleed; };

  // which part of the body it entered (closest bone, relative to the thickness)
  let zone = a.hitZone(entry);
  let part = a.closestBone(entry);
  // the neck and the head by height (the chest capsule reaches up to the neck)
  const yN = B('Neck').y, yH = B('Head').y;
  const axisD = Math.hypot(entry.x - B('Neck').x, entry.z - B('Neck').z);
  if (axisD < 0.16 && !/Arm|Hand/.test(part)) {
    if (entry.y > yH - 0.03) { zone = 'head'; part = 'Head'; } else if (entry.y > yN) { zone = 'head'; part = 'Neck'; }
  }
  const side = /Left/.test(part) ? 'gauche' : 'droit';
  const sideF = /Left/.test(part) ? 'gauche' : 'droite';
  const chestC = Vector3.Lerp(B('Spine1'), B('Spine2'), 0.55);
  const back = f.scale(-0.06); // the spine is at the back of the trunk

  if (zone === 'head' && part !== 'Neck') {
    const jaw = entry.y < yH + 0.05 && Vector3.Dot(entry.subtract(B('Head')), f) > 0.02;
    if (kind === 'blunt') {
      add(power > 1 ? 'Crâne fracturé' : 'Commotion cérébrale', power > 1 ? 55 : 30, 1);
    } else if (jaw) {
      add('Mâchoire fracassée', 30, 3);
    } else {
      add('Crâne et cerveau', 0); w.lethal = true;
    }
    return w;
  }
  if (part === 'Neck') {
    if (kind !== 'blunt' && nearSeg(path, B('Neck').add(back), B('Head').add(back)) < 0.035) {
      add('Moelle épinière (cou)', 0); w.lethal = true; return w;
    }
    if (kind === 'blunt') { add('Vertèbres cervicales', 35); return w; }
    add('Artère carotide : hémorragie massive', 20, 14);
    return w;
  }

  if (zone === 'heart' || zone === 'lungs' || zone === 'belly' || part === 'Hips' || part === 'Spine') {
    if (kind === 'blunt') {
      if (part === 'Hips') { add('Bassin fracturé', 25); w.breaks.push('pelvis'); }
      else add(power > 1 ? 'Côtes cassées' : 'Coup dans les côtes', power > 1 ? 22 : 12);
      return w;
    }
    // organs: is the path close to them?
    const heart = chestC.subtract(right.scale(0.04)).add(f.scale(0.04));
    const lungY = Vector3.Lerp(B('Spine1'), B('Spine2'), 0.75);
    const liver = Vector3.Lerp(B('Spine'), B('Spine1'), 0.85).add(right.scale(0.07)).add(f.scale(0.03));
    const spleen = Vector3.Lerp(B('Spine'), B('Spine1'), 0.85).subtract(right.scale(0.08));
    const kidneyY = Vector3.Lerp(B('Spine'), B('Spine1'), 0.35).add(f.scale(-0.05));
    const gut = Vector3.Lerp(B('Hips'), B('Spine'), 0.7).add(f.scale(0.05));
    const spineA = B('Hips').add(back), spineB = B('Neck').add(back);
    const aortaA = B('Spine').add(f.scale(-0.02)), aortaB = B('Spine2').add(f.scale(-0.02));
    if (near(path, heart) < 0.06) { add('Cœur', 0); w.lethal = true; return w; }
    if (nearSeg(path, spineA, spineB) < 0.03) {
      add('Colonne vertébrale : paralysé', 30, 2); w.breaks.push('spine');
    }
    if (nearSeg(path, aortaA, aortaB) < 0.02) add('Aorte : hémorragie massive', 25, 20);
    for (const s of [-1, 1]) {
      const lung = lungY.add(right.scale(0.09 * s)).add(f.scale(0.01));
      if (near(path, lung) < 0.08) { add('Poumon ' + (s > 0 ? 'droit' : 'gauche') + ' perforé', 18, 4); w.noBreath = true; }
      const kidney = kidneyY.add(right.scale(0.065 * s));
      if (near(path, kidney) < 0.045) add('Rein ' + (s > 0 ? 'droit' : 'gauche'), 15, 4);
    }
    if (near(path, liver) < 0.08) add('Foie : hémorragie', 20, 6);
    if (near(path, spleen) < 0.05) add('Rate : hémorragie', 18, 5);
    if (near(path, gut) < 0.11) add('Estomac / intestins', 14, 1.5);
    // bones of the trunk on the way
    if (zone !== 'belly' && part !== 'Hips') {
      const top = Vector3.Distance(entry, B('Neck')) < 0.13;
      if (top) add('Clavicule ' + sideF + ' cassée', 8);
      else if (kind === 'bullet' && Math.random() < 0.6) add('Côte cassée', 6);
    }
    if (part === 'Hips' && kind === 'bullet' && nearSeg(path, B('LeftUpLeg'), B('RightUpLeg')) < 0.06) {
      add('Bassin fracturé', 15); w.breaks.push('pelvis');
    }
    if (!w.labels.length) add(zone === 'belly' ? 'Ventre (muscles)' : 'Poitrine (muscles)', 10, 0.8);
    return w;
  }

  // limbs: bone, artery, flesh
  const leg = /Leg/.test(part), upper = /UpLeg|Arm$/.test(part);
  const limb: Limb = leg ? (side === 'gauche' ? 'legL' : 'legR') : side === 'gauche' ? 'armL' : 'armR';
  const NEXT: Record<string, string> = { UpLeg: 'Leg', Leg: 'Foot', Arm: 'ForeArm', ForeArm: 'Hand' };
  const base = part.replace(/^(Left|Right)/, '');
  const A = B(part), Z = B(part.replace(base, NEXT[base] ?? base));
  const boneName = leg ? (upper ? 'Fémur' : 'Tibia et péroné') : upper ? 'Humérus' : 'Radius et cubitus';
  const dBone = nearSeg(path, A, Z);
  const breaks = kind === 'blunt' ? Math.random() < 0.35 * power : kind === 'blade' ? Math.random() < 0.4 : dBone < (upper ? 0.03 : 0.025) || (kind === 'bullet' && Math.random() < 0.15 * power);
  if (breaks) { add(boneName + ' ' + side + ' cassé', kind === 'blunt' ? 12 : 10, kind === 'blunt' ? 0 : 1); w.breaks.push(limb); }
  // the big arteries run on the inner side of the thigh and the arm
  const inner = right.scale(side === 'gauche' ? 0.03 : -0.03);
  if (upper && kind !== 'blunt' && nearSeg(path, A.add(inner), Vector3.Lerp(A, Z, 0.7).add(inner)) < 0.022) {
    add(leg ? 'Artère fémorale : hémorragie massive' : 'Artère du bras : hémorragie', 10, leg ? 10 : 5);
  }
  const fem = leg && upper; // "la cuisse" (feminine), the others masculine
  if (!w.labels.length) add((leg ? (upper ? 'Cuisse' : 'Mollet') : upper ? 'Bras' : 'Avant-bras') + ' ' + (fem ? sideF : side), kind === 'blunt' ? 8 : 7, kind === 'blunt' ? 0 : 0.8);
  void up;
  return w;
}
