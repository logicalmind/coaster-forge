/**
 * CoasterForge — Frosted-glass HUD overlay (Lane 3, T1.3; M2 build tools T2.3).
 *
 * Builds and maintains the two glass panels declared in `index.html`:
 *   • top bar  — Cash / Guests stat chips + Pause / 1× / 3× speed buttons
 *   • dock     — Inspect / Raise / Lower terrain tools + Path ($15) and
 *                Burger / Drinks / Restroom ($300) build tools + the build
 *                orientation indicator (R / click cycles 0° → 90° → 180° → 270°)
 *
 * The overlay is pure presentation: it owns no simulation truth. `main.ts`
 * feeds it a read-only `BuildParkState` snapshot each frame via `update()`;
 * DOM writes only happen when a rendered value actually changes (no per-frame
 * churn). Discrete user-facing events (tool/speed/orientation switches,
 * rejected edits) are announced through a polite live region — never every
 * frame.
 *
 * Accessibility (Modern Web Guidance):
 *   • semantic landmarks (`<header>` / `<footer>`) with labelled toolbars;
 *   • native `<button type="button">` elements with visible text labels and
 *     `aria-pressed` toggle state; the rotate control exposes
 *     `aria-keyshortcuts="R"` so its keyboard alternate is discoverable;
 *   • decorative inline SVG icons are `aria-hidden="true"`;
 *   • ≥44px hit targets and `:focus-visible` outlines live in `style.css`.
 */

import {
  BUILD_TOOL_COSTS,
  BUILD_TOOL_MODES,
  SIM_SPEEDS,
} from '../core/types';
import type {
  BuildParkState,
  BuildRotation,
  BuildToolMode,
  SimSpeed,
} from '../core/types';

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
  onToolSelected(tool: BuildToolMode): void;
  onSpeedSelected(speed: SimSpeed): void;
  /** R key or rotate-control activation: cycle the build orientation. */
  onRotateRequested(): void;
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

const TOOL_LABELS: Record<BuildToolMode, string> = {
  inspect: 'Inspect',
  raise: 'Raise',
  lower: 'Lower',
  path: 'Path',
  burger: 'Burger',
  drinks: 'Drinks',
  restroom: 'Restroom',
};

/**
 * Concise, discrete selection announcements. Costs come from the locked
 * `BUILD_TOOL_COSTS` contract so labels can never drift from the ledger.
 */
function toolAnnouncement(tool: BuildToolMode): string {
  const cost = BUILD_TOOL_COSTS[tool];
  switch (tool) {
    case 'inspect':
      return 'Inspect tool selected';
    case 'raise':
      return `Raise terrain tool selected, $${cost} per edit`;
    case 'lower':
      return `Lower terrain tool selected, $${cost} per edit`;
    case 'path':
      return `Path tool selected, $${cost} per tile`;
    default:
      return `${TOOL_LABELS[tool]} stall tool selected, $${cost}`;
  }
}

/** Compass glyph + spoken name per `BuildRotation` (0° = north = −Z). */
const ROTATION_FACES: Record<BuildRotation, { compass: string; name: string }> = {
  0: { compass: 'N', name: 'north' },
  90: { compass: 'E', name: 'east' },
  180: { compass: 'S', name: 'south' },
  270: { compass: 'W', name: 'west' },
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
  path: '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3v18M17 3v18"/><path d="M12 4.5V7M12 10.75v2.5M12 17v2.5"/></svg>',
  burger:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10c0-3 3.6-5.5 8-5.5S20 7 20 10Z"/><path d="M4 13.5h16"/><path d="M4.5 17h15c0 2.4-3.4 3.5-7.5 3.5S4.5 19.4 4.5 17Z"/></svg>',
  drinks:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 7.5h11l-1.4 12.3a1.5 1.5 0 0 1-1.5 1.2H9.4a1.5 1.5 0 0 1-1.5-1.2L6.5 7.5Z"/><path d="m13 7.5 2.5-4.5"/><path d="M7.4 12h9.2"/></svg>',
  restroom:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="3.5" width="13" height="17" rx="1.5"/><circle cx="15" cy="12" r="1"/></svg>',
  rotate:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.5 4.5v6h-6"/><path d="M20.9 15a9 9 0 1 1-21.4-9.36L21.5 10.5"/></svg>',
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
  private readonly rotationValue: HTMLElement;
  private readonly speedButtons: ReadonlyMap<SimSpeed, HTMLButtonElement>;
  private readonly toolButtons: ReadonlyMap<BuildToolMode, HTMLButtonElement>;

  /** Rendered-value cache: DOM writes happen only on change. */
  private lastCash: number | null = null;
  private lastGuests: number | null = null;
  private lastTool: BuildToolMode | null = null;
  private lastSpeed: SimSpeed | null = null;
  private lastRotation: BuildRotation | null = null;

  constructor(mount: HudMount, handlers: HudHandlers) {
    this.mount = mount;
    this.handlers = handlers;

    const top = this.buildTopBar(mount.top);
    this.cashValue = top.cashValue;
    this.guestsValue = top.guestsValue;
    this.speedButtons = top.speedButtons;
    const dock = this.buildToolDock(mount.bottom);
    this.toolButtons = dock.toolButtons;
    this.rotationValue = dock.rotationValue;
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

  /**
   * Bottom dock: terrain tools + M2 build tools (Path / Burger / Drinks /
   * Restroom) in the canonical `BUILD_TOOL_MODES` order, then a separator and
   * the build-orientation indicator (click or press R to cycle).
   */
  private buildToolDock(bottom: HTMLElement): {
    toolButtons: Map<BuildToolMode, HTMLButtonElement>;
    rotationValue: HTMLElement;
  } {
    const bar = document.createElement('div');
    bar.className = 'hud-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Park tools and build orientation');
    const buttons = new Map<BuildToolMode, HTMLButtonElement>();
    const listenerOptions = { signal: this.abort.signal };

    for (const tool of BUILD_TOOL_MODES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.tool = tool;
      button.setAttribute('aria-pressed', 'false');
      const cost = BUILD_TOOL_COSTS[tool];
      const costChip = cost > 0 ? `<span class="hud-cost">$${cost}</span>` : '';
      button.innerHTML =
        ICONS[tool] +
        `<span class="btn-label">${TOOL_LABELS[tool]}</span>${costChip}`;
      button.addEventListener(
        'click',
        () => this.handlers.onToolSelected(tool),
        listenerOptions,
      );
      bar.append(button);
      buttons.set(tool, button);
    }

    bar.append(this.makeSeparator());

    // Build orientation indicator: a native button so touch/pointer users have
    // a keyboard-alternate affordance for the R shortcut; changes are
    // announced through the live region by `update()`.
    const rotate = document.createElement('button');
    rotate.type = 'button';
    rotate.className = 'hud-rotate';
    rotate.dataset.action = 'rotate';
    rotate.setAttribute('aria-keyshortcuts', 'R');
    rotate.title = 'Rotate build orientation (R)';
    rotate.innerHTML =
      ICONS.rotate +
      '<span class="btn-label">Facing</span>' +
      '<span class="hud-rot-value" data-hud="rotation">N 0°</span>';
    rotate.addEventListener(
      'click',
      () => this.handlers.onRotateRequested(),
      listenerOptions,
    );
    bar.append(rotate);
    const rotationValue = rotate.querySelector<HTMLElement>(
      '[data-hud="rotation"]',
    )!;

    const hint = document.createElement('p');
    hint.className = 'hud-hint';
    hint.innerHTML =
      '<kbd>W A S D</kbd> or right-drag pan &nbsp;·&nbsp; <kbd>Q</kbd>/<kbd>E</kbd> rotate camera &nbsp;·&nbsp; <kbd>R</kbd> rotate build &nbsp;·&nbsp; scroll to zoom &nbsp;·&nbsp; click terrain to use the selected tool';

    bottom.replaceChildren(bar, hint);
    return { toolButtons: buttons, rotationValue };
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
   * region is only written for discrete tool/speed/orientation switches.
   */
  update(state: BuildParkState): void {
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
    if (state.buildRotation !== this.lastRotation) {
      const face = ROTATION_FACES[state.buildRotation];
      this.rotationValue.textContent = `${face.compass} ${state.buildRotation}°`;
    }

    if (this.lastTool !== null && state.toolMode !== this.lastTool) {
      this.announce(toolAnnouncement(state.toolMode));
    }
    if (this.lastSpeed !== null && state.simSpeed !== this.lastSpeed) {
      this.announce(SPEED_ANNOUNCEMENTS[state.simSpeed]);
    }
    if (
      this.lastRotation !== null &&
      state.buildRotation !== this.lastRotation
    ) {
      this.announce(
        `Facing ${ROTATION_FACES[state.buildRotation].name}, ${state.buildRotation} degrees`,
      );
    }
    this.lastTool = state.toolMode;
    this.lastSpeed = state.simSpeed;
    this.lastRotation = state.buildRotation;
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