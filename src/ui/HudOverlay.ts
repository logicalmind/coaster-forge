/**
 * CoasterForge — Frosted-glass HUD overlay (Lane 3, T1.3).
 *
 * Builds and maintains the two glass panels declared in `index.html`:
 *   • top bar  — Cash / Guests stat chips + Pause / 1× / 3× speed buttons
 *   • dock     — Inspect / Raise / Lower terrain tool buttons + cost chip
 *
 * The overlay is pure presentation: it owns no simulation truth. `main.ts`
 * feeds it a read-only `ParkState` snapshot each frame via `update()`; DOM
 * writes only happen when a rendered value actually changes (no per-frame
 * churn). Discrete user-facing events (tool/speed switches, rejected edits)
 * are announced through a polite live region — never every frame.
 *
 * Accessibility:
 *   • semantic landmarks (`<header>` / `<footer>`) with labelled toolbars;
 *   • native `<button type="button">` elements with visible text labels and
 *     `aria-pressed` toggle state;
 *   • decorative inline SVG icons are `aria-hidden="true"`;
 *   • ≥44px hit targets and `:focus-visible` outlines live in `style.css`.
 */

import { SIM_SPEEDS, TERRAIN_EDIT_COST } from '../core/types';
import type { ParkState, SimSpeed, ToolMode } from '../core/types';

/** DOM mount points declared in index.html. */
export interface HudMount {
  /** `<header>` element that receives the top stat/speed bar. */
  top: HTMLElement;
  /** `<footer>` element that receives the bottom tool dock. */
  bottom: HTMLElement;
  /** Visually-hidden `role="status"` live region for announcements. */
  status: HTMLElement;
}

/** User-intent callbacks routed back to the app (main.ts owns selection). */
export interface HudHandlers {
  onToolSelected(tool: ToolMode): void;
  onSpeedSelected(speed: SimSpeed): void;
}

const SPEED_LABELS: Record<SimSpeed, string> = { 0: 'Pause', 1: '1×', 3: '3×' };
const SPEED_ARIA_LABELS: Record<SimSpeed, string> = {
  0: 'Pause simulation',
  1: 'Simulation speed 1 times',
  3: 'Simulation speed 3 times',
};
const SPEED_ANNOUNCEMENTS: Record<SimSpeed, string> = {
  0: 'Simulation paused',
  1: 'Simulation speed 1 times',
  3: 'Simulation speed 3 times',
};

const TOOL_LABELS: Record<ToolMode, string> = {
  inspect: 'Inspect',
  raise: 'Raise',
  lower: 'Lower',
};
const TOOL_ANNOUNCEMENTS: Record<ToolMode, string> = {
  inspect: 'Inspect tool selected',
  raise: `Raise terrain tool selected, $${TERRAIN_EDIT_COST} per edit`,
  lower: `Lower terrain tool selected, $${TERRAIN_EDIT_COST} per edit`,
};

/** Inline SVG icon set — procedural, decorative, hidden from assistive tech. */
const ICONS = {
  coin: '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v10M15 9.5c-.7-1-1.8-1.5-3-1.5-1.7 0-3 .9-3 2.25S10.3 12.5 12 12.5s3 .9 3 2.25-1.3 2.25-3 2.25c-1.2 0-2.3-.5-3-1.5"/></svg>',
  guests:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M3.5 19c.8-3 3-4.5 5.5-4.5s4.7 1.5 5.5 4.5"/><circle cx="17" cy="9" r="2.5"/><path d="M15.5 14.6c2 .3 3.6 1.6 4.3 4.4"/></svg>',
  inspect:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/></svg>',
  raise:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V4M7 9l5-5 5 5"/><path d="M4 20h16"/></svg>',
  lower:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5"/><path d="M4 20h16"/></svg>',
  pause:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 5v14M15 5v14"/></svg>',
} as const;

function formatCash(cash: number): string {
  return `$${cash.toLocaleString('en-US')}`;
}

export class HudOverlay {
  private readonly handlers: HudHandlers;
  private readonly abort = new AbortController();
  private readonly mount: HudMount;

  private readonly cashValue: HTMLElement;
  private readonly guestsValue: HTMLElement;
  private readonly speedButtons: ReadonlyMap<SimSpeed, HTMLButtonElement>;
  private readonly toolButtons: ReadonlyMap<ToolMode, HTMLButtonElement>;

  /** Rendered-value cache: DOM writes happen only on change. */
  private lastCash: number | null = null;
  private lastGuests: number | null = null;
  private lastTool: ToolMode | null = null;
  private lastSpeed: SimSpeed | null = null;

  constructor(mount: HudMount, handlers: HudHandlers) {
    this.mount = mount;
    this.handlers = handlers;

    const top = this.buildTopBar(mount.top);
    this.cashValue = top.cashValue;
    this.guestsValue = top.guestsValue;
    this.speedButtons = top.speedButtons;
    this.toolButtons = this.buildToolDock(mount.bottom);
  }

  // --- Construction ---------------------------------------------------------

  private buildTopBar(
    top: HTMLElement,
  ): {
    cashValue: HTMLElement;
    guestsValue: HTMLElement;
    speedButtons: Map<SimSpeed, HTMLButtonElement>;
  } {
    const bar = document.createElement('div');
    bar.className = 'hud-bar';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Park overview and simulation speed');

    const cashValue = this.makeStatChip(
      bar,
      ICONS.coin,
      'Cash',
      '$0',
      'hud-cash-label',
    );
    const guestsValue = this.makeStatChip(
      bar,
      ICONS.guests,
      'Guests',
      '0',
      'hud-guests-label',
    );

    const group = document.createElement('div');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Simulation speed');
    const buttons = new Map<SimSpeed, HTMLButtonElement>();
    const listenerOptions = { signal: this.abort.signal };

    for (const speed of SIM_SPEEDS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.speed = String(speed);
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-label', SPEED_ARIA_LABELS[speed]);
      button.innerHTML =
        (speed === 0 ? ICONS.pause : '') +
        `<span class="btn-label">${SPEED_LABELS[speed]}</span>`;
      button.addEventListener(
        'click',
        () => this.handlers.onSpeedSelected(speed),
        listenerOptions,
      );
      group.append(button);
      buttons.set(speed, button);
    }

    bar.append(this.makeSeparator(), group);
    top.replaceChildren(bar);
    return { cashValue, guestsValue, speedButtons: buttons };
  }

  /** Appends one icon + label + value stat chip to `bar` and returns the value node. */
  private makeStatChip(
    bar: HTMLElement,
    icon: string,
    label: string,
    initialValue: string,
    labelId: string,
  ): HTMLElement {
    const stat = document.createElement('div');
    stat.className = 'hud-stat';
    stat.innerHTML =
      icon +
      '<span class="hud-stat-text">' +
      `<span class="hud-stat-label" id="${labelId}">${label}</span>` +
      `<span class="hud-stat-value" data-hud="${labelId}">${initialValue}</span>` +
      '</span>';
    const value = stat.querySelector<HTMLElement>(`[data-hud="${labelId}"]`)!;
    value.setAttribute('aria-labelledby', labelId);
    bar.append(stat);
    return value;
  }

  private buildToolDock(bottom: HTMLElement): Map<ToolMode, HTMLButtonElement> {
    const bar = document.createElement('div');
    bar.className = 'hud-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Terrain tools');
    const buttons = new Map<ToolMode, HTMLButtonElement>();
    const listenerOptions = { signal: this.abort.signal };

    for (const tool of ['inspect', 'raise', 'lower'] as const) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.tool = tool;
      button.setAttribute('aria-pressed', 'false');
      const cost =
        tool === 'inspect'
          ? ''
          : `<span class="hud-cost">$${TERRAIN_EDIT_COST}</span>`;
      button.innerHTML =
        ICONS[tool] + `<span class="btn-label">${TOOL_LABELS[tool]}</span>${cost}`;
      button.addEventListener(
        'click',
        () => this.handlers.onToolSelected(tool),
        listenerOptions,
      );
      bar.append(button);
      buttons.set(tool, button);
    }

    const hint = document.createElement('p');
    hint.className = 'hud-hint';
    hint.innerHTML =
      '<kbd>W A S D</kbd> or right-drag pan &nbsp;·&nbsp; <kbd>Q</kbd>/<kbd>E</kbd> rotate &nbsp;·&nbsp; scroll to zoom &nbsp;·&nbsp; click terrain to edit';

    bottom.replaceChildren(bar, hint);
    return buttons;
  }

  private makeSeparator(): HTMLElement {
    const sep = document.createElement('span');
    sep.className = 'hud-sep';
    sep.setAttribute('aria-hidden', 'true');
    return sep;
  }

  // --- Public API -----------------------------------------------------------

  /**
   * Refresh the HUD from the latest park snapshot. Called once per animation
   * frame; DOM is only touched when a displayed value changed, and the live
   * region is only written for discrete tool/speed switches.
   */
  update(state: ParkState): void {
    if (state.cash !== this.lastCash) {
      this.lastCash = state.cash;
      this.cashValue.textContent = formatCash(state.cash);
    }
    if (state.guests !== this.lastGuests) {
      this.lastGuests = state.guests;
      this.guestsValue.textContent = String(state.guests);
    }
    for (const [speed, button] of this.speedButtons) {
      const pressed = state.simSpeed === speed;
      const current = button.getAttribute('aria-pressed');
      if (current !== String(pressed)) {
        button.setAttribute('aria-pressed', String(pressed));
      }
    }
    for (const [tool, button] of this.toolButtons) {
      const pressed = state.toolMode === tool;
      const current = button.getAttribute('aria-pressed');
      if (current !== String(pressed)) {
        button.setAttribute('aria-pressed', String(pressed));
      }
    }

    if (this.lastTool !== null && state.toolMode !== this.lastTool) {
      this.announce(TOOL_ANNOUNCEMENTS[state.toolMode]);
    }
    if (this.lastSpeed !== null && state.simSpeed !== this.lastSpeed) {
      this.announce(SPEED_ANNOUNCEMENTS[state.simSpeed]);
    }
    this.lastTool = state.toolMode;
    this.lastSpeed = state.simSpeed;
  }

  /** Push a discrete message to the polite live region (never per-frame). */
  announce(message: string): void {
    this.mount.status.textContent = message;
  }

  /** Remove all listeners and built DOM (used on teardown / hot reload). */
  dispose(): void {
    this.abort.abort();
    this.mount.top.replaceChildren();
    this.mount.bottom.replaceChildren();
    this.mount.status.textContent = '';
  }
}