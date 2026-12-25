import { posix } from 'node:path';
import type * as t from '@babel/types';
import { pathParams, type RouteIR } from '@front-door/core';
import { literal } from '../ast/literal';
import { unwrapExpression, type Project } from '../ast/project';
import { traverse } from '../ast/traverse';

/** A React component a route renders, resolved to its declaring module. */
export interface ComponentRef {
  file: string;
  name: string;
  node?: t.Node;
}

export interface ExtractedRoute {
  route: RouteIR;
  /** Layout components from the outermost route down to this route's own component (last). */
  components: ComponentRef[];
}

/** Normalized route node, whether it came from a route object or a <Route> element. */
interface RouteNode {
  file: string;
  loc: { line: number; column: number };
  path?: string;
  index: boolean;
  component?: ComponentRef;
  lazy: boolean;
  title?: string;
  description?: string;
  children: RouteNode[];
}

const ROUTER_FACTORIES = new Set(['createBrowserRouter', 'createHashRouter', 'createMemoryRouter', 'createStaticRouter', 'useRoutes']);
const FROM_ELEMENTS = new Set(['createRoutesFromElements', 'createRoutesFromChildren']);
const ROUTER_WRAPPERS = new Set(['Outlet', 'Suspense', 'Fragment', 'StrictMode']);

export function joinPath(base: string, path: string): string {
  const joined = path.startsWith('/') ? path : `${base.replace(/\/$/, '')}/${path}`;
  const normal = joined.replace(/\/{2,}/g, '/');
  return normal.length > 1 ? normal.replace(/\/$/, '') : '/';
}

/** "NotFoundPage" → "Not Found"; "checkout-page.tsx" → "Checkout". */
export function titleFromName(name: string): string {
  const words = name
    .replace(/\.[jt]sx?$/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .split(/\s+/)
    .map((w) => w[0]!.toUpperCase() + w.slice(1));
  while (words.length > 1 && /^(Page|Route|Screen|View)$/.test(words[words.length - 1]!)) words.pop();
  return words.join(' ');
}

function propKey(p: t.ObjectProperty): string | undefined {
  if (p.computed) return undefined;
  return p.key.type === 'Identifier' ? p.key.name : p.key.type === 'StringLiteral' ? p.key.value : undefined;
}

function objectProps(obj: t.ObjectExpression): Map<string, t.Node> {
  const m = new Map<string, t.Node>();
  for (const p of obj.properties) {
    if (p.type === 'ObjectProperty') {
      const k = propKey(p);
      if (k) m.set(k, unwrapExpression(p.value));
    } else if (p.type === 'ObjectMethod' && p.key.type === 'Identifier') m.set(p.key.name, p);
  }
  return m;
}

const stringValue = (n: t.Node | undefined): string | undefined =>
  n?.type === 'StringLiteral' ? n.value : n?.type === 'TemplateLiteral' && n.expressions.length === 0 ? n.quasis[0]!.value.cooked ?? undefined : undefined;

class RouteExtractor {
  private seenTrees = new Set<t.Node>();

  constructor(private project: Project) {}

  /** Resolve a component identifier used in `file`, following React.lazy(() => import()). */
  private component(file: string, name: string): ComponentRef {
    const sym = this.project.resolveBinding(file, name);
    if (!sym || sym.external !== undefined) return { file, name };
    const node = sym.node;
    if (node.type === 'CallExpression' && node.callee.type !== 'V8IntrinsicIdentifier') {
      const callee = node.callee;
      const isLazy = (callee.type === 'Identifier' && callee.name === 'lazy') || (callee.type === 'MemberExpression' && callee.property.type === 'Identifier' && callee.property.name === 'lazy');
      const lazyInfo = isLazy ? this.dynamicImportTarget(sym.file, node.arguments[0]) : undefined;
      if (lazyInfo) {
        const candidates = [...(lazyInfo.exported ? [lazyInfo.exported] : []), 'default', sym.name];
        return this.lazyComponent(lazyInfo.file, candidates) ?? { file: sym.file, name: sym.name, node };
      }
    }
    return { file: sym.file, name: sym.name, node };
  }

  private dynamicImportTarget(file: string, fn: t.Node | undefined): { file: string; exported?: string } | undefined {
    if (!fn || (fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression')) return undefined;
    let found: string | undefined;
    let exported: string | undefined;
    const visit = (n: t.Node | null | undefined): void => {
      if (!n) return;
      if (!found && n.type === 'CallExpression' && n.callee.type === 'Import') {
        const spec = stringValue(n.arguments[0]);
        if (spec) found = this.project.resolveImport(file, spec);
      }
      if (!exported && n.type === 'ObjectProperty' && !n.computed && ((n.key.type === 'Identifier' && n.key.name === 'default') || (n.key.type === 'StringLiteral' && n.key.value === 'default'))) {
        const val = unwrapExpression(n.value);
        if (val.type === 'MemberExpression' && !val.computed && val.property.type === 'Identifier') {
          exported = val.property.name;
        }
      }
      for (const key of Object.keys(n) as (keyof typeof n)[]) {
        if (key === 'loc' || key === 'leadingComments' || key === 'trailingComments') continue;
        const v = n[key] as unknown;
        if (Array.isArray(v)) v.forEach((c) => c && typeof c === 'object' && 'type' in c && visit(c as t.Node));
        else if (v && typeof v === 'object' && 'type' in v) visit(v as t.Node);
      }
    };
    visit(fn.body);
    return found ? { file: found, ...(exported ? { exported } : {}) } : undefined;
  }

  /** A route path: a string, or a constant that holds one (`paths.app.orders.path`). */
  private pathValue(file: string, node: t.Node | null | undefined): string | undefined {
    const v = node ? literal(this.project, file, node) : undefined;
    return typeof v === 'string' ? v : undefined;
  }

  private lazyComponent(target: string, exportNames: string[]): ComponentRef | undefined {
    for (const name of exportNames) {
      const sym = this.project.resolveExport(target, name);
      if (sym && sym.external === undefined) return { file: sym.file, name: sym.name, node: sym.node };
    }
    return undefined;
  }

  /**
   * The page component a route element renders. Sees through helper calls
   * (`page(<Checkout/>)`) and wrapper elements (`<RequireAuth><Trips/></RequireAuth>`,
   * `<Suspense>`): the innermost component wins, since that is the page.
   */
  private elementComponent(file: string, node: t.Node | undefined): ComponentRef | undefined {
    if (!node) return undefined;
    const el = unwrapExpression(node);
    if (el.type === 'CallExpression') {
      for (const arg of el.arguments) {
        const c = this.elementComponent(file, arg);
        if (c) return c;
      }
      return undefined;
    }
    if (el.type === 'JSXFragment') return this.childComponent(file, el.children);
    if (el.type !== 'JSXElement') return undefined;
    const inner = this.childComponent(file, el.children);
    if (inner) return inner;
    const n = el.openingElement.name;
    return n.type === 'JSXIdentifier' && /^[A-Z]/.test(n.name) && !ROUTER_WRAPPERS.has(n.name) ? this.component(file, n.name) : undefined;
  }

  private childComponent(file: string, children: t.JSXElement['children']): ComponentRef | undefined {
    for (const c of children) {
      const node = c.type === 'JSXExpressionContainer' ? (c.expression.type === 'JSXEmptyExpression' ? undefined : c.expression) : c.type === 'JSXElement' || c.type === 'JSXFragment' ? c : undefined;
      const found = this.elementComponent(file, node);
      if (found) return found;
    }
    return undefined;
  }

  private handle(node: t.Node | undefined): { title?: string; description?: string } {
    if (node?.type !== 'ObjectExpression') return {};
    const p = objectProps(node);
    return { title: stringValue(p.get('title')), description: stringValue(p.get('description')) };
  }

  /** Route objects: `{ path, index, element, Component, lazy, handle, children }`. */
  private fromObject(file: string, obj: t.ObjectExpression): RouteNode {
    const p = objectProps(obj);
    const lazyNode = p.get('lazy');
    const lazyTarget = lazyNode ? this.dynamicImportTarget(file, lazyNode) : undefined;
    const ComponentNode = p.get('Component');
    const component =
      this.elementComponent(file, p.get('element')) ??
      (ComponentNode?.type === 'Identifier' ? this.component(file, ComponentNode.name) : undefined) ??
      (lazyTarget ? this.lazyComponent(lazyTarget.file, ['Component', 'default']) : undefined);
    const children = p.get('children');
    const index = p.get('index');
    return {
      file,
      loc: obj.loc?.start ?? { line: 0, column: 0 },
      path: this.pathValue(file, p.get('path')),
      index: index?.type === 'BooleanLiteral' && index.value,
      component,
      lazy: !!lazyNode,
      ...this.handle(p.get('handle')),
      children: children ? this.fromArray(file, children) : [],
    };
  }

  /** `<Route path element Component lazy handle index>` children… `</Route>`. */
  private fromElement(file: string, el: t.JSXElement): RouteNode {
    const attrs = new Map<string, t.Node | null>();
    for (const a of el.openingElement.attributes) {
      if (a.type !== 'JSXAttribute' || a.name.type !== 'JSXIdentifier') continue;
      const v = a.value;
      attrs.set(a.name.name, v?.type === 'JSXExpressionContainer' ? (v.expression.type === 'JSXEmptyExpression' ? null : unwrapExpression(v.expression)) : (v ?? null));
    }
    const index = attrs.has('index') && (attrs.get('index') === null || (attrs.get('index') as t.Node).type !== 'BooleanLiteral' || (attrs.get('index') as t.BooleanLiteral).value);
    const lazyNode = attrs.get('lazy') ?? undefined;
    const lazyTarget = lazyNode ? this.dynamicImportTarget(file, lazyNode) : undefined;
    const C = attrs.get('Component');
    return {
      file,
      loc: el.loc?.start ?? { line: 0, column: 0 },
      path: this.pathValue(file, attrs.get('path')),
      index,
      component:
        this.elementComponent(file, attrs.get('element') ?? undefined) ??
        (C?.type === 'Identifier' ? this.component(file, C.name) : undefined) ??
        (lazyTarget ? this.lazyComponent(lazyTarget.file, ['Component', 'default']) : undefined),
      lazy: attrs.has('lazy'),
      ...this.handle(attrs.get('handle') ?? undefined),
      children: this.fromJsxChildren(file, el.children),
    };
  }

  private fromJsxChildren(file: string, children: t.Node[]): RouteNode[] {
    const out: RouteNode[] = [];
    for (const c of children) {
      if (c.type === 'JSXElement') {
        const n = c.openingElement.name;
        if (n.type === 'JSXIdentifier' && n.name === 'Route') out.push(this.fromElement(file, c));
        else out.push(...this.fromJsxChildren(file, c.children));
      } else if (c.type === 'JSXFragment') out.push(...this.fromJsxChildren(file, c.children));
    }
    return out;
  }

  /** Anything that can hold routes: array, identifier (cross-file), createRoutesFromElements(), JSX. */
  fromArray(file: string, node: t.Node): RouteNode[] {
    node = unwrapExpression(node);
    if (node.type === 'Identifier') {
      const sym = this.project.resolveBinding(file, node.name);
      return sym && sym.external === undefined && sym.node !== node ? this.fromArray(sym.file, sym.node) : [];
    }
    if (this.seenTrees.has(node)) return [];
    if (node.type === 'ArrayExpression') {
      this.seenTrees.add(node);
      return node.elements.flatMap((e) => {
        if (!e || e.type === 'SpreadElement') return e ? this.fromArray(file, e.argument) : [];
        const u = unwrapExpression(e);
        return u.type === 'ObjectExpression' ? [this.fromObject(file, u)] : this.fromArray(file, u);
      });
    }
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && FROM_ELEMENTS.has(node.callee.name) && node.arguments[0]) {
      return this.fromArray(file, node.arguments[0]);
    }
    if (node.type === 'JSXElement' || node.type === 'JSXFragment') {
      this.seenTrees.add(node);
      return this.fromJsxChildren(file, [node]);
    }
    return [];
  }

  /** Find router roots in every module. */
  roots(): RouteNode[] {
    const out: RouteNode[] = [];
    for (const mod of this.project.modules.values()) {
      traverse(mod.ast, {
        noScope: true,
        CallExpression: (path) => {
          const callee = path.node.callee;
          if (callee.type === 'Identifier' && ROUTER_FACTORIES.has(callee.name) && path.node.arguments[0]) {
            out.push(...this.fromArray(mod.file, path.node.arguments[0]));
            path.skip();
          }
        },
        JSXElement: (path) => {
          const n = path.node.openingElement.name;
          if (n.type === 'JSXIdentifier' && n.name === 'Routes' && !this.seenTrees.has(path.node)) {
            this.seenTrees.add(path.node);
            out.push(...this.fromJsxChildren(mod.file, path.node.children));
            path.skip();
          }
        },
      });
    }
    return out;
  }
}

function deriveTitle(node: RouteNode, path: string): string {
  if (node.title) return node.title;
  const c = node.component;
  if (c) return titleFromName(c.name === 'Component' || c.name === 'default' ? posix.basename(c.file) : c.name);
  return path === '/' ? 'Home' : titleFromName(path.split('/').filter((s) => s && !s.startsWith(':')).pop() ?? path);
}

/** The page shown at the parent's own path: `index`, or a childless route with an empty path. */
const isIndexRoute = (n: RouteNode): boolean => n.index || (n.path === '' && n.children.length === 0);

/** Extract all React Router routes in the project, flattened, layouts as component chains. */
export function extractRoutes(project: Project): ExtractedRoute[] {
  const out = new Map<string, ExtractedRoute>();
  const visit = (node: RouteNode, base: string, chain: ComponentRef[], parentId: string | undefined) => {
    const ownPath = isIndexRoute(node) ? base : node.path !== undefined ? joinPath(base, node.path) : undefined;
    const components = node.component ? [...chain, node.component] : chain;
    const hasIndexChild = node.children.some(isIndexRoute);
    let id = parentId;
    if (ownPath !== undefined && !hasIndexChild) {
      id = `route:${ownPath}`;
      if (!out.has(id)) {
        const route: RouteIR = {
          id,
          path: ownPath,
          title: deriveTitle(node, ownPath),
          params: pathParams(ownPath),
          ...(node.description ? { description: node.description } : {}),
          ...(parentId ? { parentId } : {}),
          ...(node.lazy ? { lazy: true } : {}),
          source: { file: node.file, line: node.loc.line, column: node.loc.column },
        };
        out.set(id, { route, components });
      }
    }
    for (const child of node.children) visit(child, ownPath ?? base, components, id);
  };
  for (const root of new RouteExtractor(project).roots()) visit(root, '/', [], undefined);
  return [...out.values()];
}
