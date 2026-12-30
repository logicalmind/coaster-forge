/**
 * SceneryRenderer — procedural M5 scenery for the diorama
 * (docs/TASKS_EXPANSION.md T5.2, AGENTS.md §3 "Modern Toy-Box Diorama").
 *
 * Consumes ONLY the read-only `SceneryView` contract (structurally narrowed
 * from the map by `SceneManager`) plus the read-only `WorldMap` surface for
 * tile elevation grounding. Nothing here mutates core state.
 *
 * Models (all pure Three.js primitives, zero external assets):
 *  - `tree_pine`:  trunk + triple stacked conifer cone, flat-shaded;
 *  - `tree_oak`:   trunk + low-poly icosphere crown, flat-shaded;
 *  - `fountain`:   stone basin + translucent #38bdf8 water disc + animated
 *                  central jet and four side jets (bobbing scale, hidden
 *                  under `prefers-reduced-motion`);
 *  - `bench`:      slatted seat + backrest + legs, front faces `rotation`
 *                  (the bench's `serviceTile` direction, like a stall);
 *  - `lamp`:       post + emissive warm head (no extra light sources; the
 *                  emissive material keeps the shadow rig cheap).
 *
 * Resource strategy mirrors `RideBoothsMesh`: every geometry and material is
 * created ONCE in the constructor and reused forever; `refresh()` only
 * re-composes lightweight `THREE.Mesh` wrappers when the scenery signature
 * (ids/types/tiles/rotations + map revision) actually changes, and
 * `dispose()` releases every GPU resource exactly once.
 *
 * Deterministic cosmetic variety (crown size / yaw) is derived from the
 * entity id via a golden-ratio hash — never `Math.random` (matches the
 * GuestRenderer convention).
 */

import * as THREE from 'three';
import type {
  SceneryType,
  SceneryView,
  WorldMap as WorldMapContract,
} from '../../core/types.ts';
import { ELEVATION_UNIT } from '../../core/types.ts';

// Palette (AGENTS.md §3) --------------------------------------------------------
const COLOR_TRUNK = 0x8c6d53;
const COLOR_PINE = 0x2f7d4f;
const COLOR_OAK = 0x56b870;
const COLOR_WATER = 0x38bdf8;
const COLOR_STONE = 0xe2e8f0;
const COLOR_WOOD = 0xb08968;
const COLOR_LAMP_POST = 0x334155;
const COLOR_LAMP_HEAD = 0xfde68a;

/** Bench front is authored toward north (−Z); BuildRotation is CW from above. */
function facingYaw(rotation: number): number {
  return -THREE.MathUtils.degToRad(rotation);
}

/** Deterministic [0,1) hash of an entity id (golden ratio, no PRNG draws). */
function idHash(id: number): number {
  return (((id * 2654435761) >>> 0) % 10000) / 10000;
}

/** One animated fountain water piece registered for the per-frame pulse. */
interface JetRef {
  readonly mesh: THREE.Mesh;
  readonly phase: number;
  readonly baseScaleY: number;
}

export class SceneryRenderer {
  readonly group = new THREE.Group();

  /** Rebuilt (meshes only) when the scenery signature changes. */
  private readonly sceneryGroup = new THREE.Group();

  /** Stable GPU resources, disposed exactly once. */
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  private readonly trunkMaterial: THREE.MeshStandardMaterial;
  private readonly pineMaterial: THREE.MeshStandardMaterial;
  private readonly oakMaterial: THREE.MeshStandardMaterial;
  private readonly waterMaterial: THREE.MeshStandardMaterial;
  private readonly stoneMaterial: THREE.MeshStandardMaterial;
  private readonly woodMaterial: THREE.MeshStandardMaterial;
  private readonly lampPostMaterial: THREE.MeshStandardMaterial;
  private readonly lampHeadMaterial: THREE.MeshStandardMaterial;

  // Shared part geometries (unit-ish primitives composed per item).
  private readonly trunkGeometry: THREE.CylinderGeometry;
  private readonly pineConeGeometry: THREE.ConeGeometry;
  private readonly oakCrownGeometry: THREE.IcosahedronGeometry;
  private readonly basinGeometry: THREE.CylinderGeometry;
  private readonly waterDiscGeometry: THREE.CircleGeometry;
  private readonly jetGeometry: THREE.CylinderGeometry;
  private readonly seatGeometry: THREE.BoxGeometry;
  private readonly backGeometry: THREE.BoxGeometry;
  private readonly benchLegGeometry: THREE.BoxGeometry;
  private readonly lampPostGeometry: THREE.CylinderGeometry;
  private readonly lampHeadGeometry: THREE.BoxGeometry;

  /** Animated fountain jets from the current build pass. */
  private jets: JetRef[] = [];

  /** Serialized scenery state; '' forces the first rebuild. */
  private signature = '';
  /** Last map INSTANCE seen (guards in-place park replacement at equal revision). */
  private sourceMap: WorldMapContract | null = null;
  /** Animation clock for the water-jet pulse (visual only). */
  private clock = 0;
  /** `prefers-reduced-motion` snapshot (suppresses the jet pulse). */
  private readonly reducedMotion: boolean;

  constructor(reducedMotion = false) {
    this.reducedMotion = reducedMotion;
    this.group.name = 'scenery';
    this.sceneryGroup.name = 'scenery.items';
    this.group.add(this.sceneryGroup);

    // --- Geometries (created once) -------------------------------------------
    this.trunkGeometry = new THREE.CylinderGeometry(0.06, 0.09, 0.4, 6);
    this.trunkGeometry.translate(0, 0.2, 0);
    this.pineConeGeometry = new THREE.ConeGeometry(0.34, 0.5, 7);
    this.oakCrownGeometry = new THREE.IcosahedronGeometry(0.32, 0);
    this.basinGeometry = new THREE.CylinderGeometry(0.4, 0.44, 0.16, 12);
    this.basinGeometry.translate(0, 0.08, 0);
    this.waterDiscGeometry = new THREE.CircleGeometry(0.33, 12);
    this.waterDiscGeometry.rotateX(-Math.PI / 2);
    this.jetGeometry = new THREE.CylinderGeometry(0.035, 0.06, 0.34, 6);
    this.jetGeometry.translate(0, 0.17, 0);
    this.seatGeometry = new THREE.BoxGeometry(0.72, 0.06, 0.26);
    this.backGeometry = new THREE.BoxGeometry(0.72, 0.22, 0.05);
    this.benchLegGeometry = new THREE.BoxGeometry(0.06, 0.24, 0.22);
    this.lampPostGeometry = new THREE.CylinderGeometry(0.03, 0.045, 0.9, 6);
    this.lampPostGeometry.translate(0, 0.45, 0);
    this.lampHeadGeometry = new THREE.BoxGeometry(0.14, 0.12, 0.14);
    this.geometries.push(
      this.trunkGeometry, this.pineConeGeometry, this.oakCrownGeometry,
      this.basinGeometry, this.waterDiscGeometry, this.jetGeometry,
      this.seatGeometry, this.backGeometry, this.benchLegGeometry,
      this.lampPostGeometry, this.lampHeadGeometry,
    );

    // --- Materials (matte toy-box standard, AGENTS.md §3) ---------------------
    const standard = (color: number): THREE.MeshStandardMaterial =>
      new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.1 });
    this.trunkMaterial = standard(COLOR_TRUNK);
    this.pineMaterial = standard(COLOR_PINE);
    this.pineMaterial.flatShading = true;
    this.oakMaterial = standard(COLOR_OAK);
    this.oakMaterial.flatShading = true;
    this.waterMaterial = standard(COLOR_WATER);
    this.waterMaterial.transparent = true;
    this.waterMaterial.opacity = 0.85;
    this.stoneMaterial = standard(COLOR_STONE);
    this.woodMaterial = standard(COLOR_WOOD);
    this.lampPostMaterial = standard(COLOR_LAMP_POST);
    this.lampHeadMaterial = standard(COLOR_LAMP_HEAD);
    this.lampHeadMaterial.emissive = new THREE.Color(COLOR_LAMP_HEAD);
    this.lampHeadMaterial.emissiveIntensity = 0.9;
    this.materials.push(
      this.trunkMaterial, this.pineMaterial, this.oakMaterial,
      this.waterMaterial, this.stoneMaterial, this.woodMaterial,
      this.lampPostMaterial, this.lampHeadMaterial,
    );
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Re-compose scenery meshes iff the roster/positions changed since the last
   * pass, then advance the fountain-jet pulse.
   *
   * @param view read-only scenery view (never mutated)
   * @param map  read-only map (tile elevations; never mutated)
   * @param dt   frame delta in seconds (visual pulse only)
   * @returns true when scenery meshes were rebuilt this frame.
   */
  refresh(view: SceneryView, map: WorldMapContract, dt: number): boolean {
    this.clock += Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0;

    let signature = `${map.revision}`;
    for (const item of view.getScenery()) {
      signature += `|${item.id}:${item.type}:${item.pos.x},${item.pos.z}:${item.rotation}`;
    }
    let rebuilt = false;
    // A swapped map INSTANCE forces a rebuild even at an equal revision +
    // identical roster signature (terrain heights may differ after an
    // in-place park replacement / save-load hydration).
    if (signature !== this.signature || map !== this.sourceMap) {
      this.signature = signature;
      this.sourceMap = map;
      this.rebuild(view, map);
      rebuilt = true;
    }
    this.animateJets();
    return rebuilt;
  }

  dispose(): void {
    this.sceneryGroup.clear();
    this.group.clear();
    this.jets = [];
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
  }

  // ---------------------------------------------------------------------------
  // Build pass
  // ---------------------------------------------------------------------------

  private rebuild(view: SceneryView, map: WorldMapContract): void {
    this.sceneryGroup.clear();
    this.jets = [];
    for (const item of view.getScenery()) {
      const elevation = map.getTileElevation(item.pos.x, item.pos.z) ?? 0;
      const group = this.buildItem(item.id, item.type, item.rotation);
      group.position.set(item.pos.x + 0.5, elevation * ELEVATION_UNIT, item.pos.z + 0.5);
      this.sceneryGroup.add(group);
    }
  }

  /** One scenery item authored around a tile centre, front toward −Z. */
  private buildItem(
    id: number,
    type: SceneryType,
    rotation: number,
  ): THREE.Group {
    const group = new THREE.Group();
    group.name = `scenery.${type}.${id}`;
    // Benches are functional (front = serviceTile); the rest is cosmetic yaw:
    // deterministic id-derived extra yaw for organic tree/lamp placement.
    group.rotation.y =
      type === 'bench' ? facingYaw(rotation) : facingYaw(rotation) + idHash(id) * Math.PI;

    switch (type) {
      case 'tree_pine':
        this.buildPine(group, id);
        break;
      case 'tree_oak':
        this.buildOak(group, id);
        break;
      case 'fountain':
        this.buildFountain(group, id);
        break;
      case 'bench':
        this.buildBench(group);
        break;
      case 'lamp':
        this.buildLamp(group);
        break;
    }
    return group;
  }

  private buildPine(group: THREE.Group, id: number): void {
    const trunk = new THREE.Mesh(this.trunkGeometry, this.trunkMaterial);
    group.add(trunk);
    const scale = 0.85 + idHash(id) * 0.35;
    let y = 0.42;
    for (let tier = 0; tier < 3; tier++) {
      const cone = new THREE.Mesh(this.pineConeGeometry, this.pineMaterial);
      const tierScale = (1 - tier * 0.24) * scale;
      cone.position.set(0, y + 0.25 * tierScale, 0);
      cone.scale.setScalar(tierScale);
      cone.rotation.y = tier * 0.7;
      group.add(cone);
      y += 0.24 * tierScale;
    }
    this.shadow(group);
  }

  private buildOak(group: THREE.Group, id: number): void {
    const trunk = new THREE.Mesh(this.trunkGeometry, this.trunkMaterial);
    trunk.scale.y = 1.15;
    group.add(trunk);
    const scale = 0.85 + idHash(id) * 0.4;
    const crown = new THREE.Mesh(this.oakCrownGeometry, this.oakMaterial);
    crown.position.set(0, 0.55 + scale * 0.25, 0);
    crown.scale.set(scale * 1.15, scale, scale * 1.15);
    crown.rotation.set(idHash(id + 7) * 1.3, idHash(id + 13) * Math.PI, 0);
    group.add(crown);
    this.shadow(group);
  }

  private buildFountain(group: THREE.Group, id: number): void {
    const basin = new THREE.Mesh(this.basinGeometry, this.stoneMaterial);
    group.add(basin);
    const water = new THREE.Mesh(this.waterDiscGeometry, this.waterMaterial);
    water.position.y = 0.14;
    group.add(water);

    // Central jet (taller) + four side jets at the cardinal points.
    const center = new THREE.Mesh(this.jetGeometry, this.waterMaterial);
    center.position.set(0, 0.16, 0);
    center.scale.set(1.3, 1.4, 1.3);
    group.add(center);
    this.registerJet(center, id, 1.4);
    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI * 2;
      const jet = new THREE.Mesh(this.jetGeometry, this.waterMaterial);
      jet.position.set(Math.cos(angle) * 0.2, 0.16, Math.sin(angle) * 0.2);
      group.add(jet);
      this.registerJet(jet, id * 5 + i, 1);
    }
    this.shadow(group);
  }

  private buildBench(group: THREE.Group): void {
    const seat = new THREE.Mesh(this.seatGeometry, this.woodMaterial);
    seat.position.set(0, 0.27, 0);
    const back = new THREE.Mesh(this.backGeometry, this.woodMaterial);
    // Front faces north (−Z): the backrest sits on the south edge.
    back.position.set(0, 0.42, 0.11);
    const legWest = new THREE.Mesh(this.benchLegGeometry, this.lampPostMaterial);
    legWest.position.set(-0.3, 0.12, 0);
    const legEast = new THREE.Mesh(this.benchLegGeometry, this.lampPostMaterial);
    legEast.position.set(0.3, 0.12, 0);
    group.add(seat, back, legWest, legEast);
    this.shadow(group);
  }

  private buildLamp(group: THREE.Group): void {
    const post = new THREE.Mesh(this.lampPostGeometry, this.lampPostMaterial);
    const head = new THREE.Mesh(this.lampHeadGeometry, this.lampHeadMaterial);
    head.position.set(0, 0.98, 0);
    group.add(post, head);
    this.shadow(group);
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private registerJet(mesh: THREE.Mesh, seed: number, baseScaleY: number): void {
    this.jets.push({ mesh, phase: idHash(seed) * Math.PI * 2, baseScaleY });
  }

  /** Subtle vertical bob of the fountain jets (skipped for reduced motion). */
  private animateJets(): void {
    if (this.reducedMotion || this.jets.length === 0) return;
    for (const jet of this.jets) {
      const pulse = 1 + 0.18 * Math.sin(this.clock * 5.5 + jet.phase);
      jet.mesh.scale.y = jet.baseScaleY * pulse;
    }
  }

  private shadow(group: THREE.Group): void {
    for (const mesh of group.children) {
      if (!(mesh as THREE.Mesh).isMesh) continue;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
  }
}
