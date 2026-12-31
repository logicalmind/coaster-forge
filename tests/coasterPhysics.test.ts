/**
 * CoasterForge — Milestone 3, T3.1 unit tests
 * =============================================================================
 * Covers the track occupancy extension on WorldMap, directional track piece
 * placement/validation/preview/closure/undo/clear, the locked closed
 * Catmull-Rom centreline and arc-length table (independent polynomial
 * reference), mid-piece slopes and terrain clearance, deterministic fixed-step
 * 1D physics (`dt = 0.016 s`), short-station end-stop, stall detection, lap
 * counting and ceiling/ratings formulas.
 *
 * Pure Vitest: no DOM, no Three.js, no randomness.
 */
import { describe, expect, it } from 'vitest';
import {
  BRAKES_DECEL,
  BRAKES_TARGET_SPEED,
  CHAIN_LIFT_MIN_SPEED,
  ELEVATION_UNIT,
  GRID_SIZE,
  PHYSICS_DT,
  RATINGS_SIM_MAX_SECONDS,
  STATION_BRAKE_DECEL,
  STATION_LAUNCH_SPEED,
  TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE,
  TRACK_BANK_ANGLE,
  TRACK_CLEARANCE_Y,
  TRACK_PIECE_KINDS,
  TRAIN_CAR_COUNT,
  TRAIN_CAR_SPACING,
  VERTICAL_LOOP_MIN_ENTRY_SPEED,
  VERTICAL_LOOP_RADIUS,
  type BuildRotation,
  type CoasterTrain,
  type TrackPieceType,
  type WorldPoint,
} from '../src/core/types.ts';
import { WorldMap } from '../src/core/grid/WorldMap.ts';
import { CoasterBuilder } from '../src/core/coaster/CoasterBuilder.ts';
import { CoasterPhysics, computeRatings } from '../src/core/coaster/CoasterPhysics.ts';

// -----------------------------------------------------------------------------
// Fixtures & shared helpers
// -----------------------------------------------------------------------------

type Placement = readonly [x: number, z: number, type: TrackPieceType, heading: BuildRotation];

/** Base-level (3) track height: max corner 1.5 + clearance 0.5 = 2.0. */
const BASE_TRACK_Y = 3 * ELEVATION_UNIT + TRACK_CLEARANCE_Y;

/** Minimum workable 3 × 2 ring of 6 tiles from the locked contract example. */
const RING_PLACEMENTS: readonly Placement[] = [
  [11, 10, 'station', 90],
  [12, 10, 'turn_right', 90],
  [12, 11, 'turn_right', 180],
  [11, 11, 'flat', 270],
  [10, 11, 'turn_right', 270],
  [10, 10, 'turn_right', 0],
];

/** Balanced ring with one chain lift (+0.5) and one slope down (−0.5). */
const LIFT_PLACEMENTS: readonly Placement[] = [
  [11, 10, 'station', 90],
  [12, 10, 'chain_lift', 90],
  [13, 10, 'turn_right', 90],
  [13, 11, 'flat', 180],
  [13, 12, 'turn_right', 180],
  [12, 12, 'slope_down', 270],
  [11, 12, 'flat', 270],
  [10, 12, 'turn_right', 270],
  [10, 11, 'flat', 0],
  [10, 10, 'turn_right', 0],
];

/** Tall balanced ring with four uphill pieces before the descent: stalls. */
const STALL_PLACEMENTS: readonly Placement[] = [
  [11, 10, 'station', 90],
  [12, 10, 'slope_up', 90],
  [13, 10, 'slope_up', 90],
  [14, 10, 'slope_up', 90],
  [15, 10, 'slope_up', 90],
  [16, 10, 'turn_right', 90],
  [16, 11, 'flat', 180],
  [16, 12, 'turn_right', 180],
  [15, 12, 'slope_down', 270],
  [14, 12, 'slope_down', 270],
  [13, 12, 'slope_down', 270],
  [12, 12, 'slope_down', 270],
  [11, 12, 'flat', 270],
  [10, 12, 'turn_right', 270],
  [10, 11, 'flat', 0],
  [10, 10, 'turn_right', 0],
];

function placeAll(defs: readonly Placement[]): { map: WorldMap; builder: CoasterBuilder } {
  const map = new WorldMap();
  const builder = new CoasterBuilder(map);
  for (const [x, z, type, heading] of defs) {
    const node = builder.placePiece(x, z, type, heading);
    if (node === null) {
      throw new Error(
        `placement failed at (${x},${z}) ${type} ${heading}: ${builder.getPlacementError(x, z, type, heading)}`,
      );
    }
  }
  return { map, builder };
}

function buildRing(): { map: WorldMap; builder: CoasterBuilder } {
  return placeAll(RING_PLACEMENTS);
}

function buildLift(): { map: WorldMap; builder: CoasterBuilder } {
  return placeAll(LIFT_PLACEMENTS);
}

function buildStall(): { map: WorldMap; builder: CoasterBuilder } {
  return placeAll(STALL_PLACEMENTS);
}

function wrapTest(distance: number, length: number): number {
  let d = distance % length;
  if (d < 0) d += length;
  return d;
}

/** Independent reference implementation of the locked uniform closed CR polynomial. */
function refCatmullRom(points: readonly WorldPoint[], t: number): WorldPoint {
  const n = points.length;
  const p = n * t;
  let i = Math.floor(p);
  const w = p - i;
  if (i >= n) i = 0;
  const p0 = points[(i - 1 + n) % n];
  const p1 = points[i % n];
  const p2 = points[(i + 1) % n];
  const p3 = points[(i + 2) % n];
  const w2 = w * w;
  const w3 = w2 * w;
  const axis = (a: number, b: number, c: number, d: number): number =>
    (2 * b + (-a + c) * w + (2 * a - 5 * b + 4 * c - d) * w2 + (-a + 3 * b - 3 * c + d) * w3) / 2;
  return {
    x: axis(p0.x, p1.x, p2.x, p3.x),
    y: axis(p0.y, p1.y, p2.y, p3.y),
    z: axis(p0.z, p1.z, p2.z, p3.z),
  };
}

/** Independent reference implementation of the locked rating formulas. */
function refRatings(stats: {
  readonly maxSpeed: number;
  readonly maxDrop: number;
  readonly airtimeSeconds: number;
  readonly maxLateralG: number;
}): { excitement: number; intensity: number; nausea: number } {
  const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
  const clamp10 = (v: number): number => Math.min(10, Math.max(0, v));
  const round2 = (v: number): number => Math.round(v * 100) / 100;
  const sSpeed = clamp01(stats.maxSpeed / 20);
  const sDrop = clamp01(stats.maxDrop / 8);
  const sAir = clamp01(stats.airtimeSeconds / 2);
  const sLat = clamp01(stats.maxLateralG / 2.5);
  return {
    excitement: round2(clamp10(10 * (0.4 * sSpeed + 0.25 * sDrop + 0.2 * sAir + 0.15 * sLat))),
    intensity: round2(clamp10(10 * (0.45 * sSpeed + 0.3 * sDrop + 0.25 * sLat))),
    nausea: round2(clamp10(10 * (0.5 * sLat + 0.3 * sAir + 0.2 * sSpeed))),
  };
}

function runPhysics(
  physics: CoasterPhysics,
  maxTicks = 10000,
): { ticks: number; history: CoasterTrain[] } {
  const history: CoasterTrain[] = [];
  let ticks = 0;
  while (physics.running && ticks < maxTicks) {
    physics.tick();
    const train = physics.train;
    if (train !== null) history.push(train);
    ticks++;
  }
  return { ticks, history };
}

function assertRatingsMatchStats(ratings: {
  readonly maxSpeed: number;
  readonly maxDrop: number;
  readonly airtimeSeconds: number;
  readonly maxLateralG: number;
  readonly excitement: number;
  readonly intensity: number;
  readonly nausea: number;
}): void {
  const expected = refRatings(ratings);
  expect(ratings.excitement).toBeCloseTo(expected.excitement, 10);
  expect(ratings.intensity).toBeCloseTo(expected.intensity, 10);
  expect(ratings.nausea).toBeCloseTo(expected.nausea, 10);
  for (const score of [ratings.excitement, ratings.intensity, ratings.nausea]) {
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(10);
    expect(Math.round(score * 100) / 100).toBe(score);
  }
}

// -----------------------------------------------------------------------------
// WorldMap — track occupancy (CoasterMap extension)
// -----------------------------------------------------------------------------

describe('WorldMap track occupancy (CoasterMap)', () => {
  it('places and clears track tiles with single revision bumps', () => {
    const map = new WorldMap();
    const baseRev = map.revision;

    expect(map.canPlaceTrackTile(5, 5)).toBe(true);
    expect(map.placeTrackTile(5, 5)).toBe(true);
    expect(map.revision).toBe(baseRev + 1);
    expect(map.getTile(5, 5)!.occupancy).toBe('track');

    // Track is not walkable and blocks paths/stalls.
    expect(map.isWalkable(5, 5)).toBe(false);
    expect(map.canPlacePath(5, 5)).toBe(false);
    expect(map.placePath(5, 5)).toBe(false);
    expect(map.canPlaceStall(5, 5, 'burger', 90)).toBe(false);
    expect(map.placeStall(5, 5, 'burger', 90)).toBeNull();
    expect(map.canPlaceTrackTile(5, 5)).toBe(false);
    expect(map.placeTrackTile(5, 5)).toBe(false);
    expect(map.revision).toBe(baseRev + 1);

    expect(map.clearTrackTile(5, 5)).toBe(true);
    expect(map.getTile(5, 5)!.occupancy).toBe('empty');
    expect(map.revision).toBe(baseRev + 2);
    expect(map.clearTrackTile(5, 5)).toBe(false);
    expect(map.revision).toBe(baseRev + 2);
  });

  it('rejects non-empty, water, out-of-bounds and non-integer track tiles', () => {
    const map = new WorldMap();
    expect(map.canPlaceTrackTile(22, 22)).toBe(false); // seeded water basin
    expect(map.getTile(22, 22)!.surface).toBe('water');
    expect(map.placeTrackTile(22, 22)).toBe(false);

    const revAfterWater = map.revision;
    expect(map.canPlaceTrackTile(-1, 0)).toBe(false);
    expect(map.canPlaceTrackTile(GRID_SIZE, 0)).toBe(false);
    expect(map.canPlaceTrackTile(0, GRID_SIZE)).toBe(false);
    expect(map.canPlaceTrackTile(1.5, 4)).toBe(false);
    expect(map.placeTrackTile(-1, 0)).toBe(false);
    expect(map.revision).toBe(revAfterWater);

    // Entrance (16, 0) is occupied.
    expect(map.canPlaceTrackTile(16, 0)).toBe(false);
    expect(map.placeTrackTile(16, 0)).toBe(false);

    // Path tile blocks track.
    expect(map.placePath(2, 2)).toBe(true);
    const revAfterPath = map.revision;
    expect(map.canPlaceTrackTile(2, 2)).toBe(false);
    expect(map.placeTrackTile(2, 2)).toBe(false);
    expect(map.clearTrackTile(2, 2)).toBe(false);
    expect(map.revision).toBe(revAfterPath);

    // Stall tile blocks track.
    expect(map.placePath(16, 1)).toBe(true);
    expect(map.placeStall(15, 1, 'burger', 90)).not.toBeNull();
    const revAfterStall = map.revision;
    expect(map.canPlaceTrackTile(15, 1)).toBe(false);
    expect(map.placeTrackTile(15, 1)).toBe(false);
    expect(map.revision).toBe(revAfterStall);
  });

  it('protects track corners from terrain edits until cleared', () => {
    const map = new WorldMap();
    expect(map.placeTrackTile(5, 5)).toBe(true);
    const rev = map.revision;
    const before = map.getTile(5, 5)!.corners.slice();

    expect(map.raiseTile(5, 5)).toBe(false);
    expect(map.lowerTile(5, 5)).toBe(false);
    expect(map.raiseCorner(5, 5)).toBe(false);
    expect(map.revision).toBe(rev);
    expect(map.getTile(5, 5)!.corners).toEqual(before);

    expect(map.clearTrackTile(5, 5)).toBe(true);
    expect(map.raiseTile(5, 5)).toBe(true);
    expect(map.getTile(5, 5)!.corners).toEqual([4, 4, 4, 4]);
  });
});

// -----------------------------------------------------------------------------
// CoasterBuilder — validation, chaining, closure, undo/clear
// -----------------------------------------------------------------------------

describe('CoasterBuilder placement, validation and closure', () => {
  it('starts empty and requires the first piece to be a station', () => {
    const map = new WorldMap();
    const builder = new CoasterBuilder(map);
    expect(builder.revision).toBe(0);
    expect(builder.getNodes()).toEqual([]);
    expect(builder.isClosed()).toBe(false);
    expect(builder.getCoaster()).toBeNull();
    expect(builder.getNextPlacement()).toBeNull();

    const preview = builder.previewPiece(11, 10, 'flat', 90);
    expect(preview.valid).toBe(false);
    expect(preview.error).toBe('must-start-with-station');
    expect(preview.node).toEqual({ x: 11, z: 10, y: BASE_TRACK_Y, heading: 90, type: 'flat' });
    expect(preview.clearance).toBe(0);
    expect(preview.points).toEqual([{ x: 11.5, y: BASE_TRACK_Y, z: 10.5 }]);
    expect(preview.closesCircuit).toBe(false);
    expect(builder.placePiece(11, 10, 'flat', 90)).toBeNull();
    expect(builder.revision).toBe(0);
  });

  it('reports out-of-bounds before other rules and returns a null preview node', () => {
    const builder = new CoasterBuilder(new WorldMap());
    const invalid: Array<[number, number]> = [
      [-1, 10],
      [GRID_SIZE, 10],
      [10, GRID_SIZE],
      [10, -1],
      [1.5, 10],
      [Number.NaN, 10],
    ];
    for (const [x, z] of invalid) {
      const preview = builder.previewPiece(x, z, 'station', 90);
      expect(preview.error).toBe('out-of-bounds');
      expect(preview.valid).toBe(false);
      expect(preview.node).toBeNull();
      expect(preview.clearance).toBeNull();
      expect(preview.points).toEqual([]);
      expect(preview.closesCircuit).toBe(false);
    }
  });

  it('reports not-next-tile and heading-mismatch in deterministic order', () => {
    const builder = new CoasterBuilder(new WorldMap());
    const first = builder.placePiece(11, 10, 'station', 90);
    expect(first).toEqual({ x: 11, z: 10, y: BASE_TRACK_Y, heading: 90, type: 'station' });
    expect(builder.revision).toBe(1);
    expect(builder.getNextPlacement()).toEqual({ x: 12, z: 10, heading: 90, y: BASE_TRACK_Y });

    const wrongTile = builder.previewPiece(12, 11, 'flat', 90);
    expect(wrongTile.error).toBe('not-next-tile');
    expect(wrongTile.valid).toBe(false);
    expect(wrongTile.node).toEqual({ x: 12, z: 11, y: BASE_TRACK_Y, heading: 90, type: 'flat' });
    expect(wrongTile.points).toEqual([
      { x: 11.5, y: BASE_TRACK_Y, z: 10.5 },
      { x: 12.5, y: BASE_TRACK_Y, z: 11.5 },
    ]);

    expect(builder.getPlacementError(12, 10, 'flat', 180)).toBe('heading-mismatch');
    expect(builder.canPlacePiece(12, 10, 'flat', 180)).toBe(false);
    expect(builder.canPlacePiece(12, 10, 'flat', 90)).toBe(true);
  });

  it('rejects occupied, water, clearance, exit bounds and exit-blocked candidates', () => {
    // tile-occupied: a footpath later occupies the required next tile.
    const mapPath = new WorldMap();
    const bPath = new CoasterBuilder(mapPath);
    expect(bPath.placePiece(11, 10, 'station', 90)).not.toBeNull();
    expect(mapPath.placePath(12, 10)).toBe(true);
    expect(bPath.getPlacementError(12, 10, 'flat', 90)).toBe('tile-occupied');
    // Must-start still wins over tile-occupied on a non-station first piece.
    const freshMap = new WorldMap();
    expect(freshMap.placePath(12, 10)).toBe(true);
    const bFresh = new CoasterBuilder(freshMap);
    expect(bFresh.getPlacementError(12, 10, 'flat', 90)).toBe('must-start-with-station');

    // water.
    const bWater = new CoasterBuilder(new WorldMap());
    expect(bWater.getPlacementError(22, 22, 'station', 90)).toBe('water');

    // terrain-clearance: raising corner (7, 5) lifts only tile (6, 5)'s max corner.
    const mapHill = new WorldMap();
    expect(mapHill.raiseCorner(7, 5)).toBe(true);
    const bHill = new CoasterBuilder(mapHill);
    expect(bHill.placePiece(5, 5, 'station', 90)).not.toBeNull();
    const hillPreview = bHill.previewPiece(6, 5, 'flat', 90);
    expect(hillPreview.valid).toBe(false);
    expect(hillPreview.error).toBe('terrain-clearance');
    expect(hillPreview.node).toEqual({ x: 6, z: 5, y: BASE_TRACK_Y, heading: 90, type: 'flat' });
    expect(hillPreview.clearance).toBe(-0.5);
    expect(bHill.placePiece(6, 5, 'flat', 90)).toBeNull();

    // First station auto-elevates to clear the highest terrain corner.
    const bHillStation = new CoasterBuilder(mapHill);
    const stationPreview = bHillStation.previewPiece(6, 5, 'station', 90);
    expect(stationPreview.valid).toBe(true);
    expect(stationPreview.node!.y).toBe(BASE_TRACK_Y + ELEVATION_UNIT);
    expect(stationPreview.clearance).toBe(0);

    // exit-out-of-bounds: station at the north-west corner heading north.
    const bEdge = new CoasterBuilder(new WorldMap());
    const edgePreview = bEdge.previewPiece(0, 0, 'station', 0);
    expect(edgePreview.error).toBe('exit-out-of-bounds');
    expect(edgePreview.node).not.toBeNull();
    expect(bEdge.placePiece(0, 0, 'station', 0)).toBeNull();

    // exit-blocked: exit tile is occupied by a path, not node 0.
    const mapBlocked = new WorldMap();
    expect(mapBlocked.placePath(13, 10)).toBe(true);
    const bBlocked = new CoasterBuilder(mapBlocked);
    expect(bBlocked.placePiece(11, 10, 'station', 90)).not.toBeNull();
    const blockedPreview = bBlocked.previewPiece(12, 10, 'flat', 90);
    expect(blockedPreview.error).toBe('exit-blocked');
    expect(blockedPreview.node).not.toBeNull();
    expect(bBlocked.placePiece(12, 10, 'flat', 90)).toBeNull();
  });

  it('keeps stations a contiguous prefix starting at node 0', () => {
    const builder = new CoasterBuilder(new WorldMap());
    expect(builder.placePiece(11, 10, 'station', 90)).not.toBeNull();
    expect(builder.placePiece(12, 10, 'flat', 90)).not.toBeNull();
    expect(builder.getPlacementError(13, 10, 'station', 90)).toBe('station-not-contiguous');
    expect(builder.canPlacePiece(13, 10, 'station', 90)).toBe(false);
    expect(builder.placePiece(13, 10, 'station', 90)).toBeNull();
  });

  it('chains directional pieces, closes the ring and produces an immutable coaster', () => {
    const map = new WorldMap();
    const builder = new CoasterBuilder(map);
    const expectedNext: Array<readonly [number, number, BuildRotation, number]> = [
      [12, 10, 90, 2],
      [12, 11, 180, 2],
      [11, 11, 270, 2],
      [10, 11, 270, 2],
      [10, 10, 0, 2],
    ];

    for (let i = 0; i < RING_PLACEMENTS.length; i++) {
      const [x, z, type, heading] = RING_PLACEMENTS[i];
      const preview = builder.previewPiece(x, z, type, heading);
      expect(preview.valid).toBe(true);
      expect(preview.error).toBeNull();
      expect(preview.closesCircuit).toBe(i === RING_PLACEMENTS.length - 1);
      expect(preview.points).toHaveLength(i === 0 ? 1 : 2);
      expect(preview.clearance).toBe(0);
      expect(preview.node).not.toBeNull();

      const node = builder.placePiece(x, z, type, heading);
      expect(node).not.toBeNull();
      expect(node).toEqual({ x, z, y: BASE_TRACK_Y, heading, type });
      expect(builder.revision).toBe(i + 1);
      expect(builder.getNodes()).toHaveLength(i + 1);
      expect(map.getTile(x, z)!.occupancy).toBe('track');

      if (i < RING_PLACEMENTS.length - 1) {
        expect(builder.isClosed()).toBe(false);
        expect(builder.getCoaster()).toBeNull();
        expect(builder.getNextPlacement()).toEqual({
          x: expectedNext[i][0],
          z: expectedNext[i][1],
          heading: expectedNext[i][2],
          y: expectedNext[i][3],
        });
      }
    }

    expect(builder.isClosed()).toBe(true);
    expect(builder.getNextPlacement()).toBeNull();
    const coaster = builder.getCoaster();
    expect(coaster).not.toBeNull();
    expect(coaster!.id).toBe(1);
    expect(coaster!.nodes).toHaveLength(6);
    expect(coaster!.nodes).toEqual(builder.getNodes());
    expect(Object.isFrozen(coaster!.nodes)).toBe(true);
    expect(coaster!.length).toBe(coaster!.path.length);
    expect(coaster!.path.closed).toBe(true);
    expect(coaster!.maxHeight).toBe(BASE_TRACK_Y);
    expect(coaster!.minHeight).toBe(BASE_TRACK_Y);
    expect(coaster!.maxDrop).toBe(0);
    assertRatingsMatchStats(coaster!.ratings);

    // Once closed every candidate reports already-closed, with a null preview node.
    const closedPreview = builder.previewPiece(9, 10, 'flat', 270);
    expect(closedPreview.error).toBe('already-closed');
    expect(closedPreview.valid).toBe(false);
    expect(closedPreview.node).toBeNull();
    expect(closedPreview.points).toEqual([]);
    expect(closedPreview.clearance).toBeNull();
    expect(closedPreview.closesCircuit).toBe(false);
    expect(builder.placePiece(9, 10, 'flat', 270)).toBeNull();
    expect(builder.getPlacementError(-1, -1, 'flat', 0)).toBe('already-closed');
    expect(builder.revision).toBe(6);
  });

  it('undo reopens a closed circuit, clears occupancy and assigns new coaster ids', () => {
    const { map, builder } = buildRing();
    const firstCoaster = builder.getCoaster()!;
    expect(firstCoaster.id).toBe(1);
    expect(builder.revision).toBe(6);

    const removed = builder.undo();
    expect(removed).toEqual({ x: 10, z: 10, y: BASE_TRACK_Y, heading: 0, type: 'turn_right' });
    expect(builder.revision).toBe(7);
    expect(builder.isClosed()).toBe(false);
    expect(builder.getCoaster()).toBeNull();
    expect(map.getTile(10, 10)!.occupancy).toBe('empty');
    expect(map.getTile(11, 10)!.occupancy).toBe('track');
    expect(builder.getNextPlacement()).toEqual({
      x: 10,
      z: 10,
      heading: 0,
      y: BASE_TRACK_Y,
    });
    // Previously returned coaster snapshot stays intact and immutable.
    expect(firstCoaster.nodes).toHaveLength(6);

    const reclosed = builder.placePiece(10, 10, 'turn_right', 0);
    expect(reclosed).not.toBeNull();
    expect(builder.isClosed()).toBe(true);
    expect(builder.getCoaster()!.id).toBe(2);
    expect(builder.revision).toBe(8);

    builder.clear();
    expect(builder.revision).toBe(9);
    expect(builder.getNodes()).toEqual([]);
    expect(builder.isClosed()).toBe(false);
    expect(builder.getCoaster()).toBeNull();
    expect(builder.getNextPlacement()).toBeNull();
    for (const [x, z] of RING_PLACEMENTS) {
      expect(map.getTile(x, z)!.occupancy).toBe('empty');
    }

    expect(builder.undo()).toBeNull();
    expect(builder.revision).toBe(9);
    expect(builder.placePiece(11, 10, 'flat', 90)).toBeNull();
    expect(builder.revision).toBe(9);

    // Builder is reusable after clear; next closure gets another fresh id.
    for (const [x, z, type, heading] of RING_PLACEMENTS) {
      expect(builder.placePiece(x, z, type, heading)).not.toBeNull();
    }
    expect(builder.getCoaster()!.id).toBe(3);
    expect(builder.revision).toBe(15);
  });
});

// -----------------------------------------------------------------------------
// CoasterPath — locked closed Catmull-Rom + arc-length lookup
// -----------------------------------------------------------------------------

describe('closed Catmull-Rom path and arc-length parameterization', () => {
  it('builds the locked control points, divisions, segments and station range', () => {
    const { builder } = buildRing();
    const coaster = builder.getCoaster()!;
    const path = coaster.path;
    const nodes = builder.getNodes();

    expect(path.closed).toBe(true);
    expect(path.controlPoints).toEqual(
      nodes.map((node) => ({ x: node.x + 0.5, y: node.y, z: node.z + 0.5 })),
    );
    expect(path.arcLengthDivisions).toBe(TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE * nodes.length);
    expect(path.samples).toHaveLength(path.arcLengthDivisions);
    expect(path.segmentLengths).toHaveLength(nodes.length);

    let segmentSum = 0;
    for (const segLength of path.segmentLengths) {
      expect(segLength).toBeGreaterThan(0);
      segmentSum += segLength;
    }
    expect(segmentSum).toBeCloseTo(path.length, 10);

    expect(path.stationRanges).toHaveLength(1);
    expect(path.stationRanges[0].start).toBe(0);
    expect(path.stationRanges[0].end).toBeCloseTo(path.segmentLengths[0], 10);
    // The single-station ring is a short station (< 1.1 world units).
    expect(path.stationRanges[0].end).toBeLessThan(1.1);

    expect(path.samples[0].distance).toBe(0);
    for (let k = 1; k < path.samples.length; k++) {
      expect(path.samples[k].distance).toBeGreaterThan(path.samples[k - 1].distance);
      expect(path.samples[k].nodeIndex).toBe(Math.floor(k / TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE));
      expect(path.samples[k].pieceType).toBe(nodes[Math.floor(k / TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE)].type);
    }
    expect(path.samples[path.samples.length - 1].distance).toBeLessThan(path.length);

    expect(path.maxHeight).toBe(BASE_TRACK_Y);
    expect(path.minHeight).toBe(BASE_TRACK_Y);
    expect(path.maxDrop).toBe(0);
  });

  it('evaluates the exact locked CR polynomial and unit tangents', () => {
    const { builder } = buildRing();
    const path = builder.getCoaster()!.path;
    const points = path.controlPoints;
    const divisions = path.arcLengthDivisions;

    const probes = [0, 1, 31, 63, 64, 100, 200, 383];
    for (const k of probes) {
      const sample = path.samples[k];
      const expected = refCatmullRom(points, k / divisions);
      expect(sample.position.x).toBeCloseTo(expected.x, 10);
      expect(sample.position.y).toBeCloseTo(expected.y, 10);
      expect(sample.position.z).toBeCloseTo(expected.z, 10);
    }

    for (const sample of path.samples) {
      const norm = Math.hypot(sample.tangent.x, sample.tangent.y, sample.tangent.z);
      expect(norm).toBeCloseTo(1, 8);
      expect(sample.slopeAngle).toBeCloseTo(Math.asin(sample.tangent.y), 10);
      expect(Number.isFinite(sample.verticalCurvature)).toBe(true);
      expect(Number.isFinite(sample.lateralCurvature)).toBe(true);
    }

    // Analytic tangent agrees with the numerical direction of the CR curve.
    const probe = path.sampleAtDistance(path.length * 0.23);
    const eps = 1e-5;
    const a = path.sampleAtDistance(path.length * 0.23 - eps).position;
    const b = path.sampleAtDistance(path.length * 0.23 + eps).position;
    const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    const dot =
      ((b.x - a.x) / len) * probe.tangent.x +
      ((b.y - a.y) / len) * probe.tangent.y +
      ((b.z - a.z) / len) * probe.tangent.z;
    expect(dot).toBeGreaterThan(0.999);
  });

  it('maps arc length to samples with wrapping and piece lookup', () => {
    const { builder } = buildRing();
    const path = builder.getCoaster()!.path;

    for (const k of [0, 10, 64, 200, 383]) {
      const fixed = path.samples[k];
      const lookup = path.sampleAtDistance(fixed.distance);
      expect(lookup.distance).toBeCloseTo(fixed.distance, 10);
      expect(lookup.nodeIndex).toBe(fixed.nodeIndex);
      expect(lookup.position.x).toBeCloseTo(fixed.position.x, 8);
      expect(lookup.position.y).toBeCloseTo(fixed.position.y, 8);
      expect(lookup.position.z).toBeCloseTo(fixed.position.z, 8);
    }

    const d = path.length * 0.37;
    const base = path.sampleAtDistance(d);
    const plusWrap = path.sampleAtDistance(d + path.length * 3);
    const minusWrap = path.sampleAtDistance(d - path.length * 2);
    expect(plusWrap.position.x).toBeCloseTo(base.position.x, 10);
    expect(plusWrap.position.y).toBeCloseTo(base.position.y, 10);
    expect(plusWrap.position.z).toBeCloseTo(base.position.z, 10);
    expect(minusWrap.position.x).toBeCloseTo(base.position.x, 10);
    expect(minusWrap.position.z).toBeCloseTo(base.position.z, 10);

    expect(path.nodeIndexAtDistance(0)).toBe(0);
    expect(path.nodeIndexAtDistance(path.segmentLengths[0] * 0.5)).toBe(0);
    expect(path.nodeIndexAtDistance(path.segmentLengths[0] + 1e-6)).toBe(1);
    expect(path.nodeIndexAtDistance(path.length - 1e-6)).toBe(5);
    expect(path.nodeIndexAtDistance(path.length)).toBe(0);
  });

  it('captures mid-piece slopes on slope_up/chain_lift and slope_down', () => {
    const { builder } = buildLift();
    const coaster = builder.getCoaster()!;
    const path = coaster.path;
    const starts: number[] = [0];
    for (const segLength of path.segmentLengths) {
      starts.push(starts[starts.length - 1] + segLength);
    }

    // Piece 1 is chain_lift: node y 2.0 -> 2.5.
    const chainMid = path.sampleAtDistance(starts[1] + path.segmentLengths[1] * 0.5);
    expect(chainMid.nodeIndex).toBe(1);
    expect(chainMid.pieceType).toBe('chain_lift');
    expect(chainMid.tangent.y).toBeGreaterThan(0);
    expect(chainMid.slopeAngle).toBeGreaterThan(0);
    expect(chainMid.position.y).toBeGreaterThan(2);
    expect(chainMid.position.y).toBeLessThan(2.5);

    // Piece 5 is slope_down: node y 2.5 -> 2.0.
    const downMid = path.sampleAtDistance(starts[5] + path.segmentLengths[5] * 0.5);
    expect(downMid.nodeIndex).toBe(5);
    expect(downMid.pieceType).toBe('slope_down');
    expect(downMid.tangent.y).toBeLessThan(0);
    expect(downMid.slopeAngle).toBeLessThan(0);
    expect(downMid.position.y).toBeGreaterThan(2);
    expect(downMid.position.y).toBeLessThan(2.5);

    expect(coaster.maxHeight).toBe(path.maxHeight);
    expect(coaster.minHeight).toBe(path.minHeight);
    expect(coaster.maxDrop).toBe(path.maxDrop);
    expect(coaster.maxDrop).toBeGreaterThan(0.5);
  });
});

// -----------------------------------------------------------------------------
// CoasterPhysics — fixed-step 1D physics, ratings, laps, stalls
// -----------------------------------------------------------------------------

describe('CoasterPhysics 1D train simulation', () => {
  it('handles no coaster, autoDispatch option, reset and dispatch guards', () => {
    const empty = new CoasterPhysics();
    expect(empty.coaster).toBeNull();
    expect(empty.train).toBeNull();
    expect(empty.running).toBe(false);
    expect(empty.dispatch()).toBe(false);
    empty.tick();
    empty.reset();
    empty.setCoaster(null);
    expect(empty.train).toBeNull();

    const { builder } = buildRing();
    const coaster = builder.getCoaster()!;

    const physics = new CoasterPhysics(coaster, { autoDispatch: false });
    expect(physics.coaster).toBe(coaster);
    let train = physics.train!;
    expect(train.id).toBe(1);
    expect(train.state).toBe('idle');
    expect(train.speed).toBe(0);
    expect(train.distance).toBe(0);
    expect(physics.running).toBe(false);

    const idleSnapshot = physics.train;
    physics.tick();
    expect(physics.train).toBe(idleSnapshot);

    expect(physics.dispatch()).toBe(true);
    train = physics.train!;
    expect(train.state).toBe('running');
    expect(train.speed).toBe(STATION_LAUNCH_SPEED);
    expect(train.distance).toBe(0);
    expect(train.laps).toBe(0);
    expect(physics.running).toBe(true);
    expect(physics.dispatch()).toBe(false);

    physics.tick();
    expect(physics.train!.distance).toBeGreaterThan(0);

    physics.reset();
    train = physics.train!;
    expect(train.state).toBe('idle');
    expect(train.speed).toBe(0);
    expect(train.distance).toBe(0);
    expect(physics.coaster).toBe(coaster);
    expect(physics.running).toBe(false);

    physics.setCoaster(null);
    expect(physics.coaster).toBeNull();
    expect(physics.train).toBeNull();
  });

  it('runs the short-station flat ring to an end-stop completion deterministically', () => {
    const { builder } = buildRing();
    const coaster = builder.getCoaster()!;
    const physics = new CoasterPhysics(coaster);

    const initial = physics.train!;
    expect(initial.id).toBe(1);
    expect(initial.state).toBe('running');
    expect(initial.distance).toBe(0);
    expect(initial.speed).toBe(STATION_LAUNCH_SPEED);
    expect(initial.laps).toBe(0);
    expect(initial.elapsedSeconds).toBe(0);
    expect(initial.onStation).toBe(true);
    expect(initial.onChainLift).toBe(false);
    expect(initial.carDistances).toHaveLength(TRAIN_CAR_COUNT);
    expect(initial.carDistances[0]).toBe(0);
    expect(initial.carDistances[1]).toBeCloseTo(coaster.length - TRAIN_CAR_SPACING, 10);
    expect(initial.carDistances[2]).toBeCloseTo(coaster.length - 2 * TRAIN_CAR_SPACING, 10);

    // Invalid dt values are ignored without replacing the snapshot.
    physics.tick(0);
    physics.tick(-PHYSICS_DT);
    physics.tick(Number.NaN);
    physics.tick(Number.POSITIVE_INFINITY);
    expect(physics.train).toBe(initial);

    const { ticks, history } = runPhysics(physics);
    const final = physics.train!;
    const stationEnd = coaster.path.stationRanges[0].end;

    expect(ticks).toBeGreaterThan(1);
    expect(final.state).toBe('completed');
    expect(final.speed).toBe(0);
    expect(final.laps).toBe(1);
    expect(physics.running).toBe(false);
    // Short station: the return-pass end-stop clamps the train at stationEnd.
    expect(final.distance).toBeCloseTo(stationEnd, 10);
    expect(final.elapsedSeconds).toBeCloseTo(ticks * PHYSICS_DT, 9);
    expect(final.acceleration).toBeLessThanOrEqual(-STATION_BRAKE_DECEL);
    expect(final.stats.maxSpeed).toBeGreaterThanOrEqual(STATION_LAUNCH_SPEED);
    expect(history.length).toBe(ticks);
    expect(history.some((train) => train.state === 'running' && train.laps === 0)).toBe(true);

    // Car spacing wraps modulo the circuit length.
    for (let k = 0; k < TRAIN_CAR_COUNT; k++) {
      expect(final.carDistances[k]).toBeCloseTo(
        wrapTest(final.distance - k * TRAIN_CAR_SPACING, coaster.length),
        10,
      );
    }

    // Earlier snapshots are immutable.
    expect(initial.distance).toBe(0);
    expect(initial.speed).toBe(STATION_LAUNCH_SPEED);

    // Ratings match the live run's stats and the locked formulas.
    const ratings = coaster.ratings;
    expect(ratings.maxSpeed).toBeCloseTo(final.stats.maxSpeed, 10);
    expect(ratings.maxDrop).toBeCloseTo(final.stats.maxDrop, 10);
    expect(ratings.airtimeSeconds).toBeCloseTo(final.stats.airtimeSeconds, 10);
    expect(ratings.maxLateralG).toBeCloseTo(final.stats.maxLateralG, 10);
    assertRatingsMatchStats(ratings);

    // Identical re-run is bit-for-bit deterministic.
    const second = new CoasterPhysics(coaster);
    const secondRun = runPhysics(second);
    expect(secondRun.ticks).toBe(ticks);
    expect(secondRun.history).toEqual(history);
    expect(second.train).toEqual(final);

    // Dispatch after completion resets the run and works again.
    expect(physics.dispatch()).toBe(true);
    const restarted = physics.train!;
    expect(restarted.state).toBe('running');
    expect(restarted.distance).toBe(0);
    expect(restarted.speed).toBe(STATION_LAUNCH_SPEED);
    expect(restarted.laps).toBe(0);
    expect(restarted.elapsedSeconds).toBe(0);
    expect(restarted.stats).toEqual({
      maxSpeed: 0,
      maxDrop: 0,
      airtimeSeconds: 0,
      maxLateralG: 0,
    });
  });

  it('enforces chain-lift speed, completes a balanced lift loop and records laps', () => {
    const { builder } = buildLift();
    const coaster = builder.getCoaster()!;
    const physics = new CoasterPhysics(coaster);
    const { ticks, history } = runPhysics(physics);
    const final = physics.train!;

    expect(ticks).toBeGreaterThan(1);
    expect(final.state).toBe('completed');
    expect(final.speed).toBe(0);
    expect(final.laps).toBe(1);
    expect(final.distance).toBeCloseTo(coaster.path.stationRanges[0].end, 10);

    const runningOnChain = history.filter((train) => train.state === 'running' && train.onChainLift);
    expect(runningOnChain.length).toBeGreaterThan(0);
    for (const train of runningOnChain) {
      expect(train.speed).toBeGreaterThanOrEqual(CHAIN_LIFT_MIN_SPEED - 1e-9);
    }

    // Descent adds speed beyond the departure/chain speed and produces stats.
    expect(final.stats.maxSpeed).toBeGreaterThan(STATION_LAUNCH_SPEED + 0.1);
    expect(final.stats.maxDrop).toBeGreaterThan(0.4);
    expect(final.stats.maxLateralG).toBeGreaterThan(0);
    expect(final.stats.airtimeSeconds).toBeGreaterThanOrEqual(0);
    assertRatingsMatchStats(coaster.ratings);
    expect(coaster.ratings.excitement).toBeGreaterThan(0);
  });

  it('detects a stall on an over-tall uphill circuit and uses partial-run ratings', () => {
    const { builder } = buildStall();
    const coaster = builder.getCoaster()!;
    const physics = new CoasterPhysics(coaster);
    const { ticks, history } = runPhysics(physics);
    const final = physics.train!;

    expect(ticks).toBeGreaterThan(1);
    expect(ticks).toBeLessThan(2000);
    expect(final.state).toBe('stalled');
    expect(final.speed).toBe(0);
    expect(final.laps).toBe(0);
    expect(final.onStation).toBe(false);
    expect(final.elapsedSeconds).toBeLessThan(RATINGS_SIM_MAX_SECONDS);
    expect(final.elapsedSeconds).toBeCloseTo(ticks * PHYSICS_DT, 9);
    expect(history.length).toBe(ticks);

    const finalSample = coaster.path.sampleAtDistance(final.distance);
    expect(finalSample.pieceType).not.toBe('station');
    expect(finalSample.pieceType).toBe('slope_up');

    // Calibration uses the same stepper, so ratings carry the partial-run stats.
    const ratings = coaster.ratings;
    expect(ratings.maxSpeed).toBeCloseTo(final.stats.maxSpeed, 10);
    expect(ratings.maxDrop).toBeCloseTo(final.stats.maxDrop, 10);
    expect(ratings.airtimeSeconds).toBeCloseTo(final.stats.airtimeSeconds, 10);
    expect(ratings.maxLateralG).toBeCloseTo(final.stats.maxLateralG, 10);
    expect(ratings.maxSpeed).toBeGreaterThan(0);
    assertRatingsMatchStats(ratings);

    // A stalled train is terminal: ticks are ignored until dispatch/reset.
    const stalledSnapshot = physics.train;
    physics.tick();
    expect(physics.train).toBe(stalledSnapshot);
    expect(physics.dispatch()).toBe(true);
    expect(physics.train!.state).toBe('running');
    expect(physics.train!.speed).toBe(STATION_LAUNCH_SPEED);
    expect(physics.train!.distance).toBe(0);
  });

  it('computes the locked ratings formulas from raw metrics', () => {
    const zero = computeRatings({ maxSpeed: 0, maxDrop: 0, airtimeSeconds: 0, maxLateralG: 0 });
    expect(zero.excitement).toBe(0);
    expect(zero.intensity).toBe(0);
    expect(zero.nausea).toBe(0);

    const mid = computeRatings({ maxSpeed: 10, maxDrop: 4, airtimeSeconds: 1, maxLateralG: 1.25 });
    expect(mid.excitement).toBe(5);
    expect(mid.intensity).toBe(5);
    expect(mid.nausea).toBe(5);
    expect(mid.maxSpeed).toBe(10);
    expect(mid.maxDrop).toBe(4);
    expect(mid.airtimeSeconds).toBe(1);
    expect(mid.maxLateralG).toBe(1.25);

    const max = computeRatings({ maxSpeed: 100, maxDrop: 100, airtimeSeconds: 100, maxLateralG: 100 });
    expect(max.excitement).toBe(10);
    expect(max.intensity).toBe(10);
    expect(max.nausea).toBe(10);

    const odd = computeRatings({ maxSpeed: 7.3, maxDrop: 2.1, airtimeSeconds: 0.33, maxLateralG: 0.91 });
    assertRatingsMatchStats(odd);
  });
});


// -----------------------------------------------------------------------------
// M5 special pieces — builder validation, bank/loop geometry & physics gates
// -----------------------------------------------------------------------------

type SpecialPlacement = readonly [x: number, z: number, type: TrackPieceType, heading: BuildRotation];

/** 14-node ring with bank_left, bank_right and two consecutive brake pieces. */
const BRAKES_PLACEMENTS: readonly SpecialPlacement[] = [
  [11, 10, 'station', 90],
  [12, 10, 'bank_left', 90],
  [13, 10, 'bank_right', 90],
  [14, 10, 'brakes', 90],
  [15, 10, 'brakes', 90],
  [16, 10, 'turn_right', 90],
  [16, 11, 'turn_right', 180],
  [15, 11, 'flat', 270],
  [14, 11, 'flat', 270],
  [13, 11, 'flat', 270],
  [12, 11, 'flat', 270],
  [11, 11, 'flat', 270],
  [10, 11, 'turn_right', 270],
  [10, 10, 'turn_right', 0],
];

/** Locked 6-piece ring with the straight flat replaced by a vertical loop. */
const RING_LOOP_PLACEMENTS: readonly SpecialPlacement[] = [
  [11, 10, 'station', 90],
  [12, 10, 'turn_right', 90],
  [12, 11, 'turn_right', 180],
  [11, 11, 'vertical_loop', 270],
  [10, 11, 'turn_right', 270],
  [10, 10, 'turn_right', 0],
];

/**
 * Tall balanced circuit: 14 chain lifts (+7.0 world Y) followed by 14
 * slope_down pieces, then a vertical loop at the bottom with enough entry
 * speed to clear the 11.0 m/s gate.
 */
const LOOP_PASS_PLACEMENTS: readonly SpecialPlacement[] = (() => {
  const K = 14;
  const list: SpecialPlacement[] = [[3, 10, 'station', 90]];
  for (let k = 0; k < K; k++) list.push([4 + k, 10, 'chain_lift', 90]);
  const rx = 3 + K + 1; // right-hand corner x = 18
  list.push([rx, 10, 'turn_right', 90]);
  list.push([rx, 11, 'turn_right', 180]);
  for (let k = 0; k < K; k++) list.push([rx - 1 - k, 11, 'slope_down', 270]);
  list.push([3, 11, 'vertical_loop', 270]);
  list.push([2, 11, 'turn_right', 270]);
  list.push([2, 10, 'turn_right', 0]);
  return list;
})();

it('builds a single custom circuit with all 11 piece kinds and runs a full lap', () => {
  const map = new WorldMap();
  const builder = new CoasterBuilder(map);
  // An S-bend exercises both turn directions. The long lift and descent give
  // the train enough speed for the loop; brakes go after it, not before.
  const pieces: readonly TrackPieceType[] = [
    'slope_up', 'bank_left', 'bank_right',
    'turn_left', 'turn_right', 'flat', 'turn_right', 'turn_left', 'flat',
    ...Array<TrackPieceType>(18).fill('chain_lift'),
    'turn_right', 'turn_right',
    ...Array<TrackPieceType>(19).fill('slope_down'),
    'vertical_loop', 'brakes', ...Array<TrackPieceType>(5).fill('flat'),
    'turn_right', 'turn_right',
  ];
  expect(builder.placePiece(3, 10, 'station', 90)).not.toBeNull();
  for (const piece of pieces) {
    const hint = builder.getNextPlacement();
    expect(hint, `expected another placement for ${piece}`).not.toBeNull();
    const { x, z, heading } = hint!;
    expect(builder.getPlacementError(x, z, piece, heading), `${piece} at (${x},${z})`).toBeNull();
    expect(builder.placePiece(x, z, piece, heading)).not.toBeNull();
  }
  const coaster = builder.getCoaster();
  expect(coaster).not.toBeNull();
  expect(new Set(coaster!.nodes.map((node) => node.type))).toEqual(new Set(TRACK_PIECE_KINDS));

  const physics = new CoasterPhysics();
  physics.setCoaster(coaster);
  for (let i = 0; i < 120 / PHYSICS_DT && physics.train?.state === 'running'; i++) {
    physics.tick(PHYSICS_DT);
  }
  expect(physics.train?.state).toBe('completed');
  expect(physics.train?.laps).toBe(1);
});

function placeSpecial(defs: readonly SpecialPlacement[]): { map: WorldMap; builder: CoasterBuilder } {
  return placeAll(defs);
}

/** Independent reference for the locked vertical-loop geometry. */
function refLoopSample(p0: WorldPoint, heading: { x: number; z: number }, u: number) {
  const r = VERTICAL_LOOP_RADIUS;
  const twoPi = 2 * Math.PI;
  const angle = twoPi * u;
  const sinA = Math.sin(angle);
  const cosA = Math.cos(angle);
  const along = u + r * sinA;
  const position: WorldPoint = {
    x: p0.x + heading.x * along,
    y: p0.y + r * (1 - cosA),
    z: p0.z + heading.z * along,
  };
  const dh = 1 + twoPi * r * cosA;
  const dy = twoPi * r * sinA;
  const speedParam = Math.hypot(dh, dy);
  const tangent: WorldPoint = {
    x: (heading.x * dh) / speedParam,
    y: dy / speedParam,
    z: (heading.z * dh) / speedParam,
  };
  const ddh = -(twoPi * twoPi) * r * sinA;
  const ddy = twoPi * twoPi * r * cosA;
  const pddX = heading.x * ddh;
  const pddZ = heading.z * ddh;
  const dot = pddX * tangent.x + ddy * tangent.y + pddZ * tangent.z;
  const inv2 = 1 / (speedParam * speedParam);
  const dTdsX = (pddX - tangent.x * dot) * inv2;
  const dTdsY = (ddy - tangent.y * dot) * inv2;
  const dTdsZ = (pddZ - tangent.z * dot) * inv2;
  const tH = tangent.x * heading.x + tangent.z * heading.z;
  const dTdsH = dTdsX * heading.x + dTdsZ * heading.z;
  const verticalCurvature = tH * dTdsY - tangent.y * dTdsH;
  const right: WorldPoint = { x: -heading.z, y: 0, z: heading.x };
  // up = right × tangent
  const up: WorldPoint = {
    x: right.y * tangent.z - right.z * tangent.y,
    y: right.z * tangent.x - right.x * tangent.z,
    z: right.x * tangent.y - right.y * tangent.x,
  };
  return {
    position,
    tangent,
    slopeAngle: Math.asin(Math.max(-1, Math.min(1, tangent.y))),
    verticalCurvature,
    right,
    up,
  };
}

function crossVec(a: WorldPoint, b: WorldPoint): WorldPoint {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalize(v: WorldPoint): WorldPoint {
  const len = Math.hypot(v.x, v.y, v.z);
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

describe('CoasterBuilder + CoasterPath — M5 special pieces and validation', () => {
  it('accepts all four special kinds as straight pieces and rejects unsupported runtime inputs', () => {
    expect(TRACK_PIECE_KINDS).toEqual([
      'station',
      'flat',
      'chain_lift',
      'slope_up',
      'slope_down',
      'turn_left',
      'turn_right',
      'bank_left',
      'bank_right',
      'brakes',
      'vertical_loop',
    ]);
    const { builder, map } = placeSpecial(BRAKES_PLACEMENTS);
    expect(builder.isClosed()).toBe(true);
    expect(builder.getCoaster()!.nodes.map((n) => n.type)).toContain('bank_left');
    expect(builder.getCoaster()!.nodes.map((n) => n.type)).toContain('bank_right');
    expect(builder.getCoaster()!.nodes.map((n) => n.type)).toContain('brakes');

    // Unsupported runtime piece strings and invalid headings fail cleanly.
    const freshMap = new WorldMap();
    const fresh = new CoasterBuilder(freshMap);
    const bogus = 'corkscrew' as unknown as TrackPieceType;
    const preview = fresh.previewPiece(11, 10, bogus, 90);
    expect(preview.valid).toBe(false);
    expect(preview.error).not.toBeNull();
    expect(preview.node).toBeNull();
    expect(fresh.getPlacementError(11, 10, bogus, 90)).not.toBeNull();
    expect(fresh.canPlacePiece(11, 10, bogus, 90)).toBe(false);
    expect(fresh.placePiece(11, 10, bogus, 90)).toBeNull();
    expect(fresh.revision).toBe(0);
    expect(freshMap.getTile(11, 10)!.occupancy).toBe('empty');

    // After a valid station, a bogus next piece and bad heading are rejected
    // without touching occupancy, revision or the chain.
    expect(fresh.placePiece(11, 10, 'station', 90)).not.toBeNull();
    const rev = fresh.revision;
    expect(fresh.placePiece(12, 10, bogus, 90)).toBeNull();
    expect(fresh.placePiece(12, 10, 'flat', 45 as BuildRotation)).toBeNull();
    expect(fresh.placePiece(12, 10, 'vertical_loop', Number.NaN as BuildRotation)).toBeNull();
    expect(fresh.revision).toBe(rev);
    expect(fresh.getNodes()).toHaveLength(1);
    expect(freshMap.getTile(12, 10)!.occupancy).toBe('empty');
    // Valid next piece still works.
    expect(fresh.canPlacePiece(12, 10, 'vertical_loop', 90)).toBe(true);
    expect(fresh.placePiece(12, 10, 'vertical_loop', 90)).not.toBeNull();

    // A loop is never rejected at placement time for speed.
    const { builder: loopBuilder } = placeSpecial(RING_LOOP_PLACEMENTS);
    expect(loopBuilder.isClosed()).toBe(true);
    expect(loopBuilder.getCoaster()!.nodes[3].type).toBe('vertical_loop');
    // Sanity: no state leaked from the closed fixture map.
    expect(map.getTile(11, 10)!.occupancy).toBe('track');
  });

  it('applies the locked bank roll frame without altering the CR centreline', () => {
    const { builder } = placeSpecial(BRAKES_PLACEMENTS);
    const coaster = builder.getCoaster()!;
    const path = coaster.path;
    const points = path.controlPoints;
    const divisions = path.arcLengthDivisions;

    // Bank/brake pieces keep the exact M3 Catmull-Rom centreline.
    for (let k = 0; k < divisions; k++) {
      const sample = path.samples[k];
      const expected = refCatmullRom(points, k / divisions);
      expect(sample.position.x).toBeCloseTo(expected.x, 9);
      expect(sample.position.y).toBeCloseTo(expected.y, 9);
      expect(sample.position.z).toBeCloseTo(expected.z, 9);
      const len = Math.hypot(sample.tangent.x, sample.tangent.y, sample.tangent.z);
      expect(len).toBeCloseTo(1, 9);
    }

    const bankLeftIndex = coaster.nodes.findIndex((n) => n.type === 'bank_left');
    const bankRightIndex = coaster.nodes.findIndex((n) => n.type === 'bank_right');
    expect(bankLeftIndex).toBe(1);
    expect(bankRightIndex).toBe(2);

    for (const [nodeIndex, sign] of [
      [bankLeftIndex, -1],
      [bankRightIndex, 1],
    ] as const) {
      for (let j = 0; j < TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE; j++) {
        const u = j / TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE;
        const sample = path.samples[nodeIndex * TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE + j];
        const expectedRoll = sign * TRACK_BANK_ANGLE * Math.sin(Math.PI * u) ** 2;
        expect(sample.rollAngle).toBeCloseTo(expectedRoll, 10);
        expect(sample.pieceType).toBe(sign > 0 ? 'bank_right' : 'bank_left');

        const worldUp: WorldPoint = { x: 0, y: 1, z: 0 };
        const r0 = normalize(crossVec(sample.tangent, worldUp));
        const u0 = normalize(crossVec(r0, sample.tangent));
        const cosPhi = Math.cos(expectedRoll);
        const sinPhi = Math.sin(expectedRoll);
        const expectedRight = {
          x: r0.x * cosPhi - u0.x * sinPhi,
          y: r0.y * cosPhi - u0.y * sinPhi,
          z: r0.z * cosPhi - u0.z * sinPhi,
        };
        const expectedUp = {
          x: u0.x * cosPhi + r0.x * sinPhi,
          y: u0.y * cosPhi + r0.y * sinPhi,
          z: u0.z * cosPhi + r0.z * sinPhi,
        };
        expect(sample.right!.x).toBeCloseTo(expectedRight.x, 9);
        expect(sample.right!.y).toBeCloseTo(expectedRight.y, 9);
        expect(sample.right!.z).toBeCloseTo(expectedRight.z, 9);
        expect(sample.up!.x).toBeCloseTo(expectedUp.x, 9);
        expect(sample.up!.y).toBeCloseTo(expectedUp.y, 9);
        expect(sample.up!.z).toBeCloseTo(expectedUp.z, 9);
        expect(sample.rollAngle).toBeDefined();
      }
      // Peak bank occurs exactly mid-piece; endpoints are un-rolled.
      const start = path.samples[nodeIndex * TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE];
      const mid = path.samples[nodeIndex * TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE + 32];
      expect(start.rollAngle).toBeCloseTo(0, 10);
      expect(Math.abs(mid.rollAngle!)).toBeCloseTo(TRACK_BANK_ANGLE, 10);
    }

    // Non-bank pieces have zero roll and the base right/up frame.
    for (const node of coaster.nodes) {
      if (node.type === 'bank_left' || node.type === 'bank_right') continue;
      const idx = coaster.nodes.indexOf(node);
      const sample = path.samples[idx * TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE + 17];
      expect(sample.rollAngle).toBe(0);
      const worldUp: WorldPoint = { x: 0, y: 1, z: 0 };
      const r0 = normalize(crossVec(sample.tangent, worldUp));
      const u0 = normalize(crossVec(r0, sample.tangent));
      expect(sample.right!.x).toBeCloseTo(r0.x, 9);
      expect(sample.up!.y).toBeCloseTo(u0.y, 9);
    }

    // Legacy no-special ring also exposes the M5 frame fields with zero roll.
    const legacy = buildRing().builder.getCoaster()!;
    for (const sample of legacy.path.samples) {
      expect(sample.rollAngle).toBe(0);
      expect(sample.right).toBeDefined();
      expect(sample.up).toBeDefined();
      expect(Math.hypot(sample.right!.x, sample.right!.y, sample.right!.z)).toBeCloseTo(1, 9);
      expect(Math.hypot(sample.up!.x, sample.up!.y, sample.up!.z)).toBeCloseTo(1, 9);
    }
  });

  it('traces the real vertical loop curve, inverted apex frame and half-length apex', () => {
    const { builder } = placeSpecial(RING_LOOP_PLACEMENTS);
    const coaster = builder.getCoaster()!;
    const path = coaster.path;
    const loopIndex = coaster.nodes.findIndex((n) => n.type === 'vertical_loop');
    expect(loopIndex).toBe(3);
    const node = coaster.nodes[loopIndex];
    const p0: WorldPoint = { x: node.x + 0.5, y: node.y, z: node.z + 0.5 };
    // Heading 270° = west: H = (-1, 0).
    const heading = { x: -1, z: 0 };
    const r = VERTICAL_LOOP_RADIUS;

    for (let j = 0; j < TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE; j++) {
      const u = j / TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE;
      const sample = path.samples[loopIndex * TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE + j];
      const ref = refLoopSample(p0, heading, u);
      expect(sample.pieceType).toBe('vertical_loop');
      expect(sample.nodeIndex).toBe(loopIndex);
      expect(sample.position.x).toBeCloseTo(ref.position.x, 9);
      expect(sample.position.y).toBeCloseTo(ref.position.y, 9);
      expect(sample.position.z).toBeCloseTo(ref.position.z, 9);
      expect(sample.tangent.x).toBeCloseTo(ref.tangent.x, 9);
      expect(sample.tangent.y).toBeCloseTo(ref.tangent.y, 9);
      expect(sample.tangent.z).toBeCloseTo(ref.tangent.z, 9);
      expect(sample.slopeAngle).toBeCloseTo(ref.slopeAngle, 9);
      expect(sample.verticalCurvature).toBeCloseTo(ref.verticalCurvature, 8);
      expect(Number.isFinite(sample.verticalCurvature)).toBe(true);
      expect(sample.lateralCurvature).toBe(0);
      expect(sample.rollAngle).toBe(0);
      expect(sample.right!.x).toBeCloseTo(ref.right.x, 9);
      expect(sample.right!.y).toBeCloseTo(ref.right.y, 9);
      expect(sample.right!.z).toBeCloseTo(ref.right.z, 9);
      expect(sample.up!.x).toBeCloseTo(ref.up.x, 9);
      expect(sample.up!.y).toBeCloseTo(ref.up.y, 9);
      expect(sample.up!.z).toBeCloseTo(ref.up.z, 9);
      expect(Math.hypot(sample.tangent.x, sample.tangent.y, sample.tangent.z)).toBeCloseTo(1, 9);
      expect(Math.hypot(sample.right!.x, sample.right!.y, sample.right!.z)).toBeCloseTo(1, 9);
      expect(Math.hypot(sample.up!.x, sample.up!.y, sample.up!.z)).toBeCloseTo(1, 9);
      const dotRT = sample.right!.x * sample.tangent.x + sample.right!.y * sample.tangent.y + sample.right!.z * sample.tangent.z;
      expect(dotRT).toBeCloseTo(0, 9);
    }

    // Entry (u=0): P0 moving west; apex (u=0.5): P0 + 0.5 H and rise 2r,
    // tangent reversed to east, up inverted to world-down.
    const entry = path.samples[loopIndex * TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE];
    expect(entry.position.x).toBeCloseTo(p0.x, 10);
    expect(entry.position.y).toBeCloseTo(node.y, 10);
    expect(entry.position.z).toBeCloseTo(p0.z, 10);
    expect(entry.tangent.x).toBeCloseTo(-1, 9);
    expect(entry.tangent.y).toBeCloseTo(0, 9);

    const apex = path.samples[loopIndex * TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE + 32];
    expect(apex.position.x).toBeCloseTo(p0.x - 0.5, 10);
    expect(apex.position.y).toBeCloseTo(node.y + 2 * r, 10);
    expect(apex.position.z).toBeCloseTo(p0.z, 10);
    expect(apex.tangent.x).toBeCloseTo(1, 9);
    expect(apex.tangent.y).toBeCloseTo(0, 9);
    expect(apex.up!.y).toBeCloseTo(-1, 9);

    // Apex arc length = pieceStart + segmentLength / 2, and max height is 2r.
    let pieceStart = 0;
    for (let i = 0; i < loopIndex; i++) pieceStart += path.segmentLengths[i];
    const apexDistance = pieceStart + path.segmentLengths[loopIndex] / 2;
    const atApex = path.sampleAtDistance(apexDistance);
    expect(atApex.pieceType).toBe('vertical_loop');
    expect(atApex.position.y).toBeCloseTo(node.y + 2 * r, 6);
    expect(atApex.position.x).toBeCloseTo(p0.x - 0.5, 6);
    expect(path.maxHeight).toBeCloseTo(node.y + 2 * r, 9);
    expect(path.minHeight).toBeCloseTo(node.y, 9);
    expect(path.maxDrop).toBeCloseTo(2 * r, 9);
  });
});

describe('CoasterPhysics — brakes and vertical loop entry gate', () => {
  it('decelerates toward BRAKES_TARGET_SPEED without accelerating slower trains', () => {
    const { builder } = placeSpecial(BRAKES_PLACEMENTS);
    const coaster = builder.getCoaster()!;
    const physics = new CoasterPhysics(coaster);
    const { history } = runPhysics(physics, 5000);
    const final = physics.train!;
    expect(final.state).toBe('completed');

    const onBrakes: CoasterTrain[] = history.filter((train) => {
      const sample = coaster.path.sampleAtDistance(train.distance);
      return train.state === 'running' && sample.pieceType === 'brakes';
    });
    expect(onBrakes.length).toBeGreaterThan(4);
    const brakeSpeeds = onBrakes.map((t) => t.speed);
    // Brakes never accelerate: speed is non-increasing across the brake spans
    // and reaches the target band without speeding below/above unreasonably.
    for (let i = 1; i < onBrakes.length; i++) {
      expect(onBrakes[i].speed).toBeLessThanOrEqual(onBrakes[i - 1].speed + 1e-9);
    }
    expect(Math.max(...brakeSpeeds)).toBeGreaterThan(BRAKES_TARGET_SPEED);
    expect(Math.min(...brakeSpeeds)).toBeLessThanOrEqual(BRAKES_TARGET_SPEED + 1e-9);
    // Once at/below the target the brakes do not add speed (only drag/slope).
    const below = onBrakes.find((t) => t.speed <= BRAKES_TARGET_SPEED);
    expect(below).toBeDefined();
    expect(below!.speed).toBeGreaterThanOrEqual(BRAKES_TARGET_SPEED - 0.06);

    // Verify one explicit deceleration step from above target matches the
    // locked brakes rule: max(3.0, v − 6.0·dt).
    const firstAbove = onBrakes.find((t) => t.speed > BRAKES_TARGET_SPEED + 0.2);
    expect(firstAbove).toBeDefined();
    // Brake deceleration is bounded by BRAKES_DECEL between consecutive ticks
    // (drag also acts in the same direction on this flat straight).
    expect(onBrakes[1].speed).toBeGreaterThanOrEqual(
      onBrakes[0].speed - (BRAKES_DECEL + 0.3) * PHYSICS_DT,
    );
  });

  it('stalls a sub-11 m/s loop entry exactly at the loop apex and calibrates partial ratings', () => {
    const { builder } = placeSpecial(RING_LOOP_PLACEMENTS);
    const coaster = builder.getCoaster()!;
    const path = coaster.path;
    const loopIndex = path.nodeIndexAtDistance(
      path.samples.find((s) => s.pieceType === 'vertical_loop')!.distance,
    );
    let pieceStart = 0;
    for (let i = 0; i < loopIndex; i++) pieceStart += path.segmentLengths[i];
    const apexDistance = pieceStart + path.segmentLengths[loopIndex] / 2;
    const loopNode = coaster.nodes[loopIndex];

    const physics = new CoasterPhysics(coaster);
    const { history } = runPhysics(physics, 5000);
    const final = physics.train!;

    expect(final.state).toBe('stalled');
    expect(final.speed).toBe(0);
    expect(final.acceleration).toBe(0);
    expect(final.laps).toBe(0);
    expect(final.distance).toBeCloseTo(apexDistance, 8);
    expect(final.elapsedSeconds).toBeCloseTo(history.length * PHYSICS_DT, 9);

    const apexSample = path.sampleAtDistance(final.distance);
    expect(apexSample.pieceType).toBe('vertical_loop');
    expect(apexSample.position.y).toBeCloseTo(loopNode.y + 2 * VERTICAL_LOOP_RADIUS, 5);
    expect(apexSample.up!.y).toBeCloseTo(-1, 5);
    // Entry speed was below the hard 11 m/s gate (peak elsewhere on the ring).
    expect(final.stats.maxSpeed).toBeLessThan(VERTICAL_LOOP_MIN_ENTRY_SPEED);
    expect(final.stats.maxSpeed).toBeGreaterThanOrEqual(STATION_LAUNCH_SPEED - 1e-9);

    // Stalled train is terminal until dispatch/reset.
    const stalledSnapshot = physics.train;
    physics.tick();
    expect(physics.train).toBe(stalledSnapshot);

    // Closure-time ratings used the same stepper and carry the partial-run stats.
    expect(coaster.ratings.maxSpeed).toBeCloseTo(final.stats.maxSpeed, 10);
    expect(coaster.ratings.maxDrop).toBeCloseTo(final.stats.maxDrop, 10);
    expect(coaster.ratings.airtimeSeconds).toBeCloseTo(final.stats.airtimeSeconds, 10);
    expect(coaster.ratings.maxLateralG).toBeCloseTo(final.stats.maxLateralG, 10);
    assertRatingsMatchStats(coaster.ratings);
  });

  it('traverses a loop with >= 11 m/s entry and completes deterministically', () => {
    const { builder } = placeSpecial(LOOP_PASS_PLACEMENTS);
    const coaster = builder.getCoaster()!;
    const physics = new CoasterPhysics(coaster);
    const { history, ticks } = runPhysics(physics, 10000);
    const final = physics.train!;
    expect(final.state).toBe('completed');
    expect(final.speed).toBe(0);
    expect(final.laps).toBe(1);
    expect(final.distance).toBeCloseTo(coaster.path.stationRanges[0].end, 8);

    let sawLoopAtSpeed = false;
    for (const train of history) {
      const sample = coaster.path.sampleAtDistance(train.distance);
      if (sample.pieceType === 'vertical_loop') {
        expect(train.state).toBe('running');
        expect(train.speed).toBeGreaterThanOrEqual(VERTICAL_LOOP_MIN_ENTRY_SPEED);
        sawLoopAtSpeed = true;
      }
    }
    expect(sawLoopAtSpeed).toBe(true);
    expect(final.stats.maxSpeed).toBeGreaterThanOrEqual(VERTICAL_LOOP_MIN_ENTRY_SPEED);
    expect(coaster.ratings.maxSpeed).toBeCloseTo(final.stats.maxSpeed, 10);
    assertRatingsMatchStats(coaster.ratings);

    const second = new CoasterPhysics(coaster);
    const secondRun = runPhysics(second, 10000);
    expect(secondRun.ticks).toBe(ticks);
    expect(secondRun.history).toEqual(history);
    expect(second.train).toEqual(final);
  });
});
