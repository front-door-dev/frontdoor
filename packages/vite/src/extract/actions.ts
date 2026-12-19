import { posix } from 'node:path';
import type { NodePath } from '@babel/traverse';
import type * as t from '@babel/types';
import type { ActionIR, ActionKind, Guardrails, JsonSchema, JsonValue, ObjectJsonSchema, RouteIR } from '@front-door/core';
import { literal } from '../ast/literal';
import { unwrapExpression, type Project } from '../ast/project';
import { traverse } from '../ast/traverse';
import { toPosix } from '../files';
import { componentName, enclosingComponent, extractForms, type ExtractedForm } from './forms';
import { extractRoutes, type ExtractedRoute } from './routes';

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
}

const INTERACTIVE_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea', 'summary', 'option']);
const INTERACTIVE_ROLES = new Set(['button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'option', 'checkbox', 'radio', 'switch', 'treeitem']);
/** Elements whose onChange makes them a settable control. */
const VALUE_TAGS = new Set(['input', 'select', 'textarea']);
const NON_VALUE_INPUTS = new Set(['submit', 'button', 'reset', 'hidden', 'file', 'image']);
/** Handler names that say nothing about what the element does. */
const GENERIC_HANDLERS = new Set(['navigate', 'push', 'replace', 'go', 'click', 'handler', 'callback', 'fn', 'cb', 'run', 'submit', 'change', 'update', 'open', 'close', 'toggle']);
const EMPTY_INPUT: ObjectJsonSchema = { type: 'object', properties: {}, additionalProperties: false };
/** Router link components that render an <a> and pass extra props (data-fd-id) through to it. */
const ROUTER_LINKS = new Set(['Link', 'NavLink']);
const ROUTER_PACKAGES = /^react-router(-dom)?$/;

/**
 * Words that mark an action with consequences a user would want to approve.
 * Navigation ("Continue to payment", "Checkout") deliberately does not match.
 */
const RISKY =
  /\b(pay|purchase|buy|place (an |my |the )?order|confirm (and )?(pay|purchase|order|payment|booking)|delete|cancel (my |this |the )?(trip|booking|order|subscription|account|reservation|flight|plan)|unsubscribe|send|transfer|withdraw|refund|deactivate|close (my |the )?account)\b/i;
const DANGER_VARIANTS = /^(danger|destructive|delete|critical)$/i;
const PAYMENT_REASON = 'it submits payment details';
const PAYMENT_FIELD = /^(card|cc)[-_]?(number|num|no)$|^(cvc|cvv|csc)$|^iban$|account[-_]?number|routing[-_]?number/i;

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
  /** JSX prop the key comes from (`aria-label={`Increase ${label}`}`): one tool, keyed by each usage's prop. */
  prop?: string;
}

/** A component that spreads its props onto one native interactive element (`<button {...props}>`). */
interface Forwarder {
  tag: string;
  type?: string;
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
  if (/(ss|sh|ch|x|z)es$/.test(n)) return n.slice(0, -2);
  if (/(ss|us)$/.test(n)) return n;
  return n.replace(/s$/, '');
}

function attrs(el: t.JSXElement): Map<string, t.JSXAttribute> {
  const m = new Map<string, t.JSXAttribute>();
  for (const a of el.openingElement.attributes) if (a.type === 'JSXAttribute' && a.name.type === 'JSXIdentifier') m.set(a.name.name, a);
  return m;
}

/** Static string value of an attribute, `true` for a bare attribute, undefined when dynamic. */
function attrValue(a: t.JSXAttribute | undefined): string | true | undefined {
  if (!a) return undefined;
  if (!a.value) return true;
  if (a.value.type === 'StringLiteral') return a.value.value;
  if (a.value.type === 'JSXExpressionContainer' && a.value.expression.type !== 'JSXEmptyExpression') {
    const e = unwrapExpression(a.value.expression);
    if (e.type === 'StringLiteral') return e.value;
    if (e.type === 'BooleanLiteral') return e.value ? true : undefined;
  }
  return undefined;
}

const stringAttr = (a: t.JSXAttribute | undefined): string | undefined => {
  const v = attrValue(a);
  return typeof v === 'string' ? v : undefined;
};

function numberAttr(a: t.JSXAttribute | undefined): number | undefined {
  if (!a?.value) return undefined;
  if (a.value.type === 'StringLiteral') {
    const n = Number(a.value.value);
    return a.value.value.trim() && Number.isFinite(n) ? n : undefined;
  }
  if (a.value.type === 'JSXExpressionContainer' && a.value.expression.type !== 'JSXEmptyExpression') {
    const e = unwrapExpression(a.value.expression);
    if (e.type === 'NumericLiteral') return e.value;
    if (e.type === 'UnaryExpression' && e.operator === '-' && e.argument.type === 'NumericLiteral') return -e.argument.value;
  }
  return undefined;
}

const isBusyText = (s: string) => /(…|\.\.\.)$/.test(s.trim());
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

/** Local prop names of a component (`function C({ label, size: s })` → label→label, s→size). */
function propNames(fn: t.Node): Map<string, string> {
  const out = new Map<string, string>();
  const p = (fn as t.Function).params?.[0];
  if (p?.type !== 'ObjectPattern') return out;
  for (const prop of p.properties) {
    if (prop.type !== 'ObjectProperty' || prop.key.type !== 'Identifier') continue;
    const v = prop.value.type === 'AssignmentPattern' ? prop.value.left : prop.value;
    if (v.type === 'Identifier') out.set(v.name, prop.key.name);
  }
  return out;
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

/** Name of the function a handler calls: onRefresh → "refresh", () => setCat(x) → "set_cat". */
function handlerName(e: t.Node | undefined): string | undefined {
  if (!e) return undefined;
  let n = unwrapExpression(e);
  if ((n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') && n.body) {
    let body: t.Node = n.body;
    if (body.type === 'BlockStatement') {
      const first = body.body[0];
      if (!first || first.type !== 'ExpressionStatement') return undefined;
      body = first.expression;
    }
    body = unwrapExpression(body);
    if (body.type === 'AwaitExpression') body = body.argument;
    if (body.type !== 'CallExpression') return undefined;
    n = body.callee;
  }
  if (n.type === 'CallExpression') n = n.callee;
  const raw = n.type === 'Identifier' ? n.name : n.type === 'MemberExpression' && n.property.type === 'Identifier' ? n.property.name : undefined;
  if (!raw) return undefined;
  const stripped = raw.replace(/^(on|handle)(?=[A-Z])/, '');
  return stripped.length ? stripped : raw;
}

/** `(e) => e.stopPropagation()` style handlers that only manage event flow. */
function isEventPlumbing(e: t.Node): boolean {
  const n = unwrapExpression(e);
  if (n.type !== 'ArrowFunctionExpression' && n.type !== 'FunctionExpression') return false;
  const stmts = n.body.type === 'BlockStatement' ? n.body.body.map((s) => (s.type === 'ExpressionStatement' ? s.expression : s)) : [n.body];
  return stmts.length > 0 && stmts.every((s) => s.type === 'CallExpression' && s.callee.type === 'MemberExpression' && s.callee.property.type === 'Identifier' && /^(stopPropagation|preventDefault)$/.test(s.callee.property.name));
}

function handlerExpr(a: t.JSXAttribute | undefined): t.Node | undefined {
  return a?.value?.type === 'JSXExpressionContainer' && a.value.expression.type !== 'JSXEmptyExpression' ? a.value.expression : undefined;
}

function tagName(el: t.JSXElement): string | undefined {
  const n = el.openingElement.name;
  return n.type === 'JSXIdentifier' ? n.name : undefined;
}

/** Name of the array being mapped: `DEALS` → "DEALS", `filters.airlines` → "airlines", `items.filter(…)` → "items". */
function listName(node: t.Node): string | undefined {
  const e = unwrapExpression(node);
  if (e.type === 'Identifier') return e.name;
  if (e.type === 'MemberExpression' && !e.computed && e.property.type === 'Identifier') return e.property.name;
  if (e.type === 'CallExpression' && e.callee.type === 'MemberExpression') {
    const obj = unwrapExpression(e.callee.object);
    if (obj.type === 'Identifier' && (obj.name === 'Object' || obj.name === 'Array')) return e.arguments[0] ? listName(e.arguments[0]) : undefined;
    return listName(obj);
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
        const list = listName(callee.object);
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

interface LinkTarget {
  path: string;
  /** Part of the path comes from data (`/trips/${t.ref}`). */
  dynamic: boolean;
}

/** Last name in an expression: `t.ref` → "ref", `id` → "id". */
function paramName(e: t.Node): string {
  const n = unwrapExpression(e);
  if (n.type === 'Identifier') return n.name;
  if (n.type === 'MemberExpression' && !n.computed && n.property.type === 'Identifier') return n.property.name;
  if (n.type === 'CallExpression') return paramName(n.arguments[0] ?? n.callee);
  return 'param';
}

/**
 * Where a link leads: `to="/trips"`, `to={`/trips/${t.ref}`}` (→ `/trips/:ref`), or an
 * in-app `href="/help"`. External, hash-only and computed destinations are not links we follow.
 */
function linkTarget(el: t.JSXElement, attr: 'to' | 'href'): LinkTarget | undefined {
  const a = attrs(el).get(attr);
  const isPath = (s: string) => s.startsWith('/') && !s.startsWith('//');
  const s = stringAttr(a);
  if (s !== undefined) return isPath(s) ? { path: s, dynamic: false } : undefined;
  const e = handlerExpr(a);
  const n = e && unwrapExpression(e);
  if (n?.type !== 'TemplateLiteral') return undefined;
  let path = n.quasis[0]?.value.cooked ?? '';
  n.expressions.forEach((x, i) => (path += `:${paramName(x)}${n.quasis[i + 1]?.value.cooked ?? ''}`));
  return isPath(path) ? { path, dynamic: n.expressions.length > 0 } : undefined;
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
        if ((tag === 'button' && (type === undefined || type === 'submit')) || (tag === 'input' && type === 'submit') || (kit?.tag === 'button' && type === 'submit')) found = c;
        else visit(c.children);
      } else if (c.type === 'JSXFragment') visit(c.children);
      else if (c.type === 'JSXExpressionContainer' && c.expression.type !== 'JSXEmptyExpression') {
        const e = unwrapExpression(c.expression);
        if (e.type === 'LogicalExpression' && (e.right.type === 'JSXElement' || e.right.type === 'JSXFragment')) visit([e.right]);
        if (e.type === 'ConditionalExpression') for (const b of [e.consequent, e.alternate]) if (b.type === 'JSXElement' || b.type === 'JSXFragment') visit([b]);
      }
    }
  };
  visit(form.children);
  return found;
}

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

/**
 * Components that spread their own props onto a native interactive element
 * (`const Button = (props) => <button {...props} />`). A usage like
 * `<Button onClick={…}>` is then an action, and attributes injected on the
 * usage (data-fd-id, data-fd-key) reach the DOM through the spread.
 */
function findForwarders(project: Project): Map<string, Forwarder> {
  const out = new Map<string, Forwarder>();
  for (let round = 0; round < 4; round++) {
    let changed = false;
    for (const [file, mod] of project.modules) {
      if (!mod.code.includes('{...')) continue;
      traverse(mod.ast, {
        JSXSpreadAttribute(path) {
          const arg = unwrapExpression(path.node.argument);
          if (arg.type !== 'Identifier') return;
          const binding = path.scope.getBinding(arg.name);
          if (binding?.kind !== 'param') return;
          const el = path.parentPath.parentPath?.node;
          if (el?.type !== 'JSXElement') return;
          const fn = enclosingComponent(path);
          if (!fn || binding.scope.block !== fn.node) return;
          const key = `${file}#${componentName(fn)}`;
          if (out.has(key)) return;
          const tag = tagName(el);
          if (!tag) return;
          let fwd: Forwarder | undefined;
          if (/^[A-Z]/.test(tag)) {
            const sym = project.resolveBinding(file, tag);
            fwd = sym?.file ? out.get(`${sym.file}#${sym.name}`) : undefined;
          } else if (INTERACTIVE_TAGS.has(tag)) {
            const type = stringAttr(attrs(el).get('type'));
            fwd = { tag, ...(type ? { type } : {}) };
          }
          if (fwd) {
            out.set(key, fwd);
            changed = true;
          }
        },
      });
    }
    if (!changed) break;
  }
  return out;
}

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
  guardrails: Guardrails;
  autoGuard?: string;
  /** data-frontdoor-confirm is on it (a guard, not an opt-out). */
  explicitGuard?: boolean;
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
  const forwarders = findForwarders(project);
  const raws: RawAction[] = [];
  /** child component key → usages from parents */
  const usages = new Map<string, Usage[]>();

  const files = [...project.modules.keys()].sort();
  for (const file of files) {
    const mod = project.modules.get(file)!;
    if (!/<[A-Za-z]/.test(mod.code)) continue;
    const kitOf = (tag: string): Forwarder | undefined => {
      const sym = project.resolveBinding(file, tag);
      return sym?.file ? forwarders.get(`${sym.file}#${sym.name}`) : undefined;
    };
    const routerLink = (tag: string): string | undefined => {
      const sym = project.resolveBinding(file, tag);
      return sym && 'external' in sym && sym.external && ROUTER_PACKAGES.test(sym.external) && sym.imported && ROUTER_LINKS.has(sym.imported) ? sym.imported : undefined;
    };
    const reachesDom = (tag: string) => /^[a-z]/.test(tag) || !!kitOf(tag) || !!routerLink(tag);
    traverse(mod.ast, {
      JSXElement: (path) => {
        const el = path.node;
        const written = tagName(el);
        if (!written) return;
        const fn = enclosingComponent(path);
        if (!fn) return;
        const component = componentName(fn)!;
        const componentKey = `${file}#${component}`;

        let tag = written;
        let kit: Forwarder | undefined;
        let link: string | undefined;
        if (/^[A-Z]/.test(written)) {
          const sym = project.resolveBinding(file, written);
          if (sym?.file) {
            const childKey = `${sym.file}#${sym.name}`;
            const list = usages.get(childKey) ?? [];
            list.push({ parent: componentKey, el, key: mapKey(project, file, mod.code, path, fn.node, reachesDom) });
            usages.set(childKey, list);
            kit = forwarders.get(childKey);
          }
          link = kit ? undefined : routerLink(written);
          if (!kit && !link) return;
          tag = kit?.tag ?? 'a';
        }

        const a = attrs(el);
        const role = stringAttr(a.get('role'));
        const type = stringAttr(a.get('type')) ?? kit?.type;
        let kind: ActionKind;
        let handler: t.Node | undefined;
        let target: LinkTarget | undefined;
        if (!handlerExpr(a.get('onClick')) && (target = link ? linkTarget(el, 'to') : tag === 'a' && !kit ? linkTarget(el, 'href') : undefined)) {
          kind = 'navigate';
        } else if (link) {
          // a router link with its own onClick (or no followable destination) is a plain click
          if (!handlerExpr(a.get('onClick'))) return;
          kind = 'click';
          handler = handlerExpr(a.get('onClick'));
        } else if (tag === 'form') {
          kind = 'submit';
          handler = handlerExpr(a.get('onSubmit'));
        } else if (handlerExpr(a.get('onClick')) && (INTERACTIVE_TAGS.has(tag) || (role !== undefined && INTERACTIVE_ROLES.has(role)))) {
          kind = 'click';
          handler = handlerExpr(a.get('onClick'));
        } else if (handlerExpr(a.get('onChange')) && VALUE_TAGS.has(tag) && role !== 'combobox' && !(type && NON_VALUE_INPUTS.has(type))) {
          // A typeahead's text box is filled through its form, not set on its own.
          kind = 'input';
          handler = handlerExpr(a.get('onChange'));
        } else return;
        if (kind !== 'navigate' && (!handler || isEventPlumbing(handler))) return;
        if (hasIgnoredAncestor(path, fn.node)) return;

        const props = propNames(fn.node);
        const key = mapKey(project, file, mod.code, path, fn.node, reachesDom);
        let inputSchema: ObjectJsonSchema = EMPTY_INPUT;
        let label: Label;
        let fallback: string;
        let btn: t.JSXElement | undefined;
        let control: Control | undefined;
        if (kind === 'submit') {
          const call = unwrapExpression(handler!);
          const form =
            call.type === 'CallExpression'
              ? forms.find((f) => f.componentNode === fn.node && f.file === file && (call.callee.type === 'Identifier' ? call.callee.name : call.callee.type === 'MemberExpression' && call.callee.object.type === 'Identifier' && call.callee.property.type === 'Identifier' ? `${call.callee.object.name}.${call.callee.property.name}` : '') === f.handleSubmit)
              : undefined;
          if (form) inputSchema = form.schema as ObjectJsonSchema;
          btn = submitButton(el, kitOf);
          label = btn ? labelOf(btn, props, !!(tagName(btn) && /^[A-Z]/.test(tagName(btn)!))) : { dynamic: false };
          if (!label.text) label = namingAttr(el, props) ?? label;
          fallback = handlerName(call.type === 'CallExpression' ? call.arguments[0] : handler) ?? `${component}_submit`;
        } else if (kind === 'navigate') {
          label = labelOf(el, props, false);
          const last = target!.path.split(/[?#]/)[0]!.split('/').filter((s) => s && !s.startsWith(':')).pop();
          fallback = last ?? 'home';
        } else if (kind === 'click') {
          label = labelOf(el, props, !!kit);
          fallback = handlerName(handler) ?? `${component}_${tag}`;
        } else {
          control = controlOf(tag, type, role);
          inputSchema = controlSchema(control, el);
          label = controlLabel(path, fn, props, !!kit);
          fallback = handlerName(handler) ?? `${component}_${tag}`;
        }

        // Name: what users read; for list items whose text is all data, the list; then the handler.
        const verb = control ? CONTROL_VERB[control] : kind === 'navigate' ? 'go_to' : undefined;
        const fromList = key?.list && hasWord(singular(key.list)) ? singular(key.list) : undefined;
        const groupName = control === 'radio' ? stringAttr(a.get('name')) : undefined;
        let base: string;
        let described = label.text;
        if (label.text && !(label.dynamic && key && fromList && !label.prop && !hasWord(label.text.replace(/\b(from|to|at|for|of|per|only)\b/gi, '')))) {
          base = toToolName(label.text);
        } else if (groupName) {
          base = toToolName(groupName);
          described = groupName;
        } else if (fromList && key && (verb || GENERIC_HANDLERS.has(toToolName(fallback)))) {
          // controls and generic handlers (`() => navigate(…)`): name after the list
          base = verb ? fromList : `select_${fromList}`;
          described = undefined;
        } else {
          base = toToolName(stringAttr(a.get('name')) ?? '') || toToolName(fallback);
          described = label.text;
        }
        if (verb && !base.startsWith(`${verb}_`)) base = `${verb}_${base}`;

        let rails: Guardrails = { confirm: false };
        let autoGuard: string | undefined;
        const explicit = explicitConfirm(el, btn);
        if (explicit) rails = explicit;
        else if (explicit === undefined && kind !== 'input' && kind !== 'navigate') {
          autoGuard = riskOf(label.text, base, [el, btn], inputSchema);
          if (autoGuard) rails = { confirm: true };
        }

        // A label like aria-label={`Increase ${label}`} names one tool keyed by that prop.
        const selfKey: KeyInfo | undefined = !key && label.prop && reachesDom(written) ? { file, src: label.prop, pos: el.openingElement.name.end!, prop: props.get(label.prop) ?? label.prop } : undefined;

        raws.push({
          file,
          component,
          componentKey,
          kind,
          ...(control ? { control } : {}),
          baseName: base,
          label: described,
          tag,
          el,
          guardrails: rails,
          ...(autoGuard ? { autoGuard } : {}),
          ...(explicit ? { explicitGuard: true } : {}),
          inputSchema,
          key: key ?? selfKey,
          props: new Map([...props].map(([local, prop]) => [prop, local])),
          ...(reachesDom(written) ? { domPos: el.openingElement.name.end! } : {}),
          loc: el.loc?.start ?? { line: 0, column: 0 },
          ...(target ? { target: target.dynamic ? { ...target, path: routePath(target.path, routes) } : target, linkRank: link === 'NavLink' ? 2 : 1 } : {}),
        });
      },
    });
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
    if (raw.kind !== 'navigate' || raw.key || raw.target!.dynamic || raw.explicitGuard) {
      merged.push(raw);
      continue;
    }
    const first = byTarget.get(raw.target!.path);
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

  // --- names, ids, schemas ---
  const used = new Map<string, number>();
  const ordinals = new Map<string, number>();
  const bindingIds = new Set<string>();
  const injections: Injection[] = [];
  const keyInjected = new Set<string>();
  const actions: ExtractedAction[] = [];

  for (const raw of raws) {
    const n = (used.get(raw.baseName) ?? 0) + 1;
    used.set(raw.baseName, n);
    const name = n === 1 ? raw.baseName : `${raw.baseName}_${n}`;

    const rel = posix.relative(root, raw.file);
    const ordKey = `${rel}|${raw.component}|${raw.baseName}|${raw.tag}`;
    const ord = (ordinals.get(ordKey) ?? 0) + 1;
    ordinals.set(ordKey, ord);
    let bindingId = `fd-${fnv1a(`${ordKey}|${ord}`).toString(36).padStart(6, '0').slice(0, 6)}`;
    while (bindingIds.has(bindingId)) bindingId = `fd-${fnv1a(bindingId).toString(36).padStart(6, '0').slice(0, 6)}`;
    bindingIds.add(bindingId);
    injections.push({ file: raw.file, pos: raw.el.openingElement.name.end!, attr: `data-fd-id="${bindingId}"` });
    for (const alias of raw.aliases ?? []) injections.push({ file: alias.file, pos: alias.el.openingElement.name.end!, attr: `data-fd-id="${bindingId}"` });

    let key = raw.key;
    // <Card key={b.id}> that doesn't pass props on: put the key on the action element,
    // which sits inside the same map callback, so `b` is in scope there too.
    if (key && key.pos === undefined && key.src !== 'index' && key.param && key.file === raw.file && raw.domPos !== undefined) key = { ...key, pos: raw.domPos };
    if (!key) {
      const usage = usages.get(raw.componentKey)?.find((u) => u.key);
      key = usage?.key && carryKey(usage, raw);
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
        ? `Go to ${what}${listPart} (${raw.target!.path})${where}.`
        : raw.kind === 'submit'
        ? `Fill in and submit the ${what} form${where}.`
        : raw.kind === 'input'
          ? `${raw.control === 'checkbox' ? 'Check or uncheck' : raw.control === 'radio' ? 'Choose' : 'Set'} ${what}${listPart}${where}.`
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

  return { actions, injections, routes, forms };
}

/**
 * A component rendered once per list item (`offers.map((o) => <OfferCard key={o.id} offer={o} />)`)
 * has no list key in its own DOM. Carry it in through the prop the item is passed as
 * (`data-fd-key={String(offer.id)}` on the action element inside OfferCard).
 */
function carryKey(usage: Usage, raw: RawAction): KeyInfo {
  const key = usage.key!;
  if (key.pos !== undefined || !key.param || raw.domPos === undefined) return key;
  const m = new RegExp(`^${key.param}((?:\\.[A-Za-z_$][\\w$]*)*)$`).exec(key.src.replace(/\s+/g, ''));
  if (!m) return key;
  for (const a of usage.el.openingElement.attributes) {
    if (a.type !== 'JSXAttribute' || a.name.type !== 'JSXIdentifier') continue;
    const e = handlerExpr(a);
    const local = raw.props.get(a.name.name);
    if (local && e && unwrapExpression(e).type === 'Identifier' && (unwrapExpression(e) as t.Identifier).name === key.param) {
      return { ...key, file: raw.file, src: `${local}${m[1]}`, pos: raw.domPos };
    }
  }
  return key;
}
