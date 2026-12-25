import { chromium, type Browser, type Page } from '@playwright/test';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APPS, type H2HApp } from '../../src/h2h/apps';
import { applyRelease, buildApp, prepareApp, workRoot } from '../../src/h2h/prepare';
import { serveDir } from '../../src/h2h/serve';
import { solve } from './solve';

/**
 * Downloads and builds two third-party apps, so it only runs when asked:
 *   H2H_APPS=1 pnpm --filter @front-door/bench exec vitest run h2h/apps.e2e
 */
const enabled = process.env.H2H_APPS === '1';

describe.skipIf(!enabled).each(APPS.flatMap((app) => [{ app, released: false }, { app, released: true }]))(
  '$app.id released=$released',
  ({ app, released }: { app: H2HApp; released: boolean }) => {
    const dir = join(workRoot(), 'check', `${app.id}-${released ? 'release' : 'baseline'}`);
    let browser: Browser;
    let server: Awaited<ReturnType<typeof serveDir>>;

    beforeAll(async () => {
      if (!existsSync(join(dir, app.outDir, 'index.html'))) {
        rmSync(dir, { recursive: true, force: true });
        await prepareApp(app, dir);
        if (released) expect((await applyRelease(app, dir)).conflicts).toEqual([]);
        const built = await buildApp(app, dir);
        expect(built.ok, built.log.slice(-1500)).toBe(true);
      }
      server = await serveDir(join(dir, app.outDir));
      browser = await chromium.launch();
    }, 900_000);
    afterAll(async () => {
      await browser?.close();
      await server?.close();
    });

    const open = async (): Promise<Page> => {
      const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
      page.setDefaultTimeout(10_000);
      await app.seed(page);
      await page.goto(server.url + app.startPath);
      await app.ready(page);
      return page;
    };

    it('two fresh loads give deep-equal snapshots', async () => {
      const [a, b] = await Promise.all([open(), open()]);
      const [sa, sb] = [await app.snapshot(a), await app.snapshot(b)];
      expect(Object.values(sa).flat().length).toBeGreaterThan(5);
      expect(sa).toEqual(sb);
    }, 60_000);

    it.concurrent.each(app.tasks)('$id can be done by hand, and the check agrees', async (task) => {
      const page = await open();
      const before = await app.snapshot(page);
      const text = await solve(app, task, page, released);
      await page.waitForTimeout(app.settleMs);
      expect(task.check(before, await app.snapshot(page), text)).toEqual({ success: true, collateral: [] });
      await page.context().close();
    }, 60_000);
  },
);
