/**
 * CoasterForge — deterministic fixed-tick guest simulation (Milestone 2, T2.1)
 * =============================================================================
 * Pure, headless TypeScript: no `three`, DOM, wall-clock time or `Math.random`.
 * Implements the `GuestManager` / `GuestView` contract declared in
 * `src/core/types.ts`.
 *
 * Determinism:
 *  - all randomness comes from a per-manager seeded PRNG (`seed` option,
 *    default `GUEST_DEFAULT_SEED`);
 *  - guests are updated in stable creation/array order each tick;
 *  - tick(dt) advances only by its positive finite argument; invalid dt is
 *    ignored completely.
 *
 * Read-only use of ParkMap:
 *  - the manager only reads tiles/stalls/entrance/revision and runs A* over
 *    walkable tiles; it never mutates the map or economy except crediting one
 *    `'stall-sale'` transaction per completed stall service.
 *  - only connected `'path'` / `'entrance'` tiles reachable from the entrance
 *    are used; disconnected paths are ignored.
 */
import {
  ELEVATION_UNIT,
  FLAT_RIDE_CAPACITIES,
  PARK_ADMISSION_LABEL,
  GUEST_DEFAULT_SEED,
  GUEST_LITTER_CHANCE_PER_SECOND,
  GUEST_MAX_COUNT,
  GUEST_PAYMENT_KINDS,
  GUEST_THOUGHT_LOG_MAX,
  GUEST_THOUGHT_TOP_DEFAULT,
  GUEST_VOMIT_CHANCE_PER_SECOND,
  GUEST_VOMIT_NAUSEA_THRESHOLD,
  LITTER_MAX_COUNT,
  RIDE_BOARDING_CAPACITY,
  RIDE_ENERGY_COST,
  RIDE_HAPPINESS_BASE,
  RIDE_HAPPINESS_PER_EXCITEMENT,
  RIDE_HUNGER_DELTA,
  RIDE_NAUSEA_PER_RATING,
  RIDE_THIRST_DELTA,
  SCENERY_BENCH_ENERGY_RECOVERY_PER_SECOND,
  SCENERY_BENCH_ENERGY_THRESHOLD,
  SCENERY_BENCH_REST_SECONDS,
  TILE_SIZE,
  type BuildRotation,
  type CoasterRatings,
  type EconomyManager as EconomyManagerContract,
  type FinanceManager,
  type FinanceView,
  type FlatRideRatings,
  type GridPos,
  type Guest,
  type GuestManagerOptions,
  type GuestPaymentKind,
  type GuestSnapshot,
  type GuestState,
  type GuestThought,
  type GuestThoughtSentiment,
  type GuestThoughtSource,
  type InspectableGuestManager,
  type LitterItem,
  type LitterType,
  type MarketingView,
  type ParkMap,
  type RideAffinity,
  type SceneryEntity,
  type SceneryView,
  type StallEntity,
  type StallType,
} from '../types.ts';
import { computeReachable, findPath } from './Pathfinder.ts';

// -----------------------------------------------------------------------------
// Simulation tuning constants (deterministic; owned by GuestManager)
// -----------------------------------------------------------------------------

/** Walking speed in tiles per simulated second. */
const WALK_SPEED = 2.5;

/** Seconds between guest arrivals once the park has connected footpaths. */
const SPAWN_INTERVAL_SECONDS = 2.0;

/** Need threshold above which a guest actively seeks a matching stall. */
const STALL_NEED_THRESHOLD = 0.3;

/** Chance a guest with no urgent need still visits a reachable stall. */
const STALL_BROWSE_CHANCE = 0.35;

/** Seconds a guest waits after a completed purchase before buying again. */
const STALL_COOLDOWN_SECONDS = 8.0;

/** Seconds a guest stays in the park before deciding to leave. */
const MIN_VISIT_SECONDS = 40;
const MAX_VISIT_SECONDS = 80;

/** Service duration in seconds while standing on a stall's service tile. */
const SERVICE_DURATIONS: Readonly<Record<StallType, number>> = Object.freeze({
  burger: 1.5,
  drinks: 1.0,
  restroom: 2.0,
});

/** Whole-dollar income credited for one completed stall purchase. */
export const STALL_SALE_PRICES: Readonly<Record<StallType, number>> = Object.freeze({
  burger: 8,
  drinks: 5,
  restroom: 4,
});

/** Ledger labels used for completed stall purchases. */
const STALL_SALE_LABELS: Readonly<Record<StallType, string>> = Object.freeze({
  burger: 'Burger stand',
  drinks: 'Drinks stand',
  restroom: 'Restroom visit',
});

/** Deterministic per-second need drift rates (all clamped to [0, 1]). */
const HUNGER_RATE = 0.012;
const THIRST_RATE = 0.018;
const NAUSEA_RATE = 0.006;
const ENERGY_DECAY_RATE = 0.008;
const HAPPINESS_DECAY_RATE = 0.004;

const EPSILON = 1e-12;

/** Internal bench cooldown after finishing a rest (seconds). */
const BENCH_COOLDOWN_SECONDS = 8;

/** Largest boarding slot index accepted for any flat ride (max capacity 8). */
const MAX_FLAT_RIDE_SLOTS = Math.max(...Object.values(FLAT_RIDE_CAPACITIES));

// -----------------------------------------------------------------------------
// Internal mutable guest record (exposed through read-only `Guest` fields)
// -----------------------------------------------------------------------------

interface MutableNeeds {
  happiness: number;
  hunger: number;
  thirst: number;
  nausea: number;
  energy: number;
}

interface InternalGuest {
  id: number;
  state: GuestState;
  position: { x: number; y: number; z: number };
  tile: { x: number; z: number };
  heading: BuildRotation;
  needs: MutableNeeds;
  targetStallId: number | null;
  targetRideId: number | null;
  targetFlatRideId: number | null;
  targetSceneryId: number | null;
  queuePosition: number | null;
  boardingBatchId: number | null;
  boardingSlot: number | null;
  ridesCompleted: number;
  flatRidesCompleted: number;
  rideAffinity: RideAffinity;

  /** Remaining path steps (excludes the current tile). */
  path: GridPos[];
  pathIndex: number;
  /** Fraction [0,1) of the current edge between tile and path[pathIndex]. */
  moveProgress: number;

  serviceTimer: number;
  stallCooldown: number;
  benchRestTimer: number;
  benchCooldown: number;
  elapsedInPark: number;
  maxVisitSeconds: number;
  nauseaHighActive: boolean;
}

interface StallCandidate {
  readonly stall: StallEntity;
  readonly need: number;
  readonly path: GridPos[];
}

/** Internal bookkeeping keys hidden from read-only Guest consumers. */
const INTERNAL_GUEST_FIELDS = [
  'path',
  'pathIndex',
  'moveProgress',
  'serviceTimer',
  'stallCooldown',
  'benchRestTimer',
  'benchCooldown',
  'elapsedInPark',
  'maxVisitSeconds',
  'nauseaHighActive',
] as const;

/**
 * Makes internal bookkeeping properties non-enumerable so exposed guest
 * records enumerate only the contracted `Guest` fields while still being
 * mutated in place by the manager.
 */
function hideInternalGuestFields(guest: InternalGuest): void {
  for (const key of INTERNAL_GUEST_FIELDS) {
    const descriptor = Object.getOwnPropertyDescriptor(guest, key);
    if (descriptor === undefined) continue;
    Object.defineProperty(guest, key, { ...descriptor, enumerable: false });
  }
}

/** True for a positive integer id. */
function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** True for the M4 states owned by CoasterOperations. */
function isRideBoundState(state: GuestState): boolean {
  return state === 'to-ride' || state === 'in-queue' || state === 'boarding' || state === 'riding';
}

/** True when a ratings argument carries finite excitement/nausea values. */
function hasFiniteRatings(value: unknown): value is CoasterRatings {
  if (value === null || typeof value !== 'object') return false;
  const ratings = value as { excitement?: unknown; nausea?: unknown };
  return (
    typeof ratings.excitement === 'number' &&
    Number.isFinite(ratings.excitement) &&
    typeof ratings.nausea === 'number' &&
    Number.isFinite(ratings.nausea)
  );
}

/** True when a ratings-like argument carries finite excitement/nausea values. */
function hasFiniteRatingPair(value: unknown): value is { excitement: number; nausea: number } {
  if (value === null || typeof value !== 'object') return false;
  const ratings = value as { excitement?: unknown; nausea?: unknown };
  return (
    typeof ratings.excitement === 'number' &&
    Number.isFinite(ratings.excitement) &&
    typeof ratings.nausea === 'number' &&
    Number.isFinite(ratings.nausea)
  );
}

/** Deterministic M5 ride affinity from guest id, consuming no PRNG draws. */
function affinityForId(id: number): RideAffinity {
  const mod = id % 3;
  if (mod === 0) return 'coaster';
  if (mod === 1) return 'flat';
  return 'any';
}

/** Deterministically derives an independent PRNG sub-stream seed from `seed`. */
function deriveStreamSeed(seed: number, salt: number): number {
  let x = (seed ^ salt) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

/** Salt for the guest litter (trash) sub-stream. */
const TRASH_SEED_SALT = 0x9e3779b9;
/** Salt for the guest vomit sub-stream. */
const VOMIT_SEED_SALT = 0x85ebca6b;

/** Clamps a need value to the contractual [0, 1] range. */
function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/** Normalises a seed option to an unsigned 32-bit integer (fallback on bad input). */
function normalizeSeed(seed: number | undefined, fallback: number): number {
  if (typeof seed !== 'number' || !Number.isFinite(seed)) return fallback;
  return Math.floor(seed) >>> 0;
}

/** Direction of travel from tile `from` to adjacent tile `to` (BuildRotation). */
function headingBetween(from: GridPos, to: GridPos): BuildRotation {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  if (dz < 0) return 0; // north
  if (dx > 0) return 90; // east
  if (dz > 0) return 180; // south
  if (dx < 0) return 270; // west
  return 0;
}

/**
 * Deterministic fixed-tick guest simulation implementing the `GuestManager`
 * contract. Construct with `new GuestManager(map, economy, options?)`.
 */
export class GuestManager implements InspectableGuestManager {
  private readonly map: ParkMap;
  private readonly economy: EconomyManagerContract;
  /** Optional scenery view when the map implements ParkExpansionMap (T5.1). */
  private readonly scenery: SceneryView | null;
  /** Optional M9 one-way marketing/finance views (never serialized). */
  private marketingView: MarketingView | null = null;
  private financeView: FinanceView | null = null;

  /** Seed restored by reset() when no new seed is supplied. */
  private configuredSeed = GUEST_DEFAULT_SEED;
  /** Current PRNG state (uint32). */
  private rngState = GUEST_DEFAULT_SEED;
  /** Independent M6 litter/vomit sub-stream states (uint32). */
  private trashRngState = GUEST_DEFAULT_SEED;
  private vomitRngState = GUEST_DEFAULT_SEED;

  /** M6 simulated clock (seconds accumulated from positive tick(dt) calls). */
  private simClock = 0;

  /** M6 bounded litter log in creation order (ascending id). */
  private readonly litter: LitterItem[] = [];
  private nextLitterId = 1;

  /** M6 bounded guest-thought log in chronological order (oldest first). */
  private readonly thoughts: GuestThought[] = [];
  private nextThoughtId = 1;

  /** Next 1-based guest creation id. */
  private nextGuestId = 1;
  /** Countdown to the next arrival; starts at 0 so the first tick can spawn. */
  private spawnTimer = 0;

  /** Active guests in stable creation order. */
  private readonly guests: InternalGuest[] = [];

  /** Per-guest actual-transaction cash records (0 at spawn; cleared on reset). */
  private readonly guestCash = new Map<number, number>();

  /** Cached connected-component of the entrance, keyed by map revision. */
  private reachabilityRevision = -1;
  private reachableIndices: ReadonlySet<number> = new Set<number>();
  private reachableTiles: GridPos[] = [];
  private reachablePathTiles: GridPos[] = [];

  constructor(map: ParkMap, economy: EconomyManagerContract, options?: GuestManagerOptions) {
    this.map = map;
    this.economy = economy;
    const candidate = map as Partial<SceneryView>;
    this.scenery =
      typeof candidate.getScenery === 'function' &&
      typeof candidate.getSceneryById === 'function' &&
      typeof candidate.getSceneryAt === 'function'
        ? (candidate as SceneryView)
        : null;
    this.configuredSeed = normalizeSeed(options?.seed, GUEST_DEFAULT_SEED);
    this.rngState = this.configuredSeed;
    this.trashRngState = deriveStreamSeed(this.configuredSeed, TRASH_SEED_SALT);
    this.vomitRngState = deriveStreamSeed(this.configuredSeed, VOMIT_SEED_SALT);
  }

  // ---------------------------------------------------------------------------
  // Milestone 9 — one-way marketing/finance bindings
  // ---------------------------------------------------------------------------

  /** Binds (or clears with null) the read-only marketing view; survives reset(). */
  bindMarketing(marketing: MarketingView | null): boolean {
    if (marketing !== null && typeof marketing !== 'object') return false;
    this.marketingView = marketing;
    return true;
  }

  /** Binds (or clears with null) the read-only finance view; survives reset(). */
  bindFinance(finance: FinanceView | null): boolean {
    if (finance !== null && typeof finance !== 'object') return false;
    this.financeView = finance;
    return true;
  }

  // ---------------------------------------------------------------------------
  // GuestView reads
  // ---------------------------------------------------------------------------

  /** Number of active guests currently in the park (0..GUEST_MAX_COUNT). */
  get guestCount(): number {
    return this.guests.length;
  }

  /**
   * Active guests as a live read-only view in stable creation order (excludes
   * guests that have left). Consumers must not mutate the array or records.
   */
  getGuests(): readonly Guest[] {
    return this.guests;
  }

  /** Guest with the given id, or `null` when unknown/already left. */
  getGuest(id: number): Guest | null {
    return this.findGuest(id);
  }

  private findGuest(id: number): InternalGuest | null {
    for (const guest of this.guests) {
      if (guest.id === id) return guest;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Milestone 10 — InspectableGuestManager: snapshots & actual guest cash
  // ---------------------------------------------------------------------------

  /** Fresh frozen snapshot for one active guest, or null unknown/exited/invalid. */
  getGuestSnapshot(id: number): GuestSnapshot | null {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return null;
    const guest = this.findGuest(id);
    if (guest === null) return null;
    return this.buildGuestSnapshot(guest);
  }

  /** Fresh frozen snapshots of all active guests in creation/array order. */
  getGuestSnapshots(): readonly GuestSnapshot[] {
    const snapshots = this.guests.map((guest) => this.buildGuestSnapshot(guest));
    return Object.freeze(snapshots);
  }

  /**
   * Accounts one guest's actual positive ledger payment. Pure guest cash
   * accounting: never mutates economy/ledger, needs, state or PRNG.
   */
  recordGuestPayment(guestId: number, kind: GuestPaymentKind, amount: number): boolean {
    if (typeof guestId !== 'number' || !Number.isInteger(guestId) || guestId <= 0) return false;
    if (typeof kind !== 'string' || !(GUEST_PAYMENT_KINDS as readonly string[]).includes(kind)) {
      return false;
    }
    if (typeof amount !== 'number' || !Number.isFinite(amount) || !Number.isInteger(amount) || amount <= 0) {
      return false;
    }
    const guest = this.findGuest(guestId);
    if (guest === null) return false;
    this.guestCash.set(guestId, (this.guestCash.get(guestId) ?? 0) + amount);
    return true;
  }

  private buildGuestSnapshot(guest: InternalGuest): GuestSnapshot {
    const thoughts = this.thoughts.filter((thought) => thought.guestId === guest.id);
    const position = Object.freeze({
      x: guest.position.x,
      y: guest.position.y,
      z: guest.position.z,
    });
    const tile = Object.freeze({ x: guest.tile.x, z: guest.tile.z });
    const needs = Object.freeze({
      happiness: guest.needs.happiness,
      hunger: guest.needs.hunger,
      thirst: guest.needs.thirst,
      nausea: guest.needs.nausea,
      energy: guest.needs.energy,
    });
    return Object.freeze({
      id: guest.id,
      state: guest.state,
      position,
      tile,
      heading: guest.heading,
      needs,
      cash: this.guestCash.get(guest.id) ?? 0,
      targetStallId: guest.targetStallId,
      targetRideId: guest.targetRideId,
      targetFlatRideId: guest.targetFlatRideId,
      targetSceneryId: guest.targetSceneryId,
      queuePosition: guest.queuePosition,
      boardingBatchId: guest.boardingBatchId,
      boardingSlot: guest.boardingSlot,
      ridesCompleted: guest.ridesCompleted,
      flatRidesCompleted: guest.flatRidesCompleted,
      rideAffinity: guest.rideAffinity,
      thoughts: Object.freeze(thoughts.slice(-GUEST_THOUGHT_LOG_MAX)),
    });
  }

  // ---------------------------------------------------------------------------
  // Path-node elevation helper (M10)
  // ---------------------------------------------------------------------------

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

  // ---------------------------------------------------------------------------
  // Milestone 6 — LitterView & GuestThoughtView reads / removeLitter
  // ---------------------------------------------------------------------------

  get litterCount(): number {
    return this.litter.length;
  }

  getLitter(): readonly LitterItem[] {
    return this.litter;
  }

  getLitterAt(x: number, z: number): LitterItem | null {
    if (!Number.isInteger(x) || !Number.isInteger(z)) return null;
    for (const item of this.litter) {
      if (item.x === x && item.z === z) return item;
    }
    return null;
  }

  getLitterById(id: number): LitterItem | null {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return null;
    for (const item of this.litter) {
      if (item.id === id) return item;
    }
    return null;
  }

  /** Removes litter by id; true iff removed, false (no mutation) otherwise. */
  removeLitter(id: number): boolean {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return false;
    for (let i = 0; i < this.litter.length; i++) {
      if (this.litter[i].id === id) {
        this.litter.splice(i, 1);
        return true;
      }
    }
    return false;
  }

  get thoughtCount(): number {
    return this.thoughts.length;
  }

  getGuestThoughts(): readonly GuestThought[] {
    return this.thoughts;
  }

  getTopGuestThoughts(limit?: number): readonly GuestThought[] {
    let count = GUEST_THOUGHT_TOP_DEFAULT;
    if (limit !== undefined) {
      if (typeof limit !== 'number' || Number.isNaN(limit) || limit <= 0) return [];
      count = Math.floor(limit);
      if (count <= 0) return [];
    }
    const result: GuestThought[] = [];
    const total = this.thoughts.length;
    const take = Math.min(count, total);
    for (let i = 0; i < take; i++) {
      result.push(this.thoughts[total - 1 - i]);
    }
    return result;
  }

  // ---------------------------------------------------------------------------
  // Milestone 4 — RideGuestManager commands (one-way, called by operations)
  // ---------------------------------------------------------------------------

  /**
   * Commands a guest in `'entering'` or `'wandering'` to walk to the ride's
   * entrance access tile. Returns true iff the guest entered `'to-ride'`.
   */
  sendGuestToRide(guestId: number, rideId: number, entranceAccess: GridPos): boolean {
    if (!isPositiveInt(guestId) || !isPositiveInt(rideId)) return false;
    const guest = this.findGuest(guestId);
    if (guest === null) return false;
    if (guest.state !== 'entering' && guest.state !== 'wandering') return false;
    if (guest.targetRideId !== null || guest.targetFlatRideId !== null) return false;
    if (!this.isWalkableTile(entranceAccess)) return false;

    const path = findPath(this.map, guest.tile, entranceAccess);
    if (path === null) return false;

    guest.targetStallId = null;
    guest.targetSceneryId = null;
    guest.serviceTimer = 0;
    guest.state = 'to-ride';
    guest.targetRideId = rideId;
    guest.queuePosition = null;
    guest.boardingBatchId = null;
    guest.boardingSlot = null;
    // Snap back to the current tile centre (the guest may have been mid-edge)
    // before following the freshly assigned deterministic route.
    this.placeAtTileCenter(guest, guest.tile.x, guest.tile.z);
    this.assignPath(guest, path);
    return true;
  }

  /**
   * Enqueues an arrived `'to-ride'` guest at the supplied FIFO tail index.
   */
  enqueueRideGuest(guestId: number, rideId: number, queuePosition: number): boolean {
    if (!isPositiveInt(guestId) || !isPositiveInt(rideId)) return false;
    if (!Number.isInteger(queuePosition) || queuePosition < 0) return false;
    const guest = this.findGuest(guestId);
    if (guest === null) return false;
    if (guest.state !== 'to-ride' || guest.targetRideId !== rideId) return false;
    if (guest.pathIndex < guest.path.length) return false;

    guest.state = 'in-queue';
    guest.queuePosition = queuePosition;
    guest.targetRideId = rideId;
    guest.targetStallId = null;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
    this.placeAtTileCenter(guest, guest.tile.x, guest.tile.z);
    this.appendThought(guest.id, 'Waiting in line for the coaster.', 'neutral', 'queue');
    return true;
  }

  /**
   * Moves a queued guest into the current boarding batch at the given slot.
   */
  startBoardingGuest(guestId: number, rideId: number, batchId: number, slot: number): boolean {
    if (!isPositiveInt(guestId) || !isPositiveInt(rideId) || !isPositiveInt(batchId)) return false;
    if (!Number.isInteger(slot) || slot < 0 || slot >= RIDE_BOARDING_CAPACITY) return false;
    const guest = this.findGuest(guestId);
    if (guest === null) return false;
    if (guest.state !== 'in-queue' || guest.targetRideId !== rideId) return false;

    guest.state = 'boarding';
    guest.queuePosition = null;
    guest.boardingBatchId = batchId;
    guest.boardingSlot = slot;
    guest.targetStallId = null;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
    this.placeAtTileCenter(guest, guest.tile.x, guest.tile.z);
    return true;
  }

  /**
   * Boards a staging guest onto the dispatched train, preserving batch/slot.
   */
  boardRideGuest(guestId: number, rideId: number, batchId: number): boolean {
    if (!isPositiveInt(guestId) || !isPositiveInt(rideId) || !isPositiveInt(batchId)) return false;
    const guest = this.findGuest(guestId);
    if (guest === null) return false;
    if (
      guest.state !== 'boarding' ||
      guest.targetRideId !== rideId ||
      guest.boardingBatchId !== batchId
    ) {
      return false;
    }

    guest.state = 'riding';
    guest.queuePosition = null;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
    this.placeAtTileCenter(guest, guest.tile.x, guest.tile.z);
    return true;
  }

  /**
   * Completes a ride cycle, applies the locked post-ride needs formula, and
   * releases the guest at `exitAccess` in the `'wandering'` state.
   */
  completeRideGuest(
    guestId: number,
    rideId: number,
    exitAccess: GridPos,
    ratings: CoasterRatings,
  ): boolean {
    if (!isPositiveInt(guestId) || !isPositiveInt(rideId)) return false;
    if (!this.isWalkableTile(exitAccess)) return false;
    if (!hasFiniteRatings(ratings)) return false;
    const guest = this.findGuest(guestId);
    if (guest === null) return false;
    if (guest.state !== 'riding' || guest.targetRideId !== rideId) return false;

    const n = guest.needs;
    n.happiness = clamp01(
      n.happiness +
        RIDE_HAPPINESS_BASE +
        (RIDE_HAPPINESS_PER_EXCITEMENT * ratings.excitement) / 10,
    );
    n.nausea = clamp01(n.nausea + (RIDE_NAUSEA_PER_RATING * ratings.nausea) / 10);
    n.hunger = clamp01(n.hunger + RIDE_HUNGER_DELTA);
    n.thirst = clamp01(n.thirst + RIDE_THIRST_DELTA);
    n.energy = clamp01(n.energy - RIDE_ENERGY_COST);

    guest.ridesCompleted += 1;
    guest.state = 'wandering';
    guest.targetRideId = null;
    guest.targetFlatRideId = null;
    guest.queuePosition = null;
    guest.boardingBatchId = null;
    guest.boardingSlot = null;
    guest.targetStallId = null;
    guest.targetSceneryId = null;
    guest.serviceTimer = 0;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
    guest.tile.x = exitAccess.x;
    guest.tile.z = exitAccess.z;
    this.placeAtTileCenter(guest, exitAccess.x, exitAccess.z);
    this.appendThought(guest.id, 'That coaster was incredible!', 'positive', 'ride');
    return true;
  }

  /**
   * Safely releases any ride-bound guest for `rideId` back to `'wandering'`
   * without post-ride bonuses, always landing on a walkable tile.
   */
  releaseRideGuest(guestId: number, rideId: number, landingTile: GridPos): boolean {
    if (!isPositiveInt(guestId) || !isPositiveInt(rideId)) return false;
    const guest = this.findGuest(guestId);
    if (guest === null) return false;
    if (!isRideBoundState(guest.state) || guest.targetRideId !== rideId) return false;

    let landingX: number;
    let landingZ: number;
    if (this.isWalkableTile(landingTile)) {
      landingX = landingTile.x;
      landingZ = landingTile.z;
    } else if (this.isWalkableTile(guest.tile)) {
      landingX = guest.tile.x;
      landingZ = guest.tile.z;
    } else {
      const entrance = this.map.getEntrance();
      landingX = entrance.x;
      landingZ = entrance.z;
    }

    guest.state = 'wandering';
    guest.targetRideId = null;
    guest.targetFlatRideId = null;
    guest.queuePosition = null;
    guest.boardingBatchId = null;
    guest.boardingSlot = null;
    guest.targetStallId = null;
    guest.targetSceneryId = null;
    guest.serviceTimer = 0;
    guest.benchRestTimer = 0;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
    guest.tile.x = landingX;
    guest.tile.z = landingZ;
    this.placeAtTileCenter(guest, landingX, landingZ);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Milestone 5 — FlatRideGuestManager commands (one-way, called by manager)
  // ---------------------------------------------------------------------------

  sendGuestToFlatRide(guestId: number, flatRideId: number, entranceAccess: GridPos): boolean {
    if (!isPositiveInt(guestId) || !isPositiveInt(flatRideId)) return false;
    const guest = this.findGuest(guestId);
    if (guest === null) return false;
    if (guest.state !== 'entering' && guest.state !== 'wandering') return false;
    if (guest.targetRideId !== null || guest.targetFlatRideId !== null) return false;
    if (!this.isWalkableTile(entranceAccess)) return false;

    const path = findPath(this.map, guest.tile, entranceAccess);
    if (path === null) return false;

    guest.targetStallId = null;
    guest.targetSceneryId = null;
    guest.serviceTimer = 0;
    guest.benchRestTimer = 0;
    guest.state = 'to-ride';
    guest.targetFlatRideId = flatRideId;
    guest.targetRideId = null;
    guest.queuePosition = null;
    guest.boardingBatchId = null;
    guest.boardingSlot = null;
    this.placeAtTileCenter(guest, guest.tile.x, guest.tile.z);
    this.assignPath(guest, path);
    return true;
  }

  enqueueFlatRideGuest(guestId: number, flatRideId: number, queuePosition: number): boolean {
    if (!isPositiveInt(guestId) || !isPositiveInt(flatRideId)) return false;
    if (!Number.isInteger(queuePosition) || queuePosition < 0) return false;
    const guest = this.findGuest(guestId);
    if (guest === null) return false;
    if (guest.state !== 'to-ride') return false;
    if (guest.targetFlatRideId !== flatRideId || guest.targetRideId !== null) return false;
    if (guest.pathIndex < guest.path.length) return false;

    guest.state = 'in-queue';
    guest.queuePosition = queuePosition;
    guest.targetFlatRideId = flatRideId;
    guest.targetRideId = null;
    guest.targetStallId = null;
    guest.targetSceneryId = null;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
    this.placeAtTileCenter(guest, guest.tile.x, guest.tile.z);
    this.appendThought(guest.id, 'Waiting in line for the ride.', 'neutral', 'queue');
    return true;
  }

  startBoardingFlatRideGuest(
    guestId: number,
    flatRideId: number,
    batchId: number,
    slot: number,
  ): boolean {
    if (!isPositiveInt(guestId) || !isPositiveInt(flatRideId) || !isPositiveInt(batchId)) {
      return false;
    }
    if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_FLAT_RIDE_SLOTS) return false;
    const guest = this.findGuest(guestId);
    if (guest === null) return false;
    if (guest.state !== 'in-queue') return false;
    if (guest.targetFlatRideId !== flatRideId || guest.targetRideId !== null) return false;

    guest.state = 'boarding';
    guest.queuePosition = null;
    guest.boardingBatchId = batchId;
    guest.boardingSlot = slot;
    guest.targetStallId = null;
    guest.targetSceneryId = null;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
    this.placeAtTileCenter(guest, guest.tile.x, guest.tile.z);
    return true;
  }

  boardFlatRideGuest(guestId: number, flatRideId: number, batchId: number): boolean {
    if (!isPositiveInt(guestId) || !isPositiveInt(flatRideId) || !isPositiveInt(batchId)) {
      return false;
    }
    const guest = this.findGuest(guestId);
    if (guest === null) return false;
    if (guest.state !== 'boarding') return false;
    if (guest.targetFlatRideId !== flatRideId || guest.targetRideId !== null) return false;
    if (guest.boardingBatchId !== batchId) return false;

    guest.state = 'riding';
    guest.queuePosition = null;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
    this.placeAtTileCenter(guest, guest.tile.x, guest.tile.z);
    return true;
  }

  completeFlatRideGuest(
    guestId: number,
    flatRideId: number,
    exitAccess: GridPos,
    ratings: FlatRideRatings,
  ): boolean {
    if (!isPositiveInt(guestId) || !isPositiveInt(flatRideId)) return false;
    if (!this.isWalkableTile(exitAccess)) return false;
    if (!hasFiniteRatingPair(ratings)) return false;
    const guest = this.findGuest(guestId);
    if (guest === null) return false;
    if (guest.state !== 'riding') return false;
    if (guest.targetFlatRideId !== flatRideId || guest.targetRideId !== null) return false;

    const n = guest.needs;
    n.happiness = clamp01(
      n.happiness +
        RIDE_HAPPINESS_BASE +
        (RIDE_HAPPINESS_PER_EXCITEMENT * ratings.excitement) / 10,
    );
    n.nausea = clamp01(n.nausea + (RIDE_NAUSEA_PER_RATING * ratings.nausea) / 10);
    n.hunger = clamp01(n.hunger + RIDE_HUNGER_DELTA);
    n.thirst = clamp01(n.thirst + RIDE_THIRST_DELTA);
    n.energy = clamp01(n.energy - RIDE_ENERGY_COST);

    guest.ridesCompleted += 1;
    guest.flatRidesCompleted += 1;
    guest.state = 'wandering';
    guest.targetRideId = null;
    guest.targetFlatRideId = null;
    guest.targetSceneryId = null;
    guest.queuePosition = null;
    guest.boardingBatchId = null;
    guest.boardingSlot = null;
    guest.targetStallId = null;
    guest.serviceTimer = 0;
    guest.benchRestTimer = 0;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
    guest.tile.x = exitAccess.x;
    guest.tile.z = exitAccess.z;
    this.placeAtTileCenter(guest, exitAccess.x, exitAccess.z);
    this.appendThought(guest.id, 'That ride was so much fun!', 'positive', 'ride');
    return true;
  }

  releaseFlatRideGuest(guestId: number, flatRideId: number, landingTile: GridPos): boolean {
    if (!isPositiveInt(guestId) || !isPositiveInt(flatRideId)) return false;
    const guest = this.findGuest(guestId);
    if (guest === null) return false;
    if (!isRideBoundState(guest.state)) return false;
    if (guest.targetFlatRideId !== flatRideId || guest.targetRideId !== null) return false;

    let landingX: number;
    let landingZ: number;
    if (this.isWalkableTile(landingTile)) {
      landingX = landingTile.x;
      landingZ = landingTile.z;
    } else if (this.isWalkableTile(guest.tile)) {
      landingX = guest.tile.x;
      landingZ = guest.tile.z;
    } else {
      const entrance = this.map.getEntrance();
      landingX = entrance.x;
      landingZ = entrance.z;
    }

    guest.state = 'wandering';
    guest.targetRideId = null;
    guest.targetFlatRideId = null;
    guest.targetSceneryId = null;
    guest.queuePosition = null;
    guest.boardingBatchId = null;
    guest.boardingSlot = null;
    guest.targetStallId = null;
    guest.serviceTimer = 0;
    guest.benchRestTimer = 0;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
    guest.tile.x = landingX;
    guest.tile.z = landingZ;
    this.placeAtTileCenter(guest, landingX, landingZ);
    return true;
  }

  /** True iff `pos` is a valid integer tile coordinate whose tile is walkable. */
  private isWalkableTile(pos: unknown): pos is GridPos {
    if (pos === null || typeof pos !== 'object') return false;
    const p = pos as { x?: unknown; z?: unknown };
    if (typeof p.x !== 'number' || typeof p.z !== 'number') return false;
    if (!Number.isInteger(p.x) || !Number.isInteger(p.z)) return false;
    return this.map.isWalkable(p.x, p.z);
  }

  // ---------------------------------------------------------------------------
  // Simulation control
  // ---------------------------------------------------------------------------

  /**
   * Advance the guest simulation by `dt` seconds. Non-finite or non-positive
   * `dt` is ignored. Spawns arrivals, moves guests along connected paths,
   * updates needs, runs stall service/purchases, and removes exited guests.
   */
  tick(dt: number): void {
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) return;

    this.simClock += dt;
    this.refreshReachability();
    const entrance = this.map.getEntrance();

    // Update existing guests in stable creation/array order.
    for (let i = 0; i < this.guests.length; i++) {
      this.updateGuest(this.guests[i], dt);
    }

    // Compact out guests that reached the entrance while leaving.
    let write = 0;
    for (let read = 0; read < this.guests.length; read++) {
      const guest = this.guests[read];
      const reachedEntrance =
        guest.tile.x === entrance.x && guest.tile.z === entrance.z && guest.pathIndex >= guest.path.length;
      const gone = guest.state === 'leaving' && reachedEntrance;
      if (!gone) this.guests[write++] = guest;
      else this.guestCash.delete(guest.id);
    }
    this.guests.length = write;

    // M6: deterministic guest littering / vomiting / high-nausea thoughts.
    this.updateLitterAndVomit(dt);

    // Spawn arrivals after existing guests move so newcomers start cleanly at
    // the entrance on their arrival tick.
    this.updateSpawns(dt);
  }

  /**
   * Clears all guests and resets the PRNG/counters to a deterministic starting
   * state. Leaves the map and economy untouched.
   */
  reset(options?: GuestManagerOptions): void {
    if (options !== undefined && options.seed !== undefined) {
      this.configuredSeed = normalizeSeed(options.seed, this.configuredSeed);
    }
    this.rngState = this.configuredSeed;
    this.trashRngState = deriveStreamSeed(this.configuredSeed, TRASH_SEED_SALT);
    this.vomitRngState = deriveStreamSeed(this.configuredSeed, VOMIT_SEED_SALT);
    this.simClock = 0;
    this.nextGuestId = 1;
    this.spawnTimer = 0;
    this.guests.length = 0;
    this.guestCash.clear();
    this.litter.length = 0;
    this.nextLitterId = 1;
    this.thoughts.length = 0;
    this.nextThoughtId = 1;
    this.reachabilityRevision = -1;
    this.reachableIndices = new Set<number>();
    this.reachableTiles = [];
    this.reachablePathTiles = [];
  }

  // ---------------------------------------------------------------------------
  // PRNG
  // ---------------------------------------------------------------------------

  /** Mulberry32 step → deterministic float in [0, 1). */
  private nextRandom(): number {
    this.rngState = (this.rngState + 0x6d2b79f5) >>> 0;
    let t = this.rngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Deterministic litter sub-stream step → float in [0, 1). */
  private nextTrashRandom(): number {
    this.trashRngState = (this.trashRngState + 0x6d2b79f5) >>> 0;
    let t = this.trashRngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Deterministic vomit sub-stream step → float in [0, 1). */
  private nextVomitRandom(): number {
    this.vomitRngState = (this.vomitRngState + 0x6d2b79f5) >>> 0;
    let t = this.vomitRngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  // ---------------------------------------------------------------------------
  // Connectivity cache
  // ---------------------------------------------------------------------------

  private refreshReachability(): void {
    const revision = this.map.revision;
    if (revision === this.reachabilityRevision) return;
    this.reachabilityRevision = revision;

    const entrance = this.map.getEntrance();
    const reached = computeReachable(this.map, entrance);
    this.reachableIndices = reached;

    const width = this.map.width;
    const height = this.map.height;
    const tiles: GridPos[] = [];
    const pathTiles: GridPos[] = [];
    for (let z = 0; z < height; z++) {
      for (let x = 0; x < width; x++) {
        const index = z * width + x;
        if (!reached.has(index)) continue;
        const pos: GridPos = { x, z };
        tiles.push(pos);
        const tile = this.map.getTile(x, z);
        if (tile !== null && tile.occupancy === 'path') pathTiles.push(pos);
      }
    }
    this.reachableTiles = tiles;
    this.reachablePathTiles = pathTiles;
  }

  private isReachable(x: number, z: number): boolean {
    return this.reachableIndices.has(z * this.map.width + x);
  }

  // ---------------------------------------------------------------------------
  // Spawning
  // ---------------------------------------------------------------------------

  private updateSpawns(dt: number): void {
    if (this.reachableTiles.length === 0) return;

    if (this.guests.length >= GUEST_MAX_COUNT) {
      this.spawnTimer = 0;
      return;
    }

    this.spawnTimer -= dt;
    while (this.spawnTimer <= 0 && this.guests.length < GUEST_MAX_COUNT) {
      if (!this.spawnGuest()) {
        this.spawnTimer = 0;
        return;
      }
      this.spawnTimer += SPAWN_INTERVAL_SECONDS / this.getSpawnMultiplier();
    }
    if (this.guests.length >= GUEST_MAX_COUNT && this.spawnTimer < 0) {
      this.spawnTimer = 0;
    }
  }

  private spawnGuest(): boolean {
    if (this.guests.length >= GUEST_MAX_COUNT) return false;
    if (this.reachableTiles.length === 0) return false;

    const entrance = this.map.getEntrance();

    // When connected paths exist, step out onto a random reachable path tile.
    // With only the entrance walkable the guest still arrives at the entrance
    // (contract: guests spawn at the park entrance) and waits there.
    let spawnPath: GridPos[] = [];
    if (this.reachablePathTiles.length > 0) {
      const goalIndex = Math.min(
        this.reachablePathTiles.length - 1,
        Math.floor(this.nextRandom() * this.reachablePathTiles.length),
      );
      const goal = this.reachablePathTiles[goalIndex];
      const candidate = findPath(this.map, entrance, goal);
      if (candidate !== null && candidate.length >= 2) spawnPath = candidate;
    }

    const id = this.nextGuestId++;
    const needs = this.createInitialNeeds();
    const maxVisitSeconds =
      MIN_VISIT_SECONDS + this.nextRandom() * (MAX_VISIT_SECONDS - MIN_VISIT_SECONDS);

    const guest: InternalGuest = {
      id,
      state: 'entering',
      position: { x: 0, y: 0, z: 0 },
      tile: { x: entrance.x, z: entrance.z },
      heading: spawnPath.length >= 2 ? headingBetween(spawnPath[0], spawnPath[1]) : 180,
      needs,
      targetStallId: null,
      targetRideId: null,
      targetFlatRideId: null,
      targetSceneryId: null,
      queuePosition: null,
      boardingBatchId: null,
      boardingSlot: null,
      ridesCompleted: 0,
      flatRidesCompleted: 0,
      rideAffinity: affinityForId(id),
      path: spawnPath.slice(1),
      pathIndex: 0,
      moveProgress: 0,
      serviceTimer: 0,
      stallCooldown: 0,
      benchRestTimer: 0,
      benchCooldown: 0,
      elapsedInPark: 0,
      maxVisitSeconds,
      nauseaHighActive: false,
    };
    hideInternalGuestFields(guest);
    this.placeAtTileCenter(guest, entrance.x, entrance.z);
    this.guests.push(guest);
    this.guestCash.set(id, 0);
    this.chargeAdmission(id);
    return true;
  }

  private createInitialNeeds(): MutableNeeds {
    return {
      hunger: clamp01(0.25 + this.nextRandom() * 0.3),
      thirst: clamp01(0.25 + this.nextRandom() * 0.3),
      nausea: clamp01(0.12 + this.nextRandom() * 0.23),
      energy: clamp01(0.78 + this.nextRandom() * 0.22),
      happiness: clamp01(0.82 + this.nextRandom() * 0.18),
    };
  }

  // ---------------------------------------------------------------------------
  // Per-guest update
  // ---------------------------------------------------------------------------

  private updateGuest(guest: InternalGuest, dt: number): void {
    guest.elapsedInPark += dt;
    if (guest.stallCooldown > 0) {
      guest.stallCooldown = Math.max(0, guest.stallCooldown - dt);
    }
    if (guest.benchCooldown > 0) {
      guest.benchCooldown = Math.max(0, guest.benchCooldown - dt);
    }
    this.updateNeeds(guest, dt);

    if (guest.state === 'using-stall') {
      guest.serviceTimer -= dt;
      if (guest.serviceTimer <= 0) {
        guest.serviceTimer = 0;
        this.completeService(guest);
      }
      return;
    }

    if (guest.state === 'using-bench') {
      this.updateUsingBench(guest, dt);
      return;
    }

    if (guest.state === 'in-queue' || guest.state === 'boarding' || guest.state === 'riding') {
      // Ride-owned states: stationary at the current tile centre, no
      // autonomous movement, stall visits or leaving.
      this.placeAtTileCenter(guest, guest.tile.x, guest.tile.z);
      return;
    }

    if (guest.state === 'to-bench') {
      if (!this.benchTargetReachable(guest)) {
        this.cancelBench(guest);
        return;
      }
    }

    if (
      guest.state === 'wandering' &&
      guest.targetSceneryId === null &&
      guest.benchCooldown <= 0 &&
      guest.needs.energy < SCENERY_BENCH_ENERGY_THRESHOLD
    ) {
      if (this.tryStartBench(guest)) return;
    }

    if (guest.pathIndex < guest.path.length) {
      this.advanceAlongPath(guest, dt);
    }

    if (guest.pathIndex >= guest.path.length) {
      switch (guest.state) {
        case 'entering':
          guest.state = 'wandering';
          this.chooseNextAction(guest);
          break;
        case 'wandering':
          this.chooseNextAction(guest);
          break;
        case 'to-stall':
          this.beginServiceForTarget(guest);
          break;
        case 'leaving':
          break;
        case 'to-ride':
          // Arrived at the ride entrance access tile; wait for operations.
          break;
        case 'to-bench':
          this.beginBenchRest(guest);
          break;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Milestone 5 — Bench rest behaviour
  // ---------------------------------------------------------------------------

  /** Finds a placed bench by id (only live bench scenery items). */
  private findBench(id: number | null): SceneryEntity | null {
    if (id === null || this.scenery === null) return null;
    const entity = this.scenery.getSceneryById(id);
    if (entity === null || entity.type !== 'bench' || entity.serviceTile === null) return null;
    if (!this.isWalkableTile(entity.serviceTile)) return null;
    return entity;
  }

  /** True while the target bench still exists and its service tile is reachable. */
  private benchTargetReachable(guest: InternalGuest): boolean {
    const bench = this.findBench(guest.targetSceneryId);
    if (bench === null || bench.serviceTile === null) return false;
    return findPath(this.map, guest.tile, bench.serviceTile) !== null;
  }

  /** Cancels a bench approach/rest without teleporting the guest elsewhere. */
  private cancelBench(guest: InternalGuest): void {
    guest.state = 'wandering';
    guest.targetSceneryId = null;
    guest.benchRestTimer = 0;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
    this.placeAtTileCenter(guest, guest.tile.x, guest.tile.z);
  }

  /**
   * Picks the lowest-id reachable bench and enters `'to-bench'` (or
   * `'using-bench'` when already on its service tile). Returns true on success.
   */
  private tryStartBench(guest: InternalGuest): boolean {
    if (this.scenery === null) return false;
    let chosen: SceneryEntity | null = null;
    let chosenPath: GridPos[] | null = null;
    for (const entity of this.scenery.getScenery()) {
      if (entity.type !== 'bench' || entity.serviceTile === null) continue;
      if (!this.isWalkableTile(entity.serviceTile)) continue;
      const path = findPath(this.map, guest.tile, entity.serviceTile);
      if (path === null) continue;
      chosen = entity;
      chosenPath = path;
      break;
    }
    if (chosen === null || chosenPath === null) return false;

    guest.state = 'to-bench';
    guest.targetSceneryId = chosen.id;
    guest.targetStallId = null;
    guest.serviceTimer = 0;
    guest.benchRestTimer = 0;
    this.placeAtTileCenter(guest, guest.tile.x, guest.tile.z);
    this.assignPath(guest, chosenPath);
    if (chosenPath.length <= 1) {
      this.beginBenchRest(guest);
    }
    return true;
  }

  /** Starts the 3-second bench rest on the bench's service tile. */
  private beginBenchRest(guest: InternalGuest): void {
    const bench = this.findBench(guest.targetSceneryId);
    if (bench === null || bench.serviceTile === null) {
      this.cancelBench(guest);
      return;
    }
    const service = bench.serviceTile;
    guest.state = 'using-bench';
    guest.benchRestTimer = SCENERY_BENCH_REST_SECONDS;
    guest.targetStallId = null;
    guest.serviceTimer = 0;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
    guest.tile.x = service.x;
    guest.tile.z = service.z;
    this.placeAtTileCenter(guest, service.x, service.z);
    guest.heading = headingBetween(service, bench.pos);
  }

  /** Advances an active bench rest: recover energy and count down the timer. */
  private updateUsingBench(guest: InternalGuest, dt: number): void {
    if (!this.benchTargetReachable(guest)) {
      this.cancelBench(guest);
      return;
    }
    guest.needs.energy = clamp01(
      guest.needs.energy + SCENERY_BENCH_ENERGY_RECOVERY_PER_SECOND * dt,
    );
    guest.benchRestTimer -= dt;
    this.placeAtTileCenter(guest, guest.tile.x, guest.tile.z);
    if (guest.benchRestTimer <= 0) {
      guest.benchRestTimer = 0;
      guest.state = 'wandering';
      guest.targetSceneryId = null;
      guest.benchCooldown = BENCH_COOLDOWN_SECONDS;
      guest.path = [];
      guest.pathIndex = 0;
      guest.moveProgress = 0;
    }
  }

  private updateNeeds(guest: InternalGuest, dt: number): void {
    const n = guest.needs;
    n.hunger = clamp01(n.hunger + HUNGER_RATE * dt);
    n.thirst = clamp01(n.thirst + THIRST_RATE * dt);
    n.nausea = clamp01(n.nausea + NAUSEA_RATE * dt);
    n.energy = clamp01(n.energy - ENERGY_DECAY_RATE * dt);
    n.happiness = clamp01(n.happiness - HAPPINESS_DECAY_RATE * dt);
  }

  // ---------------------------------------------------------------------------
  // Movement
  // ---------------------------------------------------------------------------

  private advanceAlongPath(guest: InternalGuest, dt: number): void {
    let remaining = WALK_SPEED * dt;
    const entrance = this.map.getEntrance();

    while (remaining > EPSILON && guest.pathIndex < guest.path.length) {
      const next = guest.path[guest.pathIndex];
      guest.heading = headingBetween(guest.tile, next);
      const needed = 1 - guest.moveProgress;

      if (remaining + EPSILON >= needed) {
        remaining -= needed;
        guest.moveProgress = 0;
        guest.pathIndex += 1;
        guest.tile.x = next.x;
        guest.tile.z = next.z;
        this.placeAtTileCenter(guest, next.x, next.z);

        if (guest.state === 'entering' && (next.x !== entrance.x || next.z !== entrance.z)) {
          guest.state = 'wandering';
        }
        if (guest.state === 'leaving' && next.x === entrance.x && next.z === entrance.z) {
          break;
        }
      } else {
        guest.moveProgress += remaining;
        remaining = 0;
        const fromElevation = this.pathElevationAt(guest.tile.x, guest.tile.z);
        const toElevation = this.pathElevationAt(next.x, next.z);
        const t = guest.moveProgress;
        guest.position.x = guest.tile.x + TILE_SIZE / 2 + (next.x - guest.tile.x) * t;
        guest.position.z = guest.tile.z + TILE_SIZE / 2 + (next.z - guest.tile.z) * t;
        guest.position.y =
          (fromElevation + (toElevation - fromElevation) * t) * ELEVATION_UNIT;
      }
    }

    if (guest.pathIndex >= guest.path.length) {
      this.placeAtTileCenter(guest, guest.tile.x, guest.tile.z);
    }
  }

  private placeAtTileCenter(guest: InternalGuest, x: number, z: number): void {
    const elevation = this.pathElevationAt(x, z);
    guest.position.x = x + TILE_SIZE / 2;
    guest.position.z = z + TILE_SIZE / 2;
    guest.position.y = elevation * ELEVATION_UNIT;
  }

  private assignPath(guest: InternalGuest, path: readonly GridPos[]): void {
    guest.path = path.slice(1);
    guest.pathIndex = 0;
    guest.moveProgress = 0;
    if (guest.path.length > 0 && path.length >= 2) {
      guest.heading = headingBetween(path[0], path[1]);
    }
  }

  // ---------------------------------------------------------------------------
  // Decisions, stall service and leaving
  // ---------------------------------------------------------------------------

  private shouldLeave(guest: InternalGuest): boolean {
    if (guest.elapsedInPark >= guest.maxVisitSeconds) return true;
    if (guest.needs.energy <= 0.08) return true;
    if (guest.needs.happiness <= 0.08) return true;
    return false;
  }

  private chooseNextAction(guest: InternalGuest): void {
    if (this.shouldLeave(guest)) {
      this.startLeaving(guest);
      return;
    }

    if (
      guest.state === 'wandering' &&
      guest.targetSceneryId === null &&
      guest.benchCooldown <= 0 &&
      guest.needs.energy < SCENERY_BENCH_ENERGY_THRESHOLD
    ) {
      if (this.tryStartBench(guest)) return;
    }

    if (guest.stallCooldown <= 0) {
      const candidate = this.chooseStall(guest);
      if (candidate !== null) {
        guest.state = 'to-stall';
        guest.targetStallId = candidate.stall.id;
        this.assignPath(guest, candidate.path);
        if (candidate.path.length <= 1) {
          this.beginServiceForTarget(guest);
        }
        return;
      }
    }

    const goal = this.pickWanderGoal(guest.tile);
    if (goal !== null) {
      const path = findPath(this.map, guest.tile, goal);
      if (path !== null && path.length >= 2) {
        guest.state = 'wandering';
        this.assignPath(guest, path);
        return;
      }
    }

    // No route available: idle in place until connectivity or state changes.
    guest.state = 'wandering';
    guest.targetStallId = null;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
  }

  private pickWanderGoal(from: GridPos): GridPos | null {
    const count = this.reachableTiles.length;
    if (count === 0) return null;

    let index = Math.floor(this.nextRandom() * count);
    if (index >= count) index = count - 1;
    const picked = this.reachableTiles[index];
    if (count > 1 && picked.x === from.x && picked.z === from.z) {
      index = (index + 1) % count;
    }
    const goal = this.reachableTiles[index];
    return { x: goal.x, z: goal.z };
  }

  private chooseStall(guest: InternalGuest): StallCandidate | null {
    const stalls = this.map.getStalls();
    if (stalls.length === 0) return null;

    const demandMultiplier = this.getDemandMultiplier();
    const urgentThreshold = STALL_NEED_THRESHOLD / demandMultiplier;
    const browseChance = Math.min(1, STALL_BROWSE_CHANCE * demandMultiplier);

    let best: StallCandidate | null = null;
    for (const stall of stalls) {
      const service = stall.serviceTile;
      if (!this.isReachable(service.x, service.z)) continue;
      const path = findPath(this.map, guest.tile, service);
      if (path === null) continue;
      const need = this.needForStall(guest, stall.type);
      if (best === null || this.isBetterStall(stall, need, path, best)) {
        best = { stall, need, path };
      }
    }
    if (best === null) return null;

    if (best.need >= urgentThreshold) return best;
    return this.nextRandom() < browseChance ? best : null;
  }

  private isBetterStall(
    stall: StallEntity,
    need: number,
    path: readonly GridPos[],
    currentBest: StallCandidate,
  ): boolean {
    if (need !== currentBest.need) return need > currentBest.need;
    if (path.length !== currentBest.path.length) return path.length < currentBest.path.length;
    return stall.id < currentBest.stall.id;
  }

  private needForStall(guest: InternalGuest, type: StallType): number {
    switch (type) {
      case 'burger':
        return guest.needs.hunger;
      case 'drinks':
        return guest.needs.thirst;
      case 'restroom':
        return guest.needs.nausea;
      default:
        return 0;
    }
  }

  private findStall(id: number): StallEntity | null {
    for (const stall of this.map.getStalls()) {
      if (stall.id === id) return stall;
    }
    return null;
  }

  private beginServiceForTarget(guest: InternalGuest): void {
    if (guest.state === 'using-stall') return;
    const stall = guest.targetStallId !== null ? this.findStall(guest.targetStallId) : null;
    if (stall === null) {
      guest.state = 'wandering';
      guest.targetStallId = null;
      this.chooseNextAction(guest);
      return;
    }

    const service = stall.serviceTile;
    guest.tile.x = service.x;
    guest.tile.z = service.z;
    this.placeAtTileCenter(guest, service.x, service.z);
    guest.heading = headingBetween(service, stall.pos);
    guest.state = 'using-stall';
    guest.serviceTimer = SERVICE_DURATIONS[stall.type];
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
  }

  private completeService(guest: InternalGuest): void {
    const stall = guest.targetStallId !== null ? this.findStall(guest.targetStallId) : null;
    if (stall !== null) {
      this.applyStallEffect(guest, stall.type);
      const price = this.stallSalePrice(stall.type);
      if (price > 0) {
        this.economy.earn(price, 'stall-sale', STALL_SALE_LABELS[stall.type]);
        this.recordGuestPayment(guest.id, 'stall-sale', price);
      }
      if (stall.type === 'burger') {
        this.appendThought(guest.id, 'That burger hit the spot!', 'positive', 'stall');
      } else if (stall.type === 'drinks') {
        this.appendThought(guest.id, 'That drink was refreshing!', 'positive', 'stall');
      } else {
        this.appendThought(guest.id, 'Much better now.', 'positive', 'stall');
      }
    }

    guest.state = 'wandering';
    guest.targetStallId = null;
    guest.serviceTimer = 0;
    guest.stallCooldown = STALL_COOLDOWN_SECONDS;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
  }

  private getSpawnMultiplier(): number {
    const view = this.marketingView;
    if (view === null) return 1;
    let value: unknown;
    if (typeof view.getSpawnMultiplier === 'function') {
      value = view.getSpawnMultiplier();
    } else if (view.modifiers && typeof view.modifiers.spawnMultiplier === 'number') {
      value = view.modifiers.spawnMultiplier;
    }
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 1;
  }

  private getDemandMultiplier(): number {
    const view = this.marketingView;
    if (view === null) return 1;
    let value: unknown;
    if (typeof view.getDemandMultiplier === 'function') {
      value = view.getDemandMultiplier();
    } else if (view.modifiers && typeof view.modifiers.demandMultiplier === 'number') {
      value = view.modifiers.demandMultiplier;
    }
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 1;
  }

  private getAdmissionMultiplier(): number {
    const view = this.marketingView;
    if (view === null) return 1;
    let value: unknown;
    if (typeof view.getAdmissionMultiplier === 'function') {
      value = view.getAdmissionMultiplier();
    } else if (view.modifiers && typeof view.modifiers.admissionMultiplier === 'number') {
      value = view.modifiers.admissionMultiplier;
    }
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 1;
  }

  private getShopPriceMultiplier(): number {
    const view = this.marketingView;
    if (view === null) return 1;
    let value: unknown;
    if (typeof view.getShopPriceMultiplier === 'function') {
      value = view.getShopPriceMultiplier();
    } else if (view.modifiers && typeof view.modifiers.shopPriceMultiplier === 'number') {
      value = view.modifiers.shopPriceMultiplier;
    }
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 1;
  }

  /** Whole-dollar sale price for a completed stall service (M9 modifier aware). */
  private stallSalePrice(type: StallType): number {
    const base = STALL_SALE_PRICES[type];
    if (type === 'restroom') return base;
    const multiplier = this.getShopPriceMultiplier();
    return Math.max(0, Math.floor(base * multiplier));
  }

  /** Charges exactly one admission fee for a successfully spawned guest. */
  private chargeAdmission(guestId: number): void {
    const finance = this.financeView;
    if (finance === null) return;
    const rawFee = finance.parkEntryFee;
    const fee =
      typeof rawFee === 'number' && Number.isFinite(rawFee)
        ? Math.max(0, Math.floor(rawFee * this.getAdmissionMultiplier()))
        : 0;
    const withCollector = finance as FinanceView & {
      collectAdmissionFee?: (feeOverride?: number) => number;
    };
    if (typeof withCollector.collectAdmissionFee === 'function') {
      const credited = withCollector.collectAdmissionFee(fee);
      if (
        typeof credited === 'number' &&
        Number.isFinite(credited) &&
        Number.isInteger(credited) &&
        credited > 0
      ) {
        this.recordGuestPayment(guestId, 'admission', credited);
      }
    } else if (fee > 0) {
      const ledger = this.economy as unknown as FinanceManager;
      ledger.earn(fee, 'admission', PARK_ADMISSION_LABEL);
      this.recordGuestPayment(guestId, 'admission', fee);
    }
  }

  private applyStallEffect(guest: InternalGuest, type: StallType): void {
    const n = guest.needs;
    switch (type) {
      case 'burger':
        n.hunger = clamp01(n.hunger - 0.8);
        n.happiness = clamp01(n.happiness + 0.12);
        n.energy = clamp01(n.energy + 0.08);
        break;
      case 'drinks':
        n.thirst = clamp01(n.thirst - 0.85);
        n.happiness = clamp01(n.happiness + 0.08);
        n.energy = clamp01(n.energy + 0.03);
        break;
      case 'restroom':
        n.nausea = clamp01(n.nausea - 0.9);
        n.happiness = clamp01(n.happiness + 0.05);
        break;
    }
  }

  private startLeaving(guest: InternalGuest): void {
    guest.state = 'leaving';
    guest.targetStallId = null;
    guest.serviceTimer = 0;
    this.appendThought(guest.id, 'Time to head home for now.', 'neutral', 'leaving');
    const entrance = this.map.getEntrance();
    const path = findPath(this.map, guest.tile, entrance);
    if (path === null) {
      guest.path = [];
      guest.pathIndex = 0;
      guest.moveProgress = 0;
      return;
    }
    this.assignPath(guest, path);
  }

  // ---------------------------------------------------------------------------
  // Milestone 6 — litter / vomit rolls, thoughts and bounded logs
  // ---------------------------------------------------------------------------

  /** Appends a frozen thought to the bounded log (no PRNG, no guest mutation). */
  private appendThought(
    guestId: number,
    text: string,
    sentiment: GuestThoughtSentiment,
    source: GuestThoughtSource,
  ): void {
    const thought: GuestThought = Object.freeze({
      id: this.nextThoughtId++,
      guestId,
      text,
      sentiment,
      source,
      atSeconds: this.simClock,
    });
    if (this.thoughts.length >= GUEST_THOUGHT_LOG_MAX) this.thoughts.shift();
    this.thoughts.push(thought);
  }

  /** Appends a frozen litter item on a free walkable tile (bounded FIFO). */
  private appendLitter(x: number, z: number, type: LitterType): void {
    if (this.getLitterAt(x, z) !== null) return;
    if (this.litter.length >= LITTER_MAX_COUNT) this.litter.shift();
    const item: LitterItem = Object.freeze({
      id: this.nextLitterId++,
      x,
      z,
      type,
    });
    this.litter.push(item);
  }

  /** True when the guest's current tile is walkable and holds no litter. */
  private canDropLitterOn(guest: InternalGuest): boolean {
    if (!this.map.isWalkable(guest.tile.x, guest.tile.z)) return false;
    if (this.getLitterAt(guest.tile.x, guest.tile.z) !== null) return false;
    return true;
  }

  /**
   * Deterministic per-tick littering / vomiting / high-nausea thought pass.
   * Consumes only the independent M6 sub-streams, never the M2-M5 main PRNG.
   */
  private updateLitterAndVomit(dt: number): void {
    const trashThreshold = GUEST_LITTER_CHANCE_PER_SECOND * dt;
    const vomitThreshold = GUEST_VOMIT_CHANCE_PER_SECOND * dt;

    // Littering: one draw per guest whose current tile is walkable and free.
    for (const guest of this.guests) {
      if (!this.canDropLitterOn(guest)) continue;
      const draw = this.nextTrashRandom();
      if (draw < trashThreshold) {
        this.appendLitter(guest.tile.x, guest.tile.z, 'trash');
        this.appendThought(guest.id, 'I dropped some trash.', 'negative', 'litter');
      }
    }

    // High-nausea thoughts (threshold crossing) and vomiting rolls.
    for (const guest of this.guests) {
      const nauseous = guest.needs.nausea >= GUEST_VOMIT_NAUSEA_THRESHOLD;
      if (nauseous && !guest.nauseaHighActive) {
        guest.nauseaHighActive = true;
        this.appendThought(guest.id, 'I feel really queasy...', 'negative', 'nausea');
      } else if (!nauseous && guest.nauseaHighActive) {
        guest.nauseaHighActive = false;
      }

      if (!nauseous) continue;
      if (!this.canDropLitterOn(guest)) continue;
      const draw = this.nextVomitRandom();
      if (draw < vomitThreshold) {
        this.appendLitter(guest.tile.x, guest.tile.z, 'vomit');
        this.appendThought(guest.id, 'I made a mess on the path.', 'negative', 'litter');
      }
    }
  }
}
