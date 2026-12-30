/**
 * CoasterForge — Milestone 5, T5.1 unit tests
 * =============================================================================
 * Covers:
 *  - ParkExpansionMap tile reservations and scenery placement/boost formula;
 *  - deterministic GuestManager M5 affinity, flat-ride commands, bench rest
 *    behaviour and strict coaster/flat guest exclusivity;
 *  - FlatRideManager placement layout/reservations, pricing, queues, boarding
 *    and cycling, exactly-one fare per boarded rider, boosted post-ride needs,
 *    removal/reset guest release and deterministic coexistence with
 *    CoasterOperations.
 *
 * Pure Vitest: no DOM, no Three.js, no wall-clock time or randomness.
 */
import { describe, expect, it } from 'vitest';
import {
  BUILD_ROTATIONS,
  ELEVATION_UNIT,
  FLAT_RIDE_BOARDING_SECONDS,
  FLAT_RIDE_CAPACITIES,
  FLAT_RIDE_CYCLE_SECONDS,
  FLAT_RIDE_DEFAULT_TICKET_PRICES,
  FLAT_RIDE_LAYOUTS,
  FLAT_RIDE_QUEUE_CAPACITIES,
  FLAT_RIDE_TICKET_LABEL,
  FLAT_RIDE_TICKET_PRICE_MAX,
  FLAT_RIDE_TICKET_PRICE_MIN,
  FLAT_RIDE_TYPES,
  PARK_ENTRANCE,
  PHYSICS_DT,
  RIDE_ENERGY_COST,
  RIDE_HAPPINESS_BASE,
  RIDE_HAPPINESS_PER_EXCITEMENT,
  RIDE_HUNGER_DELTA,
  RIDE_NAUSEA_PER_RATING,
  RIDE_THIRST_DELTA,
  SCENERY_BENCH_ENERGY_RECOVERY_PER_SECOND,
  SCENERY_BENCH_ENERGY_THRESHOLD,
  SCENERY_BENCH_REST_SECONDS,
  SCENERY_BUILD_COSTS,
  SCENERY_EXCITEMENT_BONUS_MAX,
  SCENERY_EXCITEMENT_BONUS_PER_ITEM,
  SCENERY_EXCITEMENT_RADIUS,
  SCENERY_TYPES,
  type BuildRotation,
  type FlatRideType,
  type Guest,
  type TrackPieceType,
} from '../src/core/types.ts';
import { WorldMap } from '../src/core/grid/WorldMap.ts';
import { EconomyManager } from '../src/core/economy/EconomyManager.ts';
import { GuestManager } from '../src/core/guests/GuestManager.ts';
import { CoasterBuilder } from '../src/core/coaster/CoasterBuilder.ts';
import { CoasterPhysics } from '../src/core/coaster/CoasterPhysics.ts';
import { CoasterOperations } from '../src/core/coaster/CoasterOperations.ts';
import { FlatRideManager } from '../src/core/rides/FlatRideManager.ts';

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function placePathColumn(world: WorldMap, maxZ: number): void {
  for (let z = 1; z <= maxZ; z++) {
    expect(world.placePath(16, z)).toBe(true);
  }
}

function runGuestsUntil(
  guests: GuestManager,
  predicate: () => boolean,
  maxTicks = 2000,
  dt = 1 / 60,
): number {
  for (let i = 0; i < maxTicks; i++) {
    if (predicate()) return i;
    guests.tick(dt);
  }
  throw new Error('runGuestsUntil: condition not reached');
}

function flatTicketTransactions(economy: EconomyManager) {
  return economy.transactions.filter((tx) => tx.kind === 'ride-ticket');
}

interface CoasterPlacement {
  readonly x: number;
  readonly z: number;
  readonly type: TrackPieceType;
  readonly heading: BuildRotation;
}

const RING_PLACEMENTS: readonly CoasterPlacement[] = [
  { x: 11, z: 10, type: 'station', heading: 90 },
  { x: 12, z: 10, type: 'turn_right', heading: 90 },
  { x: 12, z: 11, type: 'turn_right', heading: 180 },
  { x: 11, z: 11, type: 'flat', heading: 270 },
  { x: 10, z: 11, type: 'turn_right', heading: 270 },
  { x: 10, z: 10, type: 'turn_right', heading: 0 },
];

// -----------------------------------------------------------------------------
// WorldMap — M5 reservations and scenery
// -----------------------------------------------------------------------------

describe('WorldMap — M5 reservations and scenery', () => {
  it('reserves and releases tile footprints atomically with single revision bumps', () => {
    const map = new WorldMap();
    const baseRev = map.revision;
    const tiles = [
      { x: 5, z: 5 },
      { x: 6, z: 5 },
      { x: 5, z: 6 },
      { x: 6, z: 6 },
    ];

    expect(map.canReserveTiles(tiles)).toBe(true);
    expect(map.canReserveTiles([])).toBe(false);
    expect(map.canReserveTiles([{ x: 5, z: 5 }, { x: 5, z: 5 }])).toBe(false);
    expect(map.canReserveTiles([{ x: 22, z: 22 }])).toBe(false); // water basin
    expect(map.canReserveTiles([{ x: 32, z: 0 }])).toBe(false);
    expect(map.canReserveTiles([{ x: 1.5, z: 2 }])).toBe(false);

    // Invalid owner/kind and partial occupied/water batches leave no mutation.
    expect(map.reserveTiles('flat-ride', 0, tiles)).toBe(false);
    expect(map.reserveTiles('flat-ride', 1, [{ x: 5, z: 5 }, { x: 22, z: 22 }])).toBe(false);
    expect(map.revision).toBe(baseRev);
    expect(map.getTile(5, 5)!.occupancy).toBe('empty');
    expect(map.getReservationAt(5, 5)).toBeNull();
    expect(map.getReservedTiles('flat-ride', 1)).toEqual([]);

    expect(map.reserveTiles('flat-ride', 1, tiles)).toBe(true);
    expect(map.revision).toBe(baseRev + 1);
    for (const tile of tiles) {
      expect(map.getTile(tile.x, tile.z)!.occupancy).toBe('flat-ride');
      const reservation = map.getReservationAt(tile.x, tile.z)!;
      expect(reservation.kind).toBe('flat-ride');
      expect(reservation.ownerId).toBe(1);
      expect(reservation.pos).toEqual(tile);
      expect(Object.isFrozen(reservation)).toBe(true);
    }
    expect(map.getReservedTiles('flat-ride', 1)).toEqual(tiles);
    expect(map.getReservedTiles('flat-ride', 2)).toEqual([]);
    expect(map.getReservationAt(-1, 0)).toBeNull();

    // Reserved tiles block all other placements and terrain edits.
    const rev = map.revision;
    expect(map.canPlacePath(5, 5)).toBe(false);
    expect(map.placePath(5, 5)).toBe(false);
    expect(map.canPlaceStall(5, 5, 'burger', 90)).toBe(false);
    expect(map.canPlaceTrackTile(5, 5)).toBe(false);
    expect(map.canPlaceScenery(5, 5, 'tree_pine', 0)).toBe(false);
    expect(map.canReserveTiles(tiles)).toBe(false);
    expect(map.raiseTile(5, 5)).toBe(false);
    expect(map.revision).toBe(rev);

    expect(map.releaseTiles('flat-ride', 2)).toBe(false);
    expect(map.revision).toBe(rev);
    expect(map.releaseTiles('flat-ride', 1)).toBe(true);
    expect(map.revision).toBe(rev + 1);
    for (const tile of tiles) {
      expect(map.getTile(tile.x, tile.z)!.occupancy).toBe('empty');
      expect(map.getReservationAt(tile.x, tile.z)).toBeNull();
    }
    expect(map.getReservedTiles('flat-ride', 1)).toEqual([]);
    expect(map.releaseTiles('flat-ride', 1)).toBe(false);
    expect(map.revision).toBe(rev + 1);
  });

  it('places, lists and clears scenery with bench service connectivity and stats', () => {
    const map = new WorldMap();
    placePathColumn(map, 5);

    expect(SCENERY_TYPES).toEqual(['tree_pine', 'tree_oak', 'fountain', 'bench', 'lamp']);
    expect(map.canPlaceScenery(17, 3, 'bench', 270)).toBe(true);
    expect(map.canPlaceScenery(10, 3, 'bench', 270)).toBe(false); // disconnected service tile
    expect(map.canPlaceScenery(10, 3, 'tree_pine', 0)).toBe(true); // no access needed
    expect(map.canPlaceScenery(22, 22, 'tree_oak', 0)).toBe(false); // water
    expect(map.canPlaceScenery(16, 3, 'lamp', 0)).toBe(false); // path occupied
    expect(map.canPlaceScenery(17, 3, 'bad' as never, 0)).toBe(false);
    expect(map.canPlaceScenery(17, 3, 'bench', 45 as BuildRotation)).toBe(false);

    const bench = map.placeScenery(17, 3, 'bench', 270);
    expect(bench).not.toBeNull();
    expect(bench!.id).toBe(1);
    expect(bench!.type).toBe('bench');
    expect(bench!.pos).toEqual({ x: 17, z: 3 });
    expect(bench!.rotation).toBe(270);
    expect(bench!.serviceTile).toEqual({ x: 16, z: 3 });
    expect(bench!.excitementBonus).toBe(SCENERY_EXCITEMENT_BONUS_PER_ITEM);
    expect(Object.isFrozen(bench)).toBe(true);
    expect(map.getTile(17, 3)!.occupancy).toBe('scenery');
    expect(map.getReservationAt(17, 3)).toEqual({
      kind: 'scenery',
      ownerId: 1,
      pos: { x: 17, z: 3 },
    });

    const tree = map.placeScenery(10, 3, 'tree_pine', 0)!;
    const lamp = map.placeScenery(18, 3, 'lamp', 90)!;
    expect(tree.id).toBe(2);
    expect(tree.serviceTile).toBeNull();
    expect(lamp.id).toBe(3);
    expect(lamp.serviceTile).toBeNull();
    expect(map.getScenery()).toHaveLength(3);
    expect(map.getSceneryAt(17, 3)).toBe(bench);
    expect(map.getSceneryAt(16, 3)).toBeNull();
    expect(map.getSceneryById(2)).toBe(tree);
    expect(map.getSceneryById(999)).toBeNull();

    const stats = map.getSceneryStats();
    expect(stats.total).toBe(3);
    expect(stats.counts).toEqual({
      tree_pine: 1,
      tree_oak: 0,
      fountain: 0,
      bench: 1,
      lamp: 1,
    });

    // Scenery tiles are protected from terrain edits/overwrites.
    const rev = map.revision;
    expect(map.raiseTile(17, 3)).toBe(false);
    expect(map.lowerCorner(17, 3)).toBe(false);
    expect(map.placePath(10, 3)).toBe(false);
    expect(map.revision).toBe(rev);

    expect(map.clearScenery(2)).toBe(true);
    expect(map.revision).toBe(rev + 1);
    expect(map.getTile(10, 3)!.occupancy).toBe('empty');
    expect(map.getSceneryById(2)).toBeNull();
    expect(map.getReservationAt(10, 3)).toBeNull();
    expect(map.getSceneryStats().total).toBe(2);
    expect(map.getSceneryStats().counts.tree_pine).toBe(0);
    expect(map.clearScenery(2)).toBe(false);
    expect(map.clearScenery(999)).toBe(false);
    expect(map.revision).toBe(rev + 1);
  });

  it('computes the scenery excitement boost radius, uniqueness, rounding and cap', () => {
    const map = new WorldMap();
    expect(map.getSceneryExcitementBoost([{ x: 5, z: 5 }])).toBe(0);
    expect(map.placeScenery(5, 5, 'tree_pine', 0)).not.toBeNull();
    expect(map.getSceneryExcitementBoost([{ x: 5, z: 5 }])).toBe(
      SCENERY_EXCITEMENT_BONUS_PER_ITEM,
    );
    expect(map.getSceneryExcitementBoost([{ x: 9, z: 5 }])).toBe(0.1); // distance = 4 inclusive
    expect(map.getSceneryExcitementBoost([{ x: 10, z: 5 }])).toBe(0); // distance = 5
    expect(
      map.getSceneryExcitementBoost([
        { x: 5, z: 5 },
        { x: 5, z: 5 },
        { x: 9, z: 5 },
      ]),
    ).toBe(0.1); // unique scenery id

    // Three nearby items → exact rounded 0.3.
    const map3 = new WorldMap();
    expect(map3.placeScenery(5, 5, 'tree_pine', 0)).not.toBeNull();
    expect(map3.placeScenery(5, 6, 'lamp', 0)).not.toBeNull();
    expect(map3.placeScenery(5, 7, 'fountain', 0)).not.toBeNull();
    expect(map3.getSceneryExcitementBoost([{ x: 5, z: 5 }])).toBe(0.3);

    // Ten+ nearby items cap at 1.0 and ignore far items.
    const mapCap = new WorldMap();
    for (let z = 9; z <= 12; z++) {
      for (let x = 8; x <= 11; x++) {
        expect(mapCap.placeScenery(x, z, 'tree_oak', 0)).not.toBeNull();
      }
    }
    expect(mapCap.getSceneryStats().total).toBe(16);
    expect(mapCap.getSceneryExcitementBoost([{ x: 10, z: 10 }])).toBe(
      SCENERY_EXCITEMENT_BONUS_MAX,
    );
    expect(SCENERY_EXCITEMENT_RADIUS).toBe(4);

    // A bench within radius counts just like any other scenery item.
    const mapBench = new WorldMap();
    placePathColumn(mapBench, 6);
    expect(mapBench.placeScenery(17, 3, 'bench', 270)).not.toBeNull();
    // Anchor tile (15,2): bench tile (17,3) distance sqrt(5) ≤ 4.
    expect(mapBench.getSceneryExcitementBoost([{ x: 15, z: 2 }])).toBe(0.1);
  });
});

// -----------------------------------------------------------------------------
// GuestManager — M5 fields, flat commands and bench rest
// -----------------------------------------------------------------------------

describe('GuestManager — M5 affinity, flat-ride commands and exclusivity', () => {
  function createHarness(seed = 42): {
    world: WorldMap;
    economy: EconomyManager;
    guests: GuestManager;
  } {
    const world = new WorldMap();
    const economy = new EconomyManager();
    placePathColumn(world, 5);
    const guests = new GuestManager(world, economy, { seed });
    return { world, economy, guests };
  }

  it('populates M5 guest defaults and deterministic id%3 ride affinities', () => {
    const { guests } = createHarness(7);
    runGuestsUntil(guests, () => guests.guestCount >= 3, 2000, 1 / 60);
    expect(guests.guestCount).toBeGreaterThanOrEqual(3);
    for (const guest of guests.getGuests()) {
      expect(guest.targetFlatRideId).toBeNull();
      expect(guest.targetSceneryId).toBeNull();
      expect(guest.flatRidesCompleted).toBe(0);
      const expected = guest.id % 3 === 0 ? 'coaster' : guest.id % 3 === 1 ? 'flat' : 'any';
      expect(guest.rideAffinity).toBe(expected);
    }
    expect(guests.getGuest(1)!.rideAffinity).toBe('flat');
    expect(guests.getGuest(2)!.rideAffinity).toBe('any');
    expect(guests.getGuest(3)!.rideAffinity).toBe('coaster');
  });

  it('validates and runs the full flat-ride command chain with locked needs formula', () => {
    const { world, guests } = createHarness(42);
    const guest = guests.getGuest(1) ?? (runGuestsUntil(guests, () => guests.getGuest(1) !== null, 10, 1 / 60), guests.getGuest(1)!);
    runGuestsUntil(guests, () => guest.state === 'wandering', 1000, 1 / 60);
    expect(guest.id).toBe(1);

    // Disconnected path island and invalid args are rejected without mutation.
    expect(world.placePath(5, 5)).toBe(true);
    const access = { x: 16, z: 5 };
    const before = JSON.stringify({
      state: guest.state,
      tile: guest.tile,
      pos: guest.position,
      needs: guest.needs,
      targetFlatRideId: guest.targetFlatRideId,
    });
    expect(guests.sendGuestToFlatRide(999, 1, access)).toBe(false);
    expect(guests.sendGuestToFlatRide(1, 0, access)).toBe(false);
    expect(guests.sendGuestToFlatRide(1, 1, { x: 4, z: 4 })).toBe(false);
    expect(guests.sendGuestToFlatRide(1, 1, { x: 5, z: 5 })).toBe(false);
    expect(guests.sendGuestToFlatRide(1, 1.5, access)).toBe(false);
    expect(
      JSON.stringify({
        state: guest.state,
        tile: guest.tile,
        pos: guest.position,
        needs: guest.needs,
        targetFlatRideId: guest.targetFlatRideId,
      }),
    ).toBe(before);

    expect(guests.sendGuestToFlatRide(1, 7, access)).toBe(true);
    expect(guest.state).toBe('to-ride');
    expect(guest.targetFlatRideId).toBe(7);
    expect(guest.targetRideId).toBeNull();
    expect(guest.targetStallId).toBeNull();
    expect(guest.targetSceneryId).toBeNull();
    expect(guests.sendGuestToFlatRide(1, 7, access)).toBe(false);
    expect(guests.sendGuestToRide(1, 7, access)).toBe(false);
    expect(guests.enqueueRideGuest(1, 7, 0)).toBe(false);

    // Mid-route enqueue rejected; advance until route finishes at access.
    expect(guest.tile.x === access.x && guest.tile.z === access.z).toBe(false);
    expect(guests.enqueueFlatRideGuest(1, 7, 0)).toBe(false);
    runGuestsUntil(
      guests,
      () => guest.tile.x === access.x && guest.tile.z === access.z,
      1000,
      1 / 60,
    );
    expect(guest.state).toBe('to-ride');
    expect(guest.position).toEqual(world.tileToWorld(access.x, access.z));

    const beforeEnqueue = JSON.stringify({ state: guest.state, tile: guest.tile });
    expect(guests.enqueueFlatRideGuest(999, 7, 0)).toBe(false);
    expect(guests.enqueueFlatRideGuest(1, 8, 0)).toBe(false);
    expect(guests.enqueueFlatRideGuest(1, 7, -1)).toBe(false);
    expect(guests.enqueueFlatRideGuest(1, 7, 0.5)).toBe(false);
    expect(guests.enqueueRideGuest(1, 7, 0)).toBe(false);
    expect(JSON.stringify({ state: guest.state, tile: guest.tile })).toBe(beforeEnqueue);

    expect(guests.enqueueFlatRideGuest(1, 7, 3)).toBe(true);
    expect(guest.state).toBe('in-queue');
    expect(guest.queuePosition).toBe(3);
    expect(guest.targetFlatRideId).toBe(7);
    expect(guest.targetRideId).toBeNull();
    expect(guests.startBoardingGuest(1, 7, 1, 0)).toBe(false);

    const beforeBoarding = JSON.stringify({ state: guest.state, queuePosition: guest.queuePosition });
    expect(guests.startBoardingFlatRideGuest(999, 7, 1, 0)).toBe(false);
    expect(guests.startBoardingFlatRideGuest(1, 8, 1, 0)).toBe(false);
    expect(guests.startBoardingFlatRideGuest(1, 7, 0, 0)).toBe(false);
    expect(guests.startBoardingFlatRideGuest(1, 7, 1, -1)).toBe(false);
    expect(guests.startBoardingFlatRideGuest(1, 7, 1, 8)).toBe(false); // max capacity is 8
    expect(guests.startBoardingFlatRideGuest(1, 7, 1, 1.5)).toBe(false);
    expect(
      JSON.stringify({ state: guest.state, queuePosition: guest.queuePosition }),
    ).toBe(beforeBoarding);

    expect(guests.startBoardingFlatRideGuest(1, 7, 3, 2)).toBe(true);
    expect(guest.state).toBe('boarding');
    expect(guest.queuePosition).toBeNull();
    expect(guest.boardingBatchId).toBe(3);
    expect(guest.boardingSlot).toBe(2);
    expect(guest.targetFlatRideId).toBe(7);

    const beforeBoard = JSON.stringify({ state: guest.state, batch: guest.boardingBatchId });
    expect(guests.boardFlatRideGuest(999, 7, 3)).toBe(false);
    expect(guests.boardFlatRideGuest(1, 8, 3)).toBe(false);
    expect(guests.boardFlatRideGuest(1, 7, 4)).toBe(false);
    expect(guests.boardRideGuest(1, 7, 3)).toBe(false);
    expect(JSON.stringify({ state: guest.state, batch: guest.boardingBatchId })).toBe(
      beforeBoard,
    );

    expect(guests.boardFlatRideGuest(1, 7, 3)).toBe(true);
    expect(guest.state).toBe('riding');
    expect(guest.boardingBatchId).toBe(3);
    expect(guest.boardingSlot).toBe(2);
    expect(guest.queuePosition).toBeNull();

    const exitAccess = { x: 16, z: 2 };
    const ratings = { excitement: 6.4, intensity: 5, nausea: 2.5 };
    const pre = { ...guest.needs };
    const beforeComplete = JSON.stringify({ state: guest.state, needs: guest.needs });
    expect(guests.completeFlatRideGuest(999, 7, exitAccess, ratings)).toBe(false);
    expect(guests.completeFlatRideGuest(1, 8, exitAccess, ratings)).toBe(false);
    expect(guests.completeFlatRideGuest(1, 7, { x: 4, z: 4 }, ratings)).toBe(false);
    expect(guests.completeFlatRideGuest(1, 7, exitAccess, null as never)).toBe(false);
    expect(
      guests.completeFlatRideGuest(1, 7, exitAccess, { ...ratings, excitement: Number.NaN }),
    ).toBe(false);
    expect(JSON.stringify({ state: guest.state, needs: guest.needs })).toBe(beforeComplete);
    expect(guests.completeRideGuest(1, 7, exitAccess, {
      maxSpeed: 1,
      maxDrop: 0,
      airtimeSeconds: 0,
      maxLateralG: 0,
      excitement: 1,
      intensity: 1,
      nausea: 1,
    })).toBe(false);

    expect(guests.completeFlatRideGuest(1, 7, exitAccess, ratings)).toBe(true);
    expect(guest.state).toBe('wandering');
    expect(guest.tile).toEqual(exitAccess);
    expect(guest.position).toEqual(world.tileToWorld(exitAccess.x, exitAccess.z));
    expect(guest.targetFlatRideId).toBeNull();
    expect(guest.targetRideId).toBeNull();
    expect(guest.queuePosition).toBeNull();
    expect(guest.boardingBatchId).toBeNull();
    expect(guest.boardingSlot).toBeNull();
    expect(guest.targetStallId).toBeNull();
    expect(guest.targetSceneryId).toBeNull();
    expect(guest.ridesCompleted).toBe(1);
    expect(guest.flatRidesCompleted).toBe(1);

    expect(guest.needs.happiness).toBeCloseTo(
      clamp01(pre.happiness + RIDE_HAPPINESS_BASE + (RIDE_HAPPINESS_PER_EXCITEMENT * 6.4) / 10),
      10,
    );
    expect(guest.needs.nausea).toBeCloseTo(
      clamp01(pre.nausea + (RIDE_NAUSEA_PER_RATING * 2.5) / 10),
      10,
    );
    expect(guest.needs.hunger).toBeCloseTo(clamp01(pre.hunger + RIDE_HUNGER_DELTA), 10);
    expect(guest.needs.thirst).toBeCloseTo(clamp01(pre.thirst + RIDE_THIRST_DELTA), 10);
    expect(guest.needs.energy).toBeCloseTo(clamp01(pre.energy - RIDE_ENERGY_COST), 10);
  });

  it('releases flat-bound guests safely and keeps coaster/flat commands exclusive', () => {
    const { guests } = createHarness(42);
    runGuestsUntil(guests, () => guests.guestCount >= 2, 2000, 1 / 60);
    const guest1 = guests.getGuest(1)!;
    const guest2 = guests.getGuest(2)!;
    runGuestsUntil(guests, () => guest1.state === 'wandering', 1000, 1 / 60);

    expect(guests.sendGuestToFlatRide(1, 5, { x: 16, z: 5 })).toBe(true);
    expect(guests.releaseRideGuest(1, 5, { x: 16, z: 5 })).toBe(false);
    expect(guests.releaseFlatRideGuest(1, 6, { x: 16, z: 5 })).toBe(false);
    expect(guests.releaseFlatRideGuest(999, 5, { x: 16, z: 5 })).toBe(false);

    const needsBefore = { ...guest1.needs };
    const ridesBefore = guest1.ridesCompleted;
    const tilesBefore = { ...guest1.tile };
    // Non-walkable landing falls back to the guest's current walkable tile.
    expect(guests.releaseFlatRideGuest(1, 5, { x: 4, z: 4 })).toBe(true);
    expect(guest1.state).toBe('wandering');
    expect(guest1.targetFlatRideId).toBeNull();
    expect(guest1.targetRideId).toBeNull();
    expect(guest1.targetStallId).toBeNull();
    expect(guest1.targetSceneryId).toBeNull();
    expect(guest1.tile).toEqual(tilesBefore);
    expect(guest1.needs).toEqual(needsBefore);
    expect(guest1.ridesCompleted).toBe(ridesBefore);
    expect(guests.releaseFlatRideGuest(1, 5, { x: 16, z: 5 })).toBe(false);

    // After release, the same guest can be claimed by the coaster commands.
    expect(guests.sendGuestToRide(1, 9, { x: 16, z: 5 })).toBe(true);
    expect(guest1.state).toBe('to-ride');
    expect(guest1.targetRideId).toBe(9);
    expect(guest1.targetFlatRideId).toBeNull();
    expect(guests.sendGuestToFlatRide(1, 5, { x: 16, z: 5 })).toBe(false);
    expect(guests.releaseFlatRideGuest(1, 9, { x: 16, z: 5 })).toBe(false);
    expect(guests.releaseRideGuest(1, 9, { x: 16, z: 5 })).toBe(true);
    expect(guest1.state).toBe('wandering');
    expect(guest1.targetRideId).toBeNull();

    // A flat-bound guest rejects M4 enqueue/boarding/complete/release commands.
    runGuestsUntil(guests, () => guest2.state === 'wandering', 1500, 1 / 60);
    expect(guests.sendGuestToFlatRide(2, 5, { x: 16, z: 5 })).toBe(true);
    expect(guests.enqueueRideGuest(2, 5, 0)).toBe(false);
    expect(guests.startBoardingGuest(2, 5, 1, 0)).toBe(false);
    expect(guests.boardRideGuest(2, 5, 1)).toBe(false);
    expect(guests.releaseRideGuest(2, 5, { x: 16, z: 5 })).toBe(false);
    expect(guests.releaseFlatRideGuest(2, 5, { x: 16, z: 5 })).toBe(true);

    // Entering guests can be sent directly to a flat ride.
    const fresh = createHarness(9);
    fresh.guests.tick(1 / 60);
    const entering = fresh.guests.getGuest(1)!;
    expect(entering.state).toBe('entering');
    expect(fresh.guests.sendGuestToFlatRide(1, 3, { x: 16, z: 2 })).toBe(true);
    expect(entering.state).toBe('to-ride');
    expect(entering.targetFlatRideId).toBe(3);
    expect(fresh.world.isWalkable(16, 2)).toBe(true);
  });
});

describe('GuestManager — M5 bench rest behaviour', () => {
  function createBenchPark(seed: number): {
    world: WorldMap;
    guests: GuestManager;
    benchId: number;
  } {
    const world = new WorldMap();
    const economy = new EconomyManager();
    placePathColumn(world, 8);
    const bench = world.placeScenery(17, 3, 'bench', 270);
    expect(bench).not.toBeNull();
    const guests = new GuestManager(world, economy, { seed });
    return { world, guests, benchId: bench!.id };
  }

  it('seeks a reachable bench, rests for 3s, recovers energy, then resumes wandering', () => {
    const { guests, benchId } = createBenchPark(1);

    let restGuestId = -1;
    let restStartTick = -1;
    let restStartEnergy = 0;
    let maxEnergySeen = 0;
    let sawUsing = false;

    for (let i = 0; i < 4200; i++) {
      guests.tick(1 / 60);
      for (const guest of guests.getGuests()) {
        if (guest.state === 'using-bench') {
          sawUsing = true;
          if (restGuestId === -1) {
            restGuestId = guest.id;
            restStartTick = i;
            restStartEnergy = guest.needs.energy;
            expect(guest.targetSceneryId).toBe(benchId);
            expect(guest.tile).toEqual({ x: 16, z: 3 });
            expect(guest.position).toEqual({ x: 16.5, y: 1.5, z: 3.5 });
            expect(guest.needs.energy).toBeLessThan(SCENERY_BENCH_ENERGY_THRESHOLD);
          }
          if (guest.id === restGuestId) {
            maxEnergySeen = Math.max(maxEnergySeen, guest.needs.energy);
          }
        } else if (guest.id === restGuestId && restStartTick >= 0) {
          // Rest just ended on this tick.
          const elapsed = (i - restStartTick) / 60;
          expect(guest.state).toBe('wandering');
          expect(guest.targetSceneryId).toBeNull();
          expect(guest.tile).toEqual({ x: 16, z: 3 });
          expect(elapsed).toBeGreaterThanOrEqual(SCENERY_BENCH_REST_SECONDS - 1.5 / 60);
          expect(elapsed).toBeLessThanOrEqual(SCENERY_BENCH_REST_SECONDS + 1.5 / 60);
          expect(guest.needs.energy).toBeGreaterThan(restStartEnergy);
          expect(maxEnergySeen).toBeGreaterThan(restStartEnergy);
          return;
        }
      }
    }
    expect(sawUsing).toBe(true);
    throw new Error('bench rest did not complete');
  });

  it('cancels a bench rest without teleporting when the bench is cleared', () => {
    const { world, guests } = createBenchPark(1);
    let targetGuest: Guest | null = null;
    let restTile: { x: number; z: number } | null = null;
    for (let i = 0; i < 4200 && targetGuest === null; i++) {
      guests.tick(1 / 60);
      for (const guest of guests.getGuests()) {
        if (guest.state === 'using-bench') {
          targetGuest = guest;
          restTile = { x: guest.tile.x, z: guest.tile.z };
          break;
        }
      }
    }
    expect(targetGuest).not.toBeNull();
    expect(restTile).toEqual({ x: 16, z: 3 });
    expect(world.clearScenery(1)).toBe(true);
    guests.tick(1 / 60);
    expect(targetGuest!.state).toBe('wandering');
    expect(targetGuest!.targetSceneryId).toBeNull();
    // Cancellation leaves the guest on their current tile, not the entrance.
    expect(targetGuest!.tile).toEqual({ x: 16, z: 3 });
    expect(targetGuest!.tile).not.toEqual({ x: PARK_ENTRANCE.x, z: PARK_ENTRANCE.z });
  });

  it('exposes bench recovery only when scenery exists', () => {
    // No scenery: identical M2/M4 wandering behaviour, no bench states.
    const map = new WorldMap();
    const economy = new EconomyManager();
    placePathColumn(map, 8);
    const guests = new GuestManager(map, economy, { seed: 1 });
    for (let i = 0; i < 1200; i++) {
      guests.tick(1 / 60);
      for (const guest of guests.getGuests()) {
        expect(guest.state).not.toBe('to-bench');
        expect(guest.state).not.toBe('using-bench');
        expect(guest.targetSceneryId).toBeNull();
      }
    }
    expect(SCENERY_BENCH_ENERGY_RECOVERY_PER_SECOND).toBe(0.1);
  });
});

// -----------------------------------------------------------------------------
// FlatRideManager — placement, lifecycle, revenue, boosts, removal
// -----------------------------------------------------------------------------

describe('FlatRideManager — placement, pricing, tick and removal', () => {
  function createPark(): {
    world: WorldMap;
    economy: EconomyManager;
    rides: FlatRideManager;
  } {
    const world = new WorldMap();
    const economy = new EconomyManager();
    placePathColumn(world, 12);
    const rides = new FlatRideManager(world, economy);
    return { world, economy, rides };
  }

  it('places 2×2 flat rides with reservations, booths, defaults and facilities', () => {
    const { world, economy, rides } = createPark();
    expect(FLAT_RIDE_TYPES).toEqual(['ferris_wheel', 'swing_carousel', 'drop_tower']);
    expect(world.revision).toBeGreaterThan(0);
    const baseRev = world.revision;
    const baseCash = economy.cash;

    const ferris = rides.placeFlatRide(14, 2, 'ferris_wheel', 90);
    expect(ferris).not.toBeNull();
    expect(ferris!.id).toBe(1);
    expect(ferris!.type).toBe('ferris_wheel');
    expect(ferris!.pos).toEqual({ x: 14, z: 2 });
    expect(ferris!.rotation).toBe(90);
    expect(ferris!.footprint).toEqual([
      { x: 14, z: 2 },
      { x: 15, z: 2 },
      { x: 14, z: 3 },
      { x: 15, z: 3 },
    ]);
    expect(ferris!.entrance.pos).toEqual({ x: 15, z: 2 });
    expect(ferris!.entrance.kind).toBe('entrance');
    expect(ferris!.entrance.rotation).toBe(90);
    expect(ferris!.entrance.accessTile).toEqual({ x: 16, z: 2 });
    expect(ferris!.exit.pos).toEqual({ x: 15, z: 3 });
    expect(ferris!.exit.kind).toBe('exit');
    expect(ferris!.exit.rotation).toBe(90);
    expect(ferris!.exit.accessTile).toEqual({ x: 16, z: 3 });
    expect(ferris!.entranceAccess).toEqual({ x: 16, z: 2 });
    expect(ferris!.exitAccess).toEqual({ x: 16, z: 3 });

    expect(ferris!.capacity).toBe(FLAT_RIDE_CAPACITIES.ferris_wheel);
    expect(ferris!.queueCapacity).toBe(FLAT_RIDE_QUEUE_CAPACITIES.ferris_wheel);
    expect(ferris!.cycleSeconds).toBe(FLAT_RIDE_CYCLE_SECONDS.ferris_wheel);
    expect(ferris!.boardingSeconds).toBe(FLAT_RIDE_BOARDING_SECONDS);
    expect(ferris!.ticketPrice).toBe(FLAT_RIDE_DEFAULT_TICKET_PRICES.ferris_wheel);
    expect(ferris!.ratings).toEqual({ excitement: 4.5, intensity: 2.5, nausea: 1.5 });
    expect(ferris!.sceneryBoost).toBe(0);
    expect(ferris!.effectiveRatings).toEqual(ferris!.ratings);
    expect(ferris!.phase).toBe('idle');
    expect(ferris!.cycleTimer).toBe(0);
    expect(ferris!.boardingTimer).toBe(0);
    expect(ferris!.queue).toEqual([]);
    expect(ferris!.boardingBatchId).toBeNull();
    expect(ferris!.boardingGuestIds).toEqual([]);
    expect(ferris!.ridingBatchId).toBeNull();
    expect(ferris!.ridingGuestIds).toEqual([]);

    // Footprint occupancy + reservation owner, single revision bump.
    expect(world.revision).toBe(baseRev + 1);
    for (const tile of ferris!.footprint) {
      expect(world.getTile(tile.x, tile.z)!.occupancy).toBe('flat-ride');
      expect(world.getReservationAt(tile.x, tile.z)).toEqual({
        kind: 'flat-ride',
        ownerId: 1,
        pos: tile,
      });
      expect(rides.getFlatRideAt(tile.x, tile.z)).toBe(ferris);
      expect(world.isWalkable(tile.x, tile.z)).toBe(false);
    }
    expect(rides.getFlatRideAt(13, 2)).toBeNull();
    expect(rides.getFlatRideAt(-1, 0)).toBeNull();

    // Placement never moves money.
    expect(economy.cash).toBe(baseCash);
    expect(economy.transactions).toHaveLength(0);

    const swing = rides.placeFlatRide(14, 6, 'swing_carousel', 90)!;
    const drop = rides.placeFlatRide(14, 10, 'drop_tower', 90)!;
    expect(swing.id).toBe(2);
    expect(drop.id).toBe(3);
    expect(world.revision).toBe(baseRev + 3);
    expect(rides.getFlatRides()).toEqual([ferris, swing, drop]);
    expect(rides.getFlatRide(2)).toBe(swing);
    expect(rides.getFlatRide(999)).toBeNull();
    expect(rides.getFlatRide(1.5)).toBeNull();

    // Facility world positions: centre = mean of four footprint tileToWorld.
    const facilities = rides.getFlatRideFacilities();
    expect(facilities).toHaveLength(3);
    const f = facilities[0];
    expect(f.flatRideId).toBe(1);
    expect(f.type).toBe('ferris_wheel');
    expect(f.rotation).toBe(90);
    const worlds = ferris!.footprint.map((p) => world.tileToWorld(p.x, p.z));
    const expectedCenter = {
      x: worlds.reduce((s, p) => s + p.x, 0) / 4,
      y: worlds.reduce((s, p) => s + p.y, 0) / 4,
      z: worlds.reduce((s, p) => s + p.z, 0) / 4,
    };
    expect(f.center).toEqual(expectedCenter);
    expect(f.entrance).toEqual(world.tileToWorld(15, 2));
    expect(f.exit).toEqual(world.tileToWorld(15, 3));
    expect(f.entranceAccess).toEqual(world.tileToWorld(16, 2));
    expect(f.exitAccess).toEqual(world.tileToWorld(16, 3));
  });

  it('validates placement, ticket prices and supports other rotations', () => {
    const { world, economy, rides } = createPark();
    const rev = world.revision;

    // Invalid inputs and unavailable/occupied/water footprints.
    expect(rides.canPlaceFlatRide(14, 2, 'bad' as FlatRideType, 90)).toBe(false);
    expect(rides.placeFlatRide(14, 2, 'bad' as FlatRideType, 90)).toBeNull();
    expect(rides.canPlaceFlatRide(14, 2, 'ferris_wheel', 45 as BuildRotation)).toBe(false);
    expect(rides.canPlaceFlatRide(-1, 2, 'ferris_wheel', 90)).toBe(false);
    expect(rides.canPlaceFlatRide(1.5, 2, 'ferris_wheel', 90)).toBe(false);
    // rotation 0 requires access tiles (14,1),(15,1), which are not paths here.
    expect(rides.canPlaceFlatRide(14, 2, 'ferris_wheel', 0)).toBe(false);
    // Water basin footprint (access cannot be walkable either).
    expect(rides.canPlaceFlatRide(21, 21, 'drop_tower', 90)).toBe(false);
    expect(world.revision).toBe(rev);
    expect(economy.transactions).toHaveLength(0);

    const ride = rides.placeFlatRide(14, 2, 'ferris_wheel', 90)!;
    expect(rides.placeFlatRide(14, 2, 'ferris_wheel', 90)).toBeNull();
    // Overlapping footprint with existing ride.
    expect(rides.canPlaceFlatRide(13, 2, 'swing_carousel', 90)).toBe(false);
    // Path tile occupied (anchor on the path column).
    expect(rides.canPlaceFlatRide(16, 2, 'swing_carousel', 90)).toBe(false);
    expect(world.revision).toBe(rev + 1);

    // Ticket price validation and update.
    expect(ride.ticketPrice).toBe(6);
    expect(rides.setTicketPrice(1, FLAT_RIDE_TICKET_PRICE_MIN)).toBe(true);
    expect(ride.ticketPrice).toBe(1);
    expect(rides.setTicketPrice(1, FLAT_RIDE_TICKET_PRICE_MAX)).toBe(true);
    expect(ride.ticketPrice).toBe(20);
    expect(rides.setTicketPrice(1, 0)).toBe(false);
    expect(rides.setTicketPrice(1, 21)).toBe(false);
    expect(rides.setTicketPrice(1, 2.5)).toBe(false);
    expect(rides.setTicketPrice(999, 5)).toBe(false);
    expect(ride.ticketPrice).toBe(20);

    // Rotation 0 layout with reachable west/east/north access paths.
    const world0 = new WorldMap();
    const eco0 = new EconomyManager();
    expect(world0.placePath(16, 1)).toBe(true);
    expect(world0.placePath(15, 1)).toBe(true);
    expect(world0.placePath(14, 1)).toBe(true); // connects entrance to north access
    const rides0 = new FlatRideManager(world0, eco0);
    const rot0 = rides0.placeFlatRide(14, 2, 'swing_carousel', 0)!;
    expect(rot0.rotation).toBe(0);
    expect(rot0.entrance.pos).toEqual({ x: 14, z: 2 });
    expect(rot0.exit.pos).toEqual({ x: 15, z: 2 });
    expect(rot0.entranceAccess).toEqual({ x: 14, z: 1 });
    expect(rot0.exitAccess).toEqual({ x: 15, z: 1 });

    // Rotation 180 layout: anchor (14,4), access south at z=6.
    const world180 = new WorldMap();
    const eco180 = new EconomyManager();
    for (let z = 1; z <= 6; z++) expect(world180.placePath(16, z)).toBe(true);
    expect(world180.placePath(15, 6)).toBe(true);
    expect(world180.placePath(14, 6)).toBe(true);
    const rides180 = new FlatRideManager(world180, eco180);
    const rot180 = rides180.placeFlatRide(14, 4, 'drop_tower', 180)!;
    expect(rot180.entrance.pos).toEqual({ x: 15, z: 5 });
    expect(rot180.exit.pos).toEqual({ x: 14, z: 5 });
    expect(rot180.entranceAccess).toEqual({ x: 15, z: 6 });
    expect(rot180.exitAccess).toEqual({ x: 14, z: 6 });
    expect(BUILD_ROTATIONS).toEqual([0, 90, 180, 270]);
    expect(FLAT_RIDE_LAYOUTS[270].footprint).toHaveLength(4);
    expect(SCENERY_BUILD_COSTS.tree_pine).toBeGreaterThan(0);
    expect(ELEVATION_UNIT).toBe(0.5);
  });

  it('runs deterministic boarding/cycling, credits one fare per rider and applies boosted needs', () => {
    const { world, economy, rides } = createPark();
    // Three nearby trees boost ferris excitement by +0.3 → effective 4.8.
    expect(world.placeScenery(13, 1, 'tree_pine', 0)).not.toBeNull();
    expect(world.placeScenery(13, 2, 'tree_oak', 0)).not.toBeNull();
    expect(world.placeScenery(13, 3, 'lamp', 0)).not.toBeNull();
    const ferris = rides.placeFlatRide(14, 2, 'ferris_wheel', 90)!;
    expect(ferris.sceneryBoost).toBeCloseTo(0.3, 10);
    expect(ferris.effectiveRatings.excitement).toBe(4.8);
    expect(ferris.effectiveRatings.intensity).toBe(ferris.ratings.intensity);
    expect(ferris.effectiveRatings.nausea).toBe(ferris.ratings.nausea);
    expect(rides.setTicketPrice(1, 7)).toBe(true);

    const guests = new GuestManager(world, economy, { seed: 7 });
    expect(rides.bindGuests(guests)).toBe(true);

    let maxQueue = 0;
    let maxRiding = 0;
    let sawBoarding = false;
    let sawCycling = false;
    let completedChecked = false;
    const dt = PHYSICS_DT;

    for (let i = 0; i < 5000 && !completedChecked; i++) {
      guests.tick(dt);
      const liveRide = rides.getFlatRide(1)!;
      maxQueue = Math.max(maxQueue, liveRide.queue.length);
      maxRiding = Math.max(maxRiding, liveRide.ridingGuestIds.length);
      if (liveRide.phase === 'boarding') sawBoarding = true;
      if (liveRide.phase === 'cycling') sawCycling = true;

      let completionPre: Map<number, Guest['needs']> | null = null;
      let ratingsAtCompletion: { excitement: number; intensity: number; nausea: number } | null =
        null;
      if (liveRide.phase === 'cycling' && liveRide.cycleTimer <= dt) {
        completionPre = new Map();
        ratingsAtCompletion = { ...liveRide.effectiveRatings };
        for (const gid of liveRide.ridingGuestIds) {
          const g = guests.getGuest(gid);
          if (g !== null) completionPre.set(gid, { ...g.needs });
        }
      }

      const ticketsBefore = flatTicketTransactions(economy).length;
      rides.tick(dt);
      const afterRide = rides.getFlatRide(1)!;

      if (completionPre !== null && ratingsAtCompletion !== null) {
        expect(flatTicketTransactions(economy).length).toBe(ticketsBefore);
        for (const [gid, preNeeds] of completionPre) {
          const g = guests.getGuest(gid)!;
          expect(g.state).toBe('wandering');
          expect(g.tile).toEqual({ x: 16, z: 3 });
          expect(g.position).toEqual(world.tileToWorld(16, 3));
          expect(g.targetFlatRideId).toBeNull();
          expect(g.ridesCompleted).toBe(1);
          expect(g.flatRidesCompleted).toBe(1);
          expect(g.needs.happiness).toBeCloseTo(
            clamp01(
              preNeeds.happiness +
                RIDE_HAPPINESS_BASE +
                (RIDE_HAPPINESS_PER_EXCITEMENT * ratingsAtCompletion.excitement) / 10,
            ),
            10,
          );
          expect(g.needs.nausea).toBeCloseTo(
            clamp01(preNeeds.nausea + (RIDE_NAUSEA_PER_RATING * ratingsAtCompletion.nausea) / 10),
            10,
          );
          expect(g.needs.hunger).toBeCloseTo(clamp01(preNeeds.hunger + RIDE_HUNGER_DELTA), 10);
          expect(g.needs.thirst).toBeCloseTo(clamp01(preNeeds.thirst + RIDE_THIRST_DELTA), 10);
          expect(g.needs.energy).toBeCloseTo(clamp01(preNeeds.energy - RIDE_ENERGY_COST), 10);
        }
        // The completed cycle ends; a new boarding batch may start on the
        // same tick if guests were already queued.
        expect(afterRide.phase).not.toBe('cycling');
        expect(afterRide.cycleTimer).toBe(0);
        expect(afterRide.ridingGuestIds).toEqual([]);
        expect(afterRide.ridingBatchId).toBeNull();
        completedChecked = true;
      }
    }
    expect(completedChecked).toBe(true);

    const stats = rides.stats;
    expect(sawBoarding).toBe(true);
    expect(sawCycling).toBe(true);
    expect(maxQueue).toBeLessThanOrEqual(FLAT_RIDE_QUEUE_CAPACITIES.ferris_wheel);
    expect(maxRiding).toBeLessThanOrEqual(FLAT_RIDE_CAPACITIES.ferris_wheel);
    expect(stats.boardings).toBeGreaterThanOrEqual(1);
    expect(stats.completedCycles).toBe(1);
    expect(stats.ridersCompleted).toBe(stats.lastCycleRiders);
    expect(stats.ridersCompleted).toBeGreaterThanOrEqual(1);
    expect(stats.lastCycleDurationSeconds).toBe(FLAT_RIDE_CYCLE_SECONDS.ferris_wheel);
    expect(stats.revenue).toBe(stats.boardings * 7);

    const tickets = flatTicketTransactions(economy);
    expect(tickets).toHaveLength(stats.boardings);
    for (const tx of tickets) {
      expect(tx.amount).toBe(7);
      expect(tx.label).toBe(FLAT_RIDE_TICKET_LABEL);
    }
    expect(economy.totalEarned).toBe(stats.revenue);
  });

  it('ignores invalid dt, updates scenery boosts on tick, and binds only when inactive', () => {
    const { world, economy, rides } = createPark();
    const ride = rides.placeFlatRide(14, 2, 'ferris_wheel', 90)!;
    const guests = new GuestManager(world, economy, { seed: 7 });
    expect(rides.bindGuests(guests)).toBe(true);
    expect(rides.bindGuests(null)).toBe(true);
    expect(rides.bindGuests(guests)).toBe(true);

    for (const dt of [0, -0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      rides.tick(dt);
    }
    expect(ride.phase).toBe('idle');
    expect(ride.ticketPrice).toBe(6);

    // Scenery added after placement refreshes on the next tick.
    expect(world.placeScenery(13, 1, 'tree_pine', 0)).not.toBeNull();
    expect(world.placeScenery(13, 2, 'tree_pine', 0)).not.toBeNull();
    expect(world.placeScenery(13, 3, 'tree_pine', 0)).not.toBeNull();
    expect(world.placeScenery(13, 4, 'tree_pine', 0)).not.toBeNull();
    rides.tick(1 / 60);
    expect(rides.getFlatRide(1)!.sceneryBoost).toBeCloseTo(
      world.getSceneryExcitementBoost(ride.footprint),
      10,
    );
    expect(rides.getFlatRide(1)!.sceneryBoost).toBe(0.4);
    expect(rides.getFlatRide(1)!.effectiveRatings.excitement).toBe(4.9);
    expect(rides.getFlatRide(1)!.effectiveRatings.intensity).toBe(2.5);
    expect(rides.getFlatRide(1)!.effectiveRatings.nausea).toBe(1.5);

    // Once a guest is active, binding changes are rejected (same or null).
    for (let i = 0; i < 1000 && ride.phase === 'idle'; i++) {
      guests.tick(1 / 60);
      rides.tick(1 / 60);
    }
    expect(ride.phase).not.toBe('idle');
    expect(rides.bindGuests(null)).toBe(false);
    expect(rides.bindGuests(guests)).toBe(false);
    expect(rides.getFlatRide(1)!.phase).toBe(ride.phase);
  });

  it('removes a flat ride safely mid-cycle and reset releases guests/frees footprints', () => {
    const { world, economy, rides } = createPark();
    const ride = rides.placeFlatRide(14, 2, 'swing_carousel', 90)!;
    expect(rides.setTicketPrice(1, 5)).toBe(true);
    const guests = new GuestManager(world, economy, { seed: 7 });
    const baseRev = world.revision;
    expect(rides.bindGuests(guests)).toBe(true);

    // Run until the swing carousel is cycling with at least one rider.
    let ridingIds: readonly number[] = [];
    for (let i = 0; i < 3000 && ridingIds.length === 0; i++) {
      guests.tick(1 / 60);
      rides.tick(1 / 60);
      const live = rides.getFlatRide(1)!;
      if (live.phase === 'cycling') ridingIds = [...live.ridingGuestIds];
    }
    expect(ridingIds.length).toBeGreaterThan(0);
    const boardingsBefore = rides.stats.boardings;
    const revenueBefore = rides.stats.revenue;
    expect(revenueBefore).toBe(boardingsBefore * 5);

    // Active guests block re-binding.
    expect(rides.bindGuests(null)).toBe(false);

    const revBeforeRemove = world.revision;
    expect(rides.removeFlatRide(1)).toBe(true);
    expect(world.revision).toBe(revBeforeRemove + 1);
    expect(rides.getFlatRide(1)).toBeNull();
    expect(rides.getFlatRides()).toEqual([]);
    for (const tile of ride.footprint) {
      expect(world.getTile(tile.x, tile.z)!.occupancy).toBe('empty');
      expect(world.getReservationAt(tile.x, tile.z)).toBeNull();
    }
    // Riders are released at exitAccess and counted as aborted; fares kept.
    for (const gid of ridingIds) {
      const g = guests.getGuest(gid)!;
      expect(g.state).toBe('wandering');
      expect(g.targetFlatRideId).toBeNull();
      expect(g.targetRideId).toBeNull();
      expect(g.tile).toEqual({ x: 16, z: 3 });
    }
    expect(rides.stats.abortedRiders).toBeGreaterThanOrEqual(ridingIds.length);
    expect(rides.stats.boardings).toBe(boardingsBefore);
    expect(rides.stats.revenue).toBe(revenueBefore);
    expect(economy.totalEarned).toBe(revenueBefore);
    expect(rides.removeFlatRide(1)).toBe(false);
    expect(world.revision).toBe(revBeforeRemove + 1);

    // Ids are never reused after removal; stats persist.
    const replacement = rides.placeFlatRide(14, 2, 'swing_carousel', 90)!;
    expect(replacement.id).toBe(2);
    expect(rides.stats.boardings).toBe(boardingsBefore);

    // Reset releases remaining flat-bound guests, frees all tiles, resets stats/ids.
    for (let i = 0; i < 1000 && rides.getFlatRide(2)!.ridingGuestIds.length === 0; i++) {
      guests.tick(1 / 60);
      rides.tick(1 / 60);
    }
    rides.reset();
    expect(rides.getFlatRides()).toEqual([]);
    expect(rides.stats.boardings).toBe(0);
    expect(rides.stats.completedCycles).toBe(0);
    expect(rides.stats.revenue).toBe(0);
    expect(rides.stats.abortedRiders).toBe(0);
    for (const tile of replacement.footprint) {
      expect(world.getTile(tile.x, tile.z)!.occupancy).toBe('empty');
      expect(world.getReservationAt(tile.x, tile.z)).toBeNull();
    }
    for (const guest of guests.getGuests()) {
      expect(guest.targetFlatRideId).toBeNull();
      if (guest.state !== 'wandering' && guest.state !== 'leaving') {
        expect(['to-stall', 'using-stall', 'entering']).toContain(guest.state);
      }
    }
    const fresh = rides.placeFlatRide(14, 2, 'swing_carousel', 90)!;
    expect(fresh.id).toBe(1);
    expect(baseRev).toBeLessThan(world.revision);
  });
});

// -----------------------------------------------------------------------------
// Coexistence with CoasterOperations
// -----------------------------------------------------------------------------

describe('FlatRideManager + CoasterOperations deterministic coexistence', () => {
  interface CoexistFixture {
    readonly world: WorldMap;
    readonly economy: EconomyManager;
    readonly guests: GuestManager;
    readonly builder: CoasterBuilder;
    readonly physics: CoasterPhysics;
    readonly ops: CoasterOperations;
    readonly flatRides: FlatRideManager;
  }

  function createCoexistFixture(seed: number): CoexistFixture {
    const world = new WorldMap();
    const economy = new EconomyManager();
    placePathColumn(world, 11);
    const guests = new GuestManager(world, economy, { seed });
    const builder = new CoasterBuilder(world);
    const physics = new CoasterPhysics();
    const ops = new CoasterOperations(world, economy, physics);
    expect(ops.bindGuests(guests)).toBe(true);
    const flatRides = new FlatRideManager(world, economy);
    expect(flatRides.bindGuests(guests)).toBe(true);

    for (const p of RING_PLACEMENTS) {
      const node = builder.placePiece(p.x, p.z, p.type, p.heading);
      expect(node).not.toBeNull();
    }
    physics.setCoaster(builder.getCoaster());
    expect(ops.placeEntranceExit({ x: 15, z: 10 }, 90, { x: 17, z: 11 }, 270)).not.toBeNull();
    expect(ops.canOpen()).toBe(true);
    expect(ops.open()).toBe(true);

    const flat = flatRides.placeFlatRide(14, 2, 'swing_carousel', 90);
    expect(flat).not.toBeNull();
    return { world, economy, guests, builder, physics, ops, flatRides };
  }

  interface CoexistSummary {
    readonly guestStates: string[];
    readonly targetPairs: string[];
    readonly ridesCompleted: number[];
    readonly flatRidesCompleted: number[];
    readonly affinities: string[];
    readonly opsStats: unknown;
    readonly flatStats: unknown;
    readonly transactions: unknown[];
  }

  function simulateCoexist(seed: number, ticks: number): CoexistSummary {
    const f = createCoexistFixture(seed);
    const dt = PHYSICS_DT;
    for (let i = 0; i < ticks; i++) {
      f.guests.tick(dt);
      f.flatRides.tick(dt);
      f.ops.tick(dt);
      f.physics.tick(dt);
    }
    const guests = f.guests.getGuests();
    const opsStats = f.ops.stats;
    const flatStats = f.flatRides.stats;
    return {
      guestStates: guests.map((g) => g.state),
      targetPairs: guests.map(
        (g) => `${g.targetRideId ?? '-'} | ${g.targetFlatRideId ?? '-'} | ${g.tile.x},${g.tile.z}`,
      ),
      ridesCompleted: guests.map((g) => g.ridesCompleted ?? 0),
      flatRidesCompleted: guests.map((g) => g.flatRidesCompleted ?? 0),
      affinities: guests.map((g) => g.rideAffinity ?? 'any'),
      opsStats: {
        boardings: opsStats.boardings,
        completedRides: opsStats.completedRides,
        ridersCompleted: opsStats.ridersCompleted,
        abortedRiders: opsStats.abortedRiders,
        revenue: opsStats.revenue,
        stalledRuns: opsStats.stalledRuns,
      },
      flatStats: {
        boardings: flatStats.boardings,
        completedCycles: flatStats.completedCycles,
        ridersCompleted: flatStats.ridersCompleted,
        abortedRiders: flatStats.abortedRiders,
        revenue: flatStats.revenue,
        lastCycleRiders: flatStats.lastCycleRiders,
        lastCycleDurationSeconds: flatStats.lastCycleDurationSeconds,
      },
      transactions: f.economy.transactions.map((tx) => ({
        kind: tx.kind,
        amount: tx.amount,
        label: tx.label,
        balanceAfter: tx.balanceAfter,
      })),
    };
  }

  it('runs both ride types without double-targeting, preserves affinities and is deterministic', () => {
    const ticks = 3600;
    const a = simulateCoexist(7, ticks);
    const b = simulateCoexist(7, ticks);
    expect(a).toEqual(b);

    // Both managers credited fares with their own labels.
    const flatTx = a.transactions.filter((tx) => (tx as { label: string }).label === FLAT_RIDE_TICKET_LABEL);
    const coasterTx = a.transactions.filter(
      (tx) => (tx as { label: string }).label === 'Coaster ride ticket',
    );
    expect(flatTx.length).toBeGreaterThan(0);
    expect(coasterTx.length).toBeGreaterThan(0);
    expect(a.transactions.every((tx) => (tx as { kind: string }).kind === 'ride-ticket')).toBe(
      true,
    );
    expect((a.flatStats as { boardings: number }).boardings).toBe(flatTx.length);
    expect((a.opsStats as { boardings: number }).boardings).toBe(coasterTx.length);

    // Each guest is targeted by at most one ride kind at a time and completes
    // at most one ride cycle per visit.
    for (const pair of a.targetPairs) {
      const [coaster, flat] = pair.split(' | ');
      expect(coaster === '-' || flat === '-').toBe(true);
    }
    for (let i = 0; i < a.ridesCompleted.length; i++) {
      expect(a.ridesCompleted[i]).toBeLessThanOrEqual(1);
      expect(a.flatRidesCompleted[i]).toBeLessThanOrEqual(a.ridesCompleted[i]);
    }

    // Simulate intermediate ticks too: coaster-affinity guests never get
    // claimed by flat rides and no guest target fields overlap.
    const f = createCoexistFixture(7);
    let sawFlatBinding = false;
    let sawCoasterBinding = false;
    for (let i = 0; i < ticks; i++) {
      f.guests.tick(PHYSICS_DT);
      f.flatRides.tick(PHYSICS_DT);
      f.ops.tick(PHYSICS_DT);
      f.physics.tick(PHYSICS_DT);
      for (const g of f.guests.getGuests()) {
        const rideTarget = g.targetRideId ?? null;
        const flatTarget = g.targetFlatRideId ?? null;
        expect(rideTarget === null || flatTarget === null).toBe(true);
        if (flatTarget !== null) {
          sawFlatBinding = true;
          expect(g.rideAffinity).not.toBe('coaster');
        }
        if (rideTarget !== null) sawCoasterBinding = true;
        expect(g.ridesCompleted ?? 0).toBeLessThanOrEqual(1);
        expect(g.flatRidesCompleted ?? 0).toBeLessThanOrEqual(g.ridesCompleted ?? 0);
      }
    }
    expect(sawFlatBinding).toBe(true);
    expect(sawCoasterBinding).toBe(true);
  });
});
