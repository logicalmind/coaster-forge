/**
 * CoasterForge — Milestone 4, T4.1 unit tests
 * =============================================================================
 * Covers the RideMap booth extension on WorldMap, the additive RideGuestManager
 * commands on GuestManager, and the CoasterOperations lifecycle controller:
 *  - atomic entrance/exit booth placement, validation and protection;
 *  - deterministic FIFO queue (max 12), boarding staging (max 6), dispatch and
 *    exactly-one ticket fare per successfully boarded guest;
 *  - post-ride needs formula / stats, stall detection and auto-recovery;
 *  - safe close()/reset() guest release with no lost or stranded guests;
 *  - preservation of the standalone M3 test train while closed;
 *  - full deterministic playable layout simulation and control-loop ordering.
 *
 * Pure Vitest: no DOM, no Three.js, no wall-clock time or randomness.
 */
import { describe, expect, it } from 'vitest';
import {
  PARK_ENTRANCE,
  PHYSICS_DT,
  RIDE_BOARDING_CAPACITY,
  RIDE_BOARDING_SECONDS,
  RIDE_ENERGY_COST,
  RIDE_HAPPINESS_BASE,
  RIDE_HAPPINESS_PER_EXCITEMENT,
  RIDE_HUNGER_DELTA,
  RIDE_MAX_RIDES_PER_GUEST,
  RIDE_NAUSEA_PER_RATING,
  RIDE_QUEUE_MAX,
  RIDE_STALL_RECOVERY_SECONDS,
  RIDE_THIRST_DELTA,
  RIDE_TICKET_LABEL,
  RIDE_TICKET_PRICE,
  type BuildRotation,
  type Coaster,
  type CoasterPhysics as CoasterPhysicsContract,
  type CoasterRatings,
  type GridPos,
  type Guest,
  type GuestState,
  type RideGuestManager,
  type TrackPieceType,
} from '../src/core/types.ts';
import { WorldMap } from '../src/core/grid/WorldMap.ts';
import { EconomyManager } from '../src/core/economy/EconomyManager.ts';
import { GuestManager } from '../src/core/guests/GuestManager.ts';
import { CoasterBuilder } from '../src/core/coaster/CoasterBuilder.ts';
import { CoasterPhysics } from '../src/core/coaster/CoasterPhysics.ts';
import { CoasterOperations } from '../src/core/coaster/CoasterOperations.ts';

// -----------------------------------------------------------------------------
// Fixtures & shared helpers
// -----------------------------------------------------------------------------

type Placement = readonly [number, number, TrackPieceType, BuildRotation];

/** Minimum workable 3 × 2 ring of 6 tiles from the locked contract example. */
const RING_PLACEMENTS: readonly Placement[] = [
  [11, 10, 'station', 90],
  [12, 10, 'turn_right', 90],
  [12, 11, 'turn_right', 180],
  [11, 11, 'flat', 270],
  [10, 11, 'turn_right', 270],
  [10, 10, 'turn_right', 0],
];

/** Tall balanced ring whose train stalls before cresting the four climbs. */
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

interface Fixture {
  readonly world: WorldMap;
  readonly economy: EconomyManager;
  readonly guests: GuestManager;
  readonly builder: CoasterBuilder;
  readonly physics: CoasterPhysics;
  readonly ops: CoasterOperations;
}

function placeCircuitOn(builder: CoasterBuilder, defs: readonly Placement[]): CoasterBuilder {
  for (const [x, z, type, heading] of defs) {
    const node = builder.placePiece(x, z, type, heading);
    if (node === null) {
      throw new Error(
        `track placement failed at (${x},${z}) ${type} ${heading}: ${builder.getPlacementError(
          x,
          z,
          type,
          heading,
        )}`,
      );
    }
  }
  if (builder.getCoaster() === null) throw new Error('circuit did not close');
  return builder;
}

function placeCircuit(world: WorldMap, defs: readonly Placement[]): CoasterBuilder {
  return placeCircuitOn(new CoasterBuilder(world), defs);
}

/** Connected path column x=16, z=1..11 plus the locked ring circuit. */
function createRingFixture(seed = 7): Fixture {
  const world = new WorldMap();
  const economy = new EconomyManager();
  const guests = new GuestManager(world, economy, { seed });
  const physics = new CoasterPhysics();
  const ops = new CoasterOperations(world, economy, physics);
  expect(ops.bindGuests(guests)).toBe(true);
  for (let z = 1; z <= 11; z++) {
    expect(world.placePath(16, z)).toBe(true);
  }
  const builder = placeCircuit(world, RING_PLACEMENTS);
  physics.setCoaster(builder.getCoaster());
  return { world, economy, guests, builder, physics, ops };
}

/** Places the documented ring booths: entrance (15,10) E, exit (17,11) W. */
function placeRingBooths(ops: CoasterOperations) {
  const pair = ops.placeEntranceExit({ x: 15, z: 10 }, 90, { x: 17, z: 11 }, 270);
  expect(pair).not.toBeNull();
  return pair!;
}

/**
 * Ring circuit with NO footpaths; both booths access the park entrance tile
 * (16,0) so guests spawn/wait there and reach the queue instantly.
 */
function createQueueFixture(seed = 7, accumulateTicks = 2400): Fixture {
  const world = new WorldMap();
  const economy = new EconomyManager();
  const guests = new GuestManager(world, economy, { seed });
  const physics = new CoasterPhysics();
  const ops = new CoasterOperations(world, economy, physics);
  expect(ops.bindGuests(guests)).toBe(true);
  const builder = placeCircuit(world, RING_PLACEMENTS);
  physics.setCoaster(builder.getCoaster());
  const pair = ops.placeEntranceExit({ x: 15, z: 0 }, 90, { x: 17, z: 0 }, 270);
  expect(pair).not.toBeNull();
  expect(pair!.entranceAccess).toEqual({ x: 16, z: 0 });
  expect(pair!.exitAccess).toEqual({ x: 16, z: 0 });
  for (let i = 0; i < accumulateTicks; i++) guests.tick(PHYSICS_DT);
  return { world, economy, guests, builder, physics, ops };
}

/** Stalling circuit with a connected path column and booths on its side. */
function createStallFixture(seed = 7): Fixture {
  const world = new WorldMap();
  const economy = new EconomyManager();
  const guests = new GuestManager(world, economy, { seed });
  const physics = new CoasterPhysics();
  const ops = new CoasterOperations(world, economy, physics);
  expect(ops.bindGuests(guests)).toBe(true);
  for (let z = 1; z <= 9; z++) {
    expect(world.placePath(16, z)).toBe(true);
  }
  const builder = placeCircuit(world, STALL_PLACEMENTS);
  physics.setCoaster(builder.getCoaster());
  const pair = ops.placeEntranceExit({ x: 17, z: 9 }, 270, { x: 17, z: 8 }, 270);
  expect(pair).not.toBeNull();
  expect(pair!.entranceAccess).toEqual({ x: 16, z: 9 });
  expect(pair!.exitAccess).toEqual({ x: 16, z: 8 });
  return { world, economy, guests, builder, physics, ops };
}

interface StepFixture {
  readonly guests: GuestManager;
  readonly ops: CoasterOperations;
  readonly physics: { tick(dt?: number): void };
}

/** One fixed simulation step in the locked order: guests → ops → physics. */
function fixedStep(f: StepFixture, dt: number = PHYSICS_DT): void {
  f.guests.tick(dt);
  f.ops.tick(dt);
  f.physics.tick(dt);
}

function advanceFixedUntil(f: StepFixture, predicate: () => boolean, maxTicks = 4000): void {
  for (let i = 0; i < maxTicks; i++) {
    if (predicate()) return;
    fixedStep(f);
  }
  if (!predicate()) throw new Error('advanceFixedUntil: condition not reached');
}

function advanceGuestsUntil(
  guests: GuestManager,
  predicate: () => boolean,
  maxTicks = 4000,
): void {
  for (let i = 0; i < maxTicks; i++) {
    if (predicate()) return;
    guests.tick(1 / 60);
  }
  if (!predicate()) throw new Error('advanceGuestsUntil: condition not reached');
}

function isM4State(state: GuestState): boolean {
  return (
    state === 'to-ride' || state === 'in-queue' || state === 'boarding' || state === 'riding'
  );
}

function countStates(guests: GuestManager): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const guest of guests.getGuests()) {
    counts[guest.state] = (counts[guest.state] ?? 0) + 1;
  }
  return counts;
}

function fullGuestSnapshot(guest: Guest): unknown {
  return {
    id: guest.id,
    state: guest.state,
    position: { ...guest.position },
    tile: { ...guest.tile },
    heading: guest.heading,
    needs: { ...guest.needs },
    targetStallId: guest.targetStallId,
    targetRideId: guest.targetRideId ?? null,
    queuePosition: guest.queuePosition ?? null,
    boardingBatchId: guest.boardingBatchId ?? null,
    boardingSlot: guest.boardingSlot ?? null,
    ridesCompleted: guest.ridesCompleted ?? 0,
  };
}

function opsSnapshot(ops: CoasterOperations): unknown {
  const stats = ops.stats;
  return {
    phase: ops.phase,
    openEventId: ops.openEventId,
    openedRideId: ops.openedRideId,
    rideId: ops.rideId,
    queueGuestIds: [...ops.queueGuestIds],
    boardingBatchId: ops.boardingBatchId,
    boardingGuestIds: [...ops.boardingGuestIds],
    boardingRemainingSeconds: ops.boardingRemainingSeconds,
    ridingBatchId: ops.ridingBatchId,
    ridingGuestIds: [...ops.ridingGuestIds],
    stallRecoveryRemainingSeconds: ops.stallRecoveryRemainingSeconds,
    stats: {
      boardings: stats.boardings,
      completedRides: stats.completedRides,
      ridersCompleted: stats.ridersCompleted,
      abortedRiders: stats.abortedRiders,
      revenue: stats.revenue,
      stalledRuns: stats.stalledRuns,
      lastRideRiders: stats.lastRideRiders,
      lastRideDurationSeconds: stats.lastRideDurationSeconds,
      lastRideStats: stats.lastRideStats ? { ...stats.lastRideStats } : null,
    },
  };
}

function rideTicketTransactions(economy: EconomyManager) {
  return economy.transactions.filter((tx) => tx.kind === 'ride-ticket');
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function isPositiveInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

// -----------------------------------------------------------------------------
// RideMap — entrance/exit booths on WorldMap
// -----------------------------------------------------------------------------

describe('WorldMap — RideMap entrance/exit booths', () => {
  function pathColumn(): WorldMap {
    const map = new WorldMap();
    for (let z = 1; z <= 3; z++) expect(map.placePath(16, z)).toBe(true);
    return map;
  }

  it('places both booths atomically with a frozen entity and one revision bump', () => {
    const map = pathColumn();
    const revBefore = map.revision;
    const surfaceBefore = { e: map.getTile(15, 1)!.surface, x: map.getTile(17, 2)!.surface };

    const pair = map.placeRideEntranceExit(1, { x: 15, z: 1 }, 90, { x: 17, z: 2 }, 270);
    expect(pair).not.toBeNull();
    expect(pair!.id).toBe(1);
    expect(pair!.rideId).toBe(1);
    expect(pair!.entrance).toEqual({
      kind: 'entrance',
      pos: { x: 15, z: 1 },
      rotation: 90,
      accessTile: { x: 16, z: 1 },
    });
    expect(pair!.exit).toEqual({
      kind: 'exit',
      pos: { x: 17, z: 2 },
      rotation: 270,
      accessTile: { x: 16, z: 2 },
    });
    expect(pair!.entranceAccess).toEqual({ x: 16, z: 1 });
    expect(pair!.exitAccess).toEqual({ x: 16, z: 2 });

    // Entity and nested coordinate records are frozen read-only snapshots.
    expect(Object.isFrozen(pair)).toBe(true);
    expect(Object.isFrozen(pair!.entrance)).toBe(true);
    expect(Object.isFrozen(pair!.entrance.pos)).toBe(true);
    expect(Object.isFrozen(pair!.entrance.accessTile)).toBe(true);
    expect(Object.isFrozen(pair!.exit)).toBe(true);
    expect(Object.isFrozen(pair!.entranceAccess)).toBe(true);
    expect(Object.isFrozen(pair!.exitAccess)).toBe(true);

    expect(map.revision).toBe(revBefore + 1);
    expect(map.getTile(15, 1)!.occupancy).toBe('ride-entrance');
    expect(map.getTile(17, 2)!.occupancy).toBe('ride-exit');
    expect(map.getTile(15, 1)!.surface).toBe(surfaceBefore.e);
    expect(map.getTile(17, 2)!.surface).toBe(surfaceBefore.x);
    expect(map.isWalkable(15, 1)).toBe(false);
    expect(map.isWalkable(17, 2)).toBe(false);
    expect(map.getRideEntranceExit(1)).toBe(pair);
    expect(map.getRideEntranceExit(2)).toBeNull();
    expect(map.getRideEntranceExits()).toEqual([pair]);
  });

  it('rejects invalid booth requests without mutation or revision bump', () => {
    const map = pathColumn();
    // Add a disconnected walkable path island and a water tile reference.
    expect(map.placePath(5, 5)).toBe(true);
    expect(map.getTile(22, 22)!.surface).toBe('water');

    interface BadCase {
      rideId: number;
      entrance: GridPos;
      eRot: BuildRotation;
      exit: GridPos;
      xRot: BuildRotation;
    }
    const badCases: BadCase[] = [
      // invalid ride ids
      { rideId: 0, entrance: { x: 15, z: 1 }, eRot: 90, exit: { x: 17, z: 2 }, xRot: 270 },
      { rideId: -3, entrance: { x: 15, z: 1 }, eRot: 90, exit: { x: 17, z: 2 }, xRot: 270 },
      { rideId: 1.5, entrance: { x: 15, z: 1 }, eRot: 90, exit: { x: 17, z: 2 }, xRot: 270 },
      // out of bounds / malformed positions
      { rideId: 1, entrance: { x: -1, z: 1 }, eRot: 90, exit: { x: 17, z: 2 }, xRot: 270 },
      { rideId: 1, entrance: { x: 15, z: 1 }, eRot: 90, exit: { x: 32, z: 2 }, xRot: 270 },
      { rideId: 1, entrance: { x: 15.5, z: 1 }, eRot: 90, exit: { x: 17, z: 2 }, xRot: 270 },
      {
        rideId: 1,
        entrance: null as unknown as GridPos,
        eRot: 90,
        exit: { x: 17, z: 2 },
        xRot: 270,
      },
      // same tile for both booths
      { rideId: 1, entrance: { x: 15, z: 1 }, eRot: 90, exit: { x: 15, z: 1 }, xRot: 270 },
      // occupied tiles (path, entrance, water)
      { rideId: 1, entrance: { x: 16, z: 1 }, eRot: 90, exit: { x: 17, z: 2 }, xRot: 270 },
      { rideId: 1, entrance: { x: 16, z: 0 }, eRot: 90, exit: { x: 17, z: 2 }, xRot: 270 },
      { rideId: 1, entrance: { x: 22, z: 22 }, eRot: 90, exit: { x: 17, z: 2 }, xRot: 270 },
      // access tile not walkable (grass)
      { rideId: 1, entrance: { x: 15, z: 1 }, eRot: 0, exit: { x: 17, z: 2 }, xRot: 270 },
      // access tile walkable but disconnected from the entrance
      { rideId: 1, entrance: { x: 4, z: 5 }, eRot: 90, exit: { x: 17, z: 2 }, xRot: 270 },
      // invalid rotations
      {
        rideId: 1,
        entrance: { x: 15, z: 1 },
        eRot: 45 as BuildRotation,
        exit: { x: 17, z: 2 },
        xRot: 270,
      },
      {
        rideId: 1,
        entrance: { x: 15, z: 1 },
        eRot: 90,
        exit: { x: 17, z: 2 },
        xRot: 360 as BuildRotation,
      },
    ];

    const revStart = map.revision;
    const occupancyStart = map.getTiles().map((t) => t.occupancy);
    for (const bad of badCases) {
      expect(
        map.canPlaceRideEntranceExit(
          bad.rideId,
          bad.entrance,
          bad.eRot,
          bad.exit,
          bad.xRot,
        ),
      ).toBe(false);
      expect(
        map.placeRideEntranceExit(bad.rideId, bad.entrance, bad.eRot, bad.exit, bad.xRot),
      ).toBeNull();
      expect(map.revision).toBe(revStart);
      expect(map.getRideEntranceExits().length).toBe(0);
    }
    expect(map.getTiles().map((t) => t.occupancy)).toEqual(occupancyStart);

    // Valid placement then duplicate rideId is rejected atomically.
    expect(map.placeRideEntranceExit(1, { x: 15, z: 1 }, 90, { x: 17, z: 2 }, 270)).not.toBeNull();
    const revAfterPlace = map.revision;
    expect(map.canPlaceRideEntranceExit(1, { x: 15, z: 2 }, 90, { x: 17, z: 1 }, 270)).toBe(
      false,
    );
    expect(map.placeRideEntranceExit(1, { x: 15, z: 2 }, 90, { x: 17, z: 1 }, 270)).toBeNull();
    expect(map.revision).toBe(revAfterPlace);
    expect(map.getRideEntranceExits()).toHaveLength(1);
  });

  it('allows a shared access tile, lists creation order and clears cleanly', () => {
    const map = pathColumn();
    // Both booths face the same path tile (16,2).
    const pair = map.placeRideEntranceExit(
      5,
      { x: 15, z: 2 },
      90,
      { x: 17, z: 2 },
      270,
    );
    expect(pair).not.toBeNull();
    expect(pair!.entranceAccess).toEqual({ x: 16, z: 2 });
    expect(pair!.exitAccess).toEqual({ x: 16, z: 2 });

    // Second pair for another ride gets the next ascending id.
    const second = map.placeRideEntranceExit(9, { x: 15, z: 3 }, 90, { x: 17, z: 3 }, 270);
    expect(second).not.toBeNull();
    expect(second!.id).toBe(pair!.id + 1);
    expect(map.getRideEntranceExits().map((e) => e.rideId)).toEqual([5, 9]);
    expect(map.getRideEntranceExit(9)).toBe(second);

    const revBeforeClear = map.revision;
    expect(map.clearRideEntranceExit(5)).toBe(true);
    expect(map.revision).toBe(revBeforeClear + 1);
    expect(map.getRideEntranceExit(5)).toBeNull();
    expect(map.getRideEntranceExits().map((e) => e.rideId)).toEqual([9]);
    expect(map.getTile(15, 2)!.occupancy).toBe('empty');
    expect(map.getTile(17, 2)!.occupancy).toBe('empty');
    // Ids stay monotonic after a clear.
    const third = map.placeRideEntranceExit(11, { x: 15, z: 1 }, 90, { x: 17, z: 1 }, 270);
    expect(third).not.toBeNull();
    expect(third!.id).toBe(second!.id + 1);

    // Unknown / invalid clears are no-ops.
    const rev = map.revision;
    expect(map.clearRideEntranceExit(5)).toBe(false);
    expect(map.clearRideEntranceExit(0)).toBe(false);
    expect(map.clearRideEntranceExit(-1)).toBe(false);
    expect(map.clearRideEntranceExit(1.5)).toBe(false);
    expect(map.revision).toBe(rev);
  });

  it('protects booth tiles from build tools and terrain edits', () => {
    const map = pathColumn();
    const pair = map.placeRideEntranceExit(1, { x: 15, z: 1 }, 90, { x: 17, z: 2 }, 270);
    expect(pair).not.toBeNull();

    expect(map.canPlacePath(15, 1)).toBe(false);
    expect(map.placePath(15, 1)).toBe(false);
    expect(map.canPlaceStall(15, 1, 'burger', 90)).toBe(false);
    expect(map.placeStall(15, 1, 'burger', 90)).toBeNull();
    expect(map.canPlaceTrackTile(15, 1)).toBe(false);
    expect(map.placeTrackTile(15, 1)).toBe(false);
    expect(map.canPlaceTrackTile(17, 2)).toBe(false);
    expect(map.placeTrackTile(17, 2)).toBe(false);

    const rev = map.revision;
    expect(map.raiseTile(15, 1)).toBe(false);
    expect(map.lowerTile(15, 1)).toBe(false);
    expect(map.raiseTile(17, 2)).toBe(false);
    expect(map.lowerTile(17, 2)).toBe(false);
    // Neighbouring tile sharing a corner with a booth is also protected.
    expect(map.raiseTile(14, 1)).toBe(false);
    expect(map.lowerTile(16, 2)).toBe(false);
    expect(map.revision).toBe(rev);

    // A far-away terrain edit still succeeds.
    expect(map.raiseTile(2, 2)).toBe(true);
    expect(map.revision).toBe(rev + 1);

    // Clearing restores normal placement rules.
    expect(map.clearRideEntranceExit(1)).toBe(true);
    expect(map.canPlacePath(15, 1)).toBe(true);
    expect(map.placePath(15, 1)).toBe(true);
  });
});

// -----------------------------------------------------------------------------
// GuestManager — M4 commands
// -----------------------------------------------------------------------------

describe('GuestManager — M4 ride commands', () => {
  function createHarness(withPath = true): {
    world: WorldMap;
    economy: EconomyManager;
    guests: GuestManager;
  } {
    const world = new WorldMap();
    const economy = new EconomyManager();
    if (withPath) {
      for (let z = 1; z <= 5; z++) expect(world.placePath(16, z)).toBe(true);
    }
    const guests = new GuestManager(world, economy, { seed: 42 });
    return { world, economy, guests };
  }

  it('populates M4 guest defaults and moves a sent guest to the access tile, then waits', () => {
    const { world, guests } = createHarness();
    advanceGuestsUntil(guests, () => guests.getGuest(1)?.state === 'wandering');
    const guest = guests.getGuest(1)!;
    expect(guest.targetRideId).toBeNull();
    expect(guest.queuePosition).toBeNull();
    expect(guest.boardingBatchId).toBeNull();
    expect(guest.boardingSlot).toBeNull();
    expect(guest.ridesCompleted).toBe(0);

    // Add a disconnected path island to prove unreachable access is rejected.
    expect(world.placePath(5, 5)).toBe(true);
    const unchanged = fullGuestSnapshot(guest);
    expect(guests.sendGuestToRide(999, 1, { x: 16, z: 5 })).toBe(false);
    expect(guests.sendGuestToRide(1, 0, { x: 16, z: 5 })).toBe(false);
    expect(guests.sendGuestToRide(1, 1.5 as number, { x: 16, z: 5 })).toBe(false);
    expect(guests.sendGuestToRide(1, 1, { x: 4, z: 4 })).toBe(false);
    expect(guests.sendGuestToRide(1, 1, { x: 5, z: 5 })).toBe(false);
    expect(fullGuestSnapshot(guest)).toEqual(unchanged);

    const access: GridPos = { x: 16, z: 5 };
    expect(guests.sendGuestToRide(1, 1, access)).toBe(true);
    expect(guest.state).toBe('to-ride');
    expect(guest.targetRideId).toBe(1);
    expect(guest.targetStallId).toBeNull();
    expect(guest.queuePosition).toBeNull();
    // Cannot re-command a guest already walking to a ride.
    const sent = fullGuestSnapshot(guest);
    expect(guests.sendGuestToRide(1, 2, access)).toBe(false);
    expect(fullGuestSnapshot(guest)).toEqual(sent);
    // Not ready to enqueue before arriving.
    expect(guests.enqueueRideGuest(1, 1, 0)).toBe(false);

    advanceGuestsUntil(guests, () => guest.tile.x === access.x && guest.tile.z === access.z, 1000);
    expect(guest.state).toBe('to-ride');
    expect(guest.position).toEqual(world.tileToWorld(access.x, access.z));
    const needsAtArrival = { ...guest.needs };
    for (let i = 0; i < 120; i++) guests.tick(1 / 60);
    expect(guest.state).toBe('to-ride');
    expect(guest.tile).toEqual(access);
    expect(guest.position).toEqual(world.tileToWorld(access.x, access.z));
    // Needs continue drifting even while waiting in 'to-ride'.
    expect(guest.needs.thirst).toBeGreaterThan(needsAtArrival.thirst);
  });

  it('allows sending a guest while entering and handles an empty route at the access tile', () => {
    const { world, guests } = createHarness();
    guests.tick(1 / 60);
    const entering = guests.getGuest(1)!;
    expect(entering.state).toBe('entering');
    expect(guests.sendGuestToRide(1, 3, { x: 16, z: 3 })).toBe(true);
    expect(entering.state).toBe('to-ride');
    expect(entering.targetRideId).toBe(3);
    advanceGuestsUntil(guests, () => entering.tile.x === 16 && entering.tile.z === 3, 1000);
    expect(entering.state).toBe('to-ride');
    expect(entering.position).toEqual(world.tileToWorld(16, 3));

    // No-path map: guest wanders at the entrance; route to the same tile is empty.
    const noPath = createHarness(false);
    advanceGuestsUntil(noPath.guests, () => noPath.guests.getGuest(1)?.state === 'wandering');
    const g = noPath.guests.getGuest(1)!;
    expect(g.tile).toEqual({ x: PARK_ENTRANCE.x, z: PARK_ENTRANCE.z });
    expect(noPath.guests.sendGuestToRide(1, 4, { x: PARK_ENTRANCE.x, z: PARK_ENTRANCE.z })).toBe(
      true,
    );
    expect(g.state).toBe('to-ride');
    expect(g.tile).toEqual({ x: PARK_ENTRANCE.x, z: PARK_ENTRANCE.z });
    expect(noPath.guests.enqueueRideGuest(1, 4, 0)).toBe(true);
    expect(g.state).toBe('in-queue');
  });

  it('walks the full queue → boarding → riding → completion flow with locked needs formula', () => {
    const { world, economy, guests } = createHarness();
    advanceGuestsUntil(guests, () => guests.getGuest(1)?.state === 'wandering');
    const guest = guests.getGuest(1)!;

    const access: GridPos = { x: 16, z: 5 };
    expect(guests.sendGuestToRide(1, 1, access)).toBe(true);
    // Mid-route enqueue rejected.
    expect(guests.enqueueRideGuest(1, 1, 0)).toBe(false);
    advanceGuestsUntil(guests, () => guest.tile.x === 16 && guest.tile.z === 5, 1000);

    // enqueue validation
    const beforeEnqueue = fullGuestSnapshot(guest);
    expect(guests.enqueueRideGuest(999, 1, 0)).toBe(false);
    expect(guests.enqueueRideGuest(1, 2, 0)).toBe(false);
    expect(guests.enqueueRideGuest(1, 1, -1)).toBe(false);
    expect(guests.enqueueRideGuest(1, 1, 1.5)).toBe(false);
    expect(fullGuestSnapshot(guest)).toEqual(beforeEnqueue);

    expect(guests.enqueueRideGuest(1, 1, 5)).toBe(true);
    expect(guest.state).toBe('in-queue');
    expect(guest.queuePosition).toBe(5);
    expect(guest.targetRideId).toBe(1);
    expect(guest.tile).toEqual(access);
    expect(guest.position).toEqual(world.tileToWorld(access.x, access.z));
    expect(guest.targetStallId).toBeNull();
    expect(guests.enqueueRideGuest(1, 1, 6)).toBe(false);

    // startBoarding validation
    const beforeBoarding = fullGuestSnapshot(guest);
    expect(guests.startBoardingGuest(999, 1, 1, 0)).toBe(false);
    expect(guests.startBoardingGuest(1, 2, 1, 0)).toBe(false);
    expect(guests.startBoardingGuest(1, 1, 0, 0)).toBe(false);
    expect(guests.startBoardingGuest(1, 1, 1.5, 0)).toBe(false);
    expect(guests.startBoardingGuest(1, 1, 1, -1)).toBe(false);
    expect(guests.startBoardingGuest(1, 1, 1, RIDE_BOARDING_CAPACITY)).toBe(false);
    expect(guests.startBoardingGuest(1, 1, 1, 0.5)).toBe(false);
    expect(fullGuestSnapshot(guest)).toEqual(beforeBoarding);

    expect(guests.startBoardingGuest(1, 1, 3, 2)).toBe(true);
    expect(guest.state).toBe('boarding');
    expect(guest.queuePosition).toBeNull();
    expect(guest.boardingBatchId).toBe(3);
    expect(guest.boardingSlot).toBe(2);
    expect(guest.targetRideId).toBe(1);
    expect(guest.position).toEqual(world.tileToWorld(access.x, access.z));
    expect(guests.startBoardingGuest(1, 1, 4, 0)).toBe(false);

    // boardRideGuest validation
    const beforeBoard = fullGuestSnapshot(guest);
    expect(guests.boardRideGuest(999, 1, 3)).toBe(false);
    expect(guests.boardRideGuest(1, 2, 3)).toBe(false);
    expect(guests.boardRideGuest(1, 1, 4)).toBe(false);
    expect(fullGuestSnapshot(guest)).toEqual(beforeBoard);

    expect(guests.boardRideGuest(1, 1, 3)).toBe(true);
    expect(guest.state).toBe('riding');
    expect(guest.boardingBatchId).toBe(3);
    expect(guest.boardingSlot).toBe(2);
    expect(guest.queuePosition).toBeNull();
    expect(guest.position).toEqual(world.tileToWorld(access.x, access.z));
    expect(guests.boardRideGuest(1, 1, 3)).toBe(false);

    // completeRideGuest validation
    const exitAccess: GridPos = { x: 16, z: 2 };
    const ratings: CoasterRatings = {
      maxSpeed: 12,
      maxDrop: 5,
      airtimeSeconds: 0.4,
      maxLateralG: 1.2,
      excitement: 8,
      intensity: 6,
      nausea: 4,
    };
    const beforeComplete = fullGuestSnapshot(guest);
    expect(guests.completeRideGuest(999, 1, exitAccess, ratings)).toBe(false);
    expect(guests.completeRideGuest(1, 2, exitAccess, ratings)).toBe(false);
    expect(guests.completeRideGuest(1, 1, { x: 4, z: 4 }, ratings)).toBe(false);
    expect(guests.completeRideGuest(1, 1, { x: -1, z: 0 }, ratings)).toBe(false);
    expect(guests.completeRideGuest(1, 1, null as unknown as GridPos, ratings)).toBe(false);
    expect(
      guests.completeRideGuest(1, 1, exitAccess, { ...ratings, excitement: Number.NaN }),
    ).toBe(false);
    expect(guests.completeRideGuest(1, 1, exitAccess, null as unknown as CoasterRatings)).toBe(
      false,
    );
    expect(fullGuestSnapshot(guest)).toEqual(beforeComplete);

    const pre = { ...guest.needs };
    expect(guests.completeRideGuest(1, 1, exitAccess, ratings)).toBe(true);
    const expectedHappiness = clamp01(
      pre.happiness + RIDE_HAPPINESS_BASE + (RIDE_HAPPINESS_PER_EXCITEMENT * 8) / 10,
    );
    const expectedNausea = clamp01(pre.nausea + (RIDE_NAUSEA_PER_RATING * 4) / 10);
    const expectedHunger = clamp01(pre.hunger + RIDE_HUNGER_DELTA);
    const expectedThirst = clamp01(pre.thirst + RIDE_THIRST_DELTA);
    const expectedEnergy = clamp01(pre.energy - RIDE_ENERGY_COST);
    expect(guest.needs.happiness).toBeCloseTo(expectedHappiness, 12);
    expect(guest.needs.nausea).toBeCloseTo(expectedNausea, 12);
    expect(guest.needs.hunger).toBeCloseTo(expectedHunger, 12);
    expect(guest.needs.thirst).toBeCloseTo(expectedThirst, 12);
    expect(guest.needs.energy).toBeCloseTo(expectedEnergy, 12);

    expect(guest.state).toBe('wandering');
    expect(guest.ridesCompleted).toBe(1);
    expect(guest.targetRideId).toBeNull();
    expect(guest.queuePosition).toBeNull();
    expect(guest.boardingBatchId).toBeNull();
    expect(guest.boardingSlot).toBeNull();
    expect(guest.targetStallId).toBeNull();
    expect(guest.tile).toEqual(exitAccess);
    expect(guest.position).toEqual(world.tileToWorld(exitAccess.x, exitAccess.z));
    // GuestManager never credits fares (CoasterOperations owns tickets).
    expect(economy.transactions.length).toBe(0);
    expect(guests.getGuest(1)).toBe(guest);
    expect(guests.guestCount).toBeGreaterThanOrEqual(1);
    // Second completion is rejected (no longer riding).
    expect(guests.completeRideGuest(1, 1, exitAccess, ratings)).toBe(false);
    expect(guest.ridesCompleted).toBe(1);
  });

  it('clamps post-ride needs into [0, 1] for extreme ratings', () => {
    const { guests } = createHarness();
    advanceGuestsUntil(guests, () => guests.getGuest(1)?.state === 'wandering');
    const guest = guests.getGuest(1)!;
    expect(guests.sendGuestToRide(1, 1, { x: 16, z: 5 })).toBe(true);
    advanceGuestsUntil(guests, () => guest.tile.x === 16 && guest.tile.z === 5, 1000);
    expect(guests.enqueueRideGuest(1, 1, 0)).toBe(true);
    expect(guests.startBoardingGuest(1, 1, 1, 0)).toBe(true);
    expect(guests.boardRideGuest(1, 1, 1)).toBe(true);
    const pre = { ...guest.needs };
    const ratings: CoasterRatings = {
      maxSpeed: 90,
      maxDrop: 40,
      airtimeSeconds: 9,
      maxLateralG: 9,
      excitement: 1000,
      intensity: 10,
      nausea: 1000,
    };
    expect(guests.completeRideGuest(1, 1, { x: 16, z: 1 }, ratings)).toBe(true);
    expect(guest.needs.happiness).toBe(1);
    expect(guest.needs.nausea).toBe(1);
    expect(guest.needs.hunger).toBe(clamp01(pre.hunger + RIDE_HUNGER_DELTA));
    expect(guest.needs.thirst).toBe(clamp01(pre.thirst + RIDE_THIRST_DELTA));
    expect(guest.needs.energy).toBe(clamp01(pre.energy - RIDE_ENERGY_COST));
    for (const value of Object.values(guest.needs)) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
    }
  });

  it('releases ride-bound guests from every state with safe landing fallbacks', () => {
    const { world, guests } = createHarness();
    advanceGuestsUntil(guests, () => guests.getGuest(1)?.state === 'wandering');
    const guest = guests.getGuest(1)!;
    const access: GridPos = { x: 16, z: 5 };

    // Rejections while wandering / unknown.
    expect(guests.releaseRideGuest(999, 1, { x: 16, z: 2 })).toBe(false);
    expect(guests.releaseRideGuest(1, 1, { x: 16, z: 2 })).toBe(false);

    // to-ride mid-route → explicit walkable landing; needs/ridesCompleted unchanged.
    expect(guests.sendGuestToRide(1, 1, access)).toBe(true);
    for (let i = 0; i < 12; i++) guests.tick(1 / 60);
    expect(guest.state).toBe('to-ride');
    expect(guest.tile).not.toEqual(access);
    const midNeeds = { ...guest.needs };
    const midSnap = fullGuestSnapshot(guest);
    expect(guests.releaseRideGuest(1, 2, { x: 16, z: 2 })).toBe(false);
    expect(fullGuestSnapshot(guest)).toEqual(midSnap);
    expect(guests.releaseRideGuest(1, 1, { x: 16, z: 2 })).toBe(true);
    expect(guest.state).toBe('wandering');
    expect(guest.tile).toEqual({ x: 16, z: 2 });
    expect(guest.position).toEqual(world.tileToWorld(16, 2));
    expect(guest.targetRideId).toBeNull();
    expect(guest.ridesCompleted).toBe(0);
    expect(guest.needs).toEqual(midNeeds);
    // Already released: no longer ride-bound.
    expect(guests.releaseRideGuest(1, 1, { x: 16, z: 2 })).toBe(false);

    // to-ride arriving at access → invalid landing falls back to current tile.
    expect(guests.sendGuestToRide(1, 1, access)).toBe(true);
    advanceGuestsUntil(guests, () => guest.tile.x === 16 && guest.tile.z === 5, 1000);
    expect(guests.releaseRideGuest(1, 1, { x: 4, z: 4 })).toBe(true);
    expect(guest.state).toBe('wandering');
    expect(guest.tile).toEqual(access);

    // in-queue → valid landing.
    expect(guests.sendGuestToRide(1, 1, access)).toBe(true);
    expect(guests.enqueueRideGuest(1, 1, 0)).toBe(true);
    expect(guest.state).toBe('in-queue');
    const queueNeeds = { ...guest.needs };
    expect(guests.releaseRideGuest(1, 1, { x: 16, z: 4 })).toBe(true);
    expect(guest.state).toBe('wandering');
    expect(guest.tile).toEqual({ x: 16, z: 4 });
    expect(guest.queuePosition).toBeNull();
    expect(guest.ridesCompleted).toBe(0);
    expect(guest.needs).toEqual(queueNeeds);

    // boarding → invalid landing falls back to its own walkable tile.
    expect(guests.sendGuestToRide(1, 1, access)).toBe(true);
    advanceGuestsUntil(guests, () => guest.tile.x === 16 && guest.tile.z === 5, 1000);
    expect(guests.enqueueRideGuest(1, 1, 0)).toBe(true);
    expect(guests.startBoardingGuest(1, 1, 7, 0)).toBe(true);
    expect(guest.state).toBe('boarding');
    expect(guests.releaseRideGuest(1, 1, { x: -5, z: 99 })).toBe(true);
    expect(guest.state).toBe('wandering');
    expect(guest.tile).toEqual(access);
    expect(guest.boardingBatchId).toBeNull();
    expect(guest.boardingSlot).toBeNull();

    // riding → explicit landing; ridesCompleted stays 0 (no post-ride bonus).
    expect(guests.sendGuestToRide(1, 1, access)).toBe(true);
    advanceGuestsUntil(guests, () => guest.tile.x === 16 && guest.tile.z === 5, 1000);
    expect(guests.enqueueRideGuest(1, 1, 0)).toBe(true);
    expect(guests.startBoardingGuest(1, 1, 8, 0)).toBe(true);
    expect(guests.boardRideGuest(1, 1, 8)).toBe(true);
    expect(guest.state).toBe('riding');
    const ridingNeeds = { ...guest.needs };
    expect(guests.releaseRideGuest(1, 1, { x: 16, z: 2 })).toBe(true);
    expect(guest.state).toBe('wandering');
    expect(guest.tile).toEqual({ x: 16, z: 2 });
    expect(guest.ridesCompleted).toBe(0);
    expect(guest.boardingBatchId).toBeNull();
    expect(guest.targetRideId).toBeNull();
    expect(guest.needs).toEqual(ridingNeeds);
    expect(guests.guestCount).toBeGreaterThanOrEqual(1);
    expect(guests.getGuest(1)).toBe(guest);
  });
});

// -----------------------------------------------------------------------------
// CoasterOperations — construction, booths, open/close/reset lifecycle
// -----------------------------------------------------------------------------

describe('CoasterOperations — lifecycle, booths and views', () => {
  it('exposes the documented initial closed snapshot and delegates booth placement', () => {
    const world = new WorldMap();
    const economy = new EconomyManager();
    const guests = new GuestManager(world, economy, { seed: 7 });
    const builder = new CoasterBuilder(world);
    const physics = new CoasterPhysics();
    const ops = new CoasterOperations(world, economy, physics);

    // No coaster loaded yet: booth and open preconditions fail.
    expect(ops.phase).toBe('closed');
    expect(ops.openEventId).toBe(0);
    expect(ops.openedRideId).toBeNull();
    expect(ops.rideId).toBeNull();
    expect(ops.entranceExit).toBeNull();
    expect(ops.coaster).toBeNull();
    expect(ops.train).toBeNull();
    expect(ops.ticketPrice).toBe(RIDE_TICKET_PRICE);
    expect(ops.queueCapacity).toBe(RIDE_QUEUE_MAX);
    expect(ops.queueLength).toBe(0);
    expect(ops.queueGuestIds).toEqual([]);
    expect(ops.boardingCapacity).toBe(RIDE_BOARDING_CAPACITY);
    expect(ops.boardingBatchId).toBeNull();
    expect(ops.boardingCount).toBe(0);
    expect(ops.boardingGuestIds).toEqual([]);
    expect(ops.boardingRemainingSeconds).toBe(0);
    expect(ops.ridingBatchId).toBeNull();
    expect(ops.ridingCount).toBe(0);
    expect(ops.ridingGuestIds).toEqual([]);
    expect(ops.stallRecoveryRemainingSeconds).toBe(0);
    expect(ops.stats).toMatchObject({
      boardings: 0,
      completedRides: 0,
      ridersCompleted: 0,
      abortedRiders: 0,
      revenue: 0,
      stalledRuns: 0,
      lastRideRiders: 0,
      lastRideDurationSeconds: 0,
      lastRideStats: null,
    });
    expect(ops.getFacilityPositions()).toEqual([]);
    expect(ops.canOpen()).toBe(false);
    expect(ops.open()).toBe(false);
    expect(ops.openEventId).toBe(0);
    expect(ops.close()).toBe(false);
    expect(ops.clearEntranceExit()).toBe(false);
    expect(ops.canPlaceEntranceExit({ x: 15, z: 10 }, 90, { x: 17, z: 11 }, 270)).toBe(false);
    expect(ops.placeEntranceExit({ x: 15, z: 10 }, 90, { x: 17, z: 11 }, 270)).toBeNull();

    // bindGuests one-way binding while closed, including unbinding with null.
    expect(ops.bindGuests(guests)).toBe(true);
    expect(ops.bindGuests(null)).toBe(true);
    expect(ops.bindGuests(42 as unknown as RideGuestManager)).toBe(false);
    expect(ops.bindGuests(guests)).toBe(true);

    // Circuit loaded and connected path for booth access tiles.
    for (let z = 1; z <= 11; z++) world.placePath(16, z);
    placeCircuitOn(builder, RING_PLACEMENTS);
    physics.setCoaster(builder.getCoaster());
    expect(ops.rideId).toBe(1);
    expect(ops.coaster).not.toBeNull();
    expect(ops.train?.state).toBe('running'); // M3 auto test train
    expect(ops.entranceExit).toBeNull();

    // Booth placement through the controller is free (no economy change).
    const revBefore = world.revision;
    const cashBefore = economy.cash;
    expect(ops.canPlaceEntranceExit({ x: 15, z: 10 }, 90, { x: 17, z: 11 }, 270)).toBe(true);
    // Invalid placement returns null with no revision bump.
    expect(ops.placeEntranceExit({ x: 15, z: 10 }, 90, { x: 16, z: 10 }, 270)).toBeNull();
    expect(world.revision).toBe(revBefore);
    expect(ops.canOpen()).toBe(false);

    const pair = ops.placeEntranceExit({ x: 15, z: 10 }, 90, { x: 17, z: 11 }, 270);
    expect(pair).not.toBeNull();
    expect(world.revision).toBe(revBefore + 1);
    expect(economy.cash).toBe(cashBefore);
    expect(ops.entranceExit).toBe(pair);
    expect(ops.canOpen()).toBe(true);
    // Duplicate placement for the same ride is rejected.
    expect(ops.canPlaceEntranceExit({ x: 15, z: 11 }, 90, { x: 17, z: 10 }, 270)).toBe(false);
    expect(ops.placeEntranceExit({ x: 15, z: 11 }, 90, { x: 17, z: 10 }, 270)).toBeNull();

    // Facility positions use map.tileToWorld for booth and access tiles.
    const facilities = ops.getFacilityPositions();
    expect(facilities).toHaveLength(1);
    const pos = facilities[0];
    expect(pos.rideId).toBe(1);
    expect(pos.entranceExitId).toBe(pair!.id);
    expect(pos.entrance).toEqual(world.tileToWorld(15, 10));
    expect(pos.exit).toEqual(world.tileToWorld(17, 11));
    expect(pos.entranceAccess).toEqual(world.tileToWorld(16, 10));
    expect(pos.exitAccess).toEqual(world.tileToWorld(16, 11));
    expect(pos.entranceRotation).toBe(90);
    expect(pos.exitRotation).toBe(270);
    expect(Object.isFrozen(pos)).toBe(true);
    expect(Object.isFrozen(pos.entrance)).toBe(true);

    // open() resets the pre-opening M3 test train idle and bumps the event id.
    expect(ops.open()).toBe(true);
    expect(ops.phase).toBe('open');
    expect(ops.openEventId).toBe(1);
    expect(ops.openedRideId).toBe(1);
    expect(ops.train?.state).toBe('idle');
    expect(ops.train?.speed).toBe(0);
    expect(ops.train?.distance).toBe(0);
    expect(ops.open()).toBe(false);
    expect(ops.openEventId).toBe(1);
    expect(ops.bindGuests(null)).toBe(false);
    expect(ops.bindGuests(guests)).toBe(false);

    // While open, booth mutation is refused.
    expect(ops.canPlaceEntranceExit({ x: 15, z: 11 }, 90, { x: 17, z: 10 }, 270)).toBe(false);
    expect(ops.placeEntranceExit({ x: 15, z: 11 }, 90, { x: 17, z: 10 }, 270)).toBeNull();
    expect(ops.clearEntranceExit()).toBe(false);
    expect(ops.entranceExit).toBe(pair);

    // close() returns to closed, preserves event id/opened ride, resets train.
    expect(ops.close()).toBe(true);
    expect(ops.phase).toBe('closed');
    expect(ops.openEventId).toBe(1);
    expect(ops.openedRideId).toBe(1);
    expect(ops.train?.state).toBe('idle');
    expect(ops.close()).toBe(false);
    expect(ops.canOpen()).toBe(true);

    // Re-open bumps the event id again; reset zeroes event id and stats.
    expect(ops.open()).toBe(true);
    expect(ops.openEventId).toBe(2);
    const liveStats = ops.stats;
    ops.reset();
    expect(liveStats.boardings).toBe(0);
    expect(ops.phase).toBe('closed');
    expect(ops.openEventId).toBe(0);
    expect(ops.openedRideId).toBeNull();
    expect(ops.train?.state).toBe('idle');
    expect(ops.canOpen()).toBe(true);

    // clearEntranceExit works again once closed.
    expect(ops.clearEntranceExit()).toBe(true);
    expect(ops.entranceExit).toBeNull();
    expect(ops.canOpen()).toBe(false);
    expect(ops.clearEntranceExit()).toBe(false);
  });

  it('lists facility positions for multiple booth pairs in creation order', () => {
    const f = createRingFixture();
    const pair1 = placeRingBooths(f.ops);
    // Directly add a second booth pair through the map for another ride id.
    const pair2 = f.world.placeRideEntranceExit(
      99,
      { x: 15, z: 9 },
      90,
      { x: 17, z: 10 },
      270,
    );
    expect(pair2).not.toBeNull();
    expect(pair2!.entranceAccess).toEqual({ x: 16, z: 9 });
    expect(pair2!.exitAccess).toEqual({ x: 16, z: 10 });
    const facilities = f.ops.getFacilityPositions();
    expect(facilities.map((p) => p.rideId)).toEqual([1, 99]);
    expect(facilities.map((p) => p.entranceExitId)).toEqual([pair1.id, pair2!.id]);
    const second = facilities[1];
    expect(second.entrance).toEqual(f.world.tileToWorld(15, 9));
    expect(second.exit).toEqual(f.world.tileToWorld(17, 10));
    expect(second.entranceAccess).toEqual(f.world.tileToWorld(16, 9));
    expect(second.exitAccess).toEqual(f.world.tileToWorld(16, 10));
  });

  it('ignores non-finite and non-positive dt completely', () => {
    const f = createRingFixture();
    const pair = placeRingBooths(f.ops);
    f.ops.open();
    const before = opsSnapshot(f.ops);
    for (const dt of [0, -0.001, -5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      f.ops.tick(dt);
    }
    expect(opsSnapshot(f.ops)).toEqual(before);
    expect(f.ops.entranceExit).toBe(pair);
    expect(f.ops.train?.state).toBe('idle');
  });

  it('preserves the standalone M3 test train while the ride is closed', () => {
    const f = createRingFixture();
    expect(f.ops.phase).toBe('closed');
    expect(placeRingBooths(f.ops)).not.toBeNull();
    expect(f.physics.train?.state).toBe('running');

    // Control physics with the same circuit, never connected to operations.
    const controlWorld = new WorldMap();
    const controlBuilder = placeCircuit(controlWorld, RING_PLACEMENTS);
    const controlPhysics = new CoasterPhysics();
    controlPhysics.setCoaster(controlBuilder.getCoaster());

    let opsCompleted = false;
    for (let i = 0; i < 3000; i++) {
      fixedStep(f);
      controlPhysics.tick(PHYSICS_DT);
      expect(f.physics.train).toEqual(controlPhysics.train);
      expect(f.ops.phase).toBe('closed');
      // Operations never interferes while closed.
      expect(f.ops.openEventId).toBe(0);
      expect(f.ops.queueLength).toBe(0);
      expect(f.ops.boardingCount).toBe(0);
      expect(f.ops.ridingCount).toBe(0);
      expect(rideTicketTransactions(f.economy)).toHaveLength(0);
      for (const guest of f.guests.getGuests()) {
        expect(isM4State(guest.state)).toBe(false);
      }
      if (f.physics.train?.state === 'completed') {
        opsCompleted = true;
        break;
      }
    }
    expect(opsCompleted).toBe(true);
    expect(f.ops.stats.boardings).toBe(0);
    expect(f.ops.stats.revenue).toBe(0);

    // Explicit free M3 dispatch still works while closed.
    expect(f.physics.dispatch()).toBe(true);
    expect(f.physics.train?.state).toBe('running');
    f.ops.tick(PHYSICS_DT);
    expect(f.physics.train?.state).toBe('running');
    expect(f.ops.phase).toBe('closed');
    expect(f.ops.queueLength).toBe(0);
  });

  it('closes safely when the loaded coaster changes or is removed while open', () => {
    const f = createRingFixture();
    placeRingBooths(f.ops);
    f.ops.open();
    // Give the ride a queued guest to release on the forced close.
    advanceFixedUntil(f, () => {
      fixedStep(f);
      return f.ops.queueLength > 0 || f.ops.boardingCount > 0;
    }, 2000);
    const boundIds = f.guests
      .getGuests()
      .filter((g) => isM4State(g.state))
      .map((g) => g.id);
    expect(boundIds.length).toBeGreaterThan(0);

    // Replace the circuit with a re-closed version (new Coaster.id = 2).
    const nodes = f.builder.getNodes().slice();
    const last = nodes[nodes.length - 1];
    const undone = f.builder.undo();
    expect(undone).not.toBeNull();
    const reclosed = f.builder.placePiece(last.x, last.z, last.type, last.heading);
    expect(reclosed).not.toBeNull();
    const newCoaster = f.builder.getCoaster();
    expect(newCoaster?.id).not.toBe(1);
    f.physics.setCoaster(newCoaster);

    f.ops.tick(PHYSICS_DT);
    expect(f.ops.phase).toBe('closed');
    expect(f.ops.openEventId).toBe(1);
    expect(f.ops.openedRideId).toBe(1);
    expect(f.ops.queueLength).toBe(0);
    expect(f.ops.boardingCount).toBe(0);
    expect(f.ops.ridingCount).toBe(0);
    expect(f.physics.train?.state).toBe('idle');
    for (const id of boundIds) {
      const guest = f.guests.getGuest(id)!;
      expect(isM4State(guest.state)).toBe(false);
      expect(guest.targetRideId ?? null).toBeNull();
    }
    expect(f.ops.canOpen()).toBe(false); // booths exist only for rideId 1

    // Removing the coaster while open also forces a clean closed state.
    const f2 = createRingFixture();
    placeRingBooths(f2.ops);
    f2.ops.open();
    advanceFixedUntil(f2, () => {
      fixedStep(f2);
      return f2.guests.getGuests().some((g) => isM4State(g.state));
    }, 2000);
    f2.physics.setCoaster(null);
    f2.ops.tick(PHYSICS_DT);
    expect(f2.ops.phase).toBe('closed');
    expect(f2.physics.coaster).toBeNull();
    expect(f2.physics.train).toBeNull();
    expect(f2.ops.queueLength).toBe(0);
    expect(f2.ops.boardingCount).toBe(0);
    expect(f2.ops.ridingCount).toBe(0);
    expect(f2.guests.getGuests().every((g) => !isM4State(g.state))).toBe(true);
  });
});

// -----------------------------------------------------------------------------
// CoasterOperations — full playable layout, fares and determinism
// -----------------------------------------------------------------------------

describe('CoasterOperations — playable layout, tickets and determinism', () => {
  it('runs the documented playable layout end-to-end with exactly one fare per boarding', () => {
    const f = createRingFixture(7);
    const pair = placeRingBooths(f.ops);
    expect(pair.entranceAccess).toEqual({ x: 16, z: 10 });
    expect(pair.exitAccess).toEqual({ x: 16, z: 11 });
    expect(f.ops.open()).toBe(true);
    expect(f.ops.openEventId).toBe(1);

    const boardedEvents = new Set<number>();
    const completedEvents = new Set<number>();
    const prevStates = new Map<number, GuestState>();
    let maxRidesSeen = 0;
    let maxQueue = 0;
    let maxBoarding = 0;
    let maxRiding = 0;
    let maxPending = 0;
    const batchSizes: number[] = [];
    let lastSeenBatchId: number | null = null;

    for (let tick = 0; tick < 4000; tick++) {
      fixedStep(f);

      expect(f.ops.queueLength).toBeLessThanOrEqual(RIDE_QUEUE_MAX);
      expect(f.ops.boardingCount).toBeLessThanOrEqual(RIDE_BOARDING_CAPACITY);
      expect(f.ops.ridingCount).toBeLessThanOrEqual(RIDE_BOARDING_CAPACITY);
      maxQueue = Math.max(maxQueue, f.ops.queueLength);
      maxBoarding = Math.max(maxBoarding, f.ops.boardingCount);
      maxRiding = Math.max(maxRiding, f.ops.ridingCount);

      // Queue + to-ride guest invitations never exceed 12.
      let toRide = 0;
      for (const guest of f.guests.getGuests()) {
        expect(isPositiveInteger(guest.id)).toBe(true);
        expect(Number.isFinite(guest.position.x)).toBe(true);
        expect(Number.isFinite(guest.position.y)).toBe(true);
        expect(Number.isFinite(guest.position.z)).toBe(true);
        for (const value of Object.values(guest.needs)) {
          expect(value).toBeGreaterThanOrEqual(0);
          expect(value).toBeLessThanOrEqual(1);
        }
        const rideId = guest.targetRideId ?? null;
        if (guest.state === 'to-ride' && rideId === 1) toRide += 1;
        if (guest.state === 'in-queue' || guest.state === 'boarding' || guest.state === 'riding') {
          expect(rideId).toBe(1);
        }
        const rides = guest.ridesCompleted ?? 0;
        maxRidesSeen = Math.max(maxRidesSeen, rides);
        if (isM4State(guest.state)) {
          // A guest that already completed a ride is never invited again.
          expect(rides).toBe(0);
        }
        const prev = prevStates.get(guest.id);
        if (prev !== undefined && prev !== 'riding' && guest.state === 'riding') {
          expect(boardedEvents.has(guest.id)).toBe(false);
          boardedEvents.add(guest.id);
        }
        if (prev === 'riding' && guest.state === 'wandering') {
          expect(completedEvents.has(guest.id)).toBe(false);
          completedEvents.add(guest.id);
          expect(guest.tile).toEqual(pair.exitAccess);
          expect(guest.ridesCompleted).toBe(1);
        }
        prevStates.set(guest.id, guest.state);
      }
      const pending = f.ops.queueLength + toRide;
      expect(pending).toBeLessThanOrEqual(RIDE_QUEUE_MAX);
      maxPending = Math.max(maxPending, pending);

      // Exactly one ticket credit per boarded guest, in lockstep with stats.
      const tickets = rideTicketTransactions(f.economy);
      expect(tickets.length).toBe(f.ops.stats.boardings);
      expect(tickets.every((tx) => tx.amount === RIDE_TICKET_PRICE)).toBe(true);
      expect(tickets.every((tx) => tx.label === RIDE_TICKET_LABEL)).toBe(true);
      expect(f.ops.stats.revenue).toBe(f.ops.stats.boardings * RIDE_TICKET_PRICE);
      expect(f.ops.stats.boardings).toBe(
        f.ops.stats.ridersCompleted + f.ops.ridingCount,
      );

      // Track dispatched batches and their sizes.
      if (f.ops.ridingBatchId !== null && f.ops.ridingBatchId !== lastSeenBatchId) {
        lastSeenBatchId = f.ops.ridingBatchId;
        batchSizes.push(f.ops.ridingCount);
        expect(f.ops.ridingCount).toBeGreaterThanOrEqual(1);
        expect(f.ops.ridingCount).toBeLessThanOrEqual(RIDE_BOARDING_CAPACITY);
      }

      if (f.ops.stats.completedRides >= 2) break;
    }

    expect(f.ops.stats.completedRides).toBeGreaterThanOrEqual(2);
    expect(f.ops.stats.boardings).toBeGreaterThan(0);
    expect(f.ops.stats.ridersCompleted).toBeGreaterThan(0);
    expect(f.ops.stats.stalledRuns).toBe(0);
    expect(f.ops.stats.abortedRiders).toBe(0);
    expect(f.ops.stats.revenue).toBe(f.ops.stats.boardings * RIDE_TICKET_PRICE);
    expect(f.ops.stats.lastRideRiders).toBeGreaterThanOrEqual(1);
    expect(f.ops.stats.lastRideRiders).toBeLessThanOrEqual(RIDE_BOARDING_CAPACITY);
    expect(f.ops.stats.lastRideDurationSeconds).toBeGreaterThan(0);
    expect(f.ops.stats.lastRideStats).not.toBeNull();
    expect(f.ops.stats.lastRideStats!.maxSpeed).toBeGreaterThan(0);
    expect(f.ops.stats.lastRideStats!.maxDrop).toBeGreaterThanOrEqual(0);

    // Boarded guests completed once each and every ticket mapped to a boarding.
    expect(f.ops.stats.boardings).toBe(boardedEvents.size);
    expect(f.ops.stats.ridersCompleted).toBe(completedEvents.size);
    expect(maxRidesSeen).toBeLessThanOrEqual(RIDE_MAX_RIDES_PER_GUEST);
    expect(batchSizes.length).toBeGreaterThanOrEqual(2);

    // Economy only received ticket income (building/test runs are free).
    expect(rideTicketTransactions(f.economy).length).toBe(f.ops.stats.boardings);
    expect(f.economy.cash).toBe(10_000 + f.ops.stats.revenue);
    expect(f.economy.totalSpent).toBe(0);
    expect(f.economy.totalEarned).toBe(f.ops.stats.revenue);
    expect(maxQueue).toBeLessThanOrEqual(RIDE_QUEUE_MAX);
    expect(maxBoarding).toBeLessThanOrEqual(RIDE_BOARDING_CAPACITY);
    expect(maxRiding).toBeLessThanOrEqual(RIDE_BOARDING_CAPACITY);
    expect(maxPending).toBeLessThanOrEqual(RIDE_QUEUE_MAX);
    expect(f.ops.openEventId).toBe(1);
    expect(f.ops.phase).toBe('open');
  });

  it('is fully deterministic for the same seed/layout/step sequence', () => {
    function run(): { snapshots: unknown[]; final: unknown } {
      const f = createRingFixture(7);
      placeRingBooths(f.ops);
      f.ops.open();
      const snapshots: unknown[] = [];
      for (let tick = 1; tick <= 1600; tick++) {
        fixedStep(f);
        if (tick === 300 || tick === 900 || tick === 1600) {
          snapshots.push({
            tick,
            guests: f.guests.getGuests().map(fullGuestSnapshot),
            ops: opsSnapshot(f.ops),
            economy: {
              cash: f.economy.cash,
              totalEarned: f.economy.totalEarned,
              totalSpent: f.economy.totalSpent,
              transactions: f.economy.transactions.map((tx) => ({ ...tx })),
            },
            train: f.physics.train
              ? {
                  ...f.physics.train,
                  carDistances: [...f.physics.train.carDistances],
                  stats: { ...f.physics.train.stats },
                }
              : null,
          });
        }
      }
      const final = snapshots[snapshots.length - 1];
      return { snapshots, final };
    }

    const a = run();
    const b = run();
    expect(a.snapshots).toEqual(b.snapshots);
    expect(a.final).toEqual(b.final);
    // Ensure the simulation actually exercised rides, not an idle trace.
    const finalGuests = (a.final as { guests: unknown[] }).guests;
    expect(finalGuests.length).toBeGreaterThan(0);
    const final = a.final as {
      ops: { stats: { boardings: number; completedRides: number; revenue: number } };
    };
    expect(final.ops.stats.boardings).toBeGreaterThan(0);
    expect(final.ops.stats.completedRides).toBeGreaterThan(0);
    expect(final.ops.stats.revenue).toBe(final.ops.stats.boardings * RIDE_TICKET_PRICE);
  });
});

// -----------------------------------------------------------------------------
// CoasterOperations — FIFO queue (max 12), boarding (max 6) and fares
// -----------------------------------------------------------------------------

describe('CoasterOperations — FIFO queue, boarding batches and fares', () => {
  it('caps invitations at 12, boards FIFO in batches of at most 6 and credits one fare each', () => {
    const f = createQueueFixture(7, 2400);
    expect(f.guests.guestCount).toBe(20);
    expect(Object.keys(countStates(f.guests))).toEqual(['wandering']);

    expect(f.ops.open()).toBe(true);
    expect(f.ops.openEventId).toBe(1);

    // Tick 1: invitations go out to the first 12 wandering guests in creation order.
    fixedStep(f);
    expect(f.ops.queueLength).toBe(0);
    expect(f.ops.boardingBatchId).toBeNull();
    const invited = f.guests
      .getGuests()
      .filter((g) => g.state === 'to-ride')
      .map((g) => g.id);
    expect(invited).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

    // Tick 2: all 12 enqueue, the front 6 start staging; next 6 are invited.
    fixedStep(f);
    expect(f.ops.queueGuestIds).toEqual([7, 8, 9, 10, 11, 12]);
    expect(f.ops.boardingBatchId).toBe(1);
    expect(f.ops.boardingGuestIds).toEqual([1, 2, 3, 4, 5, 6]);
    expect(f.ops.boardingRemainingSeconds).toBeCloseTo(RIDE_BOARDING_SECONDS, 12);
    const againInvited = f.guests
      .getGuests()
      .filter((g) => g.state === 'to-ride')
      .map((g) => g.id);
    expect(againInvited).toEqual([13, 14, 15, 16, 17, 18]);
    // Guests 19/20 stay wandering: pending (6 queue + 6 to-ride) is already 12.
    for (const id of [19, 20]) expect(f.guests.getGuest(id)!.state).toBe('wandering');

    // Tick 3: the second wave enqueues to the tail, filling the queue to 12
    // while batch 1 is still staging; no fare is credited yet.
    fixedStep(f);
    expect(f.ops.queueGuestIds).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
    expect(f.ops.queueLength).toBe(RIDE_QUEUE_MAX);
    expect(f.ops.boardingBatchId).toBe(1);
    expect(f.ops.boardingGuestIds).toEqual([1, 2, 3, 4, 5, 6]);
    expect(f.ops.boardingRemainingSeconds).toBeCloseTo(RIDE_BOARDING_SECONDS - PHYSICS_DT, 12);
    expect(f.ops.ridingBatchId).toBeNull();
    expect(f.ops.stats.boardings).toBe(0);
    expect(f.economy.transactions.length).toBe(0);
    for (const id of [19, 20]) expect(f.guests.getGuest(id)!.state).toBe('wandering');

    // Staging lasts ~1.0 s: no boarding/fare until the timer reaches 0.
    let guard = 0;
    while (f.ops.ridingBatchId === null && guard < 200) {
      expect(f.ops.boardingBatchId).toBe(1);
      expect(f.ops.stats.boardings).toBe(0);
      expect(f.economy.transactions.length).toBe(0);
      fixedStep(f);
      guard++;
    }
    expect(f.ops.ridingBatchId).toBe(1);
    expect(f.ops.boardingBatchId).toBeNull();
    expect(f.ops.ridingGuestIds).toEqual([1, 2, 3, 4, 5, 6]);
    expect(f.ops.stats.boardings).toBe(6);
    expect(f.ops.stats.revenue).toBe(6 * RIDE_TICKET_PRICE);
    expect(f.economy.transactions).toHaveLength(6);
    expect(rideTicketTransactions(f.economy).every((tx) => tx.amount === RIDE_TICKET_PRICE)).toBe(
      true,
    );
    for (const id of [1, 2, 3, 4, 5, 6]) {
      const g = f.guests.getGuest(id)!;
      expect(g.state).toBe('riding');
      expect(g.boardingBatchId).toBe(1);
      expect(g.boardingSlot).toBe(id - 1);
    }
    // Guests 7..12 are still queued front-to-back behind the riders.
    expect(f.ops.queueGuestIds.slice(0, 6)).toEqual([7, 8, 9, 10, 11, 12]);

    // Track batches, riding transitions and fares until three cycles complete.
    const batchHistory: number[][] = [[1, 2, 3, 4, 5, 6]];
    const seenRidingIds = new Set<number>([1, 2, 3, 4, 5, 6]);
    let seenBatch: number | null = f.ops.ridingBatchId;
    let ticketsSeen = rideTicketTransactions(f.economy).length;
    let boardingsSeen = f.ops.stats.boardings;
    for (let tick = 0; tick < 4000 && f.ops.stats.completedRides < 3; tick++) {
      fixedStep(f);
      expect(f.ops.queueLength).toBeLessThanOrEqual(RIDE_QUEUE_MAX);
      expect(f.ops.boardingCount).toBeLessThanOrEqual(RIDE_BOARDING_CAPACITY);
      expect(f.ops.ridingCount).toBeLessThanOrEqual(RIDE_BOARDING_CAPACITY);
      expect(f.ops.stats.revenue).toBe(f.ops.stats.boardings * RIDE_TICKET_PRICE);
      const tickets = rideTicketTransactions(f.economy).length;
      expect(tickets).toBe(f.ops.stats.boardings);
      if (f.ops.ridingBatchId !== null && f.ops.ridingBatchId !== seenBatch) {
        seenBatch = f.ops.ridingBatchId;
        const ridingIds = [...f.ops.ridingGuestIds];
        batchHistory.push(ridingIds);
        // Every dispatched rider is newly boarded and uniquely charged one fare.
        const deltaBoardings = f.ops.stats.boardings - boardingsSeen;
        const deltaTickets = tickets - ticketsSeen;
        expect(deltaBoardings).toBe(ridingIds.length);
        expect(deltaTickets).toBe(ridingIds.length);
        boardingsSeen = f.ops.stats.boardings;
        ticketsSeen = tickets;
        for (const id of ridingIds) {
          expect(seenRidingIds.has(id)).toBe(false);
          seenRidingIds.add(id);
          const guest = f.guests.getGuest(id)!;
          expect(guest.state).toBe('riding');
          expect(guest.ridesCompleted).toBe(0);
        }
      }
    }

    expect(f.ops.stats.completedRides).toBeGreaterThanOrEqual(3);
    expect(batchHistory.length).toBeGreaterThanOrEqual(3);
    expect(batchHistory[0]).toEqual([1, 2, 3, 4, 5, 6]);
    expect(batchHistory[1]).toEqual([7, 8, 9, 10, 11, 12]);
    expect(batchHistory[2]).toEqual([13, 14, 15, 16, 17, 18]);
    for (const batch of batchHistory) {
      expect(batch.length).toBeGreaterThanOrEqual(1);
      expect(batch.length).toBeLessThanOrEqual(RIDE_BOARDING_CAPACITY);
    }
    // Guests 19 and 20 were only invited once pending dropped below 12; by
    // the end of the third cycle they have entered the ride pipeline.
    for (const id of [19, 20]) {
      const guest = f.guests.getGuest(id)!;
      expect(['to-ride', 'in-queue', 'boarding', 'riding']).toContain(guest.state);
    }

    expect(f.ops.stats.boardings).toBe(f.ops.stats.ridersCompleted + f.ops.ridingCount);
    expect(f.ops.stats.revenue).toBe(f.ops.stats.boardings * RIDE_TICKET_PRICE);
    expect(rideTicketTransactions(f.economy).length).toBe(f.ops.stats.boardings);
    expect(seenRidingIds.size).toBe(f.ops.stats.boardings);
    for (const id of seenRidingIds) {
      const guest = f.guests.getGuest(id);
      if (guest !== null) expect(guest.ridesCompleted ?? 0).toBeLessThanOrEqual(1);
    }
    // Completed riders are released at the exit access; no guest lost.
    expect(f.guests.guestCount).toBeGreaterThanOrEqual(20);
  });

  it('keeps a staging batch at timer 0 with no fares when dispatch fails, then retries', () => {
    const world = new WorldMap();
    const economy = new EconomyManager();
    const guests = new GuestManager(world, economy, { seed: 7 });
    const builder = placeCircuit(world, RING_PLACEMENTS);
    const inner = new CoasterPhysics();
    const flaky = new FlakyPhysics(inner);
    const ops = new CoasterOperations(world, economy, flaky);
    expect(ops.bindGuests(guests)).toBe(true);
    inner.setCoaster(builder.getCoaster());
    expect(ops.placeEntranceExit({ x: 15, z: 0 }, 90, { x: 17, z: 0 }, 270)).not.toBeNull();
    for (let i = 0; i < 600; i++) guests.tick(PHYSICS_DT);
    expect(guests.guestCount).toBeGreaterThanOrEqual(4);
    expect(ops.open()).toBe(true);

    const step = () => {
      guests.tick(PHYSICS_DT);
      ops.tick(PHYSICS_DT);
      flaky.tick(PHYSICS_DT);
    };

    // Stage a batch.
    let guard = 0;
    while (ops.boardingBatchId === null && guard < 100) {
      step();
      guard++;
    }
    expect(ops.boardingBatchId).toBe(1);
    expect(ops.boardingCount).toBeGreaterThan(0);

    flaky.failDispatch = true;
    guard = 0;
    while (ops.boardingRemainingSeconds > 0 && guard < 200) {
      step();
      guard++;
    }
    expect(ops.boardingRemainingSeconds).toBe(0);
    expect(ops.boardingBatchId).toBe(1);
    expect(ops.boardingCount).toBeGreaterThan(0);
    expect(ops.stats.boardings).toBe(0);
    expect(economy.transactions).toHaveLength(0);
    expect(ops.ridingBatchId).toBeNull();
    expect(inner.train?.state).toBe('idle');
    expect(ops.openEventId).toBe(1);

    // Dispatch keeps failing: staging stays parked at timer 0, no fare leaked.
    for (let i = 0; i < 20; i++) {
      step();
      expect(ops.boardingBatchId).toBe(1);
      expect(ops.boardingRemainingSeconds).toBe(0);
      expect(ops.stats.boardings).toBe(0);
      expect(economy.transactions).toHaveLength(0);
      expect(inner.train?.state).toBe('idle');
    }

    // Dispatch succeeds on the next tick: board in slot order, one fare each.
    flaky.failDispatch = false;
    const stagedCount = ops.boardingCount;
    const stagedIds = [...ops.boardingGuestIds];
    step();
    expect(ops.boardingBatchId).toBeNull();
    expect(ops.ridingBatchId).toBe(1);
    expect(ops.ridingCount).toBe(stagedCount);
    expect(ops.ridingGuestIds).toEqual(stagedIds);
    expect(ops.stats.boardings).toBe(stagedCount);
    expect(ops.stats.revenue).toBe(stagedCount * RIDE_TICKET_PRICE);
    expect(rideTicketTransactions(economy)).toHaveLength(stagedCount);
    expect(inner.train?.state).toBe('running');
    expect(ops.openEventId).toBe(1);
  });

  it('excludes a guest rejected by boardRideGuest and credits no fare for them', () => {
    const f = createQueueFixture(7, 2400);
    const baseGuests = f.guests;
    const rejectId = 2;
    const wrapped = new Proxy(baseGuests, {
      get(target, prop, receiver) {
        if (prop === 'boardRideGuest') {
          return (guestId: number, rideId: number, batchId: number) =>
            guestId === rejectId ? false : target.boardRideGuest(guestId, rideId, batchId);
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as unknown as RideGuestManager;
    expect(f.ops.bindGuests(wrapped)).toBe(true);
    expect(f.ops.open()).toBe(true);

    advanceFixedUntil(f, () => f.ops.stats.boardings >= 5, 400);
    expect(f.ops.ridingBatchId).toBe(1);
    expect(f.ops.boardingBatchId).toBeNull();
    expect(f.ops.ridingCount).toBe(5);
    expect(f.ops.ridingGuestIds).toEqual([1, 3, 4, 5, 6]);
    expect(f.ops.stats.boardings).toBe(5);
    expect(f.ops.stats.revenue).toBe(5 * RIDE_TICKET_PRICE);
    expect(rideTicketTransactions(f.economy)).toHaveLength(5);
    expect(rideTicketTransactions(f.economy).every((tx) => tx.amount === RIDE_TICKET_PRICE)).toBe(
      true,
    );
    const rejected = f.guests.getGuest(rejectId)!;
    expect(rejected.state).toBe('wandering');
    expect(rejected.ridesCompleted ?? 0).toBe(0);
    expect(rejected.boardingBatchId ?? null).toBeNull();
    expect(rejected.tile).toEqual({ x: 16, z: 0 });
    expect(f.ops.stats.abortedRiders).toBe(0);
  });
});

// -----------------------------------------------------------------------------
// CoasterOperations — close/reset guest safety
// -----------------------------------------------------------------------------

describe('CoasterOperations — safe close and reset', () => {
  it('releases ride-bound guests on close with no lost guests and no fares for staged guests', () => {
    const f = createQueueFixture(7, 2400);
    expect(f.ops.open()).toBe(true);
    // Tick 1 invites 12; tick 2 enqueues 12, stages batch 1 and invites 6 more.
    fixedStep(f);
    fixedStep(f);
    expect(f.ops.boardingBatchId).toBe(1);
    expect(f.ops.boardingGuestIds).toEqual([1, 2, 3, 4, 5, 6]);
    expect(f.ops.queueGuestIds).toEqual([7, 8, 9, 10, 11, 12]);
    expect(countStates(f.guests)).toEqual({
      boarding: 6,
      'in-queue': 6,
      'to-ride': 6,
      wandering: 2,
    });

    const beforeById = new Map(
      f.guests.getGuests().map((g) => [g.id, { state: g.state, tile: { ...g.tile } }]),
    );
    const guestCountBefore = f.guests.guestCount;
    const revBefore = f.world.revision;
    const cashBefore = f.economy.cash;
    const txBefore = f.economy.transactions.length;

    expect(f.ops.close()).toBe(true);
    expect(f.ops.close()).toBe(false);

    expect(f.ops.phase).toBe('closed');
    expect(f.ops.openEventId).toBe(1);
    expect(f.ops.openedRideId).toBe(1);
    expect(f.ops.queueLength).toBe(0);
    expect(f.ops.queueGuestIds).toEqual([]);
    expect(f.ops.boardingBatchId).toBeNull();
    expect(f.ops.boardingCount).toBe(0);
    expect(f.ops.boardingGuestIds).toEqual([]);
    expect(f.ops.boardingRemainingSeconds).toBe(0);
    expect(f.ops.ridingBatchId).toBeNull();
    expect(f.ops.ridingCount).toBe(0);
    expect(f.ops.ridingGuestIds).toEqual([]);
    expect(f.ops.stallRecoveryRemainingSeconds).toBe(0);
    expect(f.ops.stats.boardings).toBe(0);
    expect(f.ops.stats.revenue).toBe(0);
    expect(f.ops.stats.abortedRiders).toBe(0);
    expect(f.economy.cash).toBe(cashBefore);
    expect(f.economy.transactions).toHaveLength(txBefore);
    expect(f.world.revision).toBe(revBefore);
    expect(f.guests.guestCount).toBe(guestCountBefore);
    expect(f.physics.train?.state).toBe('idle');
    expect(f.physics.train?.speed).toBe(0);

    expect(countStates(f.guests)).toEqual({ wandering: 20 });
    for (const guest of f.guests.getGuests()) {
      expect(isM4State(guest.state)).toBe(false);
      expect(guest.targetRideId ?? null).toBeNull();
      expect(guest.queuePosition ?? null).toBeNull();
      expect(guest.boardingBatchId ?? null).toBeNull();
      expect(guest.boardingSlot ?? null).toBeNull();
      expect(guest.targetStallId).toBeNull();
      expect(guest.ridesCompleted ?? 0).toBe(0);
      expect(f.world.isWalkable(guest.tile.x, guest.tile.z)).toBe(true);
      const prev = beforeById.get(guest.id)!;
      if (prev.state === 'boarding' || prev.state === 'in-queue') {
        expect(guest.tile).toEqual({ x: 16, z: 0 });
      }
    }
  });

  it('releases riders on close without refunds or post-ride bonuses and counts aborted riders', () => {
    const f = createQueueFixture(7, 2400);
    expect(f.ops.open()).toBe(true);
    advanceFixedUntil(f, () => f.ops.ridingBatchId === 1, 400);
    expect(f.ops.ridingBatchId).toBe(1);
    expect(f.ops.ridingGuestIds).toEqual([1, 2, 3, 4, 5, 6]);
    expect(f.ops.stats.boardings).toBe(6);
    expect(f.ops.stats.revenue).toBe(6 * RIDE_TICKET_PRICE);
    expect(rideTicketTransactions(f.economy)).toHaveLength(6);
    expect(f.ops.stats.completedRides).toBe(0);

    const riderIds = [...f.ops.ridingGuestIds];
    const beforeById = new Map(
      f.guests.getGuests().map((g) => [g.id, { state: g.state, tile: { ...g.tile } }]),
    );
    const guestCountBefore = f.guests.guestCount;
    const revBefore = f.world.revision;
    const cashBefore = f.economy.cash;
    const txCountBefore = f.economy.transactions.length;

    expect(f.ops.close()).toBe(true);
    expect(f.ops.phase).toBe('closed');
    expect(f.ops.openEventId).toBe(1);
    expect(f.ops.openedRideId).toBe(1);
    expect(f.ops.stats.boardings).toBe(6);
    expect(f.ops.stats.revenue).toBe(6 * RIDE_TICKET_PRICE);
    expect(f.ops.stats.abortedRiders).toBe(6);
    expect(f.ops.stats.completedRides).toBe(0);
    expect(f.ops.stats.ridersCompleted).toBe(0);
    expect(f.ops.stats.lastRideStats).toBeNull();
    // Fare retained: no refund, no additional credit.
    expect(f.economy.cash).toBe(cashBefore);
    expect(f.economy.transactions).toHaveLength(txCountBefore);
    expect(f.world.revision).toBe(revBefore);
    expect(f.guests.guestCount).toBe(guestCountBefore);
    expect(f.ops.queueLength).toBe(0);
    expect(f.ops.boardingCount).toBe(0);
    expect(f.ops.ridingCount).toBe(0);
    expect(f.physics.train?.state).toBe('idle');

    for (const id of riderIds) {
      const guest = f.guests.getGuest(id)!;
      expect(guest.state).toBe('wandering');
      expect(guest.tile).toEqual({ x: 16, z: 0 });
      expect(guest.ridesCompleted ?? 0).toBe(0);
      expect(guest.targetRideId ?? null).toBeNull();
      expect(guest.boardingBatchId ?? null).toBeNull();
    }
    for (const guest of f.guests.getGuests()) {
      expect(isM4State(guest.state)).toBe(false);
      expect(f.world.isWalkable(guest.tile.x, guest.tile.z)).toBe(true);
      const prev = beforeById.get(guest.id)!;
      if (prev.state === 'in-queue' || prev.state === 'boarding') {
        expect(guest.state).toBe('wandering');
        expect(guest.tile).toEqual({ x: 16, z: 0 });
      }
    }
  });

  it('keeps a to-ride guest on its current walkable tile when closed mid-route', () => {
    const f = createRingFixture(7);
    placeRingBooths(f.ops);
    expect(f.ops.open()).toBe(true);

    let midGuest: Guest | null = null;
    for (let i = 0; i < 2000 && midGuest === null; i++) {
      fixedStep(f);
      const found = f.guests
        .getGuests()
        .find((g) => g.state === 'to-ride' && !(g.tile.x === 16 && g.tile.z === 10));
      if (found !== undefined) midGuest = found;
    }
    expect(midGuest).not.toBeNull();
    const guestId = midGuest!.id;
    const tileBefore = { ...midGuest!.tile };
    const needsBefore = { ...midGuest!.needs };
    const guestCountBefore = f.guests.guestCount;
    const txCountBefore = f.economy.transactions.length;
    const boardingsBefore = f.ops.stats.boardings;
    expect(f.ops.queueLength + f.ops.boardingCount + f.ops.ridingCount).toBeGreaterThanOrEqual(0);

    expect(f.ops.close()).toBe(true);
    const released = f.guests.getGuest(guestId)!;
    expect(released.state).toBe('wandering');
    expect(released.tile).toEqual(tileBefore);
    expect(f.world.isWalkable(released.tile.x, released.tile.z)).toBe(true);
    expect(released.targetRideId ?? null).toBeNull();
    expect(released.ridesCompleted ?? 0).toBe(0);
    expect(released.needs).toEqual(needsBefore);
    expect(f.guests.guestCount).toBe(guestCountBefore);
    expect(f.ops.stats.boardings).toBe(boardingsBefore);
    expect(f.economy.transactions).toHaveLength(txCountBefore);
    for (const guest of f.guests.getGuests()) {
      expect(isM4State(guest.state)).toBe(false);
    }
  });

  it('reset releases ride-bound guests, zeroes stats/event ids and keeps map/economy intact', () => {
    const f = createQueueFixture(7, 2400);
    expect(f.ops.open()).toBe(true);
    advanceFixedUntil(f, () => f.ops.ridingBatchId === 1, 400);
    const liveStats = f.ops.stats;
    expect(liveStats.boardings).toBeGreaterThan(0);
    expect(f.ops.stats.revenue).toBeGreaterThan(0);

    const beforeById = new Map(
      f.guests.getGuests().map((g) => [g.id, { state: g.state, tile: { ...g.tile } }]),
    );
    const guestCountBefore = f.guests.guestCount;
    const cashBefore = f.economy.cash;
    const txCountBefore = f.economy.transactions.length;
    const revBefore = f.world.revision;
    const pairBefore = f.ops.entranceExit;
    expect(pairBefore).not.toBeNull();

    f.ops.reset();
    expect(f.ops.phase).toBe('closed');
    expect(f.ops.openEventId).toBe(0);
    expect(f.ops.openedRideId).toBeNull();
    expect(f.ops.queueLength).toBe(0);
    expect(f.ops.boardingBatchId).toBeNull();
    expect(f.ops.boardingCount).toBe(0);
    expect(f.ops.ridingBatchId).toBeNull();
    expect(f.ops.ridingCount).toBe(0);
    expect(f.ops.stallRecoveryRemainingSeconds).toBe(0);
    expect(f.ops.stats.boardings).toBe(0);
    expect(f.ops.stats.completedRides).toBe(0);
    expect(f.ops.stats.ridersCompleted).toBe(0);
    expect(f.ops.stats.abortedRiders).toBe(0);
    expect(f.ops.stats.revenue).toBe(0);
    expect(f.ops.stats.stalledRuns).toBe(0);
    expect(f.ops.stats.lastRideRiders).toBe(0);
    expect(f.ops.stats.lastRideDurationSeconds).toBe(0);
    expect(f.ops.stats.lastRideStats).toBeNull();
    expect(liveStats.boardings).toBe(0);
    expect(liveStats.revenue).toBe(0);

    expect(f.physics.train?.state).toBe('idle');
    expect(f.economy.cash).toBe(cashBefore);
    expect(f.economy.transactions).toHaveLength(txCountBefore);
    expect(f.world.revision).toBe(revBefore);
    expect(f.ops.entranceExit).toBe(pairBefore);
    expect(f.ops.canOpen()).toBe(true);
    expect(f.guests.guestCount).toBe(guestCountBefore);

    for (const guest of f.guests.getGuests()) {
      expect(isM4State(guest.state)).toBe(false);
      expect(guest.targetRideId ?? null).toBeNull();
      expect(guest.queuePosition ?? null).toBeNull();
      expect(guest.boardingBatchId ?? null).toBeNull();
      expect(guest.boardingSlot ?? null).toBeNull();
      expect(f.world.isWalkable(guest.tile.x, guest.tile.z)).toBe(true);
      const prev = beforeById.get(guest.id)!;
      if (prev.state === 'riding') expect(guest.state).toBe('wandering');
    }

    // Next batch id restarts at 1 and openEventId restarts at 1 after reset.
    expect(f.ops.open()).toBe(true);
    expect(f.ops.openEventId).toBe(1);
    expect(f.ops.openedRideId).toBe(1);
    advanceFixedUntil(f, () => f.ops.boardingBatchId !== null, 100);
    expect(f.ops.boardingBatchId).toBe(1);
    // Reset is safe/idempotent when closed and with no coaster loaded.
    f.ops.reset();
    f.ops.reset();
    expect(f.ops.phase).toBe('closed');
    expect(f.ops.openEventId).toBe(0);
  });
});

// -----------------------------------------------------------------------------
// CoasterOperations — stall detection and automatic recovery
// -----------------------------------------------------------------------------

describe('CoasterOperations — stalled-train recovery', () => {
  it('aborts riders at the exit, preserves the queue and recovers to open after 2 s', () => {
    const f = createStallFixture(7);
    expect(f.ops.open()).toBe(true);
    expect(f.ops.openEventId).toBe(1);

    let stallTick = -1;
    let prevQueue: number[] = [];
    let ridingBeforeStall: number[] = [];
    let txBeforeStall = 0;
    for (let tick = 0; tick < 3000; tick++) {
      prevQueue = [...f.ops.queueGuestIds];
      ridingBeforeStall = [...f.ops.ridingGuestIds];
      txBeforeStall = f.economy.transactions.length;
      fixedStep(f);
      if (f.ops.phase === 'stalled') {
        stallTick = tick;
        break;
      }
    }
    expect(stallTick).toBeGreaterThan(0);
    expect(ridingBeforeStall.length).toBeGreaterThan(0);

    // Stall settled during this tick: riders aborted, train reset, recovery armed.
    expect(f.ops.phase).toBe('stalled');
    expect(f.ops.stats.stalledRuns).toBe(1);
    expect(f.ops.stats.abortedRiders).toBe(ridingBeforeStall.length);
    expect(f.ops.stats.completedRides).toBe(0);
    expect(f.ops.stats.ridersCompleted).toBe(0);
    expect(f.ops.stats.lastRideStats).toBeNull();
    expect(f.ops.stats.boardings).toBe(ridingBeforeStall.length);
    expect(f.ops.stats.revenue).toBe(f.ops.stats.boardings * RIDE_TICKET_PRICE);
    expect(rideTicketTransactions(f.economy)).toHaveLength(f.ops.stats.boardings);
    expect(f.economy.transactions).toHaveLength(txBeforeStall);
    expect(f.economy.cash).toBe(10_000 + f.ops.stats.revenue);
    expect(f.ops.ridingBatchId).toBeNull();
    expect(f.ops.ridingCount).toBe(0);
    expect(f.ops.boardingBatchId).toBeNull();
    expect(f.ops.queueGuestIds).toEqual(prevQueue);
    expect(f.physics.train?.state).toBe('idle');
    expect(f.physics.train?.speed).toBe(0);
    expect(f.physics.train?.distance).toBe(0);
    // Detection tick sets the timer then applies the same tick's countdown.
    expect(f.ops.stallRecoveryRemainingSeconds).toBeCloseTo(
      RIDE_STALL_RECOVERY_SECONDS - PHYSICS_DT,
      10,
    );
    expect(f.ops.openEventId).toBe(1);

    // Riders were released at the exit access with no post-ride bonuses.
    for (const id of ridingBeforeStall) {
      const guest = f.guests.getGuest(id)!;
      expect(guest.state).toBe('wandering');
      expect(guest.tile).toEqual({ x: 16, z: 8 });
      expect(guest.ridesCompleted ?? 0).toBe(0);
      expect(guest.targetRideId ?? null).toBeNull();
    }

    // While stalled: no enqueue, invitations, boarding or dispatch; queue kept.
    const queueAtStall = [...f.ops.queueGuestIds];
    const toRideAtStall = f.guests
      .getGuests()
      .filter((g) => g.state === 'to-ride')
      .map((g) => g.id);
    const boardingsAtStall = f.ops.stats.boardings;
    const cashAtStall = f.economy.cash;
    let expectedRemaining = f.ops.stallRecoveryRemainingSeconds;
    for (let i = 0; i < 10; i++) {
      fixedStep(f);
      expectedRemaining -= PHYSICS_DT;
      expect(f.ops.phase).toBe('stalled');
      expect(f.ops.stallRecoveryRemainingSeconds).toBeCloseTo(expectedRemaining, 10);
      expect(f.ops.queueGuestIds).toEqual(queueAtStall);
      expect(f.ops.boardingBatchId).toBeNull();
      expect(f.ops.ridingBatchId).toBeNull();
      expect(f.ops.stats.boardings).toBe(boardingsAtStall);
      expect(f.economy.cash).toBe(cashAtStall);
      expect(f.ops.openEventId).toBe(1);
      const toRideNow = f.guests
        .getGuests()
        .filter((g) => g.state === 'to-ride')
        .map((g) => g.id);
      expect(toRideNow).toEqual(toRideAtStall);
      for (const guest of f.guests.getGuests()) {
        expect(guest.state === 'boarding' || guest.state === 'riding').toBe(false);
      }
    }

    // Auto-recovery: timer hits <=0, phase returns to open with no new event id.
    let ticksInStalled = 0;
    while (f.ops.phase === 'stalled' && ticksInStalled < 300) {
      fixedStep(f);
      ticksInStalled++;
    }
    expect(f.ops.phase).toBe('open');
    expect(f.ops.openEventId).toBe(1);
    expect(f.ops.stats.stalledRuns).toBe(1);
    expect(f.ops.stallRecoveryRemainingSeconds).toBe(0);
    // Total stall duration (detection tick + subsequent ticks) is ~2 s.
    expect(10 + ticksInStalled).toBeGreaterThanOrEqual(123);
    expect(10 + ticksInStalled).toBeLessThanOrEqual(125);

    // Step 4 runs on the same recovery tick: the retained queue front starts
    // the next batch (any to-ride guest that arrived during the stall enqueues
    // behind it first).
    if (queueAtStall.length > 0) {
      expect(f.ops.boardingBatchId).toBe(2);
      expect(
        f.ops.boardingGuestIds.slice(0, queueAtStall.length),
      ).toEqual(queueAtStall.slice(0, RIDE_BOARDING_CAPACITY));
      expect(f.ops.boardingCount).toBeLessThanOrEqual(RIDE_BOARDING_CAPACITY);
      expect(f.ops.boardingGuestIds.length).toBeGreaterThanOrEqual(queueAtStall.length);
      expect(f.ops.queueLength + f.ops.boardingCount).toBeGreaterThanOrEqual(
        queueAtStall.length,
      );
    } else {
      expect(f.ops.boardingBatchId).toBeNull();
    }

    // Operations resume: the stalled circuit stalls the next batch as well.
    advanceFixedUntil(f, () => f.ops.phase === 'stalled', 1500);
    expect(f.ops.phase).toBe('stalled');
    expect(f.ops.stats.stalledRuns).toBe(2);
    expect(f.ops.openEventId).toBe(1);
    expect(f.ops.stats.boardings).toBeGreaterThan(ridingBeforeStall.length);
    expect(rideTicketTransactions(f.economy)).toHaveLength(f.ops.stats.boardings);
  });

  it('close during the stalled phase cancels recovery and releases waiting guests', () => {
    const f = createStallFixture(7);
    expect(f.ops.open()).toBe(true);

    for (let tick = 0; tick < 3000 && f.ops.phase !== 'stalled'; tick++) {
      fixedStep(f);
    }
    expect(f.ops.phase).toBe('stalled');
    expect(f.ops.stats.stalledRuns).toBe(1);
    const boardingsAtStall = f.ops.stats.boardings;
    const revenueAtStall = f.ops.stats.revenue;
    const abortedAtStall = f.ops.stats.abortedRiders;
    const queueAtStall = [...f.ops.queueGuestIds];
    const toRideAtStall = f.guests
      .getGuests()
      .filter((g) => g.state === 'to-ride')
      .map((g) => g.id);
    const beforeTiles = new Map(
      f.guests.getGuests().map((g) => [g.id, { ...g.tile }]),
    );
    const guestCountBefore = f.guests.guestCount;
    const txCountBefore = f.economy.transactions.length;
    const cashBefore = f.economy.cash;

    expect(f.ops.close()).toBe(true);
    expect(f.ops.phase).toBe('closed');
    expect(f.ops.stallRecoveryRemainingSeconds).toBe(0);
    expect(f.ops.queueLength).toBe(0);
    expect(f.ops.boardingBatchId).toBeNull();
    expect(f.ops.ridingBatchId).toBeNull();
    expect(f.ops.openEventId).toBe(1);
    expect(f.ops.openedRideId).toBe(1);
    expect(f.ops.stats.boardings).toBe(boardingsAtStall);
    expect(f.ops.stats.revenue).toBe(revenueAtStall);
    expect(f.ops.stats.abortedRiders).toBe(abortedAtStall); // waiting guests not riders
    expect(f.ops.stats.stalledRuns).toBe(1);
    expect(f.economy.transactions).toHaveLength(txCountBefore);
    expect(f.economy.cash).toBe(cashBefore);
    expect(f.physics.train?.state).toBe('idle');
    expect(f.guests.guestCount).toBe(guestCountBefore);

    for (const guest of f.guests.getGuests()) {
      expect(isM4State(guest.state)).toBe(false);
      expect(guest.targetRideId ?? null).toBeNull();
      expect(f.world.isWalkable(guest.tile.x, guest.tile.z)).toBe(true);
    }
    // Queue guests land on entranceAccess; to-ride guests keep their own tile.
    for (const id of queueAtStall) {
      expect(f.guests.getGuest(id)!.tile).toEqual({ x: 16, z: 9 });
    }
    for (const id of toRideAtStall) {
      const tileBefore = beforeTiles.get(id)!;
      // If the guest had already reached the access tile, that is its tile.
      expect(f.guests.getGuest(id)!.tile).toEqual(tileBefore);
    }

    // Recovery is cancelled: the phase never auto-reopens on its own.
    for (let i = 0; i < 200; i++) {
      fixedStep(f);
      expect(f.ops.phase).toBe('closed');
      expect(f.ops.queueLength).toBe(0);
      expect(f.ops.boardingBatchId).toBeNull();
      expect(f.ops.ridingBatchId).toBeNull();
    }
    expect(f.ops.stats.boardings).toBe(boardingsAtStall);
    expect(f.ops.stats.stalledRuns).toBe(1);
    expect(f.economy.cash).toBe(cashBefore);
  });
});

// -----------------------------------------------------------------------------
// Test helper: physically impossible dispatch failure injection
// -----------------------------------------------------------------------------

/** Wraps a real CoasterPhysics to simulate a rejected dispatch attempt. */
class FlakyPhysics implements CoasterPhysicsContract {
  failDispatch = false;

  constructor(private readonly inner: CoasterPhysics) {}

  get coaster(): Coaster | null {
    return this.inner.coaster;
  }

  get train() {
    return this.inner.train;
  }

  get running(): boolean {
    return this.inner.running;
  }

  setCoaster(coaster: Coaster | null): void {
    this.inner.setCoaster(coaster);
  }

  dispatch(): boolean {
    if (this.failDispatch) return false;
    return this.inner.dispatch();
  }

  reset(): void {
    this.inner.reset();
  }

  tick(dt: number = PHYSICS_DT): void {
    this.inner.tick(dt);
  }
}
