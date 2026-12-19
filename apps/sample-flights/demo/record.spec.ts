import { test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { FrontdoorManifest } from '@front-door/core';
import {
  TASKS,
  createPlaywrightHost,
  createScrapingHost,
  meter,
  runAgent,
  scriptedBaseline,
  scriptedFrontdoor,
  type CreateMessage,
} from '@front-door/bench';

/**
 * Records each agent booking the same flight, with an on-page label and a live
 * (estimated) token counter, then stacks the two takes side by side with ffmpeg
 * if it is installed. Output: demo-out/ (git-ignored).
 */
const OUT = resolve('..', '..', 'demo-out');
const task = TASKS[0]!;

async function overlay(page: Page, label: string, tokens: number) {
  await page.evaluate(
    ([l, t]) => {
      let el = document.getElementById('fd-demo-hud');
      if (!el) {
        el = document.createElement('div');
        el.id = 'fd-demo-hud';
        el.setAttribute('data-frontdoor-ignore', '');
        el.setAttribute('aria-hidden', 'true');
        el.style.cssText =
          'position:fixed;left:0;right:0;bottom:0;z-index:99999;padding:14px 20px;background:#111827;color:#fff;font:600 22px system-ui;display:flex;justify-content:space-between;pointer-events:none';
        document.body.appendChild(el);
      }
      el.innerHTML = `<span>${l}</span><span style="font-family:ui-monospace,monospace">${Number(t).toLocaleString('en-US')} est. tokens</span>`;
    },
    [label, tokens] as const,
  );
}

function paced(create: CreateMessage, page: Page, label: string, delayMs: number) {
  const m = meter(create);
  const wrapped: CreateMessage = async (p) => {
    const res = await m.create(p);
    await overlay(page, label, m.estimatedInput).catch(() => undefined);
    await page.waitForTimeout(delayMs);
    return res;
  };
  return wrapped;
}

const takes: Record<string, string> = {};

test.afterEach(async ({ page }, info) => {
  const video = page.video();
  await page.close();
  if (video) takes[info.title] = await video.path();
});

test('scraping', async ({ page }) => {
  await page.goto('/');
  await overlay(page, 'Scraping agent (accessibility tree)', 0);
  await runAgent({ create: paced(scriptedBaseline(task), page, 'Scraping agent (accessibility tree)', 250), host: createScrapingHost(page, 'aria'), task: task.prompt, maxTurns: 40 });
  await page.waitForURL(/confirmation/);
  await page.waitForTimeout(2500);
});

test('frontdoor', async ({ page, request }) => {
  const manifest = (await (await request.get('/.well-known/frontdoor/manifest.json')).json()) as FrontdoorManifest;
  await page.goto('/');
  await page.waitForFunction(() => !!(window as unknown as { __frontdoor?: unknown }).__frontdoor);
  await overlay(page, 'Frontdoor agent', 0);
  const host = createPlaywrightHost({
    page,
    manifest,
    approve: async () => {
      await page.waitForTimeout(1500); // let the viewer read the approval dialog
      return true;
    },
  });
  await runAgent({ create: paced(scriptedFrontdoor(task), page, 'Frontdoor agent', 700), host, task: task.prompt });
  await page.waitForURL(/confirmation/);
  await page.waitForTimeout(2500);
});

test.afterAll(() => {
  mkdirSync(OUT, { recursive: true });
  const left = join(OUT, 'scraping.webm');
  const right = join(OUT, 'frontdoor.webm');
  if (takes.scraping) copyFileSync(takes.scraping, left);
  if (takes.frontdoor) copyFileSync(takes.frontdoor, right);
  if (!existsSync(left) || !existsSync(right)) return;
  try {
    // Pad the shorter take with its last frame, then stack left|right for the longer take's length.
    const len = (f: string) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());
    const duration = Math.max(len(left), len(right)).toFixed(2);
    execFileSync('ffmpeg', [
      '-y', '-loglevel', 'error', '-i', left, '-i', right,
      '-filter_complex', '[0:v]tpad=stop_mode=clone:stop_duration=60[l];[1:v]tpad=stop_mode=clone:stop_duration=60[r];[l][r]hstack=inputs=2,format=yuv420p[v]',
      '-map', '[v]', '-t', duration, '-r', '30', join(OUT, 'split-screen-rough.mp4'),
    ]);
  } catch (e) {
    console.log(`ffmpeg not available or failed; raw takes are in ${OUT}: ${(e as Error).message.split('\n')[0]}`);
  }
});
