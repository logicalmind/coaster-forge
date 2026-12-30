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
 *   • `SceneManager` (src/render)             — WebGL diorama + camera + coaster
 *     + flat-ride/scenery/staff views (Lane 2)
 *   • `HudOverlay` + `RideInspector` + `StaffPanel` (src/ui) — frosted-glass
 *     HUD (rating badge + staff toggle), floating ride card (breakdown
 *     banner) and the Staff & Guest Thoughts drawer (Lane 3)
 *
 * Responsibilities owned here:
 *   • fixed-step simulation clock (sim time advances in PHYSICS_DT = 0.016 s
 *     steps scaled by the selected speed; `GuestManager.tick`,
 *     `FlatRideManager.tick`, `CoasterOperations.tick`, `StaffManager.tick`
 *     AND `CoasterPhysics.tick` each run once per fixed step — guests →
 *     flatRides → operations → staff → physics (the locked M6 order) — with
 *     that constant; rendering uses the real frame delta);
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
 */

import { WorldMap } from './core/grid/WorldMap';
import { EconomyManager } from './core/economy/EconomyManager';
import { GuestManager } from './core/guests/GuestManager';
import { CoasterBuilder } from './core/coaster/CoasterBuilder';
import { CoasterOperations } from './core/coaster/CoasterOperations';
import { CoasterPhysics } from './core/coaster/CoasterPhysics';
import { FlatRideManager } from './core/rides/FlatRideManager';
import { StaffManager } from './core/staff/StaffManager';
import { SceneManager } from './render/SceneManager';
import {
  BUILD_ROTATIONS,
  BUILD_TOOL_COSTS,
  FLAT_RIDE_BUILD_COSTS,
  PHYSICS_DT,
  SCENERY_BUILD_COSTS,
  STAFF_MAX_COUNT,
  STAFF_WAGES,
  TERRAIN_EDIT_COST,
} from './core/types';
import type {
  BuildRotation,
  CoasterView,
  ExpansionBuildToolMode,
  FlatRideType,
  GridPos,
  ParkExpansionMap,
  RideKind,
  RidePhase,
  SceneryType,
  SimSpeed,
  StallType,
  TrackNode,
  TrackPieceKind,
  TrackPlacementError,
  TrackPreview,
  TrainState,
} from './core/types';
import {
  HudOverlay,
  describePlacementError,
  describePieceLabel,
  FLAT_RIDE_LABELS,
  PIECE_LABELS,
  SCENERY_LABELS,
} from './ui/HudOverlay';
import type { HudCoasterState } from './ui/HudOverlay';
import { RideInspector, BREAKDOWN_KIND_LABELS } from './ui/RideInspector';
import { StaffPanel, STAFF_TYPE_LABELS } from './ui/StaffPanel';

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
}

/**
 * The read-only aggregate handed to Lane 2's coaster renderer: the locked
 * `CoasterView` plus `getNodes()` so the renderer can also draw the OPEN
 * chain (rails for placed pieces before closure).
 */
interface CoasterSceneView extends CoasterView {
  /** Current builder chain in travel order (live, read-only). */
  getNodes(): readonly TrackNode[];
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

  // --- Lanes 1 & 2: simulation truth + renderer -----------------------------
  const world = new WorldMap();
  const economy = new EconomyManager();
  // T3.1 widened WorldMap to CoasterMap; T4.1 to RideMap; T5.1 (M5) adds the
  // ParkExpansionMap surface (tile reservations + scenery placement).
  const park: ParkExpansionMap = world;
  const guests = new GuestManager(park, economy);

  // --- M3: coaster builder + deterministic 1D physics -----------------------
  const builder = new CoasterBuilder(park);
  const physics = new CoasterPhysics();

  // --- M4: ride operations controller (T4.3 wiring) --------------------------
  // Locked contract: `new CoasterOperations(park, economy, physics)` followed
  // by the one-way `bindGuests(guests)` binding (operations → guests only;
  // the guest manager never points back).
  const operations = new CoasterOperations(park, economy, physics);
  operations.bindGuests(guests);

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

  /** Latest hover ghost preview (null when nothing is hovered / inactive). */
  let hoverPreview: TrackPreview | null = null;

  const coasterView: CoasterSceneView = {
    getCoaster: () => builder.getCoaster(),
    getPreview: () =>
      selection.coasterActive && !builder.isClosed() ? hoverPreview : null,
    getTrain: () => physics.train,
    getNodes: () => builder.getNodes(),
  };

  // T4.2: the 5th argument is the read-only ride-operations particle view
  // (queue / boarding / riding / booth markers); T5.3 adds the 6th argument —
  // the read-only flat-ride view (Lane 2's FlatRideRenderer consumes it);
  // M6 T6.3 adds the 7th argument — the read-only `ParkManagementView`
  // (implemented by StaffManager) driving Lane 2's staff figures, litter
  // decals and breakdown smoke/sparks; rendering stays read-only.
  const scene = new SceneManager(
    sceneRoot,
    park,
    guests,
    coasterView,
    operations,
    flatRides,
    staff,
  );
  const camera = scene.camera;
  const canvas = scene.canvas;

  // --- Lane 3: HUD -----------------------------------------------------------
  const selection: SelectionState = {
    simSpeed: 1,
    toolMode: 'inspect',
    buildRotation: 0,
    elapsedSeconds: 0,
    coasterActive: false,
    coasterPiece: 'station',
    selectedFlatRideId: null,
    staffPanelOpen: false,
  };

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
  }
  const booth: BoothModeState = {
    active: false,
    step: 'entrance',
    entrancePos: null,
    entranceRotation: 0,
    exitRotation: 0,
    hoverValid: false,
    hoverBlocked: null,
  };

  function exitBoothMode(): void {
    booth.active = false;
    booth.step = 'entrance';
    booth.entrancePos = null;
    booth.hoverValid = false;
    booth.hoverBlocked = null;
  }

  function enterBoothMode(): void {
    if (operations.rideId === null) {
      announceAfterHud('Close a circuit first — the ride inspector needs a coaster.');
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
    // Booth placement takes the map pointer away from the track builder.
    // (The resulting "Coaster builder off." HudOverlay announcement lands
    // before this one — announceAfterHud flushes last within the frame.)
    selection.coasterActive = false;
    hoverPreview = null;
    coasterIssue = null;
    booth.active = true;
    booth.step = 'entrance';
    booth.entrancePos = null;
    booth.entranceRotation = selection.buildRotation;
    booth.exitRotation = selection.buildRotation;
    booth.hoverValid = false;
    booth.hoverBlocked = null;
    announceAfterHud(
      'Booth placement, step 1 of 2: click the entrance tile. Press R to rotate the booth — ' +
        'each booth must face a walkable path tile connected to the park entrance. Booths are free.',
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
    announceAfterHud(`Booth facing ${FACING_NAMES[next]}.`);
  }

  /**
   * Local partial validation of one booth tile (in-bounds, empty, dry, and a
   * walkable access tile in front). Pair connectivity is NOT checkable here —
   * `operations.canPlaceEntranceExit` verifies both booths atomically.
   */
  function describeBoothTileBlock(
    x: number,
    z: number,
    rotation: BuildRotation,
  ): string | null {
    const tile = world.getTile(x, z);
    if (tile === null) return 'That tile is outside the park.';
    if (tile.surface === 'water') return 'Booths cannot stand on water.';
    if (tile.occupancy !== 'empty') {
      return 'Booth tiles must be empty ground.';
    }
    const dx = rotation === 90 ? 1 : rotation === 180 ? 0 : rotation === 270 ? -1 : 0;
    const dz = rotation === 0 ? -1 : rotation === 180 ? 1 : 0;
    const access = world.getTile(x + dx, z + dz);
    if (access === null || !world.isWalkable(access.x, access.z)) {
      return 'The booth must face a walkable path tile.';
    }
    return null;
  }

  /** Hover feedback for the booth tile under the cursor (guidance row only). */
  function updateBoothHover(clientX: number, clientY: number): void {
    const tile = scene.pickTile(clientX, clientY);
    if (tile === null) {
      booth.hoverValid = false;
      booth.hoverBlocked = null;
      return;
    }
    const rotation =
      booth.step === 'entrance' ? booth.entranceRotation : booth.exitRotation;
    const block = describeBoothTileBlock(tile.x, tile.z, rotation);
    if (block !== null) {
      booth.hoverValid = false;
      booth.hoverBlocked = block;
      return;
    }
    if (booth.step === 'exit' && booth.entrancePos !== null) {
      const ok = operations.canPlaceEntranceExit(
        booth.entrancePos,
        booth.entranceRotation,
        tile,
        booth.exitRotation,
      );
      booth.hoverValid = ok;
      booth.hoverBlocked = ok
        ? null
        : 'Both booths must face path tiles connected to the park entrance.';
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
    if (booth.step === 'entrance') {
      const block = describeBoothTileBlock(x, z, booth.entranceRotation);
      if (block !== null) {
        announceAfterHud(block);
        return;
      }
      booth.entrancePos = { x, z };
      booth.step = 'exit';
      booth.hoverValid = false;
      booth.hoverBlocked = null;
      announceAfterHud(
        `Entrance booth staged at ${x}, ${z} facing ${FACING_NAMES[booth.entranceRotation]}. ` +
          'Step 2 of 2: click the exit tile — both booths place together.',
      );
      return;
    }
    if (booth.entrancePos === null) {
      booth.step = 'entrance';
      return;
    }
    if (booth.entrancePos.x === x && booth.entrancePos.z === z) {
      announceAfterHud('The entrance and exit booths need different tiles.');
      return;
    }
    const pair = operations.placeEntranceExit(
      booth.entrancePos,
      booth.entranceRotation,
      { x, z },
      booth.exitRotation,
    );
    if (pair === null) {
      const block = describeBoothTileBlock(x, z, booth.exitRotation);
      announceAfterHud(
        block !== null
          ? `${block} Both booths place together, or not at all.`
          : 'Both booths must face path tiles connected to the park entrance — ' +
              'try different tiles or rotate with R.',
      );
      return;
    }
    announceAfterHud(
      `Booths placed — entrance at ${pair.entrance.pos.x}, ${pair.entrance.pos.z} facing ` +
        `${FACING_NAMES[pair.entrance.rotation]}, exit at ${pair.exit.pos.x}, ${pair.exit.pos.z} ` +
        `facing ${FACING_NAMES[pair.exit.rotation]}. Open the ride when ready.`,
    );
    exitBoothMode();
  }

  const hud = new HudOverlay(
    { top: topMount, bottom: bottomMount, status: statusMount },
    {
      onToolSelected: (tool) => {
        selection.toolMode = tool;
        // Any tool switch takes the map pointer away from booth placement
        // and the track builder; switching off Inspect also clears any
        // flat-ride selection (the inspector returns to the coaster card).
        if (booth.active) exitBoothMode();
        if (tool !== 'inspect') selection.selectedFlatRideId = null;
        if (selection.coasterActive) {
          selection.coasterActive = false;
          hoverPreview = null;
          coasterIssue = null;
        }
      },
      onSpeedSelected: (speed) => {
        selection.simSpeed = speed;
      },
      onRotateRequested: () => cycleBuildRotation(),
      onCoasterModeToggled: (active) => {
        selection.coasterActive = active;
        if (booth.active) exitBoothMode();
        if (!active) {
          hoverPreview = null;
          coasterIssue = null;
        }
      },
      onPieceSelected: (piece) => {
        selection.coasterPiece = piece;
      },
      onStaffPanelToggled: (open) => {
        setStaffPanelOpen(open);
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
    },
  );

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
    },
  });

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
    const removed = builder.undo();
    if (removed === null) {
      hud.announce('Nothing to undo.');
      return;
    }
    coasterIssue = null;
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
    releaseRideBeforeTrackRemoval();
    builder.clear();
    coasterIssue = null;
    syncCoasterToPhysics();
    hud.announce('Coaster cleared.');
  }

  // --- Tool dispatch: affordability → placement → charge ----------------------
  // WorldMap/ParkMap never move money: every branch checks
  // `economy.canAfford(cost)` first and charges only after the map method
  // reports success, per the shared contract in src/core/types.ts. M3 track
  // placement and test runs are free (no economy calls).

  function dispatchTerrainTool(
    x: number,
    z: number,
    mode: 'raise' | 'lower',
  ): void {
    if (!economy.canAfford(TERRAIN_EDIT_COST)) {
      hud.announce('Not enough cash for a terrain edit.');
      return;
    }
    const changed = world.applyTool(x, z, mode);
    if (!changed) {
      hud.announce('Terrain edit refused there.');
      return;
    }
    if (
      economy.spend(
        TERRAIN_EDIT_COST,
        'terrain-edit',
        mode === 'raise' ? 'Raise terrain' : 'Lower terrain',
      )
    ) {
      hud.announce(
        `${mode === 'raise' ? 'Raised' : 'Lowered'} tile ${x}, ${z} for $${TERRAIN_EDIT_COST}.`,
      );
    }
  }

  function dispatchPathTool(x: number, z: number): void {
    const cost = BUILD_TOOL_COSTS.path;
    if (!park.canPlacePath(x, z)) {
      hud.announce('Paths go on empty, dry ground only.');
      return;
    }
    if (!economy.canAfford(cost)) {
      hud.announce(`Not enough cash — a footpath tile costs $${cost}.`);
      return;
    }
    if (!park.placePath(x, z)) {
      hud.announce('Could not build a footpath there.');
      return;
    }
    if (economy.spend(cost, 'build', 'Build footpath')) {
      hud.announce(`Footpath built at ${x}, ${z} for $${cost}.`);
    }
  }

  function dispatchStallTool(x: number, z: number, type: StallType): void {
    const cost = BUILD_TOOL_COSTS[type];
    const rotation = selection.buildRotation;
    if (!park.canPlaceStall(x, z, type, rotation)) {
      hud.announce(
        'Stalls need an empty dry tile with a connected path in front.',
      );
      return;
    }
    if (!economy.canAfford(cost)) {
      hud.announce(`Not enough cash — a stall costs $${cost}.`);
      return;
    }
    const stall = park.placeStall(x, z, type, rotation);
    if (!stall) {
      hud.announce('Could not place the stall there.');
      return;
    }
    if (economy.spend(cost, 'build', `Build ${STALL_LABELS[type]} stall`)) {
      hud.announce(
        `${STALL_LABELS[type]} stall built at ${x}, ${z} facing ${FACING_NAMES[rotation]} for $${cost}.`,
      );
    }
  }

  /** Current invalid-placement reason surfaced in the HUD guidance row. */
  let coasterIssue: TrackPlacementError | null = null;

  // --- M5: flat rides + scenery dispatch (T5.3) ---------------------------------
  // Same economy rule as every other tool: `canAfford` BEFORE the placement,
  // charge exactly the contract cost only after the manager/map reports
  // success. FlatRideManager places the 2×2 footprint + booths atomically;
  // WorldMap.placeScenery places one decorative tile.

  /** Inspect tool: pick a flat ride by tile and open its inspector card. */
  function dispatchInspectAt(x: number, z: number): void {
    const ride = flatRides.getFlatRideAt(x, z);
    if (ride === null) {
      // Nothing selected there — clear any stale selection so the card
      // returns to the coaster view. Inspect never mutates the park.
      selection.selectedFlatRideId = null;
      return;
    }
    if (selection.selectedFlatRideId === ride.id) return;
    selection.selectedFlatRideId = ride.id;
    hud.announce(
      `${FLAT_RIDE_LABELS[ride.type]} #${ride.id} selected — set its ticket price in the inspector.`,
    );
  }

  function dispatchFlatRideAt(x: number, z: number, type: FlatRideType): void {
    const cost = FLAT_RIDE_BUILD_COSTS[type];
    const rotation = selection.buildRotation;
    if (!flatRides.canPlaceFlatRide(x, z, type, rotation)) {
      hud.announce(
        `A ${FLAT_RIDE_LABELS[type]} needs a flat 2×2 footprint with connected path ` +
          'access — try another spot or rotate with R.',
      );
      return;
    }
    if (!economy.canAfford(cost)) {
      hud.announce(
        `Not enough cash — a ${FLAT_RIDE_LABELS[type]} costs $${cost}.`,
      );
      return;
    }
    const ride = flatRides.placeFlatRide(x, z, type, rotation);
    if (ride === null) {
      // canPlaceFlatRide passed but placement still refused (defensive):
      // no money moved, nothing to roll back.
      hud.announce(
        `Could not place the ${FLAT_RIDE_LABELS[type]} there — try another spot.`,
      );
      return;
    }
    if (
      economy.spend(cost, 'build', `Build ${FLAT_RIDE_LABELS[type]}`)
    ) {
      hud.announce(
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

  function dispatchCoasterAt(x: number, z: number): void {
    if (builder.isClosed()) {
      coasterIssue = 'already-closed';
      hud.announce(describePlacementError('already-closed'));
      return;
    }
    const heading = candidateHeading();
    const type = selection.coasterPiece;
    const node = builder.placePiece(x, z, type, heading);
    if (node === null) {
      const error = builder.getPlacementError(x, z, type, heading);
      coasterIssue = error;
      hud.announce(
        error !== null
          ? describePlacementError(error)
          : 'Could not place that track piece there.',
      );
      return;
    }
    coasterIssue = null;
    hoverPreview = null;
    hud.announce(
      `${PIECE_LABELS[type]} placed at ${node.x}, ${node.z} facing ${FACING_NAMES[heading]}.`,
    );
    syncCoasterToPhysics();
  }

  /** Hover ghost preview + invalid-placement status for the guidance row. */
  function updateHoverPreview(clientX: number, clientY: number): void {
    if (!selection.coasterActive || builder.isClosed()) {
      hoverPreview = null;
      return;
    }
    const tile = scene.pickTile(clientX, clientY);
    if (tile === null) {
      hoverPreview = null;
      return;
    }
    const preview = builder.previewPiece(
      tile.x,
      tile.z,
      selection.coasterPiece,
      candidateHeading(),
    );
    hoverPreview = preview;
    coasterIssue = preview.valid ? null : preview.error;
  }

  function dispatchToolAt(x: number, z: number): void {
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

  window.addEventListener('keydown', (event) => {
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
        // otherwise it cycles the track build rotation.
        if (booth.active) rotateBoothStep();
        else cycleBuildRotation();
      }
      return;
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
      if (booth.active) {
        exitBoothMode();
        announceAfterHud('Booth placement cancelled.');
        return;
      }
      if (selection.coasterActive) {
        selection.coasterActive = false;
        hoverPreview = null;
        coasterIssue = null;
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

  // --- Pointer: right-drag pan, left-tap tile picking, hover previews ---------
  let panning = false;
  let lastDragX = 0;
  let lastDragY = 0;
  let tapCandidate = false;
  let tapStartX = 0;
  let tapStartY = 0;

  canvas.addEventListener('contextmenu', (event) => event.preventDefault());

  canvas.addEventListener('pointerdown', (event) => {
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
    // Booth placement hover: guidance-row validity for the staged tile pair;
    // otherwise the coaster hover ghost (no-ops when the builder is inactive
    // or the circuit is already closed).
    if (booth.active) {
      updateBoothHover(event.clientX, event.clientY);
      return;
    }
    updateHoverPreview(event.clientX, event.clientY);
  });

  canvas.addEventListener('pointerleave', () => {
    hoverPreview = null;
    if (booth.active) {
      booth.hoverValid = false;
      booth.hoverBlocked = null;
    }
  });

  const endPan = (event: PointerEvent) => {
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
    endPan(event);
  });

  canvas.addEventListener('pointerup', (event) => {
    if (event.button !== 0 || !tapCandidate) return;
    tapCandidate = false;
    const movedPx = Math.hypot(
      event.clientX - tapStartX,
      event.clientY - tapStartY,
    );
    if (movedPx > TAP_SLOP_PX) return; // drag, not a tap

    const tile = scene.pickTile(event.clientX, event.clientY);
    if (!tile) return; // clicked off the diorama
    dispatchToolAt(tile.x, tile.z);
  });

  // --- Wheel: zoom -------------------------------------------------------------
  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      camera.zoom(event.deltaY);
    },
    { passive: false },
  );

  // --- Fixed-step simulation clock + render loop -------------------------------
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
    if (selection.simSpeed > 0) {
      simAccumulator += frameDt * selection.simSpeed;
      while (simAccumulator >= FIXED_STEP) {
        simAccumulator -= FIXED_STEP;
        selection.elapsedSeconds += FIXED_STEP;
        // Locked M5/M6 step order: guests → flatRides → operations → staff →
        // physics, so flat-ride cycles/invites claim affinity guests before the
        // coaster tick, staff step 4 rolls breakdowns/dispatches/repairs, runs
        // the handyman patrol and refreshes the park rating, and a batch
        // dispatched in any manager advances on the same fixed step (locked M6
        // contract order in docs/types.ts).
        guests.tick(PHYSICS_DT);
        flatRides.tick(PHYSICS_DT);
        operations.tick(PHYSICS_DT);
        staff.tick(PHYSICS_DT);
        physics.tick(PHYSICS_DT);
      }
    }
    const coaster = builder.getCoaster();
    const train = physics.train;
    const coasterNodeCount = builder.getNodes().length;
    const hudState: HudCoasterState = {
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
      coasterClosed: builder.isClosed(),
      coasterRatings: coaster !== null ? coaster.ratings : null,
      trainState: train !== null ? train.state : null,
      trainSpeed: train !== null ? train.speed : 0,
      placementHint: builder.getNextPlacement(),
      placementError:
        selection.coasterActive && !builder.isClosed() ? coasterIssue : null,
      rideOpen: operations.phase !== 'closed',
      // M6 T6.3: rating badge is plain visible text (change-cached by the
      // HUD, never a live region); the drawer disclosure state drives the
      // top-bar toggle's aria-expanded + one discrete announcement.
      parkRating: staff.parkRating,
      staffPanelOpen: selection.staffPanelOpen,
    };
    hud.update(hudState);
    // Discrete announcements land AFTER hud.update() so HudOverlay's own
    // side-effect announcements (tool/speed/builder transitions) cannot
    // clobber user-facing ones in the shared polite live region; the deferred
    // booth-workflow announcement flushes last.
    announceTrainTransitions();
    announceRideTransitions();
    announceBreakdownEvents();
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
    });
    // M6 T6.3: staff drawer reads the live ParkManagementView (no-op while
    // hidden; change-cached DOM writes while open).
    staffPanel.update(staff);
    scene.update(frameDt);

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

bootstrap();