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
  GUEST_DEFAULT_SEED,
  GUEST_MAX_COUNT,
  RIDE_BOARDING_CAPACITY,
  RIDE_ENERGY_COST,
  RIDE_HAPPINESS_BASE,
  RIDE_HAPPINESS_PER_EXCITEMENT,
  RIDE_HUNGER_DELTA,
  RIDE_NAUSEA_PER_RATING,
  RIDE_THIRST_DELTA,
  TILE_SIZE,
  type BuildRotation,
  type CoasterRatings,
  type EconomyManager as EconomyManagerContract,
  type GridPos,
  type Guest,
  type GuestManagerOptions,
  type GuestState,
  type ParkMap,
  type RideGuestManager as RideGuestManagerContract,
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
  queuePosition: number | null;
  boardingBatchId: number | null;
  boardingSlot: number | null;
  ridesCompleted: number;

  /** Remaining path steps (excludes the current tile). */
  path: GridPos[];
  pathIndex: number;
  /** Fraction [0,1) of the current edge between tile and path[pathIndex]. */
  moveProgress: number;

  serviceTimer: number;
  stallCooldown: number;
  elapsedInPark: number;
  maxVisitSeconds: number;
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
  'elapsedInPark',
  'maxVisitSeconds',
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
export class GuestManager implements RideGuestManagerContract {
  private readonly map: ParkMap;
  private readonly economy: EconomyManagerContract;

  /** Seed restored by reset() when no new seed is supplied. */
  private configuredSeed = GUEST_DEFAULT_SEED;
  /** Current PRNG state (uint32). */
  private rngState = GUEST_DEFAULT_SEED;

  /** Next 1-based guest creation id. */
  private nextGuestId = 1;
  /** Countdown to the next arrival; starts at 0 so the first tick can spawn. */
  private spawnTimer = 0;

  /** Active guests in stable creation order. */
  private readonly guests: InternalGuest[] = [];

  /** Cached connected-component of the entrance, keyed by map revision. */
  private reachabilityRevision = -1;
  private reachableIndices: ReadonlySet<number> = new Set<number>();
  private reachableTiles: GridPos[] = [];
  private reachablePathTiles: GridPos[] = [];

  constructor(map: ParkMap, economy: EconomyManagerContract, options?: GuestManagerOptions) {
    this.map = map;
    this.economy = economy;
    this.configuredSeed = normalizeSeed(options?.seed, GUEST_DEFAULT_SEED);
    this.rngState = this.configuredSeed;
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
    if (guest.targetRideId !== null) return false;
    if (!this.isWalkableTile(entranceAccess)) return false;

    const path = findPath(this.map, guest.tile, entranceAccess);
    if (path === null) return false;

    guest.targetStallId = null;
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
    guest.queuePosition = null;
    guest.boardingBatchId = null;
    guest.boardingSlot = null;
    guest.targetStallId = null;
    guest.serviceTimer = 0;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
    guest.tile.x = exitAccess.x;
    guest.tile.z = exitAccess.z;
    this.placeAtTileCenter(guest, exitAccess.x, exitAccess.z);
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
    guest.queuePosition = null;
    guest.boardingBatchId = null;
    guest.boardingSlot = null;
    guest.targetStallId = null;
    guest.serviceTimer = 0;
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
    }
    this.guests.length = write;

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
    this.nextGuestId = 1;
    this.spawnTimer = 0;
    this.guests.length = 0;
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
      this.spawnTimer += SPAWN_INTERVAL_SECONDS;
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
      queuePosition: null,
      boardingBatchId: null,
      boardingSlot: null,
      ridesCompleted: 0,
      path: spawnPath.slice(1),
      pathIndex: 0,
      moveProgress: 0,
      serviceTimer: 0,
      stallCooldown: 0,
      elapsedInPark: 0,
      maxVisitSeconds,
    };
    hideInternalGuestFields(guest);
    this.placeAtTileCenter(guest, entrance.x, entrance.z);
    this.guests.push(guest);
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
    this.updateNeeds(guest, dt);

    if (guest.state === 'using-stall') {
      guest.serviceTimer -= dt;
      if (guest.serviceTimer <= 0) {
        guest.serviceTimer = 0;
        this.completeService(guest);
      }
      return;
    }

    if (guest.state === 'in-queue' || guest.state === 'boarding' || guest.state === 'riding') {
      // Operations-owned states: stationary at the current tile centre, no
      // autonomous movement, stall visits or leaving.
      this.placeAtTileCenter(guest, guest.tile.x, guest.tile.z);
      return;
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
      }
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
        const fromElevation = this.map.getTileElevation(guest.tile.x, guest.tile.z) ?? 0;
        const toElevation = this.map.getTileElevation(next.x, next.z) ?? 0;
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
    const elevation = this.map.getTileElevation(x, z) ?? 0;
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

    if (best.need >= STALL_NEED_THRESHOLD) return best;
    return this.nextRandom() < STALL_BROWSE_CHANCE ? best : null;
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
      this.economy.earn(
        STALL_SALE_PRICES[stall.type],
        'stall-sale',
        STALL_SALE_LABELS[stall.type],
      );
    }

    guest.state = 'wandering';
    guest.targetStallId = null;
    guest.serviceTimer = 0;
    guest.stallCooldown = STALL_COOLDOWN_SECONDS;
    guest.path = [];
    guest.pathIndex = 0;
    guest.moveProgress = 0;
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
}
