import { diffState, encodeDiff, type ActionIR, type CompactOp, type FrontdoorManifest, type JsonValue, type StateNode } from '@front-door/core';
import { findRoute } from './lifecycle';

export interface StateTrackerOptions {
  manifest: () => FrontdoorManifest | undefined;
  document?: Document;
  /** Max list items reported per tool (the rest are counted in `data.more`). Default 20. */
  maxItems?: number;
  /** Max characters per text field. Default 140. */
  maxText?: number;
}

const squeeze = (s: string | null | undefined, max: number) => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** Visible-ish text with spaces between elements (textContent glues `<b>$80</b><button>` together). */
export function textOf(el: Element | null | undefined, exclude?: Element | ReadonlySet<Element>): string {
  if (!el) return '';
  const excluded = exclude instanceof Set ? exclude : exclude ? new Set([exclude]) : undefined;
  const isExcluded = (node: Node): boolean => {
    if (!excluded) return false;
    for (const ex of excluded) {
      if (ex !== el && (ex === node || ex.contains(node))) return true;
    }
    return false;
  };
  const parts: string[] = [];
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      if (n.nodeType === Node.ELEMENT_NODE) {
        const elem = n as Element;
        if (elem.matches('script, style, template, [hidden], [aria-hidden="true"], [data-frontdoor-ignore]') || isExcluded(elem)) {
          return NodeFilter.FILTER_REJECT;
        }
        // Empty visual swatches/badges (e.g. `<span title="Black" />`) carry their label in `title`.
        if (elem.children.length === 0 && !(elem.textContent ?? '').trim()) {
          const title = elem.getAttribute('title');
          if (title?.trim()) parts.push(title);
        }
        return NodeFilter.FILTER_SKIP;
      }
      const p = n.parentElement;
      if (!p || p.closest('script, style, template, [hidden], [aria-hidden="true"], [data-frontdoor-ignore]') || isExcluded(n)) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) parts.push(n.nodeValue ?? '');
  return parts.join(' ');
}

const KIND_ORDER: Record<ActionIR['kind'], number> = { navigate: 0, click: 1, input: 2, submit: 3 };
const STOP_CLIMB_SELECTOR = 'body, main, section, nav, header, footer, form, ul, ol, table, tbody';
const GENERIC_ACTION_LABEL = /^(view|open|select|choose|edit|delete|remove|cancel|details|more|go|continue)\b/i;

const cssEscape = (s: string) =>
  typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&');

function associatedLabel(doc: Document, el: HTMLElement): Element | null {
  const wrapping = el.closest('label');
  if (wrapping) return wrapping;
  if (el.id) {
    const explicit = doc.querySelector(`label[for="${cssEscape(el.id)}"]`);
    if (explicit) return explicit;
  }
  return null;
}

function resolveRowContainer(doc: Document, el: HTMLElement, keyEl: Element, keyVal: string, peerEls: HTMLElement[]): Element {
  const role = el.getAttribute('role');
  if (el.matches('input[type="checkbox"], input[type="radio"]') || role === 'checkbox' || role === 'radio' || role === 'switch') {
    const lbl = associatedLabel(doc, el);
    if (lbl && textOf(lbl, el).trim()) return lbl;
  }

  const containsOtherPeer = (container: Element): boolean =>
    peerEls.some((other) => other !== el && container.contains(other) && other.closest('[data-fd-key]')?.getAttribute('data-fd-key') !== keyVal);

  if (keyEl !== el && textOf(keyEl, el).trim()) return keyEl;

  const semantic = el.closest('li, tr, article, [role="listitem"], [role="row"]');
  if (semantic && !containsOtherPeer(semantic)) return semantic;

  for (let anc = el.parentElement; anc && !anc.matches(STOP_CLIMB_SELECTOR); anc = anc.parentElement) {
    if (containsOtherPeer(anc)) break;
    if (anc.querySelector('h1, [role="tablist"]')) break;
    const keyedChildren = [...anc.children].filter((ch) => {
      const k = ch.getAttribute('data-fd-key') ?? ch.querySelector('[data-fd-key]')?.getAttribute('data-fd-key');
      return k != null && k !== keyVal;
    });
    if (keyedChildren.length > 0) break;

    const actionControls = new Set<Element>([...anc.querySelectorAll('button, [role="button"], a[data-fd-id], input')]);
    actionControls.add(el);
    if (textOf(anc, actionControls).trim()) return anc;
  }

  return associatedLabel(doc, el) ?? keyEl;
}

function computeRowText(row: Element, el: HTMLElement, allKeyed: { el: HTMLElement; row: Element }[], actionName: string, max: number): string {
  const ownText = textOf(el).replace(/\s+/g, ' ').trim();
  const peerTexts = allKeyed.map((x) => textOf(x.el).replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean);
  const repeatedTrigger = allKeyed.length >= 2 && new Set(peerTexts).size <= 1;
  const actionWords = actionName.replace(/^(go_to|select|choose|open|toggle)_/, '').replace(/_\d+$/, '').replace(/_/g, ' ');
  const isBoilerplateTrigger =
    repeatedTrigger ||
    (ownText.length > 0 && (ownText.toLowerCase() === actionWords || GENERIC_ACTION_LABEL.test(ownText)));

  const exclusions = new Set<Element>();
  if (isBoilerplateTrigger && row !== el) exclusions.add(el);
  for (const ctrl of row.querySelectorAll('button, [role="button"]')) {
    if (ctrl !== el) exclusions.add(ctrl);
  }

  const stripped = squeeze(textOf(row, exclusions), max);
  if (stripped) return stripped;
  const fallback = squeeze(textOf(row), max);
  if (fallback) return fallback;
  return squeeze(el.getAttribute('aria-label') ?? el.getAttribute('title') ?? '', max);
}

/**
 * Compact, agent-oriented page state (route, live tools, headings, messages,
 * keyed list items, disabled tools, form errors, opt-in app state) and minimal
 * diffs between reads — the token-cheap alternative to re-reading the DOM.
 */
export class StateTracker {
  private baseline: StateNode | undefined;
  private readonly doc: Document;

  constructor(private readonly options: StateTrackerOptions) {
    this.doc = options.document ?? document;
  }

  private visible(selector: string): Element[] {
    return [...this.doc.querySelectorAll(selector)].filter((el) => !el.closest('[data-frontdoor-ignore]'));
  }

  snapshot(): StateNode {
    const manifest = this.options.manifest();
    const max = this.options.maxText ?? 140;
    const maxItems = this.options.maxItems ?? 20;
    const loc = this.doc.defaultView?.location;
    const pathname = loc?.pathname ?? '/';
    const query = Object.fromEntries(new URLSearchParams(loc?.search ?? ''));

    const current = findRoute(manifest?.routes ?? [], pathname);
    const routeId = current?.route.id;
    const params = current?.params ?? {};

    const tools: string[] = [];
    const items: Record<string, JsonValue> = {};
    const more: Record<string, JsonValue> = {};
    const disabled: string[] = [];
    const errors: Record<string, JsonValue> = {};
    const orderedActions = [...(manifest?.actions ?? [])].sort(
      (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name),
    );
    const describedRowKeys = new Map<Element, Set<string>>();

    for (const a of orderedActions) {
      if (a.guardrails.ignore) continue;
      if (a.routeId && a.routeId !== routeId && manifest?.routes.some((r) => r.id === a.routeId)) continue;
      const els = this.visible(`[data-fd-id="${a.bindingId}"]`) as HTMLElement[];
      if (els.length === 0) continue;
      tools.push(a.name);
      if (els.every((el) => (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true')) disabled.push(a.name);

      const rawKeyed = els
        .map((el) => ({ el, keyEl: el.closest('[data-fd-key]') }))
        .filter((x): x is { el: HTMLElement; keyEl: Element } => !!x.keyEl)
        .map(({ el, keyEl }) => {
          const key = keyEl.getAttribute('data-fd-key')!;
          const row = resolveRowContainer(this.doc, el, keyEl, key, els);
          return { el, keyEl, key, row };
        });

      if (rawKeyed.length) {
        // Deduplicate entries with the same key within a single tool (e.g. card image link + title link).
        const byKey = new Map<string, { el: HTMLElement; row: Element; text: string; pressed: boolean }>();
        for (const { el, key, row } of rawKeyed) {
          const text = computeRowText(row, el, rawKeyed, a.name, max);
          const pressedAttr =
            el.getAttribute('aria-pressed') ??
            el.getAttribute('aria-selected') ??
            (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio') ? String(el.checked) : null) ??
            row.getAttribute('aria-selected');
          const pressed = pressedAttr === 'true';
          const prev = byKey.get(key);
          if (!prev || (!prev.text && text) || (text.length > prev.text.length && prev.text === squeeze(textOf(prev.el), max))) {
            byKey.set(key, { el, row, text, pressed: pressed || (prev?.pressed ?? false) });
          } else if (pressed) {
            prev.pressed = true;
          }
        }

        const uniqueEntries = [...byKey.entries()];
        items[a.name] = uniqueEntries.slice(0, maxItems).map(([key, { el, row, text, pressed }]) => {
          let rowKeys = describedRowKeys.get(row);
          const alreadyDescribedOnSharedRow = row !== el && !!rowKeys?.has(key);
          if (row !== el && text) {
            if (!rowKeys) {
              rowKeys = new Set();
              describedRowKeys.set(row, rowKeys);
            }
            rowKeys.add(key);
          }
          const entry: Record<string, JsonValue> = alreadyDescribedOnSharedRow ? { key } : { key, text };
          if (pressed) entry.pressed = true;
          return entry;
        });
        if (uniqueEntries.length > maxItems) more[a.name] = uniqueEntries.length - maxItems;
      }

      if (a.kind === 'submit') {
        const form = els[0]!.closest('form') ?? els[0]!;
        const bad = [...form.querySelectorAll('[aria-invalid="true"]')].map((f) => squeeze(textOf(f.closest('label') ?? f.parentElement) || f.getAttribute('name'), max));
        if (bad.length) errors[a.name] = bad;
      }
    }
    tools.sort();

    const data: Record<string, JsonValue> = {};
    if (this.doc.title) data.title = squeeze(this.doc.title, max);
    if (routeId) data.routeId = routeId;
    const headings = this.visible('h1, h2').map((h) => squeeze(textOf(h), max)).filter(Boolean).slice(0, 8);
    if (headings.length) data.headings = headings;
    const messages = this.visible('[role="alert"], [role="status"], [aria-live="polite"], [aria-live="assertive"]')
      .filter((m) => {
        if (m.getAttribute('role') === 'alert') return true;
        const raw = textOf(m).trim();
        return !/^[+-]?\d+(\.\d+)?$/.test(raw);
      })
      .map((m) => squeeze(textOf(m), max))
      .filter(Boolean);
    if (messages.length) data.messages = [...new Set(messages)];
    const dialog = this.visible('[role="dialog"], [role="alertdialog"]')[0];
    if (dialog) {
      const labelId = dialog.getAttribute('aria-labelledby');
      data.dialog = squeeze(dialog.getAttribute('aria-label') ?? (labelId ? this.doc.getElementById(labelId)?.textContent : null) ?? 'open', max);
    }
    if (Object.keys(items).length) data.items = items;
    if (Object.keys(more).length) data.more = more;
    if (disabled.length) data.disabled = disabled.sort();
    if (Object.keys(errors).length) data.errors = errors;
    const appState: Record<string, JsonValue> = {};
    for (const el of this.visible('[data-frontdoor-state]')) {
      const value = el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement ? el.value : el.textContent;
      appState[el.getAttribute('data-frontdoor-state')!] = squeeze(value, max);
    }
    if (Object.keys(appState).length) data.state = appState;

    return { route: { path: pathname, params, query }, tools, data };
  }

  /** Full state; becomes the baseline for the next diff. */
  current(): StateNode {
    this.baseline = this.snapshot();
    return this.baseline;
  }

  /** Compact ops (`[op, pointer, value?]`) since the last read; advances the baseline. */
  diff(): CompactOp[] {
    const next = this.snapshot();
    if (!this.baseline) {
      this.baseline = next;
      return [['~', '', next as unknown as JsonValue]];
    }
    const ops = JSON.parse(encodeDiff(diffState(this.baseline as unknown as JsonValue, next as unknown as JsonValue))) as CompactOp[];
    this.baseline = next;
    return ops;
  }
}
