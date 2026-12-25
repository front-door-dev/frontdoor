import { posix, resolve } from 'node:path';
import * as ng from '@angular/compiler';
import type * as t from '@babel/types';
import type { Diagnostic } from '@front-door/core';
import {
  analyzeApp,
  blankDecorators,
  emitModule,
  localName,
  parseModule,
  readSources,
  RouteObjects,
  toPosix,
  walk,
  type AppAnalysis,
  type FrontdoorOptions,
  type Injection,
  type Project,
  type TemplateNode,
  type VirtualComponent,
  type VirtualModule,
} from '@front-door/adapter-kit/compiler';
import { componentBody, findComponents, findHostTypes, returnedBy, stateSetter, type ComponentModel } from './class-model';
import { convertTemplate, INTERACTIVE, type KnownComponent } from './template';
import { defaultValues, toZod, type ControlHint } from './forms';
import type { TemplateScope } from './expression';

/** `data-fd-key` in Angular's template syntax. */
const keyAttr = (expression: string) => `[attr.data-fd-key]="${expression.replaceAll('"', "'")}"`;

export interface AngularAnalysis extends AppAnalysis {
  /** Files whose content changes when tagged, with the content the analysis saw. */
  sources: ReadonlyMap<string, string>;
}

const SOURCES = /\.(ts|html)$/;
const VALUE = new Set(['input', 'select', 'textarea']);

interface ParsedTemplate {
  file: string;
  code: string;
  nodes: ng.TmplAstNode[];
  /** Quote of the string literal an inline template is written in. */
  quote?: string;
}

function parseComponentTemplate(m: ComponentModel, sources: ReadonlyMap<string, string>, diagnostics: Diagnostic[]): ParsedTemplate | undefined {
  const at = { file: m.file, line: m.node.loc?.start.line ?? 1, column: m.node.loc?.start.column ?? 0 };
  const parse = (file: string, code: string, range?: { start: t.Node }): ng.TmplAstNode[] => {
    const lit = range?.start;
    const parsed = ng.parseTemplate(code, file, {
      preserveWhitespaces: true,
      leadingTriviaChars: [],
      ...(lit ? { escapedString: true, range: { startPos: lit.start! + 1, endPos: lit.end! - 1, startLine: (lit.loc?.start.line ?? 1) - 1, startCol: (lit.loc?.start.column ?? 0) + 1 } } : {}),
    });
    for (const e of parsed.errors ?? []) diagnostics.push({ level: 'warning', message: `Template of ${m.name}: ${e.msg}`, source: { file, line: e.span.start.line + 1, column: e.span.start.col } });
    return parsed.nodes;
  };
  const { inline, url } = m.template;
  if (inline) {
    if (inline.type === 'TemplateLiteral' && inline.expressions.length) {
      diagnostics.push({ level: 'warning', message: `The template of ${m.name} is built with \${…}, so Frontdoor cannot read it.`, source: at });
      return undefined;
    }
    return { file: m.file, code: m.code, nodes: parse(m.file, m.code, { start: inline }), quote: m.code[inline.start!]! };
  }
  if (!url) return undefined;
  const file = posix.join(posix.dirname(m.file), url);
  const code = sources.get(file);
  if (code === undefined) {
    diagnostics.push({ level: 'warning', message: `Could not find ${url}, the template of ${m.name}.`, source: at });
    return undefined;
  }
  return { file, code, nodes: parse(file, code) };
}

const elementsIn = (nodes: readonly ng.TmplAstNode[]): ng.TmplAstElement[] => {
  const out: ng.TmplAstElement[] = [];
  const visit = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(visit);
    if (n instanceof ng.TmplAstElement) out.push(n);
    if (n && typeof n === 'object') for (const k of ['children', 'branches', 'groups', 'empty', 'placeholder'] as const) if (k in n) visit((n as Record<string, unknown>)[k]);
  };
  visit(nodes);
  return out;
};

/** The native control a kit component decorates (`<app-button>` → button), if that is all it does. */
function wrappedControl(m: ComponentModel, nodes: readonly ng.TmplAstNode[]): ng.TmplAstElement | undefined {
  const controls = elementsIn(nodes).filter((e) => INTERACTIVE.has(e.name));
  const [only] = controls;
  if (controls.length !== 1 || !only) return undefined;
  if (VALUE.has(only.name)) return m.isField ? only : undefined;
  const acts = only.outputs.some((o) => o.name === 'click') || only.attributes.some((a) => a.name === 'routerLink' || a.name === 'href') || only.inputs.some((i) => i.name === 'routerLink' || i.name === 'href');
  return acts ? undefined : only;
}

/** Finds what applies to an element by Angular's own selector rules. */
class Selectors<T> {
  private readonly matcher = new ng.SelectorMatcher<T>();

  add(selectors: string, value: T): void {
    try {
      this.matcher.addSelectables(ng.CssSelector.parse(selectors), value);
    } catch {
      // Angular reports a bad selector itself.
    }
  }

  find(n: ng.TmplAstElement): T | undefined {
    const css = new ng.CssSelector();
    css.setElement(n.name);
    for (const a of n.attributes) {
      css.addAttribute(a.name, a.value);
      if (a.name === 'class') for (const c of a.value.split(/\s+/)) if (c) css.addClassName(c);
    }
    for (const a of [...n.inputs, ...n.outputs]) css.addAttribute(a.name, '');
    let found: T | undefined;
    this.matcher.match(css, (_, value) => (found ??= value));
    return found;
  }
}

/** Make injected text safe inside the string literal an inline template is written in. */
const escapeFor = (quote: string | undefined, text: string) => (quote ? text.replaceAll('\\', '\\\\').replaceAll(quote, `\\${quote}`) : text);

function angularRoutes(project: Project) {
  const reader = new RouteObjects(project, {
    componentKeys: ['component', 'loadComponent'],
    childrenKeys: ['children', 'loadChildren'],
    redirectKeys: ['redirectTo'],
    normalizePath: (p) => (p === '**' ? '*' : p),
  });
  const nodes = [];
  for (const mod of project.modules.values()) {
    const roots: t.Node[] = [];
    walk(mod.ast.program, (n) => {
      if (n.type !== 'CallExpression' || !n.arguments[0]) return;
      const { callee } = n;
      if (callee.type === 'Identifier' && callee.name === 'provideRouter') roots.push(n.arguments[0]);
      if (callee.type === 'MemberExpression' && callee.object.type === 'Identifier' && callee.object.name === 'RouterModule' && callee.property.type === 'Identifier' && callee.property.name === 'forRoot') roots.push(n.arguments[0]);
    });
    for (const r of roots) nodes.push(...reader.array(mod.file, r));
  }
  return reader.flatten(nodes);
}

/** Analyze an Angular app and produce its Frontdoor manifest and the attributes to inject. */
export async function analyzeAngular(rawRoot: string, options: FrontdoorOptions = {}): Promise<AngularAnalysis> {
  const root = toPosix(resolve(rawRoot));
  const sources = await readSources(root, options.srcDirs ?? ['src'], SOURCES);
  const diagnostics: Diagnostic[] = [];
  const plain = new Map<string, string>();
  const models: ComponentModel[] = [];
  const asts = new Map<string, t.File>();
  const hostTypes = new Selectors<string>();
  for (const [file, code] of sources) {
    if (!file.endsWith('.ts')) continue;
    if (/@(Component|NgModule|Directive)\b/.test(code)) {
      try {
        const ast = parseModule(code);
        const found = findComponents(file, code, ast);
        for (const h of findHostTypes(ast)) hostTypes.add(h.selector, h.type);
        if (found.length) {
          asts.set(file, ast);
          models.push(...found);
          continue;
        }
      } catch {
        // reported when the compiler core parses it
      }
    }
    plain.set(file, blankDecorators(code));
  }

  const templates = new Map<ComponentModel, ParsedTemplate>();
  const known = new Selectors<KnownComponent>();
  const wrapped = new Map<ComponentModel, ng.TmplAstElement>();
  for (const m of models) {
    const tpl = parseComponentTemplate(m, sources, diagnostics);
    if (tpl) templates.set(m, tpl);
    const control = tpl && wrappedControl(m, tpl.nodes);
    if (control) wrapped.set(m, control);
    for (const s of m.selectors) {
      known.add(s, { model: m, ...(control ? { wraps: control.name } : {}) });
      if (m.hostType) hostTypes.add(s, m.hostType);
    }
  }

  const injections: Injection[] = [];
  const keyedHosts: { component: string; file: string; pos: number; key: string }[] = [];
  const quotes = new Map<string, { start: number; end: number; quote: string }[]>();
  const virtual: VirtualModule[] = [];
  for (const [file, ast] of asts) {
    const code = sources.get(file)!;
    const own = models.filter((m) => m.file === file);
    const imports = new Map<string, string>();
    const local = new Set<string>();
    for (const s of ast.program.body) {
      if (s.type === 'ImportDeclaration') for (const x of s.specifiers) local.add(x.local.name);
      const d = s.type === 'ExportNamedDeclaration' ? s.declaration : s;
      if (d?.type === 'ClassDeclaration' && d.id) local.add(d.id.name);
      if (d?.type === 'FunctionDeclaration' && d.id) local.add(d.id.name);
      if (d?.type === 'VariableDeclaration') for (const v of d.declarations) if (v.id.type === 'Identifier') local.add(v.id.name);
    }
    const use = (m: ComponentModel): string => {
      if (m.file !== file && !local.has(m.name)) imports.set(m.name, m.file.replace(/\.ts$/, ''));
      return m.name;
    };

    // Everything in the module except its components.
    let head = blankDecorators(code);
    for (const m of [...own].sort((a, b) => b.statement.start! - a.statement.start!)) {
      const from = Math.min(m.statement.start!, ...(m.node.decorators ?? []).map((d) => d.start!));
      head = head.slice(0, from) + head.slice(m.statement.end!);
    }

    const taken = new Set(local);
    const hoisted: string[] = [];
    const signalInputs = new Map<string, Set<string>>();
    const components: VirtualComponent[] = own.map((m) => {
      const tpl = templates.get(m);
      const scope: TemplateScope = { signals: m.signals, state: m.state, outputs: new Set([...m.outputs.keys(), ...m.outputs.values()]), setter: stateSetter(m) };
      const hints = new Map<string, ControlHint>();
      if (tpl?.quote) {
        const { inline } = m.template;
        quotes.set(file, [...(quotes.get(file) ?? []), { start: inline!.start!, end: inline!.end!, quote: tpl.quote }]);
      }
      let roots: TemplateNode[] = tpl
        ? convertTemplate(tpl.nodes, {
            source: tpl.code,
            scope,
            component: (n) => known.find(n),
            hostType: (n) => hostTypes.find(n),
            use,
            forms: new Set(m.forms.keys()),
            hints,
            keyedHost: (component, pos, key) => keyedHosts.push({ component, file: tpl.file, pos, key }),
            field: (pos, attr) => injections.push({ file: tpl.file, pos, attr }),
            trackBy: (name) => {
              const method = m.node.body.body.find((x) => (x.type === 'ClassMethod' || x.type === 'ClassProperty') && x.key.type === 'Identifier' && x.key.name === name);
              const fn = method?.type === 'ClassProperty' ? method.value : method;
              const params = fn && 'params' in fn ? (fn.params as t.Node[]) : [];
              const ret = returnedBy(fn);
              return ret && params[1]?.type === 'Identifier' ? { param: params[1].name, source: m.code.slice(ret.start!, ret.end!) } : undefined;
            },
          })
        : [];
      const control = wrapped.get(m);
      if (control) spreadOnto(roots, control.startSourceSpan.start.offset);
      for (const d of m.dialogs) {
        const target = models.find((x) => x.name === d);
        if (target) roots = [...roots, { type: 'element', tag: use(target), attrs: [], children: [] }];
      }
      const { hoisted: constants, body } = componentBody(m, taken, (name, model) => `useForm({ resolver: zodResolver(${toZod(model, hints)}), defaultValues: ${defaultValues(model, m.patched.get(name) ?? new Set())} })`);
      if (constants) hoisted.push(constants);
      signalInputs.set(m.name, new Set([...m.signals]));
      const props = [...[...m.inputs].map(([pub, member]) => (pub === localName(member) ? pub : `${JSON.stringify(pub)}: ${localName(member)}`)), ...[...m.outputs.keys()].map((o) => `on${o.charAt(0).toUpperCase()}${o.slice(1)}`)];
      return {
        name: m.name,
        source: tpl ?? { file, code },
        exported: m.statement.type === 'ExportDefaultDeclaration' ? 'default' : m.statement.type === 'ExportNamedDeclaration' ? 'named' : false,
        props: [...new Set(props)],
        ...(control ? { rest: '$attrs' } : {}),
        body,
        roots,
      };
    });
    const signals = new Set([...signalInputs.values()].flatMap((s) => [...s]));
    const lines = [`import { Link as FdLink, NavLink as FdNavLink } from 'react-router';`, ...[...imports].map(([name, from]) => `import { ${name} } from ${JSON.stringify(from)};`)];
    virtual.push({
      ...emitModule([...lines, head, ...hoisted].join('\n'), components),
      file: file.replace(/\.ts$/, '.tsx'),
      source: file,
      // A key carried in through a signal input is read by calling it: `offer.id` → `offer().id`.
      toTemplate: (e) => e.replace(/^[A-Za-z_$][\w$]*/, (name) => (signals.has(name) ? `${name}()` : name)),
    });
  }

  const result = await analyzeApp(root, { virtual, plain, injections, diagnostics, routes: angularRoutes }, options, {
    framework: 'angular',
    syntax: { key: keyAttr },
    noRoutes: 'No Angular routes found (provideRouter / RouterModule.forRoot).',
  });
  // The analysis keys a component where it is first listed. Its host is in the DOM everywhere, so key the other lists too.
  const at = (i: { file: string; pos: number }) => `${i.file}@${i.pos}`;
  const keyed = new Set(result.injections.filter((i) => i.attr.startsWith('[attr.data-fd-key]')).map(at));
  const listed = new Set(keyedHosts.filter((h) => keyed.has(at(h))).map((h) => h.component));
  const others = keyedHosts.filter((h) => listed.has(h.component) && !keyed.has(at(h))).map((h): Injection => ({ file: h.file, pos: h.pos, attr: keyAttr(h.key) }));
  return {
    ...result,
    injections: [...result.injections, ...others].map((i) => {
      const q = quotes.get(i.file)?.find((r) => i.pos > r.start && i.pos < r.end);
      return q ? { ...i, attr: escapeFor(q.quote, i.attr) } : i;
    }),
    sources,
  };
}

/** Let attributes on a kit component's host count as attributes of the control it wraps. */
function spreadOnto(nodes: TemplateNode[], start: number): void {
  for (const n of nodes) {
    if (n.type === 'element') {
      if (n.start === start) n.attrs.push({ spread: '$attrs' });
      spreadOnto(n.children, start);
    } else if (n.type === 'if') n.branches.forEach((b) => spreadOnto(b.children, start));
    else if (n.type === 'for') spreadOnto(n.children, start);
  }
}
