import MagicString from 'magic-string';
import type * as t from '@babel/types';
import { compileScript, type SFCDescriptor, type SFCScriptCompileOptions } from '@vue/compiler-sfc';
import {
  calleeName,
  declaredProps,
  eventProp,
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

/** What the template needs to know about a component's script, and the script itself as a React-style function body. */
export interface ScriptModel {
  ctx: RewriteContext;
  /** Module-level code: imports, types, constants. */
  head: string;
  /** Statements at the top of the component function. */
  body: string;
  /** Prop → its local name in the function. */
  props: Map<string, string>;
  /** Local names of imported bindings. */
  imports: Set<string>;
  /** Constants holding an object literal, which `v-for` iterates by value and key. */
  objects: Set<string>;
  /** Variables bound to a form field (`const [email] = defineField('email')`) → its name. */
  fields: Map<string, string>;
  /** Variables made by a form library's submit wrapper: `const save = handleSubmit(fn)` → `handleSubmit(fn)`. */
  submitters: Map<string, string>;
  /** Names a submit wrapper goes by: `handleSubmit`, `form.handleSubmit`. */
  handleSubmit: Set<string>;
  hasForm: boolean;
  optionsApi: boolean;
}

/** Files on disk as the analysis sees them, for prop types imported from other files. */
export type TypeFiles = NonNullable<SFCScriptCompileOptions['fs']>;

const STATE = /^(ref|shallowRef|reactive|shallowReactive|customRef|useState|useStorage|useLocalStorage|useSessionStorage|useRouteQuery|useCookie)$/;
const REACTIVE = /^(shallowR|r)eactive$/;
const SETUP_CALL = /^(use[A-Z]\w*|define[A-Z]\w*|ref|shallowRef|customRef|computed|reactive|shallowReactive|readonly|inject|toRefs?|storeToRefs|watch\w*|on[A-Z]\w*)$/;

/** Take the schema out of vee-validate's `toTypedSchema(schema)`: the analysis reads the schema itself. */
function unwrapTypedSchemas(s: MagicString, ast: t.File): void {
  walk(ast.program, (n) => {
    if (n.type !== 'CallExpression' || n.callee.type !== 'Identifier' || n.callee.name !== 'toTypedSchema' || !n.arguments[0]) return;
    s.remove(n.start!, n.arguments[0].start!);
    s.remove(n.arguments[0].end!, n.end!);
  });
}

/** Any plain module (`.ts`), with schemas in the form the analysis reads. */
export function plainModule(code: string): string {
  if (!/valibot|toTypedSchema/.test(code)) return code;
  try {
    // The two passes can touch the same call, so the second one starts from the first one's result.
    const first = new MagicString(code);
    unwrapTypedSchemas(first, parseModule(code));
    const text = first.toString();
    const second = new MagicString(text);
    valibotToZod(second, parseModule(text), text);
    return second.toString();
  } catch {
    return code;
  }
}

export function readScript(sfc: SFCDescriptor, files: TypeFiles): ScriptModel {
  const model: ScriptModel = {
    ctx: { state: new Set(), emitters: new Set(['$emit']) },
    head: '',
    body: '',
    props: new Map(),
    imports: new Set(),
    objects: new Set(),
    fields: new Map(),
    submitters: new Map(),
    handleSubmit: new Set(),
    hasForm: false,
    optionsApi: false,
  };
  const state = model.ctx.state as Set<string>;
  const emitters = model.ctx.emitters as Set<string>;

  // --- one module: `<script>` and then `<script setup>` ---
  const plain = plainModule(sfc.script?.content ?? '');
  const setup = plainModule(sfc.scriptSetup?.content ?? '');
  const source = `${plain}\n${setup}`;
  const ast = parseModule(source);
  const s = new MagicString(source);
  rewriteForTsx(s, ast.program);

  // --- which statements run per component ---
  const setupStart = plain.length + 1;
  let statements: t.Statement[] = ast.program.body.filter((n) => n.start! >= setupStart);
  const moduleLevel: t.Statement[] = ast.program.body.filter((n) => n.start! < setupStart);
  let propsArg: t.Node | undefined;
  const propsNames = new Set<string>(['$props']);
  const component = moduleLevel.find((n): n is t.ExportDefaultDeclaration => n.type === 'ExportDefaultDeclaration');
  if (component) {
    moduleLevel.splice(moduleLevel.indexOf(component), 1);
    const d = unwrap(component.declaration);
    const options = d.type === 'CallExpression' && d.arguments[0] ? unwrap(d.arguments[0]) : d;
    if (options.type === 'ObjectExpression') {
      const entries = objectEntries(options);
      const fn = entries.get('setup');
      propsArg = entries.get('props');
      if (isFunction(fn) && fn.body.type === 'BlockStatement') {
        statements = [...statements, ...fn.body.body.filter((x) => x.type !== 'ReturnStatement')];
        const [first, second] = fn.params;
        if (first?.type === 'Identifier') propsNames.add(first.name);
        if (second?.type === 'ObjectPattern') for (const p of second.properties) if (p.type === 'ObjectProperty' && p.key.type === 'Identifier' && p.key.name === 'emit' && p.value.type === 'Identifier') emitters.add(p.value.name);
      } else if (!sfc.scriptSetup) model.optionsApi = ['data', 'methods', 'computed'].some((k) => entries.has(k));
    }
  }

  const types = new Map<string, t.Node>();
  for (const n of ast.program.body) {
    const d = n.type === 'ExportNamedDeclaration' && n.declaration ? n.declaration : n;
    if (d.type === 'TSInterfaceDeclaration') types.set(d.id.name, d.body);
    if (d.type === 'TSTypeAliasDeclaration') types.set(d.id.name, d.typeAnnotation);
    if (n.type === 'ImportDeclaration') for (const x of n.specifiers) model.imports.add(x.local.name);
  }

  // --- names: props, refs, and what they are called in the virtual module ---
  const declared = new Set<string>();
  for (const n of statements) {
    if (n.type === 'VariableDeclaration') for (const d of n.declarations) for (const name of patternNames(d.id)) declared.add(name);
    if ((n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration') && n.id) declared.add(n.id.name);
  }
  const prop = (name: string) => {
    if (!model.props.has(name)) {
      const own = localName(/^[\w$]+$/.test(name) ? name : name.replace(/\W/g, '_'));
      model.props.set(name, declared.has(own) || model.imports.has(own) ? `${own}__prop` : own);
    }
    return model.props.get(name)!;
  };
  const refs = new Set<string>();
  const dropped = new Set<t.Node>();
  const replaced = new Map<t.Node, () => string>();
  const isMacro = (n: t.Node | null | undefined, name: string) => calleeName(n) === name;
  const propsCall = (n: t.Node | null | undefined): t.CallExpression | undefined => {
    const e = n ? unwrap(n) : undefined;
    if (isMacro(e, 'withDefaults')) return propsCall((e as t.CallExpression).arguments[0]);
    return isMacro(e, 'defineProps') ? (e as t.CallExpression) : undefined;
  };
  const typeArg = (n: t.CallExpression) => n.typeParameters?.type === 'TSTypeParameterInstantiation' ? n.typeParameters.params[0] : undefined;

  const readProps = (call: t.CallExpression) => {
    for (const p of declaredProps(typeArg(call) ?? (call.arguments[0] && unwrap(call.arguments[0])), types)) prop(p);
    if (model.props.size > 0 || !sfc.scriptSetup) return;
    // The type comes from another file: Vue's own compiler knows how to follow it.
    try {
      const { bindings } = compileScript(sfc, { id: 'fd', fs: files });
      for (const [name, kind] of Object.entries(bindings ?? {})) if (kind === 'props') prop(name);
    } catch {
      // names used in the template still work, only without a prop to connect them to
    }
  };
  for (const p of declaredProps(propsArg, types)) prop(p);

  const text = (n: t.Node) => s.slice(n.start!, n.end!);
  const setters = new Map<string, string>();
  const setter = (name: string) => {
    if (!setters.has(name)) setters.set(name, declared.has(setterName(name)) || model.imports.has(setterName(name)) ? `${setterName(name)}State` : setterName(name));
    return setters.get(name)!;
  };
  model.ctx.setter = setter;
  model.ctx.member = (n) => {
    if (n.computed || n.object.type !== 'Identifier' || n.property.type !== 'Identifier') return undefined;
    if (propsNames.has(n.object.name)) return model.props.get(n.property.name) ?? localName(n.property.name);
    return n.property.name === 'value' && refs.has(n.object.name) ? n.object.name : undefined;
  };

  const inits = new Map<string, t.Node>();
  for (const n of [...moduleLevel, ...statements]) if (n.type === 'VariableDeclaration') for (const d of n.declarations) if (d.id.type === 'Identifier' && d.init) inits.set(d.id.name, unwrap(d.init));

  /** The schema a form is validated with: `schema`, `computed(() => schema)`, or a constant holding one. */
  const schemaOf = (n: t.Node | undefined, depth = 0): t.Node | undefined => {
    if (!n || depth > 3) return undefined;
    const e = unwrap(n);
    if (isMacro(e, 'computed')) return schemaOf(returned((e as t.CallExpression).arguments[0]), depth + 1);
    const init = e.type === 'Identifier' ? inits.get(e.name) : undefined;
    return init && isMacro(init, 'computed') ? schemaOf(init, depth + 1) : e;
  };

  // --- declarations with a meaning ---
  for (const n of statements) {
    if (n.type === 'ExpressionStatement') {
      // Watchers, lifecycle hooks, `defineExpose()`: nothing a tool depends on.
      dropped.add(n);
      const call = propsCall(n.expression);
      if (call) readProps(call);
      continue;
    }
    if (n.type !== 'VariableDeclaration') continue;
    for (const d of n.declarations) {
      const init = d.init ? unwrap(d.init) : undefined;
      const value = init?.type === 'AwaitExpression' ? unwrap(init.argument) : init;
      const callee = calleeName(value);
      const call = value?.type === 'CallExpression' ? value : undefined;
      const [first] = call?.arguments ?? [];
      const props = propsCall(init);
      if (props) {
        readProps(props);
        if (d.id.type === 'Identifier') propsNames.add(d.id.name);
        else if (d.id.type === 'ObjectPattern')
          // `const { label: text = 'x' } = defineProps()`: the local name is the prop.
          for (const p of d.id.properties) {
            const [local] = p.type === 'ObjectProperty' ? patternNames(p.value) : [];
            if (p.type === 'ObjectProperty' && p.key.type === 'Identifier' && local) model.props.set(p.key.name, local);
          }
        replaced.set(d, () => '');
      } else if (callee === 'defineEmits' || callee === 'defineSlots') {
        if (d.id.type === 'Identifier' && callee === 'defineEmits') emitters.add(d.id.name);
        replaced.set(d, () => '');
      } else if (callee === 'defineModel') {
        const name = first?.type === 'StringLiteral' ? first.value : 'modelValue';
        const [local] = patternNames(d.id);
        if (!local) continue;
        state.add(local);
        refs.add(local);
        model.props.set(name, local);
        model.props.set(eventProp(`update:${name}`), setter(local));
        replaced.set(d, () => '');
      } else if (callee === 'toRefs' && first?.type === 'Identifier' && propsNames.has(first.name)) {
        for (const name of patternNames(d.id)) refs.add(name);
        replaced.set(d, () => '');
      } else if (callee === 'toRef' && d.id.type === 'Identifier' && first?.type === 'Identifier' && propsNames.has(first.name) && call!.arguments[1]?.type === 'StringLiteral') {
        const { name } = d.id;
        const from = call!.arguments[1].value;
        refs.add(name);
        replaced.set(d, () => (prop(from) === name ? '' : `const ${name} = ${prop(from)};`));
      } else if (callee && STATE.test(callee) && d.id.type === 'Identifier') {
        const { name } = d.id;
        state.add(name);
        if (!REACTIVE.test(callee)) refs.add(name);
        // `useStorage('key', initial)`, Nuxt's `useState('key', () => initial)`
        const start = /^use/.test(callee) ? call!.arguments[1] : first;
        const from = isFunction(start) ? (returned(start) ?? start) : start;
        replaced.set(d, () => `const [${name}, ${setter(name)}] = useState(${from ? text(from) : ''});`);
      } else if (callee === 'computed' && d.id.type === 'Identifier') {
        const { name } = d.id;
        refs.add(name);
        const options = first ? unwrap(first) : undefined;
        const entries = options?.type === 'ObjectExpression' ? objectEntries(options) : undefined;
        const get = returned(entries?.get('get') ?? options);
        if (entries?.has('set')) {
          state.add(name);
          const set = entries.get('set')!;
          replaced.set(d, () => `const [${name}, ${setter(name)}] = [${get ? text(get) : 'undefined'}, ${isFunction(set) && set.type === 'ObjectMethod' ? '() => {}' : text(set)}];`);
        } else replaced.set(d, () => `const ${name} = ${get ? text(get) : options ? `useMemo(${text(options)})` : 'undefined'};`);
      } else if (callee === 'useForm') {
        const options = first ? unwrap(first) : undefined;
        const entries = options?.type === 'ObjectExpression' ? objectEntries(options) : undefined;
        const schema = schemaOf(entries?.get('validationSchema'));
        const initial = entries?.get('initialValues');
        model.hasForm = true;
        if (d.id.type === 'Identifier') model.handleSubmit.add(`${d.id.name}.handleSubmit`);
        else if (d.id.type === 'ObjectPattern')
          for (const p of d.id.properties) {
            if (p.type !== 'ObjectProperty' || p.key.type !== 'Identifier' || p.value.type !== 'Identifier') continue;
            if (p.key.name === 'handleSubmit') model.handleSubmit.add(p.value.name);
            if (/^(values|errors|meta|isSubmitting|submitCount)$/.test(p.key.name)) refs.add(p.value.name);
          }
        replaced.set(d, () => `const ${source.slice(d.id.start!, d.id.end!)} = useForm({ ${schema && schema.type !== 'ObjectExpression' ? `resolver: zodResolver(${text(schema)}), ` : ''}defaultValues: ${initial ? text(initial) : '{}'} });`);
      } else if (callee === 'useFieldArray' || callee === 'useFieldModel' || callee === 'useField') {
        const name = first && (first.type === 'StringLiteral' ? first.value : undefined);
        if (callee === 'useField' && d.id.type === 'ObjectPattern')
          for (const p of d.id.properties) {
            const [local] = p.type === 'ObjectProperty' ? patternNames(p.value) : [];
            if (p.type !== 'ObjectProperty' || p.key.type !== 'Identifier' || !local) continue;
            refs.add(local);
            if (p.key.name === 'value') model.fields.set(local, name ?? '');
          }
        else for (const local of patternNames(d.id)) {
            refs.add(local);
            if (callee === 'useFieldModel' && name) model.fields.set(local, name);
          }
      } else if (call && (callee === 'defineField' || (call.callee.type === 'MemberExpression' && call.callee.property.type === 'Identifier' && call.callee.property.name === 'defineField'))) {
        const [local, attrs] = d.id.type === 'ArrayPattern' ? d.id.elements : [];
        if (local?.type === 'Identifier' && first?.type === 'StringLiteral') {
          model.fields.set(local.name, first.value);
          refs.add(local.name);
          if (attrs?.type === 'Identifier') refs.add(attrs.name);
        }
      } else if (callee?.startsWith('use') || callee === 'storeToRefs' || callee === 'inject') {
        // Values taken out of a composable are usually refs.
        if (d.id.type !== 'Identifier') for (const name of patternNames(d.id)) refs.add(name);
      }
      if (call && d.id.type === 'Identifier') {
        const name = source.slice(call.callee.start!, call.callee.end!);
        if (model.handleSubmit.has(name)) {
          const local = d.id.name;
          replaced.set(d, () => {
            model.submitters.set(local, text(call));
            return '';
          });
        }
      }
    }
  }

  // --- constants that don't depend on the component move to module level, where their values can be read ---
  const local = new Set(declared);
  for (const name of [...model.props.values()]) local.add(name);
  const hoisted = new Set<t.Node>();
  for (const n of statements) {
    if (n.type !== 'VariableDeclaration' || n.kind !== 'const') continue;
    if (n.declarations.some((d) => replaced.has(d) || d.id.type !== 'Identifier' || !d.init || isFunction(unwrap(d.init)))) continue;
    if (!isConstant(n, (name) => local.has(name) || propsNames.has(name) || emitters.has(name), SETUP_CALL)) continue;
    hoisted.add(n);
    for (const d of n.declarations) local.delete((d.id as t.Identifier).name);
  }
  for (const [name, init] of inits) if (init.type === 'ObjectExpression') model.objects.add(name);

  // --- rewrite and print ---
  for (const n of statements) {
    if (dropped.has(n) || hoisted.has(n)) continue;
    if (n.type === 'ImportDeclaration' || n.type.startsWith('TS')) continue;
    rewriteNode(s, n, source, model.ctx);
    // The virtual component is not async.
    walk(n, (x) => {
      if (/^(Function|ArrowFunction|ObjectMethod|ClassMethod)/.test(x.type)) return false;
      if (x.type === 'AwaitExpression') s.remove(x.start!, x.argument.start!);
      if (x.type === 'ForOfStatement' && x.await) return false;
      return undefined;
    });
  }
  const head: string[] = moduleLevel.map(text);
  const body: string[] = [];
  for (const n of statements) {
    if (dropped.has(n)) continue;
    if (n.type === 'ImportDeclaration' || n.type.startsWith('TS') || hoisted.has(n) || n.type === 'ExportNamedDeclaration') head.push(text(n));
    else if (n.type === 'VariableDeclaration' && n.declarations.some((d) => replaced.has(d))) body.push(...n.declarations.map((d) => (replaced.has(d) ? replaced.get(d)!() : `${n.kind} ${text(d)};`)).filter(Boolean));
    else body.push(text(n));
  }
  // Events this component emits are its callback props.
  const emitted = new Set<string>();
  const note = (x: string) => {
    for (const [, name] of x.matchAll(/\$emit\(\s*['"]([\w:-]+)['"]/g)) emitted.add(name!);
    for (const e of emitters) for (const [, name] of x.matchAll(new RegExp(`(?<![\\w$.])${e.replace('$', '\\$')}\\(\\s*['"]([\\w:-]+)['"]`, 'g'))) emitted.add(name!);
  };
  note(source);
  note(sfc.template?.content ?? '');
  for (const e of emitted) if (!model.props.has(eventProp(e))) model.props.set(eventProp(e), eventProp(e));

  model.head = head.join('\n');
  model.body = body.join('\n');
  return model;
}
