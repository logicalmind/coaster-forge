/**
 * DioramaCamera — isometric-style camera rig for the 32×32 diorama
 * (docs/SPEC.md §2, AGENTS.md Lane 2) + Milestone 8 Ride POV (T8.2).
 *
 * Owns a THREE.PerspectiveCamera (FOV 35) orbiting a ground target point with:
 *  - damped screen-relative pan  (`pan(horizontal, vertical)` in world units,
 *    positive = right / down on screen),
 *  - damped quarter-turn rotation (`rotate(-1 | 1)`, 90° steps),
 *  - damped scroll-wheel zoom     (`zoom(delta, deltaMode?, pinch?)` —
 *    T10.2 normalizes wheel pixel/line/page `deltaMode` values and trackpad
 *    ctrl+wheel pinch gestures into one damped dolly; the single-argument
 *    `zoom(delta)` call keeps its exact M1–M9 pixel-delta behaviour),
 *  - M8 inspect focus             (`focusRide(target)`, smooth damped focus).
 *
 * Milestone 8 Ride POV (locked `RidePovView` contract, src/core/types.ts T8.0):
 *  - `setRidePovSource(view)` wires the renderer-local read-only
 *    `CoasterView` (closed coaster + live train snapshot) supplied by
 *    `SceneManager`; the pose is re-derived every frame from
 *    `coaster.path.sampleAtDistance(train.distance)` using the locked
 *    bank/loop-aware sample frame (`right`/`up`, with the M3 tangent frame as
 *    fallback), plus a renderer-local forward/up eye offset. Core state is
 *    never mutated.
 *  - `setRidePov(active)` is idempotent; activation is refused while no
 *    coaster/train is available, and a train/coaster that disappears mid-ride
 *    gracefully drops POV. Entry AND exit cross-fade (position + orientation)
 *    back to the *previous* diorama pose, whose damped rig state is frozen
 *    while POV owns the camera (pan/rotate/zoom are ignored during POV).
 *  - A gentle, speed-scaled, hard-capped shake is added while riding, and
 *    `prefers-reduced-motion: reduce` disables the shake and cross-fades
 *    instantly.
 *
 * The app layer (Lane 3) routes input; this class only integrates the
 * *desired* state toward its *current* state inside `update(dt)`.
 * It never mutates simulation state.
 */

import * as THREE from 'three';
import type {
  CoasterView,
  RidePovPose,
  RidePovView,
  WorldPoint,
} from '../../core/types.ts';

/** Fixed pitch (radians above the horizon) of the isometric-style rig. */
const PITCH = THREE.MathUtils.degToRad(38);

/** Damping rates (higher = snappier). */
const PAN_RATE = 9;
const YAW_RATE = 8;
const ZOOM_RATE = 7;

const QUARTER_TURN = Math.PI / 2;

// --- M8 Ride POV tuning (renderer-local, docs/TASKS_EXPANSION T8.2) ----------

/** Eye offset ahead of the lead-car centreline sample, world units. */
const POV_EYE_FORWARD = 0.18;
/** Eye offset above the lead-car centreline sample (rider head height). */
const POV_EYE_UP = 0.3;
/** Cross-fade rate between diorama and POV poses (≈0.8 s full transition). */
const POV_BLEND_RATE = 2.6;
/** Shake amplitude per m/s of train speed (world units per m/s). */
const POV_SHAKE_PER_SPEED = 0.0016;
/** Hard ceiling on POV shake amplitude (world units) — always gentle. */
const POV_SHAKE_MAX = 0.022;

/** `focusRide` distance multiplier (gentle push-in on inspect focus). */
const FOCUS_ZOOM_FACTOR = 0.85;

// --- M10 T10.2 zoom normalization (renderer-local, no contract change) ------

/** Exponential dolly factor per pixel-equivalent of wheel delta (M1–M9 default). */
const WHEEL_ZOOM_FACTOR = 0.0012;
/** Exponential dolly factor per ctrl-wheel pixel for trackpad PINCH gestures
 * (browsers encode pinch scale as `2^(-deltaY * 0.01)`; this matches that feel). */
const PINCH_ZOOM_FACTOR = 0.01;
/** Pixel value of one `WheelEvent.deltaMode === 1` (LINE) unit. */
const WHEEL_LINE_PX = 40;
/** Pixel value of one `WheelEvent.deltaMode === 2` (PAGE) unit. */
const WHEEL_PAGE_PX = 800;
/** Hard ceiling on one event's pixel-equivalent (tame huge discrete jumps; the
 * final distance clamp already bounded the outcome, this only smooths it). */
const WHEEL_MAX_STEP_PX = 1200;

export interface DioramaCameraOptions {
  /** Initial aspect ratio (width / height). Defaults to 1 until `resize()`. */
  aspect?: number;
  /**
   * `prefers-reduced-motion: reduce` snapshot from the host. When true the
   * POV shake is disabled and POV/return cross-fades snap instantly.
   */
  reducedMotion?: boolean;
}

export class DioramaCamera implements RidePovView {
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

  private readonly reducedMotion: boolean;

  // --- M8 Ride POV state ------------------------------------------------------

  /** Read-only coaster/train source (never mutated here). */
  private povSource: CoasterView | null = null;
  /** True while Ride POV owns the camera (drives `RidePovView.povActive`). */
  private povActiveFlag = false;
  /** Cross-fade mix: 0 = diorama rig, 1 = full Ride POV. */
  private povBlend = 0;
  /** Shake phase clock (only advances while POV is engaged). */
  private povTime = 0;
  /** Last available POV eye position / forward / up (kept through exit fades
   * so a train that disappears mid-exit still fades out from its final pose). */
  private readonly povEye = new THREE.Vector3();
  private readonly povForward = new THREE.Vector3(0, 0, 1);
  private readonly povUp = new THREE.Vector3(0, 1, 0);
  private povHasPose = false;

  /** Scratch vectors (avoid per-frame allocation). */
  private readonly vRight = new THREE.Vector3();
  private readonly vDown = new THREE.Vector3();
  private readonly vOffset = new THREE.Vector3();

  /** Scratch pose buffers shared by the diorama and POV blends. */
  private readonly dPos = new THREE.Vector3();
  private readonly pPos = new THREE.Vector3();
  private readonly dQuat = new THREE.Quaternion();
  private readonly pQuat = new THREE.Quaternion();
  private readonly mLook = new THREE.Matrix4();
  private readonly vEye = new THREE.Vector3();
  private readonly vLook = new THREE.Vector3();
  private readonly vF = new THREE.Vector3();
  private readonly vU = new THREE.Vector3();
  private readonly vR = new THREE.Vector3();
  private readonly WORLD_UP = new THREE.Vector3(0, 1, 0);

  constructor(mapExtent: number, options: DioramaCameraOptions = {}) {
    this.extent = mapExtent;
    this.reducedMotion = options.reducedMotion === true;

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
    this.applyDioramaPose();
    this.perspective.position.copy(this.dPos);
    this.perspective.up.copy(this.WORLD_UP);
    this.perspective.quaternion.copy(this.dQuat);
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
   *
   * Ignored while Ride POV owns the camera so the exit fade returns to the
   * previous diorama framing.
   */
  pan(horizontal: number, vertical: number): void {
    if (horizontal === 0 && vertical === 0) return;
    if (this.povActiveFlag) return;
    // Screen-right and screen-down projected onto the ground plane, derived
    // from the current yaw basis so panning stays screen-aligned. The camera
    // sits at target + (sin yaw, ·, cos yaw) * d (see applyDioramaPose), so the
    // screen-down ground direction points back toward the camera at
    // (sin yaw, 0, cos yaw).
    this.vRight.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this.vDown.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.desiredTarget.addScaledVector(this.vRight, horizontal);
    this.desiredTarget.addScaledVector(this.vDown, vertical);
    this.clampDesiredTarget();
  }

  /** Queue a 90° orbit around the current target. +1 = clockwise from above. */
  rotate(direction: -1 | 1): void {
    if (this.povActiveFlag) return;
    this.desiredYaw -= direction * QUARTER_TURN;
  }

  /**
   * Damped wheel/pinch zoom: positive delta (scroll down / pinch out) dollies
   * OUT. T10.2 normalization (Lane 3 forwards the raw `WheelEvent` values):
   *  - `deltaMode` is the DOM `WheelEvent.deltaMode` (0 pixels, 1 lines,
   *    2 pages; anything else is treated as pixels). Line/page deltas are
   *    scaled to pixel-equivalents so a Firefox line-wheel and a Chrome
   *    pixel-wheel travel the same visual distance per notch.
   *  - `pinch: true` marks a trackpad ctrl+wheel pinch gesture (Lane 3 passes
   *    `event.ctrlKey`), which uses a stronger factor to match the browser's
   *    own `2^(-deltaY * 0.01)` page-zoom semantics.
   * Backward compatibility: `zoom(delta)` (no other arguments) behaves
   * exactly like the M1–M9 pixel-delta path.
   */
  zoom(delta: number, deltaMode = 0, pinch = false): void {
    if (!Number.isFinite(delta) || delta === 0 || this.povActiveFlag) return;
    const mode = deltaMode === 1 || deltaMode === 2 ? deltaMode : 0;
    const pixels = THREE.MathUtils.clamp(
      delta * (mode === 1 ? WHEEL_LINE_PX : mode === 2 ? WHEEL_PAGE_PX : 1),
      -WHEEL_MAX_STEP_PX,
      WHEEL_MAX_STEP_PX,
    );
    this.desiredDistance = THREE.MathUtils.clamp(
      this.desiredDistance * Math.exp(pixels * (pinch ? PINCH_ZOOM_FACTOR : WHEEL_ZOOM_FACTOR)),
      this.minDistance,
      this.maxDistance,
    );
  }

  /**
   * M8 app integration point (Lane 3 RideInspector): smoothly focus the
   * diorama rig on a world-space ride position. Damps the orbit target to the
   * point's (x, z) and gently pushes the orbit distance in one bounded step;
   * the existing pan/zoom damping makes the transition smooth. Releases Ride
   * POV first (if engaged) so the inspector always lands on the diorama rig.
   */
  focusRide(target: WorldPoint): void {
    if (!Number.isFinite(target.x) || !Number.isFinite(target.z)) return;
    this.setRidePov(false);
    this.desiredTarget.x = target.x;
    this.desiredTarget.z = target.z;
    this.clampDesiredTarget();
    this.desiredDistance = THREE.MathUtils.clamp(
      this.desiredDistance * FOCUS_ZOOM_FACTOR,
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
  // M8 Ride POV API (locked RidePovView surface, src/core/types.ts T8.0)
  // ---------------------------------------------------------------------------

  /**
   * Wire the renderer-local read-only coaster/train source (Lane 3's
   * `CoasterView`). Passing `null` detaches it and releases POV. The camera
   * only ever reads this view inside `update(dt)`/`getRidePovPose()`.
   */
  setRidePovSource(view: CoasterView | null): void {
    this.povSource = view;
    if (!view) this.povActiveFlag = false;
  }

  /** True while the Ride POV camera mode is engaged (locked contract). */
  get povActive(): boolean {
    return this.povActiveFlag;
  }

  /**
   * Enable/disable Ride POV following the lead car of the closed coaster.
   * Idempotent. Activation is refused (stays inactive) while no coaster or
   * train is available; disabling cross-fades back to the previous diorama
   * pose whose damped rig state was frozen while POV was engaged.
   */
  setRidePov(active: boolean): void {
    if (active === this.povActiveFlag) return;
    if (active) {
      if (!this.povSource) return;
      // Refuse activation without a followable train ("gracefully drops
      // unavailable train" also covers the entry attempt).
      const pose = this.computePovPose();
      if (!pose) return;
      this.capturePovSnapshot(pose);
      this.povActiveFlag = true;
      this.povTime = 0;
    } else {
      this.povActiveFlag = false;
    }
  }

  /**
   * Current read-only POV pose (locked `RidePovView.getRidePovPose`), or
   * `null` while POV is inactive or no closed coaster/train exists. Recomputed
   * on demand from read-only core state; never mutates anything.
   */
  getRidePovPose(): RidePovPose | null {
    if (!this.povActiveFlag) return null;
    return this.computePovPose();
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

    this.applyDioramaPose();

    // --- Ride POV blend ------------------------------------------------------
    if (this.povActiveFlag) {
      const pose = this.computePovPose();
      if (pose) {
        this.capturePovSnapshot(pose);
      } else {
        // Train/coaster disappeared: drop POV gracefully and fade out from the
        // last known pose back to the frozen diorama rig.
        this.povActiveFlag = false;
      }
    }

    const targetBlend = this.povActiveFlag ? 1 : 0;
    if (this.reducedMotion) {
      // Reduced motion: no cross-fade travel — snap both ways.
      this.povBlend = targetBlend;
    } else if (this.povBlend !== targetBlend) {
      const dir = targetBlend > this.povBlend ? 1 : -1;
      this.povBlend = THREE.MathUtils.clamp(
        this.povBlend + dir * POV_BLEND_RATE * step,
        0,
        1,
      );
    }

    if (this.povBlend <= 0) {
      // Diorama rig owns the camera.
      this.perspective.position.copy(this.dPos);
      this.perspective.up.copy(this.WORLD_UP);
      this.perspective.quaternion.copy(this.dQuat);
      return;
    }

    if (!this.povHasPose) {
      // Should not happen (entry requires a pose), but never leave the rig
      // half-posed: fall back to the diorama.
      this.povBlend = 0;
      this.perspective.position.copy(this.dPos);
      this.perspective.up.copy(this.WORLD_UP);
      this.perspective.quaternion.copy(this.dQuat);
      return;
    }

    // Ride POV pose (with gentle bounded shake on the eye position).
    this.povTime += step;
    this.applyPovPose();

    const e = this.povBlend * this.povBlend * (3 - 2 * this.povBlend); // smoothstep
    this.perspective.position.copy(this.dPos).lerp(this.pPos, e);
    this.perspective.quaternion.copy(this.dQuat).slerp(this.pQuat, e);
    this.perspective.up.copy(this.WORLD_UP);
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private clampDesiredTarget(): void {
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

  /** Compute the diorama orbit pose into `dPos`/`dQuat`. */
  private applyDioramaPose(): void {
    const cosPitch = Math.cos(PITCH);
    this.vOffset.set(
      Math.sin(this.yaw) * cosPitch,
      Math.sin(PITCH),
      Math.cos(this.yaw) * cosPitch,
    );
    this.vOffset.multiplyScalar(this.distance);
    this.dPos.copy(this.target).add(this.vOffset);
    this.mLook.lookAt(this.dPos, this.target, this.WORLD_UP);
    this.dQuat.setFromRotationMatrix(this.mLook);
  }

  /**
   * Derive the live Ride POV pose from the read-only coaster/train view:
   * exact locked sample frame (`right`/`up` — bank and loop aware, inverted at
   * a loop apex), falling back to the M3 tangent frame when the optional M5
   * fields are absent, with a degenerate-forward guard.
   */
  private computePovPose(): RidePovPose | null {
    const source = this.povSource;
    if (!source) return null;
    const coaster = source.getCoaster();
    if (!coaster) return null;
    const train = source.getTrain();
    if (!train) return null;

    const sample = coaster.path.sampleAtDistance(train.distance);
    const p = sample.position;
    const t = sample.tangent;

    this.vF.set(t.x, t.y, t.z);
    if (this.vF.lengthSq() < 1e-9) return null;
    this.vF.normalize();

    if (sample.right && sample.up) {
      // Locked M5 frame: continuous through vertical tangents and inverted
      // (up = −Y) at a loop apex.
      this.vR.set(sample.right.x, sample.right.y, sample.right.z);
      this.vU.set(sample.up.x, sample.up.y, sample.up.z);
    } else {
      // M3 fallback frame R = norm(F × worldUp), U = R × F (guarded when the
      // tangent is (near-)vertical).
      if (Math.abs(this.vF.y) > 0.999) {
        this.vR.set(1, 0, 0);
      } else {
        this.vR.crossVectors(this.vF, this.WORLD_UP).normalize();
      }
      this.vU.crossVectors(this.vR, this.vF);
    }

    // Renderer-local eye offset along the (rolled) local frame — core state
    // stays untouched.
    const eyeX = p.x + this.vF.x * POV_EYE_FORWARD + this.vU.x * POV_EYE_UP;
    const eyeY = p.y + this.vF.y * POV_EYE_FORWARD + this.vU.y * POV_EYE_UP;
    const eyeZ = p.z + this.vF.z * POV_EYE_FORWARD + this.vU.z * POV_EYE_UP;

    return {
      coasterId: coaster.id,
      distance: sample.distance,
      position: { x: eyeX, y: eyeY, z: eyeZ },
      forward: { x: this.vF.x, y: this.vF.y, z: this.vF.z },
      up: { x: this.vU.x, y: this.vU.y, z: this.vU.z },
      right: { x: this.vR.x, y: this.vR.y, z: this.vR.z },
      speed: train.speed,
      onChainLift: train.onChainLift,
      trainState: train.state,
    };
  }

  /** Copy a freshly computed pose into the per-frame scratch pose buffers. */
  private capturePovSnapshot(pose: RidePovPose): void {
    this.povEye.set(pose.position.x, pose.position.y, pose.position.z);
    this.povForward.set(pose.forward.x, pose.forward.y, pose.forward.z);
    this.povUp.set(pose.up.x, pose.up.y, pose.up.z);
    this.povHasPose = true;
  }

  /** Pose `pPos`/`pQuat` from the last snapshot, with bounded shake added. */
  private applyPovPose(): void {
    // Gentle, deterministic, hard-capped track shake scaled by speed; fully
    // disabled under prefers-reduced-motion.
    let shake = 0;
    if (!this.reducedMotion) {
      const train = this.povSource?.getTrain();
      const speed = train ? train.speed : 0;
      shake = Math.min(POV_SHAKE_MAX, speed * POV_SHAKE_PER_SPEED);
    }
    const sx = shake > 0 ? Math.sin(this.povTime * 13.7) * 0.6 + Math.sin(this.povTime * 7.3) * 0.4 : 0;
    const sy = shake > 0 ? Math.sin(this.povTime * 11.3) * 0.6 + Math.sin(this.povTime * 5.9) * 0.4 : 0;

    this.vEye.copy(this.povEye);
    this.vF.set(this.povForward.x, this.povForward.y, this.povForward.z);
    this.vU.set(this.povUp.x, this.povUp.y, this.povUp.z);
    if (shake > 0) {
      // Shake axes follow the rolled frame: lateral = forward × up (guarded
      // against a degenerate cross at (near-)parallel vectors), vertical = up.
      this.vR.crossVectors(this.vF, this.vU);
      if (this.vR.lengthSq() < 1e-6) this.vR.set(1, 0, 0);
      else this.vR.normalize();
      this.vEye.addScaledVector(this.vR, sx * shake);
      this.vEye.addScaledVector(this.vU, sy * shake);
    }

    this.vLook.copy(this.vEye).addScaledVector(this.vF, 1);

    this.pPos.copy(this.vEye);
    this.mLook.lookAt(this.vEye, this.vLook, this.vU);
    this.pQuat.setFromRotationMatrix(this.mLook);
  }
}
