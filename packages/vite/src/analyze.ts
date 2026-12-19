import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { IR_VERSION, validateManifest, type AppInfo, type Diagnostic, type FrontdoorManifest } from '@front-door/core';
import { collectSourceFiles } from './files';
import { Project } from './ast/project';
import { extractRoutes, type ExtractedRoute } from './extract/routes';
import { extractForms } from './extract/forms';
import { extractActions, type ExtractedAction, type Injection } from './extract/actions';
import type { FrontdoorOptions } from './options';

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

/** Analyze a project and produce its Frontdoor manifest. */
export async function analyzeProject(root: string, options: FrontdoorOptions): Promise<AnalysisResult> {
  const files = await collectSourceFiles(root, options);
  const project = new Project(root);
  await project.load(files);
  const routes = extractRoutes(project);
  const forms = await extractForms(project);
  const { actions, injections } = await extractActions(project, { routes, forms });
  const app: AppInfo = { name: options.app?.name ?? (await defaultAppName(root)), framework: 'react', ...options.app };
  const manifest: FrontdoorManifest = {
    irVersion: IR_VERSION,
    app,
    routes: routes.map((r) => r.route),
    actions: actions.map((a) => a.action),
    ...(options.representativeQueries ? { representativeQueries: options.representativeQueries } : {}),
  };
  const diagnostics: Diagnostic[] = [
    ...project.diagnostics,
    ...validateManifest(manifest).errors.map((message): Diagnostic => ({ level: 'error', message })),
  ];
  for (const f of forms)
    for (const w of f.warnings) diagnostics.push({ level: 'warning', message: `${f.component} form: ${w}`, source: { file: f.file, line: f.loc.line, column: f.loc.column } });
  if (routes.length === 0) diagnostics.push({ level: 'warning', message: 'No React Router routes found (createBrowserRouter / <Routes>).' });
  return { manifest, diagnostics, files, project, routes, actions, injections };
}
