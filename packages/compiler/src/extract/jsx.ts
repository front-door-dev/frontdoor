import type * as t from '@babel/types';
import { unwrapExpression } from '../ast/project';
import { jsxTagName } from './ui-kits';

export function attrs(el: t.JSXElement): Map<string, t.JSXAttribute> {
  const m = new Map<string, t.JSXAttribute>();
  for (const a of el.openingElement.attributes) if (a.type === 'JSXAttribute' && a.name.type === 'JSXIdentifier') m.set(a.name.name, a);
  return m;
}

/** Static string value of an attribute, `true` for a bare attribute, undefined when dynamic. */
export function attrValue(a: t.JSXAttribute | undefined): string | true | undefined {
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

export const stringAttr = (a: t.JSXAttribute | undefined): string | undefined => {
  const v = attrValue(a);
  return typeof v === 'string' ? v : undefined;
};

export function numberAttr(a: t.JSXAttribute | undefined): number | undefined {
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

/** Local prop names of a component (`function C({ label, size: s })` → label→label, s→size). */
export function propNames(fn: t.Node): Map<string, string> {
  const out = new Map<string, string>();
  const p = (fn as t.Function).params?.[0];
  if (p?.type !== 'ObjectPattern') return out;
  for (const prop of p.properties) {
    if (prop.type !== 'ObjectProperty' || prop.key.type !== 'Identifier') continue;
    const v = prop.value.type === 'AssignmentPattern' ? prop.value.left : prop.value;
    if (v.type === 'Identifier') out.set(v.name, prop.key.name);
  }
  return out;
}

export function handlerExpr(a: t.JSXAttribute | undefined): t.Node | undefined {
  return a?.value?.type === 'JSXExpressionContainer' && a.value.expression.type !== 'JSXEmptyExpression' ? a.value.expression : undefined;
}

/** `Button`, or `Dialog.Trigger` for a part of a namespace. */
export const tagName = jsxTagName;

/** Public name of the component prop an expression reads: `trigger` (destructured) or `props.trigger`. */
export function publicProp(fn: t.Node, node: t.Node | undefined): string | undefined {
  const e = node && unwrapExpression(node);
  if (e?.type === 'Identifier') return propNames(fn).get(e.name);
  const first = (fn as t.Function).params?.[0];
  if (e?.type === 'MemberExpression' && !e.computed && e.object.type === 'Identifier' && first?.type === 'Identifier' && e.object.name === first.name && e.property.type === 'Identifier') return e.property.name;
  return undefined;
}
