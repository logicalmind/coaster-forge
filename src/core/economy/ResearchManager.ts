/**
 * CoasterForge — R&D ResearchManager (Milestone 7, T7.1)
 * =============================================================================
 * Pure, headless implementation of the locked `ResearchManager` contract in
 * `src/core/types.ts`.
 *
 * Owns R&D funding level, monthly billing/points through `EconomyManager`,
 * deterministic canonical-order unlocks across the two research categories
 * (flat rides, track specials), scenario policy application and versioned
 * snapshot export/import. Deterministic: no PRNG, no wall-clock time, no DOM.
 */
import {
  FLAT_RIDE_TYPES,
  RESEARCH_CATEGORIES,
  RESEARCH_FUNDING_LABEL,
  RESEARCH_FUNDING_LEVELS,
  RESEARCH_FUNDING_MONTHLY_COST,
  RESEARCH_ITEMS,
  RESEARCH_MONTH_SECONDS,
  RESEARCH_POINTS_PER_MONTH,
  RESEARCH_TOTAL_ITEMS,
  TRACK_SPECIAL_TYPES,
  type EconomyManager as EconomyManagerContract,
  type FlatRideType,
  type ResearchCategory,
  type ResearchFundingLevel,
  type ResearchManager as ResearchManagerContract,
  type ResearchManagerOptions,
  type ResearchState,
  type ResearchUnlockItem,
  type ScenarioDefinition,
  type TrackSpecialType,
} from '../types.ts';
import { validateResearchSnapshot } from '../sim/SaveValidation.ts';

function isFundingLevel(value: unknown): value is ResearchFundingLevel {
  return (
    typeof value === 'string' &&
    (RESEARCH_FUNDING_LEVELS as readonly string[]).includes(value)
  );
}

function isResearchCategory(value: unknown): value is ResearchCategory {
  return (
    typeof value === 'string' &&
    (RESEARCH_CATEGORIES as readonly string[]).includes(value)
  );
}

function isFlatRideType(value: unknown): value is FlatRideType {
  return typeof value === 'string' && (FLAT_RIDE_TYPES as readonly string[]).includes(value);
}

function isTrackSpecialType(value: unknown): value is TrackSpecialType {
  return (
    typeof value === 'string' && (TRACK_SPECIAL_TYPES as readonly string[]).includes(value)
  );
}

/**
 * Deterministic R&D funding/points/unlock manager implementing the locked
 * `ResearchManager` contract. Construct with `new ResearchManager(economy)`.
 */
export class ResearchManager implements ResearchManagerContract {
  private readonly economy: EconomyManagerContract;

  // Configured reset options (constructor / last reset options).
  private configuredFreeUnlocks = true;
  private configuredResearchEnabled = false;
  private configuredFunding: ResearchFundingLevel = 'none';

  // Live research state.
  private funding: ResearchFundingLevel = 'none';
  private researchEnabled = false;
  private freeUnlocks = true;
  private activeCategory: ResearchCategory | null = null;
  private points = 0;
  private unlockedFlatRides: FlatRideType[] = [];
  private unlockedTrackSpecials: TrackSpecialType[] = [];
  private completedCategories: ResearchCategory[] = [];
  private monthTimer = 0;
  private monthsElapsed = 0;
  private totalFundsSpent = 0;
  private totalPointsEarned = 0;

  constructor(economy: EconomyManagerContract, options?: ResearchManagerOptions) {
    this.economy = economy;
    if (options !== undefined && options !== null) {
      this.configuredFreeUnlocks =
        typeof options.freeUnlocks === 'boolean' ? options.freeUnlocks : true;
      this.configuredResearchEnabled =
        typeof options.researchEnabled === 'boolean' ? options.researchEnabled : false;
      this.configuredFunding = isFundingLevel(options.funding) ? options.funding : 'none';
    }
    this.restoreInitialState();
  }

  // ---------------------------------------------------------------------------
  // Read-only view
  // ---------------------------------------------------------------------------

  get state(): ResearchState {
    return Object.freeze({
      funding: this.funding,
      researchEnabled: this.researchEnabled,
      freeUnlocks: this.freeUnlocks,
      activeCategory: this.activeCategory,
      points: this.points,
      unlockedFlatRides: Object.freeze([...this.unlockedFlatRides]),
      unlockedTrackSpecials: Object.freeze([...this.unlockedTrackSpecials]),
      completedCategories: Object.freeze([...this.completedCategories]),
      monthTimer: this.monthTimer,
      monthsElapsed: this.monthsElapsed,
      totalFundsSpent: this.totalFundsSpent,
      totalPointsEarned: this.totalPointsEarned,
    });
  }

  get unlockedCount(): number {
    return this.unlockedFlatRides.length + this.unlockedTrackSpecials.length;
  }

  get allUnlocked(): boolean {
    return this.unlockedCount === RESEARCH_TOTAL_ITEMS;
  }

  isUnlocked(item: ResearchUnlockItem): boolean {
    if (typeof item !== 'string') return false;
    if (isFlatRideType(item)) return this.unlockedFlatRides.includes(item);
    if (isTrackSpecialType(item)) return this.unlockedTrackSpecials.includes(item);
    return false;
  }

  isFlatRideUnlocked(type: FlatRideType): boolean {
    if (!isFlatRideType(type)) return false;
    return this.unlockedFlatRides.includes(type);
  }

  isTrackSpecialUnlocked(type: TrackSpecialType): boolean {
    if (!isTrackSpecialType(type)) return false;
    return this.unlockedTrackSpecials.includes(type);
  }

  getNextUnlockCost(): number | null {
    if (this.effectiveFree()) return null;
    const category = this.activeCategory;
    if (category === null) return null;
    const items = RESEARCH_ITEMS[category];
    const list =
      category === 'flat_rides' ? this.unlockedFlatRides : this.unlockedTrackSpecials;
    if (list.length >= items.length) return null;
    return items[list.length].cost;
  }

  // ---------------------------------------------------------------------------
  // Mutators
  // ---------------------------------------------------------------------------

  setFunding(level: ResearchFundingLevel): boolean {
    if (!isFundingLevel(level)) return false;
    if (this.effectiveFree()) return false;
    this.funding = level;
    return true;
  }

  setActiveCategory(category: ResearchCategory): boolean {
    if (!isResearchCategory(category)) return false;
    if (this.effectiveFree()) return false;
    if (this.completedCategories.includes(category)) return false;
    this.activeCategory = category;
    return true;
  }

  applyScenario(definition: ScenarioDefinition): void {
    const free = definition.freeUnlocks || !definition.researchEnabled;
    this.freeUnlocks = free;
    this.researchEnabled = definition.researchEnabled && !definition.freeUnlocks;
    this.funding = free ? 'none' : definition.startingFunding;

    this.points = 0;
    this.monthTimer = 0;
    this.monthsElapsed = 0;
    this.totalFundsSpent = 0;
    this.totalPointsEarned = 0;

    if (free) {
      this.unlockedFlatRides = FLAT_RIDE_TYPES.slice();
      this.unlockedTrackSpecials = TRACK_SPECIAL_TYPES.slice();
      this.completedCategories = RESEARCH_CATEGORIES.slice();
      this.activeCategory = null;
    } else {
      this.unlockedFlatRides = [];
      this.unlockedTrackSpecials = [];
      this.completedCategories = [];
      this.activeCategory = RESEARCH_CATEGORIES[0];
    }
  }

  tick(dt: number): void {
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) return;
    if (this.effectiveFree()) return;

    this.monthTimer += dt;
    while (this.monthTimer >= RESEARCH_MONTH_SECONDS) {
      this.monthTimer -= RESEARCH_MONTH_SECONDS;
      this.monthsElapsed += 1;

      const cost = RESEARCH_FUNDING_MONTHLY_COST[this.funding];
      let pointsGranted = 0;
      if (cost > 0 && this.economy.spend(cost, 'build', RESEARCH_FUNDING_LABEL)) {
        this.totalFundsSpent += cost;
        pointsGranted = RESEARCH_POINTS_PER_MONTH[this.funding];
      }
      this.points += pointsGranted;
      this.totalPointsEarned += pointsGranted;
      this.unlockAvailablePoints();
    }
  }

  reset(options?: ResearchManagerOptions): void {
    if (options !== undefined && options !== null) {
      if (options.freeUnlocks !== undefined) {
        this.configuredFreeUnlocks =
          typeof options.freeUnlocks === 'boolean' ? options.freeUnlocks : true;
      }
      if (options.researchEnabled !== undefined) {
        this.configuredResearchEnabled =
          typeof options.researchEnabled === 'boolean' ? options.researchEnabled : false;
      }
      if (options.funding !== undefined) {
        this.configuredFunding = isFundingLevel(options.funding) ? options.funding : 'none';
      }
    }
    this.restoreInitialState();
  }

  exportResearchSnapshot(): ResearchState {
    return {
      funding: this.funding,
      researchEnabled: this.researchEnabled,
      freeUnlocks: this.freeUnlocks,
      activeCategory: this.activeCategory,
      points: this.points,
      unlockedFlatRides: this.unlockedFlatRides.slice(),
      unlockedTrackSpecials: this.unlockedTrackSpecials.slice(),
      completedCategories: this.completedCategories.slice(),
      monthTimer: this.monthTimer,
      monthsElapsed: this.monthsElapsed,
      totalFundsSpent: this.totalFundsSpent,
      totalPointsEarned: this.totalPointsEarned,
    };
  }

  importResearchSnapshot(snapshot: ResearchState): boolean {
    const issue = validateResearchSnapshot(snapshot);
    if (issue !== null) return false;
    const snap = snapshot as ResearchState;

    this.funding = snap.funding;
    this.researchEnabled = snap.researchEnabled;
    this.freeUnlocks = snap.freeUnlocks;
    this.activeCategory = snap.activeCategory;
    this.points = snap.points;
    this.unlockedFlatRides = snap.unlockedFlatRides.slice();
    this.unlockedTrackSpecials = snap.unlockedTrackSpecials.slice();
    // Normalize completed categories to canonical order (validation allows any
    // order of valid unique entries).
    this.completedCategories = RESEARCH_CATEGORIES.filter((category) =>
      snap.completedCategories.includes(category),
    );
    this.monthTimer = snap.monthTimer;
    this.monthsElapsed = snap.monthsElapsed;
    this.totalFundsSpent = snap.totalFundsSpent;
    this.totalPointsEarned = snap.totalPointsEarned;
    return true;
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private effectiveFree(): boolean {
    return this.freeUnlocks || !this.researchEnabled;
  }

  private restoreInitialState(): void {
    this.freeUnlocks = this.configuredFreeUnlocks;
    this.researchEnabled = this.configuredResearchEnabled;
    this.funding = this.configuredFunding;
    this.points = 0;
    this.monthTimer = 0;
    this.monthsElapsed = 0;
    this.totalFundsSpent = 0;
    this.totalPointsEarned = 0;

    if (this.effectiveFree()) {
      this.unlockedFlatRides = FLAT_RIDE_TYPES.slice();
      this.unlockedTrackSpecials = TRACK_SPECIAL_TYPES.slice();
      this.completedCategories = RESEARCH_CATEGORIES.slice();
      this.activeCategory = null;
    } else {
      this.unlockedFlatRides = [];
      this.unlockedTrackSpecials = [];
      this.completedCategories = [];
      this.activeCategory = RESEARCH_CATEGORIES[0];
    }
  }

  /** Spends banked points in canonical order across active categories. */
  private unlockAvailablePoints(): void {
    while (this.activeCategory !== null) {
      const category = this.activeCategory;
      const items = RESEARCH_ITEMS[category];
      const list =
        category === 'flat_rides' ? this.unlockedFlatRides : this.unlockedTrackSpecials;
      if (list.length >= items.length) {
        this.markCategoryComplete(category);
        continue;
      }
      const nextItem = items[list.length];
      if (this.points < nextItem.cost) break;
      this.points -= nextItem.cost;
      if (category === 'flat_rides') {
        this.unlockedFlatRides.push(nextItem.id as FlatRideType);
      } else {
        this.unlockedTrackSpecials.push(nextItem.id as TrackSpecialType);
      }
      if (list.length >= items.length) {
        this.markCategoryComplete(category);
      }
    }
  }

  private markCategoryComplete(category: ResearchCategory): void {
    if (!this.completedCategories.includes(category)) {
      this.completedCategories.push(category);
      this.completedCategories.sort(
        (a, b) => RESEARCH_CATEGORIES.indexOf(a) - RESEARCH_CATEGORIES.indexOf(b),
      );
    }
    const next = RESEARCH_CATEGORIES.find(
      (candidate) => !this.completedCategories.includes(candidate),
    );
    this.activeCategory = next ?? null;
  }
}
