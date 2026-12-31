/**
 * T10.3 — the onboarding guide (Lane 3, Milestone 10).
 *
 * Four interactive, dismissible steps teaching the core loop: pan/zoom,
 * paths & stalls, coaster building, and guests & money. The card is a
 * frosted-glass panel inside a `pointer-events: none` wrapper — it never
 * blocks scene input elsewhere on screen, never pauses the simulation, and
 * never traps focus (non-blocking by design). Explicit "Skip tour" and close
 * (×) buttons on every step.
 *
 * Persistence: completion + current step live in localStorage under
 * `coasterforge:tutorial:v1`. Every storage access is wrapped in try/catch —
 * in private mode or with storage disabled the guide still works, it just
 * won't remember (resilient, never throws).
 *
 * Smoke-test safety: the root mounts AFTER every existing HUD root in
 * index.html, so legacy `buttons.nth(i)` selectors keep hitting the speed
 * controls, and the card uses `data-tutorial` attributes (never the
 * `data-action` namespace). Its position (bottom-left, above the dock) stays
 * clear of the canvas-center click point used by e2e/smoke.spec.ts.
 */

export interface TutorialGuideHandlers {
  /** Guide finished or skipped — caller may persist/announce. */
  onTutorialClosed(completed: boolean): void;
}

interface TutorialStep {
  readonly title: string;
  readonly body: string;
}

const TUTORIAL_STEPS: readonly TutorialStep[] = [
  {
    title: 'Welcome to your park',
    body:
      'Drag with the right mouse button (or WASD) to pan, Q / E to rotate, and scroll ' +
      'or pinch to zoom. Press Space to pause the simulation at any time — the park ' +
      'only changes while time flows.',
  },
  {
    title: 'Paths & stalls first',
    body:
      'Guests need footpaths: pick Path and start beside the park gate. Click tiles that touch side to side ($15 each). ' +
      'Page Up / Page Down (or the − / + deck buttons) lift the path over water or ' +
      'uneven ground. Stalls ($300) must face a path tile from their front side.',
  },
  {
    title: 'Build a coaster',
    body:
      'Open Coaster, place the station piece first, then loops, turns and lifts until the ' +
      'circuit closes. Add the entrance and exit booths, then open the ride. The ride ' +
      'inspector graphs live speed & elevation telemetry and tracks every train.',
  },
  {
    title: 'Guests & money',
    body:
      'With Inspect, click a flat ride to set its ticket price, or click a guest to read ' +
      'their needs and recent thoughts. Finances shows cash, the admission fee, loans and ' +
      'marketing; Research unlocks new track pieces. Save & Load keep your park safe.',
  },
];

const STORAGE_KEY = 'coasterforge:tutorial:v1';

interface TutorialState {
  done: boolean;
  step: number;
}

/** Resilient localStorage access — never throws (private mode / disabled). */
function readState(): TutorialState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return { done: false, step: 0 };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return { done: false, step: 0 };
    const record = parsed as { done?: unknown; step?: unknown };
    const step =
      typeof record.step === 'number' &&
      Number.isFinite(record.step) &&
      record.step >= 0 &&
      record.step < TUTORIAL_STEPS.length
        ? Math.floor(record.step)
        : 0;
    return { done: record.done === true, step };
  } catch {
    return { done: false, step: 0 };
  }
}

function writeState(state: TutorialState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage unavailable (private mode etc.) — the guide still works, it
    // just will not persist between sessions.
  }
}

export class TutorialGuide {
  readonly root: HTMLElement;
  private readonly handlers: TutorialGuideHandlers;

  private readonly card: HTMLElement;
  private readonly titleValue: HTMLElement;
  private readonly counterValue: HTMLElement;
  private readonly bodyValue: HTMLElement;
  private readonly dots: HTMLElement;
  private readonly prevButton: HTMLButtonElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly skipButton: HTMLButtonElement;

  private step = 0;

  constructor(
    mount: HTMLElement,
    handlers: TutorialGuideHandlers,
  ) {
    this.handlers = handlers;

    const card = document.createElement('section');
    card.className = 'hud-bar tutorial-card';
    card.id = 'tutorial-card';
    card.hidden = true;
    card.tabIndex = -1;
    card.setAttribute('aria-label', 'CoasterForge onboarding guide');

    const header = document.createElement('div');
    header.className = 'tutorial-head';
    const heading = document.createElement('h2');
    heading.textContent = 'How to play';
    this.counterValue = document.createElement('span');
    this.counterValue.className = 'tutorial-counter';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'hud-button tutorial-close';
    close.dataset.tutorial = 'close';
    close.setAttribute('aria-label', 'Close the guide');
    close.textContent = '×';
    close.addEventListener('click', () => this.finish(false));
    header.append(heading, this.counterValue, close);

    this.titleValue = document.createElement('h3');
    this.titleValue.className = 'tutorial-title';
    this.bodyValue = document.createElement('p');
    this.bodyValue.className = 'tutorial-body';

    const footer = document.createElement('div');
    footer.className = 'tutorial-foot';
    this.skipButton = document.createElement('button');
    this.skipButton.type = 'button';
    this.skipButton.className = 'hud-button';
    this.skipButton.dataset.tutorial = 'skip';
    this.skipButton.textContent = 'Skip tour';
    this.skipButton.addEventListener('click', () => this.finish(false));

    this.prevButton = document.createElement('button');
    this.prevButton.type = 'button';
    this.prevButton.className = 'hud-button';
    this.prevButton.dataset.tutorial = 'prev';
    this.prevButton.textContent = 'Back';
    this.prevButton.addEventListener('click', () => this.goTo(this.step - 1));

    this.nextButton = document.createElement('button');
    this.nextButton.type = 'button';
    this.nextButton.className = 'hud-button hud-button--primary';
    this.nextButton.dataset.tutorial = 'next';
    this.nextButton.addEventListener('click', () => {
      if (this.step === TUTORIAL_STEPS.length - 1) this.finish(true);
      else this.goTo(this.step + 1);
    });

    this.dots = document.createElement('div');
    this.dots.className = 'tutorial-dots';
    this.dots.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < TUTORIAL_STEPS.length; i += 1) {
      const dot = document.createElement('span');
      dot.className = 'tutorial-dot';
      this.dots.append(dot);
    }

    footer.append(this.skipButton, this.dots, this.prevButton, this.nextButton);
    card.append(header, this.titleValue, this.bodyValue, footer);
    this.card = card;
    this.root = mount;
    mount.replaceChildren(card);

    const stored = readState();
    this.step = stored.step;
    this.render();
  }

  /** True once the tour was completed or skipped (persisted). */
  get completed(): boolean {
    return readState().done;
  }

  /** True while the card is visible. */
  get visible(): boolean {
    return !this.card.hidden;
  }

  /** Open the guide on the first step (first run) or the stored step. */
  maybeShowOnFirstRun(): boolean {
    const stored = readState();
    if (stored.done) return false;
    this.step = stored.step;
    this.render();
    this.card.hidden = false;
    return true;
  }

  /** Open the guide from the top-bar Guide button. */
  show(): void {
    const stored = readState();
    this.step = stored.done ? 0 : stored.step;
    this.render();
    this.card.hidden = false;
    this.nextButton.focus();
  }

  hide(): void {
    this.card.hidden = true;
  }

  private goTo(step: number): void {
    this.step = Math.min(TUTORIAL_STEPS.length - 1, Math.max(0, step));
    writeState({ done: false, step: this.step });
    this.render();
  }

  private finish(completed: boolean): void {
    writeState({ done: true, step: 0 });
    this.card.hidden = true;
    this.handlers.onTutorialClosed(completed);
  }

  private render(): void {
    const step = TUTORIAL_STEPS[this.step];
    this.titleValue.textContent = step.title;
    this.bodyValue.textContent = step.body;
    this.counterValue.textContent = `Step ${this.step + 1} of ${TUTORIAL_STEPS.length}`;
    this.prevButton.disabled = this.step === 0;
    this.nextButton.textContent =
      this.step === TUTORIAL_STEPS.length - 1 ? 'Finish' : 'Next';
    const dots = this.dots.children;
    for (let i = 0; i < dots.length; i += 1) {
      (dots[i] as HTMLElement).dataset.active = String(i === this.step);
    }
  }
}