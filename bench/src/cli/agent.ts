/**
 * Live run: Claude books a flight on SkyBook through Frontdoor's generated tools.
 *
 *   pnpm --filter sample-flights build && pnpm --filter sample-flights preview   # in one terminal
 *   pnpm --filter @front-door/bench agent [frontdoor|baseline-html|baseline-aria]  # in another
 *
 * Credentials: `ant auth login` or ANTHROPIC_API_KEY. The payment approval is
 * answered by FRONTDOOR_APPROVE=yes|no (default: no, i.e. the human declines).
 */
import Anthropic from '@anthropic-ai/sdk';
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { FrontdoorManifest } from '@front-door/core';
import { runAgent } from '../agent';
import { createPlaywrightHost } from '../playwright-host';
import { createScrapingHost } from '../baseline-host';
import { BOOKING_TASK } from '../task';

async function main() {
  const base = process.env.SKYBOOK_URL ?? 'http://localhost:4173';
  const manifest = (await (await fetch(`${base}/.well-known/frontdoor/manifest.json`)).json()) as FrontdoorManifest;
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(base);
  await page.waitForFunction(() => !!(window as unknown as { __frontdoor?: unknown }).__frontdoor);

  const kind = process.argv[2] ?? 'frontdoor';
  const host =
    kind === 'frontdoor'
      ? createPlaywrightHost({ page, manifest, approve: () => process.env.FRONTDOOR_APPROVE === 'yes' })
      : createScrapingHost(page, kind === 'baseline-aria' ? 'aria' : 'html');
  const client = new Anthropic();
  const started = Date.now();
  const result = await runAgent({
    create: (p) => client.beta.messages.create(p),
    host,
    maxTurns: 60,
    task: BOOKING_TASK,
    onTurn: (n, m) => console.log(`turn ${n}: ${m.stop_reason} ${m.content.filter((b) => b.type === 'tool_use').map((b) => b.name).join(',')}`),
  });
  const out = { agent: kind, model: 'claude-opus-5-5', ms: Date.now() - started, finalUrl: page.url(), ...result, messages: undefined };
  console.log(JSON.stringify(out, null, 2));
  mkdirSync('results', { recursive: true });
  writeFileSync(`results/${kind}-${started}.json`, JSON.stringify({ ...out, transcript: result.messages }, null, 2));
  await browser.close();
}

void main();
