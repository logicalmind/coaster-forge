/**
 * CoasterForge — M7 snapshot & save-game validation helpers (T7.1)
 * =============================================================================
 * Pure, headless validation shared by the M7 snapshot/hydration methods on the
 * existing managers and by `SaveLoadManager`. Imports only the locked contract
 * types/constants: no `three`, DOM, wall-clock time or randomness.
 *
 * Validation is split strictly into two phases matching the locked M7 save
 * contract:
 *   1. `schema` — exact object keys, scalar types, finite numbers, valid
 *      enum/rotation/type members and bounded array lengths (`schema_invalid`);
 *   2. `semantic` — ranges, uniqueness/ordering, cross-field equations, terrain
 *      invariants, occupancy/connectivity and chain/state consistency
 *      (`invalid_state`).
 * All functions are non-throwing on every malformed/hostile value (a top-level
 * try/catch in `validateSerializedSave` guarantees this for save payloads).
 */
import {
  CORNER_LATTICE_SIZE,
  ELEVATION_UNIT,
  FINANCE_MONTH_SECONDS,
  FINANCIAL_HISTORY_MONTHS,
  FLAT_RIDE_LAYOUTS,
  FLAT_RIDE_TICKET_PRICE_MAX,
  FLAT_RIDE_TICKET_PRICE_MIN,
  FLAT_RIDE_TYPES,
  GRID_SIZE,
  LOAN_MAX,
  LOAN_STEP,
  MARKETING_CAMPAIGN_DURATIONS,
  MARKETING_CAMPAIGN_TYPES,
  PARK_ENTRY_FEE_MAX,
  PARK_ENTRY_FEE_MIN,
  MAX_ELEVATION,
  MAX_PATH_ELEVATION,
  MIN_ELEVATION,
  PARK_ENTRANCE,
  PATH_RAMP_STEP,
  PATH_TERRAIN_CLEARANCE_LEVELS,
  PATH_WATER_CLEARANCE_LEVELS,
  RESEARCH_CATEGORIES,
  RESEARCH_FUNDING_LEVELS,
  RESEARCH_ITEMS,
  RESEARCH_MONTH_SECONDS,
  SAVE_GAME_FORMAT,
  SAVE_GAME_MAX_BOOTHS,
  SAVE_GAME_MAX_ELAPSED_SECONDS,
  SAVE_GAME_MAX_FLAT_RIDES,
  SAVE_GAME_MAX_MONEY,
  SAVE_GAME_MAX_PATHS,
  SAVE_GAME_MAX_RESEARCH_POINTS,
  SAVE_GAME_MAX_SCENERY,
  SAVE_GAME_MAX_STAFF,
  SAVE_GAME_MAX_STALLS,
  SAVE_GAME_MAX_TRACK_NODES,
  SAVE_GAME_MAX_TRANSACTIONS,
  SAVE_GAME_VERSION,
  SCENERY_TYPES,
  SCENARIO_IDS,
  SCENARIO_STATUSES,
  STAFF_TYPES,
  STALL_TYPES,
  TRACK_CLEARANCE_Y,
  TRACK_EXIT_HEADING_DELTA,
  TRACK_HEIGHT_DELTA,
  TRACK_PIECE_KINDS,
  TRACK_SPECIAL_TYPES,
  WATER_LEVEL,
  type BuildRotation,
  type CoasterBuilderSnapshot,
  type CoasterFleetSnapshot,
  type CoasterOperationsSnapshot,
  type EconomySnapshot,
  type ElevatedPathMap,
  type FinanceSnapshot,
  type FlatRideManagerSnapshot,
  type FlatRideType,
  type MarketingCampaignType,
  type MarketingSnapshot,
  type MonthlyFinancialReport,
  type ParkMap,
  type ResearchCategory,
  type ResearchState,
  type SaveLoadErrorCode,
  type ScenarioSnapshot,
  type SerializedSaveGame,
  type StaffManagerSnapshot,
  type StaffType,
  type StallType,
  type TrackNode,
  type WorldMapSnapshot,
} from '../types.ts';

// -----------------------------------------------------------------------------
// Result shape & primitive guards
// -----------------------------------------------------------------------------

export interface SaveIssue {
  readonly error: SaveLoadErrorCode;
  readonly message: string;
}

function issue(error: SaveLoadErrorCode, message: string): SaveIssue {
  return { error, message };
}

function schema(message: string): SaveIssue {
  return { error: 'schema_invalid', message };
}

function state(message: string): SaveIssue {
  return { error: 'invalid_state', message };
}

const TRANSACTION_KINDS = [
  'terrain-edit',
  'build',
  'ride-ticket',
  'stall-sale',
  'refund',
  'grant',
  'admission',
  'loan-draw',
  'loan-repayment',
  'loan-interest',
  'marketing',
] as const;

const LOSE_REASONS = ['deadline', 'park_rating'] as const;

const hasOwn = Object.prototype.hasOwnProperty;

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function hasExactKeys(obj: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(obj);
  if (own.length !== keys.length) return false;
  const expected = new Set(keys);
  for (const key of own) {
    if (!expected.has(key)) return false;
  }
  for (const key of keys) {
    if (!hasOwn.call(obj, key)) return false;
  }
  return true;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function isNullableFiniteNumber(value: unknown): boolean {
  return value === null || isFiniteNumber(value);
}

function isNullableInteger(value: unknown): boolean {
  return value === null || isInteger(value);
}

function isBuildRotation(value: unknown): value is BuildRotation {
  return value === 0 || value === 90 || value === 180 || value === 270;
}

function isStallType(value: unknown): value is StallType {
  return typeof value === 'string' && (STALL_TYPES as readonly string[]).includes(value);
}

function isFlatRideType(value: unknown): value is FlatRideType {
  return typeof value === 'string' && (FLAT_RIDE_TYPES as readonly string[]).includes(value);
}

function isSceneryType(value: unknown): value is string {
  return typeof value === 'string' && (SCENERY_TYPES as readonly string[]).includes(value);
}

function isStaffType(value: unknown): value is StaffType {
  return typeof value === 'string' && (STAFF_TYPES as readonly string[]).includes(value);
}

function isTrackPieceKind(value: unknown): value is string {
  return typeof value === 'string' && (TRACK_PIECE_KINDS as readonly string[]).includes(value);
}

function isTrackSpecialType(value: unknown): boolean {
  return typeof value === 'string' && (TRACK_SPECIAL_TYPES as readonly string[]).includes(value);
}

function isResearchCategory(value: unknown): value is ResearchCategory {
  return typeof value === 'string' && (RESEARCH_CATEGORIES as readonly string[]).includes(value);
}

function isFundingLevel(value: unknown): boolean {
  return typeof value === 'string' && (RESEARCH_FUNDING_LEVELS as readonly string[]).includes(value);
}

function isScenarioId(value: unknown): boolean {
  return typeof value === 'string' && (SCENARIO_IDS as readonly string[]).includes(value);
}

function isScenarioStatus(value: unknown): boolean {
  return typeof value === 'string' && (SCENARIO_STATUSES as readonly string[]).includes(value);
}

function isLoseReason(value: unknown): boolean {
  return typeof value === 'string' && (LOSE_REASONS as readonly string[]).includes(value);
}

function isTransactionKind(value: unknown): boolean {
  return typeof value === 'string' && (TRANSACTION_KINDS as readonly string[]).includes(value);
}

function isUint32Number(value: unknown): value is number {
  return isInteger(value) && value >= 0 && value <= 0xffffffff;
}

function isTileInBounds(x: number, z: number): boolean {
  return (
    Number.isInteger(x) &&
    Number.isInteger(z) &&
    x >= 0 &&
    x < GRID_SIZE &&
    z >= 0 &&
    z < GRID_SIZE
  );
}

function headingVector(heading: BuildRotation): { readonly dx: number; readonly dz: number } {
  switch (heading) {
    case 0:
      return { dx: 0, dz: -1 };
    case 90:
      return { dx: 1, dz: 0 };
    case 180:
      return { dx: 0, dz: 1 };
    case 270:
      return { dx: -1, dz: 0 };
    default:
      return { dx: 0, dz: 0 };
  }
}

/** Orthogonal neighbour tile in front of a booth/stall/bench facing `rotation`. */
export function serviceTileFor(
  x: number,
  z: number,
  rotation: BuildRotation,
): { readonly x: number; readonly z: number } {
  switch (rotation) {
    case 0:
      return { x, z: z - 1 };
    case 90:
      return { x: x + 1, z };
    case 180:
      return { x, z: z + 1 };
    case 270:
      return { x: x - 1, z };
  }
}

// -----------------------------------------------------------------------------
// Terrain lattice helpers
// -----------------------------------------------------------------------------

const LATTICE = CORNER_LATTICE_SIZE;
const LATTICE_POINTS = LATTICE * LATTICE;
const TILE_COUNT = GRID_SIZE * GRID_SIZE;

/** Maximum coaster fleet units accepted in a save (bounded work/memory). */
export const SAVE_GAME_MAX_FLEET_UNITS = 64;

function tileIndex(x: number, z: number): number {
  return z * GRID_SIZE + x;
}

/** True iff every corner of tile (x, z) is at or above WATER_LEVEL. */
function latticeTileDry(heights: readonly number[], x: number, z: number): boolean {
  const nw = heights[z * LATTICE + x];
  const ne = heights[z * LATTICE + x + 1];
  const se = heights[(z + 1) * LATTICE + x + 1];
  const sw = heights[(z + 1) * LATTICE + x];
  return Math.min(nw, ne, se, sw) >= WATER_LEVEL;
}

function latticeTileMaxWorldY(heights: readonly number[], x: number, z: number): number {
  const nw = heights[z * LATTICE + x];
  const ne = heights[z * LATTICE + x + 1];
  const se = heights[(z + 1) * LATTICE + x + 1];
  const sw = heights[(z + 1) * LATTICE + x];
  return Math.max(nw, ne, se, sw) * ELEVATION_UNIT;
}

function latticeTileMaxCorner(heights: readonly number[], x: number, z: number): number {
  const nw = heights[z * LATTICE + x];
  const ne = heights[z * LATTICE + x + 1];
  const se = heights[(z + 1) * LATTICE + x + 1];
  const sw = heights[(z + 1) * LATTICE + x];
  return Math.max(nw, ne, se, sw);
}

function clampPathElevation(value: number): number {
  if (value < 0) return 0;
  if (value > MAX_PATH_ELEVATION) return MAX_PATH_ELEVATION;
  return value;
}

/** M10 ground path elevation derived from the corner lattice. */
function latticeGroundPathElevation(heights: readonly number[], x: number, z: number): number {
  const nw = heights[z * LATTICE + x];
  const ne = heights[z * LATTICE + x + 1];
  const se = heights[(z + 1) * LATTICE + x + 1];
  const sw = heights[(z + 1) * LATTICE + x];
  return clampPathElevation(Math.floor((nw + ne + se + sw + 2) / 4));
}

function checkLatticeSchema(value: unknown): SaveIssue | null {
  if (!Array.isArray(value)) return schema('cornerHeights must be an array');
  for (const level of value) {
    if (!isFiniteNumber(level)) return schema('cornerHeights must contain finite numbers');
  }
  return null;
}

function checkLatticeSemantic(heights: readonly number[]): SaveIssue | null {
  if (heights.length !== LATTICE_POINTS) {
    return state('cornerHeights must contain 1089 heights');
  }
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i];
    if (!Number.isInteger(h) || h < MIN_ELEVATION || h > MAX_ELEVATION) {
      return state('cornerHeights contains an invalid elevation');
    }
  }
  for (let cz = 0; cz < LATTICE; cz++) {
    for (let cx = 0; cx < LATTICE; cx++) {
      const h = heights[cz * LATTICE + cx];
      if (cx + 1 < LATTICE && Math.abs(h - heights[cz * LATTICE + cx + 1]) > 1) {
        return state('cornerHeights violates the slope limit');
      }
      if (cz + 1 < LATTICE && Math.abs(h - heights[(cz + 1) * LATTICE + cx]) > 1) {
        return state('cornerHeights violates the slope limit');
      }
    }
  }
  return null;
}

/** Full strict lattice validation (shape + ranges + slope) for public helpers. */
export function validateCornerLattice(value: unknown): number[] | null {
  if (checkLatticeSchema(value) !== null) return null;
  const heights = value as number[];
  if (checkLatticeSemantic(heights) !== null) return null;
  return heights.slice();
}

// -----------------------------------------------------------------------------
// Validation contexts (live map vs. snapshot map)
// -----------------------------------------------------------------------------

export interface MapValidationContext {
  isInBounds(x: number, z: number): boolean;
  isDry(x: number, z: number): boolean;
  maxCornerWorldY(x: number, z: number): number;
  isWalkable(x: number, z: number): boolean;
  isConnectedToEntrance(x: number, z: number): boolean;
  isTrackTileFree(x: number, z: number): boolean;
  isFlatFootprintFree(x: number, z: number): boolean;
}

function computeReachableTiles(
  width: number,
  height: number,
  originX: number,
  originZ: number,
  isWalkable: (x: number, z: number) => boolean,
  elevationAt?: (x: number, z: number) => number | null,
): Set<number> {
  const reached = new Set<number>();
  if (!isWalkable(originX, originZ)) return reached;
  if (elevationAt !== undefined && elevationAt(originX, originZ) === null) return reached;
  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  const originIndex = originZ * width + originX;
  visited[originIndex] = 1;
  queue[tail++] = originIndex;
  reached.add(originIndex);
  while (head < tail) {
    const index = queue[head++];
    const x = index % width;
    const z = (index - x) / width;
    const currentElevation = elevationAt === undefined ? 0 : (elevationAt(x, z) ?? 0);
    const neighbors: ReadonlyArray<readonly [number, number]> = [
      [x, z - 1],
      [x + 1, z],
      [x, z + 1],
      [x - 1, z],
    ];
    for (const [nx, nz] of neighbors) {
      if (nx < 0 || nx >= width || nz < 0 || nz >= height) continue;
      const next = nz * width + nx;
      if (visited[next] === 1) continue;
      if (!isWalkable(nx, nz)) continue;
      if (elevationAt !== undefined) {
        const nextElevation = elevationAt(nx, nz);
        if (nextElevation === null) continue;
        if (Math.abs(nextElevation - currentElevation) > PATH_RAMP_STEP) continue;
      }
      visited[next] = 1;
      reached.add(next);
      queue[tail++] = next;
    }
  }
  return reached;
}

/** Builds a validation context over a live `ParkMap` (used by manager import). */
export function makeLiveMapContext(map: ParkMap): MapValidationContext {
  const width = map.width;
  const height = map.height;
  const entrance = map.getEntrance();
  const candidate = map as Partial<ElevatedPathMap>;
  const elevationAt =
    typeof candidate.getPathElevation === 'function'
      ? (x: number, z: number): number | null => candidate.getPathElevation!(x, z)
      : undefined;
  const reachable = computeReachableTiles(
    width,
    height,
    entrance.x,
    entrance.z,
    (x, z) => map.isWalkable(x, z),
    elevationAt,
  );
  const tileMinLevel = (x: number, z: number): number => {
    const tile = map.getTile(x, z);
    if (tile === null) return Number.NEGATIVE_INFINITY;
    const c = tile.corners;
    return Math.min(c[0], c[1], c[2], c[3]);
  };
  const tileMaxWorldY = (x: number, z: number): number => {
    const tile = map.getTile(x, z);
    if (tile === null) return 0;
    const c = tile.corners;
    return Math.max(c[0], c[1], c[2], c[3]) * ELEVATION_UNIT;
  };
  return {
    isInBounds(x, z) {
      return map.isInBounds(x, z);
    },
    isDry(x, z) {
      return map.isInBounds(x, z) && tileMinLevel(x, z) >= WATER_LEVEL;
    },
    maxCornerWorldY(x, z) {
      return tileMaxWorldY(x, z);
    },
    isWalkable(x, z) {
      return map.isWalkable(x, z);
    },
    isConnectedToEntrance(x, z) {
      if (!map.isInBounds(x, z)) return false;
      return reachable.has(tileIndex(x, z));
    },
    isTrackTileFree(x, z) {
      const tile = map.getTile(x, z);
      if (tile === null) return false;
      return tile.occupancy === 'empty' || tile.occupancy === 'track';
    },
    isFlatFootprintFree(x, z) {
      const tile = map.getTile(x, z);
      if (tile === null) return false;
      return tile.occupancy === 'empty' || tile.occupancy === 'flat-ride';
    },
  };
}

// -----------------------------------------------------------------------------
// Schema validators — WorldMapSnapshot
// -----------------------------------------------------------------------------

const WORLD_KEYS = [
  'cornerHeights',
  'paths',
  'stalls',
  'rideBooths',
  'scenery',
  'nextStallId',
  'nextRideEntranceExitId',
  'nextSceneryId',
] as const;

const WORLD_ELEVATED_KEYS = [...WORLD_KEYS, 'elevatedPaths'] as const;

function checkSerializedPathNodeSchema(value: unknown, label: string): SaveIssue | null {
  if (!isPlainRecord(value) || !hasExactKeys(value, ['x', 'z', 'elevation'])) {
    return schema(`${label} must be an {x,z,elevation} object`);
  }
  if (!isInteger(value.x) || !isInteger(value.z) || !isInteger(value.elevation)) {
    return schema(`${label} fields must be integers`);
  }
  return null;
}

function checkGridPosSchema(value: unknown, label: string): SaveIssue | null {
  if (!isPlainRecord(value) || !hasExactKeys(value, ['x', 'z'])) {
    return schema(`${label} must be an {x,z} object`);
  }
  if (!isInteger(value.x) || !isInteger(value.z)) {
    return schema(`${label} coordinates must be integers`);
  }
  return null;
}

function checkStallSchema(value: unknown, label: string): SaveIssue | null {
  if (
    !isPlainRecord(value) ||
    !hasExactKeys(value, ['id', 'type', 'x', 'z', 'rotation'])
  ) {
    return schema(`${label} has invalid keys`);
  }
  if (!isInteger(value.id)) return schema(`${label} id must be an integer`);
  if (!isStallType(value.type)) return schema(`${label} has an invalid stall type`);
  if (!isInteger(value.x) || !isInteger(value.z)) {
    return schema(`${label} coordinates must be integers`);
  }
  if (!isBuildRotation(value.rotation)) return schema(`${label} has an invalid rotation`);
  return null;
}

function checkBoothPairSchema(value: unknown, label: string): SaveIssue | null {
  if (
    !isPlainRecord(value) ||
    !hasExactKeys(value, [
      'id',
      'rideId',
      'entranceX',
      'entranceZ',
      'entranceRotation',
      'exitX',
      'exitZ',
      'exitRotation',
    ])
  ) {
    return schema(`${label} has invalid keys`);
  }
  if (!isInteger(value.id) || !isInteger(value.rideId)) {
    return schema(`${label} ids must be integers`);
  }
  if (
    !isInteger(value.entranceX) ||
    !isInteger(value.entranceZ) ||
    !isInteger(value.exitX) ||
    !isInteger(value.exitZ)
  ) {
    return schema(`${label} coordinates must be integers`);
  }
  if (
    !isBuildRotation(value.entranceRotation) ||
    !isBuildRotation(value.exitRotation)
  ) {
    return schema(`${label} has an invalid rotation`);
  }
  return null;
}

function checkScenerySchema(value: unknown, label: string): SaveIssue | null {
  if (
    !isPlainRecord(value) ||
    !hasExactKeys(value, ['id', 'type', 'x', 'z', 'rotation'])
  ) {
    return schema(`${label} has invalid keys`);
  }
  if (!isInteger(value.id)) return schema(`${label} id must be an integer`);
  if (!isSceneryType(value.type)) return schema(`${label} has an invalid scenery type`);
  if (!isInteger(value.x) || !isInteger(value.z)) {
    return schema(`${label} coordinates must be integers`);
  }
  if (!isBuildRotation(value.rotation)) return schema(`${label} has an invalid rotation`);
  return null;
}

export function checkWorldSnapshotSchema(raw: unknown): SaveIssue | null {
  if (!isPlainRecord(raw)) return schema('world snapshot must be an object');
  if (hasOwn.call(raw, 'elevatedPaths')) {
    if (!hasExactKeys(raw, WORLD_ELEVATED_KEYS)) {
      return schema('world snapshot has invalid keys');
    }
  } else if (!hasExactKeys(raw, WORLD_KEYS)) {
    return schema('world snapshot has invalid keys');
  }

  const heightsSchema = checkLatticeSchema(raw.cornerHeights);
  if (heightsSchema !== null) return heightsSchema;

  if (!Array.isArray(raw.paths) || raw.paths.length > SAVE_GAME_MAX_PATHS) {
    return schema('world.paths must be a bounded array');
  }
  for (let i = 0; i < raw.paths.length; i++) {
    const itemIssue = checkGridPosSchema(raw.paths[i], 'world path');
    if (itemIssue !== null) return itemIssue;
  }

  if (!Array.isArray(raw.stalls) || raw.stalls.length > SAVE_GAME_MAX_STALLS) {
    return schema('world.stalls must be a bounded array');
  }
  for (let i = 0; i < raw.stalls.length; i++) {
    const itemIssue = checkStallSchema(raw.stalls[i], 'world stall');
    if (itemIssue !== null) return itemIssue;
  }

  if (!Array.isArray(raw.rideBooths) || raw.rideBooths.length > SAVE_GAME_MAX_BOOTHS) {
    return schema('world.rideBooths must be a bounded array');
  }
  for (let i = 0; i < raw.rideBooths.length; i++) {
    const itemIssue = checkBoothPairSchema(raw.rideBooths[i], 'world ride booth pair');
    if (itemIssue !== null) return itemIssue;
  }

  if (!Array.isArray(raw.scenery) || raw.scenery.length > SAVE_GAME_MAX_SCENERY) {
    return schema('world.scenery must be a bounded array');
  }
  for (let i = 0; i < raw.scenery.length; i++) {
    const itemIssue = checkScenerySchema(raw.scenery[i], 'world scenery');
    if (itemIssue !== null) return itemIssue;
  }

  if (hasOwn.call(raw, 'elevatedPaths')) {
    const elevated = raw.elevatedPaths;
    if (!Array.isArray(elevated) || elevated.length > SAVE_GAME_MAX_PATHS) {
      return schema('world.elevatedPaths must be a bounded array');
    }
    for (let i = 0; i < elevated.length; i++) {
      const itemIssue = checkSerializedPathNodeSchema(elevated[i], 'world elevated path');
      if (itemIssue !== null) return itemIssue;
    }
  }

  if (!isInteger(raw.nextStallId) || !isInteger(raw.nextRideEntranceExitId) || !isInteger(raw.nextSceneryId)) {
    return schema('world next ids must be integers');
  }
  return null;
}

// -----------------------------------------------------------------------------
// Semantic validator — WorldMapSnapshot
// -----------------------------------------------------------------------------

export function checkWorldSnapshotSemantic(raw: WorldMapSnapshot): SaveIssue | null {
  const heights = raw.cornerHeights;
  const latticeIssue = checkLatticeSemantic(heights);
  if (latticeIssue !== null) return latticeIssue;

  // Entrance tile (16, 0) corners must all be dry.
  if (!latticeTileDry(heights, PARK_ENTRANCE.x, PARK_ENTRANCE.z)) {
    return state('entrance tile must be dry');
  }

  // Paths + optional elevated elevations: unique in-bounds non-entrance tiles.
  const entranceIndex = tileIndex(PARK_ENTRANCE.x, PARK_ENTRANCE.z);
  const pathIndices = new Set<number>();
  for (const p of raw.paths) {
    if (!isTileInBounds(p.x, p.z)) return state('path tile is out of bounds');
    const index = tileIndex(p.x, p.z);
    if (index === entranceIndex) {
      return state('path cannot occupy the park entrance');
    }
    if (pathIndices.has(index)) return state('duplicate path tile');
    pathIndices.add(index);
  }

  const elevatedByIndex = new Map<number, number>();
  if (raw.elevatedPaths !== undefined) {
    for (const elevated of raw.elevatedPaths) {
      if (!isTileInBounds(elevated.x, elevated.z)) {
        return state('elevated path tile is out of bounds');
      }
      const index = tileIndex(elevated.x, elevated.z);
      if (index === entranceIndex) {
        return state('elevated path cannot occupy the park entrance');
      }
      if (!pathIndices.has(index)) {
        return state('elevated path tile must also be a path');
      }
      if (elevatedByIndex.has(index)) return state('duplicate elevated path tile');
      if (
        !isInteger(elevated.elevation) ||
        elevated.elevation < 0 ||
        elevated.elevation > MAX_PATH_ELEVATION
      ) {
        return state('elevated path elevation is out of range');
      }
      const ground = latticeGroundPathElevation(heights, elevated.x, elevated.z);
      if (elevated.elevation <= ground) {
        return state('elevated path must be above the ground elevation');
      }
      const maxCorner = latticeTileMaxCorner(heights, elevated.x, elevated.z);
      if (elevated.elevation < maxCorner + PATH_TERRAIN_CLEARANCE_LEVELS) {
        return state('elevated path does not clear terrain');
      }
      if (!latticeTileDry(heights, elevated.x, elevated.z)) {
        if (elevated.elevation < WATER_LEVEL + PATH_WATER_CLEARANCE_LEVELS) {
          return state('elevated path does not clear water');
        }
      }
      elevatedByIndex.set(index, elevated.elevation);
    }
  }

  // Every path tile must be dry ground OR an elevated node clearing the tile.
  for (const p of raw.paths) {
    const index = tileIndex(p.x, p.z);
    if (!latticeTileDry(heights, p.x, p.z) && !elevatedByIndex.has(index)) {
      return state('path tile must be dry');
    }
  }

  const elevationByIndex = new Map<number, number>();
  for (const p of raw.paths) {
    const index = tileIndex(p.x, p.z);
    const elevated = elevatedByIndex.get(index);
    elevationByIndex.set(
      index,
      elevated !== undefined ? elevated : latticeGroundPathElevation(heights, p.x, p.z),
    );
  }
  elevationByIndex.set(
    entranceIndex,
    latticeGroundPathElevation(heights, PARK_ENTRANCE.x, PARK_ENTRANCE.z),
  );

  const walkable = new Set<number>(pathIndices);
  walkable.add(entranceIndex);
  const reachable = computeReachableTiles(
    GRID_SIZE,
    GRID_SIZE,
    PARK_ENTRANCE.x,
    PARK_ENTRANCE.z,
    (x, z) => walkable.has(tileIndex(x, z)),
    (x, z) => {
      if (!isTileInBounds(x, z)) return null;
      return elevationByIndex.get(tileIndex(x, z)) ?? null;
    },
  );
  const isAccessOk = (x: number, z: number): boolean =>
    isTileInBounds(x, z) && walkable.has(tileIndex(x, z)) && reachable.has(tileIndex(x, z));

  const occupied = new Set<number>();
  occupied.add(entranceIndex);
  for (const index of pathIndices) occupied.add(index);

  // Stalls: ids positive unique ascending; next id > max; dry exclusive tiles;
  // service tile in bounds walkable and connected.
  let maxId = 0;
  const stallIds = new Set<number>();
  for (const stall of raw.stalls) {
    if (!isInteger(stall.id) || stall.id <= 0 || stallIds.has(stall.id)) {
      return state('stall ids must be positive unique');
    }
    stallIds.add(stall.id);
    if (stall.id > maxId) maxId = stall.id;
    if (!isTileInBounds(stall.x, stall.z)) return state('stall tile is out of bounds');
    if (!latticeTileDry(heights, stall.x, stall.z)) return state('stall tile must be dry');
    const index = tileIndex(stall.x, stall.z);
    if (occupied.has(index)) return state('stall tile overlaps another object');
    occupied.add(index);
    const service = serviceTileFor(stall.x, stall.z, stall.rotation);
    if (!isAccessOk(service.x, service.z)) {
      return state('stall service tile must be walkable and connected');
    }
  }
  if (!isInteger(raw.nextStallId) || raw.nextStallId < 1 || raw.nextStallId <= maxId) {
    return state('nextStallId must exceed every stall id');
  }

  // Ride booth pairs: ids/rideIds positive unique ascending; tiles dry,
  // distinct, exclusive; both access tiles walkable and connected.
  maxId = 0;
  const boothIds = new Set<number>();
  const rideIds = new Set<number>();
  for (const pair of raw.rideBooths) {
    if (!isInteger(pair.id) || pair.id <= 0 || boothIds.has(pair.id)) {
      return state('booth pair ids must be positive unique');
    }
    boothIds.add(pair.id);
    if (pair.id > maxId) maxId = pair.id;
    if (!isInteger(pair.rideId) || pair.rideId <= 0 || rideIds.has(pair.rideId)) {
      return state('booth rideIds must be positive unique');
    }
    rideIds.add(pair.rideId);

    if (
      !isTileInBounds(pair.entranceX, pair.entranceZ) ||
      !isTileInBounds(pair.exitX, pair.exitZ)
    ) {
      return state('booth tile is out of bounds');
    }
    if (pair.entranceX === pair.exitX && pair.entranceZ === pair.exitZ) {
      return state('booth entrance and exit tiles must be distinct');
    }
    if (
      !latticeTileDry(heights, pair.entranceX, pair.entranceZ) ||
      !latticeTileDry(heights, pair.exitX, pair.exitZ)
    ) {
      return state('booth tile must be dry');
    }
    const entranceIndex = tileIndex(pair.entranceX, pair.entranceZ);
    const exitIndex = tileIndex(pair.exitX, pair.exitZ);
    if (occupied.has(entranceIndex) || occupied.has(exitIndex)) {
      return state('booth tile overlaps another object');
    }
    occupied.add(entranceIndex);
    occupied.add(exitIndex);

    const entranceAccess = serviceTileFor(
      pair.entranceX,
      pair.entranceZ,
      pair.entranceRotation,
    );
    const exitAccess = serviceTileFor(pair.exitX, pair.exitZ, pair.exitRotation);
    if (
      !isAccessOk(entranceAccess.x, entranceAccess.z) ||
      !isAccessOk(exitAccess.x, exitAccess.z)
    ) {
      return state('booth access tiles must be walkable and connected');
    }
  }
  if (
    !isInteger(raw.nextRideEntranceExitId) ||
    raw.nextRideEntranceExitId < 1 ||
    raw.nextRideEntranceExitId <= maxId
  ) {
    return state('nextRideEntranceExitId must exceed every booth pair id');
  }

  // Scenery: ids positive unique ascending; dry exclusive tiles; benches need
  // a walkable connected front tile.
  maxId = 0;
  const sceneryIds = new Set<number>();
  for (const item of raw.scenery) {
    if (!isInteger(item.id) || item.id <= 0 || sceneryIds.has(item.id)) {
      return state('scenery ids must be positive unique');
    }
    sceneryIds.add(item.id);
    if (item.id > maxId) maxId = item.id;
    if (!isTileInBounds(item.x, item.z)) return state('scenery tile is out of bounds');
    if (!latticeTileDry(heights, item.x, item.z)) return state('scenery tile must be dry');
    const index = tileIndex(item.x, item.z);
    if (occupied.has(index)) return state('scenery tile overlaps another object');
    occupied.add(index);
    if (item.type === 'bench') {
      const service = serviceTileFor(item.x, item.z, item.rotation);
      if (!isAccessOk(service.x, service.z)) {
        return state('bench service tile must be walkable and connected');
      }
    }
  }
  if (!isInteger(raw.nextSceneryId) || raw.nextSceneryId < 1 || raw.nextSceneryId <= maxId) {
    return state('nextSceneryId must exceed every scenery id');
  }

  return null;
}

export function validateWorldSnapshot(raw: unknown): SaveIssue | null {
  const schemaIssue = checkWorldSnapshotSchema(raw);
  if (schemaIssue !== null) return schemaIssue;
  return checkWorldSnapshotSemantic(raw as WorldMapSnapshot);
}

// -----------------------------------------------------------------------------
// Snapshot map context (from validated WorldMapSnapshot + builder/flat lists)
// -----------------------------------------------------------------------------

function makeSnapshotMapContext(
  save: SerializedSaveGame,
  additionalTrackNodes: readonly { readonly x: number; readonly z: number }[] = [],
): MapValidationContext {
  const heights = save.world.cornerHeights;
  const worldOccupied = new Set<number>();
  worldOccupied.add(tileIndex(PARK_ENTRANCE.x, PARK_ENTRANCE.z));
  for (const p of save.world.paths) worldOccupied.add(tileIndex(p.x, p.z));
  for (const stall of save.world.stalls) worldOccupied.add(tileIndex(stall.x, stall.z));
  for (const pair of save.world.rideBooths) {
    worldOccupied.add(tileIndex(pair.entranceX, pair.entranceZ));
    worldOccupied.add(tileIndex(pair.exitX, pair.exitZ));
  }
  for (const item of save.world.scenery) worldOccupied.add(tileIndex(item.x, item.z));

  const trackTiles = new Set<number>();
  for (const node of save.builder.nodes) trackTiles.add(tileIndex(node.x, node.z));
  // Coalition track nodes (e.g. all fleet units) only affect flat-footprint
  // occupancy; track-vs-world/terrain checks stay unchanged.
  for (const node of additionalTrackNodes) trackTiles.add(tileIndex(node.x, node.z));

  const flatFootprints = new Set<number>();
  for (const ride of save.flatRides.flatRides) {
    const layout = FLAT_RIDE_LAYOUTS[ride.rotation];
    for (const offset of layout.footprint) {
      flatFootprints.add(tileIndex(ride.x + offset.x, ride.z + offset.z));
    }
  }

  const walkable = new Set<number>(worldOccupied);
  // Only paths + entrance are walkable; recompute explicitly.
  walkable.clear();
  walkable.add(tileIndex(PARK_ENTRANCE.x, PARK_ENTRANCE.z));
  for (const p of save.world.paths) walkable.add(tileIndex(p.x, p.z));

  const elevationByIndex = new Map<number, number>();
  const elevatedByIndex = new Map<number, number>();
  if (save.world.elevatedPaths !== undefined) {
    for (const elevated of save.world.elevatedPaths) {
      elevatedByIndex.set(tileIndex(elevated.x, elevated.z), elevated.elevation);
    }
  }
  for (const p of save.world.paths) {
    const index = tileIndex(p.x, p.z);
    const elevated = elevatedByIndex.get(index);
    elevationByIndex.set(
      index,
      elevated !== undefined ? elevated : latticeGroundPathElevation(heights, p.x, p.z),
    );
  }
  const entranceIndex = tileIndex(PARK_ENTRANCE.x, PARK_ENTRANCE.z);
  elevationByIndex.set(
    entranceIndex,
    latticeGroundPathElevation(heights, PARK_ENTRANCE.x, PARK_ENTRANCE.z),
  );
  const reachable = computeReachableTiles(
    GRID_SIZE,
    GRID_SIZE,
    PARK_ENTRANCE.x,
    PARK_ENTRANCE.z,
    (x, z) => walkable.has(tileIndex(x, z)),
    (x, z) => {
      if (!isTileInBounds(x, z)) return null;
      return elevationByIndex.get(tileIndex(x, z)) ?? null;
    },
  );

  return {
    isInBounds(x, z) {
      return isTileInBounds(x, z);
    },
    isDry(x, z) {
      return isTileInBounds(x, z) && latticeTileDry(heights, x, z);
    },
    maxCornerWorldY(x, z) {
      return latticeTileMaxWorldY(heights, x, z);
    },
    isWalkable(x, z) {
      return isTileInBounds(x, z) && walkable.has(tileIndex(x, z));
    },
    isConnectedToEntrance(x, z) {
      return isTileInBounds(x, z) && reachable.has(tileIndex(x, z));
    },
    isTrackTileFree(x, z) {
      if (!isTileInBounds(x, z)) return false;
      const index = tileIndex(x, z);
      return !worldOccupied.has(index) && !flatFootprints.has(index);
    },
    isFlatFootprintFree(x, z) {
      if (!isTileInBounds(x, z)) return false;
      const index = tileIndex(x, z);
      return !worldOccupied.has(index) && !trackTiles.has(index);
    },
  };
}

// -----------------------------------------------------------------------------
// CoasterBuilderSnapshot schema + semantic
// -----------------------------------------------------------------------------

const BUILDER_KEYS = ['nodes', 'closed', 'coasterId', 'nextCoasterId'] as const;
const NODE_KEYS = ['x', 'z', 'y', 'heading', 'type'] as const;

export function checkBuilderSnapshotSchema(raw: unknown): SaveIssue | null {
  if (!isPlainRecord(raw)) return schema('builder snapshot must be an object');
  if (!hasExactKeys(raw, BUILDER_KEYS)) return schema('builder snapshot has invalid keys');
  if (!Array.isArray(raw.nodes) || raw.nodes.length > SAVE_GAME_MAX_TRACK_NODES) {
    return schema('builder.nodes must be a bounded array');
  }
  for (const node of raw.nodes) {
    if (!isPlainRecord(node) || !hasExactKeys(node, NODE_KEYS)) {
      return schema('builder track node has invalid keys');
    }
    if (!isInteger(node.x) || !isInteger(node.z)) {
      return schema('builder track node coordinates must be integers');
    }
    if (!isFiniteNumber(node.y)) return schema('builder track node y must be finite');
    if (!isBuildRotation(node.heading)) {
      return schema('builder track node has an invalid heading');
    }
    if (!isTrackPieceKind(node.type)) {
      return schema('builder track node has an invalid piece type');
    }
  }
  if (!isBoolean(raw.closed)) return schema('builder.closed must be a boolean');
  if (!isNullableInteger(raw.coasterId)) {
    return schema('builder.coasterId must be null or an integer');
  }
  if (!isInteger(raw.nextCoasterId)) {
    return schema('builder.nextCoasterId must be an integer');
  }
  return null;
}

interface ExitInfo {
  readonly x: number;
  readonly z: number;
  readonly y: number;
  readonly heading: BuildRotation;
}

function normalizeDegrees(value: number): BuildRotation {
  const wrapped = ((value % 360) + 360) % 360;
  return wrapped as BuildRotation;
}

function nodeExit(node: TrackNode): ExitInfo {
  const heading = normalizeDegrees(
    node.heading + (TRACK_EXIT_HEADING_DELTA[node.type] ?? 0),
  );
  const vec = headingVector(heading);
  const dy = TRACK_HEIGHT_DELTA[node.type] ?? 0;
  return { x: node.x + vec.dx, z: node.z + vec.dz, y: node.y + dy, heading };
}

export function checkBuilderSnapshotSemantic(
  raw: CoasterBuilderSnapshot,
  ctx: MapValidationContext,
): SaveIssue | null {
  const nodes = raw.nodes;
  if (!isInteger(raw.nextCoasterId) || raw.nextCoasterId < 1) {
    return state('nextCoasterId must be >= 1');
  }
  if (raw.coasterId !== null && !isInteger(raw.coasterId)) {
    return state('coasterId must be null or an integer');
  }

  if (nodes.length === 0) {
    if (raw.closed !== false) return state('empty chain cannot be closed');
    if (raw.coasterId !== null) return state('open chain requires null coasterId');
    return null;
  }

  if (nodes[0].type !== 'station') return state('coaster chain must start with station');

  let stationPhaseEnded = false;
  const seenTiles = new Set<number>();
  let prevExit: ExitInfo | null = null;

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.type === 'station') {
      if (stationPhaseEnded) return state('station pieces must be contiguous');
    } else {
      stationPhaseEnded = true;
    }
    if (node.y < 0.5 || !Number.isInteger(node.y * 2)) {
      return state('track node y must be a positive multiple of 0.5');
    }
    if (!ctx.isInBounds(node.x, node.z)) return state('track node tile is out of bounds');
    const index = tileIndex(node.x, node.z);
    if (seenTiles.has(index)) return state('duplicate track node tile');
    seenTiles.add(index);
    if (!ctx.isDry(node.x, node.z)) return state('track node tile must be dry');
    if (!ctx.isTrackTileFree(node.x, node.z)) {
      return state('track node tile is occupied by another object');
    }
    const minY = ctx.maxCornerWorldY(node.x, node.z) + TRACK_CLEARANCE_Y;
    if (node.y < minY) return state('track node does not clear terrain');

    if (prevExit !== null) {
      if (
        node.x !== prevExit.x ||
        node.z !== prevExit.z ||
        node.heading !== prevExit.heading ||
        node.y !== prevExit.y
      ) {
        return state('coaster chain is not continuous');
      }
    }
    prevExit = nodeExit(node);
  }

  const first = nodes[0];
  const closes =
    prevExit !== null &&
    prevExit.x === first.x &&
    prevExit.z === first.z &&
    prevExit.heading === first.heading &&
    prevExit.y === first.y;
  if (raw.closed !== closes) {
    return state('coaster closed flag does not match its chain');
  }
  if (closes) {
    if (
      raw.coasterId === null ||
      !isInteger(raw.coasterId) ||
      raw.coasterId <= 0 ||
      raw.coasterId >= raw.nextCoasterId
    ) {
      return state('closed coaster requires a valid coasterId below nextCoasterId');
    }
  } else if (raw.coasterId !== null) {
    return state('open coaster requires null coasterId');
  }
  return null;
}

export function validateBuilderSnapshot(
  raw: unknown,
  ctx: MapValidationContext,
): SaveIssue | null {
  const schemaIssue = checkBuilderSnapshotSchema(raw);
  if (schemaIssue !== null) return schemaIssue;
  return checkBuilderSnapshotSemantic(raw as CoasterBuilderSnapshot, ctx);
}

// -----------------------------------------------------------------------------
// CoasterOperationsSnapshot schema + semantic
// -----------------------------------------------------------------------------

const OPS_KEYS = ['stats'] as const;
const OPS_STATS_KEYS = [
  'boardings',
  'completedRides',
  'ridersCompleted',
  'abortedRiders',
  'revenue',
  'stalledRuns',
  'lastRideRiders',
  'lastRideDurationSeconds',
  'lastRideStats',
] as const;
const TRAIN_STATS_KEYS = [
  'maxSpeed',
  'maxDrop',
  'airtimeSeconds',
  'maxLateralG',
] as const;

export function checkOperationsSnapshotSchema(raw: unknown): SaveIssue | null {
  if (!isPlainRecord(raw)) return schema('operations snapshot must be an object');
  if (!hasExactKeys(raw, OPS_KEYS)) return schema('operations snapshot has invalid keys');
  if (!isPlainRecord(raw.stats) || !hasExactKeys(raw.stats, OPS_STATS_KEYS)) {
    return schema('operations stats has invalid keys');
  }
  const stats = raw.stats;
  for (const key of OPS_STATS_KEYS) {
    if (key === 'lastRideStats') continue;
    if (!isFiniteNumber(stats[key])) {
      return schema('operations stats must contain finite numbers');
    }
  }
  if (stats.lastRideStats !== null) {
    if (
      !isPlainRecord(stats.lastRideStats) ||
      !hasExactKeys(stats.lastRideStats, TRAIN_STATS_KEYS)
    ) {
      return schema('operations lastRideStats has invalid keys');
    }
    for (const key of TRAIN_STATS_KEYS) {
      if (!isFiniteNumber(stats.lastRideStats[key])) {
        return schema('operations lastRideStats must contain finite numbers');
      }
    }
  }
  return null;
}

export function checkOperationsSnapshotSemantic(raw: CoasterOperationsSnapshot): SaveIssue | null {
  const s = raw.stats;
  const integerFields: ReadonlyArray<keyof typeof s> = [
    'boardings',
    'completedRides',
    'ridersCompleted',
    'abortedRiders',
    'revenue',
    'stalledRuns',
    'lastRideRiders',
  ];
  for (const field of integerFields) {
    const value = s[field];
    if (!isInteger(value) || value < 0 || value > SAVE_GAME_MAX_MONEY) {
      return state(`operations stat ${String(field)} is invalid`);
    }
  }
  if (
    !isFiniteNumber(s.lastRideDurationSeconds) ||
    s.lastRideDurationSeconds < 0 ||
    s.lastRideDurationSeconds > SAVE_GAME_MAX_ELAPSED_SECONDS
  ) {
    return state('operations lastRideDurationSeconds is invalid');
  }
  if (s.lastRideStats !== null) {
    for (const key of TRAIN_STATS_KEYS) {
      const value = s.lastRideStats[key];
      if (!isFiniteNumber(value) || value < 0) {
        return state('operations lastRideStats is invalid');
      }
    }
  }
  return null;
}

export function validateOperationsSnapshot(raw: unknown): SaveIssue | null {
  const schemaIssue = checkOperationsSnapshotSchema(raw);
  if (schemaIssue !== null) return schemaIssue;
  return checkOperationsSnapshotSemantic(raw as CoasterOperationsSnapshot);
}

// -----------------------------------------------------------------------------
// CoasterFleetSnapshot schema + semantic (additive multi-coaster section)
// -----------------------------------------------------------------------------

const FLEET_SNAPSHOT_KEYS = ['units', 'activeUnitId', 'nextUnitId'] as const;
const FLEET_UNIT_KEYS = ['unitId', 'builder', 'operations'] as const;

export function checkCoasterFleetSnapshotSchema(raw: unknown): SaveIssue | null {
  if (!isPlainRecord(raw)) return schema('coasters snapshot must be an object');
  if (!hasExactKeys(raw, FLEET_SNAPSHOT_KEYS)) {
    return schema('coasters snapshot has invalid keys');
  }
  if (
    !Array.isArray(raw.units) ||
    raw.units.length === 0 ||
    raw.units.length > SAVE_GAME_MAX_FLEET_UNITS
  ) {
    return schema('coasters.units must be a bounded non-empty array');
  }
  for (const unit of raw.units) {
    if (!isPlainRecord(unit) || !hasExactKeys(unit, FLEET_UNIT_KEYS)) {
      return schema('coaster fleet unit has invalid keys');
    }
    if (!isInteger(unit.unitId)) return schema('coaster fleet unitId must be an integer');
    const builderIssue = checkBuilderSnapshotSchema(unit.builder);
    if (builderIssue !== null) return builderIssue;
    const operationsIssue = checkOperationsSnapshotSchema(unit.operations);
    if (operationsIssue !== null) return operationsIssue;
  }
  if (!isInteger(raw.activeUnitId)) {
    return schema('coasters activeUnitId must be an integer');
  }
  if (!isInteger(raw.nextUnitId)) {
    return schema('coasters nextUnitId must be an integer');
  }
  return null;
}

export function checkCoasterFleetSnapshotSemantic(
  raw: CoasterFleetSnapshot,
  ctx: MapValidationContext,
): SaveIssue | null {
  if (!isPlainRecord(raw)) return state('coasters snapshot is invalid');
  if (!Array.isArray(raw.units) || raw.units.length === 0) {
    return state('coasters.units must contain at least one unit');
  }
  const unitIds = new Set<number>();
  const coasterIds = new Set<number>();
  const trackTiles = new Set<number>();
  let maxUnitId = 0;
  let activeFound = false;

  for (const unit of raw.units) {
    if (!isPlainRecord(unit)) return state('coaster fleet unit is invalid');
    const unitId = unit.unitId;
    if (!isInteger(unitId) || unitId <= 0 || unitIds.has(unitId)) {
      return state('fleet unit ids must be positive unique');
    }
    unitIds.add(unitId);
    if (unitId > maxUnitId) maxUnitId = unitId;
    if (unitId === raw.activeUnitId) activeFound = true;

    const builderIssue = checkBuilderSnapshotSemantic(
      unit.builder as CoasterBuilderSnapshot,
      ctx,
    );
    if (builderIssue !== null) return builderIssue;
    const operationsIssue = checkOperationsSnapshotSemantic(
      unit.operations as CoasterOperationsSnapshot,
    );
    if (operationsIssue !== null) return operationsIssue;

    const builderSnap = unit.builder as CoasterBuilderSnapshot;
    if (builderSnap.closed && builderSnap.coasterId !== null) {
      if (coasterIds.has(builderSnap.coasterId)) {
        return state('fleet coaster ids must be unique');
      }
      coasterIds.add(builderSnap.coasterId);
    }
    for (const node of builderSnap.nodes) {
      const tile = tileIndex(node.x, node.z);
      if (trackTiles.has(tile)) {
        return state('fleet track tiles must not overlap');
      }
      trackTiles.add(tile);
    }
  }

  if (!isInteger(raw.activeUnitId) || raw.activeUnitId <= 0 || !activeFound) {
    return state('coasters activeUnitId must match an existing unit');
  }
  if (
    !isInteger(raw.nextUnitId) ||
    raw.nextUnitId <= 0 ||
    raw.nextUnitId <= maxUnitId
  ) {
    return state('coasters nextUnitId must exceed every unit id');
  }
  return null;
}

export function validateCoasterFleetSnapshot(
  raw: unknown,
  ctx: MapValidationContext,
): SaveIssue | null {
  const schemaIssue = checkCoasterFleetSnapshotSchema(raw);
  if (schemaIssue !== null) return schemaIssue;
  return checkCoasterFleetSnapshotSemantic(raw as CoasterFleetSnapshot, ctx);
}

// -----------------------------------------------------------------------------
// FlatRideManagerSnapshot schema + semantic
// -----------------------------------------------------------------------------

const FLAT_SNAPSHOT_KEYS = ['flatRides', 'nextRideId', 'stats'] as const;
const FLAT_ENTITY_KEYS = ['id', 'type', 'x', 'z', 'rotation', 'ticketPrice'] as const;
const FLAT_STATS_KEYS = [
  'boardings',
  'completedCycles',
  'ridersCompleted',
  'abortedRiders',
  'revenue',
  'lastCycleRiders',
  'lastCycleDurationSeconds',
] as const;

export function checkFlatRideSnapshotSchema(raw: unknown): SaveIssue | null {
  if (!isPlainRecord(raw)) return schema('flat rides snapshot must be an object');
  if (!hasExactKeys(raw, FLAT_SNAPSHOT_KEYS)) {
    return schema('flat rides snapshot has invalid keys');
  }
  if (!Array.isArray(raw.flatRides) || raw.flatRides.length > SAVE_GAME_MAX_FLAT_RIDES) {
    return schema('flatRides must be a bounded array');
  }
  for (const ride of raw.flatRides) {
    if (!isPlainRecord(ride) || !hasExactKeys(ride, FLAT_ENTITY_KEYS)) {
      return schema('flat ride entity has invalid keys');
    }
    if (!isInteger(ride.id)) return schema('flat ride id must be an integer');
    if (!isFlatRideType(ride.type)) return schema('flat ride has an invalid type');
    if (!isInteger(ride.x) || !isInteger(ride.z)) {
      return schema('flat ride coordinates must be integers');
    }
    if (!isBuildRotation(ride.rotation)) return schema('flat ride has an invalid rotation');
    if (!isInteger(ride.ticketPrice)) {
      return schema('flat ride ticketPrice must be an integer');
    }
  }
  if (!isInteger(raw.nextRideId)) return schema('nextRideId must be an integer');
  if (!isPlainRecord(raw.stats) || !hasExactKeys(raw.stats, FLAT_STATS_KEYS)) {
    return schema('flat ride stats has invalid keys');
  }
  for (const key of FLAT_STATS_KEYS) {
    if (!isFiniteNumber(raw.stats[key])) {
      return schema('flat ride stats must contain finite numbers');
    }
  }
  return null;
}

export function checkFlatRideSnapshotSemantic(
  raw: FlatRideManagerSnapshot,
  ctx: MapValidationContext,
): SaveIssue | null {
  if (!isInteger(raw.nextRideId) || raw.nextRideId < 1) {
    return state('nextRideId must be >= 1');
  }
  let maxId = 0;
  const flatIds = new Set<number>();
  const usedFootprints = new Set<number>();

  for (const ride of raw.flatRides) {
    if (!isInteger(ride.id) || ride.id <= 0 || flatIds.has(ride.id)) {
      return state('flat ride ids must be positive unique');
    }
    flatIds.add(ride.id);
    if (ride.id > maxId) maxId = ride.id;
    if (
      !isInteger(ride.ticketPrice) ||
      ride.ticketPrice < FLAT_RIDE_TICKET_PRICE_MIN ||
      ride.ticketPrice > FLAT_RIDE_TICKET_PRICE_MAX
    ) {
      return state('flat ride ticketPrice is out of range');
    }
    const layout = FLAT_RIDE_LAYOUTS[ride.rotation];
    if (!isTileInBounds(ride.x, ride.z)) {
      return state('flat ride anchor is out of bounds');
    }
    for (const offset of layout.footprint) {
      const fx = ride.x + offset.x;
      const fz = ride.z + offset.z;
      if (!isTileInBounds(fx, fz)) return state('flat ride footprint is out of bounds');
      const index = tileIndex(fx, fz);
      if (usedFootprints.has(index)) return state('flat ride footprints overlap');
      usedFootprints.add(index);
      if (!ctx.isDry(fx, fz)) return state('flat ride footprint must be dry');
      if (!ctx.isFlatFootprintFree(fx, fz)) {
        return state('flat ride footprint overlaps another object');
      }
    }
    const entranceAccess = {
      x: ride.x + layout.entranceAccess.x,
      z: ride.z + layout.entranceAccess.z,
    };
    const exitAccess = {
      x: ride.x + layout.exitAccess.x,
      z: ride.z + layout.exitAccess.z,
    };
    for (const access of [entranceAccess, exitAccess]) {
      if (
        !isTileInBounds(access.x, access.z) ||
        !ctx.isWalkable(access.x, access.z) ||
        !ctx.isConnectedToEntrance(access.x, access.z)
      ) {
        return state('flat ride access tiles must be walkable and connected');
      }
    }
  }
  if (raw.nextRideId <= maxId) {
    return state('nextRideId must exceed every flat ride id');
  }

  const s = raw.stats;
  for (const key of FLAT_STATS_KEYS) {
    const value = s[key];
    if (!isFiniteNumber(value) || value < 0) {
      return state(`flat ride stat ${key} is invalid`);
    }
  }
  return null;
}

export function validateFlatRideSnapshot(
  raw: unknown,
  ctx: MapValidationContext,
): SaveIssue | null {
  const schemaIssue = checkFlatRideSnapshotSchema(raw);
  if (schemaIssue !== null) return schemaIssue;
  return checkFlatRideSnapshotSemantic(raw as FlatRideManagerSnapshot, ctx);
}

// -----------------------------------------------------------------------------
// StaffManagerSnapshot schema + semantic
// -----------------------------------------------------------------------------

const STAFF_SNAPSHOT_KEYS = ['staff', 'nextStaffId', 'stats', 'seed'] as const;
const STAFF_MEMBER_KEYS = ['id', 'type', 'x', 'z'] as const;
const STAFF_STATS_KEYS = [
  'hired',
  'fired',
  'wagesPaid',
  'litterCleaned',
  'breakdownsTriggered',
  'breakdownsDispatched',
  'repairsCompleted',
  'autoRecoveries',
] as const;

export function checkStaffSnapshotSchema(raw: unknown): SaveIssue | null {
  if (!isPlainRecord(raw)) return schema('staff snapshot must be an object');
  if (!hasExactKeys(raw, STAFF_SNAPSHOT_KEYS)) {
    return schema('staff snapshot has invalid keys');
  }
  if (!Array.isArray(raw.staff) || raw.staff.length > SAVE_GAME_MAX_STAFF) {
    return schema('staff roster must be a bounded array');
  }
  for (const member of raw.staff) {
    if (!isPlainRecord(member) || !hasExactKeys(member, STAFF_MEMBER_KEYS)) {
      return schema('staff member has invalid keys');
    }
    if (!isInteger(member.id)) return schema('staff id must be an integer');
    if (!isStaffType(member.type)) return schema('staff member has an invalid type');
    if (!isInteger(member.x) || !isInteger(member.z)) {
      return schema('staff coordinates must be integers');
    }
  }
  if (!isInteger(raw.nextStaffId)) return schema('nextStaffId must be an integer');
  if (!isPlainRecord(raw.stats) || !hasExactKeys(raw.stats, STAFF_STATS_KEYS)) {
    return schema('staff stats has invalid keys');
  }
  for (const key of STAFF_STATS_KEYS) {
    if (!isFiniteNumber(raw.stats[key])) {
      return schema('staff stats must contain finite numbers');
    }
  }
  if (!isInteger(raw.seed)) return schema('staff seed must be an integer');
  return null;
}

export function checkStaffSnapshotSemantic(
  raw: StaffManagerSnapshot,
  ctx: MapValidationContext,
): SaveIssue | null {
  if (!isInteger(raw.nextStaffId) || raw.nextStaffId < 1) {
    return state('nextStaffId must be >= 1');
  }
  let prevId = 0;
  let maxId = 0;
  for (const member of raw.staff) {
    if (!isInteger(member.id) || member.id <= 0 || member.id <= prevId) {
      return state('staff ids must be positive ascending unique');
    }
    prevId = member.id;
    maxId = member.id;
    if (
      !isTileInBounds(member.x, member.z) ||
      !ctx.isWalkable(member.x, member.z) ||
      !ctx.isConnectedToEntrance(member.x, member.z)
    ) {
      return state('staff tiles must be walkable and connected');
    }
  }
  if (raw.nextStaffId <= maxId) {
    return state('nextStaffId must exceed every staff id');
  }
  for (const key of STAFF_STATS_KEYS) {
    const value = raw.stats[key];
    if (!isInteger(value) || value < 0 || value > SAVE_GAME_MAX_MONEY) {
      return state(`staff stat ${key} is invalid`);
    }
  }
  if (!isUint32Number(raw.seed)) return state('staff seed must be a uint32');
  return null;
}

export function validateStaffSnapshot(
  raw: unknown,
  ctx: MapValidationContext,
): SaveIssue | null {
  const schemaIssue = checkStaffSnapshotSchema(raw);
  if (schemaIssue !== null) return schemaIssue;
  return checkStaffSnapshotSemantic(raw as StaffManagerSnapshot, ctx);
}

// -----------------------------------------------------------------------------
// EconomySnapshot schema + semantic
// -----------------------------------------------------------------------------

const ECONOMY_KEYS = [
  'cash',
  'startingCash',
  'totalSpent',
  'totalEarned',
  'nextTransactionId',
  'transactions',
] as const;
const TRANSACTION_KEYS = ['id', 'kind', 'amount', 'balanceAfter', 'label'] as const;

export function checkEconomySnapshotSchema(raw: unknown): SaveIssue | null {
  if (!isPlainRecord(raw)) return schema('economy snapshot must be an object');
  if (!hasExactKeys(raw, ECONOMY_KEYS)) return schema('economy snapshot has invalid keys');
  for (const key of ['cash', 'startingCash', 'totalSpent', 'totalEarned'] as const) {
    if (!isFiniteNumber(raw[key])) return schema('economy amounts must be finite numbers');
  }
  if (!isInteger(raw.nextTransactionId)) {
    return schema('nextTransactionId must be an integer');
  }
  if (
    !Array.isArray(raw.transactions) ||
    raw.transactions.length > SAVE_GAME_MAX_TRANSACTIONS
  ) {
    return schema('economy transactions must be a bounded array');
  }
  for (const tx of raw.transactions) {
    if (!isPlainRecord(tx) || !hasExactKeys(tx, TRANSACTION_KEYS)) {
      return schema('economy transaction has invalid keys');
    }
    if (!isInteger(tx.id)) return schema('transaction id must be an integer');
    if (!isTransactionKind(tx.kind)) return schema('transaction kind is invalid');
    if (!isFiniteNumber(tx.amount) || !isFiniteNumber(tx.balanceAfter)) {
      return schema('transaction amounts must be finite numbers');
    }
    if (!isString(tx.label)) return schema('transaction label must be a string');
  }
  return null;
}

export function checkEconomySnapshotSemantic(raw: EconomySnapshot): SaveIssue | null {
  const fields: ReadonlyArray<keyof EconomySnapshot> = [
    'cash',
    'startingCash',
    'totalSpent',
    'totalEarned',
  ];
  for (const field of fields) {
    const value = raw[field] as number;
    if (!isInteger(value) || value < 0 || value > SAVE_GAME_MAX_MONEY) {
      return state(`economy ${String(field)} is invalid`);
    }
  }
  if (!isInteger(raw.nextTransactionId) || raw.nextTransactionId < 1) {
    return state('economy nextTransactionId is invalid');
  }
  if (raw.cash !== raw.startingCash + raw.totalEarned - raw.totalSpent) {
    return state('economy cash does not match totals');
  }
  let prevId = 0;
  let lastBalance: number | null = null;
  for (const tx of raw.transactions) {
    if (
      !isInteger(tx.id) ||
      tx.id <= 0 ||
      tx.id <= prevId ||
      tx.id >= raw.nextTransactionId
    ) {
      return state('transaction ids must be positive ascending below next id');
    }
    prevId = tx.id;
    if (!isInteger(tx.amount) || Math.abs(tx.amount) > SAVE_GAME_MAX_MONEY) {
      return state('transaction amount is invalid');
    }
    if (!isInteger(tx.balanceAfter) || tx.balanceAfter < 0 || tx.balanceAfter > SAVE_GAME_MAX_MONEY) {
      return state('transaction balanceAfter is invalid');
    }
    if (!isString(tx.label) || tx.label.length === 0 || tx.label.length > 200) {
      return state('transaction label is invalid');
    }
    lastBalance = tx.balanceAfter;
  }
  if (lastBalance !== null && lastBalance !== raw.cash) {
    return state('last transaction balance must equal cash');
  }
  return null;
}

export function validateEconomySnapshot(raw: unknown): SaveIssue | null {
  const schemaIssue = checkEconomySnapshotSchema(raw);
  if (schemaIssue !== null) return schemaIssue;
  return checkEconomySnapshotSemantic(raw as EconomySnapshot);
}

// -----------------------------------------------------------------------------
// M9 FinanceSnapshot schema + semantic
// -----------------------------------------------------------------------------

const FINANCE_KEYS = [
  'parkEntryFee',
  'loanPrincipal',
  'monthTimer',
  'monthsElapsed',
  'currentMonth',
  'history',
] as const;
const REPORT_KEYS = [
  'rideIncome',
  'shopIncome',
  'admissionIncome',
  'staffWages',
  'loanInterest',
  'researchCost',
  'marketingCost',
  'netProfit',
] as const;
const REPORT_NON_NEGATIVE_KEYS = [
  'rideIncome',
  'shopIncome',
  'admissionIncome',
  'staffWages',
  'loanInterest',
  'researchCost',
  'marketingCost',
] as const;

function checkMonthlyReportSchema(raw: unknown, label: string): SaveIssue | null {
  if (!isPlainRecord(raw) || !hasExactKeys(raw, REPORT_KEYS)) {
    return schema(`${label} must be a monthly report object`);
  }
  for (const key of REPORT_KEYS) {
    if (!isFiniteNumber(raw[key])) return schema(`${label} amounts must be finite numbers`);
  }
  return null;
}

export function checkFinanceSnapshotSchema(raw: unknown): SaveIssue | null {
  if (!isPlainRecord(raw)) return schema('finance snapshot must be an object');
  if (!hasExactKeys(raw, FINANCE_KEYS)) return schema('finance snapshot has invalid keys');
  if (!isFiniteNumber(raw.parkEntryFee)) return schema('finance parkEntryFee must be finite');
  if (!isFiniteNumber(raw.loanPrincipal)) return schema('finance loanPrincipal must be finite');
  if (!isFiniteNumber(raw.monthTimer)) return schema('finance monthTimer must be finite');
  if (!isFiniteNumber(raw.monthsElapsed)) return schema('finance monthsElapsed must be finite');
  const currentIssue = checkMonthlyReportSchema(raw.currentMonth, 'finance.currentMonth');
  if (currentIssue !== null) return currentIssue;
  if (
    !Array.isArray(raw.history) ||
    raw.history.length > FINANCIAL_HISTORY_MONTHS
  ) {
    return schema('finance history must be a bounded array');
  }
  for (let i = 0; i < raw.history.length; i++) {
    const itemIssue = checkMonthlyReportSchema(raw.history[i], 'finance.history item');
    if (itemIssue !== null) return itemIssue;
  }
  return null;
}

function checkMonthlyReportSemantic(raw: MonthlyFinancialReport, label: string): SaveIssue | null {
  for (const key of REPORT_NON_NEGATIVE_KEYS) {
    const value = raw[key];
    if (!Number.isSafeInteger(value) || value < 0) {
      return state(`${label} ${key} must be a non-negative integer`);
    }
  }
  if (!isInteger(raw.netProfit) || !Number.isSafeInteger(raw.netProfit)) {
    return state(`${label} netProfit must be an integer`);
  }
  const expected =
    raw.rideIncome +
    raw.shopIncome +
    raw.admissionIncome -
    raw.staffWages -
    raw.loanInterest -
    raw.researchCost -
    raw.marketingCost;
  if (raw.netProfit !== expected) {
    return state(`${label} netProfit does not match its income/expense buckets`);
  }
  return null;
}

export function checkFinanceSnapshotSemantic(raw: FinanceSnapshot): SaveIssue | null {
  if (
    !isInteger(raw.parkEntryFee) ||
    raw.parkEntryFee < PARK_ENTRY_FEE_MIN ||
    raw.parkEntryFee > PARK_ENTRY_FEE_MAX
  ) {
    return state('finance parkEntryFee is out of range');
  }
  if (
    !isInteger(raw.loanPrincipal) ||
    raw.loanPrincipal < 0 ||
    raw.loanPrincipal > LOAN_MAX ||
    raw.loanPrincipal % LOAN_STEP !== 0
  ) {
    return state('finance loanPrincipal is invalid');
  }
  if (
    !isFiniteNumber(raw.monthTimer) ||
    raw.monthTimer < 0 ||
    raw.monthTimer >= FINANCE_MONTH_SECONDS
  ) {
    return state('finance monthTimer is out of range');
  }
  if (!isInteger(raw.monthsElapsed) || raw.monthsElapsed < 0) {
    return state('finance monthsElapsed is invalid');
  }
  const currentIssue = checkMonthlyReportSemantic(raw.currentMonth, 'finance.currentMonth');
  if (currentIssue !== null) return currentIssue;
  if (raw.history.length > FINANCIAL_HISTORY_MONTHS) {
    return state('finance history is too long');
  }
  for (let i = 0; i < raw.history.length; i++) {
    const itemIssue = checkMonthlyReportSemantic(raw.history[i], 'finance history');
    if (itemIssue !== null) return itemIssue;
  }
  return null;
}

export function validateFinanceSnapshot(raw: unknown): SaveIssue | null {
  const schemaIssue = checkFinanceSnapshotSchema(raw);
  if (schemaIssue !== null) return schemaIssue;
  return checkFinanceSnapshotSemantic(raw as FinanceSnapshot);
}

// -----------------------------------------------------------------------------
// M9 MarketingSnapshot schema + semantic
// -----------------------------------------------------------------------------

const MARKETING_KEYS = ['activeCampaign'] as const;
const ACTIVE_CAMPAIGN_KEYS = ['type', 'durationSeconds', 'remainingSeconds'] as const;

function isCampaignType(value: unknown): value is MarketingCampaignType {
  return (
    typeof value === 'string' &&
    (MARKETING_CAMPAIGN_TYPES as readonly string[]).includes(value)
  );
}

export function checkMarketingSnapshotSchema(raw: unknown): SaveIssue | null {
  if (!isPlainRecord(raw)) return schema('marketing snapshot must be an object');
  if (!hasExactKeys(raw, MARKETING_KEYS)) return schema('marketing snapshot has invalid keys');
  const campaign = raw.activeCampaign;
  if (campaign === null) return null;
  if (!isPlainRecord(campaign) || !hasExactKeys(campaign, ACTIVE_CAMPAIGN_KEYS)) {
    return schema('marketing activeCampaign has invalid keys');
  }
  if (!isCampaignType(campaign.type)) {
    return schema('marketing activeCampaign type is invalid');
  }
  if (!isFiniteNumber(campaign.durationSeconds) || !isFiniteNumber(campaign.remainingSeconds)) {
    return schema('marketing campaign timings must be finite numbers');
  }
  return null;
}

export function checkMarketingSnapshotSemantic(raw: MarketingSnapshot): SaveIssue | null {
  const campaign = raw.activeCampaign;
  if (campaign === null) return null;
  if (!isCampaignType(campaign.type)) {
    return state('marketing campaign type is invalid');
  }
  if (campaign.durationSeconds !== MARKETING_CAMPAIGN_DURATIONS[campaign.type]) {
    return state('marketing campaign duration does not match its type');
  }
  if (
    !isFiniteNumber(campaign.remainingSeconds) ||
    campaign.remainingSeconds < 0 ||
    campaign.remainingSeconds > campaign.durationSeconds
  ) {
    return state('marketing campaign remainingSeconds is out of range');
  }
  return null;
}

export function validateMarketingSnapshot(raw: unknown): SaveIssue | null {
  const schemaIssue = checkMarketingSnapshotSchema(raw);
  if (schemaIssue !== null) return schemaIssue;
  return checkMarketingSnapshotSemantic(raw as MarketingSnapshot);
}

// -----------------------------------------------------------------------------
// ResearchState schema + semantic
// -----------------------------------------------------------------------------

const RESEARCH_KEYS = [
  'funding',
  'researchEnabled',
  'freeUnlocks',
  'activeCategory',
  'points',
  'unlockedFlatRides',
  'unlockedTrackSpecials',
  'completedCategories',
  'monthTimer',
  'monthsElapsed',
  'totalFundsSpent',
  'totalPointsEarned',
] as const;

export function checkResearchSnapshotSchema(raw: unknown): SaveIssue | null {
  if (!isPlainRecord(raw)) return schema('research snapshot must be an object');
  if (!hasExactKeys(raw, RESEARCH_KEYS)) return schema('research snapshot has invalid keys');
  if (!isFundingLevel(raw.funding)) return schema('research funding level is invalid');
  if (!isBoolean(raw.researchEnabled) || !isBoolean(raw.freeUnlocks)) {
    return schema('research flags must be booleans');
  }
  if (raw.activeCategory !== null && !isResearchCategory(raw.activeCategory)) {
    return schema('research activeCategory is invalid');
  }
  if (!isFiniteNumber(raw.points)) return schema('research points must be finite');
  if (!Array.isArray(raw.unlockedFlatRides)) {
    return schema('unlockedFlatRides must be an array');
  }
  for (const item of raw.unlockedFlatRides) {
    if (!isFlatRideType(item)) return schema('unlockedFlatRides contains an invalid type');
  }
  if (!Array.isArray(raw.unlockedTrackSpecials)) {
    return schema('unlockedTrackSpecials must be an array');
  }
  for (const item of raw.unlockedTrackSpecials) {
    if (!isTrackSpecialType(item)) {
      return schema('unlockedTrackSpecials contains an invalid type');
    }
  }
  if (!Array.isArray(raw.completedCategories)) {
    return schema('completedCategories must be an array');
  }
  for (const item of raw.completedCategories) {
    if (!isResearchCategory(item)) {
      return schema('completedCategories contains an invalid category');
    }
  }
  if (!isFiniteNumber(raw.monthTimer)) return schema('research monthTimer must be finite');
  if (!isFiniteNumber(raw.monthsElapsed) || !isFiniteNumber(raw.totalFundsSpent) || !isFiniteNumber(raw.totalPointsEarned)) {
    return schema('research totals must be finite');
  }
  return null;
}

export function checkResearchSnapshotSemantic(raw: ResearchState): SaveIssue | null {
  const flatItems = RESEARCH_ITEMS.flat_rides;
  const specialItems = RESEARCH_ITEMS.track_specials;

  if (!isInteger(raw.points) || raw.points < 0 || raw.points > SAVE_GAME_MAX_RESEARCH_POINTS) {
    return state('research points is invalid');
  }
  if (!Number.isInteger(raw.monthsElapsed) || raw.monthsElapsed < 0 || raw.monthsElapsed > SAVE_GAME_MAX_ELAPSED_SECONDS) {
    return state('research monthsElapsed is invalid');
  }
  if (
    !isFiniteNumber(raw.monthTimer) ||
    raw.monthTimer < 0 ||
    raw.monthTimer >= RESEARCH_MONTH_SECONDS
  ) {
    return state('research monthTimer is out of range');
  }
  if (
    !isInteger(raw.totalFundsSpent) ||
    raw.totalFundsSpent < 0 ||
    raw.totalFundsSpent > SAVE_GAME_MAX_MONEY
  ) {
    return state('research totalFundsSpent is invalid');
  }
  if (
    !isInteger(raw.totalPointsEarned) ||
    raw.totalPointsEarned < 0 ||
    raw.totalPointsEarned > SAVE_GAME_MAX_RESEARCH_POINTS
  ) {
    return state('research totalPointsEarned is invalid');
  }

  // Unlocked lists must be unique canonical-order prefixes.
  if (raw.unlockedFlatRides.length > flatItems.length) {
    return state('unlockedFlatRides is too long');
  }
  for (let i = 0; i < raw.unlockedFlatRides.length; i++) {
    if (raw.unlockedFlatRides[i] !== flatItems[i].id) {
      return state('unlockedFlatRides must be a canonical prefix');
    }
  }
  if (raw.unlockedTrackSpecials.length > specialItems.length) {
    return state('unlockedTrackSpecials is too long');
  }
  for (let i = 0; i < raw.unlockedTrackSpecials.length; i++) {
    if (raw.unlockedTrackSpecials[i] !== specialItems[i].id) {
      return state('unlockedTrackSpecials must be a canonical prefix');
    }
  }

  // Completed categories: valid unique, consistent with unlocked prefixes.
  const completed = new Set<string>();
  for (const category of raw.completedCategories) {
    if (completed.has(category)) return state('duplicate completed category');
    completed.add(category);
  }
  for (const category of RESEARCH_CATEGORIES) {
    const items = RESEARCH_ITEMS[category];
    const unlockedCount =
      category === 'flat_rides'
        ? raw.unlockedFlatRides.length
        : raw.unlockedTrackSpecials.length;
    const isCompleted = completed.has(category);
    if (isCompleted && unlockedCount !== items.length) {
      return state('completed category requires every item unlocked');
    }
    if (!isCompleted && unlockedCount === items.length) {
      return state('fully unlocked category must be marked completed');
    }
  }

  // Active category must be incomplete (or null).
  if (raw.activeCategory !== null) {
    if (completed.has(raw.activeCategory)) {
      return state('activeCategory cannot already be completed');
    }
  }

  const effectiveFree = raw.freeUnlocks || !raw.researchEnabled;
  if (effectiveFree) {
    if (
      raw.unlockedFlatRides.length !== flatItems.length ||
      raw.unlockedTrackSpecials.length !== specialItems.length ||
      completed.size !== RESEARCH_CATEGORIES.length ||
      raw.activeCategory !== null ||
      raw.points !== 0 ||
      raw.monthTimer !== 0
    ) {
      return state('free research mode requires all items unlocked and no banked points');
    }
  }

  return null;
}

export function validateResearchSnapshot(raw: unknown): SaveIssue | null {
  const schemaIssue = checkResearchSnapshotSchema(raw);
  if (schemaIssue !== null) return schemaIssue;
  return checkResearchSnapshotSemantic(raw as ResearchState);
}

// -----------------------------------------------------------------------------
// ScenarioSnapshot schema + semantic
// -----------------------------------------------------------------------------

const SCENARIO_KEYS = [
  'scenarioId',
  'status',
  'elapsedSeconds',
  'wonAtSeconds',
  'lostAtSeconds',
  'loseReason',
  'guestSeed',
] as const;

export function checkScenarioSnapshotSchema(raw: unknown): SaveIssue | null {
  if (!isPlainRecord(raw)) return schema('scenario snapshot must be an object');
  if (!hasExactKeys(raw, SCENARIO_KEYS)) return schema('scenario snapshot has invalid keys');
  if (!isScenarioId(raw.scenarioId)) return schema('scenario id is invalid');
  if (!isScenarioStatus(raw.status)) return schema('scenario status is invalid');
  if (!isFiniteNumber(raw.elapsedSeconds)) {
    return schema('scenario elapsedSeconds must be finite');
  }
  if (!isNullableFiniteNumber(raw.wonAtSeconds) || !isNullableFiniteNumber(raw.lostAtSeconds)) {
    return schema('scenario timestamps must be null or finite');
  }
  if (raw.loseReason !== null && !isLoseReason(raw.loseReason)) {
    return schema('scenario loseReason is invalid');
  }
  if (!isInteger(raw.guestSeed)) return schema('scenario guestSeed must be an integer');
  return null;
}

export function checkScenarioSnapshotSemantic(raw: ScenarioSnapshot): SaveIssue | null {
  if (
    !isFiniteNumber(raw.elapsedSeconds) ||
    raw.elapsedSeconds < 0 ||
    raw.elapsedSeconds > SAVE_GAME_MAX_ELAPSED_SECONDS
  ) {
    return state('scenario elapsedSeconds is out of range');
  }
  const elapsed = raw.elapsedSeconds;
  if (raw.wonAtSeconds !== null && (raw.wonAtSeconds < 0 || raw.wonAtSeconds > elapsed)) {
    return state('scenario wonAtSeconds is out of range');
  }
  if (raw.lostAtSeconds !== null && (raw.lostAtSeconds < 0 || raw.lostAtSeconds > elapsed)) {
    return state('scenario lostAtSeconds is out of range');
  }
  if (raw.status === 'in_progress') {
    if (
      raw.wonAtSeconds !== null ||
      raw.lostAtSeconds !== null ||
      raw.loseReason !== null
    ) {
      return state('in-progress scenario cannot have terminal fields');
    }
  } else if (raw.status === 'won') {
    if (raw.wonAtSeconds === null || raw.lostAtSeconds !== null || raw.loseReason !== null) {
      return state('won scenario has inconsistent terminal fields');
    }
  } else {
    if (
      raw.lostAtSeconds === null ||
      raw.wonAtSeconds !== null ||
      (raw.loseReason !== 'deadline' && raw.loseReason !== 'park_rating')
    ) {
      return state('lost scenario has inconsistent terminal fields');
    }
  }
  if (!isUint32Number(raw.guestSeed)) return state('scenario guestSeed must be a uint32');
  return null;
}

export function validateScenarioSnapshot(raw: unknown): SaveIssue | null {
  const schemaIssue = checkScenarioSnapshotSchema(raw);
  if (schemaIssue !== null) return schemaIssue;
  return checkScenarioSnapshotSemantic(raw as ScenarioSnapshot);
}

// -----------------------------------------------------------------------------
// Full SerializedSaveGame validation (schema pass then semantic pass)
// -----------------------------------------------------------------------------

const TOP_KEYS = [
  'format',
  'version',
  'scenario',
  'world',
  'builder',
  'operations',
  'flatRides',
  'staff',
  'economy',
  'research',
  'parkElapsedSeconds',
] as const;
const TOP_OPTIONAL_KEYS = ['finance', 'marketing', 'coasters'] as const;

function hasValidSaveKeys(raw: Record<string, unknown>): boolean {
  const allowed = new Set<string>([...TOP_KEYS, ...TOP_OPTIONAL_KEYS]);
  const own = Object.keys(raw);
  for (const key of own) {
    if (!allowed.has(key)) return false;
  }
  for (const key of TOP_KEYS) {
    if (!hasOwn.call(raw, key)) return false;
  }
  return true;
}

export interface SaveValidationResult {
  readonly ok: boolean;
  readonly save: SerializedSaveGame | null;
  readonly error: SaveLoadErrorCode | null;
  readonly message: string;
}

function failure(problem: SaveIssue): SaveValidationResult {
  return { ok: false, save: null, error: problem.error, message: problem.message };
}

/**
 * Complete pure validation of a parsed save payload. Runs the locked order:
 * top-level keys/format/version, strict nested schema for every section, then
 * semantic validation. Never throws.
 */
export function validateSerializedSave(raw: unknown): SaveValidationResult {
  let phase: 'top' | 'schema' | 'semantic' = 'top';
  try {
    if (!isPlainRecord(raw) || !hasValidSaveKeys(raw)) {
      return failure(schema('save payload must be an object with the exact save keys'));
    }
    if (raw.format !== SAVE_GAME_FORMAT) {
      return failure(issue('invalid_format', 'save format tag is not supported'));
    }
    if (raw.version !== SAVE_GAME_VERSION) {
      return failure(issue('unsupported_version', 'save version is not supported'));
    }

    // Strict nested schema for every section (schema_invalid wins over semantic).
    phase = 'schema';
    const schemaChecks: Array<() => SaveIssue | null> = [
      () => checkScenarioSnapshotSchema(raw.scenario),
      () => checkWorldSnapshotSchema(raw.world),
      () => checkBuilderSnapshotSchema(raw.builder),
      () => checkOperationsSnapshotSchema(raw.operations),
      () => checkFlatRideSnapshotSchema(raw.flatRides),
      () => checkStaffSnapshotSchema(raw.staff),
      () => checkEconomySnapshotSchema(raw.economy),
      () => checkResearchSnapshotSchema(raw.research),
    ];
    if (hasOwn.call(raw, 'finance')) {
      schemaChecks.push(() => checkFinanceSnapshotSchema(raw.finance));
    }
    if (hasOwn.call(raw, 'marketing')) {
      schemaChecks.push(() => checkMarketingSnapshotSchema(raw.marketing));
    }
    if (hasOwn.call(raw, 'coasters')) {
      schemaChecks.push(() => checkCoasterFleetSnapshotSchema(raw.coasters));
    }
    for (const check of schemaChecks) {
      const result = check();
      if (result !== null) return failure(result);
    }
    if (!isFiniteNumber(raw.parkElapsedSeconds)) {
      return failure(schema('parkElapsedSeconds must be finite'));
    }

    phase = 'semantic';
    const save = raw as unknown as SerializedSaveGame;

    const worldIssue = checkWorldSnapshotSemantic(save.world);
    if (worldIssue !== null) return failure(worldIssue);

    // World snapshot is valid so the snapshot map context is well-formed.
    // Coalition track nodes (legacy builder + all fleet units) feed the flat
    // footprint occupancy checks; legacy/fleet duplicate track tiles stay legal.
    const fleetTrackNodes: Array<{ readonly x: number; readonly z: number }> = [];
    if (save.coasters !== undefined) {
      for (const unit of save.coasters.units) {
        for (const node of unit.builder.nodes) fleetTrackNodes.push(node);
      }
    }
    const ctx = makeSnapshotMapContext(save, fleetTrackNodes);

    const builderIssue = checkBuilderSnapshotSemantic(save.builder, ctx);
    if (builderIssue !== null) return failure(builderIssue);

    const flatIssue = checkFlatRideSnapshotSemantic(save.flatRides, ctx);
    if (flatIssue !== null) return failure(flatIssue);

    const opsIssue = checkOperationsSnapshotSemantic(save.operations);
    if (opsIssue !== null) return failure(opsIssue);

    if (save.coasters !== undefined) {
      const fleetIssue = checkCoasterFleetSnapshotSemantic(save.coasters, ctx);
      if (fleetIssue !== null) return failure(fleetIssue);
    }

    const staffIssue = checkStaffSnapshotSemantic(save.staff, ctx);
    if (staffIssue !== null) return failure(staffIssue);

    const economyIssue = checkEconomySnapshotSemantic(save.economy);
    if (economyIssue !== null) return failure(economyIssue);

    const researchIssue = checkResearchSnapshotSemantic(save.research);
    if (researchIssue !== null) return failure(researchIssue);

    if (save.finance !== undefined) {
      const financeIssue = checkFinanceSnapshotSemantic(save.finance);
      if (financeIssue !== null) return failure(financeIssue);
    }
    if (save.marketing !== undefined) {
      const marketingIssue = checkMarketingSnapshotSemantic(save.marketing);
      if (marketingIssue !== null) return failure(marketingIssue);
    }

    const scenarioIssue = checkScenarioSnapshotSemantic(save.scenario);
    if (scenarioIssue !== null) return failure(scenarioIssue);

    if (
      !isFiniteNumber(save.parkElapsedSeconds) ||
      save.parkElapsedSeconds < 0 ||
      save.parkElapsedSeconds > SAVE_GAME_MAX_ELAPSED_SECONDS
    ) {
      return failure(state('parkElapsedSeconds is out of range'));
    }

    return { ok: true, save, error: null, message: '' };
  } catch {
    if (phase === 'semantic') {
      return failure(state('save validation failed'));
    }
    return failure(schema('save payload structure is invalid'));
  }
}

/**
 * UTF-8 byte length of a JS string without relying on DOM/Node globals.
 * Lone surrogates are counted as the 3-byte replacement character (matching
 * `TextEncoder`).
 */
export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** Maximum tile count exposed for external helpers/tests. */
export const SAVE_VALIDATION_TILE_COUNT = TILE_COUNT;
