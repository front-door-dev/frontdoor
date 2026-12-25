import type * as t from '@babel/types';
import { objectEntries, unwrap } from '@front-door/adapter-kit/compiler';

/** A FormControl, FormGroup or FormArray, reduced to what a JSON Schema can express. */
export type ControlModel =
  | { kind: 'control'; type?: 'string' | 'number' | 'boolean'; initial?: string | number | boolean; dynamicInitial?: boolean; rules: string[]; required: boolean }
  | { kind: 'group'; controls: Map<string, ControlModel> }
  | { kind: 'array'; item?: ControlModel };

/** What the template says about a control: its input type, and the options of a select or radio group. */
export interface ControlHint {
  type?: string;
  options?: string[];
}

/** Finds what `this.newTraveler()` or `newTraveler()` returns. */
export type ResolveCall = (name: string) => t.Node | undefined;

const calleeName = (n: t.Node): string | undefined => (n.type === 'Identifier' ? n.name : n.type === 'MemberExpression' && n.property.type === 'Identifier' ? n.property.name : undefined);

function primitive(n: t.Node | undefined): string | number | boolean | undefined {
  if (!n) return undefined;
  const e = unwrap(n);
  if (e.type === 'StringLiteral' || e.type === 'NumericLiteral' || e.type === 'BooleanLiteral') return e.value;
  if (e.type === 'UnaryExpression' && e.operator === '-' && e.argument.type === 'NumericLiteral') return -e.argument.value;
  return undefined;
}

/** `Validators.required`, `[Validators.min(1), …]` or `{ validators: … }` → rules. */
function readValidators(node: t.Node | undefined, code: string, out: { rules: string[]; required: boolean }): void {
  if (!node) return;
  const n = unwrap(node);
  if (n.type === 'ArrayExpression') {
    for (const e of n.elements) if (e) readValidators(e, code, out);
    return;
  }
  if (n.type === 'ObjectExpression') return readValidators(objectEntries(n).get('validators'), code, out);
  const call = n.type === 'CallExpression' ? n : undefined;
  const ref = call ? call.callee : n;
  if (ref.type !== 'MemberExpression' || ref.object.type !== 'Identifier' || ref.object.name !== 'Validators' || ref.property.type !== 'Identifier') return;
  const arg = call?.arguments[0];
  const value = primitive(arg);
  switch (ref.property.name) {
    case 'required':
      out.required = true;
      break;
    case 'requiredTrue':
      out.required = true;
      out.rules.push('$true');
      break;
    case 'email':
      out.rules.push('.email()');
      break;
    case 'min':
    case 'max':
      if (typeof value === 'number') out.rules.push(`.${ref.property.name}(${value})`);
      break;
    case 'minLength':
    case 'maxLength':
      if (typeof value === 'number') out.rules.push(`.${ref.property.name === 'minLength' ? 'min' : 'max'}(${value})`);
      break;
    case 'pattern': {
      const re = arg && unwrap(arg);
      // Angular anchors string patterns itself; a RegExp is used as written.
      if (re?.type === 'RegExpLiteral') out.rules.push(`.regex(/${re.pattern}/)`);
      else if (typeof value === 'string') {
        const anchored = `${value.startsWith('^') ? '' : '^'}${value}${value.endsWith('$') ? '' : '$'}`;
        out.rules.push(`.regex(/${anchored.replace(/(?<!\\)\//g, '\\/')}/)`);
      }
      break;
    }
  }
}

function control(initial: t.Node | undefined, validators: t.Node | undefined, code: string): ControlModel {
  let init = initial && unwrap(initial);
  if (init?.type === 'ObjectExpression') init = objectEntries(init).get('value');
  const value = primitive(init);
  const read = { rules: [] as string[], required: false };
  readValidators(validators, code, read);
  const empty = !init || init.type === 'NullLiteral' || (init.type === 'Identifier' && init.name === 'undefined');
  return {
    kind: 'control',
    ...(value !== undefined ? { type: typeof value as 'string' | 'number' | 'boolean', initial: value } : {}),
    ...(value === undefined && !empty ? { dynamicInitial: true } : {}),
    ...read,
  };
}

/** Read `new FormGroup({…})`, `fb.group({…})`, `fb.nonNullable.group({…})`, `fb.array([…])`, `new FormControl(…)`, `['', Validators.required]`. */
export function readControl(node: t.Node | undefined, code: string, resolve: ResolveCall, depth = 0): ControlModel | undefined {
  if (!node || depth > 8) return undefined;
  const n = unwrap(node);
  if (n.type === 'ArrayExpression') return control(n.elements[0] ?? undefined, n.elements[1] ?? undefined, code);
  if (n.type !== 'NewExpression' && n.type !== 'CallExpression') return control(n, undefined, code);
  const name = calleeName(n.callee);
  const [a0, a1] = n.arguments as t.Node[];
  switch (name) {
    case 'FormGroup':
    case 'UntypedFormGroup':
    case 'FormRecord':
    case 'group':
    case 'record': {
      const obj = a0 && unwrap(a0);
      const controls = new Map<string, ControlModel>();
      if (obj?.type === 'ObjectExpression')
        for (const [key, value] of objectEntries(obj)) {
          const c = readControl(value, code, resolve, depth + 1);
          if (c) controls.set(key, c);
        }
      return { kind: 'group', controls };
    }
    case 'FormArray':
    case 'array': {
      const arr = a0 && unwrap(a0);
      const first = arr?.type === 'ArrayExpression' ? arr.elements.find((e) => e && e.type !== 'SpreadElement') : undefined;
      const item = first ? readControl(first, code, resolve, depth + 1) : undefined;
      return { kind: 'array', ...(item ? { item } : {}) };
    }
    case 'FormControl':
    case 'UntypedFormControl':
    case 'control':
      return control(a0, a1, code);
    default: {
      const returned = name ? resolve(name) : undefined;
      const inner = returned && readControl(returned, code, resolve, depth + 1);
      // A call that isn't a form helper is just a computed initial value.
      return inner && inner.kind !== 'control' ? inner : control(n, undefined, code);
    }
  }
}

/** Is this expression a reactive form? */
export function isFormExpression(node: t.Node | undefined | null): boolean {
  if (!node) return false;
  const n = unwrap(node);
  if (n.type === 'NewExpression') return n.callee.type === 'Identifier' && /^(Untyped)?FormGroup$/.test(n.callee.name);
  if (n.type !== 'CallExpression' || n.callee.type !== 'MemberExpression') return false;
  if (calleeName(n.callee) !== 'group') return false;
  const owner = n.callee.object;
  return /^(fb|formBuilder|builder|nonNullable|_fb|_formBuilder)$/i.test(calleeName(owner) ?? '') || (owner.type === 'CallExpression' && owner.callee.type === 'Identifier' && owner.callee.name === 'inject');
}

/** Does it hold a required control that starts out empty? If not, leaving it alone is valid. */
function needsInput(model: ControlModel | undefined): boolean {
  if (!model) return false;
  if (model.kind === 'array') return needsInput(model.item);
  if (model.kind === 'group') return [...model.controls.values()].some(needsInput);
  return model.required && !model.dynamicInitial && (model.initial === undefined || model.initial === '');
}

/** Emit the model as a Zod expression, the form language `@front-door/compiler` already understands. */
export function toZod(model: ControlModel, hints: ReadonlyMap<string, ControlHint>, path = ''): string {
  const at = (k: string) => (path ? `${path}.${k}` : k);
  if (model.kind === 'group') return `z.object({ ${[...model.controls].map(([k, c]) => `${JSON.stringify(k)}: ${toZod(c, hints, at(k))}`).join(', ')} })`;
  if (model.kind === 'array') return `z.array(${model.item ? toZod(model.item, hints, at('*')) : 'z.any()'})${needsInput(model) ? '' : '.optional()'}`;
  const hint = hints.get(path);
  const type = hint?.type === 'checkbox' ? 'boolean' : hint?.type === 'number' || hint?.type === 'range' ? 'number' : (model.type ?? 'string');
  if (model.rules.includes('$true')) return 'z.literal(true)';
  const rules = model.rules.filter((r) => type === 'string' || (type === 'number' && /^\.(min|max)\(/.test(r)));
  if (type === 'string' && hint?.options?.length) return `z.enum(${JSON.stringify(hint.options)})${model.required ? '' : '.optional()'}`;
  if (type === 'string' && model.required && !rules.some((r) => /^\.min\(/.test(r))) rules.unshift('.min(1)');
  if (type === 'string' && hint?.type === 'date' && !rules.includes('.date()')) rules.push('.date()');
  return `z.${type}()${rules.join('')}${model.required ? '' : '.optional()'}`;
}

/** Initial values worth telling an agent about, plus fields filled later from a record being edited. */
export function defaultValues(model: ControlModel, patched: ReadonlySet<string>): string {
  if (model.kind !== 'group') return '{}';
  const out: string[] = [];
  for (const [k, c] of model.controls) {
    if (c.kind !== 'control') continue;
    if (patched.has(k) || c.dynamicInitial) out.push(`${JSON.stringify(k)}: record.${/^[\w$]+$/.test(k) ? k : 'value'}`);
    else if (c.initial !== undefined && c.initial !== '' && !c.rules.includes('$true')) out.push(`${JSON.stringify(k)}: ${JSON.stringify(c.initial)}`);
  }
  return `{ ${out.join(', ')} }`;
}
