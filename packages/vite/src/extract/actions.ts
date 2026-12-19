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
}

export interface ActionsResult {
  actions: ExtractedAction[];
  injections: Injection[];
  routes: ExtractedRoute[];
  forms: ExtractedForm[];
}

const INTERACTIVE_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea', 'summary', 'option']);
const INTERACTIVE_ROLES = new Set(['button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'option', 'checkbox', 'radio', 'switch', 'treeitem']);
const EMPTY_INPUT: ObjectJsonSchema = { type: 'object', properties: {}, additionalProperties: false };

type JSXPath = NodePath<t.JSXElement>;

interface KeyInfo {
  file: string;
  src: string;
  values?: string[];
  /** Where to inject data-fd-key (only when the keyed element is a DOM element). */
  pos?: number;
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

const isBusyText = (s: string) => /(…|\.\.\.)$/.test(s.trim());

/** Static text of an expression inside JSX; picks the idle branch of `busy ? 'Saving…' : 'Save'`. */
function exprText(e: t.Node): string {
  const n = unwrapExpression(e);
  if (n.type === 'StringLiteral') return n.value;
  if (n.type === 'TemplateLiteral' && n.expressions.length === 0) return n.quasis[0]!.value.cooked ?? '';
  if (n.type === 'ConditionalExpression') {
    const a = exprText(n.consequent);
    const b = exprText(n.alternate);
    if (a && b) return isBusyText(a) && !isBusyText(b) ? b : a;
    return a || b;
  }
  if (n.type === 'LogicalExpression') return exprText(n.right);
  return '';
}

function jsxText(children: t.JSXElement['children']): string {
  const parts: string[] = [];
  for (const c of children) {
    if (c.type === 'JSXText') parts.push(c.value);
    else if (c.type === 'JSXExpressionContainer' && c.expression.type !== 'JSXEmptyExpression') parts.push(exprText(c.expression));
    else if (c.type === 'JSXElement' || c.type === 'JSXFragment') parts.push(jsxText(c.children));
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** Accessible-ish label of an element: aria-label, title, then visible static text. */
function labelOf(el: t.JSXElement): string | undefined {
  const a = attrs(el);
  for (const k of ['aria-label', 'title']) {
    const v = attrValue(a.get(k));
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  const text = jsxText(el.children);
  return /[A-Za-z0-9]/.test(text) ? text : undefined;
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

/** Nearest `.map(cb)` around `path` (inside the same component) and the key of the element cb returns. */
function mapKey(project: Project, file: string, code: string, path: NodePath, stopAt: t.Node): KeyInfo | undefined {
  let p: NodePath | null = path.parentPath;
  while (p && p.node !== stopAt) {
    if ((p.isArrowFunctionExpression() || p.isFunctionExpression()) && p.parentPath?.isCallExpression()) {
      const call = p.parentPath.node as t.CallExpression;
      const callee = call.callee;
      if (call.arguments[0] === p.node && callee.type === 'MemberExpression' && callee.property.type === 'Identifier' && /^(map|flatMap)$/.test(callee.property.name)) {
        const fn = p.node as t.ArrowFunctionExpression | t.FunctionExpression;
        let ret: t.Node | undefined = fn.body;
        if (ret.type === 'BlockStatement') ret = ret.body.find((s): s is t.ReturnStatement => s.type === 'ReturnStatement')?.argument ?? undefined;
        ret = ret ? unwrapExpression(ret) : undefined;
        if (ret?.type !== 'JSXElement') return { file, src: 'index' };
        const keyAttr = attrs(ret).get('key');
        const keyExpr = handlerExpr(keyAttr) ?? (keyAttr?.value?.type === 'StringLiteral' ? keyAttr.value : undefined);
        if (!keyExpr) return { file, src: 'index' };
        const src = code.slice(keyExpr.start!, keyExpr.end!);
        const tag = tagName(ret);
        const pos = tag && /^[a-z]/.test(tag) ? ret.openingElement.name.end! : undefined;
        // static values: ITEMS.map(x => key={x}) or key={x.id}
        let values: string[] | undefined;
        const arr = literal(project, file, callee.object);
        const param = fn.params[0];
        const k = unwrapExpression(keyExpr);
        if (Array.isArray(arr) && param?.type === 'Identifier') {
          let vs: (JsonValue | undefined)[] | undefined;
          if (k.type === 'Identifier' && k.name === param.name) vs = arr;
          else if (k.type === 'MemberExpression' && !k.computed && k.object.type === 'Identifier' && k.object.name === param.name && k.property.type === 'Identifier') {
            const prop = k.property.name;
            vs = arr.map((v) => (v && typeof v === 'object' && !Array.isArray(v) ? v[prop] : undefined));
          }
          if (vs && vs.every((v) => typeof v === 'string' || typeof v === 'number')) values = vs.map(String);
        }
        return { file, src, values, pos };
      }
    }
    p = p.parentPath;
  }
  return undefined;
}

function hasIgnoredAncestor(path: JSXPath, stopAt: t.Node): boolean {
  let p: NodePath | null = path;
  while (p && p.node !== stopAt) {
    if (p.isJSXElement() && attrs(p.node).has('data-frontdoor-ignore')) return true;
    p = p.parentPath;
  }
  return false;
}

function guardrails(...els: (t.JSXElement | undefined)[]): Guardrails {
  for (const el of els) {
    if (!el) continue;
    const a = attrs(el).get('data-frontdoor-confirm');
    if (!a) continue;
    const v = attrValue(a);
    if (v === undefined && a.value?.type === 'JSXExpressionContainer') {
      const e = a.value.expression;
      if (e.type === 'BooleanLiteral' && !e.value) continue;
    }
    return typeof v === 'string' ? { confirm: true, confirmMessage: v } : { confirm: true };
  }
  return { confirm: false };
}

/** The submit button inside a form (explicit type=submit, or a button with no type). */
function submitButton(form: t.JSXElement): t.JSXElement | undefined {
  let found: t.JSXElement | undefined;
  const visit = (children: t.JSXElement['children']) => {
    for (const c of children) {
      if (found) return;
      if (c.type === 'JSXElement') {
        const tag = tagName(c);
        const type = attrValue(attrs(c).get('type'));
        if ((tag === 'button' && (type === undefined || type === 'submit')) || (tag === 'input' && type === 'submit')) found = c;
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

interface RawAction {
  file: string;
  component: string;
  componentKey: string;
  kind: ActionKind;
  baseName: string;
  label?: string;
  tag: string;
  el: t.JSXElement;
  guardrails: Guardrails;
  inputSchema: ObjectJsonSchema;
  key?: KeyInfo;
  loc: { line: number; column: number };
}

/**
 * Extract every agent-invocable interaction: RHF forms (submit) and onClick
 * handlers on interactive DOM elements, with routes, list-item keys, guardrails
 * and stable `data-fd-id` binding ids.
 */
export async function extractActions(project: Project, pre?: { routes?: ExtractedRoute[]; forms?: ExtractedForm[] }): Promise<ActionsResult> {
  const routes = pre?.routes ?? extractRoutes(project);
  const forms = pre?.forms ?? (await extractForms(project));
  const root = toPosix(project.root);
  const raws: RawAction[] = [];
  /** child component key → usages from parents */
  const usages = new Map<string, { parent: string; key?: KeyInfo }[]>();

  const files = [...project.modules.keys()].sort();
  for (const file of files) {
    const mod = project.modules.get(file)!;
    if (!/<[A-Za-z]/.test(mod.code)) continue;
    traverse(mod.ast, {
      JSXElement: (path) => {
        const el = path.node;
        const tag = tagName(el);
        if (!tag) return;
        const fn = enclosingComponent(path);
        if (!fn) return;
        const component = componentName(fn)!;
        const componentKey = `${file}#${component}`;

        if (/^[A-Z]/.test(tag)) {
          const sym = project.resolveBinding(file, tag);
          if (sym?.file) {
            const childKey = `${sym.file}#${sym.name}`;
            const list = usages.get(childKey) ?? [];
            list.push({ parent: componentKey, key: mapKey(project, file, mod.code, path, fn.node) });
            usages.set(childKey, list);
          }
          return;
        }

        const a = attrs(el);
        const isForm = tag === 'form';
        const handlerAttr = isForm ? a.get('onSubmit') : a.get('onClick');
        const handler = handlerExpr(handlerAttr);
        if (!handler) return;
        const role = attrValue(a.get('role'));
        if (!isForm && !INTERACTIVE_TAGS.has(tag) && !(typeof role === 'string' && INTERACTIVE_ROLES.has(role))) return;
        if (isEventPlumbing(handler)) return;
        if (hasIgnoredAncestor(path, fn.node)) return;

        let inputSchema: ObjectJsonSchema = EMPTY_INPUT;
        let label: string | undefined;
        let fallback: string | undefined;
        let rails: Guardrails;
        if (isForm) {
          const call = unwrapExpression(handler);
          const form =
            call.type === 'CallExpression'
              ? forms.find((f) => f.componentNode === fn.node && f.file === file && (call.callee.type === 'Identifier' ? call.callee.name : call.callee.type === 'MemberExpression' && call.callee.object.type === 'Identifier' && call.callee.property.type === 'Identifier' ? `${call.callee.object.name}.${call.callee.property.name}` : '') === f.handleSubmit)
              : undefined;
          if (form) inputSchema = form.schema as ObjectJsonSchema;
          const btn = submitButton(el);
          label = (btn && labelOf(btn)) ?? (typeof attrValue(a.get('aria-label')) === 'string' ? (attrValue(a.get('aria-label')) as string) : undefined);
          fallback = handlerName(call.type === 'CallExpression' ? call.arguments[0] : handler) ?? `${component}_submit`;
          rails = guardrails(el, btn);
        } else {
          label = labelOf(el);
          fallback = handlerName(handler) ?? `${component}_${tag}`;
          rails = guardrails(el);
        }
        const baseName = toToolName(label ?? '') || toToolName(fallback);
        raws.push({
          file,
          component,
          componentKey,
          kind: isForm ? 'submit' : 'click',
          baseName,
          label,
          tag,
          el,
          guardrails: rails,
          inputSchema,
          key: mapKey(project, file, mod.code, path, fn.node),
          loc: el.loc?.start ?? { line: 0, column: 0 },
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

    const key = raw.key ?? usages.get(raw.componentKey)?.find((u) => u.key)?.key;
    if (key?.pos !== undefined && !keyInjected.has(`${key.file}:${key.pos}`)) {
      keyInjected.add(`${key.file}:${key.pos}`);
      injections.push({ file: key.file, pos: key.pos, attr: `data-fd-key={String(${key.src})}` });
    }

    let inputSchema = raw.inputSchema;
    if (key) {
      const keySchema: JsonSchema = {
        type: 'string',
        description: key.pos !== undefined ? 'Key of the list item to act on (listed in the page state).' : 'Zero-based index of the list item to act on.',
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

    const routeIds = [...routesFor(raw.componentKey)];
    const routeId = routeIds.length === 1 ? routeIds[0] : undefined;
    const where = routeId ? ` on ${routeById.get(routeId)?.path ?? routeId}` : '';
    const what = raw.label ? `"${raw.label}"` : `the ${raw.tag} (${raw.component})`;
    const listPart = key ? ` for one list item${key.values ? ` (key: ${key.values.join(' | ')})` : ''}` : '';
    const description = raw.kind === 'submit' ? `Fill in and submit the ${what} form${where}.` : `Click ${what}${listPart}${where}.`;

    actions.push({
      file: raw.file,
      ...(key ? { repeated: key.values ? { keyValues: key.values } : {} } : {}),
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
        source: { file: raw.file, line: raw.loc.line, column: raw.loc.column },
      },
    });
  }

  return { actions, injections, routes, forms };
}
