import MagicString from 'magic-string';
import { parse, parseExpression, type ParserOptions } from '@babel/parser';
import type * as t from '@babel/types';

const PARSER: ParserOptions = {
  sourceType: 'module',
  plugins: ['typescript', 'decorators'],
  createParenthesizedExpressions: true,
  allowReturnOutsideFunction: true,
  allowAwaitOutsideFunction: true,
  allowSuperOutsideMethod: true,
  errorRecovery: true,
};

export const parseModule = (code: string): t.File => parse(code, PARSER);
export const parseExpr = (code: string): t.Expression => parseExpression(code, PARSER);

const isNode = (v: unknown): v is t.Node => typeof v === 'object' && v !== null && typeof (v as t.Node).type === 'string';

/** Depth-first walk. Return `false` from `visit` to skip a node's children. */
export function walk(node: t.Node, visit: (n: t.Node, parent: t.Node | undefined, key: string | undefined) => void | false, parent?: t.Node, key?: string): void {
  if (visit(node, parent, key) === false) return;
  for (const [k, v] of Object.entries(node)) {
    if (k === 'loc' || k === 'errors' || k.endsWith('Comments') || k === 'comments' || k === 'tokens') continue;
    if (Array.isArray(v)) {
      for (const c of v) if (isNode(c)) walk(c, visit, node, k);
    } else if (isNode(v)) walk(v, visit, node, k);
  }
}

export function unwrap(node: t.Node): t.Node {
  let n = node;
  while (n.type === 'ParenthesizedExpression' || n.type === 'TSAsExpression' || n.type === 'TSNonNullExpression' || n.type === 'TSSatisfiesExpression' || n.type === 'TSTypeAssertion') n = n.expression;
  return n;
}

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const pascal = (s: string) =>
  s
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map(upperFirst)
    .join('');

const RESERVED = new Set(
  'await break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return static super switch this throw true try typeof var void while with yield let'.split(' '),
);
/** A class may have a member called `delete` or `return`; a local name can't be. */
export const localName = (member: string) => (RESERVED.has(member) ? `${member}_` : member);

/** State `open` → its setter `setOpen`. */
export const setterName = (state: string) => `set${upperFirst(state.replace(/^[_$]+/, ''))}`;
/** Event `update:open` / `row-select` → the callback prop `onUpdateOpen` / `onRowSelect`. */
export const eventProp = (event: string) => `on${pascal(event)}`;

export interface RewriteContext {
  /** Names of component state. Writing to one becomes a setter call, as in React. */
  state: ReadonlySet<string>;
  /** Functions that emit a component event by name: `emit('select', x)` → `onSelect(x)`. */
  emitters?: ReadonlySet<string>;
  /** Setter of a state variable, when it isn't `setX`. */
  setter?(state: string): string;
  /** What a member access reads as in the virtual module: `count.value` → `count`, `props.label` → `label`. */
  member?(node: t.MemberExpression): string | undefined;
  /** Variables that have another name in the virtual module: `onsave` → `onSave`. */
  renamed?: ReadonlyMap<string, string>;
}

/** Function whose name starts with `set` for this state. */
const setterFor = (state: string, ctx: RewriteContext) => ctx.setter?.(state) ?? setterName(state);

/** The state variable a write goes to: `open`, `open.value`, `filters.max` → its root name. */
function stateRoot(target: t.Node, ctx: RewriteContext): string | undefined {
  let n = unwrap(target);
  while (n.type === 'MemberExpression') n = unwrap(n.object);
  return n.type === 'Identifier' && ctx.state.has(n.name) ? n.name : undefined;
}

/**
 * Express state writes and emitted events the way React code does, so the JSX
 * analysis recognizes them: `open = true` → `setOpen(true)`, `emit('save', x)` → `onSave(x)`.
 */
export function rewriteNode(s: MagicString, root: t.Node, code: string, ctx: RewriteContext, offset = 0): void {
  const text = (n: t.Node) => code.slice(n.start! - offset, n.end! - offset);
  const at = (p: number) => p - offset;
  walk(root, (n, parent, key) => {
    if (n.type === 'AssignmentExpression') {
      const name = stateRoot(n.left, ctx);
      if (!name) return;
      const prefix = n.operator === '=' ? '' : `${text(n.left)} ${n.operator.slice(0, -1)} `;
      s.overwrite(at(n.start!), at(n.right.start!), `${setterFor(name, ctx)}(${prefix}`);
      rewriteNode(s, n.right, code, ctx, offset);
      s.appendLeft(at(n.end!), ')');
      return false;
    } else if (n.type === 'UpdateExpression') {
      const name = stateRoot(n.argument, ctx);
      if (!name) return;
      s.overwrite(at(n.start!), at(n.end!), `${setterFor(name, ctx)}(${text(n.argument)} ${n.operator[0]} 1)`);
      return false;
    } else if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && ctx.emitters?.has(n.callee.name)) {
      const event = n.arguments[0];
      if (event?.type !== 'StringLiteral') return;
      const next = n.arguments[1];
      s.overwrite(at(n.start!), at(next ? next.start! : event.end!), `${eventProp(event.value)}(`);
    } else if (n.type === 'MemberExpression' && ctx.member) {
      const to = ctx.member(n);
      if (to === undefined) return;
      s.overwrite(at(n.start!), at(n.end!), to);
      return false;
    } else if (n.type === 'Identifier' && ctx.renamed?.has(n.name)) {
      const isName = (parent?.type === 'MemberExpression' && key === 'property') || (/^(Object|Class)(Property|Method)$/.test(parent?.type ?? '') && key === 'key');
      if (isName && !(parent as t.ObjectProperty).computed) return;
      const to = ctx.renamed.get(n.name)!;
      s.overwrite(at(n.start!), at(n.end!), parent?.type === 'ObjectProperty' && parent.shorthand ? `${n.name}: ${to}` : to);
    }
  });
}

/** Rewrite one template expression. Returns it unchanged when it does not parse. */
export function rewriteExpression(code: string, ctx: RewriteContext): string {
  try {
    const s = new MagicString(code);
    rewriteNode(s, parseExpr(code), code, ctx);
    return s.toString();
  } catch {
    return code;
  }
}

export type HandlerShape = 'reference' | 'function' | 'statements';

/** Is a handler `save`, `(e) => save(e)`, or inline code `save(x); close()`? */
export function handlerShape(code: string): HandlerShape {
  try {
    const n = unwrap(parseExpr(code));
    if (n.type === 'Identifier' || n.type === 'MemberExpression') return 'reference';
    if (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') return 'function';
  } catch {
    // more than one statement
  }
  return 'statements';
}

/** Inline handler code (`count++; save()`) as an arrow function. */
export function handlerFunction(code: string, ctx: RewriteContext, params = ''): string {
  const shape = handlerShape(code);
  if (shape !== 'statements') return rewriteExpression(code, ctx);
  const single = (() => {
    try {
      parseExpr(code);
      return true;
    } catch {
      return false;
    }
  })();
  if (single) return `(${params}) => (${rewriteExpression(code.trim().replace(/;$/, ''), ctx)})`;
  try {
    const s = new MagicString(code);
    rewriteNode(s, parseModule(code).program, code, ctx);
    return `(${params}) => { ${s.toString()} }`;
  } catch {
    return `(${params}) => {}`;
  }
}

/** Syntax that is fine in `.ts` but reads as a tag in `.tsx`: `<T>(x: T) => x` → `<T,>(x: T) => x`, `<T>value` → `value`. */
export function rewriteForTsx(s: MagicString, root: t.Node): void {
  walk(root, (n) => {
    if (n.type === 'ArrowFunctionExpression' && n.typeParameters?.type === 'TSTypeParameterDeclaration' && n.typeParameters.params.length === 1) {
      const end = n.typeParameters.params[0]!.end!;
      if (!/^\s*,/.test(s.original.slice(end, n.typeParameters.end!))) s.appendLeft(end, ',');
    }
    if (n.type === 'TSTypeAssertion') s.remove(n.start!, n.expression.start!);
  });
}

/** Blank out decorators and keep every offset: the compiler core parses plain TypeScript. */
export function blankDecorators(code: string): string {
  if (!code.includes('@')) return code;
  let out = code;
  try {
    walk(parseModule(code), (n) => {
      if (n.type === 'Decorator') out = out.slice(0, n.start!) + code.slice(n.start!, n.end!).replace(/[^\r\n]/g, ' ') + out.slice(n.end!);
    });
  } catch {
    // the compiler core reports the syntax error
  }
  return out;
}
