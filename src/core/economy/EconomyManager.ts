/**
 * CoasterForge — EconomyManager (Milestone 1, T1.1; extended Milestone 9, T9.1)
 * =============================================================================
 * Whole-dollar park cash ledger implementing the `EconomyManager` contract in
 * `src/core/types.ts` plus the additive M9 `SaveableFinanceManager` contract
 * (park entry fee, bank loan, monthly interest and 12-month financial history).
 *
 * Rules:
 *  - Pure, headless TypeScript: no `three`, DOM, or render/ui imports.
 *  - Starts at STARTING_CASH ($10,000) unless `reset(startingCash)` says it
 *    otherwise.
 *  - Amounts are whole US dollars: non-negative finite numbers are floored
 *    ("fractional values are rounded down"); negative, NaN and infinite
 *    amounts are invalid and rejected/ignored.
 *  - `spend` never allows a negative balance: unaffordable or invalid requests
 *    return `false`, leave the balance and totals untouched and append nothing.
 *    A zero-dollar request is treated as "nothing to charge" and rejected.
 *  - `earn` never fails for valid amounts; invalid amounts are silently ignored.
 *  - Every successful spend/earn appends exactly one immutable Transaction with
 *    a 1-based, monotonically increasing id and the balance after the entry.
 *  - M9 finance state is owned here (no second ledger): every successful
 *    transaction is classified immediately into the open-month accumulator.
 */
import {
  FINANCE_MONTH_SECONDS,
  FINANCIAL_HISTORY_MONTHS,
  LOAN_DRAW_LABEL,
  LOAN_INTEREST_LABEL,
  LOAN_MAX,
  LOAN_MONTHLY_INTEREST_RATE,
  LOAN_REPAYMENT_LABEL,
  LOAN_STEP,
  PARK_ADMISSION_LABEL,
  PARK_ENTRY_FEE_DEFAULT,
  PARK_ENTRY_FEE_MAX,
  PARK_ENTRY_FEE_MIN,
  RESEARCH_FUNDING_LABEL,
  SAVE_GAME_MAX_TRANSACTIONS,
  STAFF_WAGE_LABELS,
  STARTING_CASH,
  type EconomySnapshot,
  type FinanceSnapshot,
  type LedgerTransactionKind,
  type LoanState,
  type MonthlyFinancialReport,
  type SaveableEconomyManager,
  type SaveableFinanceManager,
  type Transaction,
} from '../types.ts';
import { validateEconomySnapshot, validateFinanceSnapshot } from '../sim/SaveValidation.ts';

/** Generic fallback labels used when a caller omits `label`. */
const DEFAULT_LABELS: Record<LedgerTransactionKind, string> = {
  'terrain-edit': 'Terrain edit',
  build: 'Construction',
  'ride-ticket': 'Ride ticket',
  'stall-sale': 'Stall sale',
  refund: 'Refund',
  grant: 'Grant',
  admission: PARK_ADMISSION_LABEL,
  'loan-draw': LOAN_DRAW_LABEL,
  'loan-repayment': LOAN_REPAYMENT_LABEL,
  'loan-interest': LOAN_INTEREST_LABEL,
  marketing: 'Marketing',
};

/** Set of legacy `'build'` labels classified as monthly staff wages. */
const STAFF_WAGE_LABEL_SET: ReadonlySet<string> = new Set([
  STAFF_WAGE_LABELS.handyman,
  STAFF_WAGE_LABELS.mechanic,
]);

/** Internal open-month accumulator (all values non-negative whole dollars). */
interface MonthlyAccumulator {
  rideIncome: number;
  shopIncome: number;
  admissionIncome: number;
  staffWages: number;
  loanInterest: number;
  researchCost: number;
  marketingCost: number;
}

function emptyAccumulator(): MonthlyAccumulator {
  return {
    rideIncome: 0,
    shopIncome: 0,
    admissionIncome: 0,
    staffWages: 0,
    loanInterest: 0,
    researchCost: 0,
    marketingCost: 0,
  };
}

function reportFromAccumulator(a: MonthlyAccumulator): MonthlyFinancialReport {
  const rideIncome = Math.floor(a.rideIncome);
  const shopIncome = Math.floor(a.shopIncome);
  const admissionIncome = Math.floor(a.admissionIncome);
  const staffWages = Math.floor(a.staffWages);
  const loanInterest = Math.floor(a.loanInterest);
  const researchCost = Math.floor(a.researchCost);
  const marketingCost = Math.floor(a.marketingCost);
  return Object.freeze({
    rideIncome,
    shopIncome,
    admissionIncome,
    staffWages,
    loanInterest,
    researchCost,
    marketingCost,
    netProfit: Math.floor(
      rideIncome +
        shopIncome +
        admissionIncome -
        staffWages -
        loanInterest -
        researchCost -
        marketingCost,
    ),
  });
}

function cloneReport(report: MonthlyFinancialReport): MonthlyFinancialReport {
  return Object.freeze({
    rideIncome: report.rideIncome,
    shopIncome: report.shopIncome,
    admissionIncome: report.admissionIncome,
    staffWages: report.staffWages,
    loanInterest: report.loanInterest,
    researchCost: report.researchCost,
    marketingCost: report.marketingCost,
    netProfit: report.netProfit,
  });
}

/**
 * Normalises a raw dollar amount to a whole non-negative integer.
 * Returns `null` for invalid input (non-finite or negative numbers).
 * Fractional values are rounded DOWN, per the contract.
 */
function normalizeAmount(amount: number): number | null {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) return null;
  return Math.floor(amount);
}

/** Picks the caller's label when it has visible text, else a kind default. */
function resolveLabel(label: string | undefined, kind: LedgerTransactionKind): string {
  if (typeof label === 'string' && label.trim().length > 0) return label;
  return DEFAULT_LABELS[kind] ?? 'Transaction';
}

/**
 * Authoritative park-cash ledger + M9 finance state. Implements
 * `SaveableEconomyManager` and `SaveableFinanceManager` without a second cash
 * ledger.
 */
export class EconomyManager implements SaveableEconomyManager, SaveableFinanceManager {
  private _cash = STARTING_CASH;
  private _startingCash = STARTING_CASH;
  private _totalSpent = 0;
  private _totalEarned = 0;
  /** Next transaction id; 1-based and monotonically increasing per session. */
  private _nextId = 1;
  private readonly _ledger: Transaction[] = [];

  // --- M9 finance state -----------------------------------------------------
  private _parkEntryFee = PARK_ENTRY_FEE_DEFAULT;
  private _loanPrincipal = 0;
  private _monthTimer = 0;
  private _monthsElapsed = 0;
  private _currentMonth: MonthlyAccumulator = emptyAccumulator();
  private readonly _history: MonthlyFinancialReport[] = [];

  constructor() {
    // Field initialisers already reflect the initial state; nothing to do.
  }

  /** Current spendable cash in whole dollars (starts at STARTING_CASH). */
  get cash(): number {
    return this._cash;
  }

  /** Starting cash of the current session ($10,000 by default). */
  get startingCash(): number {
    return this._startingCash;
  }

  /** Sum of all expenses so far (positive number, whole dollars). */
  get totalSpent(): number {
    return this._totalSpent;
  }

  /** Sum of all income so far (positive number, whole dollars). */
  get totalEarned(): number {
    return this._totalEarned;
  }

  /** Ledger entries in chronological order. */
  get transactions(): readonly Transaction[] {
    return this._ledger;
  }

  // ---------------------------------------------------------------------------
  // M9 FinanceView reads
  // ---------------------------------------------------------------------------

  /** Current admission fee in whole dollars (0..100; default 0). */
  get parkEntryFee(): number {
    return this._parkEntryFee;
  }

  /** Fresh frozen loan snapshot. */
  get loan(): LoanState {
    return this.getLoanState();
  }

  /** Fresh frozen array of completed monthly reports oldest → newest (max 12). */
  get financialHistory(): readonly MonthlyFinancialReport[] {
    return this.getFinancialHistory();
  }

  getLoanState(): LoanState {
    return Object.freeze({
      principal: this._loanPrincipal,
      maxLoan: LOAN_MAX,
      monthlyInterestRate: LOAN_MONTHLY_INTEREST_RATE,
    });
  }

  getFinancialHistory(): readonly MonthlyFinancialReport[] {
    return Object.freeze(this._history.map((report) => cloneReport(report)));
  }

  getCurrentMonthReport(): MonthlyFinancialReport {
    return reportFromAccumulator(this._currentMonth);
  }

  // ---------------------------------------------------------------------------
  // Affordability & ledger mutations
  // ---------------------------------------------------------------------------

  /** True when `amount` is a valid non-negative amount and cash >= amount. */
  canAfford(amount: number): boolean {
    const normalized = normalizeAmount(amount);
    return normalized !== null && this._cash >= normalized;
  }

  /**
   * Attempts to deduct `amount` whole dollars.
   * @param amount  non-negative dollar amount; invalid or unaffordable → false
   * @param kind    ledger category, defaults to 'build'
   * @param label   optional description; defaults to a kind-based generic label
   * @returns true when charged (balance reduced, one Transaction appended)
   */
  spend(
    amount: number,
    kind: LedgerTransactionKind = 'build',
    label?: string,
  ): boolean {
    const normalized = normalizeAmount(amount);
    // Reject invalid amounts, zero-dollar no-ops and unaffordable requests
    // before touching any state.
    if (normalized === null || normalized === 0 || normalized > this._cash) return false;

    this._cash -= normalized;
    this._totalSpent += normalized;
    const resolved = resolveLabel(label, kind);
    this.appendTransaction(kind, -normalized, resolved);
    return true;
  }

  /**
   * Credits `amount` whole dollars (never fails; invalid amounts are ignored).
   * @param amount  non-negative dollar amount
   * @param kind    ledger category, defaults to 'grant'
   * @param label   optional description
   */
  earn(amount: number, kind: LedgerTransactionKind = 'grant', label?: string): void {
    const normalized = normalizeAmount(amount);
    if (normalized === null || normalized === 0) return;

    this._cash += normalized;
    this._totalEarned += normalized;
    const resolved = resolveLabel(label, kind);
    this.appendTransaction(kind, normalized, resolved);
  }

  /** Chronological ledger snapshot (same order as `transactions`). */
  getTransactions(): readonly Transaction[] {
    // Shallow copy of the ledger array: entries themselves are frozen.
    return this._ledger.slice();
  }

  /**
   * Restores initial state with the given starting cash (default
   * STARTING_CASH). The ledger is emptied, totals reset to zero and
   * transaction ids restart at 1. Finance state is reset to defaults too (M9).
   */
  reset(startingCash: number = STARTING_CASH): void {
    const normalized = normalizeAmount(startingCash);
    this._startingCash = normalized === null ? STARTING_CASH : normalized;
    this._cash = this._startingCash;
    this._totalSpent = 0;
    this._totalEarned = 0;
    this._nextId = 1;
    // Clear in place so previously obtained `transactions` references observe
    // the reset as well.
    this._ledger.length = 0;
    this.resetFinance();
  }

  // ---------------------------------------------------------------------------
  // M9 FinanceManager mutators
  // ---------------------------------------------------------------------------

  /** Sets the admission fee; true iff finite integer in [0, PARK_ENTRY_FEE_MAX]. */
  setParkEntryFee(fee: number): boolean {
    if (
      typeof fee !== 'number' ||
      !Number.isFinite(fee) ||
      !Number.isInteger(fee) ||
      fee < PARK_ENTRY_FEE_MIN ||
      fee > PARK_ENTRY_FEE_MAX
    ) {
      return false;
    }
    this._parkEntryFee = fee;
    return true;
  }

  /** True iff `amount` is a positive multiple of `LOAN_STEP` fitting under `LOAN_MAX`. */
  canBorrowLoan(amount: number): boolean {
    return (
      typeof amount === 'number' &&
      Number.isInteger(amount) &&
      amount > 0 &&
      amount % LOAN_STEP === 0 &&
      this._loanPrincipal + amount <= LOAN_MAX
    );
  }

  /** Borrows `amount` (adds principal + `'loan-draw'` ledger credit); false with no mutation. */
  borrowLoan(amount: number): boolean {
    if (!this.canBorrowLoan(amount)) return false;
    this._loanPrincipal += amount;
    this.earn(amount, 'loan-draw', LOAN_DRAW_LABEL);
    return true;
  }

  /** True iff `amount` is a positive multiple of `LOAN_STEP` <= principal and cash >= amount. */
  canRepayLoan(amount: number): boolean {
    return (
      typeof amount === 'number' &&
      Number.isInteger(amount) &&
      amount > 0 &&
      amount % LOAN_STEP === 0 &&
      amount <= this._loanPrincipal &&
      this.canAfford(amount)
    );
  }

  /** Repays `amount` principal (`'loan-repayment'` ledger debit); false with no mutation. */
  repayLoan(amount: number): boolean {
    if (!this.canRepayLoan(amount)) return false;
    if (!this.spend(amount, 'loan-repayment', LOAN_REPAYMENT_LABEL)) return false;
    this._loanPrincipal -= amount;
    return true;
  }

  /**
   * Charges one entering guest's admission fee once (`earn(fee,'admission',
   * PARK_ADMISSION_LABEL)`); returns credited amount (0 = no fee, no entry).
   * `feeOverride` is used when finite integer >= 0, else `parkEntryFee`.
   */
  collectAdmissionFee(feeOverride?: number): number {
    let effective = this._parkEntryFee;
    if (
      typeof feeOverride === 'number' &&
      Number.isFinite(feeOverride) &&
      Number.isInteger(feeOverride) &&
      feeOverride >= 0
    ) {
      effective = feeOverride;
    }
    if (effective <= 0) return 0;
    this.earn(effective, 'admission', PARK_ADMISSION_LABEL);
    return effective;
  }

  /** Advances month timer, charges monthly interest and rolls the 12-month ring buffer. */
  tick(dt: number): void {
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt <= 0) return;
    this._monthTimer += dt;
    while (this._monthTimer >= FINANCE_MONTH_SECONDS) {
      this._monthTimer -= FINANCE_MONTH_SECONDS;
      this._monthsElapsed += 1;

      const interest = Math.floor(this._loanPrincipal * LOAN_MONTHLY_INTEREST_RATE);
      if (interest > 0 && this.canAfford(interest)) {
        this.spend(interest, 'loan-interest', LOAN_INTEREST_LABEL);
      }

      const closing = reportFromAccumulator(this._currentMonth);
      if (this._history.length >= FINANCIAL_HISTORY_MONTHS) this._history.shift();
      this._history.push(closing);
      this._currentMonth = emptyAccumulator();
    }
  }

  /** Resets finance-only state to defaults (fee 0, principal 0, timers/history empty). */
  resetFinance(): void {
    this._parkEntryFee = PARK_ENTRY_FEE_DEFAULT;
    this._loanPrincipal = 0;
    this._monthTimer = 0;
    this._monthsElapsed = 0;
    this._currentMonth = emptyAccumulator();
    this._history.length = 0;
  }

  // ---------------------------------------------------------------------------
  // Milestone 7/9 — snapshot save/load
  // ---------------------------------------------------------------------------

  /**
   * Plain independent snapshot. Keeps at most the most recent
   * `SAVE_GAME_MAX_TRANSACTIONS` (500) ledger entries; cash, starting cash,
   * totals and `nextTransactionId` remain exact.
   */
  exportEconomySnapshot(): EconomySnapshot {
    const start =
      this._ledger.length > SAVE_GAME_MAX_TRANSACTIONS
        ? this._ledger.length - SAVE_GAME_MAX_TRANSACTIONS
        : 0;
    const transactions: Transaction[] = [];
    for (let i = start; i < this._ledger.length; i++) {
      const tx = this._ledger[i];
      transactions.push({
        id: tx.id,
        kind: tx.kind,
        amount: tx.amount,
        balanceAfter: tx.balanceAfter,
        label: tx.label,
      });
    }
    return {
      cash: this._cash,
      startingCash: this._startingCash,
      totalSpent: this._totalSpent,
      totalEarned: this._totalEarned,
      nextTransactionId: this._nextId,
      transactions,
    };
  }

  /** Validates and atomically replaces cash/totals/next id/ledger. */
  importEconomySnapshot(snapshot: EconomySnapshot): boolean {
    const issue = validateEconomySnapshot(snapshot);
    if (issue !== null) return false;
    const snap = snapshot as EconomySnapshot;

    this._cash = snap.cash;
    this._startingCash = snap.startingCash;
    this._totalSpent = snap.totalSpent;
    this._totalEarned = snap.totalEarned;
    this._nextId = snap.nextTransactionId;
    this._ledger.length = 0;
    for (const tx of snap.transactions) {
      this._ledger.push(
        Object.freeze({
          id: tx.id,
          kind: tx.kind,
          amount: tx.amount,
          balanceAfter: tx.balanceAfter,
          label: tx.label,
        }),
      );
    }
    return true;
  }

  /** Independent plain snapshot of finance state (for optional save section). */
  exportFinanceSnapshot(): FinanceSnapshot {
    const current = reportFromAccumulator(this._currentMonth);
    const history = this._history.map((report) => ({
      rideIncome: report.rideIncome,
      shopIncome: report.shopIncome,
      admissionIncome: report.admissionIncome,
      staffWages: report.staffWages,
      loanInterest: report.loanInterest,
      researchCost: report.researchCost,
      marketingCost: report.marketingCost,
      netProfit: report.netProfit,
    }));
    return {
      parkEntryFee: this._parkEntryFee,
      loanPrincipal: this._loanPrincipal,
      monthTimer: this._monthTimer,
      monthsElapsed: this._monthsElapsed,
      currentMonth: {
        rideIncome: current.rideIncome,
        shopIncome: current.shopIncome,
        admissionIncome: current.admissionIncome,
        staffWages: current.staffWages,
        loanInterest: current.loanInterest,
        researchCost: current.researchCost,
        marketingCost: current.marketingCost,
        netProfit: current.netProfit,
      },
      history,
    };
  }

  /** Validates and atomically restores finance state; false with no mutation on invalid input. */
  importFinanceSnapshot(snapshot: FinanceSnapshot): boolean {
    const issue = validateFinanceSnapshot(snapshot);
    if (issue !== null) return false;
    const snap = snapshot as FinanceSnapshot;

    this._parkEntryFee = snap.parkEntryFee;
    this._loanPrincipal = snap.loanPrincipal;
    this._monthTimer = snap.monthTimer;
    this._monthsElapsed = snap.monthsElapsed;
    this._currentMonth = {
      rideIncome: snap.currentMonth.rideIncome,
      shopIncome: snap.currentMonth.shopIncome,
      admissionIncome: snap.currentMonth.admissionIncome,
      staffWages: snap.currentMonth.staffWages,
      loanInterest: snap.currentMonth.loanInterest,
      researchCost: snap.currentMonth.researchCost,
      marketingCost: snap.currentMonth.marketingCost,
    };
    this._history.length = 0;
    for (const report of snap.history) {
      this._history.push(cloneReport(report));
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  /** Appends one frozen ledger entry and classifies it into the open month. */
  private appendTransaction(
    kind: LedgerTransactionKind,
    amount: number,
    label: string,
  ): void {
    this.classifyTransaction(kind, amount, label);
    const entry: Transaction = Object.freeze({
      id: this._nextId++,
      kind,
      amount,
      balanceAfter: this._cash,
      label,
    });
    this._ledger.push(entry);
  }

  /** Immediately classifies one successful transaction into the open month. */
  private classifyTransaction(
    kind: LedgerTransactionKind,
    amount: number,
    label: string,
  ): void {
    const m = this._currentMonth;
    if (amount > 0) {
      if (kind === 'ride-ticket') m.rideIncome += amount;
      else if (kind === 'stall-sale') m.shopIncome += amount;
      else if (kind === 'admission') m.admissionIncome += amount;
      return;
    }
    if (amount >= 0) return;
    const magnitude = -amount;
    if (kind === 'build') {
      if (STAFF_WAGE_LABEL_SET.has(label)) m.staffWages += magnitude;
      else if (label === RESEARCH_FUNDING_LABEL) m.researchCost += magnitude;
    } else if (kind === 'loan-interest') {
      m.loanInterest += magnitude;
    } else if (kind === 'marketing') {
      m.marketingCost += magnitude;
    }
  }
}
