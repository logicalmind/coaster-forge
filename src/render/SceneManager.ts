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
 *   readonly canvas: HTMLCanvasElement
 *   camera: DioramaCamera
 *   update(dt: number): void   // revision sync + resize + draw
 *   pickTile(clientX, clientY): TileCoord | null
 *   dispose(): void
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
 *    ties, supports, ghost and 3-car train via `CoasterRenderer`.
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
 *    the water shimmer and the flat-ride idle sway / fountain jet pulse
 *    (cycle-driven rig motion still follows the simulation timers).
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
  TileCoord,
  WorldMap as WorldMapContract,
} from '../core/types.ts';
import { ELEVATION_UNIT, GRID_SIZE } from '../core/types.ts';
import { DioramaCamera } from './camera/DioramaCamera.ts';
import { CoasterRenderer } from './meshes/CoasterRenderer.ts';
import type { CoasterRenderView } from './meshes/CoasterRenderer.ts';
import { FlatRideRenderer } from './meshes/FlatRideRenderer.ts';
import { GuestRenderer } from './meshes/GuestRenderer.ts';
import { ParkPropsMesh } from './meshes/ParkPropsMesh.ts';
import { ParticleSystem } from './ParticleSystem.ts';
import type { SteamEmitter } from './ParticleSystem.ts';
import { RideBoothsMesh } from './meshes/RideBoothsMesh.ts';
import { SceneryRenderer } from './meshes/SceneryRenderer.ts';
import { StaffRenderer } from './meshes/StaffRenderer.ts';
import { TerrainMesh } from './meshes/TerrainMesh.ts';

/** Warm sky used for both the clear color and the exponential fog. */
const SKY_COLOR = 0xfde6c8;
const FOG_DENSITY = 0.007;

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
  private readonly particles: ParticleSystem | null;
  /** Cached `map.revision` used to re-seed steam emitters when stalls change. */
  private lastPropRevision = -1;
  /** `prefers-reduced-motion` snapshot taken at construction. */
  private readonly reducedMotion: boolean;
  private sun: THREE.DirectionalLight | null = null;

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
  );
  constructor(
    container: HTMLElement,
    map: WorldMapContract,
    guests?: GuestView,
    coasterView?: CoasterRenderView,
    operations?: RideParticleView,
    flatRides?: FlatRideView,
    staff?: ParkManagementView,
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
    this.scene.background = new THREE.Color(SKY_COLOR);
    this.scene.fog = new THREE.FogExp2(SKY_COLOR, FOG_DENSITY);

    this.addLights(map.width, map.height);

    this.terrain = new TerrainMesh(map);
    this.scene.add(this.terrain.group);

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
    this.camera = new DioramaCamera(GRID_SIZE, { aspect: width / height });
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
    if (this.particles && this.management) {
      this.particles.pollBreakdowns(this.management, dt);
    }
    if (this.particles) this.particles.step(dt);
    this.terrain.animate(dt, this.reducedMotion);
    this.camera.update(dt);
    this.renderer.render(this.scene, this.camera.perspective);
  }

  // ---------------------------------------------------------------------------
  // Picking
  // ---------------------------------------------------------------------------

  /**
   * Raycast client (CSS px) coordinates onto the terrain surface.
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
    const hits = this.raycaster.intersectObjects(
      [this.terrain.top, this.terrain.water],
      false,
    );
    const hit = hits[0];
    if (!hit) return null;
    return this.map.worldToTile(hit.point.x, hit.point.z);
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
    if (this.rideBooths) this.rideBooths.dispose();
    if (this.flatRideRenderer) this.flatRideRenderer.dispose();
    if (this.sceneryRenderer) this.sceneryRenderer.dispose();
    if (this.staffRenderer) this.staffRenderer.dispose();
    if (this.particles) this.particles.dispose();
    // Release the sun's 2048² shadow render target explicitly (Claude review
    // note): scene.clear() drops the light but not its GPU-side shadow map.
    if (this.sun) {
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
      this.sun = null;
    }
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

  /** Warm sunlight + hemisphere fill + shadow rig covering the whole map. */
  private addLights(mapWidth: number, mapHeight: number): void {
    const cx = mapWidth / 2;
    const cz = mapHeight / 2;

    const hemi = new THREE.HemisphereLight(0xfff1dc, 0x5a6b4a, 0.85);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xffdfae, 2.4);
    this.sun = sun;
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
