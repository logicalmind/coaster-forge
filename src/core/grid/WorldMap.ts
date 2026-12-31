/**
 * CoasterForge — WorldMap (Milestone 1, T1.1; Milestone 2, T2.1)
 * =============================================================================
 * Deterministic 32 × 32 terrain + park-object store backed by a shared
 * 33 × 33 corner lattice (see `src/core/types.ts` for the authoritative
 * contract). Implements the M1 `WorldMap` contract and the M2 `ParkMap`
 * extension: park entrance, footpaths, stalls and occupied-corner terrain
 * protection.
 *
 * Key properties:
 *  - Pure, headless TypeScript: no `three`, DOM, or render/ui imports.
 *  - Corner heights are integer elevation levels in [0, 12] and SHARED by the
 *    up-to-four tiles touching each lattice point, so the terrain is always a
 *    crack-free height field.
 *  - Slope invariant: any two lattice points adjacent along ±X or ±Z differ by
 *    at most MAX_SLOPE_DELTA (1 level). Raising a corner therefore raises any
 *    lower neighbour that would otherwise be more than one level below it (and
 *    lowering does the symmetric thing).
 *  - Edits are atomic: if the requested change cannot be applied without
 *    breaking an invariant (out of bounds, or a corner would leave
 *    [MIN_ELEVATION, MAX_ELEVATION]), the map is left untouched and the edit
 *    returns `false`.
 *  - WorldMap NEVER moves money. The app loop charges terrain edits through
 *    `EconomyManager` (see the contract docs in `src/core/types.ts`).
 *  - Deterministic initial seed: flat dry grassland at level 3 with one small
 *    three-level-deep water basin centred on lattice point (22, 22). The map
 *    centre tile (16, 16) stays dry.
 *  - Milestone 2: the park entrance tile (16, 0) is seeded occupied and
 *    protected; footpaths/stalls are placed without altering terrain; surface
 *    materials are re-derived from the corner lattice after every terrain edit;
 *    terrain edits are refused atomically when any changed corner (including
 *    MAX_SLOPE_DELTA propagation) belongs to an occupied tile.
 */
import {
  CORNER_LATTICE_SIZE,
  ELEVATION_UNIT,
  GRID_SIZE,
  MAX_ELEVATION,
  MAX_PATH_ELEVATION,
  MIN_ELEVATION,
  MIN_PATH_ELEVATION,
  PARK_ENTRANCE,
  PATH_BUILD_COST,
  PATH_ELEVATION_COST_PER_LEVEL,
  PATH_RAMP_STEP,
  PATH_TERRAIN_CLEARANCE_LEVELS,
  PATH_WATER_CLEARANCE_LEVELS,
  SCENERY_EXCITEMENT_BONUS_MAX,
  SCENERY_EXCITEMENT_BONUS_PER_ITEM,
  SCENERY_EXCITEMENT_RADIUS,
  SCENERY_TYPES,
  TILE_SIZE,
  WATER_LEVEL,
  type BuildRotation,
  type ElevatedPathMap,
  type GridPos,
  type PathNode,
  type PathNodeKey,
  type ReservationKind,
  type RideBooth,
  type RideEntranceExit,
  type SceneryEntity,
  type SceneryStats,
  type SceneryType,
  type StallEntity,
  type StallType,
  type Tile,
  type TileCoord,
  type TileReservation,
  type TerrainBrushSize,
  type ToolMode,
  type WorldMapSnapshot,
  type WorldPoint,
} from '../types.ts';
import { validateCornerLattice, validateWorldSnapshot } from '../sim/SaveValidation.ts';
import {
  boothAccessTile,
  checkBoothPlacement,
  checkStallPlacement,
} from './PlacementFeedback.ts';

/** Number of lattice points per axis (33). */
const LATTICE = CORNER_LATTICE_SIZE;
/** Largest valid lattice index per axis (32). */
const LATTICE_MAX = CORNER_LATTICE_SIZE - 1;
/** Total tile count (32 × 32 = 1024). */
const TILE_COUNT = GRID_SIZE * GRID_SIZE;

// -----------------------------------------------------------------------------
// Deterministic terrain seed
// -----------------------------------------------------------------------------

/**
 * Base elevation of dry land: one level above WATER_LEVEL (2) so the water
 * surface (y = 1.0) never z-fights with the grassland (y = 1.5).
 */
const BASE_ELEVATION = 3;

/**
 * Lattice point at the centre of the seeded water basin. The basin sits in the
 * south-east quadrant, away from the map centre (16, 16) and from the north
 * park entrance at (16, 0) used in later milestones.
 */
const BASIN_CENTER_X = 22;
const BASIN_CENTER_Z = 22;

/**
 * Depth bands of the basin, measured as Euclidean distance (in lattice steps)
 * from the basin centre. Because the Euclidean distance changes by at most 1
 * between adjacent lattice points and each band is one level wide, the seeded
 * heights automatically satisfy the MAX_SLOPE_DELTA = 1 invariant.
 *
 *   distance <= 1 → level 0 (deepest)
 *   distance <= 2 → level 1
 *   distance <= 3 → level 2 (at the water surface)
 *   otherwise     → BASE_ELEVATION (dry land, level 3)
 */
const BASIN_BAND_DEEP = 1;
const BASIN_BAND_MID = 2;
const BASIN_BAND_SHORE = 3;

/** A lattice point coordinate pair used as an edit seed. */
type CornerSeed = readonly [number, number];

/**
 * Why a terrain brush gesture would be refused (or `null` when it would
 * commit a change). Returned by `WorldMap.getTerrainBrushBlock`.
 *
 *  - `outside-park`: integer anchor outside the 32 × 32 tile grid (or an empty
 *    clipped footprint).
 *  - `height-limit`: a footprint seed corner would leave
 *    [MIN_ELEVATION, MAX_ELEVATION] (±1 beyond 0..12).
 *  - `occupied`: any corner that would change, including slope-propagated
 *    neighbours, supports an occupied tile.
 *  - `invalid-brush`: malformed arguments (mode other than raise/lower, size
 *    outside 1/2/3, non-integer or non-finite anchor coordinates).
 */
export type TerrainBrushBlock =
  | 'outside-park'
  | 'height-limit'
  | 'occupied'
  | 'invalid-brush';

/** Result of the pure scratch-corner/slope planning phase for one edit. */
type CornerPlan =
  | {
      readonly status: 'ok';
      readonly work: Int8Array;
      readonly changed: readonly number[];
    }
  | { readonly status: 'noop' | 'invalid-seed' | 'height-limit' | 'occupied' };

/** Result of dry-run brush validation, reusable for both preview and commit. */
type BrushPlan =
  | { readonly block: TerrainBrushBlock }
  | ({ readonly block: null } & Extract<CornerPlan, { readonly status: 'ok' }>);

/** Shared immutable empty results. */
const EMPTY_PATH_NODES: readonly PathNode[] = Object.freeze([]);
const EMPTY_GRID_POSITIONS: readonly GridPos[] = Object.freeze([]);

/** Builds a frozen canonical path node record. */
function makePathNode(x: number, z: number, elevation: number): PathNode {
  return Object.freeze({
    x,
    z,
    elevation,
    key: `${x},${elevation},${z}` as PathNodeKey,
  });
}

/**
 * Deterministic terrain + park-object API for the 32 × 32 diorama.
 *
 * Implements the `ParkMap` contract (which extends `WorldMap`) declared in
 * `src/core/types.ts`.
 */
export class WorldMap implements ElevatedPathMap {
  readonly width = GRID_SIZE;
  readonly height = GRID_SIZE;

  /** Shared corner-lattice heights, row-major: index = cornerZ * 33 + cornerX. */
  private readonly heights: Int8Array = new Int8Array(LATTICE * LATTICE);

  /**
   * Cached tile views in row-major order (index = z * 32 + x). Object identity
   * is stable for the lifetime of the map; `corners` are mirrored from the
   * lattice on every successful edit so shared corners stay in sync.
   */
  private readonly tiles: Tile[] = [];

  /** Monotonic revision counter, bumped once per successful mutation. */
  private rev = 0;

  /**
   * Elevation level of each placed `'path'` tile (row-major tile index), or
   * -1 when the tile is not a placed path. The fixed entrance node derives its
   * elevation from the ground rule instead of this table.
   */
  private readonly pathElevations: Int8Array = new Int8Array(TILE_COUNT).fill(-1);

  /** Placed stalls in creation order (ascending id). */
  private readonly stalls: StallEntity[] = [];

  /** Fast lookup of the stall occupying a tile, keyed by z * GRID_SIZE + x. */
  private readonly stallByTile = new Map<number, StallEntity>();

  /** Next 1-based stall entity id. */
  private nextStallId = 1;

  /** Placed ride entrance/exit booth pairs in creation order (ascending id). */
  private readonly rideEntranceExits: RideEntranceExit[] = [];

  /** Next 1-based ride entrance/exit pair id. */
  private nextRideEntranceExitId = 1;

  /** Tile reservations owned by flat rides / scenery, keyed by row-major tile index. */
  private readonly reservationByTile = new Map<number, TileReservation>();

  /**
   * Reservations grouped by owner key (`kind:ownerId`) in reservation order.
   * Used for `getReservedTiles` and `releaseTiles`.
   */
  private readonly reservationLists = new Map<string, TileReservation[]>();

  /** Placed scenery entities in creation order (ascending id). */
  private readonly scenery: SceneryEntity[] = [];

  /** Fast lookup of scenery occupying a tile, keyed by row-major tile index. */
  private readonly sceneryByTile = new Map<number, SceneryEntity>();

  /** Fast lookup of scenery by id. */
  private readonly sceneryById = new Map<number, SceneryEntity>();

  /** Next 1-based scenery entity id. */
  private nextSceneryId = 1;

  constructor() {
    this.seedTerrain();
    this.buildTiles();
    this.seedEntrance();
  }

  /** Monotonic counter bumped on every terrain mutation; used by render caches. */
  get revision(): number {
    return this.rev;
  }

  // ---------------------------------------------------------------------------
  // Tile reads
  // ---------------------------------------------------------------------------

  /** True when (x, z) are integers inside [0, width-1] × [0, height-1]. */
  isInBounds(x: number, z: number): boolean {
    return (
      Number.isInteger(x) && Number.isInteger(z) && x >= 0 && x < this.width && z >= 0 && z < this.height
    );
  }

  /** Tile at integer tile coordinates, or `null` when out of bounds. */
  getTile(x: number, z: number): Tile | null {
    if (!this.isInBounds(x, z)) return null;
    return this.tiles[z * GRID_SIZE + x];
  }

  /**
   * All width × height tiles in row-major order (Z outer, X inner):
   * index = z * width + x.
   */
  getTiles(): readonly Tile[] {
    return this.tiles;
  }

  // ---------------------------------------------------------------------------
  // Corner-lattice reads
  // ---------------------------------------------------------------------------

  /**
   * Elevation level (integer 0..12) of lattice corner (cornerX, cornerZ),
   * or `null` when outside [0, width] × [0, height].
   */
  getCornerHeight(cornerX: number, cornerZ: number): number | null {
    if (!this.isCornerInBounds(cornerX, cornerZ)) return null;
    return this.heights[cornerZ * LATTICE + cornerX];
  }

  /**
   * Flat row-major snapshot of the whole corner lattice (cornerZ outer,
   * cornerX inner): index = cornerZ * (width + 1) + cornerX. Length is
   * (width + 1) * (height + 1) (= 33 × 33 = 1089).
   */
  getCornerHeights(): readonly number[] {
    // `Array.from` produces an independent snapshot so callers can never
    // mutate the authoritative lattice through the returned array.
    return Array.from(this.heights);
  }

  /**
   * Mean elevation level of a tile's four corners (0..12, fractional),
   * or `null` when out of bounds.
   */
  getTileElevation(x: number, z: number): number | null {
    const tile = this.getTile(x, z);
    if (tile === null) return null;
    const c = tile.corners;
    return (c[0] + c[1] + c[2] + c[3]) / 4;
  }

  // ---------------------------------------------------------------------------
  // Coordinate conversions
  // ---------------------------------------------------------------------------

  /**
   * World-space centre of tile (tileX, tileZ): x = tileX + 0.5, z = tileZ + 0.5,
   * y = elevation * ELEVATION_UNIT. When `elevation` is omitted the tile's mean
   * corner elevation is used. Out-of-bounds tile coordinates are clamped to the
   * nearest in-bounds tile.
   */
  tileToWorld(tileX: number, tileZ: number, elevation?: number): WorldPoint {
    const x = clampInt(tileX, 0, this.width - 1);
    const z = clampInt(tileZ, 0, this.height - 1);
    const level = elevation ?? this.getTileElevation(x, z) ?? 0;
    return {
      x: x + TILE_SIZE / 2,
      y: level * ELEVATION_UNIT,
      z: z + TILE_SIZE / 2,
    };
  }

  /**
   * World-space position of lattice corner (cornerX, cornerZ): x = cornerX,
   * z = cornerZ, y = elevation * ELEVATION_UNIT (defaults to the corner's
   * current elevation level). Out-of-bounds lattice indices are clamped.
   */
  cornerToWorld(cornerX: number, cornerZ: number, elevation?: number): WorldPoint {
    const x = clampInt(cornerX, 0, this.width);
    const z = clampInt(cornerZ, 0, this.height);
    const level = elevation ?? this.heights[z * LATTICE + x];
    return {
      x,
      y: level * ELEVATION_UNIT,
      z,
    };
  }

  /**
   * Tile containing world position (worldX, worldZ) (floor of world X/Z), or
   * `null` when the point lies outside the map footprint
   * ([0, GRID_SIZE) × [0, GRID_SIZE)).
   */
  worldToTile(worldX: number, worldZ: number): TileCoord | null {
    const x = Math.floor(worldX);
    const z = Math.floor(worldZ);
    if (!(x >= 0 && x < this.width && z >= 0 && z < this.height)) return null;
    return { x, z };
  }

  /** Converts a world Y height to elevation levels: worldY / ELEVATION_UNIT. */
  worldYToElevation(worldY: number): number {
    return worldY / ELEVATION_UNIT;
  }

  // ---------------------------------------------------------------------------
  // Terrain edits
  // ---------------------------------------------------------------------------

  /** Raises every corner of tile (x, z) by one level (with propagation). */
  raiseTile(x: number, z: number): boolean {
    if (!this.isInBounds(x, z)) return false;
    return this.applyCornerDelta(this.tileCornerSeeds(x, z), 1);
  }

  /** Lowers every corner of tile (x, z) by one level (with propagation). */
  lowerTile(x: number, z: number): boolean {
    if (!this.isInBounds(x, z)) return false;
    return this.applyCornerDelta(this.tileCornerSeeds(x, z), -1);
  }

  /** Raises a single lattice corner by one level (with propagation). */
  raiseCorner(cornerX: number, cornerZ: number): boolean {
    if (!this.isCornerInBounds(cornerX, cornerZ)) return false;
    return this.applyCornerDelta([[cornerX, cornerZ]], 1);
  }

  /** Lowers a single lattice corner by one level (with propagation). */
  lowerCorner(cornerX: number, cornerZ: number): boolean {
    if (!this.isCornerInBounds(cornerX, cornerZ)) return false;
    return this.applyCornerDelta([[cornerX, cornerZ]], -1);
  }

  /**
   * Dispatches a HUD tool tap at tile (x, z):
   * 'raise' → raiseTile, 'lower' → lowerTile, 'inspect' → no-op (`false`).
   * Returns `true` iff the terrain changed.
   */
  applyTool(x: number, z: number, mode: ToolMode): boolean {
    switch (mode) {
      case 'raise':
        return this.raiseTile(x, z);
      case 'lower':
        return this.lowerTile(x, z);
      case 'inspect':
      default:
        return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Milestone 2 — ParkMap: entrance, paths, stalls
  // ---------------------------------------------------------------------------

  /** Fixed park entrance tile (always `PARK_ENTRANCE` = { x: 16, z: 0 }). */
  getEntrance(): GridPos {
    return { x: PARK_ENTRANCE.x, z: PARK_ENTRANCE.z };
  }

  /**
   * True iff (x, z) is in bounds and its occupancy is walkable ('path' or
   * 'entrance'). Walkability ignores connectivity.
   */
  isWalkable(x: number, z: number): boolean {
    if (!this.isInBounds(x, z)) return false;
    const occupancy = this.tiles[z * GRID_SIZE + x].occupancy;
    return occupancy === 'path' || occupancy === 'entrance';
  }

  /** True iff (x, z) is an in-bounds, empty, dry tile that can take a path. */
  canPlacePath(x: number, z: number): boolean {
    if (!this.isInBounds(x, z)) return false;
    const tile = this.tiles[z * GRID_SIZE + x];
    return tile.occupancy === 'empty' && tile.surface !== 'water';
  }

  /**
   * Builds a footpath on tile (x, z). Returns `true` iff the tile changed from
   * 'empty' to 'path'; never overwrites an occupied or water tile.
   */
  placePath(x: number, z: number): boolean {
    if (!this.canPlacePath(x, z)) return false;
    const ground = this.getGroundPathElevation(x, z);
    if (ground === null) return false;
    const index = z * GRID_SIZE + x;
    this.tiles[index].occupancy = 'path';
    this.pathElevations[index] = ground;
    this.rev += 1;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Milestone 10 — ElevatedPathMap: path nodes, placement, costs & brushes
  // ---------------------------------------------------------------------------

  /**
   * Derived ground path elevation level for an in-bounds integer tile:
   * clamp(roundHalfUp(mean(corners)), 0, MAX_PATH_ELEVATION), or null when
   * invalid/out of bounds.
   */
  getGroundPathElevation(x: number, z: number): number | null {
    if (!this.isInBounds(x, z)) return null;
    const c = this.tiles[z * GRID_SIZE + x].corners;
    const mean = (c[0] + c[1] + c[2] + c[3]) / 4;
    const rounded = Math.floor(mean + 0.5);
    if (rounded < MIN_PATH_ELEVATION) return MIN_PATH_ELEVATION;
    if (rounded > MAX_PATH_ELEVATION) return MAX_PATH_ELEVATION;
    return rounded;
  }

  /**
   * Elevation level of the walkable node on tile (x, z), or null when the tile
   * is not walkable (`'path'` or `'entrance'`) or invalid.
   */
  getPathElevation(x: number, z: number): number | null {
    if (!this.isInBounds(x, z)) return null;
    const index = z * GRID_SIZE + x;
    const occupancy = this.tiles[index].occupancy;
    if (occupancy === 'entrance') return this.getGroundPathElevation(x, z);
    if (occupancy !== 'path') return null;
    const stored = this.pathElevations[index];
    if (stored >= MIN_PATH_ELEVATION) return stored;
    return this.getGroundPathElevation(x, z);
  }

  /** Walkable node on tile (x, z), or null. */
  getPathNodeAtTile(x: number, z: number): PathNode | null {
    const elevation = this.getPathElevation(x, z);
    if (elevation === null) return null;
    return makePathNode(x, z, elevation);
  }

  /** Walkable node on tile (x, z) at exact elevation level, or null. */
  getPathNodeAt(x: number, z: number, elevation: number): PathNode | null {
    if (!this.isInBounds(x, z) || !Number.isInteger(elevation)) return null;
    const node = this.getPathNodeAtTile(x, z);
    if (node === null || node.elevation !== elevation) return null;
    return node;
  }

  /** Walkable node(s) on tile (x, z): length 0 or 1, read-only. */
  getPathNodesAt(x: number, z: number): readonly PathNode[] {
    const node = this.getPathNodeAtTile(x, z);
    if (node === null) return EMPTY_PATH_NODES;
    return Object.freeze([node]);
  }

  /** All walkable nodes (placed 'path' tiles + fixed entrance), row-major. */
  getPathNodes(): readonly PathNode[] {
    const nodes: PathNode[] = [];
    for (let z = 0; z < GRID_SIZE; z++) {
      for (let x = 0; x < GRID_SIZE; x++) {
        const index = z * GRID_SIZE + x;
        const occupancy = this.tiles[index].occupancy;
        if (occupancy === 'path' || occupancy === 'entrance') {
          const elevation = this.getPathElevation(x, z);
          if (elevation !== null) nodes.push(makePathNode(x, z, elevation));
        }
      }
    }
    return Object.freeze(nodes);
  }

  /** Walkable node matching a canonical PathNodeKey, or null. */
  getPathNodeByKey(key: PathNodeKey): PathNode | null {
    if (typeof key !== 'string') return null;
    const match = /^(\d+),(\d+),(\d+)$/.exec(key);
    if (match === null) return null;
    const x = Number(match[1]);
    const elevation = Number(match[2]);
    const z = Number(match[3]);
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(elevation) || !Number.isSafeInteger(z)) {
      return null;
    }
    const canonical = makePathNode(x, z, elevation);
    if (canonical.key !== key) return null;
    return this.getPathNodeAt(x, z, elevation);
  }

  /** True iff a path node may be placed at (x, z, elevation) under M10 rules. */
  canPlacePathAt(x: number, z: number, elevation: number): boolean {
    if (!this.isInBounds(x, z)) return false;
    if (
      typeof elevation !== 'number' ||
      !Number.isInteger(elevation) ||
      elevation < MIN_PATH_ELEVATION ||
      elevation > MAX_PATH_ELEVATION
    ) {
      return false;
    }
    const tile = this.tiles[z * GRID_SIZE + x];
    if (tile.occupancy !== 'empty') return false;
    const ground = this.getGroundPathElevation(x, z);
    if (ground === null) return false;
    if (elevation < ground) return false;
    if (elevation === ground) return tile.surface !== 'water';

    const maxCorner = Math.max(tile.corners[0], tile.corners[1], tile.corners[2], tile.corners[3]);
    if (elevation < maxCorner + PATH_TERRAIN_CLEARANCE_LEVELS) return false;
    if (tile.surface === 'water' && elevation < WATER_LEVEL + PATH_WATER_CLEARANCE_LEVELS) {
      return false;
    }
    return true;
  }

  /** Places a path node at explicit elevation level; true iff tile became 'path'. */
  placePathAt(x: number, z: number, elevation: number): boolean {
    if (!this.canPlacePathAt(x, z, elevation)) return false;
    const index = z * GRID_SIZE + x;
    this.tiles[index].occupancy = 'path';
    this.pathElevations[index] = elevation;
    this.rev += 1;
    return true;
  }

  /** Whole-dollar build cost for a path node at (x, z, elevation); 0 invalid. */
  getPathBuildCost(x: number, z: number, elevation: number): number {
    if (!this.isInBounds(x, z)) return 0;
    if (
      typeof elevation !== 'number' ||
      !Number.isInteger(elevation) ||
      elevation < MIN_PATH_ELEVATION ||
      elevation > MAX_PATH_ELEVATION
    ) {
      return 0;
    }
    const ground = this.getGroundPathElevation(x, z);
    if (ground === null || elevation < ground) return 0;
    return PATH_BUILD_COST + (elevation - ground) * PATH_ELEVATION_COST_PER_LEVEL;
  }

  /** In-bounds brush footprint tiles anchored at (x, z) as minimum corner. */
  getTerrainBrushTiles(x: number, z: number, size: TerrainBrushSize): readonly GridPos[] {
    if (size !== 1 && size !== 2 && size !== 3) return EMPTY_GRID_POSITIONS;
    if (!this.isInBounds(x, z)) return EMPTY_GRID_POSITIONS;
    const tiles: GridPos[] = [];
    for (let dz = 0; dz < size; dz++) {
      for (let dx = 0; dx < size; dx++) {
        const nx = x + dx;
        const nz = z + dz;
        if (nx < 0 || nx >= this.width || nz < 0 || nz >= this.height) continue;
        tiles.push(Object.freeze({ x: nx, z: nz }));
      }
    }
    return Object.freeze(tiles);
  }

  /** Atomically raises/lowers the brush footprint; true iff terrain changed. */
  applyTerrainBrush(
    x: number,
    z: number,
    size: TerrainBrushSize,
    mode: ToolMode,
  ): boolean {
    const plan = this.planTerrainBrush(x, z, size, mode);
    if (plan.block !== null) return false;
    this.commitCornerPlan(plan.work, plan.changed);
    return true;
  }

  /**
   * Pure dry-run diagnostics for `applyTerrainBrush`: returns the reason a
   * brush gesture at `(x, z, size, mode)` would be refused, or `null` when
   * the exact same atomic validation would commit a terrain change.
   *
   * Shares the scratch-corner/slope planning with `applyTerrainBrush` /
   * `applyCornerDelta` (same seed validation order, same maximal ±1 slope
   * propagation, same occupied-corner check including propagated support
   * corners) and NEVER mutates heights, surfaces, occupancy, objects or
   * `revision`.
   */
  getTerrainBrushBlock(
    x: number,
    z: number,
    size: TerrainBrushSize,
    mode: ToolMode,
  ): TerrainBrushBlock | null {
    return this.planTerrainBrush(x, z, size, mode).block;
  }

  /**
   * True iff a stall of `type` facing `rotation` can be placed on (x, z):
   * empty dry tile, in-bounds walkable front/service tile connected to the
   * entrance.
   */
  canPlaceStall(
    x: number,
    z: number,
    type: StallType,
    rotation: BuildRotation,
  ): boolean {
    // Share the placement diagnostics implementation so preview and commit
    // cannot drift apart while preserving the exact stall placement rules.
    return checkStallPlacement(this, x, z, type, rotation).reason === null;
  }

  /**
   * Places a stall on tile (x, z). Returns the created `StallEntity` on
   * success, or `null` when not placeable (no mutation, no revision bump).
   */
  placeStall(
    x: number,
    z: number,
    type: StallType,
    rotation: BuildRotation,
  ): StallEntity | null {
    if (!this.canPlaceStall(x, z, type, rotation)) return null;
    const service = serviceTileFor(x, z, rotation);
    if (service === null) return null;

    const entity: StallEntity = Object.freeze({
      id: this.nextStallId++,
      type,
      pos: Object.freeze({ x, z }),
      rotation,
      serviceTile: Object.freeze({ x: service.x, z: service.z }),
    });

    this.tiles[z * GRID_SIZE + x].occupancy = 'stall';
    this.stalls.push(entity);
    this.stallByTile.set(z * GRID_SIZE + x, entity);
    this.rev += 1;
    return entity;
  }

  /**
   * All placed stalls in creation order (ascending `id`), as a live read-only
   * view. Consumers must not mutate the array or its entities.
   */
  getStalls(): readonly StallEntity[] {
    return this.stalls;
  }

  /** Stall occupying tile (x, z), or `null` when out of bounds / no stall. */
  getStallAt(x: number, z: number): StallEntity | null {
    if (!this.isInBounds(x, z)) return null;
    return this.stallByTile.get(z * GRID_SIZE + x) ?? null;
  }

  // ---------------------------------------------------------------------------
  // Milestone 3 — CoasterMap: track tile occupancy
  // ---------------------------------------------------------------------------

  /** True iff (x, z) is an integer in-bounds empty dry tile. */
  canPlaceTrackTile(x: number, z: number): boolean {
    if (!this.isInBounds(x, z)) return false;
    const tile = this.tiles[z * GRID_SIZE + x];
    return tile.occupancy === 'empty' && tile.surface !== 'water';
  }

  /**
   * Marks an empty dry in-bounds tile as 'track'. Returns `true` iff the tile
   * changed from 'empty' to 'track', bumping `revision` once; otherwise makes
   * no mutation and returns `false`.
   */
  placeTrackTile(x: number, z: number): boolean {
    if (!this.canPlaceTrackTile(x, z)) return false;
    this.tiles[z * GRID_SIZE + x].occupancy = 'track';
    this.rev += 1;
    return true;
  }

  /**
   * Clears a 'track' tile back to 'empty', bumping `revision` once. Returns
   * `true` iff the tile was a track tile; otherwise no mutation and `false`.
   */
  clearTrackTile(x: number, z: number): boolean {
    if (!this.isInBounds(x, z)) return false;
    const tile = this.tiles[z * GRID_SIZE + x];
    if (tile.occupancy !== 'track') return false;
    tile.occupancy = 'empty';
    this.rev += 1;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Milestone 4 — RideMap: ride entrance/exit booths
  // ---------------------------------------------------------------------------

  /** True iff both booths can be placed for `rideId` per the M4 placement rules. */
  canPlaceRideEntranceExit(
    rideId: number,
    entrancePos: GridPos,
    entranceRotation: BuildRotation,
    exitPos: GridPos,
    exitRotation: BuildRotation,
  ): boolean {
    if (!Number.isInteger(rideId) || rideId <= 0) return false;
    if (this.findRideEntranceExit(rideId) !== null) return false;
    // Geometry, dry/occupancy, walkable access and connectivity share the
    // placement diagnostics implementation so preview and commit cannot drift.
    return (
      checkBoothPlacement(this, exitPos, exitRotation, {
        pos: entrancePos,
        rotation: entranceRotation,
      }).reason === null
    );
  }

  /**
   * Atomically places both booths for `rideId`; returns the frozen pair or
   * `null` with no mutation/revision bump on failure.
   */
  placeRideEntranceExit(
    rideId: number,
    entrancePos: GridPos,
    entranceRotation: BuildRotation,
    exitPos: GridPos,
    exitRotation: BuildRotation,
  ): RideEntranceExit | null {
    if (!this.canPlaceRideEntranceExit(rideId, entrancePos, entranceRotation, exitPos, exitRotation)) {
      return null;
    }
    const entranceAccess = serviceTileFor(entrancePos.x, entrancePos.z, entranceRotation)!;
    const exitAccess = serviceTileFor(exitPos.x, exitPos.z, exitRotation)!;

    this.tiles[entrancePos.z * GRID_SIZE + entrancePos.x].occupancy = 'ride-entrance';
    this.tiles[exitPos.z * GRID_SIZE + exitPos.x].occupancy = 'ride-exit';

    const entrance: RideBooth = Object.freeze({
      kind: 'entrance',
      pos: Object.freeze({ x: entrancePos.x, z: entrancePos.z }),
      rotation: entranceRotation,
      accessTile: Object.freeze({ x: entranceAccess.x, z: entranceAccess.z }),
    });
    const exit: RideBooth = Object.freeze({
      kind: 'exit',
      pos: Object.freeze({ x: exitPos.x, z: exitPos.z }),
      rotation: exitRotation,
      accessTile: Object.freeze({ x: exitAccess.x, z: exitAccess.z }),
    });

    const entity: RideEntranceExit = Object.freeze({
      id: this.nextRideEntranceExitId++,
      rideId,
      entrance,
      exit,
      entranceAccess: Object.freeze({ x: entranceAccess.x, z: entranceAccess.z }),
      exitAccess: Object.freeze({ x: exitAccess.x, z: exitAccess.z }),
    });
    this.rideEntranceExits.push(entity);
    this.rev += 1;
    return entity;
  }

  /** Clears the booth pair for `rideId` back to empty tiles (bumps revision once). */
  clearRideEntranceExit(rideId: number): boolean {
    if (!Number.isInteger(rideId) || rideId <= 0) return false;
    const index = this.rideEntranceExits.findIndex((entity) => entity.rideId === rideId);
    if (index < 0) return false;
    const entity = this.rideEntranceExits[index];
    const entranceTile = this.tileAt(entity.entrance.pos.x, entity.entrance.pos.z);
    const exitTile = this.tileAt(entity.exit.pos.x, entity.exit.pos.z);
    if (entranceTile !== undefined) entranceTile.occupancy = 'empty';
    if (exitTile !== undefined) exitTile.occupancy = 'empty';
    this.rideEntranceExits.splice(index, 1);
    this.rev += 1;
    return true;
  }

  /** Booth pair for `rideId`, or `null` when none / out of range. */
  getRideEntranceExit(rideId: number): RideEntranceExit | null {
    if (!Number.isInteger(rideId) || rideId <= 0) return null;
    return this.findRideEntranceExit(rideId);
  }

  /** All booth pairs in creation order (live read-only view). */
  getRideEntranceExits(): readonly RideEntranceExit[] {
    return this.rideEntranceExits;
  }

  private findRideEntranceExit(rideId: number): RideEntranceExit | null {
    for (const entity of this.rideEntranceExits) {
      if (entity.rideId === rideId) return entity;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Milestone 5 — ParkExpansionMap: reservations, scenery & boost
  // ---------------------------------------------------------------------------

  /** True iff every tile is a unique integer in-bounds empty dry tile. */
  canReserveTiles(tiles: readonly GridPos[]): boolean {
    if (!Array.isArray(tiles) || tiles.length === 0) return false;
    const seen = new Set<number>();
    for (const pos of tiles) {
      if (!isGridPos(pos)) return false;
      if (!this.isInBounds(pos.x, pos.z)) return false;
      const index = pos.z * GRID_SIZE + pos.x;
      if (seen.has(index)) return false;
      seen.add(index);
      const tile = this.tiles[index];
      if (tile.occupancy !== 'empty' || tile.surface === 'water') return false;
    }
    return true;
  }

  /** Atomically reserves tiles for (kind, ownerId); bumps revision once. */
  reserveTiles(kind: ReservationKind, ownerId: number, tiles: readonly GridPos[]): boolean {
    if (!isReservationKind(kind)) return false;
    if (!Number.isInteger(ownerId) || ownerId <= 0) return false;
    if (!this.canReserveTiles(tiles)) return false;

    const key = reservationKey(kind, ownerId);
    let list = this.reservationLists.get(key);
    if (list === undefined) {
      list = [];
      this.reservationLists.set(key, list);
    }

    for (const pos of tiles) {
      const x = pos.x;
      const z = pos.z;
      const index = z * GRID_SIZE + x;
      const reservation: TileReservation = Object.freeze({
        kind,
        ownerId,
        pos: Object.freeze({ x, z }),
      });
      this.tiles[index].occupancy = kind;
      this.reservationByTile.set(index, reservation);
      list.push(reservation);
    }
    this.rev += 1;
    return true;
  }

  /** Releases every tile owned by (kind, ownerId); bumps revision once iff any released. */
  releaseTiles(kind: ReservationKind, ownerId: number): boolean {
    if (!isReservationKind(kind)) return false;
    if (!Number.isInteger(ownerId) || ownerId <= 0) return false;
    const key = reservationKey(kind, ownerId);
    const list = this.reservationLists.get(key);
    if (list === undefined || list.length === 0) return false;

    for (const reservation of list) {
      const index = reservation.pos.z * GRID_SIZE + reservation.pos.x;
      const current = this.reservationByTile.get(index);
      if (current !== undefined && current.kind === kind && current.ownerId === ownerId) {
        const tile = this.tiles[index];
        if (tile.occupancy === kind) tile.occupancy = 'empty';
        this.reservationByTile.delete(index);
      }
    }
    this.reservationLists.delete(key);
    this.rev += 1;
    return true;
  }

  /** Owned tiles for (kind, ownerId) in reservation order (read-only). */
  getReservedTiles(kind: ReservationKind, ownerId: number): readonly GridPos[] {
    if (!isReservationKind(kind)) return Object.freeze([]);
    const list = this.reservationLists.get(reservationKey(kind, ownerId));
    if (list === undefined) return Object.freeze([]);
    return Object.freeze(list.map((r) => Object.freeze({ x: r.pos.x, z: r.pos.z })));
  }

  /** Current reservation of tile (x, z), or null. */
  getReservationAt(x: number, z: number): TileReservation | null {
    if (!this.isInBounds(x, z)) return null;
    return this.reservationByTile.get(z * GRID_SIZE + x) ?? null;
  }

  /** True iff a scenery item can be placed at (x, z) facing `rotation`. */
  canPlaceScenery(x: number, z: number, type: SceneryType, rotation: BuildRotation): boolean {
    if (!this.isInBounds(x, z)) return false;
    if (!isSceneryType(type) || !isBuildRotation(rotation)) return false;
    const tile = this.tiles[z * GRID_SIZE + x];
    if (tile.occupancy !== 'empty' || tile.surface === 'water') return false;

    if (type === 'bench') {
      const service = serviceTileFor(x, z, rotation);
      if (service === null || !this.isInBounds(service.x, service.z)) return false;
      if (!this.isWalkable(service.x, service.z)) return false;
      if (!this.isConnectedToEntrance(service.x, service.z)) return false;
    }
    return true;
  }

  /** Places scenery, bumps revision once; returns entity or null with no mutation. */
  placeScenery(
    x: number,
    z: number,
    type: SceneryType,
    rotation: BuildRotation,
  ): SceneryEntity | null {
    if (!this.canPlaceScenery(x, z, type, rotation)) return null;
    const id = this.nextSceneryId;
    const service = type === 'bench' ? serviceTileFor(x, z, rotation) : null;
    if (!this.reserveTiles('scenery', id, [{ x, z }])) return null;
    this.nextSceneryId += 1;

    const entity: SceneryEntity = Object.freeze({
      id,
      type,
      pos: Object.freeze({ x, z }),
      rotation,
      serviceTile: service === null ? null : Object.freeze({ x: service.x, z: service.z }),
      excitementBonus: SCENERY_EXCITEMENT_BONUS_PER_ITEM,
    });
    const index = z * GRID_SIZE + x;
    this.scenery.push(entity);
    this.sceneryByTile.set(index, entity);
    this.sceneryById.set(id, entity);
    return entity;
  }

  /** Removes scenery by id and frees its tile (bumps revision once iff removed). */
  clearScenery(id: number): boolean {
    if (!Number.isInteger(id)) return false;
    const entity = this.sceneryById.get(id);
    if (entity === undefined) return false;
    this.sceneryById.delete(id);
    this.sceneryByTile.delete(entity.pos.z * GRID_SIZE + entity.pos.x);
    const listIndex = this.scenery.indexOf(entity);
    if (listIndex >= 0) this.scenery.splice(listIndex, 1);
    this.releaseTiles('scenery', id);
    return true;
  }

  /** All placed scenery in creation order (ascending id), live read-only view. */
  getScenery(): readonly SceneryEntity[] {
    return this.scenery;
  }

  /** Scenery occupying tile (x, z), or null. */
  getSceneryAt(x: number, z: number): SceneryEntity | null {
    if (!this.isInBounds(x, z)) return null;
    return this.sceneryByTile.get(z * GRID_SIZE + x) ?? null;
  }

  /** Scenery with the given id, or null. */
  getSceneryById(id: number): SceneryEntity | null {
    if (!Number.isInteger(id)) return null;
    return this.sceneryById.get(id) ?? null;
  }

  /** Aggregate counts snapshot. */
  getSceneryStats(): SceneryStats {
    const counts: Record<SceneryType, number> = {
      tree_pine: 0,
      tree_oak: 0,
      fountain: 0,
      bench: 0,
      lamp: 0,
    };
    for (const entity of this.scenery) counts[entity.type] += 1;
    return Object.freeze({
      total: this.scenery.length,
      counts: Object.freeze(counts),
    });
  }

  /**
   * Exact scenery excitement boost for a set of anchor tile coordinates:
   * unique scenery ids within SCENERY_EXCITEMENT_RADIUS of any anchor tile,
   * times 0.1, capped at 1.0 and rounded to 2 decimals.
   */
  getSceneryExcitementBoost(tiles: readonly GridPos[]): number {
    if (!Array.isArray(tiles) || tiles.length === 0 || this.scenery.length === 0) return 0;
    const matched = new Set<number>();
    for (const anchor of tiles) {
      if (anchor === null || typeof anchor !== 'object') continue;
      if (typeof anchor.x !== 'number' || typeof anchor.z !== 'number') continue;
      if (!Number.isFinite(anchor.x) || !Number.isFinite(anchor.z)) continue;
      for (const entity of this.scenery) {
        if (matched.has(entity.id)) continue;
        const dx = entity.pos.x - anchor.x;
        const dz = entity.pos.z - anchor.z;
        if (Math.hypot(dx, dz) <= SCENERY_EXCITEMENT_RADIUS) matched.add(entity.id);
      }
    }
    const raw = matched.size * SCENERY_EXCITEMENT_BONUS_PER_ITEM;
    const rounded = round2(raw);
    return rounded > SCENERY_EXCITEMENT_BONUS_MAX ? SCENERY_EXCITEMENT_BONUS_MAX : rounded;
  }

  // ---------------------------------------------------------------------------
  // Milestone 7 — scenario terrain reset & snapshot save/load
  // ---------------------------------------------------------------------------

  /**
   * Atomically replaces the entire map with a fresh park on the given 33×33
   * corner lattice: validates length / integer levels / slope; on failure
   * returns false with NO mutation. On success clears every path/stall/booth/
   * scenery/reservation/track occupancy, resets next ids to 1, writes heights,
   * re-derives surfaces, re-seeds the entrance (no extra revision bump) and
   * bumps `revision` by exactly 1.
   */
  applyScenarioTerrain(cornerHeights: readonly number[]): boolean {
    const validated = validateCornerLattice(cornerHeights);
    if (validated === null) return false;

    this.heights.set(validated);
    this.clearMapObjects();
    for (let z = 0; z < GRID_SIZE; z++) {
      for (let x = 0; x < GRID_SIZE; x++) {
        const tile = this.tiles[z * GRID_SIZE + x];
        tile.corners = this.cornersOf(x, z);
        tile.occupancy = 'empty';
      }
    }
    this.reclassifySurfaces();
    this.seedEntrance();
    this.rev += 1;
    return true;
  }

  /** Plain independent snapshot of terrain + map-owned objects. */
  exportWorldSnapshot(): WorldMapSnapshot {
    const paths: GridPos[] = [];
    const elevatedPaths: Array<{ x: number; z: number; elevation: number }> = [];
    for (let z = 0; z < GRID_SIZE; z++) {
      for (let x = 0; x < GRID_SIZE; x++) {
        const index = z * GRID_SIZE + x;
        if (this.tiles[index].occupancy === 'path') {
          paths.push({ x, z });
          const elevation = this.getPathElevation(x, z);
          const ground = this.getGroundPathElevation(x, z);
          if (elevation !== null && ground !== null && elevation > ground) {
            elevatedPaths.push({ x, z, elevation });
          }
        }
      }
    }
    const stalls = this.stalls.map((stall) => ({
      id: stall.id,
      type: stall.type,
      x: stall.pos.x,
      z: stall.pos.z,
      rotation: stall.rotation,
    }));
    const rideBooths = this.rideEntranceExits.map((pair) => ({
      id: pair.id,
      rideId: pair.rideId,
      entranceX: pair.entrance.pos.x,
      entranceZ: pair.entrance.pos.z,
      entranceRotation: pair.entrance.rotation,
      exitX: pair.exit.pos.x,
      exitZ: pair.exit.pos.z,
      exitRotation: pair.exit.rotation,
    }));
    const scenery = this.scenery.map((item) => ({
      id: item.id,
      type: item.type,
      x: item.pos.x,
      z: item.pos.z,
      rotation: item.rotation,
    }));
    const base = {
      cornerHeights: Array.from(this.heights),
      paths,
      stalls,
      rideBooths,
      scenery,
      nextStallId: this.nextStallId,
      nextRideEntranceExitId: this.nextRideEntranceExitId,
      nextSceneryId: this.nextSceneryId,
    };
    return elevatedPaths.length > 0 ? { ...base, elevatedPaths } : base;
  }

  /**
   * Validates and atomically replaces all map state from a snapshot. Invalid
   * input returns false with no mutation. On success exact entity ids are
   * restored, all track/flat-ride occupancy is cleared, surfaces re-derived,
   * entrance re-seeded and `revision` bumped by exactly 1.
   */
  importWorldSnapshot(snapshot: WorldMapSnapshot): boolean {
    const issue = validateWorldSnapshot(snapshot);
    if (issue !== null) return false;
    const snap = snapshot as WorldMapSnapshot;

    this.heights.set(snap.cornerHeights);
    this.clearMapObjects();
    for (let z = 0; z < GRID_SIZE; z++) {
      for (let x = 0; x < GRID_SIZE; x++) {
        const tile = this.tiles[z * GRID_SIZE + x];
        tile.corners = this.cornersOf(x, z);
        tile.occupancy = 'empty';
      }
    }
    this.reclassifySurfaces();
    this.seedEntrance();

    for (const path of snap.paths) {
      const index = path.z * GRID_SIZE + path.x;
      this.tiles[index].occupancy = 'path';
      const ground = this.getGroundPathElevation(path.x, path.z);
      this.pathElevations[index] = ground === null ? 0 : ground;
    }
    if (snap.elevatedPaths !== undefined) {
      for (const elevated of snap.elevatedPaths) {
        const index = elevated.z * GRID_SIZE + elevated.x;
        this.pathElevations[index] = elevated.elevation;
      }
    }

    const sortedStalls = snap.stalls.slice().sort((a, b) => a.id - b.id);
    const sortedBooths = snap.rideBooths.slice().sort((a, b) => a.id - b.id);
    const sortedScenery = snap.scenery.slice().sort((a, b) => a.id - b.id);

    this.nextStallId = snap.nextStallId;
    for (const stall of sortedStalls) {
      const service = serviceTileFor(stall.x, stall.z, stall.rotation);
      if (service === null) return false;
      const entity: StallEntity = Object.freeze({
        id: stall.id,
        type: stall.type,
        pos: Object.freeze({ x: stall.x, z: stall.z }),
        rotation: stall.rotation,
        serviceTile: Object.freeze({ x: service.x, z: service.z }),
      });
      this.tiles[stall.z * GRID_SIZE + stall.x].occupancy = 'stall';
      this.stalls.push(entity);
      this.stallByTile.set(stall.z * GRID_SIZE + stall.x, entity);
    }

    this.nextRideEntranceExitId = snap.nextRideEntranceExitId;
    for (const pair of sortedBooths) {
      const entranceAccess = serviceTileFor(pair.entranceX, pair.entranceZ, pair.entranceRotation);
      const exitAccess = serviceTileFor(pair.exitX, pair.exitZ, pair.exitRotation);
      if (entranceAccess === null || exitAccess === null) return false;
      this.tiles[pair.entranceZ * GRID_SIZE + pair.entranceX].occupancy = 'ride-entrance';
      this.tiles[pair.exitZ * GRID_SIZE + pair.exitX].occupancy = 'ride-exit';
      const entrance: RideBooth = Object.freeze({
        kind: 'entrance',
        pos: Object.freeze({ x: pair.entranceX, z: pair.entranceZ }),
        rotation: pair.entranceRotation,
        accessTile: Object.freeze({ x: entranceAccess.x, z: entranceAccess.z }),
      });
      const exit: RideBooth = Object.freeze({
        kind: 'exit',
        pos: Object.freeze({ x: pair.exitX, z: pair.exitZ }),
        rotation: pair.exitRotation,
        accessTile: Object.freeze({ x: exitAccess.x, z: exitAccess.z }),
      });
      const entity: RideEntranceExit = Object.freeze({
        id: pair.id,
        rideId: pair.rideId,
        entrance,
        exit,
        entranceAccess: Object.freeze({ x: entranceAccess.x, z: entranceAccess.z }),
        exitAccess: Object.freeze({ x: exitAccess.x, z: exitAccess.z }),
      });
      this.rideEntranceExits.push(entity);
    }

    this.nextSceneryId = snap.nextSceneryId;
    for (const item of sortedScenery) {
      const service = item.type === 'bench' ? serviceTileFor(item.x, item.z, item.rotation) : null;
      this.addReservationNoBump('scenery', item.id, item.x, item.z);
      const entity: SceneryEntity = Object.freeze({
        id: item.id,
        type: item.type,
        pos: Object.freeze({ x: item.x, z: item.z }),
        rotation: item.rotation,
        serviceTile: service === null ? null : Object.freeze({ x: service.x, z: service.z }),
        excitementBonus: SCENERY_EXCITEMENT_BONUS_PER_ITEM,
      });
      this.scenery.push(entity);
      const index = item.z * GRID_SIZE + item.x;
      this.sceneryByTile.set(index, entity);
      this.sceneryById.set(item.id, entity);
    }

    this.rev += 1;
    return true;
  }

  /** Clears every map-owned object/reservation and resets next ids to 1 (no rev bump). */
  private clearMapObjects(): void {
    this.pathElevations.fill(-1);
    this.stalls.length = 0;
    this.stallByTile.clear();
    this.nextStallId = 1;
    this.rideEntranceExits.length = 0;
    this.nextRideEntranceExitId = 1;
    this.reservationByTile.clear();
    this.reservationLists.clear();
    this.scenery.length = 0;
    this.sceneryByTile.clear();
    this.sceneryById.clear();
    this.nextSceneryId = 1;
  }

  /** Records a reservation without bumping `revision` (used by snapshot import). */
  private addReservationNoBump(kind: ReservationKind, ownerId: number, x: number, z: number): void {
    const index = z * GRID_SIZE + x;
    const reservation: TileReservation = Object.freeze({
      kind,
      ownerId,
      pos: Object.freeze({ x, z }),
    });
    this.tiles[index].occupancy = kind;
    this.reservationByTile.set(index, reservation);
    const key = reservationKey(kind, ownerId);
    let list = this.reservationLists.get(key);
    if (list === undefined) {
      list = [];
      this.reservationLists.set(key, list);
    }
    list.push(reservation);
  }

  // ---------------------------------------------------------------------------
  // Internals — seeding
  // ---------------------------------------------------------------------------

  /**
   * Deterministically seeds the corner lattice: flat dry grassland at
   * BASE_ELEVATION with a compact three-level basin around
   * (BASIN_CENTER_X, BASIN_CENTER_Z).
   */
  private seedTerrain(): void {
    for (let cz = 0; cz < LATTICE; cz++) {
      for (let cx = 0; cx < LATTICE; cx++) {
        const dx = cx - BASIN_CENTER_X;
        const dz = cz - BASIN_CENTER_Z;
        const dist = Math.sqrt(dx * dx + dz * dz);

        let level: number;
        if (dist <= BASIN_BAND_DEEP) {
          level = 0;
        } else if (dist <= BASIN_BAND_MID) {
          level = 1;
        } else if (dist <= BASIN_BAND_SHORE) {
          level = WATER_LEVEL;
        } else {
          level = BASE_ELEVATION;
        }

        this.heights[cz * LATTICE + cx] = clampLevel(level);
      }
    }
  }

  /**
   * Builds the cached tile views for the seeded lattice and classifies their
   * initial surface materials with the deterministic waterline rule:
   *  - 'water' when ANY corner of the tile sits below WATER_LEVEL (i.e. the
   *    tile contains submerged terrain). A flat water-surface quad at
   *    WATER_LEVEL_Y over each such tile is therefore seamless: terrain above
   *    the water level simply pokes through it, and no dry tile ever dips
   *    below the water surface outside the water coverage;
   *  - 'sand'  for dry tiles in the 8-neighbourhood of a water tile (shore);
   *  - 'grass' everywhere else.
   *
   * Occupancy starts as 'empty' for every tile; `seedEntrance()` then marks
   * the fixed park entrance tile as occupied.
   */
  private buildTiles(): void {
    for (let z = 0; z < GRID_SIZE; z++) {
      for (let x = 0; x < GRID_SIZE; x++) {
        const tile: Tile = {
          x,
          z,
          corners: this.cornersOf(x, z),
          surface: 'grass',
          occupancy: 'empty',
        };
        this.tiles.push(tile);
      }
    }
    this.reclassifySurfaces();
  }

  /**
   * Marks the fixed north-edge entrance tile occupied. This happens once at
   * construction before any edits and does not bump the revision (starts at 0).
   */
  private seedEntrance(): void {
    const tile = this.tileAt(PARK_ENTRANCE.x, PARK_ENTRANCE.z);
    if (tile !== undefined) tile.occupancy = 'entrance';
  }

  /**
   * Re-derives `surface` for every UNOCCUPIED tile from the current corner
   * lattice and water mask:
   *   water  → any corner below WATER_LEVEL
   *   sand   → otherwise, any of the 8 neighbouring tiles is water
   *   grass  → otherwise
   *
   * Occupied tiles keep their existing surface untouched, preserving valid
   * path/stall placements.
   */
  private reclassifySurfaces(): void {
    const waterMask = new Uint8Array(TILE_COUNT);
    for (let i = 0; i < TILE_COUNT; i++) {
      const c = this.tiles[i].corners;
      const lowestCorner = Math.min(c[0], c[1], c[2], c[3]);
      if (lowestCorner < WATER_LEVEL) waterMask[i] = 1;
    }

    for (let z = 0; z < GRID_SIZE; z++) {
      for (let x = 0; x < GRID_SIZE; x++) {
        const index = z * GRID_SIZE + x;
        const tile = this.tiles[index];
        if (tile.occupancy !== 'empty') continue;
        if (waterMask[index] === 1) {
          tile.surface = 'water';
        } else if (this.touchesWater(x, z, waterMask)) {
          tile.surface = 'sand';
        } else {
          tile.surface = 'grass';
        }
      }
    }
  }

  /** True when any of the 8 neighbouring tiles of (x, z) is flagged as water. */
  private touchesWater(x: number, z: number, waterMask: Uint8Array): boolean {
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dz === 0) continue;
        const nx = x + dx;
        const nz = z + dz;
        if (nx < 0 || nx >= GRID_SIZE || nz < 0 || nz >= GRID_SIZE) continue;
        if (waterMask[nz * GRID_SIZE + nx]) return true;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Internals — lattice access & propagation
  // ---------------------------------------------------------------------------

  private isCornerInBounds(cornerX: number, cornerZ: number): boolean {
    return (
      Number.isInteger(cornerX) &&
      Number.isInteger(cornerZ) &&
      cornerX >= 0 &&
      cornerX <= this.width &&
      cornerZ >= 0 &&
      cornerZ <= this.height
    );
  }

  /** The four lattice corners of tile (x, z) in NW, NE, SE, SW order. */
  private tileCornerSeeds(x: number, z: number): CornerSeed[] {
    return [
      [x, z], // NW
      [x + 1, z], // NE
      [x + 1, z + 1], // SE
      [x, z + 1], // SW
    ];
  }

  /** Corners tuple [NW, NE, SE, SW] for tile (x, z) read from the lattice. */
  private cornersOf(x: number, z: number): [number, number, number, number] {
    const nx = x + 1;
    const nz = z + 1;
    return [
      this.heights[z * LATTICE + x], // NW
      this.heights[z * LATTICE + nx], // NE
      this.heights[nz * LATTICE + nx], // SE
      this.heights[nz * LATTICE + x], // SW
    ];
  }

  /**
   * Applies `delta` (+1 or -1) to every seed corner and propagates purely
   * vertical constraints (MAX_SLOPE_DELTA = 1) to the 4-neighbourhood.
   *
   * Raising only ever raises (a lower neighbour is lifted to `value - 1`);
   * lowering only ever lowers (a higher neighbour is dropped to `value + 1`).
   * Because the pre-edit lattice already satisfies the slope invariant, every
   * point touched by the relaxation moves by at most one level, so the work
   * queue terminates and the result is the unique minimal fixpoint.
   *
   * The relaxation runs on a scratch copy: if any seed is out of bounds or
   * would leave [MIN_ELEVATION, MAX_ELEVATION], or if no corner would change,
   * the method returns `false` and the map is left completely untouched.
   */
  private applyCornerDelta(seeds: readonly CornerSeed[], delta: 1 | -1): boolean {
    const plan = this.planCornerDelta(seeds, delta);
    if (plan.status !== 'ok') return false;
    this.commitCornerPlan(plan.work, plan.changed);
    return true;
  }

  /**
   * Pure scratch-corner validation + slope propagation shared by every
   * terrain edit (tile/corner tools and multi-tile brushes). Performs the
   * exact all-or-nothing seed checks, maximal ±1 relaxation and occupied
   * support-corner check on a scratch copy without touching the live map.
   */
  private planCornerDelta(seeds: readonly CornerSeed[], delta: 1 | -1): CornerPlan {
    if (seeds.length === 0) return { status: 'noop' };

    // 1. Validate every seed up front (atomic all-or-nothing semantics).
    for (const [cx, cz] of seeds) {
      if (!this.isCornerInBounds(cx, cz)) return { status: 'invalid-seed' };
      const next = this.heights[cz * LATTICE + cx] + delta;
      if (next < MIN_ELEVATION || next > MAX_ELEVATION) return { status: 'height-limit' };
    }

    // 2. Relax the slope constraint on a scratch copy.
    const work = this.heights.slice();
    const queue: number[] = [];

    for (const [cx, cz] of seeds) {
      const index = cz * LATTICE + cx;
      const next = this.heights[index] + delta;
      if (work[index] !== next) {
        work[index] = next;
        queue.push(index);
      }
    }

    for (let head = 0; head < queue.length; head++) {
      const index = queue[head];
      const value = work[index];
      const cx = index % LATTICE;
      const cz = (index - cx) / LATTICE;

      if (cx > 0) this.relaxNeighbor(work, queue, index - 1, value, delta);
      if (cx < LATTICE_MAX) this.relaxNeighbor(work, queue, index + 1, value, delta);
      if (cz > 0) this.relaxNeighbor(work, queue, index - LATTICE, value, delta);
      if (cz < LATTICE_MAX) this.relaxNeighbor(work, queue, index + LATTICE, value, delta);
    }

    // 3. Collect the changed lattice points; report a no-op as `noop`.
    const changed: number[] = [];
    for (let i = 0; i < work.length; i++) {
      if (work[i] !== this.heights[i]) changed.push(i);
    }
    if (changed.length === 0) return { status: 'noop' };

    // 4. Occupied-corner protection: refuse atomically if ANY changed corner
    //    (including slope-propagation changes) supports an occupied tile.
    for (const index of changed) {
      const cx = index % LATTICE;
      const cz = (index - cx) / LATTICE;
      if (this.isCornerOccupied(cx, cz)) return { status: 'occupied' };
    }

    return { status: 'ok', work, changed };
  }

  /**
   * Shared dry-run validation for multi-tile brushes; `applyTerrainBrush`
   * commits the returned scratch plan and `getTerrainBrushBlock` reports its
   * block reason, guaranteeing preview and commit cannot drift.
   */
  private planTerrainBrush(
    x: number,
    z: number,
    size: TerrainBrushSize,
    mode: ToolMode,
  ): BrushPlan {
    if (mode !== 'raise' && mode !== 'lower') return { block: 'invalid-brush' };
    if (size !== 1 && size !== 2 && size !== 3) return { block: 'invalid-brush' };
    if (
      typeof x !== 'number' ||
      typeof z !== 'number' ||
      !Number.isInteger(x) ||
      !Number.isInteger(z)
    ) {
      return { block: 'invalid-brush' };
    }
    if (x < 0 || x >= this.width || z < 0 || z >= this.height) {
      return { block: 'outside-park' };
    }
    const footprint = this.getTerrainBrushTiles(x, z, size);
    if (footprint.length === 0) return { block: 'outside-park' };

    const plan = this.planCornerDelta(
      this.brushCornerSeeds(footprint),
      mode === 'raise' ? 1 : -1,
    );
    switch (plan.status) {
      case 'ok':
        return { block: null, ...plan };
      case 'height-limit':
        return { block: 'height-limit' };
      case 'occupied':
        return { block: 'occupied' };
      case 'invalid-seed':
      case 'noop':
      default:
        return { block: 'invalid-brush' };
    }
  }

  /** Unique lattice corner seeds of a clipped brush footprint (row-major). */
  private brushCornerSeeds(footprint: readonly GridPos[]): CornerSeed[] {
    const seen = new Set<number>();
    const seeds: CornerSeed[] = [];
    for (const tile of footprint) {
      for (const [cx, cz] of this.tileCornerSeeds(tile.x, tile.z)) {
        const key = cz * LATTICE + cx;
        if (seen.has(key)) continue;
        seen.add(key);
        seeds.push([cx, cz]);
      }
    }
    return seeds;
  }

  /**
   * Commit a planned scratch-corner change atomically: mirror into tile views,
   * re-derive surfaces and bump the revision once.
   */
  private commitCornerPlan(work: Int8Array, changed: readonly number[]): void {
    this.heights.set(work);
    for (const index of changed) {
      const cx = index % LATTICE;
      const cz = (index - cx) / LATTICE;
      this.syncTileCorner(cx, cz, work[index]);
    }
    this.reclassifySurfaces();
    this.rev += 1;
  }

  /**
   * One relaxation step for a neighbour of a changed lattice point.
   *
   * For a raise (delta = +1) the neighbour must satisfy `h >= value - 1`.
   * For a lower (delta = -1) the neighbour must satisfy `h <= value + 1`.
   */
  private relaxNeighbor(
    work: Int8Array,
    queue: number[],
    neighborIndex: number,
    value: number,
    delta: 1 | -1,
  ): void {
    const required = value - delta; // raise → value - 1, lower → value + 1
    if (delta === 1) {
      if (work[neighborIndex] < required) {
        work[neighborIndex] = clampLevel(required);
        queue.push(neighborIndex);
      }
    } else if (work[neighborIndex] > required) {
      work[neighborIndex] = clampLevel(required);
      queue.push(neighborIndex);
    }
  }

  /**
   * Mirrors a lattice height into the (up to four) cached tile views that
   * share that corner, keeping the NW/NE/SE/SW mapping consistent:
   *   lattice (cx, cz) is NW of tile (cx, cz),       NE of tile (cx-1, cz),
   *                     SE of tile (cx-1, cz-1),     SW of tile (cx, cz-1).
   */
  private syncTileCorner(cornerX: number, cornerZ: number, level: number): void {
    const nw = this.tileAt(cornerX, cornerZ);
    if (nw !== undefined) nw.corners[0] = level;

    const ne = this.tileAt(cornerX - 1, cornerZ);
    if (ne !== undefined) ne.corners[1] = level;

    const se = this.tileAt(cornerX - 1, cornerZ - 1);
    if (se !== undefined) se.corners[2] = level;

    const sw = this.tileAt(cornerX, cornerZ - 1);
    if (sw !== undefined) sw.corners[3] = level;
  }

  private tileAt(x: number, z: number): Tile | undefined {
    if (x < 0 || x >= GRID_SIZE || z < 0 || z >= GRID_SIZE) return undefined;
    return this.tiles[z * GRID_SIZE + x];
  }

  /**
   * True when a terrain edit changing lattice corner (cornerX, cornerZ) would
   * alter an occupied tile's support terrain. A lattice corner is shared by
   * up to four tiles (NW/NE/SE/SW), so protect any non-empty one.
   */
  private isCornerOccupied(cornerX: number, cornerZ: number): boolean {
    const touching = [
      this.tileAt(cornerX, cornerZ), // NW
      this.tileAt(cornerX - 1, cornerZ), // NE
      this.tileAt(cornerX - 1, cornerZ - 1), // SE
      this.tileAt(cornerX, cornerZ - 1), // SW
    ];
    for (const tile of touching) {
      if (tile !== undefined && tile.occupancy !== 'empty') return true;
    }
    return false;
  }

  /**
   * Ramp-aware 4-neighbour BFS over walkable nodes from the fixed entrance to
   * (goalX, goalZ). Edges require |Δelevation| <= PATH_RAMP_STEP so elevated
   * decks/ramps connect and >1-level gaps do not.
   */
  private isConnectedToEntrance(goalX: number, goalZ: number): boolean {
    if (!this.isWalkable(goalX, goalZ)) return false;
    const startX = PARK_ENTRANCE.x;
    const startZ = PARK_ENTRANCE.z;
    if (!this.isWalkable(startX, startZ)) return false;
    if (startX === goalX && startZ === goalZ) return true;

    const startElevation = this.getPathElevation(startX, startZ);
    if (startElevation === null) return false;

    const visited = new Uint8Array(TILE_COUNT);
    const queue = new Int32Array(TILE_COUNT);
    let head = 0;
    let tail = 0;
    const startIndex = startZ * GRID_SIZE + startX;
    visited[startIndex] = 1;
    queue[tail++] = startIndex;

    while (head < tail) {
      const index = queue[head++];
      const x = index % GRID_SIZE;
      const z = (index - x) / GRID_SIZE;
      const elevation = this.getPathElevation(x, z);
      if (elevation === null) continue;

      const neighbors: Array<readonly [number, number]> = [
        [x, z - 1],
        [x + 1, z],
        [x, z + 1],
        [x - 1, z],
      ];
      for (const [nx, nz] of neighbors) {
        if (nx < 0 || nx >= GRID_SIZE || nz < 0 || nz >= GRID_SIZE) continue;
        const next = nz * GRID_SIZE + nx;
        if (visited[next] === 1) continue;
        if (!this.isWalkable(nx, nz)) continue;
        const nextElevation = this.getPathElevation(nx, nz);
        if (nextElevation === null) continue;
        if (Math.abs(nextElevation - elevation) > PATH_RAMP_STEP) continue;
        if (nx === goalX && nz === goalZ) return true;
        visited[next] = 1;
        queue[tail++] = next;
      }
    }
    return false;
  }
}

// -----------------------------------------------------------------------------
// Small numeric helpers
// -----------------------------------------------------------------------------

/** Clamps an elevation level into the legal [MIN_ELEVATION, MAX_ELEVATION] band. */
function clampLevel(level: number): number {
  if (level < MIN_ELEVATION) return MIN_ELEVATION;
  if (level > MAX_ELEVATION) return MAX_ELEVATION;
  return level;
}

/**
 * Truncates toward -inf then clamps to [min, max]; non-finite inputs collapse
 * to `min` so conversions always produce finite world coordinates.
 */
function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  const floored = Math.floor(value);
  if (floored < min) return min;
  if (floored > max) return max;
  return floored;
}

/** Runtime guard for a GridPos-shaped tile coordinate pair. */
function isGridPos(value: unknown): value is GridPos {
  if (value === null || typeof value !== 'object') return false;
  const pos = value as { x?: unknown; z?: unknown };
  return (
    typeof pos.x === 'number' &&
    typeof pos.z === 'number' &&
    Number.isInteger(pos.x) &&
    Number.isInteger(pos.z)
  );
}

/** Runtime guard for supported scenery kinds. */
function isSceneryType(value: unknown): value is SceneryType {
  return typeof value === 'string' && (SCENERY_TYPES as readonly string[]).includes(value);
}

/** Runtime guard for reservation kinds. */
function isReservationKind(value: unknown): value is ReservationKind {
  return value === 'flat-ride' || value === 'scenery';
}

/** Stable owner key for a reservation list. */
function reservationKey(kind: ReservationKind, ownerId: number): string {
  return `${kind}:${ownerId}`;
}

/** Deterministic half-up rounding to 2 decimal places. */
function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Runtime guard for the quarter-turn build rotations. */
function isBuildRotation(value: unknown): value is BuildRotation {
  return value === 0 || value === 90 || value === 180 || value === 270;
}

/**
 * Orthogonal neighbour tile in front of a stall at (x, z) facing `rotation`.
 *   0° → north (z - 1); 90° → east (x + 1);
 *   180° → south (z + 1); 270° → west (x - 1).
 */
function serviceTileFor(x: number, z: number, rotation: BuildRotation): GridPos | null {
  if (!isBuildRotation(rotation)) return null;
  return boothAccessTile({ x, z }, rotation);
}
