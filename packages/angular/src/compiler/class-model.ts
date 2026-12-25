import MagicString from 'magic-string';
import type * as t from '@babel/types';
import { eventProp, localName, objectEntries, setterName as conventionalSetter, unwrap, walk } from '@front-door/adapter-kit/compiler';
import { isFormExpression, readControl, type ControlModel } from './forms';

export interface ComponentTemplate {
  /** Inline: the string literal in the class file. External: the file next to it. */
  inline?: t.StringLiteral | t.TemplateLiteral;
  url?: string;
}

export interface ComponentModel {
  name: string;
  file: string;
  code: string;
  node: t.ClassDeclaration;
  /** The statement to cut from the module: the class, or the export around it. */
  statement: t.Statement;
  selectors: string[];
  template: ComponentTemplate;
  /** Public name → class member. */
  inputs: Map<string, string>;
  outputs: Map<string, string>;
  signals: Set<string>;
  state: Set<string>;
  forms: Map<string, ControlModel>;
  /** Form member → fields filled from a record (`patchValue({ role: user.role })`). */
  patched: Map<string, Set<string>>;
  /** `type` the class gives its host element (`host: { '[attr.type]': 'type()' }`), for `button[appButton]` kits. */
  hostType?: string;
  /** Implements ControlValueAccessor or exposes `value = model()`: a kit's form field. */
  isField: boolean;
  /** Classes opened through a dialog service: `dialog.open(CancelDialog)`. */
  dialogs: Set<string>;
}

const SIGNALS = new Set(['signal', 'computed', 'input', 'model', 'linkedSignal', 'toSignal', 'viewChild', 'viewChildren', 'contentChild', 'contentChildren', 'resource', 'httpResource', 'rxResource']);

/** `signal(…)` / `input.required(…)` → "signal" / "input". */
function factory(n: t.Node | null | undefined): string | undefined {
  const e = n && unwrap(n);
  if (e?.type !== 'CallExpression') return undefined;
  if (e.callee.type === 'Identifier') return e.callee.name;
  return e.callee.type === 'MemberExpression' && e.callee.object.type === 'Identifier' ? e.callee.object.name : undefined;
}

const keyName = (k: t.Node): string | undefined => (k.type === 'Identifier' ? k.name : k.type === 'StringLiteral' ? k.value : undefined);
const literalText = (n: t.Node | undefined): string | undefined =>
  n?.type === 'StringLiteral' ? n.value : n?.type === 'TemplateLiteral' && !n.expressions.length ? (n.quasis[0]!.value.cooked ?? undefined) : undefined;

function decorator(node: { decorators?: t.Decorator[] | null }, name: string): t.CallExpression | t.Identifier | undefined {
  for (const d of node.decorators ?? []) {
    const e = d.expression;
    if (e.type === 'CallExpression' && e.callee.type === 'Identifier' && e.callee.name === name) return e;
    if (e.type === 'Identifier' && e.name === name) return e;
  }
  return undefined;
}

/** The `alias` option of an input or output, wherever the API takes it. */
function alias(args: readonly t.Node[]): string | undefined {
  for (const a of args) {
    const n = unwrap(a);
    if (n.type === 'ObjectExpression') {
      const v = literalText(objectEntries(n).get('alias'));
      if (v) return v;
    }
  }
  return undefined;
}

/** `this.x` → "x". */
const thisMember = (n: t.Node): string | undefined => {
  const e = unwrap(n);
  return e.type === 'MemberExpression' && e.object.type === 'ThisExpression' && !e.computed && e.property.type === 'Identifier' ? e.property.name : undefined;
};

const thisRoot = (n: t.Node): string | undefined => {
  let e = unwrap(n);
  while (e.type === 'MemberExpression') {
    const m = thisMember(e);
    if (m) return m;
    e = unwrap(e.object);
  }
  return undefined;
};

/** What a method returns, for forms built by helpers (`this.newTraveler()`). */
export function returnedBy(fn: t.Node | undefined | null): t.Node | undefined {
  if (!fn) return undefined;
  const n = unwrap(fn);
  if (n.type === 'ArrowFunctionExpression' && n.body.type !== 'BlockStatement') return n.body;
  const body = 'body' in n ? (n.body as t.Node | null) : undefined;
  if (body?.type !== 'BlockStatement') return undefined;
  return body.body.find((s): s is t.ReturnStatement => s.type === 'ReturnStatement')?.argument ?? undefined;
}

/** The `type` a component or directive sets on its host: a literal, or the default of the member it is bound to. */
function hostType(node: t.ClassDeclaration, host: t.Node | undefined): string | undefined {
  const memberDefault = (name: string): string | undefined => {
    const member = node.body.body.find((x): x is t.ClassProperty => x.type === 'ClassProperty' && keyName(x.key) === name);
    const value = member?.value && unwrap(member.value);
    return literalText(value?.type === 'CallExpression' ? value.arguments[0] : (value ?? undefined));
  };
  if (host?.type === 'ObjectExpression') {
    const entries = objectEntries(host);
    const fixed = literalText(entries.get('type'));
    if (fixed) return fixed;
    const bound = literalText(entries.get('[attr.type]') ?? entries.get('[type]'))?.trim();
    if (bound) return /^'(\w+)'$/.exec(bound)?.[1] ?? memberDefault(bound.replace(/^this\.|\(\)$/g, ''));
  }
  for (const x of node.body.body) {
    if (x.type !== 'ClassProperty') continue;
    const binding = decorator(x, 'HostBinding');
    if (binding?.type === 'CallExpression' && /^(attr\.)?type$/.test(literalText(binding.arguments[0]) ?? '')) return memberDefault(keyName(x.key) ?? '');
  }
  return undefined;
}

/** Selectors of the directives in a module that set the `type` of their host. */
export function findHostTypes(ast: t.File): { selector: string; type: string }[] {
  return ast.program.body.flatMap((s) => {
    const node = s.type === 'ClassDeclaration' ? s : (s.type === 'ExportNamedDeclaration' || s.type === 'ExportDefaultDeclaration') && s.declaration?.type === 'ClassDeclaration' ? s.declaration : undefined;
    const meta = node && decorator(node, 'Directive');
    const arg = meta?.type === 'CallExpression' ? meta.arguments[0] : undefined;
    if (!node || arg?.type !== 'ObjectExpression') return [];
    const props = objectEntries(arg);
    const selector = literalText(props.get('selector'));
    const type = hostType(node, props.get('host'));
    return selector && type ? [{ selector, type }] : [];
  });
}

/** Find the `@Component` classes of a module. */
export function findComponents(file: string, code: string, ast: t.File): ComponentModel[] {
  const out: ComponentModel[] = [];
  const functions = new Map<string, t.Node>();
  for (const s of ast.program.body) {
    const d = s.type === 'ExportNamedDeclaration' && s.declaration ? s.declaration : s;
    if (d.type === 'FunctionDeclaration' && d.id) functions.set(d.id.name, d);
    if (d.type === 'VariableDeclaration') for (const v of d.declarations) if (v.id.type === 'Identifier' && v.init) functions.set(v.id.name, v.init);
  }
  for (const statement of ast.program.body) {
    const node = statement.type === 'ClassDeclaration' ? statement : (statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration') && statement.declaration?.type === 'ClassDeclaration' ? statement.declaration : undefined;
    if (!node?.id) continue;
    // Babel attaches decorators written before `export` to the class.
    const meta = decorator(node, 'Component');
    const arg = meta?.type === 'CallExpression' ? meta.arguments[0] : undefined;
    if (arg?.type !== 'ObjectExpression') continue;
    const props = objectEntries(arg);
    const tpl = props.get('template');
    const url = literalText(props.get('templateUrl'));
    const providers = props.get('providers');
    const model: ComponentModel = {
      name: node.id.name,
      file,
      code,
      node,
      statement,
      selectors: (literalText(props.get('selector')) ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      template: tpl?.type === 'StringLiteral' || tpl?.type === 'TemplateLiteral' ? { inline: tpl } : url ? { url } : {},
      inputs: new Map(),
      outputs: new Map(),
      signals: new Set(),
      state: new Set(),
      forms: new Map(),
      patched: new Map(),
      isField:
        (node.implements ?? []).some((i) => i.type === 'TSExpressionWithTypeArguments' && i.expression.type === 'Identifier' && i.expression.name === 'ControlValueAccessor') ||
        (!!providers && code.slice(providers.start!, providers.end!).includes('NG_VALUE_ACCESSOR')),
      dialogs: new Set(),
    };
    readMembers(model, functions);
    const type = hostType(node, props.get('host'));
    if (type) model.hostType = type;
    out.push(model);
  }
  return out;
}

function readMembers(m: ComponentModel, functions: ReadonlyMap<string, t.Node>): void {
  const members = m.node.body.body;
  const methods = new Map<string, t.Node>(functions);
  for (const x of members) if ((x.type === 'ClassMethod' || x.type === 'ClassProperty') && keyName(x.key)) methods.set(keyName(x.key)!, x.type === 'ClassMethod' ? x : (x.value ?? x));
  const resolve = (name: string) => returnedBy(methods.get(name));

  for (const x of members) {
    if (x.type !== 'ClassProperty' && x.type !== 'ClassMethod' && x.type !== 'ClassAccessorProperty') continue;
    const name = keyName(x.key);
    if (!name) continue;
    const inputDecorator = decorator(x, 'Input');
    const outputDecorator = decorator(x, 'Output');
    const args = (d: t.CallExpression | t.Identifier) => (d.type === 'CallExpression' ? (d.arguments as t.Node[]) : []);
    if (inputDecorator) m.inputs.set(literalText(args(inputDecorator)[0]) ?? alias(args(inputDecorator)) ?? name, name);
    if (outputDecorator) m.outputs.set(literalText(args(outputDecorator)[0]) ?? name, name);
    if (x.type !== 'ClassProperty') continue;
    const make = factory(x.value);
    if (make && SIGNALS.has(make)) m.signals.add(name);
    const callArgs = x.value && unwrap(x.value).type === 'CallExpression' ? ((unwrap(x.value) as t.CallExpression).arguments as t.Node[]) : [];
    if (make === 'input' || make === 'model') m.inputs.set(alias(callArgs) ?? name, name);
    if (make === 'model') {
      m.outputs.set(`${alias(callArgs) ?? name}Change`, `${name}Change`);
      if (name === 'value' || name === 'checked') m.isField = true;
    }
    if (make === 'output' || make === 'outputFromObservable') m.outputs.set(alias(callArgs) ?? name, name);
    if (isFormExpression(x.value)) {
      const form = readControl(x.value!, m.code, resolve);
      if (form) m.forms.set(name, form);
    }
  }

  // Swapping two fields or adjusting one from the form's own values doesn't fill the form from a record.
  const ownValues = new Map<string, [number, number][]>();
  for (const x of members) {
    if (x.type !== 'ClassMethod') continue;
    for (const [, form] of m.code.slice(x.start!, x.end!).matchAll(/\bthis\.([\w$]+)\.(?:getRawValue\(|value\b)/g)) ownValues.set(form!, [...(ownValues.get(form!) ?? []), [x.start!, x.end!]]);
  }

  walk(m.node.body, (n) => {
    if (n.type === 'AssignmentExpression') {
      const root = thisRoot(n.left);
      if (root && isFormExpression(n.right)) {
        // assigned in the constructor or ngOnInit
        const form = readControl(n.right, m.code, resolve);
        if (form) m.forms.set(root, form);
      } else if (root) m.state.add(root);
    }
    if (n.type === 'UpdateExpression') {
      const root = thisRoot(n.argument);
      if (root) m.state.add(root);
    }
    if (n.type !== 'CallExpression' || n.callee.type !== 'MemberExpression' || n.callee.property.type !== 'Identifier') return;
    const method = n.callee.property.name;
    const owner = thisMember(n.callee.object);
    if (owner && (method === 'set' || method === 'update') && m.signals.has(owner)) m.state.add(owner);
    if (owner && /^(patchValue|setValue|reset)$/.test(method) && !ownValues.get(owner)?.some(([from, to]) => n.start! >= from && n.start! < to)) {
      const record = n.arguments[0] && unwrap(n.arguments[0]);
      if (record?.type === 'ObjectExpression') {
        const fields = m.patched.get(owner) ?? new Set<string>();
        for (const [k, v] of objectEntries(record)) if (v.type === 'MemberExpression' || v.type === 'CallExpression' || v.type === 'Identifier') fields.add(k);
        m.patched.set(owner, fields);
      }
    }
    if (method === 'open' && owner && n.arguments[0]?.type === 'Identifier' && /^[A-Z]/.test(n.arguments[0].name)) m.dialogs.add(n.arguments[0].name);
  });
}

/** The setter for a state member, avoiding members of that name: a class with `address` and its own `setAddress()`. */
export function stateSetter(m: ComponentModel): (state: string) => string {
  const members = new Set(m.node.body.body.map((x) => ('key' in x ? keyName(x.key as t.Node) : undefined)));
  return (state) => {
    const name = conventionalSetter(state);
    return members.has(name) ? `${name}State` : name;
  };
}

const HOISTABLE = new Set(['ArrayExpression', 'ObjectExpression', 'StringLiteral', 'NumericLiteral', 'BooleanLiteral', 'TemplateLiteral']);

/**
 * The class as the top of a React-style component function: state becomes `useState`,
 * methods become local functions, forms become `useForm`. `form` supplies the schema text.
 * Constant fields are returned separately, since list values are only resolved at module level.
 */
export function componentBody(m: ComponentModel, taken: Set<string>, form: (name: string, model: ControlModel) => string): { hoisted: string; body: string } {
  const code = m.code;
  const setterName = stateSetter(m);
  const s = new MagicString(code);
  // Ranges already replaced as a whole; nothing inside them can be edited again.
  const replaced: [number, number][] = [];
  const replace = (start: number, end: number, text: string) => {
    s.overwrite(start, end, text);
    replaced.push([start, end]);
  };
  const outputsByMember = new Map([...m.outputs].map(([pub, member]) => [member, pub]));

  walk(m.node.body, (n) => {
    if (n.type === 'AssignmentExpression') {
      const root = thisRoot(n.left);
      if (root && m.state.has(root)) {
        const prefix = n.operator === '=' ? '' : `${code.slice(n.left.start!, n.left.end!).replace(/\bthis\./g, '')} ${n.operator.slice(0, -1)} `;
        replace(n.start!, n.right.start!, `${setterName(root)}(${prefix}`);
        s.appendRight(n.end!, ')');
      }
    } else if (n.type === 'UpdateExpression') {
      const root = thisRoot(n.argument);
      if (root && m.state.has(root)) {
        replace(n.start!, n.end!, `${setterName(root)}(${root} ${n.operator[0]} 1)`);
        return false;
      }
    } else if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.callee.property.type === 'Identifier') {
      const owner = thisMember(n.callee.object);
      const method = n.callee.property.name;
      const target = n.arguments[0];
      if (owner && (method === 'set' || method === 'update') && m.state.has(owner)) replace(n.callee.start!, n.callee.end!, setterName(owner));
      else if (owner && method === 'emit' && outputsByMember.has(owner)) replace(n.callee.start!, n.callee.end!, eventProp(outputsByMember.get(owner)!));
      else if (owner && method === 'open' && target?.type === 'Identifier' && m.dialogs.has(target.name)) {
        replace(n.start!, n.end!, `${setterName(`${target.name}Open`)}(true)`);
        return false;
      }
    } else if (n.type === 'MemberExpression' && n.object.type === 'ThisExpression' && !n.computed && !replaced.some(([a, b]) => n.start! >= a && n.start! < b)) {
      s.remove(n.start!, n.property.start!);
      if (n.property.type === 'Identifier' && localName(n.property.name) !== n.property.name) s.appendRight(n.property.end!, '_');
    }
  });

  const inputMembers = new Set(m.inputs.values());
  const hoisted: string[] = [];
  const body: string[] = [];
  const declared = new Set<string>(inputMembers);
  const slice = (n: t.Node) => {
    try {
      return s.slice(n.start!, n.end!);
    } catch {
      return 'undefined';
    }
  };
  for (const name of m.state) {
    if (declared.has(name)) body.push(`const [, ${setterName(name)}] = useState();`);
    else body.push(`const [${localName(name)}, ${setterName(name)}] = useState();`);
    declared.add(name);
  }
  for (const d of m.dialogs) body.push(`const [, ${setterName(`${d}Open`)}] = useState();`);
  for (const [name, model] of m.forms) {
    if (declared.has(name)) continue;
    declared.add(name);
    body.push(`const ${localName(name)} = ${form(name, model)};`);
  }
  for (const x of m.node.body.body) {
    const name = 'key' in x ? keyName(x.key as t.Node) : undefined;
    if (!name || declared.has(name) || m.outputs.has(name)) continue;
    if (x.type === 'ClassProperty' && x.value) {
      declared.add(name);
      const v = unwrap(x.value);
      const isStatic = HOISTABLE.has(v.type) && !/\bthis\b/.test(code.slice(v.start!, v.end!)) && !taken.has(name);
      if (isStatic) taken.add(name);
      (isStatic ? hoisted : body).push(`const ${localName(name)} = ${slice(x.value)};`);
    } else if (x.type === 'ClassMethod' && x.kind === 'method') {
      declared.add(name);
      const params = x.params.map((p) => (p.type === 'TSParameterProperty' ? '' : slice(p))).filter(Boolean);
      body.push(`${x.async ? 'async ' : ''}function ${localName(name)}(${params.join(', ')}) ${slice(x.body)}`);
    } else if (x.type === 'ClassMethod' && x.kind === 'get') {
      declared.add(name);
      const r = returnedBy(x);
      body.push(`const ${localName(name)} = ${r ? slice(r) : 'undefined'};`);
    }
  }
  return { hoisted: hoisted.join('\n'), body: body.join('\n') };
}
