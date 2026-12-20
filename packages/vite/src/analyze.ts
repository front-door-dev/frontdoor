import { readFile } from 'node:fs/promises';
import { basename, posix } from 'node:path';
import { IR_VERSION, validateManifest, type AppInfo, type Diagnostic, type FrontdoorManifest, type SourceLocation } from '@front-door/core';
import { collectSourceFiles } from './files';
import { Project } from './ast/project';
import { extractRoutes, type ExtractedRoute } from './extract/routes';
import { extractForms } from './extract/forms';
import { extractActions, type ExtractedAction, type Injection } from './extract/actions';
import type { FrontdoorOptions } from './options';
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
function shippable<T extends { source?: SourceLocation }>(node: T, root: string): T {
  if (!node.source) return node;
  const file = toPosix(node.source.file);
  const absolute = file.startsWith('/') || /^[A-Za-z]:\//.test(file);
  let rel = absolute ? posix.relative(toPosix(root), file) : file;
  // Outside the project (a linked package, say): keep only the file name.
  if (rel.startsWith('..') || /^[A-Za-z]:\//.test(rel) || rel.startsWith('/')) rel = posix.basename(file);
  return { ...node, source: { ...node.source, file: rel } };
}

/** Analyze a project and produce its Frontdoor manifest. */
export async function analyzeProject(root: string, options: FrontdoorOptions, context: { aliases?: readonly ImportAlias[] } = {}): Promise<AnalysisResult> {
  const files = await collectSourceFiles(root, options);
  const project = new Project(root, [...(context.aliases ?? []), ...(await readTsconfigAliases(root))]);
  await project.load(files);
  const routes = extractRoutes(project);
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
  return { manifest, diagnostics, files, project, routes, actions, injections };
}
