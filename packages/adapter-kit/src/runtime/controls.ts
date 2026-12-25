const NATIVE = 'input:not([type=hidden]), select, textarea';

/** Escape a value for use inside a quoted attribute selector. */
export const quoted = (value: string) => value.replace(/["\\]/g, '\\$&');

export type NativeControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const isNative = (el: Element): el is NativeControl => el.matches('input, select, textarea');

/**
 * The native control behind an element. Templates put attributes on a component's host element
 * (`<mat-checkbox data-fd-id>`), while the real `<input>` is rendered inside it.
 */
export function nativeControl(el: Element): NativeControl | null {
  return isNative(el) ? el : el.querySelector<NativeControl>(NATIVE);
}

/** What to click: for a component's host, the one button or link it renders. */
export function clickTarget(el: HTMLElement): HTMLElement {
  if (!el.tagName.includes('-')) return el;
  const inner = el.querySelectorAll<HTMLElement>('button, a[href], input:not([type=hidden])');
  return inner.length === 1 ? inner[0]! : el;
}

export function isDisabled(el: HTMLElement): boolean {
  if (el.getAttribute('aria-disabled') === 'true') return true;
  const target = clickTarget(el) as HTMLButtonElement;
  return target.disabled === true || target.getAttribute('aria-disabled') === 'true';
}

/** The combobox trigger of a select-like component that has no native control (`mat-select`). */
export function comboboxTrigger(el: Element): HTMLElement | null {
  const box = el.matches('[role=combobox], [aria-haspopup=listbox]') ? el : el.querySelector('[role=combobox], [aria-haspopup=listbox]');
  return box instanceof HTMLElement && !isNative(box) ? box : null;
}

/** Elements standing for a form field, by `name` or by the path the build put in `data-fd-field`. */
export function fieldElements(form: Element, name: string): HTMLElement[] {
  const bracketed = name.replace(/\.(\d+)(?=\.|$)/g, '[$1]');
  for (const attr of ['name', 'data-fd-field']) {
    for (const n of new Set([name, bracketed])) {
      const found = [...form.querySelectorAll<HTMLElement>(`[${attr}="${quoted(n)}"]`)];
      if (found.length) return found;
    }
  }
  return [];
}

/** Fields the app's form reports as invalid. */
export function invalidFields(form: Element): HTMLElement[] {
  const marked = [...form.querySelectorAll<HTMLElement>('[aria-invalid="true"]')];
  // Angular Material leaves aria-invalid off empty required fields; Angular's own class covers them once submitted.
  const angular = form.matches('.ng-submitted.ng-invalid') ? [...form.querySelectorAll<HTMLElement>('.ng-invalid[data-fd-field]')] : [];
  return [...marked, ...angular.filter((el) => !marked.some((m) => el.contains(m)))];
}
