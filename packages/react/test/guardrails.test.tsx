import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { createExecutor } from '../src/executor';
import { domConfirm, maskValue } from '../src/guardrails';
import { LifecycleManager } from '../src/lifecycle';
import { shopManifest } from './fixtures/manifest';
import { fakeModelContext } from './fake-model-context';

const action = (name: string) => shopManifest.actions.find((a) => a.name === name)!;
const fast = { settle: { quietMs: 20, timeoutMs: 500 } };

function payButton(extra = '') {
  const clicked = vi.fn();
  document.body.innerHTML = `<button data-fd-id="fd-pay001" ${extra}>Pay now</button><button data-fd-id="fd-out001">Sign out</button>`;
  document.querySelector('[data-fd-id="fd-pay001"]')!.addEventListener('click', clicked);
  return clicked;
}

describe('confirm guardrail', () => {
  beforeEach(() => history.replaceState(null, '', '/pay/9'));
  afterEach(() => (document.body.innerHTML = ''));

  it('asks the human in a dialog and only proceeds on Allow', async () => {
    const clicked = payButton();
    const run = createExecutor(fast)(action('pay_now'), {});
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Charge the card?');
    expect(dialog).toHaveTextContent('pay_now');
    expect(document.activeElement).toHaveTextContent('Deny');
    expect(clicked).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await expect(run).resolves.toMatchObject({ ok: true });
    expect(clicked).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('Deny or Escape blocks the action and tells the agent', async () => {
    const clicked = payButton();
    const exec = createExecutor(fast);
    const run1 = exec(action('pay_now'), {});
    fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
    await expect(run1).rejects.toThrow(/user declined/i);
    const run2 = exec(action('pay_now'), {});
    await screen.findByRole('alertdialog');
    fireEvent.keyDown(document, { key: 'Escape' });
    await expect(run2).rejects.toThrow(/user declined/i);
    expect(clicked).not.toHaveBeenCalled();
  });

  it('uses WebMCP client.requestUserInteraction when the browser provides it', async () => {
    const clicked = payButton();
    const confirm = vi.fn(async () => true);
    const client = { requestUserInteraction: vi.fn(async (cb: () => Promise<unknown>) => cb()) };
    await expect(createExecutor({ ...fast, confirm })(action('pay_now'), {}, client)).resolves.toMatchObject({ ok: true });
    expect(client.requestUserInteraction).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ action: expect.objectContaining({ name: 'pay_now' }), message: 'Charge the card?' }));
    expect(clicked).toHaveBeenCalledOnce();
  });

  it('honors a data-frontdoor-confirm attribute present only at runtime', async () => {
    payButton();
    const el = document.querySelector('[data-fd-id="fd-out001"]')!;
    el.setAttribute('data-frontdoor-confirm', 'Really sign out?');
    const confirm = vi.fn(async () => false);
    await expect(createExecutor({ ...fast, confirm })(action('sign_out'), {})).rejects.toThrow(/declined/);
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'Really sign out?' }));
  });

  it('masks sensitive values in the confirmation summary', async () => {
    expect(maskValue('cardNumber', '4242424242424242')).toBe('•••• 4242');
    expect(maskValue('cvc', '123')).toBe('•••');
    expect(maskValue('password', 'hunter2')).toBe('•••');
    expect(maskValue('email', 'a@b.co')).toBe('a@b.co');
    const p = domConfirm(document)({ action: action('find'), input: { query: 'boots', cardNumber: '4242424242424242' }, message: 'Go?' });
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('•••• 4242');
    expect(dialog).not.toHaveTextContent('4242424242424242');
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await expect(p).resolves.toBe(false);
  });

  it('constrains dialog width, text wrapping, and button wrapping for narrow mobile screens', async () => {
    const longAction = {
      ...action('pay_now'),
      name: 'confirm_and_pay_booking_checkout_action',
      description: 'Click "Confirm and pay" on /checkout/:flightId/very/long/unbreakable/route/path',
    };
    const p = domConfirm(document)({
      action: longAction,
      input: { reference: 'VERYLONGUNBREAKABLETOKENVALUE1234567890ABCDEF' },
      message: 'Pay for this booking?',
    });
    const dialog = await screen.findByRole('alertdialog');
    expect(['0', '0px']).toContain(dialog.style.minWidth);
    expect(dialog.style.boxSizing).toBe('border-box');
    expect(dialog.style.overflowWrap).toBe('anywhere');
    const allow = screen.getByRole('button', { name: 'Allow' });
    expect(allow.parentElement!.style.flexWrap).toBe('wrap');
    fireEvent.click(allow);
    await expect(p).resolves.toBe(true);
  });
});

describe('ignore guardrail', () => {
  beforeEach(() => history.replaceState(null, '', '/'));

  it('never executes or registers elements inside [data-frontdoor-ignore]', async () => {
    document.body.innerHTML = `<div data-frontdoor-ignore><button data-fd-id="fd-out001">Sign out</button></div>`;
    await expect(createExecutor(fast)(action('sign_out'), {})).rejects.toThrow(/not available/);
    const mc = fakeModelContext();
    const m = new LifecycleManager({ manifest: shopManifest, modelContext: mc, execute: vi.fn() });
    m.start();
    expect(mc.names()).toEqual([]);
    document.querySelector('[data-frontdoor-ignore]')!.removeAttribute('data-frontdoor-ignore');
    await waitFor(() => expect(mc.names()).toEqual(['sign_out']));
    m.stop();
  });
});
