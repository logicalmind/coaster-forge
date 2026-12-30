/**
 * CoasterForge — WorldMap (Milestone 1, T1.1)
 * =============================================================================
 * Deterministic 32 × 32 terrain store backed by a shared 33 × 33 corner
 * lattice (see `src/core/types.ts` for the authoritative contract).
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
 */
import {
  CORNER_LATTICE_SIZE,
  ELEVATION_UNIT,
  GRID_SIZE,
  MAX_ELEVATION,
  MIN_ELEVATION,
  TILE_SIZE,
  WATER_LEVEL,
  type Tile,
  type TileCoord,
  type ToolMode,
  type WorldPoint,
  type WorldMap as WorldMapContract,
} from '../types.ts';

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
 * Deterministic terrain + edit API for the 32 × 32 diorama.
 *
 * Implements the `WorldMap` contract declared in `src/core/types.ts`.
 */
export class WorldMap implements WorldMapContract {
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

  /** Monotonic revision counter, bumped once per successful terrain edit. */
  private rev = 0;

  constructor() {
    this.seedTerrain();
    this.buildTiles();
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
   * Builds the cached tile views for the seeded lattice and assigns the
   * initial surface materials:
   *  - 'water' when ANY corner of the tile sits below WATER_LEVEL (i.e. the
   *    tile contains submerged terrain). A flat water-surface quad at
   *    WATER_LEVEL_Y over each such tile is therefore seamless: terrain above
   *    the water level simply pokes through it, and no dry tile ever dips
   *    below the water surface outside the water coverage;
   *  - 'sand'  for dry tiles in the 8-neighbourhood of a water tile (shore);
   *  - 'grass' everywhere else.
   *
   * Occupancy starts as 'empty' for every tile.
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

    // Pass 1: water tiles (at least one corner below the water surface level).
    const waterMask = new Array<boolean>(TILE_COUNT).fill(false);
    for (let i = 0; i < TILE_COUNT; i++) {
      const tile = this.tiles[i];
      const c = tile.corners;
      const lowestCorner = Math.min(c[0], c[1], c[2], c[3]);
      if (lowestCorner < WATER_LEVEL) {
        tile.surface = 'water';
        waterMask[i] = true;
      }
    }

    // Pass 2: sand shoreline ring around the water.
    for (let z = 0; z < GRID_SIZE; z++) {
      for (let x = 0; x < GRID_SIZE; x++) {
        const index = z * GRID_SIZE + x;
        if (waterMask[index]) continue;
        if (this.touchesWater(x, z, waterMask)) {
          this.tiles[index].surface = 'sand';
        }
      }
    }
  }

  /** True when any of the 8 neighbouring tiles of (x, z) is flagged as water. */
  private touchesWater(x: number, z: number, waterMask: readonly boolean[]): boolean {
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
    if (seeds.length === 0) return false;

    // 1. Validate every seed up front (atomic all-or-nothing semantics).
    for (const [cx, cz] of seeds) {
      if (!this.isCornerInBounds(cx, cz)) return false;
      const next = this.heights[cz * LATTICE + cx] + delta;
      if (next < MIN_ELEVATION || next > MAX_ELEVATION) return false;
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

    // 3. Collect the changed lattice points; report a no-op as `false`.
    const changed: number[] = [];
    for (let i = 0; i < work.length; i++) {
      if (work[i] !== this.heights[i]) changed.push(i);
    }
    if (changed.length === 0) return false;

    // 4. Commit atomically, mirror into tile views, bump the revision once.
    this.heights.set(work);
    for (const index of changed) {
      const cx = index % LATTICE;
      const cz = (index - cx) / LATTICE;
      this.syncTileCorner(cx, cz, work[index]);
    }
    this.rev += 1;
    return true;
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
