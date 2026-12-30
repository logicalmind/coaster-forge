/**
 * CoasterForge — scenario selector + win/defeat outcome dialogs (Lane 3,
 * T7.3, M7 scenarios).
 *
 * Two native `<dialog>` surfaces built on `dialog.showModal()` (no custom
 * focus trap, no `inert` bookkeeping — the platform handles top-layer focus
 * containment and Escape):
 *
 *   • `ScenarioModal` — the "New scenario" selector opened from the top-bar
 *     Scenarios button. One radio option per locked `ScenarioDefinition`
 *     (name, difficulty badge, description, starting cash / deadline / R&D
 *     funding / objective meta chips). Starting a scenario is destructive
 *     (it resets the park), so when the open park has progress the dialog
 *     opens with **Cancel focused** (Modern Web Guidance: destructive
 *     confirmations focus the safe option); otherwise focus lands on the
 *     selected radio so arrow keys browse the list natively.
 *
 *   • `ScenarioOutcomeDialog` — the win/defeat overlay shown once per
 *     scenario status transition. It lists every objective with live
 *     progress (✓ / progress bar), explains the defeat reason (deadline vs
 *     park rating) and offers "Retry scenario" (restarts the scenario —
 *     destructive) beside "Continue" (dismiss and keep watching the park).
 *     Continue — the non-destructive option — receives initial focus.
 *
 * Both dialogs route intents through `handlers` (main.ts owns the
 * ScenarioManager and announces outcomes through the shared polite live
 * region) and emit `onOpened` / `onClosed` so main.ts can pause the
 * simulation and suppress app keyboard shortcuts while a modal is open.
 *
 * Accessibility (Modern Web Guidance):
 *   • native `<dialog>` + `showModal()` — native Escape, focus containment
 *     and backdrop interaction blocking;
 *   • native radio group (`fieldset` + `legend` + labelled `<label>` rows)
 *     for the selector — arrow-key navigation for free;
 *   • `aria-labelledby` / `aria-describedby` on every dialog; stable button
 *     labels ("Start scenario", "Cancel", "Retry scenario", "Continue");
 *   • visible feedback for every action is main.ts's job (announcements +
 *     the objective pill / outcome dialog itself).
 */

import {
  SCENARIO_SECONDS_PER_MONTH,
} from '../core/types';
import type {
  ScenarioDefinition,
  ScenarioDifficulty,
  ScenarioId,
  ScenarioLoseReason,
  ScenarioObjectiveProgress,
  ScenarioObjectiveUnit,
} from '../core/types';

/** Visible difficulty badge labels (contract `ScenarioDifficulty` union). */
export const SCENARIO_DIFFICULTY_LABELS: Readonly<Record<ScenarioDifficulty, string>> = {
  sandbox: 'Sandbox',
  easy: 'Easy',
  medium: 'Medium',
  hard: 'Hard',
  expert: 'Expert',
};

/**
 * Unit-aware objective metric formatting shared by the outcome dialog and
 * the HUD objective pill (single source of truth — dollar amounts get a
 * `$` + thousands separators, excitement keeps one decimal, everything
 * else is a rounded integer).
 */
export function formatObjectiveMetric(
  value: number,
  unit?: ScenarioObjectiveUnit,
): string {
  if (unit === 'dollars') {
    return `$${Math.round(value).toLocaleString('en-US')}`;
  }
  if (unit === 'excitement') {
    return value.toFixed(1);
  }
  return String(Math.round(value));
}

/** `m:ss` clock for the HUD deadline chip (never negative). */
export function formatSecondsClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

/** Human month count for scenario deadlines / elapsed flavor text. */
export function formatMonths(seconds: number): string {
  const months = Math.max(1, Math.round(seconds / SCENARIO_SECONDS_PER_MONTH));
  return `${months} ${months === 1 ? 'month' : 'months'}`;
}

// -----------------------------------------------------------------------------
// Scenario selector modal
// -----------------------------------------------------------------------------

/** User-intent callbacks routed back to the app (main.ts owns ScenarioManager). */
export interface ScenarioModalHandlers {
  /** "Start scenario" activated: begin `id` (resets the park) — main.ts calls
   * `ScenarioManager.startScenario(id)`, repaints the theme palette and
   * clears stale transient selections. */
  onScenarioConfirmed(id: ScenarioId): void;
  /** The dialog opened (main.ts pauses the sim + suppresses app shortcuts). */
  onOpened(): void;
  /** The dialog closed by any means (main.ts restores the sim speed). */
  onClosed(): void;
}

/** One built scenario option row (radio + content), keyed by scenario id. */
interface ScenarioOption {
  readonly id: ScenarioId;
  readonly input: HTMLInputElement;
}

/**
 * The "New scenario" selector. Built once from the locked scenario
 * definitions (main.ts passes `ScenarioManager.getDefinitions()`); each
 * `open()` shows the same stable DOM with the previously selected option
 * pre-checked.
 */
export class ScenarioModal {
  private readonly handlers: ScenarioModalHandlers;
  private readonly abort = new AbortController();
  private readonly dialog: HTMLDialogElement;
  private readonly options: ReadonlyMap<ScenarioId, ScenarioOption>;
  private readonly startButton: HTMLButtonElement;
  private readonly cancelButton: HTMLButtonElement;
  private readonly definitions: readonly ScenarioDefinition[];

  constructor(
    definitions: readonly ScenarioDefinition[],
    handlers: ScenarioModalHandlers,
  ) {
    this.handlers = handlers;
    this.definitions = definitions;
    const listenerOptions = { signal: this.abort.signal };

    this.dialog = document.createElement('dialog');
    this.dialog.className = 'cf-dialog cf-scenario-modal';
    this.dialog.setAttribute('aria-labelledby', 'cf-scenario-title');
    this.dialog.setAttribute('aria-describedby', 'cf-scenario-desc');

    const head = document.createElement('header');
    head.className = 'cf-dialog-head';
    const title = document.createElement('h2');
    title.id = 'cf-scenario-title';
    title.textContent = 'Choose a scenario';
    const description = document.createElement('p');
    description.id = 'cf-scenario-desc';
    description.className = 'cf-dialog-desc';
    description.textContent =
      'Starting a scenario resets the park: terrain, paths, rides, staff, ' +
      'finances, research and the scenario clock are replaced. Saved parks ' +
      'can be restored afterwards with Load.';
    head.append(title, description);

    // Native radio group: one labelled row per locked definition.
    const fieldset = document.createElement('fieldset');
    fieldset.className = 'cf-scenario-list';
    const legend = document.createElement('legend');
    legend.className = 'visually-hidden';
    legend.textContent = 'Available scenarios';
    fieldset.append(legend);

    const options = new Map<ScenarioId, ScenarioOption>();
    for (const definition of definitions) {
      const label = document.createElement('label');
      label.className = 'cf-scenario-option';
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'cf-scenario-choice';
      input.value = definition.id;
      const body = document.createElement('span');
      body.className = 'cf-scenario-body';
      body.append(
        this.buildOptionHead(definition),
        this.buildOptionDescription(definition),
        this.buildOptionMeta(definition),
        this.buildOptionGoals(definition),
      );
      label.append(input, body);
      fieldset.append(label);
      options.set(definition.id, { id: definition.id, input });
    }

    const foot = document.createElement('footer');
    foot.className = 'cf-dialog-foot';
    this.startButton = document.createElement('button');
    this.startButton.type = 'button';
    this.startButton.className = 'cf-btn cf-btn--primary';
    this.startButton.dataset.action = 'scenario-start';
    this.startButton.textContent = 'Start scenario';
    this.startButton.title = 'Reset the park and start the selected scenario';
    this.startButton.addEventListener(
      'click',
      () => {
        const checked = this.dialog.querySelector<HTMLInputElement>(
          'input[name="cf-scenario-choice"]:checked',
        );
        const id = checked?.value ?? this.definitions[0]?.id;
        if (id === undefined) return;
        this.handlers.onScenarioConfirmed(id as ScenarioId);
        this.dialog.close();
      },
      listenerOptions,
    );
    this.cancelButton = document.createElement('button');
    this.cancelButton.type = 'button';
    this.cancelButton.className = 'cf-btn';
    this.cancelButton.dataset.action = 'scenario-cancel';
    this.cancelButton.textContent = 'Cancel';
    this.cancelButton.title = 'Close without starting a scenario';
    this.cancelButton.addEventListener(
      'click',
      () => this.dialog.close(),
      listenerOptions,
    );
    foot.append(this.startButton, this.cancelButton);

    this.dialog.append(head, fieldset, foot);
    document.body.append(this.dialog);
    this.options = options;

    // Any close path (Cancel, Escape, programmatic) reports closure so the
    // app can restore the simulation speed and keyboard shortcuts.
    this.dialog.addEventListener('close', () => this.handlers.onClosed(), {
      signal: this.abort.signal,
    });
  }

  /** True while the modal is open. */
  isOpen(): boolean {
    return this.dialog.open;
  }

  /**
   * Show the selector. `focusCancel` focuses Cancel (destructive
   * confirmation — the park has progress and starting would reset it);
   * otherwise focus lands on the checked radio for native arrow-key
   * browsing. `selectedId` pre-checks that option when known.
   */
  open(focusCancel: boolean, selectedId: ScenarioId): void {
    if (this.dialog.open) return;
    const fallback = this.definitions[0]?.id ?? selectedId;
    const target = this.options.has(selectedId) ? selectedId : fallback;
    for (const [id, option] of this.options) {
      option.input.checked = id === target;
    }
    this.dialog.showModal();
    this.handlers.onOpened();
    const checked = this.options.get(target)?.input;
    (focusCancel ? this.cancelButton : (checked ?? this.startButton)).focus();
  }

  /** Remove the dialog + listeners (teardown / hot reload). */
  dispose(): void {
    this.abort.abort();
    this.dialog.remove();
  }

  // --- Option row builders ----------------------------------------------------

  private buildOptionHead(definition: ScenarioDefinition): HTMLElement {
    const row = document.createElement('span');
    row.className = 'cf-scenario-name-row';
    const name = document.createElement('span');
    name.className = 'cf-scenario-name';
    name.textContent = definition.name;
    const badge = document.createElement('span');
    badge.className = `cf-badge cf-badge--${definition.difficulty}`;
    badge.textContent = SCENARIO_DIFFICULTY_LABELS[definition.difficulty];
    row.append(name, badge);
    return row;
  }

  private buildOptionDescription(definition: ScenarioDefinition): HTMLElement {
    const text = document.createElement('span');
    text.className = 'cf-scenario-desc-text';
    text.textContent = definition.description;
    return text;
  }

  private buildOptionMeta(definition: ScenarioDefinition): HTMLElement {
    const meta = document.createElement('span');
    meta.className = 'cf-scenario-meta';
    const chips: string[] = [
      `$${definition.startingCash.toLocaleString('en-US')} start`,
    ];
    chips.push(
      definition.timeLimitSeconds === null
        ? 'No deadline'
        : `${formatMonths(definition.timeLimitSeconds)} limit`,
    );
    chips.push(
      definition.freeUnlocks
        ? 'All rides & track unlocked'
        : `R&D: ${definition.startingFunding === 'none' ? 'off' : definition.startingFunding}`,
    );
    if (definition.failBelowParkRating !== null) {
      chips.push(`Lose below rating ${definition.failBelowParkRating}`);
    }
    for (const chip of chips) {
      const element = document.createElement('span');
      element.className = 'cf-chip';
      element.textContent = chip;
      meta.append(element);
    }
    return meta;
  }

  private buildOptionGoals(definition: ScenarioDefinition): HTMLElement {
    const goals = document.createElement('span');
    goals.className = 'cf-scenario-goals';
    if (definition.objectives.length === 0) {
      goals.textContent = 'Free play — no objectives';
      return goals;
    }
    const list = document.createElement('span');
    list.className = 'cf-scenario-goal-list';
    for (const objective of definition.objectives) {
      const item = document.createElement('span');
      item.className = 'cf-scenario-goal';
      item.textContent = `${objective.label} (target ${formatObjectiveMetric(objective.target, objective.unit)})`;
      list.append(item);
    }
    goals.append(list);
    return goals;
  }
}

// -----------------------------------------------------------------------------
// Win / defeat outcome dialog
// -----------------------------------------------------------------------------

/** The outcome payload handed to `ScenarioOutcomeDialog.show()`. */
export interface ScenarioOutcome {
  readonly status: 'won' | 'lost';
  readonly definition: ScenarioDefinition;
  /** Contract lose reason when `status === 'lost'` (null otherwise). */
  readonly reason: ScenarioLoseReason | null;
  /** Live objective progress at the moment the scenario ended. */
  readonly objectives: readonly ScenarioObjectiveProgress[];
  /** Scenario elapsed seconds (flavor text: "completed in X months"). */
  readonly elapsedSeconds: number;
}

/** User-intent callbacks routed back to the app. */
export interface ScenarioOutcomeHandlers {
  /** "Retry scenario" activated: main.ts calls `ScenarioManager.restartScenario()`. */
  onRetryRequested(): void;
  /** The dialog opened (main.ts pauses the sim + suppresses app shortcuts). */
  onOpened(): void;
  /** The dialog closed by any means (main.ts restores the sim speed). */
  onClosed(): void;
}

/**
 * The win/defeat overlay. Shown once per scenario status transition by
 * main.ts (never re-shown for a status that was already displayed, and
 * never for a terminal status restored by a save load).
 */
export class ScenarioOutcomeDialog {
  private readonly handlers: ScenarioOutcomeHandlers;
  private readonly abort = new AbortController();
  private readonly dialog: HTMLDialogElement;
  private readonly title: HTMLElement;
  private readonly description: HTMLElement;
  private readonly goals: HTMLElement;
  private readonly continueButton: HTMLButtonElement;
  private readonly retryButton: HTMLButtonElement;

  constructor(handlers: ScenarioOutcomeHandlers) {
    this.handlers = handlers;
    const listenerOptions = { signal: this.abort.signal };

    this.dialog = document.createElement('dialog');
    this.dialog.className = 'cf-dialog cf-outcome';
    this.dialog.setAttribute('aria-labelledby', 'cf-outcome-title');
    this.dialog.setAttribute('aria-describedby', 'cf-outcome-desc');

    this.title = document.createElement('h2');
    this.title.id = 'cf-outcome-title';
    this.title.textContent = 'Scenario';
    this.description = document.createElement('p');
    this.description.id = 'cf-outcome-desc';
    this.description.className = 'cf-dialog-desc';
    this.goals = document.createElement('div');
    this.goals.className = 'cf-outcome-goals';

    const foot = document.createElement('footer');
    foot.className = 'cf-dialog-foot';
    // Continue is the non-destructive option (dismiss + keep watching the
    // park) — it receives initial focus. Retry restarts the scenario, which
    // resets the park, so it is deliberately the secondary action.
    this.continueButton = document.createElement('button');
    this.continueButton.type = 'button';
    this.continueButton.className = 'cf-btn cf-btn--primary';
    this.continueButton.dataset.action = 'outcome-continue';
    this.continueButton.textContent = 'Continue';
    this.continueButton.title = 'Dismiss this overlay and keep the park as it is';
    this.continueButton.addEventListener(
      'click',
      () => this.dialog.close(),
      listenerOptions,
    );
    this.retryButton = document.createElement('button');
    this.retryButton.type = 'button';
    this.retryButton.className = 'cf-btn';
    this.retryButton.dataset.action = 'outcome-retry';
    this.retryButton.textContent = 'Retry scenario';
    this.retryButton.title = 'Restart this scenario from the beginning (resets the park)';
    this.retryButton.addEventListener(
      'click',
      () => {
        this.handlers.onRetryRequested();
        this.dialog.close();
      },
      listenerOptions,
    );
    foot.append(this.continueButton, this.retryButton);

    this.dialog.append(this.title, this.description, this.goals, foot);
    document.body.append(this.dialog);

    this.dialog.addEventListener('close', () => this.handlers.onClosed(), {
      signal: this.abort.signal,
    });
  }

  /** True while the overlay is open. */
  isOpen(): boolean {
    return this.dialog.open;
  }

  /** Render + show the overlay for one terminal scenario status. */
  show(outcome: ScenarioOutcome): void {
    if (this.dialog.open) return;
    const won = outcome.status === 'won';
    this.dialog.classList.toggle('cf-outcome--won', won);
    this.dialog.classList.toggle('cf-outcome--lost', !won);
    this.title.textContent = won
      ? `Victory — ${outcome.definition.name}`
      : `Scenario failed — ${outcome.definition.name}`;
    this.description.textContent = won
      ? `Every objective is complete in ${formatMonths(outcome.elapsedSeconds)} — the park is a success.`
      : describeLoss(outcome);
    this.goals.replaceChildren(
      ...outcome.objectives.map((progress) => this.buildGoalRow(progress)),
    );
    this.dialog.showModal();
    this.handlers.onOpened();
    this.continueButton.focus();
  }

  /** Remove the dialog + listeners (teardown / hot reload). */
  dispose(): void {
    this.abort.abort();
    this.dialog.remove();
  }

  private buildGoalRow(
    progress: ScenarioObjectiveProgress,
  ): HTMLElement {
    const row = document.createElement('div');
    row.className = 'cf-outcome-goal';
    row.dataset.completed = String(progress.completed);
    const label = document.createElement('span');
    label.className = 'cf-outcome-goal-label';
    label.textContent = progress.label;
    const value = document.createElement('span');
    value.className = 'cf-outcome-goal-value';
    value.textContent =
      `${formatObjectiveMetric(progress.current, progress.unit)} / ` +
      `${formatObjectiveMetric(progress.target, progress.unit)}` +
      (progress.completed ? ' ✓' : '');
    const bar = document.createElement('span');
    bar.className = 'cf-progress';
    bar.setAttribute('aria-hidden', 'true');
    const fill = document.createElement('span');
    fill.className = 'cf-progress-fill';
    fill.style.width = `${Math.round(Math.min(1, Math.max(0, progress.fraction)) * 100)}%`;
    bar.append(fill);
    row.append(label, value, bar);
    return row;
  }
}

/** Defeat explanation from the contract lose reason (defensive fallback). */
function describeLoss(outcome: ScenarioOutcome): string {
  if (outcome.reason === 'deadline') {
    return 'Time ran out before every objective was met.';
  }
  if (outcome.reason === 'park_rating') {
    const threshold = outcome.definition.failBelowParkRating;
    return threshold !== null
      ? `The park rating dropped below ${threshold} — the scenario ended.`
      : 'The park rating fell too low — the scenario ended.';
  }
  return 'The scenario ended before every objective was met.';
}