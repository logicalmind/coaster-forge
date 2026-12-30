/**
 * CoasterForge — Milestone 8, T8.1 unit tests
 * =============================================================================
 * Covers:
 *  - SimulationEngine single fixed-step tick order, clock advance and invalid
 *    dt no-op;
 *  - construction/reset/reseed baselines seeded from live state (no replay of
 *    historical placements, ledger entries, open ids, breakdown logs or won
 *    scenarios);
 *  - canonical event order and idempotent collect/peek/drain semantics;
 *  - bounded FIFO queue (oldest evicted, order preserved);
 *  - committed-only `build_place` detection for paths, track, stalls, scenery,
 *    booth pairs, flat rides and terrain edits, never failures/removals;
 *  - positive `cash_earn` sales/ticket ledger entries only (including real
 *    guest stall sales and flat-ride boarding fares);
 *  - `ride_open` edges from operations.openEventId and reset discontinuity;
 *  - `breakdown` trigger events (forced and staff-tick) without emitting
 *    dispatch/repair/auto-recovery events;
 *  - distance-driven `coaster_click` accumulation, interval remainder, entry
 *    suppression, wrap and reset/discontinuity handling (fake physics plus a
 *    real chain-lift coaster run);
 *  - `scenario_win` win edge once, no lost/terminal repeats, scenario switch
 *    and loaded-won reseed;
 *  - reseed after scenario start and save load with no stale event replay.
 *
 * Pure Vitest: no DOM, no Three.js, no wall-clock time or randomness.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  AUDIO_EVENT_QUEUE_MAX,
  COASTER_CLICK_DISTANCE_INTERVAL,
  PHYSICS_DT,
  SCENARIO_DEFINITIONS,
  type AudioEvent,
  type BuildRotation,
  type Coaster,
  type CoasterPhysics as CoasterPhysicsContract,
  type CoasterTrain,
  type ParkClock,
  type ScenarioCatalog as ScenarioCatalogContract,
  type ScenarioDefinition,
  type StaffManagerOptions,
  type TrackPieceType,
} from '../src/core/types.ts';
import { WorldMap } from '../src/core/grid/WorldMap.ts';
import { EconomyManager } from '../src/core/economy/EconomyManager.ts';
import { ResearchManager } from '../src/core/economy/ResearchManager.ts';
import { GuestManager } from '../src/core/guests/GuestManager.ts';
import { CoasterBuilder } from '../src/core/coaster/CoasterBuilder.ts';
import { CoasterPhysics } from '../src/core/coaster/CoasterPhysics.ts';
import { CoasterOperations } from '../src/core/coaster/CoasterOperations.ts';
import { FlatRideManager } from '../src/core/rides/FlatRideManager.ts';
import { StaffManager } from '../src/core/staff/StaffManager.ts';
import { ScenarioCatalog } from '../src/core/scenarios/ScenarioCatalog.ts';
import { ScenarioManager } from '../src/core/scenarios/ScenarioManager.ts';
import { SaveLoadManager } from '../src/core/sim/SaveLoadManager.ts';
import { SimulationEngine } from '../src/core/sim/SimulationEngine.ts';

// -----------------------------------------------------------------------------
// Shared fixtures & helpers
// -----------------------------------------------------------------------------

interface Placement {
  readonly x: number;
  readonly z: number;
  readonly type: TrackPieceType;
  readonly heading: BuildRotation;
}

/** Minimum workable 3 × 2 ring of 6 tiles from the locked contract example. */
const RING: readonly Placement[] = [
  { x: 11, z: 10, type: 'station', heading: 90 },
  { x: 12, z: 10, type: 'turn_right', heading: 90 },
  { x: 12, z: 11, type: 'turn_right', heading: 180 },
  { x: 11, z: 11, type: 'flat', heading: 270 },
  { x: 10, z: 11, type: 'turn_right', heading: 270 },
  { x: 10, z: 10, type: 'turn_right', heading: 0 },
];

/** Balanced ring with one chain lift (+0.5) and one slope down (−0.5). */
const LIFT_RING: readonly Placement[] = [
  { x: 11, z: 10, type: 'station', heading: 90 },
  { x: 12, z: 10, type: 'chain_lift', heading: 90 },
  { x: 13, z: 10, type: 'turn_right', heading: 90 },
  { x: 13, z: 11, type: 'flat', heading: 180 },
  { x: 13, z: 12, type: 'turn_right', heading: 180 },
  { x: 12, z: 12, type: 'slope_down', heading: 270 },
  { x: 11, z: 12, type: 'flat', heading: 270 },
  { x: 10, z: 12, type: 'turn_right', heading: 270 },
  { x: 10, z: 11, type: 'flat', heading: 0 },
  { x: 10, z: 10, type: 'turn_right', heading: 0 },
];

function placePathColumn(map: WorldMap, maxZ: number): void {
  for (let z = 1; z <= maxZ; z++) {
    expect(map.placePath(16, z)).toBe(true);
  }
}

function placeCircuit(builder: CoasterBuilder, placements: readonly Placement[]): void {
  for (const placement of placements) {
    const node = builder.placePiece(
      placement.x,
      placement.z,
      placement.type,
      placement.heading,
    );
    expect(node).not.toBeNull();
  }
}

function catalogFor(definition: ScenarioDefinition): ScenarioCatalogContract {
  const base = new ScenarioCatalog();
  return {
    definitions: [definition],
    getScenario: (id) => (id === definition.id ? definition : null),
    generateTerrain: (id) => base.generateTerrain(id),
  };
}

interface Environment {
  readonly map: WorldMap;
  readonly economy: EconomyManager;
  readonly guests: GuestManager;
  readonly builder: CoasterBuilder;
  readonly physics: CoasterPhysics;
  readonly operations: CoasterOperations;
  readonly flatRides: FlatRideManager;
  readonly staff: StaffManager;
  readonly research: ResearchManager;
  readonly scenario: ScenarioManager;
  readonly clock: ParkClock;
  readonly engine: SimulationEngine;
  readonly runtime: {
    readonly map: WorldMap;
    readonly economy: EconomyManager;
    readonly guests: GuestManager;
    readonly builder: CoasterBuilder;
    readonly physics: CoasterPhysics;
    readonly operations: CoasterOperations;
    readonly flatRides: FlatRideManager;
    readonly staff: StaffManager;
    readonly research: ResearchManager;
    readonly clock: ParkClock;
  };
  readonly getClockSeconds: () => number;
}

interface EnvironmentOptions {
  readonly guestSeed?: number;
  readonly staffOptions?: StaffManagerOptions;
  readonly definition?: ScenarioDefinition;
}

function createEnvironment(options: EnvironmentOptions = {}): Environment {
  const map = new WorldMap();
  const economy = new EconomyManager();
  const guests = new GuestManager(map, economy, { seed: options.guestSeed ?? 7 });
  const builder = new CoasterBuilder(map);
  const physics = new CoasterPhysics();
  const operations = new CoasterOperations(map, economy, physics);
  const flatRides = new FlatRideManager(map, economy);
  const staff = new StaffManager(
    map,
    economy,
    options.staffOptions ?? { seed: 11, autoBreakdowns: false },
  );
  const research = new ResearchManager(economy);

  expect(operations.bindGuests(guests)).toBe(true);
  expect(flatRides.bindGuests(guests)).toBe(true);
  expect(staff.bindGuests(guests)).toBe(true);
  expect(staff.bindRides(operations, flatRides)).toBe(true);

  let clockSeconds = 0;
  const clock: ParkClock = {
    getElapsedSeconds: () => clockSeconds,
    setElapsedSeconds: (seconds: number) => {
      clockSeconds = seconds;
    },
  };

  const catalog =
    options.definition !== undefined
      ? catalogFor(options.definition)
      : new ScenarioCatalog();
  const runtime = {
    map,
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
  const scenario = new ScenarioManager(runtime, { catalog });
  const engine = new SimulationEngine({ ...runtime, scenario });

  return {
    map,
    economy,
    guests,
    builder,
    physics,
    operations,
    flatRides,
    staff,
    research,
    scenario,
    clock,
    engine,
    runtime,
    getClockSeconds: () => clockSeconds,
  };
}

function createEngine(
  env: Environment,
  physics?: CoasterPhysicsContract,
): SimulationEngine {
  return new SimulationEngine({
    ...env.runtime,
    scenario: env.scenario,
    ...(physics !== undefined ? { physics } : {}),
  });
}

/** Places path column + ring + booths (the ride remains closed). */
function buildOpenableCoaster(env: Environment): Coaster {
  placePathColumn(env.map, 12);
  placeCircuit(env.builder, RING);
  const coaster = env.builder.getCoaster();
  expect(coaster).not.toBeNull();
  env.physics.setCoaster(coaster);
  const pair = env.operations.placeEntranceExit({ x: 15, z: 10 }, 90, { x: 17, z: 11 }, 270);
  expect(pair).not.toBeNull();
  return coaster!;
}

// -----------------------------------------------------------------------------
// Fake physics for precise chain-lift sampling edge cases
// -----------------------------------------------------------------------------

class FakePhysics implements CoasterPhysicsContract {
  coaster: Coaster | null = null;
  train: CoasterTrain | null = null;

  get running(): boolean {
    return this.train !== null && this.train.state === 'running';
  }

  setCoaster(_coaster: Coaster | null): void {}

  dispatch(): boolean {
    return false;
  }

  reset(): void {}

  tick(_dt?: number): void {}
}

function fakeCoaster(id: number, length: number): Coaster {
  return { id, length } as unknown as Coaster;
}

interface FakeTrainOptions {
  readonly distance?: number;
  readonly elapsedSeconds?: number;
  readonly onChainLift?: boolean;
  readonly state?: CoasterTrain['state'];
}

function fakeTrain(options: FakeTrainOptions = {}): CoasterTrain {
  return {
    id: 1,
    state: options.state ?? 'running',
    distance: options.distance ?? 0,
    speed: 4.5,
    acceleration: 0,
    carDistances: [],
    onStation: false,
    onChainLift: options.onChainLift ?? true,
    laps: 0,
    elapsedSeconds: options.elapsedSeconds ?? 0,
    stats: { maxSpeed: 4.5, maxDrop: 0, airtimeSeconds: 0, maxLateralG: 0 },
  } as unknown as CoasterTrain;
}

// -----------------------------------------------------------------------------
// Construction baselines, peek/drain, queue semantics
// -----------------------------------------------------------------------------

describe('SimulationEngine — baselines, peek/drain and bounded FIFO', () => {
  it('seeds every baseline from live state on construction without replaying history', () => {
    const env = createEnvironment();
    placePathColumn(env.map, 12);
    expect(env.map.placeStall(15, 2, 'burger', 90)).not.toBeNull();
    expect(env.map.placeScenery(13, 1, 'tree_pine', 0)).not.toBeNull();
    expect(env.flatRides.placeFlatRide(14, 6, 'ferris_wheel', 90)).not.toBeNull();
    placeCircuit(env.builder, RING);
    const coaster = env.builder.getCoaster();
    expect(coaster).not.toBeNull();
    env.physics.setCoaster(coaster);
    expect(
      env.operations.placeEntranceExit({ x: 15, z: 10 }, 90, { x: 17, z: 11 }, 270),
    ).not.toBeNull();
    expect(env.operations.open()).toBe(true);
    env.economy.earn(10, 'ride-ticket', 'Ticket');
    env.economy.earn(6, 'stall-sale', 'Burger');
    expect(env.staff.forceBreakdown('flat', 1)).toBe(true);
    expect(
      env.scenario.importScenarioSnapshot({
        ...env.scenario.exportScenarioSnapshot(),
        status: 'won',
        elapsedSeconds: 5,
        wonAtSeconds: 5,
        lostAtSeconds: null,
        loseReason: null,
      }),
    ).toBe(true);
    expect(coaster!.id).toBe(1);

    const engine = createEngine(env);
    expect(engine.peekAudioEvents()).toEqual([]);
    expect(engine.drainAudioEvents()).toEqual([]);
    expect(engine.peekAudioEvents()).toEqual([]);

    // New committed placement after construction is observed normally.
    expect(env.map.placePath(17, 5)).toBe(true);
    expect(engine.drainAudioEvents()).toEqual(['build_place']);
  });

  it('returns fresh peek copies, does not collect on peek, and drains once', () => {
    const env = createEnvironment();
    expect(env.map.placePath(16, 1)).toBe(true);
    // peek must not call collect.
    expect(env.engine.peekAudioEvents()).toEqual([]);

    env.engine.collect();
    const peeked = env.engine.peekAudioEvents();
    expect(peeked).toEqual(['build_place']);
    // Mutating the returned snapshot must not affect the owned queue.
    (peeked as AudioEvent[]).length = 0;
    expect(env.engine.peekAudioEvents()).toEqual(['build_place']);

    expect(env.engine.drainAudioEvents()).toEqual(['build_place']);
    expect(env.engine.drainAudioEvents()).toEqual([]);
    expect(env.engine.peekAudioEvents()).toEqual([]);
  });

  it('caps the queue at 64 by evicting oldest events in FIFO order', () => {
    const env = createEnvironment();
    buildOpenableCoaster(env);
    env.engine.reset();

    // 5 build_place + 40 cash_earn + 25 ride_open = 70 events in canonical order.
    for (let i = 0; i < 5; i++) {
      expect(env.map.placePath(17, i + 1)).toBe(true);
    }
    for (let i = 0; i < 40; i++) {
      env.economy.earn(1, 'stall-sale', 'Sale');
    }
    for (let i = 0; i < 25; i++) {
      expect(env.operations.open()).toBe(true);
      expect(env.operations.close()).toBe(true);
    }

    // peek still does not collect.
    expect(env.engine.peekAudioEvents()).toEqual([]);
    env.engine.collect();
    const snapshot = env.engine.peekAudioEvents();
    expect(snapshot).toHaveLength(AUDIO_EVENT_QUEUE_MAX);
    // Oldest 6 events dropped: 5 build_place + 1 cash_earn → 39 cash_earn + 25 ride_open.
    expect(snapshot.slice(0, 39)).toEqual(Array(39).fill('cash_earn'));
    expect(snapshot.slice(39)).toEqual(Array(25).fill('ride_open'));
    expect(env.engine.drainAudioEvents()).toEqual(Array.from(snapshot));
    expect(env.engine.drainAudioEvents()).toEqual([]);
  });
});

// -----------------------------------------------------------------------------
// Sole fixed-step tick order
// -----------------------------------------------------------------------------

describe('SimulationEngine — sole fixed-step tick order', () => {
  it('ticks managers in the locked order, advances the bound clock first, and ignores invalid dt', () => {
    const env = createEnvironment();
    const calls: string[] = [];
    const clockDuringTick: number[] = [];
    let queueDuringFirstManager: readonly AudioEvent[] | null = null;

    const originalGuests = env.guests.tick.bind(env.guests);
    const originalFlat = env.flatRides.tick.bind(env.flatRides);
    const originalOps = env.operations.tick.bind(env.operations);
    const originalStaff = env.staff.tick.bind(env.staff);
    const originalPhysics = env.physics.tick.bind(env.physics);
    const originalResearch = env.research.tick.bind(env.research);
    const originalScenario = env.scenario.tick.bind(env.scenario);

    vi.spyOn(env.guests, 'tick').mockImplementation((dt: number) => {
      calls.push('guests');
      clockDuringTick.push(env.getClockSeconds());
      if (queueDuringFirstManager === null) {
        queueDuringFirstManager = env.engine.peekAudioEvents();
      }
      originalGuests(dt);
    });
    vi.spyOn(env.flatRides, 'tick').mockImplementation((dt: number) => {
      calls.push('flatRides');
      clockDuringTick.push(env.getClockSeconds());
      originalFlat(dt);
    });
    vi.spyOn(env.operations, 'tick').mockImplementation((dt: number) => {
      calls.push('operations');
      clockDuringTick.push(env.getClockSeconds());
      originalOps(dt);
    });
    vi.spyOn(env.staff, 'tick').mockImplementation((dt: number) => {
      calls.push('staff');
      clockDuringTick.push(env.getClockSeconds());
      originalStaff(dt);
    });
    vi.spyOn(env.physics, 'tick').mockImplementation((dt?: number) => {
      calls.push('physics');
      clockDuringTick.push(env.getClockSeconds());
      originalPhysics(dt);
    });
    vi.spyOn(env.research, 'tick').mockImplementation((dt: number) => {
      calls.push('research');
      clockDuringTick.push(env.getClockSeconds());
      originalResearch(dt);
    });
    vi.spyOn(env.scenario, 'tick').mockImplementation((dt: number) => {
      calls.push('scenario');
      clockDuringTick.push(env.getClockSeconds());
      originalScenario(dt);
    });

    for (const dt of [0, -0.1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      env.engine.tick(dt);
    }
    expect(calls).toEqual([]);
    expect(env.getClockSeconds()).toBe(0);
    expect(env.engine.peekAudioEvents()).toEqual([]);

    // Step 0 collect runs before the clock and managers.
    expect(env.map.placePath(16, 1)).toBe(true);
    env.engine.tick(PHYSICS_DT);

    expect(calls).toEqual([
      'guests',
      'flatRides',
      'operations',
      'staff',
      'physics',
      'research',
      'scenario',
    ]);
    expect(env.getClockSeconds()).toBe(PHYSICS_DT);
    expect(clockDuringTick).toEqual(Array(7).fill(PHYSICS_DT));
    expect(queueDuringFirstManager).toEqual(['build_place']);
    expect(env.engine.drainAudioEvents()).toEqual(['build_place']);
  });

  it('collects scenario wins produced by scenario.tick in step 9', () => {
    const winDefinition: ScenarioDefinition = {
      ...SCENARIO_DEFINITIONS.meadows_sandbox,
      objectives: [{ id: 'cash_goal', kind: 'cash', label: 'Hold cash', target: 0 }],
    };
    const env = createEnvironment({ definition: winDefinition });
    expect(env.scenario.status).toBe('in_progress');
    expect(env.engine.drainAudioEvents()).toEqual([]);

    env.engine.tick(PHYSICS_DT);
    expect(env.scenario.status).toBe('won');
    expect(env.engine.drainAudioEvents()).toEqual(['scenario_win']);

    env.engine.tick(PHYSICS_DT);
    expect(env.engine.drainAudioEvents()).toEqual([]);
  });
});

// -----------------------------------------------------------------------------
// Committed build placements & terrain edits
// -----------------------------------------------------------------------------

describe('SimulationEngine — build_place committed placements only', () => {
  it('counts committed path, stall, scenery, bench and flat-ride placements and ignores failures/removals', () => {
    const env = createEnvironment();
    const engine = env.engine;

    // Failed placements emit nothing.
    expect(env.map.placePath(-1, 0)).toBe(false);
    expect(env.map.placeStall(5, 5, 'burger', 90)).toBeNull();
    expect(env.map.placeScenery(5, 5, 'bench', 90)).toBeNull();
    expect(env.flatRides.placeFlatRide(14, 2, 'ferris_wheel', 90)).toBeNull();
    expect(engine.drainAudioEvents()).toEqual([]);

    placePathColumn(env.map, 8);
    expect(engine.drainAudioEvents()).toEqual(Array(8).fill('build_place'));

    // Duplicate path / placement refusal emits nothing.
    expect(env.map.placePath(16, 1)).toBe(false);
    expect(engine.drainAudioEvents()).toEqual([]);

    expect(env.map.placeStall(15, 2, 'burger', 90)).not.toBeNull();
    expect(env.map.placeScenery(13, 1, 'tree_pine', 0)).not.toBeNull();
    expect(env.map.placeScenery(17, 2, 'bench', 270)).not.toBeNull();
    expect(env.flatRides.placeFlatRide(14, 6, 'ferris_wheel', 90)).not.toBeNull();
    expect(engine.drainAudioEvents()).toEqual(Array(4).fill('build_place'));

    // Removals never emit build_place.
    expect(env.flatRides.removeFlatRide(1)).toBe(true);
    expect(env.map.clearScenery(1)).toBe(true);
    expect(env.map.clearScenery(2)).toBe(true);
    expect(engine.drainAudioEvents()).toEqual([]);

    // Idempotent collect.
    expect(engine.collect()).toBeUndefined();
    expect(engine.drainAudioEvents()).toEqual([]);
  });

  it('counts track pieces, never closure/undo/clear, and counts booth pairs once', () => {
    const env = createEnvironment();
    const engine = env.engine;
    placePathColumn(env.map, 12);
    expect(engine.drainAudioEvents()).toEqual(Array(12).fill('build_place'));

    // Place all 6 pieces between observations: 6 pieces, closure adds no extra.
    placeCircuit(env.builder, RING);
    const coaster = env.builder.getCoaster()!;
    expect(engine.drainAudioEvents()).toEqual(Array(6).fill('build_place'));

    // Undo removes a track tile (no event); placing it again is one committed piece.
    expect(env.builder.undo()).not.toBeNull();
    expect(engine.drainAudioEvents()).toEqual([]);
    const restored = env.builder.placePiece(10, 10, 'turn_right', 0);
    expect(restored).not.toBeNull();
    expect(engine.drainAudioEvents()).toEqual(['build_place']);

    // Booth pair = one object, clear = none.
    env.physics.setCoaster(env.builder.getCoaster());
    expect(env.operations.placeEntranceExit({ x: 15, z: 10 }, 90, { x: 17, z: 11 }, 270)).not.toBeNull();
    expect(engine.drainAudioEvents()).toEqual(['build_place']);
    expect(env.operations.clearEntranceExit()).toBe(true);
    expect(engine.drainAudioEvents()).toEqual([]);

    // Clear builder: removal only, no event.
    env.builder.clear();
    expect(engine.drainAudioEvents()).toEqual([]);
    expect(coaster.id).toBe(1);
  });

  it('counts committed terrain edits once each, including combined object edits', () => {
    const env = createEnvironment();
    const engine = env.engine;

    expect(env.map.raiseTile(5, 5)).toBe(true);
    expect(engine.drainAudioEvents()).toEqual(['build_place']);
    expect(env.map.lowerTile(5, 5)).toBe(true);
    expect(engine.drainAudioEvents()).toEqual(['build_place']);

    // Failed/out-of-bounds terrain edits emit nothing.
    expect(env.map.raiseTile(-1, 0)).toBe(false);
    expect(engine.drainAudioEvents()).toEqual([]);

    // Two committed raises between observations → two terrain edits.
    expect(env.map.raiseTile(5, 5)).toBe(true);
    expect(env.map.raiseTile(5, 5)).toBe(true);
    expect(engine.drainAudioEvents()).toEqual(['build_place', 'build_place']);

    // One terrain edit plus one path placement between observations → 1 + 1.
    expect(env.map.raiseTile(7, 5)).toBe(true);
    expect(env.map.placePath(16, 1)).toBe(true);
    expect(engine.drainAudioEvents()).toEqual(['build_place', 'build_place']);

    // Terrain edit charged separately in the ledger still counts as a placement event.
    expect(env.map.lowerTile(7, 5)).toBe(true);
    expect(env.economy.spend(5, 'terrain-edit', 'Lower terrain')).toBe(true);
    expect(engine.drainAudioEvents()).toEqual(['build_place']);
  });
});

// -----------------------------------------------------------------------------
// cash_earn — positive sales/tickets only
// -----------------------------------------------------------------------------

describe('SimulationEngine — cash_earn positive sales and tickets', () => {
  it('emits only for positive stall-sale / ride-ticket ledger entries', () => {
    const env = createEnvironment();
    const engine = env.engine;

    env.economy.earn(6, 'stall-sale', 'Burger');
    env.economy.earn(10, 'ride-ticket', 'Coaster ride ticket');
    env.economy.earn(50, 'grant', 'Grant');
    env.economy.earn(4, 'refund', 'Refund');
    env.economy.earn(2, 'terrain-edit', 'Terrain');
    expect(env.economy.spend(5, 'build', 'Build')).toBe(true);
    // Expense with a ticket kind is negative → never emits.
    expect(env.economy.spend(3, 'ride-ticket', 'Negative ticket kind')).toBe(true);
    // Zero amounts are invalid/ignored by the ledger.
    env.economy.earn(0, 'stall-sale', 'Zero');
    env.economy.earn(-5, 'ride-ticket', 'Negative');

    expect(engine.drainAudioEvents()).toEqual(['cash_earn', 'cash_earn']);
    expect(engine.drainAudioEvents()).toEqual([]);
  });

  it('emits one cash_earn per positive real guest stall sale during ticks', () => {
    const env = createEnvironment({ guestSeed: 1 });
    placePathColumn(env.map, 5);
    expect(env.map.placeStall(15, 2, 'burger', 90)).not.toBeNull();
    expect(env.map.placeStall(17, 3, 'drinks', 270)).not.toBeNull();
    expect(env.map.placeStall(15, 4, 'restroom', 90)).not.toBeNull();
    env.engine.reset();

    let previousSales = 0;
    let totalSales = 0;
    const emitted: AudioEvent[] = [];
    for (let i = 0; i < 3000 && totalSales < 3; i++) {
      env.engine.tick(PHYSICS_DT);
      const drained = env.engine.drainAudioEvents();
      emitted.push(...drained);

      const sales = env.economy.transactions.filter((tx) => tx.kind === 'stall-sale');
      const newSales = sales.length - previousSales;
      expect(drained.filter((event) => event === 'cash_earn')).toHaveLength(newSales);
      for (const tx of sales.slice(previousSales)) {
        expect(tx.amount).toBeGreaterThan(0);
      }
      previousSales = sales.length;
      totalSales = sales.length;
    }
    expect(totalSales).toBeGreaterThanOrEqual(3);
    expect(emitted).toHaveLength(totalSales);
    expect(emitted.every((event) => event === 'cash_earn')).toBe(true);
  });

  it('emits one cash_earn per boarded flat-ride guest fare during ticks', () => {
    const env = createEnvironment();
    placePathColumn(env.map, 12);
    expect(env.flatRides.placeFlatRide(14, 2, 'ferris_wheel', 90)).not.toBeNull();
    env.engine.reset();

    let previousTickets = 0;
    let totalTickets = 0;
    const emitted: AudioEvent[] = [];
    for (let i = 0; i < 4000 && totalTickets < 2; i++) {
      env.engine.tick(PHYSICS_DT);
      const drained = env.engine.drainAudioEvents();
      emitted.push(...drained);

      const tickets = env.economy.transactions.filter((tx) => tx.kind === 'ride-ticket');
      const newTickets = tickets.length - previousTickets;
      expect(drained.filter((event) => event === 'cash_earn')).toHaveLength(newTickets);
      for (const tx of tickets.slice(previousTickets)) {
        expect(tx.amount).toBeGreaterThan(0);
      }
      previousTickets = tickets.length;
      totalTickets = tickets.length;
    }
    expect(totalTickets).toBeGreaterThanOrEqual(2);
    expect(emitted).toHaveLength(totalTickets);
    expect(emitted.every((event) => event === 'cash_earn')).toBe(true);
  });

  it('re-seeds silently after an economy reset/import discontinuity', () => {
    const env = createEnvironment();
    env.economy.earn(10, 'stall-sale', 'Sale');
    expect(env.engine.drainAudioEvents()).toEqual(['cash_earn']);

    env.economy.reset();
    expect(env.engine.drainAudioEvents()).toEqual([]);

    env.economy.earn(5, 'stall-sale', 'Fresh sale');
    expect(env.engine.drainAudioEvents()).toEqual(['cash_earn']);

    // startingCash change also counts as an import discontinuity.
    env.economy.reset(5000);
    expect(env.engine.drainAudioEvents()).toEqual([]);
    env.economy.earn(7, 'ride-ticket', 'Fresh ticket');
    expect(env.engine.drainAudioEvents()).toEqual(['cash_earn']);
  });
});

// -----------------------------------------------------------------------------
// ride_open edges
// -----------------------------------------------------------------------------

describe('SimulationEngine — ride_open edges', () => {
  it('emits one ride_open per committed open edge, never close/reset and reseeds stale ids', () => {
    const env = createEnvironment();
    buildOpenableCoaster(env);
    env.engine.reset();

    expect(env.operations.open()).toBe(true);
    expect(env.engine.drainAudioEvents()).toEqual(['ride_open']);
    expect(env.engine.drainAudioEvents()).toEqual([]);

    expect(env.operations.close()).toBe(true);
    expect(env.engine.drainAudioEvents()).toEqual([]);

    expect(env.operations.open()).toBe(true);
    expect(env.engine.drainAudioEvents()).toEqual(['ride_open']);

    // Multiple committed opens between observations each emit one event.
    expect(env.operations.close()).toBe(true);
    expect(env.operations.open()).toBe(true);
    expect(env.operations.close()).toBe(true);
    expect(env.operations.open()).toBe(true);
    expect(env.engine.drainAudioEvents()).toEqual(['ride_open', 'ride_open']);

    // operations.reset() drops openEventId → silent reseed, no replay.
    env.operations.reset();
    expect(env.engine.drainAudioEvents()).toEqual([]);
    expect(env.operations.open()).toBe(true);
    expect(env.engine.drainAudioEvents()).toEqual(['ride_open']);
  });
});

// -----------------------------------------------------------------------------
// breakdown triggers
// -----------------------------------------------------------------------------

describe('SimulationEngine — breakdown triggers', () => {
  it('emits only breakdown trigger events and ignores dispatch/repair/auto-recovery', () => {
    const env = createEnvironment();
    const coaster = buildOpenableCoaster(env);
    expect(env.operations.open()).toBe(true);
    env.engine.reset();

    expect(env.staff.forceBreakdown('coaster', coaster.id)).toBe(true);
    expect(env.engine.drainAudioEvents()).toEqual(['breakdown']);
    expect(env.engine.drainAudioEvents()).toEqual([]);

    // Run through failsafe auto-recovery: only non-breakdown staff events occur.
    const collected: AudioEvent[] = [];
    for (let i = 0; i < 2200; i++) {
      env.engine.tick(PHYSICS_DT);
      collected.push(...env.engine.drainAudioEvents());
      if (
        env.staff.getBreakdownEvents().some((event) => event.type === 'auto_recovered')
      ) {
        break;
      }
    }
    expect(env.staff.getBreakdownEvents().some((event) => event.type === 'auto_recovered')).toBe(
      true,
    );
    expect(collected).toEqual([]);
  });

  it('captures forced baseline breakdowns produced inside staff.tick and rescales after reset', () => {
    const env = createEnvironment({
      staffOptions: {
        seed: 11,
        autoBreakdowns: false,
        forcedBreakdown: { rideKind: 'flat', rideId: 1 },
      },
    });
    placePathColumn(env.map, 12);
    expect(env.flatRides.placeFlatRide(14, 2, 'ferris_wheel', 90)).not.toBeNull();
    env.engine.reset();

    // Step 0 collects nothing; staff.tick triggers the pending breakdown; step 9 emits.
    env.engine.tick(PHYSICS_DT);
    expect(env.engine.drainAudioEvents()).toEqual(['breakdown']);
    expect(env.engine.drainAudioEvents()).toEqual([]);

    // Staff reset (fresh id space) reseeds silently; a new trigger emits normally.
    env.staff.reset({ seed: 11, autoBreakdowns: false });
    expect(env.engine.drainAudioEvents()).toEqual([]);
    expect(env.staff.forceBreakdown('flat', 1)).toBe(true);
    expect(env.engine.drainAudioEvents()).toEqual(['breakdown']);
  });
});

// -----------------------------------------------------------------------------
// coaster_click — distance accumulation, entry suppression, wrap and resets
// -----------------------------------------------------------------------------

describe('SimulationEngine — coaster_click chain-lift distance rules', () => {
  it('accumulates forward distance across collects, suppresses entry, wraps and resets stale state', () => {
    const env = createEnvironment();
    const physics = new FakePhysics();
    const length = 100;
    const coaster = fakeCoaster(1, length);
    physics.coaster = coaster;
    physics.train = fakeTrain({ onChainLift: false, distance: 0, elapsedSeconds: 0 });
    const engine = createEngine(env, physics);

    expect(engine.drainAudioEvents()).toEqual([]);

    // Entering chain_lift from off-chain sample: no click on entry.
    physics.train = fakeTrain({ onChainLift: true, distance: 5, elapsedSeconds: 0.1 });
    expect(engine.drainAudioEvents()).toEqual([]);

    // Partial travel below interval; repeated collect preserves remainder.
    physics.train = fakeTrain({ onChainLift: true, distance: 5.2, elapsedSeconds: 0.2 });
    expect(engine.drainAudioEvents()).toEqual([]);
    expect(engine.drainAudioEvents()).toEqual([]); // idempotent same sample

    physics.train = fakeTrain({ onChainLift: true, distance: 5.6, elapsedSeconds: 0.3 });
    expect(engine.drainAudioEvents()).toEqual(['coaster_click']); // +0.4 → 0.6

    physics.train = fakeTrain({ onChainLift: true, distance: 5.8, elapsedSeconds: 0.4 });
    expect(engine.drainAudioEvents()).toEqual([]); // 0.2 carried + 0.1 remainder
    expect(engine.drainAudioEvents()).toEqual([]); // repeated collect must not reset

    physics.train = fakeTrain({ onChainLift: true, distance: 6.1, elapsedSeconds: 0.5 });
    expect(engine.drainAudioEvents()).toEqual(['coaster_click']); // +0.3 → 0.6

    // Leave chain resets accumulator and emits nothing.
    physics.train = fakeTrain({ onChainLift: true, distance: 6.3, elapsedSeconds: 0.6 });
    expect(engine.drainAudioEvents()).toEqual([]); // +0.2 accumulated
    physics.train = fakeTrain({ onChainLift: false, distance: 6.5, elapsedSeconds: 0.7 });
    expect(engine.drainAudioEvents()).toEqual([]);
    physics.train = fakeTrain({ onChainLift: true, distance: 6.5, elapsedSeconds: 0.8 });
    expect(engine.drainAudioEvents()).toEqual([]); // entry sample
    physics.train = fakeTrain({ onChainLift: true, distance: 6.9, elapsedSeconds: 0.9 });
    expect(engine.drainAudioEvents()).toEqual([]); // +0.4, accumulator reset at entry

    // Wrap across the circuit end counts forward travel.
    physics.train = fakeTrain({ onChainLift: false, distance: 99.8, elapsedSeconds: 1.0 });
    expect(engine.drainAudioEvents()).toEqual([]);
    physics.train = fakeTrain({ onChainLift: true, distance: 99.9, elapsedSeconds: 1.1 });
    expect(engine.drainAudioEvents()).toEqual([]); // entry near end
    physics.train = fakeTrain({ onChainLift: true, distance: 0.2, elapsedSeconds: 1.2 });
    expect(engine.drainAudioEvents()).toEqual([]); // wrap travel ~0.3
    physics.train = fakeTrain({ onChainLift: true, distance: 0.5, elapsedSeconds: 1.3 });
    expect(engine.drainAudioEvents()).toEqual(['coaster_click']); // +0.3 → ~0.6

    // Partial travel then a new coaster id resets accumulator without emitting.
    physics.train = fakeTrain({ onChainLift: true, distance: 0.8, elapsedSeconds: 1.4 });
    expect(engine.drainAudioEvents()).toEqual([]); // +0.3 carried
    physics.coaster = fakeCoaster(2, length);
    physics.train = fakeTrain({ onChainLift: true, distance: 1.2, elapsedSeconds: 1.5 });
    expect(engine.drainAudioEvents()).toEqual([]); // new coaster id resets
    physics.train = fakeTrain({ onChainLift: true, distance: 1.6, elapsedSeconds: 1.6 });
    expect(engine.drainAudioEvents()).toEqual([]); // +0.4, no stale carry
    physics.train = fakeTrain({ onChainLift: true, distance: 1.8, elapsedSeconds: 1.7 });
    expect(engine.drainAudioEvents()).toEqual(['coaster_click']); // +0.2 → ~0.6
  });

  it('resets accumulator on coaster change, non-increasing elapsed, non-running and train/coaster absence', () => {
    const env = createEnvironment();
    const physics = new FakePhysics();
    physics.coaster = fakeCoaster(1, 100);
    physics.train = fakeTrain({ onChainLift: true, distance: 10, elapsedSeconds: 1 });
    const engine = createEngine(env, physics);
    expect(engine.drainAudioEvents()).toEqual([]);

    // Baseline anchor at distance 10; +0.4 accumulates without a click.
    physics.train = fakeTrain({ onChainLift: true, distance: 10.4, elapsedSeconds: 1.1 });
    expect(engine.drainAudioEvents()).toEqual([]);

    // New coaster id resets the accumulator; +0.4 after reset still does not click.
    physics.coaster = fakeCoaster(2, 100);
    physics.train = fakeTrain({ onChainLift: true, distance: 10.8, elapsedSeconds: 1.2 });
    expect(engine.drainAudioEvents()).toEqual([]);
    physics.train = fakeTrain({ onChainLift: true, distance: 11.2, elapsedSeconds: 1.3 });
    expect(engine.drainAudioEvents()).toEqual([]);

    // Non-increasing elapsedSeconds (dispatch/reset/load) resets without emitting.
    physics.train = fakeTrain({ onChainLift: true, distance: 12.0, elapsedSeconds: 1.2 });
    expect(engine.drainAudioEvents()).toEqual([]);
    physics.train = fakeTrain({ onChainLift: true, distance: 12.4, elapsedSeconds: 1.3 });
    expect(engine.drainAudioEvents()).toEqual([]); // +0.4 from fresh anchor

    // Non-running state resets the accumulator.
    physics.train = fakeTrain({
      state: 'completed',
      onChainLift: true,
      distance: 12.4,
      elapsedSeconds: 1.4,
    });
    expect(engine.drainAudioEvents()).toEqual([]);
    physics.train = fakeTrain({ onChainLift: true, distance: 12.4, elapsedSeconds: 1.5 });
    expect(engine.drainAudioEvents()).toEqual([]); // entry sample
    physics.train = fakeTrain({ onChainLift: true, distance: 12.8, elapsedSeconds: 1.6 });
    expect(engine.drainAudioEvents()).toEqual([]); // +0.4, no stale carry

    // Train absence resets the accumulator.
    physics.train = null;
    expect(engine.drainAudioEvents()).toEqual([]);
    physics.train = fakeTrain({ onChainLift: true, distance: 12.8, elapsedSeconds: 1.7 });
    expect(engine.drainAudioEvents()).toEqual([]); // entry sample
    physics.train = fakeTrain({ onChainLift: true, distance: 13.2, elapsedSeconds: 1.8 });
    expect(engine.drainAudioEvents()).toEqual([]); // +0.4

    // Coaster absence resets the accumulator.
    physics.coaster = null;
    expect(engine.drainAudioEvents()).toEqual([]);
    physics.coaster = fakeCoaster(3, 100);
    physics.train = fakeTrain({ onChainLift: true, distance: 13.2, elapsedSeconds: 1.9 });
    expect(engine.drainAudioEvents()).toEqual([]); // entry sample
    physics.train = fakeTrain({ onChainLift: true, distance: 13.6, elapsedSeconds: 2.0 });
    expect(engine.drainAudioEvents()).toEqual([]); // +0.4

    // After all resets the next 0.1 completes exactly one interval.
    physics.train = fakeTrain({ onChainLift: true, distance: 13.7, elapsedSeconds: 2.1 });
    expect(engine.drainAudioEvents()).toEqual(['coaster_click']);
  });

  it('emits distance-driven clicks during a real chain-lift coaster run matching reference accumulation', () => {
    const env = createEnvironment();
    placeCircuit(env.builder, LIFT_RING);
    const coaster = env.builder.getCoaster();
    expect(coaster).not.toBeNull();
    env.physics.setCoaster(coaster);
    const engine = env.engine;
    engine.reset();

    let refOnChain = false;
    let refCoasterId: number | null = null;
    let refPrevDistance = 0;
    let refPrevElapsed = 0;
    let refAccumulator = 0;
    let totalClicks = 0;

    for (let tick = 0; tick < 2000 && env.physics.running; tick++) {
      engine.tick(PHYSICS_DT);
      const drained = engine.drainAudioEvents();
      const train = env.physics.train!;
      const liveCoaster = env.physics.coaster!;
      const eligible =
        train.state === 'running' && train.onChainLift;

      let expectedClicks = 0;
      if (!eligible) {
        refOnChain = false;
        refCoasterId = liveCoaster.id;
        refAccumulator = 0;
      } else if (
        !refOnChain ||
        refCoasterId !== liveCoaster.id ||
        !(train.elapsedSeconds > refPrevElapsed)
      ) {
        refOnChain = true;
        refCoasterId = liveCoaster.id;
        refPrevDistance = train.distance;
        refPrevElapsed = train.elapsedSeconds;
        refAccumulator = 0;
      } else {
        let travel = (train.distance - refPrevDistance) % liveCoaster.length;
        if (travel < 0) travel += liveCoaster.length;
        refPrevDistance = train.distance;
        refPrevElapsed = train.elapsedSeconds;
        refAccumulator += travel;
        expectedClicks = Math.floor(refAccumulator / COASTER_CLICK_DISTANCE_INTERVAL);
        if (expectedClicks > 0) {
          refAccumulator -= expectedClicks * COASTER_CLICK_DISTANCE_INTERVAL;
        }
      }

      const actualClicks = drained.filter((event) => event === 'coaster_click').length;
      expect(actualClicks).toBe(expectedClicks);
      if (actualClicks > 0) {
        expect(train.onChainLift).toBe(true);
        expect(train.state).toBe('running');
        totalClicks += actualClicks;
      }
      expect(drained.every((event) => event === 'coaster_click')).toBe(true);
    }

    expect(env.physics.train!.state).toBe('completed');
    expect(totalClicks).toBeGreaterThan(0);
  });
});

// -----------------------------------------------------------------------------
// scenario_win edges
// -----------------------------------------------------------------------------

describe('SimulationEngine — scenario_win win edge only', () => {
  it('emits once on a win edge, never on loss, and reseeds switches/loaded wins silently', () => {
    // Lost scenario emits nothing.
    const loseDefinition: ScenarioDefinition = {
      ...SCENARIO_DEFINITIONS.meadows_sandbox,
      failBelowParkRating: 999,
    };
    const loseEnv = createEnvironment({ definition: loseDefinition });
    loseEnv.engine.tick(PHYSICS_DT);
    expect(loseEnv.scenario.status).toBe('lost');
    expect(loseEnv.engine.drainAudioEvents()).toEqual([]);

    // Direct non-won → won import emits one edge, then terminal state repeats nothing.
    const winEnv = createEnvironment({ definition: winDefinition() });
    const baseSnapshot = winEnv.scenario.exportScenarioSnapshot();
    expect(
      winEnv.scenario.importScenarioSnapshot({
        ...baseSnapshot,
        status: 'won',
        elapsedSeconds: 3,
        wonAtSeconds: 3,
        lostAtSeconds: null,
        loseReason: null,
      }),
    ).toBe(true);
    expect(winEnv.engine.drainAudioEvents()).toEqual(['scenario_win']);
    expect(winEnv.engine.drainAudioEvents()).toEqual([]);

    // reset() clears pending queue and seeds the current won status → no replay.
    winEnv.engine.collect();
    expect(winEnv.engine.peekAudioEvents()).toEqual([]);
    winEnv.engine.reset();
    expect(winEnv.engine.drainAudioEvents()).toEqual([]);

    // Scenario switch observed without reset() re-seeds id+status silently.
    const switchEnv = createEnvironment();
    const beforeSwitch = switchEnv.scenario.exportScenarioSnapshot();
    expect(
      switchEnv.scenario.importScenarioSnapshot({
        ...beforeSwitch,
        scenarioId: 'canyon_rush',
        status: 'in_progress',
        elapsedSeconds: 0,
        wonAtSeconds: null,
        lostAtSeconds: null,
        loseReason: null,
      }),
    ).toBe(true);
    expect(switchEnv.engine.drainAudioEvents()).toEqual([]);
    expect(
      switchEnv.scenario.importScenarioSnapshot({
        ...beforeSwitch,
        scenarioId: 'canyon_rush',
        status: 'won',
        elapsedSeconds: 4,
        wonAtSeconds: 4,
        lostAtSeconds: null,
        loseReason: null,
      }),
    ).toBe(true);
    expect(switchEnv.engine.drainAudioEvents()).toEqual(['scenario_win']);
    expect(switchEnv.engine.drainAudioEvents()).toEqual([]);
  });
});

function winDefinition(): ScenarioDefinition {
  return {
    ...SCENARIO_DEFINITIONS.meadows_sandbox,
    objectives: [{ id: 'cash_goal', kind: 'cash', label: 'Hold cash', target: 0 }],
  };
}

// -----------------------------------------------------------------------------
// Canonical order & everyone-at-once
// -----------------------------------------------------------------------------

describe('SimulationEngine — canonical event ordering', () => {
  it('groups all six event families in canonical order on one collect and is idempotent', () => {
    const env = createEnvironment();
    const coaster = buildOpenableCoaster(env);
    const fake = new FakePhysics();
    fake.coaster = fakeCoaster(1, 100);
    fake.train = fakeTrain({ onChainLift: true, distance: 10, elapsedSeconds: 1 });
    const engine = createEngine(env, fake);

    // Committed changes in each family.
    expect(env.map.placePath(17, 5)).toBe(true); // build_place
    env.economy.earn(8, 'stall-sale', 'Sale'); // cash_earn
    expect(env.operations.open()).toBe(true); // ride_open
    expect(env.staff.forceBreakdown('coaster', coaster.id)).toBe(true); // breakdown
    fake.train = fakeTrain({ onChainLift: true, distance: 11.3, elapsedSeconds: 2 }); // 1.3 → 2 clicks
    expect(
      env.scenario.importScenarioSnapshot({
        ...env.scenario.exportScenarioSnapshot(),
        status: 'won',
        elapsedSeconds: 2,
        wonAtSeconds: 2,
        lostAtSeconds: null,
        loseReason: null,
      }),
    ).toBe(true); // scenario_win

    expect(engine.drainAudioEvents()).toEqual([
      'build_place',
      'cash_earn',
      'ride_open',
      'breakdown',
      'coaster_click',
      'coaster_click',
      'scenario_win',
    ]);
    expect(engine.drainAudioEvents()).toEqual([]);
  });
});

// -----------------------------------------------------------------------------
// reset()/reseed() & save/scenario restore
// -----------------------------------------------------------------------------

describe('SimulationEngine — reset/reseed and no stale replay', () => {
  it('clears pending events and re-seeds baselines without mutating managers or replaying history', () => {
    const env = createEnvironment();
    expect(env.map.placePath(16, 1)).toBe(true);
    expect(env.engine.drainAudioEvents()).toEqual(['build_place']);

    // Pending event cleared by reset.
    expect(env.map.placePath(16, 2)).toBe(true);
    env.engine.collect();
    expect(env.engine.peekAudioEvents()).toEqual(['build_place']);
    const revisionBefore = env.map.revision;
    const cashBefore = env.economy.cash;
    const clockBefore = env.getClockSeconds();
    env.engine.reset();
    expect(env.engine.peekAudioEvents()).toEqual([]);
    expect(env.map.revision).toBe(revisionBefore);
    expect(env.economy.cash).toBe(cashBefore);
    expect(env.getClockSeconds()).toBe(clockBefore);
    expect(env.engine.drainAudioEvents()).toEqual([]);

    // reseed() is identical and new committed actions are observed.
    expect(env.map.placePath(16, 3)).toBe(true);
    env.engine.collect();
    env.engine.reseed();
    expect(env.engine.drainAudioEvents()).toEqual([]);
    expect(env.map.placePath(16, 4)).toBe(true);
    expect(env.engine.drainAudioEvents()).toEqual(['build_place']);
  });

  it('re-seeds silently after scenario start and save load without replaying restored state', () => {
    const env = createEnvironment();
    placePathColumn(env.map, 3);
    env.economy.earn(25, 'stall-sale', 'Before save');
    env.engine.reset();

    const saveLoad = new SaveLoadManager({
      scenario: env.scenario,
      world: env.map,
      economy: env.economy,
      builder: env.builder,
      physics: env.physics,
      operations: env.operations,
      flatRides: env.flatRides,
      staff: env.staff,
      guests: env.guests,
      research: env.research,
      clock: env.clock,
    });
    const serialized = saveLoad.serialize();
    expect(serialized.ok).toBe(true);
    expect(serialized.json).not.toBeNull();

    // Diverge live state, queue stale events, then load the save and reseed.
    expect(env.map.placePath(16, 4)).toBe(true);
    expect(env.map.placeScenery(13, 1, 'tree_pine', 0)).not.toBeNull();
    env.economy.earn(10, 'ride-ticket', 'Stale ticket');
    env.engine.collect();
    expect(env.engine.peekAudioEvents()).toHaveLength(3);

    const loaded = saveLoad.loadJson(serialized.json!);
    expect(loaded.ok).toBe(true);
    env.engine.reseed();
    expect(env.engine.peekAudioEvents()).toEqual([]);
    expect(env.engine.drainAudioEvents()).toEqual([]);

    // New committed action after load emits normally.
    expect(env.map.placePath(16, 5)).toBe(true);
    expect(env.engine.drainAudioEvents()).toEqual(['build_place']);

    // Scenario start wholesale reset + reseed: no replay of terrain/economy reset.
    expect(env.scenario.startScenario('canyon_rush')).toBe(true);
    env.engine.reseed();
    expect(env.engine.drainAudioEvents()).toEqual([]);
    // canyon_rush is a fresh park; place a path through the engine and observe it.
    const entrance = env.map.getEntrance();
    expect(env.map.placePath(entrance.x, entrance.z + 1)).toBe(true);
    expect(env.engine.drainAudioEvents()).toEqual(['build_place']);
  });

  it('detects a staff reset id-space drop without replaying historical breakdowns', () => {
    const env = createEnvironment();
    const coaster = buildOpenableCoaster(env);
    expect(env.operations.open()).toBe(true);
    env.engine.reset();

    expect(env.staff.forceBreakdown('coaster', coaster.id)).toBe(true);
    expect(env.engine.drainAudioEvents()).toEqual(['breakdown']);

    env.staff.reset({ seed: 11, autoBreakdowns: false });
    expect(env.engine.drainAudioEvents()).toEqual([]);
    expect(env.staff.forceBreakdown('coaster', coaster.id)).toBe(true);
    expect(env.engine.drainAudioEvents()).toEqual(['breakdown']);
  });
});
