import type { NodePath } from '@babel/traverse';
import type * as t from '@babel/types';
import type { JsonSchema, ObjectJsonSchema } from '@front-door/core';
import { literal } from '../ast/literal';
import { unwrapExpression, type Project } from '../ast/project';

export interface PlainForwarder {
  tag: string;
  type?: string;
}

const SKIP_INPUT_TYPES = new Set(['submit', 'button', 'reset', 'hidden', 'file', 'image']);

function tagName(el: t.JSXElement): string | undefined {
  const n = el.openingElement.name;
  return n.type === 'JSXIdentifier' ? n.name : undefined;
}

function attrs(el: t.JSXElement): Map<string, t.JSXAttribute> {
  const m = new Map<string, t.JSXAttribute>();
  for (const a of el.openingElement.attributes) {
    if (a.type === 'JSXAttribute' && a.name.type === 'JSXIdentifier') m.set(a.name.name, a);
  }
  return m;
}

function attrValue(a: t.JSXAttribute | undefined): string | true | undefined {
  if (!a) return undefined;
  if (!a.value) return true;
  if (a.value.type === 'StringLiteral') return a.value.value;
  if (a.value.type === 'JSXExpressionContainer' && a.value.expression.type !== 'JSXEmptyExpression') {
    const e = unwrapExpression(a.value.expression);
    if (e.type === 'StringLiteral') return e.value;
    if (e.type === 'BooleanLiteral') return e.value ? true : undefined;
  }
  return undefined;
}

const stringAttr = (a: t.JSXAttribute | undefined): string | undefined => {
  const v = attrValue(a);
  return typeof v === 'string' ? v : undefined;
};

function numberAttr(a: t.JSXAttribute | undefined): number | undefined {
  if (!a?.value) return undefined;
  if (a.value.type === 'StringLiteral') {
    const n = Number(a.value.value);
    return a.value.value.trim() && Number.isFinite(n) ? n : undefined;
  }
  if (a.value.type === 'JSXExpressionContainer' && a.value.expression.type !== 'JSXEmptyExpression') {
    const e = unwrapExpression(a.value.expression);
    if (e.type === 'NumericLiteral') return e.value;
    if (e.type === 'UnaryExpression' && e.operator === '-' && e.argument.type === 'NumericLiteral') return -e.argument.value;
  }
  return undefined;
}

function jsxStaticText(children: t.JSXElement['children'], skip?: t.Node): string {
  const parts: string[] = [];
  for (const c of children) {
    if (c === skip) continue;
    if (c.type === 'JSXText') parts.push(c.value);
    else if (c.type === 'JSXExpressionContainer' && c.expression.type !== 'JSXEmptyExpression') {
      const e = unwrapExpression(c.expression);
      if (e.type === 'StringLiteral') parts.push(e.value);
    } else if (c.type === 'JSXElement' || c.type === 'JSXFragment') {
      parts.push(jsxStaticText(c.children, skip));
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** Convert "Full name" or "Address line 2 (optional)" to camelCase key ("fullName", "addressLine2"). */
export function toCamelFieldKey(raw: string): string {
  const cleaned = raw
    .replace(/\(\s*optional\s*\)/gi, ' ')
    .replace(/\boptional\b$/i, ' ')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const words = cleaned.split(/\s+/);
  return words
    .map((w, i) => (i === 0 ? w.toLowerCase() : w[0]!.toUpperCase() + w.slice(1).toLowerCase()))
    .join('');
}

function selectOptionsFromChildren(el: t.JSXElement): string[] {
  const out: string[] = [];
  for (const c of el.children) {
    if (c.type === 'JSXText' && !c.value.trim()) continue;
    if (c.type !== 'JSXElement' || tagName(c) !== 'option') return [];
    const a = attrs(c);
    if (attrValue(a.get('disabled')) === true) continue;
    const v = stringAttr(a.get('value')) ?? jsxStaticText(c.children);
    if (v) out.push(v);
  }
  return out;
}

function selectOptionsFromProp(project: Project, file: string, el: t.JSXElement): string[] {
  const optAttr = attrs(el).get('options');
  if (!optAttr || optAttr.value?.type !== 'JSXExpressionContainer' || optAttr.value.expression.type === 'JSXEmptyExpression') return [];
  const expr = unwrapExpression(optAttr.value.expression);
  const val = literal(project, file, expr);
  if (Array.isArray(val)) {
    const out: string[] = [];
    for (const item of val) {
      if (typeof item === 'string' && item) out.push(item);
      else if (item && typeof item === 'object' && !Array.isArray(item) && typeof item.value === 'string' && item.value) out.push(item.value);
      else return [];
    }
    return out;
  }
  // Support `['Israel', 'France'].map((c) => ({ value: c, label: c }))`
  let sourceNode: t.Node = expr;
  if (sourceNode.type === 'Identifier') {
    const sym = project.resolveBinding(file, sourceNode.name);
    if (sym?.node && sym.external === undefined) sourceNode = unwrapExpression(sym.node);
  }
  if (
    sourceNode.type === 'CallExpression' &&
    sourceNode.callee.type === 'MemberExpression' &&
    sourceNode.callee.property.type === 'Identifier' &&
    sourceNode.callee.property.name === 'map'
  ) {
    const baseArr = literal(project, file, sourceNode.callee.object);
    if (Array.isArray(baseArr) && baseArr.every((x) => typeof x === 'string')) {
      return baseArr as string[];
    }
  }
  return [];
}

function findControlLabel(el: t.JSXElement, ancestors: t.JSXElement[], formEl: t.JSXElement, kit: boolean): string | undefined {
  const a = attrs(el);
  for (const k of kit ? ['label', 'aria-label', 'title'] : ['aria-label', 'title']) {
    const v = stringAttr(a.get(k));
    if (v && /[A-Za-z0-9]/.test(v)) return v.trim();
  }
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const anc = ancestors[i]!;
    if (tagName(anc) === 'label') {
      const t = jsxStaticText(anc.children, el);
      if (/[A-Za-z0-9]/.test(t)) return t;
    }
  }
  const id = stringAttr(a.get('id'));
  if (id) {
    let found: string | undefined;
    const visit = (children: t.JSXElement['children']) => {
      for (const c of children) {
        if (found) return;
        if (c.type === 'JSXElement') {
          if (tagName(c) === 'label' && stringAttr(attrs(c).get('htmlFor')) === id) {
            const t = jsxStaticText(c.children);
            if (/[A-Za-z0-9]/.test(t)) found = t;
          } else {
            visit(c.children);
          }
        } else if (c.type === 'JSXFragment') {
          visit(c.children);
        }
      }
    };
    visit(formEl.children);
    if (found) return found;
  }
  const ph = stringAttr(a.get('placeholder'));
  if (ph && /[A-Za-z0-9]/.test(ph)) return ph.trim();
  return undefined;
}

/**
 * Build a typed ObjectJsonSchema from the controls inside a plain `<form onSubmit>`
 * (no React Hook Form required), including component-kit forwarders (`<TextField>`, `<SelectField>`).
 */
export function extractPlainFormSchema(
  project: Project,
  file: string,
  formPath: NodePath<t.JSXElement>,
  kitOf: (tag: string) => PlainForwarder | undefined,
): ObjectJsonSchema {
  const formEl = formPath.node;
  const formRole = stringAttr(attrs(formEl).get('role'));
  const isSearchForm = formRole === 'search';

  const properties: Record<string, JsonSchema> = {};
  const required = new Set<string>();
  const radioValues = new Map<string, string[]>();
  const radioDynamic = new Set<string>();
  let controlCount = 0;
  let searchKey: string | undefined;

  const visitNodes = (nodes: t.Node[], ancestors: t.JSXElement[]): void => {
    for (const node of nodes) {
      if (node.type === 'JSXElement') {
        const a = attrs(node);
        if (a.has('data-frontdoor-ignore')) continue;
        const written = tagName(node);
        if (!written) continue;
        if (written === 'form' && node !== formEl) continue;

        let tag = written;
        let kit: PlainForwarder | undefined;
        if (/^[A-Z]/.test(written)) {
          kit = kitOf(written);
          if (kit) {
            tag = kit.tag;
          } else if (written === 'Field') {
            const sym = project.resolveBinding(file, written);
            if (sym?.external === 'formik') {
              const asAttr = stringAttr(a.get('as')) ?? stringAttr(a.get('component'));
              tag = asAttr === 'select' || asAttr === 'textarea' ? asAttr : 'input';
            }
          }
        }

        if (tag === 'input' || tag === 'select' || tag === 'textarea') {
          const type = (stringAttr(a.get('type')) ?? kit?.type ?? (tag === 'input' ? 'text' : undefined))?.toLowerCase();
          if (tag === 'input' && type && SKIP_INPUT_TYPES.has(type)) continue;

          const explicitName = stringAttr(a.get('name'));
          const explicitId = stringAttr(a.get('id'));
          const label = findControlLabel(node, ancestors, formEl, !!kit);
          const optionalByLabel = !!(label && /\boptional\b/i.test(label));
          const key =
            explicitName ||
            explicitId ||
            (label ? toCamelFieldKey(label) : '') ||
            (isSearchForm || type === 'search' ? 'query' : '');

          if (key) {
            controlCount++;
            if (isSearchForm || type === 'search') searchKey ??= key;

            if (tag === 'input' && type === 'radio') {
              const v = stringAttr(a.get('value'));
              const list = radioValues.get(key) ?? [];
              if (v !== undefined) {
                if (!list.includes(v)) list.push(v);
                radioValues.set(key, list);
              } else {
                radioDynamic.add(key);
              }
              if (!properties[key]) {
                properties[key] = { type: 'string', ...(label && !explicitName ? { description: label } : {}) };
              }
              if (attrValue(a.get('required')) === true) required.add(key);
              continue;
            }

            let fieldSchema: JsonSchema;
            if (tag === 'input' && type === 'checkbox') {
              fieldSchema = { type: 'boolean' };
            } else if (tag === 'select') {
              const opts = kit ? selectOptionsFromProp(project, file, node) : selectOptionsFromChildren(node);
              fieldSchema = { type: 'string', ...(opts.length ? { enum: opts } : {}) };
            } else if (tag === 'input' && (type === 'number' || type === 'range')) {
              const min = numberAttr(a.get('min'));
              const max = numberAttr(a.get('max'));
              const step = stringAttr(a.get('step'));
              fieldSchema = {
                type: step === '1' ? 'integer' : 'number',
                ...(min !== undefined ? { minimum: min } : {}),
                ...(max !== undefined ? { maximum: max } : {}),
              };
            } else {
              const format = type === 'email' ? 'email' : type === 'date' ? 'date' : type === 'url' ? 'uri' : undefined;
              const minLength = numberAttr(a.get('minLength'));
              const maxLength = numberAttr(a.get('maxLength'));
              const pattern = stringAttr(a.get('pattern'));
              fieldSchema = {
                type: 'string',
                ...(format ? { format } : {}),
                ...(minLength !== undefined ? { minLength } : {}),
                ...(maxLength !== undefined ? { maxLength } : {}),
                ...(pattern ? { pattern } : {}),
              };
            }

            if (label) fieldSchema.description = label;
            properties[key] = fieldSchema;
            if (!optionalByLabel && attrValue(a.get('required')) === true) required.add(key);
          }
          continue;
        }

        visitNodes(node.children as unknown as t.Node[], [...ancestors, node]);
      } else if (node.type === 'JSXFragment') {
        visitNodes(node.children as unknown as t.Node[], ancestors);
      } else if (node.type === 'JSXExpressionContainer' && node.expression.type !== 'JSXEmptyExpression') {
        const expr = unwrapExpression(node.expression);
        if (expr.type === 'LogicalExpression') visitNodes([expr.right], ancestors);
        else if (expr.type === 'ConditionalExpression') visitNodes([expr.consequent, expr.alternate], ancestors);
        else if (expr.type === 'JSXElement' || expr.type === 'JSXFragment') visitNodes([expr], ancestors);
        else if (expr.type === 'CallExpression' && expr.callee.type === 'MemberExpression' && expr.callee.property.type === 'Identifier' && expr.callee.property.name === 'map') {
          const cb = expr.arguments[0];
          if (cb && (cb.type === 'ArrowFunctionExpression' || cb.type === 'FunctionExpression')) {
            if (cb.body.type === 'BlockStatement') {
              const ret = cb.body.body.find((s): s is t.ReturnStatement => s.type === 'ReturnStatement');
              if (ret?.argument) visitNodes([ret.argument], ancestors);
            } else {
              visitNodes([cb.body], ancestors);
            }
          }
        }
      }
    }
  };

  visitNodes(formEl.children as unknown as t.Node[], [formEl]);

  for (const [key, vals] of radioValues) {
    if (!radioDynamic.has(key) && vals.length > 0 && properties[key]) {
      properties[key] = { ...properties[key], enum: vals };
    }
  }

  // A search form with a single search input requires that query input to do anything useful.
  if (isSearchForm && controlCount === 1 && searchKey) {
    required.add(searchKey);
  }

  return {
    type: 'object',
    properties,
    ...(required.size ? { required: [...required] } : {}),
    additionalProperties: false,
  };
}
