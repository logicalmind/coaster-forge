/**
 * NextPlacementMarkerMesh — standalone persistent "place the next piece
 * HERE" tile target (Guided Ride Building; AGENTS.md §2 Lane 2, §3).
 *
 * Driven ENTIRELY by the locked read-only `TrackPlacementHint`
 * (src/core/types.ts: the exit tile / required heading / node y of an open
 * builder chain, `CoasterBuilder.getNextPlacement()`) plus a renderer-local
 * `ready` flag (Lane 3 says "the cursor currently previews a LEGAL place-
 * ment on this tile"). It never consults hover state directly, never moves
 * on its own and never animates, so the guidance reads in a frozen frame
 * (`prefers-reduced-motion` safe).
 *
 * UX-3 redesign: an earlier version floated a raised arrow badge on a stem,
 * which blind-novice testing read as "a different ground tile" hovering in
 * the world. The marker is now an unmistakable PAINTED-ON ground target:
 *
 *  - WHITE OUTLINE: a full-tile solid frame flush with the terrain
 *    (built from the SAME corner heights and the SAME NW–SE diagonal
 *    triangle split as `TerrainMesh.buildTopGeometry`, so on slopes it lies
 *    exactly in the ground plane instead of looking like a floating square);
 *  - AMBER FILL: a smaller inner tile-sized plate, same triangle
 *    convention, on top of the frame — contrasting fill inside a
 *    contrasting outline;
 *  - WHITE HEADING ARROW drawn INSIDE the tile (shaft + head, flat on the
 *    surface, vertices sampled from the same terrain convention), yawed to
 *    the required entry heading. Direction is shape-encoded, not color-only,
 *    and nothing floats above the tile any more.
 *
 * READY treatment (only while the cursor previews a legal placement on this
 * tile; default false): distinguished by SHAPE + contrast, never colour
 * alone — the amber fill goes solid, and a white CENTRE DIAMOND plus four
 * inner CORNER WEDGES appear inside the tile. Not-ready keeps a translucent
 * fill and shows no accents.
 *
 * Resource strategy (PlacementPreviewMesh convention): materials are
 * created ONCE; ground-conforming geometries are rebuilt ONLY when a cheap
 * signature over the hint + ready flag + `map.revision` changes (or the map
 * INSTANCE changes), and every replaced geometry is disposed exactly once
 * in that rebuild or in `dispose()`. `refresh(null)` clears. Every mesh
 * raycasts as empty (`raycast = noop`), belt-and-braces on top of
 * `SceneManager.pickTile` only ever raycasting its explicit terrain/water/
 * deck target list, so this marker can never block tile picks.
 */

import * as THREE from 'three';
import type {
  TrackPlacementHint,
  WorldMap as WorldMapContract,
} from '../../core/types.ts';
import { ELEVATION_UNIT } from '../../core/types.ts';

/** White outline/arrow/ready-accents (matches the UX-2 frame contrast). */
const COLOR_FRAME = 0xf8fafc;
/** Amber next-tile fill (distinct from the ghost green/red/blue vocabulary). */
const COLOR_HINT = 0xfbbf24;

/** Elevation offsets so stacked layers never z-fight each other/terrain. */
const OUTLINE_EPS = 0.014;
const FILL_EPS = 0.024;
const ARROW_EPS = 0.034;

/** Half-extent insets (tile-local) for each painted layer. */
const OUTLINE_INSET = 0.02; // outer edge of the white frame
const FRAME_WIDTH = 0.12; // white frame band width
const FILL_HALF = 0.5 - FRAME_WIDTH; // amber plate half-extent

/** Required-entry heading (BuildRotation degrees) → unit XZ forward vector. */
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
 * Terrain height (world Y) at tile-space point (x, z) EXACTLY as
 * `TerrainMesh.buildTopGeometry` renders it: each tile quad is split along
 * the NW–SE diagonal into planar triangles (NW, NE, SE) and (NW, SW, SE),
 * NOT bilinearly interpolated. Sampling with this function guarantees the
 * marker's vertices land on the very planes the eye sees under the tile,
 * which is what makes the target read as painted-on ground on slopes.
 */
function terrainSurfaceY(
  map: WorldMapContract,
  x: number,
  z: number,
): number {
  const tx = Math.min(Math.max(Math.floor(x), 0), map.width - 1);
  const tz = Math.min(Math.max(Math.floor(z), 0), map.height - 1);
  const fx = x - Math.floor(x);
  const fz = z - Math.floor(z);
  const nw = (map.getCornerHeight(tx, tz) ?? 0) * ELEVATION_UNIT;
  const ne = (map.getCornerHeight(tx + 1, tz) ?? 0) * ELEVATION_UNIT;
  const se = (map.getCornerHeight(tx + 1, tz + 1) ?? 0) * ELEVATION_UNIT;
  const sw = (map.getCornerHeight(tx, tz + 1) ?? 0) * ELEVATION_UNIT;
  // Same NW–SE diagonal split as the terrain triangles.
  if (fx >= fz) {
    // Plane through (NW, NE, SE): y = nw + (ne−nw)·fx + (se−ne)·fz
    return nw + (ne - nw) * fx + (se - ne) * fz;
  }
  // Plane through (NW, SW, SE): y = nw + (sw−nw)·fz + (se−sw)·fx
  return nw + (sw - nw) * fz + (se - sw) * fx;
}

/** Append one XZ triangle, each vertex lifted onto the terrain plane. */
function pushTriangle(
  positions: number[],
  map: WorldMapContract,
  epsilon: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
): void {
  for (const [px, pz] of [
    [ax, az],
    [bx, bz],
    [cx, cz],
  ] as const) {
    positions.push(px, terrainSurfaceY(map, px, pz) + epsilon, pz);
  }
}

/**
 * Append an axis-aligned XZ quad as two triangles sharing the NW–SE
 * diagonal (same winding + diagonal convention as `TerrainMesh`), so the
 * plate lies flush with the terrain halves it spans.
 */
function pushQuad(
  positions: number[],
  map: WorldMapContract,
  epsilon: number,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
): void {
  // (NW, SE, NE) then (NW, SW, SE) — CCW seen from +Y.
  pushTriangle(positions, map, epsilon, minX, minZ, maxX, maxZ, maxX, minZ);
  pushTriangle(positions, map, epsilon, minX, minZ, minX, maxZ, maxX, maxZ);
}

/** Append a rotated (yaw about tile centre) XZ quad in world space. */
function pushRotatedQuad(
  positions: number[],
  map: WorldMapContract,
  epsilon: number,
  centerX: number,
  centerZ: number,
  cos: number,
  sin: number,
  lx0: number,
  lz0: number,
  lx1: number,
  lz1: number,
): void {
  const w = (lx: number, lz: number): [number, number] => [
    centerX + lx * cos + lz * sin,
    centerZ - lx * sin + lz * cos,
  ];
  const [ax, az] = w(lx0, lz0);
  const [bx, bz] = w(lx1, lz0);
  const [cx, cz] = w(lx1, lz1);
  const [dx, dz] = w(lx0, lz1);
  // Split along the quad's own "NW–SE" analog so flat tiles stay planar.
  pushTriangle(positions, map, epsilon, ax, az, cx, cz, bx, bz);
  pushTriangle(positions, map, epsilon, ax, az, dx, dz, cx, cz);
}

export class NextPlacementMarkerMesh {
  readonly group = new THREE.Group();

  private readonly outlineMesh: THREE.Mesh;
  private readonly fillMesh: THREE.Mesh;
  private readonly arrowMesh: THREE.Mesh;
  /** Ready-only accents (centre diamond + corner wedges). */
  private readonly readyGroup = new THREE.Group();

  private readonly fillMaterial: THREE.MeshBasicMaterial;
  private readonly outlineMaterial: THREE.MeshBasicMaterial;
  private readonly arrowMaterial: THREE.MeshBasicMaterial;
  private readonly readyMaterial: THREE.MeshBasicMaterial;
  private readonly materials: THREE.Material[];

  /** Geometries replaced by the next rebuild (disposed exactly once). */
  private geometries: THREE.BufferGeometry[] = [];

  /** Signature of the last applied state ('' = hidden / never shown). */
  private signature = '';
  /** Last map INSTANCE (guards in-place park replacement at equal revision). */
  private sourceMap: WorldMapContract | null = null;

  constructor() {
    this.group.name = 'coaster.next-hint';
    this.group.visible = false;

    // DoubleSide: every plate is a handful of hand-wound ground triangles;
    // double-sided shading removes any winding edge case at negligible cost.
    this.outlineMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_FRAME,
      side: THREE.DoubleSide,
    });
    this.fillMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_HINT,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.arrowMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_FRAME,
      side: THREE.DoubleSide,
    });
    this.readyMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_FRAME,
      side: THREE.DoubleSide,
    });
    this.materials = [
      this.outlineMaterial,
      this.fillMaterial,
      this.arrowMaterial,
      this.readyMaterial,
    ];

    const empty = new THREE.BufferGeometry();
    this.geometries.push(empty);
    this.outlineMesh = new THREE.Mesh(empty, this.outlineMaterial);
    this.fillMesh = new THREE.Mesh(empty, this.fillMaterial);
    this.arrowMesh = new THREE.Mesh(empty, this.arrowMaterial);
    this.outlineMesh.name = 'coaster.next-hint.outline';
    this.fillMesh.name = 'coaster.next-hint.fill';
    this.arrowMesh.name = 'coaster.next-hint.arrow';
    this.readyGroup.name = 'coaster.next-hint.ready';
    this.readyGroup.visible = false;

    this.group.add(this.outlineMesh, this.fillMesh, this.arrowMesh, this.readyGroup);

    // Previews/markers must never intercept picks (belt and braces; see
    // PlacementPreviewMesh.makeNonPickable for the same convention).
    this.group.traverse((child) => {
      child.raycast = () => {};
    });
  }

  // ---------------------------------------------------------------------------
  // Update
  // ---------------------------------------------------------------------------

  /**
   * Repaint the ground target for the given next-placement hint, or clear it
   * with `null`. `ready` (default false) opts into the distinct legal-
   * placement treatment (solid fill + centre diamond + corner wedges — shape
   * and contrast, not colour alone). Ground-conforming geometries rebuild
   * only when the hint/ready signature or the terrain revision / map
   * instance changes — never per frame. No animation is ever applied.
   * @returns true when the marker state changed.
   */
  refresh(
    hint: TrackPlacementHint | null,
    map: WorldMapContract,
    ready = false,
  ): boolean {
    if (!hint) {
      if (this.signature === '') return false;
      this.group.visible = false;
      this.signature = '';
      this.sourceMap = null;
      return true;
    }

    const signature =
      `${hint.x},${hint.z},${hint.heading},${ready ? 1 : 0}:${map.revision}`;
    if (signature === this.signature && map === this.sourceMap) return false;

    this.rebuild(hint, map, ready);

    this.group.visible = true;
    this.signature = signature;
    this.sourceMap = map;
    return true;
  }

  /** Rebuild all four ground plates for one hint state (old geos disposed). */
  private rebuild(
    hint: TrackPlacementHint,
    map: WorldMapContract,
    ready: boolean,
  ): void {
    for (const geometry of this.geometries) geometry.dispose();
    this.geometries = [];

    const x0 = hint.x + OUTLINE_INSET;
    const z0 = hint.z + OUTLINE_INSET;
    const x1 = hint.x + 1 - OUTLINE_INSET;
    const z1 = hint.z + 1 - OUTLINE_INSET;

    // --- White outline: full-tile frame (band between outer and inner edge).
    const outline: number[] = [];
    const fw = FRAME_WIDTH;
    // Four edge bands; each band is at most two tile-planar quads wide, so
    // the NW–SE-diagonal quad split keeps every triangle in a terrain plane
    // (or within one diagonal crossing of it, sub-millimetre at 1-unit tiles).
    pushQuad(outline, map, OUTLINE_EPS, x0, z0, x1, z0 + fw); // north
    pushQuad(outline, map, OUTLINE_EPS, x0, z1 - fw, x1, z1); // south
    pushQuad(outline, map, OUTLINE_EPS, x0, z0 + fw, x0 + fw, z1 - fw); // west
    pushQuad(outline, map, OUTLINE_EPS, x1 - fw, z0 + fw, x1, z1 - fw); // east

    // --- Amber fill: inner plate.
    const fill: number[] = [];
    const cx = hint.x + 0.5;
    const cz = hint.z + 0.5;
    pushQuad(
      fill,
      map,
      FILL_EPS,
      cx - FILL_HALF,
      cz - FILL_HALF,
      cx + FILL_HALF,
      cz + FILL_HALF,
    );

    // --- White heading arrow INSIDE the tile, flat on the surface.
    // Authored in tile-local space pointing +Z, yawed onto the heading via
    // the rotation (lx·cos + lz·sin, −lx·sin + lz·cos) that maps local +Z
    // exactly onto `dir`.
    const dir = headingVector(hint.heading);
    const mCos = dir.z; // cos(yaw)
    const mSin = dir.x; // sin(yaw)
    const arrow: number[] = [];
    const shaftHalf = 0.06;
    const shaftBack = -0.3;
    const shaftFront = 0.06;
    // Shaft in two segments so it follows a slope bend across the diagonal.
    const shaftMid = (shaftBack + shaftFront) / 2;
    pushRotatedQuad(arrow, map, ARROW_EPS, cx, cz, mCos, mSin, -shaftHalf, shaftBack, shaftHalf, shaftMid);
    pushRotatedQuad(arrow, map, ARROW_EPS, cx, cz, mCos, mSin, -shaftHalf, shaftMid, shaftHalf, shaftFront);
    // Head: base wider than the shaft, tip forward; two triangles from the
    // base midpoint so the flat head conforms vertex-by-vertex.
    const headBase = 0.0;
    const headHalf = 0.17;
    const tip = 0.34;
    const rot = (lx: number, lz: number): [number, number] => [
      cx + lx * mCos + lz * mSin,
      cz - lx * mSin + lz * mCos,
    ];
    const [hbxL, hbzL] = rot(-headHalf, headBase);
    const [hbxR, hbzR] = rot(headHalf, headBase);
    const [htx, htz] = rot(0, tip);
    const [hbmX, hbmZ] = rot(0, headBase);
    pushTriangle(arrow, map, ARROW_EPS, hbxL, hbzL, hbmX, hbmZ, htx, htz);
    pushTriangle(arrow, map, ARROW_EPS, hbmX, hbmZ, hbxR, hbzR, htx, htz);

    this.outlineMesh.geometry = this.finishGeometry(outline);
    this.fillMesh.geometry = this.finishGeometry(fill);
    this.arrowMesh.geometry = this.finishGeometry(arrow);

    // --- Ready accents: centre diamond + four inner corner wedges.
    for (const child of [...this.readyGroup.children]) {
      this.readyGroup.remove(child);
    }
    this.fillMaterial.opacity = ready ? 0.95 : 0.55;
    this.readyGroup.visible = ready;
    if (ready) {
      const accents: number[] = [];
      const d = 0.13; // centre diamond radius
      pushTriangle(accents, map, ARROW_EPS, cx - d, cz, cx, cz - d, cx + d, cz);
      pushTriangle(accents, map, ARROW_EPS, cx - d, cz, cx + d, cz, cx, cz + d);
      const wedge = 0.2; // inner corner wedge leg
      const pad = 0.03;
      const corners: ReadonlyArray<readonly [number, number, number, number]> = [
        // [cornerX, cornerZ, dirX, dirZ] — wedge runs along both edges.
        [cx - FILL_HALF, cz - FILL_HALF, 1, 1],
        [cx + FILL_HALF, cz - FILL_HALF, -1, 1],
        [cx - FILL_HALF, cz + FILL_HALF, 1, -1],
        [cx + FILL_HALF, cz + FILL_HALF, -1, -1],
      ];
      for (const [px, pz, dx, dz] of corners) {
        const ax = px + dx * pad;
        const az = pz + dz * pad;
        pushTriangle(
          accents,
          map,
          ARROW_EPS,
          ax,
          az,
          ax + dx * wedge,
          az,
          ax,
          az + dz * wedge,
        );
      }
      const accentMesh = new THREE.Mesh(
        this.finishGeometry(accents),
        this.readyMaterial,
      );
      accentMesh.raycast = () => {};
      this.readyGroup.add(accentMesh);
    }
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
    this.readyGroup.clear();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
    this.geometries.length = 0;
    this.group.visible = false;
    this.signature = '';
    this.sourceMap = null;
  }
}
