import type { NodePath } from '@babel/traverse';
import type * as t from '@babel/types';
import { literal, resolveNode } from '../ast/literal';
import { unwrapExpression, type Project } from '../ast/project';
import { attrs, handlerExpr, stringAttr } from './jsx';
import { normalizeTanStackPath } from './tanstack-routes';

export interface LinkTarget {
  path: string;
  /** Part of the path comes from data (`/trips/${t.ref}`). */
  dynamic: boolean;
}

interface Context {
  project: Project;
  file: string;
  /** Scope of the link, to tell a component's own variables from module constants. */
  scope?: NodePath['scope'];
  /** Arguments of the helper function being read. */
  args?: ReadonlyMap<string, LinkTarget>;
  depth: number;
}

/** Last name in an expression: `t.ref` → "ref", `id` → "id". */
function paramName(e: t.Node): string {
  const n = unwrapExpression(e);
  if (n.type === 'Identifier') return n.name;
  if (n.type === 'MemberExpression' && !n.computed && n.property.type === 'Identifier') return n.property.name;
  if (n.type === 'CallExpression') return paramName(n.arguments[0] ?? n.callee);
  return 'param';
}

/** First name of `a.b.c` → "a". */
function rootName(node: t.Node): string | undefined {
  let n = unwrapExpression(node);
  while (n.type === 'MemberExpression') n = unwrapExpression(n.object);
  return n.type === 'Identifier' ? n.name : undefined;
}

/** Is `node` built on a name declared at the top of the module (not a component's variable or a parameter)? */
function isModuleLevel(node: t.Node, cx: Context): boolean {
  const name = rootName(node);
  if (!name || cx.args?.has(name)) return false;
  const binding = cx.scope?.getBinding(name);
  return !binding || binding.scope.path.isProgram();
}

function returned(fn: t.Node): { params: t.Node[]; value: t.Node } | undefined {
  if (fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression' && fn.type !== 'FunctionDeclaration' && fn.type !== 'ObjectMethod') return undefined;
  if (fn.body.type !== 'BlockStatement') return { params: fn.params, value: fn.body };
  // only `{ return … }`: anything before it could change the result
  const only = fn.body.body.length === 1 ? fn.body.body[0]! : undefined;
  return only?.type === 'ReturnStatement' && only.argument ? { params: fn.params, value: only.argument } : undefined;
}

/** A piece of a path. What is not known statically becomes a `:param` named after the data. */
function piece(node: t.Node, cx: Context): LinkTarget {
  const n = unwrapExpression(node);
  // `/login${next ? `?next=${next}` : ''}`: the optional part is left out
  if (n.type === 'ConditionalExpression' && [n.consequent, n.alternate].some((b) => literal(cx.project, cx.file, b) === '')) return { path: '', dynamic: false };
  return pathOf(n, cx) ?? { path: `:${paramName(n)}`, dynamic: true };
}

const concat = (parts: LinkTarget[]): LinkTarget => ({ path: parts.map((p) => p.path).join(''), dynamic: parts.some((p) => p.dynamic) });

/** The path an expression evaluates to; undefined when it can't be told at all. */
function pathOf(node: t.Node, cx: Context): LinkTarget | undefined {
  if (cx.depth > 8) return undefined;
  const n = unwrapExpression(node);
  const next = { ...cx, depth: cx.depth + 1 };
  switch (n.type) {
    case 'StringLiteral':
    case 'NumericLiteral':
      return { path: String(n.value), dynamic: false };
    case 'TemplateLiteral':
      return concat(n.quasis.flatMap((q, i) => [{ path: q.value.cooked ?? '', dynamic: false }, ...(n.expressions[i] ? [piece(n.expressions[i], next)] : [])]));
    case 'BinaryExpression':
      return n.operator === '+' ? concat([piece(n.left, next), piece(n.right, next)]) : undefined;
    case 'Identifier':
    case 'MemberExpression': {
      if (n.type === 'Identifier' && cx.args?.has(n.name)) return cx.args.get(n.name);
      if (!isModuleLevel(n, cx)) return undefined;
      const ref = resolveNode(cx.project, cx.file, n);
      return ref && ref.node !== n ? pathOf(ref.node, { project: cx.project, file: ref.file, depth: next.depth }) : undefined;
    }
    case 'CallExpression': {
      // a path helper: `paths.order.getHref(id)`
      if (n.callee.type === 'V8IntrinsicIdentifier' || !isModuleLevel(n.callee, cx)) return undefined;
      const ref = resolveNode(cx.project, cx.file, n.callee);
      const fn = ref && returned(ref.node);
      if (!ref || !fn) return undefined;
      const args = new Map<string, LinkTarget>();
      for (const [i, p] of fn.params.entries()) {
        const id = p.type === 'AssignmentPattern' ? p.left : p;
        const arg = n.arguments[i];
        if (id.type !== 'Identifier' || arg?.type === 'SpreadElement') return undefined;
        args.set(id.name, arg ? piece(arg, next) : p.type === 'AssignmentPattern' ? piece(p.right, { project: cx.project, file: ref.file, depth: next.depth }) : { path: '', dynamic: false });
      }
      return pathOf(fn.value, { project: cx.project, file: ref.file, args, depth: next.depth });
    }
    default:
      return undefined;
  }
}

/**
 * Where a link leads: `to="/trips"`, `to={`/trips/${t.ref}`}` (→ `/trips/:ref`), a constant or path
 * helper (`to={paths.trip.getHref(t.ref)}`), or an in-app `href="/help"`. External, hash-only and
 * computed destinations are not links we follow.
 */
export function linkTarget(project: Project, file: string, el: t.JSXElement, attr: 'to' | 'href', scope: NodePath['scope']): LinkTarget | undefined {
  const a = attrs(el).get(attr);
  const s = stringAttr(a);
  const e = handlerExpr(a);
  const target = s !== undefined ? { path: s, dynamic: false } : e && pathOf(e, { project, file, scope, depth: 0 });
  if (!target || !target.path.startsWith('/') || target.path.startsWith('//')) return undefined;
  // TanStack Router: `to="/orders/$id" params={{ id }}`
  if (!target.dynamic && target.path.includes('$')) return { path: normalizeTanStackPath(target.path), dynamic: attrs(el).has('params') };
  return target;
}
