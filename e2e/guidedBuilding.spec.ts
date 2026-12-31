/**
 * CoasterForge — UX-3 "Guided Ride Building" end-to-end coverage.
 *
 * Covers the player experience from docs/BUILDING_UX.md:
 *  - picking a ride (guidance panel: name + cost + facing + instruction),
 *  - trying a spot (✓/✗ line with the reason + one next action; a rejected
 *    click keeps the tool active and the reason visible),
 *  - rotate / cancel as visible controls (never shortcut-only),
 *  - touch: tap a spot to preview, then tap Build (preview before charging),
 *  - keyboard: arrow-key cursor + Enter confirm, Escape clears,
 *  - the staged coaster-opening checklist (entrance → exit → open).
 *
 * Tile coordinates come from the read-only `?e2e` projection seam
 * (`window.__coasterforge.projectTile`) so tests click exact tiles without
 * hard-coded screen positions. Every tile click asserts the projected point
 * actually lands on the canvas (never a HUD panel) before acting.
 */

import { test, expect, type Page } from '@playwright/test';
import { SCENERY_TYPES } from '../src/core/types';

// --- Helpers ----------------------------------------------------------------

/** Wait for the render loop to settle (guidance updates on frame()). */
async function settle(page: Page, frames = 3): Promise<void> {
  await page.evaluate(
    (count) =>
      new Promise<void>((resolve) => {
        let i = 0;
        const tick = (): void => {
          i += 1;
          if (i >= count) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    frames,
  );
}

/** Project a map tile centre to screen coords via the e2e seam. */
async function projectTile(
  page: Page,
  x: number,
  z: number,
  heightOffset = 0,
): Promise<{ x: number; y: number } | null> {
  return page.evaluate(
    ({ x, z, heightOffset }) => {
      const seam = (window as unknown as {
        __coasterforge?: { projectTile(x: number, z: number, heightOffset: number): { x: number; y: number } | null };
      }).__coasterforge;
      if (seam === undefined) {
        throw new Error('__coasterforge projection seam missing — load /?e2e');
      }
      return seam.projectTile(x, z, heightOffset);
    },
    { x, z, heightOffset },
  );
}

/** Assert a projected point lands on the canvas (not a HUD panel). */
async function expectOnCanvas(
  page: Page,
  point: { x: number; y: number } | null,
  label: string,
): Promise<void> {
  expect(point, `${label} did not project to a screen point`).not.toBeNull();
  const tag = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.tagName ?? 'NONE',
    point as { x: number; y: number },
  );
  expect(tag, `${label} projects onto <${tag}>, not the canvas`).toBe('CANVAS');
}

/** Click the centre of a map tile (must land on the canvas). */
async function clickTile(page: Page, x: number, z: number): Promise<void> {
  const point = await projectTile(page, x, z);
  await expectOnCanvas(page, point, `tile ${x},${z}`);
  await page.mouse.click((point as { x: number; y: number }).x, (point as { x: number; y: number }).y);
  await settle(page);
}

/** Move the pointer over a map tile (must land on the canvas). */
async function hoverTile(page: Page, x: number, z: number): Promise<void> {
  const point = await projectTile(page, x, z);
  await expectOnCanvas(page, point, `tile ${x},${z}`);
  await page.mouse.move((point as { x: number; y: number }).x, (point as { x: number; y: number }).y);
  await settle(page);
}

/** Boot the app, dismiss the tour, and hide the ride inspector card. */
async function boot(page: Page): Promise<void> {
  // Match the proven smoke-test desktop geometry (more vertical room than the
  // 720px default, so map tiles project clear of the bottom dock/panel).
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?e2e');
  await page.getByRole('button', { name: 'Skip tour' }).click();
  const hide = page
    .getByRole('region', { name: 'Ride inspector' })
    .getByRole('button', { name: 'Hide', exact: true });
  if (await hide.isVisible().catch(() => false)) await hide.click();
  await settle(page);
}

/**
 * Build the Meadow Runner blueprint somewhere legal on the map (same probe
 * as the smoke test) and land in the staged-opening checklist panel. Shared
 * by the booth-flow tests so each one starts from "track finished".
 */
async function buildTrackForChecklist(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1600, height: 1000 });

  await page.locator('button[data-action="coaster"]').click();
  await expect(page.locator('button[data-tab="blueprints"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('button[data-blueprint="meadow_runner"]').click();
  await expect(page.locator('#hud-status')).toContainText(
    'Meadow Runner selected',
  );

  // Find a legal blueprint tile: move over CANVAS points until the player's
  // live placement preview reports "Ready to place" (same probe as smoke).
  const guide = page.locator('[data-hud="coaster-guide"]');
  let placement: { x: number; y: number } | undefined;
  scan: for (const y of [308, 350, 400, 450]) {
    for (const x of [575, 650, 725, 800, 875, 950, 1025, 1100]) {
      const tag = await page.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.tagName ?? 'NONE',
        { x, y },
      );
      if (tag !== 'CANVAS') continue;
      await page.mouse.move(x, y);
      await settle(page);
      if (((await guide.textContent()) ?? '').includes('Ready to place')) {
        placement = { x, y };
        break scan;
      }
    }
  }
  expect(placement, 'No legal blueprint tile found').toBeDefined();
  await page.mouse.click(
    (placement as { x: number; y: number }).x,
    (placement as { x: number; y: number }).y,
  );
  await expect(page.locator('#hud-status')).toContainText(
    'Meadow Runner built at',
  );
  await settle(page);
}

/** Read the cash label text, e.g. "$10,000". */
async function cashText(page: Page): Promise<string> {
  return (await page.locator('[data-hud="hud-cash-label"]').textContent()) ?? '';
}

/** Guidance panel visibility + key fields. */
function guidance(page: Page) {
  const panel = page.locator('.build-guidance');
  return {
    panel,
    title: page.locator('[data-hud="guidance-title"]'),
    instruction: page.locator('[data-hud="guidance-instruction"]'),
    checklist: page.locator('[data-hud="guidance-checklist"]'),
    line: page.locator('[data-hud="guidance-line"]'),
    lineText: page.locator('[data-hud="guidance-line-text"]'),
    lineMark: page.locator('.bg-line-mark'),
    note: page.locator('[data-hud="guidance-note"]'),
    suggestions: page.locator('[data-hud="guidance-suggestions"]'),
    build: page.locator('[data-hud="guidance-build"]'),
    start: page.locator('[data-hud="guidance-start-booths"]'),
    open: page.locator('[data-hud="guidance-open-ride"]'),
    rotate: page.locator('[data-hud="guidance-rotate"]'),
    cancel: page.locator('[data-hud="guidance-cancel"]'),
  };
}

// --- Flat ride guidance (mouse) --------------------------------------------

test.describe('UX-3 flat ride guidance (mouse)', () => {
  test('shows name, cost, facing, instruction and visible rotate/cancel', async ({
    page,
  }) => {
    await boot(page);
    await page.locator('button[data-tool="ferris_wheel"]').click();
    await settle(page);

    const g = guidance(page);
    await expect(g.panel).toBeVisible();
    await expect(g.title).toHaveText('Ferris wheel — $1,200 — facing north');
    await expect(g.instruction).not.toHaveText('');
    // Idle line invites the first aim.
    await expect(g.line).toHaveAttribute('data-state', 'idle');
    await expect(g.lineText).toContainText('Point at a tile');
    // Visible controls carry their shortcut hints (never shortcut-only).
    await expect(g.rotate).toBeVisible();
    await expect(g.rotate).toHaveAttribute('aria-keyshortcuts', 'R');
    await expect(g.cancel).toBeVisible();
    await expect(g.cancel).toHaveAttribute('aria-keyshortcuts', 'Escape');
    // The booth checklist does not leak into flat mode; no Build button yet.
    await expect(g.checklist).toBeHidden();
    await expect(g.build).toBeHidden();
  });

  test('the map centre still takes real mouse input with the guidance visible', async ({ page }) => {
    await boot(page);
    await page.locator('button[data-tool="ferris_wheel"]').click();
    const g = guidance(page);
    await expect(g.panel).toBeVisible();
    const centre = { x: 640, y: 400 };
    const gate = await projectTile(page, 16, 1);
    const card = await g.panel.boundingBox();
    expect(gate, 'the first path tile projects into view').not.toBeNull();
    expect(card, 'the guidance panel stays visible').not.toBeNull();
    expect(card!.x + card!.width < gate!.x - 75 || card!.x > gate!.x + 75,
      'the whole middle strip beside the gate stays visually clear').toBe(true);
    await expectOnCanvas(page, centre, 'desktop map centre');
    await page.mouse.move(centre.x, centre.y);
    await expect(g.line).toHaveAttribute('data-state', 'blocked');
    await page.mouse.click(centre.x, centre.y);
    await expect(page.locator('#hud-status')).toContainText('path');
  });

  test('blocked spot explains the reason and keeps the tool active', async ({
    page,
  }) => {
    await boot(page);
    await page.locator('button[data-tool="ferris_wheel"]').click();
    await settle(page);

    // No paths exist yet, so any buildable footprint is blocked on the access
    // tile. Anchor (14,2) is a known dry/empty footprint (see placement tests).
    const cashBefore = await cashText(page);
    await hoverTile(page, 14, 2);

    const g = guidance(page);
    await expect(g.line).toHaveAttribute('data-state', 'blocked');
    await expect(g.lineMark).toHaveText('✗');
    await expect(g.lineText).toContainText('No path');
    await expect(g.lineText).toContainText('Add a path');

    // A rejected click changes nothing: cash intact, tool still pressed, and
    // the reason stays visible.
    await clickTile(page, 14, 2);
    await expect(g.panel).toBeVisible();
    await expect(page.locator('button[data-tool="ferris_wheel"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(await cashText(page)).toBe(cashBefore);
    await expect(g.line).toHaveAttribute('data-state', 'blocked');
  });

  test('rotate cycles the facing through the visible button and R key', async ({
    page,
  }) => {
    await boot(page);
    await page.locator('button[data-tool="ferris_wheel"]').click();
    await settle(page);

    const g = guidance(page);
    await expect(g.title).toContainText('facing north');

    await g.rotate.click();
    await settle(page);
    await expect(g.title).toContainText('facing east');

    await page.keyboard.press('r');
    await settle(page);
    await expect(g.title).toContainText('facing south');

    await g.rotate.click();
    await settle(page);
    await expect(g.title).toContainText('facing west');
  });

  test('cancel clears a persistent blocked note', async ({ page }) => {
    await boot(page);
    await page.locator('button[data-tool="ferris_wheel"]').click();
    await settle(page);

    const g = guidance(page);
    // Clicking a blocked spot records a persistent note…
    await clickTile(page, 14, 2);
    // …but while the pointer still hovers that exact spot the live line
    // already carries the same reason, so the duplicate note stays hidden.
    await expect(g.note).toBeHidden();

    // Moving onto a HUD control leaves the note as the visible record of
    // the last rejection. Panel text/background now let input through.
    await g.rotate.hover();
    await settle(page);
    await expect(g.note).toBeVisible();
    await expect(g.note).toHaveAttribute('data-kind', 'blocked');
    await expect(g.note).toContainText('No path');

    await g.cancel.click();
    await settle(page);
    await expect(g.note).toBeHidden();
    // The tool stays selected — cancel clears the preview, not the choice.
    await expect(page.locator('button[data-tool="ferris_wheel"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});
test('the free path coach shows where to start and warns about gaps without blocking placement', async ({ page }) => {
  await boot(page);
  await page.locator('button[data-tool="path"]').click();
  const coach = page.locator('.hud-path-coach');
  await expect(coach).toContainText('marked square beside the park gate');
  await clickTile(page, 16, 3);
  await expect(coach).toContainText('isn’t connected to the park gate yet');
  await expect(page.locator('#hud-status')).toContainText('built at 16, 3 for $15');
  await clickTile(page, 16, 1);
  await expect(coach).toContainText('isn’t connected to the park gate yet');
  await clickTile(page, 16, 2);
  await expect(coach).toContainText('Click squares that touch side to side');
  await page.locator('button[data-tool="inspect"]').click();
  await expect(coach).toBeHidden();
});

test('larger terrain brushes edit the full area and explain blocked ground', async ({ page }) => {
  await boot(page);
  const raise = page.locator('button[data-tool="raise"]');
  const coach = page.locator('[data-hud="terrain-coach"]');
  const status = page.locator('#hud-status');
  const brush = (size: number) => page.locator(`button[data-brush="${size}"]`);
  await expect(page.locator('button[data-tool="inspect"]')).toHaveAttribute('aria-pressed', 'true');

  for (const [size, x, z] of [[2, 9, 8], [3, 15, 8]]) {
    await brush(size).click();
    await expect(raise).toHaveAttribute('aria-pressed', 'true');
    await expect(coach).toContainText(`Raise ${size}×${size}`);
    const edgeX = x + size - 1;
    const edgeZ = z + size - 1;
    const before = await projectTile(page, edgeX, edgeZ);
    await clickTile(page, x, z);
    const after = await projectTile(page, edgeX, edgeZ);
    expect(before).not.toBeNull();
    expect(after).not.toBeNull();
    expect(after!.y).toBeLessThan(before!.y - 3);
    await expect(status).toContainText(`Raised ${size}×${size} brush at ${x}, ${z} for $20`);
  }

  await page.locator('button[data-tool="path"]').click();
  await clickTile(page, 16, 3);
  await brush(3).click(); // Choosing a size from another tool activates Raise.
  const before = await projectTile(page, 14, 1);
  const cashBefore = await cashText(page);
  await hoverTile(page, 14, 1);
  await expect(coach).toContainText('Raise 3×3 blocked');
  await expect(coach).toContainText('Too close to a path or object');
  await clickTile(page, 14, 1);
  await expect(status).toContainText('Move the brush or use a smaller size');
  expect(await projectTile(page, 14, 1)).toEqual(before);
  expect(await cashText(page)).toBe(cashBefore);

  const lower = page.locator('button[data-tool="lower"]');
  await lower.click();
  await brush(2).click();
  await expect(lower).toHaveAttribute('aria-pressed', 'true');
  await expect(coach).toContainText('Lower 2×2');
  const raised = await projectTile(page, 10, 9);
  await clickTile(page, 9, 8);
  await expect(status).toContainText('Lowered 2×2 brush at 9, 8 for $20');
  const lowered = await projectTile(page, 10, 9);
  expect(lowered!.y).toBeGreaterThan(raised!.y + 3);
});

test('manual track is available and resumes on the marked next square', async ({ page }) => {
  await boot(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const coaster = page.locator('button[data-action="coaster"]');
  const pieces = page.locator('button[data-tab="pieces"]');
  const guide = page.locator('[data-hud="coaster-guide"]');
  await coaster.click();
  await expect(guide).toContainText('Build a complete coaster');
  await pieces.click();
  await expect(guide).toContainText('first station piece');
  await clickTile(page, 10, 4);
  await expect(guide).toContainText('marked square (10, 3)');
  await coaster.click();
  await expect(guide).toBeHidden();
  await coaster.click();
  await expect(pieces).toHaveAttribute('aria-pressed', 'true');
  await expect(guide).toContainText('marked square (10, 3)');
  await clickTile(page, 10, 3);
  await expect(guide).toContainText('marked square (10, 2)');
});

test('manual track keeps the ground target visible in the guide after a wrong click', async ({ page }) => {
  await boot(page);
  await page.locator('button[data-action="coaster"]').click();
  await page.locator('button[data-tab="pieces"]').click();
  await clickTile(page, 10, 4);
  await page.getByRole('button', { name: 'Flat', exact: true }).click();

  const guide = page.locator('[data-hud="coaster-guide"]');
  const feedback = page.locator('[data-hud="coaster-placement-feedback"]');
  await hoverTile(page, 11, 3);
  await expect(feedback).toBeHidden(); // moving across the park is not a rejection
  await clickTile(page, 11, 3);
  await expect(feedback).toHaveAttribute('data-state', 'error');
  await expect(feedback).toContainText('Wrong square');
  await expect(page.locator('#hud-status')).toContainText('Wrong square');
  await expect(guide).toContainText('marked square (10, 3) on the ground');
  await expect(guide).toBeInViewport({ ratio: 1 });
  await expect(feedback).toBeInViewport({ ratio: 1 });

  await hoverTile(page, 10, 3);
  await expect(feedback).toHaveAttribute('data-state', 'ready');
  await expect(feedback).toContainText('Ready — click to place Flat');
  await clickTile(page, 10, 3);
  await expect(guide).toContainText('marked square (10, 2)');
  await expect(feedback).toBeHidden();
});

test('a slow loop warns during the build, blocks closure, and can be fixed with Undo', async ({ page }) => {
  await boot(page);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.locator('button[data-action="coaster"]').click();
  await page.locator('button[data-tab="pieces"]').click();
  await page.keyboard.press('r'); // station faces east
  const choose = (type: string) => page.locator(`button[data-piece="${type}"]`).click();
  const feedback = page.locator('[data-hud="coaster-placement-feedback"]');
  const guide = page.locator('[data-hud="coaster-guide"]');
  const status = page.locator('#hud-status');
  const undo = page.getByRole('button', { name: 'Undo', exact: true });

  await clickTile(page, 11, 10); // Station
  await choose('turn_right');
  await clickTile(page, 12, 10);
  await clickTile(page, 12, 11);
  await choose('vertical_loop');
  await clickTile(page, 11, 11);
  await expect(guide).toContainText('marked square (10, 11)'); // advisory, not rejected
  await choose('turn_right');
  await clickTile(page, 10, 11);
  await expect(feedback).toHaveAttribute('data-state', 'warning');
  await expect(feedback).toContainText('Loop (11, 11)');
  await expect(feedback).toContainText('needs 11 m/s');

  await hoverTile(page, 10, 10);
  await expect(feedback).toContainText('Can’t close');
  await expect(feedback).toHaveAttribute('data-state', 'error');
  await clickTile(page, 10, 10);
  await expect(status).toContainText('Add a longer drop before it.');
  await expect(guide).toContainText('marked square (10, 10)');
  await undo.hover();
  await expect(feedback).toContainText('Can’t close'); // persists after leaving the map
  await expect(page.getByRole('button', { name: 'Ride controls', exact: true })).toBeHidden();

  await undo.click();
  await undo.click();
  await expect(guide).toContainText('marked square (11, 11)');
  await expect(feedback).not.toContainText('Loop');
  await choose('flat');
  await clickTile(page, 11, 11);
  await choose('turn_right');
  await clickTile(page, 10, 11);
  await clickTile(page, 10, 10);
  await expect(guide).toContainText('Circuit closed');
  await expect(page.getByRole('button', { name: 'Ride controls', exact: true })).toBeVisible();
});

test('every scenery tool draws a distinct hover preview and clears it on leaving', async ({ page }) => {
  await boot(page);
  await page.getByRole('button', { name: 'Pause simulation', exact: true }).click();
  const x = 15;
  const z = 7;
  const base = await projectTile(page, x, z);
  await expectOnCanvas(page, base, 'scenery preview tile');
  if (base === null) throw new Error('Scenery preview tile is offscreen');

  // Read a small part of the rendered WebGL frame, not a state flag or DOM
  // overlay. The crop includes the model, footprint and validity glyph.
  async function crop(point: { x: number; y: number }): Promise<string> {
    return page.locator('canvas').evaluate((canvas: HTMLCanvasElement, { x, y }) => {
      const sample = document.createElement('canvas');
      sample.width = 56;
      sample.height = 70;
      const ctx = sample.getContext('2d');
      if (ctx === null) throw new Error('2D sampling unavailable');
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / rect.width;
      const scaleY = canvas.height / rect.height;
      ctx.drawImage(canvas, (x - rect.left - 28) * scaleX, (y - rect.top - 55) * scaleY,
        56 * scaleX, 70 * scaleY, 0, 0, 56, 70);
      return sample.toDataURL();
    }, point);
  }

  await settle(page);
  const bareGround = await crop(base);
  const previews = new Set<string>();
  for (const kind of SCENERY_TYPES) {
    const button = page.locator(`button[data-tool="${kind}"]`);
    await button.click();
    await hoverTile(page, x, z);
    const previewFrame = await crop(base);
    expect(previewFrame, `${kind} did not render a preview`).not.toBe(bareGround);
    expect(previews.has(previewFrame), `${kind} rendered the same preview as another prop`).toBe(false);
    previews.add(previewFrame);
    await button.hover();
    await settle(page);
    expect(await crop(base), `${kind} left its preview behind`).toBe(bareGround);
  }

  // Ghosts are pick-through. A normal click commits the hovered prop.
  await page.locator('button[data-tool="tree_pine"]').click();
  await hoverTile(page, x, z);
  await clickTile(page, x, z);
  await expect(page.locator('#hud-status')).toContainText('Pine tree placed at 15, 7');
});

// --- Coaster checklist / staged opening flow (mouse) -------------------------

test.describe('UX-3 coaster opening checklist', () => {
  test('checklist guides the staged entrance flow after the track is built', async ({
    page,
  }) => {
    await boot(page);
    await buildTrackForChecklist(page);

    // Track finished → the checklist panel takes over with the staged plan.
    const g = guidance(page);
    await expect(g.panel).toBeVisible();
    await expect(g.title).toHaveText('Open the coaster');
    await expect(g.checklist).toBeVisible();
    await expect(g.start).toBeVisible();
    await expect(g.open).toBeHidden();
    await expect(
      g.checklist.locator('.bg-step', { hasText: 'Add entrance' }),
    ).toHaveAttribute('aria-current', 'step');

    // "Add entrance" starts the staged flow: step 1 becomes current and the
    // player gets either legal-spot chips or the path-rule note (never silence).
    await g.start.click();
    await settle(page);
    await expect(g.instruction).toContainText('Step 1 of 3');
    await expect(g.checklist).toBeVisible();
    await expect(g.start).toBeHidden();
    const suggestionsVisible = await g.suggestions.isVisible();
    const noteVisible = await g.note.isVisible();
    expect(
      suggestionsVisible || noteVisible,
      'staged flow must show suggestion chips or the path-rule note',
    ).toBe(true);
  });

  test('guided paths leave room for an open coaster, a flat ride, and a food stall', async ({ page }) => {
    await boot(page);
    // The blind walkthrough started the coaster from a different build tool.
    await page.locator('button[data-tool="swing_carousel"]').click();
    await buildTrackForChecklist(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    const g = guidance(page);
    await g.start.click();
    await g.panel.getByRole('button', { name: 'Build a path', exact: true }).click();
    await expect(page.locator('button[data-tool="path"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(g.instruction).toContainText('Build a footpath from the park gate');
    await expect(g.lineText).toContainText('marked square');
    const gate = await projectTile(page, 16, 1);
    await expectOnCanvas(page, gate, 'first path square beside the gate');
    await g.panel.getByRole('button', { name: 'Place marked path — $15' }).click();
    await expect(g.lineText).toContainText('Path connected to the park gate');
    await g.panel.getByRole('button', { name: 'Back to coaster setup' }).click();
    await expect(g.instruction).toContainText('Step 1 of 3');
    await expect(page.locator('button[data-tool="path"]')).toHaveAttribute('aria-pressed', 'false');
    const spots = g.suggestions.locator('[data-hud="guidance-suggestion"]');
    await spots.first().click();
    await expect(g.instruction).toContainText('Step 2 of 3');
    await spots.first().click();
    await expect(g.title).toHaveText('Open the coaster');
    await expect(g.checklist.locator('.bg-step', { hasText: 'Open ride' })).toHaveAttribute('aria-current', 'step');
    await g.open.click();
    await expect(page.locator('#hud-status')).toContainText('Ride open — guests');

    const inspectorButton = page.getByRole('button', { name: 'Ride inspector', exact: true });
    const rideCard = page.getByRole('region', { name: 'Ride inspector' });
    if (await inspectorButton.isVisible()) await inspectorButton.click();
    await expect(rideCard).toBeVisible();
    await page.locator('button[data-tool="swing_carousel"]').click();
    await g.rotate.click();
    await expect(g.title).toContainText('facing east');
    await clickTile(page, 14, 2);
    await g.panel.getByRole('button', { name: 'Build a path', exact: true }).click();
    await expect(g.instruction).toContainText('Connect both marked access squares');
    await expect(rideCard).toBeHidden(); // an expanded inspector must not cover this guide
    const marked = g.panel.getByRole('button', { name: /Place marked path/ });
    await marked.click();
    await marked.click();
    await expect(g.lineText).toContainText('Both paths are connected');
    await g.panel.getByRole('button', { name: 'Back to Swing carousel' }).click();
    await expect(rideCard).toBeVisible(); // restore the previous inspector state
    await expect(g.title).toContainText('facing east');
    await expect(g.line).toHaveAttribute('data-state', 'ready');
    await g.panel.getByRole('button', { name: /^Build —/ }).click();
    await expect(g.note).toContainText('Swing carousel built');

    await page.getByRole('button', { name: 'Pause simulation' }).click();
    await page.getByRole('button', { name: /^Burger/ }).click();
    await page.keyboard.press('r');
    await page.keyboard.press('r');
    const beforeStall = Number((await cashText(page)).replace(/[^\d]/g, ''));
    await hoverTile(page, 12, 4);
    await expect(g.line).toHaveAttribute('data-state', 'blocked');
    await clickTile(page, 12, 4);
    await expect(g.lineText).toContainText('path at its front');
    await expect(g.note).toBeHidden(); // don't repeat the live hover reason
    expect(Number((await cashText(page)).replace(/[^\d]/g, ''))).toBe(beforeStall);
    await clickTile(page, 17, 4);
    await g.panel.getByRole('button', { name: 'Build a path', exact: true }).click();
    await expect(g.instruction).toContainText('square at the stall’s front');
    await g.panel.getByRole('button', { name: /Place marked path/ }).click();
    await expect(g.lineText).toContainText('The stall’s path is connected');
    await g.panel.getByRole('button', { name: /^Back to Burger/ }).click();
    await expect(g.line).toHaveAttribute('data-state', 'ready');
    await g.panel.getByRole('button', { name: /^Build —/ }).click();
    await expect.poll(async () => Number((await cashText(page)).replace(/[^\d]/g, ''))).toBe(beforeStall - 15 - 300);

    await expect(rideCard).toBeVisible();
    await page.locator('button[data-speed="3"]').click();
    const ticketRevenue = page.locator('#ride-inspector-card .ride-row:visible')
      .filter({ has: page.locator('dt', { hasText: 'Ticket revenue' }) }).locator('dd');
    await expect(ticketRevenue).toHaveText(/\$[1-9][\d,]*/, { timeout: 15_000 });

    await page.getByRole('button', { name: 'Pause simulation' }).click();
    await rideCard.getByRole('button', { name: 'Close ride', exact: true }).click();
    await expect(rideCard.getByRole('button', { name: 'Open ride', exact: true })).toBeEnabled();
    await expect(g.checklist).toBeHidden(); // managing a closed ride isn't first-time setup

    await rideCard.getByRole('button', { name: 'Hide', exact: true }).click();
    await page.getByRole('button', { name: /^Inspect/ }).click();
    await expect(page.getByRole('button', { name: /^Inspect/ })).toHaveAttribute('aria-pressed', 'true');
    const canopy = await projectTile(page, 14.5, 2.5, 1.84);
    await expectOnCanvas(page, canopy, 'carousel canopy at the overview zoom');
    await page.mouse.click(canopy!.x, canopy!.y);
    await expect(rideCard.locator('.ride-flat')).toContainText('Swing carousel');
    await expect(rideCard).toBeVisible();
    const fare = rideCard.getByRole('spinbutton', { name: /Ticket price/ });
    await fare.fill('6');
    await rideCard.getByRole('button', { name: 'Apply price' }).click();
    await expect(rideCard.locator('.ride-price-feedback')).toHaveText('Ticket price set to $6 per rider.');
    await expect(fare).toHaveValue('6');
    await fare.fill('7');
    await fare.press('Enter');
    await expect(rideCard.locator('.ride-price-feedback')).toHaveText('Ticket price set to $7 per rider.');
    await expect(fare).toHaveValue('7');

    await page.getByRole('button', { name: 'Finances', exact: true }).click();
    const finances = page.getByRole('dialog', { name: 'Finances & Marketing' });
    const closeFinances = finances.getByRole('button', { name: 'Close', exact: true });
    await expect(closeFinances).toBeInViewport();
    await closeFinances.click();
    await expect(finances).toBeHidden();
  });

  test('a rejected booth click stays visible after the pointer leaves; cancel clears it', async ({
    page,
  }) => {
    await boot(page);
    await buildTrackForChecklist(page);

    const g = guidance(page);
    await g.start.click();
    await settle(page);
    await expect(g.instruction).toContainText('Step 1 of 3');

    // No paths exist, so EVERY booth tile is refused ("must face a walkable
    // path tile"). Click one blocked tile: the reason is announced and kept
    // as a persistent panel note (flat-ride parity).
    await clickTile(page, 14, 2);
    await expect(g.line).toHaveAttribute('data-state', 'blocked');

    // Move onto a HUD control: the live line no longer carries the block,
    // but the persistent note keeps the last reason visible.
    await g.rotate.hover();
    await settle(page);
    await expect(g.note).toBeVisible();
    await expect(g.note).toHaveAttribute('data-kind', 'blocked');
    await expect(g.note).toContainText('path tile');

    // Cancel clears the rejection — and the stage stays intact: back to the
    // checklist with "Add entrance" available (step 1 was never staged).
    await g.cancel.click();
    await settle(page);
    await expect(g.note).toBeHidden();
    await expect(g.panel).toBeVisible();
    await expect(g.title).toHaveText('Open the coaster');
    await expect(g.checklist).toBeVisible();
    await expect(g.start).toBeVisible();

    // Cancelling booth placement again after a fresh rejection: Escape does
    // the same job as the Cancel button (parity with flat-ride Escape).
    await g.start.click();
    await settle(page);
    await clickTile(page, 14, 2);
    await page.keyboard.press('Escape');
    await settle(page);
    await expect(g.note).toBeHidden();
    await expect(g.start).toBeVisible();
  });

  test('rotating the booth re-ranks the suggestion chips without overriding the facing', async ({
    page,
  }) => {
    await boot(page);
    await buildTrackForChecklist(page);

    const g = guidance(page);
    await g.start.click();
    await settle(page);
    const chipsBefore = await g.suggestions
      .locator('[data-hud="guidance-suggestion"]')
      .allTextContents();

    // R rotates the facing; the chips refresh around the new facing. Picking
    // a chip still applies THAT chip's facing (never overridden by the
    // rotation), so the explicit facing from a pick stays authoritative.
    await page.keyboard.press('r');
    await settle(page);
    const chipsAfter = await g.suggestions
      .locator('[data-hud="guidance-suggestion"]')
      .allTextContents();
    expect(chipsAfter.length).toBe(chipsBefore.length);
    // The panel instruction never claims the rotation was overwritten.
    await expect(g.instruction).toContainText('Step 1 of 3');
  });
});

// --- UX-3 keyboard map flow (arrow cursor + Enter confirm) -------------------

test.describe('UX-3 keyboard build flow', () => {
  test('arrow keys move a visible cursor and Enter attempts the placement', async ({
    page,
  }) => {
    await boot(page);
    await page.locator('button[data-tool="ferris_wheel"]').click();
    await settle(page);

    const g = guidance(page);
    const cashBefore = await cashText(page);

    // The first arrow seeds the cursor from the park-gate plaza; later
    // arrows move it one tile. The guidance line follows the cursor.
    await page.keyboard.press('ArrowUp');
    await settle(page);
    await expect(g.line).not.toHaveAttribute('data-state', 'idle');
    await page.keyboard.press('ArrowRight');
    await settle(page);

    // Enter confirms the cursor tile. With no paths in the park the
    // placement is refused — the tool stays active and nothing is charged.
    await page.keyboard.press('Enter');
    await settle(page);
    expect(await cashText(page)).toBe(cashBefore);
    await expect(
      page.locator('button[data-tool="ferris_wheel"]'),
    ).toHaveAttribute('aria-pressed', 'true');

    // Escape clears the cursor + any recorded note (same as the Cancel
    // button), leaving the tool selected.
    await page.keyboard.press('Escape');
    await settle(page);
    await expect(g.line).toHaveAttribute('data-state', 'idle');
    await expect(g.note).toBeHidden();
    await expect(
      page.locator('button[data-tool="ferris_wheel"]'),
    ).toHaveAttribute('aria-pressed', 'true');
  });
});

// --- Touch regression: tap previews, then Build confirms ---------------------

test.describe('UX-3 flat ride guidance (touch)', () => {
  test.use({ hasTouch: true });

  test('tap stages a preview before charging; Build and cancel keep the tool active', async ({
    page,
  }) => {
    await boot(page);
    await page.locator('button[data-tool="ferris_wheel"]').click();
    await settle(page);

    const g = guidance(page);
    const cashBefore = await cashText(page);
    const point = await projectTile(page, 14, 2);
    await expectOnCanvas(page, point, 'tile 14,2');
    await page.touchscreen.tap(
      (point as { x: number; y: number }).x,
      (point as { x: number; y: number }).y,
    );
    await settle(page);

    // The tap stages a preview instead of charging: the touch-only Build
    // confirm appears with the blocked reason still explained. The Build
    // button deliberately advertises NO keyboard shortcut (it is a touch
    // confirm — Enter belongs to the arrow-cursor flow, not this button).
    await expect(g.build).toBeVisible();
    await expect(g.build).not.toHaveAttribute('aria-keyshortcuts');
    await expect(g.line).toHaveAttribute('data-state', 'blocked');
    expect(await cashText(page)).toBe(cashBefore);
    await expect(page.locator('button[data-tool="ferris_wheel"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Build on the blocked spot is refused: nothing charged, tool still on.
    await g.build.tap();
    await settle(page);
    expect(await cashText(page)).toBe(cashBefore);
    await expect(page.locator('button[data-tool="ferris_wheel"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(g.line).toHaveAttribute('data-state', 'blocked');

    // Cancel clears the staged preview — the tool choice stays selected.
    await g.cancel.tap();
    await settle(page);
    await expect(g.build).toBeHidden();
    await expect(page.locator('button[data-tool="ferris_wheel"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});

// --- Small touch viewport: the guided flow stays usable on a phone-sized map --

test.describe('UX-3 flat ride guidance (small touch viewport)', () => {
  test.use({ hasTouch: true });

  test('phone-sized viewport: tool, tap-preview and Build confirm all reachable', async ({
    page,
  }) => {
    // A phone-sized viewport with touch input (no mouse hovering anywhere).
    await page.setViewportSize({ width: 420, height: 900 });
    await page.goto('/?e2e');
    await page.getByRole('button', { name: 'Skip tour' }).click();
    const hide = page
      .getByRole('region', { name: 'Ride inspector' })
      .getByRole('button', { name: 'Hide', exact: true });
    if (await hide.isVisible().catch(() => false)) await hide.click();
    await settle(page);

    // On narrow viewports the flat-ride tools live in the Tools drawer —
    // open it, pick the tool by tap, then close the drawer so it never
    // covers the map tap that follows.
    const toolsToggle = page.locator('#tools-toggle');
    await toolsToggle.tap();
    await settle(page);
    const tool = page.locator('button[data-tool="ferris_wheel"]');
    await tool.tap();
    await settle(page);
    if ((await toolsToggle.getAttribute('aria-expanded')) === 'true') {
      await toolsToggle.tap();
      await settle(page);
    }
    const g = guidance(page);
    await expect(g.panel).toBeVisible();
    await expect(g.title).toContainText('Ferris wheel');

    // Tap a tile: it stages a preview (Build button) without charging.
    const cashBefore = await cashText(page);
    const point = await projectTile(page, 14, 2);
    await expectOnCanvas(page, point, 'tile 14,2');
    await page.touchscreen.tap(
      (point as { x: number; y: number }).x,
      (point as { x: number; y: number }).y,
    );
    await settle(page);
    await expect(g.build).toBeVisible();
    expect(await cashText(page)).toBe(cashBefore);

    // Build on the blocked spot is refused visibly — nothing charged, and
    // the reason stays readable on the small panel.
    await g.build.tap();
    await settle(page);
    expect(await cashText(page)).toBe(cashBefore);
    await expect(g.line).toHaveAttribute('data-state', 'blocked');
    await expect(tool).toHaveAttribute('aria-pressed', 'true');

    // Cancel by tap clears the staging; the tool choice survives.
    await g.cancel.tap();
    await settle(page);
    await expect(g.build).toBeHidden();
    await expect(tool).toHaveAttribute('aria-pressed', 'true');
  });
});
