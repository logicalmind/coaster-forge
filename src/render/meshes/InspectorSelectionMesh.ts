/**
 * InspectorSelectionMesh — in-world "what am I looking at" highlight for the
 * Inspect flow (AGENTS.md §2 Lane 2, §3; renderer-local, no core state).
 *
 * Driven ENTIRELY by a renderer-local nullable `InspectorSelectionTarget`
 * pushed through `SceneManager.setInspectorSelection()` (Lane 3 owns which
 * card/inspector is open and supplies the read-only facts; the renderer only
 * paints them). It is INDEPENDENT of every build-time marker:
 *  - PlacementPreviewMesh: green/red/cyan/teal/amber GHOSTS (translucent,
 *    build vocabulary);
 *  - NextPlacementMarkerMesh: white/amber next-target tile;
 *  - RideabilityProblemMarkerMesh: red per-tile warning.
 * This highlight therefore uses its OWN violet + white-keyline vocabulary AND
 * a distinct shape language (ground footprint FRAMES + macro AABB corner
 * BRACKETS + a circuit START arrow), so it is never colour-only and never
 * reads as a build preview.
 *
 * Visual language per target kind:
 *  - COASTER: a terrain-conforming outline FRAME on every tile of the
 *    selected circuit (nodes deduplicated) plus optional booth tiles (each
 *    booth tile also carries a centre diamond so facilities read
 *    differently from plain track), macro L-brackets at the four corners of
 *    the circuit's axis-aligned FOOTPRINT box, and a white START arrow on
 *    the first node pointing along its heading. Two inspected coasters are
 *    always distinguishable (own footprints + own start arrow), and the
 *    highlight NEVER touches another ride's tiles.
 *  - FLAT: same footprint frame + AABB bracket vocabulary over the ride's
 *    footprint tiles (no start arrow — flat rides have no circuit).
 *  - GUEST: a static violet ground RING with white corner BRACKETS, built
 *    ONCE and only TRANSLATED to the guest's LAST RENDERED pose each frame.
 *    The pose comes from `GuestRenderer.getRenderedPose` (populated from the
 *    compaction-packed instance pass), so an unrendered guest ('riding',
 *    removed, or no guest view wired) shows NO stale ring — the highlight is
 *    hidden by construction.
 *
 * Static by construction: no hover dependence, no pulse/spin, no animation
 * (the guest ring FOLLOWS the walking guest because the target moves, not
 * because the marker animates). Every mesh raycasts as empty
 * (`raycast = noop`), and no SceneManager picker ever includes this group,
 * so the highlight is fully pick-through.
 *
 * Resource strategy (RideabilityProblemMarkerMesh convention): materials are
 * created ONCE; ride geometries rebuild ONLY when a cheap signature over the
 * target tiles + `map.revision` changes (or the map INSTANCE changes), and
 * every replaced geometry is disposed exactly once in that rebuild or in
 * `dispose()`. The guest ring geometries/materials are built once at
 * construction and never rebuilt (position-only updates). `refresh(null)`
 * clears.
 */

import * as THREE from 'three';
import type { GridPos, TrackNode, WorldMap as WorldMapContract } from '../../core/types.ts';
import { ELEVATION_UNIT } from '../../core/types.ts';

/**
 * Renderer-local selection contract (pushed by Lane 3 through
 * `SceneManager.setInspectorSelection`). Deliberately NOT a core type: the
 * renderer never imports park internals — Lane 3 passes the exact read-only
 * facts (circuit nodes, booth/footprint tiles, guest id) it wants highlighted.
 */
export type InspectorSelectionTarget =
  | {
      readonly kind: 'coaster';
      /** Full selected circuit, travel order; first node seeds the start arrow. */
      readonly nodes: readonly TrackNode[];
      /** Optional entrance/exit booth tiles belonging to the inspected coaster. */
      readonly boothTiles?: readonly GridPos[];
    }
  | {
      readonly kind: 'flat';
      /** Occupied footprint tiles of the inspected flat ride. */
      readonly footprint: readonly GridPos[];
    }
  | {
      readonly kind: 'guest';
      readonly guestId: number;
    };

/**
 * Last RENDERED pose (feet position, tile-centre world coords) of a visible
 * guest instance, as recorded by `GuestRenderer.refresh`. `null` means the
 * guest was not drawn in the latest frame.
 */
export interface GuestRenderPose {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Violet selection bars — distinct from every build-preview colour. */
const COLOR_SEL = 0xc084fc;
/** White keyline underlay (legibility on grass/dirt/water/path/track). */
const COLOR_KEY = 0xf8fafc;

/** Elevation offsets (above the rideability marker's 0.046/0.058 so a shared
 * tile never z-fights that warning). */
const KEY_EPS = 0.07;
const BAR_EPS = 0.082;

/** Per-tile footprint frame: inset from the tile edge + bar half-width. */
const FRAME_INSET = 0.055;
const FRAME_HALF_WIDTH = 0.034;
/** Macro AABB corner brackets: outward offset, arm length clamp, half-width. */
const AABB_OUTSET = 0.12;
const ARM_MIN = 0.45;
const ARM_MAX = 1.15;
const AABB_HALF_WIDTH = 0.052;
/** White keyline growth around every violet bar. */
const KEY_PAD = 0.03;
/** Guest ring + bracket sizing (ring sits at the feet; brackets frame it). */
const RING_RADIUS = 0.37;
const RING_TUBE = 0.046;
const RING_KEY_TUBE = 0.061;
const BRACKET_ARM = 0.16;
const BRACKET_HALF = 0.028;
const BRACKET_REACH = 0.49;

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

/**
 * Terrain height (world Y) at tile-space point (x, z) EXACTLY as
 * `TerrainMesh.buildTopGeometry` renders it (NW–SE diagonal planar
 * triangles, NOT bilinear) — same convention as RideabilityProblemMarkerMesh.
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

/** Per-tile outline frame: four thin bars inset just inside the tile edges. */
function frameBars(): Bar[] {
  const i = FRAME_INSET;
  const len = 0.5 - i;
  return [
    { cx: 0.5, cz: i, halfLen: len, halfWidth: FRAME_HALF_WIDTH, angle: 0 },
    { cx: 0.5, cz: 1 - i, halfLen: len, halfWidth: FRAME_HALF_WIDTH, angle: 0 },
    { cx: i, cz: 0.5, halfLen: len, halfWidth: FRAME_HALF_WIDTH, angle: Math.PI / 2 },
    { cx: 1 - i, cz: 0.5, halfLen: len, halfWidth: FRAME_HALF_WIDTH, angle: Math.PI / 2 },
  ];
}

/** Centre diamond (booth-facility differentiator on top of the frame). */
function diamondBars(): Bar[] {
  return [
    { cx: 0.5, cz: 0.5, halfLen: 0.13, halfWidth: 0.035, angle: Math.PI / 4 },
    { cx: 0.5, cz: 0.5, halfLen: 0.13, halfWidth: 0.035, angle: -Math.PI / 4 },
  ];
}

const FRAME = frameBars();
const DIAMOND = diamondBars();

/** World XZ direction for a `heading` (0=N …, clockwise from above). */
function headingVector(heading: number): { dx: number; dz: number } {
  switch (((heading % 360) + 360) % 360) {
    case 90:
      return { dx: 1, dz: 0 };
    case 180:
      return { dx: 0, dz: 1 };
    case 270:
      return { dx: -1, dz: 0 };
    default:
      return { dx: 0, dz: -1 };
  }
}

/** Start-arrow bars on the first circuit node (shaft + arrowhead). */
function startArrowBars(heading: number): Bar[] {
  const { dx, dz } = headingVector(heading);
  const angle = Math.atan2(dz, dx);
  const px = -dz;
  const pz = dx;
  const head = (side: number): Bar => ({
    cx: 0.5 + dx * 0.15 + px * side * 0.075,
    cz: 0.5 + dz * 0.15 + pz * side * 0.075,
    halfLen: 0.1,
    halfWidth: 0.032,
    angle: angle + side * 2.5,
  });
  return [
    { cx: 0.5 - dx * 0.06, cz: 0.5 - dz * 0.06, halfLen: 0.2, halfWidth: 0.045, angle },
    head(1),
    head(-1),
  ];
}

/** Deduplicated footprint tile with its role flags. */
interface FootprintTile {
  x: number;
  z: number;
  /** Entrance/exit booth tile (also gets the centre diamond). */
  booth: boolean;
  /** First circuit node (also gets the white start arrow — coaster only). */
  start: boolean;
  startHeading: number;
}

export class InspectorSelectionMesh {
  readonly group = new THREE.Group();

  /** Ride footprint part: rebuilt geometry (signature-deduped). */
  private readonly rideGroup = new THREE.Group();
  private readonly keyMesh: THREE.Mesh;
  private readonly barMesh: THREE.Mesh;
  private readonly startMesh: THREE.Mesh;
  private readonly keyMaterial: THREE.MeshBasicMaterial;
  private readonly barMaterial: THREE.MeshBasicMaterial;
  private readonly startMaterial: THREE.MeshBasicMaterial;
  private readonly materials: THREE.Material[];
  /** Geometries replaced by the next ride-part rebuild (disposed once). */
  private geometries: THREE.BufferGeometry[] = [];
  /** Signature of the last applied ride state ('' = ride part hidden). */
  private signature = '';
  /** Last ride target REFERENCE (fast no-op path for stable Lane 3 pushes). */
  private sourceTarget: InspectorSelectionTarget | null = null;
  /** Last `map.revision` the ride geometry conformed to. */
  private sourceRevision = -1;
  /** Last map INSTANCE (guards in-place park replacement at equal revision). */
  private sourceMap: WorldMapContract | null = null;

  /** Guest part: built ONCE, position-only updates (never rebuilt). */
  private readonly guestGroup = new THREE.Group();
  private readonly guestRing: THREE.Mesh;
  private readonly guestKeyRing: THREE.Mesh;
  private readonly guestGeometry: THREE.BufferGeometry[] = [];
  private readonly guestBracketGeometry: THREE.BoxGeometry;

  /** Id whose pose was last applied (avoids redundant matrix churn). */
  private appliedGuestId: number | null = null;

  constructor() {
    this.group.name = 'inspector.selection';
    this.group.visible = false;

    // Opaque violet + white keyline with depth writes ON (same conviction as
    // the rideability marker: the selection must survive track/terrain
    // clutter without a render-order dance and stays readable in stills).
    this.keyMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_KEY,
      side: THREE.DoubleSide,
    });
    this.barMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_SEL,
      side: THREE.DoubleSide,
    });
    this.startMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_KEY,
      side: THREE.DoubleSide,
    });
    this.materials = [this.keyMaterial, this.barMaterial, this.startMaterial];

    const empty = new THREE.BufferGeometry();
    this.geometries.push(empty);
    this.keyMesh = new THREE.Mesh(empty, this.keyMaterial);
    this.barMesh = new THREE.Mesh(empty, this.barMaterial);
    this.startMesh = new THREE.Mesh(empty, this.startMaterial);
    this.keyMesh.name = 'inspector.selection.keyline';
    this.barMesh.name = 'inspector.selection.bars';
    this.startMesh.name = 'inspector.selection.start';
    this.rideGroup.name = 'inspector.selection.ride';
    this.rideGroup.add(this.keyMesh, this.barMesh, this.startMesh);

    // --- guest ring (static geometry, translated to the rendered pose) ---
    this.guestGroup.name = 'inspector.selection.guest';
    const ringGeometry = new THREE.TorusGeometry(RING_RADIUS, RING_TUBE, 8, 32);
    ringGeometry.rotateX(-Math.PI / 2);
    const keyRingGeometry = new THREE.TorusGeometry(RING_RADIUS, RING_KEY_TUBE, 8, 32);
    keyRingGeometry.rotateX(-Math.PI / 2);
    this.guestRing = new THREE.Mesh(ringGeometry, this.barMaterial);
    this.guestKeyRing = new THREE.Mesh(keyRingGeometry, this.keyMaterial);
    this.guestRing.name = 'inspector.selection.guest.ring';
    this.guestKeyRing.name = 'inspector.selection.guest.ring-key';
    this.guestGeometry.push(ringGeometry, keyRingGeometry);

    // Four violet ground L-brackets framing the ring at the diagonals.
    this.guestBracketGeometry = new THREE.BoxGeometry(BRACKET_ARM, 0.02, BRACKET_HALF);
    const reach = BRACKET_REACH;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const x = sx * reach;
        const z = sz * reach;
        const inwardX = -sx * (BRACKET_ARM / 2 + 0.04);
        const inwardZ = -sz * (BRACKET_ARM / 2 + 0.04);
        const barX = new THREE.Mesh(this.guestBracketGeometry, this.barMaterial);
        barX.position.set(x + inwardX, 0.03, z);
        const barZ = new THREE.Mesh(this.guestBracketGeometry, this.barMaterial);
        barZ.rotation.y = Math.PI / 2;
        barZ.position.set(x, 0.03, z + inwardZ);
        this.guestGroup.add(barX, barZ);
      }
    }
    this.guestGroup.add(this.guestKeyRing, this.guestRing);
    this.guestKeyRing.position.y = 0.045;
    this.guestRing.position.y = 0.079;
    this.guestGroup.visible = false;

    this.group.add(this.rideGroup, this.guestGroup);

    // The highlight must never intercept picks (pick-through), same
    // convention as PlacementPreviewMesh / RideabilityProblemMarkerMesh.
    this.group.traverse((child) => {
      child.raycast = () => {};
    });
  }

  // ---------------------------------------------------------------------------
  // Update
  // ---------------------------------------------------------------------------

  /**
   * Repaint the selection highlight, or clear it with `null`.
   *
   * `guestPose` is the LAST RENDERED pose of the targeted guest (from
   * `GuestRenderer.getRenderedPose`); when the kind is `'guest'` and the pose
   * is null (guest riding/removed/no view wired) the ring stays HIDDEN — a
   * stale or invisible guest is never highlighted.
   *
   * The ride part rebuilds only on signature / terrain-revision /
   * map-instance change; the guest part is a position-only translation.
   * Nothing here animates.
   * @returns true when any visible state changed.
   */
  refresh(
    target: InspectorSelectionTarget | null,
    map: WorldMapContract,
    guestPose: GuestRenderPose | null,
  ): boolean {
    if (this.disposedFlag) return false;
    let changed = false;

    // --- ride footprint part ---
    const rideTarget =
      target && target.kind !== 'guest'
        ? (target as CoasterTarget | FlatTarget)
        : null;
    if (rideTarget) {
      // Fast path: same target REFERENCE + same map revision + same map
      // instance → geometry is already correct (no per-frame allocation).
      // When the reference changes, a cheap content signature still skips
      // rebuilds for re-pushed identical footprints.
      if (
        rideTarget !== this.sourceTarget ||
        map.revision !== this.sourceRevision ||
        map !== this.sourceMap
      ) {
        const tiles = collectTiles(rideTarget);
        if (tiles.tiles.length === 0) {
          // Empty footprint (no nodes / no tiles) — nothing to highlight.
          this.clearRide();
          this.sourceTarget = rideTarget;
          this.sourceRevision = map.revision;
          this.sourceMap = map;
          this.guestGroup.visible = false;
          this.appliedGuestId = null;
          changed = true;
          return this.finaliseVisibility(changed);
        }
        const signature = `${tiles.signature}|${tiles.startTile ?? '-'}|${map.revision}`;
        if (signature !== this.signature || map !== this.sourceMap) {
          this.rebuild(tiles, map);
          this.signature = signature;
          changed = true;
        }
        this.sourceTarget = rideTarget;
        this.sourceRevision = map.revision;
        this.sourceMap = map;
      }
      if (!this.rideGroup.visible && this.signature !== '') {
        this.rideGroup.visible = true;
        changed = true;
      }
    } else if (this.signature !== '' || this.rideGroup.visible) {
      this.clearRide();
      changed = true;
    }

    // --- guest ring part ---
    if (target && target.kind === 'guest') {
      if (guestPose) {
        if (
          this.appliedGuestId !== target.guestId ||
          !this.guestGroup.visible
        ) {
          this.appliedGuestId = target.guestId;
          this.guestGroup.visible = true;
          changed = true;
        }
        // Position-only follow of the RENDERED pose (feet, tile-centre
        // coords). The ring itself never animates.
        this.guestGroup.position.set(guestPose.x, guestPose.y + 0.006, guestPose.z);
      } else if (this.guestGroup.visible || this.appliedGuestId !== null) {
        this.guestGroup.visible = false;
        this.appliedGuestId = null;
        changed = true;
      }
    } else if (this.guestGroup.visible || this.appliedGuestId !== null) {
      this.guestGroup.visible = false;
      this.appliedGuestId = null;
      changed = true;
    }

    const visible = this.rideGroup.visible || this.guestGroup.visible;
    if (this.group.visible !== visible) {
      this.group.visible = visible;
      changed = true;
    }
    return changed;
  }

  /** Sync the wrapper group's visibility with its two parts. */
  private finaliseVisibility(changed: boolean): boolean {
    const visible = this.rideGroup.visible || this.guestGroup.visible;
    if (this.group.visible !== visible) {
      this.group.visible = visible;
      changed = true;
    }
    return changed;
  }

  private disposedFlag = false;

  /** Rebuild all ride plates for one footprint state (old geometries disposed). */
  private rebuild(tiles: CollectedTiles, map: WorldMapContract): void {
    for (const geometry of this.geometries) geometry.dispose();
    this.geometries = [];

    const yAt = (x: number, z: number): number => terrainSurfaceY(map, x, z);
    const keyPositions: number[] = [];
    const barPositions: number[] = [];
    const startPositions: number[] = [];

    // Per-tile outline frames (+ booth diamonds + start arrow).
    for (const tile of tiles.tiles) {
      for (const bar of FRAME) {
        pushBar(keyPositions, tile.x, tile.z, bar, KEY_PAD, (x, z) => yAt(x, z) + KEY_EPS);
        pushBar(barPositions, tile.x, tile.z, bar, 0, (x, z) => yAt(x, z) + BAR_EPS);
      }
      if (tile.booth) {
        for (const bar of DIAMOND) {
          pushBar(barPositions, tile.x, tile.z, bar, 0, (x, z) => yAt(x, z) + BAR_EPS);
        }
      }
      if (tile.start) {
        for (const bar of startArrowBars(tile.startHeading)) {
          pushBar(startPositions, tile.x, tile.z, bar, 0, (x, z) => yAt(x, z) + BAR_EPS + 0.01);
        }
      }
    }

    // Macro AABB corner brackets around the whole footprint.
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const tile of tiles.tiles) {
      if (tile.x < minX) minX = tile.x;
      if (tile.x > maxX) maxX = tile.x;
      if (tile.z < minZ) minZ = tile.z;
      if (tile.z > maxZ) maxZ = tile.z;
    }
    const x0 = minX - AABB_OUTSET;
    const x1 = maxX + 1 + AABB_OUTSET;
    const z0 = minZ - AABB_OUTSET;
    const z1 = maxZ + 1 + AABB_OUTSET;
    const arm = Math.min(ARM_MAX, Math.max(ARM_MIN, Math.min(x1 - x0, z1 - z0) * 0.3));
    for (const [cx, cz, dx, dz] of [
      [x0, z0, 1, 1],
      [x1, z0, -1, 1],
      [x0, z1, 1, -1],
      [x1, z1, -1, -1],
    ] as const) {
      const arms: Bar[] = [
        { cx: cx - tiles.originX + dx * arm * 0.5, cz: cz - tiles.originZ, halfLen: arm / 2, halfWidth: AABB_HALF_WIDTH, angle: 0 },
        { cx: cx - tiles.originX, cz: cz - tiles.originZ + dz * arm * 0.5, halfLen: arm / 2, halfWidth: AABB_HALF_WIDTH, angle: Math.PI / 2 },
      ];
      for (const bar of arms) {
        pushBar(keyPositions, tiles.originX, tiles.originZ, bar, KEY_PAD, (x, z) => yAt(x, z) + KEY_EPS);
        pushBar(barPositions, tiles.originX, tiles.originZ, bar, 0, (x, z) => yAt(x, z) + BAR_EPS);
      }
    }

    this.keyMesh.geometry = this.finishGeometry(keyPositions);
    this.barMesh.geometry = this.finishGeometry(barPositions);
    this.startMesh.geometry = this.finishGeometry(startPositions);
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

  /** Hide + empty the ride part (guest part untouched). */
  private clearRide(): void {
    this.rideGroup.visible = false;
    this.signature = '';
    this.sourceTarget = null;
    this.sourceRevision = -1;
    this.sourceMap = null;
    for (const geometry of this.geometries) geometry.dispose();
    const empty = new THREE.BufferGeometry();
    this.geometries = [empty];
    this.keyMesh.geometry = empty;
    this.barMesh.geometry = empty;
    this.startMesh.geometry = empty;
  }

  // ---------------------------------------------------------------------------
  // Teardown
  // ---------------------------------------------------------------------------

  dispose(): void {
    if (this.disposedFlag) return;
    this.disposedFlag = true;
    this.group.clear();
    for (const geometry of this.geometries) geometry.dispose();
    for (const geometry of this.guestGeometry) geometry.dispose();
    this.guestBracketGeometry.dispose();
    for (const material of this.materials) material.dispose();
    this.geometries.length = 0;
    this.group.visible = false;
    this.signature = '';
    this.sourceTarget = null;
    this.sourceRevision = -1;
    this.sourceMap = null;
    this.appliedGuestId = null;
  }
}

// -----------------------------------------------------------------------------
// Target → footprint collection (module-level so `refresh` stays small)
// -----------------------------------------------------------------------------

interface CollectedTiles {
  tiles: FootprintTile[];
  /** `x,z,heading` of the start tile (coaster only), for the signature. */
  startTile: string | null;
  /** Cheap stable content signature over the deduplicated tile set. */
  signature: string;
  /** Shared tile origin used while emitting AABB bracket bars. */
  originX: number;
  originZ: number;
}

type CoasterTarget = Extract<InspectorSelectionTarget, { kind: 'coaster' }>;
type FlatTarget = Extract<InspectorSelectionTarget, { kind: 'flat' }>;

function collectTiles(target: CoasterTarget | FlatTarget): CollectedTiles {
  const tiles: FootprintTile[] = [];
  const index = new Map<string, FootprintTile>();
  const add = (x: number, z: number, booth: boolean): FootprintTile => {
    const key = `${x},${z}`;
    let tile = index.get(key);
    if (!tile) {
      tile = { x, z, booth, start: false, startHeading: 0 };
      index.set(key, tile);
      tiles.push(tile);
    } else if (booth) {
      tile.booth = true;
    }
    return tile;
  };

  let startTile: string | null = null;
  if (target.kind === 'coaster') {
    const nodes = target.nodes ?? [];
    for (const node of nodes) add(node.x, node.z, false);
    for (const booth of target.boothTiles ?? []) add(booth.x, booth.z, true);
    const first = nodes[0];
    if (first) {
      const tile = index.get(`${first.x},${first.z}`);
      if (tile) {
        tile.start = true;
        tile.startHeading = first.heading;
        startTile = `${first.x},${first.z},${first.heading}`;
      }
    }
  } else {
    for (const tile of target.footprint ?? []) add(tile.x, tile.z, false);
  }

  let signature = '';
  for (const tile of tiles) signature += `${tile.x},${tile.z}${tile.booth ? 'b' : ''};`;

  const first = tiles[0];
  return {
    tiles,
    startTile,
    signature,
    originX: first ? first.x : 0,
    originZ: first ? first.z : 0,
  };
}
