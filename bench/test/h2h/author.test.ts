import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { H2HApp } from '../../src/h2h/apps';
import { author, buildDir, claudeCost, PROMPTS, readBuilds, release, type AuthorOptions } from '../../src/h2h/author';
import { applyPatch, buildApp, exec, git } from '../../src/h2h/prepare';
import { startRegistry } from '../../src/h2h/registry';

let work: string;
const saved = { ...process.env };

/** Stands in for Claude Code: logs how it was called, edits the app, prints the JSON result. */
const FAKE = `
const fs = require('fs'), path = require('path');
let input = ''; process.stdin.on('data', d => input += d).on('end', () => {
  const log = path.join(process.env.H2H_FAKE_LOG);
  const n = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\\n').length : 0;
  fs.appendFileSync(log, JSON.stringify({ args: process.argv.slice(2), input, cwd: process.cwd(), config: process.env.CLAUDE_CONFIG_DIR, files: fs.readdirSync('.') }) + '\\n');
  if (n === 0) { fs.appendFileSync('app.js', 'tool1\\ntool2\\n'); fs.writeFileSync('package-lock.json', 'x\\n'.repeat(500)); }
  if (process.env.H2H_FAKE_BREAK) fs.writeFileSync('broken', '');
  if (n === 1 && fs.existsSync('.claude/skills/webmcpify')) { fs.mkdirSync('.webmcpify', { recursive: true }); fs.writeFileSync('.webmcpify/manifest.json', '{"pipeline":{"phase":"done"}}'); }
  console.log(JSON.stringify({ type: 'result', is_error: false, session_id: 's-1', total_cost_usd: 1.25, result: 'ok' }));
});`;

const app = (): H2HApp =>
  ({ id: 'bulletproof', build: ['node', '-e', "const fs=require('fs'); if (fs.existsSync('broken')) process.exit(1); fs.mkdirSync('dist',{recursive:true}); fs.writeFileSync('dist/index.html','')"], outDir: 'dist', tasks: [] }) as unknown as H2HApp;

const prepare: AuthorOptions['prepare'] = async (_app, dest) => {
  mkdirSync(dest, { recursive: true });
  writeFileSync(join(dest, 'app.js'), 'line1\n');
  writeFileSync(join(dest, '.gitignore'), 'dist\nnode_modules\n');
  await git(dest, 'init', '-q');
  await git(dest, 'add', '-A');
  await git(dest, 'commit', '-q', '-m', 'Initial commit');
};
const setupArm: AuthorOptions['setupArm'] = async (arm, dir) => {
  if (arm !== 'webmcpify') return;
  mkdirSync(join(dir, '.claude/skills/webmcpify'), { recursive: true });
  writeFileSync(join(dir, '.claude/skills/webmcpify/SKILL.md'), 'skill\n'.repeat(50));
};
const calls = () =>
  readFileSync(process.env.H2H_FAKE_LOG!, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; input: string; cwd: string; config: string; files: string[] });

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'h2h-test-'));
  writeFileSync(join(work, 'fake.cjs'), FAKE);
  process.env.H2H_WORK = work;
  process.env.H2H_CLAUDE = JSON.stringify([process.execPath, join(work, 'fake.cjs')]);
  process.env.H2H_FAKE_LOG = join(work, 'calls.jsonl');
});
afterEach(() => {
  process.env = { ...saved };
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
});

// Each case starts several git and node processes.
describe('authoring runner', { timeout: 40_000 }, () => {
  it('reads usd, ms and line counts into the record, without lock files', async () => {
    const r = await author({ app: app(), arm: 'claude-code', build: 1, stage: 'initial', prepare, setupArm });
    expect(r).toMatchObject({ app: 'bulletproof', arm: 'claude-code', build: 1, stage: 'initial', usd: 1.25, linesAdded: 2, linesRemoved: 0, interventions: 0, buildPasses: true });
    expect(r.ms).toBeGreaterThan(0);
    expect(readFileSync(r.patchFile, 'utf8')).toContain('+tool2');
    expect(readBuilds()).toEqual([r]);
  });

  it('the working copy is outside the frontdoor repo and holds no task, release or plan text', async () => {
    await author({ app: app(), arm: 'claude-code', build: 1, stage: 'initial', prepare, setupArm });
    const [c] = calls();
    expect(resolve(c!.cwd).startsWith(resolve(__dirname, '../../..'))).toBe(false);
    expect(c!.files.sort()).toEqual(['.git', '.gitignore', 'app.js']);
    expect(c!.input).not.toMatch(/release|benchmark|head-to-head|T1|Parking permits/i);
    expect(c!.args.join(' ')).not.toMatch(/release|benchmark/i);
  });

  it('starts Claude Code isolated from the user’s own setup, with model, effort and budget pinned', async () => {
    await author({ app: app(), arm: 'claude-code', build: 1, stage: 'initial', prepare, setupArm });
    const { args, config } = calls()[0]!;
    expect(args).toEqual(expect.arrayContaining(['-p', '--strict-mcp-config']));
    for (const [flag, value] of [['--model', 'claude-opus-5-6'], ['--effort', 'medium'], ['--output-format', 'json'], ['--setting-sources', 'project'], ['--max-budget-usd', '10.00']]) {
      expect(args[args.indexOf(flag!) + 1]).toBe(value);
    }
    expect(config.startsWith(work)).toBe(true);
  });

  it('answers the webmcpify approval gate once, in the same session, with the rest of the budget', async () => {
    const r = await author({ app: app(), arm: 'webmcpify', build: 1, stage: 'initial', prepare, setupArm });
    const c = calls();
    expect(c.map((x) => x.input)).toEqual(['/webmcpify full', 'Approve all proposed tools, including server-mutating ones. Do not commit.']);
    expect(c[1]!.args[c[1]!.args.indexOf('--resume') + 1]).toBe('s-1');
    expect(c[1]!.args[c[1]!.args.indexOf('--max-budget-usd') + 1]).toBe('8.75');
    expect(r).toMatchObject({ usd: 2.5, interventions: 1, linesAdded: 2 });
  });

  it('buildPasses is false when the production build fails, and author() still resolves', async () => {
    process.env.H2H_FAKE_BREAK = '1';
    expect((await author({ app: app(), arm: 'claude-code', build: 2, stage: 'initial', prepare, setupArm })).buildPasses).toBe(false);
  });

  it('always builds for production, whatever NODE_ENV the caller has', async () => {
    const out = join(work, 'env.txt');
    const env = { ...app(), build: ['node', '-e', `require('fs').writeFileSync(${JSON.stringify(out)}, process.env.NODE_ENV)`] };
    await buildApp(env, work);
    expect(process.env.NODE_ENV).toBe('test');
    expect(readFileSync(out, 'utf8')).toBe('production');
  });

  it('prices Opus tokens itself, because an older Claude Code does not know the model', () => {
    const usage = { inputTokens: 1e6, outputTokens: 1e5, cacheReadInputTokens: 1e6, cacheCreationInputTokens: 1e5, costUSD: 99 };
    expect(claudeCost({ session_id: 's', total_cost_usd: 99, modelUsage: { 'claude-opus-5-6': usage, 'claude-haiku-5-5': { ...usage, costUSD: 0.5 } } })).toBeCloseTo(4 + 2 + 0.2 + 0.5 + 0.5);
    expect(claudeCost({ session_id: 's', total_cost_usd: 1.25 })).toBe(1.25);
  });

  it('does not pay twice for a build that is already recorded', async () => {
    const o = { app: app(), arm: 'claude-code', build: 1, stage: 'initial', prepare, setupArm } as const;
    const first = await author(o);
    expect(await author(o)).toEqual(first);
    expect(calls()).toHaveLength(1);
  });

  it('repairs a copy of the released build and refuses to repair Frontdoor', async () => {
    const o = { app: app(), arm: 'claude-code', build: 1, prepare, setupArm } as const;
    await author({ ...o, stage: 'initial' });
    const released = buildDir(o.app, o.arm, 1, 'released');
    await prepare!(o.app, released);
    writeFileSync(join(released, 'from-release.js'), 'x\n');
    await author({ ...o, stage: 'repaired' });
    expect(calls()[1]!.input).toBe(PROMPTS['claude-code'].repair);
    expect(existsSync(join(buildDir(o.app, o.arm, 1, 'repaired'), 'from-release.js'))).toBe(true);
    await expect(author({ ...o, arm: 'frontdoor', stage: 'repaired' })).rejects.toThrow(/no repair/);
  });

  it('gives frontdoor and claude-code the same first sentence', () => {
    const first = (s: string) => s.split('. ')[0];
    expect(first(PROMPTS.frontdoor.initial)).toBe(first(PROMPTS['claude-code'].initial));
    expect(first(PROMPTS.frontdoor.initial)).toContain('WebMCP');
  });
});

describe('release', { timeout: 40_000 }, () => {
  const patch = (from: string, to: string) => {
    const file = join(work, 'ui.patch');
    writeFileSync(file, `--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-${from}\n+${to}\n`);
    return file;
  };
  const initial = async () => prepare!(app(), buildDir(app(), 'claude-code', 1, 'initial'));
  const text = () => readFileSync(join(buildDir(app(), 'claude-code', 1, 'released'), 'app.js'), 'utf8');

  it('commits the UI change on a copy and leaves the first build alone', async () => {
    await initial();
    const r = await release(app(), 'claude-code', 1, (_a, dir) => applyPatch(dir, patch('line1', 'new'), 'Update UI'));
    expect(r.buildPasses).toBe(true);
    expect(text()).toBe('new\n');
    expect(readFileSync(join(buildDir(app(), 'claude-code', 1, 'initial'), 'app.js'), 'utf8')).toBe('line1\n');
  });

  it('a patch that failed is tried again, never taken for a released app', async () => {
    await initial();
    await expect(release(app(), 'claude-code', 1, (_a, dir) => applyPatch(dir, patch('other', 'new'), 'Update UI'))).rejects.toThrow(/does not apply/);
    await release(app(), 'claude-code', 1, (_a, dir) => applyPatch(dir, patch('line1', 'new'), 'Update UI'));
    expect(text()).toBe('new\n');
  });

  it('waits until a person has resolved and committed a conflict', async () => {
    await initial();
    const conflict = async (_a: H2HApp, dir: string) => (writeFileSync(join(dir, 'app.js'), 'half done\n'), { conflicts: ['app.js'] });
    const again = () => release(app(), 'claude-code', 1, conflict);
    await expect(again()).rejects.toThrow(/Resolve and commit/);
    await expect(again()).rejects.toThrow(/Resolve and commit/);
    const dir = buildDir(app(), 'claude-code', 1, 'released');
    await git(dir, 'commit', '-qam', 'Update UI');
    expect((await again()).buildPasses).toBe(true);
    expect(text()).toBe('half done\n');
  });
});

describe('local package registry', () => {
  it('lets npm install @front-door packages by name, dependencies included', async () => {
    const reg = await startRegistry();
    try {
      writeFileSync(join(work, 'package.json'), '{"name":"x","private":true}');
      writeFileSync(join(work, '.npmrc'), reg.npmrc);
      const r = await exec(['npm', 'install', '@front-door/react', '--no-audit', '--no-fund', '--ignore-scripts', '--legacy-peer-deps'], work, { timeoutMs: 100_000 });
      expect(r.code, r.out).toBe(0);
      expect(existsSync(join(work, 'node_modules/@front-door/react/dist/index.js'))).toBe(true);
      expect(existsSync(join(work, 'node_modules/@front-door/core/dist/index.js'))).toBe(true);
    } finally {
      await reg.close();
    }
  }, 120_000);
});
