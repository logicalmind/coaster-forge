/**
 * CoasterForge — Manual builder rideability advisories and guarded closure
 * =============================================================================
 * Covers the additive manual-builder rideability APIs on `CoasterBuilder`:
 *  - open-chain advisory warnings (`getRideabilityWarning`) for slow loops and
 *    ordinary uphill stalls, including no-op/cache/revision behavior;
 *  - guarded closing-piece preview/placement (`previewRideablePiece`,
 *    `placeRideablePiece`) that blocks only non-completing closures, reports
 *    the exact fixed-step cause (with real below-11 loop entry speed), and
 *    mutates no builder/map state on rejection;
 *  - open pieces are never blocked and `rideabilityIssue` stays null for them;
 *  - viable loop/lift circuits close normally;
 *  - ordinary `placePiece`/`previewPiece`, saves and blueprint placement stay
 *    unchanged, and the concrete fleet unit exposes the manual APIs;
 *  - draft-prefix seam guard, honest timeout classification, and length-scaled
 *    exact-test budget.
 *
 * Pure Vitest: no DOM, no Three.js, no randomness.
 */
import { describe, expect, it } from 'vitest';
import {
  STATION_LAUNCH_SPEED,
  VERTICAL_LOOP_MIN_ENTRY_SPEED,
  type BuildRotation,
  type CoasterBlueprint,
  type TrackNode,
  type TrackPieceType,
} from '../src/core/types.ts';
import { WorldMap } from '../src/core/grid/WorldMap.ts';
import { CoasterBuilder } from '../src/core/coaster/CoasterBuilder.ts';
import {
  CoasterPhysics,
  evaluateRideability,
} from '../src/core/coaster/CoasterPhysics.ts';
import { buildCoasterPath } from '../src/core/coaster/CoasterPath.ts';
import { CoasterFleet } from '../src/core/coaster/CoasterFleet.ts';
import { BlueprintCatalog } from '../src/core/coaster/BlueprintCatalog.ts';
import { EconomyManager } from '../src/core/economy/EconomyManager.ts';

type Placement = readonly [x: number, z: number, type: TrackPieceType, heading: BuildRotation];

/** Flat 6-piece ring whose vertical loop enters well below the 11 m/s gate. */
const LOOP_RING: readonly Placement[] = [
  [11, 10, 'station', 90],
  [12, 10, 'turn_right', 90],
  [12, 11, 'turn_right', 180],
  [11, 11, 'vertical_loop', 270],
  [10, 11, 'turn_right', 270],
  [10, 10, 'turn_right', 0],
];

/** Balanced ring with one chain lift and one slope down: a viable ordinary lift. */
const LIFT_RING: readonly Placement[] = [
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

/** Tall balanced ring with four uphill pieces: the test train stalls uphill. */
const UPHILL_STALL_RING: readonly Placement[] = [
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

/** Tall viable circuit whose bottom loop is entered above the 11 m/s gate. */
const LOOP_PASS: readonly Placement[] = (() => {
  const K = 14;
  const list: Placement[] = [[3, 10, 'station', 90]];
  for (let k = 0; k < K; k++) list.push([4 + k, 10, 'chain_lift', 90]);
  const rx = 3 + K + 1; // 18
  list.push([rx, 10, 'turn_right', 90]);
  list.push([rx, 11, 'turn_right', 180]);
  for (let k = 0; k < K; k++) list.push([rx - 1 - k, 11, 'slope_down', 270]);
  list.push([3, 11, 'vertical_loop', 270]);
  list.push([2, 11, 'turn_right', 270]);
  list.push([2, 10, 'turn_right', 0]);
  return list;
})();

function placeAll(
  defs: readonly Placement[],
  useRideable: boolean,
): { map: WorldMap; builder: CoasterBuilder } {
  const map = new WorldMap();
  const builder = new CoasterBuilder(map);
  for (const [x, z, type, heading] of defs) {
    const node = useRideable
      ? builder.placeRideablePiece(x, z, type, heading)
      : builder.placePiece(x, z, type, heading);
    expect(node, `${type} at (${x},${z})`).not.toBeNull();
  }
  return { map, builder };
}

describe('CoasterBuilder rideability advisories and guarded closure', () => {
  it('warns about a slow vertical loop on an open draft with the real entry speed', () => {
    const map = new WorldMap();
    const builder = new CoasterBuilder(map);

    // Previewing an open (non-closing) candidate never reports an issue.
    const openPreview = builder.previewRideablePiece(11, 10, 'station', 90);
    expect(openPreview.valid).toBe(true);
    expect(openPreview.closesCircuit).toBe(false);
    expect(openPreview.rideabilityIssue).toBeNull();
    expect(builder.getRideabilityWarning()).toBeNull();

    for (let i = 0; i < LOOP_RING.length - 1; i++) {
      const [x, z, type, heading] = LOOP_RING[i];
      // Every open piece is allowed, including the loop itself.
      const preview = builder.previewRideablePiece(x, z, type, heading);
      expect(preview.valid).toBe(true);
      expect(preview.rideabilityIssue).toBeNull();
      expect(builder.placeRideablePiece(x, z, type, heading)).not.toBeNull();
      if (i < 3) expect(builder.getRideabilityWarning()).toBeNull();
    }
    expect(builder.isClosed()).toBe(false);
    expect(builder.getCoaster()).toBeNull();

    // Advisory is available no later than after the penultimate piece.
    const warning = builder.getRideabilityWarning();
    expect(warning).not.toBeNull();
    expect(warning!.kind).toBe('loop-too-slow');
    if (warning!.kind !== 'loop-too-slow') throw new Error('unreachable');
    expect(warning!.tile).toEqual({ x: 11, z: 11 });
    expect(Number.isFinite(warning!.entrySpeed)).toBe(true);
    expect(warning!.entrySpeed).toBeGreaterThan(0);
    expect(warning!.entrySpeed).toBeLessThan(VERTICAL_LOOP_MIN_ENTRY_SPEED);
    expect(warning!.entrySpeed).toBeLessThanOrEqual(STATION_LAUNCH_SPEED + 1e-9);
    // Never the zeroed apex speed.
    expect(warning!.entrySpeed).not.toBe(0);

    // Cached per builder revision (same frozen object for repeated frame reads).
    expect(builder.getRideabilityWarning()).toBe(warning);
    expect(builder.revision).toBe(LOOP_RING.length - 1);
  });

  it('warns about an ordinary uphill stall on a draft and refreshes after undo', () => {
    const map = new WorldMap();
    const builder = new CoasterBuilder(map);
    let warning = null as ReturnType<CoasterBuilder['getRideabilityWarning']>;

    for (let i = 0; i < UPHILL_STALL_RING.length - 1; i++) {
      const [x, z, type, heading] = UPHILL_STALL_RING[i];
      // The uphill pieces are open pieces: preview has no issue, placement is allowed.
      const preview = builder.previewRideablePiece(x, z, type, heading);
      expect(preview.valid).toBe(true);
      expect(preview.rideabilityIssue).toBeNull();
      expect(builder.placeRideablePiece(x, z, type, heading)).not.toBeNull();
      warning = builder.getRideabilityWarning();
      if (i >= 4) break;
    }

    expect(warning).not.toBeNull();
    expect(warning!.kind).toBe('uphill-stall');
    expect(warning!.tile).toEqual({ x: 14, z: 10 });
    expect('entrySpeed' in warning!).toBe(false);

    // Undo reverts to the prefix revision, so the stale cached warning clears.
    const removed = builder.undo();
    expect(removed).not.toBeNull();
    expect(builder.getRideabilityWarning()).toBeNull();

    // Ordinary `placePiece` is still unrestricted for blueprints/saves/fixtures.
    const startMap = new WorldMap();
    const ordinary = new CoasterBuilder(startMap);
    for (const [x, z, type, heading] of UPHILL_STALL_RING) {
      expect(ordinary.placePiece(x, z, type, heading)).not.toBeNull();
    }
    expect(ordinary.isClosed()).toBe(true);
    expect(ordinary.getCoaster()).not.toBeNull();
  });

  it('blocks a non-completing closure consistently without any mutation', () => {
    const { map, builder } = placeAll(LOOP_RING.slice(0, -1), true);
    const closing = LOOP_RING[LOOP_RING.length - 1];
    const [cx, cz, ctype, cheading] = closing;

    const nodesBefore = builder.getNodes().map((n) => ({ ...n }));
    const builderRevBefore = builder.revision;
    const mapRevBefore = map.revision;
    const hintBefore = builder.getNextPlacement();
    const tileBefore = map.getTile(cx, cz)!;
    expect(tileBefore.occupancy).toBe('empty');
    expect(tileBefore.surface).not.toBe('water');

    // Ordinary API still considers this a valid closure.
    const ordinaryPreview = builder.previewPiece(cx, cz, ctype, cheading);
    expect(ordinaryPreview.valid).toBe(true);
    expect(ordinaryPreview.closesCircuit).toBe(true);
    expect(ordinaryPreview.error).toBeNull();
    expect(builder.getPlacementError(cx, cz, ctype, cheading)).toBeNull();
    expect(builder.canPlacePiece(cx, cz, ctype, cheading)).toBe(true);

    // Guarded preview rejects the closure but preserves ghost geometry.
    const preview = builder.previewRideablePiece(cx, cz, ctype, cheading);
    expect(preview.valid).toBe(false);
    expect(preview.closesCircuit).toBe(false);
    expect(preview.error).toBeNull();
    expect(preview.node).toEqual({ x: cx, z: cz, y: 2, heading: cheading, type: ctype });
    expect(preview.points).toHaveLength(2);
    expect(preview.clearance).toBe(0);
    expect(preview.rideabilityIssue).not.toBeNull();
    expect(preview.rideabilityIssue!.kind).toBe('loop-too-slow');
    if (preview.rideabilityIssue!.kind !== 'loop-too-slow') throw new Error('unreachable');
    expect(preview.rideabilityIssue!.tile).toEqual({ x: 11, z: 11 });
    expect(preview.rideabilityIssue!.entrySpeed).toBeGreaterThan(0);
    expect(preview.rideabilityIssue!.entrySpeed).toBeLessThan(VERTICAL_LOOP_MIN_ENTRY_SPEED);

    // Repeated previews use the cache and remain identical.
    const again = builder.previewRideablePiece(cx, cz, ctype, cheading);
    expect(again).toEqual(preview);
    expect(again.rideabilityIssue).toBe(preview.rideabilityIssue);

    // Blocked placement returns null and mutates neither builder nor map.
    expect(builder.placeRideablePiece(cx, cz, ctype, cheading)).toBeNull();
    expect(builder.isClosed()).toBe(false);
    expect(builder.getCoaster()).toBeNull();
    expect(builder.revision).toBe(builderRevBefore);
    expect(builder.getNodes().map((n) => ({ ...n }))).toEqual(nodesBefore);
    expect(builder.getNextPlacement()).toEqual(hintBefore);
    expect(map.revision).toBe(mapRevBefore);
    expect(map.getTile(cx, cz)!.occupancy).toBe('empty');
    expect(builder.getRideabilityWarning()!.kind).toBe('loop-too-slow');

    // Ordinary closure still works afresh (existing fixtures/saves/blueprints).
    expect(builder.placePiece(cx, cz, ctype, cheading)).not.toBeNull();
    expect(builder.isClosed()).toBe(true);
    expect(builder.getCoaster()).not.toBeNull();
    expect(builder.getRideabilityWarning()).toBeNull();
  });

  it('accepts viable loop and ordinary lift closures through the guarded API', () => {
    for (const defs of [LIFT_RING, LOOP_PASS] as const) {
      const map = new WorldMap();
      const builder = new CoasterBuilder(map);
      for (let i = 0; i < defs.length; i++) {
        const [x, z, type, heading] = defs[i];
        const preview = builder.previewRideablePiece(x, z, type, heading);
        expect(preview.valid, `${type} preview at ${i}`).toBe(true);
        expect(preview.rideabilityIssue).toBeNull();
        if (i === defs.length - 1) {
          expect(preview.closesCircuit).toBe(true);
        }
        expect(builder.placeRideablePiece(x, z, type, heading)).not.toBeNull();
        expect(builder.getRideabilityWarning()).toBeNull();
      }
      expect(builder.isClosed()).toBe(true);
      const coaster = builder.getCoaster();
      expect(coaster).not.toBeNull();

      const physics = new CoasterPhysics(coaster);
      for (let tick = 0; tick < 5000 && physics.running; tick++) {
        physics.tick();
      }
      expect(physics.train!.state).toBe('completed');
      expect(physics.train!.laps).toBe(1);
    }
  });

  it('keeps save/import and blueprint placement compatible with ordinary closure', () => {
    // A failing ring closed through ordinary placePiece must still roundtrip a save.
    const { builder } = placeAll(LOOP_RING, false);
    expect(builder.isClosed()).toBe(true);
    const coaster = builder.getCoaster()!;
    expect(evaluateRideability(coaster.path)?.kind).toBe('loop-too-slow');
    const snapshot = builder.exportCoasterSnapshot();

    const restoredMap = new WorldMap();
    const restored = new CoasterBuilder(restoredMap);
    expect(restored.importCoasterSnapshot(snapshot)).toBe(true);
    expect(restored.isClosed()).toBe(true);
    expect(restored.getCoaster()!.id).toBe(coaster.id);
    expect(restored.getCoaster()!.nodes).toEqual(coaster.nodes);
    expect(restored.getCoaster()!.ratings).toEqual(coaster.ratings);
    expect(restored.getRideabilityWarning()).toBeNull();

    // Open drafts also roundtrip and recompute their advisory after import.
    const draft = placeAll(UPHILL_STALL_RING.slice(0, 5), false).builder;
    const draftWarning = draft.getRideabilityWarning();
    expect(draftWarning!.kind).toBe('uphill-stall');
    const draftRestored = new CoasterBuilder(new WorldMap());
    expect(draftRestored.importCoasterSnapshot(draft.exportCoasterSnapshot())).toBe(true);
    expect(draftRestored.getRideabilityWarning()).toEqual(draftWarning);

    // Blueprint placement still uses ordinary placePiece even when the blueprint's
    // circuit fails rideability (here a slow loop ring).
    const catalog = new BlueprintCatalog();
    const reference = catalog.getBlueprint('meadow_runner')!;
    const loopBlueprint: CoasterBlueprint = {
      id: 'meadow_runner',
      name: 'Slow Loop Ring',
      description: 'compatibility fixture',
      estimatedCost: 1180,
      ratings: reference.ratings,
      relativeNodes: [
        { dx: 0, dz: 0, type: 'station', heading: 90 },
        { dx: 1, dz: 0, type: 'turn_right', heading: 90 },
        { dx: 1, dz: 1, type: 'turn_right', heading: 180 },
        { dx: 0, dz: 1, type: 'vertical_loop', heading: 270 },
        { dx: -1, dz: 1, type: 'turn_right', heading: 270 },
        { dx: -1, dz: 0, type: 'turn_right', heading: 0 },
      ],
    };
    expect(catalog.validateBlueprint(loopBlueprint).valid).toBe(true);
    const bpMap = new WorldMap();
    const bpBuilder = new CoasterBuilder(bpMap);
    const result = catalog.place(loopBlueprint, { x: 16, z: 16 }, 0, {
      map: bpMap,
      builder: bpBuilder,
      economy: new EconomyManager(),
    });
    expect(result.ok).toBe(true);
    expect(result.error).toBeNull();
    expect(bpBuilder.isClosed()).toBe(true);
    expect(result.coaster).not.toBeNull();
    expect(evaluateRideability(result.coaster!.path)?.kind).toBe('loop-too-slow');
  });

  it('bounds draft warnings to the placed prefix and classifies timeouts honestly', () => {
    // Synthetic path whose real prefix is safe, while the virtual wrap from the
    // last node back to the high station climbs steeply and stalls.
    const seamPath = buildCoasterPath([
      { x: 11, z: 10, y: 10, heading: 90, type: 'station' },
      { x: 12, z: 10, y: 10, heading: 90, type: 'flat' },
      { x: 13, z: 10, y: 10, heading: 90, type: 'flat' },
      { x: 13, z: 11, y: 10, heading: 180, type: 'flat' },
      { x: 12, z: 11, y: 10, heading: 270, type: 'flat' },
      { x: 11, z: 11, y: -10, heading: 270, type: 'slope_down' },
    ]);
    expect(evaluateRideability(seamPath)?.kind).toBe('uphill-stall');
    const prefixEnd = seamPath.length - seamPath.segmentLengths[5];
    expect(evaluateRideability(seamPath, { prefixEnd })).toBeNull();

    // A powered ring with no station never completes: it must report an honest
    // test-timeout (not a stall) within the deterministic length-scaled budget.
    const poweredRing: TrackNode[] = [
      { x: 11, z: 10, y: 2, heading: 90, type: 'chain_lift' },
      { x: 12, z: 10, y: 2, heading: 90, type: 'chain_lift' },
      { x: 13, z: 10, y: 2, heading: 90, type: 'chain_lift' },
      { x: 13, z: 11, y: 2, heading: 180, type: 'chain_lift' },
      { x: 12, z: 11, y: 2, heading: 270, type: 'chain_lift' },
      { x: 11, z: 11, y: 2, heading: 270, type: 'chain_lift' },
    ];
    const timeoutPath = buildCoasterPath(poweredRing);
    const timeout = evaluateRideability(timeoutPath);
    expect(timeout).not.toBeNull();
    expect(timeout!.kind).toBe('test-timeout');
    expect(timeout!.entrySpeed).toBeNull();
    expect(timeout!.nodeIndex).toBeGreaterThanOrEqual(0);
    expect(timeout!.nodeIndex).toBeLessThan(poweredRing.length);
  });

  it('exposes the concrete manual builder APIs through CoasterFleet units', () => {
    const fleet = new CoasterFleet(new WorldMap(), new EconomyManager());
    const active = fleet.getActiveUnit();
    expect(typeof active.builder.previewRideablePiece).toBe('function');
    expect(typeof active.builder.placeRideablePiece).toBe('function');
    expect(typeof active.builder.getRideabilityWarning).toBe('function');
    expect(fleet.getUnits()[0].builder).toBe(active.builder);
    // Fresh empty draft has no advisory.
    expect(active.builder.getRideabilityWarning()).toBeNull();
  });
});
