/**
 * CoasterForge — WorldMap & EconomyManager unit tests (T1.1; M2 T2.1 updates)
 * =============================================================================
 * Covers the WorldMap terrain grid (32 × 32 tiles, 33 × 33 shared corner
 * lattice, 0..12 elevation clamp, MAX_SLOPE_DELTA = 1 propagation, seeded
 * deterministic water basin), the Milestone 2 ParkMap contract (park entrance
 * at (16, 0), paths, stalls/rotations, waterline surface reclassification and
 * occupied-corner protection), and the EconomyManager cash ledger ($10,000
 * starting cash, whole-dollar transactions, terrain-edit charging flow).
 *
 * Pure Vitest: no DOM, no Three.js.
 */
import { describe, expect, it } from 'vitest';
import {
  CORNER_LATTICE_SIZE,
  ELEVATION_UNIT,
  GRID_SIZE,
  MAX_ELEVATION,
  MAX_SLOPE_DELTA,
  MIN_ELEVATION,
  PARK_ENTRANCE,
  STARTING_CASH,
  TERRAIN_EDIT_COST,
  WATER_LEVEL,
  type BuildRotation,
  type SurfaceType,
  type Tile,
  type Transaction,
} from '../src/core/types.ts';
import { WorldMap } from '../src/core/grid/WorldMap.ts';
import { EconomyManager } from '../src/core/economy/EconomyManager.ts';

// -----------------------------------------------------------------------------
// Shared helpers
// -----------------------------------------------------------------------------

/** Full sweep: every corner height integer in [0, 12] and every adjacent Δ <= 1. */
function findInvariantViolations(map: WorldMap): string[] {
  const violations: string[] = [];
  const size = CORNER_LATTICE_SIZE;
  const heights = map.getCornerHeights();
  if (heights.length !== size * size) {
    violations.push(`lattice length ${heights.length} !== ${size * size}`);
    return violations;
  }
  for (let cz = 0; cz < size; cz++) {
    for (let cx = 0; cx < size; cx++) {
      const h = heights[cz * size + cx];
      if (!Number.isInteger(h)) violations.push(`(${cx},${cz}) non-integer height ${h}`);
      if (h < MIN_ELEVATION || h > MAX_ELEVATION) {
        violations.push(`(${cx},${cz}) height ${h} outside [${MIN_ELEVATION}, ${MAX_ELEVATION}]`);
      }
      if (cx + 1 < size) {
        const delta = Math.abs(h - heights[cz * size + cx + 1]);
        if (delta > MAX_SLOPE_DELTA) {
          violations.push(`X slope (${cx},${cz})→(${cx + 1},${cz}) delta ${delta}`);
        }
      }
      if (cz + 1 < size) {
        const delta = Math.abs(h - heights[(cz + 1) * size + cx]);
        if (delta > MAX_SLOPE_DELTA) {
          violations.push(`Z slope (${cx},${cz})→(${cx},${cz + 1}) delta ${delta}`);
        }
      }
    }
  }
  return violations;
}

/** Every tile's cached `corners` tuple must mirror the shared corner lattice. */
function findTileLatticeMismatches(map: WorldMap): string[] {
  const mismatches: string[] = [];
  const latticeCoords: ReadonlyArray<readonly [number, number]> = [
    [0, 0], // NW
    [1, 0], // NE
    [1, 1], // SE
    [0, 1], // SW
  ];
  for (let z = 0; z < map.height; z++) {
    for (let x = 0; x < map.width; x++) {
      const tile = map.getTile(x, z);
      if (tile === null) {
        mismatches.push(`missing tile (${x},${z})`);
        continue;
      }
      for (let k = 0; k < 4; k++) {
        const [ox, oz] = latticeCoords[k];
        const lattice = map.getCornerHeight(x + ox, z + oz);
        if (tile.corners[k] !== lattice) {
          mismatches.push(`tile (${x},${z}) corner ${k} = ${tile.corners[k]} !== lattice ${lattice}`);
        }
      }
    }
  }
  return mismatches;
}

function tileMean(tile: Tile): number {
  const c = tile.corners;
  return (c[0] + c[1] + c[2] + c[3]) / 4;
}

function collectSurfaces(map: WorldMap): SurfaceType[] {
  return map.getTiles().map((t) => t.surface);
}

function collectWaterTiles(map: WorldMap): Tile[] {
  return map.getTiles().filter((t) => t.surface === 'water');
}

/**
 * Independent check of the M2 waterline surface rule for every unoccupied
 * tile: water if any corner < WATER_LEVEL, sand if any 8-neighbour is water,
 * else grass.
 */
function findSurfaceMismatches(map: WorldMap): string[] {
  const mismatches: string[] = [];
  const tiles = map.getTiles();
  const size = map.width;
  const waterMask = tiles.map((tile) => Math.min(...tile.corners) < WATER_LEVEL);

  for (let z = 0; z < map.height; z++) {
    for (let x = 0; x < size; x++) {
      const index = z * size + x;
      const tile = tiles[index];
      if (tile.occupancy !== 'empty') continue;

      let expected: SurfaceType = 'grass';
      if (waterMask[index]) {
        expected = 'water';
      } else {
        let nearWater = false;
        for (let dz = -1; dz <= 1 && !nearWater; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dz === 0) continue;
            const nx = x + dx;
            const nz = z + dz;
            if (nx < 0 || nx >= size || nz < 0 || nz >= map.height) continue;
            if (waterMask[nz * size + nx]) {
              nearWater = true;
              break;
            }
          }
        }
        expected = nearWater ? 'sand' : 'grass';
      }
      if (tile.surface !== expected) {
        mismatches.push(`tile (${x},${z}) surface ${tile.surface} !== ${expected}`);
      }
    }
  }
  return mismatches;
}

/** Builds a connected path column from the entrance down to z = maxZ. */
function connectPathColumn(map: WorldMap, maxZ: number): void {
  for (let z = 1; z <= maxZ; z++) {
    expect(map.placePath(PARK_ENTRANCE.x, z)).toBe(true);
  }
}

/** Small deterministic 32-bit LCG so the stress test is reproducible. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

const ALLOWED_SURFACES: readonly SurfaceType[] = ['grass', 'dirt', 'water', 'sand'];

// -----------------------------------------------------------------------------
// WorldMap — grid shape, bounds & reads
// -----------------------------------------------------------------------------

describe('WorldMap — grid shape and reads', () => {
  it('exposes a 32 × 32 grid with revision 0 and 1024 tiles in row-major order', () => {
    const map = new WorldMap();
    expect(map.width).toBe(GRID_SIZE);
    expect(map.height).toBe(GRID_SIZE);
    expect(map.width).toBe(32);
    expect(map.height).toBe(32);
    expect(map.revision).toBe(0);

    const tiles = map.getTiles();
    expect(tiles.length).toBe(32 * 32);
    for (let z = 0; z < 32; z++) {
      for (let x = 0; x < 32; x++) {
        const tile = tiles[z * 32 + x];
        expect(tile.x).toBe(x);
        expect(tile.z).toBe(z);
      }
    }
  });

  it('validates tile bounds for integers only', () => {
    const map = new WorldMap();
    expect(map.isInBounds(0, 0)).toBe(true);
    expect(map.isInBounds(31, 31)).toBe(true);
    expect(map.isInBounds(15, 7)).toBe(true);
    expect(map.isInBounds(-1, 0)).toBe(false);
    expect(map.isInBounds(0, -1)).toBe(false);
    expect(map.isInBounds(32, 0)).toBe(false);
    expect(map.isInBounds(0, 32)).toBe(false);
    expect(map.isInBounds(1.5, 2)).toBe(false);
    expect(map.isInBounds(Number.NaN, 0)).toBe(false);

    expect(map.getTile(-1, 0)).toBeNull();
    expect(map.getTile(32, 31)).toBeNull();
    expect(map.getTile(0.5, 0)).toBeNull();
    expect(map.getTileElevation(-1, -1)).toBeNull();
    expect(map.getTileElevation(32, 32)).toBeNull();
  });

  it('reads the 33 × 33 corner lattice and rejects out-of-bounds corners', () => {
    const map = new WorldMap();
    expect(map.getCornerHeight(0, 0)).not.toBeNull();
    expect(map.getCornerHeight(32, 32)).not.toBeNull();
    expect(map.getCornerHeight(-1, 0)).toBeNull();
    expect(map.getCornerHeight(0, -1)).toBeNull();
    expect(map.getCornerHeight(33, 0)).toBeNull();
    expect(map.getCornerHeight(0, 33)).toBeNull();
    expect(map.getCornerHeight(1.5, 0)).toBeNull();

    const heights = map.getCornerHeights();
    expect(heights.length).toBe(CORNER_LATTICE_SIZE * CORNER_LATTICE_SIZE);
    expect(heights.length).toBe(33 * 33);
    for (let cz = 0; cz < 33; cz++) {
      for (let cx = 0; cx < 33; cx++) {
        expect(heights[cz * 33 + cx]).toBe(map.getCornerHeight(cx, cz));
      }
    }
  });

  it('returns an independent snapshot from getCornerHeights', () => {
    const map = new WorldMap();
    const before = map.getCornerHeights();
    const snapshot = map.getCornerHeights() as number[];
    snapshot[0] = 99;
    expect(map.getCornerHeight(0, 0)).toBe(before[0]);
    expect(map.getCornerHeights()).toEqual(before);
  });

  it('computes tile elevation as the mean of the four shared corners', () => {
    const map = new WorldMap();
    for (const [x, z] of [
      [0, 0],
      [16, 16],
      [10, 10],
      [31, 31],
    ] as const) {
      const tile = map.getTile(x, z)!;
      expect(map.getTileElevation(x, z)).toBe(tileMean(tile));
    }
    // Away from the basin the seeded grassland is flat at level 3.
    expect(map.getTileElevation(16, 16)).toBe(3);
    expect(map.getTileElevation(0, 0)).toBe(3);
  });
});

// -----------------------------------------------------------------------------
// WorldMap — deterministic seed, water basin and lattice invariants
// -----------------------------------------------------------------------------

describe('WorldMap — deterministic seed and basin', () => {
  it('satisfies the height and slope invariants on construction', () => {
    const map = new WorldMap();
    expect(findInvariantViolations(map)).toEqual([]);
    expect(findTileLatticeMismatches(map)).toEqual([]);
  });

  it('seeds a small visible water basin while keeping the centre tile dry', () => {
    const map = new WorldMap();
    const waterTiles = collectWaterTiles(map);

    // A visible basin exists, but it stays a small local feature.
    expect(waterTiles.length).toBeGreaterThanOrEqual(5);
    expect(waterTiles.length).toBeLessThanOrEqual(64);

    // Every water tile contains terrain below the water surface level (2).
    for (const tile of waterTiles) {
      expect(Math.min(...tile.corners)).toBeLessThan(WATER_LEVEL);
      expect(tile.surface).toBe('water');
    }

    // The basin has a genuine submerged core whose mean elevation is below the
    // water surface (so the flat water surface visibly covers it).
    const submergedCore = waterTiles.filter((t) => tileMean(t) < WATER_LEVEL);
    expect(submergedCore.length).toBeGreaterThanOrEqual(4);

    // The basin has a sand shoreline ring, and no dry tile dips below the water
    // surface outside the water coverage (no gaps at the water edge).
    const sandTiles = map.getTiles().filter((t) => t.surface === 'sand');
    expect(sandTiles.length).toBeGreaterThan(0);
    for (const tile of map.getTiles()) {
      if (tile.surface !== 'water') {
        expect(Math.min(...tile.corners)).toBeGreaterThanOrEqual(WATER_LEVEL);
      }
    }

    // Deepest basin floor reaches elevation 0, i.e. two levels below the water
    // surface at level 2.
    const lowestWater = Math.min(...waterTiles.flatMap((t) => [...t.corners]));
    expect(lowestWater).toBe(MIN_ELEVATION);

    // Centre tile (16, 16) is dry grassland at base level 3.
    const center = map.getTile(16, 16)!;
    expect(center.surface).not.toBe('water');
    expect(center.surface).toBe('grass');
    expect(map.getTileElevation(16, 16)).toBeGreaterThanOrEqual(WATER_LEVEL);
    expect(map.getTileElevation(16, 16)).toBe(3);

    // Only legal surfaces are seeded; every tile is empty except the fixed
    // north-edge park entrance at (16, 0).
    for (const tile of map.getTiles()) {
      expect(ALLOWED_SURFACES).toContain(tile.surface);
      if (tile.x === PARK_ENTRANCE.x && tile.z === PARK_ENTRANCE.z) {
        expect(tile.occupancy).toBe('entrance');
      } else {
        expect(tile.occupancy).toBe('empty');
      }
    }
  });

  it('is deterministic: two fresh maps are identical', () => {
    const a = new WorldMap();
    const b = new WorldMap();
    expect(a.getCornerHeights()).toEqual(b.getCornerHeights());
    expect(collectSurfaces(a)).toEqual(collectSurfaces(b));
    expect(a.getTiles().map((t) => t.corners)).toEqual(b.getTiles().map((t) => t.corners));
    expect(a.revision).toBe(0);
    expect(b.revision).toBe(0);
  });
});

// -----------------------------------------------------------------------------
// WorldMap — coordinate conversions
// -----------------------------------------------------------------------------

describe('WorldMap — coordinate conversions', () => {
  it('tileToWorld returns the tile centre at the mean elevation height', () => {
    const map = new WorldMap();
    expect(map.tileToWorld(0, 0)).toEqual({ x: 0.5, y: 3 * ELEVATION_UNIT, z: 0.5 });
    expect(map.tileToWorld(16, 16)).toEqual({ x: 16.5, y: 1.5, z: 16.5 });
    // Explicit elevation overrides the computed mean.
    expect(map.tileToWorld(10, 10, 5)).toEqual({ x: 10.5, y: 5 * ELEVATION_UNIT, z: 10.5 });
    // Out-of-bounds tiles clamp to the nearest in-bounds tile.
    expect(map.tileToWorld(-5, 40)).toEqual({
      x: 0.5,
      y: map.getTileElevation(0, 31)! * ELEVATION_UNIT,
      z: 31.5,
    });
    expect(map.tileToWorld(99, -0.25)).toEqual({
      x: 31.5,
      y: map.getTileElevation(31, 0)! * ELEVATION_UNIT,
      z: 0.5,
    });
  });

  it('cornerToWorld returns the lattice point at its elevation height', () => {
    const map = new WorldMap();
    expect(map.cornerToWorld(0, 0)).toEqual({ x: 0, y: 3 * ELEVATION_UNIT, z: 0 });
    // The seeded basin centre lattice point is the deepest (level 0 → y = 0).
    expect(map.cornerToWorld(22, 22)).toEqual({ x: 22, y: 0, z: 22 });
    expect(map.cornerToWorld(5, 6, 4)).toEqual({ x: 5, y: 4 * ELEVATION_UNIT, z: 6 });
    // Out-of-bounds lattice points clamp to [0, 32].
    expect(map.cornerToWorld(999, -3).x).toBe(32);
    expect(map.cornerToWorld(999, -3).z).toBe(0);
    expect(map.cornerToWorld(999, -3).y).toBe(3 * ELEVATION_UNIT);
  });

  it('worldToTile floors world coordinates and rejects points off the map', () => {
    const map = new WorldMap();
    expect(map.worldToTile(0, 0)).toEqual({ x: 0, z: 0 });
    expect(map.worldToTile(0.2, 0.2)).toEqual({ x: 0, z: 0 });
    expect(map.worldToTile(31.999, 31.999)).toEqual({ x: 31, z: 31 });
    expect(map.worldToTile(16.5, 7.25)).toEqual({ x: 16, z: 7 });
    expect(map.worldToTile(-0.001, 5)).toBeNull();
    expect(map.worldToTile(5, -0.001)).toBeNull();
    expect(map.worldToTile(32, 5)).toBeNull();
    expect(map.worldToTile(5, 32)).toBeNull();
    expect(map.worldToTile(Number.NaN, 5)).toBeNull();
  });

  it('worldYToElevation converts world height to elevation levels', () => {
    const map = new WorldMap();
    expect(map.worldYToElevation(1.0)).toBeCloseTo(2, 12);
    expect(map.worldYToElevation(0)).toBe(0);
    expect(map.worldYToElevation(0.5)).toBeCloseTo(1, 12);
    expect(map.worldYToElevation(2)).toBeCloseTo(4, 12);
    expect(map.worldYToElevation(0.25)).toBeCloseTo(0.5, 12);
    expect(map.worldYToElevation(-0.5)).toBeCloseTo(-1, 12);
  });
});

// -----------------------------------------------------------------------------
// WorldMap — edits, clamping and slope propagation
// -----------------------------------------------------------------------------

describe('WorldMap — raise/lower semantics', () => {
  it('raiseCorner lifts the target and bumps revision; flat neighbours stay put', () => {
    const map = new WorldMap();
    expect(map.getCornerHeight(4, 4)).toBe(3);

    expect(map.raiseCorner(4, 4)).toBe(true);
    expect(map.revision).toBe(1);
    expect(map.getCornerHeight(4, 4)).toBe(4);
    // Adjacent corners at 3 are within MAX_SLOPE_DELTA of 4 → untouched.
    expect(map.getCornerHeight(5, 4)).toBe(3);
    expect(map.getCornerHeight(3, 4)).toBe(3);
    expect(map.getCornerHeight(4, 5)).toBe(3);
    expect(map.getCornerHeight(4, 3)).toBe(3);
    expect(findInvariantViolations(map)).toEqual([]);

    // Second raise makes the neighbours too low → they are lifted to 4.
    expect(map.raiseCorner(4, 4)).toBe(true);
    expect(map.revision).toBe(2);
    expect(map.getCornerHeight(4, 4)).toBe(5);
    expect(map.getCornerHeight(5, 4)).toBe(4);
    expect(map.getCornerHeight(3, 4)).toBe(4);
    expect(map.getCornerHeight(4, 5)).toBe(4);
    expect(map.getCornerHeight(4, 3)).toBe(4);
    // Manhattan distance 2 from the peak: required >= 3 → stays at 3.
    expect(map.getCornerHeight(5, 5)).toBe(3);
    expect(map.getCornerHeight(6, 4)).toBe(3);
    expect(findInvariantViolations(map)).toEqual([]);
    expect(findTileLatticeMismatches(map)).toEqual([]);
  });

  it('lowerCorner drops the target and propagates to higher neighbours', () => {
    const map = new WorldMap();
    expect(map.lowerCorner(4, 4)).toBe(true);
    expect(map.revision).toBe(1);
    expect(map.getCornerHeight(4, 4)).toBe(2);
    // Neighbours at 3 are exactly within MAX_SLOPE_DELTA → untouched.
    expect(map.getCornerHeight(5, 4)).toBe(3);
    expect(findInvariantViolations(map)).toEqual([]);

    expect(map.lowerCorner(4, 4)).toBe(true);
    expect(map.revision).toBe(2);
    expect(map.getCornerHeight(4, 4)).toBe(1);
    expect(map.getCornerHeight(5, 4)).toBe(2);
    expect(map.getCornerHeight(3, 4)).toBe(2);
    expect(map.getCornerHeight(4, 5)).toBe(2);
    expect(map.getCornerHeight(4, 3)).toBe(2);
    // Diagonal at level 3 is still within 1 of the lowered neighbours at 2.
    expect(map.getCornerHeight(5, 5)).toBe(3);
    expect(findInvariantViolations(map)).toEqual([]);
    expect(findTileLatticeMismatches(map)).toEqual([]);
  });

  it('raiseTile raises all four corners once and mirrors shared corners into neighbour tiles', () => {
    const map = new WorldMap();
    expect(map.getTileElevation(10, 10)).toBe(3);

    expect(map.raiseTile(10, 10)).toBe(true);
    expect(map.revision).toBe(1);

    // All four corners moved from 3 to 4.
    const tile = map.getTile(10, 10)!;
    expect([...tile.corners]).toEqual([4, 4, 4, 4]);
    expect(map.getCornerHeight(10, 10)).toBe(4); // NW
    expect(map.getCornerHeight(11, 10)).toBe(4); // NE
    expect(map.getCornerHeight(11, 11)).toBe(4); // SE
    expect(map.getCornerHeight(10, 11)).toBe(4); // SW
    // Surrounding lattice points are still at 3 (Δ = 1).
    expect(map.getCornerHeight(9, 10)).toBe(3);
    expect(map.getCornerHeight(12, 10)).toBe(3);
    expect(map.getCornerHeight(12, 12)).toBe(3);
    expect(map.getCornerHeight(10, 12)).toBe(3);

    // The shared lattice point (10, 10) is NW of (10,10), NE of (9,10),
    // SE of (9,9) and SW of (10,9) — all four cached views must agree.
    expect(map.getTile(9, 10)!.corners[1]).toBe(4);
    expect(map.getTile(9, 9)!.corners[2]).toBe(4);
    expect(map.getTile(10, 9)!.corners[3]).toBe(4);
    // Lattice point (11, 11) is NW of (11,11), NE of (10,11), SE of (10,10), SW of (11,10).
    expect(map.getTile(11, 11)!.corners[0]).toBe(4);
    expect(map.getTile(10, 11)!.corners[1]).toBe(4);
    expect(map.getTile(10, 10)!.corners[2]).toBe(4);
    expect(map.getTile(11, 10)!.corners[3]).toBe(4);

    expect(findInvariantViolations(map)).toEqual([]);
    expect(findTileLatticeMismatches(map)).toEqual([]);
  });

  it('lowerTile lowers all four corners once and keeps tile views in sync', () => {
    const map = new WorldMap();
    expect(map.lowerTile(14, 14)).toBe(true);
    expect(map.revision).toBe(1);
    expect([...map.getTile(14, 14)!.corners]).toEqual([2, 2, 2, 2]);
    expect(map.getCornerHeight(14, 14)).toBe(2);
    expect(map.getCornerHeight(15, 14)).toBe(2);
    expect(map.getCornerHeight(15, 15)).toBe(2);
    expect(map.getCornerHeight(14, 15)).toBe(2);
    // Neighbours outside the tile remain at 3 (Δ = 1).
    expect(map.getCornerHeight(13, 14)).toBe(3);
    expect(map.getCornerHeight(16, 15)).toBe(3);
    expect(findInvariantViolations(map)).toEqual([]);
    expect(findTileLatticeMismatches(map)).toEqual([]);
  });

  it('rejects edits that would exceed MAX_ELEVATION without touching the map', () => {
    const map = new WorldMap();
    // Corner (4, 4) starts at 3: nine raises take it to exactly 12.
    for (let i = 0; i < 9; i++) {
      expect(map.raiseCorner(4, 4)).toBe(true);
    }
    expect(map.getCornerHeight(4, 4)).toBe(MAX_ELEVATION);
    expect(map.revision).toBe(9);
    expect(findInvariantViolations(map)).toEqual([]);

    const heightsBefore = map.getCornerHeights();
    const revisionBefore = map.revision;

    // Raising the corner at max elevation fails atomically.
    expect(map.raiseCorner(4, 4)).toBe(false);
    expect(map.revision).toBe(revisionBefore);
    expect(map.getCornerHeights()).toEqual(heightsBefore);

    // Raising a tile that touches the max-elevation corner fails atomically too.
    expect(map.raiseTile(4, 4)).toBe(false);
    expect(map.revision).toBe(revisionBefore);
    expect(map.getCornerHeights()).toEqual(heightsBefore);

    // Raising a tile whose NE corner (4, 4) is at max also fails.
    expect(map.raiseTile(3, 4)).toBe(false);
    expect(map.revision).toBe(revisionBefore);
    expect(map.getCornerHeights()).toEqual(heightsBefore);
    expect(findInvariantViolations(map)).toEqual([]);
  });

  it('rejects edits that would go below MIN_ELEVATION without touching the map', () => {
    const map = new WorldMap();
    // Corner (28, 4) starts at 3: three lowers take it to exactly 0.
    for (let i = 0; i < 3; i++) {
      expect(map.lowerCorner(28, 4)).toBe(true);
    }
    expect(map.getCornerHeight(28, 4)).toBe(MIN_ELEVATION);
    expect(map.revision).toBe(3);
    // Lowering propagated outward: immediate neighbours sit at 1, next ring at 2.
    expect(map.getCornerHeight(29, 4)).toBe(1);
    expect(map.getCornerHeight(30, 4)).toBe(2);
    expect(map.getCornerHeight(31, 4)).toBe(3);
    expect(findInvariantViolations(map)).toEqual([]);

    const heightsBefore = map.getCornerHeights();
    expect(map.lowerCorner(28, 4)).toBe(false);
    expect(map.lowerTile(28, 4)).toBe(false);
    expect(map.revision).toBe(3);
    expect(map.getCornerHeights()).toEqual(heightsBefore);
    expect(findInvariantViolations(map)).toEqual([]);
  });

  it('returns false for out-of-bounds or non-integer edit coordinates', () => {
    const map = new WorldMap();
    expect(map.raiseTile(-1, 0)).toBe(false);
    expect(map.raiseTile(0, -1)).toBe(false);
    expect(map.raiseTile(32, 0)).toBe(false);
    expect(map.raiseTile(0, 32)).toBe(false);
    expect(map.raiseTile(1.5, 0)).toBe(false);
    expect(map.lowerTile(32, 32)).toBe(false);
    expect(map.raiseCorner(-1, 0)).toBe(false);
    expect(map.raiseCorner(0, -1)).toBe(false);
    expect(map.raiseCorner(33, 0)).toBe(false);
    expect(map.raiseCorner(0, 33)).toBe(false);
    expect(map.raiseCorner(2.5, 2)).toBe(false);
    expect(map.lowerCorner(33, 33)).toBe(false);
    expect(map.revision).toBe(0);
    expect(findInvariantViolations(map)).toEqual([]);
  });

  it('re-derives unoccupied surfaces at the waterline while preserving occupancy', () => {
    const map = new WorldMap();
    expect(map.getTile(4, 4)!.surface).toBe('grass');

    // One level down (3 -> 2) is still at/above the water surface: dry grass.
    expect(map.lowerTile(4, 4)).toBe(true);
    expect(map.getTile(4, 4)!.surface).toBe('grass');
    expect(findSurfaceMismatches(map)).toEqual([]);

    // A second level down (2 -> 1) dips below WATER_LEVEL -> water + sand ring.
    expect(map.lowerTile(4, 4)).toBe(true);
    expect(map.getTile(4, 4)!.surface).toBe('water');
    expect(map.getTile(6, 4)!.surface).toBe('sand');
    expect(findSurfaceMismatches(map)).toEqual([]);

    // Raising back above the waterline reclassifies the land again.
    expect(map.raiseTile(4, 4)).toBe(true);
    expect(map.getTile(4, 4)!.surface).not.toBe('water');
    expect(findSurfaceMismatches(map)).toEqual([]);

    // Occupancy is never changed by terrain edits (only the entrance is set).
    for (const tile of map.getTiles()) {
      if (tile.x === PARK_ENTRANCE.x && tile.z === PARK_ENTRANCE.z) {
        expect(tile.occupancy).toBe('entrance');
      } else {
        expect(tile.occupancy).toBe('empty');
      }
    }
    expect(findInvariantViolations(map)).toEqual([]);
    expect(findTileLatticeMismatches(map)).toEqual([]);
  });

  it('reclassifies seeded water tiles when raised above the waterline', () => {
    const map = new WorldMap();
    const waterBefore = collectWaterTiles(map);
    expect(waterBefore.length).toBeGreaterThan(0);

    // Pick a water tile and raise it until it is no longer underwater.
    const target = waterBefore[0];
    let raised = 0;
    while (map.getTile(target.x, target.z)!.surface === 'water' && raised < 6) {
      if (!map.raiseTile(target.x, target.z)) break;
      raised += 1;
    }
    expect(raised).toBeGreaterThan(0);
    expect(map.getTile(target.x, target.z)!.surface).not.toBe('water');
    expect(collectWaterTiles(map).length).toBeLessThan(waterBefore.length);
    expect(findSurfaceMismatches(map)).toEqual([]);
    expect(findInvariantViolations(map)).toEqual([]);
  });

  it('applyTool dispatches raise/lower and treats inspect as a no-op', () => {
    const map = new WorldMap();
    const before = map.getCornerHeights();

    expect(map.applyTool(6, 6, 'inspect')).toBe(false);
    expect(map.revision).toBe(0);
    expect(map.getCornerHeights()).toEqual(before);

    expect(map.applyTool(6, 6, 'raise')).toBe(true);
    expect(map.revision).toBe(1);
    expect([...map.getTile(6, 6)!.corners]).toEqual([4, 4, 4, 4]);

    expect(map.applyTool(6, 6, 'inspect')).toBe(false);
    expect(map.revision).toBe(1);

    expect(map.applyTool(6, 6, 'lower')).toBe(true);
    expect(map.revision).toBe(2);
    expect([...map.getTile(6, 6)!.corners]).toEqual([3, 3, 3, 3]);

    // Out-of-bounds taps are no-ops.
    expect(map.applyTool(-1, 0, 'raise')).toBe(false);
    expect(map.applyTool(32, 32, 'lower')).toBe(false);
    expect(map.revision).toBe(2);
    expect(findInvariantViolations(map)).toEqual([]);
  });

  it('preserves both invariants across a 300-operation deterministic edit walk', () => {
    const map = new WorldMap();
    const rng = makeRng(0xc0a57e2);
    const modes = ['raise', 'lower', 'inspect'] as const;
    let expectedRevision = 0;

    for (let step = 0; step < 300; step++) {
      const x = Math.floor(rng() * GRID_SIZE);
      const z = Math.floor(rng() * GRID_SIZE);
      const mode = modes[Math.floor(rng() * modes.length)];
      const before = map.revision;
      const changed = map.applyTool(x, z, mode);

      if (changed) {
        expectedRevision += 1;
        expect(map.revision).toBe(before + 1);
      } else {
        expect(map.revision).toBe(before);
      }

      // Occasionally also hammer single corners through the corner API.
      if (step % 7 === 0) {
        const cx = Math.floor(rng() * CORNER_LATTICE_SIZE);
        const cz = Math.floor(rng() * CORNER_LATTICE_SIZE);
        if (map.raiseCorner(cx, cz) || map.lowerCorner(cx, cz)) {
          expectedRevision += 1;
        }
      }

      // Cheap periodic invariant sweep plus a full one at the end.
      if (step % 25 === 0) {
        expect(findInvariantViolations(map)).toEqual([]);
      }
    }

    expect(map.revision).toBe(expectedRevision);
    expect(findInvariantViolations(map)).toEqual([]);
    expect(findTileLatticeMismatches(map)).toEqual([]);
  });
});

// -----------------------------------------------------------------------------
// WorldMap — Milestone 2 ParkMap: entrance, paths, stalls
// -----------------------------------------------------------------------------

describe('WorldMap — park entrance, paths and stalls (M2)', () => {
  it('seeds the entrance at (16, 0) occupied with revision 0 and returns fresh copies', () => {
    const map = new WorldMap();
    expect(map.revision).toBe(0);
    expect(map.getEntrance()).toEqual({ x: 16, z: 0 });
    expect(map.getEntrance()).toEqual(PARK_ENTRANCE);

    // Each call returns a fresh copy callers cannot use to corrupt the map.
    const first = map.getEntrance() as { x: number; z: number };
    first.x = 99;
    first.z = 99;
    expect(map.getEntrance()).toEqual(PARK_ENTRANCE);

    const entranceTile = map.getTile(16, 0)!;
    expect(entranceTile.occupancy).toBe('entrance');
    expect(map.isWalkable(16, 0)).toBe(true);
    expect(map.isWalkable(16, 1)).toBe(false);
    expect(map.getStallAt(16, 0)).toBeNull();
  });

  it('places dry empty paths without touching terrain, corners or surface', () => {
    const map = new WorldMap();
    const water = collectWaterTiles(map)[0];

    // Occupied entrance, water, out-of-bounds and fractional tiles are refused.
    expect(map.canPlacePath(16, 0)).toBe(false);
    expect(map.placePath(16, 0)).toBe(false);
    expect(map.canPlacePath(water.x, water.z)).toBe(false);
    expect(map.placePath(water.x, water.z)).toBe(false);
    expect(map.canPlacePath(-1, 0)).toBe(false);
    expect(map.canPlacePath(32, 0)).toBe(false);
    expect(map.canPlacePath(1.5, 1)).toBe(false);
    expect(map.placePath(1.5, 1)).toBe(false);
    expect(map.revision).toBe(0);

    // A valid dry empty tile becomes walkable path with identical terrain.
    const tileBefore = map.getTile(16, 1)!;
    const cornersBefore = [...tileBefore.corners];
    const surfaceBefore = tileBefore.surface;
    const heightBefore = map.getCornerHeights();

    expect(map.canPlacePath(16, 1)).toBe(true);
    expect(map.placePath(16, 1)).toBe(true);
    expect(map.revision).toBe(1);
    expect(map.getTile(16, 1)!.occupancy).toBe('path');
    expect(map.isWalkable(16, 1)).toBe(true);
    expect([...map.getTile(16, 1)!.corners]).toEqual(cornersBefore);
    expect(map.getTile(16, 1)!.surface).toBe(surfaceBefore);
    expect(map.getCornerHeights()).toEqual(heightBefore);

    // Re-placing on an existing path is a no-op with no revision bump.
    expect(map.canPlacePath(16, 1)).toBe(false);
    expect(map.placePath(16, 1)).toBe(false);
    expect(map.revision).toBe(1);
  });

  it('allows disconnected paths but rejects stalls on disconnected or blocked fronts', () => {
    const map = new WorldMap();
    expect(map.placePath(5, 5)).toBe(true);
    expect(map.isWalkable(5, 5)).toBe(true);

    const revBefore = map.revision;
    // Candidate stall (6,5) facing west has front (5,5), but it is disconnected.
    expect(map.canPlaceStall(6, 5, 'burger', 270)).toBe(false);
    expect(map.placeStall(6, 5, 'burger', 270)).toBeNull();
    // Stall (4,5) facing east also fronts the disconnected path tile.
    expect(map.canPlaceStall(4, 5, 'drinks', 90)).toBe(false);
    // Front tile not walkable at all.
    expect(map.canPlaceStall(6, 5, 'burger', 0)).toBe(false);
    // Out-of-bounds, fractional, non-dry (water) and occupied stall tiles.
    expect(map.canPlaceStall(-1, 5, 'burger', 0)).toBe(false);
    expect(map.canPlaceStall(5.5, 5, 'burger', 0)).toBe(false);
    const water = collectWaterTiles(map)[0];
    expect(map.canPlaceStall(water.x, water.z, 'burger', 0)).toBe(false);
    expect(map.canPlaceStall(16, 0, 'burger', 180)).toBe(false);
    expect(map.revision).toBe(revBefore);
    expect(map.getStalls()).toEqual([]);
  });

  it('places stalls for all four rotations with connected service tiles and ascending ids', () => {
    const cases: ReadonlyArray<{ rotation: BuildRotation; front: { x: number; z: number }; pos: { x: number; z: number } }> = [
      { rotation: 0, front: { x: 16, z: 2 }, pos: { x: 16, z: 3 } },
      { rotation: 90, front: { x: 16, z: 2 }, pos: { x: 15, z: 2 } },
      { rotation: 180, front: { x: 16, z: 2 }, pos: { x: 16, z: 1 } },
      { rotation: 270, front: { x: 16, z: 2 }, pos: { x: 17, z: 2 } },
    ];

    for (const entry of cases) {
      const map = new WorldMap();
      if (entry.rotation === 180) {
        // Approach the service tile from the west so the stall tile (16,1) stays free.
        expect(map.placePath(15, 0)).toBe(true);
        expect(map.placePath(15, 1)).toBe(true);
        expect(map.placePath(15, 2)).toBe(true);
        expect(map.placePath(16, 2)).toBe(true);
      } else {
        expect(map.placePath(16, 1)).toBe(true);
        expect(map.placePath(16, 2)).toBe(true);
      }

      const revBefore = map.revision;
      expect(map.canPlaceStall(entry.pos.x, entry.pos.z, 'burger', entry.rotation)).toBe(true);
      const stall = map.placeStall(entry.pos.x, entry.pos.z, 'drinks', entry.rotation);
      expect(stall).not.toBeNull();
      expect(stall!.id).toBe(1);
      expect(stall!.type).toBe('drinks');
      expect(stall!.rotation).toBe(entry.rotation);
      expect(stall!.pos).toEqual(entry.pos);
      expect(stall!.serviceTile).toEqual(entry.front);
      expect(map.revision).toBe(revBefore + 1);
      expect(map.getTile(entry.pos.x, entry.pos.z)!.occupancy).toBe('stall');
      expect(map.getStallAt(entry.pos.x, entry.pos.z)).toBe(stall);
      expect(map.getStalls()).toEqual([stall]);
      expect(Object.isFrozen(stall)).toBe(true);
      expect(Object.isFrozen(stall!.pos)).toBe(true);
      expect(Object.isFrozen(stall!.serviceTile)).toBe(true);

      // The placed stall tile can no longer take a path or another stall.
      expect(map.canPlacePath(entry.pos.x, entry.pos.z)).toBe(false);
      expect(map.canPlaceStall(entry.pos.x, entry.pos.z, 'burger', entry.rotation)).toBe(false);
    }
  });

  it('assigns ascending ids, rejects invalid kinds/rotations and never mutates on failure', () => {
    const map = new WorldMap();
    connectPathColumn(map, 5);
    const revBefore = map.revision;

    // Invalid rotation / stall kind are refused without mutation.
    expect(
      map.canPlaceStall(15, 2, 'burger', 45 as unknown as BuildRotation),
    ).toBe(false);
    expect(
      map.placeStall(15, 2, 'burger', 45 as unknown as BuildRotation),
    ).toBeNull();
    expect(
      map.canPlaceStall(15, 2, 'hotdog' as unknown as Parameters<typeof map.canPlaceStall>[2], 90),
    ).toBe(false);
    expect(map.revision).toBe(revBefore);

    // Two real stalls on a connected service path get ids 1 and 2.
    const first = map.placeStall(15, 2, 'burger', 90); // service (16,2)
    const second = map.placeStall(17, 3, 'restroom', 270); // service (16,3)
    expect(first!.id).toBe(1);
    expect(second!.id).toBe(2);
    expect(map.getStalls().map((s) => s.id)).toEqual([1, 2]);
    expect(map.getStallAt(15, 2)).toBe(first);
    expect(map.getStallAt(17, 3)).toBe(second);
    expect(map.getStallAt(14, 2)).toBeNull();
    expect(map.getStallAt(-1, 2)).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// WorldMap — Milestone 2 occupied-corner protection
// -----------------------------------------------------------------------------

describe('WorldMap — occupied-corner protection (M2)', () => {
  it('protects the entrance and all tiles sharing its corners atomically', () => {
    const map = new WorldMap();
    const heightsBefore = map.getCornerHeights();
    const surfacesBefore = collectSurfaces(map);
    const occupancyBefore = map.getTiles().map((t) => t.occupancy);

    // Entrance itself and every tile sharing at least one of its corners.
    const blocked: ReadonlyArray<readonly [number, number]> = [
      [16, 0],
      [15, 0],
      [17, 0],
      [16, 1],
      [15, 1],
      [17, 1],
    ];
    for (const [x, z] of blocked) {
      expect(map.raiseTile(x, z)).toBe(false);
      expect(map.lowerTile(x, z)).toBe(false);
    }
    // The four lattice corners of the entrance tile are protected as well.
    for (const [cx, cz] of [
      [16, 0],
      [17, 0],
      [17, 1],
      [16, 1],
    ] as const) {
      expect(map.raiseCorner(cx, cz)).toBe(false);
      expect(map.lowerCorner(cx, cz)).toBe(false);
    }

    expect(map.revision).toBe(0);
    expect(map.getCornerHeights()).toEqual(heightsBefore);
    expect(collectSurfaces(map)).toEqual(surfacesBefore);
    expect(map.getTiles().map((t) => t.occupancy)).toEqual(occupancyBefore);

    // A tile beyond the entrance corner neighbourhood is editable normally.
    expect(map.raiseTile(13, 0)).toBe(true);
    expect(map.revision).toBe(1);
    expect(findInvariantViolations(map)).toEqual([]);
  });

  it('protects placed path corners including MAX_SLOPE_DELTA propagation', () => {
    const map = new WorldMap();
    // Disconnected path tile (8,8) has corners (8,8), (9,8), (9,9), (8,9).
    expect(map.placePath(8, 8)).toBe(true);
    expect(map.revision).toBe(1);

    // Lattice corner (10,8) does not belong to the path tile, so one raise
    // (3 -> 4) is allowed (neighbour (9,8) stays at 3 within Δ1).
    expect(map.raiseCorner(10, 8)).toBe(true);
    expect(map.revision).toBe(2);
    expect(map.getCornerHeight(10, 8)).toBe(4);
    expect(map.getCornerHeight(9, 8)).toBe(3);

    const heightsBefore = map.getCornerHeights();
    const surfacesBefore = collectSurfaces(map);

    // The second raise (4 -> 5) would propagate (9,8) 3 -> 4, which is a
    // corner of occupied path tile (8,8): refused atomically.
    expect(map.raiseCorner(10, 8)).toBe(false);
    expect(map.revision).toBe(2);
    expect(map.getCornerHeights()).toEqual(heightsBefore);
    expect(collectSurfaces(map)).toEqual(surfacesBefore);
    expect(map.getTile(8, 8)!.occupancy).toBe('path');
    expect(findInvariantViolations(map)).toEqual([]);
  });

  it('protects stall tiles and their support corners from terrain edits', () => {
    const map = new WorldMap();
    connectPathColumn(map, 2);
    const stall = map.placeStall(15, 2, 'burger', 90); // service (16,2)
    expect(stall).not.toBeNull();
    expect(stall!.serviceTile).toEqual({ x: 16, z: 2 });

    const revBefore = map.revision;
    const heightsBefore = map.getCornerHeights();
    const surfacesBefore = collectSurfaces(map);

    // Stall tile (15,2), service path tile (16,2) and tiles sharing corners
    // with either are all protected.
    for (const [x, z] of [
      [15, 2],
      [16, 2],
      [14, 2],
      [15, 3],
      [16, 3],
      [14, 1],
      [17, 2],
    ] as const) {
      expect(map.raiseTile(x, z)).toBe(false);
      expect(map.lowerTile(x, z)).toBe(false);
    }

    expect(map.revision).toBe(revBefore);
    expect(map.getCornerHeights()).toEqual(heightsBefore);
    expect(collectSurfaces(map)).toEqual(surfacesBefore);
    expect(map.getTile(15, 2)!.occupancy).toBe('stall');
    expect(map.getTile(16, 2)!.occupancy).toBe('path');
    expect(map.getTile(15, 2)!.surface).not.toBe('water');
    expect(findInvariantViolations(map)).toEqual([]);

    // Terrain edit far from the occupied support corners still succeeds.
    expect(map.raiseTile(10, 10)).toBe(true);
    expect(map.revision).toBe(revBefore + 1);
  });
});

// -----------------------------------------------------------------------------
// EconomyManager — ledger contract
// -----------------------------------------------------------------------------

describe('EconomyManager — ledger contract', () => {
  it('starts with $10,000 cash, zero totals and an empty ledger', () => {
    const economy = new EconomyManager();
    expect(economy.cash).toBe(STARTING_CASH);
    expect(economy.cash).toBe(10_000);
    expect(economy.startingCash).toBe(10_000);
    expect(economy.totalSpent).toBe(0);
    expect(economy.totalEarned).toBe(0);
    expect(economy.transactions.length).toBe(0);
    expect(economy.getTransactions()).toEqual([]);
  });

  it('reports affordability for valid, invalid and fractional amounts', () => {
    const economy = new EconomyManager();
    expect(economy.canAfford(0)).toBe(true);
    expect(economy.canAfford(TERRAIN_EDIT_COST)).toBe(true);
    expect(economy.canAfford(10_000)).toBe(true);
    expect(economy.canAfford(10_001)).toBe(false);
    expect(economy.canAfford(9_999.9)).toBe(true); // floors to 9,999
    expect(economy.canAfford(-1)).toBe(false);
    expect(economy.canAfford(Number.NaN)).toBe(false);
    expect(economy.canAfford(Number.POSITIVE_INFINITY)).toBe(false);
  });

  it('spend deducts cash and appends one immutable ledger entry', () => {
    const economy = new EconomyManager();
    expect(economy.spend(TERRAIN_EDIT_COST, 'terrain-edit', 'Raise terrain')).toBe(true);

    expect(economy.cash).toBe(10_000 - TERRAIN_EDIT_COST);
    expect(economy.totalSpent).toBe(TERRAIN_EDIT_COST);
    expect(economy.totalEarned).toBe(0);
    expect(economy.transactions.length).toBe(1);

    const entry: Transaction = economy.transactions[0];
    expect(entry).toEqual({
      id: 1,
      kind: 'terrain-edit',
      amount: -TERRAIN_EDIT_COST,
      balanceAfter: 9_980,
      label: 'Raise terrain',
    });
    expect(Object.isFrozen(entry)).toBe(true);
  });

  it('spend defaults to kind "build" and a non-empty generic label', () => {
    const economy = new EconomyManager();
    expect(economy.spend(1_200)).toBe(true);
    expect(economy.cash).toBe(8_800);
    const entry = economy.transactions[0];
    expect(entry.kind).toBe('build');
    expect(entry.amount).toBe(-1_200);
    expect(entry.balanceAfter).toBe(8_800);
    expect(entry.label.trim().length).toBeGreaterThan(0);
  });

  it('spend rounds fractional amounts down and rejects invalid or unaffordable requests', () => {
    const economy = new EconomyManager();
    expect(economy.spend(20.99, 'terrain-edit')).toBe(true);
    expect(economy.cash).toBe(10_000 - 20);
    expect(economy.totalSpent).toBe(20);

    // Invalid amounts: nothing changes and nothing is recorded.
    expect(economy.spend(-5)).toBe(false);
    expect(economy.spend(Number.NaN)).toBe(false);
    expect(economy.spend(Number.POSITIVE_INFINITY)).toBe(false);
    expect(economy.spend(0)).toBe(false);
    expect(economy.spend(0.75)).toBe(false); // floors to 0 → nothing to charge

    const cashBefore = economy.cash;
    const ledgerBefore = economy.transactions.length;
    expect(economy.spend(10_000)).toBe(false); // unaffordable by the whole balance
    expect(economy.spend(cashBefore + 1)).toBe(false);

    expect(economy.cash).toBe(cashBefore);
    expect(economy.transactions.length).toBe(ledgerBefore);
    expect(economy.totalSpent).toBe(20);
  });

  it('spend can empty the balance but never goes negative', () => {
    const economy = new EconomyManager();
    expect(economy.spend(10_000, 'build', 'Big build')).toBe(true);
    expect(economy.cash).toBe(0);
    expect(economy.totalSpent).toBe(10_000);
    expect(economy.spend(1, 'build', 'Overdraft attempt')).toBe(false);
    expect(economy.cash).toBe(0);
    expect(economy.transactions.length).toBe(1);
    expect(economy.canAfford(TERRAIN_EDIT_COST)).toBe(false);
  });

  it('earn credits income and records ride tickets and stall sales', () => {
    const economy = new EconomyManager();
    economy.earn(350, 'ride-ticket', 'Ticket sales');
    economy.earn(75, 'stall-sale', 'Burger stand');

    expect(economy.cash).toBe(10_425);
    expect(economy.totalEarned).toBe(425);
    expect(economy.totalSpent).toBe(0);
    expect(economy.transactions.length).toBe(2);
    expect(economy.transactions[0]).toEqual({
      id: 1,
      kind: 'ride-ticket',
      amount: 350,
      balanceAfter: 10_350,
      label: 'Ticket sales',
    });
    expect(economy.transactions[1]).toEqual({
      id: 2,
      kind: 'stall-sale',
      amount: 75,
      balanceAfter: 10_425,
      label: 'Burger stand',
    });
  });

  it('earn ignores invalid amounts and defaults to kind "grant"', () => {
    const economy = new EconomyManager();
    economy.earn(-50, 'grant', 'Bad grant');
    economy.earn(Number.NaN);
    economy.earn(Number.POSITIVE_INFINITY);
    economy.earn(0);
    expect(economy.cash).toBe(10_000);
    expect(economy.totalEarned).toBe(0);
    expect(economy.transactions.length).toBe(0);

    economy.earn(500.9);
    expect(economy.cash).toBe(10_500);
    expect(economy.totalEarned).toBe(500);
    expect(economy.transactions[0].kind).toBe('grant');
    expect(economy.transactions[0].amount).toBe(500);
    expect(economy.transactions[0].label.trim().length).toBeGreaterThan(0);
  });

  it('assigns 1-based monotonically increasing ids across mixed transactions', () => {
    const economy = new EconomyManager();
    expect(economy.spend(100, 'build', 'Path')).toBe(true);
    economy.earn(25, 'stall-sale', 'Drink');
    expect(economy.spend(300, 'build', 'Stall')).toBe(true);
    economy.earn(40, 'ride-ticket', 'Ticket');

    const ledger = economy.getTransactions();
    expect(ledger.map((t) => t.id)).toEqual([1, 2, 3, 4]);
    expect(ledger.map((t) => t.amount)).toEqual([-100, 25, -300, 40]);
    expect(ledger.map((t) => t.balanceAfter)).toEqual([9_900, 9_925, 9_625, 9_665]);
    expect(economy.cash).toBe(9_665);
    expect(economy.totalSpent).toBe(400);
    expect(economy.totalEarned).toBe(65);
  });

  it('getTransactions returns a snapshot that cannot mutate the ledger', () => {
    const economy = new EconomyManager();
    economy.spend(50, 'build', 'Wall');
    const snapshot = [...economy.getTransactions()];
    snapshot.pop();
    expect(economy.transactions.length).toBe(1);
    expect(economy.getTransactions().length).toBe(1);
  });

  it('reset() restores $10,000, clears the ledger and restarts transaction ids', () => {
    const economy = new EconomyManager();
    economy.spend(500, 'build', 'Ride');
    economy.earn(120, 'ride-ticket', 'Tickets');
    expect(economy.transactions.length).toBe(2);

    economy.reset();
    expect(economy.cash).toBe(STARTING_CASH);
    expect(economy.startingCash).toBe(STARTING_CASH);
    expect(economy.totalSpent).toBe(0);
    expect(economy.totalEarned).toBe(0);
    expect(economy.transactions.length).toBe(0);
    expect(economy.getTransactions()).toEqual([]);

    economy.spend(20, 'terrain-edit', 'After reset');
    expect(economy.transactions[0].id).toBe(1);
    expect(economy.transactions[0].balanceAfter).toBe(9_980);
  });

  it('reset(startingCash) adopts a custom starting balance and rejects invalid ones', () => {
    const economy = new EconomyManager();
    economy.reset(2_500);
    expect(economy.cash).toBe(2_500);
    expect(economy.startingCash).toBe(2_500);
    expect(economy.canAfford(2_500)).toBe(true);
    expect(economy.canAfford(2_501)).toBe(false);
    expect(economy.spend(2_500, 'grant', 'Seed')).toBe(true);
    expect(economy.cash).toBe(0);

    // Invalid values fall back to the default STARTING_CASH.
    economy.reset(-100);
    expect(economy.cash).toBe(STARTING_CASH);
    economy.reset(Number.NaN);
    expect(economy.cash).toBe(STARTING_CASH);

    // Fractional starting cash rounds down.
    economy.reset(1_234.9);
    expect(economy.startingCash).toBe(1_234);
    expect(economy.cash).toBe(1_234);
  });
});

// -----------------------------------------------------------------------------
// App-owned terrain charging flow (WorldMap + EconomyManager together)
// -----------------------------------------------------------------------------

describe('WorldMap + EconomyManager — app-owned terrain charging', () => {
  it('charges $20 only for edits that actually change the terrain', () => {
    const map = new WorldMap();
    const economy = new EconomyManager();

    // Successful raise: check affordability, edit, then charge.
    expect(economy.canAfford(TERRAIN_EDIT_COST)).toBe(true);
    const raised = map.raiseTile(4, 4);
    expect(raised).toBe(true);
    expect(economy.spend(TERRAIN_EDIT_COST, 'terrain-edit', 'Raise terrain')).toBe(true);
    expect(economy.cash).toBe(9_980);
    expect(economy.totalSpent).toBe(TERRAIN_EDIT_COST);
    expect(economy.transactions.length).toBe(1);

    // Inspect and out-of-bounds taps change nothing → no charge.
    expect(map.applyTool(4, 4, 'inspect')).toBe(false);
    expect(map.applyTool(-1, 0, 'raise')).toBe(false);
    expect(economy.cash).toBe(9_980);
    expect(economy.transactions.length).toBe(1);

    // WorldMap itself never touches the economy: an uncharged edit still works.
    const cornerBefore = map.getCornerHeight(5, 4);
    expect(map.lowerTile(20, 20)).toBe(true);
    expect(economy.cash).toBe(9_980);
    expect(map.getCornerHeight(5, 4)).toBe(cornerBefore);

    // When cash is insufficient, the app loop skips the edit entirely.
    economy.spend(economy.cash - 5, 'build', 'Drain budget');
    expect(economy.cash).toBe(5);
    expect(economy.canAfford(TERRAIN_EDIT_COST)).toBe(false);
    const heightsBefore = map.getCornerHeights();
    if (economy.canAfford(TERRAIN_EDIT_COST)) {
      map.raiseTile(12, 12);
    }
    expect(map.getCornerHeights()).toEqual(heightsBefore);
  });

  it('allows exactly 500 terrain edits from the $10,000 starting budget', () => {
    const economy = new EconomyManager();
    expect(STARTING_CASH / TERRAIN_EDIT_COST).toBe(500);

    let edits = 0;
    while (economy.canAfford(TERRAIN_EDIT_COST)) {
      expect(economy.spend(TERRAIN_EDIT_COST, 'terrain-edit', `Edit ${edits + 1}`)).toBe(true);
      edits += 1;
    }

    expect(edits).toBe(500);
    expect(economy.cash).toBe(0);
    expect(economy.totalSpent).toBe(10_000);
    expect(economy.transactions.length).toBe(500);
    expect(economy.transactions[0].id).toBe(1);
    expect(economy.transactions[499].id).toBe(500);
    expect(economy.transactions[499].balanceAfter).toBe(0);
    expect(economy.spend(TERRAIN_EDIT_COST, 'terrain-edit', 'Edit 501')).toBe(false);
    expect(economy.cash).toBe(0);
    expect(economy.transactions.length).toBe(500);
  });
});
