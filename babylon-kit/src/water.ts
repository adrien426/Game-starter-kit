// Where there is water to swim in: the sea (east of the coast) and the pools.
import { WATER } from './config';

/** Swimming pools: the water surface height inside the rectangle (x0, z0, x1, z1). */
export const POOLS: { x0: number; z0: number; x1: number; z1: number; level: number; deck: number }[] = [];

/** Height of the water surface at (x, z), or -Infinity where there is none. */
export function waterLevelAt(x: number, z: number): number {
  for (const p of POOLS) if (x > p.x0 && x < p.x1 && z > p.z0 && z < p.z1) return p.level;
  return x > WATER.coastX - 2 ? WATER.level : -Infinity;
}
