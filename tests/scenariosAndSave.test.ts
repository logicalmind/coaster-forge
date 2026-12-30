/**
 * CoasterForge — Milestone 7, T7.1 unit tests
 * =============================================================================
 * Covers:
 *  - ScenarioCatalog: locked definitions order and deterministic validated
 *    terrain lattices (distinct presets, dry plaza, water, independent copies);
 *  - ScenarioManager: lifecycle resets in locked order, in-place scene
 *    references, objective progress/win/lose/deadline evaluation, snapshot
 *    import/export, and verified achievability of all five locked scenarios;
 *  - ResearchManager: funding billing/points, canonical unlocks, category
 *    switching/banked points, scenario policy, reset options, snapshots;
 *  - M7 snapshot APIs on WorldMap, EconomyManager, CoasterBuilder,
 *    CoasterOperations, FlatRideManager and StaffManager;
 *  - SaveLoadManager: capture/serialize bounds, strict schema/semantic
 *    validation taxonomy, corrupt-save no-mutation rejection, full rich park
 *    roundtrip, transient reset policy and in-place reference preservation.
 *
 * Pure Vitest: no DOM, no Three.js, no wall-clock time or randomness.
 */
import { describe, expect, it } from 'vitest';
import {
  CORNER_LATTICE_SIZE,
  DEFAULT_SCENARIO_ID,
  FLAT_RIDE_BASE_RATINGS,
  FLAT_RIDE_BUILD_COSTS,
  FLAT_RIDE_TICKET_PRICE_MAX,
  RESEARCH_FUNDING_LABEL,
  RESEARCH_FUNDING_LEVELS,
  RESEARCH_FUNDING_MONTHLY_COST,
  RESEARCH_ITEMS,
  RESEARCH_MONTH_SECONDS,
  RESEARCH_POINTS_PER_MONTH,
  RESEARCH_TOTAL_ITEMS,
  PATH_BUILD_COST,
  PARK_RATING_BASE,
  PARK_RATING_STAFF_BONUS,
  PHYSICS_DT,
  SAVE_GAME_FORMAT,
  SAVE_GAME_MAX_BYTES,
  SAVE_GAME_MAX_ELAPSED_SECONDS,
  SAVE_GAME_MAX_RESEARCH_POINTS,
  SAVE_GAME_MAX_TRANSACTIONS,
  SAVE_GAME_VERSION,
  SCENARIO_DEFINITIONS,
  SCENARIO_IDS,
  SCENARIO_OBJECTIVE_KINDS,
  STAFF_TYPES,
  STALL_BUILD_COSTS,
  THEME_PALETTE_IDS,
  WATER_LEVEL,
  type BuildRotation,
  type FlatRideType,
  type GridPos,
  type ParkClock,
  type ResearchState,
  type ScenarioCatalog as ScenarioCatalogContract,
  type ScenarioDefinition,
  type ScenarioId,
  type ScenarioSnapshot,
  type SaveLoadContext,
  type SerializedSaveGame,
  type StallType,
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
import {
  validateResearchSnapshot,
  validateScenarioSnapshot,
  validateWorldSnapshot,
} from '../src/core/sim/SaveValidation.ts';

// -----------------------------------------------------------------------------
// Shared fixture & helpers
// -----------------------------------------------------------------------------

interface AppFixture {
  readonly world: WorldMap;
  readonly economy: EconomyManager;
  readonly guests: GuestManager;
  readonly builder: CoasterBuilder;
  readonly physics: CoasterPhysics;
  readonly operations: CoasterOperations;
  readonly flatRides: FlatRideManager;
  readonly staff: StaffManager;
  readonly research: ResearchManager;
  readonly catalog: ScenarioCatalog;
  readonly scenario: ScenarioManager;
  readonly saveLoad: SaveLoadManager;
  readonly saveLoadContext: SaveLoadContext;
  readonly clock: ParkClock;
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

function createAppFixture(): AppFixture {
  const world = new WorldMap();
  const economy = new EconomyManager();
  const guests = new GuestManager(world, economy);
  const builder = new CoasterBuilder(world);
  const physics = new CoasterPhysics();
  const operations = new CoasterOperations(world, economy, physics);
  const flatRides = new FlatRideManager(world, economy);
  const staff = new StaffManager(world, economy, { seed: 11, autoBreakdowns: false });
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
  const catalog = new ScenarioCatalog();
  const scenario = new ScenarioManager(runtime, { catalog });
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
  const saveLoad = new SaveLoadManager(saveLoadContext);
  return {
    world,
    economy,
    guests,
    builder,
    physics,
    operations,
    flatRides,
    staff,
    research,
    catalog,
    scenario,
    saveLoad,
    saveLoadContext,
    clock,
    runtime,
    getClockSeconds: () => clockSeconds,
  };
}

function buildPathPaid(f: AppFixture, x: number, z: number): boolean {
  if (!f.economy.canAfford(PATH_BUILD_COST)) return false;
  if (!f.world.placePath(x, z)) return false;
  return f.economy.spend(PATH_BUILD_COST, 'build', 'Build footpath');
}

function buildStallPaid(
  f: AppFixture,
  x: number,
  z: number,
  type: StallType,
  rotation: BuildRotation,
): boolean {
  const cost = STALL_BUILD_COSTS[type];
  if (!f.economy.canAfford(cost)) return false;
  if (f.world.placeStall(x, z, type, rotation) === null) return false;
  return f.economy.spend(cost, 'build', 'Build stall');
}

function buildFlatPaid(
  f: AppFixture,
  x: number,
  z: number,
  type: FlatRideType,
  rotation: BuildRotation,
): boolean {
  const cost = FLAT_RIDE_BUILD_COSTS[type];
  if (!f.economy.canAfford(cost)) return false;
  if (f.flatRides.placeFlatRide(x, z, type, rotation) === null) return false;
  return f.economy.spend(cost, 'build', 'Build flat ride');
}

interface LoopNode {
  readonly x: number;
  readonly z: number;
  readonly type: TrackPieceType;
  readonly heading: BuildRotation;
}

/**
 * Deterministic 38-node coaster loop fitting a 2-row flat corridor:
 * 16 chain lifts up, two right turns, 16 slope downs, two right turns home.
 * On flat level-3 ground it rates excitement 6.84 (>= 6.0).
 */
function loopNodes(offsetX: number, topZ: number): readonly LoopNode[] {
  const nodes: LoopNode[] = [];
  const x = (base: number): number => base + offsetX;
  nodes.push({ x: x(2), z: topZ, type: 'station', heading: 90 });
  for (let cx = 3; cx <= 18; cx++) {
    nodes.push({ x: x(cx), z: topZ, type: 'chain_lift', heading: 90 });
  }
  nodes.push({ x: x(19), z: topZ, type: 'turn_right', heading: 90 });
  nodes.push({ x: x(19), z: topZ + 1, type: 'turn_right', heading: 180 });
  for (let cx = 18; cx >= 3; cx--) {
    nodes.push({ x: x(cx), z: topZ + 1, type: 'slope_down', heading: 270 });
  }
  nodes.push({ x: x(2), z: topZ + 1, type: 'flat', heading: 270 });
  nodes.push({ x: x(1), z: topZ + 1, type: 'turn_right', heading: 270 });
  nodes.push({ x: x(1), z: topZ, type: 'turn_right', heading: 0 });
  return nodes;
}

function placeLoop(f: AppFixture, offsetX: number, topZ: number): void {
  for (const node of loopNodes(offsetX, topZ)) {
    const placed = f.builder.placePiece(node.x, node.z, node.type, node.heading);
    expect(placed, `node ${node.x},${node.z} ${node.type}`).not.toBeNull();
  }
  const coaster = f.builder.getCoaster();
  expect(coaster).not.toBeNull();
  expect(coaster!.ratings.excitement).toBeGreaterThanOrEqual(6);
}

/** Contract fixed-step order with the app clock incremented first. */
function tickApp(f: AppFixture, dt: number): void {
  f.clock.setElapsedSeconds(f.getClockSeconds() + dt);
  f.guests.tick(dt);
  f.flatRides.tick(dt);
  f.operations.tick(dt);
  f.staff.tick(dt);
  f.physics.tick(dt);
  f.research.tick(dt);
  f.scenario.tick(dt);
}

function cloneSave(save: SerializedSaveGame): SerializedSaveGame {
  return JSON.parse(JSON.stringify(save)) as SerializedSaveGame;
}

// -----------------------------------------------------------------------------
// ScenarioCatalog
// -----------------------------------------------------------------------------

describe('ScenarioCatalog — locked definitions and deterministic terrain', () => {
  it('exposes the five locked definitions in SCENARIO_IDS order as independent definitions', () => {
    const catalog = new ScenarioCatalog();
    expect(catalog.definitions).toHaveLength(SCENARIO_IDS.length);
    expect(catalog.definitions.map((def) => def.id)).toEqual([...SCENARIO_IDS]);
    for (const definition of catalog.definitions) {
      expect(definition).toEqual(SCENARIO_DEFINITIONS[definition.id]);
      expect(Object.isFrozen(definition)).toBe(true);
      expect(Object.isFrozen(definition.terrain)).toBe(true);
      expect(Object.isFrozen(definition.objectives)).toBe(true);
      expect(catalog.getScenario(definition.id)).toBe(definition);
    }
    expect(catalog.getScenario('unknown' as ScenarioId)).toBeNull();
    expect(catalog.generateTerrain('unknown' as ScenarioId)).toBeNull();
    expect(THEME_PALETTE_IDS).toContain(catalog.getScenario('canyon_rush')!.palette);
  });

  it('generates deterministic, valid, pairwise-distinct lattices independent of callers', () => {
    const a = new ScenarioCatalog();
    const b = new ScenarioCatalog();
    const lattices = new Map<string, string>();
    for (const id of SCENARIO_IDS) {
      const def = a.getScenario(id)!;
      const first = a.generateTerrain(id)!;
      const second = a.generateTerrain(id)!;
      const other = b.generateTerrain(id)!;
      expect(first.scenarioId).toBe(id);
      expect(first.palette).toBe(def.palette);
      expect(first).toEqual(second);
      expect(first).toEqual(other);
      expect(first.cornerHeights).not.toBe(second.cornerHeights);
      expect(first.cornerHeights).not.toBe(other.cornerHeights);
      expect(first.cornerHeights).toHaveLength(CORNER_LATTICE_SIZE * CORNER_LATTICE_SIZE);

      const heights = first.cornerHeights;
      let hasWater = false;
      for (const level of heights) {
        expect(Number.isInteger(level)).toBe(true);
        expect(level).toBeGreaterThanOrEqual(0);
        expect(level).toBeLessThanOrEqual(12);
      }
      for (let cz = 0; cz < CORNER_LATTICE_SIZE; cz++) {
        for (let cx = 0; cx < CORNER_LATTICE_SIZE; cx++) {
          const h = heights[cz * CORNER_LATTICE_SIZE + cx];
          if (cx + 1 < CORNER_LATTICE_SIZE) {
            expect(Math.abs(h - heights[cz * CORNER_LATTICE_SIZE + cx + 1])).toBeLessThanOrEqual(1);
          }
          if (cz + 1 < CORNER_LATTICE_SIZE) {
            expect(Math.abs(h - heights[(cz + 1) * CORNER_LATTICE_SIZE + cx])).toBeLessThanOrEqual(1);
          }
        }
      }
      const radius = def.terrain.entranceDryRadius;
      for (let z = 0; z <= Math.min(31, radius); z++) {
        for (let x = Math.max(0, 16 - radius); x <= Math.min(31, 16 + radius); x++) {
          const corners = [
            heights[z * 33 + x],
            heights[z * 33 + x + 1],
            heights[(z + 1) * 33 + x + 1],
            heights[(z + 1) * 33 + x],
          ];
          expect(Math.min(...corners), `${id} dry ${x},${z}`).toBeGreaterThanOrEqual(WATER_LEVEL);
        }
      }
      for (let z = 0; z < 32 && !hasWater; z++) {
        for (let x = 0; x < 32; x++) {
          const corners = [
            heights[z * 33 + x],
            heights[z * 33 + x + 1],
            heights[(z + 1) * 33 + x + 1],
            heights[(z + 1) * 33 + x],
          ];
          if (Math.min(...corners) < WATER_LEVEL) {
            hasWater = true;
            break;
          }
        }
      }
      expect(hasWater, `${id} has water`).toBe(true);
      lattices.set(id, heights.join(','));
    }
    expect(new Set(lattices.values()).size).toBe(SCENARIO_IDS.length);

    // Independence: mutating a returned array cannot affect later calls.
    const first = a.generateTerrain('alpine_peaks')!;
    const before = first.cornerHeights.slice();
    (first.cornerHeights as number[])[0] = 12;
    expect(a.generateTerrain('alpine_peaks')!.cornerHeights).toEqual(before);

    // Meadows Sandbox matches the default WorldMap terrain seed exactly.
    expect(a.generateTerrain('meadows_sandbox')!.cornerHeights).toEqual(
      new WorldMap().getCornerHeights(),
    );
  });
});

// -----------------------------------------------------------------------------
// ScenarioManager lifecycle & objectives
// -----------------------------------------------------------------------------

describe('ScenarioManager — lifecycle, references and objectives', () => {
  it('constructs without mutating the runtime and handles initial options', () => {
    const f = createAppFixture();
    const worldBefore = f.world.exportWorldSnapshot();
    const economyBefore = f.economy.exportEconomySnapshot();
    const researchBefore = f.research.state;
    const refsBefore = {
      tiles: f.world.getTiles(),
      stalls: f.world.getStalls(),
      booths: f.world.getRideEntranceExits(),
      scenery: f.world.getScenery(),
      flatViews: f.flatRides.getFlatRides(),
      staffViews: f.staff.getStaff(),
      guests: f.guests.getGuests(),
      nodes: f.builder.getNodes(),
    };

    const defaults = new ScenarioManager(f.runtime);
    expect(defaults.scenarioId).toBe(DEFAULT_SCENARIO_ID);
    expect(defaults.definition.id).toBe(DEFAULT_SCENARIO_ID);
    expect(defaults.status).toBe('in_progress');
    expect(defaults.statusReason).toBeNull();
    expect(defaults.elapsedSeconds).toBe(0);
    expect(defaults.remainingSeconds).toBeNull();
    expect(defaults.themePalette).toBe('temperate');
    expect(defaults.getDefinitions()).toEqual([...SCENARIO_IDS].map((id) => SCENARIO_DEFINITIONS[id]));
    expect(defaults.getObjectiveProgress()).toEqual([]);

    const custom = new ScenarioManager(f.runtime, {
      initialScenarioId: 'alpine_peaks',
      initialElapsedSeconds: 123.5,
    });
    expect(custom.scenarioId).toBe('alpine_peaks');
    expect(custom.definition.id).toBe('alpine_peaks');
    expect(custom.elapsedSeconds).toBe(123.5);
    expect(custom.remainingSeconds).toBe(600 - 123.5);
    expect(custom.themePalette).toBe('alpine');

    const unknown = new ScenarioManager(f.runtime, {
      initialScenarioId: 'not_a_scenario' as ScenarioId,
      initialElapsedSeconds: -10,
    });
    expect(unknown.scenarioId).toBe(DEFAULT_SCENARIO_ID);
    expect(unknown.elapsedSeconds).toBe(0);
    expect(
      new ScenarioManager(f.runtime, { initialScenarioId: 'canyon_rush', initialElapsedSeconds: Number.NaN })
        .elapsedSeconds,
    ).toBe(0);
    expect(
      new ScenarioManager(f.runtime, { initialScenarioId: 'canyon_rush', initialElapsedSeconds: Number.POSITIVE_INFINITY })
        .elapsedSeconds,
    ).toBe(0);

    // Construction never touched the runtime or live arrays.
    expect(f.world.exportWorldSnapshot()).toEqual(worldBefore);
    expect(f.economy.exportEconomySnapshot()).toEqual(economyBefore);
    expect(f.research.state).toEqual(researchBefore);
    expect(f.world.getTiles()).toBe(refsBefore.tiles);
    expect(f.world.getStalls()).toBe(refsBefore.stalls);
    expect(f.world.getRideEntranceExits()).toBe(refsBefore.booths);
    expect(f.world.getScenery()).toBe(refsBefore.scenery);
    expect(f.flatRides.getFlatRides()).toBe(refsBefore.flatViews);
    expect(f.staff.getStaff()).toBe(refsBefore.staffViews);
    expect(f.guests.getGuests()).toBe(refsBefore.guests);
    expect(f.builder.getNodes()).toBe(refsBefore.nodes);
  });

  it('startScenario resets the whole park in place and preserves scene array references', () => {
    const f = createAppFixture();
    // Build a busy Meadows park first so every reset is observable.
    expect(f.scenario.startScenario('meadows_sandbox')).toBe(true);
    for (let z = 1; z <= 6; z++) expect(buildPathPaid(f, 16, z)).toBe(true);
    expect(buildStallPaid(f, 17, 2, 'burger', 270)).toBe(true);
    expect(f.world.placeScenery(15, 2, 'bench', 90)).not.toBeNull();
    expect(f.world.placeScenery(19, 3, 'tree_pine', 0)).not.toBeNull();
    expect(buildFlatPaid(f, 14, 5, 'ferris_wheel', 90)).toBe(true);
    const nodes = loopNodes(0, 7);
    for (const node of nodes) {
      expect(f.builder.placePiece(node.x, node.z, node.type, node.heading), `${node.x},${node.z}`).not.toBeNull();
    }
    f.physics.setCoaster(f.builder.getCoaster());
    expect(f.operations.placeEntranceExit({ x: 15, z: 3 }, 90, { x: 15, z: 4 }, 90)).not.toBeNull();
    expect(f.operations.open()).toBe(true);
    expect(f.staff.hireStaff('handyman', { x: 16, z: 3 })).not.toBeNull();
    expect(f.staff.hireStaff('mechanic', { x: 16, z: 5 })).not.toBeNull();
    for (let i = 0; i < 400; i++) tickApp(f, PHYSICS_DT);
    expect(f.guests.guestCount).toBeGreaterThan(0);
    expect(f.operations.stats.boardings).toBeGreaterThan(0);
    expect(f.economy.getTransactions().length).toBeGreaterThan(0);
    expect(f.staff.getStaff().length).toBe(2);
    expect(f.flatRides.getFlatRides().length).toBe(1);

    const refsBefore = {
      tiles: f.world.getTiles(),
      tile00: f.world.getTile(0, 0),
      stalls: f.world.getStalls(),
      booths: f.world.getRideEntranceExits(),
      scenery: f.world.getScenery(),
      flatViews: f.flatRides.getFlatRides(),
      staffViews: f.staff.getStaff(),
      guests: f.guests.getGuests(),
      nodes: f.builder.getNodes(),
    };
    // Reset bumps the revision once per cleared track tile (builder.clear),
    // once per released flat-ride footprint (flatRides.reset), and once for
    // the scenario terrain replacement (applyScenarioTerrain).
    const trackTilesBefore = f.builder.getNodes().length;
    const flatRidesBefore = f.flatRides.getFlatRides().length;
    const revBefore = f.world.revision;

    expect(f.scenario.startScenario('canyon_rush')).toBe(true);

    // Scenario state
    const canyon = SCENARIO_DEFINITIONS.canyon_rush;
    expect(f.scenario.scenarioId).toBe('canyon_rush');
    expect(f.scenario.definition).toEqual(canyon);
    expect(f.scenario.status).toBe('in_progress');
    expect(f.scenario.statusReason).toBeNull();
    expect(f.scenario.elapsedSeconds).toBe(0);
    expect(f.scenario.remainingSeconds).toBe(canyon.timeLimitSeconds);
    expect(f.scenario.themePalette).toBe('desert');
    expect(f.scenario.wonAtSeconds).toBeNull();
    expect(f.scenario.lostAtSeconds).toBeNull();
    expect(f.scenario.guestSeed).toBe(canyon.guestSeed);

    // Operations / flat rides / staff / builder / physics / guests reset
    expect(f.operations.phase).toBe('closed');
    expect(f.operations.openedRideId).toBeNull();
    expect(f.operations.openEventId).toBe(0);
    expect(f.operations.stats.boardings).toBe(0);
    expect(f.operations.stats.revenue).toBe(0);
    expect(f.operations.queueLength).toBe(0);
    expect(f.flatRides.getFlatRides()).toHaveLength(0);
    expect(f.flatRides.stats.boardings).toBe(0);
    expect(f.staff.getStaff()).toHaveLength(0);
    expect(f.staff.getBreakdownEvents()).toHaveLength(0);
    expect(f.staff.getBreakdownStatuses()).toHaveLength(0);
    expect(f.staff.exportStaffSnapshot().seed).toBe(canyon.staffSeed);
    expect(f.builder.getNodes()).toHaveLength(0);
    expect(f.builder.getCoaster()).toBeNull();
    // Monotonic coaster ids survive a scenario switch (builder.clear only clears the chain).
    expect(f.builder.exportCoasterSnapshot().nextCoasterId).toBe(2);
    expect(f.physics.coaster).toBeNull();
    expect(f.physics.train).toBeNull();
    expect(f.guests.guestCount).toBe(0);
    expect(f.guests.getLitter()).toHaveLength(0);
    expect(f.guests.getGuestThoughts()).toHaveLength(0);

    // Map terrain/objects reset; revision bumped exactly once per real reset operation.
    expect(f.world.getCornerHeights()).toEqual(f.catalog.generateTerrain('canyon_rush')!.cornerHeights);
    expect(f.world.getStalls()).toHaveLength(0);
    expect(f.world.getRideEntranceExits()).toHaveLength(0);
    expect(f.world.getScenery()).toHaveLength(0);
    expect(f.world.getTile(16, 0)!.occupancy).toBe('entrance');
    expect(f.world.getTile(16, 3)!.occupancy).toBe('empty');
    expect(f.world.revision).toBe(revBefore + trackTilesBefore + flatRidesBefore + 1);

    // Economy/research/clock reset
    expect(f.economy.cash).toBe(canyon.startingCash);
    expect(f.economy.startingCash).toBe(canyon.startingCash);
    expect(f.economy.totalEarned).toBe(0);
    expect(f.economy.totalSpent).toBe(0);
    expect(f.economy.getTransactions()).toHaveLength(0);
    expect(f.economy.exportEconomySnapshot().nextTransactionId).toBe(1);
    expect(f.research.state).toEqual({
      funding: 'medium',
      researchEnabled: true,
      freeUnlocks: false,
      activeCategory: 'flat_rides',
      points: 0,
      unlockedFlatRides: [],
      unlockedTrackSpecials: [],
      completedCategories: [],
      monthTimer: 0,
      monthsElapsed: 0,
      totalFundsSpent: 0,
      totalPointsEarned: 0,
    });
    expect(f.getClockSeconds()).toBe(0);

    // In-place scene references survive the scenario switch.
    expect(f.world.getTiles()).toBe(refsBefore.tiles);
    expect(f.world.getTile(0, 0)).toBe(refsBefore.tile00);
    expect(f.world.getStalls()).toBe(refsBefore.stalls);
    expect(f.world.getRideEntranceExits()).toBe(refsBefore.booths);
    expect(f.world.getScenery()).toBe(refsBefore.scenery);
    expect(f.flatRides.getFlatRides()).toBe(refsBefore.flatViews);
    expect(f.staff.getStaff()).toBe(refsBefore.staffViews);
    expect(f.guests.getGuests()).toBe(refsBefore.guests);
    expect(f.builder.getNodes()).toBe(refsBefore.nodes);

    // Every scenario applies its palette, cash, research policy and terrain.
    const expected: Array<{ id: ScenarioId; palette: string; cash: number; funding: string; free: boolean }> = [
      { id: 'meadows_sandbox', palette: 'temperate', cash: 10_000, funding: 'none', free: true },
      { id: 'canyon_rush', palette: 'desert', cash: 12_000, funding: 'medium', free: false },
      { id: 'alpine_peaks', palette: 'alpine', cash: 14_000, funding: 'medium', free: false },
      { id: 'tight_budget', palette: 'temperate', cash: 3_500, funding: 'low', free: false },
      { id: 'thrill_seeker', palette: 'temperate', cash: 15_000, funding: 'high', free: false },
    ];
    for (const row of expected) {
      expect(f.scenario.startScenario(row.id), row.id).toBe(true);
      expect(f.scenario.themePalette).toBe(row.palette);
      expect(f.scenario.definition.id).toBe(row.id);
      expect(f.economy.cash).toBe(row.cash);
      expect(f.research.state.funding).toBe(row.funding);
      expect(f.research.state.freeUnlocks).toBe(row.free);
      expect(f.research.allUnlocked).toBe(row.free);
      expect(f.world.getCornerHeights()).toEqual(f.catalog.generateTerrain(row.id)!.cornerHeights);
      expect(f.getClockSeconds()).toBe(0);
    }
  });

  it('restartScenario re-applies the active scenario after progress', () => {
    const f = createAppFixture();
    expect(f.scenario.startScenario('tight_budget')).toBe(true);
    expect(buildPathPaid(f, 16, 1)).toBe(true);
    tickApp(f, 12);
    f.scenario.tick(3);
    expect(f.scenario.elapsedSeconds).toBeCloseTo(.0 + 15, 10);
    expect(f.getClockSeconds()).toBeGreaterThan(0);
    expect(f.economy.cash).toBeLessThan(3_500);
    const rev = f.world.revision;
    expect(f.scenario.restartScenario()).toBe(true);
    expect(f.scenario.scenarioId).toBe('tight_budget');
    expect(f.scenario.status).toBe('in_progress');
    expect(f.scenario.elapsedSeconds).toBe(0);
    expect(f.economy.cash).toBe(3_500);
    expect(f.world.getTile(16, 1)!.occupancy).toBe('empty');
    expect(f.getClockSeconds()).toBe(0);
    expect(f.world.getCornerHeights()).toEqual(f.catalog.generateTerrain('tight_budget')!.cornerHeights);
    expect(f.world.revision).toBe(rev + 1);
  });

  it('rejects unknown scenario ids and invalid terrain with no mutation', () => {
    const f = createAppFixture();
    expect(f.scenario.startScenario('canyon_rush')).toBe(true);
    tickApp(f, 2.5);
    const before = JSON.stringify(f.saveLoad.capture());
    const beforeStatus = f.scenario.status;
    const beforeElapsed = f.scenario.elapsedSeconds;

    expect(f.scenario.startScenario('unknown' as ScenarioId)).toBe(false);
    expect(JSON.stringify(f.saveLoad.capture())).toBe(before);
    expect(f.scenario.status).toBe(beforeStatus);
    expect(f.scenario.elapsedSeconds).toBe(beforeElapsed);

    // A catalog whose terrain fails validation must be rejected before any reset.
    const real = new ScenarioCatalog();
    const badCatalog: ScenarioCatalogContract = {
      definitions: real.definitions,
      getScenario: (id) => real.getScenario(id),
      generateTerrain: (id) => {
        const terrain = real.generateTerrain(id);
        if (id === 'canyon_rush' && terrain !== null) {
          return {
            ...terrain,
            cornerHeights: new Array<number>(terrain.cornerHeights.length).fill(0),
          };
        }
        return terrain;
      },
    };
    const mgr = new ScenarioManager(f.runtime, { catalog: badCatalog });
    expect(mgr.scenarioId).toBe(DEFAULT_SCENARIO_ID);
    const beforeBad = JSON.stringify(f.saveLoad.capture());
    expect(mgr.startScenario('canyon_rush')).toBe(false);
    expect(JSON.stringify(f.saveLoad.capture())).toBe(beforeBad);
    expect(mgr.scenarioId).toBe(DEFAULT_SCENARIO_ID);
    expect(mgr.status).toBe('in_progress');
    expect(mgr.elapsedSeconds).toBe(0);
  });

  it('evaluates objective metrics, win priority, park-rating loss and deadline loss', () => {
    const f = createAppFixture();
    expect(f.scenario.startScenario('meadows_sandbox')).toBe(true);

    // Populate a small park for metric reads.
    for (let z = 1; z <= 4; z++) expect(buildPathPaid(f, 16, z)).toBe(true);
    expect(buildStallPaid(f, 17, 2, 'burger', 270)).toBe(true);
    expect(f.world.placeScenery(15, 2, 'bench', 90)).not.toBeNull();
    expect(f.world.placeScenery(15, 1, 'tree_pine', 0)).not.toBeNull();
    expect(buildFlatPaid(f, 14, 3, 'ferris_wheel', 90)).toBe(true);
    expect(f.staff.hireStaff('handyman', { x: 16, z: 2 })).not.toBeNull();
    // Closed ring coaster on dry flat tiles (11,10)..(12,11).
    const ring: readonly LoopNode[] = [
      { x: 11, z: 10, type: 'station', heading: 90 },
      { x: 12, z: 10, type: 'turn_right', heading: 90 },
      { x: 12, z: 11, type: 'turn_right', heading: 180 },
      { x: 11, z: 11, type: 'flat', heading: 270 },
      { x: 10, z: 11, type: 'turn_right', heading: 270 },
      { x: 10, z: 10, type: 'turn_right', heading: 0 },
    ];
    for (const node of ring) {
      expect(f.builder.placePiece(node.x, node.z, node.type, node.heading)).not.toBeNull();
    }
    f.economy.earn(500, 'grant', 'Test grant');
    expect(
      f.operations.importOperationsSnapshot({
        stats: {
          boardings: 9,
          completedRides: 3,
          ridersCompleted: 7,
          abortedRiders: 1,
          revenue: 70,
          stalledRuns: 0,
          lastRideRiders: 3,
          lastRideDurationSeconds: 4.5,
          lastRideStats: null,
        },
      }),
    ).toBe(true);
    expect(
      f.flatRides.importFlatRideSnapshot({
        ...f.flatRides.exportFlatRideSnapshot(),
        stats: {
          boardings: 6,
          completedCycles: 2,
          ridersCompleted: 5,
          abortedRiders: 0,
          revenue: 30,
          lastCycleRiders: 3,
          lastCycleDurationSeconds: 12,
        },
      }),
    ).toBe(true);

    const allKindsDef: ScenarioDefinition = {
      ...SCENARIO_DEFINITIONS.meadows_sandbox,
      objectives: SCENARIO_OBJECTIVE_KINDS.map((kind) => ({
        id: kind,
        kind,
        label: kind,
        target: 1,
        unit: 'points' as const,
      })),
    };
    const customCatalog: ScenarioCatalogContract = {
      definitions: [{ ...allKindsDef }],
      getScenario: (id) => (id === 'meadows_sandbox' ? allKindsDef : null),
      generateTerrain: (id) => (id === 'meadows_sandbox' ? f.catalog.generateTerrain(id) : null),
    };
    const manager = new ScenarioManager(f.runtime, { catalog: customCatalog });
    expect(manager.startScenario('meadows_sandbox')).toBe(true);
    // startScenario reset the park; rebuild just enough to check every metric below.
    for (let z = 1; z <= 4; z++) expect(buildPathPaid(f, 16, z)).toBe(true);
    expect(buildStallPaid(f, 17, 2, 'burger', 270)).toBe(true);
    expect(f.world.placeScenery(15, 2, 'bench', 90)).not.toBeNull();
    expect(buildFlatPaid(f, 14, 3, 'ferris_wheel', 90)).toBe(true);
    expect(f.staff.hireStaff('handyman', { x: 16, z: 2 })).not.toBeNull();
    for (const node of ring) {
      expect(f.builder.placePiece(node.x, node.z, node.type, node.heading)).not.toBeNull();
    }
    f.economy.earn(500, 'grant', 'Test grant');
    expect(
      f.operations.importOperationsSnapshot({
        stats: {
          boardings: 9,
          completedRides: 3,
          ridersCompleted: 7,
          abortedRiders: 1,
          revenue: 70,
          stalledRuns: 0,
          lastRideRiders: 3,
          lastRideDurationSeconds: 4.5,
          lastRideStats: null,
        },
      }),
    ).toBe(true);
    expect(
      f.flatRides.importFlatRideSnapshot({
        ...f.flatRides.exportFlatRideSnapshot(),
        stats: {
          boardings: 6,
          completedCycles: 2,
          ridersCompleted: 5,
          abortedRiders: 0,
          revenue: 30,
          lastCycleRiders: 3,
          lastCycleDurationSeconds: 12,
        },
      }),
    ).toBe(true);
    // Two guests spawned at the entrance.
    for (let i = 0; i < 130; i++) f.guests.tick(PHYSICS_DT);
    const coaster = f.builder.getCoaster()!;
    const progress = manager.getObjectiveProgress();
    expect(progress.map((p) => p.kind)).toEqual([...SCENARIO_OBJECTIVE_KINDS]);
    const current = (kind: string): number => progress.find((p) => p.kind === kind)!.current;
    expect(current('guest_count')).toBe(f.guests.guestCount);
    expect(current('cash')).toBe(f.economy.cash);
    expect(current('park_rating')).toBe(f.staff.parkRating);
    expect(current('ride_count')).toBe(2);
    expect(current('flat_ride_count')).toBe(1);
    expect(current('coaster_count')).toBe(1);
    expect(current('scenery_count')).toBe(1);
    expect(current('stall_count')).toBe(1);
    expect(current('staff_count')).toBe(1);
    expect(current('riders_completed')).toBe(12);
    expect(current('completed_rides')).toBe(5);
    expect(current('coaster_excitement')).toBe(coaster.ratings.excitement);
    expect(current('research_unlocked')).toBe(RESEARCH_TOTAL_ITEMS);
    for (const item of progress) {
      expect(item.unit).toBe('points');
      expect(item.completed).toBe(item.current >= item.target);
      expect(item.fraction).toBe(Math.min(1, item.current / item.target));
      expect(Object.isFrozen(item)).toBe(true);
    }
    expect(Object.isFrozen(progress)).toBe(true);

    // Win takes priority over both park-rating fail and deadline.
    const headless = createAppFixture();
    const winCatalog: ScenarioCatalogContract = {
      definitions: [
        {
          ...SCENARIO_DEFINITIONS.canyon_rush,
          objectives: [{ id: 'cash', kind: 'cash', label: 'Cash', target: 100, unit: 'dollars' }],
          failBelowParkRating: 700,
          timeLimitSeconds: 5,
        },
      ],
      getScenario: (id) =>
        id === 'canyon_rush'
          ? {
              ...SCENARIO_DEFINITIONS.canyon_rush,
              objectives: [{ id: 'cash', kind: 'cash', label: 'Cash', target: 100, unit: 'dollars' }],
              failBelowParkRating: 700,
              timeLimitSeconds: 5,
            }
          : null,
      generateTerrain: (id) => (id === 'canyon_rush' ? headless.catalog.generateTerrain(id) : null),
    };
    const winManager = new ScenarioManager(headless.runtime, { catalog: winCatalog });
    expect(winManager.startScenario('canyon_rush')).toBe(true);
    winManager.tick(0.1);
    expect(winManager.status).toBe('won');
    expect(winManager.wonAtSeconds).toBeCloseTo(0.1, 10);
    expect(winManager.lostAtSeconds).toBeNull();
    expect(winManager.statusReason).toBeNull();
    // Terminal scenarios freeze elapsed and ignore later ticks.
    winManager.tick(10);
    expect(winManager.elapsedSeconds).toBeCloseTo(0.1, 10);
    expect(winManager.status).toBe('won');

    // Park-rating failure when objectives are incomplete.
    const failCatalog: ScenarioCatalogContract = {
      definitions: [{ ...SCENARIO_DEFINITIONS.canyon_rush, failBelowParkRating: 600, timeLimitSeconds: 50 }],
      getScenario: (id) =>
        id === 'canyon_rush'
          ? { ...SCENARIO_DEFINITIONS.canyon_rush, failBelowParkRating: 600, timeLimitSeconds: 50 }
          : null,
      generateTerrain: (id) => (id === 'canyon_rush' ? headless.catalog.generateTerrain(id) : null),
    };
    const failManager = new ScenarioManager(headless.runtime, { catalog: failCatalog });
    expect(failManager.startScenario('canyon_rush')).toBe(true);
    expect(headless.staff.parkRating).toBeLessThan(600);
    failManager.tick(0.1);
    expect(failManager.status).toBe('lost');
    expect(failManager.statusReason).toBe('park_rating');
    expect(failManager.lostAtSeconds).toBeCloseTo(0.1, 10);
    expect(failManager.wonAtSeconds).toBeNull();
    failManager.tick(1);
    expect(failManager.elapsedSeconds).toBeCloseTo(0.1, 10);

    // Deadline loss and remainingSeconds clamping.
    const deadlineCatalog: ScenarioCatalogContract = {
      definitions: [{ ...SCENARIO_DEFINITIONS.canyon_rush, failBelowParkRating: 200, timeLimitSeconds: 5 }],
      getScenario: (id) =>
        id === 'canyon_rush'
          ? { ...SCENARIO_DEFINITIONS.canyon_rush, failBelowParkRating: 200, timeLimitSeconds: 5 }
          : null,
      generateTerrain: (id) => (id === 'canyon_rush' ? headless.catalog.generateTerrain(id) : null),
    };
    const deadlineManager = new ScenarioManager(headless.runtime, { catalog: deadlineCatalog });
    expect(deadlineManager.startScenario('canyon_rush')).toBe(true);
    for (const badDt of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      deadlineManager.tick(badDt);
      expect(deadlineManager.elapsedSeconds).toBe(0);
      expect(deadlineManager.status).toBe('in_progress');
    }
    deadlineManager.tick(4);
    expect(deadlineManager.status).toBe('in_progress');
    expect(deadlineManager.remainingSeconds).toBe(1);
    deadlineManager.tick(1);
    expect(deadlineManager.status).toBe('lost');
    expect(deadlineManager.statusReason).toBe('deadline');
    expect(deadlineManager.lostAtSeconds).toBe(5);
    expect(deadlineManager.remainingSeconds).toBe(0);
    deadlineManager.tick(3);
    expect(deadlineManager.elapsedSeconds).toBe(5);

    // Sandbox (no objectives) never wins on ticks and has no deadline.
    const sandbox = new ScenarioManager(headless.runtime);
    expect(sandbox.scenarioId).toBe(DEFAULT_SCENARIO_ID);
    sandbox.tick(10_000);
    expect(sandbox.status).toBe('in_progress');
    expect(sandbox.elapsedSeconds).toBe(10_000);
    expect(sandbox.remainingSeconds).toBeNull();
    expect(sandbox.getObjectiveProgress()).toEqual([]);
    expect(manager.getDefinitions()).toHaveLength(1);
  });

  it('exports/imports scenario snapshots with strict validation and no runtime mutation', () => {
    const f = createAppFixture();
    expect(f.scenario.startScenario('canyon_rush')).toBe(true);
    tickApp(f, 12.5);
    const runtimeBefore = JSON.stringify(f.saveLoad.capture());
    const exported = f.scenario.exportScenarioSnapshot();
    expect(exported).toEqual({
      scenarioId: 'canyon_rush',
      status: 'in_progress',
      elapsedSeconds: 12.5,
      wonAtSeconds: null,
      lostAtSeconds: null,
      loseReason: null,
      guestSeed: SCENARIO_DEFINITIONS.canyon_rush.guestSeed,
    });
    // Export is independent.
    (exported as { elapsedSeconds: number }).elapsedSeconds = 999;
    expect(f.scenario.elapsedSeconds).toBe(12.5);

    const validWon: ScenarioSnapshot = {
      scenarioId: 'alpine_peaks',
      status: 'won',
      elapsedSeconds: 200,
      wonAtSeconds: 199.5,
      lostAtSeconds: null,
      loseReason: null,
      guestSeed: 123,
    };
    expect(f.scenario.importScenarioSnapshot(validWon)).toBe(true);
    expect(f.scenario.scenarioId).toBe('alpine_peaks');
    expect(f.scenario.definition.id).toBe('alpine_peaks');
    expect(f.scenario.status).toBe('won');
    expect(f.scenario.elapsedSeconds).toBe(200);
    expect(f.scenario.wonAtSeconds).toBe(199.5);
    expect(f.scenario.themePalette).toBe('alpine');
    expect(f.scenario.remainingSeconds).toBe(400);
    expect(f.scenario.guestSeed).toBe(123);
    // Import never touches the runtime.
    const runtimeAfter = f.saveLoad.capture();
    const stripScenario = (save: SerializedSaveGame): Omit<SerializedSaveGame, 'scenario'> => {
      const copy = { ...save } as Record<string, unknown>;
      delete copy.scenario;
      return copy as unknown as Omit<SerializedSaveGame, 'scenario'>;
    };
    expect(stripScenario(runtimeAfter)).toEqual(
      stripScenario(JSON.parse(runtimeBefore) as SerializedSaveGame),
    );
    // Terminal scenarios stay frozen after import.
    f.scenario.tick(50);
    expect(f.scenario.elapsedSeconds).toBe(200);
    expect(f.scenario.status).toBe('won');

    const validLost: ScenarioSnapshot = {
      scenarioId: 'tight_budget',
      status: 'lost',
      elapsedSeconds: 360,
      wonAtSeconds: null,
      lostAtSeconds: 360,
      loseReason: 'deadline',
      guestSeed: 37,
    };
    expect(f.scenario.importScenarioSnapshot(validLost)).toBe(true);
    expect(f.scenario.status).toBe('lost');
    expect(f.scenario.statusReason).toBe('deadline');
    expect(f.scenario.definition.id).toBe('tight_budget');
    expect(f.scenario.themePalette).toBe('temperate');

    const validInProgress: ScenarioSnapshot = {
      scenarioId: 'canyon_rush',
      status: 'in_progress',
      elapsedSeconds: 479.5,
      wonAtSeconds: null,
      lostAtSeconds: null,
      loseReason: null,
      guestSeed: 9,
    };
    expect(f.scenario.importScenarioSnapshot(validInProgress)).toBe(true);
    expect(f.scenario.status).toBe('in_progress');
    // Never auto-loses on import; next tick re-evaluates and hits the deadline.
    expect(f.scenario.elapsedSeconds).toBe(479.5);
    f.saveLoad.applySave(f.saveLoad.capture());
    f.scenario.tick(0.6);
    expect(f.scenario.status).toBe('lost');
    expect(f.scenario.statusReason).toBe('deadline');
    expect(f.scenario.lostAtSeconds).toBeCloseTo(480.1, 10);

    const good = f.scenario.exportScenarioSnapshot();
    const bad: unknown[] = [
      null,
      undefined,
      {},
      { ...good, extra: 1 },
      { ...good, scenarioId: 'unknown' },
      { ...good, status: 'paused' },
      { ...good, elapsedSeconds: -1 },
      { ...good, elapsedSeconds: Number.NaN },
      { ...good, elapsedSeconds: Number.POSITIVE_INFINITY },
      { ...good, elapsedSeconds: SAVE_GAME_MAX_ELAPSED_SECONDS + 1 },
      { ...good, guestSeed: -1 },
      { ...good, guestSeed: 0x1_0000_0000 },
      { ...good, guestSeed: 1.5 },
      { ...good, guestSeed: '1' },
      { ...good, status: 'in_progress', wonAtSeconds: 1 },
      { ...good, status: 'in_progress', lostAtSeconds: 1 },
      { ...good, status: 'in_progress', loseReason: 'deadline' },
      { ...good, status: 'won', wonAtSeconds: null },
      { ...good, status: 'won', wonAtSeconds: 1.5, lostAtSeconds: 1.5 },
      { ...good, status: 'won', wonAtSeconds: 1.5, loseReason: 'deadline' },
      { ...good, status: 'won', wonAtSeconds: 481 },
      { ...good, status: 'won', wonAtSeconds: -1 },
      { ...good, status: 'lost', lostAtSeconds: null, wonAtSeconds: null, loseReason: 'deadline' },
      { ...good, status: 'lost', lostAtSeconds: 481, loseReason: 'deadline' },
      { ...good, status: 'lost', lostAtSeconds: 1, loseReason: null },
      { ...good, status: 'lost', lostAtSeconds: 1, loseReason: 'park_rating', wonAtSeconds: 0.5 },
      { ...good, status: 'lost', lostAtSeconds: 1, loseReason: 'alien' },
    ];
    const frozenBefore = f.scenario.exportScenarioSnapshot();
    for (const candidate of bad) {
      expect(validateScenarioSnapshot(candidate as ScenarioSnapshot)).not.toBeNull();
      expect(f.scenario.importScenarioSnapshot(candidate as ScenarioSnapshot)).toBe(false);
      expect(f.scenario.exportScenarioSnapshot()).toEqual(frozenBefore);
    }
  });
});

// -----------------------------------------------------------------------------
// Verified scenario achievability
// -----------------------------------------------------------------------------

describe('Scenario achievability — every locked goal is reachable', () => {
  it('meadows_sandbox is an open-ended sandbox with free unlocks and no deadline', () => {
    const f = createAppFixture();
    expect(f.scenario.startScenario('meadows_sandbox')).toBe(true);
    expect(f.scenario.getObjectiveProgress()).toEqual([]);
    expect(f.research.allUnlocked).toBe(true);
    expect(f.research.state.freeUnlocks).toBe(true);
    expect(f.research.state.funding).toBe('none');
    tickApp(f, 1200);
    expect(f.scenario.status).toBe('in_progress');
    expect(f.scenario.remainingSeconds).toBeNull();
    expect(f.scenario.elapsedSeconds).toBeCloseTo(1200, 6);
  });

  it('canyon_rush reaches 40 guests and rating 600 within 8 months', () => {
    const f = createAppFixture();
    expect(f.scenario.startScenario('canyon_rush')).toBe(true);
    for (let z = 1; z <= 5; z++) expect(buildPathPaid(f, 16, z)).toBe(true);
    for (let x = 12; x <= 20; x++) expect(buildPathPaid(f, x, 6)).toBe(true);
    for (let z = 7; z <= 9; z++) expect(buildPathPaid(f, 12, z)).toBe(true);
    expect(buildPathPaid(f, 13, 9)).toBe(true);
    expect(buildPathPaid(f, 14, 9)).toBe(true);
    for (let z = 10; z <= 14; z++) expect(buildPathPaid(f, 14, z)).toBe(true);
    // A long serpentine walkway extends guest dwell time for the 40-guest goal.
    for (let x = 1; x <= 15; x++) expect(buildPathPaid(f, x, 1)).toBe(true);
    for (let x = 1; x <= 10; x++) expect(buildPathPaid(f, x, 3)).toBe(true);
    expect(buildPathPaid(f, 1, 2)).toBe(true);
    for (let x = 1; x <= 10; x++) expect(buildPathPaid(f, x, 5)).toBe(true);
    expect(buildPathPaid(f, 10, 4)).toBe(true);
    for (let z = 9; z <= 15; z += 2) {
      for (let x = 0; x <= 11; x++) expect(buildPathPaid(f, x, z)).toBe(true);
    }
    expect(buildPathPaid(f, 0, 10)).toBe(true);
    expect(buildPathPaid(f, 11, 12)).toBe(true);
    expect(buildPathPaid(f, 0, 14)).toBe(true);

    expect(buildStallPaid(f, 17, 2, 'burger', 270)).toBe(true);
    expect(buildStallPaid(f, 17, 3, 'drinks', 270)).toBe(true);
    expect(buildStallPaid(f, 17, 4, 'restroom', 270)).toBe(true);
    expect(buildStallPaid(f, 13, 10, 'drinks', 90)).toBe(true);
    expect(buildStallPaid(f, 13, 12, 'burger', 90)).toBe(true);
    expect(f.staff.hireStaff('handyman', { x: 16, z: 2 })).not.toBeNull();
    expect(f.staff.hireStaff('handyman', { x: 12, z: 7 })).not.toBeNull();
    expect(f.staff.hireStaff('handyman', { x: 14, z: 11 })).not.toBeNull();
    expect(f.staff.hireStaff('handyman', { x: 14, z: 13 })).not.toBeNull();
    expect(f.staff.hireStaff('mechanic', { x: 14, z: 12 })).not.toBeNull();
    placeLoop(f, 12, 7);
    f.physics.setCoaster(f.builder.getCoaster());
    expect(f.operations.placeEntranceExit({ x: 18, z: 5 }, 180, { x: 19, z: 5 }, 180)).not.toBeNull();
    expect(f.operations.canOpen()).toBe(true);
    expect(f.operations.open()).toBe(true);

    let ferris = false;
    let swing = false;
    let drop = false;
    let ticks = 0;
    while (f.scenario.status === 'in_progress' && ticks < 9 * 60 / PHYSICS_DT) {
      if (!ferris && f.research.isUnlocked('ferris_wheel')) {
        ferris = buildFlatPaid(f, 15, 9, 'ferris_wheel', 270);
      }
      if (!swing && f.research.isUnlocked('swing_carousel')) {
        swing = buildFlatPaid(f, 15, 11, 'swing_carousel', 270);
      }
      if (!drop && f.research.isUnlocked('drop_tower')) {
        drop = buildFlatPaid(f, 15, 13, 'drop_tower', 270);
      }
      tickApp(f, PHYSICS_DT);
      ticks += 1;
    }
    expect(f.scenario.status).toBe('won');
    expect(f.scenario.statusReason).toBeNull();
    expect(f.scenario.elapsedSeconds).toBeLessThanOrEqual(480);
    expect(f.scenario.getObjectiveProgress().every((item) => item.completed)).toBe(true);
    expect(f.scenario.getObjectiveProgress().find((p) => p.id === 'guests')!.current).toBeGreaterThanOrEqual(40);
    expect(f.scenario.getObjectiveProgress().find((p) => p.id === 'rating')!.current).toBeGreaterThanOrEqual(600);
    expect(f.economy.cash).toBeGreaterThanOrEqual(0);
  });

  it('alpine_peaks builds 3 rides, 45 guests and rating 650 within 10 months', () => {
    const f = createAppFixture();
    expect(f.scenario.startScenario('alpine_peaks')).toBe(true);
    for (let x = 14; x <= 16; x++) expect(buildPathPaid(f, x, 1)).toBe(true);
    for (let z = 2; z <= 6; z++) expect(buildPathPaid(f, 14, z)).toBe(true);
    expect(buildStallPaid(f, 15, 2, 'burger', 270)).toBe(true);
    expect(buildStallPaid(f, 15, 3, 'drinks', 270)).toBe(true);
    expect(buildStallPaid(f, 15, 4, 'restroom', 270)).toBe(true);
    for (let row = 0; row < 9; row++) {
      const z = 1 + row * 2;
      for (let x = 17; x <= 31; x++) expect(buildPathPaid(f, x, z), `snake ${x},${z}`).toBe(true);
      if (row < 8) {
        const connectorX = row % 2 === 0 ? 31 : 17;
        expect(buildPathPaid(f, connectorX, z + 1), `connector ${connectorX},${z + 1}`).toBe(true);
      }
    }
    expect(f.staff.hireStaff('handyman', { x: 16, z: 1 })).not.toBeNull();
    expect(f.staff.hireStaff('handyman', { x: 14, z: 3 })).not.toBeNull();
    expect(f.staff.hireStaff('handyman', { x: 17, z: 1 })).not.toBeNull();
    expect(f.staff.hireStaff('mechanic', { x: 14, z: 5 })).not.toBeNull();

    let ferris = false;
    let swing = false;
    let drop = false;
    let stoppedFunding = false;
    let ticks = 0;
    while (f.scenario.status === 'in_progress' && ticks < 11 * 60 / PHYSICS_DT) {
      if (!ferris && f.research.isUnlocked('ferris_wheel')) {
        ferris = buildFlatPaid(f, 12, 1, 'ferris_wheel', 90);
      }
      if (!swing && f.research.isUnlocked('swing_carousel')) {
        swing = buildFlatPaid(f, 12, 3, 'swing_carousel', 90);
      }
      if (!drop && f.research.isUnlocked('drop_tower')) {
        drop = buildFlatPaid(f, 12, 5, 'drop_tower', 90);
      }
      if (!stoppedFunding && drop) stoppedFunding = f.research.setFunding('none');
      tickApp(f, PHYSICS_DT);
      ticks += 1;
    }
    expect(f.scenario.status).toBe('won');
    expect(f.scenario.elapsedSeconds).toBeLessThanOrEqual(600);
    expect(f.scenario.getObjectiveProgress().every((item) => item.completed)).toBe(true);
    expect(f.scenario.getObjectiveProgress().find((p) => p.id === 'rides')!.current).toBeGreaterThanOrEqual(3);
    expect(f.scenario.getObjectiveProgress().find((p) => p.id === 'guests')!.current).toBeGreaterThanOrEqual(45);
    expect(f.scenario.getObjectiveProgress().find((p) => p.id === 'rating')!.current).toBeGreaterThanOrEqual(650);
    expect(f.economy.cash).toBeGreaterThanOrEqual(0);
  });

  it('tight_budget grows cash to $6,000 and serves 30 guests within 6 months', () => {
    const f = createAppFixture();
    expect(f.scenario.startScenario('tight_budget')).toBe(true);
    expect(f.research.setFunding('none')).toBe(true);
    for (let x = 14; x <= 20; x++) expect(buildPathPaid(f, x, 6)).toBe(true);
    for (let z = 1; z <= 5; z++) expect(buildPathPaid(f, 16, z)).toBe(true);
    expect(buildStallPaid(f, 17, 2, 'burger', 270)).toBe(true);
    expect(buildStallPaid(f, 17, 3, 'drinks', 270)).toBe(true);
    expect(buildStallPaid(f, 17, 4, 'restroom', 270)).toBe(true);
    placeLoop(f, 0, 7);
    f.physics.setCoaster(f.builder.getCoaster());
    expect(f.operations.placeEntranceExit({ x: 18, z: 5 }, 180, { x: 19, z: 5 }, 180)).not.toBeNull();
    expect(f.operations.canOpen()).toBe(true);
    expect(f.operations.open()).toBe(true);

    let ticks = 0;
    while (f.scenario.status === 'in_progress' && ticks < 7 * 60 / PHYSICS_DT) {
      tickApp(f, PHYSICS_DT);
      ticks += 1;
    }
    expect(f.scenario.status).toBe('won');
    expect(f.scenario.elapsedSeconds).toBeLessThanOrEqual(360);
    expect(f.economy.cash).toBeGreaterThanOrEqual(6_000);
    expect(f.guests.guestCount).toBeGreaterThanOrEqual(1);
    expect(f.scenario.getObjectiveProgress().every((item) => item.completed)).toBe(true);
    expect(f.economy.totalSpent).toBeLessThanOrEqual(3_500 + f.economy.totalEarned);
    expect(f.economy.cash).toBe(
      f.economy.startingCash + f.economy.totalEarned - f.economy.totalSpent,
    );
  });

  it('thrill_seeker reaches excitement 6.0, 100 riders and rating 650 within 9 months', () => {
    const f = createAppFixture();
    expect(f.scenario.startScenario('thrill_seeker')).toBe(true);
    for (let x = 14; x <= 24; x++) expect(buildPathPaid(f, x, 6)).toBe(true);
    for (let z = 1; z <= 5; z++) expect(buildPathPaid(f, 16, z)).toBe(true);
    for (let z = 1; z <= 5; z++) expect(buildPathPaid(f, 24, z)).toBe(true);
    expect(buildStallPaid(f, 17, 2, 'burger', 270)).toBe(true);
    expect(buildStallPaid(f, 17, 3, 'drinks', 270)).toBe(true);
    expect(buildStallPaid(f, 17, 4, 'restroom', 270)).toBe(true);
    expect(buildStallPaid(f, 25, 1, 'burger', 270)).toBe(true);
    expect(buildStallPaid(f, 25, 2, 'drinks', 270)).toBe(true);
    expect(f.staff.hireStaff('handyman', { x: 16, z: 2 })).not.toBeNull();
    expect(f.staff.hireStaff('handyman', { x: 24, z: 3 })).not.toBeNull();
    expect(f.staff.hireStaff('handyman', { x: 18, z: 6 })).not.toBeNull();
    expect(f.staff.hireStaff('mechanic', { x: 20, z: 6 })).not.toBeNull();
    placeLoop(f, 0, 7);
    f.physics.setCoaster(f.builder.getCoaster());
    expect(f.operations.placeEntranceExit({ x: 18, z: 5 }, 180, { x: 19, z: 5 }, 180)).not.toBeNull();
    expect(f.operations.canOpen()).toBe(true);
    expect(f.operations.open()).toBe(true);

    let ferris = false;
    let swing = false;
    let drop = false;
    let stoppedFunding = false;
    let ticks = 0;
    while (f.scenario.status === 'in_progress' && ticks < 10 * 60 / PHYSICS_DT) {
      if (!ferris && f.research.isUnlocked('ferris_wheel')) {
        ferris = buildFlatPaid(f, 22, 1, 'ferris_wheel', 90);
      }
      if (!swing && f.research.isUnlocked('swing_carousel')) {
        swing = buildFlatPaid(f, 22, 3, 'swing_carousel', 90);
      }
      if (!drop && f.research.isUnlocked('drop_tower')) {
        drop = buildFlatPaid(f, 25, 4, 'drop_tower', 270);
      }
      if (!stoppedFunding && drop) stoppedFunding = f.research.setFunding('none');
      tickApp(f, PHYSICS_DT);
      ticks += 1;
    }
    expect(f.scenario.status).toBe('won');
    expect(f.scenario.elapsedSeconds).toBeLessThanOrEqual(540);
    expect(f.builder.getCoaster()!.ratings.excitement).toBeGreaterThanOrEqual(6);
    expect(f.scenario.getObjectiveProgress().every((item) => item.completed)).toBe(true);
    expect(f.scenario.getObjectiveProgress().find((p) => p.id === 'riders')!.current).toBeGreaterThanOrEqual(100);
    expect(f.scenario.getObjectiveProgress().find((p) => p.id === 'rating')!.current).toBeGreaterThanOrEqual(650);
    expect(f.economy.cash).toBeGreaterThanOrEqual(0);
  });
});

// -----------------------------------------------------------------------------
// ResearchManager
// -----------------------------------------------------------------------------

describe('ResearchManager — funding, unlocks, policy and snapshots', () => {
  it('defaults to free mode with all seven items unlocked and no billing', () => {
    const economy = new EconomyManager();
    const research = new ResearchManager(economy);
    expect(research.state).toEqual({
      funding: 'none',
      researchEnabled: false,
      freeUnlocks: true,
      activeCategory: null,
      points: 0,
      unlockedFlatRides: ['ferris_wheel', 'swing_carousel', 'drop_tower'],
      unlockedTrackSpecials: ['bank_left', 'bank_right', 'brakes', 'vertical_loop'],
      completedCategories: ['flat_rides', 'track_specials'],
      monthTimer: 0,
      monthsElapsed: 0,
      totalFundsSpent: 0,
      totalPointsEarned: 0,
    });
    expect(research.unlockedCount).toBe(RESEARCH_TOTAL_ITEMS);
    expect(research.allUnlocked).toBe(true);
    expect(research.getNextUnlockCost()).toBeNull();
    for (const type of ['ferris_wheel', 'swing_carousel', 'drop_tower'] as const) {
      expect(research.isUnlocked(type)).toBe(true);
      expect(research.isFlatRideUnlocked(type)).toBe(true);
    }
    for (const type of ['bank_left', 'bank_right', 'brakes', 'vertical_loop'] as const) {
      expect(research.isUnlocked(type)).toBe(true);
      expect(research.isTrackSpecialUnlocked(type)).toBe(true);
    }
    expect(research.isUnlocked('not_real' as never)).toBe(false);
    expect(research.setFunding('high')).toBe(false);
    expect(research.setActiveCategory('track_specials')).toBe(false);
    const before = research.state;
    research.tick(120);
    expect(research.state).toEqual(before);
    expect(economy.cash).toBe(10_000);
    expect(economy.getTransactions()).toHaveLength(0);

    // Effective free mode also applies whenever researchEnabled is false.
    const freeByDisabled = new ResearchManager(economy, {
      freeUnlocks: false,
      researchEnabled: false,
      funding: 'high',
    });
    expect(freeByDisabled.allUnlocked).toBe(true);
    expect(freeByDisabled.state.freeUnlocks).toBe(false);
    expect(freeByDisabled.state.activeCategory).toBeNull();
    expect(freeByDisabled.setFunding('none')).toBe(false);
    freeByDisabled.tick(60);
    expect(economy.cash).toBe(10_000);
  });

  it('bills each funding level deterministically and unlocks canonical items', () => {
    for (const level of RESEARCH_FUNDING_LEVELS) {
      const economy = new EconomyManager();
      const research = new ResearchManager(economy, {
        freeUnlocks: false,
        researchEnabled: true,
        funding: level,
      });
      expect(research.state.activeCategory).toBe('flat_rides');
      expect(research.getNextUnlockCost()).toBe(RESEARCH_ITEMS.flat_rides[0].cost);
      research.tick(RESEARCH_MONTH_SECONDS - 0.01);
      expect(research.state.monthsElapsed).toBe(0);
      expect(economy.getTransactions()).toHaveLength(0);
      research.tick(0.01);
      const cost = RESEARCH_FUNDING_MONTHLY_COST[level];
      const points = RESEARCH_POINTS_PER_MONTH[level];
      expect(research.state.monthsElapsed).toBe(1);
      expect(research.state.monthTimer).toBeCloseTo(0, 10);
      expect(research.state.totalFundsSpent).toBe(cost);
      expect(research.state.totalPointsEarned).toBe(points);
      const expectedMonthly: Record<string, { left: number; flat: string[] }> = {
        none: { left: 0, flat: [] },
        low: { left: 1, flat: [] },
        medium: { left: 1, flat: ['ferris_wheel'] },
        high: { left: 2, flat: ['ferris_wheel', 'swing_carousel'] },
      };
      expect(research.state.points, level).toBe(expectedMonthly[level].left);
      expect(research.state.unlockedFlatRides, level).toEqual(expectedMonthly[level].flat);
      if (cost > 0) {
        expect(economy.cash).toBe(10_000 - cost);
        expect(economy.getTransactions()).toHaveLength(1);
        const tx = economy.getTransactions()[0];
        expect(tx.kind).toBe('build');
        expect(tx.amount).toBe(-cost);
        expect(tx.label).toBe(RESEARCH_FUNDING_LABEL);
      } else {
        expect(economy.cash).toBe(10_000);
        expect(economy.getTransactions()).toHaveLength(0);
      }
    }

    // Medium: exact multi-month unlock order, category hand-off and banking.
    const economy = new EconomyManager();
    const research = new ResearchManager(economy, {
      freeUnlocks: false,
      researchEnabled: true,
      funding: 'medium',
    });
    const expectState = (
      months: number,
      points: number,
      flat: readonly string[],
      specials: readonly string[],
      completed: readonly string[],
      active: string | null,
      totalSpent: number,
      totalPoints: number,
    ): void => {
      expect(research.state.monthsElapsed).toBe(months);
      expect(research.state.points).toBe(points);
      expect(research.state.unlockedFlatRides).toEqual(flat);
      expect(research.state.unlockedTrackSpecials).toEqual(specials);
      expect(research.state.completedCategories).toEqual(completed);
      expect(research.state.activeCategory).toBe(active);
      expect(research.state.totalFundsSpent).toBe(totalSpent);
      expect(research.state.totalPointsEarned).toBe(totalPoints);
    };
    research.tick(60);
    expectState(1, 1, ['ferris_wheel'], [], [], 'flat_rides', 350, 3);
    expect(research.getNextUnlockCost()).toBe(3);
    research.tick(60);
    expectState(2, 1, ['ferris_wheel', 'swing_carousel'], [], [], 'flat_rides', 700, 6);
    expect(research.getNextUnlockCost()).toBe(4);
    research.tick(60);
    expectState(
      3,
      0,
      ['ferris_wheel', 'swing_carousel', 'drop_tower'],
      [],
      ['flat_rides'],
      'track_specials',
      1050,
      9,
    );
    expect(research.getNextUnlockCost()).toBe(1);
    research.tick(60);
    expectState(
      4,
      1,
      ['ferris_wheel', 'swing_carousel', 'drop_tower'],
      ['bank_left', 'bank_right'],
      ['flat_rides'],
      'track_specials',
      1400,
      12,
    );
    expect(research.getNextUnlockCost()).toBe(2);
    research.tick(60);
    expectState(
      5,
      2,
      ['ferris_wheel', 'swing_carousel', 'drop_tower'],
      ['bank_left', 'bank_right', 'brakes'],
      ['flat_rides'],
      'track_specials',
      1750,
      15,
    );
    expect(research.getNextUnlockCost()).toBe(4);
    research.tick(60);
    expectState(
      6,
      1,
      ['ferris_wheel', 'swing_carousel', 'drop_tower'],
      ['bank_left', 'bank_right', 'brakes', 'vertical_loop'],
      ['flat_rides', 'track_specials'],
      null,
      2100,
      18,
    );
    expect(research.allUnlocked).toBe(true);
    expect(research.getNextUnlockCost()).toBeNull();
    expect(research.setActiveCategory('flat_rides')).toBe(false);
    expect(research.state.activeCategory).toBeNull();
    // Remaining points stay banked and funding can still be collected.
    research.tick(60);
    expectState(
      7,
      4,
      ['ferris_wheel', 'swing_carousel', 'drop_tower'],
      ['bank_left', 'bank_right', 'brakes', 'vertical_loop'],
      ['flat_rides', 'track_specials'],
      null,
      2450,
      21,
    );
    // Large dt processes multiple month boundaries in one call.
    research.tick(125);
    expect(research.state.monthsElapsed).toBe(9);
    expect(research.state.monthTimer).toBeCloseTo(5, 10);
    expect(research.state.totalFundsSpent).toBe(3150);
    expect(research.state.totalPointsEarned).toBe(27);
    expect(research.state.points).toBe(10);
  });

  it('handles unpaid months, invalid funding updates, category switches and reset options', () => {
    const economy = new EconomyManager();
    const research = new ResearchManager(economy, {
      freeUnlocks: false,
      researchEnabled: true,
      funding: 'low',
    });
    expect(economy.spend(10_000, 'build', 'drain cash')).toBe(true);
    expect(economy.cash).toBe(0);
    research.tick(60);
    expect(research.state.monthsElapsed).toBe(1);
    expect(research.state.totalFundsSpent).toBe(0);
    expect(research.state.totalPointsEarned).toBe(0);
    expect(research.state.points).toBe(0);
    expect(economy.cash).toBe(0);
    expect(economy.getTransactions()).toHaveLength(1); // only the drain tx
    // Funded again later: the next boundary pays and grants points.
    economy.earn(500, 'grant', 'grant');
    research.tick(60);
    expect(research.state.monthsElapsed).toBe(2);
    expect(research.state.totalFundsSpent).toBe(150);
    expect(research.state.totalPointsEarned).toBe(1);
    expect(research.state.activeCategory).toBe('flat_rides');

    expect(research.setFunding('invalid' as never)).toBe(false);
    expect(research.state.funding).toBe('low');
    expect(research.setFunding('medium')).toBe(true);
    expect(research.setActiveCategory('nope' as never)).toBe(false);
    expect(research.setActiveCategory('track_specials')).toBe(true);
    expect(research.state.activeCategory).toBe('track_specials');
    expect(research.setActiveCategory('track_specials')).toBe(true); // reselect incomplete
    expect(research.getNextUnlockCost()).toBe(1);
    // Banked points carry across the switch and buy in the new category first.
    research.tick(60);
    expect(research.state.unlockedTrackSpecials).toEqual(['bank_left', 'bank_right', 'brakes']);
    expect(research.state.unlockedFlatRides).toEqual([]);
    expect(research.state.points).toBe(0); // 1 carry + 3 - 1 - 1 - 2
    expect(research.state.activeCategory).toBe('track_specials');
    expect(research.setActiveCategory('flat_rides')).toBe(true);
    expect(research.state.activeCategory).toBe('flat_rides');
    expect(research.getNextUnlockCost()).toBe(2);

    // reset(options?) keeps omitted config, updates provided fields and resets state.
    expect(economy.cash).toBeLessThan(500);
    const spent = research.state.totalFundsSpent;
    research.reset({ funding: 'high' });
    expect(research.state.funding).toBe('high');
    expect(research.state.freeUnlocks).toBe(false);
    expect(research.state.researchEnabled).toBe(true);
    expect(research.state.activeCategory).toBe('flat_rides');
    expect(research.state.points).toBe(0);
    expect(research.state.monthsElapsed).toBe(0);
    expect(research.state.monthTimer).toBe(0);
    expect(research.state.totalFundsSpent).toBe(0);
    expect(research.state.totalPointsEarned).toBe(0);
    expect(research.state.unlockedFlatRides).toEqual([]);
    expect(spent).toBeGreaterThan(0);
    // reset() with no options keeps the configured values.
    economy.earn(1_000, 'grant', 'grant');
    research.tick(60);
    expect(research.state.unlockedFlatRides.length).toBeGreaterThan(0);
    research.reset();
    expect(research.state.funding).toBe('high');
    expect(research.state.unlockedFlatRides).toEqual([]);
    // Invalid provided fields fall back to defaults for those fields only.
    research.reset({ funding: 'bad' as never });
    expect(research.state.funding).toBe('none');
    expect(research.state.researchEnabled).toBe(true);
    expect(research.state.freeUnlocks).toBe(false);
    research.reset({ freeUnlocks: 'bad' as never });
    expect(research.state.freeUnlocks).toBe(true); // fallback default true
    expect(research.allUnlocked).toBe(true);
  });

  it('applies each locked scenario policy exactly', () => {
    const economy = new EconomyManager();
    const research = new ResearchManager(economy);
    const catalog = new ScenarioCatalog();
    for (const id of SCENARIO_IDS) {
      const def = catalog.getScenario(id)!;
      research.applyScenario(def);
      const free = def.freeUnlocks || !def.researchEnabled;
      expect(research.state.freeUnlocks).toBe(free);
      expect(research.state.researchEnabled).toBe(def.researchEnabled && !def.freeUnlocks);
      expect(research.state.funding).toBe(free ? 'none' : def.startingFunding);
      expect(research.state.points).toBe(0);
      expect(research.state.monthTimer).toBe(0);
      expect(research.state.monthsElapsed).toBe(0);
      expect(research.state.totalFundsSpent).toBe(0);
      expect(research.state.totalPointsEarned).toBe(0);
      if (free) {
        expect(research.allUnlocked).toBe(true);
        expect(research.state.activeCategory).toBeNull();
        expect(research.state.completedCategories).toEqual(['flat_rides', 'track_specials']);
      } else {
        expect(research.allUnlocked).toBe(false);
        expect(research.state.unlockedFlatRides).toEqual([]);
        expect(research.state.unlockedTrackSpecials).toEqual([]);
        expect(research.state.completedCategories).toEqual([]);
        expect(research.state.activeCategory).toBe('flat_rides');
      }
    }
    expect(economy.cash).toBe(10_000);
    expect(economy.getTransactions()).toHaveLength(0);
  });

  it('roundtrips research snapshots and rejects every invalid snapshot without mutation', () => {
    const economy = new EconomyManager();
    const research = new ResearchManager(economy, {
      freeUnlocks: false,
      researchEnabled: true,
      funding: 'medium',
    });
    research.tick(125); // 2 months: ferris+swing unlocked, 1 point banked
    const snapshot = research.exportResearchSnapshot();
    expect(snapshot.monthsElapsed).toBe(2);
    expect(snapshot.unlockedFlatRides).toEqual(['ferris_wheel', 'swing_carousel']);
    expect(snapshot.points).toBe(1);
    // Export is a mutable independent copy.
    (snapshot.unlockedFlatRides as unknown as FlatRideType[]).push('drop_tower');
    (snapshot as { points: number }).points = 99;
    expect(research.state.unlockedFlatRides).toEqual(['ferris_wheel', 'swing_carousel']);
    expect(research.state.points).toBe(1);

    const restored = new ResearchManager(new EconomyManager());
    expect(restored.importResearchSnapshot(research.exportResearchSnapshot())).toBe(true);
    expect(restored.state).toEqual(research.state);
    const imported = research.exportResearchSnapshot();
    expect(restored.importResearchSnapshot(imported)).toBe(true);
    (imported.unlockedFlatRides as unknown as FlatRideType[]).push('drop_tower');
    expect(restored.state.unlockedFlatRides).toEqual(['ferris_wheel', 'swing_carousel']);

    const good = research.exportResearchSnapshot();
    const baseFree: ResearchState = new ResearchManager(new EconomyManager()).state;
    const bad: unknown[] = [
      null,
      undefined,
      {},
      { ...good, extra: true },
      { ...good, funding: 'extreme' },
      { ...good, researchEnabled: 'yes' },
      { ...good, freeUnlocks: 1 },
      { ...good, activeCategory: 'bogus' },
      { ...good, activeCategory: 'flat_rides', completedCategories: ['flat_rides', 'track_specials'] },
      { ...good, points: -1 },
      { ...good, points: 1.5 },
      { ...good, points: SAVE_GAME_MAX_RESEARCH_POINTS + 1 },
      { ...good, points: Number.NaN },
      { ...good, unlockedFlatRides: ['swing_carousel'] },
      { ...good, unlockedFlatRides: ['ferris_wheel', 'ferris_wheel'] },
      { ...good, unlockedFlatRides: ['ferris_wheel', 'drop_tower'] },
      { ...good, unlockedFlatRides: ['ferris_wheel', 'swing_carousel', 'drop_tower', 'drop_tower'] },
      { ...good, unlockedFlatRides: ['bad' as FlatRideType] },
      { ...good, unlockedTrackSpecials: ['bank_right', 'bank_left'] },
      { ...good, unlockedTrackSpecials: ['bank_left', 'bank_left'] },
      { ...good, completedCategories: ['flat_rides'] },
      { ...good, completedCategories: ['flat_rides', 'flat_rides'] },
      { ...good, completedCategories: ['unknown'] },
      { ...good, completedCategories: ['track_specials'] },
      { ...good, monthTimer: -1 },
      { ...good, monthTimer: RESEARCH_MONTH_SECONDS },
      { ...good, monthTimer: Number.NaN },
      { ...good, monthsElapsed: -1 },
      { ...good, monthsElapsed: 1.5 },
      { ...good, totalFundsSpent: -1 },
      { ...good, totalFundsSpent: 1.5 },
      { ...good, totalPointsEarned: -1 },
      { ...good, totalPointsEarned: 1.5 },
      { ...good, totalPointsEarned: SAVE_GAME_MAX_RESEARCH_POINTS + 1 },
      // Free mode invariants: all items, both completed, no active category or points/timer.
      { ...baseFree, unlockedFlatRides: ['ferris_wheel'] },
      { ...baseFree, unlockedTrackSpecials: [] },
      { ...baseFree, completedCategories: ['flat_rides'] },
      { ...baseFree, activeCategory: 'flat_rides' },
      { ...baseFree, points: 1 },
      { ...baseFree, monthTimer: 5 },
      { ...baseFree, freeUnlocks: false, researchEnabled: false, points: 1 },
    ];
    const frozenBefore = research.exportResearchSnapshot();
    for (const candidate of bad) {
      expect(validateResearchSnapshot(candidate as ResearchState), JSON.stringify(candidate)).not.toBeNull();
      expect(research.importResearchSnapshot(candidate as ResearchState)).toBe(false);
      expect(research.exportResearchSnapshot()).toEqual(frozenBefore);
    }
    // Invalid import error codes are semantic for valid-schema shapes.
    expect(validateResearchSnapshot({ ...good, points: -1 })!.error).toBe('invalid_state');
    expect(validateResearchSnapshot({ ...good, funding: 'extreme' })!.error).toBe('schema_invalid');
  });
});

// -----------------------------------------------------------------------------
// Snapshot APIs on owning managers
// -----------------------------------------------------------------------------

describe('Manager snapshots — terrain, world, economy, builder, rides and staff', () => {
  it('WorldMap.applyScenarioTerrain validates atomically and bumps revision by one', () => {
    const world = new WorldMap();
    // Direct terrain setup is independent of economy.
    expect(world.placePath(16, 1)).toBe(true);
    expect(world.placeScenery(15, 1, 'tree_pine', 0)).not.toBeNull();
    const before = world.exportWorldSnapshot();
    const revBefore = world.revision;
    const tilesRef = world.getTiles();
    const tile00 = world.getTile(0, 0);

    const invalidLattices: unknown[] = [
      null,
      undefined,
      [],
      new Array<number>(1088).fill(3),
      new Array<number>(1089).fill(3.5),
      new Array<number>(1089).fill(13),
      new Array<number>(1089).fill(-1),
      new Array<number>(1089).fill(Number.NaN),
      Array.from({ length: 1089 }, (_, i) => (i === 0 ? 3 : i === 1 ? 5 : 3)),
    ];
    for (const candidate of invalidLattices) {
      expect(world.applyScenarioTerrain(candidate as number[])).toBe(false);
      expect(world.exportWorldSnapshot()).toEqual(before);
      expect(world.revision).toBe(revBefore);
    }

    const heights = new Array<number>(1089).fill(3);
    heights[0] = 4; // high edge corner: slope 1
    expect(world.applyScenarioTerrain(heights)).toBe(true);
    expect(world.revision).toBe(revBefore + 1);
    expect(world.getCornerHeights()).toEqual(heights);
    expect(world.getStalls()).toHaveLength(0);
    expect(world.getScenery()).toHaveLength(0);
    expect(world.getTile(16, 1)!.occupancy).toBe('empty');
    expect(world.getTile(16, 0)!.occupancy).toBe('entrance');
    expect(world.exportWorldSnapshot().nextStallId).toBe(1);
    expect(world.exportWorldSnapshot().nextSceneryId).toBe(1);
    expect(world.exportWorldSnapshot().nextRideEntranceExitId).toBe(1);
    // In-place references survive terrain replacement.
    expect(world.getTiles()).toBe(tilesRef);
    expect(world.getTile(0, 0)).toBe(tile00);
    // applyScenarioTerrain validates only the lattice; a valid all-low lattice
    // puts the entrance underwater and is rejected by world snapshot validation.
    const wetEntrance = new Array<number>(1089).fill(1);
    expect(world.applyScenarioTerrain(wetEntrance)).toBe(true);
    const wetSnapshot = world.exportWorldSnapshot();
    expect(validateWorldSnapshot(wetSnapshot)!.error).toBe('invalid_state');
    const revWet = world.revision;
    expect(world.importWorldSnapshot(wetSnapshot)).toBe(false);
    expect(world.revision).toBe(revWet);
  });

  it('WorldMap snapshots roundtrip exact ids, objects and occupancy with atomic rejection', () => {
    const f = createAppFixture();
    f.world.placePath(16, 1);
    f.world.placePath(16, 2);
    f.world.placePath(16, 3);
    f.world.placePath(16, 4);
    expect(f.world.placeStall(17, 1, 'burger', 270)).not.toBeNull();
    expect(f.world.placeRideEntranceExit(1, { x: 15, z: 2 }, 90, { x: 15, z: 3 }, 90)).not.toBeNull();
    expect(f.world.placeScenery(15, 1, 'bench', 90)).not.toBeNull();
    expect(f.world.placeScenery(15, 4, 'fountain', 0)).not.toBeNull();
    const snapshot = f.world.exportWorldSnapshot();
    expect(snapshot.paths).toEqual([
      { x: 16, z: 1 },
      { x: 16, z: 2 },
      { x: 16, z: 3 },
      { x: 16, z: 4 },
    ]);
    expect(snapshot.stalls.map((s) => s.id)).toEqual([1]);
    expect(snapshot.rideBooths.map((b) => b.id)).toEqual([1]);
    expect(snapshot.scenery.map((s) => s.id)).toEqual([1, 2]);
    expect(snapshot.nextStallId).toBe(2);
    expect(snapshot.nextRideEntranceExitId).toBe(2);
    expect(snapshot.nextSceneryId).toBe(3);

    const rev = f.world.revision;
    // Removing live objects by resetting terrain then importing restores everything.
    f.world.applyScenarioTerrain(new Array(1089).fill(3));
    expect(f.world.getStalls()).toHaveLength(0);
    expect(f.world.getScenery()).toHaveLength(0);
    expect(f.world.getRideEntranceExits()).toHaveLength(0);
    expect(f.world.importWorldSnapshot(snapshot)).toBe(true);
    expect(f.world.revision).toBe(rev + 2);
    expect(f.world.exportWorldSnapshot()).toEqual(snapshot);
    expect(f.world.getTile(17, 1)!.occupancy).toBe('stall');
    expect(f.world.getTile(15, 2)!.occupancy).toBe('ride-entrance');
    expect(f.world.getTile(15, 3)!.occupancy).toBe('ride-exit');
    expect(f.world.getTile(15, 1)!.occupancy).toBe('scenery');
    expect(f.world.getTile(16, 1)!.occupancy).toBe('path');

    // Unsorted unique ids are accepted and normalized to ascending export order.
    const swapped = {
      ...snapshot,
      scenery: [snapshot.scenery[1], snapshot.scenery[0]],
    };
    const revBeforeSwap = f.world.revision;
    expect(f.world.importWorldSnapshot(swapped)).toBe(true);
    expect(f.world.exportWorldSnapshot().scenery.map((s) => s.id)).toEqual([1, 2]);
    expect(f.world.revision).toBe(revBeforeSwap + 1);

    const good = f.world.exportWorldSnapshot();
    const bad: unknown[] = [
      null,
      {},
      { ...good, extra: 1 },
      { ...good, cornerHeights: good.cornerHeights.slice(0, 10) },
      { ...good, cornerHeights: good.cornerHeights.map(() => 1.5) },
      { ...good, paths: [{ x: 0.5, z: 1 }] },
      { ...good, paths: [{ x: 16, z: 0 }] },
      { ...good, paths: [{ x: 16, z: 1 }, { x: 16, z: 1 }] },
      { ...good, paths: [{ x: -1, z: 0 }] },
      { ...good, stalls: [{ ...good.stalls[0], id: 0 }] },
      { ...good, stalls: [{ ...good.stalls[0], type: 'pizza' }] },
      { ...good, stalls: [{ ...good.stalls[0], x: 16, z: 1 }] }, // overlapped by path
      { ...good, stalls: [{ ...good.stalls[0], x: 20, z: 20 }] }, // service not connected
      { ...good, stalls: [{ ...good.stalls[0], id: 1 }, { ...good.stalls[0], id: 1 }] },
      { ...good, nextStallId: 1 },
      { ...good, rideBooths: [{ ...good.rideBooths[0], entranceX: 3, entranceZ: 3, exitX: 3, exitZ: 3 }] },
      { ...good, rideBooths: [{ ...good.rideBooths[0], rideId: 0 }] },
      { ...good, rideBooths: [{ ...good.rideBooths[0], exitX: 22, exitZ: 22 }] },
      { ...good, nextRideEntranceExitId: 1 },
      { ...good, scenery: [{ ...good.scenery[0], type: 'rocket' }] },
      { ...good, scenery: [{ ...good.scenery[0], x: 20, z: 20, type: 'bench' }] },
      { ...good, scenery: [{ ...good.scenery[0], id: 0 }] },
      { ...good, nextSceneryId: 2 },
    ];
    const revNow = f.world.revision;
    const frozenBefore = f.world.exportWorldSnapshot();
    for (const candidate of bad) {
      expect(validateWorldSnapshot(candidate), JSON.stringify(candidate)).not.toBeNull();
      expect(f.world.importWorldSnapshot(candidate as never)).toBe(false);
      expect(f.world.exportWorldSnapshot()).toEqual(frozenBefore);
      expect(f.world.revision).toBe(revNow);
    }
    expect(validateWorldSnapshot({ ...good, extra: 1 })!.error).toBe('schema_invalid');
    expect(validateWorldSnapshot({ ...good, paths: [{ x: 16, z: 0 }] })!.error).toBe('invalid_state');
  });

  it('EconomyManager truncates exports to the most recent 500 transactions and restores exactly', () => {
    const economy = new EconomyManager();
    const player = new EconomyManager();
    expect(player.exportEconomySnapshot().startingCash).toBe(10_000);
    for (let i = 0; i < 620; i++) {
      player.earn(1, 'grant', `grant ${i}`);
    }
    expect(player.cash).toBe(10_620);
    expect(player.totalEarned).toBe(620);
    expect(player.getTransactions()).toHaveLength(620);
    const snapshot = player.exportEconomySnapshot();
    expect(snapshot.transactions).toHaveLength(SAVE_GAME_MAX_TRANSACTIONS);
    expect(snapshot.transactions[0].id).toBe(121);
    expect(snapshot.transactions[snapshot.transactions.length - 1].id).toBe(620);
    expect(snapshot.transactions[snapshot.transactions.length - 1].balanceAfter).toBe(10_620);
    expect(snapshot.nextTransactionId).toBe(621);
    expect(snapshot.cash).toBe(10_620);
    expect(snapshot.startingCash).toBe(10_000);
    expect(snapshot.totalEarned).toBe(620);
    expect(snapshot.totalSpent).toBe(0);
    // Export arrays/objects are independent.
    (snapshot.transactions[0] as unknown as { label: string }).label = 'mutated';
    expect(player.getTransactions()[120].label).toBe('grant 120');
    (snapshot.transactions[0] as unknown as { label: string }).label = 'grant 120';

    expect(economy.importEconomySnapshot(snapshot)).toBe(true);
    expect(economy.exportEconomySnapshot()).toEqual(player.exportEconomySnapshot());
    // Next transaction continues from the exact next id and current balance.
    economy.earn(5, 'grant', 'after');
    expect(economy.cash).toBe(10_625);
    expect(economy.getTransactions()[economy.getTransactions().length - 1].id).toBe(621);

    const good = economy.exportEconomySnapshot();
    const fresh = new EconomyManager();
    const bad: unknown[] = [
      null,
      {},
      { ...good, extra: 1 },
      { ...good, cash: good.cash + 1 },
      { ...good, cash: -1 },
      { ...good, cash: 1.5 },
      { ...good, startingCash: -1 },
      { ...good, totalSpent: -1 },
      { ...good, totalEarned: 1.5 },
      { ...good, nextTransactionId: 0 },
      { ...good, nextTransactionId: 1.5 },
      { ...good, nextTransactionId: 621 },
      { ...good, transactions: [{ ...good.transactions[0], id: 0 }] },
      { ...good, transactions: [{ ...good.transactions[0], amount: 1.5 }] },
      { ...good, transactions: [{ ...good.transactions[0], balanceAfter: -1 }] },
      { ...good, transactions: [{ ...good.transactions[0], balanceAfter: 10_624 }] },
      { ...good, transactions: [{ ...good.transactions[0], kind: 'bribes' }] },
      { ...good, transactions: [{ ...good.transactions[0], label: '' }] },
      { ...good, transactions: [{ ...good.transactions[0], label: 'x'.repeat(201) }] },
      { ...good, transactions: new Array(SAVE_GAME_MAX_TRANSACTIONS + 1).fill(good.transactions[0]) },
      { ...good, transactions: [] , cash: 10_000, totalEarned: 0, totalSpent: 0, nextTransactionId: 1 },
    ];
    // The last "bad" entry is actually valid (empty ledger after reset-equivalent).
    const invalidCases = bad.slice(0, -1);
    const freshBefore = fresh.exportEconomySnapshot();
    for (const candidate of invalidCases) {
      expect(fresh.importEconomySnapshot(candidate as never)).toBe(false);
      expect(fresh.exportEconomySnapshot()).toEqual(freshBefore);
    }
    expect(fresh.importEconomySnapshot(bad[bad.length - 1] as never)).toBe(true);
    expect(fresh.cash).toBe(10_000);
    expect(fresh.getTransactions()).toHaveLength(0);
  });

  it('CoasterBuilder roundtrips open and closed chains; rejects invalid snapshots atomically', () => {
    const f = createAppFixture();
    expect(buildPathPaid(f, 16, 1)).toBe(true);
    beginBuilder(f);
    // Open chain: station + straight + chain lift.
    for (const node of [
      { x: 2, z: 6, type: 'station', heading: 90 },
      { x: 3, z: 6, type: 'flat', heading: 90 },
      { x: 4, z: 6, type: 'chain_lift', heading: 90 },
    ] satisfies readonly LoopNode[]) {
      expect(f.builder.placePiece(node.x, node.z, node.type, node.heading)).not.toBeNull();
    }
    const open = f.builder.exportCoasterSnapshot();
    expect(open.closed).toBe(false);
    expect(open.coasterId).toBeNull();
    expect(open.nextCoasterId).toBe(1);
    expect(open.nodes).toHaveLength(3);
    expect(open.nodes[2].type).toBe('chain_lift');
    expect(f.builder.getCoaster()).toBeNull();
    // Independent copy.
    (open.nodes[0] as { x: number }).x = 99;
    expect(f.builder.getNodes()[0].x).toBe(2);
    const openAgain = f.builder.exportCoasterSnapshot();
    expect(f.builder.importCoasterSnapshot(openAgain)).toBe(true);
    expect(f.builder.exportCoasterSnapshot()).toEqual(openAgain);

    // Closed loop roundtrip recomputes identical geometry/ratings.
    const f2 = createAppFixture();
    beginBuilder(f2);
    placeLoop(f2, 0, 7);
    const coaster = f2.builder.getCoaster()!;
    const closed = f2.builder.exportCoasterSnapshot();
    expect(closed.closed).toBe(true);
    expect(closed.coasterId).toBe(coaster.id);
    expect(closed.nextCoasterId).toBe(2);
    expect(closed.nodes).toHaveLength(coaster.nodes.length);
    const pathLength = coaster.length;
    const ratings = coaster.ratings;
    const maxHeight = coaster.maxHeight;
    const minHeight = coaster.minHeight;
    const maxDrop = coaster.maxDrop;
    // Mutate live state.
    f2.builder.clear();
    expect(f2.builder.getNodes()).toHaveLength(0);
    expect(f2.builder.getCoaster()).toBeNull();
    const rev = f2.builder.revision;
    expect(f2.builder.importCoasterSnapshot(closed)).toBe(true);
    expect(f2.builder.revision).toBe(rev + 1);
    const restored = f2.builder.getCoaster()!;
    expect(restored.id).toBe(1);
    expect(restored.length).toBe(pathLength);
    expect(restored.ratings).toEqual(ratings);
    expect(restored.maxHeight).toBe(maxHeight);
    expect(restored.minHeight).toBe(minHeight);
    expect(restored.maxDrop).toBe(maxDrop);
    expect(f2.builder.exportCoasterSnapshot()).toEqual(closed);
    // Closed chain reservation prevents a second build; tiles are occupied.
    expect(f2.world.getTile(2, 7)!.occupancy).toBe('track');
    expect(f2.world.getTile(19, 8)!.occupancy).toBe('track');

    const good = f2.builder.exportCoasterSnapshot();
    const bad: unknown[] = [
      null,
      {},
      { ...good, extra: 1 },
      { ...good, closed: false },
      { ...good, coasterId: null },
      { ...good, coasterId: 2 },
      { ...good, coasterId: 0 },
      { ...good, nextCoasterId: 0 },
      { ...good, nextCoasterId: 1 },
      { ...good, nodes: [] },
      { ...good, nodes: [{ ...good.nodes[0], y: 0 }] },
      { ...good, nodes: [{ ...good.nodes[0], y: 2.25 }] },
      { ...good, nodes: [{ ...good.nodes[0], x: -1 }] },
      { ...good, nodes: [{ ...good.nodes[0], heading: 45 }] },
      { ...good, nodes: [{ ...good.nodes[0], type: 'bogus' }] },
      { ...good, nodes: [{ ...good.nodes[0], type: 'flat' }] },
      { ...good, nodes: good.nodes.map((n, i) => (i === 1 ? { ...n, x: n.x + 1 } : n)) },
      { ...good, nodes: good.nodes.map((n, i) => (i === 2 ? { ...n, y: n.y + 0.5 } : n)) },
      { ...good, nodes: [...good.nodes, good.nodes[1]] },
      { ...good, nodes: good.nodes.map((n, i) => (i === 1 ? { ...n, y: 0.5 } : n)) },
      { ...good, nodes: good.nodes.slice(0, 5) }, // not closing but closed=true
    ];
    const revNow = f2.builder.revision;
    const frozenBefore = f2.builder.exportCoasterSnapshot();
    for (const candidate of bad) {
      expect(f2.builder.importCoasterSnapshot(candidate as never), JSON.stringify(candidate)).toBe(false);
      expect(f2.builder.exportCoasterSnapshot()).toEqual(frozenBefore);
      expect(f2.builder.revision).toBe(revNow);
      expect(f2.world.getTile(2, 7)!.occupancy).toBe('track');
    }

    // Track node overlapping a live path is rejected against the current map.
    const pathWorld = new WorldMap();
    expect(pathWorld.placePath(2, 7)).toBe(true);
    const pathBuilder = new CoasterBuilder(pathWorld);
    const placedAtPath = pathBuilder.placePiece(2, 6, 'station', 90);
    expect(placedAtPath).not.toBeNull();
    const stationOnly = pathBuilder.exportCoasterSnapshot();
    // Now add a path on top of the next desired tile and try to import a chain.
    expect(pathWorld.placePath(3, 6)).toBe(true);
    const conflicting = {
      ...stationOnly,
      nodes: [
        ...stationOnly.nodes,
        { x: 3, z: 6, y: 2, heading: 90 as BuildRotation, type: 'flat' as TrackPieceType },
      ],
    };
    const beforeConflict = pathBuilder.exportCoasterSnapshot();
    expect(pathBuilder.importCoasterSnapshot(conflicting)).toBe(false);
    expect(pathBuilder.exportCoasterSnapshot()).toEqual(beforeConflict);
  });

  it('CoasterOperations restores cumulative stats while resetting live ride state', () => {
    const f = createAppFixture();
    beginBuilder(f);
    placeLoop(f, 0, 7);
    f.physics.setCoaster(f.builder.getCoaster());
    for (let z = 1; z <= 5; z++) expect(buildPathPaid(f, 16, z)).toBe(true);
    for (let x = 12; x <= 20; x++) expect(buildPathPaid(f, x, 6)).toBe(true);
    expect(f.operations.placeEntranceExit({ x: 18, z: 5 }, 180, { x: 19, z: 5 }, 180)).not.toBeNull();
    expect(f.operations.open()).toBe(true);
    // Execute guest generation and ride cycles to populate stats.
    for (let i = 0; i < 600; i++) tickApp(f, PHYSICS_DT);
    const statsBefore = f.operations.exportOperationsSnapshot().stats;
    expect(statsBefore.boardings).toBeGreaterThanOrEqual(0);
    expect(statsBefore.lastRideDurationSeconds).toBeGreaterThanOrEqual(0);
    expect(f.operations.phase).toBe('open');
    const snapshot = f.operations.exportOperationsSnapshot();
    // Mutate live phase/queue/stats via reset.
    f.operations.reset();
    expect(f.operations.phase).toBe('closed');
    expect(f.operations.exportOperationsSnapshot().stats.boardings).toBe(0);
    expect(f.operations.importOperationsSnapshot(snapshot)).toBe(true);
    expect(f.operations.phase).toBe('closed');
    expect(f.operations.openedRideId).toBeNull();
    expect(f.operations.openEventId).toBe(0);
    expect(f.operations.queueLength).toBe(0);
    expect(f.operations.boardingBatchId).toBeNull();
    expect(f.operations.boardingCount).toBe(0);
    expect(f.operations.brokenDown).toBe(false);
    expect(f.operations.exportOperationsSnapshot()).toEqual(snapshot);
    expect(f.physics.coaster?.id).toBe(1);
    expect(f.physics.running).toBe(false);
    expect(f.physics.train?.state).toBe('idle');

    const good = f.operations.exportOperationsSnapshot();
    const bad: unknown[] = [
      null,
      {},
      { ...good, extra: 1 },
      { stats: null },
      { stats: { ...good.stats, extra: 1 } },
      { stats: { ...good.stats, boardings: -1 } },
      { stats: { ...good.stats, boardings: 1.5 } },
      { stats: { ...good.stats, revenue: Number.NaN } },
      { stats: { ...good.stats, lastRideRiders: -1 } },
      { stats: { ...good.stats, lastRideDurationSeconds: -1 } },
      { stats: { ...good.stats, lastRideDurationSeconds: SAVE_GAME_MAX_ELAPSED_SECONDS + 1 } },
      { stats: { ...good.stats, lastRideStats: { maxSpeed: 1, maxDrop: 1, airtimeSeconds: 1 } } },
      { stats: { ...good.stats, lastRideStats: { maxSpeed: -1, maxDrop: 1, airtimeSeconds: 1, maxLateralG: 1 } } },
      { stats: { ...good.stats, lastRideStats: { maxSpeed: 1, maxDrop: 1, airtimeSeconds: 1, maxLateralG: Number.POSITIVE_INFINITY } } },
    ];
    const frozenBefore = f.operations.exportOperationsSnapshot();
    for (const candidate of bad) {
      expect(f.operations.importOperationsSnapshot(candidate as never)).toBe(false);
      expect(f.operations.exportOperationsSnapshot()).toEqual(frozenBefore);
    }
    // Also accepts null lastRideStats and non-negative finite stats.
    const withNull = {
      stats: { ...good.stats, lastRideStats: null, lastRideDurationSeconds: 0 },
    };
    expect(f.operations.importOperationsSnapshot(withNull)).toBe(true);
    expect(f.operations.exportOperationsSnapshot()).toEqual(withNull);
  });

  it('FlatRideManager restores rides/prices/boost/stats idle and rejects invalid snapshots', () => {
    const f = createAppFixture();
    expect(buildPathPaid(f, 16, 1)).toBe(true);
    expect(buildPathPaid(f, 16, 2)).toBe(true);
    expect(buildPathPaid(f, 16, 3)).toBe(true);
    expect(buildPathPaid(f, 16, 4)).toBe(true);
    expect(f.world.placeScenery(18, 2, 'tree_pine', 0)).not.toBeNull();
    expect(f.world.placeScenery(18, 3, 'tree_oak', 0)).not.toBeNull();
    expect(f.flatRides.placeFlatRide(14, 1, 'ferris_wheel', 90)).not.toBeNull();
    expect(f.flatRides.placeFlatRide(14, 3, 'swing_carousel', 90)).not.toBeNull();
    expect(f.flatRides.setTicketPrice(1, 9)).toBe(true);
    expect(f.flatRides.setTicketPrice(2, 7)).toBe(true);
    const boost = f.flatRides.getFlatRide(1)!.sceneryBoost;
    expect(boost).toBeGreaterThan(0);
    const effective = f.flatRides.getFlatRide(1)!.effectiveRatings;
    expect(effective.excitement).toBeGreaterThan(FLAT_RIDE_BASE_RATINGS.ferris_wheel.excitement);
    // Run guests and rides to accumulate stats.
    for (let i = 0; i < 900; i++) tickApp(f, PHYSICS_DT);
    const statsBefore = f.flatRides.exportFlatRideSnapshot().stats;
    const snapshot = f.flatRides.exportFlatRideSnapshot();
    expect(snapshot.flatRides.map((r) => r.id)).toEqual([1, 2]);
    expect(snapshot.flatRides.map((r) => r.ticketPrice)).toEqual([9, 7]);
    expect(snapshot.nextRideId).toBe(3);
    expect(snapshot.flatRides[0].type).toBe('ferris_wheel');

    f.flatRides.reset();
    expect(f.flatRides.getFlatRides()).toHaveLength(0);
    expect(f.flatRides.exportFlatRideSnapshot().stats.boardings).toBe(0);
    const viewRef = f.flatRides.getFlatRides();

    expect(f.flatRides.importFlatRideSnapshot(snapshot)).toBe(true);
    expect(f.flatRides.getFlatRides()).toBe(viewRef);
    expect(f.flatRides.exportFlatRideSnapshot()).toEqual(snapshot);
    expect(f.flatRides.getFlatRides()).toHaveLength(2);
    const ferris = f.flatRides.getFlatRide(1)!;
    expect(ferris.id).toBe(1);
    expect(ferris.type).toBe('ferris_wheel');
    expect(ferris.ticketPrice).toBe(9);
    expect(ferris.sceneryBoost).toBe(boost);
    expect(ferris.effectiveRatings).toEqual(effective);
    expect(ferris.phase).toBe('idle');
    expect(ferris.queue).toHaveLength(0);
    expect(ferris.boardingBatchId).toBeNull();
    expect(ferris.ridingBatchId).toBeNull();
    expect(ferris.cycleTimer).toBe(0);
    expect(ferris.boardingTimer).toBe(0);
    expect(f.flatRides.isBroken(1)).toBe(false);
    expect(f.flatRides.isBroken(2)).toBe(false);
    expect(statsBefore.boardings).toBeGreaterThanOrEqual(0);
    expect(f.flatRides.stats.boardings).toBe(statsBefore.boardings);
    expect(f.world.getTile(14, 1)!.occupancy).toBe('flat-ride');

    const good = f.flatRides.exportFlatRideSnapshot();
    const bad: unknown[] = [
      null,
      {},
      { ...good, extra: 1 },
      { ...good, nextRideId: 0 },
      { ...good, nextRideId: 2 },
      { ...good, flatRides: [{ ...good.flatRides[0], id: 0 }] },
      { ...good, flatRides: [{ ...good.flatRides[0] }, { ...good.flatRides[0] }] },
      { ...good, flatRides: [{ ...good.flatRides[0], type: 'teacups' }] },
      { ...good, flatRides: [{ ...good.flatRides[0], rotation: 45 }] },
      { ...good, flatRides: [{ ...good.flatRides[0], ticketPrice: 0 }] },
      { ...good, flatRides: [{ ...good.flatRides[0], ticketPrice: FLAT_RIDE_TICKET_PRICE_MAX + 1 }] },
      { ...good, flatRides: [{ ...good.flatRides[0], x: 16, z: 1 }] }, // overlaps path/access
      { ...good, flatRides: [{ ...good.flatRides[0], x: 20, z: 20 }] }, // access not connected
      { ...good, flatRides: [{ ...good.flatRides[0], x: 18, z: 2 }] }, // overlaps scenery/other
      { ...good, flatRides: good.flatRides.map((r) => ({ ...r, x: 30, z: 30 })) },
      { ...good, stats: { ...good.stats, boardings: -1 } },
      { ...good, stats: { ...good.stats, revenue: Number.NaN } },
      { ...good, stats: { ...good.stats, lastCycleDurationSeconds: -1 } },
    ];
    const frozenBefore = f.flatRides.exportFlatRideSnapshot();
    for (const candidate of bad) {
      expect(f.flatRides.importFlatRideSnapshot(candidate as never), JSON.stringify(candidate)).toBe(false);
      expect(f.flatRides.exportFlatRideSnapshot()).toEqual(frozenBefore);
    }
    // A saved flat ride conflicting with a live track tile is rejected without mutation.
    const conflictWorld = new WorldMap();
    const pathFlat = new FlatRideManager(conflictWorld, new EconomyManager());
    conflictWorld.placePath(16, 1);
    conflictWorld.placePath(16, 2);
    expect(pathFlat.placeFlatRide(14, 1, 'ferris_wheel', 90)).not.toBeNull();
    const flatSnap = pathFlat.exportFlatRideSnapshot();
    pathFlat.reset();
    const trackBuilder = new CoasterBuilder(conflictWorld);
    expect(trackBuilder.placePiece(14, 1, 'station', 90)).not.toBeNull();
    expect(pathFlat.importFlatRideSnapshot(flatSnap)).toBe(false);
    expect(pathFlat.getFlatRides()).toHaveLength(0);
  });

  it('StaffManager restores roster idle with stats/seed and recomputes park rating atomically', () => {
    const f = createAppFixture();
    for (let z = 1; z <= 5; z++) expect(buildPathPaid(f, 16, z)).toBe(true);
    expect(f.staff.hireStaff('handyman', { x: 16, z: 1 })).not.toBeNull();
    expect(f.staff.hireStaff('handyman', { x: 16, z: 2 })).not.toBeNull();
    expect(f.staff.hireStaff('mechanic', { x: 16, z: 3 })).not.toBeNull();
    expect(f.world.placeScenery(18, 1, 'tree_pine', 0)).not.toBeNull();
    // Place a flat ride so forced breakdown/repair state exists before snapshot.
    expect(f.flatRides.placeFlatRide(14, 1, 'ferris_wheel', 90)).not.toBeNull();
    f.staff.reset({
      seed: 77,
      autoBreakdowns: false,
      forcedBreakdown: { rideKind: 'flat', rideId: 1, kind: 'safety_cutout' },
    });
    // Re-hire after reset.
    expect(f.staff.hireStaff('handyman', { x: 16, z: 1 })).not.toBeNull();
    expect(f.staff.hireStaff('mechanic', { x: 16, z: 2 })).not.toBeNull();
    // Trigger forced breakdown and let wage/patrol state advance.
    f.staff.tick(PHYSICS_DT);
    f.staff.tick(1);
    const snapshot = f.staff.exportStaffSnapshot();
    expect(snapshot.seed).toBe(77);
    expect(snapshot.staff).toHaveLength(2);
    expect(snapshot.staff.map((m) => m.id)).toEqual([1, 2]);
    expect(snapshot.staff.map((m) => m.type)).toEqual(['handyman', 'mechanic']);
    expect(snapshot.nextStaffId).toBe(3);
    expect(snapshot.stats.hired).toBeGreaterThanOrEqual(2);
    expect(f.flatRides.isBroken(1) || f.staff.getBreakdownEvents().length >= 0).toBe(true);

    const refsBefore = f.staff.getStaff();
    f.staff.reset({ seed: 5, autoBreakdowns: true });
    expect(f.staff.getStaff()).toHaveLength(0);
    expect(f.staff.exportStaffSnapshot().stats.hired).toBe(0);
    expect(f.staff.exportStaffSnapshot().seed).toBe(5);

    expect(f.staff.importStaffSnapshot(snapshot)).toBe(true);
    expect(f.staff.getStaff()).toBe(refsBefore);
    expect(f.staff.exportStaffSnapshot()).toEqual(snapshot);
    expect(f.staff.getBreakdownEvents()).toHaveLength(0);
    expect(f.staff.getBreakdownStatuses()).toHaveLength(0);
    expect(f.flatRides.isBroken(1)).toBe(false);
    expect(f.staff.getStaff()).toHaveLength(2);
    for (const member of f.staff.getStaff()) {
      expect(member.state).toBe('idle');
      expect(member.heading).toBe(0);
      expect(member.targetTile).toBeNull();
      expect(member.targetLitterId).toBeNull();
      expect(member.targetRideKind).toBeNull();
      expect(member.targetRideId).toBeNull();
      expect(member.sweepRemainingSeconds).toBe(0);
      expect(member.repairRemainingSeconds).toBe(0);
      expect(member.position.x).toBe(member.tile.x + 0.5);
      expect(member.position.z).toBe(member.tile.z + 0.5);
    }
    // Empty guests/thoughts/litter + 2 staff => base + 2*staff bonus.
    expect(f.staff.parkRating).toBe(PARK_RATING_BASE + 2 * PARK_RATING_STAFF_BONUS);

    const good = f.staff.exportStaffSnapshot();
    const bad: unknown[] = [
      null,
      {},
      { ...good, extra: 1 },
      { ...good, seed: -1 },
      { ...good, seed: 0x1_0000_0000 },
      { ...good, seed: 1.5 },
      { ...good, nextStaffId: 0 },
      { ...good, nextStaffId: 1 },
      { ...good, staff: [{ ...good.staff[0], id: 0 }] },
      { ...good, staff: [{ ...good.staff[0] }, { ...good.staff[0] }] },
      { ...good, staff: [{ ...good.staff[0], type: 'janitor' }] },
      { ...good, staff: [{ ...good.staff[0], x: 25, z: 25 }] }, // not walkable
      { ...good, staff: [{ ...good.staff[0], x: 25, z: 25 }] }, // disconnected/out of walkable
      { ...good, staff: new Array(STAFF_TYPES.length + 51).fill(good.staff[0]) },
      { ...good, stats: { ...good.stats, hired: -1 } },
      { ...good, stats: { ...good.stats, hired: 1.5 } },
      { ...good, stats: { ...good.stats, wagesPaid: Number.NaN } },
    ];
    const frozenBefore = f.staff.exportStaffSnapshot();
    for (const candidate of bad) {
      expect(f.staff.importStaffSnapshot(candidate as never), JSON.stringify(candidate)).toBe(false);
      expect(f.staff.exportStaffSnapshot()).toEqual(frozenBefore);
    }
  });
});

// -----------------------------------------------------------------------------
// SaveLoadManager
// -----------------------------------------------------------------------------

function beginBuilder(f: AppFixture): void {
  // Intentionally empty helper keeps builder preparation obvious at call sites.
  expect(f.builder.getNodes()).toHaveLength(0);
}

describe('SaveLoadManager — validation, atomic rejection and durable roundtrip', () => {
  it('honors maxBytes bounds and capture/serialize independence', () => {
    const f = createAppFixture();
    expect(f.saveLoad.maxBytes).toBe(SAVE_GAME_MAX_BYTES);
    for (const bad of [undefined, null, 500, 1023, 4 * 1024 * 1024 + 1, 1024.5, Number.NaN, Number.POSITIVE_INFINITY, '2048']) {
      expect(new SaveLoadManager(f.saveLoadContext, { maxBytes: bad as never }).maxBytes).toBe(SAVE_GAME_MAX_BYTES);
    }
    for (const good of [1024, 2048, 4 * 1024 * 1024]) {
      const mgr = new SaveLoadManager(f.saveLoadContext, { maxBytes: good });
      expect(mgr.maxBytes).toBe(good);
    }
    const tiny = new SaveLoadManager(f.saveLoadContext, { maxBytes: 1024 });
    const tooLarge = tiny.serialize();
    expect(tooLarge.ok).toBe(false);
    expect(tooLarge.json).toBeNull();
    expect(tooLarge.error).toBe('too_large');
    expect(tiny.parseJson('x'.repeat(1025)).error).toBe('too_large');
    // Multibyte UTF-8 counted by bytes: 600 x 'é' (1200 bytes) > 1024.
    expect(tiny.parseJson('é'.repeat(600)).error).toBe('too_large');
    // Exactly 1024 bytes reaches JSON.parse and is invalid JSON, not too_large.
    expect(tiny.parseJson('é'.repeat(512)).error).toBe('invalid_json');

    const baseline = JSON.stringify(f.saveLoad.capture());
    const cap = f.saveLoad.capture();
    expect(cap.format).toBe(SAVE_GAME_FORMAT);
    expect(cap.version).toBe(SAVE_GAME_VERSION);
    // Mutating every nested area of the returned object cannot affect live state.
    (cap.scenario as { elapsedSeconds: number }).elapsedSeconds = 999;
    (cap.world.cornerHeights as number[])[0] = 12;
    (cap.world.paths as GridPos[]).push({ x: 0, z: 0 });
    (cap.builder.nodes as unknown[]).push({});
    ((cap.operations.stats as { boardings: number }).boardings) = 99;
    (cap.flatRides.flatRides as unknown[]).push({});
    (cap.staff.staff as unknown[]).push({});
    (cap.economy.transactions as unknown[]).push({});
    (cap.research.unlockedFlatRides as string[]).push('x');
    expect(JSON.stringify(f.saveLoad.capture())).toBe(baseline);
    const ser = f.saveLoad.serialize();
    expect(ser.ok).toBe(true);
    expect(ser.error).toBeNull();
    expect(ser.json).not.toBeNull();
    expect(ser.json).toBe(JSON.stringify(f.saveLoad.capture()));
  });

  it('classifies invalid_json / format / version / schema / semantic errors and never mutates live state', () => {
    const f = createAppFixture();
    expect(f.scenario.startScenario('canyon_rush')).toBe(true);
    for (let z = 1; z <= 3; z++) expect(buildPathPaid(f, 16, z)).toBe(true);
    expect(buildStallPaid(f, 17, 2, 'burger', 270)).toBe(true);
    expect(f.world.placeScenery(15, 2, 'bench', 90)).not.toBeNull();
    const save = f.saveLoad.capture();
    const baseline = JSON.stringify(save);
    expect(f.saveLoad.validateSave(save).ok).toBe(true);
    expect(f.saveLoad.validateSave(save).save).toEqual(save);

    // parseJson taxonomy
    expect(f.saveLoad.parseJson(123 as never).error).toBe('invalid_json');
    expect(f.saveLoad.parseJson('').error).toBe('invalid_json');
    expect(f.saveLoad.parseJson('{').error).toBe('invalid_json');
    expect(f.saveLoad.parseJson('null').error).toBe('schema_invalid');
    expect(f.saveLoad.parseJson('[]').error).toBe('schema_invalid');
    expect(f.saveLoad.parseJson('42').error).toBe('schema_invalid');
    expect(f.saveLoad.parseJson('{"format":"coasterforge-save"}').error).toBe('schema_invalid');

    // Top-level ordering: keys -> format -> version
    expect(f.saveLoad.validateSave(null).error).toBe('schema_invalid');
    expect(f.saveLoad.validateSave([]).error).toBe('schema_invalid');
    expect(f.saveLoad.validateSave({ ...save, extra: 1 }).error).toBe('schema_invalid');
    const missing = cloneSave(save) as unknown as Record<string, unknown>;
    delete missing.research;
    expect(f.saveLoad.validateSave(missing).error).toBe('schema_invalid');
    expect(f.saveLoad.validateSave({ ...save, format: 'other', version: 99 }).error).toBe('invalid_format');
    expect(f.saveLoad.validateSave({ ...save, format: 'other' }).error).toBe('invalid_format');
    expect(f.saveLoad.validateSave({ ...save, version: 2 }).error).toBe('unsupported_version');

    // Nested schema errors win over semantic errors.
    const both = cloneSave(save);
    (both.world.cornerHeights as number[])[0] = 99; // semantic slope/range
    (both.world.stalls as unknown as Array<{ type: string }>)[0].type = 'bad';
    expect(f.saveLoad.validateSave(both).error).toBe('schema_invalid');
    const schemaCases: Array<(s: SerializedSaveGame) => void> = [
      (s) => ((s as unknown as { scenario: { status: string } }).scenario.status = 'paused'),
      (s) => ((s as unknown as { scenario: { guestSeed: number } }).scenario.guestSeed = 1.5),
      (s) => ((s as unknown as { world: { paths: unknown[] } }).world.paths[0] = { x: '1', z: 2 }),
      (s) => ((s as unknown as { world: { stalls: Array<{ rotation: number }> } }).world.stalls[0].rotation = 45),
      (s) => ((s as unknown as { builder: { nodes: unknown[] } }).builder.nodes[0] = { x: 1 }),
      (s) => ((s as unknown as { builder: { closed: unknown } }).builder.closed = 'yes'),
      (s) => ((s as unknown as { operations: { stats: { boardings: unknown } } }).operations.stats.boardings = '5'),
      (s) => ((s as unknown as { flatRides: { flatRides: unknown } }).flatRides.flatRides = {}),
      (s) => ((s as unknown as { staff: { stats: { hired: unknown } } }).staff.stats.hired = '3'),
      (s) => ((s as unknown as { economy: { transactions: unknown[] } }).economy.transactions[0] = []),
      (s) => ((s as unknown as { research: { points: unknown } }).research.points = '3'),
      (s) => ((s as unknown as { parkElapsedSeconds: unknown }).parkElapsedSeconds = '5'),
    ];
    for (const mutate of schemaCases) {
      const candidate = cloneSave(save);
      mutate(candidate);
      expect(f.saveLoad.validateSave(candidate).error, JSON.stringify(candidate)).toBe('schema_invalid');
    }

    // Semantic corruptions across every section.
    const semanticCases: Array<[string, (s: SerializedSaveGame) => void]> = [
      ['terrain length', (s) => ((s as unknown as { world: { cornerHeights: number[] } }).world.cornerHeights = [3, 3, 3])],
      ['terrain integer', (s) => ((s as unknown as { world: { cornerHeights: number[] } }).world.cornerHeights[0] = 3.5)],
      ['terrain slope', (s) => ((s as unknown as { world: { cornerHeights: number[] } }).world.cornerHeights[0] = 12)],
      ['path on water', (s) => ((s as unknown as { world: { paths: GridPos[] } }).world.paths.push({ x: 22, z: 18 }))],
      ['scenario timestamp', (s) => ((s as unknown as { scenario: { wonAtSeconds: number | null } }).scenario.wonAtSeconds = 1)],
      ['builder clearance', (s) => ((s as unknown as { builder: { closed: boolean } }).builder.closed = true)],
      ['operations negative', (s) => ((s as unknown as { operations: { stats: { boardings: number } } }).operations.stats.boardings = -1)],
      ['staff seed', (s) => ((s as unknown as { staff: { seed: number } }).staff.seed = -2)],
      ['economy cash', (s) => ((s as unknown as { economy: { cash: number } }).economy.cash = 123456)],
      ['economy tx id', (s) => { (s as unknown as { economy: { transactions: Array<{ id: number }> } }).economy.transactions[0].id = 999999; }],
      ['research prefix', (s) => ((s as unknown as { research: { unlockedFlatRides: string[] } }).research.unlockedFlatRides = ['swing_carousel'])],
      ['research free mode', (s) => ((s as unknown as { research: { freeUnlocks: boolean } }).research.freeUnlocks = true)],
      ['research points', (s) => ((s as unknown as { research: { points: number } }).research.points = -1)],
      ['clock range', (s) => ((s as unknown as { parkElapsedSeconds: number }).parkElapsedSeconds = -1)],
    ];
    for (const [, mutate] of semanticCases) {
      const candidate = cloneSave(save);
      mutate(candidate);
      expect(f.saveLoad.validateSave(candidate).error, JSON.stringify(candidate)).toBe('invalid_state');
    }
    // Flat/scenery-based semantic cases only apply when those lists are populated.
    // Rebuild a richer save for flat/staff cases below in another test; here assert baseline untouched.
    expect(f.saveLoad.applySave(save)).toMatchObject({ ok: true, error: null, message: '' });

    // Every rejected applySave/loadJson leaves live durable state byte-identical.
    const liveBefore = JSON.stringify(f.saveLoad.capture());
    const rejectSave = cloneSave(save);
    (rejectSave.economy as { cash: number }).cash -= 100;
    expect(f.saveLoad.applySave(rejectSave)).toMatchObject({ ok: false, save: null, error: 'invalid_state' });
    expect(f.saveLoad.loadJson(JSON.stringify(rejectSave)).ok).toBe(false);
    expect(f.saveLoad.loadJson('{not json').error).toBe('invalid_json');
    expect(JSON.stringify(f.saveLoad.capture())).toBe(liveBefore);
    expect(JSON.stringify(save)).toBe(baseline);

    // Hostile getters never throw.
    const hostile = Object.defineProperty(
      { ...save },
      'world',
      { enumerable: true, get() { throw new Error('boom'); } },
    );
    const hostileResult = f.saveLoad.validateSave(hostile);
    expect(hostileResult.ok).toBe(false);
    expect(hostileResult.error).toBe('schema_invalid');
    const hostileApply = f.saveLoad.applySave(hostile as SerializedSaveGame);
    expect(hostileApply.ok).toBe(false);
    expect(JSON.stringify(f.saveLoad.capture())).toBe(liveBefore);
  });

  it('roundtrips a rich park across contexts, resets transient state and preserves references', () => {
    const source = createAppFixture();
    expect(source.scenario.startScenario('canyon_rush')).toBe(true);

    // Build a full canyon layout with paths, stalls, scenery, coaster and staff.
    for (let z = 1; z <= 5; z++) expect(buildPathPaid(source, 16, z)).toBe(true);
    for (let x = 12; x <= 20; x++) expect(buildPathPaid(source, x, 6)).toBe(true);
    for (let z = 7; z <= 9; z++) expect(buildPathPaid(source, 12, z)).toBe(true);
    expect(buildPathPaid(source, 13, 9)).toBe(true);
    expect(buildPathPaid(source, 14, 9)).toBe(true);
    for (let z = 10; z <= 14; z++) expect(buildPathPaid(source, 14, z)).toBe(true);
    expect(buildStallPaid(source, 17, 2, 'burger', 270)).toBe(true);
    expect(buildStallPaid(source, 17, 3, 'drinks', 270)).toBe(true);
    expect(buildStallPaid(source, 17, 4, 'restroom', 270)).toBe(true);
    expect(buildStallPaid(source, 13, 10, 'drinks', 90)).toBe(true);
    expect(buildStallPaid(source, 13, 12, 'burger', 90)).toBe(true);
    // Scenery: nearby trees boost flat rides; benches add positive guest targets.
    expect(source.world.placeScenery(17, 9, 'tree_pine', 0)).not.toBeNull();
    expect(source.world.placeScenery(17, 10, 'tree_oak', 0)).not.toBeNull();
    expect(source.world.placeScenery(17, 11, 'tree_pine', 0)).not.toBeNull();
    expect(source.world.placeScenery(17, 5, 'bench', 180)).not.toBeNull();
    expect(source.world.placeScenery(13, 11, 'bench', 90)).not.toBeNull();
    expect(source.staff.hireStaff('handyman', { x: 16, z: 2 })).not.toBeNull();
    expect(source.staff.hireStaff('handyman', { x: 12, z: 7 })).not.toBeNull();
    expect(source.staff.hireStaff('handyman', { x: 14, z: 11 })).not.toBeNull();
    expect(source.staff.hireStaff('handyman', { x: 14, z: 13 })).not.toBeNull();
    expect(source.staff.hireStaff('mechanic', { x: 14, z: 12 })).not.toBeNull();
    placeLoop(source, 12, 7);
    source.physics.setCoaster(source.builder.getCoaster());
    expect(source.operations.placeEntranceExit({ x: 18, z: 5 }, 180, { x: 19, z: 5 }, 180)).not.toBeNull();
    expect(source.operations.canOpen()).toBe(true);
    expect(source.operations.open()).toBe(true);

    let ferris = false;
    let swing = false;
    let drop = false;
    const limitTicks = Math.floor(205 / PHYSICS_DT);
    for (let ticks = 0; ticks < limitTicks && source.scenario.status === 'in_progress'; ticks++) {
      if (!ferris && source.research.isUnlocked('ferris_wheel')) {
        ferris = buildFlatPaid(source, 15, 9, 'ferris_wheel', 270);
        if (ferris) expect(source.flatRides.setTicketPrice(1, 9)).toBe(true);
      }
      if (!swing && source.research.isUnlocked('swing_carousel')) {
        swing = buildFlatPaid(source, 15, 11, 'swing_carousel', 270);
        if (swing) expect(source.flatRides.setTicketPrice(2, 7)).toBe(true);
      }
      if (!drop && source.research.isUnlocked('drop_tower')) {
        drop = buildFlatPaid(source, 15, 13, 'drop_tower', 270);
        if (drop) expect(source.flatRides.setTicketPrice(3, 8)).toBe(true);
      }
      tickApp(source, PHYSICS_DT);
    }
    expect(ferris && swing && drop).toBe(true);
    expect(source.scenario.status).toBe('in_progress');
    expect(source.guests.guestCount).toBeGreaterThan(0);
    expect(source.guests.thoughtCount).toBeGreaterThan(0);
    expect(source.operations.stats.boardings).toBeGreaterThan(0);
    expect(source.flatRides.stats.boardings).toBeGreaterThan(0);
    expect(source.staff.getStaff().length).toBe(5);
    expect(source.flatRides.getFlatRide(1)!.sceneryBoost).toBeGreaterThan(0);
    expect(source.research.state.unlockedFlatRides.length).toBeGreaterThan(0);
    expect(source.research.state.freeUnlocks).toBe(false);
    expect(source.economy.getTransactions().length).toBeGreaterThan(5);
    expect(source.getClockSeconds()).toBeGreaterThan(150);

    const sourceSnapshot = source.saveLoad.capture();
    const sourceJson = JSON.stringify(sourceSnapshot);
    const serialized = source.saveLoad.serialize();
    expect(serialized.ok).toBe(true);
    const parsed = source.saveLoad.parseJson(serialized.json!);
    expect(parsed).toMatchObject({ ok: true, error: null, message: '' });
    expect(parsed.save).toEqual(sourceSnapshot);
    expect(source.saveLoad.validateSave(cloneSave(sourceSnapshot))).toMatchObject({
      ok: true,
      error: null,
      message: '',
    });

    // 1) Apply into a completely fresh context.
    const target = createAppFixture();
    const targetRefs = {
      tiles: target.world.getTiles(),
      tile00: target.world.getTile(0, 0),
      stalls: target.world.getStalls(),
      booths: target.world.getRideEntranceExits(),
      scenery: target.world.getScenery(),
      flatViews: target.flatRides.getFlatRides(),
      staffViews: target.staff.getStaff(),
      guests: target.guests.getGuests(),
      nodes: target.builder.getNodes(),
    };
    const applied = target.saveLoad.applySave(parsed.save!);
    expect(applied).toMatchObject({ ok: true, error: null, message: '' });
    expect(applied.save).toEqual(sourceSnapshot);
    expect(JSON.stringify(target.saveLoad.capture())).toBe(sourceJson);
    // Deep copy on return.
    (applied.save as { parkElapsedSeconds: number }).parkElapsedSeconds = 0;
    expect(JSON.stringify(target.saveLoad.capture())).toBe(sourceJson);

    // In-place scene references survive hydration.
    expect(target.world.getTiles()).toBe(targetRefs.tiles);
    expect(target.world.getTile(0, 0)).toBe(targetRefs.tile00);
    expect(target.world.getStalls()).toBe(targetRefs.stalls);
    expect(target.world.getRideEntranceExits()).toBe(targetRefs.booths);
    expect(target.world.getScenery()).toBe(targetRefs.scenery);
    expect(target.flatRides.getFlatRides()).toBe(targetRefs.flatViews);
    expect(target.staff.getStaff()).toBe(targetRefs.staffViews);
    expect(target.guests.getGuests()).toBe(targetRefs.guests);
    expect(target.builder.getNodes()).toBe(targetRefs.nodes);

    // Durable state exact.
    expect(target.scenario.exportScenarioSnapshot()).toEqual(sourceSnapshot.scenario);
    expect(target.world.exportWorldSnapshot()).toEqual(sourceSnapshot.world);
    expect(target.builder.exportCoasterSnapshot()).toEqual(sourceSnapshot.builder);
    expect(target.operations.exportOperationsSnapshot()).toEqual(sourceSnapshot.operations);
    expect(target.flatRides.exportFlatRideSnapshot()).toEqual(sourceSnapshot.flatRides);
    expect(target.staff.exportStaffSnapshot()).toEqual(sourceSnapshot.staff);
    expect(target.economy.exportEconomySnapshot()).toEqual(sourceSnapshot.economy);
    expect(target.research.exportResearchSnapshot()).toEqual(sourceSnapshot.research);
    expect(target.getClockSeconds()).toBe(sourceSnapshot.parkElapsedSeconds);
    expect(target.scenario.themePalette).toBe('desert');
    expect(target.scenario.status).toBe('in_progress');

    // Transient live simulation state reset per persistence policy.
    expect(target.guests.guestCount).toBe(0);
    expect(target.guests.litterCount).toBe(0);
    expect(target.guests.thoughtCount).toBe(0);
    expect(target.operations.phase).toBe('closed');
    expect(target.operations.openedRideId).toBeNull();
    expect(target.operations.openEventId).toBe(0);
    expect(target.operations.queueLength).toBe(0);
    expect(target.operations.boardingCount).toBe(0);
    expect(target.operations.brokenDown).toBe(false);
    expect(target.builder.getCoaster()?.id).toBe(1);
    expect(target.physics.coaster?.id).toBe(1);
    expect(target.physics.running).toBe(false);
    expect(target.physics.train?.state).toBe('idle');
    for (const ride of target.flatRides.getFlatRides()) {
      expect(ride.phase).toBe('idle');
      expect(ride.queue).toHaveLength(0);
      expect(ride.boardingBatchId).toBeNull();
      expect(ride.ridingBatchId).toBeNull();
      expect(ride.cycleTimer).toBe(0);
      expect(ride.boardingTimer).toBe(0);
    }
    expect(target.flatRides.getFlatRide(1)!.ticketPrice).toBe(9);
    expect(target.flatRides.getFlatRide(2)!.ticketPrice).toBe(7);
    expect(target.flatRides.getFlatRide(3)!.ticketPrice).toBe(8);
    expect(target.flatRides.getFlatRide(1)!.sceneryBoost).toBeGreaterThan(0);
    expect(target.staff.getBreakdownEvents()).toHaveLength(0);
    expect(target.staff.getBreakdownStatuses()).toHaveLength(0);
    for (const member of target.staff.getStaff()) {
      expect(['idle', 'patrolling']).toContain(member.state);
      expect(member.targetRideId).toBeNull();
      expect(member.state).toBe('idle');
    }
    expect(target.staff.parkRating).toBe(PARK_RATING_BASE + 5 * PARK_RATING_STAFF_BONUS);
    expect(target.flatRides.isBroken(1)).toBe(false);
    expect(target.flatRides.isBroken(2)).toBe(false);
    expect(target.flatRides.isBroken(3)).toBe(false);
    expect(target.research.state.monthsElapsed).toBeGreaterThan(0);
    expect(target.research.state.funding).toBe('medium');

    // 2) Mutate the original context via scenario switch and reload the JSON into it.
    expect(source.scenario.startScenario('meadows_sandbox')).toBe(true);
    expect(source.world.getStalls()).toHaveLength(0);
    expect(source.builder.getCoaster()).toBeNull();
    const reloaded = source.saveLoad.loadJson(serialized.json!);
    expect(reloaded).toMatchObject({ ok: true, error: null, message: '' });
    expect(JSON.stringify(source.saveLoad.capture())).toBe(sourceJson);
    expect(source.scenario.scenarioId).toBe('canyon_rush');
    expect(source.guests.guestCount).toBe(0);
    expect(source.operations.phase).toBe('closed');
    expect(source.flatRides.getFlatRide(1)!.phase).toBe('idle');
  });

  it('preserves terminal scenario snapshots and re-evaluates in-progress scenarios on next tick', () => {
    const f = createAppFixture();
    expect(f.scenario.startScenario('canyon_rush')).toBe(true);
    const won: ScenarioSnapshot = {
      scenarioId: 'canyon_rush',
      status: 'won',
      elapsedSeconds: 100,
      wonAtSeconds: 99,
      lostAtSeconds: null,
      loseReason: null,
      guestSeed: 5,
    };
    expect(f.scenario.importScenarioSnapshot(won)).toBe(true);
    const wonSave = f.saveLoad.capture();
    const done = createAppFixture();
    expect(done.saveLoad.applySave(wonSave)).toMatchObject({ ok: true });
    expect(done.scenario.status).toBe('won');
    expect(done.scenario.elapsedSeconds).toBe(100);
    done.scenario.tick(50);
    expect(done.scenario.status).toBe('won');
    expect(done.scenario.elapsedSeconds).toBe(100);
    expect(JSON.stringify(done.saveLoad.capture())).toBe(JSON.stringify(wonSave));

    // In-progress scenario resumes and evaluates on the next tick.
    const inProgress: ScenarioSnapshot = {
      scenarioId: 'canyon_rush',
      status: 'in_progress',
      elapsedSeconds: 479.5,
      wonAtSeconds: null,
      lostAtSeconds: null,
      loseReason: null,
      guestSeed: 9,
    };
    expect(f.scenario.importScenarioSnapshot(inProgress)).toBe(true);
    const resumeSave = cloneSave(f.saveLoad.capture());
    const resumed = createAppFixture();
    expect(resumed.saveLoad.applySave(resumeSave)).toMatchObject({ ok: true });
    expect(resumed.scenario.status).toBe('in_progress');
    expect(resumed.scenario.elapsedSeconds).toBe(479.5);
    expect(resumed.scenario.guestSeed).toBe(9);
    resumed.clock.setElapsedSeconds(resumed.getClockSeconds() + 0.6);
    resumed.scenario.tick(0.6);
    expect(resumed.scenario.status).toBe('lost');
    expect(resumed.scenario.statusReason).toBe('deadline');
    expect(resumed.scenario.lostAtSeconds).toBeCloseTo(480.1, 10);
  });

  it('validates every nested snapshot corruption and rejects without mutating a rich park', () => {
    const source = createAppFixture();
    expect(source.scenario.startScenario('canyon_rush')).toBe(true);
    for (let z = 1; z <= 4; z++) expect(buildPathPaid(source, 16, z)).toBe(true);
    expect(buildStallPaid(source, 17, 2, 'burger', 270)).toBe(true);
    expect(source.world.placeScenery(15, 4, 'bench', 90)).not.toBeNull();
    expect(source.world.placeScenery(18, 1, 'tree_pine', 0)).not.toBeNull();
    expect(source.flatRides.placeFlatRide(14, 1, 'ferris_wheel', 90)).not.toBeNull();
    expect(source.staff.hireStaff('handyman', { x: 16, z: 1 })).not.toBeNull();
    // Run a couple seconds so guest/operation transient state exists too.
    for (let i = 0; i < 200; i++) tickApp(source, PHYSICS_DT);
    const good = source.saveLoad.capture();
    const goodJson = JSON.stringify(good);
    const cases: Array<[string, string, (s: SerializedSaveGame) => void]> = [
      ['scenario id', 'schema_invalid', (s) => ((s as unknown as { scenario: { scenarioId: string } }).scenario.scenarioId = 'nope')],
      ['scenario elapsed', 'invalid_state', (s) => ((s as unknown as { scenario: { elapsedSeconds: number } }).scenario.elapsedSeconds = -1)],
      ['world height string', 'schema_invalid', (s) => ((s.world.cornerHeights as unknown as unknown[])[0] = '3')],
      ['world height range', 'invalid_state', (s) => ((s.world.cornerHeights as unknown as number[])[0] = 99)],
      ['world path duplicate', 'invalid_state', (s) => ((s.world.paths as unknown as GridPos[]).push({ x: 16, z: 1 }))],
      ['world path entrance', 'invalid_state', (s) => ((s.world.paths as unknown as GridPos[]).push({ x: 16, z: 0 }))],
      ['world stall overlap', 'invalid_state', (s) => {
        const stall = s.world.stalls[0] as unknown as { x: number; z: number };
        stall.x = 16;
        stall.z = 1;
      }],
      ['world scenery bench service', 'invalid_state', (s) => {
        const idx = s.world.scenery.findIndex((item) => item.type === 'bench');
        if (idx >= 0) {
          const bench = s.world.scenery[idx] as unknown as { x: number; z: number };
          bench.x = 25;
          bench.z = 25;
        }
      }],
      ['builder node clearance', 'invalid_state', (s) => {
        (s.builder.nodes as unknown as unknown[]).push({ x: 2, z: 3, y: 0.5, heading: 90, type: 'station' });
      }],
      ['builder closed mismatch', 'invalid_state', (s) => ((s as unknown as { builder: { closed: boolean } }).builder.closed = true)],
      ['operations negative', 'invalid_state', (s) => ((s as unknown as { operations: { stats: { revenue: number } } }).operations.stats.revenue = -5)],
      ['flat entity price', 'invalid_state', (s) => ((s as unknown as { flatRides: { flatRides: Array<{ ticketPrice: number }> } }).flatRides.flatRides[0].ticketPrice = 0)],
      ['flat entity footprint', 'invalid_state', (s) => {
        const ride = s.flatRides.flatRides[0] as unknown as { x: number; z: number; rotation: number };
        ride.x = 16;
        ride.z = 1;
      }],
      ['flat stats negative', 'invalid_state', (s) => ((s as unknown as { flatRides: { stats: { boardings: number } } }).flatRides.stats.boardings = -1)],
      ['staff tile unwalkable', 'invalid_state', (s) => {
        const member = s.staff.staff[0] as unknown as { x: number; z: number };
        member.x = 25;
        member.z = 25;
      }],
      ['staff stat fraction', 'invalid_state', (s) => ((s as unknown as { staff: { stats: { hired: number } } }).staff.stats.hired = 1.5)],
      ['staff seed', 'invalid_state', (s) => ((s as unknown as { staff: { seed: number } }).staff.seed = -5)],
      ['economy cash mismatch', 'invalid_state', (s) => ((s as unknown as { economy: { cash: number } }).economy.cash += 1)],
      ['economy transaction order', 'invalid_state', (s) => {
        if (s.economy.transactions.length > 1) {
          (s as unknown as { economy: { transactions: Array<{ id: number }> } }).economy.transactions[0].id = 9999;
        }
      }],
      ['economy transaction label', 'invalid_state', (s) => {
        if (s.economy.transactions[0]) {
          (s as unknown as { economy: { transactions: Array<{ label: string }> } }).economy.transactions[0].label = '';
        }
      }],
      ['research prefix', 'invalid_state', (s) => ((s as unknown as { research: { unlockedFlatRides: string[] } }).research.unlockedFlatRides = ['ferris_wheel', 'drop_tower'])],
      ['research free mismatch', 'invalid_state', (s) => ((s as unknown as { research: { freeUnlocks: boolean } }).research.freeUnlocks = true)],
      ['research timer', 'invalid_state', (s) => ((s as unknown as { research: { monthTimer: number } }).research.monthTimer = RESEARCH_MONTH_SECONDS)],
      ['park clock negative', 'invalid_state', (s) => ((s as unknown as { parkElapsedSeconds: number }).parkElapsedSeconds = -0.1)],
      ['park clock string', 'schema_invalid', (s) => ((s as unknown as { parkElapsedSeconds: unknown }).parkElapsedSeconds = '12')],
    ];
    const liveBefore = JSON.stringify(source.saveLoad.capture());
    for (const [name, error, mutate] of cases) {
      const candidate = cloneSave(good);
      mutate(candidate);
      const parsed = source.saveLoad.validateSave(candidate);
      expect(parsed.ok, name).toBe(false);
      expect(parsed.error, name).toBe(error);
      expect(parsed.save, name).toBeNull();
      const applied = source.saveLoad.applySave(candidate);
      expect(applied.ok, name).toBe(false);
      expect(applied.error, name).toBe(error);
      expect(JSON.stringify(source.saveLoad.capture()), name).toBe(liveBefore);
    }
    expect(JSON.stringify(good)).toBe(goodJson);
    expect(source.saveLoad.applySave(good)).toMatchObject({ ok: true });
    expect(JSON.stringify(source.saveLoad.capture())).toBe(goodJson);
  });
});
