/**
 * CoasterForge — EconomyManager (Milestone 1, T1.1)
 * =============================================================================
 * Whole-dollar park cash ledger implementing the `EconomyManager` contract in
 * `src/core/types.ts`.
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
 *  - The manager itself never touches the WorldMap; the app loop checks
 *    affordability, applies the terrain edit, then calls `spend` (see the
 *    WorldMap contract docs in `src/core/types.ts`).
 */
import {
  STARTING_CASH,
  type EconomyManager as EconomyManagerContract,
  type Transaction,
  type TransactionKind,
} from '../types.ts';

/** Generic fallback labels used when a caller omits `label`. */
const DEFAULT_LABELS: Record<TransactionKind, string> = {
  'terrain-edit': 'Terrain edit',
  build: 'Construction',
  'ride-ticket': 'Ride ticket',
  'stall-sale': 'Stall sale',
  refund: 'Refund',
  grant: 'Grant',
};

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
function resolveLabel(label: string | undefined, kind: TransactionKind): string {
  if (typeof label === 'string' && label.trim().length > 0) return label;
  return DEFAULT_LABELS[kind] ?? 'Transaction';
}

/**
 * Authoritative park-cash ledger. Implements the `EconomyManager` contract
 * declared in `src/core/types.ts`.
 */
export class EconomyManager implements EconomyManagerContract {
  private _cash = STARTING_CASH;
  private _startingCash = STARTING_CASH;
  private _totalSpent = 0;
  private _totalEarned = 0;
  /** Next transaction id; 1-based and monotonically increasing per session. */
  private _nextId = 1;
  private readonly _ledger: Transaction[] = [];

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
  spend(amount: number, kind: TransactionKind = 'build', label?: string): boolean {
    const normalized = normalizeAmount(amount);
    // Reject invalid amounts, zero-dollar no-ops and unaffordable requests
    // before touching any state.
    if (normalized === null || normalized === 0 || normalized > this._cash) return false;

    this._cash -= normalized;
    this._totalSpent += normalized;
    this.appendTransaction(kind, -normalized, resolveLabel(label, kind));
    return true;
  }

  /**
   * Credits `amount` whole dollars (never fails; invalid amounts are ignored).
   * @param amount  non-negative dollar amount
   * @param kind    ledger category, defaults to 'grant'
   * @param label   optional description
   */
  earn(amount: number, kind: TransactionKind = 'grant', label?: string): void {
    const normalized = normalizeAmount(amount);
    if (normalized === null || normalized === 0) return;

    this._cash += normalized;
    this._totalEarned += normalized;
    this.appendTransaction(kind, normalized, resolveLabel(label, kind));
  }

  /** Chronological ledger snapshot (same order as `transactions`). */
  getTransactions(): readonly Transaction[] {
    // Shallow copy of the ledger array: entries themselves are frozen.
    return this._ledger.slice();
  }

  /**
   * Restores initial state with the given starting cash (default
   * STARTING_CASH). The ledger is emptied, totals reset to zero and
   * transaction ids restart at 1. Invalid starting cash (negative / NaN /
   * infinite) falls back to STARTING_CASH; fractional values are floored.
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
  }

  /** Appends one frozen ledger entry capturing the post-transaction balance. */
  private appendTransaction(kind: TransactionKind, amount: number, label: string): void {
    const entry: Transaction = Object.freeze({
      id: this._nextId++,
      kind,
      amount,
      balanceAfter: this._cash,
      label,
    });
    this._ledger.push(entry);
  }
}
