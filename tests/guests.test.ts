/**
 * CoasterForge — Milestone 2, T2.1 unit tests
 * =============================================================================
 * Covers deterministic A* pathfinding over connected walkable tiles and the
 * fixed-tick GuestManager contract: spawning at the entrance, deterministic
 * movement, bounded needs, connected stall visits, single-credit stall sales
 * (no double charges), leaving/removal, reset and read-only use of ParkMap.
 *
 * Pure Vitest: no DOM, no Three.js.
 */
import { describe, expect, it } from 'vitest';
import {
  ELEVATION_UNIT,
  GUEST_DEFAULT_SEED,
  GUEST_MAX_COUNT,
  PARK_ENTRANCE,
  type Guest,
  type Tile,
} from '../src/core/types.ts';
import { WorldMap } from '../src/core/grid/WorldMap.ts';
import { EconomyManager } from '../src/core/economy/EconomyManager.ts';
import {
  Pathfinder,
  computeReachable,
  findPath,
  findPathToAny,
} from '../src/core/guests/Pathfinder.ts';
import {
  GuestManager,
  STALL_SALE_PRICES,
} from '../src/core/guests/GuestManager.ts';

// -----------------------------------------------------------------------------
// Fixtures & helpers
// -----------------------------------------------------------------------------

interface ParkFixture {
  readonly map: WorldMap;
  readonly economy: EconomyManager;
}

/**
 * Builds a compact connected park:
 *   entrance (16,0) → path column (16,1)..(16,5)
 *   burger   at (15,2) facing east  (service 16,2)
 *   drinks   at (17,3) facing west  (service 16,3)
 *   restroom at (15,4) facing east  (service 16,4)
 */
function createPark(): ParkFixture {
  const map = new WorldMap();
  const economy = new EconomyManager();
  for (let z = 1; z <= 5; z++) {
    expect(map.placePath(16, z)).toBe(true);
  }
  expect(map.placeStall(15, 2, 'burger', 90)!.serviceTile).toEqual({ x: 16, z: 2 });
  expect(map.placeStall(17, 3, 'drinks', 270)!.serviceTile).toEqual({ x: 16, z: 3 });
  expect(map.placeStall(15, 4, 'restroom', 90)!.serviceTile).toEqual({ x: 16, z: 4 });
  return { map, economy };
}

/** Contract-shaped snapshot of a guest for deterministic comparisons. */
function guestSnapshot(guest: Guest): unknown {
  return {
    id: guest.id,
    state: guest.state,
    position: guest.position,
    tile: guest.tile,
    heading: guest.heading,
    needs: guest.needs,
    targetStallId: guest.targetStallId,
  };
}

function snapshotGuests(manager: GuestManager): unknown[] {
  return manager.getGuests().map(guestSnapshot);
}

/** Advances a manager by `ticks` fixed 1/60 s steps. */
function runTicks(manager: GuestManager, ticks: number): void {
  for (let i = 0; i < ticks; i++) manager.tick(1 / 60);
}

function assertNeedsInBounds(guest: Guest): void {
  for (const [name, value] of Object.entries(guest.needs)) {
    expect(Number.isFinite(value), `${name} finite`).toBe(true);
    expect(value, `${name} >= 0`).toBeGreaterThanOrEqual(0);
    expect(value, `${name} <= 1`).toBeLessThanOrEqual(1);
  }
}

// -----------------------------------------------------------------------------
// Pathfinder — deterministic A* over connected walkable tiles
// -----------------------------------------------------------------------------

describe('Pathfinder — deterministic A* over path/entrance tiles', () => {
  function createMaze(): WorldMap {
    const map = new WorldMap();
    // Connected route: entrance down column x=16 to z=5, then west to x=13.
    for (let z = 1; z <= 5; z++) expect(map.placePath(16, z)).toBe(true);
    for (let x = 15; x >= 13; x--) expect(map.placePath(x, 5)).toBe(true);
    // Disconnected island, also path tiles but unreachable from the entrance.
    expect(map.placePath(5, 5)).toBe(true);
    expect(map.placePath(6, 5)).toBe(true);
    expect(map.placePath(5, 6)).toBe(true);
    return map;
  }

  it('finds the shortest connected route from the entrance and includes endpoints', () => {
    const map = createMaze();
    const pathfinder = new Pathfinder(map);
    const entrance = map.getEntrance();

    const straight = pathfinder.findPath(entrance, { x: 16, z: 5 });
    expect(straight).not.toBeNull();
    expect(straight!.length).toBe(6); // 5 edges + start
    expect(straight![0]).toEqual({ x: 16, z: 0 });
    expect(straight![straight!.length - 1]).toEqual({ x: 16, z: 5 });

    const branch = pathfinder.findPath(entrance, { x: 13, z: 5 });
    expect(branch).not.toBeNull();
    expect(branch!.length).toBe(9); // 5 south + 3 west + start
    expect(branch![0]).toEqual(entrance);
    expect(branch![branch!.length - 1]).toEqual({ x: 13, z: 5 });
    for (let i = 1; i < branch!.length; i++) {
      const prev = branch![i - 1];
      const next = branch![i];
      expect(Math.abs(next.x - prev.x) + Math.abs(next.z - prev.z)).toBe(1);
      expect(map.isWalkable(next.x, next.z)).toBe(true);
    }

    // findPathToAny picks the closest of several goals deterministically.
    const nearest = findPathToAny(
      map,
      entrance,
      [
        { x: 13, z: 5 },
        { x: 16, z: 3 },
      ],
    );
    expect(nearest!.length).toBe(4);
    expect(nearest![nearest!.length - 1]).toEqual({ x: 16, z: 3 });
  });

  it('rejects non-walkable/disconnected targets and returns a trivial path for start=goal', () => {
    const map = createMaze();
    const entrance = map.getEntrance();
    const pathfinder = new Pathfinder(map);

    // Disconnected path island is ignored by A* and reachability.
    expect(findPath(map, entrance, { x: 5, z: 5 })).toBeNull();
    expect(pathfinder.isConnected(entrance, { x: 5, z: 5 })).toBe(false);
    expect(pathfinder.findPath({ x: 5, z: 5 }, { x: 16, z: 5 })).toBeNull();

    // Non-walkable tiles (grass) and out-of-bounds are rejected.
    expect(findPath(map, entrance, { x: 4, z: 4 })).toBeNull();
    expect(findPath(map, { x: -1, z: 0 }, entrance)).toBeNull();
    expect(findPath(map, entrance, { x: 32, z: 32 })).toBeNull();

    // Same tile yields a single-element path copy.
    const same = pathfinder.findPath(entrance, entrance);
    expect(same).toEqual([{ x: PARK_ENTRANCE.x, z: PARK_ENTRANCE.z }]);
    expect(same![0]).not.toBe(entrance);

    // Reachability includes connected walkable tiles only.
    const reachable = computeReachable(map, entrance);
    expect(reachable.has(PARK_ENTRANCE.z * map.width + PARK_ENTRANCE.x)).toBe(true);
    expect(reachable.has(5 * map.width + 16)).toBe(true);
    expect(reachable.has(5 * map.width + 5)).toBe(false);
    expect(reachable.has(6 * map.width + 5)).toBe(false);
  });

  it('is deterministic across repeated calls', () => {
    const map = createMaze();
    const entrance = map.getEntrance();
    const goal = { x: 13, z: 5 };
    const a = findPath(map, entrance, goal);
    const b = findPath(map, entrance, goal);
    const c = new Pathfinder(map).findPath(entrance, goal);
    expect(a).toEqual(b);
    expect(a).toEqual(c);
    // Mutating a returned route cannot corrupt later queries.
    const mutable = a![0] as { x: number; z: number };
    mutable.x = 999;
    expect(findPath(map, entrance, goal)![0]).toEqual(entrance);
  });
});

// -----------------------------------------------------------------------------
// GuestManager — spawning, timing & determinism
// -----------------------------------------------------------------------------

describe('GuestManager — spawning, timing and determinism', () => {
  it('ignores non-finite and non-positive dt completely', () => {
    const { map, economy } = createPark();
    const manager = new GuestManager(map, economy);
    for (const dt of [0, -0.001, -10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      manager.tick(dt);
    }
    expect(manager.guestCount).toBe(0);
    expect(manager.getGuests()).toEqual([]);
    expect(economy.transactions.length).toBe(0);

    // Even with guests already present, invalid dt does not advance them.
    manager.tick(1 / 60);
    expect(manager.guestCount).toBe(1);
    const before = JSON.stringify(guestSnapshot(manager.getGuests()[0]));
    manager.tick(0);
    manager.tick(-1);
    manager.tick(Number.NaN);
    expect(JSON.stringify(guestSnapshot(manager.getGuests()[0]))).toBe(before);
  });

  it('spawns at the entrance even without paths and never uses disconnected path tiles', () => {
    const map = new WorldMap();
    const economy = new EconomyManager();
    // Disconnected path island not reachable from entrance (16,0).
    expect(map.placePath(5, 5)).toBe(true);
    expect(map.placePath(6, 5)).toBe(true);

    const manager = new GuestManager(map, economy);
    runTicks(manager, 600); // 10 simulated seconds
    expect(manager.guestCount).toBeGreaterThan(0);
    expect(economy.transactions.length).toBe(0);
    for (const guest of manager.getGuests()) {
      expect(guest.tile).toEqual({ x: PARK_ENTRANCE.x, z: PARK_ENTRANCE.z });
      assertNeedsInBounds(guest);
    }
  });

  it('spawns a 1-based guest at the entrance in the entering state on the first tick', () => {
    const { map, economy } = createPark();
    const manager = new GuestManager(map, economy, { seed: 42 });
    manager.tick(1 / 60);

    expect(manager.guestCount).toBe(1);
    const guests = manager.getGuests();
    expect(guests.length).toBe(1);
    const guest = guests[0];
    expect(guest.id).toBe(1);
    expect(guest.state).toBe('entering');
    expect(guest.tile).toEqual({ x: PARK_ENTRANCE.x, z: PARK_ENTRANCE.z });
    expect(guest.position).toEqual(map.tileToWorld(PARK_ENTRANCE.x, PARK_ENTRANCE.z));
    expect(guest.targetStallId).toBeNull();
    expect(Object.values(guest.needs).every((v) => v >= 0 && v <= 1)).toBe(true);
    expect(manager.getGuest(1)).toBe(guest);
    expect(manager.getGuest(999)).toBeNull();
  });

  it('is deterministic for the same seed and initial state', () => {
    const a = createPark();
    const b = createPark();
    const managerA = new GuestManager(a.map, a.economy, { seed: 7 });
    const managerB = new GuestManager(b.map, b.economy, { seed: 7 });

    for (let i = 0; i < 2400; i++) {
      managerA.tick(1 / 60);
      managerB.tick(1 / 60);
    }

    expect(managerA.guestCount).toBe(managerB.guestCount);
    expect(snapshotGuests(managerA)).toEqual(snapshotGuests(managerB));
    expect(a.economy.transactions).toEqual(b.economy.transactions);
    expect(a.map.revision).toBe(b.map.revision);
    expect(a.economy.cash).toBe(b.economy.cash);
  });

  it('uses the default seed when options are omitted', () => {
    const a = createPark();
    const b = createPark();
    const explicitDefault = new GuestManager(a.map, a.economy, { seed: GUEST_DEFAULT_SEED });
    const implicit = new GuestManager(b.map, b.economy);
    runTicks(explicitDefault, 600);
    runTicks(implicit, 600);
    expect(snapshotGuests(explicitDefault)).toEqual(snapshotGuests(implicit));
    expect(a.economy.transactions).toEqual(b.economy.transactions);
  });

  it('reset() clears guests, restores the PRNG/counters and leaves map/economy untouched', () => {
    const { map, economy } = createPark();
    const manager = new GuestManager(map, economy, { seed: 7 });
    runTicks(manager, 900); // 15s: guests + sales occurred
    expect(manager.guestCount).toBeGreaterThan(0);
    expect(economy.transactions.length).toBeGreaterThan(0);

    const ledgerBefore = economy.getTransactions();
    const cashBefore = economy.cash;
    const revisionBefore = map.revision;
    const heightsBefore = map.getCornerHeights();
    const stallsBefore = map.getStalls().length;

    manager.reset();

    expect(manager.guestCount).toBe(0);
    expect(manager.getGuests()).toEqual([]);
    expect(manager.getGuest(1)).toBeNull();
    expect(economy.getTransactions()).toEqual(ledgerBefore);
    expect(economy.cash).toBe(cashBefore);
    expect(map.revision).toBe(revisionBefore);
    expect(map.getCornerHeights()).toEqual(heightsBefore);
    expect(map.getStalls().length).toBe(stallsBefore);

    // After reset the same seed reproduces a fresh manager exactly.
    const freshEconomy = new EconomyManager();
    const fresh = new GuestManager(map, freshEconomy, { seed: 7 });
    runTicks(manager, 300);
    runTicks(fresh, 300);
    expect(snapshotGuests(manager)).toEqual(snapshotGuests(fresh));

    // reset(options) can select a new deterministic seed.
    manager.reset({ seed: 123 });
    const fresh123 = new GuestManager(map, new EconomyManager(), { seed: 123 });
    runTicks(manager, 300);
    runTicks(fresh123, 300);
    expect(snapshotGuests(manager)).toEqual(snapshotGuests(fresh123));
  });
});

// -----------------------------------------------------------------------------
// GuestManager — needs, connected stall visits and transactions
// -----------------------------------------------------------------------------

describe('GuestManager — needs, stall visits and no double charges', () => {
  it('keeps every need finite and within [0, 1] across a long simulation', () => {
    const { map, economy } = createPark();
    const manager = new GuestManager(map, economy, { seed: 3 });
    let maxGuests = 0;
    for (let i = 0; i < 5400; i++) {
      manager.tick(1 / 60); // 90 simulated seconds
      maxGuests = Math.max(maxGuests, manager.guestCount);
      if (i % 15 === 0) {
        for (const guest of manager.getGuests()) assertNeedsInBounds(guest);
      }
      expect(manager.guestCount).toBeLessThanOrEqual(GUEST_MAX_COUNT);
    }
    expect(maxGuests).toBeGreaterThan(0);
    expect(maxGuests).toBeLessThanOrEqual(GUEST_MAX_COUNT);
    for (const guest of manager.getGuests()) assertNeedsInBounds(guest);
  });

  it('visits connected stalls, credits stall-sale income, and never double-charges', () => {
    const { map, economy } = createPark();
    const manager = new GuestManager(map, economy, { seed: 1 });

    let observedStates = new Set<string>();
    let saleTicks = 0;
    let totalSales = 0;
    const triggers: Guest[] = [];

    for (let i = 0; i < 2400; i++) {
      // Remember which guests were mid-service and where before the tick.
      const before = manager.getGuests().map((g) => ({
        id: g.id,
        state: g.state,
        targetStallId: g.targetStallId,
      }));

      const ledgerBefore = economy.transactions.length;
      const earnedBefore = economy.totalEarned;
      manager.tick(1 / 60);
      const added = economy.transactions.slice(ledgerBefore);

      // Count guests that completed a 'using-stall' service during this tick.
      let completions = 0;
      for (const prev of before) {
        if (prev.state !== 'using-stall') continue;
        const after = manager.getGuest(prev.id);
        // using-stall never leaves/removes on completion; it transitions to wandering.
        if (after === null || after.state !== 'using-stall') completions += 1;
      }

      // Every completion credits EXACTLY one stall-sale transaction (no more,
      // no less) — a double-charge would make added.length > completions.
      expect(added.length).toBe(completions);
      if (added.length > 0) {
        saleTicks += 1;
        for (const txn of added) {
          expect(txn.kind).toBe('stall-sale');
          expect(txn.amount).toBeGreaterThan(0);
          expect(txn.label.trim().length).toBeGreaterThan(0);
          expect(Object.values(STALL_SALE_PRICES)).toContain(txn.amount);
        }
        const earnedDelta = economy.totalEarned - earnedBefore;
        expect(earnedDelta).toBe(added.reduce((sum, txn) => sum + txn.amount, 0));
        totalSales += added.length;
      } else {
        expect(economy.totalEarned).toBe(earnedBefore);
      }

      for (const guest of manager.getGuests()) {
        observedStates.add(guest.state);
        if (guest.state === 'using-stall' && guest.targetStallId !== null) {
          expect(guest.tile).toEqual(
            map.getStalls().find((s) => s.id === guest.targetStallId)!.serviceTile,
          );
          if (triggers.length < 3) triggers.push(guest);
        }
        if (guest.state !== 'to-stall' && guest.state !== 'using-stall') {
          expect(guest.targetStallId).toBeNull();
        }
      }
    }

    expect(totalSales).toBeGreaterThan(0);
    expect(saleTicks).toBeGreaterThan(0);
    expect(economy.totalEarned).toBeGreaterThan(0);
    expect(economy.totalSpent).toBe(0);
    expect(economy.transactions.every((t) => t.kind === 'stall-sale')).toBe(true);
    expect(observedStates.has('entering')).toBe(true);
    expect(observedStates.has('wandering')).toBe(true);
    expect(observedStates.has('to-stall')).toBe(true);
    expect(observedStates.has('using-stall')).toBe(true);
    // Guests only stood on real stall service tiles.
    expect(triggers.length).toBeGreaterThan(0);
  });

  it('reduces the targeted need on purchase and never spams purchases every tick', () => {
    const map = new WorldMap();
    const economy = new EconomyManager();
    for (let z = 1; z <= 2; z++) expect(map.placePath(16, z)).toBe(true);
    // Single burger stall with service tile (16,2).
    expect(map.placeStall(15, 2, 'burger', 90)).not.toBeNull();
    const manager = new GuestManager(map, economy, { seed: 5 });

    let completionSeen = false;
    let hungerBefore = 1;
    let hungerAfter = 1;
    const lastCompletionByGuest = new Map<number, number>();

    for (let i = 1; i <= 1800; i++) {
      const before = manager.getGuests().map((g) => ({
        id: g.id,
        state: g.state,
        hunger: g.needs.hunger,
      }));
      manager.tick(1 / 60);

      for (const prev of before) {
        if (prev.state !== 'using-stall') continue;
        const after = manager.getGuest(prev.id);
        if (after === null || after.state === 'using-stall') continue;

        // One completed service per completion transition, bounded by cooldown.
        const previous = lastCompletionByGuest.get(prev.id);
        if (previous !== undefined) {
          expect(i - previous).toBeGreaterThan(120);
        }
        lastCompletionByGuest.set(prev.id, i);

        if (!completionSeen) {
          completionSeen = true;
          hungerBefore = prev.hunger;
          hungerAfter = after.needs.hunger;
        }
      }
    }

    expect(completionSeen).toBe(true);
    expect(hungerAfter).toBeLessThan(hungerBefore);
    expect(hungerAfter).toBeGreaterThanOrEqual(0);
    expect(economy.transactions.length).toBeGreaterThan(0);
    expect(economy.transactions.every((t) => t.kind === 'stall-sale')).toBe(true);
    expect(economy.transactions.every((t) => t.amount === STALL_SALE_PRICES.burger)).toBe(true);
    // The completed need was reduced rather than repeatedly charged every tick.
    expect(lastCompletionByGuest.size).toBeGreaterThan(0);
  });

  it('ignores disconnected path tiles and never leaves guests there', () => {
    const { map, economy } = createPark();
    // Add an isolated path island far from the connected path network.
    expect(map.placePath(5, 5)).toBe(true);
    expect(map.placePath(6, 5)).toBe(true);
    const disconnected = new Set(['5,5', '6,5']);
    const manager = new GuestManager(map, economy, { seed: 11 });

    for (let i = 0; i < 1200; i++) {
      manager.tick(1 / 60);
      for (const guest of manager.getGuests()) {
        expect(disconnected.has(`${guest.tile.x},${guest.tile.z}`)).toBe(false);
        expect(map.isWalkable(guest.tile.x, guest.tile.z)).toBe(true);
      }
    }
    expect(manager.guestCount).toBeGreaterThan(0);
  });

  it('leaves through the entrance and is removed from the active guest view', () => {
    const { map, economy } = createPark();
    const manager = new GuestManager(map, economy, { seed: 1 });
    let sawLeaving = false;
    let sawRemoval = false;
    const seenIds = new Set<number>();
    let travelled = false;

    for (let i = 0; i < 60 * 120; i++) {
      for (const guest of manager.getGuests()) seenIds.add(guest.id);
      const beforeIds = manager.getGuests().map((g) => g.id);
      manager.tick(1 / 60);
      for (const id of beforeIds) {
        if (manager.getGuest(id) === null) {
          sawRemoval = true;
          expect(manager.getGuests().some((g) => g.id === id)).toBe(false);
        }
      }
      for (const guest of manager.getGuests()) {
        if (guest.state === 'leaving') sawLeaving = true;
        if (guest.tile.z > 0) travelled = true;
      }
      if (sawLeaving && sawRemoval) break;
    }

    expect(travelled).toBe(true);
    expect(sawLeaving).toBe(true);
    expect(sawRemoval).toBe(true);
    expect(seenIds.size).toBeGreaterThan(1); // ids kept increasing across arrivals
    for (const guest of manager.getGuests()) assertNeedsInBounds(guest);
  });

  it('uses ParkMap strictly read-only during simulation', () => {
    const { map, economy } = createPark();
    const revisionBefore = map.revision;
    const cornersBefore = map.getCornerHeights();
    const surfacesBefore = map.getTiles().map((t: Tile) => t.surface);
    const occupancyBefore = map.getTiles().map((t) => t.occupancy);
    const stallsBefore = map.getStalls().map((s) => ({ ...s, pos: { ...s.pos }, serviceTile: { ...s.serviceTile } }));

    const manager = new GuestManager(map, economy, { seed: 2 });
    runTicks(manager, 1200);

    expect(map.revision).toBe(revisionBefore);
    expect(map.getCornerHeights()).toEqual(cornersBefore);
    expect(map.getTiles().map((t) => t.surface)).toEqual(surfacesBefore);
    expect(map.getTiles().map((t) => t.occupancy)).toEqual(occupancyBefore);
    expect(map.getStalls().map((s) => ({ ...s, pos: { ...s.pos }, serviceTile: { ...s.serviceTile } }))).toEqual(stallsBefore);
  });

  it('moves guests continuously along path centres whose y follows tile elevation', () => {
    const { map, economy } = createPark();
    const manager = new GuestManager(map, economy, { seed: 9 });
    const positions = new Set<string>();
    for (let i = 0; i < 300; i++) {
      manager.tick(1 / 60);
      const guest = manager.getGuest(1);
      if (guest === null) continue;
      positions.add(`${guest.position.x.toFixed(4)},${guest.position.z.toFixed(4)}`);
      expect(Number.isFinite(guest.position.x)).toBe(true);
      expect(Number.isFinite(guest.position.y)).toBe(true);
      expect(Number.isFinite(guest.position.z)).toBe(true);
      const elevation = map.getTileElevation(guest.tile.x, guest.tile.z)!;
      expect(guest.position.y).toBeCloseTo(elevation * ELEVATION_UNIT, 1);
      expect([0, 90, 180, 270]).toContain(guest.heading);
      expect(Number.isInteger(guest.tile.x) && Number.isInteger(guest.tile.z)).toBe(true);
    }
    // Continuous movement visits more distinct positions than tile centres alone.
    expect(positions.size).toBeGreaterThan(10);
  });
});
