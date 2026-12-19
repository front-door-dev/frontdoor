import { validateInput, type ActionExecutor, type ActionIR } from '@front-door/core';
import { domConfirm, isIgnored, type ConfirmFn } from './guardrails';

export interface SettleOptions {
  /** The UI is settled after this long without DOM mutations. Default 80ms. */
  quietMs?: number;
  /** Give up waiting after this long. Default 5000ms. */
  timeoutMs?: number;
}

export interface ExecutorOptions {
  document?: Document;
  settle?: SettleOptions;
  /** How to ask the human for confirm-gated actions. Default: built-in dialog. */
  confirm?: ConfirmFn;
}

interface WebMcpClient {
  requestUserInteraction?: <T>(callback: () => Promise<T>) => Promise<T>;
}

export interface FieldError {
  field: string;
  message: string;
}

export interface ActionResult {
  ok: boolean;
  action: string;
  /** Location after the action settled (path + query). */
  url: string;
  title?: string;
  /** UI validation errors reported by the app's own form (ok: false). */
  errors?: FieldError[];
  /** Fields with no control on the page (set elsewhere, e.g. a popover stepper): their current values were kept. */
  unfilled?: string[];
}

/** A form field with no control on the page. */
class MissingField extends Error {
  constructor(readonly field: string) {
    super(`The form has no field "${field}".`);
  }
}

/** Thrown for problems the agent can fix (bad input, element not on page); surfaced as an isError tool result. */
export class ActionError extends Error {
  override name = 'ActionError';
}

/** Resolve when the DOM has been quiet for `quietMs` (or `timeoutMs` passed). */
export function waitForSettle(doc: Document, { quietMs = 80, timeoutMs = 5000 }: SettleOptions = {}): Promise<void> {
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout>;
    const done = () => {
      clearTimeout(quiet);
      clearTimeout(hard);
      observer.disconnect();
      resolve();
    };
    const observer = new MutationObserver(() => {
      clearTimeout(quiet);
      quiet = setTimeout(done, quietMs);
    });
    observer.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    quiet = setTimeout(done, quietMs);
    const hard = setTimeout(done, timeoutMs);
  });
}

function locationOf(doc: Document): string {
  const l = doc.defaultView?.location;
  return l ? `${l.pathname}${l.search}` : '';
}

/** Resolve the DOM element for an action, honoring list-item keys. */
export function resolveElement(doc: Document, action: ActionIR, key: unknown): HTMLElement {
  const all = [...doc.querySelectorAll<HTMLElement>(`[data-fd-id="${action.bindingId}"]`)].filter((el) => !isIgnored(el));
  if (all.length === 0) throw new ActionError(`${action.name} is not available on this page (${locationOf(doc)}). Check the available tools or navigate first.`);
  if (key === undefined || key === null) return all[0]!;
  const keyed = all.map((el) => ({ el, key: el.closest('[data-fd-key]')?.getAttribute('data-fd-key') }));
  if (keyed.some((k) => k.key != null)) {
    const hit = keyed.find((k) => k.key === String(key));
    if (!hit) {
      const keys = [...new Set(keyed.map((k) => k.key).filter((k): k is string => k != null))];
      throw new ActionError(`No "${action.name}" item with key "${String(key)}". Available keys: ${keys.join(', ')}`);
    }
    return hit.el;
  }
  const el = all[Number(key)];
  if (!el) throw new ActionError(`No "${action.name}" item at index ${String(key)} (there are ${all.length}).`);
  return el;
}

/** Set a value the way a user would, so React's onChange fires. */
function setNativeValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const proto = Object.getPrototypeOf(el) as object;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function flatten(input: Record<string, unknown>, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  for (const [k, v] of Object.entries(input)) {
    const name = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v as Record<string, unknown>, name, out);
    // arrays of objects use React Hook Form's field-array names: travelers.0.firstName
    else if (Array.isArray(v) && v.some((x) => x && typeof x === 'object')) v.forEach((x, i) => (x && typeof x === 'object' ? flatten(x as Record<string, unknown>, `${name}.${i}`, out) : (out[`${name}.${i}`] = x)));
    else out[name] = v;
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const norm = (s: string | null | undefined) =>
  (s ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toLowerCase();

/** Words a control is known by: aria-label, its <label>s, aria-labelledby, placeholder, id. */
function controlNames(el: HTMLElement): string[] {
  const doc = el.ownerDocument;
  const names = [el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.id];
  for (const l of (el as HTMLInputElement).labels ?? []) names.push(l.textContent);
  for (const id of (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)) names.push(doc.getElementById(id)?.textContent ?? '');
  return names.map(norm).filter(Boolean);
}

/**
 * A field with no input of its name, such as a Controller-driven typeahead:
 * find the unnamed control whose label matches the field name.
 */
function labelledControl(form: HTMLFormElement, name: string): HTMLInputElement | HTMLTextAreaElement | undefined {
  const want = norm(name.split('.').pop());
  const candidates = [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type=hidden]):not([type=submit]):not([type=button]), textarea')].filter((el) => !el.name && !isIgnored(el));
  const score = (el: HTMLElement) => {
    const names = controlNames(el);
    if (names.includes(want)) return 3;
    if (names.some((n) => n.split(' ').includes(want))) return 2;
    if (names.some((n) => n.includes(want))) return 1;
    return 0;
  };
  let best: { el: HTMLInputElement | HTMLTextAreaElement; s: number } | undefined;
  for (const el of candidates) {
    const s = score(el) + (el.getAttribute('role') === 'combobox' && score(el) ? 0.5 : 0);
    if (s > 0 && (!best || s > best.s)) best = { el, s };
  }
  return best?.el;
}

/** Options a combobox offers right now: its aria-controls listbox, else options near it. */
function optionsFor(box: HTMLElement): HTMLElement[] {
  const doc = box.ownerDocument;
  const owned = box.getAttribute('aria-controls') ?? box.getAttribute('aria-owns');
  const list = owned ? doc.getElementById(owned) : null;
  if (list) return [...list.querySelectorAll<HTMLElement>('[role=option]')];
  for (let p = box.parentElement; p && p !== doc.body; p = p.parentElement) {
    const found = [...p.querySelectorAll<HTMLElement>('[role=option]')];
    if (found.length) return found;
    if (p.tagName === 'FORM') break;
  }
  return [];
}

function bestOption(options: HTMLElement[], value: string): HTMLElement | undefined {
  const v = norm(value);
  const text = (o: HTMLElement) => norm(o.getAttribute('data-value') ?? o.getAttribute('value') ?? '') || norm(o.textContent);
  return (
    options.find((o) => text(o) === v || norm(o.getAttribute('data-value')) === v) ??
    options.find((o) => norm(o.textContent).split(' ').includes(v) || norm(o.textContent).startsWith(`${v} `)) ??
    options.find((o) => norm(o.textContent).startsWith(v)) ??
    options.find((o) => norm(o.textContent).includes(v))
  );
}

function pick(option: HTMLElement) {
  const init = { bubbles: true, cancelable: true };
  option.dispatchEvent(new MouseEvent('mousedown', init));
  option.dispatchEvent(new MouseEvent('mouseup', init));
  option.dispatchEvent(new MouseEvent('click', init));
}

/** Type into a custom control; when it is a typeahead, wait for its options and pick the match. */
async function fillCustomField(form: HTMLFormElement, name: string, value: unknown, settle?: SettleOptions) {
  const box = labelledControl(form, name);
  if (!box) throw new MissingField(name);
  const text = value === null || value === undefined ? '' : String(value);
  box.focus();
  setNativeValue(box, text);
  if (!text) return;
  const combobox = box.getAttribute('role') === 'combobox' || box.getAttribute('aria-autocomplete') === 'list';
  if (!combobox) return;
  const deadline = Date.now() + (settle?.timeoutMs ?? 5000);
  let seen = '';
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    await sleep(40);
    const options = optionsFor(box).filter((o) => o.getAttribute('aria-disabled') !== 'true');
    const match = bestOption(options, text);
    if (match) {
      pick(match);
      return;
    }
    const now = options.map((o) => o.textContent?.trim()).join(' | ');
    if (now !== seen) {
      seen = now;
      stableSince = Date.now();
    } else if (now && Date.now() - stableSince > 400) break;
  }
  throw new ActionError(seen ? `No option matching "${text}" for ${name}. Options: ${seen}` : `No options appeared for ${name} after typing "${text}".`);
}

async function fillField(form: HTMLFormElement, name: string, value: unknown, settle?: SettleOptions) {
  const controls = [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[name="${CSS.escape(name)}"]`)];
  if (controls.length === 0) return fillCustomField(form, name, value, settle);
  const first = controls[0]!;
  if (first instanceof HTMLInputElement && first.type === 'checkbox') {
    const wanted = (el: HTMLInputElement) => (Array.isArray(value) ? value.map(String).includes(el.value) : controls.length > 1 ? String(value) === el.value : Boolean(value));
    for (const el of controls as HTMLInputElement[]) if (el.checked !== wanted(el)) el.click();
    return;
  }
  if (first instanceof HTMLInputElement && first.type === 'radio') {
    const el = (controls as HTMLInputElement[]).find((c) => c.value === String(value));
    if (!el) throw new ActionError(`"${String(value)}" is not an option for ${name}.`);
    if (!el.checked) el.click();
    return;
  }
  if (first instanceof HTMLSelectElement && first.multiple && Array.isArray(value)) {
    for (const o of first.options) o.selected = value.map(String).includes(o.value);
    first.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }
  if (first instanceof HTMLSelectElement && ![...first.options].some((o) => o.value === String(value))) {
    throw new ActionError(`"${String(value)}" is not an option for ${name}. Options: ${[...first.options].map((o) => o.value).filter(Boolean).join(', ')}`);
  }
  setNativeValue(first, value === null || value === undefined ? '' : String(value));
}

/** Set an onChange control (`input` tools): check/uncheck, choose a radio, or set a value. */
function setControl(el: HTMLElement, action: ActionIR, values: Record<string, unknown>) {
  const control = el.matches('input, select, textarea') ? (el as HTMLInputElement) : el.querySelector<HTMLInputElement>('input, select, textarea');
  const type = control instanceof HTMLInputElement ? control.type : '';
  const role = el.getAttribute('role');
  if (type === 'checkbox' || role === 'checkbox' || role === 'switch') {
    const want = values.checked === undefined ? true : Boolean(values.checked);
    const now = control ? control.checked : el.getAttribute('aria-checked') === 'true';
    if (now !== want) (control ?? el).click();
    return;
  }
  if (type === 'radio') {
    if (!control!.checked) control!.click();
    return;
  }
  if (!control) throw new ActionError(`${action.name} has no control to set on this page.`);
  const value = values.value === null || values.value === undefined ? '' : String(values.value);
  if (control instanceof HTMLSelectElement && ![...control.options].some((o) => o.value === value)) {
    throw new ActionError(`"${value}" is not an option for ${action.name}. Options: ${[...control.options].map((o) => o.value).filter(Boolean).join(', ')}`);
  }
  setNativeValue(control, value);
}

/** Errors the app's own form shows: aria-invalid fields and their message text. */
function formErrors(form: HTMLFormElement): FieldError[] {
  return [...form.querySelectorAll<HTMLElement>('[aria-invalid="true"]')].map((el) => {
    const field = el.getAttribute('name') ?? el.id ?? 'field';
    const describedBy = el.getAttribute('aria-describedby');
    const described = describedBy
      ? describedBy
          .split(/\s+/)
          .map((id) => form.ownerDocument.getElementById(id)?.textContent ?? '')
          .join(' ')
      : '';
    const container = el.closest('label') ?? el.parentElement;
    const message = (described || container?.textContent || 'invalid').replace(/\s+/g, ' ').trim();
    return { field, message };
  });
}

/**
 * Deterministic executor: validates input against the tool schema, resolves the
 * bound element, performs the interaction like a user would, waits for the UI
 * to settle, and reports where the app ended up.
 */
export function createExecutor(options: ExecutorOptions = {}): ActionExecutor {
  return async (action, input, client) => {
    const doc = options.document ?? document;
    const problems = validateInput(action.inputSchema, input ?? {});
    if (problems.length) throw new ActionError(`Invalid input for ${action.name}: ${problems.join('; ')}`);
    const { key, ...values } = (input ?? {}) as Record<string, unknown>;
    const el = resolveElement(doc, action, key);
    if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') {
      throw new ActionError(`${action.name} is currently disabled. Complete the required steps first.`);
    }

    // Guardrail: human confirmation (manifest flag, or the attribute at runtime).
    const attrEl = el.closest('[data-frontdoor-confirm]') ?? (el instanceof HTMLFormElement ? el.querySelector('[data-frontdoor-confirm]') : null);
    const attr = attrEl?.getAttribute('data-frontdoor-confirm');
    if (action.guardrails.confirm || (attr != null && attr !== 'false')) {
      const message = action.guardrails.confirmMessage ?? (attr && attr !== 'true' ? attr : undefined) ?? `Allow the agent to run ${action.name}?`;
      const confirm = options.confirm ?? domConfirm(doc);
      const ask = () => confirm({ action, input: input ?? {}, message });
      const c = client as WebMcpClient | undefined;
      const allowed = typeof c?.requestUserInteraction === 'function' ? await c.requestUserInteraction(ask) : await ask();
      if (!allowed) throw new ActionError(`The user declined ${action.name}. Do not retry unless the user asks you to.`);
      if (!el.isConnected) throw new ActionError(`${action.name} is no longer on the page.`);
    }

    let form: HTMLFormElement | null = null;
    const unfilled: string[] = [];
    if (action.kind === 'submit') {
      form = el instanceof HTMLFormElement ? el : el.closest('form');
      if (!form) throw new ActionError(`${action.name} has no form on this page.`);
      for (const [name, value] of Object.entries(flatten(values))) {
        if (value === undefined) continue;
        try {
          await fillField(form, name, value, options.settle);
        } catch (e) {
          if (!(e instanceof MissingField)) throw e;
          unfilled.push(name);
        }
      }
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    } else if (action.kind === 'input') {
      setControl(el, action, values);
    } else {
      el.click();
    }

    await waitForSettle(doc, options.settle);

    const result: ActionResult = { ok: true, action: action.name, url: locationOf(doc), title: doc.title || undefined, ...(unfilled.length ? { unfilled } : {}) };
    if (form && form.isConnected) {
      const errors = formErrors(form);
      if (errors.length) return { ...result, ok: false, errors };
    }
    return result;
  };
}
