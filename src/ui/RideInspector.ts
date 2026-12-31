/**
 * CoasterForge — floating non-modal frosted-glass Ride Inspector (Lane 3,
 * T4.3; M4 ride operations; T5.3 flat-ride inspection & pricing; T6.3 M6
 * breakdown banner; T8.3 ride POV camera toggle).
 *
 * A floating glass card over the diorama showing the live ride lifecycle
 * consumed from the locked `RideInspectorView` contract (implemented by
 * `CoasterOperations`): phase badge, queue / boarding / riding counts and
 * capacities, train state, circuit ratings, lifetime ride stats and ticket
 * fare, plus the booth-pair placement workflow (paired atomic placement with
 * R / click rotation instructions and connected-access guidance) and the
 * Open / Close ride + safe Undo / Clear track controls.
 *
 * T5.3 adds flat-ride inspection: when main.ts selects a flat ride by tile
 * (Inspect tool), the card switches to a flat-ride view — type, footprint,
 * facing, live phase/timers, queue, capacity, base + scenery-boosted ratings,
 * aggregate flat-ride totals and a Modern-Web-Guidance-compliant ticket-price
 * form (labelled native `<input type="number">` with min/max/step, applied on
 * form submit, never overwritten while the user is typing, with recovery
 * guidance for invalid values). With no flat ride selected the card renders
 * exactly the original coaster view.
 *
 * T8.3 adds the Ride POV camera toggle: a native `aria-pressed` button in
 * the ride-controls row that routes through `handlers.onPovToggled` (main.ts
 * calls `scene.camera.setRidePov(active)` and reflects the camera's live
 * `povActive` back through the snapshot). The button is hidden entirely
 * while the renderer camera does not expose the POV API (`povSupported`
 * false) and disabled until a circuit exists — except while POV is already
 * active, so it can always be switched off.
 *
 * T6.3 adds the truthful breakdown banner: when the ride currently displayed
 * has an active `BreakdownStatus` (from `StaffManager.getBreakdownStatus`), a
 * change-cached banner explains the failure kind, the repair state, the
 * assigned mechanic (or the honest "no mechanic dispatched" / "no mechanics
 * employed" guidance with the failsafe countdown) and the remaining repair /
 * auto-recovery seconds. Broken rides keep their existing honest phases
 * (coaster `'closed'`, flat `'idle'`) — the banner carries the M6 truth.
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
 *     placement results, price applications) are spoken, and those
 *     announcements are routed by main.ts through the existing polite
 *     `#hud-status` region.
 *
 * DOM writes happen only when a rendered value actually changes (change
 * cache), so the per-frame `update()` costs nothing steady-state.
 */

import {
  FLAT_RIDE_TICKET_PRICE_MAX,
  FLAT_RIDE_TICKET_PRICE_MIN,
  type BuildRotation,
  type BreakdownKind,
  type BreakdownStatus,
  type FlatRideEntity,
  type FlatRidePhase,
  type FlatRideStats,
  type GridPos,
  type RideInspectorView,
  type RidePhase,
  type TrackTelemetrySample,
} from '../core/types';
import { FLAT_RIDE_LABELS } from './HudOverlay';

/** Visible failure-kind names (also used by main.ts for announcements). */
export const BREAKDOWN_KIND_LABELS: Readonly<Record<BreakdownKind, string>> = {
  safety_cutout: 'safety cutout tripped',
  restraints_stuck: 'restraints stuck',
};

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
  /**
   * T5.3: the flat ride selected by tile (Inspect tool), or null for the
   * original coaster view. When non-null the card switches to flat-ride
   * mode (details + ticket-price form + remove).
   */
  readonly flatRide: FlatRideEntity | null;
  /** Aggregate flat-ride stats (live snapshot from FlatRideManager). */
  readonly flatRideStats: FlatRideStats;
  /**
   * T6.3: active breakdown status for the ride currently displayed (coaster
   * or the selected flat ride), or null when operational. Rendered as the
   * truthful breakdown banner; the card never fabricates repair state.
   */
  readonly breakdown: BreakdownStatus | null;
  /** T6.3: employed mechanics, for honest "no mechanic" guidance text. */
  readonly mechanicsEmployed: number;
  /**
   * M8 T8.3: true while the POV camera is following the lead car (mirrors
   * the renderer camera's `povActive`, surfaced by main.ts). Drives the
   * Ride POV toggle's `aria-pressed` state.
   */
  readonly povActive: boolean;
  /**
   * M8 T8.3: true when the renderer camera exposes `setRidePov` / `focusRide`
   * (T8.2). The Ride POV button stays hidden while false, so the UI never
   * offers a camera mode the build cannot run.
   */
  readonly povSupported: boolean;
  /**
   * M10 T10.3: deterministic speed/elevation/vertical-G samples for the
   * displayed coaster (from the locked `sampleTrackTelemetry` export).
   * Rendered as a non-color-only 2D SVG graph with a text summary. Omitted /
   * null / empty → the telemetry section hides.
   */
  readonly telemetry?: readonly TrackTelemetrySample[] | null;
  /**
   * M10 T10.3: live lead-car cumulative distance (world units along the
   * circuit) for the train marker on the telemetry graph; null/omitted hides
   * the marker (no train running).
   */
  readonly trainDistance?: number | null;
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
  /** T5.3: apply a validated whole-dollar ticket price to the selected ride. */
  onFlatRidePriceRequested(price: number): void;
  /** T5.3: remove the selected flat ride (frees its footprint). */
  onFlatRideRemove(): void;
  /** T5.3: leave flat-ride mode and show the coaster card again. */
  onFlatRideClosed(): void;
  /**
   * M8 T8.3: toggle the ride POV camera. main.ts routes the intent to
   * `scene.camera.setRidePov(active)` and reflects the live state back via
   * `RideInspectorSnapshot.povActive`.
   */
  onPovToggled(active: boolean): void;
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

const FLAT_PHASE_LABELS: Readonly<Record<FlatRidePhase, string>> = {
  idle: 'Idle',
  boarding: 'Boarding',
  cycling: 'Cycling',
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
  /** T6.3: truthful breakdown/mechanic banner (hidden while operational). */
  private readonly breakdownBanner: HTMLElement;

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
  /** M8 T8.3: Ride POV camera toggle (hidden while the camera lacks the API). */
  private readonly povButton: HTMLButtonElement;

  // --- M10 T10.3: speed & elevation telemetry graph -------------------------
  /** Coaster-only section; hidden in flat mode and while telemetry is empty. */
  private readonly telemetrySection: HTMLElement;
  private readonly telemetryDesc: SVGDescElement;
  private readonly telemetrySpeedLine: SVGPolylineElement;
  private readonly telemetryElevLine: SVGPolylineElement;
  private readonly telemetryMarker: SVGGElement;
  private readonly telemetryMarkerLine: SVGLineElement;
  private readonly telemetryMarkerDot: SVGCircleElement;
  private readonly telemetrySpeedMaxLabel: SVGTextElement;
  private readonly telemetryDistMaxLabel: SVGTextElement;
  private readonly telemetrySummary: HTMLElement;
  /** Cached plot scales for the current telemetry run (marker positioning). */
  private telemetryScale: {
    maxDist: number;
    maxSpeed: number;
    minEl: number;
    maxEl: number;
  } | null = null;
  private lastTelemetry: readonly TrackTelemetrySample[] | null = null;
  private lastTelemetryVisible: boolean | null = null;
  private lastTrainKey: string | null = null;

  // --- M5 flat-ride elements (T5.3; hidden unless a flat ride is selected) ---
  /** Coaster-only sections, hidden together while flat-ride mode is active. */
  private readonly coasterSections: HTMLElement[] = [];
  private readonly flatSection: HTMLElement;
  private readonly flatTypeValue: HTMLElement;
  private readonly flatPosValue: HTMLElement;
  private readonly flatFacingValue: HTMLElement;
  private readonly flatPhaseValue: HTMLElement;
  private readonly flatQueueValue: HTMLElement;
  private readonly flatCapacityValue: HTMLElement;
  private readonly flatCycleValue: HTMLElement;
  private readonly flatBaseExcitement: HTMLElement;
  private readonly flatBoostValue: HTMLElement;
  private readonly flatEffectiveExcitement: HTMLElement;
  private readonly flatIntensityValue: HTMLElement;
  private readonly flatNauseaValue: HTMLElement;
  private readonly flatBoardingsValue: HTMLElement;
  private readonly flatCyclesValue: HTMLElement;
  private readonly flatRidersValue: HTMLElement;
  private readonly flatAbortedValue: HTMLElement;
  private readonly flatRevenueValue: HTMLElement;
  private readonly flatLastCycleValue: HTMLElement;
  private readonly priceForm: HTMLFormElement;
  private readonly priceInput: HTMLInputElement;
  private priceDraftDirty = false;
  private readonly priceFeedback: HTMLElement;
  private readonly removeRideButton: HTMLButtonElement;
  private readonly showCoasterButton: HTMLButtonElement;

  /** Rendered-value cache: DOM writes happen only on change. */
  private lastVisible: boolean | null = null;
  /**
   * Post-M10 QA: narrow-viewport query — the card starts collapsed behind its
   * pill there (so the map centre stays hit-testable) and re-opens itself
   * automatically when a flat ride is selected or booth placement begins.
   */
  private readonly narrowQuery: MediaQueryList = window.matchMedia(
    '(max-width: 640px)',
  );
  /** Previous booth-placement activity (drives the auto-reveal above). */
  private lastBoothActive: boolean | null = null;
  private lastPhaseKey: string | null = null;
  private lastGuidanceKey: string | null = null;
  private lastOpsKey: string | null = null;
  private lastRatingsKey: string | null = null;
  private lastStatsKey: string | null = null;
  private lastBoothKey: string | null = null;
  private lastButtonKey: string | null = null;
  /** T6.3 breakdown banner cache. */
  private lastBreakdownKey: string | null = null;
  // T5.3 flat-ride caches.
  private lastFlatMode: boolean | null = null;
  private lastFlatId: number | null = null;
  private lastFlatOpsKey: string | null = null;
  private lastFlatRatingsKey: string | null = null;
  private lastFlatStatsKey: string | null = null;
  /** The ride the card currently renders (set by `update()`). */
  private currentFlatRide: FlatRideEntity | null = null;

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
    // Post-M10 QA: opening the HUD tools drawer collapses the card so the two
    // transient surfaces never stack over the map centre.
    document.addEventListener(
      'cf:hud-dock-drawer-opened',
      () => {
        if (this.lastVisible === true) this.setVisible(false, false);
      },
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

    // T6.3: truthful breakdown banner — only visible while the displayed ride
    // has an active breakdown status (broken_down / repairing). Change-cached;
    // never a live region (main.ts announces discrete events via #hud-status).
    this.breakdownBanner = document.createElement('p');
    this.breakdownBanner.className = 'ride-breakdown';
    this.breakdownBanner.hidden = true;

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

    // --- M10 T10.3: speed & elevation telemetry graph -------------------------
    // Deterministic full-run samples (locked `sampleTrackTelemetry`) plotted as
    // a 2D SVG line graph: solid line = speed (km/h), DASHED line = elevation
    // (m) — line style + labels, never color alone — plus a text summary that
    // serves as the semantic alternative, and a live train-position marker.
    const telemetry = this.buildTelemetrySection();
    this.telemetrySection = telemetry.section;
    this.telemetryDesc = telemetry.desc;
    this.telemetrySpeedLine = telemetry.speedLine;
    this.telemetryElevLine = telemetry.elevLine;
    this.telemetryMarker = telemetry.marker;
    this.telemetryMarkerLine = telemetry.markerLine;
    this.telemetryMarkerDot = telemetry.markerDot;
    this.telemetrySpeedMaxLabel = telemetry.speedMaxLabel;
    this.telemetryDistMaxLabel = telemetry.distMaxLabel;
    this.telemetrySummary = telemetry.summary;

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
    // M8 T8.3: Ride POV camera toggle — native aria-pressed button; the
    // pressed state mirrors the snapshot's `povActive` (camera truth) and
    // the click routes the intent through `onPovToggled`.
    this.povButton = this.makeButton('ride-pov', 'Ride POV', () =>
      this.handlers.onPovToggled(
        this.povButton.getAttribute('aria-pressed') !== 'true',
      ),
    );
    this.povButton.setAttribute('aria-pressed', 'false');
    this.povButton.title =
      'Follow the lead car with the in-ride POV camera (Esc exits)';
    this.povButton.hidden = true;
    const operatingActions = document.createElement('div');
    operatingActions.className = 'ride-actions';
    operatingActions.setAttribute('role', 'group');
    operatingActions.setAttribute('aria-label', 'Coaster operating controls');
    operatingActions.append(this.openButton, this.closeButton);
    actions.append(
      this.boothsButton,
      this.rotateButton,
      this.clearBoothsButton,
      this.undoButton,
      this.clearTrackButton,
      this.povButton,
    );

    boothSection.section.append(this.boothStatus, help, actions);

    // --- M5 flat-ride section (T5.3) ------------------------------------------
    // Hidden unless main.ts selected a flat ride by tile. Rendered inside the
    // same non-modal card; the coaster sections hide while it is shown.
    const flat = this.buildSection('Flat ride');
    this.flatTypeValue = this.addRow(flat.dl, 'Type');
    this.flatPosValue = this.addRow(flat.dl, 'Footprint');
    this.flatFacingValue = this.addRow(flat.dl, 'Facing');
    this.flatPhaseValue = this.addRow(flat.dl, 'Phase');
    this.flatQueueValue = this.addRow(flat.dl, 'Queue');
    this.flatCapacityValue = this.addRow(flat.dl, 'Capacity');
    this.flatCycleValue = this.addRow(flat.dl, 'Cycle');

    // Ticket-price form (Modern Web Guidance): labelled native numeric input
    // with min/max/step, applied on form submit (Enter or the Apply button),
    // never overwritten while the user is typing, with visible recovery
    // guidance for invalid values. The card itself carries no live region —
    // main.ts routes the applied-price announcement through `#hud-status`.
    const priceSection = this.buildSection('Ticket price');
    this.priceForm = document.createElement('form');
    this.priceForm.className = 'ride-price-form';
    this.priceForm.noValidate = true;
    const priceLabel = document.createElement('label');
    priceLabel.htmlFor = 'flat-ticket-price';
    priceLabel.textContent = `Ticket price ($, ${FLAT_RIDE_TICKET_PRICE_MIN}–${FLAT_RIDE_TICKET_PRICE_MAX})`;
    this.priceInput = document.createElement('input');
    this.priceInput.type = 'number';
    this.priceInput.id = 'flat-ticket-price';
    this.priceInput.name = 'ticket-price';
    this.priceInput.min = String(FLAT_RIDE_TICKET_PRICE_MIN);
    this.priceInput.max = String(FLAT_RIDE_TICKET_PRICE_MAX);
    this.priceInput.step = '1';
    this.priceInput.required = true;
    this.priceInput.inputMode = 'numeric';
    this.priceInput.autocomplete = 'off';
    this.priceInput.value = '10';
    const priceApply = document.createElement('button');
    priceApply.type = 'submit';
    priceApply.dataset.action = 'apply-flat-price';
    priceApply.textContent = 'Apply price';
    this.priceFeedback = document.createElement('p');
    this.priceFeedback.className = 'ride-price-feedback';
    this.priceFeedback.id = 'flat-ticket-price-feedback';
    this.priceInput.setAttribute('aria-describedby', this.priceFeedback.id);
    this.priceFeedback.dataset.state = 'info';
    this.priceFeedback.textContent =
      `Whole dollars per rider, $${FLAT_RIDE_TICKET_PRICE_MIN}–$${FLAT_RIDE_TICKET_PRICE_MAX}.`;
    this.priceForm.append(priceLabel, this.priceInput, priceApply, this.priceFeedback);
    this.priceForm.addEventListener(
      'submit',
      (event) => {
        event.preventDefault();
        this.submitFlatPrice();
      },
      listenerOptions,
    );
    // Clicking Apply blurs the input before submitting. Keep its draft until
    // submission or until the player inspects a different ride.
    this.priceInput.addEventListener('input', () => {
      this.priceDraftDirty = true;
      this.priceInput.removeAttribute('aria-invalid');
      this.setPriceFeedback('info', null);
    }, listenerOptions);
    priceSection.section.append(this.priceForm);

    const flatRatings = this.buildSection('Flat-ride ratings');
    this.flatBaseExcitement = this.addRow(flatRatings.dl, 'Base excitement');
    this.flatBoostValue = this.addRow(flatRatings.dl, 'Scenery boost');
    this.flatEffectiveExcitement = this.addRow(flatRatings.dl, 'Effective excitement');
    this.flatIntensityValue = this.addRow(flatRatings.dl, 'Intensity');
    this.flatNauseaValue = this.addRow(flatRatings.dl, 'Nausea');

    const flatStats = this.buildSection('Flat-ride totals (park-wide)');
    this.flatBoardingsValue = this.addRow(flatStats.dl, 'Boarded');
    this.flatCyclesValue = this.addRow(flatStats.dl, 'Cycles completed');
    this.flatRidersValue = this.addRow(flatStats.dl, 'Riders completed');
    this.flatAbortedValue = this.addRow(flatStats.dl, 'Released early');
    this.flatRevenueValue = this.addRow(flatStats.dl, 'Ticket revenue');
    this.flatLastCycleValue = this.addRow(flatStats.dl, 'Last cycle');

    const flatActions = document.createElement('div');
    flatActions.className = 'ride-actions';
    flatActions.setAttribute('role', 'group');
    flatActions.setAttribute('aria-label', 'Flat-ride controls');
    this.removeRideButton = this.makeButton('remove-flat-ride', 'Remove ride', () =>
      this.handlers.onFlatRideRemove(),
    );
    this.showCoasterButton = this.makeButton('show-coaster', 'Show coaster', () =>
      this.handlers.onFlatRideClosed(),
    );
    flatActions.append(this.removeRideButton, this.showCoasterButton);

    this.flatSection = document.createElement('div');
    this.flatSection.className = 'ride-flat';
    this.flatSection.hidden = true;
    this.flatSection.append(
      priceSection.section,
      flat.section,
      flatRatings.section,
      flatStats.section,
      flatActions,
    );

    this.coasterSections.push(
      operatingActions,
      ops.section,
      ratings.section,
      stats.section,
      this.telemetrySection,
      boothSection.section,
    );
    this.card.append(
      head,
      this.guidance,
      this.breakdownBanner,
      operatingActions,
      this.flatSection,
      ops.section,
      ratings.section,
      stats.section,
      this.telemetrySection,
      boothSection.section,
    );
    this.mount.root.replaceChildren(this.pill, this.card);

    // Post-M10 QA: on narrow viewports the card starts collapsed to its pill;
    // wide viewports keep the previous default (card visible, no focus steal).
    const startVisible = !this.narrowQuery.matches;
    this.lastVisible = startVisible;
    this.card.hidden = !startVisible;
    this.pill.hidden = startVisible;
    this.hideButton.setAttribute('aria-expanded', String(startVisible));
    this.pill.setAttribute('aria-expanded', String(startVisible));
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
    if (visible) {
      // Post-M10 QA: announce so the HUD can close its tools drawer — only one
      // transient surface should cover the map centre on narrow viewports.
      document.dispatchEvent(new CustomEvent('cf:ride-inspector-opened'));
    }
    if (!moveFocus) return;
    if (visible) {
      this.card.focus({ preventScroll: true });
    } else {
      this.pill.focus({ preventScroll: true });
    }
  }

  // --- Public API ---------------------------------------------------------------

  /** Whether the ride card (not the collapsed pill) is visible. */
  get visible(): boolean {
    return !this.card.hidden;
  }

  /**
   * Post-M10 QA: collapse the card to its pill without moving focus. main.ts
   * uses this while the coaster builder is open so the floating builder panel
   * and the inspector card never cover each other.
   */
  public collapse(): void {
    this.setVisible(false, false);
  }

  /**
   * QA-03 (docs/PLAYTHROUGH_QA.md): expand the card AND move focus onto it —
   * the visible next step offered by the coaster builder once a circuit
   * closes. Unlike `collapse()`, this is an explicit user request, so focus
   * lands on the now-visible card (never on a hidden control) and keyboard
   * players can tab straight into the ride controls. The pill click routes
   * through the same `setVisible(true, true)` path.
   */
  public reveal(): void {
    this.setVisible(true, true);
  }

  /**
   * Refresh the card from the latest snapshot. Called once per animation
   * frame; DOM is only touched when a displayed value changed. This method
   * never writes to a live region (per-frame stats stay silent).
   */
  update(state: RideInspectorSnapshot): void {
    if (this.lastVisible === null) this.setVisible(true, false);
    const view = state.view;
    const flat = state.flatRide;
    this.currentFlatRide = flat;

    // --- T5.3: flat-ride mode switch -----------------------------------------
    // Selecting a flat ride by tile swaps the card to flat-ride mode (the
    // coaster sections hide); deselecting restores the original coaster view.
    const flatMode = flat !== null;
    const flatId = flat === null ? null : flat.id;

    // Post-M10 QA: narrow viewports start with the card collapsed; selecting
    // a flat ride or entering booth placement re-opens it so its controls are
    // discoverable (the card is height-capped and scrolls, never covering the
    // map centre).
    if (this.lastVisible === false && this.narrowQuery.matches) {
      const flatJustSelected = flat !== null && this.lastFlatMode !== true;
      const boothJustStarted =
        state.booth.active && this.lastBoothActive !== true;
      if (flatJustSelected || boothJustStarted) this.setVisible(true, false);
    }
    this.lastBoothActive = state.booth.active;

    if (flatMode !== this.lastFlatMode || flatId !== this.lastFlatId) {
      this.lastFlatMode = flatMode;
      this.lastFlatId = flatId;
      this.flatSection.hidden = !flatMode;
      for (const section of this.coasterSections) section.hidden = flatMode;
      // Force a full re-render of whichever mode is now visible, and reset
      // the price field + feedback to the newly selected ride.
      this.lastFlatOpsKey = null;
      this.lastFlatRatingsKey = null;
      this.lastFlatStatsKey = null;
      this.lastPhaseKey = null;
      this.lastOpsKey = null;
      this.lastRatingsKey = null;
      this.lastStatsKey = null;
      this.lastBoothKey = null;
      this.lastButtonKey = null;
      this.lastBreakdownKey = null;
      this.card.scrollTop = 0;
      this.priceDraftDirty = false;
      this.priceInput.removeAttribute('aria-invalid');
      this.setPriceFeedback('info', null);
      this.syncPriceInput();
    }

    // --- Phase badge ------------------------------------------------------------
    if (flatMode && flat !== null) {
      const timer =
        flat.phase === 'boarding'
          ? flat.boardingTimer.toFixed(1)
          : flat.phase === 'cycling'
            ? flat.cycleTimer.toFixed(1)
            : '';
      const badgeKey = `flat|${flat.id}|${flat.phase}|${timer}`;
      if (badgeKey !== this.lastPhaseKey) {
        this.lastPhaseKey = badgeKey;
        this.phaseBadge.dataset.phase = flat.phase;
        this.phaseBadge.textContent =
          flat.phase === 'boarding'
            ? `Boarding · ${timer}s`
            : flat.phase === 'cycling'
              ? `Cycling · ${timer}s left`
              : FLAT_PHASE_LABELS.idle;
      }
    } else {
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
    }

    // --- T6.3: truthful breakdown banner ---------------------------------------
    // Shown only while the displayed ride has an active breakdown status. The
    // banner never claims a repair that the contract does not report.
    const bd = state.breakdown;
    if (bd === null) {
      if (!this.breakdownBanner.hidden) this.breakdownBanner.hidden = true;
      this.lastBreakdownKey = null;
    } else {
      const banner = this.buildBreakdownText(bd, state);
      if (banner.key !== this.lastBreakdownKey) {
        this.lastBreakdownKey = banner.key;
        this.breakdownBanner.hidden = false;
        this.breakdownBanner.dataset.state = banner.state;
        this.breakdownBanner.textContent = banner.text;
      }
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
      state.povSupported ? 1 : 0,
      state.povActive ? 1 : 0,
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
      // M8 T8.3: Ride POV toggle — hidden while the camera build lacks
      // setRidePov/focusRide; enabled once a circuit exists (and always
      // while POV is already active, so it can never trap the view).
      this.povButton.hidden = !state.povSupported;
      this.povButton.disabled =
        !state.povSupported || (state.nodeCount === 0 && !state.povActive);
      this.povButton.setAttribute('aria-pressed', String(state.povActive));
    }

    // --- T5.3: flat-ride values (only while flat-ride mode is active) ----------
    if (flatMode && flat !== null) {
      const ride = flat;
      const flatOpsKey = [
        ride.id,
        ride.type,
        ride.pos.x,
        ride.pos.z,
        ride.rotation,
        ride.phase,
        ride.boardingTimer.toFixed(1),
        ride.cycleTimer.toFixed(1),
        ride.queue.length,
        ride.queueCapacity,
        ride.capacity,
        ride.cycleSeconds,
        ride.boardingSeconds,
      ].join('|');
      if (flatOpsKey !== this.lastFlatOpsKey) {
        this.lastFlatOpsKey = flatOpsKey;
        this.flatTypeValue.textContent = FLAT_RIDE_LABELS[ride.type];
        this.flatPosValue.textContent = `(${ride.pos.x}, ${ride.pos.z}) · 2×2`;
        this.flatFacingValue.textContent = FACING_NAMES[ride.rotation];
        this.flatPhaseValue.textContent =
          ride.phase === 'boarding'
            ? `Boarding · ${ride.boardingTimer.toFixed(1)}s`
            : ride.phase === 'cycling'
              ? `Cycling · ${ride.cycleTimer.toFixed(1)}s left`
              : 'Idle';
        this.flatQueueValue.textContent = `${ride.queue.length} / ${ride.queueCapacity}`;
        this.flatCapacityValue.textContent = `${ride.capacity} riders per cycle`;
        this.flatCycleValue.textContent =
          `${ride.cycleSeconds.toFixed(0)}s ride + ${ride.boardingSeconds.toFixed(0)}s boarding`;
      }

      const flatRatingsKey = [
        ride.ratings.excitement.toFixed(2),
        ride.sceneryBoost.toFixed(2),
        ride.effectiveRatings.excitement.toFixed(2),
        ride.effectiveRatings.intensity.toFixed(2),
        ride.effectiveRatings.nausea.toFixed(2),
      ].join('|');
      if (flatRatingsKey !== this.lastFlatRatingsKey) {
        this.lastFlatRatingsKey = flatRatingsKey;
        this.flatBaseExcitement.textContent = ride.ratings.excitement.toFixed(1);
        this.flatBoostValue.textContent = `+${ride.sceneryBoost.toFixed(2)}`;
        this.flatEffectiveExcitement.textContent =
          ride.effectiveRatings.excitement.toFixed(1);
        this.flatIntensityValue.textContent =
          ride.effectiveRatings.intensity.toFixed(1);
        this.flatNauseaValue.textContent = ride.effectiveRatings.nausea.toFixed(1);
      }

      const s = state.flatRideStats;
      const flatStatsKey = [
        s.boardings,
        s.completedCycles,
        s.ridersCompleted,
        s.abortedRiders,
        s.revenue,
        s.lastCycleRiders,
        s.lastCycleDurationSeconds.toFixed(1),
      ].join('|');
      if (flatStatsKey !== this.lastFlatStatsKey) {
        this.lastFlatStatsKey = flatStatsKey;
        this.flatBoardingsValue.textContent = String(s.boardings);
        this.flatCyclesValue.textContent = String(s.completedCycles);
        this.flatRidersValue.textContent = String(s.ridersCompleted);
        this.flatAbortedValue.textContent = String(s.abortedRiders);
        this.flatRevenueValue.textContent = `$${s.revenue.toLocaleString('en-US')}`;
        this.flatLastCycleValue.textContent =
          s.lastCycleRiders === 0
            ? 'None yet'
            : `${s.lastCycleRiders} rider${s.lastCycleRiders === 1 ? '' : 's'} · ${s.lastCycleDurationSeconds.toFixed(1)} s`;
      }

      // Keep the price field in sync with the authoritative price — but only
      // while the user is NOT typing in it (never overwrite in-progress input).
      this.syncPriceInput();
    }

    // --- M10 T10.3: telemetry graph ------------------------------------------
    // Change-cached on the (immutable) samples array identity + train
    // distance; the section hides in flat mode or without samples.
    const telemetry = state.telemetry ?? null;
    const hasTelemetry = telemetry !== null && telemetry.length > 1;
    const telemetryVisible = hasTelemetry && !flatMode;
    if (telemetryVisible !== this.lastTelemetryVisible) {
      this.lastTelemetryVisible = telemetryVisible;
      this.telemetrySection.hidden = !telemetryVisible;
    }
    if (hasTelemetry && telemetry !== null && telemetry !== this.lastTelemetry) {
      this.renderTelemetry(telemetry);
    }
    const trainKey =
      state.trainDistance == null || flatMode
        ? 'none'
        : state.trainDistance.toFixed(2);
    if (trainKey !== this.lastTrainKey) {
      this.lastTrainKey = trainKey;
      this.updateTelemetryMarker(trainKey === 'none' ? null : Number(trainKey));
    }
  }

  // --- M10 T10.3: telemetry graph construction & rendering -------------------

  /** Plot box geometry (SVG user units). */
  private static readonly TEL_X0 = 30;
  private static readonly TEL_X1 = 272;
  private static readonly TEL_Y0 = 10;
  private static readonly TEL_Y1 = 92;

  /** Build the telemetry section skeleton (SVG + legend + text summary). */
  private buildTelemetrySection(): {
    section: HTMLElement;
    svg: SVGSVGElement;
    desc: SVGDescElement;
    speedLine: SVGPolylineElement;
    elevLine: SVGPolylineElement;
    marker: SVGGElement;
    markerLine: SVGLineElement;
    markerDot: SVGCircleElement;
    speedMaxLabel: SVGTextElement;
    distMaxLabel: SVGTextElement;
    summary: HTMLElement;
  } {
    const NS = 'http://www.w3.org/2000/svg';
    const section = document.createElement('div');
    section.className = 'ride-section';
    section.hidden = true;
    const heading = document.createElement('h3');
    heading.textContent = 'Speed & elevation telemetry';
    section.append(heading);

    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 280 122');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-labelledby', 'ride-telemetry-title ride-telemetry-desc');
    svg.classList.add('ride-telemetry-svg');
    const title = document.createElementNS(NS, 'title');
    title.id = 'ride-telemetry-title';
    title.textContent = 'Train speed and track elevation versus distance';
    const desc = document.createElementNS(NS, 'desc');
    desc.id = 'ride-telemetry-desc';
    desc.textContent = 'Telemetry graph — no samples yet.';

    // Horizontal gridlines (25% steps) — structural reference, not data.
    const grid = document.createElementNS(NS, 'g');
    grid.setAttribute('class', 'tel-grid');
    for (const f of [0, 0.25, 0.5, 0.75, 1]) {
      const y = RideInspector.TEL_Y1 - f * (RideInspector.TEL_Y1 - RideInspector.TEL_Y0);
      const line = document.createElementNS(NS, 'line');
      line.setAttribute('x1', String(RideInspector.TEL_X0));
      line.setAttribute('x2', String(RideInspector.TEL_X1));
      line.setAttribute('y1', String(y));
      line.setAttribute('y2', String(y));
      grid.append(line);
    }
    svg.append(grid, title, desc);

    // Speed = solid accent line; elevation = DASHED amber line (line style
    // distinguishes them without relying on color).
    const speedLine = document.createElementNS(NS, 'polyline');
    speedLine.setAttribute('class', 'tel-speed');
    speedLine.setAttribute('fill', 'none');
    const elevLine = document.createElementNS(NS, 'polyline');
    elevLine.setAttribute('class', 'tel-elev');
    elevLine.setAttribute('fill', 'none');
    elevLine.setAttribute('stroke-dasharray', '6 4');
    svg.append(speedLine, elevLine);

    // Live train-position marker (vertical rail + dot at the top rail).
    const marker = document.createElementNS(NS, 'g');
    marker.setAttribute('class', 'tel-train');
    marker.setAttribute('aria-hidden', 'true');
    marker.style.display = 'none';
    const markerLine = document.createElementNS(NS, 'line');
    markerLine.setAttribute('y1', String(RideInspector.TEL_Y0));
    markerLine.setAttribute('y2', String(RideInspector.TEL_Y1));
    const markerDot = document.createElementNS(NS, 'circle');
    markerDot.setAttribute('r', '3.4');
    markerDot.setAttribute('cy', String(RideInspector.TEL_Y0 + 2));
    marker.append(markerLine, markerDot);
    svg.append(marker);

    // Axis labels (text alternatives to the plotted curves).
    const speedMaxLabel = document.createElementNS(NS, 'text');
    speedMaxLabel.setAttribute('x', '2');
    speedMaxLabel.setAttribute('y', String(RideInspector.TEL_Y0 + 4));
    speedMaxLabel.setAttribute('class', 'tel-axis');
    speedMaxLabel.textContent = '';
    const distMaxLabel = document.createElementNS(NS, 'text');
    distMaxLabel.setAttribute('x', String(RideInspector.TEL_X1));
    distMaxLabel.setAttribute('y', '118');
    distMaxLabel.setAttribute('text-anchor', 'end');
    distMaxLabel.setAttribute('class', 'tel-axis');
    distMaxLabel.textContent = '';
    const distMinLabel = document.createElementNS(NS, 'text');
    distMinLabel.setAttribute('x', String(RideInspector.TEL_X0));
    distMinLabel.setAttribute('y', '118');
    distMinLabel.setAttribute('class', 'tel-axis');
    distMinLabel.textContent = '0 m';
    const zeroLabel = document.createElementNS(NS, 'text');
    zeroLabel.setAttribute('x', '2');
    zeroLabel.setAttribute('y', String(RideInspector.TEL_Y1 + 4));
    zeroLabel.setAttribute('class', 'tel-axis');
    zeroLabel.textContent = '0';
    svg.append(speedMaxLabel, distMaxLabel, distMinLabel, zeroLabel);

    // Legend: line-style swatches + explicit labels (non-color-only).
    const legend = document.createElement('p');
    legend.className = 'ride-telemetry-legend';
    const speedKey = document.createElement('span');
    speedKey.className = 'tel-key tel-key--speed';
    const speedKeyText = document.createElement('span');
    speedKeyText.textContent = 'Speed (km/h) — solid line';
    speedKey.append(speedKeyText);
    const elevKey = document.createElement('span');
    elevKey.className = 'tel-key tel-key--elev';
    const elevKeyText = document.createElement('span');
    elevKeyText.textContent = 'Elevation (m) — dashed line';
    elevKey.append(elevKeyText);
    legend.append(speedKey, elevKey);

    // Text summary — the semantic alternative to reading the graph.
    const summary = document.createElement('p');
    summary.className = 'ride-telemetry-summary';
    summary.textContent = 'No telemetry yet.';

    section.append(svg, legend, summary);
    return {
      section,
      svg,
      desc,
      speedLine,
      elevLine,
      marker,
      markerLine,
      markerDot,
      speedMaxLabel,
      distMaxLabel,
      summary,
    };
  }

  /** Replot both curves + labels for a fresh immutable samples array. */
  private renderTelemetry(samples: readonly TrackTelemetrySample[]): void {
    let maxDist = 0;
    let maxSpeed = 0;
    let minEl = Number.POSITIVE_INFINITY;
    let maxEl = Number.NEGATIVE_INFINITY;
    let maxG = Number.NEGATIVE_INFINITY;
    let minG = Number.POSITIVE_INFINITY;
    const speedPoints: string[] = [];
    const elevPoints: string[] = [];
    for (const s of samples) {
      if (s.distance > maxDist) maxDist = s.distance;
      if (s.speedKmh > maxSpeed) maxSpeed = s.speedKmh;
      if (s.elevation < minEl) minEl = s.elevation;
      if (s.elevation > maxEl) maxEl = s.elevation;
      if (s.verticalG > maxG) maxG = s.verticalG;
      if (s.verticalG < minG) minG = s.verticalG;
    }
    if (!Number.isFinite(minEl)) minEl = 0;
    if (!Number.isFinite(maxEl)) maxEl = 0;
    if (!Number.isFinite(maxG)) maxG = 0;
    if (!Number.isFinite(minG)) minG = 0;
    const elSpan = Math.max(0.001, maxEl - minEl);
    const speedSpan = Math.max(0.001, maxSpeed);
    const distSpan = Math.max(0.001, maxDist);
    this.telemetryScale = { maxDist, maxSpeed, minEl, maxEl };

    const x = (d: number): number =>
      RideInspector.TEL_X0 + (Math.min(distSpan, Math.max(0, d)) / distSpan) *
      (RideInspector.TEL_X1 - RideInspector.TEL_X0);
    const ySpeed = (v: number): number =>
      RideInspector.TEL_Y1 -
      (Math.min(speedSpan, Math.max(0, v)) / speedSpan) *
      (RideInspector.TEL_Y1 - RideInspector.TEL_Y0);
    const yElev = (v: number): number =>
      RideInspector.TEL_Y1 -
      ((Math.min(maxEl, Math.max(minEl, v)) - minEl) / elSpan) *
      (RideInspector.TEL_Y1 - RideInspector.TEL_Y0);

    for (const s of samples) {
      speedPoints.push(`${x(s.distance).toFixed(1)},${ySpeed(s.speedKmh).toFixed(1)}`);
      elevPoints.push(`${x(s.distance).toFixed(1)},${yElev(s.elevation).toFixed(1)}`);
    }
    this.telemetrySpeedLine.setAttribute('points', speedPoints.join(' '));
    this.telemetryElevLine.setAttribute('points', elevPoints.join(' '));
    this.telemetrySpeedMaxLabel.textContent = `${maxSpeed.toFixed(0)} km/h`;
    this.telemetryDistMaxLabel.textContent = `${maxDist.toFixed(0)} m`;

    const summaryText =
      `Run ${maxDist.toFixed(0)} m · top speed ${maxSpeed.toFixed(1)} km/h · ` +
      `elevation ${minEl.toFixed(1)}–${maxEl.toFixed(1)} m · ` +
      `vertical G ${maxG.toFixed(1)} peak / ${minG.toFixed(1)} min`;
    this.telemetrySummary.textContent = summaryText;
    this.telemetryDesc.textContent =
      `Telemetry over a ${maxDist.toFixed(0)} metre run. ${summaryText}. ` +
      'Solid line is speed, dashed line is elevation; the vertical marker shows the live train position.';

    // Force the marker to reposition against the new scale.
    this.lastTrainKey = null;
  }

  /** Move (or hide) the live train marker against the cached plot scale. */
  private updateTelemetryMarker(distance: number | null): void {
    const scale = this.telemetryScale;
    if (distance === null || scale === null || scale.maxDist <= 0) {
      this.telemetryMarker.style.display = 'none';
      return;
    }
    const clamped = Math.min(scale.maxDist, Math.max(0, distance));
    const px =
      RideInspector.TEL_X0 +
      (clamped / scale.maxDist) * (RideInspector.TEL_X1 - RideInspector.TEL_X0);
    this.telemetryMarkerLine.setAttribute('x1', px.toFixed(1));
    this.telemetryMarkerLine.setAttribute('x2', px.toFixed(1));
    this.telemetryMarkerDot.setAttribute('cx', px.toFixed(1));
    this.telemetryMarker.style.display = '';
  }

  // --- T5.3 ticket-price form helpers ------------------------------------------

  /**
   * Sync the authoritative ride price only when there is no unsubmitted
   * draft. Focus may move before a mouse or keyboard submit event.
   */
  private syncPriceInput(): void {
    const ride = this.currentFlatRide;
    if (ride === null) return;
    if (this.priceDraftDirty) return;
    const next = String(ride.ticketPrice);
    if (this.priceInput.value !== next) this.priceInput.value = next;
  }

  /** Form submit: validate, then route the applied price through handlers. */
  private submitFlatPrice(): void {
    const ride = this.currentFlatRide;
    if (ride === null) return;
    const raw = this.priceInput.value.trim();
    const price = Number(raw);
    const valid =
      raw !== '' &&
      Number.isFinite(price) &&
      Number.isInteger(price) &&
      price >= FLAT_RIDE_TICKET_PRICE_MIN &&
      price <= FLAT_RIDE_TICKET_PRICE_MAX;
    if (!valid) {
      this.priceInput.setAttribute('aria-invalid', 'true');
      this.setPriceFeedback(
        'error',
        `Enter a whole-dollar price from $${FLAT_RIDE_TICKET_PRICE_MIN} to $${FLAT_RIDE_TICKET_PRICE_MAX}.`,
      );
      this.priceInput.focus();
      return;
    }
    this.priceDraftDirty = false;
    this.priceInput.removeAttribute('aria-invalid');
    if (price === ride.ticketPrice) {
      this.setPriceFeedback('info', `Already $${price} per rider.`);
      return;
    }
    this.handlers.onFlatRidePriceRequested(price);
    this.setPriceFeedback('info', `Ticket price set to $${price} per rider.`);
  }

  private setPriceFeedback(
    state: 'info' | 'error',
    text: string | null,
  ): void {
    this.priceFeedback.dataset.state = state;
    this.priceFeedback.textContent =
      text ??
      `Whole dollars per rider, $${FLAT_RIDE_TICKET_PRICE_MIN}–$${FLAT_RIDE_TICKET_PRICE_MAX}.`;
  }

  // --- T6.3 breakdown banner helpers ------------------------------------------

  /**
   * Honest breakdown banner text for one active status: failure kind, repair
   * state, assigned mechanic (or the truthful "none dispatched" / "none
   * employed" guidance) and remaining repair / failsafe seconds.
   */
  private buildBreakdownText(
    bd: BreakdownStatus,
    state: RideInspectorSnapshot,
  ): { key: string; text: string; state: 'broken' | 'repairing' } {
    const kindLabel = BREAKDOWN_KIND_LABELS[bd.kind];
    const rideName =
      bd.rideKind === 'coaster'
        ? `Coaster #${bd.rideId}`
        : state.flatRide !== null && state.flatRide.id === bd.rideId
          ? `${FLAT_RIDE_LABELS[state.flatRide.type]} #${bd.rideId}`
          : `Flat ride #${bd.rideId}`;
    const repairSeconds = Math.ceil(bd.repairRemainingSeconds);
    const failsafeSeconds = Math.ceil(bd.autoRecoverRemainingSeconds);
    if (bd.state === 'repairing') {
      const mechanic =
        bd.mechanicId !== null ? `mechanic #${bd.mechanicId}` : 'a mechanic';
      return {
        key: `repairing|${bd.rideKind}|${bd.rideId}|${bd.kind}|${bd.mechanicId ?? ''}|${repairSeconds}`,
        text: `${rideName} repairing — ${kindLabel}: ${mechanic} is on site; about ${repairSeconds}s left.`,
        state: 'repairing',
      };
    }
    if (bd.mechanicId !== null) {
      return {
        key: `dispatched|${bd.rideKind}|${bd.rideId}|${bd.kind}|${bd.mechanicId}`,
        text: `${rideName} broken down — ${kindLabel}: mechanic #${bd.mechanicId} dispatched and walking to the repair tile.`,
        state: 'broken',
      };
    }
    if (state.mechanicsEmployed > 0) {
      return {
        key: `waiting|${bd.rideKind}|${bd.rideId}|${bd.kind}|${state.mechanicsEmployed}`,
        text: `${rideName} broken down — ${kindLabel}: no mechanic reachable yet; ${state.mechanicsEmployed} employed, dispatch pending.`,
        state: 'broken',
      };
    }
    return {
      key: `nofix|${bd.rideKind}|${bd.rideId}|${bd.kind}|${failsafeSeconds}`,
      text: `${rideName} broken down — ${kindLabel}: no mechanics employed. Hire one in Staff & thoughts, or wait for the failsafe auto-recovery (~${failsafeSeconds}s).`,
      state: 'broken',
    };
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
    // T5.3: flat-ride mode guidance (takes precedence over coaster guidance).
    if (state.flatRide !== null) {
      const ride = state.flatRide;
      return {
        key: `flat|${ride.id}|${ride.ticketPrice}`,
        text:
          `${FLAT_RIDE_LABELS[ride.type]} #${ride.id} at (${ride.pos.x}, ${ride.pos.z}) — ` +
          `guests queue at the entrance booth and pay the ticket price per rider ` +
          `($${FLAT_RIDE_TICKET_PRICE_MIN}–$${FLAT_RIDE_TICKET_PRICE_MAX}). Set the price below; ` +
          `'Show coaster' returns to the coaster card.`,
        state: 'info',
      };
    }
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