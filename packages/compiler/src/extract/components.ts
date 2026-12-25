import type { NodePath } from '@babel/traverse';
import type * as t from '@babel/types';
import { unwrapExpression, type Project } from '../ast/project';
import { traverse } from '../ast/traverse';
import { componentName, enclosingComponent } from './forms';
import { attrs, publicProp, stringAttr } from './jsx';

export const INTERACTIVE_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea', 'summary', 'option']);
/** Router link components that render an <a> and pass extra props (data-fd-id) through to it. */
export const ROUTER_LINKS = new Set(['Link', 'NavLink']);
const ROUTER_PACKAGES = /^(react-router(-dom)?|@tanstack\/react-router|@remix-run\/react)$/;
const NEXT_LINK_PACKAGE = 'next/link';

/** A component whose props (attributes included) reach one DOM element (`<button {...props}>`). */
export interface Forwarder {
  tag: string;
  type?: string;
  role?: string;
  /** Renders a router link of this kind. */
  link?: string;
  /** Opens or closes a pop-up by itself, without an onClick of its own. */
  trigger?: boolean;
  /** Pop-up content, which is usually rendered outside its parents in the DOM. */
  overlay?: boolean;
}

/** Headless UI libraries whose parts pass unknown props on to the element they render. */
const HEADLESS = /^(@radix-ui\/react-|radix-ui$|@base-ui\/react|@base-ui-components\/react|vaul$)/;
/** Parts that open on hover or right-click, or that pick a value: a click is not what they are for. */
const NOT_OPENERS = /tooltip|hover-?card|preview-?card|context-?menu|select|combobox|tabs|toggle|sub(menu)?trigger/i;

/** What a part of a headless UI library (`Dialog.Trigger`, `DropdownMenu.Item`) renders. */
function primitive(pkg: string, path: readonly string[]): Forwarder | undefined {
  if (!HEADLESS.test(pkg)) return undefined;
  const part = path[path.length - 1] ?? '';
  const name = `${pkg}/${path.join('/')}`;
  if (/Trigger$/.test(part)) return NOT_OPENERS.test(name) ? undefined : { tag: 'button', type: 'button', trigger: true };
  if (/(Content|Popup)$/.test(part)) return { tag: 'div', overlay: true };
  if (/Item$/.test(part) && /menu/i.test(name) && !/navigation-?menu/i.test(name)) return { tag: 'div', role: 'menuitem' };
  if (part === 'Button' && pkg.startsWith('@base-ui')) return { tag: 'button' };
  return undefined;
}

/** The package and exported name behind `X` or `Ns.X`, followed through local aliases. */
function externalName(project: Project, file: string, node: t.Node, depth = 0): { pkg: string; path: string[] } | undefined {
  if (depth > 4) return undefined;
  const n = unwrapExpression(node);
  if (n.type === 'Identifier' || n.type === 'JSXIdentifier') {
    const sym = project.resolveBinding(file, n.name);
    if (!sym) return undefined;
    if (sym.external !== undefined) return { pkg: sym.external, path: sym.imported === '*' ? [] : [sym.imported] };
    return sym.node !== n && (sym.node.type === 'Identifier' || sym.node.type === 'MemberExpression') ? externalName(project, sym.file, sym.node, depth + 1) : undefined;
  }
  if ((n.type === 'MemberExpression' && !n.computed) || n.type === 'JSXMemberExpression') {
    const base = externalName(project, file, n.object, depth + 1);
    const prop = n.property;
    return base && (prop.type === 'Identifier' || prop.type === 'JSXIdentifier') ? { pkg: base.pkg, path: [...base.path, prop.name] } : undefined;
  }
  return undefined;
}

/** Native tag a component picks for itself: `asChild ? Slot : 'button'`, `as ?? 'a'`. */
function nativeTag(node: t.Node | null | undefined): string | undefined {
  const n = node && unwrapExpression(node);
  if (n?.type === 'StringLiteral') return INTERACTIVE_TAGS.has(n.value) ? n.value : undefined;
  if (n?.type === 'ConditionalExpression') return nativeTag(n.alternate) ?? nativeTag(n.consequent);
  if (n?.type === 'LogicalExpression') return nativeTag(n.right);
  return undefined;
}

/** Native tag behind a component's own `Comp` variable or `as: Comp = 'button'` prop. */
function localTag(path: NodePath, name: string, fn: t.Node): string | undefined {
  const binding = path.scope.getBinding(name);
  if (!binding || binding.scope.path.isProgram()) return undefined;
  if (binding.path.isVariableDeclarator()) return nativeTag(binding.path.node.init);
  const params = (fn as t.Function).params?.[0];
  if (binding.kind !== 'param' || params?.type !== 'ObjectPattern') return undefined;
  for (const p of params.properties)
    if (p.type === 'ObjectProperty' && p.value.type === 'AssignmentPattern' && p.value.left.type === 'Identifier' && p.value.left.name === name) return nativeTag(p.value.right);
  return undefined;
}

export const elementName = (el: t.JSXElement): t.JSXOpeningElement['name'] => el.openingElement.name;

/** What the app's components render, as far as attributes and clicks are concerned. */
export class ComponentIndex {
  /** component key (`file#Name`) → the element its props reach */
  readonly forwarders = new Map<string, Forwarder>();
  /** component key → props rendered as the button that opens its pop-up */
  readonly triggerProps = new Map<string, Set<string>>();

  constructor(private readonly project: Project) {
    this.findAliases();
    this.findForwarders();
    this.findTriggerProps();
  }

  /** `file#Name` of the project component an element renders. */
  keyOf(file: string, el: t.JSXElement): string | undefined {
    const n = elementName(el);
    const sym = n.type === 'JSXIdentifier' && /^[A-Z]/.test(n.name) ? this.project.resolveBinding(file, n.name) : undefined;
    return sym?.file ? `${sym.file}#${sym.name}` : undefined;
  }

  /** The element that receives this element's attributes, when it is a component we can see through. */
  forwarder(file: string, name: t.JSXOpeningElement['name'] | string): Forwarder | undefined {
    const id = (n: string) => ({ type: 'JSXIdentifier', name: n }) as t.JSXIdentifier;
    const [ns, part] = typeof name === 'string' ? name.split('.') : [];
    const node: t.Node = typeof name !== 'string' ? name : part ? ({ type: 'JSXMemberExpression', object: id(ns!), property: id(part) } as t.JSXMemberExpression) : id(name);
    if (node.type === 'JSXIdentifier') {
      if (!/^[A-Z]/.test(node.name)) return undefined;
      const sym = this.project.resolveBinding(file, node.name);
      const known = sym?.file ? this.forwarders.get(`${sym.file}#${sym.name}`) : undefined;
      if (known) return known;
    }
    const ext = externalName(this.project, file, node);
    return ext && primitive(ext.pkg, ext.path);
  }

  routerLink(file: string, tag: string): string | undefined {
    const sym = this.project.resolveBinding(file, tag);
    if (!sym || sym.external === undefined) return undefined;
    if (ROUTER_PACKAGES.test(sym.external) && ROUTER_LINKS.has(sym.imported)) return sym.imported;
    if (sym.external === NEXT_LINK_PACKAGE && (sym.imported === 'default' || sym.imported === 'Link')) return 'Link';
    return undefined;
  }

  /**
   * Is this element the button that opens a pop-up: the child of a trigger (`<DialogTrigger asChild>`),
   * or passed to a component that puts it there (`<ConfirmDialog trigger={<Button/>}>`)?
   */
  isTriggerButton(file: string, path: NodePath): boolean {
    let p: NodePath | null = path.parentPath;
    while (p && (p.isJSXExpressionContainer() || p.isLogicalExpression() || p.isConditionalExpression())) p = p.parentPath;
    if (p?.isJSXAttribute()) {
      const owner = p.parentPath?.parentPath?.node;
      const key = owner?.type === 'JSXElement' ? this.keyOf(file, owner) : undefined;
      return !!key && p.node.name.type === 'JSXIdentifier' && !!this.triggerProps.get(key)?.has(p.node.name.name);
    }
    if (!p?.isJSXElement()) return false;
    if (attrs(p.node).has('asChild') && this.forwarder(file, elementName(p.node))?.trigger) return true;
    const key = this.keyOf(file, p.node);
    return !!key && !!this.triggerProps.get(key)?.has('children');
  }

  /** Is the element shown inside a pop-up, so not inside its parents (a list row) in the DOM? */
  inOverlay(file: string, path: NodePath, stopAt: t.Node): boolean {
    for (let p = path.parentPath; p && p.node !== stopAt; p = p.parentPath) {
      if (!p.isJSXElement()) continue;
      const key = this.keyOf(file, p.node);
      if (this.forwarder(file, elementName(p.node))?.overlay || (key && this.triggerProps.has(key))) return true;
    }
    return false;
  }

  /** `const DialogTrigger = DialogPrimitive.Trigger` */
  private findAliases() {
    for (const [file, mod] of this.project.modules)
      for (const [name, node] of mod.locals) {
        if (node.type !== 'MemberExpression' && node.type !== 'Identifier') continue;
        const ext = externalName(this.project, file, node);
        const fwd = ext && primitive(ext.pkg, ext.path);
        if (fwd) this.forwarders.set(`${file}#${name}`, fwd);
      }
  }

  /**
   * Components that spread their own props onto a native interactive element
   * (`const Button = (props) => <button {...props} />`). A usage like
   * `<Button onClick={…}>` is then an action, and attributes injected on the
   * usage (data-fd-id, data-fd-key) reach the DOM through the spread.
   */
  private findForwarders() {
    const out = this.forwarders;
    for (let round = 0; round < 4; round++) {
      let changed = false;
      for (const [file, mod] of this.project.modules) {
        if (!mod.code.includes('{...')) continue;
        traverse(mod.ast, {
          JSXSpreadAttribute: (path) => {
            const arg = unwrapExpression(path.node.argument);
            if (arg.type !== 'Identifier') return;
            const binding = path.scope.getBinding(arg.name);
            if (binding?.kind !== 'param') return;
            const el = path.parentPath.parentPath?.node;
            if (el?.type !== 'JSXElement') return;
            const fn = enclosingComponent(path);
            if (!fn || binding.scope.block !== fn.node) return;
            const key = `${file}#${componentName(fn)}`;
            if (out.has(key)) return;
            const fwd = this.rendered(file, path, el, fn.node);
            if (fwd) {
              out.set(key, fwd);
              changed = true;
            }
          },
        });
      }
      if (!changed) break;
    }
  }

  private rendered(file: string, path: NodePath, el: t.JSXElement, fn: t.Node): Forwarder | undefined {
    const name = elementName(el);
    const type = stringAttr(attrs(el).get('type'));
    if (name.type === 'JSXIdentifier') {
      const tag = /^[A-Z]/.test(name.name) ? localTag(path, name.name, fn) : name.name;
      if (tag) return INTERACTIVE_TAGS.has(tag) ? { tag, ...(type ? { type } : {}) } : undefined;
      const link = this.routerLink(file, name.name);
      // a wrapper that sets the destination itself is a link of its own
      if (link) return attrs(el).has('to') || attrs(el).has('href') ? undefined : { tag: 'a', link };
    }
    return this.forwarder(file, name);
  }

  /** Props that end up inside a trigger: `<DialogTrigger asChild>{triggerButton}</DialogTrigger>`. */
  private findTriggerProps() {
    for (let round = 0; round < 3; round++) {
      let changed = false;
      for (const [file, mod] of this.project.modules) {
        if (!/<[A-Za-z]/.test(mod.code)) continue;
        traverse(mod.ast, {
          JSXExpressionContainer: (path) => {
            const prop = path.node.expression;
            const e = prop.type === 'JSXEmptyExpression' ? undefined : unwrapExpression(prop);
            if (e?.type !== 'Identifier' && e?.type !== 'MemberExpression') return;
            const inRender = path.parentPath.isJSXAttribute() && path.parentPath.node.name.name === 'render';
            const owner = inRender ? path.parentPath.parentPath?.parentPath?.node : undefined;
            const isTrigger = owner?.type === 'JSXElement' ? this.forwarder(file, elementName(owner))?.trigger : this.isTriggerButton(file, { parentPath: path } as unknown as NodePath);
            if (!isTrigger) return;
            const fn = enclosingComponent(path);
            const name = fn && publicProp(fn.node, e);
            if (!fn || !name) return;
            const key = `${file}#${componentName(fn)}`;
            const set = this.triggerProps.get(key) ?? new Set<string>();
            if (set.has(name)) return;
            this.triggerProps.set(key, set.add(name));
            changed = true;
          },
        });
      }
      if (!changed) break;
    }
  }
}
