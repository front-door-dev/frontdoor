import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import type { ActionIR, FrontdoorManifest } from '@front-door/core';
import { createExecutor } from '../src/executor';
import { FrontdoorProvider } from '../src/provider';

const execute = createExecutor({ settle: { quietMs: 40, timeoutMs: 2000 } });

const tool = (name: string, kind: ActionIR['kind'], bindingId: string, inputSchema: ActionIR['inputSchema'] = { type: 'object', properties: {} }): ActionIR => ({
  id: `action:${name}`,
  name,
  description: name,
  kind,
  bindingId,
  inputSchema,
  guardrails: { confirm: false },
});

afterEach(() => vi.restoreAllMocks());

describe('input tools (onChange controls)', () => {
  function Filters({ onChange }: { onChange: (s: object) => void }) {
    const [s, set] = useState({ nonstop: false, stops: 'any', max: 500, sort: 'best' });
    useEffect(() => {
      onChange(s);
    }, [s]);
    return (
      <aside>
        <label>
          <input data-fd-id="fd-nonst" type="checkbox" checked={s.nonstop} onChange={(e) => set({ ...s, nonstop: e.target.checked })} />
          Nonstop
        </label>
        {['any', '0', '1'].map((v) => (
          <label key={v} data-fd-key={v}>
            <input data-fd-id="fd-stops" type="radio" name="stops" checked={s.stops === v} onChange={() => set({ ...s, stops: v })} />
            {v}
          </label>
        ))}
        <input data-fd-id="fd-price" type="range" min={0} max={2000} value={s.max} onChange={(e) => set({ ...s, max: Number(e.target.value) })} />
        <select data-fd-id="fd-sortb" value={s.sort} onChange={(e) => set({ ...s, sort: e.target.value })}>
          <option value="best">Best</option>
          <option value="cheapest">Cheapest</option>
        </select>
      </aside>
    );
  }

  it('checks, chooses and sets values the way a user would', async () => {
    let state: Record<string, unknown> = {};
    render(<Filters onChange={(s) => (state = s as Record<string, unknown>)} />);
    const checkbox = tool('toggle_nonstop', 'input', 'fd-nonst', { type: 'object', properties: { checked: { type: 'boolean' } }, required: ['checked'] });
    await execute(checkbox, { checked: true });
    expect(state.nonstop).toBe(true);
    await execute(checkbox, { checked: true }); // already checked: stays checked
    expect(state.nonstop).toBe(true);
    await execute(checkbox, { checked: false });
    expect(state.nonstop).toBe(false);

    await execute(tool('choose_stops', 'input', 'fd-stops', { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] }), { key: '0' });
    expect(state.stops).toBe('0');

    await execute(tool('set_maximum_price', 'input', 'fd-price', { type: 'object', properties: { value: { type: 'number' } }, required: ['value'] }), { value: 900 });
    expect(state.max).toBe(900);

    const sort = tool('set_sort_by', 'input', 'fd-sortb', { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] });
    await execute(sort, { value: 'cheapest' });
    expect(state.sort).toBe('cheapest');
    await expect(execute(sort, { value: 'fastest' })).rejects.toThrow(/not an option.*best, cheapest/);
  });
});

describe('custom form controls (Controller + typeahead)', () => {
  function Airport({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
    const [text, setText] = useState(value ?? '');
    const [options, setOptions] = useState<string[]>([]);
    useEffect(() => {
      if (!text) return;
      const t = setTimeout(() => setOptions(['TLV', 'JFK', 'LHR'].filter((c) => c.toLowerCase().startsWith(text.toLowerCase().slice(0, 1)))), 120); // debounced lookup
      return () => clearTimeout(t);
    }, [text]);
    return (
      <div>
        <label htmlFor={`ap-${label}`}>{label}</label>
        <input id={`ap-${label}`} role="combobox" aria-expanded={options.length > 0} value={text} onChange={(e) => setText(e.target.value)} />
        {options.length > 0 && (
          <ul role="listbox">
            {options.map((c) => (
              <li key={c} role="option" onMouseDown={() => (onChange(c), setText(c), setOptions([]))}>
                {c} airport
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  function Search({ onSearch }: { onSearch: (v: { from: string; to: string }) => void }) {
    const { control, handleSubmit } = useForm<{ from: string; to: string }>({ defaultValues: { from: '', to: '' } });
    return (
      <form data-fd-id="fd-searc" onSubmit={handleSubmit(onSearch)}>
        <Controller control={control} name="from" render={({ field }) => <Airport label="From" value={field.value} onChange={field.onChange} />} />
        <Controller control={control} name="to" render={({ field }) => <Airport label="To" value={field.value} onChange={field.onChange} />} />
        <button type="submit">Search</button>
      </form>
    );
  }

  it('fills a field that has no named input by typing into its labelled combobox and picking the option', async () => {
    const onSearch = vi.fn();
    render(<Search onSearch={onSearch} />);
    const search = tool('search_flights', 'submit', 'fd-searc', { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } } });
    const r = await execute(search, { from: 'TLV', to: 'JFK' });
    expect(r).toMatchObject({ ok: true });
    await waitFor(() => expect(onSearch).toHaveBeenCalled());
    expect(onSearch.mock.calls[0]![0]).toEqual({ from: 'TLV', to: 'JFK' });
  });

  it('says which options exist when none matches', async () => {
    render(<Search onSearch={vi.fn()} />);
    const search = tool('search_flights', 'submit', 'fd-searc', { type: 'object', properties: { from: { type: 'string' } } });
    await expect(execute(search, { from: 'Txx' })).rejects.toThrow(/No option matching "Txx" for from.*TLV airport/);
  });
});

describe('FrontdoorProvider with a partly invalid manifest', () => {
  it('drops the bad tool, keeps the rest working and logs why', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const good = tool('save', 'click', 'fd-save1');
    const bad = { ...tool('broken', 'submit', 'fd-brok1'), inputSchema: {} } as unknown as ActionIR;
    const manifest: FrontdoorManifest = { irVersion: '0.1', app: { name: 'T' }, routes: [], actions: [bad, good] };
    render(
      <FrontdoorProvider manifest={manifest} register={false}>
        <button data-fd-id="fd-save1">Save</button>
      </FrontdoorProvider>,
    );
    await waitFor(() => expect((window as unknown as { __frontdoor?: unknown }).__frontdoor).toBeDefined());
    const fd = (window as unknown as { __frontdoor: { listTools(): Promise<{ name: string }[]> } }).__frontdoor;
    const names = (await act(() => fd.listTools())).map((t) => t.name);
    expect(names).toContain('save');
    expect(names).not.toContain('broken');
    expect(err.mock.calls.flat().join(' ')).toMatch(/broken.*inputSchema/);
    expect(screen.getByText('Save')).toBeTruthy();
  });
});

describe('fields without a control on the page', () => {
  it('keeps their current values and reports them instead of failing the submit', async () => {
    const onSubmit = vi.fn();
    function F() {
      const { register, handleSubmit } = useForm<{ q: string; adults: number }>({ defaultValues: { q: '', adults: 1 } });
      return (
        <form data-fd-id="fd-popov" onSubmit={handleSubmit(onSubmit)}>
          <input {...register('q')} />
        </form>
      );
    }
    render(<F />);
    const r = await execute(tool('find', 'submit', 'fd-popov', { type: 'object', properties: { q: { type: 'string' }, adults: { type: 'number' } } }), { q: 'x', adults: 2 });
    expect(r).toMatchObject({ ok: true, unfilled: ['adults'] });
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]![0]).toEqual({ q: 'x', adults: 1 });
  });
});

describe('field arrays', () => {
  it('fills travelers.0.firstName from { travelers: [{ firstName }] }', async () => {
    const onSubmit = vi.fn();
    function F() {
      const { register, handleSubmit } = useForm<{ travelers: { firstName: string }[] }>({ defaultValues: { travelers: [{ firstName: '' }, { firstName: '' }] } });
      return (
        <form data-fd-id="fd-trav1" onSubmit={handleSubmit(onSubmit)}>
          <input {...register('travelers.0.firstName')} />
          <input {...register('travelers.1.firstName')} />
        </form>
      );
    }
    render(<F />);
    await execute(tool('go', 'submit', 'fd-trav1', { type: 'object', properties: { travelers: { type: 'array' } } }), { travelers: [{ firstName: 'Ada' }, { firstName: 'Bo' }] });
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit.mock.calls[0]![0]).toEqual({ travelers: [{ firstName: 'Ada' }, { firstName: 'Bo' }] });
  });
});

describe('navigate tools (links)', () => {
  function Shell({ go }: { go: (to: string) => void }) {
    const nav = (to: string) => (e: React.MouseEvent) => {
      e.preventDefault();
      go(to);
    };
    const [menu] = useState(false);
    return (
      <>
        {/* the user-menu copy of "My trips" isn't rendered while the menu is closed */}
        {menu && (
          <a data-fd-id="fd-trips" href="/trips" onClick={nav('/trips#menu')}>
            My trips
          </a>
        )}
        <a data-fd-id="fd-trips" href="/trips" onClick={nav('/trips')}>
          My trips
        </a>
        <ul>
          {['ABC123', 'XYZ789'].map((ref) => (
            <li key={ref} data-fd-key={ref}>
              <a data-fd-id="fd-trip" href={`/trips/${ref}`} onClick={nav(`/trips/${ref}`)}>
                Details
              </a>
            </li>
          ))}
        </ul>
      </>
    );
  }

  it('clicks whichever copy of a shared link is on the page, and keyed links by key', async () => {
    const go = vi.fn();
    render(<Shell go={go} />);
    const nav = (name: string, id: string, schema?: ActionIR['inputSchema']) => ({ ...tool(name, 'navigate', id, schema), target: '/trips' });
    await expect(execute(nav('go_to_my_trips', 'fd-trips'), {})).resolves.toMatchObject({ ok: true });
    expect(go).toHaveBeenLastCalledWith('/trips');
    await execute(nav('go_to_details', 'fd-trip', { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] }), { key: 'XYZ789' });
    expect(go).toHaveBeenLastCalledWith('/trips/XYZ789');
  });
});
