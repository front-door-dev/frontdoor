import { test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FrontdoorManifest } from '@front-door/core';
import {
  TASKS,
  createPlaywrightHost,
  createScrapingHost,
  liveModel,
  meter,
  renderMarkdown,
  renderSvg,
  runAgent,
  scriptedBaseline,
  scriptedFrontdoor,
  summarize,
  type BookingTask,
  type CreateMessage,
  type RunRecord,
  type ToolHost,
} from '@front-door/bench';

/**
 * Frontdoor vs scraping agents on SkyBook.
 *   pnpm bench                       scripted trajectories, estimated tokens (free, deterministic)
 *   BENCH_MODE=live BENCH_RUNS=20    real Claude runs (needs credentials; costs money)
 */
const MODE = process.env.BENCH_MODE === 'live' ? 'live' : 'scripted';
const RUNS = Number(process.env.BENCH_RUNS ?? (MODE === 'live' ? 20 : 1));
const ARMS = (process.env.BENCH_ARMS ?? 'frontdoor,baseline-aria,baseline-html').split(',');
const OUT = MODE === 'live' ? join('..', '..', 'bench', 'results', `live-${Date.now()}`) : join('..', '..', 'docs', 'benchmark');

const records: RunRecord[] = [];

for (const arm of ARMS) {
  for (const task of TASKS) {
    for (let i = 0; i < RUNS; i++) {
      test(`${arm} · ${task.id} · #${i + 1}`, async ({ page, request }) => {
        const manifest = (await (await request.get('/.well-known/frontdoor/manifest.json')).json()) as FrontdoorManifest;
        await page.goto('/');
        await page.waitForFunction(() => !!(window as unknown as { __frontdoor?: unknown }).__frontdoor);
        const host: ToolHost =
          arm === 'frontdoor'
            ? createPlaywrightHost({ page, manifest, approve: () => true })
            : createScrapingHost(page, arm === 'baseline-html' ? 'html' : 'aria');
        const model: CreateMessage = MODE === 'live' ? liveModel() : arm === 'frontdoor' ? scriptedFrontdoor(task) : scriptedBaseline(task);
        const m = meter(model);
        const started = Date.now();
        const r = await runAgent({ create: m.create, host, task: task.prompt, maxTurns: 60 });
        // The booking request may still be in flight when the agent stops.
        const success = await page.waitForURL(/\/confirmation\/BK-[A-Z0-9]{6}$/, { timeout: 5000 }).then(() => true, () => false);
        if (!success) console.log(`FAILED ${arm} ${task.id} at ${page.url()}: ${JSON.stringify(r.toolCalls.filter((c) => c.isError))} last: ${r.finalText.slice(0, 200)}`);
        records.push({
          arm,
          task: task.id,
          success,
          turns: r.turns,
          ms: Date.now() - started,
          tokens: MODE === 'live' ? r.usage : { input: m.estimatedInput, output: m.estimatedOutput, cacheRead: 0, cacheWrite: 0 },
          estimated: MODE !== 'live',
        });
      });
    }
  }
}

test.afterAll(() => {
  if (!records.length) return;
  const rows = summarize(records);
  mkdirSync(OUT, { recursive: true });
  const describe = (t: BookingTask) => `\`${t.id}\`: ${t.prompt.split('. Traveler')[0]}.`;
  const date = MODE === 'live' ? new Date().toISOString().slice(0, 10) : 'reproducible';
  writeFileSync(join(OUT, 'report.md'), renderMarkdown(rows, { mode: MODE, date, model: MODE === 'live' ? 'claude-opus-5-5' : 'scripted', tasks: TASKS.map(describe) }));
  writeFileSync(join(OUT, 'report.svg'), renderSvg(rows));
  writeFileSync(join(OUT, 'runs.json'), JSON.stringify(records.map(({ ms, ...r }) => (MODE === 'live' ? { ms, ...r } : r)), null, 2) + '\n');
  console.log(rows.map((r) => `${r.arm}: ${r.medianTotal} tokens (${r.ratio.toFixed(1)}×), success ${Math.round(r.successRate * 100)}%`).join('\n'));
});
