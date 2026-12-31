/**
 * ParkPropsMesh — procedural park furniture for the diorama
 * (docs/SPEC.md §2, AGENTS.md §3 "Modern Toy-Box Diorama").
 *
 * Builds a THREE.Group containing:
 *  - `curbs`: InstancedMesh of low curb trims along every edge of a walkable
 *    ('path' / 'entrance') tile that does NOT touch another walkable tile
 *    (map-boundary edges are left open so guests can stream through the
 *    north park entrance),
 *  - the park entrance archway: two pillars + accent lintel + sign slab
 *    straddling the entrance tile, oriented so guests walk through along Z,
 *  - one visually distinct kiosk group per `StallEntity`, rotated so its
 *    counter faces the stall's `serviceTile`
 *    (group.rotation.y = -deg2rad(rotation): models are authored facing
 *    north/−Z and BuildRotation is clockwise from above, 0° → north,
 *    90° → east, 180° → south, 270° → west).
 *
 * Resource strategy: ALL geometries and materials are created once in the
 * constructor and reused across rebuilds (curbs and litter decals are
 * InstancedMeshes with fixed maximum capacities, so no geometry is ever
 * regenerated on revision changes). `dispose()` releases every GPU resource
 * exactly once.
 *
 * Rebuilds are revision-driven: `refresh(map)` only re-reads the map and
 * rewrites instance matrices / re-parents kiosk meshes when `map.revision`
 * changed. Strictly read-only with respect to the ParkMap contract.
 *
 * Milestone 6 (T6.2) adds SUBTLE litter decals on walkable tiles from the
 * read-only `LitterView` contract (never from the map): tiny tilted matte
 * `trash` crumbs and flat sickly-green `vomit` splats hugging the tile
 * surface. `refreshLitter(map, litter)` rewrites the decal instances only
 * when a cheap numeric signature (count + id sum) of the bounded litter log
 * changes, so per-frame polling stays allocation- and rebuild-free.
 *
 * Milestone 10 (T10.2) adds ELEVATED PATH rendering and the multi-tile
 * terrain-brush cursor, both read-only through the locked `ElevatedPathMap`
 * surface (structural detection: `typeof map.getPathNodes === 'function'`):
 *  - for every walkable `PathNode` whose `node.elevation` exceeds
 *    `map.getGroundPathElevation(x, z)`: a wooden deck slab whose TOP sits at
 *    the locked world height `node.elevation * ELEVATION_UNIT` (never world-Y
 *    stored on the node), steel handrails on edges that do not continue into
 *    an adjacent walkable node (ramp-adjacent Δ≤1 edges stay open), and a
 *    ground support pillar dropping from the deck underside to the bilinear
 *    terrain height under the tile centre (`getTileElevation`, i.e. the mean
 *    of the four corner levels — exactly the bilinear centre sample);
 *  - ramp aprons: where an elevated deck meets a LOWER adjacent walkable
 *    node (Δ = 1 level per the locked `PATH_RAMP_STEP` rule), a sloped deck
 *    apron spans from the deck edge height down to the neighbour node's
 *    elevation, so ramp visuals align with the core elevations exactly;
 *  - `refreshSelection(map, view)` draws the T10.3 `TerrainToolView` brush
 *    cursor: a GROUNDED translucent highlight over
 *    `map.getTerrainBrushTiles(hover.x, hover.z, brushSize)` (per-corner
 *    heights follow the corner lattice so it hugs slopes) for the raise /
 *    lower tools, and a green/red ghost deck slab at `view.pathElevation * ELEVATION_UNIT` for the path tool (validity via the read-only
 *    `canPlacePathAt`/`canPlacePath` checks). Cursor only for raise/lower/
 *    path tools; nothing renders when no view is wired (exact M9 scene).
 *  - BLOCKED terrain footprints (T10.4): when the concrete map exposes the
 *    read-only `getTerrainBrushBlock(x, z, size, mode): string | null`
 *    (Lane 1's WorldMap; consumed via STRUCTURAL narrowing only — `null` =
 *    allowed, any string = block reason), the raise/lower cursor tints RED
 *    and overlays an X across the footprint. The HUD reads the same map
 *    check to show the reason. The consult runs only inside
 *    the existing cursor-signature gate (hover/brush/tool/revision), so a
 *    steady hover never re-runs it, and maps without the method keep the
 *    exact prior valid-look cursor.
 *  - elevated path tiles skip the M2 ground curbs (railings replace them);
 *    litter decals ride the deck height ONLY on actually elevated nodes
 *    (`node.elevation > getGroundPathElevation`); ground tiles — including
 *    legacy paths whose rounded/clamped node level can differ from the exact
 *    fractional terrain mean — keep the exact
 *    `getTileElevation * ELEVATION_UNIT` surface.
 *
 * Deck/railing/support instances are fixed-capacity InstancedMeshes rewritten
 * on revision change (the shared unit-box geometry is created once). The deck
 * and ramp meshes are exported through `getPickableMeshes()` +
 * .pickDeckTile()` so `SceneManager.pickTile` resolves tiles clicked ON TOP of
 * elevated bridges instead of raycasting through to the terrain below.
 */

import * as THREE from 'three';
import type { Intersection } from 'three';
import type {
  ElevatedPathMap,
  LitterView,
  ParkMap as ParkMapContract,
  StallType,
  TerrainBrushSize,
  TerrainToolView,
  TileCoord,
  ToolMode,
} from '../../core/types.ts';
import {
  ELEVATION_UNIT,
  GRID_SIZE,
  LITTER_MAX_COUNT,
  PATH_RAMP_STEP,
} from '../../core/types.ts';
import { createStallRoofGeometries, STALL_ROOF_HEIGHT } from './StallRoofs.ts';

// Palette (AGENTS.md §3) -------------------------------------------------------
const COLOR_CURB = 0xcbd5e1;
const COLOR_PILLAR = 0xf1f5f9;
const COLOR_ACCENT = 0x38bdf8;
const COLOR_SIGN = 0xf8fafc;
const COLOR_STALL_BODY = 0xf8fafc;
const COLOR_STALL_COUNTER = 0x8c6d53;
// M6 litter decals (subtle: desaturated crumbs + a muted sickly splat).
const COLOR_LITTER_TRASH = 0xa9a08f;
const COLOR_LITTER_VOMIT = 0x9cae4e;
// M10 elevated paths (wooden deck / steel rails / earth-toned supports).
const COLOR_DECK = 0xa8845c;
const COLOR_RAIL = 0xcbd5e1;
const COLOR_SUPPORT = 0x8c6d53;
// M10 brush-cursor colors (raise/lower grounded highlight, path ghost).
const COLOR_CURSOR_RAISE = 0x38bdf8;
const COLOR_CURSOR_LOWER = 0xfbbf24;
const COLOR_PATH_VALID = 0x4ade80;
const COLOR_PATH_INVALID = 0xef4444;
// T10.4 blocked terrain-footprint cursor (red fill + dark-red X cross).
const COLOR_CURSOR_BLOCKED = 0xef4444;
const COLOR_BLOCK_MARK = 0xb91c1c;
/** X-cross hover epsilon above the blocked fill (anti z-fight). */
const BLOCK_MARK_EPSILON = 0.012;

/** Per-stall-kind distinct trim (body band) and roof colors. */
const STALL_COLORS: Readonly<
  Record<StallType, { readonly trim: number; readonly roof: number }>
> = {
  burger: { trim: 0xef6a54, roof: 0xb03a2e },
  drinks: { trim: 0x38bdf8, roof: 0x0e74b8 },
  restroom: { trim: 0x2dd4bf, roof: 0x0f766e },
};

// Curb dimensions ---------------------------------------------------------------
/** Curb top height above the tile surface. */
const CURB_HEIGHT = 0.1;
/** Curb cross-section thickness. */
const CURB_THICKNESS = 0.1;
/** Curb run length along a tile edge (leaves a hairline gap at corners). */
const CURB_SPAN = 0.98;
/** Worst-case instance count: every tile walkable, 4 kerbed edges each. */
const CURB_CAPACITY = GRID_SIZE * GRID_SIZE * 4;
/** M6: the litter log is contractually bounded (at most one item per tile). */
const LITTER_CAPACITY = LITTER_MAX_COUNT;

// M10 elevated-path dimensions (unit-box InstancedMeshes; capacities bound
// by the grid: at most one path node per tile, 4 edges per node).
/** Elevated deck slab thickness (world units); top sits exactly on node Y. */
const DECK_THICKNESS = 0.15;
/** Ground support pillar cross-section width. */
const SUPPORT_WIDTH = 0.16;
/** Handrail top height above the deck surface. */
const RAIL_HEIGHT = 0.34;
/** Handrail bar thickness. */
const RAIL_BAR = 0.06;
/** Handrail run length along an edge (hairline gap at corners). */
const RAIL_SPAN = 0.9;
/** Distance of a railing post from the edge centre. */
const RAIL_POST_OFFSET = 0.38;
/** Ramp-apron slab thickness. */
const APRON_THICKNESS = 0.12;
/** Ramp-apron deck width (slightly inset from the tile edge). */
const APRON_WIDTH = 0.94;
/** Brush-cursor hover epsilon above the terrain surface (anti z-fight). */
const CURSOR_EPSILON = 0.025;
const DECK_CAPACITY = GRID_SIZE * GRID_SIZE;
const EDGE_CAPACITY = DECK_CAPACITY * 4;
const POST_CAPACITY = DECK_CAPACITY * 8;

/** Deterministic [0,1) hash of a litter id (golden ratio; no PRNG draws). */
function idHash(id: number): number {
  return (((id * 2654435761) >>> 0) % 10000) / 10000;
}

// Entrance arch dimensions -------------------------------------------------------
const ARCH_PILLAR_HEIGHT = 1.05;
const ARCH_PILLAR_SIZE = 0.16;
const ARCH_INSET = 0.12;

/** 4-neighbour edge descriptors: neighbour delta + in-tile curb placement. */
const EDGES = [
  { dx: 0, dz: -1, along: 'x' as const }, // north edge (z = tz)
  { dx: 1, dz: 0, along: 'z' as const },  // east  edge (x = tx + 1)
  { dx: 0, dz: 1, along: 'x' as const },  // south edge (z = tz + 1)
  { dx: -1, dz: 0, along: 'z' as const }, // west  edge (x = tx)
];

/**
 * Structural narrowing for the M10 `ElevatedPathMap` surface (T10.1 maps
 * expose it): elevated decks/rails/supports and the brush cursor are only
 * built when the passed map actually implements the node-level reads.
 */
function asElevatedMap(map: ParkMapContract): ElevatedPathMap | null {
  const candidate = map as Partial<ElevatedPathMap>;
  return typeof candidate.getPathNodes === 'function' &&
    typeof candidate.getPathElevation === 'function' &&
    typeof candidate.getGroundPathElevation === 'function'
    ? (map as ElevatedPathMap)
    : null;
}

/**
 * T10.4 read-only terrain-brush block probe (added to the concrete `WorldMap`
 * by Lane 1; deliberately NOT part of the locked `types.ts` surface, so the
 * renderer consumes it ONLY through this local structural shape and never
 * assumes it exists). `getTerrainBrushBlock(x, z, size, mode)` returns `null`
 * when the brush edit would be allowed, or a short human-readable reason
 * string when a footprint tile / propagation corner is blocked (occupied
 * terrain, waterline rules, clamped elevations…). The renderer only READS
 * it — it never calls map mutators.
 */
interface TerrainBrushBlockProbe {
  getTerrainBrushBlock(
    x: number,
    z: number,
    size: TerrainBrushSize,
    mode: ToolMode,
  ): string | null;
}

/** Structural narrowing for the optional T10.4 block probe (absent → null). */
function asTerrainBrushBlockProbe(map: ParkMapContract): TerrainBrushBlockProbe | null {
  const candidate = map as Partial<TerrainBrushBlockProbe>;
  return typeof candidate.getTerrainBrushBlock === 'function'
    ? (map as unknown as TerrainBrushBlockProbe)
    : null;
}

export class ParkPropsMesh {
  readonly group = new THREE.Group();

  /** Instanced curb trims along walkable-tile perimeter edges. */
  private readonly curbs: THREE.InstancedMesh;

  /** Entrance archway parts (created once, repositioned on refresh). */
  private readonly arch = new THREE.Group();
  private readonly archPillarWest: THREE.Mesh;
  private readonly archPillarEast: THREE.Mesh;
  private readonly archLintel: THREE.Mesh;
  private readonly archSign: THREE.Mesh;

  /** Kiosk meshes; rebuilt (meshes only — geometry/materials persist). */
  private readonly stallGroup = new THREE.Group();

  /** M6 subtle litter decals on walkable tiles (bounded InstancedMeshes). */
  private readonly litterTrash: THREE.InstancedMesh;
  private readonly litterVomit: THREE.InstancedMesh;
  /** Numeric signature of the last-rendered litter log (NaN forces first). */
  private litterSignature = Number.NaN;

  // --- M10 T10.2 elevated paths (decks / rails / supports / ramp aprons) -----
  /** Elevated deck slabs (top exactly on `node.elevation * ELEVATION_UNIT`). */
  private readonly decks: THREE.InstancedMesh;
  /** Sloped ramp aprons connecting an elevated deck to a lower node. */
  private readonly ramps: THREE.InstancedMesh;
  /** Handrail bars on deck edges without a continuing walkable node. */
  private readonly railBars: THREE.InstancedMesh;
  /** Handrail posts (two per railed edge). */
  private readonly railPosts: THREE.InstancedMesh;
  /** Ground support pillars from deck underside to bilinear terrain height. */
  private readonly supports: THREE.InstancedMesh;
  /** Packed `x | z << 16` tile of every deck / ramp instance (pick mapping). */
  private readonly deckTiles = new Int32Array(DECK_CAPACITY);
  private readonly rampTiles = new Int32Array(EDGE_CAPACITY);

  // --- M10 T10.2 terrain-brush cursor (TerrainToolView) -----------------------
  /** Grounded translucent highlight over the brush footprint (raise/lower). */
  private readonly cursorGround: THREE.Mesh;
  private readonly cursorGroundMaterial: THREE.MeshBasicMaterial;
  /** Ghost deck slab preview at `view.pathElevation` (path tool). */
  private readonly cursorGhost: THREE.Mesh;
  private readonly cursorGhostMaterial: THREE.MeshBasicMaterial;
  /** T10.4 blocked-footprint X cross (shape affordance over the red fill). */
  private readonly cursorBlockMark: THREE.LineSegments;
  private readonly cursorBlockMarkMaterial: THREE.LineBasicMaterial;
  /** Signature of the last cursor state (forces first pass via NaN). */
  private cursorSignature = Number.NaN;

  /** Last revision rendered; -1 forces the first build. */
  private revision = -1;
  /** Last map INSTANCE rendered (guards in-place park replacement). */
  private source: ParkMapContract | null = null;

  /** Stable GPU resources, disposed exactly once in dispose(). */
  private readonly geometries: readonly THREE.BufferGeometry[];
  private readonly materials: readonly THREE.Material[];

  /** Per-type kiosk parts, resolved from stall.kind at build time. */
  private readonly stallRoofGeometry: Readonly<Record<StallType, THREE.BufferGeometry>>;
  private readonly stallTrimMaterial: Readonly<Record<StallType, THREE.Material>>;
  private readonly stallRoofMaterial: Readonly<Record<StallType, THREE.Material>>;

  /** Scratch object for composing curb instance matrices. */
  private readonly dummy = new THREE.Object3D();

  /** Cached structural `ElevatedPathMap` view of the last-built map. */
  private elevatedMap: ElevatedPathMap | null = null;

  // Stable kiosk parts shared by all rebuilt meshes.
  private readonly stallBodyGeometry: THREE.BoxGeometry;
  private readonly stallTrimGeometry: THREE.BoxGeometry;
  private readonly stallCounterGeometry: THREE.BoxGeometry;
  private readonly stallBodyMaterial: THREE.Material;
  private readonly stallCounterMaterial: THREE.Material;

  constructor(map: ParkMapContract) {
    this.group.name = 'parkProps';

    // --- Geometries (created once; reused by every rebuild) ------------------
    const curbBox = new THREE.BoxGeometry(1, 1, 1);
    const pillar = new THREE.BoxGeometry(
      ARCH_PILLAR_SIZE,
      ARCH_PILLAR_HEIGHT,
      ARCH_PILLAR_SIZE,
    );
    const lintel = new THREE.BoxGeometry(
      1 + ARCH_PILLAR_SIZE,
      0.2,
      ARCH_PILLAR_SIZE + 0.1,
    );
    const sign = new THREE.BoxGeometry(0.52, 0.16, 0.06);
    const stallBody = new THREE.BoxGeometry(0.64, 0.5, 0.64);
    const stallTrim = new THREE.BoxGeometry(0.68, 0.12, 0.68);
    const stallCounter = new THREE.BoxGeometry(0.46, 0.3, 0.14);
    // Distinct roof silhouettes: flat awning box / round cone / pyramid.
    this.stallRoofGeometry = createStallRoofGeometries();
    // M6 litter decals: a small crumpled crumb + a flat splat disc.
    const trashCrumb = new THREE.BoxGeometry(0.14, 0.05, 0.1);
    const vomitSplat = new THREE.CircleGeometry(0.17, 9);
    vomitSplat.rotateX(-Math.PI / 2);
    this.geometries = [
      curbBox, pillar, lintel, sign,
      stallBody, stallTrim, stallCounter,
      ...Object.values(this.stallRoofGeometry),
      trashCrumb, vomitSplat,
    ];

    // --- Materials (Matte toy-box standard, AGENTS.md §3) --------------------
    const standard = (color: number): THREE.MeshStandardMaterial =>
      new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.1 });
    const curbMaterial = standard(COLOR_CURB);
    const pillarMaterial = standard(COLOR_PILLAR);
    const lintelMaterial = standard(COLOR_ACCENT);
    const signMaterial = standard(COLOR_SIGN);
    const bodyMaterial = standard(COLOR_STALL_BODY);
    const counterMaterial = standard(COLOR_STALL_COUNTER);
    const trimMat: Record<StallType, THREE.Material> = {
      burger: standard(STALL_COLORS.burger.trim),
      drinks: standard(STALL_COLORS.drinks.trim),
      restroom: standard(STALL_COLORS.restroom.trim),
    };
    const roofMat: Record<StallType, THREE.Material> = {
      burger: standard(STALL_COLORS.burger.roof),
      drinks: standard(STALL_COLORS.drinks.roof),
      restroom: standard(STALL_COLORS.restroom.roof),
    };
    this.stallTrimMaterial = trimMat;
    this.stallRoofMaterial = roofMat;
    const trashMaterial = standard(COLOR_LITTER_TRASH);
    const vomitMaterial = standard(COLOR_LITTER_VOMIT);
    // M10 elevated-path materials (same matte toy-box standard, AGENTS.md §3).
    const deckMaterial = standard(COLOR_DECK);
    const railMaterial = standard(COLOR_RAIL);
    const supportMaterial = standard(COLOR_SUPPORT);
    this.materials = [
      curbMaterial, pillarMaterial, lintelMaterial, signMaterial,
      bodyMaterial, counterMaterial,
      trimMat.burger, trimMat.drinks, trimMat.restroom,
      roofMat.burger, roofMat.drinks, roofMat.restroom,
      trashMaterial, vomitMaterial,
      deckMaterial, railMaterial, supportMaterial,
    ];

    // --- Curbs (fixed-capacity InstancedMesh) ---------------------------------
    this.curbs = new THREE.InstancedMesh(curbBox, curbMaterial, CURB_CAPACITY);
    this.curbs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.curbs.castShadow = true;
    this.curbs.receiveShadow = true;
    this.curbs.count = 0;
    this.curbs.name = 'parkProps.curbs';

    // --- M6 litter decals (fixed LITTER_MAX_COUNT capacity) -------------------
    const makeLitterMesh = (
      geometry: THREE.BufferGeometry,
      material: THREE.Material,
      name: string,
    ): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(geometry, material, LITTER_CAPACITY);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      // Decals sit flat on tiles this small; shadows would break the subtlety.
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.count = 0;
      mesh.visible = false;
      mesh.name = name;
      return mesh;
    };
    this.litterTrash = makeLitterMesh(trashCrumb, trashMaterial, 'parkProps.litterTrash');
    this.litterVomit = makeLitterMesh(vomitSplat, vomitMaterial, 'parkProps.litterVomit');

    // --- M10 elevated paths (fixed-capacity InstancedMeshes on the shared
    //     unit box; matrices rewritten per revision, geometry built once) ------
    const makeDeckMesh = (
      material: THREE.Material,
      capacity: number,
      name: string,
    ): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(curbBox, material, capacity);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.count = 0;
      mesh.visible = false;
      mesh.name = name;
      return mesh;
    };
    this.decks = makeDeckMesh(deckMaterial, DECK_CAPACITY, 'parkProps.decks');
    this.ramps = makeDeckMesh(deckMaterial, EDGE_CAPACITY, 'parkProps.ramps');
    this.railBars = makeDeckMesh(railMaterial, EDGE_CAPACITY, 'parkProps.railBars');
    this.railPosts = makeDeckMesh(railMaterial, POST_CAPACITY, 'parkProps.railPosts');
    this.supports = makeDeckMesh(supportMaterial, DECK_CAPACITY, 'parkProps.supports');

    // --- M10 terrain-brush cursor (only visible with a TerrainToolView) ------
    this.cursorGroundMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_CURSOR_RAISE,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.cursorGround = new THREE.Mesh(new THREE.BufferGeometry(), this.cursorGroundMaterial);
    this.cursorGround.visible = false;
    this.cursorGround.frustumCulled = false;
    this.cursorGround.renderOrder = 2;
    this.cursorGround.name = 'parkProps.cursorGround';
    this.cursorGhostMaterial = new THREE.MeshBasicMaterial({
      color: COLOR_PATH_VALID,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    this.cursorGhost = new THREE.Mesh(curbBox, this.cursorGhostMaterial);
    this.cursorGhost.visible = false;
    this.cursorGhost.renderOrder = 2;
    this.cursorGhost.name = 'parkProps.cursorGhost';
    // T10.4: blocked-footprint X cross (rebuilt inside the cursor-signature
    // gate only; geometry disposed/replaced like the grounded fill).
    this.cursorBlockMarkMaterial = new THREE.LineBasicMaterial({
      color: COLOR_BLOCK_MARK,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    this.cursorBlockMark = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      this.cursorBlockMarkMaterial,
    );
    this.cursorBlockMark.visible = false;
    this.cursorBlockMark.frustumCulled = false;
    this.cursorBlockMark.renderOrder = 3;
    this.cursorBlockMark.name = 'parkProps.cursorBlockMark';

    // --- Entrance arch ---------------------------------------------------------
    this.archPillarWest = new THREE.Mesh(pillar, pillarMaterial);
    this.archPillarEast = new THREE.Mesh(pillar, pillarMaterial);
    this.archLintel = new THREE.Mesh(lintel, lintelMaterial);
    this.archSign = new THREE.Mesh(sign, signMaterial);
    for (const mesh of [this.archPillarWest, this.archPillarEast, this.archLintel, this.archSign]) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
    this.arch.name = 'parkProps.arch';
    this.arch.add(this.archPillarWest, this.archPillarEast, this.archLintel, this.archSign);

    // --- Stalls -----------------------------------------------------------------
    this.stallGroup.name = 'parkProps.stalls';
    // Shared kiosk meshes reference `stallBody`/`stallTrim`/`stallCounter`.
    this.stallBodyGeometry = stallBody;
    this.stallTrimGeometry = stallTrim;
    this.stallCounterGeometry = stallCounter;
    this.stallBodyMaterial = bodyMaterial;
    this.stallCounterMaterial = counterMaterial;

    this.group.add(
      this.curbs, this.arch, this.stallGroup,
      this.litterTrash, this.litterVomit,
      this.decks, this.ramps, this.railBars, this.railPosts, this.supports,
      this.cursorGround, this.cursorGhost, this.cursorBlockMark,
    );
    this.rebuild(map);
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Re-sync props iff `map.revision` changed since the last build. A
   * different map INSTANCE at an equal revision number (in-place park
   * replacement / save-load hydration edge cases) also forces a rebuild so
   * stale kiosks/curbs/arch can never survive a park swap.
   * @returns true when props were rebuilt.
   */
  refresh(map: ParkMapContract): boolean {
    if (map === this.source && map.revision === this.revision) return false;
    this.rebuild(map);
    return true;
  }

  /**
   * Re-sync the subtle litter decals iff the (bounded, read-only) litter log
   * changed since the last pass. Poll once per rendered frame when a
   * `ParkManagementView` is wired; the signature check keeps steady-state
   * frames free of matrix rewrites.
   * @returns true when the decal instances were rewritten.
   */
  refreshLitter(map: ParkMapContract, litter: LitterView): boolean {
    // Litter ids are monotonic WITHIN a session but RESET when a scenario
    // switch or save load replaces the park in place, so the (monotonic)
    // map revision is folded into the signature: any park swap changes it
    // and stale decals can never survive the replacement.
    const items = litter.getLitter();
    let signature = items.length + map.revision * 1_000_003;
    for (const item of items) signature += item.id * 131 + (item.type === 'vomit' ? 7919 : 104729);
    if (signature === this.litterSignature) return false;
    this.litterSignature = signature;

    let trash = 0;
    let vomit = 0;
    for (const item of items) {
      const groundY = this.walkSurfaceY(map, item.x, item.z);
      const cx = item.x + 0.35 + idHash(item.id) * 0.3;
      const cz = item.z + 0.35 + idHash(item.id + 11) * 0.3;
      if (item.type === 'trash') {
        // Crumpled crumb: id-derived yaw + a small sideways tilt.
        this.dummy.position.set(cx, groundY + 0.028, cz);
        this.dummy.rotation.set(
          (idHash(item.id + 3) - 0.5) * 0.5,
          idHash(item.id + 5) * Math.PI * 2,
          (idHash(item.id + 7) - 0.5) * 0.5,
        );
        this.dummy.scale.setScalar(0.8 + idHash(item.id + 17) * 0.5);
        this.dummy.updateMatrix();
        if (trash < LITTER_CAPACITY) this.litterTrash.setMatrixAt(trash++, this.dummy.matrix);
      } else {
        // Flat splat hugging the tile: id-derived yaw and gentle size jitter.
        this.dummy.position.set(cx, groundY + 0.012, cz);
        this.dummy.rotation.set(0, idHash(item.id + 5) * Math.PI * 2, 0);
        this.dummy.scale.setScalar(0.75 + idHash(item.id + 23) * 0.55);
        this.dummy.updateMatrix();
        if (vomit < LITTER_CAPACITY) this.litterVomit.setMatrixAt(vomit++, this.dummy.matrix);
      }
    }

    this.litterTrash.count = trash;
    this.litterTrash.visible = trash > 0;
    this.litterVomit.count = vomit;
    this.litterVomit.visible = vomit > 0;
    if (trash > 0) this.litterTrash.instanceMatrix.needsUpdate = true;
    if (vomit > 0) this.litterVomit.instanceMatrix.needsUpdate = true;
    return true;
  }

  /**
   * Walkable surface world-Y for a tile: the ELEVATED deck height ONLY when
   * the tile hosts an actually elevated node (`isElevatedNode`, i.e.
   * `node.elevation > getGroundPathElevation`); every ground-level tile —
   * legacy paths, the entrance, and non-walkable tiles — uses the exact
   * mean-corner terrain height `getTileElevation * ELEVATION_UNIT`. Ground
   * node levels are `roundHalfUp`-clamped integers in 0..8, so on fractional
   * terrain (mean 3.5 → node level 4) or terrain above level 8 (mean 9 →
   * clamped node level 8) the node elevation is NOT the walked surface; only
   * true decks ride `node.elevation * ELEVATION_UNIT`. Read-only; used by
   * litter decals so debris on a bridge rides the deck, not the ground below.
   */
  private walkSurfaceY(map: ParkMapContract, x: number, z: number): number {
    if (this.isElevatedNode(x, z)) {
      const deckElev = this.elevatedMap?.getPathElevation(x, z);
      if (deckElev !== null && deckElev !== undefined) {
        return deckElev * ELEVATION_UNIT;
      }
    }
    return (map.getTileElevation(x, z) ?? 0) * ELEVATION_UNIT;
  }

  // ---------------------------------------------------------------------------
  // M10 T10.2: elevated decks / railings / supports + brush cursor
  // ---------------------------------------------------------------------------

  /**
   * Pickable meshes for tile raycasting ON TOP of elevated bridges
   * (`SceneManager.pickTile`); empty until an elevated node exists.
   */
  getPickableMeshes(): readonly THREE.Object3D[] {
    const meshes: THREE.Object3D[] = [];
    if (this.decks.count > 0) meshes.push(this.decks);
    if (this.ramps.count > 0) meshes.push(this.ramps);
    return meshes;
  }

  /**
   * Resolve a raycast hit against the deck/ramp instances to its tile
   * (instance-index → tile mapping maintained by `buildElevatedPaths`).
   * Returns `null` for any other object (terrain, water, …).
   */
  pickDeckTile(hit: Intersection): TileCoord | null {
    const instanceId = hit.instanceId;
    if (instanceId === undefined || instanceId === null) return null;
    let packed = -1;
    if (hit.object === this.decks) packed = this.deckTiles[instanceId] ?? -1;
    else if (hit.object === this.ramps) packed = this.rampTiles[instanceId] ?? -1;
    if (packed < 0) return null;
    return { x: packed & 0xffff, z: packed >>> 16 };
  }

  /**
   * Redraw the multi-tile terrain-brush cursor from the read-only
   * `TerrainToolView` (locked T10.0 renderer view; never mutated). Called
   * once per rendered frame when Lane 3 wires the optional 9th
   * `SceneManager` argument:
   *  - `'raise'`/`'lower'`: GROUNDED translucent highlight over the in-bounds
   *    `map.getTerrainBrushTiles(hover.x, hover.z, brushSize)` footprint
   *    (hover is the NW/minimum anchor; per-corner heights hug the corner
   *    lattice + epsilon so the cursor reads on slopes too);
   *  - `'path'`: green/red ghost deck slab at `view.pathElevation *ELEVATION_UNIT` (locked elevation-level → world-Y rule) over the hover
   *    tile, valid iff the read-only placement check passes;
   *  - any other tool or no hover: hidden.
   * Rewrites geometry only when a cheap numeric signature (hover tile,
   * brush size, tool, path elevation, `map.revision`) changes.
   * @returns true when the cursor visuals were rewritten.
   */
  refreshSelection(map: ParkMapContract, view: TerrainToolView): boolean {
    const hover = view.getHoverTile();
    const tool = view.toolMode;
    const isRaise = tool === 'raise';
    const isLower = tool === 'lower';
    const isPath = tool === 'path';
    const show = hover !== null && (isRaise || isLower || isPath);

    // Cheap signature: any change rewrites; equal signature keeps the frame
    // allocation-free. Field bands are spaced past each field's max extent
    // (x,z < 64 · 64; brush 1..3; elevation 0..8; tool 0..2) so no two
    // distinct cursor states can alias. Revision covers terrain/occupancy
    // changes (validity and grounding heights derive from the map).
    const elev = Math.round(view.pathElevation * 4) + 4; // ≤ 36, band < 2^20
    const sig = show && hover
      ? hover.x + hover.z * 64 + view.brushSize * 4096 + elev * 16384 +
        (isRaise ? 0 : isLower ? 1 : 2) * 1048576 + map.revision * 4194304
      : -1;
    if (sig === this.cursorSignature) return false;
    this.cursorSignature = sig;

    if (!show || !hover) {
      this.cursorGround.visible = false;
      this.cursorGhost.visible = false;
      this.cursorBlockMark.visible = false;
      return true;
    }

    if (isPath) {
      // Ghost deck slab at the selected path elevation (single tile).
      this.cursorGround.visible = false;
      this.cursorBlockMark.visible = false;
      const y = view.pathElevation * ELEVATION_UNIT;
      const em = this.elevatedMap;
      const valid = em
        ? em.canPlacePathAt(hover.x, hover.z, view.pathElevation)
        : map.canPlacePath(hover.x, hover.z);
      this.cursorGhostMaterial.color.setHex(valid ? COLOR_PATH_VALID : COLOR_PATH_INVALID);
      this.cursorGhost.position.set(hover.x + 0.5, y + 0.02, hover.z + 0.5);
      this.cursorGhost.scale.set(0.96, 0.1, 0.96);
      this.cursorGhost.visible = true;
      return true;
    }

    // raise / lower: grounded footprint highlight.
    this.cursorGhost.visible = false;
    const tiles = this.elevatedMap
      ? this.elevatedMap.getTerrainBrushTiles(hover.x, hover.z, view.brushSize)
      : [hover];
    // T10.4 blocked-footprint consult (ONLY inside the signature gate above,
    // so a steady hover never re-runs the check): structural narrowing on the
    // concrete map; absent probe or a `null` result = allowed → exact prior
    // blue/amber cursor. Any string = blocked reason → red fill + X cross.
    const probe = asTerrainBrushBlockProbe(map);
    const mode: ToolMode = isRaise ? 'raise' : 'lower';
    const blockResult = probe
      ? probe.getTerrainBrushBlock(hover.x, hover.z, view.brushSize, mode)
      : null;
    const blocked = typeof blockResult === 'string';
    this.cursorGroundMaterial.color.setHex(
      blocked
        ? COLOR_CURSOR_BLOCKED
        : isRaise
          ? COLOR_CURSOR_RAISE
          : COLOR_CURSOR_LOWER,
    );
    const lattice = map.getCornerHeights();
    const stride = map.width + 1;
    const cornerY = (cx: number, cz: number): number =>
      (lattice[cz * stride + cx] ?? 0) * ELEVATION_UNIT + CURSOR_EPSILON;

    const positions = new Float32Array(Math.max(1, tiles.length) * 6 * 3);
    let p = 0;
    for (const tile of tiles) {
      const yNW = cornerY(tile.x, tile.z);
      const yNE = cornerY(tile.x + 1, tile.z);
      const ySE = cornerY(tile.x + 1, tile.z + 1);
      const ySW = cornerY(tile.x, tile.z + 1);
      // Same CCW-from-+Y winding as the terrain top surface.
      p = writePos(positions, p, tile.x, yNW, tile.z);
      p = writePos(positions, p, tile.x + 1, ySE, tile.z + 1);
      p = writePos(positions, p, tile.x + 1, yNE, tile.z);
      p = writePos(positions, p, tile.x + 1, yNE, tile.z);
      p = writePos(positions, p, tile.x, ySW, tile.z + 1);
      p = writePos(positions, p, tile.x + 1, ySE, tile.z + 1);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.cursorGround.geometry.dispose();
    this.cursorGround.geometry = geometry;
    this.cursorGround.visible = tiles.length > 0;

    // Blocked shape affordance: a bold X across the footprint bounding box,
    // terrain-hugging (bilinear corner heights + small epsilon). VALID
    // footprints never build it (stays hidden) → unchanged visuals.
    if (!blocked || tiles.length === 0) {
      this.cursorBlockMark.visible = false;
      return true;
    }
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (const tile of tiles) {
      if (tile.x < minX) minX = tile.x;
      if (tile.z < minZ) minZ = tile.z;
      if (tile.x + 1 > maxX) maxX = tile.x + 1;
      if (tile.z + 1 > maxZ) maxZ = tile.z + 1;
    }
    // Bilinear ground height (world Y) at fractional world (x, z) over the
    // corner lattice — same heights the grounded fill uses, so the X hugs
    // slopes exactly.
    const groundY = (fx: number, fz: number): number => {
      const cx = Math.floor(fx);
      const cz = Math.floor(fz);
      const tx = fx - cx;
      const tz = fz - cz;
      const h = (x: number, z: number): number => lattice[z * stride + x] ?? 0;
      const north = h(cx, cz) + (h(cx + 1, cz) - h(cx, cz)) * tx;
      const south = h(cx, cz + 1) + (h(cx + 1, cz + 1) - h(cx, cz + 1)) * tx;
      return (north + (south - north) * tz) * ELEVATION_UNIT;
    };
    const span = Math.max(maxX - minX, maxZ - minZ);
    const steps = Math.max(4, Math.round(span * 4));
    const cornerPoints: ReadonlyArray<readonly [number, number]> = [
      [minX, minZ],
      [maxX, maxZ],
      [maxX, minZ],
      [minX, maxZ],
    ];
    const markPositions = new Float32Array(steps * 2 * 2 * 3);
    let m = 0;
    for (const cross of [[0, 1], [2, 3]] as const) {
      const [ax, az] = cornerPoints[cross[0]];
      const [bx, bz] = cornerPoints[cross[1]];
      for (let s = 0; s < steps; s++) {
        const t0 = s / steps;
        const t1 = (s + 1) / steps;
        const x0 = ax + (bx - ax) * t0;
        const z0 = az + (bz - az) * t0;
        const x1 = ax + (bx - ax) * t1;
        const z1 = az + (bz - az) * t1;
        markPositions[m++] = x0;
        markPositions[m++] = groundY(x0, z0) + CURSOR_EPSILON + BLOCK_MARK_EPSILON;
        markPositions[m++] = z0;
        markPositions[m++] = x1;
        markPositions[m++] = groundY(x1, z1) + CURSOR_EPSILON + BLOCK_MARK_EPSILON;
        markPositions[m++] = z1;
      }
    }
    const markGeometry = new THREE.BufferGeometry();
    markGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(markPositions.subarray(0, m), 3),
    );
    this.cursorBlockMark.geometry.dispose();
    this.cursorBlockMark.geometry = markGeometry;
    this.cursorBlockMark.visible = true;
    return true;
  }

  /**
   * Rebuild elevated decks, ramp aprons, railings, posts and support pillars
   * from the read-only `ElevatedPathMap` node list (no-op zeroing when the
   * map predates M10 or no node is elevated above its ground deck).
   */
  private buildElevatedPaths(map: ParkMapContract): void {
    const em = this.elevatedMap;
    let decks = 0;
    let ramps = 0;
    let bars = 0;
    let posts = 0;
    let supports = 0;

    if (em) {
      for (const node of em.getPathNodes()) {
        const ground = em.getGroundPathElevation(node.x, node.z) ?? node.elevation;
        if (node.elevation <= ground) continue; // ground node → M2 curb look

        const deckY = node.elevation * ELEVATION_UNIT;
        const cx = node.x + 0.5;
        const cz = node.z + 0.5;

        // Deck slab: top face EXACTLY on the locked node world height.
        this.dummy.position.set(cx, deckY - DECK_THICKNESS / 2, cz);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(1, DECK_THICKNESS, 1);
        this.dummy.updateMatrix();
        if (decks < DECK_CAPACITY) {
          this.decks.setMatrixAt(decks, this.dummy.matrix);
          this.deckTiles[decks] = node.x | (node.z << 16);
          decks++;
        }

        // Ground support pillar: deck underside down to the bilinear terrain
        // height under the tile centre (= mean of the four corner levels).
        const terrainY = (map.getTileElevation(node.x, node.z) ?? 0) * ELEVATION_UNIT;
        const undersideY = deckY - DECK_THICKNESS;
        if (undersideY - terrainY > 0.03 && supports < DECK_CAPACITY) {
          const h = undersideY - terrainY;
          this.dummy.position.set(cx, terrainY + h / 2, cz);
          this.dummy.rotation.set(0, 0, 0);
          this.dummy.scale.set(SUPPORT_WIDTH, h, SUPPORT_WIDTH);
          this.dummy.updateMatrix();
          this.supports.setMatrixAt(supports++, this.dummy.matrix);
        }

        // Edges: railing where the walk does not continue; ramp apron where
        // an adjacent LOWER walkable node connects (Δ ≤ PATH_RAMP_STEP).
        for (const edge of EDGES) {
          const nx = node.x + edge.dx;
          const nz = node.z + edge.dz;
          const neighbor = em.getPathElevation(nx, nz);

          if (neighbor === null || Math.abs(neighbor - node.elevation) > PATH_RAMP_STEP) {
            // Open drop / non-walkable neighbour / >1-level gap → guard rail.
            const ex = edge.along === 'x' ? cx : (edge.dx < 0 ? node.x : node.x + 1);
            const ez = edge.along === 'x' ? (edge.dz < 0 ? node.z : node.z + 1) : cz;
            if (bars < EDGE_CAPACITY) {
              this.dummy.position.set(ex, deckY + RAIL_HEIGHT - RAIL_BAR / 2, ez);
              this.dummy.rotation.set(0, 0, 0);
              this.dummy.scale.set(
                edge.along === 'x' ? RAIL_SPAN : RAIL_BAR,
                RAIL_BAR,
                edge.along === 'x' ? RAIL_BAR : RAIL_SPAN,
              );
              this.dummy.updateMatrix();
              this.railBars.setMatrixAt(bars++, this.dummy.matrix);
            }
            for (const sign of [-1, 1]) {
              if (posts >= POST_CAPACITY) break;
              const px = edge.along === 'x' ? cx + sign * RAIL_POST_OFFSET : ex;
              const pz = edge.along === 'x' ? ez : cz + sign * RAIL_POST_OFFSET;
              this.dummy.position.set(px, deckY + RAIL_HEIGHT / 2, pz);
              this.dummy.rotation.set(0, 0, 0);
              this.dummy.scale.set(RAIL_BAR, RAIL_HEIGHT, RAIL_BAR);
              this.dummy.updateMatrix();
              this.railPosts.setMatrixAt(posts++, this.dummy.matrix);
            }
          } else if (neighbor < node.elevation && ramps < EDGE_CAPACITY) {
            // Deck edge (higher) → neighbour node centre (lower): sloped
            // apron whose ends EXACTLY hit both locked node elevations.
            const deckEdgeX = cx + edge.dx * 0.5;
            const deckEdgeZ = cz + edge.dz * 0.5;
            const lowY = neighbor * ELEVATION_UNIT;
            const midX = (deckEdgeX + nx + 0.5) / 2;
            const midZ = (deckEdgeZ + nz + 0.5) / 2;
            const drop = deckY - lowY;
            const run = Math.hypot(nx + 0.5 - deckEdgeX, nz + 0.5 - deckEdgeZ);
            const length = Math.hypot(run, drop);
            const yaw = Math.atan2(edge.dx, edge.dz);
            const pitch = Math.atan2(drop, run);
            this.dummy.position.set(midX, (deckY + lowY) / 2 - (APRON_THICKNESS / 2) * Math.cos(pitch), midZ);
            this.dummy.rotation.set(0, 0, 0);
            this.dummy.rotateY(yaw);
            this.dummy.rotateX(pitch);
            this.dummy.scale.set(APRON_WIDTH, APRON_THICKNESS, length);
            this.dummy.updateMatrix();
            this.ramps.setMatrixAt(ramps, this.dummy.matrix);
            this.rampTiles[ramps] = node.x | (node.z << 16);
            ramps++;
          }
          // neighbor === node.elevation (deck continues) or higher (that
          // neighbour draws its own apron toward us): open, no railing.
        }
      }
    }

    const finish = (mesh: THREE.InstancedMesh, n: number): void => {
      mesh.count = n;
      mesh.visible = n > 0;
      if (n > 0) {
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
      }
    };
    finish(this.decks, decks);
    finish(this.ramps, ramps);
    finish(this.railBars, bars);
    finish(this.railPosts, posts);
    finish(this.supports, supports);
  }

  dispose(): void {
    this.stallGroup.clear();
    this.arch.clear();
    this.group.clear();
    this.curbs.dispose();
    this.litterTrash.dispose();
    this.litterVomit.dispose();
    this.decks.dispose();
    this.ramps.dispose();
    this.railBars.dispose();
    this.railPosts.dispose();
    this.supports.dispose();
    this.cursorGround.geometry.dispose();
    this.cursorBlockMark.geometry.dispose();
    this.cursorGroundMaterial.dispose();
    this.cursorGhostMaterial.dispose();
    this.cursorBlockMarkMaterial.dispose();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
  }

  // ---------------------------------------------------------------------------
  // Build passes
  // ---------------------------------------------------------------------------

  private rebuild(map: ParkMapContract): void {
    this.source = map;
    this.revision = map.revision;
    this.elevatedMap = asElevatedMap(map);
    this.buildCurbs(map);
    this.buildArch(map);
    this.buildStalls(map);
    this.buildElevatedPaths(map);
    // Terrain/path layout changed → force the next cursor poll to rewrite.
    this.cursorSignature = Number.NaN;
  }

  /** Curb trims on every walkable edge that touches a non-walkable tile. */
  private buildCurbs(map: ParkMapContract): void {
    const half = CURB_THICKNESS / 2;
    const surfaceY = CURB_HEIGHT / 2;
    let n = 0;

    for (let tz = 0; tz < map.height; tz++) {
      for (let tx = 0; tx < map.width; tx++) {
        const tile = map.getTile(tx, tz);
        if (!tile) continue;
        if (tile.occupancy !== 'path' && tile.occupancy !== 'entrance') continue;
        // M10: elevated deck tiles get railings instead of ground curbs.
        if (this.isElevatedNode(tx, tz)) continue;
        const y = (map.getTileElevation(tx, tz) ?? 0) * ELEVATION_UNIT + surfaceY;

        for (const edge of EDGES) {
          const nx = tx + edge.dx;
          const nz = tz + edge.dz;
          // Leave map-boundary edges open (guests enter through the north edge).
          if (nx < 0 || nx >= map.width || nz < 0 || nz >= map.height) continue;
          if (map.isWalkable(nx, nz)) continue;

          if (edge.along === 'x') {
            const z = edge.dz < 0 ? tz + half : tz + 1 - half;
            this.writeCurb(tx + 0.5, y, z, CURB_SPAN, CURB_HEIGHT, CURB_THICKNESS, n++);
          } else {
            const x = edge.dx < 0 ? tx + half : tx + 1 - half;
            this.writeCurb(x, y, tz + 0.5, CURB_THICKNESS, CURB_HEIGHT, CURB_SPAN, n++);
          }
        }
      }
    }

    this.curbs.count = n;
    this.curbs.visible = n > 0;
    this.curbs.instanceMatrix.needsUpdate = true;
    if (n > 0) this.curbs.computeBoundingSphere();
  }

  /** True iff this tile hosts a path node ABOVE its ground deck level. */
  private isElevatedNode(x: number, z: number): boolean {
    const em = this.elevatedMap;
    if (!em) return false;
    const node = em.getPathElevation(x, z);
    if (node === null) return false;
    return node > (em.getGroundPathElevation(x, z) ?? node);
  }

  private writeCurb(
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    index: number,
  ): void {
    this.dummy.position.set(x, y, z);
    this.dummy.rotation.set(0, 0, 0);
    this.dummy.scale.set(sx, sy, sz);
    this.dummy.updateMatrix();
    this.curbs.setMatrixAt(index, this.dummy.matrix);
  }

  /** Two pillars + accent lintel + sign straddling the entrance tile. */
  private buildArch(map: ParkMapContract): void {
    const entrance = map.getEntrance();
    const y = (map.getTileElevation(entrance.x, entrance.z) ?? 0) * ELEVATION_UNIT;
    const cx = entrance.x + 0.5;
    const cz = entrance.z + 0.5;
    const pillarY = y + ARCH_PILLAR_HEIGHT / 2;
    const inset = ARCH_INSET + ARCH_PILLAR_SIZE / 2;

    this.archPillarWest.position.set(cx - 0.5 + inset, pillarY, cz);
    this.archPillarEast.position.set(cx + 0.5 - inset, pillarY, cz);
    this.archLintel.position.set(cx, y + ARCH_PILLAR_HEIGHT + 0.1, cz);
    // Sign slab on the park-facing (south) side of the lintel.
    this.archSign.position.set(cx, y + ARCH_PILLAR_HEIGHT + 0.1, cz + 0.15);
  }

  /** One rotated kiosk group per stall, counter facing the service tile. */
  private buildStalls(map: ParkMapContract): void {
    this.stallGroup.clear();

    for (const stall of map.getStalls()) {
      const y = (map.getTileElevation(stall.pos.x, stall.pos.z) ?? 0) * ELEVATION_UNIT;
      const kiosk = new THREE.Group();
      kiosk.name = `parkProps.stall.${stall.id}`;
      // Authored facing north (−Z); BuildRotation turns clockwise from above.
      kiosk.rotation.y = -THREE.MathUtils.degToRad(stall.rotation);
      kiosk.position.set(stall.pos.x + 0.5, y, stall.pos.z + 0.5);

      const body = new THREE.Mesh(this.stallBodyGeometry, this.stallBodyMaterial);
      body.position.y = 0.25;

      const trim = new THREE.Mesh(this.stallTrimGeometry, this.stallTrimMaterial[stall.type]);
      trim.position.y = 0.4;

      const roofHeight = STALL_ROOF_HEIGHT[stall.type];
      const roof = new THREE.Mesh(
        this.stallRoofGeometry[stall.type],
        this.stallRoofMaterial[stall.type],
      );
      roof.position.y = 0.5 + roofHeight / 2;

      // Counter window on the service-tile (front, −Z) side.
      const counter = new THREE.Mesh(this.stallCounterGeometry, this.stallCounterMaterial);
      counter.position.set(0, 0.15, -(0.64 / 2 + 0.07));

      for (const mesh of [body, trim, roof, counter]) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      }
      kiosk.add(body, trim, roof, counter);
      this.stallGroup.add(kiosk);
    }
  }
}

/** Write an (x, y, z) triple into a flat position buffer; returns the next index. */
function writePos(array: Float32Array, index: number, x: number, y: number, z: number): number {
  array[index] = x;
  array[index + 1] = y;
  array[index + 2] = z;
  return index + 3;
}
