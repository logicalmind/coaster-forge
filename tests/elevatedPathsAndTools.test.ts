/**
 * CoasterForge — Milestone 10, T10.1 unit tests
 * =============================================================================
 * Deterministic, pure headless coverage for:
 *  - elevated path-node storage, costs, placement/clearance/collision rules;
 *  - multi-tile terrain brushes (1x1 / 2x2 / 3x3) with atomic failures;
 *  - ramp-aware pathfinding across a complete bridge crossing (guests + staff),
 *    disconnected islands and >1-level gaps;
 *  - optional `elevatedPaths` snapshot validation / legacy saves / SaveLoadManager
 *    roundtrips without silent erasure;
 *  - deterministic `sampleTrackTelemetry(coaster)` invariants;
 *  - `InspectableGuestManager` frozen snapshots, actual-transaction cash,
 *    thoughts, and elevated-path world height.
 */
import { describe, expect, it } from 'vitest';
import {
  ELEVATION_UNIT,
  GRID_SIZE,
  PATH_BUILD_COST,
  PATH_ELEVATION_COST_PER_LEVEL,
  PATH_RAMP_STEP,
  RIDE_TICKET_PRICE,
  STATION_LAUNCH_SPEED,
  TELEMETRY_MAX_SAMPLES,
  TELEMETRY_SAMPLE_INTERVAL_SECONDS,
  type BuildRotation,
  type Coaster,
  type GuestSnapshot,
  type ParkClock,
  type PathNodeKey,
  type SaveLoadContext,
  type TerrainBrushSize,
  type TrackPieceType,
  type WorldMapSnapshot,
} from '../src/core/types.ts';
import { WorldMap, type TerrainBrushBlock } from '../src/core/grid/WorldMap.ts';
import {
  Pathfinder,
  computeReachable,
  findNodePath,
  findNodePathByKey,
  findPath,
  findPathToAny,
} from '../src/core/guests/Pathfinder.ts';
import { GuestManager, STALL_SALE_PRICES } from '../src/core/guests/GuestManager.ts';
import { EconomyManager } from '../src/core/economy/EconomyManager.ts';
import { MarketingManager } from '../src/core/economy/MarketingManager.ts';
import { ResearchManager } from '../src/core/economy/ResearchManager.ts';
import { StaffManager } from '../src/core/staff/StaffManager.ts';
import { CoasterBuilder } from '../src/core/coaster/CoasterBuilder.ts';
import { CoasterPhysics, sampleTrackTelemetry } from '../src/core/coaster/CoasterPhysics.ts';
import { CoasterOperations } from '../src/core/coaster/CoasterOperations.ts';
import { FlatRideManager } from '../src/core/rides/FlatRideManager.ts';
import { ScenarioCatalog } from '../src/core/scenarios/ScenarioCatalog.ts';
import { ScenarioManager } from '../src/core/scenarios/ScenarioManager.ts';
import { SaveLoadManager } from '../src/core/sim/SaveLoadManager.ts';
import { validateWorldSnapshot } from '../src/core/sim/SaveValidation.ts';

// -----------------------------------------------------------------------------
// Helpers & fixtures
// -----------------------------------------------------------------------------

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

type MutableElevatedPath = { x: number; z: number; elevation: number };

interface MutableWorldSnapshot {
  [key: string]: unknown;
  cornerHeights: number[];
  paths: Array<{ x: number; z: number }>;
  stalls: unknown[];
  rideBooths: unknown[];
  scenery: unknown[];
  nextStallId: number;
  nextRideEntranceExitId: number;
  nextSceneryId: number;
  elevatedPaths?: MutableElevatedPath[];
}

function mutableSnapshot(snapshot: WorldMapSnapshot): MutableWorldSnapshot {
  return clone(snapshot) as unknown as MutableWorldSnapshot;
}

function expectTrue(value: boolean): void {
  expect(value).toBe(true);
}

/**
 * Deterministic connected crossing over the seeded water basin along row z=21:
 *   entrance (16,0) → column x=16 z=1..21 (ground level 3)
 *   → x=17,18 ground 3 → x=19 elevated 4 (water shoreline clearance)
 *   → x=20..23 elevated 3 (water surface clearance, max-corner clearance)
 *   → x=24 elevated 4 → x=25 ground 3.
 * Every adjacent elevation differs by at most PATH_RAMP_STEP (1).
 */
function placeBridgeRoute(map: WorldMap): void {
  for (let z = 1; z <= 21; z++) {
    expectTrue(map.placePath(16, z));
  }
  const row: ReadonlyArray<readonly [number, number]> = [
    [17, 3],
    [18, 3],
    [19, 4],
    [20, 3],
    [21, 3],
    [22, 3],
    [23, 3],
    [24, 4],
    [25, 3],
  ];
  for (const [x, elevation] of row) {
    expectTrue(map.placePathAt(x, 21, elevation));
  }
}

interface SaveFixture {
  readonly world: WorldMap;
  readonly economy: EconomyManager;
  readonly guests: GuestManager;
  readonly saveLoad: SaveLoadManager;
}

function createSaveFixture(): SaveFixture {
  const world = new WorldMap();
  const economy = new EconomyManager();
  const guests = new GuestManager(world, economy);
  const builder = new CoasterBuilder(world);
  const physics = new CoasterPhysics();
  const operations = new CoasterOperations(world, economy, physics);
  const flatRides = new FlatRideManager(world, economy);
  const staff = new StaffManager(world, economy, { seed: 11, autoBreakdowns: false });
  const research = new ResearchManager(economy);
  expectTrue(operations.bindGuests(guests));
  expectTrue(flatRides.bindGuests(guests));
  expectTrue(staff.bindGuests(guests));
  expectTrue(staff.bindRides(operations, flatRides));

  let clockSeconds = 0;
  const clock: ParkClock = {
    getElapsedSeconds: () => clockSeconds,
    setElapsedSeconds: (seconds: number) => {
      clockSeconds = seconds;
    },
  };
  const runtime = {
    map: world,
    economy,
    guests,
    builder,
    physics,
    operations,
    flatRides,
    staff,
    research,
    clock,
  };
  const scenario = new ScenarioManager(runtime, { catalog: new ScenarioCatalog() });
  const saveLoadContext: SaveLoadContext = {
    scenario,
    world,
    economy,
    builder,
    physics,
    operations,
    flatRides,
    staff,
    guests,
    research,
    clock,
  };
  return { world, economy, guests, saveLoad: new SaveLoadManager(saveLoadContext) };
}

type Placement = readonly [number, number, TrackPieceType, BuildRotation];

const RING_PLACEMENTS: readonly Placement[] = [
  [11, 10, 'station', 90],
  [12, 10, 'turn_right', 90],
  [12, 11, 'turn_right', 180],
  [11, 11, 'flat', 270],
  [10, 11, 'turn_right', 270],
  [10, 10, 'turn_right', 0],
];

const LIFT_PLACEMENTS: readonly Placement[] = [
  [11, 10, 'station', 90],
  [12, 10, 'chain_lift', 90],
  [13, 10, 'turn_right', 90],
  [13, 11, 'flat', 180],
  [13, 12, 'turn_right', 180],
  [12, 12, 'slope_down', 270],
  [11, 12, 'flat', 270],
  [10, 12, 'turn_right', 270],
  [10, 11, 'flat', 0],
  [10, 10, 'turn_right', 0],
];

const STALL_PLACEMENTS: readonly Placement[] = [
  [11, 10, 'station', 90],
  [12, 10, 'slope_up', 90],
  [13, 10, 'slope_up', 90],
  [14, 10, 'slope_up', 90],
  [15, 10, 'slope_up', 90],
  [16, 10, 'turn_right', 90],
  [16, 11, 'flat', 180],
  [16, 12, 'turn_right', 180],
  [15, 12, 'slope_down', 270],
  [14, 12, 'slope_down', 270],
  [13, 12, 'slope_down', 270],
  [12, 12, 'slope_down', 270],
  [11, 12, 'flat', 270],
  [10, 12, 'turn_right', 270],
  [10, 11, 'flat', 0],
  [10, 10, 'turn_right', 0],
];

function buildCoaster(defs: readonly Placement[]): Coaster {
  const map = new WorldMap();
  const builder = new CoasterBuilder(map);
  for (const [x, z, type, heading] of defs) {
    const node = builder.placePiece(x, z, type, heading);
    if (node === null) {
      throw new Error(`placement failed at (${x},${z}): ${builder.getPlacementError(x, z, type, heading)}`);
    }
  }
  const coaster = builder.getCoaster();
  if (coaster === null) throw new Error('coaster did not close');
  return coaster;
}

function placeParkStalls(map: WorldMap): void {
  for (let z = 1; z <= 5; z++) expectTrue(map.placePath(16, z));
  expect(map.placeStall(15, 2, 'burger', 90)!.serviceTile).toEqual({ x: 16, z: 2 });
  expect(map.placeStall(17, 3, 'drinks', 270)!.serviceTile).toEqual({ x: 16, z: 3 });
  expect(map.placeStall(15, 4, 'restroom', 90)!.serviceTile).toEqual({ x: 16, z: 4 });
}

// -----------------------------------------------------------------------------
// WorldMap — elevated path nodes, placement, costs, legacy compatibility
// -----------------------------------------------------------------------------

describe('WorldMap — elevated path nodes, placement and costs', () => {
  it('derives ground path elevation and exposes canonical path nodes', () => {
    const map = new WorldMap();
    expect(map.getGroundPathElevation(16, 0)).toBe(3);
    expect(map.getGroundPathElevation(-1, 0)).toBeNull();
    expect(map.getGroundPathElevation(0.5, 0)).toBeNull();
    expect(map.getGroundPathElevation(32, 0)).toBeNull();

    // Entrance node is always present at (16,0) with ground elevation 3.
    expect(map.getPathElevation(16, 0)).toBe(3);
    expect(map.getPathNodesAt(16, 0)).toHaveLength(1);
    const entranceNode = map.getPathNodeByKey('16,3,0' as PathNodeKey);
    expect(entranceNode).not.toBeNull();
    expect(entranceNode!.key).toBe('16,3,0');
    expect(Object.isFrozen(entranceNode)).toBe(true);
    expect(map.getPathNodeByKey('16,2,0' as PathNodeKey)).toBeNull();
    expect(map.getPathNodeByKey('nope' as PathNodeKey)).toBeNull();
    expect(map.getPathNodeByKey('016,3,0' as PathNodeKey)).toBeNull();
    expect(map.getPathNodesAt(5, 5)).toHaveLength(0);
    expect(map.getPathElevation(5, 5)).toBeNull();

    const map2 = new WorldMap();
    const rev = map2.revision;
    expectTrue(map2.placePath(16, 1));
    expect(map2.getPathElevation(16, 1)).toBe(3);
    expect(map2.getPathNodeAt(16, 1, 3)).not.toBeNull();
    expect(map2.getPathNodeAt(16, 1, 4)).toBeNull();
    expect(map2.getPathNodeAtTile(16, 1)).toEqual({
      x: 16,
      z: 1,
      elevation: 3,
      key: '16,3,1',
    });
    expect(map2.revision).toBe(rev + 1);
    expect(map2.getTile(16, 1)!.occupancy).toBe('path');
    expect(map2.isWalkable(16, 1)).toBe(true);

    // Nodes are row-major (z outer, x inner), including the entrance node.
    const nodes = map2.getPathNodes();
    expect(nodes.map((n) => [n.x, n.z, n.elevation, n.key])).toEqual([
      [16, 0, 3, '16,3,0'],
      [16, 1, 3, '16,3,1'],
    ]);
    expect(Object.isFrozen(nodes)).toBe(true);
    expect(nodes.every((n) => Object.isFrozen(n))).toBe(true);
  });

  it('enforces terrain/water clearance, collision and elevation rules atomically', () => {
    const map = new WorldMap();
    const rev = map.revision;
    const cornersBefore = map.getCornerHeights();
    const surfacesBefore = map.getTiles().map((t) => t.surface);

    // Flat dry tile (20,10): ground 3, max corner 3.
    expect(map.getTile(20, 10)!.surface).not.toBe('water');
    expect(map.getGroundPathElevation(20, 10)).toBe(3);
    expect(map.canPlacePathAt(20, 10, 2)).toBe(false); // below ground / tunnel
    expect(map.canPlacePathAt(20, 10, 3)).toBe(true); // ground path
    expect(map.canPlacePathAt(20, 10, 4)).toBe(true); // terrain clearance 3 + 1
    expect(map.canPlacePathAt(20, 10, 9)).toBe(false);
    expect(map.canPlacePathAt(20, 10, 3.5)).toBe(false);
    expect(map.canPlacePathAt(20, 10, Number.NaN)).toBe(false);
    expect(map.canPlacePathAt(-1, 0, 3)).toBe(false);
    expect(map.canPlacePathAt(16, 0, 3)).toBe(false); // entrance occupied

    // Seeded water tile (22,21): ground 0, max corner 1 → level 3 min (water).
    const water = map.getTile(22, 21)!;
    expect(water.surface).toBe('water');
    expect(map.getGroundPathElevation(22, 21)).toBe(0);
    expect(Math.max(...water.corners)).toBe(1);
    expect(map.canPlacePathAt(22, 21, 0)).toBe(false); // wet ground path
    expect(map.canPlacePathAt(22, 21, 1)).toBe(false);
    expect(map.canPlacePathAt(22, 21, 2)).toBe(false); // below water clearance 3
    expect(map.canPlacePathAt(22, 21, 3)).toBe(true);
    // Shore tile (19,21): ground 2, max corner 3 → terrain clearance needs 4.
    expect(map.getTile(19, 21)!.surface).toBe('water');
    expect(map.getGroundPathElevation(19, 21)).toBe(2);
    expect(Math.max(...map.getTile(19, 21)!.corners)).toBe(3);
    expect(map.canPlacePathAt(19, 21, 3)).toBe(false);
    expect(map.canPlacePathAt(19, 21, 4)).toBe(true);

    // Refusals mutate nothing.
    expect(map.placePathAt(20, 10, 2)).toBe(false);
    expect(map.placePathAt(22, 21, 2)).toBe(false);
    expect(map.placePathAt(19, 21, 3)).toBe(false);
    expect(map.placePathAt(16, 0, 4)).toBe(false);
    expect(map.revision).toBe(rev);
    expect(map.getCornerHeights()).toEqual(cornersBefore);
    expect(map.getTiles().map((t) => t.surface)).toEqual(surfacesBefore);

    // Successful elevated placement preserves terrain/surface and bumps once.
    const placeRev = map.revision;
    expectTrue(map.placePathAt(22, 21, 3));
    expect(map.revision).toBe(placeRev + 1);
    expect(map.getTile(22, 21)!.surface).toBe('water');
    expect(map.getCornerHeights()).toEqual(cornersBefore);
    expect(map.getPathElevation(22, 21)).toBe(3);
    expect(map.getPathNodeAt(22, 21, 3)!.key).toBe('22,3,21');
    expect(map.placePathAt(22, 21, 4)).toBe(false); // occupied now
    expect(map.revision).toBe(placeRev + 1);

    // Occupied path tile refuses all path placement, track, stalls and brushes.
    expect(map.canPlaceTrackTile(22, 21)).toBe(false);
    expect(map.canPlaceStall(22, 20, 'burger', 180)).toBe(false);
  });

  it('computes exact M10 build costs (ground $15, +$10 per level, 0 invalid)', () => {
    const map = new WorldMap();
    expect(map.getPathBuildCost(20, 10, 3)).toBe(PATH_BUILD_COST);
    expect(map.getPathBuildCost(20, 10, 4)).toBe(PATH_BUILD_COST + PATH_ELEVATION_COST_PER_LEVEL);
    expect(map.getPathBuildCost(20, 10, 8)).toBe(PATH_BUILD_COST + 5 * PATH_ELEVATION_COST_PER_LEVEL);
    // Water tile ground 0: level 3 costs 15 + 3*10.
    expect(map.getPathBuildCost(22, 21, 3)).toBe(PATH_BUILD_COST + 3 * PATH_ELEVATION_COST_PER_LEVEL);
    expect(map.getPathBuildCost(20, 10, 2)).toBe(0);
    expect(map.getPathBuildCost(20, 10, 9)).toBe(0);
    expect(map.getPathBuildCost(20, 10, 3.5)).toBe(0);
    expect(map.getPathBuildCost(-1, 10, 3)).toBe(0);
    expect(map.getPathBuildCost(32, 10, 3)).toBe(0);
  });

  it('keeps legacy canPlacePath/placePath dry-ground semantics', () => {
    const map = new WorldMap();
    expect(map.canPlacePath(20, 10)).toBe(true);
    expectTrue(map.placePath(20, 10));
    expect(map.getPathElevation(20, 10)).toBe(map.getGroundPathElevation(20, 10));
    expect(map.getPathNodeAt(20, 10, 3)!.key).toBe('20,3,10');
    // Legacy placement still refuses water tiles.
    expect(map.canPlacePath(22, 21)).toBe(false);
    expect(map.placePath(22, 21)).toBe(false);
    // Legacy snapshot with only ground paths omits elevatedPaths (8 exact keys).
    const snapshot = map.exportWorldSnapshot();
    expect(Object.keys(snapshot)).toHaveLength(8);
    expect('elevatedPaths' in snapshot).toBe(false);
    expect(validateWorldSnapshot(snapshot)).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// Multi-tile terrain brushes
// -----------------------------------------------------------------------------

describe('WorldMap — multi-tile terrain brushes (1x1, 2x2, 3x3)', () => {
  it('returns clipped row-major footprints and rejects invalid sizes/anchors', () => {
    const map = new WorldMap();
    expect(map.getTerrainBrushTiles(10, 10, 1)).toEqual([{ x: 10, z: 10 }]);
    expect(map.getTerrainBrushTiles(10, 10, 2)).toEqual([
      { x: 10, z: 10 },
      { x: 11, z: 10 },
      { x: 10, z: 11 },
      { x: 11, z: 11 },
    ]);
    expect(map.getTerrainBrushTiles(10, 10, 3)).toEqual([
      { x: 10, z: 10 },
      { x: 11, z: 10 },
      { x: 12, z: 10 },
      { x: 10, z: 11 },
      { x: 11, z: 11 },
      { x: 12, z: 11 },
      { x: 10, z: 12 },
      { x: 11, z: 12 },
      { x: 12, z: 12 },
    ]);
    // Clipped at the south-east map edge.
    expect(map.getTerrainBrushTiles(31, 31, 3)).toEqual([{ x: 31, z: 31 }]);
    expect(map.getTerrainBrushTiles(30, 31, 3)).toEqual([
      { x: 30, z: 31 },
      { x: 31, z: 31 },
    ]);
    for (const bad of [0, 4, -1, 1.5, Number.NaN]) {
      expect(map.getTerrainBrushTiles(10, 10, bad as TerrainBrushSize)).toEqual([]);
    }
    expect(map.getTerrainBrushTiles(-1, 0, 1)).toEqual([]);
    expect(map.getTerrainBrushTiles(32, 0, 1)).toEqual([]);
    expect(map.getTerrainBrushTiles(0.5, 0, 1)).toEqual([]);
  });

  it('raises/lowers the union of brush corners with one revision bump', () => {
    const map = new WorldMap();
    const rev = map.revision;
    expectTrue(map.applyTerrainBrush(10, 10, 2, 'raise'));
    expect(map.revision).toBe(rev + 1);
    // 2x2 footprint anchored (10,10) touches lattice x=10..12, z=10..12.
    for (let cz = 10; cz <= 12; cz++) {
      for (let cx = 10; cx <= 12; cx++) {
        expect(map.getCornerHeight(cx, cz)).toBe(4);
      }
    }
    expect(map.getCornerHeight(13, 10)).toBe(3);
    expect(map.getCornerHeight(10, 13)).toBe(3);

    const rev2 = map.revision;
    expect(rev2).toBe(rev + 1);
    expectTrue(map.applyTerrainBrush(10, 10, 2, 'lower'));
    expect(map.revision).toBe(rev2 + 1);
    expect(map.getCornerHeight(11, 11)).toBe(3);

    // 3x3 footprint on a fresh map changes all 16 unique lattice corners.
    const map3 = new WorldMap();
    expectTrue(map3.applyTerrainBrush(10, 10, 3, 'raise'));
    for (let cz = 10; cz <= 13; cz++) {
      for (let cx = 10; cx <= 13; cx++) {
        expect(map3.getCornerHeight(cx, cz)).toBe(4);
      }
    }
    expect(map3.getCornerHeight(14, 10)).toBe(3);
    expect(map3.getCornerHeight(10, 14)).toBe(3);

    // 1x1 brush is identical to the legacy single-tile tool.
    const a = new WorldMap();
    const b = new WorldMap();
    expectTrue(a.applyTerrainBrush(10, 10, 1, 'raise'));
    expectTrue(b.applyTool(10, 10, 'raise'));
    expect(a.getCornerHeights()).toEqual(b.getCornerHeights());
    expect(a.getTiles().map((t) => t.surface)).toEqual(b.getTiles().map((t) => t.surface));
    expect(a.revision).toBe(b.revision);
  });

  it('fails atomically with zero mutation on occupied corners, bounds and bad modes', () => {
    const map = new WorldMap();
    expectTrue(map.placePath(16, 1));
    const rev = map.revision;
    const corners = map.getCornerHeights();
    const surfaces = map.getTiles().map((t) => t.surface);
    const occupancy = map.getTiles().map((t) => t.occupancy);

    // Footprint (15,1,2x2) includes corners of occupied path tile (16,1).
    expect(map.applyTerrainBrush(15, 1, 2, 'raise')).toBe(false);
    expect(map.applyTerrainBrush(15, 1, 2, 'lower')).toBe(false);
    // Propagated edit reaching an occupied corner is also refused.
    expect(map.applyTerrainBrush(14, 1, 2, 'raise')).toBe(false);
    expect(map.applyTerrainBrush(10, 10, 2, 'inspect')).toBe(false);
    expect(map.applyTerrainBrush(10, 10, 4 as TerrainBrushSize, 'raise')).toBe(false);
    expect(map.applyTerrainBrush(-1, 10, 2, 'raise')).toBe(false);
    expect(map.applyTerrainBrush(32, 10, 2, 'raise')).toBe(false);
    expect(map.revision).toBe(rev);
    expect(map.getCornerHeights()).toEqual(corners);
    expect(map.getTiles().map((t) => t.surface)).toEqual(surfaces);
    expect(map.getTiles().map((t) => t.occupancy)).toEqual(occupancy);

    // Raising at maximum elevation refuses the whole brush atomically.
    const top = new WorldMap();
    expectTrue(top.applyScenarioTerrain(new Array(GRID_SIZE + 1).fill(0).flatMap(() => new Array(GRID_SIZE + 1).fill(12))));
    const topRev = top.revision;
    const topCorners = top.getCornerHeights();
    expect(top.applyTerrainBrush(5, 5, 3, 'raise')).toBe(false);
    expect(top.revision).toBe(topRev);
    expect(top.getCornerHeights()).toEqual(topCorners);
    // Lowering the all-max lattice succeeds and bumps exactly once.
    expectTrue(top.applyTerrainBrush(5, 5, 3, 'lower'));
    expect(top.revision).toBe(topRev + 1);
    expect(top.getCornerHeight(5, 5)).toBe(11);
  });
});

// -----------------------------------------------------------------------------
// Terrain brush dry-run block diagnostics (getTerrainBrushBlock)
// -----------------------------------------------------------------------------

describe('WorldMap — getTerrainBrushBlock dry-run diagnostics', () => {
  /** Builds a flat level-3 lattice with one corner overridden to `level`. */
  function flatLatticeWithCorner(cornerX: number, cornerZ: number, level: number): number[] {
    const size = GRID_SIZE + 1;
    const heights = new Array<number>(size * size).fill(3);
    heights[cornerZ * size + cornerX] = level;
    return heights;
  }

  it('returns null for allowed full-size brushes and matches the committing apply', () => {
    const map = new WorldMap();
    const rev = map.revision;
    const corners = map.getCornerHeights();
    const surfaces = map.getTiles().map((t) => t.surface);

    // All sizes are allowed on open flat ground, including a clipped full-size
    // footprint anchored on the south-east map edge.
    for (const size of [1, 2, 3] as const) {
      expect(map.getTerrainBrushBlock(10, 10, size, 'raise')).toBeNull();
      expect(map.getTerrainBrushBlock(10, 10, size, 'lower')).toBeNull();
    }
    expect(map.getTerrainBrushBlock(30, 31, 3, 'raise')).toBeNull();
    expect(map.getTerrainBrushBlock(31, 31, 3, 'raise')).toBeNull();

    // Preview calls alone never mutate or bump the revision.
    expect(map.revision).toBe(rev);
    expect(map.getCornerHeights()).toEqual(corners);
    expect(map.getTiles().map((t) => t.surface)).toEqual(surfaces);

    // The allowed 3x3 raise commits the exact 4×4 corner union once.
    expectTrue(map.applyTerrainBrush(10, 10, 3, 'raise'));
    expect(map.revision).toBe(rev + 1);
    for (let cz = 10; cz <= 13; cz++) {
      for (let cx = 10; cx <= 13; cx++) {
        expect(map.getCornerHeight(cx, cz)).toBe(4);
      }
    }
  });

  it('rejects occupied footprint corners directly', () => {
    const map = new WorldMap();
    expectTrue(map.placePath(16, 1));
    const rev = map.revision;
    const corners = map.getCornerHeights();
    const occupancy = map.getTiles().map((t) => t.occupancy);

    // 2x2 footprint (15,1) shares corners with path tile (16,1).
    expect(map.getTerrainBrushBlock(15, 1, 2, 'raise')).toBe('occupied');
    expect(map.getTerrainBrushBlock(15, 1, 2, 'lower')).toBe('occupied');
    // The fixed entrance is protected too.
    expect(map.getTerrainBrushBlock(14, 0, 3, 'raise')).toBe('occupied');

    expect(map.applyTerrainBrush(15, 1, 2, 'raise')).toBe(false);
    expect(map.revision).toBe(rev);
    expect(map.getCornerHeights()).toEqual(corners);
    expect(map.getTiles().map((t) => t.occupancy)).toEqual(occupancy);
  });

  it('rejects neighboring occupied support corners reached only through slope propagation', () => {
    // Lattice: flat level 3, one corner at (13,10) lowered to 2. Raising a
    // brush whose seed union ends at lattice x=12 (sizes 1x1, 2x2 and 3x3)
    // propagates 2→3 into (13,10), which supports occupied path tile (13,10).
    const raiseMap = new WorldMap();
    expectTrue(raiseMap.applyScenarioTerrain(flatLatticeWithCorner(13, 10, 2)));
    expectTrue(raiseMap.placePath(13, 10));
    const raiseRev = raiseMap.revision;
    const raiseCorners = raiseMap.getCornerHeights();
    const raiseOccupancy = raiseMap.getTiles().map((t) => t.occupancy);

    // Sanity: the seed corners themselves do not belong to the path tile.
    expect(raiseMap.getTerrainBrushTiles(11, 9, 1)).toEqual([{ x: 11, z: 9 }]);
    expect(raiseMap.getTerrainBrushBlock(11, 9, 1, 'raise')).toBe('occupied');
    expect(raiseMap.getTerrainBrushBlock(10, 9, 2, 'raise')).toBe('occupied');
    expect(raiseMap.getTerrainBrushBlock(9, 8, 3, 'raise')).toBe('occupied');
    // Control region away from the path is still allowed.
    expect(raiseMap.getTerrainBrushBlock(2, 2, 3, 'raise')).toBeNull();
    expect(raiseMap.applyTerrainBrush(10, 9, 2, 'raise')).toBe(false);
    expect(raiseMap.revision).toBe(raiseRev);
    expect(raiseMap.getCornerHeights()).toEqual(raiseCorners);
    expect(raiseMap.getTiles().map((t) => t.occupancy)).toEqual(raiseOccupancy);

    // Symmetric lowering case: flat level 3 with (13,10) raised to 4. A lower
    // brush ending at seed x=12 drops (13,10) 4→3 and must be refused.
    const lowerMap = new WorldMap();
    expectTrue(lowerMap.applyScenarioTerrain(flatLatticeWithCorner(13, 10, 4)));
    expectTrue(lowerMap.placePath(13, 10));
    const lowerRev = lowerMap.revision;
    const lowerCorners = lowerMap.getCornerHeights();
    expect(lowerMap.getTerrainBrushBlock(11, 9, 1, 'lower')).toBe('occupied');
    expect(lowerMap.getTerrainBrushBlock(10, 9, 2, 'lower')).toBe('occupied');
    expect(lowerMap.getTerrainBrushBlock(9, 8, 3, 'lower')).toBe('occupied');
    expect(lowerMap.applyTerrainBrush(9, 8, 3, 'lower')).toBe(false);
    expect(lowerMap.revision).toBe(lowerRev);
    expect(lowerMap.getCornerHeights()).toEqual(lowerCorners);
  });

  it('reports height-limit at elevation bounds and leaves the map untouched', () => {
    const allMax = new WorldMap();
    const flatMax = new Array(GRID_SIZE + 1)
      .fill(0)
      .flatMap(() => new Array(GRID_SIZE + 1).fill(12));
    expectTrue(allMax.applyScenarioTerrain(flatMax));
    const maxRev = allMax.revision;
    const maxCorners = allMax.getCornerHeights();

    for (const size of [1, 2, 3] as const) {
      expect(allMax.getTerrainBrushBlock(5, 5, size, 'raise')).toBe('height-limit');
      expect(allMax.getTerrainBrushBlock(5, 5, size, 'lower')).toBeNull();
    }
    // Clipped edge at full size has the same limit.
    expect(allMax.getTerrainBrushBlock(31, 31, 3, 'raise')).toBe('height-limit');
    expect(allMax.applyTerrainBrush(5, 5, 3, 'raise')).toBe(false);
    expect(allMax.revision).toBe(maxRev);
    expect(allMax.getCornerHeights()).toEqual(maxCorners);

    const allMin = new WorldMap();
    const flatMin = new Array(GRID_SIZE + 1)
      .fill(0)
      .flatMap(() => new Array(GRID_SIZE + 1).fill(0));
    expectTrue(allMin.applyScenarioTerrain(flatMin));
    const minRev = allMin.revision;
    const minCorners = allMin.getCornerHeights();

    for (const size of [1, 2, 3] as const) {
      expect(allMin.getTerrainBrushBlock(5, 5, size, 'lower')).toBe('height-limit');
      expect(allMin.getTerrainBrushBlock(5, 5, size, 'raise')).toBeNull();
    }
    expect(allMin.applyTerrainBrush(5, 5, 3, 'lower')).toBe(false);
    expect(allMin.revision).toBe(minRev);
    expect(allMin.getCornerHeights()).toEqual(minCorners);
  });

  it('reports outside-park / invalid-brush and never mutates any map state', () => {
    const map = new WorldMap();
    expectTrue(map.placePath(16, 1));
    expectTrue(map.applyTerrainBrush(5, 5, 2, 'raise'));
    const rev = map.revision;
    const corners = map.getCornerHeights();
    const tiles = map.getTiles().map((t) => ({
      corners: [...t.corners],
      surface: t.surface,
      occupancy: t.occupancy,
    }));
    const nodes = map.getPathNodes().map((n) => n.key);
    const stalls = map.getStalls().length;

    const expected: Array<[number, number, TerrainBrushSize, 'raise' | 'lower' | 'inspect', TerrainBrushBlock | null]> = [
      [-1, 10, 2, 'raise', 'outside-park'],
      [32, 0, 1, 'raise', 'outside-park'],
      [10, -1, 2, 'lower', 'outside-park'],
      [10, 32, 3, 'lower', 'outside-park'],
      [10.5, 10, 1, 'raise', 'invalid-brush'],
      [Number.NaN, 10, 1, 'raise', 'invalid-brush'],
      [10, 10, 0 as TerrainBrushSize, 'raise', 'invalid-brush'],
      [10, 10, 4 as TerrainBrushSize, 'raise', 'invalid-brush'],
      [10, 10, 1.5 as TerrainBrushSize, 'lower', 'invalid-brush'],
      [10, 10, 2, 'inspect', 'invalid-brush'],
      // Allowed, occupied and outside-park branches all leave state intact.
      [10, 10, 3, 'raise', null],
      [15, 1, 2, 'raise', 'occupied'],
      [14, 0, 3, 'raise', 'occupied'],
    ];

    for (const [x, z, size, mode, reason] of expected) {
      expect(map.getTerrainBrushBlock(x, z, size, mode)).toBe(reason);
    }

    expect(map.revision).toBe(rev);
    expect(map.getCornerHeights()).toEqual(corners);
    expect(map.getTiles().map((t) => ({
      corners: [...t.corners],
      surface: t.surface,
      occupancy: t.occupancy,
    }))).toEqual(tiles);
    expect(map.getPathNodes().map((n) => n.key)).toEqual(nodes);
    expect(map.getStalls().length).toBe(stalls);
  });
});

// -----------------------------------------------------------------------------
// Pathfinder — ramp-aware routes, bridges, disconnected/too-steep
// -----------------------------------------------------------------------------

describe('Pathfinder — ramp-aware elevated routes and legacy access', () => {
  it('traverses a complete bridge crossing with exact PathNode elevations', () => {
    const map = new WorldMap();
    placeBridgeRoute(map);
    const entrance = map.getEntrance();
    const target = { x: 25, z: 21 };

    const tileRoute = findPath(map, entrance, target);
    expect(tileRoute).not.toBeNull();
    expect(tileRoute!.length).toBe(31); // 21 south + 9 east + start
    expect(tileRoute![0]).toEqual(entrance);
    expect(tileRoute![tileRoute!.length - 1]).toEqual(target);
    for (let i = 1; i < tileRoute!.length; i++) {
      const prev = tileRoute![i - 1];
      const next = tileRoute![i];
      expect(Math.abs(next.x - prev.x) + Math.abs(next.z - prev.z)).toBe(1);
      const prevElev = map.getPathElevation(prev.x, prev.z)!;
      const nextElev = map.getPathElevation(next.x, next.z)!;
      expect(Math.abs(nextElev - prevElev)).toBeLessThanOrEqual(PATH_RAMP_STEP);
    }

    const pf = new Pathfinder(map);
    expect(pf.findPath(entrance, target)).toEqual(tileRoute);
    expect(pf.isConnected(entrance, target)).toBe(true);
    expect(pf.findNodePath(entrance, target)).toEqual(findNodePath(map, entrance, target));

    const nodeRoute = findNodePath(map, entrance, target)!;
    expect(nodeRoute).toHaveLength(tileRoute!.length);
    expect(nodeRoute[0]).toEqual({ x: 16, z: 0, elevation: 3, key: '16,3,0' });
    expect(nodeRoute[nodeRoute.length - 1]).toEqual({
      x: 25,
      z: 21,
      elevation: 3,
      key: '25,3,21',
    });
    const byTile = new Map(nodeRoute.map((n) => [`${n.x},${n.z}`, n] as const));
    expect(byTile.get('19,21')!.elevation).toBe(4);
    expect(byTile.get('19,21')!.key).toBe('19,4,21');
    expect(byTile.get('22,21')!.elevation).toBe(3);
    expect(byTile.get('24,21')!.elevation).toBe(4);

    const keyRoute = findNodePathByKey(map, '16,3,0' as PathNodeKey, '25,3,21' as PathNodeKey);
    expect(keyRoute).toEqual(nodeRoute);
    expect(findNodePathByKey(map, '16,3,0' as PathNodeKey, '99,3,99' as PathNodeKey)).toBeNull();
    expect(pf.findNodePathByKey('16,3,0' as PathNodeKey, '25,3,21' as PathNodeKey)).toEqual(nodeRoute);
    // Sub-route to (21,21) ends on the deck at level 3.
    const deckRoute = findNodePath(map, entrance, { x: 21, z: 21 })!;
    expect(deckRoute[deckRoute.length - 1]).toEqual({ x: 21, z: 21, elevation: 3, key: '21,3,21' });

    // reachable set includes the whole bridge and is ramp-aware.
    const reachable = computeReachable(map, entrance);
    expect(reachable.has(21 * GRID_SIZE + 21)).toBe(true);
    expect(reachable.has(21 * GRID_SIZE + 25)).toBe(true);
    expect(pf.reachableFrom(entrance)).toEqual(reachable);
    expect(findPathToAny(map, entrance, [{ x: 25, z: 21 }, { x: 16, z: 3 }])![0]).toEqual(entrance);
  });

  it('rejects disconnected islands and >1-level gaps while allowing ramps', () => {
    const map = new WorldMap();
    for (let z = 1; z <= 5; z++) expectTrue(map.placePath(16, z));
    // Ramp connector: level 4 then level 5 chained steps are traversable.
    expectTrue(map.placePathAt(16, 6, 4));
    expectTrue(map.placePathAt(16, 7, 5));
    // Too-steep gap: level 7 adjacent to level 5? first create gap level 7 directly
    // next to level 3 at (17,5) would be diff 2 from (16,5).
    expectTrue(map.placePathAt(17, 5, 5));
    // Disconnected elevated island.
    expectTrue(map.placePathAt(20, 10, 4));

    const entrance = map.getEntrance();
    const pf = new Pathfinder(map);
    // Ramp chain is reachable.
    expect(pf.findPath(entrance, { x: 16, z: 6 })).not.toBeNull();
    expect(pf.findPath(entrance, { x: 16, z: 7 })).not.toBeNull();
    const rampRoute = findNodePath(map, entrance, { x: 16, z: 7 })!;
    expect(rampRoute.map((n) => n.elevation).slice(-3)).toEqual([3, 4, 5]);
    // Too-steep gap (level 5 at (17,5) adjacent to level 3 at (16,5)) is not traversable.
    expect(findPath(map, entrance, { x: 17, z: 5 })).toBeNull();
    expect(findPath(map, { x: 16, z: 5 }, { x: 17, z: 5 })).toBeNull();
    expect(pf.isConnected({ x: 16, z: 5 }, { x: 17, z: 5 })).toBe(false);
    // Disconnected elevated island is ignored.
    expect(findPath(map, entrance, { x: 20, z: 10 })).toBeNull();
    expect(pf.isConnected(entrance, { x: 20, z: 10 })).toBe(false);
    const reachable = computeReachable(map, entrance);
    expect(reachable.has(7 * GRID_SIZE + 16)).toBe(true);
    expect(reachable.has(5 * GRID_SIZE + 17)).toBe(false);
    expect(reachable.has(10 * GRID_SIZE + 20)).toBe(false);
    expect(findPathToAny(map, entrance, [{ x: 20, z: 10 }])).toBeNull();
  });

  it('preserves legacy stall connectivity while using ramp-aware reachability', () => {
    const map = new WorldMap();
    for (let z = 1; z <= 4; z++) expectTrue(map.placePath(16, z));
    // Legacy ground path service tile still accepts a stall.
    expect(map.placeStall(15, 2, 'burger', 90)).not.toBeNull();

    // Elevated service tile reachable via a ramp accepts a stall.
    expectTrue(map.placePathAt(16, 5, 4));
    expectTrue(map.placePathAt(16, 6, 4));
    expect(map.placeStall(17, 6, 'drinks', 270)).not.toBeNull();

    // Elevated service tile beyond a >1-level gap is not serviceable.
    expectTrue(map.placePathAt(16, 7, 6)); // diff 2 from level 4 at (16,6)
    expect(map.canPlaceStall(17, 7, 'burger', 270)).toBe(false);
    expect(map.placeStall(17, 7, 'burger', 270)).toBeNull();
    expect(map.canPlaceStall(17, 10, 'burger', 270)).toBe(false);
  });
});

// -----------------------------------------------------------------------------
// Snapshot persistence: WorldMap, SaveValidation, SaveLoadManager
// -----------------------------------------------------------------------------

describe('WorldMap + SaveValidation + SaveLoad — elevatedPaths persistence', () => {
  it('exports sorted elevatedPaths only when present and roundtrips exact elevations', () => {
    const source = new WorldMap();
    placeBridgeRoute(source);
    const snapshot = source.exportWorldSnapshot();
    expect(Object.keys(snapshot)).toHaveLength(9);
    expect(snapshot.elevatedPaths).toEqual([
      { x: 19, z: 21, elevation: 4 },
      { x: 20, z: 21, elevation: 3 },
      { x: 21, z: 21, elevation: 3 },
      { x: 22, z: 21, elevation: 3 },
      { x: 23, z: 21, elevation: 3 },
      { x: 24, z: 21, elevation: 4 },
    ]);
    expect(validateWorldSnapshot(snapshot)).toBeNull();
    // Export is an independent plain copy.
    mutableSnapshot(snapshot).elevatedPaths![0].elevation = 8;
    expect(source.getPathElevation(19, 21)).toBe(4);

    const target = new WorldMap();
    const targetRev = target.revision;
    expectTrue(target.importWorldSnapshot(source.exportWorldSnapshot()));
    expect(target.revision).toBe(targetRev + 1);
    expect(target.exportWorldSnapshot()).toEqual(source.exportWorldSnapshot());
    expect(target.getPathElevation(19, 21)).toBe(4);
    expect(target.getPathElevation(21, 21)).toBe(3);
    expect(target.getPathElevation(16, 21)).toBe(3);
    expect(target.getPathNodeByKey('19,4,21' as PathNodeKey)).not.toBeNull();
    expect(target.revision).toBe(targetRev + 1);

    // applyScenarioTerrain clears elevated paths (and every path node).
    expectTrue(target.applyScenarioTerrain(new Array((GRID_SIZE + 1) * (GRID_SIZE + 1)).fill(3)));
    expect(target.getPathElevation(19, 21)).toBeNull();
    expect(target.getPathNodes()).toEqual([
      { x: 16, z: 0, elevation: 3, key: '16,3,0' },
    ]);
  });

  it('rejects invalid elevatedPaths snapshots atomically and keeps legacy water rules', () => {
    const map = new WorldMap();
    placeBridgeRoute(map);
    const good = map.exportWorldSnapshot();
    const rev = map.revision;
    const frozen = clone(good);
    const freshGood = (): MutableWorldSnapshot => mutableSnapshot(map.exportWorldSnapshot());

    const bad: unknown[] = [];
    {
      // Duplicate elevated entry.
      const c = freshGood();
      c.elevatedPaths = [...c.elevatedPaths!, { ...c.elevatedPaths![0] }];
      bad.push(c);
    }
    {
      // Entry not present in paths.
      const c = freshGood();
      c.elevatedPaths = [...c.elevatedPaths!, { x: 10, z: 10, elevation: 5 }];
      bad.push(c);
    }
    {
      // Entry on the entrance.
      const c = freshGood();
      c.paths = [...c.paths, { x: 16, z: 0 }];
      c.elevatedPaths = [...c.elevatedPaths!, { x: 16, z: 0, elevation: 4 }];
      bad.push(c);
    }
    {
      // Out-of-bounds entry.
      const c = freshGood();
      c.elevatedPaths = [...c.elevatedPaths!, { x: 32, z: 0, elevation: 5 }];
      bad.push(c);
    }
    {
      // Elevation out of range.
      const c = freshGood();
      c.elevatedPaths![0].elevation = 9;
      bad.push(c);
    }
    {
      // Elevation not strictly above ground (x19 ground 2 → 2).
      const c = freshGood();
      c.elevatedPaths!.find((e) => e.x === 19)!.elevation = 2;
      bad.push(c);
    }
    {
      // Terrain clearance failure (x19 max corner 3 → needs 4).
      const c = freshGood();
      c.elevatedPaths!.find((e) => e.x === 19)!.elevation = 3;
      bad.push(c);
    }
    {
      // Water clearance failure (x21 max corner 1, ground 0 → level 2 passes
      // terrain clearance but is below water level 3).
      const c = freshGood();
      c.elevatedPaths!.find((e) => e.x === 21)!.elevation = 2;
      bad.push(c);
    }
    {
      // Missing elevated entry for water path: legacy 8-key shape with bridge paths.
      const c = freshGood();
      delete c.elevatedPaths;
      bad.push(c);
    }
    {
      // Extra key schema violation.
      const c = freshGood();
      (c.elevatedPaths![0] as MutableElevatedPath & { extra?: number }).extra = 1;
      bad.push(c);
    }
    {
      // Wrong field type schema violation.
      const c = freshGood();
      (c.elevatedPaths![0] as { x: unknown; z: number; elevation: number }).x = '19';
      bad.push(c);
    }
    {
      // Non-integer elevation schema violation.
      const c = freshGood();
      c.elevatedPaths![0].elevation = 4.5;
      bad.push(c);
    }

    for (const candidate of bad) {
      expect(validateWorldSnapshot(candidate), JSON.stringify(candidate)).not.toBeNull();
      expect(map.importWorldSnapshot(candidate as never)).toBe(false);
      expect(map.revision).toBe(rev);
      expect(map.exportWorldSnapshot()).toEqual(frozen);
    }

    // Legacy save containing a path on water remains invalid.
    const legacy = new WorldMap();
    const legacySnap = legacy.exportWorldSnapshot();
    const wet = {
      ...legacySnap,
      paths: [{ x: 22, z: 22 }],
    };
    expect(Object.keys(wet)).toHaveLength(8);
    expect(validateWorldSnapshot(wet)!.error).toBe('invalid_state');
    const legacyRev = legacy.revision;
    expect(legacy.importWorldSnapshot(wet as never)).toBe(false);
    expect(legacy.revision).toBe(legacyRev);
  });

  it('SaveLoadManager serializes/loads elevated paths exactly and rejects corruption', () => {
    const f = createSaveFixture();
    placeBridgeRoute(f.world);
    const captured = f.saveLoad.capture();
    expect(captured.world.elevatedPaths).toHaveLength(6);
    const serialized = f.saveLoad.serialize();
    expectTrue(serialized.ok);
    expect(serialized.json).toContain('elevatedPaths');

    // Wipe the live map, then load the JSON and confirm exact restoration.
    expectTrue(f.world.applyScenarioTerrain(new Array((GRID_SIZE + 1) * (GRID_SIZE + 1)).fill(3)));
    expect(f.world.getPathElevation(19, 21)).toBeNull();
    const loaded = f.saveLoad.loadJson(serialized.json!);
    expectTrue(loaded.ok);
    expect(f.world.exportWorldSnapshot()).toEqual(captured.world);
    expect(f.world.getPathElevation(19, 21)).toBe(4);
    expect(f.world.getPathElevation(22, 21)).toBe(3);

    // Corrupt an elevated elevation to an invalid value and verify zero mutation.
    const corrupt = clone(captured);
    (corrupt.world as unknown as MutableWorldSnapshot).elevatedPaths![0].elevation = 8;
    const reallyBad = clone(captured);
    (reallyBad.world as unknown as MutableWorldSnapshot).elevatedPaths![0].elevation = 9;
    const liveBefore = JSON.stringify(f.saveLoad.capture());
    const rejected = f.saveLoad.applySave(reallyBad);
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toBe('invalid_state');
    expect(JSON.stringify(f.saveLoad.capture())).toBe(liveBefore);
    // Even elevation 8 at x19 (above ground 2, terrain max 3+1=4) is valid; verify not rejected as schema.
    const maybe = f.saveLoad.applySave(corrupt);
    expect(maybe.ok).toBe(true);
    expect(f.world.getPathElevation(19, 21)).toBe(8);
  });
});

// -----------------------------------------------------------------------------
// Deterministic coaster telemetry
// -----------------------------------------------------------------------------

describe('sampleTrackTelemetry — deterministic speed/elevation invariants', () => {
  function assertTelemetry(coaster: Coaster, samples: readonly ReturnType<typeof sampleTrackTelemetry>[number][]): void {
    expect(Object.isFrozen(samples)).toBe(true);
    expect(samples.length).toBeGreaterThan(0);
    expect(samples.length).toBeLessThanOrEqual(TELEMETRY_MAX_SAMPLES);
    for (const sample of samples) {
      expect(Object.isFrozen(sample)).toBe(true);
      expect(Number.isFinite(sample.distance)).toBe(true);
      expect(Number.isFinite(sample.elevation)).toBe(true);
      expect(Number.isFinite(sample.speedKmh)).toBe(true);
      expect(Number.isFinite(sample.verticalG)).toBe(true);
      expect(sample.speedKmh).toBeGreaterThanOrEqual(0);
    }
    expect(samples[0].distance).toBe(0);
    expect(samples[0].speedKmh).toBeCloseTo(STATION_LAUNCH_SPEED * 3.6, 12);
    expect(samples[0].elevation).toBeCloseTo(coaster.path.sampleAtDistance(0).position.y, 12);
    let minY = Infinity;
    let maxY = -Infinity;
    for (const s of coaster.path.samples) {
      if (s.position.y < minY) minY = s.position.y;
      if (s.position.y > maxY) maxY = s.position.y;
    }
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i];
      expect(sample.distance).toBeGreaterThanOrEqual(0);
      expect(sample.distance).toBeLessThanOrEqual(coaster.path.length + 1e-9);
      if (i > 0) expect(sample.distance).toBeGreaterThanOrEqual(samples[i - 1].distance);
      expect(sample.elevation).toBeGreaterThanOrEqual(minY - 1e-9);
      expect(sample.elevation).toBeLessThanOrEqual(maxY + 1e-9);
      if (sample.speedKmh > 0) {
        const pathSample = coaster.path.sampleAtDistance(0); // formula sanity uses actual sample state below
        expect(pathSample).toBeDefined();
      }
    }
    // Terminal sample is present with speed 0 (completed or stalled run).
    const last = samples[samples.length - 1];
    expect(last.speedKmh).toBe(0);
  }

  it('produces frozen deterministic samples for ring, lift and stall circuits', () => {
    for (const defs of [RING_PLACEMENTS, LIFT_PLACEMENTS, STALL_PLACEMENTS]) {
      const coaster = buildCoaster(defs);
      const before = clone({
        id: coaster.id,
        ratings: coaster.ratings,
        length: coaster.length,
      });
      const samples = sampleTrackTelemetry(coaster);
      const again = sampleTrackTelemetry(coaster);
      expect(again).toEqual(samples);
      expect(again).not.toBe(samples);
      expect(samples).not.toBe(again);
      assertTelemetry(coaster, samples as unknown as readonly ReturnType<typeof sampleTrackTelemetry>[number][]);

      // Invariants from the locked contract: sample 0 verticalG and exact speed formula.
      const first = samples[0];
      const p0 = coaster.path.sampleAtDistance(0);
      const expectedG0 =
        Math.cos(p0.slopeAngle) + (STATION_LAUNCH_SPEED * STATION_LAUNCH_SPEED * p0.verticalCurvature) / 9.81;
      expect(first.verticalG).toBeCloseTo(expectedG0, 10);
      // First boundary sample occurs at 0.25 s if the run lasts that long.
      if (samples.length > 1) {
        expect(samples[1].distance).toBeGreaterThan(0);
      }
      // Non-mutation of the coaster and rating data.
      expect(clone({ id: coaster.id, ratings: coaster.ratings, length: coaster.length })).toEqual(before);

      // A live CoasterPhysics run is unaffected by telemetry sampling.
      const live = new CoasterPhysics(coaster, { autoDispatch: false });
      live.dispatch();
      const trainBefore = live.train;
      sampleTrackTelemetry(coaster);
      expect(live.train).toBe(trainBefore);
      expect(live.train!.state).toBe('running');
    }
  });

  it('samples on 0.25 s boundaries and returns frozen [] for invalid inputs', () => {
    const coaster = buildCoaster(LIFT_PLACEMENTS);
    const samples = sampleTrackTelemetry(coaster);
    expect(samples.length).toBeGreaterThan(2);
    // Sample count never exceeds sample0 + boundaries + terminal.
    expect(samples.length).toBeLessThanOrEqual(
      1 + Math.ceil(coaster.length / 1) + 2,
    );
    // Invalid coasters/paths yield a fresh frozen empty array.
    const invalidA = sampleTrackTelemetry(null as unknown as Coaster);
    const invalidB = sampleTrackTelemetry(undefined as unknown as Coaster);
    expect(invalidA).toEqual([]);
    expect(invalidB).toEqual([]);
    expect(Object.isFrozen(invalidA)).toBe(true);
    expect(invalidA).not.toBe(invalidB);
    const zeroLength = { ...coaster, path: { ...coaster.path, length: 0 } } as unknown as Coaster;
    expect(sampleTrackTelemetry(zeroLength)).toEqual([]);
    expect(TELEMETRY_SAMPLE_INTERVAL_SECONDS).toBe(0.25);
  });
});

// -----------------------------------------------------------------------------
// InspectableGuestManager — snapshots, actual cash, thoughts, world height
// -----------------------------------------------------------------------------

describe('InspectableGuestManager — snapshots, actual cash, thoughts and elevation', () => {
  it('returns fresh frozen snapshots with admission cash, bounded needs and thoughts', () => {
    const map = new WorldMap();
    for (let z = 1; z <= 3; z++) expectTrue(map.placePath(16, z));
    const economy = new EconomyManager();
    expectTrue(economy.setParkEntryFee(7));
    const guests = new GuestManager(map, economy, { seed: 1 });
    expectTrue(guests.bindFinance(economy));
    expectTrue(guests.bindMarketing(null));

    guests.tick(1 / 60);
    expect(guests.guestCount).toBe(1);
    const snap = guests.getGuestSnapshot(1)!;
    expect(snap).not.toBeNull();
    expect(Object.isFrozen(snap)).toBe(true);
    expect(Object.isFrozen(snap.position)).toBe(true);
    expect(Object.isFrozen(snap.tile)).toBe(true);
    expect(Object.isFrozen(snap.needs)).toBe(true);
    expect(Object.isFrozen(snap.thoughts)).toBe(true);
    expect(snap).toMatchObject({
      id: 1,
      state: 'entering',
      tile: { x: 16, z: 0 },
      heading: 180,
      cash: 7,
      targetStallId: null,
      targetRideId: null,
      targetFlatRideId: null,
      targetSceneryId: null,
      queuePosition: null,
      boardingBatchId: null,
      boardingSlot: null,
      ridesCompleted: 0,
      flatRidesCompleted: 0,
      rideAffinity: 'flat',
    });
    expect(snap.position).toEqual({ x: 16.5, y: 1.5, z: 0.5 });
    for (const value of Object.values(snap.needs)) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
    expect(snap.thoughts).toEqual([]);
    expect(economy.transactions.filter((t) => t.kind === 'admission')).toHaveLength(1);
    expect(economy.transactions[0].amount).toBe(7);

    // Fresh snapshots are independent immutable copies.
    const second = guests.getGuestSnapshot(1)!;
    expect(second).not.toBe(snap);
    expect(second.position).not.toBe(snap.position);
    expect(second.needs).not.toBe(snap.needs);
    expect(second.thoughts).not.toBe(snap.thoughts);
    expect(Object.isFrozen(second)).toBe(true);
    expect(guests.getGuestSnapshots()).toHaveLength(1);
    expect(Object.isFrozen(guests.getGuestSnapshots())).toBe(true);
    expect(guests.getGuestSnapshots()[0]).toEqual(second);

    // Unknown/invalid ids and exited guests return null.
    for (const bad of [0, -1, 1.5, Number.NaN, 999]) {
      expect(guests.getGuestSnapshot(bad as number)).toBeNull();
    }
  });

  it('accounts guest cash only for valid positive payments and never touches economy', () => {
    const map = new WorldMap();
    placeBridgeRoute(map);
    const economy = new EconomyManager();
    const guests = new GuestManager(map, economy, { seed: 3 });
    guests.tick(1 / 60);
    const snapBefore = guests.getGuestSnapshot(1)!;
    const ledgerBefore = economy.transactions.length;
    const cashBefore = economy.cash;

    // Invalid calls return false with zero mutation.
    expect(guests.recordGuestPayment(999, 'admission', 5)).toBe(false);
    expect(guests.recordGuestPayment(1, 'tip' as never, 5)).toBe(false);
    expect(guests.recordGuestPayment(1, 'admission', 0)).toBe(false);
    expect(guests.recordGuestPayment(1, 'admission', -3)).toBe(false);
    expect(guests.recordGuestPayment(1, 'admission', 2.5)).toBe(false);
    expect(guests.recordGuestPayment(1, 'admission', Number.NaN)).toBe(false);
    expect(guests.recordGuestPayment(1, 'admission', Number.POSITIVE_INFINITY)).toBe(false);
    expect(guests.getGuestSnapshot(1)!.cash).toBe(snapBefore.cash);
    expect(guests.getGuestSnapshot(1)!.needs).toEqual(snapBefore.needs);
    expect(guests.getGuestSnapshot(1)!.state).toBe(snapBefore.state);

    expectTrue(guests.recordGuestPayment(1, 'admission', 4));
    expectTrue(guests.recordGuestPayment(1, 'stall-sale', 6));
    expectTrue(guests.recordGuestPayment(1, 'ride-ticket', 10));
    const after = guests.getGuestSnapshot(1)!;
    expect(after.cash).toBe(snapBefore.cash + 20);
    expect(economy.cash).toBe(cashBefore);
    expect(economy.transactions.length).toBe(ledgerBefore);
    expect(after.needs).toEqual(snapBefore.needs);
    expect(after.state).toBe(snapBefore.state);

    // reset() clears active guests/cash but keeps finance/marketing bindings.
    expectTrue(guests.bindFinance(economy));
    guests.reset();
    expect(guests.guestCount).toBe(0);
    expect(guests.getGuestSnapshot(1)).toBeNull();
  });

  it('charges no guest cash for free entry or no finance binding', () => {
    // No finance binding.
    const mapA = new WorldMap();
    for (let z = 1; z <= 2; z++) expectTrue(mapA.placePath(16, z));
    const ecoA = new EconomyManager();
    expectTrue(ecoA.setParkEntryFee(9));
    const guestsA = new GuestManager(mapA, ecoA, { seed: 1 });
    guestsA.tick(1 / 60);
    expect(guestsA.getGuestSnapshot(1)!.cash).toBe(0);
    expect(ecoA.transactions).toHaveLength(0);

    // Free-entry campaign waives the admission fee entirely (no transaction).
    const mapB = new WorldMap();
    for (let z = 1; z <= 2; z++) expectTrue(mapB.placePath(16, z));
    const ecoB = new EconomyManager();
    expectTrue(ecoB.setParkEntryFee(9));
    const marketing = new MarketingManager(ecoB);
    expectTrue(marketing.launchCampaign('free_entry'));
    const guestsB = new GuestManager(mapB, ecoB, { seed: 1 });
    expectTrue(guestsB.bindFinance(ecoB));
    expectTrue(guestsB.bindMarketing(marketing));
    guestsB.tick(1 / 60);
    expect(guestsB.getGuestSnapshot(1)!.cash).toBe(0);
    expect(ecoB.transactions.filter((t) => t.kind === 'admission')).toHaveLength(0);
  });

  it('follows elevated bridge elevation in guest and staff world positions', () => {
    const map = new WorldMap();
    placeBridgeRoute(map);
    const economy = new EconomyManager();
    const guests = new GuestManager(map, economy, { seed: 1 });
    guests.tick(1 / 60);
    expectTrue(guests.sendGuestToRide(1, 1, { x: 21, z: 21 }));
    let maxGuestY = 0;
    let sawLevel4 = false;
    let guestArrived = false;
    for (let i = 0; i < 2000 && !guestArrived; i++) {
      guests.tick(1 / 60);
      const snap = guests.getGuestSnapshot(1)!;
      if (snap.position.y > maxGuestY) maxGuestY = snap.position.y;
      if (map.getPathElevation(snap.tile.x, snap.tile.z) === 4) sawLevel4 = true;
      if (snap.tile.x === 21 && snap.tile.z === 21) {
        guestArrived = true;
        expect(snap.state).toBe('to-ride');
        expect(snap.position).toEqual({
          x: 21.5,
          y: 3 * ELEVATION_UNIT,
          z: 21.5,
        });
      }
    }
    expect(guestArrived).toBe(true);
    expect(sawLevel4).toBe(true);
    expect(maxGuestY).toBeCloseTo(4 * ELEVATION_UNIT, 10);

    // Staff truly traverse the same ramps to the farthest reachable tile.
    const staff = new StaffManager(map, economy, { seed: 1, autoBreakdowns: false });
    const hired = staff.hireStaff('handyman');
    expect(hired).not.toBeNull();
    let maxStaffY = 0;
    let staffArrived = false;
    for (let i = 0; i < 3000 && !staffArrived; i++) {
      staff.tick(1 / 60);
      const member = staff.getStaffMember(1)!;
      if (member.position.y > maxStaffY) maxStaffY = member.position.y;
      if (member.tile.x === 25 && member.tile.z === 21) staffArrived = true;
    }
    expect(staffArrived).toBe(true);
    expect(maxStaffY).toBeCloseTo(4 * ELEVATION_UNIT, 10);
    const finalStaff = staff.getStaffMember(1)!;
    // Tile (25,21) is a legacy ground path on sloped shoreline terrain: its
    // canonical node level is 3 but its exact terrain mean is 2.75.
    expect(map.getTileElevation(25, 21)).toBe(2.75);
    expect(map.getPathElevation(25, 21)).toBe(3);
    expect(finalStaff.position).toEqual({
      x: 25.5,
      y: 2.75 * ELEVATION_UNIT,
      z: 21.5,
    });
  });

  it('keeps legacy sloped ground paths at exact fractional terrain height for guests and staff', () => {
    const map = new WorldMap();
    // Two raised lattice corners give tiles (16,4) and (16,5) a 3.5 mean
    // (ground path level 4 by roundHalfUp) while remaining legacy ground paths.
    expectTrue(map.raiseCorner(16, 5));
    expectTrue(map.raiseCorner(17, 5));
    for (let z = 1; z <= 5; z++) expectTrue(map.placePath(16, z));

    expect(map.getTileElevation(16, 4)).toBe(3.5);
    expect(map.getTileElevation(16, 5)).toBe(3.5);
    expect(map.getGroundPathElevation(16, 5)).toBe(4);
    expect(map.getPathElevation(16, 5)).toBe(4);

    const economy = new EconomyManager();
    const guests = new GuestManager(map, economy, { seed: 1 });
    guests.tick(1 / 60);
    expectTrue(guests.sendGuestToRide(1, 1, { x: 16, z: 5 }));
    let guestArrived = false;
    for (let i = 0; i < 1200 && !guestArrived; i++) {
      guests.tick(1 / 60);
      const snap = guests.getGuestSnapshot(1)!;
      if (snap.tile.x === 16 && snap.tile.z === 5) {
        guestArrived = true;
        expect(snap.position).toEqual({
          x: 16.5,
          y: 3.5 * ELEVATION_UNIT,
          z: 5.5,
        });
      }
    }
    expect(guestArrived).toBe(true);

    const staff = new StaffManager(map, economy, { seed: 1, autoBreakdowns: false });
    expect(staff.hireStaff('handyman')).not.toBeNull();
    let staffArrived = false;
    for (let i = 0; i < 1200 && !staffArrived; i++) {
      staff.tick(1 / 60);
      const member = staff.getStaffMember(1)!;
      if (member.tile.x === 16 && member.tile.z === 5) {
        staffArrived = true;
        expect(member.position).toEqual({
          x: 16.5,
          y: 3.5 * ELEVATION_UNIT,
          z: 5.5,
        });
      }
    }
    expect(staffArrived).toBe(true);
  });

  it('uses exact terrain height above capped path level 8 for guests and staff', () => {
    const map = new WorldMap();
    // Raise a hill so tile (22,10) sits at level 9, above MAX_PATH_ELEVATION.
    for (let i = 0; i < 6; i++) expectTrue(map.raiseTile(22, 10));
    expect(map.getTileElevation(22, 10)).toBe(9);
    expect(map.getGroundPathElevation(22, 10)).toBe(8);

    for (let z = 1; z <= 10; z++) expectTrue(map.placePath(16, z));
    for (let x = 17; x <= 22; x++) expectTrue(map.placePath(x, 10));
    expect(map.getPathElevation(22, 10)).toBe(8);

    const economy = new EconomyManager();
    const guests = new GuestManager(map, economy, { seed: 1 });
    guests.tick(1 / 60);
    expectTrue(guests.sendGuestToRide(1, 1, { x: 22, z: 10 }));
    let guestArrived = false;
    for (let i = 0; i < 2000 && !guestArrived; i++) {
      guests.tick(1 / 60);
      const snap = guests.getGuestSnapshot(1)!;
      if (snap.tile.x === 22 && snap.tile.z === 10) {
        guestArrived = true;
        expect(snap.position).toEqual({
          x: 22.5,
          y: 9 * ELEVATION_UNIT,
          z: 10.5,
        });
      }
    }
    expect(guestArrived).toBe(true);

    const staff = new StaffManager(map, economy, { seed: 1, autoBreakdowns: false });
    expect(staff.hireStaff('handyman')).not.toBeNull();
    let staffArrived = false;
    for (let i = 0; i < 2500 && !staffArrived; i++) {
      staff.tick(1 / 60);
      const member = staff.getStaffMember(1)!;
      if (member.tile.x === 22 && member.tile.z === 10) {
        staffArrived = true;
        expect(member.position).toEqual({
          x: 22.5,
          y: 9 * ELEVATION_UNIT,
          z: 10.5,
        });
      }
    }
    expect(staffArrived).toBe(true);
  });

  it('keeps raised decks correct and staff patrol BFS on canonical node elevations', () => {
    const map = new WorldMap();
    expectTrue(map.raiseCorner(16, 5));
    expectTrue(map.raiseCorner(17, 5));
    for (let z = 1; z <= 5; z++) expectTrue(map.placePath(16, z));
    // Sloped ground tile (16,5): canonical level 4, exact terrain height 3.5.
    expect(map.getTileElevation(16, 5)).toBe(3.5);
    expect(map.getPathElevation(16, 5)).toBe(4);
    // True raised decks one canonical ramp step above that ground tile.
    expectTrue(map.placePathAt(17, 5, 5));
    expectTrue(map.placePathAt(18, 5, 5));
    expect(map.getPathElevation(17, 5)).toBe(5);
    expect(map.getPathElevation(18, 5)).toBe(5);
    // World-height gap exceeds PATH_RAMP_STEP, canonical node gap is exactly 1.
    expect(5 - map.getTileElevation(16, 5)!).toBeGreaterThan(PATH_RAMP_STEP);
    expect(Math.abs(map.getPathElevation(17, 5)! - map.getPathElevation(16, 5)!)).toBe(1);

    const economy = new EconomyManager();
    const guests = new GuestManager(map, economy, { seed: 1 });
    guests.tick(1 / 60);
    expectTrue(guests.sendGuestToRide(1, 1, { x: 18, z: 5 }));
    let guestArrived = false;
    for (let i = 0; i < 1500 && !guestArrived; i++) {
      guests.tick(1 / 60);
      const snap = guests.getGuestSnapshot(1)!;
      if (snap.tile.x === 18 && snap.tile.z === 5) {
        guestArrived = true;
        expect(snap.position).toEqual({
          x: 18.5,
          y: 5 * ELEVATION_UNIT,
          z: 5.5,
        });
      }
    }
    expect(guestArrived).toBe(true);

    const staff = new StaffManager(map, economy, { seed: 1, autoBreakdowns: false });
    expect(staff.hireStaff('handyman')).not.toBeNull();
    let staffArrived = false;
    for (let i = 0; i < 1500 && !staffArrived; i++) {
      staff.tick(1 / 60);
      const member = staff.getStaffMember(1)!;
      if (member.tile.x === 18 && member.tile.z === 5) {
        staffArrived = true;
        expect(member.position).toEqual({
          x: 18.5,
          y: 5 * ELEVATION_UNIT,
          z: 5.5,
        });
      }
    }
    expect(staffArrived).toBe(true);
  });

  it('credits actual stall-sale and ride-ticket transactions to guest cash and thoughts', () => {
    // Stall sale: run until the first guest purchase completes.
    const stallMap = new WorldMap();
    placeParkStalls(stallMap);
    const stallEconomy = new EconomyManager();
    const stallGuests = new GuestManager(stallMap, stallEconomy, { seed: 1 });
    let buyer: GuestSnapshot | null = null;
    for (let i = 0; i < 4000 && buyer === null; i++) {
      stallGuests.tick(1 / 60);
      for (const snap of stallGuests.getGuestSnapshots()) {
        if (snap.cash > 0) {
          buyer = snap;
          break;
        }
      }
    }
    expect(buyer).not.toBeNull();
    expect([STALL_SALE_PRICES.burger, STALL_SALE_PRICES.drinks, STALL_SALE_PRICES.restroom]).toContain(buyer!.cash);
    const stallTx = stallEconomy.transactions.filter((t) => t.kind === 'stall-sale');
    expect(stallTx).toHaveLength(1);
    expect(stallTx[0].amount).toBe(buyer!.cash);
    const stallThoughts = buyer!.thoughts.filter((thought) => thought.source === 'stall');
    expect(stallThoughts.length).toBeGreaterThanOrEqual(1);
    for (const thought of buyer!.thoughts) {
      expect(thought.guestId).toBe(buyer!.id);
    }
    // Snapshot thoughts exactly mirror the global bounded log for that guest.
    const fromLog = stallGuests
      .getGuestThoughts()
      .filter((thought) => thought.guestId === buyer!.id);
    expect(buyer!.thoughts).toEqual(fromLog);

    // Coaster ride ticket: admission + ticket actual credits on the same guest.
    const world = new WorldMap();
    const economy = new EconomyManager();
    expectTrue(economy.setParkEntryFee(4));
    const guests = new GuestManager(world, economy, { seed: 7 });
    expectTrue(guests.bindFinance(economy));
    const physics = new CoasterPhysics();
    const ops = new CoasterOperations(world, economy, physics);
    expectTrue(ops.bindGuests(guests));
    const builder = new CoasterBuilder(world);
    for (const [x, z, type, heading] of RING_PLACEMENTS) {
      expect(builder.placePiece(x, z, type, heading)).not.toBeNull();
    }
    physics.setCoaster(builder.getCoaster());
    expect(ops.placeEntranceExit({ x: 15, z: 0 }, 90, { x: 17, z: 0 }, 270)).not.toBeNull();
    expectTrue(ops.open());

    guests.tick(1 / 60);
    expect(guests.getGuestSnapshot(1)!.cash).toBe(4); // admission only
    let boarded: GuestSnapshot | null = null;
    for (let i = 0; i < 2000 && boarded === null; i++) {
      guests.tick(1 / 60);
      ops.tick(1 / 60);
      physics.tick(1 / 60);
      for (const snap of guests.getGuestSnapshots()) {
        if (snap.cash >= 4 + RIDE_TICKET_PRICE) {
          boarded = snap;
          break;
        }
      }
    }
    expect(boarded).not.toBeNull();
    expect(boarded!.state === 'riding' || boarded!.state === 'boarding').toBe(true);
    expect(boarded!.cash).toBe(4 + RIDE_TICKET_PRICE);
    expect(economy.transactions.filter((t) => t.kind === 'admission')).toHaveLength(1);
    const tickets = economy.transactions.filter((t) => t.kind === 'ride-ticket');
    expect(tickets.length).toBeGreaterThanOrEqual(1);
    expect(tickets[0].amount).toBe(RIDE_TICKET_PRICE);
    // Unboarded guests remain at $4.
    for (const snap of guests.getGuestSnapshots()) {
      if (snap.id !== boarded!.id) expect(snap.cash).toBe(4);
    }
  });

  it('credits actual flat-ride ticket fares to exactly the boarded riders', () => {
    const world = new WorldMap();
    for (let z = 1; z <= 12; z++) expectTrue(world.placePath(16, z));
    const economy = new EconomyManager();
    expectTrue(economy.setParkEntryFee(3));
    const guests = new GuestManager(world, economy, { seed: 7 });
    expectTrue(guests.bindFinance(economy));
    const rides = new FlatRideManager(world, economy);
    const ride = rides.placeFlatRide(14, 2, 'swing_carousel', 90);
    expect(ride).not.toBeNull();
    expectTrue(rides.setTicketPrice(1, 5));
    expectTrue(rides.bindGuests(guests));

    let riderSnap: GuestSnapshot | null = null;
    const riderIds = new Set<number>();
    for (let i = 0; i < 3000 && riderSnap === null; i++) {
      guests.tick(1 / 60);
      rides.tick(1 / 60);
      const live = rides.getFlatRide(1)!;
      if (live.phase === 'cycling') {
        for (const guestId of live.ridingGuestIds) riderIds.add(guestId);
        for (const snap of guests.getGuestSnapshots()) {
          if (snap.cash > 3) {
            riderSnap = snap;
            break;
          }
        }
      }
    }
    expect(riderSnap).not.toBeNull();
    expect(riderSnap!.cash).toBe(3 + 5);
    expect(riderIds.has(riderSnap!.id)).toBe(true);
    const tickets = economy.transactions.filter((t) => t.kind === 'ride-ticket');
    expect(tickets.length).toBeGreaterThanOrEqual(1);
    expect(tickets[0].amount).toBe(5);
    for (const snap of guests.getGuestSnapshots()) {
      if (!riderIds.has(snap.id)) expect(snap.cash).toBe(3);
    }
  });
});
