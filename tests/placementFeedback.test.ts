/**
 * CoasterForge — UX-1 placement diagnostics unit tests
 * =============================================================================
 * Covers the shared placement feedback contract used by previews and commits:
 *  - flat-ride check geometry, rotations, out-of-bounds, dry/occupied checks,
 *    missing vs disconnected paths and preview/commit agreement;
 *  - flat-ride commit failures remain pure (no map/economy mutation);
 *  - coaster booth single/staged/pair checks, duplicate booths, invalid staged
 *    entrances and alignment with WorldMap/CoasterOperations commits.
 *
 * Pure Vitest: no DOM, no Three.js, no wall-clock time or randomness.
 */
import { describe, expect, it } from 'vitest';
import {
  BUILD_ROTATIONS,
  FLAT_RIDE_LAYOUTS,
  FLAT_RIDE_TYPES,
  STALL_TYPES,
  type BuildRotation,
  type FlatRideType,
  type GridPos,
  type StallType,
  type TrackPieceType,
} from '../src/core/types.ts';
import { WorldMap } from '../src/core/grid/WorldMap.ts';
import {
  checkBoothPlacement,
  checkFlatRidePlacement,
  checkStallPlacement,
  type PlacementCheck,
} from '../src/core/grid/PlacementFeedback.ts';
import { EconomyManager } from '../src/core/economy/EconomyManager.ts';
import { FlatRideManager } from '../src/core/rides/FlatRideManager.ts';
import { CoasterBuilder } from '../src/core/coaster/CoasterBuilder.ts';
import { CoasterPhysics } from '../src/core/coaster/CoasterPhysics.ts';
import { CoasterOperations } from '../src/core/coaster/CoasterOperations.ts';

// -----------------------------------------------------------------------------
// Fixtures
// -----------------------------------------------------------------------------

function placePath(world: WorldMap, x: number, z: number): void {
  expect(world.placePath(x, z)).toBe(true);
}

/**
 * Paths around the 2×2 footprint anchored at (14,2) so every rotation has
 * walkable accesses connected to the entrance at (16,0):
 *  - column x=16, z=1..5 (connected to the entrance);
 *  - north row z=1, x=13..15;
 *  - west cells (13,2),(13,3);
 *  - south cells (14,4),(15,4).
 */
function placeRotationRing(world: WorldMap): void {
  for (let z = 1; z <= 5; z++) placePath(world, 16, z);
  for (const x of [13, 14, 15]) placePath(world, x, 1);
  placePath(world, 13, 2);
  placePath(world, 13, 3);
  placePath(world, 14, 4);
  placePath(world, 15, 4);
}

/** Connected path column x=16, z=1..maxZ from the entrance. */
function placePathColumn(world: WorldMap, maxZ: number): void {
  for (let z = 1; z <= maxZ; z++) placePath(world, 16, z);
}

interface RingPlacement {
  readonly x: number;
  readonly z: number;
  readonly type: TrackPieceType;
  readonly heading: BuildRotation;
}

const RING_PLACEMENTS: readonly RingPlacement[] = [
  { x: 11, z: 10, type: 'station', heading: 90 },
  { x: 12, z: 10, type: 'turn_right', heading: 90 },
  { x: 12, z: 11, type: 'turn_right', heading: 180 },
  { x: 11, z: 11, type: 'flat', heading: 270 },
  { x: 10, z: 11, type: 'turn_right', heading: 270 },
  { x: 10, z: 10, type: 'turn_right', heading: 0 },
];

function createOpsFixture(): {
  readonly world: WorldMap;
  readonly economy: EconomyManager;
  readonly ops: CoasterOperations;
} {
  const world = new WorldMap();
  const economy = new EconomyManager();
  const physics = new CoasterPhysics();
  const ops = new CoasterOperations(world, economy, physics);
  const builder = new CoasterBuilder(world);
  for (const p of RING_PLACEMENTS) {
    expect(builder.placePiece(p.x, p.z, p.type, p.heading)).not.toBeNull();
  }
  physics.setCoaster(builder.getCoaster());
  placePathColumn(world, 11);
  return { world, economy, ops };
}

function expectNoMutation(beforeRev: number, world: WorldMap, economy: EconomyManager): void {
  expect(world.revision).toBe(beforeRev);
  expect(economy.cash).toBe(10_000);
  expect(economy.transactions).toHaveLength(0);
}

function occupancySnapshot(world: WorldMap): string {
  return world
    .getTiles()
    .map((tile) => `${tile.x},${tile.z}:${tile.occupancy}:${tile.surface}`)
    .join('|');
}

// -----------------------------------------------------------------------------
// Flat-ride placement diagnostics
// -----------------------------------------------------------------------------

describe('checkFlatRidePlacement — geometry and preview/commit agreement', () => {
  it('agrees with FlatRideManager across all types, rotations and paths', () => {
    for (const type of FLAT_RIDE_TYPES) {
      for (const rotation of BUILD_ROTATIONS) {
        const world = new WorldMap();
        placeRotationRing(world);
        const economy = new EconomyManager();
        const rides = new FlatRideManager(world, economy);

        const beforeRev = world.revision;
        const check = checkFlatRidePlacement(world, 14, 2, type, rotation);
        // Checking previews never mutates the map or economy.
        expect(world.revision).toBe(beforeRev);
        expect(economy.cash).toBe(10_000);
        expect(economy.transactions).toHaveLength(0);

        const layout = FLAT_RIDE_LAYOUTS[rotation];
        expect(check.footprint).toEqual(
          layout.footprint.map((offset) => ({ x: 14 + offset.x, z: 2 + offset.z })),
        );
        expect(check.entranceAccess).toEqual({
          x: 14 + layout.entranceAccess.x,
          z: 2 + layout.entranceAccess.z,
        });
        expect(check.exitAccess).toEqual({
          x: 14 + layout.exitAccess.x,
          z: 2 + layout.exitAccess.z,
        });
        expect(check.blockedTile).toBeNull();
        expect(check.reason).toBeNull();

        expect(rides.canPlaceFlatRide(14, 2, type, rotation)).toBe(true);
        const ride = rides.placeFlatRide(14, 2, type, rotation);
        expect(ride).not.toBeNull();
        expect(ride!.type).toBe(type);
        expect(ride!.rotation).toBe(rotation);
        expect(ride!.footprint).toEqual(check.footprint);
        expect(ride!.entranceAccess).toEqual(check.entranceAccess);
        expect(ride!.exitAccess).toEqual(check.exitAccess);
        expect(world.revision).toBe(beforeRev + 1);
        expect(economy.cash).toBe(10_000);
        expect(economy.transactions).toHaveLength(0);
        for (const tile of check.footprint) {
          expect(world.getTile(tile.x, tile.z)!.occupancy).toBe('flat-ride');
        }
      }
    }
  });

  it('reports unavailable for invalid types, rotations and non-integer anchors', () => {
    const world = new WorldMap();
    placePathColumn(world, 5);

    const badRotation = checkFlatRidePlacement(
      world,
      14,
      2,
      'ferris_wheel',
      45 as BuildRotation,
    );
    expect(badRotation.reason).toBe('unavailable');
    expect(badRotation.footprint).toEqual([]);
    expect(badRotation.entranceAccess).toBeNull();
    expect(badRotation.exitAccess).toBeNull();
    expect(badRotation.blockedTile).toBeNull();

    const badType = checkFlatRidePlacement(
      world,
      14,
      2,
      'not_a_ride' as FlatRideType,
      90,
    );
    expect(badType.reason).toBe('unavailable');
    expect(badType.footprint).toHaveLength(4);
    expect(badType.blockedTile).toBeNull();

    for (const [x, z] of [
      [1.5, 2],
      [2, -0.5],
      [Number.NaN, 2],
      [Number.POSITIVE_INFINITY, 2],
    ] as const) {
      const check = checkFlatRidePlacement(world, x, z, 'ferris_wheel', 90);
      expect(check.reason).toBe('unavailable');
      expect(check.footprint).toEqual([]);
      expect(check.entranceAccess).toBeNull();
      expect(check.exitAccess).toBeNull();
    }

    const economy = new EconomyManager();
    const rides = new FlatRideManager(world, economy);
    expect(rides.canPlaceFlatRide(14, 2, 'ferris_wheel', 45 as BuildRotation)).toBe(false);
    expect(rides.canPlaceFlatRide(14, 2, 'not_a_ride' as FlatRideType, 90)).toBe(false);
    expect(rides.canPlaceFlatRide(1.5, 2, 'ferris_wheel', 90)).toBe(false);
  });

  it('reports outside-park for out-of-bounds anchors, footprints and access tiles', () => {
    const world = new WorldMap();

    // Anchor itself out of bounds: first footprint tile is the blocked tile.
    const negativeAnchor = checkFlatRidePlacement(world, -1, 2, 'ferris_wheel', 90);
    expect(negativeAnchor.reason).toBe('outside-park');
    expect(negativeAnchor.blockedTile).toEqual({ x: -1, z: 2 });

    const farAnchor = checkFlatRidePlacement(world, 32, 0, 'ferris_wheel', 0);
    expect(farAnchor.reason).toBe('outside-park');
    expect(farAnchor.blockedTile).toEqual({ x: 32, z: 0 });

    // Rotation 0 at z=0: footprint fits, north access falls outside.
    const northAccess = checkFlatRidePlacement(world, 14, 0, 'ferris_wheel', 0);
    expect(northAccess.reason).toBe('outside-park');
    expect(northAccess.blockedTile).toEqual({ x: 14, z: -1 });
    expect(northAccess.blockedTile).toEqual(northAccess.entranceAccess);

    // Rotation 90 at x=31: second footprint tile (x=32) falls outside.
    const eastFootprint = checkFlatRidePlacement(world, 31, 10, 'ferris_wheel', 90);
    expect(eastFootprint.reason).toBe('outside-park');
    expect(eastFootprint.blockedTile).toEqual({ x: 32, z: 10 });

    // Rotation 180 at z=31: third footprint tile (z=32) falls outside.
    const southFootprint = checkFlatRidePlacement(world, 14, 31, 'ferris_wheel', 180);
    expect(southFootprint.reason).toBe('outside-park');
    expect(southFootprint.blockedTile).toEqual({ x: 14, z: 32 });

    // Rotation 270 at x=0: west access falls outside.
    const westAccess = checkFlatRidePlacement(world, 0, 10, 'ferris_wheel', 270);
    expect(westAccess.reason).toBe('outside-park');
    expect(westAccess.blockedTile).toEqual({ x: -1, z: 11 });
    expect(westAccess.blockedTile).toEqual(westAccess.entranceAccess);
  });

  it('distinguishes water and occupied tiles on footprints and access squares', () => {
    const world = new WorldMap();

    // Water basin tile as the anchor: blockedTile points at the water tile.
    const waterAnchor = checkFlatRidePlacement(world, 22, 22, 'ferris_wheel', 0);
    expect(waterAnchor.reason).toBe('water');
    expect(waterAnchor.blockedTile).toEqual({ x: 22, z: 22 });

    // Water on the fourth footprint tile (row-major order).
    const waterFourth = checkFlatRidePlacement(world, 20, 18, 'ferris_wheel', 0);
    expect(waterFourth.reason).toBe('water');
    expect(waterFourth.blockedTile).toEqual({ x: 21, z: 19 });

    // Dry footprint whose entrance access is water.
    const waterAccess = checkFlatRidePlacement(world, 17, 21, 'ferris_wheel', 90);
    expect(waterAccess.reason).toBe('water');
    expect(waterAccess.blockedTile).toEqual({ x: 19, z: 21 });
    expect(waterAccess.blockedTile).toEqual(waterAccess.entranceAccess);

    // Dry footprint with a connected entrance path whose exit access is water.
    const waterExitWorld = new WorldMap();
    placePathColumn(waterExitWorld, 1);
    for (let x = 17; x <= 19; x++) placePath(waterExitWorld, x, 1);
    for (let z = 2; z <= 20; z++) placePath(waterExitWorld, 19, z);
    const waterExit = checkFlatRidePlacement(waterExitWorld, 17, 20, 'ferris_wheel', 90);
    expect(waterExit.reason).toBe('water');
    expect(waterExit.blockedTile).toEqual({ x: 19, z: 21 });
    expect(waterExit.blockedTile).toEqual(waterExit.exitAccess);

    // Occupied anchor (path column tile).
    const occupiedWorld = new WorldMap();
    placePathColumn(occupiedWorld, 12);
    const occupiedAnchor = checkFlatRidePlacement(occupiedWorld, 16, 2, 'ferris_wheel', 90);
    expect(occupiedAnchor.reason).toBe('occupied');
    expect(occupiedAnchor.blockedTile).toEqual({ x: 16, z: 2 });

    // Occupied third footprint tile (scenery on an otherwise empty footprint).
    const occupiedTileWorld = new WorldMap();
    placePathColumn(occupiedTileWorld, 5);
    expect(occupiedTileWorld.placeScenery(14, 3, 'tree_pine', 0)).not.toBeNull();
    const occupiedTile = checkFlatRidePlacement(occupiedTileWorld, 14, 2, 'ferris_wheel', 90);
    expect(occupiedTile.reason).toBe('occupied');
    expect(occupiedTile.blockedTile).toEqual({ x: 14, z: 3 });

    // Non-walkable scenery occupying an access square.
    const occupiedAccessWorld = new WorldMap();
    expect(occupiedAccessWorld.placeScenery(12, 10, 'tree_oak', 0)).not.toBeNull();
    const occupiedAccess = checkFlatRidePlacement(
      occupiedAccessWorld,
      10,
      10,
      'ferris_wheel',
      90,
    );
    expect(occupiedAccess.reason).toBe('occupied');
    expect(occupiedAccess.blockedTile).toEqual({ x: 12, z: 10 });
    expect(occupiedAccess.blockedTile).toEqual(occupiedAccess.entranceAccess);
  });

  it('distinguishes missing paths from disconnected paths and reflects later edits', () => {
    // No paths at all: access tiles are empty dry grass → missing-path.
    const missingWorld = new WorldMap();
    const missing = checkFlatRidePlacement(missingWorld, 10, 10, 'ferris_wheel', 90);
    expect(missing.reason).toBe('missing-path');
    expect(missing.blockedTile).toEqual({ x: 12, z: 10 });
    expect(missing.blockedTile).toEqual(missing.entranceAccess);

    // Entrance access connected, exit access still grass → missing-path on exit.
    const missingExitWorld = new WorldMap();
    placePathColumn(missingExitWorld, 10);
    for (let x = 12; x <= 15; x++) placePath(missingExitWorld, x, 10);
    const missingExit = checkFlatRidePlacement(missingExitWorld, 10, 10, 'ferris_wheel', 90);
    expect(missingExit.reason).toBe('missing-path');
    expect(missingExit.blockedTile).toEqual({ x: 12, z: 11 });
    expect(missingExit.blockedTile).toEqual(missingExit.exitAccess);

    // Isolated path tile on the entrance access: walkable but disconnected.
    const disconnectedWorld = new WorldMap();
    placePath(disconnectedWorld, 12, 10);
    const disconnected = checkFlatRidePlacement(
      disconnectedWorld,
      10,
      10,
      'ferris_wheel',
      90,
    );
    expect(disconnected.reason).toBe('disconnected-path');
    expect(disconnected.blockedTile).toEqual({ x: 12, z: 10 });
    expect(disconnected.blockedTile).toEqual(disconnected.entranceAccess);

    // Both access tiles are isolated disconnected paths.
    placePath(disconnectedWorld, 12, 11);
    const bothDisconnected = checkFlatRidePlacement(
      disconnectedWorld,
      10,
      10,
      'ferris_wheel',
      90,
    );
    expect(bothDisconnected.reason).toBe('disconnected-path');
    expect(bothDisconnected.blockedTile).toEqual({ x: 12, z: 10 });

    // Checking is read-only: no mutation/revision bump.
    const revBeforeConnect = disconnectedWorld.revision;
    const occupancyBefore = occupancySnapshot(disconnectedWorld);
    expect(
      checkFlatRidePlacement(disconnectedWorld, 10, 10, 'ferris_wheel', 90).reason,
    ).toBe('disconnected-path');
    expect(disconnectedWorld.revision).toBe(revBeforeConnect);
    expect(occupancySnapshot(disconnectedWorld)).toBe(occupancyBefore);

    // Connect the previously isolated paths to the entrance with new edits.
    for (let z = 1; z <= 10; z++) placePath(disconnectedWorld, 16, z);
    for (let x = 13; x <= 15; x++) placePath(disconnectedWorld, x, 10);
    const connected = checkFlatRidePlacement(disconnectedWorld, 10, 10, 'ferris_wheel', 90);
    expect(connected.reason).toBeNull();
    expect(connected.blockedTile).toBeNull();

    const economy = new EconomyManager();
    const rides = new FlatRideManager(disconnectedWorld, economy);
    expect(rides.canPlaceFlatRide(10, 10, 'ferris_wheel', 90)).toBe(true);
    expect(rides.placeFlatRide(10, 10, 'ferris_wheel', 90)).not.toBeNull();
  });

  it('keeps previews and commits aligned when map edits change validity', () => {
    const world = new WorldMap();
    placePathColumn(world, 5);
    const economy = new EconomyManager();
    const rides = new FlatRideManager(world, economy);

    // Initially valid candidate at (14,2) facing east.
    const initial = checkFlatRidePlacement(world, 14, 2, 'ferris_wheel', 90);
    expect(initial.reason).toBeNull();
    expect(rides.canPlaceFlatRide(14, 2, 'ferris_wheel', 90)).toBe(true);

    // Another build occupies a footprint tile: preview and commit both reject.
    expect(world.placeScenery(15, 2, 'lamp', 0)).not.toBeNull();
    const afterFill = checkFlatRidePlacement(world, 14, 2, 'ferris_wheel', 90);
    expect(afterFill.reason).toBe('occupied');
    expect(afterFill.blockedTile).toEqual({ x: 15, z: 2 });
    expect(rides.canPlaceFlatRide(14, 2, 'ferris_wheel', 90)).toBe(false);

    // Commit failure leaves map, revision and economy untouched.
    const revBefore = world.revision;
    const occupancyBefore = occupancySnapshot(world);
    expect(rides.placeFlatRide(14, 2, 'ferris_wheel', 90)).toBeNull();
    expectNoMutation(revBefore, world, economy);
    expect(occupancySnapshot(world)).toBe(occupancyBefore);
  });

  it('rejects invalid commits without mutation across all failure categories', () => {
    const cases: Array<{
      readonly name: string;
      readonly world: () => WorldMap;
      readonly x: number;
      readonly z: number;
      readonly type: FlatRideType;
      readonly rotation: BuildRotation;
      readonly expected: NonNullable<PlacementCheck['reason']>;
    }> = [
      {
        name: 'outside-park',
        world: () => new WorldMap(),
        x: -1,
        z: 2,
        type: 'ferris_wheel',
        rotation: 90,
        expected: 'outside-park',
      },
      {
        name: 'water',
        world: () => new WorldMap(),
        x: 22,
        z: 22,
        type: 'drop_tower',
        rotation: 0,
        expected: 'water',
      },
      {
        name: 'occupied',
        world: () => {
          const w = new WorldMap();
          placePathColumn(w, 12);
          return w;
        },
        x: 16,
        z: 2,
        type: 'swing_carousel',
        rotation: 90,
        expected: 'occupied',
      },
      {
        name: 'missing-path',
        world: () => new WorldMap(),
        x: 10,
        z: 10,
        type: 'ferris_wheel',
        rotation: 90,
        expected: 'missing-path',
      },
      {
        name: 'disconnected-path',
        world: () => {
          const w = new WorldMap();
          placePath(w, 12, 10);
          placePath(w, 12, 11);
          return w;
        },
        x: 10,
        z: 10,
        type: 'ferris_wheel',
        rotation: 90,
        expected: 'disconnected-path',
      },
      {
        name: 'unavailable',
        world: () => new WorldMap(),
        x: 10,
        z: 10,
        type: 'invalid' as FlatRideType,
        rotation: 90,
        expected: 'unavailable',
      },
    ];

    for (const scenario of cases) {
      const world = scenario.world();
      const economy = new EconomyManager();
      const rides = new FlatRideManager(world, economy);
      const revBefore = world.revision;
      const occupancyBefore = occupancySnapshot(world);

      const check = checkFlatRidePlacement(
        world,
        scenario.x,
        scenario.z,
        scenario.type,
        scenario.rotation,
      );
      expect(check.reason, scenario.name).toBe(scenario.expected);
      expect(rides.canPlaceFlatRide(scenario.x, scenario.z, scenario.type, scenario.rotation)).toBe(
        false,
      );
      expect(rides.placeFlatRide(scenario.x, scenario.z, scenario.type, scenario.rotation)).toBeNull();
      expectNoMutation(revBefore, world, economy);
      expect(occupancySnapshot(world)).toBe(occupancyBefore);
    }
  });
});

// -----------------------------------------------------------------------------
// Stall placement diagnostics
// -----------------------------------------------------------------------------

describe('checkStallPlacement — footprint, front access and preview/commit agreement', () => {
  it('reports a 1×1 footprint, front access and null exitAccess for all types and rotations', () => {
    const expectedAccess: Readonly<Record<BuildRotation, GridPos>> = {
      0: { x: 15, z: 1 },
      90: { x: 16, z: 2 },
      180: { x: 15, z: 3 },
      270: { x: 14, z: 2 },
    };

    for (const type of STALL_TYPES) {
      for (const rotation of BUILD_ROTATIONS) {
        const world = new WorldMap();
        const economy = new EconomyManager();
        // Connected path ring around the empty stall tile (15,2).
        for (const [x, z] of [
          [16, 1],
          [16, 2],
          [16, 3],
          [15, 1],
          [14, 1],
          [14, 2],
          [15, 3],
        ] as const) {
          placePath(world, x, z);
        }

        const beforeRev = world.revision;
        const beforeTiles = occupancySnapshot(world);
        const check = checkStallPlacement(world, 15, 2, type, rotation);

        expect(check.reason, `${type} @ ${rotation}`).toBeNull();
        expect(check.footprint).toEqual([{ x: 15, z: 2 }]);
        expect(check.entranceAccess).toEqual(expectedAccess[rotation]);
        expect(check.exitAccess).toBeNull();
        expect(check.blockedTile).toBeNull();
        expect(Object.isFrozen(check)).toBe(true);
        expect(Object.isFrozen(check.footprint)).toBe(true);
        expect(Object.isFrozen(check.footprint[0])).toBe(true);

        // Preview: no map mutation, no stall, no economy change.
        expectNoMutation(beforeRev, world, economy);
        expect(occupancySnapshot(world)).toBe(beforeTiles);
        expect(world.getStalls()).toEqual([]);

        // Commit agreement: same tile, front access and entity shape.
        expect(world.canPlaceStall(15, 2, type, rotation)).toBe(true);
        const stall = world.placeStall(15, 2, type, rotation);
        expect(stall).not.toBeNull();
        expect(stall!.id).toBe(1);
        expect(stall!.type).toBe(type);
        expect(stall!.pos).toEqual({ x: 15, z: 2 });
        expect(stall!.rotation).toBe(rotation);
        expect(stall!.serviceTile).toEqual(expectedAccess[rotation]);
        expect(world.revision).toBe(beforeRev + 1);
        expect(world.getTile(15, 2)!.occupancy).toBe('stall');
        expect(economy.cash).toBe(10_000);
      }
    }
  });

  it('reports unavailable for invalid stall kinds, rotations and non-integer coordinates', () => {
    const world = new WorldMap();
    placePathColumn(world, 5);

    const badRotation = checkStallPlacement(
      world,
      15,
      2,
      'burger',
      45 as BuildRotation,
    );
    expect(badRotation.reason).toBe('unavailable');
    expect(badRotation.footprint).toEqual([]);
    expect(badRotation.entranceAccess).toBeNull();
    expect(badRotation.exitAccess).toBeNull();
    expect(badRotation.blockedTile).toBeNull();

    const badType = checkStallPlacement(
      world,
      15,
      2,
      'hotdog' as StallType,
      90,
    );
    expect(badType.reason).toBe('unavailable');
    expect(badType.footprint).toEqual([{ x: 15, z: 2 }]);
    expect(badType.entranceAccess).toEqual({ x: 16, z: 2 });
    expect(badType.exitAccess).toBeNull();
    expect(badType.blockedTile).toBeNull();

    for (const [x, z] of [
      [1.5, 2],
      [2, -0.5],
      [Number.NaN, 2],
      [Number.POSITIVE_INFINITY, 2],
    ] as const) {
      const check = checkStallPlacement(world, x, z, 'burger', 90);
      expect(check.reason).toBe('unavailable');
      expect(check.footprint).toEqual([]);
      expect(check.entranceAccess).toBeNull();
      expect(check.exitAccess).toBeNull();
      expect(check.blockedTile).toBeNull();
    }

    const revBefore = world.revision;
    expect(world.canPlaceStall(15, 2, 'burger', 45 as BuildRotation)).toBe(false);
    expect(world.placeStall(15, 2, 'burger', 45 as BuildRotation)).toBeNull();
    expect(
      world.canPlaceStall(15, 2, 'hotdog' as StallType, 90),
    ).toBe(false);
    expect(world.placeStall(15, 2, 'hotdog' as StallType, 90)).toBeNull();
    expect(world.canPlaceStall(1.5, 2, 'burger', 90)).toBe(false);
    expect(world.placeStall(1.5, 2, 'burger', 90)).toBeNull();
    expect(world.revision).toBe(revBefore);
    expect(world.getStalls()).toEqual([]);
  });

  it('reports outside-park for out-of-bounds stall tiles and front tiles', () => {
    const world = new WorldMap();

    const negativeAnchor = checkStallPlacement(world, -1, 5, 'burger', 0);
    expect(negativeAnchor.reason).toBe('outside-park');
    expect(negativeAnchor.footprint).toEqual([{ x: -1, z: 5 }]);
    expect(negativeAnchor.entranceAccess).toEqual({ x: -1, z: 4 });
    expect(negativeAnchor.exitAccess).toBeNull();
    expect(negativeAnchor.blockedTile).toEqual({ x: -1, z: 5 });

    const farAnchor = checkStallPlacement(world, 32, 0, 'burger', 0);
    expect(farAnchor.reason).toBe('outside-park');
    expect(farAnchor.blockedTile).toEqual({ x: 32, z: 0 });

    // In-bounds stall tile whose facing front tile falls outside the park.
    const westAccess = checkStallPlacement(world, 0, 0, 'burger', 270);
    expect(westAccess.reason).toBe('outside-park');
    expect(westAccess.footprint).toEqual([{ x: 0, z: 0 }]);
    expect(westAccess.entranceAccess).toEqual({ x: -1, z: 0 });
    expect(westAccess.blockedTile).toEqual({ x: -1, z: 0 });
    expect(westAccess.blockedTile).toEqual(westAccess.entranceAccess);

    expect(world.canPlaceStall(-1, 5, 'burger', 0)).toBe(false);
    expect(world.placeStall(-1, 5, 'burger', 0)).toBeNull();
    expect(world.canPlaceStall(0, 0, 'burger', 270)).toBe(false);
    expect(world.placeStall(0, 0, 'burger', 270)).toBeNull();
  });

  it('distinguishes water, occupied, missing-path and disconnected-path front tiles', () => {
    // Water on the stall tile itself (seeded basin).
    const waterWorld = new WorldMap();
    const waterTile = checkStallPlacement(waterWorld, 22, 22, 'burger', 0);
    expect(waterTile.reason).toBe('water');
    expect(waterTile.footprint).toEqual([{ x: 22, z: 22 }]);
    expect(waterTile.blockedTile).toEqual({ x: 22, z: 22 });
    expect(waterWorld.canPlaceStall(22, 22, 'burger', 0)).toBe(false);

    // Dry empty stall tile whose front access square is water.
    const waterAccessWorld = new WorldMap();
    const waterAccess = checkStallPlacement(waterAccessWorld, 18, 21, 'drinks', 90);
    expect(waterAccess.reason).toBe('water');
    expect(waterAccess.entranceAccess).toEqual({ x: 19, z: 21 });
    expect(waterAccess.blockedTile).toEqual({ x: 19, z: 21 });
    expect(waterAccess.blockedTile).toEqual(waterAccess.entranceAccess);
    expect(waterAccessWorld.canPlaceStall(18, 21, 'drinks', 90)).toBe(false);

    // Occupied stall tile (existing path).
    const occupiedWorld = new WorldMap();
    placePathColumn(occupiedWorld, 12);
    const occupiedTile = checkStallPlacement(occupiedWorld, 16, 2, 'burger', 90);
    expect(occupiedTile.reason).toBe('occupied');
    expect(occupiedTile.blockedTile).toEqual({ x: 16, z: 2 });
    expect(occupiedWorld.canPlaceStall(16, 2, 'burger', 90)).toBe(false);

    // Empty stall tile whose front access square holds non-walkable scenery.
    const occupiedAccessWorld = new WorldMap();
    expect(occupiedAccessWorld.placeScenery(12, 10, 'tree_oak', 0)).not.toBeNull();
    const occupiedAccess = checkStallPlacement(
      occupiedAccessWorld,
      11,
      10,
      'restroom',
      90,
    );
    expect(occupiedAccess.reason).toBe('occupied');
    expect(occupiedAccess.blockedTile).toEqual({ x: 12, z: 10 });
    expect(occupiedAccess.blockedTile).toEqual(occupiedAccess.entranceAccess);
    expect(occupiedAccessWorld.canPlaceStall(11, 10, 'restroom', 90)).toBe(false);

    // No path at all on the front tile: missing-path.
    const missingWorld = new WorldMap();
    const missing = checkStallPlacement(missingWorld, 5, 5, 'burger', 90);
    expect(missing.reason).toBe('missing-path');
    expect(missing.entranceAccess).toEqual({ x: 6, z: 5 });
    expect(missing.blockedTile).toEqual({ x: 6, z: 5 });
    expect(missing.blockedTile).toEqual(missing.entranceAccess);
    expect(missingWorld.canPlaceStall(5, 5, 'burger', 90)).toBe(false);

    // Walkable front path that is not connected to the entrance.
    const disconnectedWorld = new WorldMap();
    placePath(disconnectedWorld, 5, 5);
    const disconnected = checkStallPlacement(disconnectedWorld, 6, 5, 'burger', 270);
    expect(disconnected.reason).toBe('disconnected-path');
    expect(disconnected.entranceAccess).toEqual({ x: 5, z: 5 });
    expect(disconnected.blockedTile).toEqual({ x: 5, z: 5 });
    expect(disconnected.blockedTile).toEqual(disconnected.entranceAccess);
    expect(disconnectedWorld.canPlaceStall(6, 5, 'burger', 270)).toBe(false);
    expect(disconnectedWorld.placeStall(6, 5, 'burger', 270)).toBeNull();
  });

  it('keeps previews and commits aligned when map edits change validity', () => {
    const world = new WorldMap();

    // Initially the front square is empty grass → missing-path.
    const initial = checkStallPlacement(world, 15, 2, 'burger', 90);
    expect(initial.reason).toBe('missing-path');
    expect(world.canPlaceStall(15, 2, 'burger', 90)).toBe(false);

    // An isolated path on the front square is still disconnected.
    placePath(world, 16, 2);
    const isolated = checkStallPlacement(world, 15, 2, 'burger', 90);
    expect(isolated.reason).toBe('disconnected-path');
    expect(world.canPlaceStall(15, 2, 'burger', 90)).toBe(false);
    expect(world.placeStall(15, 2, 'burger', 90)).toBeNull();

    // Connecting the path to the entrance makes preview and commit agree.
    placePath(world, 16, 1);
    const ready = checkStallPlacement(world, 15, 2, 'burger', 90);
    expect(ready.reason).toBeNull();
    expect(ready.blockedTile).toBeNull();
    expect(world.canPlaceStall(15, 2, 'burger', 90)).toBe(true);
    const stall = world.placeStall(15, 2, 'burger', 90);
    expect(stall).not.toBeNull();
    expect(stall!.serviceTile).toEqual({ x: 16, z: 2 });

    // Once placed, the tile is occupied for both preview and commit.
    const placedAgain = checkStallPlacement(world, 15, 2, 'burger', 90);
    expect(placedAgain.reason).toBe('occupied');
    expect(placedAgain.blockedTile).toEqual({ x: 15, z: 2 });
    expect(world.canPlaceStall(15, 2, 'burger', 90)).toBe(false);

    // Failed commits leave revision, tiles and stall list untouched.
    const revBefore = world.revision;
    const tilesBefore = occupancySnapshot(world);
    expect(world.placeStall(15, 2, 'drinks', 90)).toBeNull();
    expect(world.revision).toBe(revBefore);
    expect(occupancySnapshot(world)).toBe(tilesBefore);
    expect(world.getStalls()).toHaveLength(1);
  });

  it('keeps ramp-aware elevated path connectivity for stall front tiles', () => {
    const world = new WorldMap();
    for (let z = 1; z <= 4; z++) placePath(world, 16, z);

    // Ground path front remains valid.
    expect(checkStallPlacement(world, 15, 2, 'burger', 90).reason).toBeNull();

    // Elevated service tile reachable via a one-level ramp accepts a stall.
    expect(world.placePathAt(16, 5, 4)).toBe(true);
    expect(world.placePathAt(16, 6, 4)).toBe(true);
    const elevated = checkStallPlacement(world, 17, 6, 'drinks', 270);
    expect(elevated.reason).toBeNull();
    expect(elevated.entranceAccess).toEqual({ x: 16, z: 6 });
    expect(world.canPlaceStall(17, 6, 'drinks', 270)).toBe(true);

    // Elevated service tile beyond a >1-level gap stays disconnected.
    expect(world.placePathAt(16, 7, 6)).toBe(true);
    const gapped = checkStallPlacement(world, 17, 7, 'burger', 270);
    expect(gapped.reason).toBe('disconnected-path');
    expect(gapped.blockedTile).toEqual({ x: 16, z: 7 });
    expect(world.canPlaceStall(17, 7, 'burger', 270)).toBe(false);
    expect(world.placeStall(17, 7, 'burger', 270)).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// Coaster booth placement diagnostics
// -----------------------------------------------------------------------------

describe('checkBoothPlacement — staged entrances, pairs and commit alignment', () => {
  it('validates a single staged entrance and the final pair geometry', () => {
    const world = new WorldMap();
    placePathColumn(world, 5);

    const single = checkBoothPlacement(world, { x: 15, z: 2 }, 90);
    expect(single.reason).toBeNull();
    expect(single.footprint).toEqual([{ x: 15, z: 2 }]);
    expect(single.entranceAccess).toEqual({ x: 16, z: 2 });
    expect(single.exitAccess).toBeNull();
    expect(single.blockedTile).toBeNull();

    const staged = { pos: { x: 15, z: 2 }, rotation: 90 as BuildRotation };
    const pair = checkBoothPlacement(world, { x: 17, z: 3 }, 270, staged);
    expect(pair.reason).toBeNull();
    expect(pair.footprint).toEqual([
      { x: 15, z: 2 },
      { x: 17, z: 3 },
    ]);
    expect(pair.entranceAccess).toEqual({ x: 16, z: 2 });
    expect(pair.exitAccess).toEqual({ x: 16, z: 3 });
    expect(pair.blockedTile).toBeNull();

    // Shared access path tile is legal for both booths.
    const shared = checkBoothPlacement(world, { x: 17, z: 2 }, 270, staged);
    expect(shared.reason).toBeNull();
    expect(shared.entranceAccess).toEqual({ x: 16, z: 2 });
    expect(shared.exitAccess).toEqual({ x: 16, z: 2 });
  });

  it('supports all valid booth facings and rejects unavailable input', () => {
    const world = new WorldMap();
    placePathColumn(world, 5);
    placePath(world, 15, 2);
    placePath(world, 14, 2);
    placePath(world, 14, 3);
    placePath(world, 15, 4);

    // Empty dry booth tile (15,3) has a connected path on all four sides.
    const expectedAccess: Record<BuildRotation, GridPos> = {
      0: { x: 15, z: 2 },
      90: { x: 16, z: 3 },
      180: { x: 15, z: 4 },
      270: { x: 14, z: 3 },
    };
    for (const rotation of BUILD_ROTATIONS) {
      const check = checkBoothPlacement(world, { x: 15, z: 3 }, rotation);
      expect(check.reason, `rotation ${rotation}`).toBeNull();
      expect(check.entranceAccess).toEqual(expectedAccess[rotation]);
      // Commit validation (WorldMap) agrees for an otherwise valid second booth.
      expect(
        world.canPlaceRideEntranceExit(
          1,
          { x: 15, z: 3 },
          rotation,
          { x: 17, z: 4 },
          270,
        ),
      ).toBe(true);
    }

    // Invalid rotation and malformed positions are unavailable.
    const badRotation = checkBoothPlacement(
      world,
      { x: 15, z: 3 },
      45 as BuildRotation,
    );
    expect(badRotation.reason).toBe('unavailable');
    expect(badRotation.footprint).toEqual([{ x: 15, z: 3 }]);
    expect(badRotation.entranceAccess).toBeNull();

    const badPos = checkBoothPlacement(world, { x: 1.5, z: 1 }, 90);
    expect(badPos.reason).toBe('unavailable');
    expect(badPos.footprint).toEqual([]);
    expect(badPos.blockedTile).toBeNull();

    const nullPos = checkBoothPlacement(world, null as unknown as GridPos, 90);
    expect(nullPos.reason).toBe('unavailable');
    expect(nullPos.footprint).toEqual([]);
  });

  it('reports outside-park, water, occupied, missing and disconnected access', () => {
    const world = new WorldMap();
    placePathColumn(world, 5);

    const outsideBooth = checkBoothPlacement(world, { x: -1, z: 2 }, 90);
    expect(outsideBooth.reason).toBe('outside-park');
    expect(outsideBooth.blockedTile).toEqual({ x: -1, z: 2 });

    // Booth tile in bounds, facing access falls outside the map.
    const outsideAccess = checkBoothPlacement(world, { x: 0, z: 0 }, 270);
    expect(outsideAccess.reason).toBe('outside-park');
    expect(outsideAccess.blockedTile).toEqual({ x: -1, z: 0 });
    expect(outsideAccess.blockedTile).toEqual(outsideAccess.entranceAccess);

    const waterBooth = checkBoothPlacement(world, { x: 22, z: 22 }, 0);
    expect(waterBooth.reason).toBe('water');
    expect(waterBooth.blockedTile).toEqual({ x: 22, z: 22 });

    // Booth tile dry/empty, facing access is water (basin edge).
    const waterAccess = checkBoothPlacement(world, { x: 18, z: 21 }, 90);
    expect(waterAccess.reason).toBe('water');
    expect(waterAccess.blockedTile).toEqual({ x: 19, z: 21 });
    expect(waterAccess.blockedTile).toEqual(waterAccess.entranceAccess);

    const occupiedBooth = checkBoothPlacement(world, { x: 16, z: 2 }, 90);
    expect(occupiedBooth.reason).toBe('occupied');
    expect(occupiedBooth.blockedTile).toEqual({ x: 16, z: 2 });

    const missingWorld = new WorldMap();
    const missing = checkBoothPlacement(missingWorld, { x: 5, z: 5 }, 90);
    expect(missing.reason).toBe('missing-path');
    expect(missing.blockedTile).toEqual({ x: 6, z: 5 });
    expect(missing.blockedTile).toEqual(missing.entranceAccess);

    const occupiedAccessWorld = new WorldMap();
    expect(occupiedAccessWorld.placeScenery(6, 5, 'tree_pine', 0)).not.toBeNull();
    const occupiedAccess = checkBoothPlacement(occupiedAccessWorld, { x: 5, z: 5 }, 90);
    expect(occupiedAccess.reason).toBe('occupied');
    expect(occupiedAccess.blockedTile).toEqual({ x: 6, z: 5 });

    const disconnectedWorld = new WorldMap();
    placePath(disconnectedWorld, 6, 5);
    const disconnected = checkBoothPlacement(disconnectedWorld, { x: 5, z: 5 }, 90);
    expect(disconnected.reason).toBe('disconnected-path');
    expect(disconnected.blockedTile).toEqual({ x: 6, z: 5 });
  });

  it('rejects duplicate booth tiles for both diagnostics and commits', () => {
    const world = new WorldMap();
    placePathColumn(world, 5);
    const revBefore = world.revision;
    const occupancyBefore = occupancySnapshot(world);

    const staged = { pos: { x: 15, z: 2 }, rotation: 90 as BuildRotation };
    const same = checkBoothPlacement(world, { x: 15, z: 2 }, 90, staged);
    expect(same.reason).toBe('same-booth-tile');
    expect(same.blockedTile).toEqual({ x: 15, z: 2 });
    expect(same.footprint).toEqual([
      { x: 15, z: 2 },
      { x: 15, z: 2 },
    ]);

    // Also reports duplicate even when the rotations differ.
    const sameDifferentRotation = checkBoothPlacement(
      world,
      { x: 15, z: 2 },
      270,
      staged,
    );
    expect(sameDifferentRotation.reason).toBe('same-booth-tile');

    expect(world.canPlaceRideEntranceExit(1, { x: 15, z: 2 }, 90, { x: 15, z: 2 }, 270)).toBe(
      false,
    );
    expect(world.placeRideEntranceExit(1, { x: 15, z: 2 }, 90, { x: 15, z: 2 }, 270)).toBeNull();
    expect(world.revision).toBe(revBefore);
    expect(occupancySnapshot(world)).toBe(occupancyBefore);
  });

  it('checks both the staged entrance and the candidate exit in the final call', () => {
    const validExit = { x: 17, z: 2 };
    const validStage = { pos: { x: 15, z: 2 }, rotation: 90 as BuildRotation };
    const validWorld = (): WorldMap => {
      const w = new WorldMap();
      placePathColumn(w, 5);
      return w;
    };

    const invalidStages: Array<{
      readonly name: string;
      readonly world: () => WorldMap;
      readonly stage: { readonly pos: GridPos; readonly rotation: BuildRotation };
      readonly expected: string;
      readonly blocked: GridPos;
    }> = [
      {
        name: 'outside-park stage',
        world: validWorld,
        stage: { pos: { x: -1, z: 2 }, rotation: 90 },
        expected: 'outside-park',
        blocked: { x: -1, z: 2 },
      },
      {
        name: 'water stage',
        world: validWorld,
        stage: { pos: { x: 22, z: 22 }, rotation: 0 },
        expected: 'water',
        blocked: { x: 22, z: 22 },
      },
      {
        name: 'occupied stage',
        world: validWorld,
        stage: { pos: { x: 16, z: 2 }, rotation: 90 },
        expected: 'occupied',
        blocked: { x: 16, z: 2 },
      },
      {
        name: 'stage with missing access path',
        world: () => new WorldMap(),
        stage: { pos: { x: 15, z: 2 }, rotation: 90 },
        expected: 'missing-path',
        blocked: { x: 16, z: 2 },
      },
      {
        name: 'stage with disconnected access path',
        world: () => {
          const w = new WorldMap();
          placePath(w, 16, 2);
          return w;
        },
        stage: { pos: { x: 15, z: 2 }, rotation: 90 },
        expected: 'disconnected-path',
        blocked: { x: 16, z: 2 },
      },
      {
        name: 'stage with invalid rotation',
        world: validWorld,
        stage: { pos: { x: 15, z: 2 }, rotation: 45 as BuildRotation },
        expected: 'unavailable',
        blocked: { x: 15, z: 2 },
      },
    ];

    for (const scenario of invalidStages) {
      const world = scenario.world();
      const check = checkBoothPlacement(world, validExit, 270, scenario.stage);
      expect(check.reason, scenario.name).toBe(scenario.expected);
      if (scenario.expected !== 'unavailable') {
        expect(check.blockedTile, scenario.name).toEqual(scenario.blocked);
      }
      expect(
        world.canPlaceRideEntranceExit(
          1,
          scenario.stage.pos,
          scenario.stage.rotation,
          validExit,
          270,
        ),
        scenario.name,
      ).toBe(false);
    }

    // A previously valid staged entrance becomes occupied after staging.
    const staleWorld = validWorld();
    expect(checkBoothPlacement(staleWorld, { x: 15, z: 2 }, 90).reason).toBeNull();
    expect(staleWorld.placeScenery(15, 2, 'tree_oak', 0)).not.toBeNull();
    const stale = checkBoothPlacement(staleWorld, validExit, 270, validStage);
    expect(stale.reason).toBe('occupied');
    expect(stale.blockedTile).toEqual({ x: 15, z: 2 });
    expect(
      staleWorld.canPlaceRideEntranceExit(
        1,
        validStage.pos,
        validStage.rotation,
        validExit,
        270,
      ),
    ).toBe(false);

    // Valid stage but invalid candidate exit (missing access path).
    const candidateWorld = validWorld();
    const badExit = checkBoothPlacement(
      candidateWorld,
      { x: 17, z: 5 },
      90, // access (18,5) is grass, not linked to the x=16 path column
      validStage,
    );
    expect(badExit.reason).toBe('missing-path');
    expect(badExit.blockedTile).toEqual({ x: 18, z: 5 });
    expect(badExit.exitAccess).toEqual({ x: 18, z: 5 });
  });

  it('agrees with WorldMap and CoasterOperations for pair validation and commit', () => {
    const fixture = createOpsFixture();
    const { world, ops } = fixture;
    // Isolated path tile for the disconnected-access scenario below.
    placePath(world, 20, 6);

    const cases: Array<{
      readonly entrance: GridPos;
      readonly eRot: BuildRotation;
      readonly exit: GridPos;
      readonly xRot: BuildRotation;
    }> = [
      // Valid pair with distinct access tiles.
      { entrance: { x: 15, z: 2 }, eRot: 90, exit: { x: 17, z: 3 }, xRot: 270 },
      // Valid pair sharing one access tile.
      { entrance: { x: 15, z: 4 }, eRot: 90, exit: { x: 17, z: 4 }, xRot: 270 },
      // Duplicate tile.
      { entrance: { x: 15, z: 2 }, eRot: 90, exit: { x: 15, z: 2 }, xRot: 270 },
      // Occupied entrance tile (path column).
      { entrance: { x: 16, z: 2 }, eRot: 90, exit: { x: 17, z: 2 }, xRot: 270 },
      // Water booth tile.
      { entrance: { x: 22, z: 22 }, eRot: 0, exit: { x: 17, z: 2 }, xRot: 270 },
      // Missing access path on exit.
      { entrance: { x: 15, z: 2 }, eRot: 90, exit: { x: 17, z: 5 }, xRot: 90 },
      // Out-of-bounds exit.
      { entrance: { x: 15, z: 2 }, eRot: 90, exit: { x: 32, z: 2 }, xRot: 270 },
      // Invalid entrance rotation.
      {
        entrance: { x: 15, z: 2 },
        eRot: 45 as BuildRotation,
        exit: { x: 17, z: 2 },
        xRot: 270,
      },
      // Disconnected access path: exit (20,5) faces south to isolated (20,6).
      { entrance: { x: 15, z: 2 }, eRot: 90, exit: { x: 20, z: 5 }, xRot: 180 },
    ];

    for (const c of cases) {
      const check = checkBoothPlacement(world, c.exit, c.xRot, {
        pos: c.entrance,
        rotation: c.eRot,
      });
      const mapOk = world.canPlaceRideEntranceExit(
        1,
        c.entrance,
        c.eRot,
        c.exit,
        c.xRot,
      );
      const opsOk = ops.canPlaceEntranceExit(c.entrance, c.eRot, c.exit, c.xRot);
      expect(check.reason === null, JSON.stringify(c)).toBe(mapOk);
      expect(check.reason === null, JSON.stringify(c)).toBe(opsOk);
    }

    // Successful commit matches the diagnostic geometry exactly.
    const valid = cases[0];
    const check = checkBoothPlacement(world, valid.exit, valid.xRot, {
      pos: valid.entrance,
      rotation: valid.eRot,
    });
    expect(check.reason).toBeNull();
    const revBefore = world.revision;
    const pair = ops.placeEntranceExit(valid.entrance, valid.eRot, valid.exit, valid.xRot);
    expect(pair).not.toBeNull();
    expect(pair!.entrance.pos).toEqual(valid.entrance);
    expect(pair!.exit.pos).toEqual(valid.exit);
    expect(pair!.entranceAccess).toEqual(check.entranceAccess);
    expect(pair!.exitAccess).toEqual(check.exitAccess);
    expect(world.revision).toBe(revBefore + 1);
    expect(world.getRideEntranceExit(pair!.rideId)).toBe(pair);

    // After committing, a duplicate pair for the same coaster is rejected by
    // operations (app/ops guard) even though geometry itself is valid.
    expect(ops.canPlaceEntranceExit(valid.entrance, valid.eRot, valid.exit, valid.xRot)).toBe(
      false,
    );
  });

  it('does not mutate the map while checking booths', () => {
    const world = new WorldMap();
    placePathColumn(world, 5);
    const revBefore = world.revision;
    const occupancyBefore = occupancySnapshot(world);

    checkBoothPlacement(world, { x: 15, z: 2 }, 90);
    checkBoothPlacement(world, { x: 17, z: 2 }, 270, {
      pos: { x: 15, z: 2 },
      rotation: 90,
    });
    checkBoothPlacement(world, { x: 15, z: 2 }, 90, {
      pos: { x: 15, z: 2 },
      rotation: 90,
    });
    checkBoothPlacement(world, { x: 22, z: 22 }, 0);

    expect(world.revision).toBe(revBefore);
    expect(occupancySnapshot(world)).toBe(occupancyBefore);
    expect(world.getRideEntranceExits()).toHaveLength(0);
  });
});
