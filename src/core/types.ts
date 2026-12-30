/**
 * CoasterForge — Shared Contract (Milestone 1, T1.0; extended Milestone 2, T2.0;
 * extended Milestone 3, T3.0; extended Milestone 4, T4.0)
 * =============================================================================
 * Single source of truth for the data shapes and method signatures shared by
 * the three worker lanes (AGENTS.md §2). Pure TypeScript: this module MUST NOT
 * import `three`, `document`, `window`, `src/render/**` or `src/ui/**`.
 *
 * This file declares TYPES, INTERFACES and a handful of literal contract
 * constants only — no classes, functions or runtime behaviour.
 *
 * Milestone 4 additions (the final section, T4.0) are strictly additive and
 * backward-compatible with M1–M3: the existing M3 `WorldMap`, `GuestManager`
 * and `CoasterPhysics` implementations still compile unchanged until T4.1
 * widens `WorldMap` to `RideMap` and `GuestManager` to `RideGuestManager`.
 * M4 locks ride entrance/exit booths (`RideEntranceExit`), the deterministic
 * FIFO queue (max 12) and boarding/riding batches (max 6), one ticket fare per
 * boarded guest, post-ride needs/stats, booth placement rules, opening,
 * closing and stalled-train recovery, and the read-only view consumed by the
 * Ride Inspector (Lane 3) and the particle renderer (Lane 2).
 *
 * Milestone 5 additions (the final section, T5.0) are strictly additive and
 * backward-compatible with M1–M4: the legacy M3/M4 `TrackPieceType` and
 * `TRACK_PIECE_TYPES` remain the closed 7-piece palette used by existing
 * exhaustive tables, while the extended track surface introduces the closed
 * `TrackPieceKind` / `TRACK_SPECIAL_TYPES` / `TRACK_PIECE_KINDS` contract with
 * `bank_left`, `bank_right`, `brakes` and `vertical_loop`, plus flat rides,
 * scenery, bench rest, deterministic guest competition with the coaster,
 * exact bank/loop traversal frames and physics gates. Concrete behaviour
 * lands in T5.1/T5.2/T5.3.
 *
 * Milestone 3 additions are strictly additive and backward-compatible: the M1
 * `ToolMode`/`ParkState`/`WorldMap` and M2 `BuildToolMode`/`ParkMap`/
 * `GuestManager` surfaces are unchanged. The M3 coaster surface (below the M2
 * section) locks `TrackPieceType`, `TrackNode`, `CoasterRatings`,
 * `CoasterTrain`, `Coaster`, the `CoasterMap` track-occupancy extension, the
 * `CoasterBuilder` / `CoasterPhysics` contracts, the arc-length path and
 * preview conventions, and the separate M3 HUD picker state (`CoasterPickerState`
 * / `CoasterParkState`) so Lane 3 can add the coaster dock without widening the
 * M2 `BuildToolMode` union. Concrete behaviour lands in T3.1 (`CoasterBuilder`,
 * `CoasterPhysics`, `tests/coasterPhysics.test.ts`).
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
 * (M2) walks connected 'path' and 'entrance' tiles. M4 adds non-walkable
 * `'ride-entrance'` and `'ride-exit'` booth occupancies (see `RideMap`); they
 * follow the same occupied-tile protection rules. M5 adds non-walkable
 * `'flat-ride'` footprint and `'scenery'` occupancies, which are likewise
 * protected from overwrite and terrain edits.
 */
export type OccupancyType =
  | 'empty'
  | 'path'
  | 'stall'
  | 'entrance'
  | 'exit'
  | 'track'
  | 'ride-entrance'
  | 'ride-exit'
  | 'flat-ride'
  | 'scenery';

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
 * Deterministic M5 ride preference assigned to every guest by GuestManager
 * (T5.1) without consuming PRNG draws, so M2–M4 PRNG streams stay identical:
 *   guest id % 3 === 0 → 'coaster'
 *   guest id % 3 === 1 → 'flat'
 *   guest id % 3 === 2 → 'any'
 * FlatRideManager only invites `'flat'`/`'any'` guests; CoasterOperations
 * invites any remaining wandering guest (see the M5 competition contract).
 */
export type RideAffinity = 'coaster' | 'flat' | 'any';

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
 *
 * Milestone 4 ride states (only entered when `CoasterOperations` commands the
 * guest through `RideGuestManager`; a standalone `GuestManager` never enters
 * them, preserving M2/M3 behaviour):
 * - 'to-ride'      walking along a connected route to a ride's entrance
 *                  access tile; stops there awaiting enqueue or release;
 * - 'in-queue'     waiting in the ride's FIFO queue (max 12);
 * - 'boarding'     selected from the queue into the current boarding batch
 *                  (max 6) and waiting for the train to dispatch;
 * - 'riding'       boarded on the running train for the ride cycle.
 *
 * Milestone 5 bench states (GuestManager T5.1; only entered when a reachable
 * bench scenery item exists, so M2–M4 standalone behaviour is preserved):
 * - 'to-bench'     walking along a connected route to a bench's `serviceTile`;
 * - 'using-bench'  stationary on that service tile while resting and
 *                  recovering energy (SCENERY_BENCH_REST_SECONDS).
 */
export type GuestState =
  | 'entering'
  | 'wandering'
  | 'to-stall'
  | 'using-stall'
  | 'leaving'
  | 'to-ride'
  | 'in-queue'
  | 'boarding'
  | 'riding'
  | 'to-bench'
  | 'using-bench';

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

  // --- Milestone 4 ride fields ---------------------------------------------
  // These fields are OPTIONAL on the interface only so the M3 GuestManager
  // implementation keeps compiling before T4.1. From T4.1 onward the concrete
  // GuestManager ALWAYS populates every one of them (defaults `null` / `0`).

  /** Closed-coaster id the guest is walking to, queueing for, boarding or riding; otherwise `null`. */
  readonly targetRideId?: number | null;
  /** 0-based FIFO position (0 = queue front) while `'in-queue'`; otherwise `null`. */
  readonly queuePosition?: number | null;
  /** Boarding/riding batch id while `'boarding'` or `'riding'`; otherwise `null`. */
  readonly boardingBatchId?: number | null;
  /** 0-based slot inside the boarding/riding batch (0..5); otherwise `null`. */
  readonly boardingSlot?: number | null;
  /** Number of completed ride cycles for this guest, coaster + flat rides (0 until the first completed ride). */
  readonly ridesCompleted?: number;

  // --- Milestone 5 flat-ride / bench fields ---------------------------------
  // Optional only so M2–M4 implementations keep compiling before T5.1; from
  // T5.1 onward GuestManager ALWAYS populates every one of them (defaults
  // `null` / `0` / `'any'`).

  /** Flat-ride id the guest is walking to, queueing for, boarding or riding; otherwise `null`. */
  readonly targetFlatRideId?: number | null;
  /** Bench scenery id while `'to-bench'` / `'using-bench'`; otherwise `null`. */
  readonly targetSceneryId?: number | null;
  /** Number of completed flat-ride cycles for this guest (0 until the first flat ride). */
  readonly flatRidesCompleted?: number;
  /** Deterministic ride preference (see `RideAffinity`); defaults to `'any'`. */
  readonly rideAffinity?: RideAffinity;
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

// =============================================================================
// Milestone 3 — Roller coaster builder, spline and 1D physics (T3.0 contract)
// =============================================================================
//
// -----------------------------------------------------------------------------
// COORDINATE, SPLINE, RAIL & TRAIN CONVENTIONS (renderer ↔ physics agreement)
// -----------------------------------------------------------------------------
// Track nodes sit at the CENTRE of integer tiles. A node `(x, z)` is the piece
// occupying tile (x, z); its centreline control point is
//
//     worldPoint = (x + 0.5, node.y, z + 0.5)
//
// where `node.y` is WORLD Y in diorama units (NOT an integer elevation level):
// `elevationLevels = node.y / ELEVATION_UNIT`. Terrain corners/levels are
// converted with `worldY = level * ELEVATION_UNIT` (0.5 per level). The track
// centreline is the rail-top mid-line; world +X = east, +Y = up, +Z = south.
//
// Track piece direction:
//   `heading` is the travel direction ENTERING the piece at its tile centre,
//   using the existing `BuildRotation` compass convention:
//     0° = north (−Z), 90° = east (+X), 180° = south (+Z), 270° = west (−X).
//   Exit heading = (heading + TRACK_EXIT_HEADING_DELTA[type]) mod 360
//   (`turn_right` adds +90°, `turn_left` subtracts 90°, straight pieces add 0).
//   Next node tile = current tile + unit vector of the exit heading:
//     0 → (0, −1), 90 → (+1, 0), 180 → (0, +1), 270 → (−1, 0).
//   Next node height = node.y + TRACK_HEIGHT_DELTA[type]: `slope_up` and
//   `chain_lift` rise by TRACK_SLOPE_RISE (0.5 = one elevation level),
//   `slope_down` falls by 0.5, every other piece is level. All node y values
//   are exact multiples of 0.5 world units, so closure comparisons use `===`.
//
// Closed circuit path (Catmull-Rom, locked):
//   • control points = the n node centres in travel order, `closed = true`;
//   • exact Three.js CatmullRomCurve3 parameters:
//       curveType = TRACK_CURVE_TYPE = 'catmullrom' (UNIFORM, not centripetal),
//       tension = TRACK_CURVE_TENSION = 0.5, closed = true;
//   • Three.js's `CatmullRomCurve3.getPoint(t)` with those parameters evaluates
//     each segment i (global t ∈ [i/n, (i+1)/n), local w = t*n − i) with
//     p0 = point[i−1], p1 = point[i], p2 = point[i+1], p3 = point[i+2]
//     (indices modulo n) as:
//       P(w) = (2*p1 + (−p0 + p2)*w + (2*p0 − 5*p1 + 4*p2 − p3)*w²
//               + (−p0 + 3*p1 − 3*p2 + p3)*w³) / 2.
//     Lane 1 MUST evaluate exactly this polynomial; Lane 2 MUST build
//     `new THREE.CatmullRomCurve3(points, true, 'catmullrom', 0.5)`.
//   • Arc length uses the same table as Three.js `Curve.getLengths(divisions)`
//     with `divisions = TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE * n`:
//     sample t_k = k / divisions for k = 0..divisions, accumulate Euclidean
//     distances. Lane 2 MUST set `curve.arcLengthDivisions = path.arcLengthDivisions`
//     (then `updateArcLengths()`) so `curve.getPointAt(d / path.length)`
//     equals `path.sampleAtDistance(d).position` (to floating-point rounding)
//     for d ∈ [0, path.length).
//     `sampleAtDistance` uses Three's `Curve.getUtoTmapping` search/interpolation
//     (binary search + linear interpolation in the cumulative table) and then
//     evaluates the CR polynomial at the resulting t.
//   • `TrackSample.tangent` is the unit derivative of the same CR polynomial
//     (analytic derivative; Three's finite-difference `getTangentAt` agrees to
//     <1e-5). Lane 2 SHOULD orient rails/trains from the core sample frame:
//       forward F = tangent (unit, direction of increasing distance),
//       right   R = normalize(F × (0, 1, 0)),
//       up      U = normalize(R × F).
//     The two rails run at `position ± R * (TRACK_GAUGE / 2)`; cross-ties span
//     along R; a train car k is centred at `path.sampleAtDistance(carDistances[k]).position`
//     with local axes (R = local right, U = local up, F = local forward).
//   • Renderer support columns drop vertically along world −Y from a sample
//     position down to the terrain height under its (x, z) (bilinear over the
//     four tile corner heights in world Y; see Tile corners convention).
//
// Physics sample point = the train's LEAD car (car index 0), at arc-length
// `distance` from node 0's centre (distance ∈ [0, length)). `carDistances[0] =
// distance`; trailing car k = wrap(distance − k * TRAIN_CAR_SPACING, length).
//
// -----------------------------------------------------------------------------
// TRACK TYPES, CONSTANTS & NODE
// -----------------------------------------------------------------------------

/**
 * Shape of a track piece occupying one tile (docs/SPEC.md §3, M5 T5.0).
 *
 * Legacy M3–M4 pieces (closed 7-member union `LegacyTrackPieceType`):
 * Straight: `station`, `flat`, `chain_lift`, `slope_up`, `slope_down`.
 * Turns: `turn_left` / `turn_right` rotate travel by ∓90° over the tile.
 * `chain_lift` is an ascending lift-hill straight (rises TRACK_SLOPE_RISE);
 * its chain enforces at least CHAIN_LIFT_MIN_SPEED while the lead car is on it.
 *
 * M5 track specials (`TrackSpecialType`):
 *   • `bank_left` / `bank_right`: straight pieces (heading/height delta 0)
 *     whose rail frame rolls by a smooth bank profile over the tile;
 *   • `brakes`: straight piece that decelerates a faster train toward
 *     `BRAKES_TARGET_SPEED` (3.0 m/s) without accelerating slower trains;
 *   • `vertical_loop`: straight in plan (heading/height delta 0) whose
 *     segment follows the locked vertical loop curve over the tile, with an
 *     11.0 m/s entry-speed gate (below it the train stalls at the loop apex).
 *
 * LEGACY COMPATIBILITY (T5.0 gate): M4's `HudOverlay` has exhaustive
 * `Record<TrackPieceType, ...>` tables and `ICONS[piece]` lookups that would
 * fail to compile if `TrackPieceType` became an 11-member literal union before
 * T5.3. Therefore `TrackPieceType` is kept as an open compatibility union
 * (`LegacyTrackPieceType | (string & {})`) so every T4 exhaustive table keeps
 * compiling unchanged, while the CLOSED M5 union is `TrackPieceKind`
 * (`LegacyTrackPieceType | TrackSpecialType`, all 11 literals). T5.1
 * implementations validate runtime inputs against `TRACK_PIECE_KINDS`; T5.3
 * migrates `HudOverlay` labels/icons/palette from `TrackPieceType` /
 * `COASTER_PIECE_TYPES` (legacy 7) to `TrackPieceKind` /
 * `COASTER_PIECE_KINDS` (all 11) additively — no core runtime change needed.
 */
export type LegacyTrackPieceType =
  | 'station'
  | 'flat'
  | 'chain_lift'
  | 'slope_up'
  | 'slope_down'
  | 'turn_left'
  | 'turn_right';

/** M5 track special piece literals (closed 4-member union). */
export type TrackSpecialType = 'bank_left' | 'bank_right' | 'brakes' | 'vertical_loop';

/** Closed 11-member M5 track piece union (legacy 7 + specials 4). */
export type TrackPieceKind = LegacyTrackPieceType | TrackSpecialType;

/**
 * Open legacy-compatible track piece type accepted by existing M3–M4 APIs.
 * Values of `TrackPieceKind` (including all four specials) are assignable to
 * `TrackPieceType`; callers should prefer `TrackPieceKind` for new code.
 */
export type TrackPieceType = LegacyTrackPieceType | (string & {});

/**
 * Legacy M3–M4 palette / test order of track piece types (station first,
 * 7 entries). Kept unchanged so T4 palette/UI/tests compile; new code uses
 * `TRACK_PIECE_KINDS`.
 */
export const TRACK_PIECE_TYPES: readonly LegacyTrackPieceType[] = [
  'station',
  'flat',
  'chain_lift',
  'slope_up',
  'slope_down',
  'turn_left',
  'turn_right',
];

/** Canonical M5 order of track special piece types. */
export const TRACK_SPECIAL_TYPES: readonly TrackSpecialType[] = [
  'bank_left',
  'bank_right',
  'brakes',
  'vertical_loop',
];

/** Canonical M5 order of all 11 track piece kinds (legacy 7, then specials 4). */
export const TRACK_PIECE_KINDS: readonly TrackPieceKind[] = [
  ...TRACK_PIECE_TYPES,
  ...TRACK_SPECIAL_TYPES,
];

/** Minimum vertical clearance above the highest terrain corner under a track tile (0.5 world units = 1 elevation level). */
export const TRACK_CLEARANCE_Y = ELEVATION_UNIT;

/** Vertical rise/fall of `slope_up`, `chain_lift` and `slope_down` across one piece (0.5 = 1 elevation level). */
export const TRACK_SLOPE_RISE = ELEVATION_UNIT;

/** Arc-length table subdivisions per piece; total divisions = this × node count. */
export const TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE = 64;

/** Three.js CatmullRomCurve3 curveType locked for the rail centreline. */
export const TRACK_CURVE_TYPE = 'catmullrom' as const;

/** Three.js CatmullRomCurve3 tension locked for the rail centreline. */
export const TRACK_CURVE_TENSION = 0.5;

/** Lateral distance between the two rail centrelines in world units (each rail offset ±TRACK_GAUGE/2). */
export const TRACK_GAUGE = 0.4;

/**
 * Vertical world-Y change from this node to the next node, keyed by this
 * node's piece type. `slope_up` and `chain_lift` rise, `slope_down` falls, all
 * other pieces are level. A closed circuit therefore requires equal numbers of
 * rising and falling pieces (sum of deltas around the loop = 0).
 */
const TRACK_HEIGHT_DELTA_KINDS: Readonly<Record<TrackPieceKind, number>> = {
  station: 0,
  flat: 0,
  chain_lift: TRACK_SLOPE_RISE,
  slope_up: TRACK_SLOPE_RISE,
  slope_down: -TRACK_SLOPE_RISE,
  turn_left: 0,
  turn_right: 0,
  bank_left: 0,
  bank_right: 0,
  brakes: 0,
  vertical_loop: 0,
};

/** Exported legacy-compatible view of the exhaustive 11-kind height deltas. */
export const TRACK_HEIGHT_DELTA: Readonly<Record<TrackPieceType, number>> = TRACK_HEIGHT_DELTA_KINDS;

/**
 * Clockwise heading change in degrees from this piece's entry heading to its
 * exit heading. `turn_right` adds +90° (clockwise from above), `turn_left`
 * subtracts 90°, straight pieces add 0.
 */
const TRACK_EXIT_HEADING_DELTA_KINDS: Readonly<Record<TrackPieceKind, number>> = {
  station: 0,
  flat: 0,
  chain_lift: 0,
  slope_up: 0,
  slope_down: 0,
  turn_left: -90,
  turn_right: 90,
  bank_left: 0,
  bank_right: 0,
  brakes: 0,
  vertical_loop: 0,
};

/** Exported legacy-compatible view of the exhaustive 11-kind heading deltas. */
export const TRACK_EXIT_HEADING_DELTA: Readonly<Record<TrackPieceType, number>> = TRACK_EXIT_HEADING_DELTA_KINDS;

/**
 * One placed track piece occupying tile `(x, z)` and defining the path segment
 * from its tile centre to the next node's tile centre.
 *
 * Coordinates:
 *   - `x`, `z`: integer tile indices in [0, GRID_SIZE − 1]; the piece occupies
 *     tile `(x, z)` and its centreline node is at world
 *     `(x + 0.5, y, z + 0.5)`.
 *   - `y`: WORLD-SPACE Y in diorama units, NOT an integer elevation level
 *     (`elevationLevels = y / ELEVATION_UNIT`). It is the rail-top centreline
 *     height at this tile's centre and is always a multiple of 0.5.
 *   - `heading`: travel direction ENTERING the tile centre (BuildRotation:
 *     0° north / −Z, 90° east / +X, 180° south / +Z, 270° west / −X).
 *     `turn_left` / `turn_right` rotate by ∓90° to produce the exit heading.
 *   - `type`: piece shape; see TRACK_HEIGHT_DELTA and TRACK_EXIT_HEADING_DELTA.
 *
 * The next node (if open) must sit at the exit-heading neighbour tile with
 * heading = exit heading and y = node.y + TRACK_HEIGHT_DELTA[node.type].
 * M5 special pieces are straight in plan (exit heading = entry heading, exit
 * tile = heading-neighbour tile, height delta 0):
 *   - `bank_left` / `bank_right`: banked straight (see TrackSample.rollAngle);
 *   - `brakes`: brake straight (physics target speed BRAKES_TARGET_SPEED);
 *   - `vertical_loop`: vertical loop segment (see CoasterPath loop geometry).
 * Consumers MUST treat nodes as immutable read-only records.
 */
export interface TrackNode {
  /** Integer tile column, 0..GRID_SIZE-1 (+X). */
  readonly x: number;
  /** Integer tile row, 0..GRID_SIZE-1 (+Z). */
  readonly z: number;
  /** World-space rail-top centreline Y at the tile centre (world units, multiple of 0.5; NOT an elevation level). */
  readonly y: number;
  /** Travel heading entering this piece (0=N, 90=E, 180=S, 270=W). */
  readonly heading: BuildRotation;
  /** Track piece shape occupying tile (x, z). */
  readonly type: TrackPieceType;
}

// -----------------------------------------------------------------------------
// Arc-length path & samples
// -----------------------------------------------------------------------------

/** Half-open arc-length interval [start, end) in world units. */
export interface ArcLengthRange {
  readonly start: number;
  readonly end: number;
}

/**
 * One evaluated centreline sample. Provided both for the fixed CR parameter
 * table (`CoasterPath.samples`) and for arbitrary arc-length lookups
 * (`CoasterPath.sampleAtDistance`).
 *
 * Curvature sign conventions:
 *   - `slopeAngle` θ = asin(tangent.y): positive while climbing.
 *   - `verticalCurvature` = dθ/ds (radians per world unit): negative at a crest
 *     (curving downward), positive in a valley.
 *   - `lateralCurvature` = dψ/ds where ψ is horizontal travel heading
 *     (`atan2(tangent.x, −tangent.z)`, clockwise from north): positive while
 *     turning right (clockwise from above). Lateral acceleration magnitude is
 *     `speed² * |lateralCurvature|`.
 *
 * `nodeIndex` / `pieceType` identify the piece owning the segment containing
 * the sample (segment i = node i → node i+1, wrapping for the last node).
 */
export interface TrackSample {
  /** Arc length from node 0's centre in [0, path.length) for closed paths. */
  readonly distance: number;
  /** World-space rail-top centreline position. */
  readonly position: WorldPoint;
  /** Unit tangent pointing in the direction of increasing distance. */
  readonly tangent: WorldPoint;
  /** Slope angle θ in radians: asin(tangent.y), + climbing. */
  readonly slopeAngle: number;
  /** Vertical curvature dθ/ds (radians per world unit), negative at a crest. */
  readonly verticalCurvature: number;
  /** Signed horizontal curvature dψ/ds (radians per world unit), + turning right. */
  readonly lateralCurvature: number;
  /** Zero-based index of the owning TrackNode / piece segment. */
  readonly nodeIndex: number;
  /** Piece type of the owning node (M5 specials included). */
  readonly pieceType: TrackPieceType;

  // --- M5 frame fields -------------------------------------------------------
  // Optional only so the M4 CoasterPath implementation keeps compiling before
  // T5.1; from T5.1 onward CoasterPath ALWAYS populates all three. Consumers
  // that omit them (M4 renderer) fall back to rollAngle = 0 and the M3 frame
  // R = normalize(tangent × worldUp), U = R × tangent.

  /**
   * Rail roll angle in radians about the forward tangent (positive = bank to
   * the RIGHT, i.e. right rail lower). 0 for every non-bank piece; for
   * `bank_right`: `+TRACK_BANK_ANGLE * sin²(π u)`; for `bank_left`:
   * `−TRACK_BANK_ANGLE * sin²(π u)`, where `u ∈ [0,1]` is the piece-local
   * parameter (0 at node i centre, 1 at node i+1 centre).
   */
  readonly rollAngle?: number;
  /**
   * Final unit rail-right vector after bank/loop handling: rails run at
   * `position ± right * (TRACK_GAUGE / 2)`, ties span along `right`, and a
   * train car's local axes are (right, up, forward = tangent). For non-bank
   * straight/turn pieces this is the rolled M3 base right
   * `R0 = normalize(tangent × worldUp)`; for `vertical_loop` it is the
   * constant loop-plane right `normalize(H × worldUp)` (H = loop entry heading)
   * so the frame stays continuous through vertical tangents and is inverted at
   * the loop top (up = right × tangent points world-down at the apex).
   */
  readonly right?: WorldPoint;
  /** Final unit rail-up vector after bank/loop handling (`right × tangent`). */
  readonly up?: WorldPoint;
}

/**
 * Closed, arc-length-parameterized Catmull-Rom centreline of a finished circuit.
 *
 * Construction (locked; see spline conventions above):
 *   - `controlPoints[i] = { x: nodes[i].x + 0.5, y: nodes[i].y, z: nodes[i].z + 0.5 }`;
 *   - CR parameters: closed = true, curveType = 'catmullrom', tension = 0.5;
 *   - `arcLengthDivisions = TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE * n`;
 *   - cumulative arc-length table `lengths[0..divisions]` built from the CR
 *     points at t = k / divisions (identical to Three.js `Curve.getLengths`);
 *     `length = lengths[divisions]`;
 *   - `samples[k]` (k = 0..divisions−1) are the CR samples at t = k / divisions
 *     with `distance = lengths[k]` (no duplicate endpoint; the loop wraps to 0);
 *   - `segmentLengths[i] = lengths[(i+1)*64] − lengths[i*64]` (64 intervals per
 *     piece; sums to `length`);
 *   - `stationRanges` merges contiguous station-piece segments into half-open
 *     [start, end) spans. The builder enforces a contiguous station prefix
 *     starting at node 0, so a valid circuit has exactly one range beginning at
 *     0: `stationRanges[0] = { start: 0, end: stationLength }`.
 *
 * `sampleAtDistance(d)` normalizes d modulo `length` into [0, length) and maps
 * it through the same cumulative table using Three.js's `getUtoTmapping`
 * (binary search + linear interpolation), then evaluates the CR polynomial.
 * Its `position` therefore matches Three.js's
 * `curve.getPointAt(d / length)` (to floating-point rounding) when the
 * renderer configures the same points, curveType, tension and
 * `arcLengthDivisions`.
 *
 * -----------------------------------------------------------------------------
 * M5 SPECIAL PIECES — TRAVERSAL GEOMETRY & PHYSICS/RENDER ALIGNMENT (locked)
 * -----------------------------------------------------------------------------
 * For any circuit containing NO special piece (`bank_left`, `bank_right`,
 * `brakes`, `vertical_loop`), construction/sampling is bit-for-bit identical
 * to the M3 rules above.
 *
 * For a circuit containing special pieces, keep the same node control points,
 * same total divisions = 64 × n, same cumulative-table/`uToT`/`sampleAtDistance`
 * mechanics, same `segmentLengths` / station ranges, and evaluate each piece
 * segment i at local parameter `u = t*n − i ∈ [0,1]` (sample k = i*64 + j has
 * `u = j/64`) as follows:
 *
 *  1. NON-LOOP PIECES (including `bank_left`, `bank_right`, `brakes`) use the
 *     exact M3 uniform closed Catmull-Rom polynomial/derivatives for segment i
 *     with the same control points, tangent, slopeAngle, verticalCurvature and
 *     lateralCurvature. Bank pieces add only the roll frame below (roll does
 *     NOT change the centreline or 1D longitudinal physics).
 *
 *  2. `vertical_loop` PIECE (node i type `vertical_loop`, entry tile centre
 *     `P0 = (x + 0.5, y, z + 0.5)`, next node centre
 *     `P1 = P0 + H` where `H` is the unit horizontal heading vector of node i,
 *     `Y = (0,1,0)`, `r = VERTICAL_LOOP_RADIUS = 0.6`):
 *
 *       P(u) = P0 + H · (u + r · sin(2πu)) + Y · (r · (1 − cos(2πu)))
 *
 *     This is a real vertical loop: at u=0 it starts at P0 moving along +H; the
 *     tangent rotates monotonically through +Y (u≈0.25), reverses horizontally
 *     at the apex (u=0.5, height y + 2r = y + 1.2, tangent = −H), descends
 *     through −Y (u≈0.75) and ends at P1 = P0 + H moving along +H (u=1).
 *     The loop's horizontal excursion stays within [P0, P1] for r = 0.6.
 *     Derivatives (used analytically, no finite differences):
 *       P'(u)  = H · (1 + 2πr cos(2πu)) + Y · (2πr sin(2πu))
 *       P''(u) = H · (−(2π)²r sin(2πu)) + Y · ((2π)²r cos(2πu))
 *       speedParam = |P'|, T = P'/speedParam (unit tangent),
 *       dT/ds = (P'' − T · (P''·T)) / speedParam².
 *     Sample values for a loop segment:
 *       • `tangent = T`; `slopeAngle = asin(clamp(T·Y, −1, 1))`;
 *       • `lateralCurvature = 0`;
 *       • `verticalCurvature` = signed planar curvature dθ/ds in the (H,Y)
 *         plane = `(T·H)·(dT/ds·Y) − (T·Y)·(dT/ds·H)` (finite throughout,
 *         including at vertical tangents; matches d(asin(T·Y))/ds on non-
 *         vertical samples);
 *       • `rollAngle = 0`;
 *       • `right = normalize(H × Y)` (constant; equals the M3 right at entry);
 *         `up = right × T` (so at the apex up = −Y, a real inverted loop;
 *         car basis (right, up, forward) is continuous with no degeneracy).
 *     The loop apex lies exactly at half the piece arc length, because
 *     |P'(u)| = |P'(1−u)|: `apexDistance(i) = pieceStart(i) +
 *     segmentLengths[i] / 2`, where `pieceStart(i) = Σ_{j<i} segmentLengths[j]`.
 *
 *  3. ROLL FRAME for `bank_left` / `bank_right` (and roll 0 otherwise):
 *     base frame from the M3 tangent: `R0 = normalize(T × Y)`,
 *     `U0 = R0 × T`; `φ = rollAngle` (positive = bank right):
 *       right = R0·cosφ − U0·sinφ
 *       up    = U0·cosφ + R0·sinφ
 *     `bank_right`: φ(u) = +TRACK_BANK_ANGLE·sin²(πu);
 *     `bank_left`:  φ(u) = −TRACK_BANK_ANGLE·sin²(πu);
 *     all other pieces: φ = 0, right = R0, up = U0.
 *
 *  4. RENDER ALIGNMENT: for a circuit containing any special piece, Lane 2
 *     MUST drive rails/cross-ties/train frames from the locked
 *     `CoasterPath.sampleAtDistance` / `samples` positions + tangent + `right`
 *     + `up` (rails at `position ± right·(TRACK_GAUGE/2)`, ties and car basis
 *     from (right, up, tangent), train car orientation basis (R, U, −F)).
 *     A single `THREE.CatmullRomCurve3` through the node centres is NOT a
 *     valid centreline for a `vertical_loop`; for legacy-only circuits the M3
 *     `CatmullRomCurve3` equivalence remains mandatory. Renderer support
 *     columns still drop vertically along world −Y from the sample position to
 *     the bilinear terrain height under (x, z).
 */
export interface CoasterPath {
  /** Always true for a finished coaster circuit. */
  readonly closed: true;
  /** n closed CR control points (one per TrackNode, in travel order). */
  readonly controlPoints: readonly WorldPoint[];
  /** Total arc length of the closed centreline in world units. */
  readonly length: number;
  /** Arc-length table divisions = TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE × nodes.length. */
  readonly arcLengthDivisions: number;
  /** Arc length per piece (node i → node i+1, wrapping); sums to `length`. */
  readonly segmentLengths: readonly number[];
  /** Contiguous station arc-length span(s); always starts at 0 for a valid circuit. */
  readonly stationRanges: readonly ArcLengthRange[];
  /** Fixed CR-parameter samples k = 0..arcLengthDivisions−1 (distance in [0, length)). */
  readonly samples: readonly TrackSample[];
  /** Highest centreline world Y along the circuit. */
  readonly maxHeight: number;
  /** Lowest centreline world Y along the circuit. */
  readonly minHeight: number;
  /** maxHeight − minHeight in world units. */
  readonly maxDrop: number;

  /** Sample at arc-length distance `d` (normalized modulo `length`). */
  sampleAtDistance(distance: number): TrackSample;

  /** Index of the TrackNode/piece segment owning arc-length `distance`. */
  nodeIndexAtDistance(distance: number): number;
}

// -----------------------------------------------------------------------------
// Physics constants (docs/SPEC.md §3)
// -----------------------------------------------------------------------------

/** Fixed deterministic 1D physics timestep in seconds (docs/SPEC.md §3: dt = 0.016 s). */
export const PHYSICS_DT = 0.016;

/** Gravity magnitude in m/s² (world units/s²) used by the 1D energy model. */
export const GRAVITY = 9.81;

/** Minimum speed in m/s enforced by a chain-lift piece (docs/SPEC.md §3). */
export const CHAIN_LIFT_MIN_SPEED = 4.5;

/** Speed in m/s held by the station launch drive during the initial departure pass. */
export const STATION_LAUNCH_SPEED = 4.5;

/** Deceleration in m/s² applied by station brakes to a returning train. */
export const STATION_BRAKE_DECEL = 8.0;

/** Linear rolling-resistance coefficient (1/s): contributes `−ROLLING_DRAG * v`. */
export const ROLLING_DRAG = 0.02;

/** Quadratic air-drag coefficient (1/m): contributes `−AIR_DRAG * v²`. */
export const AIR_DRAG = 0.0015;

/** Number of cars in a train (renderer draws a 3-car spline train). */
export const TRAIN_CAR_COUNT = 3;

/** Arc-length spacing in world units between consecutive car reference points. */
export const TRAIN_CAR_SPACING = 0.5;

/** Hard cap in simulated seconds for the deterministic rating calibration run. */
export const RATINGS_SIM_MAX_SECONDS = 120;

// --- M5 track-special geometry & physics constants (locked) -------------------

/** Maximum roll angle of a bank piece at its midpoint, radians (30°). */
export const TRACK_BANK_ANGLE = Math.PI / 6;

/** Target speed held by a `brakes` piece in m/s (docs/TASKS_EXPANSION T5.1). */
export const BRAKES_TARGET_SPEED = 3.0;

/** Deceleration in m/s² applied by a `brakes` piece while speed > BRAKES_TARGET_SPEED. */
export const BRAKES_DECEL = 6.0;

/** Radius in world units of the vertical loop circle (loop segment height = 2r = 1.2). */
export const VERTICAL_LOOP_RADIUS = 0.6;

/** Apex height of a `vertical_loop` above its entry/exit node centreline (2 × radius). */
export const VERTICAL_LOOP_APEX_HEIGHT = 2 * VERTICAL_LOOP_RADIUS;

/** Minimum lead-car entry speed in m/s required to complete a `vertical_loop`. */
export const VERTICAL_LOOP_MIN_ENTRY_SPEED = 11.0;

// -----------------------------------------------------------------------------
// Ratings, trains & coaster
// -----------------------------------------------------------------------------

/**
 * Measured physical stats of a test run, in world units (1 tile = 1 m) and
 * seconds. Also the raw metrics from which CoasterRatings are scored.
 */
export interface TrainStats {
  /** Highest speed reached along the run, m/s. */
  readonly maxSpeed: number;
  /** Largest peak-to-trough height drop experienced along the run, world units. */
  readonly maxDrop: number;
  /** Cumulative seconds spent in airtime (negative normal force) during the run. */
  readonly airtimeSeconds: number;
  /** Peak lateral acceleration magnitude in g (`v²·|lateralCurvature| / GRAVITY`). */
  readonly maxLateralG: number;
}

/**
 * Rider ratings in [0, 10] plus the raw metrics they were computed from.
 *
 * Score formulas (deterministic; each term normalised to [0, 1], result
 * clamped to [0, 10] and rounded to 2 decimal places):
 *   sSpeed = clamp(maxSpeed / 20, 0, 1)
 *   sDrop  = clamp(maxDrop / 8, 0, 1)
 *   sAir   = clamp(airtimeSeconds / 2, 0, 1)
 *   sLat   = clamp(maxLateralG / 2.5, 0, 1)
 *   excitement = clamp(10 * (0.40*sSpeed + 0.25*sDrop + 0.20*sAir + 0.15*sLat), 0, 10)
 *   intensity  = clamp(10 * (0.45*sSpeed + 0.30*sDrop + 0.25*sLat), 0, 10)
 *   nausea     = clamp(10 * (0.50*sLat + 0.30*sAir + 0.20*sSpeed), 0, 10)
 *
 * `Coaster.ratings` is computed deterministically when the circuit closes by
 * running the same fixed-step 1D physics model headlessly from dispatch
 * (distance 0, STATION_LAUNCH_SPEED, PHYSICS_DT) until completed/stalled or
 * RATINGS_SIM_MAX_SECONDS, then applying the formulas above to the measured
 * metrics (partial-run metrics if it stalls). No randomness, no wall-clock
 * time.
 */
export interface CoasterRatings extends TrainStats {
  /** Excitement score in [0, 10]. */
  readonly excitement: number;
  /** Intensity score in [0, 10]. */
  readonly intensity: number;
  /** Nausea score in [0, 10]. */
  readonly nausea: number;
}

/** Test-train lifecycle state. */
export type TrainState = 'idle' | 'running' | 'completed' | 'stalled';

/**
 * One test train (M3: a single free auto-dispatched test train, 3 cars).
 * Immutable read-only snapshot updated per fixed physics tick.
 *
 * Reference point = LEAD car (car index 0):
 *   - `distance` is the lead car's arc length in [0, path.length);
 *   - `carDistances[k] = wrap(distance − k * TRAIN_CAR_SPACING, path.length)`
 *     for k = 0..TRAIN_CAR_COUNT−1 (index 0 = lead, last = tail).
 *
 * States:
 *   - 'idle':      parked at station (distance 0), speed 0, awaiting dispatch;
 *   - 'running':   a free test run is in progress;
 *   - 'completed': returned to the station and braked to 0 m/s;
 *   - 'stalled':   speed reached <= 0 outside a station piece.
 */
export interface CoasterTrain {
  /** 1-based train id (monotonic per physics instance; M3 single train = 1). */
  readonly id: number;
  /** Lifecycle state. */
  readonly state: TrainState;
  /** Lead-car arc-length position in [0, path.length). */
  readonly distance: number;
  /** Speed along the track in m/s (non-negative). */
  readonly speed: number;
  /** Net longitudinal acceleration used in the last tick, m/s². */
  readonly acceleration: number;
  /** Car arc-length positions, length TRAIN_CAR_COUNT: [lead, mid, tail]. */
  readonly carDistances: readonly number[];
  /** True while the lead car is over a `station` piece. */
  readonly onStation: boolean;
  /** True while the lead car is over a `chain_lift` piece. */
  readonly onChainLift: boolean;
  /** Number of complete wraps around the circuit since dispatch (0 on departure pass). */
  readonly laps: number;
  /** Simulated seconds since dispatch (reset on dispatch). */
  readonly elapsedSeconds: number;
  /** Actual stats accumulated during the current run. */
  readonly stats: TrainStats;
}

/**
 * One closed, validated roller coaster circuit (immutable snapshot).
 *
 * Built automatically by `CoasterBuilder` when a placed piece's exit returns
 * to node 0's tile with matching heading and height. Once created it is never
 * mutated; undo/clear make the builder return `null` (and the next closure
 * gets a new monotonic `id`).
 */
export interface Coaster {
  /** 1-based monotonic id per CoasterBuilder instance (assigned on each closure). */
  readonly id: number;
  /** Validated nodes in travel order; node 0 is the first `station` piece. */
  readonly nodes: readonly TrackNode[];
  /** Closed CR path and arc-length lookup. */
  readonly path: CoasterPath;
  /** Convenience copy of `path.length`. */
  readonly length: number;
  /** Deterministic ratings and metrics (calibrated at closure). */
  readonly ratings: CoasterRatings;
  /** Highest node/centreline world Y. */
  readonly maxHeight: number;
  /** Lowest node/centreline world Y. */
  readonly minHeight: number;
  /** maxHeight − minHeight (world units). */
  readonly maxDrop: number;
}

// -----------------------------------------------------------------------------
// CoasterMap — track occupancy extension of ParkMap (implemented by WorldMap in
// T3.1)
// -----------------------------------------------------------------------------

/**
 * Track-tile occupancy extension of `ParkMap`. Implemented by the same
 * `WorldMap` class in T3.1 (additive methods; M2 behaviour unchanged).
 *
 * Rules (mirror the M2 path rules):
 *  - `canPlaceTrackTile(x, z)` is true iff (x, z) is an integer in-bounds tile
 *    with `occupancy === 'empty'` and `surface !== 'water'` (dry tile).
 *  - `placeTrackTile(x, z)` sets `occupancy = 'track'`, bumps `revision` by 1
 *    and returns true iff the tile was placeable; otherwise no mutation / no
 *    revision bump and returns false.
 *  - `clearTrackTile(x, z)` resets a tile with `occupancy === 'track'` to
 *    `'empty'`, bumps `revision` by 1 and returns true; otherwise false with
 *    no mutation.
 *  - Track tiles are non-walkable (guests path only on 'path'/'entrance'),
 *    cannot be overwritten by paths/stalls, and their corners are protected
 *    from terrain edits by the existing occupied-corner rule (any occupancy
 *    other than 'empty' protects its corners).
 */
export interface CoasterMap extends ParkMap {
  /** True iff (x, z) is an integer in-bounds empty dry tile. */
  canPlaceTrackTile(x: number, z: number): boolean;
  /** Marks an empty dry in-bounds tile as 'track' (bumps revision once). */
  placeTrackTile(x: number, z: number): boolean;
  /** Clears a 'track' tile back to 'empty' (bumps revision once). */
  clearTrackTile(x: number, z: number): boolean;
}

// -----------------------------------------------------------------------------
// CoasterBuilder — chain placement, validation and preview
// -----------------------------------------------------------------------------

/**
 * Why a candidate track piece cannot be placed. Validation order (first
 * failing rule wins, so `getPlacementError` is deterministic):
 *   1. `already-closed`          — builder already holds a closed circuit;
 *   2. `out-of-bounds`           — x/z not integers in [0, GRID_SIZE-1];
 *   3. `must-start-with-station` — empty chain and `type !== 'station'`;
 *   4. `not-next-tile`           — non-empty chain and (x,z) is not the exit tile of the last node;
 *   5. `heading-mismatch`        — non-empty chain and heading is not the last node's exit heading;
 *   6. `station-not-contiguous`  — `type === 'station'` after a non-station piece was placed
 *                                  (stations must form a contiguous prefix starting at node 0);
 *   7. `tile-occupied`           — target tile occupancy !== 'empty' (paths, stalls, entrance, exit, track);
 *   8. `water`                   — target tile surface === 'water';
 *   9. `terrain-clearance`       — derived node.y < maxTerrainCornerY + TRACK_CLEARANCE_Y;
 *  10. `exit-out-of-bounds`      — the piece's exit tile falls outside the map;
 *  11. `exit-blocked`            — the exit tile is occupied and does not form a valid
 *                                  closure back to node 0 (same tile, heading and y).
 *
 * A candidate whose exit returns to node 0's tile with matching heading and y
 * passes check 11 as a valid closure; `placePiece` then appends the node and
 * auto-closes the circuit.
 */
export type TrackPlacementError =
  | 'already-closed'
  | 'out-of-bounds'
  | 'must-start-with-station'
  | 'not-next-tile'
  | 'heading-mismatch'
  | 'station-not-contiguous'
  | 'tile-occupied'
  | 'water'
  | 'terrain-clearance'
  | 'exit-out-of-bounds'
  | 'exit-blocked';

/** Expected next piece anchor when a chain is open and non-empty. */
export interface TrackPlacementHint {
  /** Exit tile of the last node (where the next piece must be placed). */
  readonly x: number;
  /** Exit tile row. */
  readonly z: number;
  /** Required entry heading for the next piece (= last node's exit heading). */
  readonly heading: BuildRotation;
  /** Required node centre height (= last node's y + TRACK_HEIGHT_DELTA[last.type]). */
  readonly y: number;
}

/** Result of validating/previewing a candidate piece (pure, no mutation). */
export interface TrackPreview {
  /** True iff `placePiece` with the same arguments would succeed. */
  readonly valid: boolean;
  /** First failing validation rule (in the order documented on TrackPlacementError), or null when valid. */
  readonly error: TrackPlacementError | null;
  /**
   * Candidate node with derived y, or null when coordinates are invalid or
   * the chain is already closed. Computed even when validity fails for
   * tile/terrain/exit reasons so the renderer can draw an invalid ghost.
   */
  readonly node: TrackNode | null;
  /** True iff `valid` and appending this node closes the circuit. */
  readonly closesCircuit: boolean;
  /**
   * World-space control points for the ghost segment: `[]` when node is null;
   * `[candidateCentre]` for the first node; `[previousCentre, candidateCentre]`
   * for later nodes.
   */
  readonly points: readonly WorldPoint[];
  /**
   * Vertical clearance margin in world units: `node.y − (maxTerrainCornerY +
   * TRACK_CLEARANCE_Y)`; null when node is null (non-negative when valid).
   */
  readonly clearance: number | null;
}

/**
 * Builder contract for a single closed coaster circuit. Concrete class (T3.1):
 *
 *   // src/core/coaster/CoasterBuilder.ts
 *   import type { CoasterBuilder as CoasterBuilderContract } from '../types.ts';
 *   export class CoasterBuilder implements CoasterBuilderContract {
 *     constructor(map: CoasterMap) { ... }
 *   }
 *
 * Placement model & rules:
 *  - The chain starts empty. The FIRST piece MUST be a `station`; its y is
 *    auto-selected as `maxTerrainCornerY(tile) + TRACK_CLEARANCE_Y` (the tile's
 *    highest terrain corner in world Y plus 0.5). Its heading is caller-supplied.
 *  - Each subsequent piece must be placed on the previous piece's exit tile
 *    with the previous exit heading; its y is derived as `prev.y +
 *    TRACK_HEIGHT_DELTA[prev.type]`. `station` pieces may only extend the
 *    contiguous station prefix at the start of the chain.
 *  - Every successful placement occupies the piece's tile via
 *    `map.placeTrackTile(x, z)` (occupancy `'track'`, protected from paths,
 *    stalls and terrain edits) and bumps `revision` once.
 *  - After appending a piece, if its exit state (tile, heading, y) equals
 *    node 0's (tile, heading, y), the circuit closes automatically:
 *    `isClosed()` becomes true and `getCoaster()` returns the new immutable
 *    `Coaster` (id monotonic per builder). A closed circuit can be reopened via
 *    `undo()`.
 *  - Minimum workable loop: a 3×2 ring of 6 tiles closes with `station` at
 *    (11,10) heading 90°, `turn_right` at (12,10) 90°, `turn_right` at (12,11)
 *    180°, `flat` at (11,11) 270°, `turn_right` at (10,11) 270°, `turn_right`
 *    at (10,10) 0° (all y = 2.0 on base level-3 terrain) — its final exit
 *    returns to (11,10) heading 90° y 2.0. Slope circuits must balance rises
 *    and falls (e.g. 1 chain_lift + 1 slope_down).
 *  - `undo()` removes the last node and clears its track occupancy; if the
 *    circuit was closed, reopens it (`getCoaster() === null`). `clear()` removes
 *    all nodes and clears all their track occupancy.
 *  - Pure and headless: no economy/money changes in M3 (test runs and building
 *    are free; M4 adds ride operations), no randomness, no DOM/three.
 *  - M5 special pieces (T5.1): `bank_left`, `bank_right`, `brakes` and
 *    `vertical_loop` are accepted as valid straight pieces with exit heading =
 *    entry heading, exit tile = heading-neighbour tile and height delta 0
 *    (TRACK_HEIGHT_DELTA / TRACK_EXIT_HEADING_DELTA). They occupy their tile as
 *    `'track'`, close circuits by the same exit-state rule, and introduce NO
 *    new TrackPlacementError variants (a `vertical_loop` is never rejected for
 *    speed at placement time; entry speed is a physics gate). The closed
 *    `Coaster` retains the special nodes in travel order and its `path`
 *    follows the locked M5 traversal geometry above. `TrackPreview.points`
 *    remains the two node-centre schematic points; the renderer uses
 *    CoasterPath for the actual loop/bank preview.
 *  - All returned nodes/previews are read-only snapshots; consumers must not
 *    mutate them or call the mutators except the Lane 3 app loop.
 */
export interface CoasterBuilder {
  /** Monotonic counter bumped by every successful placePiece/undo/clear. */
  readonly revision: number;
  /** Current chain in travel order (empty → [], closed circuit → its nodes). Live read-only view. */
  getNodes(): readonly TrackNode[];
  /** True iff the chain currently forms a closed valid circuit. */
  isClosed(): boolean;
  /** The closed coaster snapshot, or null while the chain is empty/open. */
  getCoaster(): Coaster | null;
  /** Expected next tile/heading/y for an open non-empty chain; null when empty or closed. */
  getNextPlacement(): TrackPlacementHint | null;
  /** First failing rule for a candidate (see TrackPlacementError), or null when placeable. */
  getPlacementError(
    x: number,
    z: number,
    type: TrackPieceType,
    heading: BuildRotation,
  ): TrackPlacementError | null;
  /** True iff placePiece(x, z, type, heading) would succeed. */
  canPlacePiece(x: number, z: number, type: TrackPieceType, heading: BuildRotation): boolean;
  /** Pure validation + ghost preview for a candidate piece (no mutation). */
  previewPiece(x: number, z: number, type: TrackPieceType, heading: BuildRotation): TrackPreview;
  /** Validates and appends a piece; returns the placed node or null on rejection. */
  placePiece(x: number, z: number, type: TrackPieceType, heading: BuildRotation): TrackNode | null;
  /** Removes the most recently placed node (reopening a closed circuit) and clears its tile occupancy. */
  undo(): TrackNode | null;
  /** Removes every node and clears its tile occupancy; keeps the builder reusable. */
  clear(): void;
}

// -----------------------------------------------------------------------------
// CoasterPhysics — deterministic dt = 0.016 s 1D physics
// -----------------------------------------------------------------------------

/** Construction options for `CoasterPhysics`. */
export interface CoasterPhysicsOptions {
  /**
   * Automatically dispatch a free test run when a non-null coaster is supplied
   * via the constructor or `setCoaster()` (default true — M3 auto-dispatches on
   * circuit completion; M4 will gate dispatch behind station operations).
   */
  readonly autoDispatch?: boolean;
}

/**
 * Deterministic 1D energy physics for a closed coaster circuit. Concrete class
 * (T3.1):
 *
 *   // src/core/coaster/CoasterPhysics.ts
 *   import type { CoasterPhysics as CoasterPhysicsContract } from '../types.ts';
 *   export class CoasterPhysics implements CoasterPhysicsContract {
 *     constructor(coaster?: Coaster | null, options?: CoasterPhysicsOptions) { ... }
 *   }
 *
 * App wiring (T3.3): after each successful builder placement, compare
 * `builder.getCoaster()`; when a new non-null coaster appears (new `id`), call
 * `physics.setCoaster(coaster)`. With default `autoDispatch: true` the free M3
 * test train starts immediately (`state = 'running'`). Each fixed simulation
 * step calls `physics.tick(PHYSICS_DT)` (dt = 0.016 s); non-finite or
 * non-positive dt is ignored. M3 charges no money for building or test runs.
 *
 * Physics rules (deterministic fixed-step model):
 *   Let s be the lead-car arc-length position and sample = path.sampleAtDistance(s).
 *   The train moves forward only; speed v >= 0.
 *
 *   1. Acceleration:
 *        a = −GRAVITY * sin(sample.slopeAngle)
 *            − ROLLING_DRAG * v
 *            − AIR_DRAG * v²
 *        and, when the lead car is over a `station` piece on the return pass
 *        (laps >= 1), additionally `−STATION_BRAKE_DECEL`.
 *   2. Semi-implicit Euler integration: `v ← v + a * dt`.
 *   3. Piece overrides (lead car's piece):
 *        - `station` on the departure pass (laps === 0): station launch drive
 *          holds `v ← max(v, STATION_LAUNCH_SPEED)` (no braking);
 *        - `chain_lift`: chain holds `v ← max(v, CHAIN_LIFT_MIN_SPEED)` (4.5 m/s);
 *        - `brakes` (M5): if `v > BRAKES_TARGET_SPEED` (3.0 m/s), apply
 *          `v ← max(BRAKES_TARGET_SPEED, v − BRAKES_DECEL * dt)` with
 *          `BRAKES_DECEL = 6.0 m/s²`; a train already at or below 3.0 m/s is
 *          NOT accelerated by brakes;
 *        - `station` on the return pass (laps >= 1): brakes as in step 1;
 *        - `bank_left` / `bank_right` (M5): no longitudinal override (the
 *          centreline slopes/curvatures are the straight CR segment; roll is
 *          render-frame only).
 *   4. Zero-speed outcomes:
 *        - `v <= 0` while over a station piece on the return pass → v = 0,
 *          state = 'completed' (station brakes to 0 m/s);
 *        - `v <= 0` anywhere else (outside station) → v = 0, state = 'stalled'
 *          (stall detection).
 *   5. `vertical_loop` entry gate (M5, deterministic):
 *        - Detect entry when the lead car's sample is on a `vertical_loop`
 *          piece and either it was not on that piece at the previous tick or
 *          the advance in step 6 crosses into a loop piece. Record
 *          `v_entry` = the speed carried into the loop (post-step-2/3 speed
 *          for that tick).
 *        - If `v_entry < VERTICAL_LOOP_MIN_ENTRY_SPEED` (11.0 m/s): the train
 *          cannot complete the loop and is immediately stalled at the loop
 *          apex: `s ← apex(i) = pieceStart(i) + segmentLengths[i] / 2`
 *          (normalized modulo `length`), `v ← 0`, `acceleration ← 0`,
 *          `state ← 'stalled'`, and step 6 advance is skipped. `laps` does not
 *          increment; elapsedSeconds/stats update from this apex snapshot.
 *        - If `v_entry >= 11.0`: the loop is traversed normally through its
 *          locked curve. The loop apex height is 2r = 1.2 world units; the
 *          gate is a hard `>= 11.0 m/s` rule (not an energy approximation).
 *        - `calibrateRatings` uses the same stepper, so a sub-11 m/s loop
 *          stalls at apex in the deterministic rating run as well. The
 *          builder does NOT reject a loop at placement time (no new
 *          TrackPlacementError variants; the speed gate is enforced on entry).
 *   6. Advance: s ← s + v * dt. Wrap modulo `path.length`; each wrap increments
 *      `laps`. If the advance crosses into a `vertical_loop` piece, apply the
 *      step-5 entry gate with the speed used for this advance; below 11 m/s
 *      clamp s to the loop apex and set stalled at the end of the tick. On a
 *      return pass, if the lead car would cross the station range's `end`
 *      before reaching v = 0, the station end-stop clamps v = 0, s =
 *      stationEnd and state = 'completed'.
 *   7. Update stats from the new sample and speed:
 *        - maxSpeed = max(maxSpeed, v);
 *        - maxDrop = max over the run of (highest Y visited so far − current Y);
 *        - airtime: when `GRAVITY * cos(slopeAngle) + v² * verticalCurvature < 0`
 *          add dt to airtimeSeconds (negative normal force over a crest);
 *        - maxLateralG = max(maxLateralG, v² * |lateralCurvature| / GRAVITY);
 *        - elapsedSeconds += dt; recompute carDistances.
 *
 * `CoasterTrain.acceleration` continues to report the step-1 net acceleration
 * (before piece overrides), matching the M3 contract.
 *
 * The same fixed-step stepper is used to calibrate `Coaster.ratings` at closure
 * (a headless free test run until completed/stalled or RATINGS_SIM_MAX_SECONDS),
 * so ratings are deterministic and independent of rendering cadence. `tick()`
 * is a no-op unless the train is 'running'.
 */
export interface CoasterPhysics {
  /** Currently loaded coaster, or null. */
  readonly coaster: Coaster | null;
  /** Current read-only train snapshot, or null when no coaster is loaded. */
  readonly train: CoasterTrain | null;
  /** True iff the train state is 'running'. */
  readonly running: boolean;
  /**
   * Load/replace the circuit and reset the train to 'idle' at the station. With
   * `options.autoDispatch !== false`, a non-null coaster immediately dispatches
   * the free test train (`state = 'running'` at distance 0, speed
   * STATION_LAUNCH_SPEED). Passing null clears the circuit and train.
   */
  setCoaster(coaster: Coaster | null): void;
  /**
   * Dispatch the test train from the station (free in M3): resets distance to 0,
   * speed to STATION_LAUNCH_SPEED, laps/stat counters, state = 'running'.
   * Returns false when no coaster is loaded or a run is already in progress.
   */
  dispatch(): boolean;
  /** Resets the train to 'idle' at distance 0/speed 0 (keeps the coaster loaded). */
  reset(): void;
  /** Advance by `dt` seconds (default PHYSICS_DT = 0.016). Invalid dt or non-running train is ignored. */
  tick(dt?: number): void;
}

// -----------------------------------------------------------------------------
// Renderer / HUD read-only views and M3 HUD picker state
// -----------------------------------------------------------------------------

/**
 * Read-only aggregate consumed by Lane 2's coaster renderer (never mutated):
 * the closed circuit, the current ghost preview (or null), and the live test
 * train snapshot (or null). Lane 3's main.ts can expose an object literal
 * combining `builder.getCoaster()`, the latest hover preview, and
 * `physics.train`.
 */
export interface CoasterView {
  /** Closed circuit to render, or null while the chain is open/empty. */
  getCoaster(): Coaster | null;
  /** Current ghost piece preview from hover, or null when none. */
  getPreview(): TrackPreview | null;
  /** Current test train snapshot, or null when not dispatched. */
  getTrain(): CoasterTrain | null;
}

/**
 * Legacy M3/M4 coaster palette entries in dock order (station first, 7 legacy
 * pieces). Kept as the legacy collection so T4 `HudOverlay` compiles unchanged;
 * M5 palette/UI (T5.3) migrates to `COASTER_PIECE_KINDS` (all 11).
 */
export const COASTER_PIECE_TYPES: readonly LegacyTrackPieceType[] = TRACK_PIECE_TYPES;

/** M5 coaster palette entries in dock order (legacy 7 followed by specials 4). */
export const COASTER_PIECE_KINDS: readonly TrackPieceKind[] = TRACK_PIECE_KINDS;

/**
 * M3 coaster picker state, kept SEPARATE from the M2 `BuildToolMode` union so
 * the M2 HUD/build contracts compile unchanged. When `active` is true, map
 * clicks route to the coaster builder with `pieceType`; the first piece uses
 * `heading` (R cycles BUILD_ROTATIONS), subsequent headings follow the chain.
 */
export interface CoasterPickerState {
  /** True when the coaster build tool/palette is active. */
  readonly active: boolean;
  /** Currently selected track piece to place on the next valid tile. */
  readonly pieceType: TrackPieceType;
  /** Base heading for the first piece (BuildRotation; 0=N, 90=E, 180=S, 270=W). */
  readonly heading: BuildRotation;
}

/**
 * M3 HUD aggregate state: the M2 `BuildParkState` plus the separate coaster
 * picker and read-only coaster/train summary. Lane 3 may widen `HudOverlay`
 * to render this in T3.3 without changing the M2 contract.
 */
export interface CoasterParkState extends BuildParkState {
  /** Coaster palette/picker state. */
  readonly coaster: CoasterPickerState;
  /** Current builder chain length in pieces (0 when empty). */
  readonly coasterNodeCount: number;
  /** True once the chain is a closed circuit. */
  readonly coasterClosed: boolean;
  /** Ratings of the closed coaster, or null while open/empty. */
  readonly coasterRatings: CoasterRatings | null;
  /** Current test-train state, or null when no coaster/train. */
  readonly trainState: TrainState | null;
  /** Current test-train speed in m/s (0 when idle/stalled/completed or null). */
  readonly trainSpeed: number;
}

// =============================================================================
// Milestone 4 — Ride operations, queues, boarding & lifecycle (T4.0 contract)
// =============================================================================
//
// This section is strictly additive and backward-compatible with M1–M3. Until
// T4.1 lands, the existing concrete classes keep implementing only their M3
// contracts (`WorldMap implements CoasterMap`, `GuestManager implements
// GuestManager`) so every existing implementation and test compiles and runs
// unchanged. T4.1 widens the same classes to the additive M4 contracts below:
//   • `WorldMap` implements `RideMap` (extends `CoasterMap`);
//   • `GuestManager` implements `RideGuestManager` (extends `GuestManager`);
//   • `CoasterOperations` is a new controller class
//     (src/core/coaster/CoasterOperations.ts, T4.1).
//
// -----------------------------------------------------------------------------
// M4 OWNERSHIP, CONSTRUCTION ORDER & FIXED-STEP ORDER (no cyclic ownership)
// -----------------------------------------------------------------------------
// Construction by the Lane 3 app loop (src/main.ts):
//
//   const world      = new WorldMap();                    // RideMap in T4.1
//   const economy    = new EconomyManager();
//   const guests     = new GuestManager(world, economy, { seed: 7 }); // RideGuestManager in T4.1
//   const builder    = new CoasterBuilder(world);
//   const physics    = new CoasterPhysics();              // unchanged M3 class
//   const operations = new CoasterOperations(world, economy, physics);
//   operations.bindGuests(guests);                        // ONE-WAY reference: operations → guests
//
// Exclusive ownership (no object owns another object's state, and there are no
// constructor-time mutual references):
//   • WorldMap/RideMap owns terrain, paths, stalls, track occupancy, and the
//     immutable `RideEntranceExit` booth entities + booth tile occupancy.
//   • EconomyManager owns cash and the ledger; only operations credits fares
//     (`earn(..., 'ride-ticket', ...)`), only GuestManager credits stall sales.
//   • GuestManager owns guest records, needs, PRNG and movement. It holds NO
//     reference to CoasterOperations. It only exposes additive command methods
//     (`RideGuestManager`) which operations calls; standalone GuestManager
//     behaviour (M2/M3) never changes because nothing calls those methods.
//   • CoasterBuilder owns the track chain and closed `Coaster` snapshots.
//   • CoasterPhysics owns the circuit/train simulation (unchanged M3 API).
//   • CoasterOperations owns ride lifecycle phase, booth delegation, FIFO queue
//     membership, boarding/riding batches, batch/event ids, recovery timer and
//     ride stats. Its only cross-reference is the optional `RideGuestManager`
//     set by `bindGuests()`, which is one-way (GuestManager never points back).
//
// Fixed simulation step (dt = PHYSICS_DT = 0.016 s, exactly the M3 step order
// with operations inserted between guests and physics):
//
//   guests.tick(PHYSICS_DT);      // 1. move guests / update needs; 'to-ride' arrivals stop at access tile
//   operations.tick(PHYSICS_DT);  // 2. settle train outcome, recovery, enqueue FIFO, board/dispatch, invite
//   physics.tick(PHYSICS_DT);     // 3. advance the dispatched train (no-op when idle/completed/stalled)
//
// Every step is deterministic: no randomness, no wall-clock time, stable
// iteration in guest-creation order / queue order / slot order. Invalid
// (non-finite or non-positive) `dt` is ignored completely by `tick(dt)`.
//
// Standalone M3 test runs BEFORE opening are preserved:
//   • `CoasterPhysics` keeps its M3 API and default `autoDispatch: true`; a
//     closed circuit still auto-dispatches the free test train and
//     `physics.tick(PHYSICS_DT)` advances it even with CoasterOperations bound.
//   • While `operations.phase === 'closed'`, operations never dispatches,
//     boards, credits fares, recovers or otherwise interferes with the train:
//     the M3 free test run (auto-dispatch or explicit `physics.dispatch()`)
//     runs/stalls/completes exactly as in M3. `open()` resets the train to
//     'idle' at station and takes over dispatching. While open, operations is
//     the sole dispatcher. `close()`/`reset()` reset the train to idle.
//   • Standalone M3 tests that never construct CoasterOperations are untouched.

// -----------------------------------------------------------------------------
// M4 constants (locked)
// -----------------------------------------------------------------------------

/** Hard FIFO queue capacity per ride (12 guests). */
export const RIDE_QUEUE_MAX = 12;

/** Hard maximum number of guests boarded onto one train dispatch (6 guests). */
export const RIDE_BOARDING_CAPACITY = 6;

/** Whole-dollar ticket fare credited exactly once per boarded guest ($10). */
export const RIDE_TICKET_PRICE = 10;

/** Ledger label passed to `EconomyManager.earn` for each ride ticket credit. */
export const RIDE_TICKET_LABEL = 'Coaster ride ticket';

/** Seconds a boarding batch stages at the platform before it boards and dispatches. */
export const RIDE_BOARDING_SECONDS = 1.0;

/** Seconds an open ride stays in the 'stalled' phase before auto-recovering to 'open'. */
export const RIDE_STALL_RECOVERY_SECONDS = 2.0;

/** Maximum completed ride cycles operations invites a single guest to take (1 per visit). */
export const RIDE_MAX_RIDES_PER_GUEST = 1;

/** Post-ride needs formula constants (applied once per completed ride, clamped to [0, 1]). */
export const RIDE_HAPPINESS_BASE = 0.08;
export const RIDE_HAPPINESS_PER_EXCITEMENT = 0.12;
export const RIDE_NAUSEA_PER_RATING = 0.10;
export const RIDE_HUNGER_DELTA = 0.06;
export const RIDE_THIRST_DELTA = 0.08;
export const RIDE_ENERGY_COST = 0.05;

// -----------------------------------------------------------------------------
// Ride entrance/exit booths
// -----------------------------------------------------------------------------

/** Kind of a ride booth. Booth tiles are non-walkable and terrain-protected. */
export type RideBoothKind = 'entrance' | 'exit';

/**
 * One ride booth occupying a single 1×1 tile. `rotation` uses the existing
 * `BuildRotation` compass convention (0=N/−Z, 90=E/+X, 180=S/+Z, 270=W/−X) and
 * points at the walkable `accessTile` exactly like a stall's `serviceTile`:
 *   0° → (pos.x, pos.z − 1); 90° → (pos.x + 1, pos.z);
 *   180° → (pos.x, pos.z + 1); 270° → (pos.x − 1, pos.z).
 * `accessTile` is guaranteed in bounds and walkable (`'path'`/`'entrance'`)
 * and connected to the park entrance at placement time; occupied booth tiles
 * cannot be overwritten or terrain-edited, so the connection stays valid.
 */
export interface RideBooth {
  readonly kind: RideBoothKind;
  /** Occupied 1×1 booth tile. */
  readonly pos: GridPos;
  /** Facing rotation; determines `accessTile`. */
  readonly rotation: BuildRotation;
  /** Walkable tile in front of the booth (entrance queue entry / exit landing). */
  readonly accessTile: GridPos;
}

/**
 * Both booths belonging to one closed coaster ride, owned by `RideMap`
 * (`WorldMap` in T4.1). Immutable read-only entity.
 *
 * Tile occupancy: `entrance.pos` has `occupancy === 'ride-entrance'`;
 * `exit.pos` has `occupancy === 'ride-exit'`. Both are non-walkable, cannot be
 * overwritten by path/stall/track placements and are protected from terrain
 * edits by the existing occupied-tile rule (any occupancy !== 'empty'). Guests
 * walk on the connected path to `entranceAccess`, queue there, and after the
 * ride are released at `exitAccess`.
 */
export interface RideEntranceExit {
  /** 1-based creation id, monotonic per RideMap instance (placement order). */
  readonly id: number;
  /** Closed `Coaster.id` these booths serve. */
  readonly rideId: number;
  /** Entrance booth (tile occupancy `'ride-entrance'`). */
  readonly entrance: RideBooth;
  /** Exit booth (tile occupancy `'ride-exit'`). */
  readonly exit: RideBooth;
  /** Convenience copy of `entrance.accessTile` (walkable queue-entry tile). */
  readonly entranceAccess: GridPos;
  /** Convenience copy of `exit.accessTile` (walkable post-ride landing tile). */
  readonly exitAccess: GridPos;
}

/**
 * Booth placement extension of `CoasterMap`. Implemented by the same `WorldMap`
 * class in T4.1 (additive methods; M2/M3 behaviour unchanged). WorldMap never
 * moves money; operations/app checks affordability (booths are free in M4) and
 * calls these methods only from `CoasterOperations`.
 *
 * Placement rules for `canPlaceRideEntranceExit(rideId, entrancePos,
 * entranceRotation, exitPos, exitRotation)` — true iff ALL hold:
 *   1. `rideId` is a positive integer and no `RideEntranceExit` already exists
 *      for that `rideId`;
 *   2. both booth positions are integer in-bounds tiles, each with
 *      `occupancy === 'empty'` and `surface !== 'water'` (dry), and the two
 *      positions are distinct tiles;
 *   3. each booth's access tile (see `RideBooth` rotation rule) is in bounds,
 *      walkable (`'path'` or `'entrance'`) and connected to the park entrance
 *      through connected 4-neighbour `'path'`/`'entrance'` tiles (the same
 *      connectivity rule as stall `serviceTile`). Entrance and exit access
 *      tiles may be the same path tile or different path tiles.
 * `placeRideEntranceExit(...)` on a placeable request:
 *   • sets `entrancePos` occupancy = `'ride-entrance'` and `exitPos` occupancy
 *     = `'ride-exit'` ATOMICALLY (both or neither), leaving terrain/corners/
 *     surface untouched;
 *   • registers a frozen `RideEntranceExit` (ascending 1-based `id`, copies of
 *     pos/access tiles, and `entranceAccess`/`exitAccess` shortcuts);
 *   • bumps `revision` by exactly 1 and returns the entity.
 * On failure it returns `null` with no mutation and no revision bump.
 * `clearRideEntranceExit(rideId)` removes the pair and resets both booth tiles
 * to `'empty'`, bumping `revision` by 1 and returning true; unknown rideId
 * returns false with no mutation. `getRideEntranceExits()` lists entities in
 * creation order as a live read-only view; consumers must not mutate the array
 * or entities/coordinates.
 */
export interface RideMap extends CoasterMap {
  /** True iff both booths can be placed for `rideId` per the rules above. */
  canPlaceRideEntranceExit(
    rideId: number,
    entrancePos: GridPos,
    entranceRotation: BuildRotation,
    exitPos: GridPos,
    exitRotation: BuildRotation,
  ): boolean;

  /** Atomically places both booths; returns the pair or `null` with no mutation/revision bump. */
  placeRideEntranceExit(
    rideId: number,
    entrancePos: GridPos,
    entranceRotation: BuildRotation,
    exitPos: GridPos,
    exitRotation: BuildRotation,
  ): RideEntranceExit | null;

  /** Clears the booth pair for `rideId` back to empty tiles (bumps revision once). */
  clearRideEntranceExit(rideId: number): boolean;

  /** Booth pair for `rideId`, or `null` when none / out of range. */
  getRideEntranceExit(rideId: number): RideEntranceExit | null;

  /** All booth pairs in creation order (live read-only view; consumers must not mutate). */
  getRideEntranceExits(): readonly RideEntranceExit[];
}

// -----------------------------------------------------------------------------
// Guest commands used by CoasterOperations (one-way binding)
// -----------------------------------------------------------------------------

/**
 * Additive M4 guest-manager contract. `GuestManager` (T4.1) implements this
 * extended interface; M3 consumers only need the inherited `GuestManager`
 * read+tick surface. GuestManager NEVER holds a reference to CoasterOperations:
 * CoasterOperations owns the one-way binding and issues these commands.
 *
 * Guest state behaviour in `GuestManager.tick(dt)` once M4 lands:
 *   • needs drift continues for every state with the M2 per-second rates;
 *   • `'entering'`, `'wandering'`, `'to-stall'`, `'using-stall'`, `'leaving'`
 *     behave exactly as in M2 except that `'entering'`/`'wandering'` can be
 *     commandeered into `'to-ride'` by `sendGuestToRide`;
 *   • `'to-ride'` follows its assigned path to the ride's `entranceAccess`
 *     tile; on arrival it stops at that tile centre and stays `'to-ride'`
 *     awaiting `enqueueRideGuest` or `releaseRideGuest` (no autonomous action);
 *   • `'in-queue'`, `'boarding'` and `'riding'` are stationary at their
 *     current tile centre (`entranceAccess` until release/exit), do not move,
 *     do not visit stalls and do not leave; only operations transitions them;
 *   • standalone GuestManager (no operations commands) never enters M4 states,
 *     so all M2/M3 guest behaviour and tests are preserved.
 *
 * M4 `Guest` fields (`targetRideId`, `queuePosition`, `boardingBatchId`,
 * `boardingSlot`, `ridesCompleted`) are always populated by T4.1 with defaults
 * `null`/`null`/`null`/`null`/`0`. Guest records are never removed by these
 * commands; only the normal M2 `'leaving'` removal at the park entrance removes
 * a guest. Positions for `'in-queue'`/`'boarding'`/`'riding'` are the
 * `entranceAccess` tile centre; post-ride `'wandering'` position is the
 * `exitAccess` tile centre.
 *
 * Determinism: all methods validate ids/args, return false with no mutation on
 * rejected state/args, and are pure state transitions (no PRNG use, no map
 * mutation). Each successful transition updates only the addressed guest.
 */
export interface RideGuestManager extends GuestManager {
  /**
   * Commands a guest in `'entering'` or `'wandering'` (with
   * `targetRideId === null`) to walk to `entranceAccess` for `rideId`.
   * On success: clears `targetStallId`, sets `state = 'to-ride'`,
   * `targetRideId = rideId`, assigns a deterministic A* route over connected
   * walkable tiles (when no route exists returns false and leaves the guest
   * unchanged). If already on `entranceAccess`, the path is empty and the guest
   * waits there in `'to-ride'`. Returns true iff the guest entered `'to-ride'`.
   */
  sendGuestToRide(guestId: number, rideId: number, entranceAccess: GridPos): boolean;

  /**
   * Enqueues a guest that has arrived at the ride entrance access tile.
   * Requires the guest to be in `'to-ride'` for `rideId` with its route
   * finished at the access tile. On success: `state = 'in-queue'`,
   * `queuePosition = queuePosition` (0-based tail index supplied by
   * operations), `targetRideId = rideId`, tile/position fixed at access centre.
   */
  enqueueRideGuest(guestId: number, rideId: number, queuePosition: number): boolean;

  /**
   * Moves a guest from the FIFO queue into the boarding batch.
   * Requires `state === 'in-queue'` and `targetRideId === rideId`. On success:
   * `state = 'boarding'`, `queuePosition = null`, `boardingBatchId = batchId`,
   * `boardingSlot = slot` (0..5), position stays at access centre.
   */
  startBoardingGuest(
    guestId: number,
    rideId: number,
    batchId: number,
    slot: number,
  ): boolean;

  /**
   * Boards a staging guest onto the train when the batch dispatches.
   * Requires `state === 'boarding'`, `targetRideId === rideId` and
   * `boardingBatchId === batchId`. On success: `state = 'riding'`, keeps batch
   * id and slot, position fixed at access centre. Fare crediting is done by
   * CoasterOperations exactly once per successful `boardRideGuest`.
   */
  boardRideGuest(guestId: number, rideId: number, batchId: number): boolean;

  /**
   * Completes a ride cycle for a `'riding'` guest and releases them at
   * `exitAccess` (guaranteed walkable). Requires `state === 'riding'` and
   * `targetRideId === rideId`. Applies the locked post-ride needs formula with
   * the coaster's ratings (all results clamped to [0, 1]):
   *   happiness ← clamp01(happiness + RIDE_HAPPINESS_BASE
   *                        + RIDE_HAPPINESS_PER_EXCITEMENT * excitement / 10)
   *   nausea    ← clamp01(nausea + RIDE_NAUSEA_PER_RATING * nauseaRating / 10)
   *   hunger    ← clamp01(hunger + RIDE_HUNGER_DELTA)
   *   thirst    ← clamp01(thirst + RIDE_THIRST_DELTA)
   *   energy    ← clamp01(energy − RIDE_ENERGY_COST)
   * where `excitement = ratings.excitement` and `nauseaRating = ratings.nausea`
   * (both 0..10). Increments `ridesCompleted` by 1; sets `state = 'wandering'`,
   * clears all ride fields (`targetRideId/queuePosition/boardingBatchId/
   * boardingSlot = null`), `targetStallId = null`, tile/position at
   * `exitAccess` centre, empty path. Returns true iff transitioned; false when
   * wrong state/ride or `exitAccess` is not walkable (guest unchanged).
   */
  completeRideGuest(
    guestId: number,
    rideId: number,
    exitAccess: GridPos,
    ratings: CoasterRatings,
  ): boolean;

  /**
   * Safely releases ANY ride-bound guest (`'to-ride'`, `'in-queue'`,
   * `'boarding'` or `'riding'`) targeting `rideId` back to `'wandering'`
   * without post-ride bonuses (used by `close()` and stalled-train recovery):
   *   • landing tile = `landingTile` if it is in-bounds and walkable, else the
   *     guest's current tile if walkable, else the park entrance tile (always
   *     walkable) — so release NEVER strands or removes a guest;
   *   • sets `state = 'wandering'`, clears all ride fields and `targetStallId`,
   *     empty path, tile/position at landing tile centre; needs and
   *     `ridesCompleted` unchanged; guest stays in `guestCount`/`getGuests()`.
   * Returns true iff the guest was released; false (no mutation) when the
   * guest is unknown or not ride-bound for `rideId`.
   */
  releaseRideGuest(guestId: number, rideId: number, landingTile: GridPos): boolean;
}

// -----------------------------------------------------------------------------
// Ride operation phases, stats and read-only views
// -----------------------------------------------------------------------------

/**
 * Ride lifecycle phase.
 *   - 'closed':  not accepting guests or boarding; standalone M3 test runs are
 *                allowed to run freely through CoasterPhysics; queue/boarding/
 *                riding are empty;
 *   - 'open':    operations invites guests, enqueues FIFO, stages/boards up to
 *                6 per dispatch, dispatches the train when a batch completes
 *                boarding, credits fares at dispatch and settles post-ride;
 *   - 'stalled': an open run's train reached `state === 'stalled'`; the riding
 *                batch was aborted/released at the exit access tile, the train
 *                was reset to 'idle' at station, and after
 *                `stallRecoveryRemainingSeconds` seconds the phase returns to
 *                'open' automatically (no new open event id; queue is kept).
 */
export type RidePhase = 'closed' | 'open' | 'stalled';

/**
 * Aggregate post-ride/operation statistics owned by CoasterOperations. All
 * counters start at 0 and only increase (never reset except `reset()`), whole
 * dollars for revenue.
 */
export interface RideStats {
  /** Total guests boarded onto the train; equals total ticket fares credited. */
  readonly boardings: number;
  /** Number of completed ride cycles (train returned to station 'completed'). */
  readonly completedRides: number;
  /** Total guests that completed a ride (post-ride needs applied). */
  readonly ridersCompleted: number;
  /** Total boarded riders released early by close()/stall recovery (no post-ride bonus). */
  readonly abortedRiders: number;
  /** Total whole-dollar ticket revenue credited (`boardings * RIDE_TICKET_PRICE`). */
  readonly revenue: number;
  /** Number of open runs that ended in `'stalled'`. */
  readonly stalledRuns: number;
  /** Riders on the most recently completed cycle (0 before any completion). */
  readonly lastRideRiders: number;
  /** `train.elapsedSeconds` of the most recently completed cycle (0 before any completion). */
  readonly lastRideDurationSeconds: number;
  /** `train.stats` snapshot of the most recently completed cycle, or null before any completion. */
  readonly lastRideStats: TrainStats | null;
}

/**
 * World-space facility positions for one `RideEntranceExit`, computed through
 * `RideMap.tileToWorld` (tile centres at mean terrain elevation). Read-only
 * input for Lane 2 renderer/particles (booth meshes, confetti origin) and Lane
 * 3 inspector fades. Frozen snapshot; consumers must not mutate.
 */
export interface RideFacilityPosition {
  /** Closed coaster id served by this booth pair. */
  readonly rideId: number;
  /** `RideEntranceExit.id`. */
  readonly entranceExitId: number;
  /** World-space centre of the entrance booth tile. */
  readonly entrance: WorldPoint;
  /** World-space centre of the exit booth tile. */
  readonly exit: WorldPoint;
  /** World-space centre of `entranceAccess`. */
  readonly entranceAccess: WorldPoint;
  /** World-space centre of `exitAccess`. */
  readonly exitAccess: WorldPoint;
  /** Entrance booth facing rotation. */
  readonly entranceRotation: BuildRotation;
  /** Exit booth facing rotation. */
  readonly exitRotation: BuildRotation;
}

/**
 * Narrow read-only input for Lane 2's `ParticleSystem` / renderer.
 * `CoasterOperations` implements this (and `RideInspectorView`).
 *
 * Confetti contract: `openEventId` starts at 0 and increments by exactly 1 on
 * every successful `CoasterOperations.open()` (closed → open; not on close,
 * not on automatic stalled recovery). The renderer/particles cache the last
 * seen id and, when it changes to a larger value, emit ONE pooled confetti
 * burst at the facility positions whose `rideId === openedRideId` (entrance
 * and exit booths), then remember the new id. `getFacilityPositions()` returns
 * every placed booth pair in creation order. Callers MUST treat the returned
 * array and items as read-only.
 */
export interface RideParticleView {
  /** Monotonic open-event id: 0 initially, +1 per successful `open()`. */
  readonly openEventId: number;
  /** Coaster id of the most recent successful `open()`, or null before any open. */
  readonly openedRideId: number | null;
  /** World positions of all placed `RideEntranceExit` pairs (creation order, read-only). */
  getFacilityPositions(): readonly RideFacilityPosition[];
}

/**
 * Read-only operations snapshot for Lane 3's Ride Inspector card. Exposes the
 * live ride lifecycle, queue/boarding/riding state, train/coaster refs, event
 * id, stats and facility positions; exposes NO mutators (the app loop owns the
 * `CoasterOperations` controller). Also aliased as `RideOperationsView`.
 */
export interface RideInspectorView extends RideParticleView {
  /** Lifecycle phase. */
  readonly phase: RidePhase;
  /** Closed coaster id currently loaded in CoasterPhysics, or null. */
  readonly rideId: number | null;
  /** Booth pair for the current loaded coaster, or null when not placed. */
  readonly entranceExit: RideEntranceExit | null;
  /** Current closed coaster snapshot (physics.coaster), or null. */
  readonly coaster: Coaster | null;
  /** Current train snapshot (physics.train), or null. */
  readonly train: CoasterTrain | null;
  /** Fixed fare per boarded guest in whole dollars (`RIDE_TICKET_PRICE`, 10). */
  readonly ticketPrice: number;
  /** Queue capacity (`RIDE_QUEUE_MAX`, 12). */
  readonly queueCapacity: number;
  /** Current FIFO queue length (0..12). */
  readonly queueLength: number;
  /** Queued guest ids front-to-back (read-only; index 0 is the next to board). */
  readonly queueGuestIds: readonly number[];
  /** Boarding batch capacity (`RIDE_BOARDING_CAPACITY`, 6). */
  readonly boardingCapacity: number;
  /** Current boarding batch id, or null when no batch is staging. */
  readonly boardingBatchId: number | null;
  /** Current staging boarding guest count (0..6). */
  readonly boardingCount: number;
  /** Staging boarding guest ids in slot order (0..5). */
  readonly boardingGuestIds: readonly number[];
  /** Seconds left in the current boarding staging timer (0 when none). */
  readonly boardingRemainingSeconds: number;
  /** Batch id of the currently riding guest group, or null when train empty. */
  readonly ridingBatchId: number | null;
  /** Number of guests currently riding (0..6). */
  readonly ridingCount: number;
  /** Riding guest ids in slot order. */
  readonly ridingGuestIds: readonly number[];
  /** Recovery seconds remaining in the 'stalled' phase (0 when not stalled). */
  readonly stallRecoveryRemainingSeconds: number;
  /** Cumulative ride/post-ride stats. */
  readonly stats: RideStats;
}

/** Alias emphasizing that `RideInspectorView` is the read-only operations view. */
export type RideOperationsView = RideInspectorView;

/**
 * Ride operations controller contract. Concrete class (T4.1):
 *
 *   // src/core/coaster/CoasterOperations.ts
 *   import type { CoasterOperations as CoasterOperationsContract } from '../types.ts';
 *   export class CoasterOperations implements CoasterOperationsContract {
 *     constructor(
 *       map: RideMap,
 *       economy: EconomyManagerContract,
 *       physics: CoasterPhysicsContract,
 *     ) { ... }
 *   }
 *
 * It also extends `RideInspectorView` (therefore `RideParticleView`), so the
 * same instance is the read-only input for the Inspector and particles.
 *
 * -----------------------------------------------------------------------------
 * QUEUE, BOARDING & RIDING (deterministic, FIFO, max 12 / max 6)
 * -----------------------------------------------------------------------------
 *   • Queue: FIFO array of guest ids, front at index 0, hard max 12. Enqueue
 *     order is arrival order; guests arriving on the same tick enqueue in
 *     guest-creation/array order (stable). `enqueueRideGuest(..., queuePosition)`
 *     receives the tail index (`queue.length` before push). No guest is ever
 *     enqueued when `queue.length >= 12`; a `'to-ride'` guest arriving at a
 *     full queue stays waiting at the access tile in `'to-ride'` (invitations
 *     are capped so the queue cannot overflow; see below).
 *   • Boarding staging: when open, no riding batch, no boarding batch, train not
 *     running and queue non-empty, operations starts a new batch: increments a
 *     1-based monotonic `batchId`, removes up to `min(6, queue.length)` guests
 *     from the queue FRONT in FIFO order, assigns slots 0..n-1 in that order
 *     via `startBoardingGuest`, and sets boarding timer =
 *     `RIDE_BOARDING_SECONDS`. While staging, no other batch starts.
 *   • Dispatch: while staging and train not running, the boarding timer
 *     decrements by dt; at <= 0 operations calls `physics.dispatch()` first.
 *     Only if dispatch succeeds does it, for each staging guest in slot order,
 *     call `boardRideGuest` (state → `'riding'`); for every guest for which
 *     `boardRideGuest` returns true, credit exactly ONE fare with
 *     `economy.earn(RIDE_TICKET_PRICE, 'ride-ticket', RIDE_TICKET_LABEL)`,
 *     increment `stats.boardings`/`stats.revenue`, and move the guest to the
 *     riding group (a guest rejected by `boardRideGuest` is excluded and
 *     released at `exitAccess` without a fare; staging then clears). If
 *     dispatch fails (e.g. external test run still running), the batch stays
 *     staged with timer 0 and retries next tick; no fare is credited before
 *     successful dispatch. Thus every boarded guest is charged exactly one
 *     fare, and unboarded/released guests pay 0.
 *   • Riding: train is running; no boarding/staging until the train settles
 *     (`'completed'` or `'stalled'`). When settled 'completed': for each riding
 *     guest in slot order call `completeRideGuest(id, rideId, exitAccess,
 *     coaster.ratings)`; increment `stats.completedRides`,
 *     `stats.ridersCompleted += riders`, set `stats.lastRideRiders`,
 *     `stats.lastRideDurationSeconds = train.elapsedSeconds`,
 *     `stats.lastRideStats = train.stats`; clear riding; `physics.reset()`
 *     returns train to idle at station. No additional fare is credited.
 *   • Guest invitations (deterministic, no PRNG): each open tick, after enqueue
 *     and boarding start, scan `guests.getGuests()` in creation/array order.
 *     Pending count = number of guests `'to-ride'` for this ride + queue
 *     length. While pending < 12, invite the first eligible guests: state
 *     `'wandering'`, `targetRideId === null`, and
 *     `(ridesCompleted ?? 0) < RIDE_MAX_RIDES_PER_GUEST` (one ride per guest
 *     visit). Invitation calls `sendGuestToRide(id, rideId, entranceAccess)`;
 *     on true pending += 1. Because pending = `'to-ride'` + queue is capped at
 *     12 and enqueue preserves that sum, the FIFO queue never exceeds 12 and
 *     every invited guest can eventually enqueue (no stuck/excess guests).
 *     Guests in `'entering'`, `'to-stall'`, `'using-stall'`, `'leaving'`,
 *     queue/boarding/riding states are not invited; after a completed ride a
 *     guest is back in `'wandering'` at `exitAccess` with `ridesCompleted = 1`
 *     and resumes M2 stall/leave behaviour.
 *
 * -----------------------------------------------------------------------------
 * OPENING / CLOSING / STALLED RECOVERY (guest release, no lost guests)
 * -----------------------------------------------------------------------------
 *   • `canOpen()` is true iff `phase === 'closed'`, `physics.coaster !== null`
 *     and `map.getRideEntranceExit(physics.coaster.id) !== null` (both booths
 *     placed and connected).
 *   • `open()`: returns false (no mutation) unless `canOpen()`. On success:
 *     phase = 'open'; `openEventId += 1`; `openedRideId = coaster.id`;
 *     clears any stale queue/boarding/riding; calls `physics.reset()` (the
 *     train parks idle at station, stopping any pre-opening M3 test run and
 *     taking over dispatch); recovery timer = 0; returns true.
 *   • `close()`: returns false when already `'closed'`. Otherwise (from 'open'
 *     or 'stalled') releases EVERY ride-bound guest for the active ride id back
 *     to GuestManager via `releaseRideGuest` (in stable guest-creation order):
 *       - `'to-ride'` guests → landing = their current walkable tile;
 *       - `'in-queue'`/`'boarding'` guests → landing = `entranceAccess`
 *         (unboarded, so no fare was ever credited; no stat change);
 *       - `'riding'` guests → landing = `exitAccess`, `stats.abortedRiders +=
 *         count` (fare already credited at boarding is kept; no refund, no
 *         post-ride bonus). If `'stalled'`, no riding group exists (already
 *         released when the stall was detected).
 *     Clears queue, boarding, riding, batch ids and stall timer; calls
 *     `physics.reset()` to park the train idle; phase = 'closed'; preserves
 *     `openEventId`, `openedRideId` and `stats`. Returns true. No guest record
 *     is removed or stranded: all released guests remain active in
 *     `GuestManager.getGuests()`/`guestCount` (state `'wandering'` on a
 *     walkable tile).
 *   • `'stalled'` detection: during `operations.tick`, if a riding batch
 *     exists and `physics.train.state === 'stalled'` (or train is unexpectedly
 *     missing/idle after being running, treated as abort):
 *       - release every riding guest via `releaseRideGuest(id, rideId,
 *         exitAccess)` (aborted; no post-ride bonus);
 *       - `stats.stalledRuns += 1` for an actual `'stalled'` train,
 *         `stats.abortedRiders += riders`;
 *       - clear the riding group; call `physics.reset()` (train idle at
 *         station); phase = 'stalled';
 *         `stallRecoveryRemainingSeconds = RIDE_STALL_RECOVERY_SECONDS`.
 *       The FIFO queue and any `'to-ride'` guests are kept (waiting guests
 *       stay queued; arriving guests wait in `'to-ride'`). While stalled there
 *       is no enqueue, invitation, boarding or dispatch; all resume when
 *       recovery switches phase back to 'open'.
 *       Each stalled tick decrements `stallRecoveryRemainingSeconds` by dt; at
 *       <= 0 it becomes 0 and phase returns to `'open'` automatically (no new
 *       `openEventId`, no confetti). `close()` during stalled cancels recovery
 *       and releases waiting guests as above.
 *   • Coaster identity change: at the start of `tick`, if phase is not
 *     `'closed'` and (`physics.coaster === null` or its id differs from the
 *     active ride id), operations performs the `close()` release/reset first,
 *     then continues as closed. (M3 app wiring calls `physics.setCoaster` on
 *     closure/undo; booths are keyed by `Coaster.id`.)
 *   • `placeEntranceExit(entrancePos, entranceRotation, exitPos,
 *     exitRotation)`: requires `physics.coaster !== null`, phase `'closed'`
 *     and delegates `map.placeRideEntranceExit(physics.coaster.id, ...)`.
 *     `canPlaceEntranceExit(...)` has the same preconditions without mutation.
 *     `clearEntranceExit()` requires phase `'closed'` and delegates
 *     `map.clearRideEntranceExit(currentRideId)`. All return false/null with no
 *     mutation on invalid preconditions. Booths are free (no economy call).
 *   • `bindGuests(guests)`: one-way binding; accepted only while phase
 *     `'closed'` and queue/boarding/riding are empty; stores the reference (or
 *     clears with null) and returns true; otherwise returns false with no
 *     mutation. Never creates a back-reference.
 *   • `reset()`: safely releases any ride-bound guests (same landing rules),
 *     resets train to idle when a coaster is loaded, clears queue/boarding/
 *     riding/recovery, phase = 'closed', `openEventId = 0`,
 *     `openedRideId = null`, next batch id = 1, and all `stats` to zero.
 *     Map and economy are untouched (fares already credited are not refunded).
 *     Call `operations.reset()`/`close()` before `guests.reset()` so queue ids
 *     never reference cleared guests.
 *
 * -----------------------------------------------------------------------------
 * `tick(dt)` EXACT DETERMINISTIC STEP ORDER
 * -----------------------------------------------------------------------------
 * Non-finite/non-positive dt → return with no state change. Otherwise:
 *   1. Sync coaster identity (force close on null/changed coaster as above).
 *   2. Settle an active riding group from the previous physics tick:
 *      'completed' → post-ride completion/reset; 'stalled' → abort + reset +
 *      enter 'stalled' recovery (increments `stalledRuns`); a missing or
 *      unexpectedly 'idle' train with a riding group → abort + reset + enter
 *      'stalled' recovery WITHOUT incrementing `stalledRuns`.
 *   3. If phase === 'stalled': `stallRecoveryRemainingSeconds -= dt`; if <= 0:
 *      set 0 and phase = 'open' (auto-recovery, no event id bump).
 *   4. If phase === 'open':
 *      a. If a boarding batch is staging and train is not running: decrement
 *         `boardingRemainingSeconds` by dt; if <= 0 and `physics.dispatch()`
 *         succeeds, board the batch in slot order (boardRideGuest, one
 *         `'ride-ticket'` earn + stats per guest), move batch to riding, clear
 *         staging. If dispatch fails keep staging at timer 0.
 *      b. Enqueue arrived guests: scan `guests.getGuests()` in creation order;
 *         for each `'to-ride'` guest for this ride that is ready, while
 *         `queue.length < 12`, call `enqueueRideGuest(id, rideId,
 *         queue.length)` and push returned id onto the queue tail.
 *      c. If no boarding and no riding group, train is not running and queue
 *         non-empty: start a boarding batch (FIFO front, up to 6, slots 0..n-1)
 *         with timer `RIDE_BOARDING_SECONDS`.
 *      d. Invite new guests per the deterministic invitation rule above.
 *   5. If phase is 'closed' or 'stalled': no enqueue, invitations, new boarding
 *      or dispatch (step 3 recovery may have just switched stalled → open, in
 *      which case step 4 runs in this same tick).
 * Note the app loop calls `physics.tick(PHYSICS_DT)` AFTER `operations.tick`,
 * so a train dispatched in step 4a advances on the same fixed step.
 *
 * -----------------------------------------------------------------------------
 * REACHABLE EXAMPLE (base level-3 terrain, PARK_ENTRANCE at (16,0))
 * -----------------------------------------------------------------------------
 *   const world   = new WorldMap();                       // RideMap in T4.1
 *   const economy = new EconomyManager();
 *   const guests  = new GuestManager(world, economy, { seed: 7 });
 *   const builder = new CoasterBuilder(world);
 *   const physics = new CoasterPhysics();                 // M3 autoDispatch test train
 *   const ops     = new CoasterOperations(world, economy, physics);
 *   ops.bindGuests(guests);                               // one-way; true
 *
 *   // 1. Connected footpath column from the park entrance (16,0) to (16,11).
 *   for (let z = 1; z <= 11; z++) world.placePath(16, z);
 *
 *   // 2. Locked 6-piece 3×2 circuit from the M3 contract (station first).
 *   const ring: Array<[number, number, TrackPieceType, BuildRotation]> = [
 *     [11, 10, 'station', 90],
 *     [12, 10, 'turn_right', 90],
 *     [12, 11, 'turn_right', 180],
 *     [11, 11, 'flat', 270],
 *     [10, 11, 'turn_right', 270],
 *     [10, 10, 'turn_right', 0],
 *   ];
 *   for (const [x, z, type, heading] of ring) builder.placePiece(x, z, type, heading);
 *   physics.setCoaster(builder.getCoaster());             // id 1; free M3 test run may start here
 *
 *   // 3. Both booths on empty dry tiles beside the connected path column:
 *   //    entrance booth (15,10) facing east  (90°)  → access (16,10) path ✓
 *   //    exit     booth (17,11) facing west  (270°) → access (16,11) path ✓
 *   const pair = ops.placeEntranceExit({ x: 15, z: 10 }, 90, { x: 17, z: 11 }, 270);
 *   // pair != null: id 1, rideId 1, ride-entrance at (15,10), ride-exit at (17,11),
 *   // entranceAccess { x: 16, z: 10 }, exitAccess { x: 16, z: 11 }
 *
 *   // 4. Before opening: physics still runs the standalone M3 test train (free).
 *   //    Opening parks/reset the train idle and enables guest operations:
 *   ops.open();                                           // true, openEventId === 1
 *
 *   // 5. Fixed-step loop (each 0.016 s while unpaused):
 *   guests.tick(PHYSICS_DT);
 *   ops.tick(PHYSICS_DT);
 *   physics.tick(PHYSICS_DT);
 *
 * The example is reachable: every path tile and both access tiles connect to
 * (16,0) via 4-neighbour 'path'/'entrance' tiles; both booth tiles are empty,
 * dry, in bounds and distinct; the circuit is the locked valid 6-piece ring.
 * For a closing test: `ops.close()` then every queued/boarding/riding guest is
 * back in `guests.getGuests()` as `'wandering'` on a walkable tile, queue length
 * is 0 and the train is idle at station. For stall recovery: a circuit whose
 * train reaches `'stalled'` while open aborts its riders at (17,11)'s access
 * (16,11), resets the train, enters `'stalled'` for
 * `RIDE_STALL_RECOVERY_SECONDS` (2 s), then returns to `'open'` automatically.
 */
export interface CoasterOperations extends RideInspectorView {
  /**
   * One-way binds/unbinds the guest manager operations may command. Accepted
   * (returns true) only while `phase === 'closed'` and queue/boarding/riding
   * are empty; otherwise returns false with no mutation. GuestManager never
   * holds a reference back to CoasterOperations.
   */
  bindGuests(guests: RideGuestManager | null): boolean;

  /** True iff both booths can be placed for the currently loaded coaster (closed phase). */
  canPlaceEntranceExit(
    entrancePos: GridPos,
    entranceRotation: BuildRotation,
    exitPos: GridPos,
    exitRotation: BuildRotation,
  ): boolean;

  /** Places both booths for the current coaster id; null with no mutation on failure. */
  placeEntranceExit(
    entrancePos: GridPos,
    entranceRotation: BuildRotation,
    exitPos: GridPos,
    exitRotation: BuildRotation,
  ): RideEntranceExit | null;

  /** Clears the booth pair for the current coaster id while closed; false otherwise. */
  clearEntranceExit(): boolean;

  /** True iff the ride may open (closed phase, coaster loaded, both booths placed). */
  canOpen(): boolean;

  /**
   * Opens the ride: requires `canOpen()`. Resets the train idle, increments
   * `openEventId`, records `openedRideId` and phase 'open'. Returns true on
   * success, false with no mutation otherwise.
   */
  open(): boolean;

  /**
   * Closes the ride (from 'open' or 'stalled'): releases every queue/boarding/
   * riding/to-ride guest safely back to GuestManager, parks the train idle,
   * clears batches/timer and sets phase 'closed'. Preserves event id/stats.
   * Returns false when already closed.
   */
  close(): boolean;

  /**
   * Advances operations by `dt` seconds in the exact step order documented
   * above. Non-finite or non-positive dt is ignored. Deterministic, no PRNG.
   */
  tick(dt: number): void;

  /** Cold resets operations state, safely releasing ride-bound guests; map/economy untouched. */
  reset(): void;
}

// =============================================================================
// Milestone 5 — Flat rides, scenery, benches & track specials (T5.0 contract)
// =============================================================================
//
// This section is strictly additive and backward-compatible with M1–M4.
// Concrete behaviour lands in T5.1 (`FlatRideManager.ts`, `WorldMap.ts`
// extension, `GuestManager.ts`, `CoasterBuilder.ts`, `CoasterPhysics.ts`),
// T5.2 (`FlatRideRenderer.ts`, `SceneryRenderer.ts`, `CoasterRenderer.ts`) and
// T5.3 (`HudOverlay.ts`, `RideInspector.ts`, `main.ts`).
//
// -----------------------------------------------------------------------------
// M5 OWNERSHIP, WIRING & FIXED-STEP ORDER (deterministic, no cyclic ownership)
// -----------------------------------------------------------------------------
// Construction (Lane 3 app loop):
//
//   const world     = new WorldMap();                    // ParkExpansionMap in T5.1
//   const economy   = new EconomyManager();
//   const guests    = new GuestManager(world, economy, { seed: 7 }); // FlatRideGuestManager in T5.1
//   const builder   = new CoasterBuilder(world);
//   const physics   = new CoasterPhysics();
//   const operations = new CoasterOperations(world, economy, physics);
//   operations.bindGuests(guests);                       // one-way: operations → guests
//   const flatRides = new FlatRideManager(world, economy);
//   flatRides.bindGuests(guests);                        // one-way: flatRides → guests
//
// Ownership:
//   • WorldMap/ParkExpansionMap owns terrain, paths, stalls, track occupancy,
//     coaster booths, scenery entities/occupancy, and flat-ride footprint
//     reservations (`ParkExpansionMap.reserveTiles/releaseTiles`).
//   • FlatRideManager owns flat-ride entities (placement layout, live queue,
//     boarding/cycling state, prices, effective ratings) and flat-ride stats.
//   • GuestManager owns guest records, movement, needs, PRNG and all guest
//     state transitions; it holds NO reference to FlatRideManager or
//     CoasterOperations. FlatRideManager/CoasterOperations issue commands
//     through one-way references.
//   • EconomyManager owns cash/ledger. Placement methods NEVER move money; the
//     app loop checks `canAfford` and calls `spend(cost, 'build', label)` after
//     a successful placement. Only FlatRideManager credits flat-ride fares
//     (`earn(price, 'ride-ticket', FLAT_RIDE_TICKET_LABEL)`), once per boarded
//     rider; only CoasterOperations credits coaster fares.
//
// Fixed simulation step while unpaused (dt = PHYSICS_DT = 0.016 s):
//
//   guests.tick(PHYSICS_DT);       // 1. move guests, needs, bench rest, bench selection
//   flatRides.tick(PHYSICS_DT);    // 2. flat-ride cycles/queues/invites (claims affinity guests)
//   operations.tick(PHYSICS_DT);   // 3. coaster queue/boarding/cycles/invites (remaining guests)
//   physics.tick(PHYSICS_DT);      // 4. advance the dispatched coaster train
//
// M4 standalone app wiring (guests → operations → physics) remains valid when
// no FlatRideManager is constructed. T5.3 main.ts inserts `flatRides.tick`
// before `operations.tick` so the deterministic competition rule below holds.
//
// Deterministic guest competition with the coaster (no PRNG draws):
//   • GuestManager (T5.1) assigns every guest `rideAffinity` from its id:
//       id % 3 === 0 → 'coaster'; id % 3 === 1 → 'flat'; id % 3 === 2 → 'any'.
//     This adds NO draw to the seeded PRNG stream, preserving M2–M4 sequences.
//   • FlatRideManager invites only wandering guests with
//     `rideAffinity !== 'coaster'`, `(ridesCompleted ?? 0) < 1`,
//     `targetRideId === null`, `targetFlatRideId === null`, in creation order.
//     A guest successfully sent enters `'to-ride'` targeting the flat ride, so
//     CoasterOperations (later in the same tick) skips it.
//   • CoasterOperations' existing invitation rule then invites remaining
//     wandering guests (`targetRideId === null`, `ridesCompleted < 1`),
//     including `'coaster'`/`'any'` guests and any flat-affinity guest left
//     over because flat queues were full. Whichever manager claims a guest
//     first owns that guest's `'to-ride'` visit; a guest completes at most one
//     ride cycle per visit (`ridesCompleted` counts coaster + flat rides).
//   • Flat rides iterate in ascending entity id; guests in creation order.
//     Same map/economy/seed/options + ordered dt sequence → identical outcome.
//
// -----------------------------------------------------------------------------
// M5 FLAT RIDE CONSTANTS (locked)
// -----------------------------------------------------------------------------

/** Flat-ride kinds buildable in Milestone 5. */
export type FlatRideType = 'ferris_wheel' | 'swing_carousel' | 'drop_tower';

/** Canonical HUD/test order of flat-ride kinds. */
export const FLAT_RIDE_TYPES: readonly FlatRideType[] = [
  'ferris_wheel',
  'swing_carousel',
  'drop_tower',
];

/** Every flat ride occupies a 2×2 structure footprint (4 tiles, anchor = NW tile). */
export const FLAT_RIDE_FOOTPRINT_SIZE = 2;

/**
 * Whole-dollar build cost per flat ride. Placement methods never deduct cash;
 * the app loop calls `economy.spend(FLAT_RIDE_BUILD_COSTS[type], 'build', ...)`
 * only after a successful placement.
 */
export const FLAT_RIDE_BUILD_COSTS: Readonly<Record<FlatRideType, number>> = {
  ferris_wheel: 1200,
  swing_carousel: 900,
  drop_tower: 1100,
};

/** Default whole-dollar ticket price per flat ride (editable via setTicketPrice). */
export const FLAT_RIDE_DEFAULT_TICKET_PRICES: Readonly<Record<FlatRideType, number>> = {
  ferris_wheel: 6,
  swing_carousel: 5,
  drop_tower: 6,
};

/** Minimum permitted ticket price in whole dollars. */
export const FLAT_RIDE_TICKET_PRICE_MIN = 1;

/** Maximum permitted ticket price in whole dollars. */
export const FLAT_RIDE_TICKET_PRICE_MAX = 20;

/** Maximum riders boarded per flat-ride cycle, keyed by type. */
export const FLAT_RIDE_CAPACITIES: Readonly<Record<FlatRideType, number>> = {
  ferris_wheel: 6,
  swing_carousel: 8,
  drop_tower: 4,
};

/** Hard FIFO queue capacity per flat ride, keyed by type. */
export const FLAT_RIDE_QUEUE_CAPACITIES: Readonly<Record<FlatRideType, number>> = {
  ferris_wheel: 10,
  swing_carousel: 12,
  drop_tower: 10,
};

/** Full ride-cycle duration in simulated seconds, keyed by type. */
export const FLAT_RIDE_CYCLE_SECONDS: Readonly<Record<FlatRideType, number>> = {
  ferris_wheel: 12,
  swing_carousel: 8,
  drop_tower: 10,
};

/** Seconds riders stage at the platform before boarding/starting the cycle (all types). */
export const FLAT_RIDE_BOARDING_SECONDS = 1.0;

/** Ledger label passed to `EconomyManager.earn(..., 'ride-ticket', label)` per flat-ride boarding. */
export const FLAT_RIDE_TICKET_LABEL = 'Flat ride ticket';

/** Flat-ride rider ratings in [0, 10] (same scale as CoasterRatings). */
export interface FlatRideRatings {
  readonly excitement: number;
  readonly intensity: number;
  readonly nausea: number;
}

/** Base (un-boosted) deterministic ratings per flat-ride kind. */
export const FLAT_RIDE_BASE_RATINGS: Readonly<Record<FlatRideType, FlatRideRatings>> = {
  ferris_wheel: { excitement: 4.5, intensity: 2.5, nausea: 1.5 },
  swing_carousel: { excitement: 4.0, intensity: 3.0, nausea: 2.5 },
  drop_tower: { excitement: 5.5, intensity: 5.0, nausea: 3.5 },
};

/** Flat-ride lifecycle phase. */
export type FlatRidePhase = 'idle' | 'boarding' | 'cycling';

/**
 * One rotation's flat-ride layout offsets relative to the anchor tile
 * `(x, z)` (the clicked tile). Offsets are added component-wise: tile
 * `(x + dx, z + dz)`. All flat-ride types share this 2×2 layout:
 *
 *   rotation | footprint offsets           | entrance booth | exit booth | entrance access | exit access
 *   ---------|-----------------------------|----------------|------------|-----------------|------------
 *   0 (N)    | (0,0) (1,0) (0,1) (1,1)     | (0,0)          | (1,0)      | (0,-1)          | (1,-1)
 *   90 (E)   | (0,0) (1,0) (0,1) (1,1)     | (1,0)          | (1,1)      | (2,0)           | (2,1)
 *   180 (S)  | (0,0) (1,0) (0,1) (1,1)     | (1,1)          | (0,1)      | (1,2)           | (0,2)
 *   270 (W)  | (0,0) (1,0) (0,1) (1,1)     | (0,1)          | (0,0)      | (-1,1)          | (-1,0)
 *
 * `footprint` is listed in row-major offset order: (0,0), (1,0), (0,1), (1,1).
 * All four footprint tiles (including the two booth tiles) get occupancy
 * `'flat-ride'`; the two access tiles are outside the footprint and must stay
 * walkable path/entrance tiles. Both booths face `rotation` (access tile is
 * one step in the rotation direction from the booth tile). Rotation 0 = north
 * (−Z), 90 = east (+X), 180 = south (+Z), 270 = west (−X).
 */
export interface FlatRideLayoutOffsets {
  readonly footprint: readonly GridPos[];
  readonly entranceBooth: GridPos;
  readonly exitBooth: GridPos;
  readonly entranceAccess: GridPos;
  readonly exitAccess: GridPos;
}

/** Locked per-rotation layout offsets for every flat ride type (shared 2×2). */
export const FLAT_RIDE_LAYOUTS: Readonly<Record<BuildRotation, FlatRideLayoutOffsets>> = {
  0: {
    footprint: [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 0, z: 1 },
      { x: 1, z: 1 },
    ],
    entranceBooth: { x: 0, z: 0 },
    exitBooth: { x: 1, z: 0 },
    entranceAccess: { x: 0, z: -1 },
    exitAccess: { x: 1, z: -1 },
  },
  90: {
    footprint: [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 0, z: 1 },
      { x: 1, z: 1 },
    ],
    entranceBooth: { x: 1, z: 0 },
    exitBooth: { x: 1, z: 1 },
    entranceAccess: { x: 2, z: 0 },
    exitAccess: { x: 2, z: 1 },
  },
  180: {
    footprint: [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 0, z: 1 },
      { x: 1, z: 1 },
    ],
    entranceBooth: { x: 1, z: 1 },
    exitBooth: { x: 0, z: 1 },
    entranceAccess: { x: 1, z: 2 },
    exitAccess: { x: 0, z: 2 },
  },
  270: {
    footprint: [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 0, z: 1 },
      { x: 1, z: 1 },
    ],
    entranceBooth: { x: 0, z: 1 },
    exitBooth: { x: 0, z: 0 },
    entranceAccess: { x: -1, z: 1 },
    exitAccess: { x: -1, z: 0 },
  },
};

/**
 * One placed flat ride, exposed as a LIVE read-only snapshot owned by
 * `FlatRideManager`. Consumers must not mutate it or its arrays; fields reflect
 * the state after the latest `tick()` / command.
 *
 * Placement rules: anchor `pos` is the 2×2 NW tile; all four `footprint` tiles
 * must be in bounds, `occupancy === 'empty'` and dry (`surface !== 'water'`);
 * `entranceAccess` and `exitAccess` must be in bounds, walkable
 * (`'path'`/`'entrance'`) and connected to the park entrance through connected
 * 4-neighbour walkable tiles. On placement all footprint tiles become
 * `occupancy === 'flat-ride'` and are terrain/overwrite protected.
 *
 * `ratings` are base type ratings; `sceneryBoost` is computed from the map's
 * scenery (see `SceneryView.getSceneryExcitementBoost(footprint)`);
 * `effectiveRatings` copies base intensity/nausea and sets excitement to
 * `round2(clamp(base.excitement + sceneryBoost, 0, 10))`. Post-ride needs use
 * `effectiveRatings` at the moment the cycle completes.
 */
export interface FlatRideEntity {
  /** 1-based creation id, monotonic per FlatRideManager instance (never reused). */
  readonly id: number;
  /** Ride kind. */
  readonly type: FlatRideType;
  /** Anchor tile (NW corner of the 2×2 footprint). */
  readonly pos: GridPos;
  /** Facing rotation (see FLAT_RIDE_LAYOUTS). */
  readonly rotation: BuildRotation;
  /** Four occupied footprint tiles row-major: (0,0),(1,0),(0,1),(1,1) offsets. */
  readonly footprint: readonly GridPos[];
  /** Entrance booth tile within `footprint` (kind 'entrance', rotation = ride rotation). */
  readonly entrance: RideBooth;
  /** Exit booth tile within `footprint` (kind 'exit', rotation = ride rotation). */
  readonly exit: RideBooth;
  /** Walkable tile outside the footprint adjacent to the entrance booth (queue entry). */
  readonly entranceAccess: GridPos;
  /** Walkable tile outside the footprint adjacent to the exit booth (post-ride landing). */
  readonly exitAccess: GridPos;
  /** Riders per cycle (`FLAT_RIDE_CAPACITIES[type]`). */
  readonly capacity: number;
  /** FIFO queue capacity (`FLAT_RIDE_QUEUE_CAPACITIES[type]`). */
  readonly queueCapacity: number;
  /** Full cycle duration in seconds (`FLAT_RIDE_CYCLE_SECONDS[type]`). */
  readonly cycleSeconds: number;
  /** Platform staging duration in seconds (`FLAT_RIDE_BOARDING_SECONDS`). */
  readonly boardingSeconds: number;
  /** Current whole-dollar ticket price in [FLAT_RIDE_TICKET_PRICE_MIN, FLAT_RIDE_TICKET_PRICE_MAX]. */
  readonly ticketPrice: number;
  /** Base ratings (un-boosted). */
  readonly ratings: FlatRideRatings;
  /** Current scenery excitement boost in [0, 1] (rounded to 2 decimals). */
  readonly sceneryBoost: number;
  /** Ratings after scenery boost (excitement boosted/clamped/rounded; intensity/nausea copied). */
  readonly effectiveRatings: FlatRideRatings;
  /** Current lifecycle phase. */
  readonly phase: FlatRidePhase;
  /** Remaining seconds in `'cycling'`; 0 when idle/boarding. */
  readonly cycleTimer: number;
  /** Remaining seconds in `'boarding'`; 0 otherwise. */
  readonly boardingTimer: number;
  /** Current FIFO queue guest ids, front at index 0 (read-only live view). */
  readonly queue: readonly number[];
  /** Current boarding batch id, or null when not boarding. */
  readonly boardingBatchId: number | null;
  /** Staged boarding guest ids in slot order (read-only live view). */
  readonly boardingGuestIds: readonly number[];
  /** Current riding batch id, or null when not cycling. */
  readonly ridingBatchId: number | null;
  /** Riding guest ids in slot order (read-only live view). */
  readonly ridingGuestIds: readonly number[];
}

/** Aggregate flat-ride statistics (whole dollars for revenue). */
export interface FlatRideStats {
  /** Total guests successfully boarded (equals fares credited). */
  readonly boardings: number;
  /** Total completed flat-ride cycles. */
  readonly completedCycles: number;
  /** Total guests that completed a flat-ride cycle (post-ride needs applied). */
  readonly ridersCompleted: number;
  /** Total boarded guests released early by remove/reset without post-ride bonus. */
  readonly abortedRiders: number;
  /** Total whole-dollar ticket revenue credited. */
  readonly revenue: number;
  /** Riders on the most recently completed cycle (0 before any completion). */
  readonly lastCycleRiders: number;
  /** Nominal duration (`cycleSeconds`) of the most recently completed cycle (0 before any). */
  readonly lastCycleDurationSeconds: number;
}

/**
 * World-space facility positions for one flat ride, computed through
 * `ParkExpansionMap.tileToWorld` (mean terrain elevation per tile).
 * `center` is the component-wise arithmetic mean of the four `tileToWorld`
 * positions of the footprint tiles (in footprint row-major order).
 * Read-only input for Lane 2's `FlatRideRenderer` booths/animation origins.
 */
export interface FlatRideFacilityPosition {
  readonly flatRideId: number;
  readonly type: FlatRideType;
  readonly center: WorldPoint;
  readonly rotation: BuildRotation;
  readonly entrance: WorldPoint;
  readonly exit: WorldPoint;
  readonly entranceAccess: WorldPoint;
  readonly exitAccess: WorldPoint;
}

// -----------------------------------------------------------------------------
// M5 SCENERY CONSTANTS, ENTITIES & STATS (locked)
// -----------------------------------------------------------------------------

/** Scenery kinds buildable in Milestone 5. */
export type SceneryType = 'tree_pine' | 'tree_oak' | 'fountain' | 'bench' | 'lamp';

/** Canonical HUD/test order of scenery kinds. */
export const SCENERY_TYPES: readonly SceneryType[] = [
  'tree_pine',
  'tree_oak',
  'fountain',
  'bench',
  'lamp',
];

/** Whole-dollar build cost per scenery item (charged by the app loop after placement). */
export const SCENERY_BUILD_COSTS: Readonly<Record<SceneryType, number>> = {
  tree_pine: 40,
  tree_oak: 50,
  fountain: 200,
  bench: 75,
  lamp: 80,
};

/** Excitement bonus contributed by ONE nearby scenery item (0.1 rating points). */
export const SCENERY_EXCITEMENT_BONUS_PER_ITEM = 0.1;

/** Maximum total scenery excitement bonus (1.0 = 10 nearby items). */
export const SCENERY_EXCITEMENT_BONUS_MAX = 1.0;

/**
 * Scenery influence radius in tiles/world units (4.0). A scenery item counts
 * for an anchor tile when the Euclidean distance between tile indices
 * `Math.hypot(scenery.pos.x − tile.x, scenery.pos.z − tile.z) <= 4.0`.
 * (Tile centres are offset by the same integer amount, so world-centre
 * distance equals tile-index distance.)
 */
export const SCENERY_EXCITEMENT_RADIUS = 4;

/**
 * Scenery excitement boost for an arbitrary set of anchor tiles: each scenery
 * entity is counted at most once if it lies within SCENERY_EXCITEMENT_RADIUS
 * of ANY anchor tile; result is
 * `min(1.0, round2(count * SCENERY_EXCITEMENT_BONUS_PER_ITEM))`.
 * Flat rides pass their 4 footprint tiles; coasters may pass their node tiles.
 */
export const SCENERY_BOOST_FORMULA = 'min(1.0, round2(count * 0.1))' as const;

/** Guest energy level below which wandering guests seek a reachable bench (0.4). */
export const SCENERY_BENCH_ENERGY_THRESHOLD = 0.4;

/** Seconds a guest rests on a bench before resuming wandering (3.0 s). */
export const SCENERY_BENCH_REST_SECONDS = 3.0;

/** Energy recovered per second while resting on a bench (0.1/s; clamped to [0,1]). */
export const SCENERY_BENCH_ENERGY_RECOVERY_PER_SECOND = 0.1;

/**
 * One placed scenery item. Footprint is exactly one tile (`pos`) with
 * `occupancy === 'scenery'`, non-walkable and protected from overwrite/terrain
 * edits. Rotation uses `BuildRotation`; for `bench` it selects the front
 * `serviceTile` exactly like a stall's `serviceTile`:
 *   0° → (x, z−1); 90° → (x+1, z); 180° → (x, z+1); 270° → (x−1, z).
 * For bench placement the service tile must be in bounds, walkable and
 * connected to the entrance; for all other types rotation is purely visual
 * and `serviceTile` is null. Consumers must treat entities read-only.
 */
export interface SceneryEntity {
  /** 1-based creation id, monotonic per ParkExpansionMap instance (placement order). */
  readonly id: number;
  /** Scenery kind. */
  readonly type: SceneryType;
  /** Occupied 1×1 tile. */
  readonly pos: GridPos;
  /** Facing/visual rotation. */
  readonly rotation: BuildRotation;
  /** Walkable front tile for benches, otherwise null. */
  readonly serviceTile: GridPos | null;
  /** Excitement bonus contribution (SCENERY_EXCITEMENT_BONUS_PER_ITEM = 0.1). */
  readonly excitementBonus: number;
}

/** Aggregate scenery counts exposed to Lane 2/3 (read-only snapshot). */
export interface SceneryStats {
  /** Total placed scenery items. */
  readonly total: number;
  /** Counts per scenery type (all five keys present, 0 when none). */
  readonly counts: Readonly<Record<SceneryType, number>>;
}

// -----------------------------------------------------------------------------
// M5 GUEST COMMANDS (implemented by GuestManager in T5.1)
// -----------------------------------------------------------------------------

/**
 * Additive M5 guest-manager contract. `GuestManager` (T5.1) implements this
 * extended interface; M2–M4 consumers only need `GuestManager`.
 *
 * M5 Guest fields (`targetFlatRideId`, `targetSceneryId`, `flatRidesCompleted`,
 * `rideAffinity`) are always populated from T5.1 onward with defaults
 * `null`, `null`, `0` and the deterministic id%3 affinity.
 *
 * Bench behaviour in `GuestManager.tick(dt)` (only when scenery exists):
 *   • Needs drift continues in every state with the M2 rates.
 *   • A wandering guest with `energy < SCENERY_BENCH_ENERGY_THRESHOLD`,
 *     `targetSceneryId === null`, not in any ride state, and no active bench
 *     cooldown picks a reachable bench (ascending scenery id among benches
 *     with a route from the guest tile to `serviceTile`; first reachable id
 *     wins on tie) and enters `'to-bench'` along the A* route.
 *   • On arrival at `serviceTile` it enters `'using-bench'` for
 *     `SCENERY_BENCH_REST_SECONDS`; each tick energy becomes
 *     `clamp01(energy + SCENERY_BENCH_ENERGY_RECOVERY_PER_SECOND * dt)` in
 *     addition to the normal drift. When the rest timer ends it returns to
 *     `'wandering'`, clears `targetSceneryId`, and sets an internal bench
 *     cooldown (8 s) before seeking another bench.
 *   • If the target bench is cleared/unreachable the guest cancels to
 *     `'wandering'` (targetSceneryId null) without teleporting. Standalone
 *     maps with no scenery expose identical M2–M4 behaviour.
 *
 * Flat-ride states reuse the existing `'to-ride'`, `'in-queue'`, `'boarding'`
 * and `'riding'` states with `targetFlatRideId` set and `targetRideId === null`;
 * guest movement/queue/ride fields (`queuePosition`, `boardingBatchId`,
 * `boardingSlot`) apply to whichever ride kind is targeted. Flat-ride commands
 * below NEVER accept/modify coaster-bound guests (`targetRideId !== null`), and
 * M4 `RideGuestManager` commands ONLY accept coaster-bound guests.
 * `ridesCompleted` counts completed coaster AND flat-ride cycles;
 * `flatRidesCompleted` counts flat-ride cycles only.
 */
export interface FlatRideGuestManager extends RideGuestManager {
  /**
   * Commands a guest in `'entering'` or `'wandering'` with
   * `targetRideId === null` and `targetFlatRideId === null` to walk to
   * `entranceAccess` for `flatRideId`. On success: clears `targetStallId` and
   * `targetSceneryId`, sets `state = 'to-ride'`, `targetFlatRideId = flatRideId`,
   * assigns a deterministic A* route over connected walkable tiles (route
   * failure or guest already on `entranceAccess` as in sendGuestToRide; true
   * iff entered `'to-ride'`). Returns false with no mutation otherwise.
   */
  sendGuestToFlatRide(guestId: number, flatRideId: number, entranceAccess: GridPos): boolean;

  /**
   * Enqueues an arrived `'to-ride'` guest targeting `flatRideId` at
   * `queuePosition`: requires route finished at the access tile. On success:
   * `state = 'in-queue'`, `queuePosition = queuePosition`,
   * `targetFlatRideId = flatRideId`, position/tile fixed at access centre.
   */
  enqueueFlatRideGuest(guestId: number, flatRideId: number, queuePosition: number): boolean;

  /**
   * Moves an `'in-queue'` guest targeting `flatRideId` into the boarding batch:
   * on success `state = 'boarding'`, `queuePosition = null`,
   * `boardingBatchId = batchId`, `boardingSlot = slot`, position stays at
   * access centre.
   */
  startBoardingFlatRideGuest(
    guestId: number,
    flatRideId: number,
    batchId: number,
    slot: number,
  ): boolean;

  /**
   * Boards a staging `'boarding'` guest targeting `flatRideId` when its batch
   * dispatches: requires matching `boardingBatchId === batchId`. On success
   * `state = 'riding'`, keeps batch id/slot, position stays at access centre.
   * Fare crediting is done by FlatRideManager exactly once per success.
   */
  boardFlatRideGuest(guestId: number, flatRideId: number, batchId: number): boolean;

  /**
   * Completes a flat-ride cycle for a `'riding'` guest targeting `flatRideId`
   * and releases it at `exitAccess` with the locked post-ride needs formula
   * (identical constants to coasters, using the supplied effective ratings):
   *   happiness ← clamp01(happiness + RIDE_HAPPINESS_BASE
   *                        + RIDE_HAPPINESS_PER_EXCITEMENT * ratings.excitement / 10)
   *   nausea    ← clamp01(nausea + RIDE_NAUSEA_PER_RATING * ratings.nausea / 10)
   *   hunger    ← clamp01(hunger + RIDE_HUNGER_DELTA)
   *   thirst    ← clamp01(thirst + RIDE_THIRST_DELTA)
   *   energy    ← clamp01(energy − RIDE_ENERGY_COST)
   * Increments `ridesCompleted` and `flatRidesCompleted` by 1; sets
   * `state = 'wandering'`, clears all ride fields (`targetRideId`,
   * `targetFlatRideId`, `queuePosition`, `boardingBatchId`, `boardingSlot`)
   * and `targetStallId`/`targetSceneryId`, tile/position at `exitAccess`
   * centre, empty path. Returns true iff transitioned; false when wrong
   * state/ride or `exitAccess` not walkable (guest unchanged).
   */
  completeFlatRideGuest(
    guestId: number,
    flatRideId: number,
    exitAccess: GridPos,
    ratings: FlatRideRatings,
  ): boolean;

  /**
   * Safely releases ANY flat-ride-bound guest (`targetFlatRideId === rideId`
   * in `'to-ride'`, `'in-queue'`, `'boarding'` or `'riding'`) back to
   * `'wandering'` with no post-ride bonus. Landing tile = `landingTile` if in
   * bounds and walkable, else guest's current tile if walkable, else park
   * entrance tile. Clears all ride fields and targetStallId/targetSceneryId,
   * empty path, tile/position at landing tile centre; needs and
   * ridesCompleted/flatRidesCompleted unchanged; guest stays active. Returns
   * true iff released; false (no mutation) for unknown guest, non-flat-bound
   * guest, or different flatRideId.
   */
  releaseFlatRideGuest(guestId: number, flatRideId: number, landingTile: GridPos): boolean;
}

// -----------------------------------------------------------------------------
// M5 READ-ONLY VIEWS, MAP EXTENSION & MANAGER CONTRACTS
// -----------------------------------------------------------------------------

/**
 * Read-only scenery view (implemented by `ParkExpansionMap`/WorldMap in T5.1)
 * consumed by Lane 2's `SceneryRenderer`, Lane 3's build tools and
 * FlatRideManager's boost computation. No mutators.
 */
export interface SceneryView {
  /** All placed scenery in creation order (ascending id), live read-only view. */
  getScenery(): readonly SceneryEntity[];
  /** Scenery occupying tile (x, z), or null. */
  getSceneryAt(x: number, z: number): SceneryEntity | null;
  /** Scenery with the given id, or null. */
  getSceneryById(id: number): SceneryEntity | null;
  /** Aggregate counts snapshot. */
  getSceneryStats(): SceneryStats;
  /**
   * Exact scenery excitement boost for a set of anchor tile coordinates (see
   * SCENERY_BOOST_FORMULA): unique scenery ids within SCENERY_EXCITEMENT_RADIUS
   * of any anchor tile, * 0.1, capped at 1.0, rounded to 2 decimals.
   */
  getSceneryExcitementBoost(tiles: readonly GridPos[]): number;
}

/** Reservation owner dimension for M5 placed objects. */
export type ReservationKind = 'flat-ride' | 'scenery';

/** Current reservation of one tile (read-only record). */
export interface TileReservation {
  readonly kind: ReservationKind;
  readonly ownerId: number;
  readonly pos: GridPos;
}

/**
 * M5 extension of `RideMap`, implemented by `WorldMap` in T5.1.
 *
 * Tile reservation rules (generic footprint support used by FlatRideManager):
 *  - `canReserveTiles(tiles)` is true iff every entry is an integer in-bounds
 *    tile, there are no duplicate coordinates, and every tile currently has
 *    `occupancy === 'empty'` and dry surface (`surface !== 'water'`).
 *  - `reserveTiles(kind, ownerId, tiles)` atomically marks every tile
 *    `occupancy = kind` (`'flat-ride'` or `'scenery'`), records the
 *    `(kind, ownerId)` owner on each tile, bumps `revision` by exactly 1 and
 *    returns true; otherwise no mutation/revision bump and false.
 *  - `releaseTiles(kind, ownerId)` resets every tile currently owned by that
 *    pair to `occupancy = 'empty'`, clears ownership, bumps `revision` by 1
 *    and returns true iff at least one tile was released; else false/no bump.
 *  - `getReservedTiles(kind, ownerId)` returns owned tiles in reservation
 *    order (read-only snapshot); `getReservationAt(x, z)` returns the current
 *    owner record or null.
 *  - All new occupancies are non-walkable and protected from overwrite and
 *    terrain edits by the existing occupied-tile rule; paths/stalls/track/
 *    booths cannot be placed on them and vice versa.
 *
 * Scenery placement (map-owned, like stalls):
 *  - `canPlaceScenery(x, z, type, rotation)` is true iff (x,z) is an integer
 *    in-bounds empty dry tile and, when `type === 'bench'`, the front service
 *    tile (see SceneryEntity rotation rule) is in bounds, walkable
 *    ('path'/'entrance') and connected to the park entrance through connected
 *    4-neighbour walkable tiles. Other scenery types need no access tile.
 *  - `placeScenery` on a placeable request sets occupancy `'scenery'`, records
 *    the reservation (kind `'scenery'`, ownerId = new entity id), registers an
 *    immutable `SceneryEntity` (ascending 1-based id, copy of pos/serviceTile,
 *    rotation, excitementBonus = 0.1), bumps `revision` by exactly 1 and
 *    returns it. On failure returns null with no mutation/revision bump.
 *  - `clearScenery(id)` removes the entity, resets its tile to `'empty'`,
 *    bumps `revision` by 1 and returns true; unknown id returns false with no
 *    mutation. Map revision bumps exactly once per successful
 *    reserve/release/scenery place/clear.
 *  - WorldMap/ParkExpansionMap NEVER moves money; the app loop checks
 *    `canAfford(SCENERY_BUILD_COSTS[type])` and spends after success.
 */
export interface ParkExpansionMap extends RideMap, SceneryView {
  /** True iff every tile is a unique integer in-bounds empty dry tile. */
  canReserveTiles(tiles: readonly GridPos[]): boolean;
  /** Atomically reserves tiles for (kind, ownerId); bumps revision once. */
  reserveTiles(kind: ReservationKind, ownerId: number, tiles: readonly GridPos[]): boolean;
  /** Releases every tile owned by (kind, ownerId); bumps revision once iff any released. */
  releaseTiles(kind: ReservationKind, ownerId: number): boolean;
  /** Owned tiles for (kind, ownerId) in reservation order (read-only). */
  getReservedTiles(kind: ReservationKind, ownerId: number): readonly GridPos[];
  /** Current reservation of tile (x, z), or null. */
  getReservationAt(x: number, z: number): TileReservation | null;

  /** True iff a scenery item can be placed at (x, z) facing `rotation`. */
  canPlaceScenery(x: number, z: number, type: SceneryType, rotation: BuildRotation): boolean;
  /** Places scenery, bumps revision once; returns entity or null with no mutation. */
  placeScenery(
    x: number,
    z: number,
    type: SceneryType,
    rotation: BuildRotation,
  ): SceneryEntity | null;
  /** Removes scenery by id and frees its tile (bumps revision once iff removed). */
  clearScenery(id: number): boolean;
}

/**
 * Read-only flat-ride view for Lane 2's `FlatRideRenderer` and Lane 3's
 * `RideInspector` / HUD. Exposes no mutators.
 */
export interface FlatRideView {
  /** Aggregate flat-ride stats (live snapshot). */
  readonly stats: FlatRideStats;
  /** Flat ride with id, or null. */
  getFlatRide(id: number): FlatRideEntity | null;
  /** Flat ride whose footprint contains tile (x, z), or null. */
  getFlatRideAt(x: number, z: number): FlatRideEntity | null;
  /** All flat rides in creation order (ascending id), live read-only view. */
  getFlatRides(): readonly FlatRideEntity[];
  /** World-space facility positions in creation order (read-only). */
  getFlatRideFacilities(): readonly FlatRideFacilityPosition[];
}

/** Alias emphasizing `FlatRideView` is the read-only inspector input. */
export type FlatRideInspectorView = FlatRideView;

/**
 * Flat-ride manager contract. Concrete class (T5.1):
 *
 *   // src/core/rides/FlatRideManager.ts
 *   import type {
 *     FlatRideManager as FlatRideManagerContract,
 *   } from '../types.ts';
 *   export class FlatRideManager implements FlatRideManagerContract {
 *     constructor(map: ParkExpansionMap, economy: EconomyManagerContract) { ... }
 *   }
 *
 * Construction: `new FlatRideManager(world, economy)` then
 * `flatRides.bindGuests(guests)` (one-way; accepted only while no flat ride
 * has queued/boarding/riding/`'to-ride'` guests; returns false no mutation
 * otherwise). GuestManager never references FlatRideManager.
 *
 * Placement (`canPlaceFlatRide` / `placeFlatRide`):
 *   - Validates x/z integers in bounds, type in FLAT_RIDE_TYPES, rotation in
 *     BUILD_ROTATIONS, all 4 footprint tiles empty+in-bounds+dry (via
 *     FLAT_RIDE_LAYOUTS[rotation]), and both access tiles in bounds, walkable
 *     and connected to the park entrance through connected 4-neighbour
 *     walkable tiles.
 *   - On success: id = next 1-based monotonic manager id; reserves the 4
 *     footprint tiles via `map.reserveTiles('flat-ride', id, footprint)`
 *     (occupancy `'flat-ride'`, revision +1); creates the live entity with
 *     default price/capacities/ratings and `phase='idle'`, `cycleTimer=0`,
 *     `boardingTimer=0`, empty queue/batches; computes `sceneryBoost` from
 *     `map.getSceneryExcitementBoost(footprint)`; returns it. Placement NEVER
 *     moves money. Failure returns null with no mutation/revision bump.
 *   - `setTicketPrice(id, price)`: requires existing ride and integer price in
 *     [FLAT_RIDE_TICKET_PRICE_MIN, FLAT_RIDE_TICKET_PRICE_MAX]; updates
 *     `ticketPrice` for subsequent boardings and returns true, else false/no
 *     mutation. (Fare is read when a boarding batch dispatches.)
 *   - `removeFlatRide(id)`: if exists, releases every flat-ride-bound guest
 *     for this ride via `releaseFlatRideGuest` (`'to-ride'` → current walkable
 *     tile else entranceAccess if walkable else current/entrance;
 *     `'in-queue'`/`'boarding'` → entranceAccess; `'riding'` → exitAccess,
 *     `stats.abortedRiders += count`, no post-ride bonus/refund), clears live
 *     batches, calls `map.releaseTiles('flat-ride', id)` (revision +1), removes
 *     entity from the list, preserves cumulative stats and never reuses id;
 *     returns true iff removed.
 *
 * Exact `tick(dt)` order (non-finite/non-positive dt ignored completely):
 *   For each flat ride in ascending id order:
 *     1. Advance current phase:
 *        • `'boarding'`: decrement `boardingTimer` by dt. When <= 0, for each
 *          staging guest in slot order call
 *          `boardFlatRideGuest(g.id, ride.id, batchId)`; every true result
 *          credits exactly ONE fare
 *          `economy.earn(ticketPrice, 'ride-ticket', FLAT_RIDE_TICKET_LABEL)`,
 *          increments `stats.boardings`/`stats.revenue`, and enters the riding
 *          group. A rejected staging guest is released at `exitAccess` via
 *          `releaseFlatRideGuest` without a fare and increments
 *          `stats.abortedRiders`. Then phase='cycling',
 *          `cycleTimer=cycleSeconds`, `boardingTimer=0`, clear staging/batch id
 *          (`ridingBatchId = batchId`, `ridingGuestIds` in slot order).
 *        • `'cycling'`: decrement `cycleTimer` by dt. When <= 0, for each riding
 *          guest in slot order call
 *          `completeFlatRideGuest(g.id, ride.id, ride.exitAccess,
 *          ride.effectiveRatings)`; increment `stats.completedCycles`,
 *          `stats.ridersCompleted` by successes, set `stats.lastCycleRiders`
 *          and `stats.lastCycleDurationSeconds = ride.cycleSeconds`; clear
 *          riding/batch id; phase='idle'; `cycleTimer=0`.
 *     2. Enqueue arrived guests: scan `guests.getGuests()` in creation order;
 *        for each `'to-ride'` guest with `targetFlatRideId === ride.id`,
 *        `targetRideId === null`, and route finished at `entranceAccess`, while
 *        `queue.length < queueCapacity`, call
 *        `enqueueFlatRideGuest(id, ride.id, queue.length)` and push the id to
 *        the queue tail.
 *     3. If phase === `'idle'` and queue non-empty: take up to
 *        `min(capacity, queue.length)` guests from the queue FRONT in FIFO
 *        order; increment the ride's 1-based monotonic batch id; for each in
 *        order call `startBoardingFlatRideGuest(id, ride.id, batchId, slot)`
 *        (slot 0..n-1); set `boardingTimer = boardingSeconds`, phase =
 *        `'boarding'`, `boardingBatchId = batchId`. Guests rejected by the
 *        command are released at `exitAccess` without a fare and removed from
 *        the queue.
 *     4. Invite: pending = count of `'to-ride'` guests targeting `ride.id` +
 *        `queue.length`. While pending < `queueCapacity`, scan guests in
 *        creation order for eligible wandering guests (`state==='wandering'`,
 *        `targetRideId===null`, `targetFlatRideId===null`, `targetStallId===null`,
 *        `(ridesCompleted ?? 0) < RIDE_MAX_RIDES_PER_GUEST`, `rideAffinity !==
 *        'coaster'`), call
 *        `sendGuestToFlatRide(id, ride.id, ride.entranceAccess)`; on true
 *        pending += 1. (No PRNG.)
 *   After the loop, refresh every ride's `sceneryBoost`/`effectiveRatings`.
 *   Flat rides never dispatch/board if no guests manager is bound (queues
 *   remain empty; invitation/enqueue/board steps are no-ops).
 *
 * `reset()`: safely releases all flat-ride-bound guests for all rides (same
 * landing rules), clears all queues/batches/entities, calls
 * `map.releaseTiles('flat-ride', id)` for every ride (revision bumps), resets
 * `stats` to zeros, next entity id = 1 and per-ride batch ids = 1. Leaves
 * terrain/paths/stalls/track/booths/scenery and economy untouched.
 *
 * Determinism: pure fixed-tick state machine, no PRNG/clock/randomness;
 * stable iteration order (ascending flat-ride id, guest creation order, FIFO
 * queue order, slot order). Same initial map/economy/guests/options + ordered
 * dt sequence → identical entities, guests, needs and ledger transactions.
 */
export interface FlatRideManager extends FlatRideView {
  /** One-way binds/unbinds guests; accepted only while no flat ride has active guests. */
  bindGuests(guests: FlatRideGuestManager | null): boolean;
  /** True iff placeFlatRide(x,z,type,rotation) would succeed (pure, no mutation). */
  canPlaceFlatRide(
    x: number,
    z: number,
    type: FlatRideType,
    rotation: BuildRotation,
  ): boolean;
  /** Places a flat ride (does NOT move money); returns entity or null with no mutation. */
  placeFlatRide(
    x: number,
    z: number,
    type: FlatRideType,
    rotation: BuildRotation,
  ): FlatRideEntity | null;
  /** Safely removes a flat ride and frees its footprint; returns true iff removed. */
  removeFlatRide(id: number): boolean;
  /** Updates whole-dollar ticket price for subsequent boardings. */
  setTicketPrice(id: number, price: number): boolean;
  /** Advances flat-ride queues/boarding/cycles by dt (exact order above). */
  tick(dt: number): void;
  /** Cold resets flat-ride state, releasing guests/footprint reservations; map/economy untouched. */
  reset(): void;
}

// -----------------------------------------------------------------------------
// M5 HUD / build integration (additive; keeps M2–M4 HUD tables compiling)
// -----------------------------------------------------------------------------

/**
 * Expanded M5 build-tool union: the M2 `BuildToolMode` plus all flat-ride and
 * scenery types. Kept SEPARATE from `BuildToolMode` so existing M2/M4
 * exhaustive `Record<BuildToolMode, ...>` tables compile unchanged; T5.3's
 * HUD migrates to this union additively and adds Flat Rides / Scenery
 * categories to the dock.
 */
export type ExpansionBuildToolMode = BuildToolMode | FlatRideType | SceneryType;

/** Ordered dock tools for M5 (M2 tools then flat-ride kinds then scenery kinds). */
export const EXPANSION_BUILD_TOOL_MODES: readonly ExpansionBuildToolMode[] = [
  ...BUILD_TOOL_MODES,
  ...FLAT_RIDE_TYPES,
  ...SCENERY_TYPES,
];

/** Build cost per expanded tool (T5.3 UI single source of truth). */
export const EXPANSION_BUILD_TOOL_COSTS: Readonly<Record<ExpansionBuildToolMode, number>> = {
  ...BUILD_TOOL_COSTS,
  ferris_wheel: FLAT_RIDE_BUILD_COSTS.ferris_wheel,
  swing_carousel: FLAT_RIDE_BUILD_COSTS.swing_carousel,
  drop_tower: FLAT_RIDE_BUILD_COSTS.drop_tower,
  tree_pine: SCENERY_BUILD_COSTS.tree_pine,
  tree_oak: SCENERY_BUILD_COSTS.tree_oak,
  fountain: SCENERY_BUILD_COSTS.fountain,
  bench: SCENERY_BUILD_COSTS.bench,
  lamp: SCENERY_BUILD_COSTS.lamp,
};

/**
 * M5 HUD aggregate state: the M3/M4 `CoasterParkState` plus flat-ride/scenery
 * counts and flat-ride stats. Additive so M4 HUD compile/main keep working
 * until T5.3 opts in.
 */
export interface ExpansionParkState extends CoasterParkState {
  /** Number of placed flat rides. */
  readonly flatRideCount: number;
  /** Number of placed scenery items. */
  readonly sceneryCount: number;
  /** Cumulative flat-ride stats snapshot. */
  readonly flatRideStats: FlatRideStats;
}

// -----------------------------------------------------------------------------
// M5 usable layouts (examples; base level-3 terrain, PARK_ENTRANCE at (16,0))
// -----------------------------------------------------------------------------
//
// Connected path column: place paths at (16, z) for z = 1..12 (all connected
// to the entrance at (16,0)). On the default dry level-3 map:
//
//   // Flat rides all face east (rotation 90) toward the x = 16 path column:
//   //   footprint x = anchor.x..anchor.x+1, z = anchor.z..anchor.z+1
//   //   access tiles = (16, anchor.z) and (16, anchor.z+1) — both path tiles.
//   flatRides.placeFlatRide(14, 2, 'ferris_wheel', 90);   // footprint (14,2)-(15,3)
//   flatRides.placeFlatRide(14, 6, 'swing_carousel', 90); // footprint (14,6)-(15,7)
//   flatRides.placeFlatRide(14, 10, 'drop_tower', 90);    // footprint (14,10)-(15,11)
//
//   // Scenery on empty tiles beside the path (r=90 booths are on the east edge;
//   // scenery sits on the west/east flanks without touching footprints/access):
//   world.placeScenery(17, 3, 'bench', 270);  // serviceTile (16,3) path ✓
//   world.placeScenery(17, 4, 'tree_pine', 0);
//   world.placeScenery(17, 5, 'lamp', 0);
//   world.placeScenery(18, 7, 'tree_oak', 0);
//   world.placeScenery(18, 8, 'fountain', 0);
//
//   // Example build charges (app loop, after successful placements):
//   //   economy.spend(FLAT_RIDE_BUILD_COSTS['drop_tower'], 'build', 'Drop tower');
//   //   economy.spend(SCENERY_BUILD_COSTS.bench, 'build', 'Bench');
//   //   flatRides.setTicketPrice(rideId, 7);
//
// The M4 coaster ring at (10..12, 10..11) occupies nearby tiles; place flat
// rides in non-overlapping rows (e.g. z=2..8) when combining with that ring.
// All placement checks use exact occupancy/connectivity; any overlap with
// occupied tiles or non-walkable access tiles returns null/false with no
// mutation.
//
// For a `vertical_loop` to pass its 11.0 m/s entry gate, enter it after a
// descent of at least `(11.0² − 4.5²) / (2·9.81) ≈ 5.13` world units from a
// chain-lift exit at 4.5 m/s (a train slower than 11.0 m/s on entry stalls at
// the loop apex by contract). `bank_left`/`bank_right`/`brakes` are straight
// pieces with heading/height delta 0 and can be substituted directly for a
// `flat` piece in any valid ring (e.g. replace the `flat` at (11,11) heading
// 270 in the locked M4 6-piece ring with `brakes` to test 3.0 m/s braking).
