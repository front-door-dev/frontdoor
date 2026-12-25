import type * as t from '@babel/types';
import { pathParams, type ObjectJsonSchema } from '@front-door/core';
import { unwrapExpression, type Project } from '../ast/project';
import { traverse } from '../ast/traverse';
import { joinPath, titleFromName, type ComponentRef, type ExtractedRoute } from './routes';
import { findParsedSchema, staticSchemaToJsonSchema } from './schema-compiler';

export interface TanStackExtractedRoute extends ExtractedRoute {
  searchSchema?: ObjectJsonSchema;
}

const CREATE_ROOT_NAMES = new Set(['createRootRoute', 'createRootRouteWithContext']);
const CREATE_CODE_ROUTE_NAMES = new Set(['createRoute']);
const CREATE_FILE_ROUTE_NAMES = new Set(['createFileRoute', 'createLazyFileRoute']);

/** Convert TanStack Router path syntax (`/orders/$orderId`, `/docs/$`, `/_auth/trips`) to Frontdoor IR (`/orders/:orderId`, `/docs/*`, `/trips`). */
export function normalizeTanStackPath(raw: string): string {
  const parts = raw
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const part of parts) {
    // `(group)` folders are not in the URL; `posts_` opts out of the `posts` layout and is `posts` in the URL.
    if (/^\(.*\)$/.test(part)) continue;
    const seg = part.length > 1 && part.endsWith('_') ? part.slice(0, -1) : part;
    // Pathless layout route (`_auth`, `_layout`) contributes layout component, not URL segment
    if (seg.startsWith('_') && !seg.startsWith('$_')) continue;
    if (seg === '$' || seg === '*' || seg.startsWith('$_') || seg.endsWith('$')) {
      out.push('*');
    } else if (seg.startsWith('$')) {
      out.push(`:${seg.slice(1).replace(/[{}]/g, '')}`);
    } else {
      out.push(seg);
    }
  }
  return out.length === 0 ? '/' : `/${out.join('/')}`;
}

function objectProps(obj: t.ObjectExpression): Map<string, t.Node> {
  const m = new Map<string, t.Node>();
  for (const p of obj.properties) {
    if (p.type === 'ObjectProperty' && !p.computed) {
      const k = p.key.type === 'Identifier' ? p.key.name : p.key.type === 'StringLiteral' ? p.key.value : undefined;
      if (k) m.set(k, unwrapExpression(p.value));
    } else if (p.type === 'ObjectMethod' && p.key.type === 'Identifier') {
      m.set(p.key.name, p);
    }
  }
  return m;
}

function resolveComponentRef(project: Project, file: string, node: t.Node | undefined): ComponentRef | undefined {
  if (!node) return undefined;
  const n = unwrapExpression(node);
  if (n.type === 'Identifier') {
    const sym = project.resolveBinding(file, n.name);
    if (sym && sym.external === undefined) return { file: sym.file, name: sym.name, node: sym.node };
    return { file, name: n.name };
  }
  if (n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') {
    const name = n.type === 'FunctionExpression' && n.id ? n.id.name : `RouteComponent_${n.start ?? 0}`;
    return { file, name, node: n };
  }
  return undefined;
}

function extractSearchSchema(project: Project, file: string, validateNode: t.Node | undefined): ObjectJsonSchema | undefined {
  if (!validateNode) return undefined;
  let target: t.Node = unwrapExpression(validateNode);

  // Support `validateSearch: (search) => SearchSchema.parse(search)` as well as `validateSearch: SearchSchema`
  if (target.type === 'ArrowFunctionExpression' || target.type === 'FunctionExpression' || target.type === 'ObjectMethod') {
    const foundParseObj = findParsedSchema(project, file, target.body);
    if (!foundParseObj) return undefined;
    target = foundParseObj;
  }

  const compiled = staticSchemaToJsonSchema(project, file, target).schema;
  if (compiled.type !== 'object' || !compiled.properties || Object.keys(compiled.properties).length === 0) {
    return undefined;
  }
  return {
    ...(compiled as ObjectJsonSchema),
    type: 'object',
    additionalProperties: false,
  };
}

interface RawCodeRoute {
  key: string;
  file: string;
  varName?: string;
  isRoot: boolean;
  parentRef?: { file: string; name: string };
  rawPath?: string;
  isLayoutIdOnly?: boolean;
  component?: ComponentRef;
  searchSchema?: ObjectJsonSchema;
  loc: { line: number; column: number };
}

interface RawFileRoute {
  file: string;
  rawId: string;
  isLayoutOnly: boolean;
  component?: ComponentRef;
  searchSchema?: ObjectJsonSchema;
  loc: { line: number; column: number };
}

/**
 * Extract routes from TanStack Router (`@tanstack/react-router`) projects:
 * - Code-based `createRootRoute(...)` + `createRoute({ getParentRoute, path, component, validateSearch })`
 * - File-based `createFileRoute('/...')({ component, validateSearch })` and `createLazyFileRoute('/...')`
 */
export function extractTanStackRoutes(project: Project): TanStackExtractedRoute[] {
  const codeRoutes = new Map<string, RawCodeRoute>();
  const fileRoutes = new Map<string, RawFileRoute>();
  let rootComponent: ComponentRef | undefined;

  for (const mod of project.modules.values()) {
    if (
      !mod.code.includes('createRoute') &&
      !mod.code.includes('createRootRoute') &&
      !mod.code.includes('createFileRoute') &&
      !mod.code.includes('createLazyFileRoute')
    ) {
      continue;
    }

    traverse(mod.ast, {
      CallExpression(path) {
        const node = path.node;
        const callee = node.callee;

        // Pattern A: `createFileRoute('/orders/$id')({ component, validateSearch })`
        if (
          callee.type === 'CallExpression' &&
          callee.callee.type === 'Identifier' &&
          CREATE_FILE_ROUTE_NAMES.has(callee.callee.name)
        ) {
          const idArg = callee.arguments[0] ? unwrapExpression(callee.arguments[0]) : undefined;
          const rawId = idArg?.type === 'StringLiteral' ? idArg.value : undefined;
          const optsArg = node.arguments[0] ? unwrapExpression(node.arguments[0]) : undefined;
          if (!rawId || optsArg?.type !== 'ObjectExpression') return;

          const props = objectProps(optsArg);
          const comp = resolveComponentRef(project, mod.file, props.get('component'));
          const searchSchema = extractSearchSchema(project, mod.file, props.get('validateSearch'));
          const cleanSegs = rawId.split('/').filter(Boolean);
          const lastSeg = cleanSegs[cleanSegs.length - 1];
          const isLayoutOnly = Boolean(lastSeg && lastSeg.startsWith('_') && !rawId.endsWith('/'));

          const prev = fileRoutes.get(rawId);
          fileRoutes.set(rawId, {
            file: mod.file,
            rawId,
            isLayoutOnly,
            component: comp ?? prev?.component,
            searchSchema: searchSchema ?? prev?.searchSchema,
            loc: node.loc?.start ?? { line: 1, column: 0 },
          });
          return;
        }

        // Pattern B: `createRootRoute({ component })` or `createRootRouteWithContext<T>()({ component })`
        const isRootDirect = callee.type === 'Identifier' && CREATE_ROOT_NAMES.has(callee.name);
        const isRootCurried =
          callee.type === 'CallExpression' &&
          callee.callee.type === 'Identifier' &&
          CREATE_ROOT_NAMES.has(callee.callee.name);
        if (isRootDirect || isRootCurried) {
          const optsArg = node.arguments[0] ? unwrapExpression(node.arguments[0]) : undefined;
          const props = optsArg?.type === 'ObjectExpression' ? objectProps(optsArg) : new Map<string, t.Node>();
          const comp = resolveComponentRef(project, mod.file, props.get('component'));
          if (comp) rootComponent = comp;
          const decl = path.parentPath.isVariableDeclarator() && path.parentPath.node.id.type === 'Identifier'
            ? path.parentPath.node.id.name
            : 'rootRoute';
          const key = `${mod.file}#${decl}`;
          codeRoutes.set(key, {
            key,
            file: mod.file,
            varName: decl,
            isRoot: true,
            component: comp,
            loc: node.loc?.start ?? { line: 1, column: 0 },
          });
          return;
        }

        // Pattern C: `createRoute({ getParentRoute: () => parent, path: '/...', id: '_auth', component, validateSearch })`
        if (callee.type === 'Identifier' && CREATE_CODE_ROUTE_NAMES.has(callee.name)) {
          const optsArg = node.arguments[0] ? unwrapExpression(node.arguments[0]) : undefined;
          if (optsArg?.type !== 'ObjectExpression') return;
          const props = objectProps(optsArg);
          const pathNode = props.get('path');
          const idNode = props.get('id');
          const rawPath = pathNode?.type === 'StringLiteral' ? pathNode.value : undefined;
          const rawId = idNode?.type === 'StringLiteral' ? idNode.value : undefined;

          let parentRef: { file: string; name: string } | undefined;
          const getParent = props.get('getParentRoute');
          if (getParent && (getParent.type === 'ArrowFunctionExpression' || getParent.type === 'FunctionExpression' || getParent.type === 'ObjectMethod')) {
            let retNode: t.Node | undefined;
            if (getParent.body.type === 'BlockStatement') {
              retNode = getParent.body.body.find((s): s is t.ReturnStatement => s.type === 'ReturnStatement')?.argument ?? undefined;
            } else {
              retNode = getParent.body;
            }
            const unwrappedRet = retNode ? unwrapExpression(retNode) : undefined;
            if (unwrappedRet?.type === 'Identifier') {
              const sym = project.resolveBinding(mod.file, unwrappedRet.name);
              parentRef = sym && sym.external === undefined ? { file: sym.file, name: sym.name } : { file: mod.file, name: unwrappedRet.name };
            }
          }

          const decl = path.parentPath.isVariableDeclarator() && path.parentPath.node.id.type === 'Identifier'
            ? path.parentPath.node.id.name
            : `route_${node.start ?? 0}`;
          const key = `${mod.file}#${decl}`;
          codeRoutes.set(key, {
            key,
            file: mod.file,
            varName: decl,
            isRoot: false,
            ...(parentRef ? { parentRef } : {}),
            ...(rawPath !== undefined ? { rawPath } : {}),
            isLayoutIdOnly: rawPath === undefined && Boolean(rawId),
            component: resolveComponentRef(project, mod.file, props.get('component')),
            searchSchema: extractSearchSchema(project, mod.file, props.get('validateSearch')),
            loc: node.loc?.start ?? { line: 1, column: 0 },
          });
        }
      },
    });
  }

  const out = new Map<string, TanStackExtractedRoute>();

  // 1. Materialize file-based routes (`createFileRoute`)
  if (fileRoutes.size > 0) {
    const entries = [...fileRoutes.values()].sort((a, b) => a.rawId.localeCompare(b.rawId));
    for (const entry of entries) {
      if (entry.isLayoutOnly) continue;
      const fullPath = normalizeTanStackPath(entry.rawId);
      const components: ComponentRef[] = [];
      if (rootComponent) components.push(rootComponent);

      // Attach any ancestor layout routes (`/_auth`, `/orders` layout)
      for (const candidate of entries) {
        // `/orders/` is the index page of `/orders`, not a layout around its siblings.
        if (candidate === entry || !candidate.component || candidate.rawId.endsWith('/')) continue;
        const prefix = candidate.rawId;
        if (prefix && prefix !== '/' && entry.rawId.startsWith(`${prefix}/`)) {
          components.push(candidate.component);
        }
      }
      if (entry.component) components.push(entry.component);

      const routeId = `route:${fullPath}`;
      const fallbackTitle = fullPath === '/' ? 'Home' : fullPath.split('/').filter((s) => s && !s.startsWith(':')).pop() ?? 'Page';
      const title = titleFromName(entry.component && !/^RouteComponent_/.test(entry.component.name) ? entry.component.name : fallbackTitle);
      out.set(routeId, {
        components,
        ...(entry.searchSchema ? { searchSchema: entry.searchSchema } : {}),
        route: {
          id: routeId,
          path: fullPath,
          title,
          params: pathParams(fullPath),
          ...(entry.component ? { component: entry.component.name } : {}),
          source: { file: entry.file, line: entry.loc.line, column: entry.loc.column },
        },
      });
    }
  }

  // 2. Materialize code-based routes (`createRoute`)
  const nonRootCodeRoutes = [...codeRoutes.values()].filter((r) => !r.isRoot);
  if (nonRootCodeRoutes.length > 0) {
    const resolveChain = (r: RawCodeRoute, seen = new Set<string>()): { fullPath: string; components: ComponentRef[] } => {
      if (seen.has(r.key)) return { fullPath: '/', components: [] };
      seen.add(r.key);
      let base = '/';
      const comps: ComponentRef[] = [];
      if (r.parentRef) {
        const parent = codeRoutes.get(`${r.parentRef.file}#${r.parentRef.name}`);
        if (parent) {
          const pChain = resolveChain(parent, seen);
          base = pChain.fullPath;
          comps.push(...pChain.components);
        }
      } else if (rootComponent) {
        comps.push(rootComponent);
      }
      if (r.component) comps.push(r.component);
      const ownNorm = r.rawPath !== undefined ? normalizeTanStackPath(r.rawPath) : undefined;
      const relOwn = ownNorm?.replace(/^\/+/, '');
      const fullPath = !relOwn || r.rawPath === '/' ? base : joinPath(base, relOwn);
      return { fullPath, components: comps };
    };

    const parentKeysWithIndex = new Set<string>();
    for (const r of nonRootCodeRoutes) {
      if (r.rawPath === '/' && r.parentRef) {
        const pk = `${r.parentRef.file}#${r.parentRef.name}`;
        if (!codeRoutes.get(pk)?.isRoot) parentKeysWithIndex.add(pk);
      }
    }

    for (const r of nonRootCodeRoutes) {
      if (r.isLayoutIdOnly || parentKeysWithIndex.has(r.key)) continue;
      const { fullPath, components } = resolveChain(r);
      const routeId = `route:${fullPath}`;
      if (out.has(routeId)) continue;
      const fallbackTitle = fullPath === '/' ? 'Home' : fullPath.split('/').filter((s) => s && !s.startsWith(':')).pop() ?? 'Page';
      const title = titleFromName(r.component && !/^RouteComponent_/.test(r.component.name) ? r.component.name : fallbackTitle);
      out.set(routeId, {
        components,
        ...(r.searchSchema ? { searchSchema: r.searchSchema } : {}),
        route: {
          id: routeId,
          path: fullPath,
          title,
          params: pathParams(fullPath),
          ...(r.component ? { component: r.component.name } : {}),
          source: { file: r.file, line: r.loc.line, column: r.loc.column },
        },
      });
    }
  }

  return [...out.values()].sort((a, b) => a.route.path.localeCompare(b.route.path));
}
