/**
 * CoasterForge — Pre-built coaster blueprint catalog (Milestone 9, T9.1)
 * =============================================================================
 * Pure, headless implementation of the locked `BlueprintCatalog` contract in
 * `src/core/types.ts`.
 *
 * Holds only the immutable four-blueprint data table. `preview` and `place`
 * are stateless: they take every live dependency in `BlueprintPlacementContext`
 * and never mutate it unless `place` fully succeeds (stamping all nodes and
 * charging the exact cost once, with `undo()` rollback on any failure).
 *
 * Deterministic: no PRNG, wall-clock time, DOM or `three` imports.
 */
import {
  BLUEPRINT_BUILD_LABEL_PREFIX,
  BLUEPRINT_IDS,
  BLUEPRINT_MAX_NODES,
  BLUEPRINT_MIN_NODES,
  BLUEPRINT_NAMES,
  BLUEPRINT_PIECE_COSTS,
  BLUEPRINT_REFERENCE_STATION_Y,
  ELEVATION_UNIT,
  GRID_SIZE,
  TRACK_CLEARANCE_Y,
  TRACK_EXIT_HEADING_DELTA,
  TRACK_HEIGHT_DELTA,
  TRACK_PIECE_KINDS,
  TRACK_SPECIAL_TYPES,
  type BlueprintBounds,
  type BlueprintCatalog as BlueprintCatalogContract,
  type BlueprintId,
  type BlueprintPlacementContext,
  type BlueprintPlacementError,
  type BlueprintPlacementPreview,
  type BlueprintPlacementResult,
  type BlueprintRelativeNode,
  type BlueprintValidationError,
  type BlueprintValidationResult,
  type BuildRotation,
  type Coaster,
  type CoasterBlueprint,
  type CoasterMap,
  type CoasterRatings,
  type GridPos,
  type TrackNode,
  type TrackPieceKind,
  type TrackSpecialType,
  type Transaction,
  type WorldPoint,
} from '../types.ts';
import { buildCoasterPath } from './CoasterPath.ts';
import { calibrateRatings } from './CoasterPhysics.ts';

// -----------------------------------------------------------------------------
// Immutable catalog definitions
// -----------------------------------------------------------------------------

type RawRelativeNode = {
  readonly dx: number;
  readonly dz: number;
  readonly type: TrackPieceKind;
  readonly heading: BuildRotation;
};

const RAW_MEADOW_RUNNER: readonly RawRelativeNode[] = [
  { dx: 0, dz: 0, type: 'station', heading: 90 },
  { dx: 1, dz: 0, type: 'chain_lift', heading: 90 },
  { dx: 2, dz: 0, type: 'turn_right', heading: 90 },
  { dx: 2, dz: 1, type: 'chain_lift', heading: 180 },
  { dx: 2, dz: 2, type: 'turn_right', heading: 180 },
  { dx: 1, dz: 2, type: 'slope_down', heading: 270 },
  { dx: 0, dz: 2, type: 'slope_down', heading: 270 },
  { dx: -1, dz: 2, type: 'flat', heading: 270 },
  { dx: -2, dz: 2, type: 'turn_right', heading: 270 },
  { dx: -2, dz: 1, type: 'flat', heading: 0 },
  { dx: -2, dz: 0, type: 'turn_right', heading: 0 },
  { dx: -1, dz: 0, type: 'flat', heading: 90 },
];

const RAW_TWIN_DROPPER: readonly RawRelativeNode[] = [
  { dx: 0, dz: 0, type: 'station', heading: 90 },
  { dx: 1, dz: 0, type: 'chain_lift', heading: 90 },
  { dx: 2, dz: 0, type: 'chain_lift', heading: 90 },
  { dx: 3, dz: 0, type: 'turn_right', heading: 90 },
  { dx: 3, dz: 1, type: 'slope_down', heading: 180 },
  { dx: 3, dz: 2, type: 'slope_down', heading: 180 },
  { dx: 3, dz: 3, type: 'turn_right', heading: 180 },
  { dx: 2, dz: 3, type: 'chain_lift', heading: 270 },
  { dx: 1, dz: 3, type: 'chain_lift', heading: 270 },
  { dx: 0, dz: 3, type: 'slope_down', heading: 270 },
  { dx: -1, dz: 3, type: 'slope_down', heading: 270 },
  { dx: -2, dz: 3, type: 'flat', heading: 270 },
  { dx: -3, dz: 3, type: 'turn_right', heading: 270 },
  { dx: -3, dz: 2, type: 'flat', heading: 0 },
  { dx: -3, dz: 1, type: 'flat', heading: 0 },
  { dx: -3, dz: 0, type: 'turn_right', heading: 0 },
  { dx: -2, dz: 0, type: 'flat', heading: 90 },
  { dx: -1, dz: 0, type: 'flat', heading: 90 },
];

const RAW_CANYON_CORKSCREW: readonly RawRelativeNode[] = [
  { dx: 0, dz: 0, type: 'station', heading: 90 },
  { dx: 1, dz: 0, type: 'chain_lift', heading: 90 },
  { dx: 2, dz: 0, type: 'chain_lift', heading: 90 },
  { dx: 3, dz: 0, type: 'turn_right', heading: 90 },
  { dx: 3, dz: 1, type: 'slope_down', heading: 180 },
  { dx: 3, dz: 2, type: 'slope_down', heading: 180 },
  { dx: 3, dz: 3, type: 'turn_right', heading: 180 },
  { dx: 2, dz: 3, type: 'bank_left', heading: 270 },
  { dx: 1, dz: 3, type: 'bank_right', heading: 270 },
  { dx: 0, dz: 3, type: 'brakes', heading: 270 },
  { dx: -1, dz: 3, type: 'flat', heading: 270 },
  { dx: -2, dz: 3, type: 'turn_right', heading: 270 },
  { dx: -2, dz: 2, type: 'flat', heading: 0 },
  { dx: -2, dz: 1, type: 'flat', heading: 0 },
  { dx: -2, dz: 0, type: 'turn_right', heading: 0 },
  { dx: -1, dz: 0, type: 'flat', heading: 90 },
];

const RAW_SKY_LOOPER: readonly RawRelativeNode[] = [
  { dx: 0, dz: 0, type: 'station', heading: 90 },
  { dx: 1, dz: 0, type: 'chain_lift', heading: 90 },
  { dx: 2, dz: 0, type: 'turn_left', heading: 90 },
  { dx: 2, dz: -1, type: 'turn_right', heading: 0 },
  { dx: 3, dz: -1, type: 'turn_right', heading: 90 },
  { dx: 3, dz: 0, type: 'chain_lift', heading: 180 },
  { dx: 3, dz: 1, type: 'chain_lift', heading: 180 },
  { dx: 3, dz: 2, type: 'chain_lift', heading: 180 },
  { dx: 3, dz: 3, type: 'turn_right', heading: 180 },
  { dx: 2, dz: 3, type: 'chain_lift', heading: 270 },
  { dx: 1, dz: 3, type: 'chain_lift', heading: 270 },
  { dx: 0, dz: 3, type: 'chain_lift', heading: 270 },
  { dx: -1, dz: 3, type: 'chain_lift', heading: 270 },
  { dx: -2, dz: 3, type: 'chain_lift', heading: 270 },
  { dx: -3, dz: 3, type: 'turn_right', heading: 270 },
  { dx: -3, dz: 2, type: 'chain_lift', heading: 0 },
  { dx: -3, dz: 1, type: 'chain_lift', heading: 0 },
  { dx: -3, dz: 0, type: 'chain_lift', heading: 0 },
  { dx: -3, dz: -1, type: 'chain_lift', heading: 0 },
  { dx: -3, dz: -2, type: 'slope_down', heading: 0 },
  { dx: -3, dz: -3, type: 'turn_right', heading: 0 },
  { dx: -2, dz: -3, type: 'slope_down', heading: 90 },
  { dx: -1, dz: -3, type: 'slope_down', heading: 90 },
  { dx: 0, dz: -3, type: 'slope_down', heading: 90 },
  { dx: 1, dz: -3, type: 'slope_down', heading: 90 },
  { dx: 2, dz: -3, type: 'slope_down', heading: 90 },
  { dx: 3, dz: -3, type: 'turn_right', heading: 90 },
  { dx: 3, dz: -2, type: 'turn_right', heading: 180 },
  { dx: 2, dz: -2, type: 'slope_down', heading: 270 },
  { dx: 1, dz: -2, type: 'slope_down', heading: 270 },
  { dx: 0, dz: -2, type: 'slope_down', heading: 270 },
  { dx: -1, dz: -2, type: 'slope_down', heading: 270 },
  { dx: -2, dz: -2, type: 'turn_left', heading: 270 },
  { dx: -2, dz: -1, type: 'slope_down', heading: 180 },
  { dx: -2, dz: 0, type: 'slope_down', heading: 180 },
  { dx: -2, dz: 1, type: 'slope_down', heading: 180 },
  { dx: -2, dz: 2, type: 'turn_left', heading: 180 },
  { dx: -1, dz: 2, type: 'turn_left', heading: 90 },
  { dx: -1, dz: 1, type: 'vertical_loop', heading: 0 },
  { dx: -1, dz: 0, type: 'turn_right', heading: 0 },
];

const RAW_BLUEPRINTS: readonly {
  readonly id: BlueprintId;
  readonly description: string;
  readonly nodes: readonly RawRelativeNode[];
}[] = [
  {
    id: 'meadow_runner',
    description:
      'A gentle family coaster that glides over the meadow with a pair of small camelback drops.',
    nodes: RAW_MEADOW_RUNNER,
  },
  {
    id: 'twin_dropper',
    description:
      'A classic twin-out-and-back timber layout with two consecutive lift hills and two snappy drops.',
    nodes: RAW_TWIN_DROPPER,
  },
  {
    id: 'canyon_corkscrew',
    description:
      'A canyon-hugging run with banked turns that twist through a rocky gulch before the brake run.',
    nodes: RAW_CANYON_CORKSCREW,
  },
  {
    id: 'sky_looper',
    description:
      'A towering lift hill, a long high-speed drop and a full vertical loop high above the park.',
    nodes: RAW_SKY_LOOPER,
  },
];

// -----------------------------------------------------------------------------
// Runtime guards & geometry helpers
// -----------------------------------------------------------------------------

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isTrackPieceKind(value: unknown): value is TrackPieceKind {
  return typeof value === 'string' && (TRACK_PIECE_KINDS as readonly string[]).includes(value);
}

function isBuildRotation(value: unknown): value is BuildRotation {
  return value === 0 || value === 90 || value === 180 || value === 270;
}

function isBlueprintId(value: unknown): value is BlueprintId {
  return typeof value === 'string' && (BLUEPRINT_IDS as readonly string[]).includes(value);
}

function headingVector(heading: BuildRotation): { readonly dx: number; readonly dz: number } {
  switch (heading) {
    case 0:
      return { dx: 0, dz: -1 };
    case 90:
      return { dx: 1, dz: 0 };
    case 180:
      return { dx: 0, dz: 1 };
    case 270:
      return { dx: -1, dz: 0 };
  }
}

function normalizeHeading(degrees: number): BuildRotation {
  return (((degrees % 360) + 360) % 360) as BuildRotation;
}

function rotateOffset(
  dx: number,
  dz: number,
  rotation: BuildRotation,
): { readonly dx: number; readonly dz: number } {
  switch (rotation) {
    case 0:
      return { dx, dz };
    case 90:
      return { dx: -dz, dz: dx };
    case 180:
      return { dx: -dx, dz: -dz };
    case 270:
      return { dx: dz, dz: -dx };
  }
}

function isTileInBounds(x: number, z: number): boolean {
  return (
    Number.isInteger(x) &&
    Number.isInteger(z) &&
    x >= 0 &&
    x < GRID_SIZE &&
    z >= 0 &&
    z < GRID_SIZE
  );
}

function maxTerrainCornerWorldY(map: CoasterMap, x: number, z: number): number {
  const tile = map.getTile(x, z);
  if (tile === null) return 0;
  const c = tile.corners;
  let maxLevel = c[0];
  if (c[1] > maxLevel) maxLevel = c[1];
  if (c[2] > maxLevel) maxLevel = c[2];
  if (c[3] > maxLevel) maxLevel = c[3];
  return maxLevel * ELEVATION_UNIT;
}

function costOfNodes(nodes: readonly { readonly type: TrackPieceKind }[]): number {
  let total = 0;
  for (const node of nodes) total += BLUEPRINT_PIECE_COSTS[node.type];
  return total;
}

function requiredSpecialsOf(nodes: readonly { readonly type: TrackPieceKind }[]): TrackSpecialType[] {
  const used = new Set<TrackPieceKind>();
  for (const node of nodes) used.add(node.type);
  return TRACK_SPECIAL_TYPES.filter((special) => used.has(special));
}

function computeRelativeRatings(
  nodes: readonly BlueprintRelativeNode[],
  stationY: number,
): { readonly ratings: CoasterRatings; readonly length: number } {
  const trackNodes: TrackNode[] = [];
  let y = stationY;
  for (let i = 0; i < nodes.length; i++) {
    const rel = nodes[i];
    if (i > 0) {
      const prev = nodes[i - 1];
      y += TRACK_HEIGHT_DELTA[prev.type];
    }
    trackNodes.push(
      Object.freeze({
        x: rel.dx,
        z: rel.dz,
        y,
        heading: rel.heading,
        type: rel.type,
      }),
    );
  }
  const path = buildCoasterPath(trackNodes);
  const ratings = calibrateRatings(path);
  return { ratings, length: path.length };
}

// -----------------------------------------------------------------------------
// Structural validation
// -----------------------------------------------------------------------------

interface StructuralResult {
  readonly error: BlueprintValidationError | null;
  readonly nodes: readonly BlueprintRelativeNode[] | null;
}

function validateStructure(blueprint: unknown): StructuralResult {
  if (!isPlainRecord(blueprint)) {
    return { error: 'invalid-node', nodes: null };
  }
  const rawNodes = (blueprint as Partial<CoasterBlueprint>).relativeNodes;
  if (!Array.isArray(rawNodes) || rawNodes.length === 0) {
    return { error: 'empty', nodes: null };
  }
  if (rawNodes.length < BLUEPRINT_MIN_NODES) {
    return { error: 'too-few-nodes', nodes: null };
  }
  if (rawNodes.length > BLUEPRINT_MAX_NODES) {
    return { error: 'too-many-nodes', nodes: null };
  }

  const first = rawNodes[0] as Partial<BlueprintRelativeNode> | null | undefined;
  if (!isPlainRecord(first) || first.type !== 'station') {
    return { error: 'must-start-with-station', nodes: null };
  }

  const nodes: BlueprintRelativeNode[] = [];
  for (let i = 0; i < rawNodes.length; i++) {
    const raw = rawNodes[i] as Partial<BlueprintRelativeNode> | null | undefined;
    if (
      !isPlainRecord(raw) ||
      typeof raw.dx !== 'number' ||
      !Number.isInteger(raw.dx) ||
      typeof raw.dz !== 'number' ||
      !Number.isInteger(raw.dz) ||
      !isTrackPieceKind(raw.type) ||
      !isBuildRotation(raw.heading)
    ) {
      return { error: 'invalid-node', nodes: null };
    }
    if (i === 0 && (raw.dx !== 0 || raw.dz !== 0)) {
      return { error: 'invalid-node', nodes: null };
    }
    nodes.push(
      Object.freeze({
        dx: raw.dx,
        dz: raw.dz,
        type: raw.type,
        heading: raw.heading,
      }),
    );
  }

  // station-not-contiguous: stations must form a contiguous prefix from node 0.
  let nonStationSeen = false;
  for (const node of nodes) {
    if (node.type === 'station') {
      if (nonStationSeen) return { error: 'station-not-contiguous', nodes: null };
    } else {
      nonStationSeen = true;
    }
  }

  // Continuity: each node sits at the previous exit tile/heading.
  for (let i = 1; i < nodes.length; i++) {
    const prev = nodes[i - 1];
    const exitHeading = normalizeHeading(prev.heading + TRACK_EXIT_HEADING_DELTA[prev.type]);
    const vec = headingVector(exitHeading);
    const expectedX = prev.dx + vec.dx;
    const expectedZ = prev.dz + vec.dz;
    const node = nodes[i];
    if (node.dx !== expectedX || node.dz !== expectedZ) {
      return { error: 'not-next-tile', nodes: null };
    }
    if (node.heading !== exitHeading) {
      return { error: 'heading-mismatch', nodes: null };
    }
  }

  // Distinct tiles.
  const seen = new Set<string>();
  for (const node of nodes) {
    const key = `${node.dx},${node.dz}`;
    if (seen.has(key)) return { error: 'duplicate-tile', nodes: null };
    seen.add(key);
  }

  // Closure back to node 0 tile/heading.
  const last = nodes[nodes.length - 1];
  const lastExitHeading = normalizeHeading(last.heading + TRACK_EXIT_HEADING_DELTA[last.type]);
  const lastVec = headingVector(lastExitHeading);
  if (
    last.dx + lastVec.dx !== nodes[0].dx ||
    last.dz + lastVec.dz !== nodes[0].dz ||
    lastExitHeading !== nodes[0].heading
  ) {
    return { error: 'not-closed', nodes: null };
  }

  // Balanced height profile.
  let heightDelta = 0;
  for (const node of nodes) heightDelta += TRACK_HEIGHT_DELTA[node.type];
  if (heightDelta !== 0) return { error: 'unbalanced-height', nodes: null };

  return { error: null, nodes: Object.freeze(nodes) };
}

// -----------------------------------------------------------------------------
// Catalog construction
// -----------------------------------------------------------------------------

function makeCatalogBlueprint(
  id: BlueprintId,
  description: string,
  nodes: readonly RawRelativeNode[],
): CoasterBlueprint {
  const relativeNodes: readonly BlueprintRelativeNode[] = Object.freeze(
    nodes.map((node) =>
      Object.freeze({
        dx: node.dx,
        dz: node.dz,
        type: node.type,
        heading: node.heading,
      }),
    ),
  );
  const { ratings } = computeRelativeRatings(relativeNodes, BLUEPRINT_REFERENCE_STATION_Y);
  const estimatedCost = costOfNodes(relativeNodes);
  return Object.freeze({
    id,
    name: BLUEPRINT_NAMES[id],
    description,
    estimatedCost,
    ratings,
    relativeNodes,
  });
}

const CATALOG_BLUEPRINTS: readonly CoasterBlueprint[] = Object.freeze(
  RAW_BLUEPRINTS.map((raw) => makeCatalogBlueprint(raw.id, raw.description, raw.nodes)),
);

/** Independent deeply-frozen copy of one catalog blueprint snapshot. */
function cloneFrozenBlueprint(bp: CoasterBlueprint): CoasterBlueprint {
  const relativeNodes = Object.freeze(
    bp.relativeNodes.map((node) =>
      Object.freeze({
        dx: node.dx,
        dz: node.dz,
        type: node.type,
        heading: node.heading,
      }),
    ),
  );
  return Object.freeze({
    id: bp.id,
    name: bp.name,
    description: bp.description,
    estimatedCost: bp.estimatedCost,
    ratings: Object.freeze({
      maxSpeed: bp.ratings.maxSpeed,
      maxDrop: bp.ratings.maxDrop,
      airtimeSeconds: bp.ratings.airtimeSeconds,
      maxLateralG: bp.ratings.maxLateralG,
      excitement: bp.ratings.excitement,
      intensity: bp.ratings.intensity,
      nausea: bp.ratings.nausea,
    }),
    relativeNodes,
  });
}

// -----------------------------------------------------------------------------
// Preview / placement helpers
// -----------------------------------------------------------------------------

function makeEmptyPreview(
  blueprintId: BlueprintId,
  anchor: GridPos,
  rotation: BuildRotation,
  error: BlueprintPlacementError,
  estimatedCost: number,
  cost: number,
  affordable: boolean,
  researchAvailable: boolean,
  requiredSpecials: readonly TrackSpecialType[],
): BlueprintPlacementPreview {
  return Object.freeze({
    valid: false,
    error,
    blueprintId,
    anchor: Object.freeze({ x: anchor.x, z: anchor.z }),
    rotation,
    nodes: Object.freeze([]),
    footprint: Object.freeze([]),
    bounds: null,
    cost,
    estimatedCost,
    affordable,
    researchAvailable,
    ratings: null,
    length: null,
    worldPoints: Object.freeze([]),
    requiredSpecials: Object.freeze([...requiredSpecials]),
  });
}

function safeCanAfford(context: BlueprintPlacementContext, cost: number): boolean {
  try {
    return context.economy.canAfford(cost);
  } catch {
    return false;
  }
}

function resolveBlueprint(
  blueprint: BlueprintId | CoasterBlueprint,
): { readonly bp: CoasterBlueprint; readonly nodes: readonly BlueprintRelativeNode[] } | null {
  if (typeof blueprint === 'string') {
    const found = CATALOG_BLUEPRINTS.find((candidate) => candidate.id === blueprint);
    if (found === undefined) return null;
    const structure = validateStructure(found);
    if (structure.error !== null || structure.nodes === null) return null;
    return { bp: found, nodes: structure.nodes };
  }
  if (!isPlainRecord(blueprint)) return null;
  const candidate = blueprint as CoasterBlueprint;
  if (!isBlueprintId(candidate.id)) return null;
  const structure = validateStructure(candidate);
  if (structure.error !== null || structure.nodes === null) return null;
  return { bp: candidate, nodes: structure.nodes };
}

function mapBuilderErrorToPlacement(
  context: BlueprintPlacementContext,
  node: TrackNode,
): BlueprintPlacementError {
  try {
    const err = context.builder.getPlacementError(node.x, node.z, node.type, node.heading);
    switch (err) {
      case 'out-of-bounds':
      case 'exit-out-of-bounds':
        return 'out-of-bounds';
      case 'already-closed':
        return 'existing-track';
      case 'water':
        return 'water';
      case 'terrain-clearance':
        return 'terrain-clearance';
      case 'tile-occupied':
      case 'exit-blocked':
        return 'tile-occupied';
      default:
        return 'tile-occupied';
    }
  } catch {
    return 'tile-occupied';
  }
}

function ledgerTransactions(
  economy: BlueprintPlacementContext['economy'],
): readonly Transaction[] {
  const txs = (economy as unknown as { transactions?: unknown }).transactions;
  return Array.isArray(txs) ? (txs as readonly Transaction[]) : [];
}

function lastLedgerId(economy: BlueprintPlacementContext['economy']): number {
  const txs = ledgerTransactions(economy);
  return txs.length > 0 ? txs[txs.length - 1].id : 0;
}

// -----------------------------------------------------------------------------
// BlueprintCatalog implementation
// -----------------------------------------------------------------------------

/**
 * Stateless blueprint catalog + preview/placement implementing
 * `BlueprintCatalog`.
 */
export class BlueprintCatalog implements BlueprintCatalogContract {
  readonly blueprints: readonly CoasterBlueprint[];

  constructor() {
    this.blueprints = Object.freeze(CATALOG_BLUEPRINTS.map(cloneFrozenBlueprint));
    Object.freeze(this);
  }

  getBlueprint(id: BlueprintId): CoasterBlueprint | null {
    if (typeof id !== 'string') return null;
    for (const blueprint of this.blueprints) {
      if (blueprint.id === id) return blueprint;
    }
    return null;
  }

  validateBlueprint(blueprint: CoasterBlueprint): BlueprintValidationResult {
    const structure = validateStructure(blueprint);
    const rawNodes = isPlainRecord(blueprint) && Array.isArray(blueprint.relativeNodes)
      ? blueprint.relativeNodes
      : [];
    const nodeCount = rawNodes.length;
    const inputCost =
      isPlainRecord(blueprint) &&
      typeof blueprint.estimatedCost === 'number' &&
      Number.isFinite(blueprint.estimatedCost)
        ? blueprint.estimatedCost
        : 0;

    if (structure.error !== null || structure.nodes === null) {
      return Object.freeze({
        valid: false,
        error: structure.error ?? 'invalid-node',
        nodeCount,
        cost: 0,
        estimatedCost: inputCost,
        ratings: null,
        footprint: Object.freeze([]),
        bounds: null,
        requiredSpecials: Object.freeze([]),
      });
    }

    const nodes = structure.nodes;
    const cost = costOfNodes(nodes);
    const { ratings } = computeRelativeRatings(nodes, BLUEPRINT_REFERENCE_STATION_Y);
    const footprint: GridPos[] = nodes.map((node) =>
      Object.freeze({ x: node.dx, z: node.dz }),
    );
    let minX = nodes[0].dx;
    let maxX = nodes[0].dx;
    let minZ = nodes[0].dz;
    let maxZ = nodes[0].dz;
    for (const node of nodes) {
      if (node.dx < minX) minX = node.dx;
      if (node.dx > maxX) maxX = node.dx;
      if (node.dz < minZ) minZ = node.dz;
      if (node.dz > maxZ) maxZ = node.dz;
    }
    const bounds: BlueprintBounds = Object.freeze({ minX, maxX, minZ, maxZ });
    const requiredSpecials = requiredSpecialsOf(nodes);
    return Object.freeze({
      valid: true,
      error: null,
      nodeCount,
      cost,
      estimatedCost: inputCost,
      ratings,
      footprint: Object.freeze(footprint),
      bounds,
      requiredSpecials: Object.freeze(requiredSpecials),
    });
  }

  preview(
    blueprint: BlueprintId | CoasterBlueprint,
    anchor: GridPos,
    rotation: BuildRotation,
    context: BlueprintPlacementContext,
  ): BlueprintPlacementPreview {
    const requestedId =
      typeof blueprint === 'string'
        ? (blueprint as BlueprintId)
        : isPlainRecord(blueprint) && typeof blueprint.id === 'string'
          ? (blueprint.id as BlueprintId)
          : ('' as BlueprintId);
    const anchorX =
      isPlainRecord(anchor) && typeof anchor.x === 'number' ? anchor.x : Number.NaN;
    const anchorZ =
      isPlainRecord(anchor) && typeof anchor.z === 'number' ? anchor.z : Number.NaN;
    const anchorEcho = { x: anchorX, z: anchorZ } as GridPos;

    const resolved = resolveBlueprint(blueprint);
    if (resolved === null) {
      const estimatedCost =
        isPlainRecord(blueprint) &&
        typeof blueprint.estimatedCost === 'number' &&
        Number.isFinite(blueprint.estimatedCost)
          ? blueprint.estimatedCost
          : 0;
      return makeEmptyPreview(
        requestedId,
        anchorEcho,
        rotation,
        'invalid-blueprint',
        estimatedCost,
        0,
        safeCanAfford(context, 0),
        true,
        [],
      );
    }

    const { bp, nodes: relNodes } = resolved;
    const cost = costOfNodes(relNodes);
    const estimatedCost =
      typeof bp.estimatedCost === 'number' && Number.isFinite(bp.estimatedCost)
        ? bp.estimatedCost
        : cost;
    const requiredSpecials = requiredSpecialsOf(relNodes);
    const researchAvailable = requiredSpecials.every((special) => {
      const research = context.research;
      if (research === undefined) return true;
      if (typeof research.isTrackSpecialUnlocked !== 'function') return true;
      return research.isTrackSpecialUnlocked(special);
    });
    const affordable = safeCanAfford(context, cost);

    if (!isBuildRotation(rotation)) {
      return makeEmptyPreview(
        bp.id,
        anchorEcho,
        rotation,
        'invalid-rotation',
        estimatedCost,
        cost,
        affordable,
        researchAvailable,
        requiredSpecials,
      );
    }

    if (
      !isPlainRecord(anchor) ||
      typeof anchor.x !== 'number' ||
      typeof anchor.z !== 'number' ||
      !isTileInBounds(anchor.x, anchor.z)
    ) {
      return makeEmptyPreview(
        bp.id,
        anchorEcho,
        rotation,
        'invalid-anchor',
        estimatedCost,
        cost,
        affordable,
        researchAvailable,
        requiredSpecials,
      );
    }

    const anchorTileX = anchor.x;
    const anchorTileZ = anchor.z;
    let y = maxTerrainCornerWorldY(context.map, anchorTileX, anchorTileZ) + TRACK_CLEARANCE_Y;

    const rotatedNodes: TrackNode[] = [];
    const footprint: GridPos[] = [];
    const worldPoints: WorldPoint[] = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (let i = 0; i < relNodes.length; i++) {
      const rel = relNodes[i];
      if (i > 0) {
        const prev = relNodes[i - 1];
        y += TRACK_HEIGHT_DELTA[prev.type];
      }
      const offset = rotateOffset(rel.dx, rel.dz, rotation);
      const x = anchorTileX + offset.dx;
      const z = anchorTileZ + offset.dz;
      const heading = normalizeHeading(rel.heading + rotation);
      const node: TrackNode = Object.freeze({ x, z, y, heading, type: rel.type });
      rotatedNodes.push(node);
      footprint.push(Object.freeze({ x, z }));
      worldPoints.push(Object.freeze({ x: x + 0.5, y, z: z + 0.5 }));
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }

    const bounds: BlueprintBounds = Object.freeze({ minX, maxX, minZ, maxZ });
    const path = buildCoasterPath(rotatedNodes);
    const ratings = calibrateRatings(path);

    // Placement validation order (first failure wins).
    let error: BlueprintPlacementError | null = null;

    // 4. out-of-bounds
    for (const node of rotatedNodes) {
      if (!isTileInBounds(node.x, node.z)) {
        error = 'out-of-bounds';
        break;
      }
    }

    // 5. existing-track (builder chain non-empty OR target tile track occupancy)
    if (error === null) {
      if (context.builder.getNodes().length > 0) {
        error = 'existing-track';
      } else {
        for (const node of rotatedNodes) {
          const tile = context.map.getTile(node.x, node.z);
          if (tile !== null && tile.occupancy === 'track') {
            error = 'existing-track';
            break;
          }
        }
      }
    }

    // 6. tile-occupied (any non-empty occupancy other than track)
    if (error === null) {
      for (const node of rotatedNodes) {
        const tile = context.map.getTile(node.x, node.z);
        if (tile !== null && tile.occupancy !== 'empty') {
          error = 'tile-occupied';
          break;
        }
      }
    }

    // 7. water
    if (error === null) {
      for (const node of rotatedNodes) {
        const tile = context.map.getTile(node.x, node.z);
        if (tile !== null && tile.surface === 'water') {
          error = 'water';
          break;
        }
      }
    }

    // 8. terrain-clearance
    if (error === null) {
      for (const node of rotatedNodes) {
        const terrainY = maxTerrainCornerWorldY(context.map, node.x, node.z);
        if (node.y < terrainY + TRACK_CLEARANCE_Y) {
          error = 'terrain-clearance';
          break;
        }
      }
    }

    // 9. research-locked
    if (error === null && !researchAvailable) {
      error = 'research-locked';
    }

    // 10. insufficient-funds
    if (error === null && !affordable) {
      error = 'insufficient-funds';
    }

    return Object.freeze({
      valid: error === null,
      error,
      blueprintId: bp.id,
      anchor: Object.freeze({ x: anchorTileX, z: anchorTileZ }),
      rotation,
      nodes: Object.freeze(rotatedNodes),
      footprint: Object.freeze(footprint),
      bounds,
      cost,
      estimatedCost,
      affordable,
      researchAvailable,
      ratings,
      length: path.length,
      worldPoints: Object.freeze(worldPoints),
      requiredSpecials: Object.freeze([...requiredSpecials]),
    });
  }

  place(
    blueprint: BlueprintId | CoasterBlueprint,
    anchor: GridPos,
    rotation: BuildRotation,
    context: BlueprintPlacementContext,
  ): BlueprintPlacementResult {
    const preview = this.preview(blueprint, anchor, rotation, context);
    if (!preview.valid || preview.error !== null) {
      return Object.freeze({
        ok: false,
        error: preview.error,
        preview,
        coaster: null,
        chargedCost: 0,
        transactionId: null,
        builderRevision: null,
      });
    }

    const resolved = resolveBlueprint(blueprint);
    if (resolved === null) {
      return Object.freeze({
        ok: false,
        error: 'invalid-blueprint' as BlueprintPlacementError,
        preview,
        coaster: null,
        chargedCost: 0,
        transactionId: null,
        builderRevision: null,
      });
    }
    const bp = resolved.bp;
    const cost = preview.cost;

    let stamped = 0;
    let failure: BlueprintPlacementError | null = null;
    let coaster: Coaster | null = null;
    try {
      for (const node of preview.nodes) {
        const placed = context.builder.placePiece(node.x, node.z, node.type, node.heading);
        if (placed === null) {
          failure = mapBuilderErrorToPlacement(context, node);
          break;
        }
        stamped += 1;
      }
      if (failure === null) {
        coaster = context.builder.getCoaster();
        if (coaster === null || !context.builder.isClosed()) {
          failure = 'tile-occupied';
          coaster = null;
        }
      }
    } catch {
      failure = 'tile-occupied';
      coaster = null;
    }

    if (failure === null && coaster !== null) {
      const prevLastId = lastLedgerId(context.economy);
      let charged = false;
      try {
        charged = context.economy.spend(
          cost,
          'build',
          `${BLUEPRINT_BUILD_LABEL_PREFIX}${bp.name}`,
        );
      } catch {
        charged = false;
      }
      if (!charged) {
        failure = 'insufficient-funds';
      } else {
        const txs = ledgerTransactions(context.economy);
        const last = txs.length > 0 ? txs[txs.length - 1] : null;
        const transactionId = last !== null && last.id > prevLastId ? last.id : null;
        return Object.freeze({
          ok: true,
          error: null,
          preview,
          coaster,
          chargedCost: cost,
          transactionId,
          builderRevision: context.builder.revision,
        });
      }
    }

    // Atomic rollback of any stamped nodes (no cost charged).
    for (let i = 0; i < stamped; i++) {
      try {
        context.builder.undo();
      } catch {
        // Best-effort rollback: keep unwinding remaining nodes.
      }
    }
    return Object.freeze({
      ok: false,
      error: failure ?? 'tile-occupied',
      preview,
      coaster: null,
      chargedCost: 0,
      transactionId: null,
      builderRevision: null,
    });
  }
}
