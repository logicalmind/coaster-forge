/**
 * CoasterRenderer — spline rails, ties, supports, ghost & train for the
 * Milestone 3 coaster builder (docs/SPEC.md §3, AGENTS.md §2 Lane 2).
 *
 * Consumes ONLY the renderer-local `CoasterRenderView` (an extension of the
 * locked `CoasterView` contract adding `getNodes()` so the placed chain stays
 * visible while it is still open) plus the read-only `WorldMap` surface for
 * terrain-grounded supports. Nothing here mutates core state.
 *
 * Spline contract (src/core/types.ts, "spline conventions", locked):
 *  - control points are the node centres (x + 0.5, node.y, z + 0.5);
 *  - closed circuits use exactly
 *      `new THREE.CatmullRomCurve3(points, true, TRACK_CURVE_TYPE,
 *        TRACK_CURVE_TENSION)`
 *    with `arcLengthDivisions = TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE * n`
 *    (then `updateArcLengths()`), so `curve.getPointAt(d / length)` matches
 *    `coaster.path.sampleAtDistance(d).position`;
 *  - local frame from the tangent: F = tangent, R = norm(F × up),
 *    U = R × F; rails run at `position ± R * (TRACK_GAUGE / 2)`, cross-ties
 *    span along R, and car k sits at `path.sampleAtDistance(carDistances[k])`
 *    with axes (R, U, F).
 *
 * Rendering strategy:
 *  - rails: two TubeGeometrys following offset curves of the centreline;
 *  - cross-ties: InstancedMesh boxes spanning the gauge;
 *  - supports: InstancedMesh columns dropped vertically to the bilinear
 *    terrain height under each sample's (x, z);
 *  - ghost: translucent pad + guide line from `getPreview()`, green when
 *    valid / red when invalid / accent-blue when it closes the circuit;
 *  - train: three oriented cars driven by the `CoasterTrain` snapshot.
 *
 * Resource hygiene: track geometry is rebuilt only when the chain, circuit or
 * terrain revision changes; every replaced geometry (and all persistent
 * geometries/materials) is disposed exactly once.
 */

import * as THREE from 'three';
import type {
  Coaster,
  CoasterTrain,
  CoasterView,
  TrackNode,
  TrackPreview,
  WorldMap as WorldMapContract,
} from '../../core/types.ts';
import {
  ELEVATION_UNIT,
  TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE,
  TRACK_CURVE_TENSION,
  TRACK_CURVE_TYPE,
  TRACK_GAUGE,
  TRAIN_CAR_COUNT,
} from '../../core/types.ts';

/**
 * Renderer-local view of the coaster builder + physics train. Extends the
 * locked `CoasterView` contract with the live chain so the renderer can keep
 * showing already-placed track while the circuit is still open (the contract's
 * `getCoaster()` is null until closure). `CoasterBuilder` structurally
 * satisfies `getNodes()`; Lane 3 supplies `getPreview()`/`getTrain()`.
 */
export interface CoasterRenderView extends CoasterView {
  /** Current builder chain in travel order (empty → [], closed → its nodes). */
  getNodes(): readonly TrackNode[];
}

// Palette (AGENTS.md §3) --------------------------------------------------------
const COLOR_RAIL = 0x9aa7b5;
const COLOR_TIE = 0x8c6d53;
const COLOR_SUPPORT = 0x4a3728;
const COLOR_CAR_BODY = 0x38bdf8;
const COLOR_CAR_NOSE = 0xf8fafc;
const COLOR_GHOST_VALID = 0x4ade80;
const COLOR_GHOST_INVALID = 0xef4444;
const COLOR_GHOST_CLOSES = 0x38bdf8;

// Dimensions -------------------------------------------------------------------
/** Rail tube radius (world units). */
const RAIL_RADIUS = 0.032;
/** Radial cross-section segments of each rail tube. */
const RAIL_RADIAL_SEGMENTS = 6;
/** World-Y drop of the ties below the rail-top centreline. */
const TIE_DROP = 0.045;
/** Cross-tie run length across the gauge (a hair wider than the rails). */
const TIE_LENGTH = TRACK_GAUGE + 0.18;
const TIE_HEIGHT = 0.03;
const TIE_WIDTH = 0.09;
/** Arc-length spacing between cross-ties. */
const TIE_SPACING = 0.25;
/** Arc-length spacing between vertical support columns. */
const SUPPORT_SPACING = 1.25;
const SUPPORT_RADIUS = 0.05;
/** Minimum terrain gap before a support column is worth drawing. */
const SUPPORT_MIN_HEIGHT = 0.15;

const Y_AXIS = new THREE.Vector3(0, 1, 0);

/** Heading (BuildRotation degrees) → unit forward vector on the XZ plane. */
function headingVector(heading: number): { x: number; z: number } {
  switch (heading) {
    case 0:
      return { x: 0, z: -1 };
    case 90:
      return { x: 1, z: 0 };
    case 180:
      return { x: 0, z: 1 };
    default:
      return { x: -1, z: 0 };
  }
}

/**
 * One rail centreline: the closed/open CR centreline offset laterally by
 * `side * TRACK_GAUGE / 2` along the contract frame R = normalize(F × up).
 * Sampled with `getPointAt` so the offsets are uniform in arc length, exactly
 * matching `CoasterPath.sampleAtDistance` spacing.
 */
class RailOffsetCurve extends THREE.Curve<THREE.Vector3> {
  private readonly scratchTangent = new THREE.Vector3();
  private readonly scratchRight = new THREE.Vector3();

  constructor(
    private readonly base: THREE.Curve<THREE.Vector3>,
    private readonly side: -1 | 1,
  ) {
    super();
  }

  override getPoint(t: number, optionalTarget = new THREE.Vector3()): THREE.Vector3 {
    const point = this.base.getPointAt(t, optionalTarget);
    const tangent = this.base.getTangentAt(t, this.scratchTangent);
    const right = this.scratchRight.crossVectors(tangent, Y_AXIS);
    if (right.lengthSq() > 1e-12) {
      point.addScaledVector(right.normalize(), (this.side * TRACK_GAUGE) / 2);
    }
    return point;
  }
}

/** Releasable GPU resources of one track build pass. */
interface TrackBuild {
  railMeshes: THREE.Mesh[];
  tieMesh: THREE.InstancedMesh | null;
  supportMesh: THREE.InstancedMesh | null;
}

export class CoasterRenderer {
  readonly group = new THREE.Group();

  /** Track sub-group rebuilt when the chain/circuit/terrain changes. */
  private readonly trackGroup = new THREE.Group();
  /** Persistent ghost pad + guide line (transform/color updated in place). */
  private readonly ghostPad: THREE.Mesh;
  private readonly ghostLine: THREE.Line;
  private readonly ghostLinePositions: Float32Array;
  /** Three oriented spline-train cars (matrices updated in place). */
  private readonly cars: THREE.Group[] = [];

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  private build: TrackBuild = { railMeshes: [], tieMesh: null, supportMesh: null };
  private coaster: Coaster | null = null;

  /** Signature of the last built track state ('' forces the first build). */
  private signature = '';
  /** Signature of the last ghost state (avoids per-frame attribute writes). */
  private ghostSignature = '';
  /** Ghost pulse clock (visual only; never affects simulation). */
  private clock = 0;

  // Scratch (no steady-state allocation).
  private readonly vRight = new THREE.Vector3();
  private readonly vUp = new THREE.Vector3();
  private readonly vForward = new THREE.Vector3();
  private readonly vBack = new THREE.Vector3();
  private readonly basis = new THREE.Matrix4();

  constructor() {
    this.group.name = 'coaster';
    this.trackGroup.name = 'coaster.track';
    this.group.add(this.trackGroup);

    const standard = (
      color: number,
      options?: { metalness?: number; transparent?: number },
    ): THREE.MeshStandardMaterial => {
      const material = new THREE.MeshStandardMaterial({
        color,
        roughness: 0.75,
        metalness: options?.metalness ?? 0.1,
      });
      if (options?.transparent !== undefined) {
        material.transparent = true;
        material.opacity = options.transparent;
        material.depthWrite = false;
      }
      this.materials.push(material);
      return material;
    };

    this.railMaterial = standard(COLOR_RAIL, { metalness: 0.35 });
    this.tieMaterial = standard(COLOR_TIE);
    this.supportMaterial = standard(COLOR_SUPPORT);
    const carBodyMaterial = standard(COLOR_CAR_BODY);
    const carNoseMaterial = standard(COLOR_CAR_NOSE);
    this.ghostMaterial = standard(COLOR_GHOST_VALID, { transparent: 0.6 });

    // --- Ghost pad + guide line (persistent; positions/colors mutated) -------
    const pad = new THREE.BoxGeometry(0.86, 0.1, 0.86);
    pad.translate(0, -0.05, 0); // top face sits on the rail-top node height
    this.geometries.push(pad);
    this.ghostPad = new THREE.Mesh(pad, this.ghostMaterial);
    this.ghostPad.name = 'coaster.ghost.pad';
    this.ghostPad.visible = false;
    this.ghostPad.frustumCulled = false;

    this.ghostLinePositions = new Float32Array(2 * 3);
    const lineGeometry = new THREE.BufferGeometry();
    lineGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(this.ghostLinePositions, 3),
    );
    lineGeometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(16, 4, 16), 64);
    this.geometries.push(lineGeometry);
    this.ghostLineMaterial = new THREE.LineBasicMaterial({
      color: COLOR_GHOST_VALID,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    this.materials.push(this.ghostLineMaterial);
    this.ghostLine = new THREE.Line(lineGeometry, this.ghostLineMaterial);
    this.ghostLine.name = 'coaster.ghost.line';
    this.ghostLine.visible = false;
    this.ghostLine.frustumCulled = false;
    this.group.add(this.ghostPad, this.ghostLine);

    // --- Train cars: body box + forward nose cone (faces local −Z) -----------
    // Body half-length 0.17 + TRAIN_CAR_SPACING 0.5 keep cars clear of each
    // other; the short nose bridges the inter-car gap without intersecting.
    const bodyGeometry = new THREE.BoxGeometry(0.34, 0.14, 0.34);
    bodyGeometry.translate(0, 0.07, 0);
    const noseGeometry = new THREE.ConeGeometry(0.09, 0.1, 10);
    noseGeometry.rotateX(-Math.PI / 2); // cone tip toward −Z
    noseGeometry.translate(0, 0.07, -0.22);
    this.geometries.push(bodyGeometry, noseGeometry);

    for (let k = 0; k < TRAIN_CAR_COUNT; k++) {
      const car = new THREE.Group();
      car.name = `coaster.train.car${k}`;
      const body = new THREE.Mesh(bodyGeometry, carBodyMaterial);
      const nose = new THREE.Mesh(noseGeometry, carNoseMaterial);
      for (const mesh of [body, nose]) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      }
      car.add(body, nose);
      car.visible = false;
      car.matrixAutoUpdate = true;
      this.cars.push(car);
      this.group.add(car);
    }
  }

  private readonly railMaterial: THREE.MeshStandardMaterial;
  private readonly tieMaterial: THREE.MeshStandardMaterial;
  private readonly supportMaterial: THREE.MeshStandardMaterial;
  private readonly ghostMaterial: THREE.MeshStandardMaterial;
  private readonly ghostLineMaterial: THREE.LineBasicMaterial;

  // ---------------------------------------------------------------------------
  // Per-frame update
  // ---------------------------------------------------------------------------

  /**
   * Re-sync with the coaster view. Rebuilds the track mesh only when the
   * chain, circuit id or terrain revision changed; ghost and train are
   * updated in place every frame.
   *
   * @param view read-only builder/preview/train view (never mutated)
   * @param map  read-only world map (terrain height under supports)
   * @param dt   frame delta in seconds (drives the ghost pulse only)
   * @returns true when the track geometry was rebuilt this frame
   */
  refresh(view: CoasterRenderView, map: WorldMapContract, dt: number): boolean {
    this.clock += Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0;

    const coaster = view.getCoaster();
    const nodes = coaster ? coaster.nodes : view.getNodes();
    const last = nodes.length > 0 ? nodes[nodes.length - 1] : null;
    const signature =
      `${coaster ? coaster.id : 'open'}:${nodes.length}:` +
      `${last ? `${last.x},${last.z},${last.y}:${last.heading}:${last.type}` : '-'}:` +
      `${map.revision}`;

    let rebuilt = false;
    if (signature !== this.signature) {
      this.rebuildTrack(nodes, coaster, map);
      this.signature = signature;
      rebuilt = true;
    }

    this.refreshGhost(view.getPreview());
    this.refreshTrain(view.getTrain());
    return rebuilt;
  }

  // ---------------------------------------------------------------------------
  // Track build
  // ---------------------------------------------------------------------------

  /** Release the previous build and construct rails/ties/supports fresh. */
  private rebuildTrack(
    nodes: readonly TrackNode[],
    coaster: Coaster | null,
    map: WorldMapContract,
  ): void {
    this.disposeTrackBuild();
    this.coaster = coaster;

    // A closed CR loop needs at least a triangle of control points; an open
    // chain needs at least two nodes to define a segment.
    const closed = coaster !== null;
    if (nodes.length < (closed ? 3 : 2)) return;

    const points = nodes.map(
      (node) => new THREE.Vector3(node.x + 0.5, node.y, node.z + 0.5),
    );
    const curve = new THREE.CatmullRomCurve3(
      points,
      closed,
      TRACK_CURVE_TYPE,
      TRACK_CURVE_TENSION,
    );
    // Locked arc table: 64 subdivisions per piece (contract §spline).
    curve.arcLengthDivisions =
      (coaster?.path.arcLengthDivisions ??
        TRACK_ARC_LENGTH_DIVISIONS_PER_PIECE * nodes.length);
    curve.updateArcLengths();

    const divisions = curve.arcLengthDivisions;
    const length = curve.getLength();

    // --- Twin rails ------------------------------------------------------------
    const leftCurve = new RailOffsetCurve(curve, -1);
    const rightCurve = new RailOffsetCurve(curve, 1);
    const railLeft = new THREE.TubeGeometry(
      leftCurve,
      divisions,
      RAIL_RADIUS,
      RAIL_RADIAL_SEGMENTS,
      closed,
    );
    const railRight = new THREE.TubeGeometry(
      rightCurve,
      divisions,
      RAIL_RADIUS,
      RAIL_RADIAL_SEGMENTS,
      closed,
    );
    for (const geometry of [railLeft, railRight]) {
      const mesh = new THREE.Mesh(geometry, this.railMaterial);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.trackGroup.add(mesh);
      this.build.railMeshes.push(mesh);
    }

    // --- Cross-ties ------------------------------------------------------------
    const tieCount = Math.max(1, Math.floor(length / TIE_SPACING));
    const tieGeometry = new THREE.BoxGeometry(TIE_LENGTH, TIE_HEIGHT, TIE_WIDTH);
    const ties = new THREE.InstancedMesh(tieGeometry, this.tieMaterial, tieCount);
    ties.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    ties.castShadow = true;
    ties.receiveShadow = true;
    ties.name = 'coaster.ties';
    let tieN = 0;
    for (let i = 0; i < tieCount; i++) {
      const u = ((i + 0.5) / tieCount) % 1;
      const position = curve.getPointAt(u, new THREE.Vector3());
      const tangent = curve.getTangentAt(u, new THREE.Vector3());
      const frame = this.setFrame(tangent);
      if (!frame) continue;
      position.addScaledVector(this.vUp, -TIE_DROP);
      this.basis.setPosition(position);
      ties.setMatrixAt(tieN++, this.basis);
    }
    ties.count = tieN;
    ties.visible = tieN > 0;
    if (tieN > 0) ties.computeBoundingSphere();
    this.build.tieMesh = ties;
    this.trackGroup.add(ties);

    // --- Terrain-grounded supports ----------------------------------------------
    const supportCount = Math.max(1, Math.floor(length / SUPPORT_SPACING));
    const supportGeometry = new THREE.CylinderGeometry(
      SUPPORT_RADIUS,
      SUPPORT_RADIUS * 1.35,
      1,
      8,
      1,
    );
    supportGeometry.translate(0, 0.5, 0); // pivot at the column base
    const supports = new THREE.InstancedMesh(
      supportGeometry,
      this.supportMaterial,
      supportCount,
    );
    supports.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    supports.castShadow = true;
    supports.receiveShadow = true;
    supports.name = 'coaster.supports';
    const dummy = new THREE.Object3D();
    let supportN = 0;
    for (let i = 0; i < supportCount; i++) {
      const u = ((i + 0.5) / supportCount) % 1;
      const position = curve.getPointAt(u, new THREE.Vector3());
      const baseY = terrainHeightAt(map, position.x, position.z);
      const height = position.y - TIE_DROP - baseY;
      if (height < SUPPORT_MIN_HEIGHT) continue;
      dummy.position.set(position.x, baseY, position.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, height, 1);
      dummy.updateMatrix();
      supports.setMatrixAt(supportN++, dummy.matrix);
    }
    supports.count = supportN;
    supports.visible = supportN > 0;
    if (supportN > 0) supports.computeBoundingSphere();
    this.build.supportMesh = supports;
    this.trackGroup.add(supports);
  }

  /**
   * Compose `this.basis` = (R, U, −F) from the contract frame
   * (F = tangent, R = norm(F × up), U = R × F). Returns false for a
   * (near-)vertical tangent where R degenerates; the caller skips the sample.
   */
  private setFrame(tangent: THREE.Vector3): boolean {
    this.vForward.copy(tangent).normalize();
    this.vRight.crossVectors(this.vForward, Y_AXIS);
    if (this.vRight.lengthSq() < 1e-10) return false;
    this.vRight.normalize();
    this.vUp.crossVectors(this.vRight, this.vForward).normalize();
    this.vBack.copy(this.vForward).negate();
    // Columns (X=R, Y=U, Z=−F) form a right-handed rotation; local −Z = F.
    this.basis.makeBasis(this.vRight, this.vUp, this.vBack);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Ghost preview
  // ---------------------------------------------------------------------------

  /** Translucent candidate pad + centreline guide; green valid / red invalid. */
  private refreshGhost(preview: TrackPreview | null): void {
    const node = preview?.node ?? null;
    if (!preview || !node) {
      if (this.ghostSignature !== 'none') {
        this.ghostPad.visible = false;
        this.ghostLine.visible = false;
        this.ghostSignature = 'none';
      }
      return;
    }

    const color = !preview.valid
      ? COLOR_GHOST_INVALID
      : preview.closesCircuit
        ? COLOR_GHOST_CLOSES
        : COLOR_GHOST_VALID;
    const signature =
      `${preview.valid}${preview.closesCircuit}${node.x},${node.z},${node.y},` +
      `${node.heading},${node.type},${preview.points.length}`;

    if (signature !== this.ghostSignature) {
      this.ghostSignature = signature;
      this.ghostMaterial.color.setHex(color);
      this.ghostLineMaterial.color.setHex(color);

      this.ghostPad.visible = true;
      this.ghostPad.position.set(node.x + 0.5, node.y, node.z + 0.5);

      // Guide segment: previous centre → candidate centre, or a stub along
      // the first piece's heading when only the candidate point exists.
      const positions = this.ghostLinePositions;
      if (preview.points.length >= 2) {
        const a = preview.points[preview.points.length - 2];
        positions[0] = a.x;
        positions[1] = a.y;
        positions[2] = a.z;
        positions[3] = node.x + 0.5;
        positions[4] = node.y;
        positions[5] = node.z + 0.5;
      } else {
        const dir = headingVector(node.heading);
        const cx = node.x + 0.5;
        const cz = node.z + 0.5;
        positions[0] = cx - dir.x * 0.5;
        positions[1] = node.y;
        positions[2] = cz - dir.z * 0.5;
        positions[3] = cx;
        positions[4] = node.y;
        positions[5] = cz;
      }
      const attribute = this.ghostLine.geometry.getAttribute('position');
      attribute.needsUpdate = true;
      this.ghostLine.geometry.setDrawRange(0, 2);
      this.ghostLine.visible = true;
    }

    // Subtle opacity pulse (purely cosmetic).
    const pulse = 0.5 + 0.18 * Math.sin(this.clock * 4.5);
    this.ghostMaterial.opacity = pulse;
    this.ghostLineMaterial.opacity = Math.min(1, pulse + 0.35);
  }

  // ---------------------------------------------------------------------------
  // Spline train
  // ---------------------------------------------------------------------------

  /** Place the three cars at `path.sampleAtDistance(carDistances[k])`. */
  private refreshTrain(train: CoasterTrain | null): void {
    const path = this.coaster?.path ?? null;
    const usable =
      path !== null && train !== null && train.carDistances.length >= TRAIN_CAR_COUNT;

    for (let k = 0; k < this.cars.length; k++) {
      const car = this.cars[k];
      if (!usable || k >= TRAIN_CAR_COUNT) {
        car.visible = false;
        continue;
      }
      const sample = path!.sampleAtDistance(train!.carDistances[k]);
      this.vForward.set(sample.tangent.x, sample.tangent.y, sample.tangent.z);
      if (!this.setFrame(this.vForward)) {
        car.visible = false;
        continue;
      }
      car.quaternion.setFromRotationMatrix(this.basis);
      car.position.set(sample.position.x, sample.position.y, sample.position.z);
      car.visible = true;
    }
  }

  // ---------------------------------------------------------------------------
  // Teardown
  // ---------------------------------------------------------------------------

  dispose(): void {
    this.disposeTrackBuild();
    this.group.clear();
    for (const geometry of this.geometries) geometry.dispose();
    for (const material of this.materials) material.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
  }

  /** Dispose + detach every geometry/mesh produced by the last track build. */
  private disposeTrackBuild(): void {
    const { railMeshes, tieMesh, supportMesh } = this.build;
    for (const mesh of railMeshes) {
      this.trackGroup.remove(mesh);
      mesh.geometry.dispose();
    }
    for (const instanced of [tieMesh, supportMesh]) {
      if (!instanced) continue;
      this.trackGroup.remove(instanced);
      instanced.geometry.dispose();
      instanced.dispose();
    }
    this.build = { railMeshes: [], tieMesh: null, supportMesh: null };
  }
}

/**
 * Bilinear terrain height (world Y) under world point (x, z), interpolated
 * over the four corner heights of the containing tile (contract "Tile corners"
 * convention: NW=(tx,tz), NE=(tx+1,tz), SE=(tx+1,tz+1), SW=(tx,tz+1)).
 */
function terrainHeightAt(map: WorldMapContract, x: number, z: number): number {
  const tx = Math.min(Math.max(Math.floor(x), 0), map.width - 1);
  const tz = Math.min(Math.max(Math.floor(z), 0), map.height - 1);
  const fx = Math.min(Math.max(x - tx, 0), 1);
  const fz = Math.min(Math.max(z - tz, 0), 1);
  const nw = (map.getCornerHeight(tx, tz) ?? 0) * ELEVATION_UNIT;
  const ne = (map.getCornerHeight(tx + 1, tz) ?? 0) * ELEVATION_UNIT;
  const se = (map.getCornerHeight(tx + 1, tz + 1) ?? 0) * ELEVATION_UNIT;
  const sw = (map.getCornerHeight(tx, tz + 1) ?? 0) * ELEVATION_UNIT;
  const north = nw + (ne - nw) * fx;
  const south = sw + (se - sw) * fx;
  return north + (south - north) * fz;
}
