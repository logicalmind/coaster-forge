/**
 * CoasterForge — Placement diagnostics (UX-1)
 * =============================================================================
 * Pure, headless TypeScript shared by previews and commit validation:
 *  - precedent/amenity stall placement checks (`checkStallPlacement`);
 *  - flat-ride placement geometry / reliability checks (`checkFlatRidePlacement`);
 *  - coaster entrance/exit booth checks for a staged first booth and the final
 *    atomic pair (`checkBoothPlacement`).
 *
 * The functions are read-only: they never mutate the map, economy or manager
 * state. `FlatRideManager` uses `checkFlatRidePlacement` for both previews and
 * commits (so preview/commit always agree), `WorldMap.canPlaceStall` uses
 * `checkStallPlacement` so the diagnostics and the commit rules cannot drift
 * apart, and `WorldMap` uses `checkBoothPlacement` for its atomic booth
 * validation.
 *
 * Determinism: no randomness, wall-clock time, DOM or Three.js. Every call
 * recomputes connectivity from the park entrance so edits (including path
 * disconnects) are reflected immediately.
 */
import {
  FLAT_RIDE_LAYOUTS,
  FLAT_RIDE_TYPES,
  STALL_TYPES,
  type BuildRotation,
  type FlatRideType,
  type GridPos,
  type StallType,
  type Tile,
} from '../types.ts';
import { computeReachable } from '../guests/Pathfinder.ts';

/** Why a candidate placement is blocked (or `null` when it is ready). */
export type PlacementBlock =
  | 'outside-park'
  | 'water'
  | 'occupied'
  | 'missing-path'
  | 'disconnected-path'
  | 'same-booth-tile'
  | 'unavailable';

/** Read-only result of a placement check, suitable for rendering a preview. */
export interface PlacementCheck {
  readonly reason: PlacementBlock | null;
  readonly footprint: readonly GridPos[];
  readonly entranceAccess: GridPos | null;
  readonly exitAccess: GridPos | null;
  readonly blockedTile: GridPos | null;
}

/**
 * Minimal read-only map surface required by placement diagnostics. Both the
 * concrete `WorldMap` and `ParkExpansionMap` (flat-ride manager view) satisfy
 * it structurally. `getPathElevation` is optional so plain M2-era views work
 * while elevated WorldMap paths keep their ramp-aware connectivity semantics.
 */
export interface PlacementMapView {
  readonly width: number;
  readonly height: number;
  isInBounds(x: number, z: number): boolean;
  getTile(x: number, z: number): Tile | null;
  isWalkable(x: number, z: number): boolean;
  getEntrance(): GridPos;
  getPathElevation?(x: number, z: number): number | null;
}

interface PlacementIssue {
  readonly reason: PlacementBlock;
  readonly blockedTile: GridPos;
}

const EMPTY_FOOTPRINT: readonly GridPos[] = Object.freeze([]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function isGridPos(value: unknown): value is GridPos {
  if (!isRecord(value)) return false;
  const x = value.x;
  const z = value.z;
  return (
    typeof x === 'number' && typeof z === 'number' && Number.isInteger(x) && Number.isInteger(z)
  );
}

function isBuildRotation(value: unknown): value is BuildRotation {
  return value === 0 || value === 90 || value === 180 || value === 270;
}

function isFlatRideType(value: unknown): value is FlatRideType {
  return typeof value === 'string' && (FLAT_RIDE_TYPES as readonly string[]).includes(value);
}

function isStallType(value: unknown): value is StallType {
  return typeof value === 'string' && (STALL_TYPES as readonly string[]).includes(value);
}

function freezePos(pos: GridPos): GridPos {
  return Object.freeze({ x: pos.x, z: pos.z });
}

function makeCheck(
  reason: PlacementBlock | null,
  footprint: readonly GridPos[],
  entranceAccess: GridPos | null,
  exitAccess: GridPos | null,
  blockedTile: GridPos | null,
): PlacementCheck {
  return Object.freeze({
    reason,
    footprint: Object.freeze(footprint.map((pos) => freezePos(pos))),
    entranceAccess: entranceAccess === null ? null : freezePos(entranceAccess),
    exitAccess: exitAccess === null ? null : freezePos(exitAccess),
    blockedTile: blockedTile === null ? null : freezePos(blockedTile),
  });
}

/**
 * Orthogonal neighbour in front of a booth (or stall) at `pos` facing
 * `rotation`. Shared with `WorldMap` so compass geometry cannot drift.
 */
export function boothAccessTile(pos: GridPos, rotation: BuildRotation): GridPos {
  switch (rotation) {
    case 0:
      return freezePos({ x: pos.x, z: pos.z - 1 });
    case 90:
      return freezePos({ x: pos.x + 1, z: pos.z });
    case 180:
      return freezePos({ x: pos.x, z: pos.z + 1 });
    case 270:
      return freezePos({ x: pos.x - 1, z: pos.z });
    default:
      return freezePos({ x: pos.x, z: pos.z });
  }
}

/**
 * Checks a tile that must be an in-bounds, empty, dry tile (flat-ride
 * footprint or booth tile). Returns the first blocking issue or null.
 */
function checkBuildableTile(map: PlacementMapView, pos: GridPos): PlacementIssue | null {
  if (!map.isInBounds(pos.x, pos.z)) {
    return { reason: 'outside-park', blockedTile: pos };
  }
  const tile = map.getTile(pos.x, pos.z);
  if (tile === null) {
    return { reason: 'outside-park', blockedTile: pos };
  }
  if (tile.surface === 'water') {
    return { reason: 'water', blockedTile: pos };
  }
  if (tile.occupancy !== 'empty') {
    return { reason: 'occupied', blockedTile: pos };
  }
  return null;
}

/**
 * Checks that a required access/service tile exists and is walkable
 * (`'path'`/`'entrance'`). Connectivity is checked separately so all
 * walkability issues are resolved before the reachability pass.
 */
function checkAccessTile(map: PlacementMapView, access: GridPos): PlacementIssue | null {
  if (!map.isInBounds(access.x, access.z)) {
    return { reason: 'outside-park', blockedTile: access };
  }
  const tile = map.getTile(access.x, access.z);
  if (tile === null) {
    return { reason: 'outside-park', blockedTile: access };
  }
  if (map.isWalkable(access.x, access.z)) return null;
  if (tile.surface === 'water') {
    return { reason: 'water', blockedTile: access };
  }
  if (tile.occupancy === 'empty') {
    return { reason: 'missing-path', blockedTile: access };
  }
  return { reason: 'occupied', blockedTile: access };
}

function isReachable(
  map: PlacementMapView,
  reachable: Set<number>,
  access: GridPos,
): boolean {
  return reachable.has(access.z * map.width + access.x);
}

/**
 * Validates a stall placement on tile `(x, z)` for the given stall kind and
 * facing. Mirrors `WorldMap.canPlaceStall` exactly:
 *  - the 1×1 footprint tile must be in bounds, dry and empty;
 *  - the orthogonal front/service tile (see `boothAccessTile`) must be in
 *    bounds, walkable (`'path'`/`'entrance'`) and connected to the park
 *    entrance.
 *
 * Pure/read-only; returns the full geometry even when blocked so previews can
 * show the stall tile (`footprint`), its facing access tile
 * (`entranceAccess`), `exitAccess: null` and the offending tile
 * (`blockedTile`). Invalid coordinates, rotations or stall kinds report
 * `'unavailable'`.
 */
export function checkStallPlacement(
  map: PlacementMapView,
  x: number,
  z: number,
  type: StallType,
  rotation: BuildRotation,
): PlacementCheck {
  const coordsOk =
    typeof x === 'number' &&
    typeof z === 'number' &&
    Number.isInteger(x) &&
    Number.isInteger(z);
  if (!coordsOk || !isBuildRotation(rotation)) {
    return makeCheck('unavailable', EMPTY_FOOTPRINT, null, null, null);
  }

  const pos = freezePos({ x, z });
  const footprint: readonly GridPos[] = [pos];
  const entranceAccess = boothAccessTile(pos, rotation);

  if (!isStallType(type)) {
    return makeCheck('unavailable', footprint, entranceAccess, null, null);
  }

  // 1. Footprint tile: in bounds, dry and empty (same rule as WorldMap).
  const tileIssue = checkBuildableTile(map, pos);
  if (tileIssue !== null) {
    return makeCheck(
      tileIssue.reason,
      footprint,
      entranceAccess,
      null,
      tileIssue.blockedTile,
    );
  }

  // 2. Front/service tile: in bounds and walkable.
  const accessIssue = checkAccessTile(map, entranceAccess);
  if (accessIssue !== null) {
    return makeCheck(
      accessIssue.reason,
      footprint,
      entranceAccess,
      null,
      accessIssue.blockedTile,
    );
  }

  // 3. Service tile must be connected to the park entrance (recomputed fresh
  // so path edits/disconnects are reflected immediately).
  const reachable = computeReachable(map, map.getEntrance());
  if (!isReachable(map, reachable, entranceAccess)) {
    return makeCheck(
      'disconnected-path',
      footprint,
      entranceAccess,
      null,
      entranceAccess,
    );
  }

  return makeCheck(null, footprint, entranceAccess, null, null);
}

/**
 * Validates a flat-ride placement at anchor `(x, z)` (2×2 NW tile) for the
 * given ride kind and facing. Pure/read-only; returns the full geometry even
 * when blocked so the UI/renderer can show the footprint and next action.
 */
export function checkFlatRidePlacement(
  map: PlacementMapView,
  x: number,
  z: number,
  type: FlatRideType,
  rotation: BuildRotation,
): PlacementCheck {
  const coordsOk =
    typeof x === 'number' &&
    typeof z === 'number' &&
    Number.isInteger(x) &&
    Number.isInteger(z);
  if (!coordsOk || !isBuildRotation(rotation)) {
    return makeCheck('unavailable', EMPTY_FOOTPRINT, null, null, null);
  }

  const layout = FLAT_RIDE_LAYOUTS[rotation];
  const footprint = layout.footprint.map((offset) =>
    freezePos({ x: x + offset.x, z: z + offset.z }),
  );
  const entranceAccess = freezePos({
    x: x + layout.entranceAccess.x,
    z: z + layout.entranceAccess.z,
  });
  const exitAccess = freezePos({ x: x + layout.exitAccess.x, z: z + layout.exitAccess.z });

  if (!isFlatRideType(type)) {
    return makeCheck('unavailable', footprint, entranceAccess, exitAccess, null);
  }

  // 1. Footprint tiles: in bounds, dry and empty (row-major offset order).
  for (const tile of footprint) {
    const issue = checkBuildableTile(map, tile);
    if (issue !== null) {
      return makeCheck(issue.reason, footprint, entranceAccess, exitAccess, issue.blockedTile);
    }
  }

  // 2. Access tiles: in bounds, walkable and connected (entrance then exit).
  // Connectivity is recomputed on every call so edits/disconnects are fresh.
  let reachable: Set<number> | null = null;
  for (const access of [entranceAccess, exitAccess]) {
    const issue = checkAccessTile(map, access);
    if (issue !== null) {
      return makeCheck(issue.reason, footprint, entranceAccess, exitAccess, issue.blockedTile);
    }
    reachable ??= computeReachable(map, map.getEntrance());
    if (!isReachable(map, reachable, access)) {
      return makeCheck('disconnected-path', footprint, entranceAccess, exitAccess, access);
    }
  }

  return makeCheck(null, footprint, entranceAccess, exitAccess, null);
}

/**
 * Validates a coaster booth placement, optionally together with a staged
 * entrance booth (`stagedEntrance`). Mirrors the `WorldMap` booth rules:
 * booth tiles are in-bounds, empty and dry; each booth's facing access tile is
 * in bounds, walkable and connected to the park entrance; entrance and exit
 * booths cannot share a tile.
 *
 * Without `stagedEntrance` the candidate is treated as the entrance booth
 * (first workflow step): `entranceAccess` holds its access tile and
 * `exitAccess` is null. With `stagedEntrance`, BOTH the staged entrance and
 * the candidate exit are checked (stage first), `footprint` lists
 * `[stagedEntrance.pos, pos]`, and `entranceAccess`/`exitAccess` are the two
 * booths' access tiles.
 *
 * App still guards coaster existence/phase, breakdown and an already placed
 * pair via `CoasterOperations`.
 */
export function checkBoothPlacement(
  map: PlacementMapView,
  pos: GridPos,
  rotation: BuildRotation,
  stagedEntrance?: { readonly pos: GridPos; readonly rotation: BuildRotation },
): PlacementCheck {
  const candidatePos = isGridPos(pos) ? freezePos(pos) : null;
  const candidateRotationOk = isBuildRotation(rotation);

  const hasStaged = stagedEntrance !== undefined;
  let stagedPos: GridPos | null = null;
  let stagedRotation: BuildRotation | null = null;
  let stagedShapeOk = true;
  if (hasStaged) {
    if (isRecord(stagedEntrance)) {
      if (isGridPos(stagedEntrance.pos)) stagedPos = freezePos(stagedEntrance.pos);
      else stagedShapeOk = false;
      if (isBuildRotation(stagedEntrance.rotation)) stagedRotation = stagedEntrance.rotation;
      else stagedShapeOk = false;
    } else {
      stagedShapeOk = false;
    }
  }

  const footprint: GridPos[] = [];
  if (stagedPos !== null) footprint.push(stagedPos);
  if (candidatePos !== null) footprint.push(candidatePos);

  if (
    candidatePos === null ||
    !candidateRotationOk ||
    (hasStaged && (!stagedShapeOk || stagedPos === null || stagedRotation === null))
  ) {
    return makeCheck('unavailable', footprint, null, null, null);
  }

  const candidateAccess = boothAccessTile(candidatePos, rotation);
  const booths: Array<{ readonly pos: GridPos; readonly access: GridPos }> = [];
  if (stagedPos !== null && stagedRotation !== null) {
    booths.push({ pos: stagedPos, access: boothAccessTile(stagedPos, stagedRotation) });
  }
  booths.push({ pos: candidatePos, access: candidateAccess });
  const hasStagedBooth = booths.length === 2;
  const entranceAccess = hasStagedBooth ? booths[0].access : candidateAccess;
  const exitAccess = hasStagedBooth ? candidateAccess : null;

  // Distinct booth tiles (same rule/order as WorldMap.canPlaceRideEntranceExit).
  if (
    stagedPos !== null &&
    stagedPos.x === candidatePos.x &&
    stagedPos.z === candidatePos.z
  ) {
    return makeCheck('same-booth-tile', footprint, entranceAccess, exitAccess, candidatePos);
  }

  let reachable: Set<number> | null = null;

  // Validate each booth fully in workflow order: staged entrance first, then
  // the candidate exit. Each booth's tile, access tile and connectivity are
  // checked so an invalid staged entrance is reported before the exit.
  for (const booth of booths) {
    const issue = checkBuildableTile(map, booth.pos);
    if (issue !== null) {
      return makeCheck(issue.reason, footprint, entranceAccess, exitAccess, issue.blockedTile);
    }
    const accessIssue = checkAccessTile(map, booth.access);
    if (accessIssue !== null) {
      return makeCheck(
        accessIssue.reason,
        footprint,
        entranceAccess,
        exitAccess,
        accessIssue.blockedTile,
      );
    }
    reachable ??= computeReachable(map, map.getEntrance());
    if (!isReachable(map, reachable, booth.access)) {
      return makeCheck('disconnected-path', footprint, entranceAccess, exitAccess, booth.access);
    }
  }

  return makeCheck(null, footprint, entranceAccess, exitAccess, null);
}
