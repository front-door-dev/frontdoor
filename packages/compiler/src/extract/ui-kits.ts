import type * as t from '@babel/types';
import type { ActionKind, JsonSchema, ObjectJsonSchema } from '@front-door/core';
import { unwrapExpression, type Project } from '../ast/project';
import { traverse } from '../ast/traverse';

export type UiKitControlKind = 'select' | 'checkbox' | 'number';

export interface UiKitClassification {
  kind: 'select' | 'switch' | 'checkbox' | 'radiogroup' | 'tabs' | 'slider' | 'menu-trigger' | 'menu-item' | 'dialog-trigger' | 'dialog-action';
}

export interface ExtractedUiKitNode {
  actionKind: ActionKind;
  control?: UiKitControlKind;
  handler?: t.Node;
  inputSchema: ObjectJsonSchema;
  label?: string;
  fallbackName: string;
  /** Which JSX element should receive `data-fd-id` so it reaches a real interactive DOM node. */
  injectEl: t.JSXElement;
  /** Clicking it only opens a dialog. */
  opensDialog?: boolean;
  /** Inner sub-elements (triggers, items, tabs) owned by this widget that should not be flagged as uncovered. */
  claimedElements: t.JSXElement[];
}

const UI_KIT_PKG = /^(@radix-ui\/|@headlessui\/react|react-aria-components|@mui\/material|@mantine\/core)/;

const EMPTY_INPUT: ObjectJsonSchema = { type: 'object', properties: {}, additionalProperties: false };

export function jsxTagName(el: t.JSXElement): string | undefined {
  const n = el.openingElement.name;
  if (n.type === 'JSXIdentifier') return n.name;
  if (n.type === 'JSXMemberExpression' && n.object.type === 'JSXIdentifier' && n.property.type === 'JSXIdentifier') {
    return `${n.object.name}.${n.property.name}`;
  }
  return undefined;
}

function attrsMap(el: t.JSXElement): Map<string, t.JSXAttribute> {
  const m = new Map<string, t.JSXAttribute>();
  for (const a of el.openingElement.attributes) {
    if (a.type === 'JSXAttribute' && a.name.type === 'JSXIdentifier') m.set(a.name.name, a);
  }
  return m;
}

function strAttr(a: t.JSXAttribute | undefined): string | undefined {
  if (!a?.value) return undefined;
  if (a.value.type === 'StringLiteral') return a.value.value;
  if (a.value.type === 'JSXExpressionContainer' && a.value.expression.type !== 'JSXEmptyExpression') {
    const e = unwrapExpression(a.value.expression);
    if (e.type === 'StringLiteral') return e.value;
  }
  return undefined;
}

function numAttr(a: t.JSXAttribute | undefined): number | undefined {
  if (!a?.value) return undefined;
  if (a.value.type === 'StringLiteral') {
    const v = Number(a.value.value);
    return Number.isFinite(v) ? v : undefined;
  }
  if (a.value.type === 'JSXExpressionContainer' && a.value.expression.type !== 'JSXEmptyExpression') {
    const e = unwrapExpression(a.value.expression);
    if (e.type === 'NumericLiteral') return e.value;
  }
  return undefined;
}

function exprAttr(a: t.JSXAttribute | undefined): t.Node | undefined {
  return a?.value?.type === 'JSXExpressionContainer' && a.value.expression.type !== 'JSXEmptyExpression'
    ? unwrapExpression(a.value.expression)
    : undefined;
}

function staticText(children: t.JSXElement['children']): string {
  const parts: string[] = [];
  for (const c of children) {
    if (c.type === 'JSXText') parts.push(c.value);
    else if (c.type === 'JSXExpressionContainer' && c.expression.type !== 'JSXEmptyExpression') {
      const e = unwrapExpression(c.expression);
      if (e.type === 'StringLiteral') parts.push(e.value);
    } else if (c.type === 'JSXElement' || c.type === 'JSXFragment') {
      parts.push(staticText(c.children));
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function classifyByExportAndPkg(pkg: string, exportedName: string): UiKitClassification | undefined {
  const clean = exportedName;
  const p = pkg.toLowerCase();

  if (p.includes('select') || clean === 'Select' || clean === 'Listbox' || clean === 'NativeSelect') {
    if (/Trigger|Button$/.test(clean)) return undefined;
    if (/Item|Option$/.test(clean)) return undefined;
    if (clean === 'Root' || clean === 'Select' || clean === 'Listbox' || clean === 'NativeSelect') return { kind: 'select' };
  }
  if (p.includes('switch') || clean === 'Switch') {
    if (clean === 'Root' || clean === 'Switch') return { kind: 'switch' };
  }
  if (p.includes('checkbox') || clean === 'Checkbox') {
    if (clean === 'Root' || clean === 'Checkbox') return { kind: 'checkbox' };
  }
  if (p.includes('radio-group') || clean === 'RadioGroup') {
    if (clean === 'Root' || clean === 'RadioGroup') return { kind: 'radiogroup' };
  }
  if (p.includes('tabs') || clean === 'Tabs' || clean === 'TabGroup') {
    if (clean === 'Root' || clean === 'Tabs' || clean === 'TabGroup') return { kind: 'tabs' };
  }
  if (p.includes('slider') || clean === 'Slider') {
    if (clean === 'Root' || clean === 'Slider') return { kind: 'slider' };
  }
  if ((p.includes('dropdown-menu') || p.includes('@headlessui') || p.includes('@mui') || p.includes('react-aria')) && /^(DropdownMenuTrigger|MenuButton|Trigger)$/.test(clean)) {
    if (p.includes('dropdown-menu') || clean === 'DropdownMenuTrigger' || clean === 'MenuButton') return { kind: 'menu-trigger' };
  }
  if (/^(DropdownMenuItem|MenuItem)$/.test(clean) || (p.includes('dropdown-menu') && clean === 'Item')) {
    return { kind: 'menu-item' };
  }
  if (/^(DialogTrigger|AlertDialogTrigger)$/.test(clean) || ((p.includes('dialog') || p.includes('alert-dialog')) && clean === 'Trigger')) {
    return { kind: 'dialog-trigger' };
  }
  if (/^(AlertDialogAction|AlertDialogCancel|DialogClose)$/.test(clean) || ((p.includes('dialog') || p.includes('alert-dialog')) && /^(Action|Cancel|Close)$/.test(clean))) {
    return { kind: 'dialog-action' };
  }
  return undefined;
}

/**
 * Index local shadcn-style wrapper components (e.g. `const Select = SelectPrimitive.Root`
 * or `const Switch = forwardRef((props, ref) => <SwitchPrimitive.Root {...props} />)`)
 * so usage sites in app code are classified identically to direct `@radix-ui/*` imports.
 */
export function indexUiKitWrappers(project: Project): Map<string, UiKitClassification> {
  const map = new Map<string, UiKitClassification>();

  const resolveDirect = (file: string, rawTag: string): UiKitClassification | undefined => {
    if (rawTag.includes('.')) {
      const [ns, prop] = rawTag.split('.') as [string, string];
      const sym = project.resolveBinding(file, ns);
      if (sym && 'external' in sym && sym.external && UI_KIT_PKG.test(sym.external)) {
        return classifyByExportAndPkg(sym.external, prop);
      }
      return undefined;
    }
    const sym = project.resolveBinding(file, rawTag);
    if (!sym) return undefined;
    if ('external' in sym && sym.external && UI_KIT_PKG.test(sym.external)) {
      return classifyByExportAndPkg(sym.external, sym.imported && sym.imported !== 'default' ? sym.imported : rawTag);
    }
    if (sym.file) return map.get(`${sym.file}#${sym.name}`);
    return undefined;
  };

  for (let round = 0; round < 3; round++) {
    let changed = false;
    for (const [file, mod] of project.modules) {
      if (!/@radix-ui\/|@headlessui\/react|react-aria-components|@mui\/material|@mantine\/core/.test(mod.code) && round === 0) continue;
      traverse(mod.ast, {
        VariableDeclarator(path) {
          if (path.node.id.type !== 'Identifier' || !/^[A-Z]/.test(path.node.id.name) || !path.node.init) return;
          const compName = path.node.id.name;
          const key = `${file}#${compName}`;
          if (map.has(key)) return;
          const init = unwrapExpression(path.node.init);

          // `const Select = SelectPrimitive.Root`
          if (init.type === 'MemberExpression' && init.object.type === 'Identifier' && init.property.type === 'Identifier') {
            const hit = resolveDirect(file, `${init.object.name}.${init.property.name}`);
            if (hit) {
              map.set(key, hit);
              changed = true;
              return;
            }
          }
          if (init.type === 'Identifier') {
            const hit = resolveDirect(file, init.name);
            if (hit) {
              map.set(key, hit);
              changed = true;
              return;
            }
          }

          // `const Switch = React.forwardRef((props, ref) => <SwitchPrimitive.Root {...props} />)` or function wrapper
          let foundJsxTag: string | undefined;
          path.traverse({
            JSXElement(inner) {
              if (foundJsxTag) return;
              const tName = jsxTagName(inner.node);
              if (tName && /^[A-Z]/.test(tName)) foundJsxTag = tName;
            },
          });
          if (foundJsxTag) {
            const hit = resolveDirect(file, foundJsxTag);
            if (hit) {
              map.set(key, hit);
              changed = true;
            }
          }
        },
        FunctionDeclaration(path) {
          if (!path.node.id || !/^[A-Z]/.test(path.node.id.name)) return;
          const key = `${file}#${path.node.id.name}`;
          if (map.has(key)) return;
          let foundJsxTag: string | undefined;
          path.traverse({
            JSXElement(inner) {
              if (foundJsxTag) return;
              const tName = jsxTagName(inner.node);
              if (tName && /^[A-Z]/.test(tName)) foundJsxTag = tName;
            },
          });
          if (foundJsxTag) {
            const hit = resolveDirect(file, foundJsxTag);
            if (hit) {
              map.set(key, hit);
              changed = true;
            }
          }
        },
      });
    }
    if (!changed) break;
  }

  return map;
}

export function classifyUiKitElement(
  project: Project,
  file: string,
  el: t.JSXElement,
  wrappers: Map<string, UiKitClassification>,
): UiKitClassification | undefined {
  const raw = jsxTagName(el);
  if (!raw || !/^[A-Z]/.test(raw)) return undefined;
  if (raw.includes('.')) {
    const [ns, prop] = raw.split('.') as [string, string];
    const sym = project.resolveBinding(file, ns);
    if (sym && 'external' in sym && sym.external && UI_KIT_PKG.test(sym.external)) {
      return classifyByExportAndPkg(sym.external, prop);
    }
    return undefined;
  }
  const sym = project.resolveBinding(file, raw);
  if (!sym) return undefined;
  if ('external' in sym && sym.external && UI_KIT_PKG.test(sym.external)) {
    return classifyByExportAndPkg(sym.external, sym.imported && sym.imported !== 'default' ? sym.imported : raw);
  }
  if (sym.file) return wrappers.get(`${sym.file}#${sym.name}`);
  return undefined;
}

/** Extract an action/control from a Radix/shadcn, Headless UI, React Aria, or MUI component usage. */
export function extractUiKitAction(
  el: t.JSXElement,
  cls: UiKitClassification,
): ExtractedUiKitNode | undefined {
  const a = attrsMap(el);
  const claimedElements: t.JSXElement[] = [];

  const collectSubtree = (
    matchTag: RegExp,
    valueAttrNames: string[] = ['value', 'id'],
  ): { elements: t.JSXElement[]; values: string[] } => {
    const elements: t.JSXElement[] = [];
    const values: string[] = [];
    const walk = (children: t.JSXElement['children']) => {
      for (const c of children) {
        if (c.type === 'JSXElement') {
          const tn = jsxTagName(c);
          if (tn && matchTag.test(tn)) {
            elements.push(c);
            const ca = attrsMap(c);
            for (const vk of valueAttrNames) {
              const v = strAttr(ca.get(vk));
              if (v && !values.includes(v)) {
                values.push(v);
                break;
              }
            }
          }
          walk(c.children);
        } else if (c.type === 'JSXFragment') {
          walk(c.children);
        }
      }
    };
    walk(el.children);
    return { elements, values };
  };

  const singleValueSchema = (valueSchema: JsonSchema): ObjectJsonSchema => ({
    type: 'object',
    properties: { value: valueSchema },
    required: ['value'],
    additionalProperties: false,
  });

  switch (cls.kind) {
    case 'select': {
      const handler = exprAttr(a.get('onValueChange')) ?? exprAttr(a.get('onSelectionChange')) ?? exprAttr(a.get('onChange'));
      if (!handler) return undefined;
      const triggers = collectSubtree(/(SelectTrigger|\.Trigger|ListboxButton|\.Button)$/);
      const items = collectSubtree(/(SelectItem|\.Item|ListboxOption|\.Option|MenuItem|ListBoxItem|option)$/i);
      claimedElements.push(...triggers.elements, ...items.elements);
      const triggerEl = triggers.elements[0];
      const triggerAttrs = triggerEl ? attrsMap(triggerEl) : undefined;
      const label =
        strAttr(a.get('aria-label')) ??
        strAttr(a.get('label')) ??
        strAttr(triggerAttrs?.get('aria-label')) ??
        strAttr(triggerAttrs?.get('title')) ??
        strAttr(a.get('name'));
      return {
        actionKind: 'input',
        control: 'select',
        handler,
        inputSchema: singleValueSchema({ type: 'string', ...(items.values.length ? { enum: items.values } : {}) }),
        ...(label ? { label } : {}),
        fallbackName: 'select_option',
        injectEl: triggerEl ?? el,
        claimedElements,
      };
    }

    case 'switch':
    case 'checkbox': {
      const handler = exprAttr(a.get('onCheckedChange')) ?? exprAttr(a.get('onChange'));
      if (!handler) return undefined;
      const label = strAttr(a.get('aria-label')) ?? strAttr(a.get('label')) ?? strAttr(a.get('name')) ?? (staticText(el.children) || undefined);
      return {
        actionKind: 'input',
        control: 'checkbox',
        handler,
        inputSchema: {
          type: 'object',
          properties: { checked: { type: 'boolean', description: 'true to enable/check, false to disable/uncheck.' } },
          required: ['checked'],
          additionalProperties: false,
        },
        ...(label ? { label } : {}),
        fallbackName: cls.kind,
        injectEl: el,
        claimedElements,
      };
    }

    case 'radiogroup': {
      const handler = exprAttr(a.get('onValueChange')) ?? exprAttr(a.get('onChange'));
      if (!handler) return undefined;
      const items = collectSubtree(/(RadioGroupItem|Radio|FormControlLabel|\.Item|\.Option)$/);
      claimedElements.push(...items.elements);
      const label = strAttr(a.get('aria-label')) ?? strAttr(a.get('label')) ?? strAttr(a.get('name'));
      return {
        actionKind: 'input',
        control: 'select',
        handler,
        inputSchema: singleValueSchema({ type: 'string', ...(items.values.length ? { enum: items.values } : {}) }),
        ...(label ? { label } : {}),
        fallbackName: 'radio_group',
        injectEl: el,
        claimedElements,
      };
    }

    case 'tabs': {
      const handler = exprAttr(a.get('onValueChange')) ?? exprAttr(a.get('onSelectionChange')) ?? exprAttr(a.get('onChange'));
      const tabLists = collectSubtree(/(TabsList|TabList|\.List)$/);
      const tabItems = collectSubtree(/(TabsTrigger|Tab|\.Trigger)$/);
      claimedElements.push(...tabLists.elements, ...tabItems.elements);
      if (!handler) return undefined;
      const listEl = tabLists.elements[0];
      const listAttrs = listEl ? attrsMap(listEl) : undefined;
      const label = strAttr(a.get('aria-label')) ?? strAttr(listAttrs?.get('aria-label')) ?? 'tab';
      return {
        actionKind: 'input',
        control: 'select',
        handler,
        inputSchema: singleValueSchema({ type: 'string', ...(tabItems.values.length ? { enum: tabItems.values } : {}) }),
        label,
        fallbackName: 'tab',
        injectEl: listEl ?? el,
        claimedElements,
      };
    }

    case 'slider': {
      const handler = exprAttr(a.get('onValueChange')) ?? exprAttr(a.get('onChange'));
      if (!handler) return undefined;
      const min = numAttr(a.get('min')) ?? numAttr(a.get('minValue'));
      const max = numAttr(a.get('max')) ?? numAttr(a.get('maxValue'));
      const label = strAttr(a.get('aria-label')) ?? strAttr(a.get('label')) ?? strAttr(a.get('name'));
      return {
        actionKind: 'input',
        control: 'number',
        handler,
        inputSchema: singleValueSchema({
          type: 'number',
          ...(min !== undefined ? { minimum: min } : {}),
          ...(max !== undefined ? { maximum: max } : {}),
        }),
        ...(label ? { label } : {}),
        fallbackName: 'slider',
        injectEl: el,
        claimedElements,
      };
    }

    case 'menu-trigger':
    case 'dialog-trigger': {
      // When `asChild` is used on Radix `<DialogTrigger asChild><Button>Open</Button></DialogTrigger>`,
      // Radix clones props onto the child element — if the child has no own onClick, expose the trigger!
      const label = strAttr(a.get('aria-label')) ?? (staticText(el.children) || undefined);
      const asChild = a.has('asChild');
      let targetEl = el;
      if (asChild) {
        const firstJsxChild = el.children.find((c): c is t.JSXElement => c.type === 'JSXElement');
        if (firstJsxChild) {
          claimedElements.push(firstJsxChild);
          targetEl = firstJsxChild;
        }
      }
      return {
        actionKind: 'click',
        inputSchema: EMPTY_INPUT,
        ...(label ? { label } : {}),
        fallbackName: cls.kind === 'menu-trigger' ? 'open_menu' : 'open_dialog',
        injectEl: targetEl,
        ...(cls.kind === 'dialog-trigger' ? { opensDialog: true } : {}),
        claimedElements,
      };
    }

    case 'menu-item':
    case 'dialog-action': {
      const handler = exprAttr(a.get('onSelect')) ?? exprAttr(a.get('onAction')) ?? exprAttr(a.get('onClick'));
      if (!handler && cls.kind === 'menu-item') return undefined;
      const label = strAttr(a.get('aria-label')) ?? (staticText(el.children) || undefined);
      return {
        actionKind: 'click',
        ...(handler ? { handler } : {}),
        inputSchema: EMPTY_INPUT,
        ...(label ? { label } : {}),
        fallbackName: cls.kind === 'menu-item' ? 'menu_item' : 'close_dialog',
        injectEl: el,
        claimedElements,
      };
    }
  }
}
