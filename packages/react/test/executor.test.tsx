import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { createExecutor } from '../src/executor';
import { shopManifest } from './fixtures/manifest';

const action = (name: string) => shopManifest.actions.find((a) => a.name === name)!;

const findSchema = z.object({
  query: z.string().min(2, 'Too short'),
  size: z.enum(['s', 'm', 'l']).optional(),
  express: z.boolean().optional(),
  qty: z.coerce.number().int().min(1).optional(),
});

function FindForm({ onFind }: { onFind: (v: z.infer<typeof findSchema>) => void }) {
  const { register, handleSubmit, formState } = useForm({ resolver: zodResolver(findSchema) });
  return (
    <form data-fd-id="fd-find01" onSubmit={handleSubmit((v) => onFind(v as z.infer<typeof findSchema>))}>
      <label>
        Query
        <input {...register('query')} aria-invalid={!!formState.errors.query} />
        {formState.errors.query && <span>{formState.errors.query.message}</span>}
      </label>
      <select {...register('size')} defaultValue="">
        <option value="">-</option>
        <option value="s">S</option>
        <option value="m">M</option>
        <option value="l">L</option>
      </select>
      <input type="checkbox" {...register('express')} />
      <input type="number" {...register('qty')} />
      <button type="submit">Find</button>
    </form>
  );
}

function Items() {
  const [opened, setOpened] = useState('none');
  const [late, setLate] = useState('');
  return (
    <>
      <ul>
        {['boots', 'hat'].map((k) => (
          <li key={k} data-fd-key={k}>
            <button
              data-fd-id="fd-open01"
              onClick={() => {
                setOpened(k);
                setTimeout(() => setLate(`loaded ${k}`), 20);
              }}
            >
              Open item
            </button>
          </li>
        ))}
      </ul>
      <p>opened {opened}</p>
      <p>{late}</p>
    </>
  );
}

describe('createExecutor', () => {
  const execute = createExecutor({ settle: { quietMs: 60, timeoutMs: 2000 } });
  // The executor runs like a browser user: no React act() scope holding back DOM updates.
  const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  beforeEach(() => {
    history.replaceState(null, '', '/');
    g.IS_REACT_ACT_ENVIRONMENT = false;
  });
  afterEach(() => {
    g.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useRealTimers();
  });

  it('fills a React Hook Form form by field name and submits it', async () => {
    const onFind = vi.fn();
    render(<FindForm onFind={onFind} />);
    const result: unknown = await execute(action('find'), { query: 'red boots', size: 'm', express: true, qty: 2 });
    expect(onFind).toHaveBeenCalledWith({ query: 'red boots', size: 'm', express: true, qty: 2 });
    expect(result).toMatchObject({ ok: true, action: 'find', url: '/' });
  });

  it('surfaces UI validation errors from aria-invalid fields', async () => {
    const onFind = vi.fn();
    render(<FindForm onFind={onFind} />);
    const loose = { ...action('find'), inputSchema: { type: 'object' as const, properties: { query: { type: 'string' as const } } } };
    const result: unknown = await execute(loose, { query: 'a' });
    expect(onFind).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, errors: [{ field: 'query', message: expect.stringContaining('Too short') }] });
  });

  it('rejects input that violates the tool schema before touching the UI', async () => {
    const onFind = vi.fn();
    render(<FindForm onFind={onFind} />);
    await expect(execute(action('find'), { query: 5 })).rejects.toThrow(/query: must be string/);
    expect(onFind).not.toHaveBeenCalled();
  });

  it('clicks the list item selected by key and waits for the UI to settle', async () => {
    render(<Items />);
    // Generous quiet window: the late update lands 20ms after the click, even on a loaded CI box.
    const patient = createExecutor({ settle: { quietMs: 250, timeoutMs: 2000 } });
    const result: unknown = await patient(action('open_item'), { key: 'hat' });
    expect(screen.getByText('opened hat')).toBeInTheDocument();
    expect(screen.getByText('loaded hat')).toBeInTheDocument();
    expect(result).toMatchObject({ ok: true, action: 'open_item' });
  });

  it('explains when the element or list item is not on the page', async () => {
    render(<Items />);
    await expect(execute(action('pay_now'), {})).rejects.toThrow(/pay_now is not available on this page/);
    await expect(execute(action('open_item'), { key: 'boots' })).resolves.toMatchObject({ ok: true });
    const loose = { ...action('open_item'), inputSchema: { type: 'object' as const, properties: { key: { type: 'string' as const } } } };
    await expect(execute(loose, { key: 'scarf' })).rejects.toThrow(/No "open_item" item with key "scarf". Available keys: boots, hat/);
  });

  it('reports expected and redirected paths when navigation lands on a login redirect', async () => {
    const navAction = {
      id: 'action:go_to_my_trips',
      name: 'go_to_my_trips',
      description: 'Navigate to My Trips',
      kind: 'navigate' as const,
      bindingId: 'fd-trips',
      target: '/trips',
      inputSchema: { type: 'object' as const, properties: {} },
      guardrails: { confirm: false },
    };
    render(
      <a
        href="/trips"
        data-fd-id="fd-trips"
        onClick={(e) => {
          e.preventDefault();
          history.pushState(null, '', '/login?next=%2Ftrips');
        }}
      >
        My trips
      </a>,
    );
    const res = await execute(navAction, {});
    expect(res).toMatchObject({
      ok: true,
      action: 'go_to_my_trips',
      url: '/login?next=%2Ftrips',
      expected: '/trips',
      redirected: '/login?next=%2Ftrips',
    });
  });

  it('waits for an in-flight async fetch mutation to finish navigating before capturing result.url', async () => {
    const origFetch = window.fetch;
    window.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(() => resolve(new Response(JSON.stringify({ id: '7BKBKF' }), { status: 200 })), 160);
        }),
    );
    try {
      const submitAction = {
        id: 'action:sign_in',
        name: 'sign_in',
        description: 'Sign in',
        kind: 'submit' as const,
        bindingId: 'fd-signin',
        inputSchema: { type: 'object' as const, properties: { email: { type: 'string' as const } } },
        guardrails: { confirm: false },
      };
      render(
        <form
          data-fd-id="fd-signin"
          onSubmit={(e) => {
            e.preventDefault();
            void window.fetch('/api/login').then(() => {
              history.pushState(null, '', '/trips');
            });
          }}
        >
          <input name="email" defaultValue="" />
          <button type="submit">Sign in</button>
        </form>,
      );
      history.replaceState(null, '', '/login?next=/trips');
      const fastQuiet = createExecutor({ settle: { quietMs: 50, timeoutMs: 2000 } });
      const res = await fastQuiet(submitAction, { email: 'demo@wayfare.test' });
      expect(res).toMatchObject({ ok: true, action: 'sign_in', url: '/trips' });
    } finally {
      window.fetch = origFetch;
    }
  });

  it('fills plain controlled forms (unnamed inputs, selects, search comboboxes, and popover steppers)', async () => {
    let submitted: Record<string, unknown> | undefined;
    function PlainCheckout() {
      const [email, setEmail] = useState('');
      const [country, setCountry] = useState('Israel');
      const [adults, setAdults] = useState(1);
      const [open, setOpen] = useState(false);
      return (
        <form
          data-fd-id="fd-plain"
          onSubmit={(e) => {
            e.preventDefault();
            submitted = { email, country, adults };
          }}
        >
          <label htmlFor="em">Email</label>
          <input id="em" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <label htmlFor="co">Country</label>
          <select id="co" value={country} onChange={(e) => setCountry(e.target.value)}>
            <option value="Israel">Israel</option>
            <option value="France">France</option>
          </select>
          <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            Travelers
          </button>
          {open && (
            <div role="dialog" aria-label="Travelers">
              <div>
                <button type="button" aria-label="Decrease adults" onClick={() => setAdults((a) => a - 1)}>-</button>
                <span aria-live="polite">{adults}</span>
                <button type="button" aria-label="Increase adults" onClick={() => setAdults((a) => a + 1)}>+</button>
              </div>
            </div>
          )}
          <button type="submit">Place order</button>
        </form>
      );
    }
    render(<PlainCheckout />);
    const plainAction = {
      id: 'action:place_order',
      name: 'place_order',
      description: 'Place order',
      kind: 'submit' as const,
      bindingId: 'fd-plain',
      inputSchema: {
        type: 'object' as const,
        properties: {
          email: { type: 'string' as const },
          country: { type: 'string' as const },
          adults: { type: 'number' as const },
        },
      },
      guardrails: { confirm: false },
    };
    const res = await execute(plainAction, { email: 'dana@example.com', country: 'France', adults: 3 });
    expect(res).toMatchObject({ ok: true, action: 'place_order' });
    expect(submitted).toEqual({ email: 'dana@example.com', country: 'France', adults: 3 });
  });
});

describe('menu triggers', () => {
  const run = createExecutor({ settle: { quietMs: 20, timeoutMs: 500 } });
  const open = { ...action('open_item'), inputSchema: { type: 'object' as const, properties: {} } };

  it('opens a menu that listens for pointerdown instead of click', async () => {
    // jsdom has no PointerEvent
    vi.stubGlobal('PointerEvent', class extends MouseEvent {});
    const seen: string[] = [];
    render(
      <button data-fd-id="fd-open01" aria-haspopup="menu" onPointerDown={(e) => e.button === 0 && !e.ctrlKey && seen.push('down')} onClick={() => seen.push('click')}>
        More
      </button>,
    );
    await run(open, {});
    vi.unstubAllGlobals();
    expect(seen).toEqual(['down', 'click']);
  });

  it('sends plain buttons only a click', async () => {
    const seen: string[] = [];
    render(
      <button data-fd-id="fd-open01" onPointerDown={() => seen.push('down')} onClick={() => seen.push('click')}>
        Go
      </button>,
    );
    await run(open, {});
    expect(seen).toEqual(['click']);
  });
});

describe('slow pages', () => {
  const run = createExecutor({ settle: { quietMs: 30, timeoutMs: 1500 } });
  const link = {
    id: 'action:go_to_reports',
    name: 'go_to_reports',
    description: 'Go to Reports',
    kind: 'navigate' as const,
    bindingId: 'fd-reports',
    target: '/reports',
    inputSchema: { type: 'object' as const, properties: {} },
    guardrails: { confirm: false },
  };
  const Reports = ({ land }: { land?: number }) => (
    <a
      href="/reports"
      data-fd-id="fd-reports"
      onClick={(e) => {
        e.preventDefault();
        if (land !== undefined) setTimeout(() => history.pushState(null, '', '/reports'), land);
      }}
    >
      Reports
    </a>
  );
  beforeEach(() => history.pushState(null, '', '/start'));

  it('waits for a router that loads data before it changes the page', async () => {
    render(<Reports land={400} />);
    const res = await run(link, {});
    expect(res).toMatchObject({ ok: true, url: '/reports' });
    expect(res).not.toHaveProperty('redirected');
  });

  it('says the page has not changed instead of reporting a redirect', async () => {
    render(<Reports />);
    const res = await run(link, {});
    expect(res).toMatchObject({ url: '/start', expected: '/reports', pending: true });
    expect(res).not.toHaveProperty('redirected');
  });

  it('waits for XMLHttpRequest calls (axios) as it does for fetch', async () => {
    // earlier runs already track the real send(); start from an untracked one
    const proto = XMLHttpRequest.prototype as XMLHttpRequest & { [k: symbol]: unknown };
    const wrapped = Symbol.for('frontdoor.xhr.wrapped');
    delete proto[wrapped];
    const send = vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(function (this: XMLHttpRequest) {
      setTimeout(() => {
        history.pushState(null, '', '/saved');
        this.dispatchEvent(new ProgressEvent('loadend'));
      }, 250);
    });
    try {
      render(<button data-fd-id="fd-open01" onClick={() => new XMLHttpRequest().send()}>Save</button>);
      const res = await run({ ...action('open_item'), inputSchema: { type: 'object', properties: {} } }, {});
      expect(res).toMatchObject({ url: '/saved' });
    } finally {
      send.mockRestore();
      delete proto[wrapped];
    }
  });
});
