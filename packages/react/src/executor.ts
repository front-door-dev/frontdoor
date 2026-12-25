import { validateInput, type ActionExecutor, type ActionIR } from '@front-door/core';
import { domConfirm, isIgnored, type ConfirmFn } from './guardrails';
import { matchRoute } from './lifecycle';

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

/** axios uses XMLHttpRequest, not fetch. */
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
  /** The link was clicked, but the page had not changed when the wait ended (still loading, or blocked by the app). */
  pending?: true;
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
  /** Is a page change still under way? */
  navigating?: () => boolean;
}

/**
 * Watch a page change from before the action that causes it. Routers may change the URL long after the click
 * (they load the page first) or long before the new page is there (they load it after), so a quiet DOM alone
 * doesn't mean that it is done.
 */
function watchNavigation(doc: Document, leaves: () => boolean) {
  const path = () => doc.defaultView?.location.pathname;
  const start = path();
  let renderedPath = start;
  const loading = new Set<Element>();
  const observer = new MutationObserver((records) => {
    for (const { target, addedNodes } of records) {
      if (doc.body.contains(target)) renderedPath = path();
      // The code of a lazy page: bundlers add a script or a preload link for it.
      for (const node of addedNodes) {
        if (!(node instanceof HTMLScriptElement ? node.src : node instanceof HTMLLinkElement && node.rel === 'modulepreload')) continue;
        const el = node as Element;
        loading.add(el);
        for (const event of ['load', 'error']) el.addEventListener(event, () => loading.delete(el), { once: true });
      }
    }
  });
  observer.observe(doc.documentElement, { subtree: true, childList: true });
  return {
    navigating: () => loading.size > 0 || (path() === start ? leaves() : renderedPath !== path()),
    stop: () => observer.disconnect(),
  };
}

function hasTransientLoader(doc: Document): boolean {
  if (doc.querySelector('[aria-busy="true"], [role="progressbar"], .animate-pulse')) return true;
  const main = doc.querySelector('main') ?? doc.body;
  const txt = main?.textContent?.trim() ?? '';
  return /^loading(\b|\.{3}|…)/i.test(txt) && txt.length < 40;
}

/** Resolve when the DOM, in-flight fetches, lazy Suspense boundaries, and post-action navigation have settled. */
export function waitForSettle(doc: Document, { quietMs = 80, timeoutMs = 5000 }: SettleOptions = {}, ctx?: SettleContext): Promise<void> {
  const win = doc.defaultView;
  const fetchTracker = getFetchTracker(win);
  const startedAt = Date.now();
  const busyCapMs = Math.min(timeoutMs, 2500);
  const loaderCapMs = Math.min(timeoutMs, 2500);
  const navigationCapMs = Math.min(timeoutMs, 3000);
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout>;
    let idle: number | undefined;
    let finished = false;
    const cancelIdle = () => {
      if (idle !== undefined) win?.cancelIdleCallback?.(idle);
      idle = undefined;
    };
    const isBusy = () => {
      if ((fetchTracker?.inflight ?? 0) > 0) return true;
      if (!ctx?.hadLoaderBefore && Date.now() - startedAt < loaderCapMs && hasTransientLoader(doc)) return true;
      if (ctx?.busyWatch?.() && Date.now() - startedAt < busyCapMs) return true;
      if (ctx?.navigating?.() && Date.now() - startedAt < navigationCapMs) return true;
      return false;
    };
    const schedule = () => {
      clearTimeout(quiet);
      cancelIdle();
      const due = Date.now() + quietMs;
      quiet = setTimeout(() => {
        // A late timer means that the page was busy running scripts, not quiet.
        if ((Date.now() - due > 50 && Date.now() - startedAt < busyCapMs) || isBusy()) schedule();
        else if (win?.requestIdleCallback) {
          // React renders a new page in small slices, with nothing in the DOM until the last one.
          // The browser is idle only when they are done; a change by then starts the wait again.
          cancelIdle();
          idle = win.requestIdleCallback(() => (isBusy() ? schedule() : done()), { timeout: 500 });
        } else done();
      }, quietMs);
    };
    const done = () => {
      if (finished) return;
      finished = true;
      clearTimeout(quiet);
      cancelIdle();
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

/** Set a value the way a user would, so React's onChange fires. */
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
    .replace(/([A-Za-z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([A-Za-z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toLowerCase();

/** Words a control is known by: aria-label, its <label>s, aria-labelledby, placeholder, id. */
function controlNames(el: HTMLElement): string[] {
  const doc = el.ownerDocument;
  const rawNames: (string | null | undefined)[] = [
    el.getAttribute('aria-label'),
    el.getAttribute('placeholder'),
    el.getAttribute('data-field'),
    el.id,
  ];
  const labelNodes = new Set<HTMLElement>([...((el as HTMLInputElement).labels ?? [])]);
  if (el.id) {
    for (const lbl of doc.querySelectorAll<HTMLElement>(`label[for="${cssEscape(el.id)}"]`)) labelNodes.add(lbl);
  }
  const wrappingLabel = el.closest('label');
  if (wrappingLabel) labelNodes.add(wrappingLabel);
  for (const l of labelNodes) {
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

/** Options a combobox or portaled Radix/Headless UI/MUI select offers right now. */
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
  return [...doc.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"], [data-radix-popper-content-wrapper] [role="option"]')];
}

const POINTER = { bubbles: true, cancelable: true, button: 0 };

function press(el: HTMLElement) {
  if (typeof PointerEvent === 'function') el.dispatchEvent(new PointerEvent('pointerdown', { ...POINTER, buttons: 1, pointerType: 'mouse', isPrimary: true }));
  el.dispatchEvent(new MouseEvent('mousedown', { ...POINTER, buttons: 1 }));
}

function release(el: HTMLElement) {
  if (typeof PointerEvent === 'function') el.dispatchEvent(new PointerEvent('pointerup', { ...POINTER, pointerType: 'mouse', isPrimary: true }));
  el.dispatchEvent(new MouseEvent('mouseup', POINTER));
  el.click();
}

/** A whole mouse click: Radix and React Aria act on the pointer events, others on the click. */
function dispatchPointerActivate(el: HTMLElement) {
  press(el);
  release(el);
}

const isOpen = (trigger: HTMLElement) => trigger.getAttribute('aria-expanded') === 'true';

/** Open a menu or list that opens on press, on click or by keyboard. */
async function openPopup(trigger: HTMLElement) {
  if (isOpen(trigger)) return;
  trigger.focus();
  press(trigger);
  // Radix ignores the release that ends the opening click, but only once the popup is mounted.
  // Releasing at once would make it ignore the click on the option instead.
  await sleep(30);
  release(trigger);
  await sleep(30);
  if (!isOpen(trigger)) trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
}

/** Move a slider without an input by keyboard, one step at a time, until it shows the value. */
async function moveSlider(thumb: HTMLElement, target: number, name: string) {
  const now = () => Number(thumb.getAttribute('aria-valuenow') ?? NaN);
  thumb.focus();
  const start = now();
  for (let step = 0; step < 1000 && now() !== target; step++) {
    const before = now();
    if (!Number.isFinite(before) || (before > target) !== (start > target)) break; // passed it: the target is between two steps
    thumb.dispatchEvent(new KeyboardEvent('keydown', { key: target > before ? 'ArrowRight' : 'ArrowLeft', bubbles: true, cancelable: true }));
    for (let wait = 0; wait < 20 && now() === before; wait++) await sleep(5);
    if (now() === before) break;
  }
  if (now() !== target) throw new ActionError(`${name} can't be set to ${target}. It is now ${now()}.`);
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
  dispatchPointerActivate(option);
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

function labelledRoleControl(form: HTMLFormElement, name: string): HTMLElement | undefined {
  const want = norm(name.split('.').pop());
  const candidates = [
    ...form.querySelectorAll<HTMLElement>(
      'button[role="combobox"], [role="combobox"]:not(input):not(select):not(textarea), [aria-haspopup="listbox"]:not(input), [role="switch"], [role="checkbox"]:not(input), [role="radiogroup"], [role="slider"]:not(input)',
    ),
  ].filter((el) => !isIgnored(el));
  const score = (el: HTMLElement) => {
    const names = controlNames(el);
    if (names.includes(want)) return 3;
    if (names.some((n) => n.split(' ').includes(want))) return 2;
    if (names.some((n) => n.includes(want))) return 1;
    return 0;
  };
  let best: { el: HTMLElement; s: number } | undefined;
  for (const el of candidates) {
    const s = score(el);
    if (s > 0 && (!best || s > best.s)) best = { el, s };
  }
  return best?.el;
}

/** Type into a custom control; when it is a typeahead, wait for its options and pick the match. */
async function fillCustomField(form: HTMLFormElement, name: string, value: unknown, settle?: SettleOptions) {
  let box = labelledControl(form, name);
  if (!box) {
    const roleCtrl = labelledRoleControl(form, name);
    if (roleCtrl) {
      const r = roleCtrl.getAttribute('role');
      const payload = r === 'switch' || r === 'checkbox' ? { checked: value } : { value };
      await setControl(roleCtrl, { name } as ActionIR, payload, settle);
      return;
    }
  }
  if (!box && typeof value === 'number' && Number.isFinite(value) && (await tryFillStepper(form, name, value))) return;
  if (!box) {
    // Try opening a closed popover inside the form (e.g. Travelers & cabin picker) once to reveal hidden controls.
    const opener = form.querySelector<HTMLButtonElement>('button[aria-haspopup]:not([aria-haspopup="listbox"])[aria-expanded="false"]');
    if (opener && !isIgnored(opener)) {
      opener.click();
      await sleep(20);
      box = labelledControl(form, name);
      if (!box) {
        const roleCtrl = labelledRoleControl(form, name);
        if (roleCtrl) {
          const r = roleCtrl.getAttribute('role');
          const payload = r === 'switch' || r === 'checkbox' ? { checked: value } : { value };
          await setControl(roleCtrl, { name } as ActionIR, payload, settle);
          return;
        }
      }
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

const cssEscape = (s: string) =>
  typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&');

async function fillField(form: HTMLFormElement, name: string, value: unknown, settle?: SettleOptions) {
  const controls = [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[name="${cssEscape(name)}"]`)];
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

/** Set an onChange / onValueChange / onCheckedChange control (`input` tools): native HTML and Radix/shadcn/Headless UI/React Aria/MUI controls. */
async function setControl(el: HTMLElement, action: ActionIR, values: Record<string, unknown>, settle?: SettleOptions) {
  const control = el.matches('input, select, textarea') ? (el as HTMLInputElement) : el.querySelector<HTMLInputElement>('input, select, textarea');
  const type = control instanceof HTMLInputElement ? control.type : '';
  const roleTarget = el.getAttribute('role') ? el : el.querySelector<HTMLElement>('[role="switch"], [role="checkbox"], [role="combobox"], [role="radiogroup"], [role="tablist"], [role="slider"]');
  const role = roleTarget?.getAttribute('role');

  if (type === 'checkbox' || role === 'checkbox' || role === 'switch') {
    const want = values.checked === undefined ? true : Boolean(values.checked);
    const toggleNode = control ?? roleTarget ?? el;
    const now =
      control instanceof HTMLInputElement
        ? control.checked
        : toggleNode.getAttribute('aria-checked') === 'true' || toggleNode.getAttribute('data-state') === 'checked';
    if (now !== want) dispatchPointerActivate(toggleNode);
    return;
  }

  if (type === 'radio') {
    if (!control!.checked) control!.click();
    return;
  }

  const wantedStr = values.value === null || values.value === undefined ? '' : String(values.value);

  // Radix / Headless UI / React Aria / MUI Tabs (`[role="tablist"]` -> `[role="tab"]`)
  if (role === 'tablist' || el.querySelector('[role="tab"]')) {
    const tabs = [...el.querySelectorAll<HTMLElement>('[role="tab"]')];
    const hit =
      tabs.find((t) => norm(t.getAttribute('data-value') ?? t.getAttribute('value')) === norm(wantedStr)) ??
      tabs.find((t) => norm(t.id).endsWith(norm(wantedStr)) && norm(wantedStr).length > 0) ??
      bestOption(tabs, wantedStr);
    if (!hit) throw new ActionError(`"${wantedStr}" is not a tab for ${action.name}. Tabs: ${tabs.map((t) => t.textContent?.trim()).filter(Boolean).join(', ')}`);
    dispatchPointerActivate(hit);
    return;
  }

  // Radix / Headless UI / React Aria / MUI RadioGroup (`[role="radiogroup"]` -> `[role="radio"]` or `input[type="radio"]`)
  if (role === 'radiogroup') {
    const radios = [...el.querySelectorAll<HTMLElement>('[role="radio"], input[type="radio"]')];
    const hit =
      radios.find((r) => norm(r.getAttribute('value') ?? r.getAttribute('data-value')) === norm(wantedStr)) ??
      radios.find((r) => controlNames(r).includes(norm(wantedStr))) ??
      bestOption(radios, wantedStr);
    if (!hit) throw new ActionError(`"${wantedStr}" is not an option for ${action.name}.`);
    dispatchPointerActivate(hit);
    return;
  }

  // Radix / Headless UI / React Aria / MUI portaled Select / Listbox (`button[role="combobox"]` or `[aria-haspopup="listbox"]`)
  const popupTrigger =
    !(control instanceof HTMLInputElement && control.type !== 'hidden') && !(control instanceof HTMLSelectElement)
      ? ([el, roleTarget, el.querySelector<HTMLElement>('[aria-haspopup="listbox"], button[role="combobox"], [role="combobox"]')].find(
          (candidate): candidate is HTMLElement =>
            !!candidate && (candidate.getAttribute('role') === 'combobox' || candidate.getAttribute('aria-haspopup') === 'listbox'),
        ))
      : undefined;
  if (popupTrigger) {
    await openPopup(popupTrigger);
    const deadline = Date.now() + Math.min(settle?.timeoutMs ?? 5000, 1500);
    while (Date.now() < deadline) {
      const options = optionsFor(popupTrigger).filter((o) => o.getAttribute('aria-disabled') !== 'true' && !o.hasAttribute('data-disabled'));
      const match = bestOption(options, wantedStr);
      if (match) {
        pick(match);
        for (let wait = 0; wait < 20 && isOpen(popupTrigger); wait++) await sleep(25);
        if (isOpen(popupTrigger)) throw new ActionError(`Could not choose "${wantedStr}" for ${action.name}.`);
        return;
      }
      await sleep(25);
    }
    const offered = optionsFor(popupTrigger).map((o) => o.textContent?.trim()).filter(Boolean);
    popupTrigger.ownerDocument.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    throw new ActionError(`"${wantedStr}" is not an option for ${action.name}.${offered.length ? ` Options: ${offered.join(', ')}` : ''}`);
  }

  // Radix / React Aria / MUI Slider (`[role="slider"]` without native range input)
  if (role === 'slider' && !control) {
    await moveSlider(roleTarget!, Number(values.value), action.name);
    return;
  }

  if (!control) throw new ActionError(`${action.name} has no control to set on this page.`);
  if (control instanceof HTMLSelectElement && ![...control.options].some((o) => o.value === wantedStr)) {
    throw new ActionError(`"${wantedStr}" is not an option for ${action.name}. Options: ${[...control.options].map((o) => o.value).filter(Boolean).join(', ')}`);
  }
  setNativeValue(control, wantedStr);
}

/** Errors the app's own form shows: aria-invalid fields and error role="alert" banners inside the form. */
function formErrors(form: HTMLFormElement): FieldError[] {
  const consumedAlertIds = new Set<string>();
  const invalidErrors = [...form.querySelectorAll<HTMLElement>('[aria-invalid="true"]')].map((el) => {
    const labelText = (el as HTMLInputElement).labels?.[0]?.textContent?.trim();
    const cleanId = el.id && !/^[:_]r[:_]/i.test(el.id) ? el.id : undefined;
    const field = el.getAttribute('name') ?? cleanId ?? labelText ?? el.id ?? 'field';
    const describedBy = el.getAttribute('aria-describedby');
    const described = describedBy
      ? describedBy
          .split(/\s+/)
          .map((id) => {
            consumedAlertIds.add(id);
            return form.ownerDocument.getElementById(id)?.textContent ?? '';
          })
          .join(' ')
      : '';
    const container = el.closest('label') ?? el.parentElement;
    const message = (described || container?.textContent || 'invalid').replace(/\s+/g, ' ').trim();
    return { field, message };
  });

  const nonErrorTone = /\bbg-(amber|teal|blue|emerald|green)-\d+\b/;
  for (const alertEl of form.querySelectorAll<HTMLElement>('[role="alert"]')) {
    if (isIgnored(alertEl)) continue;
    if (alertEl.id && consumedAlertIds.has(alertEl.id)) continue;
    if (nonErrorTone.test(alertEl.className)) continue;
    const message = (alertEl.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!message) continue;
    if (invalidErrors.some((e) => e.message.includes(message) || message.includes(e.message))) continue;
    invalidErrors.push({ field: alertEl.getAttribute('data-field') ?? 'form', message });
  }

  return invalidErrors;
}

/**
 * Deterministic executor: validates input against the tool schema, resolves the
 * bound element, performs the interaction like a user would, waits for the UI
 * to settle, and reports where the app ended up.
 */
export function createExecutor(options: ExecutorOptions = {}): ActionExecutor {
  return async (action, input, client) => {
    const cleanups: (() => void)[] = [];
    try {
      return await run(action, input, client, options, cleanups);
    } finally {
      for (const cleanup of cleanups) cleanup();
    }
  };
}

async function run(
  action: ActionIR,
  input: Parameters<ActionExecutor>[1],
  client: Parameters<ActionExecutor>[2],
  options: ExecutorOptions,
  cleanups: (() => void)[],
): Promise<ActionResult> {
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

  const leavesPage =
    action.kind === 'navigate' &&
    !!expectedTarget &&
    !matchRoute(expectedTarget.split(/[?#]/)[0]!, startPath) &&
    !(anchor?.target && anchor.target !== '_self') &&
    (!anchor?.href || anchor.origin === doc.defaultView?.location.origin);
  const navigation = watchNavigation(doc, () => leavesPage);
  cleanups.push(navigation.stop);

  let form: HTMLFormElement | null = null;
  let submitBtn: HTMLButtonElement | null = null;
  let wasBtnDisabled = false;
  const unfilled: string[] = [];
  if (action.kind === 'submit') {
    form = el instanceof HTMLFormElement ? el : el.closest('form');
    if (!form) throw new ActionError(`${action.name} has no form on this page.`);
    submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"], button:not([type])');
    wasBtnDisabled = !!(submitBtn && (submitBtn.disabled || submitBtn.getAttribute('aria-busy') === 'true'));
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
  } else if (action.kind === 'navigate' && Object.keys(values).length > 0 && doc.defaultView) {
    const win = doc.defaultView;
    const baseHref = anchor?.getAttribute('href') ?? action.target ?? '/';
    const parsedUrl = new URL(baseHref, win.location.href);
    for (const [qk, qv] of Object.entries(values)) {
      if (qv !== undefined && qv !== null) parsedUrl.searchParams.set(qk, String(qv));
    }
    const nextRel = `${parsedUrl.pathname}${parsedUrl.search}`;
    expectedTarget = parsedUrl.pathname;
    win.history.pushState({}, '', nextRel);
    win.dispatchEvent(new PopStateEvent('popstate'));
    win.dispatchEvent(new Event(LOCATION_EVENT));
  } else {
    wasBtnDisabled = el instanceof HTMLButtonElement && (el.disabled || el.getAttribute('aria-busy') === 'true');
    if (el.hasAttribute('aria-haspopup') && el.getAttribute('aria-haspopup') !== 'dialog' && el.hasAttribute('aria-expanded')) {
      if (isOpen(el)) dispatchPointerActivate(el);
      else await openPopup(el);
    } else if (el.hasAttribute('aria-haspopup') || el.getAttribute('role') === 'menuitem') {
      dispatchPointerActivate(el);
    } else {
      el.click();
    }
  }

  const watchedBtn = submitBtn ?? (el instanceof HTMLButtonElement ? el : null);
  await waitForSettle(doc, options.settle, {
    startUrl,
    hadLoaderBefore,
    navigating: navigation.navigating,
    busyWatch: () =>
      !!(
        (!wasBtnDisabled && watchedBtn?.isConnected && (watchedBtn.disabled || watchedBtn.getAttribute('aria-busy') === 'true')) ||
        (form?.isConnected && form.getAttribute('aria-busy') === 'true')
      ),
  });

  const finalUrl = locationOf(doc);
  const finalPath = doc.defaultView?.location.pathname ?? '/';
  const redirectMeta: { expected?: string; redirected?: string; pending?: true } = {};
  if (expectedTarget && !matchRoute(expectedTarget, finalPath)) {
    redirectMeta.expected = expectedTarget;
    if (action.kind === 'navigate' && finalUrl === startUrl) redirectMeta.pending = true;
    else redirectMeta.redirected = finalUrl;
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
}
