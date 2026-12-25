import { validateInput, type ActionExecutor, type ActionIR } from '@front-door/core';
import { domConfirm, isIgnored, type ConfirmFn } from './guardrails';
import { matchRoute } from './lifecycle';
import { clickTarget, comboboxTrigger, fieldElements, invalidFields, isDisabled, nativeControl } from './controls';

const FETCH_TRACKER = Symbol.for('frontdoor.fetch.tracker');
const FETCH_WRAPPED = Symbol.for('frontdoor.fetch.wrapped');
const XHR_WRAPPED = Symbol.for('frontdoor.xhr.wrapped');
const LOCATION_EVENT = 'frontdoor:locationchange';

interface FetchTracker {
  inflight: number;
  subscribe(fn: () => void): () => void;
}

function getFetchTracker(win: Window | null | undefined): FetchTracker | undefined {
  if (!win || typeof win.fetch !== 'function') return undefined;
  const w = win as Window & { [FETCH_TRACKER]?: FetchTracker };
  let tracker = w[FETCH_TRACKER];
  let listeners: Set<() => void>;
  if (!tracker) {
    const set = new Set<() => void>();
    listeners = set;
    tracker = {
      inflight: 0,
      subscribe: (fn) => {
        set.add(fn);
        return () => set.delete(fn);
      },
    };
    (tracker as FetchTracker & { _listeners?: Set<() => void> })._listeners = set;
    w[FETCH_TRACKER] = tracker;
  } else {
    listeners = (tracker as FetchTracker & { _listeners: Set<() => void> })._listeners;
  }
  const currentFetch = win.fetch as Window['fetch'] & { [FETCH_WRAPPED]?: boolean };
  if (!currentFetch[FETCH_WRAPPED]) {
    const orig = currentFetch;
    const t = tracker;
    const wrapped = function (this: unknown, ...args: Parameters<Window['fetch']>) {
      t.inflight++;
      const notify = () => {
        t.inflight = Math.max(0, t.inflight - 1);
        for (const fn of listeners) fn();
      };
      try {
        return Promise.resolve(orig.apply(this, args)).finally(notify);
      } catch (err) {
        notify();
        throw err;
      }
    } as Window['fetch'] & { [FETCH_WRAPPED]?: boolean };
    wrapped[FETCH_WRAPPED] = true;
    win.fetch = wrapped;
  }
  trackXhr(win, tracker, listeners);
  return tracker;
}

/** Angular's HttpClient and axios use XMLHttpRequest, not fetch. */
function trackXhr(win: Window, tracker: FetchTracker, listeners: Set<() => void>) {
  const proto = (win as Window & { XMLHttpRequest?: typeof XMLHttpRequest }).XMLHttpRequest?.prototype as (XMLHttpRequest & { [XHR_WRAPPED]?: boolean }) | undefined;
  if (!proto || proto[XHR_WRAPPED]) return;
  proto[XHR_WRAPPED] = true;
  const send = proto.send;
  proto.send = function (this: XMLHttpRequest, body) {
    let pending = true;
    const done = () => {
      if (!pending) return;
      pending = false;
      tracker.inflight = Math.max(0, tracker.inflight - 1);
      for (const fn of listeners) fn();
    };
    tracker.inflight++;
    this.addEventListener('loadend', done);
    try {
      send.call(this, body);
    } catch (err) {
      done();
      throw err;
    }
  };
}

export interface SettleOptions {
  /** The UI is settled after this long without DOM mutations. Default 80ms. */
  quietMs?: number;
  /** Give up waiting after this long. Default 5000ms. */
  timeoutMs?: number;
  /** The framework is still working, for example its router is resolving a navigation. */
  isBusy?: () => boolean;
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
  /** Expected destination when a navigation was redirected elsewhere. */
  expected?: string;
  /** Actual destination (path + query) when the app redirected (e.g. to `/login`). */
  redirected?: string;
  /** UI validation errors reported by the app's own form (ok: false). */
  errors?: FieldError[];
  /** Fields with no control on the page (set elsewhere, e.g. a popover stepper): their current values were kept. */
  unfilled?: string[];
  /** Suggested input/click tools on the page that can set unfilled fields (e.g. `{ adults: "increase / decrease (key: adults)" }`). */
  unfilledHints?: Record<string, string>;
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

interface SettleContext {
  startUrl?: string;
  busyWatch?: () => boolean;
  hadLoaderBefore?: boolean;
}

function hasTransientLoader(doc: Document): boolean {
  if (doc.querySelector('[aria-busy="true"], [role="progressbar"], .animate-pulse')) return true;
  const main = doc.querySelector('main') ?? doc.body;
  const txt = main?.textContent?.trim() ?? '';
  return /^loading(\b|\.{3}|…)/i.test(txt) && txt.length < 40;
}

/** Resolve when the DOM, in-flight fetches, lazy Suspense boundaries, and post-action navigation have settled. */
export function waitForSettle(doc: Document, { quietMs = 80, timeoutMs = 5000, isBusy: frameworkBusy }: SettleOptions = {}, ctx?: SettleContext): Promise<void> {
  const win = doc.defaultView;
  const fetchTracker = getFetchTracker(win);
  const startedAt = Date.now();
  const busyCapMs = Math.min(timeoutMs, 400);
  const loaderCapMs = Math.min(timeoutMs, 2500);
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout>;
    let finished = false;
    const isBusy = () => {
      if ((fetchTracker?.inflight ?? 0) > 0 || frameworkBusy?.()) return true;
      if (!ctx?.hadLoaderBefore && Date.now() - startedAt < loaderCapMs && hasTransientLoader(doc)) return true;
      if (ctx?.busyWatch?.() && ctx.startUrl === locationOf(doc) && Date.now() - startedAt < busyCapMs) return true;
      return false;
    };
    const schedule = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        if (isBusy()) schedule();
        else done();
      }, quietMs);
    };
    const done = () => {
      if (finished) return;
      finished = true;
      clearTimeout(quiet);
      clearTimeout(hard);
      observer.disconnect();
      unsubFetch?.();
      win?.removeEventListener('popstate', schedule);
      win?.removeEventListener(LOCATION_EVENT, schedule);
      resolve();
    };
    const observer = new MutationObserver(schedule);
    observer.observe(doc.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    const unsubFetch = fetchTracker?.subscribe(schedule);
    win?.addEventListener('popstate', schedule);
    win?.addEventListener(LOCATION_EVENT, schedule);
    schedule();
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

/** Set a value the way a user would, so the framework's change handlers run. */
function setNativeValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  const before = el.value;
  const proto = Object.getPrototypeOf(el) as object;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  // A range input rounds to its nearest step without a word; that is not the value that was asked for.
  if (el instanceof HTMLInputElement && el.type === 'range' && Math.abs(Number(el.value) - Number(value)) > 1e-9) {
    const nearest = el.value;
    if (setter) setter.call(el, before);
    else el.value = before;
    throw new ActionError(`This slider can't be set to ${value}. The nearest value it takes is ${nearest}.`);
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function flatten(input: Record<string, unknown>, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  for (const [k, v] of Object.entries(input)) {
    const name = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v as Record<string, unknown>, name, out);
    // Field-array names: travelers.0.firstName
    else if (Array.isArray(v) && v.some((x) => x && typeof x === 'object')) v.forEach((x, i) => (x && typeof x === 'object' ? flatten(x as Record<string, unknown>, `${name}.${i}`, out) : (out[`${name}.${i}`] = x)));
    else out[name] = v;
  }
  return out;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const norm = (s: string | null | undefined) =>
  (s ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([A-Za-z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toLowerCase();

/** Words a control is known by: aria-label, its <label>s, aria-labelledby, placeholder, id. */
function controlNames(el: HTMLElement): string[] {
  const doc = el.ownerDocument;
  const rawNames: (string | null | undefined)[] = [el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.id];
  for (const l of (el as HTMLInputElement).labels ?? []) {
    rawNames.push(l.textContent);
    rawNames.push((l.textContent ?? '').replace(/\(\s*optional\s*\)/gi, ' '));
  }
  for (const id of (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)) rawNames.push(doc.getElementById(id)?.textContent ?? '');
  return rawNames.map(norm).filter(Boolean);
}

/**
 * A field with no input of its name, such as a Controller-driven typeahead or plain-form kit field:
 * find the unnamed control (input, textarea, select) whose label matches the field name.
 */
function labelledControl(form: HTMLFormElement, name: string): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | undefined {
  const want = norm(name.split('.').pop());
  const candidates = [
    ...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=radio]), textarea, select',
    ),
  ].filter((el) => !el.name && !isIgnored(el));
  if (candidates.length === 1 && (want === 'query' || want === 'q' || want === 'search') && form.getAttribute('role') === 'search') {
    return candidates[0];
  }
  const score = (el: HTMLElement) => {
    const names = controlNames(el);
    if (names.includes(want)) return 3;
    if (names.some((n) => n.split(' ').includes(want))) return 2;
    if (names.some((n) => n.includes(want))) return 1;
    return 0;
  };
  let best: { el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement; s: number } | undefined;
  for (const el of candidates) {
    const base = score(el);
    const s = base + (el.getAttribute('role') === 'combobox' && base ? 0.5 : 0);
    if (s > 0 && (!best || s > best.s)) best = { el, s };
  }
  return best?.el;
}

/** Options a combobox offers right now: its aria-controls listbox, else options near it. */
function optionsFor(box: HTMLElement): HTMLElement[] {
  const doc = box.ownerDocument;
  const owned = box.getAttribute('aria-controls') ?? box.getAttribute('aria-owns');
  // The list may be rendered elsewhere, e.g. in an overlay at the end of <body>.
  const list = (owned ?? '').split(/\s+/).map((id) => (id ? doc.getElementById(id) : null)).find(Boolean);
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

async function tryFillStepper(container: HTMLElement, name: string, target: number): Promise<boolean> {
  const want = norm(name.split('.').pop());
  const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')].filter((b) => !isIgnored(b));
  const inc = buttons.find((b) => {
    const lbl = norm(b.getAttribute('aria-label') ?? b.title);
    return (lbl.startsWith('increase ') || lbl.startsWith('add ')) && lbl.includes(want);
  });
  const dec = buttons.find((b) => {
    const lbl = norm(b.getAttribute('aria-label') ?? b.title);
    return (lbl.startsWith('decrease ') || lbl.startsWith('remove ')) && lbl.includes(want);
  });
  if (!inc && !dec) return false;
  const group = (inc ?? dec)!.parentElement;
  const readCurrent = (): number | undefined => {
    for (const el of group?.querySelectorAll('*') ?? []) {
      const t = (el.textContent ?? '').trim();
      if (/^\d+$/.test(t)) return Number(t);
    }
    return undefined;
  };
  for (let step = 0; step < 20; step++) {
    const cur = readCurrent();
    if (cur === undefined || cur === target) return cur === target;
    const btn = target > cur ? inc : dec;
    if (!btn || btn.disabled) break;
    btn.click();
    await sleep(0);
  }
  return readCurrent() === target;
}

/** Type into a custom control; when it is a typeahead, wait for its options and pick the match. */
async function fillCustomField(form: HTMLFormElement, name: string, value: unknown, settle?: SettleOptions) {
  let box = labelledControl(form, name);
  if (!box && typeof value === 'number' && Number.isFinite(value) && (await tryFillStepper(form, name, value))) return;
  if (!box) {
    // Try opening a closed popover inside the form (e.g. Travelers & cabin picker) once to reveal hidden controls.
    const opener = form.querySelector<HTMLButtonElement>('button[aria-haspopup][aria-expanded="false"]');
    if (opener && !isIgnored(opener)) {
      opener.click();
      await sleep(20);
      box = labelledControl(form, name);
      if (!box && typeof value === 'number' && Number.isFinite(value) && (await tryFillStepper(form, name, value))) return;
    }
  }
  if (!box) throw new MissingField(name);
  if (box instanceof HTMLSelectElement) {
    const wanted = String(value ?? '');
    const opt = [...box.options].find((o) => o.value === wanted || norm(o.textContent) === norm(wanted));
    if (!opt) throw new ActionError(`"${wanted}" is not an option for ${name}. Options: ${[...box.options].map((o) => o.value).filter(Boolean).join(', ')}`);
    if (box.value !== opt.value) setNativeValue(box, opt.value);
    return;
  }
  if (box instanceof HTMLInputElement && box.type === 'checkbox') {
    if (box.checked !== Boolean(value)) box.click();
    return;
  }
  const text = value === null || value === undefined ? '' : String(value);
  box.focus();
  setNativeValue(box, text);
  if (!text) return;
  const isSearchBox = (box instanceof HTMLInputElement && box.type === 'search') || form.getAttribute('role') === 'search';
  if (isSearchBox) return;
  const combobox = box.getAttribute('role') === 'combobox' || box.getAttribute('aria-autocomplete') === 'list';
  if (!combobox) return;
  await pickOption(box, name, text, settle);
}

/** Wait for a combobox to offer a matching option and choose it. */
async function pickOption(box: HTMLElement, name: string, text: string, settle?: SettleOptions) {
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
  throw new ActionError(seen ? `No option matching "${text}" for ${name}. Options: ${seen}` : `No options appeared for ${name} matching "${text}".`);
}

/** A select-like component without a native control: open it, then choose by the option's text. */
async function chooseFrom(trigger: HTMLElement, name: string, value: unknown, settle?: SettleOptions) {
  const isOpen = () => trigger.getAttribute('aria-expanded') === 'true';
  if (!isOpen()) {
    // A user clicks what the trigger shows; `mat-select` listens on that inner element.
    (trigger instanceof HTMLButtonElement ? trigger : ((trigger.firstElementChild as HTMLElement | null) ?? trigger)).click();
    await sleep(30);
    // Some libraries open on pointer down and ignore a bare click.
    if (!isOpen() && optionsFor(trigger).length === 0) trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
  }
  for (const v of Array.isArray(value) ? value : [value]) await pickOption(trigger, name, String(v ?? ''), settle);
  // A multiple select stays open after a choice.
  if (Array.isArray(value) && trigger.getAttribute('aria-expanded') === 'true') trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
}

async function fillField(form: HTMLFormElement, name: string, value: unknown, settle?: SettleOptions) {
  const fields = fieldElements(form, name);
  // One element may hold several controls, such as a radio group.
  const controls = fields.flatMap((el) => {
    const first = nativeControl(el);
    return first instanceof HTMLInputElement && first.type === 'radio' && first !== el ? [...el.querySelectorAll<HTMLInputElement>('input[type=radio]')] : first ? [first] : [];
  });
  if (controls.length === 0) {
    const trigger = fields.map(comboboxTrigger).find(Boolean);
    if (trigger) return chooseFrom(trigger, name, value, settle);
    return fillCustomField(form, name, value, settle);
  }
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
  const text = value === null || value === undefined ? '' : String(value);
  const typeahead = first instanceof HTMLInputElement && first.getAttribute('role') === 'combobox';
  if (typeahead) first.focus();
  setNativeValue(first, text);
  if (typeahead && text && first.type !== 'search') await pickOption(first, name, text, settle);
}

/** Set an onChange control (`input` tools): check/uncheck, choose a radio, or set a value. */
async function setControl(el: HTMLElement, action: ActionIR, values: Record<string, unknown>, settle?: SettleOptions) {
  const control = nativeControl(el);
  const type = control instanceof HTMLInputElement ? control.type : '';
  const role = el.getAttribute('role');
  if (type === 'checkbox' || role === 'checkbox' || role === 'switch') {
    const want = values.checked === undefined ? true : Boolean(values.checked);
    const now = control instanceof HTMLInputElement ? control.checked : el.getAttribute('aria-checked') === 'true';
    if (now !== want) (control ?? el).click();
    return;
  }
  if (type === 'radio') {
    if (!(control as HTMLInputElement).checked) control!.click();
    return;
  }
  const trigger = control ? null : comboboxTrigger(el);
  if (trigger) return chooseFrom(trigger, action.name, values.value, settle);
  if (!control) throw new ActionError(`${action.name} has no control to set on this page.`);
  const value = values.value === null || values.value === undefined ? '' : String(values.value);
  if (control instanceof HTMLSelectElement && ![...control.options].some((o) => o.value === value)) {
    throw new ActionError(`"${value}" is not an option for ${action.name}. Options: ${[...control.options].map((o) => o.value).filter(Boolean).join(', ')}`);
  }
  setNativeValue(control, value);
}

/** Errors the app's own form shows: invalid fields and their message text. */
function formErrors(form: HTMLFormElement): FieldError[] {
  return invalidFields(form).map((el) => {
    const labelText = (el as HTMLInputElement).labels?.[0]?.textContent?.trim();
    const cleanId = el.id && !/^[:_]r[:_]/i.test(el.id) ? el.id : undefined;
    const field = el.getAttribute('name') ?? el.closest('[data-fd-field]')?.getAttribute('data-fd-field') ?? cleanId ?? labelText ?? el.id ?? 'field';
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
    if (isDisabled(el)) {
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

    // Ensure fetch tracking is installed before the handler triggers network mutations.
    getFetchTracker(doc.defaultView);
    const startUrl = locationOf(doc);
    const startPath = doc.defaultView?.location.pathname ?? '/';
    const hadLoaderBefore = hasTransientLoader(doc);
    const anchor = (el instanceof HTMLAnchorElement ? el : el.closest('a')) as HTMLAnchorElement | null;
    let expectedTarget = action.target;
    if (action.kind === 'navigate' && anchor?.getAttribute('href')) {
      try {
        expectedTarget = new URL(anchor.href, doc.defaultView?.location.href ?? 'http://localhost').pathname;
      } catch {
        // keep action.target
      }
    }

    let form: HTMLFormElement | null = null;
    let submitBtn: HTMLButtonElement | null = null;
    const unfilled: string[] = [];
    if (action.kind === 'submit') {
      form = el instanceof HTMLFormElement ? el : el.closest('form');
      if (!form) throw new ActionError(`${action.name} has no form on this page.`);
      submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"], button:not([type])');
      for (const [name, value] of Object.entries(flatten(values))) {
        if (value === undefined) continue;
        try {
          await fillField(form, name, value, options.settle);
          await sleep(0);
        } catch (e) {
          if (!(e instanceof MissingField)) throw e;
          unfilled.push(name);
        }
      }
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    } else if (action.kind === 'input') {
      await setControl(el, action, values, options.settle);
    } else {
      clickTarget(el).click();
    }

    const watchedBtn = submitBtn ?? (clickTarget(el) instanceof HTMLButtonElement ? (clickTarget(el) as HTMLButtonElement) : null);
    await waitForSettle(doc, options.settle, {
      startUrl,
      hadLoaderBefore,
      busyWatch: () =>
        !!(
          (watchedBtn?.isConnected && (watchedBtn.disabled || watchedBtn.getAttribute('aria-busy') === 'true')) ||
          (form?.isConnected && form.getAttribute('aria-busy') === 'true')
        ),
    });

    const finalUrl = locationOf(doc);
    const finalPath = doc.defaultView?.location.pathname ?? '/';
    const redirectMeta: { expected?: string; redirected?: string } = {};
    if (expectedTarget && !matchRoute(expectedTarget, finalPath)) {
      redirectMeta.expected = expectedTarget;
      redirectMeta.redirected = finalUrl;
    } else if (
      finalPath !== startPath &&
      /^\/(login|signin|sign-in|auth)(\/|$)/i.test(finalPath) &&
      !/login|sign_?in|sign_?out|logout|auth/i.test(action.name)
    ) {
      redirectMeta.redirected = finalUrl;
    }

    const result: ActionResult = {
      ok: true,
      action: action.name,
      url: finalUrl,
      title: doc.title || undefined,
      ...redirectMeta,
      ...(unfilled.length ? { unfilled } : {}),
    };
    if (unfilled.length) {
      const hints: Record<string, string> = {};
      const keyedEls = [...doc.querySelectorAll<HTMLElement>('[data-fd-key]')].filter((e) => !isIgnored(e));
      for (const field of unfilled) {
        const want = norm(field.split('.').pop());
        const hit = keyedEls.find((e) => norm(e.getAttribute('data-fd-key')) === want);
        if (hit) {
          const keyVal = hit.getAttribute('data-fd-key')!;
          const label = hit.getAttribute('aria-label') ?? hit.textContent ?? '';
          hints[field] = `Set via its own control tool on this page (key: "${keyVal}"${label.trim() ? `, "${label.trim().slice(0, 40)}"` : ''}).`;
        }
      }
      if (Object.keys(hints).length) result.unfilledHints = hints;
    }
    if (form && form.isConnected) {
      const errors = formErrors(form);
      if (errors.length) return { ...result, ok: false, errors };
    }
    return result;
  };
}
