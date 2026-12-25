import { readFile } from 'node:fs/promises';
import { basename, posix, resolve } from 'node:path';
import { IR_VERSION, validateManifest, type AppInfo, type Diagnostic, type FrontdoorManifest, type SourceLocation } from '@front-door/core';
import {
  extractActions,
  extractForms,
  Project,
  readTsconfigAliases,
  toPosix,
  type CoverageMiss,
  type CoverageReport,
  type ExpectedMiss,
  type ExtractedRoute,
  type FrontdoorOptions,
  type ImportAlias,
  type Injection,
} from '@front-door/compiler';
import type { EmittedModule } from './tree';

/** How attributes are written in the framework's template syntax. */
export interface AttributeSyntax {
  /** `data-fd-key` bound to an expression that is already in template syntax. */
  key(expression: string): string;
}

/** A virtual JSX module standing in for a component file. */
export interface VirtualModule extends EmittedModule {
  /** Path the module is analyzed under, e.g. `/app/src/Card.vue.tsx`. */
  file: string;
  /** The real file it stands for. */
  source: string;
  /** Translate a key expression the analysis built itself (`offer.id`) to template syntax (`offer().id`). */
  toTemplate?(expression: string): string;
}

export interface PreparedApp {
  virtual: VirtualModule[];
  /** Other modules to analyze as they are (`.ts`, `.js`), keyed by path. */
  plain: ReadonlyMap<string, string>;
  /** Attributes the adapter injects itself, such as field names. */
  injections?: Injection[];
  diagnostics?: Diagnostic[];
  routes(project: Project): ExtractedRoute[];
}

export interface FrameworkSupport {
  /** Written to `manifest.app.framework`. */
  framework: string;
  syntax: AttributeSyntax;
  noRoutes: string;
}

export interface AppAnalysis {
  manifest: FrontdoorManifest;
  diagnostics: Diagnostic[];
  injections: Injection[];
  coverage: CoverageReport;
}

const KEY_ATTR = /^data-fd-key=\{String\(([\s\S]*)\)\}$/;

async function packageName(root: string): Promise<string> {
  try {
    const pkg = JSON.parse(await readFile(`${root}/package.json`, 'utf8')) as { name?: string };
    if (pkg.name) return pkg.name;
  } catch {
    // no package.json
  }
  return basename(root);
}

/** The manifest is published, so it must not contain the absolute paths of the build machine. */
function relativeFile(file: string, root: string): string {
  const rel = posix.relative(root, toPosix(file));
  return rel.startsWith('..') || /^[A-Za-z]:\//.test(rel) ? posix.basename(file) : rel;
}

async function expectedMisses(root: string, opt: FrontdoorOptions['expectedMisses'], diagnostics: Diagnostic[]): Promise<ExpectedMiss[]> {
  if (!opt) return [];
  if (typeof opt !== 'string') return opt;
  try {
    const parsed = JSON.parse(await readFile(resolve(root, opt), 'utf8')) as ExpectedMiss[] | { expectedMisses?: ExpectedMiss[]; misses?: ExpectedMiss[] };
    return Array.isArray(parsed) ? parsed : (parsed.expectedMisses ?? parsed.misses ?? []);
  } catch (e) {
    diagnostics.push({ level: 'warning', message: `Could not read expectedMisses from ${opt}: ${(e as Error).message}` });
    return [];
  }
}

const isExpected = (miss: CoverageMiss, e: ExpectedMiss) =>
  (miss.file === toPosix(e.file) || miss.file.endsWith(`/${toPosix(e.file)}`)) && (!e.element || e.element === miss.element) && (e.line === undefined || e.line === miss.line);

/** Analyze an app whose templates were turned into virtual JSX modules, and map the results back to the real files. */
export async function analyzeApp(rawRoot: string, app: PreparedApp, options: FrontdoorOptions, support: FrameworkSupport, aliases: readonly ImportAlias[] = []): Promise<AppAnalysis> {
  const root = toPosix(resolve(rawRoot));
  const project = new Project(root, [...aliases, ...(await readTsconfigAliases(root))]);
  const virtual = new Map(app.virtual.map((v) => [toPosix(v.file), v]));
  for (const [file, code] of app.plain) project.addSource(file, code);
  for (const [file, v] of virtual) project.addSource(file, v.code);

  const marks = new Map<string, VirtualModule['marks'][number]>();
  for (const [file, v] of virtual)
    for (const m of v.marks) {
      marks.set(`${file}@${m.tagEnd}`, m);
      marks.set(`${file}:${m.line}:${m.column}`, m);
    }
  const real = (loc: SourceLocation): SourceLocation & { element?: string } => {
    const v = virtual.get(toPosix(loc.file));
    if (!v) return loc;
    const m = marks.get(`${toPosix(loc.file)}:${loc.line}:${loc.column}`);
    return m ? { file: m.source.file, line: m.source.line, column: m.source.column, element: m.written } : { file: v.source, line: 1, column: 0 };
  };

  const diagnostics: Diagnostic[] = [...(app.diagnostics ?? []), ...project.diagnostics.map((d) => (d.source ? { ...d, source: { file: real(d.source).file, line: d.source.line, column: d.source.column } } : d))];
  const routes = app.routes(project);
  if (routes.length === 0) diagnostics.push({ level: 'warning', message: support.noRoutes });
  const forms = await extractForms(project);
  for (const f of forms) for (const w of f.warnings) diagnostics.push({ level: 'warning', message: `${f.component} form: ${w}`, source: { ...real({ file: f.file, ...f.loc }) } });
  const extracted = await extractActions(project, { routes, forms });

  const injections: Injection[] = [...(app.injections ?? [])];
  for (const inj of extracted.injections) {
    const v = virtual.get(inj.file);
    if (!v) continue;
    const at = marks.get(`${inj.file}@${inj.pos}`)?.source;
    if (at?.tagEnd === undefined) continue;
    const key = KEY_ATTR.exec(inj.attr)?.[1];
    injections.push({ file: at.file, pos: at.tagEnd, attr: key === undefined ? inj.attr : support.syntax.key(v.keys.get(key) ?? v.toTemplate?.(key) ?? key) });
  }

  // One bad action must not take the others down: the runtime refuses an invalid manifest.
  const invalid = new Map<number, string[]>();
  const probe = validateManifest({ irVersion: IR_VERSION, app: { name: 'x' }, routes: routes.map((r) => r.route), actions: extracted.actions.map((a) => a.action) });
  for (const message of probe.errors) {
    const i = /^actions\[(\d+)\]/.exec(message)?.[1];
    if (i) invalid.set(Number(i), [...(invalid.get(Number(i)) ?? []), message]);
  }
  const located = extracted.actions.map((a) => ({ ...a, source: a.action.source ? real(a.action.source) : undefined }));
  const actions = located.filter((a, i) => {
    const errors = invalid.get(i);
    if (errors) diagnostics.push({ level: 'warning', message: `Left out tool ${a.action.name}: ${errors.join('; ')}`, ...(a.source ? { source: a.source } : {}) });
    return !errors;
  });
  for (const a of actions)
    if (a.autoGuard) diagnostics.push({ level: 'info', message: `${a.action.name} will ask the user before it runs: ${a.autoGuard}. Add data-frontdoor-confirm="false" to opt out.`, ...(a.source ? { source: a.source } : {}) });

  const published = (s: SourceLocation): SourceLocation => ({ file: relativeFile(s.file, root), line: s.line, column: s.column });
  const info: AppInfo = { name: options.app?.name ?? (await packageName(root)), framework: support.framework, ...options.app };
  const manifest: FrontdoorManifest = {
    irVersion: IR_VERSION,
    app: info,
    routes: routes.map((r) => (r.route.source ? { ...r.route, source: published(real(r.route.source)) } : r.route)),
    actions: actions.map((a) => ({ ...a.action, ...(a.source ? { source: published(a.source) } : {}) })),
    ...(options.representativeQueries ? { representativeQueries: options.representativeQueries } : {}),
  };
  diagnostics.push(...validateManifest(manifest).errors.map((message): Diagnostic => ({ level: 'error', message })));

  const expected = await expectedMisses(root, options.expectedMisses, diagnostics);
  // `<BaseButton><slot /></BaseButton>` inside `IconButton`: every use of IconButton is checked instead.
  const forwards = (m: CoverageMiss) => virtual.has(toPosix(m.file)) && marks.get(`${toPosix(m.file)}:${m.line}:${m.column}`)?.forwards;
  const misses = extracted.coverage.misses.filter((m) => !forwards(m)).map((m): CoverageMiss => {
    const at = real(m);
    return { file: relativeFile(at.file, root), line: at.line, column: at.column, element: at.element ?? m.element, reason: m.reason };
  });
  // A template that could not be analyzed may hold any number of controls: never report it as covered.
  for (const v of virtual.values())
    if (!project.modules.has(toPosix(v.file))) misses.push({ file: relativeFile(v.source, root), line: 1, column: 0, element: 'template', reason: 'this file could not be analyzed' });
  const uncovered = misses.filter((m) => !expected.some((e) => isExpected(m, e)));
  for (const u of uncovered)
    diagnostics.push({ level: options.failOnUncovered ? 'error' : 'info', message: `Uncovered <${u.element}>: ${u.reason}`, source: { file: u.file, line: u.line, column: u.column } });

  return {
    manifest,
    diagnostics,
    injections,
    coverage: { covered: extracted.coverage.covered, ignored: extracted.coverage.ignored, expectedMisses: misses.length - uncovered.length, uncovered },
  };
}
