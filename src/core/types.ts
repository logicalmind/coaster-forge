/**
 * CoasterForge — Shared Contract (Milestone 1, T1.0)
 * =============================================================================
 * Single source of truth for the data shapes and method signatures shared by
 * the three worker lanes (AGENTS.md §2). Pure TypeScript: this module MUST NOT
 * import `three`, `document`, `window`, `src/render/**` or `src/ui/**`.
 *
 * This file declares TYPES, INTERFACES and a handful of literal contract
 * constants only — no classes, functions or runtime behaviour.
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
 * What currently occupies a tile. Terrain tools never overwrite `surface`;
 * build tools (M2+) set `occupancy`. A* pathfinding (M2) walks connected
 * 'path' and 'entrance' tiles.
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
