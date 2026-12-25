// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { domConfirm } from '../src/runtime/guardrails';

const ACTION = { id: 'action:x', name: 'x', description: 'X', kind: 'click' as const, bindingId: 'fd-x', inputSchema: { type: 'object' as const, properties: {} }, guardrails: { confirm: true } };

describe('approval dialog while the app has a pop-up open', () => {
  // What modal dialogs of UI libraries do: disable the page behind them, close on outside clicks, hold the focus.
  const seen: string[] = [];
  const log = (e: Event) => seen.push(e.type);
  const types = ['pointerdown', 'mousedown', 'click', 'focusin', 'touchstart'];
  beforeEach(() => {
    seen.length = 0;
    document.body.style.pointerEvents = 'none';
    for (const t of types) document.addEventListener(t, log);
    document.addEventListener('keydown', log, true);
  });
  afterEach(() => {
    document.body.style.pointerEvents = '';
    for (const t of types) document.removeEventListener(t, log);
    document.removeEventListener('keydown', log, true);
  });
  const ask = () => domConfirm()({ action: ACTION, input: {}, message: 'Sure?' });
  const root = () => document.querySelector<HTMLElement>('[data-frontdoor-ui="confirm"]')!;
  const button = (text: string) => [...root().querySelectorAll('button')].find((b) => b.textContent === text)!;

  it('can still be clicked, and the app does not take the click for one outside its pop-up', async () => {
    const answer = ask();
    expect(root().style.pointerEvents).toBe('auto');
    for (const t of ['pointerdown', 'mousedown', 'touchstart']) button('Allow').dispatchEvent(new Event(t, { bubbles: true }));
    button('Allow').click();
    await expect(answer).resolves.toBe(true);
    expect(seen).toEqual([]);
  });

  it('keeps the focus and the Escape key to itself', async () => {
    const field = document.createElement('input');
    document.body.append(field);
    field.focus();
    seen.length = 0;
    const lost: (EventTarget | null)[] = [];
    field.addEventListener('focusout', (e) => lost.push(e.relatedTarget));
    const answer = ask();
    expect(document.activeElement).toBe(button('Deny'));
    expect(lost).toEqual([null]);
    button('Deny').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await expect(answer).resolves.toBe(false);
    // giving the focus back to the app's field is the only thing the app sees
    expect(seen).toEqual(['focusin']);
    expect(document.activeElement).toBe(field);
    field.remove();
  });
});
