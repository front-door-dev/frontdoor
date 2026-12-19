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
});
