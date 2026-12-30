import { test, expect } from '@playwright/test';

test.describe('CoasterForge WebGL & HUD Smoke Tests', () => {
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
