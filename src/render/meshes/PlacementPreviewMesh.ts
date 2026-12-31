/**
 * PlacementPreviewMesh — in-world build previews (Milestone "Guided Ride
 * Building", ticket UX-2; AGENTS.md §2 Lane 2, §3 toy-box style).
 *
 * Draws the translucent placement state Lane 3 pushes through
 * `SceneManager.setPlacementPreview(view)`:
 *  - the candidate SILHOUETTE (distinct ghost per flat-ride kind, per
 *    entrance/exit booth, and per raw `StallType` stall kind — burger/drinks/
 *    restroom share one recognizable kiosk ghost with roof + front counter),
 *  - the FULL footprint tiles with a footprint outline,
 *  - SEPARATE entrance/exit ACCESS markers that read at the 1280×800 default
 *    overview: the FULL access tile gets a high-contrast frame + fill (the
 *    required square is unmistakable next to the ride footprint), an elevated
 *    badge (solid octahedron = entrance, raised flat ring = exit — distinct
 *    shapes, not just colors) on a pole, a dotted connector to the booth, and
 *    a small ground disc/ring + arrow (entrance INTO the ride, exit OUT).
 *    When an access tile is the BLOCKED tile, its whole frame/badge/connector
 *    turn blocked-styled and the ✗ pointer lands on it, so a blocker always
 *    identifies an access tile instead of hiding it,
 *  - a READY (✓, solid outline) vs BLOCKED (✗ + down-pointer on the actual
 *    blocked tile, hatched outline) state that is distinct beyond color,
 *  - the STAGED first entrance booth (kept visible while choosing the exit)
 *    and legal-SPOT SUGGESTION pins.
 *
 * PlacementCheck facts (footprint/access/blockedTile) come verbatim from
 * `src/core/grid/PlacementFeedback.ts` via the locked
 * `PlacementPreviewView` contract, so preview and commit agree by
 * construction. This module only READS the map (tile elevations) and never
 * mutates simulation state.
 *
 * Resource strategy (RideBoothsMesh convention): every geometry and material
 * is created ONCE in the constructor and reused; `refresh()` re-composes
 * lightweight `THREE.Mesh` wrappers only when a cheap signature over the
 * view + `map.revision` changes — never per frame. `dispose()` releases all
 * GPU resources exactly once. The whole group raycasts as empty so previews
 * never block `SceneManager.pickTile`.
 */

import * as THREE from 'three';
import type {
  BuildRotation,
  FlatRideType,
  GridPos,
  SceneryType,
  StallType,
  WorldMap as WorldMapContract,
} from '../../core/types.ts';
import { ELEVATION_UNIT, SCENERY_TYPES, STALL_TYPES } from '../../core/types.ts';
import type { PlacementCheck } from '../../core/grid/PlacementFeedback.ts';
import { createStallRoofGeometries, STALL_ROOF_HEIGHT } from './StallRoofs.ts';
import {
  buildSceneryModel,
  createSceneryPartGeometries,
  type SceneryPartGeometries,
  type SceneryPartMaterials,
} from './SceneryRenderer.ts';

// -----------------------------------------------------------------------------
// Locked UX-2 integration contract (docs/BUILDING_UX.md "Locked integration
// handoff"); re-exported from `SceneManager.ts` for Lane 3 consumers.
// -----------------------------------------------------------------------------

/** One candidate + optional staging/suggestions for the in-world preview. */
export interface PlacementPreviewView {
  readonly candidate: {
    /** Flat rides, coaster booths, raw `StallType` IDs, and scenery kinds. */
    readonly kind: FlatRideType | 'entrance-booth' | 'exit-booth' | StallType | SceneryType;
    readonly anchor: GridPos;
    readonly rotation: BuildRotation;
    readonly check: PlacementCheck;
    /** Also accounts for research/cash/ride state (set by the app layer). */
    readonly valid: boolean;
  } | null;
  readonly stagedEntrance?: {
    readonly pos: GridPos;
    readonly rotation: BuildRotation;
  };
  readonly suggestions?: readonly GridPos[];
}

// Palette (AGENTS.md §3) --------------------------------------------------------
const COLOR_READY = 0x4ade80; // green (paired with ✓ + solid outline)
const COLOR_BLOCKED = 0xf87171; // red (paired with ✗ + hatched outline)
const COLOR_GHOST = 0xf8fafc; // silhouette body
const COLOR_ENTRANCE = 0x38bdf8; // entrance/access accent
const COLOR_EXIT = 0x2dd4bf; // exit/access accent
const COLOR_SUGGEST = 0xfbbf24; // "a legal spot is here" pin

/** Float clearance of the ✓/✗ glyphs above the silhouette. */
const GLIFT_CLEARANCE = 0.45;
/** Ground-fighting epsilon for outlines/tiles so they read over terrain. */
const SURFACE_EPSILON = 0.02;

/** Candidate silhouette kinds: flat rides, booths, stalls, and scenery. */
type PreviewKind =
  FlatRideType | 'entrance-booth' | 'exit-booth' | StallType | SceneryType;

type BoothKind = 'entrance-booth' | 'exit-booth';

const STALL_KINDS: ReadonlySet<string> = new Set<string>(STALL_TYPES);
const SCENERY_KINDS: ReadonlySet<string> = new Set<string>(SCENERY_TYPES);

/** True for the raw `StallType` candidate IDs (1×1 kiosks). */
function isStallKind(kind: PreviewKind): kind is StallType {
  return STALL_KINDS.has(kind);
}

/** True for the two coaster booth kinds (1×1). */
function isBoothKind(kind: PreviewKind): kind is BoothKind {
  return kind === 'entrance-booth' || kind === 'exit-booth';
}

/** True for the raw `SceneryType` candidate IDs (1×1 scenery). */
function isSceneryKind(kind: PreviewKind): kind is SceneryType {
  return SCENERY_KINDS.has(kind);
}

/** True for the 2×2 flat-ride kinds (booths, stalls, scenery are 1×1). */
function isFlatRideKind(kind: PreviewKind): kind is FlatRideType {
  return !isBoothKind(kind) && !isStallKind(kind) && !isSceneryKind(kind);
}

/** Silhouette top height (above base) per kind, for glyph float height. */
const SILHOUETTE_TOP: Readonly<Record<string, number>> = {
  ferris_wheel: 2.1,
  swing_carousel: 2.0,
  drop_tower: 3.15,
  'entrance-booth': 1.25,
  'exit-booth': 1.25,
  burger: 0.5 + STALL_ROOF_HEIGHT.burger,
  drinks: 0.5 + STALL_ROOF_HEIGHT.drinks,
  restroom: 0.5 + STALL_ROOF_HEIGHT.restroom,
  // Scenery tops mirror the shared `buildSceneryModel` part heights.
  tree_pine: 1.2,
  tree_oak: 1.2,
  fountain: 0.7,
  bench: 0.6,
  lamp: 1.1,
};

export class PlacementPreviewMesh {
  readonly group = new THREE.Group();

  /** Rebuilt only when the view/revision signature changes. */
  private readonly root = new THREE.Group();

  private readonly geometries: readonly THREE.BufferGeometry[];
  private readonly materials: readonly THREE.Material[];

  // Shared materials.
  private readonly ghostMaterial: THREE.Material;
  private readonly tileReadyMaterial: THREE.Material;
  private readonly tileBlockedMaterial: THREE.Material;
  private readonly lineReadyMaterial: THREE.Material;
  private readonly lineBlockedMaterial: THREE.Material;
  private readonly entranceMaterial: THREE.Material;
  private readonly exitMaterial: THREE.Material;
  private readonly stagedMaterial: THREE.Material;
  private readonly stagedBeamMaterial: THREE.Material;
  private readonly suggestMaterial: THREE.Material;
  private readonly entranceFillMaterial: THREE.Material;
  private readonly exitFillMaterial: THREE.Material;
  private readonly accessFillBlockedMaterial: THREE.Material;

  // Shared geometries.
  private readonly tileQuadGeometry: THREE.PlaneGeometry;
  private readonly boxGeometry: THREE.BoxGeometry;
  private readonly arrowGeometry: THREE.ConeGeometry; // tip along +Z (lookAt-ready)
  private readonly downConeGeometry: THREE.ConeGeometry; // tip along −Y
  private readonly ringGeometry: THREE.TorusGeometry; // flat-lying ring
  private readonly shaftGeometry: THREE.CylinderGeometry;
  private readonly pinHeadGeometry: THREE.OctahedronGeometry;
  private readonly beamGeometry: THREE.CylinderGeometry;
  private readonly ferrisRingGeometry: THREE.TorusGeometry;
  private readonly ferrisHubGeometry: THREE.CylinderGeometry;
  private readonly carouselRoofGeometry: THREE.ConeGeometry;
  private readonly carouselDiscGeometry: THREE.CylinderGeometry;
  private readonly carouselPoleGeometry: THREE.CylinderGeometry;
  private readonly boothRoofGeometry: THREE.ConeGeometry;
  private readonly stallRoofGeometries = createStallRoofGeometries();
  private readonly discGeometry: THREE.CylinderGeometry;
  private readonly accessFrameBarGeometry: THREE.BoxGeometry;
  private readonly accessDotGeometry: THREE.BoxGeometry;
  private readonly badgePoleGeometry: THREE.CylinderGeometry;
  private readonly badgeHeadGeometry: THREE.OctahedronGeometry;
  private readonly badgeRingGeometry: THREE.TorusGeometry;

  /** Scenery part geometries shared by every scenery placement ghost. */
  private readonly sceneryGeometries: SceneryPartGeometries;

  private signature: string | null = null;

  constructor() {
    this.group.name = 'placementPreview';
    this.root.name = 'placementPreview.candidate';
    this.group.add(this.root);

    // --- Geometries (created once) -------------------------------------------
    this.tileQuadGeometry = new THREE.PlaneGeometry(0.98, 0.98);
    this.tileQuadGeometry.rotateX(-Math.PI / 2); // lie flat, +Y up
    this.boxGeometry = new THREE.BoxGeometry(1, 1, 1);
    this.arrowGeometry = new THREE.ConeGeometry(0.14, 0.34, 12);
    this.arrowGeometry.rotateX(Math.PI / 2); // tip along +Z so lookAt works
    this.downConeGeometry = new THREE.ConeGeometry(0.2, 0.44, 12);
    this.downConeGeometry.rotateX(Math.PI); // tip along −Y (points at tile)
    this.ringGeometry = new THREE.TorusGeometry(0.24, 0.055, 8, 22);
    this.ringGeometry.rotateX(-Math.PI / 2); // flat-lying ring
    this.shaftGeometry = new THREE.CylinderGeometry(0.035, 0.035, 0.55, 6);
    this.pinHeadGeometry = new THREE.OctahedronGeometry(0.13);
    this.beamGeometry = new THREE.CylinderGeometry(0.16, 0.22, 2.4, 10, 1, true);
    this.ferrisRingGeometry = new THREE.TorusGeometry(0.85, 0.075, 8, 26);
    this.ferrisHubGeometry = new THREE.CylinderGeometry(0.1, 0.1, 0.34, 10);
    this.ferrisHubGeometry.rotateX(Math.PI / 2); // axle along ±Z
    this.carouselRoofGeometry = new THREE.ConeGeometry(0.88, 0.44, 10);
    this.carouselDiscGeometry = new THREE.CylinderGeometry(0.78, 0.82, 0.16, 16);
    this.carouselPoleGeometry = new THREE.CylinderGeometry(0.07, 0.07, 1.5, 8);
    this.boothRoofGeometry = new THREE.ConeGeometry(0.62, 0.36, 4);
    this.discGeometry = new THREE.CylinderGeometry(0.26, 0.26, 0.05, 16);
    // Full-tile access framing: four bars form a near-tile-size square outline
    // that sits OUTSIDE any ride footprint (access tiles are always outside
    // the footprint) and stays readable at the default overview zoom.
    this.accessFrameBarGeometry = new THREE.BoxGeometry(0.96, 0.05, 0.06);
    this.accessDotGeometry = new THREE.BoxGeometry(0.11, 0.045, 0.11);
    this.badgePoleGeometry = new THREE.CylinderGeometry(0.03, 0.03, 0.62, 6);
    this.badgeHeadGeometry = new THREE.OctahedronGeometry(0.2);
    this.badgeRingGeometry = new THREE.TorusGeometry(0.17, 0.055, 8, 20);
    this.badgeRingGeometry.rotateX(-Math.PI / 2); // flat ring, readable top-down

    // Fresh instances from the SAME factory `SceneryRenderer` uses (placed
    // scenery and its ghost therefore share identical shapes). Disposed
    // independently via `this.geometries` below.
    this.sceneryGeometries = createSceneryPartGeometries();

    this.geometries = [
      this.tileQuadGeometry, this.boxGeometry, this.arrowGeometry,
      this.downConeGeometry, this.ringGeometry, this.shaftGeometry,
      this.pinHeadGeometry, this.beamGeometry, this.ferrisRingGeometry,
      this.ferrisHubGeometry, this.carouselRoofGeometry,
      this.carouselDiscGeometry, this.carouselPoleGeometry,
      this.boothRoofGeometry, this.discGeometry, ...Object.values(this.stallRoofGeometries),
      this.accessFrameBarGeometry, this.accessDotGeometry,
      this.badgePoleGeometry, this.badgeHeadGeometry, this.badgeRingGeometry,
      ...Object.values(this.sceneryGeometries),
    ];

    // --- Materials (translucent ghosts; no lighting response needed) ---------
    const ghost = (color: number, opacity: number): THREE.MeshBasicMaterial =>
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        depthWrite: false,
      });
    this.ghostMaterial = ghost(COLOR_GHOST, 0.34);
    this.tileReadyMaterial = ghost(COLOR_READY, 0.32);
    this.tileBlockedMaterial = ghost(COLOR_BLOCKED, 0.32);
    this.lineReadyMaterial = ghost(COLOR_READY, 0.95);
    this.lineBlockedMaterial = ghost(COLOR_BLOCKED, 0.95);
    this.entranceMaterial = ghost(COLOR_ENTRANCE, 0.9);
    this.exitMaterial = ghost(COLOR_EXIT, 0.9);
    this.stagedMaterial = ghost(COLOR_ENTRANCE, 0.55);
    this.stagedBeamMaterial = ghost(COLOR_ENTRANCE, 0.22);
    this.suggestMaterial = ghost(COLOR_SUGGEST, 0.7);
    this.entranceFillMaterial = ghost(COLOR_ENTRANCE, 0.26);
    this.exitFillMaterial = ghost(COLOR_EXIT, 0.26);
    this.accessFillBlockedMaterial = ghost(COLOR_BLOCKED, 0.3);
    this.materials = [
      this.ghostMaterial, this.tileReadyMaterial, this.tileBlockedMaterial,
      this.lineReadyMaterial, this.lineBlockedMaterial, this.entranceMaterial,
      this.exitMaterial, this.stagedMaterial, this.stagedBeamMaterial,
      this.suggestMaterial, this.entranceFillMaterial, this.exitFillMaterial,
      this.accessFillBlockedMaterial,
    ];

    this.makeNonPickable(this.group);
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Redraw the preview iff a cheap signature over the view and
   * `map.revision` changed (hover churn is deduped; terrain/occupancy edits
   * bump `revision` and re-ground the markers). Pass `null` to clear.
   * @returns true when the preview meshes were rebuilt.
   */
  refresh(view: PlacementPreviewView | null, map: WorldMapContract): boolean {
    const signature = this.computeSignature(view, map);
    if (signature === this.signature) return false;
    this.signature = signature;
    this.rebuild(view, map);
    return true;
  }

  dispose(): void {
    this.root.clear();
    this.group.clear();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
  }

  // ---------------------------------------------------------------------------
  // Signature
  // ---------------------------------------------------------------------------

  private computeSignature(
    view: PlacementPreviewView | null,
    map: WorldMapContract,
  ): string {
    if (!view) return 'none';
    const pos = (p: GridPos): string => `${p.x},${p.z}`;
    let sig = `r${map.revision}`;
    if (view.stagedEntrance) {
      sig += `|s:${pos(view.stagedEntrance.pos)}/${view.stagedEntrance.rotation}`;
    }
    if (view.suggestions) sig += `|g:${view.suggestions.map(pos).join(';')}`;
    const c = view.candidate;
    if (!c) return sig;
    const check = c.check;
    sig +=
      `|c:${c.kind}:${pos(c.anchor)}/${c.rotation}/${c.valid}/` +
      `${check.reason ?? '-'}/` +
      `${check.blockedTile ? pos(check.blockedTile) : '-'}/` +
      `${check.entranceAccess ? pos(check.entranceAccess) : '-'}/` +
      `${check.exitAccess ? pos(check.exitAccess) : '-'}/` +
      check.footprint.map(pos).join(';');
    return sig;
  }

  // ---------------------------------------------------------------------------
  // Build pass
  // ---------------------------------------------------------------------------

  private rebuild(
    view: PlacementPreviewView | null,
    map: WorldMapContract,
  ): void {
    this.root.clear();
    if (!view) return;

    for (const spot of view.suggestions ?? []) {
      this.addNoPick(this.buildSuggestion(spot, map));
    }
    if (view.stagedEntrance) {
      this.addNoPick(this.buildStaged(view.stagedEntrance, map));
    }

    const candidate = view.candidate;
    if (!candidate) return;
    const { check, valid } = candidate;
    const flat = isFlatRideKind(candidate.kind);
    const center = this.candidateCenter(candidate.anchor, flat);
    const baseY = this.baseElevation(check.footprint, candidate.anchor, map);

    this.addNoPick(this.buildFootprintTiles(check.footprint, valid, map));
    this.addNoPick(this.buildOutline(check.footprint, valid, map));

    const kind = candidate.kind;
    const silhouette = isFlatRideKind(kind)
      ? this.buildFlatRideSilhouette(kind)
      : isStallKind(kind)
        ? this.buildStallSilhouette(kind)
        : isSceneryKind(kind)
          ? this.buildScenerySilhouette(kind)
          : this.buildBoothSilhouette(kind);
    silhouette.position.set(center.x, baseY, center.z);
    silhouette.rotation.y = -THREE.MathUtils.degToRad(candidate.rotation);
    this.addNoPick(silhouette);

    this.addNoPick(
      this.buildAccessMarkers(check, flat ? candidate.anchor : null, map),
    );

    if (valid) {
      this.addNoPick(this.buildCheckGlyph(center, baseY, candidate.kind));
    } else {
      this.addNoPick(this.buildBlockedPointer(check.blockedTile, center, map));
    }
  }

  // --- Footprint tiles + outline ---------------------------------------------

  /** One translucent tile quad per footprint tile, grounded per-tile. */
  private buildFootprintTiles(
    footprint: readonly GridPos[],
    valid: boolean,
    map: WorldMapContract,
  ): THREE.Group {
    const group = new THREE.Group();
    group.name = 'placementPreview.footprint';
    const material = valid ? this.tileReadyMaterial : this.tileBlockedMaterial;
    for (const tile of footprint) {
      const y = this.tileY(tile, map);
      if (y === null) continue; // out of bounds: nothing to ground onto
      const quad = new THREE.Mesh(this.tileQuadGeometry, material);
      quad.position.set(tile.x + 0.5, y + SURFACE_EPSILON, tile.z + 0.5);
      quad.renderOrder = 3;
      group.add(quad);
    }
    return group;
  }

  /**
   * Footprint boundary: SOLID bars when ready, HATCHED dashes when blocked
   * (shape distinction beyond color, per the ticket).
   */
  private buildOutline(
    footprint: readonly GridPos[],
    valid: boolean,
    map: WorldMapContract,
  ): THREE.Group {
    const group = new THREE.Group();
    group.name = 'placementPreview.outline';
    const material = valid ? this.lineReadyMaterial : this.lineBlockedMaterial;
    const tiles = new Set(footprint.map((t) => `${t.x},${t.z}`));
    const edges: readonly { x: number; z: number; axis: 'x' | 'z' }[] = [
      { x: 0, z: -1, axis: 'x' },
      { x: 0, z: 1, axis: 'x' },
      { x: -1, z: 0, axis: 'z' },
      { x: 1, z: 0, axis: 'z' },
    ];
    for (const tile of footprint) {
      const y = this.tileY(tile, map);
      if (y === null) continue;
      for (const edge of edges) {
        if (tiles.has(`${tile.x + edge.x},${tile.z + edge.z}`)) continue;
        // Boundary segment between this tile and emptiness.
        const horizontal = edge.axis === 'x';
        const cx = tile.x + 0.5 + edge.x * 0.5;
        const cz = tile.z + 0.5 + edge.z * 0.5;
        if (valid) {
          const bar = new THREE.Mesh(this.boxGeometry, material);
          bar.position.set(cx, y + SURFACE_EPSILON + 0.035, cz);
          bar.scale.set(
            horizontal ? 1 : 0.07,
            0.07,
            horizontal ? 0.07 : 1,
          );
          bar.renderOrder = 4;
          group.add(bar);
        } else {
          for (let i = 0; i < 3; i++) {
            const dash = new THREE.Mesh(this.boxGeometry, material);
            const along = -0.34 + i * 0.34;
            dash.position.set(
              cx + (horizontal ? along : 0),
              y + SURFACE_EPSILON + 0.035,
              cz + (horizontal ? 0 : along),
            );
            dash.scale.set(
              horizontal ? 0.26 : 0.06,
              0.06,
              horizontal ? 0.06 : 0.26,
            );
            dash.renderOrder = 4;
            group.add(dash);
          }
        }
      }
    }
    return group;
  }

  // --- Access markers ----------------------------------------------------------

  /**
   * Entrance/exit ACCESS markers sized for the default 1280×800 overview:
   * a full-tile high-contrast frame + fill (the required square, always
   * OUTSIDE the ride footprint), an elevated badge on a pole (solid
   * octahedron = entrance, raised flat ring = exit — non-color shape pair),
   * a dotted connector to the booth tile, and the compact ground disc/ring
   * + arrow (arrow tip = direction of travel: INTO the ride for the
   * entrance, AWAY for the exit). A blocked access tile renders its whole
   * marker blocked-styled so the ✗ pointer identifies it, never hides it.
   */
  private buildAccessMarkers(
    check: PlacementCheck,
    flatAnchor: GridPos | null,
    map: WorldMapContract,
  ): THREE.Group {
    const group = new THREE.Group();
    group.name = 'placementPreview.access';
    if (check.entranceAccess) {
      this.addAccessMarker(
        group,
        check.entranceAccess,
        this.nearestTile(check.footprint, check.entranceAccess, flatAnchor),
        this.entranceMaterial,
        this.entranceFillMaterial,
        true,
        this.isBlockedAccess(check, check.entranceAccess),
        map,
      );
    }
    if (check.exitAccess) {
      this.addAccessMarker(
        group,
        check.exitAccess,
        this.nearestTile(check.footprint, check.exitAccess, flatAnchor),
        this.exitMaterial,
        this.exitFillMaterial,
        false,
        this.isBlockedAccess(check, check.exitAccess),
        map,
      );
    }
    return group;
  }

  /** True when the ✗/blockedTile pointer lands exactly on this access tile. */
  private isBlockedAccess(check: PlacementCheck, access: GridPos): boolean {
    return (
      check.blockedTile !== null &&
      check.blockedTile.x === access.x &&
      check.blockedTile.z === access.z
    );
  }

  private addAccessMarker(
    group: THREE.Group,
    access: GridPos,
    boothTile: GridPos | null,
    material: THREE.Material,
    fillMaterial: THREE.Material,
    entrance: boolean,
    blocked: boolean,
    map: WorldMapContract,
  ): void {
    const y = this.tileY(access, map);
    if (y === null) return; // out of bounds: no marker to ground
    // Blocked access tiles keep EVERYTHING (frame/badge/connector included)
    // but flip to the blocked style so the pointer identifies the tile.
    const accent = blocked ? this.lineBlockedMaterial : material;
    const fill = blocked ? this.accessFillBlockedMaterial : fillMaterial;
    const cx = access.x + 0.5;
    const cz = access.z + 0.5;

    // 1) Full-tile fill so the required square is obvious at overview zoom.
    const fillQuad = new THREE.Mesh(this.tileQuadGeometry, fill);
    fillQuad.position.set(cx, y + SURFACE_EPSILON + 0.012, cz);
    fillQuad.renderOrder = 4;
    group.add(fillQuad);

    // 2) Full-tile high-contrast frame (four bars, near tile-size square).
    const frameY = y + SURFACE_EPSILON + 0.035;
    for (const [ox, oz, rotY] of [
      [0, -0.45, 0],
      [0, 0.45, 0],
      [-0.45, 0, Math.PI / 2],
      [0.45, 0, Math.PI / 2],
    ] as const) {
      const bar = new THREE.Mesh(this.accessFrameBarGeometry, accent);
      bar.position.set(cx + ox, frameY, cz + oz);
      bar.rotation.y = rotY;
      bar.renderOrder = 5;
      group.add(bar);
    }

    // 3) Elevated badge: solid octahedron = entrance, raised flat ring =
    //    exit. Height clears the ghost silhouette so nothing occludes it.
    const pole = new THREE.Mesh(this.badgePoleGeometry, accent);
    pole.position.set(cx, y + 0.28, cz);
    pole.renderOrder = 6;
    group.add(pole);
    const head = new THREE.Mesh(
      entrance ? this.badgeHeadGeometry : this.badgeRingGeometry,
      accent,
    );
    head.position.set(cx, y + (entrance ? 0.68 : 0.62), cz);
    head.renderOrder = 6;
    group.add(head);

    // 4) Compact ground glyph (disc = entrance, ring = exit) + direction
    //    arrow, kept as the close-up non-color pair.
    const base = entrance
      ? new THREE.Mesh(this.discGeometry, accent) // solid disc = entrance
      : new THREE.Mesh(this.ringGeometry, accent); // ring = exit
    base.position.set(cx, y + SURFACE_EPSILON + 0.05, cz);
    base.renderOrder = 5;
    group.add(base);

    if (!boothTile) return;
    // Arrow along the access↔booth line: INTO the ride for the entrance,
    // AWAY from it for the exit (arrow tip = direction of travel).
    const dx = entrance ? boothTile.x - access.x : access.x - boothTile.x;
    const dz = entrance ? boothTile.z - access.z : access.z - boothTile.z;
    if (dx === 0 && dz === 0) return;
    const arrow = new THREE.Mesh(this.arrowGeometry, accent);
    arrow.position.set(cx, y + 0.16, cz);
    arrow.lookAt(cx + dx, y + 0.16, cz + dz);
    arrow.renderOrder = 5;
    group.add(arrow);

    // 5) Narrow dotted connector running from the access tile to the booth
    //    tile — thin enough to read as a link, visible at overview zoom.
    for (const t of [0.4, 0.72, 1.0]) {
      const dot = new THREE.Mesh(this.accessDotGeometry, accent);
      dot.position.set(
        cx + dx * t * 0.5,
        y + SURFACE_EPSILON + 0.04,
        cz + dz * t * 0.5,
      );
      dot.renderOrder = 5;
      group.add(dot);
    }
  }

  /** Footprint tile orthogonally adjacent to `access` (fallback: anchor). */
  private nearestTile(
    footprint: readonly GridPos[],
    access: GridPos,
    fallback: GridPos | null,
  ): GridPos | null {
    let best: GridPos | null = null;
    let bestDist = Infinity;
    for (const tile of footprint) {
      const dist = Math.abs(tile.x - access.x) + Math.abs(tile.z - access.z);
      if (dist < bestDist) {
        best = tile;
        bestDist = dist;
      }
    }
    return best ?? fallback;
  }

  // --- Ready/blocked glyphs ----------------------------------------------------

  /** Flat-lying ✓ above the silhouette when the spot is ready. */
  private buildCheckGlyph(
    center: THREE.Vector3,
    baseY: number,
    kind: PreviewKind,
  ): THREE.Group {
    const glyph = new THREE.Group();
    glyph.name = 'placementPreview.ready';
    const top = baseY + (SILHOUETTE_TOP[kind] ?? 2.2) + GLIFT_CLEARANCE;
    const short = new THREE.Mesh(this.boxGeometry, this.lineReadyMaterial);
    short.position.set(center.x - 0.17, top, center.z);
    short.scale.set(0.34, 0.07, 0.07);
    short.rotation.y = Math.PI / 4;
    const long = new THREE.Mesh(this.boxGeometry, this.lineReadyMaterial);
    long.position.set(center.x + 0.05, top - 0.12, center.z);
    long.scale.set(0.6, 0.07, 0.07);
    long.rotation.y = -Math.PI / 4;
    glyph.add(short, long);
    for (const mesh of glyph.children) mesh.renderOrder = 6;
    return glyph;
  }

  /** ✗ plus a down-pointing cone ON the actual blocked tile (or center). */
  private buildBlockedPointer(
    blockedTile: GridPos | null,
    center: THREE.Vector3,
    map: WorldMapContract,
  ): THREE.Group {
    const group = new THREE.Group();
    group.name = 'placementPreview.blocked';
    const tile = blockedTile ?? { x: Math.floor(center.x), z: Math.floor(center.z) };
    const y = this.tileY(tile, map) ?? center.y;
    const cx = tile.x + 0.5;
    const cz = tile.z + 0.5;

    const pointer = new THREE.Mesh(this.downConeGeometry, this.lineBlockedMaterial);
    pointer.position.set(cx, y + 1.5, cz);
    pointer.renderOrder = 7;
    group.add(pointer);

    const barA = new THREE.Mesh(this.boxGeometry, this.lineBlockedMaterial);
    barA.position.set(cx, y + 2.1, cz);
    barA.scale.set(0.55, 0.07, 0.07);
    barA.rotation.y = Math.PI / 4;
    barA.renderOrder = 7;
    const barB = new THREE.Mesh(this.boxGeometry, this.lineBlockedMaterial);
    barB.position.set(cx, y + 2.1, cz);
    barB.scale.set(0.55, 0.07, 0.07);
    barB.rotation.y = -Math.PI / 4;
    barB.renderOrder = 7;
    group.add(barA, barB);
    return group;
  }

  // --- Staged entrance + suggestions ---------------------------------------------

  /** Persistent ghost of the staged first booth with a beacon beam. */
  private buildStaged(
    staged: { pos: GridPos; rotation: BuildRotation },
    map: WorldMapContract,
  ): THREE.Group {
    const group = new THREE.Group();
    group.name = 'placementPreview.staged';
    const y = this.tileY(staged.pos, map);
    if (y === null) return group;
    const booth = new THREE.Group();
    booth.position.set(staged.pos.x + 0.5, y, staged.pos.z + 0.5);
    booth.rotation.y = -THREE.MathUtils.degToRad(staged.rotation);
    const hut = new THREE.Mesh(this.boxGeometry, this.stagedMaterial);
    hut.scale.set(0.66, 0.6, 0.66);
    hut.position.y = 0.3;
    const roof = new THREE.Mesh(this.boothRoofGeometry, this.stagedMaterial);
    roof.position.y = 0.78;
    roof.rotation.y = Math.PI / 4;
    const arrow = new THREE.Mesh(this.arrowGeometry, this.entranceMaterial);
    arrow.position.set(0, 0.18, -0.32);
    arrow.lookAt(0, 0.18, -1.5); // front (−Z) = access side
    booth.add(hut, roof, arrow);
    group.add(booth);

    const beam = new THREE.Mesh(this.beamGeometry, this.stagedBeamMaterial);
    beam.position.set(staged.pos.x + 0.5, y + 1.2, staged.pos.z + 0.5);
    beam.renderOrder = 4;
    group.add(beam);
    for (const mesh of [hut, roof, arrow]) mesh.renderOrder = 5;
    return group;
  }

  /** "A legal spot is here" pin over a suggested tile. */
  private buildSuggestion(spot: GridPos, map: WorldMapContract): THREE.Group {
    const group = new THREE.Group();
    group.name = 'placementPreview.suggestion';
    const y = this.tileY(spot, map);
    if (y === null) return group;
    const cx = spot.x + 0.5;
    const cz = spot.z + 0.5;
    const shaft = new THREE.Mesh(this.shaftGeometry, this.suggestMaterial);
    shaft.position.set(cx, y + 0.28, cz);
    const head = new THREE.Mesh(this.pinHeadGeometry, this.suggestMaterial);
    head.position.set(cx, y + 0.62, cz);
    shaft.renderOrder = 5;
    head.renderOrder = 5;
    group.add(shaft, head);
    return group;
  }

  // --- Silhouettes ----------------------------------------------------------------

  /** Translucent 2×2 flat-ride ghost (authored facing north, −Z). */
  private buildFlatRideSilhouette(kind: FlatRideType): THREE.Group {
    const model = new THREE.Group();
    model.name = `placementPreview.silhouette.${kind}`;
    if (kind === 'ferris_wheel') {
      const legWest = new THREE.Mesh(this.boxGeometry, this.ghostMaterial);
      legWest.position.set(-0.42, 0.55, 0);
      legWest.rotation.z = 0.32;
      legWest.scale.set(0.14, 1.35, 0.14);
      const legEast = new THREE.Mesh(this.boxGeometry, this.ghostMaterial);
      legEast.position.set(0.42, 0.55, 0);
      legEast.rotation.z = -0.32;
      legEast.scale.set(0.14, 1.35, 0.14);
      const ring = new THREE.Mesh(this.ferrisRingGeometry, this.ghostMaterial);
      ring.position.set(0, 1.25, 0);
      const hub = new THREE.Mesh(this.ferrisHubGeometry, this.ghostMaterial);
      hub.position.set(0, 1.25, 0);
      const gondola = new THREE.Mesh(this.boxGeometry, this.ghostMaterial);
      gondola.position.set(0, 2.1, 0);
      gondola.scale.set(0.34, 0.26, 0.3);
      model.add(legWest, legEast, ring, hub, gondola);
    } else if (kind === 'swing_carousel') {
      const disc = new THREE.Mesh(this.carouselDiscGeometry, this.ghostMaterial);
      disc.position.y = 0.22;
      const pole = new THREE.Mesh(this.carouselPoleGeometry, this.ghostMaterial);
      pole.position.y = 1.0;
      const roof = new THREE.Mesh(this.carouselRoofGeometry, this.ghostMaterial);
      roof.position.y = 1.78;
      const trim = new THREE.Mesh(this.boxGeometry, this.ghostMaterial);
      trim.position.set(0, 0.52, -0.72);
      trim.scale.set(0.3, 0.42, 0.12);
      model.add(disc, pole, roof, trim);
    } else {
      const pad = new THREE.Mesh(this.boxGeometry, this.ghostMaterial);
      pad.position.y = 0.09;
      pad.scale.set(1.5, 0.18, 1.5);
      const mast = new THREE.Mesh(this.boxGeometry, this.ghostMaterial);
      mast.position.y = 1.55;
      mast.scale.set(0.26, 2.7, 0.26);
      const car = new THREE.Mesh(this.boxGeometry, this.ghostMaterial);
      car.position.set(0, 1.15, 0);
      car.scale.set(0.72, 0.4, 0.72);
      const cap = new THREE.Mesh(this.boxGeometry, this.ghostMaterial);
      cap.position.y = 2.96;
      cap.scale.set(0.44, 0.14, 0.44);
      model.add(pad, mast, car, cap);
    }
    return model;
  }

  /**
   * Translucent 1×1 stall-kiosk ghost (authored facing north, −Z; the −Z
   * counter/front side is the service-tile side, mirroring `ParkPropsMesh`
   * kiosks). Use each stall's actual roof shape above the shared kiosk body.
   */
  private buildStallSilhouette(kind: StallType): THREE.Group {
    const model = new THREE.Group();
    model.name = `placementPreview.silhouette.${kind}`;
    const body = new THREE.Mesh(this.boxGeometry, this.ghostMaterial);
    body.scale.set(0.64, 0.5, 0.64);
    body.position.y = 0.25;
    const trim = new THREE.Mesh(this.boxGeometry, this.ghostMaterial);
    trim.scale.set(0.7, 0.12, 0.7);
    trim.position.y = 0.44;
    const roof = new THREE.Mesh(this.stallRoofGeometries[kind], this.ghostMaterial);
    roof.position.y = 0.5 + STALL_ROOF_HEIGHT[kind] / 2;
    const counter = new THREE.Mesh(this.boxGeometry, this.ghostMaterial);
    counter.scale.set(0.46, 0.28, 0.12);
    counter.position.set(0, 0.16, -0.38); // front (−Z) = service-tile side
    const arrow = new THREE.Mesh(this.arrowGeometry, this.ghostMaterial);
    arrow.position.set(0, 0.18, -0.46);
    arrow.lookAt(0, 0.18, -1.6); // front (−Z) = access/service side
    model.add(body, trim, roof, counter, arrow);
    return model;
  }

  /**
   * Translucent 1×1 scenery ghost. Reuses `SceneryRenderer`'s shared
   * `buildSceneryModel` composition so every kind (pine/oak/fountain/bench/
   * lamp) matches the placed silhouette exactly, with one flat ghost
   * material, no jet animation, and no shadows. Constant `hash` picks the
   * midpoint of the id-derived size variety (previews have no entity id);
   * yaw/grounding match placed items via the shared rebuild path (bench
   * front = `rotation`, single-tile footprint elevation).
   */
  private buildScenerySilhouette(kind: SceneryType): THREE.Group {
    const materials: SceneryPartMaterials = {
      trunk: this.ghostMaterial, pine: this.ghostMaterial,
      oak: this.ghostMaterial, water: this.ghostMaterial,
      stone: this.ghostMaterial, wood: this.ghostMaterial,
      lampPost: this.ghostMaterial, lampHead: this.ghostMaterial,
    };
    const { group } = buildSceneryModel(
      kind,
      this.sceneryGeometries,
      materials,
      () => 0.5,
    );
    group.name = `placementPreview.silhouette.${kind}`;
    return group;
  }

  /** Translucent 1×1 booth ghost; entrance/exit differ in massing + topper. */
  private buildBoothSilhouette(kind: BoothKind): THREE.Group {
    const model = new THREE.Group();
    model.name = `placementPreview.silhouette.${kind}`;
    const hut = new THREE.Mesh(this.boxGeometry, this.ghostMaterial);
    hut.scale.set(0.7, 0.6, 0.7);
    hut.position.y = 0.3;
    const roof = new THREE.Mesh(this.boothRoofGeometry, this.ghostMaterial);
    roof.position.y = 0.78;
    roof.rotation.y = Math.PI / 4;
    const arrow = new THREE.Mesh(this.arrowGeometry, this.ghostMaterial);
    arrow.position.set(0, 0.18, -0.42);
    arrow.lookAt(0, 0.18, -1.6); // front (−Z) = access side
    model.add(hut, roof, arrow);
    if (kind === 'entrance-booth') {
      const pennant = new THREE.Mesh(this.pinHeadGeometry, this.entranceMaterial);
      pennant.position.set(0, 1.12, 0);
      model.add(pennant);
    } else {
      const marker = new THREE.Mesh(this.ringGeometry, this.exitMaterial);
      marker.position.set(0, 1.12, 0);
      model.add(marker);
    }
    return model;
  }

  // --- Helpers ---------------------------------------------------------------------

  /** Anchor-centred world XZ of the model pivot (2×2 or 1×1). */
  private candidateCenter(anchor: GridPos, flat: boolean): THREE.Vector3 {
    const offset = flat ? 1 : 0.5;
    return new THREE.Vector3(anchor.x + offset, 0, anchor.z + offset);
  }

  /** Mean drawable footprint elevation (fallback: anchor tile). */
  private baseElevation(
    footprint: readonly GridPos[],
    anchor: GridPos,
    map: WorldMapContract,
  ): number {
    let sum = 0;
    let count = 0;
    for (const tile of footprint) {
      const y = this.tileY(tile, map);
      if (y !== null) {
        sum += y;
        count++;
      }
    }
    if (count > 0) return sum / count;
    return this.tileY(anchor, map) ?? 0;
  }

  /** Grounded world Y of a tile centre, or null when out of bounds. */
  private tileY(tile: GridPos, map: WorldMapContract): number | null {
    const elevation = map.getTileElevation(tile.x, tile.z);
    return elevation === null ? null : elevation * ELEVATION_UNIT;
  }

  /** Previews never participate in ray picks (Lane 3 clicks pass through). */
  private makeNonPickable(object: THREE.Object3D): void {
    object.traverse((child) => {
      child.raycast = () => {};
    });
  }

  /** Adds a rebuilt subtree to the root with raycasting disabled on it. */
  private addNoPick(object: THREE.Object3D): void {
    this.makeNonPickable(object);
    this.root.add(object);
  }
}
