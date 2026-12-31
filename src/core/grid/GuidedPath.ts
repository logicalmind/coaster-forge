/**
 * CoasterForge — deterministic access-path route guidance
 * =============================================================================
 * Pure, headless TypeScript: no `three`, DOM, `Math.random` or wall-clock time.
 *
 * Shared by one-square stalls and two-square flat rides. Given the currently
 * connected path network, the required access square(s), the ride/stall
 * footprint and the target deck elevation, suggests the next path tile to
 * build along a shortest route.
 *
 * Rules:
 *  - already-connected access squares need no work;
 *  - any missing access square that cannot itself become a path at the target
 *    elevation (out of bounds, in the footprint, occupied, wet ground at that
 *    deck height, ...) rejects the whole request, so the guide never offers a
 *    partial route toward another access square while the placement remains
 *    impossible;
 *  - footprint tiles are never suggested or traversed;
 *  - new tiles are planned at `elevation`; both existing and planned edges must
 *    stay within `PATH_RAMP_STEP` of the previous node (flat deck or ramp);
 *  - neighbour expansion order is fixed (south, east, west, north) and the
 *    queue starts from `connected` in iteration order, so the same inputs
 *    always produce the same tile.
 */
import { PATH_RAMP_STEP, type GridPos } from '../types.ts';

/** Minimal read-only map surface needed for access-path route guidance. */
export interface PathGuideMap {
  readonly width: number;
  readonly height: number;
  getPathElevation(x: number, z: number): number | null;
  canPlacePathAt(x: number, z: number, elevation: number): boolean;
}

const STEPS = [[0, 1], [1, 0], [-1, 0], [0, -1]] as const;

/** Find the first buildable tile on a shortest route from the connected path
 * network to the missing access squares. Leave the ride footprint clear. */
export function nextAccessPathTile(
  map: PathGuideMap,
  connected: ReadonlySet<number>,
  access: readonly GridPos[],
  footprint: readonly GridPos[],
  elevation: number,
): GridPos | null {
  const index = (pos: GridPos): number => pos.z * map.width + pos.x;
  const excluded = new Set(footprint.map(index));
  const targets = new Set<number>();
  for (const pos of access) {
    if (
      !Number.isInteger(pos.x) ||
      !Number.isInteger(pos.z) ||
      pos.x < 0 ||
      pos.z < 0 ||
      pos.x >= map.width ||
      pos.z >= map.height
    ) {
      return null;
    }
    const key = index(pos);
    if (excluded.has(key)) return null;
    if (connected.has(key)) continue;
    const existingElevation = map.getPathElevation(pos.x, pos.z);
    if (existingElevation === null && !map.canPlacePathAt(pos.x, pos.z, elevation)) {
      return null;
    }
    targets.add(key);
  }
  if (targets.size === 0) return null;

  const totalTiles = map.width * map.height;
  const queue = [...connected].filter(
    (key) => Number.isInteger(key) && key >= 0 && key < totalTiles,
  );
  const visited = new Set(queue);
  const firstNewTile = new Map<number, GridPos>();
  for (let i = 0; i < queue.length; i++) {
    const key = queue[i];
    const x = key % map.width;
    const z = Math.floor(key / map.width);
    const fromElevation = map.getPathElevation(x, z) ?? elevation;
    for (const [dx, dz] of STEPS) {
      const next = { x: x + dx, z: z + dz };
      if (next.x < 0 || next.z < 0 || next.x >= map.width || next.z >= map.height) continue;
      const nextKey = index(next);
      if (visited.has(nextKey) || excluded.has(nextKey)) continue;
      const existingElevation = map.getPathElevation(next.x, next.z);
      if (existingElevation === null && !map.canPlacePathAt(next.x, next.z, elevation)) continue;
      if (Math.abs((existingElevation ?? elevation) - fromElevation) > PATH_RAMP_STEP) continue;
      const first = firstNewTile.get(key) ?? next;
      if (targets.has(nextKey)) return first;
      visited.add(nextKey);
      firstNewTile.set(nextKey, first);
      queue.push(nextKey);
    }
  }
  return null;
}
