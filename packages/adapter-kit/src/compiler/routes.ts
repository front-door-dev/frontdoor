import { posix } from 'node:path';
import type * as t from '@babel/types';
import { pathParams } from '@front-door/core';
import { joinPath, titleFromName, unwrapExpression, type ComponentRef, type ExtractedRoute, type Project } from '@front-door/compiler';
import { walk } from './rewrite';

export interface RouteObjectOptions {
  /** Keys holding the page component, or a function that imports it. */
  componentKeys: readonly string[];
  /** Keys holding child routes, or a function that imports them. */
  childrenKeys: readonly string[];
  /** Keys that make a route a redirect, which has no page of its own. */
  redirectKeys: readonly string[];
  /** The framework's catch-all segment → `*`, and its parameter syntax → `:name`. */
  normalizePath(path: string): string;
}

export interface RouteNode {
  file: string;
  node: t.Node;
  path: string;
  component?: ComponentRef;
  lazy: boolean;
  redirect: boolean;
  title?: string;
  name?: string;
  children: RouteNode[];
}

const text = (n: t.Node | undefined): string | undefined =>
  n?.type === 'StringLiteral' ? n.value : n?.type === 'TemplateLiteral' && !n.expressions.length ? (n.quasis[0]!.value.cooked ?? undefined) : undefined;

export function objectEntries(obj: t.ObjectExpression): Map<string, t.Node> {
  const m = new Map<string, t.Node>();
  for (const p of obj.properties) {
    if (p.type !== 'ObjectProperty' && p.type !== 'ObjectMethod') continue;
    const k = p.computed ? undefined : p.key.type === 'Identifier' ? p.key.name : p.key.type === 'StringLiteral' ? p.key.value : undefined;
    if (k) m.set(k, p.type === 'ObjectProperty' ? unwrapExpression(p.value) : p);
  }
  return m;
}

/** Flatten `[{ path, component, children }]` route objects (Vue Router, Angular Router). */
export class RouteObjects {
  constructor(
    private readonly project: Project,
    private readonly options: RouteObjectOptions,
  ) {}

  /** `() => import('./x').then((m) => m.Y)` → module x, export Y. */
  private imported(file: string, fn: t.Node): { file: string; name: string } | undefined {
    let target: string | undefined;
    let name = 'default';
    walk(fn, (n) => {
      if (n.type === 'CallExpression' && n.callee.type === 'Import') {
        const spec = text(n.arguments[0]);
        if (spec) target = this.project.resolveImport(file, spec);
      }
      if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.callee.property.type === 'Identifier' && n.callee.property.name === 'then') {
        const cb = n.arguments[0];
        if (cb?.type === 'ArrowFunctionExpression') {
          const body = unwrapExpression(cb.body);
          if (body.type === 'MemberExpression' && body.property.type === 'Identifier') name = body.property.name;
        }
      }
    });
    return target ? { file: target, name } : undefined;
  }

  private component(file: string, node: t.Node): { ref: ComponentRef; lazy: boolean } | undefined {
    const n = unwrapExpression(node);
    if (n.type === 'Identifier') {
      const sym = this.project.resolveBinding(file, n.name);
      if (!sym || sym.external !== undefined) return { ref: { file, name: n.name }, lazy: false };
      if (sym.node.type === 'ArrowFunctionExpression') return this.component(sym.file, sym.node);
      return { ref: { file: sym.file, name: sym.name, node: sym.node }, lazy: false };
    }
    if (n.type !== 'ArrowFunctionExpression' && n.type !== 'FunctionExpression') return undefined;
    const imp = this.imported(file, n);
    const sym = imp && this.project.resolveExport(imp.file, imp.name);
    return sym && sym.external === undefined ? { ref: { file: sym.file, name: sym.name, node: sym.node }, lazy: true } : undefined;
  }

  /** Read a route array: a literal, an imported constant, or a lazily imported one. */
  array(file: string, node: t.Node, depth = 0): RouteNode[] {
    const n = unwrapExpression(node);
    if (depth > 6) return [];
    if (n.type === 'Identifier') {
      const sym = this.project.resolveBinding(file, n.name);
      return sym?.file ? this.array(sym.file, sym.node, depth + 1) : [];
    }
    if (n.type === 'ArrowFunctionExpression') {
      const imp = this.imported(file, n);
      const sym = imp && this.project.resolveExport(imp.file, imp.name);
      return sym?.file ? this.array(sym.file, sym.node, depth + 1) : [];
    }
    if (n.type !== 'ArrayExpression') return [];
    const out: RouteNode[] = [];
    for (const e of n.elements) {
      if (!e) continue;
      if (e.type === 'SpreadElement') {
        out.push(...this.array(file, e.argument, depth + 1));
        continue;
      }
      const obj = unwrapExpression(e);
      if (obj.type !== 'ObjectExpression') continue;
      const props = objectEntries(obj);
      const pick = (keys: readonly string[]) => keys.map((k) => props.get(k)).find((v) => v !== undefined);
      const component = pick(this.options.componentKeys);
      const resolved = component && this.component(file, component);
      const children = pick(this.options.childrenKeys);
      const meta = props.get('meta');
      const title = text(props.get('title')) ?? (meta?.type === 'ObjectExpression' ? text(objectEntries(meta).get('title')) : undefined);
      const name = text(props.get('name'));
      out.push({
        ...(name ? { name } : {}),
        file,
        node: obj,
        path: this.options.normalizePath(text(props.get('path')) ?? ''),
        ...(resolved ? { component: resolved.ref } : {}),
        lazy: resolved?.lazy ?? false,
        redirect: this.options.redirectKeys.some((k) => props.has(k)),
        ...(title ? { title } : {}),
        children: children ? this.array(file, children, depth + 1) : [],
      });
    }
    return out;
  }

  /** Paths of named routes, for links like `{ name: 'trip', params }`. */
  names(nodes: readonly RouteNode[], base = '/'): Map<string, string> {
    const out = new Map<string, string>();
    for (const n of nodes) {
      const path = n.path ? joinPath(base, n.path) : base;
      if (n.name) out.set(n.name, path);
      for (const [name, p] of this.names(n.children, path)) out.set(name, p);
    }
    return out;
  }

  flatten(nodes: readonly RouteNode[]): ExtractedRoute[] {
    const out = new Map<string, ExtractedRoute>();
    const visit = (n: RouteNode, base: string, chain: ComponentRef[], parentId: string | undefined) => {
      if (n.redirect) return;
      const path = n.path ? joinPath(base, n.path) : base;
      const components = n.component ? [...chain, n.component] : chain;
      // A layout's own URL belongs to its `path: ''` child, or to nothing if it has none.
      const isPage = n.children.length === 0 ? !!n.component : !!n.path && !n.children.some((c) => c.path === '');
      let id = parentId;
      if (isPage) {
        id = `route:${path}`;
        if (!out.has(id)) {
          const c = n.component;
          out.set(id, {
            components,
            route: {
              id,
              path,
              title: n.title ?? (c ? titleFromName(c.name === 'default' ? posix.basename(c.file) : c.name) : titleFromName(path)),
              params: pathParams(path),
              ...(parentId ? { parentId } : {}),
              ...(n.lazy ? { lazy: true } : {}),
              source: { file: n.file, line: n.node.loc?.start.line ?? 0, column: n.node.loc?.start.column ?? 0 },
            },
          });
        }
      }
      for (const child of n.children) visit(child, path, components, id);
    };
    for (const n of nodes) visit(n, '/', [], undefined);
    return [...out.values()];
  }
}
