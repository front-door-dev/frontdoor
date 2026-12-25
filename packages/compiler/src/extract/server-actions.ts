import type { NodePath } from '@babel/traverse';
import type * as t from '@babel/types';
import type { JsonSchema, JsonValue, ObjectJsonSchema } from '@front-door/core';
import { literal } from '../ast/literal';
import { unwrapExpression, type Project } from '../ast/project';
import { compileSchemaNode, findParsedSchema } from './schema-compiler';
import { extractPlainFormSchema, toCamelFieldKey, type PlainForwarder } from './plain-form';

export interface ResolvedServerAction {
  actionName?: string;
  schema: ObjectJsonSchema;
  warnings: string[];
}

const ACTION_STATE_HOOKS = new Set(['useActionState', 'useFormState']);

function isHookCall(node: t.Node | null | undefined, names: Set<string>): node is t.CallExpression {
  if (!node) return false;
  const n = unwrapExpression(node);
  if (n.type !== 'CallExpression') return false;
  const c = n.callee;
  if (c.type === 'Identifier') return names.has(c.name);
  if (c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier') return names.has(c.property.name);
  return false;
}

function unwrapBindCall(node: t.Node): t.Node {
  const n = unwrapExpression(node);
  if (
    n.type === 'CallExpression' &&
    n.callee.type === 'MemberExpression' &&
    !n.callee.computed &&
    n.callee.property.type === 'Identifier' &&
    n.callee.property.name === 'bind'
  ) {
    return unwrapExpression(n.callee.object);
  }
  return n;
}

function isLikelyEmptyExpr(node: t.Node): boolean {
  const n = unwrapExpression(node);
  if (n.type === 'NullLiteral') return true;
  if (n.type === 'Identifier' && n.name === 'undefined') return true;
  if (n.type === 'StringLiteral' && n.value === '') return true;
  if (n.type === 'BooleanLiteral' && !n.value) return true;
  if (n.type === 'ArrayExpression' && n.elements.length === 0) return true;
  if (n.type === 'LogicalExpression' && (n.operator === '??' || n.operator === '||')) return isLikelyEmptyExpr(n.right);
  if (n.type === 'ConditionalExpression') return isLikelyEmptyExpr(n.consequent) || isLikelyEmptyExpr(n.alternate);
  return false;
}

/** Collect inputs inside a `<form>` that have non-empty `defaultValue` or `defaultChecked` prefill props. */
function collectFormPrefills(
  project: Project,
  file: string,
  formEl: t.JSXElement,
  kitOf: (tag: string) => PlainForwarder | undefined,
): { values: Record<string, JsonValue>; optionalKeys: Set<string> } {
  const values: Record<string, JsonValue> = {};
  const optionalKeys = new Set<string>();

  const attrMap = (el: t.JSXElement) => {
    const m = new Map<string, t.JSXAttribute>();
    for (const a of el.openingElement.attributes) {
      if (a.type === 'JSXAttribute' && a.name.type === 'JSXIdentifier') m.set(a.name.name, a);
    }
    return m;
  };
  const strAttr = (a: t.JSXAttribute | undefined): string | undefined => {
    if (!a?.value) return undefined;
    if (a.value.type === 'StringLiteral') return a.value.value;
    if (a.value.type === 'JSXExpressionContainer' && a.value.expression.type !== 'JSXEmptyExpression') {
      const e = unwrapExpression(a.value.expression);
      if (e.type === 'StringLiteral') return e.value;
    }
    return undefined;
  };

  const visit = (nodes: t.Node[]): void => {
    for (const node of nodes) {
      if (node.type === 'JSXElement') {
        const nameNode = node.openingElement.name;
        const written = nameNode.type === 'JSXIdentifier' ? nameNode.name : undefined;
        if (!written) continue;
        if (written === 'form' && node !== formEl) continue;
        const a = attrMap(node);
        if (a.has('data-frontdoor-ignore')) continue;

        const kit = /^[A-Z]/.test(written) ? kitOf(written) : undefined;
        const tag = kit ? kit.tag : written;
        if (tag === 'input' || tag === 'select' || tag === 'textarea') {
          const type = (strAttr(a.get('type')) ?? kit?.type ?? 'text').toLowerCase();
          if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset') continue;
          const label = strAttr(a.get('label')) ?? strAttr(a.get('aria-label'));
          const key = strAttr(a.get('name')) || strAttr(a.get('id')) || (label ? toCamelFieldKey(label) : '');
          if (key) {
            const defAttr = type === 'checkbox' ? (a.get('defaultChecked') ?? a.get('checked')) : a.get('defaultValue');
            if (defAttr) {
              if (!defAttr.value && type === 'checkbox') {
                values[key] = true;
                optionalKeys.add(key);
              } else if (defAttr.value?.type === 'StringLiteral') {
                if (defAttr.value.value !== '') {
                  values[key] = defAttr.value.value;
                  optionalKeys.add(key);
                }
              } else if (defAttr.value?.type === 'JSXExpressionContainer' && defAttr.value.expression.type !== 'JSXEmptyExpression') {
                const expr = unwrapExpression(defAttr.value.expression);
                const lit = literal(project, file, expr);
                if (lit !== undefined && lit !== null && lit !== '') {
                  values[key] = lit;
                  optionalKeys.add(key);
                } else if (lit === undefined && !isLikelyEmptyExpr(expr)) {
                  optionalKeys.add(key);
                }
              }
            }
          }
          continue;
        }
        visit(node.children as unknown as t.Node[]);
      } else if (node.type === 'JSXFragment') {
        visit(node.children as unknown as t.Node[]);
      } else if (node.type === 'JSXExpressionContainer' && node.expression.type !== 'JSXEmptyExpression') {
        const expr = unwrapExpression(node.expression);
        if (expr.type === 'LogicalExpression') visit([expr.right]);
        else if (expr.type === 'ConditionalExpression') visit([expr.consequent, expr.alternate]);
        else if (expr.type === 'JSXElement' || expr.type === 'JSXFragment') visit([expr]);
      }
    }
  };

  visit(formEl.children as unknown as t.Node[]);
  return { values, optionalKeys };
}

function resolveActionTarget(
  project: Project,
  file: string,
  actionExpr: t.Node,
  scopePath: NodePath,
): { targetFile: string; fnNode?: t.Node; actionName?: string } {
  let expr = unwrapBindCall(actionExpr);

  // Follow local `useActionState(serverFn, init)` / `useFormState(serverFn, init)` and `.bind(...)` bindings.
  for (let step = 0; step < 4; step++) {
    if (expr.type !== 'Identifier') break;
    const binding = scopePath.scope.getBinding(expr.name);
    if (!binding) break;
    if (binding.path.isVariableDeclarator()) {
      const id = binding.path.node.id;
      const init = binding.path.node.init;
      if (id.type === 'ArrayPattern' && id.elements[1]?.type === 'Identifier' && id.elements[1].name === expr.name && isHookCall(init, ACTION_STATE_HOOKS)) {
        const arg0 = (unwrapExpression(init!) as t.CallExpression).arguments[0];
        if (arg0 && arg0.type !== 'SpreadElement') {
          expr = unwrapBindCall(arg0);
          continue;
        }
      }
      if (id.type === 'Identifier' && init) {
        const unwrappedInit = unwrapExpression(init);
        if (
          unwrappedInit.type === 'CallExpression' &&
          unwrappedInit.callee.type === 'MemberExpression' &&
          !unwrappedInit.callee.computed &&
          unwrappedInit.callee.property.type === 'Identifier' &&
          unwrappedInit.callee.property.name === 'bind'
        ) {
          expr = unwrapBindCall(unwrappedInit);
          continue;
        }
        if (unwrappedInit.type === 'ArrowFunctionExpression' || unwrappedInit.type === 'FunctionExpression') {
          return { targetFile: file, fnNode: unwrappedInit, actionName: id.name };
        }
      }
    } else if (binding.path.isFunctionDeclaration()) {
      return { targetFile: file, fnNode: binding.path.node, actionName: binding.path.node.id?.name };
    }
    break;
  }

  if (expr.type === 'ArrowFunctionExpression' || expr.type === 'FunctionExpression') {
    return { targetFile: file, fnNode: expr };
  }

  if (expr.type === 'Identifier') {
    const sym = project.resolveBinding(file, expr.name);
    if (sym && sym.external === undefined && sym.node) {
      return { targetFile: sym.file, fnNode: sym.node, actionName: sym.name === 'default' ? expr.name : sym.name };
    }
    return { targetFile: file, actionName: expr.name };
  }

  if (expr.type === 'MemberExpression' && !expr.computed && expr.property.type === 'Identifier') {
    return { targetFile: file, actionName: expr.property.name };
  }

  return { targetFile: file };
}

function cleanActionName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const stripped = raw.replace(/^(on|handle)(?=[A-Z])/, '').replace(/Action$/, '');
  return stripped.length > 0 ? stripped : raw;
}

/**
 * Resolve a `<form action={serverFn}>` or `useActionState(serverFn, initial)` form,
 * extracting its input JSON Schema from the Server Action's Zod `.parse` / `.safeParse`
 * (when present) merged with the form's controls and prefilled defaults.
 */
export async function extractServerActionForm(
  project: Project,
  file: string,
  actionExpr: t.Node,
  formPath: NodePath<t.JSXElement>,
  kitOf: (tag: string) => PlainForwarder | undefined,
): Promise<ResolvedServerAction> {
  const warnings: string[] = [];
  const plainSchema = extractPlainFormSchema(project, file, formPath, kitOf);
  const prefills = collectFormPrefills(project, file, formPath.node, kitOf);
  const { targetFile, fnNode, actionName } = resolveActionTarget(project, file, actionExpr, formPath);

  let parsedObjectSchema: ObjectJsonSchema | undefined;
  if (fnNode) {
    const schemaExpr = findParsedSchema(project, targetFile, fnNode);
    if (schemaExpr) {
      const res = await compileSchemaNode(project, targetFile, schemaExpr);
      warnings.push(...res.warnings);
      const compiled = res.schema;
      if (compiled && compiled.type === 'object' && compiled.properties && Object.keys(compiled.properties).length > 0) {
        parsedObjectSchema = {
          ...(compiled as ObjectJsonSchema),
          type: 'object',
          additionalProperties: false,
        };
      }
    }
  }

  let baseSchema: ObjectJsonSchema = parsedObjectSchema ?? plainSchema;
  if (parsedObjectSchema && plainSchema.properties) {
    const mergedProps: Record<string, JsonSchema> = { ...(parsedObjectSchema.properties ?? {}) };
    for (const [k, plainProp] of Object.entries(plainSchema.properties)) {
      if (mergedProps[k] && plainProp && typeof plainProp === 'object' && plainProp.description && !mergedProps[k]!.description) {
        mergedProps[k] = { ...mergedProps[k]!, description: plainProp.description };
      }
    }
    baseSchema = { ...parsedObjectSchema, properties: mergedProps };
  }

  if (prefills.optionalKeys.size > 0 && baseSchema.properties) {
    const nextProps: Record<string, JsonSchema> = { ...baseSchema.properties };
    const defaulted = new Set<string>();
    for (const k of prefills.optionalKeys) {
      if (nextProps[k]) {
        if (k in prefills.values) nextProps[k] = { ...nextProps[k]!, default: prefills.values[k] };
        defaulted.add(k);
      }
    }
    if (defaulted.size > 0) {
      const nextReq = (baseSchema.required ?? []).filter((r) => !defaulted.has(r));
      const { required: _drop, ...rest } = baseSchema;
      baseSchema = { ...rest, properties: nextProps, ...(nextReq.length > 0 ? { required: nextReq } : {}) };
    }
  }

  return {
    ...(cleanActionName(actionName) ? { actionName: cleanActionName(actionName) } : {}),
    schema: baseSchema,
    warnings,
  };
}
