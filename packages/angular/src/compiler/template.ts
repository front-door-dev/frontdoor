import * as ng from '@angular/compiler';
import { eventProp, type TemplateAttr, type TemplateNode, type ElementNode, type ForNode } from '@front-door/adapter-kit/compiler';
import type { ComponentModel } from './class-model';
import { handlerJs, toJs, type TemplateScope } from './expression';
import type { ControlHint } from './forms';

/** A component or directive a template can use. */
export interface KnownComponent {
  model: ComponentModel;
  /** Its template is one native control it only decorates (`<app-button>`), so its host stands for that control. */
  wraps?: string;
}

export interface TemplateContext {
  /** Source the template's offsets point into. */
  source: string;
  scope: TemplateScope;
  /** Component hosts rendered once per list item: where a key for that item goes. */
  keyedHost(component: string, pos: number, key: string): void;
  /** The app's component an element creates, by element (`app-card`) or attribute (`tr[appRow]`) selector. */
  component(element: ng.TmplAstElement): KnownComponent | undefined;
  /** `type` a kit component or directive gives a native host (`button[appButton]`). */
  hostType(element: ng.TmplAstElement): string | undefined;
  /** Called for each component used, with the local name to import it by. */
  use(component: ComponentModel): string;
  /** `this.trackById` → what it returns, for `trackBy`. */
  trackBy(name: string): { param: string; source: string } | undefined;
  /** Reactive forms of the class. */
  forms: ReadonlySet<string>;
  hints: Map<string, ControlHint>;
  /** Attribute to inject so the runtime can find a reactive form's control. */
  field(tagEnd: number, attr: string): void;
}

/** Position inside a reactive form: static names and index expressions. */
type FieldPath = ({ name: string } | { expr: string; source: string })[];

interface Place {
  path: FieldPath;
  inForm: boolean;
  label?: string;
}

/** Angular Material / CDK components and the native control each one stands for. */
const MATERIAL: Record<string, { tag: string; type?: string }> = {
  'mat-checkbox': { tag: 'input', type: 'checkbox' },
  'mat-slide-toggle': { tag: 'input', type: 'checkbox' },
  'mat-radio-button': { tag: 'input', type: 'radio' },
  'mat-select': { tag: 'select' },
  'mat-option': { tag: 'option' },
  'mat-button-toggle': { tag: 'input', type: 'radio' },
};
/** Native elements that act by themselves. */
export const INTERACTIVE = new Set(['button', 'a', 'input', 'select', 'textarea']);
const VALUE_TAGS = new Set(['input', 'select', 'textarea']);
const CHANGE_EVENTS = new Set(['change', 'input', 'ngModelChange', 'valueChange', 'selectionChange', 'checkedChange', 'optionSelected']);
const SKIPPED_ATTRS = new Set(['class', 'style', 'formControlName', 'formGroupName', 'formArrayName', 'routerLink', 'routerLinkActive', 'ngModel', 'formGroup', 'formControl', 'mat-button']);
const CONTROL_VALUE = /^(value|checked|ngModel)$/;

const staticText = (nodes: readonly ng.TmplAstNode[]): string =>
  nodes
    .map((n) => (n instanceof ng.TmplAstText ? n.value : n instanceof ng.TmplAstElement ? staticText(n.children) : ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

const sourceOf = (ast: ng.AST, source: string) => source.slice(ast.sourceSpan.start, ast.sourceSpan.end);

/** Convert an Angular template AST to the neutral tree. */
export function convertTemplate(nodes: readonly ng.TmplAstNode[], ctx: TemplateContext): TemplateNode[] {
  return children(nodes, ctx, { path: [], inForm: false });
}

function children(nodes: readonly ng.TmplAstNode[], ctx: TemplateContext, place: Place): TemplateNode[] {
  return nodes.flatMap((n) => node(n, ctx, place));
}

function node(n: ng.TmplAstNode, ctx: TemplateContext, place: Place): TemplateNode[] {
  if (n instanceof ng.TmplAstText) return [{ type: 'text', text: n.value }];
  if (n instanceof ng.TmplAstBoundText) return interpolation(n.value, ctx);
  if (n instanceof ng.TmplAstElement) return [element(n, ctx, place)];
  if (n instanceof ng.TmplAstTemplate) return structural(n, ctx, place);
  if (n instanceof ng.TmplAstIfBlock) {
    return [
      {
        type: 'if',
        branches: n.branches.map((b) => ({ ...(b.expression ? { test: toJs(b.expression, ctx.scope) } : {}), children: children(b.children, ctx, place) })),
      },
    ];
  }
  if (n instanceof ng.TmplAstForLoopBlock) {
    const index = n.contextVariables.find((v) => v.value === '$index' && v.name !== '$index')?.name;
    const track = n.trackBy.ast;
    const byIndex = track instanceof ng.PropertyRead && (track.name === '$index' || track.name === index);
    const loop: ForNode = {
      type: 'for',
      list: toJs(n.expression, ctx.scope),
      item: n.item.name,
      index: index ?? '$index',
      ...(byIndex ? {} : { key: { code: toJs(track, ctx.scope), source: sourceOf(track, ctx.source) } }),
      children: children(n.children, ctx, place),
    };
    noteKeyedHost(loop, ctx);
    return [loop, ...(n.empty ? [{ type: 'if' as const, branches: [{ test: '!count', children: children(n.empty.children, ctx, place) }] }] : [])];
  }
  if (n instanceof ng.TmplAstSwitchBlock) {
    const on = toJs(n.expression, ctx.scope);
    const branches = n.groups.map((g) => {
      const tests = g.cases.map((c) => c.expression).filter((e): e is ng.AST => !!e);
      return { ...(tests.length ? { test: tests.map((e) => `(${on}) === (${toJs(e, ctx.scope)})`).join(' || ') } : {}), children: children(g.children, ctx, place) };
    });
    // `@default` may come first; as an `else` it has to be last.
    return [{ type: 'if', branches: [...branches.filter((b) => 'test' in b), ...branches.filter((b) => !('test' in b)).slice(0, 1)] }];
  }
  if (n instanceof ng.TmplAstDeferredBlock) return [...children(n.children, ctx, place), ...children(n.placeholder?.children ?? [], ctx, place), ...children(n.error?.children ?? [], ctx, place)];
  if (n instanceof ng.TmplAstContent) return children(n.children, ctx, place);
  return [];
}

function interpolation(value: ng.AST, ctx: TemplateContext): TemplateNode[] {
  const ast = value instanceof ng.ASTWithSource ? value.ast : value;
  if (!(ast instanceof ng.Interpolation)) return [{ type: 'expression', code: toJs(ast, ctx.scope) }];
  return ast.strings.flatMap((text, i): TemplateNode[] => [
    ...(text ? [{ type: 'text' as const, text }] : []),
    ...(i < ast.expressions.length ? [{ type: 'expression' as const, code: toJs(ast.expressions[i]!, ctx.scope) }] : []),
  ]);
}

/** `<ng-template>` and `*ngIf` / `*ngFor`. */
function structural(n: ng.TmplAstTemplate, ctx: TemplateContext, place: Place): TemplateNode[] {
  const bound = (name: string) => n.templateAttrs.find((a): a is ng.TmplAstBoundAttribute => a instanceof ng.TmplAstBoundAttribute && a.name === name)?.value;
  const inner = children(n.children, ctx, place);
  const test = bound('ngIf');
  if (test) return [{ type: 'if', branches: [{ test: toJs(test, ctx.scope), children: inner }] }];
  const of = bound('ngForOf');
  if (!of) return inner;
  const item = n.variables.find((v) => v.value === '$implicit' || !v.value)?.name ?? 'item';
  const index = n.variables.find((v) => v.value === 'index')?.name;
  const track = bound('ngForTrackBy');
  const trackAst = track instanceof ng.ASTWithSource ? track.ast : track;
  const by = trackAst instanceof ng.PropertyRead ? ctx.trackBy(trackAst.name) : undefined;
  const key = by && by.source.replace(new RegExp(`\\b${by.param}\\b`, 'g'), item);
  const loop: ForNode = { type: 'for', list: toJs(of, ctx.scope), item, ...(index ? { index } : {}), ...(key ? { key: { code: key, source: key } } : {}), children: inner };
  noteKeyedHost(loop, ctx);
  return [loop];
}

function fieldKey(path: FieldPath): string {
  return path.map((p) => ('name' in p ? p.name : '*')).join('.');
}

/** `travelers.0.email`: static, or bound when it depends on a loop index. */
function fieldAttr(path: FieldPath): string {
  if (path.every((p) => 'name' in p)) return `data-fd-field="${fieldKey(path)}"`;
  const parts = path.flatMap((p, i) => [...(i ? ["'.'"] : []), 'name' in p ? `'${p.name}'` : p.source]);
  return `[attr.data-fd-field]="'' + ${parts.join(' + ')}"`;
}

function element(n: ng.TmplAstElement, ctx: TemplateContext, outer: Place): ElementNode {
  const start = n.startSourceSpan.start.offset;
  const written = /^<([^\s/>]+)/.exec(ctx.source.slice(start, start + 200))?.[1] ?? n.name;
  const tagEnd = start + 1 + written.length;
  const text = new Map(n.attributes.map((a) => [a.name, a.value]));
  const bound = new Map(n.inputs.filter((i) => i.type === ng.BindingType.Property || i.type === ng.BindingType.Attribute || i.type === ng.BindingType.TwoWay).map((i) => [i.name, i]));
  const js = (name: string) => (bound.has(name) ? toJs(bound.get(name)!.value, ctx.scope) : undefined);

  // --- reactive form position ---
  const segment = (name: string): FieldPath => {
    if (text.has(name)) return text.get(name)!.split('.').map((x) => ({ name: x }));
    const b = bound.get(name);
    if (!b) return [];
    const ast = b.value instanceof ng.ASTWithSource ? b.value.ast : b.value;
    return ast instanceof ng.LiteralPrimitive ? [{ name: String(ast.value) }] : [{ expr: toJs(ast, ctx.scope), source: `(${sourceOf(ast, ctx.source)})` }];
  };
  const path = [...outer.path, ...segment('formArrayName'), ...segment('formGroupName')];
  const control = segment('formControlName');
  const field = control.length ? [...path, ...control] : undefined;
  if (field) ctx.field(tagEnd, fieldAttr(field));

  // `<button appButton>` is a native button whatever the component does with it.
  const isNativeControl = INTERACTIVE.has(n.name);
  const known = isNativeControl ? undefined : ctx.component(n);
  const material = MATERIAL[n.name];
  const wraps = known?.wraps ?? material?.tag;
  const native = known ? undefined : (material?.tag ?? n.name.replace(/^:\w+:/, ''));
  const isValue = VALUE_TAGS.has(wraps ?? native ?? '');
  const formName = js('formGroup');
  const isForm = n.name === 'form';
  const place: Place = { path: isForm && formName ? [] : path, inForm: outer.inForm || isForm };
  if (n.name === 'mat-form-field') {
    const label = n.children.find((c): c is ng.TmplAstElement => c instanceof ng.TmplAstElement && c.name === 'mat-label');
    if (label) place.label = staticText(label.children);
  } else if (outer.label && !isValue) place.label = outer.label;

  const attrs: TemplateAttr[] = [];
  const add = (a: TemplateAttr) => attrs.push(a);
  let tag = known ? ctx.use(known.model) : native!;

  // --- links ---
  const link = text.has('routerLink') ? { name: 'to', value: absolute(text.get('routerLink')!) } : bound.has('routerLink') ? linkAttr(bound.get('routerLink')!.value, ctx) : undefined;
  if (link && !known) {
    tag = text.has('routerLinkActive') || bound.has('routerLinkActive') ? 'FdNavLink' : 'FdLink';
    add(link);
  }

  // --- attributes ---
  for (const a of n.attributes) if (!SKIPPED_ATTRS.has(a.name) && !(n.name === 'mat-option' && a.name === 'value')) add({ name: a.name, value: a.value === '' ? (a.name === 'value' || a.name === 'alt' ? '' : true) : a.value });
  for (const [name, b] of bound) {
    if (SKIPPED_ATTRS.has(name) || CONTROL_VALUE.test(name) && isValue && tag !== 'option' && text.get('type') !== 'radio' && material?.type !== 'radio') continue;
    add({ name, code: toJs(b.value, ctx.scope) });
  }
  if (n.name === 'button' && !text.has('type') && !bound.has('type')) {
    const type = ctx.hostType(n);
    if (type) add({ name: 'type', value: type });
  }
  if (material?.type && !text.has('type')) add({ name: 'type', value: material.type });
  if (material && material.tag === 'input' && !text.has('aria-label')) {
    const own = staticText(n.children);
    if (own) add({ name: 'aria-label', value: own });
  } else if (isValue && outer.label && !text.has('aria-label')) add({ name: 'aria-label', value: outer.label });
  if (field && !text.has('name')) add(field.every((p) => 'name' in p) ? { name: 'name', value: fieldKey(field) } : { name: 'name', code: `\`${field.map((p) => ('name' in p ? p.name : `\${${p.expr}}`)).join('.')}\`` });

  // --- events ---
  const events = new Map<string, ng.AST>();
  for (const o of n.outputs) {
    if (o.type === ng.ParsedEventType.TwoWay) continue;
    const prop = isForm && (o.name === 'ngSubmit' || o.name === 'submit') ? 'onSubmit' : isValue && CHANGE_EVENTS.has(o.name) ? 'onChange' : eventProp(o.name.includes('.') ? '' : o.name);
    if (prop !== 'on' && !events.has(prop)) events.set(prop, o.handler);
  }
  for (const [prop, handler] of events) {
    const fn = handlerJs(handler, ctx.scope);
    if (prop === 'onSubmit' && formName && ctx.forms.has(formName)) add({ name: prop, code: `${formName}.handleSubmit(${fn})` });
    // A reactive control is filled through its form; its change handler is only a side effect.
    else if (!(prop === 'onChange' && field)) add({ name: prop, code: fn });
  }
  for (const [name, b] of bound) {
    if (b.type !== ng.BindingType.TwoWay) continue;
    const write = handlerJs(new ng.Binary(b.value.span, b.value.sourceSpan, '=', b.value instanceof ng.ASTWithSource ? b.value.ast : b.value, new ng.PropertyRead(b.value.span, b.value.sourceSpan, b.value.sourceSpan, new ng.ImplicitReceiver(b.value.span, b.value.sourceSpan), '$event')), ctx.scope);
    if (isValue) {
      if (!events.has('onChange') && !field) add({ name: 'onChange', code: write });
    } else add({ name: eventProp(`${name}Change`), code: write });
  }
  if (bound.has('formControl') && isValue && !events.has('onChange')) add({ name: 'onChange', code: `() => set_${(js('formControl') ?? 'value').split('.').pop()!.replace(/\W/g, '')}()` });

  const kids = material?.tag === 'input' ? [] : children(n.children, ctx, place);
  if (field && isValue) {
    const type = text.get('type') ?? material?.type;
    const key = fieldKey(field);
    const hint = ctx.hints.get(key) ?? {};
    if (type) hint.type = type;
    if ((wraps ?? native) === 'select') hint.options = staticOptions(n.children);
    if (type === 'radio' && text.get('value')) hint.options = [...(hint.options ?? []), text.get('value')!];
    ctx.hints.set(key, hint);
  }
  // A radio group is one field; its buttons carry the options.
  if (n.name === 'mat-radio-group' && field) {
    const options = n.children.flatMap((c) => (c instanceof ng.TmplAstElement && c.name === 'mat-radio-button' ? (c.attributes.find((a) => a.name === 'value')?.value ?? []) : []));
    ctx.hints.set(fieldKey(field), { type: 'radio', ...(options.length ? { options } : {}) });
  }

  const self: ElementNode = { type: 'element', tag, written, start, tagEnd, attrs, children: kids };
  if (!known || known.wraps) return self;
  // A component's host element is always in the DOM, so a list key can go on it even though the component itself takes no attributes.
  // On a native host (`<tr appRow>`), what isn't an input or output of the component belongs to the element.
  const own = new Set([...[...known.model.inputs.keys()], ...[...known.model.outputs.keys()].map(eventProp)]);
  const host = n.name.includes('-') ? [] : attrs.filter((a) => 'name' in a && !own.has(a.name));
  self.attrs = attrs.filter((a) => !host.includes(a));
  return { type: 'element', tag: n.name, written, start, tagEnd, attrs: host, children: [self] };
}

/** `@for (o of orders; track o.id) { <app-order-card [order]="o" /> }`: remember where the item's key would go. */
function noteKeyedHost(loop: ForNode, ctx: TemplateContext): void {
  const [host, ...rest] = loop.children.filter((c) => c.type !== 'text' || c.text.trim());
  if (!loop.key || rest.length > 0 || host?.type !== 'element' || host.tagEnd === undefined) return;
  const [component] = host.children;
  if (component?.type === 'element' && component.tagEnd === host.tagEnd) ctx.keyedHost(component.tag, host.tagEnd, loop.key.source);
}

/** `<option>` / `<mat-option>` values, when all of them are static. */
function staticOptions(nodes: readonly ng.TmplAstNode[]): string[] | undefined {
  const out: string[] = [];
  for (const n of nodes) {
    if (n instanceof ng.TmplAstText && !n.value.trim()) continue;
    if (!(n instanceof ng.TmplAstElement) || (n.name !== 'option' && n.name !== 'mat-option') || n.inputs.some((i) => i.name === 'value' || i.name === 'ngValue')) return undefined;
    // The runtime picks a `<mat-option>` by what it shows; its value is never in the DOM.
    const v = (n.name === 'option' ? n.attributes.find((a) => a.name === 'value')?.value : undefined) ?? staticText(n.children);
    if (v) out.push(v);
  }
  return out.length ? out : undefined;
}

const absolute = (p: string) => (p.startsWith('/') ? p : p === '' ? '/' : p);

/** `[routerLink]="['/trips', t.ref]"` → `/trips/${t.ref}`. */
function linkAttr(value: ng.AST, ctx: TemplateContext): TemplateAttr {
  const ast = value instanceof ng.ASTWithSource ? value.ast : value;
  if (ast instanceof ng.LiteralPrimitive) return { name: 'to', value: absolute(String(ast.value)) };
  if (!(ast instanceof ng.LiteralArray)) return { name: 'to', code: toJs(ast, ctx.scope) };
  const parts = ast.expressions.map((e) => (e instanceof ng.LiteralPrimitive ? { text: String(e.value) } : { code: toJs(e, ctx.scope) }));
  const joined = parts
    .map((p, i) => {
      const s = 'text' in p ? p.text!.replace(/^\/+|\/+$/g, '') : `\${${p.code}}`;
      return i === 0 ? ('text' in p && p.text!.startsWith('/') ? (s ? `/${s}` : '') : s) : `/${s}`;
    })
    .join('');
  return parts.every((p) => 'text' in p) ? { name: 'to', value: joined || '/' } : { name: 'to', code: `\`${joined}\`` };
}
