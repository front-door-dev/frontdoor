import {
  ElementTypes,
  NodeTypes,
  type AttributeNode,
  type DirectiveNode,
  type ElementNode as VueElement,
  type RootNode,
  type SimpleExpressionNode,
  type TemplateChildNode,
} from '@vue/compiler-dom';
import { parseExpression } from '@babel/parser';
import type * as t from '@babel/types';
import {
  eventProp,
  handlerFunction,
  handlerShape,
  objectEntries,
  pascal,
  rewriteExpression,
  unwrap,
  type ElementNode,
  type ForNode,
  type RewriteContext,
  type TemplateAttr,
  type TemplateNode,
} from '@front-door/adapter-kit/compiler';
import type { ScriptModel } from './script';

/** The native control a kit component decorates (`<AppButton>` → button). */
export interface WrappedControl {
  tag: string;
  /** Offset of the element its attributes go to. */
  start: number;
}

export interface TemplateContext {
  source: string;
  script: ScriptModel;
  /** Local name of a component used in the template, and what it wraps. Undefined for elements and unknown components. */
  component(tag: string): { name: string; wraps?: WrappedControl } | undefined;
  /** Path of a named route. */
  routeName(name: string): string | undefined;
  /** Attribute to inject so the runtime can find a form library's field. */
  field(tagEnd: number, attr: string): void;
  /** Statement to add to the component function. Used for `<Form>`. */
  declare(statement: string): void;
  /** Offset of the element that carries `$attrs`. */
  attrsAt?: number;
}

/** Built-ins and form-library components that render their children and nothing of their own. */
const TRANSPARENT = new Set(['template', 'slot', 'transition', 'transitiongroup', 'keepalive', 'teleport', 'suspense', 'clientonly', 'fieldarray', 'nuxtlayout', 'routerview', 'nuxtpage']);
export const LINKS = new Set(['routerlink', 'nuxtlink']);
export const INTERACTIVE = new Set(['button', 'a', 'input', 'select', 'textarea']);
export const VALUE_TAGS = new Set(['input', 'select', 'textarea']);
const SKIPPED = new Set(['class', 'style', 'key', 'ref', 'is', 'slot']);
const CONTROL_VALUE = /^(value|checked|modelValue)$/;
const CHANGE_EVENT = /^(change|input|update:.+)$/;

export const plainTag = (tag: string) => tag.replace(/-/g, '').toLowerCase();
const camel = (s: string) => s.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
const isBlank = (n: TemplateChildNode) => n.type === NodeTypes.COMMENT || (n.type === NodeTypes.TEXT && !n.content.trim());

const attribute = (n: VueElement, name: string) => n.props.find((p): p is AttributeNode => p.type === NodeTypes.ATTRIBUTE && p.name === name);
const directive = (n: VueElement, name: string, arg?: string) => n.props.find((p): p is DirectiveNode => p.type === NodeTypes.DIRECTIVE && p.name === name && (arg === undefined || argOf(p) === arg));
const argOf = (d: DirectiveNode): string | undefined => (d.arg?.type === NodeTypes.SIMPLE_EXPRESSION && d.arg.isStatic ? d.arg.content : undefined);
const codeOf = (e: DirectiveNode['exp']): string => (e as SimpleExpressionNode | undefined)?.loc.source.trim() ?? '';

/** `:id="x"`, or the shorthand `:id`. */
const bound = (n: VueElement, name: string): string | undefined => {
  const d = directive(n, 'bind', name);
  return d && (codeOf(d.exp) || camel(name));
};

const parse = (code: string): t.Node | undefined => {
  try {
    return unwrap(parseExpression(code, { plugins: ['typescript'] }));
  } catch {
    return undefined;
  }
};

export function elementsIn(nodes: readonly TemplateChildNode[]): VueElement[] {
  return nodes.flatMap((n) => (n.type === NodeTypes.ELEMENT ? [n, ...elementsIn(n.children)] : []));
}

/** Elements that can be the root of the component: one, or the branches of one `v-if`. */
function rootElements(root: RootNode): VueElement[] {
  const roots = root.children.filter((n): n is VueElement => n.type === NodeTypes.ELEMENT);
  return roots.every((n, i) => i === 0 || directive(n, 'else') || directive(n, 'else-if')) ? roots : [];
}

/**
 * The one native control a component is built around, if using the component means using that control.
 * `wrapped` answers the same question for the components in its template.
 */
export function wrappedControl(root: RootNode, script: ScriptModel, wrapped: (tag: string) => WrappedControl | undefined): WrappedControl | undefined {
  const all = elementsIn(root.children);
  // Vue puts the attributes of a component on its root element, or where the template says `v-bind="$attrs"`.
  if (rootElements(root).length === 0 && !all.some((e) => e.props.some((p) => p.type === NodeTypes.DIRECTIVE && p.name === 'bind' && !p.arg && codeOf(p.exp) === '$attrs'))) return undefined;
  const controls = all.flatMap((e) => {
    const tag = INTERACTIVE.has(e.tag) ? e.tag : (LINKS.has(plainTag(e.tag)) ? 'a' : wrapped(e.tag)?.tag);
    return tag && attribute(e, 'type')?.value?.content !== 'hidden' ? [{ element: e, tag }] : [];
  });
  const [only] = controls;
  if (controls.length !== 1 || !only || LINKS.has(plainTag(only.element.tag))) return undefined;
  const { element, tag } = only;
  const start = element.loc.start.offset;
  if (VALUE_TAGS.has(tag)) {
    const models = new Set(['modelValue', 'checked', 'value', 'model'].flatMap((p) => script.props.get(p) ?? []));
    const uses = [directive(element, 'model'), ...['value', 'checked', 'model-value', 'modelValue'].map((a) => directive(element, 'bind', a))].map((d) => codeOf(d?.exp));
    const isField = uses.some((code) => {
      const name = /^(?:\$?props\.)?([\w$]+)/.exec(code)?.[1];
      return !!name && (models.has(name) || script.props.has(name) || script.fields.has(name) || script.ctx.state.has(name));
    });
    return isField && models.size + script.fields.size > 0 ? { tag, start } : undefined;
  }
  const click = directive(element, 'on', 'click');
  const own = click && !/^\(?\s*(\$?event|e)?\s*\)?\s*(=>)?\s*\$?emit\(\s*['"]click['"]/.test(codeOf(click.exp));
  return own || attribute(element, 'href') || directive(element, 'bind', 'href') ? undefined : { tag, start };
}

export function convertTemplate(root: RootNode, ctx: TemplateContext): TemplateNode[] {
  return children(root.children, ctx, { hookForm: ctx.script.hasForm, nav: false });
}

interface Place {
  /** Inside a form managed by a form library. */
  hookForm: boolean;
  /** Inside `<nav>`: links there are named after where they lead. */
  nav: boolean;
}

function children(nodes: readonly TemplateChildNode[], ctx: TemplateContext, place: Place): TemplateNode[] {
  const out: TemplateNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.type === NodeTypes.TEXT) out.push({ type: 'text', text: n.content });
    else if (n.type === NodeTypes.INTERPOLATION) out.push({ type: 'expression', code: js(codeOf(n.content as SimpleExpressionNode), ctx) });
    else if (n.type === NodeTypes.ELEMENT) {
      const test = directive(n, 'if');
      if (!test) {
        out.push(...repeated(n, ctx, place));
        continue;
      }
      const branches = [{ test: js(codeOf(test.exp), ctx), children: repeated(n, ctx, place) } as { test?: string; children: TemplateNode[] }];
      // `v-else-if` / `v-else` siblings, skipping the whitespace and comments between them.
      for (let j = i + 1; j < nodes.length; j++) {
        const next = nodes[j]!;
        if (isBlank(next)) continue;
        if (next.type !== NodeTypes.ELEMENT) break;
        const elseIf = directive(next, 'else-if');
        if (!elseIf && !directive(next, 'else')) break;
        branches.push({ ...(elseIf ? { test: js(codeOf(elseIf.exp), ctx) } : {}), children: repeated(next, ctx, place) });
        i = j;
        if (!elseIf) break;
      }
      out.push({ type: 'if', branches });
    }
  }
  return out;
}

const js = (code: string, ctx: TemplateContext) => (code ? rewriteExpression(code, ctx.script.ctx) : 'undefined');

/** The list a `v-for` goes through, as an array. */
function listCode(code: string, ctx: TemplateContext): string {
  if (/^\d+$/.test(code)) return `[${Array.from({ length: Math.min(Number(code), 100) }, (_, i) => i + 1).join(', ')}]`;
  return js(code, ctx);
}

function repeated(n: VueElement, ctx: TemplateContext, place: Place): TemplateNode[] {
  const loop = directive(n, 'for')?.forParseResult;
  if (!loop) return element(n, ctx, place);
  const code = (e: unknown) => (e ? codeOf(e as SimpleExpressionNode) : undefined);
  const source = code(loop.source)!;
  const item = code(loop.value) ?? 'item';
  const second = code(loop.key);
  const isObject = ctx.script.objects.has(source);
  const keyed = bound(n, 'key') ?? n.children.filter((c): c is VueElement => c.type === NodeTypes.ELEMENT).map((c) => (n.tag === 'template' ? bound(c, 'key') : undefined))[0];
  const index = isObject ? code(loop.index) : second;
  const key = keyed && keyed !== index ? { code: js(keyed, ctx), source: keyed } : undefined;
  const node: ForNode = {
    type: 'for',
    list: isObject ? `Object.entries(${source})` : listCode(source, ctx),
    item: isObject ? `[${second ?? '_key'}, ${item}]` : item,
    ...(index ? { index } : {}),
    ...(key ? { key } : {}),
    children: element(n, ctx, place),
  };
  return [node];
}

/** `travelers[0].email` → `travelers.0.email`, the form the runtime looks fields up by. */
const dotted = (name: string) => name.replace(/\[(\w+)\]/g, '.$1');

/** `{ name: 'trip', params: { reference: b.ref } }`, `'/trips'` or `` `/trips/${id}` `` → where a link leads. */
function linkAttr(code: string, ctx: TemplateContext): TemplateAttr {
  const n = parse(code);
  if (n?.type === 'ObjectExpression') {
    const entries = objectEntries(n);
    const slice = (x: t.Node) => code.slice(x.start!, x.end!);
    const path = entries.get('path');
    if (path) return linkAttr(slice(path), ctx);
    const name = entries.get('name');
    const pattern = name?.type === 'StringLiteral' ? ctx.routeName(name.value) : undefined;
    if (pattern) {
      const params = entries.get('params');
      const values = params?.type === 'ObjectExpression' ? objectEntries(params) : new Map<string, t.Node>();
      let dynamic = false;
      const to = pattern.replace(/:(\w+)/g, (_, p: string) => {
        dynamic = true;
        const v = values.get(p);
        return `\${${v ? js(slice(v), ctx) : p}}`;
      });
      return dynamic ? { name: 'to', code: `\`${to}\`` } : { name: 'to', value: to };
    }
  }
  if (n?.type === 'StringLiteral') return { name: 'to', value: n.value };
  return { name: 'to', code: js(code, ctx) };
}

function element(n: VueElement, ctx: TemplateContext, outer: Place): TemplateNode[] {
  const plain = plainTag(n.tag);
  const { script } = ctx;
  const dynamicTag = n.tag === 'component' ? (attribute(n, 'is')?.value?.content ?? undefined) : undefined;
  const known = ctx.component(dynamicTag ?? n.tag);

  // --- form libraries: vee-validate's `<Form>` and `<Field>` ---
  const isVeeForm = !known && n.tagType === ElementTypes.COMPONENT && /^(vee)?form$/.test(plain);
  const isVeeField = !known && n.tagType === ElementTypes.COMPONENT && /^(vee)?field$/.test(plain);
  const place: Place = { hookForm: outer.hookForm || isVeeForm, nav: outer.nav || n.tag === 'nav' };
  const inner = () => {
    const html = directive(n, 'text') ?? directive(n, 'html');
    return html ? [{ type: 'expression' as const, code: js(codeOf(html.exp), ctx) }] : children(n.children, ctx, place);
  };
  if (!known && (TRANSPARENT.has(plain) || (isVeeField && !attribute(n, 'as') && n.children.some((c) => !isBlank(c))))) return inner();

  const start = n.loc.start.offset;
  const tagEnd = start + 1 + n.tag.length;
  const isLink = !known && LINKS.has(plain);
  const native = known ? undefined : isVeeForm ? 'form' : isVeeField ? (attribute(n, 'as')?.value?.content ?? 'input') : n.tagType === ElementTypes.COMPONENT ? undefined : n.tag;
  const control = known?.wraps?.tag ?? native ?? '';
  const isValue = VALUE_TAGS.has(control);
  const isForm = control === 'form';
  // A component of a package: it can't be followed, but what it contains can.
  const tag = known?.name ?? (isLink ? (outer.nav || directive(n, 'bind', 'active-class') || attribute(n, 'active-class') ? 'FdNavLink' : 'FdLink') : (native ?? (n.tag === 'component' ? 'div' : `${pascal(n.tag)}`)));

  const attrs: TemplateAttr[] = [];
  const handlers = new Map<string, string>();
  const type = attribute(n, 'type')?.value?.content;
  const model = n.props.filter((p): p is DirectiveNode => p.type === NodeTypes.DIRECTIVE && p.name === 'model');

  // --- the field of a form library this control edits ---
  const main = model.find((m) => !m.arg) ?? model[0];
  const mainField = main && script.fields.get(codeOf(main.exp));
  const writtenName = attribute(n, 'name')?.value?.content;
  const boundName = bound(n, 'name');
  if (mainField) {
    if (!writtenName) attrs.push({ name: 'name', value: dotted(mainField) });
    ctx.field(tagEnd, `data-fd-field="${dotted(mainField)}"`);
  } else if (place.hookForm && isValue && type !== 'radio' && (known || isVeeField || boundName || writtenName?.includes('['))) {
    if (writtenName) ctx.field(tagEnd, `data-fd-field="${dotted(writtenName)}"`);
    else if (boundName) ctx.field(tagEnd, `:data-fd-field="String(${quoted(boundName)}).replace(/\\[(\\w+)\\]/g, '.$1')"`);
  }
  const isField = !!mainField || (place.hookForm && !!(writtenName ?? boundName) && (known !== undefined || isVeeField));

  for (const p of n.props) {
    if (p.type === NodeTypes.ATTRIBUTE) {
      if (SKIPPED.has(p.name)) continue;
      if (isLink && p.name === 'to') attrs.push({ name: 'to', value: p.value?.content ?? '' });
      else attrs.push({ name: known ? camelProp(p.name) : p.name, value: p.name === 'name' && p.value ? dotted(p.value.content) : (p.value?.content ?? true) });
      continue;
    }
    const arg = argOf(p);
    const code = codeOf(p.exp);
    if (p.name === 'bind') {
      if (!p.arg) {
        const spread = parse(code);
        // `v-bind="field('city')"`: a helper that returns the control's props.
        if (spread?.type === 'CallExpression') attrs.push({ spread: js(code, ctx) });
        else if (spread?.type === 'ObjectExpression') for (const [name, v] of objectEntries(spread)) if (/^[\w-]+$/.test(name)) attrs.push({ name, code: js(code.slice(v.start!, v.end!), ctx) });
        continue;
      }
      if (!arg || SKIPPED.has(arg)) continue;
      const value = code || camel(arg);
      if (isLink && arg === 'to') attrs.push(linkAttr(value, ctx));
      else if (isValue && CONTROL_VALUE.test(camel(arg)) && type !== 'radio') continue;
      else attrs.push({ name: known ? camelProp(arg) : arg, code: js(value, ctx) });
    } else if (p.name === 'on' && arg) {
      const name = isForm && arg === 'submit' ? 'onSubmit' : isValue && CHANGE_EVENT.test(arg) ? 'onChange' : arg.startsWith('vue:') ? '' : eventProp(arg);
      if (name && code && !handlers.has(name)) handlers.set(name, code);
    }
  }

  for (const m of model) {
    const target = codeOf(m.exp);
    const name = m.arg ? argOf(m) : 'modelValue';
    if (!name) continue;
    const write = writeTo(target, script.ctx);
    if (isValue && (name === 'modelValue' || CONTROL_VALUE.test(name))) {
      // A control of a form library is filled through its form.
      if (!isField) attrs.push({ name: 'onChange', code: write });
      handlers.delete('onChange');
    } else {
      attrs.push({ name: camelProp(name), code: js(target, ctx) });
      if (!handlers.has(eventProp(`update:${name}`))) attrs.push({ name: eventProp(`update:${name}`), code: write });
    }
  }

  if (isVeeForm) attrs.push(...veeForm(n, handlers, ctx));
  for (const [name, code] of handlers) {
    if (name === 'onChange' && isField) continue;
    if (name === 'onSubmit') {
      const submit = script.submitters.get(code) ?? (script.handleSubmit.has(calledName(code) ?? '') ? js(code, ctx) : undefined);
      if (submit) {
        attrs.push({ name, code: submit });
        continue;
      }
    }
    const params = handlerShape(code) === 'statements' ? '$event' : '';
    attrs.push({ name, code: script.submitters.get(code) ?? handlerFunction(code, script.ctx, params) });
  }
  if (ctx.attrsAt === start) attrs.push({ spread: '$attrs' });

  const self: ElementNode = { type: 'element', tag, written: n.tag, start, tagEnd, attrs, children: inner() };
  return [self];
}

const camelProp = (name: string) => (/^(aria|data)-/.test(name) ? name : camel(name));
/** Safe between the double quotes of an attribute. */
export const quoted = (code: string) => code.replaceAll('"', "'");

const calledName = (code: string): string | undefined => {
  const n = parse(code);
  return n?.type === 'CallExpression' ? code.slice(n.callee.start!, n.callee.end!) : undefined;
};

/** `v-model="x"` as the handler that writes it. */
function writeTo(target: string, ctx: RewriteContext): string {
  const written = rewriteExpression(`${target} = $event`, ctx);
  return `($event) => (${written})`;
}

let forms = 0;
/** `<Form :validation-schema="schema" @submit="save">` → `useForm` and its `handleSubmit`. */
function veeForm(n: VueElement, handlers: Map<string, string>, ctx: TemplateContext): TemplateAttr[] {
  const schema = bound(n, 'validation-schema') ?? bound(n, 'validationSchema');
  const submit = handlers.get('onSubmit');
  if (!schema || !submit) return [];
  handlers.delete('onSubmit');
  const form = `fdForm${++forms}`;
  const initial = bound(n, 'initial-values') ?? bound(n, 'initialValues');
  ctx.declare(`const ${form} = useForm({ resolver: zodResolver(${js(schema, ctx)}), defaultValues: ${initial ? js(initial, ctx) : '{}'} });`);
  return [{ name: 'onSubmit', code: `${form}.handleSubmit(${handlerFunction(submit, ctx.script.ctx, '$event')})` }];
}
