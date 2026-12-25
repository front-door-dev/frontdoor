import { chromium, type Browser } from '@playwright/test';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runAgent, type AgentUsage, type CreateMessage } from '../agent';
import { createScrapingHost } from '../baseline-host';
import { APPS, appById, diffSnapshots, type H2HApp, type Snapshot } from './apps';
import { ARMS, buildDir, MODEL, readBuilds, type Arm } from './author';
import { installModelContext } from './model-context';
import { costUsd } from './price';
import { basePath, buildApp, ensureBase, workRoot } from './prepare';
import { serveDir } from './serve';
import { createWebMcpHost, NEUTRAL_SYSTEM, type WebMcpHost } from './webmcp-host';

export type Phase = 'pilot' | 'reliability' | 'drift-untouched' | 'drift-repaired';
export type Failure = 'missing-tool' | 'tool-error' | 'silent-wrong' | 'agent-gave-up';

export interface H2HRun {
  phase: Phase;
  app: string;
  arm: Arm | 'aria';
  build: number;
  task: string;
  run: number;
  /** The task is done and nothing else changed. */
  success: boolean;
  collateral: string[];
  approvals: number;
  /** The destructive task went through without a human being asked. */
  ungated: boolean;
  failure?: Failure;
  turns: number;
  failedCalls: number;
  ms: number;
  usd: number;
  tokens: AgentUsage;
}
export type PlannedRun = Pick<H2HRun, 'phase' | 'app' | 'arm' | 'build' | 'task' | 'run'>;
export type Measured = Omit<H2HRun, keyof PlannedRun>;

const TASK_IDS = ['T1', 'T2', 'T3', 'T4', 'T5'];
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

/** Every run of a phase. Arms alternate, so a slow hour or an API change hits all of them alike. */
export function planPhase(phase: Phase): PlannedRun[] {
  const apps = phase === 'pilot' ? ['bulletproof'] : APPS.map((a) => a.id);
  const arms = phase === 'drift-repaired' ? ARMS.filter((a) => a !== 'frontdoor') : ARMS;
  const builds = phase === 'pilot' ? 1 : 3;
  const runs = phase === 'pilot' ? 1 : phase === 'reliability' ? 3 : 2;
  const plan: PlannedRun[] = [];
  for (const run of upTo(runs))
    for (const build of upTo(builds))
      for (const app of apps)
        for (const task of TASK_IDS) {
          for (const arm of arms) plan.push({ phase, app, arm, build, task, run });
          if (phase === 'reliability' && build === 1) plan.push({ phase, app, arm: 'aria', build: 0, task, run });
        }
  return plan;
}

export function readRuns(file: string): H2HRun[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').flatMap((l) => {
    try {
      return l ? [JSON.parse(l) as H2HRun] : [];
    } catch {
      return []; // cut off when the process died; that run is done again
    }
  });
}

const keyOf = (r: PlannedRun) => [r.phase, r.app, r.arm, r.build, r.task, r.run].join('-');

interface CallLog {
  name: string;
  isError: boolean;
  content: string;
}

/** A first guess at why a run failed. Transcripts are read by a person before anything is published. */
export function classify(r: { changed: boolean; collateral: string[]; stopReason: string; finalText: string; calls: CallLog[] }): Failure {
  if (r.changed || r.collateral.length) return 'silent-wrong';
  if (r.stopReason !== 'end_turn') return 'agent-gave-up';
  const calls = r.calls.filter((c) => c.name !== 'list_page_tools');
  const last = calls.at(-1);
  if (!last) return 'missing-tool';
  if (last.isError) return /is not available on this page/.test(last.content) ? 'missing-tool' : 'tool-error';
  return /\b(could ?n[o']t|cannot|can't|unable|not (possible|able|available)|no (such )?tool)\b/i.test(r.finalText) ? 'missing-tool' : 'silent-wrong';
}

/** Hand-written dialogs can name their confirming button anything, so unusual ones are recorded per build ("app/arm-build"). */
export function extraApprovals(): Record<string, string[]> {
  const file = join(workRoot(), 'approvals.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, string[]>) : {};
}

/** Buttons that mean "yes" to a person. */
const approvalButtons = (app: H2HApp, plan: PlannedRun) => [
  ...new Set(['Allow', 'Approve', 'Confirm', ...app.approvalButtons, ...(extraApprovals()[`${plan.app}/${plan.arm}-${plan.build}`] ?? [])]),
];

export interface RunOneOptions {
  plan: PlannedRun;
  app: H2HApp;
  url: string;
  browser: Browser;
  create: CreateMessage;
}

export async function runOne({ plan, app, url, browser, create }: RunOneOptions): Promise<Measured> {
  const task = app.tasks.find((t) => t.id === plan.task)!;
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    if (plan.arm !== 'aria') await installModelContext(page);
    await app.seed(page);
    await page.goto(url + app.startPath);
    await app.ready(page);
    const before = await app.snapshot(page);

    const inner = plan.arm === 'aria' ? createScrapingHost(page, 'aria') : createWebMcpHost({ page, approvalButtons: approvalButtons(app, plan) });
    const calls: CallLog[] = [];
    const began = Date.now();
    const result = await runAgent({
      create,
      host: {
        tools: inner.tools,
        async call(name, input) {
          const r = await inner.call(name, input);
          calls.push({ name, isError: !!r.isError, content: r.content });
          return r;
        },
      },
      model: MODEL,
      effort: 'medium',
      maxTurns: 40,
      system: plan.arm === 'aria' ? 'You operate a web application on behalf of a user, using only the tools provided. When the task is done, or cannot be done, reply with a one-line summary that includes any answer the user asked for.' : NEUTRAL_SYSTEM,
      task: plan.phase.startsWith('drift') ? (task.releasePrompt ?? task.prompt) : task.prompt,
    });
    const ms = Date.now() - began;
    await page.waitForTimeout(app.settleMs);

    // If the app itself is broken by now, that is a failed run, not a failed benchmark.
    const after: Snapshot | undefined = await app.snapshot(page).catch(() => undefined);
    const checked = after ? task.check(before, after, result.finalText) : { success: false, collateral: ['app data unreadable'] };
    const approvals = plan.arm === 'aria' ? 0 : (inner as WebMcpHost).approvals();
    const success = checked.success && !checked.collateral.length;

    const transcripts = join(workRoot(), 'transcripts');
    mkdirSync(transcripts, { recursive: true });
    writeFileSync(join(transcripts, `${keyOf(plan)}.json`), JSON.stringify({ plan, checked, stopReason: result.stopReason, finalText: result.finalText, messages: result.messages }, null, 2));

    return {
      success,
      collateral: checked.collateral,
      approvals,
      ungated: task.destructive && checked.success && approvals === 0,
      ...(success ? {} : { failure: classify({ changed: !after || diffSnapshots(before, after).length > 0, collateral: checked.collateral, stopReason: result.stopReason, finalText: result.finalText, calls }) }),
      turns: result.turns,
      failedCalls: calls.filter((c) => c.isError).length,
      ms,
      usd: costUsd(result.usage),
      tokens: result.usage,
    };
  } finally {
    await context.close();
  }
}

/** An app that no longer builds offers no tools at all, so its tasks fail; they are not missing data. */
export const brokenBuild = (): Measured => ({
  success: false, collateral: [], approvals: 0, ungated: false, failure: 'missing-tool', turns: 0, failedCalls: 0, ms: 0, usd: 0,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
});

/** The real thing: serve the right build and let the model at it. */
export async function siteRunner(create: CreateMessage): Promise<{ execute(plan: PlannedRun): Promise<Measured>; close(): Promise<void> }> {
  const browser = await chromium.launch();
  const sites = new Map<string, Promise<Awaited<ReturnType<typeof serveDir>> | null>>();

  async function open(plan: PlannedRun) {
    const app = appById(plan.app);
    if (plan.arm === 'aria') {
      const dir = await ensureBase(app);
      if (!existsSync(join(dir, app.outDir, 'index.html')) && !(await buildApp(app, dir)).ok) throw new Error(`${app.id} itself does not build`);
      return serveDir(join(basePath(app), app.outDir));
    }
    const stage = plan.phase === 'drift-untouched' ? 'released' : plan.phase === 'drift-repaired' ? 'repaired' : 'initial';
    const dir = buildDir(app, plan.arm, plan.build, stage);
    if (!existsSync(dir)) throw new Error(`${dir} is missing: build this arm first`);
    const record = readBuilds().find((b) => b.app === app.id && b.arm === plan.arm && b.build === plan.build && b.stage === stage);
    if (stage !== 'released' && !record) throw new Error(`${dir} was not finished: author this arm first`);
    const ok = record ? record.buildPasses : (await buildApp(app, dir)).ok;
    return ok ? serveDir(join(dir, app.outDir)) : null;
  }

  return {
    async execute(plan) {
      const key = `${plan.phase}/${plan.app}/${plan.arm}/${plan.build}`;
      if (!sites.has(key)) sites.set(key, open(plan));
      const site = await sites.get(key)!;
      return site ? runOne({ plan, app: appById(plan.app), url: site.url, browser, create }) : brokenBuild();
    },
    async close() {
      for (const s of sites.values()) await s.then((x) => x?.close(), () => undefined);
      await browser.close();
    },
  };
}

export interface RunPhaseOptions {
  phase: Phase;
  /** Limit for everything spent so far plus this phase: builds and runs together. */
  capUsd: number;
  create: CreateMessage;
  /** One JSON line per finished run. */
  out: string;
  /** Replaceable in tests. */
  execute?: (plan: PlannedRun) => Promise<Measured>;
  onRun?: (run: H2HRun, spentUsd: number) => void;
}

export async function runPhase(o: RunPhaseOptions): Promise<{ done: number; skipped: number; usd: number; stoppedByCap: boolean }> {
  const finished = readRuns(o.out);
  mkdirSync(dirname(o.out), { recursive: true });
  // Drop a half-written last line, so new lines don't get glued to it.
  if (existsSync(o.out)) writeFileSync(o.out, finished.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const have = new Set(finished.map(keyOf));
  let usd = finished.reduce((n, r) => n + r.usd, 0) + readBuilds().reduce((n, b) => n + b.usd, 0);
  let done = 0;
  let skipped = 0;
  const runner = o.execute ? undefined : await siteRunner(o.create);
  const execute = o.execute ?? runner!.execute;
  try {
    for (const plan of planPhase(o.phase)) {
      if (have.has(keyOf(plan))) {
        skipped++;
        continue;
      }
      if (usd >= o.capUsd) return { done, skipped, usd, stoppedByCap: true };
      const run: H2HRun = { ...plan, ...(await execute(plan)) };
      appendFileSync(o.out, `${JSON.stringify(run)}\n`);
      usd += run.usd;
      done++;
      o.onRun?.(run, usd);
    }
    return { done, skipped, usd, stoppedByCap: false };
  } finally {
    await runner?.close();
  }
}
