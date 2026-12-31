/**
 * CoasterForge — Shared Contract (Milestone 1, T1.0; extended Milestone 2, T2.0;
 * extended Milestone 3, T3.0; extended Milestone 4, T4.0; Milestone 10, T10.0)
 * =============================================================================
 * Single source of truth for the data shapes and method signatures shared by
 * the three worker lanes (AGENTS.md §2). Pure TypeScript: this module MUST NOT
 * import `three`, `document`, `window`, `src/render/**` or `src/ui/**`.
 *
 * This file declares TYPES, INTERFACES and a handful of literal contract
 * constants only — no classes, functions or runtime behaviour.
 *
 * Milestone 10 additions (the final section, T10.0) are strictly additive and
 * backward-compatible with M1–M9: elevated path nodes/keys (`PathNode`,
 * `PathNodeKey`, integer elevation levels 0..8, ramp adjacency ±1, water /
 * terrain clearance, costs and optional save persistence), multi-tile terrain
 * brush sizes (`TerrainBrushSize` 1|2|3), deterministic coaster telemetry
 * (`TrackTelemetrySample` + `sampleTrackTelemetry`), per-guest inspection
 * snapshots (`GuestSnapshot` with actual-transaction cash and thought history),
 * the read-only renderer `TerrainToolView`, and the additive manager/map
 * interfaces (`ElevatedPathMap`, `InspectableGuestManager`, `PathfinderContract`).
 * No M1–M9 closed union is widened and `SAVE_GAME_VERSION` stays 1; the only
 * existing persisted shape change is an OPTIONAL `elevatedPaths` key on
 * `WorldMapSnapshot` (omitted when no elevated path exists so legacy saves and
 * tests keep their exact shape).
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
 * Milestone 8 additions (the final section, T8.0) are strictly additive and
 * backward-compatible with M1–M7: the six-value `AudioEvent` union, the bounded
 * FIFO `audioEvents` frame queue (OPTIONAL on `ParkState` during the T8.0 lock
 * so existing M1–M7 aggregates keep compiling), the deterministic
 * `SimulationEngine` contract (sole fixed-step orchestration + committed-only
 * event collection + explicit `reset()`/`reseed()` after scenario switch/load),
 * and the Three-free read-only `RidePovPose`/`RidePovView` shapes for the
 * renderer-local Ride POV camera. No M1–M7 union is widened.
 *
 * Milestone 9 additions (the final section, T9.0) are strictly additive and
 * backward-compatible with M1–M8: `LoanState`, `MonthlyFinancialReport`,
 * `MarketingCampaignType`/`ActiveCampaign`, `CoasterBlueprint` and the
 * optional `parkEntryFee` field on `ParkState` (optional during the lock so
 * existing HUD aggregates keep compiling). M9 locks finance/loan/admission,
 * marketing campaign modifiers, stateless blueprint previews + atomic
 * placement, backwards-compatible optional save sections and the extended
 * single-tick order. The M1–M8 `TransactionKind` union is NOT widened; M9
 * ledger entries use the additive `FinanceTransactionKind` union on
 * `Transaction.kind` while existing exhaustive tables keep compiling.
 *
 * Milestone 6 additions (the final section, T6.0) are strictly additive and
 * backward-compatible with M1–M5: staff (handymen/mechanics) with deterministic
 * fixed-step monthly wages, litter + guest-thought logs (both bounded), seeded
 * ride breakdown state/events covering both coasters and flat rides, the live
 * 0..999 park rating, and the shared read-only `ParkManagementView` consumed by
 * the UI and renderer lanes. The base `ParkState` gains an OPTIONAL `parkRating`
 * field during the M6 lock so existing M1–M5 HUD aggregates keep compiling until
 * T6.3 always populates it.
 *
 * Milestone 5 additions (T5.0) are strictly additive and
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
  /**
   * Milestone 6: live park rating in [0, 999] (integer), sourced from
   * `ParkRating` via `StaffManager.parkRating`. OPTIONAL during the M6 lock so
   * existing M1–M5 aggregates (`main.ts` / `HudOverlay`) keep compiling; from
   * T6.3 onward the app loop always populates it.
   */
  parkRating?: number;
  /**
   * Milestone 8: bounded FIFO frame queue of deterministic `AudioEvent`
   * values emitted since the last drain (oldest first, max
   * `AUDIO_EVENT_QUEUE_MAX`). OPTIONAL during the T8.0 lock so existing
   * M1–M7 aggregates (`main.ts` / `HudCoasterState`) keep compiling; from
   * T8.3 onward the app loop always populates it with the frame's drained
   * events (or an equivalent `peekAudioEvents()` snapshot).
   *
   * This field is a diagnostics/HUD snapshot only: the authoritative queue is
   * owned by `SimulationEngine` and consumed exactly once per rendered frame
   * through `SimulationEngine.drainAudioEvents()` (see the M8 app audio
   * consume contract at the end of this file).
   */
  audioEvents?: AudioEvent[];
  /**
   * Milestone 9: current park admission fee in whole US dollars per entering
   * guest (0..`PARK_ENTRY_FEE_MAX`, default `PARK_ENTRY_FEE_DEFAULT` = 0).
   * OPTIONAL during the T9.0 lock so existing M1–M8 `ParkState` literals keep
   * compiling; from T9.3 onward the app loop always populates it from
   * `FinanceView.parkEntryFee` (effective fee is this value multiplied by the
   * active marketing campaign's admission modifier, floored to whole dollars).
   */
  parkEntryFee?: number;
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

/** Category of a legacy/M1–M8 economy ledger entry (closed; kept exact). */
export type TransactionKind =
  | 'terrain-edit'
  | 'build'
  | 'ride-ticket'
  | 'stall-sale'
  | 'refund'
  | 'grant';

/**
 * Milestone 9 additive ledger categories (declared in the M9 contract section
 * below). `Transaction.kind` widens additively to
 * `LedgerTransactionKind = TransactionKind | FinanceTransactionKind`;
 * the M1–M8 `TransactionKind` union itself is unchanged so existing exhaustive
 * tables keep compiling.
 */
export type FinanceTransactionKind =
  | 'admission'
  | 'loan-draw'
  | 'loan-repayment'
  | 'loan-interest'
  | 'marketing';

/** Complete ledger kind union accepted by M9 `Transaction.kind`. */
export type LedgerTransactionKind = TransactionKind | FinanceTransactionKind;

/** One immutable ledger entry. */
export interface Transaction {
  /** 1-based, monotonically increasing per manager instance. */
  readonly id: number;
  /** Ledger category: legacy M1–M8 kind or additive M9 finance kind. */
  readonly kind: LedgerTransactionKind;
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
  /**
   * Sets the next 1-based closure id used by the next circuit closure.
   * Valid positive integers only; invalid input is a no-op returning false.
   * Added for the multi-coaster fleet so ids stay unique across builders.
   */
  setNextCoasterId(id: number): boolean;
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

// =============================================================================
// Milestone 6 — Staff AI, park rating & ride breakdowns (T6.0 contract)
// =============================================================================
//
// This section is strictly additive and backward-compatible with M1–M5.
// Concrete behaviour lands in T6.1 (`src/core/staff/StaffManager.ts`,
// `src/core/sim/ParkRating.ts`, `src/core/coaster/CoasterOperations.ts`,
// `src/core/rides/FlatRideManager.ts`, `src/core/guests/GuestManager.ts` and
// `tests/staffAndRating.test.ts`), T6.2 (renderer staff/litter/breakdown
// effects) and T6.3 (HUD rating badge, staff & thoughts drawer, inspector
// breakdown banner). No M1–M5 union is widened (`RidePhase`, `FlatRidePhase`,
// `TransactionKind`, `GuestState`, `TrackPieceKind`, etc. keep their exact
// M5 members so every existing exhaustive table keeps compiling); all M6
// additions below are new types, constants and additive interfaces.
//
// -----------------------------------------------------------------------------
// M6 OWNERSHIP, WIRING & FIXED-STEP ORDER (deterministic, no cyclic ownership)
// -----------------------------------------------------------------------------
// Construction (Lane 3 app loop, T6.3):
//
//   const world     = new WorldMap();
//   const economy   = new EconomyManager();
//   const guests    = new GuestManager(world, economy, { seed: 7 }); // StaffGuestManager in T6.1
//   const builder   = new CoasterBuilder(world);
//   const physics   = new CoasterPhysics();
//   const operations = new CoasterOperations(world, economy, physics); // BreakdownCoasterOperations in T6.1
//   const flatRides = new FlatRideManager(world, economy);            // BreakdownFlatRideManager in T6.1
//   const staff     = new StaffManager(world, economy, { seed: 11 }); // T6.1
//   operations.bindGuests(guests);   // one-way: operations → guests
//   flatRides.bindGuests(guests);    // one-way: flatRides → guests
//   staff.bindGuests(guests);        // one-way: staff → guests (litter/thoughts)
//   staff.bindRides(operations, flatRides); // one-way: staff → ride managers
//
// Ownership:
//   • GuestManager owns guests, the bounded litter log and the bounded guest
//     thought log (both written only by guests; handymen remove litter through
//     `StaffGuestManager.removeLitter(id)`).
//   • CoasterOperations owns coaster ride lifecycle plus a `brokenDown` flag
//     for its single loaded coaster; FlatRideManager owns flat-ride lifecycle
//     plus one `broken` flag per flat ride. Breakdown *metadata* (kind, timers,
//     assigned mechanic, events) is owned by `StaffManager`.
//   • StaffManager owns staff entities, wages, breakdown RNG/statuses/events,
//     mechanic dispatch + handyman cleaning, and the cached park rating. It
//     holds one-way references to guests/ride managers via `bindGuests` and
//     `bindRides`; none of the other managers references StaffManager.
//   • EconomyManager owns cash/ledger. Only StaffManager charges wages
//     (`spend(wage, 'build', STAFF_WAGE_LABELS[type])`; the existing
//     `TransactionKind` union stays closed for M5 compatibility); ride fares
//     remain owned by the ride managers and stall sales by GuestManager.
//
// Fixed simulation step while unpaused (dt = PHYSICS_DT = 0.016 s):
//
//   guests.tick(PHYSICS_DT);      // 1. move guests/needs, littering/vomiting, thoughts, stall sales
//   flatRides.tick(PHYSICS_DT);   // 2. flat-ride queues/cycles/invites (broken rides skipped)
//   operations.tick(PHYSICS_DT);  // 3. coaster queues/boarding/cycles/invites (closed while broken)
//   staff.tick(PHYSICS_DT);       // 4. wages, breakdown rolls/dispatch/repair, handyman patrol/clean, parkRating
//   physics.tick(PHYSICS_DT);     // 5. advance the dispatched coaster train (no-op while broken/closed)
//
// M5 wiring (guests → flatRides → operations → physics) remains valid when no
// StaffManager is constructed: no breakdowns occur and no wages are charged.
// T6.3 main.ts inserts `staff.tick(PHYSICS_DT)` between `operations.tick` and
// `physics.tick` exactly as above. Because breakdowns are triggered in step 4,
// a broken ride is already closed/idle before the next fixed step begins; the
// repair safe-resume happens in step 4 and normal ride operations resume on the
// following tick. All managers ignore non-finite/non-positive `dt` completely.
//
// Determinism & replay:
//   • Guest litter/vomit rolls use an INDEPENDENT deterministic sub-stream
//     derived from `GuestManagerOptions.seed`, so M2–M5 guest movement/needs
//     and the existing PRNG draw sequence are bit-for-bit unchanged. Guest
//     thoughts consume no PRNG.
//   • Breakdown probability/kind rolls use a dedicated deterministic PRNG
//     stream seeded from `StaffManagerOptions.seed` (same mulberry32 step as
//     GuestManager). `autoBreakdowns: false` disables rolls and consumes no
//     draws; `forcedBreakdown` / `forceBreakdown()` bypass them with no draw.
//   • Iteration order is always: staff ascending id, coaster before flat rides,
//     flat rides ascending id, litter ascending id, thoughts chronological.
//     Same initial map/economy/seed/options + ordered dt sequence → identical
//     staff, guests, events, ledger and parkRating.

// -----------------------------------------------------------------------------
// M6 STAFF CONSTANTS, ENTITY & VIEWS (locked)
// -----------------------------------------------------------------------------

/** Staff kinds hireable in Milestone 6. */
export type StaffType = 'handyman' | 'mechanic';

/** Canonical HUD/test order of staff kinds. */
export const STAFF_TYPES: readonly StaffType[] = ['handyman', 'mechanic'];

/** Staff behavioural state (M6). */
export type StaffState =
  | 'idle'
  | 'patrolling'
  | 'to-litter'
  | 'cleaning'
  | 'to-repair'
  | 'repairing';

/** Canonical order of staff states (debug/tests). */
export const STAFF_STATES: readonly StaffState[] = [
  'idle',
  'patrolling',
  'to-litter',
  'cleaning',
  'to-repair',
  'repairing',
];

/** Whole-dollar monthly wage per staff kind ($50 handyman / $80 mechanic). */
export const STAFF_WAGES: Readonly<Record<StaffType, number>> = {
  handyman: 50,
  mechanic: 80,
};

/** Ledger labels passed to `EconomyManager.spend` for monthly wages. */
export const STAFF_WAGE_LABELS: Readonly<Record<StaffType, string>> = {
  handyman: 'Handyman wages',
  mechanic: 'Mechanic wages',
};

/**
 * Simulated seconds in one wage month (60 s). Wages are deterministic:
 * `StaffManager` accumulates positive dt while at least one staff member is
 * employed; each time the accumulator reaches this period it subtracts one
 * full period and attempts `economy.spend(STAFF_WAGES[type], 'build',
 * STAFF_WAGE_LABELS[type])` once per staff member in ascending id order. If
 * `spend` returns false (unaffordable) the staff member is simply unpaid that
 * month (no negative balance, no ledger entry, staff remain employed).
 */
export const STAFF_WAGE_PERIOD_SECONDS = 60;

/** Hard cap on simultaneously employed staff (32). */
export const STAFF_MAX_COUNT = 32;

/** Staff walking speed in tiles per simulated second (matches guest speed). */
export const STAFF_WALK_SPEED = 2.5;

/** Seconds a handyman sweeps one litter item once standing on its tile (1.0 s). */
export const STAFF_SWEEP_SECONDS = 1.0;

/** Seconds a mechanic repairs one broken ride once at its repair tile (6.0 s). */
export const MECHANIC_REPAIR_SECONDS = 6.0;

/**
 * Hard failsafe: maximum simulated seconds a ride may remain in any breakdown
 * state (`broken_down` or `repairing`) before StaffManager force-restores it
 * to `operational` (emitting `auto_recovered`, freeing any assigned mechanic).
 * Guarantees no active ride can stay stuck broken forever even with no
 * mechanic hired or no reachable path.
 */
export const BREAKDOWN_AUTO_RECOVER_SECONDS = 30.0;

/**
 * One employed staff member, exposed as a LIVE read-only snapshot owned by
 * `StaffManager` (like `FlatRideEntity`). Consumers must not mutate it.
 * `tile` is the integer tile the staff member currently occupies; `position`
 * is the continuous world-space render/economy position using the same tile
 * interpolation convention as guests (centres at `(x + 0.5, elevation *
 * ELEVATION_UNIT, z + 0.5)`, linear interpolation between adjacent tile
 * centres/terrain heights while walking).
 *
 * State meanings:
 *   - `'idle'`       not walking (newly hired, or waiting for a new task);
 *   - `'patrolling'` handyman walking a deterministic patrol route (`targetTile`);
 *   - `'to-litter'`  handyman walking to `targetLitterId`'s tile;
 *   - `'cleaning'`   handyman stationary on the litter tile sweeping
 *                    (`sweepRemainingSeconds` counts down to 0);
 *   - `'to-repair'`  mechanic walking to the broken ride's repair tile
 *                    (`targetRideKind`/`targetRideId`, `targetTile`);
 *   - `'repairing'`  mechanic stationary at the repair tile repairing
 *                    (`repairRemainingSeconds` counts down to 0).
 *
 * Handymen never have `targetRideKind`/`targetRideId`; mechanics never have
 * `targetLitterId`. Both timers are 0 outside `'cleaning'` / `'repairing'`.
 */
export interface StaffEntity {
  /** 1-based creation id, monotonic per StaffManager instance (never reused). */
  readonly id: number;
  /** Staff kind. */
  readonly type: StaffType;
  /** Current behavioural state. */
  readonly state: StaffState;
  /** Integer tile currently occupied (walkable path/entrance tile). */
  readonly tile: GridPos;
  /** Continuous world-space position (diorama units; interpolated while walking). */
  readonly position: WorldPoint;
  /** Facing/direction of travel (0=N, 90=E, 180=S, 270=W). */
  readonly heading: BuildRotation;
  /** Current movement goal tile while walking, else null. */
  readonly targetTile: GridPos | null;
  /** Litter id being walked to or swept by a handyman, else null. */
  readonly targetLitterId: number | null;
  /** Ride kind being walked to or repaired by a mechanic, else null. */
  readonly targetRideKind: RideKind | null;
  /** Ride id being walked to or repaired by a mechanic, else null. */
  readonly targetRideId: number | null;
  /** Remaining sweep seconds while `'cleaning'` (0 otherwise). */
  readonly sweepRemainingSeconds: number;
  /** Remaining repair seconds while `'repairing'` (0 otherwise). */
  readonly repairRemainingSeconds: number;
  /** Monthly wage (`STAFF_WAGES[type]`, whole dollars). */
  readonly wagePerMonth: number;
}

/** Aggregate staff/operations statistics owned by StaffManager (monotonic until reset). */
export interface StaffStats {
  /** Total staff hired since construction/reset. */
  readonly hired: number;
  /** Total staff fired/removed since construction/reset. */
  readonly fired: number;
  /** Whole dollars successfully charged as wages. */
  readonly wagesPaid: number;
  /** Total litter items removed by handymen. */
  readonly litterCleaned: number;
  /** Total breakdowns triggered (random, forced option and `forceBreakdown`). */
  readonly breakdownsTriggered: number;
  /** Total `mechanic_dispatched` events emitted. */
  readonly breakdownsDispatched: number;
  /** Total repairs completed by mechanics (`repair_completed`). */
  readonly repairsCompleted: number;
  /** Total breakdown failsafe auto-recoveries (`auto_recovered`). */
  readonly autoRecoveries: number;
}

/** Read-only staff view for Lane 2 renderer and Lane 3 HUD. No mutators. */
export interface StaffView {
  /** Number of currently employed staff (0..STAFF_MAX_COUNT). */
  readonly staffCount: number;
  /** Cumulative staff stats snapshot. */
  readonly stats: StaffStats;
  /** All employed staff in creation order (ascending id), live read-only view. */
  getStaff(): readonly StaffEntity[];
  /** Staff member with the given id, or null. */
  getStaffMember(id: number): StaffEntity | null;
}

// -----------------------------------------------------------------------------
// M6 LITTER & GUEST THOUGHTS (locked)
// -----------------------------------------------------------------------------

/** Ground litter kind spawned by guests. */
export type LitterType = 'trash' | 'vomit';

/** Canonical order of litter kinds. */
export const LITTER_TYPES: readonly LitterType[] = ['trash', 'vomit'];

/** Hard cap on the active litter log (64); oldest item is evicted FIFO. */
export const LITTER_MAX_COUNT = 64;

/**
 * One piece of litter on a walkable `'path'`/`'entrance'` tile, owned by
 * GuestManager and exposed through `LitterView`. Immutable live snapshot.
 * At most one litter item exists per tile; at most `LITTER_MAX_COUNT` items
 * are retained (when full, the oldest/lowest-id item is removed before the new
 * one is appended). `id` is 1-based and monotonic per GuestManager instance;
 * removing an item never reuses its id.
 */
export interface LitterItem {
  /** 1-based creation id, monotonic per GuestManager instance. */
  readonly id: number;
  /** Integer tile x in [0, GRID_SIZE - 1]. */
  readonly x: number;
  /** Integer tile z in [0, GRID_SIZE - 1]. */
  readonly z: number;
  /** Litter kind. */
  readonly type: LitterType;
}

/** Read-only litter view consumed by renderer/HUD/staff. No mutators. */
export interface LitterView {
  /** Current bounded litter count (0..LITTER_MAX_COUNT). */
  readonly litterCount: number;
  /** All active litter in creation order (ascending id), live read-only view. */
  getLitter(): readonly LitterItem[];
  /** Litter item on tile (x, z), or null. */
  getLitterAt(x: number, z: number): LitterItem | null;
  /** Litter item with the given id, or null. */
  getLitterById(id: number): LitterItem | null;
}

/** Sentiment tag of one guest thought. */
export type GuestThoughtSentiment = 'positive' | 'neutral' | 'negative';

/** Canonical order of guest-thought sentiments. */
export const GUEST_THOUGHT_SENTIMENTS: readonly GuestThoughtSentiment[] = [
  'positive',
  'neutral',
  'negative',
];

/** Origin category of one guest thought. */
export type GuestThoughtSource =
  | 'ride'
  | 'stall'
  | 'queue'
  | 'nausea'
  | 'litter'
  | 'leaving';

/** Canonical order of guest-thought sources. */
export const GUEST_THOUGHT_SOURCES: readonly GuestThoughtSource[] = [
  'ride',
  'stall',
  'queue',
  'nausea',
  'litter',
  'leaving',
];

/**
 * One recent guest thought, owned by GuestManager and exposed through
 * `GuestThoughtView`. The bounded log keeps the most recent
 * `GUEST_THOUGHT_LOG_MAX` entries (oldest evicted FIFO); ids are 1-based and
 * monotonic per GuestManager instance and never reused. `text` is a short
 * non-empty human-readable string; `atSeconds` is the GuestManager's internal
 * simulated clock (seconds accumulated from positive `tick(dt)` calls since
 * construction/reset). Thoughts are generated deterministically from guest
 * events (ride completion, stall purchase, rides/queues, high nausea, littering
 * and leaving); they consume NO PRNG draws and never alter guest state.
 */
export interface GuestThought {
  /** 1-based creation id, monotonic per GuestManager instance. */
  readonly id: number;
  /** Id of the guest that had the thought. */
  readonly guestId: number;
  /** Short non-empty human-readable text. */
  readonly text: string;
  /** Thought sentiment. */
  readonly sentiment: GuestThoughtSentiment;
  /** Event category that produced the thought. */
  readonly source: GuestThoughtSource;
  /** Simulated seconds (GuestManager clock) when the thought was recorded. */
  readonly atSeconds: number;
}

/** Hard cap on the retained guest-thought log (64); oldest entry is evicted FIFO. */
export const GUEST_THOUGHT_LOG_MAX = 64;

/** Default `limit` for `getTopGuestThoughts()` when omitted. */
export const GUEST_THOUGHT_TOP_DEFAULT = 5;

/** Per-guest per-second chance (while walking on a path tile) to drop trash litter (0.02). */
export const GUEST_LITTER_CHANCE_PER_SECOND = 0.02;

/** Nausea threshold at/above which a guest may vomit litter (0.75). */
export const GUEST_VOMIT_NAUSEA_THRESHOLD = 0.75;

/** Per-guest per-second chance to vomit while nausea >= GUEST_VOMIT_NAUSEA_THRESHOLD (0.03). */
export const GUEST_VOMIT_CHANCE_PER_SECOND = 0.03;

/** Read-only guest-thought view consumed by HUD/staff. No mutators. */
export interface GuestThoughtView {
  /** Number of retained thoughts (0..GUEST_THOUGHT_LOG_MAX). */
  readonly thoughtCount: number;
  /**
   * Retained thoughts in chronological order (oldest first, newest last), live
   * read-only view, bounded by GUEST_THOUGHT_LOG_MAX.
   */
  getGuestThoughts(): readonly GuestThought[];
  /**
   * Up to `limit` most recent thoughts, newest first. `limit` defaults to
   * GUEST_THOUGHT_TOP_DEFAULT (5); non-positive/NaN limits return an empty
   * array; fractional limits are floored.
   */
  getTopGuestThoughts(limit?: number): readonly GuestThought[];
}

/**
 * Additive M6 guest-manager contract implemented by the concrete `GuestManager`
 * from T6.1 onward (`GuestManager implements StaffGuestManager`; construction
 * and `reset(options?)` keep their exact M2/M5 signatures).
 *
 * M6 behaviour added to `GuestManager.tick(dt)` (using an independent PRNG
 * sub-stream derived from `GuestManagerOptions.seed` so M2–M5 guest movement /
 * needs / draw sequences are unchanged):
 *   • Littering: for each active guest in creation order whose current tile is
 *     walkable (`'path'`/`'entrance'`) and free of litter, one uniform draw
 *     from the litter sub-stream; when `draw < GUEST_LITTER_CHANCE_PER_SECOND *
 *     dt`, append a `'trash'` LitterItem on that tile (`id` monotonic, bounded
 *     by LITTER_MAX_COUNT with oldest eviction). A tile that already holds
 *     litter is left untouched (at most one item per tile).
 *   • Vomiting: for guests with `needs.nausea >= GUEST_VOMIT_NAUSEA_THRESHOLD`
 *     whose current tile is walkable and litter-free, a second sub-stream draw;
 *     when `draw < GUEST_VOMIT_CHANCE_PER_SECOND * dt`, append a `'vomit'`
 *     LitterItem on that tile (same bounded/unique-per-tile rules). Vomiting
 *     does not modify needs or guest state.
 *   • Thoughts: deterministic entries appended to the bounded log on guest
 *     events (completed coaster/flat rides, completed stall purchase, entering
 *     a queue, high nausea, littering/vomiting, leaving); `atSeconds` uses the
 *     GuestManager's simulated clock. Thoughts never affect guest behaviour.
 *
 * `removeLitter(id)` removes the matching litter item immediately and returns
 * true iff it existed; unknown/invalid ids return false with no mutation. It
 * is the only mutator StaffManager uses from its one-way guest reference.
 * `GuestManager.reset(options?)` also clears litter and thoughts and resets
 * their ids/sub-streams while preserving the configured guest seed semantics.
 */
export interface StaffGuestManager extends FlatRideGuestManager, LitterView, GuestThoughtView {
  /** Removes litter by id; true iff removed, false (no mutation) otherwise. */
  removeLitter(id: number): boolean;
}

// -----------------------------------------------------------------------------
// M6 RIDE BREAKDOWNS (states, events, ride-manager extensions)
// -----------------------------------------------------------------------------

/** Ride families covered by the unified breakdown API. */
export type RideKind = 'coaster' | 'flat';

/** Canonical breakdown iteration/order key: coaster first, then flat rides by id. */
export const RIDE_KINDS: readonly RideKind[] = ['coaster', 'flat'];

/** Failure categories a ride can break down with. */
export type BreakdownKind = 'safety_cutout' | 'restraints_stuck';

/** Canonical breakdown kind order (also the 50/50 roll mapping: <0.5 first). */
export const BREAKDOWN_KINDS: readonly BreakdownKind[] = [
  'safety_cutout',
  'restraints_stuck',
];

/**
 * Breakdown lifecycle state for one ride.
 *   - `'operational'`: normal operation (no active breakdown status exists);
 *   - `'broken_down'`: ride is stopped/closed to guests, awaiting (or with a
 *     dispatched mechanic walking toward) its repair tile; failsafe timer runs;
 *   - `'repairing'`: a mechanic reached the repair tile and is repairing;
 *     `repairRemainingSeconds` counts down to completion.
 * Active breakdown statuses returned by `BreakdownView.getBreakdownStatuses()`
 * never have state `'operational'`; `getBreakdownState()` maps absence to
 * `'operational'`. `RidePhase` and `FlatRidePhase` are intentionally NOT
 * widened (broken rides report their existing `'closed'` coaster phase / flat
 * `'idle'` phase so M4/M5 UI exhaustive tables stay valid).
 */
export type BreakdownState = 'operational' | 'broken_down' | 'repairing';

/** Canonical order of breakdown lifecycle states. */
export const BREAKDOWN_STATES: readonly BreakdownState[] = [
  'operational',
  'broken_down',
  'repairing',
];

/** Breakdown event categories emitted by StaffManager. */
export type BreakdownEventType =
  | 'breakdown'
  | 'mechanic_dispatched'
  | 'repair_started'
  | 'repair_completed'
  | 'auto_recovered';

/** Canonical order of breakdown event types. */
export const BREAKDOWN_EVENT_TYPES: readonly BreakdownEventType[] = [
  'breakdown',
  'mechanic_dispatched',
  'repair_started',
  'repair_completed',
  'auto_recovered',
];

/** Hard cap on the retained breakdown event log (64); oldest event evicted FIFO. */
export const BREAKDOWN_EVENT_LOG_MAX = 64;

/**
 * One immutable breakdown lifecycle event (bounded log owned by StaffManager).
 * `id` is 1-based and monotonic per StaffManager instance (reset restores it to
 * 1); `atSeconds` is the StaffManager clock accumulated from positive dt since
 * construction/reset; `mechanicId` is the mechanic involved for dispatch /
 * repair / auto-recovery events, null when none was assigned; `kind` is the
 * failure category for breakdown events and the repaired ride's category for
 * repair/auto-recovery events.
 */
export interface BreakdownEvent {
  readonly id: number;
  readonly type: BreakdownEventType;
  readonly rideKind: RideKind;
  readonly rideId: number;
  readonly kind: BreakdownKind | null;
  readonly mechanicId: number | null;
  readonly atSeconds: number;
}

/**
 * Live read-only breakdown snapshot for one active broken ride, owned by
 * StaffManager. Immutable record (a new/frozen view is exposed on change).
 * Only rides in `'broken_down'` or `'repairing'` have a status.
 */
export interface BreakdownStatus {
  /** Ride family. */
  readonly rideKind: RideKind;
  /** Coaster id or flat-ride id. */
  readonly rideId: number;
  /** `'broken_down'` or `'repairing'` (never `'operational'`). */
  readonly state: BreakdownState;
  /** Failure category that caused the breakdown. */
  readonly kind: BreakdownKind;
  /** Reachable walkable facility access tile where a mechanic repairs the ride. */
  readonly repairTile: GridPos;
  /** World-space smoke/spark burst origin: flat-ride footprint centre or coaster entrance booth tile centre. */
  readonly position: WorldPoint;
  /** StaffManager clock (seconds) when the breakdown triggered. */
  readonly brokenAtSeconds: number;
  /** Remaining repair seconds while `'repairing'`; 0 otherwise. */
  readonly repairRemainingSeconds: number;
  /** Seconds left before the failsafe auto-recovery restores the ride (> 0 while active). */
  readonly autoRecoverRemainingSeconds: number;
  /** Mechanic id walking to / repairing this ride, or null when none dispatched. */
  readonly mechanicId: number | null;
}

/**
 * Read-only breakdown view consumed by Lane 2 particles/renderer and Lane 3
 * Ride Inspector / HUD. No mutators. Exposed through `ParkManagementView`.
 */
export interface BreakdownView {
  /** Number of retained breakdown events (0..BREAKDOWN_EVENT_LOG_MAX). */
  readonly breakdownEventCount: number;
  /** Id of the most recently emitted breakdown event, or 0 before any event. */
  readonly lastBreakdownEventId: number;
  /** Active breakdown status for the ride, or null when operational/unknown. */
  getBreakdownStatus(rideKind: RideKind, rideId: number): BreakdownStatus | null;
  /** Lifecycle state for the ride; `'operational'` when no active breakdown exists. */
  getBreakdownState(rideKind: RideKind, rideId: number): BreakdownState;
  /**
   * All active breakdown statuses in deterministic order: coaster (if any)
   * first, then flat rides in ascending id order. Live read-only view.
   */
  getBreakdownStatuses(): readonly BreakdownStatus[];
  /** Retained events in chronological order (oldest first), bounded live read-only view. */
  getBreakdownEvents(): readonly BreakdownEvent[];
}

/**
 * Additive M6 breakdown-control contract implemented by `CoasterOperations`
 * from T6.1 onward. Construction stays `new CoasterOperations(map, economy,
 * physics)`. `CoasterOperations` remains a `CoasterOperations` (all M4
 * behaviour/fields unchanged while `brokenDown === false`).
 *
 * `setBroken(true)` (requires a loaded coaster `rideId !== null`; returns false
 * with no mutation when no coaster is loaded or already broken):
 *   • records whether the ride was active (`resumeOpen = phase === 'open' ||
 *     phase === 'stalled'`);
 *   • safely releases EVERY ride-bound guest targeting the current `rideId`
 *     using the locked `close()` landing rules (`'to-ride'` → current walkable
 *     tile; `'in-queue'`/`'boarding'` → `entranceAccess`; `'riding'` →
 *     `exitAccess` with `stats.abortedRiders += riders`; no guest removed or
 *     stranded, no fare refund/extra fare);
 *   • clears queue, boarding, riding, batch ids and stall recovery timer;
 *     parks the train idle via `physics.reset()`; sets `phase = 'closed'`;
 *   • sets `brokenDown = true` and returns true.
 * While `brokenDown === true`: `canOpen()` and `open()` return false,
 * `placeEntranceExit()`/`canPlaceEntranceExit()` and `clearEntranceExit()`
 * return false/null, `close()` returns false (already closed), and `tick(dt)`
 * performs no enqueue/invite/boarding/dispatch (it still detects a coaster
 * identity change: if `physics.coaster` becomes null or a different id, the
 * broken/resume flags clear and the ride goes to `'closed'`).
 *
 * `setBroken(false)` (returns false with no mutation when not broken): clears
 * `brokenDown`; if `resumeOpen` was recorded, immediately restores
 * `phase = 'open'` (train stays idle; NO `openEventId` bump and no confetti)
 * so normal invitations/enqueue resume on the next `operations.tick`; otherwise
 * phase stays `'closed'`. `reset()` clears broken/resume flags as part of its
 * cold reset. The coaster's own stats/event id/queue capacity/ticket price are
 * unchanged by breakdown except `stats.abortedRiders` for released riders.
 */
export interface BreakdownCoasterOperations extends CoasterOperations {
  /** True while the loaded coaster is disabled by a breakdown. */
  readonly brokenDown: boolean;
  /**
   * Enters (`true`) or leaves (`false`) breakdown mode with the exact safe
   * guest-release / auto-resume semantics documented above. Returns true iff
   * the flag actually changed.
   */
  setBroken(broken: boolean): boolean;
}

/**
 * Additive M6 breakdown-control contract implemented by `FlatRideManager` from
 * T6.1 onward. Construction stays `new FlatRideManager(map, economy)` and the
 * M5 API/fields are unchanged while no ride is broken.
 *
 * `setBroken(rideId, true)` (unknown id or already broken → false, no
 * mutation): marks the flat ride broken and safely releases EVERY
 * flat-ride-bound guest for that ride exactly like M5 `removeFlatRide`
 * (`'to-ride'` → current walkable tile else `entranceAccess`; `'in-queue'` /
 * `'boarding'` → `entranceAccess`; `'riding'` → `exitAccess`, with
 * `stats.abortedRiders += riders`, no post-ride bonus/refund), clears the
 * queue, boarding/riding guest ids and batch ids, sets `phase = 'idle'` and
 * timers to 0 while preserving ticket price, ratings, scenery boost,
 * cumulative stats and the ride entity itself. Returns true.
 * While broken, `tick(dt)` skips ALL per-ride steps (phase advance, enqueue,
 * boarding, cycling, invitations) for that ride; other flat rides are
 * unaffected. The broken ride stays in `getFlatRides()`/`getFlatRideAt()` with
 * `phase === 'idle'`. `removeFlatRide`/`reset()` still work and clear the
 * broken flag. `setBroken(rideId, false)` (returns false when not broken)
 * clears the flag; normal idle/queue/invite behaviour resumes on the next
 * tick. `isBroken(rideId)` is false for unknown ids.
 */
export interface BreakdownFlatRideManager extends FlatRideManager {
  /** True iff the flat ride id exists and is currently marked broken. */
  isBroken(rideId: number): boolean;
  /** Sets/clears the broken flag with the exact semantics documented above. */
  setBroken(rideId: number, broken: boolean): boolean;
}

// -----------------------------------------------------------------------------
// M6 PARK RATING (pure 0..999 formula)
// -----------------------------------------------------------------------------

/** Lowest possible park rating. */
export const PARK_RATING_MIN = 0;

/** Highest possible park rating. */
export const PARK_RATING_MAX = 999;

/** Neutral base rating (empty park with no thoughts/litter/broken rides/staff). */
export const PARK_RATING_BASE = 500;

/** Neutral average-happiness factor used when there are no guests (or invalid value). */
export const PARK_RATING_NEUTRAL_HAPPINESS = 0.5;

/** Full-span multiplier applied to `(averageHappiness - 0.5)` rounded (gives -200..+200). */
export const PARK_RATING_HAPPINESS_SPAN = 400;

/** Rating points per net positive thought (thought balance is clamped to ±20). */
export const PARK_RATING_THOUGHT_WEIGHT = 10;

/** Clamp on `(positiveThoughtCount - negativeThoughtCount)` before weighting. */
export const PARK_RATING_THOUGHT_BALANCE_MAX = 20;

/** Rating penalty per litter item (count capped at 50). */
export const PARK_RATING_LITTER_PENALTY = 4;

/** Maximum litter items counted for the penalty. */
export const PARK_RATING_LITTER_CAP = 50;

/** Rating penalty per ride currently in an active breakdown (`repairing` included). */
export const PARK_RATING_BREAKDOWN_PENALTY = 35;

/** Maximum broken rides counted for the penalty. */
export const PARK_RATING_BREAKDOWN_CAP = 10;

/** Rating bonus per employed staff member (count capped at 10). */
export const PARK_RATING_STAFF_BONUS = 5;

/** Maximum staff counted for the bonus. */
export const PARK_RATING_STAFF_CAP = 10;

/**
 * Snapshot of the inputs to the live park-rating formula. StaffManager builds
 * these from its bound views at the end of every tick: guestCount/average
 * Happiness from `guests.getGuests()`, thought counts from the current bounded
 * `guests.getGuestThoughts()` log (positive/negative only), litterCount from
 * `guests.litterCount`, brokenRideCount from active breakdown statuses
 * (`broken_down` + `repairing`), staffCount from employed staff. With no bound
 * guests, guestCount=0 and averageHappiness=PARK_RATING_NEUTRAL_HAPPINESS.
 */
export interface ParkRatingFactors {
  /** Active guest count (>= 0). */
  readonly guestCount: number;
  /** Mean guest happiness in [0, 1], or 0.5 when no guests. */
  readonly averageHappiness: number;
  /** Count of retained positive guest thoughts. */
  readonly positiveThoughtCount: number;
  /** Count of retained negative guest thoughts. */
  readonly negativeThoughtCount: number;
  /** Active litter count. */
  readonly litterCount: number;
  /** Number of rides currently in an active breakdown. */
  readonly brokenRideCount: number;
  /** Number of employed staff. */
  readonly staffCount: number;
}

/** Detailed result of one park-rating computation (consumed by HUD/debug/tests). */
export interface ParkRatingBreakdown {
  /** Final clamped integer rating in [0, 999]. */
  readonly rating: number;
  /** Base constant (500). */
  readonly base: number;
  /** Rounded happiness adjustment in [-200, 200]. */
  readonly happinessComponent: number;
  /** Net thought adjustment in [-200, 200] (20 × 10). */
  readonly thoughtsComponent: number;
  /** Positive litter penalty (0..200). */
  readonly litterPenalty: number;
  /** Positive breakdown penalty (0..350). */
  readonly breakdownPenalty: number;
  /** Positive staff bonus (0..50). */
  readonly staffComponent: number;
}

/**
 * Deterministic pure park-rating calculator: concrete class `ParkRating` in
 * `src/core/sim/ParkRating.ts` (T6.1):
 *
 *   import type { ParkRating as ParkRatingContract } from '../types.ts';
 *   export class ParkRating implements ParkRatingContract {
 *     constructor() { ... } // `new ParkRating()` takes no arguments
 *   }
 *
 * Locked formula (non-finite/negative counts are sanitised to 0 by flooring /
 * clamping; non-finite averageHappiness → 0.5):
 *
 *   happinessComponent = Math.round((clamp01(averageHappiness) - 0.5) * 400)
 *   thoughtBalance     = clamp(positiveThoughtCount - negativeThoughtCount, -20, 20)
 *   thoughtsComponent  = thoughtBalance * 10
 *   litterPenalty      = min(max(floor(litterCount), 0), 50) * 4
 *   breakdownPenalty   = min(max(floor(brokenRideCount), 0), 10) * 35
 *   staffComponent     = min(max(floor(staffCount), 0), 10) * 5
 *   rating = clamp(Math.round(500 + happinessComponent + thoughtsComponent
 *                             - litterPenalty - breakdownPenalty + staffComponent),
 *                  0, 999)
 *
 * The initial/reset state is the neutral empty-park breakdown: rating 500 and
 * every component 0. `compute(factors)` updates `rating` + `breakdown` and
 * returns the new integer rating; it is pure/deterministic and uses no PRNG.
 */
export interface ParkRating {
  /** Most recently computed integer rating in [0, 999] (500 initially/after reset). */
  readonly rating: number;
  /** Most recently computed factor breakdown (neutral breakdown initially/after reset). */
  readonly breakdown: ParkRatingBreakdown;
  /** Computes, stores and returns the rating for `factors`. */
  compute(factors: ParkRatingFactors): number;
  /** Restores the neutral initial state (rating 500, zero components). */
  reset(): void;
}

// -----------------------------------------------------------------------------
// M6 SHARED READ-ONLY VIEW (UI + renderer; implemented by StaffManager)
// -----------------------------------------------------------------------------

/**
 * Single shared read-only management view handed to Lane 2 (StaffRenderer,
 * ParkPropsMesh litter decals, ParticleSystem breakdown bursts) and Lane 3
 * (HudOverlay rating badge, StaffPanel, RideInspector banner). The concrete
 * `StaffManager` (T6.1) implements this interface directly: it owns staff and
 * breakdown data and proxies litter/thought reads from its bound guest manager
 * (returning empty views when no guests manager is bound). Exposes NO mutators.
 */
export interface ParkManagementView
  extends StaffView,
    LitterView,
    GuestThoughtView,
    BreakdownView {
  /**
   * Live integer park rating in [0, 999] (see the locked `ParkRating` formula).
   * Always reflects current state after any mutating call (`tick`, `hireStaff`,
   * `fireStaff`, `forceBreakdown`, `reset`, `bindGuests`, `bindRides`).
   */
  readonly parkRating: number;
  /** Full breakdown of the current rating components (same source as `parkRating`). */
  getParkRatingBreakdown(): ParkRatingBreakdown;
}

// -----------------------------------------------------------------------------
// M6 STAFF MANAGER CONTRACT (constructor, options, exact tick order)
// -----------------------------------------------------------------------------

/** Pending one-shot forced breakdown request for deterministic tests. */
export interface ForcedBreakdown {
  readonly rideKind: RideKind;
  readonly rideId: number;
  /** Failure category; defaults to `'safety_cutout'` when omitted. */
  readonly kind?: BreakdownKind;
}

/** Construction/reset options for StaffManager. */
export interface StaffManagerOptions {
  /** Deterministic breakdown PRNG seed; defaults to `STAFF_DEFAULT_SEED`. */
  readonly seed?: number;
  /**
   * Enables random breakdown rolls (default true). When false, NO random
   * breakdown rolls occur and NO breakdown RNG draws are consumed; tests may
   * still use `forcedBreakdown` or `forceBreakdown()`.
   */
  readonly autoBreakdowns?: boolean;
  /**
   * Per-active-ride breakdown chance per simulated second (default
   * `STAFF_BREAKDOWN_CHANCE_PER_SECOND`); finite non-negative values are
   * clamped to [0, 1] by the manager, invalid values fall back to the default.
   */
  readonly breakdownChancePerSecond?: number;
  /**
   * Test forcing option: one-shot request that triggers a breakdown on the
   * first tick where the target ride exists with a repair tile and is
   * operational (not already broken), bypassing the probability roll and
   * consuming NO RNG draw. Consumed once it fires; null/omitted = none.
   */
  readonly forcedBreakdown?: ForcedBreakdown | null;
}

/** Default deterministic seed for the StaffManager breakdown PRNG stream. */
export const STAFF_DEFAULT_SEED = 1;

/** Default per-active-ride breakdown chance per simulated second (1/60). */
export const STAFF_BREAKDOWN_CHANCE_PER_SECOND = 1 / 60;

/**
 * Staff AI + breakdown + park-rating manager contract. Concrete class (T6.1)
 * in `src/core/staff/StaffManager.ts`:
 *
 *   import type { StaffManager as StaffManagerContract } from '../types.ts';
 *   export class StaffManager implements StaffManagerContract {
 *     constructor(
 *       map: ParkMap,
 *       economy: EconomyManagerContract,
 *       options?: StaffManagerOptions,
 *     ) { ... }
 *   }
 *
 * Construction + wiring order (T6.3): `new StaffManager(world, economy, {
 * seed, autoBreakdowns, breakdownChancePerSecond, forcedBreakdown })`, then
 * `staff.bindGuests(guests)` and `staff.bindRides(operations, flatRides)` before
 * the first tick. Both bind methods are one-way (no back-references).
 * `bindGuests(guests | null)` returns true and stores the reference only while
 * no staff is in `'to-litter'`/`'cleaning'`; otherwise false with no mutation.
 * `bindRides(coaster | null, flatRides | null)` returns true and stores both
 * references only while no breakdown status is active and no staff is in
 * `'to-repair'`/`'repairing'`; otherwise false with no mutation. Passing null
 * clears the respective binding(s).
 *
 * `hireStaff(type, tile?)`: validates `type ∈ STAFF_TYPES`, `staffCount <
 * STAFF_MAX_COUNT`, and `tile` (default `map.getEntrance()` = PARK_ENTRANCE)
 * is an integer in-bounds walkable tile (else null with no mutation). New id
 * = next 1-based monotonic id (never reused); starts `'idle'` at the tile
 * centre, heading 0, all targets/timers null/0. Hiring never moves money
 * (wages are charged monthly). Returns the live StaffEntity view.
 *
 * `fireStaff(id)`: unknown id → false. Removes the staff member, increments
 * `stats.fired`, and cleanly clears any assignment: a fired mechanic releases
 * its breakdown status back to `'broken_down'` with `mechanicId = null`,
 * `repairRemainingSeconds = 0` (failsafe continues; another mechanic may be
 * dispatched next tick); a fired handyman's target litter becomes unclaimed.
 * Returns true. Firing all staff resets the wage accumulator to 0.
 *
 * `forceBreakdown(rideKind, rideId, kind = 'safety_cutout')`: immediate
 * test/debug forcing outside tick order. Resolves the ride: coaster requires
 * bound operations with `rideId === rideId`, non-null `entranceExit`, and
 * `!brokenDown`; flat ride requires bound flatRides with that existing ride
 * and `!isBroken(rideId)`. On success performs the breakdown action exactly
 * as in tick step 2 (calls `setBroken(true)`, creates `'broken_down'` status
 * with the ride's repair tile, emits `'breakdown'`, increments
 * `stats.breakdownsTriggered`) and returns true; invalid/already-broken rides
 * return false with no mutation. It consumes no RNG draw. Mechanic dispatch
 * happens on the next `tick` (step 4).
 *
 * -------------------------------------------------------------------------
 * `tick(dt)` EXACT DETERMINISTIC STEP ORDER (non-finite/non-positive dt →
 * return with NO state change, no RNG draw, no event):
 *   1. Clock & wages: `elapsedSeconds += dt`; if staff exist, `wageTimer += dt`
 *      and while `wageTimer >= STAFF_WAGE_PERIOD_SECONDS` subtract one period
 *      and charge every staff member once in ascending id order via
 *      `economy.spend(STAFF_WAGES[type], 'build', STAFF_WAGE_LABELS[type])`
 *      (`stats.wagesPaid +=` only on success). With zero staff, `wageTimer = 0`.
 *   2. Breakdown triggers (in this order):
 *      a. Pending `forcedBreakdown` option: if target exists with repair tile
 *         and is operational, trigger it (default kind `'safety_cutout'`) and
 *         clear the pending request; otherwise leave it pending. No draw.
 *      b. If `autoBreakdowns`: iterate eligible rides — coaster first (if bound,
 *         `rideId !== null`, `entranceExit !== null`, `phase === 'open'`,
 *         `!brokenDown`), then flat rides ascending id that are `!isBroken`,
 *         have a valid `entranceAccess`, and have `phase !== 'idle' ||
 *         queue.length > 0`. For EACH eligible ride draw one uniform `u` from
 *         the breakdown PRNG; if `u < min(1, chancePerSecond * dt)` draw a
 *         second uniform `v` and use kind `v < 0.5 ? 'safety_cutout' :
 *         'restraints_stuck'`, then trigger that ride's breakdown.
 *         Triggering calls `setBroken(true)` immediately (safe rider release /
 *         park train / close), creates a `'broken_down'` status with
 *         `repairTile`, `position`, `brokenAtSeconds = elapsedSeconds`,
 *         `autoRecoverRemainingSeconds = BREAKDOWN_AUTO_RECOVER_SECONDS`,
 *         `repairRemainingSeconds = 0`, `mechanicId = null`, increments
 *         `stats.breakdownsTriggered`, and emits `'breakdown'`.
 *   3. Reconcile existing statuses (coaster first, then flat ascending id):
 *      if the ride no longer exists (coaster id changed/null/no booths, flat
 *      ride removed) or its manager reports it operational (`!brokenDown` /
 *      `!isBroken`), free any assigned mechanic back to `'idle'` (clear
 *      target/path, keep position) and drop the status with no event; if a
 *      mechanic was fired/missing while `'repairing'`, downgrade the status to
 *      `'broken_down'`, `mechanicId = null`, `repairRemainingSeconds = 0`.
 *   4. Mechanic dispatch (statuses in deterministic order: coaster then flat
 *      ascending id): for each `'broken_down'` status with `mechanicId ===
 *      null`, find the lowest-id staff member with `type === 'mechanic'` and
 *      `state === 'idle'` that has a valid A* route over connected walkable
 *      tiles from its current tile to `status.repairTile` (no route → skip
 *      that mechanic and try the next). Assign it: `state = 'to-repair'`,
 *      `targetRideKind/targetRideId`, `targetTile = repairTile`, clear
 *      `targetLitterId`, set path; set `status.mechanicId`; increment
 *      `stats.breakdownsDispatched`; emit `'mechanic_dispatched'` (mechanicId).
 *   5. Staff turns in ascending staff id order (one action per staff):
 *      - `'patrolling'`/`'to-litter'`/`'to-repair'`: advance along the assigned
 *        path at STAFF_WALK_SPEED tiles/s with the same linear tile-centre /
 *        terrain-height interpolation and heading rule as guests; on arriving
 *        at the final tile: `'to-litter'` (if the target litter still exists)
 *        → `'cleaning'` with `sweepRemainingSeconds = STAFF_SWEEP_SECONDS` and
 *        snap to tile centre (if litter vanished → `'idle'`, clear targets);
 *        `'to-repair'` (if the status is `'broken_down'` and ride still broken)
 *        → `'repairing'` with `repairRemainingSeconds = MECHANIC_REPAIR_SECONDS`,
 *        status `'repairing'` + `repairRemainingSeconds` synced, snap to tile
 *        centre, emit `'repair_started'` (mechanicId); otherwise → `'idle'`
 *        and clear targets; `'patrolling'` arrival → `'idle'`, snap to centre.
 *      - `'cleaning'`: `sweepRemainingSeconds -= dt`; when <= 0 set 0, attempt
 *        `guests.removeLitter(targetLitterId)` (increment `stats.litterCleaned`
 *        only iff it returns true), then `'idle'` and clear targets/timer.
 *      - `'repairing'`: if the status vanished/ride no longer broken → `'idle'`
 *        (clear targets, timer 0); else `repairRemainingSeconds -= dt` (sync
 *        status); when <= 0 set 0, call the ride's `setBroken(false)`, drop
 *        the status, emit `'repair_completed'` (mechanicId, kind), increment
 *        `stats.repairsCompleted`, become `'idle'` and clear targets.
 *      - `'idle'`: no turn action in this step.
 *   6. Handyman task selection (ascending staff id): for each handyman in
 *      `'idle'` or `'patrolling'` state, compute claimed litter ids from all
 *      handymen currently in `'to-litter'`/`'cleaning'`, then find the nearest
 *      UNCLAIMED reachable litter item (A* over connected walkable tiles from
 *      the handyman's current tile; fewest path tiles wins, tie lowest litter
 *      id). If one exists, retarget: `state = 'to-litter'`, `targetLitterId`,
 *      `targetTile = {x,z}` from the litter, path recomputed from current tile,
 *      progress reset (snap to current tile centre). If none exists and the
 *      handyman is `'idle'`, pick a deterministic patrol target: among
 *      reachable walkable tiles at shortest-path distance > 0 choose the one
 *      with the MAXIMUM path length, tie lowest row-major tile index; if one
 *      exists set `state = 'patrolling'`, `targetTile`, assign path; otherwise
 *      stay `'idle'`. A handyman already `'patrolling'` with no litter keeps
 *      its current patrol target/path.
 *   7. Breakdown failsafe (statuses still active, coaster then flat ascending
 *      id): `autoRecoverRemainingSeconds -= dt`; when <= 0 force the ride's
 *      `setBroken(false)`, free any assigned mechanic back to `'idle'` (clear
 *      targets/path, keep position), emit `'auto_recovered'` (mechanicId if
 *      assigned else null, kind), increment `stats.autoRecoveries`, drop the
 *      status. Guarantees no active ride remains broken > 30 simulated seconds.
 *   8. Refresh `parkRating` / rating breakdown from the locked `ParkRating`
 *      formula on the current factors snapshot.
 *
 * `reset(options?)`: if options are supplied any provided field replaces the
 * configured option (omitted fields keep prior values); then sets every bound
 * ride that is broken back to operational via `setBroken(false)` (so no ride is
 * left broken without a tracker), clears staff, statuses, events, stats,
 * pending forced request, timers and wage accumulator, restores next-staff-id
 * = 1, next-event-id = 1, breakdown PRNG = configured seed, rating = neutral
 * 500, elapsedSeconds = 0. Leaves guests (including litter/thoughts), map and
 * economy untouched (wages already charged are not refunded).
 *
 * All read methods expose live read-only views; callers MUST NOT mutate them.
 */
export interface StaffManager extends ParkManagementView {
  /** One-way binds/unbinds the guest source for litter/thoughts/rating. */
  bindGuests(guests: StaffGuestManager | null): boolean;
  /** One-way binds/unbinds the ride managers for breakdowns/repairs. */
  bindRides(
    coaster: BreakdownCoasterOperations | null,
    flatRides: BreakdownFlatRideManager | null,
  ): boolean;
  /**
   * Multi-coaster extension: replaces the bound coaster-operations list while
   * preserving the current `flatRides` binding. Live rebinding is allowed even
   * while breakdown statuses or repair assignments exist (statuses for rides
   * no longer present reconcile away on the next tick). Returns false with no
   * mutation when `coasters` is neither null nor an array of non-null object
   * entries.
   */
  bindCoasterRides(coasters: readonly BreakdownCoasterOperations[] | null): boolean;
  /** Hires a staff member at `tile` (default park entrance); null on failure. */
  hireStaff(type: StaffType, tile?: GridPos): StaffEntity | null;
  /** Fires/removes the staff member; false when id unknown. */
  fireStaff(id: number): boolean;
  /** Test/debug forcing: immediately breaks an operational ride; true iff broken. */
  forceBreakdown(rideKind: RideKind, rideId: number, kind?: BreakdownKind): boolean;
  /** Advances wages, breakdowns, staff actions and rating by dt (exact order above). */
  tick(dt: number): void;
  /** Cold resets staff/breakdown/rating state; guests/map/economy untouched. */
  reset(options?: StaffManagerOptions): void;
}

// -----------------------------------------------------------------------------
// M6 reachable test layout reminder (uses the M4/M5 layouts above)
// -----------------------------------------------------------------------------
//
// With the M5 layout (path column at (16, 1..12), flat rides at x=14 rows 2/6/10
// facing east) and the M4 coaster 6-piece ring at (10..12, 10..11) with booths
// at (15,10)/(17,11), every access tile (16,z) is walkable and connected to
// PARK_ENTRANCE (16,0), so:
//   - `staff.hireStaff('handyman')` spawns at (16,0) and can reach every path
//     tile where guests drop litter;
//   - `staff.hireStaff('mechanic')` can reach the coaster repair tile (16,10)
//     and flat-ride repair tiles (16,2)/(16,6)/(16,10) via A*;
//   - breakdowns on the open coaster or an active flat ride are repairable by
//     a mechanic walking to the corresponding access tile; without a reachable
//     mechanic the 30 s failsafe auto-recovers the ride.

// =============================================================================
// Milestone 7 — Scenarios, R&D research & versioned save/load (T7.0 contract)
// =============================================================================
//
// This section is strictly additive and backward-compatible with M1–M6. It
// locks the shared contract only: concrete behaviour lands in T7.1
// (`src/core/scenarios/ScenarioCatalog.ts`, `src/core/scenarios/ScenarioManager.ts`,
// `src/core/economy/ResearchManager.ts`, `src/core/sim/SaveLoadManager.ts`,
// additive snapshot/hydration methods on the existing `WorldMap`,
// `EconomyManager`, `CoasterBuilder`, `CoasterOperations`, `FlatRideManager`
// and `StaffManager`, and `tests/scenariosAndSave.test.ts`), T7.2 (renderer
// palette support in `TerrainMesh.ts` / `SceneManager.ts`) and T7.3 (scenario
// selector modal, objective pill/overlays, R&D panel and save/load UI in
// `src/ui/**` + `src/main.ts`). No M1–M6 union is widened
// (`TransactionKind`, `RidePhase`, `FlatRidePhase`, `GuestState`,
// `TrackPieceKind`, `BreakdownState`, `StaffState`, etc. keep their exact M6
// members so every existing exhaustive table keeps compiling); every M7
// addition is a new type, constant, additive interface or additive method
// interface.
//
// -----------------------------------------------------------------------------
// M7 OWNERSHIP, CONSTRUCTION & FIXED-STEP INTEGRATION (deterministic)
// -----------------------------------------------------------------------------
// Construction (Lane 3 app loop, T7.3), after the locked M6 construction order:
//
//   const world      = new WorldMap();                       // implements SaveableWorldMap in T7.1
//   const economy    = new EconomyManager();                 // implements SaveableEconomyManager in T7.1
//   const guests     = new GuestManager(park, economy);      // unchanged M6 StaffGuestManager
//   const builder    = new CoasterBuilder(park);             // implements SaveableCoasterBuilder in T7.1
//   const physics    = new CoasterPhysics();
//   const operations = new CoasterOperations(park, economy, physics); // implements SaveableCoasterOperations in T7.1
//   const flatRides  = new FlatRideManager(park, economy);   // implements SaveableFlatRideManager in T7.1
//   const staff      = new StaffManager(park, economy, { seed: 11 }); // implements SaveableStaffManager in T7.1
//   const research   = new ResearchManager(economy);
//   operations.bindGuests(guests);
//   flatRides.bindGuests(guests);
//   staff.bindGuests(guests);
//   staff.bindRides(operations, flatRides);
//   const scenario   = new ScenarioManager({ map: world, economy, guests, builder, physics,
//                                            operations, flatRides, staff, research, clock });
//   const saveLoad   = new SaveLoadManager({ scenario, world, economy, builder, physics,
//                                            operations, flatRides, staff, guests, research, clock });
//   scenario.startScenario('meadows_sandbox');               // resets to the locked sandbox preset
//   // ... scene.setThemePalette(scenario.themePalette) per M7 render wiring below.
//
// `clock` implements `ParkClock` over the app's existing `selection.elapsedSeconds`
// (the same value the HUD top bar shows):
//   const clock: ParkClock = {
//     getElapsedSeconds: () => selection.elapsedSeconds,
//     setElapsedSeconds: (seconds) => { selection.elapsedSeconds = seconds; },
//   };
//
// Independent ownership (no new cyclic references):
//   • `WorldMap` owns terrain + map objects; M7 adds `applyScenarioTerrain`
//     and `exportWorldSnapshot`/`importWorldSnapshot` (in-place replace).
//   • `EconomyManager` owns cash/ledger; M7 adds `exportEconomySnapshot` /
//     `importEconomySnapshot`.
//   • `CoasterBuilder` owns the track chain + closed `Coaster`; M7 adds
//     `exportCoasterSnapshot` / `importCoasterSnapshot`.
//   • `CoasterOperations` owns ride lifecycle/queues/stats; M7 adds
//     `exportOperationsSnapshot` / `importOperationsSnapshot` (snapshot carries
//     durable stats; live queue/phase state is reset on import).
//   • `FlatRideManager` owns flat-ride entities/prices/stats; M7 adds
//     `exportFlatRideSnapshot` / `importFlatRideSnapshot` (durable entities,
//     prices, stats; live phases/queues reset on import).
//   • `StaffManager` owns roster/stats/breakdowns; M7 adds `exportStaffSnapshot`
//     / `importStaffSnapshot` (durable roster, stats, seed; live states reset).
//   • `ResearchManager` owns R&D funding, points and unlock state.
//   • `ScenarioManager` owns active scenario id/definition, status, scenario
//     clock, objective progress reads and scenario start orchestration. It
//     holds one-way read references to the runtime managers and never owns
//     their state; it is the ONLY object that applies scenario terrain/cash/
//     research presets through `startScenario(id)`.
//   • `SaveLoadManager` owns JSON validation/serialization and hydration
//     orchestration only; it holds the context references and mutates them only
//     through the locked snapshot/hydration methods during `applySave`.
//
// M7 fixed simulation step while unpaused (dt = PHYSICS_DT = 0.016 s), exact
// order (extends the locked M6 order without changing it):
//
//   guests.tick(PHYSICS_DT);       // 1. M6 step 1
//   flatRides.tick(PHYSICS_DT);    // 2. M6 step 2
//   operations.tick(PHYSICS_DT);   // 3. M6 step 3
//   staff.tick(PHYSICS_DT);        // 4. M6 step 4 (wages at month boundaries)
//   physics.tick(PHYSICS_DT);      // 5. M6 step 5
//   research.tick(PHYSICS_DT);     // 6. M7 R&D billing/points at month boundaries
//   scenario.tick(PHYSICS_DT);     // 7. M7 objective win/lose + deadline checks
//
// Determinism: research and scenario use NO randomness and NO wall-clock time;
// `ResearchManager.tick` charges the R&D budget through `economy.spend` after
// staff wages of the same month boundary (staff is step 4, research step 6),
// and `ScenarioManager.tick` evaluates the post-step state in step 7. The app
// loop's own `elapsedSeconds += PHYSICS_DT` happens before these steps exactly
// as in M6. `startScenario` and successful save hydration are the only cold
// resets; both are deterministic.
//
// -----------------------------------------------------------------------------
// M7 PERSISTENCE POLICY (EXACT, EXPLICIT — NO VAGUE SAVE PROMISES)
// -----------------------------------------------------------------------------
// A versioned `SerializedSaveGame` (format `coasterforge-save`, version 1) is
// a bounded, validated, plain-JSON snapshot. It preserves the durable park:
//   • terrain corner lattice (33×33 heights; derived surfaces recomputed),
//     park entrance, all paths, stalls (id/type/tile/rotation), ride booth
//     pairs (id/rideId/both tiles+rotations), scenery (id/type/tile/rotation)
//     and the next map entity ids; world revision bumps by 1 on import;
//   • the complete coaster builder chain (including an open, unclosed chain),
//     closure flag, closed `Coaster.id`, next coaster id — the closed `Coaster`
//     path and ratings are recomputed bit-identically from the same nodes;
//   • flat rides (exact ids, types, anchors, rotations, ticket prices), next
//     flat-ride id, cumulative flat-ride stats; scenery boost/effective ratings
//     are recomputed deterministically from the restored map;
//   • staff roster (exact ids, types, tiles), next staff id, cumulative staff
//     stats and configured breakdown seed;
//   • finances: exact cash, startingCash, totalSpent, totalEarned,
//     nextTransactionId and the MOST RECENT up to `SAVE_GAME_MAX_TRANSACTIONS`
//     (500) ledger entries (older ledger history is intentionally truncated by
//     `exportEconomySnapshot`; totals/cash/next id remain exact);
//   • research: exact funding level, flags, active category, banked points,
//     unlocked flat rides/track specials, completed categories, month timer,
//     months elapsed, total funds spent and total points earned;
//   • scenario: active scenario id, status, scenario elapsed seconds, won/lost
//     timestamps + lose reason, and guest seed;
//   • cumulative ride stats (`CoasterOperations.stats` and `FlatRideStats`) and
//     the app park clock seconds.
//
// Explicitly NOT serialized — transient live simulation state resets on load:
//   • Guests, litter and guest thoughts are cleared: `guests.reset({ seed:
//     snapshot.scenario.guestSeed })`; guest PRNG restarts from that seed,
//     guest ids/spawn timer/sim clock start fresh. No guest position, path,
//     need, queue membership or thought is saved.
//   • Coaster ride operations reset via `reset()`: phase `'closed'`, empty
//     queue/boarding/riding, batch id 1, `openEventId = 0`, `openedRideId = null`,
//     stall recovery 0, broken flag cleared; the train is parked idle at the
//     station (`CoasterPhysics.setCoaster(coaster)` then `physics.reset()`; or
//     `setCoaster(null)` when no closed coaster). Only cumulative `RideStats`
//     are restored afterwards.
//   • Flat rides reset to live phase `'idle'` with zero timers, empty queues and
//     batch ids 1; broken flags cleared; entity/prices/stats restored.
//   • Staff reset to live state `'idle'` at their saved tiles (heading 0, no
//     targets/paths/timers); wage/elapsed accumulators 0; all active breakdown
//     statuses cleared (all rides operational); breakdown event log cleared and
//     next event id 1; breakdown PRNG reseeded from the saved seed; park rating
//     immediately recomputed from the restored (empty guest/thought/litter)
//     state and restored staff roster.
//   • Scenario terminal status is preserved verbatim (won/lost remains frozen
//     until a new `startScenario`); an in-progress scenario resumes at its
//     saved elapsed time and evaluates objectives on the next tick, from the
//     reset clean checkpoint.
// Consequence: all restored durable state continues deterministically from the
// same inputs (exact continuation for terrain/objects/finances/research/
// scenario clock/coaster geometry/roster/stats); in-flight guest movement,
// ride cycles, queue contents and repair timers are deliberately reset to the
// documented clean idle state, not promised as resumable.
//
// ATOMIC REJECTION: `SaveLoadManager` validates the complete payload (JSON
// syntax + UTF-8 byte bound + strict schema shape + bounds + all semantic,
// occupancy, connectivity, id and cross-field invariants listed on the
// snapshot types/SaveLoadManager below) BEFORE mutating any live state. Any
// rejection returns `{ ok: false }` and leaves every live manager, scenario,
// research state and the park clock unchanged. If an unexpected hydration step
// fails, SaveLoadManager restores a pre-apply rollback snapshot and returns
// error `'hydrate_failed'` (still no partial load).
//
// -----------------------------------------------------------------------------
// M7 RENDER PALETTE WIRING (T7.2 + T7.3)
// -----------------------------------------------------------------------------
// `THEME_PALETTES` below is the single source of truth for all palette colors.
// `ScenarioManager` implements `ThemePaletteView` (`themePalette` getter derived
// from the active scenario definition, restored by save load). Lane 2 (T7.2):
//   • `SceneManager` gains an optional 8th constructor argument
//     `theme?: ThemePaletteView` and a public method
//     `setThemePalette(palette: ThemePalette): void` (idempotent; no-op when
//     unchanged).
//   • `TerrainMesh` rebuilds vertex colors using `THEME_PALETTES[palette]`
//     (grass checkerboard grassA/grassB, dirt, sand, lakebed water bed,
//     `'path'` tiles path, cutaway base earth) and its water material color/
//     emissive from `water`; the rebuild MUST trigger on a palette change even
//     when `map.revision` is unchanged.
//   • `SceneManager` sets `scene.background` and its `FogExp2` color/density
//     from `sky`/`fogDensity`, the `DirectionalLight` color/intensity from
//     `sun`/`sunIntensity`, and the `HemisphereLight` sky/ground colors and
//     intensity from `hemisphereSky`/`hemisphereGround`/`hemisphereIntensity`.
// Lane 3 (T7.3): pass `scenario` as the 8th SceneManager argument (or call
// `scene.setThemePalette(scenario.themePalette)` at startup), call
// `scene.setThemePalette(scenario.themePalette)` after `scenario.startScenario`
// and after any successful save load (which restores `ScenarioManager`).
// `terrain`/render must never mutate core state.
//
// RESEARCH GATING NOTE: `ResearchManager` publishes unlock state; Lane 3 uses
// `isFlatRideUnlocked` / `isTrackSpecialUnlocked` to disable/lock palette
// entries. Core builders/managers remain ungated at the API level so direct
// placements and all M1–M6 tests keep their exact existing behaviour. Meadows
// Sandbox is `freeUnlocks: true` + `researchEnabled: false` (all flat rides and
// track specials unlocked, no R&D charges), preserving current play.

// -----------------------------------------------------------------------------
// M7 THEME PALETTES (render palette wiring + scenario identity)
// -----------------------------------------------------------------------------

/** Terrain/lighting palette theme selectable by scenarios (docs/TASKS_EXPANSION T7). */
export type ThemePalette = 'temperate' | 'desert' | 'alpine';

/** Canonical HUD/test order of theme palettes. */
export const THEME_PALETTE_IDS: readonly ThemePalette[] = ['temperate', 'desert', 'alpine'];

/**
 * Complete color/lighting preset consumed by Lane 2 (`TerrainMesh`,
 * `SceneManager`). All colors are 6-digit `#rrggbb` hex strings.
 * `temperate` reproduces the locked M1–M6 diorama look exactly so the default
 * Meadows Sandbox scenario keeps current play visually unchanged.
 */
export interface ThemePaletteColors {
  readonly grassA: string;
  readonly grassB: string;
  readonly dirt: string;
  readonly sand: string;
  readonly lakebed: string;
  readonly water: string;
  readonly earth: string;
  readonly path: string;
  readonly sky: string;
  readonly sun: string;
  readonly hemisphereSky: string;
  readonly hemisphereGround: string;
  readonly sunIntensity: number;
  readonly hemisphereIntensity: number;
  readonly fogDensity: number;
}

/** Locked palette values (`temperate` = existing M1–M6 palette). */
export const THEME_PALETTES: Readonly<Record<ThemePalette, ThemePaletteColors>> = {
  temperate: {
    grassA: '#56b870',
    grassB: '#4ea866',
    dirt: '#8c6d53',
    sand: '#e6d19f',
    lakebed: '#b59a6b',
    water: '#38bdf8',
    earth: '#4a3728',
    path: '#e2e8f0',
    sky: '#fde6c8',
    sun: '#ffdfae',
    hemisphereSky: '#fff1dc',
    hemisphereGround: '#5a6b4a',
    sunIntensity: 2.4,
    hemisphereIntensity: 0.85,
    fogDensity: 0.007,
  },
  desert: {
    grassA: '#d9a95e',
    grassB: '#cc974b',
    dirt: '#a06a3c',
    sand: '#f0d59a',
    lakebed: '#b48a5e',
    water: '#2ea7d9',
    earth: '#5b3d24',
    path: '#f3e6cf',
    sky: '#f7d9a8',
    sun: '#ffe0a3',
    hemisphereSky: '#fff0d2',
    hemisphereGround: '#8a6a4a',
    sunIntensity: 2.7,
    hemisphereIntensity: 0.8,
    fogDensity: 0.006,
  },
  alpine: {
    grassA: '#e8f1f5',
    grassB: '#d8e6ee',
    dirt: '#8a8f96',
    sand: '#cdd8de',
    lakebed: '#8fa6b3',
    water: '#5cc6ee',
    earth: '#3f4a52',
    path: '#f5f7fa',
    sky: '#dbeafe',
    sun: '#eaf4ff',
    hemisphereSky: '#f0f8ff',
    hemisphereGround: '#6b7f8f',
    sunIntensity: 2.1,
    hemisphereIntensity: 0.95,
    fogDensity: 0.009,
  },
};

/** Minimal read-only source for the active render palette (implemented by ScenarioManager). */
export interface ThemePaletteView {
  readonly themePalette: ThemePalette;
}

// -----------------------------------------------------------------------------
// M7 SCENARIO TYPES, OBJECTIVES & FIVE LOCKED PRESETS
// -----------------------------------------------------------------------------

/** Stable scenario identifiers in canonical HUD order. */
export type ScenarioId =
  | 'meadows_sandbox'
  | 'canyon_rush'
  | 'alpine_peaks'
  | 'tight_budget'
  | 'thrill_seeker';

/** Canonical scenario order for the New Scenario selector modal (default first). */
export const SCENARIO_IDS: readonly ScenarioId[] = [
  'meadows_sandbox',
  'canyon_rush',
  'alpine_peaks',
  'tight_budget',
  'thrill_seeker',
];

/** Default scenario (`meadows_sandbox` keeps the current M6 sandbox play). */
export const DEFAULT_SCENARIO_ID: ScenarioId = 'meadows_sandbox';

/** Difficulty badge label for the scenario selector. */
export type ScenarioDifficulty = 'sandbox' | 'easy' | 'medium' | 'hard' | 'expert';

/** Deterministic terrain generator preset keyed by scenario. */
export type ScenarioTerrainPreset =
  | 'meadows'
  | 'canyon'
  | 'alpine'
  | 'budget_plains'
  | 'thrill_hills';

/** Water-feature class produced by a scenario terrain generator. */
export type ScenarioWaterFeature = 'basin' | 'river' | 'lake' | 'ponds' | 'twin_lake';

/**
 * Deterministic terrain generator parameters. `ScenarioCatalog.generateTerrain`
 * maps this spec (plus the scenario id) to a 33×33 corner-height lattice using
 * only deterministic arithmetic (no `Math.random`, no clock). Guarantees for
 * every preset:
 *  • `cornerHeights` length = `CORNER_LATTICE_SIZE * CORNER_LATTICE_SIZE` (1089),
 *    row-major `index = cz * 33 + cx`, integer levels in [MIN_ELEVATION,
 *    MAX_ELEVATION] (0..12), adjacent ±X/±Z corners differ by at most 1;
 *  • all tiles within `entranceDryRadius` (Chebyshev tiles) of PARK_ENTRANCE
 *    `(16, 0)` are dry (every corner >= `WATER_LEVEL` = 2) so the entrance and
 *    starting plaza are buildable;
 *  • the water feature yields at least one `'water'` tile (some corner < 2);
 *  • the five presets produce pairwise-distinct lattices and the
 *    `meadows_sandbox` lattice equals the default `WorldMap` seed: flat level 3
 *    with lattice basin at (22,22) — dist <= 1 → 0, <= 2 → 1, <= 3 → 2, else 3.
 */
export interface ScenarioTerrainSpec {
  readonly preset: ScenarioTerrainPreset;
  /** Deterministic generator seed (integer 0..0xffffffff). */
  readonly seed: number;
  /** Nominal dry ground elevation level (integer 0..12). */
  readonly baseLevel: number;
  /** Maximum relief amplitude above base in levels (integer 0..7). */
  readonly relief: number;
  /** Waterline elevation used by the generator (WATER_LEVEL = 2). */
  readonly waterLevel: number;
  readonly waterFeature: ScenarioWaterFeature;
  /** Dry radius (in tiles, >= 1) around PARK_ENTRANCE guaranteed buildable. */
  readonly entranceDryRadius: number;
}

/** Metric kinds evaluated by ScenarioManager for win objectives. */
export type ScenarioObjectiveKind =
  | 'guest_count'
  | 'cash'
  | 'park_rating'
  | 'ride_count'
  | 'flat_ride_count'
  | 'coaster_count'
  | 'scenery_count'
  | 'stall_count'
  | 'staff_count'
  | 'riders_completed'
  | 'completed_rides'
  | 'coaster_excitement'
  | 'research_unlocked';

/** Canonical order of scenario objective metric kinds. */
export const SCENARIO_OBJECTIVE_KINDS: readonly ScenarioObjectiveKind[] = [
  'guest_count',
  'cash',
  'park_rating',
  'ride_count',
  'flat_ride_count',
  'coaster_count',
  'scenery_count',
  'stall_count',
  'staff_count',
  'riders_completed',
  'completed_rides',
  'coaster_excitement',
  'research_unlocked',
];

/** Display unit hint for objective progress UI. */
export type ScenarioObjectiveUnit =
  | 'guests'
  | 'dollars'
  | 'rating'
  | 'rides'
  | 'riders'
  | 'points'
  | 'excitement';

/**
 * One win-condition threshold. An objective is complete iff
 * `current >= target`; non-finite or negative current metrics count as 0.
 * Objective metrics are derived live from the bound ScenarioRuntime:
 *   • guest_count          = guests.guestCount (max GUEST_MAX_COUNT = 64)
 *   • cash                 = economy.cash
 *   • park_rating          = staff.parkRating (0..999)
 *   • ride_count           = flatRides.getFlatRides().length + (builder.getCoaster() !== null ? 1 : 0)
 *   • flat_ride_count      = flatRides.getFlatRides().length
 *   • coaster_count        = builder.getCoaster() !== null ? 1 : 0
 *   • scenery_count        = map.getSceneryStats().total
 *   • stall_count          = map.getStalls().length
 *   • staff_count          = staff.staffCount
 *   • riders_completed     = operations.stats.ridersCompleted + flatRides.stats.ridersCompleted
 *   • completed_rides      = operations.stats.completedRides + flatRides.stats.completedCycles
 *   • coaster_excitement   = builder.getCoaster()?.ratings.excitement ?? 0
 *   • research_unlocked    = research.unlockedCount
 */
export interface ScenarioObjective {
  /** Stable objective id (unique within a scenario definition). */
  readonly id: string;
  readonly kind: ScenarioObjectiveKind;
  /** Short human-readable label (e.g. 'Reach park rating 600'). */
  readonly label: string;
  readonly target: number;
  readonly unit?: ScenarioObjectiveUnit;
}

/** Live, read-only objective progress snapshot consumed by the HUD. */
export interface ScenarioObjectiveProgress {
  readonly id: string;
  readonly kind: ScenarioObjectiveKind;
  readonly label: string;
  readonly current: number;
  readonly target: number;
  readonly unit?: ScenarioObjectiveUnit;
  readonly completed: boolean;
  /** Clamped progress ratio in [0, 1]; 1 when target <= 0. */
  readonly fraction: number;
}

/** Scenario lifecycle status. Terminal states stay frozen until a new scenario starts. */
export type ScenarioStatus = 'in_progress' | 'won' | 'lost';

/** Canonical status order. */
export const SCENARIO_STATUSES: readonly ScenarioStatus[] = ['in_progress', 'won', 'lost'];

/** Why a scenario was lost. */
export type ScenarioLoseReason = 'deadline' | 'park_rating';

/** Complete immutable scenario preset definition. */
export interface ScenarioDefinition {
  readonly id: ScenarioId;
  readonly name: string;
  readonly description: string;
  readonly difficulty: ScenarioDifficulty;
  readonly palette: ThemePalette;
  readonly terrain: ScenarioTerrainSpec;
  /** Whole-dollar starting cash; `startScenario` calls `economy.reset(startingCash)`. */
  readonly startingCash: number;
  /** Initial R&D funding level applied by `research.applyScenario(definition)`. */
  readonly startingFunding: ResearchFundingLevel;
  /** False only for the free-play sandbox; disables R&D billing on `ResearchManager.tick`. */
  readonly researchEnabled: boolean;
  /** True only for Meadows Sandbox: every flat ride and track special unlocked from the start. */
  readonly freeUnlocks: boolean;
  /** Positive whole simulated seconds deadline, or null for no deadline (sandbox). */
  readonly timeLimitSeconds: number | null;
  /** Win conditions; ALL must complete. Empty + sandbox never auto-wins. */
  readonly objectives: readonly ScenarioObjective[];
  /** Immediate-loss park-rating threshold in 0..999, or null when none. */
  readonly failBelowParkRating: number | null;
  /** Deterministic guest PRNG seed handed to `guests.reset({ seed })`. */
  readonly guestSeed: number;
  /** Deterministic staff breakdown PRNG seed handed to `staff.reset({ seed })`. */
  readonly staffSeed: number;
}

/** Simulated seconds in one scenario/research month (60 s = STAFF_WAGE_PERIOD_SECONDS). */
export const SCENARIO_SECONDS_PER_MONTH = STAFF_WAGE_PERIOD_SECONDS;

/**
 * LOCKED five scenario presets (Meadows Sandbox first). Values are immutable
 * data; `ScenarioCatalog.definitions` must expose these exact definitions in
 * `SCENARIO_IDS` order. Notes:
 *  • Meadows Sandbox keeps current play: `STARTING_CASH` ($10,000), existing
 *    default `WorldMap` terrain, no deadline, no fail threshold, no objectives,
 *    free unlocks (all rides/track specials) and no R&D charges; seeds match
 *    the M6 app defaults (guest seed 1, staff seed 11).
 *  • Time deadlines are simulated seconds at 60 s per month: Canyon Rush 8
 *    months, Alpine Peaks 10 months, Tight Budget 6 months, Thrill Seeker 9.
 *  • Guest-count targets stay <= GUEST_MAX_COUNT (64).
 */
export const SCENARIO_DEFINITIONS: Readonly<Record<ScenarioId, ScenarioDefinition>> = {
  meadows_sandbox: {
    id: 'meadows_sandbox',
    name: 'Meadows Sandbox',
    description:
      'A relaxed green meadow with free unlocks, unlimited time and no fail conditions. Build freely — the classic CoasterForge park.',
    difficulty: 'sandbox',
    palette: 'temperate',
    terrain: {
      preset: 'meadows',
      seed: 0,
      baseLevel: 3,
      relief: 0,
      waterLevel: WATER_LEVEL,
      waterFeature: 'basin',
      entranceDryRadius: 5,
    },
    startingCash: STARTING_CASH,
    startingFunding: 'none',
    researchEnabled: false,
    freeUnlocks: true,
    timeLimitSeconds: null,
    objectives: [],
    failBelowParkRating: null,
    guestSeed: GUEST_DEFAULT_SEED,
    staffSeed: 11,
  },
  canyon_rush: {
    id: 'canyon_rush',
    name: 'Canyon Rush',
    description:
      'Carve a thriving oasis into an ochre canyon. Attract 40 guests and raise the park rating to 600 within 8 months.',
    difficulty: 'easy',
    palette: 'desert',
    terrain: {
      preset: 'canyon',
      seed: 101,
      baseLevel: 3,
      relief: 6,
      waterLevel: WATER_LEVEL,
      waterFeature: 'river',
      entranceDryRadius: 5,
    },
    startingCash: 12_000,
    startingFunding: 'medium',
    researchEnabled: true,
    freeUnlocks: false,
    timeLimitSeconds: 480,
    objectives: [
      {
        id: 'guests',
        kind: 'guest_count',
        label: 'Attract 40 guests',
        target: 40,
        unit: 'guests',
      },
      {
        id: 'rating',
        kind: 'park_rating',
        label: 'Reach park rating 600',
        target: 600,
        unit: 'rating',
      },
    ],
    failBelowParkRating: 200,
    guestSeed: 17,
    staffSeed: 23,
  },
  alpine_peaks: {
    id: 'alpine_peaks',
    name: 'Alpine Peaks',
    description:
      'Tame a snowy mountain valley. Build 3 rides, attract 45 guests and reach a 650 park rating within 10 months.',
    difficulty: 'medium',
    palette: 'alpine',
    terrain: {
      preset: 'alpine',
      seed: 202,
      baseLevel: 3,
      relief: 7,
      waterLevel: WATER_LEVEL,
      waterFeature: 'lake',
      entranceDryRadius: 5,
    },
    startingCash: 14_000,
    startingFunding: 'medium',
    researchEnabled: true,
    freeUnlocks: false,
    timeLimitSeconds: 600,
    objectives: [
      {
        id: 'rides',
        kind: 'ride_count',
        label: 'Build 3 rides',
        target: 3,
        unit: 'rides',
      },
      {
        id: 'guests',
        kind: 'guest_count',
        label: 'Attract 45 guests',
        target: 45,
        unit: 'guests',
      },
      {
        id: 'rating',
        kind: 'park_rating',
        label: 'Reach park rating 650',
        target: 650,
        unit: 'rating',
      },
    ],
    failBelowParkRating: 250,
    guestSeed: 29,
    staffSeed: 31,
  },
  tight_budget: {
    id: 'tight_budget',
    name: 'Tight Budget',
    description:
      'Start with only $3,500. Grow the bank to $6,000 while serving 30 guests within 6 months.',
    difficulty: 'hard',
    palette: 'temperate',
    terrain: {
      preset: 'budget_plains',
      seed: 303,
      baseLevel: 3,
      relief: 1,
      waterLevel: WATER_LEVEL,
      waterFeature: 'ponds',
      entranceDryRadius: 5,
    },
    startingCash: 3_500,
    startingFunding: 'low',
    researchEnabled: true,
    freeUnlocks: false,
    timeLimitSeconds: 360,
    objectives: [
      {
        id: 'cash',
        kind: 'cash',
        label: 'Grow cash to $6,000',
        target: 6_000,
        unit: 'dollars',
      },
      {
        id: 'guests',
        kind: 'guest_count',
        label: 'Attract 30 guests',
        target: 30,
        unit: 'guests',
      },
    ],
    failBelowParkRating: null,
    guestSeed: 37,
    staffSeed: 41,
  },
  thrill_seeker: {
    id: 'thrill_seeker',
    name: 'Thrill Seeker',
    description:
      'Engineer a headline coaster with excitement 6.0 or higher, carry 100 riders and hold a 650 park rating within 9 months.',
    difficulty: 'expert',
    palette: 'temperate',
    terrain: {
      preset: 'thrill_hills',
      seed: 404,
      baseLevel: 3,
      relief: 4,
      waterLevel: WATER_LEVEL,
      waterFeature: 'twin_lake',
      entranceDryRadius: 5,
    },
    startingCash: 15_000,
    startingFunding: 'high',
    researchEnabled: true,
    freeUnlocks: false,
    timeLimitSeconds: 540,
    objectives: [
      {
        id: 'excitement',
        kind: 'coaster_excitement',
        label: 'Build a coaster with excitement 6.0',
        target: 6.0,
        unit: 'excitement',
      },
      {
        id: 'riders',
        kind: 'riders_completed',
        label: 'Carry 100 riders',
        target: 100,
        unit: 'riders',
      },
      {
        id: 'rating',
        kind: 'park_rating',
        label: 'Reach park rating 650',
        target: 650,
        unit: 'rating',
      },
    ],
    failBelowParkRating: 250,
    guestSeed: 43,
    staffSeed: 47,
  },
};

/** Deterministic terrain produced for a scenario. */
export interface ScenarioTerrain {
  readonly scenarioId: ScenarioId;
  readonly palette: ThemePalette;
  /** 33×33 corner lattice row-major (`cz * 33 + cx`); validated per ScenarioTerrainSpec. */
  readonly cornerHeights: readonly number[];
}

/**
 * Scenario catalog contract. Concrete class `ScenarioCatalog` in
 * `src/core/scenarios/ScenarioCatalog.ts` (T7.1):
 *
 *   export class ScenarioCatalog implements ScenarioCatalogContract {
 *     constructor() { ... } // no arguments
 *   }
 *
 * `definitions` equals `SCENARIO_DEFINITIONS` in `SCENARIO_IDS` order. `getScenario`
 * returns null for unknown ids. `generateTerrain(id)` is pure/deterministic:
 * repeated calls and separate catalog instances return elements equal to the same
 * validated 1089-number lattice; returned arrays are independent snapshots
 * (mutating them cannot affect later calls). Returns null for unknown ids.
 */
export interface ScenarioCatalog {
  readonly definitions: readonly ScenarioDefinition[];
  getScenario(id: ScenarioId): ScenarioDefinition | null;
  generateTerrain(id: ScenarioId): ScenarioTerrain | null;
}

// -----------------------------------------------------------------------------
// M7 SCENARIO SNAPSHOT, RUNTIME & MANAGER CONTRACT
// -----------------------------------------------------------------------------

/** Durable scenario state saved/restored in the versioned save game. */
export interface ScenarioSnapshot {
  readonly scenarioId: ScenarioId;
  readonly status: ScenarioStatus;
  /** Scenario simulated seconds elapsed (finite >= 0; frozen once won/lost). */
  readonly elapsedSeconds: number;
  readonly wonAtSeconds: number | null;
  readonly lostAtSeconds: number | null;
  readonly loseReason: ScenarioLoseReason | null;
  /** Guest seed applied by `guests.reset({ seed: guestSeed })` on save hydration. */
  readonly guestSeed: number;
}

/**
 * Live read-only views ScenarioManager reads each time it evaluates objectives
 * or starts a scenario. All managers are passed directly by Lane 3 (one-way:
 * ScenarioManager never becomes owned by them). `clock` is optional; when
 * present `startScenario` resets it to 0 (app park elapsed clock).
 */
export interface ScenarioRuntime {
  readonly map: ScenarioTerrainMap;
  readonly economy: EconomyManager;
  readonly guests: GuestManager;
  readonly builder: CoasterBuilder;
  readonly physics: CoasterPhysics;
  readonly operations: BreakdownCoasterOperations;
  readonly flatRides: BreakdownFlatRideManager;
  readonly staff: StaffManager;
  readonly research: ResearchManager;
  /**
   * Milestone 9 (optional; T9.1/T9.3 wire it): finance manager owning entry
   * fee, loan and 12-month report ring buffer. When `economy` itself
   * implements `FinanceManager` (the T9.1 concrete `EconomyManager`), pass the
   * same instance here so `startScenario` resets finance after the economy
   * reset and `SimulationEngine` advances monthly rollovers after research.
   */
  readonly finance?: FinanceManager;
  /**
   * Milestone 9 (optional; T9.1/T9.3 wire it): timed marketing campaigns.
   * `startScenario` calls `marketing.reset()` after the economy reset so no
   * campaign survives a new/restarted scenario.
   */
  readonly marketing?: MarketingManager;
  /**
   * Multi-coaster fleet (optional additive runtime view). When present,
   * `startScenario` calls `coasterFleet.resetAll()` in place of
   * `operations.reset()` (and skips direct `builder.clear()` /
   * `physics.setCoaster(null)`), and objective metrics aggregate closed fleet
   * coasters and summed rider/completed-ride stats across all units. When
   * omitted, legacy single-coaster behaviour is unchanged.
   */
  readonly coasterFleet?: CoasterFleet;
  readonly clock?: ParkClock;
}

/** Construction options for ScenarioManager. */
export interface ScenarioManagerOptions {
  /** Catalog implementation; defaults to `new ScenarioCatalog()` (T7.1). */
  readonly catalog?: ScenarioCatalog;
  /** Initially active scenario id; defaults to `DEFAULT_SCENARIO_ID` ('meadows_sandbox'). */
  readonly initialScenarioId?: ScenarioId;
  /** Initial scenario elapsed seconds; defaults to 0 (finite >= 0, else 0). */
  readonly initialElapsedSeconds?: number;
}

/**
 * Shared read-only scenario view for Lane 2 (palette via ThemePaletteView) and
 * Lane 3 (objective pill, scenario modal, win/lose overlay). No mutators.
 */
export interface ScenarioView extends ThemePaletteView {
  /** Active scenario id. */
  readonly scenarioId: ScenarioId;
  /** Active locked definition (from the catalog). */
  readonly definition: ScenarioDefinition;
  readonly status: ScenarioStatus;
  /** Reason when status === 'lost'; otherwise null. */
  readonly statusReason: ScenarioLoseReason | null;
  /** Simulated seconds since the active scenario started (frozen once terminal). */
  readonly elapsedSeconds: number;
  /**
   * Seconds left before the deadline: null when the definition has no time
   * limit, otherwise `max(0, timeLimitSeconds - elapsedSeconds)`.
   */
  readonly remainingSeconds: number | null;
  /** Active definition palette (palette wiring source). */
  readonly themePalette: ThemePalette;
  /**
   * Live objective progress in definition order, recomputed on call from the
   * bound runtime (pure read, no mutation, no tick required). `current` is the
   * exact metric value (0 when the metric is unavailable/non-finite);
   * `completed = current >= target`; `fraction = target <= 0 ? 1 :
   * clamp(current / target, 0, 1)`. Sandbox (no objectives) returns [].
   */
  getObjectiveProgress(): readonly ScenarioObjectiveProgress[];
  /** The locked scenario definitions in `SCENARIO_IDS` order. */
  getDefinitions(): readonly ScenarioDefinition[];
}

/**
 * Scenario lifecycle + objective evaluator contract. Concrete class (T7.1):
 *
 *   // src/core/scenarios/ScenarioManager.ts
 *   export class ScenarioManager implements ScenarioManagerContract {
 *     constructor(runtime: ScenarioRuntime, options?: ScenarioManagerOptions) { ... }
 *   }
 *
 * Construction sets the active definition from `options.initialScenarioId`
 * (default `DEFAULT_SCENARIO_ID`; unknown id falls back to the default) and
 * `elapsedSeconds = options.initialElapsedSeconds` (valid finite >= 0, else 0),
 * `status = 'in_progress'`, timestamps/reason null. It does NOT mutate the
 * runtime (no terrain/economy/research reset) — call `startScenario(id)` to
 * apply a preset and reset the park.
 *
 * `startScenario(id)` (returns false with NO mutation when `id` is unknown in
 * the catalog or `catalog.generateTerrain(id)` fails validation). On success,
 * in this exact order:
 *   1. `operations.reset()` (releases ride-bound guests, parks train, clears
 *      ops stats/phase/events);
 *   2. `flatRides.reset()` (releases flat-bound guests, frees footprints);
 *   3. `staff.reset({ seed: definition.staffSeed, autoBreakdowns: true,
 *      breakdownChancePerSecond: STAFF_BREAKDOWN_CHANCE_PER_SECOND,
 *      forcedBreakdown: null })`;
 *   4. `builder.clear()`;
 *   5. `physics.setCoaster(null)`;
 *   6. `guests.reset({ seed: definition.guestSeed })`;
 *   7. `map.applyScenarioTerrain(terrain.cornerHeights)`;
 *   8. `economy.reset(definition.startingCash)`;
 *   9. `research.applyScenario(definition)`;
 *   10. `runtime.clock?.setElapsedSeconds(0)`;
 *   11. set active id/definition, `status = 'in_progress'`, `elapsedSeconds = 0`,
 *       `wonAtSeconds = lostAtSeconds = null`, `loseReason = null`,
 *       `guestSeed = definition.guestSeed`; return true.
 *
 * `restartScenario()` is `startScenario(current scenarioId)`.
 *
 * `tick(dt)` (non-finite/non-positive dt → return with no state change; also
 * no-op when `status !== 'in_progress'`):
 *   1. `elapsedSeconds += dt`;
 *   2. evaluate live objective progress from the runtime; if `definition.objectives`
 *      is non-empty and EVERY objective is completed → `status = 'won'`,
 *      `wonAtSeconds = elapsedSeconds`, `loseReason = null`;
 *   3. else if `failBelowParkRating !== null && staff.parkRating <
 *      failBelowParkRating` → `status = 'lost'`, `lostAtSeconds = elapsedSeconds`,
 *      `loseReason = 'park_rating'`;
 *   4. else if `timeLimitSeconds !== null && elapsedSeconds >= timeLimitSeconds`
 *      → `status = 'lost'`, `lostAtSeconds = elapsedSeconds`,
 *      `loseReason = 'deadline'`.
 * Once terminal, later `tick` calls do nothing (elapsed frozen).
 *
 * `exportScenarioSnapshot()` returns a plain copy of the durable state above.
 * `importScenarioSnapshot(snapshot)` validates (catalog id, status, finite
 * elapsed/won/lost values, status↔timestamp↔reason consistency, guestSeed
 * uint32) and replaces the scenario state WITHOUT touching the runtime; returns
 * false with no mutation on invalid input. It never auto-wins/loses on load;
 * terminal status remains frozen, in-progress re-evaluates on the next tick.
 */
export interface ScenarioManager extends ScenarioView {
  startScenario(id: ScenarioId): boolean;
  restartScenario(): boolean;
  tick(dt: number): void;
  exportScenarioSnapshot(): ScenarioSnapshot;
  importScenarioSnapshot(snapshot: ScenarioSnapshot): boolean;
}

// -----------------------------------------------------------------------------
// M7 R&D RESEARCH (funding, monthly points, deterministic unlocks)
// -----------------------------------------------------------------------------

/** Research project categories (flat rides + track specials). */
export type ResearchCategory = 'flat_rides' | 'track_specials';

/** Canonical category order (also the default project completion order). */
export const RESEARCH_CATEGORIES: readonly ResearchCategory[] = ['flat_rides', 'track_specials'];

/** Unlockable research items: every flat-ride type and every track special. */
export type ResearchUnlockItem = FlatRideType | TrackSpecialType;

/** Monthly R&D funding level (UI: None / Low / Medium / High). */
export type ResearchFundingLevel = 'none' | 'low' | 'medium' | 'high';

/** Canonical HUD/test order of funding levels. */
export const RESEARCH_FUNDING_LEVELS: readonly ResearchFundingLevel[] = [
  'none',
  'low',
  'medium',
  'high',
];

/** Human-readable labels for the R&D Funding panel. */
export const RESEARCH_FUNDING_LABELS: Readonly<Record<ResearchFundingLevel, string>> = {
  none: 'None',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};

/** Ledger label passed to `economy.spend(..., 'build', label)` for R&D. */
export const RESEARCH_FUNDING_LABEL = 'R&D funding';

/** Simulated seconds per R&D billing month (60 s, shared with staff wages). */
export const RESEARCH_MONTH_SECONDS = STAFF_WAGE_PERIOD_SECONDS;

/** Whole-dollar monthly R&D charge per funding level (deducted at month boundaries). */
export const RESEARCH_FUNDING_MONTHLY_COST: Readonly<Record<ResearchFundingLevel, number>> = {
  none: 0,
  low: 150,
  medium: 350,
  high: 800,
};

/** Research points granted per successfully funded month at each funding level. */
export const RESEARCH_POINTS_PER_MONTH: Readonly<Record<ResearchFundingLevel, number>> = {
  none: 0,
  low: 1,
  medium: 3,
  high: 7,
};

/** One unlockable research item definition. */
export interface ResearchItemDefinition {
  readonly id: ResearchUnlockItem;
  readonly category: ResearchCategory;
  readonly label: string;
  /** Whole research points required to unlock this item (> 0). */
  readonly cost: number;
}

/**
 * Locked research catalog: per-category items in deterministic unlock order
 * (`flat_rides` follows FLAT_RIDE_TYPES, `track_specials` follows
 * TRACK_SPECIAL_TYPES). Points are applied to the active category in this order.
 */
export const RESEARCH_ITEMS: Readonly<Record<ResearchCategory, readonly ResearchItemDefinition[]>> = {
  flat_rides: [
    { id: 'ferris_wheel', category: 'flat_rides', label: 'Ferris Wheel', cost: 2 },
    { id: 'swing_carousel', category: 'flat_rides', label: 'Swing Carousel', cost: 3 },
    { id: 'drop_tower', category: 'flat_rides', label: 'Drop Tower', cost: 4 },
  ],
  track_specials: [
    { id: 'bank_left', category: 'track_specials', label: 'Left Bank', cost: 1 },
    { id: 'bank_right', category: 'track_specials', label: 'Right Bank', cost: 1 },
    { id: 'brakes', category: 'track_specials', label: 'Brakes', cost: 2 },
    { id: 'vertical_loop', category: 'track_specials', label: 'Vertical Loop', cost: 4 },
  ],
};

/** Total unlockable research items (7). */
export const RESEARCH_TOTAL_ITEMS = 7;

/**
 * Immutable research state snapshot (also the complete serialized research
 * payload). All fields are primitive/arrays and bounded by save validation:
 *   • `freeUnlocks || !researchEnabled` means all 7 items are unlocked,
 *     completedCategories = both categories, activeCategory = null, monthTimer 0;
 *   • unlocked items always form a canonical-order prefix per category;
 *   • `points` are unspent research points banked toward the active category;
 *   • `monthTimer` is in [0, RESEARCH_MONTH_SECONDS); `monthsElapsed` counts
 *     completed R&D month boundaries; totalFundsSpent/totalPointsEarned are
 *     cumulative non-negative integers.
 */
export interface ResearchState {
  readonly funding: ResearchFundingLevel;
  readonly researchEnabled: boolean;
  readonly freeUnlocks: boolean;
  readonly activeCategory: ResearchCategory | null;
  readonly points: number;
  readonly unlockedFlatRides: readonly FlatRideType[];
  readonly unlockedTrackSpecials: readonly TrackSpecialType[];
  readonly completedCategories: readonly ResearchCategory[];
  readonly monthTimer: number;
  readonly monthsElapsed: number;
  readonly totalFundsSpent: number;
  readonly totalPointsEarned: number;
}

/** Construction/reset options for ResearchManager (defaults keep current free play). */
export interface ResearchManagerOptions {
  /** Free unlocks (default true): all items unlocked, no R&D billing. */
  readonly freeUnlocks?: boolean;
  /** Enables R&D billing (default false); effective free when false. */
  readonly researchEnabled?: boolean;
  /** Initial funding level (default 'none'). */
  readonly funding?: ResearchFundingLevel;
}

/**
 * Read-only research view for Lane 3 R&D panel and palette locking. No
 * mutators. `state` returns a live immutable snapshot (callers must not mutate
 * arrays). The predicate methods are total: unknown/invalid item strings return
 * false without throwing.
 */
export interface ResearchView {
  readonly state: ResearchState;
  /** Number of unlocked items (0..7; 7 when freeUnlocks/!researchEnabled). */
  readonly unlockedCount: number;
  /** True iff every research item is unlocked. */
  readonly allUnlocked: boolean;
  isUnlocked(item: ResearchUnlockItem): boolean;
  isFlatRideUnlocked(type: FlatRideType): boolean;
  isTrackSpecialUnlocked(type: TrackSpecialType): boolean;
  /**
   * Cost in points of the next locked item in `activeCategory`, or null when
   * all items are unlocked / free / no active category.
   */
  getNextUnlockCost(): number | null;
}

/**
 * Deterministic R&D research contract. Concrete class (T7.1):
 *
 *   // src/core/economy/ResearchManager.ts
 *   export class ResearchManager implements ResearchManagerContract {
 *     constructor(economy: EconomyManagerContract, options?: ResearchManagerOptions) { ... }
 *   }
 *
 * Defaults (no options): `freeUnlocks = true`, `researchEnabled = false`,
 * `funding = 'none'` — current M6 play remains fully unlocked with no charges.
 * Effective free mode is `freeUnlocks || !researchEnabled`: all 7 items are
 * unlocked (unlockedFlatRides = FLAT_RIDE_TYPES order, unlockedTrackSpecials =
 * TRACK_SPECIAL_TYPES order), completedCategories = RESEARCH_CATEGORIES order,
 * activeCategory = null, points = 0, monthTimer = 0. Reading state never
 * consumes RNG/time.
 *
 * `applyScenario(definition)`: resets state to the scenario policy:
 *   `freeUnlocks = definition.freeUnlocks || !definition.researchEnabled`,
 *   `researchEnabled = definition.researchEnabled && !definition.freeUnlocks`,
 *   `funding = freeUnlocks ? 'none' : definition.startingFunding`;
 *   if free: all items unlocked/completed, activeCategory null, points 0;
 *   else: unlocked lists empty, completedCategories empty, activeCategory =
 *   RESEARCH_CATEGORIES[0] ('flat_rides'), points 0. In both cases
 *   monthTimer = monthsElapsed = totalFundsSpent = totalPointsEarned = 0.
 *
 * `setFunding(level)`: returns false with no mutation when invalid level, or
 * while effective free mode (freeUnlocks or !researchEnabled); otherwise sets
 * `funding = level` and returns true. `setActiveCategory(category)`: returns
 * false with no mutation when effective free, invalid, already completed, or
 * when activeCategory is already that category? (switching to an incomplete
 * category, including re-selecting the current one, returns true); otherwise
 * sets activeCategory and returns true. Banked `points` carry across a switch.
 *
 * `tick(dt)` (non-finite/non-positive dt ignored; no-op in effective free
 * mode): `monthTimer += dt`; while `monthTimer >= RESEARCH_MONTH_SECONDS`:
 *   subtract one period; `monthsElapsed += 1`;
 *   let cost = RESEARCH_FUNDING_MONTHLY_COST[funding];
 *   let pointsGranted = 0;
 *   if cost > 0 and `economy.spend(cost, 'build', RESEARCH_FUNDING_LABEL)`
 *     returns true: `totalFundsSpent += cost`;
 *     `pointsGranted = RESEARCH_POINTS_PER_MONTH[funding]`;
 *   (if cost === 0 or spend fails, pointsGranted = 0 for that month; no
 *    negative balance and no ledger entry on failure; 'none' never spends)
 *   `points += pointsGranted`; `totalPointsEarned += pointsGranted`;
 *   then spend points in the active category in canonical item order:
 *     while activeCategory !== null and points >= next item cost:
 *       deduct cost, append item to its unlocked list;
 *       when the category's last item unlocks, append category to
 *       completedCategories (canonical order) and set activeCategory to the
 *       first category in RESEARCH_CATEGORIES order not yet completed (or null);
 *     remaining points are kept banked (no reset to 0).
 * `tick` is deterministic and uses no RNG/clock.
 *
 * `reset(options?)`: if options supplied, any provided field replaces the
 * configured option (omitted fields keep prior values; invalid values fall
 * back to defaults); then restores the initial free/empty state from the
 * configured `freeUnlocks`/`researchEnabled`/`funding` (monthTimer=0,
 * monthsElapsed=0, totals=0). Leaves economy/map untouched (already spent funds
 * are not refunded).
 *
 * `exportResearchSnapshot()` returns an independent copy of the complete
 * `ResearchState`. `importResearchSnapshot(snapshot)` validates completely
 * (enums, array membership/uniqueness, prefix unlock order, completed-category
 * consistency, activeCategory incomplete, finite integer points [0,
 * SAVE_GAME_MAX_RESEARCH_POINTS], monthTimer in [0, RESEARCH_MONTH_SECONDS),
 * monthsElapsed integer >= 0, totals integers >= 0, free-mode all-unlocked
 * invariants) and replaces state; returns false with no mutation on invalid
 * input.
 */
export interface ResearchManager extends ResearchView {
  setFunding(level: ResearchFundingLevel): boolean;
  setActiveCategory(category: ResearchCategory): boolean;
  applyScenario(definition: ScenarioDefinition): void;
  tick(dt: number): void;
  reset(options?: ResearchManagerOptions): void;
  exportResearchSnapshot(): ResearchState;
  importResearchSnapshot(snapshot: ResearchState): boolean;
}

// -----------------------------------------------------------------------------
// M7 SNAPSHOT / SAVE GAME TYPES & BOUNDED VALIDATION CONSTANTS
// -----------------------------------------------------------------------------

/** App-owned park clock adapter used for scenario reset + save/load time restore. */
export interface ParkClock {
  /** Simulated park seconds elapsed (finite >= 0). */
  getElapsedSeconds(): number;
  /** Restores the park clock to `seconds` (validated finite >= 0 by callers). */
  setElapsedSeconds(seconds: number): void;
}

/** One serialized stall (service tile is derived from x,z + rotation). */
export interface SerializedStall {
  readonly id: number;
  readonly type: StallType;
  readonly x: number;
  readonly z: number;
  readonly rotation: BuildRotation;
}

/** One serialized scenery entity (serviceTile is derived from rotation for benches). */
export interface SerializedScenery {
  readonly id: number;
  readonly type: SceneryType;
  readonly x: number;
  readonly z: number;
  readonly rotation: BuildRotation;
}

/** One serialized ride entrance/exit booth pair. */
export interface SerializedRideBoothPair {
  readonly id: number;
  readonly rideId: number;
  readonly entranceX: number;
  readonly entranceZ: number;
  readonly entranceRotation: BuildRotation;
  readonly exitX: number;
  readonly exitZ: number;
  readonly exitRotation: BuildRotation;
}

/**
 * Complete serialized map state (terrain + map-owned objects). Track-tile
 * occupancy is rebuilt from `CoasterBuilderSnapshot`; flat-ride reservations
 * are rebuilt from `FlatRideManagerSnapshot`; surfaces are recomputed from
 * `cornerHeights` by the deterministic waterline rule.
 *
 * `exportWorldSnapshot` export order: cornerHeights row-major (length 1089);
 * paths row-major by tile index; stalls/rideBooths/scenery in ascending id
 * (creation) order; next ids >= 1 and strictly greater than the max id in the
 * corresponding list.
 */
export interface WorldMapSnapshot {
  readonly cornerHeights: readonly number[];
  readonly paths: readonly GridPos[];
  readonly stalls: readonly SerializedStall[];
  readonly rideBooths: readonly SerializedRideBoothPair[];
  readonly scenery: readonly SerializedScenery[];
  readonly nextStallId: number;
  readonly nextRideEntranceExitId: number;
  readonly nextSceneryId: number;
  /**
   * Milestone 10 optional additive key (T10.0): explicit elevations for path
   * tiles whose deck is elevated above the tile's derived ground path
   * elevation. OPTIONAL during the lock and omitted whenever the map has no
   * elevated path node, so legacy M1–M9 saves/snapshots keep their exact
   * 8-key shape. When present (9-key exact shape) entries are unique,
   * in-bounds, non-entrance tiles that also appear in `paths`, sorted in
   * row-major tile order, with integer `elevation` levels in [0,
   * MAX_PATH_ELEVATION] satisfying the M10 terrain/water clearance rules. See
   * the Milestone 10 section at the end of this file for the full contract.
   */
  readonly elevatedPaths?: readonly SerializedPathNode[];
}

/** Serializable coaster chain + closed-circuit identity. */
export interface CoasterBuilderSnapshot {
  /** Current chain nodes in travel order (0..SAVE_GAME_MAX_TRACK_NODES). */
  readonly nodes: readonly TrackNode[];
  readonly closed: boolean;
  /** Closed `Coaster.id` (null when !closed). */
  readonly coasterId: number | null;
  /** Next 1-based coaster id (>= 1; > coasterId when closed). */
  readonly nextCoasterId: number;
}

/** Durable coaster operations stats; live lifecycle resets to closed/idle on import. */
export interface CoasterOperationsSnapshot {
  readonly stats: RideStats;
}

/** One serialized coaster unit in a multi-coaster fleet snapshot. */
export interface CoasterFleetUnitSnapshot {
  readonly unitId: number;
  readonly builder: CoasterBuilderSnapshot;
  readonly operations: CoasterOperationsSnapshot;
}

/**
 * Serializable multi-coaster fleet state. `units` are in creation order;
 * `activeUnitId` must match one unit; `nextUnitId` is strictly greater than
 * every unit id. Global coaster ids are derived from each builder snapshot's
 * closed `coasterId`/`nextCoasterId` on import.
 */
export interface CoasterFleetSnapshot {
  readonly units: readonly CoasterFleetUnitSnapshot[];
  readonly activeUnitId: number;
  readonly nextUnitId: number;
}

/** One serialized flat-ride entity (footprint/access derived from x,z + rotation). */
export interface SerializedFlatRide {
  readonly id: number;
  readonly type: FlatRideType;
  readonly x: number;
  readonly z: number;
  readonly rotation: BuildRotation;
  readonly ticketPrice: number;
}

/** Durable flat-ride state; live phases/queues reset to idle on import. */
export interface FlatRideManagerSnapshot {
  /** Flat rides in ascending id order. */
  readonly flatRides: readonly SerializedFlatRide[];
  readonly nextRideId: number;
  readonly stats: FlatRideStats;
}

/** One serialized employee (live state resets to idle at the saved tile). */
export interface SerializedStaffMember {
  readonly id: number;
  readonly type: StaffType;
  readonly x: number;
  readonly z: number;
}

/** Durable staff roster/stats/seed; live states/breakdowns reset on import. */
export interface StaffManagerSnapshot {
  readonly staff: readonly SerializedStaffMember[];
  readonly nextStaffId: number;
  readonly stats: StaffStats;
  /** Configured breakdown PRNG seed restored by `reset({ seed })` semantics. */
  readonly seed: number;
}

/**
 * Serialized finances. `exportEconomySnapshot` keeps at most the most recent
 * `SAVE_GAME_MAX_TRANSACTIONS` (500) ledger entries (ascending id order);
 * cash/startingCash/totalSpent/totalEarned/nextTransactionId are exact.
 */
export interface EconomySnapshot {
  readonly cash: number;
  readonly startingCash: number;
  readonly totalSpent: number;
  readonly totalEarned: number;
  readonly nextTransactionId: number;
  readonly transactions: readonly Transaction[];
}

/** Save format tag (explicit format + explicit version). */
export const SAVE_GAME_FORMAT = 'coasterforge-save' as const;

/** Explicit save schema version; bump on any incompatible schema change. */
export const SAVE_GAME_VERSION = 1 as const;

/** Maximum UTF-8 JSON payload size accepted by parse/serialize (512 KiB). */
export const SAVE_GAME_MAX_BYTES = 512 * 1024;

/** Maximum retained ledger entries in a save (most recent kept). */
export const SAVE_GAME_MAX_TRANSACTIONS = 500;

/** Maximum builder chain nodes in a save. */
export const SAVE_GAME_MAX_TRACK_NODES = 512;

/** Maximum flat rides in a save. */
export const SAVE_GAME_MAX_FLAT_RIDES = 256;

/** Maximum staff members in a save (== STAFF_MAX_COUNT). */
export const SAVE_GAME_MAX_STAFF = STAFF_MAX_COUNT;

/** Maximum path tiles in a save (<= 1024 grid tiles). */
export const SAVE_GAME_MAX_PATHS = GRID_SIZE * GRID_SIZE;

/** Maximum stalls in a save (<= 1024 grid tiles). */
export const SAVE_GAME_MAX_STALLS = GRID_SIZE * GRID_SIZE;

/** Maximum ride booth pairs in a save (<= 1024 grid tiles). */
export const SAVE_GAME_MAX_BOOTHS = GRID_SIZE * GRID_SIZE;

/** Maximum scenery entities in a save (<= 1024 grid tiles). */
export const SAVE_GAME_MAX_SCENERY = GRID_SIZE * GRID_SIZE;

/** Maximum whole-dollar amount / cumulative stat accepted in a save. */
export const SAVE_GAME_MAX_MONEY = 1_000_000_000;

/** Maximum banked/total research points accepted in a save. */
export const SAVE_GAME_MAX_RESEARCH_POINTS = 100_000;

/** Maximum elapsed seconds (park/scenario/ride) accepted in a save. */
export const SAVE_GAME_MAX_ELAPSED_SECONDS = 1_000_000_000;

/**
 * Versioned plain-JSON save payload (format `coasterforge-save`, version 1).
 * Strict shape: every object must contain exactly the documented keys (no
 * missing/extra keys), all numbers finite; integer fields integers; enums exact.
 * Semantics and reset policy are documented in the M7 persistence policy above.
 */
export interface SerializedSaveGame {
  readonly format: typeof SAVE_GAME_FORMAT;
  readonly version: typeof SAVE_GAME_VERSION;
  readonly scenario: ScenarioSnapshot;
  readonly world: WorldMapSnapshot;
  readonly builder: CoasterBuilderSnapshot;
  readonly operations: CoasterOperationsSnapshot;
  readonly flatRides: FlatRideManagerSnapshot;
  readonly staff: StaffManagerSnapshot;
  readonly economy: EconomySnapshot;
  readonly research: ResearchState;
  /**
   * Milestone 9 optional additive sections. Backwards compatible: legacy M7/M8
   * version-1 saves that lack these keys stay valid; when absent finance resets
   * to defaults (fee 0, zero loan, empty history) and marketing to no active
   * campaign. `SAVE_GAME_VERSION` stays 1. Present keys are strictly validated
   * (exact snapshot keys + ranges + cross-field report equations).
   */
  readonly finance?: FinanceSnapshot;
  readonly marketing?: MarketingSnapshot;
  /**
   * Multi-coaster fleet additive section. Legacy M7–M10 version-1 saves omit
   * this key and stay valid (they restore as a single-coaster fleet);
   * `SAVE_GAME_VERSION` stays 1.
   */
  readonly coasters?: CoasterFleetSnapshot;
  readonly parkElapsedSeconds: number;
}

/** Coarse, deterministic validation failure categories. */
export type SaveLoadErrorCode =
  | 'invalid_json'
  | 'too_large'
  | 'invalid_format'
  | 'unsupported_version'
  | 'schema_invalid'
  | 'invalid_state'
  | 'hydrate_failed';

/** Result of `SaveLoadManager.serialize()`. */
export interface SaveSerializeResult {
  readonly ok: boolean;
  readonly json: string | null;
  readonly error: SaveLoadErrorCode | null;
  readonly message: string;
}

/** Result of pure validation/parsing (`validateSave` / `parseJson`). */
export interface SaveParseResult {
  readonly ok: boolean;
  readonly save: SerializedSaveGame | null;
  readonly error: SaveLoadErrorCode | null;
  readonly message: string;
}

/** Result of apply/load operations (`applySave` / `loadJson`). */
export interface SaveLoadResult {
  readonly ok: boolean;
  readonly save: SerializedSaveGame | null;
  readonly error: SaveLoadErrorCode | null;
  readonly message: string;
}

// -----------------------------------------------------------------------------
// M7 SNAPSHOT / HYDRATION METHOD EXTENSIONS ON EXISTING CORE MANAGERS
// -----------------------------------------------------------------------------

/** M7 terrain reset extension implemented by `WorldMap` in T7.1. */
export interface ScenarioTerrainMap extends ParkExpansionMap {
  /**
   * Atomically replaces the entire map with a fresh park on the given 33×33
   * corner lattice: validates length 1089 / integer levels 0..12 / adjacent
   * slope <= 1; on failure returns false with NO mutation. On success clears
   * every path/stall/booth/scenery/reservation/track occupancy, resets all
   * next ids to 1, writes the heights, re-derives surfaces, re-seeds the park
   * entrance at (16,0) (no revision bump from seeding), and bumps `revision`
   * by exactly 1. Returns true.
   */
  applyScenarioTerrain(cornerHeights: readonly number[]): boolean;
}

/** M7 snapshot/hydration extension implemented by `WorldMap` in T7.1. */
export interface SaveableWorldMap extends ScenarioTerrainMap {
  exportWorldSnapshot(): WorldMapSnapshot;
  /**
   * Validates and replaces all map state from a snapshot (no partial load);
   * invalid input returns false with no mutation. On success restores terrain,
   * paths, stalls, booths, scenery and next ids with exact entity ids, clears
   * all track/footprint occupancy, re-derives surfaces, re-seeds the entrance,
   * and bumps `revision` by exactly 1. Track/flat-ride occupancy is restored
   * afterwards by their owning managers' hydration methods.
   */
  importWorldSnapshot(snapshot: WorldMapSnapshot): boolean;
}

/** M7 snapshot/hydration extension implemented by `EconomyManager` in T7.1. */
export interface SaveableEconomyManager extends EconomyManager {
  /** Plain copy; transactions are the most recent <= SAVE_GAME_MAX_TRANSACTIONS entries. */
  exportEconomySnapshot(): EconomySnapshot;
  /** Validates and replaces cash/startingCash/totals/next id/ledger atomically. */
  importEconomySnapshot(snapshot: EconomySnapshot): boolean;
}

/** M7 snapshot/hydration extension implemented by `CoasterBuilder` in T7.1. */
export interface SaveableCoasterBuilder extends CoasterBuilder {
  /** Sets the next 1-based closure id (positive integer; false on invalid input). */
  setNextCoasterId(id: number): boolean;
  exportCoasterSnapshot(): CoasterBuilderSnapshot;
  /**
   * Validates the chain against the current map and replaces builder state;
   * false with NO mutation on invalid input. Nodes are restored exactly (same
   * nodes, closed flag, exact closed `Coaster.id`, nextCoasterId); track tiles
   * are reserved via the map. Closed path/ratings recompute deterministically.
   */
  importCoasterSnapshot(snapshot: CoasterBuilderSnapshot): boolean;
}

/** M7 snapshot/hydration extension implemented by `CoasterOperations` in T7.1. */
export interface SaveableCoasterOperations extends BreakdownCoasterOperations {
  exportOperationsSnapshot(): CoasterOperationsSnapshot;
  /**
   * Validates stats; resets live operations (closed, empty queues, parked
   * train, openEventId 0, openedRideId null, broken flags clear, batch id 1)
   * and restores exact cumulative stats. False with no mutation when invalid.
   */
  importOperationsSnapshot(snapshot: CoasterOperationsSnapshot): boolean;
}

/** M7 snapshot/hydration extension implemented by `FlatRideManager` in T7.1. */
export interface SaveableFlatRideManager extends BreakdownFlatRideManager {
  exportFlatRideSnapshot(): FlatRideManagerSnapshot;
  /**
   * Validates the snapshot against the current map and atomically replaces
   * flat-ride state: exact entities/ids/prices/footprints restored idle (no
   * live queues/timers, broken flags clear, batch ids 1), cumulative stats and
   * nextRideId restored, scenery boost/effective ratings recomputed. False
   * with no mutation on invalid input.
   */
  importFlatRideSnapshot(snapshot: FlatRideManagerSnapshot): boolean;
}

/** M7 snapshot/hydration extension implemented by `StaffManager` in T7.1. */
export interface SaveableStaffManager extends StaffManager {
  exportStaffSnapshot(): StaffManagerSnapshot;
  /**
   * Validates the snapshot against the current map and atomically replaces
   * staff state: exact roster ids/types/tiles restored as `'idle'` at tile
   * centres (heading 0, no targets/paths/timers), stats/nextStaffId/seed
   * restored, breakdown statuses/events cleared (next event id 1), timers 0,
   * PRNG reset to seed, rating immediately refreshed. False with no mutation on
   * invalid input.
   */
  importStaffSnapshot(snapshot: StaffManagerSnapshot): boolean;
}

// -----------------------------------------------------------------------------
// Multi-coaster fleet contract (additive; implemented by CoasterFleet)
// -----------------------------------------------------------------------------

/**
 * Stable fleet unit: one independent coaster with its own builder, physics and
 * operations sharing the park map/economy/guests. Object identity is stable for
 * the lifetime of the unit; `label` is `Coaster ${unitId}`.
 */
export interface CoasterFleetUnit {
  readonly unitId: number;
  readonly label: string;
  readonly builder: SaveableCoasterBuilder;
  readonly physics: CoasterPhysics;
  readonly operations: SaveableCoasterOperations;
}

/**
 * Multi-coaster fleet contract implemented by
 * `src/core/coaster/CoasterFleet.ts`. A fleet always contains at least one
 * unit (initially an empty draft `Coaster 1`). All units share the same
 * `RideMap`, economy and guests, while each unit's builder/physics/operations
 * are independent. Coaster ids are globally unique across the fleet.
 */
export interface CoasterFleet {
  /** Live read-only units in creation order. */
  getUnits(): readonly CoasterFleetUnit[];
  /** Currently selected/edited unit (always exists). */
  getActiveUnit(): CoasterFleetUnit;
  getActiveUnitId(): number;
  /** Selects an existing unit; false with no mutation for unknown ids. */
  selectUnit(unitId: number): boolean;
  /**
   * Returns the active unit when it is an empty draft (0 nodes, not closed);
   * otherwise selects and returns the first existing empty draft; otherwise
   * creates, binds guests to, selects and returns a fresh empty unit.
   */
  newDraft(): CoasterFleetUnit;
  /**
   * Safely clears ONLY the active coaster (guest release, active booths,
   * track tiles, physics). Keeps the same unit identity as an empty draft.
   * Returns false when already empty with no ride/booths.
   */
  clearActive(): boolean;
  /**
   * Safely resets the whole fleet to one fresh empty `Coaster 1` unit,
   * releasing/clearing every unit's operations, booths and track tiles and
   * resetting aggregate event baselines. Preserves the stored guest binding.
   */
  resetAll(): void;
  /**
   * Stores and binds guests on all current unit operations (future units
   * auto-bind). Invalid guest input or a unit with live queue/batches returns
   * false with no mutation.
   */
  bindGuests(guests: RideGuestManager | null): boolean;
  /** Ticks every unit's operations exactly once, rotating the starting unit. */
  tickOperations(dt: number): void;
  /** Ticks every unit's physics exactly once in creation order. */
  tickPhysics(dt: number): void;
  /**
   * Assigns the next global coaster id to the target (default active) unit's
   * builder before a piece/blueprint placement.
   */
  beforePlacement(unit?: CoasterFleetUnit): void;
  /** Observes closed builders and advances the global next coaster id. */
  afterPlacement(): void;
  getNextCoasterId(): number;
  /** Unit whose closed builder has `coaster.id === rideId`, else null. */
  findUnitByRideId(rideId: number): CoasterFleetUnit | null;
  /** Unit whose track node or booth occupies (x, z); booths/closed first. */
  findUnitByTile(x: number, z: number): CoasterFleetUnit | null;
  /** Sum of every unit's `operations.openEventId`. */
  getOpenEventId(): number;
  /** Ride id of the most recent open event across units, or null. */
  getOpenedRideId(): number | null;
  /** Sum of rider/completed/revenue stats across all units. */
  getRiderStatsTotals(): { ridersCompleted: number; completedRides: number; revenue: number };
  /** Convenience list of closed `Coaster` snapshots across all units. */
  getClosedCoasters(): readonly Coaster[];
}

/** M7-style save hook extension implemented by `CoasterFleet`. */
export interface SaveableCoasterFleet extends CoasterFleet {
  exportCoasterFleetSnapshot(): CoasterFleetSnapshot;
  /**
   * Validates the whole snapshot before mutating; false with no mutation on
   * invalid input. Assumes `world.importWorldSnapshot` already restored map
   * booths/terrain and that old fleet track tiles were cleared (e.g. resetAll);
   * never clears the freshly imported map booths.
   */
  importCoasterFleetSnapshot(snapshot: CoasterFleetSnapshot): boolean;
}

// -----------------------------------------------------------------------------
// M7 SAVE/LOAD MANAGER CONTRACT (validated, bounded, atomic)
// -----------------------------------------------------------------------------

/** Live managers SaveLoadManager captures from and hydrates into. */
export interface SaveLoadContext {
  readonly scenario: ScenarioManager;
  readonly world: SaveableWorldMap;
  readonly economy: SaveableEconomyManager;
  readonly builder: SaveableCoasterBuilder;
  readonly physics: CoasterPhysics;
  readonly operations: SaveableCoasterOperations;
  readonly flatRides: SaveableFlatRideManager;
  readonly staff: SaveableStaffManager;
  readonly guests: GuestManager;
  readonly research: ResearchManager;
  /**
   * Milestone 9 optional finance persistence source (T9.3 passes the same
   * `EconomyManager` instance that implements `SaveableFinanceManager`).
   * When omitted, `capture()` omits `finance` (M7–M8 save shape unchanged) and
   * `applySave()` leaves finance untouched / resets nothing.
   */
  readonly finance?: SaveableFinanceManager;
  /**
   * Milestone 9 optional marketing persistence source. When omitted,
   * `capture()` omits `marketing` and `applySave()` skips marketing hydration.
   */
  readonly marketing?: SaveableMarketingManager;
  /**
   * Optional multi-coaster fleet persistence source. When present,
   * `capture()` adds `coasters: coasterFleet.exportCoasterFleetSnapshot()`
   * alongside the legacy builder/operations fields and `applySave()` restores
   * all fleet units via `importCoasterFleetSnapshot` (legacy saves without
   * `coasters` restore as a single-unit fleet). When omitted, `capture()`
   * omits `coasters` and legacy single-coaster saves keep their exact shape.
   */
  readonly coasterFleet?: SaveableCoasterFleet;
  readonly clock: ParkClock;
}

/** Construction options for SaveLoadManager. */
export interface SaveLoadManagerOptions {
  /** Max UTF-8 JSON bytes accepted/serialized; default SAVE_GAME_MAX_BYTES; integer in [1024, 4 MiB]. */
  readonly maxBytes?: number;
}

/**
 * Versioned JSON save/load contract. Concrete class (T7.1):
 *
 *   // src/core/sim/SaveLoadManager.ts
 *   export class SaveLoadManager implements SaveLoadManagerContract {
 *     constructor(context: SaveLoadContext, options?: SaveLoadManagerOptions) { ... }
 *   }
 *
 * `capture()` (pure read, no mutation): builds a fresh, independent
 * `SerializedSaveGame` from the live context: scenario snapshot, world, builder,
 * operations stats, flat rides, staff, economy, research state, park clock.
 * When `context.coasterFleet` is present, the additive `coasters` fleet snapshot
 * is included alongside the legacy builder/operations fields; contexts without
 * a fleet keep the exact legacy payload shape. Mutating the returned object
 * cannot affect live state. `serialize()` calls
 * `capture()`, `JSON.stringify`s it compactly, and returns `{ ok: true, json,
 * error: null, message: '' }` when the UTF-8 byte length is <= maxBytes; else
 * `{ ok: false, json: null, error: 'too_large', message }` (no partial output).
 *
 * `validateSave(raw)` (pure, never throws, never mutates): returns a
 * `SaveParseResult`; validation order and rules:
 *   1. plain object with exact top-level keys → else `schema_invalid`;
 *      `format === SAVE_GAME_FORMAT` → else `invalid_format`;
 *      `version === SAVE_GAME_VERSION` → else `unsupported_version`.
 *   2. size/limits: serialized/UTF-8 payload <= maxBytes (`too_large` when a
 *      caller passes oversized JSON to `parseJson`); array lengths <= the
 *      SAVE_GAME_MAX_* bounds (`schema_invalid`).
 *   3. strict schema for every nested object (exact keys, finite numbers,
 *      integers, valid enums/rotations/types, `Object.hasOwn`, no
 *      arrays/objects where scalars expected) → `schema_invalid` on any error.
 *   4. semantic validation → `invalid_state`:
 *      • terrain: cornerHeights length 1089, ints 0..12, adjacent ±X/±Z delta
 *        <= 1; entrance tile (16,0) corners all >= WATER_LEVEL (2); parked
 *        objects only on dry tiles.
 *      • paths: unique in-bounds tiles not equal to PARK_ENTRANCE; each is dry
 *        under the snapshot terrain; all listed stalls/booths/scenery/flat
 *        rides/track nodes must not overlap paths, the entrance, or each other
 *        (map tiles are exclusive).
 *      • stalls/scenery/booths: ids positive unique (ascending export), next
 *        ids > max id; booth rideIds positive unique; in-bounds dry tiles;
 *        rotation in BUILD_ROTATIONS; stall and bench scenery service tiles /
 *        both booth access tiles in bounds, walkable via the snapshot path set
 *        + entrance, and connected to the entrance through those tiles; booth
 *        entrance/exit positions distinct.
 *      • flat rides: ids positive unique, nextRideId > max id; layout footprint
 *        and access tiles in bounds; footprint 4 tiles empty of paths/stalls/
 *        booths/scenery/other flat rides/track and dry; both access tiles
 *        walkable/connected; ticketPrice integer in [FLAT_RIDE_TICKET_PRICE_MIN,
 *        FLAT_RIDE_TICKET_PRICE_MAX]; stats non-negative finite numbers.
 *      • builder: nodes length <= bound; chain starts with 'station'; each
 *        node has valid type (TRACK_PIECE_KINDS), in-bounds x/z, heading in
 *        BUILD_ROTATIONS, y a multiple of 0.5 >= 0.5; each subsequent node is
 *        at the previous exit tile/heading/height-delta; distinct node tiles;
 *        node tiles dry, unoccupied by map objects/paths, and meeting
 *        `node.y >= maxCornerWorldY(tile) + TRACK_CLEARANCE_Y`; closed iff the
 *        last exit returns to node 0's tile/heading/y; closed requires
 *        coasterId positive integer < nextCoasterId; open requires
 *        coasterId === null; nextCoasterId >= 1.
 *      • operations stats: counts/revenue non-negative integers <= money/stat
 *        bound; lastRideDurationSeconds finite >= 0; lastRideStats null or four
 *        finite non-negative numbers.
 *      • coasters (optional additive fleet section): exact keys
 *        units/activeUnitId/nextUnitId; units is a non-empty bounded array (<=
 *        SAVE_GAME_MAX_FLEET_UNITS) of entries with exact keys
 *        unitId/builder/operations; each builder/operations obeys the same
 *        schema and semantic rules as the legacy fields; unitIds are positive
 *        unique integers; activeUnitId matches a unit; nextUnitId is positive
 *        and strictly greater than every unitId; no two fleet units share a
 *        track tile or closed coasterId. Flat-ride footprints are checked
 *        against the coalition of legacy + fleet track nodes; legacy builder
 *        fields may duplicate one fleet unit (duplicate tiles between legacy
 *        fields and fleet entries are allowed).
 *      • staff: ids positive unique ascending <= nextStaffId-1; roster length
 *        <= STAFF_MAX_COUNT; type in STAFF_TYPES; tiles in-bounds walkable and
 *        connected to the entrance; stats counts/wages non-negative whole
 *        integers; seed uint32.
 *      • economy: cash/startingCash/totals integers in [0, bound];
 *        cash === startingCash + totalEarned - totalSpent; transactions length
 *        <= SAVE_GAME_MAX_TRANSACTIONS, ids strictly ascending positive <
 *        nextTransactionId, kinds in TransactionKind, amounts/balanceAfter
 *        integers with balanceAfter in [0, bound], labels non-empty strings
 *        (<= 200 chars); if transactions non-empty its last balanceAfter === cash;
 *        nextTransactionId >= 1.
 *      • research: enums valid; unlocked items unique valid and canonical-order
 *        prefixes of RESEARCH_ITEMS; completedCategories valid/unique and each
 *        completed category has all its items unlocked; activeCategory null or
 *        an incomplete valid category; free mode (`freeUnlocks ||
 *        !researchEnabled`) requires all 7 items unlocked, both categories
 *        completed, activeCategory null and points 0; points integer in [0,
 *        SAVE_GAME_MAX_RESEARCH_POINTS]; monthTimer finite in [0,
 *        RESEARCH_MONTH_SECONDS); monthsElapsed integer >= 0; totalFundsSpent/
 *        totalPointsEarned integers in [0, bound].
 *      • scenario: id in SCENARIO_IDS; status in SCENARIO_STATUSES; elapsedSeconds
 *        finite in [0, SAVE_GAME_MAX_ELAPSED_SECONDS]; wonAtSeconds/lostAtSeconds
 *        null or finite in [0, elapsedSeconds]; status 'in_progress' → both null
 *        and loseReason null; 'won' → wonAtSeconds !== null, lostAtSeconds null,
 *        loseReason null; 'lost' → lostAtSeconds !== null, wonAtSeconds null,
 *        loseReason in {'deadline','park_rating'}; guestSeed uint32;
 *        parkElapsedSeconds finite in [0, SAVE_GAME_MAX_ELAPSED_SECONDS].
 * `parseJson(json)`: non-string → `invalid_json`; UTF-8 byte length > maxBytes
 * (checked BEFORE parsing) → `too_large`; JSON.parse failure → `invalid_json`;
 * otherwise `validateSave(parsed)`; never mutates context.
 *
 * `applySave(save)` (atomic): validates `save` first (invalid → error, no
 * mutation). Then applies the exact M7 hydration order below, after capturing a
 * rollback snapshot of live state; if any step unexpectedly fails, restore the
 * rollback snapshot and return `{ ok: false, save: null, error: 'hydrate_failed',
 * message }`:
 *   1. `operations.reset()`;
 *   2. `flatRides.reset()`;
 *   3. `staff.reset({ seed: save.staff.seed, autoBreakdowns: true,
 *      breakdownChancePerSecond: STAFF_BREAKDOWN_CHANCE_PER_SECOND,
 *      forcedBreakdown: null })`;
 *   4. `guests.reset({ seed: save.scenario.guestSeed })`;
 *   5. `builder.clear()`; `physics.setCoaster(null)`;
 *   6. `world.importWorldSnapshot(save.world)`;
 *   7. `builder.importCoasterSnapshot(save.builder)`;
 *   8. `physics.setCoaster(builder.getCoaster())`; `physics.reset()` (parked idle);
 *   9. `flatRides.importFlatRideSnapshot(save.flatRides)`;
 *   10. `operations.importOperationsSnapshot(save.operations)`;
 *   11. `staff.importStaffSnapshot(save.staff)`;
 *   12. `research.importResearchSnapshot(save.research)`;
 *   13. `scenario.importScenarioSnapshot(save.scenario)`;
 *   14. `economy.importEconomySnapshot(save.economy)`;
 *   15. `clock.setElapsedSeconds(save.parkElapsedSeconds)`.
 * When `context.coasterFleet` is present, hydration uses the fleet path:
 *   1. `coasterFleet.resetAll()` in place of `operations.reset()` (also clears
 *      all fleet track tiles/booths and leaves one fresh empty unit);
 *   2-4. same flatRides/staff/guests reset order;
 *   5. skip direct `builder.clear()`/`physics.setCoaster(null)` (fleet reset
 *      already cleared every unit);
 *   6. `world.importWorldSnapshot(save.world)`;
 *   7-10. restore ALL units with `coasterFleet.importCoasterFleetSnapshot(
 *      save.coasters ?? { units: [{ unitId: 1, builder: save.builder,
 *      operations: save.operations }], activeUnitId: 1, nextUnitId: 2 })`
 *      (restores tracks, booths-backed operations, parked idle physics, stats
 *      and active unit; legacy builder/physics/operations imports are skipped);
 *   11-15. staff/research/scenario/economy/finance/marketing/clock as above.
 * Returns `{ ok: true, save: <deep copy>, error: null, message: '' }` on
 * success. `loadJson(json)` = `parseJson` then `applySave` (atomic; invalid JSON
 * never mutates live state); returns the `SaveLoadResult`.
 *
 * Validation must be non-throwing on every malformed/hostile JSON input and
 * must not read outside the parsed value; array/string/number bounds above
 * guarantee bounded work and memory. All error messages are short
 * human-readable strings (never include raw payload contents).
 */
export interface SaveLoadManager {
  readonly maxBytes: number;
  capture(): SerializedSaveGame;
  serialize(): SaveSerializeResult;
  validateSave(raw: unknown): SaveParseResult;
  parseJson(json: string): SaveParseResult;
  applySave(save: SerializedSaveGame): SaveLoadResult;
  loadJson(json: string): SaveLoadResult;
}

// =============================================================================
// Milestone 8 — Procedural audio events, sole fixed-step orchestration & POV
// (T8.0 contract)
// =============================================================================
//
// This section is strictly additive and backward-compatible with M1–M7. It
// locks ONLY the shared contract: concrete behaviour lands in T8.1
// (`src/core/sim/SimulationEngine.ts`, `tests/audioEvents.test.ts`), T8.2
// (renderer-local POV camera + inspect focus/shake in `DioramaCamera.ts` /
// `CoasterRenderer.ts`) and T8.3 (`src/audio/SoundEngine.ts`, HUD mute/volume,
// RideInspector POV button and `src/main.ts` wiring). No M1–M7 union is widened
// (`ParkState` only gains an OPTIONAL `audioEvents` field during the lock so
// the existing app keeps compiling unchanged, exactly like M6's `parkRating`).
//
// -----------------------------------------------------------------------------
// AUDIO EVENT UNION & BOUNDED FRAME QUEUE (locked)
// -----------------------------------------------------------------------------
//
// The six event discriminants are the complete, closed M8 audio vocabulary.
// Events are lightweight string tags (no payload objects, no positions, no
// timestamps): the procedural Web Audio synthesizer keys its oscillator/noise
// recipes off the tag alone, and the bounded frame queue carries only the
// ordered tags emitted since the last drain.

/** Closed M8 audio event vocabulary (six discriminants, docs/TASKS_EXPANSION T8). */
export type AudioEvent =
  | 'build_place'
  | 'cash_earn'
  | 'coaster_click'
  | 'ride_open'
  | 'breakdown'
  | 'scenario_win';

/** Canonical test/HUD order of all six `AudioEvent` discriminants. */
export const AUDIO_EVENT_TYPES: readonly AudioEvent[] = [
  'build_place',
  'cash_earn',
  'coaster_click',
  'ride_open',
  'breakdown',
  'scenario_win',
];

/**
 * Hard cap on the lightweight per-frame audio event queue (64). Appending an
 * event when the queue is already full evicts the OLDEST event first (FIFO
 * shift), so the most recent events always survive; order is preserved.
 */
export const AUDIO_EVENT_QUEUE_MAX = 64;

/**
 * Distance interval in world units between `'coaster_click'` events while the
 * lead car is on a `chain_lift` piece and the train is `'running'` (0.5 =
 * `TRAIN_CAR_SPACING`). Clicks are distance-driven, never wall-clock-driven.
 */
export const COASTER_CLICK_DISTANCE_INTERVAL = 0.5;

/**
 * Deterministic fixed-step simulation orchestrator + audio-event collector.
 * Concrete class `SimulationEngine` in `src/core/sim/SimulationEngine.ts`
 * (T8.1):
 *
 *   // src/core/sim/SimulationEngine.ts
 *   import type { SimulationEngine as SimulationEngineContract } from '../types.ts';
 *   export class SimulationEngine implements SimulationEngineContract {
 *     constructor(context: SimulationEngineContext) { ... }
 *   }
 *
 * `SimulationEngineContext` is structurally the locked M7 `ScenarioRuntime`
 * (`map`, `economy`, `guests`, `builder`, `physics`, `operations`, `flatRides`,
 * `staff`, `research`, `scenario`, optional `clock`). Construction order in
 * `src/main.ts` is unchanged from M7: construct the engine AFTER `scenario`
 * (and `saveLoad`) exists, before the first frame:
 *
 *   const engine = new SimulationEngine({
 *     map: world, economy, guests, builder, physics, operations,
 *     flatRides, staff, research, scenario, clock: parkClock,
 *   });
 *
 * Construction seeds every detection baseline from the CURRENT live manager
 * state and emits nothing, so an engine created mid-session (or after a loaded
 * save) never replays historical state.
 *
 * -----------------------------------------------------------------------------
 * SOLE FIXED-STEP TICK ORDER (replaces the direct M7 app loop sequence)
 * -----------------------------------------------------------------------------
 * From T8.3 onward `main.ts` advances the simulation ONLY through
 * `engine.tick(PHYSICS_DT)` — it must not also call the managers or increment
 * `selection.elapsedSeconds` in the fixed loop. For finite `dt > 0`:
 *
 *   0. `collect()` — capture committed external changes (user placements,
 *      economy credits, `operations.open()`, `forceBreakdown()`, etc.) that
 *      happened since the last observation, in the canonical event order below;
 *   1. if `context.clock` is bound: `clock.setElapsedSeconds(clock.getElapsedSeconds() + dt)`
 *      (equivalent to the M7 app loop incrementing `elapsedSeconds` BEFORE the
 *      manager ticks; when no clock is bound the external clock is untouched);
 *   2. `guests.tick(dt)`;        // M7 step 1
 *   3. `flatRides.tick(dt)`;     // M7 step 2
 *   4. `operations.tick(dt)`;    // M7 step 3
 *   5. `staff.tick(dt)`;         // M7 step 4
 *   6. `physics.tick(dt)`;       // M7 step 5
 *   7. `research.tick(dt)`;      // M7 step 6
 *   8. `scenario.tick(dt)`;      // M7 step 7
 *   9. `collect()` — capture every event produced by this fixed step in the
 *      canonical event order below.
 *
 * The manager order and exact per-manager semantics are bit-for-bit the locked
 * M5/M6/M7 order, so simulation outcomes are unchanged. Only `tick` advances
 * manager state/clock; `collect()`/`drainAudioEvents()`/`peekAudioEvents()` are
 * pure observers of live state. For non-finite or non-positive `dt`,
 * `tick(dt)` returns immediately with NO manager mutation, NO clock update,
 * NO baseline change and NO enqueued event (the app loop's fixed-step guard
 * still ignores invalid frame dt / paused frames / open modals).
 *
 * -----------------------------------------------------------------------------
 * DETERMINISTIC EVENT COLLECTION RULES (committed state only)
 * -----------------------------------------------------------------------------
 * `collect()` reconciles baselines against current live manager state and
 * appends events to the FIFO queue in this canonical deterministic order:
 *
 *   1. `build_place`
 *   2. `cash_earn`
 *   3. `ride_open`
 *   4. `breakdown`
 *   5. `coaster_click`
 *   6. `scenario_win`
 *
 * `collect()` is idempotent: a second call with no intervening state change
 * emits nothing. Events are appended to the bounded queue owned by the engine
 * (max `AUDIO_EVENT_QUEUE_MAX`; overflow drops oldest).
 *
 * 1. `build_place` — ONE event per ACTUAL COMMITTED build placement/terrain
 *    edit, never on a failed/no-op click, undo, clear, removal/refund, or
 *    save/scenario restore (the latter two are re-baselined by `reset()`).
 *    Counted from committed map/builder state deltas:
 *      • tracked object categories: path tiles (`occupancy === 'path'`),
 *        track tiles (`occupancy === 'track'`), stalls (`map.getStalls()`),
 *        scenery (`map.getScenery()`), ride booth pairs
 *        (`map.getRideEntranceExits()`), flat rides (`flatRides.getFlatRides()`);
 *      • `newObjects = Σ max(0, currentCount − baselineCount)` over those six
 *        categories (booth pair = one, flat ride = one, each path/stall/scenery
 *        item = one, each track piece/tile = one);
 *      • terrain edits = committed raises/lowers/terrain-applies detected from
 *        the corner-height lattice changing together with `map.revision`
 *        growth not accounted for by object additions/removals; each committed
 *        terrain edit counts once;
 *      • emit `newObjects + terrainEdits` `'build_place'` events, then store
 *        the current counts/revision/corner-height baseline. Add+remove of the
 *        same object between two observations that leaves counts and terrain
 *        unchanged emits nothing (indistinguishable from a no-op).
 *    Coaster track placement uses `builder.placePiece` (map revision + track
 *    tile); closure/undo/clear emit `build_place` only for actual committed
 *    piece additions, never for undo/clear. Terrain edits count even when the
 *    app charges `TERRAIN_EDIT_COST` separately (placement commit is the
 *    authority, not the ledger label).
 *
 * 2. `cash_earn` — ONE event per ACTUAL POSITIVE sale/ticket ledger entry since
 *    the last observation, in ascending transaction id order: scan
 *    `economy.transactions` for entries with `id > lastLedgerId`, and emit for
 *    `kind === 'stall-sale' || kind === 'ride-ticket'` ONLY when `amount > 0`.
 *    Zero/negative amounts never emit; `build`, `terrain-edit`, `refund`,
 *    `grant` and wage/R&D spends never emit. Failed/affordability-refused
 *    purchases append no transaction so emit nothing; one boarding batch with
 *    N successful boarders credits N fare transactions → N `'cash_earn'`
 *    events; one completed stall sale → one event. If the ledger shows a
 *    discontinuity (latest id below baseline, `totalEarned`/`totalSpent`
 *    decreasing, or `startingCash` changed: reset/import), re-seed to the
 *    current ledger end WITHOUT emitting historical entries.
 *
 * 3. `ride_open` — edge-triggered from `operations.openEventId` (the M4
 *    monotonic counter that increments by exactly 1 on each successful
 *    `CoasterOperations.open()`, and never on `close()` or stalled
 *    auto-recovery). If `openEventId < baseline` (reset/import), re-seed with
 *    no events; otherwise emit `openEventId − baseline` `'ride_open'` events
 *    (one per committed open edge) and store the new baseline. Opening is the
 *    only source; flat rides have no open/close gate and emit nothing here.
 *
 * 4. `breakdown` — edge-triggered from StaffManager's breakdown event log. Scan
 *    `staff.getBreakdownEvents()` for retained entries with `type ===
 *    'breakdown'` and `id > lastBreakdownId`, ascending id, and emit ONE
 *    `'breakdown'` event per trigger (random roll, forced option, or
 *    `forceBreakdown()`). `mechanic_dispatched`, `repair_started`,
 *    `repair_completed` and `auto_recovered` events never emit. If
 *    `staff.lastBreakdownEventId` decreases (staff reset/import) or the log
 *    discontinuity indicates a fresh id space, re-seed to current with no
 *    historical replay (the bounded 64-entry log means at most the retained
 *    breakdown events can be observed between collections).
 *
 * 5. `coaster_click` — distance-driven chain-lift ratchet ticks. Sample the
 *    live `physics.train` / `physics.coaster` in `collect()` (in `tick` this
 *    is after `physics.tick`). Emit nothing unless `coaster !== null`,
 *    `train !== null`, `train.state === 'running'` and `train.onChainLift`.
 *    For a continuous run on the same coaster (same `coaster.id` and strictly
 *    increasing `train.elapsedSeconds`), accumulate forward lead-car travel
 *    `wrap(train.distance − prevDistance, coaster.length)` into an internal
 *    accumulator and emit `floor(accumulator / COASTER_CLICK_DISTANCE_INTERVAL)`
 *    `'coaster_click'` events, subtracting the emitted intervals (remainder
 *    carried). Entering `chain_lift` from an off-chain sample starts the
 *    accumulator at 0 and emits no click on the entry sample; leaving the
 *    chain, becoming non-running, train/coaster absence, a new coaster id, or
 *    a non-increasing `elapsedSeconds` (dispatch/reset/setCoaster/load) resets
 *    the accumulator to 0 without emitting. This baseline reset prevents
 *    stuck/false click trains after scenario switches, save loads or dispatch
 *    resets.
 *
 * 6. `scenario_win` — win EDGE only: emit exactly one `'scenario_win'` when
 *    `scenario.status` transitions from non-`'won'` to `'won'` since the last
 *    observation (including a win produced by `scenario.tick` in this step).
 *    A terminal `'won'` state produces no repeats; `'lost'`, `'in_progress'`
 *    and `in_progress → lost` emit nothing. If `scenario.scenarioId` differs
 *    from the baseline id (scenario switch/hydration seen without `reset()`),
 *    re-seed id+status without emitting; `reset()`/`reseed()` always seed the
 *    current status so a loaded already-won save never replays a fanfare.
 *
 * Baselines are seeded from CURRENT live state by the constructor and by
 * `reset()`/`reseed()`; they are never seeded from zero, so pre-existing parks,
 * restored ledger history, restored `openEventId`/breakdown logs and terminal
 * scenario wins cannot replay.
 *
 * -----------------------------------------------------------------------------
 * ORCHESTRATOR INTEGRATION & APP AUDIO CONSUME CONTRACT (T8.3)
 * -----------------------------------------------------------------------------
 *  • Sole tick: in the fixed-step loop (`while (simAccumulator >= FIXED_STEP)`) replace
 *    the seven direct manager `tick` calls AND the separate
 *    `selection.elapsedSeconds += FIXED_STEP` with ONE `engine.tick(PHYSICS_DT)`
 *    (the bound `parkClock` is advanced inside step 1). Keep the existing
 *    `simSpeed > 0 && !anyModalOpen()` guard and fixed accumulator unchanged.
 *  • Explicit reset/reseed after scenario switch or save load: after a
 *    successful `scenario.startScenario(...)` / `scenario.restartScenario()`
 *    (in `afterScenarioReset()`) and after a successful
 *    `saveLoad.applySave(...)` / `saveLoad.loadJson(...)` (in
 *    `afterParkLoaded()`), call `engine.reset()` (or `engine.reseed()` — same
 *    effect) BEFORE the next frame/tick. This clears any stale queued events
 *    and re-seeds every baseline from the newly restored live state, so no
 *    historical placement/sale/open/breakdown/win events replay and no high
 *    watermark stays stuck above the restored id space. Call it too after any
 *    direct wholesale reset/hydration (`economy.reset`, `operations.reset`,
 *    `staff.reset`, `guests.reset`, `world.applyScenarioTerrain`,
 *    `world.importWorldSnapshot`, `*Snapshot` imports) that does not go
 *    through scenario/save-load.
 *  • Per-frame audio consume (exactly once): after all fixed steps for an
 *    animation frame (and even when paused — `drainAudioEvents()` calls
 *    `collect()` first so user placements/open/breakdown made while paused are
 *    still captured), call `const frameEvents = engine.drainAudioEvents();`.
 *    `frameEvents` is a fresh bounded array in FIFO emission order. Pass it
 *    once to `SoundEngine` (which owns mute/volume and ignores empty arrays),
 *    and populate `ParkState.audioEvents = frameEvents` for that frame (or set
 *    `ParkState.audioEvents = engine.peekAudioEvents().slice()` before
 *    draining). Never synthesize from both paths; drained events are gone and
 *    never re-emitted on later frames. If a frame runs several fixed steps,
 *    their events accumulate in order in the single queue and are consumed
 *    once by that frame's drain (oldest-first, capped at
 *    `AUDIO_EVENT_QUEUE_MAX`). Muted audio still drains (events are consumed
 *    and discarded), so unmuting never replays stale sounds.
 *  • Renderer/UI division: `SimulationEngine` never imports `three`, DOM or
 *    audio APIs; `SoundEngine` lives in `src/audio/**` (Lane 3) and reads only
 *    the drained `AudioEvent[]`. The Ride POV camera stays renderer-local
 *    (Lane 2) and exchanges only the Three-free read-only `RidePovPose` shape
 *    below.
 */
export interface SimulationEngine {
  /**
   * Advance the simulation by one deterministic fixed step (`dt` seconds) in
   * the exact sole tick order documented above and collect events. Non-finite
   * or non-positive `dt` is ignored completely (no mutation, no clock update,
   * no events).
   */
  tick(dt: number): void;

  /**
   * Observe current live manager state and enqueue all events for committed
   * changes since the last observation, without advancing simulation or the
   * clock. Idempotent; safe to call after any user action and from drain.
   */
  collect(): void;

  /**
   * Run `collect()` first, then return all queued events oldest-first as a
   * fresh array and clear the queue. An empty queue returns `[]`. This is the
   * app's single authoritative audio consume call (once per rendered frame).
   */
  drainAudioEvents(): AudioEvent[];

  /**
   * Non-destructive read-only snapshot of the pending queue (oldest-first; does
   * NOT call `collect()`, does NOT clear). Consumers must not mutate it.
   */
  peekAudioEvents(): readonly AudioEvent[];

  /**
   * Cold-reset engine-only state: clear the pending event queue and re-seed
   * every detection baseline from the CURRENT live manager state. Emits
   * nothing and never mutates simulation managers/clock. REQUIRED after a
   * successful scenario start/restart and after a successful save load (and
   * after any equivalent wholesale state replacement) so no historical events
   * replay and no id/distance baseline stays stuck.
   */
  reset(): void;

  /**
   * Alias of `reset()` with identical effect (clear pending queue + re-seed
   * all baselines from current live state, emitting nothing). Provided for
   * orchestrator call sites that phrase the operation as baseline repair.
   */
  reseed(): void;
}

/**
 * Locked context passed to `new SimulationEngine(context)` (T8.1). Identical to
 * the M7 `ScenarioRuntime` manager set; `clock` is optional (when bound, engine
 * step 1 advances it by `dt`).
 */
export type SimulationEngineContext = ScenarioRuntime;

// -----------------------------------------------------------------------------
// M8 RIDE POV CAMERA — shared Three-free read-only pose shape (T8.0)
// -----------------------------------------------------------------------------
//
// The optional Ride POV camera is RENDERER-LOCAL (Lane 2: `DioramaCamera.ts` /
// `CoasterRenderer.ts`). Core simulation owns no camera/POV state and mutates
// nothing for it: the pose is derived on demand from the live read-only
// `physics.train` + `builder.getCoaster()` and the locked `CoasterPath` frame
// (`sampleAtDistance(train.distance)` → position/tangent/right/up). This shape
// is the only cross-lane agreement (no `three` / DOM types):
//   • Lane 2 (T8.2) implements `RidePovView` on the camera (or exposes an
//     adapter) and adds renderer-local `setRidePov(active: boolean): void`
//     (idempotent; false restores the diorama rig) plus smooth inspect
//     focus/shake transitions;
//   • Lane 3 (T8.3) adds the RideInspector **Ride POV** toggle that calls the
//     renderer-local setter and reflects `povActive` (getPovPose() is only a
//     read-only diagnostic/UI shape).
//
// Pose recomputation is renderer-local and per frame; it must never mutate
// `physics`, `builder` or any core state.

/** Read-only world-space Ride POV camera pose (diorama world units, no Three types). */
export interface RidePovPose {
  /** Closed coaster id currently followed. */
  readonly coasterId: number;
  /** Lead-car arc-length distance on the closed path in [0, length). */
  readonly distance: number;
  /**
   * World-space POV eye position for this frame. Derived from the lead-car
   * centreline sample position at `train.distance` plus any renderer-local
   * forward/up eye offset (offset is renderer-local, applied without mutating
   * core state).
   */
  readonly position: WorldPoint;
  /** Unit forward/look direction (direction of travel = path tangent). */
  readonly forward: WorldPoint;
  /** Unit camera up vector (locked sample frame `up`, bank/loop aware). */
  readonly up: WorldPoint;
  /** Unit camera right vector (`right` from the locked sample frame). */
  readonly right: WorldPoint;
  /** Lead-car speed in m/s (0 when the train is idle/completed/stalled). */
  readonly speed: number;
  /** True while the lead car is over a `chain_lift` piece. */
  readonly onChainLift: boolean;
  /** Live `CoasterTrain.state` for HUD/verbosity (renderer may freeze pose when idle). */
  readonly trainState: TrainState;
}

/**
 * Minimal read-only Ride POV view a renderer camera may expose to the app/UI
 * (Lane 2 implements; Lane 3 reads). No Three.js types cross this boundary.
 * `getRidePovPose()` returns `null` when POV is inactive or no closed coaster /
 * train exists; it never mutates simulation state.
 */
export interface RidePovView {
  /** True while the optional Ride POV camera mode is enabled and following a train. */
  readonly povActive: boolean;
  /** Current read-only POV pose, or `null` when inactive/unavailable. */
  getRidePovPose(): RidePovPose | null;
}

// =============================================================================
// Milestone 9 — Financial depth, marketing & pre-built coaster blueprints
// (T9.0 contract)
// =============================================================================
//
// This section is strictly additive and backward-compatible with M1–M8. It
// locks ONLY the shared contract: concrete behaviour lands in T9.1
// (`src/core/economy/EconomyManager.ts`, `src/core/economy/MarketingManager.ts`,
// `src/core/coaster/BlueprintCatalog.ts`, `src/core/guests/GuestManager.ts`,
// additive persistence/reset wiring and `tests/economyAndBlueprints.test.ts`),
// T9.2 (`src/render/meshes/CoasterRenderer.ts` procedural blueprint ghost) and
// T9.3 (`src/ui/FinanceModal.ts`, `src/ui/HudOverlay.ts`, `src/main.ts`).
//
// No M1–M8 closed union is widened (`TransactionKind`, `AudioEvent`,
// `TrackPieceKind`, `GuestState`, `RidePhase`, etc. keep their exact members).
// `ParkState` gains only the OPTIONAL `parkEntryFee` field during the lock;
// `Transaction.kind` gains the additive `FinanceTransactionKind` members via
// `LedgerTransactionKind`; `ScenarioRuntime`/`SaveLoadContext` gain OPTIONAL
// `finance`/`marketing` references and `SerializedSaveGame` gains OPTIONAL
// `finance`/`marketing` sections so existing M1–M8 constructions, exhaustive
// tables, saves and tests keep compiling and passing unchanged.
//
// -----------------------------------------------------------------------------
// OWNERSHIP, CONSTRUCTION & WIRING (T9.1/T9.3)
// -----------------------------------------------------------------------------
//  • Finance state (park entry fee, bank loan, 12-month financial history,
//    current-month accumulator) is owned by the concrete `EconomyManager`
//    class, which implements BOTH `SaveableEconomyManager` and
//    `SaveableFinanceManager` without a second cash ledger. Construction stays
//    `new EconomyManager()` (no required arguments). `EconomyManager.reset(
//    startingCash)` resets the cash/ledger exactly as in M1–M8 AND resets all
//    finance state to defaults (fee 0, principal 0, timers/history empty) by
//    calling its `resetFinance()` logic; `resetFinance()` alone resets only
//    finance state and never changes cash, totals or ledger entries.
//  • Marketing is a separate `MarketingManager` constructed as
//    `new MarketingManager(economy)` (one-way reference to the cash ledger;
//    no back-reference). It owns the single active campaign and its timer.
//  • GuestManager (T9.1) implements the additive `MarketingGuestManager`
//    interface by adding one-way `bindMarketing(marketing | null)` and
//    `bindFinance(finance | null)` methods. Bindings survive `reset()` and are
//    not saved; when unbound, GuestManager behaves bit-for-bit like M2–M8
//    (spawn interval 2.0 s, no admission charge, neutral demand/prices).
//  • Blueprint preview/placement is stateless and lives on the concrete
//    `BlueprintCatalog` class (`src/core/coaster/BlueprintCatalog.ts`, T9.1)
//    implementing `BlueprintCatalog` below. The catalog instance holds only the
//    immutable four-blueprint data table; `preview`/`place` take every live
//    dependency in `BlueprintPlacementContext` and keep no mutable state.
//  • App construction order (T9.3) extends M7/M8 by constructing
//    `const marketing = new MarketingManager(economy);` and binding
//    `guests.bindMarketing(marketing); guests.bindFinance(economy);` once,
//    then passing `finance: economy` and `marketing` to `ScenarioManager`,
//    `SimulationEngine` and `SaveLoadManager` contexts. `const blueprints =
//    new BlueprintCatalog();` is stateless and can be constructed anywhere.
//
// -----------------------------------------------------------------------------
// FINANCE: ENTRY FEE, LOANS, ADMISSION & 12-MONTH REPORT ROLLOVERS
// -----------------------------------------------------------------------------
// All money in this section is whole US dollars (integers); fractional or
// non-finite inputs are rejected/ignored as documented per method.
//
// MONTH CLOCK: finance months use the existing shared simulated month length
// `SCENARIO_SECONDS_PER_MONTH` (= `STAFF_WAGE_PERIOD_SECONDS` = 60 s) and are
// advanced ONLY by `FinanceManager.tick(dt)` inside the locked SimulationEngine
// order (after staff wages and research R&D billing, before scenario checks).
// No wall-clock time, no randomness. A fresh finance state has `monthTimer = 0`
// and `monthsElapsed = 0`.
//
// LOANS (`LoanState`):
//  • `principal` is the outstanding borrowed principal (integer multiple of
//    `LOAN_STEP` in [0, `LOAN_MAX`]), `maxLoan` is always `LOAN_MAX` (50,000)
//    and `monthlyInterestRate` is always `LOAN_MONTHLY_INTEREST_RATE` (0.02).
//  • `canBorrowLoan(amount)` is true iff `amount` is an integer > 0, a multiple
//    of `LOAN_STEP` (1,000), and `principal + amount <= LOAN_MAX`.
//  • `borrowLoan(amount)` on a borrowable amount increases `principal` by
//    `amount` and credits cash through the ledger as
//    `earn(amount, 'loan-draw', LOAN_DRAW_LABEL)` (kind `'loan-draw'`, label
//    `'Bank loan'`); returns true. It is a balance-sheet inflow, NOT operating
//    income: it never enters a `MonthlyFinancialReport` income bucket. On
//    failure returns false with zero mutation/transaction.
//  • `canRepayLoan(amount)` is true iff `amount` is an integer > 0, a multiple
//    of `LOAN_STEP`, `amount <= principal`, and `economy.canAfford(amount)`.
//  • `repayLoan(amount)` on a repayable amount debits cash through the ledger
//    as `spend(amount, 'loan-repayment', LOAN_REPAYMENT_LABEL)` (kind
//    `'loan-repayment'`, label `'Loan repayment'`) and reduces `principal` by
//    `amount`; returns true. Principal repayment is NOT an operating expense
//    and never enters `MonthlyFinancialReport`. On failure returns false with
//    zero mutation/transaction.
//  • Monthly interest: at each 60 s month boundary (inside `tick(dt)`, after
//    subtracting one month from `monthTimer` and incrementing
//    `monthsElapsed`), compute `interest = Math.floor(principal *
//    LOAN_MONTHLY_INTEREST_RATE)` (exact whole dollars: $20 per $1,000). If
//    `interest > 0` and `economy.canAfford(interest)`, debit it through the
//    ledger as `spend(interest, 'loan-interest', LOAN_INTEREST_LABEL)`; that
//    expense is added to the closing month's `loanInterest`. If `principal`
//    is 0 or cash cannot cover the interest, the charge is skipped for that
//    month (no negative balance, no ledger entry, no principal change, no
//    interest accrual/capitalisation). Interest is charged BEFORE the closing
//    report is snapshotted so it is reported in the month that just ended.
//
// PARK ADMISSION:
//  • `FinanceView.parkEntryFee` is an integer in [PARK_ENTRY_FEE_MIN (0),
//    PARK_ENTRY_FEE_MAX (100)], default 0. `setParkEntryFee(fee)` returns false
//    with no mutation unless `fee` is a finite integer in range (fractional or
//    invalid values rejected, not clamped).
//  • `collectAdmissionFee(feeOverride?)` charges ONE entering guest: the
//    effective amount is the supplied `feeOverride` when it is a finite integer
//    >= 0 (non-negative integer dollars; values above PARK_ENTRY_FEE_MAX are
//    accepted for this per-call override and not re-clamped), otherwise it
//    falls back to `parkEntryFee` (invalid/negative/non-finite overrides also
//    fall back to `parkEntryFee`). Any positive effective fee is credited once
//    as `earn(fee, 'admission', PARK_ADMISSION_LABEL)` (kind `'admission'`,
//    label `'Park admission'`). It returns the credited amount (0 when the
//    effective fee is 0, in which case NO ledger entry is appended).
//  • GuestManager (T9.1) calls `finance.collectAdmissionFee(Math.floor(
//    finance.parkEntryFee * marketing.admissionMultiplier))` exactly once for
//    each successfully spawned guest at the Park Entrance (after the guest is
//    accepted into the park). The `free_entry` campaign has admission
//    multiplier 0 so spawned guests pay $0 (no transaction); `demand` or
//    campaign expiry never retroactively charges/refunds.
//
// ACTUAL LEDGER CATEGORIES & MONTHLY REPORT:
//  • `EconomyManager` records every successful ledger mutation exactly as in
//    M1–M8 (one frozen Transaction with exact `{ id, kind, amount,
//    balanceAfter, label }` keys — no extra fields). M9 operations use the
//    additive kinds: `'admission'`, `'loan-draw'`, `'loan-repayment'`,
//    `'loan-interest'`, `'marketing'`. Existing M1–M8 flows keep their existing
//    kinds and labels (`ride-ticket`, `stall-sale`, `build` wages/R&D) so all
//    previous tests remain bit-identical.
//  • Each successful transaction is classified immediately into the open
//    month accumulator at mutation time (so paused external actions are
//    included; no later ledger rescan or double count):
//      - positive `'ride-ticket'`                      → `rideIncome`
//      - positive `'stall-sale'`                       → `shopIncome`
//      - positive `'admission'`                        → `admissionIncome`
//      - negative `'build'` with label `STAFF_WAGE_LABELS.handyman` or
//        `STAFF_WAGE_LABELS.mechanic`                  → `staffWages += -amount`
//      - negative `'loan-interest'`                    → `loanInterest += -amount`
//      - negative `'build'` with label `RESEARCH_FUNDING_LABEL`
//                                                      → `researchCost += -amount`
//      - negative `'marketing'`                        → `marketingCost += -amount`
//      - every other transaction (terrain/build construction, blueprint build,
//        `'loan-draw'`, `'loan-repayment'`, `'refund'`, `'grant'`, any other
//        `'build'` label) is excluded from operating income/expense buckets.
//  • `MonthlyFinancialReport` fields are non-negative whole-dollar integers
//    (except `netProfit`, which may be negative) and are snapshotted with
//    `netProfit = rideIncome + shopIncome + admissionIncome - staffWages -
//    loanInterest - researchCost - marketingCost` (all fields enclosed as
//    `Math.floor(...)`-exact integers because all ledger amounts are whole).
//  • `FinanceManager.tick(dt)` (non-finite/non-positive dt is ignored with no
//    state change): `monthTimer += dt`; while `monthTimer >=
//    SCENARIO_SECONDS_PER_MONTH`: subtract one month; increment
//    `monthsElapsed`; charge loan interest (above, into the closing month);
//    snapshot the closing `MonthlyFinancialReport` of the CURRENT open month;
//    append it to the 12-entry ring buffer (oldest report dropped when a 13th
//    is appended); reset the open-month accumulator to all zeros. The
//    ring buffer is ordered oldest → newest and holds at most
//    `FINANCIAL_HISTORY_MONTHS` (12) completed months. `getFinancialHistory()`
//    returns a fresh read-only array (oldest → newest, max 12);
//    `getCurrentMonthReport()` returns a fresh report for the currently open
//    month (all zeros immediately after `resetFinance()` / a rollover).
//  • `FinanceSnapshot` persists the fee, principal, month timer/months elapsed,
//    open-month report and completed history (oldest → newest, <= 12).
//    `importFinanceSnapshot(snapshot)` validates every field/range, the
//    netProfit equation for currentMonth and every history item, history
//    length <= 12, principal multiple of LOAN_STEP <= LOAN_MAX, fee integer
//    [0, PARK_ENTRY_FEE_MAX], monthTimer finite in [0, 60), monthsElapsed
//    integer >= 0; returns false with zero mutation on any invalid input, true
//    after atomically replacing finance state (cash/ledger untouched).
//  • Reset policy: `resetFinance()` (also invoked by `EconomyManager.reset()`)
//    sets parkEntryFee=0, principal=0, monthTimer=0, monthsElapsed=0, current
//    month all zeros and history=[]; does not touch cash/totals/ledger.
//    Scenario start resets it via `economy.reset(startingCash)` (and via
//    `ScenarioRuntime.finance?.resetFinance()` when a separate finance object
//    is supplied; idempotent when finance === economy).

/** Max whole-dollar admission fee settable through `setParkEntryFee` (100). */
export const PARK_ENTRY_FEE_MAX = 100;

/** Min admission fee (0 = free entry). */
export const PARK_ENTRY_FEE_MIN = 0;

/** Default admission fee on fresh/reset parks (0 — preserves M1–M8 play). */
export const PARK_ENTRY_FEE_DEFAULT = 0;

/** Admission-fee HUD increment/decrement step (1). */
export const PARK_ENTRY_FEE_STEP = 1;

/** Ledger label used for `earn(fee, 'admission', ...)` (1). */
export const PARK_ADMISSION_LABEL = 'Park admission';

/** Loan principal increment/decrement and validation granularity (1,000). */
export const LOAN_STEP = 1_000;

/** Maximum outstanding bank loan principal (50,000). */
export const LOAN_MAX = 50_000;

/** Monthly bank loan interest rate on outstanding principal (0.02 = 2%). */
export const LOAN_MONTHLY_INTEREST_RATE = 0.02;

/** Ledger label for loan principal draw (`earn(..., 'loan-draw', ...)`). */
export const LOAN_DRAW_LABEL = 'Bank loan';

/** Ledger label for loan principal repayment (`spend(..., 'loan-repayment', ...)`). */
export const LOAN_REPAYMENT_LABEL = 'Loan repayment';

/** Ledger label for monthly loan interest (`spend(..., 'loan-interest', ...)`). */
export const LOAN_INTEREST_LABEL = 'Loan interest';

/** Simulated seconds per finance month (60 s = shared staff/research month). */
export const FINANCE_MONTH_SECONDS = SCENARIO_SECONDS_PER_MONTH;

/** Number of completed monthly reports retained in the financial ring buffer (12). */
export const FINANCIAL_HISTORY_MONTHS = 12;

/** Live read-only loan state snapshot (frozen copy returned by FinanceView). */
export interface LoanState {
  /** Outstanding principal in whole dollars (multiple of `LOAN_STEP`, 0..`LOAN_MAX`). */
  readonly principal: number;
  /** Maximum allowed outstanding principal (`LOAN_MAX` = 50,000). */
  readonly maxLoan: number;
  /** Monthly interest rate on outstanding principal (`LOAN_MONTHLY_INTEREST_RATE` = 0.02). */
  readonly monthlyInterestRate: number;
}

/** One completed/current finance month report (whole dollars; netProfit may be negative). */
export interface MonthlyFinancialReport {
  /** Positive `ride-ticket` ledger total for the month (coaster + flat rides). */
  readonly rideIncome: number;
  /** Positive `stall-sale` ledger total for the month. */
  readonly shopIncome: number;
  /** Positive `admission` ledger total for the month. */
  readonly admissionIncome: number;
  /** Monthly staff wage expense (positive magnitude; legacy `'build'` wage labels). */
  readonly staffWages: number;
  /** Monthly loan interest expense (positive magnitude; `'loan-interest'`). */
  readonly loanInterest: number;
  /** Monthly R&D funding expense (positive magnitude; legacy `'build'` R&D label). */
  readonly researchCost: number;
  /** Monthly marketing campaign spend (positive magnitude; `'marketing'`). */
  readonly marketingCost: number;
  /**
   * Net operating profit: rideIncome + shopIncome + admissionIncome −
   * staffWages − loanInterest − researchCost − marketingCost (may be negative).
   */
  readonly netProfit: number;
}

/** Serializable finance state (optional additive section in `SerializedSaveGame`). */
export interface FinanceSnapshot {
  readonly parkEntryFee: number;
  readonly loanPrincipal: number;
  readonly monthTimer: number;
  readonly monthsElapsed: number;
  readonly currentMonth: MonthlyFinancialReport;
  /** Completed months oldest → newest; length 0..`FINANCIAL_HISTORY_MONTHS` (12). */
  readonly history: readonly MonthlyFinancialReport[];
}

/** Read-only finance view consumed by the FinanceModal/HUD (no mutators). */
export interface FinanceView {
  /** Current admission fee in whole dollars (0..100; default 0). */
  readonly parkEntryFee: number;
  /** Current loan snapshot (principal/maxLoan/monthlyInterestRate). */
  readonly loan: LoanState;
  /** Completed monthly reports oldest → newest (max 12). */
  readonly financialHistory: readonly MonthlyFinancialReport[];
  /** Fresh frozen loan snapshot. */
  getLoanState(): LoanState;
  /** Fresh array of frozen completed monthly reports oldest → newest (max 12). */
  getFinancialHistory(): readonly MonthlyFinancialReport[];
  /** Fresh frozen report for the currently open month (all zeros after reset/rollover). */
  getCurrentMonthReport(): MonthlyFinancialReport;
}

/**
 * Finance + loans + admission + monthly reports contract, implemented additively
 * by the concrete `EconomyManager` class (T9.1). Concrete class signature:
 *
 *   export class EconomyManager implements SaveableEconomyManager, SaveableFinanceManager { ... }
 *
 * Method semantics are locked in the FINANCE section above. `spend`/`earn`
 * accept `LedgerTransactionKind` (legacy plus M9 finance kinds) while keeping
 * the exact M1–M8 transaction object shape and behavior for legacy kinds.
 * `tick(dt)` is the sole finance clock (called by SimulationEngine after
 * research and before scenario). `resetFinance()` resets finance state only.
 * `exportFinanceSnapshot()` returns an independent plain copy;
 * `importFinanceSnapshot()` validates and replaces atomically (false = no
 * mutation). All views return frozen read-only values that callers must not
 * mutate.
 */
export interface FinanceManager extends FinanceView {
  /** Attempts to deduct cash (same behavior as EconomyManager.spend; accepts M9 kinds). */
  spend(amount: number, kind?: LedgerTransactionKind, label?: string): boolean;
  /** Credits cash (same behavior as EconomyManager.earn; accepts M9 kinds). */
  earn(amount: number, kind?: LedgerTransactionKind, label?: string): void;
  /** Sets the admission fee; true iff finite integer in [0, PARK_ENTRY_FEE_MAX]. */
  setParkEntryFee(fee: number): boolean;
  /** True iff `amount` is a positive multiple of `LOAN_STEP` fitting under `LOAN_MAX`. */
  canBorrowLoan(amount: number): boolean;
  /** Borrows `amount` (adds principal + `'loan-draw'` ledger credit); false with no mutation. */
  borrowLoan(amount: number): boolean;
  /** True iff `amount` is a positive multiple of `LOAN_STEP` <= principal and cash >= amount. */
  canRepayLoan(amount: number): boolean;
  /** Repays `amount` principal (`'loan-repayment'` ledger debit); false with no mutation. */
  repayLoan(amount: number): boolean;
  /**
   * Charges one entering guest's admission fee once (`earn(fee,'admission',
   * PARK_ADMISSION_LABEL)`); returns credited amount (0 = no fee, no entry).
   * `feeOverride` is used when finite integer >= 0, else `parkEntryFee`.
   */
  collectAdmissionFee(feeOverride?: number): number;
  /** Advances month timer, charges monthly interest and rolls the 12-month ring buffer. */
  tick(dt: number): void;
  /** Resets finance-only state to defaults (fee 0, principal 0, timers/history empty). */
  resetFinance(): void;
  /** Independent plain snapshot of finance state (for optional save section). */
  exportFinanceSnapshot(): FinanceSnapshot;
  /** Validates and atomically restores finance state; false with no mutation on invalid input. */
  importFinanceSnapshot(snapshot: FinanceSnapshot): boolean;
}

/** M9 saveable extension implemented by `EconomyManager` in T9.1. */
export interface SaveableFinanceManager extends FinanceManager {}

// -----------------------------------------------------------------------------
// MARKETING CAMPAIGNS: TYPES, MODIFIERS, COST/DURATION & MANAGER CONTRACT
// -----------------------------------------------------------------------------
// A park may run at most ONE active campaign (`MARKETING_MAX_ACTIVE_CAMPAIGNS =
// 1`). `launchCampaign(type)` requires a valid type, no currently active
// campaign, and `economy.canAfford(MARKETING_CAMPAIGN_COSTS[type])`; on success
// it debits the cost exactly once through the ledger as
// `spend(cost, 'marketing', 'Marketing: ' + MARKETING_CAMPAIGN_LABELS[type])`
// and starts the campaign with `durationSeconds =
// MARKETING_CAMPAIGN_DURATIONS[type]` and the same remaining time. Launching
// while any campaign is active returns false with no charge; on failure no
// mutation/transaction. `cancelCampaign()` ends the active campaign immediately
// with no refund; `tick(dt)` (called by SimulationEngine before guests each
// step; invalid dt ignored) subtracts `dt` from `remainingSeconds` and clears
// the campaign to `null` once remaining <= 0 (no ledger activity on expiry).
// `reset()` clears the active campaign without refund (economy untouched).
//
// MODIFIERS (applied only while a campaign is active; neutral when none:
// spawnMultiplier = demandMultiplier = admissionMultiplier =
// shopPriceMultiplier = 1):
//  • `spawnMultiplier` — GuestManager arrival interval becomes
//    `SPAWN_INTERVAL_SECONDS / spawnMultiplier` (2.0 s / multiplier) for spawns
//    started while active; deterministic PRNG draw order unchanged.
//  • `demandMultiplier` — GuestManager stall demand: `STALL_BROWSE_CHANCE` is
//    multiplied by `demandMultiplier` (clamped to 1) and the urgent-need
//    threshold becomes `STALL_NEED_THRESHOLD / demandMultiplier`; neutral = 1
//    restores exact M1–M8 behavior and PRNG draw counts.
//  • `admissionMultiplier` — effective fee = floor(`finance.parkEntryFee` ×
//    admissionMultiplier), clamped >= 0; 0 for `free_entry` (free admission for
//    all guests spawned while active).
//  • `shopPriceMultiplier` — GuestManager stall sale price for `burger` and
//    `drinks` becomes `Math.floor(STALL_SALE_PRICES[type] × shopPriceMultiplier)`
//    (restroom unchanged; credited as `'stall-sale'` with the actual amount; if
//    the resulting price is 0 no positive transaction is appended). Neutral = 1
//    preserves exact M1–M8 prices ($8/$5/$4).
//
// Campaign effects are deterministic and non-retroactive: existing guests keep
// their state/needs; only spawning, admission at spawn, demand checks, and
// completed stall sales performed while the campaign is active use modifiers.

/** Closed M9 marketing campaign vocabulary (three discriminants). */
export type MarketingCampaignType = 'free_entry' | 'half_price_food' | 'coaster_promo';

/** Canonical HUD/test order of all marketing campaign types. */
export const MARKETING_CAMPAIGN_TYPES: readonly MarketingCampaignType[] = [
  'free_entry',
  'half_price_food',
  'coaster_promo',
];

/** Human-readable campaign names for the FinanceModal buttons and ledger labels. */
export const MARKETING_CAMPAIGN_LABELS: Readonly<Record<MarketingCampaignType, string>> = {
  free_entry: 'Free Entry Day',
  half_price_food: 'Half-Price Food',
  coaster_promo: 'Coaster Promo',
};

/** Whole-dollar upfront campaign launch cost (debited once via `'marketing'`). */
export const MARKETING_CAMPAIGN_COSTS: Readonly<Record<MarketingCampaignType, number>> = {
  free_entry: 400,
  half_price_food: 300,
  coaster_promo: 600,
};

/** Campaign duration in simulated seconds (ticked by `MarketingManager.tick`). */
export const MARKETING_CAMPAIGN_DURATIONS: Readonly<
  Record<MarketingCampaignType, number>
> = {
  free_entry: 30,
  half_price_food: 30,
  coaster_promo: 45,
};

/** At most one active campaign at a time. */
export const MARKETING_MAX_ACTIVE_CAMPAIGNS = 1;

/** Effective modifiers applied while a campaign is active. */
export interface MarketingModifiers {
  /** Guest arrival rate multiplier (neutral 1; > 1 spawns faster). */
  readonly spawnMultiplier: number;
  /** Guest stall demand multiplier (neutral 1). */
  readonly demandMultiplier: number;
  /** Admission fee multiplier (0 = free entry; neutral 1). */
  readonly admissionMultiplier: number;
  /** Burger/drinks sale price multiplier (neutral 1). */
  readonly shopPriceMultiplier: number;
}

/** Neutral (no campaign) modifiers: all multipliers 1. */
export const MARKETING_NEUTRAL_MODIFIERS: MarketingModifiers = Object.freeze({
  spawnMultiplier: 1,
  demandMultiplier: 1,
  admissionMultiplier: 1,
  shopPriceMultiplier: 1,
});

/** Per-campaign spawn/demand/price modifiers (locked table). */
export const MARKETING_CAMPAIGN_MODIFIERS: Readonly<
  Record<MarketingCampaignType, MarketingModifiers>
> = {
  free_entry: { spawnMultiplier: 1.5, demandMultiplier: 1.1, admissionMultiplier: 0, shopPriceMultiplier: 1 },
  half_price_food: { spawnMultiplier: 1.2, demandMultiplier: 1.6, admissionMultiplier: 1, shopPriceMultiplier: 0.5 },
  coaster_promo: { spawnMultiplier: 1.3, demandMultiplier: 1.4, admissionMultiplier: 1, shopPriceMultiplier: 1 },
};

/** Current active campaign snapshot (immutable read-only view). */
export interface ActiveCampaign {
  readonly type: MarketingCampaignType;
  /** Full duration configured for `type` (`MARKETING_CAMPAIGN_DURATIONS[type]`). */
  readonly durationSeconds: number;
  /** Remaining active seconds in [0, durationSeconds]. */
  readonly remainingSeconds: number;
}

/** Serializable marketing state (optional additive section in `SerializedSaveGame`). */
export interface MarketingSnapshot {
  readonly activeCampaign: ActiveCampaign | null;
}

/** Read-only marketing view for the FinanceModal/HUD and GuestManager binding. */
export interface MarketingView {
  /** Active campaign snapshot, or `null` when none is running. */
  readonly activeCampaign: ActiveCampaign | null;
  /** Effective modifiers (neutral all-ones when no campaign is active). */
  readonly modifiers: MarketingModifiers;
  /** True iff a campaign is active (optionally only if it matches `type`). */
  isCampaignActive(type?: MarketingCampaignType): boolean;
  /** Remaining seconds of the active campaign (0 when none). */
  getRemainingSeconds(): number;
  /** Effective spawn multiplier (1 when none). */
  getSpawnMultiplier(): number;
  /** Effective demand multiplier (1 when none). */
  getDemandMultiplier(): number;
  /** Effective admission-fee multiplier (1 when none, 0 for free_entry). */
  getAdmissionMultiplier(): number;
  /** Effective burger/drinks price multiplier (1 when none, 0.5 for half_price_food). */
  getShopPriceMultiplier(): number;
}

/**
 * Deterministic marketing manager contract. Concrete class (T9.1):
 *
 *   // src/core/economy/MarketingManager.ts
 *   export class MarketingManager implements MarketingManagerContract {
 *     constructor(economy: EconomyManager) { ... }
 *   }
 *
 * Fresh state has `activeCampaign = null`. All semantics/constants are locked
 * in the MARKETING comment block above. `launchCampaign` spends immediately and
 * never borrows/negatively balances; `tick(dt)` only advances the active timer.
 * `exportMarketingSnapshot()` returns an independent copy `{ activeCampaign }`;
 * `importMarketingSnapshot(snapshot)` validates exact keys and campaign
 * invariants (valid type, durationSeconds === MARKETING_CAMPAIGN_DURATIONS[
 * type], 0 <= remainingSeconds <= durationSeconds, finite numbers) and
 * atomically replaces state, returning false with no mutation on invalid input.
 * `reset()` clears to no active campaign without touching economy.
 */
export interface MarketingManager extends MarketingView {
  /** True iff type valid, no campaign active, and economy can afford its cost. */
  canLaunchCampaign(type: MarketingCampaignType): boolean;
  /** Launches and pays for `type`; false with no mutation/charge on failure. */
  launchCampaign(type: MarketingCampaignType): boolean;
  /** Cancels the active campaign immediately with no refund; false when none. */
  cancelCampaign(): boolean;
  /** Advances the active campaign timer and expires at <= 0 (invalid dt ignored). */
  tick(dt: number): void;
  /** Clears the active campaign (no refund; economy untouched). */
  reset(): void;
  /** Independent plain snapshot for the optional save section. */
  exportMarketingSnapshot(): MarketingSnapshot;
  /** Validates and atomically restores state; false with no mutation on invalid input. */
  importMarketingSnapshot(snapshot: MarketingSnapshot): boolean;
}

/** M9 saveable extension implemented by `MarketingManager` in T9.1. */
export interface SaveableMarketingManager extends MarketingManager {}

/**
 * M9 additive GuestManager extension implemented by the concrete `GuestManager`
 * class in T9.1 (one-way read bindings; no back-references). Existing
 * `StaffGuestManager` callers keep compiling against the widened class.
 *
 *   export class GuestManager implements MarketingGuestManager { ... }
 *
 * `bindMarketing(view | null)` / `bindFinance(view | null)` return true and
 * store the read-only reference (null clears); bindings survive `reset()` and
 * are never serialized. While bound, GuestManager applies the exact finance
 * admission and marketing modifiers documented above at spawn (`collectAdmissionFee`
 * once per successfully spawned guest), stall-demand check (`chooseStall`) and
 * stall sale completion (`completeService`). With no bindings or neutral
 * modifiers, all M2–M8 GuestManager behavior (including PRNG draw count) is
 * bit-for-bit unchanged.
 */
export interface MarketingGuestManager extends StaffGuestManager {
  bindMarketing(marketing: MarketingView | null): boolean;
  bindFinance(finance: FinanceView | null): boolean;
}

// -----------------------------------------------------------------------------
// PRE-BUILT COASTER BLUEPRINTS: TYPES, TRANSFORMS, VALIDATION & GHOST VIEW
// -----------------------------------------------------------------------------
// Four distinct usable closed-circuit blueprints are locked by catalog id and
// must be implemented in `BlueprintCatalog.ts` (T9.1) in `BLUEPRINT_IDS` order:
//   1. 'meadow_runner'    — 'Meadow Runner'    (legacy pieces only)
//   2. 'twin_dropper'     — 'Twin Dropper'     (legacy pieces only; two drops)
//   3. 'canyon_corkscrew' — 'Canyon Corkscrew' (uses bank_left/bank_right)
//   4. 'sky_looper'       — 'Sky Looper'       (uses vertical_loop; needs lift)
// Every catalog blueprint must satisfy `validateBlueprint`: a structurally
// valid closed circuit that closes on its own anchor tile/heading with a
// balanced height profile (sum of TRACK_HEIGHT_DELTA across nodes = 0), at
// least `BLUEPRINT_MIN_NODES` (6) and at most `BLUEPRINT_MAX_NODES` (64)
// distinct node tiles, with node 0 = station at relative tile (0, 0), all keys
// immutable and `estimatedCost === Σ BLUEPRINT_PIECE_COSTS[node.type]`, and
// `ratings` equal to the deterministic calibration of the reference-level
// circuit (nodes laid out at rotation 0 with station y =
// BLUEPRINT_REFERENCE_STATION_Y; ratings are translation-invariant in y so the
// same values apply at every valid anchor/rotation). Catalog blueprints are
// pairwise distinct in relative-node layout and cost/ratings are actual runtime
// values (preview also recomputes actual ratings from the rotated geometry).
//
// ROTATION AROUND EXPLICIT ANCHOR: `anchor` is the GridPos tile of node 0
// (station). Rotation is a `BuildRotation` in BUILD_ROTATIONS clockwise around
// the anchor tile centre; for relative offset (dx, dz):
//   0° → (dx, dz), 90° → (-dz, dx), 180° → (-dx, -dz), 270° → (dz, -dx),
// and absolute node heading = (relative heading + rotation) mod 360 (N=0, E=90,
// S=180, W=270). Node y is derived sequentially exactly like CoasterBuilder:
// node 0 y = maxTerrainCornerY(anchor tile) + TRACK_CLEARANCE_Y (fallback
// TRACK_CLEARANCE_Y when anchor out of bounds), node i+1 y = node[i].y +
// TRACK_HEIGHT_DELTA[node[i].type].
//
// STATELESS PREVIEW (`BlueprintCatalog.preview`): never mutates map, builder,
// economy or research. Validation runs in this exact first-failure order:
//   1. `invalid-blueprint` — unknown id or blueprint fails structural validation;
//   2. `invalid-rotation`  — rotation not in BUILD_ROTATIONS;
//   3. `invalid-anchor`    — anchor not integer tile in [0,31]²;
//   4. `out-of-bounds`     — any rotated node tile falls outside [0,31]²;
//   5. `existing-track`    — builder.getNodes().length > 0 (open chain or already-
//                            closed coaster; blueprint placement NEVER clears or
//                            overwrites existing builder track) OR any target
//                            tile has occupancy === 'track';
//   6. `tile-occupied`     — any target tile occupancy !== 'empty' (paths,
//                            stalls, entrance, exit, scenery, flat rides, ride
//                            booths, etc.);
//   7. `water`             — any target tile surface === 'water';
//   8. `terrain-clearance` — any derived node y < max terrain corner world Y of
//                            its tile + TRACK_CLEARANCE_Y;
//   9. `research-locked`   — any special piece used by the blueprint
//                            (TRACK_SPECIAL_TYPES membership) is not unlocked
//                            via `context.research.isTrackSpecialUnlocked`
//                            (when `research` is omitted, all specials are
//                            treated as unlocked/sandbox);
//  10. `insufficient-funds` — `!context.economy.canAfford(cost)` where cost is
//                            the exact Σ BLUEPRINT_PIECE_COSTS over nodes.
// Preview still computes nodes/footprint/bounds/cost/affordable/research-available/
// ratings/length/worldPoints whenever blueprint+rotation+anchor are well-formed
// so the renderer can draw a red ghost for out-of-bounds/occupied/water/
// clearance/research/funds failures; only invalid-blueprint/invalid-rotation/
// invalid-anchor yield empty nodes/footprint and null ratings/length/bounds.
// `ratings` and `length` are actual runtime values computed from the rotated
// node sequence using the same closure path/calibration as CoasterBuilder
// (deterministic; independent of the failure reason once nodes exist).
//
// ATOMIC PLACEMENT (`BlueprintCatalog.place`): validates with the same exact
// preview first. On any error returns `{ ok:false, error, preview, coaster:null,
// chargedCost:0, transactionId:null, builderRevision:null }` with ZERO mutation
// to map/builder/economy (no track tiles, no revision bump, no transaction).
// On success (`error === null`): stamps every rotated node into the existing
// `CoasterBuilder` in travel order via `builder.placePiece(...)` (closing the
// single closed circuit and producing a new `Coaster` with actual runtime
// `ratings`/path), then charges the exact `cost` once via
// `economy.spend(cost, 'build', 'Blueprint build: ' + blueprint.name)` (zero-
// dollar cost would be rejected by EconomyManager; all catalog costs > 0).
// Result: `{ ok:true, error:null, preview, coaster: newCoaster, chargedCost:
// cost, transactionId: <id of that spend>, builderRevision: builder.revision }`.
// The blueprint stamp never clears existing track (rejected as `existing-track`
// before any mutation), never touches paths/stalls, and if an unexpected
// placement failure occurs the builder is rolled back with `undo()` for every
// stamped node and no cost is charged (atomic failure). Existing `build_place`
// audio-event detection sees this as `N` committed track placements on the next
// `collect()`, exactly like manual track placement.

/** Stable ids of the four locked catalog blueprints in canonical order. */
export type BlueprintId =
  | 'meadow_runner'
  | 'twin_dropper'
  | 'canyon_corkscrew'
  | 'sky_looper';

/** Canonical blueprint catalog order exposed by `BlueprintCatalog.blueprints`. */
export const BLUEPRINT_IDS: readonly BlueprintId[] = [
  'meadow_runner',
  'twin_dropper',
  'canyon_corkscrew',
  'sky_looper',
];

/** Locked display names for the four catalog blueprints. */
export const BLUEPRINT_NAMES: Readonly<Record<BlueprintId, string>> = {
  meadow_runner: 'Meadow Runner',
  twin_dropper: 'Twin Dropper',
  canyon_corkscrew: 'Canyon Corkscrew',
  sky_looper: 'Sky Looper',
};

/** Minimum usable blueprint circuit length in nodes (6). */
export const BLUEPRINT_MIN_NODES = 6;

/** Maximum blueprint circuit length in nodes (64). */
export const BLUEPRINT_MAX_NODES = 64;

/** Reference station world Y used to calibrate catalog ratings (2.0 = level 4). */
export const BLUEPRINT_REFERENCE_STATION_Y = 2.0;

/** Whole-dollar construction cost per track piece used by blueprint valuation. */
export const BLUEPRINT_PIECE_COSTS: Readonly<Record<TrackPieceKind, number>> = {
  station: 250,
  flat: 100,
  chain_lift: 150,
  slope_up: 120,
  slope_down: 100,
  turn_left: 120,
  turn_right: 120,
  bank_left: 180,
  bank_right: 180,
  brakes: 120,
  vertical_loop: 450,
};

/** Ledger label prefix for blueprint build costs: `Blueprint build: <name>`. */
export const BLUEPRINT_BUILD_LABEL_PREFIX = 'Blueprint build: ';

/** One relative track node in a blueprint (rotation 0, anchor at (0,0)). */
export interface BlueprintRelativeNode {
  /** Integer tile offset from the anchor tile along +X (east) at rotation 0. */
  readonly dx: number;
  /** Integer tile offset from the anchor tile along +Z (south) at rotation 0. */
  readonly dz: number;
  /** Track piece kind (any of the 11 TRACK_PIECE_KINDS). */
  readonly type: TrackPieceKind;
  /** Entry heading at rotation 0 (BuildRotation; rotated by adding rotation mod 360). */
  readonly heading: BuildRotation;
}

/** Immutable catalog blueprint definition (locked required fields). */
export interface CoasterBlueprint {
  readonly id: BlueprintId;
  readonly name: string;
  readonly description: string;
  /** Whole-dollar sum of BLUEPRINT_PIECE_COSTS over relativeNodes. */
  readonly estimatedCost: number;
  /** Actual deterministic ratings calibrated on the reference station height. */
  readonly ratings: CoasterRatings;
  /** Closed-circuit nodes in travel order; node 0 is station at (0,0). */
  readonly relativeNodes: readonly BlueprintRelativeNode[];
}

/** Integer bounding box of a blueprint footprint (tile coordinates). */
export interface BlueprintBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/** Structural blueprint validation failures (first failure wins). */
export type BlueprintValidationError =
  | 'empty'
  | 'too-few-nodes'
  | 'too-many-nodes'
  | 'must-start-with-station'
  | 'invalid-node'
  | 'station-not-contiguous'
  | 'not-next-tile'
  | 'heading-mismatch'
  | 'duplicate-tile'
  | 'not-closed'
  | 'unbalanced-height';

/** Placement validation failures (first failure wins in the order documented above). */
export type BlueprintPlacementError =
  | 'invalid-blueprint'
  | 'invalid-rotation'
  | 'invalid-anchor'
  | 'out-of-bounds'
  | 'existing-track'
  | 'tile-occupied'
  | 'water'
  | 'terrain-clearance'
  | 'research-locked'
  | 'insufficient-funds';

/** Result of structurally validating a `CoasterBlueprint`. */
export interface BlueprintValidationResult {
  readonly valid: boolean;
  readonly error: BlueprintValidationError | null;
  readonly nodeCount: number;
  /** Exact Σ BLUEPRINT_PIECE_COSTS over valid nodes (0 when invalid). */
  readonly cost: number;
  readonly estimatedCost: number;
  /** Actual calibrated ratings at reference station height, or null when invalid. */
  readonly ratings: CoasterRatings | null;
  /** Relative footprint tiles in travel order (empty when invalid). */
  readonly footprint: readonly GridPos[];
  /** Relative bounds at rotation 0, or null when invalid/empty. */
  readonly bounds: BlueprintBounds | null;
  /** Unique special piece types used, in TRACK_SPECIAL_TYPES order. */
  readonly requiredSpecials: readonly TrackSpecialType[];
}

/** Live dependencies passed to stateless blueprint preview/placement methods. */
export interface BlueprintPlacementContext {
  readonly map: CoasterMap;
  readonly builder: CoasterBuilder;
  readonly economy: EconomyManager;
  /** Research unlock view; when omitted all special pieces are treated as unlocked. */
  readonly research?: ResearchView;
}

/** Pure preview of a blueprint placement (never mutates any context input). */
export interface BlueprintPlacementPreview {
  readonly valid: boolean;
  readonly error: BlueprintPlacementError | null;
  readonly blueprintId: BlueprintId;
  readonly anchor: GridPos;
  readonly rotation: BuildRotation;
  /** Rotated absolute nodes in travel order (with derived y); empty for invalid input. */
  readonly nodes: readonly TrackNode[];
  /** Rotated unique node tiles in travel order (same length as nodes when valid). */
  readonly footprint: readonly GridPos[];
  readonly bounds: BlueprintBounds | null;
  /** Exact runtime piece cost (Σ BLUEPRINT_PIECE_COSTS over nodes). */
  readonly cost: number;
  readonly estimatedCost: number;
  /** True iff economy.canAfford(cost) (independent of other validation errors). */
  readonly affordable: boolean;
  /** True iff every required special is research-unlocked (or no research supplied). */
  readonly researchAvailable: boolean;
  /** Actual runtime calibrated ratings for these rotated nodes, or null when nodes empty. */
  readonly ratings: CoasterRatings | null;
  /** Closed path length in world units, or null when nodes empty. */
  readonly length: number | null;
  /** Node centre points in travel order for procedural ghost rendering. */
  readonly worldPoints: readonly WorldPoint[];
  /** Unique special types used, in TRACK_SPECIAL_TYPES order. */
  readonly requiredSpecials: readonly TrackSpecialType[];
}

/** Result of an atomic blueprint placement attempt. */
export interface BlueprintPlacementResult {
  readonly ok: boolean;
  readonly error: BlueprintPlacementError | null;
  readonly preview: BlueprintPlacementPreview;
  /** Newly closed coaster on success, otherwise null. */
  readonly coaster: Coaster | null;
  /** Cost actually debited (0 on failure). */
  readonly chargedCost: number;
  /** Ledger transaction id of the blueprint build charge on success, else null. */
  readonly transactionId: number | null;
  /** Builder revision after successful stamping, else null. */
  readonly builderRevision: number | null;
}

/**
 * Stateless blueprint catalog + preview/placement contract. Concrete class
 * (T9.1): `src/core/coaster/BlueprintCatalog.ts` exports
 * `export class BlueprintCatalog implements BlueprintCatalogContract { ... }`
 * with `new BlueprintCatalog()` (no required arguments).
 *
 * `blueprints` equals the four locked catalog definitions in `BLUEPRINT_IDS`
 * order (independent frozen snapshots); `getBlueprint(id)` returns the matching
 * definition or null for unknown ids. `validateBlueprint` returns the structural
 * validation result. `preview` and `place` accept either a catalog `BlueprintId`
 * (looked up; unknown → `invalid-blueprint`) or a `CoasterBlueprint` value, and
 * implement the exact validation order/preview/atomic-placement semantics
 * documented in the PRE-BUILT COASTER BLUEPRINTS section above. `preview` and
 * failed `place` never mutate any argument; `place` returns fresh frozen
 * preview/result objects.
 */
export interface BlueprintCatalog {
  /** Four locked blueprints in `BLUEPRINT_IDS` order. */
  readonly blueprints: readonly CoasterBlueprint[];
  /** Catalog blueprint by id, or null for unknown id. */
  getBlueprint(id: BlueprintId): CoasterBlueprint | null;
  /** Structural + cost/ratings validation of a blueprint definition. */
  validateBlueprint(blueprint: CoasterBlueprint): BlueprintValidationResult;
  /** Pure stateless preview of rotated placement at explicit anchor. */
  preview(
    blueprint: BlueprintId | CoasterBlueprint,
    anchor: GridPos,
    rotation: BuildRotation,
    context: BlueprintPlacementContext,
  ): BlueprintPlacementPreview;
  /** Atomic placement: validates fully, stamps all nodes, charges cost once. */
  place(
    blueprint: BlueprintId | CoasterBlueprint,
    anchor: GridPos,
    rotation: BuildRotation,
    context: BlueprintPlacementContext,
  ): BlueprintPlacementResult;
}

// -----------------------------------------------------------------------------
// PROCEDURAL BLUEPRINT GHOST VIEW (T9.2/T9.3; compatible with CoasterView)
// -----------------------------------------------------------------------------
// The renderer consumes a `BlueprintGhostView`, which extends the M3
// `CoasterView` (getCoaster/getPreview/getTrain) so a renderer that accepts a
// `CoasterView` can accept it unchanged, plus `getBlueprintGhost()` for the
// multi-node translucent blueprint ghost. While `blueprintMode` is true, the
// inherited `getPreview()` returns `null` (the regular single-piece TrackPreview
// ghost is suppressed) and `getBlueprintGhost()` returns the current ghost or
// null when no valid hover anchor/preview exists; when `blueprintMode` is false
// the inherited track preview/coaster/train behavior is unchanged and
// `getBlueprintGhost()` returns null. The ghost is purely derived per frame
// from `BlueprintCatalog.preview` (never mutates core state): `color` is
// `'green'` when `valid`, `'red'` otherwise, and `worldPoints`/`footprint`/
// `bounds`/`nodes` drive the procedural translucent rail/footprint preview.
// Rotation is changed in 90° increments by Lane 3 (`R`) using BUILD_ROTATIONS;
// `anchor` is the hovered explicit anchor tile.

/** Read-only procedural blueprint ghost consumed by Lane 2's CoasterRenderer. */
export interface BlueprintGhost {
  readonly blueprintId: BlueprintId;
  readonly name: string;
  readonly anchor: GridPos;
  readonly rotation: BuildRotation;
  readonly preview: BlueprintPlacementPreview;
  readonly nodes: readonly TrackNode[];
  readonly footprint: readonly GridPos[];
  readonly bounds: BlueprintBounds | null;
  readonly worldPoints: readonly WorldPoint[];
  readonly valid: boolean;
  readonly error: BlueprintPlacementError | null;
  /** Ghost color hint: 'green' when valid, 'red' when invalid/blocked. */
  readonly color: 'green' | 'red';
}

/** CoasterView-compatible blueprint ghost view consumed by renderer/HUD. */
export interface BlueprintGhostView extends CoasterView {
  /** The four locked blueprints in canonical order (for the Blueprints tab). */
  readonly blueprints: readonly CoasterBlueprint[];
  /** True while the builder dock's Blueprints tab / blueprint ghost mode is active. */
  readonly blueprintMode: boolean;
  /** Currently selected blueprint id, or null when blueprint mode is off. */
  readonly activeBlueprintId: BlueprintId | null;
  /** Current blueprint rotation (BUILD_ROTATIONS; R cycles). */
  readonly blueprintRotation: BuildRotation;
  /** Current hover anchor tile, or null when no valid hover. */
  readonly blueprintAnchor: GridPos | null;
  /** Current procedural blueprint ghost, or null when blueprint mode is off/no hover. */
  getBlueprintGhost(): BlueprintGhost | null;
  /** Same object as `getBlueprintGhost()?.preview ?? null` (convenience accessor). */
  getBlueprintPreview(): BlueprintPlacementPreview | null;
}

// -----------------------------------------------------------------------------
// M9 PERSISTENCE, BACKWARDS-COMPATIBLE SAVES & SINGLE-TICK ORDER
// -----------------------------------------------------------------------------
// SAVES:
//  • `SAVE_GAME_VERSION` remains 1. `SerializedSaveGame` gains OPTIONAL `finance`
//    and `marketing` sections. `SaveLoadContext` gains OPTIONAL `finance` and
//    `marketing` saveable references. Legacy M7/M8 payloads that omit both
//    remain valid; T9.1 validation accepts the exact old top-level key set OR
//    that set plus optional `finance`/`marketing` (each present section is
//    strictly schema+semantic validated per its snapshot rules).
//  • `capture()` includes `finance` iff `context.finance` is provided and
//    `marketing` iff `context.marketing` is provided (copy from
//    `exportFinanceSnapshot()` / `exportMarketingSnapshot()`); contexts without
//    them produce the exact M7/M8 10-key payload so all existing save tests keep
//    passing unchanged.
//  • `applySave` remains atomic: validate the complete payload (including any
//    present finance/marketing sections) BEFORE mutating; during hydration,
//    after step 14 (`economy.importEconomySnapshot`) and before step 15
//    (`clock.setElapsedSeconds`): if `context.finance` exists, import
//    `save.finance` when present else call `resetFinance()` (legacy default); if
//    `context.marketing` exists, import `save.marketing` when present else call
//    `reset()` (legacy default); any import failure triggers the existing
//    rollback/`hydrate_failed` path. Present sections with no corresponding
//    context manager are ignored during hydration (still validated).
//  • Scenario start reset: `startScenario(id)` keeps the locked 11-step order
//    and, immediately after step 8 (`economy.reset(startingCash)` — which
//    already resets finance state when finance === economy), calls optional
//    `runtime.finance?.resetFinance()` (idempotent if same object) and
//    `runtime.marketing?.reset()` before step 9 (`research.applyScenario`). No
//    campaign or loan survives a scenario start/restart. Existing scenario
//    tests without optional managers are unchanged.
//
// SIMULATIONENGINE SINGLE TICK ORDER (M9; extends M8 without widening unions):
//  For finite `dt > 0` only (invalid dt still returns immediately with no
//  mutation, clock update, baseline change or event):
//    0. `collect()`
//    1. if `context.clock`: advance elapsed seconds by dt
//    2. if `context.marketing`: `marketing.tick(dt)`   // expire before guests
//    3. `guests.tick(dt)`                              // M8 step 2 (admission +
//                                                      // campaign spawn/demand)
//    4. `flatRides.tick(dt)`                           // M8 step 3
//    5. `operations.tick(dt)`                          // M8 step 4
//    6. `staff.tick(dt)`                               // M8 step 5 (wages at 60 s)
//    7. `physics.tick(dt)`                             // M8 step 6
//    8. `research.tick(dt)`                            // M8 step 7 (R&D at 60 s)
//    9. if `context.finance`: `finance.tick(dt)`       // interest + monthly report
//                                                      // rollover after wages/R&D
//   10. `scenario.tick(dt)`                            // M8 step 8
//   11. `collect()`
//  All M8 audio-event rules and the six-tag `AudioEvent` vocabulary are
//  unchanged; M9 adds no audio event tags. M9 transactions do not emit
//  `cash_earn` (that rule remains only positive `'stall-sale'` and
//  `'ride-ticket'`); blueprint stamps emit `build_place` per committed track
//  tile through the existing build-count delta. Absent optional managers skip
//  their steps exactly, so all M1–M8 simulation outcomes/tests are unchanged.


// =============================================================================
// Milestone 10 — Elevated paths, multi-tile terrain brush, telemetry & guest
// inspection (T10.0 contract)
// =============================================================================
//
// This section is strictly additive and backward-compatible with M1–M9. It
// locks ONLY the shared contract: concrete behaviour lands in T10.1
// (`src/core/grid/WorldMap.ts`, `src/core/guests/Pathfinder.ts`,
// `src/core/coaster/CoasterPhysics.ts`, additive `GuestManager` /
// `CoasterOperations` / `FlatRideManager` / `SaveValidation` wiring and
// `tests/elevatedPathsAndTools.test.ts`), T10.2
// (`src/render/meshes/ParkPropsMesh.ts`, `src/render/camera/DioramaCamera.ts`,
// additive `SceneManager` pass-through) and T10.3
// (`src/ui/GuestInspector.ts`, `src/ui/RideInspector.ts`,
// `src/ui/TutorialGuide.ts`, `src/ui/HudOverlay.ts`, `src/main.ts`).
//
// No M1–M9 closed union is widened. All existing constructors and method
// signatures keep working unchanged:
//   • `new WorldMap()` keeps its zero-argument constructor and, from T10.1 on,
//     implements `ElevatedPathMap` (which extends `SaveableWorldMap`, so every
//     existing `WorldMap` consumer keeps compiling).
//   • `new GuestManager(map, economy, options?)` keeps its signature and, from
//     T10.1 on, implements `InspectableGuestManager` (which extends
//     `MarketingGuestManager`, so every existing `GuestManager` consumer keeps
//     compiling).
//   • `Pathfinder` keeps `new Pathfinder(map)` and its existing methods, adds
//     the node-level methods locked by `PathfinderContract`, and every module
//     function keeps its current signature (plus two new node-level exports).
//   • `sampleTrackTelemetry(coaster)` is a new pure module export of
//     `src/core/coaster/CoasterPhysics.ts`.
//   • `SceneManager` gains one OPTIONAL 9th constructor argument
//     `terrainTools?: TerrainToolView` (after `theme?: ThemePaletteView`); all
//     existing 1–8 argument constructions keep compiling and behave as before.
//
// -----------------------------------------------------------------------------
// M10 UNITS, ELEVATION & COORDINATE RULES (locked)
// -----------------------------------------------------------------------------
// 1. PATH-NODE ELEVATION IS AN ELEVATION LEVEL, NEVER WORLD Y.
//    `PathNode.elevation` is an INTEGER ELEVATION LEVEL in
//    [MIN_PATH_ELEVATION = 0, MAX_PATH_ELEVATION = 8]. Its world height is
//    `elevation * ELEVATION_UNIT` (0.5 world units per level), the same
//    elevation-level coordinate system as terrain corners (0..12) where water
//    sits at WATER_LEVEL = 2 (world y = 1.0). A value such as 4.0 is level 4
//    (world y = 2.0), NOT world Y 4.0.
//    Path-node world position at a tile centre:
//      `{ x: tileX + 0.5, y: elevation * ELEVATION_UNIT, z: tileZ + 0.5 }`.
//    Renderer/UI convert with `map.tileToWorld(x, z, node.elevation)` or the
//    same formula; core never stores world Y in a `PathNode`.
//
// 2. CANONICAL PATH-NODE KEY (`PathNodeKey`):
//      PathNodeKey = `${x},${y},${z}`  where `y` is the integer `elevation`
//      LEVEL (not world Y), e.g. `"16,3,2"` = tile (16,2) at elevation 3.
//    Keys are emitted by the map; consumers treat them as opaque identifiers.
//    There is AT MOST ONE walkable path node per tile: a tile is walkable iff
//    its occupancy is `'path'` (placed node, explicit or legacy) or
//    `'entrance'` (fixed entrance node at its ground elevation).
//
// 3. LEGACY GROUND PATHS AND GROUND ELEVATION:
//    `getGroundPathElevation(x, z)` is the deterministic ground deck level for
//    an in-bounds tile:
//      `clamp(roundHalfUp(mean(tile.corners)), 0, MAX_PATH_ELEVATION)`.
//    (`roundHalfUp` = `Math.floor(mean + 0.5)`; mean is the four corner levels.)
//    Out-of-bounds / non-integer tiles return `null`.
//    Legacy `placePath(x, z)` creates a path node at this ground elevation on
//    a dry empty tile (exact M2 semantics); `getPathElevation(x, z)` then
//    returns that level. Legacy `isWalkable(x, z)` still means "tile occupancy
//    is `'path'` or `'entrance'`" regardless of elevation. Every existing
//    legacy ground path remains a first-class node: adjacency between two
//    legacy ground tiles differs by at most one level because adjacent terrain
//    corner means differ by at most 0.5 level, so legacy pathfinding, stall /
//    booth / bench connectivity and old saves behave identically.
//
// 4. ELEVATED PATH PLACEMENT, COLLISION & WATER CLEARANCE:
//    A path node may be placed at an explicit level `elevation` in 0..8 on any
//    in-bounds tile with `occupancy === 'empty'` (no existing path, entrance,
//    stall, track, ride booth, flat-ride reservation or scenery; map tiles are
//    exclusive, so a bridge may not stack on, cross through or overwrite any
//    occupied tile). Let `g = getGroundPathElevation(x, z)` and
//    `maxCorner = max(tile.corners)`:
//      • `elevation < g`  → REFUSED (no tunnels / dug paths).
//      • `elevation === g` → legacy ground path: requires a dry tile
//        (`surface !== 'water'`).
//      • `elevation > g`  → elevated deck / ramp / bridge node:
//          - terrain/bridge clearance: the deck must clear the HIGHEST terrain
//            corner under the tile by `PATH_TERRAIN_CLEARANCE_LEVELS` (= 1
//            level = 0.5 world units):
//              `elevation >= maxCorner + PATH_TERRAIN_CLEARANCE_LEVELS`;
//          - water clearance: on a water tile (`surface === 'water'`) the deck
//            must also clear the water surface by
//            `PATH_WATER_CLEARANCE_LEVELS` (= 1 level = 0.5 world units):
//              `elevation >= WATER_LEVEL + PATH_WATER_CLEARANCE_LEVELS` (= 3);
//            equivalently `elevation * ELEVATION_UNIT >= WATER_LEVEL_Y +
//            PATH_WATER_CLEARANCE_Y`. A bridge at level 2 (the water surface)
//            or level 1 is always refused.
//    A refused placement returns false/null and mutates nothing (no revision
//    bump, no surface/corner change). A successful placement sets the tile
//    occupancy to `'path'`, leaves corners and `surface` untouched, records
//    the node elevation and bumps `revision` by exactly 1. Because occupied
//    tiles' corners are protected (existing M2 rule), terrain edits/brushes
//    can never lower/raise terrain through an elevated bridge or invalidate a
//    placed node. Elevated path tiles continue to occupy/block track, stalls,
//    scenery, booths and flat-ride footprints exactly like ground path tiles.
//
// 5. COST RULES (placement methods NEVER move money):
//      • Ground path (elevation === g): `PATH_BUILD_COST` ($15, unchanged M2).
//      • Elevated path: `PATH_BUILD_COST + (elevation - g) *
//        PATH_ELEVATION_COST_PER_LEVEL` whole dollars (0.5 world units of lift
//        per level; $10 per level above the tile's ground deck; e.g. flat
//        level-3 terrain with a level-4 deck costs $25).
//    `getPathBuildCost(x, z, elevation)` returns exactly this whole-dollar
//    formula for an in-bounds integer tile and integer level in 0..8 (0 for
//    invalid arguments); the app loop checks `economy.canAfford(cost)`, calls
//    `placePathAt(...)` and only after `true` calls
//    `economy.spend(cost, 'build', label)`. `placePath(x, z)` keeps its legacy
//    $15 cost rule via `getPathBuildCost(x, z, getGroundPathElevation(x,z))`.
//      • Terrain brush: `TERRAIN_EDIT_COST` ($20) ONCE per successful
//        `applyTerrainBrush(...)` operation regardless of brush size (1x1, 2x2
//        or 3x3); refused/no-op calls cost nothing. The app loop checks
//        affordability before and spends after the call returns true.
//
// 6. ADJACENCY / RAMP RULE & REAL TRAVERSAL OF ELEVATED ROUTES:
//    The walkable graph has one vertex per walkable node (every `'path'` tile
//    plus the fixed entrance node). Two nodes are connected by an undirected
//    edge iff their tiles are orthogonally adjacent (`|dx| + |dz| === 1`; no
//    diagonals) AND their elevation levels differ by at most
//    `PATH_RAMP_STEP` (= 1):
//      `|elevationA - elevationB| <= PATH_RAMP_STEP` (`Δ = 0` flat deck,
//      `Δ = ±1` ramp connector). A gap of 2+ levels is NOT traversable.
//    Edge traversal cost is 1 (uniform, unchanged M2), the A* heuristic is
//    Manhattan distance, neighbour expansion order is N, E, S, W and ties
//    break by lower f, then lower h, then lower row-major tile index — so
//    legacy flat maps produce byte-identical routes to M2. Elevated routes
//    are REALLY traversed: `findPath` / `findPathToAny` / `computeReachable`
//    / `Pathfinder` / `findNodePath` / `findNodePathByKey` all follow this
//    ramp-aware adjacency, and WorldMap's entrance-connectivity check used by
//    stalls, benches (service tiles), ride booths and other reachability checks
//    uses the same ramp-aware graph. There is no automatic crossing of a
//    >1-level gap and no ignoring of elevation. Legacy `GridPos` routes remain
//    tile-based (start first, goal last) while node routes expose the exact
//    `PathNode` (elevation + key) of every step; old guest/staff/booth/stall
//    APIs and behavior on legacy maps are unchanged.
//
// 7. SAVE PERSISTENCE & NO SILENT ERASURE:
//    `WorldMapSnapshot` gains the OPTIONAL key `elevatedPaths` (declared on the
//    M7 interface above). `exportWorldSnapshot()` includes `elevatedPaths` iff
//    at least one path node is elevated above its tile's ground path elevation
//    (`node.elevation > getGroundPathElevation(x,z)`), listing every such node
//    as `{ x, z, elevation }` sorted in row-major tile order (z outer, x inner).
//    When no elevated node exists the key is OMITTED, preserving the exact
//    legacy 8-key snapshot shape (M7/M8/M9 tests and saves stay bit-identical).
//    `importWorldSnapshot` / `validateWorldSnapshot` accept BOTH the legacy
//    exact 8-key snapshot (all `paths` restored at their derived ground
//    elevation — old saves always load) AND the exact 9-key snapshot with
//    `elevatedPaths` (strict validation: bounded by `SAVE_GAME_MAX_PATHS`,
//    unique integer in-bounds non-entrance tiles that are also present in
//    `paths`, integer elevation in 0..MAX_PATH_ELEVATION strictly above the
//    tile's ground elevation, terrain clearance and water clearance when the
//    tile is water). A tile listed in `paths` that is water (`surface ===
//    'water'`) MUST appear in `elevatedPaths` with valid water clearance;
//    legacy saves containing a path on water remain invalid exactly as in M7.
//    Elevated entries are always restored exactly (never dropped, flattened or
//    ignored); any invalid `elevatedPaths` section rejects the whole snapshot
//    with no mutation (`importWorldSnapshot` returns false, `revision` and all
//    live state untouched). `applyScenarioTerrain` clears every placed path
//    node (including elevated ones) before seeding fresh terrain; `revision`
//    bump rules are unchanged (+1 on successful import/apply). `SAVE_GAME_VERSION`
//    remains 1; `elevatedPaths` is an additive optional key.
//
// -----------------------------------------------------------------------------
// PATH NODES, BRUSH CONSTANTS & MAP EXTENSION
// -----------------------------------------------------------------------------

/** Canonical elevated path-node key: `${x},${y},${z}` where y is the elevation LEVEL (0..8). */
export type PathNodeKey = `${number},${number},${number}`;

/** Lowest path-node elevation level (0; world y = 0.0). */
export const MIN_PATH_ELEVATION = 0;

/** Highest path-node elevation level (8; world y = 4.0). */
export const MAX_PATH_ELEVATION = 8;

/** Maximum elevation-level step between orthogonally adjacent path nodes (1 = ramp connector). */
export const PATH_RAMP_STEP = 1;

/** Minimum clearance in elevation levels above the highest terrain corner under an elevated path node. */
export const PATH_TERRAIN_CLEARANCE_LEVELS = 1;

/** Minimum clearance in elevation levels above the water surface for a path node on a water tile. */
export const PATH_WATER_CLEARANCE_LEVELS = 1;

/** Terrain clearance in world units (= PATH_TERRAIN_CLEARANCE_LEVELS * ELEVATION_UNIT = 0.5). */
export const PATH_TERRAIN_CLEARANCE_Y = PATH_TERRAIN_CLEARANCE_LEVELS * ELEVATION_UNIT;

/** Water clearance in world units (= PATH_WATER_CLEARANCE_LEVELS * ELEVATION_UNIT = 0.5). */
export const PATH_WATER_CLEARANCE_Y = PATH_WATER_CLEARANCE_LEVELS * ELEVATION_UNIT;

/** Extra whole dollars per elevation level above the tile's ground path elevation ($10/level). */
export const PATH_ELEVATION_COST_PER_LEVEL = 10;

/**
 * One walkable park path node (owned by `WorldMap`, exposed read-only).
 * `elevation` is an integer elevation LEVEL in [0, MAX_PATH_ELEVATION]; world
 * Y at the tile centre is `elevation * ELEVATION_UNIT` (0.5/level), NEVER
 * world Y stored directly. `key` is `${x},${elevation},${z}`. Consumers MUST
 * treat nodes as immutable read-only records.
 */
export interface PathNode {
  /** Integer tile column, 0..GRID_SIZE-1 (+X). */
  readonly x: number;
  /** Integer tile row, 0..GRID_SIZE-1 (+Z). */
  readonly z: number;
  /** Integer elevation LEVEL in [0, MAX_PATH_ELEVATION]; world y = elevation * ELEVATION_UNIT. */
  readonly elevation: number;
  /** Canonical key `${x},${elevation},${z}`. */
  readonly key: PathNodeKey;
}

/** One serialized elevated path node in the optional `WorldMapSnapshot.elevatedPaths` section. */
export interface SerializedPathNode {
  readonly x: number;
  readonly z: number;
  /** Integer elevation LEVEL in [0, MAX_PATH_ELEVATION]; world y = elevation * ELEVATION_UNIT. */
  readonly elevation: number;
}

/** Terrain brush footprint edge length in tiles (`1x1`, `2x2` or `3x3`). */
export type TerrainBrushSize = 1 | 2 | 3;

/** Canonical terrain brush order for HUD buttons/tests. */
export const TERRAIN_BRUSH_SIZES: readonly TerrainBrushSize[] = [1, 2, 3];

/** Default terrain brush size (`1x1`, preserves legacy single-tile edits). */
export const TERRAIN_BRUSH_DEFAULT_SIZE: TerrainBrushSize = 1;

/**
 * Additive M10 map contract implemented by the concrete `WorldMap` class from
 * T10.1 (`export class WorldMap implements ElevatedPathMap`). Construction
 * stays `new WorldMap()` with no arguments. All new reads are pure; all new
 * mutators require no money movement (the app loop charges the documented
 * cost after success) and bump the inherited `revision` by exactly 1 on
 * success, never on refusal/no-op.
 *
 * - `getPathNodes()` returns ALL walkable nodes — every `'path'` tile plus the
 *   fixed park entrance node — in row-major tile order (z outer, x inner),
 *   one node per tile, with immutable records. `getPathNodesAt(x, z)` returns
 *   the 0-or-1 node on that tile; `getPathNodeAt(x, z, elevation)` returns the
 *   node only when the tile is walkable at that exact elevation;
 *   `getPathNodeByKey(key)` resolves a canonical key; `getPathElevation(x, z)`
 *   returns the walkable node's elevation level or `null` for non-walkable /
 *   invalid tiles; `getGroundPathElevation(x, z)` returns the derived ground
 *   level as locked above (null out of bounds/invalid).
 * - `canPlacePathAt(x, z, elevation)` implements the exact placement/collision
 *   /clearance rules in section 4 above; `placePathAt(x, z, elevation)`
 *   returns true iff it changed an empty tile into `'path'` (sets occupancy
 *   `'path'`, stores the node elevation, leaves corners/surface untouched,
 *   `revision += 1`); otherwise false with zero mutation. The legacy
 *   `canPlacePath(x,z)` / `placePath(x,z)` keep their exact M2 dry-ground
 *   semantics (equivalent to the ground elevation for that tile).
 * - `getPathBuildCost(x, z, elevation)` returns the exact whole-dollar cost
 *   formula from section 5 (0 for invalid arguments).
 * - `isWalkable(x,z)` keeps its exact M2 meaning (tile occupancy `'path'` or
 *   `'entrance'`), while connectivity queries (`stall`/bench/booth placement
 *   reachability and `Pathfinder`) use the ramp-aware graph from section 6.
 * - Terrain brush: `getTerrainBrushTiles(x, z, size)` returns the footprint
 *   of the `size × size` square anchored at `(x, z)` as its minimum (NW) tile
 *   — offsets `dx, dz ∈ [0, size - 1]` — clipped to in-bounds tiles, in
 *   row-major order (dz outer, dx inner). Invalid `size` or an out-of-bounds
 *   anchor returns `[]`. `applyTerrainBrush(x, z, size, mode)` for
 *   `mode === 'raise' | 'lower'` seeds the ONE-LEVEL delta on the UNION of
 *   unique lattice corners of all footprint tiles and applies the exact M1
 *   `applyCornerDelta` rules atomically: all-or-nothing seed validation in
 *   [0, 12], maximal ±1 slope propagation (MAX_SLOPE_DELTA), occupied-corner
 *   protection (any changed corner belonging to any occupied tile — paths,
 *   elevated bridges, stalls, track, booths, scenery, flat rides — refuses the
 *   whole edit), surface reclassification, `revision += 1` once, and returns
 *   true iff at least one corner changed. `size === 1` is identical to
 *   `applyTool(x, z, mode)` / `raiseTile` / `lowerTile`. `inspect`/invalid
 *   mode/size returns false with zero mutation. Cost is `TERRAIN_EDIT_COST`
 *   once per successful call (any size).
 */
export interface ElevatedPathMap extends SaveableWorldMap {
  /** All walkable nodes (placed `'path'` tiles + fixed entrance node), row-major, read-only. */
  getPathNodes(): readonly PathNode[];
  /** Walkable node(s) on tile (x, z): length 0 or 1, read-only. */
  getPathNodesAt(x: number, z: number): readonly PathNode[];
  /** Walkable node on tile (x, z) at exact elevation level, or null. */
  getPathNodeAt(x: number, z: number, elevation: number): PathNode | null;
  /** Walkable node matching a canonical PathNodeKey, or null. */
  getPathNodeByKey(key: PathNodeKey): PathNode | null;
  /** Elevation LEVEL of the walkable node on tile (x, z), or null when not walkable/invalid. */
  getPathElevation(x: number, z: number): number | null;
  /** Derived ground path elevation LEVEL for an in-bounds integer tile, or null. */
  getGroundPathElevation(x: number, z: number): number | null;

  /** True iff a path node may be placed at (x, z, elevation) under the M10 rules. */
  canPlacePathAt(x: number, z: number, elevation: number): boolean;
  /** Places a path node at explicit elevation level; true iff tile became `'path'`. */
  placePathAt(x: number, z: number, elevation: number): boolean;
  /** Whole-dollar build cost for a path node at (x, z, elevation); 0 for invalid args. */
  getPathBuildCost(x: number, z: number, elevation: number): number;

  /** In-bounds brush footprint tiles anchored at (x, z) as minimum corner (row-major). */
  getTerrainBrushTiles(x: number, z: number, size: TerrainBrushSize): readonly GridPos[];
  /** Atomically raises/lowers the brush footprint; true iff terrain changed. */
  applyTerrainBrush(x: number, z: number, size: TerrainBrushSize, mode: ToolMode): boolean;
}

// -----------------------------------------------------------------------------
// ELEVATED PATHFINDING CONTRACT (T10.1 Pathfinder.ts)
// -----------------------------------------------------------------------------
//
// Exact module exports of `src/core/guests/Pathfinder.ts` from T10.1 onward:
//   export function findPath(map: ParkMap, start: GridPos, goal: GridPos): GridPos[] | null;
//   export function findNodePath(map: ElevatedPathMap, start: GridPos, goal: GridPos): PathNode[] | null;
//   export function findNodePathByKey(map: ElevatedPathMap, startKey: PathNodeKey, goalKey: PathNodeKey): PathNode[] | null;
//   export function findPathToAny(map: ParkMap, start: GridPos, goals: readonly GridPos[]): GridPos[] | null;
//   export function computeReachable(map: ParkMap, origin: GridPos): Set<number>;
//   export class Pathfinder implements PathfinderContract { constructor(map: ParkMap); }
//
// Semantics:
//   • `findPath` keeps its existing signature and deterministic A* order but
//     applies the M10 ramp-aware adjacency when the map exposes
//     `getPathElevation` (all `ElevatedPathMap` maps); on a plain M2 `ParkMap`
//     it behaves exactly as before. Returns tile coordinates including both
//     endpoints, or null when either endpoint is not walkable or unreachable.
//   • `findNodePath` returns the same route as `PathNode` records (including
//     exact `elevation` and `key` for start and goal), or null.
//   • `findNodePathByKey` resolves both keys via `getPathNodeByKey` (canonical
//     `PathNodeKey`; entrance key resolves to the entrance node) and returns
//     the `PathNode[]` route or null when unknown/unreachable.
//   • `findPathToAny` returns the route with the fewest tiles (ties broken by
//     the order of `goals`, existing M2 rule) using ramp-aware adjacency.
//   • `computeReachable` returns row-major tile indices reachable from
//     `origin` via ramp-aware 4-neighbour edges (includes origin when
//     walkable). `Pathfinder.reachableFrom` and `.isConnected` wrap it.
//   • Determinism: fixed N, E, S, W expansion; priority ties by lower f, lower
//     h, then lower row-major tile index; no randomness/clock. Legacy flat
//     maps return byte-identical results to M2 (`Δ = 0` or `±1` edge only).
export interface PathfinderContract {
  findPath(start: GridPos, goal: GridPos): GridPos[] | null;
  findNodePath(start: GridPos, goal: GridPos): PathNode[] | null;
  findNodePathByKey(startKey: PathNodeKey, goalKey: PathNodeKey): PathNode[] | null;
  findPathToAny(start: GridPos, goals: readonly GridPos[]): GridPos[] | null;
  reachableFrom(origin: GridPos): Set<number>;
  isConnected(start: GridPos, goal: GridPos): boolean;
}

// -----------------------------------------------------------------------------
// RENDERER READ-ONLY POSITION & SELECTION VIEWS (T10.2/T10.3)
// -----------------------------------------------------------------------------
//
// Lane 2 reads elevated paths directly through `ElevatedPathMap` (structural
// detection: `typeof map.getPathNodes === 'function'`), never mutating it:
//   • for each `PathNode` returned by `getPathNodes()` in row-major order, the
//     deck centre is `(node.x + 0.5, node.elevation * ELEVATION_UNIT,
//     node.z + 0.5)`; render bridge decks/railings/support pillars for nodes
//     whose `node.elevation > (map.getGroundPathElevation(node.x, node.z) ??
//     node.elevation)`. Ground-level nodes (including the entrance node) keep
//     the existing M2 curb/path rendering. Support pillars drop from the deck
//     down to the bilinear terrain height under the tile centre.
//   • `TerrainToolView` is the read-only live selection view Lane 3 implements
//     and passes to `SceneManager` as the OPTIONAL 9th constructor argument
//     `terrainTools?: TerrainToolView` (after `theme?: ThemePaletteView`).
//     `SceneManager`/`ParkPropsMesh` read it per frame (no mutation) to draw
//     the multi-tile selection highlight cursor over
//     `map.getTerrainBrushTiles(hover.x, hover.z, view.brushSize)` for the
//     terrain `'raise'`/`'lower'` tools, and may preview the selected path
//     elevation from `view.pathElevation` for the `'path'` tool. All old
//     1–8 argument `SceneManager` constructions remain valid (no view → no
//     cursor, exact M9 rendering).
//   • Path placement (app loop): check `map.canPlacePathAt(x, z, elevation)`
//     and `economy.canAfford(map.getPathBuildCost(x, z, elevation))`, then
//     call `map.placePathAt(x, z, elevation)` and spend the exact cost only on
//     success. Terrain placement: `map.applyTerrainBrush(x, z, size, mode)`
//     and spend `TERRAIN_EDIT_COST` once only on success.
//   • `DioramaCamera.zoom(delta)` keeps its signature and damping; T10.2
//     normalizes trackpad/pinch deltas internally (no shared type change).

/** Read-only live terrain-tool selection view for Lane 2's cursor/preview. */
export interface TerrainToolView {
  /** Active terrain brush footprint size (1, 2 or 3). */
  readonly brushSize: TerrainBrushSize;
  /** Target path-node elevation LEVEL for the path tool (integer 0..MAX_PATH_ELEVATION). */
  readonly pathElevation: number;
  /** Currently selected HUD/app tool (cursor shown only for raise/lower/path). */
  readonly toolMode: ExpansionBuildToolMode;
  /**
   * Tile currently under the pointer (the brush footprint anchor/minimum
   * corner for raise/lower), or null when not hovering the diorama.
   */
  getHoverTile(): TileCoord | null;
}

// -----------------------------------------------------------------------------
// DETERMINISTIC TRACK TELEMETRY (T10.1 CoasterPhysics.ts -> T10.3 RideInspector)
// -----------------------------------------------------------------------------

/**
 * One deterministic speed/elevation telemetry point for a coaster run.
 * `elevation` is WORLD Y in diorama units (same coordinate as
 * `TrackSample.position.y` and `TrackNode.y`, NOT an elevation level; divide
 * by `ELEVATION_UNIT` for levels). `speedKmh` is `speed * 3.6` (m/s → km/h).
 * `verticalG` is rider normal acceleration in g units:
 *   `cos(slopeAngle) + speed^2 * verticalCurvature / GRAVITY`
 * (the existing physics `normalAcceleration / GRAVITY`; negative during
 * airtime over a crest, > 1 in a valley). All values are finite numbers.
 */
export interface TrackTelemetrySample {
  /**
   * Cumulative lead-car arc-length distance travelled since dispatch in world
   * units (monotonically non-decreasing; first sample is 0; a completed lap
   * ends at <= `coaster.path.length`); it is NOT wrapped back to 0.
   */
  readonly distance: number;
  /** Rail-top centreline world Y at the sample (`TrackSample.position.y`), world units (not levels). */
  readonly elevation: number;
  /** Lead-car speed in km/h (`speed * 3.6`). */
  readonly speedKmh: number;
  /** Rider vertical acceleration in g: cos(slopeAngle) + speed² * verticalCurvature / GRAVITY. */
  readonly verticalG: number;
}

/** Deterministic telemetry sampling interval in simulated seconds (0.25 s). */
export const TELEMETRY_SAMPLE_INTERVAL_SECONDS = 0.25;

/** Maximum simulated seconds covered by telemetry (== RATINGS_SIM_MAX_SECONDS = 120 s). */
export const TELEMETRY_MAX_SECONDS = RATINGS_SIM_MAX_SECONDS;

/** Hard upper bound on returned telemetry samples (512; a full 120 s run yields <= 483). */
export const TELEMETRY_MAX_SAMPLES = 512;

/**
 * Deterministic pure telemetry export of `src/core/coaster/CoasterPhysics.ts`
 * (T10.1); exact signature:
 *
 *   export function sampleTrackTelemetry(coaster: Coaster): readonly TrackTelemetrySample[];
 *
 * Semantics (locked):
 *   • Pure and read-only: never mutates `coaster`, any manager or global
 *     physics; no wall-clock time, no PRNG, independent of render cadence.
 *     Same `coaster` → identical samples every call. Returns a fresh frozen
 *     read-only array of frozen samples (`[]` if the path length is not
 *     positive / invalid coaster).
 *   • Runs the EXACT same deterministic fixed-step 1D physics stepper used by
 *     `calibrateRatings` (PHYSICS_DT = 0.016 s, dispatched start: cumulative
 *     distance 0, speed STATION_LAUNCH_SPEED) until completed, stalled, or
 *     TELEMETRY_MAX_SECONDS; one lap maximum. It does not drive `CoasterPhysics`.
 *   • Deterministic times/range: sample 0 at t = 0 from the dispatch state;
 *     after each fixed step, append a sample the first time simulated time
 *     reaches each successive sample boundary `k * TELEMETRY_SAMPLE_INTERVAL_SECONDS`
 *     (k = 1, 2, ...; at most one sample per boundary and per tick); when the
 *     run ends, if the terminal state's time is later than the last appended
 *     sample, append one final terminal sample (so completed/stalled speed 0 is
 *     represented). Stop before exceeding TELEMETRY_MAX_SAMPLES.
 *   • Each sample is derived from the state's cumulative travelled distance,
 *     its wrapped path sample (for elevation/slopes) and speed:
 *     `distance` = cumulative distance, `elevation` = path sample
 *     `position.y`, `speedKmh` = speed * 3.6, `verticalG` =
 *     `cos(slopeAngle) + speed^2 * verticalCurvature / GRAVITY`.
 *   • Deterministic ranges: `distance` finite monotonic in [0, path.length];
 *     `elevation` within the sample path's world-Y range (loop apex included);
 *     `speedKmh >= 0`; `verticalG` finite (may be negative during airtime).
 *   • T10.3 RideInspector calls this on `view.coaster` when non-null and graphs
 *     `speedKmh` and `elevation` against `distance` (pure SVG).
 */

// -----------------------------------------------------------------------------
// GUEST INSPECTION SNAPSHOT & ACTUAL-TRANSACTION CASH (T10.1/T10.3)
// -----------------------------------------------------------------------------

/** Ledger charge categories attributable to one guest (positive whole-dollar credits only). */
export type GuestPaymentKind = 'admission' | 'ride-ticket' | 'stall-sale';

/** Canonical guest payment kinds. */
export const GUEST_PAYMENT_KINDS: readonly GuestPaymentKind[] = [
  'admission',
  'ride-ticket',
  'stall-sale',
];

/**
 * Immutable read-only snapshot for individual guest inspection (T10.3 Guest
 * Inspector card). Produced fresh per call by
 * `InspectableGuestManager.getGuestSnapshot(id)`; mutating it can never affect
 * `GuestManager` state.
 *
 * `cash` is the **whole-dollar cash this guest has actually paid into the
 * park**, sourced ONLY from committed ledger transactions attributable to this
 * guest (never a fabricated/random wallet, never estimated, never derived from
 * a non-transaction event):
 *   • admission: the positive whole-dollar amount actually credited via
 *     `FinanceManager.collectAdmissionFee` (or the fallback `'admission'`
 *     `economy.earn` when no collector exists) when the guest spawned;
 *     `$0` when free entry / zero fee / no finance binding (no transaction);
 *   • stall sale: the positive actual sale price credited with
 *     `economy.earn(price, 'stall-sale', ...)` when the guest completed a
 *     stall service (marketing `shopPriceMultiplier` applied; `$0` when the
 *     effective price is 0 and no ledger entry is appended);
 *   • ride ticket: the positive actual fare credited with
 *     `economy.earn(amount, 'ride-ticket', ...)` when the guest successfully
 *     boarded (coaster RIDE_TICKET_PRICE = $10, flat ride actual
 *     `ticketPrice`); $0 when not boarded / released without fare.
 *   `cash` starts at 0 when the guest spawns and only increments when the
 *   corresponding positive ledger transaction actually succeeds (recorded
 *   exactly once per credit). It never decrements (refunds/aborted riders do
 *   not refund fares in M4–M9) and is not persisted across save/load because
 *   guests are transient (M7 reset policy).
 *
 * `thoughts` lists that guest's retained thoughts from the bounded global
 * thought log (`GuestThought.guestId === id`), oldest → newest; at most
 * GUEST_THOUGHT_LOG_MAX (64) entries and always a fresh frozen array.
 */
export interface GuestSnapshot {
  /** 1-based guest creation id. */
  readonly id: number;
  /** Current behavioural state (existing closed GuestState union). */
  readonly state: GuestState;
  /** Fresh frozen continuous world-space position (world units; y = tile elevation * ELEVATION_UNIT). */
  readonly position: WorldPoint;
  /** Fresh frozen integer tile the guest occupies / stands on. */
  readonly tile: GridPos;
  /** Facing/travel direction (BuildRotation, 0/90/180/270). */
  readonly heading: BuildRotation;
  /** Fresh frozen guest needs, each in [0, 1]. */
  readonly needs: GuestNeeds;
  /** Whole-dollar cash actually paid by this guest via committed transactions (see above). */
  readonly cash: number;
  /** Target stall id while 'to-stall'/'using-stall', otherwise null. */
  readonly targetStallId: number | null;
  /** Coaster id the guest is targeting/riding, otherwise null. */
  readonly targetRideId: number | null;
  /** Flat-ride id the guest is targeting/riding, otherwise null. */
  readonly targetFlatRideId: number | null;
  /** Bench scenery id the guest is targeting/resting on, otherwise null. */
  readonly targetSceneryId: number | null;
  /** 0-based FIFO queue position while 'in-queue', otherwise null. */
  readonly queuePosition: number | null;
  /** Boarding/riding batch id while staging/riding, otherwise null. */
  readonly boardingBatchId: number | null;
  /** 0-based slot inside the boarding batch (0..5), otherwise null. */
  readonly boardingSlot: number | null;
  /** Completed coaster + flat-ride cycles for this guest. */
  readonly ridesCompleted: number;
  /** Completed flat-ride cycles for this guest. */
  readonly flatRidesCompleted: number;
  /** Deterministic ride affinity (id % 3 mapping). */
  readonly rideAffinity: RideAffinity;
  /** Retained thoughts of this guest in chronological order (oldest → newest, max 64). */
  readonly thoughts: readonly GuestThought[];
}

/**
 * Additive M10 guest-manager contract implemented by the concrete
 * `GuestManager` class from T10.1 (`export class GuestManager implements
 * InspectableGuestManager`). Construction and `reset(options?)` signatures are
 * unchanged; existing `Guest`, `GuestView` and `GuestManager` shapes are NOT
 * widened.
 *
 *   • `getGuestSnapshot(id)` returns a fresh frozen `GuestSnapshot` for an
 *     active guest, or `null` for unknown/invalid/exited ids (no mutation).
 *   • `getGuestSnapshots()` returns fresh frozen snapshots of every active
 *     guest in creation/array order (no mutation).
 *   • `recordGuestPayment(guestId, kind, amount)` is the ONLY accounting hook
 *     for guest cash. It returns true iff `guestId` is an active guest, `kind`
 *     is one of GUEST_PAYMENT_KINDS and `amount` is a positive finite whole-
 *     dollar integer; it adds `amount` to that guest's `cash` and returns
 *     true, otherwise false with zero mutation. It NEVER touches the economy/
 *     ledger, needs, state or PRNG. Core callers invoke it exactly once
 *     immediately after the corresponding actual positive ledger credit:
 *       - GuestManager itself after admission credit (using the amount
 *         actually credited) and after a positive stall sale credit;
 *       - CoasterOperations after `economy.earn(RIDE_TICKET_PRICE,
 *         'ride-ticket', RIDE_TICKET_LABEL)` for each successfully boarded
 *         guest (`recordGuestPayment(guestId, 'ride-ticket',
 *         RIDE_TICKET_PRICE)`);
 *       - FlatRideManager after `economy.earn(record.ticketPrice,
 *         'ride-ticket', FLAT_RIDE_TICKET_LABEL)` for each successfully
 *         boarded guest (`recordGuestPayment(guestId, 'ride-ticket',
 *         record.ticketPrice)`), when the bound guest manager exposes it.
 *     Without those credits (free entry, zero price, unboarded/released
 *     guests, aborted riders) nothing is recorded. Existing M2–M9 PRNG streams,
 *     behavior and ledger entries stay bit-identical.
 *   • `reset()` clears active guests and therefore their cash records (new
 *     guests start at 0); bindings (`bindMarketing`/`bindFinance`) survive
 *     reset as before; thoughts/litter resets stay unchanged.
 */
export interface InspectableGuestManager extends MarketingGuestManager {
  /** Fresh frozen snapshot for one active guest, or null unknown/exited/invalid. */
  getGuestSnapshot(id: number): GuestSnapshot | null;
  /** Fresh frozen snapshots of all active guests in creation order. */
  getGuestSnapshots(): readonly GuestSnapshot[];
  /**
   * Accounts one guest's actual positive ledger payment; true iff recorded.
   * Pure guest accounting only (never mutates the economy/ledger).
   */
  recordGuestPayment(guestId: number, kind: GuestPaymentKind, amount: number): boolean;
}
