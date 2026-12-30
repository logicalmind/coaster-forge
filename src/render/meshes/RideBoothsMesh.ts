/**
 * RideBoothsMesh — procedural ride entrance/exit booths for the diorama
 * (docs/SPEC.md §2/§4, AGENTS.md §3 "Modern Toy-Box Diorama").
 *
 * Renders one visually DISTINCT booth silhouette per `RideFacilityPosition`
 * end from the read-only `RideParticleView.getFacilityPositions()` contract:
 *  - ENTRANCE: ticket-hut gateway — twin accent posts + sky-blue banner lintel
 *    with a pennant flag mast, striped awning and a turnstile bar across the
 *    guest-facing (front) side. Sky-blue `#38bdf8` family.
 *  - EXIT:      open deboarding shed — low platform, twin columns carrying a
 *    single sloped canopy, teal `#2dd4bf` swing gate arm swung open to one
 *    side plus an exit sign slab. Clearly different massing from the entrance.
 *
 * Both models are authored facing north (−Z); the front faces each booth's
 * `entranceRotation` / `exitRotation` access tile, so `group.rotation.y =
 * -deg2rad(rotation)` (BuildRotation is clockwise from above), matching the
 * ParkPropsMesh kiosk convention.
 *
 * Resource strategy: ALL geometries and materials are created once in the
 * constructor and reused forever; `refresh()` only re-composes lightweight
 * `THREE.Mesh` wrappers inside an internal group when the facility signature
 * (ids, positions, rotations) actually changes. `dispose()` releases every
 * GPU resource exactly once. Strictly read-only over the contract view.
 */

import * as THREE from 'three';
import type { RideFacilityPosition, RideParticleView } from '../../core/types.ts';

// Palette (AGENTS.md §3) --------------------------------------------------------
const COLOR_BOOTH_WALL = 0xf8fafc;
const COLOR_BOOTH_DARK = 0x334155;
const COLOR_ENTRANCE_ACCENT = 0x38bdf8;
const COLOR_ENTRANCE_ROOF = 0x0e74b8;
const COLOR_EXIT_ACCENT = 0x2dd4bf;
const COLOR_EXIT_ROOF = 0x0f766e;
const COLOR_SIGN = 0xf8fafc;

/** World Y offset from terrain surface where booths sit (flat on the tile). */
const BOOTH_LIFT = 0.0;

export class RideBoothsMesh {
  readonly group = new THREE.Group();

  /** Rebuilt whenever the facility signature changes (meshes only). */
  private readonly boothGroup = new THREE.Group();

  /** Stable GPU resources, disposed exactly once. */
  private readonly geometries: readonly THREE.BufferGeometry[];
  private readonly materials: readonly THREE.Material[];

  private readonly wallMaterial: THREE.Material;
  private readonly darkMaterial: THREE.Material;
  private readonly signMaterial: THREE.Material;
  private readonly entranceAccentMaterial: THREE.Material;
  private readonly entranceRoofMaterial: THREE.Material;
  private readonly exitAccentMaterial: THREE.Material;
  private readonly exitRoofMaterial: THREE.Material;

  // Shared part geometries (unit-ish primitives composed per booth).
  private readonly postGeometry: THREE.BoxGeometry;
  private readonly lintelGeometry: THREE.BoxGeometry;
  private readonly hutGeometry: THREE.BoxGeometry;
  private readonly awningGeometry: THREE.BoxGeometry;
  private readonly turnstileGeometry: THREE.BoxGeometry;
  private readonly mastGeometry: THREE.CylinderGeometry;
  private readonly pennantGeometry: THREE.ConeGeometry;
  private readonly platformGeometry: THREE.BoxGeometry;
  private readonly canopyGeometry: THREE.BoxGeometry;
  private readonly gateArmGeometry: THREE.BoxGeometry;
  private readonly signGeometry: THREE.BoxGeometry;

  /** Serialized facility state; -1 forces the first rebuild. */
  private signature = '';

  constructor() {
    this.group.name = 'rideBooths';
    this.boothGroup.name = 'rideBooths.pairs';

    // --- Geometries (created once) -------------------------------------------
    this.postGeometry = new THREE.BoxGeometry(0.12, 0.95, 0.12);
    this.lintelGeometry = new THREE.BoxGeometry(1.02, 0.18, 0.22);
    this.hutGeometry = new THREE.BoxGeometry(0.34, 0.55, 0.3);
    this.awningGeometry = new THREE.BoxGeometry(0.52, 0.07, 0.4);
    this.turnstileGeometry = new THREE.BoxGeometry(0.72, 0.06, 0.06);
    this.mastGeometry = new THREE.CylinderGeometry(0.018, 0.018, 0.34, 6);
    this.pennantGeometry = new THREE.ConeGeometry(0.07, 0.16, 3);
    this.platformGeometry = new THREE.BoxGeometry(0.92, 0.1, 0.92);
    this.canopyGeometry = new THREE.BoxGeometry(1.0, 0.07, 0.86);
    this.gateArmGeometry = new THREE.BoxGeometry(0.56, 0.05, 0.05);
    this.signGeometry = new THREE.BoxGeometry(0.34, 0.2, 0.05);
    this.geometries = [
      this.postGeometry, this.lintelGeometry, this.hutGeometry,
      this.awningGeometry, this.turnstileGeometry, this.mastGeometry,
      this.pennantGeometry, this.platformGeometry, this.canopyGeometry,
      this.gateArmGeometry, this.signGeometry,
    ];

    // --- Materials (matte toy-box standard, AGENTS.md §3) ---------------------
    const standard = (color: number): THREE.MeshStandardMaterial =>
      new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.1 });
    this.wallMaterial = standard(COLOR_BOOTH_WALL);
    this.darkMaterial = standard(COLOR_BOOTH_DARK);
    this.signMaterial = standard(COLOR_SIGN);
    this.entranceAccentMaterial = standard(COLOR_ENTRANCE_ACCENT);
    this.entranceRoofMaterial = standard(COLOR_ENTRANCE_ROOF);
    this.exitAccentMaterial = standard(COLOR_EXIT_ACCENT);
    this.exitRoofMaterial = standard(COLOR_EXIT_ROOF);
    this.materials = [
      this.wallMaterial, this.darkMaterial, this.signMaterial,
      this.entranceAccentMaterial, this.entranceRoofMaterial,
      this.exitAccentMaterial, this.exitRoofMaterial,
    ];

    this.group.add(this.boothGroup);
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Re-compose booth meshes iff the facility roster/positions changed since
   * the last pass (cheap signature over ids, rounded world coords, rotations).
   * @returns true when booth meshes were rebuilt.
   */
  refresh(view: RideParticleView): boolean {
    const facilities = view.getFacilityPositions();
    let signature = `${facilities.length}`;
    for (const facility of facilities) {
      signature +=
        `|${facility.rideId}:${facility.entranceExitId}` +
        `:${facility.entrance.x.toFixed(2)},${facility.entrance.y.toFixed(2)},${facility.entrance.z.toFixed(2)}` +
        `:${facility.exit.x.toFixed(2)},${facility.exit.y.toFixed(2)},${facility.exit.z.toFixed(2)}` +
        `:${facility.entranceRotation}/${facility.exitRotation}`;
    }
    if (signature === this.signature) return false;
    this.signature = signature;
    this.rebuild(facilities);
    return true;
  }

  dispose(): void {
    this.boothGroup.clear();
    this.group.clear();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
  }

  // ---------------------------------------------------------------------------
  // Build passes
  // ---------------------------------------------------------------------------

  private rebuild(facilities: readonly RideFacilityPosition[]): void {
    this.boothGroup.clear();
    for (const facility of facilities) {
      this.boothGroup.add(
        this.buildEntrance(facility),
        this.buildExit(facility),
      );
    }
  }

  /** Gateway ticket hut with banner, flag mast and turnstile bar (front −Z). */
  private buildEntrance(facility: RideFacilityPosition): THREE.Group {
    const booth = new THREE.Group();
    booth.name = `rideBooths.entrance.${facility.rideId}`;
    booth.position.set(
      facility.entrance.x,
      facility.entrance.y + BOOTH_LIFT,
      facility.entrance.z,
    );
    // Authored facing north; BuildRotation is clockwise from above.
    booth.rotation.y = -THREE.MathUtils.degToRad(facility.entranceRotation);

    const postWest = new THREE.Mesh(this.postGeometry, this.entranceAccentMaterial);
    postWest.position.set(-0.34, 0.475, 0);
    const postEast = new THREE.Mesh(this.postGeometry, this.entranceAccentMaterial);
    postEast.position.set(0.34, 0.475, 0);
    const lintel = new THREE.Mesh(this.lintelGeometry, this.entranceRoofMaterial);
    lintel.position.set(0, 1.03, 0);
    const sign = new THREE.Mesh(this.signGeometry, this.signMaterial);
    sign.position.set(0, 1.03, -0.14);
    // Ticket hut block on the west side of the tile (behind the gateway).
    const hut = new THREE.Mesh(this.hutGeometry, this.wallMaterial);
    hut.position.set(-0.28, 0.275, 0.3);
    const awning = new THREE.Mesh(this.awningGeometry, this.entranceAccentMaterial);
    awning.position.set(-0.28, 0.585, 0.28);
    awning.rotation.x = 0.22;
    // Turnstile bar across the guest-facing front at hip height.
    const turnstile = new THREE.Mesh(this.turnstileGeometry, this.darkMaterial);
    turnstile.position.set(0.08, 0.42, -0.42);
    // Pennant flag on the east post.
    const mast = new THREE.Mesh(this.mastGeometry, this.darkMaterial);
    mast.position.set(0.34, 1.29, 0);
    const pennant = new THREE.Mesh(this.pennantGeometry, this.entranceRoofMaterial);
    pennant.position.set(0.42, 1.36, 0);
    pennant.rotation.z = -Math.PI / 2;

    for (const mesh of [postWest, postEast, lintel, sign, hut, awning, turnstile, mast, pennant]) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
    booth.add(postWest, postEast, lintel, sign, hut, awning, turnstile, mast, pennant);
    return booth;
  }

  /** Open deboarding shed: platform, canopy columns, swung-open teal gate. */
  private buildExit(facility: RideFacilityPosition): THREE.Group {
    const booth = new THREE.Group();
    booth.name = `rideBooths.exit.${facility.rideId}`;
    booth.position.set(
      facility.exit.x,
      facility.exit.y + BOOTH_LIFT,
      facility.exit.z,
    );
    booth.rotation.y = -THREE.MathUtils.degToRad(facility.exitRotation);

    const platform = new THREE.Mesh(this.platformGeometry, this.darkMaterial);
    platform.position.set(0, 0.05, 0);
    const columnWest = new THREE.Mesh(this.postGeometry, this.exitAccentMaterial);
    columnWest.position.set(-0.38, 0.575, 0.12);
    const columnEast = new THREE.Mesh(this.postGeometry, this.exitAccentMaterial);
    columnEast.position.set(0.38, 0.575, 0.12);
    // Single sloped canopy (distinct from the entrance's flat banner lintel).
    const canopy = new THREE.Mesh(this.canopyGeometry, this.exitRoofMaterial);
    canopy.position.set(0, 1.09, 0.06);
    canopy.rotation.x = -0.16;
    // Gate arm hinged to the west post, swung open toward +X.
    const gateArm = new THREE.Mesh(this.gateArmGeometry, this.exitAccentMaterial);
    gateArm.position.set(-0.11, 0.42, -0.34);
    gateArm.rotation.y = 1.15;
    // EXIT sign slab on the front of the canopy.
    const sign = new THREE.Mesh(this.signGeometry, this.signMaterial);
    sign.position.set(0, 0.96, -0.36);

    for (const mesh of [platform, columnWest, columnEast, canopy, gateArm, sign]) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
    booth.add(platform, columnWest, columnEast, canopy, gateArm, sign);
    return booth;
  }
}
