import type * as t from '@babel/types';
import { walk } from './rewrite';
import { objectEntries } from './routes';

export const calleeName = (n: t.Node | null | undefined): string | undefined => (n?.type === 'CallExpression' && n.callee.type === 'Identifier' ? n.callee.name : undefined);
export const isFunction = (n: t.Node | null | undefined): n is t.ArrowFunctionExpression | t.FunctionExpression | t.ObjectMethod => n?.type === 'ArrowFunctionExpression' || n?.type === 'FunctionExpression' || n?.type === 'ObjectMethod';

/** What a getter returns, if its body is only that. */
export function returned(fn: t.Node | undefined): t.Node | undefined {
  if (!isFunction(fn)) return undefined;
  if (fn.body.type !== 'BlockStatement') return fn.body;
  const [only] = fn.body.body;
  return fn.body.body.length === 1 && only?.type === 'ReturnStatement' ? (only.argument ?? undefined) : undefined;
}

/** The names a declaration introduces. */
export const patternNames = (id: t.Node): string[] => {
  if (id.type === 'Identifier') return [id.name];
  if (id.type === 'ArrayPattern') return id.elements.flatMap((e) => (e ? patternNames(e) : []));
  if (id.type === 'ObjectPattern') return id.properties.flatMap((p) => patternNames(p.type === 'RestElement' ? p.argument : p.value));
  if (id.type === 'AssignmentPattern') return patternNames(id.left);
  return id.type === 'RestElement' ? patternNames(id.argument) : [];
};

/** Prop names from a list (`['a']`), an object (`{ a: String }`) or a type. */
export function declaredProps(n: t.Node | undefined, types: ReadonlyMap<string, t.Node>): string[] {
  if (!n) return [];
  if (n.type === 'ArrayExpression') return n.elements.flatMap((e) => (e?.type === 'StringLiteral' ? [e.value] : []));
  if (n.type === 'ObjectExpression') return [...objectEntries(n).keys()];
  if (n.type === 'TSTypeLiteral' || n.type === 'TSInterfaceBody') {
    const members = n.type === 'TSTypeLiteral' ? n.members : n.body;
    return members.flatMap((m) => ((m.type === 'TSPropertySignature' || m.type === 'TSMethodSignature') && m.key.type === 'Identifier' ? [m.key.name] : []));
  }
  if (n.type === 'TSIntersectionType') return n.types.flatMap((x) => declaredProps(x, types));
  if (n.type === 'TSTypeReference' && n.typeName.type === 'Identifier') return declaredProps(types.get(n.typeName.name), types);
  return [];
}

/** Whether a declaration has the same value in every instance of the component, so that it can move to module level. */
export function isConstant(node: t.Node, isLocal: (name: string) => boolean, setupCall: RegExp): boolean {
  let constant = true;
  walk(node, (x, parent, key) => {
    if (x.type === 'AwaitExpression' || (x.type === 'CallExpression' && setupCall.test(calleeName(x) ?? ''))) constant = false;
    if (x.type !== 'Identifier' || (parent?.type === 'MemberExpression' && key === 'property' && !parent.computed) || (parent?.type === 'ObjectProperty' && key === 'key') || (parent?.type === 'VariableDeclarator' && key === 'id')) return;
    if (isLocal(x.name)) constant = false;
  });
  return constant;
}
