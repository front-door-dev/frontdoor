import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { H2HApp } from './apps';
import { applyRelease, buildApp, copyTree, exec, git, prepareApp, repoRoot, workRoot } from './prepare';
import { costUsd } from './price';
import { startRegistry } from './registry';

export type Arm = 'frontdoor' | 'claude-code' | 'webmcpify';
export const ARMS: Arm[] = ['frontdoor', 'claude-code', 'webmcpify'];
export type Stage = 'initial' | 'repaired';

export interface BuildRecord {
  app: string;
  arm: Arm;
  build: 1 | 2 | 3;
  stage: Stage;
  usd: number;
  ms: number;
  linesAdded: number;
  linesRemoved: number;
  /** Times a person had to answer before the work was finished. */
  interventions: number;
  buildPasses: boolean;
  patchFile: string;
}

export const MODEL = 'claude-opus-5-6';
export const BUILD_CAP_USD = 10;
const WEBMCPIFY = { repo: 'https://github.com/TueJon/webmcpify', commit: '17ca6ff6cafc6bbfaf0a406449fe661e7c09fe3b' }; // v0.7.2

const GOAL = 'Make this app usable by AI agents through WebMCP (`document.modelContext.registerTool`; docs: https://developer.chrome.com/docs/ai/webmcp). ';
const REPAIR = 'The UI changed in the last commit. Update the WebMCP tools to match and make sure the production build passes.';

export const PROMPTS: Record<Arm, { initial: string; repair: string }> = {
  frontdoor: {
    initial: `${GOAL}Use Frontdoor: its documentation is in ./frontdoor-docs, and its packages install from npm by name. Make sure the production build passes.`,
    repair: '',
  },
  'claude-code': {
    initial: `${GOAL}Expose the actions a signed-in user can take, reuse the app's existing validation and data code, and require human confirmation before anything destructive. Make sure the production build passes.`,
    repair: REPAIR,
  },
  webmcpify: { initial: '/webmcpify full', repair: REPAIR },
};
const APPROVE = 'Approve all proposed tools, including server-mutating ones. Do not commit.';
const CONTINUE = 'Continue until every phase is done.';

export interface AuthorOptions {
  app: H2HApp;
  arm: Arm;
  build: 1 | 2 | 3;
  stage: Stage;
  /** Replaceable in tests. */
  prepare?: (app: H2HApp, dest: string) => Promise<void>;
  setupArm?: (arm: Arm, dir: string) => Promise<void>;
}

export const buildDir = (app: H2HApp, arm: Arm, build: number, stage: Stage | 'released') => join(workRoot(), 'builds', app.id, `${arm}-${build}-${stage}`);
const recordsFile = () => join(workRoot(), 'builds.jsonl');

export function readBuilds(): BuildRecord[] {
  if (!existsSync(recordsFile())) return [];
  return readFileSync(recordsFile(), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as BuildRecord);
}

/** Files an arm needs to get started. They don't count as its work. */
const SCAFFOLD = ['frontdoor-docs', '.claude/skills/webmcpify', '.webmcpify', '.npmrc'];
const NOT_CODE = [...SCAFFOLD, 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'];

async function setupArmFiles(arm: Arm, dir: string): Promise<void> {
  if (arm === 'frontdoor') {
    // The registry serves packages/*/dist, so make sure that is the current code.
    const built = await exec(['pnpm', 'exec', 'turbo', 'run', 'build', '--filter=@front-door/react', '--filter=@front-door/vite'], repoRoot);
    if (built.code !== 0) throw new Error(`Frontdoor packages do not build:\n${built.out.slice(-1500)}`);
    const docs: [string, string][] = [
      ['README.md', 'README.md'],
      ['packages/vite/README.md', 'vite.md'],
      ['packages/react/README.md', 'react.md'],
      ['docs/api-reference.md', 'api-reference.md'],
      ['docs/support.md', 'support.md'],
    ];
    for (const [from, to] of docs) cpSync(join(repoRoot, from), join(dir, 'frontdoor-docs', to), { recursive: true });
  }
  if (arm === 'webmcpify') {
    // Same place `npx skills add` puts it, but pinned.
    const src = join(workRoot(), 'webmcpify');
    if (!existsSync(join(src, 'skills/webmcpify/SKILL.md'))) {
      rmSync(src, { recursive: true, force: true });
      mkdirSync(src, { recursive: true });
      await git(src, 'init', '-q');
      await git(src, 'fetch', '-q', '--depth', '1', WEBMCPIFY.repo, WEBMCPIFY.commit);
      await git(src, 'checkout', '-q', 'FETCH_HEAD');
    }
    cpSync(join(src, 'skills/webmcpify'), join(dir, '.claude/skills/webmcpify'), { recursive: true });
  }
}

export interface ClaudeResult {
  session_id: string;
  total_cost_usd: number;
  is_error?: boolean;
  modelUsage?: Record<string, { inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number; costUSD: number }>;
}

/** Our price table for the benchmark's model, so builds and runs are priced alike; Claude Code's own figure for the rest. */
export function claudeCost(r: ClaudeResult): number {
  if (!r.modelUsage) return r.total_cost_usd;
  return Object.entries(r.modelUsage).reduce(
    (n, [model, u]) => n + (model.startsWith(MODEL) ? costUsd({ input: u.inputTokens, output: u.outputTokens, cacheRead: u.cacheReadInputTokens, cacheWrite: u.cacheCreationInputTokens }) : u.costUSD),
    0,
  );
}

async function claude(dir: string, prompt: string, budget: number, configDir: string, resume?: string): Promise<ClaudeResult> {
  const cmd = process.env.H2H_CLAUDE ? (JSON.parse(process.env.H2H_CLAUDE) as string[]) : ['claude'];
  const args = [
    '-p', '--output-format', 'json', '--model', MODEL, '--effort', 'medium', '--max-budget-usd', budget.toFixed(2),
    // Only the app's own instructions: none of the user's plugins, skills, hooks, MCP servers or memory.
    '--setting-sources', 'project', '--strict-mcp-config',
    '--permission-mode', 'acceptEdits', '--allowedTools', 'Bash,Read,Edit,Write,Glob,Grep,WebFetch,Skill,Task',
    ...(resume ? ['--resume', resume] : []),
  ];
  // When this is started from inside a Claude Code session, don't pass that session's settings on.
  const inherited = Object.fromEntries(Object.keys(process.env).filter((k) => /^CLAUDE(CODE$|_CODE_)/.test(k)).map((k) => [k, undefined]));
  const r = await exec([...cmd, ...args], dir, { input: prompt, env: { ...inherited, CLAUDE_CONFIG_DIR: configDir }, timeoutMs: 90 * 60_000 });
  const line = r.out.split('\n').reverse().find((l) => l.startsWith('{') && l.includes('"session_id"'));
  if (!line) throw new Error(`Claude Code gave no result (exit ${r.code}${r.timedOut ? ', timed out' : ''}):\n${r.out.slice(-1500)}`);
  return JSON.parse(line) as ClaudeResult;
}

const webmcpifyDone = (dir: string) => {
  try {
    return (JSON.parse(readFileSync(join(dir, '.webmcpify/manifest.json'), 'utf8')) as { pipeline?: { phase?: string } }).pipeline?.phase === 'done';
  } catch {
    return false;
  }
};

/** Build one arm of one app, or repair it after the UI release. Finished builds are never paid for again. */
export async function author(o: AuthorOptions): Promise<BuildRecord> {
  const { app, arm, build, stage } = o;
  if (arm === 'frontdoor' && stage === 'repaired') throw new Error('Frontdoor gets no repair pass: it only rebuilds.');
  const known = readBuilds().find((r) => r.app === app.id && r.arm === arm && r.build === build && r.stage === stage);
  if (known) return known;

  const dir = buildDir(app, arm, build, stage);
  // A leftover folder without a record is an interrupted attempt: start clean.
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  if (stage === 'initial') {
    await (o.prepare ?? prepareApp)(app, dir);
    await (o.setupArm ?? setupArmFiles)(arm, dir);
  } else await copyTree(buildDir(app, arm, build, 'released'), dir);
  const start = (await git(dir, 'rev-parse', 'HEAD')).trim();

  const configDir = join(workRoot(), 'config', `${app.id}-${arm}-${build}-${stage}`);
  mkdirSync(configDir, { recursive: true });
  const registry = arm === 'frontdoor' ? await startRegistry() : undefined;
  if (registry) appendFileSync(join(dir, '.npmrc'), `\n${registry.npmrc}`);

  const began = Date.now();
  let usd = 0;
  let interventions = 0;
  try {
    let last = await claude(dir, PROMPTS[arm][stage === 'initial' ? 'initial' : 'repair'], BUILD_CAP_USD, configDir);
    usd += claudeCost(last);
    if (arm === 'webmcpify' && stage === 'initial') {
      while (!webmcpifyDone(dir) && interventions < 4 && BUILD_CAP_USD - usd > 0.05) {
        last = await claude(dir, interventions === 0 ? APPROVE : CONTINUE, BUILD_CAP_USD - usd, configDir, last.session_id);
        usd += claudeCost(last);
        interventions++;
      }
    }
  } finally {
    await registry?.close();
  }
  const ms = Date.now() - began;

  const buildPasses = (await buildApp(app, dir)).ok;
  await git(dir, 'add', '-A');
  const only = ['--', '.', ...NOT_CODE.map((p) => `:(exclude)${p}`)];
  const stat = await git(dir, 'diff', '--cached', '--numstat', start, ...only);
  const patchFile = `${dir}.patch`;
  mkdirSync(dirname(patchFile), { recursive: true });
  writeFileSync(patchFile, await git(dir, 'diff', '--cached', '--binary', start, ...only));
  await git(dir, 'commit', '-q', '--allow-empty', '-m', 'Add WebMCP tools');

  const lines = stat.split('\n').filter(Boolean).map((l) => l.split('\t'));
  const sum = (i: 0 | 1) => lines.reduce((n, l) => n + (Number(l[i]) || 0), 0);
  const record: BuildRecord = { app: app.id, arm, build, stage, usd, ms, linesAdded: sum(0), linesRemoved: sum(1), interventions, buildPasses, patchFile };
  appendFileSync(recordsFile(), `${JSON.stringify(record)}\n`);
  return record;
}

/** The UI release lands on a finished build, with no change to the tools. Safe to call again. */
export async function release(app: H2HApp, arm: Arm, build: 1 | 2 | 3, apply = applyRelease): Promise<{ dir: string; buildPasses: boolean }> {
  const dir = buildDir(app, arm, build, 'released');
  const from = buildDir(app, arm, build, 'initial');
  const head = (d: string) => git(d, 'rev-parse', 'HEAD').catch(() => '');
  const stuck = (what: string) => new Error(`The release conflicts with ${arm} build ${build}. Resolve and commit in ${dir}, keeping the arm's tool code as written: ${what}`);

  // Only a commit on top of the first build proves that the release is in.
  if (!existsSync(dir) || (await head(dir)) === (await head(from)) || !(await head(dir))) {
    const open = existsSync(dir) && (await head(dir)) ? (await git(dir, 'status', '--porcelain')).trim() : '';
    if (open) throw stuck(open);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    await copyTree(from, dir);
    const { conflicts } = await apply(app, dir);
    if (conflicts.length) throw stuck(conflicts.join(', '));
  }
  return { dir, buildPasses: (await buildApp(app, dir)).ok };
}
