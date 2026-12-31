/**
 * CoasterForge — Frosted-glass HUD overlay (Lane 3, T1.3; M2 build tools T2.3;
 * M3 coaster builder dock T3.3; M4 ride operations T4.3; M5 park expansion
 * T5.3; M6 park rating badge & staff drawer toggle T6.3; M8 audio controls
 * T8.3; M9 finances button + builder Blueprints tab T9.3).
 *
 * Builds and maintains the glass panels declared in `index.html`:
 *   • top bar  — Cash / Guests / Park Rating (0–999) stat chips + Pause / 1× /
 *                3× speed buttons + the Staff & Guest Thoughts drawer toggle
 *                (native disclosure button with `aria-expanded` / `aria-controls`;
 *                the drawer itself is owned by `src/ui/StaffPanel.ts`)
 *                + M9 T9.3 Finances & Marketing dialog trigger (native
 *                `<dialog>`, owned by `src/ui/FinanceModal.ts`)
 *                + M8 T8.3 audio controls: a native mute toggle and a native
 *                labeled master-volume `<input type="range">` (accent-colored,
 *                focus-visible). The group is revealed by `setAudioControls()`
 *                only when the SoundEngine reports Web Audio support.
 *   • dock     — categorized build tools over the closed M5 tool union:
 *                Terrain (Inspect / Raise / Lower), Park builds (Path $15 +
 *                Burger / Drinks / Restroom $300), Flat rides (ferris wheel /
 *                swing carousel / drop tower), Scenery (pine / oak / fountain
 *                / bench / lamp) + the Coaster builder toggle + the build
 *                orientation indicator (R cycles 0° → 90° → 180° → 270°;
 *                also rotates flat rides and benches/scenery before placing)
 *   • coaster panel (M3/M5, shown while the coaster builder is active) —
 *                accessible palette over the closed `TrackPieceKind` union
 *                (the seven legacy pieces plus Bank left / Bank right /
 *                Brakes / vertical loop), next tile/heading guidance,
 *                invalid-placement status, circuit ratings, test-train state,
 *                and Undo / Clear / Run-test controls.
 *                M9 T9.3 adds a two-tab structure — 'Track pieces' (the
 *                palette above) and 'Blueprints' (one toggle button per
 *                locked catalog blueprint with its exact estimated cost, plus
 *                a rotate control exposing the R key) — with the guidance row
 *                and chips repurposed for the live blueprint preview verdict
 *                (cost, calibrated ratings, exact placement-error cause).
 *
 * The overlay is pure presentation: it owns no simulation truth. `main.ts`
 * feeds it a read-only `HudCoasterState` snapshot each frame via `update()`
 * (a Lane-3 widening of the locked `CoasterParkState` with the live builder
 * placement hint and current placement error); DOM writes only happen when a
 * rendered value actually changes (no per-frame churn). Discrete user-facing
 * events (tool/speed/orientation/piece switches, rejected edits) are announced
 * through a polite live region — never every frame.
 *
 * Accessibility (Modern Web Guidance):
 *   • semantic landmarks (`<header>` / `<footer>`) with labelled toolbars;
 *   • native `<button type="button">` elements with visible text labels and
 *     `aria-pressed` toggle state; the rotate control exposes
 *     `aria-keyshortcuts="R"` so its keyboard alternate is discoverable;
 *   • decorative inline SVG icons are `aria-hidden="true"`;
 *   • ≥44px hit targets and `:focus-visible` outlines live in `style.css`;
 *   • disabled Undo/Clear buttons use the native `disabled` attribute.
 */

import {
  BUILD_TOOL_COSTS,
  COASTER_PIECE_KINDS,
  EXPANSION_BUILD_TOOL_COSTS,
  EXPANSION_BUILD_TOOL_MODES,
  PATH_ELEVATION_COST_PER_LEVEL,
  SIM_SPEEDS,
  TERRAIN_BRUSH_DEFAULT_SIZE,
  TERRAIN_BRUSH_SIZES,
  TERRAIN_EDIT_COST,
  VERTICAL_LOOP_MIN_ENTRY_SPEED,
} from '../core/types';
import type { CoasterRideabilityIssue } from '../core/coaster/CoasterBuilder';
import type {
  AudioEvent,
  BlueprintId,
  BlueprintPlacementError,
  BuildRotation,
  CoasterBlueprint,
  CoasterParkState,
  CoasterPickerState,
  CoasterRatings,
  ExpansionBuildToolMode,
  FlatRideType,
  ScenarioView,
  SceneryType,
  SimSpeed,
  TerrainBrushSize,
  TrackPieceKind,
  TrackPieceType,
  TrackPlacementError,
  TrackPlacementHint,
} from '../core/types';
import {
  formatObjectiveMetric,
  formatMonths,
  formatSecondsClock,
} from './ScenarioModal';

/** DOM mount points declared in index.html. */
export interface HudMount {
  /** `<header>` element that receives the top stat/speed bar. */
  top: HTMLElement;
  /** `<footer>` element that receives the bottom tool dock. */
  bottom: HTMLElement;
  /** Visually-hidden `role="status"` live region for announcements. */
  status: HTMLElement;
}

/**
 * M5 coaster picker state: the locked `CoasterPickerState` with the selected
 * piece narrowed to the closed `TrackPieceKind` union (T5.3 palette), so HUD
 * labels stay exhaustive over every placeable kind.
 */
export interface HudCoasterPickerState extends CoasterPickerState {
  readonly pieceType: TrackPieceKind;
}

/** One selectable coaster unit shown in the builder's coaster switcher. */
export interface HudCoasterFleetItem {
  readonly unitId: number;
  readonly label: string;
  readonly status: string;
  readonly active: boolean;
}

/**
 * Lane-3 HUD input state: the locked M3 `CoasterParkState` widened for M5 —
 * `toolMode` uses the closed `ExpansionBuildToolMode` union (T5.3 dock) and
 * the coaster picker uses the closed `TrackPieceKind` union — plus next-tile
 * guidance and placement feedback. Every other `CoasterParkState` field keeps its
 * original meaning.
 */
export interface HudCoasterState
  extends Omit<CoasterParkState, 'toolMode' | 'coaster'> {
  /** Selected dock tool over the closed M5 tool union. */
  toolMode: ExpansionBuildToolMode;
  /** Coaster picker state with the closed-union piece selection. */
  coaster: HudCoasterPickerState;
  /** Expected next placement for an open non-empty chain; null when empty/closed. */
  readonly placementHint: TrackPlacementHint | null;
  /** True while a valid piece is previewed on the marked square. */
  readonly placementReady: boolean;
  /** A provisional draft warning or a failed full-circuit test. */
  readonly rideabilityFeedback: {
    readonly issue: CoasterRideabilityIssue;
    readonly blocking: boolean;
  } | null;
  /** Contextual instructions for the free path tool, separate from detours. */
  readonly pathCoach: string | null;
  readonly terrainCoach: { readonly text: string; readonly blocked: boolean } | null;
  /** Current invalid-placement reason (hover preview or last refused click), or null. */
  readonly placementError: TrackPlacementError | null;
  /**
   * T4.3: true while the ride lifecycle is NOT in the 'closed' phase (open or
   * stalled). The free M3 test run only exists while closed — operations
   * dispatches its own trains otherwise — so the dock hides Run test and
   * rewords the closed-circuit guidance accordingly.
   */
  readonly rideOpen: boolean;
  /**
   * M6 T6.3: live park rating in [0, 999] (integer), sourced from
   * `StaffManager.parkRating` (the app loop always populates it from T6.3 on).
   * Rendered as a change-cached stat chip; never announced per frame.
   */
  readonly parkRating: number;
  /** M6 T6.3: true while the Staff & Guest Thoughts drawer is open. */
  readonly staffPanelOpen: boolean;
  /** M7 T7.3: true while the Research & development drawer is open. */
  readonly researchPanelOpen: boolean;
  /**
   * M9 T9.3: which builder tab is active — 'pieces' shows the track-piece
   * palette, 'blueprints' switches the builder into one-click blueprint ghost
   * mode (hover preview + click placement, R rotates the ghost).
   */
  readonly builderTab: HudBuilderTab;
  /** M9 T9.3: currently selected blueprint id, or null when none selected. */
  readonly activeBlueprintId: BlueprintId | null;
  /** M9 T9.3: current blueprint rotation (R cycles BUILD_ROTATIONS). */
  readonly blueprintRotation: BuildRotation;
  /**
   * M9 T9.3: live preview status of the selected blueprint at the hover
   * anchor (cost/ratings/validity/research gate), or null when blueprint mode
   * is off or there is no hover anchor yet.
   */
  readonly blueprintStatus: HudBlueprintStatus | null;
  /**
   * M8 T8.3: diagnostic snapshot of the audio events drained from
   * `SimulationEngine.drainAudioEvents()` this frame (the engine owns the
   * authoritative queue; the array is a read-only observation for tests and
   * tooling). The HUD renders nothing from it — audio playback is owned by
   * `src/audio/SoundEngine.ts`.
   */
  readonly audioEvents?: AudioEvent[];
  /**
   * M10 T10.3: current terrain brush footprint size (1/2/3 tiles). Drives
   * the dock's Brush group (keys 1/2/3 set it too). Optional so older
   * callers keep compiling; the group falls back to the locked default.
   */
  readonly terrainBrushSize?: TerrainBrushSize;
  /**
   * M10 T10.3: target path deck LEVEL (integer 0..MAX_PATH_ELEVATION) for
   * the Path tool; the dock's −/+ group and PageUp/PageDown adjust it.
   */
  readonly pathLiftLevels?: number;
  /**
   * M9 advisory (T10.3): effective park admission fee in whole dollars
   * (`ParkState.parkEntryFee` / the finance view). Rendered on the Finances
   * button tooltip; optional during the lock window.
   */
  readonly parkEntryFee?: number;
  /**
   * Coexisting coaster units in creation order. Drives the builder's active-
   * coaster switcher and New coaster action; optional for legacy callers.
   */
  readonly coasterFleet?: readonly HudCoasterFleetItem[];
}

/** User-intent callbacks routed back to the app (main.ts owns selection). */
export interface HudHandlers {
  onToolSelected(tool: ExpansionBuildToolMode): void;
  onSpeedSelected(speed: SimSpeed): void;
  /** R key or rotate-control activation: cycle the build orientation. */
  onRotateRequested(): void;
  /** M3: toggle the coaster builder palette/tool. */
  onCoasterModeToggled(active: boolean): void;
  /**
   * QA-03 (docs/PLAYTHROUGH_QA.md): the builder's "Ride controls" next-step
   * button — leave the builder and open the Ride inspector card (booth
   * placement + ride controls). Rendered only while the builder is open and
   * the circuit is closed.
   */
  onRideControlsRequested(): void;
  /** M3/M5: select a track piece kind in the closed-union palette. */
  onPieceSelected(piece: TrackPieceKind): void;
  /** M6 T6.3: toggle the Staff & Guest Thoughts drawer. */
  onStaffPanelToggled(open: boolean): void;
  /** M7 T7.3: toggle the Research & development drawer. */
  onResearchPanelToggled(open: boolean): void;
  /** M7 T7.3: open the scenario selector dialog. */
  onScenariosRequested(): void;
  /** M7 T7.3: save the park to this browser (localStorage + .json download). */
  onSaveRequested(): void;
  /** M7 T7.3: open the load-park dialog. */
  onLoadRequested(): void;
  /** M9 T9.3: open the Finances & Marketing dialog (native `<dialog>`). */
  onFinancesRequested(): void;
  /** M9 T9.3: switch the coaster builder tab (palette ↔ blueprint ghost mode). */
  onBuilderTabSelected(tab: HudBuilderTab): void;
  /** M9 T9.3: select a blueprint in the Blueprints tab. */
  onBlueprintSelected(id: BlueprintId): void;
  /** M9 T9.3: rotate the blueprint ghost (R key or the dock rotate control). */
  onBlueprintRotateRequested(): void;
  /** Select an existing coaster unit for building/inspection. */
  onCoasterSelected(unitId: number): void;
  /** Start (or select) a new empty coaster without clearing the others. */
  onNewCoasterRequested(): void;
  /** M3: undo the most recently placed track piece. */
  onUndoRequested(): void;
  /** M3: clear the active coaster chain and its booths. */
  onClearRequested(): void;
  /** M3: re-dispatch the free test train for a closed circuit. */
  onRunTestRequested(): void;
  /** M8 T8.3: mute/unmute all game audio (native top-bar toggle). */
  onAudioMuteToggled(muted: boolean): void;
  /** M8 T8.3: master volume in [0, 1] (native labeled range input). */
  onAudioVolumeChanged(volume: number): void;
  /** M10 T10.3: terrain brush size selection (dock buttons or keys 1/2/3). */
  onTerrainBrushSizeSelected(size: TerrainBrushSize): void;
  /** M10 T10.3: path deck target −/+ one level (dock buttons or PgUp/PgDn). */
  onPathElevationDelta(delta: number): void;
  /** M10 T10.3: reopen the onboarding guide (top-bar Guide button). */
  onTutorialGuideRequested(): void;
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

/**
 * Flat-ride and scenery display names — single source of truth shared with
 * main.ts placement announcements. Exhaustive over the closed M5 unions.
 */
export const FLAT_RIDE_LABELS: Readonly<Record<FlatRideType, string>> = {
  ferris_wheel: 'Ferris wheel',
  swing_carousel: 'Swing carousel',
  drop_tower: 'Drop tower',
};

export const SCENERY_LABELS: Readonly<Record<SceneryType, string>> = {
  tree_pine: 'Pine tree',
  tree_oak: 'Oak tree',
  fountain: 'Fountain',
  bench: 'Bench',
  lamp: 'Lamp',
};

/** Exhaustive labels over the closed M5 build-tool union (T5.3 dock). */
const TOOL_LABELS: Record<ExpansionBuildToolMode, string> = {
  inspect: 'Inspect',
  raise: 'Raise',
  lower: 'Lower',
  path: 'Path',
  burger: 'Burger',
  drinks: 'Drinks',
  restroom: 'Restroom',
  ...FLAT_RIDE_LABELS,
  ...SCENERY_LABELS,
};

/**
 * M10 T10.3: visible hover/focus tooltips for the dock tools that carry a
 * hotkey or a non-obvious rule (atomic brush cost, elevated path decks).
 * Tools without an entry fall back to "label — $cost per placement".
 */
const TOOL_TOOLTIPS: Partial<Record<ExpansionBuildToolMode, string>> = {
  inspect:
    'Inspect — pick flat rides and guests for the inspector cards; never edits the park',
  raise: `Raise terrain — atomic ${TERRAIN_BRUSH_SIZES.join('/')} brush (keys 1/2/3), $${TERRAIN_EDIT_COST} per edit at any size`,
  lower: `Lower terrain — atomic ${TERRAIN_BRUSH_SIZES.join('/')} brush (keys 1/2/3), $${TERRAIN_EDIT_COST} per edit at any size`,
  path: `Build footpath — PageUp/PageDown or −/+ set the deck level; $${BUILD_TOOL_COSTS.path} base + $${PATH_ELEVATION_COST_PER_LEVEL} per level above ground`,
};

/**
 * Concise, discrete selection announcements. Costs come from the locked
 * `EXPANSION_BUILD_TOOL_COSTS` contract so labels can never drift from the
 * ledger.
 */
function toolAnnouncement(tool: ExpansionBuildToolMode): string {
  const cost = EXPANSION_BUILD_TOOL_COSTS[tool];
  switch (tool) {
    case 'inspect':
      return 'Inspect tool selected. Click a flat ride to inspect and price it.';
    case 'raise':
      return `Raise terrain tool selected, $${cost} per edit`;
    case 'lower':
      return `Lower terrain tool selected, $${cost} per edit`;
    case 'path':
      return `Path tool selected, $${cost} per tile`;
    case 'ferris_wheel':
    case 'swing_carousel':
    case 'drop_tower':
      return `${TOOL_LABELS[tool]} tool selected, $${cost} per ride. R rotates before placing.`;
    case 'tree_pine':
    case 'tree_oak':
    case 'fountain':
    case 'bench':
    case 'lamp':
      return `${TOOL_LABELS[tool]} scenery selected, $${cost}. R rotates before placing.`;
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

/**
 * Visible + spoken names for every closed `TrackPieceKind` (T5.3 palette):
 * the seven legacy M3 pieces plus the four M5 specials (bank left, bank
 * right, brakes, vertical loop). Exhaustive over the union, so a future piece
 * kind cannot slip through without a label.
 */
export const PIECE_LABELS: Readonly<Record<TrackPieceKind, string>> = {
  station: 'Station',
  flat: 'Flat',
  chain_lift: 'Chain lift',
  slope_up: 'Slope up',
  slope_down: 'Slope down',
  turn_left: 'Turn left',
  turn_right: 'Turn right',
  bank_left: 'Bank left',
  bank_right: 'Bank right',
  brakes: 'Brakes',
  vertical_loop: 'Loop',
};

/**
 * Label lookup for legacy open-typed piece values (e.g. `TrackNode.type`,
 * typed as the legacy `TrackPieceType` union): closed kinds get their HUD
 * label, anything else falls back to a generic name.
 */
export function describePieceLabel(type: TrackPieceType): string {
  const labels = PIECE_LABELS as Readonly<Record<string, string>>;
  return labels[type] ?? 'Track piece';
}

/**
 * Human-readable status for each locked `TrackPlacementError`, shared by the
 * HUD guidance row and main.ts click announcements (single source of truth).
 */
export const PLACEMENT_ERROR_MESSAGES: Readonly<Record<TrackPlacementError, string>> = {
  'already-closed': 'Circuit is already closed — undo a piece to edit it',
  'out-of-bounds': 'That spot is outside the park',
  'must-start-with-station': 'Start the circuit with a station piece',
  'not-next-tile': 'Wrong square. Click inside the outlined square on the ground.',
  'heading-mismatch': 'Heading must match the end of the track',
  'station-not-contiguous': 'Station pieces only extend the start of the circuit',
  'tile-occupied': 'That tile is already occupied',
  water: 'Track cannot be built over water',
  'terrain-clearance': 'Not enough clearance above the terrain there',
  'exit-out-of-bounds': 'The piece would exit the park boundary',
  'exit-blocked': 'The exit tile is blocked',
};

/** Map a locked placement error to its spoken/visible description. */
export function describePlacementError(error: TrackPlacementError): string {
  return PLACEMENT_ERROR_MESSAGES[error];
}

/** The same actionable text is shown in the builder and spoken on rejection. */
export function describeRideabilityIssue(issue: CoasterRideabilityIssue, blocking: boolean): string {
  const prefix = blocking ? 'Can’t close:' : 'Early warning:';
  const tile = `(${issue.tile.x}, ${issue.tile.z})`;
  switch (issue.kind) {
    case 'loop-too-slow': {
      // Avoid displaying a rounded 11.0 for an entry speed just below 11.
      const speed = (Math.floor(issue.entrySpeed * 10) / 10).toFixed(1);
      return `${prefix} Loop ${tile} gets ${speed} m/s, needs ${VERTICAL_LOOP_MIN_ENTRY_SPEED} m/s. Add a longer drop before it.`;
    }
    case 'uphill-stall':
      return `${prefix} Train stalls uphill at ${tile}. Replace that climb with a chain lift or add a drop before it.`;
    case 'train-stall':
      return `${prefix} Train stops at ${tile}. Add a lift and drop before it, or move any nearby brakes later.`;
    case 'test-timeout':
      return `${prefix} The test train took too long near ${tile}. Try shortening the circuit or adding speed.`;
  }
}

/**
 * M9 T9.3: human-readable status for each locked `BlueprintPlacementError`,
 * shared by the Blueprints tab guidance row and main.ts click announcements
 * (single source of truth — same pattern as `PLACEMENT_ERROR_MESSAGES`).
 * `insufficient-funds` takes the exact catalog cost when supplied.
 */
export const BLUEPRINT_PLACEMENT_ERROR_MESSAGES: Readonly<
  Record<BlueprintPlacementError, string>
> = {
  'invalid-blueprint': 'That blueprint is not in the catalog.',
  'invalid-rotation': 'The blueprint rotation is invalid — press R to rotate it.',
  'invalid-anchor': 'Hover a park tile to place the blueprint.',
  'out-of-bounds':
    'The blueprint footprint runs outside the park — pick a more central spot.',
  'existing-track':
    'There is already track here — blueprints never replace existing track. Clear or undo it first.',
  'tile-occupied':
    'Some blueprint tiles are occupied by paths, stalls or scenery — clear them first.',
  water: 'The blueprint cannot be built over water.',
  'terrain-clearance':
    'Not enough clearance above the terrain for part of the blueprint.',
  'research-locked':
    'This blueprint needs track specials that are still locked behind R&D.',
  'insufficient-funds':
    'Not enough cash for this blueprint — check the Finances dialog for a loan.',
};

/**
 * Map a locked blueprint placement error to its spoken/visible description.
 * `cost` (the exact catalog/preview cost) enriches the `insufficient-funds`
 * message so the player sees the precise price they cannot cover.
 */
export function describeBlueprintPlacementError(
  error: BlueprintPlacementError,
  cost?: number,
): string {
  if (error === 'insufficient-funds' && typeof cost === 'number' && Number.isFinite(cost)) {
    return `Not enough cash — the blueprint costs $${Math.round(cost).toLocaleString('en-US')}.`;
  }
  return BLUEPRINT_PLACEMENT_ERROR_MESSAGES[error];
}

/**
 * M9 T9.3: the coaster builder dock has two tabs — the M3/M5 track-piece
 * palette and the M9 one-click Blueprints ghost mode.
 */
export type HudBuilderTab = 'pieces' | 'blueprints';

/**
 * M9 T9.3: live status of the selected blueprint (derived every frame by
 * main.ts from `BlueprintCatalog.preview` at the current hover anchor):
 * catalog facts (name/description/cost/ratings) + the preview verdict
 * (valid/error/affordable/researchAvailable/rotation). `null` means blueprint
 * mode is off or there is no hover anchor yet.
 */
export interface HudBlueprintStatus {
  readonly blueprintId: BlueprintId;
  readonly name: string;
  readonly description: string;
  /** Exact runtime piece cost (Σ BLUEPRINT_PIECE_COSTS over nodes). */
  readonly cost: number;
  /** Actual calibrated ratings for the rotated nodes, or null. */
  readonly ratings: CoasterRatings | null;
  readonly valid: boolean;
  readonly error: BlueprintPlacementError | null;
  readonly affordable: boolean;
  readonly researchAvailable: boolean;
  readonly rotation: BuildRotation;
}

/** Inline SVG icon set — procedural, decorative, hidden from assistive tech. */
const ICONS = {
  coin: '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v10M15 9.5c-.7-1-1.8-1.5-3-1.5-1.7 0-3 .9-3 2.25S10.3 12.5 12 12.5s3 .9 3 2.25-1.3 2.25-3 2.25c-1.2 0-2.3-.5-3-1.5"/></svg>',
  guests:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M3.5 19c.8-3 3-4.5 5.5-4.5s4.7 1.5 5.5 4.5"/><circle cx="17" cy="9" r="2.5"/><path d="M15.5 14.6c2 .3 3.6 1.6 4.3 4.4"/></svg>',
  star:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 2.7 5.6 6.1.8-4.5 4.3 1.1 6.1-5.4-2.9-5.4 2.9 1.1-6.1L3.2 9.4l6.1-.8z"/></svg>',
  more:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>',
  staff:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="7.5" r="3.5"/><path d="M2.5 20c.8-3.4 3.3-5 6.5-5 1.6 0 3 .4 4.2 1.2"/><path d="M17.5 13.5v-2M15.9 14.4l-1.4-1.4M19.1 14.4l1.4-1.4"/><circle cx="17.5" cy="17" r="3.5"/><path d="m20 19.5 1.6 1.6"/></svg>',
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
  // M8 T8.3: speaker glyph for the mute toggle (decorative; the button text
  // carries the state: "Sound on" / "Sound off").
  // M10 T10.3: open-book glyph for the Guide button (decorative; the button
  // text carries the label).
  guide:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 6c-1.8-1.6-4.2-2-7-2v14c2.8 0 5.2.4 7 2 1.8-1.6 4.2-2 7-2V4c-2.8 0-5.2.4-7 2Z"/><path d="M12 6v14"/></svg>',
  plus: '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg>',
  audio:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3.5L12 19V5L7.5 9.5H4Z"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6"/><path d="M18 6.8a7.5 7.5 0 0 1 0 10.4"/></svg>',
  // --- M3 coaster pieces + controls (procedural, decorative) ----------------
  coaster:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18c4-9 8-13 12-13 4 0 6 3 6 6"/><path d="M3 18h6M13 18h8"/><circle cx="7" cy="18" r="2.2"/><circle cx="17" cy="18" r="2.2"/></svg>',
  station:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 20V9l7-5 7 5v11"/><path d="M10 20v-5h4v5"/><path d="M3 20h18"/></svg>',
  flat: '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 13h18"/><path d="M7 10v6M12 10v6M17 10v6"/></svg>',
  chain_lift:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19 20 7"/><circle cx="8.5" cy="15.6" r="1.1" fill="currentColor" stroke="none"/><circle cx="12" cy="13" r="1.1" fill="currentColor" stroke="none"/><circle cx="15.5" cy="10.4" r="1.1" fill="currentColor" stroke="none"/></svg>',
  slope_up:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m4 18 14-12"/><path d="M13 6h5v5"/><path d="M4 21h16"/></svg>',
  slope_down:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m4 6 14 12"/><path d="M13 18h5v-5"/><path d="M4 21h16"/></svg>',
  turn_left:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 20v-6a7 7 0 0 0-7-7H8"/><path d="m11 4-3 3 3 3"/></svg>',
  turn_right:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 20v-6a7 7 0 0 1 7-7h5"/><path d="m14 4 3 3-3 3"/></svg>',
  // --- M5 specials (T5.3 palette): bank left / bank right / brakes / loop ----
  bank_left:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19 12 5"/><path d="M11 19 18 5"/><path d="m6.4 13.6 3 1.7M11.4 9.6l3 1.7"/></svg>',
  bank_right:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 19 12 5"/><path d="M13 19 6 5"/><path d="m17.6 13.6-3 1.7M12.6 9.6l-3 1.7"/></svg>',
  brakes:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 6 6 6-6 6"/><path d="m13 6 6 6-6 6"/></svg>',
  vertical_loop:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="10" r="6"/><path d="M4 20h4M16 20h4"/></svg>',
  // --- M5 flat rides (T5.3 dock) ----------------------------------------------
  ferris_wheel:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="10" r="7"/><circle cx="12" cy="10" r="1.4"/><path d="M12 3v14M5 10h14M7 5l10 10M17 5 7 15" stroke-width="1.4"/><path d="m8 21 4-7 4 7"/></svg>',
  swing_carousel:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m4 8 8-5 8 5"/><path d="M12 8v3"/><path d="M6 8v6M18 8v6M9 8v8M15 8v8" stroke-width="1.5"/><path d="M4.6 14h2.8M7.6 16h2.8M13.6 16h2.8M16.6 14h2.8"/></svg>',
  drop_tower:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18M8 21h8"/><rect x="8.5" y="5" width="7" height="4" rx="1"/><path d="M9 13h6M9 17h6" stroke-width="1.5"/></svg>',
  // --- M5 scenery (T5.3 dock) ---------------------------------------------------
  tree_pine:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 7 10h3l-4 6h5v5h2v-5h5l-4-6h3z"/></svg>',
  tree_oak:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="9" r="5.5"/><path d="M12 14.5V21M9 21h6"/></svg>',
  fountain:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 12V5"/><path d="M8.5 7c1-2 6-2 7 0"/><path d="M5 16h14M6 16c0 3 2.5 5 6 5s6-2 6-5"/></svg>',
  bench:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10h16M4 13.5h16"/><path d="M6 13.5V20M18 13.5V20M6 7v3M18 7v3"/></svg>',
  lamp:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 21V4M7 21h6"/><path d="M10 4h5"/><path d="M15 4v2.5M13 6.5h4l-1 3h-2z" stroke-width="1.6"/></svg>',
  undo: '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 5 3 10l5 5"/><path d="M3 10h11a6 6 0 0 1 0 12h-4"/></svg>',
  clear:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M9 7V5h6v2"/><path d="m6 7 1 13h10l1-13"/><path d="M10 11v6M14 11v6"/></svg>',
  play: '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4.5v15l13-7.5Z"/></svg>',
  // --- M7 scenario / research / save-load controls (procedural, decorative) ---
  research:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3v6L4.5 19a2 2 0 0 0 1.8 3h11.4a2 2 0 0 0 1.8-3L14 9V3"/><path d="M8.5 3h7"/><path d="M7 15h10"/></svg>',
  scenario:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6c2.5-1.6 5-1.6 7.5 0s5.5 1.6 8.5 0v12c-3 1.6-6 1.6-8.5 0s-5.5-1.6-8.5 0Z"/><path d="M11.5 6v12"/></svg>',
  save:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3h11l3 3v15H5Z"/><path d="M8 3v5h7V3"/><rect x="8" y="13" width="8" height="5"/></svg>',
  load:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M12 16V9M8.5 12.5 12 9l3.5 3.5"/></svg>',
  // --- M9 finances & marketing / blueprint controls (procedural, decorative) ---
  finance:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9.5 12 4l9 5.5"/><path d="M5 10v7M9.5 10v7M14.5 10v7M19 10v7"/><path d="M3 20h18"/></svg>',
  blueprint:
    '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="17" height="17" rx="2"/><path d="M3.5 9h17M9 3.5v17" stroke-width="1.2"/><path d="M12 16c2.5 0 2.5-4 5-4"/><circle cx="12" cy="16" r="1.2"/></svg>',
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
  /** M6 T6.3: park rating chip value node (change-cached by `update()`). */
  private readonly ratingValue: HTMLElement;
  /** M6 T6.3: Staff & Guest Thoughts disclosure toggle (drawer in StaffPanel). */
  private readonly staffToggleButton: HTMLButtonElement;
  /** M7 T7.3: Research & development disclosure toggle (drawer in ResearchPanel). */
  private readonly researchToggleButton: HTMLButtonElement;
  /** M8 T8.3: audio control group (hidden until Web Audio is supported). */
  private readonly audioGroup: HTMLElement;
  /** M8 T8.3: native mute toggle (aria-pressed mirrors the engine state). */
  private readonly audioMuteButton: HTMLButtonElement;
  /** M8 T8.3: visible label node inside the mute toggle. */
  private readonly audioMuteLabel: HTMLElement;
  /** M8 T8.3: native labeled master-volume range input. */
  private readonly audioVolumeInput: HTMLInputElement;
  /** M7 T7.3: bottom-dock scenario objective pill (name + goals + clock). */
  private readonly objectiveGroup: HTMLElement;
  private readonly objectivePill: HTMLElement;
  private readonly rotationValue: HTMLElement;
  private readonly speedButtons: ReadonlyMap<SimSpeed, HTMLButtonElement>;
  private readonly toolButtons: ReadonlyMap<
    ExpansionBuildToolMode,
    HTMLButtonElement
  >;

  // --- M10 T10.3 terrain brush + path deck controls --------------------------
  /** Context dock row (hidden unless Raise/Lower or Path is the active tool). */
  private readonly terrainToolGroup: HTMLElement;
  /** Brush-size subgroup (1×1 / 2×2 / 3×3 toggle buttons, keys 1/2/3). */
  private readonly terrainBrushGroup: HTMLElement;
  private readonly brushButtons: ReadonlyMap<TerrainBrushSize, HTMLButtonElement>;
  /** Elevate-Path subgroup (− / + deck-level buttons, PageDown / PageUp). */
  private readonly terrainElevGroup: HTMLElement;
  private readonly pathLiftValue: HTMLElement;
  /** M9 advisory: Finances button (tooltip carries the live admission fee). */
  private readonly financesButton: HTMLButtonElement;

  // --- M3/M5 coaster dock elements ---------------------------------------------
  private readonly coasterToggleButton: HTMLButtonElement;
  private readonly coasterPanel: HTMLElement;
  private readonly pieceButtons: ReadonlyMap<
    TrackPieceKind,
    HTMLButtonElement
  >;
  private readonly guideValue: HTMLElement;
  private readonly placementFeedback: HTMLElement;
  private readonly piecesChip: HTMLElement;
  private readonly ratingsChip: HTMLElement;
  private readonly trainChip: HTMLElement;
  private readonly undoButton: HTMLButtonElement;
  private readonly clearButton: HTMLButtonElement;
  private readonly runTestButton: HTMLButtonElement;
  /** QA-03: builder next-step button — opens the Ride inspector card. */
  private readonly rideControlsButton: HTMLButtonElement;
  // --- M9 T9.3 blueprint tab elements ------------------------------------------
  /** The four locked catalog blueprints (from `BlueprintCatalog.blueprints`). */
  private readonly blueprintDefs: readonly CoasterBlueprint[];
  /** Builder tab toggle buttons ('pieces' / 'blueprints'). */
  private readonly builderTabButtons: ReadonlyMap<HudBuilderTab, HTMLButtonElement>;
  /** The M3/M5 track-piece palette row (hidden while the Blueprints tab is active). */
  private readonly paletteRow: HTMLElement;
  /** The M9 blueprint catalog row (hidden unless the Blueprints tab is active). */
  private readonly blueprintRow: HTMLElement;
  /** Rotate action shown beside the builder tabs on the Blueprints tab. */
  private readonly blueprintRotateButton: HTMLButtonElement;
  /** One toggle button per catalog blueprint id. */
  private readonly blueprintButtons: ReadonlyMap<BlueprintId, HTMLButtonElement>;
  /** Coaster switcher row (active-coaster select + New coaster button). */
  private readonly fleetRow: HTMLElement;
  private readonly coasterSelect: HTMLSelectElement;
  private lastFleetKey = '';

  /** Rendered-value cache: DOM writes happen only on change. */
  private lastCash: number | null = null;
  private lastGuests: number | null = null;
  /** M6 T6.3: cached park rating (integer 0–999). */
  private lastRating: number | null = null;
  /** M6 T6.3: cached staff drawer open state (for discrete announcements). */
  private lastStaffPanelOpen: boolean | null = null;
  /** M6 T6.3: mirror of the current drawer open state (toggle click source). */
  private staffPanelOpen = false;
  /** M7 T6.3→7.3: cached research drawer open state (announcement gating). */
  private lastResearchPanelOpen: boolean | null = null;
  /** M7 T7.3: mirror of the research drawer open state (toggle click source). */
  private researchPanelOpen = false;
  /** M8 T8.3: mirror of the engine mute state (toggle click source). */
  private audioMuted = false;
  /** M8 T8.3: change caches for the audio controls. */
  private lastAudioSupported: boolean | null = null;
  private lastAudioMuted: boolean | null = null;
  private lastAudioVolumePercent: number | null = null;
  /** M7 T7.3: cached rendered objective pill (change-cached DOM writes). */
  private lastScenarioKey: string | null = null;
  private lastTool: ExpansionBuildToolMode | null = null;
  private readonly pathCoach = document.createElement('p');
  private readonly terrainCoach = document.createElement('p');
  // M10 T10.3 change caches (brush size / deck level / group visibility /
  // admission-fee tooltip).
  private lastTerrainBrush: TerrainBrushSize | null = null;
  private lastPathLift: number | null = null;
  private lastTerrainGroup: 'terrain' | 'path' | 'none' | null = null;
  private lastEntryFee: number | null = null;
  private lastSpeed: SimSpeed | null = null;
  private lastRotation: BuildRotation | null = null;
  private lastCoasterActive: boolean | null = null;

  /**
   * Post-M10 QA: narrow-viewport query + on-demand drawer state. The top-bar
   * secondary controls and the dock secondary controls each live in a wrapper
   * that is `display: contents` on wide viewports (inline, unchanged order)
   * and collapses into a glass drawer behind a Menu / Tools toggle on narrow
   * viewports, so the persistent bars stay compact and the map centre stays
   * hit-testable.
   */
  private readonly narrowQuery: MediaQueryList = window.matchMedia(
    '(max-width: 640px)',
  );
  private menuOpen = false;
  private dockDrawerOpen = false;
  private menuToggleButton!: HTMLButtonElement;
  private toolsToggleButton!: HTMLButtonElement;
  private topSecondary!: HTMLElement;
  private dockSecondary!: HTMLElement;
  private lastPiece: TrackPieceKind | null = null;
  private lastNodeCount: number | null = null;
  /** M9 T9.3: shared chips cache key (includes the active builder tab). */
  private lastChipKey: string | null = null;
  private lastTrainKey: string | null = null;
  private lastHintKey: string | null = null;
  /** M9 T9.3: change caches for the builder tab / blueprint controls. */
  private lastBuilderTab: HudBuilderTab | null = null;
  private lastBlueprintId: BlueprintId | null = null;
  private lastBlueprintRotation: BuildRotation | null = null;
  /** True until the first update() so initial state is never announced. */
  private primed = false;

  constructor(
    mount: HudMount,
    handlers: HudHandlers,
    blueprints: readonly CoasterBlueprint[] = [],
  ) {
    this.mount = mount;
    this.handlers = handlers;
    this.blueprintDefs = blueprints;

    // Post-M10 QA: opening the inspector card closes the tools drawer so two
    // transient surfaces never stack over the map centre on narrow viewports.
    document.addEventListener(
      'cf:ride-inspector-opened',
      () => this.setDockDrawer(false),
      { signal: this.abort.signal },
    );

    const top = this.buildTopBar(mount.top);
    this.cashValue = top.cashValue;
    this.guestsValue = top.guestsValue;
    this.ratingValue = top.ratingValue;
    this.staffToggleButton = top.staffToggleButton;
    this.researchToggleButton = top.researchToggleButton;
    this.speedButtons = top.speedButtons;
    this.audioGroup = top.audioGroup;
    this.audioMuteButton = top.audioMuteButton;
    this.audioMuteLabel = top.audioMuteLabel;
    this.audioVolumeInput = top.audioVolumeInput;
    this.financesButton = top.financesButton;

    const dock = this.buildToolDock(mount.bottom);
    this.toolButtons = dock.toolButtons;
    this.rotationValue = dock.rotationValue;
    this.coasterToggleButton = dock.coasterToggleButton;
    this.objectiveGroup = dock.objectiveGroup;
    this.objectivePill = dock.objectivePill;
    this.terrainToolGroup = dock.terrainToolGroup;
    this.terrainBrushGroup = dock.terrainBrushGroup;
    this.brushButtons = dock.brushButtons;
    this.terrainElevGroup = dock.terrainElevGroup;
    this.pathLiftValue = dock.pathLiftValue;

    const panel = this.buildCoasterPanel(mount.bottom);
    this.coasterPanel = panel.panel;
    this.pieceButtons = panel.pieceButtons;
    this.guideValue = panel.guideValue;
    this.placementFeedback = panel.placementFeedback;
    this.piecesChip = panel.piecesChip;
    this.ratingsChip = panel.ratingsChip;
    this.trainChip = panel.trainChip;
    this.undoButton = panel.undoButton;
    this.clearButton = panel.clearButton;
    this.runTestButton = panel.runTestButton;
    this.rideControlsButton = panel.rideControlsButton;
    this.builderTabButtons = panel.builderTabButtons;
    this.paletteRow = panel.paletteRow;
    this.blueprintRow = panel.blueprintRow;
    this.blueprintRotateButton = panel.blueprintRotateButton;
    this.blueprintButtons = panel.blueprintButtons;
    this.fleetRow = panel.fleetRow;
    this.coasterSelect = panel.coasterSelect;
  }

  // --- Construction ---------------------------------------------------------

  private buildTopBar(
    top: HTMLElement,
  ): {
    cashValue: HTMLElement;
    guestsValue: HTMLElement;
    ratingValue: HTMLElement;
    staffToggleButton: HTMLButtonElement;
    researchToggleButton: HTMLButtonElement;
    speedButtons: Map<SimSpeed, HTMLButtonElement>;
    audioGroup: HTMLElement;
    audioMuteButton: HTMLButtonElement;
    audioMuteLabel: HTMLElement;
    audioVolumeInput: HTMLInputElement;
    financesButton: HTMLButtonElement;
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
    // M6 T6.3: park rating badge — plain visible text (0–999), change-cached
    // by `update()`; never a live region.
    const ratingValue = this.makeStatChip(
      bar,
      ICONS.star,
      'Rating',
      '—',
      'hud-rating-label',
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
      // M10 T10.3: Space toggles pause/resume — expose the shortcut on the
      // Pause button so keyboard users can discover it (main.ts owns the key).
      if (speed === 0) {
        button.setAttribute('aria-keyshortcuts', 'Space');
        button.title = 'Pause simulation (Space)';
      } else {
        button.title = `Simulation speed ${SPEED_LABELS[speed]}`;
      }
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

    // M6 T6.3: Staff & Guest Thoughts disclosure toggle. The drawer panel
    // itself is mounted at #staff-root by `StaffPanel`; this native button
    // exposes `aria-expanded` + `aria-controls` and is synced from
    // `HudCoasterState.staffPanelOpen` in `update()`.
    const staffToggle = document.createElement('button');
    staffToggle.type = 'button';
    staffToggle.id = 'staff-toggle';
    staffToggle.className = 'hud-staff-toggle';
    staffToggle.setAttribute('aria-expanded', 'false');
    staffToggle.setAttribute('aria-controls', 'staff-drawer');
    staffToggle.title =
      'Staff & guest thoughts — hire/fire staff and read recent guest thoughts';
    staffToggle.innerHTML =
      ICONS.staff + '<span class="btn-label">Staff &amp; thoughts</span>';
    staffToggle.addEventListener(
      'click',
      () => this.handlers.onStaffPanelToggled(!this.staffPanelOpen),
      listenerOptions,
    );
    // M7 T7.3: Research & development disclosure toggle + scenario/save/load
    // controls. The R&D drawer panel itself is mounted at #research-root by
    // `ResearchPanel`; the scenario selector, outcome overlay and load dialog
    // are native <dialog> elements built by src/ui/ScenarioModal.ts /
    // src/ui/SaveLoadDialog.ts and owned by main.ts.
    const researchToggle = document.createElement('button');
    researchToggle.type = 'button';
    researchToggle.id = 'research-toggle';
    researchToggle.className = 'hud-research-toggle';
    researchToggle.setAttribute('aria-expanded', 'false');
    researchToggle.setAttribute('aria-controls', 'research-drawer');
    researchToggle.title =
      'Research & development — fund R&D, pick a focus category and read unlock progress';
    researchToggle.innerHTML =
      ICONS.research + '<span class="btn-label">Research</span>';
    researchToggle.addEventListener(
      'click',
      () => this.handlers.onResearchPanelToggled(!this.researchPanelOpen),
      listenerOptions,
    );

    // M9 T9.3: Finances & Marketing dialog trigger (native `<dialog>` built
    // by src/ui/FinanceModal.ts and owned by main.ts — like the scenario and
    // load dialogs, the platform returns focus here when it closes).
    const financesButton = document.createElement('button');
    financesButton.type = 'button';
    financesButton.id = 'finance-button';
    financesButton.dataset.action = 'finances';
    financesButton.title =
      'Finances & marketing — admission fee, bank loan, monthly cash flow and campaigns';
    financesButton.setAttribute('aria-haspopup', 'dialog');
    financesButton.innerHTML =
      ICONS.finance + '<span class="btn-label">Finances</span>';
    financesButton.addEventListener(
      'click',
      () => this.handlers.onFinancesRequested(),
      listenerOptions,
    );

    const scenariosButton = document.createElement('button');
    scenariosButton.type = 'button';
    scenariosButton.id = 'scenarios-button';
    scenariosButton.dataset.action = 'scenarios';
    scenariosButton.title = 'Choose a scenario (starting one resets the park)';
    scenariosButton.setAttribute('aria-haspopup', 'dialog');
    scenariosButton.innerHTML =
      ICONS.scenario + '<span class="btn-label">Scenarios</span>';
    scenariosButton.addEventListener(
      'click',
      () => this.handlers.onScenariosRequested(),
      listenerOptions,
    );

    const saveButton = document.createElement('button');
    saveButton.type = 'button';
    saveButton.id = 'save-button';
    saveButton.dataset.action = 'save';
    saveButton.title =
      'Save the park to this browser and download a .json copy';
    saveButton.innerHTML = ICONS.save + '<span class="btn-label">Save</span>';
    saveButton.addEventListener(
      'click',
      () => this.handlers.onSaveRequested(),
      listenerOptions,
    );

    const loadButton = document.createElement('button');
    loadButton.type = 'button';
    loadButton.id = 'load-button';
    loadButton.dataset.action = 'load';
    loadButton.title = 'Load a saved park (browser save or .json file)';
    loadButton.setAttribute('aria-haspopup', 'dialog');
    loadButton.innerHTML = ICONS.load + '<span class="btn-label">Load</span>';
    loadButton.addEventListener(
      'click',
      () => this.handlers.onLoadRequested(),
      listenerOptions,
    );

    // M7 T7.3: R&D toggle (disclosure, `aria-controls` → the research
    // drawer at #research-root) + scenario / save / load controls. The
    // separator before the research toggle is the one appended with the
    // speed group above (no duplicate).
    // Post-M10 QA: the secondary park controls live in a wrapper. On wide
    // viewports the wrapper is `display: contents`, so every control keeps
    // its inline slot (and the toolbar button order the e2e smoke test
    // relies on); on narrow viewports it collapses into an on-demand drawer
    // behind the Menu toggle so the persistent top bar stays a compact strip.
    const secondary = document.createElement('div');
    secondary.className = 'hud-top-secondary';
    secondary.id = 'hud-menu-drawer';
    this.topSecondary = secondary;
    secondary.append(researchToggle, financesButton);
    secondary.append(
      this.makeSeparator(),
      scenariosButton,
      saveButton,
      loadButton,
    );
    secondary.append(this.makeSeparator(), staffToggle);

    // M8 T8.3: audio controls — a native mute toggle button plus a native
    // labeled master-volume range (`<label for>` + accent-colored slider).
    // The group starts hidden and is revealed by `setAudioControls()` once
    // the SoundEngine reports Web Audio support. Nothing here touches an
    // AudioContext: lazy gesture init lives in main.ts. The controls are
    // appended LAST so existing toolbar button order (and its e2e selectors)
    // is untouched.
    const audioGroup = document.createElement('div');
    audioGroup.className = 'hud-audio';
    audioGroup.setAttribute('role', 'group');
    audioGroup.setAttribute('aria-label', 'Audio');
    audioGroup.hidden = true;

    const audioMuteButton = document.createElement('button');
    audioMuteButton.type = 'button';
    audioMuteButton.id = 'audio-mute-toggle';
    audioMuteButton.className = 'hud-audio-mute';
    audioMuteButton.setAttribute('aria-pressed', 'false');
    audioMuteButton.setAttribute('aria-label', 'Mute audio');
    audioMuteButton.title = 'Mute or unmute all game audio';
    audioMuteButton.innerHTML =
      ICONS.audio + '<span class="btn-label">Sound on</span>';
    audioMuteButton.addEventListener(
      'click',
      () => this.handlers.onAudioMuteToggled(!this.audioMuted),
      listenerOptions,
    );

    const volumeLabel = document.createElement('label');
    volumeLabel.className = 'hud-audio-volume-label';
    volumeLabel.htmlFor = 'hud-audio-volume';
    volumeLabel.textContent = 'Volume';

    const volumeInput = document.createElement('input');
    volumeInput.type = 'range';
    volumeInput.id = 'hud-audio-volume';
    volumeInput.className = 'hud-audio-volume';
    volumeInput.min = '0';
    volumeInput.max = '100';
    volumeInput.step = '1';
    volumeInput.value = '70';
    volumeInput.addEventListener(
      'input',
      () => {
        const value = Number(volumeInput.value);
        this.handlers.onAudioVolumeChanged(
          Number.isFinite(value) ? Math.min(1, Math.max(0, value / 100)) : 0,
        );
      },
      listenerOptions,
    );

    audioGroup.append(audioMuteButton, volumeLabel, volumeInput);
    secondary.append(this.makeSeparator(), audioGroup);

    // M10 T10.3: Guide button — reopens the four-step onboarding card
    // (src/ui/TutorialGuide.ts). Appended LAST (after the audio group) so the
    // existing toolbar button order — and its e2e selectors — stays intact.
    const guideButton = document.createElement('button');
    guideButton.type = 'button';
    guideButton.id = 'guide-button';
    guideButton.dataset.action = 'tutorial';
    guideButton.setAttribute('aria-controls', 'tutorial-card');
    guideButton.title = 'Reopen the onboarding guide (four steps)';
    guideButton.innerHTML = ICONS.guide + '<span class="btn-label">Guide</span>';
    guideButton.addEventListener(
      'click',
      () => this.handlers.onTutorialGuideRequested(),
      listenerOptions,
    );
    secondary.append(this.makeSeparator(), guideButton);

    // Post-M10 QA: Menu toggle — the narrow-viewport entry point for the
    // drawer above. Native button with aria-expanded/aria-controls; the
    // shared .hud button rules keep it a 44px touch target.
    const menuToggle = document.createElement('button');
    menuToggle.type = 'button';
    menuToggle.id = 'menu-toggle';
    menuToggle.className = 'hud-menu-toggle';
    menuToggle.setAttribute('aria-expanded', 'false');
    menuToggle.setAttribute('aria-controls', 'hud-menu-drawer');
    menuToggle.title =
      'More park controls — research, finances, scenarios, save/load, staff, audio and guide';
    menuToggle.innerHTML = ICONS.more + '<span class="btn-label">Menu</span>';
    menuToggle.addEventListener(
      'click',
      () => this.setMenuOpen(!this.menuOpen),
      listenerOptions,
    );
    this.menuToggleButton = menuToggle;

    // Tapping a secondary control dismisses the mobile menu drawer (audio
    // controls stay put so the volume slider can be adjusted in place).
    secondary.addEventListener(
      'click',
      (event) => {
        if (!this.narrowQuery.matches) return;
        const target = event.target;
        if (target instanceof Element && target.closest('.hud-audio')) return;
        this.setMenuOpen(false);
      },
      listenerOptions,
    );

    bar.append(secondary, menuToggle);

    top.replaceChildren(bar);
    return {
      cashValue,
      guestsValue,
      ratingValue,
      staffToggleButton: staffToggle,
      researchToggleButton: researchToggle,
      speedButtons: buttons,
      audioGroup,
      audioMuteButton,
      audioMuteLabel: audioMuteButton.querySelector<HTMLElement>('.btn-label')!,
      audioVolumeInput: volumeInput,
      financesButton,
    };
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
   * Bottom dock (T5.3): categorized build tools over the closed M5 tool
   * union — Terrain (Inspect / Raise / Lower), Park builds (Path + M2
   * stalls), Flat rides (ferris wheel / swing carousel / drop tower) and
   * Scenery (pine / oak / fountain / bench / lamp) — then the M3 Coaster
   * builder toggle, a separator and the build-orientation indicator (click
   * or press R to cycle; R also rotates flat rides / benches / scenery).
   */
  private buildToolDock(bottom: HTMLElement): {
    toolButtons: Map<ExpansionBuildToolMode, HTMLButtonElement>;
    rotationValue: HTMLElement;
    coasterToggleButton: HTMLButtonElement;
    objectiveGroup: HTMLElement;
    objectivePill: HTMLElement;
    /** M10 T10.3: contextual brush/deck row + its child references. */
    terrainToolGroup: HTMLElement;
    terrainBrushGroup: HTMLElement;
    brushButtons: Map<TerrainBrushSize, HTMLButtonElement>;
    terrainElevGroup: HTMLElement;
    pathLiftValue: HTMLElement;
  } {
    const bar = document.createElement('div');
    bar.className = 'hud-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Park tools and build orientation');
    const buttons = new Map<ExpansionBuildToolMode, HTMLButtonElement>();
    const listenerOptions = { signal: this.abort.signal };

    // Categorized dock groups (T5.3): each category is a labelled group of
    // native toggle buttons; categories are separated by visual dividers.
    const categories: ReadonlyArray<{
      label: string;
      tools: readonly ExpansionBuildToolMode[];
    }> = [
      { label: 'Terrain', tools: ['inspect', 'raise', 'lower'] },
      { label: 'Park builds', tools: ['path', 'burger', 'drinks', 'restroom'] },
      {
        label: 'Flat rides',
        tools: ['ferris_wheel', 'swing_carousel', 'drop_tower'],
      },
      {
        label: 'Scenery',
        tools: ['tree_pine', 'tree_oak', 'fountain', 'bench', 'lamp'],
      },
    ];
    // Sanity guard: the categories must cover the closed union exactly once.
    const covered = new Set<ExpansionBuildToolMode>();
    for (const category of categories) {
      for (const tool of category.tools) covered.add(tool);
    }
    if (
      covered.size !== EXPANSION_BUILD_TOOL_MODES.length ||
      EXPANSION_BUILD_TOOL_MODES.some((tool) => !covered.has(tool))
    ) {
      throw new Error('Dock categories do not cover EXPANSION_BUILD_TOOL_MODES');
    }

    // Post-M10 QA: the secondary build tools live in a wrapper — inline
    // (`display: contents`) on wide viewports, an on-demand drawer above the
    // dock behind the Tools toggle on narrow ones. Terrain stays on the
    // persistent bar beside the Coaster builder toggle.
    const secondary = document.createElement('div');
    secondary.className = 'hud-dock-secondary';
    secondary.id = 'hud-dock-secondary';
    this.dockSecondary = secondary;

    const toolsToggle = document.createElement('button');
    toolsToggle.type = 'button';
    toolsToggle.id = 'tools-toggle';
    toolsToggle.className = 'hud-tools-toggle';
    toolsToggle.setAttribute('aria-expanded', 'false');
    toolsToggle.setAttribute('aria-controls', 'hud-dock-secondary');
    toolsToggle.title =
      'More build tools — park builds, flat rides, scenery, terrain brush, path deck, facing and scenario';
    toolsToggle.innerHTML = ICONS.more + '<span class="btn-label">Tools</span>';
    toolsToggle.addEventListener(
      'click',
      () => this.setDockDrawer(!this.dockDrawerOpen),
      listenerOptions,
    );
    this.toolsToggleButton = toolsToggle;
    bar.append(toolsToggle);

    categories.forEach((category, index) => {
      if (index === 0) {
        bar.append(
          this.buildToolCategory(category.label, category.tools, buttons),
        );
      } else {
        secondary.append(
          this.makeSeparator(),
          this.buildToolCategory(category.label, category.tools, buttons),
        );
      }
    });
    bar.append(this.makeSeparator(), secondary);

    // M10 T10.3: contextual terrain/path controls (hidden unless Raise,
    // Lower or Path is the active tool — `update()` toggles the row):
    //   • Brush size group — 1×1 / 2×2 / 3×3 toggle buttons (keys 1/2/3).
    //     Atomic: one $20 terrain edit per click regardless of footprint.
    //   • Elevate Path group — − / + deck-level buttons (PageDown / PageUp)
    //     setting the target path-node level ($15 base + $10 per level above
    //     the tile's ground path elevation).
    const terrainGroup = document.createElement('div');
    terrainGroup.className = 'hud-cat hud-group--terrain-tools';
    terrainGroup.hidden = true;

    const brushCaption = document.createElement('span');
    brushCaption.className = 'hud-cat-label';
    brushCaption.setAttribute('aria-hidden', 'true');
    brushCaption.textContent = 'Brush';
    const brushGroup = document.createElement('div');
    brushGroup.className = 'hud-brush-group';
    brushGroup.setAttribute('role', 'group');
    brushGroup.setAttribute('aria-label', 'Terrain brush size');
    const brushButtons = new Map<TerrainBrushSize, HTMLButtonElement>();
    for (const size of TERRAIN_BRUSH_SIZES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'hud-button';
      button.dataset.brush = String(size);
      button.setAttribute(
        'aria-pressed',
        String(size === TERRAIN_BRUSH_DEFAULT_SIZE),
      );
      button.setAttribute('aria-keyshortcuts', String(size));
      button.title =
        `Terrain brush ${size}×${size} tiles (key ${size}) — ` +
        `$${TERRAIN_EDIT_COST} per edit at any size`;
      button.innerHTML =
        `${size}×${size}<span class="hud-key" aria-hidden="true">${size}</span>`;
      button.addEventListener(
        'click',
        () => this.handlers.onTerrainBrushSizeSelected(size),
        listenerOptions,
      );
      brushGroup.append(button);
      brushButtons.set(size, button);
    }

    const elevCaption = document.createElement('span');
    elevCaption.className = 'hud-cat-label';
    elevCaption.setAttribute('aria-hidden', 'true');
    elevCaption.textContent = 'Elevate path';
    const elevGroup = document.createElement('div');
    elevGroup.className = 'hud-brush-group';
    elevGroup.setAttribute('role', 'group');
    elevGroup.setAttribute('aria-label', 'Path deck height');
    const minusButton = document.createElement('button');
    minusButton.type = 'button';
    minusButton.className = 'hud-button';
    minusButton.dataset.pathElev = '-1';
    minusButton.setAttribute('aria-keyshortcuts', 'PageDown');
    minusButton.setAttribute('aria-label', 'Lower path deck target one level');
    minusButton.title =
      'Lower the path deck target one level (Page Down) — ground level is $' +
      BUILD_TOOL_COSTS.path;
    minusButton.textContent = '−';
    minusButton.addEventListener(
      'click',
      () => this.handlers.onPathElevationDelta(-1),
      listenerOptions,
    );
    const liftValue = document.createElement('span');
    liftValue.className = 'hud-lift-value';
    liftValue.dataset.hud = 'path-lift';
    liftValue.textContent = 'L0';
    const plusButton = document.createElement('button');
    plusButton.type = 'button';
    plusButton.className = 'hud-button';
    plusButton.dataset.pathElev = '1';
    plusButton.setAttribute('aria-keyshortcuts', 'PageUp');
    plusButton.setAttribute('aria-label', 'Raise path deck target one level');
    plusButton.title =
      'Raise the path deck target one level (Page Up) — +$' +
      PATH_ELEVATION_COST_PER_LEVEL +
      ' per level above ground';
    plusButton.textContent = '+';
    plusButton.addEventListener(
      'click',
      () => this.handlers.onPathElevationDelta(1),
      listenerOptions,
    );
    elevGroup.append(minusButton, liftValue, plusButton);

    terrainGroup.append(brushCaption, brushGroup, elevCaption, elevGroup);
    secondary.append(this.makeSeparator(), terrainGroup);

    // M3 coaster builder toggle: reveals/hides the track-piece palette panel.
    const coasterToggle = document.createElement('button');
    coasterToggle.type = 'button';
    coasterToggle.className = 'hud-coaster-toggle';
    coasterToggle.dataset.action = 'coaster';
    coasterToggle.setAttribute('aria-pressed', 'false');
    coasterToggle.setAttribute('aria-controls', 'hud-coaster-panel');
    coasterToggle.innerHTML =
      ICONS.coaster + '<span class="btn-label">Coaster</span>';
    coasterToggle.addEventListener(
      'click',
      () => {
        const next = coasterToggle.getAttribute('aria-pressed') !== 'true';
        // Post-M10 QA: narrow viewports keep a single secondary surface —
        // opening the builder dismisses the tools drawer.
        if (next && this.narrowQuery.matches) this.setDockDrawer(false);
        this.handlers.onCoasterModeToggled(next);
      },
      listenerOptions,
    );

    // Build orientation indicator: a native button so touch/pointer users have
    // a keyboard-alternate affordance for the R shortcut; changes are
    // announced through the live region by `update()`.
    const rotate = document.createElement('button');
    rotate.type = 'button';
    rotate.className = 'hud-rotate';
    rotate.dataset.action = 'rotate';
    rotate.setAttribute('aria-keyshortcuts', 'R');
    rotate.title = 'Rotate build orientation (R) — also rotates flat rides, benches and scenery';
    rotate.innerHTML =
      ICONS.rotate +
      '<span class="btn-label">Facing</span>' +
      '<span class="hud-rot-value" data-hud="rotation">N 0°</span>';
    rotate.addEventListener(
      'click',
      () => this.handlers.onRotateRequested(),
      { signal: this.abort.signal },
    );
    secondary.append(rotate);
    const rotationValue = rotate.querySelector<HTMLElement>(
      '[data-hud="rotation"]',
    )!;

    // M7 T7.3: scenario objective pill — scenario name, live goal chips and
    // the deadline clock. Hidden for sandbox / definition-less views (main.ts
    // calls `updateScenario(null)` there). Never a live region: the clock
    // ticks every simulated second, so it stays plain text.
    const objectiveGroup = document.createElement('div');
    objectiveGroup.className = 'hud-cat hud-group--objective';
    objectiveGroup.hidden = true;
    const objectiveCaption = document.createElement('span');
    objectiveCaption.className = 'hud-cat-label';
    objectiveCaption.setAttribute('aria-hidden', 'true');
    objectiveCaption.textContent = 'Scenario';
    const objectivePill = document.createElement('p');
    objectivePill.className = 'hud-objectives';
    objectivePill.dataset.hud = 'scenarios';
    objectivePill.setAttribute('aria-label', 'Scenario objectives');
    objectiveGroup.append(objectiveCaption, objectivePill);
    secondary.append(this.makeSeparator(), objectiveGroup);

    // The coaster builder toggle anchors the persistent bar on wide
    // viewports (and is the only build entry beside Terrain on narrow ones).
    bar.append(this.makeSeparator(), coasterToggle);

    const hint = document.createElement('p');
    hint.className = 'hud-hint';
    hint.innerHTML =
      '<kbd>W A S D</kbd> or right-drag pan &nbsp;·&nbsp; <kbd>Q</kbd>/<kbd>E</kbd> rotate camera &nbsp;·&nbsp; scroll or pinch to zoom &nbsp;·&nbsp; <kbd>Space</kbd> pause &nbsp;·&nbsp; <kbd>R</kbd> rotate build &nbsp;·&nbsp; <kbd>1</kbd>/<kbd>2</kbd>/<kbd>3</kbd> terrain brush size &nbsp;·&nbsp; <kbd>PgUp</kbd>/<kbd>PgDn</kbd> path deck height &nbsp;·&nbsp; Inspect a flat ride or guest &nbsp;·&nbsp; <kbd>Ctrl</kbd>+<kbd>Z</kbd> undo track &nbsp;·&nbsp; <kbd>Esc</kbd> exit coaster / booths / cards';

    this.pathCoach.className = 'hud-path-coach';
    this.pathCoach.hidden = true;
    this.terrainCoach.className = 'hud-terrain-coach';
    this.terrainCoach.dataset.hud = 'terrain-coach';
    this.terrainCoach.hidden = true;
    bottom.replaceChildren(bar, this.pathCoach, this.terrainCoach, hint);
    return {
      toolButtons: buttons,
      rotationValue,
      coasterToggleButton: coasterToggle,
      objectiveGroup,
      objectivePill,
      terrainToolGroup: terrainGroup,
      terrainBrushGroup: brushGroup,
      brushButtons,
      terrainElevGroup: elevGroup,
      pathLiftValue: liftValue,
    };
  }

  /**
   * Builds one labelled dock category group (T5.3) and appends its buttons to
   * `bar`, registering each in `buttons`. Costs come from the locked
   * `EXPANSION_BUILD_TOOL_COSTS` ledger table.
   */
  private buildToolCategory(
    label: string,
    tools: readonly ExpansionBuildToolMode[],
    buttons: Map<ExpansionBuildToolMode, HTMLButtonElement>,
  ): HTMLElement {
    const listenerOptions = { signal: this.abort.signal };
    const group = document.createElement('div');
    group.className = 'hud-cat';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    const caption = document.createElement('span');
    caption.className = 'hud-cat-label';
    caption.setAttribute('aria-hidden', 'true');
    caption.textContent = label;
    group.append(caption);

    for (const tool of tools) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.tool = tool;
      button.setAttribute('aria-pressed', 'false');
      const cost = EXPANSION_BUILD_TOOL_COSTS[tool];
      const costChip = cost > 0 ? `<span class="hud-cost">$${cost}</span>` : '';
      button.innerHTML =
        ICONS[tool] +
        `<span class="btn-label">${TOOL_LABELS[tool]}</span>${costChip}`;
      // M10 T10.3: visible hover/focus tooltip — the action description plus
      // the hotkey/cost facts (the cost chip stays visible on the face).
      const baseTip =
        cost > 0
          ? `${TOOL_LABELS[tool]} — $${cost} per placement`
          : `${TOOL_LABELS[tool]} — free`;
      button.title = TOOL_TOOLTIPS[tool] ?? baseTip;
      button.addEventListener(
        'click',
        () => this.handlers.onToolSelected(tool),
        listenerOptions,
      );
      group.append(button);
      buttons.set(tool, button);
    }
    return group;
  }

  /**
   * M3/M5 coaster builder panel: accessible palette over the closed
   * `TrackPieceKind` union (dock order = `COASTER_PIECE_KINDS`: the seven
   * legacy pieces, then Bank left / Bank right / Brakes / vertical loop),
   * the next-tile/heading guidance row with invalid-placement status,
   * circuit ratings + test-train chips and the Undo / Clear / Run-test
   * controls. Hidden unless the coaster builder is active.
   */
  private buildCoasterPanel(bottom: HTMLElement): {
    panel: HTMLElement;
    pieceButtons: Map<TrackPieceKind, HTMLButtonElement>;
    guideValue: HTMLElement;
    placementFeedback: HTMLElement;
    piecesChip: HTMLElement;
    ratingsChip: HTMLElement;
    trainChip: HTMLElement;
    undoButton: HTMLButtonElement;
    clearButton: HTMLButtonElement;
    runTestButton: HTMLButtonElement;
    rideControlsButton: HTMLButtonElement;
    builderTabButtons: Map<HudBuilderTab, HTMLButtonElement>;
    paletteRow: HTMLElement;
    blueprintRow: HTMLElement;
    blueprintRotateButton: HTMLButtonElement;
    blueprintButtons: Map<BlueprintId, HTMLButtonElement>;
    fleetRow: HTMLElement;
    coasterSelect: HTMLSelectElement;
  } {
    const panel = document.createElement('div');
    panel.className = 'hud-bar hud-coaster';
    panel.id = 'hud-coaster-panel';
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', 'Coaster builder');
    panel.hidden = true;
    const listenerOptions = { signal: this.abort.signal };

    // M9 T9.3: builder tab row — 'Track pieces' (the M3/M5 palette) vs.
    // 'Blueprints' (one-click catalog ghost mode). Native toggle buttons with
    // aria-pressed; main.ts routes the switch through onBuilderTabSelected.
    const tabsRow = document.createElement('div');
    tabsRow.className = 'hud-coaster-row hud-coaster-tabs';
    const tabs = document.createElement('div');
    tabs.className = 'hud-coaster-tab-group';
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', 'Coaster builder mode');
    const builderTabButtons = new Map<HudBuilderTab, HTMLButtonElement>();
    const tabLabels: ReadonlyArray<{ tab: HudBuilderTab; label: string; title: string }> = [
      {
        tab: 'pieces',
        label: 'Track pieces',
        title: 'Place track piece by piece (M3/M5 palette)',
      },
      {
        tab: 'blueprints',
        label: 'Blueprints',
        title: 'Stamp a pre-built coaster blueprint in one click',
      },
    ];
    for (const entry of tabLabels) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.tab = entry.tab;
      button.setAttribute('aria-pressed', String(entry.tab === 'pieces'));
      button.title = entry.title;
      button.textContent = entry.label;
      button.addEventListener(
        'click',
        () => this.handlers.onBuilderTabSelected(entry.tab),
        listenerOptions,
      );
      tabs.append(button);
      builderTabButtons.set(entry.tab, button);
    }
    // No catalog → no Blueprints tab (graceful degradation for tests/tooling).
    if (this.blueprintDefs.length === 0) {
      builderTabButtons.get('blueprints')!.hidden = true;
    }

    // Coaster switcher row: choose among coexisting coasters or start a new
    // one without clearing the current coasters. The native labelled select
    // exposes each unit's state; New coaster creates/selects an empty draft.
    const fleetRow = document.createElement('div');
    fleetRow.className = 'hud-coaster-row hud-coaster-fleet';
    const fleetLabel = document.createElement('label');
    fleetLabel.className = 'visually-hidden';
    fleetLabel.htmlFor = 'hud-coaster-select';
    fleetLabel.textContent = 'Active coaster';
    const coasterSelect = document.createElement('select');
    coasterSelect.id = 'hud-coaster-select';
    coasterSelect.className = 'hud-coaster-select';
    coasterSelect.title = 'Choose which coaster to build or inspect';
    coasterSelect.addEventListener(
      'change',
      () => {
        const unitId = Number(coasterSelect.value);
        if (Number.isInteger(unitId)) this.handlers.onCoasterSelected(unitId);
      },
      listenerOptions,
    );
    const newCoasterButton = document.createElement('button');
    newCoasterButton.type = 'button';
    newCoasterButton.dataset.action = 'new-coaster';
    newCoasterButton.title = 'Start another coaster without clearing the others';
    newCoasterButton.innerHTML =
      ICONS.plus + '<span class="btn-label">New coaster</span>';
    newCoasterButton.addEventListener(
      'click',
      () => this.handlers.onNewCoasterRequested(),
      listenerOptions,
    );
    fleetRow.append(fleetLabel, coasterSelect, newCoasterButton);

    // Palette row: one native labelled toggle button per closed piece kind.
    const palette = document.createElement('div');
    palette.className = 'hud-coaster-row';
    palette.setAttribute('role', 'toolbar');
    palette.setAttribute('aria-label', 'Track pieces');
    const pieceButtons = new Map<TrackPieceKind, HTMLButtonElement>();
    for (const piece of COASTER_PIECE_KINDS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.piece = piece;
      button.setAttribute('aria-pressed', 'false');
      button.title = PIECE_LABELS[piece];
      button.innerHTML =
        ICONS[piece] + `<span class="btn-label">${PIECE_LABELS[piece]}</span>`;
      button.addEventListener(
        'click',
        () => this.handlers.onPieceSelected(piece),
        listenerOptions,
      );
      if (piece === 'bank_left') {
        // Visual split: the seven legacy pieces vs. the four M5 specials.
        palette.append(this.makeSeparator());
        const specials = document.createElement('span');
        specials.className = 'hud-cat-label';
        specials.setAttribute('aria-hidden', 'true');
        specials.textContent = 'Specials';
        palette.append(specials);
      }
      palette.append(button);
      pieceButtons.set(piece, button);
    }

    // M9 T9.3: blueprint catalog row (hidden unless the Blueprints tab is
    // active): one toggle button per locked catalog blueprint (name + exact
    // estimated cost) plus a dedicated rotate control exposing the R
    // keyboard alternate.
    const blueprintRow = document.createElement('div');
    blueprintRow.className = 'hud-coaster-row hud-blueprint-row';
    blueprintRow.setAttribute('role', 'group');
    blueprintRow.setAttribute('aria-label', 'Blueprint catalog');
    blueprintRow.hidden = true;
    const blueprintButtons = new Map<BlueprintId, HTMLButtonElement>();
    for (const blueprint of this.blueprintDefs) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.blueprint = blueprint.id;
      button.setAttribute('aria-pressed', 'false');
      button.title = `${blueprint.description} — estimated $${blueprint.estimatedCost.toLocaleString('en-US')}`;
      button.innerHTML = ICONS.blueprint;
      const name = document.createElement('span');
      name.className = 'btn-label';
      name.textContent = blueprint.name;
      const cost = document.createElement('span');
      cost.className = 'hud-coaster-chip';
      cost.textContent = `$${blueprint.estimatedCost.toLocaleString('en-US')}`;
      button.append(name, cost);
      button.addEventListener(
        'click',
        () => this.handlers.onBlueprintSelected(blueprint.id),
        listenerOptions,
      );
      blueprintRow.append(button);
      blueprintButtons.set(blueprint.id, button);
    }
    const blueprintRotate = document.createElement('button');
    blueprintRotate.type = 'button';
    blueprintRotate.dataset.action = 'blueprint-rotate';
    blueprintRotate.setAttribute('aria-keyshortcuts', 'R');
    blueprintRotate.title = 'Rotate the blueprint ghost (R)';
    blueprintRotate.innerHTML =
      ICONS.rotate + '<span class="btn-label">Rotate</span>';
    blueprintRotate.addEventListener(
      'click',
      () => this.handlers.onBlueprintRotateRequested(),
      listenerOptions,
    );
    // Rotate sits beside the builder tabs (not under the blueprint grid) so
    // the desktop side card fits its compact height budget without scrolling.
    tabsRow.append(tabs, blueprintRotate);

    // Info row: guidance/status text + summary chips.
    const info = document.createElement('div');
    info.className = 'hud-coaster-row hud-coaster-info';
    const guide = document.createElement('p');
    guide.className = 'hud-coaster-guide';
    guide.dataset.hud = 'coaster-guide';
    guide.dataset.state = 'info';
    guide.textContent = 'Choose a heading with R, then click a tile to place the first station piece.';
    const chips = document.createElement('div');
    chips.className = 'hud-coaster-chips';
    const piecesChip = document.createElement('span');
    piecesChip.className = 'hud-coaster-chip';
    piecesChip.textContent = '0 pieces';
    const ratingsChip = document.createElement('span');
    ratingsChip.className = 'hud-coaster-chip';
    ratingsChip.textContent = 'No ratings yet';
    const trainChip = document.createElement('span');
    trainChip.className = 'hud-coaster-chip';
    trainChip.textContent = 'Train: idle';
    // Cost + train are short and share the first wrapped row; the ratings
    // chip takes its own row when wide, keeping the desktop card compact.
    chips.append(piecesChip, trainChip, ratingsChip);
    const instructions = document.createElement('div');
    instructions.className = 'hud-coaster-instructions';
    const placementFeedback = document.createElement('p');
    placementFeedback.className = 'hud-coaster-guide';
    placementFeedback.dataset.hud = 'coaster-placement-feedback';
    placementFeedback.hidden = true;
    // Only committed rejections are announced, via the existing HUD status.
    instructions.append(guide, placementFeedback);
    info.append(chips);

    // Actions row: Undo / Clear / Run-test.
    const actions = document.createElement('div');
    actions.className = 'hud-coaster-row hud-coaster-actions';
    const undo = document.createElement('button');
    undo.type = 'button';
    undo.dataset.action = 'undo';
    undo.setAttribute('aria-keyshortcuts', 'Control+Z');
    undo.title = 'Undo the last track piece (Ctrl+Z)';
    undo.innerHTML = ICONS.undo + '<span class="btn-label">Undo</span>';
    undo.disabled = true;
    undo.addEventListener(
      'click',
      () => this.handlers.onUndoRequested(),
      listenerOptions,
    );
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.dataset.action = 'clear';
    clear.title = 'Clear the whole coaster';
    clear.innerHTML = ICONS.clear + '<span class="btn-label">Clear</span>';
    clear.disabled = true;
    clear.addEventListener(
      'click',
      () => this.handlers.onClearRequested(),
      listenerOptions,
    );
    const runTest = document.createElement('button');
    runTest.type = 'button';
    runTest.dataset.action = 'run-test';
    runTest.title = 'Dispatch the test train again';
    runTest.innerHTML = ICONS.play + '<span class="btn-label">Run test</span>';
    runTest.hidden = true;
    runTest.addEventListener(
      'click',
      () => this.handlers.onRunTestRequested(),
      listenerOptions,
    );
    // QA-03 (docs/PLAYTHROUGH_QA.md): after a circuit closes the builder
    // surfaces a REAL next step — a visible, labeled mouse/touch/keyboard
    // affordance (native button: 44px target, focusable, tabbable) that
    // opens the Ride inspector card with the booth placement and ride
    // controls. Hidden until the circuit closes (update() drives it), so it
    // never competes with the build actions while the track is open.
    const rideControls = document.createElement('button');
    rideControls.type = 'button';
    rideControls.dataset.action = 'ride-controls';
    rideControls.title =
      'Open the Ride inspector — place the entrance and exit booths, then open the ride';
    rideControls.innerHTML =
      ICONS.star + '<span class="btn-label">Ride controls</span>';
    rideControls.hidden = true;
    rideControls.addEventListener(
      'click',
      () => this.handlers.onRideControlsRequested(),
      listenerOptions,
    );
    actions.append(undo, clear, runTest, rideControls);

    panel.append(tabsRow, fleetRow, instructions, palette, blueprintRow, info, actions);
    // Fixed overlay out of flow so opening the builder never stretches the
    // footer. On narrow layouts CSS floats it above the dock; on desktop it
    // docks right under the top bar, opposite guided building, so the park
    // centre stays visible and clickable while placing a coaster.
    //
    // Mount site: a DIRECT child of #hud-bottom (the `.hud--bottom` wrapper),
    // never on <body> and never inside the dock's `.hud-bar`:
    //   • inside a `.hud` ancestor the panel's native buttons inherit the
    //     shared `.hud button` styling (44px hit targets, 18px icons,
    //     aria-pressed accent, :focus-visible outlines) — a <body> mount
    //     matched none of those `.hud`-scoped selectors;
    //   • the dock bar's `backdrop-filter` would become the containing block
    //     for `position: fixed` descendants and break the viewport anchoring
    //     (and its narrow-viewport `> .hud-sep` filtering rules would fight
    //     the panel's own rows);
    //   • the panel is out of flow, so #hud-bottom's ResizeObserver height
    //     (`--hud-dock-h`) and every panel anchored to it stay valid;
    //   • pointer passthrough is unchanged: `.hud` is pointer-events: none,
    //     the `.hud-bar` panel re-enables input on itself only.
    bottom.append(panel);

    return {
      panel,
      pieceButtons,
      guideValue: guide,
      placementFeedback,
      piecesChip,
      ratingsChip,
      trainChip,
      undoButton: undo,
      clearButton: clear,
      runTestButton: runTest,
      rideControlsButton: rideControls,
      builderTabButtons,
      paletteRow: palette,
      blueprintRow,
      blueprintRotateButton: blueprintRotate,
      blueprintButtons,
      fleetRow,
      coasterSelect,
    };
  }

  private makeSeparator(): HTMLElement {
    const sep = document.createElement('span');
    sep.className = 'hud-sep';
    sep.setAttribute('aria-hidden', 'true');
    return sep;
  }

  /**
   * Post-M10 QA: open/close the narrow-viewport menu drawer (secondary top-
   * bar controls). On wide viewports the wrapper is `display: contents`, so
   * the `is-open` class is inert and the controls stay inline.
   */
  private setMenuOpen(open: boolean): void {
    if (this.menuOpen === open) return;
    this.menuOpen = open;
    this.topSecondary.classList.toggle('is-open', open);
    this.menuToggleButton.setAttribute('aria-expanded', String(open));
  }

  /**
   * Post-M10 QA: open/close the narrow-viewport tools drawer (secondary build
   * controls). Narrow viewports keep a single secondary surface above the
   * dock so the map centre stays hit-testable — opening the drawer hands the
   * coaster builder back (its panel reopens on demand from the persistent
   * Coaster toggle).
   */
  private setDockDrawer(open: boolean): void {
    if (this.dockDrawerOpen === open) return;
    this.dockDrawerOpen = open;
    this.dockSecondary.classList.toggle('is-open', open);
    this.toolsToggleButton.setAttribute('aria-expanded', String(open));
    if (open && this.narrowQuery.matches && this.lastCoasterActive === true) {
      this.handlers.onCoasterModeToggled(false);
    }
    if (open) {
      // Post-M10 QA: only one transient surface at a time on narrow
      // viewports — the inspector card collapses when the drawer opens.
      document.dispatchEvent(new CustomEvent('cf:hud-dock-drawer-opened'));
    }
  }

  // --- Public API -----------------------------------------------------------

  /**
   * M8 T8.3: reflect the SoundEngine's state into the top-bar audio controls.
   * Called by main.ts on every mute / volume / support change (and once at
   * startup). The group stays hidden until the engine reports Web Audio
   * support; every DOM write is change-cached, so the volume slider is never
   * rewritten mid-drag and the mute label only flips on an actual state
   * change.
   */
  setAudioControls(state: {
    readonly supported: boolean;
    readonly muted: boolean;
    readonly volume: number;
  }): void {
    if (state.supported !== this.lastAudioSupported) {
      this.lastAudioSupported = state.supported;
      this.audioGroup.hidden = !state.supported;
    }
    if (state.muted !== this.lastAudioMuted) {
      this.lastAudioMuted = state.muted;
      this.audioMuted = state.muted;
      this.audioMuteButton.setAttribute('aria-pressed', String(state.muted));
      this.audioMuteButton.setAttribute(
        'aria-label',
        state.muted ? 'Unmute audio' : 'Mute audio',
      );
      this.audioMuteLabel.textContent = state.muted ? 'Sound off' : 'Sound on';
    }
    const percent = Math.round(Math.min(1, Math.max(0, state.volume)) * 100);
    if (percent !== this.lastAudioVolumePercent) {
      this.lastAudioVolumePercent = percent;
      this.audioVolumeInput.value = String(percent);
    }
  }

  /**
   * Refresh the HUD from the latest park snapshot. Called once per animation
   * frame; DOM is only touched when a displayed value changed, and the live
   * region is only written for discrete tool/speed/orientation/piece switches.
   */
  update(state: HudCoasterState): void {
    const coachText = state.pathCoach ?? '';
    this.pathCoach.hidden = coachText === '';
    if (this.pathCoach.textContent !== coachText) this.pathCoach.textContent = coachText;
    const terrainCoachText = state.terrainCoach?.text ?? '';
    this.terrainCoach.hidden = terrainCoachText === '';
    if (this.terrainCoach.textContent !== terrainCoachText) this.terrainCoach.textContent = terrainCoachText;
    this.terrainCoach.toggleAttribute('data-blocked', state.terrainCoach?.blocked === true);
    if (state.cash !== this.lastCash) {
      this.lastCash = state.cash;
      this.cashValue.textContent = formatCash(state.cash);
    }
    if (state.guests !== this.lastGuests) {
      this.lastGuests = state.guests;
      this.guestsValue.textContent = String(state.guests);
    }
    if (state.parkRating !== this.lastRating) {
      this.lastRating = state.parkRating;
      this.ratingValue.textContent = String(state.parkRating);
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

    // --- M10 T10.3: terrain brush + path deck controls -----------------------
    // The contextual row shows the brush group for Raise/Lower and the deck
    // group for Path; everything else hides it. All writes change-cached.
    const brushSize = state.terrainBrushSize ?? TERRAIN_BRUSH_DEFAULT_SIZE;
    const liftLevels = state.pathLiftLevels ?? 0;
    const terrainGroupTool: 'terrain' | 'path' | 'none' =
      state.toolMode === 'raise' || state.toolMode === 'lower'
        ? 'terrain'
        : state.toolMode === 'path'
          ? 'path'
          : 'none';
    if (terrainGroupTool !== this.lastTerrainGroup) {
      this.lastTerrainGroup = terrainGroupTool;
      this.terrainToolGroup.hidden = terrainGroupTool === 'none';
      this.terrainBrushGroup.hidden = terrainGroupTool !== 'terrain';
      this.terrainElevGroup.hidden = terrainGroupTool !== 'path';
      // Post-M10 QA: on narrow viewports the contextual brush/deck row lives
      // in the tools drawer — reveal it automatically when Raise, Lower or
      // Path becomes the active tool.
      if (
        terrainGroupTool !== 'none' &&
        this.narrowQuery.matches &&
        !this.dockDrawerOpen
      ) {
        this.setDockDrawer(true);
      }
    }
    if (brushSize !== this.lastTerrainBrush) {
      this.lastTerrainBrush = brushSize;
      for (const [size, button] of this.brushButtons) {
        button.setAttribute('aria-pressed', String(size === brushSize));
      }
    }
    if (liftLevels !== this.lastPathLift) {
      this.lastPathLift = liftLevels;
      this.pathLiftValue.textContent = `L${liftLevels}`;
    }
    // M9 advisory: surface the effective admission fee on the Finances
    // button tooltip (change-cached; optional during the lock window).
    if (
      state.parkEntryFee !== undefined &&
      state.parkEntryFee !== this.lastEntryFee
    ) {
      this.lastEntryFee = state.parkEntryFee;
      this.financesButton.title =
        `Finances & marketing — admission fee $${state.parkEntryFee}, ` +
        'bank loan, monthly cash flow and campaigns';
    }
    if (state.buildRotation !== this.lastRotation) {
      const face = ROTATION_FACES[state.buildRotation];
      this.rotationValue.textContent = `${face.compass} ${state.buildRotation}°`;
    }

    // --- M3 coaster dock ----------------------------------------------------
    const coasterActive = state.coaster.active;
    if (coasterActive !== this.lastCoasterActive) {
      this.coasterToggleButton.setAttribute('aria-pressed', String(coasterActive));
      this.coasterPanel.hidden = !coasterActive;
    }
    for (const [piece, button] of this.pieceButtons) {
      const pressed = coasterActive && state.coaster.pieceType === piece;
      const current = button.getAttribute('aria-pressed');
      if (current !== String(pressed)) {
        button.setAttribute('aria-pressed', String(pressed));
      }
    }

    // M9 T9.3: builder tab + blueprint catalog sync (change-cached).
    for (const [tab, button] of this.builderTabButtons) {
      const pressed = coasterActive && state.builderTab === tab;
      const current = button.getAttribute('aria-pressed');
      if (current !== String(pressed)) {
        button.setAttribute('aria-pressed', String(pressed));
      }
    }
    const showPalette = coasterActive && state.builderTab === 'pieces';
    if (this.paletteRow.hidden !== !showPalette) {
      this.paletteRow.hidden = !showPalette;
    }
    // On a finished circuit the catalog is not actionable (selecting a
    // blueprint starts a new coaster via New coaster / the Blueprints tab),
    // so hide it to keep the compact side card clear of the dock on every
    // font metric.
    const showBlueprints =
      coasterActive && state.builderTab === 'blueprints' && !state.coasterClosed;
    if (this.blueprintRow.hidden !== !showBlueprints) {
      this.blueprintRow.hidden = !showBlueprints;
    }
    const showRotate = showBlueprints && this.blueprintDefs.length > 0;
    if (this.blueprintRotateButton.hidden !== !showRotate) {
      this.blueprintRotateButton.hidden = !showRotate;
    }
    const fleet = state.coasterFleet;
    const fleetVisible = coasterActive && fleet !== undefined && fleet.length > 0;
    if (this.fleetRow.hidden !== !fleetVisible) {
      this.fleetRow.hidden = !fleetVisible;
    }
    if (fleetVisible && fleet !== undefined) {
      const activeId = fleet.find((unit) => unit.active)?.unitId ?? fleet[0].unitId;
      const fleetKey =
        `${activeId}|` +
        fleet.map((unit) => `${unit.unitId}:${unit.label}:${unit.status}`).join('|');
      if (fleetKey !== this.lastFleetKey) {
        this.lastFleetKey = fleetKey;
        const fragment = document.createDocumentFragment();
        for (const unit of fleet) {
          const option = document.createElement('option');
          option.value = String(unit.unitId);
          option.textContent = `${unit.label} — ${unit.status}`;
          fragment.append(option);
        }
        this.coasterSelect.replaceChildren(fragment);
        this.coasterSelect.value = String(activeId);
      } else if (this.coasterSelect.value !== String(activeId)) {
        this.coasterSelect.value = String(activeId);
      }
    }
    for (const [id, button] of this.blueprintButtons) {
      const pressed = showBlueprints && state.activeBlueprintId === id;
      const current = button.getAttribute('aria-pressed');
      if (current !== String(pressed)) {
        button.setAttribute('aria-pressed', String(pressed));
      }
    }

    if (coasterActive) {
      const blueprintTab = state.builderTab === 'blueprints';
      // Blueprint guidance includes its preview verdict. Manual placement
      // keeps the next-tile instruction visible above any feedback.
      let guideText: string;
      let guideState: 'info' | 'error';
      if (blueprintTab) {
        const status = state.blueprintStatus;
        if (state.coasterClosed) {
          guideText =
            // QA-03 + multi-coaster: name the concrete next actions in the shared actions row.
            'Circuit closed — open it with Ride controls, or build another with New coaster.';
          guideState = 'info';
        } else if (state.activeBlueprintId === null) {
          guideText =
            'Build a complete coaster: choose a blueprint below, then point at the park to preview it. Use Track pieces to build your own.';
          guideState = 'info';
        } else if (status === null) {
          guideText =
            'Hover the park to preview the blueprint. R rotates it; click a tile to build.';
          guideState = 'info';
        } else if (status.error !== null) {
          guideText = describeBlueprintPlacementError(status.error, status.cost);
          guideState = 'error';
        } else {
          const face = ROTATION_FACES[status.rotation];
          guideText = `Ready to place — $${status.cost.toLocaleString('en-US')}, facing ${face.compass} ${status.rotation}°. Click a tile to build.`;
          guideState = 'info';
        }
      } else if (state.coasterClosed) {
        guideText = state.rideOpen
          ? 'Circuit closed — ride operations run the trains while the ride is open.'
          : // QA-03: point at the concrete next action instead of leaving the
            // player to discover the ride controls on their own.
            'Circuit closed — open it with Ride controls, or build another with New coaster.';
        guideState = 'info';
      } else if (state.placementHint !== null) {
        const hint = state.placementHint;
        const face = ROTATION_FACES[hint.heading];
        guideText = `Click inside the marked square (${hint.x}, ${hint.z}) on the ground · facing ${face.compass} · height ${hint.y.toFixed(1)}`;
        guideState = 'info';
      } else {
        guideText = 'Choose a heading with R, then click a tile to place the first station piece.';
        guideState = 'info';
      }
      const hintKey = `${guideState}|${guideText}`;
      if (hintKey !== this.lastHintKey) {
        this.lastHintKey = hintKey;
        this.guideValue.textContent = guideText;
        this.guideValue.dataset.state = guideState;
      }
      let feedbackState = 'ready';
      let feedbackText = '';
      if (!blueprintTab && !state.coasterClosed) {
        const rideability = state.rideabilityFeedback;
        if (rideability?.blocking) {
          feedbackState = 'error';
          feedbackText = describeRideabilityIssue(rideability.issue, true);
        } else if (state.placementError !== null) {
          feedbackState = 'error';
          feedbackText = describePlacementError(state.placementError);
        } else if (rideability !== null) {
          feedbackState = 'warning';
          feedbackText = describeRideabilityIssue(rideability.issue, false);
        } else if (state.placementReady) {
          const piece = state.coaster.pieceType;
          feedbackText = `Ready — click to place ${PIECE_LABELS[piece]}.`;
          if (piece === 'vertical_loop') feedbackText += ` Needs ${VERTICAL_LOOP_MIN_ENTRY_SPEED} m/s on entry.`;
        }
      }
      if (this.placementFeedback.textContent !== feedbackText) {
        this.placementFeedback.textContent = feedbackText;
        this.placementFeedback.dataset.state = feedbackState;
        this.placementFeedback.hidden = feedbackText === '';
      }
      // Reserve the feedback line during a chain so the piece buttons don't
      // move when the pointer leaves the map to choose one.
      this.placementFeedback.toggleAttribute('data-reserve', !blueprintTab && state.placementHint !== null);

      // Undo/Clear stay driven by the chain length on both tabs.
      if (state.coasterNodeCount !== this.lastNodeCount) {
        this.lastNodeCount = state.coasterNodeCount;
        this.undoButton.disabled = state.coasterNodeCount === 0;
        this.clearButton.disabled = state.coasterNodeCount === 0;
      }

      const ratingsKey = state.coasterRatings
        ? `${state.coasterRatings.excitement.toFixed(2)}|${state.coasterRatings.intensity.toFixed(2)}|${state.coasterRatings.nausea.toFixed(2)}`
        : '';
      // Summary chips — shared nodes across both tabs; the cache key includes
      // the active tab so switching tabs always re-renders them.
      const blueprintStatus = state.blueprintStatus;
      const chipKey = blueprintTab
        ? blueprintStatus === null
          ? 'bp|none'
          : `bp|${blueprintStatus.cost}|${blueprintStatus.ratings === null ? '-' : `${blueprintStatus.ratings.excitement.toFixed(2)}|${blueprintStatus.ratings.intensity.toFixed(2)}`}`
        : `pieces|${state.coasterNodeCount}|${ratingsKey}`;
      if (chipKey !== this.lastChipKey) {
        this.lastChipKey = chipKey;
        if (blueprintTab) {
          this.piecesChip.textContent =
            blueprintStatus === null
              ? 'No hover yet'
              : `Cost $${blueprintStatus.cost.toLocaleString('en-US')}`;
          this.ratingsChip.textContent =
            blueprintStatus === null || blueprintStatus.ratings === null
              ? 'No ratings yet'
              : `Excitement ${blueprintStatus.ratings.excitement.toFixed(1)} · Intensity ${blueprintStatus.ratings.intensity.toFixed(1)} · Nausea ${blueprintStatus.ratings.nausea.toFixed(1)}`;
        } else {
          this.piecesChip.textContent = `${state.coasterNodeCount} ${state.coasterNodeCount === 1 ? 'piece' : 'pieces'}`;
          this.ratingsChip.textContent = state.coasterRatings
            ? `Excitement ${state.coasterRatings.excitement.toFixed(1)} · Intensity ${state.coasterRatings.intensity.toFixed(1)} · Nausea ${state.coasterRatings.nausea.toFixed(1)}`
            : 'No ratings yet';
        }
      }

      const speedTenth = Math.round(state.trainSpeed * 10);
      const trainKey = `${state.trainState ?? 'none'}|${speedTenth}`;
      if (trainKey !== this.lastTrainKey) {
        this.lastTrainKey = trainKey;
        this.trainChip.textContent =
          state.trainState === null
            ? 'Train: none'
            : state.trainState === 'running'
              ? `Train: running · ${(speedTenth / 10).toFixed(1)} m/s`
              : `Train: ${state.trainState}`;
      }

      // T4.3: the free test run only exists while the ride phase is 'closed';
      // while open/stalled, operations owns dispatch.
      const showRunTest =
        state.coasterClosed && state.trainState !== 'running' && !state.rideOpen;
      if (this.runTestButton.hidden !== !showRunTest) {
        this.runTestButton.hidden = !showRunTest;
      }
      // QA-03: the next-step affordance appears as soon as the circuit
      // closes (the panel itself only renders while the builder is open).
      const showRideControls = state.coasterClosed;
      if (this.rideControlsButton.hidden !== !showRideControls) {
        this.rideControlsButton.hidden = !showRideControls;
      }
    }

    // M6 T6.3: staff drawer disclosure state + one discrete announcement per
    // open/close transition (never per-frame).
    if (state.staffPanelOpen !== this.lastStaffPanelOpen) {
      this.staffPanelOpen = state.staffPanelOpen;
      this.staffToggleButton.setAttribute(
        'aria-expanded',
        String(state.staffPanelOpen),
      );
      if (this.primed && this.lastStaffPanelOpen !== null) {
        this.announce(
          state.staffPanelOpen
            ? 'Staff & guest thoughts panel open.'
            : 'Staff & guest thoughts panel closed.',
        );
      }
    }
    this.lastStaffPanelOpen = state.staffPanelOpen;

    // M7 T7.3: research drawer disclosure state + one discrete announcement
    // per open/close transition (never per-frame).
    if (state.researchPanelOpen !== this.lastResearchPanelOpen) {
      this.researchPanelOpen = state.researchPanelOpen;
      this.researchToggleButton.setAttribute(
        'aria-expanded',
        String(state.researchPanelOpen),
      );
      if (this.primed && this.lastResearchPanelOpen !== null) {
        this.announce(
          state.researchPanelOpen
            ? 'Research & development panel open.'
            : 'Research & development panel closed.',
        );
      }
    }
    this.lastResearchPanelOpen = state.researchPanelOpen;

    // --- Discrete announcements (at most one per frame; tool wins over the
    //     coaster-mode side effect of selecting another tool) ---------------
    if (this.primed) {
      if (this.lastTool !== null && state.toolMode !== this.lastTool) {
        this.announce(toolAnnouncement(state.toolMode));
      } else if (this.lastSpeed !== null && state.simSpeed !== this.lastSpeed) {
        this.announce(SPEED_ANNOUNCEMENTS[state.simSpeed]);
      } else if (
        this.lastRotation !== null &&
        state.buildRotation !== this.lastRotation
      ) {
        this.announce(
          `Facing ${ROTATION_FACES[state.buildRotation].name}, ${state.buildRotation} degrees`,
        );
      } else if (
        this.lastCoasterActive !== null &&
        coasterActive !== this.lastCoasterActive
      ) {
        this.announce(
          coasterActive
            ? 'Coaster builder on. Place a station piece first.'
            : 'Coaster builder off.',
        );
      } else if (this.lastPiece !== null && state.coaster.pieceType !== this.lastPiece) {
        this.announce(`${PIECE_LABELS[state.coaster.pieceType]} selected.`);
      } else if (
        this.lastBuilderTab !== null &&
        state.builderTab !== this.lastBuilderTab
      ) {
        this.announce(
          state.builderTab === 'blueprints'
            ? 'Blueprints tab. Choose a blueprint, press R to rotate, then click a tile to place it.'
            : 'Track pieces tab.',
        );
      } else if (
        state.activeBlueprintId !== null &&
        state.activeBlueprintId !== this.lastBlueprintId
      ) {
        // First selection (last === null) announces too — the null guards on
        // the branches above only suppress the priming frame.
        const def = this.blueprintDefs.find(
          (entry) => entry.id === state.activeBlueprintId,
        );
        this.announce(
          def === undefined
            ? 'Blueprint selected.'
            : `${def.name} selected — estimated $${def.estimatedCost.toLocaleString('en-US')}. R rotates; click a tile to place.`,
        );
      } else if (
        this.lastBlueprintRotation !== null &&
        state.blueprintRotation !== this.lastBlueprintRotation
      ) {
        this.announce(
          `Blueprint facing ${ROTATION_FACES[state.blueprintRotation].name}, ${state.blueprintRotation} degrees`,
        );
      }
    }
    this.primed = true;
    this.lastTool = state.toolMode;
    this.lastSpeed = state.simSpeed;
    this.lastRotation = state.buildRotation;
    this.lastCoasterActive = coasterActive;
    this.lastPiece = state.coaster.pieceType;
    this.lastBuilderTab = state.builderTab;
    this.lastBlueprintId = state.activeBlueprintId;
    this.lastBlueprintRotation = state.blueprintRotation;
  }

  /** Push a discrete message to the polite live region (never per-frame). */
  announce(message: string): void {
    this.mount.status.textContent = message;
  }

  /**
   * M7 T7.3: refresh the bottom-dock scenario objective pill from the live
   * `ScenarioView`. `null` (sandbox / no definitions) hides the pill. The
   * pill is change-cached (rebuilt only when a rendered chip changed) and is
   * never a live region — discrete scenario outcomes are announced by
   * main.ts through the shared polite live region instead.
   */
  updateScenario(view: ScenarioView | null): void {
    if (view === null) {
      if (!this.objectiveGroup.hidden) {
        this.objectiveGroup.hidden = true;
        this.lastScenarioKey = null;
      }
      return;
    }
    const chips: string[] = [view.definition.name];
    if (view.definition.timeLimitSeconds !== null) {
      chips.push(
        `⏳ ${formatSecondsClock(view.remainingSeconds ?? 0)} left`,
      );
    } else if (view.status === 'won' || view.status === 'lost') {
      chips.push(formatMonths(view.elapsedSeconds));
    }
    for (const objective of view.getObjectiveProgress()) {
      chips.push(
        `${objective.label} ${formatObjectiveMetric(objective.current, objective.unit)}/${formatObjectiveMetric(objective.target, objective.unit)}${objective.completed ? ' ✓' : ''}`,
      );
    }
    if (view.status === 'won') chips.push('Won');
    else if (view.status === 'lost') chips.push('Lost');
    const key = `${view.status}|${chips.join('|')}`;
    if (key === this.lastScenarioKey) return;
    this.lastScenarioKey = key;
    this.objectivePill.replaceChildren(
      ...chips.map((text) => {
        const chip = document.createElement('span');
        chip.className = 'hud-objective-chip';
        chip.textContent = text;
        return chip;
      }),
    );
    if (this.objectiveGroup.hidden) this.objectiveGroup.hidden = false;
  }

  /** M6 T6.3: focus the staff toggle — used as the focus fallback when the
   * staff drawer closes while one of its controls has focus. */
  focusStaffToggle(): void {
    this.staffToggleButton.focus();
  }

  /** M7 T7.3: focus the research toggle — focus fallback when the research
   * drawer closes while one of its controls has focus. */
  focusResearchToggle(): void {
    this.researchToggleButton.focus();
  }

  /** Remove all listeners and built DOM (used on teardown / hot reload). */
  dispose(): void {
    this.abort.abort();
    this.mount.top.replaceChildren();
    this.mount.bottom.replaceChildren();
    this.mount.status.textContent = '';
    // The builder panel is a fixed overlay mounted inside #hud-bottom, so
    // the replaceChildren() above already detached it; remove() is a
    // defensive no-op that keeps teardown correct regardless of mount site.
    this.coasterPanel.remove();
  }
}