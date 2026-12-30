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
 * 'to-stall', 'leaving') bob and waddle with a deterministic per-guest phase
 * and scale jitter (derived from the guest id — no `Math.random`), while
 * 'using-stall' guests stand still at their `heading`. Guest records are
 * strictly read-only; all state lives in instance matrices updated each
 * `refresh()` call.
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

export class GuestRenderer {
  readonly group = new THREE.Group();

  private readonly bodies: THREE.InstancedMesh;
  private readonly heads: THREE.InstancedMesh;
  private readonly bodyMaterial: THREE.MeshStandardMaterial;
  private readonly headMaterial: THREE.MeshStandardMaterial;

  /** Guest id painted into each instance slot's color (-1 = never painted). */
  private readonly paintedIds: Int32Array;

  /** Animation clock (sim seconds); drives bob/waddle phase. */
  private clock = 0;

  // Scratch state (no per-frame allocation).
  private readonly dummy = new THREE.Object3D();
  private readonly scratchColor = new THREE.Color();

  constructor(capacity: number = GUEST_MAX_COUNT) {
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
    const count = Math.min(list.length, this.paintedIds.length);
    let repainted = false;

    for (let i = 0; i < count; i++) {
      const guest = list[i];
      const x = guest.position.x;
      const y = guest.position.y;
      const z = guest.position.z;

      // Deterministic per-guest variation straight from the id.
      const phase = ((guest.id % 17) / 17) * Math.PI * 2;
      const scale =
        SCALE_MIN +
        SCALE_RANGE * (((guest.id * 2654435761) >>> 0) % 1000) / 1000;
      const moving = guest.state !== 'using-stall';
      const sway = moving ? Math.sin(this.clock * BOB_FREQUENCY + phase) : 0;
      const bob = sway * BOB_AMPLITUDE;
      // Models face north at yaw 0; BuildRotation is clockwise from above.
      const yaw =
        -THREE.MathUtils.degToRad(guest.heading) +
        sway * WADDLE_AMPLITUDE;

      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.setScalar(scale);

      this.dummy.position.set(x, y + BODY_Y * scale + bob, z);
      this.dummy.updateMatrix();
      this.bodies.setMatrixAt(i, this.dummy.matrix);

      this.dummy.position.set(x, y + HEAD_Y * scale + bob, z);
      this.dummy.updateMatrix();
      this.heads.setMatrixAt(i, this.dummy.matrix);

      if (this.paintedIds[i] !== guest.id) {
        this.paintedIds[i] = guest.id;
        // Golden-ratio hue spread keeps neighbours visually distinct.
        const hue = (guest.id * 0.6180339887498949) % 1;
        this.scratchColor.setHSL(hue, 0.55, 0.6);
        this.bodies.setColorAt(i, this.scratchColor);
        repainted = true;
      }
    }

    this.bodies.count = count;
    this.heads.count = count;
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
