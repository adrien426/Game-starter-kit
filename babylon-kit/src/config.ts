// Every tuning value of the kit lives here.

/** Player settings kept in the browser (pause menu). */
export const SETTINGS = {
  get(key: string, def: string): string { try { return localStorage.getItem('kit-' + key) ?? def; } catch { return def; } },
  set(key: string, v: string): void { try { localStorage.setItem('kit-' + key, v); } catch { /* private mode */ } },
};

// ?quality=low in the address wins, else the pause-menu choice
export const QUALITY = (new URLSearchParams(location.search).get('quality') ?? SETTINGS.get('quality', 'high')) as 'low' | 'high';

/** Characters the player can pick (pause menu / first start). */
export const CHARACTERS = [
  { name: 'Adam', url: 'models/characters/adam.glb' },
  { name: 'Lucia', url: 'models/characters/lucia.glb' }, // static model from the Drive, given the Mixamo skeleton (tools/characters/autorig.mjs)
]; // the others (James, Léa, Agent, Soldat...) are the people of the city (NPCS)

export const PHYSICS = {
  gravity: -9.81,
  step: 1 / 60, // fixed physics step (same result at 30 or 144 FPS)
};

export const PLAYER = {
  model: 'models/characters/adam.glb',
  height: 1.8, // capsule height (m)
  radius: 0.32,
  walkSpeed: 1.7,
  runSpeed: 4.6,
  sprintSpeed: 7.2,
  airControl: 2.5, // m/s speed reachable in the air
  jumpHeight: 1.2, // m
  turnSpeed: 12, // how fast the body turns toward the movement direction
  maxStepHeight: 0.38, // stairs and curbs up to this height are climbed
  enterCarDistance: 3.5,
  maxHealth: 100,
  regenDelay: 5, // s without damage before health comes back
  regenRate: 8, // health per second
};

export const ANIMATIONS_URL = 'models/characters/animations.glb';

export const CAMERA = {
  distance: 4.2,
  carDistance: 7.5,
  minDistance: 1.6,
  maxDistance: 14,
  height: 1.55, // look-at point above the feet
  sensitivity: 0.0025,
  touchSensitivity: 0.006,
  minPitch: -0.5,
  maxPitch: 1.2,
};

export interface CarType {
  name: string;
  model: string;
  size: [number, number, number]; // width, height, length (m)
  wheelRadius: number;
  wheelX: number;
  wheelZ: number;
  wheelY: number;
  seat: [number, number, number]; // driver feet, model space (glTF)
  roof: number; // inside height of the roof: the driver's head is kept under it
  bike?: boolean; // two wheels: kept upright by the physics, leans in turns (visual)
  mass: number;
  engineForce: number; // N at the wheels
  topSpeedKmh: number;
  grip: number; // tyre friction coefficient
  police?: boolean;
  /** Rider pose: seated (default) or standing (scooter). */
  rider?: 'seated' | 'standing';
  /** Riding pose (model space, glTF): hips on the saddle, hands on the grips, feet on the pedals. */
  ride?: { saddle?: [number, number, number]; grips: [number, number, number]; pedals?: [number, number, number][]; lean: number };
  /** No nitro (bicycle, scooter). */
  noNitro?: boolean;
  /** Model made of many small parts: merge them (fewer draw calls). */
  mergeParts?: boolean;
  /** Parts missing from the model, chassis space: [y, zMin, zMax, width]. */
  roofPanel?: [number, number, number, number];
  cabinFloor?: [number, number, number, number];
}

// Wheel positions come from the GTA5 project's .json files. Model forward = +Z.
export const CARS: Record<string, CarType> = {
  kia: {
    name: 'Citadine', model: 'models/vehicles/kia.glb',
    size: [1.7, 1.3, 3.6], wheelRadius: 0.297, wheelX: 0.69, wheelZ: 1.19, wheelY: 0.297,
    seat: [0.33, 0.12, -0.05], roof: 1.49, mass: 1000, engineForce: 6000, topSpeedKmh: 155, grip: 1.25,
  },
  nsx: {
    name: 'Sportive', model: 'models/vehicles/nsx.glb',
    size: [1.95, 1.07, 4.45], wheelRadius: 0.329, wheelX: 0.8, wheelZ: 1.32, wheelY: 0.329,
    seat: [-0.38, 0.0, -0.25], roof: 1.08, mass: 1400, engineForce: 12500, topSpeedKmh: 255, grip: 1.5,
    roofPanel: [1.125, -0.45, 0.45, 1.05], cabinFloor: [0.2, -1.2, 1.1, 1.5],
  },
  h2r: {
    name: 'Superbike', model: 'models/vehicles/h2r.glb', bike: true,
    size: [0.6, 1.2, 2.4], wheelRadius: 0.39, wheelX: 0.22, wheelZ: 0.88, wheelY: 0.39,
    seat: [0, 0.45, -0.25], roof: 9, mass: 300, engineForce: 4800, topSpeedKmh: 245, grip: 1.6,
  },
  ferrari: {
    name: 'Ferrari', model: 'models/vehicles/ferrari.glb',
    size: [2.0, 1.12, 4.53], wheelRadius: 0.358, wheelX: 0.82, wheelZ: 1.325, wheelY: 0.358,
    seat: [-0.38, 0.02, -0.2], roof: 1.18, mass: 1350, engineForce: 13500, topSpeedKmh: 275, grip: 1.55,
  },
  concept: {
    name: 'Concept', model: 'models/vehicles/concept.glb',
    size: [2.1, 1.06, 4.36], wheelRadius: 0.384, wheelX: 0.98, wheelZ: 1.4, wheelY: 0.384,
    seat: [-0.4, 0.02, -0.15], roof: 1.09, mass: 1450, engineForce: 12000, topSpeedKmh: 250, grip: 1.5,
  },
  bicycle: {
    name: 'Vélo', model: 'models/vehicles/bicycle.glb', bike: true, mergeParts: true,
    size: [0.5, 1.05, 1.75], wheelRadius: 0.356, wheelX: 0.12, wheelZ: 0.52, wheelY: 0.356,
    seat: [0, 0.38, -0.22], roof: 9, mass: 95, engineForce: 1450, topSpeedKmh: 60, grip: 1.35, noNitro: true,
    // pedals: offsets from the crank axle (the "crank" node of the model turns with the rear wheel)
    ride: { saddle: [0, 1.04, -0.32], grips: [0.19, 0.94, 0.53], pedals: [[-0.105, 0.067, 0.171], [0.105, -0.058, -0.164]], lean: 0.6 },
  },
  wolverine: {
    name: 'Blindé lance-roquettes', model: 'models/vehicles/wolverine.glb',
    size: [3.4, 2.6, 7.4], wheelRadius: 0.45, wheelX: 1.75, wheelZ: 2.2, wheelY: 0.45,
    seat: [0.6, 1.0, 2.3], roof: 2.3, mass: 9000, engineForce: 52000, topSpeedKmh: 75, grip: 1.7,
  },
  bmx: {
    name: 'BMX', model: 'models/vehicles/bmx.glb', bike: true,
    size: [0.6, 1.1, 1.75], wheelRadius: 0.33, wheelX: 0.1, wheelZ: 0.551, wheelY: 0.33,
    seat: [0, 0.38, -0.22], roof: 9, mass: 80, engineForce: 1500, topSpeedKmh: 55, grip: 1.4, noNitro: true,
    ride: { saddle: [0, 0.81, -0.28], grips: [0.36, 1.1, 0.37], pedals: [[0.17, 0.026, -0.153], [-0.147, 0.035, 0.153]], lean: 0.35 },
  },
  scooter: {
    name: 'Trottinette', model: 'models/vehicles/scooter.glb', bike: true, rider: 'standing',
    size: [0.45, 1.14, 1.12], wheelRadius: 0.11, wheelX: 0.1, wheelZ: 0.42, wheelY: 0.11,
    seat: [0, 0.14, 0.02], roof: 9, mass: 90, engineForce: 1300, topSpeedKmh: 50, grip: 1.25, noNitro: true,
    ride: { grips: [0.2, 1.08, 0.4], lean: 0.12 },
  },
  volvo: {
    name: 'Police', model: 'models/vehicles/volvo.glb', police: true,
    size: [1.8, 1.45, 4.5], wheelRadius: 0.353, wheelX: 0.85, wheelZ: 1.46, wheelY: 0.36,
    seat: [0.42, 0.18, -0.1], roof: 1.6, mass: 1500, engineForce: 9200, topSpeedKmh: 200, grip: 1.35,
  },
  // ---- from the Drive: "Taxi / Police / Car" pack, low-poly pack, motorbikes (tools: carify / moto)
  taxi: {
    name: 'Taxi', model: 'models/vehicles/taxi.glb',
    size: [1.85, 1.5, 5.0], wheelRadius: 0.329, wheelX: 0.762, wheelZ: 1.363, wheelY: 0.329,
    seat: [0.39, 0.15, -0.15], roof: 1.48, mass: 1600, engineForce: 8500, topSpeedKmh: 180, grip: 1.3,
  },
  police: {
    name: 'Police US', model: 'models/vehicles/police.glb', police: true,
    size: [1.85, 1.5, 5.0], wheelRadius: 0.328, wheelX: 0.76, wheelZ: 1.359, wheelY: 0.328,
    seat: [0.39, 0.15, -0.15], roof: 1.48, mass: 1700, engineForce: 11000, topSpeedKmh: 210, grip: 1.35,
  },
  oldcar: {
    name: 'Berline', model: 'models/vehicles/oldcar.glb',
    size: [1.85, 1.4, 5.0], wheelRadius: 0.329, wheelX: 0.762, wheelZ: 1.363, wheelY: 0.329,
    seat: [0.39, 0.15, -0.15], roof: 1.4, mass: 1500, engineForce: 8000, topSpeedKmh: 180, grip: 1.3,
  },
  hatch: {
    name: 'Compacte', model: 'models/vehicles/hatch.glb',
    size: [1.75, 1.42, 3.95], wheelRadius: 0.349, wheelX: 0.679, wheelZ: 1.231, wheelY: 0.349,
    seat: [0.36, 0.15, -0.1], roof: 1.38, mass: 1100, engineForce: 6500, topSpeedKmh: 165, grip: 1.3,
  },
  classic: {
    name: 'Classique', model: 'models/vehicles/classic.glb',
    size: [1.85, 1.45, 4.7], wheelRadius: 0.371, wheelX: 0.738, wheelZ: 1.306, wheelY: 0.371,
    seat: [0.38, 0.15, -0.15], roof: 1.4, mass: 1500, engineForce: 8000, topSpeedKmh: 175, grip: 1.25,
  },
  muscle: {
    name: 'Muscle car', model: 'models/vehicles/muscle.glb',
    size: [1.95, 1.45, 4.75], wheelRadius: 0.401, wheelX: 0.788, wheelZ: 1.377, wheelY: 0.401,
    seat: [0.38, 0.15, -0.25], roof: 1.38, mass: 1600, engineForce: 13000, topSpeedKmh: 240, grip: 1.4,
  },
  sport: {
    name: 'Supercar', model: 'models/vehicles/sport.glb',
    size: [1.95, 1.3, 4.55], wheelRadius: 0.376, wheelX: 0.84, wheelZ: 1.285, wheelY: 0.376,
    seat: [0.38, 0.08, -0.2], roof: 1.25, mass: 1300, engineForce: 14000, topSpeedKmh: 280, grip: 1.55,
  },
  van: {
    name: 'Camionnette', model: 'models/vehicles/van.glb',
    size: [2.1, 1.85, 4.9], wheelRadius: 0.381, wheelX: 0.82, wheelZ: 1.654, wheelY: 0.381,
    seat: [0.42, 0.3, 0.55], roof: 1.8, mass: 2000, engineForce: 8000, topSpeedKmh: 150, grip: 1.2,
  },
  pickup: {
    name: 'Pick-up', model: 'models/vehicles/pickup.glb',
    size: [2.2, 1.8, 5.6], wheelRadius: 0.402, wheelX: 0.903, wheelZ: 1.687, wheelY: 0.402,
    seat: [0.45, 0.3, 0.2], roof: 1.75, mass: 2100, engineForce: 10500, topSpeedKmh: 175, grip: 1.3,
  },
  military: {
    name: 'Blindé', model: 'models/vehicles/military.glb',
    size: [3.0, 2.55, 6.2], wheelRadius: 0.54, wheelX: 1.148, wheelZ: 1.918, wheelY: 0.54,
    seat: [0.6, 0.55, 0.6], roof: 2.4, mass: 5000, engineForce: 24000, topSpeedKmh: 130, grip: 1.3,
  },
  monster: {
    name: 'Monster truck', model: 'models/vehicles/monster.glb',
    size: [2.3, 2.6, 5.6], wheelRadius: 0.594, wheelX: 1.053, wheelZ: 1.677, wheelY: 0.594,
    seat: [0.45, 1.0, 0.0], roof: 2.5, mass: 3000, engineForce: 19000, topSpeedKmh: 150, grip: 1.4,
  },
  sonic: {
    name: 'Moto Sonic', model: 'models/vehicles/sonic.glb', bike: true,
    size: [0.55, 1.0, 1.95], wheelRadius: 0.3, wheelX: 0.12, wheelZ: 0.682, wheelY: 0.3,
    seat: [0, 0.45, -0.3], roof: 9, mass: 140, engineForce: 3200, topSpeedKmh: 130, grip: 1.5,
    ride: { saddle: [0, 0.85, -0.4], grips: [0.26, 0.85, 0.36], lean: 0.3 },
  },
  jawa: {
    name: 'Jawa', model: 'models/vehicles/jawa.glb', bike: true,
    size: [0.7, 1.1, 2.05], wheelRadius: 0.325, wheelX: 0.12, wheelZ: 0.708, wheelY: 0.325,
    seat: [0, 0.45, -0.25], roof: 9, mass: 160, engineForce: 3000, topSpeedKmh: 130, grip: 1.45,
    ride: { saddle: [0, 0.83, -0.32], grips: [0.33, 1.05, 0.28], lean: 0.1 },
  },
  vespa: {
    name: 'Vespa', model: 'models/vehicles/vespa.glb', bike: true,
    size: [0.6, 1.03, 1.75], wheelRadius: 0.229, wheelX: 0.12, wheelZ: 0.621, wheelY: 0.229,
    seat: [0, 0.4, -0.3], roof: 9, mass: 120, engineForce: 2300, topSpeedKmh: 95, grip: 1.35,
    ride: { saddle: [0, 0.84, -0.38], grips: [0.29, 0.98, 0.32], lean: 0.05 },
  },
  spy: {
    name: 'Hypersport', model: 'models/vehicles/spy.glb', bike: true,
    size: [0.55, 1.08, 2.1], wheelRadius: 0.313, wheelX: 0.12, wheelZ: 0.752, wheelY: 0.32,
    seat: [0, 0.45, -0.3], roof: 9, mass: 210, engineForce: 5000, topSpeedKmh: 260, grip: 1.6,
    ride: { saddle: [0, 0.88, -0.36], grips: [0.3, 0.8, 0.45], lean: 0.45 },
  },
};

export const SUSPENSION = {
  rest: 0.32, // free length (m)
  sag: 0.1, // how much it compresses under the car weight
  damping: 0.45, // ratio of critical damping
  antiRoll: 0.7, // 0 = none, 1 = very stiff
  maxSteer: 0.6, // rad
  peakSlip: 0.12, // tyre slip angle (rad) giving the maximum grip
  steerSpeed: 3.0,
  brakeForce: 14000,
  dragCoef: 0.42,
};

// Where cars are parked at start: [type, x, z, heading (rad)]
export const CAR_SPAWNS: [string, number, number, number][] = [
  ['kia', 9.2, -16, 0],
  ['nsx', 12.7, -16, 0],
  ['volvo', 16.2, -16, 0],
  ['nsx', 36.5, 24, Math.PI], // in the garage
  ['h2r', 19.6, -16, 0],
  ['bicycle', 21.6, -16.5, 0],
  ['scooter', 23.0, -16.5, 0],
  // around the city
  ['ferrari', -45, 3.2, Math.PI / 2],
  ['concept', 3.2, 55, 0],
  ['kia', -3.2, -60, Math.PI],
  ['volvo', 70, -3.2, -Math.PI / 2],
  ['h2r', -3.4, 32, Math.PI],
  ['bicycle', -8.4, 40, 0], // sidewalks: beside the lamp posts (x = ±7.4)
  ['bicycle', 27, 7.6, Math.PI / 2],
  ['scooter', 8.4, -42, Math.PI],
  ['scooter', -12, -158, 0], // by the stadium
  ['taxi', -80, 3.2, Math.PI / 2],
  ['police', 3.2, -90, 0],
  ['van', -3.2, 85, Math.PI],
  ['pickup', -110, -3.2, -Math.PI / 2],
  ['muscle', 95, -3.2, -Math.PI / 2],
  ['hatch', -30, -3.2, -Math.PI / 2],
  ['military', -3.2, -120, Math.PI],
  ['monster', 3.2, 120, 0],
  ['jawa', 25.2, -16.5, 0],
  ['bmx', 27.0, -16.5, 0],
  ['bmx', -8.4, 70, 0],
  // the military corner of the airfield
  ['wolverine', -205, 216, Math.PI / 2],
  ['military', -190, 216, Math.PI / 2],
  ['sonic', -60, 3.4, Math.PI / 2],
  ['vespa', -8.4, -30, Math.PI],
  ['spy', 8.4, 60, 0],
  // the showroom: one of each, facing the street. Front row (gap in the middle: the way out
  // for the back row), then the big ones and the two-wheelers at the back
  ['kia', 49.8, 15.8, Math.PI],
  ['nsx', 53.7, 15.8, Math.PI],
  ['ferrari', 57.6, 15.8, Math.PI],
  ['concept', 61.5, 15.8, Math.PI],
  ['volvo', 65.4, 15.8, Math.PI],
  ['taxi', 69.3, 15.8, Math.PI],
  ['police', 73.2, 15.8, Math.PI],
  ['oldcar', 77.1, 15.8, Math.PI],
  ['hatch', 85.2, 15.8, Math.PI],
  ['classic', 89.1, 15.8, Math.PI],
  ['muscle', 93.0, 15.8, Math.PI],
  ['sport', 96.9, 15.8, Math.PI],
  ['van', 52.2, 27.5, Math.PI],
  ['pickup', 57.2, 27.5, Math.PI],
  ['military', 62.6, 27.5, Math.PI],
  ['monster', 68.0, 27.5, Math.PI],
  ['h2r', 72.0, 27.5, Math.PI],
  ['sonic', 74.7, 27.5, Math.PI],
  ['jawa', 77.4, 27.5, Math.PI],
  ['vespa', 80.1, 27.5, Math.PI],
  ['spy', 82.7, 27.5, Math.PI],
  ['bicycle', 85.3, 27.5, Math.PI],
  ['scooter', 87.6, 27.5, Math.PI],
  ['bmx', 89.6, 27.5, Math.PI],
];

// ---------------------------------------------------------------- sea, helicopter, boat

export const WATER = {
  level: -0.4, // sea surface height
  coastX: 110, // land ends here, the beach goes down into the sea toward +X
};

export interface PlaneType {
  name: string; model: string;
  length: number; span: number; width: number;
  body: [number, number]; // fuselage bottom / top (m)
  wingY: number; wingZ: number; chord: number;
  gear: [number, number, number][]; // wheel contact points (model space)
  pitchFix?: number; // turns the model so it stands level on its wheels (rad)
  seat: [number, number, number]; roof: number;
  mass: number; thrust: number; takeoffKmh: number; topSpeedKmh: number;
}
/** Aeroplanes (from the Drive). */
export const PLANES: Record<string, PlaneType> = {
  saab: {
    name: 'Avion Saab SK-60', model: 'models/vehicles/plane_saab.glb', length: 10.4, span: 9.28, width: 1.5,
    body: [0.6, 2.1], wingY: 0.9, wingZ: -0.6, chord: 2.2, gear: [[0, 0, 4.3], [1.55, 0, -0.1], [-1.55, 0, -0.1]],
    seat: [0.35, 0.75, 1.3], roof: 2.25, mass: 3500, thrust: 30000, takeoffKmh: 150, topSpeedKmh: 380,
  },
  cub: {
    name: 'Petit avion', model: 'models/vehicles/plane_cub.glb', length: 8, span: 8.54, width: 1.3,
    body: [0.6, 2.4], wingY: 2.6, wingZ: 0.6, chord: 1.6, gear: [[0.97, 0, 3.14], [-0.97, 0, 3.14], [0, 0, -1.28]],
    seat: [0, 0.85, 1.4], roof: 2.6, mass: 800, thrust: 5600, takeoffKmh: 85, topSpeedKmh: 220,
  },
};
/** The airfield, north-west of the city: runway along X. */
export const AIRPORT = { x0: -280, x1: -40, z: 270, width: 30 };
export const PLANE_SPAWNS: [string, number, number, number][] = [
  ['saab', -262, 270, Math.PI / 2], // at the start of the runway, facing east
  ['cub', -240, 238, Math.PI / 2], // on the apron, facing east (the runway is just north)
];

export const HELI = {
  name: 'Hélicoptère', model: 'models/vehicles/heli.glb',
  seat: [0.45, 1.05, 2.1] as [number, number, number], roof: 3.15,
  mass: 1800, maxSpeed: 55, maxClimb: 10, yawRate: 1.3,
  spawn: [44, -48, -Math.PI / 2] as [number, number, number],
};

export interface BoatType {
  name: string;
  model?: string; // glb (normalized: front +Z, bottom at y = 0); none = the speedboat built in code
  flip?: boolean; // the model faces -Z
  length: number; beam: number; height: number;
  draft: number; // how deep the hull sits in the water (m)
  mass: number; thrust: number; topSpeedKmh: number;
  seat: [number, number, number]; // where the driver sits (x, z; y is found on the model's seat)
  handlebar?: boolean; // jet-ski: hands on the bars, leaning forward
  seatY?: number; // hips height (chassis space), when the seat cannot be found from above (inside a dome)
  sub?: boolean; // submarine: dives (Shift) and comes up (Space)
}
export const BOATS: Record<string, BoatType> = {
  vedette: { name: 'Vedette', length: 6.6, beam: 2.4, height: 1.2, draft: 0, mass: 1100, thrust: 6000, topSpeedKmh: 70, seat: [-0.35, 0.3, -0.75] },
  speedboat1: { name: 'Hors-bord', model: 'models/boats/speedboat1.glb', length: 6.2, beam: 2.0, height: 1.0, draft: 0.18, mass: 900, thrust: 7000, topSpeedKmh: 85, seat: [0.3, 0.25, -0.6] },
  speedboat2: { name: 'Hors-bord sport', model: 'models/boats/speedboat2.glb', length: 5.6, beam: 1.5, height: 1.03, draft: 0.18, mass: 700, thrust: 6500, topSpeedKmh: 95, seat: [0, 0.25, -0.5] },
  jetski_kawa: { name: 'Jet-ski Kawasaki', model: 'models/boats/jetski_kawa.glb', length: 3.3, beam: 1.3, height: 1.2, draft: 0.1, mass: 380, thrust: 4200, topSpeedKmh: 95, seat: [0, 0.18, -0.35], handlebar: true },
  jetski_rwb: { name: 'Jet-ski', model: 'models/boats/jetski_rwb.glb', length: 3.2, beam: 1.2, height: 1.15, draft: 0.1, mass: 360, thrust: 4000, topSpeedKmh: 90, seat: [0, 0.18, -0.3], handlebar: true },
  jetski_red: { name: 'Jet-ski rouge', model: 'models/boats/jetski_red.glb', length: 3.3, beam: 1.2, height: 1.1, draft: 0.1, mass: 370, thrust: 4100, topSpeedKmh: 92, seat: [0, 0.15, -0.35], handlebar: true },
  yacht: { name: 'Yacht', model: 'models/boats/yacht.glb', length: 9.2, beam: 2.6, height: 1.92, draft: 0.45, mass: 4500, thrust: 17000, topSpeedKmh: 60, seat: [0.45, 0.5, -0.9] },
  superyacht: { name: 'Superyacht', model: 'models/boats/superyacht.glb', length: 46, beam: 10, height: 12.2, draft: 2.25, mass: 60000, thrust: 72000, topSpeedKmh: 40, seat: [0, 0, 15] },
  sub: { name: 'Sous-marin', model: 'models/boats/sub.glb', length: 5, beam: 2.5, height: 2.13, draft: 0.95, mass: 3000, thrust: 9000, topSpeedKmh: 22, seat: [0, 0, 1.55], seatY: -0.25, sub: true },
  cruiser: { name: 'Offshore', model: 'models/boats/cruiser.glb', length: 7.5, beam: 2.66, height: 1.75, draft: 0.22, mass: 2200, thrust: 9000, topSpeedKmh: 55, seat: [0, 0.6, -0.8] },
};
/** Boats at the marina: [type, x, z, heading]. */
export const BOAT_SPAWNS: [string, number, number, number][] = [
  // moored right against the pier (z -24 .. -20, x up to 152) so you can step on board
  ['jetski_rwb', 126, -19.0, Math.PI / 2], // north side
  ['vedette', 134, -18.4, Math.PI / 2],
  ['speedboat1', 143, -18.7, Math.PI / 2],
  ['jetski_kawa', 150, -19.0, Math.PI / 2],
  ['cruiser', 127, -25.9, Math.PI / 2], // south side
  ['speedboat2', 137, -25.4, Math.PI / 2],
  ['speedboat1', 145, -25.6, Math.PI / 2],
  ['jetski_red', 150.5, -25.0, Math.PI / 2],
  ['yacht', 158.5, -22, Math.PI / 2], // at the end of the pier
  ['sub', 156.5, -17.2, Math.PI / 2],
  ['superyacht', 240, 25, Math.PI / 2], // anchored off the coast (take a jet-ski)
];
/** Sea floor: the beach goes down to 4.6 m, then far out it drops to 30 m (for the submarine). */
export const SEA = { shelfEnd: 200, deepStart: 250, deep: -30 };
/** Where the sharks live (they stay in deep water). */
export const SHARK_SPAWNS: [number, number][] = [[175, -70], [215, 30], [260, 130]];
/** Kept for older code: the first boat type. */
export const BOAT = { ...BOATS.vedette, spawn: [134, -17.4, Math.PI / 2] as [number, number, number] };

export const PLAYER_SPAWN: [number, number, number] = [11, 0.2, -23];

// ---------------------------------------------------------------- combat

export const COMBAT = {
  punchDamage: 18,
  kickDamage: 34,
  punchRange: 1.5,
  meleeKnockback: 3.5, // m/s given to whoever is hit
  bulletImpulse: 60, // N.s on crates and cars
  aimDistance: 2.4, // camera distance while aiming
  aimShoulder: 0.5, // camera offset to the right while aiming
};

export interface WeaponDef {
  id: string;
  name: string;
  model: string | null;
  damage: number;
  fireRate: number; // shots per second
  auto: boolean;
  mag: number;
  reserve: number;
  range: number;
  spread: number; // rad
  length: number; // real length of the model (m)
  twoHands: boolean;
  melee?: boolean; // held in the hand, hits like a punch (katana)
  pellets?: number; // shotgun: bullets per shot
  zoom?: boolean; // sniper: the view zooms in while aiming
  flame?: boolean; // flamethrower: short range, fire effect
  flip?: boolean; // the model's muzzle / blade points to -Z: turned around
  grip?: number; // where the hand holds it, from the back (0..1); default 0.3 (guns)
}

export const WEAPONS: WeaponDef[] = [
  { id: 'fists', name: 'Poings', model: null, damage: 0, fireRate: 0, auto: false, mag: 0, reserve: 0, range: 0, spread: 0, length: 0, twoHands: false },
  { id: 'pistol', name: 'Pistolet', model: 'models/weapons/deagle.glb', damage: 34, fireRate: 4, auto: false, mag: 7, reserve: 63, range: 120, spread: 0.006, length: 0.27, twoHands: false },
  { id: 'rifle', name: "Fusil d'assaut", model: 'models/weapons/ak.glb', damage: 22, fireRate: 10, auto: true, mag: 30, reserve: 270, range: 200, spread: 0.014, length: 0.88, twoHands: true },
  // more in the gun shop (armurerie)
  { id: 'glock', name: 'Glock', model: 'models/weapons/glock.glb', damage: 26, fireRate: 6, auto: false, mag: 17, reserve: 102, range: 100, spread: 0.008, length: 0.19, twoHands: false, flip: true },
  { id: 'aug', name: 'AUG', model: 'models/weapons/aug.glb', damage: 24, fireRate: 11, auto: true, mag: 30, reserve: 240, range: 220, spread: 0.01, length: 0.75, twoHands: true, flip: true },
  { id: 'm16', name: 'M16', model: 'models/weapons/m16.glb', damage: 27, fireRate: 12, auto: true, mag: 30, reserve: 240, range: 240, spread: 0.009, length: 0.99, twoHands: true },
  { id: 'minigun', name: 'Minigun', model: 'models/weapons/minigun.glb', damage: 18, fireRate: 25, auto: true, mag: 200, reserve: 800, range: 160, spread: 0.035, length: 1.1, twoHands: true, flip: true },
  { id: 'rail', name: 'Railgun', model: 'models/weapons/rail.glb', damage: 250, fireRate: 0.8, auto: false, mag: 5, reserve: 25, range: 400, spread: 0, length: 1.15, twoHands: true },
  { id: 'revolver', name: 'Revolver', model: 'models/weapons/revolver.glb', damage: 48, fireRate: 2.5, auto: false, mag: 6, reserve: 48, range: 130, spread: 0.005, length: 0.24, twoHands: false, flip: true },
  { id: 'smg', name: 'Mitraillette', model: 'models/weapons/smg.glb', damage: 17, fireRate: 14, auto: true, mag: 32, reserve: 256, range: 90, spread: 0.02, length: 0.6, twoHands: true, flip: true },
  { id: 'smg2', name: 'Mitraillette compacte', model: 'models/weapons/smg2.glb', damage: 15, fireRate: 16, auto: true, mag: 30, reserve: 240, range: 80, spread: 0.024, length: 0.55, twoHands: true, flip: true },
  { id: 'carbine', name: 'Carabine', model: 'models/weapons/carbine.glb', damage: 30, fireRate: 7, auto: true, mag: 25, reserve: 200, range: 220, spread: 0.008, length: 0.9, twoHands: true, flip: true },
  { id: 'shotgun', name: 'Fusil à pompe', model: 'models/weapons/shotgun.glb', damage: 14, fireRate: 1.2, auto: false, mag: 8, reserve: 48, range: 45, spread: 0.06, length: 1.0, twoHands: true, pellets: 8, flip: true },
  { id: 'pump', name: 'Fusil à pompe lourd', model: 'models/weapons/pump.glb', damage: 18, fireRate: 0.9, auto: false, mag: 6, reserve: 36, range: 40, spread: 0.075, length: 1.0, twoHands: true, pellets: 9, flip: true },
  { id: 'sniper', name: 'Sniper', model: 'models/weapons/sniper.glb', damage: 130, fireRate: 0.7, auto: false, mag: 5, reserve: 30, range: 500, spread: 0, length: 1.25, twoHands: true, zoom: true, flip: true },
  { id: 'sniper2', name: 'Sniper lourd', model: 'models/weapons/sniper2.glb', damage: 200, fireRate: 0.5, auto: false, mag: 4, reserve: 20, range: 600, spread: 0, length: 1.2, twoHands: true, zoom: true, flip: true },
  { id: 'flamethrower', name: 'Lance-flammes', model: 'models/weapons/flamethrower.glb', damage: 7, fireRate: 20, auto: true, mag: 100, reserve: 400, range: 14, spread: 0.09, length: 1.0, twoHands: true, flame: true, flip: true },
  { id: 'bat', name: 'Batte', model: 'models/weapons/bat.glb', damage: 32, fireRate: 0, auto: false, mag: 0, reserve: 0, range: 0, spread: 0, length: 0.85, twoHands: false, melee: true, grip: 0.2 },
  { id: 'knife', name: 'Couteau', model: 'models/weapons/knife.glb', damage: 40, fireRate: 0, auto: false, mag: 0, reserve: 0, range: 0, spread: 0, length: 0.3, twoHands: false, melee: true, flip: true, grip: 0.16 },
  { id: 'katana', name: 'Katana', model: 'models/weapons/katana.glb', damage: 55, fireRate: 0, auto: false, mag: 0, reserve: 0, range: 0, spread: 0, length: 1.0, twoHands: false, melee: true, flip: true, grip: 0.22 },
];
/** What the player owns at the start (the rest is in the gun shop). */
export const STARTING_WEAPONS = ['fists', 'pistol', 'rifle'];

// ---------------------------------------------------------------- NPCs
// role: 'fighter' fights back with fists, 'shooter' shoots back with a pistol,
// 'civilian' runs away. [model, role, x, z]
export const NPCS: [string, 'fighter' | 'shooter' | 'civilian', number, number][] = [
  ['models/characters/james.glb', 'fighter', 4, -32],
  ['models/characters/pnj_agent.glb', 'fighter', 14, -34],
  ['models/characters/pnj_soldat.glb', 'shooter', 22, -30],
  ['models/characters/pnj_femme.glb', 'civilian', 10, -40],
  ['models/characters/pnj_agent.glb', 'civilian', 18, -44],
  ['models/characters/pnj_femme.glb', 'civilian', 21, 12],
];

/** Police: the station (where you end up when arrested), its cars, how long to hide to lose a star. */
export const POLICE = {
  station: { x0: 26, z0: -31, x1: 46, z1: -17, inside: [36, -24] as [number, number],
    cars: [[30, -13, Math.PI / 2], [36, -13, Math.PI / 2], [42, -13, Math.PI / 2]] as [number, number, number][] },
  officers: 8,
  escapeTime: 15, // seconds far from the police for one star less
};

export const NPC = {
  maxHealth: 100,
  walkSpeed: 1.3,
  runSpeed: 4.4,
  wanderRadius: 10,
  punchDamage: 9,
  shotDamage: 12,
  shotHitChance: 0.35,
  alertRadius: 25, // hears gunshots within this distance
  respawnTime: 25,
};

/** Collision group of the characters' capsules (rays and cars ignore it). */
export const CHAR_GROUP = 2;
/** Invisible copy of each car that only blocks characters (the car itself goes through them). */
export const CAR_BLOCKER_GROUP = 4;
/** Mask for rays and car bodies: everything except capsules and car blockers. */
export const NOT_CHARS = 0xffffffff ^ CHAR_GROUP ^ CAR_BLOCKER_GROUP;

/** Fall damage: landing faster than safeSpeed (m/s, about a 4 m fall) hurts. */
export const FALL = { safeSpeed: 9, damagePerMs: 12 };

/** Nitro (Shift in a car or on the bike): more power and a higher top speed while the tank lasts. */
export const NITRO = { force: 1.8, topSpeed: 1.3, burn: 0.25, refill: 0.08 }; // tank 0..1, per second

/** Football stadium (south-west of the spawn): its yellow square opens the Fc27 game. Pitch long axis = X. */
export const FOOTBALL = {
  center: [-160, -165] as [number, number],
  pitch: [105, 68] as [number, number],
  outer: [-292, -260, -24, -70] as [number, number, number, number], // stadium walls: x0, z0, x1, z1
  entry: [-18.5, -165] as [number, number], // yellow square, by the road
  goal: { width: 7.32, height: 2.44, depth: 2 },
  gameUrl: 'fc27/index.html', // Fc27's match only (copy in public/fc27: no menus, straight to kick-off)
};
