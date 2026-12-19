import { diffState, encodeDiff, type CompactOp, type FrontdoorManifest, type JsonValue, type StateNode } from '@front-door/core';
import { matchRoute } from './lifecycle';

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
export function textOf(el: Element | null | undefined, exclude?: Element): string {
  if (!el) return '';
  const parts: string[] = [];
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      n.parentElement?.closest('script, style, template, [hidden], [aria-hidden="true"]') || (exclude && exclude !== el && exclude.contains(n))
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) parts.push(n.nodeValue ?? '');
  return parts.join(' ');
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

    let routeId: string | undefined;
    let params: Record<string, string> = {};
    for (const r of manifest?.routes ?? []) {
      const m = matchRoute(r.path, pathname);
      if (m && (!routeId || !r.path.includes('*'))) {
        routeId = r.id;
        params = m;
        if (!r.path.includes('*')) break;
      }
    }

    const tools: string[] = [];
    const items: Record<string, JsonValue> = {};
    const more: Record<string, JsonValue> = {};
    const disabled: string[] = [];
    const errors: Record<string, JsonValue> = {};
    for (const a of manifest?.actions ?? []) {
      if (a.guardrails.ignore) continue;
      if (a.routeId && a.routeId !== routeId && manifest?.routes.some((r) => r.id === a.routeId)) continue;
      const els = this.visible(`[data-fd-id="${a.bindingId}"]`) as HTMLElement[];
      if (els.length === 0) continue;
      tools.push(a.name);
      if (els.every((el) => (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true')) disabled.push(a.name);
      const keyed = els.map((el) => ({ el, row: el.closest('[data-fd-key]') })).filter((x) => x.row);
      if (keyed.length) {
        items[a.name] = keyed.slice(0, maxItems).map(({ el, row }) => {
          // The trigger's own label ("View details") is the same on every row: leave it out.
          const entry: Record<string, JsonValue> = { key: row!.getAttribute('data-fd-key')!, text: squeeze(textOf(row, el).trim() ? textOf(row, el) : textOf(row), max) };
          const pressed = el.getAttribute('aria-pressed') ?? el.getAttribute('aria-selected') ?? row!.getAttribute('aria-selected');
          if (pressed === 'true') entry.pressed = true;
          return entry;
        });
        if (keyed.length > maxItems) more[a.name] = keyed.length - maxItems;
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
