/**
 * CoasterForge — visible build guidance (Milestone "Guided Ride Building",
 * ticket UX-3; AGENTS.md §2 Lane 3, §3 toy-box style).
 *
 * A persistent, non-modal frosted-glass panel that makes the guided build
 * flows readable without outside help:
 *
 *  - FLAT-RIDE mode: ride name + cost + facing + one short instruction, a
 *    live candidate line (tile, ✓ ready / ✗ blocked with the reason and ONE
 *    next action — "Move away from the water", "Add a path on the marked
 *    square", …), a touch-only **Build** confirm button (tap a spot, then
 *    tap Build — preview before charging) and the quick Rotate / Cancel
 *    controls (never shortcut-only).
 *  - BOOTH mode: the "1. Add entrance → 2. Add exit → 3. Open ride"
 *    checklist, the staged-entrance summary, legal-spot suggestion chips
 *    (nearest legal tiles, capped), and the same Rotate / Cancel controls.
 *  - CHECKLIST mode (finished track, booths not started / placed): the same
 *    checklist with **Add entrance** or the primary **Open ride** action.
 *
 * Presentation only: every fact (checks, costs, suggestions) is pushed in by
 * `src/main.ts`; the component mutates nothing and announces nothing —
 * discrete outcomes go through the app's polite live region, never this
 * panel (hover changes would flood it). DOM writes are change-cached via a
 * per-section signature, and the whole panel hides (`hidden`) outside the
 * guided flows.
 *
 * Accessibility: plain-language text always accompanies the ✓/✗ marks and
 * ready/blocked colors (shape + text, never color alone); every control is a
 * native button ≥ 44 px with a visible label and `aria-keyshortcuts`; the
 * checklist uses `aria-current="step"`; the wrapper keeps pointer
 * passthrough (`.hud` rule) and only the panel accepts input.
 */

import type { BuildRotation, FlatRideType, GridPos } from '../core/types';
import type { PlacementBlock } from '../core/grid/PlacementFeedback';

/** Spoken facing names per `BuildRotation` (0° = north = −Z), shared wording. */
export const GUIDANCE_FACING_NAMES: Readonly<Record<BuildRotation, string>> = {
  0: 'north',
  90: 'east',
  180: 'south',
  270: 'west',
};

/** Player-facing explanation for one placement block reason. */
export interface PlacementBlockText {
  /** What is wrong, in plain language. */
  readonly message: string;
  /** Exactly one short next action. */
  readonly action: string;
}

const BLOCK_TEXT_FLAT: Readonly<Record<PlacementBlock, PlacementBlockText>> = {
  'outside-park': {
    message: 'That spot is outside the park.',
    action: 'Pick a tile inside the park.',
  },
  water: {
    message: 'That tile is water.',
    action: 'Move away from the water.',
  },
  occupied: {
    message: 'Something already stands there.',
    action: 'Pick an empty tile.',
  },
  'missing-path': {
    message: 'No path at the marked access square.',
    action: 'Add a path on the marked square.',
  },
  'disconnected-path': {
    message: 'That path is not connected to the park gate.',
    action: 'Connect this path to the park gate.',
  },
  'same-booth-tile': {
    message: 'The entrance and exit need different tiles.',
    action: 'Choose a different tile for the second booth.',
  },
  unavailable: {
    message: 'That spot is not available right now.',
    action: 'Try another spot.',
  },
};

const BLOCK_TEXT_BOOTH: Readonly<Record<PlacementBlock, PlacementBlockText>> = {
  ...BLOCK_TEXT_FLAT,
  occupied: {
    message: 'Booth tiles need empty ground.',
    action: 'Pick an empty tile.',
  },
  'missing-path': {
    message: 'The booth must face a walkable path tile.',
    action: 'Add a path on the marked square.',
  },
};

/**
 * Reason → (message, one next action) for the guidance line and the polite
 * announcements. `kind` only swaps the wording that differs between flat
 * rides and booths — the rule text stays one source per lane.
 */
export function describePlacementBlock(
  reason: PlacementBlock,
  kind: 'flat-ride' | 'booth',
): PlacementBlockText {
  return kind === 'booth' ? BLOCK_TEXT_BOOTH[reason] : BLOCK_TEXT_FLAT[reason];
}

// -----------------------------------------------------------------------------
// State pushed in by main.ts (change-cached inside `update`).
// -----------------------------------------------------------------------------

/** Ready / blocked / idle styling + glyph state for the candidate line. */
export type GuidanceLineState = 'idle' | 'ready' | 'blocked';

/** One composed status line (shape glyph + color are applied from `state`). */
export interface GuidanceLine {
  readonly state: GuidanceLineState;
  readonly text: string;
}

/** Persistent note under the line: last blocked reason or success flash. */
export interface GuidanceNote {
  readonly kind: 'blocked' | 'success';
  readonly text: string;
}

/** One legal suggested booth spot (nearest-first, capped by main.ts). */
export interface BoothSuggestion {
  readonly pos: GridPos;
  readonly rotation: BuildRotation;
}

export interface BuildGuidanceFlatState {
  readonly label: string;
  readonly cost: number;
  /** Spoken facing of the current build rotation ("north"…"west"). */
  readonly facing: string;
  /** True while the ride is research-locked (line explains R&D instead). */
  readonly locked: boolean;
  readonly instruction: string;
  /** Live candidate line; null when no candidate exists yet. */
  readonly line: GuidanceLine | null;
  readonly note: GuidanceNote | null;
  /** Touch flow: a spot is staged — show the Build confirm button. */
  readonly showBuild: boolean;
  readonly buildLabel: string;
  readonly offerPath: boolean;
  readonly pathDetour: boolean;
}

export interface BuildGuidanceBoothState {
  /** True while the two-tile booth placement is actively staged. */
  readonly active: boolean;
  /** Checklist stage when not active: booths missing vs pair placed. */
  readonly stage: 'booths' | 'placed';
  /**
   * UX-3 follow-up ("Build a path" detour): the exhausted-suggestions note
   * offered the Path tool, the player took it — the checklist stage is kept
   * while the Path tool owns the map, and the panel offers the way back to
   * booth placement. False while booth placement is staged or the detour was
   * dismissed.
   */
  readonly pathDetour: boolean;
  /** Direct, priced placement of the marked legal tile beside the gate. */
  readonly starterPathLabel: string | null;
  readonly step: 'entrance' | 'exit';
  /** Staged entrance tile (kept visible as a staged preview on step 2). */
  readonly entrancePos: GridPos | null;
  readonly suggestions: readonly BoothSuggestion[];
  /** True when no legal spot was found — the panel explains the path rule. */
  readonly suggestionsExhausted: boolean;
  readonly canOpen: boolean;
  readonly rideOpen: boolean;
  readonly line: GuidanceLine | null;
  readonly note: GuidanceNote | null;
}

export interface BuildGuidanceState {
  /** null → the whole panel hides (no guided flow active). */
  readonly mode: 'flat' | 'booth' | null;
  readonly flat: BuildGuidanceFlatState | null;
  readonly booth: BuildGuidanceBoothState | null;
}

export interface BuildGuidanceHandlers {
  /** Rotate control / R key. */
  onRotateRequested(): void;
  /** Cancel control / Esc key — removes ghost/staging without placing. */
  onCancelRequested(): void;
  /** Touch-only Build confirm (tap a spot, then tap Build). */
  onConfirmBuildRequested(): void;
  /** A suggestion chip was picked (index into the pushed suggestion list). */
  onSuggestionPicked(index: number): void;
  /** Checklist "Add entrance" — starts the booth workflow. */
  onStartBoothsRequested(): void;
  /** Primary "Open ride" action once the booth pair is placed. */
  onOpenRideRequested(): void;
  /**
   * Exhausted-suggestions note: switch to the Path tool directly (the
   * checklist stage survives; the player builds a path toward the track).
   */
  onBuildPathRequested(): void;
  /** Path detour: return to booth placement ("Back to coaster setup"). */
  onBackToCoasterSetupRequested(): void;
}

export class BuildGuidance {
  private readonly panel: HTMLElement;
  private readonly title: HTMLElement;
  private readonly instruction: HTMLElement;
  private readonly checklist: HTMLElement;
  private readonly checklistSteps: Readonly<Record<string, HTMLElement>>;
  private readonly line: HTMLElement;
  private readonly lineMark: HTMLElement;
  private readonly lineText: HTMLElement;
  private readonly note: HTMLElement;
  private readonly suggestionsWrap: HTMLElement;
  private readonly suggestionsList: HTMLElement;
  private readonly buildButton: HTMLButtonElement;
  private readonly startButton: HTMLButtonElement;
  private readonly openButton: HTMLButtonElement;
  /** Exhausted-suggestions detour: activate the Path tool (labelled action). */
  private readonly pathButton: HTMLButtonElement;
  /** Detour: return to booth placement once a path is connected. */
  private readonly backButton: HTMLButtonElement;
  private readonly rotateButton: HTMLButtonElement;

  /** Last rendered signature per section — DOM writes happen on change only. */
  private modeSig: string | null = null;
  private flatSig: string | null = null;
  private boothSig: string | null = null;
  private suggestionSig: string | null = null;

  constructor(
    root: HTMLElement,
    private readonly handlers: BuildGuidanceHandlers,
  ) {
    this.panel = document.createElement('section');
    this.panel.className = 'build-guidance';
    this.panel.setAttribute('role', 'group');
    this.panel.setAttribute('aria-label', 'Build guidance');
    this.panel.hidden = true;

    const head = document.createElement('div');
    head.className = 'bg-head';
    this.title = document.createElement('p');
    this.title.className = 'bg-title';
    this.title.dataset.hud = 'guidance-title';
    this.instruction = document.createElement('p');
    this.instruction.className = 'bg-instruction';
    this.instruction.dataset.hud = 'guidance-instruction';
    head.append(this.title, this.instruction);

    // --- Checklist: 1. Add entrance → 2. Add exit → 3. Open ride -------------
    this.checklist = document.createElement('ol');
    this.checklist.className = 'bg-checklist';
    this.checklist.dataset.hud = 'guidance-checklist';
    this.checklist.hidden = true;
    const steps: ReadonlyArray<[string, string]> = [
      ['entrance', '1. Add entrance'],
      ['exit', '2. Add exit'],
      ['open', '3. Open ride'],
    ];
    const stepEls: Record<string, HTMLElement> = {};
    for (const [key, label] of steps) {
      const item = document.createElement('li');
      item.className = 'bg-step';
      item.dataset.bgStep = key;
      const mark = document.createElement('span');
      mark.className = 'bg-step-mark';
      mark.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span');
      text.textContent = label;
      item.append(mark, text);
      this.checklist.append(item);
      stepEls[key] = item;
    }
    this.checklistSteps = stepEls;

    // --- Candidate line: ✓/✗ glyph + color + text (never color alone) --------
    this.line = document.createElement('p');
    this.line.className = 'bg-line';
    this.line.dataset.hud = 'guidance-line';
    this.line.dataset.state = 'idle';
    this.lineMark = document.createElement('span');
    this.lineMark.className = 'bg-line-mark';
    this.lineMark.setAttribute('aria-hidden', 'true');
    this.lineText = document.createElement('span');
    this.lineText.className = 'bg-line-text';
    this.lineText.dataset.hud = 'guidance-line-text';
    this.line.append(this.lineMark, this.lineText);

    // --- Persistent note (last blocked reason / success confirmation) --------
    this.note = document.createElement('p');
    this.note.className = 'bg-note';
    this.note.dataset.hud = 'guidance-note';
    this.note.hidden = true;

    // --- Suggestion chips (legal booth spots, capped) -------------------------
    this.suggestionsWrap = document.createElement('div');
    this.suggestionsWrap.className = 'bg-suggestions';
    this.suggestionsWrap.dataset.hud = 'guidance-suggestions';
    this.suggestionsWrap.hidden = true;
    const suggestionsLabel = document.createElement('p');
    suggestionsLabel.className = 'bg-suggestions-label';
    suggestionsLabel.textContent = 'Suggested spots — click one:';
    this.suggestionsList = document.createElement('div');
    this.suggestionsList.className = 'bg-suggestion-list';
    this.suggestionsList.setAttribute('role', 'group');
    this.suggestionsList.setAttribute('aria-label', 'Suggested booth spots');
    this.suggestionsWrap.append(suggestionsLabel, this.suggestionsList);

    // --- Quick controls (never shortcut-only; ≥44px via CSS) ------------------
    const actions = document.createElement('div');
    actions.className = 'bg-actions';
    this.buildButton = this.makeButton(
      'bg-btn bg-build',
      'guidance-build',
      'Build',
      undefined, // touch-only confirm — no keyboard shortcut to advertise
      () => this.handlers.onConfirmBuildRequested(),
    );
    this.buildButton.hidden = true;
    this.startButton = this.makeButton(
      'bg-btn bg-start',
      'guidance-start-booths',
      'Add entrance',
      undefined,
      () => this.handlers.onStartBoothsRequested(),
    );
    this.startButton.hidden = true;
    this.openButton = this.makeButton(
      'bg-btn bg-open',
      'guidance-open-ride',
      'Open ride',
      undefined,
      () => this.handlers.onOpenRideRequested(),
    );
    this.openButton.hidden = true;
    // UX-3 follow-up: "Build a path" is a DIRECT labelled action from the
    // exhausted-suggestions note — no hidden tool-hunt required. Shown only
    // while the detour note is up; "Back to coaster setup" replaces it (and
    // "Add entrance") for the duration of the detour.
    this.pathButton = this.makeButton(
      'bg-btn bg-path',
      'guidance-build-path',
      'Build a path',
      undefined,
      () => this.handlers.onBuildPathRequested(),
    );
    this.pathButton.hidden = true;
    this.backButton = this.makeButton(
      'bg-btn bg-back',
      'guidance-back-to-coaster',
      'Back to coaster setup',
      undefined,
      () => this.handlers.onBackToCoasterSetupRequested(),
    );
    this.backButton.hidden = true;
    this.rotateButton = this.makeButton(
      'bg-btn',
      'guidance-rotate',
      'Rotate',
      'R',
      () => this.handlers.onRotateRequested(),
    );
    const cancelButton = this.makeButton(
      'bg-btn',
      'guidance-cancel',
      'Cancel',
      'Escape',
      () => this.handlers.onCancelRequested(),
    );
    actions.append(
      this.buildButton,
      this.startButton,
      this.openButton,
      this.pathButton,
      this.backButton,
      this.rotateButton,
      cancelButton,
    );

    this.panel.append(
      head,
      this.checklist,
      this.line,
      this.note,
      this.suggestionsWrap,
      actions,
    );
    root.append(this.panel);

    // UX-3 follow-up (pointer passthrough): the panel's chrome is inert —
    // only its buttons take pointer input (see style.css). When the CSS
    // height clamp actually truncates the panel (tall-dock relocation),
    // `data-overflowing` lets the panel scroll and re-take pointer input for
    // the scroll gesture. The clamp only applies while the panel is visible,
    // so re-check on panel resize AND after every DOM write (update below):
    // content growth inside a capped box does not resize the box itself.
    const overflowObserver = new ResizeObserver(() => this.syncOverflow());
    overflowObserver.observe(this.panel);
  }

  /** Flip `data-overflowing` while the clamped panel's content is truncated. */
  private syncOverflow(): void {
    const overflowing =
      !this.panel.hidden && this.panel.scrollHeight > this.panel.clientHeight + 1;
    const current = this.panel.getAttribute('data-overflowing') === 'true';
    if (overflowing === current) return;
    if (overflowing) this.panel.setAttribute('data-overflowing', 'true');
    else this.panel.removeAttribute('data-overflowing');
  }

  private makeButton(
    className: string,
    hudKey: string,
    label: string,
    keyShortcut: string | undefined,
    onClick: () => void,
  ): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.dataset.hud = hudKey;
    button.textContent = label;
    if (keyShortcut !== undefined) {
      button.setAttribute('aria-keyshortcuts', keyShortcut);
    }
    button.addEventListener('click', onClick);
    return button;
  }

  /**
   * Push one guidance frame. Every section is signature-cached: unchanged
   * sections never touch the DOM, so per-frame calls are cheap and the panel
   * never flickers.
   */
  update(state: BuildGuidanceState): void {
    const mode = state.mode;
    const modeSig = mode === null ? 'hidden' : mode;
    if (modeSig !== this.modeSig) {
      this.modeSig = modeSig;
      this.panel.hidden = mode === null;
      // Hide the flat-ride-only controls when leaving flat mode so a stale
      // Build button can never linger over the booth checklist.
      if (mode !== 'flat') {
        this.buildButton.hidden = true;
        this.flatSig = null;
      }
      if (mode !== 'booth') {
        this.pathButton.hidden = true;
        this.backButton.hidden = true;
        this.boothSig = null;
        this.suggestionSig = null;
      }
      this.syncOverflow();
    }
    if (mode === null) return;
    let wrote = false;
    if (mode === 'flat' && state.flat !== null) wrote = this.updateFlat(state.flat);
    if (mode === 'booth' && state.booth !== null) wrote = this.updateBooth(state.booth);
    if (wrote) this.syncOverflow();
  }

  private updateFlat(flat: BuildGuidanceFlatState): boolean {
    const sig = [
      flat.label,
      flat.cost,
      flat.facing,
      flat.locked,
      flat.instruction,
      flat.line?.state ?? '-',
      flat.line?.text ?? '-',
      flat.note?.kind ?? '-',
      flat.note?.text ?? '-',
      flat.showBuild,
      flat.buildLabel,
      flat.offerPath,
      flat.pathDetour,
    ].join('|');
    if (sig === this.flatSig) return false;
    this.flatSig = sig;

    this.title.textContent =
      `${flat.label} — $${flat.cost.toLocaleString('en-US')} — facing ${flat.facing}`;
    this.instruction.textContent = flat.instruction;
    this.checklist.hidden = true;
    this.renderLine(flat.line);
    this.renderNote(flat.note);
    this.suggestionsWrap.hidden = true;
    this.buildButton.hidden = !flat.showBuild;
    this.buildButton.textContent = flat.buildLabel;
    this.startButton.hidden = true;
    this.openButton.hidden = true;
    this.pathButton.hidden = !flat.offerPath;
    this.backButton.hidden = !flat.pathDetour;
    this.backButton.textContent = `Back to ${flat.label}`;
    this.rotateButton.hidden = flat.pathDetour;
    return true;
  }

  private updateBooth(booth: BuildGuidanceBoothState): boolean {
    const sig = [
      booth.active,
      booth.stage,
      booth.pathDetour,
      booth.starterPathLabel ?? '-',
      booth.step,
      booth.entrancePos === null ? '-' : `${booth.entrancePos.x},${booth.entrancePos.z}`,
      booth.suggestionsExhausted,
      booth.canOpen,
      booth.rideOpen,
      booth.line?.state ?? '-',
      booth.line?.text ?? '-',
      booth.note?.kind ?? '-',
      booth.note?.text ?? '-',
    ].join('|');
    if (sig === this.boothSig) return false;
    this.boothSig = sig;

    const detour = booth.pathDetour && !booth.active && booth.stage === 'booths';
    this.title.textContent = 'Open the coaster';
    this.instruction.textContent = detour
      ? 'Build a footpath from the park gate. Leave empty squares beside it for the booths.'
      : booth.active
        ? booth.step === 'entrance'
          ? 'Step 1 of 3: click the entrance tile — or pick a suggested spot below.'
          : 'Step 2 of 3: click the exit tile — both booths place together. The entrance stays staged until then.'
        : booth.stage === 'placed'
          ? 'Both booths are placed — open the ride when you are ready.'
          : 'The track is finished. Add the entrance and exit booths, then open the ride.';

    // Checklist step marks: ✓ done, ▸ current, ○ upcoming (shape + text).
    this.checklist.hidden = false;
    const entranceDone =
      booth.entrancePos !== null || booth.stage === 'placed';
    const exitDone = booth.stage === 'placed';
    const openDone = booth.rideOpen;
    const currentStep = booth.active
      ? booth.step
      : booth.stage === 'placed' && !booth.rideOpen
        ? 'open'
        : 'entrance';
    this.renderStep('entrance', entranceDone, currentStep === 'entrance');
    this.renderStep('exit', exitDone, currentStep === 'exit');
    this.renderStep('open', openDone, currentStep === 'open');

    this.renderLine(booth.line);
    this.renderNote(booth.note);

    // Suggestions render only while actively choosing (both steps) and the
    // list is signature-cached separately so chips never rebuild on line churn.
    const showSuggestions = booth.active && !booth.suggestionsExhausted;
    this.suggestionsWrap.hidden = !showSuggestions;
    if (showSuggestions) this.renderSuggestions(booth.suggestions);
    else this.suggestionSig = null;

    this.buildButton.hidden = !detour || booth.starterPathLabel === null;
    if (booth.starterPathLabel !== null) this.buildButton.textContent = booth.starterPathLabel;
    // Checklist primaries: "Add entrance" before the pair, "Open ride" after.
    // The detour swaps "Add entrance" for "Back to coaster setup".
    this.startButton.hidden = booth.active || booth.stage !== 'booths' || detour;
    this.pathButton.hidden = !(booth.active && booth.suggestionsExhausted);
    this.backButton.hidden = !detour;
    this.backButton.textContent = 'Back to coaster setup';
    this.openButton.hidden =
      booth.active || booth.stage !== 'placed' || !booth.canOpen;
    // Rotate has no meaning while the Path tool owns the map (facing belongs
    // to booth placement) — hide it for the detour instead of shipping a
    // dead button.
    this.rotateButton.hidden = detour;
    return true;
  }

  private renderStep(
    key: string,
    done: boolean,
    current: boolean,
  ): void {
    const item = this.checklistSteps[key];
    if (item === undefined) return;
    const mark = item.firstElementChild;
    if (mark !== null) {
      mark.textContent = done ? '✓' : current ? '▸' : '○';
    }
    item.dataset.done = done ? 'true' : 'false';
    if (current) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  }

  private renderLine(line: GuidanceLine | null): void {
    if (line === null) {
      this.line.dataset.state = 'idle';
      this.lineMark.textContent = '·';
      this.lineText.textContent = 'Point at a tile — or use the arrow keys — to preview.';
      return;
    }
    this.line.dataset.state = line.state;
    this.lineMark.textContent =
      line.state === 'ready' ? '✓' : line.state === 'blocked' ? '✗' : '·';
    this.lineText.textContent = line.text;
  }

  private renderNote(note: GuidanceNote | null): void {
    if (note === null) {
      this.note.hidden = true;
      this.note.textContent = '';
      this.note.dataset.kind = '';
      return;
    }
    this.note.hidden = false;
    this.note.dataset.kind = note.kind;
    this.note.textContent = note.text;
  }

  private renderSuggestions(suggestions: readonly BoothSuggestion[]): void {
    const sig = suggestions
      .map((s) => `${s.pos.x},${s.pos.z},${s.rotation}`)
      .join(';');
    if (sig === this.suggestionSig) return;
    this.suggestionSig = sig;
    this.suggestionsList.replaceChildren();
    suggestions.forEach((suggestion, index) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'bg-suggestion';
      chip.dataset.hud = 'guidance-suggestion';
      const facing = GUIDANCE_FACING_NAMES[suggestion.rotation];
      chip.textContent = `${suggestion.pos.x}, ${suggestion.pos.z} · faces ${facing}`;
      chip.setAttribute(
        'aria-label',
        `Suggested booth spot ${suggestion.pos.x}, ${suggestion.pos.z}, facing ${facing}`,
      );
      chip.addEventListener('click', () => this.handlers.onSuggestionPicked(index));
      this.suggestionsList.append(chip);
    });
  }
}

/** True for the three flat-ride dock tools (shared wording helper). */
export function isFlatRideToolValue(
  tool: string,
): tool is FlatRideType {
  return (
    tool === 'ferris_wheel' ||
    tool === 'swing_carousel' ||
    tool === 'drop_tower'
  );
}