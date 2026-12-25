import type { AST } from 'svelte/compiler';
import type * as t from '@babel/types';
import {
  handlerFunction,
  handlerShape,
  objectEntries,
  parseExpr,
  pascal,
  rewriteExpression,
  unwrap,
  type ForNode,
  type TemplateAttr,
  type TemplateNode,
} from '@front-door/adapter-kit/compiler';
import { bindCallback, callbackName, type ScriptModel, type SuperForm } from './script';

/** The native control a kit component decorates (`<Button>` → button). */
export interface WrappedControl {
  tag: string;
  /** Offset of the element its remaining props go to. */
  start: number;
  /** Prop that makes it a link. */
  href?: string;
}

/** A `{#snippet}` that is rendered with arguments: a component of its own in the virtual module. */
export interface SnippetComponent {
  name: string;
  params: string[];
  roots: TemplateNode[];
}

export interface TemplateContext {
  source: string;
  script: ScriptModel;
  /** Name of the component in the virtual module, and what it wraps. Undefined for components of packages. */
  component(tag: string): { name: string; wraps?: WrappedControl } | undefined;
  /** Attribute to inject so the runtime can find a form's field. */
  field(tagEnd: number, attr: string): void;
  /** What submitting a form does when no handler is on it. */
  submit(form: { action?: string; superForm?: SuperForm }): string;
  /** The element that carries the component's remaining props. */
  wraps?: WrappedControl;
  /** Called with every snippet that became a component. */
  snippet(snippet: SnippetComponent): void;
}

type Node = AST.Fragment['nodes'][number];
type Element = Extract<Node, { attributes: unknown; fragment: AST.Fragment }>;
interface Range {
  start: number;
  end: number;
}

export const INTERACTIVE = new Set(['button', 'a', 'input', 'select', 'textarea']);
const VALUE_TAGS = new Set(['input', 'select', 'textarea']);
const SKIPPED = new Set(['class', 'style', 'key', 'slot', 'ref']);
const CONTROL_VALUE = /^(value|checked|group|files)$/;
/** Elements that render their children and nothing of their own. */
const TRANSPARENT = new Set(['SlotElement', 'SvelteFragment', 'SvelteBoundary']);

const isElement = (n: Node): n is Element => 'attributes' in n && 'fragment' in n;
const isComponent = (n: Element) => n.type === 'Component' || n.type === 'SvelteComponent' || n.type === 'SvelteSelf';
const range = (n: unknown) => n as Range;

const parse = (code: string): t.Node | undefined => {
  try {
    return unwrap(parseExpr(code));
  } catch {
    return undefined;
  }
};

/** Fragments directly inside a node. */
function fragmentsOf(n: Node): (AST.Fragment | null | undefined)[] {
  switch (n.type) {
    case 'IfBlock':
      return [n.consequent, n.alternate];
    case 'EachBlock':
      return [n.body, n.fallback];
    case 'AwaitBlock':
      return [n.pending, n.then, n.catch];
    case 'SnippetBlock':
      return [n.body];
    default:
      return 'fragment' in n ? [n.fragment] : [];
  }
}

/** Every node of a template, in order. */
export function nodesIn(fragment: AST.Fragment): Node[] {
  return fragment.nodes.flatMap((n) => [n, ...fragmentsOf(n).flatMap((f) => (f ? nodesIn(f) : []))]);
}

const attributeNamed = (n: Element, name: string) => n.attributes.find((a): a is AST.Attribute => a.type === 'Attribute' && a.name === name);
const bindNamed = (n: Element, name: string) => n.attributes.find((a): a is AST.BindDirective => a.type === 'BindDirective' && a.name === name);

/** The text of an attribute that has no expressions in it. */
export function staticValue(a: AST.Attribute | undefined): string | undefined {
  if (!a || a.value === true) return undefined;
  const parts = Array.isArray(a.value) ? a.value : [a.value];
  if (parts.every((p) => p.type === 'Text')) return parts.map((p) => (p as AST.Text).data).join('');
  const [only] = parts;
  const e = parts.length === 1 && only?.type === 'ExpressionTag' ? only.expression : undefined;
  return e?.type === 'Literal' && typeof e.value === 'string' ? e.value : undefined;
}

/** `this={href ? 'a' : 'button'}` → the tag that is a control. */
function dynamicTag(n: AST.SvelteElement, source: string): string {
  const { start, end } = range(n.tag);
  const tags = [...source.slice(start, end).matchAll(/['"]([a-z][a-z0-9]*)['"]/g)].map((m) => m[1]!);
  return tags.find((x) => x === 'button') ?? tags.find((x) => INTERACTIVE.has(x)) ?? (typeof n.tag === 'string' ? n.tag : (tags[0] ?? 'div'));
}

const nativeTag = (n: Element, source: string): string | undefined => (n.type === 'RegularElement' ? n.name : n.type === 'SvelteElement' ? dynamicTag(n, source) : undefined);

/** `$formData.address.city` → `address.city`; `$formData.items[i].name` → the template `items.${i}.name`. */
export function fieldPath(code: string, script: ScriptModel): { form: SuperForm; path: string; dynamic: boolean } | undefined {
  let n = parse(code);
  const parts: string[] = [];
  let dynamic = false;
  while (n?.type === 'MemberExpression') {
    const p = n.property;
    if (!n.computed && p.type === 'Identifier') parts.unshift(p.name);
    else if (p.type === 'StringLiteral' || p.type === 'NumericLiteral') parts.unshift(String(p.value));
    else {
      dynamic = true;
      parts.unshift(`\${${code.slice(p.start!, p.end!)}}`);
    }
    n = unwrap(n.object);
  }
  const form = n?.type === 'Identifier' ? script.stores.get(n.name) : undefined;
  return form && parts.length ? { form, path: parts.join('.'), dynamic } : undefined;
}

/**
 * The one native control a component is built around, if using the component means using that control.
 * Its remaining props have to be spread on the control: `<button {...rest}>`.
 */
export function wrappedControl(fragment: AST.Fragment, source: string, script: ScriptModel, wrapped: (tag: string) => WrappedControl | undefined): WrappedControl | undefined {
  const code = (n: unknown) => source.slice(range(n).start, range(n).end).trim();
  const publicName = (local: string) => [...script.props].find(([, l]) => l === (script.ctx.renamed?.get(local) ?? local))?.[0];
  const isProp = (expression: string) => {
    const name = /^(?:[\w$]+\??\.)?([\w$]+)/.exec(expression);
    return !!name && (publicName(name[1]!) !== undefined || script.rest.has(/^[\w$]+/.exec(expression)![0]));
  };
  const candidates = nodesIn(fragment).filter(isElement).flatMap((n): WrappedControl[] => {
    if (!n.attributes.some((a) => a.type === 'SpreadAttribute' && script.rest.has(code(a.expression)))) return [];
    const inner = isComponent(n) ? wrapped(n.name) : undefined;
    const tag = inner?.tag ?? nativeTag(n, source);
    if (!tag || !INTERACTIVE.has(tag) || staticValue(attributeNamed(n, 'type')) === 'hidden') return [];
    const expressionOf = (name: string) => {
      const a = attributeNamed(n, name);
      const value = a && a.value !== true && (Array.isArray(a.value) ? (a.value.length === 1 ? a.value[0] : undefined) : a.value);
      return value && value.type === 'ExpressionTag' ? code(value.expression) : undefined;
    };
    if (VALUE_TAGS.has(tag)) {
      // A field that keeps its value to itself is a control of this component.
      const uses = n.attributes.flatMap((a) => (a.type === 'BindDirective' && CONTROL_VALUE.test(a.name) ? [code(a.expression)] : []));
      return uses.every(isProp) ? [{ tag, start: n.start }] : [];
    }
    const click = expressionOf('onclick');
    if (click && !/\bonclick\b/.test(click) && !isProp(click)) return [];
    const href = expressionOf('href');
    if (attributeNamed(n, 'href') && !(href && isProp(href))) return [];
    const from = href && /([\w$]+)$/.exec(href)?.[1];
    return [{ tag, start: n.start, href: from ? (publicName(from) ?? from) : (inner?.href ?? 'href') }];
  });
  // `{#if href}<a …>{:else}<button …>{/if}`: a button, and a link where it is given an address.
  const main = candidates.find((c) => c.tag !== 'a') ?? candidates[0];
  const href = candidates.find((c) => c.tag === 'a')?.href;
  return main && { ...main, ...(href ? { href } : {}) };
}

interface Place {
  /** Inside a form managed by Superforms. */
  managed: boolean;
  /** Inside `<nav>`: links there are named after where they lead. */
  nav: boolean;
}

export function convertTemplate(fragment: AST.Fragment, ctx: TemplateContext): TemplateNode[] {
  return new Converter(fragment, ctx).children(fragment, { managed: false, nav: false });
}

class Converter {
  /** Snippets rendered by name in this file. */
  private readonly rendered = new Map<string, { block: AST.SnippetBlock; as?: string; done: boolean }>();

  constructor(
    fragment: AST.Fragment,
    private readonly ctx: TemplateContext,
  ) {
    const all = nodesIn(fragment);
    const calls = new Set(all.flatMap((n) => (n.type === 'RenderTag' ? [this.call(n).name] : [])));
    for (const n of all) if (n.type === 'SnippetBlock' && calls.has(n.expression.name)) this.rendered.set(n.expression.name, { block: n, done: false });
  }

  private raw(n: unknown): string {
    return this.ctx.source.slice(range(n).start, range(n).end).trim();
  }

  private js(n: unknown): string {
    return rewriteExpression(this.raw(n), this.ctx.script.ctx);
  }

  /** `{@render row?.(item)}` → `row`, `[item]`. */
  private call(n: AST.RenderTag): { name: string; args: unknown[] } {
    const e = n.expression.type === 'ChainExpression' ? n.expression.expression : n.expression;
    const call = e as unknown as { callee: { name?: string; property?: { name?: string } }; arguments: unknown[] };
    return { name: call.callee.name ?? call.callee.property?.name ?? '', args: call.arguments };
  }

  children(fragment: AST.Fragment | null | undefined, place: Place): TemplateNode[] {
    return (fragment?.nodes ?? []).flatMap((n) => this.node(n, place));
  }

  private node(n: Node, place: Place): TemplateNode[] {
    switch (n.type) {
      case 'Text':
        return [{ type: 'text', text: n.data }];
      case 'ExpressionTag':
      case 'HtmlTag':
        return [{ type: 'expression', code: this.js(n.expression) }];
      case 'IfBlock':
        return [this.conditional(n, place)];
      case 'EachBlock':
        return [this.each(n, place), ...this.children(n.fallback, place)];
      case 'KeyBlock':
        return this.children(n.fragment, place);
      case 'AwaitBlock':
        return [n.pending, n.then, n.catch].flatMap((f) => this.children(f, place));
      case 'SnippetBlock':
        // Given to a component, which shows it somewhere: read it where it is written.
        return this.rendered.has(n.expression.name) ? [] : this.children(n.body, place);
      case 'RenderTag':
        return this.render(n, place);
      default:
        if (!isElement(n)) return [];
        if (TRANSPARENT.has(n.type)) return this.children(n.fragment, place);
        return n.type === 'RegularElement' || n.type === 'SvelteElement' || isComponent(n) ? [this.element(n, place)] : [];
    }
  }

  private conditional(n: AST.IfBlock, place: Place): TemplateNode {
    const branches: { test?: string; children: TemplateNode[] }[] = [];
    let block: AST.IfBlock | undefined = n;
    while (block) {
      branches.push({ test: this.js(block.test), children: this.children(block.consequent, place) });
      const other: AST.Fragment | null = block.alternate;
      const only: Node | undefined = other?.nodes[0];
      block = other?.nodes.length === 1 && only?.type === 'IfBlock' && only.elseif ? only : undefined;
      if (other && !block) branches.push({ children: this.children(other, place) });
    }
    return { type: 'if', branches };
  }

  private each(n: AST.EachBlock, place: Place): ForNode {
    const key = n.key ? this.raw(n.key) : undefined;
    return {
      type: 'for',
      list: this.js(n.expression),
      item: n.context ? this.pattern(n.context) : '_item',
      ...(n.index ? { index: n.index } : {}),
      ...(key && key !== n.index ? { key: { code: rewriteExpression(key, this.ctx.script.ctx), source: key } } : {}),
      children: this.children(n.body, place),
    };
  }

  /** A binding without its type. */
  private pattern(n: unknown): string {
    const p = n as { type: string; name?: string; start: number; end: number; left?: unknown; typeAnnotation?: Range };
    if (p.type === 'Identifier') return p.name!;
    if (p.type === 'AssignmentPattern') return this.pattern(p.left);
    return this.ctx.source.slice(p.start, p.typeAnnotation?.start ?? p.end);
  }

  private render(n: AST.RenderTag, place: Place): TemplateNode[] {
    const { name, args } = this.call(n);
    const hit = this.rendered.get(name);
    if (!hit) return this.ctx.script.props.get('children') === name || name === 'children' ? [{ type: 'expression', code: this.ctx.script.props.get('children') ?? 'children' }] : [];
    const params = hit.block.parameters.map((p) => this.pattern(p));
    if (params.length === 0 || params.every((p, i) => args[i] && this.raw(args[i]) === p)) {
      // Rendered in several places it is still the same element in the source.
      if (hit.done) return [];
      hit.done = true;
      return this.children(hit.block.body, place);
    }
    const names = params.map((p, i) => (/^[\w$]+$/.test(p) ? p : `arg${i}`));
    if (!hit.as) {
      hit.as = `${pascal(name)}Snippet`;
      this.ctx.snippet({ name: hit.as, params: params.map((p, i) => (p === names[i] ? p : `${names[i]}: ${p}`)), roots: this.children(hit.block.body, place) });
    }
    return [{ type: 'element', tag: hit.as, attrs: names.flatMap((p, i) => (args[i] ? [{ name: p, code: this.js(args[i]) }] : [])), children: [] }];
  }

  /** The value of an attribute: `"x"`, `{x}` or `"/trips/{id}"`. */
  private value(a: AST.Attribute): { value: string | true } | { code: string } {
    if (a.value === true) return { value: true };
    const text = staticValue(a);
    if (text !== undefined) return { value: text };
    const parts = Array.isArray(a.value) ? a.value : [a.value];
    if (parts.length === 1) return { code: this.js((parts[0] as AST.ExpressionTag).expression) };
    return { code: `\`${parts.map((p) => (p.type === 'Text' ? p.data.replace(/[`\\]|\$\{/g, '\\$&') : `\${${this.js(p.expression)}}`)).join('')}\`` };
  }

  private element(n: Element, outer: Place): TemplateNode {
    const { ctx } = this;
    const { script } = ctx;
    const known = isComponent(n) ? ctx.component(n.name) : undefined;
    const native = nativeTag(n, ctx.source);
    const control = known?.wraps?.tag ?? native ?? '';
    const isValue = VALUE_TAGS.has(control);
    const isForm = native === 'form';
    const tagEnd = n.start + 1 + n.name.length;
    const type = staticValue(attributeNamed(n, 'type'));

    // --- the form this is, or the field of one ---
    const enhance = n.attributes.find((a): a is AST.UseDirective => a.type === 'UseDirective' && script.enhance.has(a.name));
    const superForm = isForm ? enhance && script.enhance.get(enhance.name) : undefined;
    const place: Place = { managed: outer.managed || !!superForm, nav: outer.nav || native === 'nav' };
    const binding = isValue ? (bindNamed(n, 'value') ?? bindNamed(n, 'checked') ?? bindNamed(n, 'group')) : undefined;
    const field = binding && fieldPath(this.raw(binding.expression), script);

    const attrs: TemplateAttr[] = [];
    if (field) {
      if (!attributeNamed(n, 'name') && !field.dynamic) attrs.push({ name: 'name', value: field.path });
      ctx.field(tagEnd, field.dynamic ? `data-fd-field={\`${field.path}\`}` : `data-fd-field="${field.path}"`);
    }

    const hrefName = known?.wraps?.href ?? 'href';
    const target = (control === 'a' || known?.wraps?.href) && attributeNamed(n, hrefName);
    const link = target ? this.link(target) : undefined;
    // A link in the navigation, or one that can be the current page, names a place best.
    const linkTag = link && (outer.nav || attributeNamed(n, 'aria-current') ? 'FdNavLink' : known ? 'FdLink' : undefined);

    const handlers = new Map<string, string>();
    for (const a of n.attributes) {
      if (a.type === 'Attribute') {
        if (SKIPPED.has(a.name) || (link && a === target)) continue;
        const v = this.value(a);
        if (/^on[a-z]/i.test(a.name) && 'code' in v) handlers.set(isValue && /^on(input|change)$/.test(a.name) ? 'onChange' : callbackName(a.name), this.expressionOf(a));
        else if (isValue && CONTROL_VALUE.test(a.name) && type !== 'radio' && type !== 'checkbox' && 'code' in v) continue;
        else attrs.push({ name: a.name, ...v });
      } else if (a.type === 'OnDirective' && a.expression) {
        handlers.set(isValue && /^(input|change)$/.test(a.name) ? 'onChange' : callbackName(`on${a.name}`), this.raw(a.expression));
      } else if (a.type === 'SpreadAttribute') this.spread(a, attrs);
    }

    for (const a of n.attributes) {
      if (a.type !== 'BindDirective' || a.name === 'this' || SKIPPED.has(a.name)) continue;
      const e = a.expression as unknown as { type: string; expressions?: unknown[] };
      const write = e.type === 'SequenceExpression' && e.expressions?.[1] ? this.js(e.expressions[1]) : `($event) => (${rewriteExpression(`${this.raw(a.expression)} = $event`, script.ctx)})`;
      if (isValue && CONTROL_VALUE.test(a.name)) {
        // A field of a managed form is filled through its form.
        if (!field) attrs.push({ name: 'onChange', code: write });
        handlers.delete('onChange');
      } else if (known) {
        attrs.push({ name: a.name, code: e.type === 'SequenceExpression' ? 'undefined' : this.js(a.expression) }, { name: bindCallback(a.name), code: write });
      }
    }

    for (const [name, code] of handlers) attrs.push({ name, code: handlerFunction(code, script.ctx, handlerShape(code) === 'statements' ? '$event' : '') });
    if (isForm && !handlers.has('onSubmit')) attrs.push({ name: 'onSubmit', code: ctx.submit({ action: this.address(attributeNamed(n, 'action')), ...(superForm ? { superForm } : {}) }) });
    // `<button formaction="?/remove">`: another action of the same form.
    const own = this.address(attributeNamed(n, 'formaction'));
    if (own && control === 'button' && !handlers.has('onClick') && this.isSecondary(n)) attrs.push({ name: 'onClick', code: ctx.submit({ action: own }) });
    if (ctx.wraps?.start === n.start) attrs.push({ spread: '$$rest' });
    if (link) attrs.push(link);

    return {
      type: 'element',
      tag: linkTag ?? known?.name ?? native ?? (pascal(n.name) || 'Component'),
      written: n.name,
      start: n.start,
      tagEnd,
      attrs: linkTag ? attrs.map((a) => (a === link ? { ...link, name: 'to' } : a)) : attrs,
      children: this.children(n.fragment, place),
    };
  }

  /** The source of `{…}` in an attribute. */
  private expressionOf(a: AST.Attribute): string {
    const value = Array.isArray(a.value) ? a.value[0] : a.value;
    return value && value !== true && value.type === 'ExpressionTag' ? this.raw(value.expression) : '';
  }

  private address(a: AST.Attribute | undefined): string | undefined {
    const link = a && this.link(a, true);
    return link && 'value' in link ? link.value : undefined;
  }

  /** Whether another button before this one submits the same form. */
  private isSecondary(n: Element): boolean {
    const before = this.ctx.source.slice(0, n.start);
    return /<button\b(?![^>]*type="button")/i.test(before.slice(Math.max(before.lastIndexOf('<form'), 0)));
  }

  /**
   * Where a link leads: `/trips`, `/trips/{id}`, `{base}/trips` or `{resolve('/trips/[id]', { id })}`.
   * Undefined for other sites and anything computed.
   */
  private link(a: AST.Attribute, any = false): { name: string; value: string } | { name: string; code: string } | undefined {
    const text = staticValue(a);
    if (text !== undefined) return any || /^\/(?!\/)/.test(text) ? { name: 'href', value: text } : undefined;
    const v = this.value(a);
    if (!('code' in v)) return undefined;
    const n = parse(v.code);
    if (n?.type === 'CallExpression' && n.callee.type === 'Identifier' && /^(resolve|resolveRoute)$/.test(n.callee.name)) {
      const [id, params] = n.arguments;
      const slice = (x: t.Node) => v.code.slice(x.start!, x.end!);
      if (id?.type === 'TemplateLiteral') return { name: 'href', code: slice(id) };
      if (id?.type !== 'StringLiteral') return undefined;
      const given = params?.type === 'ObjectExpression' ? objectEntries(params) : new Map<string, t.Node>();
      let dynamic = false;
      const path = id.value
        .split('/')
        .filter((s) => !/^\(.*\)$/.test(s))
        .join('/')
        .replace(/\[+(?:\.\.\.)?(\w+)(?:=\w+)?\]+/g, (_, p: string) => {
          dynamic = true;
          const value = given.get(p);
          return `\${${value ? slice(value) : p}}`;
        });
      return dynamic ? { name: 'href', code: `\`${path || '/'}\`` } : { name: 'href', value: path || '/' };
    }
    if (n?.type !== 'TemplateLiteral') return undefined;
    // The base path is a setting of the site, not a part of the route.
    const code = v.code.replace(/^`\$\{(?:base|resolve\(\s*['"]\/['"]\s*\))\}/, '`');
    if (!/^`\/(?!\/)/.test(code)) return undefined;
    return code.includes('${') ? { name: 'href', code } : { name: 'href', value: code.slice(1, -1) };
  }

  private spread(a: AST.SpreadAttribute, attrs: TemplateAttr[]) {
    const code = this.raw(a.expression);
    const e = parse(code);
    // `{...field('city')}`: a helper that returns the control's props.
    if (e?.type === 'CallExpression') attrs.push({ spread: this.js(a.expression) });
    else if (e?.type === 'ObjectExpression') for (const [name, v] of objectEntries(e)) if (/^[\w-]+$/.test(name)) attrs.push({ name: callbackName(name), code: rewriteExpression(code.slice(v.start!, v.end!), this.ctx.script.ctx) });
  }
}
