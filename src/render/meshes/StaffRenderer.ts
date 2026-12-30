/**
 * StaffRenderer — animated instanced staff for the Milestone 6 diorama
 * (docs/TASKS_EXPANSION.md T6.2, AGENTS.md §2 Lane 2, §3 "Modern Toy-Box
 * Diorama").
 *
 * Draws every staff member from the read-only `StaffView` contract with a
 * handful of fixed-capacity (`STAFF_MAX_COUNT`, the contract's hard cap)
 * `THREE.InstancedMesh` part pools:
 *  - `bodies`: capsule torsos, per-instance matte uniform color — BLUE
 *    handymen vs RED mechanics (locked `StaffType` palette),
 *  - `heads`: skin-toned spheres,
 *  - `caps`: flat cap cylinders tinted to a darker uniform shade,
 *  - `broomHandles` / `broomHeads`: wooden shaft + straw brush, handyman only,
 *  - `wrenchHandles` / `wrenchHeads`: matte-steel shaft + open-end ring,
 *    mechanic only.
 *
 * Per-state animation (deterministic; no `Math.random` — phases derive from
 * the staff id like `GuestRenderer`):
 *  - `'patrolling'` / `'to-litter'` / `'to-repair'` walking states bob and
 *    waddle like guests and carry the tool at the side;
 *  - `'cleaning'` (handyman sweeping): the broom swings side-to-side in
 *    front of the body;
 *  - `'repairing'` (mechanic at the ride): the wrench ratchets with an
 *    oscillating twist about its shaft;
 *  - `'idle'`: static stance.
 * With `reducedMotion` (prefers-reduced-motion) all bob/waddle/sweep/ratchet
 * animation is suppressed and every staff member renders as a static figure
 * holding its tool.
 *
 * Staff records are strictly read-only (`StaffView`); all visual state lives
 * in instance matrices rebuilt every `refresh()`. Geometries/materials are
 * created once and disposed exactly once; steady-state frames allocate
 * nothing (scratch `Object3D`/`Color`/`Vector3`).
 */

import * as THREE from 'three';
import type { StaffView } from '../../core/types.ts';
import { STAFF_MAX_COUNT } from '../../core/types.ts';

// --- Proportions (guest-scale figures, slightly sturdier) ---------------------
/** Torso capsule center height above the staff ground Y. */
const BODY_Y = 0.24;
/** Head sphere center height above the staff ground Y. */
const HEAD_Y = 0.5;
/** Cap cylinder center height above the staff ground Y. */
const CAP_Y = 0.585;
/** Walk bob amplitude (world units) and angular frequency. */
const BOB_AMPLITUDE = 0.026;
const BOB_FREQUENCY = 8.0;
/** Waddle yaw sway (radians) added to the heading while walking. */
const WADDLE_AMPLITUDE = 0.12;
/** Broom sweep angular frequency and sideways amplitude while cleaning. */
const SWEEP_FREQUENCY = 5.2;
const SWEEP_AMPLITUDE = 0.55;
/** Wrench ratchet frequency and twist amplitude while repairing. */
const RATCHET_FREQUENCY = 9.5;
const RATCHET_AMPLITUDE = 0.9;

// --- Palette (AGENTS.md §3 toy-box matte; blue vs red uniforms) ---------------
const COLOR_HANDYMAN_BODY = 0x3b82f6;
const COLOR_MECHANIC_BODY = 0xef4444;
const COLOR_HANDYMAN_CAP = 0x1d4ed8;
const COLOR_MECHANIC_CAP = 0xb91c1c;
const COLOR_SKIN = 0xf2c193;
const COLOR_BROOM_SHAFT = 0x8c6d53;
const COLOR_BROOM_BRUSH = 0xeab308;
const COLOR_WRENCH = 0x9ca8b8;

const UP = new THREE.Vector3(0, 1, 0);

/** Golden-ratio hash of a staff id → [0, 1) (deterministic, no PRNG draws). */
function idHash(id: number): number {
  return (((id * 2654435761) >>> 0) % 10000) / 10000;
}

/** True while the member is mid-stride (bob/waddle states). */
function isWalking(state: string): boolean {
  return state === 'patrolling' || state === 'to-litter' || state === 'to-repair';
}

export class StaffRenderer {
  readonly group = new THREE.Group();

  private readonly bodies: THREE.InstancedMesh;
  private readonly heads: THREE.InstancedMesh;
  private readonly caps: THREE.InstancedMesh;
  private readonly broomHandles: THREE.InstancedMesh;
  private readonly broomHeads: THREE.InstancedMesh;
  private readonly wrenchHandles: THREE.InstancedMesh;
  private readonly wrenchHeads: THREE.InstancedMesh;

  private readonly bodyMaterial: THREE.MeshStandardMaterial;
  private readonly capMaterial: THREE.MeshStandardMaterial;

  private readonly geometries: readonly THREE.BufferGeometry[];
  private readonly materials: readonly THREE.Material[];

  /** Suppresses bob/waddle/sweep/ratchet animation (prefers-reduced-motion). */
  private readonly reducedMotion: boolean;

  /** Capacity of every part pool (STAFF_MAX_COUNT by contract). */
  private readonly capacity: number;

  /** Staff id painted into each shared-body slot (-1 = never painted). */
  private readonly paintedIds: Int32Array;

  /** Visual animation clock (seconds); drives sweep/ratchet/bob phases. */
  private clock = 0;

  // Scratch state (no per-frame allocation).
  private readonly dummy = new THREE.Object3D();
  private readonly scratchColor = new THREE.Color();
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly handPos = new THREE.Vector3();
  private readonly toolDir = new THREE.Vector3();

  constructor(capacity: number = STAFF_MAX_COUNT, reducedMotion = false) {
    this.reducedMotion = reducedMotion;
    const slots = Math.max(1, Math.floor(capacity));
    this.capacity = slots;
    this.paintedIds = new Int32Array(slots).fill(-1);

    // --- Geometries (created once, disposed once) -----------------------------
    const bodyGeometry = new THREE.CapsuleGeometry(0.115, 0.22, 3, 8);
    const headGeometry = new THREE.SphereGeometry(0.09, 10, 8);
    const capGeometry = new THREE.CylinderGeometry(0.102, 0.112, 0.055, 8);
    const broomHandleGeometry = new THREE.CylinderGeometry(0.02, 0.02, 0.6, 6);
    const broomHeadGeometry = new THREE.BoxGeometry(0.17, 0.13, 0.09);
    const wrenchHandleGeometry = new THREE.BoxGeometry(0.045, 0.28, 0.045);
    const wrenchHeadGeometry = new THREE.TorusGeometry(0.05, 0.02, 6, 10);
    this.geometries = [
      bodyGeometry, headGeometry, capGeometry, broomHandleGeometry,
      broomHeadGeometry, wrenchHandleGeometry, wrenchHeadGeometry,
    ];

    // --- Materials (matte toy-box standard, AGENTS.md §3) ---------------------
    const standard = (
      color: number,
      metalness = 0.1,
      roughness = 0.75,
    ): THREE.MeshStandardMaterial =>
      new THREE.MeshStandardMaterial({ color, roughness, metalness });
    // Body/cap materials stay white so per-instance uniform colors tint
    // predictably (blue handyman vs red mechanic).
    this.bodyMaterial = standard(0xffffff);
    this.capMaterial = standard(0xffffff);
    const headMaterial = standard(COLOR_SKIN);
    const broomShaftMaterial = standard(COLOR_BROOM_SHAFT);
    const broomBrushMaterial = standard(COLOR_BROOM_BRUSH);
    const wrenchMaterial = standard(COLOR_WRENCH, 0.55, 0.4);
    this.materials = [
      this.bodyMaterial, this.capMaterial, headMaterial,
      broomShaftMaterial, broomBrushMaterial, wrenchMaterial,
    ];

    const makeMesh = (
      geometry: THREE.BufferGeometry,
      material: THREE.Material,
      name: string,
    ): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(geometry, material, slots);
      mesh.name = name;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = true;
      // Staff and their tools move across the map every frame.
      mesh.frustumCulled = false;
      mesh.count = 0;
      return mesh;
    };

    this.bodies = makeMesh(bodyGeometry, this.bodyMaterial, 'staff.bodies');
    this.heads = makeMesh(headGeometry, headMaterial, 'staff.heads');
    this.caps = makeMesh(capGeometry, this.capMaterial, 'staff.caps');
    this.broomHandles = makeMesh(broomHandleGeometry, broomShaftMaterial, 'staff.broomHandles');
    this.broomHeads = makeMesh(broomHeadGeometry, broomBrushMaterial, 'staff.broomHeads');
    this.wrenchHandles = makeMesh(wrenchHandleGeometry, wrenchMaterial, 'staff.wrenchHandles');
    this.wrenchHeads = makeMesh(wrenchHeadGeometry, wrenchMaterial, 'staff.wrenchHeads');

    // Paint slots once so `instanceColor` exists on the tinted pools before
    // the first render (values are refreshed per staff id afterwards).
    for (let i = 0; i < slots; i++) {
      this.bodies.setColorAt(i, this.scratchColor.setHex(COLOR_HANDYMAN_BODY));
      this.caps.setColorAt(i, this.scratchColor.setHex(COLOR_HANDYMAN_CAP));
    }

    this.group.name = 'staff';
    this.group.add(
      this.bodies, this.heads, this.caps,
      this.broomHandles, this.broomHeads,
      this.wrenchHandles, this.wrenchHeads,
    );
  }

  // ---------------------------------------------------------------------------
  // Frame refresh
  // ---------------------------------------------------------------------------

  /**
   * Reposition/recolor every staff instance from the read-only view and
   * advance the animation clock. Call once per rendered frame.
   */
  refresh(view: StaffView, dt: number): void {
    this.clock += Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0;

    const list = view.getStaff();
    const capacity = this.capacity;
    let slot = 0;
    let broomSlot = 0;
    let wrenchSlot = 0;
    let repainted = false;

    for (let i = 0; i < list.length && slot < capacity; i++) {
      const member = list[i];
      const handyman = member.type === 'handyman';
      const x = member.position.x;
      const y = member.position.y;
      const z = member.position.z;

      const phase = idHash(member.id) * Math.PI * 2;
      const walking = isWalking(member.state);
      const animate = !this.reducedMotion;
      const sway = animate && walking ? Math.sin(this.clock * BOB_FREQUENCY + phase) : 0;
      const bob = sway * BOB_AMPLITUDE;
      // Models face north at yaw 0; BuildRotation is clockwise from above.
      const yaw = -THREE.MathUtils.degToRad(member.heading) + sway * WADDLE_AMPLITUDE;

      // --- Torso / head / cap --------------------------------------------------
      this.dummy.quaternion.identity();
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.setScalar(1);

      this.dummy.position.set(x, y + BODY_Y + bob, z);
      this.dummy.updateMatrix();
      this.bodies.setMatrixAt(slot, this.dummy.matrix);

      this.dummy.position.set(x, y + HEAD_Y + bob, z);
      this.dummy.updateMatrix();
      this.heads.setMatrixAt(slot, this.dummy.matrix);

      this.dummy.position.set(x, y + CAP_Y + bob, z);
      this.dummy.updateMatrix();
      this.caps.setMatrixAt(slot, this.dummy.matrix);

      if (this.paintedIds[slot] !== member.id) {
        this.paintedIds[slot] = member.id;
        this.scratchColor.setHex(handyman ? COLOR_HANDYMAN_BODY : COLOR_MECHANIC_BODY);
        this.bodies.setColorAt(slot, this.scratchColor);
        this.scratchColor.setHex(handyman ? COLOR_HANDYMAN_CAP : COLOR_MECHANIC_CAP);
        this.caps.setColorAt(slot, this.scratchColor);
        repainted = true;
      }
      slot += 1;

      // Facing/right vectors for tool placement (model-space convention:
      // forward = north at yaw 0; right = east when facing north).
      const yawOnly = -THREE.MathUtils.degToRad(member.heading);
      this.forward.set(-Math.sin(yawOnly), 0, -Math.cos(yawOnly));
      this.right.set(-this.forward.z, 0, this.forward.x);

      if (handyman) {
        if (broomSlot < capacity) {
          this.placeBroom(member.state, x, y + bob, z, phase, animate, broomSlot);
          broomSlot += 1;
        }
      } else if (wrenchSlot < capacity) {
        this.placeWrench(member.state, x, y + bob, z, phase, animate, wrenchSlot);
        wrenchSlot += 1;
      }
    }

    this.bodies.count = slot;
    this.heads.count = slot;
    this.caps.count = slot;
    this.broomHandles.count = broomSlot;
    this.broomHeads.count = broomSlot;
    this.wrenchHandles.count = wrenchSlot;
    this.wrenchHeads.count = wrenchSlot;

    for (const mesh of [
      this.bodies, this.heads, this.caps,
      this.broomHandles, this.broomHeads,
      this.wrenchHandles, this.wrenchHeads,
    ]) {
      mesh.visible = mesh.count > 0;
      if (mesh.count > 0) mesh.instanceMatrix.needsUpdate = true;
    }
    if (repainted) {
      if (this.bodies.instanceColor) this.bodies.instanceColor.needsUpdate = true;
      if (this.caps.instanceColor) this.caps.instanceColor.needsUpdate = true;
    }
  }

  dispose(): void {
    this.group.clear();
    for (const mesh of [
      this.bodies, this.heads, this.caps,
      this.broomHandles, this.broomHeads,
      this.wrenchHandles, this.wrenchHeads,
    ]) {
      mesh.dispose();
    }
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
  }

  // ---------------------------------------------------------------------------
  // Tool rigging (scratch-vector only; no allocation)
  // ---------------------------------------------------------------------------

  /**
   * Handyman broom: shaft gripped at the right hand, angled down-forward;
   * while `'cleaning'` the shaft sweeps side-to-side in front of the body and
   * the brush tracks the shaft tip near the ground.
   */
  private placeBroom(
    state: string,
    x: number,
    y: number,
    z: number,
    phase: number,
    animate: boolean,
    slot: number,
  ): void {
    const sweeping = animate && state === 'cleaning';
    const sweep = sweeping
      ? Math.sin(this.clock * SWEEP_FREQUENCY + phase) * SWEEP_AMPLITUDE
      : 0.18; // resting forward-outward angle while walking / idle

    // Hand near the right hip, slightly forward.
    this.handPos.set(
      x + this.right.x * 0.22 + this.forward.x * 0.14,
      y + 0.36,
      z + this.right.z * 0.22 + this.forward.z * 0.14,
    );
    // Shaft direction: mostly down, forward, swept sideways while cleaning.
    this.toolDir
      .copy(this.forward)
      .multiplyScalar(0.5)
      .addScaledVector(this.right, sweep)
      .addScaledVector(UP, -1.15)
      .normalize();

    this.writeToolInstance(this.broomHandles, this.handPos, this.toolDir, 0.3, 0, slot);
    this.writeToolInstance(this.broomHeads, this.handPos, this.toolDir, 0.63, 0, slot);
  }

  /**
   * Mechanic wrench: held up in front at chest height; while `'repairing'`
   * the wrench ratchets with an oscillating twist about its own shaft.
   */
  private placeWrench(
    state: string,
    x: number,
    y: number,
    z: number,
    phase: number,
    animate: boolean,
    slot: number,
  ): void {
    const repairing = animate && state === 'repairing';
    const twist = repairing
      ? Math.sin(this.clock * RATCHET_FREQUENCY + phase) * RATCHET_AMPLITUDE
      : 0;
    const lift = repairing
      ? 0.6 + 0.15 * Math.cos(this.clock * RATCHET_FREQUENCY + phase)
      : 0.6;

    this.handPos.set(
      x + this.right.x * 0.18 + this.forward.x * 0.2,
      y + 0.4,
      z + this.right.z * 0.18 + this.forward.z * 0.2,
    );
    this.toolDir
      .copy(this.forward)
      .multiplyScalar(0.55)
      .addScaledVector(UP, lift)
      .addScaledVector(this.right, 0.2)
      .normalize();

    this.writeToolInstance(this.wrenchHandles, this.handPos, this.toolDir, 0.16, twist, slot);
    this.writeToolInstance(this.wrenchHeads, this.handPos, this.toolDir, 0.36, twist, slot);
  }

  /**
   * Compose one tool instance: orient the geometry's local +Y along `dir`,
   * spin by `twist` about the shaft, and place the mesh center at
   * `hand + dir * along`.
   */
  private writeToolInstance(
    mesh: THREE.InstancedMesh,
    hand: THREE.Vector3,
    dir: THREE.Vector3,
    along: number,
    twist: number,
    slot: number,
  ): void {
    this.dummy.quaternion.identity();
    this.dummy.position.copy(hand).addScaledVector(dir, along);
    this.dummy.quaternion.setFromUnitVectors(UP, dir);
    if (twist !== 0) this.dummy.rotateY(twist);
    this.dummy.scale.setScalar(1);
    this.dummy.updateMatrix();
    mesh.setMatrixAt(slot, this.dummy.matrix);
  }
}
