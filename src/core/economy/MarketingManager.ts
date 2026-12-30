/**
 * CoasterForge — MarketingManager (Milestone 9, T9.1)
 * =============================================================================
 * Pure, headless implementation of the locked `MarketingManager` contract in
 * `src/core/types.ts`.
 *
 * Owns the single active marketing campaign and its remaining timer, and holds
 * a one-way reference to the park cash ledger (`EconomyManager`) for launch
 * billing. Deterministic: no PRNG, wall-clock time or DOM.
 */
import {
  MARKETING_CAMPAIGN_COSTS,
  MARKETING_CAMPAIGN_DURATIONS,
  MARKETING_CAMPAIGN_LABELS,
  MARKETING_CAMPAIGN_MODIFIERS,
  MARKETING_CAMPAIGN_TYPES,
  MARKETING_NEUTRAL_MODIFIERS,
  type ActiveCampaign,
  type EconomyManager as EconomyManagerContract,
  type FinanceManager,
  type MarketingCampaignType,
  type MarketingManager as MarketingManagerContract,
  type MarketingModifiers,
  type MarketingSnapshot,
} from '../types.ts';
import { validateMarketingSnapshot } from '../sim/SaveValidation.ts';

function isCampaignType(value: unknown): value is MarketingCampaignType {
  return (
    typeof value === 'string' &&
    (MARKETING_CAMPAIGN_TYPES as readonly string[]).includes(value)
  );
}

const FROZEN_MODIFIERS: Readonly<Record<MarketingCampaignType, MarketingModifiers>> =
  Object.freeze({
    free_entry: Object.freeze({ ...MARKETING_CAMPAIGN_MODIFIERS.free_entry }),
    half_price_food: Object.freeze({ ...MARKETING_CAMPAIGN_MODIFIERS.half_price_food }),
    coaster_promo: Object.freeze({ ...MARKETING_CAMPAIGN_MODIFIERS.coaster_promo }),
  });

function cloneCampaign(campaign: ActiveCampaign): ActiveCampaign {
  return Object.freeze({
    type: campaign.type,
    durationSeconds: campaign.durationSeconds,
    remainingSeconds: campaign.remainingSeconds,
  });
}

/**
 * Deterministic marketing campaign manager implementing `MarketingManager`.
 * Construct with `new MarketingManager(economy)`.
 */
export class MarketingManager implements MarketingManagerContract {
  private readonly economy: EconomyManagerContract;
  private active: ActiveCampaign | null = null;

  constructor(economy: EconomyManagerContract) {
    this.economy = economy;
  }

  // ---------------------------------------------------------------------------
  // MarketingView reads
  // ---------------------------------------------------------------------------

  get activeCampaign(): ActiveCampaign | null {
    return this.active === null ? null : cloneCampaign(this.active);
  }

  get modifiers(): MarketingModifiers {
    if (this.active === null) return MARKETING_NEUTRAL_MODIFIERS;
    return FROZEN_MODIFIERS[this.active.type];
  }

  isCampaignActive(type?: MarketingCampaignType): boolean {
    if (this.active === null) return false;
    if (type === undefined) return true;
    if (!isCampaignType(type)) return false;
    return this.active.type === type;
  }

  getRemainingSeconds(): number {
    return this.active === null ? 0 : this.active.remainingSeconds;
  }

  getSpawnMultiplier(): number {
    return this.active === null ? 1 : FROZEN_MODIFIERS[this.active.type].spawnMultiplier;
  }

  getDemandMultiplier(): number {
    return this.active === null ? 1 : FROZEN_MODIFIERS[this.active.type].demandMultiplier;
  }

  getAdmissionMultiplier(): number {
    return this.active === null
      ? 1
      : FROZEN_MODIFIERS[this.active.type].admissionMultiplier;
  }

  getShopPriceMultiplier(): number {
    return this.active === null
      ? 1
      : FROZEN_MODIFIERS[this.active.type].shopPriceMultiplier;
  }

  // ---------------------------------------------------------------------------
  // Mutators
  // ---------------------------------------------------------------------------

  /** True iff type valid, no campaign active, and economy can afford its cost. */
  canLaunchCampaign(type: MarketingCampaignType): boolean {
    if (!isCampaignType(type)) return false;
    if (this.active !== null) return false;
    return this.economy.canAfford(MARKETING_CAMPAIGN_COSTS[type]);
  }

  /** Launches and pays for `type`; false with no mutation/charge on failure. */
  launchCampaign(type: MarketingCampaignType): boolean {
    if (!this.canLaunchCampaign(type)) return false;
    const cost = MARKETING_CAMPAIGN_COSTS[type];
    const label = `Marketing: ${MARKETING_CAMPAIGN_LABELS[type]}`;
    // Concrete EconomyManager implements FinanceManager's widened spend kind.
    const ledger = this.economy as EconomyManagerContract & Partial<FinanceManager>;
    const charged =
      typeof ledger.spend === 'function' ? ledger.spend(cost, 'marketing', label) : false;
    if (!charged) return false;

    const durationSeconds = MARKETING_CAMPAIGN_DURATIONS[type];
    this.active = Object.freeze({
      type,
      durationSeconds,
      remainingSeconds: durationSeconds,
    });
    return true;
  }

  /** Cancels the active campaign immediately with no refund; false when none. */
  cancelCampaign(): boolean {
    if (this.active === null) return false;
    this.active = null;
    return true;
  }

  /** Advances the active campaign timer and expires at <= 0 (invalid dt ignored). */
  tick(dt: number): void {
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) return;
    if (this.active === null) return;
    const remaining = this.active.remainingSeconds - dt;
    if (remaining <= 0) {
      this.active = null;
      return;
    }
    this.active = Object.freeze({
      type: this.active.type,
      durationSeconds: this.active.durationSeconds,
      remainingSeconds: remaining,
    });
  }

  /** Clears the active campaign (no refund; economy untouched). */
  reset(): void {
    this.active = null;
  }

  // ---------------------------------------------------------------------------
  // Snapshot save/load
  // ---------------------------------------------------------------------------

  /** Independent plain snapshot for the optional save section. */
  exportMarketingSnapshot(): MarketingSnapshot {
    return {
      activeCampaign:
        this.active === null
          ? null
          : {
              type: this.active.type,
              durationSeconds: this.active.durationSeconds,
              remainingSeconds: this.active.remainingSeconds,
            },
    };
  }

  /** Validates and atomically restores state; false with no mutation on invalid input. */
  importMarketingSnapshot(snapshot: MarketingSnapshot): boolean {
    const issue = validateMarketingSnapshot(snapshot);
    if (issue !== null) return false;
    const snap = snapshot as MarketingSnapshot;
    this.active =
      snap.activeCampaign === null
        ? null
        : Object.freeze({
            type: snap.activeCampaign.type,
            durationSeconds: snap.activeCampaign.durationSeconds,
            remainingSeconds: snap.activeCampaign.remainingSeconds,
          });
    return true;
  }
}
