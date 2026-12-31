/**
 * CoasterForge — Multi-coaster fleet unit tests
 * =============================================================================
 * Covers:
 *  - CoasterBuilder.setNextCoasterId validation and closure id assignment;
 *  - multiple independent coasters sharing one WorldMap/economy/guests;
 *  - fleet unit identity, newDraft reuse/creation, selectUnit;
 *  - clearActive isolation and safe guest release;
 *  - findUnitByRideId / findUnitByTile for track and booths;
 *  - round-robin tickOperations, in-order tickPhysics, aggregate open events,
 *    bindGuests on existing and future units, rider stats totals;
 *  - resetAll clearing all coasters/booths and restoring a fresh bound unit;
 *  - export/import snapshot roundtrip and invalid-snapshot atomicity.
 */
import { describe, expect, it, vi } from 'vitest';
import { PHYSICS_DT, type BuildRotation, type CoasterFleetSnapshot, type TrackPieceType } from '../src/core/types.ts';
import { WorldMap } from '../src/core/grid/WorldMap.ts';
import { EconomyManager } from '../src/core/economy/EconomyManager.ts';
import { GuestManager } from '../src/core/guests/GuestManager.ts';
import { CoasterBuilder } from '../src/core/coaster/CoasterBuilder.ts';
import { CoasterFleet } from '../src/core/coaster/CoasterFleet.ts';

interface Placement {
  readonly x: number;
  readonly z: number;
  readonly type: TrackPieceType;
  readonly heading: BuildRotation;
}

const RING: readonly Placement[] = [
  { x: 11, z: 10, type: 'station', heading: 90 },
  { x: 12, z: 10, type: 'turn_right', heading: 90 },
  { x: 12, z: 11, type: 'turn_right', heading: 180 },
  { x: 11, z: 11, type: 'flat', heading: 270 },
  { x: 10, z: 11, type: 'turn_right', heading: 270 },
  { x: 10, z: 10, type: 'turn_right', heading: 0 },
];

function shiftedRing(dx: number): Placement[] {
  return RING.map((p) => ({ ...p, x: p.x + dx }));
}

const BOOTH_A = {
  entrance: { x: 15, z: 10 },
  entranceRotation: 90 as BuildRotation,
  exit: { x: 17, z: 11 },
  exitRotation: 270 as BuildRotation,
};

const BOOTH_B = {
  entrance: { x: 22, z: 10 },
  entranceRotation: 270 as BuildRotation,
  exit: { x: 22, z: 11 },
  exitRotation: 270 as BuildRotation,
};

function createPark(): { world: WorldMap; economy: EconomyManager; guests: GuestManager } {
  const world = new WorldMap();
  const economy = new EconomyManager();
  // Path column serving coaster A's booths, connected to the entrance.
  for (let z = 1; z <= 12; z++) expect(world.placePath(16, z)).toBe(true);
  // Connector row to a second path column serving coaster B's booths.
  for (let x = 17; x <= 21; x++) expect(world.placePath(x, 1)).toBe(true);
  for (let z = 2; z <= 12; z++) expect(world.placePath(21, z)).toBe(true);
  const guests = new GuestManager(world, economy, { seed: 7 });
  return { world, economy, guests };
}

function closeRing(
  fleet: CoasterFleet,
  unit: ReturnType<CoasterFleet['getActiveUnit']>,
  placements: readonly Placement[],
): NonNullable<ReturnType<CoasterBuilder['getCoaster']>> {
  fleet.beforePlacement(unit);
  for (const p of placements) {
    expect(unit.builder.placePiece(p.x, p.z, p.type, p.heading)).not.toBeNull();
  }
  fleet.afterPlacement();
  const coaster = unit.builder.getCoaster();
  expect(coaster).not.toBeNull();
  unit.physics.setCoaster(coaster);
  return coaster!;
}

function boundGuestsOf(unit: ReturnType<CoasterFleet['getActiveUnit']>): unknown {
  return (unit.operations as unknown as { guests: unknown }).guests;
}

// -----------------------------------------------------------------------------
// CoasterBuilder.setNextCoasterId
// -----------------------------------------------------------------------------

describe('CoasterBuilder.setNextCoasterId', () => {
  it('validates positive integers and assigns the next closure id', () => {
    const world = new WorldMap();
    const builder = new CoasterBuilder(world);

    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(builder.setNextCoasterId(bad)).toBe(false);
    }
    expect(builder.setNextCoasterId('2' as unknown as number)).toBe(false);
    expect(builder.getCoaster()).toBeNull();

    expect(builder.setNextCoasterId(7)).toBe(true);
    for (const p of RING) {
      expect(builder.placePiece(p.x, p.z, p.type, p.heading)).not.toBeNull();
    }
    expect(builder.getCoaster()?.id).toBe(7);
    expect(builder.exportCoasterSnapshot().nextCoasterId).toBe(8);

    // Undo/reclose with a new id set.
    expect(builder.undo()).not.toBeNull();
    expect(builder.getCoaster()).toBeNull();
    expect(builder.setNextCoasterId(10)).toBe(true);
    const last = RING[RING.length - 1];
    expect(builder.placePiece(last.x, last.z, last.type, last.heading)).not.toBeNull();
    expect(builder.getCoaster()?.id).toBe(10);
    expect(builder.exportCoasterSnapshot().nextCoasterId).toBe(11);
    // Invalid set is a no-op.
    expect(builder.setNextCoasterId(0)).toBe(false);
    expect(builder.exportCoasterSnapshot().nextCoasterId).toBe(11);
  });
});

// -----------------------------------------------------------------------------
// Multi-coaster coexistence & lookups
// -----------------------------------------------------------------------------

describe('CoasterFleet — independent coasters, identity and lookups', () => {
  it('coexists two disjoint closed coasters with unique ids and own physics/operations', () => {
    const { world, economy, guests } = createPark();
    const fleet = new CoasterFleet(world, economy, guests);

    expect(fleet.getUnits()).toHaveLength(1);
    const unit1 = fleet.getActiveUnit();
    expect(unit1.unitId).toBe(1);
    expect(unit1.label).toBe('Coaster 1');
    expect(fleet.getUnits()[0]).toBe(unit1);
    expect(fleet.getActiveUnitId()).toBe(1);

    const coaster1 = closeRing(fleet, unit1, RING);
    expect(coaster1.id).toBe(1);
    expect(
      unit1.operations.placeEntranceExit(
        BOOTH_A.entrance,
        BOOTH_A.entranceRotation,
        BOOTH_A.exit,
        BOOTH_A.exitRotation,
      ),
    ).not.toBeNull();
    expect(unit1.operations.open()).toBe(true);

    const unit2 = fleet.newDraft();
    expect(unit2).not.toBe(unit1);
    expect(unit2.unitId).toBe(2);
    expect(unit2.label).toBe('Coaster 2');
    expect(fleet.getActiveUnit()).toBe(unit2);

    const coaster2 = closeRing(fleet, unit2, shiftedRing(8));
    expect(coaster2.id).toBe(2);
    expect(
      unit2.operations.placeEntranceExit(
        BOOTH_B.entrance,
        BOOTH_B.entranceRotation,
        BOOTH_B.exit,
        BOOTH_B.exitRotation,
      ),
    ).not.toBeNull();
    expect(unit2.operations.open()).toBe(true);

    // Creation order, stable identity and live read-only view.
    const units = fleet.getUnits();
    expect(units).toHaveLength(2);
    expect(units[0]).toBe(unit1);
    expect(units[1]).toBe(unit2);
    expect(fleet.getUnits()).toBe(units);

    // Both circuits are closed and loaded independently.
    expect(unit1.builder.getCoaster()?.id).toBe(1);
    expect(unit2.builder.getCoaster()?.id).toBe(2);
    expect(unit1.physics.coaster?.id).toBe(1);
    expect(unit2.physics.coaster?.id).toBe(2);
    expect(unit1.physics).not.toBe(unit2.physics);
    expect(unit1.operations).not.toBe(unit2.operations);
    expect(unit1.operations.phase).toBe('open');
    expect(unit2.operations.phase).toBe('open');

    // Both booth pairs exist with distinct ride ids.
    expect(world.getRideEntranceExits()).toHaveLength(2);
    expect(world.getRideEntranceExit(1)?.entrance.pos).toEqual({ x: 15, z: 10 });
    expect(world.getRideEntranceExit(2)?.entrance.pos).toEqual({ x: 22, z: 10 });
    expect(world.getTile(11, 10)?.occupancy).toBe('track');
    expect(world.getTile(19, 10)?.occupancy).toBe('track');

    expect(fleet.getClosedCoasters().map((c) => c.id)).toEqual([1, 2]);
    expect(fleet.getNextCoasterId()).toBeGreaterThan(2);

    // Lookup by ride id and by tile (track + booth).
    expect(fleet.findUnitByRideId(1)).toBe(unit1);
    expect(fleet.findUnitByRideId(2)).toBe(unit2);
    expect(fleet.findUnitByRideId(99)).toBeNull();
    expect(fleet.findUnitByRideId(0)).toBeNull();
    expect(fleet.findUnitByTile(11, 10)).toBe(unit1);
    expect(fleet.findUnitByTile(19, 11)).toBe(unit2);
    expect(fleet.findUnitByTile(15, 10)).toBe(unit1); // booth A entrance
    expect(fleet.findUnitByTile(17, 11)).toBe(unit1); // booth A exit
    expect(fleet.findUnitByTile(22, 10)).toBe(unit2); // booth B entrance
    expect(fleet.findUnitByTile(22, 11)).toBe(unit2); // booth B exit
    expect(fleet.findUnitByTile(0, 0)).toBeNull();
    expect(fleet.findUnitByTile(1.5, 2)).toBeNull();

    // Selection validation.
    expect(fleet.selectUnit(1)).toBe(true);
    expect(fleet.getActiveUnitId()).toBe(1);
    expect(fleet.getActiveUnit()).toBe(unit1);
    expect(fleet.selectUnit(99)).toBe(false);
    expect(fleet.selectUnit(1.5)).toBe(false);
    expect(fleet.getActiveUnitId()).toBe(1);
  });

  it('keeps coaster ids unique across undo/reclose and new drafts', () => {
    const { world, economy, guests } = createPark();
    const fleet = new CoasterFleet(world, economy, guests);

    const unit1 = fleet.getActiveUnit();
    expect(closeRing(fleet, unit1, RING).id).toBe(1);

    const unit2 = fleet.newDraft();
    expect(closeRing(fleet, unit2, shiftedRing(8)).id).toBe(2);

    // Undo the final piece (ring's last placement is shifted (18,10) heading 0).
    expect(unit2.builder.undo()).not.toBeNull();
    expect(unit2.builder.getCoaster()).toBeNull();
    unit2.physics.setCoaster(null);
    fleet.beforePlacement(unit2);
    expect(unit2.builder.placePiece(18, 10, 'turn_right', 0)).not.toBeNull();
    fleet.afterPlacement();
    expect(unit2.builder.getCoaster()?.id).toBe(3);
    expect(unit2.builder.getCoaster()?.id).not.toBe(1);
    expect(unit2.builder.getCoaster()?.id).not.toBe(2);

    // New draft closes in the free left area and receives id 4.
    const unit3 = fleet.newDraft();
    expect(unit3.unitId).toBe(3);
    expect(unit3.label).toBe('Coaster 3');
    expect(closeRing(fleet, unit3, shiftedRing(-6)).id).toBe(4);

    expect(unit1.builder.getCoaster()?.id).toBe(1);
    expect(unit2.builder.getCoaster()?.id).toBe(3);
    expect(unit3.builder.getCoaster()?.id).toBe(4);
    expect(fleet.getNextCoasterId()).toBe(5);
    expect(new Set(fleet.getClosedCoasters().map((c) => c.id)).size).toBe(3);
  });
});

// -----------------------------------------------------------------------------
// newDraft & clearActive
// -----------------------------------------------------------------------------

describe('CoasterFleet — newDraft and clearActive', () => {
  it('reuses empty active/empty draft units and creates new ones when non-empty/closed', () => {
    const { world, economy, guests } = createPark();
    const fleet = new CoasterFleet(world, economy, guests);

    // Empty active is returned unchanged.
    const unit1 = fleet.getActiveUnit();
    expect(fleet.newDraft()).toBe(unit1);
    expect(fleet.getUnits()).toHaveLength(1);

    // Non-empty open chain forces a fresh unit 2.
    fleet.beforePlacement(unit1);
    expect(unit1.builder.placePiece(11, 10, 'station', 90)).not.toBeNull();
    fleet.afterPlacement();
    const unit2 = fleet.newDraft();
    expect(unit2).not.toBe(unit1);
    expect(unit2.unitId).toBe(2);
    expect(fleet.getActiveUnit()).toBe(unit2);
    expect(fleet.getUnits()).toHaveLength(2);
    // Active empty draft is reused.
    expect(fleet.newDraft()).toBe(unit2);

    // Close unit 2; active closed with unit 1 also non-empty → creates unit 3.
    expect(closeRing(fleet, unit2, shiftedRing(8)).id).toBe(1);
    const unit3 = fleet.newDraft();
    expect(unit3.unitId).toBe(3);
    expect(unit3.label).toBe('Coaster 3');
    expect(fleet.getUnits()).toHaveLength(3);

    // With unit 3 an existing empty draft and active unit 2 closed, newDraft
    // selects unit 3 rather than creating unit 4.
    expect(fleet.selectUnit(2)).toBe(true);
    expect(fleet.getActiveUnit()).toBe(unit2);
    expect(fleet.newDraft()).toBe(unit3);
    expect(fleet.getActiveUnitId()).toBe(3);
    expect(fleet.getUnits()).toHaveLength(3);
  });

  it('clearActive removes only the active coaster, releases guests and keeps unit identity', () => {
    const { world, economy, guests } = createPark();
    const fleet = new CoasterFleet(world, economy, guests);

    const unit1 = fleet.getActiveUnit();
    expect(closeRing(fleet, unit1, RING).id).toBe(1);
    expect(
      unit1.operations.placeEntranceExit(
        BOOTH_A.entrance,
        BOOTH_A.entranceRotation,
        BOOTH_A.exit,
        BOOTH_A.exitRotation,
      ),
    ).not.toBeNull();
    expect(unit1.operations.open()).toBe(true);

    const unit2 = fleet.newDraft();
    expect(closeRing(fleet, unit2, shiftedRing(8)).id).toBe(2);
    expect(
      unit2.operations.placeEntranceExit(
        BOOTH_B.entrance,
        BOOTH_B.entranceRotation,
        BOOTH_B.exit,
        BOOTH_B.exitRotation,
      ),
    ).not.toBeNull();
    expect(unit2.operations.open()).toBe(true);

    // Spawn a guest and put them into a ride-bound state for the active ride.
    for (let i = 0; i < 20 && guests.guestCount === 0; i++) guests.tick(PHYSICS_DT);
    expect(guests.guestCount).toBeGreaterThan(0);
    const guest = guests.getGuests()[0];
    expect(guests.sendGuestToRide(guest.id, 2, { x: 21, z: 10 })).toBe(true);
    expect(guests.getGuest(guest.id)?.state).toBe('to-ride');

    expect(fleet.clearActive()).toBe(true);

    // Guest safely released to a walkable tile with no dangling ride target.
    const released = guests.getGuest(guest.id)!;
    expect(released.state).toBe('wandering');
    expect(released.targetRideId ?? null).toBeNull();
    expect(world.isWalkable(released.tile.x, released.tile.z)).toBe(true);
    expect(guests.guestCount).toBeGreaterThan(0);

    // Active unit 2 remains the same object/id as an empty draft.
    expect(fleet.getActiveUnit()).toBe(unit2);
    expect(unit2.unitId).toBe(2);
    expect(unit2.builder.getNodes()).toEqual([]);
    expect(unit2.builder.isClosed()).toBe(false);
    expect(unit2.physics.coaster).toBeNull();
    expect(unit2.physics.train).toBeNull();
    expect(unit2.operations.phase).toBe('closed');
    expect(unit2.operations.rideId).toBeNull();
    expect(unit2.operations.stats.revenue).toBe(0);
    expect(world.getTile(19, 10)?.occupancy).toBe('empty');
    expect(world.getTile(20, 11)?.occupancy).toBe('empty');
    expect(world.getRideEntranceExit(2)).toBeNull();

    // Unit 1's track, booths, physics and open operations are untouched.
    expect(unit1.builder.getCoaster()?.id).toBe(1);
    expect(unit1.physics.coaster?.id).toBe(1);
    expect(unit1.operations.phase).toBe('open');
    expect(world.getRideEntranceExit(1)).not.toBeNull();
    expect(world.getTile(11, 10)?.occupancy).toBe('track');

    // Clearing an already-empty active unit returns false.
    expect(fleet.clearActive()).toBe(false);
  });
});

// -----------------------------------------------------------------------------
// Ticks, aggregate events, bindGuests
// -----------------------------------------------------------------------------

describe('CoasterFleet — fixed-step delegates and aggregate views', () => {
  it('rotates tickOperations, ticks physics in order, aggregates events and binds guests', () => {
    const { world, economy, guests } = createPark();
    const fleet = new CoasterFleet(world, economy, guests);

    const unit1 = fleet.getActiveUnit();
    expect(closeRing(fleet, unit1, RING).id).toBe(1);
    expect(
      unit1.operations.placeEntranceExit(
        BOOTH_A.entrance,
        BOOTH_A.entranceRotation,
        BOOTH_A.exit,
        BOOTH_A.exitRotation,
      ),
    ).not.toBeNull();

    const unit2 = fleet.newDraft();
    expect(closeRing(fleet, unit2, shiftedRing(8)).id).toBe(2);
    expect(
      unit2.operations.placeEntranceExit(
        BOOTH_B.entrance,
        BOOTH_B.entranceRotation,
        BOOTH_B.exit,
        BOOTH_B.exitRotation,
      ),
    ).not.toBeNull();

    // Physics auto-dispatch makes both trains running; tickPhysics ticks in
    // unit order and advances both.
    expect(unit1.physics.running).toBe(true);
    expect(unit2.physics.running).toBe(true);
    const physicsOrder: string[] = [];
    const phys1 = unit1.physics;
    const phys2 = unit2.physics;
    const origPhys1 = phys1.tick.bind(phys1);
    const origPhys2 = phys2.tick.bind(phys2);
    const spyPhys1 = vi.spyOn(phys1, 'tick').mockImplementation((dt?: number) => {
      physicsOrder.push('u1');
      origPhys1(dt);
    });
    const spyPhys2 = vi.spyOn(phys2, 'tick').mockImplementation((dt?: number) => {
      physicsOrder.push('u2');
      origPhys2(dt);
    });
    const distance1Before = phys1.train!.distance;
    const distance2Before = phys2.train!.distance;
    fleet.tickPhysics(0.1);
    expect(physicsOrder).toEqual(['u1', 'u2']);
    expect(phys1.train!.distance).not.toBe(distance1Before);
    expect(phys2.train!.distance).not.toBe(distance2Before);
    physicsOrder.length = 0;
    fleet.tickPhysics(0.1);
    expect(physicsOrder).toEqual(['u1', 'u2']);
    spyPhys1.mockRestore();
    spyPhys2.mockRestore();

    // Guests are bound on both units; opening both aggregates events and
    // tracks the most recent opened ride.
    expect(boundGuestsOf(unit1)).toBe(guests);
    expect(boundGuestsOf(unit2)).toBe(guests);
    expect(unit1.operations.open()).toBe(true);
    expect(unit2.operations.open()).toBe(true);
    expect(fleet.getOpenEventId()).toBe(2);
    expect(fleet.getOpenedRideId()).toBe(2);
    expect(unit1.operations.close()).toBe(true);
    expect(unit1.operations.open()).toBe(true);
    expect(fleet.getOpenEventId()).toBe(3);
    expect(fleet.getOpenedRideId()).toBe(1);

    // Operations tick round-robin: [u1,u2] then [u2,u1] alternating.
    const opsOrder: string[] = [];
    const ops1 = unit1.operations;
    const ops2 = unit2.operations;
    const origOps1 = ops1.tick.bind(ops1);
    const origOps2 = ops2.tick.bind(ops2);
    const spyOps1 = vi.spyOn(ops1, 'tick').mockImplementation((dt: number) => {
      opsOrder.push('u1');
      origOps1(dt);
    });
    const spyOps2 = vi.spyOn(ops2, 'tick').mockImplementation((dt: number) => {
      opsOrder.push('u2');
      origOps2(dt);
    });

    fleet.tickOperations(PHYSICS_DT);
    expect(opsOrder).toEqual(['u1', 'u2']);
    opsOrder.length = 0;
    fleet.tickOperations(PHYSICS_DT);
    expect(opsOrder).toEqual(['u2', 'u1']);
    opsOrder.length = 0;
    fleet.tickOperations(PHYSICS_DT);
    expect(opsOrder).toEqual(['u1', 'u2']);
    opsOrder.length = 0;

    // Invalid dt is ignored and does not rotate the cursor.
    fleet.tickOperations(0);
    fleet.tickOperations(Number.NaN);
    fleet.tickOperations(-1);
    expect(opsOrder).toEqual([]);
    fleet.tickOperations(PHYSICS_DT);
    expect(opsOrder).toEqual(['u2', 'u1']);
    spyOps1.mockRestore();
    spyOps2.mockRestore();

    // bindGuests is refused while rides are open (no mutation).
    expect(fleet.bindGuests(null)).toBe(false);
    expect(boundGuestsOf(unit1)).toBe(guests);
    expect(boundGuestsOf(unit2)).toBe(guests);

    // Fresh draft after both closed auto-binds current guests.
    const unit3 = fleet.newDraft();
    expect(unit3.unitId).toBe(3);
    expect(boundGuestsOf(unit3)).toBe(guests);

    // Aggregate rider totals sum every unit's stats.
    expect(fleet.getRiderStatsTotals()).toEqual({
      ridersCompleted: 0,
      completedRides: 0,
      revenue: 0,
    });
  });

  it('bindGuests stores/binds all current units and future drafts, and rejects invalid input', () => {
    const { world, economy, guests } = createPark();
    const fleet = new CoasterFleet(world, economy, guests);

    const unit1 = fleet.getActiveUnit();
    expect(boundGuestsOf(unit1)).toBe(guests);
    expect(fleet.bindGuests(guests)).toBe(true);
    expect(boundGuestsOf(unit1)).toBe(guests);
    expect(fleet.bindGuests('nope' as unknown as null)).toBe(false);

    fleet.beforePlacement(unit1);
    expect(unit1.builder.placePiece(11, 10, 'station', 90)).not.toBeNull();
    fleet.afterPlacement();
    const unit2 = fleet.newDraft();
    expect(unit2.unitId).toBe(2);
    expect(boundGuestsOf(unit2)).toBe(guests);

    expect(fleet.bindGuests(null)).toBe(true);
    expect(boundGuestsOf(unit1)).toBeNull();
    expect(boundGuestsOf(unit2)).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// resetAll
// -----------------------------------------------------------------------------

describe('CoasterFleet — resetAll', () => {
  it('clears every track/booth/ride and leaves one fresh empty unit bound to guests', () => {
    const { world, economy, guests } = createPark();
    const fleet = new CoasterFleet(world, economy, guests);

    const unit1 = fleet.getActiveUnit();
    expect(closeRing(fleet, unit1, RING).id).toBe(1);
    expect(
      unit1.operations.placeEntranceExit(
        BOOTH_A.entrance,
        BOOTH_A.entranceRotation,
        BOOTH_A.exit,
        BOOTH_A.exitRotation,
      ),
    ).not.toBeNull();
    expect(unit1.operations.open()).toBe(true);

    const unit2 = fleet.newDraft();
    expect(closeRing(fleet, unit2, shiftedRing(8)).id).toBe(2);
    expect(
      unit2.operations.placeEntranceExit(
        BOOTH_B.entrance,
        BOOTH_B.entranceRotation,
        BOOTH_B.exit,
        BOOTH_B.exitRotation,
      ),
    ).not.toBeNull();
    expect(unit2.operations.open()).toBe(true);
    expect(fleet.getOpenEventId()).toBe(2);
    expect(fleet.getOpenedRideId()).toBe(2);

    fleet.resetAll();

    const units = fleet.getUnits();
    expect(units).toHaveLength(1);
    const fresh = units[0];
    expect(fresh.unitId).toBe(1);
    expect(fresh.label).toBe('Coaster 1');
    expect(fleet.getActiveUnit()).toBe(fresh);
    expect(fleet.getActiveUnitId()).toBe(1);
    expect(fresh.builder.getNodes()).toEqual([]);
    expect(fresh.builder.isClosed()).toBe(false);
    expect(fresh.physics.coaster).toBeNull();
    expect(fresh.physics.train).toBeNull();
    expect(fresh.operations.phase).toBe('closed');
    expect(fresh.operations.rideId).toBeNull();
    expect(fresh.operations.stats.revenue).toBe(0);
    expect(boundGuestsOf(fresh)).toBe(guests);

    expect(world.getRideEntranceExits()).toEqual([]);
    for (const tile of world.getTiles()) {
      expect(tile.occupancy).not.toBe('track');
    }
    expect(fleet.getOpenEventId()).toBe(0);
    expect(fleet.getOpenedRideId()).toBeNull();
    expect(fleet.getNextCoasterId()).toBe(1);

    const snapshot = fleet.exportCoasterFleetSnapshot();
    expect(snapshot.nextUnitId).toBe(2);
    expect(snapshot.activeUnitId).toBe(1);
    expect(snapshot.units).toHaveLength(1);
    expect(snapshot.units[0].builder.nextCoasterId).toBe(1);

    // Freshly allocated unit ids restart from 2 after the reset unit fills up.
    fleet.beforePlacement(fresh);
    expect(fresh.builder.placePiece(11, 10, 'station', 90)).not.toBeNull();
    fleet.afterPlacement();
    const next = fleet.newDraft();
    expect(next.unitId).toBe(2);
    expect(next.label).toBe('Coaster 2');
  });
});

// -----------------------------------------------------------------------------
// Snapshot export / import
// -----------------------------------------------------------------------------

describe('CoasterFleet — snapshot save/load', () => {
  it('roundtrips two closed coasters, active selection, stats and parked physics', () => {
    const { world, economy, guests } = createPark();
    const fleet = new CoasterFleet(world, economy, guests);

    const unit1 = fleet.getActiveUnit();
    expect(closeRing(fleet, unit1, RING).id).toBe(1);
    expect(
      unit1.operations.placeEntranceExit(
        BOOTH_A.entrance,
        BOOTH_A.entranceRotation,
        BOOTH_A.exit,
        BOOTH_A.exitRotation,
      ),
    ).not.toBeNull();

    const unit2 = fleet.newDraft();
    expect(closeRing(fleet, unit2, shiftedRing(8)).id).toBe(2);
    expect(
      unit2.operations.placeEntranceExit(
        BOOTH_B.entrance,
        BOOTH_B.entranceRotation,
        BOOTH_B.exit,
        BOOTH_B.exitRotation,
      ),
    ).not.toBeNull();

    expect(
      unit1.operations.importOperationsSnapshot({
        stats: {
          boardings: 4,
          completedRides: 2,
          ridersCompleted: 2,
          abortedRiders: 0,
          revenue: 20,
          stalledRuns: 0,
          lastRideRiders: 1,
          lastRideDurationSeconds: 12.5,
          lastRideStats: {
            maxSpeed: 5,
            maxDrop: 2,
            airtimeSeconds: 0.5,
            maxLateralG: 1,
          },
        },
      }),
    ).toBe(true);
    expect(
      unit2.operations.importOperationsSnapshot({
        stats: {
          boardings: 7,
          completedRides: 3,
          ridersCompleted: 3,
          abortedRiders: 1,
          revenue: 30,
          stalledRuns: 1,
          lastRideRiders: 2,
          lastRideDurationSeconds: 9,
          lastRideStats: {
            maxSpeed: 4,
            maxDrop: 1,
            airtimeSeconds: 0.25,
            maxLateralG: 0.8,
          },
        },
      }),
    ).toBe(true);
    expect(unit1.operations.open()).toBe(true);
    expect(unit2.operations.open()).toBe(true);
    expect(fleet.selectUnit(2)).toBe(true);
    expect(fleet.getRiderStatsTotals()).toEqual({
      ridersCompleted: 5,
      completedRides: 5,
      revenue: 50,
    });

    const worldSnapshot = world.exportWorldSnapshot();
    const fleetSnapshot = fleet.exportCoasterFleetSnapshot();
    expect(fleetSnapshot.activeUnitId).toBe(2);
    expect(fleetSnapshot.nextUnitId).toBe(3);
    expect(fleetSnapshot.units.map((u) => u.unitId)).toEqual([1, 2]);

    // Invalid snapshots return false and leave the live fleet/world untouched.
    const liveBefore = fleet.exportCoasterFleetSnapshot();
    const revisionBefore = world.revision;
    const boothsBefore = world.getRideEntranceExits().length;
    const baseUnit1 = liveBefore.units[0];
    const baseUnit2 = liveBefore.units[1];
    const badSnapshots: unknown[] = [
      null,
      {},
      { ...liveBefore, units: [] },
      { ...liveBefore, activeUnitId: 99 },
      { ...liveBefore, nextUnitId: 2 },
      { ...liveBefore, units: 'nope' },
      { ...liveBefore, units: [{ ...baseUnit1, unitId: 2 }, baseUnit2] },
      {
        ...liveBefore,
        units: [
          baseUnit1,
          {
            ...baseUnit2,
            builder: { ...baseUnit2.builder, nodes: baseUnit1.builder.nodes },
          },
        ],
      },
      {
        ...liveBefore,
        units: [
          baseUnit1,
          {
            ...baseUnit2,
            operations: {
              stats: { ...baseUnit2.operations.stats, boardings: -1 },
            },
          },
        ],
      },
    ];
    for (const bad of badSnapshots) {
      expect(fleet.importCoasterFleetSnapshot(bad as CoasterFleetSnapshot)).toBe(false);
      expect(fleet.exportCoasterFleetSnapshot()).toEqual(liveBefore);
      expect(fleet.getActiveUnitId()).toBe(2);
      expect(world.revision).toBe(revisionBefore);
      expect(world.getRideEntranceExits()).toHaveLength(boothsBefore);
    }

    // Simulate the real restore order: reset old fleet/world, re-import the
    // world snapshot (booths/terrain), then import the fleet snapshot.
    fleet.resetAll();
    expect(world.getRideEntranceExits()).toEqual([]);
    expect(world.importWorldSnapshot(worldSnapshot)).toBe(true);
    expect(fleet.importCoasterFleetSnapshot(fleetSnapshot)).toBe(true);

    const restoredUnits = fleet.getUnits();
    expect(restoredUnits).toHaveLength(2);
    expect(restoredUnits.map((u) => u.unitId)).toEqual([1, 2]);
    expect(restoredUnits.map((u) => u.label)).toEqual(['Coaster 1', 'Coaster 2']);
    expect(fleet.getActiveUnitId()).toBe(2);
    expect(fleet.getActiveUnit()).toBe(restoredUnits[1]);
    expect(fleet.getNextCoasterId()).toBe(3);

    for (let i = 0; i < restoredUnits.length; i++) {
      const unit = restoredUnits[i];
      const expectedId = i + 1;
      expect(unit.builder.isClosed()).toBe(true);
      expect(unit.builder.getCoaster()?.id).toBe(expectedId);
      expect(unit.physics.coaster?.id).toBe(expectedId);
      expect(unit.physics.running).toBe(false);
      expect(unit.physics.train?.state).toBe('idle');
      expect(unit.operations.phase).toBe('closed');
      expect(unit.operations.rideId).toBe(expectedId);
      expect(boundGuestsOf(unit)).toBe(guests);
      expect(unit.operations.exportOperationsSnapshot()).toEqual(
        fleetSnapshot.units[i].operations,
      );
      expect(world.getRideEntranceExit(expectedId)).not.toBeNull();
    }
    expect(restoredUnits[0].operations.stats.revenue).toBe(20);
    expect(restoredUnits[1].operations.stats.revenue).toBe(30);
    expect(fleet.getRiderStatsTotals()).toEqual({
      ridersCompleted: 5,
      completedRides: 5,
      revenue: 50,
    });
    expect(fleet.findUnitByRideId(1)).toBe(restoredUnits[0]);
    expect(fleet.findUnitByRideId(2)).toBe(restoredUnits[1]);
    expect(fleet.findUnitByTile(19, 10)).toBe(restoredUnits[1]);
    expect(world.getTile(11, 10)?.occupancy).toBe('track');
    expect(world.getTile(19, 10)?.occupancy).toBe('track');
    expect(fleet.getOpenEventId()).toBe(0);
    expect(fleet.getOpenedRideId()).toBeNull();
    expect(fleet.exportCoasterFleetSnapshot()).toEqual(fleetSnapshot);

    // After import, unique id assignment continues past the restored max.
    expect(fleet.selectUnit(1)).toBe(true);
    const restored1 = fleet.getActiveUnit();
    expect(restored1.builder.undo()).not.toBeNull();
    restored1.physics.setCoaster(null);
    fleet.beforePlacement(restored1);
    const last = RING[RING.length - 1];
    expect(restored1.builder.placePiece(last.x, last.z, last.type, last.heading)).not.toBeNull();
    fleet.afterPlacement();
    expect(restored1.builder.getCoaster()?.id).toBe(3);
  });
});
