/**
 * CoasterForge — Milestone 9, T9.1 unit tests
 * =============================================================================
 * Covers finance (loans, interest, admission, actual-ledger monthly reports,
 * 12-month ring buffer, snapshots/reset), marketing campaigns, GuestManager
 * finance/marketing wiring, the four blueprint catalog definitions and
 * preview/atomic placement semantics, M9 save/validation/migration and the
 * locked SimulationEngine tick order.
 *
 * Pure Vitest: no DOM, no Three.js, no wall-clock time or randomness.
 */
import { describe, expect, it } from 'vitest';
import {
  BLUEPRINT_BUILD_LABEL_PREFIX,
  BLUEPRINT_IDS,
  BLUEPRINT_MAX_NODES,
  BLUEPRINT_MIN_NODES,
  BLUEPRINT_NAMES,
  BLUEPRINT_PIECE_COSTS,
  CORNER_LATTICE_SIZE,
  FINANCE_MONTH_SECONDS,
  FINANCIAL_HISTORY_MONTHS,
  GRID_SIZE,
  LOAN_DRAW_LABEL,
  LOAN_INTEREST_LABEL,
  LOAN_MAX,
  LOAN_MONTHLY_INTEREST_RATE,
  LOAN_REPAYMENT_LABEL,
  LOAN_STEP,
  MARKETING_CAMPAIGN_COSTS,
  MARKETING_CAMPAIGN_DURATIONS,
  MARKETING_CAMPAIGN_LABELS,
  MARKETING_CAMPAIGN_MODIFIERS,
  MARKETING_NEUTRAL_MODIFIERS,
  PARK_ADMISSION_LABEL,
  PARK_ENTRY_FEE_DEFAULT,
  PARK_ENTRY_FEE_MAX,
  RESEARCH_FUNDING_LABEL,
  SAVE_GAME_FORMAT,
  SAVE_GAME_VERSION,
  STAFF_WAGE_LABELS,
  STARTING_CASH,
  TRACK_CLEARANCE_Y,
  TRACK_HEIGHT_DELTA,
  TRACK_SPECIAL_TYPES,
  ELEVATION_UNIT,
  type BlueprintId,
  type BlueprintPlacementContext,
  type BuildRotation,
  type CoasterBlueprint,
  type CoasterBuilder,
  type FinanceSnapshot,
  type GridPos,
  type MarketingCampaignType,
  type MonthlyFinancialReport,
  type ParkClock,
  type ResearchView,
  type SaveLoadContext,
  type SerializedSaveGame,
} from '../src/core/types.ts';
import { WorldMap } from '../src/core/grid/WorldMap.ts';
import { EconomyManager } from '../src/core/economy/EconomyManager.ts';
import { MarketingManager } from '../src/core/economy/MarketingManager.ts';
import { ResearchManager } from '../src/core/economy/ResearchManager.ts';
import { GuestManager, STALL_SALE_PRICES } from '../src/core/guests/GuestManager.ts';
import { CoasterBuilder as CoasterBuilderImpl } from '../src/core/coaster/CoasterBuilder.ts';
import { CoasterPhysics } from '../src/core/coaster/CoasterPhysics.ts';
import { CoasterOperations } from '../src/core/coaster/CoasterOperations.ts';
import { BlueprintCatalog } from '../src/core/coaster/BlueprintCatalog.ts';
import { FlatRideManager } from '../src/core/rides/FlatRideManager.ts';
import { StaffManager } from '../src/core/staff/StaffManager.ts';
import { ScenarioCatalog } from '../src/core/scenarios/ScenarioCatalog.ts';
import { ScenarioManager } from '../src/core/scenarios/ScenarioManager.ts';
import { SaveLoadManager } from '../src/core/sim/SaveLoadManager.ts';
import { SimulationEngine } from '../src/core/sim/SimulationEngine.ts';
import { validateSerializedSave } from '../src/core/sim/SaveValidation.ts';

// -----------------------------------------------------------------------------
// Shared helpers
// -----------------------------------------------------------------------------

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// Test-only mutable deep copy for constructing invalid/cloned fixtures.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function editable(value: unknown): any {
  return JSON.parse(JSON.stringify(value));
}

function zeroReport(): MonthlyFinancialReport {
  return {
    rideIncome: 0,
    shopIncome: 0,
    admissionIncome: 0,
    staffWages: 0,
    loanInterest: 0,
    researchCost: 0,
    marketingCost: 0,
    netProfit: 0,
  };
}

function createParkMap(): WorldMap {
  const map = new WorldMap();
  for (let z = 1; z <= 5; z++) expect(map.placePath(16, z)).toBe(true);
  expect(map.placeStall(15, 2, 'burger', 90)).not.toBeNull();
  expect(map.placeStall(17, 3, 'drinks', 270)).not.toBeNull();
  expect(map.placeStall(15, 4, 'restroom', 90)).not.toBeNull();
  return map;
}

function guestSnapshot(manager: GuestManager): unknown[] {
  return manager.getGuests().map((guest) => ({
    id: guest.id,
    state: guest.state,
    position: guest.position,
    tile: guest.tile,
    heading: guest.heading,
    needs: guest.needs,
    targetStallId: guest.targetStallId,
  }));
}

function runGuestTicks(manager: GuestManager, ticks: number, dt = 1 / 60): void {
  for (let i = 0; i < ticks; i++) manager.tick(dt);
}

function catalogContext(overrides?: {
  map?: WorldMap;
  economy?: EconomyManager;
  builder?: CoasterBuilder;
  research?: ResearchView;
}): BlueprintPlacementContext {
  const map = overrides?.map ?? new WorldMap();
  const economy = overrides?.economy ?? new EconomyManager();
  const builder = overrides?.builder ?? new CoasterBuilderImpl(map);
  return {
    map,
    builder,
    economy,
    ...(overrides?.research !== undefined ? { research: overrides.research } : {}),
  };
}

function baseTerrain(level = 3): number[] {
  return new Array<number>(CORNER_LATTICE_SIZE * CORNER_LATTICE_SIZE).fill(level);
}

function buildPeakTerrain(peakX: number, peakZ: number, peakLevel = 5, base = 3): number[] {
  const heights = baseTerrain(base);
  for (let cz = 0; cz < CORNER_LATTICE_SIZE; cz++) {
    for (let cx = 0; cx < CORNER_LATTICE_SIZE; cx++) {
      const d = Math.max(Math.abs(cx - peakX), Math.abs(cz - peakZ));
      const level = Math.max(base, peakLevel - d);
      heights[cz * CORNER_LATTICE_SIZE + cx] = level;
    }
  }
  return heights;
}

// -----------------------------------------------------------------------------
// EconomyManager — M9 finance
// -----------------------------------------------------------------------------

describe('EconomyManager — loans, admission, reports and snapshots', () => {
  it('starts with neutral finance defaults and resets finance independently', () => {
    const eco = new EconomyManager();
    expect(eco.cash).toBe(STARTING_CASH);
    expect(eco.parkEntryFee).toBe(PARK_ENTRY_FEE_DEFAULT);
    expect(eco.getLoanState()).toEqual({
      principal: 0,
      maxLoan: LOAN_MAX,
      monthlyInterestRate: LOAN_MONTHLY_INTEREST_RATE,
    });
    expect(eco.getLoanState()).not.toBe(eco.getLoanState());
    expect(Object.isFrozen(eco.getLoanState())).toBe(true);
    expect(eco.getFinancialHistory()).toEqual([]);
    expect(eco.getCurrentMonthReport()).toEqual(zeroReport());

    eco.setParkEntryFee(7);
    expect(eco.borrowLoan(2000)).toBe(true);
    eco.earn(500, 'ride-ticket', 'Ride ticket');
    eco.tick(FINANCE_MONTH_SECONDS);
    const before = eco.exportFinanceSnapshot();
    const cashBefore = eco.cash;
    const txBefore = eco.transactions.length;
    const earnedBefore = eco.totalEarned;
    expect(before.history).toHaveLength(1);

    eco.resetFinance();
    expect(eco.parkEntryFee).toBe(0);
    expect(eco.loan.principal).toBe(0);
    expect(eco.getFinancialHistory()).toEqual([]);
    expect(eco.getCurrentMonthReport()).toEqual(zeroReport());
    expect(eco.cash).toBe(cashBefore);
    expect(eco.transactions.length).toBe(txBefore);
    expect(eco.totalEarned).toBe(earnedBefore);
    expect(eco.exportFinanceSnapshot().monthsElapsed).toBe(0);

    eco.setParkEntryFee(9);
    eco.borrowLoan(1000);
    eco.reset(4242);
    expect(eco.cash).toBe(4242);
    expect(eco.transactions).toEqual([]);
    expect(eco.parkEntryFee).toBe(0);
    expect(eco.loan.principal).toBe(0);
    expect(eco.getFinancialHistory()).toEqual([]);
    expect(eco.getCurrentMonthReport()).toEqual(zeroReport());
  });

  it('validates and records borrow/repay loan transactions with no report income/expense', () => {
    const eco = new EconomyManager();
    for (const bad of [0, -1000, 500, 1000.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(eco.canBorrowLoan(bad)).toBe(false);
      expect(eco.borrowLoan(bad)).toBe(false);
    }
    expect(eco.canBorrowLoan(1000)).toBe(true);
    expect(eco.borrowLoan(1000)).toBe(true);
    expect(eco.cash).toBe(STARTING_CASH + 1000);
    const draw = eco.transactions[eco.transactions.length - 1];
    expect(draw).toEqual({
      id: 1,
      kind: 'loan-draw',
      amount: 1000,
      balanceAfter: STARTING_CASH + 1000,
      label: LOAN_DRAW_LABEL,
    });
    expect(Object.keys(draw).sort()).toEqual(['amount', 'balanceAfter', 'id', 'kind', 'label']);
    expect(Object.isFrozen(draw)).toBe(true);
    // Balance-sheet inflow is excluded from the operating report.
    expect(eco.getCurrentMonthReport()).toEqual(zeroReport());

    expect(eco.canBorrowLoan(49000)).toBe(true);
    expect(eco.borrowLoan(49000)).toBe(true);
    expect(eco.loan.principal).toBe(LOAN_MAX);
    expect(eco.canBorrowLoan(1000)).toBe(false);
    expect(eco.borrowLoan(1000)).toBe(false);
    const snapshot = eco.exportFinanceSnapshot();
    expect(snapshot.loanPrincipal).toBe(LOAN_MAX);

    // Reset to a clean cash state for repayment checks.
    eco.reset(10000);
    expect(eco.repayLoan(1000)).toBe(false);
    expect(eco.transactions).toEqual([]);
    expect(eco.borrowLoan(3000)).toBe(true);
    for (const bad of [0, -1000, 500, 1000.5, 4000]) {
      expect(eco.canRepayLoan(bad)).toBe(false);
      expect(eco.repayLoan(bad)).toBe(false);
    }
    expect(eco.canRepayLoan(2000)).toBe(true);
    expect(eco.repayLoan(2000)).toBe(true);
    expect(eco.loan.principal).toBe(1000);
    const repayment = eco.transactions[eco.transactions.length - 1];
    expect(repayment).toEqual({
      id: 2,
      kind: 'loan-repayment',
      amount: -2000,
      balanceAfter: 11000,
      label: LOAN_REPAYMENT_LABEL,
    });
    expect(eco.getCurrentMonthReport()).toEqual(zeroReport());

    expect(eco.repayLoan(1000)).toBe(true);
    expect(eco.loan.principal).toBe(0);
    expect(eco.canRepayLoan(1000)).toBe(false);

    // Cash affordability gates repayment with zero mutation.
    eco.reset(5000);
    eco.borrowLoan(2000); // cash 7000
    expect(eco.spend(7000, 'build', 'Construction')).toBe(true);
    expect(eco.cash).toBe(0);
    const txCount = eco.transactions.length;
    expect(eco.canRepayLoan(1000)).toBe(false);
    expect(eco.repayLoan(1000)).toBe(false);
    expect(eco.loan.principal).toBe(2000);
    expect(eco.cash).toBe(0);
    expect(eco.transactions.length).toBe(txCount);
  });

  it('charges admission fees with overrides and rejects invalid fee edits', () => {
    const eco = new EconomyManager();
    expect(eco.setParkEntryFee(-1)).toBe(false);
    expect(eco.setParkEntryFee(101)).toBe(false);
    expect(eco.setParkEntryFee(1.5)).toBe(false);
    expect(eco.setParkEntryFee(Number.NaN)).toBe(false);
    expect(eco.setParkEntryFee(Number.POSITIVE_INFINITY)).toBe(false);
    expect(eco.parkEntryFee).toBe(0);
    expect(eco.setParkEntryFee(0)).toBe(true);
    expect(eco.setParkEntryFee(PARK_ENTRY_FEE_MAX)).toBe(true);
    expect(eco.parkEntryFee).toBe(100);

    expect(eco.collectAdmissionFee()).toBe(100);
    expect(eco.collectAdmissionFee(0)).toBe(0);
    const txCountAfterZero = eco.transactions.length;
    expect(eco.collectAdmissionFee(150)).toBe(150);
    expect(eco.collectAdmissionFee(2.5)).toBe(100); // fallback to parkEntryFee
    expect(eco.collectAdmissionFee(-4)).toBe(100);
    expect(eco.collectAdmissionFee(Number.NaN)).toBe(100);
    expect(eco.transactions.slice(0, 1)[0]).toEqual({
      id: 1,
      kind: 'admission',
      amount: 100,
      balanceAfter: STARTING_CASH + 100,
      label: PARK_ADMISSION_LABEL,
    });
    expect(eco.transactions.length).toBe(txCountAfterZero + 4);
    expect(eco.totalEarned).toBe(100 + 150 + 100 + 100 + 100);

    eco.setParkEntryFee(0);
    const before = eco.transactions.length;
    expect(eco.collectAdmissionFee()).toBe(0);
    expect(eco.collectAdmissionFee(0)).toBe(0);
    expect(eco.collectAdmissionFee(-1)).toBe(0);
    expect(eco.transactions.length).toBe(before);
  });

  it('classifies actual ledger transactions into the open month accurately', () => {
    const eco = new EconomyManager();
    eco.reset(100_000);
    eco.earn(10, 'ride-ticket', 'Ride ticket');
    eco.earn(4, 'stall-sale', 'Stall sale');
    eco.setParkEntryFee(5);
    expect(eco.collectAdmissionFee()).toBe(5);
    expect(eco.spend(100, 'build', STAFF_WAGE_LABELS.handyman)).toBe(true);
    expect(eco.spend(50, 'build', STAFF_WAGE_LABELS.mechanic)).toBe(true);
    expect(eco.spend(150, 'build', RESEARCH_FUNDING_LABEL)).toBe(true);
    expect(eco.spend(300, 'marketing', 'Marketing: Half-Price Food')).toBe(true);
    eco.earn(20, 'refund', 'Refund');
    eco.earn(30, 'grant', 'Grant');
    expect(eco.spend(40, 'terrain-edit', 'Terrain edit')).toBe(true);
    expect(eco.spend(500, 'build', `${BLUEPRINT_BUILD_LABEL_PREFIX}Test`)).toBe(true);
    expect(eco.spend(25, 'build', 'Construction')).toBe(true);
    expect(eco.borrowLoan(2000)).toBe(true);
    expect(eco.repayLoan(1000)).toBe(true);

    const expected: MonthlyFinancialReport = {
      rideIncome: 10,
      shopIncome: 4,
      admissionIncome: 5,
      staffWages: 150,
      loanInterest: 0,
      researchCost: 150,
      marketingCost: 300,
      netProfit: 10 + 4 + 5 - 150 - 150 - 300,
    };
    expect(eco.getCurrentMonthReport()).toEqual(expected);
    expect(eco.getCurrentMonthReport()).not.toBe(eco.getCurrentMonthReport());

    eco.tick(FINANCE_MONTH_SECONDS);
    const closed: MonthlyFinancialReport = {
      ...expected,
      loanInterest: 20,
      netProfit: expected.netProfit - 20,
    };
    expect(eco.getFinancialHistory()).toEqual([closed]);
    expect(eco.getCurrentMonthReport()).toEqual(zeroReport());
    expect(eco.exportFinanceSnapshot().monthsElapsed).toBe(1);
  });

  it('charges monthly interest before snapshotting, supports multiple months and a 12-month ring', () => {
    const eco = new EconomyManager();
    eco.reset(100_000);
    expect(eco.borrowLoan(5000)).toBe(true); // $100/month interest
    eco.earn(300, 'ride-ticket', 'Ride ticket');
    eco.tick(FINANCE_MONTH_SECONDS);
    expect(eco.loan.principal).toBe(5000);
    expect(eco.getFinancialHistory()).toHaveLength(1);
    expect(eco.getFinancialHistory()[0]).toEqual({
      rideIncome: 300,
      shopIncome: 0,
      admissionIncome: 0,
      staffWages: 0,
      loanInterest: 100,
      researchCost: 0,
      marketingCost: 0,
      netProfit: 200,
    });
    expect(eco.cash).toBe(100_000 + 5000 + 300 - 100);
    const interestTx = eco.transactions.find((tx) => tx.kind === 'loan-interest');
    expect(interestTx).toEqual({
      id: 3,
      kind: 'loan-interest',
      amount: -100,
      balanceAfter: 105_200,
      label: LOAN_INTEREST_LABEL,
    });

    // Two-month tick rolls two closing reports.
    eco.tick(FINANCE_MONTH_SECONDS * 2);
    const history = eco.getFinancialHistory();
    expect(history).toHaveLength(3);
    expect(history[1].loanInterest).toBe(100);
    expect(history[2].loanInterest).toBe(100);
    expect(eco.exportFinanceSnapshot().monthsElapsed).toBe(3);
    expect(eco.exportFinanceSnapshot().monthTimer).toBe(0);

    // Ring keeps only the newest 12 reports.
    eco.reset(100_000);
    eco.earn(7, 'ride-ticket', 'First month ticket');
    for (let i = 0; i < FINANCIAL_HISTORY_MONTHS + 1; i++) {
      eco.tick(FINANCE_MONTH_SECONDS);
    }
    const ring = eco.getFinancialHistory();
    expect(ring).toHaveLength(FINANCIAL_HISTORY_MONTHS);
    expect(ring[0].rideIncome).toBe(0); // first month dropped when 13th appended
    expect(eco.exportFinanceSnapshot().monthsElapsed).toBe(13);
  });

  it('skips interest when cash cannot cover it and ignores invalid tick dt', () => {
    const eco = new EconomyManager();
    eco.reset(1000);
    expect(eco.borrowLoan(1000)).toBe(true); // cash 2000
    expect(eco.spend(2000, 'build', 'Construction')).toBe(true);
    expect(eco.cash).toBe(0);
    const txBefore = eco.transactions.length;
    eco.tick(FINANCE_MONTH_SECONDS);
    expect(eco.loan.principal).toBe(1000);
    expect(eco.cash).toBe(0);
    expect(eco.transactions.length).toBe(txBefore);
    expect(eco.getFinancialHistory()[0].loanInterest).toBe(0);
    expect(eco.getFinancialHistory()[0].netProfit).toBe(0);

    const timer = eco.exportFinanceSnapshot().monthTimer;
    const months = eco.exportFinanceSnapshot().monthsElapsed;
    eco.tick(0);
    eco.tick(-10);
    eco.tick(Number.NaN);
    eco.tick(Number.POSITIVE_INFINITY);
    expect(eco.exportFinanceSnapshot().monthTimer).toBe(timer);
    expect(eco.exportFinanceSnapshot().monthsElapsed).toBe(months);
  });

  it('validates, exports and atomically imports finance snapshots', () => {
    const source = new EconomyManager();
    source.reset(50_000);
    source.setParkEntryFee(13);
    source.borrowLoan(3000);
    source.earn(80, 'ride-ticket', 'Ride ticket');
    source.tick(FINANCE_MONTH_SECONDS);
    source.earn(12, 'stall-sale', 'Stall sale');

    const exported = source.exportFinanceSnapshot();
    expect(exported.parkEntryFee).toBe(13);
    expect(exported.loanPrincipal).toBe(3000);
    expect(exported.history).toHaveLength(1);
    expect(exported.currentMonth.shopIncome).toBe(12);

    // Exported data is independent from live finance state.
    const mutatedExport = editable(exported);
    mutatedExport.currentMonth.shopIncome = 999;
    mutatedExport.history[0].rideIncome = 999;
    mutatedExport.parkEntryFee = 1;
    expect(source.exportFinanceSnapshot()).toEqual(exported);

    const target = new EconomyManager();
    target.reset(7777);
    target.earn(500, 'grant', 'Grant');
    const cashBefore = target.cash;
    const txCountBefore = target.transactions.length;
    expect(target.importFinanceSnapshot(exported)).toBe(true);
    expect(target.exportFinanceSnapshot()).toEqual(exported);
    expect(target.cash).toBe(cashBefore);
    expect(target.transactions.length).toBe(txCountBefore);
    expect(target.getFinancialHistory()).toEqual(exported.history);
    expect(target.getCurrentMonthReport()).toEqual(exported.currentMonth);

    const invalidCases: FinanceSnapshot[] = [];
    invalidCases.push({ ...exported, parkEntryFee: 101 });
    invalidCases.push({ ...exported, parkEntryFee: 1.5 });
    invalidCases.push({ ...exported, loanPrincipal: 500 });
    invalidCases.push({ ...exported, loanPrincipal: LOAN_MAX + LOAN_STEP });
    invalidCases.push({ ...exported, monthTimer: FINANCE_MONTH_SECONDS });
    invalidCases.push({ ...exported, monthTimer: -1 });
    invalidCases.push({ ...exported, monthsElapsed: -1 });
    invalidCases.push({ ...exported, monthsElapsed: 1.5 });
    invalidCases.push({
      ...exported,
      currentMonth: { ...exported.currentMonth, netProfit: exported.currentMonth.netProfit + 1 },
    });
    invalidCases.push({
      ...exported,
      currentMonth: { ...exported.currentMonth, rideIncome: -1 },
    });
    invalidCases.push({
      ...exported,
      history: new Array(FINANCIAL_HISTORY_MONTHS + 1).fill(zeroReport()),
    });
    const badHistory = editable(exported);
    badHistory.history[0].netProfit = 999;
    invalidCases.push(badHistory);
    const badKeys = clone(exported) as unknown as Record<string, unknown>;
    (badKeys as Record<string, unknown>).extra = 1;
    invalidCases.push(badKeys as unknown as FinanceSnapshot);

    const beforeInvalid = target.exportFinanceSnapshot();
    for (const bad of invalidCases) {
      expect(target.importFinanceSnapshot(bad)).toBe(false);
      expect(target.exportFinanceSnapshot()).toEqual(beforeInvalid);
      expect(target.cash).toBe(cashBefore);
      expect(target.transactions.length).toBe(txCountBefore);
    }
  });
});

// -----------------------------------------------------------------------------
// MarketingManager
// -----------------------------------------------------------------------------

describe('MarketingManager — campaign lifecycle, modifiers and snapshots', () => {
  it('runs the neutral view when no campaign is active', () => {
    const eco = new EconomyManager();
    const marketing = new MarketingManager(eco);
    expect(marketing.activeCampaign).toBeNull();
    expect(marketing.modifiers).toEqual(MARKETING_NEUTRAL_MODIFIERS);
    expect(Object.isFrozen(marketing.modifiers)).toBe(true);
    expect(marketing.isCampaignActive()).toBe(false);
    expect(marketing.isCampaignActive('free_entry')).toBe(false);
    expect(marketing.getRemainingSeconds()).toBe(0);
    expect(marketing.getSpawnMultiplier()).toBe(1);
    expect(marketing.getDemandMultiplier()).toBe(1);
    expect(marketing.getAdmissionMultiplier()).toBe(1);
    expect(marketing.getShopPriceMultiplier()).toBe(1);
    expect(marketing.cancelCampaign()).toBe(false);
    marketing.tick(10);
    marketing.reset();
    expect(eco.transactions).toEqual([]);
  });

  it('launches with exact cost/label/duration, blocks concurrent launches and cancels without refund', () => {
    const eco = new EconomyManager();
    const marketing = new MarketingManager(eco);
    expect(marketing.canLaunchCampaign('free_entry')).toBe(true);
    expect(marketing.canLaunchCampaign('bogus' as MarketingCampaignType)).toBe(false);
    expect(marketing.launchCampaign('bogus' as MarketingCampaignType)).toBe(false);
    expect(eco.transactions).toEqual([]);

    expect(marketing.launchCampaign('half_price_food')).toBe(true);
    expect(eco.cash).toBe(STARTING_CASH - MARKETING_CAMPAIGN_COSTS.half_price_food);
    expect(eco.transactions).toHaveLength(1);
    expect(eco.transactions[0]).toEqual({
      id: 1,
      kind: 'marketing',
      amount: -MARKETING_CAMPAIGN_COSTS.half_price_food,
      balanceAfter: STARTING_CASH - MARKETING_CAMPAIGN_COSTS.half_price_food,
      label: `Marketing: ${MARKETING_CAMPAIGN_LABELS.half_price_food}`,
    });
    const active = marketing.activeCampaign;
    expect(active).toEqual({
      type: 'half_price_food',
      durationSeconds: MARKETING_CAMPAIGN_DURATIONS.half_price_food,
      remainingSeconds: MARKETING_CAMPAIGN_DURATIONS.half_price_food,
    });
    expect(Object.isFrozen(active)).toBe(true);
    expect(marketing.activeCampaign).not.toBe(marketing.activeCampaign);
    expect(marketing.modifiers).toEqual(MARKETING_CAMPAIGN_MODIFIERS.half_price_food);
    expect(Object.isFrozen(marketing.modifiers)).toBe(true);
    expect(marketing.isCampaignActive()).toBe(true);
    expect(marketing.isCampaignActive('half_price_food')).toBe(true);
    expect(marketing.isCampaignActive('free_entry')).toBe(false);
    expect(marketing.getSpawnMultiplier()).toBe(1.2);
    expect(marketing.getDemandMultiplier()).toBe(1.6);
    expect(marketing.getAdmissionMultiplier()).toBe(1);
    expect(marketing.getShopPriceMultiplier()).toBe(0.5);

    // Concurrent launch rejected with no charge/mutation.
    expect(marketing.canLaunchCampaign('free_entry')).toBe(false);
    expect(marketing.launchCampaign('free_entry')).toBe(false);
    expect(eco.transactions).toHaveLength(1);

    expect(marketing.cancelCampaign()).toBe(true);
    expect(marketing.activeCampaign).toBeNull();
    expect(marketing.modifiers).toEqual(MARKETING_NEUTRAL_MODIFIERS);
    expect(eco.transactions).toHaveLength(1); // no refund
    expect(marketing.cancelCampaign()).toBe(false);

    // Failure on insufficient funds has no transaction/mutation.
    eco.reset(100);
    expect(marketing.canLaunchCampaign('free_entry')).toBe(false);
    expect(marketing.launchCampaign('free_entry')).toBe(false);
    expect(marketing.activeCampaign).toBeNull();
    expect(eco.cash).toBe(100);
    expect(eco.transactions).toEqual([]);
  });

  it('ticks the remaining timer, expires at <= 0, ignores invalid dt and resets without refund', () => {
    const eco = new EconomyManager();
    const marketing = new MarketingManager(eco);
    expect(marketing.launchCampaign('free_entry')).toBe(true);
    const initialRemaining = marketing.getRemainingSeconds();
    expect(initialRemaining).toBe(MARKETING_CAMPAIGN_DURATIONS.free_entry);

    const txCount = eco.transactions.length;
    marketing.tick(0);
    marketing.tick(-5);
    marketing.tick(Number.NaN);
    marketing.tick(Number.POSITIVE_INFINITY);
    expect(marketing.getRemainingSeconds()).toBe(initialRemaining);

    marketing.tick(4.5);
    expect(marketing.isCampaignActive()).toBe(true);
    expect(marketing.getRemainingSeconds()).toBeCloseTo(25.5, 10);
    marketing.tick(25.5);
    expect(marketing.activeCampaign).toBeNull();
    expect(marketing.getRemainingSeconds()).toBe(0);
    expect(marketing.getSpawnMultiplier()).toBe(1);
    expect(eco.transactions.length).toBe(txCount);

    expect(marketing.launchCampaign('coaster_promo')).toBe(true);
    marketing.reset();
    expect(marketing.activeCampaign).toBeNull();
    expect(marketing.getRemainingSeconds()).toBe(0);
    expect(eco.transactions.length).toBe(txCount + 1);
  });

  it('validates and atomically imports marketing snapshots', () => {
    const eco = new EconomyManager();
    const marketing = new MarketingManager(eco);
    expect(marketing.launchCampaign('coaster_promo')).toBe(true);
    marketing.tick(12.5);
    const exported = marketing.exportMarketingSnapshot();
    expect(exported).toEqual({
      activeCampaign: {
        type: 'coaster_promo',
        durationSeconds: MARKETING_CAMPAIGN_DURATIONS.coaster_promo,
        remainingSeconds: MARKETING_CAMPAIGN_DURATIONS.coaster_promo - 12.5,
      },
    });
    const mutated = editable(exported);
    mutated.activeCampaign!.remainingSeconds = 1;
    expect(marketing.exportMarketingSnapshot()).toEqual(exported);

    const target = new MarketingManager(eco);
    expect(target.importMarketingSnapshot(exported)).toBe(true);
    expect(target.exportMarketingSnapshot()).toEqual(exported);
    expect(target.getRemainingSeconds()).toBeCloseTo(exported.activeCampaign!.remainingSeconds, 10);

    const nullSnap = { activeCampaign: null };
    expect(target.importMarketingSnapshot(nullSnap)).toBe(true);
    expect(target.activeCampaign).toBeNull();

    const badSnaps: unknown[] = [
      null,
      {},
      { activeCampaign: null, extra: 1 },
      { activeCampaign: { type: 'bogus', durationSeconds: 30, remainingSeconds: 10 } },
      { activeCampaign: { type: 'free_entry', durationSeconds: 31, remainingSeconds: 10 } },
      { activeCampaign: { type: 'free_entry', durationSeconds: 30, remainingSeconds: -1 } },
      { activeCampaign: { type: 'free_entry', durationSeconds: 30, remainingSeconds: 31 } },
      { activeCampaign: { type: 'free_entry', durationSeconds: 30, remainingSeconds: Number.NaN } },
      { activeCampaign: { type: 'free_entry', durationSeconds: 30, remainingSeconds: 10, x: 1 } },
    ];
    for (const bad of badSnaps) {
      expect(target.importMarketingSnapshot(bad as never)).toBe(false);
      expect(target.activeCampaign).toBeNull();
    }
  });
});

// -----------------------------------------------------------------------------
// GuestManager — M9 marketing/finance wiring
// -----------------------------------------------------------------------------

describe('GuestManager — marketing/finance bindings and effects', () => {
  it('keeps neutral bound behavior bit-for-bit identical to unbound M2–M8', () => {
    const mapA = createParkMap();
    const ecoA = new EconomyManager();
    const guestsA = new GuestManager(mapA, ecoA, { seed: 7 });
    const mapB = createParkMap();
    const ecoB = new EconomyManager();
    const guestsB = new GuestManager(mapB, ecoB, { seed: 7 });
    const marketing = new MarketingManager(ecoB);
    expect(guestsB.bindMarketing(marketing)).toBe(true);
    expect(guestsB.bindFinance(ecoB)).toBe(true);

    runGuestTicks(guestsA, 400);
    runGuestTicks(guestsB, 400);
    expect(guestSnapshot(guestsB)).toEqual(guestSnapshot(guestsA));
    expect(ecoB.cash).toBe(ecoA.cash);
    expect(ecoB.transactions).toEqual(ecoA.transactions);
  });

  it('charges admission once per spawned guest and waives it under free_entry', () => {
    const map = createParkMap();
    const eco = new EconomyManager();
    expect(eco.setParkEntryFee(10)).toBe(true);
    const guests = new GuestManager(map, eco, { seed: 1 });
    expect(guests.bindFinance(eco)).toBe(true);
    guests.tick(1 / 60);
    expect(guests.guestCount).toBe(1);
    expect(eco.transactions).toHaveLength(1);
    expect(eco.transactions[0]).toMatchObject({
      kind: 'admission',
      amount: 10,
      label: PARK_ADMISSION_LABEL,
    });
    expect(eco.cash).toBe(STARTING_CASH + 10);

    // Free entry: campaign launch cost only, zero admission transaction.
    const map2 = createParkMap();
    const eco2 = new EconomyManager();
    const marketing2 = new MarketingManager(eco2);
    expect(eco2.setParkEntryFee(10)).toBe(true);
    expect(marketing2.launchCampaign('free_entry')).toBe(true);
    const guests2 = new GuestManager(map2, eco2, { seed: 1 });
    expect(guests2.bindMarketing(marketing2)).toBe(true);
    expect(guests2.bindFinance(eco2)).toBe(true);
    guests2.tick(1 / 60);
    expect(guests2.guestCount).toBe(1);
    expect(eco2.transactions).toHaveLength(1);
    expect(eco2.transactions[0].kind).toBe('marketing');
    expect(eco2.transactions[0].amount).toBe(-MARKETING_CAMPAIGN_COSTS.free_entry);

    // Cancel campaign; the next spawned guest pays admission, earlier guest
    // is not retroactively charged or refunded.
    expect(marketing2.cancelCampaign()).toBe(true);
    runGuestTicks(guests2, 130);
    expect(guests2.guestCount).toBeGreaterThanOrEqual(2);
    const admissions = eco2.transactions.filter((tx) => tx.kind === 'admission');
    expect(admissions).toHaveLength(1);
    expect(admissions[0].amount).toBe(10);
    expect(eco2.transactions.some((tx) => tx.kind === 'refund')).toBe(false);
  });

  it('spawns faster while an active campaign boosts arrival rate', () => {
    function countAfter3s(active: boolean): number {
      const map = createParkMap();
      const eco = new EconomyManager();
      const marketing = new MarketingManager(eco);
      if (active) expect(marketing.launchCampaign('free_entry')).toBe(true);
      const guests = new GuestManager(map, eco, { seed: 1 });
      expect(guests.bindMarketing(marketing)).toBe(true);
      expect(guests.bindFinance(eco)).toBe(true);
      runGuestTicks(guests, 180);
      return guests.guestCount;
    }
    const neutral = countAfter3s(false);
    const boosted = countAfter3s(true);
    expect(neutral).toBe(2);
    expect(boosted).toBeGreaterThan(neutral);
  });

  it('applies half_price_food to burger/drinks sale prices but not restrooms', () => {
    const map = createParkMap();
    const eco = new EconomyManager();
    const marketing = new MarketingManager(eco);
    expect(marketing.launchCampaign('half_price_food')).toBe(true);
    const guests = new GuestManager(map, eco, { seed: 1 });
    guests.bindMarketing(marketing);
    runGuestTicks(guests, 2400);

    const sales = eco.transactions.filter((tx) => tx.kind === 'stall-sale');
    expect(sales.length).toBeGreaterThan(0);
    const discounted = new Set([
      Math.floor(STALL_SALE_PRICES.burger * 0.5),
      Math.floor(STALL_SALE_PRICES.drinks * 0.5),
      STALL_SALE_PRICES.restroom,
    ]);
    expect([...discounted].sort((a, b) => a - b)).toEqual([2, 4]);
    for (const sale of sales) {
      expect(discounted.has(sale.amount)).toBe(true);
    }
    expect(eco.transactions.some((tx) => tx.amount === STALL_SALE_PRICES.burger)).toBe(false);
    expect(eco.transactions.some((tx) => tx.amount === STALL_SALE_PRICES.drinks)).toBe(false);
    expect(marketing.getDemandMultiplier()).toBe(1.6);
  });

  it('keeps bindings across reset() and clears them with null', () => {
    const map = createParkMap();
    const eco = new EconomyManager();
    eco.setParkEntryFee(12);
    const guests = new GuestManager(map, eco, { seed: 1 });
    const marketing = new MarketingManager(eco);
    expect(guests.bindFinance(eco)).toBe(true);
    expect(guests.bindMarketing(marketing)).toBe(true);

    guests.reset();
    guests.tick(1 / 60);
    expect(guests.guestCount).toBe(1);
    expect(eco.transactions.filter((tx) => tx.kind === 'admission')).toHaveLength(1);

    expect(guests.bindFinance(null)).toBe(true);
    expect(guests.bindMarketing(null)).toBe(true);
    guests.reset();
    const txBefore = eco.transactions.length;
    guests.tick(1 / 60);
    expect(guests.guestCount).toBe(1);
    expect(eco.transactions.length).toBe(txBefore);

    // Marketing binding also survives reset(): free entry suppresses admission.
    const map2 = createParkMap();
    const eco2 = new EconomyManager();
    eco2.setParkEntryFee(8);
    const marketing2 = new MarketingManager(eco2);
    expect(marketing2.launchCampaign('free_entry')).toBe(true);
    const guests2 = new GuestManager(map2, eco2, { seed: 1 });
    guests2.bindMarketing(marketing2);
    guests2.bindFinance(eco2);
    guests2.reset();
    guests2.tick(1 / 60);
    expect(eco2.transactions.filter((tx) => tx.kind === 'admission')).toEqual([]);
  });
});

// -----------------------------------------------------------------------------
// BlueprintCatalog
// -----------------------------------------------------------------------------

describe('BlueprintCatalog — validation, preview and atomic placement', () => {
  const catalog = new BlueprintCatalog();

  it('exposes four distinct, frozen, validated blueprints in canonical order', () => {
    expect(catalog.blueprints.map((bp) => bp.id)).toEqual([...BLUEPRINT_IDS]);
    expect(Object.isFrozen(catalog.blueprints)).toBe(true);
    expect(catalog.blueprints).toHaveLength(4);
    const layouts = new Set<string>();
    const costs = new Set<number>();
    const ratingKeys = new Set<string>();

    for (const id of BLUEPRINT_IDS) {
      const bp = catalog.getBlueprint(id);
      expect(bp).not.toBeNull();
      expect(bp).toBe(catalog.blueprints[BLUEPRINT_IDS.indexOf(id)]);
      expect(bp!.name).toBe(BLUEPRINT_NAMES[id]);
      expect(bp!.description.trim().length).toBeGreaterThan(0);
      expect(Object.isFrozen(bp)).toBe(true);
      expect(Object.isFrozen(bp!.relativeNodes)).toBe(true);
      expect(Object.isFrozen(bp!.ratings)).toBe(true);
      for (const node of bp!.relativeNodes) expect(Object.isFrozen(node)).toBe(true);

      const first = bp!.relativeNodes[0];
      expect(first.type).toBe('station');
      expect(first.dx).toBe(0);
      expect(first.dz).toBe(0);
      expect(bp!.relativeNodes.length).toBeGreaterThanOrEqual(BLUEPRINT_MIN_NODES);
      expect(bp!.relativeNodes.length).toBeLessThanOrEqual(BLUEPRINT_MAX_NODES);

      const expectedCost = bp!.relativeNodes.reduce(
        (sum, node) => sum + BLUEPRINT_PIECE_COSTS[node.type],
        0,
      );
      expect(bp!.estimatedCost).toBe(expectedCost);
      expect(bp!.estimatedCost).toBeGreaterThan(0);
      costs.add(bp!.estimatedCost);
      layouts.add(JSON.stringify(bp!.relativeNodes));
      ratingKeys.add(
        `${bp!.ratings.excitement}|${bp!.ratings.intensity}|${bp!.ratings.nausea}`,
      );

      const result = catalog.validateBlueprint(bp!);
      expect(result.valid).toBe(true);
      expect(result.error).toBeNull();
      expect(result.nodeCount).toBe(bp!.relativeNodes.length);
      expect(result.cost).toBe(expectedCost);
      expect(result.estimatedCost).toBe(bp!.estimatedCost);
      expect(result.ratings).toEqual(bp!.ratings);
      expect(result.footprint).toHaveLength(bp!.relativeNodes.length);
      expect(result.footprint[0]).toEqual({ x: 0, z: 0 });
      expect(result.bounds).not.toBeNull();
      expect(Object.isFrozen(result.footprint)).toBe(true);
      expect(Object.isFrozen(result.requiredSpecials)).toBe(true);
      expect(result.requiredSpecials.every((s) => TRACK_SPECIAL_TYPES.includes(s))).toBe(true);

      if (id === 'meadow_runner' || id === 'twin_dropper') {
        expect(result.requiredSpecials).toEqual([]);
        expect(
          bp!.relativeNodes.every((node) => !(TRACK_SPECIAL_TYPES as readonly string[]).includes(node.type)),
        ).toBe(true);
      }
      if (id === 'canyon_corkscrew') {
        expect(result.requiredSpecials).toContain('bank_left');
        expect(result.requiredSpecials).toContain('bank_right');
        expect(bp!.relativeNodes.some((node) => node.type === 'bank_left')).toBe(true);
        expect(bp!.relativeNodes.some((node) => node.type === 'bank_right')).toBe(true);
      }
      if (id === 'sky_looper') {
        expect(result.requiredSpecials).toContain('vertical_loop');
        expect(bp!.relativeNodes.some((node) => node.type === 'vertical_loop')).toBe(true);
        expect(bp!.relativeNodes.some((node) => node.type === 'chain_lift')).toBe(true);
      }
      // Balancing height profile.
      const heightSum = bp!.relativeNodes.reduce(
        (sum, node) => sum + TRACK_HEIGHT_DELTA[node.type],
        0,
      );
      expect(heightSum).toBe(0);
    }
    expect(layouts.size).toBe(4);
    expect(costs.size).toBeGreaterThan(1);
    expect(ratingKeys.size).toBe(4);
    expect(catalog.getBlueprint('unknown' as BlueprintId)).toBeNull();
    expect(catalog.getBlueprint(null as unknown as BlueprintId)).toBeNull();
  });

  it('reports the exact structural validation error for malformed blueprints', () => {
    const base = catalog.getBlueprint('meadow_runner')!;
    const make = (relativeNodes: unknown[], extra?: Partial<CoasterBlueprint>): CoasterBlueprint =>
      ({ ...base, relativeNodes, ...extra }) as CoasterBlueprint;

    expect(catalog.validateBlueprint(make([])).error).toBe('empty');
    expect(catalog.validateBlueprint(make(base.relativeNodes.slice(0, 5))).error).toBe(
      'too-few-nodes',
    );
    expect(
      catalog.validateBlueprint(make(new Array(65).fill(base.relativeNodes[0]))).error,
    ).toBe('too-many-nodes');
    expect(
      catalog.validateBlueprint(
        make(base.relativeNodes.map((n, i) => (i === 0 ? { ...n, type: 'flat' } : n))),
      ).error,
    ).toBe('must-start-with-station');
    expect(
      catalog.validateBlueprint(
        make(base.relativeNodes.map((n, i) => (i === 0 ? { ...n, dx: 1 } : n))),
      ).error,
    ).toBe('invalid-node');
    expect(
      catalog.validateBlueprint(
        make(base.relativeNodes.map((n, i) => (i === 1 ? { ...n, type: 'bogus' } : n))),
      ).error,
    ).toBe('invalid-node');
    expect(
      catalog.validateBlueprint(
        make(base.relativeNodes.map((n, i) => (i === 1 ? { ...n, heading: 45 } : n))),
      ).error,
    ).toBe('invalid-node');
    expect(
      catalog.validateBlueprint(
        make(base.relativeNodes.map((n, i) => (i === 3 ? { ...n, type: 'station' } : n))),
      ).error,
    ).toBe('station-not-contiguous');
    expect(
      catalog.validateBlueprint(
        make(base.relativeNodes.map((n, i) => (i === 1 ? { ...n, dx: 7 } : n))),
      ).error,
    ).toBe('not-next-tile');
    expect(
      catalog.validateBlueprint(
        make(base.relativeNodes.map((n, i) => (i === 1 ? { ...n, heading: 0 } : n))),
      ).error,
    ).toBe('heading-mismatch');

    // Duplicate tile with valid continuity: revisit the station tile in a loop.
    const dup: CoasterBlueprint = make([
      { dx: 0, dz: 0, type: 'station', heading: 90 },
      { dx: 1, dz: 0, type: 'turn_right', heading: 90 },
      { dx: 1, dz: 1, type: 'turn_right', heading: 180 },
      { dx: 0, dz: 1, type: 'turn_right', heading: 270 },
      { dx: 0, dz: 0, type: 'turn_right', heading: 0 },
      { dx: 1, dz: 0, type: 'flat', heading: 90 },
    ]);
    expect(catalog.validateBlueprint(dup).error).toBe('duplicate-tile');

    // Not closed: closed-shape nodes except last exit does not return to start.
    const notClosed = make(
      base.relativeNodes.map((n, i) =>
        i === base.relativeNodes.length - 1 ? { ...n, type: 'turn_right' } : n,
      ),
    );
    expect(catalog.validateBlueprint(notClosed).error).toBe('not-closed');

    // Unbalanced height: same closure/heading path but replace a rise with flat.
    const unbalanced = make(
      base.relativeNodes.map((n, i) => (i === 1 ? { ...n, type: 'flat' } : n)),
    );
    expect(catalog.validateBlueprint(unbalanced).error).toBe('unbalanced-height');
  });

  it('previews all catalog blueprints across every rotation without mutation', () => {
    for (const id of BLUEPRINT_IDS) {
      const bp = catalog.getBlueprint(id)!;
      for (const rotation of [0, 90, 180, 270] as const) {
        const map = new WorldMap();
        const economy = new EconomyManager();
        const builder = new CoasterBuilderImpl(map);
        const research = new ResearchManager(economy);
        const context: BlueprintPlacementContext = {
          map,
          builder,
          economy,
          research,
        };
        const mapRevision = map.revision;
        const builderRevision = builder.revision;
        const cash = economy.cash;
        const txCount = economy.transactions.length;

        const preview = catalog.preview(id, { x: 16, z: 16 }, rotation, context);
        expect(preview.valid).toBe(true);
        expect(preview.error).toBeNull();
        expect(preview.blueprintId).toBe(id);
        expect(preview.anchor).toEqual({ x: 16, z: 16 });
        expect(preview.rotation).toBe(rotation);
        expect(preview.cost).toBe(bp.estimatedCost);
        expect(preview.estimatedCost).toBe(bp.estimatedCost);
        expect(preview.affordable).toBe(true);
        expect(preview.researchAvailable).toBe(true);
        expect(preview.nodes).toHaveLength(bp.relativeNodes.length);
        expect(preview.footprint).toHaveLength(preview.nodes.length);
        expect(preview.worldPoints).toHaveLength(preview.nodes.length);
        expect(preview.bounds).not.toBeNull();
        expect(preview.ratings).not.toBeNull();
        expect(preview.length).toBeGreaterThan(0);
        expect(Object.isFrozen(preview)).toBe(true);
        expect(Object.isFrozen(preview.nodes)).toBe(true);
        expect(Object.isFrozen(preview.footprint)).toBe(true);
        expect(Object.isFrozen(preview.bounds)).toBe(true);
        expect(Object.isFrozen(preview.ratings)).toBe(true);
        expect(Object.isFrozen(preview.worldPoints)).toBe(true);
        expect(Object.isFrozen(preview.requiredSpecials)).toBe(true);
        expect(preview.requiredSpecials).toEqual(catalog.validateBlueprint(bp).requiredSpecials);

        const seen = new Set<string>();
        for (let i = 0; i < preview.nodes.length; i++) {
          const node = preview.nodes[i];
          expect(node.x).toBeGreaterThanOrEqual(0);
          expect(node.x).toBeLessThan(GRID_SIZE);
          expect(node.z).toBeGreaterThanOrEqual(0);
          expect(node.z).toBeLessThan(GRID_SIZE);
          expect(Number.isInteger(node.y / ELEVATION_UNIT)).toBe(true);
          const key = `${node.x},${node.z}`;
          expect(seen.has(key)).toBe(false);
          seen.add(key);
          expect(preview.footprint[i]).toEqual({ x: node.x, z: node.z });
          expect(preview.worldPoints[i]).toEqual({
            x: node.x + 0.5,
            y: node.y,
            z: node.z + 0.5,
          });
          // Closure: last exit returns to node 0 tile and heading.
          const last = preview.nodes[preview.nodes.length - 1];
          const lastExitHeading =
            (((last.heading + (last.type.startsWith('turn') ? (last.type === 'turn_right' ? 90 : 270) : 0)) %
              360) +
              360) %
            360;
          expect(lastExitHeading).toBe(preview.nodes[0].heading);
        }
        expect(preview.nodes[0]).toMatchObject({
          x: 16,
          z: 16,
          heading: (((90 + rotation) % 360) as BuildRotation),
          type: 'station',
        });
        expect(preview.nodes[0].y).toBe(
          Math.max(...map.getTile(16, 16)!.corners) * ELEVATION_UNIT + TRACK_CLEARANCE_Y,
        );
        expect(preview.ratings!.excitement).toBeCloseTo(bp.ratings.excitement, 2);
        expect(preview.ratings!.intensity).toBeCloseTo(bp.ratings.intensity, 2);
        expect(preview.ratings!.nausea).toBeCloseTo(bp.ratings.nausea, 2);

        // Stateless.
        expect(map.revision).toBe(mapRevision);
        expect(builder.revision).toBe(builderRevision);
        expect(builder.getNodes()).toEqual([]);
        expect(economy.cash).toBe(cash);
        expect(economy.transactions.length).toBe(txCount);
        expect(research.state).toEqual(new ResearchManager(new EconomyManager()).state);
      }
    }
  });

  it('rotates relative offsets, headings, derived y and bounds around the anchor', () => {
    const bp = catalog.getBlueprint('meadow_runner')!;
    const expected: Record<BuildRotation, Array<{ x: number; z: number; heading: BuildRotation }>> = {
      0: [
        { x: 16, z: 16, heading: 90 },
        { x: 17, z: 16, heading: 90 },
        { x: 18, z: 16, heading: 90 },
      ],
      90: [
        { x: 16, z: 16, heading: 180 },
        { x: 16, z: 17, heading: 180 },
        { x: 16, z: 18, heading: 180 },
      ],
      180: [
        { x: 16, z: 16, heading: 270 },
        { x: 15, z: 16, heading: 270 },
        { x: 14, z: 16, heading: 270 },
      ],
      270: [
        { x: 16, z: 16, heading: 0 },
        { x: 16, z: 15, heading: 0 },
        { x: 16, z: 14, heading: 0 },
      ],
    };
    for (const rotation of [0, 90, 180, 270] as const) {
      const ctx = catalogContext();
      const preview = catalog.preview(bp, { x: 16, z: 16 }, rotation, ctx);
      expect(preview.valid).toBe(true);
      for (let i = 0; i < 3; i++) {
        expect(preview.nodes[i].x).toBe(expected[rotation][i].x);
        expect(preview.nodes[i].z).toBe(expected[rotation][i].z);
        expect(preview.nodes[i].heading).toBe(expected[rotation][i].heading);
      }
      // Derived y follows builder deltas.
      for (let i = 1; i < preview.nodes.length; i++) {
        expect(preview.nodes[i].y - preview.nodes[i - 1].y).toBe(
          TRACK_HEIGHT_DELTA[preview.nodes[i - 1].type],
        );
      }
      expect(preview.bounds).toEqual(
        rotation === 0
          ? { minX: 14, maxX: 18, minZ: 16, maxZ: 18 }
          : rotation === 90
            ? { minX: 14, maxX: 16, minZ: 14, maxZ: 18 }
            : rotation === 180
              ? { minX: 14, maxX: 18, minZ: 14, maxZ: 16 }
              : { minX: 16, maxX: 18, minZ: 14, maxZ: 18 },
      );
    }
    // Translation/terrain-height invariance: ratings scores are unchanged on
    // raised terrain (station y shifts but physics is translation invariant).
    const flatCtx = catalogContext();
    const defaultPreview = catalog.preview(bp, { x: 16, z: 16 }, 0, flatCtx);
    const highLattice = baseTerrain(5);
    const highMap = new WorldMap();
    expect(highMap.applyScenarioTerrain(highLattice)).toBe(true);
    const highCtx = catalogContext({ map: highMap });
    const highPreview = catalog.preview(bp, { x: 16, z: 16 }, 0, highCtx);
    expect(highPreview.valid).toBe(true);
    expect(highPreview.nodes[0].y).toBe(defaultPreview.nodes[0].y + 1);
    expect(highPreview.ratings!.excitement).toBe(defaultPreview.ratings!.excitement);
    expect(highPreview.ratings!.intensity).toBe(defaultPreview.ratings!.intensity);
    expect(highPreview.ratings!.nausea).toBe(defaultPreview.ratings!.nausea);
    expect(highPreview.length).toBeCloseTo(defaultPreview.length!, 10);
  });

  it('enforces preview validation order and computes ghosts for placeable failures', () => {
    const mkCtx = (): BlueprintPlacementContext => catalogContext();
    const baseCtx = mkCtx();

    // 1. invalid blueprint wins over invalid rotation/anchor, with empty ghost.
    const invalidBp = catalog.preview(
      'not_a_blueprint' as BlueprintId,
      { x: -1, z: 0 },
      45 as BuildRotation,
      baseCtx,
    );
    expect(invalidBp.valid).toBe(false);
    expect(invalidBp.error).toBe('invalid-blueprint');
    expect(invalidBp.nodes).toEqual([]);
    expect(invalidBp.footprint).toEqual([]);
    expect(invalidBp.worldPoints).toEqual([]);
    expect(invalidBp.bounds).toBeNull();
    expect(invalidBp.ratings).toBeNull();
    expect(invalidBp.length).toBeNull();

    // 2. invalid rotation wins over invalid anchor.
    const badRot = catalog.preview(
      'meadow_runner',
      { x: -1, z: 0 },
      45 as BuildRotation,
      baseCtx,
    );
    expect(badRot.error).toBe('invalid-rotation');
    expect(badRot.nodes).toEqual([]);
    expect(badRot.bounds).toBeNull();
    expect(badRot.ratings).toBeNull();
    expect(badRot.length).toBeNull();
    expect(badRot.cost).toBe(catalog.getBlueprint('meadow_runner')!.estimatedCost);

    // 3. invalid anchor, empty ghost.
    for (const anchor of [
      { x: -1, z: 16 },
      { x: 32, z: 16 },
      { x: 1.5, z: 16 },
      { x: Number.NaN, z: 5 },
    ]) {
      const p = catalog.preview('meadow_runner', anchor, 0, baseCtx);
      expect(p.error).toBe('invalid-anchor');
      expect(p.nodes).toEqual([]);
      expect(p.footprint).toEqual([]);
      expect(p.bounds).toBeNull();
      expect(p.ratings).toBeNull();
      expect(p.length).toBeNull();
    }

    // 4. out-of-bounds still computes ghost data.
    const oob = catalog.preview('meadow_runner', { x: 0, z: 16 }, 0, baseCtx);
    expect(oob.error).toBe('out-of-bounds');
    expect(oob.valid).toBe(false);
    expect(oob.nodes.length).toBe(12);
    expect(oob.footprint.length).toBe(12);
    expect(oob.bounds).not.toBeNull();
    expect(oob.ratings).not.toBeNull();
    expect(oob.length).toBeGreaterThan(0);

    // 5. existing builder chain is rejected without clearing it.
    const builderCtx = catalogContext();
    expect(builderCtx.builder.placePiece(10, 10, 'station', 90)).not.toBeNull();
    const chainBefore = builderCtx.builder.getNodes().length;
    const revBefore = builderCtx.builder.revision;
    const existing = catalog.preview('meadow_runner', { x: 16, z: 16 }, 0, builderCtx);
    expect(existing.error).toBe('existing-track');
    expect(existing.nodes.length).toBe(12);
    expect(builderCtx.builder.getNodes().length).toBe(chainBefore);
    expect(builderCtx.builder.revision).toBe(revBefore);

    // existing map track occupancy also counts as existing-track, before occupancy.
    const trackMapCtx = catalogContext();
    expect(trackMapCtx.map.placeTrackTile(16, 16)).toBe(true);
    const mapRev = trackMapCtx.map.revision;
    const mapTrack = catalog.preview('meadow_runner', { x: 16, z: 16 }, 0, trackMapCtx);
    expect(mapTrack.error).toBe('existing-track');
    expect(trackMapCtx.map.revision).toBe(mapRev);

    // Priority: map track tile + path/water on another target tile → existing-track.
    const prioCtx = catalogContext();
    expect(prioCtx.map.placeTrackTile(16, 16)).toBe(true);
    expect(prioCtx.map.placePath(18, 18)).toBe(true);
    expect(catalog.preview('meadow_runner', { x: 16, z: 16 }, 0, prioCtx).error).toBe(
      'existing-track',
    );

    // 6. tile-occupied (path on any target tile).
    const occCtx = catalogContext();
    expect(occCtx.map.placePath(16, 16)).toBe(true);
    const occPreview = catalog.preview('meadow_runner', { x: 16, z: 16 }, 0, occCtx);
    expect(occPreview.error).toBe('tile-occupied');
    expect(occPreview.nodes.length).toBe(12);

    // 7. water on any target tile (still computes ghost).
    const waterMap = new WorldMap();
    let waterTile: GridPos | null = null;
    for (const tile of waterMap.getTiles()) {
      if (
        tile.surface === 'water' &&
        tile.occupancy === 'empty' &&
        tile.x >= 2 &&
        tile.x <= GRID_SIZE - 3 &&
        tile.z >= 0 &&
        tile.z <= GRID_SIZE - 3
      ) {
        waterTile = { x: tile.x, z: tile.z };
        break;
      }
    }
    expect(waterTile).not.toBeNull();
    const waterCtx = catalogContext({ map: waterMap });
    const waterPreview = catalog.preview('meadow_runner', waterTile!, 0, waterCtx);
    expect(waterPreview.error).toBe('water');
    expect(waterPreview.nodes.length).toBe(12);
    expect(waterPreview.ratings).not.toBeNull();

    // 8. terrain clearance: flat 3x2 ring on raised target tile.
    const tiny: CoasterBlueprint = {
      id: 'meadow_runner',
      name: 'Tiny Loop',
      description: 'test loop',
      estimatedCost: 830,
      ratings: catalog.getBlueprint('meadow_runner')!.ratings,
      relativeNodes: [
        { dx: 0, dz: 0, type: 'station', heading: 90 },
        { dx: 1, dz: 0, type: 'turn_right', heading: 90 },
        { dx: 1, dz: 1, type: 'turn_right', heading: 180 },
        { dx: 0, dz: 1, type: 'flat', heading: 270 },
        { dx: -1, dz: 1, type: 'turn_right', heading: 270 },
        { dx: -1, dz: 0, type: 'turn_right', heading: 0 },
      ],
    };
    expect(catalog.validateBlueprint(tiny).valid).toBe(true);
    const raised = buildPeakTerrain(18, 16, 5, 3);
    const terrainMap = new WorldMap();
    expect(terrainMap.applyScenarioTerrain(raised)).toBe(true);
    const terrainCtx = catalogContext({ map: terrainMap });
    const terrainPreview = catalog.preview(tiny, { x: 16, z: 16 }, 0, terrainCtx);
    expect(terrainPreview.error).toBe('terrain-clearance');
    expect(terrainPreview.nodes.length).toBe(6);
    expect(terrainPreview.nodes[0].y).toBe(2.5);
    expect(terrainPreview.ratings).not.toBeNull();

    // 9. research-locked; omitted research treats all specials as unlocked.
    const lockedResearch = {
      isTrackSpecialUnlocked: (special: string) => special !== 'vertical_loop',
    } as unknown as ResearchView;
    const lockedCtx = catalogContext({ research: lockedResearch });
    const lockedPreview = catalog.preview('sky_looper', { x: 16, z: 16 }, 0, lockedCtx);
    expect(lockedPreview.error).toBe('research-locked');
    expect(lockedPreview.researchAvailable).toBe(false);
    expect(lockedPreview.affordable).toBe(true);
    expect(lockedPreview.nodes.length).toBe(40);
    expect(lockedPreview.ratings).not.toBeNull();
    expect(catalog.preview('meadow_runner', { x: 16, z: 16 }, 0, lockedCtx).valid).toBe(true);
    expect(catalog.preview('sky_looper', { x: 16, z: 16 }, 0, baseCtx).valid).toBe(true);

    const unlockedResearch = {
      isTrackSpecialUnlocked: () => true,
    } as unknown as ResearchView;
    expect(
      catalog.preview('sky_looper', { x: 16, z: 16 }, 0, catalogContext({ research: unlockedResearch }))
        .valid,
    ).toBe(true);

    // 10. insufficient funds; research-locked still wins earlier.
    const poorEco = new EconomyManager();
    poorEco.reset(100);
    const poorCtx = catalogContext({ economy: poorEco });
    const poorPreview = catalog.preview('meadow_runner', { x: 16, z: 16 }, 0, poorCtx);
    expect(poorPreview.error).toBe('insufficient-funds');
    expect(poorPreview.affordable).toBe(false);
    expect(poorPreview.nodes.length).toBe(12);
    expect(poorPreview.bounds).not.toBeNull();
    expect(poorPreview.ratings).not.toBeNull();
    expect(poorPreview.length).toBeGreaterThan(0);

    const poorLockedCtx = catalogContext({ economy: poorEco, research: lockedResearch });
    const poorLocked = catalog.preview('sky_looper', { x: 16, z: 16 }, 0, poorLockedCtx);
    expect(poorLocked.error).toBe('research-locked');
    expect(poorLocked.researchAvailable).toBe(false);
    expect(poorLocked.affordable).toBe(false);
  });

  it('configured contexts with a research view receive locked/unlocked availability', () => {
    const eco = new EconomyManager();
    const research = new ResearchManager(eco, {
      freeUnlocks: false,
      researchEnabled: true,
      funding: 'low',
    });
    const ctx = catalogContext({ economy: eco, research });
    const locked = catalog.preview('sky_looper', { x: 16, z: 16 }, 0, ctx);
    expect(locked.error).toBe('research-locked');
    expect(locked.researchAvailable).toBe(false);
  });

  it('place fails atomically with zero mutation on every preview error', () => {
    // invalid blueprint / rotation / anchor / out-of-bounds
    const cases: Array<{
      readonly blueprint: BlueprintId | CoasterBlueprint;
      readonly anchor: GridPos;
      readonly rotation: BuildRotation;
      readonly error: string;
      readonly setup?: (ctx: BlueprintPlacementContext) => void;
    }> = [
      {
        blueprint: 'missing' as BlueprintId,
        anchor: { x: 16, z: 16 },
        rotation: 0,
        error: 'invalid-blueprint',
      },
      {
        blueprint: 'meadow_runner',
        anchor: { x: 16, z: 16 },
        rotation: 45 as BuildRotation,
        error: 'invalid-rotation',
      },
      {
        blueprint: 'meadow_runner',
        anchor: { x: 1.5, z: 16 },
        rotation: 0,
        error: 'invalid-anchor',
      },
      {
        blueprint: 'meadow_runner',
        anchor: { x: 0, z: 16 },
        rotation: 0,
        error: 'out-of-bounds',
      },
      {
        blueprint: 'meadow_runner',
        anchor: { x: 16, z: 16 },
        rotation: 0,
        error: 'tile-occupied',
        setup: (ctx) => {
          expect(ctx.map.placePath(16, 16)).toBe(true);
        },
      },
      {
        blueprint: 'sky_looper',
        anchor: { x: 16, z: 16 },
        rotation: 0,
        error: 'research-locked',
      },
      {
        blueprint: 'sky_looper',
        anchor: { x: 16, z: 16 },
        rotation: 0,
        error: 'insufficient-funds',
      },
    ];

    for (const entry of cases) {
      const economy =
        entry.error === 'insufficient-funds'
          ? (() => {
              const e = new EconomyManager();
              e.reset(50);
              return e;
            })()
          : new EconomyManager();
      const map = new WorldMap();
      const builder = new CoasterBuilderImpl(map);
      const research: ResearchView | undefined =
        entry.error === 'research-locked'
          ? ({ isTrackSpecialUnlocked: (special: string) => special !== 'vertical_loop' } as unknown as ResearchView)
          : undefined;
      const ctx: BlueprintPlacementContext = {
        map,
        builder,
        economy,
        ...(research !== undefined ? { research } : {}),
      };
      entry.setup?.(ctx);
      const mapRevision = map.revision;
      const builderRevision = builder.revision;
      const nodeCount = builder.getNodes().length;
      const cash = economy.cash;
      const txCount = economy.transactions.length;

      const result = catalog.place(entry.blueprint, entry.anchor, entry.rotation, ctx);
      expect(result.ok).toBe(false);
      expect(result.error).toBe(entry.error);
      expect(result.coaster).toBeNull();
      expect(result.chargedCost).toBe(0);
      expect(result.transactionId).toBeNull();
      expect(result.builderRevision).toBeNull();
      expect(result.preview.error).toBe(entry.error);
      expect(Object.isFrozen(result)).toBe(true);
      // Zero mutation.
      expect(map.revision).toBe(mapRevision);
      expect(builder.revision).toBe(builderRevision);
      expect(builder.getNodes().length).toBe(nodeCount);
      expect(economy.cash).toBe(cash);
      expect(economy.transactions.length).toBe(txCount);
      const trackCount = map.getTiles().filter((t) => t.occupancy === 'track').length;
      expect(trackCount).toBe(0);
    }
  });

  it('rejects existing-track and terrain-clearance placement without side effects', () => {
    const ctx = catalogContext();
    expect(ctx.builder.placePiece(10, 10, 'station', 90)).not.toBeNull();
    const beforeNodes = ctx.builder.getNodes().length;
    const beforeRev = ctx.builder.revision;
    const cash = ctx.economy.cash;
    const res = catalog.place('meadow_runner', { x: 16, z: 16 }, 0, ctx);
    expect(res.ok).toBe(false);
    expect(res.error).toBe('existing-track');
    expect(ctx.builder.getNodes().length).toBe(beforeNodes);
    expect(ctx.builder.revision).toBe(beforeRev);
    expect(ctx.economy.cash).toBe(cash);
    expect(ctx.economy.transactions).toEqual([]);

    // Terrain-clearance placement.
    const raised = buildPeakTerrain(18, 16, 5, 3);
    const map = new WorldMap();
    expect(map.applyScenarioTerrain(raised)).toBe(true);
    const builder = new CoasterBuilderImpl(map);
    const economy = new EconomyManager();
    const tiny: CoasterBlueprint = {
      id: 'meadow_runner',
      name: 'Tiny Loop',
      description: 'test loop',
      estimatedCost: 830,
      ratings: catalog.getBlueprint('meadow_runner')!.ratings,
      relativeNodes: [
        { dx: 0, dz: 0, type: 'station', heading: 90 },
        { dx: 1, dz: 0, type: 'turn_right', heading: 90 },
        { dx: 1, dz: 1, type: 'turn_right', heading: 180 },
        { dx: 0, dz: 1, type: 'flat', heading: 270 },
        { dx: -1, dz: 1, type: 'turn_right', heading: 270 },
        { dx: -1, dz: 0, type: 'turn_right', heading: 0 },
      ],
    };
    const mapRev = map.revision;
    const result = catalog.place(tiny, { x: 16, z: 16 }, 0, { map, builder, economy });
    expect(result.ok).toBe(false);
    expect(result.error).toBe('terrain-clearance');
    expect(map.revision).toBe(mapRev);
    expect(builder.revision).toBe(0);
    expect(economy.cash).toBe(STARTING_CASH);
    expect(economy.transactions).toEqual([]);
  });

  it('stamps and charges successful placements exactly once and returns runtime coaster data', () => {
    const ctx = catalogContext();
    const bp = catalog.getBlueprint('canyon_corkscrew')!;
    const preview = catalog.preview(bp, { x: 16, z: 16 }, 90, ctx);
    expect(preview.valid).toBe(true);
    const cashBefore = ctx.economy.cash;
    const txIdBefore = ctx.economy.transactions.length;

    const result = catalog.place(bp, { x: 16, z: 16 }, 90, ctx);
    expect(result.ok).toBe(true);
    expect(result.error).toBeNull();
    expect(result.preview.valid).toBe(true);
    expect(result.chargedCost).toBe(preview.cost);
    expect(result.chargedCost).toBe(bp.estimatedCost);
    expect(result.builderRevision).toBe(ctx.builder.revision);
    expect(result.builderRevision).toBe(bp.relativeNodes.length);
    expect(result.coaster).not.toBeNull();
    expect(ctx.builder.isClosed()).toBe(true);
    expect(ctx.builder.getCoaster()).toBe(result.coaster);
    expect(result.coaster!.nodes).toEqual(preview.nodes);
    expect(result.coaster!.length).toBeCloseTo(preview.length!, 10);
    expect(result.coaster!.ratings).toEqual(preview.ratings);
    expect(Object.isFrozen(result)).toBe(true);

    expect(ctx.economy.cash).toBe(cashBefore - preview.cost);
    expect(ctx.economy.transactions).toHaveLength(txIdBefore + 1);
    const tx = ctx.economy.transactions[ctx.economy.transactions.length - 1];
    expect(result.transactionId).toBe(tx.id);
    expect(tx).toEqual({
      id: txIdBefore + 1,
      kind: 'build',
      amount: -preview.cost,
      balanceAfter: cashBefore - preview.cost,
      label: `${BLUEPRINT_BUILD_LABEL_PREFIX}${bp.name}`,
    });
    expect(ctx.map.getTiles().filter((t) => t.occupancy === 'track')).toHaveLength(
      bp.relativeNodes.length,
    );
    // Existing non-track objects are untouched.
    expect(ctx.map.getStalls()).toEqual([]);
    // No second charge on repeated collect/read.
    expect(ctx.economy.transactions).toHaveLength(1);
  });

  it('places every catalog blueprint at every rotation on a fresh park', () => {
    for (const id of BLUEPRINT_IDS) {
      const bp = catalog.getBlueprint(id)!;
      for (const rotation of [0, 90, 180, 270] as const) {
        const ctx = catalogContext();
        const result = catalog.place(id, { x: 16, z: 16 }, rotation, ctx);
        expect(result.ok, `${id} @ ${rotation}`).toBe(true);
        expect(result.error).toBeNull();
        expect(result.chargedCost).toBe(bp.estimatedCost);
        expect(result.coaster).not.toBeNull();
        expect(result.coaster!.nodes).toHaveLength(bp.relativeNodes.length);
        expect(result.builderRevision).toBe(bp.relativeNodes.length);
        expect(ctx.economy.cash).toBe(STARTING_CASH - bp.estimatedCost);
        expect(ctx.economy.transactions).toHaveLength(1);
        expect(result.transactionId).toBe(1);
        expect(ctx.builder.isClosed()).toBe(true);
        expect(result.coaster!.ratings.excitement).toBeGreaterThan(0);
        expect(result.coaster!.ratings.intensity).toBeGreaterThan(0);
        expect(result.coaster!.ratings.nausea).toBeGreaterThan(0);
        expect(result.coaster!.maxDrop).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('accepts custom CoasterBlueprint values and uses their exact cost/name', () => {
    const custom: CoasterBlueprint = {
      id: 'meadow_runner',
      name: 'Custom Square',
      description: 'custom test',
      estimatedCost: 830,
      ratings: catalog.getBlueprint('meadow_runner')!.ratings,
      relativeNodes: [
        { dx: 0, dz: 0, type: 'station', heading: 90 },
        { dx: 1, dz: 0, type: 'turn_right', heading: 90 },
        { dx: 1, dz: 1, type: 'turn_right', heading: 180 },
        { dx: 0, dz: 1, type: 'flat', heading: 270 },
        { dx: -1, dz: 1, type: 'turn_right', heading: 270 },
        { dx: -1, dz: 0, type: 'turn_right', heading: 0 },
      ],
    };
    const validation = catalog.validateBlueprint(custom);
    expect(validation.valid).toBe(true);
    expect(validation.cost).toBe(830);
    expect(validation.estimatedCost).toBe(830);
    const ctx = catalogContext();
    const res = catalog.place(custom, { x: 16, z: 16 }, 0, ctx);
    expect(res.ok).toBe(true);
    expect(res.chargedCost).toBe(830);
    expect(res.coaster!.nodes).toHaveLength(6);
    expect(ctx.economy.transactions[0].label).toBe(
      `${BLUEPRINT_BUILD_LABEL_PREFIX}Custom Square`,
    );
  });

  it('rolls back stamped nodes via undo() and charges nothing on an unexpected placement failure', () => {
    const map = new WorldMap();
    const economy = new EconomyManager();
    const real = new CoasterBuilderImpl(map);
    let undoCount = 0;
    let placeCalls = 0;
    const failingBuilder = {
      get revision(): number {
        return real.revision;
      },
      getNodes: () => real.getNodes(),
      isClosed: () => real.isClosed(),
      getCoaster: () => real.getCoaster(),
      placePiece: (x: number, z: number, type: Parameters<typeof real.placePiece>[2], heading: BuildRotation) => {
        placeCalls += 1;
        if (placeCalls === 3) return null;
        return real.placePiece(x, z, type, heading);
      },
      undo: () => {
        undoCount += 1;
        return real.undo();
      },
      getPlacementError: (x: number, z: number, type: Parameters<typeof real.getPlacementError>[2], heading: BuildRotation) =>
        real.getPlacementError(x, z, type, heading),
    } as unknown as CoasterBuilder;
    const builderView = failingBuilder;
    const ctx: BlueprintPlacementContext = { map, builder: builderView, economy };
    const preview = catalog.preview('meadow_runner', { x: 16, z: 16 }, 0, ctx);
    expect(preview.valid).toBe(true);
    const cashBefore = economy.cash;

    const result = catalog.place('meadow_runner', { x: 16, z: 16 }, 0, ctx);
    expect(result.ok).toBe(false);
    expect(result.error).not.toBeNull();
    expect(result.coaster).toBeNull();
    expect(result.chargedCost).toBe(0);
    expect(result.transactionId).toBeNull();
    expect(result.builderRevision).toBeNull();
    expect(result.preview.valid).toBe(true);
    expect(placeCalls).toBe(3);
    expect(undoCount).toBe(2);
    expect(real.getNodes()).toEqual([]);
    expect(real.revision).toBe(4); // 2 success placements + 2 undos
    expect(map.getTiles().filter((t) => t.occupancy === 'track')).toHaveLength(0);
    expect(economy.cash).toBe(cashBefore);
    expect(economy.transactions).toEqual([]);
  });
});

// -----------------------------------------------------------------------------
// M9 save/load, validation, scenarios and SimulationEngine
// -----------------------------------------------------------------------------

interface M9Fixture {
  readonly world: WorldMap;
  readonly economy: EconomyManager;
  readonly marketing: MarketingManager;
  readonly guests: GuestManager;
  readonly builder: CoasterBuilderImpl;
  readonly physics: CoasterPhysics;
  readonly operations: CoasterOperations;
  readonly flatRides: FlatRideManager;
  readonly staff: StaffManager;
  readonly research: ResearchManager;
  readonly catalog: ScenarioCatalog;
  readonly scenario: ScenarioManager;
  readonly saveLoad: SaveLoadManager;
  readonly saveLoadContext: SaveLoadContext;
  readonly clock: ParkClock;
  readonly runtime: {
    readonly map: WorldMap;
    readonly economy: EconomyManager;
    readonly guests: GuestManager;
    readonly builder: CoasterBuilderImpl;
    readonly physics: CoasterPhysics;
    readonly operations: CoasterOperations;
    readonly flatRides: FlatRideManager;
    readonly staff: StaffManager;
    readonly research: ResearchManager;
    readonly clock: ParkClock;
    readonly finance: EconomyManager;
    readonly marketing: MarketingManager;
  };
  readonly getClockSeconds: () => number;
}

function createM9Fixture(options?: {
  readonly includeOptional?: boolean;
  readonly researchOptions?: ConstructorParameters<typeof ResearchManager>[1];
}): M9Fixture {
  const includeOptional = options?.includeOptional !== false;
  const world = new WorldMap();
  const economy = new EconomyManager();
  const marketing = new MarketingManager(economy);
  const guests = new GuestManager(world, economy);
  const builder = new CoasterBuilderImpl(world);
  const physics = new CoasterPhysics();
  const operations = new CoasterOperations(world, economy, physics);
  const flatRides = new FlatRideManager(world, economy);
  const staff = new StaffManager(world, economy, { seed: 11, autoBreakdowns: false });
  const research = new ResearchManager(economy, options?.researchOptions);
  expect(operations.bindGuests(guests)).toBe(true);
  expect(flatRides.bindGuests(guests)).toBe(true);
  expect(staff.bindGuests(guests)).toBe(true);
  expect(staff.bindRides(operations, flatRides)).toBe(true);
  guests.bindFinance(economy);
  guests.bindMarketing(marketing);

  let clockSeconds = 0;
  const clock: ParkClock = {
    getElapsedSeconds: () => clockSeconds,
    setElapsedSeconds: (seconds: number) => {
      clockSeconds = seconds;
    },
  };
  const runtime = {
    map: world,
    economy,
    guests,
    builder,
    physics,
    operations,
    flatRides,
    staff,
    research,
    clock,
    finance: economy,
    marketing,
  };
  const catalog = new ScenarioCatalog();
  const scenario = new ScenarioManager(
    includeOptional ? runtime : {
      map: world,
      economy,
      guests,
      builder,
      physics,
      operations,
      flatRides,
      staff,
      research,
      clock,
    },
    { catalog },
  );
  const saveLoadContext: SaveLoadContext = {
    scenario,
    world,
    economy,
    builder,
    physics,
    operations,
    flatRides,
    staff,
    guests,
    research,
    clock,
    ...(includeOptional ? { finance: economy, marketing } : {}),
  };
  const saveLoad = new SaveLoadManager(saveLoadContext);
  return {
    world,
    economy,
    marketing,
    guests,
    builder,
    physics,
    operations,
    flatRides,
    staff,
    research,
    catalog,
    scenario,
    saveLoad,
    saveLoadContext,
    clock,
    runtime,
    getClockSeconds: () => clockSeconds,
  };
}

function dirtyFinanceAndMarketing(f: M9Fixture): void {
  expect(f.economy.setParkEntryFee(7)).toBe(true);
  expect(f.economy.borrowLoan(3000)).toBe(true);
  f.economy.earn(25, 'ride-ticket', 'Ride ticket');
  f.economy.earn(9, 'stall-sale', 'Stall sale');
  expect(f.economy.collectAdmissionFee()).toBe(7);
  expect(f.marketing.launchCampaign('coaster_promo')).toBe(true);
  f.marketing.tick(5);
  // Roll one completed month: interest $60 + marketing $600 + income buckets.
  f.economy.tick(FINANCE_MONTH_SECONDS);
  // Open month activity after the rollover.
  f.economy.earn(12, 'ride-ticket', 'Second month ticket');
  expect(f.economy.collectAdmissionFee()).toBe(7);
  f.guests.tick(1 / 60);
}

describe('M9 save/load, validation, scenarios and SimulationEngine', () => {
  it('preserves legacy M7/M8 saves and resets finance/marketing to defaults on load', () => {
    const legacy = createM9Fixture({ includeOptional: false });
    legacy.world.placePath(16, 1);
    legacy.economy.earn(123, 'grant', 'Legacy grant');
    legacy.clock.setElapsedSeconds(42);
    const oldSave = legacy.saveLoad.capture();
    expect(Object.keys(oldSave)).toEqual([
      'format',
      'version',
      'scenario',
      'world',
      'builder',
      'operations',
      'flatRides',
      'staff',
      'economy',
      'research',
      'parkElapsedSeconds',
    ]);
    expect(oldSave.format).toBe(SAVE_GAME_FORMAT);
    expect(oldSave.version).toBe(SAVE_GAME_VERSION);
    const validated = validateSerializedSave(oldSave);
    expect(validated.ok).toBe(true);
    expect(validated.error).toBeNull();

    const target = createM9Fixture();
    dirtyFinanceAndMarketing(target);
    expect(target.economy.parkEntryFee).toBe(7);
    expect(target.economy.loan.principal).toBe(3000);
    expect(target.marketing.activeCampaign).not.toBeNull();
    expect(target.economy.getFinancialHistory().length).toBeGreaterThan(0);

    const result = target.saveLoad.applySave(clone(oldSave));
    expect(result.ok).toBe(true);
    expect(result.error).toBeNull();
    expect(result.save).not.toBeNull();
    // Legacy payload: finance and marketing reset to defaults.
    expect(target.economy.cash).toBe(legacy.economy.cash);
    expect(target.economy.parkEntryFee).toBe(0);
    expect(target.economy.loan.principal).toBe(0);
    expect(target.economy.getFinancialHistory()).toEqual([]);
    expect(target.economy.getCurrentMonthReport()).toEqual(zeroReport());
    expect(target.economy.exportFinanceSnapshot().monthsElapsed).toBe(0);
    expect(target.marketing.activeCampaign).toBeNull();
    expect(target.getClockSeconds()).toBe(42);
    expect(target.world.exportWorldSnapshot()).toEqual(legacy.world.exportWorldSnapshot());
  });

  it('captures, serializes, validates and roundtrips optional finance/marketing sections', () => {
    const source = createM9Fixture();
    dirtyFinanceAndMarketing(source);
    const save = source.saveLoad.capture();
    expect(Object.keys(save)).toEqual([
      'format',
      'version',
      'scenario',
      'world',
      'builder',
      'operations',
      'flatRides',
      'staff',
      'economy',
      'research',
      'parkElapsedSeconds',
      'finance',
      'marketing',
    ]);
    expect(save.finance).toEqual(source.economy.exportFinanceSnapshot());
    expect(save.marketing).toEqual(source.marketing.exportMarketingSnapshot());
    const validated = validateSerializedSave(save);
    expect(validated.ok).toBe(true);
    expect(validated.save).toEqual(save);

    const serialized = source.saveLoad.serialize();
    expect(serialized.ok).toBe(true);
    expect(serialized.json).not.toBeNull();

    const target = createM9Fixture();
    const loaded = target.saveLoad.loadJson(serialized.json!);
    expect(loaded.ok).toBe(true);
    expect(loaded.error).toBeNull();
    expect(loaded.save).toEqual(save);
    expect(target.economy.cash).toBe(source.economy.cash);
    expect(target.economy.exportEconomySnapshot()).toEqual(source.economy.exportEconomySnapshot());
    expect(target.economy.exportFinanceSnapshot()).toEqual(source.economy.exportFinanceSnapshot());
    expect(target.marketing.exportMarketingSnapshot()).toEqual(
      source.marketing.exportMarketingSnapshot(),
    );
    expect(target.marketing.activeCampaign).toEqual({
      type: 'coaster_promo',
      durationSeconds: MARKETING_CAMPAIGN_DURATIONS.coaster_promo,
      remainingSeconds: MARKETING_CAMPAIGN_DURATIONS.coaster_promo - 5,
    });
    expect(target.getClockSeconds()).toBe(source.getClockSeconds());

    const history = target.economy.getFinancialHistory();
    expect(history).toHaveLength(1);
    expect(history[0]).toEqual({
      rideIncome: 25,
      shopIncome: 9,
      admissionIncome: 7,
      staffWages: 0,
      loanInterest: 60,
      researchCost: 0,
      marketingCost: 600,
      netProfit: 25 + 9 + 7 - 60 - 600,
    });
    expect(target.economy.getCurrentMonthReport()).toEqual({
      rideIncome: 12,
      shopIncome: 0,
      admissionIncome: 14,
      staffWages: 0,
      loanInterest: 0,
      researchCost: 0,
      marketingCost: 0,
      netProfit: 26,
    });
  });

  it('validates optional save sections strictly and rejects corrupt sections atomically', () => {
    const source = createM9Fixture();
    dirtyFinanceAndMarketing(source);
    const goodSave = source.saveLoad.capture();

    const badSnapshots: Array<{ readonly save: unknown; readonly error: string }> = [];
    const badFinanceEquation = editable(goodSave);
    badFinanceEquation.finance.currentMonth.netProfit += 1;
    badSnapshots.push({ save: badFinanceEquation, error: 'invalid_state' });
    const badFinanceHistory = editable(goodSave);
    badFinanceHistory.finance.history[0].loanInterest = -1;
    badSnapshots.push({ save: badFinanceHistory, error: 'invalid_state' });
    const badFinanceSchema = editable(goodSave);
    badFinanceSchema.finance.oops = 1;
    badSnapshots.push({ save: badFinanceSchema, error: 'schema_invalid' });
    const badFinanceLongHistory = editable(goodSave);
    badFinanceLongHistory.finance.history = new Array(13).fill(zeroReport());
    badSnapshots.push({ save: badFinanceLongHistory, error: 'schema_invalid' });
    const badMarketingSemantic = editable(goodSave);
    badMarketingSemantic.marketing.activeCampaign.durationSeconds = 30;
    badSnapshots.push({ save: badMarketingSemantic, error: 'invalid_state' });
    const badMarketingSchema = editable(goodSave);
    badMarketingSchema.marketing.activeCampaign.extra = 1;
    badSnapshots.push({ save: badMarketingSchema, error: 'schema_invalid' });

    const target = createM9Fixture();
    dirtyFinanceAndMarketing(target);
    target.world.placePath(16, 1);
    const before = clone(target.saveLoad.capture());

    for (const bad of badSnapshots) {
      const validation = validateSerializedSave(bad.save);
      expect(validation.ok).toBe(false);
      expect(validation.error).toBe(bad.error);
      const applied = target.saveLoad.applySave(clone(bad.save) as SerializedSaveGame);
      expect(applied.ok).toBe(false);
      expect(applied.error).toBe(bad.error);
      expect(applied.save).toBeNull();
      expect(clone(target.saveLoad.capture())).toEqual(before);
    }

    // Present finance/marketing sections with no matching context are validated
    // but ignored during hydration.
    const legacyTarget = createM9Fixture({ includeOptional: false });
    const ignored = legacyTarget.saveLoad.applySave(clone(goodSave));
    expect(ignored.ok).toBe(true);
    expect(Object.keys(legacyTarget.saveLoad.capture())).not.toContain('finance');
    expect(Object.keys(legacyTarget.saveLoad.capture())).not.toContain('marketing');
    expect(legacyTarget.economy.cash).toBe(source.economy.cash);
  });

  it('accepts a save containing only one optional section', () => {
    const source = createM9Fixture();
    dirtyFinanceAndMarketing(source);
    const full = source.saveLoad.capture();
    const financeOnly = editable(full);
    delete financeOnly.marketing;
    expect(validateSerializedSave(financeOnly).ok).toBe(true);
    const target = createM9Fixture();
    dirtyFinanceAndMarketing(target);
    const applied = target.saveLoad.applySave(financeOnly as SerializedSaveGame);
    expect(applied.ok).toBe(true);
    expect(target.economy.exportFinanceSnapshot()).toEqual(source.economy.exportFinanceSnapshot());
    expect(target.marketing.activeCampaign).toBeNull();

    const marketingOnly = editable(full);
    delete marketingOnly.finance;
    expect(validateSerializedSave(marketingOnly).ok).toBe(true);
    const target2 = createM9Fixture();
    dirtyFinanceAndMarketing(target2);
    const applied2 = target2.saveLoad.applySave(marketingOnly as SerializedSaveGame);
    expect(applied2.ok).toBe(true);
    expect(target2.marketing.exportMarketingSnapshot()).toEqual(
      source.marketing.exportMarketingSnapshot(),
    );
    expect(target2.economy.parkEntryFee).toBe(0);
    expect(target2.economy.loan.principal).toBe(0);
  });

  it('resets finance and marketing on scenario start and restart', () => {
    const f = createM9Fixture();
    dirtyFinanceAndMarketing(f);
    expect(f.scenario.startScenario('canyon_rush')).toBe(true);
    const def = f.catalog.getScenario('canyon_rush')!;
    expect(f.economy.cash).toBe(def.startingCash);
    expect(f.economy.parkEntryFee).toBe(0);
    expect(f.economy.loan.principal).toBe(0);
    expect(f.economy.getFinancialHistory()).toEqual([]);
    expect(f.economy.getCurrentMonthReport()).toEqual(zeroReport());
    expect(f.marketing.activeCampaign).toBeNull();

    // Dirty state again, then restart the same scenario.
    expect(f.economy.setParkEntryFee(5)).toBe(true);
    expect(f.economy.borrowLoan(1000)).toBe(true);
    expect(f.marketing.launchCampaign('free_entry')).toBe(true);
    expect(f.scenario.restartScenario()).toBe(true);
    expect(f.economy.parkEntryFee).toBe(0);
    expect(f.economy.loan.principal).toBe(0);
    expect(f.economy.getFinancialHistory()).toEqual([]);
    expect(f.marketing.activeCampaign).toBeNull();
    expect(f.economy.cash).toBe(def.startingCash);
  });

  it('SimulationEngine omits cash_earn for M9/marketing/loan transactions and emits build_place for blueprint stamps', () => {
    const f = createM9Fixture();
    const engine = new SimulationEngine(f.runtime);
    expect(engine.drainAudioEvents()).toEqual([]);

    f.economy.borrowLoan(1000);
    f.economy.earn(15, 'admission', PARK_ADMISSION_LABEL);
    expect(engine.drainAudioEvents()).toEqual([]);

    f.economy.earn(5, 'ride-ticket', 'Ride ticket');
    expect(engine.drainAudioEvents()).toEqual(['cash_earn']);

    const catalog = new BlueprintCatalog();
    const placed = catalog.place('meadow_runner', { x: 16, z: 16 }, 0, {
      map: f.world,
      builder: f.builder,
      economy: f.economy,
    });
    expect(placed.ok).toBe(true);
    const events = engine.drainAudioEvents();
    expect(events).toHaveLength(12);
    expect(events.every((event) => event === 'build_place')).toBe(true);
    // No duplicated events on another collect.
    expect(engine.drainAudioEvents()).toEqual([]);
  });

  it('SimulationEngine expires marketing before guests spawn and includes research cost in the closing report', () => {
    // Marketing tick precedes guests: a 30 s free_entry campaign expires before
    // the first dt=30 guests tick, so the spawns in that tick pay admission.
    const marketingFixture = createM9Fixture();
    expect(marketingFixture.world.placePath(16, 1)).toBe(true);
    expect(marketingFixture.economy.setParkEntryFee(10)).toBe(true);
    expect(marketingFixture.marketing.launchCampaign('free_entry')).toBe(true);
    const engineA = new SimulationEngine(marketingFixture.runtime);
    engineA.drainAudioEvents();
    engineA.tick(30);
    expect(marketingFixture.marketing.activeCampaign).toBeNull();
    const admissions = marketingFixture.economy.transactions.filter(
      (tx) => tx.kind === 'admission',
    );
    expect(admissions.length).toBeGreaterThan(0);
    expect(admissions.length).toBe(marketingFixture.guests.guestCount);
    expect(admissions.every((tx) => tx.amount === 10)).toBe(true);
    expect(marketingFixture.economy.transactions.some((tx) => tx.kind === 'marketing')).toBe(true);

    // Finance tick runs after research: R&D billing and loan interest both
    // appear in the closing report for the same month boundary.
    const financeFixture = createM9Fixture({
      researchOptions: { freeUnlocks: false, researchEnabled: true, funding: 'low' },
    });
    expect(financeFixture.world.placePath(16, 1)).toBe(true);
    expect(financeFixture.economy.borrowLoan(1000)).toBe(true);
    const engineB = new SimulationEngine(financeFixture.runtime);
    engineB.drainAudioEvents();
    engineB.tick(60);
    expect(financeFixture.getClockSeconds()).toBe(60);
    const history = financeFixture.economy.getFinancialHistory();
    expect(history).toHaveLength(1);
    expect(history[0]).toEqual({
      rideIncome: 0,
      shopIncome: 0,
      admissionIncome: 0,
      staffWages: 0,
      loanInterest: 20,
      researchCost: 150,
      marketingCost: 0,
      netProfit: -170,
    });
    expect(financeFixture.economy.getCurrentMonthReport()).toEqual(zeroReport());
    expect(financeFixture.economy.loan.principal).toBe(1000);
  });

  it('SimulationEngine ignores invalid dt and advances marketing/finance/clock on valid ticks', () => {
    const f = createM9Fixture();
    expect(f.world.placePath(16, 1)).toBe(true);
    expect(f.marketing.launchCampaign('coaster_promo')).toBe(true);
    const engine = new SimulationEngine(f.runtime);
    engine.drainAudioEvents();
    const cashBefore = f.economy.cash;
    const guestCount = f.guests.guestCount;
    const remaining = f.marketing.getRemainingSeconds();
    const clockBefore = f.getClockSeconds();

    engine.tick(0);
    engine.tick(-1);
    engine.tick(Number.NaN);
    engine.tick(Number.POSITIVE_INFINITY);
    expect(f.getClockSeconds()).toBe(clockBefore);
    expect(f.guests.guestCount).toBe(guestCount);
    expect(f.marketing.getRemainingSeconds()).toBe(remaining);
    expect(f.economy.cash).toBe(cashBefore);
    expect(engine.drainAudioEvents()).toEqual([]);

    engine.tick(1);
    expect(f.getClockSeconds()).toBe(1);
    expect(f.marketing.getRemainingSeconds()).toBeCloseTo(remaining - 1, 10);
    expect(f.guests.guestCount).toBeGreaterThan(guestCount);
  });
});
