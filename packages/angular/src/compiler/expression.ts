import * as ng from '@angular/compiler';
import { eventProp, localName } from '@front-door/adapter-kit/compiler';

/** What the names in a template refer to. */
export interface TemplateScope {
  /** Members read by calling them: signals, inputs, computed values. */
  signals: ReadonlySet<string>;
  /** Members whose writes should look like React setters. */
  state: Set<string>;
  outputs: ReadonlySet<string>;
  /** Name of the setter for a state member. */
  setter(state: string): string;
}

const list = (args: readonly ng.AST[], scope: TemplateScope) => args.map((a) => toJs(a, scope)).join(', ');
// Not a type guard: these classes have the same shape as `AST`, so narrowing would leave `never`.
const isImplicit = (a: ng.AST): boolean => a instanceof ng.ImplicitReceiver || a instanceof ng.ThisReceiver;
/** `open` in `open()` or `this.open`: the member's name. */
const memberName = (a: ng.AST): string | undefined => (a instanceof ng.PropertyRead && isImplicit(a.receiver) ? a.name : undefined);
const rootMember = (a: ng.AST): string | undefined => {
  let n = a;
  while (n instanceof ng.PropertyRead || n instanceof ng.KeyedRead) {
    const name = memberName(n);
    if (name) return name;
    n = n.receiver;
  }
  return undefined;
};

/**
 * Print an Angular template expression as JavaScript. Signals are read by name (`items()` → `items`),
 * writes become setter calls (`open.set(true)` → `setOpen(true)`), outputs become callback props.
 */
export function toJs(ast: ng.AST | null | undefined, scope: TemplateScope): string {
  const js = (a: ng.AST) => toJs(a, scope);
  if (!ast || ast instanceof ng.EmptyExpr) return 'undefined';
  if (ast instanceof ng.ASTWithSource) return js(ast.ast);
  if (isImplicit(ast)) return 'this';
  if (ast instanceof ng.Interpolation) {
    if (ast.strings.length === 2 && !ast.strings[0]!.trim() && !ast.strings[1]!.trim()) return js(ast.expressions[0]!);
    const esc = (s: string) => s.replace(/[`\\]|\$\{/g, '\\$&');
    return `\`${ast.strings.map((s, i) => esc(s) + (i < ast.expressions.length ? `\${${js(ast.expressions[i]!)}}` : '')).join('')}\``;
  }
  if (ast instanceof ng.LiteralPrimitive) return ast.value === undefined ? 'undefined' : JSON.stringify(ast.value);
  if (ast instanceof ng.LiteralArray) return `[${list(ast.expressions, scope)}]`;
  if (ast instanceof ng.LiteralMap) return `({ ${ast.keys.map((k, i) => ('key' in k ? `${JSON.stringify(k.key)}: ${js(ast.values[i]!)}` : `...${js(ast.values[i]!)}`)).join(', ')} })`;
  if (ast instanceof ng.PropertyRead) return isImplicit(ast.receiver) ? localName(ast.name) : `${js(ast.receiver)}.${ast.name}`;
  if (ast instanceof ng.SafePropertyRead) return `${js(ast.receiver)}?.${ast.name}`;
  if (ast instanceof ng.KeyedRead) return `${js(ast.receiver)}[${js(ast.key)}]`;
  if (ast instanceof ng.SafeKeyedRead) return `${js(ast.receiver)}?.[${js(ast.key)}]`;
  if (ast instanceof ng.NonNullAssert) return js(ast.expression);
  if (ast instanceof ng.ParenthesizedExpression) return `(${js(ast.expression)})`;
  if (ast instanceof ng.PrefixNot) return `!${js(ast.expression)}`;
  if (ast instanceof ng.TypeofExpression) return `typeof ${js(ast.expression)}`;
  if (ast instanceof ng.Conditional) return `(${js(ast.condition)} ? ${js(ast.trueExp)} : ${js(ast.falseExp)})`;
  // A pipe only formats its input, so the input is what matters here.
  if (ast instanceof ng.BindingPipe) return js(ast.exp);
  if (ast instanceof ng.Unary) return `${ast.operator}${js(ast.expr)}`;
  if (ast instanceof ng.Binary) {
    const member = ng.Binary.isAssignmentOperation(ast.operation) ? rootMember(ast.left) : undefined;
    if (member) {
      scope.state.add(member);
      return `${scope.setter(member)}(${ast.operation === '=' ? '' : `${js(ast.left)} ${ast.operation.slice(0, -1)} `}${js(ast.right)})`;
    }
    const parts = ast.operation === '+' ? concatenation(ast, scope) : undefined;
    return parts ?? `(${js(ast.left)} ${ast.operation} ${js(ast.right)})`;
  }
  if (ast instanceof ng.Call || ast instanceof ng.SafeCall) {
    const callee = ast.receiver;
    if (callee instanceof ng.PropertyRead) {
      const name = memberName(callee);
      if (name && ast.args.length === 0 && scope.signals.has(name)) return localName(name);
      const owner = memberName(callee.receiver);
      if (owner && (callee.name === 'set' || callee.name === 'update') && scope.signals.has(owner)) {
        scope.state.add(owner);
        return `${scope.setter(owner)}(${list(ast.args, scope)})`;
      }
      if (owner && callee.name === 'emit' && scope.outputs.has(owner)) return `${eventProp(owner)}(${list(ast.args, scope)})`;
    }
    return `${js(callee)}${ast instanceof ng.SafeCall ? '?.' : ''}(${list(ast.args, scope)})`;
  }
  if (ast instanceof ng.TemplateLiteral) return `\`${ast.elements.map((e, i) => e.text.replace(/[`\\]|\$\{/g, '\\$&') + (i < ast.expressions.length ? `\${${js(ast.expressions[i]!)}}` : '')).join('')}\``;
  if (ast instanceof ng.Chain) return ast.expressions.map(js).join('; ');
  return 'undefined';
}

/** `'Remove ' + name` → a template literal, so its fixed part can name the tool. */
function concatenation(ast: ng.Binary, scope: TemplateScope): string | undefined {
  const parts: ng.AST[] = [];
  const collect = (n: ng.AST): void => {
    if (n instanceof ng.Binary && n.operation === '+') {
      collect(n.left);
      collect(n.right);
    } else parts.push(n);
  };
  collect(ast);
  if (!parts.some((p) => p instanceof ng.LiteralPrimitive && typeof p.value === 'string')) return undefined;
  return `\`${parts.map((p) => (p instanceof ng.LiteralPrimitive ? String(p.value).replace(/[`\\]|\$\{/g, '\\$&') : `\${${toJs(p, scope)}}`)).join('')}\``;
}

/** An event handler as an arrow function. */
export function handlerJs(ast: ng.AST, scope: TemplateScope): string {
  const inner = ast instanceof ng.ASTWithSource ? ast.ast : ast;
  const body = toJs(inner, scope);
  return inner instanceof ng.Chain && inner.expressions.length > 1 ? `($event) => { ${body} }` : `($event) => (${body})`;
}
