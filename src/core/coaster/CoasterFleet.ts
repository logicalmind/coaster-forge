/**
 * CoasterForge — Multi-coaster fleet manager
 * =============================================================================
 * Pure, headless coordinator for multiple independent roller coasters sharing
 * one park map, economy and guest manager. Each `CoasterFleetUnit` owns its
 * own `CoasterBuilder`, `CoasterPhysics` and `CoasterOperations`, while global
 * coaster ids stay unique across the whole fleet.
 *
 * One-way references only: the fleet references the shared map/economy/guests
 * and its units; none of those reference the fleet. No `three`, DOM, render/ui
 * or wall-clock/random dependencies. Determinism is preserved: units are in
 * creation order and `tickOperations` rotates its starting unit round-robin.
 */
import {
  GRID_SIZE,
  type Coaster,
  type CoasterBuilderSnapshot,
  type CoasterFleetSnapshot,
  type CoasterFleetUnit,
  type CoasterFleetUnitSnapshot,
  type EconomyManager as EconomyManagerContract,
  type RideGuestManager as RideGuestManagerContract,
  type RideMap,
  type SaveableCoasterFleet,
} from '../types.ts';
import {
  hasExactKeys,
  isPlainRecord,
  makeLiveMapContext,
  validateBuilderSnapshot,
  validateOperationsSnapshot,
} from '../sim/SaveValidation.ts';
import { CoasterBuilder } from './CoasterBuilder.ts';
import { CoasterOperations } from './CoasterOperations.ts';
import { CoasterPhysics } from './CoasterPhysics.ts';

const FLEET_SNAPSHOT_KEYS = ['units', 'activeUnitId', 'nextUnitId'] as const;
const FLEET_UNIT_KEYS = ['unitId', 'builder', 'operations'] as const;

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function labelFor(unitId: number): string {
  return `Coaster ${unitId}`;
}

interface EventTracker {
  count: number;
  openedRideId: number | null;
  seq: number;
}

/**
 * Local concrete fleet unit: the locked `CoasterFleetUnit` contract types its
 * builder as `SaveableCoasterBuilder`, while the live fleet always stores the
 * concrete `CoasterBuilder` so manual rideability APIs remain available to
 * internal and app consumers without editing the locked shared contract.
 */
export interface ManagedCoasterFleetUnit extends CoasterFleetUnit {
  readonly builder: CoasterBuilder;
}

/**
 * Multi-coaster fleet implementing `SaveableCoasterFleet`.
 * Construct with `new CoasterFleet(map, economy, guests?)`.
 */
export class CoasterFleet implements SaveableCoasterFleet {
  private readonly map: RideMap;
  private readonly economy: EconomyManagerContract;
  private guests: RideGuestManagerContract | null;

  private readonly units: ManagedCoasterFleetUnit[] = [];
  private activeUnitId = 1;
  private nextUnitId = 2;
  private nextCoasterId = 1;

  /** Round-robin starting index for `tickOperations`. */
  private tickCursor = 0;

  /** Per-unit observed open-event counters for aggregate opened-ride tracking. */
  private readonly eventTrackers = new Map<CoasterFleetUnit, EventTracker>();
  private eventSeq = 0;

  constructor(
    map: RideMap,
    economy: EconomyManagerContract,
    guests?: RideGuestManagerContract | null,
  ) {
    this.map = map;
    this.economy = economy;
    this.guests =
      guests !== undefined && guests !== null && typeof guests === 'object' ? guests : null;

    const unit = this.createUnit(1);
    this.units.push(unit);
    this.activeUnitId = unit.unitId;
    this.nextUnitId = 2;
    this.nextCoasterId = 1;
  }

  // ---------------------------------------------------------------------------
  // Unit management
  // ---------------------------------------------------------------------------

  getUnits(): readonly ManagedCoasterFleetUnit[] {
    return this.units;
  }

  getActiveUnit(): ManagedCoasterFleetUnit {
    return this.findUnitById(this.activeUnitId) ?? this.units[0];
  }

  getActiveUnitId(): number {
    return this.activeUnitId;
  }

  selectUnit(unitId: number): boolean {
    if (!isPositiveInt(unitId)) return false;
    const unit = this.findUnitById(unitId);
    if (unit === null) return false;
    this.activeUnitId = unit.unitId;
    return true;
  }

  newDraft(): ManagedCoasterFleetUnit {
    const active = this.getActiveUnit();
    if (this.isEmptyDraft(active)) {
      this.refreshNextCoasterIdFromUnits();
      active.builder.setNextCoasterId(this.nextCoasterId);
      return active;
    }

    for (const unit of this.units) {
      if (this.isEmptyDraft(unit)) {
        this.activeUnitId = unit.unitId;
        this.refreshNextCoasterIdFromUnits();
        unit.builder.setNextCoasterId(this.nextCoasterId);
        return unit;
      }
    }

    this.refreshNextCoasterIdFromUnits();
    const unitId = this.nextUnitId++;
    const unit = this.createUnit(unitId);
    this.units.push(unit);
    this.activeUnitId = unitId;
    return unit;
  }

  clearActive(): boolean {
    const unit = this.getActiveUnit();
    const rideIds = this.unitRideIds(unit);
    const hasBooths = rideIds.some((id) => this.map.getRideEntranceExit(id) !== null);
    const hasNodes = unit.builder.getNodes().length > 0;
    const hasCoaster = unit.builder.isClosed() || unit.physics.coaster !== null;
    const hasActivity = unit.operations.phase !== 'closed' || unit.operations.brokenDown;
    if (!hasNodes && !hasCoaster && !hasBooths && !hasActivity) return false;

    unit.operations.reset();
    for (const id of rideIds) {
      if (this.map.getRideEntranceExit(id) !== null) {
        this.map.clearRideEntranceExit(id);
      }
    }
    unit.builder.clear();
    unit.physics.setCoaster(null);
    this.syncUnitEvent(unit);
    return true;
  }

  resetAll(): void {
    for (const unit of this.units) {
      unit.operations.reset();
    }
    const boothRideIds: number[] = [];
    for (const pair of this.map.getRideEntranceExits()) {
      if (!boothRideIds.includes(pair.rideId)) boothRideIds.push(pair.rideId);
    }
    for (const rideId of boothRideIds) {
      this.map.clearRideEntranceExit(rideId);
    }
    for (const unit of this.units) {
      unit.builder.clear();
      unit.physics.setCoaster(null);
    }

    this.units.length = 0;
    this.eventTrackers.clear();
    this.eventSeq = 0;
    this.tickCursor = 0;
    this.activeUnitId = 1;
    this.nextUnitId = 2;
    this.nextCoasterId = 1;

    const fresh = this.createUnit(1);
    this.units.push(fresh);
  }

  bindGuests(guests: RideGuestManagerContract | null): boolean {
    if (guests !== null && typeof guests !== 'object') return false;
    for (const unit of this.units) {
      if (!this.canBindGuests(unit.operations)) return false;
    }
    for (const unit of this.units) {
      unit.operations.bindGuests(guests);
    }
    this.guests = guests;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Fixed-step ticks & placement id coordination
  // ---------------------------------------------------------------------------

  tickOperations(dt: number): void {
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) return;
    const count = this.units.length;
    if (count === 0) return;
    const start = this.tickCursor % count;
    for (let offset = 0; offset < count; offset++) {
      const unit = this.units[(start + offset) % count];
      unit.operations.tick(dt);
      this.syncUnitEvent(unit);
    }
    this.tickCursor = (start + 1) % count;
  }

  tickPhysics(dt: number): void {
    for (const unit of this.units) {
      unit.physics.tick(dt);
    }
  }

  beforePlacement(unit?: CoasterFleetUnit): void {
    let target = this.getActiveUnit();
    if (unit !== undefined) {
      for (const candidate of this.units) {
        if (candidate === unit) {
          target = candidate;
          break;
        }
      }
    }
    this.refreshNextCoasterIdFromUnits();
    target.builder.setNextCoasterId(this.nextCoasterId);
  }

  afterPlacement(): void {
    this.refreshNextCoasterIdFromUnits();
  }

  getNextCoasterId(): number {
    return this.nextCoasterId;
  }

  // ---------------------------------------------------------------------------
  // Lookups & aggregate views
  // ---------------------------------------------------------------------------

  findUnitByRideId(rideId: number): ManagedCoasterFleetUnit | null {
    if (!isPositiveInt(rideId)) return null;
    for (const unit of this.units) {
      if (unit.builder.getCoaster()?.id === rideId) return unit;
    }
    return null;
  }

  findUnitByTile(x: number, z: number): ManagedCoasterFleetUnit | null {
    if (!Number.isInteger(x) || !Number.isInteger(z)) return null;

    // 1. Booths (prioritize closed/loaded coasters).
    for (const unit of this.units) {
      for (const rideId of this.unitRideIds(unit)) {
        const pair = this.map.getRideEntranceExit(rideId);
        if (pair === null) continue;
        if (
          (pair.entrance.pos.x === x && pair.entrance.pos.z === z) ||
          (pair.exit.pos.x === x && pair.exit.pos.z === z)
        ) {
          return unit;
        }
      }
    }

    // 2. Closed coaster track nodes.
    for (const unit of this.units) {
      if (!unit.builder.isClosed()) continue;
      for (const node of unit.builder.getNodes()) {
        if (node.x === x && node.z === z) return unit;
      }
    }

    // 3. Any open chain track nodes.
    for (const unit of this.units) {
      for (const node of unit.builder.getNodes()) {
        if (node.x === x && node.z === z) return unit;
      }
    }

    return null;
  }

  getOpenEventId(): number {
    let total = 0;
    for (const unit of this.units) total += unit.operations.openEventId;
    return total;
  }

  getOpenedRideId(): number | null {
    this.syncAllEvents();
    let best: EventTracker | null = null;
    for (const unit of this.units) {
      const tracker = this.eventTrackers.get(unit);
      if (tracker === undefined || tracker.count <= 0) continue;
      if (best === null || tracker.seq > best.seq) best = tracker;
    }
    return best === null ? null : best.openedRideId;
  }

  getRiderStatsTotals(): {
    ridersCompleted: number;
    completedRides: number;
    revenue: number;
  } {
    let ridersCompleted = 0;
    let completedRides = 0;
    let revenue = 0;
    for (const unit of this.units) {
      const stats = unit.operations.stats;
      ridersCompleted += stats.ridersCompleted;
      completedRides += stats.completedRides;
      revenue += stats.revenue;
    }
    return { ridersCompleted, completedRides, revenue };
  }

  getClosedCoasters(): readonly Coaster[] {
    const result: Coaster[] = [];
    for (const unit of this.units) {
      const coaster = unit.builder.getCoaster() ?? unit.physics.coaster;
      if (coaster === null) continue;
      if (result.some((existing) => existing.id === coaster.id)) continue;
      result.push(coaster);
    }
    return result;
  }

  // ---------------------------------------------------------------------------
  // Snapshot save/load
  // ---------------------------------------------------------------------------

  exportCoasterFleetSnapshot(): CoasterFleetSnapshot {
    const units: CoasterFleetUnitSnapshot[] = this.units.map((unit) => ({
      unitId: unit.unitId,
      builder: unit.builder.exportCoasterSnapshot(),
      operations: unit.operations.exportOperationsSnapshot(),
    }));
    return {
      units,
      activeUnitId: this.activeUnitId,
      nextUnitId: this.nextUnitId,
    };
  }

  importCoasterFleetSnapshot(snapshot: CoasterFleetSnapshot): boolean {
    if (!this.validateFleetSnapshot(snapshot)) return false;
    const snap = snapshot as CoasterFleetSnapshot;

    // Safely release the previous fleet without touching freshly imported map
    // booths (assumed already restored by world.importWorldSnapshot).
    for (const old of this.units) {
      old.operations.reset();
      old.builder.clear();
      old.physics.setCoaster(null);
    }
    this.units.length = 0;
    this.eventTrackers.clear();
    this.eventSeq = 0;
    this.tickCursor = 0;

    const created: Array<{
      builder: CoasterBuilder;
      physics: CoasterPhysics;
      operations: CoasterOperations;
    }> = [];

    for (const unitSnap of snap.units) {
      const builder = new CoasterBuilder(this.map);
      const physics = new CoasterPhysics();
      const operations = new CoasterOperations(this.map, this.economy, physics);
      created.push({ builder, physics, operations });

      if (!builder.importCoasterSnapshot(unitSnap.builder)) {
        this.cleanupFailedImport(created);
        return false;
      }
      const coaster = builder.getCoaster();
      if (coaster !== null) {
        physics.setCoaster(coaster);
        physics.reset();
      } else {
        physics.setCoaster(null);
      }
      if (!operations.importOperationsSnapshot(unitSnap.operations)) {
        this.cleanupFailedImport(created);
        return false;
      }
      if (!operations.bindGuests(this.guests)) {
        this.cleanupFailedImport(created);
        return false;
      }
    }

    const newUnits: ManagedCoasterFleetUnit[] = [];
    for (let i = 0; i < snap.units.length; i++) {
      const unitSnap = snap.units[i];
      const resource = created[i];
      const unit: ManagedCoasterFleetUnit = Object.freeze({
        unitId: unitSnap.unitId,
        label: labelFor(unitSnap.unitId),
        builder: resource.builder,
        physics: resource.physics,
        operations: resource.operations,
      });
      newUnits.push(unit);
    }

    for (const unit of newUnits) {
      this.units.push(unit);
      this.eventTrackers.set(unit, {
        count: unit.operations.openEventId,
        openedRideId: unit.operations.openedRideId,
        seq: 0,
      });
    }
    this.activeUnitId = snap.activeUnitId;
    this.nextUnitId = snap.nextUnitId;
    this.nextCoasterId = 1;
    for (const unit of newUnits) {
      const closed = unit.builder.getCoaster();
      if (closed !== null && closed.id + 1 > this.nextCoasterId) {
        this.nextCoasterId = closed.id + 1;
      }
      const builderSnap = unit.builder.exportCoasterSnapshot();
      if (builderSnap.coasterId !== null && builderSnap.coasterId + 1 > this.nextCoasterId) {
        this.nextCoasterId = builderSnap.coasterId + 1;
      }
      if (builderSnap.nextCoasterId > this.nextCoasterId) {
        this.nextCoasterId = builderSnap.nextCoasterId;
      }
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private findUnitById(unitId: number): ManagedCoasterFleetUnit | null {
    for (const unit of this.units) {
      if (unit.unitId === unitId) return unit;
    }
    return null;
  }

  private isEmptyDraft(unit: CoasterFleetUnit): boolean {
    return unit.builder.getNodes().length === 0 && !unit.builder.isClosed();
  }

  private createUnit(unitId: number): ManagedCoasterFleetUnit {
    const builder = new CoasterBuilder(this.map);
    builder.setNextCoasterId(this.nextCoasterId);
    const physics = new CoasterPhysics();
    const operations = new CoasterOperations(this.map, this.economy, physics);
    if (this.guests !== null) operations.bindGuests(this.guests);

    const unit: ManagedCoasterFleetUnit = Object.freeze({
      unitId,
      label: labelFor(unitId),
      builder,
      physics,
      operations,
    });
    this.eventTrackers.set(unit, {
      count: operations.openEventId,
      openedRideId: operations.openedRideId,
      seq: 0,
    });
    return unit;
  }

  private canBindGuests(ops: CoasterFleetUnit['operations']): boolean {
    return (
      ops.phase === 'closed' &&
      ops.queueLength === 0 &&
      ops.boardingCount === 0 &&
      ops.ridingCount === 0 &&
      ops.boardingBatchId === null &&
      ops.ridingBatchId === null
    );
  }

  private unitRideIds(unit: CoasterFleetUnit): number[] {
    const ids: number[] = [];
    const add = (id: number | null | undefined): void => {
      if (typeof id === 'number' && Number.isInteger(id) && id > 0 && !ids.includes(id)) {
        ids.push(id);
      }
    };
    add(unit.builder.getCoaster()?.id);
    add(unit.physics.coaster?.id);
    add(unit.operations.rideId);
    add(unit.operations.openedRideId);
    return ids;
  }

  private refreshNextCoasterIdFromUnits(): void {
    let max = this.nextCoasterId;
    for (const unit of this.units) {
      const closed = unit.builder.getCoaster();
      if (closed !== null && closed.id + 1 > max) max = closed.id + 1;
      const snap = unit.builder.exportCoasterSnapshot();
      if (snap.coasterId !== null && snap.coasterId + 1 > max) max = snap.coasterId + 1;
      if (snap.nextCoasterId > max) max = snap.nextCoasterId;
    }
    this.nextCoasterId = max >= 1 ? max : 1;
  }

  private syncUnitEvent(unit: CoasterFleetUnit): void {
    const ops = unit.operations;
    const current = ops.openEventId;
    const tracker = this.eventTrackers.get(unit);
    if (tracker === undefined) {
      this.eventTrackers.set(unit, {
        count: current,
        openedRideId: ops.openedRideId,
        seq: current > 0 ? ++this.eventSeq : 0,
      });
      return;
    }
    if (current > tracker.count) {
      tracker.count = current;
      tracker.openedRideId = ops.openedRideId;
      tracker.seq = ++this.eventSeq;
    } else if (current < tracker.count) {
      tracker.count = current;
      tracker.openedRideId = ops.openedRideId;
      tracker.seq = current > 0 ? ++this.eventSeq : 0;
    } else {
      tracker.openedRideId = ops.openedRideId;
    }
  }

  private syncAllEvents(): void {
    for (const unit of this.units) this.syncUnitEvent(unit);
  }

  private validateFleetSnapshot(snapshot: unknown): boolean {
    if (!isPlainRecord(snapshot)) return false;
    if (!hasExactKeys(snapshot, FLEET_SNAPSHOT_KEYS)) return false;
    if (!Array.isArray(snapshot.units) || snapshot.units.length === 0) return false;
    if (!isPositiveInt(snapshot.activeUnitId)) return false;
    if (!isPositiveInt(snapshot.nextUnitId)) return false;

    const context = makeLiveMapContext(this.map);
    const unitIds = new Set<number>();
    const coasterIds = new Set<number>();
    const trackTiles = new Set<number>();
    let maxUnitId = 0;
    let activeFound = false;

    for (const rawUnit of snapshot.units) {
      if (!isPlainRecord(rawUnit)) return false;
      if (!hasExactKeys(rawUnit, FLEET_UNIT_KEYS)) return false;
      const unitId = rawUnit.unitId;
      if (!isPositiveInt(unitId) || unitIds.has(unitId)) return false;
      unitIds.add(unitId);
      if (unitId > maxUnitId) maxUnitId = unitId;
      if (unitId === snapshot.activeUnitId) activeFound = true;

      if (validateBuilderSnapshot(rawUnit.builder, context) !== null) return false;
      if (validateOperationsSnapshot(rawUnit.operations) !== null) return false;

      const builderSnap = rawUnit.builder as CoasterBuilderSnapshot;
      if (builderSnap.closed && builderSnap.coasterId !== null) {
        if (coasterIds.has(builderSnap.coasterId)) return false;
        coasterIds.add(builderSnap.coasterId);
      }
      for (const node of builderSnap.nodes) {
        const tileKey = node.z * GRID_SIZE + node.x;
        if (trackTiles.has(tileKey)) return false;
        trackTiles.add(tileKey);
      }
    }

    if (!activeFound) return false;
    if (snapshot.nextUnitId <= maxUnitId) return false;
    return true;
  }

  private cleanupFailedImport(
    created: ReadonlyArray<{
      builder: CoasterBuilder;
      physics: CoasterPhysics;
      operations: CoasterOperations;
    }>,
  ): void {
    for (const resource of created) {
      resource.operations.reset();
      resource.builder.clear();
      resource.physics.setCoaster(null);
    }
    this.units.length = 0;
    this.eventTrackers.clear();
    this.eventSeq = 0;
    this.tickCursor = 0;
    this.activeUnitId = 1;
    this.nextUnitId = 2;
    this.nextCoasterId = 1;
    const fresh = this.createUnit(1);
    this.units.push(fresh);
  }
}
