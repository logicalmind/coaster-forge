/**
 * GuestRenderer — animated instanced guests for the diorama
 * (docs/SPEC.md §4, AGENTS.md §2 Lane 2).
 *
 * Draws every guest from the read-only `GuestView` contract with TWO
 * InstancedMeshes of fixed capacity (`GUEST_MAX_COUNT`, the contract's hard
 * cap and safe renderer capacity):
 *  - `bodies`: capsule torsos, per-guest matte color via `setColorAt`
 *    (deterministic golden-ratio hue from the guest id),
 *  - `heads`: skin-toned spheres.
 *
 * Per-frame animation: guests in moving states ('entering', 'wandering',
 * 'to-stall', 'leaving', 'to-ride') bob and waddle with a deterministic
 * per-guest phase and scale jitter (derived from the guest id — no
 * `Math.random`), while 'using-stall' guests stand still at their `heading`.
 * Guest records are strictly read-only; all state lives in instance matrices
 * updated each `refresh()` call.
 *
 * Milestone 4 ride states (see `GuestState`):
 *  - 'riding' guests are ON the train (their contract position is the entrance
 *    access tile, which would render them standing on the path/booths), so
 *    they are HIDDEN entirely — instance slots are compaction-packed so the
 *    remaining guests never leave stale matrices behind;
 *  - 'in-queue' / 'boarding' guests are contractually frozen at the entrance
 *    access tile CENTRE — all stacked on one point — so they render stationary
 *    with a deterministic golden-angle radial spread driven by
 *    `queuePosition` / `boardingSlot`, reading as a small queue crowd;
 *  - 'to-ride' guests are walking, so they animate like 'wandering'.
 * With `reducedMotion` (prefers-reduced-motion), bob/waddle animation is
 * suppressed and every guest renders as a static figure.
 *
 * All geometries/materials are created once and disposed once in `dispose()`;
 * `curbs`-style rebuilds never occur, so steady-state frames allocate nothing.
 */

import * as THREE from 'three';
import type { GuestView } from '../../core/types.ts';
import { GUEST_MAX_COUNT } from '../../core/types.ts';

/** Head sphere center height above the guest's ground Y (unscaled). */
const HEAD_Y = 0.46;
/** Capsule torso center height above the guest's ground Y (unscaled). */
const BODY_Y = 0.21;
/** Bob amplitude (world units) and angular frequency while moving. */
const BOB_AMPLITUDE = 0.028;
const BOB_FREQUENCY = 8.5;
/** Waddle yaw sway (radians) added to the heading while moving. */
const WADDLE_AMPLITUDE = 0.14;
/** Per-guest scale jitter range (deterministic from id). */
const SCALE_MIN = 0.9;
const SCALE_RANGE = 0.2;

const SKIN_COLOR = 0xf2c193;

/** Golden angle (radians) for the deterministic queue crowd spread. */
const GOLDEN_ANGLE = 2.399963229728653;

export class GuestRenderer {
  readonly group = new THREE.Group();

  private readonly bodies: THREE.InstancedMesh;
  private readonly heads: THREE.InstancedMesh;
  private readonly bodyMaterial: THREE.MeshStandardMaterial;
  private readonly headMaterial: THREE.MeshStandardMaterial;

  /** Suppresses bob/waddle animation (prefers-reduced-motion). */
  private readonly reducedMotion: boolean;

  /** Guest id painted into each instance slot's color (-1 = never painted). */
  private readonly paintedIds: Int32Array;

  /** Animation clock (sim seconds); drives bob/waddle phase. */
  private clock = 0;

  // Scratch state (no per-frame allocation).
  private readonly dummy = new THREE.Object3D();
  private readonly scratchColor = new THREE.Color();

  constructor(capacity: number = GUEST_MAX_COUNT, reducedMotion = false) {
    this.reducedMotion = reducedMotion;
    const slots = Math.max(1, Math.floor(capacity));

    const bodyGeometry = new THREE.CapsuleGeometry(0.11, 0.2, 3, 8);
    const headGeometry = new THREE.SphereGeometry(0.09, 10, 8);
    // Torso material is white so per-instance colors tint predictably.
    this.bodyMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.75,
      metalness: 0.1,
    });
    this.headMaterial = new THREE.MeshStandardMaterial({
      color: SKIN_COLOR,
      roughness: 0.75,
      metalness: 0.1,
    });

    this.bodies = new THREE.InstancedMesh(bodyGeometry, this.bodyMaterial, slots);
    this.heads = new THREE.InstancedMesh(headGeometry, this.headMaterial, slots);
    for (const mesh of [this.bodies, this.heads]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = true;
      mesh.count = 0;
      // Guests move across the map every frame; skip stale-bounds culling.
      mesh.frustumCulled = false;
    }
    this.bodies.name = 'guests.bodies';
    this.heads.name = 'guests.heads';

    // Paint slots once so `instanceColor` exists before the first render.
    for (let i = 0; i < slots; i++) this.bodies.setColorAt(i, this.scratchColor.setHex(SKIN_COLOR));
    this.paintedIds = new Int32Array(slots).fill(-1);

    this.group.name = 'guests';
    this.group.add(this.bodies, this.heads);
  }

  /**
   * Reposition/recolor all instances from the guest view and advance the
   * animation clock. Call once per rendered frame.
   */
  refresh(guests: GuestView, dt: number): void {
    this.clock += Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0;

    const list = guests.getGuests();
    const capacity = this.paintedIds.length;
    let slot = 0;
    let repainted = false;

    for (let i = 0; i < list.length && slot < capacity; i++) {
      const guest = list[i];
      // 'riding' guests are aboard the train — never draw them standing on
      // the path at the (frozen) entrance-access position. Skipping WITHOUT
      // consuming an instance slot compaction-packs the visible guests.
      if (guest.state === 'riding') continue;

      // M4: queue/boarding guests are frozen at one access-tile centre; fan
      // them into a small deterministic crowd so they read as people waiting.
      let offsetX = 0;
      let offsetZ = 0;
      if (guest.state === 'in-queue' || guest.state === 'boarding') {
        const spread = guest.queuePosition ?? guest.boardingSlot ?? 0;
        const angle = spread * GOLDEN_ANGLE + guest.id * 0.61;
        const radius = 0.1 + 0.02 * spread;
        offsetX = Math.cos(angle) * radius;
        offsetZ = Math.sin(angle) * radius;
      }

      const x = guest.position.x + offsetX;
      const y = guest.position.y;
      const z = guest.position.z + offsetZ;

      // Deterministic per-guest variation straight from the id.
      const phase = ((guest.id % 17) / 17) * Math.PI * 2;
      const scale =
        SCALE_MIN +
        SCALE_RANGE * (((guest.id * 2654435761) >>> 0) % 1000) / 1000;
      const moving =
        guest.state !== 'using-stall' &&
        guest.state !== 'in-queue' &&
        guest.state !== 'boarding';
      const animate = moving && !this.reducedMotion;
      const sway = animate ? Math.sin(this.clock * BOB_FREQUENCY + phase) : 0;
      const bob = sway * BOB_AMPLITUDE;
      // Models face north at yaw 0; BuildRotation is clockwise from above.
      const yaw =
        -THREE.MathUtils.degToRad(guest.heading) +
        sway * WADDLE_AMPLITUDE;

      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.setScalar(scale);

      this.dummy.position.set(x, y + BODY_Y * scale + bob, z);
      this.dummy.updateMatrix();
      this.bodies.setMatrixAt(slot, this.dummy.matrix);

      this.dummy.position.set(x, y + HEAD_Y * scale + bob, z);
      this.dummy.updateMatrix();
      this.heads.setMatrixAt(slot, this.dummy.matrix);

      if (this.paintedIds[slot] !== guest.id) {
        this.paintedIds[slot] = guest.id;
        // Golden-ratio hue spread keeps neighbours visually distinct.
        const hue = (guest.id * 0.6180339887498949) % 1;
        this.scratchColor.setHSL(hue, 0.55, 0.6);
        this.bodies.setColorAt(slot, this.scratchColor);
        repainted = true;
      }
      slot += 1;
    }

    this.bodies.count = slot;
    this.heads.count = slot;
    this.bodies.instanceMatrix.needsUpdate = true;
    this.heads.instanceMatrix.needsUpdate = true;
    if (repainted && this.bodies.instanceColor) {
      this.bodies.instanceColor.needsUpdate = true;
    }
  }

  dispose(): void {
    this.group.clear();
    this.bodies.geometry.dispose();
    this.heads.geometry.dispose();
    this.bodyMaterial.dispose();
    this.headMaterial.dispose();
    this.bodies.dispose();
    this.heads.dispose();
  }
}
