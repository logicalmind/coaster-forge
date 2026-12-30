/**
 * CoasterForge — ScenarioCatalog (Milestone 7, T7.1)
 * =============================================================================
 * Deterministic scenario preset catalog implementing the locked
 * `ScenarioCatalog` contract in `src/core/types.ts`.
 *
 * Exposes the five locked definitions in `SCENARIO_IDS` order and generates
 * deterministic 33 × 33 corner-height lattices for each preset using pure
 * arithmetic (no `Math.random`, no clock, no DOM/three). Guarantees for every
 * preset: 1089 integer levels in [0, 12], adjacent slope <= 1, a dry entrance
 * plaza of `entranceDryRadius` Chebyshev tiles around PARK_ENTRANCE, and at
 * least one water tile. Repeated calls and separate catalog instances return
 * equal, independent snapshots.
 */
import {
  CORNER_LATTICE_SIZE,
  MAX_ELEVATION,
  MIN_ELEVATION,
  SCENARIO_DEFINITIONS,
  SCENARIO_IDS,
  WATER_LEVEL,
  type ScenarioCatalog as ScenarioCatalogContract,
  type ScenarioDefinition,
  type ScenarioId,
  type ScenarioTerrain,
} from '../types.ts';

const LATTICE = CORNER_LATTICE_SIZE;
const LATTICE_POINTS = LATTICE * LATTICE;

/** Clones and freezes one locked scenario definition. */
function cloneDefinition(definition: ScenarioDefinition): ScenarioDefinition {
  return Object.freeze({
    ...definition,
    terrain: Object.freeze({ ...definition.terrain }),
    objectives: Object.freeze(
      definition.objectives.map((objective) => Object.freeze({ ...objective })),
    ),
  });
}

function clampLevel(value: number): number {
  if (value < MIN_ELEVATION) return MIN_ELEVATION;
  if (value > MAX_ELEVATION) return MAX_ELEVATION;
  return value;
}

/** Manhattan distance between two lattice points. */
function manhattan(cx: number, cz: number, x: number, z: number): number {
  return Math.abs(cx - x) + Math.abs(cz - z);
}

interface Point {
  readonly x: number;
  readonly z: number;
}

/** Deterministic hill centers for a preset (placed away from the dry plaza). */
function hillCenters(preset: string, seed: number): readonly Point[] {
  const drift = seed % 3;
  switch (preset) {
    case 'canyon':
      return [
        { x: 4 + drift, z: 13 },
        { x: 27 - drift, z: 27 },
      ];
    case 'alpine':
      return [
        { x: 5, z: 8 },
        { x: 27 - drift, z: 12 + drift },
        { x: 8 + drift, z: 25 },
      ];
    case 'budget_plains':
      return [
        { x: 8 + drift, z: 18 },
        { x: 24 - drift, z: 14 },
      ];
    case 'thrill_hills':
      return [
        { x: 9 + drift, z: 13 },
        { x: 22 - drift, z: 14 },
        { x: 16, z: 19 },
      ];
    default:
      return [];
  }
}

/**
 * Water cap level for lattice point (cx, cz), or `null` when the point lies
 * outside the water feature. Bands are one level wide so caps are naturally
 * 1-Lipschitz; the final Lipschitz minorant smooths any hill/water boundary.
 */
function waterCap(
  preset: string,
  seed: number,
  cx: number,
  cz: number,
  waterLevel: number,
): number | null {
  const deep = Math.max(MIN_ELEVATION, waterLevel - 2);
  const mid = Math.max(MIN_ELEVATION, waterLevel - 1);
  const shore = Math.max(MIN_ELEVATION, waterLevel);

  switch (preset) {
    case 'canyon': {
      const riverZ = 18 + (seed % 5);
      const d = Math.abs(cz - riverZ);
      if (d <= 1) return deep;
      if (d === 2) return mid;
      if (d === 3) return shore;
      return null;
    }
    case 'alpine': {
      const lakeX = 14 + (seed % 5);
      const lakeZ = 23;
      const d = manhattan(cx, cz, lakeX, lakeZ);
      if (d <= 2) return deep;
      if (d === 3) return mid;
      if (d === 4) return shore;
      return null;
    }
    case 'budget_plains': {
      const pondA: Point = { x: 25 + (seed % 2), z: 26 + ((seed >> 1) % 2) };
      const pondB: Point = { x: 6 + (seed % 3), z: 27 };
      const d = Math.min(manhattan(cx, cz, pondA.x, pondA.z), manhattan(cx, cz, pondB.x, pondB.z));
      if (d <= 1) return deep;
      if (d === 2) return mid;
      if (d === 3) return shore;
      return null;
    }
    case 'thrill_hills': {
      const shift = seed % 3;
      const lakeA: Point = { x: 7 + shift, z: 24 };
      const lakeB: Point = { x: 25 - shift, z: 24 };
      const d = Math.min(manhattan(cx, cz, lakeA.x, lakeA.z), manhattan(cx, cz, lakeB.x, lakeB.z));
      if (d <= 2) return deep;
      if (d === 3) return mid;
      if (d === 4) return shore;
      return null;
    }
    default:
      return null;
  }
}

/** Raw pre-smoothing lattice for a non-meadows preset. */
function rawLattice(
  preset: string,
  seed: number,
  baseLevel: number,
  relief: number,
  waterLevel: number,
): number[] {
  const hills = hillCenters(preset, seed);
  const raw = new Array<number>(LATTICE_POINTS);
  for (let cz = 0; cz < LATTICE; cz++) {
    for (let cx = 0; cx < LATTICE; cx++) {
      let height = baseLevel;
      if (relief > 0) {
        let bonus = 0;
        for (const center of hills) {
          const d = manhattan(cx, cz, center.x, center.z);
          const candidate = relief - d;
          if (candidate > bonus) bonus = candidate;
        }
        height += bonus;
      }
      const cap = waterCap(preset, seed, cx, cz, waterLevel);
      if (cap !== null && cap < height) height = cap;
      raw[cz * LATTICE + cx] = clampLevel(height);
    }
  }
  return raw;
}

/**
 * Greatest 1-Lipschitz minorant of `raw` under Manhattan distance:
 *   out[i] = min_j (raw[j] + |cx_i - cx_j| + |cz_i - cz_j|)
 * Guarantees adjacent ±X/±Z corners differ by at most 1 while preserving the
 * minimum raw value (so water features survive).
 */
function lipschitzMinorant(raw: readonly number[]): number[] {
  const out = new Array<number>(LATTICE_POINTS);
  for (let cz = 0; cz < LATTICE; cz++) {
    for (let cx = 0; cx < LATTICE; cx++) {
      const index = cz * LATTICE + cx;
      let best = raw[index];
      for (let sz = 0; sz < LATTICE; sz++) {
        for (let sx = 0; sx < LATTICE; sx++) {
          const source = raw[sz * LATTICE + sx];
          if (source >= best) continue;
          const candidate = source + Math.abs(cx - sx) + Math.abs(cz - sz);
          if (candidate < best) best = candidate;
        }
      }
      out[index] = best;
    }
  }
  return out;
}

/** Exact locked Meadows Sandbox seed (matches the default WorldMap terrain). */
function generateMeadows(baseLevel: number): number[] {
  const heights = new Array<number>(LATTICE_POINTS);
  const centerX = 22;
  const centerZ = 22;
  for (let cz = 0; cz < LATTICE; cz++) {
    for (let cx = 0; cx < LATTICE; cx++) {
      const dx = cx - centerX;
      const dz = cz - centerZ;
      const dist = Math.sqrt(dx * dx + dz * dz);
      let level: number;
      if (dist <= 1) level = 0;
      else if (dist <= 2) level = 1;
      else if (dist <= 3) level = WATER_LEVEL;
      else level = baseLevel;
      heights[cz * LATTICE + cx] = clampLevel(level);
    }
  }
  return heights;
}

/**
 * Deterministic scenario catalog implementing `ScenarioCatalog`.
 * Construct with `new ScenarioCatalog()` (no arguments).
 */
export class ScenarioCatalog implements ScenarioCatalogContract {
  readonly definitions: readonly ScenarioDefinition[];

  private readonly byId = new Map<ScenarioId, ScenarioDefinition>();
  private readonly terrainCache = new Map<ScenarioId, readonly number[]>();

  constructor() {
    const built: ScenarioDefinition[] = [];
    for (const id of SCENARIO_IDS) {
      const definition = cloneDefinition(SCENARIO_DEFINITIONS[id]);
      this.byId.set(id, definition);
      built.push(definition);
    }
    this.definitions = Object.freeze(built);
  }

  getScenario(id: ScenarioId): ScenarioDefinition | null {
    const definition = this.byId.get(id);
    return definition ?? null;
  }

  generateTerrain(id: ScenarioId): ScenarioTerrain | null {
    const definition = this.byId.get(id);
    if (definition === undefined) return null;
    let cached = this.terrainCache.get(id);
    if (cached === undefined) {
      const { preset, seed, baseLevel, relief, waterLevel } = definition.terrain;
      if (preset === 'meadows') {
        cached = generateMeadows(baseLevel);
      } else {
        const raw = rawLattice(preset, seed, baseLevel, relief, waterLevel);
        cached = lipschitzMinorant(raw);
      }
      this.terrainCache.set(id, cached);
    }
    return {
      scenarioId: id,
      palette: definition.palette,
      cornerHeights: cached.slice(),
    };
  }
}
