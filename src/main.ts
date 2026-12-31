/**
 * CoasterForge — application entry point (Lane 3, T1.3; M2 build tools T2.3;
 * M3 coaster builder wiring T3.3; M4 ride operations wiring T4.3; M5 park
 * expansion wiring T5.3; M6 staff & park management wiring T6.3).
 *
 * Wires the lanes together:
 *   • `WorldMap` (src/core/grid)              — terrain + path/stall/track/scenery truth (Lane 1, T5.1)
 *   • `EconomyManager` (src/core/economy)     — cash ledger (Lane 1)
 *   • `GuestManager` (src/core/guests)        — deterministic guest sim (Lane 1)
 *   • `CoasterBuilder` / `CoasterPhysics`     — circuit chain + 1D physics (Lane 1, T3.1/T5.1)
 *   • `CoasterOperations` (src/core/coaster)  — M4 ride lifecycle: T4.1
 *     queue/boarding/riding, booth pairs, open/close (Lane 1)
 *   • `FlatRideManager` (src/core/rides)      — M5 flat-ride placement, queues,
 *     boarding, cycles and revenue (Lane 1, T5.1)
 *   • `StaffManager` (src/core/staff)         — M6 staff AI, wages, ride
 *     breakdowns/dispatch/repairs, handyman litter patrol and the cached
 *     0–999 park rating (Lane 1, T6.1)
 *   • `ResearchManager` (src/core/economy)    — M7 monthly R&D funding,
 *     points and deterministic unlocks (Lane 1, T7.1)
 *   • `ScenarioManager` (src/core/scenarios)  — M7 scenario lifecycle,
 *     objectives, win/defeat status and the theme-palette source (Lane 1,
 *     T7.1); also the `ThemePaletteView` for Lane 2
 *   • `SaveLoadManager` (src/core/sim)        — M7 bounded JSON capture /
 *     validate / atomic hydration (Lane 1, T7.1)
 *   • `SimulationEngine` (src/core/sim)       — M8 T8.1 deterministic
 *     fixed-step orchestrator (sole dispatcher from T8.3 on) + bounded
 *     committed-only audio-event queue (Lane 1)
 *   • `SoundEngine` (src/audio)               — M8 T8.3 procedural Web Audio
 *     synthesizer: oscillator + filtered-noise effects keyed off the drained
 *     `AudioEvent` tags, speed-modulated wind, mute/master volume (Lane 3)
 *   • `SceneManager` (src/render)             — WebGL diorama + camera + coaster
 *     + flat-ride/scenery/staff views (Lane 2)
 *   • `HudOverlay` + `RideInspector` + `StaffPanel` + `ResearchPanel` +
 *     `ScenarioModal`/`ScenarioOutcomeDialog` + `SaveLoadDialog` (src/ui) —
 *     frosted-glass HUD (rating badge + staff/research toggles + scenario
 *     objective pill + save/load), floating ride card (breakdown banner),
 *     Staff & Guest Thoughts drawer, R&D drawer, scenario selector /
 *     win-defeat overlay / load-park native dialogs (Lane 3)
 *
 * Responsibilities owned here:
 *   • fixed-step simulation clock (sim time advances in PHYSICS_DT = 0.016 s
 *     steps scaled by the selected speed through the M8 `SimulationEngine` —
 *     the SOLE fixed-step dispatcher per the locked contract: one
 *     `engine.tick(PHYSICS_DT)` replaces the direct M7 manager sequence and
 *     the manual elapsed-seconds increment; the engine advances the bound
 *     `parkClock` and runs `GuestManager.tick`,
 *     `FlatRideManager.tick`, `CoasterOperations.tick`, `StaffManager.tick`,
 *     `CoasterPhysics.tick`, `ResearchManager.tick` AND `ScenarioManager.tick`
 *     each once per fixed step — guests → flatRides → operations → staff
 *     → physics → research → scenario (the locked M6/M7 order) — with that
 *     constant, paused while an M7 native dialog is open; rendering uses the
 *     real frame delta);
 *   • input routing: WASD / right-drag pan, Q/E camera rotate, R build /
 *     booth rotation, wheel zoom, Ctrl+Z undo (gated to coaster mode), Esc
 *     cancels booth placement, the staff drawer, flat-ride selection or exits
 *     coaster mode, and pointer tile picking (plus hover ghost previews) that
 *     dispatches the active HUD tool — the Inspect tool also picks flat rides
 *     by tile for inspection/pricing;
 *   • economy rules: check `EconomyManager.canAfford(cost)` BEFORE an edit or
 *     placement, then charge exactly the contract cost (`TERRAIN_EDIT_COST`,
 *     `BUILD_TOOL_COSTS`, `FLAT_RIDE_BUILD_COSTS`, `SCENERY_BUILD_COSTS`)
 *     only after the map/manager reports success (M3 building and test runs
 *     are free — no money moves; M4 booths are free too; M6 hiring is free —
 *     `StaffManager` charges monthly wages on its own);
 *   • coaster wiring: builder placement → closure detection →
 *     `physics.setCoaster(coaster)` (auto-dispatches the free test train) →
 *     `physics.tick(PHYSICS_DT)` per fixed step; undo/clear release the
 *     circuit with `physics.setCoaster(null)`.
 *   • ride operations (M4/T4.3): `operations` is constructed with the locked
 *     `new CoasterOperations(map, economy, physics)` contract and bound
 *     one-way with `bindGuests(guests)`; the floating Ride Inspector renders
 *     its read-only view, the two-tile workflow stages the atomic booth pair,
 *     undo/clear first close the ride and free the booth tiles so no guest
 *     is stranded, and phase changes are announced once each through the
 *     polite live region. The M3 free test run is preserved only while the
 *     ride phase is 'closed'.
 *   • flat rides + scenery (M5/T5.3): `flatRides` is constructed with the
 *     locked `new FlatRideManager(park, economy)` contract and bound one-way
 *     with `bindGuests(guests)`; flat rides and scenery are placed through
 *     the categorized dock with the same affordability-then-charge rule;
 *     selecting a flat ride with Inspect opens its inspector card (tile
 *     pricing, ratings, totals, remove).
 *   • staff & park management (M6/T6.3): `staff` is constructed with the
 *     locked `new StaffManager(park, economy, { seed: 11 })` contract, bound
 *     one-way with `bindGuests(guests)` and `bindRides(operations, flatRides)`
 *     before the first tick, and ticked in the locked M6 slot (between
 *     `operations.tick` and `physics.tick`). Its read-only `ParkManagementView`
 *     drives the HUD rating badge (plain text, never a live region), the
 *     Staff & Guest Thoughts drawer (hire/fire + roster + guest thoughts),
 *     the inspector breakdown banner and Lane 2's staff/litter/breakdown
 *     effects (7th `SceneManager` argument). Discrete breakdown lifecycle
 *     events are announced once each through the polite live region.
 *   • scenarios, R&D research & save/load (M7/T7.3): `research` is constructed
 *     with the locked `new ResearchManager(economy)` contract and ticked after
 *     physics (step 6; monthly funding spend → points → deterministic unlocks);
 *     `scenario` is constructed with the locked `ScenarioManager(runtime)`
 *     contract (the app `ParkClock` adapter is shared with `SaveLoadManager`),
 *     ticked last in the fixed step, and is the single source for the HUD
 *     objective pill, the scenario selector modal, the win/defeat overlay and
 *     Lane 2's theme re-sync (8th `SceneManager` argument). The default
 *     preset is applied at startup; starting/retrying a scenario and loading
 *     a save repaint the palette, clear stale transient selections only on
 *     success and resync the discrete announcement trackers. `saveLoad` is
 *     constructed with the locked `SaveLoadManager(context)` contract; the
 *     Save button serializes to the `localStorage` slot (storage denial
 *     degrades to a disclosed .json-only save) and downloads a .json copy,
 *     while the Load dialog reads the slot or an uploaded .json file and
 *     routes through the manager's atomic `loadJson`. While any M7 native
 *     dialog is open the simulation is paused and app shortcuts are
 *     suppressed; locked flat rides / track specials route the player to the
 *     R&D drawer from every placement path.
 */

import { WorldMap } from './core/grid/WorldMap';
import { EconomyManager } from './core/economy/EconomyManager';
import { GuestManager } from './core/guests/GuestManager';
import { computeReachable, tileFromIndex } from './core/guests/Pathfinder';
import { nextAccessPathTile } from './core/grid/GuidedPath';
import { CoasterFleet } from './core/coaster/CoasterFleet';
import { sampleTrackTelemetry } from './core/coaster/CoasterPhysics';
import { FlatRideManager } from './core/rides/FlatRideManager';
import { StaffManager } from './core/staff/StaffManager';
import { ResearchManager } from './core/economy/ResearchManager';
import { MarketingManager } from './core/economy/MarketingManager';
import { BlueprintCatalog } from './core/coaster/BlueprintCatalog';
import { ScenarioManager } from './core/scenarios/ScenarioManager';
import { SaveLoadManager } from './core/sim/SaveLoadManager';
import { SimulationEngine } from './core/sim/SimulationEngine';
import { SceneManager } from './render/SceneManager';
import type { CoasterRenderView } from './render/meshes/CoasterRenderer';
import { SoundEngine, WIND_FULL_SPEED } from './audio/SoundEngine';
import {
  BUILD_ROTATIONS,
  BUILD_TOOL_COSTS,
  DEFAULT_SCENARIO_ID,
  FLAT_RIDE_BUILD_COSTS,
  MARKETING_CAMPAIGN_COSTS,
  MARKETING_CAMPAIGN_LABELS,
  MAX_PATH_ELEVATION,
  MIN_PATH_ELEVATION,
  PARK_ENTRY_FEE_MAX,
  PARK_ENTRY_FEE_MIN,
  PARK_ENTRANCE,
  PATH_ELEVATION_COST_PER_LEVEL,
  PATH_TERRAIN_CLEARANCE_LEVELS,
  PATH_WATER_CLEARANCE_LEVELS,
  PHYSICS_DT,
  RESEARCH_FUNDING_LABELS,
  SCENERY_BUILD_COSTS,
  SCENERY_TYPES,
  STAFF_MAX_COUNT,
  STAFF_WAGES,
  TERRAIN_BRUSH_DEFAULT_SIZE,
  TERRAIN_EDIT_COST,
  TRACK_SPECIAL_TYPES,
  WATER_LEVEL,
} from './core/types';
import type {
  BlueprintGhost,
  BlueprintGhostView,
  BlueprintId,
  BlueprintPlacementContext,
  BlueprintPlacementPreview,
  BuildRotation,
  Coaster,
  CoasterFleetUnit,
  CoasterView,
  ElevatedPathMap,
  ExpansionBuildToolMode,
  FlatRideType,
  GridPos,
  GuestSnapshot,
  MarketingCampaignType,
  OccupancyType,
  ParkExpansionMap,
  ParkClock,
  ResearchCategory,
  ResearchFundingLevel,
  RideKind,
  RideParticleView,
  RidePhase,
  ScenarioId,
  ScenarioLoseReason,
  ScenarioStatus,
  SceneryType,
  SimSpeed,
  SimulationEngineContext,
  StallType,
  TerrainBrushSize,
  TileCoord,
  TerrainToolView,
  TrackNode,
  TrackPieceKind,
  TrackPlacementError,
  TrackSpecialType,
  TrackTelemetrySample,
  TrainState,
  WorldPoint,
} from './core/types';
import type { CoasterBuilder, CoasterRideabilityIssue } from './core/coaster/CoasterBuilder';
import {
  HudOverlay,
  describeBlueprintPlacementError,
  describePlacementError,
  describeRideabilityIssue,
  describePieceLabel,
  FLAT_RIDE_LABELS,
  PIECE_LABELS,
  SCENERY_LABELS,
} from './ui/HudOverlay';
import type {
  HudBlueprintStatus,
  HudBuilderTab,
  HudCoasterState,
} from './ui/HudOverlay';
import { RideInspector, BREAKDOWN_KIND_LABELS } from './ui/RideInspector';
import { GuestInspector } from './ui/GuestInspector';
import { TutorialGuide } from './ui/TutorialGuide';
import { StaffPanel, STAFF_TYPE_LABELS } from './ui/StaffPanel';
import {
  ScenarioModal,
  ScenarioOutcomeDialog,
  formatMonths,
} from './ui/ScenarioModal';
import {
  ResearchPanel,
  RESEARCH_CATEGORY_LABELS,
} from './ui/ResearchPanel';
import { SaveLoadDialog } from './ui/SaveLoadDialog';
import type { SaveLoadDialogMeta } from './ui/SaveLoadDialog';
import { FinanceModal } from './ui/FinanceModal';
// --- Milestone "Guided Ride Building" (UX-3): visible guidance wiring -------
// Placement diagnostics are the SINGLE source shared with the renderer's
// preview mesh (Lane 1/Lane 2 contracts — imported read-only, never edited
// here): the guidance panel, the DOM status line and the WebGL ghost all
// derive from the same `PlacementCheck`, so preview and commit can never
// drift apart.
import {
  checkFlatRidePlacement,
  checkBoothPlacement,
  checkStallPlacement,
} from './core/grid/PlacementFeedback';
import type { PlacementCheck, PlacementBlock } from './core/grid/PlacementFeedback';
import type { TerrainBrushBlock } from './core/grid/WorldMap';
import type { InspectorSelectionTarget, PlacementPreviewView } from './render/SceneManager';
import {
  BuildGuidance,
  describePlacementBlock,
  GUIDANCE_FACING_NAMES,
  isFlatRideToolValue,
} from './ui/BuildGuidance';
import type {
  BoothSuggestion,
  BuildGuidanceState,
  GuidanceLine,
  GuidanceNote,
} from './ui/BuildGuidance';
import * as THREE from 'three';

/**
 * Fixed simulation clock step (docs/SPEC.md §3): 0.016 s, shared by the guest
 * simulation and the coaster 1D physics bucket (T3.3 instruction).
 */
const FIXED_STEP = PHYSICS_DT;
/** Clamp huge frame gaps (tab switch) so the clock never spirals. */
const MAX_FRAME_DT = 0.25;
/** Keyboard pan speed in world units per second (screen-relative). */
const KEY_PAN_SPEED = 14;
/** Right-drag pan: world units per screen pixel (screen-relative). */
const DRAG_PAN_UNITS_PER_PIXEL = 1 / 40;
/** Pointer movement (px) beyond which a press counts as a drag, not a tap. */
const TAP_SLOP_PX = 6;

/**
 * M8 T8.3: structural shape of the renderer-local Ride POV camera API (T8.2).
 * The locked contract keeps the POV camera renderer-local (Lane 2): the
 * camera exposes `setRidePov(active)` (idempotent; false restores the
 * diorama rig), `focusRide(target)` (smooth inspect focus transition) and a
 * live `povActive` flag. Lane 3 detects the API structurally so the UI
 * degrades gracefully until T8.2 lands — no contract type is widened here.
 */
interface RidePovCameraApi {
  setRidePov(active: boolean): void;
  focusRide(target: WorldPoint): void;
  readonly povActive: boolean;
}

/** Structural probe: the POV camera API is present only when all three exist. */
function detectRidePovCamera(candidate: unknown): RidePovCameraApi | null {
  if (candidate === null || typeof candidate !== 'object') return null;
  const probe = candidate as Partial<RidePovCameraApi>;
  if (typeof probe.setRidePov !== 'function') return null;
  if (typeof probe.focusRide !== 'function') return null;
  if (!('povActive' in candidate)) return null;
  return candidate as RidePovCameraApi;
}

/** Spoken names for stall announcements (matches HUD dock labels). */
const STALL_LABELS: Record<StallType, string> = {
  burger: 'Burger',
  drinks: 'Drinks',
  restroom: 'Restroom',
};

/** Spoken facing names per `BuildRotation` (0° = north = −Z). */
const FACING_NAMES: Record<BuildRotation, string> = {
  0: 'north',
  90: 'east',
  180: 'south',
  270: 'west',
};

interface SelectionState {
  simSpeed: SimSpeed;
  /** M5: closed expansion tool union (terrain/builds + flat rides + scenery). */
  toolMode: ExpansionBuildToolMode;
  buildRotation: BuildRotation;
  elapsedSeconds: number;
  /** M3: coaster builder palette/tool active. */
  coasterActive: boolean;
  /** M3/M5: track piece kind selected in the closed-union palette. */
  coasterPiece: TrackPieceKind;
  /** M5: flat ride selected by tile (Inspect tool), or null. */
  selectedFlatRideId: number | null;
  /** M6 T6.3: Staff & Guest Thoughts drawer open state. */
  staffPanelOpen: boolean;
  /** M7 T7.3: Research & development drawer open state. */
  researchPanelOpen: boolean;
  /**
   * M9 T9.3: which builder tab is active — 'pieces' shows the M3/M5 track
   * palette, 'blueprints' switches the builder into one-click blueprint ghost
   * mode (hover preview + click placement; R rotates the ghost).
   */
  builderTab: HudBuilderTab;
  /** M9 T9.3: blueprint selected in the Blueprints tab (null = none yet). */
  activeBlueprintId: BlueprintId | null;
  /** M9 T9.3: blueprint ghost rotation (R cycles BUILD_ROTATIONS). */
  blueprintRotation: BuildRotation;
  /**
   * M10 T10.3: terrain brush footprint size (dock Brush group + keys 1/2/3).
   * Atomic: one TERRAIN_EDIT_COST per edit at any footprint size.
   */
  terrainBrushSize: TerrainBrushSize;
  /**
   * M10 T10.3: target path-node elevation LEVEL for the Path tool
   * (dock −/+ group + PageUp/PageDown); clamped to
   * [MIN_PATH_ELEVATION, MAX_PATH_ELEVATION].
   */
  pathElevation: number;
  /** M10 T10.3: guest selected via Inspect (pickGuest / pointer), or null. */
  selectedGuestId: number | null;
}

/**
 * The read-only aggregate handed to Lane 2's coaster renderer: the locked
 * `CoasterView` plus `getNodes()` so the renderer can also draw the OPEN
 * chain (rails for placed pieces before closure).
 *
 * M9 T9.3: additionally implements the full locked `BlueprintGhostView`
 * surface (blueprints tab data + procedural ghost) on top of `CoasterView`,
 * so Lane 2's widened `CoasterRenderView` accepts it unchanged and the
 * blueprint ghost renders while the Blueprints tab is active.
 */
interface CoasterSceneView
  extends CoasterView,
    Omit<BlueprintGhostView, keyof CoasterView> {
  /** Current builder chain in travel order (live, read-only). */
  getNodes(): readonly TrackNode[];
  getPlacementHint(): ReturnType<CoasterFleetUnit['builder']['getNextPlacement']>;
  getPlacementHintReady(): boolean;
  getRideabilityProblem(): GridPos | null;
  /** Stable render views for the non-active coexisting coasters. */
  getAdditionalCoasterViews(): readonly CoasterRenderView[];
}

function requireElement<T extends HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`CoasterForge: missing #${selector.replace('#', '')} mount point`);
  return el;
}

function bootstrap(): void {
  const sceneRoot = requireElement<HTMLElement>('#scene-root');
  const topMount = requireElement<HTMLElement>('#hud-top');
  const bottomMount = requireElement<HTMLElement>('#hud-bottom');
  const statusMount = requireElement<HTMLElement>('#hud-status');
  const inspectorMount = requireElement<HTMLElement>('#inspector-root');
  const staffMount = requireElement<HTMLElement>('#staff-root');
  const researchMount = requireElement<HTMLElement>('#research-root');
  // M10 T10.3: Guest Inspector card + onboarding guide mounts (mounted after
  // every legacy HUD root in index.html so toolbar button order is intact).
  const guestMount = requireElement<HTMLElement>('#guest-root');
  const tutorialMount = requireElement<HTMLElement>('#tutorial-root');
  // UX-3: persistent build-guidance panel (flat-ride flow + booth checklist).
  const guidanceMount = requireElement<HTMLElement>('#build-guidance-root');

  // --- Post-M10 QA: HUD overlay anchoring -------------------------------------
  // Publish the real top-bar / bottom-dock heights as CSS variables so the
  // ride inspector, staff/research drawers, guest card and tutorial anchor to
  // the bars instead of hard-coded offsets (the bars re-wrap at every width
  // and grow when the coaster panel or hint line appears). ResizeObserver
  // fires once on observe, so the variables are correct before first paint.
  const setHudHeightVar = (element: HTMLElement, variable: string): void => {
    const apply = (): void => {
      document.documentElement.style.setProperty(
        variable,
        `${Math.ceil(element.getBoundingClientRect().height)}px`,
      );
    };
    const observer = new ResizeObserver(apply);
    observer.observe(element);
    apply();
  };
  setHudHeightVar(topMount, '--hud-top-h');
  setHudHeightVar(bottomMount, '--hud-dock-h');
  const positionBuildGuidance = (): void => {
    guidanceMount.toggleAttribute(
      'data-dock-tall',
      bottomMount.getBoundingClientRect().height > window.innerHeight * 0.3,
    );
  };
  new ResizeObserver(positionBuildGuidance).observe(bottomMount);
  window.addEventListener('resize', positionBuildGuidance);
  positionBuildGuidance();

  // --- Lanes 1 & 2: simulation truth + renderer -----------------------------
  const world = new WorldMap();
  const economy = new EconomyManager();
  // T3.1 widened WorldMap to CoasterMap; T4.1 to RideMap; T5.1 (M5) adds the
  // ParkExpansionMap surface (tile reservations + scenery placement).
  const park: ParkExpansionMap = world;
  const guests = new GuestManager(park, economy);

  // --- M9 T9.1: marketing campaigns + finance bindings -------------------------
  // Locked construction order: `new MarketingManager(economy)` (one-way
  // reference to the cash ledger; no back-reference), then the one-way guest
  // bindings `guests.bindMarketing(marketing)` / `guests.bindFinance(economy)`
  // exactly once. The bindings survive `reset()` and are never serialized;
  // while bound, GuestManager applies the locked admission charge and
  // campaign modifiers at spawn. Neither manager is ticked here — the
  // SimulationEngine owns the single M9 fixed-step order.
  const marketing = new MarketingManager(economy);
  guests.bindMarketing(marketing);
  guests.bindFinance(economy);

  // --- M3: coaster fleet + deterministic 1D physics --------------------------
  // Each coaster owns an independent builder/physics/operations unit sharing
  // the park map, economy and guests. The active unit is mirrored into these
  // mutable references so the existing builder/inspector wiring stays intact.
  const fleet = new CoasterFleet(park, economy, guests);
  let builder = fleet.getActiveUnit().builder;
  let physics = fleet.getActiveUnit().physics;
  let operations = fleet.getActiveUnit().operations;

  // --- M9 T9.1: blueprint catalog (stateless — safe to construct anywhere) ----
  // Holds only the immutable four-blueprint data table; `preview`/`place` take
  // every live dependency in a `BlueprintPlacementContext` (built below) and
  // keep no mutable state.
  const blueprints = new BlueprintCatalog();

  // M4: each fleet unit already binds its operations one-way to guests (the
  // guest manager never points back).

  // --- M5: flat-ride manager (T5.3 wiring) -----------------------------------
  // Locked contract: `new FlatRideManager(park, economy)` followed by the
  // one-way `bindGuests(guests)` binding (flatRides → guests only). The
  // manager never moves money: placement charges happen in the dispatch
  // functions below, after `placeFlatRide` reports success.
  const flatRides = new FlatRideManager(park, economy);
  flatRides.bindGuests(guests);

  // --- M6: staff AI + breakdowns + park rating (T6.3 wiring) ------------------
  // Locked contract: `new StaffManager(park, economy, { seed: 11 })` followed
  // by the one-way binds `staff.bindGuests(guests)` (litter/thoughts/rating)
  // and `staff.bindRides(operations, flatRides)` (breakdown dispatch/repair)
  // before the first tick. Nothing references StaffManager back; hiring is
  // free and monthly wages are charged by the manager itself.
  const staff = new StaffManager(park, economy, { seed: 11 });
  staff.bindGuests(guests);
  staff.bindRides(operations, flatRides);
  staff.bindCoasterRides(fleet.getUnits().map((unit) => unit.operations));

  // --- M7: R&D research manager (T7.3 wiring) ----------------------------------
  // Locked contract: `new ResearchManager(economy)`. The default state keeps
  // M6 play fully unlocked and uncharged (`freeUnlocks = true`,
  // `researchEnabled = false`); `ScenarioManager.startScenario` applies each
  // scenario's research policy via `research.applyScenario(definition)`. The
  // monthly funding spend/points/unlocks run inside `research.tick` in the
  // fixed step (after staff wages, before the scenario evaluator).
  const research = new ResearchManager(economy);

  // --- Lane 3: app state --------------------------------------------------------
  // (Declared before the renderer: the scenario manager's clock adapter and
  // the save/load context both read it.)
  const selection: SelectionState = {
    simSpeed: 1,
    toolMode: 'inspect',
    buildRotation: 0,
    elapsedSeconds: 0,
    coasterActive: false,
    coasterPiece: 'station',
    selectedFlatRideId: null,
    staffPanelOpen: false,
    researchPanelOpen: false,
    builderTab: 'pieces',
    activeBlueprintId: null,
    blueprintRotation: 0,
    // M10 T10.3: brush / path deck / guest selection defaults.
    terrainBrushSize: TERRAIN_BRUSH_DEFAULT_SIZE,
    pathElevation: MIN_PATH_ELEVATION,
    selectedGuestId: null,
  };

  // --- Milestone "Guided Ride Building" (UX-3): guided build-flow state ------
  // Declared beside the selection state because every tool switch cancels it
  // (selectTool runs from the HUD handlers and the dock's digit shortcuts).
  // The persistence rules live in the UX-3 section below; only the state and
  // its reset live here so no call path can hit a temporal dead zone.

  /** The candidate a persistent flat-ride blocked note was recorded for. */
  interface FlatBlockedKey {
    readonly type: FlatRideType;
    readonly x: number;
    readonly z: number;
    readonly rotation: BuildRotation;
    readonly reason: PlacementBlock;
  }

  interface AccessPathDetour {
    readonly type: FlatRideType | StallType;
    readonly anchor: GridPos;
    readonly rotation: BuildRotation;
  }
  let flatPathDetour: AccessPathDetour | null = null;
  let stallFeedback: GuidanceNote | null = null;
  let stallPathTarget: AccessPathDetour | null = null;

  interface BuildFlowState {
    /** Keyboard map cursor (arrow keys + Enter); null = inactive. */
    cursor: GridPos | null;
    /** Touch-staged flat-ride candidate awaiting the Build confirm. */
    touchCandidate: GridPos | null;
    /** Persistent blocked note from the last rejected attempt; null = none. */
    blockedNote: string | null;
    /** The candidate the note was recorded for (null for a cash note). */
    blockedKey: FlatBlockedKey | null;
    /**
     * Persistent visible feedback for a rejected BOOTH click (UX-3 follow-up,
     * parity with the flat-ride blocked note): survives the pointer moving
     * away, cleared by the next attempt, a validity change (tile fixed or
     * rotation) or cancellation. null = none.
     */
    boothBlockedNote: string | null;
    /** The booth tile + facing + reason the booth note was recorded for. */
    boothBlockedKey: {
      readonly x: number;
      readonly z: number;
      readonly rotation: BuildRotation;
      readonly reason: PlacementBlock;
    } | null;
    /**
     * Persistent visible feedback for a tap that missed the diorama while a
     * flat/booth placement flow is active; null = none. Cleared by the next
     * resolved tap or cancellation — never silent misses (inspect stays quiet).
     */
    missNote: string | null;
    /** Transient success flash ("built at …") — visible confirmation. */
    successNote: string | null;
    successExpiresAt: number;
  }

  const buildFlow: BuildFlowState = {
    cursor: null,
    touchCandidate: null,
    blockedNote: null,
    blockedKey: null,
    boothBlockedNote: null,
    boothBlockedKey: null,
    missNote: null,
    successNote: null,
    successExpiresAt: 0,
  };

  /** Flat-ride hover candidate (mouse/pen only; touch stages on pointerup). */
  let flatHover: GridPos | null = null;

  /**
   * App-owned park clock adapter (locked ParkClock contract): a scenario
   * start resets the clock to 0 and a save load restores the saved elapsed
   * seconds — the HUD elapsed readout and the scenario evaluator share it.
   */
  const parkClock: ParkClock = {
    getElapsedSeconds: () => selection.elapsedSeconds,
    setElapsedSeconds: (seconds) => {
      selection.elapsedSeconds = seconds;
    },
  };

  // --- M7: scenario lifecycle + objectives (T7.3 wiring) ------------------------
  // Locked contract: `new ScenarioManager(runtime)`. The manager IS the
  // `ScenarioView` (status/objectives/definitions/theme palette) consumed by
  // the HUD objective pill, the scenario selector modal, the win/defeat
  // overlay and Lane 2's per-frame theme re-sync (8th SceneManager argument).
  // The constructor does NOT mutate the runtime — `startScenario(...)` below
  // applies the default preset (terrain, starting cash, research policy,
  // guest/staff seeds, clock reset) before the first frame.
  const scenario = new ScenarioManager({
    map: world,
    economy,
    guests,
    // Read through dynamic getters so every fleet switch/new draft/load is
    // reflected immediately by the single-coaster-facing ScenarioManager.
    get builder() {
      return fleet.getActiveUnit().builder;
    },
    get physics() {
      return fleet.getActiveUnit().physics;
    },
    get operations() {
      return fleet.getActiveUnit().operations;
    },
    coasterFleet: fleet,
    flatRides,
    staff,
    research,
    // M9 T9.3: the concrete EconomyManager implements FinanceManager, so the
    // same instance is passed as `finance` — `startScenario` resets finance
    // after the economy reset and clears any active campaign via marketing.reset().
    finance: economy,
    marketing,
    clock: parkClock,
  });

  // --- M7: save/load manager (T7.3 wiring) --------------------------------------
  // Locked contract: `new SaveLoadManager(context)` — pure, bounded JSON
  // capture/validate/apply with atomic hydration + rollback. The browser slot
  // (localStorage) and the .json file download/upload live in the Lane 3
  // handlers below; the manager never touches browser storage itself.
  const saveLoad = new SaveLoadManager({
    scenario,
    world,
    economy,
    get builder() {
      return fleet.getActiveUnit().builder;
    },
    get physics() {
      return fleet.getActiveUnit().physics;
    },
    get operations() {
      return fleet.getActiveUnit().operations;
    },
    coasterFleet: fleet,
    flatRides,
    staff,
    guests,
    research,
    // M9 T9.3: optional M9 persistence sources — capture()/applySave() round-
    // trip the finance section (entry fee, loan, month ring buffer) and the
    // marketing section (active campaign) through the same managers.
    finance: economy,
    marketing,
    clock: parkClock,
  });

  // --- M8 T8.1/T8.3: SimulationEngine — the sole fixed-step dispatcher and
  // --- authoritative audio-event queue (locked contract) ----------------------
  // Constructed AFTER scenario + saveLoad and BEFORE the first frame, exactly
  // as the lock prescribes. The context is the locked ScenarioRuntime manager
  // set plus the ScenarioManager itself (the lock's construction example
  // passes `scenario`; the engine reads scenario.status / scenarioId for the
  // win edge and reseed detection). The context is declared through a widened
  // variable type so this call site compiles against either the narrow or the
  // widened SimulationEngineContext shape. Construction seeds every detection
  // baseline from the CURRENT live state and emits nothing — no replay.
  const engineContext: SimulationEngineContext & {
    readonly scenario: ScenarioManager;
  } = {
    map: world,
    economy,
    guests,
    get builder() {
      return fleet.getActiveUnit().builder;
    },
    get physics() {
      return fleet.getActiveUnit().physics;
    },
    get operations() {
      return fleet.getActiveUnit().operations;
    },
    coasterFleet: fleet,
    flatRides,
    staff,
    research,
    // M9 T9.3: the engine runs the locked single-tick order — finance monthly
    // rollovers after staff wages/research billing, marketing campaign timers
    // alongside — via these two references. Lane 3 never ticks them itself
    // (no double ticks).
    finance: economy,
    marketing,
    scenario,
    clock: parkClock,
  };
  const engine = new SimulationEngine(engineContext);

  // --- M8 T8.3: procedural Web Audio synthesizer (Lane 3) ---------------------
  // Lazy by contract: NO AudioContext / node / buffer exists until the first
  // real user gesture calls sound.unlock() (the window pointerdown/keydown
  // listeners registered below — nothing autoplays). Mute + master volume
  // live here; the HUD only mirrors state through hud.setAudioControls().
  const sound = new SoundEngine();

  /** Latest hover ghost preview (null when nothing is hovered / inactive). */
  let hoverPreview: ReturnType<CoasterBuilder['previewRideablePiece']> | null = null;
  let blockedRideability: {
    builder: CoasterBuilder; revision: number; issue: CoasterRideabilityIssue;
  } | null = null;

  // --- M9 T9.3: blueprint ghost mode state ------------------------------------
  // The catalog preview is stateless; these two variables cache the current
  // hover anchor + its preview so the renderer view, the HUD guidance row and
  // click placement all read ONE consistent verdict per frame.
  /** Hover anchor tile the blueprint ghost is previewed at (null = no hover). */
  let blueprintAnchor: GridPos | null = null;
  /** Latest stateless `BlueprintCatalog.preview` at the anchor (null = none). */
  let blueprintPreview: BlueprintPlacementPreview | null = null;

  /** True while the builder dock is in one-click Blueprints ghost mode. */
  function isBlueprintMode(): boolean {
    return selection.coasterActive && selection.builderTab === 'blueprints';
  }

  /** Live dependencies for stateless blueprint preview/placement (locked ctx). */
  function blueprintPlacementContext(): BlueprintPlacementContext {
    return { map: world, builder, economy, research };
  }

  /**
   * Recompute the cached blueprint preview from the current anchor/rotation/
   * selection (null when blueprint mode is off, nothing is selected, or there
   * is no hover anchor). Called on pointer moves, R/selection changes AND
   * once per frame while hovering — affordability/research unlocks can flip
   * between pointer moves, and the ghost must stay truthful.
   */
  function refreshBlueprintPreview(): void {
    if (
      !isBlueprintMode() ||
      selection.activeBlueprintId === null ||
      blueprintAnchor === null
    ) {
      blueprintPreview = null;
      return;
    }
    blueprintPreview = blueprints.preview(
      selection.activeBlueprintId,
      blueprintAnchor,
      selection.blueprintRotation,
      blueprintPlacementContext(),
    );
  }

  /** Clear all blueprint-mode state (builder exit / tab switch / booth mode). */
  function resetBlueprintState(): void {
    selection.builderTab = 'pieces';
    selection.activeBlueprintId = null;
    selection.blueprintRotation = 0;
    blueprintAnchor = null;
    blueprintPreview = null;
  }

  /**
   * Derive the procedural `BlueprintGhost` consumed by Lane 2's renderer from
   * the cached preview (pure derivation — never mutates core state). Null
   * whenever blueprint mode is off, nothing is selected, or there is no hover
   * anchor (locked contract: `getBlueprintGhost()` returns null then).
   */
  function buildBlueprintGhost(): BlueprintGhost | null {
    if (!isBlueprintMode() || blueprintPreview === null) return null;
    const preview = blueprintPreview;
    const def = blueprints.getBlueprint(preview.blueprintId);
    return {
      blueprintId: preview.blueprintId,
      name: def !== null ? def.name : preview.blueprintId,
      anchor: preview.anchor,
      rotation: preview.rotation,
      preview,
      nodes: preview.nodes,
      footprint: preview.footprint,
      bounds: preview.bounds,
      worldPoints: preview.worldPoints,
      valid: preview.valid,
      error: preview.error,
      color: preview.valid ? 'green' : 'red',
    };
  }

  /**
   * HUD guidance-row status for the selected blueprint (change-cached DOM
   * writes inside HudOverlay): catalog facts + the live preview verdict.
   * Null when blueprint mode is off or nothing is selected.
   */
  function buildBlueprintStatus(): HudBlueprintStatus | null {
    if (!isBlueprintMode() || selection.activeBlueprintId === null) {
      return null;
    }
    const def = blueprints.getBlueprint(selection.activeBlueprintId);
    if (def === null) return null;
    const preview = blueprintPreview;
    return {
      blueprintId: def.id,
      name: def.name,
      description: def.description,
      cost: preview !== null ? preview.cost : def.estimatedCost,
      ratings: preview !== null ? preview.ratings : def.ratings,
      valid: preview !== null && preview.valid,
      error: preview !== null ? preview.error : null,
      affordable:
        preview !== null
          ? preview.affordable
          : economy.canAfford(def.estimatedCost),
      researchAvailable:
        preview !== null ? preview.researchAvailable : true,
      rotation: selection.blueprintRotation,
    };
  }

  // Stable read-only render views for non-active fleet units so each closed
  // coaster and train keeps rendering while another unit is being built.
  const extraCoasterViews = new WeakMap<CoasterFleetUnit, CoasterRenderView>();
  const extraCoasterViewFor = (unit: CoasterFleetUnit): CoasterRenderView => {
    let view = extraCoasterViews.get(unit);
    if (view === undefined) {
      view = {
        getCoaster: () => unit.builder.getCoaster(),
        getPreview: () => null,
        getTrain: () => unit.physics.train,
        getNodes: () => unit.builder.getNodes(),
      };
      extraCoasterViews.set(unit, view);
    }
    return view;
  };

  // Aggregate read-only particle/booth view across the fleet. Any unit's
  // operations returns every placed booth pair on the shared map, while the
  // open-event counters are summed so confetti fires for every coaster.
  const rideParticleView: RideParticleView = {
    get openEventId(): number {
      return fleet.getOpenEventId();
    },
    get openedRideId(): number | null {
      return fleet.getOpenedRideId();
    },
    getFacilityPositions: () =>
      fleet.getActiveUnit().operations.getFacilityPositions(),
  };

  const coasterView: CoasterSceneView = {
    getCoaster: () => builder.getCoaster(),
    getPlacementHint: () => selection.coasterActive && !isBlueprintMode()
      ? builder.getNextPlacement() : null,
    getPlacementHintReady: () => isMarkedTrackTileReady(),
    getRideabilityProblem: () => currentRideabilityFeedback()?.issue.tile ?? null,
    getAdditionalCoasterViews: () => {
      const active = fleet.getActiveUnit();
      return fleet
        .getUnits()
        .filter((unit) => unit !== active)
        .map((unit) => extraCoasterViewFor(unit));
    },
    // Locked contract: while blueprint mode is active the single-piece ghost
    // is suppressed (null), and vice versa the blueprint ghost is null.
    getPreview: () =>
      selection.coasterActive &&
      !isBlueprintMode() &&
      !builder.isClosed()
        ? hoverPreview
        : null,
    getTrain: () => physics.train,
    getNodes: () => builder.getNodes(),
    blueprints: blueprints.blueprints,
    // M9 T9.3 (locked BlueprintGhostView contract): these four values mutate
    // every frame (tab switches, R rotations, pointer hovers), so they MUST be
    // live accessors — snapshot properties would freeze the construction-time
    // values (blueprintMode would stay false forever) and the renderer/HUD
    // would never see ghost mode.
    get blueprintMode(): boolean {
      return isBlueprintMode();
    },
    get activeBlueprintId(): BlueprintId | null {
      return isBlueprintMode() ? selection.activeBlueprintId : null;
    },
    get blueprintRotation(): BuildRotation {
      return selection.blueprintRotation;
    },
    get blueprintAnchor(): GridPos | null {
      return isBlueprintMode() ? blueprintAnchor : null;
    },
    getBlueprintGhost: buildBlueprintGhost,
    getBlueprintPreview: () => (isBlueprintMode() ? blueprintPreview : null),
  };

  // T4.2: the 5th argument is the read-only ride-operations particle view
  // (queue / boarding / riding / booth markers); T5.3 adds the 6th argument —
  // the read-only flat-ride view (Lane 2's FlatRideRenderer consumes it);
  // M6 T6.3 adds the 7th argument — the read-only `ParkManagementView`
  // (implemented by StaffManager) driving Lane 2's staff figures, litter
  // decals and breakdown smoke/sparks; M7 T7.3 adds the 8th argument — the
  // ScenarioManager as the read-only `ThemePaletteView`, so the scene
  // re-themes itself whenever the active scenario palette changes (Lane 3
  // also calls `setThemePalette` explicitly after scenario start / load);
  // M10 T10.3 adds the 9th argument — the read-only `TerrainToolView` (brush
  // footprint cursor + path deck-elevation preview; pure view over the app
  // selection state, the hover tile follows the pointer over the diorama).
  let hoverTile: TileCoord | null = null;
  const terrainTools: TerrainToolView = {
    get brushSize(): TerrainBrushSize {
      return selection.terrainBrushSize;
    },
    get pathElevation(): number {
      return selection.pathElevation;
    },
    get toolMode(): ExpansionBuildToolMode {
      return selection.toolMode;
    },
    getHoverTile: (): TileCoord | null => hoverTile ??
      (selection.toolMode === 'path' ? markedGuidePath() : null),
  };
  const scene = new SceneManager(
    sceneRoot,
    park,
    guests,
    coasterView,
    rideParticleView,
    flatRides,
    staff,
    scenario,
    terrainTools,
  );
  const camera = scene.camera;
  const canvas = scene.canvas;
  // Keep the renderer's target stable while only the inspector stats change.
  let inspectorTarget: InspectorSelectionTarget | null = null;

  // --- M8 T8.3: Ride POV camera (renderer-local, T8.2) ------------------------
  // The locked contract keeps the POV camera renderer-local: Lane 2 adds
  // `setRidePov(active)` / `focusRide(target)` / `povActive` to the camera.
  // Detection is structural (detectRidePovCamera) so this build degrades
  // gracefully — the inspector toggle stays hidden — until T8.2 lands; no
  // contract type is widened here.
  const ridePovCamera = detectRidePovCamera(camera);
  /** One-shot notice flag: build clicks suppressed during a POV session. */
  let povToolNoticeShown = false;
  /** True while the POV camera is following the lead car (if available). */
  function isRidePovActive(): boolean {
    return ridePovCamera !== null && ridePovCamera.povActive;
  }
  /** Exit Ride POV (idempotent; no-op when unavailable or already off). */
  function exitRidePov(): void {
    if (ridePovCamera === null || !ridePovCamera.povActive) return;
    ridePovCamera.setRidePov(false);
    povToolNoticeShown = false;
  }

  // --- M10 T10.3: tool switching, path deck + M10 API probes ------------------

  /**
   * Single tool-switch path (dock buttons AND the 1/2/3 digit shortcuts).
   * Any tool switch takes the map pointer away from booth placement and the
   * track builder; switching off Inspect also clears the flat-ride and guest
   * selections (their cards close).
   */
  let disconnectedPath: GridPos | null = null;

  function selectTool(tool: ExpansionBuildToolMode): void {
    if (tool !== selection.toolMode) disconnectedPath = null;
    selection.toolMode = tool;
    if (tool !== 'path') {
      boothPathDetour = null;
      flatPathDetour = null;
    }
    if (booth.active) exitBoothMode();
    stallFeedback = null;
    stallPathTarget = null;
    hoverTile = null;
    // UX-3: switching tools is a cancel — the map cursor, any touch staging
    // and the persistent blocked note never leak across tools.
    buildFlow.cursor = null;
    buildFlow.touchCandidate = null;
    buildFlow.blockedNote = null;
    buildFlow.blockedKey = null;
    buildFlow.missNote = null;
    flatHover = null;
    if (tool !== 'inspect') {
      selection.selectedFlatRideId = null;
      selection.selectedGuestId = null;
    }
    if (selection.coasterActive) {
      selection.coasterActive = false;
      hoverPreview = null;
      coasterIssue = null;
      // M9 T9.3: leaving the builder also exits blueprint ghost mode.
      resetBlueprintState();
    }
  }

  /** M10 T10.3: clamp a path deck target level into the locked range. */
  function clampPathElevation(level: number): number {
    return Math.max(
      MIN_PATH_ELEVATION,
      Math.min(MAX_PATH_ELEVATION, Math.round(level)),
    );
  }

  /**
   * QA-01 (docs/PLAYTHROUGH_QA.md): initialize the Path tool's deck target
   * from the STARTING ENTRANCE's ground elevation, so a freshly built park
   * opens with the deck already at the level its first ground paths need
   * (Meadows plaza ground = L3) instead of the formerly hard-coded L0 — the
   * first ordinary ground path then builds at the base $15 price. Called
   * ONLY at park-construction boundaries (startup, scenario start/retry,
   * save load) — never per frame — so an explicit deck choice (dock −/+ or
   * PageUp/PageDown) is never clobbered while playing. Ticket prices and
   * the explicit elevated-deck controls are untouched.
   */
  function syncPathDeckToEntrance(): void {
    const brush = elevatedPathApi();
    const ground =
      brush === null
        ? null
        : brush.getGroundPathElevation(PARK_ENTRANCE.x, PARK_ENTRANCE.z);
    selection.pathElevation =
      ground === null ? MIN_PATH_ELEVATION : clampPathElevation(ground);
  }

  /**
   * M10 T10.3: adjust the Path tool's deck target by ±1 level (dock −/+ or
   * PageUp/PageDown). Switches to the Path tool first so the change is
   * immediately visible in the dock's Elevate Path group.
   */
  function adjustPathElevation(delta: number): void {
    if (selection.coasterActive || booth.active) return;
    if (selection.toolMode !== 'path') selectTool('path');
    const next = clampPathElevation(selection.pathElevation + delta);
    if (next === selection.pathElevation) {
      announceAfterHud(
        delta > 0
          ? `Path deck is already at the maximum level L${MAX_PATH_ELEVATION}.`
          : 'Path deck is already at ground level.',
      );
      return;
    }
    selection.pathElevation = next;
    announceAfterHud(
      `Path deck target set to level ${next} — $${PATH_ELEVATION_COST_PER_LEVEL} extra per level above ground.`,
    );
  }

  /**
   * M10 T10.3: structural probe — the locked `ElevatedPathMap` surface
   * (explicit-elevation path nodes + atomic terrain brush). Returns null on
   * builds where T10.1 has not landed, so every M10 tool degrades to its
   * legacy M2/M9 behaviour instead of throwing.
   */
  function elevatedPathApi(): ElevatedPathMap | null {
    const candidate = world as unknown as Partial<ElevatedPathMap>;
    if (typeof candidate.applyTerrainBrush !== 'function') return null;
    if (typeof candidate.getPathBuildCost !== 'function') return null;
    if (typeof candidate.getPathElevation !== 'function') return null;
    if (typeof candidate.getGroundPathElevation !== 'function') return null;
    if (typeof candidate.canPlacePathAt !== 'function') return null;
    if (typeof candidate.placePathAt !== 'function') return null;
    return world as ElevatedPathMap;
  }

  /**
   * M10 T10.3: structural probe — the locked `InspectableGuestManager`
   * snapshot API (T10.1). Returns null when absent (guest picks then simply
   * never resolve and the Guest Inspector card stays hidden).
   */
  function guestSnapshotOf(id: number): GuestSnapshot | null {
    const candidate = guests as unknown as {
      getGuestSnapshot?: (id: number) => GuestSnapshot | null;
    };
    if (typeof candidate.getGuestSnapshot !== 'function') return null;
    return candidate.getGuestSnapshot(id);
  }

  /**
   * M10 T10.3: structural probe — the renderer's guest picking (T10.2,
   * visible instances only). Returns null when the renderer predates the API.
   */
  function pickGuestAt(clientX: number, clientY: number): number | null {
    const candidate = scene as unknown as {
      pickGuest?: (clientX: number, clientY: number) => number | null;
    };
    if (typeof candidate.pickGuest !== 'function') return null;
    return candidate.pickGuest(clientX, clientY);
  }

  /** Select a guest for the Guest Inspector card (discrete announcement). */
  function selectGuest(id: number): void {
    if (selection.selectedGuestId === id) return;
    // The guest card replaces the flat-ride card (one inspector at a time).
    selection.selectedFlatRideId = null;
    selection.selectedGuestId = id;
    announceAfterHud(
      `Guest #${id} selected — needs, cash paid in and recent thoughts are in the inspector.`,
    );
  }

  /**
   * Announcement deferred until after `hud.update()` has run.
   *
   * HudOverlay announces its own side-effect transitions ("Coaster builder
   * off." etc.) from inside `update()`. Entering booth placement flips
   * `coasterActive`, which would otherwise clobber the booth instructions in
   * the shared polite live region one frame later. Deferring user-facing
   * announcements until after `hud.update()` guarantees they land last within
   * the frame (one pending message per frame is enough — announcements are
   * user-paced). Ride/train phase announcements run between the two.
   */
  let pendingAnnouncement: string | null = null;
  function announceAfterHud(message: string): void {
    pendingAnnouncement = message;
  }

  /** R key / rotate control: cycle 0° → 90° → 180° → 270° → 0°. */
  function cycleBuildRotation(): void {
    const index = BUILD_ROTATIONS.indexOf(selection.buildRotation);
    selection.buildRotation =
      BUILD_ROTATIONS[(index + 1) % BUILD_ROTATIONS.length];
  }

  /**
   * M9 T9.3: R key / rotate control while the Blueprints tab is active —
   * cycles the ghost rotation in 90° increments (BUILD_ROTATIONS) and
   * refreshes the cached preview immediately so the ghost turns instantly
   * even without further pointer movement.
   */
  function cycleBlueprintRotation(): void {
    const index = BUILD_ROTATIONS.indexOf(selection.blueprintRotation);
    selection.blueprintRotation =
      BUILD_ROTATIONS[(index + 1) % BUILD_ROTATIONS.length];
    refreshBlueprintPreview();
  }

  // --- M4: two-tile booth placement workflow (T4.3) ---------------------------
  // The entrance and exit booths are ONE atomic pair (locked contract:
  // `CoasterOperations.placeEntranceExit`). While `booth.active`, map clicks
  // stage the entrance tile, then the exit tile; R / the inspector's Rotate
  // button turn the booth facing of the current step. Access-tile rule
  // (locked contract): 0° → (x, z−1); 90° → (x+1, z); 180° → (x, z+1);
  // 270° → (x−1, z) — each access tile must be walkable and connected to the
  // park entrance (connectivity is verified atomically by operations).
  interface BoothModeState {
    active: boolean;
    step: 'entrance' | 'exit';
    entrancePos: GridPos | null;
    entranceRotation: BuildRotation;
    exitRotation: BuildRotation;
    hoverValid: boolean;
    hoverBlocked: string | null;
    /** UX-3: tile under the cursor (guidance line + preview ghost anchor). */
    hoverTile: GridPos | null;
    /** UX-3: nearest legal spots for the current step (capped, nearest-first). */
    suggestions: BoothSuggestion[];
  }
  const booth: BoothModeState = {
    active: false,
    step: 'entrance',
    entrancePos: null,
    entranceRotation: 0,
    exitRotation: 0,
    hoverValid: false,
    hoverBlocked: null,
    hoverTile: null,
    suggestions: [],
  };

  let boothPathDetour: {
    rideId: number;
    entrancePos: GridPos | null;
    entranceRotation: BuildRotation;
    exitRotation: BuildRotation;
  } | null = null;

  function exitBoothMode(): void {
    booth.active = false;
    booth.step = 'entrance';
    booth.entrancePos = null;
    booth.hoverValid = false;
    booth.hoverBlocked = null;
    booth.hoverTile = null;
    booth.suggestions = [];
    // UX-3: cancellation drops the persistent booth rejection and any miss
    // feedback with it — the checklist stage itself is untouched.
    buildFlow.boothBlockedNote = null;
    buildFlow.boothBlockedKey = null;
    buildFlow.missNote = null;
  }

  function enterBoothMode(): void {
    boothPathDetour = null;
    if (operations.rideId === null) {
      announceAfterHud('Close a circuit first — the ride inspector needs a coaster.');
      return;
    }
    if (operations.brokenDown) {
      announceAfterHud('Wait until the coaster is repaired before moving its booths.');
      return;
    }
    if (operations.phase !== 'closed') {
      announceAfterHud('Close the ride before moving its booths.');
      return;
    }
    if (operations.entranceExit !== null) {
      announceAfterHud('Booths are already placed — clear them first.');
      return;
    }
    // Retire the previous build tool as well as the track builder, so a
    // previously selected flat ride cannot take over after the exit is placed.
    selectTool('inspect');
    booth.active = true;
    booth.step = 'entrance';
    booth.entrancePos = null;
    booth.entranceRotation = selection.buildRotation;
    booth.exitRotation = selection.buildRotation;
    booth.hoverValid = false;
    booth.hoverBlocked = null;
    booth.hoverTile = null;
    // UX-3: seed the suggested legal spots for the entrance step immediately
    // (the panel shows them as clickable chips; empty → the path-rule note).
    booth.suggestions = computeBoothSuggestions(null);
    boothSuggestionRevision = world.revision;
    announceAfterHud(
      'Booth placement, step 1 of 3: click the entrance tile — or pick a suggested spot. ' +
        'Press R to rotate the booth — each booth must face a walkable path tile connected to the park entrance. Booths are free.',
    );
  }

  /** Rotate the facing of the booth being placed (R key / inspector button). */
  function rotateBoothStep(): void {
    if (!booth.active) return;
    const current =
      booth.step === 'entrance' ? booth.entranceRotation : booth.exitRotation;
    const index = BUILD_ROTATIONS.indexOf(current);
    const next = BUILD_ROTATIONS[(index + 1) % BUILD_ROTATIONS.length];
    if (booth.step === 'entrance') {
      booth.entranceRotation = next;
    } else {
      booth.exitRotation = next;
    }
    booth.hoverBlocked = null; // refreshed by the next pointer move
    // UX-3 follow-up: re-rank the suggestion chips around the NEW facing so
    // they stay useful after R / the Rotate button. Chips keep their own
    // facing (picked with a click, never overridden), and the staged facing
    // set above is only a ranking preference — nothing here overrides it.
    refreshBoothSuggestions();
    announceAfterHud(`Booth facing ${FACING_NAMES[next]}.`);
  }

  /**
   * UX-3: the single placement diagnostic for one booth tile (in-bounds,
   * empty, dry, walkable + connected access tile). On the exit step the
   * staged entrance is passed through so BOTH booths validate atomically —
   * the same check the renderer's ghost uses, so preview and commit cannot
   * drift. Pair connectivity beyond the access rule stays with
   * `operations.placeEntranceExit` (the commit authority).
   */
  function boothPlacementCheck(
    tile: GridPos | null,
    rotation: BuildRotation,
  ): PlacementCheck | null {
    if (tile === null || !booth.active) return null;
    const staged =
      booth.step === 'exit' && booth.entrancePos !== null
        ? { pos: booth.entrancePos, rotation: booth.entranceRotation }
        : undefined;
    return checkBoothPlacement(world, tile, rotation, staged);
  }

  /** Rotation of the booth currently being placed (entrance vs exit step). */
  function boothCurrentRotation(): BuildRotation {
    return booth.step === 'entrance'
      ? booth.entranceRotation
      : booth.exitRotation;
  }

  /** UX-3: suggested legal spots — nearest-first around the track, capped. */
  const BOOTH_MAX_SUGGESTIONS = 6;
  /** Ring radius (Chebyshev) scanned around every track node. */
  const BOOTH_SUGGESTION_RADIUS = 2;
  /** Last map revision the suggestions were computed at (staleness guard). */
  let boothSuggestionRevision = -1;

  function computeBoothSuggestions(
    staged: GridPos | null,
  ): BoothSuggestion[] {
    const nodes = builder.getNodes();
    const out: BoothSuggestion[] = [];
    if (nodes.length === 0) return out;
    // Candidate tiles: the ring around every node (node tiles themselves are
    // track-occupied and would fail the check anyway — skip them cheaply).
    const seen = new Set<number>();
    const candidates: GridPos[] = [];
    for (const node of nodes) {
      for (let dz = -BOOTH_SUGGESTION_RADIUS; dz <= BOOTH_SUGGESTION_RADIUS; dz++) {
        for (let dx = -BOOTH_SUGGESTION_RADIUS; dx <= BOOTH_SUGGESTION_RADIUS; dx++) {
          if (dx === 0 && dz === 0) continue;
          const x = node.x + dx;
          const z = node.z + dz;
          if (!world.isInBounds(x, z)) continue;
          if (staged !== null && staged.x === x && staged.z === z) continue;
          const key = z * world.width + x;
          if (seen.has(key)) continue;
          seen.add(key);
          candidates.push({ x, z });
        }
      }
    }
    // Nearest-first (distance to the closest node), then row-major for
    // determinism — the same order the renderer draws the suggestion pins.
    const nearestNodeDistance = (pos: GridPos): number => {
      let best = Number.POSITIVE_INFINITY;
      for (const node of nodes) {
        const dx = pos.x - node.x;
        const dz = pos.z - node.z;
        const dist = dx * dx + dz * dz;
        if (dist < best) best = dist;
      }
      return best;
    };
    candidates.sort(
      (a, b) =>
        nearestNodeDistance(a) - nearestNodeDistance(b) ||
        a.z - b.z ||
        a.x - b.x,
    );
    const gate = world.getEntrance();
    const keepClear = (pos: GridPos): boolean =>
      pos.x === gate.x && pos.z === gate.z + 2 && world.getPathElevation(gate.x, gate.z + 1) !== null;
    const stagedEntrance =
      staged !== null
        ? { pos: staged, rotation: booth.entranceRotation }
        : undefined;
    for (const pos of candidates) {
      if (out.length >= BOOTH_MAX_SUGGESTIONS) break;
      if (keepClear(pos)) continue;
      // Prefer the current build rotation (what the player just set with R),
      // then scan the remaining facings in contract order.
      const preferredIndex = BUILD_ROTATIONS.indexOf(boothCurrentRotation());
      for (let i = 0; i < BUILD_ROTATIONS.length; i++) {
        const rotation =
          BUILD_ROTATIONS[(preferredIndex + i) % BUILD_ROTATIONS.length];
        const check = checkBoothPlacement(
          world,
          pos,
          rotation,
          booth.step === 'exit' ? stagedEntrance : undefined,
        );
        if (check.reason === null) {
          out.push({ pos, rotation });
          break;
        }
      }
    }
    // If the park has a connected path but none of it reaches the track yet,
    // show usable spots beside that path. Booths need guest access, not track
    // adjacency. Keep near-track picks first when they exist.
    if (out.length < 2) {
      const directions = [[0, 1, 0], [-1, 0, 90], [0, -1, 180], [1, 0, 270]] as const;
      for (const index of connectedPathTiles()) {
        const access = tileFromIndex(index, world.width);
        if (access.x === gate.x && access.z === gate.z) continue;
        for (const [dx, dz, rotation] of directions) {
          const pos = { x: access.x + dx, z: access.z + dz };
          if (keepClear(pos) || out.some((item) => item.pos.x === pos.x && item.pos.z === pos.z)) continue;
          if (checkBoothPlacement(world, pos, rotation, stagedEntrance).reason === null) {
            out.push({ pos, rotation });
            if (out.length >= BOOTH_MAX_SUGGESTIONS) return out;
          }
        }
      }
    }
    if (out.length === 0) {
      const extension = { x: gate.x, z: gate.z + 2 };
      if (keepClear(extension) && checkBoothPlacement(world, extension, 0, stagedEntrance).reason === null) {
        out.push({ pos: extension, rotation: 0 });
      }
    }
    return out;
  }

  /** UX-3: recompute the suggestion chips when the map changed underneath. */
  function refreshBoothSuggestions(): void {
    if (!booth.active) return;
    booth.suggestions = computeBoothSuggestions(
      booth.step === 'exit' ? booth.entrancePos : null,
    );
    boothSuggestionRevision = world.revision;
  }

  /**
   * UX-3: the staged entrance is revalidated whenever the map revision
   * changes (defensive — nothing normally mutates the map mid-booth-mode):
   * an entrance that stopped being legal is dropped back to step 1 with the
   * reason explained, never left as a silent zombie preview.
   */
  let boothStageRevision = -1;
  function revalidateBoothStage(): void {
    if (
      !booth.active ||
      booth.step !== 'exit' ||
      booth.entrancePos === null
    ) {
      return;
    }
    if (world.revision === boothStageRevision) return;
    boothStageRevision = world.revision;
    const check = checkBoothPlacement(
      world,
      booth.entrancePos,
      booth.entranceRotation,
    );
    if (check.reason === null) return;
    const text = describePlacementBlock(check.reason, 'booth');
    announceAfterHud(
      `The staged entrance is no longer valid — ${text.message} ${text.action} ` +
        'Choose the entrance tile again.',
    );
    booth.entrancePos = null;
    booth.step = 'entrance';
    booth.hoverValid = false;
    booth.hoverBlocked = null;
    refreshBoothSuggestions();
  }

  /** Hover feedback for the booth tile under the cursor (guidance line only). */
  function updateBoothHover(clientX: number, clientY: number): void {
    const tile = scene.pickTile(clientX, clientY);
    booth.hoverTile = tile;
    const check = boothPlacementCheck(tile, boothCurrentRotation());
    if (check === null) {
      booth.hoverValid = false;
      booth.hoverBlocked = null;
      return;
    }
    if (check.reason !== null) {
      const text = describePlacementBlock(check.reason, 'booth');
      booth.hoverValid = false;
      booth.hoverBlocked = `${text.message} ${text.action}`;
      return;
    }
    booth.hoverValid = true;
    booth.hoverBlocked = null;
  }

  /** Map click while booth placement is active (stages / places the pair). */
  function dispatchBoothAt(x: number, z: number): void {
    if (!booth.active) return;
    if (operations.rideId === null || operations.phase !== 'closed') {
      exitBoothMode();
      return;
    }
    // UX-3: one diagnostic source — the staged entrance (exit step) is
    // validated together with the candidate, so "same tile", occupancy and
    // connectivity refusals all carry their specific reason.
    const check = boothPlacementCheck({ x, z }, boothCurrentRotation());
    if (check !== null && check.reason !== null) {
      const text = describePlacementBlock(check.reason, 'booth');
      // UX-3 follow-up: the rejected booth click stays visible after the
      // pointer moves away (flat-ride parity) — a persistent panel note
      // cleared by the next attempt, a validity change or cancellation.
      buildFlow.boothBlockedNote = `${text.message} ${text.action}`;
      buildFlow.boothBlockedKey = {
        x,
        z,
        rotation: boothCurrentRotation(),
        reason: check.reason,
      };
      buildFlow.missNote = null; // this attempt supersedes earlier feedback
      announceAfterHud(`${text.message} ${text.action}`);
      return;
    }
    // A resolved (legal) booth attempt supersedes earlier miss/rejection
    // feedback — the success confirmation below is the new record.
    buildFlow.boothBlockedNote = null;
    buildFlow.boothBlockedKey = null;
    buildFlow.missNote = null;
    if (booth.step === 'entrance') {
      booth.entrancePos = { x, z };
      booth.step = 'exit';
      booth.hoverValid = false;
      booth.hoverBlocked = null;
      boothStageRevision = world.revision;
      // Keep the first booth visible as a staged preview: suggestions for
      // the exit step exclude the staged tile and re-rank around it.
      refreshBoothSuggestions();
      announceAfterHud(
        `Entrance booth staged at ${x}, ${z} facing ${FACING_NAMES[booth.entranceRotation]}. ` +
          'Step 2 of 3: click the exit tile — or pick a suggested spot. Both booths place together.',
      );
      return;
    }
    if (booth.entrancePos === null) {
      booth.step = 'entrance';
      return;
    }
    // check.reason === null with the staged entrance passed through means
    // both booths are legal — commit the atomic pair (operations stays the
    // single authority for the actual placement).
    const pair = operations.placeEntranceExit(
      booth.entrancePos,
      booth.entranceRotation,
      { x, z },
      booth.exitRotation,
    );
    if (pair === null) {
      // Defensive: the check passed but the commit refused (should not
      // happen — both read the same map revision). Explain without charge.
      announceAfterHud(
        'Both booths must face path tiles connected to the park entrance — ' +
          'try different tiles or rotate with R.',
      );
      return;
    }
    announceAfterHud(
      `Booths placed — entrance at ${pair.entrance.pos.x}, ${pair.entrance.pos.z} facing ` +
        `${FACING_NAMES[pair.entrance.rotation]}, exit at ${pair.exit.pos.x}, ${pair.exit.pos.z} ` +
        `facing ${FACING_NAMES[pair.exit.rotation]}. Step 3 of 3: open the ride when ready.`,
    );
    exitBoothMode();
  }

  // =============================================================================
  // Milestone "Guided Ride Building" (UX-3) — visible guidance + preview ghost
  // -----------------------------------------------------------------------------
  // ONE diagnostic source (`PlacementFeedback.check*Placement`, shared with the
  // renderer's preview mesh) feeds three surfaces: the WebGL ghost, the
  // frosted-glass guidance panel and the polite live region. A rejected click
  // leaves the tool active and its reason visible until the next attempt, a
  // validity change or cancellation; success visibly confirms; touch previews
  // before charging (tap a spot, then tap Build).
  // =============================================================================

  /** Success-flash lifetime (ms): long enough to read, short enough to fade. */
  const FLAT_SUCCESS_NOTE_MS = 6000;

  /** Visible + spoken feedback for a tap that missed the diorama (UX-3). */
  const MISS_TAP_NOTE =
    'That tap missed the park — tap a tile inside the diorama.';

  /** Cancel semantics: drop cursor/staging/notes (tool switch, Esc, cancel). */
  function resetBuildFlowState(): void {
    disconnectedPath = null;
    boothPathDetour = null;
    flatPathDetour = null;
    stallFeedback = null;
    stallPathTarget = null;
    buildFlow.cursor = null;
    buildFlow.touchCandidate = null;
    buildFlow.blockedNote = null;
    buildFlow.blockedKey = null;
    buildFlow.boothBlockedNote = null;
    buildFlow.boothBlockedKey = null;
    buildFlow.missNote = null;
    buildFlow.successNote = null;
    buildFlow.successExpiresAt = 0;
    flatHover = null;
  }

  /** True while a flat-ride tool owns the map pointer (no booth/POV/builder). */
  function flatFlowActive(): boolean {
    return (
      isFlatRideToolValue(selection.toolMode) &&
      !booth.active &&
      !selection.coasterActive &&
      !isRidePovActive()
    );
  }

  /** Resolve the flat-ride candidate: cursor > touch staging > hover. */
  function flatCandidate(): GridPos | null {
    if (buildFlow.cursor !== null) return buildFlow.cursor;
    if (buildFlow.touchCandidate !== null) return buildFlow.touchCandidate;
    return flatHover;
  }

  /** Input source of the current candidate (wording for the ready line). */
  function flatCandidateSource(): 'cursor' | 'touch' | 'hover' | null {
    if (buildFlow.cursor !== null) return 'cursor';
    if (buildFlow.touchCandidate !== null) return 'touch';
    return flatHover === null ? null : 'hover';
  }

  /**
   * UX-3 touch flow: a tap previews before charging — the candidate is staged
   * (ghost + guidance line + Build button) and only the Build confirm commits.
   * Mouse/pen clicks place directly (dispatchFlatRideAt).
   */
  function stageFlatRideCandidate(x: number, z: number): void {
    const tool = selection.toolMode;
    if (!isFlatRideToolValue(tool)) return;
    buildFlow.touchCandidate = { x, z };
    buildFlow.cursor = null;
    const label = FLAT_RIDE_LABELS[tool];
    const cost = FLAT_RIDE_BUILD_COSTS[tool];
    const check = checkFlatRidePlacement(
      world,
      x,
      z,
      tool,
      selection.buildRotation,
    );
    if (check.reason !== null) {
      const text = describePlacementBlock(check.reason, 'flat-ride');
      announceAfterHud(
        `${label} preview at ${x}, ${z} — ${text.message} ${text.action}`,
      );
      return;
    }
    if (!research.isFlatRideUnlocked(tool)) {
      announceAfterHud(
        `${label} preview at ${x}, ${z} — it is research-locked; open R&D to unlock it.`,
      );
      return;
    }
    if (!economy.canAfford(cost)) {
      announceAfterHud(
        `${label} preview at ${x}, ${z} — not enough cash yet; it costs $${cost}.`,
      );
      return;
    }
    announceAfterHud(
      `${label} preview at ${x}, ${z} facing ${FACING_NAMES[selection.buildRotation]} — ` +
        `tap Build to place it for $${cost}.`,
    );
  }

  /**
   * UX-3 persistence rule: the blocked note survives "until the next attempt,
   * a change in validity, or cancellation" — it is cleared as soon as the
   * recorded candidate rotates, becomes legal or changes reason.
   */
  function refreshFlatBlockedNote(
    candidate: GridPos | null,
    check: PlacementCheck | null,
  ): void {
    if (buildFlow.blockedNote === null) return;
    const key = buildFlow.blockedKey;
    if (key === null) {
      // Cash note: clears once the park can afford the ride again (guests
      // pay in) or the tool changes away from a flat ride.
      const tool = selection.toolMode;
      if (
        !isFlatRideToolValue(tool) ||
        economy.canAfford(FLAT_RIDE_BUILD_COSTS[tool])
      ) {
        buildFlow.blockedNote = null;
      }
      return;
    }
    // Keep the last attempted spot while the player moves across the map to
    // reach the Build a path button. Rotation or a new attempt replaces it.
    const sameTile = candidate?.x === key.x && candidate.z === key.z;
    if (selection.buildRotation !== key.rotation || (sameTile && check?.reason !== key.reason)) {
      buildFlow.blockedNote = null;
      buildFlow.blockedKey = null;
    }
  }

  /** Record a rejected flat-ride attempt (persistent note + announcement). */
  function recordFlatBlockNote(
    type: FlatRideType,
    x: number,
    z: number,
    rotation: BuildRotation,
    check: PlacementCheck,
  ): void {
    if (check.reason === null) return;
    const text = describePlacementBlock(check.reason, 'flat-ride');
    buildFlow.blockedNote = `${text.message} ${text.action}`;
    buildFlow.blockedKey = { type, x, z, rotation, reason: check.reason };
  }

  /** Live candidate line for the flat-ride guidance panel. */
  function flatGuidanceLine(
    type: FlatRideType,
    candidate: GridPos | null,
    check: PlacementCheck | null,
  ): GuidanceLine | null {
    if (!research.isFlatRideUnlocked(type)) {
      return {
        state: 'blocked',
        text: `Research-locked — open the R&D panel to research and unlock the ${FLAT_RIDE_LABELS[type]}.`,
      };
    }
    if (candidate === null || check === null) return null;
    const pos = `${candidate.x}, ${candidate.z}`;
    if (check.reason !== null) {
      const text = describePlacementBlock(check.reason, 'flat-ride');
      return { state: 'blocked', text: `${pos} — ${text.message} ${text.action}` };
    }
    const cost = FLAT_RIDE_BUILD_COSTS[type];
    if (!economy.canAfford(cost)) {
      return {
        state: 'blocked',
        text: `${pos} — the site is ready, but a ${FLAT_RIDE_LABELS[type]} costs $${cost}.`,
      };
    }
    const source = flatCandidateSource();
    const how =
      source === 'touch'
        ? 'Tap Build to place it'
        : source === 'cursor'
          ? 'Press Enter to place it'
          : 'Click to place it';
    return {
      state: 'ready',
      text: `${pos} — ready. ${how} for $${cost}.`,
    };
  }

  /** Persistent note slot for the flat-ride panel (success / blocked record). */
  function flatGuidanceNote(
    candidate: GridPos | null,
    check: PlacementCheck | null,
  ): GuidanceNote | null {
    if (buildFlow.successNote !== null) {
      return { kind: 'success', text: buildFlow.successNote };
    }
    if (buildFlow.missNote !== null) {
      // A tap that missed the diorama keeps saying so until the next attempt
      // or cancellation — build flows never fail silently.
      return { kind: 'blocked', text: buildFlow.missNote };
    }
    if (buildFlow.blockedNote === null) return null;
    const key = buildFlow.blockedKey;
    if (key === null) {
      // Cash note: keep it visible as the record of the refused attempt.
      return { kind: 'blocked', text: buildFlow.blockedNote };
    }
    const sameSpot =
      candidate !== null && candidate.x === key.x && candidate.z === key.z;
    const stillBlocked =
      check !== null && check.reason !== null && check.reason === key.reason;
    // The live line already carries this exact block — hide the duplicate
    // note until the candidate moves, becomes valid or the pointer leaves.
    if (sameSpot && stillBlocked) return null;
    return { kind: 'blocked', text: buildFlow.blockedNote };
  }

  /**
   * UX-3 follow-up persistence rule for the booth rejection note (flat
   * parity): the recorded rejection survives the pointer moving away, but is
   * cleared by the next attempt (dispatchBoothAt), a validity change (the
   * tile becomes legal, a different reason, or the facing rotates) or
   * cancellation (exitBoothMode). The booth stage itself is never touched.
   */
  function refreshBoothBlockedNote(
    candidate: GridPos | null,
    check: PlacementCheck | null,
  ): void {
    if (buildFlow.boothBlockedNote === null) return;
    const key = buildFlow.boothBlockedKey;
    if (key === null) {
      buildFlow.boothBlockedNote = null;
      return;
    }
    // R / the Rotate button is an explicit act: a different facing than the
    // one the rejection was recorded for invalidates the record.
    if (key.rotation !== boothCurrentRotation()) {
      buildFlow.boothBlockedNote = null;
      buildFlow.boothBlockedKey = null;
      return;
    }
    if (candidate === null) return; // pointer away: keep as the last record
    const stillSame =
      candidate.x === key.x &&
      candidate.z === key.z &&
      check !== null &&
      check.reason !== null &&
      check.reason === key.reason;
    if (!stillSame) {
      buildFlow.boothBlockedNote = null;
      buildFlow.boothBlockedKey = null;
    }
  }

  /** Live candidate line for the booth guidance panel. */
  function boothGuidanceLine(
    candidate: GridPos | null,
    check: PlacementCheck | null,
  ): GuidanceLine | null {
    if (candidate === null || check === null) return null;
    const pos = `${candidate.x}, ${candidate.z}`;
    if (check.reason !== null) {
      const text = describePlacementBlock(check.reason, 'booth');
      return { state: 'blocked', text: `${pos} — ${text.message} ${text.action}` };
    }
    return {
      state: 'ready',
      text:
        booth.step === 'entrance'
          ? `${pos} — ready. Click to stage the entrance booth.`
          : `${pos} — ready. Click to place both booths together.`,
    };
  }

  /** Checklist stage for a finished track: null = no checklist needed. */
  function coasterChecklistStage(): 'booths' | 'placed' | null {
    const rideId = operations.rideId;
    if (rideId === null || operations.phase !== 'closed' || operations.brokenDown) return null;
    if (operations.entranceExit === null) return 'booths';
    // Setup isn't an operations panel. A coaster that already opened is
    // managed in the Ride Inspector, including after closing or repairing.
    return operations.openedRideId === rideId ? null : 'placed';
  }

  let connectedPathCache: { revision: number; tiles: Set<number> } | null = null;

  function connectedPathTiles(): Set<number> {
    if (connectedPathCache?.revision !== world.revision) {
      connectedPathCache = {
        revision: world.revision,
        tiles: computeReachable(world, world.getEntrance()),
      };
    }
    return connectedPathCache.tiles;
  }

  function markedStarterPath(): GridPos | null {
    if (connectedPathTiles().size > 1) return null;
    const gate = world.getEntrance();
    const gateLevel = world.getPathElevation(gate.x, gate.z);
    const level = selection.pathElevation;
    if (gateLevel === null || level !== gateLevel) return null;
    for (const [dx, dz] of [[0, 1], [-1, 0], [1, 0], [0, -1]]) {
      const x = gate.x + dx;
      const z = gate.z + dz;
      if (world.canPlacePathAt(x, z, level)) return { x, z };
    }
    return null;
  }

  let flatPathCache: {
    detour: AccessPathDetour;
    revision: number;
    elevation: number;
    check: PlacementCheck;
    marked: GridPos | null;
  } | null = null;

  function wantsPath(reason: PlacementBlock | null): boolean {
    return reason === 'missing-path' || reason === 'disconnected-path';
  }

  function getFlatPathGuide(detour: AccessPathDetour): NonNullable<typeof flatPathCache> {
    const elevation = selection.pathElevation;
    if (flatPathCache?.detour === detour && flatPathCache.revision === world.revision &&
        flatPathCache.elevation === elevation) return flatPathCache;
    const { anchor, type, rotation } = detour;
    const check = isStallTool(type)
      ? checkStallPlacement(world, anchor.x, anchor.z, type, rotation)
      : checkFlatRidePlacement(world, anchor.x, anchor.z, type, rotation);
    const access = [check.entranceAccess, check.exitAccess].filter((pos): pos is GridPos => pos !== null);
    const marked = wantsPath(check.reason)
      ? nextAccessPathTile(world, connectedPathTiles(), access, check.footprint, elevation)
      : null;
    flatPathCache = { detour, revision: world.revision, elevation, check, marked };
    return flatPathCache;
  }

  function markedGuidePath(): GridPos | null {
    if (flatPathDetour !== null) return getFlatPathGuide(flatPathDetour).marked;
    const boothDetourActive = boothPathDetour !== null && boothPathDetour.rideId === operations.rideId;
    return boothDetourActive || freePathToolActive() ? markedStarterPath() : null;
  }

  function isStallTool(tool: ExpansionBuildToolMode): tool is StallType {
    return tool === 'burger' || tool === 'drinks' || tool === 'restroom';
  }

  function stallFlowActive(): boolean {
    return isStallTool(selection.toolMode) && !booth.active && !selection.coasterActive && !isRidePovActive();
  }

  function stallBlockText(reason: PlacementBlock): string {
    if (reason === 'missing-path') return 'The stall needs a path at its front. Choose Build a path after selecting the spot, or rotate the stall.';
    const { message, action } = describePlacementBlock(reason, 'flat-ride');
    return `${message} ${action}`;
  }

  /** Assemble one guidance frame (pure read of the live managers). */
  function buildGuidanceState(): BuildGuidanceState {
    if (
      buildFlow.successNote !== null &&
      performance.now() > buildFlow.successExpiresAt
    ) {
      buildFlow.successNote = null;
    }
    const tool = selection.toolMode;
    if (tool === 'path' && flatPathDetour !== null) {
      const detour = flatPathDetour;
      const guide = getFlatPathGuide(detour);
      const marked = guide.marked;
      const cost = marked === null ? null : world.getPathBuildCost(marked.x, marked.z, selection.pathElevation);
      const pathsReady = guide.check.reason === null;
      const kind = detour.type;
      const label = isStallTool(kind) ? STALL_LABELS[kind] : FLAT_RIDE_LABELS[kind];
      const buildCost = isStallTool(kind) ? BUILD_TOOL_COSTS[kind] : FLAT_RIDE_BUILD_COSTS[kind];
      return {
        mode: 'flat',
        flat: {
          label,
          cost: buildCost,
          facing: GUIDANCE_FACING_NAMES[detour.rotation],
          locked: false,
          instruction: isStallTool(kind)
            ? 'Connect the marked square at the stall’s front to the park gate. Keep the stall square clear.'
            : 'Connect both marked access squares to the park gate. Keep the ride’s four squares clear.',
          line: pathsReady
            ? { state: 'ready', text: isStallTool(kind) ? 'The stall’s path is connected. Go back to build it.' : `Both paths are connected. Go back to build the ${label}.` }
            : cost !== null && !economy.canAfford(cost)
              ? { state: 'blocked', text: `The next path tile costs $${cost}. You need more cash.` }
              : marked === null
                ? { state: 'blocked', text: 'No route at this path height. Try another height or go back and move the ride.' }
                : { state: 'ready', text: 'Keep choosing Place marked path until the guide says the route is connected.' },
          note: null,
          showBuild: cost !== null && economy.canAfford(cost),
          buildLabel: `Place marked path — $${cost ?? 0}`,
          offerPath: false,
          pathDetour: true,
        },
        booth: null,
      };
    }
    if (flatFlowActive() && isFlatRideToolValue(tool)) {
      const candidate = flatCandidate();
      const rotation = selection.buildRotation;
      const check =
        candidate === null
          ? null
          : checkFlatRidePlacement(world, candidate.x, candidate.z, tool, rotation);
      refreshFlatBlockedNote(candidate, check);
      return {
        mode: 'flat',
        flat: {
          label: FLAT_RIDE_LABELS[tool],
          cost: FLAT_RIDE_BUILD_COSTS[tool],
          facing: GUIDANCE_FACING_NAMES[rotation],
          locked: !research.isFlatRideUnlocked(tool),
          instruction:
            'Pick an empty, dry 2×2 tile — its marked access squares need paths ' +
            'connected to the park gate. Choose a spot to get help building missing paths.',
          line: flatGuidanceLine(tool, candidate, check),
          note: flatGuidanceNote(candidate, check),
          showBuild: buildFlow.touchCandidate !== null,
          buildLabel: `Build — $${FLAT_RIDE_BUILD_COSTS[tool].toLocaleString('en-US')}`,
          offerPath: buildFlow.blockedKey !== null && wantsPath(buildFlow.blockedKey.reason),
          pathDetour: false,
        },
        booth: null,
      };
    }
    if (isStallTool(tool) && stallFlowActive()) {
      const tile = buildFlow.cursor ?? buildFlow.touchCandidate ?? hoverTile;
      const cost = BUILD_TOOL_COSTS[tool];
      const check = tile === null ? null : checkStallPlacement(world, tile.x, tile.z, tool, selection.buildRotation);
      const line: GuidanceLine | null = check === null ? null : check.reason !== null
        ? { state: 'blocked', text: stallBlockText(check.reason) }
        : economy.canAfford(cost)
          ? { state: 'ready', text: `Ready. Click to build for $${cost}.` }
          : { state: 'blocked', text: `Not enough cash. This stall costs $${cost}.` };
      return {
        mode: 'flat', booth: null,
        flat: {
          label: STALL_LABELS[tool], cost, facing: GUIDANCE_FACING_NAMES[selection.buildRotation], locked: false,
          instruction: 'Place the stall on empty ground with its arrow facing a path connected to the park gate.',
          line,
          note: stallFeedback?.text === line?.text ? null : stallFeedback,
          showBuild: buildFlow.touchCandidate !== null,
          buildLabel: `Build — $${cost}`,
          offerPath: stallPathTarget?.rotation === selection.buildRotation,
          pathDetour: false,
        },
      };
    }
    const stage = coasterChecklistStage();
    if (!booth.active && stage === null) {
      return { mode: null, flat: null, booth: null };
    }
    const rideOpen = operations.phase === 'open';
    const pathDetour = !booth.active && stage === 'booths' && tool === 'path' &&
      boothPathDetour !== null && boothPathDetour.rideId === operations.rideId;
    const pathConnected = pathDetour && connectedPathTiles().size > 1;
    const starterPath = pathDetour ? markedStarterPath() : null;
    const starterCost = starterPath === null ? null :
      world.getPathBuildCost(starterPath.x, starterPath.z, selection.pathElevation);
    const candidate = booth.active
      ? buildFlow.cursor ?? booth.hoverTile
      : null;
    const check = booth.active
      ? boothPlacementCheck(candidate, boothCurrentRotation())
      : null;
    refreshBoothBlockedNote(candidate, check);
    // "No suggestions" must never read as "near-track required": the panel
    // explains the path rule instead (the simulation never needs booths next
    // to the track — only a walkable, connected access tile in front).
    const exhausted =
      booth.active &&
      booth.suggestions.length === 0 &&
      builder.getNodes().length > 0;
    let line: GuidanceLine | null;
    let note: GuidanceNote | null;
    if (pathDetour) {
      line = pathConnected
        ? { state: 'ready', text: 'Path connected to the park gate. Go back to choose your booth spots.' }
        : starterCost !== null && !economy.canAfford(starterCost)
          ? { state: 'blocked', text: `The marked path tile costs $${starterCost}. You need more cash.` }
          : starterPath !== null
            ? { state: 'ready', text: 'Start with the marked square next to the gate.' }
            : { state: 'idle', text: 'Place a path directly beside the gate at the same height.' };
      note = hoverTile !== null && !pathConnected &&
        !world.canPlacePathAt(hoverTile.x, hoverTile.z, selection.pathElevation)
        ? { kind: 'blocked', text: describePathPlacementBlock(hoverTile.x, hoverTile.z, selection.pathElevation) ?? 'Try an empty square beside the gate.' }
        : null;
    } else if (!booth.active) {
      line =
        stage === 'placed'
          ? {
              state: 'ready',
              text: 'Both booths are placed — press Open ride when ready.',
            }
          : {
              state: 'idle',
              text: 'Track finished — add the entrance and exit booths next.',
            };
      note = null;
    } else {
      line = boothGuidanceLine(candidate, check);
      note = exhausted
        ? buildFlow.boothBlockedNote !== null
          ? // The player's most recent rejection outranks the generic
            // path-rule note — it is cleared by the next attempt, a
            // validity change or cancellation (flat-ride parity).
            candidate !== null &&
              buildFlow.boothBlockedKey !== null &&
              candidate.x === buildFlow.boothBlockedKey.x &&
              candidate.z === buildFlow.boothBlockedKey.z
            ? null // the live line already carries this exact block
            : { kind: 'blocked', text: buildFlow.boothBlockedNote }
          : {
              kind: 'blocked',
              text:
                'No suggested spots nearby — booths do not need to touch the track. ' +
                'Build a path connected to the park gate, then place a booth facing it.',
            }
        : booth.step === 'exit' && booth.entrancePos !== null
          ? {
              kind: 'success',
              text: `Entrance staged at ${booth.entrancePos.x}, ${booth.entrancePos.z} — it stays visible until the exit is placed.`,
            }
          : buildFlow.boothBlockedNote !== null
            ? candidate !== null &&
                buildFlow.boothBlockedKey !== null &&
                candidate.x === buildFlow.boothBlockedKey.x &&
                candidate.z === buildFlow.boothBlockedKey.z
              ? // The live line already carries this exact block — hide the
                // duplicate until the pointer moves or the tile is fixed.
                null
              : { kind: 'blocked', text: buildFlow.boothBlockedNote }
            : buildFlow.missNote !== null
              ? { kind: 'blocked', text: buildFlow.missNote }
              : null;
    }
    return {
      mode: 'booth',
      flat: null,
      booth: {
        active: booth.active,
        stage: operations.entranceExit !== null ? 'placed' : 'booths',
        step: booth.step,
        entrancePos: booth.entrancePos,
        suggestions: booth.active ? booth.suggestions : [],
        suggestionsExhausted: exhausted,
        pathDetour,
        starterPathLabel: starterCost !== null && economy.canAfford(starterCost)
          ? `Place marked path — $${starterCost}`
          : null,
        canOpen: operations.canOpen(),
        rideOpen,
        line,
        note,
      },
    };
  }

  /** Per-frame guidance panel update (change-cached inside the component). */
  function updateBuildGuidance(): void {
    // UX-3: staged-entrance revalidation + suggestion staleness poll cheaply
    // per frame (both no-op without a map change or an active staging).
    revalidateBoothStage();
    if (booth.active && world.revision !== boothSuggestionRevision) {
      refreshBoothSuggestions();
    }
    const state = buildGuidanceState();
    guidanceMount.toggleAttribute('data-path-detour', state.booth?.pathDetour === true || state.flat?.pathDetour === true);
    buildGuidance.update(state);
  }

  function isSceneryTool(tool: ExpansionBuildToolMode): tool is SceneryType {
    return SCENERY_TYPES.some((type) => type === tool);
  }

  // Bench placement can check path connectivity. Redo the check only when
  // the candidate, rotation, or map changes (affordability is checked live).
  let sceneryCheckCache: { key: string; check: PlacementCheck } | null = null;

  function sceneryPlacementCheck(anchor: GridPos, type: SceneryType, rotation: BuildRotation): PlacementCheck {
    const { x, z } = anchor;
    const key = `${x},${z}:${type}:${rotation}:${world.revision}`;
    if (sceneryCheckCache?.key === key) return sceneryCheckCache.check;
    const tile = world.getTile(x, z);
    const reason: PlacementBlock | null = park.canPlaceScenery(x, z, type, rotation)
      ? null
      : tile === null ? 'outside-park' : tile.occupancy !== 'empty' ? 'occupied'
        : tile.surface === 'water' ? 'water' : 'unavailable';
    const check: PlacementCheck = {
      reason, footprint: [anchor], blockedTile: reason === null ? null : anchor,
      entranceAccess: null, exitAccess: null,
    };
    sceneryCheckCache = { key, check };
    return check;
  }

  /** Signature of the last pushed preview ghost (skip identical frames). */
  let previewSignature: string | null = null;

  /**
   * Build the renderer's preview view for the current flow (null clears).
   * Reuse the commit path's placement rules; rendering never mutates the map.
   */
  function currentPlacementPreview(): PlacementPreviewView | null {
    if (isRidePovActive()) return null;
    const tool = selection.toolMode;
    if (tool === 'path' && flatPathDetour !== null) {
      const { type, anchor, rotation } = flatPathDetour;
      const { check, marked } = getFlatPathGuide(flatPathDetour);
      return {
        candidate: { kind: type, anchor, rotation, check, valid: check.reason === null },
        suggestions: marked === null ? [] : [marked],
      };
    }
    if (
      isFlatRideToolValue(tool) &&
      !booth.active &&
      !selection.coasterActive
    ) {
      const candidate = flatCandidate();
      if (candidate === null) return null;
      const rotation = selection.buildRotation;
      const check = checkFlatRidePlacement(
        world,
        candidate.x,
        candidate.z,
        tool,
        rotation,
      );
      const valid =
        check.reason === null &&
        research.isFlatRideUnlocked(tool) &&
        economy.canAfford(FLAT_RIDE_BUILD_COSTS[tool]);
      return {
        candidate: { kind: tool, anchor: candidate, rotation, check, valid },
      };
    }
    if (isStallTool(tool) && stallFlowActive()) {
      const anchor = buildFlow.cursor ?? buildFlow.touchCandidate ?? hoverTile;
      if (anchor === null) return null;
      const rotation = selection.buildRotation;
      const check = checkStallPlacement(world, anchor.x, anchor.z, tool, rotation);
      return { candidate: { kind: tool, anchor, rotation, check,
        valid: check.reason === null && economy.canAfford(BUILD_TOOL_COSTS[tool]) } };
    }
    if (!selection.coasterActive && !booth.active && isSceneryTool(tool) && hoverTile !== null) {
      const anchor = hoverTile;
      const rotation = selection.buildRotation;
      const check = sceneryPlacementCheck(anchor, tool, rotation);
      return { candidate: { kind: tool, anchor, rotation, check,
        valid: check.reason === null && economy.canAfford(SCENERY_BUILD_COSTS[tool]) } };
    }
    if (booth.active) {
      const candidate = buildFlow.cursor ?? booth.hoverTile;
      const rotation = boothCurrentRotation();
      const staged =
        booth.step === 'exit' && booth.entrancePos !== null
          ? { pos: booth.entrancePos, rotation: booth.entranceRotation }
          : undefined;
      const check =
        candidate === null
          ? null
          : checkBoothPlacement(world, candidate, rotation, staged);
      const suggestions = booth.suggestions.map((s) => s.pos);
      if (
        candidate === null &&
        staged === undefined &&
        suggestions.length === 0
      ) {
        return null;
      }
      return {
        candidate:
          candidate !== null && check !== null
            ? {
                kind:
                  booth.step === 'entrance'
                    ? 'entrance-booth'
                    : 'exit-booth',
                anchor: candidate,
                rotation,
                check,
                valid: check.reason === null,
              }
            : null,
        stagedEntrance: staged,
        suggestions,
      };
    }
    return null;
  }

  function updatePlacementPreview(): void {
    const view = currentPlacementPreview();
    const signature = view === null ? '' : JSON.stringify(view);
    if (signature === previewSignature) return;
    previewSignature = signature;
    scene.setPlacementPreview(view);
  }

  /** UX-3: arrow keys move the map cursor inside a guided build flow. */
  const ARROW_KEY_CODES = new Set([
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
  ]);

  function buildCursorFlowActive(): boolean {
    return !isRidePovActive() && (booth.active || flatFlowActive() || stallFlowActive());
  }

  /** Move (or seed) the keyboard map cursor; false outside a build flow. */
  function moveBuildCursor(code: string): boolean {
    if (!buildCursorFlowActive()) return false;
    let cursor = buildFlow.cursor;
    if (cursor === null) {
      // Seed from the live candidate (booth hover / flat candidate), else the
      // park-gate plaza — a predictable, on-screen starting point.
      const seed =
        booth.hoverTile ??
        (booth.active ? null : stallFlowActive() ? hoverTile : flatCandidate()) ??
        { x: PARK_ENTRANCE.x, z: Math.min(PARK_ENTRANCE.z + 2, world.height - 1) };
      cursor = { x: seed.x, z: seed.z };
    } else {
      const dx = code === 'ArrowLeft' ? -1 : code === 'ArrowRight' ? 1 : 0;
      const dz = code === 'ArrowUp' ? -1 : code === 'ArrowDown' ? 1 : 0;
      cursor = {
        x: Math.min(Math.max(cursor.x + dx, 0), world.width - 1),
        z: Math.min(Math.max(cursor.z + dz, 0), world.height - 1),
      };
    }
    buildFlow.cursor = cursor;
    return true;
  }

  /** Enter/NumpadEnter confirms the cursor tile inside a build flow. */
  function confirmBuildCursor(): boolean {
    if (buildFlow.cursor === null || !buildCursorFlowActive()) return false;
    const cursor = buildFlow.cursor;
    if (booth.active) {
      dispatchBoothAt(cursor.x, cursor.z);
      return true;
    }
    const tool = selection.toolMode;
    if (isFlatRideToolValue(tool)) {
      dispatchFlatRideAt(cursor.x, cursor.z, tool);
      return true;
    }
    if (isStallTool(tool)) {
      dispatchStallTool(cursor.x, cursor.z, tool);
      return true;
    }
    return false;
  }

  // --- UX-3: guidance panel instance (handlers only touch hoisted fns) -------
  const buildGuidance = new BuildGuidance(guidanceMount, {
    onRotateRequested: () => {
      if (booth.active) {
        rotateBoothStep();
        return;
      }
      if (flatFlowActive() || stallFlowActive()) cycleBuildRotation();
    },
    onCancelRequested: () => {
      if (stallFlowActive()) {
        stallFeedback = null;
        stallPathTarget = null;
        buildFlow.touchCandidate = null;
        buildFlow.cursor = null;
        return;
      }
      if (booth.active) {
        exitBoothMode();
        buildFlow.cursor = null;
        buildFlow.missNote = null;
        announceAfterHud('Booth placement cancelled.');
        return;
      }
      if (
        buildFlow.cursor !== null ||
        buildFlow.touchCandidate !== null ||
        buildFlow.blockedNote !== null ||
        buildFlow.missNote !== null
      ) {
        buildFlow.cursor = null;
        buildFlow.touchCandidate = null;
        buildFlow.blockedNote = null;
        buildFlow.blockedKey = null;
        buildFlow.missNote = null;
        announceAfterHud('Build preview cleared.');
      }
    },
    onConfirmBuildRequested: () => {
      if (selection.toolMode === 'path') {
        const starter = markedGuidePath();
        if (starter !== null) dispatchPathTool(starter.x, starter.z);
        return;
      }
      const candidate = buildFlow.touchCandidate;
      const tool = selection.toolMode;
      if (candidate === null) return;
      if (isStallTool(tool)) dispatchStallTool(candidate.x, candidate.z, tool);
      else if (isFlatRideToolValue(tool)) dispatchFlatRideAt(candidate.x, candidate.z, tool);
    },
    onSuggestionPicked: (index) => {
      if (!booth.active) return;
      const suggestion = booth.suggestions[index];
      if (suggestion === undefined) return;
      if (booth.step === 'entrance') {
        booth.entranceRotation = suggestion.rotation;
      } else {
        booth.exitRotation = suggestion.rotation;
      }
      dispatchBoothAt(suggestion.pos.x, suggestion.pos.z);
    },
    onStartBoothsRequested: () => {
      enterBoothMode();
    },
    onBuildPathRequested: () => {
      const key = buildFlow.blockedKey;
      if (flatFlowActive() && key !== null && wantsPath(key.reason)) {
        flatPathDetour = { type: key.type, anchor: { x: key.x, z: key.z }, rotation: key.rotation };
        selectTool('path');
        syncPathDeckToEntrance();
        hoverTile = null;
        announceAfterHud('Path tool on. Place the marked path squares to connect both ride doors.');
        return;
      }
      if (stallFlowActive() && stallPathTarget?.rotation === selection.buildRotation) {
        flatPathDetour = stallPathTarget;
        selectTool('path');
        syncPathDeckToEntrance();
        announceAfterHud('Path tool on. Place the marked squares to connect the stall.');
        return;
      }
      const rideId = operations.rideId;
      if (!booth.active || rideId === null) return;
      boothPathDetour = {
        rideId,
        entrancePos: booth.entrancePos,
        entranceRotation: booth.entranceRotation,
        exitRotation: booth.exitRotation,
      };
      selectTool('path');
      syncPathDeckToEntrance();
      hoverTile = null;
      announceAfterHud('Path tool on. Start with the marked square next to the park gate.');
    },
    onBackToCoasterSetupRequested: () => {
      if (flatPathDetour !== null) {
        const detour = flatPathDetour;
        selectTool(detour.type);
        selection.buildRotation = detour.rotation;
        if (isStallTool(detour.type)) buildFlow.touchCandidate = detour.anchor;
        else stageFlatRideCandidate(detour.anchor.x, detour.anchor.z);
        return;
      }
      const detour = boothPathDetour;
      if (detour === null || detour.rideId !== operations.rideId) return;
      selectTool('inspect');
      enterBoothMode();
      if (!booth.active) return;
      booth.entranceRotation = detour.entranceRotation;
      booth.exitRotation = detour.exitRotation;
      if (detour.entrancePos !== null) {
        if (checkBoothPlacement(world, detour.entrancePos, detour.entranceRotation).reason === null) {
          booth.entrancePos = detour.entrancePos;
          booth.step = 'exit';
          announceAfterHud('Entrance kept. Choose a spot for the exit booth.');
        } else {
          announceAfterHud('The old entrance spot is no longer available. Choose a new entrance.');
        }
      }
      refreshBoothSuggestions();
    },
    onOpenRideRequested: () => {
      if (operations.open()) return; // success announced via phase transitions
      announceAfterHud(
        'The ride cannot open yet — close a circuit and place both connected booths first.',
      );
    },
  });

  // --- UX-3 e2e seam: deterministic tile → screen projection -----------------
  // Gated behind `?e2e` (Playwright specs opt in via the URL): projects a map
  // tile centre through the LIVE perspective camera so tests can click exact
  // tiles without hard-coded screen coordinates. Production URLs never expose
  // it. Read-only: mutates nothing.
  if (new URLSearchParams(window.location.search).has('e2e')) {
    const projected = new THREE.Vector3();
    (window as unknown as { __coasterforge?: unknown }).__coasterforge = {
      projectTile(x: number, z: number, heightOffset = 0): { x: number; y: number } | null {
        const tileX = Math.floor(x);
        const tileZ = Math.floor(z);
        if (!world.isInBounds(tileX, tileZ)) return null;
        const centre = world.tileToWorld(tileX, tileZ);
        projected.set(centre.x + x - tileX, centre.y + heightOffset, centre.z + z - tileZ);
        projected.project(camera.perspective);
        const rect = canvas.getBoundingClientRect();
        return {
          x: rect.left + ((projected.x + 1) / 2) * rect.width,
          y: rect.top + ((1 - projected.y) / 2) * rect.height,
        };
      },
    };
  }

  const hud = new HudOverlay(
    { top: topMount, bottom: bottomMount, status: statusMount },
    {
      onToolSelected: (tool) => {
        selectTool(tool);
      },
      onSpeedSelected: (speed) => {
        selection.simSpeed = speed;
      },
      onRotateRequested: () => cycleBuildRotation(),
      onCoasterModeToggled: (active) => {
        selection.coasterActive = active;
        // Post-M10 QA: the builder floats over the map centre; collapse the
        // inspector card to its pill while it is open so neither hides the other.
        if (active) {
          inspector.collapse();
          // Start with a ready-made circuit in an empty park; reopening a
          // finished coaster offers blueprints for another or the closed-ride
          // guide. An open manual chain resumes on the pieces tab.
          selection.builderTab =
            builder.getNodes().length === 0 || builder.isClosed()
              ? 'blueprints'
              : 'pieces';
        }
        if (booth.active) exitBoothMode();
        if (!active) {
          hoverPreview = null;
          coasterIssue = null;
          // M9 T9.3: builder off → back to the pieces tab, no ghost state.
          resetBlueprintState();
        }
      },
      // QA-03 (docs/PLAYTHROUGH_QA.md): the builder's visible "next step"
      // after a circuit closes — a real mouse/touch/keyboard affordance
      // (native button in the builder's actions row) that leaves build mode
      // and opens the Ride inspector card with its booth placement and ride
      // controls. Leaves the builder first so the two floating surfaces never
      // cover each other; `inspector.reveal()` expands the card AND moves
      // focus onto it (never leaving focus on a hidden control). No
      // re-collapse: `inspector.collapse()` only fires when the builder is
      // (re-)opened via onCoasterModeToggled(true), which this never does.
      onRideControlsRequested: () => {
        selection.coasterActive = false;
        hoverPreview = null;
        coasterIssue = null;
        // M9 T9.3: builder off → back to the pieces tab, no ghost state.
        resetBlueprintState();
        inspector.reveal();
        // Specific, approachable next step through the existing polite live
        // region (deferred so HudOverlay's own "Coaster builder off."
        // transition announcement cannot clobber it — same mechanism as the
        // booth workflow).
        const nextStep =
          operations.entranceExit === null
            ? 'Ride inspector open — next step: place the entrance and exit booths, then open the ride.'
            : operations.phase === 'closed'
              ? 'Ride inspector open — the booths are placed; open the ride from its controls when ready.'
              : 'Ride inspector open — the ride is running; its live controls are on the card.';
        announceAfterHud(nextStep);
      },
      onPieceSelected: (piece) => {
        if (selection.coasterPiece !== piece) blockedRideability = null;
        selection.coasterPiece = piece;
        coasterIssue = null;
        hoverPreview = null;
      },
      // --- M9/Multi-coaster: builder tabs + blueprint catalog controls ---------
      onBuilderTabSelected: (tab) => {
        // Blueprints on a finished circuit mean "build another coaster":
        // open a fresh draft while keeping every existing coaster intact.
        if (tab === 'blueprints' && builder.isClosed()) {
          startNewCoasterDraft();
          selection.builderTab = 'blueprints';
          hoverPreview = null;
          coasterIssue = null;
          blueprintAnchor = null;
          blueprintPreview = null;
          return;
        }
        if (selection.builderTab === tab) return;
        selection.builderTab = tab;
        if (tab === 'pieces') {
          // Leaving ghost mode: drop the selection + hover cache so the
          // single-piece palette resumes with a clean state.
          selection.activeBlueprintId = null;
          blueprintAnchor = null;
          blueprintPreview = null;
        } else {
          // Entering ghost mode: the single-piece preview must not linger.
          hoverPreview = null;
          coasterIssue = null;
          refreshBlueprintPreview();
        }
      },
      onBlueprintSelected: (id) => {
        if (builder.isClosed()) {
          startNewCoasterDraft();
          selection.builderTab = 'blueprints';
          blueprintAnchor = null;
          blueprintPreview = null;
        }
        if (selection.activeBlueprintId === id) {
          refreshBlueprintPreview();
          return;
        }
        selection.activeBlueprintId = id;
        // Re-preview immediately at the current anchor (if any) so the ghost
        // updates without waiting for the next pointer move.
        refreshBlueprintPreview();
      },
      onBlueprintRotateRequested: () => {
        cycleBlueprintRotation();
      },
      onCoasterSelected: (unitId) => {
        if (unitId === fleet.getActiveUnitId()) return;
        selectCoasterUnit(unitId);
      },
      onNewCoasterRequested: () => {
        const beforeId = fleet.getActiveUnitId();
        const unit = startNewCoasterDraft();
        if (unit.unitId === beforeId && builder.getNodes().length === 0) {
          hud.announce(
            'Already on a new coaster — choose a blueprint or place a station to begin.',
          );
        }
      },
      onStaffPanelToggled: (open) => {
        setStaffPanelOpen(open);
      },
      // --- M7 T7.3: scenario / research / save-load controls -------------------
      onResearchPanelToggled: (open) => {
        setResearchPanelOpen(open);
      },
      onScenariosRequested: () => {
        // Destructive action (starting a scenario resets the park): the
        // selector opens with Cancel focused.
        scenarioModal.open(true, scenario.scenarioId);
      },
      onSaveRequested: () => handleSaveRequested(),
      onLoadRequested: () => {
        saveLoadDialog.open(readBrowserSaveMeta());
      },
      onFinancesRequested: () => {
        // M9 T9.3: open the Finances & Marketing native dialog (showModal);
        // the platform restores focus to this button on close.
        financeModal.open();
      },
      onUndoRequested: () => handleUndo(),
      onClearRequested: () => handleClear(),
      onRunTestRequested: () => {
        // M4: the free M3 test run only exists while the ride phase is
        // 'closed' — while open/stalled, operations owns dispatch.
        if (operations.phase !== 'closed') {
          announceAfterHud('The ride is open — operations dispatches its own trains.');
          return;
        }
        if (physics.dispatch()) {
          hud.announce('Test train dispatched.');
        }
      },
      // --- M8 T8.3: audio mute / master volume (native top-bar controls) -------
      // The control interaction is itself a user gesture: unlock()/resume()
      // runs first so the first audio interaction also initializes the lazy
      // graph, then the engine state is mirrored back into the HUD controls.
      onAudioMuteToggled: (muted) => {
        sound.unlock();
        sound.setMuted(muted);
        syncAudioControls();
      },
      onAudioVolumeChanged: (volume) => {
        sound.unlock();
        sound.setVolume(volume);
        syncAudioControls();
      },
      // --- M10 T10.3: terrain brush + path deck + guide controls --------------
      onTerrainBrushSizeSelected: selectTerrainBrush,
      onPathElevationDelta: (delta) => {
        adjustPathElevation(delta);
      },
      onTutorialGuideRequested: () => {
        tutorial.show();
      },
    },
    // M9 T9.3: the locked four-blueprint catalog (BLUEPRINT_IDS order) drives
    // the builder's Blueprints tab — one toggle button per catalog entry with
    // its exact estimated cost. Without this argument HudOverlay degrades to
    // pieces-tab-only and hides the Blueprints toggle.
    blueprints.blueprints,
  );

  // --- M7 T7.3: apply the default scenario preset at startup -------------------
  // The ScenarioManager constructor only records the active id; startScenario
  // applies the preset (terrain, starting cash, research policy, guest/staff
  // seeds, clock reset) and returns false only on unknown/invalid terrain.
  // The theme palette is repainted explicitly once (the scene also re-themes
  // itself from the scenario view every frame).
  scenario.startScenario(DEFAULT_SCENARIO_ID);
  // Scenario reset re-creates the fleet's initial empty unit (resetAll), so
  // re-point the legacy active-unit refs and staff bindings at that unit
  // before the first frame / engine baseline seed. (Inline rather than
  // resyncFleetRuntime(): the later-declared transition trackers are not
  // initialized yet at startup.)
  staff.bindCoasterRides(fleet.getUnits().map((unit) => unit.operations));
  builder = fleet.getActiveUnit().builder;
  physics = fleet.getActiveUnit().physics;
  operations = fleet.getActiveUnit().operations;
  // QA-01: seed the Path deck from the starting entrance elevation (the
  // preset rebuilt the terrain above, so the deck must follow it).
  syncPathDeckToEntrance();
  // M8 T8.1: the default preset rebuilt the park — re-seed the engine's
  // detection baselines from the restored state so nothing replays.
  engine.reset();
  scene.setThemePalette(scenario.themePalette);
  announceAfterHud(`Welcome to ${scenario.definition.name}.`);

  // --- Lane 3: floating non-modal Ride Inspector (T4.3) -----------------------
  const inspector = new RideInspector({ root: inspectorMount }, {
    onOpenRide: () => {
      if (operations.open()) return; // success announced once via phase transitions
      announceAfterHud(
        'The ride cannot open yet — close a circuit and place both connected booths first.',
      );
    },
    onCloseRide: () => {
      if (operations.close()) return; // success announced once via phase transitions
      announceAfterHud('The ride is already closed.');
    },
    onBoothModeToggled: (active) => {
      if (active) {
        enterBoothMode();
      } else {
        exitBoothMode();
        announceAfterHud('Booth placement cancelled.');
      }
    },
    onBoothRotateRequested: () => rotateBoothStep(),
    onClearBooths: () => {
      if (operations.phase !== 'closed') {
        announceAfterHud('Close the ride before clearing its booths.');
        return;
      }
      if (operations.clearEntranceExit()) {
        announceAfterHud('Ride booths cleared from the map.');
      } else {
        announceAfterHud('No booths to clear.');
      }
    },
    onUndoTrack: () => handleUndo(),
    onClearTrack: () => handleClear(),
    // --- M5: flat-ride inspector handlers (T5.3) -------------------------------
    onFlatRidePriceRequested: (price) => {
      const rideId = selection.selectedFlatRideId;
      if (rideId === null) return;
      if (flatRides.setTicketPrice(rideId, price)) {
        hud.announce(`Ticket price set to $${price} per rider.`);
      } else {
        hud.announce(
          'Could not change the ticket price — the ride may have been removed.',
        );
      }
    },
    onFlatRideRemove: () => {
      const rideId = selection.selectedFlatRideId;
      if (rideId === null) return;
      const ride = flatRides.getFlatRide(rideId);
      if (ride === null) {
        selection.selectedFlatRideId = null;
        return;
      }
      const label = FLAT_RIDE_LABELS[ride.type];
      if (!flatRides.removeFlatRide(rideId)) {
        hud.announce(`Could not remove the ${label}.`);
        return;
      }
      selection.selectedFlatRideId = null;
      hud.announce(
        `${label} removed — queued guests released and the footprint freed.`,
      );
    },
    onFlatRideClosed: () => {
      // 'Show coaster' — return the card to the coaster view.
      selection.selectedFlatRideId = null;
      // M8 T8.3: returning to the coaster card focuses the camera on the
      // ride (T8.2 smooth focus transition), when available.
      focusRideOnCoaster();
    },
    // --- M8 T8.3: Ride POV camera toggle (T8.2 renderer-local API) -----------
    onPovToggled: (active) => {
      if (ridePovCamera === null) {
        announceAfterHud('Ride POV is not available in this build.');
        return;
      }
      if (active) {
        // Entering POV: the follow camera owns the view — hand the map
        // pointer back (booth staging is click-driven and must never run
        // from the POV camera) and clear the flat-ride card so the toggle
        // stays reachable for exiting.
        if (booth.active) exitBoothMode();
        selection.selectedFlatRideId = null;
        hoverPreview = null;
        ridePovCamera.setRidePov(true);
        povToolNoticeShown = false;
        announceAfterHud('Ride POV on — following the lead car. Esc exits.');
      } else {
        exitRidePov();
        announceAfterHud('Ride POV off — back to the diorama view.');
      }
    },
  });

  // --- M10 T10.3: Guest Inspector card (pickGuest + locked snapshots) --------
  // Non-modal frosted-glass card, sibling of the Ride Inspector. Selection
  // arrives from the Inspect-mode pointer pick (pickGuest) or the tap handler;
  // the frame loop feeds it the live `getGuestSnapshot` (change-cached inside
  // the card) and closes it once the guest exits the park.
  const guestInspector = new GuestInspector(guestMount, {
    onCloseRequested: () => {
      selection.selectedGuestId = null;
      announceAfterHud('Guest selection cleared.');
    },
  });

  // --- M10 T10.3: onboarding guide (four interactive steps) ------------------
  // First run shows the card once (resilient localStorage persistence); the
  // top-bar Guide button reopens it any time. The card is non-modal and its
  // wrapper keeps pointer passthrough — input and the canvas stay usable.
  const tutorial = new TutorialGuide(tutorialMount, {
    onTutorialClosed: (completed) => {
      announceAfterHud(
        completed
          ? 'Guide complete — happy building!'
          : 'Guide closed — reopen it any time with the Guide button.',
      );
    },
  });
  if (tutorial.maybeShowOnFirstRun()) {
    announceAfterHud(
      'Welcome to CoasterForge! Walk through the four-step guide, or skip it with the Skip button.',
    );
  }

  // --- Lane 3: Staff & Guest Thoughts drawer (T6.3) ---------------------------
  // Non-modal disclosure panel under the top bar; the top-bar toggle owns
  // `aria-expanded`/`aria-controls` (synced from `selection.staffPanelOpen`
  // via HudOverlay.update). The panel is pure presentation over the live
  // `ParkManagementView` (StaffManager) — hiring/firing route through the
  // handlers below and outcomes are announced once each.
  const staffPanel = new StaffPanel({ root: staffMount }, {
    onHireRequested: (type) => {
      if (staff.staffCount >= STAFF_MAX_COUNT) {
        hud.announce(
          `The staff roster is full (max ${STAFF_MAX_COUNT}) — fire someone first.`,
        );
        return;
      }
      const hired = staff.hireStaff(type);
      if (hired === null) {
        hud.announce(
          `Could not hire a ${STAFF_TYPE_LABELS[type].toLowerCase()} right now.`,
        );
        return;
      }
      hud.announce(
        `${STAFF_TYPE_LABELS[type]} #${hired.id} hired at the park entrance — ` +
          `$${STAFF_WAGES[type]} per month wage.`,
      );
    },
    onFireRequested: (id) => {
      const member = staff.getStaffMember(id);
      const label = member !== null ? STAFF_TYPE_LABELS[member.type] : null;
      if (!staff.fireStaff(id)) {
        hud.announce('Could not fire that staff member — the roster may have changed.');
        return;
      }
      hud.announce(
        label !== null ? `${label} #${id} fired.` : `Staff member #${id} fired.`,
      );
    },
    onCloseRequested: () => {
      setStaffPanelOpen(false);
    },
  });

  /**
   * Open/close the staff drawer (top-bar toggle, Esc, panel Close button).
   * Non-modal focus handling: if a drawer control has focus when it closes,
   * focus falls back to the top-bar toggle so focus is never left on a
   * hidden element.
   */
  function setStaffPanelOpen(open: boolean): void {
    if (selection.staffPanelOpen === open) return;
    const focusInsideDrawer = staffPanel.drawerContainsFocus();
    selection.staffPanelOpen = open;
    staffPanel.setOpen(open);
    if (!open && focusInsideDrawer) hud.focusStaffToggle();
  }

  // --- M7 T7.3: Research & development drawer -----------------------------------
  // Non-modal disclosure panel (centered under the top bar); the top-bar
  // toggle owns `aria-expanded`/`aria-controls` (synced from
  // `selection.researchPanelOpen` via HudOverlay.update). The panel is pure
  // presentation over the live `ResearchView` (ResearchManager) — funding /
  // focus routing goes through the handlers below and outcomes are announced
  // once each. Locked placement attempts route here too (see
  // `announceLockedUnlock`).
  const researchPanel = new ResearchPanel({ root: researchMount }, {
    onFundingSelected: (level: ResearchFundingLevel) => {
      if (research.setFunding(level)) {
        hud.announce(
          `R&D funding set to ${RESEARCH_FUNDING_LABELS[level]} — ` +
            'points accrue monthly and unlock the focused category in order.',
        );
      } else {
        hud.announce(
          'R&D funding cannot change — this scenario has research disabled ' +
            '(every unlock is already free).',
        );
      }
    },
    onCategorySelected: (category: ResearchCategory) => {
      if (research.setActiveCategory(category)) {
        hud.announce(
          `Research focus set to ${RESEARCH_CATEGORY_LABELS[category]} — ` +
            'banked points carry across a switch.',
        );
      } else {
        hud.announce(
          'That research category is already complete — pick another focus.',
        );
      }
    },
    onCloseRequested: () => {
      setResearchPanelOpen(false);
    },
  });

  /**
   * Open/close the research drawer (top-bar toggle, Esc, panel Close button,
   * locked-placement routing). Non-modal focus handling: if a drawer control
   * has focus when it closes, focus falls back to the top-bar toggle.
   */
  function setResearchPanelOpen(open: boolean): void {
    if (selection.researchPanelOpen === open) return;
    const focusInsideDrawer = researchPanel.drawerContainsFocus();
    selection.researchPanelOpen = open;
    researchPanel.setOpen(open);
    if (!open && focusInsideDrawer) hud.focusResearchToggle();
  }

  // --- M7 T7.3: scenario selector / outcome overlay / load dialog ---------------
  // Native <dialog> surfaces (showModal): native focus containment + Escape
  // handling. While ANY of them is open the simulation is paused and every
  // app shortcut is suppressed (the keydown guard + the frame-loop gate);
  // held pan keys are cleared on open so the camera never drifts.

  /** True while any M7/M9 native dialog owns the screen (sim paused). */
  function anyModalOpen(): boolean {
    return (
      scenarioModal.isOpen() ||
      outcomeDialog.isOpen() ||
      saveLoadDialog.isOpen() ||
      financeModal.isOpen()
    );
  }

  const scenarioModal = new ScenarioModal(scenario.getDefinitions(), {
    onScenarioConfirmed: (id) => startScenarioFromUi(id),
    onOpened: () => heldPanKeys.clear(),
    onClosed: () => {
      // The sim resumes automatically: anyModalOpen() is false again.
    },
  });

  /** Last seen scenario status (outcome overlay shown once per transition). */
  let lastScenarioStatus: ScenarioStatus = scenario.status;

  const outcomeDialog = new ScenarioOutcomeDialog({
    onRetryRequested: () => {
      if (scenario.restartScenario()) {
        afterScenarioReset();
        hud.announce(`Restarting ${scenario.definition.name}.`);
      } else {
        hud.announce('The scenario could not be restarted.');
      }
    },
    onOpened: () => heldPanKeys.clear(),
    onClosed: () => {
      // "Continue" leaves the terminal park in place (sandbox-style play).
    },
  });

  const saveLoadDialog = new SaveLoadDialog({
    onBrowserLoadRequested: () => {
      const slot = readBrowserSaveSlot();
      if (slot === null) {
        hud.announce('No browser save slot found in this browser.');
        return;
      }
      loadParkFromJson(slot.json, 'browser save');
    },
    onFileChosen: (file) => {
      file.text().then(
        (text) => loadParkFromJson(text, 'file'),
        () => {
          hud.announce('Could not read that file.');
        },
      );
    },
    onOpened: () => heldPanKeys.clear(),
    onClosed: () => {
      // Closing without loading mutates nothing.
    },
  });

  // --- M9 T9.3: Finances & Marketing dialog -------------------------------------
  // Pure presentation (FinanceModal owns no simulation truth): every intent is
  // routed to the authoritative managers (`economy` for fee/loan, `marketing`
  // for campaigns), which remain the single source for validation, ledger
  // charges and monthly rollovers — no double ticks, no double charges. The
  // dialog is fed a fresh snapshot every frame while open (change-cached).
  const financeModal = new FinanceModal({
    onBorrowLoan: (amount) => {
      if (economy.borrowLoan(amount)) {
        hud.announce(
          `Borrowed $${amount.toLocaleString('en-US')} from the bank — it is a cash credit, not income.`,
        );
      } else {
        hud.announce('The bank will not lend that amount right now.');
      }
    },
    onRepayLoan: (amount) => {
      if (economy.repayLoan(amount)) {
        hud.announce(`Repaid $${amount.toLocaleString('en-US')} to the bank.`);
      } else {
        hud.announce('That repayment cannot be made right now.');
      }
    },
    onEntryFeeDelta: (delta) => {
      const next = economy.parkEntryFee + delta;
      if (economy.setParkEntryFee(next)) {
        hud.announce(
          next === 0
            ? 'Park entry fee set to free — guests enter without paying.'
            : `Park entry fee set to $${next}.`,
        );
      } else {
        hud.announce(
          `The entry fee must stay between $${PARK_ENTRY_FEE_MIN} and $${PARK_ENTRY_FEE_MAX}.`,
        );
      }
    },
    onLaunchCampaign: (type: MarketingCampaignType) => {
      if (marketing.launchCampaign(type)) {
        hud.announce(
          `${MARKETING_CAMPAIGN_LABELS[type]} launched — $${MARKETING_CAMPAIGN_COSTS[type].toLocaleString('en-US')} spent.`,
        );
      } else {
        hud.announce(
          'That campaign cannot launch right now — one campaign runs at a time and the park must afford it.',
        );
      }
    },
    onCancelCampaign: () => {
      if (marketing.cancelCampaign()) {
        hud.announce('Campaign cancelled — no refund.');
      } else {
        hud.announce('No campaign is running.');
      }
    },
    onOpened: () => heldPanKeys.clear(),
    onClosed: () => {
      // The sim resumes automatically: anyModalOpen() is false again.
    },
  });

  /** M7 T7.3: discrete outcome announcement + overlay (never per-frame). */
  const LOSE_REASON_TEXT: Record<ScenarioLoseReason, string> = {
    deadline: 'the deadline passed',
    park_rating: 'the park rating fell below the scenario minimum',
  };

  function announceScenarioOutcome(): void {
    const status = scenario.status;
    if (status === lastScenarioStatus) return;
    lastScenarioStatus = status;
    if (status !== 'won' && status !== 'lost') return;
    outcomeDialog.show({
      status,
      definition: scenario.definition,
      reason: scenario.statusReason,
      objectives: scenario.getObjectiveProgress(),
      elapsedSeconds: scenario.elapsedSeconds,
    });
    hud.announce(
      status === 'won'
        ? `Scenario complete — ${scenario.definition.name} won in ` +
            `${formatMonths(scenario.elapsedSeconds)}. Retry or continue playing.`
        : `Scenario failed — ${scenario.definition.name}: ` +
            (scenario.statusReason !== null
              ? LOSE_REASON_TEXT[scenario.statusReason]
              : 'the scenario ended') +
            '. Retry or continue playing.',
    );
  }

  // --- M7 T7.3: browser slot (localStorage) + .json file save/load -------------
  // SaveLoadManager is pure JSON (capture/serialize/parse/apply); the browser
  // slot and the file download/upload are Lane 3 responsibilities. All
  // storage access is try/catch-wrapped: private mode / quota denial degrades
  // to a .json-only save (disclosed), never a crash.

  const SAVE_SLOT_KEY = 'coasterforge:save:v1';
  const SAVE_SAVED_AT_KEY = 'coasterforge:save:v1:savedAt';

  /** Read the browser save slot; null when absent or storage is denied.
   * Never throws. */
  function readBrowserSaveSlot(): { json: string; savedAt: number } | null {
    try {
      const json = window.localStorage.getItem(SAVE_SLOT_KEY);
      if (json === null) return null;
      const rawSavedAt = window.localStorage.getItem(SAVE_SAVED_AT_KEY);
      const savedAt = rawSavedAt !== null ? Number(rawSavedAt) : Number.NaN;
      return { json, savedAt };
    } catch {
      return null;
    }
  }

  /** Metadata for the load dialog (browser-slot row + saved-at label). */
  function readBrowserSaveMeta(): SaveLoadDialogMeta {
    const slot = readBrowserSaveSlot();
    return {
      hasBrowserSave: slot !== null,
      savedAtLabel:
        slot !== null && Number.isFinite(slot.savedAt) && slot.savedAt > 0
          ? formatSavedAtLabel(slot.savedAt)
          : null,
    };
  }

  function formatSavedAtLabel(savedAt: number): string {
    const deltaSeconds = Math.max(
      0,
      Math.round((Date.now() - savedAt) / 1000),
    );
    if (deltaSeconds < 60) return 'Saved just now';
    const minutes = Math.round(deltaSeconds / 60);
    if (minutes < 60) return `Saved ${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `Saved ${hours} h ago`;
    return `Saved ${new Date(savedAt).toLocaleDateString()}`;
  }

  /** Save: serialize → browser slot (best effort) + .json download. */
  function handleSaveRequested(): void {
    const result = saveLoad.serialize();
    if (!result.ok || result.json === null) {
      hud.announce(
        result.message !== ''
          ? `Save failed: ${result.message}`
          : 'Save failed — the park could not be serialized.',
      );
      return;
    }
    let browserSaved = false;
    try {
      window.localStorage.setItem(SAVE_SLOT_KEY, result.json);
      window.localStorage.setItem(SAVE_SAVED_AT_KEY, String(Date.now()));
      browserSaved = true;
    } catch {
      // Quota exceeded or storage denied (private mode): the .json download
      // below still gives the player a durable copy — disclose that.
      browserSaved = false;
    }
    let fileDownloaded = false;
    try {
      const blob = new Blob([result.json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `coasterforge-${scenario.scenarioId}.save.json`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      fileDownloaded = true;
    } catch {
      fileDownloaded = false;
    }
    if (browserSaved && fileDownloaded) {
      hud.announce(
        'Park saved — browser slot updated and a .json copy downloaded.',
      );
    } else if (browserSaved) {
      hud.announce(
        'Park saved to the browser slot — the .json download was unavailable.',
      );
    } else if (fileDownloaded) {
      hud.announce(
        'Park saved as .json — browser storage is unavailable (private mode ' +
          'or quota), so the browser slot was not updated.',
      );
    } else {
      hud.announce(
        'Save failed — neither browser storage nor file download is available.',
      );
    }
  }

  /** Load from JSON text (browser slot or uploaded file); atomic via the
   * manager — invalid input never mutates live state. */
  function loadParkFromJson(json: string, sourceLabel: string): void {
    const result = saveLoad.loadJson(json);
    if (!result.ok || result.save === null) {
      hud.announce(
        `Could not load the ${sourceLabel}` +
          (result.message !== '' ? `: ${result.message}` : '.'),
      );
      return;
    }
    afterParkLoaded();
  }

  /** Post-load UI sync: theme repaint, stale transient selection clearing
   * (only on success), announcement-tracker resync (no phantom transitions
   * or test trains) and outcome-overlay suppression for restored terminals. */
  function afterParkLoaded(): void {
    // Multi-coaster: the save restored the fleet's units (new builders,
    // physics, operations), so rebind staff and point the active refs at the
    // restored active unit before resetting UI state or seeding the engine.
    resyncFleetRuntime();
    // M8 T8.1: the save was hydrated into the live managers — re-seed the
    // engine's detection baselines BEFORE the next frame so no historical
    // placement/sale/open/breakdown/win events replay.
    engine.reset();
    // QA-01: the deck level is not part of the save contract — re-derive it
    // from the loaded park's entrance elevation (never a stale value from
    // the previous park).
    syncPathDeckToEntrance();
    scene.setThemePalette(scenario.themePalette);
    clearActiveCoasterInteractionState();
    // UX-3: the previous park's guided-build state never leaks in.
    resetBuildFlowState();
    selection.coasterActive = false;
    hoverPreview = null;
    coasterIssue = null;
    // M9 T9.3: the loaded park has no blueprint ghost state — reset to the
    // pieces tab (only on success — a failed load mutates nothing).
    resetBlueprintState();
    // applySave already restored the coaster into physics (parked idle);
    // mirror the binding id so the next placement does not re-dispatch a
    // test train or re-announce the circuit.
    boundCoasterId = builder.getCoaster()?.id ?? null;
    lastRidePhase = operations.phase;
    lastTrainState = physics.train !== null ? physics.train.state : null;
    lastAnnouncedBreakdownEventId = staff.lastBreakdownEventId;
    // A terminal status restored by a save is never re-shown as an outcome.
    lastScenarioStatus = scenario.status;
    hud.announce(
      `Park loaded — ${scenario.definition.name}, $${economy.cash} on hand.`,
    );
  }

  /** Scenario start from the selector modal (destructive: resets the park —
   * the modal discloses this and focuses Cancel). */
  function startScenarioFromUi(id: ScenarioId): void {
    if (!scenario.startScenario(id)) {
      hud.announce(
        'That scenario could not be started — its terrain failed validation.',
      );
      return;
    }
    afterScenarioReset();
    hud.announce(
      `${scenario.definition.name} started — the park has been reset to its ` +
        'starting state.',
    );
  }

  /** Shared post-reset UI sync (scenario start / retry). */
  function afterScenarioReset(): void {
    // Multi-coaster: startScenario resets the whole fleet to one empty draft;
    // rebind staff and refresh the active references before UI resync.
    resyncFleetRuntime();
    // M8 T8.1: the scenario rebuilt the park — re-seed the engine's
    // detection baselines BEFORE the next frame/tick (clears any stale
    // queued events; nothing historical replays).
    engine.reset();
    // QA-01: the rebuilt terrain may sit at a different level — re-seed the
    // Path deck from this scenario's entrance elevation.
    syncPathDeckToEntrance();
    scene.setThemePalette(scenario.themePalette);
    // The park was rebuilt: clear stale transient selections (only here, on
    // success — a failed start mutates nothing and keeps the player's state).
    clearActiveCoasterInteractionState();
    // UX-3: the park was rebuilt — drop any guided-build cursor/staging/notes.
    resetBuildFlowState();
    selection.coasterActive = false;
    hoverPreview = null;
    coasterIssue = null;
    // M9 T9.3: the rebuilt park has no blueprint ghost state — reset to the
    // pieces tab (only on success — a failed start mutates nothing).
    resetBlueprintState();
    // startScenario cleared the builder and released the coaster.
    boundCoasterId = null;
    lastRidePhase = operations.phase;
    lastTrainState = physics.train !== null ? physics.train.state : null;
    lastAnnouncedBreakdownEventId = staff.lastBreakdownEventId;
    lastScenarioStatus = scenario.status;
  }

  /** M7 T7.3: locked-unlock refusal — announce + open the R&D drawer so the
   * funding/focus controls are reachable from every action path, not just
   * the HUD toggle. */
  function announceLockedUnlock(nameLabel: string): void {
    setResearchPanelOpen(true);
    hud.announce(
      `${nameLabel} is locked behind R&D — the research panel is open: set ` +
        'funding and a focus category to research and unlock it.',
    );
  }

  /** True for the four research-gated track specials (M5 pieces). */
  function isTrackSpecialPiece(kind: TrackPieceKind): kind is TrackSpecialType {
    return (TRACK_SPECIAL_TYPES as readonly string[]).includes(kind);
  }

  /** Short state label for the builder's active-coaster switcher. */
  function coasterUnitStatus(unit: CoasterFleetUnit): string {
    if (!unit.builder.isClosed()) {
      return unit.builder.getNodes().length > 0 ? 'Building' : 'Empty';
    }
    const rideId = unit.builder.getCoaster()?.id ?? null;
    if (rideId !== null) {
      const breakdown = staff.getBreakdownStatus('coaster', rideId);
      if (breakdown !== null) {
        return breakdown.state === 'repairing' ? 'Repairing' : 'Broken';
      }
    }
    if (unit.operations.phase === 'open') return 'Open';
    if (unit.operations.phase === 'stalled') return 'Stalled';
    if (unit.operations.entranceExit === null) return 'Booths needed';
    return unit.operations.openedRideId === rideId ? 'Closed' : 'Ready to open';
  }

  /** Point the legacy single-coaster references at the fleet's active unit. */
  function syncActiveCoasterRefs(): void {
    const unit = fleet.getActiveUnit();
    blockedRideability = null;
    builder = unit.builder;
    physics = unit.physics;
    operations = unit.operations;
    boundCoasterId = builder.getCoaster()?.id ?? null;
    lastRidePhase = operations.phase;
    lastTrainState = physics.train !== null ? physics.train.state : null;
  }

  /** Drop transient build/booth state that belonged to the previous unit. */
  function clearActiveCoasterInteractionState(): void {
    hoverPreview = null;
    coasterIssue = null;
    blueprintAnchor = null;
    blueprintPreview = null;
    boothPathDetour = null;
    stallPathTarget = null;
    if (booth.active) exitBoothMode();
    selection.selectedFlatRideId = null;
    selection.selectedGuestId = null;
  }

  /** Rebind staff after the fleet gains/replaces units, then sync active refs. */
  function resyncFleetRuntime(): void {
    staff.bindCoasterRides(fleet.getUnits().map((unit) => unit.operations));
    syncActiveCoasterRefs();
  }

  /** Switch the builder/inspector to an existing coaster unit. */
  function selectCoasterUnit(unitId: number, revealInspector = false): boolean {
    if (!fleet.selectUnit(unitId)) return false;
    clearActiveCoasterInteractionState();
    resetBlueprintState();
    syncActiveCoasterRefs();
    // Match the builder tab to the newly active circuit: open chains resume
    // the Track pieces palette (with the next-square hint); empty or closed
    // circuits open the Blueprint catalog.
    selection.builderTab =
      builder.getNodes().length === 0 || builder.isClosed() ? 'blueprints' : 'pieces';
    if (revealInspector) inspector.reveal();
    announceAfterHud(`Switched to ${fleet.getActiveUnit().label}.`);
    return true;
  }

  /** Start/select a fresh empty draft without clearing the other coasters. */
  function startNewCoasterDraft(): CoasterFleetUnit {
    const beforeId = fleet.getActiveUnitId();
    const unit = fleet.newDraft();
    if (unit.unitId !== beforeId) {
      resyncFleetRuntime();
      clearActiveCoasterInteractionState();
      announceAfterHud(
        `Started ${unit.label} — ${fleet.getUnits().length - 1} existing ` +
          `${fleet.getUnits().length - 1 === 1 ? 'coaster stays' : 'coasters stay'} in the park.`,
      );
    } else {
      syncActiveCoasterRefs();
    }
    return unit;
  }

  // --- Coaster chain ↔ physics binding ---------------------------------------
  // Locked T3.1 wiring: after each successful placement, compare
  // `builder.getCoaster()`; when a new non-null coaster appears (new `id`),
  // call `physics.setCoaster(coaster)` — with the default autoDispatch the
  // free M3 test train starts immediately. Undo/clear null the circuit, so
  // the loaded circuit and train are released with `physics.setCoaster(null)`.
  let boundCoasterId: number | null = null;

  function syncCoasterToPhysics(): void {
    const coaster = builder.getCoaster();
    if (coaster !== null) {
      if (coaster.id !== boundCoasterId) {
        boundCoasterId = coaster.id;
        physics.setCoaster(coaster);
        const r = coaster.ratings;
        hud.announce(
          `Circuit closed — ${coaster.nodes.length} pieces, ${coaster.length.toFixed(1)} metres. ` +
            `Excitement ${r.excitement.toFixed(1)}, intensity ${r.intensity.toFixed(1)}, ` +
            `nausea ${r.nausea.toFixed(1)}. Test train dispatched.`,
        );
      }
    } else if (boundCoasterId !== null) {
      boundCoasterId = null;
      physics.setCoaster(null);
    }
  }

  /**
   * T4.3 safe track removal: before any builder mutation, release the ride —
   * `close()` (guests released safely, train parked) and
   * `clearEntranceExit()` (booth tiles freed) — so undo/clear never strands
   * a guest or orphans a booth tile. The close is announced exactly once by
   * the phase-transition detector below (no duplicate announcements here).
   */
  function releaseRideBeforeTrackRemoval(): void {
    boothPathDetour = null;
    if (booth.active) exitBoothMode();
    if (operations.phase !== 'closed') {
      operations.close();
    }
    if (operations.rideId !== null && operations.entranceExit !== null) {
      operations.clearEntranceExit();
    }
  }

  function handleUndo(): void {
    releaseRideBeforeTrackRemoval();
    fleet.beforePlacement();
    const removed = builder.undo();
    if (removed === null) {
      hud.announce('Nothing to undo.');
      return;
    }
    fleet.afterPlacement();
    coasterIssue = null;
    hoverPreview = null;
    syncCoasterToPhysics();
    hud.announce(
      `Removed ${describePieceLabel(removed.type)} at ${removed.x}, ${removed.z}.`,
    );
  }

  function handleClear(): void {
    if (builder.getNodes().length === 0) {
      hud.announce('No track to clear.');
      return;
    }
    fleet.clearActive();
    coasterIssue = null;
    hoverPreview = null;
    blueprintAnchor = null;
    blueprintPreview = null;
    boothPathDetour = null;
    stallPathTarget = null;
    if (booth.active) exitBoothMode();
    // clearActive keeps the same unit refs as an empty reusable draft.
    syncActiveCoasterRefs();
    hud.announce('Coaster cleared — the other coasters are unchanged.');
  }

  // --- Tool dispatch: affordability → placement → charge ----------------------
  // WorldMap/ParkMap never move money: every branch checks
  // `economy.canAfford(cost)` first and charges only after the map method
  // reports success, per the shared contract in src/core/types.ts. M3 track
  // placement and test runs are free (no economy calls).

  function selectTerrainBrush(size: TerrainBrushSize): void {
    selection.terrainBrushSize = size;
    if (selection.coasterActive || booth.active ||
        (selection.toolMode !== 'raise' && selection.toolMode !== 'lower')) {
      selectTool(selection.toolMode === 'lower' ? 'lower' : 'raise');
    }
    announceAfterHud(
      `${selection.toolMode === 'lower' ? 'Lower' : 'Raise'} terrain with the ${size}×${size} brush — $${TERRAIN_EDIT_COST} per edit.`,
    );
  }

  let terrainBrushCheck: { key: string; reason: TerrainBrushBlock | null } | null = null;

  function terrainBlockText(reason: TerrainBrushBlock): string {
    if (reason === 'occupied') return 'Too close to a path or object. Move the brush or use a smaller size.';
    if (reason === 'height-limit') return 'Part of the brush is already at the height limit. Try a different spot or size.';
    return 'Choose a square inside the park.';
  }

  function terrainCoachText(): HudCoasterState['terrainCoach'] {
    const mode = selection.toolMode;
    if ((mode !== 'raise' && mode !== 'lower') || selection.coasterActive || booth.active || isRidePovActive()) return null;
    const size = selection.terrainBrushSize;
    const name = mode === 'raise' ? 'Raise' : 'Lower';
    if (!economy.canAfford(TERRAIN_EDIT_COST)) {
      return { text: `${name} ${size}×${size} — not enough cash ($${TERRAIN_EDIT_COST} per edit).`, blocked: true };
    }
    if (hoverTile !== null) {
      const { x, z } = hoverTile;
      const key = `${x},${z}:${size}:${mode}:${world.revision}`;
      if (terrainBrushCheck?.key !== key) {
        terrainBrushCheck = { key, reason: world.getTerrainBrushBlock(x, z, size, mode) };
      }
      if (terrainBrushCheck.reason !== null) {
        return { text: `${name} ${size}×${size} blocked — ${terrainBlockText(terrainBrushCheck.reason)}`, blocked: true };
      }
    }
    return { text: `${name} ${size}×${size} — click the highlighted ground to change it for $${TERRAIN_EDIT_COST}.`, blocked: false };
  }

  function dispatchTerrainTool(
    x: number,
    z: number,
    mode: 'raise' | 'lower',
  ): void {
    if (!economy.canAfford(TERRAIN_EDIT_COST)) {
      hud.announce('Not enough cash for a terrain edit.');
      return;
    }
    // M10 T10.3: ATOMIC brush — the whole 1×1/2×2/3×3 footprint rises or
    // lowers in one committed edit for the flat TERRAIN_EDIT_COST (any
    // size). Falls back to the legacy single-tile tool when the M10 brush
    // API is absent (graceful degradation).
    const brush = elevatedPathApi();
    const changed =
      brush !== null
        ? brush.applyTerrainBrush(x, z, selection.terrainBrushSize, mode)
        : world.applyTool(x, z, mode);
    if (!changed) {
      const reason = world.getTerrainBrushBlock(x, z, selection.terrainBrushSize, mode);
      announceAfterHud(reason === null ? 'Terrain edit refused there.' : terrainBlockText(reason));
      return;
    }
    if (
      economy.spend(
        TERRAIN_EDIT_COST,
        'terrain-edit',
        mode === 'raise' ? 'Raise terrain' : 'Lower terrain',
      )
    ) {
      const size =
        brush !== null ? ` ${selection.terrainBrushSize}×${selection.terrainBrushSize}` : '';
      hud.announce(
        `${mode === 'raise' ? 'Raised' : 'Lowered'}${size} brush at ${x}, ${z} for $${TERRAIN_EDIT_COST}.`,
      );
    }
  }

  /**
   * QA-02 (docs/PLAYTHROUGH_QA.md): occupant-specific refusal copy for
   * occupied tiles — the builder names WHAT is in the way instead of one
   * generic sentence. Pure announcement text; never changes build semantics.
   */
  function describePathOccupiedBlock(occupancy: OccupancyType): string {
    switch (occupancy) {
      case 'path':
        return 'There is already a footpath there — pick an empty tile next to it.';
      case 'entrance':
        return 'The park entrance tile is reserved — build paths on the empty tiles around it.';
      case 'track':
        return 'Coaster track runs over that tile — paths cannot cross it. Pick an empty tile.';
      case 'stall':
        return 'A stall is on that tile — paths need an empty tile. Remove the stall or pick another spot.';
      case 'ride-entrance':
      case 'ride-exit':
        return 'A ride booth is on that tile — paths need an empty tile. Pick another spot.';
      case 'flat-ride':
        return 'A flat ride footprint covers that tile — pick an empty tile beside it.';
      case 'scenery':
        return 'Scenery is on that tile — remove it first or pick an empty tile.';
      // 'exit' (legacy occupancy) and 'empty' (unreachable — the caller only
      // invokes this for occupied tiles) share the neutral fallback.
      case 'exit':
      case 'empty':
        return 'That tile is occupied — paths need an empty tile. Pick another spot.';
    }
  }

  /**
   * QA-02: a concrete, approachable refusal reason for a path placement.
   * Mirrors the canonical `canPlacePathAt` legality rules using the SAME
   * read-only core queries (tile occupancy/surface/corners,
   * `getGroundPathElevation`, the locked clearance constants) so the message
   * can never disagree with the verdict — but the verdict itself still
   * comes from `canPlacePathAt` (no build-semantics change: costs and
   * charge-on-success are untouched).
   *
   * Priority (per QA-02): an occupied tile is named FIRST even when the
   * selected deck level is also invalid; then water (paths only cross it as
   * high bridges); then below-ground decks — which names the ground level to
   * try, tying back to QA-01's entrance-derived deck; then missing terrain
   * clearance. Returns null when no specific reason could be derived — the
   * caller then keeps its generic fallback.
   *
   * `elevation === null` selects the legacy flat-placement diagnosis (the
   * M2 fallback used when the M10 deck API is absent): there only occupancy
   * and water can refuse a placement.
   */
  function describePathPlacementBlock(
    x: number,
    z: number,
    elevation: number | null,
  ): string | null {
    if (!world.isInBounds(x, z)) {
      return 'That spot is outside the park — pick a tile inside the boundary.';
    }
    const tile = world.getTile(x, z);
    if (tile === null) return null;
    // Occupied tiles take priority over every elevation reason (QA-02).
    if (tile.occupancy !== 'empty') {
      return describePathOccupiedBlock(tile.occupancy);
    }
    if (elevation === null) {
      // Legacy flat placement: water is the only remaining refusal.
      return tile.surface === 'water'
        ? 'Paths cannot be built on water — pick dry ground.'
        : null;
    }
    const ground = world.getGroundPathElevation(x, z);
    if (ground === null) return null;
    const maxCorner = Math.max(
      tile.corners[0],
      tile.corners[1],
      tile.corners[2],
      tile.corners[3],
    );
    if (tile.surface === 'water') {
      // Water tiles only accept decks above the water line AND above the
      // terrain clearance — the exact minimum bridge level is the max of
      // both (shoreline corners can push it above the water line). Below
      // it every deck refuses, so this is the actionable fix for every
      // water refusal that reaches this branch.
      const bridgeLevel = Math.max(
        maxCorner + PATH_TERRAIN_CLEARANCE_LEVELS,
        WATER_LEVEL + PATH_WATER_CLEARANCE_LEVELS,
      );
      if (elevation < bridgeLevel) {
        return (
          `That tile is water — footpaths only cross it as bridges. Raise the deck to at least L${bridgeLevel}, or pick dry ground.`
        );
      }
      return null;
    }
    if (elevation < ground) {
      return (
        `The path deck at L${elevation} is below the ground level L${ground} there — ` +
        'paths cannot be built underground. Raise the deck to at least L' +
        `${ground} (Page Up or the dock +), or pick a flatter spot.`
      );
    }
    const required = maxCorner + PATH_TERRAIN_CLEARANCE_LEVELS;
    if (elevation < required) {
      return (
        `Not enough clearance — a deck at L${elevation} needs at least L${required} ` +
        'above the ground there. Raise the deck further, or lower the terrain first.'
      );
    }
    return null;
  }

  const PATH_GAP_HINT = 'This path isn’t connected to the park gate yet. Fill the gap with tiles that touch side to side.';

  function pathReachesGate(x: number, z: number): boolean {
    return connectedPathTiles().has(z * world.width + x);
  }

  function freePathToolActive(): boolean {
    return selection.toolMode === 'path' && !selection.coasterActive &&
      !booth.active && boothPathDetour === null && flatPathDetour === null;
  }

  function pathCoachText(): string | null {
    if (!freePathToolActive()) return null;
    if (disconnectedPath !== null && !pathReachesGate(disconnectedPath.x, disconnectedPath.z)) return PATH_GAP_HINT;
    return markedStarterPath() !== null
      ? 'Start at the marked square beside the park gate. Click one square at a time.'
      : 'Extend a path from the park gate. Click squares that touch side to side, not corner to corner.';
  }

  function announceBuiltPath(x: number, z: number, message: string): void {
    if (freePathToolActive() && !pathReachesGate(x, z)) {
      disconnectedPath = { x, z };
      hud.announce(`${message} ${PATH_GAP_HINT}`);
    } else {
      hud.announce(message);
    }
  }

  function dispatchPathTool(x: number, z: number): void {
    // M10 T10.3: explicit-elevation path placement — the deck target level
    // (PageUp/PageDown or the dock −/+) decides WHERE the node sits; the
    // charge is the locked whole-dollar `getPathBuildCost` (base + $10 per
    // level above the tile's ground path elevation). Falls back to the
    // legacy flat placement when the M10 API is absent.
    const brush = elevatedPathApi();
    if (brush === null) {
      const legacyCost = BUILD_TOOL_COSTS.path;
      if (!park.canPlacePath(x, z)) {
        // QA-02: name the concrete blocker when the legacy API can derive
        // one; keep the generic sentence as the fallback.
        hud.announce(
          describePathPlacementBlock(x, z, null) ??
            'Paths go on empty, dry ground only.',
        );
        return;
      }
      if (!economy.canAfford(legacyCost)) {
        hud.announce(`Not enough cash — a footpath tile costs $${legacyCost}.`);
        return;
      }
      if (!park.placePath(x, z)) {
        hud.announce('Could not build a footpath there.');
        return;
      }
      if (economy.spend(legacyCost, 'build', 'Build footpath')) {
        announceBuiltPath(x, z, `Footpath built at ${x}, ${z} for $${legacyCost}.`);
      }
      return;
    }
    const elevation = clampPathElevation(selection.pathElevation);
    const cost = brush.getPathBuildCost(x, z, elevation);
    if (!brush.canPlacePathAt(x, z, elevation) || cost <= 0) {
      // QA-02: announce the concrete blocker — occupied tile first, then
      // water, below-ground decks (with the ground level to try), or missing
      // clearance. The verdict itself is unchanged; only the wording is
      // enriched, and no cash moves on a refusal.
      hud.announce(
        describePathPlacementBlock(x, z, elevation) ??
          'Paths go on empty, dry ground only — try another deck level or spot.',
      );
      return;
    }
    if (!economy.canAfford(cost)) {
      hud.announce(
        `Not enough cash — a path deck at level ${elevation} costs $${cost}.`,
      );
      return;
    }
    if (!brush.placePathAt(x, z, elevation)) {
      hud.announce('Could not build a footpath there.');
      return;
    }
    if (economy.spend(cost, 'build', 'Build footpath')) {
      announceBuiltPath(x, z, `Footpath deck L${elevation} built at ${x}, ${z} for $${cost}.`);
    }
  }

  function dispatchStallTool(x: number, z: number, type: StallType): void {
    const cost = BUILD_TOOL_COSTS[type];
    const rotation = selection.buildRotation;
    const reject = (text: string): void => {
      stallFeedback = { kind: 'blocked', text };
      announceAfterHud(text);
    };
    const { reason } = checkStallPlacement(world, x, z, type, rotation);
    stallPathTarget = wantsPath(reason) ? { type, anchor: { x, z }, rotation } : null;
    if (reason !== null) {
      reject(stallBlockText(reason));
      return;
    }
    if (!economy.canAfford(cost)) {
      reject(`Not enough cash — a stall costs $${cost}.`);
      return;
    }
    const stall = park.placeStall(x, z, type, rotation);
    if (!stall) {
      reject('Could not place the stall there.');
      return;
    }
    if (economy.spend(cost, 'build', `Build ${STALL_LABELS[type]} stall`)) {
      buildFlow.touchCandidate = null;
      const text = `${STALL_LABELS[type]} stall built at ${x}, ${z} facing ${FACING_NAMES[rotation]} for $${cost}.`;
      stallFeedback = { kind: 'success', text };
      announceAfterHud(text);
    }
  }

  /** Current invalid-placement reason surfaced in the HUD guidance row. */
  let coasterIssue: TrackPlacementError | null = null;

  // --- M5: flat rides + scenery dispatch (T5.3) ---------------------------------
  // Same economy rule as every other tool: `canAfford` BEFORE the placement,
  // charge exactly the contract cost only after the manager/map reports
  // success. FlatRideManager places the 2×2 footprint + booths atomically;
  // WorldMap.placeScenery places one decorative tile.

  /**
   * M8 T8.3: focus the camera on the coaster ride via the T8.2 focusRide
   * transition. With tile arguments (Inspect clicks) the focus only fires
   * when the clicked tile is part of the coaster (track / booth occupancy);
   * without arguments (e.g. returning from the flat-ride card) it focuses
   * whatever ride is loaded. Pure camera transition — never mutates the park.
   */
  function focusRideOnCoaster(tileX?: number, tileZ?: number): void {
    if (ridePovCamera === null) return;
    if (tileX !== undefined && tileZ !== undefined) {
      const occupancy = world.getTile(tileX, tileZ)?.occupancy;
      if (
        occupancy !== 'track' &&
        occupancy !== 'ride-entrance' &&
        occupancy !== 'ride-exit'
      ) {
        return;
      }
    }
    const target = coasterFocusTarget();
    if (target === null) return;
    ridePovCamera.focusRide(target);
  }

  /** World-space focus target for the loaded coaster (booth, else first node). */
  function coasterFocusTarget(): WorldPoint | null {
    const pair = operations.entranceExit;
    if (pair !== null) {
      return world.tileToWorld(pair.entrance.pos.x, pair.entrance.pos.z);
    }
    const nodes = builder.getNodes();
    if (nodes.length > 0) {
      return world.tileToWorld(nodes[0].x, nodes[0].z);
    }
    return null;
  }

  /** Inspect tool: pick a flat ride by tile and open its inspector card. */
  function dispatchInspectAt(x: number, z: number): void {
    // M10 T10.3: tile-based inspect clears any guest card (the guest-pick
    // path in the pointerup handler returns before reaching here).
    selection.selectedGuestId = null;
    const ride = flatRides.getFlatRideAt(x, z);
    if (ride === null) {
      // Multi-coaster: an Inspect click on any coaster's track or booth tile
      // selects that coaster unit so its inspector and controls are active.
      const unit = fleet.findUnitByTile(x, z);
      if (unit !== null) {
        if (unit.unitId !== fleet.getActiveUnitId()) {
          selectCoasterUnit(unit.unitId, true);
        } else {
          selection.selectedGuestId = null;
          selection.selectedFlatRideId = null;
          inspector.reveal();
          announceAfterHud(`Inspecting ${unit.label}.`);
        }
        // M8 T8.3: focus the camera on the selected coaster ride.
        focusRideOnCoaster(x, z);
        return;
      }
      // M8 T8.3: with no flat ride there, an Inspect click on the coaster
      // (track or booth tile) focuses the camera on the ride instead —
      // focusRide is a pure camera transition, the park is never mutated.
      focusRideOnCoaster(x, z);
      // Nothing selected there — clear any stale selection so the card
      // returns to the coaster view. Inspect never mutates the park.
      selection.selectedFlatRideId = null;
      return;
    }
    inspectFlatRide(ride.id);
  }

  function inspectFlatRide(id: number): void {
    const ride = flatRides.getFlatRide(id);
    if (ride === null) return;
    selection.selectedGuestId = null;
    // A direct click is an explicit request to inspect, even if the player
    // previously collapsed the card or is selecting the same ride again.
    inspector.reveal();
    if (selection.selectedFlatRideId === ride.id) return;
    selection.selectedFlatRideId = ride.id;
    // M8 T8.3: smooth camera focus on the selected flat ride (2×2 centre).
    if (ridePovCamera !== null) {
      ridePovCamera.focusRide(
        world.cornerToWorld(ride.pos.x + 1, ride.pos.z + 1),
      );
    }
    hud.announce(
      `${FLAT_RIDE_LABELS[ride.type]} #${ride.id} selected — set its ticket price in the inspector.`,
    );
  }

  function dispatchFlatRideAt(x: number, z: number, type: FlatRideType): void {
    // M7 T7.3: research-gated flat rides route the player to the R&D drawer
    // (funding + focus category) instead of silently refusing.
    if (!research.isFlatRideUnlocked(type)) {
      announceLockedUnlock(`A ${FLAT_RIDE_LABELS[type]}`);
      return;
    }
    const cost = FLAT_RIDE_BUILD_COSTS[type];
    const rotation = selection.buildRotation;
    // UX-3: ONE diagnostic source (the same check as the renderer ghost and
    // the guidance line) — a rejected click leaves the tool active, records
    // the specific reason persistently (until the next attempt, a validity
    // change or cancellation) and never charges.
    const check = checkFlatRidePlacement(world, x, z, type, rotation);
    if (check.reason !== null) {
      const text = describePlacementBlock(check.reason, 'flat-ride');
      recordFlatBlockNote(type, x, z, rotation, check);
      announceAfterHud(
        `A ${FLAT_RIDE_LABELS[type]} was not placed — ${text.message} ${text.action}`,
      );
      return;
    }
    if (!economy.canAfford(cost)) {
      buildFlow.blockedNote =
        `Not enough cash — a ${FLAT_RIDE_LABELS[type]} costs $${cost}. ` +
        'Guests pay in as the park runs; try again once the cash is there.';
      buildFlow.blockedKey = null;
      announceAfterHud(
        `Not enough cash — a ${FLAT_RIDE_LABELS[type]} costs $${cost}.`,
      );
      return;
    }
    const ride = flatRides.placeFlatRide(x, z, type, rotation);
    if (ride === null) {
      // The check passed but placement still refused (defensive):
      // no money moved, nothing to roll back.
      announceAfterHud(
        `Could not place the ${FLAT_RIDE_LABELS[type]} there — try another spot.`,
      );
      return;
    }
    if (
      economy.spend(cost, 'build', `Build ${FLAT_RIDE_LABELS[type]}`)
    ) {
      // UX-3: visible success confirmation — the blocked record never
      // survives a successful placement and the touch staging is consumed.
      buildFlow.blockedNote = null;
      buildFlow.blockedKey = null;
      buildFlow.touchCandidate = null;
      buildFlow.successNote =
        `${FLAT_RIDE_LABELS[type]} built at ${x}, ${z} facing ` +
        `${FACING_NAMES[rotation]} for $${cost}.`;
      buildFlow.successExpiresAt = performance.now() + FLAT_SUCCESS_NOTE_MS;
      announceAfterHud(
        `${FLAT_RIDE_LABELS[type]} built at ${x}, ${z} facing ` +
          `${FACING_NAMES[rotation]} for $${cost}. ` +
          'Inspect it to set the ticket price.',
      );
    }
  }

  function dispatchSceneryAt(x: number, z: number, type: SceneryType): void {
    const cost = SCENERY_BUILD_COSTS[type];
    if (!economy.canAfford(cost)) {
      hud.announce(
        `Not enough cash — ${SCENERY_LABELS[type]} costs $${cost}.`,
      );
      return;
    }
    const placed = park.placeScenery(x, z, type, selection.buildRotation);
    if (placed === null) {
      hud.announce(
        'Scenery needs an empty decorative tile — try another spot.',
      );
      return;
    }
    if (economy.spend(cost, 'build', `Place ${SCENERY_LABELS[type]}`)) {
      hud.announce(
        `${SCENERY_LABELS[type]} placed at ${x}, ${z} for $${cost}.`,
      );
    }
  }

  /** Entry heading for the candidate piece: chain exit heading once open. */
  function candidateHeading(): BuildRotation {
    const hint = builder.getNextPlacement();
    return hint !== null ? hint.heading : selection.buildRotation;
  }

  /**
   * M9 T9.3: atomic blueprint placement at the clicked anchor tile. The
   * catalog validates first (existing track / occupied / water / clearance /
   * research / funds — exact locked order), stamps every node into the
   * builder, closes the circuit and charges the exact cost ONCE on success;
   * any failure mutates nothing and announces the exact cause (with the
   * catalog cost for `insufficient-funds`).
   */
  function dispatchBlueprintAt(x: number, z: number): void {
    if (selection.activeBlueprintId === null) {
      announceAfterHud('Pick a blueprint in the Blueprints tab first.');
      return;
    }
    const anchor: GridPos = { x, z };
    fleet.beforePlacement();
    const result = blueprints.place(
      selection.activeBlueprintId,
      anchor,
      selection.blueprintRotation,
      blueprintPlacementContext(),
    );
    if (!result.ok) {
      announceAfterHud(
        result.error !== null
          ? describeBlueprintPlacementError(result.error, result.preview.cost)
          : 'The blueprint could not be placed there.',
      );
      return;
    }
    fleet.afterPlacement();
    // Success: every node stamped, circuit closed, exact cost debited once.
    // Sync the physics train the same way manual closure does.
    coasterIssue = null;
    blueprintAnchor = null;
    blueprintPreview = null;
    syncCoasterToPhysics();
    const def = blueprints.getBlueprint(selection.activeBlueprintId);
    hud.announce(
      `${def !== null ? def.name : 'Blueprint'} built at ${x}, ${z} facing ` +
        `${FACING_NAMES[selection.blueprintRotation]} — $${result.chargedCost.toLocaleString('en-US')} charged.`,
    );
  }

  function dispatchCoasterAt(x: number, z: number): void {
    // M9 T9.3: blueprint ghost mode places whole circuits atomically — the
    // catalog is the single source of validation/causes, so this branch runs
    // before the piece-mode guards below.
    if (isBlueprintMode()) {
      dispatchBlueprintAt(x, z);
      return;
    }
    if (builder.isClosed()) {
      coasterIssue = 'already-closed';
      hud.announce(describePlacementError('already-closed'));
      return;
    }
    // M7 T7.3: the four track specials (bank L/R, brakes, loop) are
    // research-gated — a locked pick routes to the R&D drawer.
    const piece = selection.coasterPiece;
    if (
      isTrackSpecialPiece(piece) &&
      !research.isTrackSpecialUnlocked(piece)
    ) {
      announceLockedUnlock(`The ${PIECE_LABELS[piece]} piece`);
      return;
    }
    const heading = candidateHeading();
    const type = selection.coasterPiece;
    const preview = builder.previewRideablePiece(x, z, type, heading);
    if (!preview.valid && preview.rideabilityIssue !== null) {
      const issue = preview.rideabilityIssue;
      blockedRideability = { builder, revision: builder.revision, issue };
      hoverPreview = preview;
      coasterIssue = null;
      announceAfterHud(describeRideabilityIssue(issue, true));
      return;
    }
    const previousWarning = preview.valid ? builder.getRideabilityWarning() : null;
    fleet.beforePlacement();
    const node = builder.placeRideablePiece(x, z, type, heading);
    if (node === null) {
      const error = builder.getPlacementError(x, z, type, heading);
      hoverPreview = null;
      coasterIssue = error;
      announceAfterHud(
        error !== null
          ? describePlacementError(error)
          : 'Could not place that track piece there.',
      );
      return;
    }
    fleet.afterPlacement();
    coasterIssue = null;
    hoverPreview = null;
    blockedRideability = null;
    const warning = builder.getRideabilityWarning();
    const newWarning = warning !== null && (warning.kind !== previousWarning?.kind ||
      warning.tile.x !== previousWarning.tile.x || warning.tile.z !== previousWarning.tile.z);
    const placedMessage = `${PIECE_LABELS[type]} placed at ${node.x}, ${node.z} facing ${FACING_NAMES[heading]}.`;
    if (newWarning) announceAfterHud(`${placedMessage} ${describeRideabilityIssue(warning, false)}`);
    else hud.announce(placedMessage);
    syncCoasterToPhysics();
  }

  /** Exact closure feedback wins over the unfinished-chain advisory. */
  function currentRideabilityFeedback(): HudCoasterState['rideabilityFeedback'] {
    if (!selection.coasterActive || isBlueprintMode() || builder.isClosed() || isRidePovActive()) return null;
    if (hoverPreview?.closesCircuit) return null;
    if (hoverPreview && !hoverPreview.valid && hoverPreview.rideabilityIssue !== null) {
      return { issue: hoverPreview.rideabilityIssue, blocking: true };
    }
    if (blockedRideability?.builder === builder && blockedRideability.revision === builder.revision) {
      return { issue: blockedRideability.issue, blocking: true };
    }
    const issue = builder.getRideabilityWarning();
    return issue === null ? null : { issue, blocking: false };
  }

  /** A legal manual-piece preview on the marked square, not just a tile hit. */
  function isMarkedTrackTileReady(): boolean {
    if (!selection.coasterActive || isBlueprintMode() || !hoverPreview?.valid) return false;
    const hint = builder.getNextPlacement();
    const node = hoverPreview.node;
    const piece = selection.coasterPiece;
    return hint !== null && node !== null && node.x === hint.x && node.z === hint.z &&
      node.type === piece && (!isTrackSpecialPiece(piece) || research.isTrackSpecialUnlocked(piece));
  }

  /** Update the manual-piece ghost independently of the last rejected click. */
  function updateHoverPreview(clientX: number, clientY: number): void {
    if (!selection.coasterActive || builder.isClosed()) {
      hoverPreview = null;
      blueprintAnchor = null;
      blueprintPreview = null;
      return;
    }
    const tile = scene.pickTile(clientX, clientY);
    if (tile === null) {
      hoverPreview = null;
      blueprintAnchor = null;
      blueprintPreview = null;
      return;
    }
    // M9 T9.3: blueprint ghost mode — cache the hover anchor and preview the
    // selected blueprint there (stateless; the single-piece ghost stays null).
    if (isBlueprintMode()) {
      blueprintAnchor = { x: tile.x, z: tile.z };
      hoverPreview = null;
      refreshBlueprintPreview();
      return;
    }
    const preview = builder.previewRideablePiece(
      tile.x,
      tile.z,
      selection.coasterPiece,
      candidateHeading(),
    );
    // Hover elsewhere is not a failed placement. Avoid drawing a competing
    // ghost there; keep the marked square and any rejected-click feedback.
    hoverPreview = preview.error === 'not-next-tile' ? null : preview;
    if (preview.valid) coasterIssue = null;
  }

  function dispatchToolAt(x: number, z: number): void {
    // M8 T8.3: while Ride POV is active the follow camera owns the view —
    // map clicks must NEVER edit the world (no booth staging, track, terrain,
    // stalls, scenery or inspect picks). One polite notice per POV session.
    if (ridePovCamera !== null && ridePovCamera.povActive) {
      if (!povToolNoticeShown) {
        povToolNoticeShown = true;
        announceAfterHud(
          'Ride POV is active — press Esc or the inspector toggle to exit before building.',
        );
      }
      return;
    }
    if (booth.active) {
      dispatchBoothAt(x, z);
      return;
    }
    if (selection.coasterActive) {
      dispatchCoasterAt(x, z);
      return;
    }
    const tool = selection.toolMode;
    if (tool === 'inspect') {
      // Inspect never mutates the park — it picks flat rides by tile so the
      // inspector can show/price them (T5.3).
      dispatchInspectAt(x, z);
      return;
    }
    if (tool === 'raise' || tool === 'lower') {
      dispatchTerrainTool(x, z, tool);
      return;
    }
    if (tool === 'path') {
      dispatchPathTool(x, z);
      return;
    }
    if (tool === 'burger' || tool === 'drinks' || tool === 'restroom') {
      dispatchStallTool(x, z, tool);
      return;
    }
    if (
      tool === 'ferris_wheel' ||
      tool === 'swing_carousel' ||
      tool === 'drop_tower'
    ) {
      dispatchFlatRideAt(x, z, tool);
      return;
    }
    dispatchSceneryAt(x, z, tool); // tree_pine | tree_oak | fountain | bench | lamp
  }

  // --- Keyboard: WASD pan (held), Q/E camera rotate, R build rotate, --------
  // --- Ctrl/Cmd+Z undo track, Esc leave coaster builder ----------------------
  const heldPanKeys = new Set<string>();
  const PAN_KEY_CODES = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD']);
  /** M10 T10.3: speed to restore when Space un-pauses (default 1×). */
  let speedBeforePause: SimSpeed = 1;

  window.addEventListener('keydown', (event) => {
    // M7 T7.3: while a native dialog is open the app is paused and every app
    // shortcut is suppressed — the dialog owns the keyboard (its own Escape
    // cancel closes it); held pan keys never drift the camera behind it.
    if (anyModalOpen()) {
      heldPanKeys.clear();
      return;
    }
    // M10 T10.3: app shortcuts never fire while the user is typing in a form
    // control (ticket price, volume slider, contenteditable, …) — the control
    // owns the keyboard there, exactly like the modal guard above.
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (
      target !== null &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      heldPanKeys.clear();
      return;
    }
    if (event.code === 'KeyQ') {
      if (!event.repeat) camera.rotate(-1);
      return;
    }
    if (event.code === 'KeyE') {
      if (!event.repeat) camera.rotate(1);
      return;
    }
    if (event.code === 'KeyR') {
      if (!event.repeat) {
        // R rotates the booth being placed while booth placement is active,
        // rotates the blueprint ghost while the Blueprints tab is active,
        // otherwise it cycles the track build rotation.
        if (booth.active) rotateBoothStep();
        else if (isBlueprintMode()) cycleBlueprintRotation();
        else cycleBuildRotation();
      }
      return;
    }
    // --- UX-3: guided-build keyboard flow ------------------------------------
    // Arrow keys move the map cursor while a flat-ride tool or booth
    // placement owns the map pointer; Enter confirms the cursor tile. Every
    // other key keeps its existing meaning (WASD pan, Q/E rotate, …).
    if (ARROW_KEY_CODES.has(event.code)) {
      if (moveBuildCursor(event.code)) event.preventDefault();
      return;
    }
    if (event.code === 'Enter' || event.code === 'NumpadEnter') {
      // Enter on a focused button belongs to that button (native activation)
      // — the global confirm only runs outside controls.
      if (target !== null && target.tagName === 'BUTTON') return;
      if (confirmBuildCursor()) event.preventDefault();
      return;
    }
    // --- M10 T10.3: Space pause/resume + 1/2/3 brush + PgUp/PgDn deck -------
    if (event.code === 'Space' && !event.repeat) {
      // Space/Enter on a focused button belongs to that button (native
      // activation) — the global pause shortcut only runs outside controls.
      if (target !== null && target.tagName === 'BUTTON') return;
      event.preventDefault();
      // The HUD's change-cached speed announcement covers the transition
      // ("Simulation paused" / "Simulation speed N times") — no duplicate
      // live-region write here.
      if (selection.simSpeed === 0) {
        selection.simSpeed = speedBeforePause;
      } else {
        speedBeforePause = selection.simSpeed;
        selection.simSpeed = 0;
      }
      return;
    }
    {
      // 1/2/3 (top row or numpad) select the terrain brush footprint — the
      // dock's Brush group is the visible twin. Pressing a digit while
      // another non-builder tool is active switches to Raise so the brush
      // controls are immediately live; the builder and booth mode keep the
      // digits for their own palettes.
      const digitBrush: TerrainBrushSize | null =
        event.code === 'Digit1' || event.code === 'Numpad1'
          ? 1
          : event.code === 'Digit2' || event.code === 'Numpad2'
            ? 2
            : event.code === 'Digit3' || event.code === 'Numpad3'
              ? 3
              : null;
      if (digitBrush !== null && !event.repeat) {
        if (selection.coasterActive || booth.active) return;
        selectTerrainBrush(digitBrush);
        return;
      }
      // PageUp/PageDown raise/lower the Path tool's deck target (the dock's
      // −/+ group is the visible twin); the tool switches to Path first so
      // the change is visible immediately.
      if (event.code === 'PageUp' || event.code === 'PageDown') {
        if (event.repeat) return;
        event.preventDefault();
        adjustPathElevation(event.code === 'PageUp' ? 1 : -1);
        return;
      }
    }
    if (
      event.code === 'KeyZ' &&
      (event.ctrlKey || event.metaKey) &&
      !event.repeat
    ) {
      // T4.3: undo is gated to coaster mode — Ctrl/Cmd+Z never fires while
      // the inspector or another tool is active without the track builder.
      if (!selection.coasterActive) return;
      event.preventDefault();
      handleUndo();
      return;
    }
    if (event.code === 'Escape') {
      // M8 T8.3: Esc exits Ride POV before anything else — the follow camera
      // owns the view and map editing is suppressed while it is active.
      if (ridePovCamera !== null && ridePovCamera.povActive) {
        exitRidePov();
        announceAfterHud('Ride POV off — back to the diorama view.');
        return;
      }
      if (booth.active) {
        exitBoothMode();
        buildFlow.cursor = null;
        announceAfterHud('Booth placement cancelled.');
        return;
      }
      // UX-3: Esc first cancels the guided build flow (map cursor, touch
      // staging, persistent blocked note, miss feedback) before the selection
      // chain — same semantics as the panel's Cancel button.
      if (
        buildFlow.cursor !== null ||
        buildFlow.touchCandidate !== null ||
        buildFlow.blockedNote !== null ||
        buildFlow.missNote !== null
      ) {
        buildFlow.cursor = null;
        buildFlow.touchCandidate = null;
        buildFlow.blockedNote = null;
        buildFlow.blockedKey = null;
        buildFlow.missNote = null;
        announceAfterHud('Build preview cleared.');
        return;
      }
      if (selection.selectedGuestId !== null) {
        // M10 T10.3: Esc closes the Guest Inspector card before anything else.
        selection.selectedGuestId = null;
        announceAfterHud('Guest selection cleared.');
        return;
      }
      if (selection.coasterActive) {
        selection.coasterActive = false;
        hoverPreview = null;
        coasterIssue = null;
        // M9 T9.3: Esc leaves the builder → back to the pieces tab.
        resetBlueprintState();
        return;
      }
      if (selection.staffPanelOpen) {
        // M6 T6.3: Esc closes the staff drawer before clearing selections.
        // (Esc pressed INSIDE the drawer is handled by the panel itself with
        // stopPropagation, so it never reaches this chain.)
        setStaffPanelOpen(false);
        return;
      }
      if (selection.selectedFlatRideId !== null) {
        // Esc also clears the flat-ride selection (card → coaster view).
        selection.selectedFlatRideId = null;
        announceAfterHud('Flat-ride selection cleared.');
      }
      return;
    }
    if (PAN_KEY_CODES.has(event.code)) {
      heldPanKeys.add(event.code);
    }
  });
  window.addEventListener('keyup', (event) => {
    heldPanKeys.delete(event.code);
  });
  window.addEventListener('blur', () => heldPanKeys.clear());

  // --- M8 T8.3: lazy audio unlock + HUD audio control sync ---------------------
  // The AudioContext is created/resumed ONLY inside real user gestures
  // (autoplay policy — nothing is constructed at startup). Every gesture
  // retries, so a browser-suspended context resumes on the next interaction.
  const unlockAudioOnGesture = (): void => sound.unlock();
  window.addEventListener(
    'pointerdown',
    unlockAudioOnGesture,
    { capture: true, passive: true },
  );
  window.addEventListener('keydown', unlockAudioOnGesture, { capture: true });

  /** Mirror the SoundEngine state into the HUD mute/volume controls. */
  function syncAudioControls(): void {
    hud.setAudioControls({
      supported: sound.isSupported,
      muted: sound.isMuted,
      volume: sound.masterVolume,
    });
  }
  syncAudioControls();

  // --- Pointer: right-drag pan, left-tap tile picking, hover previews ---------
  let panning = false;
  let lastDragX = 0;
  let lastDragY = 0;
  let tapCandidate = false;
  let tapStartX = 0;
  let tapStartY = 0;

  // --- M10 T10.3: touch pinch zoom (standard Pointer Events) ------------------
  // Two active TOUCH pointers = pinch gesture: the camera dollies with the
  // finger separation (positive delta = fingers spreading = dolly out, the
  // camera's ctrl+wheel convention) and taps/edits are suppressed for the
  // whole gesture — a two-finger press never stages a build click. Mouse and
  // pen pointers keep the existing tap-slop behaviour untouched.
  const activeTouchPointers = new Map<number, { x: number; y: number }>();
  let pinchActive = false;
  let pinchLastDistance = 0;
  /** Touch-pixel separation → camera dolly scale (matches ctrl+wheel feel). */
  const PINCH_TOUCH_SCALE = 0.35;

  function touchPointerDistance(): number {
    const points = [...activeTouchPointers.values()];
    if (points.length < 2) return 0;
    return Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
  }

  canvas.addEventListener('contextmenu', (event) => event.preventDefault());

  canvas.addEventListener('pointerdown', (event) => {
    // M10 T10.3: a second touch pointer starts a pinch — cancel any pending
    // tap so two-finger gestures never build or inspect.
    if (event.pointerType === 'touch') {
      activeTouchPointers.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
      });
      if (activeTouchPointers.size === 2) {
        pinchActive = true;
        pinchLastDistance = touchPointerDistance();
        tapCandidate = false;
      }
    }
    if (event.button === 2) {
      panning = true;
      lastDragX = event.clientX;
      lastDragY = event.clientY;
      canvas.setPointerCapture(event.pointerId);
    } else if (event.button === 0) {
      tapCandidate = true;
      tapStartX = event.clientX;
      tapStartY = event.clientY;
    }
  });

  canvas.addEventListener('pointermove', (event) => {
    if (panning) {
      const dx = event.clientX - lastDragX;
      const dy = event.clientY - lastDragY;
      lastDragX = event.clientX;
      lastDragY = event.clientY;
      // Grab semantics: negate the pointer delta on BOTH axes so the diorama
      // sticks to the cursor (drag right → world moves right, drag down → world
      // moves down). Pairs with the camera rig's camera-facing pan basis
      // (worker2's vDown fix); positive pan must mean "target toward viewer".
      camera.pan(-dx * DRAG_PAN_UNITS_PER_PIXEL, -dy * DRAG_PAN_UNITS_PER_PIXEL);
      return;
    }
    // M10 T10.3: touch pinch — dolly with the finger separation; no hover
    // ghost or brush anchor updates while pinching.
    if (
      event.pointerType === 'touch' &&
      activeTouchPointers.has(event.pointerId)
    ) {
      activeTouchPointers.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
      });
      if (pinchActive && activeTouchPointers.size >= 2) {
        const distance = touchPointerDistance();
        if (pinchLastDistance > 0 && distance > 0) {
          // Negative delta for spreading fingers — the camera's ctrl+wheel
          // convention (browsers report negative deltaY on pinch-out), so
          // spreading zooms IN and pinching together zooms OUT.
          camera.zoom(
            (pinchLastDistance - distance) * PINCH_TOUCH_SCALE,
            0,
            true,
          );
        }
        pinchLastDistance = distance;
        return;
      }
    }
    // Shared hover anchor for terrain, paths, stalls, and scenery.
    if (
      selection.toolMode === 'raise' ||
      selection.toolMode === 'lower' ||
      selection.toolMode === 'path' ||
      isSceneryTool(selection.toolMode) ||
      stallFlowActive()
    ) {
      hoverTile = scene.pickTile(event.clientX, event.clientY);
    }
    // UX-3: flat-ride hover candidate — mouse/pen hover previews the ghost
    // and the guidance line; touch never hovers (the tap stages the
    // candidate on pointerup so it previews before charging).
    if (
      isFlatRideToolValue(selection.toolMode) &&
      !booth.active &&
      !selection.coasterActive &&
      !isRidePovActive()
    ) {
      flatHover =
        event.pointerType === 'touch'
          ? null
          : scene.pickTile(event.clientX, event.clientY);
      return;
    }
    // Booth placement hover: guidance-row validity for the staged tile pair;
    // otherwise the coaster hover ghost (no-ops when the builder is inactive
    // or the circuit is already closed).
    // M8 T8.3: while Ride POV is active the follow camera owns the view —
    // no build hover guidance (map clicks are suppressed in dispatchToolAt).
    if (isRidePovActive()) {
      hoverPreview = null;
      blueprintAnchor = null;
      blueprintPreview = null;
      return;
    }
    if (booth.active) {
      updateBoothHover(event.clientX, event.clientY);
      return;
    }
    updateHoverPreview(event.clientX, event.clientY);
  });

  canvas.addEventListener('pointerleave', () => {
    hoverPreview = null;
    // M10 T10.3: the brush cursor anchor follows the pointer — clear it.
    hoverTile = null;
    // M9 T9.3: the blueprint ghost follows the pointer — clear its cached
    // anchor/preview so it disappears when the pointer leaves the diorama.
    blueprintAnchor = null;
    blueprintPreview = null;
    // UX-3: the flat-ride hover candidate and booth hover tile follow the
    // pointer — both vanish when it leaves the diorama.
    flatHover = null;
    if (booth.active) {
      booth.hoverValid = false;
      booth.hoverBlocked = null;
      booth.hoverTile = null;
    }
  });

  const endPan = (event: PointerEvent) => {
    // M10 T10.3: forget released touch pointers; ending the pinch below two
    // fingers re-enables taps for the remaining pointer.
    if (event.pointerType === 'touch') {
      activeTouchPointers.delete(event.pointerId);
      if (activeTouchPointers.size < 2) pinchActive = false;
    }
    if (event.button === 2 && panning) {
      panning = false;
      if (canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
    }
  };
  canvas.addEventListener('pointerup', endPan);
  canvas.addEventListener('pointercancel', (event) => {
    panning = false;
    tapCandidate = false;
    if (event.pointerType === 'touch') {
      activeTouchPointers.delete(event.pointerId);
      if (activeTouchPointers.size < 2) pinchActive = false;
    }
    endPan(event);
  });

  canvas.addEventListener('pointerup', (event) => {
    if (event.button !== 0 || !tapCandidate) return;
    // M10 T10.3: a two-finger pinch never resolves as a tap.
    if (pinchActive || activeTouchPointers.size >= 2) return;
    tapCandidate = false;
    const movedPx = Math.hypot(
      event.clientX - tapStartX,
      event.clientY - tapStartY,
    );
    if (movedPx > TAP_SLOP_PX) return; // drag, not a tap

    // M10 T10.3: in Inspect mode a tap first picks an individual guest
    // (visible instances only — structural probe); guest picks take
    // priority over tile picks and open the Guest Inspector card.
    if (selection.toolMode === 'inspect') {
      const guestId = pickGuestAt(event.clientX, event.clientY);
      if (guestId !== null) {
        selectGuest(guestId);
        return;
      }
      if (!booth.active && !selection.coasterActive && !isRidePovActive()) {
        const rideId = scene.pickFlatRide(event.clientX, event.clientY);
        if (rideId !== null) {
          inspectFlatRide(rideId);
          return;
        }
      }
    }
    const tile = scene.pickTile(event.clientX, event.clientY);
    if (!tile) {
      if (selection.coasterActive && !isBlueprintMode() && !builder.isClosed()) {
        hoverPreview = null;
        coasterIssue = builder.getNextPlacement() === null ? 'out-of-bounds' : 'not-next-tile';
        announceAfterHud(describePlacementError(coasterIssue));
        return;
      }
      if (stallFlowActive()) {
        stallFeedback = { kind: 'blocked', text: MISS_TAP_NOTE };
        announceAfterHud(MISS_TAP_NOTE);
        return;
      }
      // UX-3: build flows never fail silently — a tap that misses the
      // diorama says so visibly (persistent guidance note) AND in the live
      // region; the tool stays active (inspect taps stay quiet by design).
      if (booth.active || isFlatRideToolValue(selection.toolMode)) {
        buildFlow.missNote = MISS_TAP_NOTE;
        buildFlow.blockedNote = null;
        buildFlow.blockedKey = null;
        buildFlow.boothBlockedNote = null;
        buildFlow.boothBlockedKey = null;
        announceAfterHud(MISS_TAP_NOTE);
      }
      return; // clicked off the diorama
    }
    // A resolved tap supersedes any earlier miss feedback.
    if (booth.active || isFlatRideToolValue(selection.toolMode)) {
      buildFlow.missNote = null;
    }
    // UX-3 touch flow: a tap previews before charging — stage the candidate
    // (ghost + guidance line + Build button) and let Build confirm. Mouse and
    // pen taps place directly.
    if (
      event.pointerType === 'touch' &&
      isFlatRideToolValue(selection.toolMode) &&
      !booth.active &&
      !selection.coasterActive &&
      !isRidePovActive()
    ) {
      stageFlatRideCandidate(tile.x, tile.z);
      return;
    }
    dispatchToolAt(tile.x, tile.z);
  });

  // --- Wheel: zoom -------------------------------------------------------------
  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      // M10 T10.3: forward the RAW wheel values — the camera normalizes
      // deltaMode (Firefox line / page wheels → pixel equivalents) and
      // trackpad ctrl+wheel pinch gestures (event.ctrlKey → pinch
      // semantics). The single-argument M1–M9 call path stays compatible.
      camera.zoom(event.deltaY, event.deltaMode, event.ctrlKey);
    },
    { passive: false },
  );

  // --- Fixed-step simulation clock + render loop -------------------------------
  // M10 T10.3: telemetry is a PURE deterministic export of the coaster (same
  // coaster → identical samples, locked contract), so it is recomputed only
  // when the coaster object identity changes (placement / undo / clear /
  // load) — never per frame. Degrades to an empty graph if the T10.1 export
  // is unusable for any reason.
  let telemetryCache: {
    coaster: Coaster | null;
    samples: readonly TrackTelemetrySample[];
  } = { coaster: null, samples: [] };

  function telemetryFor(
    current: Coaster | null,
  ): readonly TrackTelemetrySample[] {
    if (current === null) {
      if (telemetryCache.coaster !== null) {
        telemetryCache = { coaster: null, samples: [] };
      }
      return telemetryCache.samples;
    }
    if (telemetryCache.coaster !== current) {
      let samples: readonly TrackTelemetrySample[] = [];
      if (typeof sampleTrackTelemetry === 'function') {
        try {
          samples = sampleTrackTelemetry(current);
        } catch {
          samples = [];
        }
      }
      telemetryCache = { coaster: current, samples };
    }
    return telemetryCache.samples;
  }

  let lastFrameTime = performance.now();
  let simAccumulator = 0;
  let lastTrainState: TrainState | null = null;
  let lastRidePhase: RidePhase | null = null;

  function applyHeldPanKeys(dt: number): void {
    if (heldPanKeys.size === 0) return;
    let horizontal = 0;
    let vertical = 0;
    if (heldPanKeys.has('KeyA')) horizontal -= 1;
    if (heldPanKeys.has('KeyD')) horizontal += 1;
    if (heldPanKeys.has('KeyW')) vertical -= 1;
    if (heldPanKeys.has('KeyS')) vertical += 1;
    if (horizontal !== 0 || vertical !== 0) {
      camera.pan(horizontal * KEY_PAN_SPEED * dt, vertical * KEY_PAN_SPEED * dt);
    }
  }

  /**
   * Discrete ride-phase announcements (never per-frame): exactly one
   * announcement per transition — including the single close announcement
   * (explicit closes and the identity-change auto-close) and the automatic
   * stalled-recovery return to 'open'.
   */
  function announceRideTransitions(): void {
    const phase = operations.phase;
    if (phase === lastRidePhase) return;
    if (lastRidePhase !== null) {
      if (lastRidePhase === 'stalled' && phase === 'open') {
        hud.announce('Train recovered — the ride is open again.');
      } else if (phase === 'open') {
        hud.announce('Ride open — guests are invited, queued and boarded automatically.');
      } else if (phase === 'closed') {
        hud.announce('Ride closed — waiting guests released and the train parked at the station.');
      } else if (phase === 'stalled') {
        hud.announce('Train stalled — riders released; automatic recovery under way.');
      }
    }
    lastRidePhase = phase;
  }

  /** Discrete test-train lifecycle announcements (never per-frame). */
  function announceTrainTransitions(): void {
    const state = physics.train !== null ? physics.train.state : null;
    if (state === lastTrainState) return;
    if (lastTrainState === 'running' && state === 'completed') {
      hud.announce('Test train completed the circuit.');
    } else if (lastTrainState === 'running' && state === 'stalled') {
      hud.announce('Test train stalled — the circuit needs more energy.');
    }
    lastTrainState = state;
  }

  /** Id of the last announced breakdown event (0 = nothing announced yet). */
  let lastAnnouncedBreakdownEventId = 0;

  /** Human-readable ride name for announcements (coaster / flat ride). */
  function rideDisplayName(rideKind: RideKind, rideId: number): string {
    if (rideKind === 'coaster') return `Coaster #${rideId}`;
    const flat = flatRides.getFlatRide(rideId);
    return flat !== null
      ? `${FLAT_RIDE_LABELS[flat.type]} #${rideId}`
      : `Flat ride #${rideId}`;
  }

  /**
   * M6 T6.3 discrete breakdown announcements (never per-frame): each new
   * `BreakdownEvent` since the last announcement is spoken once, in order,
   * through the shared polite live region. `repair_started` is skipped (the
   * inspector banner shows repair progress live — avoids chatter); multiple
   * events in one frame are combined into a single announcement so the live
   * region is written at most once per frame. The phase-transition announcer
   * above already covers the coaster's open/close side effects of a
   * breakdown/repair (guests released, train parked, safe resume).
   */
  function announceBreakdownEvents(): void {
    const lastId = staff.lastBreakdownEventId;
    if (lastId === lastAnnouncedBreakdownEventId) return;
    const fresh = staff
      .getBreakdownEvents()
      .filter((event) => event.id > lastAnnouncedBreakdownEventId);
    lastAnnouncedBreakdownEventId = lastId;
    if (fresh.length === 0) return;
    const clauses: string[] = [];
    for (const event of fresh) {
      const name = rideDisplayName(event.rideKind, event.rideId);
      switch (event.type) {
        case 'breakdown':
          clauses.push(
            `${name} broken down — ` +
              (event.kind !== null
                ? BREAKDOWN_KIND_LABELS[event.kind]
                : 'a fault') +
              '.',
          );
          break;
        case 'mechanic_dispatched':
          clauses.push(
            event.mechanicId !== null
              ? `Mechanic #${event.mechanicId} dispatched to the ${name}.`
              : `A mechanic was dispatched to the ${name}.`,
          );
          break;
        case 'repair_completed':
          clauses.push(
            event.rideKind === 'coaster'
              ? `${name} repaired.`
              : `${name} repaired — queues and cycles resume.`,
          );
          break;
        case 'auto_recovered':
          clauses.push(
            `${name} auto-recovered after the failsafe — no mechanic was needed.`,
          );
          break;
        case 'repair_started':
          // Skipped on purpose: the inspector banner carries live repair
          // progress; announcing every start would be live-region chatter.
          break;
      }
    }
    if (clauses.length > 0) hud.announce(clauses.join(' '));
  }

  function frame(now: number): void {
    const frameDt = Math.min((now - lastFrameTime) / 1000, MAX_FRAME_DT);
    lastFrameTime = now;

    applyHeldPanKeys(frameDt);

    // Simulation time advances only in fixed steps, scaled by sim speed; the
    // guest simulation AND the coaster physics each tick once per fixed step
    // with the constant PHYSICS_DT (0.016 s) per the locked M3 contract.
    // M7 T7.3: an open native dialog pauses the whole simulation (no fixed
    // steps run until it closes).
    if (selection.simSpeed > 0 && !anyModalOpen()) {
      simAccumulator += frameDt * selection.simSpeed;
      while (simAccumulator >= FIXED_STEP) {
        simAccumulator -= FIXED_STEP;
        // M8 T8.1/T8.3 (locked contract): the SimulationEngine is the SOLE
        // fixed-step dispatcher — ONE engine.tick() replaces the seven direct
        // manager tick calls AND the manual `selection.elapsedSeconds +=
        // FIXED_STEP` (the bound parkClock is advanced inside engine step 1).
        // The engine runs the exact locked M5/M6/M7 order (guests →
        // flatRides → operations → staff → physics → research → scenario) and
        // collects committed-change audio events after the clock update and
        // after the manager chain. The accumulator / pause / dialog guard
        // around this block is unchanged.
        engine.tick(PHYSICS_DT);
      }
    }
    // M8 T8.3: consume the engine's audio queue EXACTLY ONCE per rendered
    // frame — even while paused or with a dialog open (drainAudioEvents()
    // runs collect() first, so placements/opens/breakdowns made while paused
    // are still captured). Muted audio still drains (events are consumed and
    // discarded), so unmuting never replays stale sounds. The same array is
    // published as this frame's diagnostic ParkState.audioEvents snapshot.
    const frameAudioEvents = engine.drainAudioEvents();
    sound.handleEvents(frameAudioEvents);
    const coaster = builder.getCoaster();
    const train = physics.train;
    const coasterNodeCount = builder.getNodes().length;
    // M8 T8.3: speed-modulated wind rush — the lead car's live speed drives
    // the procedural wind voice; silent whenever the simulation is not
    // actually running (paused, dialog open, no train, or not moving).
    let windIntensity = 0;
    if (
      selection.simSpeed > 0 &&
      !anyModalOpen() &&
      train !== null &&
      train.state === 'running'
    ) {
      windIntensity = Math.min(1, train.speed / WIND_FULL_SPEED);
    }
    sound.setWindIntensity(windIntensity);
    // M9 T9.3: keep the blueprint ghost truthful while hovering — cash and
    // research unlocks can flip affordability between pointer moves, and the
    // preview is stateless/pure (no core mutation). Skipped when blueprint
    // mode is off, nothing is selected, or there is no hover anchor.
    if (
      isBlueprintMode() &&
      selection.activeBlueprintId !== null &&
      blueprintAnchor !== null
    ) {
      refreshBlueprintPreview();
    }
    const hudState: HudCoasterState = {
      pathCoach: pathCoachText(),
      terrainCoach: terrainCoachText(),
      cash: economy.cash,
      guests: guests.guestCount,
      simSpeed: selection.simSpeed,
      elapsedSeconds: selection.elapsedSeconds,
      toolMode: selection.toolMode,
      buildRotation: selection.buildRotation,
      coaster: {
        active: selection.coasterActive,
        pieceType: selection.coasterPiece,
        heading: selection.buildRotation,
      },
      coasterNodeCount,
      coasterFleet: fleet.getUnits().map((unit) => ({
        unitId: unit.unitId,
        label: unit.label,
        status: coasterUnitStatus(unit),
        active: unit.unitId === fleet.getActiveUnitId(),
      })),
      coasterClosed: builder.isClosed(),
      coasterRatings: coaster !== null ? coaster.ratings : null,
      trainState: train !== null ? train.state : null,
      trainSpeed: train !== null ? train.speed : 0,
      placementHint: builder.getNextPlacement(),
      placementReady: isMarkedTrackTileReady(),
      rideabilityFeedback: currentRideabilityFeedback(),
      placementError: selection.coasterActive && !builder.isClosed()
        ? coasterIssue ?? hoverPreview?.error ?? null
        : null,
      rideOpen: operations.phase !== 'closed',
      // M6 T6.3: rating badge is plain visible text (change-cached by the
      // HUD, never a live region); the drawer disclosure state drives the
      // top-bar toggle's aria-expanded + one discrete announcement.
      parkRating: staff.parkRating,
      staffPanelOpen: selection.staffPanelOpen,
      // M7 T7.3: research drawer disclosure state (toggle aria-expanded +
      // one discrete announcement per transition).
      researchPanelOpen: selection.researchPanelOpen,
      // M9 T9.3: builder tab + blueprint ghost-mode state (tab toggles,
      // catalog pressed states, guidance row and cost/ratings chips).
      builderTab: selection.builderTab,
      activeBlueprintId: isBlueprintMode()
        ? selection.activeBlueprintId
        : null,
      blueprintRotation: selection.blueprintRotation,
      blueprintStatus: buildBlueprintStatus(),
      // M8 T8.3: this frame's drained audio events (diagnostic snapshot of
      // the engine's authoritative queue; the HUD renders nothing from it).
      audioEvents: frameAudioEvents,
      // M10 T10.3: brush / deck / admission-fee HUD state — the dock's Brush
      // and Elevate Path groups and the Finances tooltip read these.
      terrainBrushSize: selection.terrainBrushSize,
      pathLiftLevels: selection.pathElevation,
      parkEntryFee: economy.parkEntryFee,
    };
    hud.update(hudState);
    // M9 T9.3: feed the Finances & Marketing dialog a fresh manager snapshot
    // while it is open (change-cached inside the modal — safe every frame;
    // the dialog mutates nothing and the managers keep single authority).
    if (financeModal.isOpen()) {
      financeModal.update({
        cash: economy.cash,
        entryFee: economy.parkEntryFee,
        loan: economy.getLoanState(),
        history: economy.getFinancialHistory(),
        currentMonth: economy.getCurrentMonthReport(),
        campaign: marketing.activeCampaign,
        canBorrowLoan: (amount) => economy.canBorrowLoan(amount),
        canRepayLoan: (amount) => economy.canRepayLoan(amount),
        canLaunchCampaign: (type) => marketing.canLaunchCampaign(type),
      });
    }
    // M7 T7.3: scenario objective pill (change-cached; hidden for
    // definition-less views — the manager always has a definition, so the
    // pill shows the active scenario name + goals + deadline clock).
    hud.updateScenario(scenario);
    // Discrete announcements land AFTER hud.update() so HudOverlay's own
    // side-effect announcements (tool/speed/builder transitions) cannot
    // clobber user-facing ones in the shared polite live region; the deferred
    // booth-workflow announcement flushes last.
    announceTrainTransitions();
    announceRideTransitions();
    announceBreakdownEvents();
    // M7 T7.3: one win/defeat overlay + announcement per status transition.
    announceScenarioOutcome();
    if (pendingAnnouncement !== null) {
      hud.announce(pendingAnnouncement);
      pendingAnnouncement = null;
    }
    // Floating inspector: read-only snapshot with change-cached DOM writes;
    // no live-region writes from here (announcements stay discrete, above).
    // T5.3: the snapshot also carries the selected flat ride (or null) plus
    // its aggregate stats; a stale id self-heals to the coaster card.
    if (
      selection.selectedFlatRideId !== null &&
      flatRides.getFlatRide(selection.selectedFlatRideId) === null
    ) {
      selection.selectedFlatRideId = null;
    }
    const selectedFlatRide =
      selection.selectedFlatRideId === null
        ? null
        : flatRides.getFlatRide(selection.selectedFlatRideId);
    inspector.update({
      view: operations,
      canOpen: operations.canOpen(),
      nodeCount: coasterNodeCount,
      booth,
      flatRide: selectedFlatRide,
      // The locked contract exposes flat-ride totals as one park-wide
      // aggregate (`flatRides.stats`); there are no per-ride counters.
      flatRideStats: flatRides.stats,
      // M6 T6.3: truthful breakdown banner for the ride currently displayed
      // (selected flat ride first, otherwise the loaded coaster); the banner
      // text also needs the employed-mechanic count for honest guidance.
      breakdown:
        selectedFlatRide !== null
          ? staff.getBreakdownStatus('flat', selectedFlatRide.id)
          : operations.rideId !== null
            ? staff.getBreakdownStatus('coaster', operations.rideId)
            : null,
      mechanicsEmployed: staff
        .getStaff()
        .filter((member) => member.type === 'mechanic').length,
      // M8 T8.3: POV camera state — the toggle mirrors the camera's live
      // povActive and stays hidden while the camera lacks the T8.2 API.
      povActive: isRidePovActive(),
      povSupported: ridePovCamera !== null,
      // M10 T10.3: deterministic speed/elevation telemetry (pure export of
      // the loaded coaster — cached by coaster identity, never per frame)
      // plus the live lead-car distance for the graph's train marker.
      telemetry: telemetryFor(coaster),
      trainDistance: train !== null ? train.distance : null,
    });
    // M10 T10.3: Guest Inspector — live snapshot of the selected guest;
    // self-heals when the guest exits the park (snapshot → null closes the
    // card once). Change-cached inside the card; never a live region.
    let selectedGuest: GuestSnapshot | null = null;
    if (selection.selectedGuestId !== null) {
      selectedGuest = guestSnapshotOf(selection.selectedGuestId);
      if (selectedGuest === null) {
        selection.selectedGuestId = null;
      }
    }
    guestInspector.update({ guest: selectedGuest });

    // Highlight only the object shown by the visible inspector. A guest card
    // takes priority over the ride card; previews and ride POV use no marker.
    const inspecting = selection.toolMode === 'inspect' && !selection.coasterActive &&
      !booth.active && !isRidePovActive();
    if (!inspecting) {
      inspectorTarget = null;
    } else if (selectedGuest !== null) {
      if (inspectorTarget?.kind !== 'guest' || inspectorTarget.guestId !== selectedGuest.id) {
        inspectorTarget = { kind: 'guest', guestId: selectedGuest.id };
      }
    } else if (!inspector.visible) {
      inspectorTarget = null;
    } else if (selectedFlatRide !== null) {
      if (inspectorTarget?.kind !== 'flat' || inspectorTarget.footprint !== selectedFlatRide.footprint) {
        inspectorTarget = { kind: 'flat', footprint: selectedFlatRide.footprint };
      }
    } else if (coasterNodeCount > 0) {
      const nodes = coaster?.nodes ?? builder.getNodes();
      const pair = operations.entranceExit;
      if (inspectorTarget?.kind !== 'coaster' || inspectorTarget.nodes !== nodes ||
        inspectorTarget.boothTiles?.[0] !== pair?.entrance.pos || inspectorTarget.boothTiles?.[1] !== pair?.exit.pos) {
        inspectorTarget = { kind: 'coaster', nodes, boothTiles: pair ? [pair.entrance.pos, pair.exit.pos] : undefined };
      }
    } else {
      inspectorTarget = null;
    }
    scene.setInspectorSelection(inspectorTarget);
    // M6 T6.3: staff drawer reads the live ParkManagementView (no-op while
    // hidden; change-cached DOM writes while open).
    staffPanel.update(staff);
    // M7 T7.3: research drawer reads the live ResearchView (no-op while
    // hidden; change-cached DOM writes while open).
    researchPanel.update(research);
    // UX-3: guidance panel + placement preview ghost (both change-cached;
    // the preview and the panel read the same PlacementCheck the commit path
    // uses, so what you see is exactly what you get).
    updateBuildGuidance();
    updatePlacementPreview();
    scene.update(frameDt);

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

bootstrap();