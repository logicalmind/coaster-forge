/**
 * CoasterRenderer — spline rails, ties, supports, ghost & train for the
 * Milestone 3 coaster builder (docs/SPEC.md §3, AGENTS.md §2 Lane 2).
 *
 * Consumes ONLY the renderer-local `CoasterRenderView` (an extension of the
 * locked `CoasterView` contract adding `getNodes()` so the placed chain stays
 * visible while it is still open) plus the read-only `WorldMap` surface for
 * terrain-grounded supports. Nothing here mutates core state.
 *
 * Spline contract (src/core/types.ts, "spline conventions", locked):
 *  - control points are the node centres (x + 0.5, node.y, z + 0.5);
 *  - closed circuits use exactly
 *      `new THREE.CatmullRomCurve3(points, true, TRACK_CURVE_TYPE,
 *        TRACK_CURVE_TENSION)`
 *    with `arcLengthDivisions = TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE * n`
 *    (then `updateArcLengths()`), so `curve.getPointAt(d / length)` matches
 *    `coaster.path.sampleAtDistance(d).position`;
 *  - local frame from the tangent: F = tangent, R = norm(F × up),
 *    U = R × F; rails run at `position ± R * (TRACK_GAUGE / 2)`, cross-ties
 *    span along R, and car k sits at `path.sampleAtDistance(carDistances[k])`
 *    with axes (R, U, F).
 *
 * Rendering strategy:
 *  - rails: two TubeGeometrys following offset curves of the centreline;
 *  - cross-ties: InstancedMesh boxes spanning the gauge;
 *  - supports: InstancedMesh columns dropped vertically to the bilinear
 *    terrain height under each sample's (x, z);
 *  - ghost: translucent pad + guide line from `getPreview()`, green when
 *    valid / red when invalid / accent-blue when it closes the circuit, PLUS
 *    a piece-shaped ghost per candidate (see "piece-shaped ghost" below);
 *  - train: three oriented cars driven by the `CoasterTrain` snapshot.
 *
 * M5 special pieces (bank_left / bank_right / brakes / vertical_loop):
 *  - a CLOSED circuit whose nodes contain any special piece switches rails,
 *    ties and supports OFF the legacy CatmullRomCurve3 and ONTO the exact
 *    core `CoasterPath` (samples + `sampleAtDistance`), using the locked
 *    `TrackSample.right` / `TrackSample.up` frame vectors so rails/ties/cars
 *    stay continuous and correctly inverted through vertical-loop tangents
 *    (the legacy F × up frame degenerates there);
 *  - brake-zone ties are tinted via per-instance colors;
 *  - legacy-only (no-special) closed circuits keep the exact M3 curve path,
 *    and open chains always render the legacy open curve through node centres.
 *  - the ghost preview visualises specials: bank pads tilt by the locked
 *    bank angle around the heading, `vertical_loop` shows a translucent loop
 *    ring with the locked radius, and `brakes` adds a dashed bar on the pad.
 *
 * Piece-shaped ghost (all 11 kinds, commit-decoupled):
 *  - every candidate node renders a translucent SHAPE built lazily per piece
 *    type and cached (`ghostShapeCache`, shared `ghostMaterial`, non-pickable
 *    `raycast = noop`, geometries disposed in `dispose()`); it visualises the
 *    piece WITHOUT touching builder state, purely from `preview.node`;
 *  - the shared spine is a cubic Bézier rail segment whose exit heading and
 *    exit height come from the AUTHORITATIVE `TRACK_EXIT_HEADING_DELTA` and
 *    `TRACK_HEIGHT_DELTA` tables (never a renderer-local copy): straight
 *    pieces shoot forward, `turn_left`/`turn_right` draw the ∓90° arc, and
 *    `slope_up`/`chain_lift`/`slope_down` rise/fall by the locked slope rise
 *    toward the NEXT node centre, capped with an arrowhead tilted by the
 *    height delta so the outgoing heading/grade reads at a glance;
 *  - recognizable per-kind accents on top of the spine: `station` gets twin
 *    side platforms, `flat` a track deck slab, `chain_lift` chain crossbars
 *    marching up the rising spine; the existing bank pad tilt, brake bar and
 *    loop-ring gestures are PRESERVED and complement the spine;
 *  - shapes share the ghost material, so the invalid-red / valid-green /
 *    closes-circuit-blue colour and opacity pulse apply unchanged; the
 *    grounded next-square `NextPlacementMarkerMesh` guidance is untouched.
 *
 * M9 blueprint ghost (T9.2, `BlueprintGhostView`):
 *  - `CoasterRenderView` OPTIONALLY extends
 *    `Partial<Omit<BlueprintGhostView, keyof CoasterView>>`, so
 *    a plain M3–M8 view keeps working unchanged and a Lane 3 view that also
 *    implements the locked blueprint surface (structurally) is accepted as-is;
 *    the renderer narrows at runtime via `typeof view.getBlueprintGhost ===
 *    'function'` and renders the nullable `BlueprintGhost` only when present.
 *  - The ghost is procedural: translucent footprint pads on every rotated
 *    footprint tile (grounded at the exact bilinear terrain height; tiles
 *    outside [0, GRID_SIZE)² are grounded at the CLAMPED map-edge height so
 *    `out-of-bounds` failures visibly spill off the diorama edge), a closed
 *    translucent rail through the rotated `worldPoints` (locked CR curve
 *    parameters, matching the circuit that would be stamped), and a bounds
 *    rectangle over `bounds` (minX..maxX+1 × minZ..maxZ+1 in tile space).
 *  - Green when `valid`, red otherwise; the states are additionally
 *    distinguishable by pulse speed/amplitude, and the station (node-0)
 *    footprint tile is tinted brighter. While a blueprint ghost is visible the
 *    loose single-piece ghost is suppressed (belt-and-braces on top of the
 *    contract rule that `getPreview()` is null in blueprint mode); with no
 *    ghost the M3–M8 loose-piece/coaster/train behaviour is unchanged.
 *  - R-key rotation is Lane 3's job: the renderer just follows
 *    `ghost.rotation`/`ghost.anchor` as they change per frame.
 *
 * UX next-placement marker (`getPlacementHint`, renderer-local extension):
 *  - `CoasterRenderView` OPTIONALLY gains a read-only
 *    `getPlacementHint?: () => TrackPlacementHint | null` (structurally
 *    `CoasterBuilder.getNextPlacement()`, gated by Lane 3 however it likes);
 *    the renderer narrows at runtime via `typeof view.getPlacementHint ===
 *    'function'` and draws a STANDALONE persistent GROUND target on the
 *    hinted tile via `NextPlacementMarkerMesh`: a terrain-conforming white
 *    tile outline + amber inner fill + a white heading arrow painted INSIDE
 *    the tile (same NW–SE triangle convention as `TerrainMesh`, so slopes
 *    never make it read as a floating square). No hover dependence, no
 *    animation, nothing raised above the ground — legible in a frozen frame
 *    and independent of the transient green/red ghost. Cleared the frame the
 *    hint goes null (empty/closed chain or Lane 3 gate off); a view without
 *    the getter is byte-identical to M3–M9 rendering.
 *  - `CoasterRenderView` OPTIONALLY also gains
 *    `getPlacementHintReady?: () => boolean` (Lane 3: true only while the
 *    cursor previews a LEGAL placement on the hinted tile). The renderer
 *    narrows structurally and defaults to false when absent; true swaps in
 *    the marker's READY treatment — solid amber fill plus a white centre
 *    diamond and four inner corner wedges (shape/contrast, never colour
 *    alone).
 *
 * UX rideability-stall warning (`getRideabilityProblem`, renderer-local
 * extension):
 *  - `CoasterRenderView` OPTIONALLY gains a read-only
 *    `getRideabilityProblem?: () => GridPos | null` (Lane 3 supplies it on
 *    the ACTIVE builder view only — the manual rideability/physics check
 *    names the tile where a ride would stall; absent getter = no marker, so
 *    additional coaster views are byte-identical to prior rendering). The
 *    renderer narrows structurally and paints a STANDALONE red-with-white-
 *    keyline warning (corner BRACKETS + centre X,
 *    `RideabilityProblemMarkerMesh`) — a shape/contrast vocabulary
 *    completely distinct from the amber next-target marker. It is static
 *    (no animation), non-pickable and terrain-conforming in ground mode.
 *  - Anchoring: the renderer resolves a rail-top Y for the problem tile
 *    from (in order) a placed chain/circuit node, the live candidate
 *    `preview.node`, or the placement hint's required node height; when
 *    that rail stands clearly above the terrain the marker switches to a
 *    FLAT plate just above rail height (visible at overview on elevated
 *    track instead of buried underneath it). When the problem tile SHARES
 *    the next-hint tile on the ground, the warning is HEIGHT-LIFTED and its
 *    perimeter-bracket + small-X glyph leaves the amber frame/fill/arrow
 *    readable underneath — the two markers never occlude each other.
 *
 * Resource hygiene: track geometry is rebuilt only when the chain, circuit or
 * terrain revision changes; the blueprint ghost is rebuilt only when its
 * blueprint/rotation/anchor/validity/bounds/footprint or the terrain revision
 * changes (or the map instance is swapped); every replaced geometry (and all
 * persistent geometries/materials) is disposed exactly once.
 */

import * as THREE from 'three';
import type {
  BlueprintGhost,
  BlueprintGhostView,
  Coaster,
  CoasterPath,
  CoasterTrain,
  CoasterView,
  GridPos,
  TrackNode,
  TrackPreview,
  TrackSample,
  TrackPlacementHint,
  TrackSpecialType,
  WorldMap as WorldMapContract,
} from '../../core/types.ts';
import { NextPlacementMarkerMesh } from './NextPlacementMarkerMesh.ts';
import { RideabilityProblemMarkerMesh } from './RideabilityProblemMarkerMesh.ts';
import {
  ELEVATION_UNIT,
  TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE,
  TRACK_BANK_ANGLE,
  TRACK_EXIT_HEADING_DELTA,
  TRACK_HEIGHT_DELTA,
  TRACK_CURVE_TENSION,
  TRACK_CURVE_TYPE,
  TRACK_GAUGE,
  TRACK_SPECIAL_TYPES,
  TRAIN_CAR_COUNT,
  VERTICAL_LOOP_RADIUS,
} from '../../core/types.ts';

/**
 * Renderer-local view of the coaster builder + physics train. Extends the
 * locked `CoasterView` contract with the live chain so the renderer can keep
 * showing already-placed track while the circuit is still open (the contract's
 * `getCoaster()` is null until closure). `CoasterBuilder` structurally
 * satisfies `getNodes()`; Lane 3 supplies `getPreview()`/`getTrain()`.
 *
 * T9.2: OPTIONALLY extends the locked M9 blueprint surface via
 * `Partial<Omit<BlueprintGhostView, keyof CoasterView>>`. Every blueprint
 * member is optional, so an M3–M8 view literal satisfies this unchanged,
 * while a Lane 3 `BlueprintGhostView & CoasterRenderView` object is accepted
 * in place. The renderer narrows structurally at runtime
 * (`typeof view.getBlueprintGhost === 'function'`) before consuming the ghost;
 * otherwise the blueprint ghost layer stays dormant.
 */
export interface CoasterRenderView
  extends CoasterView,
    Partial<Omit<BlueprintGhostView, keyof CoasterView>> {
  /** Current builder chain in travel order (empty → [], closed → its nodes). */
  getNodes(): readonly TrackNode[];
  /**
   * OPTIONAL read-only next-placement hint (structurally
   * `CoasterBuilder.getNextPlacement()`; Lane 3 owns any mode gating). Drives
   * the persistent next-track GROUND target (terrain-conforming white tile
   * outline + amber fill + in-tile heading arrow, `NextPlacementMarkerMesh`);
   * absent getter = no marker at all.
   */
  getPlacementHint?: () => TrackPlacementHint | null;
  /**
   * OPTIONAL read-only "cursor previews a LEGAL placement on the hinted
   * tile" flag (renderer-local; Lane 3 owns the computation, typically
   * validity of the live next-tile ghost). Drives the marker's READY
   * treatment (solid fill + centre diamond + inner corner wedges — shape
   * and contrast, not colour alone). Narrowed structurally; an absent
   * getter (or a throw-free non-boolean) is treated as false.
   */
  getPlacementHintReady?: () => boolean;
  /**
   * OPTIONAL read-only "a ride would STALL on this tile" position from a
   * manual rideability/physics check (renderer-local; Lane 3 computes it
   * and supplies it on the ACTIVE builder view only — other views do not).
   * Drives the standalone red bracket+X stall warning
   * (`RideabilityProblemMarkerMesh`), independent of the amber next-target
   * marker; an absent getter paints nothing at all.
   */
  getRideabilityProblem?: () => GridPos | null;
  /**
   * OPTIONAL multi-coaster surface (renderer-local; supplied on the ACTIVE
   * builder view by Lane 3). Returns stable read-only views for every OTHER
   * coaster unit in the park — NEVER the active primary view object itself —
   * each exposing `getCoaster()`/`getNodes()`/`getTrain()`. Their
   * `getPreview()` is null, they expose no blueprint ghost surface, and no
   * placement hint, so they render as plain placed track + train only.
   *
   * `SceneManager` keeps one independent `CoasterRenderer` per returned view
   * (keyed by the stable view-object IDENTITY, not index) so multiple
   * coasters and their trains coexist and animate independently. The primary
   * view continues to render the active unit and all its preview/ghost/
   * blueprint/hint exactly as before. An absent getter is byte-identical to
   * the single-coaster M3–M10 rendering.
   */
  getAdditionalCoasterViews?: () => readonly CoasterRenderView[];
}

// Palette (AGENTS.md §3) --------------------------------------------------------
const COLOR_RAIL = 0x9aa7b5;
const COLOR_TIE = 0x8c6d53;
const COLOR_SUPPORT = 0x4a3728;
const COLOR_CAR_BODY = 0x38bdf8;
const COLOR_CAR_NOSE = 0xf8fafc;
const COLOR_GHOST_VALID = 0x4ade80;
const COLOR_GHOST_INVALID = 0xef4444;
const COLOR_GHOST_CLOSES = 0x38bdf8;
const COLOR_BLUEPRINT_BOUNDS = 0xf8fafc;

/** Centreline tube radius of the piece-shaped ghost spine (world units). */
const GHOST_SPINE_RADIUS = 0.06;
/** Ghost spine arrowhead dimensions (world units). */
const GHOST_ARROW_RADIUS = 0.11;
const GHOST_ARROW_HEIGHT = 0.26;

// Dimensions -------------------------------------------------------------------
/** Rail tube radius (world units). */
const RAIL_RADIUS = 0.032;
/** Radial cross-section segments of each rail tube. */
const RAIL_RADIAL_SEGMENTS = 6;
/** World-Y drop of the ties below the rail-top centreline. */
const TIE_DROP = 0.045;
/** Cross-tie run length across the gauge (a hair wider than the rails). */
const TIE_LENGTH = TRACK_GAUGE + 0.18;
const TIE_HEIGHT = 0.03;
const TIE_WIDTH = 0.09;
/** Arc-length spacing between cross-ties. */
const TIE_SPACING = 0.25;
/** Arc-length spacing between vertical support columns. */
const SUPPORT_SPACING = 1.25;
const SUPPORT_RADIUS = 0.05;
/** Minimum terrain gap before a support column is worth drawing. */
const SUPPORT_MIN_HEIGHT = 0.15;

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

/** M5 special-piece membership for the closed-circuit sampling switch. */
const SPECIAL_PIECE_TYPES: ReadonlySet<string> = new Set(TRACK_SPECIAL_TYPES);

/** True iff any node of the circuit is an M5 special piece. */
function usesSpecialPieces(nodes: readonly TrackNode[]): boolean {
  return nodes.some((node) => SPECIAL_PIECE_TYPES.has(node.type as TrackSpecialType));
}

/** Releasable GPU resources of one blueprint-ghost build pass. */
interface BlueprintGhostBuild {
  rail: THREE.Mesh | null;
  pads: THREE.InstancedMesh | null;
  boundsLine: THREE.Line | null;
}

/** Heading (BuildRotation degrees) → unit forward vector on the XZ plane. */
function headingVector(heading: number): { x: number; z: number } {
  switch (heading) {
    case 0:
      return { x: 0, z: -1 };
    case 90:
      return { x: 1, z: 0 };
    case 180:
      return { x: 0, z: 1 };
    default:
      return { x: -1, z: 0 };
  }
}

/**
 * One rail centreline: the closed/open CR centreline offset laterally by
 * `side * TRACK_GAUGE / 2` along the contract frame R = normalize(F × up).
 * Sampled with `getPointAt` so the offsets are uniform in arc length, exactly
 * matching `CoasterPath.sampleAtDistance` spacing.
 */
class RailOffsetCurve extends THREE.Curve<THREE.Vector3> {
  private readonly scratchTangent = new THREE.Vector3();
  private readonly scratchRight = new THREE.Vector3();

  constructor(
    private readonly base: THREE.Curve<THREE.Vector3>,
    private readonly side: -1 | 1,
  ) {
    super();
  }

  override getPoint(t: number, optionalTarget = new THREE.Vector3()): THREE.Vector3 {
    const point = this.base.getPointAt(t, optionalTarget);
    const tangent = this.base.getTangentAt(t, this.scratchTangent);
    const right = this.scratchRight.crossVectors(tangent, Y_AXIS);
    if (right.lengthSq() > 1e-12) {
      point.addScaledVector(right.normalize(), (this.side * TRACK_GAUGE) / 2);
    }
    return point;
  }
}

/**
 * One rail centreline of a CLOSED M5 special-piece circuit: the exact core
 * `CoasterPath` offset laterally by `side * TRACK_GAUGE / 2` along the locked
 * `TrackSample.right` (falling back to the M3 `normalize(F × up)` frame when
 * the optional fields are absent). `getPoint(t)` maps linearly through arc
 * length (`sampleAtDistance(t * path.length)`), so TubeGeometry sampling is
 * uniform in arc length and matches core positions exactly.
 */
class CorePathRailCurve extends THREE.Curve<THREE.Vector3> {
  private readonly scratchRight = new THREE.Vector3();

  constructor(
    private readonly path: CoasterPath,
    private readonly side: -1 | 1,
  ) {
    super();
  }

  override getPoint(t: number, optionalTarget = new THREE.Vector3()): THREE.Vector3 {
    const sample = this.path.sampleAtDistance(t * this.path.length);
    const point = optionalTarget.set(sample.position.x, sample.position.y, sample.position.z);
    let right: THREE.Vector3;
    if (sample.right) {
      right = this.scratchRight.set(sample.right.x, sample.right.y, sample.right.z);
      if (right.lengthSq() < 1e-12) return point;
      right.normalize();
    } else {
      right = this.scratchRight
        .set(sample.tangent.x, sample.tangent.y, sample.tangent.z)
        .cross(Y_AXIS);
      if (right.lengthSq() < 1e-12) return point;
      right.normalize();
    }
    return point.addScaledVector(right, (this.side * TRACK_GAUGE) / 2);
  }
}

/** Releasable GPU resources of one track build pass. */
interface TrackBuild {
  railMeshes: THREE.Mesh[];
  tieMesh: THREE.InstancedMesh | null;
  supportMesh: THREE.InstancedMesh | null;
}

export class CoasterRenderer {
  readonly group = new THREE.Group();

  /**
   * Scene-graph name namespace for this instance. The primary renderer keeps
   * the default `'coaster'` prefix (byte-identical to single-coaster scenes);
   * `SceneManager` passes a unique prefix per pooled additional-coaster
   * renderer so no two instances share object names. Names are metadata only
   * — they never affect rendering or picking.
   */
  private readonly namePrefix: string;

  /** Track sub-group rebuilt when the chain/circuit/terrain changes. */
  private readonly trackGroup = new THREE.Group();
  /** Persistent ghost pad + guide line (transform/color updated in place). */
  private readonly ghostPad: THREE.Mesh;
  private readonly ghostLine: THREE.Line;
  private readonly ghostLinePositions: Float32Array;
  /** Three oriented spline-train cars (matrices updated in place). */
  private readonly cars: THREE.Group[] = [];

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  private build: TrackBuild = { railMeshes: [], tieMesh: null, supportMesh: null };
  private coaster: Coaster | null = null;

  /** Blueprint-ghost sub-group rebuilt when the ghost signature changes. */
  private readonly blueprintGroup = new THREE.Group();
  private blueprintBuild: BlueprintGhostBuild = { rail: null, pads: null, boundsLine: null };
  /** Signature of the last blueprint-ghost state ('' = hidden / never shown). */
  private blueprintSignature = '';
  /** Last map INSTANCE used for the blueprint ghost (same swap guard as track). */
  private blueprintSourceMap: WorldMapContract | null = null;

  /** Signature of the last built track state ('' forces the first build). */
  private signature = '';
  /** Last map INSTANCE seen (guards in-place park replacement at equal revision). */
  private sourceMap: WorldMapContract | null = null;
  /** Signature of the last ghost state (avoids per-frame attribute writes). */
  private ghostSignature = '';
  /**
   * Persistent next-track tile marker; lazy-inits on the first frame the
   * view actually exposes a hint, so views without `getPlacementHint` (and
   * empty/closed chains) never allocate it.
   */
  private nextHintMarker: NextPlacementMarkerMesh | null = null;
  /**
   * Persistent rideability-stall warning marker; lazy-inits on the first
   * frame the view actually exposes a problem tile, so views without
   * `getRideabilityProblem` never allocate it.
   */
  private rideabilityMarker: RideabilityProblemMarkerMesh | null = null;
  /** Ghost pulse clock (visual only; never affects simulation). */
  private clock = 0;

  // Scratch (no steady-state allocation).
  private readonly vRight = new THREE.Vector3();
  private readonly vUp = new THREE.Vector3();
  private readonly vForward = new THREE.Vector3();
  private readonly vBack = new THREE.Vector3();
  private readonly vPoint = new THREE.Vector3();
  private readonly basis = new THREE.Matrix4();

  constructor(namePrefix = 'coaster') {
    this.namePrefix = namePrefix;
    this.group.name = namePrefix;
    this.trackGroup.name = `${namePrefix}.track`;
    this.group.add(this.trackGroup);

    const standard = (
      color: number,
      options?: { metalness?: number; transparent?: number },
    ): THREE.MeshStandardMaterial => {
      const material = new THREE.MeshStandardMaterial({
        color,
        roughness: 0.75,
        metalness: options?.metalness ?? 0.1,
      });
      if (options?.transparent !== undefined) {
        material.transparent = true;
        material.opacity = options.transparent;
        material.depthWrite = false;
      }
      this.materials.push(material);
      return material;
    };

    this.railMaterial = standard(COLOR_RAIL, { metalness: 0.35 });
    this.tieMaterial = standard(COLOR_TIE);
    // White twin of `tieMaterial` for the M5 path-driven pass, where per-
    // instance colors ARE the final tie color (instanceColor multiplies the
    // material color in the shader).
    this.tieTintedMaterial = standard(0xffffff);
    this.supportMaterial = standard(COLOR_SUPPORT);
    const carBodyMaterial = standard(COLOR_CAR_BODY);
    const carNoseMaterial = standard(COLOR_CAR_NOSE);
    this.ghostMaterial = standard(COLOR_GHOST_VALID, { transparent: 0.6 });

    // --- Ghost pad + guide line (persistent; positions/colors mutated) -------
    const pad = new THREE.BoxGeometry(0.86, 0.1, 0.86);
    pad.translate(0, -0.05, 0); // top face sits on the rail-top node height
    this.geometries.push(pad);
    this.ghostPad = new THREE.Mesh(pad, this.ghostMaterial);
    this.ghostPad.name = `${namePrefix}.ghost.pad`;
    this.ghostPad.visible = false;
    this.ghostPad.frustumCulled = false;

    this.ghostLinePositions = new Float32Array(2 * 3);
    const lineGeometry = new THREE.BufferGeometry();
    lineGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(this.ghostLinePositions, 3),
    );
    lineGeometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(16, 4, 16), 64);
    this.geometries.push(lineGeometry);
    this.ghostLineMaterial = new THREE.LineBasicMaterial({
      color: COLOR_GHOST_VALID,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    this.materials.push(this.ghostLineMaterial);
    this.ghostLine = new THREE.Line(lineGeometry, this.ghostLineMaterial);
    this.ghostLine.name = `${namePrefix}.ghost.line`;
    this.ghostLine.visible = false;
    this.ghostLine.frustumCulled = false;

    // M5 ghost specials: translucent vertical-loop ring (locked radius,
    // authored with entry heading north −Z, ring plane = heading × up) and a
    // dashed brake bar parented to the pad so it tilts/positiones with it.
    const loopRing = new THREE.TorusGeometry(VERTICAL_LOOP_RADIUS, RAIL_RADIUS * 1.7, 8, 32);
    this.geometries.push(loopRing);
    this.ghostLoop = new THREE.Mesh(loopRing, this.ghostMaterial);
    this.ghostLoop.name = `${namePrefix}.ghost.loop`;
    this.ghostLoop.visible = false;
    this.ghostLoop.frustumCulled = false;

    const brakeBareGeometry = new THREE.BoxGeometry(0.78, 0.05, 0.14);
    this.geometries.push(brakeBareGeometry);
    this.ghostBrakeBar = new THREE.Mesh(brakeBareGeometry, this.ghostMaterial);
    this.ghostBrakeBar.name = `${namePrefix}.ghost.brakes`;
    this.ghostBrakeBar.position.set(0, 0.03, 0);
    this.ghostBrakeBar.visible = false;
    this.ghostPad.add(this.ghostBrakeBar);

    // Piece-shaped ghost (all 11 kinds): persistent container; per-type shape
    // groups lazy-build on first preview and stay cached until dispose().
    this.ghostShapeGroup.name = `${namePrefix}.ghost.shape`;
    this.ghostShapeGroup.visible = false;
    this.ghostShapeGroup.raycast = () => {};

    this.group.add(this.ghostPad, this.ghostLine, this.ghostLoop, this.ghostShapeGroup);

    // --- M9 blueprint ghost (persistent group; meshes rebuilt on change) -----
    this.blueprintGroup.name = `${namePrefix}.blueprint-ghost`;
    this.blueprintGroup.visible = false;
    this.group.add(this.blueprintGroup);
    this.blueprintRailMaterial = standard(COLOR_GHOST_VALID, { transparent: 0.5 });
    // White twin so per-instance colors ARE the final pad color (instanceColor
    // multiplies the material color in the shader).
    this.blueprintPadMaterial = standard(0xffffff, { transparent: 0.4 });
    this.blueprintBoundsMaterial = new THREE.LineBasicMaterial({
      color: COLOR_BLUEPRINT_BOUNDS,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    this.materials.push(this.blueprintBoundsMaterial);

    // --- Train cars: body box + forward nose cone (faces local −Z) -----------
    // Body half-length 0.17 + TRAIN_CAR_SPACING 0.5 keep cars clear of each
    // other; the short nose bridges the inter-car gap without intersecting.
    const bodyGeometry = new THREE.BoxGeometry(0.34, 0.14, 0.34);
    bodyGeometry.translate(0, 0.07, 0);
    const noseGeometry = new THREE.ConeGeometry(0.09, 0.1, 10);
    noseGeometry.rotateX(-Math.PI / 2); // cone tip toward −Z
    noseGeometry.translate(0, 0.07, -0.22);
    this.geometries.push(bodyGeometry, noseGeometry);

    for (let k = 0; k < TRAIN_CAR_COUNT; k++) {
      const car = new THREE.Group();
      car.name = `${namePrefix}.train.car${k}`;
      const body = new THREE.Mesh(bodyGeometry, carBodyMaterial);
      const nose = new THREE.Mesh(noseGeometry, carNoseMaterial);
      for (const mesh of [body, nose]) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      }
      car.add(body, nose);
      car.visible = false;
      car.matrixAutoUpdate = true;
      this.cars.push(car);
      this.group.add(car);
    }
  }

  private readonly railMaterial: THREE.MeshStandardMaterial;
  private readonly tieMaterial: THREE.MeshStandardMaterial;
  private readonly tieTintedMaterial: THREE.MeshStandardMaterial;
  private readonly supportMaterial: THREE.MeshStandardMaterial;
  private readonly ghostMaterial: THREE.MeshStandardMaterial;
  private readonly ghostLineMaterial: THREE.LineBasicMaterial;
  private readonly ghostLoop: THREE.Mesh;
  private readonly ghostBrakeBar: THREE.Mesh;
  /**
   * Piece-shaped ghost container: one lazily-built, cached, non-pickable
   * shape group per piece type ever previewed (shared `ghostMaterial`, so
   * the valid/invalid/closes-circuit colour and pulse apply automatically).
   */
  private readonly ghostShapeGroup = new THREE.Group();
  private readonly ghostShapeCache = new Map<string, THREE.Group>();
  private readonly blueprintRailMaterial: THREE.MeshStandardMaterial;
  private readonly blueprintPadMaterial: THREE.MeshStandardMaterial;
  private readonly blueprintBoundsMaterial: THREE.LineBasicMaterial;

  // ---------------------------------------------------------------------------
  // Per-frame update
  // ---------------------------------------------------------------------------

  /**
   * Re-sync with the coaster view. Rebuilds the track mesh only when the
   * chain, circuit id or terrain revision changed; ghost and train are
   * updated in place every frame.
   *
   * @param view read-only builder/preview/train view (never mutated)
   * @param map  read-only world map (terrain height under supports)
   * @param dt   frame delta in seconds (drives the ghost pulse only)
   * @returns true when the track geometry was rebuilt this frame
   */
  refresh(view: CoasterRenderView, map: WorldMapContract, dt: number): boolean {
    this.clock += Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0;

    const coaster = view.getCoaster();
    const nodes = coaster ? coaster.nodes : view.getNodes();
    const last = nodes.length > 0 ? nodes[nodes.length - 1] : null;
    const signature =
      `${coaster ? coaster.id : 'open'}:${nodes.length}:` +
      `${last ? `${last.x},${last.z},${last.y}:${last.heading}:${last.type}` : '-'}:` +
      `${coaster && usesSpecialPieces(nodes) ? 'special' : 'legacy'}:` +
      `${map.revision}`;

    let rebuilt = false;
    // A swapped map INSTANCE forces a track rebuild even at an equal
    // signature (support heights follow the NEW terrain after an in-place
    // park replacement / save-load hydration).
    if (signature !== this.signature || map !== this.sourceMap) {
      this.rebuildTrack(nodes, coaster, map);
      this.signature = signature;
      this.sourceMap = map;
      rebuilt = true;
    }

    this.refreshBlueprintGhost(this.resolveBlueprintGhost(view), map);
    // While a blueprint ghost is on screen the loose single-piece ghost stays
    // hidden (the contract already nulls `getPreview()` in blueprint mode;
    // this also guards a non-conforming view that returns both).
    const blueprintGhostActive = this.blueprintSignature !== '';
    this.refreshGhost(blueprintGhostActive ? null : view.getPreview());
    this.refreshTrain(view.getTrain());
    const placementHint = this.refreshPlacementHint(view, map);
    this.refreshRideabilityProblem(view, map, nodes, placementHint);
    return rebuilt;
  }

  // ---------------------------------------------------------------------------
  // UX next-placement tile marker (optional `getPlacementHint` surface)
  // ---------------------------------------------------------------------------

  /**
   * Keep the standalone persistent next-tile ground target in sync. Dormant
   * (never even allocated) for views without the optional getter; strictly
   * read-only over the hint, hover-free and motion-free; cleared as soon as
   * the hint resolves to null. The optional `getPlacementHintReady` flag
   * (default false when absent) selects the distinct legal-placement READY
   * treatment inside the same marker.
   * @returns the current hint (needed for same-tile overlap handling).
   */
  private refreshPlacementHint(
    view: CoasterRenderView,
    map: WorldMapContract,
  ): TrackPlacementHint | null {
    const hint =
      typeof view.getPlacementHint === 'function'
        ? view.getPlacementHint()
        : null;
    if (!hint && this.nextHintMarker === null) return hint;
    if (!this.nextHintMarker) {
      this.nextHintMarker = new NextPlacementMarkerMesh();
      this.group.add(this.nextHintMarker.group);
    }
    const ready =
      typeof view.getPlacementHintReady === 'function'
        ? view.getPlacementHintReady() === true
        : false;
    this.nextHintMarker.refresh(hint, map, ready);
    return hint;
  }

  // ---------------------------------------------------------------------------
  // UX rideability-stall warning (optional `getRideabilityProblem` surface)
  // ---------------------------------------------------------------------------

  /**
   * Keep the standalone persistent stall-warning marker in sync. Dormant
   * (never even allocated) for views without the optional getter — in
   * practice only the ACTIVE builder view supplies it. The rail-top anchor
   * for the problem tile is resolved read-only from the current chain
   * nodes, else the live candidate `preview.node`, else the placement
   * hint's required node height (same tile only); with no rail the marker
   * falls back to a terrain-grounded plate. When the problem tile
   * coincides with the next-placement hint tile the warning is height-
   * lifted (or rides the elevated rail plate) so the amber target
   * underneath stays visible. Strictly read-only, hover-free, motion-free;
   * cleared the frame the problem resolves to null.
   */
  private refreshRideabilityProblem(
    view: CoasterRenderView,
    map: WorldMapContract,
    nodes: readonly TrackNode[],
    hint: TrackPlacementHint | null,
  ): void {
    const problem =
      typeof view.getRideabilityProblem === 'function'
        ? view.getRideabilityProblem()
        : null;
    if (!problem && this.rideabilityMarker === null) return;
    if (!this.rideabilityMarker) {
      this.rideabilityMarker = new RideabilityProblemMarkerMesh();
      this.group.add(this.rideabilityMarker.group);
    }
    if (!problem) {
      this.rideabilityMarker.refresh(null, map);
      return;
    }
    // Rail-top world Y for the flagged tile (rail-top centreline
    // convention of TrackNode.y): placed chain first, then the hovered
    // candidate, then the hint's required height when it names the same
    // tile.
    let railY: number | null = null;
    for (const node of nodes) {
      if (node.x === problem.x && node.z === problem.z) {
        railY = node.y;
        break;
      }
    }
    if (railY === null) {
      const candidate = view.getPreview()?.node ?? null;
      if (candidate && candidate.x === problem.x && candidate.z === problem.z) {
        railY = candidate.y;
      }
    }
    if (railY === null && hint && hint.x === problem.x && hint.z === problem.z) {
      railY = hint.y;
    }
    this.rideabilityMarker.refresh(
      problem,
      map,
      railY,
      hint !== null && hint.x === problem.x && hint.z === problem.z,
    );
  }

  // ---------------------------------------------------------------------------
  // M9 blueprint ghost
  // ---------------------------------------------------------------------------

  /**
   * Structural narrowing of the (possibly blueprint-aware) coaster view onto
   * the locked `BlueprintGhostView` surface. Returns `null` for a plain M3–M8
   * view (no `getBlueprintGhost` method), for blueprint mode being off, or for
   * no valid hover anchor — exactly the nullable contract of T9.0.
   */
  private resolveBlueprintGhost(view: CoasterRenderView): BlueprintGhost | null {
    if (typeof view.getBlueprintGhost !== 'function') return null;
    return view.getBlueprintGhost();
  }

  /**
   * Re-sync the procedural blueprint ghost. Meshes rebuild only when the
   * ghost signature (blueprint/rotation/anchor/validity/footprint/bounds) or
   * the terrain revision / map instance changes; colour + pulse are cheap
   * per-frame mutations so green↔red flips on hover stay allocation-free.
   */
  private refreshBlueprintGhost(
    ghost: BlueprintGhost | null,
    map: WorldMapContract,
  ): void {
    if (!ghost) {
      if (this.blueprintSignature !== '') {
        this.disposeBlueprintGhostBuild();
        this.blueprintSignature = '';
        this.blueprintSourceMap = null;
        this.blueprintGroup.visible = false;
      }
      return;
    }

    const color = ghost.color === 'green' ? COLOR_GHOST_VALID : COLOR_GHOST_INVALID;
    const anchor = ghost.anchor;
    const bounds = ghost.bounds;
    const lastPoint =
      ghost.worldPoints.length > 0
        ? ghost.worldPoints[ghost.worldPoints.length - 1]
        : null;
    const signature =
      `${ghost.blueprintId}:${ghost.rotation}:${ghost.valid ? 'ok' : (ghost.error ?? 'x')}:` +
      `${anchor.x},${anchor.z}:${ghost.footprint.length}:${ghost.worldPoints.length}:` +
      `${lastPoint ? `${lastPoint.x.toFixed(2)},${lastPoint.y.toFixed(2)},${lastPoint.z.toFixed(2)}` : '-'}:` +
      `${bounds ? `${bounds.minX},${bounds.minZ},${bounds.maxX},${bounds.maxZ}` : 'null'}:` +
      `${map.revision}`;

    if (signature !== this.blueprintSignature || map !== this.blueprintSourceMap) {
      this.disposeBlueprintGhostBuild();
      this.buildBlueprintGhost(ghost, map, color);
      this.blueprintSignature = signature;
      this.blueprintSourceMap = map;
      this.blueprintGroup.visible = true;
    }

    // Distinguishable green/red states: the invalid ghost pulses faster and
    // stronger, and sits slightly more opaque, than the calm valid ghost.
    const pulse = ghost.valid
      ? 0.45 + 0.12 * Math.sin(this.clock * 4.5)
      : 0.6 + 0.2 * Math.sin(this.clock * 8.5);
    this.blueprintRailMaterial.color.setHex(color);
    this.blueprintRailMaterial.opacity = pulse;
    this.blueprintPadMaterial.opacity = Math.min(1, pulse + 0.15);
    this.blueprintBoundsMaterial.opacity = ghost.valid ? 0.4 : 0.75;
    this.blueprintGroup.visible = true;
  }

  /**
   * Construct the translucent footprint pads + rotated closed rail preview +
   * bounds rectangle for one ghost state. All geometry is fresh and released
   * by `disposeBlueprintGhostBuild` on the next change or on `dispose()`.
   */
  private buildBlueprintGhost(
    ghost: BlueprintGhost,
    map: WorldMapContract,
    colorHex: number,
  ): void {
    const color = new THREE.Color(colorHex);
    // The station (node-0 / anchor) tile is tinted toward white so the ghost
    // orientation stays readable at a glance in both states.
    const stationColor = color.clone().lerp(new THREE.Color(COLOR_CAR_NOSE), 0.55);

    // --- Footprint pads on every rotated tile, terrain-grounded --------------
    const footprint = ghost.footprint;
    if (footprint.length > 0) {
      const padGeometry = new THREE.BoxGeometry(0.92, 0.06, 0.92);
      padGeometry.translate(0, 0.03, 0); // base sits on the terrain surface
      const pads = new THREE.InstancedMesh(
        padGeometry,
        this.blueprintPadMaterial,
        footprint.length,
      );
      pads.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      pads.name = `${this.namePrefix}.blueprint.footprint`;
      pads.frustumCulled = false;
      const dummy = new THREE.Object3D();
      for (let i = 0; i < footprint.length; i++) {
        const tile = footprint[i];
        // `terrainHeightAt` CLAMPS out-of-bounds tiles to the nearest map-edge
        // terrain height, so `out-of-bounds` ghosts draw realistically just
        // past the diorama rim instead of floating or throwing.
        const groundY = terrainHeightAt(map, tile.x + 0.5, tile.z + 0.5);
        dummy.position.set(tile.x + 0.5, groundY, tile.z + 0.5);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        pads.setMatrixAt(i, dummy.matrix);
        pads.setColorAt(i, i === 0 ? stationColor : color);
      }
      if (pads.instanceColor) pads.instanceColor.needsUpdate = true;
      pads.computeBoundingSphere();
      this.blueprintBuild.pads = pads;
      this.blueprintGroup.add(pads);
    }

    // --- Rotated closed rail preview through the preview worldPoints --------
    const points: THREE.Vector3[] = [];
    for (const point of ghost.worldPoints) {
      if (
        Number.isFinite(point.x) &&
        Number.isFinite(point.y) &&
        Number.isFinite(point.z)
      ) {
        points.push(new THREE.Vector3(point.x, point.y, point.z));
      }
    }
    // A closed CR loop needs at least a triangle of control points; previews
    // for structurally-invalid blueprints carry no worldPoints at all.
    if (points.length >= 3) {
      const curve = new THREE.CatmullRomCurve3(
        points,
        true,
        TRACK_CURVE_TYPE,
        TRACK_CURVE_TENSION,
      );
      curve.arcLengthDivisions =
        TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE * points.length;
      curve.updateArcLengths();
      const railGeometry = new THREE.TubeGeometry(
        curve,
        curve.arcLengthDivisions,
        RAIL_RADIUS * 1.8,
        RAIL_RADIAL_SEGMENTS,
        true,
      );
      const rail = new THREE.Mesh(railGeometry, this.blueprintRailMaterial);
      rail.name = `${this.namePrefix}.blueprint.rail`;
      rail.frustumCulled = false;
      this.blueprintBuild.rail = rail;
      this.blueprintGroup.add(rail);
    }

    // --- Bounds rectangle (tile-space minX..maxX+1 × minZ..maxZ+1) ----------
    const bounds = ghost.bounds;
    if (bounds) {
      const corners: readonly [number, number][] = [
        [bounds.minX, bounds.minZ],
        [bounds.maxX + 1, bounds.minZ],
        [bounds.maxX + 1, bounds.maxZ + 1],
        [bounds.minX, bounds.maxZ + 1],
      ];
      const positions = new Float32Array(corners.length * 3);
      for (let i = 0; i < corners.length; i++) {
        const [cx, cz] = corners[i];
        positions[i * 3] = cx;
        // Terrain-clamped (may exceed the map rim for out-of-bounds footprints).
        positions[i * 3 + 1] = terrainHeightAt(map, cx, cz) + 0.07;
        positions[i * 3 + 2] = cz;
      }
      const boundsGeometry = new THREE.BufferGeometry();
      boundsGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      const boundsLine = new THREE.LineLoop(boundsGeometry, this.blueprintBoundsMaterial);
      boundsLine.name = `${this.namePrefix}.blueprint.bounds`;
      boundsLine.frustumCulled = false;
      this.blueprintBuild.boundsLine = boundsLine;
      this.blueprintGroup.add(boundsLine);
    }
  }

  // ---------------------------------------------------------------------------
  // Track build
  // ---------------------------------------------------------------------------

  /** Release the previous build and construct rails/ties/supports fresh. */
  private rebuildTrack(
    nodes: readonly TrackNode[],
    coaster: Coaster | null,
    map: WorldMapContract,
  ): void {
    this.disposeTrackBuild();
    this.coaster = coaster;

    // A closed CR loop needs at least a triangle of control points; an open
    // chain needs at least two nodes to define a segment.
    const closed = coaster !== null;
    if (nodes.length < (closed ? 3 : 2)) return;

    // M5: closed circuits containing special pieces sample the EXACT core
    // CoasterPath (banked/looped frames via TrackSample.right/up); legacy
    // closed circuits keep the locked M3 CatmullRomCurve3 equivalence, and
    // open chains always render the legacy open curve through node centres.
    if (closed && coaster !== null && usesSpecialPieces(nodes)) {
      this.rebuildTrackFromPath(coaster, map);
      return;
    }

    const points = nodes.map(
      (node) => new THREE.Vector3(node.x + 0.5, node.y, node.z + 0.5),
    );
    const curve = new THREE.CatmullRomCurve3(
      points,
      closed,
      TRACK_CURVE_TYPE,
      TRACK_CURVE_TENSION,
    );
    // Locked arc table: 64 subdivisions per piece (contract §spline).
    curve.arcLengthDivisions =
      (coaster?.path.arcLengthDivisions ??
        TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE * nodes.length);
    curve.updateArcLengths();

    const divisions = curve.arcLengthDivisions;
    const length = curve.getLength();

    // --- Twin rails ------------------------------------------------------------
    const leftCurve = new RailOffsetCurve(curve, -1);
    const rightCurve = new RailOffsetCurve(curve, 1);
    const railLeft = new THREE.TubeGeometry(
      leftCurve,
      divisions,
      RAIL_RADIUS,
      RAIL_RADIAL_SEGMENTS,
      closed,
    );
    const railRight = new THREE.TubeGeometry(
      rightCurve,
      divisions,
      RAIL_RADIUS,
      RAIL_RADIAL_SEGMENTS,
      closed,
    );
    for (const geometry of [railLeft, railRight]) {
      const mesh = new THREE.Mesh(geometry, this.railMaterial);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.trackGroup.add(mesh);
      this.build.railMeshes.push(mesh);
    }

    // --- Cross-ties ------------------------------------------------------------
    const tieCount = Math.max(1, Math.floor(length / TIE_SPACING));
    const tieGeometry = new THREE.BoxGeometry(TIE_LENGTH, TIE_HEIGHT, TIE_WIDTH);
    const ties = new THREE.InstancedMesh(tieGeometry, this.tieMaterial, tieCount);
    ties.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    ties.castShadow = true;
    ties.receiveShadow = true;
    ties.name = `${this.namePrefix}.ties`;
    let tieN = 0;
    for (let i = 0; i < tieCount; i++) {
      const u = ((i + 0.5) / tieCount) % 1;
      const position = curve.getPointAt(u, new THREE.Vector3());
      const tangent = curve.getTangentAt(u, new THREE.Vector3());
      const frame = this.setFrame(tangent);
      if (!frame) continue;
      position.addScaledVector(this.vUp, -TIE_DROP);
      this.basis.setPosition(position);
      ties.setMatrixAt(tieN++, this.basis);
    }
    ties.count = tieN;
    ties.visible = tieN > 0;
    if (tieN > 0) ties.computeBoundingSphere();
    this.build.tieMesh = ties;
    this.trackGroup.add(ties);

    // --- Terrain-grounded supports ----------------------------------------------
    const supportCount = Math.max(1, Math.floor(length / SUPPORT_SPACING));
    const supportGeometry = new THREE.CylinderGeometry(
      SUPPORT_RADIUS,
      SUPPORT_RADIUS * 1.35,
      1,
      8,
      1,
    );
    supportGeometry.translate(0, 0.5, 0); // pivot at the column base
    const supports = new THREE.InstancedMesh(
      supportGeometry,
      this.supportMaterial,
      supportCount,
    );
    supports.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    supports.castShadow = true;
    supports.receiveShadow = true;
    supports.name = `${this.namePrefix}.supports`;
    const dummy = new THREE.Object3D();
    let supportN = 0;
    for (let i = 0; i < supportCount; i++) {
      const u = ((i + 0.5) / supportCount) % 1;
      const position = curve.getPointAt(u, new THREE.Vector3());
      const baseY = terrainHeightAt(map, position.x, position.z);
      const height = position.y - TIE_DROP - baseY;
      if (height < SUPPORT_MIN_HEIGHT) continue;
      dummy.position.set(position.x, baseY, position.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, height, 1);
      dummy.updateMatrix();
      supports.setMatrixAt(supportN++, dummy.matrix);
    }
    supports.count = supportN;
    supports.visible = supportN > 0;
    if (supportN > 0) supports.computeBoundingSphere();
    this.build.supportMesh = supports;
    this.trackGroup.add(supports);
  }

  /**
   * M5 build pass for closed circuits containing special pieces: rails, ties
   * and supports are driven ENTIRELY by the locked core `CoasterPath`
   * (`samples` / `sampleAtDistance`) with the `right`/`up` frame vectors, so
   * banks tilt and vertical loops invert correctly where the legacy F × up
   * frame degenerates. Brake-zone ties get a yellow per-instance tint.
   */
  private rebuildTrackFromPath(coaster: Coaster, map: WorldMapContract): void {
    const path = coaster.path;
    const divisions = path.arcLengthDivisions;
    const length = path.length;

    // --- Twin rails (exact core samples, offset along sample.right) ----------
    for (const side of [-1, 1] as const) {
      const curve = new CorePathRailCurve(path, side);
      const geometry = new THREE.TubeGeometry(
        curve,
        divisions,
        RAIL_RADIUS,
        RAIL_RADIAL_SEGMENTS,
        true,
      );
      const mesh = new THREE.Mesh(geometry, this.railMaterial);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.trackGroup.add(mesh);
      this.build.railMeshes.push(mesh);
    }

    // --- Cross-ties from core samples (banked/looped frames) ------------------
    const tieCount = Math.max(1, Math.floor(length / TIE_SPACING));
    const tieGeometry = new THREE.BoxGeometry(TIE_LENGTH, TIE_HEIGHT, TIE_WIDTH);
    const ties = new THREE.InstancedMesh(tieGeometry, this.tieTintedMaterial, tieCount);
    ties.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    ties.castShadow = true;
    ties.receiveShadow = true;
    ties.name = `${this.namePrefix}.ties`;
    const brakeColor = new THREE.Color(0xfbbf24);
    const tieColor = new THREE.Color(COLOR_TIE);
    let tieN = 0;
    for (let i = 0; i < tieCount; i++) {
      const sample = path.sampleAtDistance(((i + 0.5) / tieCount) * length);
      if (!this.setFrameFromSample(sample)) continue;
      this.vPoint
        .set(sample.position.x, sample.position.y, sample.position.z)
        .addScaledVector(this.vUp, -TIE_DROP);
      this.basis.setPosition(this.vPoint);
      ties.setMatrixAt(tieN, this.basis);
      // Brakes zone: bright yellow tie; everything else keeps the wood color.
      ties.setColorAt(tieN, sample.pieceType === 'brakes' ? brakeColor : tieColor);
      tieN++;
    }
    ties.count = tieN;
    ties.visible = tieN > 0;
    if (tieN > 0) {
      ties.computeBoundingSphere();
      if (ties.instanceColor) ties.instanceColor.needsUpdate = true;
    }
    this.build.tieMesh = ties;
    this.trackGroup.add(ties);

    // --- Terrain-grounded supports (core sample positions) ---------------------
    const supportCount = Math.max(1, Math.floor(length / SUPPORT_SPACING));
    const supportGeometry = new THREE.CylinderGeometry(
      SUPPORT_RADIUS,
      SUPPORT_RADIUS * 1.35,
      1,
      8,
      1,
    );
    supportGeometry.translate(0, 0.5, 0); // pivot at the column base
    const supports = new THREE.InstancedMesh(
      supportGeometry,
      this.supportMaterial,
      supportCount,
    );
    supports.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    supports.castShadow = true;
    supports.receiveShadow = true;
    supports.name = `${this.namePrefix}.supports`;
    const dummy = new THREE.Object3D();
    let supportN = 0;
    for (let i = 0; i < supportCount; i++) {
      const sample = path.sampleAtDistance(((i + 0.5) / supportCount) * length);
      const baseY = terrainHeightAt(map, sample.position.x, sample.position.z);
      const height = sample.position.y - TIE_DROP - baseY;
      // Inside a loop the centreline passes below its own apex but never
      // needs a column while at/below rail level; degenerate gaps are skipped
      // by SUPPORT_MIN_HEIGHT exactly like the legacy pass.
      if (height < SUPPORT_MIN_HEIGHT) continue;
      dummy.position.set(sample.position.x, baseY, sample.position.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, height, 1);
      dummy.updateMatrix();
      supports.setMatrixAt(supportN++, dummy.matrix);
    }
    supports.count = supportN;
    supports.visible = supportN > 0;
    if (supportN > 0) supports.computeBoundingSphere();
    this.build.supportMesh = supports;
    this.trackGroup.add(supports);
  }

  /**
   * Compose `this.basis` = (R, U, −F) from a core `TrackSample`: use the
   * locked M5 `right`/`up` vectors when present (continuous through vertical
   * loop tangents and inverted at the apex), else fall back to the M3 frame
   * from the tangent alone. Returns false only for degenerate input.
   */
  private setFrameFromSample(sample: TrackSample): boolean {
    this.vForward.set(sample.tangent.x, sample.tangent.y, sample.tangent.z).normalize();
    if (this.vForward.lengthSq() < 1e-12) return false;
    if (sample.right && sample.up) {
      this.vRight.set(sample.right.x, sample.right.y, sample.right.z);
      this.vUp.set(sample.up.x, sample.up.y, sample.up.z);
      if (this.vRight.lengthSq() < 1e-12 || this.vUp.lengthSq() < 1e-12) return false;
      this.vRight.normalize();
      this.vUp.normalize();
    } else {
      this.vRight.crossVectors(this.vForward, Y_AXIS);
      if (this.vRight.lengthSq() < 1e-10) return false;
      this.vRight.normalize();
      this.vUp.crossVectors(this.vRight, this.vForward).normalize();
    }
    this.vBack.copy(this.vForward).negate();
    // Columns (X=R, Y=U, Z=−F) form a right-handed rotation; local −Z = F.
    this.basis.makeBasis(this.vRight, this.vUp, this.vBack);
    return true;
  }

  /**
   * Compose `this.basis` = (R, U, −F) from the contract frame
   * (F = tangent, R = norm(F × up), U = R × F). Returns false for a
   * (near-)vertical tangent where R degenerates; the caller skips the sample.
   */
  private setFrame(tangent: THREE.Vector3): boolean {
    this.vForward.copy(tangent).normalize();
    this.vRight.crossVectors(this.vForward, Y_AXIS);
    if (this.vRight.lengthSq() < 1e-10) return false;
    this.vRight.normalize();
    this.vUp.crossVectors(this.vRight, this.vForward).normalize();
    this.vBack.copy(this.vForward).negate();
    // Columns (X=R, Y=U, Z=−F) form a right-handed rotation; local −Z = F.
    this.basis.makeBasis(this.vRight, this.vUp, this.vBack);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Ghost preview
  // ---------------------------------------------------------------------------

  /**
   * Translucent candidate pad + piece-shaped ghost + centreline guide;
   * green valid / red invalid / blue closes-circuit. The shape is derived
   * purely from the read-only preview node's type/heading/position plus the
   * authoritative exit-state delta tables — never from builder internals —
   * so the preview stays fully decoupled from commit.
   */
  private refreshGhost(preview: TrackPreview | null): void {
    const node = preview?.node ?? null;
    if (!preview || !node) {
      if (this.ghostSignature !== 'none') {
        this.ghostPad.visible = false;
        this.ghostLine.visible = false;
        this.ghostLoop.visible = false;
        this.ghostBrakeBar.visible = false;
        this.ghostShapeGroup.visible = false;
        this.ghostSignature = 'none';
      }
      return;
    }

    const color = !preview.valid
      ? COLOR_GHOST_INVALID
      : preview.closesCircuit
        ? COLOR_GHOST_CLOSES
        : COLOR_GHOST_VALID;
    const signature =
      `${preview.valid}${preview.closesCircuit}${node.x},${node.z},${node.y},` +
      `${node.heading},${node.type},${preview.points.length}`;

    if (signature !== this.ghostSignature) {
      this.ghostSignature = signature;
      this.ghostMaterial.color.setHex(color);
      this.ghostLineMaterial.color.setHex(color);

      this.ghostPad.visible = true;
      this.ghostPad.position.set(node.x + 0.5, node.y, node.z + 0.5);

      // M5 special-piece ghost visuals.
      const dir = headingVector(node.heading);
      this.ghostBrakeBar.visible = node.type === 'brakes';
      if (node.type === 'bank_left' || node.type === 'bank_right') {
        // Tilt the pad about the heading axis by the locked bank angle
        // (positive roll = bank RIGHT = right rail lower = rotate −φ about F).
        this.vForward.set(dir.x, 0, dir.z).normalize();
        this.ghostPad.quaternion.setFromAxisAngle(
          this.vForward,
          node.type === 'bank_right' ? -TRACK_BANK_ANGLE : TRACK_BANK_ANGLE,
        );
      } else {
        this.ghostPad.quaternion.identity();
      }
      // Piece-shaped candidate ghost (lazy per-type cache, shared material).
      const shape = this.getGhostPieceShape(node.type);
      for (const cached of this.ghostShapeCache.values()) cached.visible = false;
      shape.visible = true;
      shape.position.set(node.x + 0.5, node.y, node.z + 0.5);
      // Shapes author with entry heading north (−Z); the compass convention
      // (clockwise from above) maps to a NEGATIVE yaw about +Y.
      shape.rotation.set(0, (-node.heading * Math.PI) / 180, 0);
      this.ghostShapeGroup.visible = true;

      this.ghostLoop.visible = node.type === 'vertical_loop';
      if (node.type === 'vertical_loop') {
        // Ring lies in the vertical plane spanned by the heading and world up
        // (torus default plane is XY with normal +Z → rotate Z onto loop right
        // = normalize(H × up)).
        this.vRight.set(dir.x, 0, dir.z).cross(Y_AXIS).normalize();
        this.ghostLoop.quaternion.setFromUnitVectors(Z_AXIS, this.vRight);
        this.ghostLoop.position.set(
          node.x + 0.5,
          node.y + VERTICAL_LOOP_RADIUS,
          node.z + 0.5,
        );
      }

      // Guide segment: previous centre → candidate centre, or a stub along
      // the first piece's heading when only the candidate point exists.
      const positions = this.ghostLinePositions;
      if (preview.points.length >= 2) {
        const a = preview.points[preview.points.length - 2];
        positions[0] = a.x;
        positions[1] = a.y;
        positions[2] = a.z;
        positions[3] = node.x + 0.5;
        positions[4] = node.y;
        positions[5] = node.z + 0.5;
      } else {
        const cx = node.x + 0.5;
        const cz = node.z + 0.5;
        positions[0] = cx - dir.x * 0.5;
        positions[1] = node.y;
        positions[2] = cz - dir.z * 0.5;
        positions[3] = cx;
        positions[4] = node.y;
        positions[5] = cz;
      }
      const attribute = this.ghostLine.geometry.getAttribute('position');
      attribute.needsUpdate = true;
      this.ghostLine.geometry.setDrawRange(0, 2);
      this.ghostLine.visible = true;
    }

    // Subtle opacity pulse (purely cosmetic).
    const pulse = 0.5 + 0.18 * Math.sin(this.clock * 4.5);
    this.ghostMaterial.opacity = pulse;
    this.ghostLineMaterial.opacity = Math.min(1, pulse + 0.35);
  }

  /** Return the cached piece-shaped ghost for `type`, building it on demand. */
  private getGhostPieceShape(type: string): THREE.Group {
    const cached = this.ghostShapeCache.get(type);
    if (cached) return cached;
    const shape = this.buildGhostPieceShape(type);
    this.ghostShapeCache.set(type, shape);
    this.ghostShapeGroup.add(shape);
    return shape;
  }

  /**
   * Build one translucent piece-shaped ghost group. LOCAL SPACE CONTRACT:
   * origin at the candidate node centre (rail-top height), entry heading
   * north (−Z); `refreshGhost` positions/rotates the group per node.
   *
   * The spine's exit heading/height are looked up in the AUTHORITATIVE
   * `TRACK_EXIT_HEADING_DELTA` / `TRACK_HEIGHT_DELTA` tables, so the preview
   * can never drift from the core exit-state contract. Unknown (non-11)
   * open-union `TrackPieceType` strings degrade to the flat-piece deltas
   * (0°/0), same fallback as `SaveValidation`/`CoasterBuilder`.
   */
  private buildGhostPieceShape(type: string): THREE.Group {
    const shape = new THREE.Group();
    shape.name = `${this.namePrefix}.ghost.shape.${type}`;
    shape.visible = false;

    // Exit state from the authoritative tables (renderer never re-derives).
    const headingDelta = TRACK_EXIT_HEADING_DELTA[type] ?? 0;
    const heightDelta = TRACK_HEIGHT_DELTA[type] ?? 0;
    const exitHeading = ((headingDelta % 360) + 360) % 360;
    const exit = headingVector(exitHeading);
    const entryDir = new THREE.Vector3(0, 0, -1);
    const exitDir = new THREE.Vector3(exit.x, 0, exit.z);

    // Spine: enters half a tile behind the node centre travelling along the
    // entry heading, exits AT the next node's centre (exitDir × 1 tile, raised
    // by heightDelta) travelling along the exit heading — a cubic Bézier whose
    // end tangents are exactly those headings, matching how the placed spline
    // will run through the node centres.
    const start = new THREE.Vector3(0, 0, 0.5);
    const end = new THREE.Vector3(exitDir.x, heightDelta, exitDir.z);
    const controlIn = start.clone().addScaledVector(entryDir, 0.6);
    const controlOut = end.clone().addScaledVector(exitDir, -0.6);
    const curve = new THREE.CubicBezierCurve3(start, controlIn, controlOut, end);
    shape.add(
      new THREE.Mesh(
        new THREE.TubeGeometry(curve, 24, GHOST_SPINE_RADIUS, 6, false),
        this.ghostMaterial,
      ),
    );

    // Arrowhead at the NEXT node centre, tilted by the height delta so rises
    // point up and drops point down. The chord from 60% along the spine to
    // the end carries the full vertical component (the exact end tangent is
    // the horizontal exit heading), and is never vertical for a 0.5 rise.
    const arrowDirection = end.clone().sub(curve.getPointAt(0.6)).normalize();
    const arrow = new THREE.ConeGeometry(GHOST_ARROW_RADIUS, GHOST_ARROW_HEIGHT, 10);
    arrow.applyQuaternion(
      new THREE.Quaternion().setFromUnitVectors(Y_AXIS, arrowDirection),
    );
    arrow.translate(end.x, end.y, end.z);
    shape.add(new THREE.Mesh(arrow, this.ghostMaterial));

    // Recognizable per-kind accents (bank tilt / brake bar / loop ring live
    // on the persistent pad+ring and are unchanged).
    switch (type) {
      case 'station': {
        // Twin side platforms flanking the straight spine.
        for (const side of [-1, 1] as const) {
          const platform = new THREE.BoxGeometry(0.26, 0.14, 1.5);
          platform.translate(side * 0.45, -0.08, -0.25);
          shape.add(new THREE.Mesh(platform, this.ghostMaterial));
        }
        break;
      }
      case 'flat': {
        const deck = new THREE.BoxGeometry(0.7, 0.05, 1.4);
        deck.translate(0, -0.07, -0.2);
        shape.add(new THREE.Mesh(deck, this.ghostMaterial));
        break;
      }
      case 'chain_lift': {
        // Chain crossbars marching up the rising spine (lift-hill tell).
        const linkCount = 6;
        for (let i = 0; i < linkCount; i++) {
          const t = 0.12 + (i * 0.72) / (linkCount - 1);
          const point = curve.getPointAt(t);
          const tangent = curve.getTangentAt(t).normalize();
          const right = new THREE.Vector3().crossVectors(tangent, Y_AXIS);
          if (right.lengthSq() < 1e-10) continue;
          right.normalize();
          const up = new THREE.Vector3().crossVectors(right, tangent).normalize();
          const link = new THREE.BoxGeometry(0.3, 0.05, 0.07);
          const mesh = new THREE.Mesh(link, this.ghostMaterial);
          mesh.matrixAutoUpdate = false;
          mesh.matrix.makeBasis(right, up, tangent.clone().negate()).setPosition(point);
          shape.add(mesh);
        }
        break;
      }
      default:
        break;
    }

    // Non-pickable belt-and-braces (same convention as NextPlacementMarkerMesh;
    // `SceneManager.pickTile` only ever raycasts its explicit target list).
    shape.traverse((object) => {
      object.raycast = () => {};
    });
    return shape;
  }

  // ---------------------------------------------------------------------------
  // Spline train
  // ---------------------------------------------------------------------------

  /** Place the three cars at `path.sampleAtDistance(carDistances[k])`. */
  private refreshTrain(train: CoasterTrain | null): void {
    const path = this.coaster?.path ?? null;
    const usable =
      path !== null && train !== null && train.carDistances.length >= TRAIN_CAR_COUNT;

    for (let k = 0; k < this.cars.length; k++) {
      const car = this.cars[k];
      if (!usable || k >= TRAIN_CAR_COUNT) {
        car.visible = false;
        continue;
      }
      const sample = path!.sampleAtDistance(train!.carDistances[k]);
      // M5: honour the locked right/up frame (continuous + inverted at loop
      // apexes); legacy samples fall back to the tangent-only frame.
      if (!this.setFrameFromSample(sample)) {
        car.visible = false;
        continue;
      }
      car.quaternion.setFromRotationMatrix(this.basis);
      car.position.set(sample.position.x, sample.position.y, sample.position.z);
      car.visible = true;
    }
  }

  // ---------------------------------------------------------------------------
  // Teardown
  // ---------------------------------------------------------------------------

  dispose(): void {
    this.disposeTrackBuild();
    this.disposeBlueprintGhostBuild();
    // Piece-shaped ghost cache: every shape mesh owns a unique geometry.
    this.ghostShapeGroup.traverse((object) => {
      if (object instanceof THREE.Mesh) object.geometry.dispose();
    });
    this.ghostShapeCache.clear();
    this.blueprintSignature = '';
    this.blueprintSourceMap = null;
    if (this.nextHintMarker) {
      this.group.remove(this.nextHintMarker.group);
      this.nextHintMarker.dispose();
      this.nextHintMarker = null;
    }
    if (this.rideabilityMarker) {
      this.group.remove(this.rideabilityMarker.group);
      this.rideabilityMarker.dispose();
      this.rideabilityMarker = null;
    }
    this.group.clear();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
  }

  /** Dispose + detach every geometry/mesh produced by the last track build. */
  private disposeTrackBuild(): void {
    const { railMeshes, tieMesh, supportMesh } = this.build;
    for (const mesh of railMeshes) {
      this.trackGroup.remove(mesh);
      mesh.geometry.dispose();
    }
    for (const instanced of [tieMesh, supportMesh]) {
      if (!instanced) continue;
      this.trackGroup.remove(instanced);
      instanced.geometry.dispose();
      instanced.dispose();
    }
    this.build = { railMeshes: [], tieMesh: null, supportMesh: null };
  }

  /** Dispose + detach every mesh produced by the last blueprint-ghost build. */
  private disposeBlueprintGhostBuild(): void {
    const { rail, pads, boundsLine } = this.blueprintBuild;
    if (rail) {
      this.blueprintGroup.remove(rail);
      rail.geometry.dispose();
    }
    if (pads) {
      this.blueprintGroup.remove(pads);
      pads.geometry.dispose();
      pads.dispose();
    }
    if (boundsLine) {
      this.blueprintGroup.remove(boundsLine);
      boundsLine.geometry.dispose();
    }
    this.blueprintBuild = { rail: null, pads: null, boundsLine: null };
  }
}

/**
 * Bilinear terrain height (world Y) under world point (x, z), interpolated
 * over the four corner heights of the containing tile (contract "Tile corners"
 * convention: NW=(tx,tz), NE=(tx+1,tz), SE=(tx+1,tz+1), SW=(tx,tz+1)).
 */
function terrainHeightAt(map: WorldMapContract, x: number, z: number): number {
  const tx = Math.min(Math.max(Math.floor(x), 0), map.width - 1);
  const tz = Math.min(Math.max(Math.floor(z), 0), map.height - 1);
  const fx = Math.min(Math.max(x - tx, 0), 1);
  const fz = Math.min(Math.max(z - tz, 0), 1);
  const nw = (map.getCornerHeight(tx, tz) ?? 0) * ELEVATION_UNIT;
  const ne = (map.getCornerHeight(tx + 1, tz) ?? 0) * ELEVATION_UNIT;
  const se = (map.getCornerHeight(tx + 1, tz + 1) ?? 0) * ELEVATION_UNIT;
  const sw = (map.getCornerHeight(tx, tz + 1) ?? 0) * ELEVATION_UNIT;
  const north = nw + (ne - nw) * fx;
  const south = sw + (se - sw) * fx;
  return north + (south - north) * fz;
}
