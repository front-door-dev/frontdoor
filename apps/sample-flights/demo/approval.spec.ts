import { test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { TASKS, TRAVELER } from '@front-door/bench';

/**
 * Still of the real approval dialog for the promo video: drives the app through
 * its Frontdoor tools up to the guarded "confirm_and_pay" call, then screenshots
 * the dialog. Also writes where "Allow" sits, as a fraction of the image, so the
 * promo's cursor clicks the right spot. Output: demo-out/approval.png + approval.json.
 */
const OUT = resolve('..', '..', 'demo-out');
const task = TASKS[0]!;
const W = 1500;
const H = 900;

test.use({ viewport: { width: W, height: H }, video: 'off' });

test('approval-still', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as { __frontdoor?: unknown }).__frontdoor);
  await page.evaluate(
    async ({ t, traveler }) => {
      const fd = (window as unknown as { __frontdoor: { callTool(n: string, a?: object): Promise<{ content: string; diff: unknown }> } }).__frontdoor;
      await fd.callTool('search_flights', { from: t.from, to: t.to, date: t.date, passengers: t.passengers });
      const f = await fd.callTool('apply_filters', { sort: 'price', maxStops: '0', maxPrice: '', airlines: [] });
      const key = /view_details"[^{]*\{"key":"([^"]+)"/.exec(JSON.stringify(f))![1];
      await fd.callTool('view_details', { key });
      await fd.callTool('set_fare', { key: t.fare });
      await fd.callTool('continue_to_checkout');
      await fd.callTool('review_booking', traveler);
      void fd.callTool('confirm_and_pay'); // waits on the approval dialog
    },
    { t: task, traveler: TRAVELER },
  );
  const allow = page.getByRole('button', { name: 'Allow' });
  await allow.waitFor();
  await page.waitForTimeout(400);
  const box = (await allow.boundingBox())!;
  mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: join(OUT, 'approval.png') });
  writeFileSync(join(OUT, 'approval.json'), JSON.stringify({ x: (box.x + box.width / 2) / W, y: (box.y + box.height / 2) / H }));
  await allow.click();
  await page.waitForURL(/confirmation/);
});
