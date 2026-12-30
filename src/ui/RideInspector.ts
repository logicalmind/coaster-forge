/**
 * CoasterForge — floating non-modal frosted-glass Ride Inspector (Lane 3,
 * T4.3; M4 ride operations).
 *
 * A floating glass card over the diorama showing the live ride lifecycle
 * consumed from the locked `RideInspectorView` contract (implemented by
 * `CoasterOperations`): phase badge, queue / boarding / riding counts and
 * capacities, train state, circuit ratings, lifetime ride stats and ticket
 * fare, plus the booth-pair placement workflow (paired atomic placement with
 * R / click rotation instructions and connected-access guidance) and the
 * Open / Close ride + safe Undo / Clear track controls.
 *
 * Non-modal by design (Modern Web Guidance):
 *   • no focus trap, no `aria-modal`, no backdrop — the simulation keeps
 *     running and the diorama stays interactive around the card;
 *   • the overlay wrapper keeps `pointer-events: none` (inherited from the
 *     `.hud` wrapper); only the glass card and the collapsed pill button
 *     re-enable pointer input, so clicks fall through everywhere else;
 *   • native, visible-labelled `<button>` controls with `aria-pressed`
 *     toggles, `aria-keyshortcuts` on the R-rotatable control and a shared
 *     `:focus-visible` outline (style.css) for visible keyboard focus;
 *   • the card carries NO live region: per-frame stats update in place and
 *     are never announced; only discrete events (phase changes, booth
 *     placement results) are spoken, and those announcements are routed by
 *     main.ts through the existing polite `#hud-status` region.
 *
 * DOM writes happen only when a rendered value actually changes (change
 * cache), so the per-frame `update()` costs nothing steady-state.
 */

import type {
  BuildRotation,
  GridPos,
  RideInspectorView,
  RidePhase,
} from '../core/types';

/** Booth-placement workflow state owned by main.ts, rendered by the card. */
export interface BoothPlacementView {
  /** True while the inspector is collecting the two booth tiles. */
  readonly active: boolean;
  /** Which booth tile is being chosen next. */
  readonly step: 'entrance' | 'exit';
  /** Staged entrance tile (step 'exit' only), or null. */
  readonly entrancePos: GridPos | null;
  /** Facing of the entrance booth being placed. */
  readonly entranceRotation: BuildRotation;
  /** Facing of the exit booth being placed. */
  readonly exitRotation: BuildRotation;
  /** Validity of the hovered tile for the current step (false when off-map). */
  readonly hoverValid: boolean;
  /** Local blocker text for the hovered tile, or null when it looks fine. */
  readonly hoverBlocked: string | null;
}

/** Per-frame read-only snapshot handed to `update()`. */
export interface RideInspectorSnapshot {
  /** Live operations view (queue/boarding/riding/train/stats/booths). */
  readonly view: RideInspectorView;
  /** Authoritative `operations.canOpen()` result for the Open button. */
  readonly canOpen: boolean;
  /** Current builder chain length (Undo/Clear enabled state). */
  readonly nodeCount: number;
  /** Booth-placement workflow state. */
  readonly booth: BoothPlacementView;
}

/** User-intent callbacks routed back to the app (main.ts owns operations). */
export interface RideInspectorHandlers {
  onOpenRide(): void;
  onCloseRide(): void;
  /** Toggle the two-tile booth placement workflow on the map. */
  onBoothModeToggled(active: boolean): void;
  /** Rotate the booth facing of the current placement step (R / click). */
  onBoothRotateRequested(): void;
  /** Remove the placed booth pair (requires the closed phase). */
  onClearBooths(): void;
  /** Safe track undo (releases the ride + booths first when needed). */
  onUndoTrack(): void;
  /** Safe track clear (releases the ride + booths first when needed). */
  onClearTrack(): void;
}

/** DOM mount point declared in index.html. */
export interface RideInspectorMount {
  /** `<aside>` element that receives the floating card + collapsed pill. */
  root: HTMLElement;
}

const COMPASS: Readonly<Record<BuildRotation, string>> = {
  0: 'N',
  90: 'E',
  180: 'S',
  270: 'W',
};

const FACING_NAMES: Readonly<Record<BuildRotation, string>> = {
  0: 'north',
  90: 'east',
  180: 'south',
  270: 'west',
};

const PHASE_LABELS: Readonly<Record<RidePhase, string>> = {
  closed: 'Closed',
  open: 'Open',
  stalled: 'Stalled',
};

function facingLabel(rotation: BuildRotation): string {
  return `${COMPASS[rotation]} ${rotation}°`;
}

/**
 * The floating inspector card. Pure presentation: it renders a read-only
 * snapshot and routes button intents through `handlers`; it owns no
 * simulation truth and never mutates operations state.
 */
export class RideInspector {
  private readonly handlers: RideInspectorHandlers;
  private readonly abort = new AbortController();
  private readonly mount: RideInspectorMount;

  private readonly pill: HTMLButtonElement;
  private readonly card: HTMLElement;
  private readonly hideButton: HTMLButtonElement;
  private readonly phaseBadge: HTMLElement;
  private readonly guidance: HTMLElement;

  private readonly queueValue: HTMLElement;
  private readonly boardingValue: HTMLElement;
  private readonly ridingValue: HTMLElement;
  private readonly trainValue: HTMLElement;
  private readonly fareValue: HTMLElement;

  private readonly excitementValue: HTMLElement;
  private readonly intensityValue: HTMLElement;
  private readonly nauseaValue: HTMLElement;
  private readonly topSpeedValue: HTMLElement;
  private readonly dropValue: HTMLElement;
  private readonly airtimeValue: HTMLElement;
  private readonly lateralValue: HTMLElement;

  private readonly boardingsValue: HTMLElement;
  private readonly completedValue: HTMLElement;
  private readonly ridersValue: HTMLElement;
  private readonly abortedValue: HTMLElement;
  private readonly revenueValue: HTMLElement;
  private readonly stalledRunsValue: HTMLElement;
  private readonly lastCycleValue: HTMLElement;

  private readonly boothStatus: HTMLElement;
  private readonly openButton: HTMLButtonElement;
  private readonly closeButton: HTMLButtonElement;
  private readonly boothsButton: HTMLButtonElement;
  private readonly rotateButton: HTMLButtonElement;
  private readonly rotateValue: HTMLElement;
  private readonly clearBoothsButton: HTMLButtonElement;
  private readonly undoButton: HTMLButtonElement;
  private readonly clearTrackButton: HTMLButtonElement;

  /** Rendered-value cache: DOM writes happen only on change. */
  private lastVisible: boolean | null = null;
  private lastPhaseKey: string | null = null;
  private lastGuidanceKey: string | null = null;
  private lastOpsKey: string | null = null;
  private lastRatingsKey: string | null = null;
  private lastStatsKey: string | null = null;
  private lastBoothKey: string | null = null;
  private lastButtonKey: string | null = null;

  constructor(mount: RideInspectorMount, handlers: RideInspectorHandlers) {
    this.mount = mount;
    this.handlers = handlers;
    const listenerOptions = { signal: this.abort.signal };

    // Collapsed-state pill: keeps the inspector reachable without covering
    // the scene (hidden while the card is shown).
    this.pill = document.createElement('button');
    this.pill.type = 'button';
    this.pill.className = 'hud-bar ride-pill';
    this.pill.dataset.action = 'inspector-show';
    this.pill.setAttribute('aria-controls', 'ride-inspector-card');
    this.pill.setAttribute('aria-expanded', 'true');
    this.pill.textContent = 'Ride inspector';
    this.pill.hidden = true;
    this.pill.addEventListener(
      'click',
      () => this.setVisible(true, true),
      listenerOptions,
    );

    // Floating non-modal card (region landmark, no dialog semantics).
    this.card = document.createElement('section');
    this.card.className = 'hud-bar ride-inspector-card';
    this.card.id = 'ride-inspector-card';
    this.card.setAttribute('aria-labelledby', 'ride-inspector-title');
    this.card.tabIndex = -1;

    const head = document.createElement('header');
    head.className = 'ride-inspector-head';
    const title = document.createElement('h2');
    title.id = 'ride-inspector-title';
    title.textContent = 'Ride inspector';
    this.phaseBadge = document.createElement('span');
    this.phaseBadge.className = 'ride-phase';
    this.phaseBadge.dataset.phase = 'closed';
    this.phaseBadge.textContent = PHASE_LABELS.closed;
    this.hideButton = document.createElement('button');
    this.hideButton.type = 'button';
    this.hideButton.dataset.action = 'inspector-hide';
    this.hideButton.setAttribute('aria-controls', 'ride-inspector-card');
    this.hideButton.setAttribute('aria-expanded', 'true');
    this.hideButton.title = 'Hide the ride inspector';
    this.hideButton.textContent = 'Hide';
    this.hideButton.addEventListener(
      'click',
      () => this.setVisible(false, true),
      listenerOptions,
    );
    head.append(title, this.phaseBadge, this.hideButton);

    this.guidance = document.createElement('p');
    this.guidance.className = 'ride-guidance';
    this.guidance.dataset.state = 'info';
    this.guidance.textContent =
      'Build a closed coaster circuit to run it as a ride.';

    // --- Operations stats -----------------------------------------------------
    const ops = this.buildSection('Operations');
    this.queueValue = this.addRow(ops.dl, 'Queue');
    this.boardingValue = this.addRow(ops.dl, 'Boarding');
    this.ridingValue = this.addRow(ops.dl, 'Riding');
    this.trainValue = this.addRow(ops.dl, 'Train');
    this.fareValue = this.addRow(ops.dl, 'Ticket fare');

    // --- Ratings + measured stats ---------------------------------------------
    const ratings = this.buildSection('Ratings');
    this.excitementValue = this.addRow(ratings.dl, 'Excitement');
    this.intensityValue = this.addRow(ratings.dl, 'Intensity');
    this.nauseaValue = this.addRow(ratings.dl, 'Nausea');
    this.topSpeedValue = this.addRow(ratings.dl, 'Top speed');
    this.dropValue = this.addRow(ratings.dl, 'Biggest drop');
    this.airtimeValue = this.addRow(ratings.dl, 'Airtime');
    this.lateralValue = this.addRow(ratings.dl, 'Lateral G');

    // --- Lifetime ride stats ----------------------------------------------------
    const stats = this.buildSection('Ride totals');
    this.boardingsValue = this.addRow(stats.dl, 'Boarded');
    this.completedValue = this.addRow(stats.dl, 'Cycles completed');
    this.ridersValue = this.addRow(stats.dl, 'Riders finished');
    this.abortedValue = this.addRow(stats.dl, 'Released early');
    this.revenueValue = this.addRow(stats.dl, 'Ticket revenue');
    this.stalledRunsValue = this.addRow(stats.dl, 'Stalled runs');
    this.lastCycleValue = this.addRow(stats.dl, 'Last cycle');

    // --- Booths + controls ------------------------------------------------------
    const boothSection = this.buildSection('Entrance & exit');
    this.boothStatus = document.createElement('p');
    this.boothStatus.className = 'ride-booth-status';
    this.boothStatus.textContent = 'No booths placed.';
    const help = document.createElement('p');
    help.className = 'ride-booth-help';
    help.textContent =
      'Both booths are placed together as one pair: press R (or Rotate) to ' +
      'turn the booth, click the entrance tile, then the exit tile. Each ' +
      'booth must face a walkable path tile connected to the park entrance. ' +
      'Booths are free. Esc cancels.';

    const actions = document.createElement('div');
    actions.className = 'ride-actions';
    actions.setAttribute('role', 'group');
    actions.setAttribute('aria-label', 'Ride controls');

    this.openButton = this.makeButton('open-ride', 'Open ride', () =>
      this.handlers.onOpenRide(),
    );
    this.openButton.disabled = true;
    this.closeButton = this.makeButton('close-ride', 'Close ride', () =>
      this.handlers.onCloseRide(),
    );
    this.closeButton.disabled = true;
    this.boothsButton = this.makeButton('place-booths', 'Place booths', () =>
      this.handlers.onBoothModeToggled(
        this.boothsButton.getAttribute('aria-pressed') !== 'true',
      ),
    );
    this.boothsButton.setAttribute('aria-pressed', 'false');
    this.boothsButton.disabled = true;
    this.rotateButton = this.makeButton('rotate-booth', 'Rotate', () =>
      this.handlers.onBoothRotateRequested(),
    );
    this.rotateButton.setAttribute('aria-keyshortcuts', 'R');
    this.rotateButton.title = 'Rotate the booth being placed (R)';
    this.rotateButton.disabled = true;
    this.rotateValue = document.createElement('span');
    this.rotateValue.className = 'hud-rot-value';
    this.rotateValue.textContent = facingLabel(0);
    this.rotateButton.append(this.rotateValue);
    this.clearBoothsButton = this.makeButton('clear-booths', 'Clear booths', () =>
      this.handlers.onClearBooths(),
    );
    this.clearBoothsButton.disabled = true;
    this.undoButton = this.makeButton('undo-track', 'Undo track', () =>
      this.handlers.onUndoTrack(),
    );
    this.undoButton.setAttribute('aria-keyshortcuts', 'Control+Z');
    this.undoButton.title = 'Undo the last track piece (Ctrl+Z in coaster mode)';
    this.undoButton.disabled = true;
    this.clearTrackButton = this.makeButton('clear-track', 'Clear track', () =>
      this.handlers.onClearTrack(),
    );
    this.clearTrackButton.disabled = true;
    actions.append(
      this.openButton,
      this.closeButton,
      this.boothsButton,
      this.rotateButton,
      this.clearBoothsButton,
      this.undoButton,
      this.clearTrackButton,
    );

    boothSection.section.append(this.boothStatus, help, actions);
    this.card.append(head, this.guidance, ops.section, ratings.section, stats.section, boothSection.section);
    this.mount.root.replaceChildren(this.pill, this.card);
  }

  // --- Construction helpers ---------------------------------------------------

  private buildSection(heading: string): { section: HTMLElement; dl: HTMLElement } {
    const section = document.createElement('div');
    section.className = 'ride-section';
    const h3 = document.createElement('h3');
    h3.textContent = heading;
    const dl = document.createElement('dl');
    dl.className = 'ride-dl';
    section.append(h3, dl);
    return { section, dl };
  }

  /** Appends a `<dt>/<dd>` row to the `<dl>` and returns the `<dd>` value node. */
  private addRow(dl: HTMLElement, label: string): HTMLElement {
    const row = document.createElement('div');
    row.className = 'ride-row';
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = '—';
    row.append(dt, dd);
    dl.append(row);
    return dd;
  }

  private makeButton(
    action: string,
    label: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = action;
    button.textContent = label;
    button.addEventListener(
      'click',
      () => onClick(),
      { signal: this.abort.signal },
    );
    return button;
  }

  // --- Visibility (non-modal show/hide) ----------------------------------------

  private setVisible(visible: boolean, moveFocus: boolean): void {
    if (this.lastVisible === visible) return;
    this.lastVisible = visible;
    this.card.hidden = !visible;
    this.pill.hidden = visible;
    this.hideButton.setAttribute('aria-expanded', String(visible));
    this.pill.setAttribute('aria-expanded', String(visible));
    // Non-modal focus handling: never leave focus on a hidden control. The
    // initial frame reveals the card without stealing focus from the page.
    if (!moveFocus) return;
    if (visible) {
      this.card.focus({ preventScroll: true });
    } else {
      this.pill.focus({ preventScroll: true });
    }
  }

  // --- Public API ---------------------------------------------------------------

  /**
   * Refresh the card from the latest snapshot. Called once per animation
   * frame; DOM is only touched when a displayed value changed. This method
   * never writes to a live region (per-frame stats stay silent).
   */
  update(state: RideInspectorSnapshot): void {
    if (this.lastVisible === null) this.setVisible(true, false);
    const view = state.view;

    // --- Phase badge ------------------------------------------------------------
    const stalled = view.phase === 'stalled';
    const phaseKey = stalled
      ? `stalled|${view.stallRecoveryRemainingSeconds.toFixed(1)}`
      : view.phase;
    if (phaseKey !== this.lastPhaseKey) {
      this.lastPhaseKey = phaseKey;
      this.phaseBadge.dataset.phase = view.phase;
      this.phaseBadge.textContent = stalled
        ? `Stalled · recovering ${view.stallRecoveryRemainingSeconds.toFixed(1)}s`
        : PHASE_LABELS[view.phase];
    }

    // --- Guidance row (workflow instructions / status) ---------------------------
    const guidance = this.buildGuidance(state);
    if (guidance.key !== this.lastGuidanceKey) {
      this.lastGuidanceKey = guidance.key;
      this.guidance.textContent = guidance.text;
      this.guidance.dataset.state = guidance.state;
    }

    // --- Operations stats ----------------------------------------------------------
    const opsKey = [
      view.queueLength,
      view.queueCapacity,
      view.boardingCount,
      view.boardingCapacity,
      view.boardingBatchId ?? '',
      view.boardingRemainingSeconds.toFixed(1),
      view.ridingCount,
      view.ridingBatchId ?? '',
      view.train?.state ?? 'none',
      view.train ? (view.train.speed * 10).toFixed(0) : '',
      view.ticketPrice,
    ].join('|');
    if (opsKey !== this.lastOpsKey) {
      this.lastOpsKey = opsKey;
      this.queueValue.textContent = `${view.queueLength} / ${view.queueCapacity}`;
      this.boardingValue.textContent =
        view.boardingCount > 0 || view.boardingBatchId !== null
          ? `${view.boardingCount} / ${view.boardingCapacity} · staging ${view.boardingRemainingSeconds.toFixed(1)}s`
          : `0 / ${view.boardingCapacity}`;
      this.ridingValue.textContent = `${view.ridingCount} / ${view.boardingCapacity}`;
      this.trainValue.textContent =
        view.train === null
          ? 'No train'
          : view.train.state === 'running'
            ? `Running · ${view.train.speed.toFixed(1)} m/s`
            : view.train.state;
      this.fareValue.textContent = `$${view.ticketPrice} per rider`;
    }

    // --- Ratings + measured stats ---------------------------------------------------
    const coaster = view.coaster;
    const ratings = coaster !== null ? coaster.ratings : null;
    const ratingsKey =
      ratings === null
        ? ''
        : [
            ratings.excitement.toFixed(2),
            ratings.intensity.toFixed(2),
            ratings.nausea.toFixed(2),
            ratings.maxSpeed.toFixed(1),
            ratings.maxDrop.toFixed(1),
            ratings.airtimeSeconds.toFixed(2),
            ratings.maxLateralG.toFixed(2),
          ].join('|');
    if (ratingsKey !== this.lastRatingsKey) {
      this.lastRatingsKey = ratingsKey;
      if (ratings === null) {
        const placeholder = '—';
        this.excitementValue.textContent = placeholder;
        this.intensityValue.textContent = placeholder;
        this.nauseaValue.textContent = placeholder;
        this.topSpeedValue.textContent = placeholder;
        this.dropValue.textContent = placeholder;
        this.airtimeValue.textContent = placeholder;
        this.lateralValue.textContent = placeholder;
      } else {
        this.excitementValue.textContent = ratings.excitement.toFixed(1);
        this.intensityValue.textContent = ratings.intensity.toFixed(1);
        this.nauseaValue.textContent = ratings.nausea.toFixed(1);
        this.topSpeedValue.textContent = `${ratings.maxSpeed.toFixed(1)} m/s`;
        this.dropValue.textContent = `${ratings.maxDrop.toFixed(1)} m`;
        this.airtimeValue.textContent = `${ratings.airtimeSeconds.toFixed(2)} s`;
        this.lateralValue.textContent = `${ratings.maxLateralG.toFixed(2)} g`;
      }
    }

    // --- Lifetime ride stats ----------------------------------------------------------
    const s = view.stats;
    const statsKey = [
      s.boardings,
      s.completedRides,
      s.ridersCompleted,
      s.abortedRiders,
      s.revenue,
      s.stalledRuns,
      s.lastRideRiders,
      s.lastRideDurationSeconds.toFixed(1),
    ].join('|');
    if (statsKey !== this.lastStatsKey) {
      this.lastStatsKey = statsKey;
      this.boardingsValue.textContent = String(s.boardings);
      this.completedValue.textContent = String(s.completedRides);
      this.ridersValue.textContent = String(s.ridersCompleted);
      this.abortedValue.textContent = String(s.abortedRiders);
      this.revenueValue.textContent = `$${s.revenue.toLocaleString('en-US')}`;
      this.stalledRunsValue.textContent = String(s.stalledRuns);
      this.lastCycleValue.textContent =
        s.lastRideStats === null
          ? 'None yet'
          : `${s.lastRideRiders} rider${s.lastRideRiders === 1 ? '' : 's'} · ${s.lastRideDurationSeconds.toFixed(1)} s`;
    }

    // --- Booth status + control availability ------------------------------------------
    const booth = state.booth;
    const pair = view.entranceExit;
    const boothKey = [
      pair === null ? 'none' : `${pair.id}`,
      booth.active ? `${booth.step}` : '',
      booth.entrancePos === null ? '' : `${booth.entrancePos.x},${booth.entrancePos.z}`,
      booth.entranceRotation,
      booth.exitRotation,
    ].join('|');
    if (boothKey !== this.lastBoothKey) {
      this.lastBoothKey = boothKey;
      if (pair !== null) {
        this.boothStatus.textContent =
          `Entrance (${pair.entrance.pos.x}, ${pair.entrance.pos.z}) facing ` +
          `${FACING_NAMES[pair.entrance.rotation]} · exit (${pair.exit.pos.x}, ${pair.exit.pos.z}) ` +
          `facing ${FACING_NAMES[pair.exit.rotation]} · access tiles connect to the park path.`;
      } else if (view.rideId !== null) {
        this.boothStatus.textContent =
          booth.active && booth.step === 'exit' && booth.entrancePos !== null
            ? `Entrance staged at (${booth.entrancePos.x}, ${booth.entrancePos.z}) facing ${facingLabel(booth.entranceRotation)} — now choose the exit tile.`
            : `Ride #${view.rideId} has no booths yet — both place together.`;
      } else {
        this.boothStatus.textContent = 'No booths placed.';
      }
      const activeRotation =
        booth.step === 'entrance' ? booth.entranceRotation : booth.exitRotation;
      this.rotateValue.textContent = facingLabel(activeRotation);
    }

    const buttonKey = [
      state.canOpen ? 1 : 0,
      view.phase,
      pair === null ? 0 : 1,
      view.rideId ?? '',
      booth.active ? 1 : 0,
      state.nodeCount,
    ].join('|');
    if (buttonKey !== this.lastButtonKey) {
      this.lastButtonKey = buttonKey;
      this.openButton.disabled = !state.canOpen;
      this.closeButton.disabled = view.phase === 'closed';
      this.boothsButton.disabled =
        view.rideId === null || view.phase !== 'closed' || pair !== null;
      this.boothsButton.setAttribute(
        'aria-pressed',
        String(booth.active),
      );
      this.boothsButton.textContent = booth.active ? 'Cancel placement' : 'Place booths';
      this.rotateButton.disabled = !booth.active;
      this.clearBoothsButton.disabled = pair === null || view.phase !== 'closed';
      this.undoButton.disabled = state.nodeCount === 0;
      this.clearTrackButton.disabled = state.nodeCount === 0;
    }
  }

  /**
   * Visible guidance: booth-placement instructions while placing, otherwise a
   * one-line lifecycle status. Kept out of live regions by design.
   */
  private buildGuidance(state: RideInspectorSnapshot): {
    key: string;
    text: string;
    state: 'info' | 'error';
  } {
    const view = state.view;
    const booth = state.booth;
    if (booth.active) {
      if (booth.step === 'entrance') {
        const text =
          `Step 1 of 2 — click the entrance tile. R or Rotate turns the booth ` +
          `(now ${facingLabel(booth.entranceRotation)}); it must face a walkable ` +
          `path tile connected to the park entrance.`;
        const blocked = booth.hoverBlocked !== null;
        return {
          key: `entrance|${text}|${booth.hoverBlocked ?? ''}`,
          text: blocked ? `${text} ${booth.hoverBlocked as string}` : text,
          state: blocked ? 'error' : 'info',
        };
      }
      const entrance =
        booth.entrancePos !== null
          ? `(${booth.entrancePos.x}, ${booth.entrancePos.z})`
          : '—';
      const text =
        `Step 2 of 2 — entrance staged at ${entrance} facing ` +
        `${facingLabel(booth.entranceRotation)}; click the exit tile. Both ` +
        `booths place together or not at all.`;
      if (booth.hoverValid && booth.hoverBlocked === null) {
        return { key: `exit|ready`, text: `${text} Ready — click to place both.`, state: 'info' };
      }
      if (booth.hoverBlocked !== null) {
        return {
          key: `exit|blocked|${booth.hoverBlocked}`,
          text: `${text} ${booth.hoverBlocked}`,
          state: 'error',
        };
      }
      return { key: `exit|${text}`, text, state: 'info' };
    }
    if (view.entranceExit !== null) {
      if (view.phase === 'open') {
        return {
          key: 'open',
          text: 'Ride open — guests are invited, queued, boarded and dispatched automatically.',
          state: 'info',
        };
      }
      if (view.phase === 'stalled') {
        return {
          key: `stalled|${view.stallRecoveryRemainingSeconds.toFixed(1)}`,
          text: `Train stalled — riders released; recovery in ${view.stallRecoveryRemainingSeconds.toFixed(1)}s while the queue waits.`,
          state: 'error',
        };
      }
      return {
        key: 'closed-ready',
        text: 'Booths placed — open the ride to invite guests ($10 ticket per rider).',
        state: 'info',
      };
    }
    if (view.rideId !== null) {
      return {
        key: 'booths-needed',
        text: 'Place the entrance and exit booths (free) to open this ride.',
        state: 'info',
      };
    }
    if (state.nodeCount > 0) {
      return {
        key: 'building',
        text: 'Keep building — close the circuit to operate it as a ride.',
        state: 'info',
      };
    }
    return {
      key: 'idle',
      text: 'Build a closed coaster circuit to run it as a ride.',
      state: 'info',
    };
  }

  /** Remove all listeners and built DOM (used on teardown / hot reload). */
  dispose(): void {
    this.abort.abort();
    this.mount.root.replaceChildren();
  }
}