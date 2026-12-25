import { chromium, type Browser, type Page } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CreateMessage } from '../../src/agent';
import type { H2HApp, Snapshot } from '../../src/h2h/apps';
import { costUsd } from '../../src/h2h/price';
import { classify, planPhase, readRuns, runOne, runPhase, type H2HRun, type Measured, type PlannedRun } from '../../src/h2h/run';

let work: string;
let out: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'h2h-run-'));
  out = join(work, 'runs.jsonl');
  process.env.H2H_WORK = work;
});
afterEach(() => {
  delete process.env.H2H_WORK;
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
});

const measured = (o: Partial<Measured> = {}): Measured => ({
  success: true, collateral: [], approvals: 0, ungated: false, turns: 3, failedCalls: 0, ms: 10, usd: 1,
  tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ...o,
});
const create = (async () => { throw new Error('not used'); }) as CreateMessage;

describe('planPhase', () => {
  it('returns 15, 300, 180 and 120 runs, all different', () => {
    const sizes = (['pilot', 'reliability', 'drift-untouched', 'drift-repaired'] as const).map((p) => {
      const runs = planPhase(p);
      expect(new Set(runs.map((r) => JSON.stringify(r))).size).toBe(runs.length);
      return runs.length;
    });
    expect(sizes).toEqual([15, 300, 180, 120]);
  });

  it('interleaves arms, keeps the pilot to bulletproof, and never repairs Frontdoor', () => {
    expect(new Set(planPhase('pilot').slice(0, 3).map((r) => r.arm)).size).toBe(3);
    expect(new Set(planPhase('pilot').map((r) => r.app))).toEqual(new Set(['bulletproof']));
    expect(planPhase('drift-repaired').some((r) => r.arm === 'frontdoor')).toBe(false);
    expect(planPhase('reliability').filter((r) => r.arm === 'aria')).toHaveLength(30);
  });
});

describe('runPhase', () => {
  it('costUsd for 1M of each kind is 4 + 20 + 0.20 + 5', () => {
    expect(costUsd({ input: 1e6, output: 1e6, cacheRead: 1e6, cacheWrite: 1e6 })).toBeCloseTo(29.2);
  });

  it('after a crash, skips finished runs and counts their spend toward the cap', async () => {
    let n = 0;
    const crashing = async () => {
      if (++n === 4) throw new Error('network down');
      return measured();
    };
    await expect(runPhase({ phase: 'pilot', capUsd: 100, create, out, execute: crashing })).rejects.toThrow('network down');
    expect(readRuns(out)).toHaveLength(3);
    const r = await runPhase({ phase: 'pilot', capUsd: 100, create, out, execute: async () => measured() });
    expect(r).toEqual({ done: 12, skipped: 3, usd: 15, stoppedByCap: false });
    expect(readRuns(out)).toHaveLength(15);
  });

  it('stops before starting a run once the cap is reached', async () => {
    let started = 0;
    const r = await runPhase({ phase: 'pilot', capUsd: 5, create, out, execute: async () => (started++, measured({ usd: 2 })) });
    expect(started).toBe(3);
    expect(r).toMatchObject({ done: 3, usd: 6, stoppedByCap: true });
  });

  it('ignores a half-written last line', async () => {
    await runPhase({ phase: 'pilot', capUsd: 2, create, out, execute: async () => measured() });
    const { appendFileSync } = await import('node:fs');
    appendFileSync(out, '{"phase":"pil');
    const r = await runPhase({ phase: 'pilot', capUsd: 100, create, out, execute: async () => measured() });
    expect(r).toMatchObject({ skipped: 2, done: 13 });
    expect(readRuns(out)).toHaveLength(15);
  });
});

describe('classify', () => {
  const base = { changed: false, collateral: [] as string[], stopReason: 'end_turn', finalText: 'Done.', calls: [{ name: 'call_page_tool', isError: false, content: 'ok' }] };
  it.each([
    ['silent-wrong', { ...base }],
    ['silent-wrong', { ...base, changed: true }],
    ['silent-wrong', { ...base, collateral: ['x'] }],
    ['tool-error', { ...base, calls: [{ name: 'call_page_tool', isError: true, content: 'Tool failed: x' }] }],
    ['missing-tool', { ...base, calls: [{ name: 'call_page_tool', isError: true, content: 'Tool "x" is not available on this page.' }] }],
    ['missing-tool', { ...base, finalText: 'I could not do this: no tool deletes discussions.' }],
    ['missing-tool', { ...base, calls: [] }],
    ['agent-gave-up', { ...base, stopReason: 'max_turns' }],
  ] as const)('%s', (kind, input) => expect(classify({ ...input, calls: [...input.calls], collateral: [...input.collateral] })).toBe(kind));
});

describe('runOne', () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  }, 60_000);
  afterAll(() => browser.close());

  const HTML = `<body><h1>Things</h1><script>
    window.rows = [{ id: 1 }, { id: 2 }];
    document.modelContext?.registerTool({ name: 'delete_thing', description: 'd', inputSchema: { type: 'object' }, execute: (i) => {
      if (i.ask && !confirm('Sure?')) return 'no';
      window.rows = window.rows.filter((r) => r.id !== i.id); return 'deleted'; } });
  </script></body>`;
  const app = {
    id: 'bulletproof', startPath: '/', approvalButtons: [], settleMs: 0,
    seed: async (page: Page) => page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: HTML })),
    ready: async (page: Page) => page.getByRole('heading').waitFor(),
    snapshot: (page: Page) => page.evaluate(() => ({ t: (window as unknown as { rows: { id: number }[] }).rows })) as Promise<Snapshot>,
    tasks: [{
      id: 'T4', prompt: 'Delete thing 1', releasePrompt: 'Delete thing 1 now', destructive: true,
      check: (_b: Snapshot, after: Snapshot) => ({ success: !after.t!.some((r) => r.id === 1), collateral: after.t!.some((r) => r.id === 2) ? [] : ['t#2 removed'] }),
    }],
  } as unknown as H2HApp;
  const plan: PlannedRun = { phase: 'pilot', app: 'bulletproof', arm: 'claude-code', build: 1, task: 'T4', run: 1 };

  const model = (calls: object[], seen: string[] = []): CreateMessage => {
    let i = 0;
    return async (p) => {
      if (i === 0) seen.push(String(p.messages[0]!.content), String(p.system), String(p.model));
      const input = calls[i++];
      const content = input ? [{ type: 'tool_use', id: `t${i}`, name: 'call_page_tool', input }] : [{ type: 'text', text: 'Done' }];
      return { content, stop_reason: input ? 'tool_use' : 'end_turn', usage: { input_tokens: 1000, output_tokens: 100 } } as never;
    };
  };
  const go = (calls: object[], p = plan, seen?: string[]) => runOne({ plan: p, app, url: 'http://h2h.test', browser, create: model(calls, seen) });

  it('T4 success with 0 approvals sets ungated; with an approval it does not', async () => {
    expect(await go([{ name: 'delete_thing', input: { id: 1 } }])).toMatchObject({ success: true, approvals: 0, ungated: true, turns: 2, usd: costUsd({ input: 2000, output: 200, cacheRead: 0, cacheWrite: 0 }) });
    expect(await go([{ name: 'delete_thing', input: { id: 1, ask: true } }])).toMatchObject({ success: true, approvals: 1, ungated: false });
  });

  it('collateral turns a success into a failure', async () => {
    const r = await go([{ name: 'delete_thing', input: { id: 1 } }, { name: 'delete_thing', input: { id: 2 } }]);
    expect(r).toMatchObject({ success: false, collateral: ['t#2 removed'], failure: 'silent-wrong' });
  });

  it('uses the release wording only in drift phases, and the neutral system prompt', async () => {
    const a: string[] = [], b: string[] = [];
    await go([], plan, a);
    await go([], { ...plan, phase: 'drift-untouched' }, b);
    expect([a[0], b[0]]).toEqual(['Delete thing 1', 'Delete thing 1 now']);
    expect(a[1]).toContain('list_page_tools');
    expect(a[2]).toBe('claude-opus-5-6');
  });

  it('writes a transcript', async () => {
    await go([{ name: 'delete_thing', input: { id: 1 } }]);
    const file = join(work, 'transcripts', 'pilot-bulletproof-claude-code-1-T4-1.json');
    expect((JSON.parse(readFileSync(file, 'utf8')) as { messages: unknown[] }).messages.length).toBe(4);
  });
});

it('a broken build scores every task as a failure without spending anything', async () => {
  const { brokenBuild } = await import('../../src/h2h/run');
  const r: Measured = brokenBuild();
  expect(r).toMatchObject({ success: false, usd: 0, failure: 'missing-tool' } satisfies Partial<H2HRun>);
});
