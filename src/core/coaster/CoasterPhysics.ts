/**
 * CoasterForge — Deterministic 1D coaster train physics & ratings (T3.1)
 * =============================================================================
 * Pure, headless implementation of the locked `CoasterPhysics` contract
 * declared in `src/core/types.ts` (docs/SPEC.md §3).
 *
 * Integration is fixed-step semi-implicit Euler at `PHYSICS_DT` (0.016 s):
 *   a = −GRAVITY·sin(slopeAngle) − ROLLING_DRAG·v − AIR_DRAG·v²
 *       (− STATION_BRAKE_DECEL while braking on a return-pass station)
 *   v ← v + a·dt
 *   v ← max(v, STATION_LAUNCH_SPEED) on the departure-pass station
 *   v ← max(v, CHAIN_LIFT_MIN_SPEED) while over a chain_lift piece
 *
 * The exact same stepper calibrates `Coaster.ratings` at circuit closure, so
 * ratings are deterministic and independent of rendering cadence.
 */
import {
  AIR_DRAG,
  BRAKES_DECEL,
  BRAKES_TARGET_SPEED,
  CHAIN_LIFT_MIN_SPEED,
  GRAVITY,
  PHYSICS_DT,
  RATINGS_SIM_MAX_SECONDS,
  ROLLING_DRAG,
  STATION_BRAKE_DECEL,
  STATION_LAUNCH_SPEED,
  TELEMETRY_MAX_SAMPLES,
  TELEMETRY_MAX_SECONDS,
  TELEMETRY_SAMPLE_INTERVAL_SECONDS,
  TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE,
  TRAIN_CAR_COUNT,
  TRAIN_CAR_SPACING,
  VERTICAL_LOOP_MIN_ENTRY_SPEED,
  type Coaster,
  type CoasterPath,
  type CoasterPhysics as CoasterPhysicsContract,
  type TrackTelemetrySample,
  type CoasterPhysicsOptions,
  type CoasterRatings,
  type CoasterTrain,
  type TrainState,
  type TrainStats,
} from '../types.ts';

// -----------------------------------------------------------------------------
// Ratings formulas (deterministic, docs/SPEC.md §3)
// -----------------------------------------------------------------------------

function clamp01(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function clamp10(value: number): number {
  if (value < 0) return 0;
  if (value > 10) return 10;
  return value;
}

/** Rounds to 2 decimal places (deterministic half-up). */
function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Applies the locked rating formulas to measured train stats. */
export function computeRatings(stats: TrainStats): CoasterRatings {
  const sSpeed = clamp01(stats.maxSpeed / 20);
  const sDrop = clamp01(stats.maxDrop / 8);
  const sAir = clamp01(stats.airtimeSeconds / 2);
  const sLat = clamp01(stats.maxLateralG / 2.5);

  const excitement = round2(clamp10(10 * (0.4 * sSpeed + 0.25 * sDrop + 0.2 * sAir + 0.15 * sLat)));
  const intensity = round2(clamp10(10 * (0.45 * sSpeed + 0.3 * sDrop + 0.25 * sLat)));
  const nausea = round2(clamp10(10 * (0.5 * sLat + 0.3 * sAir + 0.2 * sSpeed)));

  return Object.freeze({
    maxSpeed: stats.maxSpeed,
    maxDrop: stats.maxDrop,
    airtimeSeconds: stats.airtimeSeconds,
    maxLateralG: stats.maxLateralG,
    excitement,
    intensity,
    nausea,
  });
}

// -----------------------------------------------------------------------------
// Mutable simulation state + fixed-step stepper
// -----------------------------------------------------------------------------

interface SimState {
  state: TrainState;
  distance: number;
  speed: number;
  acceleration: number;
  laps: number;
  elapsedSeconds: number;
  maxSpeed: number;
  maxDrop: number;
  airtimeSeconds: number;
  maxLateralG: number;
  /** Highest centreline Y visited so far in the current run. */
  highestY: number;
  /** Cumulative forward arc length since dispatch, capped at one path length. */
  cumulativeDistance: number;
  onStation: boolean;
  onChainLift: boolean;
  /** Owning node index of a `vertical_loop` piece at the previous tick, else null. */
  prevLoopNodeIndex: number | null;
}

interface LoopPieceInfo {
  readonly nodeIndex: number;
  readonly start: number;
  readonly end: number;
  readonly length: number;
  readonly apex: number;
}

interface PathInfo {
  readonly loops: readonly LoopPieceInfo[];
  readonly loopByNode: ReadonlyMap<number, LoopPieceInfo>;
}

/** Precomputes loop piece arc-length ranges for the physics stepper. */
function buildPathInfo(path: CoasterPath): PathInfo {
  const loops: LoopPieceInfo[] = [];
  const loopByNode = new Map<number, LoopPieceInfo>();
  const n = path.segmentLengths.length;
  let start = 0;
  for (let i = 0; i < n; i++) {
    const segLength = path.segmentLengths[i];
    const sample = path.samples[i * TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE];
    if (sample !== undefined && sample.pieceType === 'vertical_loop') {
      const info: LoopPieceInfo = {
        nodeIndex: i,
        start,
        end: start + segLength,
        length: segLength,
        apex: start + segLength / 2,
      };
      loops.push(info);
      loopByNode.set(i, info);
    }
    start += segLength;
  }
  return { loops, loopByNode };
}

/** Normalizes an arc length into [0, length). */
function wrapDistance(distance: number, length: number): number {
  if (!Number.isFinite(distance)) return 0;
  let d = distance % length;
  if (d < 0) d += length;
  if (d >= length) d -= length;
  return d === 0 ? 0 : d;
}

function createBaseState(path: CoasterPath): SimState {
  const sample = path.sampleAtDistance(0);
  return {
    state: 'idle',
    distance: 0,
    speed: 0,
    acceleration: 0,
    laps: 0,
    elapsedSeconds: 0,
    maxSpeed: 0,
    maxDrop: 0,
    airtimeSeconds: 0,
    maxLateralG: 0,
    highestY: sample.position.y,
    cumulativeDistance: 0,
    onStation: sample.pieceType === 'station',
    onChainLift: sample.pieceType === 'chain_lift',
    prevLoopNodeIndex: sample.pieceType === 'vertical_loop' ? sample.nodeIndex : null,
  };
}

function createIdleState(path: CoasterPath): SimState {
  return createBaseState(path);
}

function createDispatchedState(path: CoasterPath): SimState {
  const sim = createBaseState(path);
  sim.state = 'running';
  sim.speed = STATION_LAUNCH_SPEED;
  return sim;
}

/**
 * One failure observed while stepping the real fixed-step 1D simulation.
 * `atDistance` is the arc length at which the failure occurred (the loop
 * piece start for a below-gate loop entry, or the lead-car distance for a
 * stall) and is used only to bound draft-prefix warnings.
 */
interface StepFailureEvent {
  readonly kind: 'loop-too-slow' | 'uphill-stall' | 'train-stall';
  readonly nodeIndex: number;
  readonly entrySpeed: number | null;
  readonly atDistance: number;
}

interface StepObserver {
  onFailure(event: StepFailureEvent): void;
}

/**
 * Advances the train by one fixed physics tick of `dt` seconds. Mutates `sim`
 * in place; callers only pass positive finite `dt` (validated by `tick`).
 * The optional observer is purely diagnostic and never changes simulation
 * state or arithmetic.
 */
function stepSimulation(
  sim: SimState,
  path: CoasterPath,
  dt: number,
  info: PathInfo,
  observer?: StepObserver,
): void {
  const length = path.length;
  const sample = path.sampleAtDistance(sim.distance);

  const onStation = sample.pieceType === 'station';
  const onChainLift = sample.pieceType === 'chain_lift';

  // 1. Net acceleration (gravity along slope + rolling/air drag + station brakes).
  let acceleration =
    -GRAVITY * Math.sin(sample.slopeAngle) - ROLLING_DRAG * sim.speed - AIR_DRAG * sim.speed * sim.speed;
  if (onStation && sim.laps >= 1) acceleration -= STATION_BRAKE_DECEL;
  sim.acceleration = acceleration;

  // 2. Semi-implicit Euler speed integration.
  let speed = sim.speed + acceleration * dt;

  // 3. Piece overrides for the lead car's piece.
  if (onStation && sim.laps === 0) speed = Math.max(speed, STATION_LAUNCH_SPEED);
  if (onChainLift) speed = Math.max(speed, CHAIN_LIFT_MIN_SPEED);
  if (sample.pieceType === 'brakes' && speed > BRAKES_TARGET_SPEED) {
    speed = Math.max(BRAKES_TARGET_SPEED, speed - BRAKES_DECEL * dt);
  }

  // 4. Zero-speed outcomes.
  let state: TrainState = 'running';
  if (speed <= 0) {
    speed = 0;
    if (onStation && sim.laps >= 1) {
      state = 'completed';
    } else {
      state = 'stalled';
      observer?.onFailure({
        kind: sample.slopeAngle > 1e-6 ? 'uphill-stall' : 'train-stall',
        nodeIndex: sample.nodeIndex,
        entrySpeed: null,
        atDistance: sim.distance,
      });
    }
  }

  let distance = sim.distance;
  let laps = sim.laps;

  // 5. Vertical-loop entry gate at the start of the tick (entered a new loop
  //    piece since the previous tick).
  if (
    state === 'running' &&
    sample.pieceType === 'vertical_loop' &&
    sim.prevLoopNodeIndex !== sample.nodeIndex
  ) {
    if (speed < VERTICAL_LOOP_MIN_ENTRY_SPEED) {
      const loop = info.loopByNode.get(sample.nodeIndex);
      observer?.onFailure({
        kind: 'loop-too-slow',
        nodeIndex: sample.nodeIndex,
        entrySpeed: speed,
        atDistance: loop !== undefined ? loop.start : sim.distance,
      });
      distance = loop !== undefined ? wrapDistance(loop.apex, length) : sim.distance;
      speed = 0;
      sim.acceleration = 0;
      state = 'stalled';
    }
  }

  if (state === 'running') {
    const advance = speed * dt;
    if (advance > 0) {
      sim.cumulativeDistance = Math.min(length, sim.cumulativeDistance + advance);
    }

    // Crossing into a vertical_loop piece during this advance applies the same
    // hard entry-speed gate with the speed used for the advance.
    if (speed > 0 && info.loops.length > 0) {
      let enteredLoop: LoopPieceInfo | null = null;
      let entryDelta = Infinity;
      for (const loop of info.loops) {
        let delta: number;
        if (sim.distance < loop.start) {
          delta = loop.start - sim.distance;
        } else if (sim.distance === loop.start) {
          delta = 0;
        } else {
          delta = length - sim.distance + loop.start;
        }
        if (delta > 1e-12 && delta <= advance + 1e-12 && delta < entryDelta) {
          entryDelta = delta;
          enteredLoop = loop;
        }
      }
      if (enteredLoop !== null && speed < VERTICAL_LOOP_MIN_ENTRY_SPEED) {
        observer?.onFailure({
          kind: 'loop-too-slow',
          nodeIndex: enteredLoop.nodeIndex,
          entrySpeed: speed,
          atDistance: enteredLoop.start,
        });
        distance = wrapDistance(enteredLoop.apex, length);
        speed = 0;
        sim.acceleration = 0;
        state = 'stalled';
        laps = sim.laps;
      }
    }

    // 6. Advance along the track, wrapping the loop (each wrap counts a lap).
    if (state === 'running') {
      let raw = sim.distance + speed * dt;
      if (raw >= length) {
        const wraps = Math.floor(raw / length);
        raw -= wraps * length;
        laps += wraps;
        if (raw >= length) {
          raw -= length;
          laps += 1;
        }
      }
      distance = raw;

      // Return-pass station end-stop: a train that would overshoot the station's
      // end before braking to 0 is clamped at the station end and completes.
      if (laps >= 1) {
        const stationEnd = path.stationRanges.length > 0 ? path.stationRanges[0].end : length;
        if (distance >= stationEnd) {
          distance = stationEnd >= length ? 0 : stationEnd;
          speed = 0;
          state = 'completed';
        }
      }
    }
  }

  // 7. Update stats from the new sample and speed.
  const newSample = path.sampleAtDistance(distance);
  if (speed > sim.maxSpeed) sim.maxSpeed = speed;
  if (newSample.position.y > sim.highestY) sim.highestY = newSample.position.y;
  const drop = sim.highestY - newSample.position.y;
  if (drop > sim.maxDrop) sim.maxDrop = drop;

  const normalAcceleration = GRAVITY * Math.cos(newSample.slopeAngle) + speed * speed * newSample.verticalCurvature;
  if (normalAcceleration < 0) sim.airtimeSeconds += dt;

  const lateralG = (speed * speed * Math.abs(newSample.lateralCurvature)) / GRAVITY;
  if (lateralG > sim.maxLateralG) sim.maxLateralG = lateralG;

  sim.state = state;
  sim.distance = distance;
  sim.speed = speed;
  sim.laps = laps;
  sim.elapsedSeconds += dt;
  sim.onStation = newSample.pieceType === 'station';
  sim.onChainLift = newSample.pieceType === 'chain_lift';
  sim.prevLoopNodeIndex = newSample.pieceType === 'vertical_loop' ? newSample.nodeIndex : null;
}

/** Builds the immutable `CoasterTrain` snapshot from internal state. */
function makeTrainSnapshot(sim: SimState, path: CoasterPath): CoasterTrain {
  const carDistances: number[] = [];
  for (let k = 0; k < TRAIN_CAR_COUNT; k++) {
    carDistances.push(wrapDistance(sim.distance - k * TRAIN_CAR_SPACING, path.length));
  }
  const stats: TrainStats = Object.freeze({
    maxSpeed: sim.maxSpeed,
    maxDrop: sim.maxDrop,
    airtimeSeconds: sim.airtimeSeconds,
    maxLateralG: sim.maxLateralG,
  });
  return Object.freeze({
    id: 1,
    state: sim.state,
    distance: sim.distance,
    speed: sim.speed,
    acceleration: sim.acceleration,
    carDistances: Object.freeze(carDistances),
    onStation: sim.onStation,
    onChainLift: sim.onChainLift,
    laps: sim.laps,
    elapsedSeconds: sim.elapsedSeconds,
    stats,
  });
}

/**
 * Runs the deterministic headless calibration run for a closed circuit and
 * returns deterministic ratings. Used by `CoasterBuilder` on closure.
 */
export function calibrateRatings(path: CoasterPath): CoasterRatings {
  const sim = createDispatchedState(path);
  const info = buildPathInfo(path);
  const maxTicks = Math.floor(RATINGS_SIM_MAX_SECONDS / PHYSICS_DT);
  for (let tick = 0; tick < maxTicks && sim.state === 'running'; tick++) {
    stepSimulation(sim, path, PHYSICS_DT, info);
  }
  return computeRatings({
    maxSpeed: sim.maxSpeed,
    maxDrop: sim.maxDrop,
    airtimeSeconds: sim.airtimeSeconds,
    maxLateralG: sim.maxLateralG,
  });
}

// -----------------------------------------------------------------------------
// Deterministic rideability checks (manual builder closure/advisory warnings)
// -----------------------------------------------------------------------------

/** Failure classification for one exact fixed-step dispatch run. */
export type RideabilityFailureKind =
  | 'loop-too-slow'
  | 'uphill-stall'
  | 'train-stall'
  | 'test-timeout';

/** Failure returned by `evaluateRideability` (null when the run completes). */
export interface RideabilityFailure {
  readonly kind: RideabilityFailureKind;
  /** Owning node index of the failing piece/stall/timeout tile. */
  readonly nodeIndex: number;
  /** Actual speed tested by the vertical-loop entry gate (loop-too-slow only). */
  readonly entrySpeed: number | null;
}

/** Options for `evaluateRideability`. */
export interface RideabilityRunOptions {
  /**
   * Draft-prefix bound in arc length: stop once the lead car reaches this
   * distance and ignore failures at/after it outside the real prefix segments.
   * Omit for exact closed-circuit enforcement.
   */
  readonly prefixEnd?: number;
}

/**
 * Runs the exact same deterministic fixed-step dispatch run used by
 * `calibrateRatings` and reports the first rideability failure (or null when
 * the circuit completes / a bounded draft prefix ends cleanly). Pure and
 * bounded by `RATINGS_SIM_MAX_SECONDS / PHYSICS_DT`; never touches live
 * physics, money or map state. Draft checks never report `test-timeout`.
 */
export function evaluateRideability(
  path: CoasterPath,
  options?: RideabilityRunOptions,
): RideabilityFailure | null {
  const prefixEnd = options?.prefixEnd;
  const isDraft = prefixEnd !== undefined;
  if (isDraft && (!Number.isFinite(prefixEnd) || prefixEnd <= 0)) return null;
  if (
    path === null ||
    typeof path !== 'object' ||
    !Number.isFinite(path.length) ||
    path.length <= 0 ||
    !Array.isArray(path.segmentLengths) ||
    !Array.isArray(path.stationRanges)
  ) {
    return null;
  }

  const stopLimit = isDraft ? prefixEnd : Number.POSITIVE_INFINITY;
  const epsilon = 1e-9;
  const info = buildPathInfo(path);
  const sim = createDispatchedState(path);
  // Exact closed-circuit checks use a deterministic generous length-scaled
  // budget (base 120 s + 1 s per metre of track) so long viable 32x32 circuits
  // are not falsely timed out; draft prefix checks stay bounded by the base
  // rating window and never report timeouts.
  const maxTicks = isDraft
    ? Math.floor(RATINGS_SIM_MAX_SECONDS / PHYSICS_DT)
    : Math.floor((RATINGS_SIM_MAX_SECONDS + path.length) / PHYSICS_DT);
  const captured: StepFailureEvent[] = [];
  const observer: StepObserver = {
    onFailure(event) {
      if (captured.length === 0) captured.push(event);
    },
  };

  for (let tick = 0; tick < maxTicks && sim.state === 'running'; tick++) {
    if (isDraft && sim.distance >= stopLimit - epsilon) break;
    captured.length = 0;
    stepSimulation(sim, path, PHYSICS_DT, info, observer);

    if (captured.length > 0) {
      const failure = captured[0];
      if (!isDraft) {
        return {
          kind: failure.kind,
          nodeIndex: failure.nodeIndex,
          entrySpeed: failure.entrySpeed,
        };
      }
      // Drafts only surface failures that belong to the real placed prefix;
      // failures in the virtual wrap/seam beyond it are ignored.
      if (failure.atDistance <= stopLimit + epsilon) {
        return {
          kind: failure.kind,
          nodeIndex: failure.nodeIndex,
          entrySpeed: failure.entrySpeed,
        };
      }
      return null;
    }

    if (isDraft) {
      if (sim.state !== 'running') return null;
      if (sim.distance >= stopLimit - epsilon || sim.laps > 0) return null;
    }
  }

  if (!isDraft && sim.state === 'running') {
    return {
      kind: 'test-timeout',
      nodeIndex: path.nodeIndexAtDistance(sim.distance),
      entrySpeed: null,
    };
  }
  return null;
}

// -----------------------------------------------------------------------------
// Deterministic track telemetry (Milestone 10, T10.1)
// -----------------------------------------------------------------------------

function makeTelemetrySample(
  sim: SimState,
  path: CoasterPath,
): TrackTelemetrySample {
  const sample = path.sampleAtDistance(sim.distance);
  const speed = sim.speed;
  const verticalG =
    Math.cos(sample.slopeAngle) + (speed * speed * sample.verticalCurvature) / GRAVITY;
  const distance = Number.isFinite(sim.cumulativeDistance) ? sim.cumulativeDistance : 0;
  const elevation = Number.isFinite(sample.position.y) ? sample.position.y : 0;
  const speedKmh = Number.isFinite(speed) ? Math.max(0, speed * 3.6) : 0;
  const g = Number.isFinite(verticalG) ? verticalG : 0;
  return Object.freeze({ distance, elevation, speedKmh, verticalG: g });
}

/**
 * Pure deterministic speed/elevation telemetry for one dispatch run. Uses the
 * exact fixed-step 1D physics stepper (never drives a live `CoasterPhysics`
 * instance, never mutates the coaster).
 */
export function sampleTrackTelemetry(coaster: Coaster): readonly TrackTelemetrySample[] {
  const empty = (): readonly TrackTelemetrySample[] =>
    Object.freeze([] as TrackTelemetrySample[]) as readonly TrackTelemetrySample[];
  if (coaster === null || typeof coaster !== 'object') return empty();
  const path = (coaster as { path?: unknown }).path as CoasterPath | undefined;
  if (
    path === null ||
    typeof path !== 'object' ||
    typeof path.sampleAtDistance !== 'function' ||
    !Number.isFinite(path.length) ||
    path.length <= 0 ||
    !Array.isArray(path.samples) ||
    !Array.isArray(path.segmentLengths) ||
    !Array.isArray(path.stationRanges)
  ) {
    return empty();
  }

  try {
    const info = buildPathInfo(path);
    const sim = createDispatchedState(path);
    const samples: TrackTelemetrySample[] = [];
    samples.push(makeTelemetrySample(sim, path));
    let lastSampleTime = 0;
    let nextBoundary = 1;
    const maxTicks = Math.floor(TELEMETRY_MAX_SECONDS / PHYSICS_DT + 1e-9);
    const epsilon = 1e-9;

    for (let tick = 0; tick < maxTicks && sim.state === 'running'; tick++) {
      stepSimulation(sim, path, PHYSICS_DT, info);
      const elapsed = sim.elapsedSeconds;
      const boundary = nextBoundary * TELEMETRY_SAMPLE_INTERVAL_SECONDS;
      if (elapsed + epsilon >= boundary) {
        if (samples.length >= TELEMETRY_MAX_SAMPLES) break;
        samples.push(makeTelemetrySample(sim, path));
        lastSampleTime = elapsed;
        nextBoundary += 1;
      }
      if (sim.state !== 'running') {
        if (elapsed > lastSampleTime + epsilon && samples.length < TELEMETRY_MAX_SAMPLES) {
          samples.push(makeTelemetrySample(sim, path));
          lastSampleTime = elapsed;
        }
        break;
      }
    }

    // If max time was reached without a terminal state and the last boundary
    // sample predates the final elapsed time, append one final sample.
    if (sim.state === 'running' && sim.elapsedSeconds > lastSampleTime + epsilon) {
      if (samples.length < TELEMETRY_MAX_SAMPLES) {
        samples.push(makeTelemetrySample(sim, path));
      }
    }

    return Object.freeze(samples);
  } catch {
    return empty();
  }
}

// -----------------------------------------------------------------------------
// CoasterPhysics — live deterministic fixed-tick simulation
// -----------------------------------------------------------------------------

/**
 * Deterministic 1D energy physics for a closed coaster circuit.
 */
export class CoasterPhysics implements CoasterPhysicsContract {
  private coasterValue: Coaster | null = null;
  private sim: SimState | null = null;
  private trainValue: CoasterTrain | null = null;
  private pathInfo: PathInfo | null = null;
  private readonly autoDispatch: boolean;

  constructor(coaster: Coaster | null = null, options?: CoasterPhysicsOptions) {
    this.autoDispatch = options?.autoDispatch !== false;
    this.setCoaster(coaster);
  }

  get coaster(): Coaster | null {
    return this.coasterValue;
  }

  get train(): CoasterTrain | null {
    return this.trainValue;
  }

  get running(): boolean {
    return this.trainValue !== null && this.trainValue.state === 'running';
  }

  /**
   * Loads/replaces the circuit and resets the train to 'idle' at the station.
   * With `autoDispatch !== false`, a non-null coaster immediately dispatches
   * the free test train.
   */
  setCoaster(coaster: Coaster | null): void {
    this.coasterValue = coaster;
    if (coaster === null) {
      this.sim = null;
      this.trainValue = null;
      this.pathInfo = null;
      return;
    }
    this.pathInfo = buildPathInfo(coaster.path);
    this.resetInternal();
    if (this.autoDispatch) {
      this.dispatchInternal();
    }
  }

  /**
   * Dispatches the free test train from the station. Returns false when no
   * coaster is loaded or a run is already in progress.
   */
  dispatch(): boolean {
    if (this.coasterValue === null) return false;
    if (this.trainValue !== null && this.trainValue.state === 'running') return false;
    this.dispatchInternal();
    return true;
  }

  /** Resets the train to 'idle' at distance 0 / speed 0 (coaster stays loaded). */
  reset(): void {
    if (this.coasterValue === null) {
      this.sim = null;
      this.trainValue = null;
      return;
    }
    this.resetInternal();
  }

  /** Advances by `dt` seconds (default `PHYSICS_DT`); invalid dt / idle is ignored. */
  tick(dt: number = PHYSICS_DT): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    if (this.coasterValue === null || this.sim === null || this.sim.state !== 'running') return;
    const info = this.pathInfo ?? buildPathInfo(this.coasterValue.path);
    stepSimulation(this.sim, this.coasterValue.path, dt, info);
    this.trainValue = makeTrainSnapshot(this.sim, this.coasterValue.path);
  }

  private resetInternal(): void {
    const path = this.coasterValue!.path;
    this.sim = createIdleState(path);
    this.trainValue = makeTrainSnapshot(this.sim, path);
  }

  private dispatchInternal(): void {
    const path = this.coasterValue!.path;
    this.sim = createDispatchedState(path);
    this.trainValue = makeTrainSnapshot(this.sim, path);
  }
}
