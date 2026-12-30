/**
 * CoasterForge — Staff & Guest Thoughts drawer (Lane 3, T6.3).
 *
 * A non-modal frosted-glass disclosure panel opened by the top-bar
 * `#staff-toggle` button (HudOverlay, `aria-controls="staff-drawer"` +
 * `aria-expanded`). It renders the read-only `ParkManagementView` handed over
 * by main.ts each frame:
 *
 *   • hire controls — one native labelled button per closed `StaffType`
 *     (handyman $50/mo, mechanic $80/mo; hiring itself is free, wages are
 *     charged monthly by `StaffManager`), disabled at `STAFF_MAX_COUNT`;
 *   • staff roster — one stable row per employed staff member keyed by staff
 *     id (id, kind, live behavioural state, monthly wage) with a Fire button;
 *     rows are only added/removed when the id set changes and per-row state
 *     text is change-cached, so a focused Fire button survives roster updates
 *     (focus is rescued to the Close button if its own row disappears);
 *   • aggregate stats chips (wages paid, litter cleaned, breakdowns, repairs);
 *   • recent guest thoughts — the newest-first top `GUEST_THOUGHT_TOP` entries
 *     from the bounded thought log with sentiment colouring and source meta;
 *   • a one-line summary (park rating · staff count · litter · thoughts).
 *
 * The panel is pure presentation: it owns no simulation truth, routes hire /
 * fire / close intents through `handlers` (main.ts owns the StaffManager and
 * announces discrete outcomes through the shared polite live region), and
 * never writes to a live region itself. Per-frame `update()` only touches DOM
 * when a displayed value changed.
 *
 * Accessibility (Modern Web Guidance):
 *   • native disclosure pattern — the toggle lives in the top bar; this panel
 *     is a labelled `region` (`aria-labelledby`) toggled with `hidden`;
 *   • native `<button type="button">` controls, ≥44px hit targets and shared
 *     `:focus-visible` outlines (style.css);
 *   • Escape pressed inside the panel closes it (stopPropagation keeps the
 *     global Esc chain from also clearing unrelated selections);
 *   • no focus trap / `aria-modal` — the simulation and diorama stay live.
 */

import {
  GUEST_THOUGHT_TOP_DEFAULT,
  STAFF_MAX_COUNT,
  STAFF_TYPES,
  STAFF_WAGES,
} from '../core/types';
import type {
  GuestThought,
  GuestThoughtSource,
  ParkManagementView,
  StaffEntity,
  StaffState,
  StaffType,
} from '../core/types';

/** How many recent guest thoughts the drawer lists (newest first). */
const GUEST_THOUGHT_TOP = Math.max(GUEST_THOUGHT_TOP_DEFAULT, 8);

/** Visible names for the closed staff-kind union. */
export const STAFF_TYPE_LABELS: Readonly<Record<StaffType, string>> = {
  handyman: 'Handyman',
  mechanic: 'Mechanic',
};

/** Visible behavioural-state names (contract `StaffState` union). */
const STAFF_STATE_LABELS: Readonly<Record<StaffState, string>> = {
  idle: 'Idle',
  patrolling: 'Patrolling',
  'to-litter': 'Heading to litter',
  cleaning: 'Sweeping litter',
  'to-repair': 'Heading to repair',
  repairing: 'Repairing ride',
};

/** Visible names for the closed guest-thought source union. */
const THOUGHT_SOURCE_LABELS: Readonly<Record<GuestThoughtSource, string>> = {
  ride: 'ride',
  stall: 'stall',
  queue: 'queue',
  nausea: 'nausea',
  litter: 'litter',
  leaving: 'leaving',
};

/** DOM mount point declared in index.html. */
export interface StaffPanelMount {
  /** Wrapper element (`#staff-root`) that receives the drawer panel. */
  root: HTMLElement;
}

/** User-intent callbacks routed back to the app (main.ts owns StaffManager). */
export interface StaffPanelHandlers {
  /** Hire request for a closed staff kind (main.ts calls StaffManager.hireStaff). */
  onHireRequested(type: StaffType): void;
  /** Fire request for one employed staff id. */
  onFireRequested(id: number): void;
  /** Close request (Close button or Escape inside the panel). */
  onCloseRequested(): void;
}

/** One stable roster row: keyed by staff id so focus survives updates. */
interface StaffRow {
  readonly root: HTMLLIElement;
  readonly stateValue: HTMLElement;
  readonly fireButton: HTMLButtonElement;
  /** Cached rendered state text (change-cached DOM writes). */
  lastStateText: string;
}

/**
 * The Staff & Guest Thoughts drawer. Pure presentation over a read-only
 * `ParkManagementView`; never mutates staff/guest state directly.
 */
export class StaffPanel {
  private readonly handlers: StaffPanelHandlers;
  private readonly abort = new AbortController();
  private readonly mount: StaffPanelMount;

  private readonly drawer: HTMLElement;
  private readonly closeButton: HTMLButtonElement;
  private readonly summaryValue: HTMLElement;
  private readonly hireButtons: Map<StaffType, HTMLButtonElement>;
  private readonly rosterEmpty: HTMLElement;
  private readonly rosterList: HTMLUListElement;
  private readonly statsChips: HTMLElement;
  private readonly thoughtsEmpty: HTMLElement;
  private readonly thoughtsList: HTMLOListElement;

  /** Stable roster rows keyed by staff id. */
  private readonly rows = new Map<number, StaffRow>();
  /** Base (non-full) hire-button titles, restored when the roster has room. */
  private readonly hireBaseTitles: Map<StaffType, string>;
  /** Cached rendered-value keys (change-cached DOM writes). */
  private lastSummaryKey: string | null = null;
  private lastHireKey: string | null = null;
  private lastRosterEmpty: boolean | null = null;
  private lastStatsKey: string | null = null;
  private lastThoughtsKey: string | null = null;
  private open = false;

  constructor(mount: StaffPanelMount, handlers: StaffPanelHandlers) {
    this.mount = mount;
    this.handlers = handlers;
    const listenerOptions = { signal: this.abort.signal };

    this.drawer = document.createElement('section');
    this.drawer.id = 'staff-drawer';
    this.drawer.className = 'hud-bar staff-drawer';
    this.drawer.setAttribute('aria-labelledby', 'staff-drawer-title');
    this.drawer.hidden = true;

    // --- Head: title + close ------------------------------------------------
    const head = document.createElement('header');
    head.className = 'staff-drawer-head';
    const title = document.createElement('h2');
    title.id = 'staff-drawer-title';
    title.textContent = 'Staff & guest thoughts';
    this.closeButton = document.createElement('button');
    this.closeButton.type = 'button';
    this.closeButton.dataset.action = 'staff-close';
    this.closeButton.title = 'Close the staff & guest thoughts panel (Esc)';
    this.closeButton.textContent = 'Close';
    this.closeButton.addEventListener(
      'click',
      () => this.handlers.onCloseRequested(),
      listenerOptions,
    );
    head.append(title, this.closeButton);

    // --- Summary line (rating · staff · litter · thoughts) -------------------
    this.summaryValue = document.createElement('p');
    this.summaryValue.className = 'staff-summary';
    this.summaryValue.dataset.hud = 'staff-summary';
    this.summaryValue.textContent =
      'Rating — · Staff 0 · Litter 0 · Thoughts 0';

    // --- Hire controls -------------------------------------------------------
    const hire = document.createElement('div');
    hire.className = 'staff-hire';
    hire.setAttribute('role', 'group');
    hire.setAttribute('aria-label', 'Hire staff');
    this.hireButtons = new Map();
    this.hireBaseTitles = new Map();
    for (const type of STAFF_TYPES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.action = `hire-${type}`;
      const baseTitle =
        `Hire a ${STAFF_TYPE_LABELS[type]} — $${STAFF_WAGES[type]} per month wage, ` +
        'charged monthly; hiring is free.';
      button.title = baseTitle;
      this.hireBaseTitles.set(type, baseTitle);
      button.setAttribute(
        'aria-label',
        `Hire ${STAFF_TYPE_LABELS[type].toLowerCase()} — $${STAFF_WAGES[type]} per month`,
      );
      button.innerHTML =
        `Hire ${STAFF_TYPE_LABELS[type].toLowerCase()}` +
        `<span class="hud-cost">$${STAFF_WAGES[type]}/mo</span>`;
      button.addEventListener(
        'click',
        () => this.handlers.onHireRequested(type),
        listenerOptions,
      );
      hire.append(button);
      this.hireButtons.set(type, button);
    }

    // --- Roster --------------------------------------------------------------
    const roster = document.createElement('section');
    roster.className = 'staff-roster';
    const rosterTitle = document.createElement('h3');
    rosterTitle.textContent = `Staff roster (max ${STAFF_MAX_COUNT})`;
    this.rosterEmpty = document.createElement('p');
    this.rosterEmpty.className = 'staff-empty';
    this.rosterEmpty.textContent =
      'No staff employed yet — hire a handyman to patrol for litter, or a ' +
      'mechanic to dispatch to broken rides.';
    this.rosterList = document.createElement('ul');
    this.rosterList.className = 'staff-list';
    roster.append(rosterTitle, this.rosterEmpty, this.rosterList);

    // --- Aggregate stats chips --------------------------------------------------
    const stats = document.createElement('section');
    stats.className = 'staff-stats';
    const statsTitle = document.createElement('h3');
    statsTitle.textContent = 'Staff stats';
    this.statsChips = document.createElement('div');
    this.statsChips.className = 'staff-chips';
    stats.append(statsTitle, this.statsChips);

    // --- Recent guest thoughts ---------------------------------------------------
    const thoughts = document.createElement('section');
    thoughts.className = 'staff-thoughts-section';
    const thoughtsTitle = document.createElement('h3');
    thoughtsTitle.textContent = 'Recent guest thoughts (newest first)';
    this.thoughtsEmpty = document.createElement('p');
    this.thoughtsEmpty.className = 'staff-empty';
    this.thoughtsEmpty.textContent = 'No guest thoughts yet.';
    this.thoughtsList = document.createElement('ol');
    this.thoughtsList.className = 'staff-thoughts';
    thoughts.append(thoughtsTitle, this.thoughtsEmpty, this.thoughtsList);

    this.drawer.append(head, this.summaryValue, hire, roster, stats, thoughts);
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
   * Refresh the drawer from the live park-management view. Called once per
   * animation frame; DOM is only touched when a displayed value changed and
   * no live-region writes happen here (announcements are main.ts's job).
   */
  update(view: ParkManagementView): void {
    if (!this.open) return; // hidden panels cost nothing steady-state

    // --- Summary line ----------------------------------------------------------
    const staffCount = view.staffCount;
    const summaryKey = [
      view.parkRating,
      staffCount,
      view.litterCount,
      view.thoughtCount,
    ].join('|');
    if (summaryKey !== this.lastSummaryKey) {
      this.lastSummaryKey = summaryKey;
      this.summaryValue.textContent =
        `Rating ${view.parkRating} · Staff ${staffCount}/${STAFF_MAX_COUNT} · ` +
        `Litter ${view.litterCount} · Thoughts ${view.thoughtCount}`;
    }

    // --- Hire availability (roster cap) ------------------------------------------
    const hireKey = staffCount >= STAFF_MAX_COUNT ? 'full' : 'ok';
    if (hireKey !== this.lastHireKey) {
      this.lastHireKey = hireKey;
      for (const [type, button] of this.hireButtons) {
        button.disabled = staffCount >= STAFF_MAX_COUNT;
        button.title =
          staffCount >= STAFF_MAX_COUNT
            ? `The roster is full (max ${STAFF_MAX_COUNT} staff). Fire someone first.`
            : this.hireBaseTitles.get(type) ?? '';
      }
    }

    // --- Roster (stable rows keyed by staff id) -----------------------------------
    const staff = view.getStaff();
    const seen = new Set<number>();
    for (const member of staff) {
      seen.add(member.id);
      let row = this.rows.get(member.id);
      if (row === undefined) {
        row = this.buildRow(member);
        this.rows.set(member.id, row);
        this.rosterList.append(row.root);
      }
      const stateText = staffStateText(member);
      if (stateText !== row.lastStateText) {
        row.lastStateText = stateText;
        row.stateValue.textContent = stateText;
      }
    }
    for (const [id, row] of this.rows) {
      if (seen.has(id)) continue;
      // Focus rescue: never drop focus into nothing when the fired/removed
      // member's row disappears while its Fire button (or the row) is focused.
      if (row.root.contains(document.activeElement)) {
        this.closeButton.focus({ preventScroll: true });
      }
      row.root.remove();
      this.rows.delete(id);
    }
    const rosterEmpty = staff.length === 0;
    if (this.lastRosterEmpty !== rosterEmpty) {
      this.lastRosterEmpty = rosterEmpty;
      this.rosterEmpty.hidden = !rosterEmpty;
      this.rosterList.hidden = rosterEmpty;
    }

    // --- Aggregate stats chips ------------------------------------------------------
    const s = view.stats;
    const statsKey = [
      s.hired,
      s.fired,
      s.wagesPaid,
      s.litterCleaned,
      s.breakdownsTriggered,
      s.repairsCompleted,
      s.autoRecoveries,
    ].join('|');
    if (statsKey !== this.lastStatsKey) {
      this.lastStatsKey = statsKey;
      this.statsChips.replaceChildren(
        this.makeChip(`Wages paid $${s.wagesPaid.toLocaleString('en-US')}`),
        this.makeChip(`Litter cleaned ${s.litterCleaned}`),
        this.makeChip(`Breakdowns ${s.breakdownsTriggered}`),
        this.makeChip(`Repairs ${s.repairsCompleted}`),
        this.makeChip(`Auto-recoveries ${s.autoRecoveries}`),
      );
    }

    // --- Recent guest thoughts (newest first) -----------------------------------------
    const thoughts = view.getTopGuestThoughts(GUEST_THOUGHT_TOP);
    const thoughtsKey = thoughts
      .map((thought) => `${thought.id}:${thought.text}`)
      .join('|');
    if (thoughtsKey !== this.lastThoughtsKey) {
      this.lastThoughtsKey = thoughtsKey;
      this.thoughtsEmpty.hidden = thoughts.length > 0;
      this.thoughtsList.hidden = thoughts.length === 0;
      this.thoughtsList.replaceChildren(
        ...thoughts.map((thought) => this.buildThought(thought)),
      );
    }
  }

  /** Remove all listeners and built DOM (used on teardown / hot reload). */
  dispose(): void {
    this.abort.abort();
    this.mount.root.replaceChildren();
  }

  // --- Construction helpers ---------------------------------------------------

  private buildRow(member: StaffEntity): StaffRow {
    const root = document.createElement('li');
    root.className = 'staff-row';
    root.dataset.staffId = String(member.id);

    const label = document.createElement('span');
    label.className = 'staff-row-label';
    const idText = document.createElement('strong');
    idText.textContent = `#${member.id} ${STAFF_TYPE_LABELS[member.type]}`;
    const stateValue = document.createElement('span');
    stateValue.className = 'staff-row-state';
    stateValue.dataset.hud = `staff-state-${member.id}`;
    const wage = document.createElement('span');
    wage.className = 'staff-row-wage';
    wage.textContent = `$${member.wagePerMonth}/mo`;
    label.append(idText, stateValue, wage);

    const fireButton = document.createElement('button');
    fireButton.type = 'button';
    fireButton.dataset.action = 'fire-staff';
    fireButton.dataset.staffId = String(member.id);
    fireButton.textContent = 'Fire';
    fireButton.title = `Fire ${STAFF_TYPE_LABELS[member.type].toLowerCase()} #${member.id}`;
    fireButton.setAttribute(
      'aria-label',
      `Fire ${STAFF_TYPE_LABELS[member.type].toLowerCase()} #${member.id}`,
    );
    fireButton.addEventListener(
      'click',
      () => this.handlers.onFireRequested(member.id),
      { signal: this.abort.signal },
    );

    root.append(label, fireButton);
    return {
      root,
      stateValue,
      fireButton,
      lastStateText: staffStateText(member),
    };
  }

  private buildThought(thought: GuestThought): HTMLLIElement {
    const item = document.createElement('li');
    item.className = 'staff-thought';
    item.dataset.sentiment = thought.sentiment;
    const text = document.createElement('span');
    text.className = 'staff-thought-text';
    text.textContent = `“${thought.text}”`;
    const meta = document.createElement('span');
    meta.className = 'staff-thought-meta';
    meta.textContent = `Guest #${thought.guestId} · ${THOUGHT_SOURCE_LABELS[thought.source]}`;
    item.append(text, meta);
    return item;
  }

  private makeChip(text: string): HTMLElement {
    const chip = document.createElement('span');
    chip.className = 'hud-coaster-chip';
    chip.textContent = text;
    return chip;
  }
}

/** One-line rendered state for a roster row (contract state + active target). */
function staffStateText(member: StaffEntity): string {
  const base = STAFF_STATE_LABELS[member.state];
  if (member.state === 'repairing' && member.repairRemainingSeconds > 0) {
    return `${base} · ${Math.ceil(member.repairRemainingSeconds)}s left`;
  }
  if (member.state === 'cleaning' && member.sweepRemainingSeconds > 0) {
    return `${base} · ${Math.ceil(member.sweepRemainingSeconds)}s left`;
  }
  return base;
}