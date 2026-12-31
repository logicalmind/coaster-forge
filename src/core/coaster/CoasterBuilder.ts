/**
 * CoasterForge — Roller coaster track builder (T3.1)
 * =============================================================================
 * Pure, headless implementation of the locked `CoasterBuilder` contract in
 * `src/core/types.ts`. Handles directional piece chaining, deterministic
 * validation (first failing rule wins), tile occupancy via the `CoasterMap`
 * extension, automatic circuit closure, undo/clear, and closure-time ratings
 * calibration.
 *
 * No `three`, DOM, render/ui or economy imports: building is free and purely
 * deterministic in Milestone 3.
 */
import {
  ELEVATION_UNIT,
  GRID_SIZE,
  TRACK_CLEARANCE_Y,
  TRACK_EXIT_HEADING_DELTA,
  TRACK_HEIGHT_DELTA,
  TRACK_PIECE_KINDS,
  type BuildRotation,
  type Coaster,
  type CoasterBuilderSnapshot,
  type CoasterMap,
  type TrackNode,
  type TrackPieceType,
  type TrackPlacementError,
  type TrackPlacementHint,
  type TrackPreview,
  type SaveableCoasterBuilder,
  type WorldPoint,
} from '../types.ts';
import { makeLiveMapContext, validateBuilderSnapshot } from '../sim/SaveValidation.ts';
import { buildCoasterPath } from './CoasterPath.ts';
import { calibrateRatings } from './CoasterPhysics.ts';

/** Cardinal exit/entry tile offset for each heading (north = −Z). */
function headingVector(heading: BuildRotation): { readonly dx: number; readonly dz: number } {
  switch (heading) {
    case 0:
      return { dx: 0, dz: -1 };
    case 90:
      return { dx: 1, dz: 0 };
    case 180:
      return { dx: 0, dz: 1 };
    case 270:
      return { dx: -1, dz: 0 };
    default:
      return { dx: 0, dz: 0 };
  }
}

/** Normalizes an angle in degrees into the BuildRotation set. */
function normalizeHeading(degrees: number): BuildRotation {
  const wrapped = ((degrees % 360) + 360) % 360;
  return wrapped as BuildRotation;
}

/** Runtime guard for the closed 11-member M5 track piece palette. */
function isTrackPieceKind(value: unknown): value is TrackPieceType {
  return typeof value === 'string' && (TRACK_PIECE_KINDS as readonly string[]).includes(value);
}

/** Runtime guard for the quarter-turn build headings. */
function isBuildRotation(value: unknown): value is BuildRotation {
  return value === 0 || value === 90 || value === 180 || value === 270;
}

/** True when (x, z) are integer tile indices inside the 32 × 32 map. */
function isTileInBounds(x: number, z: number): boolean {
  return (
    Number.isInteger(x) && Number.isInteger(z) && x >= 0 && x < GRID_SIZE && z >= 0 && z < GRID_SIZE
  );
}

/** Highest terrain corner of tile (x, z) in world Y units. */
function maxTerrainCornerY(map: CoasterMap, x: number, z: number): number {
  const tile = map.getTile(x, z);
  if (tile === null) return 0;
  const c = tile.corners;
  let maxLevel = c[0];
  if (c[1] > maxLevel) maxLevel = c[1];
  if (c[2] > maxLevel) maxLevel = c[2];
  if (c[3] > maxLevel) maxLevel = c[3];
  return maxLevel * ELEVATION_UNIT;
}

/** World-space centre of a node (track nodes sit at tile centres). */
function nodeCentre(x: number, y: number, z: number): WorldPoint {
  return Object.freeze({ x: x + 0.5, y, z: z + 0.5 });
}

interface ExitState {
  readonly x: number;
  readonly z: number;
  readonly y: number;
  readonly heading: BuildRotation;
}

/** Computes a node's exit tile, exit heading and exit world Y. */
function exitStateOf(node: TrackNode): ExitState {
  const heading = normalizeHeading(node.heading + TRACK_EXIT_HEADING_DELTA[node.type]);
  const delta = headingVector(heading);
  return {
    x: node.x + delta.dx,
    z: node.z + delta.dz,
    y: node.y + TRACK_HEIGHT_DELTA[node.type],
    heading,
  };
}

interface ValidationResult {
  readonly error: TrackPlacementError | null;
  readonly node: TrackNode | null;
  readonly clearance: number | null;
  readonly closesCircuit: boolean;
}

/**
 * Single closed-circuit coaster builder backed by a `CoasterMap`.
 */
export class CoasterBuilder implements SaveableCoasterBuilder {
  private readonly map: CoasterMap;
  private readonly nodes: TrackNode[] = [];
  private coaster: Coaster | null = null;
  private rev = 0;
  private nextCoasterId = 1;

  constructor(map: CoasterMap) {
    this.map = map;
  }

  /** Monotonic counter bumped by every successful placePiece/undo/clear. */
  get revision(): number {
    return this.rev;
  }

  /** Current chain in travel order (live read-only view). */
  getNodes(): readonly TrackNode[] {
    return this.nodes;
  }

  /** True iff the chain currently forms a closed valid circuit. */
  isClosed(): boolean {
    return this.coaster !== null;
  }

  /** The closed coaster snapshot, or null while the chain is empty/open. */
  getCoaster(): Coaster | null {
    return this.coaster;
  }

  /**
   * Sets the next 1-based closure id used by `closeCircuit()`.
   * Returns true for positive integers; invalid input is a no-op returning
   * false. Added for the multi-coaster fleet so ids stay unique per park.
   */
  setNextCoasterId(id: number): boolean {
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return false;
    this.nextCoasterId = id;
    return true;
  }

  /** Expected next tile/heading/y for an open non-empty chain. */
  getNextPlacement(): TrackPlacementHint | null {
    if (this.coaster !== null || this.nodes.length === 0) return null;
    const last = this.nodes[this.nodes.length - 1];
    const exit = exitStateOf(last);
    return Object.freeze({ x: exit.x, z: exit.z, heading: exit.heading, y: exit.y });
  }

  /** First failing validation rule for a candidate, or null when placeable. */
  getPlacementError(
    x: number,
    z: number,
    type: TrackPieceType,
    heading: BuildRotation,
  ): TrackPlacementError | null {
    return this.validateCandidate(x, z, type, heading).error;
  }

  /** True iff `placePiece` with the same arguments would succeed. */
  canPlacePiece(x: number, z: number, type: TrackPieceType, heading: BuildRotation): boolean {
    return this.validateCandidate(x, z, type, heading).error === null;
  }

  /** Pure validation + ghost preview for a candidate piece (no mutation). */
  previewPiece(x: number, z: number, type: TrackPieceType, heading: BuildRotation): TrackPreview {
    const result = this.validateCandidate(x, z, type, heading);

    const points: WorldPoint[] = [];
    if (result.node !== null) {
      const candidateCentre = nodeCentre(result.node.x, result.node.y, result.node.z);
      if (this.nodes.length === 0) {
        points.push(candidateCentre);
      } else {
        const previous = this.nodes[this.nodes.length - 1];
        points.push(nodeCentre(previous.x, previous.y, previous.z));
        points.push(candidateCentre);
      }
    }

    return Object.freeze({
      valid: result.error === null,
      error: result.error,
      node: result.node,
      closesCircuit: result.closesCircuit,
      points: Object.freeze(points),
      clearance: result.clearance,
    });
  }

  /** Validates and appends a piece; returns the placed node or null. */
  placePiece(x: number, z: number, type: TrackPieceType, heading: BuildRotation): TrackNode | null {
    const result = this.validateCandidate(x, z, type, heading);
    if (result.error !== null || result.node === null) return null;

    if (!this.map.placeTrackTile(x, z)) return null;

    this.nodes.push(result.node);
    this.rev += 1;

    if (result.closesCircuit) {
      this.closeCircuit();
    }
    return result.node;
  }

  /** Removes the most recently placed node (reopening a closed circuit). */
  undo(): TrackNode | null {
    if (this.nodes.length === 0) return null;
    const removed = this.nodes.pop();
    if (removed === undefined) return null;
    this.map.clearTrackTile(removed.x, removed.z);
    this.coaster = null;
    this.rev += 1;
    return removed;
  }

  /** Removes every node, clears occupancy, keeps the builder reusable. */
  clear(): void {
    if (this.nodes.length === 0) {
      this.coaster = null;
      return;
    }
    for (const node of this.nodes) {
      this.map.clearTrackTile(node.x, node.z);
    }
    this.nodes.length = 0;
    this.coaster = null;
    this.rev += 1;
  }

  // ---------------------------------------------------------------------------
  // Milestone 7 — snapshot save/load
  // ---------------------------------------------------------------------------

  /** Plain independent snapshot of the current chain and closed-coaster id. */
  exportCoasterSnapshot(): CoasterBuilderSnapshot {
    return {
      nodes: this.nodes.map((node) => ({
        x: node.x,
        z: node.z,
        y: node.y,
        heading: node.heading,
        type: node.type,
      })),
      closed: this.coaster !== null,
      coasterId: this.coaster !== null ? this.coaster.id : null,
      nextCoasterId: this.nextCoasterId,
    };
  }

  /**
   * Validates the snapshot against the current map and replaces builder state.
   * Returns false with no mutation on invalid input. Track tiles are reserved
   * via the map and a closed coaster path/ratings recomputed deterministically.
   */
  importCoasterSnapshot(snapshot: CoasterBuilderSnapshot): boolean {
    const issue = validateBuilderSnapshot(snapshot, makeLiveMapContext(this.map));
    if (issue !== null) return false;
    const snap = snapshot as CoasterBuilderSnapshot;

    // Validation succeeded: clear the previous chain's track tiles and rebuild.
    for (const node of this.nodes) {
      this.map.clearTrackTile(node.x, node.z);
    }
    this.nodes.length = 0;
    this.coaster = null;

    const restored: TrackNode[] = snap.nodes.map((node) =>
      Object.freeze({
        x: node.x,
        z: node.z,
        y: node.y,
        heading: node.heading,
        type: node.type,
      }),
    );
    for (const node of restored) {
      if (!this.map.placeTrackTile(node.x, node.z)) return false;
      this.nodes.push(node);
    }

    if (snap.closed && snap.coasterId !== null) {
      const coasterNodes = Object.freeze([...this.nodes]);
      const path = buildCoasterPath(coasterNodes);
      const ratings = calibrateRatings(path);
      this.coaster = Object.freeze({
        id: snap.coasterId,
        nodes: coasterNodes,
        path,
        length: path.length,
        ratings,
        maxHeight: path.maxHeight,
        minHeight: path.minHeight,
        maxDrop: path.maxDrop,
      });
    }
    this.nextCoasterId = snap.nextCoasterId;
    this.rev += 1;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Validation & closure internals
  // ---------------------------------------------------------------------------

  private validateCandidate(
    x: number,
    z: number,
    type: TrackPieceType,
    heading: BuildRotation,
  ): ValidationResult {
    // 1. already-closed
    if (this.coaster !== null) {
      return { error: 'already-closed', node: null, clearance: null, closesCircuit: false };
    }

    // 2. out-of-bounds
    if (!isTileInBounds(x, z)) {
      return { error: 'out-of-bounds', node: null, clearance: null, closesCircuit: false };
    }

    const chainLength = this.nodes.length;
    // Runtime input validation: unsupported piece strings and non-quarter-turn
    // headings are rejected gracefully without touching the chain or map.
    if (!isTrackPieceKind(type)) {
      return {
        error: chainLength === 0 ? 'must-start-with-station' : 'heading-mismatch',
        node: null,
        clearance: null,
        closesCircuit: false,
      };
    }
    if (!isBuildRotation(heading)) {
      return { error: 'heading-mismatch', node: null, clearance: null, closesCircuit: false };
    }

    const last = chainLength > 0 ? this.nodes[chainLength - 1] : null;
    const tileMaxY = maxTerrainCornerY(this.map, x, z);
    const clearanceThreshold = tileMaxY + TRACK_CLEARANCE_Y;
    const y = last === null ? clearanceThreshold : last.y + TRACK_HEIGHT_DELTA[last.type];
    const clearance = y - clearanceThreshold;

    const candidate: TrackNode = Object.freeze({ x, z, y, heading, type });

    let error: TrackPlacementError | null = null;

    // 3. must-start-with-station
    if (chainLength === 0 && type !== 'station') {
      error = 'must-start-with-station';
    }

    // 4. not-next-tile / 5. heading-mismatch
    let lastExit: ExitState | null = null;
    if (error === null && last !== null) {
      lastExit = exitStateOf(last);
      if (x !== lastExit.x || z !== lastExit.z) {
        error = 'not-next-tile';
      } else if (heading !== lastExit.heading) {
        error = 'heading-mismatch';
      }
    }

    // 6. station-not-contiguous
    if (error === null && type === 'station') {
      const hasNonStation = this.nodes.some((node) => node.type !== 'station');
      if (hasNonStation) error = 'station-not-contiguous';
    }

    const tile = this.map.getTile(x, z)!;

    // 7. tile-occupied
    if (error === null && tile.occupancy !== 'empty') {
      error = 'tile-occupied';
    }

    // 8. water
    if (error === null && tile.surface === 'water') {
      error = 'water';
    }

    // 9. terrain-clearance
    if (error === null && y < clearanceThreshold) {
      error = 'terrain-clearance';
    }

    // 10. exit-out-of-bounds / 11. exit-blocked
    const exit = exitStateOf(candidate);
    const exitInBounds = isTileInBounds(exit.x, exit.z);
    if (error === null && !exitInBounds) {
      error = 'exit-out-of-bounds';
    }

    const nodeZero = chainLength > 0 ? this.nodes[0] : null;
    const closes =
      nodeZero !== null &&
      exit.x === nodeZero.x &&
      exit.z === nodeZero.z &&
      exit.heading === nodeZero.heading &&
      exit.y === nodeZero.y;

    if (error === null && exitInBounds) {
      const exitTile = this.map.getTile(exit.x, exit.z)!;
      if (exitTile.occupancy !== 'empty' && !closes) {
        error = 'exit-blocked';
      }
    }

    return {
      error,
      node: candidate,
      clearance,
      closesCircuit: error === null && closes,
    };
  }

  private closeCircuit(): void {
    const coasterNodes = Object.freeze([...this.nodes]);
    const path = buildCoasterPath(coasterNodes);
    const ratings = calibrateRatings(path);
    this.coaster = Object.freeze({
      id: this.nextCoasterId++,
      nodes: coasterNodes,
      path,
      length: path.length,
      ratings,
      maxHeight: path.maxHeight,
      minHeight: path.minHeight,
      maxDrop: path.maxDrop,
    });
  }
}
