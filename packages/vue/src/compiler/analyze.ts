import { existsSync, readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { parse, type SFCDescriptor } from '@vue/compiler-sfc';
import { parserOptions } from '@vue/compiler-dom';
import type { Diagnostic } from '@front-door/core';
import type * as t from '@babel/types';
import {
  analyzeApp,
  emitModule,
  inlineSchemaFactories,
  pageRoutes,
  pascal,
  Project,
  readSources,
  RouteObjects,
  toPosix,
  usesZod3,
  walk,
  type AppAnalysis,
  type FrontdoorOptions,
  type ImportAlias,
  type Injection,
  type Page,
  type VirtualModule,
} from '@front-door/adapter-kit/compiler';
import { plainModule, readScript, type ScriptModel, type TypeFiles } from './script';
import { convertTemplate, plainTag, quoted, wrappedControl, type WrappedControl } from './template';

export interface VueAnalysis extends AppAnalysis {
  /** Component files, with the content the analysis saw. */
  sources: ReadonlyMap<string, string>;
}

/** What a meta-framework (Nuxt) knows about the app that isn't in its code. */
export interface VueAppContext {
  aliases?: readonly ImportAlias[];
  /** Components usable without an import: name → file. */
  components?: ReadonlyMap<string, string>;
  /** Values usable without an import: name → file and export. */
  autoImports?: ReadonlyMap<string, { file: string; name: string }>;
  /** Routes that come from files instead of `createRouter()`. */
  pages?: readonly Page[];
  /** Name in the manifest. Default `vue`. */
  framework?: string;
}

interface Component {
  file: string;
  code: string;
  name: string;
  sfc: SFCDescriptor;
  script: ScriptModel;
  wraps?: WrappedControl;
}

const SOURCES = /\.(vue|[mc]?[jt]s|[jt]sx)$/;
const ROUTE_OPTIONS = {
  componentKeys: ['component'],
  childrenKeys: ['children'],
  redirectKeys: ['redirect'],
  /** Vue Router's `/:id(\\d+)?` and `/:rest(.*)*`. */
  normalizePath: (path: string) =>
    path
      .replace(/:[\w-]+\((?:\.\*|\.\+|\[\^\/\]\+)\)[*+]?/g, (m) => (/\(\.[*+]\)/.test(m) ? '*' : m.replace(/\(.*/, '')))
      .replace(/(:[\w-]+)(\((?:[^()\\]|\\.)*\))?[?*+]?/g, '$1'),
};

/** Every `createRouter({ routes })`. */
function routerCalls(project: Project, reader: RouteObjects) {
  return [...project.modules.values()].flatMap((mod) => {
    const roots: t.Node[] = [];
    walk(mod.ast.program, (n) => {
      if (n.type !== 'CallExpression' || n.callee.type !== 'Identifier' || n.callee.name !== 'createRouter' || n.arguments[0]?.type !== 'ObjectExpression') return;
      for (const p of n.arguments[0].properties) if (p.type === 'ObjectProperty' && p.key.type === 'Identifier' && p.key.name === 'routes') roots.push(p.value);
    });
    return roots.flatMap((r) => reader.array(mod.file, r));
  });
}

/** `UserCard.vue` → `UserCard`; `cards/index.vue` → `Cards`; `cards/[id].vue` → `CardsId`; `pages/index.vue` → `Home`; `layouts/default.vue` → `Layout`. */
const componentNameOf = (file: string) => {
  const base = posix.basename(file, '.vue');
  const dir = posix.basename(posix.dirname(file));
  if (dir === 'layouts') return base === 'default' ? 'Layout' : `${pascal(base)}Layout`;
  const name = pascal(base === 'index' ? (dir === 'pages' ? 'home' : dir) : base.startsWith('[') && dir !== 'pages' ? `${dir}-${base}` : base) || 'Component';
  return /^[A-Z]/.test(name) ? name : `C${name}`;
};

/** Components registered with `app.component('AppButton', AppButton)`. */
function registered(project: Project): Map<string, string> {
  const out = new Map<string, string>();
  for (const mod of project.modules.values()) {
    if (!mod.code.includes('.component(')) continue;
    walk(mod.ast.program, (n) => {
      if (n.type !== 'CallExpression' || n.callee.type !== 'MemberExpression' || n.callee.property.type !== 'Identifier' || n.callee.property.name !== 'component') return;
      const [name, value] = n.arguments;
      const source = value?.type === 'Identifier' && mod.imports.get(value.name)?.source;
      if (name?.type === 'StringLiteral' && source) out.set(name.value, `${mod.file}\0${source}`);
    });
  }
  return out;
}

/** Analyze a Vue app and produce its Frontdoor manifest and the attributes to inject. */
export async function analyzeVue(rawRoot: string, options: FrontdoorOptions = {}, context: VueAppContext = {}): Promise<VueAnalysis> {
  const root = toPosix(resolve(rawRoot));
  const files = await readSources(root, options.srcDirs ?? ['src'], SOURCES);
  const diagnostics: Diagnostic[] = [];
  const plain = new Map<string, string>();
  const sources = new Map<string, string>();
  for (const [file, code] of files) (file.endsWith('.vue') ? sources : plain).set(file, file.endsWith('.vue') ? code : plainModule(code));

  // Named routes and global components are needed to read templates, before the real project exists.
  const scripts = new Project(root, [...(context.aliases ?? [])]);
  for (const [file, code] of plain) if (/createRouter|\bpath\s*:|\.component\(/.test(code)) scripts.addSource(file, code);
  const reader = new RouteObjects(scripts, ROUTE_OPTIONS);
  const names = context.pages ? new Map(context.pages.flatMap((p) => (p.name ? [[p.name, ROUTE_OPTIONS.normalizePath(p.path)] as const] : []))) : reader.names(routerCalls(scripts, reader));

  const resolvePath = (from: string, spec: string): string => {
    let path = spec;
    for (const a of context.aliases ?? []) {
      if (typeof a.find === 'string' ? path === a.find || path.startsWith(a.find.endsWith('/') ? a.find : `${a.find}/`) : a.find.test(path)) {
        path = path.replace(a.find, a.replacement);
        break;
      }
    }
    path = toPosix(path);
    return /^([A-Za-z]:)?\//.test(path) ? path : posix.join(posix.dirname(from), path);
  };
  const resolveFile = (from: string, spec: string): string | undefined => {
    const at = resolvePath(from, spec);
    return sources.has(at) ? at : undefined;
  };
  const globals = new Map<string, string>();
  for (const [name, file] of context.components ?? []) globals.set(plainTag(name), toPosix(file));
  for (const [name, at] of registered(scripts)) {
    const [from, spec] = at.split('\0') as [string, string];
    const file = resolveFile(from, spec);
    if (file) globals.set(plainTag(name), file);
  }

  const typeFiles: TypeFiles = {
    fileExists: (f) => files.has(toPosix(f)) || existsSync(f),
    readFile: (f) => files.get(toPosix(f)) ?? (existsSync(f) ? readFileSync(f, 'utf8') : undefined),
  };

  // --- read every component ---
  const components = new Map<string, Component>();
  for (const [file, code] of sources) {
    const { descriptor: sfc, errors } = parse(code, { filename: file, sourceMap: false });
    const at = { file, line: 1, column: 0 };
    if (errors.length) {
      // Vue's compiler stops the build with the same message.
      diagnostics.push({ level: 'warning', message: `Could not parse ${posix.relative(root, file)}: ${errors[0]!.message}`, source: at });
      if (!sfc.template?.ast) continue;
    }
    if (sfc.template?.lang && sfc.template.lang !== 'html') diagnostics.push({ level: 'warning', message: `Templates written in ${sfc.template.lang} are not analyzed.`, source: at });
    try {
      const script = readScript(sfc, typeFiles);
      if (script.optionsApi) diagnostics.push({ level: 'warning', message: 'This component uses the Options API. Its template is read, but `data`, `methods` and `computed` are not: name its controls with labels.', source: at });
      components.set(file, { file, code, name: componentNameOf(file), sfc, script });
    } catch (e) {
      diagnostics.push({ level: 'warning', message: `Could not read the script: ${(e as Error).message}`, source: at });
    }
  }

  /** Which file a tag refers to, and under which name it is imported. */
  const importsOf = new Map<Component, Map<string, { local: string; file: string }>>();
  for (const c of components.values()) {
    const found = new Map<string, { local: string; file: string }>();
    for (const [, local, spec] of c.script.head.matchAll(/import\s+([\w$]+)\s*(?:,\s*\{[^}]*\})?\s*from\s*['"]([^'"]+)['"]/g)) {
      const file = resolveFile(c.file, spec!);
      if (file) found.set(plainTag(local!), { local: local!, file });
    }
    // `const Editor = defineAsyncComponent(() => import('./Editor.vue'))`
    for (const [, local, spec] of c.script.head.concat('\n', c.script.body).matchAll(/([\w$]+)\s*=\s*defineAsyncComponent\([\s\S]*?import\(\s*['"]([^'"]+)['"]/g)) {
      const file = resolveFile(c.file, spec!);
      if (file) found.set(plainTag(local!), { local: `Fd${pascal(local!)}`, file });
    }
    importsOf.set(c, found);
  }
  const lookup = (c: Component, tag: string): { local: string; file: string; imported: boolean } | undefined => {
    // `<button>` is the element, also inside `Button.vue`.
    if (parserOptions.isNativeTag?.(tag)) return undefined;
    const key = plainTag(tag);
    const own = importsOf.get(c)!.get(key);
    if (own) return { ...own, imported: !own.local.startsWith('Fd') };
    if (key === plainTag(c.name)) return { local: c.name, file: c.file, imported: true };
    const file = globals.get(key);
    return file ? { local: `Fd${pascal(tag)}`, file, imported: false } : undefined;
  };

  // A kit component can wrap another one (`IconButton` around `AppButton`), so look until nothing new is found.
  for (let changed = true; changed; ) {
    changed = false;
    for (const c of components.values()) {
      if (c.wraps || !c.sfc.template?.ast) continue;
      const wraps = wrappedControl(c.sfc.template.ast, c.script, (tag) => {
        const file = lookup(c, tag)?.file;
        return file ? components.get(file)?.wraps : undefined;
      });
      if (wraps) {
        c.wraps = wraps;
        changed = true;
      }
    }
  }

  // --- turn them into virtual modules ---
  const zod3 = usesZod3(root);
  /** The module `name` is imported from. */
  const importedModule = (from: string, head: string, name: string) => {
    for (const [, names, spec] of head.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
      const item = names!.split(',').map((x) => x.trim().replace(/^type\s+/, '').split(/\s+as\s+/)).find((x) => (x[1] ?? x[0]) === name);
      const path = item && resolvePath(from, spec!);
      const file = path && [path, `${path}.ts`, `${path}.js`, `${path}/index.ts`].find((f) => plain.has(f));
      if (file) return { code: plain.get(file)!, name: item![0]!, from: file };
    }
    const auto = context.autoImports?.get(name);
    return auto && plain.has(auto.file) ? { code: plain.get(auto.file)!, name: auto.name, from: auto.file } : undefined;
  };
  const injections: Injection[] = [];
  const virtual: VirtualModule[] = [];
  for (const c of components.values()) {
    const { script, sfc } = c;
    const imports = new Map<string, string>();
    const statements: string[] = [];
    const roots = sfc.template?.ast
      ? convertTemplate(sfc.template.ast, {
          source: c.code,
          script,
          component: (tag) => {
            const hit = lookup(c, tag);
            const target = hit && components.get(hit.file);
            if (!hit || !target) return undefined;
            // Tags in JSX start with a capital letter: `appButton` can't be used as it is.
            // A global one keeps its name too (`Dialog` means something to the analysis), unless the script uses that name.
            const own = pascal(hit.local).replace(/^Fd/, '');
            const free = !hit.imported && own !== c.name && !script.imports.has(own) && !new RegExp(`\\b(?:const|let|function|class|interface|type|enum)\\s+${own}\\b`).test(`${script.head}\n${script.body}`);
            const name = hit.imported && /^[A-Z]/.test(hit.local) ? hit.local : free ? own : `Fd${own}`;
            if (name !== hit.local || !hit.imported) imports.set(name, hit.file);
            return { name, ...(target.wraps ? { wraps: target.wraps } : {}) };
          },
          routeName: (name) => names.get(name),
          field: (pos, attr) => injections.push({ file: c.file, pos, attr }),
          declare: (s) => statements.push(s),
          ...(c.wraps ? { attrsAt: c.wraps.start } : {}),
        })
      : [];
    const written = [script.body, ...statements].join('\n');
    const { code: body, imports: schemaImports } = zod3 ? inlineSchemaFactories(written, (name) => importedModule(c.file, script.head, name)) : { code: written, imports: [] };
    const free = [...(context.autoImports ?? [])].filter(([name, x]) => x.file !== c.file && !script.imports.has(name) && new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(`${script.head}\n${body}\n${sfc.template?.content ?? ''}`));
    const declaredNames = new Set([...script.props.values(), ...[...body.matchAll(/\b(?:const|let|function)\s+([\w$]+)/g)].map((m) => m[1]!), ...[...script.head.matchAll(/\b(?:const|let|function)\s+([\w$]+)/g)].map((m) => m[1]!)]);
    const schemas = schemaImports.map((i) => /\{ (\S+) \}/.exec(i)![1]!);
    const head = [
      "import { Link as FdLink, NavLink as FdNavLink } from 'react-router';",
      ...schemaImports.filter((_, i) => !script.imports.has(schemas[i]!)),
      ...[...imports].map(([name, file]) => `import ${name} from ${JSON.stringify(file)};`),
      ...free.filter(([name]) => !declaredNames.has(name) && !schemas.includes(name)).map(([name, x]) => `import { ${x.name}${x.name === name ? '' : ` as ${name}`} } from ${JSON.stringify(x.file)};`),
      script.head,
    ].join('\n');
    // A component named like something it imports or declares (`Badge.vue` using a `Badge` type).
    const taken = script.imports.has(c.name) || new RegExp(`\\b(?:const|let|function|class|interface|type|enum)\\s+${c.name}\\b`).test(`${script.head}`);
    const byLocal = new Map([...script.props].map(([name, local]) => [local, name]));
    virtual.push({
      ...emitModule(head, [
        {
          name: taken ? `${c.name}View` : c.name,
          source: { file: c.file, code: c.code },
          exported: 'default',
          props: [...script.props].filter(([, local], i, all) => all.findIndex(([, x]) => x === local) === i).map(([name, local]) => (name === local ? name : `${JSON.stringify(name)}: ${local}`)),
          ...(c.wraps ? { rest: '$attrs' } : {}),
          body,
          roots,
        },
      ]),
      file: `${c.file}.tsx`,
      source: c.file,
      toTemplate: (e) => e.replace(/^[A-Za-z_$][\w$]*/, (name) => byLocal.get(name) ?? name),
    });
  }

  const result = await analyzeApp(
    root,
    {
      virtual,
      plain,
      injections,
      diagnostics,
      routes: (project) => {
        if (context.pages) return pageRoutes(context.pages.map((p) => ({ ...p, path: ROUTE_OPTIONS.normalizePath(p.path) })), project);
        const routes = new RouteObjects(project, ROUTE_OPTIONS);
        return routes.flatten(routerCalls(project, routes));
      },
    },
    options,
    {
      framework: context.framework ?? 'vue',
      syntax: { key: (e) => `:data-fd-key="String(${quoted(e)})"` },
      noRoutes: context.pages ? 'No pages found.' : 'No Vue Router routes found (createRouter({ routes })).',
    },
    context.aliases,
  );
  return { ...result, sources };
}
