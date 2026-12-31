/**
 * FlatRideRenderer — procedural animated M5 flat rides for the diorama
 * (docs/TASKS_EXPANSION.md T5.2, AGENTS.md §3 "Modern Toy-Box Diorama").
 *
 * Consumes ONLY the read-only `FlatRideView` contract (entity roster, live
 * phase/timers and `getFlatRideFacilities()` world positions). Nothing here
 * mutates simulation state; all motion is DERIVED from the locked entity
 * fields so animation stays deterministic:
 *
 *  - `ferris_wheel`:   during `'cycling'` the wheel turns exactly one
 *    revolution over `cycleTimer` progress (`rotation.z = 2π·p`) and every
 *    gondola counter-rotates to hang plumb;
 *  - `swing_carousel`: three revolutions per cycle, the canopy/disc assembly
 *    tilts (`sin(π·p)` ramp) and the eight swings fan outward with the same
 *    envelope — a spinning + tilting carousel;
 *  - `drop_tower`:     carriage Y follows a hoist → hold → free-fall → dashpot
 *    profile `TOWER_PROFILE(p)` over the cycle (all from `cycleTimer`).
 *
 * Phase handling: `'idle'` parks every rig at its rest pose; `'boarding'`
 * adds a gentle non-deterministic-free idle sway (clock-driven, suppressed
 * under `prefers-reduced-motion`, like the other render-lane animations).
 *
 * Both entrance and exit BOOTHS are drawn (visible queue hut with canopy and
 * sign / exit chute with gate arm) from the facility world positions, facing
 * the ride's rotation like `RideBoothsMesh` (front authored toward −Z,
 * `rotation.y = -deg2rad(rotation)`).
 *
 * Resource strategy mirrors the other mesh modules: geometries/materials are
 * created ONCE and reused; `refresh()` re-composes ride rigs only when the
 * facility signature changes and disposes nothing (nothing is regenerated);
 * `dispose()` releases every GPU resource exactly once.
 *
 * Picking (Inspect at overview scale): every rig root AND its entrance/exit
 * booth groups carry `userData.flatRideId`, so `pickFlatRide()` can resolve a
 * raycast hit on ANY visible model part (canopy, wheel/tower, pad, hut) to
 * the owning ride id after ancestor walk-up.
 */

import * as THREE from 'three';
import type {
  FlatRideEntity,
  FlatRideType,
  FlatRideView,
} from '../../core/types.ts';

// Palette (AGENTS.md §3) --------------------------------------------------------
const COLOR_PAD = 0xcbd5e1;
const COLOR_STEEL = 0x9aa7b5;
const COLOR_DARK = 0x334155;
const COLOR_WHEEL_ACCENT = 0x38bdf8;
const COLOR_GONDOLA = 0x0e74b8;
const COLOR_CANOPY = 0xef6a54;
const COLOR_CANOPY_TRIM = 0xf8fafc;
const COLOR_SWING = 0x2dd4bf;
const COLOR_TOWER = 0x8c6d53;
const COLOR_TOWER_TRIM = 0xf59e0b;
const COLOR_CARRIAGE = 0xef4444;
const COLOR_ENTRANCE_ACCENT = 0x38bdf8;
const COLOR_EXIT_ACCENT = 0x2dd4bf;

/** Ferris wheel geometry. */
const WHEEL_RADIUS = 0.82;
const WHEEL_HUB_Y = 1.3;
const GONDOLA_COUNT = 6;
/** Swing carousel geometry. */
const CAROUSEL_SPIN_REVS = 3;
const SWING_COUNT = 8;
const SWING_ARM_R = 0.5;
const SWING_CHAIN_LEN = 0.5;
const SWING_MAX_TILT = 0.55; // radians of outward fan at full speed
const DISC_MAX_TILT = 0.12; // radians of whole-disc wobble tilt
/** Drop tower geometry. */
const TOWER_HEIGHT = 2.7;
const CARRIAGE_MIN_Y = 0.45;
const CARRIAGE_MAX_Y = 2.35;

/**
 * Drop-tower carriage profile over cycle progress p ∈ [0,1]:
 * hoist to the top (0 → 0.55), hold (0.55 → 0.72), free-fall (0.72 → 0.9,
 * quadratic accel), dashpot cushion (0.9 → 1). Returns [0,1] height fraction.
 */
function towerProfile(p: number): number {
  if (p <= 0) return 0;
  if (p < 0.55) return p / 0.55;
  if (p < 0.72) return 1;
  if (p < 0.9) {
    const q = (p - 0.72) / 0.18;
    return 1 - q * q;
  }
  const q = (p - 0.9) / 0.1;
  return 0.2 * (1 - q) * (1 - q);
}

/** Cycle progress 0→1 from the live entity (0 outside 'cycling'). */
function cycleProgress(ride: FlatRideEntity): number {
  if (ride.phase !== 'cycling' || ride.cycleSeconds <= 0) return 0;
  const remaining = Math.max(0, ride.cycleTimer);
  return Math.min(1, Math.max(0, 1 - remaining / ride.cycleSeconds));
}

/** One built ride rig with the sub-groups animated each frame. */
interface RideRig {
  readonly rideId: number;
  readonly type: FlatRideType;
  readonly root: THREE.Group;
  /** Ferris wheel disc (rotation.z driven). */
  readonly wheel: THREE.Group | null;
  /** Gondola pivots (children of `wheel`; rotation.z counter-driven). */
  readonly gondolas: readonly THREE.Group[];
  /** Carousel spinning assembly (rotation.y + tilt driven). */
  readonly spin: THREE.Group | null;
  /** Swing arms (children of `spin`; rotation.z fan driven). */
  readonly swings: readonly THREE.Group[];
  /** Drop-tower carriage (position.y driven). */
  readonly carriage: THREE.Group | null;
}

export class FlatRideRenderer {
  readonly group = new THREE.Group();

  /** Rebuilt (rigs only) when the facility signature changes. */
  private readonly ridesGroup = new THREE.Group();
  private readonly boothGroup = new THREE.Group();

  /** Live rigs from the current build pass, ascending ride id. */
  private rigs: RideRig[] = [];

  /** Stable GPU resources, disposed exactly once. */
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  private readonly padMaterial: THREE.MeshStandardMaterial;
  private readonly steelMaterial: THREE.MeshStandardMaterial;
  private readonly darkMaterial: THREE.MeshStandardMaterial;
  private readonly wheelAccentMaterial: THREE.MeshStandardMaterial;
  private readonly gondolaMaterial: THREE.MeshStandardMaterial;
  private readonly canopyMaterial: THREE.MeshStandardMaterial;
  private readonly canopyTrimMaterial: THREE.MeshStandardMaterial;
  private readonly swingMaterial: THREE.MeshStandardMaterial;
  private readonly towerMaterial: THREE.MeshStandardMaterial;
  private readonly towerTrimMaterial: THREE.MeshStandardMaterial;
  private readonly carriageMaterial: THREE.MeshStandardMaterial;
  private readonly entranceAccentMaterial: THREE.MeshStandardMaterial;
  private readonly exitAccentMaterial: THREE.MeshStandardMaterial;
  private readonly wallMaterial: THREE.MeshStandardMaterial;

  // Shared part geometries.
  private readonly padGeometry: THREE.CylinderGeometry;
  private readonly legGeometry: THREE.CylinderGeometry;
  private readonly rimGeometry: THREE.TorusGeometry;
  private readonly spokeGeometry: THREE.BoxGeometry;
  private readonly gondolaGeometry: THREE.BoxGeometry;
  private readonly gondolaHangerGeometry: THREE.BoxGeometry;
  private readonly poleGeometry: THREE.CylinderGeometry;
  private readonly canopyGeometry: THREE.ConeGeometry;
  private readonly canopyTrimGeometry: THREE.ConeGeometry;
  private readonly discGeometry: THREE.CylinderGeometry;
  private readonly chainGeometry: THREE.CylinderGeometry;
  private readonly swingSeatGeometry: THREE.BoxGeometry;
  private readonly mastGeometry: THREE.BoxGeometry;
  private readonly braceGeometry: THREE.BoxGeometry;
  private readonly mastCapGeometry: THREE.ConeGeometry;
  private readonly carriageDeckGeometry: THREE.BoxGeometry;
  private readonly seatGeometry: THREE.BoxGeometry;
  private readonly boothHutGeometry: THREE.BoxGeometry;
  private readonly boothRoofGeometry: THREE.BoxGeometry;
  private readonly boothSignGeometry: THREE.BoxGeometry;
  private readonly chutePostGeometry: THREE.BoxGeometry;
  private readonly chuteGateGeometry: THREE.BoxGeometry;
  private readonly chuteCanopyGeometry: THREE.BoxGeometry;

  /** Serialized facility state; '' forces the first rebuild. */
  private signature = '';
  /** Idle-sway clock (visual only; never affects simulation). */
  private clock = 0;
  /** `prefers-reduced-motion` snapshot (suppresses idle sway). */
  private readonly reducedMotion: boolean;

  constructor(reducedMotion = false) {
    this.reducedMotion = reducedMotion;
    this.group.name = 'flatRides';
    this.ridesGroup.name = 'flatRides.rides';
    this.boothGroup.name = 'flatRides.booths';
    this.group.add(this.ridesGroup, this.boothGroup);

    // --- Geometries (created once) -------------------------------------------
    this.padGeometry = new THREE.CylinderGeometry(0.92, 0.96, 0.08, 16);
    this.padGeometry.translate(0, 0.04, 0);
    this.legGeometry = new THREE.CylinderGeometry(0.05, 0.05, 1.5, 6);
    this.legGeometry.translate(0, 0.75, 0);
    this.rimGeometry = new THREE.TorusGeometry(WHEEL_RADIUS, 0.045, 6, 24);
    this.spokeGeometry = new THREE.BoxGeometry(0.045, WHEEL_RADIUS * 2, 0.045);
    this.gondolaGeometry = new THREE.BoxGeometry(0.2, 0.16, 0.24);
    this.gondolaHangerGeometry = new THREE.BoxGeometry(0.03, 0.12, 0.03);
    this.poleGeometry = new THREE.CylinderGeometry(0.07, 0.09, 1.9, 8);
    this.poleGeometry.translate(0, 0.95, 0);
    this.canopyGeometry = new THREE.ConeGeometry(1.02, 0.42, 8);
    this.canopyTrimGeometry = new THREE.ConeGeometry(0.3, 0.18, 8);
    this.discGeometry = new THREE.CylinderGeometry(0.56, 0.56, 0.08, 12);
    this.chainGeometry = new THREE.CylinderGeometry(0.018, 0.018, SWING_CHAIN_LEN, 4);
    this.chainGeometry.translate(0, -SWING_CHAIN_LEN / 2, 0);
    this.swingSeatGeometry = new THREE.BoxGeometry(0.16, 0.08, 0.16);
    this.mastGeometry = new THREE.BoxGeometry(0.2, TOWER_HEIGHT, 0.2);
    this.mastGeometry.translate(0, TOWER_HEIGHT / 2, 0);
    this.braceGeometry = new THREE.BoxGeometry(0.34, 0.05, 0.05);
    this.mastCapGeometry = new THREE.ConeGeometry(0.22, 0.24, 4);
    this.carriageDeckGeometry = new THREE.BoxGeometry(0.66, 0.1, 0.66);
    this.seatGeometry = new THREE.BoxGeometry(0.16, 0.18, 0.14);
    this.boothHutGeometry = new THREE.BoxGeometry(0.5, 0.55, 0.4);
    this.boothRoofGeometry = new THREE.BoxGeometry(0.66, 0.08, 0.54);
    this.boothSignGeometry = new THREE.BoxGeometry(0.3, 0.14, 0.05);
    this.chutePostGeometry = new THREE.BoxGeometry(0.1, 0.9, 0.1);
    this.chuteGateGeometry = new THREE.BoxGeometry(0.55, 0.05, 0.05);
    this.chuteCanopyGeometry = new THREE.BoxGeometry(0.7, 0.06, 0.6);
    this.geometries.push(
      this.padGeometry, this.legGeometry, this.rimGeometry, this.spokeGeometry,
      this.gondolaGeometry, this.gondolaHangerGeometry, this.poleGeometry,
      this.canopyGeometry, this.canopyTrimGeometry, this.discGeometry,
      this.chainGeometry, this.swingSeatGeometry, this.mastGeometry,
      this.braceGeometry, this.mastCapGeometry, this.carriageDeckGeometry,
      this.seatGeometry, this.boothHutGeometry, this.boothRoofGeometry,
      this.boothSignGeometry, this.chutePostGeometry, this.chuteGateGeometry,
      this.chuteCanopyGeometry,
    );

    // --- Materials (matte toy-box standard, AGENTS.md §3) ---------------------
    const standard = (color: number): THREE.MeshStandardMaterial =>
      new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.1 });
    this.padMaterial = standard(COLOR_PAD);
    this.steelMaterial = standard(COLOR_STEEL);
    this.darkMaterial = standard(COLOR_DARK);
    this.wheelAccentMaterial = standard(COLOR_WHEEL_ACCENT);
    this.gondolaMaterial = standard(COLOR_GONDOLA);
    this.canopyMaterial = standard(COLOR_CANOPY);
    this.canopyTrimMaterial = standard(COLOR_CANOPY_TRIM);
    this.swingMaterial = standard(COLOR_SWING);
    this.towerMaterial = standard(COLOR_TOWER);
    this.towerTrimMaterial = standard(COLOR_TOWER_TRIM);
    this.carriageMaterial = standard(COLOR_CARRIAGE);
    this.entranceAccentMaterial = standard(COLOR_ENTRANCE_ACCENT);
    this.exitAccentMaterial = standard(COLOR_EXIT_ACCENT);
    this.wallMaterial = standard(0xf8fafc);
    this.materials.push(
      this.padMaterial, this.steelMaterial, this.darkMaterial,
      this.wheelAccentMaterial, this.gondolaMaterial, this.canopyMaterial,
      this.canopyTrimMaterial, this.swingMaterial, this.towerMaterial,
      this.towerTrimMaterial, this.carriageMaterial, this.entranceAccentMaterial,
      this.exitAccentMaterial, this.wallMaterial,
    );
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Re-compose ride rigs/booths iff the facility roster changed, then drive
   * every rig's animation from the LIVE entity phase/timers.
   *
   * @param view read-only flat-ride view (never mutated)
   * @param dt   frame delta in seconds (idle-sway clock only)
   * @returns true when rigs were rebuilt this frame.
   */
  refresh(view: FlatRideView, dt: number): boolean {
    this.clock += Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0;

    let signature = '';
    for (const facility of view.getFlatRideFacilities()) {
      signature +=
        `|${facility.flatRideId}:${facility.type}` +
        `:${facility.center.x.toFixed(2)},${facility.center.y.toFixed(2)},${facility.center.z.toFixed(2)}` +
        `:${facility.rotation}:${facility.entrance.x.toFixed(2)},${facility.entrance.z.toFixed(2)}` +
        `:${facility.exit.x.toFixed(2)},${facility.exit.z.toFixed(2)}`;
    }
    let rebuilt = false;
    if (signature !== this.signature) {
      this.signature = signature;
      this.rebuild(view);
      rebuilt = true;
    }

    for (const rig of this.rigs) {
      const ride = view.getFlatRide(rig.rideId);
      if (ride) this.animate(rig, ride);
    }
    return rebuilt;
  }

  /**
   * Direct model pick: raycast a PREPARED raycaster (caller sets NDC +
   * camera) against every visible ride/booth mesh AND the supplied terrain /
   * deck occluders in ONE nearest-hit-wins pass. The first hit along the ray
   * decides: a hit on ride geometry resolves (via ancestor walk-up of
   * `userData.flatRideId`) to that ride's id; a hit on terrain/deck/water
   * FIRST means the pointer is not on a visible ride part, so the pick
   * returns null (a ride hidden behind a hill or a deck stays unpickable,
   * matching what the player sees). The nearest ride along the ray therefore
   * wins when rigs overlap in screen space.
   *
   * Pure query: never mutates the view, the rigs or the raycaster state
   * beyond `Raycaster.intersectObjects`' internal bookkeeping.
   *
   * @param raycaster raycaster already positioned by the caller
   * @param occluders terrain/deck/water meshes that may hide a ride
   * @returns the clicked ride's id, or null when nothing ride-related was
   *   hit first (or the hit carries no ride id).
   */
  pickFlatRide(
    raycaster: THREE.Raycaster,
    occluders: readonly THREE.Object3D[],
  ): number | null {
    // Event-driven (click) path: the small targets array allocation here is
    // intentional — this NEVER runs in the per-frame refresh/animate loop.
    const targets: THREE.Object3D[] = [this.ridesGroup, this.boothGroup];
    for (const occluder of occluders) targets.push(occluder);
    const hits = raycaster.intersectObjects(targets, true);
    const hit = hits[0];
    if (!hit) return null;
    for (let node: THREE.Object3D | null = hit.object; node; node = node.parent) {
      const rideId = node.userData.flatRideId;
      if (typeof rideId === 'number') return rideId;
      if (node === this.ridesGroup || node === this.boothGroup) break;
    }
    return null;
  }

  dispose(): void {
    this.ridesGroup.clear();
    this.boothGroup.clear();
    this.group.clear();
    this.rigs = [];
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
  }

  // ---------------------------------------------------------------------------
  // Build pass
  // ---------------------------------------------------------------------------

  private rebuild(view: FlatRideView): void {
    this.ridesGroup.clear();
    this.boothGroup.clear();
    const rigs: RideRig[] = [];
    for (const facility of view.getFlatRideFacilities()) {
      const root = new THREE.Group();
      root.name = `flatRides.rig.${facility.flatRideId}`;
      root.userData.flatRideId = facility.flatRideId;
      root.position.set(facility.center.x, facility.center.y, facility.center.z);
      // Models authored facing north (−Z); BuildRotation is CW from above.
      root.rotation.y = -THREE.MathUtils.degToRad(facility.rotation);

      let wheel: THREE.Group | null = null;
      let gondolas: readonly THREE.Group[] = [];
      let spin: THREE.Group | null = null;
      let swings: readonly THREE.Group[] = [];
      let carriage: THREE.Group | null = null;

      switch (facility.type) {
        case 'ferris_wheel':
          ({ wheel, gondolas } = this.buildFerrisWheel(root));
          break;
        case 'swing_carousel':
          ({ spin, swings } = this.buildCarousel(root));
          break;
        case 'drop_tower':
          carriage = this.buildDropTower(root);
          break;
      }

      this.ridesGroup.add(root);
      rigs.push({
        rideId: facility.flatRideId,
        type: facility.type,
        root,
        wheel,
        gondolas,
        spin,
        swings,
        carriage,
      });

      this.boothGroup.add(
        this.buildEntranceBooth(facility.flatRideId, facility.entrance, facility.rotation),
        this.buildExitBooth(facility.flatRideId, facility.exit, facility.rotation),
      );
    }
    this.rigs = rigs;
  }

  /** Ferris wheel: A-frame legs, spinning disc + 6 plumb-hanging gondolas. */
  private buildFerrisWheel(root: THREE.Group): {
    wheel: THREE.Group;
    gondolas: THREE.Group[];
  } {
    const pad = new THREE.Mesh(this.padGeometry, this.padMaterial);
    root.add(pad);

    for (const side of [-1, 1] as const) {
      const leg = new THREE.Mesh(this.legGeometry, this.steelMaterial);
      leg.position.set(side * 0.34, 0, 0);
      leg.rotation.z = -side * 0.24;
      root.add(leg);
    }

    const wheel = new THREE.Group();
    wheel.name = 'ferris.wheel';
    wheel.position.y = WHEEL_HUB_Y;
    root.add(wheel);

    const rim = new THREE.Mesh(this.rimGeometry, this.wheelAccentMaterial);
    wheel.add(rim);
    for (let s = 0; s < 4; s++) {
      const spoke = new THREE.Mesh(this.spokeGeometry, this.steelMaterial);
      spoke.rotation.z = (s * Math.PI) / 4;
      wheel.add(spoke);
    }
    const hub = new THREE.Mesh(this.canopyTrimGeometry, this.darkMaterial);
    hub.rotation.x = Math.PI / 2;
    hub.scale.setScalar(0.25);
    wheel.add(hub);

    const gondolas: THREE.Group[] = [];
    for (let g = 0; g < GONDOLA_COUNT; g++) {
      const angle = (g / GONDOLA_COUNT) * Math.PI * 2;
      const pivot = new THREE.Group();
      pivot.name = `ferris.gondola${g}`;
      pivot.position.set(
        Math.cos(angle) * WHEEL_RADIUS,
        Math.sin(angle) * WHEEL_RADIUS,
        0,
      );
      const hanger = new THREE.Mesh(this.gondolaHangerGeometry, this.darkMaterial);
      hanger.position.y = -0.06;
      const seat = new THREE.Mesh(this.gondolaGeometry, this.gondolaMaterial);
      seat.position.y = -0.2;
      pivot.add(hanger, seat);
      wheel.add(pivot);
      gondolas.push(pivot);
    }

    for (const mesh of root.children) this.enableShadow(mesh);
    for (const mesh of wheel.children) this.enableShadow(mesh);
    for (const pivot of gondolas) for (const mesh of pivot.children) this.enableShadow(mesh);
    return { wheel, gondolas };
  }

  /** Swing carousel: striped canopy, wobbling spinning disc, fanning swings. */
  private buildCarousel(root: THREE.Group): {
    spin: THREE.Group;
    swings: THREE.Group[];
  } {
    const pad = new THREE.Mesh(this.padGeometry, this.padMaterial);
    root.add(pad);
    const pole = new THREE.Mesh(this.poleGeometry, this.steelMaterial);
    root.add(pole);
    const canopy = new THREE.Mesh(this.canopyGeometry, this.canopyMaterial);
    canopy.position.y = 1.86;
    root.add(canopy);
    const trim = new THREE.Mesh(this.canopyTrimGeometry, this.canopyTrimMaterial);
    trim.position.y = 2.1;
    root.add(trim);

    const spin = new THREE.Group();
    spin.name = 'carousel.spin';
    spin.position.y = 1.42;
    root.add(spin);

    const disc = new THREE.Mesh(this.discGeometry, this.wheelAccentMaterial);
    spin.add(disc);

    const swings: THREE.Group[] = [];
    for (let s = 0; s < SWING_COUNT; s++) {
      const angle = (s / SWING_COUNT) * Math.PI * 2;
      const mount = new THREE.Group();
      mount.rotation.y = angle;
      const arm = new THREE.Group();
      arm.name = `carousel.swing${s}`;
      arm.position.x = SWING_ARM_R;
      const chain = new THREE.Mesh(this.chainGeometry, this.darkMaterial);
      const seat = new THREE.Mesh(this.swingSeatGeometry, this.swingMaterial);
      seat.position.y = -SWING_CHAIN_LEN;
      arm.add(chain, seat);
      mount.add(arm);
      spin.add(mount);
      swings.push(arm);
    }

    for (const mesh of root.children) this.enableShadow(mesh);
    this.enableShadow(disc);
    for (const arm of swings) for (const mesh of arm.children) this.enableShadow(mesh);
    return { spin, swings };
  }

  /** Drop tower: lattice mast + guided carriage with four outward seats. */
  private buildDropTower(root: THREE.Group): THREE.Group {
    const pad = new THREE.Mesh(this.padGeometry, this.padMaterial);
    root.add(pad);
    const mast = new THREE.Mesh(this.mastGeometry, this.towerMaterial);
    root.add(mast);
    for (let b = 0; b < 6; b++) {
      const brace = new THREE.Mesh(this.braceGeometry, this.towerTrimMaterial);
      brace.position.set(0, 0.45 + b * 0.42, 0.11);
      root.add(brace);
    }
    const cap = new THREE.Mesh(this.mastCapGeometry, this.towerTrimMaterial);
    cap.position.y = TOWER_HEIGHT + 0.12;
    cap.rotation.y = Math.PI / 4;
    root.add(cap);

    const carriage = new THREE.Group();
    carriage.name = 'tower.carriage';
    carriage.position.y = CARRIAGE_MIN_Y;
    const deck = new THREE.Mesh(this.carriageDeckGeometry, this.carriageMaterial);
    carriage.add(deck);
    for (const [x, z, yaw] of [
      [0, 0.4, 0],
      [0, -0.4, Math.PI],
      [0.4, 0, -Math.PI / 2],
      [-0.4, 0, Math.PI / 2],
    ] as const) {
      const seat = new THREE.Mesh(this.seatGeometry, this.darkMaterial);
      seat.position.set(x, 0.14, z);
      seat.rotation.y = yaw;
      carriage.add(seat);
    }
    root.add(carriage);

    for (const mesh of root.children) this.enableShadow(mesh);
    for (const mesh of carriage.children) this.enableShadow(mesh);
    return carriage;
  }

  // ---------------------------------------------------------------------------
  // Booths (visible entrance/exit from the locked facility positions)
  // ---------------------------------------------------------------------------

  private buildEntranceBooth(
    rideId: number,
    origin: { x: number; y: number; z: number },
    rotation: number,
  ): THREE.Group {
    const booth = new THREE.Group();
    booth.name = `flatRides.entrance.${rideId}`;
    booth.userData.flatRideId = rideId;
    booth.position.set(origin.x, origin.y, origin.z);
    booth.rotation.y = -THREE.MathUtils.degToRad(rotation);

    const hut = new THREE.Mesh(this.boothHutGeometry, this.wallMaterial);
    hut.position.set(-0.2, 0.275, 0.2);
    const roof = new THREE.Mesh(this.boothRoofGeometry, this.entranceAccentMaterial);
    roof.position.set(-0.2, 0.6, 0.2);
    const sign = new THREE.Mesh(this.boothSignGeometry, this.entranceAccentMaterial);
    sign.position.set(0.12, 0.72, -0.1);
    const gatePost = new THREE.Mesh(this.chutePostGeometry, this.entranceAccentMaterial);
    gatePost.position.set(0.32, 0.45, -0.1);
    booth.add(hut, roof, sign, gatePost);
    for (const mesh of booth.children) this.enableShadow(mesh);
    return booth;
  }

  private buildExitBooth(
    rideId: number,
    origin: { x: number; y: number; z: number },
    rotation: number,
  ): THREE.Group {
    const chute = new THREE.Group();
    chute.name = `flatRides.exit.${rideId}`;
    chute.userData.flatRideId = rideId;
    chute.position.set(origin.x, origin.y, origin.z);
    chute.rotation.y = -THREE.MathUtils.degToRad(rotation);

    const postWest = new THREE.Mesh(this.chutePostGeometry, this.exitAccentMaterial);
    postWest.position.set(-0.3, 0.45, 0);
    const postEast = new THREE.Mesh(this.chutePostGeometry, this.exitAccentMaterial);
    postEast.position.set(0.3, 0.45, 0);
    const canopy = new THREE.Mesh(this.chuteCanopyGeometry, this.darkMaterial);
    canopy.position.set(0, 0.96, 0);
    canopy.rotation.x = -0.14;
    const gate = new THREE.Mesh(this.chuteGateGeometry, this.exitAccentMaterial);
    gate.position.set(-0.08, 0.4, -0.24);
    gate.rotation.y = 1.1;
    chute.add(postWest, postEast, canopy, gate);
    for (const mesh of chute.children) this.enableShadow(mesh);
    return chute;
  }

  // ---------------------------------------------------------------------------
  // Per-frame animation (deterministic; derived from locked entity fields)
  // ---------------------------------------------------------------------------

  private animate(rig: RideRig, ride: FlatRideEntity): void {
    const p = cycleProgress(ride);
    const idleSway =
      ride.phase !== 'idle' && !this.reducedMotion
        ? Math.sin(this.clock * 3.1 + rig.rideId) * 0.015
        : 0;

    switch (rig.type) {
      case 'ferris_wheel': {
        if (!rig.wheel) break;
        // Exactly one revolution per cycling cycle; gondolas hang plumb.
        const angle = p * Math.PI * 2 + idleSway;
        rig.wheel.rotation.z = angle;
        for (const gondola of rig.gondolas) gondola.rotation.z = -angle;
        break;
      }
      case 'swing_carousel': {
        if (!rig.spin) break;
        // Speed envelope: ramp in/out over the cycle (0 at both ends).
        const envelope = Math.sin(Math.PI * p);
        rig.spin.rotation.y = p * Math.PI * 2 * CAROUSEL_SPIN_REVS + idleSway;
        rig.spin.rotation.x = DISC_MAX_TILT * envelope;
        const fan = SWING_MAX_TILT * envelope;
        for (const arm of rig.swings) arm.rotation.z = -fan;
        break;
      }
      case 'drop_tower': {
        if (!rig.carriage) break;
        const height = towerProfile(p);
        rig.carriage.position.y =
          CARRIAGE_MIN_Y + (CARRIAGE_MAX_Y - CARRIAGE_MIN_Y) * height + idleSway;
        break;
      }
    }
  }

  private enableShadow(object: THREE.Object3D): void {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  }
}
