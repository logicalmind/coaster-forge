/**
 * SceneManager — entry point of the render lane (AGENTS.md §2 Lane 2).
 *
 * Public API contract shared with the app wiring (Lane 3):
 *   new SceneManager(container: HTMLElement, map: WorldMapContract)
 *   new SceneManager(container: HTMLElement, map: ParkMapContract, guests?: GuestView)
 *   new SceneManager(container, map, guests?, coasterView?: CoasterRenderView)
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
 *
 * The renderer only READS WorldMap/ParkMap/GuestView state; input handling
 * lives in Lane 3.
 */

import * as THREE from 'three';
import type {
  GuestView,
  ParkMap as ParkMapContract,
  TileCoord,
  WorldMap as WorldMapContract,
} from '../core/types.ts';
import { GRID_SIZE } from '../core/types.ts';
import { DioramaCamera } from './camera/DioramaCamera.ts';
import { CoasterRenderer } from './meshes/CoasterRenderer.ts';
import type { CoasterRenderView } from './meshes/CoasterRenderer.ts';
import { GuestRenderer } from './meshes/GuestRenderer.ts';
import { ParkPropsMesh } from './meshes/ParkPropsMesh.ts';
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
  constructor(
    container: HTMLElement,
    map: WorldMapContract,
    guests?: GuestView,
    coasterView?: CoasterRenderView,
  ) {
    this.container = container;
    this.map = map;
    this.parkMap = asParkMap(map);
    this.guests = guests ?? null;
    this.coasterView = coasterView ?? null;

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

    this.guestRenderer = this.guests ? new GuestRenderer() : null;
    if (this.guestRenderer) this.scene.add(this.guestRenderer.group);

    // Milestone 3 coaster rails/ghost/train (optional; M1/M2 loops unaffected).
    this.coasterRenderer = this.coasterView ? new CoasterRenderer() : null;
    if (this.coasterRenderer) this.scene.add(this.coasterRenderer.group);

    const { width, height } = this.size();
    this.camera = new DioramaCamera(GRID_SIZE, { aspect: width / height });
    this.renderer.setSize(width, height, false);
    this.camera.resize(width, height);
  }

  // ---------------------------------------------------------------------------
  // Frame loop
  // ---------------------------------------------------------------------------

  /**
   * Synchronize terrain/props/coaster with the latest `map.revision`, update
   * guest instances and the spline train, keep the canvas sized to its
   * container, damp the camera, then draw one frame. The app layer calls this
   * once per animation frame.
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
    if (this.guestRenderer && this.guests) this.guestRenderer.refresh(this.guests, dt);
    if (this.coasterRenderer && this.coasterView) {
      this.coasterRenderer.refresh(this.coasterView, this.map, dt);
    }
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
