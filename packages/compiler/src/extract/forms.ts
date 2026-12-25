import type { NodePath } from '@babel/traverse';
import type * as t from '@babel/types';
import type { JsonSchema, JsonValue } from '@front-door/core';
import { literal } from '../ast/literal';
import { unwrapExpression, type Project } from '../ast/project';
import { traverse } from '../ast/traverse';
import type { Injection } from './actions';
import { attrs, handlerExpr, publicProp, tagName } from './jsx';
import { compileSchemaNode } from './schema-compiler';

/** A compiled form from React Hook Form, Formik, or TanStack Form. */
export interface ExtractedForm {
  file: string;
  /** Component that owns the form. */
  component: string;
  /** The component function node (for locating JSX/handlers). */
  componentNode: t.Node;
  /** Form framework kind. */
  library?: 'rhf' | 'formik' | 'tanstack';
  /** Enclosing `<Formik>` JSX element when declared via JSX rather than a hook. */
  formikElement?: t.JSXElement;
  schema: JsonSchema;
  schemaName?: string;
  schemaSource: 'evaluated' | 'static';
  /** Field names discovered in the component (falls back to schema keys). */
  fields: string[];
  /** Local name (or `form.handleSubmit`) of the form's submit dispatcher. */
  handleSubmit: string;
  /** Argument passed to handleSubmit(...) or `onSubmit` option — the submit callback. */
  submitHandler?: t.Node;
  warnings: string[];
  loc: { line: number; column: number };
  /** Set when the form is a usage of a shared form component (`<Form schema={…} onSubmit={…}>`). */
  usage?: t.JSXElement;
  wrapper?: FormWrapper;
}

/** A component that owns useForm and <form>, and gets the schema from whoever renders it. */
export interface FormWrapper {
  file: string;
  component: string;
  componentNode: t.Node;
  /** Attributes that pass a usage's data-fd-id and data-fd-key on to the <form>. */
  injections: Injection[];
}

type FnPath = NodePath<t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression>;

const RHF_RESOLVERS = new Set([
  'zodResolver',
  'valibotResolver',
  'arktypeResolver',
  'standardSchemaResolver',
  'yupResolver',
]);

/** Name of the component a function path defines. */
export function componentName(fn: FnPath): string | undefined {
  const node = fn.node;
  if (node.type === 'FunctionDeclaration') return node.id?.name ?? 'default';
  if (node.type === 'FunctionExpression' && node.id?.name) return node.id.name;
  const parent = fn.parentPath;
  if (parent?.isVariableDeclarator() && parent.node.id.type === 'Identifier') return parent.node.id.name;
  if (parent?.isCallExpression()) {
    const decl = parent.parentPath;
    if (decl?.isVariableDeclarator() && decl.node.id.type === 'Identifier') return decl.node.id.name;
  }
  if (
    parent?.isObjectProperty() &&
    !parent.node.computed &&
    parent.node.key.type === 'Identifier' &&
    parent.node.key.name === 'component'
  ) {
    return `RouteComponent_${node.start ?? 0}`;
  }
  if (parent?.isExportDefaultDeclaration()) return 'default';
  return undefined;
}

/** Outermost enclosing function whose name looks like a component (Capitalized). */
export function enclosingComponent(path: NodePath): FnPath | undefined {
  let found: FnPath | undefined;
  let p: NodePath | null = path.parentPath;
  while (p) {
    if (p.isFunctionDeclaration() || p.isFunctionExpression() || p.isArrowFunctionExpression()) {
      const name = componentName(p as FnPath);
      if (name && (/^[A-Z]/.test(name) || name === 'default')) found = p as FnPath;
    }
    p = p.parentPath;
  }
  return found;
}

const calleeText = (c: t.Node): string | undefined =>
  c.type === 'Identifier'
    ? c.name
    : c.type === 'MemberExpression' && c.object.type === 'Identifier' && c.property.type === 'Identifier'
      ? `${c.object.name}.${c.property.name}`
      : undefined;

interface RawForm {
  file: string;
  component: string;
  componentNode: t.Node;
  library: 'rhf' | 'formik' | 'tanstack';
  formikElement?: t.JSXElement;
  schemaArg?: t.Node;
  fieldValidators?: Map<string, t.Node>;
  defaultValuesArg?: t.Node;
  handleSubmit: string;
  register?: string;
  submitHandler?: t.Node;
  fields: string[];
  loc: { line: number; column: number };
  /** Component props spread into the useForm options (`useForm({ ...options })`). */
  optionProps?: string[];
  usage?: t.JSXElement;
  wrapper?: FormWrapper;
}

function resolveObjectExpr(project: Project, file: string, node: t.Node, depth = 0): { file: string; obj: t.ObjectExpression } | undefined {
  if (depth > 4) return undefined;
  const n = unwrapExpression(node);
  if (n.type === 'ObjectExpression') return { file, obj: n };
  if (n.type === 'Identifier') {
    const sym = project.resolveBinding(file, n.name);
    if (sym?.node && sym.external === undefined && sym.node !== n) return resolveObjectExpr(project, sym.file, sym.node, depth + 1);
    return undefined;
  }
  if (n.type === 'CallExpression' && n.callee.type === 'Identifier') {
    const sym = project.resolveBinding(file, n.callee.name);
    if (!sym?.node || sym.external !== undefined) return undefined;
    const fn = unwrapExpression(sym.node);
    if (fn.type === 'ArrowFunctionExpression' || fn.type === 'FunctionExpression' || fn.type === 'FunctionDeclaration') {
      if (fn.body.type === 'BlockStatement') {
        const ret = fn.body.body.find((s): s is t.ReturnStatement => s.type === 'ReturnStatement');
        return ret?.argument ? resolveObjectExpr(project, sym.file, ret.argument, depth + 1) : undefined;
      }
      return resolveObjectExpr(project, sym.file, fn.body, depth + 1);
    }
  }
  return undefined;
}

function isLikelyEmptyExpr(node: t.Node): boolean {
  const n = unwrapExpression(node);
  if (n.type === 'NullLiteral') return true;
  if (n.type === 'Identifier' && n.name === 'undefined') return true;
  if (n.type === 'StringLiteral' && n.value === '') return true;
  if (n.type === 'ArrayExpression' && n.elements.length === 0) return true;
  if (n.type === 'LogicalExpression' && (n.operator === '??' || n.operator === '||')) {
    // `record?.title ?? ''` holds the record's value in an edit form
    const left = unwrapExpression(n.left);
    return left.type !== 'MemberExpression' && left.type !== 'OptionalMemberExpression' && isLikelyEmptyExpr(n.right);
  }
  if (n.type === 'ConditionalExpression') {
    return isLikelyEmptyExpr(n.consequent) || isLikelyEmptyExpr(n.alternate);
  }
  return false;
}

/** The schema given to a resolver (`zodResolver(schema)`), also when it is conditional (`schema ? zodResolver(schema) : undefined`). */
function resolverArg(node: t.Node): t.Node | undefined {
  const r = unwrapExpression(node);
  if (r.type === 'CallExpression') return r.callee.type === 'Identifier' && RHF_RESOLVERS.has(r.callee.name) ? r.arguments[0] : undefined;
  if (r.type === 'ConditionalExpression') return resolverArg(r.consequent) ?? resolverArg(r.alternate);
  if (r.type === 'LogicalExpression') return resolverArg(r.right);
  return undefined;
}

/** Extract non-empty defaults and inferred primitive types from `defaultValues` / `initialValues`. */
function extractDefaultValues(
  project: Project,
  file: string,
  node: t.Node | undefined,
  depth = 0,
): { values: Record<string, JsonValue>; optionalKeys: Set<string>; inferredTypes: Record<string, JsonSchema> } {
  const values: Record<string, JsonValue> = {};
  const optionalKeys = new Set<string>();
  const inferredTypes: Record<string, JsonSchema> = {};
  if (!node || depth > 4) return { values, optionalKeys, inferredTypes };
  const resolved = resolveObjectExpr(project, file, node, depth);
  if (!resolved) return { values, optionalKeys, inferredTypes };
  for (const prop of resolved.obj.properties) {
    if (prop.type === 'SpreadElement') {
      const inner = extractDefaultValues(project, resolved.file, prop.argument, depth + 1);
      Object.assign(values, inner.values);
      Object.assign(inferredTypes, inner.inferredTypes);
      for (const k of inner.optionalKeys) optionalKeys.add(k);
      continue;
    }
    if (prop.type !== 'ObjectProperty' || prop.computed) continue;
    const key = prop.key.type === 'Identifier' ? prop.key.name : prop.key.type === 'StringLiteral' ? prop.key.value : undefined;
    if (!key) continue;
    const val = literal(project, resolved.file, prop.value);
    if (typeof val === 'string') inferredTypes[key] = { type: 'string' };
    else if (typeof val === 'number') inferredTypes[key] = { type: 'number' };
    else if (typeof val === 'boolean') inferredTypes[key] = { type: 'boolean' };
    else if (Array.isArray(val)) inferredTypes[key] = { type: 'array', items: {} };

    if (val !== undefined && val !== null && val !== '' && !(Array.isArray(val) && val.length === 0)) {
      values[key] = val;
      optionalKeys.add(key);
    } else if (val === undefined && !isLikelyEmptyExpr(prop.value)) {
      optionalKeys.add(key);
    }
  }
  return { values, optionalKeys, inferredTypes };
}

function pickValidatorSchema(validatorsObj: t.Node | undefined): t.Node | undefined {
  if (!validatorsObj) return undefined;
  const obj = unwrapExpression(validatorsObj);
  if (obj.type !== 'ObjectExpression') return undefined;
  for (const keyName of ['onSubmit', 'onChange', 'onBlur', 'onDynamic']) {
    for (const p of obj.properties) {
      if (p.type === 'ObjectProperty' && !p.computed && p.key.type === 'Identifier' && p.key.name === keyName) {
        const val = unwrapExpression(p.value);
        // Skip inline validation callbacks `(opts) => ...` unless they aren't functions (Standard Schema / Zod / Valibot / ArkType objects & calls)
        if (val.type !== 'ArrowFunctionExpression' && val.type !== 'FunctionExpression') {
          return val;
        }
      }
    }
  }
  return undefined;
}

function jsxAttrExpr(el: t.JSXElement, attrName: string): t.Node | undefined {
  for (const a of el.openingElement.attributes) {
    if (a.type !== 'JSXAttribute' || a.name.type !== 'JSXIdentifier' || a.name.name !== attrName) continue;
    if (a.value?.type === 'StringLiteral') return a.value;
    if (a.value?.type === 'JSXExpressionContainer' && a.value.expression.type !== 'JSXEmptyExpression') {
      return unwrapExpression(a.value.expression);
    }
  }
  return undefined;
}

function findRawForms(project: Project): RawForm[] {
  const out: RawForm[] = [];
  for (const mod of project.modules.values()) {
    const hasHook = mod.code.includes('useForm') || mod.code.includes('useFormik');
    const hasFormikJsx = mod.code.includes('<Formik');
    if (!hasHook && !hasFormikJsx) continue;

    traverse(mod.ast, {
      CallExpression(path) {
        const callee = path.node.callee;
        const hookName =
          callee.type === 'Identifier'
            ? callee.name
            : callee.type === 'MemberExpression' && callee.property.type === 'Identifier'
              ? callee.property.name
              : undefined;
        if (hookName !== 'useForm' && hookName !== 'useFormik') return;

        const opts = path.node.arguments[0] ? unwrapExpression(path.node.arguments[0]) : undefined;
        if (opts?.type !== 'ObjectExpression') return;
        const fn = enclosingComponent(path);
        if (!fn) return;

        // 1. Formik `useFormik({ initialValues, validationSchema, onSubmit })`
        if (hookName === 'useFormik') {
          let schemaArg: t.Node | undefined;
          let defaultValuesArg: t.Node | undefined;
          let submitHandler: t.Node | undefined;
          for (const p of opts.properties) {
            if (p.type !== 'ObjectProperty' || p.key.type !== 'Identifier') continue;
            if (p.key.name === 'validationSchema') schemaArg = p.value;
            if (p.key.name === 'initialValues') defaultValuesArg = p.value;
            if (p.key.name === 'onSubmit') submitHandler = p.value;
          }
          if (!schemaArg && !defaultValuesArg) return;

          let handleSubmit = 'handleSubmit';
          let getFieldPropsName = 'getFieldProps';
          const decl = path.parentPath;
          if (decl.isVariableDeclarator()) {
            const id = decl.node.id;
            if (id.type === 'Identifier') {
              handleSubmit = `${id.name}.handleSubmit`;
              getFieldPropsName = `${id.name}.getFieldProps`;
            } else if (id.type === 'ObjectPattern') {
              for (const p of id.properties) {
                if (p.type !== 'ObjectProperty' || p.key.type !== 'Identifier' || p.value.type !== 'Identifier') continue;
                if (p.key.name === 'handleSubmit') handleSubmit = p.value.name;
                if (p.key.name === 'getFieldProps') getFieldPropsName = p.value.name;
              }
            }
          }

          const fields: string[] = [];
          fn.traverse({
            CallExpression(inner) {
              const name = calleeText(inner.node.callee);
              const a0 = inner.node.arguments[0];
              if (name === getFieldPropsName && a0?.type === 'StringLiteral' && !fields.includes(a0.value)) {
                fields.push(a0.value);
              }
            },
          });

          out.push({
            file: mod.file,
            component: componentName(fn)!,
            componentNode: fn.node,
            library: 'formik',
            ...(schemaArg ? { schemaArg } : {}),
            ...(defaultValuesArg ? { defaultValuesArg } : {}),
            handleSubmit,
            ...(submitHandler ? { submitHandler } : {}),
            fields,
            loc: path.node.loc?.start ?? { line: 0, column: 0 },
          });
          return;
        }

        // 2. React Hook Form `useForm({ resolver, defaultValues })` vs TanStack Form `useForm({ defaultValues, validators, onSubmit })`
        let resolverSchemaArg: t.Node | undefined;
        let validatorsNode: t.Node | undefined;
        let defaultValuesArg: t.Node | undefined;
        let onSubmitOpt: t.Node | undefined;
        const spreads: t.Node[] = [];
        for (const p of opts.properties) {
          if (p.type === 'SpreadElement') spreads.push(p.argument);
          if (p.type !== 'ObjectProperty' || p.key.type !== 'Identifier') continue;
          if (p.key.name === 'defaultValues') defaultValuesArg = p.value;
          if (p.key.name === 'validators') validatorsNode = p.value;
          if (p.key.name === 'onSubmit') onSubmitOpt = p.value;
          if (p.key.name === 'resolver') resolverSchemaArg = resolverArg(p.value);
        }

        // Check if this is a TanStack Form (`@tanstack/react-form` import, `validators`, or `<form.Field>` JSX usage)
        const sym = callee.type === 'Identifier' ? project.resolveBinding(mod.file, callee.name) : undefined;
        const isTanStackImport = Boolean(sym?.external && sym.external.includes('@tanstack/'));
        let formVarName: string | undefined;
        const decl = path.parentPath;
        if (decl.isVariableDeclarator() && decl.node.id.type === 'Identifier') {
          formVarName = decl.node.id.name;
        }

        const fieldValidators = new Map<string, t.Node>();
        const tanstackFields: string[] = [];
        if (formVarName && (isTanStackImport || validatorsNode || onSubmitOpt)) {
          fn.traverse({
            JSXElement(jsxPath) {
              const nameNode = jsxPath.node.openingElement.name;
              if (
                nameNode.type === 'JSXMemberExpression' &&
                nameNode.object.type === 'JSXIdentifier' &&
                nameNode.object.name === formVarName &&
                nameNode.property.name === 'Field'
              ) {
                const nameExpr = jsxAttrExpr(jsxPath.node, 'name');
                const fieldName = nameExpr?.type === 'StringLiteral' ? nameExpr.value : undefined;
                if (!fieldName) return;
                if (!tanstackFields.includes(fieldName)) tanstackFields.push(fieldName);
                const valExpr = jsxAttrExpr(jsxPath.node, 'validators');
                const picked = pickValidatorSchema(valExpr);
                if (picked) fieldValidators.set(fieldName, picked);
              }
            },
          });
        }

        if (!resolverSchemaArg && (isTanStackImport || validatorsNode || tanstackFields.length > 0)) {
          const formLevelSchema = pickValidatorSchema(validatorsNode);
          if (!formLevelSchema && fieldValidators.size === 0 && !defaultValuesArg) return;
          const handleSubmit = formVarName ? `${formVarName}.handleSubmit` : 'handleSubmit';
          out.push({
            file: mod.file,
            component: componentName(fn)!,
            componentNode: fn.node,
            library: 'tanstack',
            ...(formLevelSchema ? { schemaArg: formLevelSchema } : {}),
            ...(fieldValidators.size ? { fieldValidators } : {}),
            ...(defaultValuesArg ? { defaultValuesArg } : {}),
            handleSubmit,
            ...(onSubmitOpt ? { submitHandler: onSubmitOpt } : {}),
            fields: tanstackFields,
            loc: path.node.loc?.start ?? { line: 0, column: 0 },
          });
          return;
        }

        if (!resolverSchemaArg) return;

        let handleSubmit = 'handleSubmit';
        let register = 'register';
        if (decl.isVariableDeclarator()) {
          const id = decl.node.id;
          if (id.type === 'Identifier') {
            handleSubmit = `${id.name}.handleSubmit`;
            register = `${id.name}.register`;
          } else if (id.type === 'ObjectPattern') {
            for (const p of id.properties) {
              if (p.type !== 'ObjectProperty' || p.key.type !== 'Identifier' || p.value.type !== 'Identifier') continue;
              if (p.key.name === 'handleSubmit') handleSubmit = p.value.name;
              if (p.key.name === 'register') register = p.value.name;
            }
          }
        }

        let submitHandler: t.Node | undefined;
        const fields: string[] = [];
        fn.traverse({
          CallExpression(inner) {
            const name = calleeText(inner.node.callee);
            const a0 = inner.node.arguments[0];
            if (name === handleSubmit && a0 && !submitHandler) submitHandler = a0;
            if (name === register && a0?.type === 'StringLiteral' && !fields.includes(a0.value)) fields.push(a0.value);
          },
        });
        out.push({
          file: mod.file,
          component: componentName(fn)!,
          componentNode: fn.node,
          library: 'rhf',
          schemaArg: resolverSchemaArg,
          ...(defaultValuesArg ? { defaultValuesArg } : {}),
          handleSubmit,
          register,
          submitHandler,
          fields,
          loc: path.node.loc?.start ?? { line: 0, column: 0 },
          optionProps: spreads.map((x) => publicProp(fn.node, x)).filter((x) => x !== undefined),
        });
      },

      // 3. `<Formik initialValues={...} validationSchema={...} onSubmit={...}>`
      JSXElement(path) {
        const nameNode = path.node.openingElement.name;
        if (nameNode.type !== 'JSXIdentifier' || nameNode.name !== 'Formik') return;
        const fn = enclosingComponent(path);
        if (!fn) return;
        const schemaArg = jsxAttrExpr(path.node, 'validationSchema');
        const defaultValuesArg = jsxAttrExpr(path.node, 'initialValues');
        const submitHandler = jsxAttrExpr(path.node, 'onSubmit');
        if (!schemaArg && !defaultValuesArg) return;

        // If `<Formik>` uses a render-prop function `{(formikProps) => <form onSubmit={formikProps.handleSubmit}>}`, record its handleSubmit name
        let handleSubmit = 'formik.handleSubmit';
        for (const child of path.node.children) {
          if (child.type === 'JSXExpressionContainer' && (child.expression.type === 'ArrowFunctionExpression' || child.expression.type === 'FunctionExpression')) {
            const p0 = child.expression.params[0];
            if (p0?.type === 'Identifier') handleSubmit = `${p0.name}.handleSubmit`;
            else if (p0?.type === 'ObjectPattern') {
              for (const prop of p0.properties) {
                if (prop.type === 'ObjectProperty' && prop.key.type === 'Identifier' && prop.key.name === 'handleSubmit' && prop.value.type === 'Identifier') {
                  handleSubmit = prop.value.name;
                }
              }
            }
          }
        }

        out.push({
          file: mod.file,
          component: componentName(fn)!,
          componentNode: fn.node,
          library: 'formik',
          formikElement: path.node,
          ...(schemaArg ? { schemaArg } : {}),
          ...(defaultValuesArg ? { defaultValuesArg } : {}),
          handleSubmit,
          ...(submitHandler ? { submitHandler } : {}),
          fields: [],
          loc: path.node.loc?.start ?? { line: 0, column: 0 },
        });
      },
    });
  }
  return out;
}

/** How a usage's data-fd-id and data-fd-key get to the shared component's <form>; undefined when it has none. */
function wrapperOf(raw: RawForm): FormWrapper | undefined {
  let form: t.JSXElement | undefined;
  const find = (n: unknown): void => {
    if (form || !n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(find);
    const node = n as t.Node;
    if (node.type === 'JSXElement' && tagName(node) === 'form' && attrs(node).has('onSubmit')) {
      form = node;
      return;
    }
    for (const [k, v] of Object.entries(node)) if (k !== 'loc' && !k.endsWith('Comments')) find(v);
  };
  find((raw.componentNode as t.Function).body);
  const param = (raw.componentNode as t.Function).params?.[0];
  if (!form || !param) return undefined;
  const injections: Injection[] = [];
  const pos = form.openingElement.name.end!;
  const spread = form.openingElement.attributes.flatMap((a) => (a.type === 'JSXSpreadAttribute' && a.argument.type === 'Identifier' ? [a.argument.name] : []));
  if (param.type === 'ObjectPattern') {
    const rest = param.properties.find((p) => p.type === 'RestElement');
    if (!(rest?.argument.type === 'Identifier' && spread.includes(rest.argument.name)))
      injections.push(
        { file: raw.file, pos: param.start! + 1, attr: '"data-fd-id": __fdId, "data-fd-key": __fdKey,' },
        { file: raw.file, pos, attr: 'data-fd-id={__fdId} data-fd-key={__fdKey}' },
      );
  } else if (param.type === 'Identifier') {
    if (!spread.includes(param.name)) injections.push({ file: raw.file, pos, attr: `data-fd-id={${param.name}["data-fd-id"]} data-fd-key={${param.name}["data-fd-key"]}` });
  } else return undefined;
  return { file: raw.file, component: raw.component, componentNode: raw.componentNode, injections };
}

/** Field names registered inside a usage: `{({ register }) => <input {...register('title')} />}`. */
function registeredFields(path: NodePath): string[] {
  const fields: string[] = [];
  path.traverse({
    CallExpression(p) {
      const a0 = p.node.arguments[0];
      if (/^(\w+\.)?register$/.test(calleeText(p.node.callee) ?? '') && a0?.type === 'StringLiteral' && !fields.includes(a0.value)) fields.push(a0.value);
    },
  });
  return fields;
}

/**
 * A form component shared by the app takes its schema as a prop, so the forms users see are its
 * usages. Replace each such component with one form per place it is rendered.
 */
function expandWrappers(project: Project, raws: RawForm[]): RawForm[] {
  const wrappers = new Map<string, { raw: RawForm; wrapper: FormWrapper; schemaProp: string }>();
  for (const raw of raws) {
    const schemaProp = publicProp(raw.componentNode, raw.schemaArg);
    const wrapper = schemaProp ? wrapperOf(raw) : undefined;
    if (schemaProp && wrapper) wrappers.set(`${raw.file}#${raw.component}`, { raw, wrapper, schemaProp });
  }
  if (wrappers.size === 0) return raws;
  const used = new Set<RawForm>();
  const out: RawForm[] = [];
  for (const mod of project.modules.values()) {
    if (!/<[A-Z]/.test(mod.code)) continue;
    traverse(mod.ast, {
      JSXElement(path) {
        const el = path.node;
        const tag = tagName(el);
        const sym = tag && /^[A-Z]/.test(tag) ? project.resolveBinding(mod.file, tag) : undefined;
        const hit = sym?.file ? wrappers.get(`${sym.file}#${sym.name}`) : undefined;
        const fn = hit && enclosingComponent(path);
        if (!hit || !fn) return;
        const { raw, wrapper, schemaProp } = hit;
        const value = (prop: string | undefined) => (prop ? handlerExpr(attrs(el).get(prop)) : undefined);
        const schemaArg = value(schemaProp);
        if (!schemaArg) return;
        let defaultValuesArg = raw.defaultValuesArg && (value(publicProp(raw.componentNode, raw.defaultValuesArg)) ?? undefined);
        for (const prop of raw.optionProps ?? []) {
          const given = value(prop);
          const opts = given && resolveObjectExpr(project, mod.file, given);
          const dv = opts?.file === mod.file ? opts.obj.properties.find((p) => p.type === 'ObjectProperty' && p.key.type === 'Identifier' && p.key.name === 'defaultValues') : undefined;
          if (dv?.type === 'ObjectProperty') defaultValuesArg = dv.value;
        }
        const submitHandler = value(publicProp(raw.componentNode, raw.submitHandler) ?? 'onSubmit');
        used.add(raw);
        out.push({
          file: mod.file,
          component: componentName(fn)!,
          componentNode: fn.node,
          library: raw.library,
          schemaArg,
          ...(defaultValuesArg ? { defaultValuesArg } : {}),
          handleSubmit: '',
          register: 'register',
          ...(submitHandler ? { submitHandler } : {}),
          fields: registeredFields(path),
          loc: el.loc?.start ?? { line: 0, column: 0 },
          usage: el,
          wrapper,
        });
      },
    });
  }
  return [...raws.filter((r) => !used.has(r)), ...out];
}

/** Extract RHF (Zod/Valibot/ArkType/Standard Schema/Yup), Formik (+ Yup/Zod), and TanStack Form schemas. */
export async function extractForms(project: Project): Promise<ExtractedForm[]> {
  const raws = expandWrappers(project, findRawForms(project));
  const cache = new Map<string, Promise<JsonSchema>>();
  return Promise.all(
    raws.map(async (raw): Promise<ExtractedForm> => {
      const warnings: string[] = [];
      let schema: JsonSchema | undefined;
      let schemaSource: ExtractedForm['schemaSource'] = 'static';
      let schemaName: string | undefined;

      if (raw.schemaArg) {
        const arg = unwrapExpression(raw.schemaArg);
        schemaName = arg.type === 'Identifier' ? arg.name : undefined;
        const compiled = await compileSchemaNode(project, raw.file, raw.schemaArg, cache);
        schema = compiled.schema;
        schemaSource = compiled.source;
        warnings.push(...compiled.warnings);
      }

      const defaults = extractDefaultValues(project, raw.file, raw.defaultValuesArg);

      // Merge per-field TanStack `<form.Field validators={...}>` schemas or inferred types when present
      if (raw.fieldValidators?.size || (!schema && Object.keys(defaults.inferredTypes).length > 0)) {
        const baseProps: Record<string, JsonSchema> =
          schema && schema.type === 'object' && schema.properties ? { ...schema.properties } : { ...defaults.inferredTypes };
        const baseReq = new Set<string>(
          schema && schema.type === 'object' && Array.isArray(schema.required)
            ? schema.required
            : Object.keys(defaults.inferredTypes),
        );

        for (const f of raw.fields) {
          if (!baseProps[f]) {
            baseProps[f] = defaults.inferredTypes[f] ?? { type: 'string' };
            baseReq.add(f);
          }
        }
        for (const [fieldName, validatorNode] of raw.fieldValidators ?? []) {
          const compiledField = await compileSchemaNode(project, raw.file, validatorNode, cache);
          warnings.push(...compiledField.warnings);
          // Check if field schema has an optional wrapper (`anyOf` with undefined or optional flag)
          baseProps[fieldName] = compiledField.schema;
          baseReq.add(fieldName);
        }

        schema = {
          type: 'object',
          properties: baseProps,
          ...(baseReq.size ? { required: [...baseReq] } : {}),
          additionalProperties: false,
        };
      }

      if (!schema || schema.type !== 'object') {
        if (raw.schemaArg) {
          warnings.push('the schema did not compile to an object; exposing its registered fields without constraints');
        }
        schema = {
          type: 'object',
          properties: Object.fromEntries(raw.fields.map((f) => [f, defaults.inferredTypes[f] ?? {}])),
          additionalProperties: false,
        };
      }

      const props = (schema as { properties?: Record<string, JsonSchema> }).properties;
      if (props && defaults.optionalKeys.size) {
        const nextProps: Record<string, JsonSchema> = { ...props };
        const defaultedKeys = new Set<string>();
        for (const k of defaults.optionalKeys) {
          if (nextProps[k]) {
            const prop = nextProps[k];
            nextProps[k] =
              k in defaults.values
                ? { ...prop, default: defaults.values[k] }
                : { ...prop, description: `${prop.description ? `${prop.description.replace(/\.?$/, '.')} ` : ''}Leave out to keep the value already in the form.` };
            defaultedKeys.add(k);
          }
        }
        if (defaultedKeys.size) {
          const prevReq = (schema as { required?: string[] }).required ?? [];
          const nextReq = prevReq.filter((r) => !defaultedKeys.has(r));
          const { required: _drop, ...rest } = schema as JsonSchema & { required?: string[] };
          schema = { ...rest, properties: nextProps, ...(nextReq.length ? { required: nextReq } : {}) };
        }
      }

      if (schema.type === 'object' && (schema as { additionalProperties?: unknown }).additionalProperties === undefined) {
        schema = { ...schema, additionalProperties: false };
      }

      return {
        file: raw.file,
        component: raw.component,
        componentNode: raw.componentNode,
        library: raw.library,
        ...(raw.formikElement ? { formikElement: raw.formikElement } : {}),
        schema,
        ...(schemaName ? { schemaName } : {}),
        schemaSource,
        fields: raw.fields.length ? raw.fields : Object.keys(props ?? {}),
        handleSubmit: raw.handleSubmit,
        ...(raw.submitHandler ? { submitHandler: raw.submitHandler } : {}),
        warnings,
        loc: raw.loc,
        ...(raw.usage && raw.wrapper ? { usage: raw.usage, wrapper: raw.wrapper } : {}),
      };
    }),
  );
}
