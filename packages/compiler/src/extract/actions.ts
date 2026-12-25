import { posix } from 'node:path';
import type { NodePath } from '@babel/traverse';
import type * as t from '@babel/types';
import type { ActionIR, ActionKind, Guardrails, JsonSchema, JsonValue, ObjectJsonSchema, RouteIR } from '@front-door/core';
import { literal } from '../ast/literal';
import { unwrapExpression, type Project } from '../ast/project';
import { traverse } from '../ast/traverse';
import { toPosix } from '../files';
import type { CoverageMiss } from '../options';
import { ComponentIndex, elementName, INTERACTIVE_TAGS, ROUTER_LINKS, type Forwarder } from './components';
import { componentName, enclosingComponent, extractForms, type ExtractedForm } from './forms';
import { attrs, attrValue, handlerExpr, numberAttr, propNames, stringAttr, tagName } from './jsx';
import { linkTarget, type LinkTarget } from './link-target';
import { extractPlainFormSchema } from './plain-form';
import { extractRoutes, type ExtractedRoute } from './routes';
import { extractServerActionForm } from './server-actions';
import { normalizeTanStackPath, type TanStackExtractedRoute } from './tanstack-routes';
import { extractRemixRouteActionSchema } from './remix-routes';
import { classifyUiKitElement, extractUiKitAction, indexUiKitWrappers } from './ui-kits';

/** An attribute to insert into a JSX opening element (right after its tag name). */
export interface Injection {
  file: string;
  /** Source offset to insert at (end of the element's tag name). */
  pos: number;
  /** Attribute text, e.g. `data-fd-id="fd-1a2b3c"`. */
  attr: string;
}

export interface ExtractedAction {
  action: ActionIR;
  file: string;
  /** Present when the element is rendered once per list item. */
  repeated?: { keyValues?: string[] };
  /** Why the action asks the user first although it has no data-frontdoor-confirm. */
  autoGuard?: string;
}

export interface ActionsResult {
  actions: ExtractedAction[];
  injections: Injection[];
  routes: ExtractedRoute[];
  forms: ExtractedForm[];
  coverage: {
    covered: number;
    ignored: number;
    misses: CoverageMiss[];
  };
}

const INTERACTIVE_ROLES = new Set(['button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'option', 'checkbox', 'radio', 'switch', 'treeitem']);
/** Elements whose onChange makes them a settable control. */
const VALUE_TAGS = new Set(['input', 'select', 'textarea']);
const NON_VALUE_INPUTS = new Set(['submit', 'button', 'reset', 'hidden', 'file', 'image']);
/** Handler names that say nothing about what the element does. */
const GENERIC_HANDLERS = new Set(['navigate', 'push', 'replace', 'go', 'click', 'handler', 'callback', 'fn', 'cb', 'run', 'submit', 'change', 'update', 'open', 'close', 'toggle']);
const EMPTY_INPUT: ObjectJsonSchema = { type: 'object', properties: {}, additionalProperties: false };
const ROUTER_FORM_PACKAGES = /^(react-router(-dom)?|@remix-run\/react)$/;

/**
 * Words that mark an action with consequences a user would want to approve.
 * Navigation ("Continue to payment", "Checkout") deliberately does not match.
 */
const RISKY =
  /\b(pay|purchase|buy|place (an |my |the )?order|confirm (and )?(pay|purchase|order|payment|booking)|delete|cancel (my |this |the )?(trip|booking|order|subscription|account|reservation|flight|plan)|unsubscribe|send|transfer|withdraw|refund|deactivate|close (my |the )?account)\b/i;
const DANGER_VARIANTS = /^(danger|destructive|delete|critical)$/i;
const PAYMENT_REASON = 'it submits payment details';
const PAYMENT_FIELD = /^(card|cc)[-_]?(number|num|no)$|^(cvc|cvv|csc)$|^security[-_]?code$|^iban$|account[-_]?number|routing[-_]?number/i;

type JSXPath = NodePath<t.JSXElement>;
type Control = 'checkbox' | 'radio' | 'number' | 'select' | 'text';

interface KeyInfo {
  file: string;
  src: string;
  values?: string[];
  /** Where to inject data-fd-key (only when the keyed element reaches the DOM). */
  pos?: number;
  /** Name of the mapped array (`DEALS.map` → "DEALS"), for naming. */
  list?: string;
  /** The map callback's item parameter (`o` in `offers.map((o) => …)`). */
  param?: string;
  /** The element is returned by a render callback (a table column's `Cell`), called once per item. */
  callback?: boolean;
  /** JSX prop the key comes from (`aria-label={`Increase ${label}`}`): one tool, keyed by each usage's prop. */
  prop?: string;
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function toToolName(label: string): string {
  return label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
}

/** `AIRLINES` → `airline`, `categories` → `category`. */
function singular(name: string): string {
  const n = toToolName(name);
  if (n.endsWith('ies')) return n.slice(0, -3) + 'y';
  if (/(ss|sh|ch|x|zz)es$/.test(n)) return n.slice(0, -2);
  if (/(ss|us)$/.test(n)) return n;
  return n.replace(/s$/, '');
}

const isBusyText = (s: string) => /(…|\.\.\.)$/.test(s.trim());
const isDisabledPrompt = (s: string) => /^(select|choose|pick)\s+(a|an)\s+\w+/i.test(s.trim()) || /^sold out$/i.test(s.trim());
const hasWord = (s: string | undefined): s is string => !!s && /[A-Za-z0-9]/.test(s);

interface TextState {
  /** Some part of the text is data (`{d.city}`), not copy. */
  dynamic: boolean;
}

/**
 * Static text of an expression inside JSX. For conditionals it picks the idle
 * branch of `busy ? 'Saving…' : 'Save'`, otherwise the branch users see first:
 * the falsy one of `open ? 'Hide details' : 'Flight details'`.
 */
function exprText(e: t.Node, st: TextState): string {
  const n = unwrapExpression(e);
  if (n.type === 'StringLiteral') return n.value;
  if (n.type === 'TemplateLiteral') {
    if (n.expressions.length) st.dynamic = true;
    return n.quasis.map((q) => q.value.cooked ?? '').join(' ');
  }
  if (n.type === 'ConditionalExpression') {
    const a = exprText(n.consequent, st);
    const b = exprText(n.alternate, st);
    if (a && b) {
      if (isBusyText(a) !== isBusyText(b)) return isBusyText(a) ? b : a;
      if (isDisabledPrompt(a) !== isDisabledPrompt(b)) return isDisabledPrompt(a) ? b : a;
      const test = unwrapExpression(n.test);
      return test.type === 'UnaryExpression' && test.operator === '!' ? a : b;
    }
    return a || b;
  }
  if (n.type === 'LogicalExpression') return exprText(n.right, st);
  st.dynamic = true;
  return '';
}

function jsxText(children: t.JSXElement['children'], st: TextState, skip?: t.Node): string {
  const parts: string[] = [];
  for (const c of children) {
    if (c === skip) continue;
    if (c.type === 'JSXText') parts.push(c.value);
    else if (c.type === 'JSXExpressionContainer' && c.expression.type !== 'JSXEmptyExpression') parts.push(exprText(c.expression, st));
    else if (c.type === 'JSXElement' || c.type === 'JSXFragment') parts.push(jsxText(c.children, st, skip));
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

interface Label {
  text?: string;
  dynamic: boolean;
  /** Local name of the prop a templated label depends on. */
  prop?: string;
}

/** aria-label / title: static, or the static part of a template that depends on a prop. */
function namingAttr(el: t.JSXElement, props: Map<string, string>, extra: string[] = []): Label | undefined {
  const a = attrs(el);
  for (const k of ['aria-label', 'title', ...extra]) {
    const attr = a.get(k);
    const v = stringAttr(attr);
    if (hasWord(v)) return { text: v.trim(), dynamic: false };
    const e = handlerExpr(attr);
    const n = e && unwrapExpression(e);
    if (n?.type === 'TemplateLiteral' && n.expressions.length) {
      const text = n.quasis.map((q) => q.value.cooked ?? '').join(' ').replace(/\s+/g, ' ').trim();
      const first = n.expressions[0];
      const prop = first?.type === 'Identifier' && props.has(first.name) ? first.name : undefined;
      if (hasWord(text)) return { text, dynamic: true, prop };
    }
  }
  return undefined;
}

/** Accessible-ish label of a clickable element: aria-label, title, then visible static text. */
function labelOf(el: t.JSXElement, props: Map<string, string>, kit: boolean): Label {
  const named = namingAttr(el, props, kit ? ['label'] : []);
  if (named) return named;
  const st: TextState = { dynamic: false };
  const text = jsxText(el.children, st);
  return { text: hasWord(text) ? text : undefined, dynamic: st.dynamic };
}

/** Label of a form control: aria-label, title, a kit's `label` prop, or the <label> around / pointing at it. */
function controlLabel(path: JSXPath, fn: NodePath, props: Map<string, string>, kit: boolean): Label {
  const el = path.node;
  const named = namingAttr(el, props, kit ? ['label'] : []);
  if (named) return named;
  for (let p: NodePath | null = path.parentPath; p && p.node !== fn.node; p = p.parentPath) {
    if (p.isJSXElement() && tagName(p.node) === 'label') {
      const st: TextState = { dynamic: false };
      const text = jsxText(p.node.children, st, el);
      return { text: hasWord(text) ? text : undefined, dynamic: st.dynamic || !hasWord(text) };
    }
  }
  const id = stringAttr(attrs(el).get('id'));
  if (id) {
    let found: Label | undefined;
    fn.traverse({
      JSXElement(p) {
        if (found || tagName(p.node) !== 'label' || stringAttr(attrs(p.node).get('htmlFor')) !== id) return;
        const st: TextState = { dynamic: false };
        const text = jsxText(p.node.children, st);
        if (hasWord(text)) found = { text, dynamic: st.dynamic };
      },
    });
    if (found) return found;
  }
  return { dynamic: true };
}

function isPlumbingCall(node: t.Node | undefined): boolean {
  if (!node) return false;
  const s = unwrapExpression(node);
  return (
    s.type === 'CallExpression' &&
    s.callee.type === 'MemberExpression' &&
    s.callee.property.type === 'Identifier' &&
    /^(stopPropagation|preventDefault)$/.test(s.callee.property.name)
  );
}

function firstMeaningfulCall(stmts: t.Statement[]): t.CallExpression | undefined {
  for (const stmt of stmts) {
    if (stmt.type === 'ExpressionStatement') {
      if (isPlumbingCall(stmt.expression)) continue;
      let expr = unwrapExpression(stmt.expression);
      if (expr.type === 'AwaitExpression') expr = unwrapExpression(expr.argument);
      if (expr.type === 'LogicalExpression') expr = unwrapExpression(expr.right);
      if (expr.type === 'CallExpression' && !isPlumbingCall(expr)) return expr;
    } else if (stmt.type === 'IfStatement') {
      const branch = stmt.consequent.type === 'BlockStatement' ? stmt.consequent.body : [stmt.consequent];
      const hit = firstMeaningfulCall(branch);
      if (hit) return hit;
      if (stmt.alternate) {
        const alt = stmt.alternate.type === 'BlockStatement' ? stmt.alternate.body : [stmt.alternate];
        const altHit = firstMeaningfulCall(alt);
        if (altHit) return altHit;
      }
    } else if (stmt.type === 'ReturnStatement' && stmt.argument) {
      let expr = unwrapExpression(stmt.argument);
      if (expr.type === 'AwaitExpression') expr = unwrapExpression(expr.argument);
      if (expr.type === 'CallExpression' && !isPlumbingCall(expr)) return expr;
    }
  }
  return undefined;
}

/** Name of the function a handler calls: onRefresh → "refresh", () => setCat(x) → "set_cat". */
function handlerName(e: t.Node | undefined): string | undefined {
  if (!e) return undefined;
  let n = unwrapExpression(e);
  if ((n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') && n.body) {
    if (n.body.type === 'BlockStatement') {
      const call = firstMeaningfulCall(n.body.body);
      if (!call) return undefined;
      n = call.callee;
    } else {
      let body = unwrapExpression(n.body);
      if (body.type === 'AwaitExpression') body = unwrapExpression(body.argument);
      if (body.type === 'LogicalExpression') body = unwrapExpression(body.right);
      if (body.type !== 'CallExpression' || isPlumbingCall(body)) return undefined;
      n = body.callee;
    }
  } else if (n.type === 'CallExpression') {
    if (isPlumbingCall(n)) return undefined;
    n = n.callee;
  }
  const raw = n.type === 'Identifier' ? n.name : n.type === 'MemberExpression' && n.property.type === 'Identifier' ? n.property.name : undefined;
  if (!raw || /^(preventDefault|stopPropagation)$/.test(raw)) return undefined;
  const stripped = raw.replace(/^(on|handle)(?=[A-Z])/, '');
  return stripped.length ? stripped : raw;
}

/** `(e) => e.stopPropagation()` style handlers that only manage event flow. */
function isEventPlumbing(e: t.Node): boolean {
  const n = unwrapExpression(e);
  if (n.type !== 'ArrowFunctionExpression' && n.type !== 'FunctionExpression') return false;
  const stmts = n.body.type === 'BlockStatement' ? n.body.body.map((s) => (s.type === 'ExpressionStatement' ? s.expression : s)) : [n.body];
  return stmts.length > 0 && stmts.every((s) => isPlumbingCall(s as t.Node));
}

const SPREAD_HANDLERS = new Set(['onClick', 'onChange', 'onSubmit']);

/**
 * Handlers that reach an element through a spread of a local helper call:
 * `<TextField label="City" {...field('city')} />` where `field` returns `{ value, onChange }`.
 * Only helpers defined in the file are followed; imported ones (`register`) and
 * prop spreads (`{...props}`) are left to the form and wrapper logic.
 */
function spreadHandlers(path: JSXPath): Map<string, t.Node> {
  const out = new Map<string, t.Node>();
  for (const attr of path.node.openingElement.attributes) {
    if (attr.type !== 'JSXSpreadAttribute') continue;
    const call = unwrapExpression(attr.argument);
    if (call.type !== 'CallExpression' || call.callee.type !== 'Identifier') continue;
    const binding = path.scope.getBinding(call.callee.name);
    if (!binding || binding.kind === 'module' || binding.kind === 'param') continue;
    let fn: t.Node | null | undefined;
    if (binding.path.isVariableDeclarator()) fn = binding.path.node.init;
    else if (binding.path.isFunctionDeclaration()) fn = binding.path.node;
    fn = fn ? unwrapExpression(fn) : undefined;
    if (!fn || (fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression' && fn.type !== 'FunctionDeclaration')) continue;
    const body = fn.body.type === 'BlockStatement' ? undefined : unwrapExpression(fn.body);
    const returned =
      body ?? (fn.body.type === 'BlockStatement' ? fn.body.body.find((s): s is t.ReturnStatement => s.type === 'ReturnStatement')?.argument : undefined);
    const obj = returned ? unwrapExpression(returned) : undefined;
    if (obj?.type !== 'ObjectExpression') continue;
    for (const p of obj.properties) {
      const k = p.type === 'ObjectProperty' || p.type === 'ObjectMethod' ? (p.key.type === 'Identifier' ? p.key.name : p.key.type === 'StringLiteral' ? p.key.value : undefined) : undefined;
      if (!k || !SPREAD_HANDLERS.has(k)) continue;
      out.set(k, p.type === 'ObjectProperty' ? p.value : p);
    }
  }
  return out;
}

const LINK_TAGS = new Set([...ROUTER_LINKS]);

/** Does the element contain something users would click on its own (a button, link, field or another handler)? */
function hasInteractiveDescendant(el: t.JSXElement): boolean {
  let found = false;
  const visit = (n: unknown): void => {
    if (found || !n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(visit);
    const node = n as t.Node;
    if (node.type === 'JSXElement') {
      const tag = tagName(node);
      const a = attrs(node);
      const role = stringAttr(a.get('role'));
      if ((tag && (INTERACTIVE_TAGS.has(tag) || LINK_TAGS.has(tag))) || (role && INTERACTIVE_ROLES.has(role)) || [...a.keys()].some((k) => /^on[A-Z]/.test(k))) {
        found = true;
        return;
      }
      return visit(node.children);
    }
    for (const [k, v] of Object.entries(node)) if (k !== 'loc' && k !== 'start' && k !== 'end' && k !== 'leadingComments' && k !== 'trailingComments') visit(v);
  };
  visit(el.children);
  return found;
}

/** Name of the array being mapped: `DEALS` → "DEALS", `filters.airlines` → "airlines", `items.filter(…)` → "items". */
function listName(node: t.Node, scope?: NodePath['scope'], depth = 0): string | undefined {
  if (depth > 4) return undefined;
  const e = unwrapExpression(node);
  if (e.type === 'Identifier') {
    if (scope) {
      const b = scope.getBinding(e.name);
      if (b?.path.isVariableDeclarator() && b.path.node.init) {
        const init = unwrapExpression(b.path.node.init);
        if (init.type === 'CallExpression' && init.callee.type === 'MemberExpression' && init.callee.property.type === 'Identifier' && /^(map|filter|slice|flatMap|sort)$/.test(init.callee.property.name)) {
          const traced = listName(init.callee.object, scope, depth + 1);
          if (traced) return traced;
        }
      }
    }
    return e.name;
  }
  if (e.type === 'MemberExpression' && !e.computed && e.property.type === 'Identifier') return e.property.name;
  if (e.type === 'CallExpression' && e.callee.type === 'MemberExpression') {
    const obj = unwrapExpression(e.callee.object);
    if (obj.type === 'Identifier' && (obj.name === 'Object' || obj.name === 'Array')) return e.arguments[0] ? listName(e.arguments[0], scope, depth + 1) : undefined;
    return listName(obj, scope, depth + 1);
  }
  return undefined;
}

/** Nearest `.map(cb)` around `path` (inside the same component) and the key of the element cb returns. */
function mapKey(project: Project, file: string, code: string, path: NodePath, stopAt: t.Node, reachesDom: (tag: string) => boolean): KeyInfo | undefined {
  let p: NodePath | null = path.parentPath;
  while (p && p.node !== stopAt) {
    if ((p.isArrowFunctionExpression() || p.isFunctionExpression()) && p.parentPath?.isCallExpression()) {
      const call = p.parentPath.node as t.CallExpression;
      const callee = call.callee;
      if (call.arguments[0] === p.node && callee.type === 'MemberExpression' && callee.property.type === 'Identifier' && /^(map|flatMap)$/.test(callee.property.name)) {
        const list = listName(callee.object, p.scope);
        const fn = p.node as t.ArrowFunctionExpression | t.FunctionExpression;
        let ret: t.Node | undefined = fn.body;
        if (ret.type === 'BlockStatement') ret = ret.body.find((s): s is t.ReturnStatement => s.type === 'ReturnStatement')?.argument ?? undefined;
        ret = ret ? unwrapExpression(ret) : undefined;
        const param = fn.params[0]?.type === 'Identifier' ? fn.params[0].name : undefined;
        if (ret?.type !== 'JSXElement') return { file, src: 'index', list };
        const keyAttr = attrs(ret).get('key');
        const keyExpr = handlerExpr(keyAttr) ?? (keyAttr?.value?.type === 'StringLiteral' ? keyAttr.value : undefined);
        if (!keyExpr) return { file, src: 'index', list };
        const src = code.slice(keyExpr.start!, keyExpr.end!);
        const tag = tagName(ret);
        const pos = tag && reachesDom(tag) ? ret.openingElement.name.end! : undefined;
        // static values: ITEMS.map(x => key={x}) or key={x.id}
        let values: string[] | undefined;
        const arr = literal(project, file, callee.object);
        const k = unwrapExpression(keyExpr);
        if (Array.isArray(arr) && param) {
          let vs: (JsonValue | undefined)[] | undefined;
          if (k.type === 'Identifier' && k.name === param) vs = arr;
          else if (k.type === 'MemberExpression' && !k.computed && k.object.type === 'Identifier' && k.object.name === param && k.property.type === 'Identifier') {
            const prop = k.property.name;
            vs = arr.map((v) => (v && typeof v === 'object' && !Array.isArray(v) ? v[prop] : undefined));
          }
          if (vs && vs.every((v) => typeof v === 'string' || typeof v === 'number')) values = vs.map(String);
        }
        return { file, src, values, pos, list, ...(param ? { param } : {}) };
      }
    }
    p = p.parentPath;
  }
  return undefined;
}

/** Names that identify one item: `id`, `row.original.id`, `order.orderId`. */
const ID_NAME = /^(id|_id|key|slug|uuid)$|(_id|Id)$/;

/**
 * The key of an element rendered by a callback that a component calls once per item, such as a table
 * column's `Cell({ row })` or `renderItem={(item) => …}`: the first id of that item used by the element,
 * or else by anything the callback renders.
 */
function callbackKey(file: string, code: string, path: JSXPath, stopAt: t.Node): KeyInfo | undefined {
  let cb: NodePath | undefined;
  for (let p: NodePath | null = path.parentPath; p && p.node !== stopAt && !cb; p = p.parentPath) {
    const isFn = p.isArrowFunctionExpression() || p.isFunctionExpression();
    if (p.isObjectMethod() || (isFn && p.parentPath?.isObjectProperty())) cb = p;
    else if (isFn && p.parentPath?.isJSXExpressionContainer()) {
      const attr = p.parentPath.parentPath;
      if (attr?.isJSXAttribute() && typeof attr.node.name.name === 'string' && /^render/.test(attr.node.name.name)) cb = p;
    }
  }
  if (!cb) return undefined;
  const fn = cb.node;
  let src: string | undefined;
  const visitor = {
    Identifier(p: NodePath<t.Identifier>) {
      if (src || !p.isReferencedIdentifier() || p.scope.getBinding(p.node.name)?.scope.block !== fn) return;
      let end: NodePath = p;
      let last = p.node.name;
      for (let m = p.parentPath as NodePath | null; m && !ID_NAME.test(last); m = m.parentPath) {
        const n = m.node;
        if ((n.type !== 'MemberExpression' && n.type !== 'OptionalMemberExpression') || n.object !== end.node || n.computed || n.property.type !== 'Identifier') return;
        last = n.property.name;
        end = m;
      }
      if (ID_NAME.test(last)) src = code.slice(end.node.start!, end.node.end!);
    },
  };
  path.traverse(visitor);
  // a "More" button says nothing about its row, but the menu next to it does
  if (!src) cb.traverse(visitor);
  return src ? { file, src, callback: true } : undefined;
}

/** Detect TanStack Router `onClick={() => navigate({ to: '/orders' })}` object-form navigation calls. */
function tanstackNavigateTarget(handler: t.Node | undefined): LinkTarget | undefined {
  if (!handler) return undefined;
  const fn = unwrapExpression(handler);
  if (fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression') return undefined;
  let call: t.Node | undefined;
  if (fn.body.type === 'BlockStatement') {
    const stmts = fn.body.body.filter((s) => !(s.type === 'ExpressionStatement' && isPlumbingCall(s.expression)));
    if (stmts.length !== 1) return undefined;
    const only = stmts[0]!;
    if (only.type === 'ExpressionStatement') call = unwrapExpression(only.expression);
    else if (only.type === 'ReturnStatement' && only.argument) call = unwrapExpression(only.argument);
  } else {
    call = unwrapExpression(fn.body);
  }
  if (call?.type === 'UnaryExpression' && call.operator === 'void') call = unwrapExpression(call.argument);
  if (call?.type !== 'CallExpression') return undefined;
  const calleeName =
    call.callee.type === 'Identifier'
      ? call.callee.name
      : call.callee.type === 'MemberExpression' && call.callee.property.type === 'Identifier'
        ? call.callee.property.name
        : undefined;
  if (calleeName !== 'navigate' || call.arguments.length === 0) return undefined;
  const arg0 = unwrapExpression(call.arguments[0]!);
  if (arg0.type !== 'ObjectExpression') return undefined;
  let toPath: string | undefined;
  let hasParams = false;
  for (const p of arg0.properties) {
    if (p.type !== 'ObjectProperty' || p.computed || p.key.type !== 'Identifier') continue;
    if (p.key.name === 'to') {
      const v = unwrapExpression(p.value);
      if (v.type === 'StringLiteral' && v.value.startsWith('/')) toPath = v.value;
    }
    if (p.key.name === 'params') hasParams = true;
  }
  if (!toPath) return undefined;
  return { path: toPath.includes('$') ? normalizeTanStackPath(toPath) : toPath, dynamic: hasParams };
}

function exprCallsHandleSubmit(expr: t.Node, targetName: string): boolean {
  const n = unwrapExpression(expr);
  const textOfCallee = (c: t.Node): string =>
    c.type === 'Identifier'
      ? c.name
      : c.type === 'MemberExpression' && c.object.type === 'Identifier' && c.property.type === 'Identifier'
        ? `${c.object.name}.${c.property.name}`
        : '';
  if (textOfCallee(n) === targetName) return true;
  if (n.type === 'CallExpression' && textOfCallee(n.callee) === targetName) return true;
  let found = false;
  if (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') {
    const walk = (sub: unknown): void => {
      if (found || !sub || typeof sub !== 'object') return;
      if (Array.isArray(sub)) return sub.forEach(walk);
      const ast = sub as t.Node;
      if (ast.type === 'CallExpression' && textOfCallee(ast.callee) === targetName) {
        found = true;
        return;
      }
      for (const [k, v] of Object.entries(ast)) {
        if (k !== 'loc' && k !== 'start' && k !== 'end') walk(v);
      }
    };
    walk(n.body);
  }
  return found;
}

/** Drop fields the page fills in itself with `<input type="hidden" name value>`: an agent can't know or set them. */
function withoutHiddenFields(schema: ObjectJsonSchema, form: t.JSXElement): ObjectJsonSchema {
  const hidden = new Set<string>();
  const walk = (n: unknown): void => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    const node = n as t.Node;
    if (node.type === 'JSXElement') {
      const a = attrs(node);
      const name = stringAttr(a.get('name'));
      if (name && stringAttr(a.get('type')) === 'hidden' && (a.has('value') || a.has('defaultValue'))) hidden.add(name);
    }
    for (const [k, v] of Object.entries(node)) if (k !== 'loc' && k !== 'start' && k !== 'end') walk(v);
  };
  walk(form.children);
  if (![...hidden].some((name) => schema.properties?.[name])) return schema;
  const { required, ...rest } = schema;
  const still = required?.filter((name) => !hidden.has(name));
  return {
    ...rest,
    properties: Object.fromEntries(Object.entries(schema.properties ?? {}).filter(([name]) => !hidden.has(name))),
    ...(still?.length ? { required: still } : {}),
  };
}

/** Components that hand their child a field of the form: RHF's `<Controller>`, shadcn's `<FormField>`, TanStack Form's `<form.Field>`. */
const FIELD_PROVIDER = /^(Controller|FormField|\w+\.(App)?Field)$/;
const DIALOG_BODY = /^(Dialog|Modal|(Alert)?DialogContent|DialogPanel|\w*Dialog\w*\.(Content|Popup|Panel))$/;

/** A control whose value belongs to a form library: the form's own tool sets it, so it is not a tool by itself. */
function isFormLibraryField(path: JSXPath, handler: t.Node | undefined, stopAt: t.Node): boolean {
  for (let p: NodePath | null = path.parentPath; p && p.node !== stopAt; p = p.parentPath) {
    if (p.isJSXElement() && FIELD_PROVIDER.test(tagName(p.node) ?? '')) return true;
  }
  let found = false;
  const walk = (n: unknown): void => {
    if (found || !n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    const node = n as t.Node;
    const name = node.type === 'MemberExpression' ? node.property : node;
    if (name.type === 'Identifier' && /^(handleChange|setFieldValue)$/.test(name.name)) {
      found = true;
      return;
    }
    for (const [k, v] of Object.entries(node)) if (k !== 'loc' && k !== 'start' && k !== 'end') walk(v);
  };
  walk(handler);
  return found;
}

/** Match a link path to a route pattern (`/trips/:ref` → `/trips/:reference`), else keep it. */
function routePath(path: string, routes: readonly ExtractedRoute[]): string {
  const segs = (p: string) => p.split(/[?#]/)[0]!.split('/').filter(Boolean);
  const want = segs(path);
  const hit = routes.find((r) => {
    const have = segs(r.route.path);
    return have.length === want.length && have.every((h, i) => h === want[i] || (h.startsWith(':') && want[i]!.startsWith(':')) || (h.startsWith(':') && !want[i]!.startsWith(':')));
  });
  return hit && !hit.route.path.includes('*') ? hit.route.path : path;
}

function hasIgnoredAncestor(path: JSXPath, stopAt: t.Node): boolean {
  let p: NodePath | null = path;
  while (p && p.node !== stopAt) {
    if (p.isJSXElement() && attrs(p.node).has('data-frontdoor-ignore')) return true;
    p = p.parentPath;
  }
  return false;
}

function hasEnclosingForm(
  path: JSXPath,
  stopAt: t.Node,
  sharedForms: ReadonlySet<t.Node>,
  isDeclForm?: (written: string, scope: NodePath['scope']) => boolean,
): boolean {
  let p: NodePath | null = path.parentPath;
  while (p && p.node !== stopAt) {
    if (p.isJSXElement()) {
      if (sharedForms.has(p.node)) return true;
      const tn = tagName(p.node);
      if (tn === 'form' || (tn && isDeclForm?.(tn, p.scope))) return true;
    }
    p = p.parentPath;
  }
  return false;
}

/** Collect `useState` setter names (`const [x, setX] = useState(...)`) inside a component function. */
function localStateSetters(fn: NodePath): Set<string> {
  const setters = new Set<string>();
  fn.traverse({
    CallExpression(p) {
      const c = p.node.callee;
      const isState =
        (c.type === 'Identifier' && c.name === 'useState') ||
        (c.type === 'MemberExpression' && c.property.type === 'Identifier' && c.property.name === 'useState');
      if (!isState) return;
      const decl = p.parentPath;
      if (decl?.isVariableDeclarator() && decl.node.id.type === 'ArrayPattern') {
        const second = decl.node.id.elements[1];
        if (second?.type === 'Identifier') setters.add(second.name);
      }
    },
  });
  return setters;
}

/** If a click handler simply invokes one of the component's callback props (`onRefund` or `() => onRefund(x)`), return the public prop name. */
function extractCalledProp(handler: t.Node | undefined, localToProp: Map<string, string>): string | undefined {
  if (!handler || localToProp.size === 0) return undefined;
  const n = unwrapExpression(handler);
  if (n.type === 'Identifier') return localToProp.get(n.name);
  if (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') {
    let call: t.Node | undefined;
    if (n.body.type === 'BlockStatement') {
      const meaningful = n.body.body.filter((s) => !(s.type === 'ExpressionStatement' && isPlumbingCall(s.expression)));
      if (meaningful.length === 1 && meaningful[0]!.type === 'ExpressionStatement') call = unwrapExpression(meaningful[0]!.expression);
    } else {
      call = unwrapExpression(n.body);
    }
    if (call?.type === 'CallExpression' && call.callee.type === 'Identifier') {
      return localToProp.get(call.callee.name);
    }
  }
  return undefined;
}

/** True when a JSX prop expression passed by a parent (`onRefund={setTarget}` or `onRefund={(o) => setTarget(o)}`) only invokes a parent state setter. */
function isParentSetterProp(expr: t.Node | undefined, setters: Set<string> | undefined): boolean {
  if (!expr || !setters || setters.size === 0) return false;
  const n = unwrapExpression(expr);
  if (n.type === 'Identifier') return setters.has(n.name);
  if (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') {
    let call: t.Node | undefined;
    if (n.body.type === 'BlockStatement') {
      if (n.body.body.length === 1 && n.body.body[0]!.type === 'ExpressionStatement') call = unwrapExpression(n.body.body[0]!.expression);
    } else {
      call = unwrapExpression(n.body);
    }
    if (call?.type === 'CallExpression' && call.callee.type === 'Identifier' && setters.has(call.callee.name)) {
      const arg0 = call.arguments[0] ? unwrapExpression(call.arguments[0]) : undefined;
      if (!arg0 || (arg0.type === 'BooleanLiteral' && !arg0.value) || arg0.type === 'NullLiteral') return false;
      return true;
    }
  }
  return false;
}

/** True when a click handler only invokes a local `useState` setter to open a dialog/modal (not closing with false/null). */
function isStateOpenerHandler(handler: t.Node | undefined, setters: Set<string>, scope: NodePath['scope']): boolean {
  if (!handler || setters.size === 0) return false;
  let fn = unwrapExpression(handler);
  if (fn.type === 'Identifier') {
    const b = scope.getBinding(fn.name);
    if (b?.path.isVariableDeclarator() && b.path.node.init) fn = unwrapExpression(b.path.node.init);
    else if (b?.path.isFunctionDeclaration()) fn = b.path.node;
  }
  if (fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression' && fn.type !== 'FunctionDeclaration') return false;
  const exprs: t.Node[] = [];
  if (fn.body.type === 'BlockStatement') {
    for (const s of fn.body.body) {
      if (s.type !== 'ExpressionStatement') return false;
      if (isPlumbingCall(s.expression)) continue;
      exprs.push(unwrapExpression(s.expression));
    }
  } else {
    exprs.push(unwrapExpression(fn.body));
  }
  if (exprs.length === 0) return false;
  return exprs.every((e) => {
    if (e.type !== 'CallExpression' || e.callee.type !== 'Identifier' || !setters.has(e.callee.name)) return false;
    const arg0 = e.arguments[0] ? unwrapExpression(e.arguments[0]) : undefined;
    if (!arg0) return false;
    if (arg0.type === 'BooleanLiteral' && !arg0.value) return false;
    if (arg0.type === 'NullLiteral') return false;
    return true;
  });
}

/** Derive a clear tool name for a popover/menu opener (`setOpen`) from its controlled dialog/menu or component name. */
function derivePopoverOpenerName(fn: NodePath, component: string, el: t.JSXElement): string | undefined {
  const a = attrs(el);
  const hasPopup = stringAttr(a.get('aria-haspopup'));
  let popupLabel: string | undefined;
  fn.traverse({
    JSXElement(p) {
      if (popupLabel) return;
      const pa = attrs(p.node);
      const role = stringAttr(pa.get('role'));
      const tName = tagName(p.node);
      if (role === 'dialog' || role === 'menu' || role === 'listbox' || tName === 'Dialog') {
        const lbl = stringAttr(pa.get('aria-label')) ?? stringAttr(pa.get('title'));
        if (hasWord(lbl)) popupLabel = lbl;
      }
    },
  });
  if (popupLabel) return `open_${toToolName(popupLabel)}`;
  if (component && component !== 'default') {
    const cleaned = component.replace(/(Picker|Popover|Dropdown|Modal)$/i, '') || component;
    return `open_${toToolName(cleaned)}`;
  }
  if (hasPopup && hasWord(hasPopup)) return `open_${toToolName(hasPopup)}`;
  return undefined;
}

function componentContextSlug(component: string): string {
  if (!component || component === 'default') return '';
  const stripped = component.replace(/(Step|Page|Panel|Dialog|Modal|Section|View|Component|Form|Card)$/i, '') || component;
  return toToolName(stripped);
}

/** data-frontdoor-confirm on the elements: a guard, an explicit opt-out (`false`), or nothing said. */
function explicitConfirm(...els: (t.JSXElement | undefined)[]): Guardrails | false | undefined {
  for (const el of els) {
    if (!el) continue;
    const a = attrs(el).get('data-frontdoor-confirm');
    if (!a) continue;
    const v = attrValue(a);
    if (v === 'false') return false;
    if (v === undefined && a.value?.type === 'JSXExpressionContainer') {
      const e = a.value.expression;
      if (e.type === 'BooleanLiteral' && !e.value) return false;
    }
    return typeof v === 'string' ? { confirm: true, confirmMessage: v } : { confirm: true };
  }
  return undefined;
}

/** Why an unannotated action looks risky enough to ask the user first, if it does. */
function riskOf(label: string | undefined, name: string, els: (t.JSXElement | undefined)[], schema: ObjectJsonSchema): string | undefined {
  const m = (label ? RISKY.exec(label) : null) ?? RISKY.exec(name.replace(/_/g, ' '));
  if (m) return `its label says "${m[0]}"`;
  for (const el of els) {
    if (!el) continue;
    for (const k of ['variant', 'color', 'intent', 'tone']) {
      const v = stringAttr(attrs(el).get(k));
      if (v && DANGER_VARIANTS.test(v)) return `it is styled as ${k}="${v}"`;
    }
  }
  const field = Object.keys(schema.properties ?? {}).find((f) => PAYMENT_FIELD.test(f));
  if (field) return `${PAYMENT_REASON} (${field})`;
  return undefined;
}

/** The submit button inside a form (explicit type=submit, a button with no type, or a kit button with type="submit"). */
function submitButton(form: t.JSXElement, kitOf: (tag: string) => Forwarder | undefined): t.JSXElement | undefined {
  let found: t.JSXElement | undefined;
  const visit = (children: t.JSXElement['children']) => {
    for (const c of children) {
      if (found) return;
      if (c.type === 'JSXElement') {
        const tag = tagName(c);
        const type = attrValue(attrs(c).get('type'));
        const kit = tag && /^[A-Z]/.test(tag) ? kitOf(tag) : undefined;
        if ((tag === 'button' && (type === undefined || type === 'submit')) || (tag === 'input' && type === 'submit') || (tag && /^[A-Z]/.test(tag) && type === 'submit' && (!kit || kit.tag === 'button'))) found = c;
        else visit(c.children);
      } else if (c.type === 'JSXFragment') visit(c.children);
      else if (c.type === 'JSXExpressionContainer' && c.expression.type !== 'JSXEmptyExpression') {
        let e = unwrapExpression(c.expression);
        // a shared form's children can be a function of the form's methods
        if (e.type === 'ArrowFunctionExpression' || e.type === 'FunctionExpression') {
          const body: t.Node | null | undefined = e.body.type === 'BlockStatement' ? e.body.body.find((s): s is t.ReturnStatement => s.type === 'ReturnStatement')?.argument : e.body;
          if (!body) continue;
          e = unwrapExpression(body);
          if (e.type === 'JSXElement' || e.type === 'JSXFragment') visit([e]);
        }
        if (e.type === 'LogicalExpression' && (e.right.type === 'JSXElement' || e.right.type === 'JSXFragment')) visit([e.right]);
        if (e.type === 'ConditionalExpression') for (const b of [e.consequent, e.alternate]) if (b.type === 'JSXElement' || b.type === 'JSXFragment') visit([b]);
      }
    }
  };
  visit(form.children);
  return found;
}

/** A submit button elsewhere in the component that names the form (`<button form="edit-note" type="submit">`). */
function outsideSubmitButton(fn: NodePath, formId: string): t.JSXElement | undefined {
  let found: t.JSXElement | undefined;
  fn.traverse({
    JSXElement(p) {
      const a = attrs(p.node);
      if (!found && stringAttr(a.get('form')) === formId && stringAttr(a.get('type')) !== 'button') found = p.node;
    },
  });
  return found;
}

/** Submit labels that say nothing about the form. */
const GENERIC_SUBMIT = /^(submit|save|ok|okay|done|apply|confirm|continue)$/i;

/** Static `<option>` values of a select; none when any option is rendered dynamically. */
function selectOptions(el: t.JSXElement): string[] {
  const out: string[] = [];
  for (const c of el.children) {
    if (c.type === 'JSXText' && !c.value.trim()) continue;
    if (c.type !== 'JSXElement' || tagName(c) !== 'option') return [];
    const v = stringAttr(attrs(c).get('value')) ?? jsxText(c.children, { dynamic: false });
    if (!v && v !== '') return [];
    if (v) out.push(v);
  }
  return out;
}

function controlOf(tag: string, type: string | undefined, role: string | undefined): Control {
  if (tag === 'select') return 'select';
  if (tag === 'textarea') return 'text';
  if (type === 'checkbox' || role === 'switch' || role === 'checkbox') return 'checkbox';
  if (type === 'radio') return 'radio';
  if (type === 'range' || type === 'number') return 'number';
  return 'text';
}

function controlSchema(control: Control, el: t.JSXElement): ObjectJsonSchema {
  const a = attrs(el);
  const one = (value: JsonSchema): ObjectJsonSchema => ({ type: 'object', properties: { value }, required: ['value'], additionalProperties: false });
  switch (control) {
    case 'checkbox':
      return { type: 'object', properties: { checked: { type: 'boolean', description: 'true to check it, false to uncheck it.' } }, required: ['checked'], additionalProperties: false };
    case 'radio':
      return EMPTY_INPUT;
    case 'number': {
      const min = numberAttr(a.get('min'));
      const max = numberAttr(a.get('max'));
      return one({ type: 'number', ...(min !== undefined ? { minimum: min } : {}), ...(max !== undefined ? { maximum: max } : {}) });
    }
    case 'select': {
      const opts = selectOptions(el);
      return one({ type: 'string', ...(opts.length ? { enum: opts } : {}) });
    }
    default:
      return one({ type: 'string' });
  }
}

const CONTROL_VERB: Record<Control, string> = { checkbox: 'toggle', radio: 'choose', number: 'set', select: 'set', text: 'set' };

interface RawAction {
  file: string;
  component: string;
  componentKey: string;
  kind: ActionKind;
  control?: Control;
  baseName: string;
  label?: string;
  tag: string;
  el: t.JSXElement;
  injectEl?: t.JSXElement;
  guardrails: Guardrails;
  autoGuard?: string;
  /** data-frontdoor-confirm is on it (a guard, not an opt-out). */
  explicitGuard?: boolean;
  /** True when the handler only sets local useState (e.g. opening a confirm modal). */
  isStateOpener?: boolean;
  /** Opens a pop-up through a trigger component, with no handler of its own. */
  opener?: boolean;
  /** Sits in a pop-up, so outside its list row in the DOM. */
  inOverlay?: boolean;
  /** Public prop name when the handler delegates directly to a parent callback prop (`onClick={() => onRefund(row)}`). */
  calledProp?: string;
  /** True when the element sits inside a dialog/alertdialog container. */
  inDialog?: boolean;
  inputSchema: ObjectJsonSchema;
  key?: KeyInfo;
  /** prop name → local name, for carrying a list key into the component. */
  props: Map<string, string>;
  /** The element can carry injected attributes to the DOM. */
  domPos?: number;
  loc: { line: number; column: number };
  /** navigate: the path it leads to. */
  target?: LinkTarget;
  /** navigate: NavLinks name a destination better than a logo link does. */
  linkRank?: number;
  /** Other links to the same place, which share this tool and its data-fd-id. */
  aliases?: { file: string; el: t.JSXElement; componentKey: string }[];
}

interface Usage {
  parent: string;
  el: t.JSXElement;
  key?: KeyInfo;
}

/**
 * Extract every agent-invocable interaction: RHF forms (submit), onClick
 * handlers on interactive elements, and onChange controls (input), including
 * usages of component-kit wrappers that forward props to such elements. Each
 * gets a route, list-item keys, guardrails and a stable `data-fd-id`.
 */
export async function extractActions(project: Project, pre?: { routes?: ExtractedRoute[]; forms?: ExtractedForm[] }): Promise<ActionsResult> {
  const routes = pre?.routes ?? extractRoutes(project);
  const forms = pre?.forms ?? (await extractForms(project));
  const root = toPosix(project.root);
  const components = new ComponentIndex(project);
  const { forwarders } = components;
  /** usages of shared form components, and those components themselves */
  const sharedForms = new Set<t.Node>(forms.flatMap((f) => (f.usage ? [f.usage] : [])));
  const formWrappers = new Map(forms.flatMap((f) => (f.wrapper ? [[f.wrapper.componentNode, f.wrapper] as const] : [])));
  const uiKitWrappers = indexUiKitWrappers(project);
  const claimedUiKitElements = new Set<t.JSXElement>();
  const raws: RawAction[] = [];
  /** child component key → usages from parents */
  const usages = new Map<string, Usage[]>();
  const setterCache = new Map<t.Node, Set<string>>();
  const settersByCompKey = new Map<string, Set<string>>();
  let coveredCount = 0;
  let ignoredCount = 0;
  const rawMisses: CoverageMiss[] = [];
  const pendingComponentClicks: { file: string; loc: { line: number; column: number }; element: string; childKey?: string; external?: boolean }[] = [];
  const pendingServerActions: {
    raw: RawAction;
    file: string;
    actionExpr: t.Node;
    formPath: JSXPath;
    kitOf: (tag: string) => Forwarder | undefined;
    explicitGuardSet: Guardrails | false | undefined;
    btn?: t.JSXElement;
    rawLabelText?: string;
    useActionNameAsBase: boolean;
  }[] = [];
  const pendingRemixForms: {
    raw: RawAction;
    file: string;
    actionAttr?: string;
    plainSchema: ObjectJsonSchema;
    explicitGuardSet: Guardrails | false | undefined;
    btn?: t.JSXElement;
    rawLabelText?: string;
  }[] = [];

  const files = [...project.modules.keys()].sort();
  for (const file of files) {
    const mod = project.modules.get(file)!;
    if (!/<[A-Za-z]/.test(mod.code)) continue;
    const kitOf = (tag: string) => components.forwarder(file, tag);
    const routerLink = (tag: string) => components.routerLink(file, tag);
    const routerForm = (writtenName: string, scope: NodePath['scope']): 'remix' | 'formik' | undefined => {
      if (writtenName.endsWith('.Form')) {
        const objName = writtenName.split('.')[0]!;
        const b = scope.getBinding(objName);
        if (b?.path.isVariableDeclarator() && b.path.node.init) {
          const init = unwrapExpression(b.path.node.init);
          if (init.type === 'CallExpression' && init.callee.type === 'Identifier' && init.callee.name === 'useFetcher') {
            return 'remix';
          }
        }
        return undefined;
      }
      if (writtenName !== 'Form') return undefined;
      const sym = project.resolveBinding(file, writtenName);
      if (!sym || !('external' in sym) || !sym.external) return undefined;
      if (ROUTER_FORM_PACKAGES.test(sym.external)) return 'remix';
      if (sym.external === 'formik') return 'formik';
      return undefined;
    };
    const reachesDom = (tag: string) => /^[a-z]/.test(tag) || !!kitOf(tag) || !!routerLink(tag) || tag === 'Form' || tag.endsWith('.Form');
    traverse(mod.ast, {
      JSXElement: (path) => {
        const el = path.node;
        if (claimedUiKitElements.has(el)) return;
        const elName = elementName(el);
        const written = tagName(el);
        if (!written) return;
        const fn = enclosingComponent(path);
        if (!fn) return;
        const component = componentName(fn)!;
        const componentKey = `${file}#${component}`;
        // Skip the internal native element inside a forwarder or UI-kit wrapper component definition.
        if (
          (forwarders.has(componentKey) || uiKitWrappers.has(componentKey)) &&
          (/^[a-z]/.test(written) || written.includes('.')) &&
          el.openingElement.attributes.some((x) => x.type === 'JSXSpreadAttribute')
        ) {
          return;
        }

        const a = attrs(el);
        // The same for a component inside a wrapper: each usage of the wrapper is the action.
        if (
          forwarders.has(componentKey) &&
          !['onClick', 'to', 'href'].some((k) => a.has(k)) &&
          el.openingElement.attributes.some((x) => x.type === 'JSXSpreadAttribute' && x.argument.type === 'Identifier' && path.scope.getBinding(x.argument.name)?.kind === 'param')
        )
          return;
        const loc = el.loc?.start ?? { line: 0, column: 0 };
        const hasHandlerAttr = [...a.keys()].some((k) => k === 'onClick' || k === 'onChange' || k === 'onSubmit' || k === 'onValueChange' || k === 'onCheckedChange' || k === 'onSelect');

        if (hasIgnoredAncestor(path, fn.node)) {
          if (hasHandlerAttr || INTERACTIVE_TAGS.has(written) || ROUTER_LINKS.has(written)) ignoredCount++;
          return;
        }

        const shared = sharedForms.has(el) ? forms.find((f) => f.usage === el) : undefined;
        // the <form> inside a shared form component: its usages are the forms
        if (written === 'form' && formWrappers.has(fn.node)) return;

        let tag = written;
        let kit: Forwarder | undefined;
        let link: string | undefined;
        let declFormKind: 'remix' | 'formik' | undefined;
        let extractedUiKit: ReturnType<typeof extractUiKitAction>;
        if (/^[A-Z]/.test(written) || written.includes('.')) {
          const uiCls = classifyUiKitElement(project, file, el, uiKitWrappers);
          // Triggers and menu items that pass attributes on are followed like any other component.
          const seen = components.forwarder(file, elName);
          if (uiCls && !seen?.trigger && !seen?.role) {
            extractedUiKit = extractUiKitAction(el, uiCls);
            if (extractedUiKit) {
              for (const sub of extractedUiKit.claimedElements) claimedUiKitElements.add(sub);
            }
          }
          if (!extractedUiKit) {
            declFormKind = routerForm(written, path.scope);
          }
          if (!extractedUiKit && !declFormKind) {
            const sym = !written.includes('.') ? project.resolveBinding(file, written) : undefined;
            let childKey: string | undefined;
            if (sym?.file) {
              childKey = `${sym.file}#${sym.name}`;
              const list = usages.get(childKey) ?? [];
              list.push({ parent: componentKey, el, key: mapKey(project, file, mod.code, path, fn.node, reachesDom) ?? callbackKey(file, mod.code, path, fn.node) });
              usages.set(childKey, list);
            }
            kit = components.forwarder(file, elName);
            link = kit ? kit.link : !written.includes('.') ? routerLink(written) : undefined;
            if (link) kit = undefined;
            if (!kit && !link && !shared) {
              const isFormikProvider = Boolean(sym && 'external' in sym && sym.external === 'formik' && sym.imported === 'Formik');
              if (!uiCls && !isFormikProvider && (a.has('onClick') || a.has('onSubmit'))) {
                pendingComponentClicks.push({
                  file,
                  loc,
                  element: written,
                  ...(childKey ? { childKey } : {}),
                  ...(sym && 'external' in sym && sym.external ? { external: true } : {}),
                });
              }
              return;
            }
            tag = shared ? 'form' : (kit?.tag ?? 'a');
          } else if (declFormKind) {
            tag = 'form';
          }
        }

        const role = stringAttr(a.get('role')) ?? kit?.role;
        const type = stringAttr(a.get('type')) ?? kit?.type;
        const spread = el.openingElement.attributes.some((x) => x.type === 'JSXSpreadAttribute') ? spreadHandlers(path) : undefined;
        const on = (name: string): t.Node | undefined =>
          handlerExpr(a.get(name)) ?? spread?.get(name) ?? (name === 'onClick' && kit?.role === 'menuitem' ? handlerExpr(a.get('onSelect')) : undefined);
        /** data-frontdoor-tool="name": always a tool, with that name. */
        const forced = stringAttr(a.get('data-frontdoor-tool'));
        const insideForm = hasEnclosingForm(path, fn.node, sharedForms, (w, sc) => Boolean(routerForm(w, sc)));
        /** Opens a pop-up and does nothing else. With a handler of its own it is a click like any other. */
        const opener = !extractedUiKit && !on('onClick') && tag !== 'form' && !link && (kit?.trigger || (INTERACTIVE_TAGS.has(tag) && components.isTriggerButton(file, path)));
        if (kit && a.has('asChild') && !on('onClick')) {
          // `<DialogTrigger asChild><Button>`: the child is the button, unless it is something we can't see into
          const child = el.children.find((c) => c.type !== 'JSXText' || c.value.trim());
          const childTag = child?.type === 'JSXElement' ? tagName(child) : undefined;
          if (!opener || child?.type !== 'JSXElement' || (childTag && (INTERACTIVE_TAGS.has(childTag) || kitOf(childTag) || routerLink(childTag)))) return;
        }
        let kind: ActionKind;
        let handler: t.Node | undefined;
        let target: LinkTarget | undefined;
        /** A clickable element with no interactive tag or role (`<div onClick>` swatch). */
        let roleless = false;
        let tanstackNav: LinkTarget | undefined;
        if (extractedUiKit) {
          kind = extractedUiKit.actionKind;
          handler = extractedUiKit.handler;
        } else if (!on('onClick') && (target = link ? (linkTarget(project, file, el, 'to', path.scope) ?? linkTarget(project, file, el, 'href', path.scope)) : tag === 'a' && !kit ? linkTarget(project, file, el, 'href', path.scope) : undefined)) {
          kind = 'navigate';
        } else if (link) {
          // a router link with its own onClick (or no followable destination) is a plain click
          if (!on('onClick') && (a.has('to') || a.has('href')) && mapKey(project, file, mod.code, path, fn.node, reachesDom)) {
            // one link per item of a menu: the page knows where each goes, and the key says which
            kind = 'navigate';
          } else if (!on('onClick')) {
            rawMisses.push({ file, line: loc.line, column: loc.column, element: written, reason: 'computed or dynamic router link target' });
            return;
          } else {
            kind = 'click';
            handler = on('onClick');
          }
        } else if (tag === 'form') {
          const submitHandler = shared?.submitHandler ?? on('onSubmit') ?? handlerExpr(a.get('action'));
          if (!submitHandler && !declFormKind) {
            rawMisses.push({ file, line: loc.line, column: loc.column, element: written, reason: '<form> without onSubmit handler' });
            return;
          }
          kind = 'submit';
          handler = submitHandler;
        } else if (on('onClick') && (tanstackNav = tanstackNavigateTarget(on('onClick')))) {
          kind = 'navigate';
          target = tanstackNav;
        } else if (on('onClick') && (INTERACTIVE_TAGS.has(tag) || (role !== undefined && INTERACTIVE_ROLES.has(role)))) {
          kind = 'click';
          handler = on('onClick');
        } else if (on('onChange') && VALUE_TAGS.has(tag) && !(role === 'combobox' && insideForm) && !(type && NON_VALUE_INPUTS.has(type))) {
          // A typeahead's text box inside a form is filled through its form; standalone comboboxes get an input tool.
          kind = 'input';
          handler = on('onChange');
        } else if (opener) {
          kind = 'click';
        } else if (on('onClick') && !kit && /^[a-z]/.test(tag) && (forced || !hasInteractiveDescendant(el))) {
          // Wrappers and backdrops contain the real controls; a swatch or tile does not.
          kind = 'click';
          handler = on('onClick');
          roleless = !forced;
        } else {
          if (tag === 'button' && !on('onClick') && !(a.has('form') && type === 'submit') && !(insideForm && (type === undefined || type === 'submit')) && attrValue(a.get('disabled')) !== true) {
            rawMisses.push({ file, line: loc.line, column: loc.column, element: written, reason: '<button> without onClick handler or enclosing form' });
          }
          return;
        }
        if (kind !== 'navigate' && !opener && !declFormKind && !extractedUiKit && (!handler || isEventPlumbing(handler))) return;
        if (extractedUiKit && handler && isEventPlumbing(handler)) return;
        if (kind === 'input' && insideForm && isFormLibraryField(path, handler, fn.node)) {
          coveredCount++;
          return;
        }

        let setters = setterCache.get(fn.node);
        if (!setters) {
          setters = localStateSetters(fn);
          setterCache.set(fn.node, setters);
        }
        settersByCompKey.set(componentKey, setters);

        const props = propNames(fn.node);
        const key = mapKey(project, file, mod.code, path, fn.node, reachesDom) ?? callbackKey(file, mod.code, path, fn.node);
        let inputSchema: ObjectJsonSchema = EMPTY_INPUT;
        let label: Label;
        let fallback: string;
        let btn: t.JSXElement | undefined;
        let control: Control | undefined;
        if (extractedUiKit) {
          control = extractedUiKit.control;
          inputSchema = extractedUiKit.inputSchema;
          label = extractedUiKit.label ? { text: extractedUiKit.label, dynamic: false } : controlLabel(path, fn, props, true);
          fallback = handlerName(extractedUiKit.handler) ?? extractedUiKit.fallbackName;
        } else if (kind === 'submit') {
          const call = handler ? unwrapExpression(handler) : undefined;
          let form = shared;
          if (!form && call)
            form = forms.find((f) => f.componentNode === fn.node && f.file === file && exprCallsHandleSubmit(call, f.handleSubmit));
          if (!form) {
            // Check enclosing `<Formik>` JSX ancestor
            for (let anc: NodePath | null = path.parentPath; anc && anc.node !== fn.node; anc = anc.parentPath) {
              if (anc.isJSXElement()) {
                const hit = forms.find((f) => f.formikElement === anc.node);
                if (hit) {
                  form = hit;
                  break;
                }
              }
            }
          }
          if (form) inputSchema = form.schema as ObjectJsonSchema;
          else inputSchema = extractPlainFormSchema(project, file, path, kitOf);
          const formId = stringAttr(a.get('id'));
          btn = submitButton(el, kitOf) ?? (formId ? outsideSubmitButton(fn, formId) : undefined);
          label = btn ? labelOf(btn, props, !!(tagName(btn) && /^[A-Z]/.test(tagName(btn)!))) : { dynamic: false };
          if (!label.text) label = namingAttr(el, props) ?? (role === 'search' ? { text: 'Search', dynamic: false } : label);
          // "Submit" on every form of the app: the id says which one this is
          if (shared && formId && hasWord(formId) && (!label.text || GENERIC_SUBMIT.test(label.text))) label = { text: toToolName(formId).replace(/_/g, ' '), dynamic: false };
          const submitCbNode = shared ? handler : call?.type === 'CallExpression' && form ? (call.arguments[0] ?? form.submitHandler) : (form?.submitHandler ?? handler);
          fallback = handlerName(submitCbNode) ?? (role === 'search' ? 'search' : `${component}_submit`);
        } else if (kind === 'navigate') {
          label = labelOf(el, props, false);
          const matchedPath = target?.dynamic ? routePath(target.path, routes) : target?.path;
          const matchedRoute = routes.find((r) => r.route.path === matchedPath) as TanStackExtractedRoute | undefined;
          if (matchedRoute?.searchSchema?.properties && Object.keys(matchedRoute.searchSchema.properties).length > 0) {
            inputSchema = {
              type: 'object',
              properties: { ...matchedRoute.searchSchema.properties },
              additionalProperties: false,
            };
          }
          const last = target?.path.split(/[?#]/)[0]!.split('/').filter((s) => s && !s.startsWith(':')).pop();
          fallback = last ?? 'home';
        } else if (kind === 'click') {
          label = labelOf(el, props, !!kit);
          if (key && label.dynamic && label.text && /\bno\s+\w+\s+yet\b/i.test(label.text)) {
            label = { dynamic: true };
          }
          fallback = handlerName(handler) ?? `${component}_${tag}`;
          if (!label.text && (opener || a.has('aria-haspopup') || a.has('aria-expanded') || /^set_?(open|show|visible|expanded)/i.test(toToolName(fallback)))) {
            const opener = derivePopoverOpenerName(fn, component, el);
            if (opener) fallback = opener;
          }
          // A role-less element is a tool only when it says what it does or is one option in a list.
          if (roleless && !key && !(label.text && !label.dynamic)) {
            rawMisses.push({ file, line: loc.line, column: loc.column, element: written, reason: `onClick on <${tag}> without role, accessible label, or list key` });
            return;
          }
        } else {
          control = controlOf(tag, type, role);
          inputSchema = controlSchema(control, el);
          label = controlLabel(path, fn, props, !!kit);
          fallback = handlerName(handler) ?? `${component}_${tag}`;
        }

        coveredCount++;

        // Name: what users read; for list items whose text is all data, the list; then the handler.
        const verb = control ? CONTROL_VERB[control] : kind === 'navigate' ? 'go_to' : undefined;
        const fromList = key?.list && hasWord(singular(key.list)) ? singular(key.list) : undefined;
        const groupName = control === 'radio' ? stringAttr(a.get('name')) : undefined;
        const continueWithList =
          kind === 'click' &&
          label.dynamic &&
          !!key &&
          !!fromList &&
          !label.prop &&
          /^continue\s+with\b/i.test((label.text ?? '').trim());
        let base: string;
        let described = label.text;
        if (forced && hasWord(forced)) {
          base = toToolName(forced);
        } else if (continueWithList) {
          base = `choose_${fromList}`;
          described = undefined;
        } else if (label.text && !(label.dynamic && key && fromList && !label.prop && !hasWord(label.text.replace(/\b(from|to|at|for|of|per|only)\b/gi, '')))) {
          base = toToolName(label.text);
        } else if (roleless && key && fromList) {
          // swatches and tiles: one option out of the mapped list
          base = `choose_${fromList}`;
          described = undefined;
        } else if (groupName) {
          base = toToolName(groupName);
          described = groupName;
        } else if (fromList && key && (verb || GENERIC_HANDLERS.has(toToolName(fallback)) || /^set_?(who|active|selected|current|tab|slice)$/i.test(toToolName(fallback)))) {
          // controls and generic handlers (`() => navigate(…)` / `() => setWho(i)`): name after the list
          base = verb ? fromList : GENERIC_HANDLERS.has(toToolName(fallback)) ? `select_${fromList}` : `choose_${fromList}`;
          described = undefined;
        } else {
          base = toToolName(stringAttr(a.get('name')) ?? '') || toToolName(fallback);
          described = label.text;
        }
        // opening the pop-up is a step of its own: "open_delete_trip" shows it, "delete_trip" is the button inside
        if (opener && !forced && !/^(open|show|toggle|view|close)(_|$)/.test(base)) base = `open_${base}`;
        if (verb && !forced && !base.startsWith(`${verb}_`)) base = `${verb}_${base}`;

        let rails: Guardrails = { confirm: false };
        let autoGuard: string | undefined;
        const explicit = explicitConfirm(el, btn);
        if (explicit) rails = explicit;
        else if (explicit === undefined && !opener && kind !== 'input' && kind !== 'navigate') {
          autoGuard = riskOf(label.text, base, [el, btn], inputSchema);
          if (autoGuard) rails = { confirm: true };
        }

        const isStateOpener = kind === 'click' && (Boolean(extractedUiKit?.opensDialog) || isStateOpenerHandler(handler, setters, path.scope));
        const calledProp = kind === 'click' ? extractCalledProp(handler, props) : undefined;
        let inDialog = false;
        let inNav = false;
        for (let anc: NodePath | null = path.parentPath; anc && anc.node !== fn.node; anc = anc.parentPath) {
          if (anc.isJSXElement()) {
            const at = tagName(anc.node);
            const ar = stringAttr(attrs(anc.node).get('role'));
            // A kit's trigger sits inside `<Dialog>`, but next to its content, not in it.
            if (!opener && !extractedUiKit?.opensDialog && ((at && DIALOG_BODY.test(at)) || ar === 'dialog' || ar === 'alertdialog')) {
              inDialog = true;
            }
            if (at === 'nav' || ar === 'navigation') {
              inNav = true;
            }
          }
        }

        const injectTargetEl = extractedUiKit?.injectEl ?? el;
        const canInjectDom = Boolean(extractedUiKit) || reachesDom(written);
        const selfKey: KeyInfo | undefined = !key && label.prop && canInjectDom ? { file, src: label.prop, pos: injectTargetEl.openingElement.name.end!, prop: props.get(label.prop) ?? label.prop } : undefined;
        const computedLinkRank = (link === 'NavLink' || inNav ? 2 : 1) + (label.text && !label.dynamic ? 2 : 0);

        const rawEntry: RawAction = {
          file,
          component,
          componentKey,
          kind,
          ...(control ? { control } : {}),
          baseName: base,
          label: described,
          tag,
          el,
          ...(extractedUiKit ? { injectEl: injectTargetEl } : {}),
          guardrails: rails,
          ...(autoGuard ? { autoGuard } : {}),
          ...(explicit ? { explicitGuard: true } : {}),
          ...(opener ? { opener } : {}),
          ...(components.inOverlay(file, path, fn.node) && !opener ? { inOverlay: true } : {}),
          ...(isStateOpener ? { isStateOpener: true } : {}),
          ...(calledProp ? { calledProp } : {}),
          ...(inDialog ? { inDialog: true } : {}),
          inputSchema,
          key: key ?? selfKey,
          props: new Map([...props].map(([local, prop]) => [prop, local])),
          ...(shared || canInjectDom ? { domPos: injectTargetEl.openingElement.name.end! } : {}),
          loc,
          ...(target ? { target: target.dynamic ? { ...target, path: routePath(target.path, routes) } : target, linkRank: computedLinkRank } : {}),
        };
        raws.push(rawEntry);
        if (kind === 'submit' && !on('onSubmit') && handlerExpr(a.get('action'))) {
          pendingServerActions.push({
            raw: rawEntry,
            file,
            actionExpr: handlerExpr(a.get('action'))!,
            formPath: path,
            kitOf,
            explicitGuardSet: explicit,
            ...(btn ? { btn } : {}),
            ...(label.text ? { rawLabelText: label.text } : {}),
            useActionNameAsBase: !(forced && hasWord(forced)) && !label.text && !stringAttr(a.get('name')),
          });
        } else if (kind === 'submit' && declFormKind === 'remix') {
          pendingRemixForms.push({
            raw: rawEntry,
            file,
            ...(stringAttr(a.get('action')) ? { actionAttr: stringAttr(a.get('action')) } : {}),
            plainSchema: inputSchema,
            explicitGuardSet: explicit,
            ...(btn ? { btn } : {}),
            ...(label.text ? { rawLabelText: label.text } : {}),
          });
        }
      },
    });
  }

  if (pendingServerActions.length > 0) {
    await Promise.all(
      pendingServerActions.map(async (item) => {
        const resolved = await extractServerActionForm(project, item.file, item.actionExpr, item.formPath, item.kitOf);
        item.raw.inputSchema = withoutHiddenFields(resolved.schema, item.raw.el);
        if (item.useActionNameAsBase && resolved.actionName) {
          item.raw.baseName = toToolName(resolved.actionName);
        }
        if (item.explicitGuardSet === undefined) {
          const nextAuto = riskOf(item.rawLabelText, item.raw.baseName, [item.raw.el, item.btn], item.raw.inputSchema);
          if (nextAuto) {
            item.raw.autoGuard = nextAuto;
            item.raw.guardrails = { confirm: true };
          }
        }
      }),
    );
  }

  if (pendingRemixForms.length > 0) {
    await Promise.all(
      pendingRemixForms.map(async (item) => {
        const routeActionSchema = await extractRemixRouteActionSchema(project, item.file, item.actionAttr, routes);
        if (routeActionSchema) {
          const mergedProps: Record<string, JsonSchema> = { ...(routeActionSchema.properties ?? {}) };
          for (const [k, pProp] of Object.entries(item.plainSchema.properties ?? {})) {
            if (mergedProps[k] && pProp && typeof pProp === 'object' && pProp.description && !mergedProps[k]!.description) {
              mergedProps[k] = { ...mergedProps[k]!, description: pProp.description };
            }
          }
          item.raw.inputSchema = withoutHiddenFields({ ...routeActionSchema, properties: mergedProps }, item.raw.el);
          if (item.explicitGuardSet === undefined) {
            const nextAuto = riskOf(item.rawLabelText, item.raw.baseName, [item.raw.el, item.btn], item.raw.inputSchema);
            if (nextAuto) {
              item.raw.autoGuard = nextAuto;
              item.raw.guardrails = { confirm: true };
            }
          }
        }
      }),
    );
  }

  // Flag external or zero-tool custom components that received an onClick/onSubmit prop directly.
  const componentsWithActions = new Set<string>(raws.map((r) => r.componentKey));
  for (let round = 0; round < 3; round++) {
    for (const [childKey, list] of usages) {
      if (componentsWithActions.has(childKey)) {
        for (const u of list) componentsWithActions.add(u.parent);
      }
    }
  }
  for (const item of pendingComponentClicks) {
    if (item.external || (item.childKey && !componentsWithActions.has(item.childKey))) {
      rawMisses.push({
        file: item.file,
        line: item.loc.line,
        column: item.loc.column,
        element: item.element,
        reason: `handler on <${item.element}> does not forward props to a DOM element`,
      });
    }
  }

  // --- routes per component (direct route chain + usage graph) ---
  const routeById = new Map<string, RouteIR>(routes.map((r) => [r.route.id, r.route]));
  const routesFor = (key: string, seen = new Set<string>()): Set<string> => {
    const out = new Set<string>();
    if (seen.has(key)) return out;
    seen.add(key);
    for (const r of routes) if (r.components.some((c) => `${c.file}#${c.name}` === key)) out.add(r.route.id);
    for (const u of usages.get(key) ?? []) for (const id of routesFor(u.parent, seen)) out.add(id);
    return out;
  };

  /** Where an action is available: one route, or every page (undefined) when it shows up on several. */
  const routeOf = (keys: string[]): string | undefined => {
    const ids = new Set<string>();
    for (const k of keys) {
      const rs = routesFor(k);
      if (rs.size !== 1) return undefined;
      ids.add([...rs][0]!);
    }
    return ids.size === 1 ? [...ids][0] : undefined;
  };

  // Links to the same fixed place (logo + "Home", header + user menu) are one tool:
  // every copy carries the same data-fd-id, and the runtime clicks whichever is on the page.
  const byTarget = new Map<string, RawAction>();
  const merged: RawAction[] = [];
  for (const raw of raws) {
    if (raw.kind !== 'navigate' || raw.key || !raw.target || raw.target.dynamic || raw.explicitGuard) {
      merged.push(raw);
      continue;
    }
    const first = byTarget.get(raw.target.path);
    if (!first) {
      byTarget.set(raw.target!.path, raw);
      merged.push(raw);
      continue;
    }
    first.aliases = [...(first.aliases ?? []), { file: raw.file, el: raw.el, componentKey: raw.componentKey }];
    // a NavLink ("Home") names the destination better than a logo link ("Acme")
    if ((raw.linkRank ?? 0) > (first.linkRank ?? 0)) Object.assign(first, { baseName: raw.baseName, label: raw.label, linkRank: raw.linkRank });
  }
  raws.length = 0;
  raws.push(...merged);

  // Card fields alone don't make a form the money moment when the page already guards
  // one explicitly (enter card → review → "Confirm and pay"): don't ask twice.
  const guardedRoutes = new Set(raws.filter((r) => r.explicitGuard).flatMap((r) => [...routesFor(r.componentKey)]));
  for (const raw of raws) {
    if (!raw.autoGuard?.startsWith(PAYMENT_REASON)) continue;
    if ([...routesFor(raw.componentKey)].some((id) => guardedRoutes.has(id))) {
      raw.autoGuard = undefined;
      raw.guardrails = { confirm: false };
    }
  }

  // Don't auto-guard an opener button whose handler only flips local state to open
  // the app's own confirmation dialog when that dialog (child component or inline dialog)
  // already contains a confirm-guarded action. Explicit data-frontdoor-confirm is untouched.
  const parentToChildren = new Map<string, Set<string>>();
  for (const [childKey, list] of usages) {
    for (const u of list) {
      let set = parentToChildren.get(u.parent);
      if (!set) {
        set = new Set();
        parentToChildren.set(u.parent, set);
      }
      set.add(childKey);
    }
  }
  const hasGuardedDescendantOrDialog = (compKey: string, self: RawAction): boolean => {
    if (raws.some((other) => other !== self && other.componentKey === compKey && other.inDialog && other.guardrails.confirm)) {
      return true;
    }
    const queue = [...(parentToChildren.get(compKey) ?? [])];
    const visited = new Set<string>([compKey]);
    while (queue.length) {
      const cur = queue.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      if (raws.some((other) => other.componentKey === cur && other.guardrails.confirm)) return true;
      for (const next of parentToChildren.get(cur) ?? []) queue.push(next);
    }
    return false;
  };
  for (const raw of raws) {
    if (!raw.autoGuard || raw.explicitGuard || raw.inDialog) continue;
    if (raw.isStateOpener && hasGuardedDescendantOrDialog(raw.componentKey, raw)) {
      raw.autoGuard = undefined;
      raw.guardrails = { confirm: false };
      continue;
    }
    if (raw.calledProp) {
      const parentUsages = usages.get(raw.componentKey) ?? [];
      if (
        parentUsages.length > 0 &&
        parentUsages.every((u) => isParentSetterProp(handlerExpr(attrs(u.el).get(raw.calledProp!)), settersByCompKey.get(u.parent)) && hasGuardedDescendantOrDialog(u.parent, raw))
      ) {
        raw.autoGuard = undefined;
        raw.guardrails = { confirm: false };
      }
    }
  }

  // Disambiguate colliding baseNames across different components using component context
  // (e.g. `back_from_seats` vs `back_from_extras`, `cancel_trip_trips` vs `cancel_trip_trip_detail`)
  // rather than opaque `_2` / `_3` suffixes. Identical buttons inside the same component still use `_2`.
  const byBase = new Map<string, RawAction[]>();
  for (const raw of raws) {
    const list = byBase.get(raw.baseName) ?? [];
    list.push(raw);
    byBase.set(raw.baseName, list);
  }
  const chosenBase = new Map<RawAction, string>();
  for (const [base, group] of byBase) {
    const distinctComponents = new Set(group.map((r) => r.componentKey));
    if (group.length > 1 && distinctComponents.size > 1) {
      for (const r of group) {
        const ctx = componentContextSlug(r.component);
        if (!ctx || base === ctx || base.endsWith(`_${ctx}`)) {
          chosenBase.set(r, base);
        } else if (base === 'back') {
          chosenBase.set(r, `back_from_${ctx}`);
        } else {
          chosenBase.set(r, `${base}_${ctx}`);
        }
      }
    } else {
      for (const r of group) chosenBase.set(r, base);
    }
  }

  // --- names, ids, schemas ---
  const used = new Map<string, number>();
  const ordinals = new Map<string, number>();
  const bindingIds = new Set<string>();
  const injections: Injection[] = [...formWrappers.values()].flatMap((w) => w.injections);
  const keyInjected = new Set<string>();
  const actions: ExtractedAction[] = [];

  for (const raw of raws) {
    const candidateName = chosenBase.get(raw) ?? raw.baseName;
    const n = (used.get(candidateName) ?? 0) + 1;
    used.set(candidateName, n);
    const name = n === 1 ? candidateName : `${candidateName}_${n}`;

    const rel = posix.relative(root, raw.file);
    const ordKey = `${rel}|${raw.component}|${raw.baseName}|${raw.tag}`;
    const ord = (ordinals.get(ordKey) ?? 0) + 1;
    ordinals.set(ordKey, ord);
    let bindingId = `fd-${fnv1a(`${ordKey}|${ord}`).toString(36).padStart(6, '0').slice(0, 6)}`;
    while (bindingIds.has(bindingId)) bindingId = `fd-${fnv1a(bindingId).toString(36).padStart(6, '0').slice(0, 6)}`;
    bindingIds.add(bindingId);
    injections.push({ file: raw.file, pos: (raw.injectEl ?? raw.el).openingElement.name.end!, attr: `data-fd-id="${bindingId}"` });
    for (const alias of raw.aliases ?? []) injections.push({ file: alias.file, pos: alias.el.openingElement.name.end!, attr: `data-fd-id="${bindingId}"` });

    let key = raw.key;
    // <Card key={b.id}> that doesn't pass props on: put the key on the action element,
    // which sits inside the same map callback, so `b` is in scope there too.
    if (key && key.pos === undefined && key.src !== 'index' && (key.param || key.callback) && key.file === raw.file && raw.domPos !== undefined) key = { ...key, pos: raw.domPos };
    if (!key) {
      const usage = usages.get(raw.componentKey)?.find((u) => u.key);
      key = usage?.key && carryKey(project, usage, raw);
    }
    if (key && raw.inOverlay && raw.domPos !== undefined && (key.pos !== raw.domPos || key.file !== raw.file)) {
      // the pop-up is rendered outside the keyed row, so its elements need the key themselves
      const usage = usages.get(raw.componentKey)?.find((u) => u.key);
      const own = raw.key ? raw.key : usage && carryKey(project, usage, raw, true);
      if (own && own.src !== 'index' && own.file === raw.file) injections.push({ file: raw.file, pos: raw.domPos, attr: `data-fd-key={String(${own.src})}` });
    }
    if (key?.prop) {
      // values: the static prop on every usage (<Stepper label="adults" />)
      const vs = (usages.get(raw.componentKey) ?? []).map((u) => stringAttr(attrs(u.el).get(key!.prop!)));
      key = { ...key, ...(vs.length && vs.every((v) => v !== undefined) ? { values: [...new Set(vs as string[])] } : {}) };
    }
    if (key?.pos !== undefined && !keyInjected.has(`${key.file}:${key.pos}`)) {
      keyInjected.add(`${key.file}:${key.pos}`);
      injections.push({ file: key.file, pos: key.pos, attr: `data-fd-key={String(${key.src})}` });
    }

    let inputSchema = raw.inputSchema;
    if (key) {
      const keySchema: JsonSchema = {
        type: 'string',
        description: key.prop
          ? `Which ${key.prop} to act on (listed in the page state).`
          : key.pos !== undefined
            ? 'Key of the list item to act on (listed in the page state).'
            : 'Zero-based index of the list item to act on.',
        ...(key.values ? { enum: key.values } : {}),
      };
      const props = inputSchema.properties ?? {};
      inputSchema = {
        ...inputSchema,
        type: 'object',
        properties: { ...props, key: keySchema },
        required: [...(((inputSchema as { required?: string[] }).required ?? []) as string[]).filter((r) => r !== 'key'), 'key'],
        additionalProperties: false,
      };
    }

    const routeId = routeOf([raw.componentKey, ...(raw.aliases ?? []).map((x) => x.componentKey)]);
    const where =routeId ? ` on ${routeById.get(routeId)?.path ?? routeId}` : '';
    const listItem = !raw.label && key?.list ? singular(key.list).replace(/_/g, ' ') : undefined;
    const what = raw.label ? `"${raw.label}"` : listItem ? `a ${listItem}` : `the ${raw.tag} (${raw.component})`;
    const listPart = key && !listItem ? ` for one ${key.prop ? key.prop : 'list item'}${key.values ? ` (key: ${key.values.join(' | ')})` : ''}` : key?.values ? ` (key: ${key.values.join(' | ')})` : '';
    const description =
      raw.kind === 'navigate'
        ? `Go to ${what}${listPart}${raw.target ? ` (${raw.target.path})` : ''}${where}.`
        : raw.kind === 'submit'
        ? `Fill in and submit the ${what} form${where}.`
        : raw.kind === 'input'
          ? `${raw.control === 'checkbox' ? 'Check or uncheck' : raw.control === 'radio' ? 'Choose' : 'Set'} ${what}${listPart}${where}.`
          : raw.opener && raw.label && !/^(open|show|toggle|view|close)\b/i.test(raw.label)
            ? `Open ${what}${listPart}${where}.`
            : raw.baseName.startsWith('choose_')
            ? `Choose ${what}${listPart}${where}.`
            : `Click ${what}${listPart}${where}.`;

    actions.push({
      file: raw.file,
      ...(key && !key.prop ? { repeated: key.values ? { keyValues: key.values } : {} } : {}),
      ...(raw.autoGuard ? { autoGuard: raw.autoGuard } : {}),
      action: {
        id: `action:${name}`,
        name,
        description,
        kind: raw.kind,
        ...(routeId ? { routeId } : {}),
        component: raw.component,
        bindingId,
        inputSchema,
        guardrails: raw.guardrails,
        ...(raw.target ? { target: raw.target.path } : {}),
        source: { file: raw.file, line: raw.loc.line, column: raw.loc.column },
      },
    });
  }

  return { actions, injections, routes, forms, coverage: { covered: coveredCount, ignored: ignoredCount, misses: rawMisses } };
}

/**
 * A component rendered once per list item (`offers.map((o) => <OfferCard key={o.id} offer={o} />)`)
 * has no list key in its own DOM. Carry it in through the prop the item is passed as
 * (`data-fd-key={String(offer.id)}` on the action element inside OfferCard).
 */
function carryKey(project: Project, usage: Usage, raw: RawAction, evenIfPlaced = false): KeyInfo {
  const key = usage.key!;
  if ((key.pos !== undefined && !evenIfPlaced) || raw.domPos === undefined) return key;
  const code = project.modules.get(key.file)?.code ?? '';
  // `key={o.id || index}`: the id is what the component gets
  const src = key.src.replace(/\s+/g, '').split(/\|\||\?\?/)[0]!;
  const rest = key.param ? new RegExp(`^${key.param}((?:\\.[A-Za-z_$][\\w$]*)*)$`).exec(src)?.[1] : undefined;
  for (const a of usage.el.openingElement.attributes) {
    if (a.type !== 'JSXAttribute' || a.name.type !== 'JSXIdentifier') continue;
    const e = handlerExpr(a);
    const local = raw.props.get(a.name.name);
    if (!local || !e) continue;
    const carried = { ...key, file: raw.file, pos: raw.domPos };
    // <OfferCard offer={o}/> → offer.id, <RemoveOffer id={o.id}/> → id
    if (rest !== undefined && key.param === code.slice(e.start!, e.end!)) return { ...carried, src: `${local}${rest}` };
    if (code.slice(e.start!, e.end!).replace(/\s+/g, '') === src) return { ...carried, src: local };
  }
  return key;
}
