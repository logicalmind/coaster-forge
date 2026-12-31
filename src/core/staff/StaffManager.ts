/**
 * CoasterForge — StaffManager (Milestone 6, T6.1)
 * =============================================================================
 * Pure, headless implementation of the locked `StaffManager` contract declared
 * in `src/core/types.ts`.
 *
 * Owns:
 *  - staff entities (handymen / mechanics), deterministic patrol/cleaning and
 *    mechanic dispatch/repair state machines;
 *  - deterministic fixed-step monthly wages (`economy.spend` only);
 *  - breakdown metadata (kind, timers, assigned mechanic, bounded event log)
 *    driven by a dedicated seeded mulberry32 PRNG;
 *  - the live cached 0..999 park rating computed from bound guest/ride views.
 *
 * One-way references only: `bindGuests(guests)`, `bindRides(coaster,
 * flatRides)` (single-coaster legacy binding) and `bindCoasterRides(coasters)`
 * (multi-coaster list preserving the flat-ride binding). None of the bound
 * managers references this manager. All timing is fixed-step and
 * deterministic; no `three`, DOM, wall-clock time or `Math.random`.
 */
import {
  BREAKDOWN_AUTO_RECOVER_SECONDS,
  BREAKDOWN_EVENT_LOG_MAX,
  BREAKDOWN_KINDS,
  ELEVATION_UNIT,
  MECHANIC_REPAIR_SECONDS,
  PARK_RATING_NEUTRAL_HAPPINESS,
  PATH_RAMP_STEP,
  RIDE_KINDS,
  STAFF_BREAKDOWN_CHANCE_PER_SECOND,
  STAFF_DEFAULT_SEED,
  STAFF_MAX_COUNT,
  STAFF_SWEEP_SECONDS,
  STAFF_TYPES,
  STAFF_WAGE_LABELS,
  STAFF_WAGE_PERIOD_SECONDS,
  STAFF_WAGES,
  STAFF_WALK_SPEED,
  TILE_SIZE,
  type BreakdownCoasterOperations,
  type BreakdownEvent,
  type BreakdownEventType,
  type BreakdownFlatRideManager,
  type BreakdownKind,
  type BreakdownStatus,
  type BuildRotation,
  type EconomyManager as EconomyManagerContract,
  type ForcedBreakdown,
  type GridPos,
  type GuestThought,
  type LitterItem,
  type ParkMap,
  type ParkRatingFactors,
  type RideKind,
  type StaffEntity,
  type StaffGuestManager,
  type StaffManagerOptions,
  type SaveableStaffManager,
  type StaffManagerSnapshot,
  type StaffState,
  type StaffStats,
  type StaffType,
  type WorldPoint,
} from '../types.ts';
import { makeLiveMapContext, validateStaffSnapshot } from '../sim/SaveValidation.ts';
import { PATH_DIRECTIONS, findPath, tileIndexOf } from '../guests/Pathfinder.ts';
import { ParkRating } from '../sim/ParkRating.ts';

const EPSILON = 1e-12;

const EMPTY_LITTER: readonly LitterItem[] = Object.freeze([]);
const EMPTY_THOUGHTS: readonly GuestThought[] = Object.freeze([]);

// -----------------------------------------------------------------------------
// Small helpers
// -----------------------------------------------------------------------------

function isRideKind(value: unknown): value is RideKind {
  return typeof value === 'string' && (RIDE_KINDS as readonly string[]).includes(value);
}

function isBreakdownKind(value: unknown): value is BreakdownKind {
  return typeof value === 'string' && (BREAKDOWN_KINDS as readonly string[]).includes(value);
}

function isStaffType(value: unknown): value is StaffType {
  return typeof value === 'string' && (STAFF_TYPES as readonly string[]).includes(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function normalizeSeed(seed: unknown, fallback: number): number {
  if (typeof seed !== 'number' || !Number.isFinite(seed)) return fallback;
  return Math.floor(seed) >>> 0;
}

function normalizeChance(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return STAFF_BREAKDOWN_CHANCE_PER_SECOND;
  }
  return Math.min(1, value);
}

function normalizeForced(value: ForcedBreakdown | null | undefined): ForcedBreakdown | null {
  if (value === null || value === undefined || typeof value !== 'object') return null;
  return {
    rideKind: value.rideKind,
    rideId: value.rideId,
    kind: value.kind,
  };
}

/** Direction of travel (BuildRotation 0=N, 90=E, 180=S, 270=W). */
function headingBetween(from: GridPos, to: GridPos): BuildRotation {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  if (dz < 0) return 0;
  if (dx > 0) return 90;
  if (dz > 0) return 180;
  if (dx < 0) return 270;
  return 0;
}

// -----------------------------------------------------------------------------
// Internal mutable records
// -----------------------------------------------------------------------------

interface InternalStaff {
  readonly id: number;
  readonly type: StaffType;
  state: StaffState;
  tile: { x: number; z: number };
  position: { x: number; y: number; z: number };
  heading: BuildRotation;
  targetTile: GridPos | null;
  targetLitterId: number | null;
  targetRideKind: RideKind | null;
  targetRideId: number | null;
  sweepRemainingSeconds: number;
  repairRemainingSeconds: number;
  path: GridPos[];
  pathIndex: number;
  moveProgress: number;
  view: StaffEntity;
}

interface StatusRecord {
  rideKind: RideKind;
  rideId: number;
  state: 'broken_down' | 'repairing';
  kind: BreakdownKind;
  repairTile: { x: number; z: number };
  position: { x: number; y: number; z: number };
  brokenAtSeconds: number;
  repairRemainingSeconds: number;
  autoRecoverRemainingSeconds: number;
  mechanicId: number | null;
}

function createStaffView(staff: InternalStaff): StaffEntity {
  return Object.freeze({
    get id(): number {
      return staff.id;
    },
    get type(): StaffType {
      return staff.type;
    },
    get state(): StaffState {
      return staff.state;
    },
    get tile(): GridPos {
      return Object.freeze({ x: staff.tile.x, z: staff.tile.z });
    },
    get position(): WorldPoint {
      return Object.freeze({
        x: staff.position.x,
        y: staff.position.y,
        z: staff.position.z,
      });
    },
    get heading(): BuildRotation {
      return staff.heading;
    },
    get targetTile(): GridPos | null {
      return staff.targetTile === null
        ? null
        : Object.freeze({ x: staff.targetTile.x, z: staff.targetTile.z });
    },
    get targetLitterId(): number | null {
      return staff.targetLitterId;
    },
    get targetRideKind(): RideKind | null {
      return staff.targetRideKind;
    },
    get targetRideId(): number | null {
      return staff.targetRideId;
    },
    get sweepRemainingSeconds(): number {
      return staff.sweepRemainingSeconds;
    },
    get repairRemainingSeconds(): number {
      return staff.repairRemainingSeconds;
    },
    get wagePerMonth(): number {
      return STAFF_WAGES[staff.type];
    },
  }) as StaffEntity;
}

function snapshotStatus(record: StatusRecord): BreakdownStatus {
  return Object.freeze({
    rideKind: record.rideKind,
    rideId: record.rideId,
    state: record.state,
    kind: record.kind,
    repairTile: Object.freeze({ x: record.repairTile.x, z: record.repairTile.z }),
    position: Object.freeze({
      x: record.position.x,
      y: record.position.y,
      z: record.position.z,
    }),
    brokenAtSeconds: record.brokenAtSeconds,
    repairRemainingSeconds: record.repairRemainingSeconds,
    autoRecoverRemainingSeconds: record.autoRecoverRemainingSeconds,
    mechanicId: record.mechanicId,
  });
}

// -----------------------------------------------------------------------------
// StaffManager
// -----------------------------------------------------------------------------

/**
 * Deterministic staff AI / breakdown / park-rating manager implementing
 * `StaffManager`. Construct with `new StaffManager(map, economy, options?)`.
 */
export class StaffManager implements SaveableStaffManager {
  private readonly map: ParkMap;
  private readonly economy: EconomyManagerContract;

  // One-way bindings (never referenced back by the bound managers).
  private guests: StaffGuestManager | null = null;
  private coasters: BreakdownCoasterOperations[] = [];
  private flatRides: BreakdownFlatRideManager | null = null;

  // Configured deterministic PRNG options.
  private configuredSeed = STAFF_DEFAULT_SEED;
  private rngState = STAFF_DEFAULT_SEED;
  private autoBreakdowns = true;
  private chancePerSecond = STAFF_BREAKDOWN_CHANCE_PER_SECOND;
  private pendingForced: ForcedBreakdown | null = null;

  // Staff + statuses + events.
  private readonly staff: InternalStaff[] = [];
  private readonly staffViews: StaffEntity[] = [];
  private nextStaffId = 1;

  private readonly statuses: StatusRecord[] = [];

  private readonly events: BreakdownEvent[] = [];
  private nextEventId = 1;

  // Clock / wage accumulator.
  private elapsedSeconds = 0;
  private wageTimer = 0;

  // Park rating.
  private readonly ratingCalculator = new ParkRating();

  // Cumulative stats.
  private statHired = 0;
  private statFired = 0;
  private statWagesPaid = 0;
  private statLitterCleaned = 0;
  private statBreakdownsTriggered = 0;
  private statBreakdownsDispatched = 0;
  private statRepairsCompleted = 0;
  private statAutoRecoveries = 0;
  private readonly statsView: StaffStats;

  constructor(
    map: ParkMap,
    economy: EconomyManagerContract,
    options?: StaffManagerOptions,
  ) {
    this.map = map;
    this.economy = economy;

    if (options !== undefined && options !== null) {
      if (options.seed !== undefined) {
        this.configuredSeed = normalizeSeed(options.seed, STAFF_DEFAULT_SEED);
      }
      if (typeof options.autoBreakdowns === 'boolean') {
        this.autoBreakdowns = options.autoBreakdowns;
      }
      if (options.breakdownChancePerSecond !== undefined) {
        this.chancePerSecond = normalizeChance(options.breakdownChancePerSecond);
      }
      this.pendingForced = normalizeForced(options.forcedBreakdown);
    }
    this.rngState = this.configuredSeed;

    const self = this;
    this.statsView = Object.freeze({
      get hired(): number {
        return self.statHired;
      },
      get fired(): number {
        return self.statFired;
      },
      get wagesPaid(): number {
        return self.statWagesPaid;
      },
      get litterCleaned(): number {
        return self.statLitterCleaned;
      },
      get breakdownsTriggered(): number {
        return self.statBreakdownsTriggered;
      },
      get breakdownsDispatched(): number {
        return self.statBreakdownsDispatched;
      },
      get repairsCompleted(): number {
        return self.statRepairsCompleted;
      },
      get autoRecoveries(): number {
        return self.statAutoRecoveries;
      },
    });
  }

  // ---------------------------------------------------------------------------
  // StaffView / ParkManagementView reads
  // ---------------------------------------------------------------------------

  get staffCount(): number {
    return this.staff.length;
  }

  get stats(): StaffStats {
    return this.statsView;
  }

  getStaff(): readonly StaffEntity[] {
    return this.staffViews;
  }

  getStaffMember(id: number): StaffEntity | null {
    if (!Number.isInteger(id)) return null;
    for (const member of this.staff) {
      if (member.id === id) return member.view;
    }
    return null;
  }

  // LitterView proxy (empty when no guests bound).
  get litterCount(): number {
    return this.guests !== null ? this.guests.litterCount : 0;
  }

  getLitter(): readonly LitterItem[] {
    return this.guests !== null ? this.guests.getLitter() : EMPTY_LITTER;
  }

  getLitterAt(x: number, z: number): LitterItem | null {
    return this.guests !== null ? this.guests.getLitterAt(x, z) : null;
  }

  getLitterById(id: number): LitterItem | null {
    return this.guests !== null ? this.guests.getLitterById(id) : null;
  }

  // GuestThoughtView proxy (empty when no guests bound).
  get thoughtCount(): number {
    return this.guests !== null ? this.guests.thoughtCount : 0;
  }

  getGuestThoughts(): readonly GuestThought[] {
    return this.guests !== null ? this.guests.getGuestThoughts() : EMPTY_THOUGHTS;
  }

  getTopGuestThoughts(limit?: number): readonly GuestThought[] {
    if (this.guests === null) return [];
    return this.guests.getTopGuestThoughts(limit);
  }

  // BreakdownView reads.
  get breakdownEventCount(): number {
    return this.events.length;
  }

  get lastBreakdownEventId(): number {
    return this.nextEventId - 1;
  }

  getBreakdownStatus(rideKind: RideKind, rideId: number): BreakdownStatus | null {
    if (!isRideKind(rideKind)) return null;
    if (!Number.isInteger(rideId)) return null;
    const record = this.findStatus(rideKind, rideId);
    return record !== null ? snapshotStatus(record) : null;
  }

  getBreakdownState(rideKind: RideKind, rideId: number): 'operational' | 'broken_down' | 'repairing' {
    if (!isRideKind(rideKind)) return 'operational';
    if (!Number.isInteger(rideId)) return 'operational';
    const record = this.findStatus(rideKind, rideId);
    return record !== null ? record.state : 'operational';
  }

  getBreakdownStatuses(): readonly BreakdownStatus[] {
    return this.orderedStatuses().map((record) => snapshotStatus(record));
  }

  getBreakdownEvents(): readonly BreakdownEvent[] {
    return this.events;
  }

  get parkRating(): number {
    return this.ratingCalculator.rating;
  }

  getParkRatingBreakdown() {
    return this.ratingCalculator.breakdown;
  }

  // ---------------------------------------------------------------------------
  // One-way bindings
  // ---------------------------------------------------------------------------

  bindGuests(guests: StaffGuestManager | null): boolean {
    if (guests !== null && typeof guests !== 'object') return false;
    for (const member of this.staff) {
      if (member.state === 'to-litter' || member.state === 'cleaning') return false;
    }
    this.guests = guests;
    this.refreshRating();
    return true;
  }

  bindRides(
    coaster: BreakdownCoasterOperations | null,
    flatRides: BreakdownFlatRideManager | null,
  ): boolean {
    if (coaster !== null && typeof coaster !== 'object') return false;
    if (flatRides !== null && typeof flatRides !== 'object') return false;
    if (this.statuses.length > 0) return false;
    for (const member of this.staff) {
      if (member.state === 'to-repair' || member.state === 'repairing') return false;
    }
    this.coasters = coaster !== null ? [coaster] : [];
    this.flatRides = flatRides;
    this.refreshRating();
    return true;
  }

  /**
   * Multi-coaster binding: replaces the coaster-operations list while keeping
   * the current flat-ride binding. Live rebinding is allowed even while
   * breakdown statuses/repairs exist (removed rides reconcile away next tick).
   */
  bindCoasterRides(coasters: readonly BreakdownCoasterOperations[] | null): boolean {
    if (coasters === null) {
      this.coasters = [];
      this.refreshRating();
      return true;
    }
    if (!Array.isArray(coasters)) return false;
    for (const entry of coasters) {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return false;
    }
    this.coasters = coasters.slice();
    this.refreshRating();
    return true;
  }

  // ---------------------------------------------------------------------------
  // Hiring / firing
  // ---------------------------------------------------------------------------

  hireStaff(type: StaffType, tile?: GridPos): StaffEntity | null {
    if (!isStaffType(type)) return null;
    if (this.staff.length >= STAFF_MAX_COUNT) return null;

    let target: { x: number; z: number };
    if (tile === undefined) {
      const entrance = this.map.getEntrance();
      target = { x: entrance.x, z: entrance.z };
    } else {
      if (tile === null || typeof tile !== 'object') return null;
      const tx = (tile as { x?: unknown }).x;
      const tz = (tile as { z?: unknown }).z;
      if (typeof tx !== 'number' || typeof tz !== 'number') return null;
      if (!Number.isInteger(tx) || !Number.isInteger(tz)) return null;
      if (!this.map.isWalkable(tx, tz)) return null;
      target = { x: tx, z: tz };
    }
    if (!this.map.isWalkable(target.x, target.z)) return null;

    const id = this.nextStaffId++;
    const elevation = this.pathElevationAt(target.x, target.z);
    const member: InternalStaff = {
      id,
      type,
      state: 'idle',
      tile: { x: target.x, z: target.z },
      position: {
        x: target.x + TILE_SIZE / 2,
        y: elevation * ELEVATION_UNIT,
        z: target.z + TILE_SIZE / 2,
      },
      heading: 0,
      targetTile: null,
      targetLitterId: null,
      targetRideKind: null,
      targetRideId: null,
      sweepRemainingSeconds: 0,
      repairRemainingSeconds: 0,
      path: [],
      pathIndex: 0,
      moveProgress: 0,
      view: undefined as unknown as StaffEntity,
    };
    member.view = createStaffView(member);
    this.staff.push(member);
    this.staffViews.push(member.view);
    this.statHired += 1;
    this.refreshRating();
    return member.view;
  }

  fireStaff(id: number): boolean {
    if (!Number.isInteger(id)) return false;
    let index = -1;
    for (let i = 0; i < this.staff.length; i++) {
      if (this.staff[i].id === id) {
        index = i;
        break;
      }
    }
    if (index < 0) return false;
    const member = this.staff[index];
    this.staff.splice(index, 1);
    this.staffViews.splice(index, 1);
    this.statFired += 1;

    if (member.type === 'mechanic') {
      for (const status of this.statuses) {
        if (status.mechanicId === id) {
          if (status.state === 'repairing') status.state = 'broken_down';
          status.mechanicId = null;
          status.repairRemainingSeconds = 0;
        }
      }
    }
    // A fired handyman's target litter becomes unclaimed automatically because
    // claimed ids are derived from live handymen in to-litter/cleaning.
    if (this.staff.length === 0) this.wageTimer = 0;
    this.refreshRating();
    return true;
  }

  // ---------------------------------------------------------------------------
  // Forced breakdown
  // ---------------------------------------------------------------------------

  forceBreakdown(rideKind: RideKind, rideId: number, kind: BreakdownKind = 'safety_cutout'): boolean {
    if (!isRideKind(rideKind)) return false;
    if (!isPositiveInt(rideId)) return false;
    if (!isBreakdownKind(kind)) return false;
    if (!this.triggerBreakdown(rideKind, rideId, kind)) return false;
    this.refreshRating();
    return true;
  }

  // ---------------------------------------------------------------------------
  // Fixed-step tick (exact deterministic order)
  // ---------------------------------------------------------------------------

  tick(dt: number): void {
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) return;

    // 1. Clock & wages.
    this.elapsedSeconds += dt;
    if (this.staff.length > 0) {
      this.wageTimer += dt;
      while (this.wageTimer >= STAFF_WAGE_PERIOD_SECONDS) {
        this.wageTimer -= STAFF_WAGE_PERIOD_SECONDS;
        for (const member of this.staff) {
          const wage = STAFF_WAGES[member.type];
          if (this.economy.spend(wage, 'build', STAFF_WAGE_LABELS[member.type])) {
            this.statWagesPaid += wage;
          }
        }
      }
    } else {
      this.wageTimer = 0;
    }

    // 2. Breakdown triggers.
    // 2a. Pending forcedBreakdown option (no RNG draw).
    if (this.pendingForced !== null) {
      const request = this.pendingForced;
      const kind = request.kind === undefined ? 'safety_cutout' : request.kind;
      if (
        isRideKind(request.rideKind) &&
        isPositiveInt(request.rideId) &&
        isBreakdownKind(kind) &&
        this.triggerBreakdown(request.rideKind, request.rideId, kind)
      ) {
        this.pendingForced = null;
      }
    }

    // 2b. Random breakdown rolls (dedicated deterministic PRNG stream).
    if (this.autoBreakdowns) {
      const threshold = Math.min(1, this.chancePerSecond * dt);
      // Coasting rides are rolled in ascending rideId (creation order ties),
      // each eligible coaster drawing one roll then (on trigger) one kind roll.
      const coasterList = this.coasters
        .map((ops, index) => ({ ops, index }))
        .sort((a, b) => {
          const aid = a.ops.rideId;
          const bid = b.ops.rideId;
          if (aid === null && bid === null) return a.index - b.index;
          if (aid === null) return 1;
          if (bid === null) return -1;
          if (aid !== bid) return aid - bid;
          return a.index - b.index;
        });
      for (const { ops: coaster } of coasterList) {
        const rideId = coaster.rideId;
        if (
          rideId !== null &&
          coaster.entranceExit !== null &&
          coaster.phase === 'open' &&
          !coaster.brokenDown
        ) {
          const roll = this.nextBreakdownRandom();
          if (roll < threshold) {
            const kindRoll = this.nextBreakdownRandom();
            const kind: BreakdownKind =
              kindRoll < 0.5 ? 'safety_cutout' : 'restraints_stuck';
            this.triggerBreakdown('coaster', rideId, kind);
          }
        }
      }
      const flatMgr = this.flatRides;
      if (flatMgr !== null) {
        const rides = flatMgr
          .getFlatRides()
          .slice()
          .sort((a, b) => a.id - b.id);
        for (const ride of rides) {
          if (flatMgr.isBroken(ride.id)) continue;
          const access = ride.entranceAccess;
          if (!this.map.isWalkable(access.x, access.z)) continue;
          if (ride.phase === 'idle' && ride.queue.length === 0) continue;
          const roll = this.nextBreakdownRandom();
          if (roll < threshold) {
            const kindRoll = this.nextBreakdownRandom();
            const kind: BreakdownKind =
              kindRoll < 0.5 ? 'safety_cutout' : 'restraints_stuck';
            this.triggerBreakdown('flat', ride.id, kind);
          }
        }
      }
    }

    // 3. Reconcile existing statuses.
    for (const status of this.orderedStatuses()) {
      if (!this.statuses.includes(status)) continue;
      if (!this.isRideTrackedBroken(status.rideKind, status.rideId)) {
        if (status.mechanicId !== null) this.freeMechanicById(status.mechanicId);
        this.dropStatus(status);
        continue;
      }
      if (status.state === 'repairing') {
        const mechanic =
          status.mechanicId !== null ? this.findStaff(status.mechanicId) : null;
        if (
          mechanic === null ||
          mechanic.type !== 'mechanic' ||
          mechanic.state !== 'repairing' ||
          mechanic.targetRideKind !== status.rideKind ||
          mechanic.targetRideId !== status.rideId
        ) {
          status.state = 'broken_down';
          status.mechanicId = null;
          status.repairRemainingSeconds = 0;
        }
      }
    }

    // 4. Mechanic dispatch.
    for (const status of this.orderedStatuses()) {
      if (!this.statuses.includes(status)) continue;
      if (status.state !== 'broken_down' || status.mechanicId !== null) continue;
      for (const member of this.staff) {
        if (member.type !== 'mechanic' || member.state !== 'idle') continue;
        const path = findPath(this.map, member.tile, status.repairTile);
        if (path === null) continue;
        member.state = 'to-repair';
        member.targetRideKind = status.rideKind;
        member.targetRideId = status.rideId;
        member.targetLitterId = null;
        member.targetTile = { x: status.repairTile.x, z: status.repairTile.z };
        member.sweepRemainingSeconds = 0;
        member.repairRemainingSeconds = 0;
        this.placeStaffAtTileCenter(member, member.tile.x, member.tile.z);
        this.assignStaffPath(member, path);
        status.mechanicId = member.id;
        this.statBreakdownsDispatched += 1;
        this.emitEvent('mechanic_dispatched', status.rideKind, status.rideId, status.kind, member.id);
        break;
      }
    }

    // 5. Staff turns in ascending staff id order.
    for (const member of this.staff) {
      this.advanceStaffTurn(member, dt);
    }

    // 6. Handyman task selection in ascending staff id order.
    for (const member of this.staff) {
      if (member.type !== 'handyman') continue;
      if (member.state !== 'idle' && member.state !== 'patrolling') continue;
      const claimed = new Set<number>();
      for (const other of this.staff) {
        if (other.type !== 'handyman') continue;
        if (other.state === 'to-litter' || other.state === 'cleaning') {
          if (other.targetLitterId !== null) claimed.add(other.targetLitterId);
        }
      }

      const litterList = this.guests !== null ? this.guests.getLitter() : EMPTY_LITTER;
      let bestLitter: LitterItem | null = null;
      let bestPath: GridPos[] | null = null;
      for (const item of litterList) {
        if (claimed.has(item.id)) continue;
        const path = findPath(this.map, member.tile, { x: item.x, z: item.z });
        if (path === null) continue;
        if (
          bestLitter === null ||
          bestPath === null ||
          path.length < bestPath.length ||
          (path.length === bestPath.length && item.id < bestLitter.id)
        ) {
          bestLitter = item;
          bestPath = path;
        }
      }

      if (bestLitter !== null && bestPath !== null) {
        member.state = 'to-litter';
        member.targetLitterId = bestLitter.id;
        member.targetRideKind = null;
        member.targetRideId = null;
        member.targetTile = { x: bestLitter.x, z: bestLitter.z };
        member.sweepRemainingSeconds = 0;
        member.repairRemainingSeconds = 0;
        this.placeStaffAtTileCenter(member, member.tile.x, member.tile.z);
        this.assignStaffPath(member, bestPath);
        continue;
      }

      if (member.state === 'idle') {
        const chosen = this.pickPatrolTarget(member.tile);
        if (chosen !== null) {
          const path = findPath(this.map, member.tile, chosen);
          if (path !== null) {
            member.state = 'patrolling';
            member.targetLitterId = null;
            member.targetRideKind = null;
            member.targetRideId = null;
            member.targetTile = { x: chosen.x, z: chosen.z };
            member.sweepRemainingSeconds = 0;
            member.repairRemainingSeconds = 0;
            this.placeStaffAtTileCenter(member, member.tile.x, member.tile.z);
            this.assignStaffPath(member, path);
          }
        }
      }
    }

    // 7. Breakdown failsafe auto-recovery.
    for (const status of this.orderedStatuses()) {
      if (!this.statuses.includes(status)) continue;
      status.autoRecoverRemainingSeconds -= dt;
      if (status.autoRecoverRemainingSeconds <= 0) {
        status.autoRecoverRemainingSeconds = 0;
        const mechanicId = status.mechanicId;
        const kind = status.kind;
        this.applySetBroken(status.rideKind, status.rideId, false);
        if (mechanicId !== null) this.freeMechanicById(mechanicId);
        this.dropStatus(status);
        this.emitEvent('auto_recovered', status.rideKind, status.rideId, kind, mechanicId);
        this.statAutoRecoveries += 1;
      }
    }

    // 8. Refresh park rating from current factors.
    this.refreshRating();
  }

  // ---------------------------------------------------------------------------
  // Reset
  // ---------------------------------------------------------------------------

  reset(options?: StaffManagerOptions): void {
    if (options !== undefined && options !== null) {
      if (options.seed !== undefined) {
        this.configuredSeed = normalizeSeed(options.seed, this.configuredSeed);
      }
      if (typeof options.autoBreakdowns === 'boolean') {
        this.autoBreakdowns = options.autoBreakdowns;
      }
      if (options.breakdownChancePerSecond !== undefined) {
        this.chancePerSecond = normalizeChance(options.breakdownChancePerSecond);
      }
      this.pendingForced =
        options.forcedBreakdown !== undefined ? normalizeForced(options.forcedBreakdown) : null;
    } else {
      this.pendingForced = null;
    }

    // Restore every bound broken ride to operational before dropping trackers.
    for (const ops of this.coasters) {
      if (ops.brokenDown) ops.setBroken(false);
    }
    if (this.flatRides !== null) {
      for (const ride of this.flatRides.getFlatRides().slice()) {
        if (this.flatRides.isBroken(ride.id)) this.flatRides.setBroken(ride.id, false);
      }
    }

    this.staff.length = 0;
    this.staffViews.length = 0;
    this.statuses.length = 0;
    this.events.length = 0;

    this.statHired = 0;
    this.statFired = 0;
    this.statWagesPaid = 0;
    this.statLitterCleaned = 0;
    this.statBreakdownsTriggered = 0;
    this.statBreakdownsDispatched = 0;
    this.statRepairsCompleted = 0;
    this.statAutoRecoveries = 0;

    this.wageTimer = 0;
    this.elapsedSeconds = 0;
    this.nextStaffId = 1;
    this.nextEventId = 1;
    this.rngState = this.configuredSeed;
    this.ratingCalculator.reset();
  }

  // ---------------------------------------------------------------------------
  // Milestone 7 — snapshot save/load
  // ---------------------------------------------------------------------------

  /** Plain independent snapshot of durable roster, stats and configured seed. */
  exportStaffSnapshot(): StaffManagerSnapshot {
    const s = this.statsView;
    return {
      staff: this.staff.map((member) => ({
        id: member.id,
        type: member.type,
        x: member.tile.x,
        z: member.tile.z,
      })),
      nextStaffId: this.nextStaffId,
      stats: {
        hired: s.hired,
        fired: s.fired,
        wagesPaid: s.wagesPaid,
        litterCleaned: s.litterCleaned,
        breakdownsTriggered: s.breakdownsTriggered,
        breakdownsDispatched: s.breakdownsDispatched,
        repairsCompleted: s.repairsCompleted,
        autoRecoveries: s.autoRecoveries,
      },
      seed: this.configuredSeed,
    };
  }

  /**
   * Validates against the current map and atomically replaces staff state:
   * exact roster restored idle at tile centres, stats/nextStaffId/seed
   * restored, breakdown statuses/events/timers cleared, PRNG reseeded, park
   * rating immediately refreshed. Invalid input returns false with no mutation.
   */
  importStaffSnapshot(snapshot: StaffManagerSnapshot): boolean {
    const issue = validateStaffSnapshot(snapshot, makeLiveMapContext(this.map));
    if (issue !== null) return false;
    const snap = snapshot as StaffManagerSnapshot;

    this.reset({
      seed: snap.seed,
      autoBreakdowns: true,
      breakdownChancePerSecond: STAFF_BREAKDOWN_CHANCE_PER_SECOND,
      forcedBreakdown: null,
    });

    for (const member of snap.staff) {
      const elevation = this.pathElevationAt(member.x, member.z);
      const internal: InternalStaff = {
        id: member.id,
        type: member.type,
        state: 'idle',
        tile: { x: member.x, z: member.z },
        position: {
          x: member.x + TILE_SIZE / 2,
          y: elevation * ELEVATION_UNIT,
          z: member.z + TILE_SIZE / 2,
        },
        heading: 0,
        targetTile: null,
        targetLitterId: null,
        targetRideKind: null,
        targetRideId: null,
        sweepRemainingSeconds: 0,
        repairRemainingSeconds: 0,
        path: [],
        pathIndex: 0,
        moveProgress: 0,
        view: undefined as unknown as StaffEntity,
      };
      internal.view = createStaffView(internal);
      this.staff.push(internal);
      this.staffViews.push(internal.view);
    }

    this.nextStaffId = snap.nextStaffId;
    const st = snap.stats;
    this.statHired = st.hired;
    this.statFired = st.fired;
    this.statWagesPaid = st.wagesPaid;
    this.statLitterCleaned = st.litterCleaned;
    this.statBreakdownsTriggered = st.breakdownsTriggered;
    this.statBreakdownsDispatched = st.breakdownsDispatched;
    this.statRepairsCompleted = st.repairsCompleted;
    this.statAutoRecoveries = st.autoRecoveries;
    this.refreshRating();
    return true;
  }

  // ---------------------------------------------------------------------------
  // Internal — PRNG
  // ---------------------------------------------------------------------------

  private nextBreakdownRandom(): number {
    this.rngState = (this.rngState + 0x6d2b79f5) >>> 0;
    let t = this.rngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  // ---------------------------------------------------------------------------
  // Internal — status/ride helpers
  // ---------------------------------------------------------------------------

  private findStatus(rideKind: RideKind, rideId: number): StatusRecord | null {
    for (const status of this.statuses) {
      if (status.rideKind === rideKind && status.rideId === rideId) return status;
    }
    return null;
  }

  private orderedStatuses(): StatusRecord[] {
    return this.statuses.slice().sort((a, b) => {
      if (a.rideKind !== b.rideKind) return a.rideKind === 'coaster' ? -1 : 1;
      return a.rideId - b.rideId;
    });
  }

  private dropStatus(status: StatusRecord): void {
    const index = this.statuses.indexOf(status);
    if (index >= 0) this.statuses.splice(index, 1);
  }

  private emitEvent(
    type: BreakdownEventType,
    rideKind: RideKind,
    rideId: number,
    kind: BreakdownKind | null,
    mechanicId: number | null,
  ): void {
    const event: BreakdownEvent = Object.freeze({
      id: this.nextEventId++,
      type,
      rideKind,
      rideId,
      kind,
      mechanicId,
      atSeconds: this.elapsedSeconds,
    });
    if (this.events.length >= BREAKDOWN_EVENT_LOG_MAX) this.events.shift();
    this.events.push(event);
  }

  /** Finds the bound coaster operations currently owning `rideId`. */
  private findCoasterOperations(rideId: number): BreakdownCoasterOperations | null {
    for (const ops of this.coasters) {
      if (ops.rideId === rideId) return ops;
    }
    return null;
  }

  /** True iff the ride still exists AND its manager reports it broken. */
  private isRideTrackedBroken(rideKind: RideKind, rideId: number): boolean {
    if (rideKind === 'coaster') {
      const ops = this.findCoasterOperations(rideId);
      if (ops === null) return false;
      if (ops.rideId !== rideId) return false;
      if (ops.entranceExit === null) return false;
      return ops.brokenDown;
    }
    const mgr = this.flatRides;
    if (mgr === null) return false;
    if (mgr.getFlatRide(rideId) === null) return false;
    return mgr.isBroken(rideId);
  }

  private applySetBroken(rideKind: RideKind, rideId: number, broken: boolean): boolean {
    if (rideKind === 'coaster') {
      const ops = this.findCoasterOperations(rideId);
      if (ops === null) return false;
      if (ops.rideId !== rideId) return false;
      return ops.setBroken(broken);
    }
    const mgr = this.flatRides;
    if (mgr === null) return false;
    if (mgr.getFlatRide(rideId) === null) return false;
    return mgr.setBroken(rideId, broken);
  }

  /**
   * Triggers a breakdown on an operational ride. Returns false (no mutation,
   * no RNG draw) when the ride is missing/already broken/has no valid repair
   * tile.
   */
  private triggerBreakdown(rideKind: RideKind, rideId: number, kind: BreakdownKind): boolean {
    let repairTile: { x: number; z: number };
    let position: { x: number; y: number; z: number };

    if (rideKind === 'coaster') {
      const ops = this.findCoasterOperations(rideId);
      if (ops === null) return false;
      if (ops.rideId !== rideId) return false;
      if (ops.brokenDown) return false;
      if (this.findStatus('coaster', rideId) !== null) return false;
      const pair = ops.entranceExit;
      if (pair === null) return false;
      const access = pair.entranceAccess;
      const worldPos = this.map.tileToWorld(pair.entrance.pos.x, pair.entrance.pos.z);
      if (!ops.setBroken(true)) return false;
      repairTile = { x: access.x, z: access.z };
      position = { x: worldPos.x, y: worldPos.y, z: worldPos.z };
    } else {
      const mgr = this.flatRides;
      if (mgr === null) return false;
      const ride = mgr.getFlatRide(rideId);
      if (ride === null) return false;
      if (mgr.isBroken(rideId)) return false;
      if (this.findStatus('flat', rideId) !== null) return false;
      const access = ride.entranceAccess;
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (const tile of ride.footprint) {
        const world = this.map.tileToWorld(tile.x, tile.z);
        cx += world.x;
        cy += world.y;
        cz += world.z;
      }
      const count = ride.footprint.length === 0 ? 1 : ride.footprint.length;
      if (!mgr.setBroken(rideId, true)) return false;
      repairTile = { x: access.x, z: access.z };
      position = { x: cx / count, y: cy / count, z: cz / count };
    }

    const status: StatusRecord = {
      rideKind,
      rideId,
      state: 'broken_down',
      kind,
      repairTile,
      position,
      brokenAtSeconds: this.elapsedSeconds,
      repairRemainingSeconds: 0,
      autoRecoverRemainingSeconds: BREAKDOWN_AUTO_RECOVER_SECONDS,
      mechanicId: null,
    };
    this.statuses.push(status);
    this.statBreakdownsTriggered += 1;
    this.emitEvent('breakdown', rideKind, rideId, kind, null);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Internal — staff helpers
  // ---------------------------------------------------------------------------

  private findStaff(id: number): InternalStaff | null {
    for (const member of this.staff) {
      if (member.id === id) return member;
    }
    return null;
  }

  private placeStaffAtTileCenter(member: InternalStaff, x: number, z: number): void {
    const elevation = this.pathElevationAt(x, z);
    member.position.x = x + TILE_SIZE / 2;
    member.position.y = elevation * ELEVATION_UNIT;
    member.position.z = z + TILE_SIZE / 2;
  }

  /**
   * World-height elevation level for a tile. A raised path deck uses its
   * canonical node elevation, but legacy ground paths (including sloped ground
   * fractions and terrain above the capped path level) stay at the exact
   * tile-mean elevation they had before elevated paths existed.
   */
  private pathElevationAt(x: number, z: number): number {
    const tileElevation = this.map.getTileElevation(x, z);
    const candidate = this.map as Partial<{
      getPathElevation(x: number, z: number): number | null;
      getGroundPathElevation(x: number, z: number): number | null;
    }>;
    if (
      typeof candidate.getPathElevation === 'function' &&
      typeof candidate.getGroundPathElevation === 'function'
    ) {
      const nodeElevation = candidate.getPathElevation(x, z);
      const groundPathElevation = candidate.getGroundPathElevation(x, z);
      if (
        typeof nodeElevation === 'number' &&
        Number.isFinite(nodeElevation) &&
        typeof groundPathElevation === 'number' &&
        Number.isFinite(groundPathElevation) &&
        nodeElevation > groundPathElevation
      ) {
        return nodeElevation;
      }
    }
    return tileElevation ?? 0;
  }

  /**
   * Canonical path-node elevation level for walk-graph topology (patrol BFS,
   * ramp-step checks). This stays the stored node level even when the visual
   * world height uses the exact terrain mean on legacy ground paths.
   */
  private pathNodeElevationAt(x: number, z: number): number {
    const candidate = this.map as Partial<{ getPathElevation(x: number, z: number): number | null }>;
    if (typeof candidate.getPathElevation === 'function') {
      const elevation = candidate.getPathElevation(x, z);
      if (typeof elevation === 'number' && Number.isFinite(elevation)) return elevation;
    }
    return this.map.getTileElevation(x, z) ?? 0;
  }

  private assignStaffPath(member: InternalStaff, fullPath: readonly GridPos[]): void {
    member.path = fullPath.slice(1).map((pos) => ({ x: pos.x, z: pos.z }));
    member.pathIndex = 0;
    member.moveProgress = 0;
    if (member.path.length > 0 && fullPath.length >= 2) {
      member.heading = headingBetween(fullPath[0], fullPath[1]);
    }
  }

  /**
   * Clears all targets/timers/paths and returns to 'idle'. Snaps to the
   * current tile centre by default; `keepPosition` leaves the continuous
   * world position untouched (used when externally releasing a mechanic).
   */
  private setIdleClear(member: InternalStaff, keepPosition = false): void {
    member.state = 'idle';
    member.targetTile = null;
    member.targetLitterId = null;
    member.targetRideKind = null;
    member.targetRideId = null;
    member.sweepRemainingSeconds = 0;
    member.repairRemainingSeconds = 0;
    member.path = [];
    member.pathIndex = 0;
    member.moveProgress = 0;
    if (!keepPosition) {
      this.placeStaffAtTileCenter(member, member.tile.x, member.tile.z);
    }
  }

  private freeMechanicById(id: number): void {
    const member = this.findStaff(id);
    if (member === null) return;
    // Contract: free assigned mechanic back to idle, keep current position.
    this.setIdleClear(member, true);
  }

  private advanceAlongStaffPath(member: InternalStaff, dt: number): void {
    let remaining = STAFF_WALK_SPEED * dt;
    while (remaining > EPSILON && member.pathIndex < member.path.length) {
      const next = member.path[member.pathIndex];
      member.heading = headingBetween(member.tile, next);
      const needed = 1 - member.moveProgress;
      if (remaining + EPSILON >= needed) {
        remaining -= needed;
        member.moveProgress = 0;
        member.pathIndex += 1;
        member.tile.x = next.x;
        member.tile.z = next.z;
        this.placeStaffAtTileCenter(member, next.x, next.z);
      } else {
        member.moveProgress += remaining;
        remaining = 0;
        const fromElevation = this.pathElevationAt(member.tile.x, member.tile.z);
        const toElevation = this.pathElevationAt(next.x, next.z);
        const t = member.moveProgress;
        member.position.x =
          member.tile.x + TILE_SIZE / 2 + (next.x - member.tile.x) * t;
        member.position.y = (fromElevation + (toElevation - fromElevation) * t) * ELEVATION_UNIT;
        member.position.z =
          member.tile.z + TILE_SIZE / 2 + (next.z - member.tile.z) * t;
      }
    }
    if (member.pathIndex >= member.path.length) {
      this.placeStaffAtTileCenter(member, member.tile.x, member.tile.z);
    }
  }

  private advanceStaffTurn(member: InternalStaff, dt: number): void {
    switch (member.state) {
      case 'patrolling': {
        this.advanceAlongStaffPath(member, dt);
        if (member.pathIndex >= member.path.length) {
          this.setIdleClear(member);
        }
        return;
      }
      case 'to-litter': {
        this.advanceAlongStaffPath(member, dt);
        if (member.pathIndex < member.path.length) return;
        const litter =
          this.guests !== null && member.targetLitterId !== null
            ? this.guests.getLitterById(member.targetLitterId)
            : null;
        if (litter !== null) {
          member.state = 'cleaning';
          member.sweepRemainingSeconds = STAFF_SWEEP_SECONDS;
          member.repairRemainingSeconds = 0;
          member.targetTile = null;
          this.placeStaffAtTileCenter(member, member.tile.x, member.tile.z);
        } else {
          this.setIdleClear(member);
        }
        return;
      }
      case 'cleaning': {
        this.placeStaffAtTileCenter(member, member.tile.x, member.tile.z);
        member.sweepRemainingSeconds -= dt;
        if (member.sweepRemainingSeconds <= 0) {
          member.sweepRemainingSeconds = 0;
          const targetId = member.targetLitterId;
          if (this.guests !== null && targetId !== null) {
            if (this.guests.removeLitter(targetId)) this.statLitterCleaned += 1;
          }
          this.setIdleClear(member);
        }
        return;
      }
      case 'to-repair': {
        this.advanceAlongStaffPath(member, dt);
        if (member.pathIndex < member.path.length) return;
        const kind = member.targetRideKind;
        const rideId = member.targetRideId;
        const status =
          kind !== null && rideId !== null ? this.findStatus(kind, rideId) : null;
        if (
          kind !== null &&
          rideId !== null &&
          status !== null &&
          status.state === 'broken_down' &&
          status.mechanicId === member.id &&
          this.isRideTrackedBroken(kind, rideId)
        ) {
          member.state = 'repairing';
          member.repairRemainingSeconds = MECHANIC_REPAIR_SECONDS;
          member.sweepRemainingSeconds = 0;
          member.targetTile = null;
          status.state = 'repairing';
          status.repairRemainingSeconds = MECHANIC_REPAIR_SECONDS;
          this.placeStaffAtTileCenter(member, member.tile.x, member.tile.z);
          this.emitEvent('repair_started', kind, rideId, status.kind, member.id);
        } else {
          this.setIdleClear(member);
        }
        return;
      }
      case 'repairing': {
        const kind = member.targetRideKind;
        const rideId = member.targetRideId;
        const status =
          kind !== null && rideId !== null ? this.findStatus(kind, rideId) : null;
        const valid =
          kind !== null &&
          rideId !== null &&
          status !== null &&
          status.state === 'repairing' &&
          status.mechanicId === member.id &&
          this.isRideTrackedBroken(kind, rideId);
        if (!valid) {
          if (status !== null && status.mechanicId === member.id) {
            if (status.state === 'repairing') status.state = 'broken_down';
            status.mechanicId = null;
            status.repairRemainingSeconds = 0;
          }
          this.setIdleClear(member, true);
          return;
        }
        this.placeStaffAtTileCenter(member, member.tile.x, member.tile.z);
        member.repairRemainingSeconds -= dt;
        if (member.repairRemainingSeconds <= 0) {
          member.repairRemainingSeconds = 0;
          status!.repairRemainingSeconds = 0;
          const completedKind = status!.kind;
          this.applySetBroken(kind!, rideId!, false);
          this.dropStatus(status!);
          this.emitEvent('repair_completed', kind!, rideId!, completedKind, member.id);
          this.statRepairsCompleted += 1;
          this.setIdleClear(member);
        } else {
          status!.repairRemainingSeconds = member.repairRemainingSeconds;
        }
        return;
      }
      case 'idle':
      default:
        return;
    }
  }

  /** Deterministic farthest reachable walkable tile (ties lowest row-major index). */
  private pickPatrolTarget(from: GridPos): GridPos | null {
    if (!this.map.isWalkable(from.x, from.z)) return null;
    const width = this.map.width;
    const height = this.map.height;
    const total = width * height;
    const dist = new Int32Array(total);
    dist.fill(-1);
    const startIndex = tileIndexOf(from.x, from.z, width);
    dist[startIndex] = 0;
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;
    queue[tail++] = startIndex;
    while (head < tail) {
      const index = queue[head++];
      const x = index % width;
      const z = (index - x) / width;
      const currentElevation = this.pathNodeElevationAt(x, z);
      const nextDist = dist[index] + 1;
      for (let d = 0; d < PATH_DIRECTIONS.length; d++) {
        const dir = PATH_DIRECTIONS[d];
        const nx = x + dir.x;
        const nz = z + dir.z;
        if (nx < 0 || nx >= width || nz < 0 || nz >= height) continue;
        const neighborIndex = nz * width + nx;
        if (dist[neighborIndex] !== -1) continue;
        if (!this.map.isWalkable(nx, nz)) continue;
        if (Math.abs(this.pathNodeElevationAt(nx, nz) - currentElevation) > PATH_RAMP_STEP) continue;
        dist[neighborIndex] = nextDist;
        queue[tail++] = neighborIndex;
      }
    }
    let bestIndex = -1;
    let bestDistance = 0;
    for (let index = 0; index < total; index++) {
      const d = dist[index];
      if (d > bestDistance) {
        bestDistance = d;
        bestIndex = index;
      }
    }
    if (bestIndex < 0) return null;
    const x = bestIndex % width;
    const z = (bestIndex - x) / width;
    return { x, z };
  }

  // ---------------------------------------------------------------------------
  // Internal — park rating
  // ---------------------------------------------------------------------------

  private refreshRating(): void {
    const factors = this.buildRatingFactors();
    this.ratingCalculator.compute(factors);
  }

  private buildRatingFactors(): ParkRatingFactors {
    let guestCount = 0;
    let averageHappiness = PARK_RATING_NEUTRAL_HAPPINESS;
    let positiveThoughtCount = 0;
    let negativeThoughtCount = 0;
    let litterCount = 0;

    const guests = this.guests;
    if (guests !== null) {
      const list = guests.getGuests();
      guestCount = list.length;
      if (guestCount > 0) {
        let sum = 0;
        for (const guest of list) {
          const happiness = guest.needs?.happiness;
          sum += Number.isFinite(happiness) ? happiness : PARK_RATING_NEUTRAL_HAPPINESS;
        }
        averageHappiness = sum / guestCount;
      }
      for (const thought of guests.getGuestThoughts()) {
        if (thought.sentiment === 'positive') positiveThoughtCount += 1;
        else if (thought.sentiment === 'negative') negativeThoughtCount += 1;
      }
      litterCount = guests.litterCount;
    }

    return {
      guestCount,
      averageHappiness,
      positiveThoughtCount,
      negativeThoughtCount,
      litterCount,
      brokenRideCount: this.statuses.length,
      staffCount: this.staff.length,
    };
  }
}
