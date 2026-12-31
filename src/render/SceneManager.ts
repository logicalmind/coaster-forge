/**
 * SceneManager — entry point of the render lane (AGENTS.md §2 Lane 2).
 *
 * Public API contract shared with the app wiring (Lane 3):
 *   new SceneManager(container: HTMLElement, map: WorldMapContract)
 *   new SceneManager(container: HTMLElement, map: ParkMapContract, guests?: GuestView)
 *   new SceneManager(container, map, guests?, coasterView?: CoasterRenderView)
 *   new SceneManager(container, map, guests?, coasterView?, operations?: RideParticleView)
 *   new SceneManager(container, map, guests?, coasterView?, operations?, flatRides?: FlatRideView)
 *   new SceneManager(container, map, guests?, coasterView?, operations?, flatRides?, staff?: ParkManagementView)
 *   new SceneManager(container, map, guests?, coasterView?, operations?, flatRides?, staff?, theme?: ThemePaletteView)
 *   readonly canvas: HTMLCanvasElement
 *   camera: DioramaCamera
 *   update(dt: number): void   // revision sync + resize + draw
 *   setThemePalette(palette: ThemePalette): void  // M7 (idempotent)
 *   setPlacementPreview(view: PlacementPreviewView | null): void  // UX-2
 *     (null clears; ghost silhouette + footprint + access markers + ready/
 *     blocked state + staged booth + suggestion pins; never pickable)
 *   setInspectorSelection(target: InspectorSelectionTarget | null): void
 *     (null clears; in-world INSPECT highlight with its own violet +
 *     footprint-frame vocabulary: coaster = full selected circuit footprint
 *     frames + booth diamonds + start arrow + AABB corner brackets, flat =
 *     footprint frames + brackets, guest = ring/brackets glued to the LAST
 *     RENDERED guest pose (never a stale/invisible guest); static, fully
 *     pick-through, geometry never rebuilds per frame)
 *   pickTile(clientX, clientY): TileCoord | null
 *   pickGuest(clientX, clientY): number | null   // M10 (visible instances only)
 *   pickFlatRide(clientX, clientY): number | null // direct flat-ride model pick
 *     (canopy/wheel/tower/pad/booth huts; nearest VISIBLE ride wins —
 *     terrain/deck occlusion respected; tile picks unchanged)
 *   dispose(): void
 *  M8 camera surface (on `scene.camera`, locked `RidePovView` contract):
 *   camera.setRidePov(active: boolean): void  // Ride POV toggle (idempotent;
 *     refuses/drops when no coaster/train; exit fades to previous diorama)
 *   camera.povActive: boolean                 // locked read-only flag
 *   camera.getRidePovPose(): RidePovPose | null // locked read-only pose
 *   camera.focusRide(target: WorldPoint): void // world-space inspect focus
 *
 * Responsibilities:
 *  - WebGLRenderer with { antialias, preserveDrawingBuffer } (headless
 *    Playwright screenshots) and PCFSoftShadowMap soft shadows,
 *  - warm directional sun (2048² soft shadow map) + hemisphere fill + subtle
 *    exponential fog (docs/SPEC.md §2),
 *  - revision-driven terrain rebuilds, tile raycasting,
 *  - Milestone 2 props & guests: when the map structurally implements the
 *    `ParkMap` contract, procedurally built footpath curbs, the entrance
 *    archway and rotated kiosks are kept in sync with `revision`; when an
 *    optional read-only `GuestView` is supplied, its guests are drawn as an
 *    animated InstancedMesh each `update(dt)`.
 *  - Milestone 3 coaster: an optional read-only `CoasterRenderView` (builder
 *    chain + ghost preview + test-train snapshot) drives the spline rails,
 *    ties, supports, ghost and 3-car train via `CoasterRenderer`. The view
 *    OPTIONALLY exposes `getPlacementHint?: () => TrackPlacementHint | null`
 *    (builder `getNextPlacement()`, Lane 3 gating): when present, a
 *    persistent next-track GROUND target (terrain-conforming white tile
 *    outline + amber fill + white in-tile heading arrow, hover-free and
 *    motion-free, never pickable) follows the hint and clears when it is
 *    null. The view may also expose `getPlacementHintReady?: () => boolean`
 *    (default false) to switch the marker into its shape-encoded READY
 *    treatment (solid fill + centre diamond + inner corner wedges).
 *    Multi-coaster: the ACTIVE `coasterView` OPTIONALLY exposes
 *    `getAdditionalCoasterViews?: () => readonly CoasterRenderView[]` (Lane 3
 *    supplies it). Each returned stable read-only view (for every OTHER
 *    coaster unit, never the active primary) gets its OWN pooled
 *    `CoasterRenderer`/group keyed by view identity, so multiple coasters and
 *    their trains render + animate independently. Alternate views carry a
 *    null `getPreview()` and no blueprint/hint getters, so they draw only
 *    placed track + train (no preview/ghost/blueprint/marker). The primary
 *    renderer keeps rendering the active unit's preview/blueprint/hint and
 *    stays the POV camera source; an absent getter is byte-identical to
 *    single-coaster rendering. Render order is deterministic (primary first,
 *    then units in report order).
 *  - Milestone 4 ride operations: an optional read-only `RideParticleView`
 *    (open events + facility positions) drives the pooled confetti/steam
 *    `ParticleSystem` (open-event confetti + stall-roof vapour), the
 *    procedural entrance/exit booth meshes via `RideBoothsMesh`, and the
 *    TerrainMesh water shimmer. Guest rendering hides `'riding'` guests and
 *    spreads `'in-queue'`/`'boarding'` crowds (see `GuestRenderer`).
 *  - Milestone 5 flat rides & scenery: an optional read-only `FlatRideView`
 *    drives the animated `FlatRideRenderer` (ferris wheel / swing carousel /
 *    drop tower + entrance/exit booths); when the map structurally implements
 *    the `SceneryView` surface, `SceneryRenderer` keeps trees, fountains,
 *    benches and lamps in sync with `map.revision`.
 *  - Milestone 6 staff & breakdowns: an optional read-only
 *    `ParkManagementView` (implemented by StaffManager) drives the animated
 *    `StaffRenderer` (blue handymen with sweeping brooms, red mechanics with
 *    ratcheting wrenches), the subtle `ParkPropsMesh` litter decals, and the
 *    bounded dark-smoke/spark `ParticleSystem` bursts at every active
 *    `BreakdownStatus.position` (both failure kinds, both effects).
 *  - Accessibility: `prefers-reduced-motion: reduce` disables particle
 *    emission, guest bob/waddle animation, staff sweep/ratchet animation,
 *    the water shimmer, the flat-ride idle sway / fountain jet pulse and the
 *    M8 Ride POV shake / cross-fades (cycle-driven rig motion still follows
 *    the simulation timers).
 *  - Milestone 10 (T10.2): elevated path decks/railings/supports and the
 *    multi-tile terrain-brush cursor are drawn by `ParkPropsMesh` from the
 *    map's `ElevatedPathMap` surface; the OPTIONAL 9th constructor argument
 *    `terrainTools?: TerrainToolView` (locked T10.0 renderer view, after
 *    `theme`) drives the per-frame grounded brush highlight (no view → no
 *    cursor, exact M9 rendering; all old 1–8 argument constructions are
 *    unchanged). `pickTile` now raycasts elevated deck/ramp tops BEFORE the
 *    terrain so clicks on bridges resolve to the deck tile, and `pickGuest`
 *    resolves client coordinates to a VISIBLY rendered guest instance id.
 *    Guest rendering follows the locked elevated `Guest.position` verbatim.
 *
 * The renderer only READS WorldMap/ParkMap/GuestView state; input handling
 * lives in Lane 3.
 */

import * as THREE from 'three';
import type {
  FlatRideView,
  GuestView,
  ParkManagementView,
  ParkMap as ParkMapContract,
  RideParticleView,
  SceneryView,
  TerrainToolView,
  ThemePalette,
  ThemePaletteView,
  TileCoord,
  WorldMap as WorldMapContract,
} from '../core/types.ts';
import { ELEVATION_UNIT, GRID_SIZE, THEME_PALETTES } from '../core/types.ts';
import { DioramaCamera } from './camera/DioramaCamera.ts';
import { CoasterRenderer } from './meshes/CoasterRenderer.ts';
import type { CoasterRenderView } from './meshes/CoasterRenderer.ts';
import { FlatRideRenderer } from './meshes/FlatRideRenderer.ts';
import { GuestRenderer } from './meshes/GuestRenderer.ts';
import { InspectorSelectionMesh } from './meshes/InspectorSelectionMesh.ts';
import type { InspectorSelectionTarget } from './meshes/InspectorSelectionMesh.ts';
import { ParkPropsMesh } from './meshes/ParkPropsMesh.ts';
import { PlacementPreviewMesh } from './meshes/PlacementPreviewMesh.ts';
import type { PlacementPreviewView } from './meshes/PlacementPreviewMesh.ts';
import { ParticleSystem } from './ParticleSystem.ts';
import type { SteamEmitter } from './ParticleSystem.ts';
import { RideBoothsMesh } from './meshes/RideBoothsMesh.ts';
import { SceneryRenderer } from './meshes/SceneryRenderer.ts';
import { StaffRenderer } from './meshes/StaffRenderer.ts';
import { TerrainMesh } from './meshes/TerrainMesh.ts';

/** Fallback theme before any palette is applied (`temperate` = M1–M6 look). */
const DEFAULT_PALETTE: ThemePalette = 'temperate';

/**
 * Shared empty list for the multi-coaster getter's absent/failed path (no
 * per-frame allocation). Frozen so no pooled renderer can mutate it.
 */
const EMPTY_COASTER_VIEWS: readonly CoasterRenderView[] = Object.freeze([]);

// Locked UX-2 integration contract (docs/BUILDING_UX.md): Lane 3 imports the
// preview view type from this module; the shape lives with its renderer.
export type { PlacementPreviewView } from './meshes/PlacementPreviewMesh.ts';
// Inspector selection contract (renderer-local; Lane 3 pushes the inspected
// card's facts through `SceneManager.setInspectorSelection`).
export type { InspectorSelectionTarget } from './meshes/InspectorSelectionMesh.ts';

/**
 * Structural narrowing for the M2 `ParkMap` surface: the M1 `WorldMap` class
 * predates paths/stalls, so park props are only built when the passed map
 * actually exposes the ParkMap read-only accessors we consume.
 */
function asParkMap(map: WorldMapContract): ParkMapContract | null {
  const candidate = map as Partial<ParkMapContract>;
  return typeof candidate.getStalls === 'function' &&
    typeof candidate.getEntrance === 'function' &&
    typeof candidate.isWalkable === 'function'
    ? (map as ParkMapContract)
    : null;
}

/**
 * Structural narrowing for the M5 `SceneryView` surface (T5.1 maps expose
 * it): scenery meshes are only built when the passed map actually implements
 * the scenery read-only accessors this lane consumes.
 */
function asSceneryView(map: WorldMapContract): SceneryView | null {
  const candidate = map as Partial<SceneryView>;
  return typeof candidate.getScenery === 'function' &&
    typeof candidate.getSceneryAt === 'function' &&
    typeof candidate.getSceneryById === 'function'
    ? (map as unknown as SceneryView)
    : null;
}

/** OS-level "reduce motion" preference (guards non-DOM contexts). */
function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches === true
  );
}

/** World Y at the top of a stall kiosk's roof (steam emission height). */
const STALL_ROOF_Y = 0.95;

export class SceneManager {
  /** Drawing surface — already appended to the container element. */
  readonly canvas: HTMLCanvasElement;

  /** Damped isometric camera rig (pan / rotate / zoom owned by Lane 3 input). */
  readonly camera: DioramaCamera;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  /** Scratch vector for per-frame resize checks (avoids allocation in update). */
  private readonly sizeScratch = new THREE.Vector2();

  private readonly terrain: TerrainMesh;
  private readonly container: HTMLElement;
  /** Read-only handle on simulation state (never mutated by this lane). */
  private readonly map: WorldMapContract;
  /** Park-surface view of `map` (non-null iff it implements ParkMap). */
  private readonly parkMap: ParkMapContract | null;
  /** Read-only guest view supplied by Lane 3 (never mutated here). */
  private readonly guests: GuestView | null;

  private readonly props: ParkPropsMesh | null;
  private readonly guestRenderer: GuestRenderer | null;
  /** Read-only coaster view supplied by Lane 3 (never mutated here). */
  private readonly coasterView: CoasterRenderView | null;
  private readonly coasterRenderer: CoasterRenderer | null;
  /**
   * Multi-coaster pool: one INDEPENDENT `CoasterRenderer` per additional
   * coaster unit reported by the primary view's OPTIONAL
   * `getAdditionalCoasterViews()`. Keyed by the stable view-object IDENTITY
   * (never index) so a coaster keeps its meshes + train animation across
   * frames. The primary coaster (`this.coasterView` / `this.coasterRenderer`)
   * is NEVER a member, so the active builder preview/blueprint/hint stays
   * single-sourced and no view is rendered twice. The pool stays EMPTY
   * whenever the getter is absent → byte-identical single-coaster behaviour.
   */
  private readonly additionalCoasterRenderers = new Map<
    CoasterRenderView,
    CoasterRenderer
  >();
  /**
   * Monotonic counter handing out unique `'coaster.unit<N>'` scene-graph name
   * prefixes to pooled renderers (identity-keyed entries may be created/
   * disposed across the session; the counter never reuses a prefix).
   */
  private nextAdditionalCoasterPrefix = 0;
  /** Read-only ride-operations view supplied by Lane 3 (M4; never mutated). */
  private readonly operations: RideParticleView | null;
  private readonly rideBooths: RideBoothsMesh | null;
  /** Read-only flat-ride view supplied by Lane 3 (M5; never mutated). */
  private readonly flatRides: FlatRideView | null;
  private readonly flatRideRenderer: FlatRideRenderer | null;
  /**
   * Read-only M6 management view supplied by Lane 3 (staff/litter/breakdown
   * data; never mutated here). Structurally the concrete StaffManager.
   */
  private readonly management: ParkManagementView | null;
  private readonly staffRenderer: StaffRenderer | null;
  /** Scenery surface of `map` (non-null iff it implements SceneryView). */
  private readonly sceneryView: SceneryView | null;
  private readonly sceneryRenderer: SceneryRenderer | null;
  /**
   * Read-only M10 terrain-tool view supplied by Lane 3 as the OPTIONAL 9th
   * argument (brush size / path elevation / hover tile; never mutated here).
   * Drives `ParkPropsMesh.refreshSelection` each frame; null = no cursor.
   */
  private readonly terrainTools: TerrainToolView | null;
  private readonly particles: ParticleSystem | null;
  /**
   * UX-2 in-world build preview (Guided Ride Building). Lane 3 pushes the
   * candidate/staging/suggestion view through `setPlacementPreview`; the
   * mesh lazy-inits on first use and redraws only on signature changes.
   * Strictly additive: scenes that never call the setter never allocate it.
   */
  private placementPreview: PlacementPreviewView | null = null;
  private placementPreviewMesh: PlacementPreviewMesh | null = null;
  /**
   * In-world INSPECT selection highlight (renderer-local contract). Lane 3
   * pushes the open inspector card's facts through `setInspectorSelection`;
   * the mesh lazy-inits on first use. Distinct violet + footprint-frame
   * vocabulary from the cyan/white build previews; static, pick-through.
   */
  private inspectorSelection: InspectorSelectionTarget | null = null;
  private inspectorSelectionMesh: InspectorSelectionMesh | null = null;
  /** Cached `map.revision` used to re-seed steam emitters when stalls change. */
  private lastPropRevision = -1;
  /**
   * Read-only M7 theme source supplied by Lane 3 (the ScenarioManager);
   * polled every frame so scenario switches and save loads that restore the
   * scenario re-theme the scene even when Lane 3 skips an explicit
   * `setThemePalette` call. Never mutated here.
   */
  private readonly themeView: ThemePaletteView | null;
  /** Active palette driving sky/fog/sun/hemisphere + terrain tinting. */
  private themePalette: ThemePalette;
  private readonly sun: THREE.DirectionalLight;
  private readonly hemisphere: THREE.HemisphereLight;
  private readonly fog: THREE.FogExp2;
  private readonly skyColor = new THREE.Color();
  /** `prefers-reduced-motion` snapshot taken at construction. */
  private readonly reducedMotion: boolean;

  private disposed = false;

  /** M1 surface: terrain-only diorama over a plain WorldMap. */
  constructor(container: HTMLElement, map: WorldMapContract);
  /** M2 surface: park props over a ParkMap, optional animated guests. */
  constructor(
    container: HTMLElement,
    map: ParkMapContract,
    guests?: GuestView,
  );
  /** M3 surface: adds the optional coaster chain/ghost/train view. */
  constructor(
    container: HTMLElement,
    map: ParkMapContract,
    guests?: GuestView,
    coasterView?: CoasterRenderView,
  );
  /** M4 surface: adds the optional read-only ride-operations particle view. */
  constructor(
    container: HTMLElement,
    map: ParkMapContract,
    guests?: GuestView,
    coasterView?: CoasterRenderView,
    operations?: RideParticleView,
  );
  /** M5 surface: adds the optional read-only flat-ride view (scenery comes
   * from the map itself when it structurally implements `SceneryView`). */
  constructor(
    container: HTMLElement,
    map: ParkMapContract,
    guests?: GuestView,
    coasterView?: CoasterRenderView,
    operations?: RideParticleView,
    flatRides?: FlatRideView,
  );
  /** M6 surface: adds the optional read-only staff/litter/breakdown view. */
  constructor(
    container: HTMLElement,
    map: ParkMapContract,
    guests?: GuestView,
    coasterView?: CoasterRenderView,
    operations?: RideParticleView,
    flatRides?: FlatRideView,
    staff?: ParkManagementView,
    theme?: ThemePaletteView,
  );
  /** M10 surface: adds the optional read-only terrain-tool view (T10.2
   * brush cursor / path-elevation preview; absent = exact M9 rendering). */
  constructor(
    container: HTMLElement,
    map: ParkMapContract,
    guests?: GuestView,
    coasterView?: CoasterRenderView,
    operations?: RideParticleView,
    flatRides?: FlatRideView,
    staff?: ParkManagementView,
    theme?: ThemePaletteView,
    terrainTools?: TerrainToolView,
  );
  constructor(
    container: HTMLElement,
    map: WorldMapContract,
    guests?: GuestView,
    coasterView?: CoasterRenderView,
    operations?: RideParticleView,
    flatRides?: FlatRideView,
    staff?: ParkManagementView,
    theme?: ThemePaletteView,
    terrainTools?: TerrainToolView,
  ) {
    this.container = container;
    this.map = map;
    this.parkMap = asParkMap(map);
    this.guests = guests ?? null;
    this.coasterView = coasterView ?? null;
    this.operations = operations ?? null;
    this.flatRides = flatRides ?? null;
    this.management = staff ?? null;
    this.sceneryView = asSceneryView(map);
    this.themeView = theme ?? null;
    this.terrainTools = terrainTools ?? null;
    this.themePalette = theme?.themePalette ?? DEFAULT_PALETTE;
    this.reducedMotion = prefersReducedMotion();

    // REQUIRED by AGENTS.md §2 Lane 2: preserved drawing buffer for headless
    // WebGL pixel-variance tests.
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.canvas = this.renderer.domElement;
    this.canvas.style.display = 'block';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    container.appendChild(this.canvas);

    this.scene = new THREE.Scene();
    const initial = THEME_PALETTES[this.themePalette];
    this.scene.background = new THREE.Color(initial.sky);
    this.fog = new THREE.FogExp2(initial.sky, initial.fogDensity);
    this.scene.fog = this.fog;

    this.sun = new THREE.DirectionalLight();
    this.hemisphere = new THREE.HemisphereLight();
    this.addLights(map.width, map.height);

    this.terrain = new TerrainMesh(map, this.themePalette);
    this.scene.add(this.terrain.group);
    // Apply the active palette to sky/fog/lights (no-op-safe; keeps the
    // constructor single-sourced through applyThemePalette).
    this.applyThemePalette(this.themePalette);

    // Milestone 2 props & guests (optional; M1 maps/loops are unaffected).
    this.props = this.parkMap ? new ParkPropsMesh(this.parkMap) : null;
    if (this.props) this.scene.add(this.props.group);

    this.guestRenderer = this.guests
      ? new GuestRenderer(undefined, this.reducedMotion)
      : null;
    if (this.guestRenderer) this.scene.add(this.guestRenderer.group);

    // Milestone 3 coaster rails/ghost/train (optional; M1/M2 loops unaffected).
    this.coasterRenderer = this.coasterView ? new CoasterRenderer() : null;
    if (this.coasterRenderer) this.scene.add(this.coasterRenderer.group);

    // Milestone 4 ride booths + pooled particles (confetti/steam). Booths
    // need the operations view (facility positions); particles also run for
    // M2 stall steam alone, and stay out of M1-only scenes entirely.
    this.rideBooths = this.operations ? new RideBoothsMesh() : null;
    if (this.rideBooths) this.scene.add(this.rideBooths.group);

    // Milestone 5 animated flat rides + procedural scenery (optional; all
    // earlier milestone loops are unaffected).
    this.flatRideRenderer = this.flatRides
      ? new FlatRideRenderer(this.reducedMotion)
      : null;
    if (this.flatRideRenderer) this.scene.add(this.flatRideRenderer.group);

    this.sceneryRenderer = this.sceneryView
      ? new SceneryRenderer(this.reducedMotion)
      : null;
    if (this.sceneryRenderer) this.scene.add(this.sceneryRenderer.group);

    // Milestone 6 staff figures (optional; earlier milestone loops unaffected).
    this.staffRenderer = this.management
      ? new StaffRenderer(undefined, this.reducedMotion)
      : null;
    if (this.staffRenderer) this.scene.add(this.staffRenderer.group);

    this.particles =
      this.operations || this.parkMap || this.management
        ? new ParticleSystem({ reducedMotion: this.reducedMotion })
        : null;
    if (this.particles) {
      this.scene.add(this.particles.group);
      this.syncSteamEmitters();
    }

    const { width, height } = this.size();
    this.camera = new DioramaCamera(GRID_SIZE, {
      aspect: width / height,
      reducedMotion: this.reducedMotion,
    });
    // M8 Ride POV: the camera follows the lead car by READING the same
    // read-only coaster/train view (never mutates it). Absent in M1/M2 scenes.
    if (this.coasterView) this.camera.setRidePovSource(this.coasterView);
    this.renderer.setSize(width, height, false);
    this.camera.resize(width, height);
  }

  // ---------------------------------------------------------------------------
  // Frame loop
  // ---------------------------------------------------------------------------

  /**
   * Synchronize terrain/props/booths/coaster with the latest `map.revision`,
   * poll open-event confetti, advance particles/guests/water-shimmer and the
   * camera, then draw one frame. The app layer calls this once per animation
   * frame.
   */
  update(dt: number): void {
    if (this.disposed) return;
    const { width, height } = this.size();
    const drawing = this.renderer.getSize(this.sizeScratch);
    if (drawing.x !== width || drawing.y !== height) {
      this.renderer.setSize(width, height, false);
      this.camera.resize(width, height);
    }
    this.terrain.refresh(this.map);
    // M7: keep the scene re-themed when the scenario view changes palette
    // (scenario switch, save-load restore) without waiting for an explicit
    // Lane 3 call. Cheap string compare against a live read-only getter.
    if (this.themeView && this.themeView.themePalette !== this.themePalette) {
      this.setThemePalette(this.themeView.themePalette);
    }
    if (this.props && this.parkMap) this.props.refresh(this.parkMap);
    // Stall roster follows map revisions (placements bump `revision`).
    if (this.particles && this.parkMap && this.map.revision !== this.lastPropRevision) {
      this.lastPropRevision = this.map.revision;
      this.syncSteamEmitters();
    }
    if (this.operations) {
      // Read-only M4 views: confetti open-event poll + booth composition.
      if (this.particles) this.particles.pollOpenEvents(this.operations);
      if (this.rideBooths) this.rideBooths.refresh(this.operations);
    }
    if (this.guestRenderer && this.guests) this.guestRenderer.refresh(this.guests, dt);
    if (this.coasterRenderer && this.coasterView) {
      this.coasterRenderer.refresh(this.coasterView, this.map, dt);
    }
    // Multi-coaster: keep one independent renderer per additional coaster
    // unit the primary view exposes (no-op when `getAdditionalCoasterViews`
    // is absent → identical to single-coaster rendering).
    this.syncAdditionalCoasters(dt);
    if (this.flatRideRenderer && this.flatRides) {
      this.flatRideRenderer.refresh(this.flatRides, dt);
    }
    if (this.sceneryRenderer && this.sceneryView) {
      this.sceneryRenderer.refresh(this.sceneryView, this.map, dt);
    }
    // M6: staff figures, subtle litter decals and bounded breakdown smoke/
    // sparks (all strictly read off the shared ParkManagementView).
    if (this.staffRenderer && this.management) {
      this.staffRenderer.refresh(this.management, dt);
    }
    if (this.props && this.parkMap && this.management) {
      this.props.refreshLitter(this.parkMap, this.management);
    }
    // M10: grounded multi-tile brush cursor / path-elevation ghost (only
    // when Lane 3 wired the optional TerrainToolView; strictly read-only).
    if (this.props && this.parkMap && this.terrainTools) {
      this.props.refreshSelection(this.parkMap, this.terrainTools);
    }
    if (this.particles && this.management) {
      this.particles.pollBreakdowns(this.management, dt);
    }
    if (this.particles) this.particles.step(dt);
    // UX-2: keep the placement ghost in sync (signature-deduped; only ever
    // rebuilds when the pushed view or map.revision actually changed).
    if (this.placementPreviewMesh) {
      this.placementPreviewMesh.refresh(this.placementPreview, this.map);
    }
    // Inspector selection highlight: ride footprints are signature-deduped
    // (static geometry); the guest ring only TRANSLATES to the guest's last
    // RENDERED pose, and hides itself when that guest is not drawn (riding /
    // removed), so a stale or invisible guest is never highlighted.
    if (this.inspectorSelectionMesh) {
      const target = this.inspectorSelection;
      const guestPose =
        target && target.kind === 'guest' && this.guestRenderer
          ? this.guestRenderer.getRenderedPose(target.guestId)
          : null;
      this.inspectorSelectionMesh.refresh(target, this.map, guestPose);
    }
    this.terrain.animate(dt, this.reducedMotion);
    this.camera.update(dt);
    this.renderer.render(this.scene, this.camera.perspective);
  }

  // ---------------------------------------------------------------------------
  // Picking
  // ---------------------------------------------------------------------------

  /**
   * Raycast client (CSS px) coordinates onto the diorama. M10: elevated
   * path DECKS and ramp aprons are raycast alongside the terrain/water so a
   * click on top of a bridge resolves to the deck's tile (nearest hit wins)
   * instead of raycasting through to the ground below.
   * @returns the tile under the pointer, or null when off-map / not on terrain.
   */
  pickTile(clientX: number, clientY: number): TileCoord | null {
    if (this.disposed) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    this.pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointerNdc, this.camera.perspective);
    const targets: THREE.Object3D[] = [
      ...(this.props ? this.props.getPickableMeshes() : []),
      this.terrain.top,
      this.terrain.water,
    ];
    const hits = this.raycaster.intersectObjects(targets, false);
    const hit = hits[0];
    if (!hit) return null;
    if (this.props) {
      const deckTile = this.props.pickDeckTile(hit);
      if (deckTile) return deckTile;
    }
    return this.map.worldToTile(hit.point.x, hit.point.z);
  }

  /**
   * M10 (T10.2) guest drill-down picking: raycast client (CSS px)
   * coordinates against the VISIBLY rendered guest instances (this frame's
   * compaction-packed bodies/heads; hidden 'riding' guests are never
   * pickable). The nearest guest instance ALONG the ray wins; terrain/deck
   * occlusion is intentionally NOT tested, so a partially hidden guest stays
   * clickable (matches Guest Inspector UX intent).
   * @returns the clicked guest's id, or null when nothing was hit (or no
   *   guest view was wired into this scene).
   */
  pickGuest(clientX: number, clientY: number): number | null {
    if (this.disposed || !this.guestRenderer || !this.guests) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    this.pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointerNdc, this.camera.perspective);
    return this.guestRenderer.pickGuest(this.raycaster);
  }

  /**
   * Direct flat-ride MODEL picking for the Inspect flow at overview scale:
   * raycasts client (CSS px) coordinates against the rendered flat-ride
   * geometry itself — canopy, wheel/tower, base pad and the entrance/exit
   * huts — instead of requiring a tile-level hit. The nearest ride ALONG the
   * ray wins when rigs overlap on screen, and terrain/water/elevated-deck
   * geometry is raycast in the same pass so a ride hidden behind a hill or a
   * bridge deck is NOT picked (what you see is what you click). Completely
   * separate from `pickTile`: construction/tile picks are unchanged, and the
   * simulation is only READ (rig ids are validated against the live
   * `FlatRideView` in case a removal landed after the last render frame).
   * @returns the clicked flat ride's id, or null when the pointer is not on
   *   a visible ride part (or no flat-ride view is wired into this scene).
   */
  pickFlatRide(clientX: number, clientY: number): number | null {
    if (this.disposed || !this.flatRideRenderer || !this.flatRides) return null;
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    this.pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointerNdc, this.camera.perspective);
    // Occluders: continuous terrain surface, water sheet, elevated decks /
    // ramp aprons (same surfaces `pickTile` resolves against).
    const occluders: THREE.Object3D[] = [this.terrain.top, this.terrain.water];
    if (this.props) {
      for (const mesh of this.props.getPickableMeshes()) occluders.push(mesh);
    }
    const rideId = this.flatRideRenderer.pickFlatRide(this.raycaster, occluders);
    if (rideId === null) return null;
    // Guard against a stale rig (ride cleared since the last rendered frame):
    // only live entities from the read-only view are reportable.
    return this.flatRides.getFlatRide(rideId) ? rideId : null;
  }

  // ---------------------------------------------------------------------------
  // Theme palette (M7)
  // ---------------------------------------------------------------------------

  /**
   * Switch the render theme (locked T7.2 contract). Idempotent — no-op when
   * unchanged. Retints sky/fog/sun/hemisphere lights and the terrain
   * (vertex colors + water/earth materials) from the locked
   * `THEME_PALETTES` table WITHOUT requiring a `map.revision` change, so
   * scenario switches and save loads refresh visuals immediately. Reads
   * `src/core/` state only.
   */
  setThemePalette(palette: ThemePalette): void {
    if (palette === this.themePalette) return;
    this.themePalette = palette;
    this.terrain.setThemePalette(palette);
    this.applyThemePalette(palette);
  }

  /** Push the palette row onto scene background, fog and both lights. */
  private applyThemePalette(palette: ThemePalette): void {
    const theme = THEME_PALETTES[palette];
    this.skyColor.set(theme.sky);
    (this.scene.background as THREE.Color).copy(this.skyColor);
    this.fog.color.copy(this.skyColor);
    this.fog.density = theme.fogDensity;
    this.sun.color.set(theme.sun);
    this.sun.intensity = theme.sunIntensity;
    this.hemisphere.color.set(theme.hemisphereSky);
    this.hemisphere.groundColor.set(theme.hemisphereGround);
    this.hemisphere.intensity = theme.hemisphereIntensity;
  }

  // ---------------------------------------------------------------------------
  // Placement preview (UX-2, Guided Ride Building)
  // ---------------------------------------------------------------------------

  /**
   * Show (or clear with `null`) the in-world build preview: translucent
   * candidate silhouette, full footprint with ready/blocked outline (solid +
   * ✓ vs hatched + ✗ with a pointer at the actual blocked tile), separate
   * entrance/exit access markers, the staged first entrance booth, and legal
   * spot suggestion pins. Idempotent — the mesh only rebuilds when a cheap
   * signature over the view and `map.revision` changes, never per frame, and
   * the whole preview raycasts as empty so it never blocks `pickTile`.
   * Reads core state only; all facts come from the pushed `PlacementCheck`.
   */
  setPlacementPreview(view: PlacementPreviewView | null): void {
    if (this.disposed) return;
    this.placementPreview = view;
    if (!this.placementPreviewMesh) {
      this.placementPreviewMesh = new PlacementPreviewMesh();
      this.scene.add(this.placementPreviewMesh.group);
    }
    // Immediate refresh so the preview updates even between rendered frames
    // (signature-deduped; the update() call keeps it glued to map edits).
    this.placementPreviewMesh.refresh(this.placementPreview, this.map);
  }

  // ---------------------------------------------------------------------------
  // Inspector selection highlight
  // ---------------------------------------------------------------------------

  /**
   * Show (or clear with `null`) the in-world INSPECT selection highlight for
   * the currently-open inspector card. Renderer-local contract (see
   * `InspectorSelectionMesh`): coaster targets name the FULL selected
   * circuit (nodes deduplicated to a ground footprint + optional booth tiles
   * + a white START arrow + macro AABB brackets, so two inspected coasters
   * are always distinguishable and never globally highlight all rides);
   * flat targets name the ride footprint; guest targets name a guest id and
   * the ring follows that guest's LAST RENDERED pose (hidden whenever the
   * guest is not drawn — no stale/invisible highlight). Idempotent — the
   * ride geometry rebuilds only on a cheap signature change, the guest part
   * is position-only, nothing animates, and the whole group raycasts as
   * empty (pick-through). Reads core state only.
   */
  setInspectorSelection(target: InspectorSelectionTarget | null): void {
    if (this.disposed || target === this.inspectorSelection) return;
    this.inspectorSelection = target;
    if (!this.inspectorSelectionMesh) {
      this.inspectorSelectionMesh = new InspectorSelectionMesh();
      this.scene.add(this.inspectorSelectionMesh.group);
    }
    // Immediate refresh so the highlight appears even between rendered
    // frames (signature-deduped; the update() call keeps it glued to the
    // guest's rendered pose and to map edits).
    const guestPose =
      target && target.kind === 'guest' && this.guestRenderer
        ? this.guestRenderer.getRenderedPose(target.guestId)
        : null;
    this.inspectorSelectionMesh.refresh(target, this.map, guestPose);
  }

  // ---------------------------------------------------------------------------
  // Teardown
  // ---------------------------------------------------------------------------

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.terrain.dispose();
    if (this.props) this.props.dispose();
    if (this.guestRenderer) this.guestRenderer.dispose();
    if (this.coasterRenderer) this.coasterRenderer.dispose();
    // Multi-coaster pool: release every additional unit's renderer + group
    // (primary disposed above; scene.clear() drops the groups themselves).
    this.disposeAdditionalCoasters();
    if (this.rideBooths) this.rideBooths.dispose();
    if (this.flatRideRenderer) this.flatRideRenderer.dispose();
    if (this.sceneryRenderer) this.sceneryRenderer.dispose();
    if (this.staffRenderer) this.staffRenderer.dispose();
    if (this.particles) this.particles.dispose();
    if (this.placementPreviewMesh) this.placementPreviewMesh.dispose();
    if (this.inspectorSelectionMesh) this.inspectorSelectionMesh.dispose();
    // Release the sun's 2048² shadow render target explicitly (Claude review
    // note): scene.clear() drops the light but not its GPU-side shadow map.
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
    this.scene.clear();
    this.renderer.dispose();
    if (this.canvas.parentElement === this.container) {
      this.container.removeChild(this.canvas);
    }
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private size(): { width: number; height: number } {
    const width =
      this.container.clientWidth || this.canvas.clientWidth || 512;
    const height =
      this.container.clientHeight || this.canvas.clientHeight || 512;
    return { width, height };
  }

  /**
   * Rebuild the stall-roof steam emitter roster from the read-only ParkMap
   * stall list (called at construction and whenever `map.revision` changes).
   */
  private syncSteamEmitters(): void {
    if (!this.particles || !this.parkMap) return;
    const emitters: SteamEmitter[] = [];
    for (const stall of this.parkMap.getStalls()) {
      const y =
        (this.parkMap.getTileElevation(stall.pos.x, stall.pos.z) ?? 0) *
          ELEVATION_UNIT + STALL_ROOF_Y;
      emitters.push({
        origin: { x: stall.pos.x + 0.5, y, z: stall.pos.z + 0.5 },
        kind: stall.type,
      });
    }
    this.particles.setSteamEmitters(emitters);
  }

  /**
   * Multi-coaster pool sync (T-lane-2). Reads the ACTIVE primary view's
   * OPTIONAL `getAdditionalCoasterViews()` and keeps one INDEPENDENT
   * `CoasterRenderer` alive per additional coaster view, keyed by the stable
   * view-object IDENTITY (never index) so each unit retains its own
   * track/ghost/train/blueprint group and GPU resources across frames.
   *
   * Guarantees:
   *  - the primary `coasterView`/`coasterRenderer` are untouched (still the
   *    sole source of the active builder's preview/blueprint/hint, and the
   *    POV camera source); any returned view that IS the primary object (or
   *    a duplicate already rendered this frame) is skipped — no double-render;
   *  - a missing getter, a thrown call, or a non-array return is treated as
   *    EMPTY, so behaviour is byte-identical to single-coaster rendering;
   *  - new views get a freshly-constructed renderer added to the scene root
   *    with a unique `'coaster.unit<N>'` name namespace; departed views have
   *    their group detached and the renderer `dispose()`d (resources freed);
   *  - a deterministic render order is enforced via ascending
   *    `group.renderOrder` following the view order Lane 3 reports (the
   *    primary holds the default order `0`, additional units `1..N`).
   *
   * Alternate views are plain placed-track views (null `getPreview()`, no
   * blueprint getter, no placement hint); `CoasterRenderer.refresh` already
   * narrows those optional getters at runtime and hides the ghost/blueprint/
   * marker for them, so no preview/ghost/hint is ever drawn for a non-active
   * unit.
   */
  private syncAdditionalCoasters(dt: number): void {
    const primary = this.coasterView;
    if (!primary || typeof primary.getAdditionalCoasterViews !== 'function') {
      // No getter wired: tear the pool down if one previously existed, then
      // leave rendering exactly as the single-coaster path.
      if (this.additionalCoasterRenderers.size > 0) this.disposeAdditionalCoasters();
      return;
    }

    let views: readonly CoasterRenderView[];
    try {
      const result = primary.getAdditionalCoasterViews();
      views = Array.isArray(result) ? result : EMPTY_COASTER_VIEWS;
    } catch {
      // A faulty supplier must never crash the frame loop.
      views = EMPTY_COASTER_VIEWS;
    }

    // Deterministic iteration: de-dupe by identity in report order, dropping
    // any entry that is the active primary object (already rendered).
    const wanted: CoasterRenderView[] = [];
    const seen = new Set<CoasterRenderView>();
    for (const view of views) {
      if (!view || typeof view !== 'object') continue;
      if (view === primary) continue;
      if (seen.has(view)) continue;
      seen.add(view);
      wanted.push(view);
    }

    // Retire pooled renderers whose view is gone this frame.
    for (const [view, renderer] of this.additionalCoasterRenderers) {
      if (seen.has(view)) continue;
      this.scene.remove(renderer.group);
      renderer.dispose();
      this.additionalCoasterRenderers.delete(view);
    }

    // Create-then-refresh in report order so render order + names are stable.
    for (let i = 0; i < wanted.length; i++) {
      const view = wanted[i];
      let renderer = this.additionalCoasterRenderers.get(view);
      if (!renderer) {
        renderer = new CoasterRenderer(`coaster.unit${this.nextAdditionalCoasterPrefix++}`);
        this.scene.add(renderer.group);
        this.additionalCoasterRenderers.set(view, renderer);
      }
      // Primary keeps order 0; additional units get 1..N for determinism.
      renderer.group.renderOrder = i + 1;
      renderer.refresh(view, this.map, dt);
    }
  }

  /** Detach + dispose every pooled additional-coaster renderer. */
  private disposeAdditionalCoasters(): void {
    for (const renderer of this.additionalCoasterRenderers.values()) {
      this.scene.remove(renderer.group);
      renderer.dispose();
    }
    this.additionalCoasterRenderers.clear();
  }

  /** Warm sunlight + hemisphere fill + shadow rig covering the whole map.
   * Light colors/intensities are (re)applied by `applyThemePalette`. */
  private addLights(mapWidth: number, mapHeight: number): void {
    const cx = mapWidth / 2;
    const cz = mapHeight / 2;

    const hemi = this.hemisphere;
    this.scene.add(hemi);

    const sun = this.sun;
    sun.position.set(cx + mapWidth * 0.55, mapHeight * 1.15, cz - mapHeight * 0.35);
    sun.target.position.set(cx, 0, cz);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = mapWidth * 4;
    // Shadow ortho frustum lives in LIGHT space, centered on the light→target
    // axis; do NOT offset bounds by the map center (cx/cz are world-space only).
    const pad = mapWidth * 0.85;
    sun.shadow.camera.left = -pad;
    sun.shadow.camera.right = pad;
    sun.shadow.camera.top = pad;
    sun.shadow.camera.bottom = -pad;
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.02;
    this.scene.add(sun);
    this.scene.add(sun.target);
  }
}
