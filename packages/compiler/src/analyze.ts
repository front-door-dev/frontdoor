import { readFile } from 'node:fs/promises';
import { basename, posix, resolve } from 'node:path';
import { IR_VERSION, validateManifest, type AppInfo, type Diagnostic, type FrontdoorManifest, type SourceLocation } from '@front-door/core';
import { collectSourceFiles } from './files';
import { Project } from './ast/project';
import { extractRoutes, type ExtractedRoute } from './extract/routes';
import { extractNextRoutes } from './extract/next-routes';
import { extractTanStackRoutes } from './extract/tanstack-routes';
import { extractRemixRoutes } from './extract/remix-routes';
import { extractForms } from './extract/forms';
import { extractActions, type ExtractedAction, type Injection } from './extract/actions';
import type { CoverageMiss, CoverageReport, ExpectedMiss, FrontdoorOptions } from './options';
import { readTsconfigAliases, type ImportAlias } from './aliases';

export interface AnalysisResult {
  manifest: FrontdoorManifest;
  diagnostics: Diagnostic[];
  files: string[];
  project: Project;
  routes: ExtractedRoute[];
  actions: ExtractedAction[];
  /** Attributes to inject per file during transform (data-fd-id / data-fd-key). */
  injections: Injection[];
  /** Interactive element coverage report (`frontdoor-coverage.json`). */
  coverage: CoverageReport;
}

async function defaultAppName(root: string): Promise<string> {
  try {
    const pkg = JSON.parse(await readFile(`${root}/package.json`, 'utf8')) as { name?: string };
    if (pkg.name) return pkg.name;
  } catch {
    // no package.json
  }
  return basename(root);
}

const toPosix = (p: string) => p.replace(/\\/g, '/');

/**
 * The manifest ships to production (as a file and inside the bundle), so its source locations are
 * relative to the project root: an absolute path would publish the developer's machine layout.
 * Diagnostics keep absolute paths, since they are only printed locally.
 */
function relativePosixFile(rawFile: string, root: string): string {
  const file = toPosix(rawFile);
  const absolute = file.startsWith('/') || /^[A-Za-z]:\//.test(file);
  let rel = absolute ? posix.relative(toPosix(root), file) : file;
  if (rel.startsWith('..') || /^[A-Za-z]:\//.test(rel) || rel.startsWith('/')) rel = posix.basename(file);
  return rel;
}

function shippable<T extends { source?: SourceLocation }>(node: T, root: string): T {
  if (!node.source) return node;
  return { ...node, source: { ...node.source, file: relativePosixFile(node.source.file, root) } };
}

async function loadExpectedMisses(root: string, opt: FrontdoorOptions['expectedMisses']): Promise<ExpectedMiss[]> {
  if (!opt) return [];
  if (Array.isArray(opt)) return opt;
  try {
    const raw = await readFile(resolve(root, opt), 'utf8');
    const parsed = JSON.parse(raw) as ExpectedMiss[] | { expectedMisses?: ExpectedMiss[]; misses?: ExpectedMiss[] };
    if (Array.isArray(parsed)) return parsed;
    return parsed.expectedMisses ?? parsed.misses ?? [];
  } catch {
    return [];
  }
}

function matchesExpectedMiss(miss: CoverageMiss, expected: ExpectedMiss): boolean {
  const f = toPosix(expected.file);
  if (miss.file !== f && !miss.file.endsWith(`/${f}`)) return false;
  if (expected.element && expected.element !== miss.element) return false;
  if (expected.line !== undefined && expected.line !== miss.line) return false;
  return true;
}

export interface AnalyzeContext {
  aliases?: readonly ImportAlias[];
  routes?: ExtractedRoute[];
}

/** Analyze a project and produce its Frontdoor manifest. */
export async function analyzeProject(rawRoot: string, options: FrontdoorOptions = {}, context: AnalyzeContext = {}): Promise<AnalysisResult> {
  const root = toPosix(resolve(rawRoot));
  const files = await collectSourceFiles(root, options);
  const project = new Project(root, [...(context.aliases ?? []), ...(await readTsconfigAliases(root))]);
  await project.load(files);
  const discoverRoutes = (): ExtractedRoute[] => {
    if (context.routes) return context.routes;
    const rr = extractRoutes(project);
    if (rr.length > 0) return rr;
    const tanstack = extractTanStackRoutes(project);
    if (tanstack.length > 0) return tanstack;
    const remix = extractRemixRoutes(project);
    if (remix.length > 0) return remix;
    return extractNextRoutes(project);
  };
  const routes = discoverRoutes();
  const forms = await extractForms(project);
  const extracted = await extractActions(project, { routes, forms });
  const { injections } = extracted;
  const app: AppInfo = { name: options.app?.name ?? (await defaultAppName(root)), framework: 'react', ...options.app };
  const diagnostics: Diagnostic[] = [...project.diagnostics];

  // One bad action must not take the others down: the runtime refuses an invalid manifest.
  const actionErrors = new Map<number, string[]>();
  for (const message of validateManifest({ irVersion: IR_VERSION, app: { name: 'x' }, routes: routes.map((r) => r.route), actions: extracted.actions.map((a) => a.action) }).errors) {
    const m = /^actions\[(\d+)\]/.exec(message);
    if (m) actionErrors.set(Number(m[1]), [...(actionErrors.get(Number(m[1])) ?? []), message]);
  }
  const actions = extracted.actions.filter((a, i) => {
    const errors = actionErrors.get(i);
    if (errors) diagnostics.push({ level: 'warning', message: `Left out tool ${a.action.name}: ${errors.join('; ')}`, ...(a.action.source ? { source: a.action.source } : {}) });
    return !errors;
  });
  for (const a of actions)
    if (a.autoGuard)
      diagnostics.push({ level: 'info', message: `${a.action.name} will ask the user before it runs: ${a.autoGuard}. Add data-frontdoor-confirm={false} to opt out.`, ...(a.action.source ? { source: a.action.source } : {}) });

  const manifest: FrontdoorManifest = {
    irVersion: IR_VERSION,
    app,
    routes: routes.map((r) => shippable(r.route, root)),
    actions: actions.map((a) => shippable(a.action, root)),
    ...(options.representativeQueries ? { representativeQueries: options.representativeQueries } : {}),
  };
  diagnostics.push(...validateManifest(manifest).errors.map((message): Diagnostic => ({ level: 'error', message })));
  for (const f of forms)
    for (const w of f.warnings) diagnostics.push({ level: 'warning', message: `${f.component} form: ${w}`, source: { file: f.file, line: f.loc.line, column: f.loc.column } });
  if (routes.length === 0) diagnostics.push({ level: 'warning', message: 'No React Router routes found (createBrowserRouter / <Routes>).' });

  const expected = await loadExpectedMisses(root, options.expectedMisses);
  const normalizedMisses: CoverageMiss[] = extracted.coverage.misses.map((m) => ({
    ...m,
    file: relativePosixFile(m.file, root),
  }));
  let expectedMatched = 0;
  const uncovered: CoverageMiss[] = [];
  for (const m of normalizedMisses) {
    if (expected.some((e) => matchesExpectedMiss(m, e))) expectedMatched++;
    else uncovered.push(m);
  }
  const coverage: CoverageReport = {
    covered: extracted.coverage.covered,
    ignored: extracted.coverage.ignored,
    expectedMisses: expectedMatched,
    uncovered,
  };
  for (const u of uncovered) {
    diagnostics.push({
      level: options.failOnUncovered ? 'error' : 'info',
      message: `Uncovered <${u.element}>: ${u.reason}`,
      source: { file: u.file, line: u.line, column: u.column },
    });
  }

  return { manifest, diagnostics, files, project, routes, actions, injections, coverage };
}
