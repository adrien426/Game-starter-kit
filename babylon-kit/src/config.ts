// Every tuning value of the kit lives here.

export const QUALITY = (new URLSearchParams(location.search).get('quality') ?? 'high') as 'low' | 'high';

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
  jumpHeight: 1.1,
  turnSpeed: 12, // how fast the body turns toward the movement direction
  maxStepHeight: 0.38, // stairs and curbs up to this height are climbed
  enterCarDistance: 3.5,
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
  mass: number;
  engineForce: number; // N at the wheels
  topSpeedKmh: number;
  grip: number; // tyre friction coefficient
  police?: boolean;
}

// Wheel positions come from the GTA5 project's .json files. Model forward = +Z.
export const CARS: Record<string, CarType> = {
  kia: {
    name: 'Citadine', model: 'models/vehicles/kia.glb',
    size: [1.7, 1.3, 3.6], wheelRadius: 0.297, wheelX: 0.69, wheelZ: 1.19, wheelY: 0.297,
    seat: [0.33, 0.12, -0.05], mass: 1000, engineForce: 5200, topSpeedKmh: 130, grip: 1.25,
  },
  nsx: {
    name: 'Sportive', model: 'models/vehicles/nsx.glb',
    size: [1.95, 1.07, 4.45], wheelRadius: 0.329, wheelX: 0.8, wheelZ: 1.32, wheelY: 0.329,
    seat: [-0.38, 0.0, -0.25], mass: 1400, engineForce: 11000, topSpeedKmh: 220, grip: 1.5,
  },
  volvo: {
    name: 'Police', model: 'models/vehicles/volvo.glb', police: true,
    size: [1.8, 1.45, 4.5], wheelRadius: 0.353, wheelX: 0.85, wheelZ: 1.46, wheelY: 0.36,
    seat: [0.42, 0.18, -0.1], mass: 1500, engineForce: 8000, topSpeedKmh: 170, grip: 1.35,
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
];

export const PLAYER_SPAWN: [number, number, number] = [11, 0.2, -23];
