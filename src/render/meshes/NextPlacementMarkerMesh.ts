/**
 * NextPlacementMarkerMesh — standalone persistent "place the next piece
 * HERE" tile marker (Guided Ride Building; AGENTS.md §2 Lane 2, §3).
 *
 * Driven ENTIRELY by the locked read-only `TrackPlacementHint`
 * (src/core/types.ts: the exit tile / required heading / required node y of
 * an open builder chain, `CoasterBuilder.getNextPlacement()`). It never
 * consults hover state, and it never moves on its own: a single static
 * composition is visible whenever a hint exists, so the guidance reads in a
 * frozen frame with zero motion dependency (`prefers-reduced-motion` safe).
 *
 * Composition (high contrast against grass/dirt/water/track-grey, and
 * deliberately distinct from the transient green/red/blue piece ghost):
 *  - a WHITE near-tile-size frame (four solid bars, readable at overview
 *    zoom — the same framing language as the UX-2 access tiles),
 *  - an amber translucent tile fill (amber is unused by the coaster ghost
 *    vocabulary, so "next tile" never reads as a valid/invalid/closing
 *    candidate preview),
 *  - a raised AMBER HEADING ARROW on a white stem, floating above the tile
 *    at `max(hint.y, terrain) + clearance`, pointing along the required
 *    entry heading — direction is shape-encoded, not color-only, and the
 *    raised badge stays visible even when low track or props clutter the
 *    tile itself.
 *
 * Resource strategy (PlacementPreviewMesh convention): every geometry and
 * material is created ONCE in the constructor and reused; `refresh()` only
 * mutates transforms/visibility, and only when a cheap signature over the
 * hint + `map.revision` (terrain re-grounding) or the map INSTANCE changes
 * — never per frame. `refresh(null)` clears. `dispose()` releases all GPU
 * resources exactly once. Every mesh raycasts as empty (`raycast = noop`),
 * belt-and-braces on top of `SceneManager.pickTile` only ever raycasting
 * its explicit terrain/water/deck target list, so this marker can never
 * block tile picks.
 */

import * as THREE from 'three';
import type {
  TrackPlacementHint,
  WorldMap as WorldMapContract,
} from '../../core/types.ts';
import { ELEVATION_UNIT } from '../../core/types.ts';

/** White framing/stem (matches the UX-2 access-frame contrast language). */
const COLOR_FRAME = 0xf8fafc;
/** Amber next-tile fill + heading arrow (distinct from ghost green/red/blue). */
const COLOR_HINT = 0xfbbf24;

/** Ground-fighting epsilon so frame/fill read over terrain without z-fight. */
const SURFACE_EPSILON = 0.02;
/** Clearance of the raised arrow badge above max(hint.y, terrain). */
const ARROW_CLEARANCE = 1.0;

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

export class NextPlacementMarkerMesh {
  readonly group = new THREE.Group();

  /** Tile-anchored sub-group (frame + fill); moved to the hint tile. */
  private readonly tileGroup = new THREE.Group();
  /** Raised arrow badge (head + shaft); floats above the tile. */
  private readonly arrowGroup = new THREE.Group();
  /** White stem tying the badge back down to the tile. */
  private readonly stem: THREE.Mesh;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  private readonly frameMaterial: THREE.MeshBasicMaterial;
  private readonly fillMaterial: THREE.MeshBasicMaterial;
  private readonly arrowMaterial: THREE.MeshBasicMaterial;
  private readonly stemMaterial: THREE.MeshBasicMaterial;

  /** Signature of the last applied state ('' = hidden / never shown). */
  private signature = '';
  /** Last map INSTANCE (guards in-place park replacement at equal revision). */
  private sourceMap: WorldMapContract | null = null;

  constructor() {
    this.group.name = 'coaster.next-hint';
    this.group.visible = false;

    // --- Tile frame + fill ----------------------------------------------------
    const frameBarX = new THREE.BoxGeometry(1.0, 0.06, 0.09);
    const frameBarZ = new THREE.BoxGeometry(0.09, 0.06, 1.0);
    const fill = new THREE.PlaneGeometry(0.98, 0.98);
    fill.rotateX(-Math.PI / 2); // lie flat, +Y up
    this.geometries.push(frameBarX, frameBarZ, fill);

    this.frameMaterial = new THREE.MeshBasicMaterial({ color: COLOR_FRAME });
    this.fillMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_HINT,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
    });
    this.arrowMaterial = new THREE.MeshBasicMaterial({ color: COLOR_HINT });
    this.stemMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_FRAME,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.materials.push(
      this.frameMaterial,
      this.fillMaterial,
      this.arrowMaterial,
      this.stemMaterial,
    );

    const quad = new THREE.Mesh(fill, this.fillMaterial);
    quad.position.y = SURFACE_EPSILON;
    const frameY = SURFACE_EPSILON + 0.035;
    for (const [geometry, dx, dz] of [
      [frameBarX, 0, -0.475],
      [frameBarX, 0, 0.475],
      [frameBarZ, -0.475, 0],
      [frameBarZ, 0.475, 0],
    ] as const) {
      const bar = new THREE.Mesh(geometry, this.frameMaterial);
      bar.position.set(dx, frameY, dz);
      this.tileGroup.add(bar);
    }
    this.tileGroup.add(quad);
    this.tileGroup.name = 'coaster.next-hint.tile';

    // --- Raised heading arrow ---------------------------------------------------
    // Cone tip authored along +Z so a pure yaw (rotation.y) aims it on XZ.
    const head = new THREE.ConeGeometry(0.19, 0.44, 12);
    head.rotateX(Math.PI / 2);
    const shaft = new THREE.BoxGeometry(0.12, 0.12, 0.3);
    this.geometries.push(head, shaft);
    const headMesh = new THREE.Mesh(head, this.arrowMaterial);
    headMesh.position.z = 0.22;
    const shaftMesh = new THREE.Mesh(shaft, this.arrowMaterial);
    shaftMesh.position.z = -0.13;
    this.arrowGroup.add(headMesh, shaftMesh);
    this.arrowGroup.name = 'coaster.next-hint.arrow';

    // Unit-height stem (pivot at base) scaled per placement.
    const stemGeometry = new THREE.CylinderGeometry(0.035, 0.035, 1, 6);
    stemGeometry.translate(0, 0.5, 0);
    this.geometries.push(stemGeometry);
    this.stem = new THREE.Mesh(stemGeometry, this.stemMaterial);
    this.stem.name = 'coaster.next-hint.stem';

    this.group.add(this.tileGroup, this.stem, this.arrowGroup);

    // Previews/markers must never intercept picks (belt and braces; see
    // PlacementPreviewMesh.makeNonPickable for the same convention).
    this.group.traverse((child) => {
      child.raycast = () => {};
    });
  }

  // ---------------------------------------------------------------------------
  // Per-frame update
  // ---------------------------------------------------------------------------

  /**
   * Position the marker for the given next-placement hint, or clear it with
   * `null`. Transforms mutate in place; rebuild-worthy state changes are
   * deduped by a cheap signature over the hint, `map.revision` (terrain
   * re-grounding) and the map instance. No animation is ever applied — the
   * marker looks identical in a frozen frame.
   * @returns true when the marker state changed.
   */
  refresh(hint: TrackPlacementHint | null, map: WorldMapContract): boolean {
    if (!hint) {
      if (this.signature === '') return false;
      this.group.visible = false;
      this.signature = '';
      this.sourceMap = null;
      return true;
    }

    const signature =
      `${hint.x},${hint.z},${hint.y.toFixed(3)},${hint.heading}:${map.revision}`;
    if (signature === this.signature && map === this.sourceMap) return false;

    const groundY = terrainHeightAt(map, hint.x + 0.5, hint.z + 0.5);
    const cx = hint.x + 0.5;
    const cz = hint.z + 0.5;
    const topY = Math.max(hint.y, groundY);
    const arrowY = topY + ARROW_CLEARANCE;

    this.tileGroup.position.set(cx, groundY, cz);
    this.stem.position.set(cx, groundY + SURFACE_EPSILON, cz);
    this.stem.scale.y = Math.max(0.05, arrowY - groundY);
    this.arrowGroup.position.set(cx, arrowY, cz);
    const dir = headingVector(hint.heading);
    // Local arrow tip points +Z; yaw it onto the required entry heading.
    this.arrowGroup.rotation.y = Math.atan2(dir.x, dir.z);

    this.group.visible = true;
    this.signature = signature;
    this.sourceMap = map;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Teardown
  // ---------------------------------------------------------------------------

  dispose(): void {
    this.group.clear();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.group.visible = false;
    this.signature = '';
    this.sourceMap = null;
  }
}

/**
 * Bilinear terrain height (world Y) under world point (x, z) — same clamped
 * interpolation the coaster supports/blueprint ghost use, duplicated here so
 * the marker file stays standalone within the render lane.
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
