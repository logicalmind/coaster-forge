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
import {
  PATH_RAMP_STEP,
  type ElevatedPathMap,
  type GridPos,
  type ParkMap,
  type PathNode,
  type PathNodeKey,
} from '../types.ts';

type ElevationAt = (x: number, z: number) => number | null;

/**
 * Minimal read-only grid surface needed for reachability queries. Structurally
 * satisfied by `ParkMap`, `WorldMap` and smaller core views (e.g. placement
 * diagnostics) so connectivity can be shared without importing the map class.
 * `getPathElevation` is optional; when present, ramp-aware connectivity is
 * applied (matching `WorldMap.isConnectedToEntrance`).
 */
export interface WalkableMapView {
  readonly width: number;
  readonly height: number;
  isWalkable(x: number, z: number): boolean;
  getPathElevation?(x: number, z: number): number | null;
}

/** Structural elevation accessor; null when the map is a plain M2 ParkMap. */
function elevationAccessor(map: WalkableMapView): ElevationAt | null {
  const candidate = map as Partial<ElevatedPathMap>;
  if (typeof candidate.getPathElevation === 'function') {
    return (x, z) => candidate.getPathElevation!(x, z);
  }
  return null;
}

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
  const elevationAt = elevationAccessor(map);
  if (elevationAt !== null) {
    if (elevationAt(start.x, start.z) === null || elevationAt(goal.x, goal.z) === null) return null;
  }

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
    const currentElevation = elevationAt === null ? 0 : (elevationAt(cx, cz) ?? 0);
    const nextG = gScore[currentIndex] + 1;

    for (let d = 0; d < PATH_DIRECTIONS.length; d++) {
      const dir = PATH_DIRECTIONS[d];
      const nx = cx + dir.x;
      const nz = cz + dir.z;
      if (nx < 0 || nx >= width || nz < 0 || nz >= height) continue;
      const neighborIndex = nz * width + nx;
      if (closed[neighborIndex] === 1) continue;
      if (!map.isWalkable(nx, nz)) continue;
      if (elevationAt !== null) {
        const nextElevation = elevationAt(nx, nz);
        if (nextElevation === null) continue;
        if (Math.abs(nextElevation - currentElevation) > PATH_RAMP_STEP) continue;
      }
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
export function computeReachable(map: WalkableMapView, origin: GridPos): Set<number> {
  const reached = new Set<number>();
  if (!map.isWalkable(origin.x, origin.z)) return reached;
  const elevationAt = elevationAccessor(map);
  if (elevationAt !== null && elevationAt(origin.x, origin.z) === null) return reached;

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
    const currentElevation = elevationAt === null ? 0 : (elevationAt(x, z) ?? 0);
    for (let d = 0; d < PATH_DIRECTIONS.length; d++) {
      const dir = PATH_DIRECTIONS[d];
      const nx = x + dir.x;
      const nz = z + dir.z;
      if (nx < 0 || nx >= width || nz < 0 || nz >= height) continue;
      const neighborIndex = nz * width + nx;
      if (visited[neighborIndex] === 1) continue;
      if (!map.isWalkable(nx, nz)) continue;
      if (elevationAt !== null) {
        const nextElevation = elevationAt(nx, nz);
        if (nextElevation === null) continue;
        if (Math.abs(nextElevation - currentElevation) > PATH_RAMP_STEP) continue;
      }
      visited[neighborIndex] = 1;
      reached.add(neighborIndex);
      queue[tail++] = neighborIndex;
    }
  }
  return reached;
}

/**
 * Ramp-aware node-level route. Returns the exact `PathNode` (elevation + key)
 * of every step, or null when either endpoint is not walkable/unreachable.
 */
export function findNodePath(
  map: ElevatedPathMap,
  start: GridPos,
  goal: GridPos,
): PathNode[] | null {
  const tiles = findPath(map, start, goal);
  if (tiles === null) return null;
  const nodes: PathNode[] = [];
  for (const pos of tiles) {
    const elevation = map.getPathElevation(pos.x, pos.z);
    if (elevation === null) return null;
    const node = map.getPathNodeAt(pos.x, pos.z, elevation);
    if (node === null) return null;
    nodes.push(node);
  }
  return nodes;
}

/** Node-level route resolved from two canonical `PathNodeKey`s. */
export function findNodePathByKey(
  map: ElevatedPathMap,
  startKey: PathNodeKey,
  goalKey: PathNodeKey,
): PathNode[] | null {
  const startNode = map.getPathNodeByKey(startKey);
  const goalNode = map.getPathNodeByKey(goalKey);
  if (startNode === null || goalNode === null) return null;
  return findNodePath(map, { x: startNode.x, z: startNode.z }, { x: goalNode.x, z: goalNode.z });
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

  /** Node-level A* route (elevation + canonical key per step), or null. */
  findNodePath(start: GridPos, goal: GridPos): PathNode[] | null {
    const elevated = this.map as Partial<ElevatedPathMap>;
    if (
      typeof elevated.getPathElevation !== 'function' ||
      typeof elevated.getPathNodeAt !== 'function'
    ) {
      return null;
    }
    return findNodePath(this.map as ElevatedPathMap, start, goal);
  }

  /** Node-level route between two canonical `PathNodeKey`s, or null. */
  findNodePathByKey(startKey: PathNodeKey, goalKey: PathNodeKey): PathNode[] | null {
    const elevated = this.map as Partial<ElevatedPathMap>;
    if (typeof elevated.getPathNodeByKey !== 'function') return null;
    return findNodePathByKey(this.map as ElevatedPathMap, startKey, goalKey);
  }

  /** Reachable walkable tile indices from `origin` via ramp-aware BFS. */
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
