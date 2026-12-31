/**
 * CoasterForge — Multi-coaster core integration tests
 * =============================================================================
 * Covers:
 *  - SaveLoadManager/validation fleet capture: legacy contexts keep the exact
 *    legacy shape; fleet contexts add `coasters` alongside legacy fields;
 *  - legacy saves without `coasters` hydrate into a fleet context as one unit;
 *  - two-coaster saves roundtrip through serialize/parse/loadJson preserving
 *    both tracks, booths, stats and active selection;
 *  - fleet schema/semantic rejection codes, coalition track/footprint rules,
 *    legacy/fleet duplication allowance and hostile payload no-mutation;
 *  - ScenarioManager.startScenario fleet reset and aggregated objectives;
 *  - SimulationEngine fleet fixed-step dispatch, aggregate ride_open edges and
 *    unchanged build_place/breakdown/reset behaviour.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  PHYSICS_DT,
  SCENARIO_DEFINITIONS,
  type BuildRotation,
  type Coaster,
  type CoasterFleetSnapshot,
  type CoasterFleetUnit,
  type ParkClock,
  type ScenarioCatalog as ScenarioCatalogContract,
  type ScenarioDefinition,
  type ScenarioId,
  type ScenarioObjective,
  type ScenarioRuntime,
  type SaveLoadContext,
  type SerializedSaveGame,
  type TrackPieceType,
} from '../src/core/types.ts';
import { WorldMap } from '../src/core/grid/WorldMap.ts';
import { EconomyManager } from '../src/core/economy/EconomyManager.ts';
import { ResearchManager } from '../src/core/economy/ResearchManager.ts';
import { GuestManager } from '../src/core/guests/GuestManager.ts';
import { CoasterFleet } from '../src/core/coaster/CoasterFleet.ts';
import { FlatRideManager } from '../src/core/rides/FlatRideManager.ts';
import { StaffManager } from '../src/core/staff/StaffManager.ts';
import { ScenarioCatalog } from '../src/core/scenarios/ScenarioCatalog.ts';
import { ScenarioManager } from '../src/core/scenarios/ScenarioManager.ts';
import { SaveLoadManager } from '../src/core/sim/SaveLoadManager.ts';
import { SimulationEngine } from '../src/core/sim/SimulationEngine.ts';
import { SAVE_GAME_MAX_FLEET_UNITS } from '../src/core/sim/SaveValidation.ts';

// -----------------------------------------------------------------------------
// Shared fixtures & helpers
// -----------------------------------------------------------------------------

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

/** Balanced ring with one chain lift (+0.5) and one slope down (-0.5). */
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

function shiftedRing(dx: number): Placement[] {
  return RING.map((p) => ({ ...p, x: p.x + dx }));
}

function shiftedLiftRing(dx: number): Placement[] {
  return LIFT_RING.map((p) => ({ ...p, x: p.x + dx }));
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

function closeRing(
  fleet: CoasterFleet,
  unit: CoasterFleetUnit,
  placements: readonly Placement[],
): Coaster {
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

function setUnitStats(
  unit: CoasterFleetUnit,
  boardings: number,
  completedRides: number,
  ridersCompleted: number,
  revenue: number,
): void {
  expect(
    unit.operations.importOperationsSnapshot({
      stats: {
        boardings,
        completedRides,
        ridersCompleted,
        abortedRiders: 0,
        revenue,
        stalledRuns: 0,
        lastRideRiders: 0,
        lastRideDurationSeconds: 0,
        lastRideStats: null,
      },
    }),
  ).toBe(true);
}

interface FleetFixture {
  readonly world: WorldMap;
  readonly economy: EconomyManager;
  readonly guests: GuestManager;
  readonly fleet: CoasterFleet;
  readonly flatRides: FlatRideManager;
  readonly staff: StaffManager;
  readonly research: ResearchManager;
  readonly scenario: ScenarioManager;
  readonly saveLoad: SaveLoadManager;
  readonly clock: ParkClock;
  readonly runtime: ScenarioRuntime;
  readonly getClockSeconds: () => number;
}

function createFleetApp(): FleetFixture {
  const world = new WorldMap();
  const economy = new EconomyManager();
  // Path column serving coaster A's booths, connected to the entrance.
  for (let z = 1; z <= 12; z++) expect(world.placePath(16, z)).toBe(true);
  // Connector row to a second path column serving coaster B's booths.
  for (let x = 17; x <= 21; x++) expect(world.placePath(x, 1)).toBe(true);
  for (let z = 2; z <= 12; z++) expect(world.placePath(21, z)).toBe(true);

  const guests = new GuestManager(world, economy, { seed: 7 });
  const fleet = new CoasterFleet(world, economy, guests);
  const flatRides = new FlatRideManager(world, economy);
  expect(flatRides.bindGuests(guests)).toBe(true);
  const staff = new StaffManager(world, economy, { seed: 11, autoBreakdowns: false });
  expect(staff.bindGuests(guests)).toBe(true);
  expect(staff.bindRides(fleet.getActiveUnit().operations, flatRides)).toBe(true);
  expect(staff.bindCoasterRides(fleet.getUnits().map((unit) => unit.operations))).toBe(true);
  const research = new ResearchManager(economy);

  let clockSeconds = 0;
  const clock: ParkClock = {
    getElapsedSeconds: () => clockSeconds,
    setElapsedSeconds: (seconds: number) => {
      clockSeconds = seconds;
    },
  };

  // Live getters mirror Lane 3: legacy single-coaster fields follow the active
  // fleet unit while `coasterFleet` carries the full fleet.
  const runtime: ScenarioRuntime = {
    map: world,
    economy,
    guests,
    get builder() {
      return fleet.getActiveUnit().builder;
    },
    get physics() {
      return fleet.getActiveUnit().physics;
    },
    get operations() {
      return fleet.getActiveUnit().operations;
    },
    flatRides,
    staff,
    research,
    coasterFleet: fleet,
    clock,
  };
  const catalog = new ScenarioCatalog();
  const scenario = new ScenarioManager(runtime, { catalog });
  const saveLoadContext: SaveLoadContext = {
    scenario,
    world,
    economy,
    get builder() {
      return fleet.getActiveUnit().builder;
    },
    get physics() {
      return fleet.getActiveUnit().physics;
    },
    get operations() {
      return fleet.getActiveUnit().operations;
    },
    flatRides,
    staff,
    guests,
    research,
    coasterFleet: fleet,
    clock,
  };
  const saveLoad = new SaveLoadManager(saveLoadContext);
  return {
    world,
    economy,
    guests,
    fleet,
    flatRides,
    staff,
    research,
    scenario,
    saveLoad,
    clock,
    runtime,
    getClockSeconds: () => clockSeconds,
  };
}

interface TwoCoasterBuild {
  readonly unit1: CoasterFleetUnit;
  readonly unit2: CoasterFleetUnit;
  readonly coaster1: Coaster;
  readonly coaster2: Coaster;
}

function buildTwoCoasters(
  f: FleetFixture,
  options: { readonly stats?: boolean; readonly open?: boolean } = {},
): TwoCoasterBuild {
  const unit1 = f.fleet.getActiveUnit();
  const coaster1 = closeRing(f.fleet, unit1, RING);
  expect(
    unit1.operations.placeEntranceExit(
      BOOTH_A.entrance,
      BOOTH_A.entranceRotation,
      BOOTH_A.exit,
      BOOTH_A.exitRotation,
    ),
  ).not.toBeNull();
  if (options.stats === true) setUnitStats(unit1, 4, 2, 2, 20);
  if (options.open === true) expect(unit1.operations.open()).toBe(true);

  const unit2 = f.fleet.newDraft();
  const coaster2 = closeRing(f.fleet, unit2, shiftedRing(8));
  expect(
    unit2.operations.placeEntranceExit(
      BOOTH_B.entrance,
      BOOTH_B.entranceRotation,
      BOOTH_B.exit,
      BOOTH_B.exitRotation,
    ),
  ).not.toBeNull();
  if (options.stats === true) setUnitStats(unit2, 7, 3, 3, 30);
  if (options.open === true) expect(unit2.operations.open()).toBe(true);
  expect(f.fleet.selectUnit(2)).toBe(true);
  expect(staffBindAll(f)).toBe(true);
  return { unit1, unit2, coaster1, coaster2 };
}

function staffBindAll(f: FleetFixture): boolean {
  return f.staff.bindCoasterRides(f.fleet.getUnits().map((unit) => unit.operations));
}

function cloneSave(save: SerializedSaveGame): SerializedSaveGame {
  return JSON.parse(JSON.stringify(save)) as SerializedSaveGame;
}

function fleetOf(save: SerializedSaveGame): CoasterFleetSnapshot {
  const fleet = save.coasters;
  if (fleet === undefined) throw new Error('expected coasters snapshot');
  return fleet;
}

// -----------------------------------------------------------------------------
// SaveLoad fleet integration
// -----------------------------------------------------------------------------

describe('SaveLoadManager — multi-coaster fleet persistence', () => {
  it('captures the fleet additively and keeps the exact legacy shape without a fleet', () => {
    const f = createFleetApp();
    buildTwoCoasters(f, { stats: true });
    const withFleet = f.saveLoad.capture();
    expect(withFleet.coasters).toEqual(f.fleet.exportCoasterFleetSnapshot());
    expect(withFleet.builder).toEqual(f.fleet.getActiveUnit().builder.exportCoasterSnapshot());
    expect(withFleet.operations).toEqual(
      f.fleet.getActiveUnit().operations.exportOperationsSnapshot(),
    );

    // Same live managers, but a context without the optional fleet source.
    const legacyContext: SaveLoadContext = {
      scenario: f.scenario,
      world: f.world,
      economy: f.economy,
      get builder() {
        return f.fleet.getActiveUnit().builder;
      },
      get physics() {
        return f.fleet.getActiveUnit().physics;
      },
      get operations() {
        return f.fleet.getActiveUnit().operations;
      },
      flatRides: f.flatRides,
      staff: f.staff,
      guests: f.guests,
      research: f.research,
      clock: f.clock,
    };
    const legacy = new SaveLoadManager(legacyContext).capture();
    expect('coasters' in legacy).toBe(false);
    expect(Object.keys(legacy).sort()).toEqual(
      [
        'format',
        'version',
        'scenario',
        'world',
        'builder',
        'operations',
        'flatRides',
        'staff',
        'economy',
        'research',
        'parkElapsedSeconds',
      ].sort(),
    );
    expect(new SaveLoadManager(legacyContext).validateSave(legacy)).toMatchObject({
      ok: true,
      error: null,
    });
  });

  it('validates and applies a legacy save without coasters into a fleet context as one unit', () => {
    const source = createFleetApp();
    const unit = source.fleet.getActiveUnit();
    const coaster = closeRing(source.fleet, unit, RING);
    expect(
      unit.operations.placeEntranceExit(
        BOOTH_A.entrance,
        BOOTH_A.entranceRotation,
        BOOTH_A.exit,
        BOOTH_A.exitRotation,
      ),
    ).not.toBeNull();
    setUnitStats(unit, 5, 2, 2, 25);
    const modernSave = source.saveLoad.capture();
    expect(modernSave.coasters?.units).toHaveLength(1);

    // Simulate a legacy M7–M10 payload with no `coasters` key.
    const legacy = cloneSave(modernSave) as unknown as Record<string, unknown>;
    delete legacy.coasters;
    const legacySave = legacy as unknown as SerializedSaveGame;
    expect('coasters' in legacySave).toBe(false);
    expect(source.saveLoad.validateSave(legacySave)).toMatchObject({ ok: true, error: null });

    const target = createFleetApp();
    // Dirty the target with two other coasters so full replacement is visible.
    buildTwoCoasters(target, { stats: true });
    const result = target.saveLoad.applySave(legacySave);
    expect(result).toMatchObject({ ok: true, error: null, message: '' });

    expect(target.fleet.getUnits()).toHaveLength(1);
    const restored = target.fleet.getUnits()[0];
    expect(restored.unitId).toBe(1);
    expect(restored.label).toBe('Coaster 1');
    expect(target.fleet.getActiveUnitId()).toBe(1);
    expect(restored.builder.getCoaster()?.id).toBe(coaster.id);
    expect(restored.builder.getNodes()).toEqual(unit.builder.getNodes());
    expect(restored.physics.coaster?.id).toBe(coaster.id);
    expect(restored.physics.running).toBe(false);
    expect(restored.physics.train?.state).toBe('idle');
    expect(restored.operations.phase).toBe('closed');
    expect(restored.operations.stats.revenue).toBe(25);
    expect(restored.operations.stats.completedRides).toBe(2);
    expect(target.world.getRideEntranceExits()).toHaveLength(1);
    expect(target.world.getRideEntranceExit(coaster.id)).not.toBeNull();
    // The target's previous coaster tiles/booths are gone.
    expect(target.world.getRideEntranceExit(2)).toBeNull();
    expect(target.world.getTile(19, 10)?.occupancy).not.toBe('track');
    expect(target.world.getTile(11, 10)?.occupancy).toBe('track');
  });

  it('roundtrips two coasters through serialize/loadJson preserving tracks, booths, stats and active selection', () => {
    const source = createFleetApp();
    const built = buildTwoCoasters(source, { stats: true, open: true });
    expect(source.fleet.getActiveUnitId()).toBe(2);
    const sourceSnapshot = source.saveLoad.capture();
    const sourceFleet = fleetOf(sourceSnapshot);
    expect(sourceFleet.activeUnitId).toBe(2);
    expect(sourceFleet.units.map((u) => u.unitId)).toEqual([1, 2]);

    const serialized = source.saveLoad.serialize();
    expect(serialized.ok).toBe(true);
    expect(serialized.json).not.toBeNull();
    const parsed = source.saveLoad.parseJson(serialized.json!);
    expect(parsed).toMatchObject({ ok: true, error: null, message: '' });
    expect(parsed.save).toEqual(sourceSnapshot);

    const target = createFleetApp();
    const loaded = target.saveLoad.loadJson(serialized.json!);
    expect(loaded).toMatchObject({ ok: true, error: null, message: '' });
    expect(JSON.stringify(target.saveLoad.capture())).toBe(JSON.stringify(sourceSnapshot));

    const units = target.fleet.getUnits();
    expect(units.map((u) => u.unitId)).toEqual([1, 2]);
    expect(units.map((u) => u.label)).toEqual(['Coaster 1', 'Coaster 2']);
    expect(target.fleet.getActiveUnitId()).toBe(2);
    expect(target.fleet.getActiveUnit()).toBe(units[1]);
    expect(target.fleet.getNextCoasterId()).toBe(3);

    for (let i = 0; i < units.length; i++) {
      const restored = units[i];
      const expectedId = i + 1;
      expect(restored.builder.getCoaster()?.id).toBe(expectedId);
      expect(restored.builder.getNodes()).toEqual(sourceFleet.units[i].builder.nodes);
      expect(restored.physics.coaster?.id).toBe(expectedId);
      expect(restored.physics.running).toBe(false);
      expect(restored.physics.train?.state).toBe('idle');
      expect(restored.operations.phase).toBe('closed');
      expect(restored.operations.openedRideId).toBeNull();
      expect(restored.operations.exportOperationsSnapshot()).toEqual(
        sourceFleet.units[i].operations,
      );
      expect(target.world.getRideEntranceExit(expectedId)).not.toBeNull();
    }
    expect(units[0].operations.stats.revenue).toBe(20);
    expect(units[1].operations.stats.revenue).toBe(30);
    expect(target.fleet.getRiderStatsTotals()).toEqual({
      ridersCompleted: 5,
      completedRides: 5,
      revenue: 50,
    });
    expect(target.world.getTile(11, 10)?.occupancy).toBe('track');
    expect(target.world.getTile(19, 10)?.occupancy).toBe('track');
    expect(target.fleet.exportCoasterFleetSnapshot()).toEqual(sourceFleet);
    expect(target.fleet.findUnitByTile(15, 10)).toBe(units[0]);
    expect(target.fleet.findUnitByTile(22, 10)).toBe(units[1]);
    // Reopening after a load emits from the restored id space.
    expect(built.coaster2.id).toBe(2);
  });

  it('rejects malformed/hostile fleet payloads with schema_invalid/invalid_state and no mutation', () => {
    const source = createFleetApp();
    buildTwoCoasters(source, { stats: true });
    const good = source.saveLoad.capture();
    expect(source.saveLoad.validateSave(good)).toMatchObject({ ok: true, error: null });

    // Legacy fields may duplicate a fleet unit (tiles + closed coaster id).
    const duplicateLegacy = cloneSave(good);
    (duplicateLegacy as { builder: unknown }).builder = fleetOf(good).units[0].builder;
    (duplicateLegacy as { operations: unknown }).operations =
      fleetOf(good).units[0].operations;
    expect(source.saveLoad.validateSave(duplicateLegacy)).toMatchObject({
      ok: true,
      error: null,
    });

    type Mutable = Record<string, unknown>;
    const schemaCases: Array<[string, (s: Mutable) => void]> = [
      ['coasters null', (s) => { s.coasters = null; }],
      ['coasters array', (s) => { s.coasters = []; }],
      ['coasters extra key', (s) => { (s.coasters as Mutable).extra = 1; }],
      ['units not array', (s) => { (s.coasters as Mutable).units = {}; }],
      ['units empty', (s) => { (s.coasters as Mutable).units = []; }],
      ['units over bound', (s) => {
        const first = (s.coasters as Mutable).units as unknown[];
        (s.coasters as Mutable).units = Array.from(
          { length: SAVE_GAME_MAX_FLEET_UNITS + 1 },
          () => first[0],
        );
      }],
      ['unit extra key', (s) => {
        const units = (s.coasters as Mutable).units as Mutable[];
        units[0] = { ...units[0], extra: true };
      }],
      ['unitId string', (s) => {
        const units = (s.coasters as Mutable).units as Mutable[];
        units[0].unitId = '1';
      }],
      ['unit builder node malformed', (s) => {
        const units = (s.coasters as Mutable).units as Mutable[];
        const builder = units[0].builder as Mutable;
        (builder.nodes as unknown[])[0] = { x: 1 };
      }],
      ['unit operations stats malformed', (s) => {
        const units = (s.coasters as Mutable).units as Mutable[];
        const operations = units[0].operations as Mutable;
        (operations.stats as Mutable).boardings = '4';
      }],
      ['activeUnitId float', (s) => { (s.coasters as Mutable).activeUnitId = 1.5; }],
      ['nextUnitId string', (s) => { (s.coasters as Mutable).nextUnitId = '3'; }],
    ];
    for (const [name, mutate] of schemaCases) {
      const candidate = cloneSave(good) as unknown as Mutable;
      mutate(candidate);
      const result = source.saveLoad.validateSave(candidate);
      expect(result.ok, name).toBe(false);
      expect(result.error, name).toBe('schema_invalid');
    }

    const semanticCases: Array<[string, (coasters: Mutable) => void]> = [
      ['duplicate unit ids', (coasters) => {
        const units = coasters.units as Mutable[];
        units[1].unitId = units[0].unitId;
      }],
      ['bad activeUnitId', (coasters) => { coasters.activeUnitId = 99; }],
      ['zero activeUnitId', (coasters) => { coasters.activeUnitId = 0; }],
      ['nextUnitId not above max', (coasters) => { coasters.nextUnitId = 2; }],
      ['zero nextUnitId', (coasters) => { coasters.nextUnitId = 0; }],
      ['duplicate closed coaster ids', (coasters) => {
        const units = coasters.units as Mutable[];
        const builder1 = units[0].builder as Mutable;
        const builder2 = units[1].builder as Mutable;
        builder2.coasterId = builder1.coasterId;
      }],
      ['overlapping fleet track tiles', (coasters) => {
        const units = coasters.units as Mutable[];
        const builder1 = units[0].builder as Mutable;
        const builder2 = units[1].builder as Mutable;
        builder2.nodes = builder1.nodes;
      }],
      ['invalid unit builder semantics', (coasters) => {
        const units = coasters.units as Mutable[];
        const builder = units[0].builder as Mutable;
        builder.closed = !builder.closed;
      }],
      ['invalid unit operations stats', (coasters) => {
        const units = coasters.units as Mutable[];
        const operations = units[0].operations as Mutable;
        (operations.stats as Mutable).revenue = -1;
      }],
    ];
    for (const [name, mutate] of semanticCases) {
      const candidate = cloneSave(good) as unknown as Mutable;
      mutate(candidate.coasters as Mutable);
      const result = source.saveLoad.validateSave(candidate);
      expect(result.ok, name).toBe(false);
      expect(result.error, name).toBe('invalid_state');
    }

    const liveBefore = JSON.stringify(source.saveLoad.capture());
    for (const [name, mutate] of schemaCases) {
      const candidate = cloneSave(good) as unknown as Mutable;
      mutate(candidate);
      expect(source.saveLoad.applySave(candidate as unknown as SerializedSaveGame).error, name).toBe(
        'schema_invalid',
      );
    }
    for (const [name, mutate] of semanticCases) {
      const candidate = cloneSave(good) as unknown as Mutable;
      mutate(candidate.coasters as Mutable);
      expect(source.saveLoad.applySave(candidate as unknown as SerializedSaveGame).error, name).toBe(
        'invalid_state',
      );
    }

    // Hostile getters never throw and never mutate live state.
    const hostile = cloneSave(good);
    Object.defineProperty(hostile, 'coasters', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    expect(source.saveLoad.validateSave(hostile).error).toBe('schema_invalid');
    expect(source.saveLoad.applySave(hostile).error).toBe('schema_invalid');
    const hostileNested = cloneSave(good) as unknown as Mutable;
    Object.defineProperty(hostileNested, 'coasters', {
      enumerable: true,
      value: Object.defineProperty({}, 'units', {
        enumerable: true,
        get() {
          throw new Error('boom');
        },
      }),
    });
    expect(source.saveLoad.validateSave(hostileNested).error).toBe('schema_invalid');
    expect(JSON.stringify(source.saveLoad.capture())).toBe(liveBefore);
  });
});

// -----------------------------------------------------------------------------
// ScenarioManager fleet integration
// -----------------------------------------------------------------------------

describe('ScenarioManager — fleet lifecycle and aggregated objectives', () => {
  it('startScenario resets every fleet unit/booth/track and leaves one empty draft', () => {
    const f = createFleetApp();
    buildTwoCoasters(f, { stats: true, open: true });
    expect(f.fleet.getUnits()).toHaveLength(2);
    expect(f.world.getRideEntranceExits()).toHaveLength(2);
    expect(f.fleet.getOpenEventId()).toBe(2);

    expect(f.scenario.startScenario('canyon_rush')).toBe(true);

    const canyon = SCENARIO_DEFINITIONS.canyon_rush;
    expect(f.scenario.scenarioId).toBe('canyon_rush');
    expect(f.scenario.definition).toEqual(canyon);
    expect(f.scenario.status).toBe('in_progress');
    expect(f.scenario.elapsedSeconds).toBe(0);
    expect(f.world.getCornerHeights()).toEqual(
      new ScenarioCatalog().generateTerrain('canyon_rush')!.cornerHeights,
    );
    expect(f.economy.cash).toBe(canyon.startingCash);

    const units = f.fleet.getUnits();
    expect(units).toHaveLength(1);
    const fresh = units[0];
    expect(fresh.unitId).toBe(1);
    expect(fresh.label).toBe('Coaster 1');
    expect(f.fleet.getActiveUnit()).toBe(fresh);
    expect(f.fleet.getActiveUnitId()).toBe(1);
    expect(fresh.builder.getNodes()).toEqual([]);
    expect(fresh.builder.isClosed()).toBe(false);
    expect(fresh.builder.getCoaster()).toBeNull();
    expect(fresh.physics.coaster).toBeNull();
    expect(fresh.physics.train).toBeNull();
    expect(fresh.operations.phase).toBe('closed');
    expect(fresh.operations.rideId).toBeNull();
    expect(fresh.operations.stats.revenue).toBe(0);
    expect(fresh.operations.stats.boardings).toBe(0);
    expect(f.fleet.getOpenEventId()).toBe(0);
    expect(f.fleet.getOpenedRideId()).toBeNull();
    expect(f.fleet.getNextCoasterId()).toBe(1);

    expect(f.world.getRideEntranceExits()).toEqual([]);
    for (const tile of f.world.getTiles()) {
      expect(tile.occupancy).not.toBe('track');
    }
    expect(f.guests.guestCount).toBe(0);
    expect(f.staff.getStaff()).toHaveLength(0);
    expect(f.getClockSeconds()).toBe(0);
  });

  it('aggregates closed fleet coasters, rider stats and max excitement in objectives', () => {
    const f = createFleetApp();
    // Two closed coasters at disjoint sites: one simple ring, one lift ring.
    const unit1 = f.fleet.getActiveUnit();
    const coaster1 = closeRing(f.fleet, unit1, RING);
    setUnitStats(unit1, 4, 2, 2, 20);

    const unit2 = f.fleet.newDraft();
    const coaster2 = closeRing(f.fleet, unit2, shiftedLiftRing(7));
    setUnitStats(unit2, 7, 3, 3, 30);

    // One flat ride so ride_count mixes coasters + flat rides.
    expect(f.flatRides.placeFlatRide(14, 2, 'ferris_wheel', 90)).not.toBeNull();

    const objectives: readonly ScenarioObjective[] = [
      { id: 'coasters', kind: 'coaster_count', label: 'Coasters', target: 10 },
      { id: 'rides', kind: 'ride_count', label: 'Rides', target: 10 },
      { id: 'flat', kind: 'flat_ride_count', label: 'Flat rides', target: 10 },
      { id: 'riders', kind: 'riders_completed', label: 'Riders', target: 100 },
      { id: 'completed', kind: 'completed_rides', label: 'Completed', target: 100 },
      { id: 'excitement', kind: 'coaster_excitement', label: 'Excitement', target: 10 },
    ];
    const definition: ScenarioDefinition = {
      ...SCENARIO_DEFINITIONS.thrill_seeker,
      objectives,
    };
    const baseCatalog = new ScenarioCatalog();
    const catalog: ScenarioCatalogContract = {
      definitions: [definition],
      getScenario: (id) => (id === definition.id ? definition : null),
      generateTerrain: (id) => baseCatalog.generateTerrain(id as ScenarioId),
    };
    const scenario = new ScenarioManager(f.runtime, { catalog });
    const progress = new Map(
      scenario.getObjectiveProgress().map((item) => [item.id, item.current]),
    );

    const maxExcitement = Math.max(
      coaster1.ratings.excitement,
      coaster2.ratings.excitement,
    );
    expect(progress.get('coasters')).toBe(2);
    expect(progress.get('rides')).toBe(3);
    expect(progress.get('flat')).toBe(1);
    expect(progress.get('riders')).toBe(5);
    expect(progress.get('completed')).toBe(5);
    expect(progress.get('excitement')).toBe(maxExcitement);

    // Reopening the second circuit (builder no longer closed) drops only closed
    // coaster counts/excitement; fleet rider stats continue summing all units.
    expect(unit2.builder.undo()).not.toBeNull();
    unit2.physics.setCoaster(null);
    const afterUndo = new Map(
      scenario.getObjectiveProgress().map((item) => [item.id, item.current]),
    );
    expect(afterUndo.get('coasters')).toBe(1);
    expect(afterUndo.get('rides')).toBe(2);
    expect(afterUndo.get('riders')).toBe(5);
    expect(afterUndo.get('completed')).toBe(5);
    expect(afterUndo.get('excitement')).toBe(coaster1.ratings.excitement);
  });
});

// -----------------------------------------------------------------------------
// SimulationEngine fleet integration
// -----------------------------------------------------------------------------

describe('SimulationEngine — multi-coaster fleet dispatch and events', () => {
  it('ticks every unit operations/physics in the locked order', () => {
    const f = createFleetApp();
    const built = buildTwoCoasters(f);
    const engine = new SimulationEngine({ ...f.runtime, scenario: f.scenario });
    expect(engine.drainAudioEvents()).toEqual([]);

    const order: string[] = [];
    const origOps1 = built.unit1.operations.tick.bind(built.unit1.operations);
    const origOps2 = built.unit2.operations.tick.bind(built.unit2.operations);
    const origPhys1 = built.unit1.physics.tick.bind(built.unit1.physics);
    const origPhys2 = built.unit2.physics.tick.bind(built.unit2.physics);
    const origStaff = f.staff.tick.bind(f.staff);
    const spies = [
      vi.spyOn(built.unit1.operations, 'tick').mockImplementation((dt: number) => {
        order.push('ops:u1');
        origOps1(dt);
      }),
      vi.spyOn(built.unit2.operations, 'tick').mockImplementation((dt: number) => {
        order.push('ops:u2');
        origOps2(dt);
      }),
      vi.spyOn(f.staff, 'tick').mockImplementation((dt: number) => {
        order.push('staff');
        origStaff(dt);
      }),
      vi.spyOn(built.unit1.physics, 'tick').mockImplementation((dt?: number) => {
        order.push('phys:u1');
        origPhys1(dt);
      }),
      vi.spyOn(built.unit2.physics, 'tick').mockImplementation((dt?: number) => {
        order.push('phys:u2');
        origPhys2(dt);
      }),
    ];

    engine.tick(PHYSICS_DT);
    expect(order).toEqual(['ops:u1', 'ops:u2', 'staff', 'phys:u1', 'phys:u2']);

    // Operations rotate round-robin; physics stays in creation order.
    order.length = 0;
    engine.tick(PHYSICS_DT);
    expect(order).toEqual(['ops:u2', 'ops:u1', 'staff', 'phys:u1', 'phys:u2']);

    for (const spy of spies) spy.mockRestore();
  });

  it('emits ride_open once per fleet open edge and never replays on reset', () => {
    const f = createFleetApp();
    const built = buildTwoCoasters(f);
    const engine = new SimulationEngine({ ...f.runtime, scenario: f.scenario });
    expect(engine.drainAudioEvents()).toEqual([]);
    expect(f.fleet.getOpenEventId()).toBe(0);

    expect(built.unit1.operations.open()).toBe(true);
    expect(f.fleet.getOpenEventId()).toBe(1);
    expect(f.fleet.getOpenedRideId()).toBe(1);
    expect(engine.drainAudioEvents()).toEqual(['ride_open']);
    expect(engine.drainAudioEvents()).toEqual([]);

    expect(built.unit2.operations.open()).toBe(true);
    expect(f.fleet.getOpenEventId()).toBe(2);
    expect(f.fleet.getOpenedRideId()).toBe(2);
    expect(engine.drainAudioEvents()).toEqual(['ride_open']);

    // Both reopen between observations → two ordered ride_open events.
    expect(built.unit1.operations.close()).toBe(true);
    expect(built.unit2.operations.close()).toBe(true);
    expect(built.unit1.operations.open()).toBe(true);
    expect(built.unit2.operations.open()).toBe(true);
    expect(f.fleet.getOpenEventId()).toBe(4);
    expect(engine.drainAudioEvents()).toEqual(['ride_open', 'ride_open']);
    expect(engine.drainAudioEvents()).toEqual([]);

    // Engine reset reseeds the aggregate baseline without replay.
    engine.reset();
    expect(engine.drainAudioEvents()).toEqual([]);
    expect(built.unit1.operations.close()).toBe(true);
    expect(built.unit1.operations.open()).toBe(true);
    expect(engine.drainAudioEvents()).toEqual(['ride_open']);

    // Wholesale fleet reset drops aggregate id to 0 → silent reseed; a new
    // fleet opener emits from the fresh event space.
    f.fleet.resetAll();
    expect(engine.drainAudioEvents()).toEqual([]);
    const fresh = f.fleet.getActiveUnit();
    closeRing(f.fleet, fresh, RING);
    expect(
      fresh.operations.placeEntranceExit(
        BOOTH_A.entrance,
        BOOTH_A.entranceRotation,
        BOOTH_A.exit,
        BOOTH_A.exitRotation,
      ),
    ).not.toBeNull();
    // Re-seed after rebuilding; historical placements emit nothing.
    engine.reset();
    expect(engine.drainAudioEvents()).toEqual([]);
    expect(fresh.operations.open()).toBe(true);
    expect(f.fleet.getOpenEventId()).toBe(1);
    expect(engine.drainAudioEvents()).toEqual(['ride_open']);
    expect(engine.drainAudioEvents()).toEqual([]);
  });

  it('keeps build_place and breakdown detection working across fleet units', () => {
    const f = createFleetApp();
    const built = buildTwoCoasters(f);
    const engine = new SimulationEngine({ ...f.runtime, scenario: f.scenario });
    expect(engine.drainAudioEvents()).toEqual([]);

    // Committed world placement still emits build_place.
    expect(f.world.placePath(17, 2)).toBe(true);
    expect(engine.drainAudioEvents()).toEqual(['build_place']);
    expect(engine.drainAudioEvents()).toEqual([]);

    // Staff breakdown events still emit for either fleet coaster.
    expect(f.staff.forceBreakdown('coaster', built.coaster2.id)).toBe(true);
    expect(engine.drainAudioEvents()).toEqual(['breakdown']);
    expect(engine.drainAudioEvents()).toEqual([]);
    expect(staffBindAll(f)).toBe(true);
  });
});
