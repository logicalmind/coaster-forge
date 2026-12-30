/**
 * CoasterForge — Closed Catmull-Rom track centreline & arc-length path (T3.1,
 * extended with M5 special-piece geometry T5.1)
 * =============================================================================
 * Pure, headless implementation of the locked `CoasterPath` contract declared
 * in `src/core/types.ts`.
 *
 * For circuits without special pieces (`bank_left`, `bank_right`, `brakes`,
 * `vertical_loop`) the geometry is bit-for-bit identical to M3:
 *  - closed uniform Catmull-Rom (`curveType = 'catmullrom'`, tension = 0.5)
 *    evaluated with the exact cubic polynomial coefficients used by
 *    `THREE.CatmullRomCurve3`;
 *  - cumulative arc-length table built exactly like
 *    `THREE.Curve.getLengths(divisions)` (Euclidean segment sums);
 *  - `sampleAtDistance` uses Three.js's `getUtoTmapping` binary search +
 *    linear interpolation before evaluating the same CR polynomial.
 *
 * M5 special pieces keep the same control points, divisions and arc-length
 * machinery; `vertical_loop` segments follow the locked vertical loop curve
 * while bank pieces add the locked roll frame (`rollAngle`/`right`/`up`).
 *
 * No `three`, DOM or render/ui imports: the polynomial math is implemented
 * locally in pure TypeScript.
 */
import {
  TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE,
  TRACK_BANK_ANGLE,
  TRACK_CURVE_TENSION,
  VERTICAL_LOOP_RADIUS,
  type ArcLengthRange,
  type BuildRotation,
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

/** True for the four M5 special pieces. */
function isSpecialPiece(type: TrackPieceType): boolean {
  return (
    type === 'bank_left' ||
    type === 'bank_right' ||
    type === 'brakes' ||
    type === 'vertical_loop'
  );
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
function segmentPoints(
  points: readonly WorldPoint[],
  i: number,
): readonly [WorldPoint, WorldPoint, WorldPoint, WorldPoint] {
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

/** Evaluates one CR piece segment `i` at local parameter `u ∈ [0,1]`. */
function evalSegmentPoint(points: readonly WorldPoint[], i: number, u: number): WorldPoint {
  const [p0, p1, p2, p3] = segmentPoints(points, i);
  const cx = cubicFor(p0.x, p1.x, p2.x, p3.x);
  const cy = cubicFor(p0.y, p1.y, p2.y, p3.y);
  const cz = cubicFor(p0.z, p1.z, p2.z, p3.z);
  return {
    x: evalCubic(cx, u).v,
    y: evalCubic(cy, u).v,
    z: evalCubic(cz, u).v,
  };
}

/** Unit horizontal heading vector for a track node heading. */
function headingVector(heading: BuildRotation): { readonly x: number; readonly z: number } {
  switch (heading) {
    case 0:
      return { x: 0, z: -1 };
    case 90:
      return { x: 1, z: 0 };
    case 180:
      return { x: 0, z: 1 };
    case 270:
      return { x: -1, z: 0 };
    default:
      return { x: 0, z: 0 };
  }
}

/** Vector cross product. */
function cross(a: WorldPoint, b: WorldPoint): WorldPoint {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

/** Normalizes a vector; degenerates to +X when its length is near zero. */
function normalizeVec(v: WorldPoint): WorldPoint {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len > 1e-12) return { x: v.x / len, y: v.y / len, z: v.z / len };
  return { x: 1, y: 0, z: 0 };
}

/** Loop point `P(u)` of the locked vertical-loop segment. */
function loopPoint(
  p0: WorldPoint,
  heading: { readonly x: number; readonly z: number },
  u: number,
): WorldPoint {
  const r = VERTICAL_LOOP_RADIUS;
  const angle = 2 * Math.PI * u;
  const sinA = Math.sin(angle);
  const cosA = Math.cos(angle);
  const along = u + r * sinA;
  return {
    x: p0.x + heading.x * along,
    y: p0.y + r * (1 - cosA),
    z: p0.z + heading.z * along,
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

/** Locked bank roll profile for a piece at local parameter u ∈ [0,1]. */
function rollAngleFor(type: TrackPieceType, u: number): number {
  if (type === 'bank_right' || type === 'bank_left') {
    const s = Math.sin(Math.PI * u);
    const magnitude = TRACK_BANK_ANGLE * s * s;
    return type === 'bank_right' ? magnitude : -magnitude;
  }
  return 0;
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
  /** Entry heading vector per node (for vertical loop geometry). */
  private readonly pieceHeadings: readonly { readonly x: number; readonly z: number }[];

  constructor(nodes: readonly TrackNode[]) {
    const n = nodes.length;
    this.nodeCount = n;
    this.controlPoints = Object.freeze(
      nodes.map((node): WorldPoint => Object.freeze({ x: node.x + 0.5, y: node.y, z: node.z + 0.5 })),
    );
    this.pieceTypes = Object.freeze(nodes.map((node) => node.type));
    this.pieceHeadings = Object.freeze(
      nodes.map((node) => Object.freeze(headingVector(node.heading))),
    );

    const divisions = DIVISIONS_PER_PIECE * n;
    this.arcLengthDivisions = divisions;
    const hasSpecial = nodes.some((node) => isSpecialPiece(node.type));

    const pointAtTableIndex = (k: number): WorldPoint => {
      if (!hasSpecial) return evalPointAtT(this.controlPoints, k / divisions);
      if (k === divisions) return this.controlPoints[0];
      const nodeIndex = Math.floor(k / DIVISIONS_PER_PIECE);
      const u = (k % DIVISIONS_PER_PIECE) / DIVISIONS_PER_PIECE;
      if (this.pieceTypes[nodeIndex] === 'vertical_loop') {
        return loopPoint(this.controlPoints[nodeIndex], this.pieceHeadings[nodeIndex], u);
      }
      return evalSegmentPoint(this.controlPoints, nodeIndex, u);
    };

    // --- Cumulative arc-length table (identical to THREE.Curve.getLengths) ---
    const lengths: number[] = new Array<number>(divisions + 1);
    lengths[0] = 0;
    let last = pointAtTableIndex(0);
    let sum = 0;
    for (let k = 1; k <= divisions; k++) {
      const current = pointAtTableIndex(k);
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
    if (this.pieceTypes[nodeIndex] === 'vertical_loop') {
      return this.makeLoopSample(distance, nodeIndex, w);
    }
    return this.makeCrSample(distance, nodeIndex, w);
  }

  /** Non-loop piece sample: locked CR derivatives plus banked/neutral frame. */
  private makeCrSample(distance: number, nodeIndex: number, w: number): TrackSample {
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
      lateralCurvature = (dx * ddz - dz * ddx) / (horizontal * horizontal * speedParam);
    }

    const rollAngle = rollAngleFor(this.pieceTypes[nodeIndex], w);
    const worldUp: WorldPoint = { x: 0, y: 1, z: 0 };
    const baseRight = normalizeVec(cross(tangent, worldUp));
    const baseUp = normalizeVec(cross(baseRight, tangent));
    let right: WorldPoint;
    let up: WorldPoint;
    if (rollAngle === 0) {
      right = Object.freeze({ x: baseRight.x, y: baseRight.y, z: baseRight.z });
      up = Object.freeze({ x: baseUp.x, y: baseUp.y, z: baseUp.z });
    } else {
      const cosPhi = Math.cos(rollAngle);
      const sinPhi = Math.sin(rollAngle);
      right = Object.freeze({
        x: baseRight.x * cosPhi - baseUp.x * sinPhi,
        y: baseRight.y * cosPhi - baseUp.y * sinPhi,
        z: baseRight.z * cosPhi - baseUp.z * sinPhi,
      });
      up = Object.freeze({
        x: baseUp.x * cosPhi + baseRight.x * sinPhi,
        y: baseUp.y * cosPhi + baseRight.y * sinPhi,
        z: baseUp.z * cosPhi + baseRight.z * sinPhi,
      });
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
      rollAngle,
      right,
      up,
    });
  }

  /** Locked vertical-loop sample: real vertical circle with analytic frame. */
  private makeLoopSample(distance: number, nodeIndex: number, u: number): TrackSample {
    const p0 = this.controlPoints[nodeIndex];
    const heading = this.pieceHeadings[nodeIndex];
    const r = VERTICAL_LOOP_RADIUS;
    const twoPi = 2 * Math.PI;
    const angle = twoPi * u;
    const sinA = Math.sin(angle);
    const cosA = Math.cos(angle);

    const along = u + r * sinA;
    const position: WorldPoint = Object.freeze({
      x: p0.x + heading.x * along,
      y: p0.y + r * (1 - cosA),
      z: p0.z + heading.z * along,
    });

    // P'(u) = H · (1 + 2πr cos(2πu)) + Y · (2πr sin(2πu))
    const dh = 1 + twoPi * r * cosA;
    const dy = twoPi * r * sinA;
    const speedParam = Math.hypot(dh, dy);
    const invSpeed = speedParam > 1e-12 ? 1 / speedParam : 0;
    const tangent: WorldPoint = Object.freeze({
      x: heading.x * dh * invSpeed,
      y: dy * invSpeed,
      z: heading.z * dh * invSpeed,
    });

    // P''(u) and dT/ds = (P'' − T (P''·T)) / speedParam².
    const ddh = -(twoPi * twoPi) * r * sinA;
    const ddy = twoPi * twoPi * r * cosA;
    const pddX = heading.x * ddh;
    const pddZ = heading.z * ddh;
    const pddDotT = pddX * tangent.x + ddy * tangent.y + pddZ * tangent.z;
    const invSpeed2 = speedParam > 1e-12 ? 1 / (speedParam * speedParam) : 0;
    const dTdsX = (pddX - tangent.x * pddDotT) * invSpeed2;
    const dTdsY = (ddy - tangent.y * pddDotT) * invSpeed2;
    const dTdsZ = (pddZ - tangent.z * pddDotT) * invSpeed2;

    // Signed planar curvature in the (H, Y) plane, finite at vertical tangents.
    const tH = tangent.x * heading.x + tangent.z * heading.z;
    const dTdsH = dTdsX * heading.x + dTdsZ * heading.z;
    const verticalCurvature = tH * dTdsY - tangent.y * dTdsH;
    const slopeAngle = Math.asin(Math.max(-1, Math.min(1, tangent.y)));

    // Constant loop-plane right = normalize(H × Y), up = right × tangent.
    const rightVec: WorldPoint = { x: -heading.z, y: 0, z: heading.x };
    const right = Object.freeze(normalizeVec(rightVec));
    const up = Object.freeze(normalizeVec(cross(right, tangent)));

    return Object.freeze({
      distance,
      position,
      tangent,
      slopeAngle,
      verticalCurvature,
      lateralCurvature: 0,
      nodeIndex,
      pieceType: this.pieceTypes[nodeIndex],
      rollAngle: 0,
      right,
      up,
    });
  }
}

/** Builds the locked closed Catmull-Rom path for a validated circuit. */
export function buildCoasterPath(nodes: readonly TrackNode[]): CoasterPath {
  return new CatmullRomPath(nodes);
}
