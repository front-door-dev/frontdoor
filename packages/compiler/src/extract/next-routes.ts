import { posix } from 'node:path';
import type * as t from '@babel/types';
import { pathParams } from '@front-door/core';
import type { ModuleInfo, Project } from '../ast/project';
import { toPosix } from '../files';
import { joinPath, titleFromName, type ComponentRef, type ExtractedRoute } from './routes';

const PAGE_FILE = /(?:^|\/)page\.[jt]sx?$/;
const LAYOUT_FILE = /(?:^|\/)layout\.[jt]sx?$/;
const PAGES_SOURCE_EXT = /\.[jt]sx?$/;
const PAGES_IGNORED = /^(?:_app|_document|_error|404|500|middleware)$/;

/** True when a module begins with the React `'use client'` directive. */
export function isClientModule(mod: ModuleInfo): boolean {
  if (mod.ast.program.directives?.some((d) => d.value.value === 'use client')) return true;
  const first = mod.ast.program.body[0];
  return (
    first?.type === 'ExpressionStatement' &&
    first.expression.type === 'StringLiteral' &&
    first.expression.value === 'use client'
  );
}

function appRelative(root: string, file: string): { appRoot: string; rel: string } | undefined {
  const relFromRoot = posix.relative(toPosix(root), toPosix(file));
  if (relFromRoot.startsWith('app/')) {
    return { appRoot: posix.join(toPosix(root), 'app'), rel: relFromRoot.slice('app/'.length) };
  }
  if (relFromRoot.startsWith('src/app/')) {
    return { appRoot: posix.join(toPosix(root), 'src/app'), rel: relFromRoot.slice('src/app/'.length) };
  }
  return undefined;
}

function pagesRelative(root: string, file: string): { pagesRoot: string; rel: string } | undefined {
  const relFromRoot = posix.relative(toPosix(root), toPosix(file));
  if (relFromRoot.startsWith('pages/')) {
    return { pagesRoot: posix.join(toPosix(root), 'pages'), rel: relFromRoot.slice('pages/'.length) };
  }
  if (relFromRoot.startsWith('src/pages/')) {
    return { pagesRoot: posix.join(toPosix(root), 'src/pages'), rel: relFromRoot.slice('src/pages/'.length) };
  }
  return undefined;
}

function segmentToPathPart(seg: string): string | undefined {
  // Route groups `(marketing)` and parallel slots `@modal` do not appear in the URL path.
  if ((seg.startsWith('(') && seg.endsWith(')')) || seg.startsWith('@')) return undefined;
  // Intercepting route prefixes `(.)`, `(..)`, `(...)`
  const clean = seg.replace(/^\(\.+\)/, '');
  if (!clean) return undefined;
  // Optional catch-all `[[...slug]]` or catch-all `[...slug]`
  if (/^\[\[\.\.\.([^\]]+)\]\]$/.test(clean) || /^\[\.\.\.([^\]]+)\]$/.test(clean)) return '*';
  // Dynamic segment `[id]` -> `:id`
  const dyn = /^\[([^\]]+)\]$/.exec(clean);
  if (dyn) return `:${dyn[1]}`;
  return clean;
}

function defaultExportComponent(project: Project, file: string): ComponentRef | undefined {
  const resolved = project.resolveExport(file, 'default');
  if (resolved && resolved.file) {
    return { file: resolved.file, name: resolved.name, node: resolved.node };
  }
  const mod = project.modules.get(file);
  if (!mod) return undefined;
  for (const stmt of mod.ast.program.body) {
    if (stmt.type === 'ExportDefaultDeclaration') {
      const d = stmt.declaration;
      if (d.type === 'FunctionDeclaration' && d.id) return { file, name: d.id.name, node: d };
      return { file, name: 'default', node: d as t.Node };
    }
  }
  return undefined;
}

function staticMetadataTitle(mod: ModuleInfo): { title?: string; description?: string } {
  for (const stmt of mod.ast.program.body) {
    if (stmt.type !== 'ExportNamedDeclaration' || stmt.declaration?.type !== 'VariableDeclaration') continue;
    for (const decl of stmt.declaration.declarations) {
      if (decl.id.type !== 'Identifier' || decl.id.name !== 'metadata' || decl.init?.type !== 'ObjectExpression') continue;
      let title: string | undefined;
      let description: string | undefined;
      for (const prop of decl.init.properties) {
        if (prop.type !== 'ObjectProperty' || prop.key.type !== 'Identifier') continue;
        if (prop.key.name === 'title' && prop.value.type === 'StringLiteral') title = prop.value.value;
        if (prop.key.name === 'description' && prop.value.type === 'StringLiteral') description = prop.value.value;
      }
      return { title, description };
    }
  }
  return {};
}

/**
 * Extract Frontdoor routes from a Next.js App Router filesystem tree (`app/` or `src/app/`).
 * Supports layouts, dynamic `[param]` and `[...catchAll]` segments, `(group)` directories,
 * `@slot` parallel routes, and static `export const metadata = { title, description }`.
 */
export function extractNextAppRoutes(project: Project): ExtractedRoute[] {
  const files = [...project.modules.keys()].sort();
  const layoutsByDir = new Map<string, ComponentRef>();

  for (const file of files) {
    if (!LAYOUT_FILE.test(file)) continue;
    const info = appRelative(project.root, file);
    if (!info) continue;
    const comp = defaultExportComponent(project, file);
    if (comp) layoutsByDir.set(posix.dirname(file), comp);
  }

  const out: ExtractedRoute[] = [];
  const seenPaths = new Set<string>();

  for (const file of files) {
    if (!PAGE_FILE.test(file)) continue;
    const info = appRelative(project.root, file);
    if (!info) continue;
    const dirRel = posix.dirname(info.rel);
    const rawSegments = dirRel === '.' ? [] : dirRel.split('/').filter(Boolean);
    // Skip parallel slot subtrees (`@modal/...`) that only render into a parent layout slot.
    if (rawSegments.some((s) => s.startsWith('@'))) continue;

    let fullPath = '/';
    for (const seg of rawSegments) {
      const part = segmentToPathPart(seg);
      if (part) fullPath = joinPath(fullPath, part);
    }
    if (seenPaths.has(fullPath)) continue;
    seenPaths.add(fullPath);

    const components: ComponentRef[] = [];
    let curDir = info.appRoot;
    const rootLayout = layoutsByDir.get(curDir);
    if (rootLayout) components.push(rootLayout);
    for (const seg of rawSegments) {
      curDir = posix.join(curDir, seg);
      const lay = layoutsByDir.get(curDir);
      if (lay) components.push(lay);
    }
    const pageComp = defaultExportComponent(project, file);
    if (pageComp) components.push(pageComp);

    const mod = project.modules.get(file)!;
    const meta = staticMetadataTitle(mod);
    const lastSeg = [...rawSegments].reverse().find((s) => !s.startsWith('(') && !s.startsWith('[')) ?? (fullPath === '/' ? 'Home' : pageComp?.name ?? 'Page');
    const title = meta.title ?? titleFromName(pageComp && pageComp.name !== 'default' && pageComp.name !== 'Page' ? pageComp.name : lastSeg);

    out.push({
      components,
      route: {
        id: `route:${fullPath}`,
        path: fullPath,
        ...(title ? { title } : {}),
        ...(meta.description ? { description: meta.description } : {}),
        params: pathParams(fullPath),
        ...(pageComp ? { component: pageComp.name } : {}),
        source: { file, line: 1, column: 0 },
      },
    });
  }

  return out.sort((a, b) => a.route.path.localeCompare(b.route.path));
}

/**
 * Extract Frontdoor routes from a Next.js Pages Router filesystem tree (`pages/` or `src/pages/`).
 * Supports `index`, nested directories, `[param]`, `[...slug]` / `[[...slug]]`, and `_app` root wrapper.
 * Ignores `api/*`, `_app`, `_document`, `_error`, `404`, `500`, and `middleware`.
 */
export function extractNextPagesRoutes(project: Project): ExtractedRoute[] {
  const files = [...project.modules.keys()].sort();
  const appWrapperByRoot = new Map<string, ComponentRef>();

  for (const file of files) {
    const info = pagesRelative(project.root, file);
    if (!info) continue;
    const stem = info.rel.replace(PAGES_SOURCE_EXT, '');
    if (stem === '_app') {
      const comp = defaultExportComponent(project, file);
      if (comp) appWrapperByRoot.set(info.pagesRoot, comp);
    }
  }

  const out: ExtractedRoute[] = [];
  const seenPaths = new Set<string>();

  for (const file of files) {
    if (!PAGES_SOURCE_EXT.test(file)) continue;
    const info = pagesRelative(project.root, file);
    if (!info) continue;
    if (info.rel === 'api' || info.rel.startsWith('api/') || /^api\.[jt]sx?$/.test(info.rel)) continue;

    const stem = info.rel.replace(PAGES_SOURCE_EXT, '');
    const rawSegments = stem.split('/').filter(Boolean);
    if (rawSegments.length === 0) continue;
    const leaf = rawSegments[rawSegments.length - 1]!;
    if (rawSegments.length === 1 && PAGES_IGNORED.test(leaf)) continue;
    if (leaf.startsWith('_')) continue;

    const urlSegments = leaf === 'index' ? rawSegments.slice(0, -1) : rawSegments;
    let fullPath = '/';
    for (const seg of urlSegments) {
      const part = segmentToPathPart(seg);
      if (part) fullPath = joinPath(fullPath, part);
    }
    if (seenPaths.has(fullPath)) continue;
    seenPaths.add(fullPath);

    const components: ComponentRef[] = [];
    const appComp = appWrapperByRoot.get(info.pagesRoot);
    if (appComp) components.push(appComp);
    const pageComp = defaultExportComponent(project, file);
    if (pageComp) components.push(pageComp);

    const lastNamed = [...urlSegments].reverse().find((s) => !s.startsWith('[')) ?? (fullPath === '/' ? 'Home' : pageComp?.name ?? 'Page');
    const title = titleFromName(pageComp && pageComp.name !== 'default' && pageComp.name !== 'Page' ? pageComp.name : lastNamed);

    out.push({
      components,
      route: {
        id: `route:${fullPath}`,
        path: fullPath,
        ...(title ? { title } : {}),
        params: pathParams(fullPath),
        ...(pageComp ? { component: pageComp.name } : {}),
        source: { file, line: 1, column: 0 },
      },
    });
  }

  return out.sort((a, b) => a.route.path.localeCompare(b.route.path));
}

/** Extract Next.js routes from both App Router (`app/`) and Pages Router (`pages/`). */
export function extractNextRoutes(project: Project): ExtractedRoute[] {
  const appRoutes = extractNextAppRoutes(project);
  const pagesRoutes = extractNextPagesRoutes(project);
  if (pagesRoutes.length === 0) return appRoutes;
  if (appRoutes.length === 0) return pagesRoutes;
  const seen = new Set(appRoutes.map((r) => r.route.path));
  return [...appRoutes, ...pagesRoutes.filter((r) => !seen.has(r.route.path))];
}
