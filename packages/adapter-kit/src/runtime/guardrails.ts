import type { ActionIR } from '@front-door/core';

export interface ConfirmRequest {
  action: ActionIR;
  input: Record<string, unknown>;
  message: string;
}

/** Ask the human; resolve true to allow the agent's action. */
export type ConfirmFn = (request: ConfirmRequest) => Promise<boolean>;

const SENSITIVE = /card|cvc|cvv|pan\b|password|passcode|pin\b|secret|token|ssn|iban|account/i;

/** Whether a field/input name holds sensitive credentials or payment data. */
export const isSensitiveFieldName = (name: string): boolean => SENSITIVE.test(name);

/** Mask values that should never be echoed back on screen in full. */
export function maskValue(name: string, value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (!isSensitiveFieldName(name)) return text;
  const digits = text.replace(/\D/g, '');
  return /card|pan\b|iban|account/i.test(name) && digits.length >= 8 ? `•••• ${digits.slice(-4)}` : '•••';
}

let dialogSeq = 0;

/** Events that make an open pop-up of the app close itself or take the focus back when they come from outside it. */
const OUTSIDE_EVENTS = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'click', 'focusin', 'focusout'];

/**
 * Built-in confirmation: an accessible alertdialog rendered outside the app's
 * own tree. Deny has focus; Escape denies. It is marked data-frontdoor-ignore so
 * agents can never approve their own actions.
 */
export function domConfirm(doc: Document = document): ConfirmFn {
  return ({ action, input, message }) =>
    new Promise<boolean>((resolve) => {
      const id = `fd-confirm-${++dialogSeq}`;
      const root = doc.createElement('div');
      root.setAttribute('data-frontdoor-ignore', '');
      root.setAttribute('data-frontdoor-ui', 'confirm');
      root.style.cssText =
        'position:fixed;inset:0;z-index:2147483647;pointer-events:auto;display:grid;place-items:center;padding:16px;box-sizing:border-box;overflow-y:auto;background:rgba(15,23,42,.45);font:14px/1.45 system-ui,sans-serif';

      // An app pop-up may be open: it disables the page behind it and watches the document for clicks outside.
      for (const type of OUTSIDE_EVENTS) root.addEventListener(type, (e) => e.stopPropagation());

      const box = doc.createElement('div');
      box.setAttribute('role', 'alertdialog');
      box.setAttribute('aria-modal', 'true');
      box.setAttribute('aria-labelledby', `${id}-title`);
      box.setAttribute('aria-describedby', `${id}-desc`);
      box.style.cssText =
        'background:#fff;color:#0f172a;max-width:420px;width:100%;min-width:0;box-sizing:border-box;overflow-wrap:anywhere;word-break:break-word;border-radius:12px;padding:20px;box-shadow:0 20px 50px rgba(0,0,0,.3)';

      const title = doc.createElement('h2');
      title.id = `${id}-title`;
      title.textContent = 'Allow AI agent action?';
      title.style.cssText = 'margin:0 0 8px;font-size:17px';

      const desc = doc.createElement('div');
      desc.id = `${id}-desc`;
      const msg = doc.createElement('p');
      msg.style.cssText = 'margin:0 0 8px;font-weight:600';
      msg.textContent = message;
      const what = doc.createElement('p');
      what.style.cssText = 'margin:0 0 8px;color:#475569';
      what.textContent = `An AI agent wants to run "${action.name}": ${action.description}`;
      desc.append(msg, what);

      const entries = Object.entries(input).filter(([, v]) => v !== undefined);
      if (entries.length) {
        const dl = doc.createElement('dl');
        dl.style.cssText = 'margin:0 0 12px;display:grid;grid-template-columns:minmax(0,auto) minmax(0,1fr);gap:2px 12px;color:#334155';
        for (const [k, v] of entries) {
          const dt = doc.createElement('dt');
          dt.style.cssText = 'min-width:0;overflow-wrap:anywhere';
          dt.textContent = k;
          const dd = doc.createElement('dd');
          dd.style.cssText = 'margin:0;min-width:0;overflow-wrap:anywhere';
          dd.textContent = maskValue(k, v);
          dl.append(dt, dd);
        }
        desc.append(dl);
      }

      const row = doc.createElement('div');
      row.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end';
      const deny = doc.createElement('button');
      deny.type = 'button';
      deny.textContent = 'Deny';
      const allow = doc.createElement('button');
      allow.type = 'button';
      allow.textContent = 'Allow';
      allow.style.cssText = 'background:#0f172a;color:#fff;border:0;border-radius:6px;padding:6px 14px;box-sizing:border-box;max-width:100%';
      deny.style.cssText = 'background:#fff;border:1px solid #cbd5e1;border-radius:6px;padding:6px 14px;box-sizing:border-box;max-width:100%';
      row.append(deny, allow);

      box.append(title, desc, row);
      root.append(box);
      doc.body.append(root);
      const previous = doc.activeElement as HTMLElement | null;
      // Blur first: a focus trap pulls the focus back when it sees where it went.
      previous?.blur?.();
      deny.focus();

      const finish = (ok: boolean) => {
        keys.removeEventListener('keydown', onKey as EventListener, true);
        root.remove();
        previous?.focus?.();
        resolve(ok);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          finish(false);
        }
      };
      // On the window, to be asked before the app's own Escape handling.
      const keys: Window | Document = doc.defaultView ?? doc;
      keys.addEventListener('keydown', onKey as EventListener, true);
      deny.addEventListener('click', () => finish(false));
      allow.addEventListener('click', () => finish(true));
    });
}

/** Is the element (or an ancestor) excluded from agents? */
export const isIgnored = (el: Element) => !!el.closest('[data-frontdoor-ignore]');
