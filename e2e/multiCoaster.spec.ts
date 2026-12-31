/**
 * CoasterForge — multi-coaster park playthrough coverage.
 *
 * Verifies the player-facing fleet flow selected after the novice report
 * "I don't seem to be able to place a second coaster": a second blueprint
 * starts a fresh draft without clearing the first circuit, both coasters stay
 * listed in the builder switcher, Inspect selects the clicked coaster, and
 * Save → reload → Load restores both coasters.
 */

import { test, expect, type Page } from '@playwright/test';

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

async function projectTile(
  page: Page,
  x: number,
  z: number,
  heightOffset = 0,
): Promise<{ x: number; y: number } | null> {
  return page.evaluate(
    ({ x, z, heightOffset }) => {
      const seam = (window as unknown as {
        __coasterforge?: {
          projectTile(x: number, z: number, heightOffset: number): { x: number; y: number } | null;
        };
      }).__coasterforge;
      if (seam === undefined) {
        throw new Error('__coasterforge projection seam missing — load /?e2e');
      }
      return seam.projectTile(x, z, heightOffset);
    },
    { x, z, heightOffset },
  );
}

/** Count violet selection pixels near a track tile in the actual rendered frame. */
async function violetNearTrack(page: Page, x: number, z: number): Promise<number> {
  const point = await projectTile(page, x, z, 0.5);
  if (point === null) return 0;
  return page.locator('canvas').evaluate((canvas: HTMLCanvasElement, { x, y }) => {
    const sample = document.createElement('canvas');
    sample.width = 48;
    sample.height = 40;
    const ctx = sample.getContext('2d');
    if (ctx === null) throw new Error('2D sampling unavailable');
    const rect = canvas.getBoundingClientRect();
    const sx = canvas.width / rect.width;
    const sy = canvas.height / rect.height;
    ctx.drawImage(canvas, (x - rect.left - 24) * sx, (y - rect.top - 20) * sy,
      48 * sx, 40 * sy, 0, 0, 48, 40);
    const { data } = ctx.getImageData(0, 0, 48, 40);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (r > 120 && b > 155 && r - g > 22 && b - r > 20) count++;
    }
    return count;
  }, point);
}

async function boot(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?e2e');
  const skip = page.getByRole('button', { name: 'Skip tour' });
  if (await skip.isVisible().catch(() => false)) await skip.click();
  const hide = page
    .getByRole('region', { name: 'Ride inspector' })
    .getByRole('button', { name: 'Hide', exact: true });
  if (await hide.isVisible().catch(() => false)) await hide.click();
  await settle(page);
}

async function placeBlueprintAtVisibleTile(
  page: Page,
  blueprintId: string,
  xs: readonly number[],
  ys: readonly number[],
): Promise<string> {
  const button = page.locator(`button[data-blueprint="${blueprintId}"]`);
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  const guide = page.locator('[data-hud="coaster-guide"]');
  let placement: { x: number; y: number } | undefined;
  scan: for (const y of ys) {
    for (const x of xs) {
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
  expect(placement, `No legal tile found for ${blueprintId}`).toBeDefined();
  await page.mouse.click(placement!.x, placement!.y);
  await settle(page);
  const status = page.locator('#hud-status');
  await expect(status).toHaveText(/built at \d+, \d+ facing north — \$[\d,]+ charged\.$/);
  return (await status.textContent()) ?? '';
}

async function placeTwoCoasters(page: Page): Promise<{ first: string; second: string }> {
  await page.locator('button[data-action="coaster"]').click();
  await expect(page.locator('button[data-tab="blueprints"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const first = await placeBlueprintAtVisibleTile(
    page,
    'meadow_runner',
    [300, 360, 420, 480, 540, 600, 660, 720, 780, 840, 880],
    [240, 280, 320, 360, 400, 440],
  );
  await expect(page.locator('#hud-coaster-select option')).toHaveText([
    'Coaster 1 — Booths needed',
  ]);

  await page.locator('button[data-action="new-coaster"]').click();
  await expect(page.locator('#hud-status')).toHaveText(
    'Started Coaster 2 — 1 existing coaster stays in the park.',
  );
  await expect(page.locator('#hud-coaster-select option')).toHaveText([
    'Coaster 1 — Booths needed',
    'Coaster 2 — Empty',
  ]);

  const second = await placeBlueprintAtVisibleTile(
    page,
    'twin_dropper',
    [720, 760, 800, 840, 880, 660, 620, 580],
    [300, 340, 380, 420, 460, 260, 500],
  );
  await expect(page.locator('#hud-coaster-select option')).toHaveText([
    'Coaster 1 — Booths needed',
    'Coaster 2 — Booths needed',
  ]);
  const panelFits = await page.locator('#hud-coaster-panel').evaluate(
    (panel) => panel.scrollHeight <= panel.clientHeight + 1,
  );
  expect(panelFits).toBe(true);
  return { first, second };
}

test('places a second coaster beside the first, switches between them, and Inspect picks the clicked circuit', async ({ page }) => {
  await boot(page);
  const { second } = await placeTwoCoasters(page);

  // Switch back to Coaster 1 via the builder switcher; the closed guide
  // offers Ride controls and New coaster without mentioning Clear.
  const switcher = page.locator('#hud-coaster-select');
  await switcher.selectOption('1');
  await expect(page.locator('#hud-status')).toHaveText('Switched to Coaster 1.');
  await expect(switcher).toHaveValue('1');
  await expect(page.locator('[data-hud="coaster-guide"]')).toContainText(
    'open it with Ride controls, or build another with New coaster',
  );
  await expect(page.locator('button[data-action="clear"]')).toBeVisible();

  // Switching back to Coaster 2 keeps the first circuit intact.
  await switcher.selectOption('2');
  await expect(page.locator('#hud-status')).toHaveText('Switched to Coaster 2.');
  await expect(switcher).toHaveValue('2');

  // Inspect on the second coaster's track selects it, even when Coaster 1 was
  // active. Parse the anchor tile from the second build status.
  await switcher.selectOption('1');
  await expect(page.locator('#hud-status')).toHaveText('Switched to Coaster 1.');
  await page.locator('button[data-tool="inspect"]').click();
  const match = /built at (\d+), (\d+)/.exec(second);
  expect(match, `Could not parse build tile from: ${second}`).not.toBeNull();
  const point = await projectTile(page, Number(match![1]), Number(match![2]));
  expect(point).not.toBeNull();
  const canvasAtPoint = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.tagName ?? 'NONE',
    point as { x: number; y: number },
  );
  expect(canvasAtPoint).toBe('CANVAS');
  await page.mouse.click(point!.x, point!.y);
  await settle(page);
  await expect(page.locator('#hud-status')).toHaveText('Switched to Coaster 2.');
  const inspector = page.getByRole('region', { name: 'Ride inspector' });
  await expect(inspector).toBeVisible();

  // The park itself identifies the selected circuit, not just the dropdown.
  await page.getByRole('button', { name: 'Pause simulation', exact: true }).click();
  const x = Number(match![1]);
  const z = Number(match![2]);
  await settle(page, 24);
  const highlighted = await violetNearTrack(page, x, z);
  await inspector.getByRole('button', { name: 'Hide', exact: true }).click();
  await settle(page);
  const unhighlighted = await violetNearTrack(page, x, z);
  expect(highlighted - unhighlighted).toBeGreaterThan(5);

  // Reopening the builder shows the switcher on Coaster 2 with both circuits.
  await page.locator('button[data-action="coaster"]').click();
  await expect(switcher).toHaveValue('2');
  await expect(page.locator('#hud-coaster-select option')).toHaveText([
    'Coaster 1 — Booths needed',
    'Coaster 2 — Booths needed',
  ]);
});

test('saves and loads both coasters without merging them', async ({ page }) => {
  await boot(page);
  await placeTwoCoasters(page);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await download;
  await expect(page.locator('#hud-status')).toContainText('Park saved');

  // Fresh page load in the same browser context keeps localStorage (the
  // browser slot) but resets all in-memory park state.
  await page.reload();
  const skip = page.getByRole('button', { name: 'Skip tour' });
  if (await skip.isVisible().catch(() => false)) await skip.click();
  await page.getByRole('button', { name: 'Load', exact: true }).click();
  await page.getByRole('button', { name: 'Load browser save', exact: true }).click();
  await expect(page.locator('#hud-status')).toContainText('Park loaded');

  await page.locator('button[data-action="coaster"]').click();
  await expect(page.locator('#hud-coaster-select')).toHaveValue('2');
  await expect(page.locator('#hud-coaster-select option')).toHaveText([
    'Coaster 1 — Booths needed',
    'Coaster 2 — Booths needed',
  ]);
});
