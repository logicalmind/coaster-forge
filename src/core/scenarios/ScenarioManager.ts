/**
 * CoasterForge — ScenarioManager (Milestone 7, T7.1)
 * =============================================================================
 * Pure, headless implementation of the locked `ScenarioManager` contract in
 * `src/core/types.ts`.
 *
 * Owns the active scenario id/definition/status/clock and evaluates live
 * objective progress and win/lose conditions. It holds one-way read references
 * to the runtime managers and never owns their state; `startScenario(id)` is
 * the single place that applies scenario terrain/cash/research/guest/staff
 * presets in the locked order. Deterministic: no PRNG, no wall-clock time.
 */
import {
  DEFAULT_SCENARIO_ID,
  GRID_SIZE,
  PARK_ENTRANCE,
  STAFF_BREAKDOWN_CHANCE_PER_SECOND,
  WATER_LEVEL,
  type Coaster,
  type ScenarioCatalog as ScenarioCatalogContract,
  type ScenarioDefinition,
  type ScenarioId,
  type ScenarioLoseReason,
  type ScenarioManager as ScenarioManagerContract,
  type ScenarioManagerOptions,
  type ScenarioObjectiveKind,
  type ScenarioObjectiveProgress,
  type ScenarioRuntime,
  type ScenarioSnapshot,
  type ScenarioStatus,
  type ScenarioTerrain,
  type ThemePalette,
} from '../types.ts';
import {
  validateCornerLattice,
  validateScenarioSnapshot,
} from '../sim/SaveValidation.ts';
import { ScenarioCatalog } from './ScenarioCatalog.ts';

function clamp01(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/** Validates a generated terrain snapshot against the definition guarantees. */
function validateGeneratedTerrain(
  definition: ScenarioDefinition,
  terrain: ScenarioTerrain | null,
): boolean {
  if (terrain === null || typeof terrain !== 'object') return false;
  if (terrain.scenarioId !== definition.id) return false;
  if (terrain.palette !== definition.palette) return false;
  const heights = validateCornerLattice(terrain.cornerHeights);
  if (heights === null) return false;

  const lattice = GRID_SIZE + 1;
  // Every tile within entranceDryRadius (Chebyshev) of the entrance is dry.
  const radius = definition.terrain.entranceDryRadius;
  const minX = Math.max(0, PARK_ENTRANCE.x - radius);
  const maxX = Math.min(GRID_SIZE - 1, PARK_ENTRANCE.x + radius);
  const minZ = Math.max(0, PARK_ENTRANCE.z - radius);
  const maxZ = Math.min(GRID_SIZE - 1, PARK_ENTRANCE.z + radius);
  for (let z = minZ; z <= maxZ; z++) {
    for (let x = minX; x <= maxX; x++) {
      const corners = [
        heights[z * lattice + x],
        heights[z * lattice + x + 1],
        heights[(z + 1) * lattice + x + 1],
        heights[(z + 1) * lattice + x],
      ];
      if (Math.min(...corners) < WATER_LEVEL) return false;
    }
  }

  // At least one water tile (some corner below the waterline).
  let hasWater = false;
  for (let z = 0; z < GRID_SIZE && !hasWater; z++) {
    for (let x = 0; x < GRID_SIZE; x++) {
      const corners = [
        heights[z * lattice + x],
        heights[z * lattice + x + 1],
        heights[(z + 1) * lattice + x + 1],
        heights[(z + 1) * lattice + x],
      ];
      if (Math.min(...corners) < WATER_LEVEL) {
        hasWater = true;
        break;
      }
    }
  }
  return hasWater;
}

/**
 * Deterministic scenario lifecycle + objective evaluator implementing the
 * locked `ScenarioManager` contract.
 */
export class ScenarioManager implements ScenarioManagerContract {
  private readonly runtime: ScenarioRuntime;
  private readonly catalog: ScenarioCatalogContract;

  private scenarioIdValue: ScenarioId;
  private definitionValue: ScenarioDefinition;
  private statusValue: ScenarioStatus = 'in_progress';
  private elapsedSecondsValue = 0;
  private wonAtSecondsValue: number | null = null;
  private lostAtSecondsValue: number | null = null;
  private loseReasonValue: ScenarioLoseReason | null = null;
  private guestSeedValue: number;

  constructor(runtime: ScenarioRuntime, options?: ScenarioManagerOptions) {
    this.runtime = runtime;
    const catalogOption = options?.catalog;
    this.catalog = catalogOption ?? new ScenarioCatalog();

    const requested = options?.initialScenarioId ?? DEFAULT_SCENARIO_ID;
    let definition = this.catalog.getScenario(requested);
    if (definition === null) {
      definition = this.catalog.getScenario(DEFAULT_SCENARIO_ID);
    }
    if (definition === null) {
      definition = this.catalog.definitions[0] ?? null;
    }
    if (definition === null) {
      // A catalog without any definitions is a caller contract violation; fall
      // back to the locked default definition so the manager stays total.
      definition = new ScenarioCatalog().getScenario(DEFAULT_SCENARIO_ID) as ScenarioDefinition;
    }
    this.definitionValue = definition;
    this.scenarioIdValue = definition.id;
    this.guestSeedValue = definition.guestSeed;
    const initialElapsed = options?.initialElapsedSeconds;
    this.elapsedSecondsValue =
      typeof initialElapsed === 'number' &&
      Number.isFinite(initialElapsed) &&
      initialElapsed >= 0
        ? initialElapsed
        : 0;
  }

  // ---------------------------------------------------------------------------
  // ScenarioView / ThemePaletteView
  // ---------------------------------------------------------------------------

  get scenarioId(): ScenarioId {
    return this.scenarioIdValue;
  }

  get definition(): ScenarioDefinition {
    return this.definitionValue;
  }

  get status(): ScenarioStatus {
    return this.statusValue;
  }

  get statusReason(): ScenarioLoseReason | null {
    return this.loseReasonValue;
  }

  get elapsedSeconds(): number {
    return this.elapsedSecondsValue;
  }

  get wonAtSeconds(): number | null {
    return this.wonAtSecondsValue;
  }

  get lostAtSeconds(): number | null {
    return this.lostAtSecondsValue;
  }

  get guestSeed(): number {
    return this.guestSeedValue;
  }

  get remainingSeconds(): number | null {
    const limit = this.definitionValue.timeLimitSeconds;
    if (limit === null) return null;
    const remaining = limit - this.elapsedSecondsValue;
    return remaining > 0 ? remaining : 0;
  }

  get themePalette(): ThemePalette {
    return this.definitionValue.palette;
  }

  getDefinitions(): readonly ScenarioDefinition[] {
    return this.catalog.definitions;
  }

  getObjectiveProgress(): readonly ScenarioObjectiveProgress[] {
    const objectives = this.definitionValue.objectives;
    if (objectives.length === 0) return [];
    const result: ScenarioObjectiveProgress[] = [];
    for (const objective of objectives) {
      const raw = this.metric(objective.kind);
      const current =
        typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0;
      const target = objective.target;
      const completed = current >= target;
      const fraction =
        !Number.isFinite(target) || target <= 0
          ? 1
          : clamp01(current / target);
      const item: ScenarioObjectiveProgress =
        objective.unit === undefined
          ? {
              id: objective.id,
              kind: objective.kind,
              label: objective.label,
              current,
              target,
              completed,
              fraction,
            }
          : {
              id: objective.id,
              kind: objective.kind,
              label: objective.label,
              current,
              target,
              unit: objective.unit,
              completed,
              fraction,
            };
      result.push(Object.freeze(item));
    }
    return Object.freeze(result);
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  startScenario(id: ScenarioId): boolean {
    const definition = this.catalog.getScenario(id);
    if (definition === null) return false;
    const terrain = this.catalog.generateTerrain(id);
    if (!validateGeneratedTerrain(definition, terrain)) return false;
    const heights = (terrain as ScenarioTerrain).cornerHeights;
    const r = this.runtime;

    // Locked 11-step reset order (all validation above happened first).
    // With a fleet, resetAll replaces operations.reset + builder/physics clears
    // and runs before guests.reset/map.applyScenarioTerrain.
    const fleet = r.coasterFleet;
    if (fleet !== undefined) {
      fleet.resetAll();
    } else {
      r.operations.reset();
    }
    r.flatRides.reset();
    r.staff.reset({
      seed: definition.staffSeed,
      autoBreakdowns: true,
      breakdownChancePerSecond: STAFF_BREAKDOWN_CHANCE_PER_SECOND,
      forcedBreakdown: null,
    });
    if (fleet === undefined) {
      r.builder.clear();
      r.physics.setCoaster(null);
    }
    r.guests.reset({ seed: definition.guestSeed });
    r.map.applyScenarioTerrain(heights);
    r.economy.reset(definition.startingCash);
    // M9: no loan/campaign survives a scenario start/restart. When finance ===
    // economy, reset() above already reset finance state; resetFinance() is
    // idempotent.
    r.finance?.resetFinance();
    r.marketing?.reset();
    r.research.applyScenario(definition);
    r.clock?.setElapsedSeconds(0);

    this.scenarioIdValue = definition.id;
    this.definitionValue = definition;
    this.statusValue = 'in_progress';
    this.elapsedSecondsValue = 0;
    this.wonAtSecondsValue = null;
    this.lostAtSecondsValue = null;
    this.loseReasonValue = null;
    this.guestSeedValue = definition.guestSeed;
    return true;
  }

  restartScenario(): boolean {
    return this.startScenario(this.scenarioIdValue);
  }

  tick(dt: number): void {
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) return;
    if (this.statusValue !== 'in_progress') return;

    this.elapsedSecondsValue += dt;

    const objectives = this.definitionValue.objectives;
    if (objectives.length > 0) {
      const progress = this.getObjectiveProgress();
      if (progress.every((item) => item.completed)) {
        this.statusValue = 'won';
        this.wonAtSecondsValue = this.elapsedSecondsValue;
        this.lostAtSecondsValue = null;
        this.loseReasonValue = null;
        return;
      }
    }

    const failBelow = this.definitionValue.failBelowParkRating;
    if (failBelow !== null && this.runtime.staff.parkRating < failBelow) {
      this.statusValue = 'lost';
      this.lostAtSecondsValue = this.elapsedSecondsValue;
      this.wonAtSecondsValue = null;
      this.loseReasonValue = 'park_rating';
      return;
    }

    const limit = this.definitionValue.timeLimitSeconds;
    if (limit !== null && this.elapsedSecondsValue >= limit) {
      this.statusValue = 'lost';
      this.lostAtSecondsValue = this.elapsedSecondsValue;
      this.wonAtSecondsValue = null;
      this.loseReasonValue = 'deadline';
    }
  }

  // ---------------------------------------------------------------------------
  // Snapshot save/load
  // ---------------------------------------------------------------------------

  exportScenarioSnapshot(): ScenarioSnapshot {
    return {
      scenarioId: this.scenarioIdValue,
      status: this.statusValue,
      elapsedSeconds: this.elapsedSecondsValue,
      wonAtSeconds: this.wonAtSecondsValue,
      lostAtSeconds: this.lostAtSecondsValue,
      loseReason: this.loseReasonValue,
      guestSeed: this.guestSeedValue,
    };
  }

  importScenarioSnapshot(snapshot: ScenarioSnapshot): boolean {
    const issue = validateScenarioSnapshot(snapshot);
    if (issue !== null) return false;
    const snap = snapshot as ScenarioSnapshot;
    const definition = this.catalog.getScenario(snap.scenarioId);
    if (definition === null) return false;

    this.scenarioIdValue = snap.scenarioId;
    this.definitionValue = definition;
    this.statusValue = snap.status;
    this.elapsedSecondsValue = snap.elapsedSeconds;
    this.wonAtSecondsValue = snap.wonAtSeconds;
    this.lostAtSecondsValue = snap.lostAtSeconds;
    this.loseReasonValue = snap.loseReason;
    this.guestSeedValue = snap.guestSeed;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Objective metric reads
  // ---------------------------------------------------------------------------

  /** Closed (`builder.getCoaster() !== null`) coasters across fleet units. */
  private closedFleetCoasters(): readonly Coaster[] {
    const fleet = this.runtime.coasterFleet;
    if (fleet === undefined) return [];
    const closed: Coaster[] = [];
    for (const unit of fleet.getUnits()) {
      const coaster = unit.builder.getCoaster();
      if (coaster !== null) closed.push(coaster);
    }
    return closed;
  }

  private metric(kind: ScenarioObjectiveKind): number {
    const r = this.runtime;
    const fleet = r.coasterFleet;
    switch (kind) {
      case 'guest_count':
        return r.guests.guestCount;
      case 'cash':
        return r.economy.cash;
      case 'park_rating':
        return r.staff.parkRating;
      case 'ride_count':
        if (fleet !== undefined) {
          return r.flatRides.getFlatRides().length + this.closedFleetCoasters().length;
        }
        return r.flatRides.getFlatRides().length + (r.builder.getCoaster() !== null ? 1 : 0);
      case 'flat_ride_count':
        return r.flatRides.getFlatRides().length;
      case 'coaster_count':
        if (fleet !== undefined) return this.closedFleetCoasters().length;
        return r.builder.getCoaster() !== null ? 1 : 0;
      case 'scenery_count':
        return r.map.getSceneryStats().total;
      case 'stall_count':
        return r.map.getStalls().length;
      case 'staff_count':
        return r.staff.staffCount;
      case 'riders_completed':
        if (fleet !== undefined) {
          return (
            fleet.getRiderStatsTotals().ridersCompleted +
            r.flatRides.stats.ridersCompleted
          );
        }
        return r.operations.stats.ridersCompleted + r.flatRides.stats.ridersCompleted;
      case 'completed_rides':
        if (fleet !== undefined) {
          return fleet.getRiderStatsTotals().completedRides + r.flatRides.stats.completedCycles;
        }
        return r.operations.stats.completedRides + r.flatRides.stats.completedCycles;
      case 'coaster_excitement': {
        if (fleet !== undefined) {
          let maxExcitement = 0;
          for (const coaster of this.closedFleetCoasters()) {
            if (coaster.ratings.excitement > maxExcitement) {
              maxExcitement = coaster.ratings.excitement;
            }
          }
          return maxExcitement;
        }
        const coaster = r.builder.getCoaster();
        return coaster !== null ? coaster.ratings.excitement : 0;
      }
      case 'research_unlocked':
        return r.research.unlockedCount;
      default:
        return 0;
    }
  }
}
