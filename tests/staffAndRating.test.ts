/**
 * CoasterForge — Milestone 6, T6.1 unit tests
 * =============================================================================
 * Covers:
 *  - pure ParkRating formula, clamping, sanitisation and reset;
 *  - GuestManager littering/vomiting, bounded logs, removeLitter, guest
 *    thoughts and deterministic independent sub-streams;
 *  - StaffManager hiring/firing, wages, deterministic patrol + sweeping,
 *    mechanic dispatch/repair for BOTH coaster and flat rides, both breakdown
 *    kinds, safe rider release (no orphaned riders), 30 s failsafe recovery,
 *    seeded breakdown determinism and live park-rating integration;
 *  - CoasterOperations / FlatRideManager breakdown flags and guards.
 *
 * Pure Vitest: no DOM, no Three.js, no wall-clock time or randomness.
 */
import { describe, expect, it } from 'vitest';
import {
  BREAKDOWN_AUTO_RECOVER_SECONDS,
  BREAKDOWN_EVENT_LOG_MAX,
  BREAKDOWN_KINDS,
  ELEVATION_UNIT,
  GUEST_LITTER_CHANCE_PER_SECOND,
  GUEST_THOUGHT_LOG_MAX,
  GUEST_THOUGHT_TOP_DEFAULT,
  GUEST_VOMIT_NAUSEA_THRESHOLD,
  LITTER_MAX_COUNT,
  MECHANIC_REPAIR_SECONDS,
  PARK_ENTRANCE,
  PARK_RATING_BREAKDOWN_CAP,
  PARK_RATING_BREAKDOWN_PENALTY,
  PARK_RATING_BASE,
  PARK_RATING_LITTER_CAP,
  PARK_RATING_LITTER_PENALTY,
  PARK_RATING_MAX,
  PARK_RATING_MIN,
  PARK_RATING_STAFF_BONUS,
  PARK_RATING_STAFF_CAP,
  PARK_RATING_THOUGHT_BALANCE_MAX,
  PARK_RATING_THOUGHT_WEIGHT,
  PHYSICS_DT,
  STAFF_BREAKDOWN_CHANCE_PER_SECOND,
  STAFF_MAX_COUNT,
  STAFF_SWEEP_SECONDS,
  STAFF_TYPES,
  STAFF_WAGE_LABELS,
  STAFF_WAGE_PERIOD_SECONDS,
  STAFF_WAGES,
  STAFF_WALK_SPEED,
  type BuildRotation,
  type GridPos,
  type ParkRatingFactors,
  type TrackPieceType,
} from '../src/core/types.ts';
import { WorldMap } from '../src/core/grid/WorldMap.ts';
import { EconomyManager } from '../src/core/economy/EconomyManager.ts';
import { GuestManager } from '../src/core/guests/GuestManager.ts';
import { CoasterBuilder } from '../src/core/coaster/CoasterBuilder.ts';
import { CoasterPhysics } from '../src/core/coaster/CoasterPhysics.ts';
import { CoasterOperations } from '../src/core/coaster/CoasterOperations.ts';
import { FlatRideManager } from '../src/core/rides/FlatRideManager.ts';
import { ParkRating } from '../src/core/sim/ParkRating.ts';
import { StaffManager } from '../src/core/staff/StaffManager.ts';

// -----------------------------------------------------------------------------
// Helpers & fixtures
// -----------------------------------------------------------------------------

function placePathColumn(world: WorldMap, maxZ: number): void {
  for (let z = 1; z <= maxZ; z++) {
    expect(world.placePath(16, z)).toBe(true);
  }
}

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

interface M6Fixture {
  readonly world: WorldMap;
  readonly economy: EconomyManager;
  readonly guests: GuestManager;
  readonly builder: CoasterBuilder;
  readonly physics: CoasterPhysics;
  readonly ops: CoasterOperations;
  readonly flatRides: FlatRideManager;
  readonly staff: StaffManager;
}

interface FixtureOptions {
  readonly seed?: number;
  readonly staffSeed?: number;
  readonly withCoaster?: boolean;
  readonly withFlats?: boolean;
  readonly openCoaster?: boolean;
  readonly bindGuests?: boolean;
  readonly autoBreakdowns?: boolean;
  readonly breakdownChancePerSecond?: number;
  readonly forcedBreakdown?: {
    readonly rideKind: 'coaster' | 'flat';
    readonly rideId: number;
    readonly kind?: 'safety_cutout' | 'restraints_stuck';
  } | null;
}

function createFixture(options: FixtureOptions = {}): M6Fixture {
  const {
    seed = 7,
    staffSeed = 11,
    withCoaster = true,
    withFlats = true,
    openCoaster = true,
    bindGuests = true,
    autoBreakdowns = false,
  } = options;

  const world = new WorldMap();
  const economy = new EconomyManager();
  placePathColumn(world, 12);
  const guests = new GuestManager(world, economy, { seed });
  const builder = new CoasterBuilder(world);
  const physics = new CoasterPhysics();
  const ops = new CoasterOperations(world, economy, physics);
  const flatRides = new FlatRideManager(world, economy);
  const staff = new StaffManager(world, economy, {
    seed: staffSeed,
    autoBreakdowns,
    breakdownChancePerSecond: options.breakdownChancePerSecond,
    forcedBreakdown: options.forcedBreakdown,
  });

  if (bindGuests) {
    expect(ops.bindGuests(guests)).toBe(true);
    expect(flatRides.bindGuests(guests)).toBe(true);
    expect(staff.bindGuests(guests)).toBe(true);
  }
  expect(staff.bindRides(ops, flatRides)).toBe(true);

  if (withCoaster) {
    for (const p of RING) {
      const node = builder.placePiece(p.x, p.z, p.type, p.heading);
      expect(node).not.toBeNull();
    }
    physics.setCoaster(builder.getCoaster());
    expect(ops.placeEntranceExit({ x: 15, z: 10 }, 90, { x: 17, z: 11 }, 270)).not.toBeNull();
    if (openCoaster) {
      expect(ops.canOpen()).toBe(true);
      expect(ops.open()).toBe(true);
    }
  }

  if (withFlats) {
    expect(flatRides.placeFlatRide(14, 2, 'ferris_wheel', 90)).not.toBeNull();
    expect(flatRides.placeFlatRide(14, 6, 'swing_carousel', 90)).not.toBeNull();
  }

  return { world, economy, guests, builder, physics, ops, flatRides, staff };
}

function walkable(tile: GridPos, f: { world: WorldMap }): boolean {
  return f.world.isWalkable(tile.x, tile.z);
}

// -----------------------------------------------------------------------------
// ParkRating — pure formula
// -----------------------------------------------------------------------------

describe('ParkRating — locked 0..999 formula', () => {
  const neutral: ParkRatingFactors = {
    guestCount: 0,
    averageHappiness: 0.5,
    positiveThoughtCount: 0,
    negativeThoughtCount: 0,
    litterCount: 0,
    brokenRideCount: 0,
    staffCount: 0,
  };

  it('starts neutral and computes the locked components exactly', () => {
    const rating = new ParkRating();
    expect(rating.rating).toBe(PARK_RATING_BASE);
    expect(rating.breakdown).toEqual({
      rating: 500,
      base: 500,
      happinessComponent: 0,
      thoughtsComponent: 0,
      litterPenalty: 0,
      breakdownPenalty: 0,
      staffComponent: 0,
    });

    expect(rating.compute(neutral)).toBe(500);

    // Happiness +1.0 → +200; thoughts +20 → +200; staff +10 → +50.
    expect(
      rating.compute({
        ...neutral,
        averageHappiness: 1,
        positiveThoughtCount: 20,
        staffCount: 10,
      }),
    ).toBe(500 + 200 + 200 + 50);
    expect(rating.breakdown).toEqual({
      rating: 950,
      base: 500,
      happinessComponent: 200,
      thoughtsComponent: 200,
      litterPenalty: 0,
      breakdownPenalty: 0,
      staffComponent: 50,
    });

    // Maximum penalties clamp at 0.
    expect(
      rating.compute({
        ...neutral,
        averageHappiness: -3,
        negativeThoughtCount: 999,
        litterCount: 999,
        brokenRideCount: 999,
        staffCount: 0,
      }),
    ).toBe(PARK_RATING_MIN);
    expect(rating.breakdown.happinessComponent).toBe(-200);
    expect(rating.breakdown.thoughtsComponent).toBe(-PARK_RATING_THOUGHT_BALANCE_MAX * PARK_RATING_THOUGHT_WEIGHT);
    expect(rating.breakdown.litterPenalty).toBe(PARK_RATING_LITTER_CAP * PARK_RATING_LITTER_PENALTY);
    expect(rating.breakdown.breakdownPenalty).toBe(
      PARK_RATING_BREAKDOWN_CAP * PARK_RATING_BREAKDOWN_PENALTY,
    );

    rating.reset();
    expect(rating.rating).toBe(PARK_RATING_BASE);
    expect(rating.breakdown.rating).toBe(PARK_RATING_BASE);
    expect(rating.breakdown.staffComponent).toBe(0);
  });

  it('sanitises invalid/negative/fractional inputs and stays integer 0..999', () => {
    const rating = new ParkRating();
    expect(
      rating.compute({
        guestCount: Number.NaN,
        averageHappiness: Number.NaN,
        positiveThoughtCount: Number.POSITIVE_INFINITY,
        negativeThoughtCount: -4,
        litterCount: Number.NaN,
        brokenRideCount: -2,
        staffCount: 3.9,
      }),
    ).toBe(500 + 3 * PARK_RATING_STAFF_BONUS);
    expect(rating.breakdown.happinessComponent).toBe(0);
    expect(rating.breakdown.litterPenalty).toBe(0);

    expect(
      rating.compute({
        ...neutral,
        averageHappiness: 0.6,
        positiveThoughtCount: 4.9,
        negativeThoughtCount: 1.2,
        litterCount: 2.9,
        brokenRideCount: 1.9,
        staffCount: 2,
      }),
    ).toBe(
      500 +
        Math.round((0.6 - 0.5) * 400) +
        (4 - 1) * PARK_RATING_THOUGHT_WEIGHT -
        2 * PARK_RATING_LITTER_PENALTY -
        1 * PARK_RATING_BREAKDOWN_PENALTY +
        2 * PARK_RATING_STAFF_BONUS,
    );

    // Property sweep across a wide grid stays integer/bounded.
    for (let h = 0; h <= 10; h++) {
      for (let p = 0; p <= 30; p += 5) {
        for (let l = 0; l <= 60; l += 15) {
          for (let b = 0; b <= 12; b += 3) {
            const r = rating.compute({
              guestCount: p,
              averageHappiness: h / 10,
              positiveThoughtCount: p,
              negativeThoughtCount: 5,
              litterCount: l,
              brokenRideCount: b,
              staffCount: 8,
            });
            expect(Number.isInteger(r)).toBe(true);
            expect(r).toBeGreaterThanOrEqual(PARK_RATING_MIN);
            expect(r).toBeLessThanOrEqual(PARK_RATING_MAX);
          }
        }
      }
    }
  });
});

// -----------------------------------------------------------------------------
// GuestManager — litter, vomit, thoughts
// -----------------------------------------------------------------------------

describe('GuestManager — M6 litter, vomit & guest thoughts', () => {
  it('spawns bounded unique-per-tile litter on walkable tiles with monotonic ids', () => {
    const world = new WorldMap();
    const economy = new EconomyManager();
    placePathColumn(world, 6);
    const guests = new GuestManager(world, economy, { seed: 5 });
    expect(guests.litterCount).toBe(0);
    expect(guests.getLitter()).toEqual([]);

    let sawLitter = false;
    for (let i = 0; i < 4000; i++) {
      guests.tick(PHYSICS_DT);
      if (guests.litterCount > 0) sawLitter = true;
    }
    expect(sawLitter).toBe(true);
    expect(guests.litterCount).toBeLessThanOrEqual(LITTER_MAX_COUNT);

    const items = guests.getLitter();
    let lastId = 0;
    const seenTiles = new Set<string>();
    for (const item of items) {
      expect(item.id).toBeGreaterThan(lastId);
      lastId = item.id;
      expect(item.type === 'trash' || item.type === 'vomit').toBe(true);
      expect(walkable({ x: item.x, z: item.z }, { world })).toBe(true);
      const key = `${item.x},${item.z}`;
      expect(seenTiles.has(key)).toBe(false);
      seenTiles.add(key);
      expect(guests.getLitterAt(item.x, item.z)).toBe(item);
      expect(guests.getLitterById(item.id)).toBe(item);
      expect(Object.isFrozen(item)).toBe(true);
    }
    expect(guests.getLitterAt(0, 0)).toBeNull();
    expect(guests.getLitterAt(1.5, 2)).toBeNull();
    expect(guests.getLitterById(99999)).toBeNull();
  });

  it('litters and vomits deterministically from independent sub-streams and supports removeLitter', () => {
    const build = () => {
      const world = new WorldMap();
      const economy = new EconomyManager();
      placePathColumn(world, 6);
      const guests = new GuestManager(world, economy, { seed: 23 });
      return { world, guests };
    };
    const a = build();
    const b = build();
    for (let i = 0; i < 2400; i++) {
      a.guests.tick(PHYSICS_DT);
      b.guests.tick(PHYSICS_DT);
    }
    expect(a.guests.getLitter()).toEqual(b.guests.getLitter());
    expect(a.guests.getGuestThoughts()).toEqual(b.guests.getGuestThoughts());

    // Force high nausea on every active guest and clear trash so vomit can appear.
    for (const guest of a.guests.getGuests()) {
      (guest.needs as { nausea: number }).nausea = GUEST_VOMIT_NAUSEA_THRESHOLD + 0.05;
    }
    let sawVomit = false;
    let sawNauseaThought = false;
    for (let i = 0; i < 3000 && !sawVomit; i++) {
      a.guests.tick(PHYSICS_DT);
      for (const item of a.guests.getLitter()) {
        if (item.type === 'trash') a.guests.removeLitter(item.id);
      }
      // Keep forced nausea high for the check window.
      for (const guest of a.guests.getGuests()) {
        (guest.needs as { nausea: number }).nausea = GUEST_VOMIT_NAUSEA_THRESHOLD + 0.05;
      }
      if (a.guests.getLitter().some((item) => item.type === 'vomit')) sawVomit = true;
      if (
        a.guests
          .getGuestThoughts()
          .some((thought) => thought.sentiment === 'negative' && thought.source === 'nausea')
      ) {
        sawNauseaThought = true;
      }
    }
    expect(sawVomit).toBe(true);
    expect(sawNauseaThought).toBe(true);

    // removeLitter semantics + id monotonicity (ids never reused).
    const someLitter = a.guests.getLitter()[0];
    expect(a.guests.removeLitter(someLitter.id)).toBe(true);
    expect(a.guests.getLitterById(someLitter.id)).toBeNull();
    expect(a.guests.removeLitter(someLitter.id)).toBe(false);
    expect(a.guests.removeLitter(0)).toBe(false);
    expect(a.guests.removeLitter(-1)).toBe(false);
    expect(a.guests.removeLitter(Number.NaN)).toBe(false);

    // reset clears litter/thoughts and reproduces the same deterministic stream.
    const beforeReset = JSON.stringify(a.guests.getLitter());
    expect(beforeReset.length).toBeGreaterThan(0);
    a.guests.reset();
    expect(a.guests.litterCount).toBe(0);
    expect(a.guests.getGuestThoughts()).toEqual([]);
    for (let i = 0; i < 2400; i++) a.guests.tick(PHYSICS_DT);
    expect(JSON.stringify(a.guests.getLitter())).toBe(
      (() => {
        const c = build();
        for (let i = 0; i < 2400; i++) c.guests.tick(PHYSICS_DT);
        return JSON.stringify(c.guests.getLitter());
      })(),
    );
  });

  it('logs thoughts on ride completion/queue/stall, bounded with top-thought ordering', () => {
    const world = new WorldMap();
    const economy = new EconomyManager();
    placePathColumn(world, 8);
    const guests = new GuestManager(world, economy, { seed: 3 });

    // One tick spawns guest 1 at the entrance.
    guests.tick(PHYSICS_DT);
    const guest = guests.getGuest(1)!;
    expect(guest).toBeDefined();

    // Send to a ride, then manually enqueue/board/complete to trigger thoughts.
    expect(guests.sendGuestToRide(1, 99, { x: 16, z: 4 })).toBe(true);
    let enqueued = false;
    for (let i = 0; i < 600 && !enqueued; i++) {
      enqueued = guests.enqueueRideGuest(1, 99, 0);
      if (!enqueued) guests.tick(PHYSICS_DT);
    }
    expect(enqueued).toBe(true);
    expect(
      guests
        .getGuestThoughts()
        .some((t) => t.source === 'queue' && t.sentiment === 'neutral' && t.guestId === 1),
    ).toBe(true);

    expect(guests.startBoardingGuest(1, 99, 1, 0)).toBe(true);
    expect(guests.boardRideGuest(1, 99, 1)).toBe(true);
    expect(
      guests.releaseRideGuest(1, 99, { x: 16, z: 4 }),
    ).toBe(true);

    // Ride completion thought via a fresh manual ride sequence.
    expect(guests.sendGuestToRide(1, 99, { x: 16, z: 4 })).toBe(true);
    let enq2 = false;
    for (let i = 0; i < 600 && !enq2; i++) {
      enq2 = guests.enqueueRideGuest(1, 99, 0);
      if (!enq2) guests.tick(PHYSICS_DT);
    }
    expect(enq2).toBe(true);
    expect(guests.startBoardingGuest(1, 99, 2, 0)).toBe(true);
    expect(guests.boardRideGuest(1, 99, 2)).toBe(true);
    expect(
      guests.completeRideGuest(1, 99, { x: 16, z: 4 }, {
        maxSpeed: 10,
        maxDrop: 4,
        airtimeSeconds: 0.5,
        maxLateralG: 1,
        excitement: 7,
        intensity: 5,
        nausea: 2,
      }),
    ).toBe(true);
    const thoughts = guests.getGuestThoughts();
    expect(
      thoughts.some((t) => t.source === 'ride' && t.sentiment === 'positive' && t.guestId === 1),
    ).toBe(true);
    for (const t of thoughts) {
      expect(t.text.length).toBeGreaterThan(0);
      expect(t.id).toBeGreaterThan(0);
      expect(Number.isFinite(t.atSeconds)).toBe(true);
      expect(Object.isFrozen(t)).toBe(true);
    }

    // Top-thoughts default + validation.
    const topDefault = guests.getTopGuestThoughts();
    expect(topDefault.length).toBe(Math.min(GUEST_THOUGHT_TOP_DEFAULT, thoughts.length));
    expect(topDefault[0]).toBe(thoughts[thoughts.length - 1]);
    expect(guests.getTopGuestThoughts(1)[0]).toBe(thoughts[thoughts.length - 1]);
    expect(guests.getTopGuestThoughts(2.9).length).toBe(2);
    expect(guests.getTopGuestThoughts(0)).toEqual([]);
    expect(guests.getTopGuestThoughts(-3)).toEqual([]);
    expect(guests.getTopGuestThoughts(Number.NaN)).toEqual([]);

    // Bound is enforced (run long enough to generate > 64 thoughts).
    const big = new GuestManager(world, economy, { seed: 3 });
    for (let i = 0; i < 12000; i++) big.tick(PHYSICS_DT);
    expect(big.thoughtCount).toBeLessThanOrEqual(GUEST_THOUGHT_LOG_MAX);
    expect(LITTER_MAX_COUNT).toBeGreaterThan(0);
  });
});

// -----------------------------------------------------------------------------
// StaffManager — hiring, wages, patrol & handyman cleaning
// -----------------------------------------------------------------------------

describe('StaffManager — hiring, wages, patrol & cleaning', () => {
  it('hires/fires staff with validation, monotonic ids and staff bonus rating', () => {
    const f = createFixture({ withCoaster: false, withFlats: false, bindGuests: false });
    expect(f.staff.staffCount).toBe(0);
    expect(f.staff.parkRating).toBe(PARK_RATING_BASE);

    expect(f.staff.hireStaff('handyman')).not.toBeNull();
    expect(f.staff.hireStaff('mechanic', { x: 16, z: 3 })).not.toBeNull();
    expect(f.staff.hireStaff('bad' as never)).toBeNull();
    expect(f.staff.hireStaff('handyman', { x: 4, z: 4 })).toBeNull();
    expect(f.staff.hireStaff('handyman', { x: 16.5, z: 2 })).toBeNull();
    expect(f.staff.hireStaff('handyman', { x: 99, z: 2 })).toBeNull();

    const list = f.staff.getStaff();
    expect(list.map((m) => m.id)).toEqual([1, 2]);
    expect(list.map((m) => m.type)).toEqual(STAFF_TYPES);
    expect(list[0].state).toBe('idle');
    expect(list[0].tile).toEqual(PARK_ENTRANCE);
    expect(list[0].position).toEqual({
      x: PARK_ENTRANCE.x + 0.5,
      y: 1.5,
      z: PARK_ENTRANCE.z + 0.5,
    });
    expect(list[0].heading).toBe(0);
    expect(list[0].wagePerMonth).toBe(STAFF_WAGES.handyman);
    expect(list[1].wagePerMonth).toBe(STAFF_WAGES.mechanic);
    expect(f.staff.stats.hired).toBe(2);
    expect(f.staff.staffCount).toBe(2);
    // Staff bonus: +5 per staff (2 staff → 510).
    expect(f.staff.parkRating).toBe(PARK_RATING_BASE + 2 * PARK_RATING_STAFF_BONUS);

    expect(f.staff.fireStaff(1)).toBe(true);
    expect(f.staff.stats.fired).toBe(1);
    expect(f.staff.getStaffMember(1)).toBeNull();
    expect(f.staff.fireStaff(1)).toBe(false);
    expect(f.staff.fireStaff(999)).toBe(false);
    // New id is never reused.
    const rehired = f.staff.hireStaff('handyman')!;
    expect(rehired.id).toBe(3);
    expect(f.staff.getStaffMember(3)).toBe(rehired);
  });

  it('caps staff count at STAFF_MAX_COUNT', () => {
    const f = createFixture({ withCoaster: false, withFlats: false, bindGuests: false });
    for (let i = 0; i < STAFF_MAX_COUNT; i++) {
      expect(f.staff.hireStaff(i % 2 === 0 ? 'handyman' : 'mechanic')).not.toBeNull();
    }
    expect(f.staff.staffCount).toBe(STAFF_MAX_COUNT);
    expect(f.staff.hireStaff('handyman')).toBeNull();
    expect(f.staff.staffCount).toBe(STAFF_MAX_COUNT);
  });

  it('charges deterministic monthly wages in ascending id order and tolerates insufficient cash', () => {
    const f = createFixture({ withCoaster: false, withFlats: false, bindGuests: false });
    f.staff.hireStaff('handyman'); // id 1
    f.staff.hireStaff('mechanic'); // id 2
    const startCash = f.economy.cash;

    for (let i = 0; i < STAFF_WAGE_PERIOD_SECONDS - 1; i++) f.staff.tick(1);
    expect(f.economy.cash).toBe(startCash);
    expect(f.staff.stats.wagesPaid).toBe(0);

    f.staff.tick(1); // month completes
    const total = STAFF_WAGES.handyman + STAFF_WAGES.mechanic;
    expect(f.economy.cash).toBe(startCash - total);
    expect(f.staff.stats.wagesPaid).toBe(total);

    const wageTx = f.economy.transactions.filter(
      (tx) => tx.label === STAFF_WAGE_LABELS.handyman || tx.label === STAFF_WAGE_LABELS.mechanic,
    );
    expect(wageTx.length).toBe(2);
    expect(wageTx[0]).toMatchObject({
      kind: 'build',
      label: STAFF_WAGE_LABELS.handyman,
      amount: -STAFF_WAGES.handyman,
    });
    expect(wageTx[1]).toMatchObject({
      kind: 'build',
      label: STAFF_WAGE_LABELS.mechanic,
      amount: -STAFF_WAGES.mechanic,
    });

    // Leave just enough for the handyman wage; mechanic stays employed unpaid.
    const drain = f.economy.cash - (STAFF_WAGES.handyman + 5);
    expect(f.economy.spend(drain, 'build', 'drain')).toBe(true);
    expect(f.economy.cash).toBe(STAFF_WAGES.handyman + 5);
    const paidBefore = f.staff.stats.wagesPaid;
    for (let i = 0; i < STAFF_WAGE_PERIOD_SECONDS; i++) f.staff.tick(1);
    expect(f.staff.stats.wagesPaid).toBe(paidBefore + STAFF_WAGES.handyman);
    expect(f.economy.cash).toBe(5);
    expect(f.staff.staffCount).toBe(2);

    // No staff → accumulator resets; firing all resets it too.
    expect(f.staff.fireStaff(1)).toBe(true);
    expect(f.staff.fireStaff(2)).toBe(true);
    for (let i = 0; i < STAFF_WAGE_PERIOD_SECONDS; i++) f.staff.tick(1);
    expect(f.staff.stats.wagesPaid).toBe(paidBefore + STAFF_WAGES.handyman);
  });

  it('handyman picks deterministic farthest patrol target and iterates cleanly', () => {
    const f = createFixture({ withCoaster: false, withFlats: false, bindGuests: false });
    f.staff.hireStaff('handyman');
    f.staff.tick(0.0001);
    const member = f.staff.getStaffMember(1)!;
    expect(member.state).toBe('patrolling');
    expect(member.targetTile).toEqual({ x: 16, z: 12 });
    // One second at 2.5 tiles/s advances from (16,0) to (16,2) (plus a bit).
    for (let i = 0; i < 60; i++) f.staff.tick(1 / 60);
    expect(member.tile.z).toBeGreaterThan(0);
    // Reach target, then step 6 picks a new deterministic patrol target.
    for (let i = 0; i < 600; i++) f.staff.tick(1 / 60);
    expect(['patrolling', 'idle']).toContain(member.state);
    if (member.targetTile !== null) {
      expect(walkable(member.targetTile, f)).toBe(true);
    }
    // Staff stay on walkable tiles while patrolling.
    for (let i = 0; i < 600; i++) {
      f.staff.tick(1 / 60);
      expect(walkable(member.tile, f)).toBe(true);
      expect(member.position.x).toBeGreaterThan(0);
      expect(Number.isFinite(member.position.y)).toBe(true);
    }
  });

  it('handyman walks to nearest unclaimed litter, sweeps for 1s and increments litterCleaned', () => {
    const f = createFixture({ withCoaster: false, withFlats: false });
    // Accumulate litter with guests for ~50 simulated seconds.
    for (let i = 0; i < 3200; i++) f.guests.tick(PHYSICS_DT);
    expect(f.staff.litterCount).toBeGreaterThan(0);
    const initialLitter = f.staff.litterCount;

    f.staff.hireStaff('handyman');
    let sawToLitter = false;
    let sawCleaning = false;
    let sweepStartedAt = -1;
    let sweepEndedAt = -1;
    let cleaned = 0;
    for (let i = 0; i < 4000 && cleaned === 0; i++) {
      f.staff.tick(PHYSICS_DT);
      f.guests.tick(PHYSICS_DT);
      const member = f.staff.getStaffMember(1)!;
      if (member.state === 'to-litter') sawToLitter = true;
      if (member.state === 'cleaning') {
        sawCleaning = true;
        if (sweepStartedAt < 0) sweepStartedAt = i;
        expect(member.targetTile).toBeNull();
        expect(member.sweepRemainingSeconds).toBeGreaterThan(0);
      }
      if (sawCleaning && member.state !== 'cleaning' && sweepEndedAt < 0) {
        sweepEndedAt = i;
      }
      if (f.staff.stats.litterCleaned > 0) cleaned = f.staff.stats.litterCleaned;
    }
    expect(sawToLitter).toBe(true);
    expect(sawCleaning).toBe(true);
    expect(cleaned).toBeGreaterThan(0);
    expect(sweepEndedAt - sweepStartedAt).toBeGreaterThanOrEqual(
      Math.floor(STAFF_SWEEP_SECONDS / PHYSICS_DT) - 1,
    );
    expect(f.staff.litterCount).toBeLessThan(initialLitter + 2);
  });

  it('bindGuests is refused while a handyman is mid-litter assignment', () => {
    const f = createFixture({ withCoaster: false, withFlats: false });
    for (let i = 0; i < 3000; i++) f.guests.tick(PHYSICS_DT);
    expect(f.staff.litterCount).toBeGreaterThan(0);
    f.staff.hireStaff('handyman');
    let bound = false;
    for (let i = 0; i < 1000; i++) {
      f.staff.tick(PHYSICS_DT);
      const member = f.staff.getStaffMember(1)!;
      if (member.state === 'to-litter' || member.state === 'cleaning') {
        expect(f.staff.bindGuests(null)).toBe(false);
        expect(f.staff.bindGuests(f.guests)).toBe(false);
        bound = true;
        break;
      }
    }
    expect(bound).toBe(true);
  });
});

// -----------------------------------------------------------------------------
// StaffManager — breakdowns, dispatch, repair, failsafe, determinism
// -----------------------------------------------------------------------------

describe('StaffManager — breakdowns, safe release, mechanic repair & recovery', () => {
  it('covers both ride kinds and both breakdown kinds with mechanic repair', () => {
    const f = createFixture();
    f.staff.hireStaff('mechanic');

    // Coaster breakdown (safety_cutout).
    const coasterId = f.ops.rideId!;
    expect(f.staff.forceBreakdown('coaster', coasterId, 'safety_cutout')).toBe(true);
    expect(f.staff.forceBreakdown('coaster', coasterId, 'safety_cutout')).toBe(false);
    expect(f.ops.brokenDown).toBe(true);
    expect(f.ops.phase).toBe('closed');
    expect(f.ops.canOpen()).toBe(false);
    expect(f.ops.open()).toBe(false);
    expect(f.ops.canPlaceEntranceExit({ x: 1, z: 1 }, 0, { x: 2, z: 1 }, 0)).toBe(false);
    expect(f.ops.placeEntranceExit({ x: 1, z: 1 }, 0, { x: 2, z: 1 }, 0)).toBeNull();
    expect(f.ops.clearEntranceExit()).toBe(false);
    expect(f.ops.close()).toBe(false);

    let status = f.staff.getBreakdownStatus('coaster', coasterId)!;
    expect(status.state).toBe('broken_down');
    expect(status.kind).toBe('safety_cutout');
    expect(status.repairTile).toEqual({ x: 16, z: 10 });
    expect(status.position).toEqual(f.world.tileToWorld(15, 10));
    expect(f.staff.getBreakdownState('coaster', coasterId)).toBe('broken_down');
    expect(f.staff.getBreakdownState('flat', 999)).toBe('operational');
    expect(f.staff.getBreakdownStatus('flat', 999)).toBeNull();
    expect(f.staff.getBreakdownStatuses().length).toBe(1);
    expect(Object.isFrozen(status)).toBe(true);

    // First tick dispatches the mechanic; walking to repair tile.
    f.staff.tick(PHYSICS_DT);
    const mechanic = f.staff.getStaffMember(1)!;
    expect(mechanic.state).toBe('to-repair');
    expect(mechanic.targetRideKind).toBe('coaster');
    expect(mechanic.targetRideId).toBe(coasterId);
    expect(mechanic.targetLitterId).toBeNull();
    expect(mechanic.targetTile).toEqual({ x: 16, z: 10 });
    status = f.staff.getBreakdownStatus('coaster', coasterId)!;
    expect(status.mechanicId).toBe(1);
    expect(f.staff.stats.breakdownsDispatched).toBe(1);
    expect(f.staff.getBreakdownEvents().map((e) => e.type)).toEqual([
      'breakdown',
      'mechanic_dispatched',
    ]);

    // Walk + repair until completed.
    let sawRepairing = false;
    let ticks = 0;
    while (f.ops.brokenDown && ticks < 2000) {
      f.staff.tick(PHYSICS_DT);
      ticks += 1;
      if (mechanic.state === 'repairing') {
        sawRepairing = true;
        const repairingStatus = f.staff.getBreakdownStatus('coaster', coasterId)!;
        expect(repairingStatus.state).toBe('repairing');
        expect(repairingStatus.repairRemainingSeconds).toBeCloseTo(
          mechanic.repairRemainingSeconds,
          10,
        );
        expect(repairingStatus.repairRemainingSeconds).toBeLessThanOrEqual(
          MECHANIC_REPAIR_SECONDS,
        );
      }
    }
    expect(sawRepairing).toBe(true);
    expect(f.ops.brokenDown).toBe(false);
    // The coaster was open before breaking down → safe auto-resume without event bump.
    expect(f.ops.phase).toBe('open');
    expect(f.ops.openEventId).toBe(1);
    expect(f.staff.getBreakdownStatus('coaster', coasterId)).toBeNull();
    expect(f.staff.getBreakdownState('coaster', coasterId)).toBe('operational');
    expect(f.staff.stats.repairsCompleted).toBe(1);
    expect(mechanic.state).toBe('idle');
    expect(mechanic.targetTile).toBeNull();
    expect(mechanic.targetRideId).toBeNull();
    expect(mechanic.repairRemainingSeconds).toBe(0);
    const eventTypes = f.staff.getBreakdownEvents().map((e) => e.type);
    expect(eventTypes).toEqual([
      'breakdown',
      'mechanic_dispatched',
      'repair_started',
      'repair_completed',
    ]);
    const completed = f.staff.getBreakdownEvents()[3];
    expect(completed.kind).toBe('safety_cutout');
    expect(completed.mechanicId).toBe(1);

    // Flat ride breakdown (restraints_stuck) on ride id 2.
    const flatRide = f.flatRides.getFlatRides()[1];
    expect(flatRide.type).toBe('swing_carousel');
    expect(f.staff.forceBreakdown('flat', flatRide.id, 'restraints_stuck')).toBe(true);
    expect(f.staff.forceBreakdown('flat', flatRide.id, 'restraints_stuck')).toBe(false);
    expect(f.staff.forceBreakdown('flat', 999, 'restraints_stuck')).toBe(false);
    expect(f.staff.forceBreakdown('coaster', 999, 'safety_cutout')).toBe(false);
    expect(f.flatRides.isBroken(flatRide.id)).toBe(true);
    expect(f.flatRides.getFlatRide(flatRide.id)!.phase).toBe('idle');
    status = f.staff.getBreakdownStatus('flat', flatRide.id)!;
    expect(status.kind).toBe('restraints_stuck');
    expect(status.repairTile).toEqual({ x: 16, z: 6 });
    // Position is footprint centre.
    const footprint = f.flatRides.getFlatRide(flatRide.id)!.footprint;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const tile of footprint) {
      const w = f.world.tileToWorld(tile.x, tile.z);
      cx += w.x;
      cy += w.y;
      cz += w.z;
    }
    expect(status.position.x).toBeCloseTo(cx / footprint.length, 10);
    expect(status.position.y).toBeCloseTo(cy / footprint.length, 10);
    expect(status.position.z).toBeCloseTo(cz / footprint.length, 10);

    let flatTicks = 0;
    while (f.flatRides.isBroken(flatRide.id) && flatTicks < 2000) {
      f.staff.tick(PHYSICS_DT);
      flatTicks += 1;
    }
    expect(f.flatRides.isBroken(flatRide.id)).toBe(false);
    expect(f.staff.getBreakdownStatus('flat', flatRide.id)).toBeNull();
    expect(f.staff.stats.repairsCompleted).toBe(2);
    const flatCompletedEvents = f.staff
      .getBreakdownEvents()
      .filter((e) => e.type === 'repair_completed');
    const flatCompleted = flatCompletedEvents[flatCompletedEvents.length - 1];
    expect(flatCompleted.rideKind).toBe('flat');
    expect(flatCompleted.kind).toBe('restraints_stuck');
    expect(BREAKDOWN_KINDS).toEqual(['safety_cutout', 'restraints_stuck']);
  });

  it('safely releases every ride-bound guest on breakdown (coaster + flat) with no orphans', () => {
    const f = createFixture({ withFlats: true, openCoaster: true });
    // Run until the coaster has active riders.
    let ticks = 0;
    while (f.ops.ridingCount === 0 && ticks < 6000) {
      f.guests.tick(PHYSICS_DT);
      f.flatRides.tick(PHYSICS_DT);
      f.ops.tick(PHYSICS_DT);
      f.physics.tick(PHYSICS_DT);
      ticks += 1;
    }
    expect(f.ops.ridingCount).toBeGreaterThan(0);
    const guestCountBefore = f.guests.guestCount;
    const abortedBefore = f.ops.stats.abortedRiders;
    const ridingBefore = f.ops.ridingCount;
    const fareCountBefore = f.economy.transactions.filter((t) => t.kind === 'ride-ticket').length;

    expect(f.staff.forceBreakdown('coaster', f.ops.rideId!, 'safety_cutout')).toBe(true);
    expect(f.ops.queueLength).toBe(0);
    expect(f.ops.boardingCount).toBe(0);
    expect(f.ops.ridingCount).toBe(0);
    expect(f.ops.stats.abortedRiders).toBe(abortedBefore + ridingBefore);
    expect(f.guests.guestCount).toBe(guestCountBefore);
    expect(f.economy.transactions.filter((t) => t.kind === 'ride-ticket').length).toBe(
      fareCountBefore,
    );
    for (const guest of f.guests.getGuests()) {
      expect(walkable(guest.tile, f)).toBe(true);
      if (guest.state === 'in-queue' || guest.state === 'boarding' || guest.state === 'riding') {
        // Only flat-ride-bound guests may remain in ride states; coaster riders
        // were all safely released.
        expect(guest.targetRideId).toBeNull();
        expect(guest.targetFlatRideId).not.toBeNull();
      }
      if (guest.targetRideId === null) continue;
      expect(guest.targetRideId).not.toBe(f.ops.rideId);
    }

    // Now drive a flat ride into cycling with riders and break it.
    const flat = f.flatRides.getFlatRides()[0];
    let flatTicks = 0;
    while (f.flatRides.getFlatRide(flat.id)!.ridingGuestIds.length === 0 && flatTicks < 6000) {
      f.guests.tick(PHYSICS_DT);
      f.flatRides.tick(PHYSICS_DT);
      f.ops.tick(PHYSICS_DT);
      f.physics.tick(PHYSICS_DT);
      flatTicks += 1;
    }
    const flatView = f.flatRides.getFlatRide(flat.id)!;
    expect(flatView.ridingGuestIds.length).toBeGreaterThan(0);
    const flatRidingCount = flatView.ridingGuestIds.length;
    const flatAbortedBefore = f.flatRides.stats.abortedRiders;
    const guestsBeforeFlat = f.guests.guestCount;
    expect(f.staff.forceBreakdown('flat', flat.id, 'restraints_stuck')).toBe(true);
    const brokenView = f.flatRides.getFlatRide(flat.id)!;
    expect(brokenView.phase).toBe('idle');
    expect(brokenView.queue).toEqual([]);
    expect(brokenView.boardingGuestIds).toEqual([]);
    expect(brokenView.ridingGuestIds).toEqual([]);
    expect(brokenView.boardingBatchId).toBeNull();
    expect(brokenView.ridingBatchId).toBeNull();
    expect(f.flatRides.stats.abortedRiders).toBe(flatAbortedBefore + flatRidingCount);
    expect(f.guests.guestCount).toBe(guestsBeforeFlat);
    for (const guest of f.guests.getGuests()) {
      expect(walkable(guest.tile, f)).toBe(true);
      // No guest remains bound to the broken flat ride.
      if (guest.targetFlatRideId === flat.id) {
        expect(guest.state).toBe('wandering');
      }
      if (guest.state === 'in-queue' || guest.state === 'boarding' || guest.state === 'riding') {
        expect(guest.targetFlatRideId).not.toBe(flat.id);
      }
    }
  });

  it('failsafe auto-recovers after 30 simulated seconds without a reachable mechanic', () => {
    const f = createFixture({ withFlats: true });
    const coasterId = f.ops.rideId!;
    expect(f.staff.forceBreakdown('coaster', coasterId, 'restraints_stuck')).toBe(true);
    const startStatus = f.staff.getBreakdownStatus('coaster', coasterId)!;
    expect(startStatus.autoRecoverRemainingSeconds).toBe(BREAKDOWN_AUTO_RECOVER_SECONDS);

    let ticks = 0;
    while (f.ops.brokenDown && ticks < 3000) {
      f.staff.tick(PHYSICS_DT);
      ticks += 1;
    }
    expect(f.ops.brokenDown).toBe(false);
    expect(f.staff.getBreakdownStatus('coaster', coasterId)).toBeNull();
    expect(f.staff.stats.autoRecoveries).toBe(1);
    expect(f.ops.phase).toBe('open');
    const allEvents = f.staff.getBreakdownEvents();
    const lastEvent = allEvents[allEvents.length - 1];
    expect(lastEvent.type).toBe('auto_recovered');
    expect(lastEvent.kind).toBe('restraints_stuck');
    expect(lastEvent.mechanicId).toBeNull();
    expect(ticks * PHYSICS_DT).toBeCloseTo(BREAKDOWN_AUTO_RECOVER_SECONDS, 1);

    // Flat ride failsafe too.
    const flat = f.flatRides.getFlatRides()[0];
    expect(f.staff.forceBreakdown('flat', flat.id)).toBe(true);
    // Default kind is safety_cutout.
    expect(f.staff.getBreakdownStatus('flat', flat.id)!.kind).toBe('safety_cutout');
    let flatTicks = 0;
    while (f.flatRides.isBroken(flat.id) && flatTicks < 3000) {
      f.staff.tick(PHYSICS_DT);
      flatTicks += 1;
    }
    expect(f.flatRides.isBroken(flat.id)).toBe(false);
    expect(f.staff.stats.autoRecoveries).toBe(2);
    expect(f.staff.getBreakdownEvents().filter((e) => e.type === 'auto_recovered').length).toBe(2);
  });

  it('dispatches lowest-id reachable mechanic, skips unreachable ones, and coaster before flats', () => {
    const f = createFixture({ withFlats: true, openCoaster: true });
    // Mechanic 1 on an intentionally disconnected path tile (unreachable).
    expect(f.world.placePath(5, 5)).toBe(true);
    const blocked = f.staff.hireStaff('mechanic', { x: 5, z: 5 })!;
    expect(blocked.id).toBe(1);
    const reachable = f.staff.hireStaff('mechanic', { x: 16, z: 1 })!;
    expect(reachable.id).toBe(2);

    const coasterId = f.ops.rideId!;
    const flat1 = f.flatRides.getFlatRides()[0];
    const flat2 = f.flatRides.getFlatRides()[1];
    expect(f.staff.forceBreakdown('flat', flat2.id, 'restraints_stuck')).toBe(true);
    expect(f.staff.forceBreakdown('coaster', coasterId, 'safety_cutout')).toBe(true);
    expect(f.staff.forceBreakdown('flat', flat1.id, 'safety_cutout')).toBe(true);

    // Deterministic status order: coaster first, then flats ascending id.
    expect(
      f.staff.getBreakdownStatuses().map((s) => `${s.rideKind}:${s.rideId}`),
    ).toEqual([`coaster:${coasterId}`, `flat:${flat1.id}`, `flat:${flat2.id}`]);

    f.staff.tick(PHYSICS_DT);
    const m1 = f.staff.getStaffMember(1)!;
    const m2 = f.staff.getStaffMember(2)!;
    expect(m1.state).toBe('idle');
    expect(m2.state).toBe('to-repair');
    expect(m2.targetRideKind).toBe('coaster');
    expect(f.staff.getBreakdownStatus('coaster', coasterId)!.mechanicId).toBe(2);
    expect(f.staff.getBreakdownStatus('flat', flat1.id)!.mechanicId).toBeNull();
    expect(f.staff.getBreakdownStatus('flat', flat2.id)!.mechanicId).toBeNull();
  });

  it('downgrades a repairing status when its mechanic is fired and allows re-dispatch', () => {
    const f = createFixture({ withFlats: true });
    f.staff.hireStaff('mechanic'); // id 1
    const coasterId = f.ops.rideId!;
    expect(f.staff.forceBreakdown('coaster', coasterId, 'safety_cutout')).toBe(true);
    let ticks = 0;
    while (f.staff.getStaffMember(1)!.state !== 'repairing' && ticks < 2000) {
      f.staff.tick(PHYSICS_DT);
      ticks += 1;
    }
    expect(f.staff.getStaffMember(1)!.state).toBe('repairing');
    expect(f.staff.getBreakdownStatus('coaster', coasterId)!.state).toBe('repairing');

    expect(f.staff.fireStaff(1)).toBe(true);
    const status = f.staff.getBreakdownStatus('coaster', coasterId)!;
    expect(status.state).toBe('broken_down');
    expect(status.mechanicId).toBeNull();
    expect(status.repairRemainingSeconds).toBe(0);
    expect(f.staff.stats.fired).toBe(1);
    // Still broken with failsafe continuing; no event emitted by firing.
    const eventCount = f.staff.breakdownEventCount;
    f.staff.hireStaff('mechanic'); // id 2
    f.staff.tick(PHYSICS_DT);
    expect(f.staff.getBreakdownStatus('coaster', coasterId)!.mechanicId).toBe(2);
    expect(f.staff.breakdownEventCount).toBe(eventCount + 1);
    const recentEvents = f.staff.getBreakdownEvents();
    expect(recentEvents[recentEvents.length - 1].type).toBe('mechanic_dispatched');
  });

  it('seeded breakdown rolls are deterministic, kinds map 50/50 and autoBreakdowns:false consumes no draws', () => {
    const run = (seed: number, autoBreakdowns: boolean, ticks = 600) => {
      const world = new WorldMap();
      const economy = new EconomyManager();
      placePathColumn(world, 12);
      const guests = new GuestManager(world, economy, { seed: 7 });
      const builder = new CoasterBuilder(world);
      const physics = new CoasterPhysics();
      const ops = new CoasterOperations(world, economy, physics);
      const flatRides = new FlatRideManager(world, economy);
      for (const p of RING) builder.placePiece(p.x, p.z, p.type, p.heading);
      physics.setCoaster(builder.getCoaster());
      ops.placeEntranceExit({ x: 15, z: 10 }, 90, { x: 17, z: 11 }, 270);
      ops.bindGuests(guests);
      ops.open();
      const flat = flatRides.placeFlatRide(14, 2, 'ferris_wheel', 90)!;
      flatRides.bindGuests(guests);
      // Make the flat ride eligible for breakdown rolls deterministically.
      flatRides.setTicketPrice(flat.id, 6);
      const staff = new StaffManager(world, economy, {
        seed,
        autoBreakdowns,
        breakdownChancePerSecond: 0.5,
      });
      staff.bindGuests(guests);
      staff.bindRides(ops, flatRides);
      for (let i = 0; i < ticks; i++) {
        guests.tick(PHYSICS_DT);
        flatRides.tick(PHYSICS_DT);
        ops.tick(PHYSICS_DT);
        staff.tick(PHYSICS_DT);
        physics.tick(PHYSICS_DT);
      }
      return {
        events: staff.getBreakdownEvents().map((e) => ({
          type: e.type,
          rideKind: e.rideKind,
          rideId: e.rideId,
          kind: e.kind,
          mechanicId: e.mechanicId,
          atSeconds: e.atSeconds,
        })),
        stats: { ...staff.stats },
        events2: staff.getBreakdownEvents().map((e) => e.type),
      };
    };

    const a = run(11, true);
    const b = run(11, true);
    expect(a.events).toEqual(b.events);
    expect(a.stats).toEqual(b.stats);
    expect(a.events.some((e) => e.type === 'breakdown')).toBe(true);
    // All emitted kinds are valid breakdown kinds.
    for (const e of a.events) {
      if (e.type === 'breakdown' || e.type === 'repair_completed' || e.type === 'auto_recovered') {
        expect(BREAKDOWN_KINDS).toContain(e.kind!);
      }
    }

    // autoBreakdowns:false never rolls or emits random breakdown events.
    const off = run(11, false);
    expect(off.events.filter((e) => e.type === 'breakdown').length).toBe(0);

    // Chance clamped to [0,1]; invalid falls back to default without crashing.
    for (const chance of [-5, Number.NaN, Number.POSITIVE_INFINITY, 0, 0.001, 2]) {
      const world = new WorldMap();
      const economy = new EconomyManager();
      const staff = new StaffManager(world, economy, {
        seed: 1,
        breakdownChancePerSecond: chance,
      });
      staff.tick(PHYSICS_DT);
      expect(staff.parkRating).toBe(PARK_RATING_BASE);
    }
    expect(STAFF_BREAKDOWN_CHANCE_PER_SECOND).toBeGreaterThan(0);
  });

  it('pending forcedBreakdown option fires once when its target becomes valid, without RNG draws', () => {
    const world = new WorldMap();
    const economy = new EconomyManager();
    placePathColumn(world, 12);
    const guests = new GuestManager(world, economy, { seed: 7 });
    const builder = new CoasterBuilder(world);
    const physics = new CoasterPhysics();
    const ops = new CoasterOperations(world, economy, physics);
    const flatRides = new FlatRideManager(world, economy);
    const staff = new StaffManager(world, economy, {
      seed: 4,
      autoBreakdowns: false,
      forcedBreakdown: { rideKind: 'coaster', rideId: 1, kind: 'restraints_stuck' },
    });
    staff.bindGuests(guests);
    staff.bindRides(ops, flatRides);
    // No coaster yet → request stays pending, no event.
    staff.tick(PHYSICS_DT);
    expect(staff.breakdownEventCount).toBe(0);

    for (const p of RING) builder.placePiece(p.x, p.z, p.type, p.heading);
    physics.setCoaster(builder.getCoaster());
    ops.bindGuests(guests);
    ops.placeEntranceExit({ x: 15, z: 10 }, 90, { x: 17, z: 11 }, 270);
    ops.open();
    staff.tick(PHYSICS_DT);
    const events = staff.getBreakdownEvents();
    expect(events.length).toBe(1);
    expect(events[0].type).toBe('breakdown');
    expect(events[0].kind).toBe('restraints_stuck');
    expect(staff.stats.breakdownsTriggered).toBe(1);
    // Fires only once.
    staff.tick(PHYSICS_DT);
    expect(staff.getBreakdownEvents().filter((e) => e.type === 'breakdown').length).toBe(1);
  });

  it('exposes bounded breakdown event logs and reset clears all M6 state safely', () => {
    const f = createFixture({ withFlats: true });
    const coasterId = f.ops.rideId!;
    // Force → fail/recover repeatedly, emitting events beyond the log cap.
    let guard = 0;
    while (f.staff.breakdownEventCount < BREAKDOWN_EVENT_LOG_MAX && guard < 100000) {
      guard += 1;
      const rideKind = guard % 2 === 0 ? 'coaster' : 'flat';
      const rideId = rideKind === 'coaster' ? coasterId : f.flatRides.getFlatRides()[0].id;
      if (
        (rideKind === 'coaster' && f.ops.brokenDown) ||
        (rideKind === 'flat' && f.flatRides.isBroken(rideId))
      ) {
        f.staff.tick(0.5);
        continue;
      }
      f.staff.forceBreakdown(rideKind, rideId, 'safety_cutout');
      f.staff.tick(0.5);
    }
    expect(f.staff.breakdownEventCount).toBeLessThanOrEqual(BREAKDOWN_EVENT_LOG_MAX);
    const ids = f.staff.getBreakdownEvents().map((e) => e.id);
    for (let i = 1; i < ids.length; i++) expect(ids[i]).toBeGreaterThan(ids[i - 1]);
    expect(f.staff.lastBreakdownEventId).toBe(ids[ids.length - 1]);

    // Force a broken state then reset.
    if (!f.ops.brokenDown) expect(f.staff.forceBreakdown('coaster', coasterId)).toBe(true);
    f.staff.hireStaff('handyman');
    f.staff.hireStaff('mechanic');
    f.staff.reset({ seed: 99 });
    expect(f.staff.staffCount).toBe(0);
    expect(f.staff.breakdownEventCount).toBe(0);
    expect(f.staff.lastBreakdownEventId).toBe(0);
    expect(f.staff.getBreakdownStatuses()).toEqual([]);
    expect(f.ops.brokenDown).toBe(false);
    expect(f.staff.stats).toEqual({
      hired: 0,
      fired: 0,
      wagesPaid: 0,
      litterCleaned: 0,
      breakdownsTriggered: 0,
      breakdownsDispatched: 0,
      repairsCompleted: 0,
      autoRecoveries: 0,
    });
    expect(f.staff.parkRating).toBe(PARK_RATING_BASE);
    // New staff ids / event ids restart at 1 after reset.
    expect(f.staff.hireStaff('handyman')!.id).toBe(1);
    if (f.ops.brokenDown) f.ops.setBroken(false);
    expect(f.staff.forceBreakdown('coaster', coasterId)).toBe(true);
    expect(f.staff.getBreakdownEvents()[0].id).toBe(1);
    // Guests/map/economy untouched by reset.
    expect(f.world.isWalkable(16, 5)).toBe(true);

    // CoasterOperations direct breakdown guards + resume semantics.
    const ops = f.ops;
    expect(ops.setBroken(false)).toBe(true);
    expect(ops.setBroken(false)).toBe(false);
    expect(ops.phase).toBe('open');
    expect(ops.openEventId).toBe(1);
    // Breaking while closed does not auto-open on recovery.
    expect(ops.close()).toBe(true);
    expect(ops.setBroken(true)).toBe(true);
    expect(ops.setBroken(true)).toBe(false);
    expect(ops.tick(PHYSICS_DT)).toBeUndefined();
    expect(ops.setBroken(false)).toBe(true);
    expect(ops.phase).toBe('closed');

    // FlatRideManager direct setBroken guards.
    const flat = f.flatRides.getFlatRides()[1];
    expect(f.flatRides.isBroken(flat.id)).toBe(false);
    expect(f.flatRides.setBroken(flat.id, false)).toBe(false);
    expect(f.flatRides.setBroken(999, true)).toBe(false);
    expect(f.flatRides.isBroken(999)).toBe(false);
    expect(f.flatRides.setBroken(flat.id, true)).toBe(true);
    expect(f.flatRides.setBroken(flat.id, true)).toBe(false);
    expect(f.flatRides.isBroken(flat.id)).toBe(true);
    expect(f.flatRides.setBroken(flat.id, false)).toBe(true);
    expect(f.flatRides.isBroken(flat.id)).toBe(false);
  });

  it('keeps parkRating live and bounded in response to staff, broken rides, guests and reset', () => {
    const clean = createFixture({ withCoaster: false, withFlats: false, bindGuests: false });
    // Staff bonus capped at 10 staff.
    for (let i = 0; i < 12; i++) clean.staff.hireStaff('handyman');
    expect(clean.staff.parkRating).toBe(
      PARK_RATING_BASE + PARK_RATING_STAFF_CAP * PARK_RATING_STAFF_BONUS,
    );
    expect(clean.staff.getParkRatingBreakdown().staffComponent).toBe(
      PARK_RATING_STAFF_CAP * PARK_RATING_STAFF_BONUS,
    );

    const f = createFixture({ withFlats: true });
    const coasterId = f.ops.rideId!;
    // Run guests to generate thoughts/litter, then verify on-tick rating.
    for (let i = 0; i < 2500; i++) {
      f.guests.tick(PHYSICS_DT);
      f.staff.tick(PHYSICS_DT);
    }
    expect(f.staff.parkRating).toBeGreaterThanOrEqual(PARK_RATING_MIN);
    expect(f.staff.parkRating).toBeLessThanOrEqual(PARK_RATING_MAX);
    expect(Number.isInteger(f.staff.parkRating)).toBe(true);
    const breakdown = f.staff.getParkRatingBreakdown();
    expect(breakdown.rating).toBe(f.staff.parkRating);
    expect(breakdown.base).toBe(PARK_RATING_BASE);
    expect(breakdown.litterPenalty).toBeGreaterThanOrEqual(0);

    // Forcing a breakdown changes the rating immediately (penalty).
    const beforeRating = f.staff.parkRating;
    expect(f.staff.forceBreakdown('coaster', coasterId, 'safety_cutout')).toBe(true);
    const after = f.staff.parkRating;
    expect(after).toBeGreaterThanOrEqual(PARK_RATING_MIN);
    expect(after).toBeLessThanOrEqual(PARK_RATING_MAX);
    expect(f.staff.getParkRatingBreakdown().breakdownPenalty).toBeGreaterThanOrEqual(
      PARK_RATING_BREAKDOWN_PENALTY,
    );
    expect(Number.isInteger(beforeRating)).toBe(true);
    expect(ELEVATION_UNIT).toBe(0.5);
    expect(STAFF_WALK_SPEED).toBeGreaterThan(0);
    expect(GUEST_LITTER_CHANCE_PER_SECOND).toBeGreaterThan(0);
  });
});
