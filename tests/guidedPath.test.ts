/**
 * CoasterForge — deterministic access-path route guidance unit tests
 * =============================================================================
 * Pure headless Vitest coverage for `nextAccessPathTile`:
 *  - one-square stall service tiles and two-square flat-ride access squares;
 *  - connected vs disconnected path networks (including bridging an isolated
 *    existing path segment);
 *  - footprint exclusion and routing around the ride footprint;
 *  - rejection of the whole request when an access square is intrinsically
 *    blocked (no misleading partial route toward another access square);
 *  - deterministic step ordering and repeated-call stability;
 *  - out-of-bounds / fractional inputs and map-edge non-wrapping;
 *  - mixed elevations: ramp-safe ±1 steps, >1 level gaps, and an existing
 *    elevated path descending to a ground access;
 *  - fresh-park deck-level behaviour (no silent L0 fallback that cannot build).
 */
import { describe, expect, it } from 'vitest';
import {
  MIN_PATH_ELEVATION,
  type GridPos,
} from '../src/core/types.ts';
import { WorldMap } from '../src/core/grid/WorldMap.ts';
import {
  checkFlatRidePlacement,
  checkStallPlacement,
} from '../src/core/grid/PlacementFeedback.ts';
import {
  nextAccessPathTile,
  type PathGuideMap,
} from '../src/core/grid/GuidedPath.ts';
import { computeReachable } from '../src/core/guests/Pathfinder.ts';

// -----------------------------------------------------------------------------
// Deterministic in-memory guide map for edge-case / tie-break coverage
// -----------------------------------------------------------------------------

class TestGuideMap implements PathGuideMap {
  readonly width: number;
  readonly height: number;
  private readonly paths = new Map<number, number>();
  private readonly blocked = new Set<number>();

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }

  indexOf(x: number, z: number): number {
    return z * this.width + x;
  }

  setPath(x: number, z: number, elevation: number): this {
    this.paths.set(this.indexOf(x, z), elevation);
    return this;
  }

  block(x: number, z: number): this {
    this.blocked.add(this.indexOf(x, z));
    return this;
  }

  private inBounds(x: number, z: number): boolean {
    return x >= 0 && z >= 0 && x < this.width && z < this.height;
  }

  getPathElevation(x: number, z: number): number | null {
    if (!this.inBounds(x, z)) return null;
    return this.paths.get(this.indexOf(x, z)) ?? null;
  }

  canPlacePathAt(x: number, z: number, _elevation: number): boolean {
    if (!this.inBounds(x, z)) return false;
    const key = this.indexOf(x, z);
    if (this.paths.has(key) || this.blocked.has(key)) return false;
    return true;
  }
}

function entranceLevel(world: WorldMap): number {
  const entrance = world.getEntrance();
  const level = world.getGroundPathElevation(entrance.x, entrance.z);
  expect(level).not.toBeNull();
  return level!;
}

// -----------------------------------------------------------------------------
// One-square stalls
// -----------------------------------------------------------------------------

describe('nextAccessPathTile — one-square stalls', () => {
  it('guides a fresh park from the gate to the stall service square', () => {
    const world = new WorldMap();
    const entrance = world.getEntrance();
    const level = entranceLevel(world);
    expect(level).toBe(3);

    // Burger stall at (17,1) facing west → service tile (16,1).
    const service: GridPos = { x: 16, z: 1 };
    const footprint: readonly GridPos[] = [{ x: 17, z: 1 }];
    const before = checkStallPlacement(world, 17, 1, 'burger', 270);
    expect(before.reason).toBe('missing-path');
    expect(before.entranceAccess).toEqual(service);
    expect(before.footprint).toEqual(footprint);

    let connected = computeReachable(world, entrance);
    expect([...connected]).toEqual([entrance.z * world.width + entrance.x]);

    const revisionBefore = world.revision;
    const next = nextAccessPathTile(world, connected, [service], footprint, level);
    expect(next).toEqual(service);
    // Pure read: the guide never mutates the map.
    expect(world.revision).toBe(revisionBefore);
    expect(world.getPathElevation(service.x, service.z)).toBeNull();

    expect(world.placePath(service.x, service.z)).toBe(true);
    connected = computeReachable(world, entrance);
    expect(checkStallPlacement(world, 17, 1, 'burger', 270).reason).toBeNull();
    expect(
      nextAccessPathTile(world, connected, [service], footprint, level),
    ).toBeNull();
  });

  it('advances one deterministic step at a time until a two-tile approach is connected', () => {
    const world = new WorldMap();
    const entrance = world.getEntrance();
    const level = entranceLevel(world);
    const service: GridPos = { x: 16, z: 2 };
    const footprint: readonly GridPos[] = [{ x: 16, z: 3 }];
    expect(checkStallPlacement(world, 16, 3, 'drinks', 0).reason).toBe('missing-path');

    let connected = computeReachable(world, entrance);
    const first = nextAccessPathTile(world, connected, [service], footprint, level);
    expect(first).toEqual({ x: 16, z: 1 });
    expect(footprint).not.toContainEqual(first);
    expect(world.placePath(first!.x, first!.z)).toBe(true);

    connected = computeReachable(world, entrance);
    const second = nextAccessPathTile(world, connected, [service], footprint, level);
    expect(second).toEqual(service);
    expect(world.placePath(second!.x, second!.z)).toBe(true);

    connected = computeReachable(world, entrance);
    expect(checkStallPlacement(world, 16, 3, 'drinks', 0).reason).toBeNull();
    expect(
      nextAccessPathTile(world, connected, [service], footprint, level),
    ).toBeNull();
  });

  it('does not fall back to an unbuildable deck level on a fresh park', () => {
    const world = new WorldMap();
    const entrance = world.getEntrance();
    const level = entranceLevel(world);
    const service: GridPos = { x: 16, z: 1 };
    const footprint: readonly GridPos[] = [{ x: 17, z: 1 }];
    const connected = computeReachable(world, entrance);

    expect(
      nextAccessPathTile(world, connected, [service], footprint, level),
    ).toEqual(service);
    // The hard-coded legacy default L0 sits below the meadow's ground L3, so
    // no ground path can be built there; the helper must not suggest one.
    expect(
      world.canPlacePathAt(service.x, service.z, MIN_PATH_ELEVATION),
    ).toBe(false);
    expect(
      nextAccessPathTile(
        world,
        connected,
        [service],
        footprint,
        MIN_PATH_ELEVATION,
      ),
    ).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// Two-square flat rides
// -----------------------------------------------------------------------------

describe('nextAccessPathTile — two-square flat rides', () => {
  it('connects both access squares one step at a time and leaves the footprint clear', () => {
    const world = new WorldMap();
    const entrance = world.getEntrance();
    const level = entranceLevel(world);
    const anchor = { x: 14, z: 2 };
    const type = 'ferris_wheel' as const;
    const rotation = 0 as const;

    let connected = computeReachable(world, entrance);
    const built: GridPos[] = [];
    for (let guard = 0; guard < 12; guard++) {
      const check = checkFlatRidePlacement(
        world,
        anchor.x,
        anchor.z,
        type,
        rotation,
      );
      if (check.reason === null) break;
      expect(['missing-path', 'disconnected-path']).toContain(check.reason);
      const access = [check.entranceAccess, check.exitAccess].filter(
        (pos): pos is GridPos => pos !== null,
      );
      const next = nextAccessPathTile(
        world,
        connected,
        access,
        check.footprint,
        level,
      );
      expect(next).not.toBeNull();
      expect(check.footprint).not.toContainEqual(next);
      expect(world.placePathAt(next!.x, next!.z, level)).toBe(true);
      built.push(next!);
      connected = computeReachable(world, entrance);
    }

    const finalCheck = checkFlatRidePlacement(
      world,
      anchor.x,
      anchor.z,
      type,
      rotation,
    );
    expect(finalCheck.reason).toBeNull();
    expect(built).toEqual([
      { x: 16, z: 1 },
      { x: 15, z: 1 },
      { x: 14, z: 1 },
    ]);
    expect(new Set(built.map((pos) => `${pos.x},${pos.z}`)).size).toBe(
      built.length,
    );
    for (const access of [finalCheck.entranceAccess, finalCheck.exitAccess]) {
      expect(access).not.toBeNull();
      expect(
        connected.has(access!.z * world.width + access!.x),
      ).toBe(true);
    }
    expect(
      nextAccessPathTile(
        world,
        connected,
        [finalCheck.entranceAccess!, finalCheck.exitAccess!],
        finalCheck.footprint,
        level,
      ),
    ).toBeNull();
  });

  it('returns null when every access square is already connected', () => {
    const world = new WorldMap();
    const entrance = world.getEntrance();
    const level = entranceLevel(world);
    // Connect both access squares of the flat ride at (14,2), rotation 0,
    // to the gate along row z=1.
    for (let x = 16; x >= 14; x--) {
      expect(world.placePath(x, 1)).toBe(true);
    }
    const connected = computeReachable(world, entrance);
    expect(
      nextAccessPathTile(
        world,
        connected,
        [
          { x: 14, z: 1 },
          { x: 15, z: 1 },
        ],
        [{ x: 14, z: 2 }, { x: 15, z: 2 }, { x: 14, z: 3 }, { x: 15, z: 3 }],
        level,
      ),
    ).toBeNull();
  });

  it('bridges a disconnected existing path segment and stops once connected', () => {
    const world = new WorldMap();
    const entrance = world.getEntrance();
    const level = entranceLevel(world);
    // Existing walkable segment disconnected from the gate by two tiles.
    expect(world.placePath(16, 3)).toBe(true);
    expect(world.placePath(16, 4)).toBe(true);
    const access: readonly GridPos[] = [{ x: 16, z: 3 }];
    const footprint: readonly GridPos[] = [{ x: 17, z: 3 }];

    let connected = computeReachable(world, entrance);
    expect(connected.has(3 * world.width + 16)).toBe(false);
    expect(world.getPathElevation(16, 3)).toBe(level);

    const first = nextAccessPathTile(world, connected, access, footprint, level);
    expect(first).toEqual({ x: 16, z: 1 });
    expect(world.placePath(first!.x, first!.z)).toBe(true);

    connected = computeReachable(world, entrance);
    const second = nextAccessPathTile(world, connected, access, footprint, level);
    expect(second).toEqual({ x: 16, z: 2 });
    expect(world.placePath(second!.x, second!.z)).toBe(true);

    connected = computeReachable(world, entrance);
    expect(connected.has(3 * world.width + 16)).toBe(true);
    expect(
      nextAccessPathTile(world, connected, access, footprint, level),
    ).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// Footprint exclusion and intrinsically blocked access squares
// -----------------------------------------------------------------------------

describe('nextAccessPathTile — footprint and blocked-access guards', () => {
  it('routes around the footprint instead of stepping through it', () => {
    const map = new TestGuideMap(7, 5);
    map.setPath(1, 2, 0);
    const connected = new Set([map.indexOf(1, 2)]);
    const footprint: readonly GridPos[] = [
      { x: 2, z: 2 },
      { x: 3, z: 2 },
    ];
    const access: readonly GridPos[] = [{ x: 4, z: 2 }];

    const first = nextAccessPathTile(map, connected, access, footprint, 0);
    expect(first).toEqual({ x: 1, z: 3 });
    expect(footprint).not.toContainEqual(first);

    const route: GridPos[] = [];
    let suggested = first;
    while (suggested !== null) {
      expect(route.length).toBeLessThan(20);
      expect(footprint).not.toContainEqual(suggested);
      expect(suggested.x).toBeGreaterThanOrEqual(0);
      expect(suggested.x).toBeLessThan(map.width);
      expect(suggested.z).toBeGreaterThanOrEqual(0);
      expect(suggested.z).toBeLessThan(map.height);
      route.push(suggested);
      map.setPath(suggested.x, suggested.z, 0);
      connected.add(map.indexOf(suggested.x, suggested.z));
      suggested = nextAccessPathTile(map, connected, access, footprint, 0);
    }
    expect(route.length).toBeGreaterThan(0);
    expect(connected.has(map.indexOf(4, 2))).toBe(true);
  });

  it('rejects an access square that lies inside the footprint', () => {
    const map = new TestGuideMap(7, 5);
    map.setPath(1, 2, 0);
    const connected = new Set([map.indexOf(1, 2)]);
    const footprint: readonly GridPos[] = [{ x: 3, z: 2 }];
    expect(
      nextAccessPathTile(map, connected, [{ x: 3, z: 2 }], footprint, 0),
    ).toBeNull();
    // One missing access square blocked by the footprint poisons the request
    // even though the other access square is reachable.
    expect(
      nextAccessPathTile(
        map,
        connected,
        [
          { x: 3, z: 2 },
          { x: 4, z: 2 },
        ],
        footprint,
        0,
      ),
    ).toBeNull();
  });

  it('returns null instead of a partial route when one access square is intrinsically blocked', () => {
    const map = new TestGuideMap(7, 5);
    map.setPath(1, 2, 0);
    map.block(3, 2); // e.g. water/occupied at this deck height
    const connected = new Set([map.indexOf(1, 2)]);
    const blockedAccess: GridPos = { x: 3, z: 2 };
    const reachableAccess: GridPos = { x: 4, z: 2 };

    // With both access squares required, the blocked one makes placement
    // impossible: never send the player down a partial route to the other.
    expect(
      nextAccessPathTile(
        map,
        connected,
        [blockedAccess, reachableAccess],
        [],
        0,
      ),
    ).toBeNull();
    // Sanity check: the reachable access alone does have a route.
    expect(
      nextAccessPathTile(map, connected, [reachableAccess], [], 0),
    ).not.toBeNull();
  });

  it('rejects a flat-ride request on the real map when one access square is occupied', () => {
    const world = new WorldMap();
    const entrance = world.getEntrance();
    const level = entranceLevel(world);
    // Occupy the north entrance access (14,1) of the flat ride at (14,2).
    expect(world.placeScenery(14, 1, 'tree_pine', 0)).not.toBeNull();
    const check = checkFlatRidePlacement(world, 14, 2, 'ferris_wheel', 0);
    expect(check.reason).toBe('occupied');
    const connected = computeReachable(world, entrance);
    expect(
      nextAccessPathTile(
        world,
        connected,
        [
          { x: 14, z: 1 },
          { x: 15, z: 1 },
        ],
        check.footprint,
        level,
      ),
    ).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// Determinism, out-of-bounds and edge handling
// -----------------------------------------------------------------------------

describe('nextAccessPathTile — determinism and bounds', () => {
  it('expands neighbours in stable south, east, west, north order across calls', () => {
    const target: GridPos = { x: 3, z: 3 };
    const results: Array<GridPos | null> = [];
    const map = new TestGuideMap(7, 5).setPath(1, 2, 0);
    const connected = new Set([map.indexOf(1, 2)]);
    for (let i = 0; i < 5; i++) {
      results.push(nextAccessPathTile(map, connected, [target], [], 0));
    }
    expect(results[0]).toEqual({ x: 1, z: 3 });
    for (const result of results) expect(result).toEqual(results[0]);

    // A fresh but identical map produces the same answer.
    const freshMap = new TestGuideMap(7, 5).setPath(1, 2, 0);
    expect(
      nextAccessPathTile(
        freshMap,
        new Set([freshMap.indexOf(1, 2)]),
        [target],
        [],
        0,
      ),
    ).toEqual({ x: 1, z: 3 });
  });

  it('rejects out-of-bounds and fractional access coordinates', () => {
    const map = new TestGuideMap(5, 5).setPath(1, 1, 0);
    const connected = new Set([map.indexOf(1, 1)]);
    const invalid: readonly GridPos[] = [
      { x: -1, z: 1 },
      { x: 5, z: 1 },
      { x: 1, z: -1 },
      { x: 1, z: 5 },
      { x: 1.5, z: 1 },
      { x: 1, z: Number.NaN },
    ];
    for (const pos of invalid) {
      expect(
        nextAccessPathTile(map, connected, [pos], [], 0),
      ).toBeNull();
    }
    // One reachable access + one out-of-bounds access still rejects.
    expect(
      nextAccessPathTile(
        map,
        connected,
        [{ x: 2, z: 1 }, { x: 5, z: 1 }],
        [],
        0,
      ),
    ).toBeNull();
  });

  it('clips route exploration at the map edges without wrapping rows', () => {
    const map = new TestGuideMap(5, 5).setPath(0, 1, 0);
    // Block every in-bounds neighbour of (0,1); a row-wrap bug from x=-1
    // would otherwise step directly onto the access at (4,1).
    map.block(1, 1).block(0, 0).block(0, 2);
    const connected = new Set([map.indexOf(0, 1)]);
    expect(
      nextAccessPathTile(map, connected, [{ x: 4, z: 1 }], [], 0),
    ).toBeNull();

    // Open map: a corridor along the edge stays in bounds.
    const open = new TestGuideMap(5, 5).setPath(0, 1, 0);
    const edgeNext = nextAccessPathTile(
      open,
      new Set([open.indexOf(0, 1)]),
      [{ x: 0, z: 4 }],
      [],
      0,
    );
    expect(edgeNext).not.toBeNull();
    expect(edgeNext!.x).toBeGreaterThanOrEqual(0);
    expect(edgeNext!.x).toBeLessThan(open.width);
    expect(edgeNext!.z).toBeGreaterThanOrEqual(0);
    expect(edgeNext!.z).toBeLessThan(open.height);
  });

  it('returns null for out-of-bounds access squares on the real map', () => {
    const world = new WorldMap();
    const level = entranceLevel(world);
    const connected = computeReachable(world, world.getEntrance());
    for (const pos of [
      { x: -1, z: 0 },
      { x: world.width, z: 0 },
      { x: 16, z: -1 },
      { x: 16, z: world.height },
    ] as const) {
      expect(
        nextAccessPathTile(world, connected, [pos], [], level),
      ).toBeNull();
    }
  });
});

// -----------------------------------------------------------------------------
// Mixed levels and ramps
// -----------------------------------------------------------------------------

describe('nextAccessPathTile — mixed levels and ramps', () => {
  it('guides a one-level ramp up from a ground path to an elevated deck', () => {
    const world = new WorldMap();
    const entrance = world.getEntrance();
    const ground = entranceLevel(world); // 3
    const elevated = ground + 1; // 4
    expect(world.placePath(16, 1)).toBe(true);

    let connected = computeReachable(world, entrance);
    const access: GridPos = { x: 16, z: 3 };
    expect(world.canPlacePathAt(access.x, access.z, elevated)).toBe(true);

    const first = nextAccessPathTile(world, connected, [access], [], elevated);
    expect(first).toEqual({ x: 16, z: 2 });
    expect(world.placePathAt(first!.x, first!.z, elevated)).toBe(true);
    connected = computeReachable(world, entrance);
    expect(connected.has(2 * world.width + 16)).toBe(true);

    const second = nextAccessPathTile(world, connected, [access], [], elevated);
    expect(second).toEqual(access);
    expect(world.placePathAt(second!.x, second!.z, elevated)).toBe(true);
    connected = computeReachable(world, entrance);
    expect(connected.has(3 * world.width + 16)).toBe(true);
    expect(
      nextAccessPathTile(world, connected, [access], [], elevated),
    ).toBeNull();
  });

  it('refuses a level gap larger than PATH_RAMP_STEP', () => {
    const world = new WorldMap();
    const entrance = world.getEntrance();
    const ground = entranceLevel(world); // 3
    expect(world.placePath(16, 1)).toBe(true); // L3 network
    const connected = computeReachable(world, entrance);
    const access: GridPos = { x: 16, z: 3 };
    // The access and its neighbour are both placeable at L5, but reaching
    // them from the L3 network would need a two-level jump.
    expect(world.canPlacePathAt(16, 2, ground + 2)).toBe(true);
    expect(world.canPlacePathAt(access.x, access.z, ground + 2)).toBe(true);
    expect(
      nextAccessPathTile(world, connected, [access], [], ground + 2),
    ).toBeNull();
  });

  it('steps down a one-level ramp from an existing elevated path to a ground access', () => {
    const world = new WorldMap();
    const entrance = world.getEntrance();
    const ground = entranceLevel(world); // 3
    expect(world.placePathAt(16, 1, ground + 1)).toBe(true);
    let connected = computeReachable(world, entrance);
    expect(connected.has(world.width + 16)).toBe(true);

    const access: GridPos = { x: 16, z: 2 };
    expect(world.canPlacePathAt(access.x, access.z, ground)).toBe(true);
    const next = nextAccessPathTile(world, connected, [access], [], ground);
    expect(next).toEqual(access);
    expect(world.placePathAt(next!.x, next!.z, ground)).toBe(true);
    connected = computeReachable(world, entrance);
    expect(connected.has(2 * world.width + 16)).toBe(true);
  });
});
