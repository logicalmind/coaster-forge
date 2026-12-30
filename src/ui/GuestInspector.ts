/**
 * T10.3 — the Guest Inspector (Lane 3, Milestone 10).
 *
 * A non-modal frosted-glass card — sibling of the Ride Inspector — shown when
 * the Inspect tool picks an individual guest (`SceneManager.pickGuest`) or a
 * pointer tap lands on one. Renders the locked `GuestSnapshot` (actual
 * transaction cash + thought history) plus the live needs meters:
 *
 *   - identity, behaviour state, tile, heading, queue position and target;
 *   - "cash paid into the park" — what the guest has actually spent through
 *     committed transactions (never a phantom balance);
 *   - five needs meters. Hunger/thirst/nausea GROW toward 1 (higher = worse);
 *     happiness/energy are better when HIGH. Every meter pairs its bar with a
 *     visible percentage and an explicit direction caption, so nothing is
 *     communicated by color alone;
 *   - the recent thought history (newest first) with sentiment labels and
 *     source categories — a text/semantic alternative to color coding.
 *
 * Accessibility: plain semantic markup (section/header/list), no live regions
 * (main.ts announces selections through #hud-status on discrete transitions),
 * keyboard-reachable close button, `hidden` toggled by update().
 *
 * Resilience: when T10.1's `InspectableGuestManager` or the renderer's
 * `pickGuest` are absent, main.ts simply never selects a guest and this card
 * stays hidden — no hard imports of unimplemented APIs beyond the locked
 * types contract.
 */

import type {
  BuildRotation,
  GuestSnapshot,
  GuestState,
  GuestThoughtSentiment,
} from '../core/types';

export interface GuestInspectorHandlers {
  /** Close button (or main.ts Esc chain) — hide the card and clear selection. */
  onCloseRequested(): void;
}

export interface GuestInspectorSnapshot {
  /** Selected guest's live snapshot; null hides the card. */
  readonly guest: GuestSnapshot | null;
}

/** Behaviour-state labels for the header chip. */
const GUEST_STATE_LABELS: Readonly<Record<GuestState, string>> = {
  entering: 'Entering the park',
  wandering: 'Wandering',
  'to-stall': 'Heading to a stall',
  'using-stall': 'Using a stall',
  leaving: 'Leaving the park',
  'to-ride': 'Heading to a ride',
  'in-queue': 'In a queue',
  boarding: 'Boarding',
  riding: 'Riding',
  'to-bench': 'Heading to a bench',
  'using-bench': 'Resting on a bench',
};

const HEADING_LABELS: Readonly<Record<BuildRotation, string>> = {
  0: 'N',
  90: 'E',
  180: 'S',
  270: 'W',
};

const SENTIMENT_LABELS: Readonly<Record<GuestThoughtSentiment, string>> = {
  positive: 'happy',
  neutral: 'neutral',
  negative: 'upset',
};

const SENTIMENT_MARKS: Readonly<Record<GuestThoughtSentiment, string>> = {
  positive: '+',
  neutral: '=',
  negative: '−',
};

interface NeedRow {
  key: 'happiness' | 'energy' | 'hunger' | 'thirst' | 'nausea';
  fill: HTMLDivElement;
  track: HTMLElement;
  value: HTMLSpanElement;
  lastValue: number;
}

/** Human label for the snapshot's active target, if any. */
function targetLabel(guest: GuestSnapshot): string {
  if (guest.targetStallId !== null) return `Stall #${guest.targetStallId}`;
  if (guest.targetRideId !== null) return `Coaster #${guest.targetRideId}`;
  if (guest.targetFlatRideId !== null) return `Flat ride #${guest.targetFlatRideId}`;
  if (guest.targetSceneryId !== null) return `Bench #${guest.targetSceneryId}`;
  return '—';
}

export class GuestInspector {
  readonly root: HTMLElement;
  private readonly handlers: GuestInspectorHandlers;

  private readonly card: HTMLElement;
  private readonly titleValue: HTMLElement;
  private readonly stateValue: HTMLElement;
  private readonly locationValue: HTMLElement;
  private readonly headingValue: HTMLElement;
  private readonly cashValue: HTMLElement;
  private readonly ridesValue: HTMLElement;
  private readonly queueValue: HTMLElement;
  private readonly targetValue: HTMLElement;
  private readonly thoughtsList: HTMLUListElement;
  private readonly needsRows: NeedRow[] = [];

  private lastGuestKey: string | null = null;
  private lastThoughtKey: string | null = null;

  constructor(
    mount: HTMLElement,
    handlers: GuestInspectorHandlers,
  ) {
    this.handlers = handlers;

    const card = document.createElement('section');
    card.className = 'hud-bar guest-inspector-card';
    card.hidden = true;
    card.tabIndex = -1;
    card.setAttribute('aria-label', 'Guest inspector');

    const header = document.createElement('div');
    header.className = 'guest-inspector-head';
    const heading = document.createElement('h2');
    heading.textContent = 'Guest inspector';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'hud-button';
    close.textContent = 'Close guest';
    close.setAttribute('aria-label', 'Close guest inspector');
    close.addEventListener('click', () => this.handlers.onCloseRequested());
    header.append(heading, close);

    const main = document.createElement('div');
    main.className = 'guest-inspector-body';

    const idRow = document.createElement('p');
    idRow.className = 'guest-inspector-id';
    this.titleValue = document.createElement('strong');
    this.stateValue = document.createElement('span');
    this.stateValue.className = 'guest-state-chip';
    idRow.append(this.titleValue, this.stateValue);

    const location = document.createElement('dl');
    location.className = 'dl';
    this.locationValue = this.addInfoRow(location, 'Location');
    this.headingValue = this.addInfoRow(location, 'Heading');
    this.cashValue = this.addInfoRow(location, 'Paid into park');
    this.ridesValue = this.addInfoRow(location, 'Rides completed');
    this.queueValue = this.addInfoRow(location, 'Queue');
    this.targetValue = this.addInfoRow(location, 'Target');

    // Needs meters — each row pairs a bar with a visible % and an explicit
    // direction caption, so the values are never color-only.
    const needs = document.createElement('div');
    needs.className = 'guest-needs';
    const needsHeading = document.createElement('h3');
    needsHeading.textContent = 'Needs & mood';
    needs.append(needsHeading);
    const rows: ReadonlyArray<[NeedRow['key'], string]> = [
      ['happiness', 'Happiness — better when high'],
      ['energy', 'Energy — better when high'],
      ['hunger', 'Hunger — grows over time'],
      ['thirst', 'Thirst — grows over time'],
      ['nausea', 'Nausea — grows over time'],
    ];
    for (const [key, label] of rows) {
      const row = document.createElement('div');
      row.className = 'guest-need-row';
      const labelEl = document.createElement('span');
      labelEl.className = 'guest-need-label';
      labelEl.textContent = label;
      const track = document.createElement('div');
      track.className = 'guest-need-track';
      track.setAttribute('role', 'meter');
      track.setAttribute('aria-label', label);
      track.setAttribute('aria-valuemin', '0');
      track.setAttribute('aria-valuemax', '100');
      const fill = document.createElement('div');
      fill.className = 'guest-need-fill';
      track.append(fill);
      const value = document.createElement('span');
      value.className = 'guest-need-value';
      row.append(labelEl, track, value);
      needs.append(row);
      this.needsRows.push({ key, fill, track, value, lastValue: -1 });
    }

    const thoughts = document.createElement('div');
    thoughts.className = 'guest-thoughts';
    const thoughtsHeading = document.createElement('h3');
    thoughtsHeading.textContent = 'Recent thoughts (newest first)';
    this.thoughtsList = document.createElement('ul');
    this.thoughtsList.className = 'guest-thought-list';
    thoughts.append(thoughtsHeading, this.thoughtsList);

    main.append(idRow, location, needs, thoughts);
    card.append(header, main);
    this.card = card;
    this.root = mount;
    mount.replaceChildren(card);
  }

  /** Add a label/value pair to the info <dl>. */
  private addInfoRow(dl: HTMLDListElement, label: string): HTMLElement {
    const term = document.createElement('dt');
    term.textContent = label;
    const value = document.createElement('dd');
    dl.append(term, value);
    return value;
  }

  /** True while the card is visible (used by main.ts for the Esc chain). */
  get visible(): boolean {
    return !this.card.hidden;
  }

  /**
   * Change-cached update — only touches the DOM when the guest identity or a
   * displayed value actually changes. Never writes a live region.
   */
  update(snapshot: GuestInspectorSnapshot): void {
    const guest = snapshot.guest;
    if (guest === null) {
      if (!this.card.hidden) {
        this.card.hidden = true;
        this.lastGuestKey = null;
        this.lastThoughtKey = null;
      }
      return;
    }

    this.card.hidden = false;

    const guestKey = [
      guest.id,
      guest.state,
      guest.tile.x,
      guest.tile.z,
      guest.heading,
      guest.cash,
      guest.ridesCompleted,
      guest.flatRidesCompleted,
      guest.queuePosition ?? '',
      guest.targetStallId ?? '',
      guest.targetRideId ?? '',
      guest.targetFlatRideId ?? '',
      guest.targetSceneryId ?? '',
      guest.needs.happiness.toFixed(3),
      guest.needs.energy.toFixed(3),
      guest.needs.hunger.toFixed(3),
      guest.needs.thirst.toFixed(3),
      guest.needs.nausea.toFixed(3),
    ].join('|');
    if (guestKey !== this.lastGuestKey) {
      this.lastGuestKey = guestKey;
      this.titleValue.textContent = `Guest #${guest.id}`;
      this.stateValue.textContent = GUEST_STATE_LABELS[guest.state];
      this.locationValue.textContent = `(${guest.tile.x}, ${guest.tile.z})`;
      this.headingValue.textContent = HEADING_LABELS[guest.heading];
      this.cashValue.textContent = `$${guest.cash} paid in`;
      this.ridesValue.textContent =
        `${guest.ridesCompleted} coaster · ${guest.flatRidesCompleted} flat`;
      this.queueValue.textContent =
        guest.queuePosition === null ? 'Not queuing' : `#${guest.queuePosition}`;
      this.targetValue.textContent = targetLabel(guest);
      for (const row of this.needsRows) {
        const value = guest.needs[row.key];
        if (Math.abs(row.lastValue - value) < 0.005) continue;
        row.lastValue = value;
        const rounded = Math.round(Math.min(1, Math.max(0, value)) * 100);
        row.fill.style.width = `${rounded}%`;
        row.value.textContent = `${rounded}%`;
        row.track.setAttribute('aria-valuenow', String(rounded));
      }
    }

    const thoughtKey = guest.thoughts.map((t) => t.id).join(',');
    if (thoughtKey !== this.lastThoughtKey) {
      this.lastThoughtKey = thoughtKey;
      this.thoughtsList.replaceChildren();
      if (guest.thoughts.length === 0) {
        const item = document.createElement('li');
        item.className = 'guest-thought-empty';
        item.textContent =
          'No thoughts yet — this guest has not had time to react to the park.';
        this.thoughtsList.append(item);
      } else {
        // Newest first; the locked snapshot stores chronological order.
        const ordered = [...guest.thoughts].reverse().slice(0, 8);
        for (const thought of ordered) {
          const item = document.createElement('li');
          item.className = 'guest-thought';
          item.dataset.sentiment = thought.sentiment;
          const mark = document.createElement('span');
          mark.className = 'guest-thought-mark';
          mark.setAttribute('aria-hidden', 'true');
          mark.textContent = SENTIMENT_MARKS[thought.sentiment];
          const body = document.createElement('span');
          body.className = 'guest-thought-body';
          const text = document.createElement('span');
          text.textContent = thought.text;
          const meta = document.createElement('span');
          meta.className = 'guest-thought-meta';
          meta.textContent =
            `${SENTIMENT_LABELS[thought.sentiment]} · ${thought.source} · t=${Math.round(thought.atSeconds)}s`;
          body.append(text, meta);
          item.append(mark, body);
          this.thoughtsList.append(item);
        }
      }
    }
  }
}