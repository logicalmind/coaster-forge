/**
 * ParkPropsMesh — procedural park furniture for the diorama
 * (docs/SPEC.md §2, AGENTS.md §3 "Modern Toy-Box Diorama").
 *
 * Builds a THREE.Group containing:
 *  - `curbs`: InstancedMesh of low curb trims along every edge of a walkable
 *    ('path' / 'entrance') tile that does NOT touch another walkable tile
 *    (map-boundary edges are left open so guests can stream through the
 *    north park entrance),
 *  - the park entrance archway: two pillars + accent lintel + sign slab
 *    straddling the entrance tile, oriented so guests walk through along Z,
 *  - one visually distinct kiosk group per `StallEntity`, rotated so its
 *    counter faces the stall's `serviceTile`
 *    (group.rotation.y = -deg2rad(rotation): models are authored facing
 *    north/−Z and BuildRotation is clockwise from above, 0° → north,
 *    90° → east, 180° → south, 270° → west).
 *
 * Resource strategy: ALL geometries and materials are created once in the
 * constructor and reused across rebuilds (curbs are an InstancedMesh with a
 * fixed maximum capacity, so no geometry is ever regenerated on revision
 * changes). `dispose()` releases every GPU resource exactly once.
 *
 * Rebuilds are revision-driven: `refresh(map)` only re-reads the map and
 * rewrites instance matrices / re-parents kiosk meshes when `map.revision`
 * changed. Strictly read-only with respect to the ParkMap contract.
 */

import * as THREE from 'three';
import type { ParkMap as ParkMapContract, StallType } from '../../core/types.ts';
import { ELEVATION_UNIT, GRID_SIZE } from '../../core/types.ts';

// Palette (AGENTS.md §3) -------------------------------------------------------
const COLOR_CURB = 0xcbd5e1;
const COLOR_PILLAR = 0xf1f5f9;
const COLOR_ACCENT = 0x38bdf8;
const COLOR_SIGN = 0xf8fafc;
const COLOR_STALL_BODY = 0xf8fafc;
const COLOR_STALL_COUNTER = 0x8c6d53;

/** Per-stall-kind distinct trim (body band) and roof colors. */
const STALL_COLORS: Readonly<
  Record<StallType, { readonly trim: number; readonly roof: number }>
> = {
  burger: { trim: 0xef6a54, roof: 0xb03a2e },
  drinks: { trim: 0x38bdf8, roof: 0x0e74b8 },
  restroom: { trim: 0x2dd4bf, roof: 0x0f766e },
};

// Curb dimensions ---------------------------------------------------------------
/** Curb top height above the tile surface. */
const CURB_HEIGHT = 0.1;
/** Curb cross-section thickness. */
const CURB_THICKNESS = 0.1;
/** Curb run length along a tile edge (leaves a hairline gap at corners). */
const CURB_SPAN = 0.98;
/** Worst-case instance count: every tile walkable, 4 kerbed edges each. */
const CURB_CAPACITY = GRID_SIZE * GRID_SIZE * 4;

// Entrance arch dimensions -------------------------------------------------------
const ARCH_PILLAR_HEIGHT = 1.05;
const ARCH_PILLAR_SIZE = 0.16;
const ARCH_INSET = 0.12;

/** 4-neighbour edge descriptors: neighbour delta + in-tile curb placement. */
const EDGES = [
  { dx: 0, dz: -1, along: 'x' as const }, // north edge (z = tz)
  { dx: 1, dz: 0, along: 'z' as const },  // east  edge (x = tx + 1)
  { dx: 0, dz: 1, along: 'x' as const },  // south edge (z = tz + 1)
  { dx: -1, dz: 0, along: 'z' as const }, // west  edge (x = tx)
];

export class ParkPropsMesh {
  readonly group = new THREE.Group();

  /** Instanced curb trims along walkable-tile perimeter edges. */
  private readonly curbs: THREE.InstancedMesh;

  /** Entrance archway parts (created once, repositioned on refresh). */
  private readonly arch = new THREE.Group();
  private readonly archPillarWest: THREE.Mesh;
  private readonly archPillarEast: THREE.Mesh;
  private readonly archLintel: THREE.Mesh;
  private readonly archSign: THREE.Mesh;

  /** Kiosk meshes; rebuilt (meshes only — geometry/materials persist). */
  private readonly stallGroup = new THREE.Group();

  /** Last revision rendered; -1 forces the first build. */
  private revision = -1;

  /** Stable GPU resources, disposed exactly once in dispose(). */
  private readonly geometries: readonly THREE.BufferGeometry[];
  private readonly materials: readonly THREE.Material[];

  /** Per-type kiosk parts, resolved from stall.kind at build time. */
  private readonly stallRoofGeometry: Readonly<Record<StallType, THREE.BufferGeometry>>;
  private readonly stallRoofHeight: Readonly<Record<StallType, number>>;
  private readonly stallTrimMaterial: Readonly<Record<StallType, THREE.Material>>;
  private readonly stallRoofMaterial: Readonly<Record<StallType, THREE.Material>>;

  /** Scratch object for composing curb instance matrices. */
  private readonly dummy = new THREE.Object3D();

  // Stable kiosk parts shared by all rebuilt meshes.
  private readonly stallBodyGeometry: THREE.BoxGeometry;
  private readonly stallTrimGeometry: THREE.BoxGeometry;
  private readonly stallCounterGeometry: THREE.BoxGeometry;
  private readonly stallBodyMaterial: THREE.Material;
  private readonly stallCounterMaterial: THREE.Material;

  constructor(map: ParkMapContract) {
    this.group.name = 'parkProps';

    // --- Geometries (created once; reused by every rebuild) ------------------
    const curbBox = new THREE.BoxGeometry(1, 1, 1);
    const pillar = new THREE.BoxGeometry(
      ARCH_PILLAR_SIZE,
      ARCH_PILLAR_HEIGHT,
      ARCH_PILLAR_SIZE,
    );
    const lintel = new THREE.BoxGeometry(
      1 + ARCH_PILLAR_SIZE,
      0.2,
      ARCH_PILLAR_SIZE + 0.1,
    );
    const sign = new THREE.BoxGeometry(0.52, 0.16, 0.06);
    const stallBody = new THREE.BoxGeometry(0.64, 0.5, 0.64);
    const stallTrim = new THREE.BoxGeometry(0.68, 0.12, 0.68);
    const stallCounter = new THREE.BoxGeometry(0.46, 0.3, 0.14);
    // Distinct roof silhouettes: flat awning box / round cone / pyramid.
    const burgerRoof = new THREE.BoxGeometry(0.82, 0.1, 0.82);
    const drinksRoof = new THREE.ConeGeometry(0.5, 0.34, 12);
    const restroomRoof = new THREE.ConeGeometry(0.46, 0.42, 4);
    this.stallRoofGeometry = { burger: burgerRoof, drinks: drinksRoof, restroom: restroomRoof };
    this.stallRoofHeight = { burger: 0.1, drinks: 0.34, restroom: 0.42 };
    this.geometries = [
      curbBox, pillar, lintel, sign,
      stallBody, stallTrim, stallCounter,
      burgerRoof, drinksRoof, restroomRoof,
    ];

    // --- Materials (Matte toy-box standard, AGENTS.md §3) --------------------
    const standard = (color: number): THREE.MeshStandardMaterial =>
      new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.1 });
    const curbMaterial = standard(COLOR_CURB);
    const pillarMaterial = standard(COLOR_PILLAR);
    const lintelMaterial = standard(COLOR_ACCENT);
    const signMaterial = standard(COLOR_SIGN);
    const bodyMaterial = standard(COLOR_STALL_BODY);
    const counterMaterial = standard(COLOR_STALL_COUNTER);
    const trimMat: Record<StallType, THREE.Material> = {
      burger: standard(STALL_COLORS.burger.trim),
      drinks: standard(STALL_COLORS.drinks.trim),
      restroom: standard(STALL_COLORS.restroom.trim),
    };
    const roofMat: Record<StallType, THREE.Material> = {
      burger: standard(STALL_COLORS.burger.roof),
      drinks: standard(STALL_COLORS.drinks.roof),
      restroom: standard(STALL_COLORS.restroom.roof),
    };
    this.stallTrimMaterial = trimMat;
    this.stallRoofMaterial = roofMat;
    this.materials = [
      curbMaterial, pillarMaterial, lintelMaterial, signMaterial,
      bodyMaterial, counterMaterial,
      trimMat.burger, trimMat.drinks, trimMat.restroom,
      roofMat.burger, roofMat.drinks, roofMat.restroom,
    ];

    // --- Curbs (fixed-capacity InstancedMesh) ---------------------------------
    this.curbs = new THREE.InstancedMesh(curbBox, curbMaterial, CURB_CAPACITY);
    this.curbs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.curbs.castShadow = true;
    this.curbs.receiveShadow = true;
    this.curbs.count = 0;
    this.curbs.name = 'parkProps.curbs';

    // --- Entrance arch ---------------------------------------------------------
    this.archPillarWest = new THREE.Mesh(pillar, pillarMaterial);
    this.archPillarEast = new THREE.Mesh(pillar, pillarMaterial);
    this.archLintel = new THREE.Mesh(lintel, lintelMaterial);
    this.archSign = new THREE.Mesh(sign, signMaterial);
    for (const mesh of [this.archPillarWest, this.archPillarEast, this.archLintel, this.archSign]) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
    this.arch.name = 'parkProps.arch';
    this.arch.add(this.archPillarWest, this.archPillarEast, this.archLintel, this.archSign);

    // --- Stalls -----------------------------------------------------------------
    this.stallGroup.name = 'parkProps.stalls';
    // Shared kiosk meshes reference `stallBody`/`stallTrim`/`stallCounter`.
    this.stallBodyGeometry = stallBody;
    this.stallTrimGeometry = stallTrim;
    this.stallCounterGeometry = stallCounter;
    this.stallBodyMaterial = bodyMaterial;
    this.stallCounterMaterial = counterMaterial;

    this.group.add(this.curbs, this.arch, this.stallGroup);
    this.rebuild(map);
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Re-sync props iff `map.revision` changed since the last build.
   * @returns true when props were rebuilt.
   */
  refresh(map: ParkMapContract): boolean {
    if (map.revision === this.revision) return false;
    this.rebuild(map);
    return true;
  }

  dispose(): void {
    this.stallGroup.clear();
    this.arch.clear();
    this.group.clear();
    this.curbs.dispose();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
  }

  // ---------------------------------------------------------------------------
  // Build passes
  // ---------------------------------------------------------------------------

  private rebuild(map: ParkMapContract): void {
    this.revision = map.revision;
    this.buildCurbs(map);
    this.buildArch(map);
    this.buildStalls(map);
  }

  /** Curb trims on every walkable edge that touches a non-walkable tile. */
  private buildCurbs(map: ParkMapContract): void {
    const half = CURB_THICKNESS / 2;
    const surfaceY = CURB_HEIGHT / 2;
    let n = 0;

    for (let tz = 0; tz < map.height; tz++) {
      for (let tx = 0; tx < map.width; tx++) {
        const tile = map.getTile(tx, tz);
        if (!tile) continue;
        if (tile.occupancy !== 'path' && tile.occupancy !== 'entrance') continue;
        const y = (map.getTileElevation(tx, tz) ?? 0) * ELEVATION_UNIT + surfaceY;

        for (const edge of EDGES) {
          const nx = tx + edge.dx;
          const nz = tz + edge.dz;
          // Leave map-boundary edges open (guests enter through the north edge).
          if (nx < 0 || nx >= map.width || nz < 0 || nz >= map.height) continue;
          if (map.isWalkable(nx, nz)) continue;

          if (edge.along === 'x') {
            const z = edge.dz < 0 ? tz + half : tz + 1 - half;
            this.writeCurb(tx + 0.5, y, z, CURB_SPAN, CURB_HEIGHT, CURB_THICKNESS, n++);
          } else {
            const x = edge.dx < 0 ? tx + half : tx + 1 - half;
            this.writeCurb(x, y, tz + 0.5, CURB_THICKNESS, CURB_HEIGHT, CURB_SPAN, n++);
          }
        }
      }
    }

    this.curbs.count = n;
    this.curbs.visible = n > 0;
    this.curbs.instanceMatrix.needsUpdate = true;
    if (n > 0) this.curbs.computeBoundingSphere();
  }

  private writeCurb(
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    index: number,
  ): void {
    this.dummy.position.set(x, y, z);
    this.dummy.rotation.set(0, 0, 0);
    this.dummy.scale.set(sx, sy, sz);
    this.dummy.updateMatrix();
    this.curbs.setMatrixAt(index, this.dummy.matrix);
  }

  /** Two pillars + accent lintel + sign straddling the entrance tile. */
  private buildArch(map: ParkMapContract): void {
    const entrance = map.getEntrance();
    const y = (map.getTileElevation(entrance.x, entrance.z) ?? 0) * ELEVATION_UNIT;
    const cx = entrance.x + 0.5;
    const cz = entrance.z + 0.5;
    const pillarY = y + ARCH_PILLAR_HEIGHT / 2;
    const inset = ARCH_INSET + ARCH_PILLAR_SIZE / 2;

    this.archPillarWest.position.set(cx - 0.5 + inset, pillarY, cz);
    this.archPillarEast.position.set(cx + 0.5 - inset, pillarY, cz);
    this.archLintel.position.set(cx, y + ARCH_PILLAR_HEIGHT + 0.1, cz);
    // Sign slab on the park-facing (south) side of the lintel.
    this.archSign.position.set(cx, y + ARCH_PILLAR_HEIGHT + 0.1, cz + 0.15);
  }

  /** One rotated kiosk group per stall, counter facing the service tile. */
  private buildStalls(map: ParkMapContract): void {
    this.stallGroup.clear();

    for (const stall of map.getStalls()) {
      const y = (map.getTileElevation(stall.pos.x, stall.pos.z) ?? 0) * ELEVATION_UNIT;
      const kiosk = new THREE.Group();
      kiosk.name = `parkProps.stall.${stall.id}`;
      // Authored facing north (−Z); BuildRotation turns clockwise from above.
      kiosk.rotation.y = -THREE.MathUtils.degToRad(stall.rotation);
      kiosk.position.set(stall.pos.x + 0.5, y, stall.pos.z + 0.5);

      const body = new THREE.Mesh(this.stallBodyGeometry, this.stallBodyMaterial);
      body.position.y = 0.25;

      const trim = new THREE.Mesh(this.stallTrimGeometry, this.stallTrimMaterial[stall.type]);
      trim.position.y = 0.4;

      const roofHeight = this.stallRoofHeight[stall.type];
      const roof = new THREE.Mesh(
        this.stallRoofGeometry[stall.type],
        this.stallRoofMaterial[stall.type],
      );
      roof.position.y = 0.5 + roofHeight / 2;

      // Counter window on the service-tile (front, −Z) side.
      const counter = new THREE.Mesh(this.stallCounterGeometry, this.stallCounterMaterial);
      counter.position.set(0, 0.15, -(0.64 / 2 + 0.07));

      for (const mesh of [body, trim, roof, counter]) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      }
      kiosk.add(body, trim, roof, counter);
      this.stallGroup.add(kiosk);
    }
  }
}
