/**
 * CoasterForge — Flat ride lifecycle manager (Milestone 5, T5.1)
 * =============================================================================
 * Pure, headless implementation of the locked `FlatRideManager` contract in
 * `src/core/types.ts`.
 *
 * Owns flat-ride placement layout (2×2 footprint + booths + access tiles),
 * footprint reservations through `ParkExpansionMap.reserveTiles`, FIFO queues,
 * boarding staging/cycles, exactly-one fare per boarded rider, post-ride needs
 * settlement, scenery excitement boosts and cumulative statistics.
 *
 * Determinism: pure fixed-tick state machine; no PRNG, DOM, wall-clock time or
 * randomness. Iteration order is ascending flat-ride id, guest creation order,
 * FIFO queue order and slot order.
 */
import {
  FLAT_RIDE_BASE_RATINGS,
  FLAT_RIDE_BOARDING_SECONDS,
  FLAT_RIDE_CAPACITIES,
  FLAT_RIDE_CYCLE_SECONDS,
  FLAT_RIDE_DEFAULT_TICKET_PRICES,
  FLAT_RIDE_LAYOUTS,
  FLAT_RIDE_QUEUE_CAPACITIES,
  FLAT_RIDE_TICKET_LABEL,
  FLAT_RIDE_TICKET_PRICE_MAX,
  FLAT_RIDE_TICKET_PRICE_MIN,
  FLAT_RIDE_TYPES,
  RIDE_MAX_RIDES_PER_GUEST,
  type BuildRotation,
  type EconomyManager as EconomyManagerContract,
  type FlatRideEntity,
  type FlatRideFacilityPosition,
  type FlatRideGuestManager,
  type FlatRideManagerSnapshot,
  type FlatRidePhase,
  type FlatRideRatings,
  type FlatRideStats,
  type FlatRideType,
  type GridPos,
  type InspectableGuestManager,
  type ParkExpansionMap,
  type RideBooth,
  type SaveableFlatRideManager,
} from '../types.ts';
import { makeLiveMapContext, validateFlatRideSnapshot } from '../sim/SaveValidation.ts';
import { computeReachable } from '../guests/Pathfinder.ts';

// -----------------------------------------------------------------------------
// Small helpers
// -----------------------------------------------------------------------------

function isFlatRideType(value: unknown): value is FlatRideType {
  return typeof value === 'string' && (FLAT_RIDE_TYPES as readonly string[]).includes(value);
}

function isBuildRotation(value: unknown): value is BuildRotation {
  return value === 0 || value === 90 || value === 180 || value === 270;
}

function isFlatBoundState(state: string): boolean {
  return state === 'to-ride' || state === 'in-queue' || state === 'boarding' || state === 'riding';
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function freezePos(pos: GridPos): Readonly<GridPos> {
  return Object.freeze({ x: pos.x, z: pos.z });
}

// -----------------------------------------------------------------------------
// Internal mutable ride record + derived live view
// -----------------------------------------------------------------------------

interface RideRecord {
  readonly id: number;
  readonly type: FlatRideType;
  readonly pos: Readonly<GridPos>;
  readonly rotation: BuildRotation;
  readonly footprint: readonly GridPos[];
  readonly entrance: RideBooth;
  readonly exit: RideBooth;
  readonly entranceAccess: GridPos;
  readonly exitAccess: GridPos;
  readonly capacity: number;
  readonly queueCapacity: number;
  readonly cycleSeconds: number;
  readonly boardingSeconds: number;
  ticketPrice: number;
  readonly ratings: FlatRideRatings;
  sceneryBoost: number;
  effectiveRatings: FlatRideRatings;
  phase: FlatRidePhase;
  cycleTimer: number;
  boardingTimer: number;
  readonly queue: number[];
  boardingBatchId: number | null;
  readonly boardingIds: number[];
  ridingBatchId: number | null;
  readonly ridingIds: number[];
  nextBatchId: number;
  boostRevision: number;
  broken: boolean;
  view: FlatRideEntity;
}

function createRideView(record: RideRecord): FlatRideEntity {
  const view = Object.freeze({
    id: record.id,
    type: record.type,
    pos: record.pos,
    rotation: record.rotation,
    footprint: record.footprint,
    entrance: record.entrance,
    exit: record.exit,
    entranceAccess: record.entranceAccess,
    exitAccess: record.exitAccess,
    capacity: record.capacity,
    queueCapacity: record.queueCapacity,
    cycleSeconds: record.cycleSeconds,
    boardingSeconds: record.boardingSeconds,
    ratings: record.ratings,
    get ticketPrice(): number {
      return record.ticketPrice;
    },
    get sceneryBoost(): number {
      return record.sceneryBoost;
    },
    get effectiveRatings(): FlatRideRatings {
      return record.effectiveRatings;
    },
    get phase(): FlatRidePhase {
      return record.phase;
    },
    get cycleTimer(): number {
      return record.cycleTimer;
    },
    get boardingTimer(): number {
      return record.boardingTimer;
    },
    get queue(): readonly number[] {
      return record.queue;
    },
    get boardingBatchId(): number | null {
      return record.boardingBatchId;
    },
    get boardingGuestIds(): readonly number[] {
      return record.boardingIds;
    },
    get ridingBatchId(): number | null {
      return record.ridingBatchId;
    },
    get ridingGuestIds(): readonly number[] {
      return record.ridingIds;
    },
  }) as FlatRideEntity;
  return view;
}

/**
 * Deterministic flat-ride manager implementing `FlatRideManager`.
 * Construct with `new FlatRideManager(map, economy)`.
 */
export class FlatRideManager implements SaveableFlatRideManager {
  private readonly map: ParkExpansionMap;
  private readonly economy: EconomyManagerContract;

  /** Optional one-way guest manager reference set by `bindGuests()`. */
  private guests: FlatRideGuestManager | null = null;

  /** Flat rides in creation order (ascending id). */
  private readonly rides: RideRecord[] = [];
  private readonly rideViews: FlatRideEntity[] = [];
  private readonly rideById = new Map<number, RideRecord>();
  private readonly rideByTile = new Map<number, RideRecord>();
  private nextRideId = 1;

  // Cumulative statistics (never reset except reset()).
  private statBoardings = 0;
  private statCompletedCycles = 0;
  private statRidersCompleted = 0;
  private statAbortedRiders = 0;
  private statRevenue = 0;
  private statLastCycleRiders = 0;
  private statLastCycleDurationSeconds = 0;
  private readonly statsView: FlatRideStats;

  constructor(map: ParkExpansionMap, economy: EconomyManagerContract) {
    this.map = map;
    this.economy = economy;
    const self = this;
    this.statsView = Object.freeze({
      get boardings(): number {
        return self.statBoardings;
      },
      get completedCycles(): number {
        return self.statCompletedCycles;
      },
      get ridersCompleted(): number {
        return self.statRidersCompleted;
      },
      get abortedRiders(): number {
        return self.statAbortedRiders;
      },
      get revenue(): number {
        return self.statRevenue;
      },
      get lastCycleRiders(): number {
        return self.statLastCycleRiders;
      },
      get lastCycleDurationSeconds(): number {
        return self.statLastCycleDurationSeconds;
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Read-only view
  // ---------------------------------------------------------------------------

  get stats(): FlatRideStats {
    return this.statsView;
  }

  getFlatRide(id: number): FlatRideEntity | null {
    if (!Number.isInteger(id)) return null;
    return this.rideById.get(id)?.view ?? null;
  }

  getFlatRideAt(x: number, z: number): FlatRideEntity | null {
    if (!this.map.isInBounds(x, z)) return null;
    return this.rideByTile.get(z * this.map.width + x)?.view ?? null;
  }

  getFlatRides(): readonly FlatRideEntity[] {
    return this.rideViews;
  }

  getFlatRideFacilities(): readonly FlatRideFacilityPosition[] {
    const result: FlatRideFacilityPosition[] = [];
    for (const record of this.rides) {
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (const pos of record.footprint) {
        const world = this.map.tileToWorld(pos.x, pos.z);
        cx += world.x;
        cy += world.y;
        cz += world.z;
      }
      const count = record.footprint.length === 0 ? 1 : record.footprint.length;
      const entrance = this.map.tileToWorld(record.entrance.pos.x, record.entrance.pos.z);
      const exit = this.map.tileToWorld(record.exit.pos.x, record.exit.pos.z);
      const entranceAccess = this.map.tileToWorld(
        record.entranceAccess.x,
        record.entranceAccess.z,
      );
      const exitAccess = this.map.tileToWorld(record.exitAccess.x, record.exitAccess.z);
      result.push(
        Object.freeze({
          flatRideId: record.id,
          type: record.type,
          center: Object.freeze({ x: cx / count, y: cy / count, z: cz / count }),
          rotation: record.rotation,
          entrance: Object.freeze({ ...entrance }),
          exit: Object.freeze({ ...exit }),
          entranceAccess: Object.freeze({ ...entranceAccess }),
          exitAccess: Object.freeze({ ...exitAccess }),
        }),
      );
    }
    return result;
  }

  // ---------------------------------------------------------------------------
  // Binding
  // ---------------------------------------------------------------------------

  bindGuests(guests: FlatRideGuestManager | null): boolean {
    if (guests !== null && typeof guests !== 'object') return false;
    for (const record of this.rides) {
      if (
        record.queue.length > 0 ||
        record.boardingIds.length > 0 ||
        record.ridingIds.length > 0 ||
        record.boardingBatchId !== null ||
        record.ridingBatchId !== null
      ) {
        return false;
      }
    }
    if (this.hasFlatBoundGuest(this.guests) || this.hasFlatBoundGuest(guests)) return false;
    this.guests = guests;
    return true;
  }

  private hasFlatBoundGuest(manager: FlatRideGuestManager | null): boolean {
    if (manager === null) return false;
    for (const guest of manager.getGuests()) {
      if ((guest.targetFlatRideId ?? null) !== null && isFlatBoundState(guest.state)) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Placement / removal / pricing
  // ---------------------------------------------------------------------------

  canPlaceFlatRide(
    x: number,
    z: number,
    type: FlatRideType,
    rotation: BuildRotation,
  ): boolean {
    if (!isBuildRotation(rotation)) return false;
    if (!isFlatRideType(type)) return false;
    if (!Number.isInteger(x) || !Number.isInteger(z)) return false;
    if (!this.map.isInBounds(x, z)) return false;

    const layout = FLAT_RIDE_LAYOUTS[rotation];
    const footprint = layout.footprint.map((offset) => ({ x: x + offset.x, z: z + offset.z }));
    if (!this.map.canReserveTiles(footprint)) return false;

    const entranceAccess = {
      x: x + layout.entranceAccess.x,
      z: z + layout.entranceAccess.z,
    };
    const exitAccess = { x: x + layout.exitAccess.x, z: z + layout.exitAccess.z };
    for (const access of [entranceAccess, exitAccess]) {
      if (!this.map.isInBounds(access.x, access.z)) return false;
      if (!this.map.isWalkable(access.x, access.z)) return false;
    }

    const reachable = computeReachable(this.map, this.map.getEntrance());
    const width = this.map.width;
    if (!reachable.has(entranceAccess.z * width + entranceAccess.x)) return false;
    if (!reachable.has(exitAccess.z * width + exitAccess.x)) return false;
    return true;
  }

  placeFlatRide(
    x: number,
    z: number,
    type: FlatRideType,
    rotation: BuildRotation,
  ): FlatRideEntity | null {
    if (!this.canPlaceFlatRide(x, z, type, rotation)) return null;

    const layout = FLAT_RIDE_LAYOUTS[rotation];
    const footprint = layout.footprint.map((offset) => freezePos({ x: x + offset.x, z: z + offset.z }));
    const entranceAccess = freezePos({
      x: x + layout.entranceAccess.x,
      z: z + layout.entranceAccess.z,
    });
    const exitAccess = freezePos({ x: x + layout.exitAccess.x, z: z + layout.exitAccess.z });
    const entrancePos = freezePos({
      x: x + layout.entranceBooth.x,
      z: z + layout.entranceBooth.z,
    });
    const exitPos = freezePos({ x: x + layout.exitBooth.x, z: z + layout.exitBooth.z });

    const id = this.nextRideId;
    if (!this.map.reserveTiles('flat-ride', id, footprint)) return null;
    this.nextRideId += 1;

    const base = FLAT_RIDE_BASE_RATINGS[type];
    const ratings: FlatRideRatings = Object.freeze({
      excitement: base.excitement,
      intensity: base.intensity,
      nausea: base.nausea,
    });
    const sceneryBoost = this.map.getSceneryExcitementBoost(footprint);
    const effectiveRatings: FlatRideRatings = Object.freeze({
      excitement: round2(clamp(base.excitement + sceneryBoost, 0, 10)),
      intensity: base.intensity,
      nausea: base.nausea,
    });

    const entrance: RideBooth = Object.freeze({
      kind: 'entrance',
      pos: entrancePos,
      rotation,
      accessTile: freezePos(entranceAccess),
    });
    const exit: RideBooth = Object.freeze({
      kind: 'exit',
      pos: exitPos,
      rotation,
      accessTile: freezePos(exitAccess),
    });

    const record: RideRecord = {
      id,
      type,
      pos: freezePos({ x, z }),
      rotation,
      footprint: Object.freeze(footprint),
      entrance,
      exit,
      entranceAccess: freezePos(entranceAccess),
      exitAccess: freezePos(exitAccess),
      capacity: FLAT_RIDE_CAPACITIES[type],
      queueCapacity: FLAT_RIDE_QUEUE_CAPACITIES[type],
      cycleSeconds: FLAT_RIDE_CYCLE_SECONDS[type],
      boardingSeconds: FLAT_RIDE_BOARDING_SECONDS,
      ticketPrice: FLAT_RIDE_DEFAULT_TICKET_PRICES[type],
      ratings,
      sceneryBoost,
      effectiveRatings,
      phase: 'idle',
      cycleTimer: 0,
      boardingTimer: 0,
      queue: [],
      boardingBatchId: null,
      boardingIds: [],
      ridingBatchId: null,
      ridingIds: [],
      nextBatchId: 1,
      boostRevision: this.map.revision,
      broken: false,
      view: undefined as unknown as FlatRideEntity,
    };
    record.view = createRideView(record);

    this.rides.push(record);
    this.rideViews.push(record.view);
    this.rideById.set(id, record);
    for (const pos of footprint) {
      this.rideByTile.set(pos.z * this.map.width + pos.x, record);
    }
    return record.view;
  }

  removeFlatRide(id: number): boolean {
    if (!Number.isInteger(id)) return false;
    const record = this.rideById.get(id);
    if (record === undefined) return false;

    this.releaseBoundGuests(record, true);
    this.clearRecordQueues(record);
    this.map.releaseTiles('flat-ride', id);
    this.removeRecord(record);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Milestone 6 — breakdown flag
  // ---------------------------------------------------------------------------

  /** True iff the flat ride id exists and is currently marked broken. */
  isBroken(rideId: number): boolean {
    if (!Number.isInteger(rideId)) return false;
    return this.rideById.get(rideId)?.broken ?? false;
  }

  /** Sets/clears the broken flag with the locked M6 release/idle semantics. */
  setBroken(rideId: number, broken: boolean): boolean {
    if (!Number.isInteger(rideId) || typeof broken !== 'boolean') return false;
    const record = this.rideById.get(rideId);
    if (record === undefined) return false;
    if (broken) {
      if (record.broken) return false;
      this.releaseBoundGuests(record, true);
      this.clearRecordQueues(record);
      record.broken = true;
      return true;
    }
    if (!record.broken) return false;
    record.broken = false;
    return true;
  }

  setTicketPrice(id: number, price: number): boolean {
    if (!Number.isInteger(id)) return false;
    if (!Number.isInteger(price)) return false;
    if (price < FLAT_RIDE_TICKET_PRICE_MIN || price > FLAT_RIDE_TICKET_PRICE_MAX) return false;
    const record = this.rideById.get(id);
    if (record === undefined) return false;
    record.ticketPrice = price;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Fixed-step tick
  // ---------------------------------------------------------------------------

  tick(dt: number): void {
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) return;

    for (const record of this.rides) {
      if (record.broken) continue;
      this.advancePhase(record, dt);
      this.enqueueArrived(record);
      this.startBoardingIfIdle(record);
      this.inviteGuests(record);
    }

    // Refresh scenery boosts after the per-ride loop.
    for (const record of this.rides) {
      this.refreshRatings(record);
    }
  }

  reset(): void {
    // Release every flat-ride-bound guest across all rides.
    const guests = this.guests;
    if (guests !== null) {
      const list = guests.getGuests().slice();
      for (const guest of list) {
        if ((guest.targetFlatRideId ?? null) === null) continue;
        if (!isFlatBoundState(guest.state)) continue;
        const record = this.rideById.get(guest.targetFlatRideId ?? -1) ?? null;
        const landing = this.landingForGuest(guest, record);
        guests.releaseFlatRideGuest(guest.id, guest.targetFlatRideId!, landing);
      }
    }

    for (const record of this.rides) {
      this.clearRecordQueues(record);
      this.map.releaseTiles('flat-ride', record.id);
    }
    this.rides.length = 0;
    this.rideViews.length = 0;
    this.rideById.clear();
    this.rideByTile.clear();
    this.nextRideId = 1;

    this.statBoardings = 0;
    this.statCompletedCycles = 0;
    this.statRidersCompleted = 0;
    this.statAbortedRiders = 0;
    this.statRevenue = 0;
    this.statLastCycleRiders = 0;
    this.statLastCycleDurationSeconds = 0;
  }

  // ---------------------------------------------------------------------------
  // Milestone 7 — snapshot save/load
  // ---------------------------------------------------------------------------

  /** Plain independent snapshot of durable rides, prices, next id and stats. */
  exportFlatRideSnapshot(): FlatRideManagerSnapshot {
    const s = this.statsView;
    return {
      flatRides: this.rides.map((record) => ({
        id: record.id,
        type: record.type,
        x: record.pos.x,
        z: record.pos.z,
        rotation: record.rotation,
        ticketPrice: record.ticketPrice,
      })),
      nextRideId: this.nextRideId,
      stats: {
        boardings: s.boardings,
        completedCycles: s.completedCycles,
        ridersCompleted: s.ridersCompleted,
        abortedRiders: s.abortedRiders,
        revenue: s.revenue,
        lastCycleRiders: s.lastCycleRiders,
        lastCycleDurationSeconds: s.lastCycleDurationSeconds,
      },
    };
  }

  /**
   * Validates against the current map and atomically replaces flat-ride state.
   * Exact ids/types/anchors/rotations/prices/footprints are restored idle,
   * stats and nextRideId restored, scenery boost/effective ratings recomputed.
   * Invalid input returns false with no mutation.
   */
  importFlatRideSnapshot(snapshot: FlatRideManagerSnapshot): boolean {
    const issue = validateFlatRideSnapshot(snapshot, makeLiveMapContext(this.map));
    if (issue !== null) return false;
    const snap = snapshot as FlatRideManagerSnapshot;

    this.reset();

    const sortedRides = snap.flatRides.slice().sort((a, b) => a.id - b.id);
    for (const ride of sortedRides) {
      const layout = FLAT_RIDE_LAYOUTS[ride.rotation];
      const footprint = layout.footprint.map((offset) =>
        freezePos({ x: ride.x + offset.x, z: ride.z + offset.z }),
      );
      if (!this.map.reserveTiles('flat-ride', ride.id, footprint)) return false;

      const entranceAccess = freezePos({
        x: ride.x + layout.entranceAccess.x,
        z: ride.z + layout.entranceAccess.z,
      });
      const exitAccess = freezePos({
        x: ride.x + layout.exitAccess.x,
        z: ride.z + layout.exitAccess.z,
      });
      const entrancePos = freezePos({
        x: ride.x + layout.entranceBooth.x,
        z: ride.z + layout.entranceBooth.z,
      });
      const exitPos = freezePos({
        x: ride.x + layout.exitBooth.x,
        z: ride.z + layout.exitBooth.z,
      });

      const base = FLAT_RIDE_BASE_RATINGS[ride.type];
      const ratings: FlatRideRatings = Object.freeze({
        excitement: base.excitement,
        intensity: base.intensity,
        nausea: base.nausea,
      });
      const sceneryBoost = this.map.getSceneryExcitementBoost(footprint);
      const effectiveRatings: FlatRideRatings = Object.freeze({
        excitement: round2(clamp(base.excitement + sceneryBoost, 0, 10)),
        intensity: base.intensity,
        nausea: base.nausea,
      });
      const entrance: RideBooth = Object.freeze({
        kind: 'entrance',
        pos: entrancePos,
        rotation: ride.rotation,
        accessTile: freezePos(entranceAccess),
      });
      const exit: RideBooth = Object.freeze({
        kind: 'exit',
        pos: exitPos,
        rotation: ride.rotation,
        accessTile: freezePos(exitAccess),
      });

      const record: RideRecord = {
        id: ride.id,
        type: ride.type,
        pos: freezePos({ x: ride.x, z: ride.z }),
        rotation: ride.rotation,
        footprint: Object.freeze(footprint),
        entrance,
        exit,
        entranceAccess: freezePos(entranceAccess),
        exitAccess: freezePos(exitAccess),
        capacity: FLAT_RIDE_CAPACITIES[ride.type],
        queueCapacity: FLAT_RIDE_QUEUE_CAPACITIES[ride.type],
        cycleSeconds: FLAT_RIDE_CYCLE_SECONDS[ride.type],
        boardingSeconds: FLAT_RIDE_BOARDING_SECONDS,
        ticketPrice: ride.ticketPrice,
        ratings,
        sceneryBoost,
        effectiveRatings,
        phase: 'idle',
        cycleTimer: 0,
        boardingTimer: 0,
        queue: [],
        boardingBatchId: null,
        boardingIds: [],
        ridingBatchId: null,
        ridingIds: [],
        nextBatchId: 1,
        boostRevision: this.map.revision,
        broken: false,
        view: undefined as unknown as FlatRideEntity,
      };
      record.view = createRideView(record);
      this.rides.push(record);
      this.rideViews.push(record.view);
      this.rideById.set(ride.id, record);
      for (const pos of footprint) {
        this.rideByTile.set(pos.z * this.map.width + pos.x, record);
      }
    }

    const finalRevision = this.map.revision;
    for (const record of this.rides) record.boostRevision = finalRevision;

    this.nextRideId = snap.nextRideId;
    const st = snap.stats;
    this.statBoardings = st.boardings;
    this.statCompletedCycles = st.completedCycles;
    this.statRidersCompleted = st.ridersCompleted;
    this.statAbortedRiders = st.abortedRiders;
    this.statRevenue = st.revenue;
    this.statLastCycleRiders = st.lastCycleRiders;
    this.statLastCycleDurationSeconds = st.lastCycleDurationSeconds;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Tick step 1 — phase timers
  // ---------------------------------------------------------------------------

  private advancePhase(record: RideRecord, dt: number): void {
    if (record.phase === 'boarding') {
      record.boardingTimer = Math.max(0, record.boardingTimer - dt);
      if (record.boardingTimer <= 0) {
        const guests = this.guests;
        const batchId = record.boardingBatchId;
        const staged = record.boardingIds.slice();
        const boarded: number[] = [];
        for (const guestId of staged) {
          const ok =
            guests !== null &&
            batchId !== null &&
            guests.boardFlatRideGuest(guestId, record.id, batchId);
          if (ok) {
            this.economy.earn(record.ticketPrice, 'ride-ticket', FLAT_RIDE_TICKET_LABEL);
            if (guests !== null) {
              const recorder = guests as unknown as Partial<InspectableGuestManager>;
              if (typeof recorder.recordGuestPayment === 'function') {
                recorder.recordGuestPayment(guestId, 'ride-ticket', record.ticketPrice);
              }
            }
            this.statBoardings += 1;
            this.statRevenue += record.ticketPrice;
            boarded.push(guestId);
          } else {
            if (guests !== null) {
              guests.releaseFlatRideGuest(guestId, record.id, record.exitAccess);
            }
            this.statAbortedRiders += 1;
          }
        }
        record.boardingIds.length = 0;
        record.boardingBatchId = null;
        record.boardingTimer = 0;
        record.ridingIds.length = 0;
        for (const guestId of boarded) record.ridingIds.push(guestId);
        record.ridingBatchId = batchId;
        record.phase = 'cycling';
        record.cycleTimer = record.cycleSeconds;
      }
      return;
    }

    if (record.phase === 'cycling') {
      record.cycleTimer -= dt;
      if (record.cycleTimer <= 0) {
        const guests = this.guests;
        const riding = record.ridingIds.slice();
        let completed = 0;
        if (guests !== null) {
          for (const guestId of riding) {
            if (
              guests.completeFlatRideGuest(
                guestId,
                record.id,
                record.exitAccess,
                record.effectiveRatings,
              )
            ) {
              completed += 1;
            }
          }
        }
        this.statCompletedCycles += 1;
        this.statRidersCompleted += completed;
        this.statLastCycleRiders = completed;
        this.statLastCycleDurationSeconds = record.cycleSeconds;
        record.ridingIds.length = 0;
        record.ridingBatchId = null;
        record.phase = 'idle';
        record.cycleTimer = 0;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Tick step 2 — enqueue arrived guests
  // ---------------------------------------------------------------------------

  private enqueueArrived(record: RideRecord): void {
    const guests = this.guests;
    if (guests === null) return;
    const list = guests.getGuests();
    for (const guest of list) {
      if (record.queue.length >= record.queueCapacity) break;
      if (guest.state !== 'to-ride') continue;
      if ((guest.targetFlatRideId ?? null) !== record.id) continue;
      if ((guest.targetRideId ?? null) !== null) continue;
      if (guest.tile.x !== record.entranceAccess.x || guest.tile.z !== record.entranceAccess.z) {
        continue;
      }
      const position = record.queue.length;
      if (guests.enqueueFlatRideGuest(guest.id, record.id, position)) {
        record.queue.push(guest.id);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Tick step 3 — start a boarding batch from the queue front
  // ---------------------------------------------------------------------------

  private startBoardingIfIdle(record: RideRecord): void {
    if (record.phase !== 'idle' || record.queue.length === 0) return;
    const batchId = record.nextBatchId;
    record.nextBatchId += 1;
    const maxTake = Math.min(record.capacity, record.queue.length);
    const staged: number[] = [];
    const guests = this.guests;
    let taken = 0;
    while (taken < maxTake && record.queue.length > 0) {
      taken += 1;
      const guestId = record.queue.shift()!;
      const slot = staged.length;
      const ok =
        guests !== null && guests.startBoardingFlatRideGuest(guestId, record.id, batchId, slot);
      if (ok) {
        staged.push(guestId);
      } else if (guests !== null) {
        guests.releaseFlatRideGuest(guestId, record.id, record.exitAccess);
      }
    }
    record.boardingIds.length = 0;
    for (const guestId of staged) record.boardingIds.push(guestId);
    record.boardingBatchId = batchId;
    record.boardingTimer = record.boardingSeconds;
    record.phase = 'boarding';
  }

  // ---------------------------------------------------------------------------
  // Tick step 4 — deterministic guest invitations
  // ---------------------------------------------------------------------------

  private inviteGuests(record: RideRecord): void {
    const guests = this.guests;
    if (guests === null) return;
    const list = guests.getGuests();
    let pending = record.queue.length;
    for (const guest of list) {
      if (guest.state === 'to-ride' && (guest.targetFlatRideId ?? null) === record.id) {
        pending += 1;
      }
    }
    if (pending >= record.queueCapacity) return;

    for (const guest of list) {
      if (pending >= record.queueCapacity) break;
      if (guest.state !== 'wandering') continue;
      if ((guest.targetRideId ?? null) !== null) continue;
      if ((guest.targetFlatRideId ?? null) !== null) continue;
      if ((guest.targetStallId ?? null) !== null) continue;
      if ((guest.ridesCompleted ?? 0) >= RIDE_MAX_RIDES_PER_GUEST) continue;
      if ((guest.rideAffinity ?? 'any') === 'coaster') continue;
      if (guests.sendGuestToFlatRide(guest.id, record.id, record.entranceAccess)) {
        pending += 1;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Internal — scenery boost, guest release and cleanup
  // ---------------------------------------------------------------------------

  private refreshRatings(record: RideRecord): void {
    const revision = this.map.revision;
    if (record.boostRevision === revision) return;
    const sceneryBoost = this.map.getSceneryExcitementBoost(record.footprint);
    record.sceneryBoost = sceneryBoost;
    record.effectiveRatings = Object.freeze({
      excitement: round2(clamp(record.ratings.excitement + sceneryBoost, 0, 10)),
      intensity: record.ratings.intensity,
      nausea: record.ratings.nausea,
    });
    record.boostRevision = revision;
  }

  private landingForGuest(
    guest: { readonly state: string; readonly tile: GridPos },
    record: RideRecord | null,
  ): GridPos {
    if (guest.state === 'riding') {
      return record !== null ? record.exitAccess : { x: guest.tile.x, z: guest.tile.z };
    }
    if (guest.state === 'in-queue' || guest.state === 'boarding') {
      return record !== null ? record.entranceAccess : { x: guest.tile.x, z: guest.tile.z };
    }
    if (this.map.isWalkable(guest.tile.x, guest.tile.z)) {
      return { x: guest.tile.x, z: guest.tile.z };
    }
    if (record !== null && this.map.isWalkable(record.entranceAccess.x, record.entranceAccess.z)) {
      return { x: record.entranceAccess.x, z: record.entranceAccess.z };
    }
    return { x: guest.tile.x, z: guest.tile.z };
  }

  private releaseBoundGuests(record: RideRecord, countAborted: boolean): void {
    const guests = this.guests;
    if (guests === null) return;
    const list = guests.getGuests().slice();
    for (const guest of list) {
      if ((guest.targetFlatRideId ?? null) !== record.id) continue;
      if ((guest.targetRideId ?? null) !== null) continue;
      if (!isFlatBoundState(guest.state)) continue;
      const wasRiding = guest.state === 'riding';
      const landing = this.landingForGuest(guest, record);
      if (guests.releaseFlatRideGuest(guest.id, record.id, landing)) {
        if (wasRiding && countAborted) this.statAbortedRiders += 1;
      }
    }
  }

  private clearRecordQueues(record: RideRecord): void {
    record.queue.length = 0;
    record.boardingIds.length = 0;
    record.boardingBatchId = null;
    record.ridingIds.length = 0;
    record.ridingBatchId = null;
    record.boardingTimer = 0;
    record.cycleTimer = 0;
    record.phase = 'idle';
  }

  private removeRecord(record: RideRecord): void {
    const idIndex = this.rides.indexOf(record);
    if (idIndex >= 0) this.rides.splice(idIndex, 1);
    const viewIndex = this.rideViews.indexOf(record.view);
    if (viewIndex >= 0) this.rideViews.splice(viewIndex, 1);
    this.rideById.delete(record.id);
    for (const pos of record.footprint) {
      this.rideByTile.delete(pos.z * this.map.width + pos.x);
    }
  }
}
