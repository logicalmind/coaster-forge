/**
 * CoasterForge — application entry point (Lane 3, T1.3; M2 build tools T2.3).
 *
 * Wires the lanes together:
 *   • `WorldMap` (src/core/grid)              — terrain + path/stall truth (Lane 1)
 *   • `EconomyManager` (src/core/economy)     — cash ledger (Lane 1)
 *   • `GuestManager` (src/core/guests)        — deterministic guest sim (Lane 1)
 *   • `SceneManager` (src/render)             — WebGL diorama + camera (Lane 2)
 *   • `HudOverlay` (src/ui)                   — frosted-glass HUD (Lane 3)
 *
 * Responsibilities owned here:
 *   • fixed-step simulation clock (sim time advances in 1/60 s steps scaled
 *     by the selected speed; `GuestManager.tick` runs once per fixed step;
 *     rendering uses the real frame delta);
 *   • input routing: WASD / right-drag pan, Q/E camera rotate, R build
 *     rotation, wheel zoom, and pointer tile picking that dispatches the
 *     active HUD tool;
 *   • economy rules: check `EconomyManager.canAfford(cost)` BEFORE an edit or
 *     placement, then charge exactly the contract cost (`TERRAIN_EDIT_COST`,
 *     `BUILD_TOOL_COSTS`) only after the map reports success.
 */

import { WorldMap } from './core/grid/WorldMap';
import { EconomyManager } from './core/economy/EconomyManager';
import { GuestManager } from './core/guests/GuestManager';
import { SceneManager } from './render/SceneManager';
import {
  BUILD_ROTATIONS,
  BUILD_TOOL_COSTS,
  TERRAIN_EDIT_COST,
} from './core/types';
import type {
  BuildParkState,
  BuildRotation,
  BuildToolMode,
  ParkMap,
  SimSpeed,
  StallType,
} from './core/types';
import { HudOverlay } from './ui/HudOverlay';

/** Simulation clock step (docs/SPEC.md §3 physics cadence family). */
const FIXED_STEP = 1 / 60;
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
  // T2.1 widens WorldMap to the ParkMap contract (paths, stalls, entrance).
  const park: ParkMap = world;
  const guests = new GuestManager(park, economy);
  const scene = new SceneManager(sceneRoot, park, guests);
  const camera = scene.camera;
  const canvas = scene.canvas;

  // --- Lane 3: HUD -----------------------------------------------------------
  const selection: SelectionState = {
    simSpeed: 1,
    toolMode: 'inspect',
    buildRotation: 0,
    elapsedSeconds: 0,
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
      },
      onSpeedSelected: (speed) => {
        selection.simSpeed = speed;
      },
      onRotateRequested: () => cycleBuildRotation(),
    },
  );

  // --- Tool dispatch: affordability → placement → charge ----------------------
  // WorldMap/ParkMap never move money: every branch checks
  // `economy.canAfford(cost)` first and charges only after the map method
  // reports success, per the shared contract in src/core/types.ts.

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

  function dispatchToolAt(x: number, z: number): void {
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

  // --- Keyboard: WASD pan (held), Q/E camera rotate, R build rotate -----------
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
    if (PAN_KEY_CODES.has(event.code)) {
      heldPanKeys.add(event.code);
    }
  });
  window.addEventListener('keyup', (event) => {
    heldPanKeys.delete(event.code);
  });
  window.addEventListener('blur', () => heldPanKeys.clear());

  // --- Pointer: right-drag pan, left-tap tile picking -------------------------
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
    if (!panning) return;
    const dx = event.clientX - lastDragX;
    const dy = event.clientY - lastDragY;
    lastDragX = event.clientX;
    lastDragY = event.clientY;
    // Grab semantics: negate the pointer delta on BOTH axes so the diorama
    // sticks to the cursor (drag right → world moves right, drag down → world
    // moves down). Pairs with the camera rig's camera-facing pan basis
    // (worker2's vDown fix); positive pan must mean "target toward viewer".
    camera.pan(-dx * DRAG_PAN_UNITS_PER_PIXEL, -dy * DRAG_PAN_UNITS_PER_PIXEL);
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

  function frame(now: number): void {
    const frameDt = Math.min((now - lastFrameTime) / 1000, MAX_FRAME_DT);
    lastFrameTime = now;

    applyHeldPanKeys(frameDt);

    // Simulation time advances only in fixed steps, scaled by sim speed; the
    // guest simulation ticks once per fixed step with the same constant dt.
    if (selection.simSpeed > 0) {
      simAccumulator += frameDt * selection.simSpeed;
      while (simAccumulator >= FIXED_STEP) {
        simAccumulator -= FIXED_STEP;
        selection.elapsedSeconds += FIXED_STEP;
        guests.tick(FIXED_STEP);
      }
    }

    const parkState: BuildParkState = {
      cash: economy.cash,
      guests: guests.guestCount,
      simSpeed: selection.simSpeed,
      elapsedSeconds: selection.elapsedSeconds,
      toolMode: selection.toolMode,
      buildRotation: selection.buildRotation,
    };
    hud.update(parkState);
    scene.update(frameDt);

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

bootstrap();