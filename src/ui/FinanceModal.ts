/**
 * CoasterForge — Finances & Marketing modal (Lane 3, T9.3, M9 finance +
 * marketing).
 *
 * One native `<dialog>` surface built on `dialog.showModal()` (same pattern as
 * the M7 scenario dialogs): the platform provides the top-layer focus trap,
 * Escape handling, backdrop interaction blocking and — critically — **focus
 * return**: when the dialog closes, the browser restores focus to the element
 * that was focused before `showModal()` (the top-bar Finances button), so no
 * manual focus bookkeeping is needed here.
 *
 * The modal is pure presentation: it owns no simulation truth. main.ts owns
 * the `EconomyManager` (finance) and `MarketingManager` instances and feeds
 * this dialog a `FinanceModalData` snapshot every frame while it is open;
 * every action is routed back through `FinanceModalHandlers` so the managers
 * remain the single authority for validation, ledger charges and monthly
 * rollovers (no double ticks, no double charges — the dialog never mutates
 * state itself).
 *
 * Sections (all locked-contract driven, zero external assets):
 *   1. **Admission** — `−$1` / `+$1` stepper around the current
 *      `parkEntryFee` (integer, `PARK_ENTRY_FEE_MIN`..`PARK_ENTRY_FEE_MAX`),
 *      with a note while a `free_entry` campaign makes admission free.
 *   2. **Bank loan** — outstanding principal vs `LOAN_MAX`, 2% monthly
 *      interest note, and borrow/repay buttons in `$1,000` steps
 *      (`LOAN_STEP` and `5 × LOAN_STEP`); disabled states come from the
 *      manager's own `canBorrowLoan`/`canRepayLoan` predicates.
 *   3. **Monthly cash flow** — a true SVG bar chart of income vs expenses per
 *      month (completed months from `getFinancialHistory()` oldest → newest
 *      plus the in-progress month) with net-profit labels, paired with an
 *      always-present **semantic table alternative** (visually hidden
 *      `<table>` with full per-bucket figures) so the data is available to
 *      assistive technology even though the SVG is decorative.
 *   4. **Marketing campaigns** — one card per locked
 *      `MARKETING_CAMPAIGN_TYPES` entry with cost/duration chips, an effect
 *      sentence generated from `MARKETING_CAMPAIGN_MODIFIERS` (never
 *      hand-copied, so it cannot drift from the contract), a Launch button
 *      gated by `canLaunchCampaign`, and — while one campaign is active — a
 *      status banner with remaining seconds and a Cancel (no-refund) button.
 *
 * Accessibility (Modern Web Guidance):
 *   • native `<dialog>` + `showModal()`; stable labelled buttons;
 *   • `aria-labelledby` / `aria-describedby` on the dialog; each section is a
 *     labelled `<section>`/`fieldset` with a `legend`/heading;
 *   • chart is `aria-hidden` decoration; the semantic table carries the data;
 *   • first open focuses the first enabled control; close returns focus
 *     natively to the opener.
 */

import {
  LOAN_STEP,
  MARKETING_CAMPAIGN_COSTS,
  MARKETING_CAMPAIGN_DURATIONS,
  MARKETING_CAMPAIGN_LABELS,
  MARKETING_CAMPAIGN_MODIFIERS,
  MARKETING_CAMPAIGN_TYPES,
  PARK_ENTRY_FEE_MAX,
  PARK_ENTRY_FEE_MIN,
} from '../core/types';
import type {
  ActiveCampaign,
  LoanState,
  MarketingCampaignType,
  MonthlyFinancialReport,
} from '../core/types';

/** Loan button amounts offered by the modal (locked $1,000 step + a 5× step). */
export const FINANCE_MODAL_LOAN_AMOUNTS: readonly number[] = [
  LOAN_STEP,
  LOAN_STEP * 5,
];

/**
 * Live finance/marketing snapshot handed to `update()` by main.ts every frame
 * while the dialog is open. Predicates delegate to the authoritative manager
 * methods (`canBorrowLoan` / `canRepayLoan` / `canLaunchCampaign`) so button
 * disabled states can never drift from the contract rules.
 */
export interface FinanceModalData {
  /** Current park cash in whole dollars. */
  readonly cash: number;
  /** Current admission fee (`FinanceView.parkEntryFee`). */
  readonly entryFee: number;
  /** Fresh loan snapshot (principal / maxLoan / monthlyInterestRate). */
  readonly loan: LoanState;
  /** Completed monthly reports, oldest → newest (max 12). */
  readonly history: readonly MonthlyFinancialReport[];
  /** In-progress month report (all zeros right after a rollover). */
  readonly currentMonth: MonthlyFinancialReport;
  /** Active campaign snapshot, or null when none is running. */
  readonly campaign: ActiveCampaign | null;
  /** Manager predicate: may `amount` be borrowed right now? */
  canBorrowLoan(amount: number): boolean;
  /** Manager predicate: may `amount` be repaid right now? */
  canRepayLoan(amount: number): boolean;
  /** Manager predicate: may `type` be launched right now? */
  canLaunchCampaign(type: MarketingCampaignType): boolean;
}

/** User-intent callbacks routed back to the app (main.ts owns the managers). */
export interface FinanceModalHandlers {
  /** "Borrow $N" activated: main.ts calls `economy.borrowLoan(amount)`. */
  onBorrowLoan(amount: number): void;
  /** "Repay $N" activated: main.ts calls `economy.repayLoan(amount)`. */
  onRepayLoan(amount: number): void;
  /** Admission stepper activated (`delta` is −1 or +1): main.ts calls
   * `economy.setParkEntryFee(fee + delta)` and announces the result. */
  onEntryFeeDelta(delta: number): void;
  /** "Launch" activated for `type`: main.ts calls
   * `marketing.launchCampaign(type)` and announces the result. */
  onLaunchCampaign(type: MarketingCampaignType): void;
  /** "Cancel campaign" activated: main.ts calls
   * `marketing.cancelCampaign()` (no refund) and announces the result. */
  onCancelCampaign(): void;
  /** The dialog opened (main.ts pauses the sim + suppresses app shortcuts). */
  onOpened(): void;
  /** The dialog closed by any means (main.ts restores the sim speed). */
  onClosed(): void;
}

/** Whole-dollar `$1,234` formatting (never negative in the DOM). */
function dollars(amount: number): string {
  return `$${Math.abs(Math.round(amount)).toLocaleString('en-US')}`;
}

/** Signed whole-dollar net formatting (`+$1,234` / `-$1,234`). */
function signedDollars(amount: number): string {
  const rounded = Math.round(amount);
  if (rounded === 0) return '$0';
  return `${rounded > 0 ? '+' : '-'}${dollars(rounded)}`;
}

/** Compact chart-label money (`+$1.2k` / `-$340`). */
function shortSigned(amount: number): string {
  const rounded = Math.round(amount);
  if (rounded === 0) return '$0';
  const sign = rounded > 0 ? '+' : '-';
  const abs = Math.abs(rounded);
  if (abs >= 1000) {
    const thousands = abs / 1000;
    const text = thousands >= 10 ? Math.round(thousands).toString() : thousands.toFixed(1);
    return `${sign}$${text.replace(/\.0$/, '')}k`;
  }
  return `${sign}$${abs}`;
}

/** Income/expense split of one monthly report (positive magnitudes). */
function splitReport(report: MonthlyFinancialReport): { income: number; expenses: number } {
  const income = report.rideIncome + report.shopIncome + report.admissionIncome;
  const expenses =
    report.staffWages + report.loanInterest + report.researchCost + report.marketingCost;
  return { income, expenses };
}

/** Effect sentence generated from the locked modifier table (never drifts). */
function campaignEffectText(type: MarketingCampaignType): string {
  const mods = MARKETING_CAMPAIGN_MODIFIERS[type];
  const parts: string[] = [];
  if (mods.spawnMultiplier > 1) {
    parts.push(
      `guests arrive ${Math.round((mods.spawnMultiplier - 1) * 100)}% faster`,
    );
  }
  if (mods.demandMultiplier > 1) {
    parts.push(`browse ${Math.round((mods.demandMultiplier - 1) * 100)}% more`);
  }
  if (mods.admissionMultiplier === 0) {
    parts.push('admission is free while it runs');
  }
  if (mods.shopPriceMultiplier < 1) {
    parts.push('food and drinks cost half price');
  }
  if (parts.length === 0) return 'No visible guest effects.';
  return `While active: ${parts.join(', ')}.`;
}

/** One built campaign card (launch button + effect text), keyed by type. */
interface CampaignCard {
  readonly type: MarketingCampaignType;
  readonly launchButton: HTMLButtonElement;
}

/**
 * The Finances & Marketing modal. Built once; `open()` shows it, `update()`
 * refreshes it while open (change-cached — repeated identical snapshots do no
 * DOM work), and main.ts routes every button intent back through `handlers`.
 */
export class FinanceModal {
  private readonly handlers: FinanceModalHandlers;
  private readonly abort = new AbortController();
  private readonly dialog: HTMLDialogElement;

  // Admission section.
  private readonly feeValue: HTMLElement;
  private readonly feeMinus: HTMLButtonElement;
  private readonly feePlus: HTMLButtonElement;
  private readonly feeNote: HTMLElement;

  // Loan section.
  private readonly loanPrincipal: HTMLElement;
  private readonly loanButtons: Array<{
    readonly amount: number;
    readonly kind: 'borrow' | 'repay';
    readonly button: HTMLButtonElement;
  }>;

  // Cash-flow section.
  private readonly chartHost: HTMLElement;
  private readonly cashflowTable: HTMLElement;
  private readonly cashflowSummary: HTMLElement;

  // Marketing section.
  private readonly campaignStatus: HTMLElement;
  private readonly campaignCards: Array<CampaignCard>;
  private readonly cancelButton: HTMLButtonElement;

  /** Change-cache key of the last rendered snapshot (null = never rendered). */
  private lastKey: string | null = null;

  constructor(handlers: FinanceModalHandlers) {
    this.handlers = handlers;
    const listenerOptions = { signal: this.abort.signal };

    this.dialog = document.createElement('dialog');
    this.dialog.className = 'cf-dialog cf-finance-modal';
    this.dialog.setAttribute('aria-labelledby', 'cf-finance-title');
    this.dialog.setAttribute('aria-describedby', 'cf-finance-desc');

    // --- Header ---------------------------------------------------------------
    const head = document.createElement('header');
    head.className = 'cf-dialog-head';
    const title = document.createElement('h2');
    title.id = 'cf-finance-title';
    title.textContent = 'Finances & Marketing';
    const headingRow = document.createElement('div');
    headingRow.className = 'cf-finance-heading';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'cf-btn';
    close.textContent = 'Close';
    close.addEventListener('click', () => this.dialog.close(), listenerOptions);
    headingRow.append(title, close);
    const description = document.createElement('p');
    description.id = 'cf-finance-desc';
    description.className = 'cf-dialog-desc';
    description.textContent =
      'Set the park entry fee, manage the bank loan, review monthly cash ' +
      'flow and launch timed marketing campaigns. Only one campaign can run ' +
      'at a time.';
    head.append(headingRow, description);

    // --- Admission --------------------------------------------------------------
    const admission = document.createElement('section');
    admission.className = 'cf-finance-section';
    admission.setAttribute('aria-labelledby', 'cf-finance-admission-title');
    const admissionTitle = document.createElement('h3');
    admissionTitle.id = 'cf-finance-admission-title';
    admissionTitle.textContent = 'Park entry fee';
    const feeRow = document.createElement('div');
    feeRow.className = 'cf-finance-fee-row';
    this.feeMinus = document.createElement('button');
    this.feeMinus.type = 'button';
    this.feeMinus.className = 'cf-btn cf-btn--step';
    this.feeMinus.dataset.action = 'entry-fee-decrease';
    this.feeMinus.setAttribute('aria-label', 'Decrease park entry fee by $1');
    this.feeMinus.textContent = '−$1';
    this.feeMinus.addEventListener(
      'click',
      () => this.handlers.onEntryFeeDelta(-1),
      listenerOptions,
    );
    this.feeValue = document.createElement('span');
    this.feeValue.className = 'cf-finance-fee-value';
    this.feeValue.id = 'cf-finance-fee-value';
    this.feeValue.textContent = '$0';
    this.feePlus = document.createElement('button');
    this.feePlus.type = 'button';
    this.feePlus.className = 'cf-btn cf-btn--step';
    this.feePlus.dataset.action = 'entry-fee-increase';
    this.feePlus.setAttribute('aria-label', 'Increase park entry fee by $1');
    this.feePlus.textContent = '+$1';
    this.feePlus.addEventListener(
      'click',
      () => this.handlers.onEntryFeeDelta(1),
      listenerOptions,
    );
    feeRow.append(this.feeMinus, this.feeValue, this.feePlus);
    this.feeNote = document.createElement('p');
    this.feeNote.className = 'cf-finance-note';
    this.feeNote.textContent =
      'Guests pay this once when they enter the park. Free play keeps it at $0.';
    admission.append(admissionTitle, feeRow, this.feeNote);

    // --- Bank loan ---------------------------------------------------------------
    const loan = document.createElement('section');
    loan.className = 'cf-finance-section';
    loan.setAttribute('aria-labelledby', 'cf-finance-loan-title');
    const loanTitle = document.createElement('h3');
    loanTitle.id = 'cf-finance-loan-title';
    loanTitle.textContent = 'Bank loan';
    this.loanPrincipal = document.createElement('p');
    this.loanPrincipal.className = 'cf-finance-loan-readout';
    this.loanPrincipal.textContent = 'Outstanding: $0';
    const loanRow = document.createElement('div');
    loanRow.className = 'cf-finance-loan-row';
    this.loanButtons = [];
    for (const amount of FINANCE_MODAL_LOAN_AMOUNTS) {
      const borrow = document.createElement('button');
      borrow.type = 'button';
      borrow.className = 'cf-btn';
      borrow.dataset.action = 'loan-borrow';
      borrow.dataset.amount = String(amount);
      borrow.textContent = `Borrow ${dollars(amount)}`;
      borrow.addEventListener(
        'click',
        () => this.handlers.onBorrowLoan(amount),
        listenerOptions,
      );
      const repay = document.createElement('button');
      repay.type = 'button';
      repay.className = 'cf-btn';
      repay.dataset.action = 'loan-repay';
      repay.dataset.amount = String(amount);
      repay.textContent = `Repay ${dollars(amount)}`;
      repay.addEventListener(
        'click',
        () => this.handlers.onRepayLoan(amount),
        listenerOptions,
      );
      loanRow.append(borrow, repay);
      this.loanButtons.push(
        { amount, kind: 'borrow', button: borrow },
        { amount, kind: 'repay', button: repay },
      );
    }
    const loanNote = document.createElement('p');
    loanNote.className = 'cf-finance-note';
    loanNote.textContent =
      'Borrowed principal is a cash credit, not income. Interest accrues on ' +
      'the outstanding principal every park month.';
    loan.append(loanTitle, this.loanPrincipal, loanRow, loanNote);

    // --- Monthly cash flow (SVG chart + semantic table alternative) ----------------
    const cashflow = document.createElement('section');
    cashflow.className = 'cf-finance-section';
    cashflow.setAttribute('aria-labelledby', 'cf-finance-cashflow-title');
    const cashflowTitle = document.createElement('h3');
    cashflowTitle.id = 'cf-finance-cashflow-title';
    cashflowTitle.textContent = 'Monthly cash flow';
    this.chartHost = document.createElement('div');
    this.chartHost.className = 'cf-finance-chart';
    this.cashflowTable = document.createElement('div');
    this.cashflowTable.className = 'visually-hidden';
    this.cashflowSummary = document.createElement('p');
    this.cashflowSummary.className = 'cf-finance-note';
    this.cashflowSummary.textContent = 'No months recorded yet.';
    cashflow.append(cashflowTitle, this.chartHost, this.cashflowTable, this.cashflowSummary);

    // --- Marketing campaigns ----------------------------------------------------------
    const marketing = document.createElement('fieldset');
    marketing.className = 'cf-finance-section cf-finance-campaigns';
    const marketingLegend = document.createElement('legend');
    marketingLegend.textContent = 'Marketing campaigns';
    this.campaignStatus = document.createElement('p');
    this.campaignStatus.className = 'cf-finance-campaign-status';
    this.campaignStatus.textContent = 'No campaign is running.';
    const cardRow = document.createElement('div');
    cardRow.className = 'cf-finance-campaign-row';
    this.campaignCards = [];
    for (const type of MARKETING_CAMPAIGN_TYPES) {
      const card = document.createElement('article');
      card.className = 'cf-finance-campaign-card';
      const nameRow = document.createElement('div');
      nameRow.className = 'cf-finance-campaign-name-row';
      const name = document.createElement('span');
      name.className = 'cf-finance-campaign-name';
      name.textContent = MARKETING_CAMPAIGN_LABELS[type];
      const cost = document.createElement('span');
      cost.className = 'cf-chip';
      cost.textContent = dollars(MARKETING_CAMPAIGN_COSTS[type]);
      const duration = document.createElement('span');
      duration.className = 'cf-chip';
      duration.textContent = `${MARKETING_CAMPAIGN_DURATIONS[type]}s`;
      nameRow.append(name, cost, duration);
      const effect = document.createElement('p');
      effect.className = 'cf-finance-campaign-effect';
      effect.textContent = campaignEffectText(type);
      const launch = document.createElement('button');
      launch.type = 'button';
      launch.className = 'cf-btn cf-btn--primary cf-finance-launch';
      launch.dataset.action = 'campaign-launch';
      launch.dataset.type = type;
      launch.textContent = 'Launch';
      launch.setAttribute(
        'aria-label',
        `Launch ${MARKETING_CAMPAIGN_LABELS[type]} for ${dollars(MARKETING_CAMPAIGN_COSTS[type])}`,
      );
      launch.addEventListener(
        'click',
        () => this.handlers.onLaunchCampaign(type),
        listenerOptions,
      );
      card.append(nameRow, effect, launch);
      cardRow.append(card);
      this.campaignCards.push({ type, launchButton: launch });
    }
    this.cancelButton = document.createElement('button');
    this.cancelButton.type = 'button';
    this.cancelButton.className = 'cf-btn cf-finance-cancel';
    this.cancelButton.dataset.action = 'campaign-cancel';
    this.cancelButton.textContent = 'Cancel campaign';
    this.cancelButton.title = 'End the active campaign immediately — no refund';
    this.cancelButton.hidden = true;
    this.cancelButton.addEventListener(
      'click',
      () => this.handlers.onCancelCampaign(),
      listenerOptions,
    );
    marketing.append(marketingLegend, this.campaignStatus, cardRow, this.cancelButton);

    // --- Footer ---------------------------------------------------------------------
    const foot = document.createElement('footer');
    foot.className = 'cf-dialog-foot';
    const done = document.createElement('button');
    done.type = 'button';
    done.className = 'cf-btn cf-btn--primary';
    done.dataset.action = 'finance-close';
    done.textContent = 'Done';
    done.title = 'Close the Finances & Marketing dialog';
    done.addEventListener('click', () => this.dialog.close(), listenerOptions);
    foot.append(done);

    this.dialog.append(head, admission, loan, cashflow, marketing, foot);
    document.body.append(this.dialog);

    // Any close path (Done, Escape, programmatic) reports closure so the app
    // can restore the simulation speed and keyboard shortcuts. The platform
    // returns focus to the opener automatically on close.
    this.dialog.addEventListener('close', () => this.handlers.onClosed(), {
      signal: this.abort.signal,
    });
  }

  /** True while the modal is open. */
  isOpen(): boolean {
    return this.dialog.open;
  }

  /**
   * Show the modal and focus the first enabled control (fee stepper, loan
   * buttons or Done). Focus returns to the opener natively on close.
   */
  open(): void {
    if (this.dialog.open) return;
    this.dialog.showModal();
    this.handlers.onOpened();
    const focusables = this.dialog.querySelectorAll<HTMLButtonElement>('button');
    for (const button of focusables) {
      if (!button.disabled && !button.hidden) {
        button.focus();
        return;
      }
    }
    this.dialog.focus();
  }

  /**
   * Refresh the dialog from the latest manager snapshot. Change-cached:
   * identical data performs no DOM work (safe to call every frame).
   */
  update(data: FinanceModalData): void {
    if (!this.dialog.open) return;
    const key = [
      data.cash,
      data.entryFee,
      data.loan.principal,
      data.loan.maxLoan,
      data.history.length,
      data.history.map((report) => JSON.stringify(splitReport(report))).join('|'),
      JSON.stringify(splitReport(data.currentMonth)),
      data.campaign === null ? 'none' : `${data.campaign.type}:${Math.ceil(data.campaign.remainingSeconds)}`,
      ...FINANCE_MODAL_LOAN_AMOUNTS.map((amount) =>
        `${data.canBorrowLoan(amount) ? 1 : 0}${data.canRepayLoan(amount) ? 1 : 0}`,
      ),
      ...MARKETING_CAMPAIGN_TYPES.map((type) => (data.canLaunchCampaign(type) ? 1 : 0)),
    ].join('~');
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.renderAdmission(data);
    this.renderLoan(data);
    this.renderCashflow(data);
    this.renderCampaigns(data);
  }

  /** Remove the dialog + listeners (teardown / hot reload). */
  dispose(): void {
    this.abort.abort();
    this.dialog.remove();
    this.lastKey = null;
  }

  // --- Section renderers ------------------------------------------------------------

  private renderAdmission(data: FinanceModalData): void {
    this.feeValue.textContent = dollars(data.entryFee);
    this.feeMinus.disabled = data.entryFee <= PARK_ENTRY_FEE_MIN;
    this.feePlus.disabled = data.entryFee >= PARK_ENTRY_FEE_MAX;
    const freeNow = data.campaign !== null && data.campaign.type === 'free_entry';
    this.feeNote.textContent = freeNow
      ? 'Free Entry Day is running — admission is free right now, even though the fee shows the price guests would pay afterwards.'
      : `Guests pay this once when they enter the park ($${PARK_ENTRY_FEE_MIN}–$${PARK_ENTRY_FEE_MAX}). Free play keeps it at $0.`;
  }

  private renderLoan(data: FinanceModalData): void {
    const { principal, maxLoan } = data.loan;
    this.loanPrincipal.textContent =
      `Outstanding: ${dollars(principal)} of ${dollars(maxLoan)} · ` +
      `${Math.round(data.loan.monthlyInterestRate * 100)}% interest per month`;
    for (const entry of this.loanButtons) {
      entry.button.disabled =
        entry.kind === 'borrow'
          ? !data.canBorrowLoan(entry.amount)
          : !data.canRepayLoan(entry.amount);
    }
  }

  private renderCashflow(data: FinanceModalData): void {
    const months: ReadonlyArray<{ label: string; report: MonthlyFinancialReport; current: boolean }> = [
      ...data.history.map((report, index) => ({
        label: `${data.history.length - index}m ago`,
        report,
        current: false,
      })),
      { label: 'Now', report: data.currentMonth, current: true },
    ];
    this.chartHost.replaceChildren(this.buildChartSvg(months));
    this.cashflowTable.replaceChildren(this.buildCashflowTable(months));

    const current = splitReport(data.currentMonth);
    const parts = [
      `This month: income ${dollars(current.income)}, expenses ${dollars(current.expenses)}, net ${signedDollars(data.currentMonth.netProfit)}.`,
    ];
    if (data.history.length > 0) {
      let best = data.history[0];
      for (const report of data.history) {
        if (report.netProfit > best.netProfit) best = report;
      }
      const age = data.history.length - data.history.indexOf(best);
      parts.push(
        `Best completed month: ${signedDollars(best.netProfit)} (${age} month${age === 1 ? '' : 's'} ago).`,
      );
    }
    this.cashflowSummary.textContent = parts.join(' ');
  }

  /**
   * Decorative SVG bar chart: paired income (green) / expenses (red) bars per
   * month with signed net-profit labels. Hidden from assistive technology —
   * `buildCashflowTable` provides the semantic alternative.
   */
  private buildChartSvg(
    months: ReadonlyArray<{ label: string; report: MonthlyFinancialReport; current: boolean }>,
  ): SVGSVGElement {
    const width = 320;
    const height = 128;
    const paddingTop = 10;
    const paddingBottom = 26;
    const plotHeight = height - paddingTop - paddingBottom;
    const groupWidth = width / Math.max(1, months.length);
    const barWidth = Math.max(3, groupWidth * 0.3);
    let maxValue = 1;
    for (const month of months) {
      const split = splitReport(month.report);
      maxValue = Math.max(maxValue, split.income, split.expenses);
    }

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.classList.add('cf-finance-chart-svg');

    // Baseline.
    const baseline = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    baseline.setAttribute('x1', '0');
    baseline.setAttribute('x2', String(width));
    baseline.setAttribute('y1', String(paddingTop + plotHeight));
    baseline.setAttribute('y2', String(paddingTop + plotHeight));
    baseline.setAttribute('class', 'cf-finance-chart-baseline');
    svg.append(baseline);

    months.forEach((month, index) => {
      const split = splitReport(month.report);
      const groupX = index * groupWidth;
      const centerX = groupX + groupWidth / 2;
      const incomeHeight = (split.income / maxValue) * plotHeight;
      const expenseHeight = (split.expenses / maxValue) * plotHeight;

      const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      if (month.current) group.setAttribute('opacity', '0.6');
      const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      title.textContent =
        `${month.label}: income ${dollars(split.income)}, expenses ${dollars(split.expenses)}, ` +
        `net ${signedDollars(month.report.netProfit)}`;
      group.append(title);

      const incomeBar = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      incomeBar.setAttribute('x', String(centerX - barWidth - 1));
      incomeBar.setAttribute('y', String(paddingTop + plotHeight - incomeHeight));
      incomeBar.setAttribute('width', String(barWidth));
      incomeBar.setAttribute('height', String(incomeHeight));
      incomeBar.setAttribute('class', 'cf-finance-bar cf-finance-bar--income');
      group.append(incomeBar);

      const expenseBar = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      expenseBar.setAttribute('x', String(centerX + 1));
      expenseBar.setAttribute('y', String(paddingTop + plotHeight - expenseHeight));
      expenseBar.setAttribute('width', String(barWidth));
      expenseBar.setAttribute('height', String(expenseHeight));
      expenseBar.setAttribute('class', 'cf-finance-bar cf-finance-bar--expense');
      group.append(expenseBar);

      const netLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      netLabel.setAttribute('x', String(centerX));
      netLabel.setAttribute('y', String(paddingTop + plotHeight + 9));
      netLabel.setAttribute('text-anchor', 'middle');
      netLabel.setAttribute('class', 'cf-finance-chart-net');
      netLabel.textContent = shortSigned(month.report.netProfit);
      group.append(netLabel);

      const monthLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      monthLabel.setAttribute('x', String(centerX));
      monthLabel.setAttribute('y', String(paddingTop + plotHeight + 19));
      monthLabel.setAttribute('text-anchor', 'middle');
      monthLabel.setAttribute('class', 'cf-finance-chart-month');
      monthLabel.textContent = month.label;
      group.append(monthLabel);

      svg.append(group);
    });
    return svg;
  }

  /**
   * Semantic data alternative for the chart: a real `<table>` (kept in the DOM
   * but visually hidden) listing every income/expense bucket per month,
   * oldest → newest, plus the in-progress month.
   */
  private buildCashflowTable(
    months: ReadonlyArray<{ label: string; report: MonthlyFinancialReport; current: boolean }>,
  ): HTMLTableElement {
    const table = document.createElement('table');
    table.className = 'cf-finance-table';
    const caption = document.createElement('caption');
    caption.textContent =
      'Monthly cash flow in whole dollars — completed months oldest first, then the month in progress.';
    table.append(caption);

    const head = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const column of [
      'Month',
      'Ride income',
      'Shop income',
      'Admission',
      'Staff wages',
      'Loan interest',
      'Research',
      'Marketing',
      'Net profit',
    ]) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = column;
      headRow.append(th);
    }
    head.append(headRow);
    table.append(head);

    const body = document.createElement('tbody');
    for (const month of months) {
      const row = document.createElement('tr');
      const th = document.createElement('th');
      th.scope = 'row';
      th.textContent = month.current ? 'This month (in progress)' : month.label;
      row.append(th);
      for (const value of [
        month.report.rideIncome,
        month.report.shopIncome,
        month.report.admissionIncome,
        month.report.staffWages,
        month.report.loanInterest,
        month.report.researchCost,
        month.report.marketingCost,
      ]) {
        const td = document.createElement('td');
        td.textContent = dollars(value);
        row.append(td);
      }
      const net = document.createElement('td');
      net.textContent = signedDollars(month.report.netProfit);
      row.append(net);
      body.append(row);
    }
    table.append(body);
    return table;
  }

  private renderCampaigns(data: FinanceModalData): void {
    const campaign = data.campaign;
    if (campaign === null) {
      this.campaignStatus.textContent = 'No campaign is running.';
      this.cancelButton.hidden = true;
    } else {
      this.campaignStatus.textContent =
        `${MARKETING_CAMPAIGN_LABELS[campaign.type]} is running — ` +
        `${Math.max(0, Math.ceil(campaign.remainingSeconds))}s of ` +
        `${campaign.durationSeconds}s remaining.`;
      this.cancelButton.hidden = false;
    }
    for (const card of this.campaignCards) {
      card.launchButton.disabled = campaign !== null || !data.canLaunchCampaign(card.type);
    }
  }
}