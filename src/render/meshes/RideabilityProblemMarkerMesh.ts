/**
 * RideabilityProblemMarkerMesh — standalone persistent "a ride on this tile
 * would STALL here" warning marker (manual rideability check; AGENTS.md §2
 * Lane 2, §3).
 *
 * Driven ENTIRELY by a renderer-local nullable `GridPos` supplied through the
 * OPTIONAL `CoasterRenderView.getRideabilityProblem()` surface (Lane 3 owns
 * the physics prediction; the renderer only paints the tile it names). It is
 * deliberately INDEPENDENT of the grounded `NextPlacementMarkerMesh` next-
 * target: different tile semantics, different colour AND shape vocabulary.
 *
 * Visual language (high contrast + shape, never colour alone):
 *  - RED corner BRACKETS hugging the tile edges (the universal "problem
 *    region" crop-mark gesture) — these sit at the tile perimeter, so the
 *    amber next-target frame/fill/arrow in the tile INTERIOR stays readable
 *    when both markers share one tile;
 *  - a RED centre X (crossed diagonal bars) for the "no-go" reading;
 *  - every red bar rides on a slightly larger WHITE underlay plate, giving a
 *    white keyline that keeps the warning legible on grass, dirt, water,
 *    paths and track alike.
 *
 * Anchoring (works at overview AND on elevated track):
 *  - GROUND mode (default): bars conform vertex-by-vertex to the exact
 *    terrain planes using the SAME corner heights + NW–SE diagonal triangle
 *    split as `TerrainMesh.buildTopGeometry` (identical convention to
 *    `NextPlacementMarkerMesh`), so on slopes the warning reads as painted
 *    on the ground instead of a floating square.
 *  - ELEVATED mode (a rail-top world Y is supplied for this tile and sits
 *    meaningfully above the terrain, e.g. the stall tile carries an elevated
 *    node/candidate): the whole marker is laid FLAT just above the rail
 *    height so it is not buried under (or hidden behind) the elevated
 *    track when seen from the overview camera.
 *  - SAME-TILE + GROUND overlap (`sharedWithHint`) — the problem tile equals
 *    the next-placement hint tile and there is no elevated rail to climb:
 *    the marker is raised on a clear HEIGHT OFFSET above the ground so the
 *    next-target's fill and arrow stay visible underneath it, instead of
 *    being plastered over.
 *
 * Static by construction: no hover dependence, no animation, no pulse — the
 * warning reads in a frozen frame. Every mesh raycasts as empty
 * (`raycast = noop`), belt-and-braces on top of `SceneManager.pickTile`
 * only ever raycasting its explicit terrain/water/deck target list, so this
 * marker can never block tile picks (pick-through).
 *
 * Resource strategy (NextPlacementMarkerMesh convention): materials are
 * created ONCE; geometries rebuild ONLY when a cheap signature over the
 * problem tile + anchor height + shared flag + `map.revision` changes (or
 * the map INSTANCE changes), and every replaced geometry is disposed
 * exactly once in that rebuild or in `dispose()`. `refresh(null)` clears.
 */

import * as THREE from 'three';
import type { GridPos, WorldMap as WorldMapContract } from '../../core/types.ts';
import { ELEVATION_UNIT } from '../../core/types.ts';

/** Red warning bars (matches the ghost-invalid red vocabulary). */
const COLOR_WARN = 0xef4444;
/** White keyline underlay + ground-mode contrast layer. */
const COLOR_KEY = 0xf8fafc;

/** Elevation offsets so stacked layers never z-fight each other/terrain. */
const KEY_EPS = 0.046;
const BAR_EPS = 0.058;

/** Height offset (world units) used when sharing a ground tile with the hint. */
const SHARED_LIFT = 0.45;
/** Rail-vs-terrain gap (world units) that switches to ELEVATED mode. */
const ELEVATED_THRESHOLD = 0.22;
/** Flat elevated plate sits this far above the rail-top anchor Y. */
const ELEVATED_EPS = 0.06;

/** Half-extent of the bracket band hugging each tile corner. */
const BRACKET_INSET = 0.05;
const BRACKET_LEN = 0.26;
const BRACKET_HALF_WIDTH = 0.05;
/** Centre X crossed bars. */
const X_HALF_LEN = 0.2;
const X_HALF_WIDTH = 0.05;
/** White keyline growth around every red bar. */
const KEY_PAD = 0.045;

/** One oriented rectangle in tile-local space (centred, yawed about centre). */
interface Bar {
  /** Tile-local centre X (0..1). */
  cx: number;
  /** Tile-local centre Z (0..1). */
  cz: number;
  /** Half length along the bar axis. */
  halfLen: number;
  /** Half width across the bar axis. */
  halfWidth: number;
  /** Yaw (radians, +X axis → bar axis, clockwise seen from +Y). */
  angle: number;
}

/** The warning glyph: four corner brackets + a centre X (12 bars). */
function buildBars(): Bar[] {
  const bars: Bar[] = [];
  const c = 0.5;
  // Corner brackets: two bars per corner running along the tile edges.
  const edge = 0.5 - BRACKET_INSET;
  const arm = BRACKET_LEN / 2 + BRACKET_INSET / 2;
  const corners: ReadonlyArray<readonly [number, number, number, number]> = [
    // [cornerX, cornerZ, dirX, dirZ]
    [c - edge, c - edge, 1, 0],
    [c - edge, c - edge, 0, 1],
    [c + edge, c - edge, -1, 0],
    [c + edge, c - edge, 0, 1],
    [c - edge, c + edge, 1, 0],
    [c - edge, c + edge, 0, -1],
    [c + edge, c + edge, -1, 0],
    [c + edge, c + edge, 0, -1],
  ];
  for (const [px, pz, dx, dz] of corners) {
    bars.push({
      cx: px + dx * arm,
      cz: pz + dz * arm,
      halfLen: BRACKET_LEN / 2,
      halfWidth: BRACKET_HALF_WIDTH,
      angle: Math.atan2(dz, dx),
    });
  }
  // Centre X: two crossed diagonals.
  const diag = Math.PI / 4;
  bars.push({ cx: c, cz: c, halfLen: X_HALF_LEN, halfWidth: X_HALF_WIDTH, angle: diag });
  bars.push({ cx: c, cz: c, halfLen: X_HALF_LEN, halfWidth: X_HALF_WIDTH, angle: -diag });
  return bars;
}

const WARN_BARS = buildBars();

/**
 * Terrain height (world Y) at tile-space point (x, z) EXACTLY as
 * `TerrainMesh.buildTopGeometry` renders it (NW–SE diagonal planar
 * triangles, NOT bilinear) — same convention as NextPlacementMarkerMesh.
 */
function terrainSurfaceY(map: WorldMapContract, x: number, z: number): number {
  const tx = Math.min(Math.max(Math.floor(x), 0), map.width - 1);
  const tz = Math.min(Math.max(Math.floor(z), 0), map.height - 1);
  const fx = x - Math.floor(x);
  const fz = z - Math.floor(z);
  const nw = (map.getCornerHeight(tx, tz) ?? 0) * ELEVATION_UNIT;
  const ne = (map.getCornerHeight(tx + 1, tz) ?? 0) * ELEVATION_UNIT;
  const se = (map.getCornerHeight(tx + 1, tz + 1) ?? 0) * ELEVATION_UNIT;
  const sw = (map.getCornerHeight(tx, tz + 1) ?? 0) * ELEVATION_UNIT;
  if (fx >= fz) {
    return nw + (ne - nw) * fx + (se - ne) * fz;
  }
  return nw + (sw - nw) * fz + (se - sw) * fx;
}

/** Append one XZ triangle with each vertex lifted by `yAt`. */
function pushTriangle(
  positions: number[],
  yAt: (x: number, z: number) => number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
): void {
  positions.push(ax, yAt(ax, az), az, bx, yAt(bx, bz), bz, cx, yAt(cx, cz), cz);
}

/** Append one oriented rectangle (two diagonal-split triangles) as `bar`. */
function pushBar(
  positions: number[],
  originX: number,
  originZ: number,
  bar: Bar,
  pad: number,
  yAt: (x: number, z: number) => number,
): void {
  const hl = bar.halfLen + pad;
  const hw = bar.halfWidth + pad;
  const cos = Math.cos(bar.angle);
  const sin = Math.sin(bar.angle);
  const w = (lx: number, lz: number): [number, number] => [
    originX + bar.cx + lx * cos - lz * sin,
    originZ + bar.cz + lx * sin + lz * cos,
  ];
  const [ax, az] = w(-hl, -hw);
  const [bx, bz] = w(hl, -hw);
  const [cx, cz] = w(hl, hw);
  const [dx, dz] = w(-hl, hw);
  pushTriangle(positions, yAt, ax, az, cx, cz, bx, bz);
  pushTriangle(positions, yAt, ax, az, dx, dz, cx, cz);
}

/** Marker layout modes (see file header). */
type AnchorMode = 'ground' | 'lifted' | 'elevated';

export class RideabilityProblemMarkerMesh {
  readonly group = new THREE.Group();

  private readonly keyMesh: THREE.Mesh;
  private readonly barMesh: THREE.Mesh;
  private readonly keyMaterial: THREE.MeshBasicMaterial;
  private readonly barMaterial: THREE.MeshBasicMaterial;
  private readonly materials: THREE.Material[];

  /** Geometries replaced by the next rebuild (disposed exactly once). */
  private geometries: THREE.BufferGeometry[] = [];

  /** Signature of the last applied state ('' = hidden / never shown). */
  private signature = '';
  /** Last map INSTANCE (guards in-place park replacement at equal revision). */
  private sourceMap: WorldMapContract | null = null;

  constructor() {
    this.group.name = 'coaster.rideability-problem';
    this.group.visible = false;

    // Opaque red + white keyline with depth writes ON: the warning must
    // survive z-confidently over track, ties and translucent ghosts without
    // any per-frame render-order dance.
    this.keyMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_KEY,
      side: THREE.DoubleSide,
    });
    this.barMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_WARN,
      side: THREE.DoubleSide,
    });
    this.materials = [this.keyMaterial, this.barMaterial];

    const empty = new THREE.BufferGeometry();
    this.geometries.push(empty);
    this.keyMesh = new THREE.Mesh(empty, this.keyMaterial);
    this.barMesh = new THREE.Mesh(empty, this.barMaterial);
    this.keyMesh.name = 'coaster.rideability-problem.keyline';
    this.barMesh.name = 'coaster.rideability-problem.bars';
    this.group.add(this.keyMesh, this.barMesh);

    // Markers must never intercept picks (same convention as
    // NextPlacementMarkerMesh / PlacementPreviewMesh).
    this.group.traverse((child) => {
      child.raycast = () => {};
    });
  }

  // ---------------------------------------------------------------------------
  // Update
  // ---------------------------------------------------------------------------

  /**
   * Repaint the warning marker for the given problem tile, or clear it with
   * `null`. `railY` (optional) is the rail-top world Y for that tile (placed
   * or candidate node); when it stands clearly above the terrain the marker
   * switches to a flat elevated plate. `sharedWithHint` (default false)
   * lifts a ground-mode marker so the next-target underneath stays visible.
   * Rebuilds only on signature / terrain-revision / map-instance change.
   * Never animates.
   * @returns true when the marker state changed.
   */
  refresh(
    problem: GridPos | null,
    map: WorldMapContract,
    railY: number | null = null,
    sharedWithHint = false,
  ): boolean {
    if (!problem) {
      if (this.signature === '') return false;
      this.group.visible = false;
      this.signature = '';
      this.sourceMap = null;
      return true;
    }

    const rail = railY !== null && Number.isFinite(railY) ? railY : null;
    const signature =
      `${problem.x},${problem.z},${rail === null ? '-' : rail.toFixed(2)}:` +
      `${sharedWithHint ? 1 : 0}:${map.revision}`;
    if (signature === this.signature && map === this.sourceMap) return false;

    this.rebuild(problem, map, rail, sharedWithHint);

    this.group.visible = true;
    this.signature = signature;
    this.sourceMap = map;
    return true;
  }

  /** Rebuild both plates for one problem state (old geometries disposed). */
  private rebuild(
    problem: GridPos,
    map: WorldMapContract,
    railY: number | null,
    sharedWithHint: boolean,
  ): void {
    for (const geometry of this.geometries) geometry.dispose();
    this.geometries = [];

    const centerX = problem.x + 0.5;
    const centerZ = problem.z + 0.5;
    const terrainY = terrainSurfaceY(map, centerX, centerZ);

    let mode: AnchorMode;
    if (railY !== null && railY - terrainY > ELEVATED_THRESHOLD) {
      mode = 'elevated';
    } else if (sharedWithHint) {
      mode = 'lifted';
    } else {
      mode = 'ground';
    }

    // Per-mode surface + per-layer offsets. GROUND conforms to the terrain
    // planes; LIFTED/ELEVATED are flat plates (constant Y) whose epsilons
    // only need to separate keyline from bars (they already clear the
    // ground/rail by a wide margin).
    let yAt: (x: number, z: number) => number;
    let keyOffset: number;
    let barOffset: number;
    if (mode === 'elevated') {
      const y = railY as number;
      yAt = () => y;
      keyOffset = ELEVATED_EPS;
      barOffset = ELEVATED_EPS + 0.012;
    } else if (mode === 'lifted') {
      const y = terrainY;
      yAt = () => y;
      keyOffset = SHARED_LIFT;
      barOffset = SHARED_LIFT + 0.012;
    } else {
      yAt = (x, z) => terrainSurfaceY(map, x, z);
      keyOffset = KEY_EPS;
      barOffset = BAR_EPS;
    }

    const keyPositions: number[] = [];
    const barPositions: number[] = [];
    for (const bar of WARN_BARS) {
      pushBar(keyPositions, problem.x, problem.z, bar, KEY_PAD, (x, z) => yAt(x, z) + keyOffset);
      pushBar(barPositions, problem.x, problem.z, bar, 0, (x, z) => yAt(x, z) + barOffset);
    }

    this.keyMesh.geometry = this.finishGeometry(keyPositions);
    this.barMesh.geometry = this.finishGeometry(barPositions);
  }

  private finishGeometry(positions: number[]): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(positions, 3),
    );
    this.geometries.push(geometry);
    return geometry;
  }

  // ---------------------------------------------------------------------------
  // Teardown
  // ---------------------------------------------------------------------------

  dispose(): void {
    this.group.clear();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
    this.geometries.length = 0;
    this.group.visible = false;
    this.signature = '';
    this.sourceMap = null;
  }
}
