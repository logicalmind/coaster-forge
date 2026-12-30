/**
 * CoasterForge — Ride operations controller (Milestone 4, T4.1)
 * =============================================================================
 * Pure, headless implementation of the locked `CoasterOperations` contract
 * declared in `src/core/types.ts`.
 *
 * Owns:
 *  - ride lifecycle phase ('closed' | 'open' | 'stalled');
 *  - entrance/exit booth delegation to the `RideMap`;
 *  - the deterministic FIFO queue (max 12) and boarding batches (max 6);
 *  - exactly-one ticket fare per successfully boarded guest;
 *  - post-ride completion / needs settlement and stalled-train recovery;
 *  - `openEventId` / `openedRideId` event counters for the particles view;
 *  - cumulative operational statistics and safe guest release on close/reset.
 *
 * Exclusive ownership: this controller never owns map, economy, guest, builder
 * or physics state. It holds a one-way optional reference to a
 * `RideGuestManager` set through `bindGuests()`; the guest manager never points
 * back. `CoasterPhysics` keeps its M3 API and default `autoDispatch: true`; a
 * standalone M3 test run is untouched while `phase === 'closed'`.
 *
 * All timing is fixed-step and deterministic: no randomness, no wall-clock
 * time, stable iteration in guest-creation / queue / slot order.
 */
import {
  RIDE_BOARDING_CAPACITY,
  RIDE_BOARDING_SECONDS,
  RIDE_MAX_RIDES_PER_GUEST,
  RIDE_QUEUE_MAX,
  RIDE_STALL_RECOVERY_SECONDS,
  RIDE_TICKET_LABEL,
  RIDE_TICKET_PRICE,
  type BuildRotation,
  type Coaster,
  type CoasterOperationsSnapshot,
  type CoasterPhysics as CoasterPhysicsContract,
  type CoasterTrain,
  type EconomyManager as EconomyManagerContract,
  type GridPos,
  type InspectableGuestManager,
  type RideEntranceExit,
  type RideFacilityPosition,
  type RideGuestManager as RideGuestManagerContract,
  type RideMap as RideMapContract,
  type RidePhase,
  type RideStats,
  type SaveableCoasterOperations,
  type TrainStats,
} from '../types.ts';
import { validateOperationsSnapshot } from '../sim/SaveValidation.ts';

/** True for the M4 guest states owned by CoasterOperations. */
function isRideBoundState(state: string): boolean {
  return state === 'to-ride' || state === 'in-queue' || state === 'boarding' || state === 'riding';
}

/** Records an actual ride-ticket credit on a guest manager when it exposes M10 accounting. */
function recordGuestPayment(
  guests: RideGuestManagerContract | null,
  guestId: number,
  amount: number,
): void {
  if (guests === null) return;
  const recorder = guests as unknown as Partial<InspectableGuestManager>;
  if (typeof recorder.recordGuestPayment === 'function') {
    recorder.recordGuestPayment(guestId, 'ride-ticket', amount);
  }
}

/** Immutable snapshot of a `TrainStats` record. */
function snapshotTrainStats(stats: TrainStats): TrainStats {
  return Object.freeze({
    maxSpeed: stats.maxSpeed,
    maxDrop: stats.maxDrop,
    airtimeSeconds: stats.airtimeSeconds,
    maxLateralG: stats.maxLateralG,
  });
}

/**
 * Deterministic ride operations controller for a single closed coaster and its
 * entrance/exit booth pair. Construct with
 * `new CoasterOperations(map, economy, physics)`.
 */
export class CoasterOperations implements SaveableCoasterOperations {
  private readonly map: RideMapContract;
  private readonly economy: EconomyManagerContract;
  private readonly physics: CoasterPhysicsContract;

  /** Optional one-way guest manager reference set by `bindGuests()`. */
  private guests: RideGuestManagerContract | null = null;

  private phaseValue: RidePhase = 'closed';
  private openEventIdValue = 0;
  private openedRideIdValue: number | null = null;

  /** FIFO queue guest ids (front at index 0), capped at RIDE_QUEUE_MAX. */
  private readonly queueIds: number[] = [];

  /** Staging boarding batch guest ids in slot order (slot 0 = index 0). */
  private readonly boardingIds: number[] = [];
  private boardingBatchIdValue: number | null = null;
  private boardingRemaining = 0;

  /** Riding batch guest ids in slot order. */
  private readonly ridingIds: number[] = [];
  private ridingBatchIdValue: number | null = null;

  /** Next 1-based monotonic boarding batch id. */
  private nextBatchId = 1;

  private stallRecoverySeconds = 0;

  // Milestone 6 breakdown state (owned by this controller; metadata by StaffManager).
  private brokenDownValue = false;
  private resumeOpenValue = false;
  private brokenRideIdValue: number | null = null;

  // Cumulative statistics (only increase until reset()).
  private statBoardings = 0;
  private statCompletedRides = 0;
  private statRidersCompleted = 0;
  private statAbortedRiders = 0;
  private statRevenue = 0;
  private statStalledRuns = 0;
  private statLastRideRiders = 0;
  private statLastRideDurationSeconds = 0;
  private statLastRideStats: TrainStats | null = null;

  private readonly statsView: RideStats;

  constructor(
    map: RideMapContract,
    economy: EconomyManagerContract,
    physics: CoasterPhysicsContract,
  ) {
    this.map = map;
    this.economy = economy;
    this.physics = physics;

    const self = this;
    this.statsView = Object.freeze({
      get boardings(): number {
        return self.statBoardings;
      },
      get completedRides(): number {
        return self.statCompletedRides;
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
      get stalledRuns(): number {
        return self.statStalledRuns;
      },
      get lastRideRiders(): number {
        return self.statLastRideRiders;
      },
      get lastRideDurationSeconds(): number {
        return self.statLastRideDurationSeconds;
      },
      get lastRideStats(): TrainStats | null {
        return self.statLastRideStats;
      },
    });
  }

  // ---------------------------------------------------------------------------
  // RideInspectorView / RideParticleView reads
  // ---------------------------------------------------------------------------

  get openEventId(): number {
    return this.openEventIdValue;
  }

  get openedRideId(): number | null {
    return this.openedRideIdValue;
  }

  get phase(): RidePhase {
    return this.phaseValue;
  }

  /** True while the loaded coaster is disabled by a breakdown. */
  get brokenDown(): boolean {
    return this.brokenDownValue;
  }

  get rideId(): number | null {
    return this.physics.coaster?.id ?? null;
  }

  get entranceExit(): RideEntranceExit | null {
    const rideId = this.rideId;
    if (rideId === null) return null;
    return this.map.getRideEntranceExit(rideId);
  }

  get coaster(): Coaster | null {
    return this.physics.coaster;
  }

  get train(): CoasterTrain | null {
    return this.physics.train;
  }

  get ticketPrice(): number {
    return RIDE_TICKET_PRICE;
  }

  get queueCapacity(): number {
    return RIDE_QUEUE_MAX;
  }

  get queueLength(): number {
    return this.queueIds.length;
  }

  get queueGuestIds(): readonly number[] {
    return this.queueIds;
  }

  get boardingCapacity(): number {
    return RIDE_BOARDING_CAPACITY;
  }

  get boardingBatchId(): number | null {
    return this.boardingBatchIdValue;
  }

  get boardingCount(): number {
    return this.boardingIds.length;
  }

  get boardingGuestIds(): readonly number[] {
    return this.boardingIds;
  }

  get boardingRemainingSeconds(): number {
    return this.boardingRemaining;
  }

  get ridingBatchId(): number | null {
    return this.ridingBatchIdValue;
  }

  get ridingCount(): number {
    return this.ridingIds.length;
  }

  get ridingGuestIds(): readonly number[] {
    return this.ridingIds;
  }

  get stallRecoveryRemainingSeconds(): number {
    return this.stallRecoverySeconds;
  }

  get stats(): RideStats {
    return this.statsView;
  }

  /** World-space facility positions for all placed booth pairs (creation order). */
  getFacilityPositions(): readonly RideFacilityPosition[] {
    const result: RideFacilityPosition[] = [];
    for (const entity of this.map.getRideEntranceExits()) {
      const entrance = this.map.tileToWorld(entity.entrance.pos.x, entity.entrance.pos.z);
      const exit = this.map.tileToWorld(entity.exit.pos.x, entity.exit.pos.z);
      const entranceAccess = this.map.tileToWorld(
        entity.entranceAccess.x,
        entity.entranceAccess.z,
      );
      const exitAccess = this.map.tileToWorld(entity.exitAccess.x, entity.exitAccess.z);
      result.push(
        Object.freeze({
          rideId: entity.rideId,
          entranceExitId: entity.id,
          entrance: Object.freeze({ ...entrance }),
          exit: Object.freeze({ ...exit }),
          entranceAccess: Object.freeze({ ...entranceAccess }),
          exitAccess: Object.freeze({ ...exitAccess }),
          entranceRotation: entity.entrance.rotation,
          exitRotation: entity.exit.rotation,
        }),
      );
    }
    return result;
  }

  // ---------------------------------------------------------------------------
  // Binding, booth delegation, opening / closing / reset
  // ---------------------------------------------------------------------------

  bindGuests(guests: RideGuestManagerContract | null): boolean {
    if (this.phaseValue !== 'closed') return false;
    if (
      this.queueIds.length > 0 ||
      this.boardingIds.length > 0 ||
      this.ridingIds.length > 0 ||
      this.boardingBatchIdValue !== null ||
      this.ridingBatchIdValue !== null
    ) {
      return false;
    }
    if (guests !== null && typeof guests !== 'object') return false;
    this.guests = guests;
    return true;
  }

  canPlaceEntranceExit(
    entrancePos: GridPos,
    entranceRotation: BuildRotation,
    exitPos: GridPos,
    exitRotation: BuildRotation,
  ): boolean {
    if (this.brokenDownValue) return false;
    if (this.phaseValue !== 'closed') return false;
    const coaster = this.physics.coaster;
    if (coaster === null) return false;
    return this.map.canPlaceRideEntranceExit(
      coaster.id,
      entrancePos,
      entranceRotation,
      exitPos,
      exitRotation,
    );
  }

  placeEntranceExit(
    entrancePos: GridPos,
    entranceRotation: BuildRotation,
    exitPos: GridPos,
    exitRotation: BuildRotation,
  ): RideEntranceExit | null {
    if (this.brokenDownValue) return null;
    if (this.phaseValue !== 'closed') return null;
    const coaster = this.physics.coaster;
    if (coaster === null) return null;
    return this.map.placeRideEntranceExit(
      coaster.id,
      entrancePos,
      entranceRotation,
      exitPos,
      exitRotation,
    );
  }

  clearEntranceExit(): boolean {
    if (this.brokenDownValue) return false;
    if (this.phaseValue !== 'closed') return false;
    const coaster = this.physics.coaster;
    if (coaster === null) return false;
    return this.map.clearRideEntranceExit(coaster.id);
  }

  canOpen(): boolean {
    if (this.brokenDownValue) return false;
    if (this.phaseValue !== 'closed') return false;
    const coaster = this.physics.coaster;
    if (coaster === null) return false;
    return this.map.getRideEntranceExit(coaster.id) !== null;
  }

  open(): boolean {
    if (!this.canOpen()) return false;
    const coaster = this.physics.coaster!;
    this.phaseValue = 'open';
    this.openEventIdValue += 1;
    this.openedRideIdValue = coaster.id;
    this.clearQueueAndBatches();
    this.stallRecoverySeconds = 0;
    this.physics.reset();
    return true;
  }

  close(): boolean {
    if (this.brokenDownValue) return false;
    if (this.phaseValue === 'closed') return false;
    const activeRideId = this.openedRideIdValue ?? this.physics.coaster?.id ?? null;
    if (activeRideId !== null) {
      this.releaseBoundGuestsForRide(activeRideId, true);
    }
    this.clearQueueAndBatches();
    this.stallRecoverySeconds = 0;
    this.physics.reset();
    this.phaseValue = 'closed';
    return true;
  }

  // ---------------------------------------------------------------------------
  // Milestone 6 — breakdown mode (safe release / auto-resume)
  // ---------------------------------------------------------------------------

  setBroken(broken: boolean): boolean {
    if (typeof broken !== 'boolean') return false;
    if (broken) {
      if (this.brokenDownValue) return false;
      const coaster = this.physics.coaster;
      if (coaster === null) return false;
      const rideId = coaster.id;
      this.resumeOpenValue = this.phaseValue === 'open' || this.phaseValue === 'stalled';
      this.releaseBoundGuestsForRide(rideId, true);
      this.clearQueueAndBatches();
      this.stallRecoverySeconds = 0;
      this.physics.reset();
      this.phaseValue = 'closed';
      this.brokenDownValue = true;
      this.brokenRideIdValue = rideId;
      return true;
    }

    if (!this.brokenDownValue) return false;
    const shouldResume = this.resumeOpenValue;
    this.brokenDownValue = false;
    this.resumeOpenValue = false;
    this.brokenRideIdValue = null;
    if (shouldResume) {
      // Train stays idle at station; no openEventId bump / confetti.
      this.phaseValue = 'open';
    } else {
      this.phaseValue = 'closed';
    }
    return true;
  }

  reset(): void {
    this.releaseAnyBoundGuests();
    this.clearQueueAndBatches();
    this.stallRecoverySeconds = 0;
    if (this.physics.coaster !== null) this.physics.reset();
    this.phaseValue = 'closed';
    this.openEventIdValue = 0;
    this.openedRideIdValue = null;
    this.nextBatchId = 1;
    this.statBoardings = 0;
    this.statCompletedRides = 0;
    this.statRidersCompleted = 0;
    this.statAbortedRiders = 0;
    this.statRevenue = 0;
    this.statStalledRuns = 0;
    this.statLastRideRiders = 0;
    this.statLastRideDurationSeconds = 0;
    this.statLastRideStats = null;
    this.brokenDownValue = false;
    this.resumeOpenValue = false;
    this.brokenRideIdValue = null;
  }

  // ---------------------------------------------------------------------------
  // Milestone 7 — snapshot save/load
  // ---------------------------------------------------------------------------

  /** Plain independent snapshot of durable cumulative stats only. */
  exportOperationsSnapshot(): CoasterOperationsSnapshot {
    const s = this.statsView;
    const last = s.lastRideStats;
    return {
      stats: {
        boardings: s.boardings,
        completedRides: s.completedRides,
        ridersCompleted: s.ridersCompleted,
        abortedRiders: s.abortedRiders,
        revenue: s.revenue,
        stalledRuns: s.stalledRuns,
        lastRideRiders: s.lastRideRiders,
        lastRideDurationSeconds: s.lastRideDurationSeconds,
        lastRideStats:
          last === null
            ? null
            : {
                maxSpeed: last.maxSpeed,
                maxDrop: last.maxDrop,
                airtimeSeconds: last.airtimeSeconds,
                maxLateralG: last.maxLateralG,
              },
      },
    };
  }

  /**
   * Validates stats, resets live operations (closed/idle, empty queues, parked
   * train, event counters zeroed, batch id 1, broken flag clear), then restores
   * exact cumulative stats. Invalid input returns false with no mutation.
   */
  importOperationsSnapshot(snapshot: CoasterOperationsSnapshot): boolean {
    const issue = validateOperationsSnapshot(snapshot);
    if (issue !== null) return false;
    const snap = snapshot as CoasterOperationsSnapshot;

    this.reset();
    const s = snap.stats;
    this.statBoardings = s.boardings;
    this.statCompletedRides = s.completedRides;
    this.statRidersCompleted = s.ridersCompleted;
    this.statAbortedRiders = s.abortedRiders;
    this.statRevenue = s.revenue;
    this.statStalledRuns = s.stalledRuns;
    this.statLastRideRiders = s.lastRideRiders;
    this.statLastRideDurationSeconds = s.lastRideDurationSeconds;
    this.statLastRideStats =
      s.lastRideStats === null
        ? null
        : Object.freeze({
            maxSpeed: s.lastRideStats.maxSpeed,
            maxDrop: s.lastRideStats.maxDrop,
            airtimeSeconds: s.lastRideStats.airtimeSeconds,
            maxLateralG: s.lastRideStats.maxLateralG,
          });
    return true;
  }

  // ---------------------------------------------------------------------------
  // Fixed-step tick
  // ---------------------------------------------------------------------------

  tick(dt: number): void {
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) return;

    // Milestone 6: while broken, perform no operations; clear flags on
    // coaster identity change/null.
    if (this.brokenDownValue) {
      const coaster = this.physics.coaster;
      if (coaster === null || coaster.id !== this.brokenRideIdValue) {
        this.brokenDownValue = false;
        this.resumeOpenValue = false;
        this.brokenRideIdValue = null;
        this.phaseValue = 'closed';
      }
      return;
    }

    // 1. Sync coaster identity: a null or changed coaster forces a close.
    if (this.phaseValue !== 'closed') {
      const coaster = this.physics.coaster;
      if (coaster === null || coaster.id !== this.openedRideIdValue) {
        this.close();
      }
    }

    // 2. Settle an active riding group from the previous physics tick.
    if (this.phaseValue === 'open' && this.ridingBatchIdValue !== null) {
      this.settleRidingGroup();
    }

    // 3. Stalled-phase recovery countdown.
    if (this.phaseValue === 'stalled') {
      this.stallRecoverySeconds -= dt;
      if (this.stallRecoverySeconds <= 0) {
        this.stallRecoverySeconds = 0;
        this.phaseValue = 'open';
      }
    }

    // 4. Open-phase operations (also runs on the tick recovery completes).
    if (this.phaseValue === 'open') {
      this.runOpenTick(dt);
    }
  }

  // ---------------------------------------------------------------------------
  // Internal — riding settlement / stall recovery
  // ---------------------------------------------------------------------------

  private settleRidingGroup(): void {
    const train = this.physics.train;
    const rideId = this.openedRideIdValue;
    if (rideId === null) return;
    const coaster = this.physics.coaster;
    const pair = this.map.getRideEntranceExit(rideId);
    const exitLanding = pair !== null ? pair.exitAccess : this.map.getEntrance();

    const trainState: string = train !== null ? train.state : 'missing';
    if (trainState === 'running') return;

    if (trainState === 'completed' && coaster !== null && coaster.id === rideId) {
      const guests = this.guests;
      let completed = 0;
      if (guests !== null) {
        for (const guestId of this.ridingIds) {
          if (guests.completeRideGuest(guestId, rideId, exitLanding, coaster.ratings)) {
            completed += 1;
          }
        }
      }
      this.statCompletedRides += 1;
      this.statRidersCompleted += completed;
      this.statLastRideRiders = completed;
      this.statLastRideDurationSeconds = train!.elapsedSeconds;
      this.statLastRideStats = snapshotTrainStats(train!.stats);
      this.clearRidingGroup();
      this.physics.reset();
      return;
    }

    // 'stalled', missing, or unexpectedly 'idle' train while a riding group
    // exists: abort the riders, reset the train and enter recovery.
    const isActualStall = trainState === 'stalled';
    const aborted = this.releaseRidingGuests(rideId, exitLanding);
    if (isActualStall) this.statStalledRuns += 1;
    this.statAbortedRiders += aborted;
    this.clearRidingGroup();
    this.physics.reset();
    this.phaseValue = 'stalled';
    this.stallRecoverySeconds = RIDE_STALL_RECOVERY_SECONDS;
  }

  private releaseRidingGuests(rideId: number, exitLanding: GridPos): number {
    const guests = this.guests;
    if (guests === null) return 0;
    let released = 0;
    for (const guestId of this.ridingIds) {
      if (guests.releaseRideGuest(guestId, rideId, exitLanding)) released += 1;
    }
    return released;
  }

  // ---------------------------------------------------------------------------
  // Internal — open-phase step order (a: dispatch, b: enqueue, c: board, d: invite)
  // ---------------------------------------------------------------------------

  private runOpenTick(dt: number): void {
    const rideId = this.openedRideIdValue;
    if (rideId === null) return;
    const pair = this.map.getRideEntranceExit(rideId);
    const entranceAccess = pair !== null ? pair.entranceAccess : null;
    const exitLanding = pair !== null ? pair.exitAccess : this.map.getEntrance();
    const guests = this.guests;

    // a. Dispatch a staging boarding batch when the train is not running.
    if (this.boardingBatchIdValue !== null && !this.physics.running) {
      this.boardingRemaining = Math.max(0, this.boardingRemaining - dt);
      if (this.boardingRemaining <= 0) {
        this.boardingRemaining = 0;
        if (this.physics.dispatch()) {
          const batchId = this.boardingBatchIdValue;
          const staged = this.boardingIds.slice();
          const boarded: number[] = [];
          for (const guestId of staged) {
            const boardedOk =
              guests !== null && guests.boardRideGuest(guestId, rideId, batchId);
            if (boardedOk) {
              this.economy.earn(RIDE_TICKET_PRICE, 'ride-ticket', RIDE_TICKET_LABEL);
              recordGuestPayment(guests, guestId, RIDE_TICKET_PRICE);
              this.statBoardings += 1;
              this.statRevenue += RIDE_TICKET_PRICE;
              boarded.push(guestId);
            } else if (guests !== null) {
              // Rejected boarder: excluded, released without a fare.
              guests.releaseRideGuest(guestId, rideId, exitLanding);
            }
          }
          this.clearBoardingGroup();
          if (boarded.length > 0) {
            this.ridingIds.length = 0;
            for (const id of boarded) this.ridingIds.push(id);
            this.ridingBatchIdValue = batchId;
          }
        }
      }
    }

    // b. Enqueue arrived 'to-ride' guests in creation/array order (FIFO tail).
    if (guests !== null && entranceAccess !== null) {
      const list = guests.getGuests();
      for (const guest of list) {
        if (this.queueIds.length >= RIDE_QUEUE_MAX) break;
        if (guest.state !== 'to-ride') continue;
        if ((guest.targetRideId ?? null) !== rideId) continue;
        if (guests.enqueueRideGuest(guest.id, rideId, this.queueIds.length)) {
          this.queueIds.push(guest.id);
        }
      }
    }

    // c. Start a new boarding batch from the queue front (FIFO, up to 6).
    if (
      this.boardingBatchIdValue === null &&
      this.ridingBatchIdValue === null &&
      !this.physics.running &&
      this.queueIds.length > 0
    ) {
      const batchId = this.nextBatchId;
      const staged: number[] = [];
      while (staged.length < RIDE_BOARDING_CAPACITY && this.queueIds.length > 0) {
        const guestId = this.queueIds.shift()!;
        const slot = staged.length;
        const ok = guests !== null && guests.startBoardingGuest(guestId, rideId, batchId, slot);
        if (ok) staged.push(guestId);
      }
      if (staged.length > 0) {
        this.nextBatchId += 1;
        this.boardingBatchIdValue = batchId;
        this.boardingIds.length = 0;
        for (const id of staged) this.boardingIds.push(id);
        this.boardingRemaining = RIDE_BOARDING_SECONDS;
      }
    }

    // d. Invite eligible wandering guests while pending (to-ride + queue) < 12.
    if (guests !== null && entranceAccess !== null) {
      const list = guests.getGuests();
      let pending = this.queueIds.length;
      for (const guest of list) {
        if (guest.state === 'to-ride' && (guest.targetRideId ?? null) === rideId) pending += 1;
      }
      if (pending < RIDE_QUEUE_MAX) {
        for (const guest of list) {
          if (pending >= RIDE_QUEUE_MAX) break;
          if (guest.state !== 'wandering') continue;
          if ((guest.targetRideId ?? null) !== null) continue;
          if ((guest.ridesCompleted ?? 0) >= RIDE_MAX_RIDES_PER_GUEST) continue;
          if (guests.sendGuestToRide(guest.id, rideId, entranceAccess)) {
            pending += 1;
          }
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Internal — state clearing and safe guest release
  // ---------------------------------------------------------------------------

  private clearBoardingGroup(): void {
    this.boardingIds.length = 0;
    this.boardingBatchIdValue = null;
    this.boardingRemaining = 0;
  }

  private clearRidingGroup(): void {
    this.ridingIds.length = 0;
    this.ridingBatchIdValue = null;
  }

  private clearQueueAndBatches(): void {
    this.queueIds.length = 0;
    this.clearBoardingGroup();
    this.clearRidingGroup();
  }

  /** Releases every ride-bound guest for `rideId` in stable guest order. */
  private releaseBoundGuestsForRide(rideId: number, countAborted: boolean): void {
    const guests = this.guests;
    if (guests === null) return;
    const pair = this.map.getRideEntranceExit(rideId);
    const list = guests.getGuests();
    for (const guest of list) {
      if ((guest.targetRideId ?? null) !== rideId) continue;
      if (!isRideBoundState(guest.state)) continue;
      const wasRiding = guest.state === 'riding';
      const landing = this.landingForState(guest.state, guest.tile, pair);
      if (guests.releaseRideGuest(guest.id, rideId, landing) && wasRiding && countAborted) {
        this.statAbortedRiders += 1;
      }
    }
  }

  /** Releases every ride-bound guest regardless of ride id (used by reset). */
  private releaseAnyBoundGuests(): void {
    const guests = this.guests;
    if (guests === null) return;
    const list = guests.getGuests().slice();
    for (const guest of list) {
      if (!isRideBoundState(guest.state)) continue;
      const rideId = guest.targetRideId ?? null;
      if (rideId === null) continue;
      const pair = this.map.getRideEntranceExit(rideId);
      const landing = this.landingForState(guest.state, guest.tile, pair);
      guests.releaseRideGuest(guest.id, rideId, landing);
    }
  }

  private landingForState(
    state: string,
    guestTile: GridPos,
    pair: RideEntranceExit | null,
  ): GridPos {
    switch (state) {
      case 'to-ride':
        return { x: guestTile.x, z: guestTile.z };
      case 'in-queue':
      case 'boarding':
        return pair !== null ? pair.entranceAccess : { x: guestTile.x, z: guestTile.z };
      case 'riding':
        return pair !== null ? pair.exitAccess : { x: guestTile.x, z: guestTile.z };
      default:
        return { x: guestTile.x, z: guestTile.z };
    }
  }
}
