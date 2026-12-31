import { test, expect } from '@playwright/test';

test.describe('CoasterForge WebGL & HUD Smoke Tests', () => {
  test('picks terrain across the map and keeps desktop inspector content in bounds', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const failedResponses: string[] = [];
    page.on('response', (response) => {
      if (response.status() >= 400) failedResponses.push(response.url());
    });
    await page.goto('/');
    await expect(page.locator('link[rel~="icon"]')).toHaveAttribute('href', /^data:image\/svg\+xml/);
    await page.getByRole('button', { name: 'Skip tour' }).click();
    const inspector = page.getByRole('region', { name: 'Ride inspector' });
    const booths = inspector.getByRole('heading', { name: 'Entrance & exit' });
    await booths.scrollIntoViewIfNeeded();
    await expect(booths).toBeInViewport();
    expect(await inspector.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await inspector.getByRole('button', { name: 'Hide', exact: true }).click();

    const tool = page.getByRole('button', { name: 'Raise $20', exact: true });
    await tool.click();
    await expect(tool).toHaveAttribute('aria-pressed', 'true');
    const status = page.locator('#hud-status');
    const cash = page.locator('[data-hud="hud-cash-label"]');
    const tiles = new Set<string>();
    for (const [i, [x, y]] of [[520, 310], [581, 350], [620, 360], [690, 380], [750, 369]].entries()) {
      await page.mouse.click(x, y);
      await expect(cash).toHaveText(`$${(10_000 - (i + 1) * 20).toLocaleString('en-US')}`);
      await expect(status).toHaveText(/^Raised.*brush at \d+, \d+ for \$20\.$/);
      tiles.add((await status.textContent())!);
    }
    expect(tiles.size).toBeGreaterThanOrEqual(3);
    expect(failedResponses).toEqual([]);
  });

  test('uses the entrance deck level and explains an occupied path tile', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Skip tour' }).click();
    await page.getByRole('region', { name: 'Ride inspector' })
      .getByRole('button', { name: 'Hide', exact: true }).click();
    await page.locator('button[data-tool="path"]').click();
    const deck = page.locator('[data-hud="path-lift"]');
    const status = page.locator('#hud-status');
    const cash = page.locator('[data-hud="hud-cash-label"]');
    await expect(deck).toHaveText('L3');
    // Clear plaza tile (16, 6), with the default camera at this viewport.
    await page.mouse.click(652, 237);
    await expect(status).toContainText('Footpath deck L3 built at 16, 6 for $15.');
    await expect(cash).toHaveText('$9,985');
    await page.keyboard.press('PageDown');
    await expect(deck).toHaveText('L2');
    await page.mouse.click(652, 237);
    await expect(status).toContainText('already a footpath there');
    await expect(cash).toHaveText('$9,985');
  });

  test('opens ride controls from a completed blueprint without Escape', async ({ page }) => {
    // Use a roomy desktop here; the separate mobile test covers the compact HUD.
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Skip tour' }).click();
    await page.locator('button[data-action="coaster"]').click();
    await page.locator('button[data-tab="blueprints"]').click();
    await page.locator('button[data-blueprint="meadow_runner"]').click();
    const status = page.locator('#hud-status');
    await expect(status).toContainText('Meadow Runner selected');

    // Font and HUD dimensions vary by runner. Use the player's live placement
    // preview to find a legal tile that isn't covered by an overlay.
    const guide = page.locator('[data-hud="coaster-guide"]');
    let placement: { x: number; y: number } | undefined;
    const sampled: string[] = [];
    for (const y of [308, 350, 400, 450]) {
      for (const x of [575, 650, 725, 800, 875, 950, 1025, 1100]) {
        const target = await page.evaluate(({ x, y }) => {
          const el = document.elementFromPoint(x, y);
          return el?.closest('.hud-bar')?.className ?? el?.tagName;
        }, { x, y });
        if (target !== 'CANVAS') {
          sampled.push(`${x},${y}: ${target}`);
          continue;
        }
        await page.mouse.move(x, y);
        await page.evaluate(() => new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }));
        const preview = await guide.textContent();
        if (preview?.includes('Ready to place')) {
          placement = { x, y };
          break;
        }
        sampled.push(`${x},${y}: ${preview}`);
      }
      if (placement) break;
    }
    expect(placement, `No legal blueprint tile found:\n${sampled.join('\n')}`).toBeDefined();
    await page.mouse.click(placement!.x, placement!.y);
    await expect(status).toHaveText(/^Meadow Runner built at \d+, \d+ facing north — \$1,530 charged\.$/);
    const controls = page.getByRole('button', { name: 'Ride controls', exact: true });
    await controls.focus();
    await page.keyboard.press('Enter');
    const inspector = page.getByRole('region', { name: 'Ride inspector' });
    await expect(inspector).toBeVisible();
    await expect(inspector).toBeFocused();
    await expect(page.getByRole('button', { name: 'Place booths', exact: true })).toBeVisible();
  });

  test('keeps the desktop coaster builder beside the park while choosing a placement', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Skip tour' }).click();
    await page.locator('button[data-action="coaster"]').click();
    await page.locator('button[data-blueprint="twin_dropper"]').click();
    await page.mouse.move(640, 400);

    const layout = await page.evaluate(() => {
      const panel = document.querySelector('#hud-coaster-panel') as HTMLElement;
      const top = document.querySelector('#hud-top')!.getBoundingClientRect();
      const dock = document.querySelector('#hud-bottom')!.getBoundingClientRect();
      const rect = panel.getBoundingClientRect();
      const controls = [...panel.querySelectorAll<HTMLElement>('button')]
        .filter((button) => button.getClientRects().length > 0)
        .map((button) => button.getBoundingClientRect());
      return {
        width: rect.width,
        height: rect.height,
        left: rect.left,
        right: rect.right,
        belowTop: rect.top >= top.bottom,
        aboveDock: rect.bottom <= dock.top,
        contentFits: panel.scrollHeight <= panel.clientHeight + 1,
        controlsWithinPanel: controls.every(
          (box) => box.top >= rect.top && box.bottom <= rect.bottom,
        ),
        center: document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.tagName,
        overflowX: document.documentElement.scrollWidth > innerWidth,
      };
    });
    expect(layout.width).toBe(352);
    expect(layout.left).toBe(1280 - 12 - 352);
    expect(layout.right).toBe(1280 - 12);
    expect(layout.belowTop).toBe(true);
    expect(layout.aboveDock).toBe(true);
    expect(layout.contentFits).toBe(true);
    expect(layout.controlsWithinPanel).toBe(true);
    expect(layout.center).toBe('CANVAS');
    expect(layout.overflowX).toBe(false);
    expect(layout.height).toBeLessThanOrEqual(380);
    await expect(page.locator('button[data-blueprint="twin_dropper"]'))
      .toHaveAttribute('aria-pressed', 'true');
  });

  test('keeps the finished-coaster guide and Ride controls apart on desktop', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Skip tour' }).click();
    await page.locator('button[data-action="coaster"]').click();
    await page.locator('button[data-tab="blueprints"]').click();
    await page.locator('button[data-blueprint="meadow_runner"]').click();

    const hint = page.locator('[data-hud="coaster-guide"]');
    let placement: { x: number; y: number } | undefined;
    scan: for (const y of [220, 260, 300, 340, 380, 420]) {
      for (const x of [300, 400, 500, 600, 700, 800, 850]) {
        const tag = await page.evaluate(
          ({ x, y }) => document.elementFromPoint(x, y)?.tagName ?? 'NONE',
          { x, y },
        );
        if (tag !== 'CANVAS') continue;
        await page.mouse.move(x, y);
        await page.evaluate(() => new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }));
        if (((await hint.textContent()) ?? '').includes('Ready to place')) {
          placement = { x, y };
          break scan;
        }
      }
    }
    expect(placement, 'No legal blueprint tile found').toBeDefined();
    await page.mouse.click(placement!.x, placement!.y);

    const guide = page.locator('.build-guidance');
    const controls = page.getByRole('button', { name: 'Ride controls', exact: true });
    await expect(guide).toBeVisible();
    await expect(page.locator('[data-hud="guidance-title"]')).toHaveText('Open the coaster');
    await expect(controls).toBeVisible();
    await expect(controls).toBeInViewport();
    const layout = await page.evaluate(() => {
      const panel = document.querySelector('#hud-coaster-panel') as HTMLElement;
      const guidance = document.querySelector('.build-guidance')!.getBoundingClientRect();
      const rect = panel.getBoundingClientRect();
      return {
        overlap:
          guidance.left < rect.right &&
          guidance.right > rect.left &&
          guidance.top < rect.bottom &&
          guidance.bottom > rect.top,
        panelFits: panel.scrollHeight <= panel.clientHeight + 1,
      };
    });
    expect(layout).toEqual({ overlap: false, panelFits: true });
  });

  test('keeps the mobile map usable with the blueprint picker open', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Skip tour' }).click();

    const layout = () => page.evaluate(() => {
      const top = document.querySelector('#hud-top')!.getBoundingClientRect();
      const bottom = document.querySelector('#hud-bottom')!.getBoundingClientRect();
      return {
        overlap: top.bottom > bottom.top,
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
        center: document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.tagName,
      };
    });
    const usable = { overlap: false, horizontalOverflow: false, center: 'CANVAS' };
    await expect.poll(layout).toEqual(usable);
    await page.locator('button[data-action="coaster"]').click();
    await page.locator('button[data-tab="blueprints"]').click();
    const blueprints = page.locator('button[data-blueprint]');
    await expect(blueprints).toHaveCount(4);
    for (const blueprint of await blueprints.all()) {
      await blueprint.click();
      await expect(blueprint).toHaveAttribute('aria-pressed', 'true');
      expect((await blueprint.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    const rotateIcon = page.locator('[data-action="blueprint-rotate"] .icon');
    await expect(rotateIcon).toHaveCSS('width', '18px');
    await expect.poll(layout).toEqual(usable);
  });
  test('shows onboarding on first launch and remembers dismissal', async ({ page }) => {
    await page.goto('/');
    const guide = page.getByRole('region', { name: 'CoasterForge onboarding guide' });
    await expect(guide).toBeVisible();
    await guide.getByRole('button', { name: 'Skip tour' }).click();
    await expect(guide).toBeHidden();

    await page.reload();
    await expect(page.locator('canvas')).toBeVisible();
    await expect(guide).toBeHidden();
  });

  test('renders 3D WebGL scene without runtime errors and responds to HUD clicks', async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');

    const canvas = page.locator('canvas').first();
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(800);
    expect(box!.height).toBeGreaterThan(500);

    await page.waitForTimeout(500);

    const hasRenderedPixels = await page.evaluate(() => {
      const c = document.querySelector('canvas');
      if (!c) return false;
      const probe = document.createElement('canvas');
      probe.width = 64;
      probe.height = 64;
      const ctx = probe.getContext('2d');
      if (!ctx) return false;
      ctx.drawImage(c, 0, 0, 64, 64);
      const data = ctx.getImageData(0, 0, 64, 64).data;
      let nonUniformPixels = 0;
      const r0 = data[0], g0 = data[1], b0 = data[2];
      for (let i = 4; i < data.length; i += 4) {
        if (Math.abs(data[i] - r0) > 5 || Math.abs(data[i + 1] - g0) > 5 || Math.abs(data[i + 2] - b0) > 5) {
          nonUniformPixels++;
        }
      }
      return nonUniformPixels > 50;
    });

    expect(hasRenderedPixels).toBe(true);
    await expect(page.locator('body')).toContainText('$');

    const buttons = page.locator('button');
    expect(await buttons.count()).toBeGreaterThanOrEqual(3);
    await buttons.nth(1).click();
    await canvas.click({ position: { x: 640, y: 360 } });
    await page.waitForTimeout(150);

    await page.locator('button[data-action="coaster"]').click();
    const blueprintsTab = page.locator('button[data-tab="blueprints"]');
    await expect(blueprintsTab).toBeVisible();
    await blueprintsTab.click();
    await expect(page.locator('button[data-blueprint]:visible')).toHaveCount(4);

    await page.screenshot({ path: 'e2e/last-render.png' });
    expect(pageErrors, `Uncaught page errors: ${pageErrors.join('; ')}`).toEqual([]);
    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
  });
});
