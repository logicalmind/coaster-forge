/**
 * CoasterForge — application entry point (Lane 3, T1.3; M2 build tools T2.3;
 * M3 coaster builder wiring T3.3).
 *
 * Wires the lanes together:
 *   • `WorldMap` (src/core/grid)              — terrain + path/stall/track truth (Lane 1)
 *   • `EconomyManager` (src/core/economy)     — cash ledger (Lane 1)
 *   • `GuestManager` (src/core/guests)        — deterministic guest sim (Lane 1)
 *   • `CoasterBuilder` / `CoasterPhysics`     — circuit chain + 1D physics (Lane 1, T3.1)
 *   • `SceneManager` (src/render)             — WebGL diorama + camera + coaster view (Lane 2)
 *   • `HudOverlay` (src/ui)                   — frosted-glass HUD (Lane 3)
 *
 * Responsibilities owned here:
 *   • fixed-step simulation clock (sim time advances in PHYSICS_DT = 0.016 s
 *     steps scaled by the selected speed; `GuestManager.tick` AND
 *     `CoasterPhysics.tick` each run once per fixed step with that constant;
 *     rendering uses the real frame delta);
 *   • input routing: WASD / right-drag pan, Q/E camera rotate, R build
 *     rotation, wheel zoom, Ctrl+Z undo, Esc exit coaster, and pointer tile
 *     picking (plus hover ghost previews) that dispatches the active HUD tool;
 *   • economy rules: check `EconomyManager.canAfford(cost)` BEFORE an edit or
 *     placement, then charge exactly the contract cost (`TERRAIN_EDIT_COST`,
 *     `BUILD_TOOL_COSTS`) only after the map reports success (M3 building and
 *     test runs are free — no money moves);
 *   • coaster wiring: builder placement → closure detection →
 *     `physics.setCoaster(coaster)` (auto-dispatches the free test train) →
 *     `physics.tick(PHYSICS_DT)` per fixed step; undo/clear release the
 *     circuit with `physics.setCoaster(null)`.
 */

import { WorldMap } from './core/grid/WorldMap';
import { EconomyManager } from './core/economy/EconomyManager';
import { GuestManager } from './core/guests/GuestManager';
import { CoasterBuilder } from './core/coaster/CoasterBuilder';
import { CoasterPhysics } from './core/coaster/CoasterPhysics';
import { SceneManager } from './render/SceneManager';
import {
  BUILD_ROTATIONS,
  BUILD_TOOL_COSTS,
  PHYSICS_DT,
  TERRAIN_EDIT_COST,
} from './core/types';
import type {
  BuildRotation,
  BuildToolMode,
  CoasterMap,
  CoasterView,
  SimSpeed,
  StallType,
  TrackNode,
  TrackPieceType,
  TrackPlacementError,
  TrackPreview,
  TrainState,
} from './core/types';
import { HudOverlay, describePlacementError, PIECE_LABELS } from './ui/HudOverlay';
import type { HudCoasterState } from './ui/HudOverlay';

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
  toolMode: BuildToolMode;
  buildRotation: BuildRotation;
  elapsedSeconds: number;
  /** M3: coaster builder palette/tool active. */
  coasterActive: boolean;
  /** M3: track piece type selected in the palette. */
  coasterPiece: TrackPieceType;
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

  // --- Lanes 1 & 2: simulation truth + renderer -----------------------------
  const world = new WorldMap();
  const economy = new EconomyManager();
  // T3.1 widens WorldMap to the CoasterMap contract (track-tile occupancy).
  const park: CoasterMap = world;
  const guests = new GuestManager(park, economy);

  // --- M3: coaster builder + deterministic 1D physics -----------------------
  const builder = new CoasterBuilder(park);
  const physics = new CoasterPhysics();

  /** Latest hover ghost preview (null when nothing is hovered / inactive). */
  let hoverPreview: TrackPreview | null = null;

  const coasterView: CoasterSceneView = {
    getCoaster: () => builder.getCoaster(),
    getPreview: () =>
      selection.coasterActive && !builder.isClosed() ? hoverPreview : null,
    getTrain: () => physics.train,
    getNodes: () => builder.getNodes(),
  };

  const scene = new SceneManager(sceneRoot, park, guests, coasterView);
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
  };

  /** R key / rotate control: cycle 0° → 90° → 180° → 270° → 0°. */
  function cycleBuildRotation(): void {
    const index = BUILD_ROTATIONS.indexOf(selection.buildRotation);
    selection.buildRotation =
      BUILD_ROTATIONS[(index + 1) % BUILD_ROTATIONS.length];
  }

  const hud = new HudOverlay(
    { top: topMount, bottom: bottomMount, status: statusMount },
    {
      onToolSelected: (tool) => {
        selection.toolMode = tool;
        // Any non-coaster tool takes the map pointer away from the builder.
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
        if (!active) {
          hoverPreview = null;
          coasterIssue = null;
        }
      },
      onPieceSelected: (piece) => {
        selection.coasterPiece = piece;
      },
      onUndoRequested: () => handleUndo(),
      onClearRequested: () => handleClear(),
      onRunTestRequested: () => {
        if (physics.dispatch()) {
          hud.announce('Test train dispatched.');
        }
      },
    },
  );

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

  function handleUndo(): void {
    const removed = builder.undo();
    if (removed === null) {
      hud.announce('Nothing to undo.');
      return;
    }
    coasterIssue = null;
    syncCoasterToPhysics();
    hud.announce(
      `Removed ${PIECE_LABELS[removed.type]} at ${removed.x}, ${removed.z}.`,
    );
  }

  function handleClear(): void {
    if (builder.getNodes().length === 0) {
      hud.announce('No track to clear.');
      return;
    }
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
    if (selection.coasterActive) {
      dispatchCoasterAt(x, z);
      return;
    }
    const tool = selection.toolMode;
    if (tool === 'inspect') return; // inspect never mutates
    if (tool === 'raise' || tool === 'lower') {
      dispatchTerrainTool(x, z, tool);
      return;
    }
    if (tool === 'path') {
      dispatchPathTool(x, z);
      return;
    }
    dispatchStallTool(x, z, tool); // burger | drinks | restroom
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
      if (!event.repeat) cycleBuildRotation();
      return;
    }
    if (
      event.code === 'KeyZ' &&
      (event.ctrlKey || event.metaKey) &&
      !event.repeat
    ) {
      event.preventDefault();
      handleUndo();
      return;
    }
    if (event.code === 'Escape' && selection.coasterActive) {
      selection.coasterActive = false;
      hoverPreview = null;
      coasterIssue = null;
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
    // Coaster hover ghost: refresh the preview under the cursor (no-ops when
    // the builder is inactive or the circuit is already closed).
    updateHoverPreview(event.clientX, event.clientY);
  });

  canvas.addEventListener('pointerleave', () => {
    hoverPreview = null;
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
        guests.tick(PHYSICS_DT);
        physics.tick(PHYSICS_DT);
      }
    }
    announceTrainTransitions();

    const coaster = builder.getCoaster();
    const train = physics.train;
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
      coasterNodeCount: builder.getNodes().length,
      coasterClosed: builder.isClosed(),
      coasterRatings: coaster !== null ? coaster.ratings : null,
      trainState: train !== null ? train.state : null,
      trainSpeed: train !== null ? train.speed : 0,
      placementHint: builder.getNextPlacement(),
      placementError:
        selection.coasterActive && !builder.isClosed() ? coasterIssue : null,
    };
    hud.update(hudState);
    scene.update(frameDt);

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

bootstrap();