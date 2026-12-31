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

// -----------------------------------------------------------------------------
// Shared procedural shape layer (also consumed by `PlacementPreviewMesh` so
// placement ghosts use the SAME geometry/composition as placed scenery).
// Factories return FRESH instances per call — each consumer owns and disposes
// exactly what it created (no cross-renderer disposal coupling).
// -----------------------------------------------------------------------------

/** Unit-ish part geometries composed per scenery item. */
export interface SceneryPartGeometries {
  readonly trunk: THREE.CylinderGeometry;
  readonly pineCone: THREE.ConeGeometry;
  readonly oakCrown: THREE.IcosahedronGeometry;
  readonly basin: THREE.CylinderGeometry;
  readonly waterDisc: THREE.CircleGeometry;
  readonly jet: THREE.CylinderGeometry;
  readonly seat: THREE.BoxGeometry;
  readonly back: THREE.BoxGeometry;
  readonly benchLeg: THREE.BoxGeometry;
  readonly lampPost: THREE.CylinderGeometry;
  readonly lampHead: THREE.BoxGeometry;
}

/** Create the scenery part geometries once (caller disposes them). */
export function createSceneryPartGeometries(): SceneryPartGeometries {
  const trunk = new THREE.CylinderGeometry(0.06, 0.09, 0.4, 6);
  trunk.translate(0, 0.2, 0);
  const pineCone = new THREE.ConeGeometry(0.34, 0.5, 7);
  const oakCrown = new THREE.IcosahedronGeometry(0.32, 0);
  const basin = new THREE.CylinderGeometry(0.4, 0.44, 0.16, 12);
  basin.translate(0, 0.08, 0);
  const waterDisc = new THREE.CircleGeometry(0.33, 12);
  waterDisc.rotateX(-Math.PI / 2);
  const jet = new THREE.CylinderGeometry(0.035, 0.06, 0.34, 6);
  jet.translate(0, 0.17, 0);
  const seat = new THREE.BoxGeometry(0.72, 0.06, 0.26);
  const back = new THREE.BoxGeometry(0.72, 0.22, 0.05);
  const benchLeg = new THREE.BoxGeometry(0.06, 0.24, 0.22);
  const lampPost = new THREE.CylinderGeometry(0.03, 0.045, 0.9, 6);
  lampPost.translate(0, 0.45, 0);
  const lampHead = new THREE.BoxGeometry(0.14, 0.12, 0.14);
  return {
    trunk, pineCone, oakCrown, basin, waterDisc, jet, seat, back, benchLeg,
    lampPost, lampHead,
  };
}

/** One material per scenery part (ghost previews pass one shared material). */
export interface SceneryPartMaterials {
  readonly trunk: THREE.Material;
  readonly pine: THREE.Material;
  readonly oak: THREE.Material;
  readonly water: THREE.Material;
  readonly stone: THREE.Material;
  readonly wood: THREE.Material;
  readonly lampPost: THREE.Material;
  readonly lampHead: THREE.Material;
}

/** A fountain jet mesh awaiting per-frame animation by the caller. */
export interface SceneryJetHandle {
  readonly mesh: THREE.Mesh;
  readonly baseScaleY: number;
}

/** Result of composing one scenery model. */
export interface SceneryModelBuild {
  readonly group: THREE.Group;
  /** Static-positioned jets (center first, then cardinals); animation is
   * the caller's choice — the shared builder never animates or casts shadows. */
  readonly jets: readonly SceneryJetHandle[];
}

/**
 * Compose one scenery item around a tile centre, front toward −Z, matching
 * the placed-object silhouette exactly (same parts, offsets, and scale
 * ramps). `hash(salt)` supplies the deterministic cosmetic variety
 * (`(salt) => idHash(id + salt)` for placed items; a constant for ghosts).
 */
export function buildSceneryModel(
  type: SceneryType,
  geometries: SceneryPartGeometries,
  materials: SceneryPartMaterials,
  hash: (salt: number) => number,
): SceneryModelBuild {
  const group = new THREE.Group();
  const jets: SceneryJetHandle[] = [];
  switch (type) {
    case 'tree_pine': {
      group.add(new THREE.Mesh(geometries.trunk, materials.trunk));
      const scale = 0.85 + hash(0) * 0.35;
      let y = 0.42;
      for (let tier = 0; tier < 3; tier++) {
        const cone = new THREE.Mesh(geometries.pineCone, materials.pine);
        const tierScale = (1 - tier * 0.24) * scale;
        cone.position.set(0, y + 0.25 * tierScale, 0);
        cone.scale.setScalar(tierScale);
        cone.rotation.y = tier * 0.7;
        group.add(cone);
        y += 0.24 * tierScale;
      }
      break;
    }
    case 'tree_oak': {
      const trunk = new THREE.Mesh(geometries.trunk, materials.trunk);
      trunk.scale.y = 1.15;
      group.add(trunk);
      const scale = 0.85 + hash(0) * 0.4;
      const crown = new THREE.Mesh(geometries.oakCrown, materials.oak);
      crown.position.set(0, 0.55 + scale * 0.25, 0);
      crown.scale.set(scale * 1.15, scale, scale * 1.15);
      crown.rotation.set(hash(7) * 1.3, hash(13) * Math.PI, 0);
      group.add(crown);
      break;
    }
    case 'fountain': {
      group.add(new THREE.Mesh(geometries.basin, materials.stone));
      const water = new THREE.Mesh(geometries.waterDisc, materials.water);
      water.position.y = 0.14;
      group.add(water);
      const center = new THREE.Mesh(geometries.jet, materials.water);
      center.position.set(0, 0.16, 0);
      center.scale.set(1.3, 1.4, 1.3);
      group.add(center);
      jets.push({ mesh: center, baseScaleY: 1.4 });
      for (let i = 0; i < 4; i++) {
        const angle = (i / 4) * Math.PI * 2;
        const jet = new THREE.Mesh(geometries.jet, materials.water);
        jet.position.set(Math.cos(angle) * 0.2, 0.16, Math.sin(angle) * 0.2);
        group.add(jet);
        jets.push({ mesh: jet, baseScaleY: 1 });
      }
      break;
    }
    case 'bench': {
      const seat = new THREE.Mesh(geometries.seat, materials.wood);
      seat.position.set(0, 0.27, 0);
      const back = new THREE.Mesh(geometries.back, materials.wood);
      // Front faces north (−Z): the backrest sits on the south edge.
      back.position.set(0, 0.42, 0.11);
      const legWest = new THREE.Mesh(geometries.benchLeg, materials.lampPost);
      legWest.position.set(-0.3, 0.12, 0);
      const legEast = new THREE.Mesh(geometries.benchLeg, materials.lampPost);
      legEast.position.set(0.3, 0.12, 0);
      group.add(seat, back, legWest, legEast);
      break;
    }
    case 'lamp': {
      const post = new THREE.Mesh(geometries.lampPost, materials.lampPost);
      const head = new THREE.Mesh(geometries.lampHead, materials.lampHead);
      head.position.set(0, 0.98, 0);
      group.add(post, head);
      break;
    }
  }
  return { group, jets };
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

    // --- Geometries (created once, via the shared shape factory) -------------
    const parts = createSceneryPartGeometries();
    this.trunkGeometry = parts.trunk;
    this.pineConeGeometry = parts.pineCone;
    this.oakCrownGeometry = parts.oakCrown;
    this.basinGeometry = parts.basin;
    this.waterDiscGeometry = parts.waterDisc;
    this.jetGeometry = parts.jet;
    this.seatGeometry = parts.seat;
    this.backGeometry = parts.back;
    this.benchLegGeometry = parts.benchLeg;
    this.lampPostGeometry = parts.lampPost;
    this.lampHeadGeometry = parts.lampHead;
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

    const built = buildSceneryModel(
      type,
      {
        trunk: this.trunkGeometry, pineCone: this.pineConeGeometry,
        oakCrown: this.oakCrownGeometry, basin: this.basinGeometry,
        waterDisc: this.waterDiscGeometry, jet: this.jetGeometry,
        seat: this.seatGeometry, back: this.backGeometry,
        benchLeg: this.benchLegGeometry, lampPost: this.lampPostGeometry,
        lampHead: this.lampHeadGeometry,
      },
      {
        trunk: this.trunkMaterial, pine: this.pineMaterial,
        oak: this.oakMaterial, water: this.waterMaterial,
        stone: this.stoneMaterial, wood: this.woodMaterial,
        lampPost: this.lampPostMaterial, lampHead: this.lampHeadMaterial,
      },
      (salt) => idHash(id + salt),
    );
    group.add(...built.group.children); // spread copies the live child array
    // Jet phases keep their historical id-derived seeds (center first, then
    // the four cardinal side jets).
    built.jets.forEach((jet, index) =>
      this.registerJet(jet.mesh, index === 0 ? id : id * 5 + (index - 1), jet.baseScaleY),
    );
    this.shadow(group);
    return group;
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
