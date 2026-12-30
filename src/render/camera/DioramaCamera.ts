/**
 * DioramaCamera — isometric-style camera rig for the 32×32 diorama
 * (docs/SPEC.md §2, AGENTS.md Lane 2).
 *
 * Owns a THREE.PerspectiveCamera (FOV 35) orbiting a ground target point with:
 *  - damped screen-relative pan  (`pan(horizontal, vertical)` in world units,
 *    positive = right / down on screen),
 *  - damped quarter-turn rotation (`rotate(-1 | 1)`, 90° steps),
 *  - damped scroll-wheel zoom     (`zoom(wheelDelta)`).
 *
 * The app layer (Lane 3) routes input; this class only integrates the
 * *desired* state toward its *current* state inside `update(dt)`.
 * It never mutates simulation state.
 */

import * as THREE from 'three';

/** Fixed pitch (radians above the horizon) of the isometric-style rig. */
const PITCH = THREE.MathUtils.degToRad(38);

/** Damping rates (higher = snappier). */
const PAN_RATE = 9;
const YAW_RATE = 8;
const ZOOM_RATE = 7;

const QUARTER_TURN = Math.PI / 2;

export interface DioramaCameraOptions {
  /** Initial aspect ratio (width / height). Defaults to 1 until `resize()`. */
  aspect?: number;
}

export class DioramaCamera {
  /** The underlying Three.js camera (for raycasting / rendering). */
  readonly perspective: THREE.PerspectiveCamera;

  /** World extent of the square map (32 for a 32×32 grid). */
  private readonly extent: number;

  /** Orbit centre on the ground plane. */
  private readonly target = new THREE.Vector3();
  private readonly desiredTarget = new THREE.Vector3();

  private yaw = 0;
  private desiredYaw = 0;

  private distance: number;
  private desiredDistance: number;

  private readonly minDistance: number;
  private readonly maxDistance: number;

  /** Scratch vectors (avoid per-frame allocation). */
  private readonly vRight = new THREE.Vector3();
  private readonly vDown = new THREE.Vector3();
  private readonly vOffset = new THREE.Vector3();

  constructor(mapExtent: number, options: DioramaCameraOptions = {}) {
    this.extent = mapExtent;

    this.target.set(mapExtent / 2, 0, mapExtent / 2);
    this.desiredTarget.copy(this.target);

    this.distance = mapExtent * 1.5;
    this.desiredDistance = this.distance;
    this.minDistance = Math.max(6, mapExtent * 0.3);
    this.maxDistance = mapExtent * 2.75;

    this.perspective = new THREE.PerspectiveCamera(
      35,
      options.aspect ?? 1,
      0.1,
      mapExtent * 12,
    );
    this.applyPose();
  }

  // ---------------------------------------------------------------------------
  // Input API (called by the app layer)
  // ---------------------------------------------------------------------------

  /**
   * Damped screen-relative pan in WORLD UNITS.
   * Positive `horizontal` moves the view right; positive `vertical` moves it
   * down the screen (toward the camera along the ground). Negative `vertical`
   * (e.g. the W key) pans *forward* — away from the camera into the scene —
   * and positive `vertical` (S) pans back toward the viewer.
   */
  pan(horizontal: number, vertical: number): void {
    if (horizontal === 0 && vertical === 0) return;
    // Screen-right and screen-down projected onto the ground plane, derived
    // from the current yaw basis so panning stays screen-aligned. The camera
    // sits at target + (sin yaw, ·, cos yaw) * d (see applyPose), so the
    // screen-down ground direction points back toward the camera at
    // (sin yaw, 0, cos yaw).
    this.vRight.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this.vDown.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.desiredTarget.addScaledVector(this.vRight, horizontal);
    this.desiredTarget.addScaledVector(this.vDown, vertical);
    const pad = this.extent * 0.15;
    this.desiredTarget.x = THREE.MathUtils.clamp(
      this.desiredTarget.x,
      -pad,
      this.extent + pad,
    );
    this.desiredTarget.z = THREE.MathUtils.clamp(
      this.desiredTarget.z,
      -pad,
      this.extent + pad,
    );
  }

  /** Queue a 90° orbit around the current target. +1 = clockwise from above. */
  rotate(direction: -1 | 1): void {
    this.desiredYaw -= direction * QUARTER_TURN;
  }

  /** Scroll-wheel zoom: positive delta (scroll down) dollies out. */
  zoom(delta: number): void {
    if (delta === 0) return;
    this.desiredDistance = THREE.MathUtils.clamp(
      this.desiredDistance * Math.exp(delta * 0.0012),
      this.minDistance,
      this.maxDistance,
    );
  }

  /** Keep the projection in sync with canvas size. */
  resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    this.perspective.aspect = width / height;
    this.perspective.updateProjectionMatrix();
  }

  // ---------------------------------------------------------------------------
  // Per-frame integration
  // ---------------------------------------------------------------------------

  /** Ease desired state toward current state and re-pose the camera. */
  update(dt: number): void {
    const step = Math.min(Math.max(dt, 0), 0.1);

    const panAlpha = 1 - Math.exp(-PAN_RATE * step);
    this.target.lerp(this.desiredTarget, panAlpha);

    const yawAlpha = 1 - Math.exp(-YAW_RATE * step);
    this.yaw += (this.desiredYaw - this.yaw) * yawAlpha;
    if (Math.abs(this.desiredYaw - this.yaw) < 0.0005) this.yaw = this.desiredYaw;

    const zoomAlpha = 1 - Math.exp(-ZOOM_RATE * step);
    this.distance += (this.desiredDistance - this.distance) * zoomAlpha;

    this.applyPose();
  }

  private applyPose(): void {
    const cosPitch = Math.cos(PITCH);
    this.vOffset.set(
      Math.sin(this.yaw) * cosPitch,
      Math.sin(PITCH),
      Math.cos(this.yaw) * cosPitch,
    );
    this.vOffset.multiplyScalar(this.distance);
    this.perspective.position.copy(this.target).add(this.vOffset);
    this.perspective.up.set(0, 1, 0);
    this.perspective.lookAt(this.target);
  }
}
