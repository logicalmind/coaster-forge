/**
 * CoasterForge — Deterministic simulation orchestrator & audio event collector
 * (Milestone 8, T8.1)
 * =============================================================================
 * Pure, headless implementation of the locked `SimulationEngine` contract in
 * `src/core/types.ts`.
 *
 * Responsibilities:
 *  - advance all simulation managers in the single locked fixed-step order
 *    (`collect` → clock → guests → flatRides → operations → staff → physics →
 *    research → scenario → `collect`);
 *  - observe committed manager state deltas and enqueue the closed six-tag
 *    `AudioEvent` vocabulary in canonical order;
 *  - own the bounded FIFO frame event queue (`AUDIO_EVENT_QUEUE_MAX`, oldest
 *    evicted first) plus the once-per-frame `drainAudioEvents()` consume call;
 *  - re-seed every detection baseline from live state on construction and on
 *    `reset()`/`reseed()` without replaying historical events.
 *
 * Pure TypeScript: no `three`, DOM, wall-clock time or randomness.
 */
import {
  AUDIO_EVENT_QUEUE_MAX,
  COASTER_CLICK_DISTANCE_INTERVAL,
  type AudioEvent,
  type ScenarioId,
  type ScenarioManager,
  type ScenarioStatus,
  type SimulationEngine as SimulationEngineContract,
  type SimulationEngineContext,
} from '../types.ts';

/**
 * The locked M7 `ScenarioRuntime` alias does not list the scenario manager even
 * though the T8.0 contract prose and app construction example pass it. Accept
 * it as an optional extension so both the locked alias and the documented
 * construction shape typecheck; when present it drives win-edge detection.
 */
type EngineContext = SimulationEngineContext & {
  readonly scenario?: ScenarioManager;
};

/** Six tracked build-placement object categories. */
interface BuildCounts {
  readonly paths: number;
  readonly tracks: number;
  readonly stalls: number;
  readonly scenery: number;
  readonly booths: number;
  readonly flats: number;
}

/** Wraps a distance into [0, length) (matches the physics path convention). */
function wrapDistance(distance: number, length: number): number {
  if (!Number.isFinite(distance) || !Number.isFinite(length) || length <= 0) return 0;
  let wrapped = distance % length;
  if (wrapped < 0) wrapped += length;
  return wrapped;
}

function heightsEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function countBuildObjects(context: EngineContext): BuildCounts {
  let paths = 0;
  let tracks = 0;
  for (const tile of context.map.getTiles()) {
    if (tile.occupancy === 'path') paths += 1;
    else if (tile.occupancy === 'track') tracks += 1;
  }
  return {
    paths,
    tracks,
    stalls: context.map.getStalls().length,
    scenery: context.map.getScenery().length,
    booths: context.map.getRideEntranceExits().length,
    flats: context.flatRides.getFlatRides().length,
  };
}

/**
 * Deterministic fixed-step orchestrator implementing `SimulationEngine`.
 * Construct with the live manager runtime (including the scenario manager) once
 * all managers exist and before the first tick.
 */
export class SimulationEngine implements SimulationEngineContract {
  private readonly context: EngineContext;
  private readonly scenario: ScenarioManager | null;
  private readonly queue: AudioEvent[] = [];

  // --- build_place baseline -------------------------------------------------
  private baseRevision = 0;
  private baseHeights: number[] = [];
  private basePaths = 0;
  private baseTracks = 0;
  private baseStalls = 0;
  private baseScenery = 0;
  private baseBooths = 0;
  private baseFlats = 0;

  // --- cash_earn baseline ---------------------------------------------------
  private lastLedgerId = 0;
  private lastTotalEarned = 0;
  private lastTotalSpent = 0;
  private lastStartingCash = 0;

  // --- ride_open baseline ---------------------------------------------------
  private lastOpenEventId = 0;

  // --- breakdown baseline ---------------------------------------------------
  private lastBreakdownEventId = 0;

  // --- coaster_click state --------------------------------------------------
  private clickCoasterId: number | null = null;
  private clickOnChain = false;
  private clickPrevDistance = 0;
  private clickPrevElapsed = 0;
  private clickAccumulator = 0;

  // --- scenario_win baseline ------------------------------------------------
  private lastScenarioId: ScenarioId | null = null;
  private lastScenarioStatus: ScenarioStatus | null = null;

  constructor(context: EngineContext) {
    this.context = context;
    this.scenario = context.scenario ?? null;
    this.seedBaselines();
  }

  // ---------------------------------------------------------------------------
  // SimulationEngine contract
  // ---------------------------------------------------------------------------

  tick(dt: number): void {
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) return;

    // 0. Capture committed external changes since the last observation.
    this.collect();

    const c = this.context;

    // 1. Advance the bound park clock before any manager ticks.
    if (c.clock !== undefined) {
      c.clock.setElapsedSeconds(c.clock.getElapsedSeconds() + dt);
    }

    // 2. M9: expire campaigns before guests spawn/demand checks.
    if (c.marketing !== undefined) c.marketing.tick(dt);

    // 3–8. Locked M8 manager order (guests, flat rides, operations, staff,
    // physics, research).
    c.guests.tick(dt);
    c.flatRides.tick(dt);
    // 3-8. With a fleet, tick every unit's operations/physics exactly once.
    if (c.coasterFleet !== undefined) {
      c.coasterFleet.tickOperations(dt);
    } else {
      c.operations.tick(dt);
    }
    c.staff.tick(dt);
    if (c.coasterFleet !== undefined) {
      c.coasterFleet.tickPhysics(dt);
    } else {
      c.physics.tick(dt);
    }
    c.research.tick(dt);

    // 9. M9: loan interest + monthly financial report rollover after wages/R&D.
    if (c.finance !== undefined) c.finance.tick(dt);

    // 10. Scenario objective / deadline evaluation.
    if (this.scenario !== null) this.scenario.tick(dt);

    // 11. Capture every event produced by this fixed step.
    this.collect();
  }

  collect(): void {
    this.collectBuildPlace();
    this.collectCashEarn();
    this.collectRideOpen();
    this.collectBreakdown();
    this.collectCoasterClick();
    this.collectScenarioWin();
  }

  drainAudioEvents(): AudioEvent[] {
    this.collect();
    const events = this.queue.slice();
    this.queue.length = 0;
    return events;
  }

  peekAudioEvents(): readonly AudioEvent[] {
    return this.queue.slice();
  }

  reset(): void {
    this.queue.length = 0;
    this.seedBaselines();
  }

  reseed(): void {
    this.reset();
  }

  // ---------------------------------------------------------------------------
  // Baseline seeding
  // ---------------------------------------------------------------------------

  private seedBaselines(): void {
    const c = this.context;

    // build_place
    this.baseRevision = c.map.revision;
    this.baseHeights = c.map.getCornerHeights().slice();
    const counts = countBuildObjects(c);
    this.basePaths = counts.paths;
    this.baseTracks = counts.tracks;
    this.baseStalls = counts.stalls;
    this.baseScenery = counts.scenery;
    this.baseBooths = counts.booths;
    this.baseFlats = counts.flats;

    // cash_earn
    const transactions = c.economy.transactions;
    this.lastLedgerId =
      transactions.length > 0 ? transactions[transactions.length - 1].id : 0;
    this.lastTotalEarned = c.economy.totalEarned;
    this.lastTotalSpent = c.economy.totalSpent;
    this.lastStartingCash = c.economy.startingCash;

    // ride_open (aggregate across fleet units when present)
    if (c.coasterFleet !== undefined) {
      // Reconcile the aggregate opened-ride pointer without replaying.
      c.coasterFleet.getOpenedRideId();
      this.lastOpenEventId = c.coasterFleet.getOpenEventId();
    } else {
      this.lastOpenEventId = c.operations.openEventId;
    }

    // breakdown
    this.lastBreakdownEventId = c.staff.lastBreakdownEventId;

    // coaster_click
    this.seedClickBaseline();

    // scenario_win
    this.seedScenarioBaseline();
  }

  private seedClickBaseline(): void {
    const physics =
      this.context.coasterFleet !== undefined
        ? this.context.coasterFleet.getActiveUnit().physics
        : this.context.physics;
    const coaster = physics.coaster;
    const train = physics.train;
    this.clickCoasterId = coaster !== null ? coaster.id : null;
    this.clickAccumulator = 0;
    this.clickPrevDistance = 0;
    this.clickPrevElapsed = 0;
    if (
      coaster !== null &&
      train !== null &&
      train.state === 'running' &&
      train.onChainLift
    ) {
      this.clickOnChain = true;
      this.clickPrevDistance = train.distance;
      this.clickPrevElapsed = train.elapsedSeconds;
    } else {
      this.clickOnChain = false;
    }
  }

  private seedScenarioBaseline(): void {
    if (this.scenario === null) {
      this.lastScenarioId = null;
      this.lastScenarioStatus = null;
      return;
    }
    this.lastScenarioId = this.scenario.scenarioId;
    this.lastScenarioStatus = this.scenario.status;
  }

  // ---------------------------------------------------------------------------
  // Queue helpers
  // ---------------------------------------------------------------------------

  private enqueue(event: AudioEvent): void {
    if (this.queue.length >= AUDIO_EVENT_QUEUE_MAX) {
      this.queue.shift();
    }
    this.queue.push(event);
  }

  // ---------------------------------------------------------------------------
  // 1. build_place — committed placements / terrain edits only
  // ---------------------------------------------------------------------------

  private collectBuildPlace(): void {
    const c = this.context;
    const currentRevision = c.map.revision;
    if (currentRevision === this.baseRevision) return;

    const current = countBuildObjects(c);
    const baseline: BuildCounts = {
      paths: this.basePaths,
      tracks: this.baseTracks,
      stalls: this.baseStalls,
      scenery: this.baseScenery,
      booths: this.baseBooths,
      flats: this.baseFlats,
    };

    let newObjects = 0;
    let absoluteChanges = 0;
    const deltas: readonly [number, number][] = [
      [current.paths, baseline.paths],
      [current.tracks, baseline.tracks],
      [current.stalls, baseline.stalls],
      [current.scenery, baseline.scenery],
      [current.booths, baseline.booths],
      [current.flats, baseline.flats],
    ];
    for (const [now, before] of deltas) {
      const delta = now - before;
      if (delta > 0) newObjects += delta;
      absoluteChanges += Math.abs(delta);
    }

    const currentHeights = c.map.getCornerHeights();
    const heightsChanged = !heightsEqual(this.baseHeights, currentHeights);
    const revisionGrowth = Math.max(0, currentRevision - this.baseRevision);

    let terrainEdits = 0;
    if (heightsChanged && revisionGrowth > 0) {
      terrainEdits = Math.max(0, revisionGrowth - absoluteChanges);
    }

    const total = newObjects + terrainEdits;
    for (let i = 0; i < total; i++) {
      this.enqueue('build_place');
    }

    this.baseRevision = currentRevision;
    this.baseHeights = currentHeights.slice();
    this.basePaths = current.paths;
    this.baseTracks = current.tracks;
    this.baseStalls = current.stalls;
    this.baseScenery = current.scenery;
    this.baseBooths = current.booths;
    this.baseFlats = current.flats;
  }

  // ---------------------------------------------------------------------------
  // 2. cash_earn — positive stall sales / ride tickets since last observation
  // ---------------------------------------------------------------------------

  private collectCashEarn(): void {
    const eco = this.context.economy;
    const transactions = eco.transactions;
    const latestId =
      transactions.length > 0 ? transactions[transactions.length - 1].id : 0;
    const totalEarned = eco.totalEarned;
    const totalSpent = eco.totalSpent;
    const startingCash = eco.startingCash;

    const discontinuity =
      latestId < this.lastLedgerId ||
      totalEarned < this.lastTotalEarned ||
      totalSpent < this.lastTotalSpent ||
      startingCash !== this.lastStartingCash;

    if (discontinuity) {
      this.lastLedgerId = latestId;
      this.lastTotalEarned = totalEarned;
      this.lastTotalSpent = totalSpent;
      this.lastStartingCash = startingCash;
      return;
    }

    for (const tx of transactions) {
      if (tx.id <= this.lastLedgerId) continue;
      if (
        (tx.kind === 'stall-sale' || tx.kind === 'ride-ticket') &&
        tx.amount > 0
      ) {
        this.enqueue('cash_earn');
      }
    }

    if (latestId > this.lastLedgerId) this.lastLedgerId = latestId;
    this.lastTotalEarned = totalEarned;
    this.lastTotalSpent = totalSpent;
    this.lastStartingCash = startingCash;
  }

  // ---------------------------------------------------------------------------
  // 3. ride_open — committed CoasterOperations.open() edges only
  // ---------------------------------------------------------------------------

  private collectRideOpen(): void {
    const fleet = this.context.coasterFleet;
    const currentId =
      fleet !== undefined ? fleet.getOpenEventId() : this.context.operations.openEventId;
    if (fleet !== undefined) {
      // Reconcile the aggregate opened-ride pointer after the open counters so
      // the visual confetti origin always names a live map booth.
      fleet.getOpenedRideId();
    }
    if (currentId < this.lastOpenEventId) {
      this.lastOpenEventId = currentId;
      return;
    }
    for (let id = this.lastOpenEventId; id < currentId; id++) {
      this.enqueue('ride_open');
    }
    this.lastOpenEventId = currentId;
  }

  // ---------------------------------------------------------------------------
  // 4. breakdown — StaffManager 'breakdown' trigger events only
  // ---------------------------------------------------------------------------

  private collectBreakdown(): void {
    const staff = this.context.staff;
    const currentLastId = staff.lastBreakdownEventId;
    if (currentLastId < this.lastBreakdownEventId) {
      // Staff reset/import: fresh event id space, re-seed without replay.
      this.lastBreakdownEventId = currentLastId;
      return;
    }

    const events = staff.getBreakdownEvents();
    for (const event of events) {
      if (event.id <= this.lastBreakdownEventId) continue;
      if (event.type === 'breakdown') this.enqueue('breakdown');
    }
    this.lastBreakdownEventId = currentLastId;
  }

  // ---------------------------------------------------------------------------
  // 5. coaster_click — distance-driven chain-lift ratchet ticks
  // ---------------------------------------------------------------------------

  private collectCoasterClick(): void {
    const physics =
      this.context.coasterFleet !== undefined
        ? this.context.coasterFleet.getActiveUnit().physics
        : this.context.physics;
    const coaster = physics.coaster;
    const train = physics.train;
    const eligible =
      coaster !== null &&
      train !== null &&
      train.state === 'running' &&
      train.onChainLift;

    if (!eligible) {
      this.clickCoasterId = coaster !== null ? coaster.id : null;
      this.clickOnChain = false;
      this.clickAccumulator = 0;
      this.clickPrevDistance = 0;
      this.clickPrevElapsed = 0;
      return;
    }

    // Idempotent repeated observation of the exact same sample (e.g. tick's
    // closing collect followed by drainAudioEvents' collect): no-op so the
    // carried distance remainder survives.
    if (
      this.clickOnChain &&
      this.clickCoasterId === coaster.id &&
      train.elapsedSeconds === this.clickPrevElapsed &&
      train.distance === this.clickPrevDistance
    ) {
      return;
    }

    // Entering the chain from an off-chain sample, switching coasters, or a
    // non-increasing elapsedSeconds (dispatch/reset/load) re-anchors without
    // emitting or carrying stale distance.
    if (
      !this.clickOnChain ||
      this.clickCoasterId !== coaster.id ||
      !(train.elapsedSeconds > this.clickPrevElapsed)
    ) {
      this.clickCoasterId = coaster.id;
      this.clickOnChain = true;
      this.clickPrevDistance = train.distance;
      this.clickPrevElapsed = train.elapsedSeconds;
      this.clickAccumulator = 0;
      return;
    }

    const travel = wrapDistance(
      train.distance - this.clickPrevDistance,
      coaster.length,
    );
    this.clickPrevDistance = train.distance;
    this.clickPrevElapsed = train.elapsedSeconds;
    this.clickAccumulator += travel;

    const clicks = Math.floor(
      this.clickAccumulator / COASTER_CLICK_DISTANCE_INTERVAL,
    );
    if (clicks > 0) {
      this.clickAccumulator -= clicks * COASTER_CLICK_DISTANCE_INTERVAL;
      for (let i = 0; i < clicks; i++) {
        this.enqueue('coaster_click');
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 6. scenario_win — one event per non-won → won status edge
  // ---------------------------------------------------------------------------

  private collectScenarioWin(): void {
    const scenario = this.scenario;
    if (scenario === null) return;
    const id = scenario.scenarioId;
    const status = scenario.status;

    if (this.lastScenarioId !== id) {
      // Scenario switch/hydration observed without reset(): re-seed silently.
      this.lastScenarioId = id;
      this.lastScenarioStatus = status;
      return;
    }

    if (status === 'won' && this.lastScenarioStatus !== 'won') {
      this.enqueue('scenario_win');
    }
    this.lastScenarioStatus = status;
  }
}
