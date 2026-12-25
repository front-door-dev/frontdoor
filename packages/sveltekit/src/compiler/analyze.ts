import { posix, resolve } from 'node:path';
import type * as t from '@babel/types';
import { parse, type AST } from 'svelte/compiler';
import type { Diagnostic } from '@front-door/core';
import {
  analyzeApp,
  emitModule,
  inlineSchemaFactories,
  objectEntries,
  pageRoutes,
  pascal,
  Project,
  readSources,
  toPosix,
  unwrap,
  usesZod3,
  walk,
  type AppAnalysis,
  type FrontdoorOptions,
  type ImportAlias,
  type Injection,
  type VirtualComponent,
  type VirtualModule,
} from '@front-door/adapter-kit/compiler';
import { folderOf, readRoutes, routeFileName } from './routes';
import { adaptedSchema, plainModule, readScript, type ScriptModel, type SuperForm } from './script';
import { convertTemplate, nodesIn, wrappedControl, type SnippetComponent, type WrappedControl } from './template';

export interface SvelteAnalysis extends AppAnalysis {
  /** Component files, with the content the analysis saw. */
  sources: ReadonlyMap<string, string>;
}

export interface SvelteAppContext {
  aliases?: readonly ImportAlias[];
  /** Folder with the routes, relative to the root. Default `src/routes`. */
  routesDir?: string;
}

interface Component {
  file: string;
  code: string;
  name: string;
  ast: AST.Root;
  script: ScriptModel;
  wraps?: WrappedControl;
}

/** An expression to use in another module, with the imports it needs there. */
interface Reference {
  code: string;
  imports: string[];
}

const SOURCES = /\.(svelte|[mc]?[jt]s)$/;
const ROUTE_MODULES = ['+page.server', '+page', '+layout.server', '+layout'].flatMap((f) => [`${f}.ts`, `${f}.js`]);

const componentNameOf = (file: string) => {
  const base = posix.basename(file, '.svelte');
  const name = pascal(base === 'index' ? posix.basename(posix.dirname(file)) : base) || 'Component';
  return /^[A-Z]/.test(name) ? name : `C${name}`;
};

/** The text of `<title>` without the name of the site: `Trips · Wayfare` → `Trips`. */
function titleOf(ast: AST.Root | undefined): string | undefined {
  const title = ast && nodesIn(ast.fragment).find((n) => n.type === 'TitleElement');
  if (!title || !('fragment' in title) || !title.fragment.nodes.every((n) => n.type === 'Text')) return undefined;
  const text = title.fragment.nodes.map((n) => (n as AST.Text).data).join('').trim();
  return text.split(/\s+[|·–—-]\s+/)[0]!.trim() || undefined;
}

const isNamed = (n: t.CallExpression, name: string) => n.callee.type === 'Identifier' && n.callee.name === name;

/** What `+page.server.ts` and its kind say about the page's forms. */
class RouteModules {
  constructor(
    private readonly project: Project,
    private readonly plain: ReadonlyMap<string, string>,
  ) {}

  /** Schema behind the form that `load` returns as `key`. */
  loaded(dir: string, key: string): Reference | undefined {
    for (const name of ROUTE_MODULES) {
      const mod = this.project.modules.get(`${dir}/${name}`);
      if (!mod) continue;
      const calls = new Map<string, t.Node>();
      const all: t.Node[] = [];
      const inits = new Map<string, t.Node>();
      const validated = (n: t.Node | null | undefined): t.Node | undefined => {
        let e = n ? unwrap(n) : undefined;
        if (e?.type === 'AwaitExpression') e = unwrap(e.argument);
        if (e?.type === 'Identifier') return inits.get(e.name);
        return e?.type === 'CallExpression' && isNamed(e, 'superValidate') ? e.arguments.map(adaptedSchema).find(Boolean) : undefined;
      };
      walk(mod.ast.program, (n) => {
        if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier') {
          const schema = validated(n.init);
          if (schema) inits.set(n.id.name, schema);
        }
        if (n.type === 'CallExpression') {
          const schema = validated(n);
          if (schema) all.push(schema);
        }
        if (n.type === 'ReturnStatement' && n.argument) {
          const e = unwrap(n.argument);
          if (e.type === 'ObjectExpression') for (const [k, v] of objectEntries(e)) {
              const schema = validated(v);
              if (schema && !calls.has(k)) calls.set(k, schema);
            }
        }
      });
      const schema = calls.get(key) ?? (new Set(all.map((n) => mod.code.slice(n.start!, n.end!))).size === 1 ? all[0] : undefined);
      const ref = schema && this.reference(mod.file, schema);
      if (ref) return ref;
    }
    return undefined;
  }

  /** Schema a form action checks its data with: `schema.safeParse(Object.fromEntries(data))`, `superValidate(request, zod4(schema))`. */
  action(dir: string, name: string): Reference | undefined {
    const mod = this.project.modules.get(`${dir}/+page.server.ts`) ?? this.project.modules.get(`${dir}/+page.server.js`);
    const local = mod?.locals.get('actions');
    const actions = local && unwrap(local);
    const fn = actions?.type === 'ObjectExpression' ? objectEntries(actions).get(name) : undefined;
    if (!mod || !fn) return undefined;
    let schema: t.Node | undefined;
    walk(fn, (n) => {
      if (schema || n.type !== 'CallExpression') return;
      if (isNamed(n, 'superValidate')) schema = n.arguments.map(adaptedSchema).find(Boolean);
      else if (n.callee.type === 'MemberExpression' && n.callee.property.type === 'Identifier' && /^(safeP|p)arse(Async)?$/.test(n.callee.property.name) && n.arguments[0]) {
        // `v.safeParse(schema, data)` in Valibot, `schema.safeParse(data)` in Zod.
        const [first, second] = n.arguments;
        const subject = second && first.type === 'Identifier' ? first : unwrap(n.callee.object);
        if (subject.type === 'Identifier' && subject.name !== 'JSON') schema = subject;
      }
    });
    const ref = schema && this.reference(mod.file, schema);
    // Form data is text. A schema for the text of a checkbox says less than the checkbox itself.
    return ref && !/literal\(\s*['"]on['"]/.test(this.definition(mod.file, schema!)) ? ref : undefined;
  }

  private definition(file: string, n: t.Node): string {
    const sym = n.type === 'Identifier' ? this.project.resolveBinding(file, n.name) : undefined;
    return sym?.node && sym.external === undefined ? (this.plain.get(sym.file) ?? '').slice(sym.node.start!, sym.node.end!) : '';
  }

  /** Make an expression of `file` usable in another module. */
  private reference(file: string, n: t.Node): Reference | undefined {
    const code = this.plain.get(file)!;
    if (n.type !== 'Identifier') return { code: code.slice(n.start!, n.end!), imports: [...this.imports(file, n)] };
    const sym = this.project.resolveBinding(file, n.name);
    if (!sym?.node || sym.external !== undefined) return undefined;
    const mod = this.project.modules.get(sym.file)!;
    const exported = [...mod.exports].find(([, x]) => 'local' in x && x.local === sym.name)?.[0];
    if (exported && exported !== 'default') return { code: 'fdSchema', imports: [`import { ${exported} as fdSchema } from ${JSON.stringify(sym.file)};`] };
    // Private to the server module: SvelteKit allows no other exports there.
    return { code: this.definition(file, n), imports: [...this.imports(sym.file, sym.node)] };
  }

  private *imports(file: string, n: t.Node): Generator<string> {
    const mod = this.project.modules.get(file)!;
    const names = new Set<string>();
    walk(n, (x) => {
      if (x.type === 'Identifier') names.add(x.name);
    });
    for (const name of names) {
      const imp = mod.imports.get(name);
      if (imp) {
        const from = this.project.resolveImport(file, imp.source) ?? imp.source;
        yield imp.imported === '*' ? `import * as ${name} from ${JSON.stringify(from)};` : imp.imported === 'default' ? `import ${name} from ${JSON.stringify(from)};` : `import { ${imp.imported} as ${name} } from ${JSON.stringify(from)};`;
      }
    }
  }
}

/** Analyze a SvelteKit app and produce its Frontdoor manifest and the attributes to inject. */
export async function analyzeSvelte(rawRoot: string, options: FrontdoorOptions = {}, context: SvelteAppContext = {}): Promise<SvelteAnalysis> {
  const root = toPosix(resolve(rawRoot));
  const routesDir = posix.join(root, toPosix(context.routesDir ?? 'src/routes'));
  const files = await readSources(root, options.srcDirs ?? ['src'], SOURCES);
  const diagnostics: Diagnostic[] = [];
  const plain = new Map<string, string>();
  const sources = new Map<string, string>();
  for (const [file, code] of files) (file.endsWith('.svelte') ? sources : plain).set(file, file.endsWith('.svelte') ? code : plainModule(code));
  const aliases: ImportAlias[] = [...(context.aliases ?? [])];
  if (!aliases.some((a) => String(a.find).includes('$lib'))) aliases.push({ find: '$lib', replacement: `${root}/src/lib` });

  // --- read every component ---
  const components = new Map<string, Component>();
  for (const [file, code] of sources) {
    const at = { file, line: 1, column: 0 };
    let ast: AST.Root;
    try {
      ast = parse(code, { filename: file, modern: true });
    } catch (e) {
      // Svelte's compiler stops the build with the same message, unless a preprocessor turns the file into something else.
      diagnostics.push({ level: 'warning', message: `Could not parse ${posix.relative(root, file)}: ${(e as Error).message.split('\n')[0]}`, source: at });
      continue;
    }
    const content = (s: AST.Script | null) => {
      const p = s?.content as unknown as { start: number; end: number } | undefined;
      return p ? code.slice(p.start, p.end) : '';
    };
    let markup = code;
    for (const s of [ast.module, ast.instance, ast.css]) if (s) markup = markup.slice(0, s.start) + ' '.repeat(s.end - s.start) + markup.slice(s.end);
    try {
      components.set(file, { file, code, name: (file.startsWith(`${routesDir}/`) ? routeFileName(file, routesDir) : undefined) ?? componentNameOf(file), ast, script: readScript(content(ast.module), content(ast.instance), markup) });
    } catch (e) {
      diagnostics.push({ level: 'warning', message: `Could not read the script: ${(e as Error).message}`, source: at });
    }
  }

  // --- what each tag refers to, also through `$lib/ui/index.ts` and `import * as Card` ---
  const names = new Project(root, aliases);
  for (const [file, code] of plain) names.addSource(file, code);
  for (const c of components.values()) names.addSource(`${c.file}.tsx`, `${c.script.head.replace(/\bexport\s+default\b/g, '')}\nexport default function ${c.name}__() {}`);
  const lookup = (c: Component, tag: string): Component | undefined => {
    if (tag === 'svelte:self') return c;
    const from = `${c.file}.tsx`;
    const [first, member, deeper] = tag.split('.');
    if (!first || deeper) return undefined;
    const sym = member ? names.resolveMember(from, first, member) : names.resolveBinding(from, first);
    return sym && sym.external === undefined && sym.file !== from ? components.get(sym.file.replace(/\.tsx$/, '')) : undefined;
  };

  // A kit component can wrap another one (`IconButton` around `Button`), so look until nothing new is found.
  for (let changed = true; changed; ) {
    changed = false;
    for (const c of components.values()) {
      if (c.wraps) continue;
      const wraps = wrappedControl(c.ast.fragment, c.code, c.script, (tag) => lookup(c, tag)?.wraps);
      if (wraps) {
        c.wraps = wraps;
        changed = true;
      }
    }
  }

  // --- turn them into virtual modules ---
  const zod3 = usesZod3(root);
  const modules = new RouteModules(names, plain);
  const injections: Injection[] = [];
  const virtual: VirtualModule[] = [];
  for (const c of components.values()) {
    const { script } = c;
    const imports = new Set<string>();
    const statements: string[] = [];
    const snippets: SnippetComponent[] = [];
    const dir = posix.dirname(c.file);
    const isRoute = posix.basename(c.file).startsWith('+');
    let refs = 0;
    const use = (ref: Reference): string => {
      const own = `fdSchema${++refs}`;
      for (const i of ref.imports) if (i.includes(' as fdSchema }')) imports.add(i.replace(' as fdSchema }', ` as ${own} }`));
        else {
          const name = /(?:as |^import )([\w$]+)(?: \})? from/.exec(i)?.[1];
          if (!name || !script.imports.has(name)) imports.add(i);
        }
      return ref.code === 'fdSchema' ? own : ref.code;
    };
    const managed = (id: string, schema: string, values = '{}') => statements.push(`const ${id} = useForm({ resolver: zodResolver(${schema}), defaultValues: ${values} });`);
    const declared = new Set<SuperForm>();

    const submit = ({ action, superForm }: { action?: string; superForm?: SuperForm }): string => {
      // `?/create`, `/login`, `/cart?/clear`
      const [path, query] = (action ?? '').split('?') as [string, string?];
      const name = query?.startsWith('/') ? query.slice(1).split('&')[0]! : undefined;
      const own = name ?? path.split('/').filter((s) => /^[a-z][\w-]*$/i.test(s)).at(-1) ?? `submit${c.name}`;
      const handler = own.replace(/-(\w)/g, (_, x: string) => x.toUpperCase());
      if (superForm) {
        const found = superForm.schema ?? (() => {
          const ref = (isRoute && superForm.loaded ? modules.loaded(dir, superForm.loaded) : undefined) ?? (isRoute ? modules.action(dir, name ?? 'default') : undefined);
          return ref && use(ref);
        })();
        if (!found) return handler;
        if (!declared.has(superForm)) managed(superForm.id, found, superForm.values);
        declared.add(superForm);
        return `${superForm.id}.handleSubmit(${handler})`;
      }
      const target = path.startsWith('/') ? folderOf(path, files.keys(), routesDir) : isRoute ? dir : undefined;
      const ref = target ? modules.action(target, name ?? 'default') : undefined;
      if (!ref) return handler;
      const id = `fdAction${statements.length + 1}`;
      managed(id, use(ref));
      return `${id}.handleSubmit(${handler})`;
    };

    const roots = convertTemplate(c.ast.fragment, {
      source: c.code,
      script,
      component: (tag) => {
        const target = lookup(c, tag);
        if (!target) return undefined;
        let name = tag;
        if (tag === 'svelte:self') name = c.name;
        else if (tag.includes('.')) {
          // `<Dialog.Close>`: the analysis reads plain names only.
          name = script.imports.has(tag.replace('.', '')) ? `Fd${tag.replace('.', '')}` : tag.replace('.', '');
          imports.add(`import ${name} from ${JSON.stringify(target.file)};`);
        }
        return { name, ...(target.wraps ? { wraps: target.wraps } : {}) };
      },
      field: (pos, attr) => injections.push({ file: c.file, pos, attr }),
      submit,
      ...(c.wraps ? { wraps: c.wraps } : {}),
      snippet: (s) => snippets.push(s),
    });

    const written = [script.body, ...statements].join('\n');
    const { code: body, imports: schemaImports } = zod3
      ? inlineSchemaFactories(written, (name) => {
          const sym = names.resolveBinding(`${c.file}.tsx`, name);
          return sym && sym.external === undefined && plain.has(sym.file) ? { code: plain.get(sym.file)!, name: sym.name, from: sym.file } : undefined;
        })
      : { code: written, imports: [] };
    for (const i of schemaImports) if (!script.imports.has(/\{ (\S+) \}/.exec(i)![1]!)) imports.add(i);
    const head = ["import { Link as FdLink, NavLink as FdNavLink } from 'react-router';", ...imports, script.head].join('\n');

    const isTaken = (name: string) => script.imports.has(name) || new RegExp(`\\b(?:const|let|function|class|interface|type|enum)\\s+${name}\\b`).test(script.head);
    const own = isTaken(c.name) ? `${c.name}View` : c.name;
    const locals = [...script.props].filter(([, local], i, all) => all.findIndex(([, x]) => x === local) === i);
    const declares = (name: string) => new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(body);
    const page: VirtualComponent = {
      name: own,
      source: { file: c.file, code: c.code },
      exported: 'default',
      props: locals.map(([name, local]) => (name === local ? name : `${JSON.stringify(name)}: ${local}`)),
      ...(c.wraps ? { rest: '$$rest' } : {}),
      body,
      roots,
    };
    const parts = snippets.map((s): VirtualComponent => ({
      name: s.name,
      source: page.source,
      props: s.params,
      // A snippet can use everything its component declares.
      body: s.params.some((p) => p.match(/[\w$]+/g)!.some(declares)) ? '' : body,
      roots: s.roots,
    }));
    const byLocal = new Map([...script.props].map(([name, local]) => [local, name]));
    const wholeProps = [...script.rest].find((r) => !r.startsWith('$$') && new RegExp(`\\b${r}\\s*(?::[^=]+)?=\\s*\\$props\\(`).test(c.code));
    virtual.push({
      ...emitModule(head, [page, ...parts]),
      file: `${c.file}.tsx`,
      source: c.file,
      // Without destructuring, a prop is `props.offer` in the template.
      toTemplate: (e) => (wholeProps ? e.replace(/^[A-Za-z_$][\w$]*/, (name) => (byLocal.has(name) ? `${wholeProps}.${name}` : name)) : e),
    });
  }

  const pages = readRoutes(sources.keys(), routesDir, (file) => titleOf(components.get(file)?.ast));
  const result = await analyzeApp(
    root,
    { virtual, plain, injections, diagnostics, routes: (project) => pageRoutes(pages, project) },
    options,
    { framework: 'sveltekit', syntax: { key: (e) => `data-fd-key={String(${e})}` }, noRoutes: `No pages found in ${posix.relative(root, routesDir)}.` },
    aliases,
  );
  return { ...result, sources };
}
