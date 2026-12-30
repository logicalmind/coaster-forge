/**
 * CoasterForge — Shared Contract (Milestone 1, T1.0; extended Milestone 2, T2.0)
 * =============================================================================
 * Single source of truth for the data shapes and method signatures shared by
 * the three worker lanes (AGENTS.md §2). Pure TypeScript: this module MUST NOT
 * import `three`, `document`, `window`, `src/render/**` or `src/ui/**`.
 *
 * This file declares TYPES, INTERFACES and a handful of literal contract
 * constants only — no classes, functions or runtime behaviour.
 *
 * Milestone 2 additions are additive and backward-compatible: the M1 `ToolMode`,
 * `ParkState` and `WorldMap` interfaces keep their existing signatures so the
 * M1 WorldMap/HUD/main implementations continue to compile unchanged. The M2
 * surface lives on the extended `ParkMap` interface, the superset
 * `BuildToolMode`/`BuildRotation` build-tool contract and the `GuestManager`
 * (plus read-only `GuestView`) guest contract. Concrete behaviour and tests for
 * these additions land in T2.1.
 *
 * -----------------------------------------------------------------------------
 * COORDINATE SYSTEMS (docs/SPEC.md §1)
 * -----------------------------------------------------------------------------
 * 1. Tile ("grid") coordinates — integer `(x, z)`:
 *      x ∈ [0, 31]  →  world +X   (east)
 *      z ∈ [0, 31]  →  world +Z   (south / toward viewer)
 *      Tile (x, z) covers the world square [x, x + 1) × [z, z + 1); its centre
 *      is at world (x + 0.5, y, z + 0.5).
 *
 * 2. Corner-lattice coordinates — integer `(cx, cz)`:
 *      cx ∈ [0, 32], cz ∈ [0, 32]  (33 × 33 shared lattice points)
 *      Lattice point (cx, cz) sits at world (cx, elevation * 0.5, cz).
 *      Corner heights are SHARED between the up-to-four tiles that touch the
 *      corner, so terrain is always a continuous height field (no cracks).
 *
 *      Tile (x, z).corners is a fixed 4-tuple in compass order:
 *        index 0 = NW = lattice (x,     z)      ( -Z )
 *        index 1 = NE = lattice (x + 1, z)      ( +X -Z )
 *        index 2 = SE = lattice (x + 1, z + 1)  ( +X +Z )
 *        index 3 = SW = lattice (x,     z + 1)  ( +Z )
 *
 * 3. World coordinates — floating point `(x, y, z)` in diorama units:
 *      1 tile edge = 1.0 world unit;  y = elevation * 0.5.
 *      Elevation levels are integers 0..12; water surface sits at elevation 2
 *      (y = 1.0); east = +X, up = +Y, south = +Z.
 *
 * 4. Invariants enforced by `WorldMap`:
 *      - every corner height is an integer in [MIN_ELEVATION, MAX_ELEVATION];
 *      - any two lattice points adjacent along ±X or ±Z differ by at most
 *        MAX_SLOPE_DELTA (1 level), achieved by propagating edits to neighbours.
 *
 * -----------------------------------------------------------------------------
 * IMPLEMENTATION NOTE FOR T1.1+
 * -----------------------------------------------------------------------------
 * The interfaces below are named `WorldMap` and `EconomyManager`. Implementation
 * modules that want to export a class with the same name should alias the type
 * import, e.g.:
 *      import type { WorldMap as WorldMapContract } from '../types.ts';
 *      export class WorldMap implements WorldMapContract { ... }
 */

// -----------------------------------------------------------------------------
// World / economy constants (docs/SPEC.md §1, §4)
// -----------------------------------------------------------------------------

/** World size in tiles along both X and Z (32 × 32). */
export const GRID_SIZE = 32;

/** Largest valid tile index (31); tiles are indexed 0..MAX_TILE_INDEX. */
export const MAX_TILE_INDEX = GRID_SIZE - 1;

/** Width of the shared corner lattice in points per axis (33). */
export const CORNER_LATTICE_SIZE = GRID_SIZE + 1;

/** World units per tile edge (1.0). */
export const TILE_SIZE = 1.0;

/** Lowest elevation level a corner may hold. */
export const MIN_ELEVATION = 0;

/** Highest elevation level a corner may hold. */
export const MAX_ELEVATION = 12;

/** World units per elevation level (0.5). */
export const ELEVATION_UNIT = 0.5;

/** Elevation level of the water surface (2 → world y = 1.0). */
export const WATER_LEVEL = 2;

/** Water surface height in world units (1.0). */
export const WATER_LEVEL_Y = WATER_LEVEL * ELEVATION_UNIT;

/** Maximum permitted |Δheight| between two adjacent lattice corners (1 level). */
export const MAX_SLOPE_DELTA = 1;

/** Starting park cash in whole US dollars. */
export const STARTING_CASH = 10_000;

/** Cost in whole dollars for ONE successful terrain raise/lower edit. */
export const TERRAIN_EDIT_COST = 20;

// -----------------------------------------------------------------------------
// Terrain data
// -----------------------------------------------------------------------------

/** Ground material of a tile. */
export type SurfaceType = 'grass' | 'dirt' | 'water' | 'sand';

/**
 * What currently occupies a tile. Build tools (M2+) set `occupancy` without
 * changing the underlying `surface` or corner heights; terrain tools REFUSE
 * any edit that would change a corner of an occupied tile (see the WorldMap
 * edit rules below), so existing placements stay valid and dry. A* pathfinding
 * (M2) walks connected 'path' and 'entrance' tiles.
 */
export type OccupancyType = 'empty' | 'path' | 'stall' | 'entrance' | 'exit' | 'track';

/**
 * One terrain cell of the world map.
 *
 * `corners` holds elevation LEVELS (integers in [MIN_ELEVATION, MAX_ELEVATION])
 * in NW, NE, SE, SW order (see file header for lattice coordinates).
 *
 * Consumers in other lanes MUST treat tiles returned by `WorldMap` as
 * read-only views: mutating them directly would desynchronise the corner
 * lattice. All changes go through the `WorldMap` edit methods.
 */
export interface Tile {
  /** Integer tile column, 0..GRID_SIZE-1 (+X). */
  readonly x: number;
  /** Integer tile row, 0..GRID_SIZE-1 (+Z). */
  readonly z: number;
  /** Elevation levels of the four corners in NW, NE, SE, SW order. */
  corners: [number, number, number, number];
  /** Ground material of the tile. */
  surface: SurfaceType;
  /** Current occupant of the tile. */
  occupancy: OccupancyType;
}

/** Integer tile coordinates: x, z ∈ [0, GRID_SIZE - 1]. */
export interface TileCoord {
  readonly x: number;
  readonly z: number;
}

/**
 * Integer tile coordinates for M2 park entities (stall positions, service
 * tiles, guest tiles). Structurally identical to `TileCoord`:
 * x, z ∈ [0, GRID_SIZE - 1].
 */
export interface GridPos {
  readonly x: number;
  readonly z: number;
}

/** Integer corner-lattice coordinates: x, z ∈ [0, GRID_SIZE]. */
export interface CornerCoord {
  readonly x: number;
  readonly z: number;
}

/** World-space position in diorama units (1 tile = 1.0 unit, y = level * 0.5). */
export interface WorldPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

// -----------------------------------------------------------------------------
// Tools & simulation control
// -----------------------------------------------------------------------------

/** Active HUD tool. `inspect` never mutates terrain. */
export type ToolMode = 'inspect' | 'raise' | 'lower';

/** Simulation speed multiplier: 0 = paused, 1 = 1x, 3 = 3x. */
export type SimSpeed = 0 | 1 | 3;

/** Ordered tool-cycle / HUD button order for `SimSpeed`. */
export const SIM_SPEEDS: readonly SimSpeed[] = [0, 1, 3];

// -----------------------------------------------------------------------------
// Milestone 2 — build tools, rotation, costs and stalls (T2.0 contract)
// -----------------------------------------------------------------------------

/**
 * Quarter-turn build/facing rotation in degrees. Tile-space directions
 * (x east = +X, z south = +Z, so north = −Z):
 *   0°   → north (−Z)
 *   90°  → east  (+X)
 *   180° → south (+Z)
 *   270° → west  (−X)
 * i.e. clockwise when viewed from above. The R key cycles in the order of
 * `BUILD_ROTATIONS` (0 → 90 → 180 → 270 → 0).
 */
export type BuildRotation = 0 | 90 | 180 | 270;

/** Ordered rotation cycle for the R key / HUD orientation indicator. */
export const BUILD_ROTATIONS: readonly BuildRotation[] = [0, 90, 180, 270];

/** Kiosk/amenity kinds buildable in Milestone 2 (docs/TASKS.md T2.3). */
export type StallType = 'burger' | 'drinks' | 'restroom';

/** Buildable stall kinds in canonical HUD/test order. */
export const STALL_TYPES: readonly StallType[] = ['burger', 'drinks', 'restroom'];

/**
 * Active HUD/pointer tool from Milestone 2 onward. A backward-compatible
 * superset of the M1 `ToolMode`: the three terrain tools plus one tool per
 * buildable entity kind (`'path'` and each `StallType`). M1 consumers keep
 * using `ToolMode`; M2 HUD/main may widen to `BuildToolMode` without changing
 * the M1 `ToolMode` union.
 */
export type BuildToolMode = ToolMode | 'path' | StallType;

/** Ordered dock tool list for the M2 HUD (R rotates stalls; ignored by other tools). */
export const BUILD_TOOL_MODES: readonly BuildToolMode[] = [
  'inspect',
  'raise',
  'lower',
  'path',
  'burger',
  'drinks',
  'restroom',
];

/** Build cost in whole dollars for one footpath tile ($15). */
export const PATH_BUILD_COST = 15;

/** Build cost in whole dollars for one stall (Burger/Drinks/Restroom, $300 each). */
export const STALL_BUILD_COST = 300;

/** Build cost in whole dollars per stall kind (all $300 in Milestone 2). */
export const STALL_BUILD_COSTS: Readonly<Record<StallType, number>> = {
  burger: STALL_BUILD_COST,
  drinks: STALL_BUILD_COST,
  restroom: STALL_BUILD_COST,
};

/**
 * Build cost in whole dollars per build tool. `inspect` is free (0); terrain
 * tools charge `TERRAIN_EDIT_COST` only after a successful edit; `path` and
 * stall tools charge their placement cost only after a successful placement.
 * WorldMap/ParkMap never move money: the app loop checks affordability with
 * `EconomyManager.canAfford(cost)` first and calls `spend(cost, 'build', ...)`
 * only after the placement method reports success.
 */
export const BUILD_TOOL_COSTS: Readonly<Record<BuildToolMode, number>> = {
  inspect: 0,
  raise: TERRAIN_EDIT_COST,
  lower: TERRAIN_EDIT_COST,
  path: PATH_BUILD_COST,
  burger: STALL_BUILD_COSTS.burger,
  drinks: STALL_BUILD_COSTS.drinks,
  restroom: STALL_BUILD_COSTS.restroom,
};

/**
 * One placed stall. Footprint is exactly one tile (`pos`), which has
 * `occupancy === 'stall'`. `rotation` sets which orthogonal neighbour is the
 * walkable front `serviceTile` that guests stand on to buy from the stall:
 *   0° → (pos.x, pos.z - 1) north;  90° → (pos.x + 1, pos.z) east;
 *   180° → (pos.x, pos.z + 1) south; 270° → (pos.x - 1, pos.z) west.
 * `serviceTile` is guaranteed in-bounds and walkable (connected to the park
 * entrance) at placement time and remains so because occupied tiles cannot be
 * overwritten or terrain-edited. Consumers MUST treat stall entities as
 * immutable read-only records.
 */
export interface StallEntity {
  /** 1-based creation id, monotonic per ParkMap instance (placement order). */
  readonly id: number;
  /** Kiosk/amenity kind. */
  readonly type: StallType;
  /** Occupied 1×1 tile. */
  readonly pos: GridPos;
  /** Facing rotation (see BuildRotation); determines the service tile. */
  readonly rotation: BuildRotation;
  /** Walkable tile in front of the stall from which guests are served. */
  readonly serviceTile: GridPos;
}

// -----------------------------------------------------------------------------
// Park state snapshot (read-only view consumed by the HUD and render lane)
// -----------------------------------------------------------------------------

/**
 * Aggregate view of the park. The app loop (main.ts) assembles this each frame
 * from `WorldMap`, `EconomyManager` and the HUD tool/speed selection; the HUD
 * renders it and MUST NOT mutate simulation-owned sources of truth.
 */
export interface ParkState {
  /** Spendable cash in whole dollars (authoritative copy lives in EconomyManager). */
  cash: number;
  /** Guests currently in the park (0 during Milestone 1). */
  guests: number;
  /** Simulation speed: 0 paused, 1 or 3. */
  simSpeed: SimSpeed;
  /** Total simulated seconds elapsed while unpaused. */
  elapsedSeconds: number;
  /** Currently selected HUD tool. */
  toolMode: ToolMode;
}

/**
 * Milestone 2 HUD aggregate view: identical to `ParkState` but with the wider
 * `BuildToolMode` selection and the current stall build rotation. Kept
 * separate so the M1 `ParkState`/HudOverlay/main contract stays unchanged;
 * Lane 3 may migrate the M2 HUD to this shape in T2.3.
 */
export type BuildParkState = Omit<ParkState, 'toolMode'> & {
  toolMode: BuildToolMode;
  buildRotation: BuildRotation;
};

// -----------------------------------------------------------------------------
// WorldMap method contract
// -----------------------------------------------------------------------------

/**
 * Terrain storage and edit API for the 32 × 32 diorama.
 *
 * Coordinate conventions: see the file header.
 * - Tile reads take integer tile coordinates; they return `null` when out of
 *   bounds rather than throwing (pointer picking frequently lands off-map).
 * - Corner reads take integer lattice coordinates (0..GRID_SIZE inclusive) and
 *   likewise return `null` when out of bounds.
 * - Edit methods input-validate coordinates the same way and return `true`
 *   only when at least one corner height actually changed.
 * - Editing clamps to [MIN_ELEVATION, MAX_ELEVATION] and propagates to adjacent
 *   lattice corners so that MAX_SLOPE_DELTA holds everywhere. If the requested
 *   change cannot be applied without violating the invariants (e.g. raising a
 *   tile already touching MAX_ELEVATION), the map is left untouched and the
 *   method returns `false`.
 * - Surface reclassification at the waterline (M2 contract, implemented in
 *   T2.1): `surface` is DERIVED from the corner lattice, not an independent
 *   paint layer. After every successful terrain edit each unoccupied tile is
 *   classified by the same deterministic rule used for the seeded map:
 *     · 'water' when ANY corner is below WATER_LEVEL (2);
 *     · otherwise 'sand' when any of the 8 neighbouring tiles is 'water';
 *     · otherwise 'grass'.
 *   Thus an edited tile can be reclassified (e.g. 'grass' → 'water' when
 *   lowered below the waterline, or 'water' → 'grass'/'sand' when raised),
 *   and the sand shoreline tracks water edits. Build tools never change
 *   `surface`.
 * - Occupied tiles are protected (M2 contract, implemented in T2.1): a terrain
 *   edit is REFUSED atomically — returns `false`, leaves every corner height,
 *   every surface, occupancy and `revision` untouched — when ANY corner whose
 *   height would change (including corners changed by MAX_SLOPE_DELTA
 *   propagation) belongs to a tile whose `occupancy !== 'empty'` (path, stall,
 *   entrance, exit or track). Consequently occupied tiles cannot be
 *   reclassified at the waterline, submerged, or have their support terrain
 *   altered, preserving valid path/stall placements. Edits to unoccupied tiles
 *   far enough from occupied corners follow the normal rules above.
 * - WorldMap NEVER moves money; the caller checks affordability with
 *   `EconomyManager.canAfford(TERRAIN_EDIT_COST)` before an edit and calls
 *   `EconomyManager.spend(...)` after the edit returns `true`.
 */
export interface WorldMap {
  /** Number of tile columns along X (GRID_SIZE, 32). */
  readonly width: number;
  /** Number of tile rows along Z (GRID_SIZE, 32). */
  readonly height: number;
  /** Monotonic counter bumped on every terrain mutation; used by render caches. */
  readonly revision: number;

  // --- Tile reads ------------------------------------------------------------

  /** True when (x, z) are integers inside [0, width-1] × [0, height-1]. */
  isInBounds(x: number, z: number): boolean;

  /** Tile at integer tile coordinates, or `null` when out of bounds. */
  getTile(x: number, z: number): Tile | null;

  /**
   * All width × height tiles in row-major order (Z outer, X inner):
   * index = z * width + x.
   */
  getTiles(): readonly Tile[];

  // --- Corner-lattice reads --------------------------------------------------

  /**
   * Elevation level (integer 0..12) of lattice corner (cornerX, cornerZ),
   * or `null` when outside [0, width] × [0, height].
   */
  getCornerHeight(cornerX: number, cornerZ: number): number | null;

  /**
   * Flat row-major snapshot of the whole corner lattice (cornerZ outer,
   * cornerX inner): index = cornerZ * (width + 1) + cornerX. Length is
   * (width + 1) * (height + 1) (= 33 × 33 = 1089).
   */
  getCornerHeights(): readonly number[];

  /**
   * Mean elevation level of a tile's four corners (0..12, fractional),
   * or `null` when out of bounds.
   */
  getTileElevation(x: number, z: number): number | null;

  // --- Coordinate conversions ------------------------------------------------

  /**
   * World-space centre of tile (tileX, tileZ): x = tileX + 0.5, z = tileZ + 0.5,
   * y = elevation * ELEVATION_UNIT. When `elevation` is omitted the tile's mean
   * corner elevation is used. Out-of-bounds tile coordinates are clamped to the
   * nearest in-bounds tile.
   */
  tileToWorld(tileX: number, tileZ: number, elevation?: number): WorldPoint;

  /**
   * World-space position of lattice corner (cornerX, cornerZ): x = cornerX,
   * z = cornerZ, y = elevation * ELEVATION_UNIT (defaults to the corner's
   * current elevation level). Out-of-bounds lattice indices are clamped.
   */
  cornerToWorld(cornerX: number, cornerZ: number, elevation?: number): WorldPoint;

  /**
   * Tile containing world position (worldX, worldZ) (floor of world X/Z), or
   * `null` when the point lies outside the map footprint
   * ([0, GRID_SIZE) × [0, GRID_SIZE)).
   */
  worldToTile(worldX: number, worldZ: number): TileCoord | null;

  /** Converts a world Y height to elevation levels: worldY / ELEVATION_UNIT. */
  worldYToElevation(worldY: number): number;

  // --- Terrain edits ---------------------------------------------------------

  /** Raises every corner of tile (x, z) by one level (with propagation). */
  raiseTile(x: number, z: number): boolean;

  /** Lowers every corner of tile (x, z) by one level (with propagation). */
  lowerTile(x: number, z: number): boolean;

  /** Raises a single lattice corner by one level (with propagation). */
  raiseCorner(cornerX: number, cornerZ: number): boolean;

  /** Lowers a single lattice corner by one level (with propagation). */
  lowerCorner(cornerX: number, cornerZ: number): boolean;

  /**
   * Dispatches a HUD tool tap at tile (x, z):
   * 'raise' → raiseTile, 'lower' → lowerTile, 'inspect' → no-op (`false`).
   * Returns `true` iff the terrain changed.
   */
  applyTool(x: number, z: number, mode: ToolMode): boolean;
}

// -----------------------------------------------------------------------------
// Milestone 2 — ParkMap extension (guest service paths & stall placement)
// -----------------------------------------------------------------------------

/** Fixed park entrance tile on the north edge: (16, 0). */
export const PARK_ENTRANCE: Readonly<GridPos> = { x: 16, z: 0 };

/**
 * Milestone 2 extension of the `WorldMap` contract for footpaths, stalls and
 * the park entrance. It is declared as a SEPARATE extended interface so the M1
 * `WorldMap` class, HUD and main keep compiling unchanged; T2.1's concrete
 * `WorldMap` class implements this `ParkMap` contract (aliasing the type import
 * as usual).
 *
 * Shared mutation rules:
 * - Every successful terrain edit, path placement and stall placement bumps
 *   the inherited `revision` by exactly 1; refused/no-op calls never bump it.
 * - WorldMap/ParkMap never move money. The app loop checks affordability with
 *   `EconomyManager.canAfford(BUILD_TOOL_COSTS[mode])` before calling a
 *   placement/edit method and calls `EconomyManager.spend(...)` only after the
 *   method returns a success (`true` / non-null `StallEntity`).
 * - Read-only consumers (render/HUD) MUST only use read-only accessors
 *   (`getTile`, `getTiles`, `getCornerHeight`, `getTileElevation`, `getStalls`,
 *   `getStallAt`, `getEntrance`, the coordinate conversions and `revision`);
 *   they must never mutate returned tiles/entities or call placement/terrain
 *   methods. Mutators are owned by the Lane 3 app loop; Lane 1 simulation and
 *   Lane 2 render only read `ParkMap` state.
 *
 * Park entrance:
 * - Implementations seed tile (16, 0) (`PARK_ENTRANCE`) with
 *   `occupancy: 'entrance'` before any edits; it starts non-empty and can never
 *   be overwritten, removed or terrain-edited. `getEntrance()` returns a fresh
 *   `{ x: 16, z: 0 }` copy (callers may keep it read-only).
 *
 * Footpaths:
 * - `canPlacePath(x, z)` is true iff (x, z) is an integer in-bounds tile that
 *   is `occupancy === 'empty'` and dry (`surface !== 'water'`).
 * - `placePath(x, z)` on a placeable tile sets `occupancy = 'path'` (leaving
 *   `corners`, `surface` and corner heights untouched), bumps `revision` once
 *   and returns `true`; otherwise it makes no mutation and returns `false`.
 * - Paths may be placed disconnected; guests only traverse `'path'` and
 *   `'entrance'` tiles connected to the entrance via 4-neighbour adjacency.
 *
 * Stalls:
 * - A stall occupies exactly one tile and faces `rotation` (see BuildRotation):
 *   its front/service tile is the orthogonal neighbour in the facing direction.
 * - `canPlaceStall(x, z, type, rotation)` is true iff the stall tile is an
 *   integer in-bounds `'empty'` dry tile, the front tile is in bounds, is
 *   `'path'` or `'entrance'`, and is connected to the park entrance through
 *   connected 4-neighbour `'path'`/`'entrance'` tiles (a connected service
 *   path). This guarantees every placed stall is serviceable.
 * - `placeStall(x, z, type, rotation)` on a placeable tile sets the stall
 *   tile's `occupancy = 'stall'`, registers an immutable `StallEntity` with an
 *   ascending 1-based `id`, `pos` = (x, z), the given `type`/`rotation` and
 *   `serviceTile` = the computed front tile, bumps `revision` once and returns
 *   the entity. On failure it returns `null` with no mutation or revision bump.
 * - Build tools never overwrite non-empty tiles, and occupied tiles' corners
 *   are protected from terrain edits (see WorldMap rules), so placed paths,
 *   the entrance and stalls remain dry and connected (valid placements are
 *   preserved).
 */
export interface ParkMap extends WorldMap {
  /**
   * Monotonic counter bumped by 1 for every successful terrain edit, path
   * placement or stall placement; used by render caches. Starts at 0.
   */
  readonly revision: number;

  /** Fixed park entrance tile (always `PARK_ENTRANCE` = { x: 16, z: 0 }). */
  getEntrance(): GridPos;

  /**
   * True iff (x, z) is in bounds and its occupancy is walkable (`'path'` or
   * `'entrance'`). Walkability ignores connectivity; connected routes are
   * resolved from the entrance via 4-neighbour A* / BFS.
   */
  isWalkable(x: number, z: number): boolean;

  /** True iff (x, z) is an in-bounds, empty, dry tile that can take a path. */
  canPlacePath(x: number, z: number): boolean;

  /**
   * Builds a footpath on tile (x, z). Returns `true` iff the tile changed from
   * `'empty'` to `'path'`; never overwrites an occupied or water tile.
   */
  placePath(x: number, z: number): boolean;

  /**
   * True iff a stall of `type` facing `rotation` can be placed on (x, z):
   * empty dry tile, in-bounds walkable front/service tile connected to the
   * entrance.
   */
  canPlaceStall(x: number, z: number, type: StallType, rotation: BuildRotation): boolean;

  /**
   * Places a stall on tile (x, z). Returns the created `StallEntity` on
   * success, or `null` when not placeable (no mutation, no revision bump).
   */
  placeStall(
    x: number,
    z: number,
    type: StallType,
    rotation: BuildRotation,
  ): StallEntity | null;

  /**
   * All placed stalls in creation order (ascending `id`), as a live read-only
   * view. Consumers must not mutate the array or its entities.
   */
  getStalls(): readonly StallEntity[];

  /** Stall occupying tile (x, z), or `null` when out of bounds / no stall. */
  getStallAt(x: number, z: number): StallEntity | null;
}

// -----------------------------------------------------------------------------
// EconomyManager method contract
// -----------------------------------------------------------------------------

/** Category of an economy ledger entry. */
export type TransactionKind =
  | 'terrain-edit'
  | 'build'
  | 'ride-ticket'
  | 'stall-sale'
  | 'refund'
  | 'grant';

/** One immutable ledger entry. */
export interface Transaction {
  /** 1-based, monotonically increasing per manager instance. */
  readonly id: number;
  readonly kind: TransactionKind;
  /** Signed whole-dollar delta: negative for expenses, positive for income. */
  readonly amount: number;
  /** Cash balance immediately after this transaction. */
  readonly balanceAfter: number;
  /** Short human-readable description (e.g. 'Raise terrain'). */
  readonly label: string;
}

/**
 * Park cash ledger. All amounts are whole US dollars (non-negative integers,
 * fractional values are rejected/rounded down).
 *
 * Rules:
 * - Starts at STARTING_CASH ($10,000) unless `reset(startingCash)` says otherwise.
 * - `spend` never allows a negative balance: it returns `false` and records
 *   nothing when `amount > cash`.
 * - Expenses are deducted immediately; income is credited immediately.
 * - Every successful spend/earn appends one Transaction to the ledger.
 */
export interface EconomyManager {
  /** Current spendable cash in whole dollars (starts at STARTING_CASH). */
  readonly cash: number;
  /** Starting cash of the current session ($10,000 by default). */
  readonly startingCash: number;
  /** Sum of all expenses so far (positive number, whole dollars). */
  readonly totalSpent: number;
  /** Sum of all income so far (positive number, whole dollars). */
  readonly totalEarned: number;
  /** Ledger entries in chronological order. */
  readonly transactions: readonly Transaction[];

  /** True when `amount` is a valid non-negative amount and cash >= amount. */
  canAfford(amount: number): boolean;

  /**
   * Attempts to deduct `amount` whole dollars.
   * @param amount  non-negative dollar amount; invalid or unaffordable → false
   * @param kind    ledger category, defaults to 'build'
   * @param label   optional description; defaults to a generic label
   * @returns true when charged (balance reduced, one Transaction appended)
   */
  spend(amount: number, kind?: TransactionKind, label?: string): boolean;

  /**
   * Credits `amount` whole dollars (never fails; invalid amounts are ignored).
   * @param amount  non-negative dollar amount
   * @param kind    ledger category, defaults to 'grant'
   * @param label   optional description
   */
  earn(amount: number, kind?: TransactionKind, label?: string): void;

  /** Chronological ledger snapshot (same order as `transactions`). */
  getTransactions(): readonly Transaction[];

  /** Restores initial state with the given starting cash (default STARTING_CASH). */
  reset(startingCash?: number): void;
}

// -----------------------------------------------------------------------------
// Milestone 2 — Guests (T2.0 contract)
// -----------------------------------------------------------------------------

/**
 * Guest needs, each clamped to the range [0, 1].
 * - `happiness` and `energy` are satisfaction meters (higher = better);
 * - `hunger`, `thirst` and `nausea` are discomfort meters (higher = more
 *   urgent/worse).
 * Buying a burger addresses hunger, drinks address thirst, and using a
 * restroom addresses nausea; each completed purchase credits `'stall-sale'`
 * income through the EconomyManager. Exact drift/decay rates are owned by
 * GuestManager (T2.1) and are deterministic.
 */
export interface GuestNeeds {
  readonly happiness: number;
  readonly hunger: number;
  readonly thirst: number;
  readonly nausea: number;
  readonly energy: number;
}

/**
 * Guest behavioural state machine. Transitions are deterministic per fixed
 * tick:
 * - 'entering'     spawned at the park entrance, stepping onto the path;
 * - 'wandering'    strolling along connected walkable tiles, choosing goals;
 * - 'to-stall'     following a connected A* route to a target stall's
 *                  `serviceTile`;
 * - 'using-stall'  stationary on that service tile during the service timer
 *                  (purchase is credited to the stall once when it completes);
 * - 'leaving'      returning along the path to the entrance; the guest is
 *                  removed from `getGuests()` once it reaches the entrance.
 */
export type GuestState =
  | 'entering'
  | 'wandering'
  | 'to-stall'
  | 'using-stall'
  | 'leaving';

/**
 * One guest in the park. All fields are exposed read-only; `GuestManager` owns
 * the authoritative state and updates it in place per fixed tick. Lane 2/Lane 3
 * consumers must treat guests as read-only snapshots (never mutate them).
 */
export interface Guest {
  /** 1-based creation id, monotonic per GuestManager instance. */
  readonly id: number;
  /** Current behavioural state. */
  readonly state: GuestState;
  /**
   * Continuous world-space position for rendering (x, y, z in diorama units;
   * y follows the path tile's elevation). Updated deterministically each tick.
   */
  readonly position: WorldPoint;
  /**
   * Integer tile the guest currently occupies / stands on (for 'using-stall',
   * the target stall's `serviceTile`).
   */
  readonly tile: GridPos;
  /** Direction of travel/facing (0 north, 90 east, 180 south, 270 west). */
  readonly heading: BuildRotation;
  /** Current guest needs, each in [0, 1]. */
  readonly needs: GuestNeeds;
  /** Target stall id while 'to-stall'/'using-stall', otherwise `null`. */
  readonly targetStallId: number | null;
}

/**
 * Read-only guest view for Lane 2 (renderer) and Lane 3 (HUD). Exposes no
 * mutators: consumers may only read `guestCount` and iterate `getGuests()`.
 */
export interface GuestView {
  /** Number of active guests currently in the park (0..GUEST_MAX_COUNT). */
  readonly guestCount: number;
  /**
   * Active guests as a live read-only view (creation/array order is stable,
   * excludes guests that have left). Consumers must not mutate the array or
   * the returned guest records.
   */
  getGuests(): readonly Guest[];
}

/** Hard cap on simultaneously active guests (also safe renderer instance capacity). */
export const GUEST_MAX_COUNT = 64;

/** Default deterministic PRNG seed when `GuestManagerOptions.seed` is omitted. */
export const GUEST_DEFAULT_SEED = 1;

/** Construction/reset options for the deterministic guest simulation. */
export interface GuestManagerOptions {
  /** Deterministic PRNG seed; defaults to GUEST_DEFAULT_SEED. */
  readonly seed?: number;
}

/**
 * Deterministic fixed-tick guest simulation for Milestone 2.
 *
 * Concrete wiring (T2.1): `new GuestManager(map, economy, options?)` where
 * `map` implements `ParkMap` and `economy` implements `EconomyManager`.
 * The app loop advances the manager inside its fixed-step simulation bucket
 * with a constant timestep (`dt = 1/60` s recommended) while unpaused:
 *
 *   const guests = new GuestManager(world, economy);
 *   // each fixed step:
 *   guests.tick(1 / 60);
 *   // HUD reads guests.guestCount; renderer reads guests.getGuests().
 *
 * Determinism & purity:
 * - Pure, headless TypeScript: no DOM, no `three`, no wall-clock time and no
 *   `Math.random`. Determinism uses only the seeded PRNG and stable array
 *   order.
 * - Same initial map/economy state, `seed`, options and ordered sequence of
 *   `dt` values → identical guests, needs, positions and ledger transactions.
 * - `tick(dt)` advances ONLY by its argument; non-finite or non-positive `dt`
 *   is ignored. Callers should always pass a fixed timestep.
 *
 * Behaviour & wiring rules:
 * - Guests spawn at the park entrance and only navigate connected `'path'` /
 *   `'entrance'` tiles reachable from the entrance (A*); disconnected paths are
 *   ignored. Active guests never exceed GUEST_MAX_COUNT.
 * - Guests choose only stalls whose `serviceTile` is reachable from the
 *   entrance; a completed purchase credits `economy.earn(price, 'stall-sale',
 *   label)` once. The manager reads ParkMap read-only (never mutates tiles or
 *   stalls) and never mutates guests except its own state.
 * - Guests reaching the entrance in 'leaving' are removed from `guestCount` /
 *   `getGuests()`.
 */
export interface GuestManager extends GuestView {
  /** Guest with the given id, or `null` when unknown/already left. */
  getGuest(id: number): Guest | null;

  /**
   * Advance the guest simulation by `dt` seconds (deterministic fixed-tick).
   * Non-finite or non-positive `dt` is ignored. Spawns arrivals, moves guests
   * along connected paths, updates needs, runs stall service/purchases, and
   * removes exited guests.
   */
  tick(dt: number): void;

  /**
   * Clears all guests and resets the PRNG/counters to a deterministic starting
   * state (seed defaults to GUEST_DEFAULT_SEED / the configured seed). Leaves
   * the map and economy untouched.
   */
  reset(options?: GuestManagerOptions): void;
}
