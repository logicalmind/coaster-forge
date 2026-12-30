/**
 * CoasterForge — deterministic A* pathfinding over park footpaths (T2.1)
 * =============================================================================
 * Pure, headless TypeScript: no `three`, DOM, `Math.random` or wall-clock time.
 *
 * Walkable graph (docs/SPEC.md §4, `src/core/types.ts` ParkMap):
 *  - vertices are in-bounds tiles whose occupancy is `'path'` or `'entrance'`;
 *  - edges connect 4-neighbour (orthogonal) walkable tiles;
 *  - movement cost is 1 per tile (uniform) and the A* heuristic is Manhattan
 *    distance, which is admissible and consistent on this grid.
 *
 * Determinism: neighbour expansion order is fixed N, E, S, W (matching the
 * clockwise `BuildRotation` order) and the open-set priority queue breaks ties
 * by lower f, then lower h, then lower tile index (row-major). The same map and
 * query therefore always produce the same route.
 */
import type { GridPos, ParkMap } from '../types.ts';

/** Cardinal directions in N, E, S, W order (BuildRotation 0, 90, 180, 270). */
export const PATH_DIRECTIONS: readonly GridPos[] = Object.freeze([
  Object.freeze({ x: 0, z: -1 }), // north
  Object.freeze({ x: 1, z: 0 }), // east
  Object.freeze({ x: 0, z: 1 }), // south
  Object.freeze({ x: -1, z: 0 }), // west
]);

/** Row-major tile index for (x, z) on a map of the given width. */
export function tileIndexOf(x: number, z: number, width: number): number {
  return z * width + x;
}

/** Fresh tile-coordinate copy for a row-major tile index. */
export function tileFromIndex(index: number, width: number): GridPos {
  const x = index % width;
  return { x, z: (index - x) / width };
}

interface OpenNode {
  readonly index: number;
  readonly f: number;
  readonly h: number;
}

/** Small deterministic binary min-heap for A* open-set entries. */
class OpenHeap {
  private readonly items: OpenNode[] = [];

  get size(): number {
    return this.items.length;
  }

  push(node: OpenNode): void {
    const items = this.items;
    items.push(node);
    let child = items.length - 1;
    while (child > 0) {
      const parent = (child - 1) >> 1;
      if (compareNodes(items[child], items[parent]) >= 0) break;
      const tmp = items[parent];
      items[parent] = items[child];
      items[child] = tmp;
      child = parent;
    }
  }

  pop(): OpenNode | undefined {
    const items = this.items;
    if (items.length === 0) return undefined;
    const top = items[0];
    const last = items.pop()!;
    if (items.length > 0) {
      items[0] = last;
      let parent = 0;
      const length = items.length;
      for (;;) {
        const left = parent * 2 + 1;
        const right = left + 1;
        let smallest = parent;
        if (left < length && compareNodes(items[left], items[smallest]) < 0) smallest = left;
        if (right < length && compareNodes(items[right], items[smallest]) < 0) smallest = right;
        if (smallest === parent) break;
        const tmp = items[parent];
        items[parent] = items[smallest];
        items[smallest] = tmp;
        parent = smallest;
      }
    }
    return top;
  }
}

/** Total order: f, then h (prefer closer to goal), then row-major index. */
function compareNodes(a: OpenNode, b: OpenNode): number {
  if (a.f !== b.f) return a.f - b.f;
  if (a.h !== b.h) return a.h - b.h;
  return a.index - b.index;
}

/**
 * Deterministic A* route from `start` to `goal` over connected walkable tiles.
 * Returns an array of grid positions INCLUDING both endpoints (start first),
 * or `null` when either endpoint is not walkable or no route exists.
 */
export function findPath(map: ParkMap, start: GridPos, goal: GridPos): GridPos[] | null {
  if (!map.isWalkable(start.x, start.z)) return null;
  if (!map.isWalkable(goal.x, goal.z)) return null;

  const width = map.width;
  const height = map.height;
  const total = width * height;
  const startIndex = tileIndexOf(start.x, start.z, width);
  const goalIndex = tileIndexOf(goal.x, goal.z, width);
  if (startIndex === goalIndex) return [{ x: start.x, z: start.z }];

  const gScore = new Float64Array(total);
  gScore.fill(Number.POSITIVE_INFINITY);
  const cameFrom = new Int32Array(total);
  cameFrom.fill(-1);
  const closed = new Uint8Array(total);
  const open = new OpenHeap();

  const goalX = goal.x;
  const goalZ = goal.z;
  gScore[startIndex] = 0;
  const startH = Math.abs(start.x - goalX) + Math.abs(start.z - goalZ);
  open.push({ index: startIndex, f: startH, h: startH });

  while (open.size > 0) {
    const current = open.pop()!;
    const currentIndex = current.index;
    if (closed[currentIndex] === 1) continue;
    closed[currentIndex] = 1;

    if (currentIndex === goalIndex) {
      return reconstructPath(cameFrom, goalIndex, width);
    }

    const cx = currentIndex % width;
    const cz = (currentIndex - cx) / width;
    const nextG = gScore[currentIndex] + 1;

    for (let d = 0; d < PATH_DIRECTIONS.length; d++) {
      const dir = PATH_DIRECTIONS[d];
      const nx = cx + dir.x;
      const nz = cz + dir.z;
      if (nx < 0 || nx >= width || nz < 0 || nz >= height) continue;
      const neighborIndex = nz * width + nx;
      if (closed[neighborIndex] === 1) continue;
      if (!map.isWalkable(nx, nz)) continue;
      if (nextG >= gScore[neighborIndex]) continue;

      gScore[neighborIndex] = nextG;
      cameFrom[neighborIndex] = currentIndex;
      const h = Math.abs(nx - goalX) + Math.abs(nz - goalZ);
      open.push({ index: neighborIndex, f: nextG + h, h });
    }
  }

  return null;
}

function reconstructPath(cameFrom: Int32Array, goalIndex: number, width: number): GridPos[] {
  const reversed: number[] = [];
  let cursor = goalIndex;
  while (cursor !== -1) {
    reversed.push(cursor);
    cursor = cameFrom[cursor];
  }
  reversed.reverse();
  const path: GridPos[] = [];
  for (const index of reversed) path.push(tileFromIndex(index, width));
  return path;
}

/**
 * Shortest route from `start` to the closest of `goals` (ties broken by the
 * order of `goals`). Returns `null` when no goal is reachable.
 */
export function findPathToAny(
  map: ParkMap,
  start: GridPos,
  goals: readonly GridPos[],
): GridPos[] | null {
  let best: GridPos[] | null = null;
  for (const goal of goals) {
    const candidate = findPath(map, start, goal);
    if (candidate === null) continue;
    if (best === null || candidate.length < best.length) best = candidate;
  }
  return best;
}

/**
 * Row-major indices of every walkable tile reachable from `origin` via
 * 4-neighbour `'path'`/`'entrance'` tiles (includes `origin` when walkable).
 */
export function computeReachable(map: ParkMap, origin: GridPos): Set<number> {
  const reached = new Set<number>();
  if (!map.isWalkable(origin.x, origin.z)) return reached;

  const width = map.width;
  const height = map.height;
  const total = width * height;
  const startIndex = tileIndexOf(origin.x, origin.z, width);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  visited[startIndex] = 1;
  queue[tail++] = startIndex;
  reached.add(startIndex);

  while (head < tail) {
    const index = queue[head++];
    const x = index % width;
    const z = (index - x) / width;
    for (let d = 0; d < PATH_DIRECTIONS.length; d++) {
      const dir = PATH_DIRECTIONS[d];
      const nx = x + dir.x;
      const nz = z + dir.z;
      if (nx < 0 || nx >= width || nz < 0 || nz >= height) continue;
      const neighborIndex = nz * width + nx;
      if (visited[neighborIndex] === 1) continue;
      if (!map.isWalkable(nx, nz)) continue;
      visited[neighborIndex] = 1;
      reached.add(neighborIndex);
      queue[tail++] = neighborIndex;
    }
  }
  return reached;
}

/**
 * Convenience facade over the park map's walkable graph. All methods are
 * deterministic and read-only with respect to the map.
 */
export class Pathfinder {
  constructor(private readonly map: ParkMap) {}

  /** Deterministic A* route including both endpoints, or `null`. */
  findPath(start: GridPos, goal: GridPos): GridPos[] | null {
    return findPath(this.map, start, goal);
  }

  /** Shortest route to any of `goals`, or `null`. */
  findPathToAny(start: GridPos, goals: readonly GridPos[]): GridPos[] | null {
    return findPathToAny(this.map, start, goals);
  }

  /** Reachable walkable tile indices from `origin` via 4-neighbour BFS. */
  reachableFrom(origin: GridPos): Set<number> {
    return computeReachable(this.map, origin);
  }

  /** True when `goal` is walkable and connected to walkable `start`. */
  isConnected(start: GridPos, goal: GridPos): boolean {
    if (!this.map.isWalkable(start.x, start.z)) return false;
    if (!this.map.isWalkable(goal.x, goal.z)) return false;
    const width = this.map.width;
    return this.reachableFrom(start).has(tileIndexOf(goal.x, goal.z, width));
  }
}
