/**
 * CoasterForge — StaffManager multi-coaster breakdown tests
 * =============================================================================
 * Covers:
 *  - bindCoasterRides validation, live rebinding with active statuses/repairs,
 *    and preservation of the flat-ride binding;
 *  - forced breakdown on the second coaster and status ordering (coaster
 *    ascending rideId, then flat);
 *  - mechanic dispatch/repair resolving the correct coaster operations;
 *  - reset clearing broken flags for every bound coaster;
 *  - seeded random rolls covering every open coaster in ascending rideId order.
 */
import { describe, expect, it } from 'vitest';
import { PHYSICS_DT, type BuildRotation, type TrackPieceType } from '../src/core/types.ts';
import { WorldMap } from '../src/core/grid/WorldMap.ts';
import { EconomyManager } from '../src/core/economy/EconomyManager.ts';
import { GuestManager } from '../src/core/guests/GuestManager.ts';
import { CoasterBuilder } from '../src/core/coaster/CoasterBuilder.ts';
import { CoasterPhysics } from '../src/core/coaster/CoasterPhysics.ts';
import { CoasterOperations } from '../src/core/coaster/CoasterOperations.ts';
import { FlatRideManager } from '../src/core/rides/FlatRideManager.ts';
import { StaffManager } from '../src/core/staff/StaffManager.ts';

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

interface MultiFixture {
  readonly world: WorldMap;
  readonly economy: EconomyManager;
  readonly guests: GuestManager;
  readonly ops1: CoasterOperations;
  readonly ops2: CoasterOperations;
  readonly flatRides: FlatRideManager;
  readonly staff: StaffManager;
}

function createMultiFixture(
  options: {
    autoBreakdowns?: boolean;
    seed?: number;
    breakdownChancePerSecond?: number;
  } = {},
): MultiFixture {
  const world = new WorldMap();
  const economy = new EconomyManager();
  for (let z = 1; z <= 12; z++) expect(world.placePath(16, z)).toBe(true);
  for (let x = 17; x <= 21; x++) expect(world.placePath(x, 1)).toBe(true);
  for (let z = 2; z <= 12; z++) expect(world.placePath(21, z)).toBe(true);

  const guests = new GuestManager(world, economy, { seed: 7 });
  const builder1 = new CoasterBuilder(world);
  const physics1 = new CoasterPhysics();
  const ops1 = new CoasterOperations(world, economy, physics1);
  const builder2 = new CoasterBuilder(world);
  const physics2 = new CoasterPhysics();
  const ops2 = new CoasterOperations(world, economy, physics2);

  for (const p of RING) expect(builder1.placePiece(p.x, p.z, p.type, p.heading)).not.toBeNull();
  expect(builder1.getCoaster()?.id).toBe(1);
  expect(builder2.setNextCoasterId(2)).toBe(true);
  for (const p of shiftedRing(8)) {
    expect(builder2.placePiece(p.x, p.z, p.type, p.heading)).not.toBeNull();
  }
  expect(builder2.getCoaster()?.id).toBe(2);

  physics1.setCoaster(builder1.getCoaster());
  physics2.setCoaster(builder2.getCoaster());
  expect(ops1.bindGuests(guests)).toBe(true);
  expect(ops2.bindGuests(guests)).toBe(true);
  expect(ops1.placeEntranceExit({ x: 15, z: 10 }, 90, { x: 17, z: 11 }, 270)).not.toBeNull();
  expect(ops2.placeEntranceExit({ x: 22, z: 10 }, 270, { x: 22, z: 11 }, 270)).not.toBeNull();
  expect(ops1.open()).toBe(true);
  expect(ops2.open()).toBe(true);

  const flatRides = new FlatRideManager(world, economy);
  expect(flatRides.bindGuests(guests)).toBe(true);
  expect(flatRides.placeFlatRide(14, 2, 'ferris_wheel', 90)).not.toBeNull();

  const staff = new StaffManager(world, economy, {
    seed: options.seed ?? 11,
    autoBreakdowns: options.autoBreakdowns ?? false,
    breakdownChancePerSecond: options.breakdownChancePerSecond,
  });
  expect(staff.bindGuests(guests)).toBe(true);
  expect(staff.bindRides(ops1, flatRides)).toBe(true);
  expect(staff.bindCoasterRides([ops1, ops2])).toBe(true);

  return { world, economy, guests, ops1, ops2, flatRides, staff };
}

// -----------------------------------------------------------------------------
// bindCoasterRides
// -----------------------------------------------------------------------------

describe('StaffManager.bindCoasterRides — multi-coaster binding', () => {
  it('allows live rebinding with active breakdowns/repairs, validates entries and keeps flatRides', () => {
    const f = createMultiFixture();
    const flat = f.flatRides.getFlatRides()[0];

    // Create an active flat-ride breakdown and a mechanic en route to repair it.
    expect(f.staff.hireStaff('mechanic')).not.toBeNull();
    expect(f.staff.forceBreakdown('flat', flat.id, 'safety_cutout')).toBe(true);
    f.staff.tick(PHYSICS_DT);
    const mechanic = f.staff.getStaffMember(1)!;
    expect(mechanic.state).toBe('to-repair');
    expect(mechanic.targetRideKind).toBe('flat');

    // Live rebinding is allowed while statuses/repairs are active.
    expect(f.staff.bindCoasterRides([f.ops1, f.ops2])).toBe(true);
    expect(f.staff.forceBreakdown('coaster', 2, 'restraints_stuck')).toBe(true);
    expect(f.ops2.brokenDown).toBe(true);
    expect(f.ops1.brokenDown).toBe(false);

    // Invalid list shapes return false without changing the binding.
    expect(f.staff.bindCoasterRides('nope' as unknown as null)).toBe(false);
    expect(f.staff.bindCoasterRides([42] as unknown as never)).toBe(false);
    expect(f.staff.bindCoasterRides([null] as unknown as never)).toBe(false);
    expect(f.staff.bindCoasterRides([undefined] as unknown as never)).toBe(false);
    expect(f.staff.forceBreakdown('coaster', 1, 'safety_cutout')).toBe(true);
    expect(f.ops1.brokenDown).toBe(true);

    // reset() clears broken flags for every bound coaster and flat ride.
    f.staff.reset();
    expect(f.ops1.brokenDown).toBe(false);
    expect(f.ops2.brokenDown).toBe(false);
    expect(f.flatRides.isBroken(flat.id)).toBe(false);

    // Clearing the coaster list with null leaves flatRides bound.
    expect(f.staff.bindCoasterRides(null)).toBe(true);
    expect(f.staff.forceBreakdown('coaster', 2)).toBe(false);
    expect(f.staff.forceBreakdown('flat', flat.id, 'safety_cutout')).toBe(true);
    expect(f.flatRides.isBroken(flat.id)).toBe(true);

    // Rebind both coasters again (live rebinding allowed with active status).
    expect(f.staff.bindCoasterRides([f.ops1, f.ops2])).toBe(true);
    expect(f.staff.forceBreakdown('coaster', 1)).toBe(true);
    expect(f.staff.forceBreakdown('coaster', 2)).toBe(true);
  });
});

// -----------------------------------------------------------------------------
// Forced breakdown on second coaster & status ordering
// -----------------------------------------------------------------------------

describe('StaffManager — forced breakdown and status ordering across coasters', () => {
  it('breaks the second coaster and sorts coaster statuses ascending rideId then flats', () => {
    const f = createMultiFixture();
    const flat = f.flatRides.getFlatRides()[0];

    expect(f.staff.forceBreakdown('coaster', 2, 'restraints_stuck')).toBe(true);
    expect(f.ops2.brokenDown).toBe(true);
    expect(f.ops1.brokenDown).toBe(false);
    const status2 = f.staff.getBreakdownStatus('coaster', 2)!;
    expect(status2).not.toBeNull();
    expect(status2.kind).toBe('restraints_stuck');
    expect(status2.state).toBe('broken_down');
    expect(status2.repairTile).toEqual({ x: 21, z: 10 });
    expect(status2.position).toEqual(f.world.tileToWorld(22, 10));

    // Duplicates/unknown ids fail with no mutation.
    expect(f.staff.forceBreakdown('coaster', 2, 'safety_cutout')).toBe(false);
    expect(f.staff.forceBreakdown('coaster', 999, 'safety_cutout')).toBe(false);

    // Break coaster 1 and the flat ride too; ordering is coaster id 1, 2, flat.
    expect(f.staff.forceBreakdown('coaster', 1, 'safety_cutout')).toBe(true);
    expect(f.staff.forceBreakdown('flat', flat.id, 'restraints_stuck')).toBe(true);
    const ordered = f.staff.getBreakdownStatuses().map((s) => ({
      rideKind: s.rideKind,
      rideId: s.rideId,
    }));
    expect(ordered).toEqual([
      { rideKind: 'coaster', rideId: 1 },
      { rideKind: 'coaster', rideId: 2 },
      { rideKind: 'flat', rideId: flat.id },
    ]);
    expect(f.staff.getBreakdownState('coaster', 1)).toBe('broken_down');
    expect(f.staff.getBreakdownState('coaster', 2)).toBe('broken_down');
    expect(f.staff.stats.breakdownsTriggered).toBe(3);
  });
});

// -----------------------------------------------------------------------------
// Repair dispatch resolution
// -----------------------------------------------------------------------------

describe('StaffManager — repair resolves the correct coaster operations', () => {
  it('dispatches and repairs each broken coaster through its own operations', () => {
    const f = createMultiFixture();
    expect(f.staff.hireStaff('mechanic')).not.toBeNull();

    // Trigger in reverse order to prove ascending status ordering.
    expect(f.staff.forceBreakdown('coaster', 2, 'restraints_stuck')).toBe(true);
    expect(f.staff.forceBreakdown('coaster', 1, 'safety_cutout')).toBe(true);

    // First tick dispatches the single mechanic to coaster 1.
    f.staff.tick(PHYSICS_DT);
    const mechanic = f.staff.getStaffMember(1)!;
    expect(mechanic.state).toBe('to-repair');
    expect(mechanic.targetRideKind).toBe('coaster');
    expect(mechanic.targetRideId).toBe(1);
    expect(mechanic.targetTile).toEqual({ x: 16, z: 10 });
    expect(f.staff.getBreakdownStatus('coaster', 1)!.mechanicId).toBe(1);
    expect(f.staff.getBreakdownStatus('coaster', 2)!.mechanicId).toBeNull();

    let sawRepairingCoaster1 = false;
    let ticks = 0;
    while ((f.ops1.brokenDown || f.ops2.brokenDown) && ticks < 20000) {
      f.staff.tick(PHYSICS_DT);
      ticks += 1;
      if (f.staff.getBreakdownState('coaster', 1) === 'repairing') {
        sawRepairingCoaster1 = true;
        expect(f.ops2.brokenDown).toBe(true);
      }
    }
    expect(ticks).toBeLessThan(20000);
    expect(sawRepairingCoaster1).toBe(true);
    expect(f.ops1.brokenDown).toBe(false);
    expect(f.ops2.brokenDown).toBe(false);
    // Both rides were open before breaking down, so both resume open.
    expect(f.ops1.phase).toBe('open');
    expect(f.ops2.phase).toBe('open');
    expect(f.ops1.openEventId).toBe(1);
    expect(f.ops2.openEventId).toBe(1);
    expect(f.staff.getBreakdownStatuses()).toEqual([]);
    expect(f.staff.stats.repairsCompleted).toBe(2);
    expect(mechanic.state).toBe('idle');

    const completed = f.staff
      .getBreakdownEvents()
      .filter((e) => e.type === 'repair_completed')
      .map((e) => ({ rideKind: e.rideKind, rideId: e.rideId, kind: e.kind }));
    expect(completed).toEqual([
      { rideKind: 'coaster', rideId: 1, kind: 'safety_cutout' },
      { rideKind: 'coaster', rideId: 2, kind: 'restraints_stuck' },
    ]);
    const dispatched = f.staff
      .getBreakdownEvents()
      .filter((e) => e.type === 'mechanic_dispatched')
      .map((e) => e.rideId);
    expect(dispatched).toEqual([1, 2]);
  });

  it('reset clears the broken flag on every bound coaster safely', () => {
    const f = createMultiFixture();
    const flat = f.flatRides.getFlatRides()[0];
    expect(f.staff.forceBreakdown('coaster', 1, 'safety_cutout')).toBe(true);
    expect(f.staff.forceBreakdown('coaster', 2, 'restraints_stuck')).toBe(true);
    expect(f.staff.forceBreakdown('flat', flat.id, 'safety_cutout')).toBe(true);
    expect(f.ops1.brokenDown).toBe(true);
    expect(f.ops2.brokenDown).toBe(true);
    expect(f.flatRides.isBroken(flat.id)).toBe(true);

    f.staff.reset();

    expect(f.ops1.brokenDown).toBe(false);
    expect(f.ops2.brokenDown).toBe(false);
    expect(f.ops1.phase).toBe('open');
    expect(f.ops2.phase).toBe('open');
    expect(f.flatRides.isBroken(flat.id)).toBe(false);
    expect(f.staff.getBreakdownStatuses()).toEqual([]);
    expect(f.staff.getBreakdownEvents()).toEqual([]);
    expect(f.staff.stats.breakdownsTriggered).toBe(0);

    // Bindings survive reset and remain usable for every coaster.
    expect(f.staff.forceBreakdown('coaster', 2, 'safety_cutout')).toBe(true);
    expect(f.ops2.brokenDown).toBe(true);
    expect(f.ops1.brokenDown).toBe(false);
  });
});

// -----------------------------------------------------------------------------
// Deterministic seeded rolls across multiple coasters
// -----------------------------------------------------------------------------

describe('StaffManager — seeded breakdown rolls cover every open coaster', () => {
  const run = (seed: number, reversedBinding: boolean) => {
    const f = createMultiFixture({
      autoBreakdowns: true,
      seed,
      breakdownChancePerSecond: 1,
    });
    // bindCoasterRides was called with [ops1, ops2] by the fixture; optionally
    // reverse the input order to prove rideId ordering drives the PRNG stream.
    if (reversedBinding) {
      expect(f.staff.bindCoasterRides([f.ops2, f.ops1])).toBe(true);
    }
    f.staff.tick(1);
    return {
      broken1: f.ops1.brokenDown,
      broken2: f.ops2.brokenDown,
      events: f.staff.getBreakdownEvents().map((e) => ({
        type: e.type,
        rideKind: e.rideKind,
        rideId: e.rideId,
        kind: e.kind,
      })),
    };
  };

  it('rolls both open coasters in ascending rideId order deterministically', () => {
    const a = run(13, false);
    const b = run(13, false);
    const reversed = run(13, true);
    expect(a.broken1).toBe(true);
    expect(a.broken2).toBe(true);
    expect(a.events.map((e) => [e.rideKind, e.rideId])).toEqual([
      ['coaster', 1],
      ['coaster', 2],
    ]);
    expect(a).toEqual(b);
    expect(reversed).toEqual(a);
  });
});
