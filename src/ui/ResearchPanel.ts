/**
 * CoasterForge — Research & development panel (Lane 3, T7.3, M7 research).
 *
 * A non-modal frosted-glass disclosure panel opened by the top-bar
 * `#research-toggle` button (HudOverlay, `aria-controls="research-drawer"` +
 * `aria-expanded`). It renders the read-only `ResearchView` handed over by
 * main.ts each frame:
 *
 *   • funding controls — one native labelled button per closed
 *     `ResearchFundingLevel` (None / Low / Medium / High) with the monthly
 *     charge (`RESEARCH_FUNDING_MONTHLY_COST`) and points-per-month
 *     (`RESEARCH_POINTS_PER_MONTH`) chips; `aria-pressed` marks the active
 *     level. In effective free mode (`freeUnlocks || !researchEnabled`) the
 *     buttons are disabled with an explanatory title — the contract rejects
 *     funding changes there anyway;
 *   • focus controls — one button per `ResearchCategory` (Flat rides /
 *     Track specials); banked points carry across a switch, so the panel
 *     shows `points banked` and the next unlock's cost live;
 *   • project list — every `RESEARCH_ITEMS` entry per category with its
 *     unlock state (✓ unlocked / next / locked) and point cost;
 *   • ledger chips (months elapsed, total funds spent, total points earned).
 *
 * The panel is pure presentation: it owns no simulation truth, routes
 * funding / focus / close intents through `handlers` (main.ts owns the
 * ResearchManager and announces discrete outcomes through the shared polite
 * live region), and never writes to a live region itself. Per-frame
 * `update()` only touches DOM when a displayed value changed.
 *
 * Accessibility (Modern Web Guidance):
 *   • native disclosure pattern — the toggle lives in the top bar; this
 *     panel is a labelled `region` (`aria-labelledby`) toggled with `hidden`;
 *   • native `<button type="button">` controls with `aria-pressed`, ≥44px
 *     hit targets and shared `:focus-visible` outlines (style.css);
 *   • Escape pressed inside the panel closes it (stopPropagation keeps the
 *     global Esc chain from also clearing unrelated selections);
 *   • no focus trap / `aria-modal` — the simulation and diorama stay live.
 */

import {
  RESEARCH_CATEGORIES,
  RESEARCH_FUNDING_LABELS,
  RESEARCH_FUNDING_LEVELS,
  RESEARCH_FUNDING_MONTHLY_COST,
  RESEARCH_ITEMS,
  RESEARCH_POINTS_PER_MONTH,
  RESEARCH_TOTAL_ITEMS,
} from '../core/types';
import type {
  ResearchCategory,
  ResearchFundingLevel,
  ResearchView,
} from '../core/types';

/** Visible names for the closed research-category union. */
export const RESEARCH_CATEGORY_LABELS: Readonly<Record<ResearchCategory, string>> = {
  flat_rides: 'Flat rides',
  track_specials: 'Track specials',
};

/** DOM mount point declared in index.html. */
export interface ResearchPanelMount {
  /** Wrapper element (`#research-root`) that receives the drawer panel. */
  root: HTMLElement;
}

/** User-intent callbacks routed back to the app (main.ts owns ResearchManager). */
export interface ResearchPanelHandlers {
  /** Funding level request (main.ts calls ResearchManager.setFunding). */
  onFundingSelected(level: ResearchFundingLevel): void;
  /** Focus category request (main.ts calls ResearchManager.setActiveCategory). */
  onCategorySelected(category: ResearchCategory): void;
  /** Close request (Close button or Escape inside the panel). */
  onCloseRequested(): void;
}

/**
 * The R&D drawer. Pure presentation over a read-only `ResearchView`; never
 * mutates research state directly.
 */
export class ResearchPanel {
  private readonly handlers: ResearchPanelHandlers;
  private readonly abort = new AbortController();
  private readonly mount: ResearchPanelMount;

  private readonly drawer: HTMLElement;
  private readonly closeButton: HTMLButtonElement;
  private readonly summaryValue: HTMLElement;
  private readonly fundingNote: HTMLElement;
  private readonly fundingButtons: Map<ResearchFundingLevel, HTMLButtonElement>;
  private readonly categoryButtons: Map<ResearchCategory, HTMLButtonElement>;
  private readonly focusValue: HTMLElement;
  private readonly itemsValue: HTMLElement;
  private readonly statsChips: HTMLElement;

  /** Cached rendered-value keys (change-cached DOM writes). */
  private lastSummaryKey: string | null = null;
  private lastFundingKey: string | null = null;
  private lastCategoryKey: string | null = null;
  private lastFocusKey: string | null = null;
  private lastItemsKey: string | null = null;
  private lastStatsKey: string | null = null;
  private open = false;

  constructor(mount: ResearchPanelMount, handlers: ResearchPanelHandlers) {
    this.mount = mount;
    this.handlers = handlers;
    const listenerOptions = { signal: this.abort.signal };

    this.drawer = document.createElement('section');
    this.drawer.id = 'research-drawer';
    this.drawer.className = 'hud-bar staff-drawer research-drawer';
    this.drawer.setAttribute('aria-labelledby', 'research-drawer-title');
    this.drawer.hidden = true;

    // --- Head: title + close ------------------------------------------------
    const head = document.createElement('header');
    head.className = 'staff-drawer-head';
    const title = document.createElement('h2');
    title.id = 'research-drawer-title';
    title.textContent = 'Research & development';
    this.closeButton = document.createElement('button');
    this.closeButton.type = 'button';
    this.closeButton.dataset.action = 'research-close';
    this.closeButton.title = 'Close the research panel (Esc)';
    this.closeButton.textContent = 'Close';
    this.closeButton.addEventListener(
      'click',
      () => this.handlers.onCloseRequested(),
      listenerOptions,
    );
    head.append(title, this.closeButton);

    // --- Summary line ---------------------------------------------------------
    this.summaryValue = document.createElement('p');
    this.summaryValue.className = 'staff-summary';
    this.summaryValue.dataset.hud = 'research-summary';
    this.summaryValue.textContent =
      'Points banked 0 · 0 of 7 unlocked · 0 months elapsed';

    // --- Funding controls -------------------------------------------------------
    const funding = document.createElement('section');
    funding.className = 'research-funding';
    funding.setAttribute('role', 'group');
    funding.setAttribute('aria-label', 'Monthly R&D funding');
    const fundingTitle = document.createElement('h3');
    fundingTitle.textContent = 'Funding';
    const fundingRow = document.createElement('div');
    fundingRow.className = 'research-row';
    this.fundingButtons = new Map();
    for (const level of RESEARCH_FUNDING_LEVELS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.action = `research-funding-${level}`;
      button.setAttribute('aria-pressed', 'false');
      const cost = RESEARCH_FUNDING_MONTHLY_COST[level];
      const points = RESEARCH_POINTS_PER_MONTH[level];
      const label = RESEARCH_FUNDING_LABELS[level];
      button.title =
        level === 'none'
          ? 'Stop R&D funding — no monthly charge, no research points'
          : `Fund R&D at ${label} — $${cost} per month, ${points} research points per month`;
      button.innerHTML =
        label +
        (cost > 0 ? `<span class="hud-cost">$${cost}/mo</span>` : '') +
        (points > 0 ? `<span class="hud-cost">${points} pts/mo</span>` : '');
      button.addEventListener(
        'click',
        () => this.handlers.onFundingSelected(level),
        listenerOptions,
      );
      fundingRow.append(button);
      this.fundingButtons.set(level, button);
    }
    this.fundingNote = document.createElement('p');
    this.fundingNote.className = 'research-note';
    this.fundingNote.dataset.hud = 'research-funding-note';
    this.fundingNote.hidden = true;
    funding.append(fundingTitle, fundingRow, this.fundingNote);

    // --- Focus controls ----------------------------------------------------------
    const focus = document.createElement('section');
    focus.className = 'research-focus';
    focus.setAttribute('role', 'group');
    focus.setAttribute('aria-label', 'Research focus');
    const focusTitle = document.createElement('h3');
    focusTitle.textContent = 'Focus';
    const focusRow = document.createElement('div');
    focusRow.className = 'research-row';
    this.categoryButtons = new Map();
    for (const category of RESEARCH_CATEGORIES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.action = `research-category-${category}`;
      button.setAttribute('aria-pressed', 'false');
      button.title = `Spend banked research points on ${RESEARCH_CATEGORY_LABELS[category].toLowerCase()} projects`;
      button.textContent = RESEARCH_CATEGORY_LABELS[category];
      button.addEventListener(
        'click',
        () => this.handlers.onCategorySelected(category),
        listenerOptions,
      );
      focusRow.append(button);
      this.categoryButtons.set(category, button);
    }
    this.focusValue = document.createElement('p');
    this.focusValue.className = 'research-note';
    this.focusValue.dataset.hud = 'research-next';
    this.focusValue.textContent = 'All projects unlocked.';
    focus.append(focusTitle, focusRow, this.focusValue);

    // --- Project list ---------------------------------------------------------------
    const items = document.createElement('section');
    items.className = 'research-items';
    const itemsTitle = document.createElement('h3');
    itemsTitle.textContent = 'Projects';
    this.itemsValue = document.createElement('div');
    this.itemsValue.className = 'research-item-list';
    this.itemsValue.dataset.hud = 'research-items';
    items.append(itemsTitle, this.itemsValue);

    // --- Ledger chips ---------------------------------------------------------------
    const stats = document.createElement('section');
    stats.className = 'research-stats';
    const statsTitle = document.createElement('h3');
    statsTitle.textContent = 'Ledger';
    this.statsChips = document.createElement('div');
    this.statsChips.className = 'staff-chips';
    this.statsChips.dataset.hud = 'research-stats';
    stats.append(statsTitle, this.statsChips);

    this.drawer.append(head, this.summaryValue, funding, focus, items, stats);
    this.mount.root.replaceChildren(this.drawer);

    // Escape inside the panel closes it; stopPropagation keeps the global Esc
    // chain (booth → coaster → flat selection) from double-firing.
    this.drawer.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          this.handlers.onCloseRequested();
        }
      },
      listenerOptions,
    );
  }

  // --- Public API -----------------------------------------------------------

  /** True while the drawer is open. */
  isOpen(): boolean {
    return this.open;
  }

  /** Show/hide the drawer (the top-bar toggle owns `aria-expanded`). */
  setOpen(open: boolean): void {
    if (this.open === open) return;
    this.open = open;
    this.drawer.hidden = !open;
  }

  /** True while focus is inside the drawer (focus-rescue check for main.ts). */
  drawerContainsFocus(): boolean {
    return this.drawer.contains(document.activeElement);
  }

  /**
   * Refresh the drawer from the live research view. Called once per
   * animation frame; DOM is only touched when a displayed value changed and
   * no live-region writes happen here (announcements are main.ts's job).
   */
  update(view: ResearchView): void {
    if (!this.open) return; // hidden panels cost nothing steady-state

    const state = view.state;
    // Effective free mode: every item unlocked, funding changes rejected.
    const free = state.freeUnlocks || !state.researchEnabled;

    // --- Summary line ---------------------------------------------------------
    const summaryKey = [
      free ? 'free' : 'paid',
      state.points,
      view.unlockedCount,
      state.monthsElapsed,
    ].join('|');
    if (summaryKey !== this.lastSummaryKey) {
      this.lastSummaryKey = summaryKey;
      this.summaryValue.textContent = free
        ? 'All rides and track specials are unlocked in this scenario — R&D funding is optional.'
        : `Points banked ${state.points} · ${view.unlockedCount} of ${RESEARCH_TOTAL_ITEMS} unlocked · ${state.monthsElapsed} ${state.monthsElapsed === 1 ? 'month' : 'months'} elapsed`;
    }

    // --- Funding buttons (aria-pressed + free-mode disabling) -------------------
    const fundingKey = [state.funding, free ? 'free' : 'paid'].join('|');
    if (fundingKey !== this.lastFundingKey) {
      this.lastFundingKey = fundingKey;
      for (const [level, button] of this.fundingButtons) {
        button.setAttribute('aria-pressed', String(!free && state.funding === level));
        button.disabled = free;
        button.title = free
          ? 'R&D is fully unlocked in this scenario — funding is not charged.'
          : level === 'none'
            ? 'Stop R&D funding — no monthly charge, no research points'
            : `Fund R&D at ${RESEARCH_FUNDING_LABELS[level]} — $${RESEARCH_FUNDING_MONTHLY_COST[level]} per month, ${RESEARCH_POINTS_PER_MONTH[level]} research points per month`;
      }
      this.fundingNote.hidden = !free;
      if (free) {
        this.fundingNote.textContent =
          'This scenario unlocks every project from the start, so no funding is billed.';
      }
    }

    // --- Focus category buttons ---------------------------------------------------
    const categoryKey = [state.activeCategory ?? 'none', free ? 'free' : 'paid'].join('|');
    if (categoryKey !== this.lastCategoryKey) {
      this.lastCategoryKey = categoryKey;
      for (const [category, button] of this.categoryButtons) {
        button.setAttribute(
          'aria-pressed',
          String(!free && state.activeCategory === category),
        );
        button.disabled = free;
        button.title = free
          ? 'Every project is already unlocked in this scenario.'
          : `Spend banked research points on ${RESEARCH_CATEGORY_LABELS[category].toLowerCase()} projects`;
      }
    }

    // --- Next-unlock line -----------------------------------------------------------
    const nextCost = free ? null : view.getNextUnlockCost();
    const focusKey = [
      free ? 'free' : 'paid',
      state.activeCategory ?? 'none',
      state.points,
      nextCost ?? 'none',
      view.allUnlocked ? 'all' : 'some',
    ].join('|');
    if (focusKey !== this.lastFocusKey) {
      this.lastFocusKey = focusKey;
      if (free || view.allUnlocked) {
        this.focusValue.textContent = 'All projects unlocked.';
      } else if (nextCost === null || state.activeCategory === null) {
        this.focusValue.textContent = 'All projects in every category are unlocked.';
      } else {
        const nextItem = nextItemInCategory(
          state.activeCategory,
          state.unlockedFlatRides.length,
          state.unlockedTrackSpecials.length,
        );
        this.focusValue.textContent =
          `Next in ${RESEARCH_CATEGORY_LABELS[state.activeCategory]}: ` +
          `${nextItem?.label ?? 'the next project'} — ${nextCost} pts ` +
          `(${state.points} banked${state.points >= nextCost ? ', unlock imminent' : ''}).`;
      }
    }

    // --- Project list ------------------------------------------------------------------
    const itemsKey = [
      free ? 'free' : 'paid',
      state.activeCategory ?? 'none',
      state.points,
      state.unlockedFlatRides.join(','),
      state.unlockedTrackSpecials.join(','),
      state.completedCategories.join(','),
    ].join('|');
    if (itemsKey !== this.lastItemsKey) {
      this.lastItemsKey = itemsKey;
      this.itemsValue.replaceChildren(
        ...RESEARCH_CATEGORIES.map((category) =>
          this.buildCategoryBlock(category, state, free, state.activeCategory),
        ),
      );
    }

    // --- Ledger chips ---------------------------------------------------------------------
    const statsKey = [
      state.monthsElapsed,
      state.totalFundsSpent,
      state.totalPointsEarned,
    ].join('|');
    if (statsKey !== this.lastStatsKey) {
      this.lastStatsKey = statsKey;
      this.statsChips.replaceChildren(
        this.makeChip(`Months elapsed ${state.monthsElapsed}`),
        this.makeChip(
          `Funds spent $${state.totalFundsSpent.toLocaleString('en-US')}`,
        ),
        this.makeChip(`Points earned ${state.totalPointsEarned}`),
      );
    }
  }

  /** Remove all listeners and built DOM (used on teardown / hot reload). */
  dispose(): void {
    this.abort.abort();
    this.mount.root.replaceChildren();
  }

  // --- Construction helpers ------------------------------------------------------

  private buildCategoryBlock(
    category: ResearchCategory,
    state: ResearchView['state'],
    free: boolean,
    activeCategory: ResearchCategory | null,
  ): HTMLElement {
    const block = document.createElement('div');
    block.className = 'research-item-category';
    block.dataset.category = category;

    const items = RESEARCH_ITEMS[category];
    const unlockedSet = new Set<string>(
      category === 'flat_rides'
        ? state.unlockedFlatRides
        : state.unlockedTrackSpecials,
    );
    const completed = state.completedCategories.includes(category);
    const header = document.createElement('p');
    header.className = 'research-item-head';
    header.textContent =
      `${RESEARCH_CATEGORY_LABELS[category]} — ${unlockedSet.size}/${items.length} unlocked` +
      (completed ? ' · complete' : activeCategory === category ? ' · active focus' : '');
    block.append(header);

    // The "next" item is the first locked one while this category is the
    // active focus (points only ever accrue toward the active category).
    let nextMarked = false;
    for (const item of items) {
      const row = document.createElement('p');
      row.className = 'research-item';
      const unlocked = free || unlockedSet.has(item.id);
      if (!unlocked && activeCategory === category && !nextMarked) {
        nextMarked = true;
        row.dataset.state = 'next';
        row.textContent = `${item.label} — next, ${item.cost} pts`;
      } else if (unlocked) {
        row.dataset.state = 'unlocked';
        row.textContent = `${item.label} — ✓ unlocked`;
      } else {
        row.dataset.state = 'locked';
        row.textContent = `${item.label} — locked, ${item.cost} pts`;
      }
      block.append(row);
    }
    return block;
  }

  private makeChip(text: string): HTMLElement {
    const chip = document.createElement('span');
    chip.className = 'hud-coaster-chip';
    chip.textContent = text;
    return chip;
  }
}

/**
 * First not-yet-unlocked item in a category (canonical `RESEARCH_ITEMS`
 * order). `unlockedCount` is the length of the category's unlocked prefix —
 * the contract guarantees unlocks form canonical-order prefixes.
 */
function nextItemInCategory(
  category: ResearchCategory,
  flatUnlockedCount: number,
  specialUnlockedCount: number,
): { label: string } | null {
  const items = RESEARCH_ITEMS[category];
  const index =
    category === 'flat_rides' ? flatUnlockedCount : specialUnlockedCount;
  return index < items.length ? items[index] : null;
}