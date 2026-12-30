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
  CHAIN_LIFT_MIN_SPEED,
  ELEVATION_UNIT,
  GRID_SIZE,
  PHYSICS_DT,
  RATINGS_SIM_MAX_SECONDS,
  STATION_BRAKE_DECEL,
  STATION_LAUNCH_SPEED,
  TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE,
  TRACK_CLEARANCE_Y,
  TRAIN_CAR_COUNT,
  TRAIN_CAR_SPACING,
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
