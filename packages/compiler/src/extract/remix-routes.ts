import { posix } from 'node:path';
import type * as t from '@babel/types';
import { pathParams, type JsonSchema, type ObjectJsonSchema } from '@front-door/core';
import { unwrapExpression, type Project } from '../ast/project';
import { toPosix } from '../files';
import { joinPath, titleFromName, type ComponentRef, type ExtractedRoute } from './routes';
import { compileSchemaNode, findParsedSchema } from './schema-compiler';

const ROUTES_CONFIG_FILE = /(?:^|\/)(?:app|src)\/routes\.[jt]s$/;
const ROOT_FILE = /(?:^|\/)(?:app|src)\/root\.[jt]sx?$/;
const FLAT_ROUTE_RE = /^(?:app|src)\/routes\/(.+)\.[jt]sx?$/;

function resolveRouteModuleComponent(project: Project, file: string): ComponentRef | undefined {
  for (const expName of ['default', 'Component']) {
    const resolved = project.resolveExport(file, expName);
    if (resolved && resolved.external === undefined) {
      return { file: resolved.file, name: resolved.name, node: resolved.node };
    }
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

function resolveRouteFilePath(project: Project, configDir: string, relSpec: string): string | undefined {
  const clean = relSpec.replace(/^\.\//, '');
  const direct = posix.join(configDir, clean);
  if (project.modules.has(direct)) return direct;
  return project.resolveImport(posix.join(configDir, 'routes.ts'), `./${clean}`);
}

interface ConfigRouteEntry {
  path?: string;
  index?: boolean;
  isLayout?: boolean;
  file?: string;
  children: ConfigRouteEntry[];
}

function parseRoutesConfigExpr(project: Project, configFile: string, raw: t.Node): ConfigRouteEntry[] {
  const n = unwrapExpression(raw);
  if (n.type === 'Identifier') {
    const sym = project.resolveBinding(configFile, n.name);
    if (sym?.node && sym.external === undefined && sym.node !== n) {
      return parseRoutesConfigExpr(project, sym.file, sym.node);
    }
    return [];
  }
  if (n.type === 'ArrayExpression') {
    return n.elements.flatMap((el) => {
      if (!el) return [];
      if (el.type === 'SpreadElement') return parseRoutesConfigExpr(project, configFile, el.argument);
      return parseRoutesConfigExpr(project, configFile, el);
    });
  }
  if (n.type === 'CallExpression' && n.callee.type === 'Identifier') {
    const fn = n.callee.name;
    const args = n.arguments;
    const str = (idx: number): string | undefined => {
      const a = args[idx] ? unwrapExpression(args[idx]) : undefined;
      return a?.type === 'StringLiteral' ? a.value : undefined;
    };
    if (fn === 'index') {
      return [{ index: true, file: str(0), children: [] }];
    }
    if (fn === 'route') {
      const p = str(0);
      const f = str(1);
      const children = args[2] && args[2].type !== 'SpreadElement' ? parseRoutesConfigExpr(project, configFile, args[2]) : [];
      return [{ path: p, file: f, children }];
    }
    if (fn === 'layout') {
      const f = str(0);
      const children = args[1] && args[1].type !== 'SpreadElement' ? parseRoutesConfigExpr(project, configFile, args[1]) : [];
      return [{ isLayout: true, file: f, children }];
    }
    if (fn === 'prefix') {
      const pre = str(0) ?? '';
      const children = args[1] && args[1].type !== 'SpreadElement' ? parseRoutesConfigExpr(project, configFile, args[1]) : [];
      return [{ path: pre, children }];
    }
  }
  return [];
}

function normalizeRemixSegment(seg: string): string | undefined {
  if (!seg || seg.startsWith('_')) return undefined;
  // `orders_.new` opts out of the `orders` layout and is `/orders/new` in the URL.
  if (seg.length > 1 && seg.endsWith('_')) return normalizeRemixSegment(seg.slice(0, -1));
  if (seg === '$' || seg === '*') return '*';
  // Optional segment `($lang)` -> `:lang?` or dynamic `$id` -> `:id`
  const optDyn = /^\(\$([^)]+)\)$/.exec(seg);
  if (optDyn) return `:${optDyn[1]}?`;
  const optStatic = /^\(([^)]+)\)$/.exec(seg);
  if (optStatic) return optStatic[1];
  if (seg.startsWith('$')) return `:${seg.slice(1)}`;
  return seg;
}

/**
 * Extract routes from React Router v7 Framework Mode (`app/routes.ts`) and Remix / `@react-router/fs-routes`
 * flat-file conventions (`app/routes/_index.tsx`, `app/routes/orders.$id.tsx`, `app/routes/_auth.account.tsx`).
 */
export function extractRemixRoutes(project: Project): ExtractedRoute[] {
  const files = [...project.modules.keys()].sort();
  const rootFile = files.find((f) => ROOT_FILE.test(f));
  const rootComp = rootFile ? resolveRouteModuleComponent(project, rootFile) : undefined;

  // 1. Check `app/routes.ts` / `src/routes.ts` (`@react-router/dev/routes`)
  const configFile = files.find((f) => ROUTES_CONFIG_FILE.test(f));
  if (configFile) {
    const mod = project.modules.get(configFile)!;
    const defaultStmt = mod.ast.program.body.find((s): s is t.ExportDefaultDeclaration => s.type === 'ExportDefaultDeclaration');
    if (defaultStmt) {
      const entries = parseRoutesConfigExpr(project, configFile, defaultStmt.declaration as t.Node);
      if (entries.length > 0) {
        const configDir = posix.dirname(configFile);
        const out = new Map<string, ExtractedRoute>();

        const walk = (entry: ConfigRouteEntry, basePath: string, chain: ComponentRef[]) => {
          const modPath = entry.file ? resolveRouteFilePath(project, configDir, entry.file) : undefined;
          const comp = modPath ? resolveRouteModuleComponent(project, modPath) : undefined;
          const nextChain = comp ? [...chain, comp] : chain;

          let ownPath: string | undefined;
          if (entry.index) {
            ownPath = basePath;
          } else if (entry.path !== undefined) {
            const normSegs = entry.path
              .split('/')
              .filter(Boolean)
              .map((s) => (s === '*' || s === '$' ? '*' : s.startsWith('$') ? `:${s.slice(1)}` : s));
            ownPath = normSegs.length ? joinPath(basePath, normSegs.join('/')) : basePath;
          }

          const hasIndexChild = entry.children.some((c) => c.index);
          if (ownPath !== undefined && !entry.isLayout && modPath && !hasIndexChild) {
            const routeId = `route:${ownPath}`;
            if (!out.has(routeId)) {
              const fallback = ownPath === '/' ? 'Home' : ownPath.split('/').filter((s) => s && !s.startsWith(':')).pop() ?? 'Page';
              const title = titleFromName(comp && comp.name !== 'default' && comp.name !== 'Component' ? comp.name : fallback);
              out.set(routeId, {
                components: nextChain,
                route: {
                  id: routeId,
                  path: ownPath,
                  title,
                  params: pathParams(ownPath),
                  ...(comp ? { component: comp.name } : {}),
                  source: { file: modPath, line: 1, column: 0 },
                },
              });
            }
          }

          for (const child of entry.children) {
            walk(child, ownPath ?? basePath, nextChain);
          }
        };

        const initialChain = rootComp ? [rootComp] : [];
        for (const e of entries) walk(e, '/', initialChain);
        return [...out.values()].sort((a, b) => a.route.path.localeCompare(b.route.path));
      }
    }
  }

  // 2. Check Remix v2 / `@react-router/fs-routes` flat-file `app/routes/*.tsx`
  const routeFiles: { file: string; stem: string; tokens: string[] }[] = [];
  for (const file of files) {
    const rel = posix.relative(toPosix(project.root), toPosix(file));
    const m = FLAT_ROUTE_RE.exec(rel);
    if (!m) continue;
    // Skip SvelteKit `+page` / `+layout` files if any exist
    if (m[1]!.includes('+')) continue;
    const stem = m[1]!.replace(/\/route$/, '');
    const tokens = stem.split(/[./]/).filter(Boolean);
    routeFiles.push({ file, stem, tokens });
  }
  if (routeFiles.length === 0) return [];

  // A file is the layout of every file its name is a prefix of: `_auth` of `_auth.account`, `orders` of `orders.$id`.
  const isParentOf = (p: string[], c: string[]) => p.length < c.length && p.every((tok, i) => tok === c[i]);
  // A layout is a page of its own only when it has a path and no index route.
  const layoutFiles = new Set(
    routeFiles
      .filter((rf) => {
        const children = routeFiles.filter((other) => isParentOf(rf.tokens, other.tokens));
        return children.length > 0 && (rf.tokens.at(-1)!.startsWith('_') || children.some((c) => c.tokens.length === rf.tokens.length + 1 && c.tokens.at(-1) === '_index'));
      })
      .map((rf) => rf.file),
  );

  const out = new Map<string, ExtractedRoute>();
  for (const rf of routeFiles) {
    if (layoutFiles.has(rf.file)) continue;
    let fullPath = '/';
    for (const tok of rf.tokens) {
      const part = normalizeRemixSegment(tok);
      if (part) fullPath = joinPath(fullPath, part);
    }
    const routeId = `route:${fullPath}`;
    if (out.has(routeId)) continue;

    const components: ComponentRef[] = [];
    if (rootComp) components.push(rootComp);
    for (const parent of routeFiles.filter((other) => isParentOf(other.tokens, rf.tokens)).sort((x, y) => x.tokens.length - y.tokens.length)) {
      const layout = resolveRouteModuleComponent(project, parent.file);
      if (layout) components.push(layout);
    }
    const pageComp = resolveRouteModuleComponent(project, rf.file);
    if (pageComp) components.push(pageComp);

    const lastNamed = [...rf.tokens].reverse().find((t) => t !== '_index' && !t.startsWith('$') && !t.startsWith('_')) ?? (fullPath === '/' ? 'Home' : 'Page');
    const title = titleFromName(pageComp && pageComp.name !== 'default' && pageComp.name !== 'Component' ? pageComp.name : lastNamed);
    out.set(routeId, {
      components,
      route: {
        id: routeId,
        path: fullPath,
        title,
        params: pathParams(fullPath),
        ...(pageComp ? { component: pageComp.name } : {}),
        source: { file: rf.file, line: 1, column: 0 },
      },
    });
  }

  return [...out.values()].sort((a, b) => a.route.path.localeCompare(b.route.path));
}

/**
 * Extract an input `ObjectJsonSchema` from a Remix / React Router v7 route module's
 * exported `action` or `clientAction` function when it parses incoming FormData with a schema.
 */
export async function extractRemixRouteActionSchema(
  project: Project,
  currentFile: string,
  actionPathAttr: string | undefined,
  routes: readonly ExtractedRoute[],
): Promise<ObjectJsonSchema | undefined> {
  let targetFile = currentFile;
  if (actionPathAttr && actionPathAttr.startsWith('/')) {
    const cleanTarget = actionPathAttr.split('?')[0]!;
    const hit = routes.find((r) => r.route.path === cleanTarget);
    if (hit?.route.source?.file) targetFile = hit.route.source.file;
  }

  let actionNode: t.Node | undefined;
  for (const expName of ['clientAction', 'action']) {
    const resolved = project.resolveExport(targetFile, expName);
    if (resolved && resolved.external === undefined && resolved.node) {
      actionNode = resolved.node;
      targetFile = resolved.file;
      break;
    }
  }
  if (!actionNode) return undefined;

  const schemaExpr = findParsedSchema(project, targetFile, actionNode);
  if (!schemaExpr) return undefined;

  const compiled = (await compileSchemaNode(project, targetFile, schemaExpr)).schema;
  if (compiled.type !== 'object' || !compiled.properties || Object.keys(compiled.properties).length === 0) {
    return undefined;
  }
  return {
    ...(compiled as ObjectJsonSchema),
    type: 'object',
    additionalProperties: false,
  } as JsonSchema & ObjectJsonSchema;
}
