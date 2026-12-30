/**
 * CoasterForge — application entry point (Lane 3, T1.3).
 *
 * Wires the three lanes together:
 *   • `WorldMap` (src/core/grid)       — terrain truth (Lane 1)
 *   • `EconomyManager` (src/core/economy) — cash ledger (Lane 1)
 *   • `SceneManager` (src/render)      — WebGL diorama + camera (Lane 2)
 *   • `HudOverlay` (src/ui)            — frosted-glass HUD (Lane 3)
 *
 * Responsibilities owned here:
 *   • fixed-step simulation clock (sim time advances in 1/60 s steps scaled
 *     by the selected speed; rendering uses the real frame delta);
 *   • input routing: WASD / right-drag pan, Q/E rotate, wheel zoom, and
 *     pointer tile picking that dispatches the active HUD tool;
 *   • terrain-edit economy rules: check `EconomyManager.canAfford($20)`
 *     BEFORE the edit, then charge exactly `TERRAIN_EDIT_COST` only after
 *     the edit actually changed terrain.
 */

import { WorldMap } from './core/grid/WorldMap';
import { EconomyManager } from './core/economy/EconomyManager';
import { SceneManager } from './render/SceneManager';
import { TERRAIN_EDIT_COST } from './core/types';
import type { ParkState, SimSpeed, ToolMode } from './core/types';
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

interface SelectionState {
  simSpeed: SimSpeed;
  toolMode: ToolMode;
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
  const scene = new SceneManager(sceneRoot, world);
  const camera = scene.camera;
  const canvas = scene.canvas;

  // --- Lane 3: HUD -----------------------------------------------------------
  const selection: SelectionState = {
    simSpeed: 1,
    toolMode: 'inspect',
    elapsedSeconds: 0,
  };

  const hud = new HudOverlay(
    { top: topMount, bottom: bottomMount, status: statusMount },
    {
      onToolSelected: (tool) => {
        selection.toolMode = tool;
      },
      onSpeedSelected: (speed) => {
        selection.simSpeed = speed;
      },
    },
  );

  // --- Keyboard: WASD pan (held), Q/E rotate (discrete) ----------------------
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

    if (selection.toolMode === 'inspect') return; // inspect never mutates

    // Economy rule: affordability first, charge only after a successful edit.
    if (!economy.canAfford(TERRAIN_EDIT_COST)) {
      hud.announce('Not enough cash for a terrain edit.');
      return;
    }
    const changed = world.applyTool(tile.x, tile.z, selection.toolMode);
    if (
      changed &&
      economy.spend(
        TERRAIN_EDIT_COST,
        'terrain-edit',
        selection.toolMode === 'raise' ? 'Raise terrain' : 'Lower terrain',
      )
    ) {
      hud.announce(
        `${selection.toolMode === 'raise' ? 'Raised' : 'Lowered'} tile ${tile.x}, ${tile.z} for $${TERRAIN_EDIT_COST}.`,
      );
    }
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

    // Simulation time advances only in fixed steps, scaled by sim speed.
    if (selection.simSpeed > 0) {
      simAccumulator += frameDt * selection.simSpeed;
      while (simAccumulator >= FIXED_STEP) {
        simAccumulator -= FIXED_STEP;
        selection.elapsedSeconds += FIXED_STEP;
      }
    }

    const parkState: ParkState = {
      cash: economy.cash,
      guests: 0, // Milestone 1: no guests yet (docs/SPEC.md §4 / ParkState contract)
      simSpeed: selection.simSpeed,
      elapsedSeconds: selection.elapsedSeconds,
      toolMode: selection.toolMode,
    };
    hud.update(parkState);
    scene.update(frameDt);

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

bootstrap();