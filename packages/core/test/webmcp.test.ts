import { describe, expect, it, vi } from 'vitest';
import {
  declarativeFormAttributes,
  getModelContext,
  registerTools,
  toToolResult,
  toWebMcpTool,
  type ModelContextLike,
  type WebMcpTool,
} from '../src/index';
import { flightsManifest } from './fixtures/flights.manifest';

const [search, book] = flightsManifest.actions as [typeof flightsManifest.actions[0], typeof flightsManifest.actions[0]];

/** Minimal fake of document.modelContext honoring { signal }. */
function fakeModelContext(opts: { honorSignal?: boolean } = {}) {
  const tools = new Map<string, WebMcpTool>();
  const mc: ModelContextLike & { tools: Map<string, WebMcpTool> } = {
    tools,
    registerTool(tool, options) {
      if (tools.has(tool.name)) throw new DOMException(`duplicate ${tool.name}`, 'InvalidStateError');
      tools.set(tool.name, tool);
      if (opts.honorSignal !== false) options?.signal?.addEventListener('abort', () => tools.delete(tool.name));
      return { unregister: () => void tools.delete(tool.name) };
    },
  };
  return mc;
}

describe('toWebMcpTool', () => {
  it('maps an action to a WebMCP tool definition', async () => {
    const exec = vi.fn(async () => ({ ok: true }));
    const tool = toWebMcpTool(search, exec);
    expect(tool.name).toBe('search_flights');
    expect(tool.description).toBe('Search flights by origin, destination and date');
    expect(tool.inputSchema).toEqual(search.inputSchema);
    expect(tool.annotations).toEqual({ readOnlyHint: false });
    const res = await tool.execute({ origin: 'TLV' });
    expect(exec).toHaveBeenCalledWith(search, { origin: 'TLV' }, undefined);
    expect(res).toEqual({ content: [{ type: 'text', text: '{"ok":true}' }] });
  });

  it('flags confirm-gated tools in the description', () => {
    expect(toWebMcpTool(book, vi.fn()).description).toBe(
      'Submit the checkout form and pay for the booking (requires user confirmation: Confirm booking and payment?)',
    );
  });

  it('marks read-only actions', () => {
    const tool = toWebMcpTool({ ...search, guardrails: { confirm: false, readOnly: true } }, vi.fn());
    expect(tool.annotations).toEqual({ readOnlyHint: true });
  });

  it('returns errors as tool error results instead of throwing', async () => {
    const tool = toWebMcpTool(search, async () => {
      throw new Error('origin: required');
    });
    expect(await tool.execute({})).toEqual({ isError: true, content: [{ type: 'text', text: 'origin: required' }] });
  });
});

describe('toToolResult', () => {
  it('passes strings through and serializes the rest compactly', () => {
    expect(toToolResult('done')).toEqual({ content: [{ type: 'text', text: 'done' }] });
    expect(toToolResult(undefined)).toEqual({ content: [{ type: 'text', text: 'ok' }] });
    expect(toToolResult({ a: [1, 2] })).toEqual({ content: [{ type: 'text', text: '{"a":[1,2]}' }] });
  });
});

describe('getModelContext', () => {
  it('prefers document.modelContext, falls back to navigator.modelContext, else null', () => {
    const a = fakeModelContext();
    const b = fakeModelContext();
    expect(getModelContext({ document: { modelContext: a }, navigator: { modelContext: b } })).toBe(a);
    expect(getModelContext({ document: {}, navigator: { modelContext: b } })).toBe(b);
    expect(getModelContext({ document: {}, navigator: {} })).toBeNull();
    expect(getModelContext({})).toBeNull();
  });
});

describe('registerTools', () => {
  it('registers every non-ignored action and unregisters all on abort', () => {
    const mc = fakeModelContext();
    const ctrl = new AbortController();
    const hidden = { ...search, id: 'action:hidden', name: 'hidden', guardrails: { confirm: false, ignore: true } };
    const n = registerTools([search, book, hidden], vi.fn(), { signal: ctrl.signal, modelContext: mc });
    expect(n).toBe(2);
    expect([...mc.tools.keys()]).toEqual(['search_flights', 'book_flight']);
    ctrl.abort();
    expect(mc.tools.size).toBe(0);
  });

  it('falls back to unregister() when the browser ignores the signal', () => {
    const mc = fakeModelContext({ honorSignal: false });
    const ctrl = new AbortController();
    registerTools([search], vi.fn(), { signal: ctrl.signal, modelContext: mc });
    expect(mc.tools.size).toBe(1);
    ctrl.abort();
    expect(mc.tools.size).toBe(0);
  });

  it('is a no-op without WebMCP support', () => {
    expect(registerTools([search], vi.fn(), { signal: new AbortController().signal, modelContext: null })).toBe(0);
  });

  it('does nothing when the signal is already aborted', () => {
    const mc = fakeModelContext();
    const ctrl = new AbortController();
    ctrl.abort();
    expect(registerTools([search], vi.fn(), { signal: ctrl.signal, modelContext: mc })).toBe(0);
    expect(mc.tools.size).toBe(0);
  });

  it('reports registration failures without aborting the rest', () => {
    const mc = fakeModelContext();
    const onError = vi.fn();
    mc.registerTool(toWebMcpTool(search, vi.fn()));
    const n = registerTools([search, book], vi.fn(), { signal: new AbortController().signal, modelContext: mc, onError });
    expect(n).toBe(1);
    expect(onError).toHaveBeenCalledWith(search, expect.any(DOMException));
  });
});

describe('declarativeFormAttributes', () => {
  it('emits toolname/tooldescription for submit actions', () => {
    expect(declarativeFormAttributes(search)).toEqual({ toolname: 'search_flights', tooldescription: 'Search flights by origin, destination and date' });
  });
  it('never auto-submits confirm-gated forms and skips non-forms', () => {
    expect(declarativeFormAttributes(book)).toEqual({
      toolname: 'book_flight',
      tooldescription: 'Submit the checkout form and pay for the booking (requires user confirmation: Confirm booking and payment?)',
    });
    expect(declarativeFormAttributes({ ...search, kind: 'click' })).toBeNull();
  });
});
