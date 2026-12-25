import MagicString from 'magic-string';
import type * as t from '@babel/types';
import {
  calleeName,
  declaredProps,
  isConstant,
  isFunction,
  localName,
  objectEntries,
  parseModule,
  patternNames,
  returned,
  rewriteForTsx,
  rewriteNode,
  setterName,
  unwrap,
  valibotToZod,
  walk,
  type RewriteContext,
} from '@front-door/adapter-kit/compiler';

/** A form managed by Superforms. */
export interface SuperForm {
  /** Variable of the equivalent `useForm()` in the virtual module. */
  id: string;
  /** Schema expression from `validators`, in the component's own scope. */
  schema?: string;
  /** What the form starts with: `superForm(defaults(values, zod4(schema)))`. */
  values?: string;
  /** Key under which `load` returns the form: `superForm(data.login)` → `login`. */
  loaded?: string;
}

/** What the template needs to know about a component's script, and the script itself as a React-style function body. */
export interface ScriptModel {
  ctx: RewriteContext;
  /** Module-level code: imports, types, constants. */
  head: string;
  /** Statements at the top of the component function. */
  body: string;
  /** Prop, by its name in the virtual module → its local name. */
  props: Map<string, string>;
  /** Expressions that spread the props the component does not use itself: `rest`, `$$restProps`. */
  rest: Set<string>;
  imports: Set<string>;
  forms: SuperForm[];
  /** Store with a form's values (`$form`) → the form. */
  stores: Map<string, SuperForm>;
  /** Action for `use:` (`enhance`, `form.enhance`) → the form. */
  enhance: Map<string, SuperForm>;
}

const RUNE = /^\$(state|props|derived|effect|bindable|inspect|host)$/;
/** Calls that belong to one instance of the component, so their result can't move to module level. */
const SETUP_CALL = /^(\$\w+|get[A-Z]\w*|set[A-Z]\w*|use[A-Z]\w*|create[A-Z]\w*|superForm|on[A-Z]\w*)$/;
/** Superforms adapters: `zod4Client(schema)` → `schema`. */
const SCHEMA_ADAPTER = /^(zod4?|valibot)(Client)?$/;

/** Name of a rune call: `$state`, `$state.raw`, `$derived.by`. */
function runeOf(n: t.Node | undefined): string | undefined {
  if (n?.type !== 'CallExpression') return undefined;
  const { callee } = n;
  if (callee.type === 'Identifier') return RUNE.test(callee.name) ? callee.name : undefined;
  if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier' || callee.property.type !== 'Identifier' || !RUNE.test(callee.object.name)) return undefined;
  return `${callee.object.name}.${callee.property.name}`;
}

/** `onclick`, or the event `click` of an older component → the name React would use: `onClick`. */
export const callbackName = (name: string) => (/^on[a-z]/.test(name) ? `on${name[2]!.toUpperCase()}${name.slice(3)}` : name);
/** The callback that keeps a `bind:` in step. */
export const bindCallback = (name: string) => `onUpdate${name.charAt(0).toUpperCase()}${name.slice(1)}`;

/** `false as true`, the way to start a box that has to be ticked. */
const isPlaceholder = (n: t.Node) => n.type === 'TSAsExpression' && n.expression.type === 'BooleanLiteral' && n.typeAnnotation.type === 'TSLiteralType' && n.typeAnnotation.literal.type === 'BooleanLiteral' && n.expression.value !== n.typeAnnotation.literal.value;

/** The schema inside a Superforms adapter call. */
export function adaptedSchema(n: t.Node | undefined): t.Node | undefined {
  const e = n && unwrap(n);
  return e?.type === 'CallExpression' && SCHEMA_ADAPTER.test(calleeName(e) ?? '') && e.arguments[0] ? unwrap(e.arguments[0]) : undefined;
}

/** Any plain module (`.ts`), with schemas in the form the analysis reads. */
export function plainModule(code: string): string {
  if (!/['"]valibot['"]/.test(code)) return code;
  try {
    const s = new MagicString(code);
    valibotToZod(s, parseModule(code), code);
    return s.toString();
  } catch {
    return code;
  }
}

/**
 * Read `<script module>` and `<script>`. `markup` is the rest of the file: it decides which
 * variables are bound, and which stores are used.
 */
export function readScript(moduleCode: string, instanceCode: string, markup: string): ScriptModel {
  const state = new Set<string>();
  const emitters = new Set<string>();
  const model: ScriptModel = {
    ctx: { state, emitters },
    head: '',
    body: '',
    props: new Map(),
    rest: new Set(['$$restProps', '$$props']),
    imports: new Set(),
    forms: [],
    stores: new Map(),
    enhance: new Map(),
  };

  const plain = plainModule(moduleCode);
  const source = `${plain}\n${plainModule(instanceCode)}`;
  const ast = parseModule(source);
  const s = new MagicString(source);
  rewriteForTsx(s, ast.program);
  const instanceStart = plain.length + 1;
  const statements = ast.program.body.filter((n) => n.start! >= instanceStart);
  const moduleLevel = ast.program.body.filter((n) => n.start! < instanceStart);
  /** Before runes, every top-level `let` was state. */
  const legacy = !/\$(state|props|derived|effect)\b/.test(source);

  // --- names ---
  const types = new Map<string, t.Node>();
  for (const n of ast.program.body) {
    const d = n.type === 'ExportNamedDeclaration' && n.declaration ? n.declaration : n;
    if (d.type === 'TSInterfaceDeclaration') types.set(d.id.name, d.body);
    if (d.type === 'TSTypeAliasDeclaration') types.set(d.id.name, d.typeAnnotation);
    if (n.type === 'ImportDeclaration') for (const x of n.specifiers) model.imports.add(x.local.name);
  }
  const declared = new Set<string>();
  for (const n of statements) {
    const d = n.type === 'ExportNamedDeclaration' && n.declaration ? n.declaration : n;
    if (d.type === 'VariableDeclaration') for (const x of d.declarations) for (const name of patternNames(x.id)) declared.add(name);
    if ((d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') && d.id) declared.add(d.id.name);
  }
  const renamed = new Map<string, string>();
  model.ctx.renamed = renamed;
  const setters = new Map<string, string>();
  const setter = (name: string) => {
    if (!setters.has(name)) setters.set(name, declared.has(setterName(name)) || model.imports.has(setterName(name)) ? `${setterName(name)}State` : setterName(name));
    return setters.get(name)!;
  };
  model.ctx.setter = setter;

  /** `let props = $props()`: `props.label` reads the prop `label`. */
  let propsName: string | undefined;
  const prop = (name: string) => {
    const key = callbackName(name);
    if (!model.props.has(key)) {
      const own = localName(/^[\w$]+$/.test(name) ? name : name.replace(/\W/g, '_'));
      model.props.set(key, declared.has(own) || model.imports.has(own) ? `${own}__prop` : own);
    }
    return model.props.get(key)!;
  };
  model.ctx.member = (n) => (propsName && !n.computed && n.object.type === 'Identifier' && n.object.name === propsName && n.property.type === 'Identifier' ? prop(n.property.name) : undefined);

  const bound = new Set([...markup.matchAll(/\bbind:\w+=\{\s*([\w$]+)/g)].map((m) => m[1]!));

  const text = (n: t.Node) => s.slice(n.start!, n.end!);
  const dropped = new Set<t.Node>();
  const replaced = new Map<t.Node, () => string>();
  const bindable = (name: string, local: string) => {
    state.add(local);
    model.props.set(bindCallback(name), setter(local));
  };

  // --- Superforms ---
  const formVariables = new Map<string, SuperForm>();
  const takeApart = (pattern: t.Node, form: SuperForm) => {
    if (pattern.type !== 'ObjectPattern') return;
    for (const p of pattern.properties) {
      if (p.type !== 'ObjectProperty' || p.key.type !== 'Identifier' || p.value.type !== 'Identifier') continue;
      if (p.key.name === 'form') model.stores.set(`$${p.value.name}`, form);
      if (p.key.name === 'enhance') model.enhance.set(p.value.name, form);
    }
  };
  /** `const schema = buildSchema(1)` in the component → `buildSchema(1)`: the analysis reads a schema where it is used. */
  const inlined = (n: t.Node): t.Node => {
    if (n.type !== 'Identifier') return n;
    const d = statements.flatMap((x) => (x.type === 'VariableDeclaration' && x.kind === 'const' ? x.declarations : [])).find((x) => x.id.type === 'Identifier' && x.id.name === n.name);
    const init = d?.init && unwrap(d.init);
    return init && !runeOf(init) ? inlined(init) : n;
  };
  const superForm = (call: t.CallExpression): SuperForm => {
    const [data, options] = call.arguments.map((a) => unwrap(a));
    const entries = options?.type === 'ObjectExpression' ? objectEntries(options) : undefined;
    // `superForm(defaults(zod4(schema)))` has no server to ask.
    const given = data?.type === 'CallExpression' ? data.arguments : [];
    const local = given.map(adaptedSchema).find(Boolean);
    const values = data?.type === 'CallExpression' && calleeName(data) === 'defaults' && given[0] && !adaptedSchema(given[0]) ? inlined(unwrap(given[0])) : undefined;
    const schema = adaptedSchema(entries?.get('validators')) ?? local;
    const form: SuperForm = {
      id: `fdForm${model.forms.length + 1}`,
      ...(schema ? { schema: text(inlined(schema)) } : {}),
      // `accept: false as true` is no value the schema takes: the user has to give one.
      ...(values?.type === 'ObjectExpression' ? { values: `{ ${values.properties.filter((p) => !(p.type === 'ObjectProperty' && isPlaceholder(p.value))).map(text).join(', ')} }` } : {}),
      ...(data?.type === 'MemberExpression' && data.property.type === 'Identifier' ? { loaded: data.property.name } : data?.type === 'Identifier' ? { loaded: data.name } : {}),
    };
    model.forms.push(form);
    return form;
  };

  // --- declarations with a meaning ---
  const readDeclarator = (d: t.VariableDeclarator, n: t.VariableDeclaration, exported: boolean) => {
    const init = d.init ? unwrap(d.init) : undefined;
    const rune = runeOf(init);
    const call = init?.type === 'CallExpression' ? init : undefined;
    const [first] = call?.arguments ?? [];
    const names = patternNames(d.id);
    const [name] = names;
    if (exported && legacy && n.kind === 'let' && name) {
      // `export let label = 'x'`
      model.props.set(callbackName(name), name);
      bindable(name, name);
      replaced.set(d, () => '');
    } else if (rune === '$props') {
      replaced.set(d, () => '');
      if (d.id.type === 'Identifier') {
        propsName = d.id.name;
        model.rest.add(propsName);
        const type = d.id.typeAnnotation?.type === 'TSTypeAnnotation' ? d.id.typeAnnotation.typeAnnotation : undefined;
        for (const p of declaredProps(type, types)) prop(p);
        // The type can come from another file: what is used counts as well.
        for (const [, used] of `${source}\n${markup}`.matchAll(new RegExp(`(?<![\\w$.])${propsName.replace(/\$/g, '\\$')}\\??\\.([A-Za-z_]\\w*)`, 'g'))) prop(used!);
      } else if (d.id.type === 'ObjectPattern')
        for (const p of d.id.properties) {
          if (p.type === 'RestElement') {
            for (const r of patternNames(p.argument)) model.rest.add(r);
            continue;
          }
          const key = p.key.type === 'Identifier' ? p.key.name : p.key.type === 'StringLiteral' ? p.key.value : undefined;
          const [local] = patternNames(p.value);
          if (!key || !local) continue;
          const own = local === key && !declared.has(callbackName(key)) && !model.imports.has(callbackName(key)) ? callbackName(key) : local;
          if (own !== local) renamed.set(local, own);
          model.props.set(callbackName(key), own);
          if (p.value.type === 'AssignmentPattern' && runeOf(unwrap(p.value.right)) === '$bindable') bindable(key, local);
        }
    } else if (rune === '$state' || rune === '$state.raw') {
      if (!name) return;
      if (d.id.type === 'Identifier') {
        state.add(name);
        replaced.set(d, () => `const [${name}, ${setter(name)}] = useState(${first ? text(first) : ''});`);
      } else {
        for (const x of names) state.add(x);
        replaced.set(d, () => names.map((x) => `const [${x}, ${setter(x)}] = useState();`).join('\n'));
      }
    } else if (rune === '$derived' || rune === '$derived.by') {
      if (!first) return;
      const value = rune === '$derived' ? first : returned(unwrap(first));
      const target = d.id.type === 'Identifier' ? d.id.name : source.slice(d.id.start!, ('typeAnnotation' in d.id && d.id.typeAnnotation?.start) || d.id.end!);
      // A derived value can be overridden until it changes again.
      const overridden = d.id.type === 'Identifier' && n.kind === 'let' && (bound.has(target) || new RegExp(`(?<![\\w$.])${target.replace(/\$/g, '\\$')}\\s*(=(?![=>])|\\+=|-=|\\+\\+|--)`).test(source.slice(0, d.start!) + source.slice(d.end!) + markup));
      if (overridden) {
        state.add(target);
        replaced.set(d, () => `const [${target}, ${setter(target)}] = useState(${value ? text(value) : ''});`);
      } else replaced.set(d, () => `const ${target} = ${value ? text(value) : `useMemo(${text(first)})`};`);
    } else if (rune) {
      replaced.set(d, () => (name ? `const ${name} = undefined;` : ''));
    } else if (call && calleeName(call) === 'superForm') {
      const form = superForm(call);
      if (d.id.type === 'Identifier') {
        formVariables.set(d.id.name, form);
        model.enhance.set(`${d.id.name}.enhance`, form);
      } else takeApart(d.id, form);
    } else if (init?.type === 'Identifier' && formVariables.has(init.name)) {
      takeApart(d.id, formVariables.get(init.name)!);
    } else if (init?.type === 'MemberExpression' && init.object.type === 'Identifier' && init.property.type === 'Identifier' && formVariables.has(init.object.name) && d.id.type === 'Identifier') {
      const form = formVariables.get(init.object.name)!;
      if (init.property.name === 'form') model.stores.set(`$${d.id.name}`, form);
      if (init.property.name === 'enhance') model.enhance.set(d.id.name, form);
    } else if (call && calleeName(call) === 'createEventDispatcher' && name) {
      emitters.add(name);
      replaced.set(d, () => '');
    } else if (n.kind === 'let' && d.id.type === 'Identifier' && !isFunction(init) && (legacy || bound.has(d.id.name))) {
      const own = d.id.name;
      state.add(own);
      replaced.set(d, () => `const [${own}, ${setter(own)}] = useState(${d.init ? text(d.init) : ''});`);
    }
  };

  const declarations = new Map<t.Node, t.VariableDeclaration>();
  for (const n of statements) {
    if (n.type === 'ExpressionStatement') {
      // `$effect()`, `onMount()`, `setContext()`: nothing a tool depends on.
      dropped.add(n);
    } else if (n.type === 'LabeledStatement') {
      // `$: total = price * count` declares; other `$:` blocks react.
      dropped.add(n);
      const e = n.body.type === 'ExpressionStatement' ? unwrap(n.body.expression) : undefined;
      if (e?.type === 'AssignmentExpression' && e.left.type === 'Identifier' && !declared.has(e.left.name)) {
        const { name } = e.left;
        dropped.delete(n);
        replaced.set(n, () => `const ${name} = ${text(e.right)};`);
      }
    } else {
      const d = n.type === 'ExportNamedDeclaration' && n.declaration ? n.declaration : n;
      if (d.type !== 'VariableDeclaration') continue;
      declarations.set(n, d);
      for (const x of d.declarations) readDeclarator(x, d, d !== n);
    }
  }

  // --- stores: `$cart = []` writes to the store `cart` ---
  const stores = new Set<string>();
  for (const [, name] of `${source}\n${markup}`.matchAll(/(?<![\w$.])\$([A-Za-z_][\w$]*)/g)) if (!RUNE.test(`$${name}`) && (declared.has(name!) || model.imports.has(name!))) stores.add(`$${name}`);
  for (const name of stores) state.add(name);

  // --- constants that don't depend on the component move to module level, where their values can be read ---
  const local = new Set([...declared, ...model.props.values(), ...stores]);
  const hoisted = new Set<t.Node>();
  for (const n of statements) {
    if (n.type !== 'VariableDeclaration' || n.kind !== 'const') continue;
    if (n.declarations.some((d) => replaced.has(d) || d.id.type !== 'Identifier' || !d.init || isFunction(unwrap(d.init)))) continue;
    if (!isConstant(n, (name) => local.has(name) || name === propsName || model.rest.has(name) || emitters.has(name), SETUP_CALL)) continue;
    hoisted.add(n);
    for (const d of n.declarations) local.delete((d.id as t.Identifier).name);
  }

  // --- rewrite and print ---
  for (const n of statements) {
    if (dropped.has(n) || hoisted.has(n) || n.type === 'ImportDeclaration' || n.type.startsWith('TS')) continue;
    rewriteNode(s, n, source, model.ctx);
    // The virtual component is not async.
    walk(n, (x) => {
      if (/^(Function|ArrowFunction|ObjectMethod|ClassMethod)/.test(x.type)) return false;
      if (x.type === 'AwaitExpression') s.remove(x.start!, x.argument.start!);
      return undefined;
    });
  }
  const head = moduleLevel.map(text);
  const body = [...stores].map((name) => `const [${name}, ${setter(name)}] = useState();`);
  for (const n of statements) {
    if (dropped.has(n)) continue;
    const d = declarations.get(n);
    if (replaced.has(n)) body.push(replaced.get(n)!());
    else if (n.type === 'ImportDeclaration' || n.type.startsWith('TS') || hoisted.has(n)) head.push(text(n));
    else if (d) body.push(...d.declarations.map((x) => (replaced.has(x) ? replaced.get(x)!() : `${d.kind} ${text(x)};`)).filter(Boolean));
    else if (n.type === 'ExportNamedDeclaration') {
      const own = n.declaration;
      if (own?.type.startsWith('TS')) head.push(text(n));
      else if (own) body.push(text(own));
    } else body.push(text(n));
  }
  // Events an older component dispatches are its callback props.
  for (const e of emitters)
    for (const [, name] of `${source}\n${markup}`.matchAll(new RegExp(`(?<![\\w$.])${e.replace(/\$/g, '\\$')}\\(\\s*['"]([\\w:-]+)['"]`, 'g'))) {
      const callback = callbackName(`on${name}`);
      if (!model.props.has(callback)) model.props.set(callback, callback);
    }

  model.head = head.join('\n');
  model.body = body.join('\n');
  return model;
}
