import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { H2HApp } from './apps';

const here = dirname(fileURLToPath(import.meta.url));
/** The bench package, whether this runs from src/h2h or from dist. */
const benchRoot = existsSync(join(here, '..', 'package.json')) ? resolve(here, '..') : resolve(here, '..', '..');
/** Root of the Frontdoor repo. */
export const repoRoot = resolve(benchRoot, '..');
const patchDir = join(benchRoot, 'src', 'h2h', 'patches');

/** Working copies live outside this repo, so authoring agents can't stumble on the tasks or the release. */
export const workRoot = () => resolve(process.env.H2H_WORK ?? join(tmpdir(), 'frontdoor-h2h'));

export interface ExecResult {
  code: number;
  out: string;
  timedOut: boolean;
}

/** Run a program without a shell where possible; npm and npx are .cmd files on Windows and need one. */
export function exec(cmd: string[], cwd: string, o: { env?: NodeJS.ProcessEnv; timeoutMs?: number; input?: string } = {}): Promise<ExecResult> {
  const [file, ...args] = cmd as [string, ...string[]];
  const shell = process.platform === 'win32' && /^(npm|npx|pnpm|yarn)$/.test(file);
  return new Promise((done, fail) => {
    const child = spawn(file, args, { cwd, shell, env: { ...process.env, ...o.env }, stdio: [o.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let timedOut = false;
    const timer = o.timeoutMs ? setTimeout(() => ((timedOut = true), child.kill()), o.timeoutMs) : undefined;
    child.stdout!.on('data', (d) => (out += d));
    child.stderr!.on('data', (d) => (out += d));
    child.on('error', fail);
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code: code ?? 1, out, timedOut });
    });
    if (o.input !== undefined) child.stdin!.end(o.input);
  });
}

async function must(cmd: string[], cwd: string, o?: Parameters<typeof exec>[2]): Promise<string> {
  const r = await exec(cmd, cwd, o);
  if (r.code !== 0) throw new Error(`${cmd.join(' ')} failed in ${cwd}:\n${r.out.slice(-2000)}`);
  return r.out;
}

/** Never convert line endings: patches must apply the same on every machine. */
export const git = (cwd: string, ...args: string[]) =>
  must(['git', '-c', 'core.autocrlf=false', '-c', 'core.longpaths=true', '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=bench', '-c', 'user.email=bench@example.invalid', '-c', 'commit.gpgsign=false', ...args], cwd);

export const basePath = (app: H2HApp) => join(workRoot(), 'base', app.id);
const readyMarker = (app: H2HApp) => `${basePath(app)}.ready`;
export const hasBase = (app: H2HApp) => existsSync(readyMarker(app));

const patchFile = (app: H2HApp, name: 'baseline' | 'release') => join(patchDir, app.id, `${name}.patch`);

/** Download, patch and install the pinned app once. Every arm and every run starts from this copy. */
export async function ensureBase(app: H2HApp): Promise<string> {
  const base = basePath(app);
  const stamp = `${app.commit}\n${readFileSync(patchFile(app, 'baseline'), 'utf8').length}`;
  if (hasBase(app) && readFileSync(readyMarker(app), 'utf8') === stamp) return base;
  const clone = `${base}.clone`;
  for (const d of [base, clone]) rmSync(d, { recursive: true, force: true });
  rmSync(readyMarker(app), { force: true });
  mkdirSync(clone, { recursive: true });
  await git(clone, 'init', '-q');
  await git(clone, 'fetch', '-q', '--depth', '1', app.repo, app.commit);
  await git(clone, 'checkout', '-q', 'FETCH_HEAD');
  cpSync(join(clone, app.dir), base, { recursive: true, filter: (p) => !/[\\/]\.git$/.test(p) });
  rmSync(clone, { recursive: true, force: true });
  await git(base, 'init', '-q', '-b', 'main');
  await git(base, 'apply', patchFile(app, 'baseline'));
  await must(app.install, base, { env: { SKIP_YARN_COREPACK_CHECK: '1' }, timeoutMs: 600_000 });
  // -f: the baseline includes an .env that the app itself ignores.
  await git(base, 'add', '-A');
  if (existsSync(join(base, '.env'))) await git(base, 'add', '-f', '.env');
  await git(base, 'commit', '-q', '-m', 'Initial commit');
  writeFileSync(readyMarker(app), stamp);
  return base;
}

/** Copy a whole app folder, node_modules and git history included. */
export async function copyTree(from: string, dest: string): Promise<void> {
  if (existsSync(dest)) throw new Error(`${dest} already exists`);
  mkdirSync(dirname(dest), { recursive: true });
  if (process.platform === 'win32') {
    // Far faster than cpSync for node_modules. Exit codes below 8 mean success.
    const r = await exec(['robocopy', from, dest, '/E', '/MT:16', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1'], dirname(dest));
    if (r.code >= 8) throw new Error(`robocopy failed: ${r.out.slice(-500)}`);
  } else await must(['cp', '-a', from, dest], dirname(dest));
}

/** A fresh, independent copy of the app with a clean git history. */
export async function prepareApp(app: H2HApp, dest: string): Promise<void> {
  await copyTree(await ensureBase(app), dest);
}

/** Apply a patch and commit it. `conflicts` lists files left for a person to resolve. */
export async function applyPatch(dir: string, file: string, message: string): Promise<{ conflicts: string[] }> {
  await exec(['git', '-c', 'core.autocrlf=false', 'update-index', '-q', '--refresh'], dir);
  let r = await exec(['git', '-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', file], dir);
  if (r.code !== 0) {
    r = await exec(['git', '-c', 'core.autocrlf=false', 'apply', '--3way', '--whitespace=nowarn', file], dir);
  }
  const conflicts = (await git(dir, 'diff', '--name-only', '--diff-filter=U')).split('\n').filter(Boolean);
  if (r.code !== 0 && !conflicts.length) throw new Error(`patch ${file} does not apply:\n${r.out.slice(-1500)}`);
  if (!conflicts.length) {
    await git(dir, 'add', '-A');
    await git(dir, 'commit', '-q', '-m', message);
  }
  return { conflicts };
}

export const applyRelease = (app: H2HApp, dir: string) => applyPatch(dir, patchFile(app, 'release'), 'Update UI');

export async function buildApp(app: H2HApp, dir: string): Promise<{ ok: boolean; log: string }> {
  // Pinned: apps bake NODE_ENV in, and bulletproof stops saving its data when it is "test".
  const r = await exec(app.build, dir, { env: { NODE_ENV: 'production' }, timeoutMs: 300_000 });
  return { ok: r.code === 0 && existsSync(join(dir, app.outDir, 'index.html')), log: r.out };
}
