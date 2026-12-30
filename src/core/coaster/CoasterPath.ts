/**
 * CoasterForge — Closed Catmull-Rom track centreline & arc-length path (T3.1)
 * =============================================================================
 * Pure, headless implementation of the locked `CoasterPath` contract declared
 * in `src/core/types.ts`.
 *
 * The geometry is deliberately bit-for-bit compatible with Three.js:
 *  - closed uniform Catmull-Rom (`curveType = 'catmullrom'`, tension = 0.5)
 *    evaluated with the exact cubic polynomial coefficients used by
 *    `THREE.CatmullRomCurve3`;
 *  - cumulative arc-length table built exactly like
 *    `THREE.Curve.getLengths(divisions)` (Euclidean segment sums);
 *  - `sampleAtDistance` uses Three.js's `getUtoTmapping` binary search +
 *    linear interpolation before evaluating the same CR polynomial.
 *
 * No `three`, DOM or render/ui imports: the polynomial math is implemented
 * locally in pure TypeScript.
 */
import {
  TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE,
  TRACK_CURVE_TENSION,
  type ArcLengthRange,
  type CoasterPath,
  type TrackNode,
  type TrackPieceType,
  type TrackSample,
  type WorldPoint,
} from '../types.ts';

/** Arc-length subdivisions per track piece (contract constant). */
const DIVISIONS_PER_PIECE = TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE;

/** Locked Catmull-Rom tension (0.5). */
const TENSION = TRACK_CURVE_TENSION;

/** One cubic polynomial's 4 coefficients in the power basis. */
interface Cubic {
  readonly c0: number;
  readonly c1: number;
  readonly c2: number;
  readonly c3: number;
}

/**
 * Catmull-Rom cubic coefficients for one axis, matching
 * `THREE.CatmullRomCurve3`'s `CubicPoly.initCatmullRom` operation order.
 */
function cubicFor(p0: number, p1: number, p2: number, p3: number): Cubic {
  const t0 = TENSION * (p2 - p0);
  const t1 = TENSION * (p3 - p1);
  return {
    c0: p1,
    c1: t0,
    c2: -3 * p1 + 3 * p2 - 2 * t0 - t1,
    c3: 2 * p1 - 2 * p2 + t0 + t1,
  };
}

/** Evaluates a cubic and its first/second derivatives wrt the local parameter. */
function evalCubic(c: Cubic, w: number): { v: number; d1: number; d2: number } {
  const w2 = w * w;
  const w3 = w2 * w;
  return {
    v: c.c0 + c.c1 * w + c.c2 * w2 + c.c3 * w3,
    d1: c.c1 + 2 * c.c2 * w + 3 * c.c3 * w2,
    d2: 2 * c.c2 + 6 * c.c3 * w,
  };
}

/** Closed-ring neighbour control point indices for segment `i`. */
function segmentPoints(points: readonly WorldPoint[], i: number): readonly [WorldPoint, WorldPoint, WorldPoint, WorldPoint] {
  const n = points.length;
  return [
    points[(((i - 1) % n) + n) % n],
    points[((i % n) + n) % n],
    points[(((i + 1) % n) + n) % n],
    points[(((i + 2) % n) + n) % n],
  ];
}

/**
 * Evaluates a closed Catmull-Rom point at global parameter t like
 * `THREE.CatmullRomCurve3.getPoint(t)` for `closed = true`.
 */
function evalPointAtT(points: readonly WorldPoint[], t: number): WorldPoint {
  const n = points.length;
  const p = n * t;
  let intPoint = Math.floor(p);
  const weight = p - intPoint;
  if (intPoint <= 0) {
    // Three's closed-curve index wrap for t = 0 and negative parameters.
    intPoint += (Math.floor(Math.abs(intPoint) / n) + 1) * n;
  }
  const p0 = points[(((intPoint - 1) % n) + n) % n];
  const p1 = points[intPoint % n];
  const p2 = points[(intPoint + 1) % n];
  const p3 = points[(intPoint + 2) % n];
  const cx = cubicFor(p0.x, p1.x, p2.x, p3.x);
  const cy = cubicFor(p0.y, p1.y, p2.y, p3.y);
  const cz = cubicFor(p0.z, p1.z, p2.z, p3.z);
  return {
    x: evalCubic(cx, weight).v,
    y: evalCubic(cy, weight).v,
    z: evalCubic(cz, weight).v,
  };
}

/** Euclidean distance between two world points. */
function distance3(a: WorldPoint, b: WorldPoint): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Normalizes an arc length into [0, length). */
function wrapDistance(distance: number, length: number): number {
  if (!Number.isFinite(distance)) return 0;
  let d = distance % length;
  if (d < 0) d += length;
  if (d >= length) d -= length;
  return d === 0 ? 0 : d;
}

/** Three.js `Curve.getUtoTmapping`-equivalent lookup on a cumulative table. */
function uToT(lengths: readonly number[], targetArcLength: number): number {
  const il = lengths.length;
  if (targetArcLength <= 0) return 0;
  const lastLength = lengths[il - 1];
  if (targetArcLength >= lastLength) return 1;

  let low = 0;
  let high = il - 1;
  let i = 0;

  while (low <= high) {
    i = Math.floor(low + (high - low) / 2);
    const comparison = lengths[i] - targetArcLength;
    if (comparison < 0) {
      low = i + 1;
    } else if (comparison > 0) {
      high = i - 1;
    } else {
      high = i;
      break;
    }
  }
  i = high;

  if (lengths[i] === targetArcLength) {
    return i / (il - 1);
  }

  const lengthBefore = lengths[i];
  const lengthAfter = lengths[i + 1];
  const segmentLength = lengthAfter - lengthBefore;
  const segmentFraction = (targetArcLength - lengthBefore) / segmentLength;
  return (i + segmentFraction) / (il - 1);
}

/**
 * Concrete closed Catmull-Rom centreline implementing `CoasterPath`.
 */
export class CatmullRomPath implements CoasterPath {
  readonly closed: true = true;
  readonly controlPoints: readonly WorldPoint[];
  readonly length: number;
  readonly arcLengthDivisions: number;
  readonly segmentLengths: readonly number[];
  readonly stationRanges: readonly ArcLengthRange[];
  readonly samples: readonly TrackSample[];
  readonly maxHeight: number;
  readonly minHeight: number;
  readonly maxDrop: number;

  /** Cumulative arc-length table `lengths[0..divisions]`. */
  private readonly lengths: readonly number[];
  /** Arc length at the start of each piece: `pieceStarts[i] = lengths[i * 64]`. */
  private readonly pieceStarts: readonly number[];
  /** Number of nodes / closed segments. */
  private readonly nodeCount: number;
  /** Piece type per node (for sample ownership). */
  private readonly pieceTypes: readonly TrackPieceType[];

  constructor(nodes: readonly TrackNode[]) {
    const n = nodes.length;
    this.nodeCount = n;
    this.controlPoints = Object.freeze(
      nodes.map((node): WorldPoint => Object.freeze({ x: node.x + 0.5, y: node.y, z: node.z + 0.5 })),
    );
    this.pieceTypes = Object.freeze(nodes.map((node) => node.type));

    const divisions = DIVISIONS_PER_PIECE * n;
    this.arcLengthDivisions = divisions;

    // --- Cumulative arc-length table (identical to THREE.Curve.getLengths) ---
    const lengths: number[] = new Array<number>(divisions + 1);
    lengths[0] = 0;
    let last = evalPointAtT(this.controlPoints, 0);
    let sum = 0;
    for (let k = 1; k <= divisions; k++) {
      const current = evalPointAtT(this.controlPoints, k / divisions);
      sum += distance3(current, last);
      lengths[k] = sum;
      last = current;
    }
    this.lengths = Object.freeze(lengths);
    this.length = sum;

    // --- Per-piece boundaries & lengths ---
    const starts: number[] = new Array<number>(n + 1);
    for (let i = 0; i <= n; i++) {
      starts[i] = lengths[i * DIVISIONS_PER_PIECE];
    }
    this.pieceStarts = Object.freeze(starts);
    this.segmentLengths = Object.freeze(
      Array.from({ length: n }, (_, i) => starts[i + 1] - starts[i]),
    );

    // --- Contiguous station arc-length spans ---
    const ranges: ArcLengthRange[] = [];
    let runStart = -1;
    for (let i = 0; i < n; i++) {
      const isStation = nodes[i].type === 'station';
      if (isStation && runStart < 0) {
        runStart = i;
      } else if (!isStation && runStart >= 0) {
        ranges.push(Object.freeze({ start: starts[runStart], end: starts[i] }));
        runStart = -1;
      }
    }
    if (runStart >= 0) {
      ranges.push(Object.freeze({ start: starts[runStart], end: starts[n] }));
    }
    this.stationRanges = Object.freeze(ranges);

    // --- Fixed CR-parameter sample table ---
    const samples: TrackSample[] = new Array<TrackSample>(divisions);
    for (let k = 0; k < divisions; k++) {
      const nodeIndex = Math.floor(k / DIVISIONS_PER_PIECE);
      const w = (k % DIVISIONS_PER_PIECE) / DIVISIONS_PER_PIECE;
      samples[k] = this.makeSample(lengths[k], nodeIndex, w);
    }
    this.samples = Object.freeze(samples);

    // --- Height bounds along the centreline ---
    let minHeight = Infinity;
    let maxHeight = -Infinity;
    for (const sample of samples) {
      if (sample.position.y < minHeight) minHeight = sample.position.y;
      if (sample.position.y > maxHeight) maxHeight = sample.position.y;
    }
    if (!Number.isFinite(minHeight) || !Number.isFinite(maxHeight)) {
      minHeight = 0;
      maxHeight = 0;
    }
    this.minHeight = minHeight;
    this.maxHeight = maxHeight;
    this.maxDrop = maxHeight - minHeight;
    Object.freeze(this);
  }

  /** Sample at arc-length distance `d` (normalized modulo `length`). */
  sampleAtDistance(distance: number): TrackSample {
    const d = wrapDistance(distance, this.length);
    const nodeIndex = this.nodeIndexFromNormalized(d);
    // Match THREE.Curve.getPointAt(d / length) input scaling exactly.
    const target = (d / this.length) * this.length;
    const t = uToT(this.lengths, target);
    let w = t * this.nodeCount - nodeIndex;
    if (!Number.isFinite(w) || w < 0) w = 0;
    else if (w > 1) w = 1;
    return this.makeSample(d, nodeIndex, w);
  }

  /** Index of the piece owning arc-length `distance`. */
  nodeIndexAtDistance(distance: number): number {
    const d = wrapDistance(distance, this.length);
    return this.nodeIndexFromNormalized(d);
  }

  /** Owning piece index for an already-normalized arc length. */
  private nodeIndexFromNormalized(d: number): number {
    for (let i = this.nodeCount - 1; i >= 0; i--) {
      if (d >= this.pieceStarts[i]) return i;
    }
    return 0;
  }

  /** Evaluates the full sample frame at `(distance, nodeIndex, w)`. */
  private makeSample(distance: number, nodeIndex: number, w: number): TrackSample {
    const [p0, p1, p2, p3] = segmentPoints(this.controlPoints, nodeIndex);
    const cx = cubicFor(p0.x, p1.x, p2.x, p3.x);
    const cy = cubicFor(p0.y, p1.y, p2.y, p3.y);
    const cz = cubicFor(p0.z, p1.z, p2.z, p3.z);

    const x = evalCubic(cx, w);
    const y = evalCubic(cy, w);
    const z = evalCubic(cz, w);

    const dx = x.d1;
    const dy = y.d1;
    const dz = z.d1;
    const ddx = x.d2;
    const ddy = y.d2;
    const ddz = z.d2;

    const speedParam = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const invSpeed = speedParam > 1e-12 ? 1 / speedParam : 0;
    const tangent: WorldPoint = Object.freeze({
      x: dx * invSpeed,
      y: dy * invSpeed,
      z: dz * invSpeed,
    });

    const clampedTy = Math.max(-1, Math.min(1, tangent.y));
    const slopeAngle = Math.asin(clampedTy);

    // Curvatures are analytic derivatives with respect to arc length s, using
    // ds/dw = |dr/dw| = speedParam.
    const horizontal = Math.sqrt(dx * dx + dz * dz);
    let verticalCurvature = 0;
    let lateralCurvature = 0;
    if (speedParam > 1e-12 && horizontal > 1e-12) {
      const speedPrime = (dx * ddx + dy * ddy + dz * ddz) / speedParam;
      verticalCurvature =
        (ddy * speedParam - dy * speedPrime) / (speedParam * speedParam * horizontal);
      lateralCurvature =
        (dx * ddz - dz * ddx) / (horizontal * horizontal * speedParam);
    }

    const position: WorldPoint = Object.freeze({ x: x.v, y: y.v, z: z.v });
    return Object.freeze({
      distance,
      position,
      tangent,
      slopeAngle,
      verticalCurvature,
      lateralCurvature,
      nodeIndex,
      pieceType: this.pieceTypes[nodeIndex],
    });
  }
}

/** Builds the locked closed Catmull-Rom path for a validated circuit. */
export function buildCoasterPath(nodes: readonly TrackNode[]): CoasterPath {
  return new CatmullRomPath(nodes);
}
