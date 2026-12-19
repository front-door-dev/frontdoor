import { describe, expect, it, vi } from 'vitest';
import { BRIDGE_VERSION, createBridgeHost, parseBridgeMessage, type BridgeRequest } from '../src/index';
import { flightsManifest } from './fixtures/flights.manifest';

const [search, book] = flightsManifest.actions as [typeof flightsManifest.actions[0], typeof flightsManifest.actions[0]];

function host(overrides: Partial<Parameters<typeof createBridgeHost>[0]> = {}) {
  let state = { route: { path: '/', params: {}, query: {} }, tools: ['search_flights'], data: { results: 0 } };
  return createBridgeHost({
    listActions: () => [search, book],
    getState: () => state,
    callAction: vi.fn(async (action, input) => {
      state = { ...state, route: { ...state.route, path: '/results' }, data: { results: 12 } };
      return { searched: action.name, input };
    }),
    ...overrides,
  });
}

type NoV<T> = T extends unknown ? Omit<T, 'v'> : never;
const req = (r: NoV<BridgeRequest>): BridgeRequest => ({ v: BRIDGE_VERSION, ...r }) as BridgeRequest;

describe('bridge protocol', () => {
  it('lists tools compactly (confirm flag only when set)', async () => {
    const res = await host().handle(req({ id: 1, method: 'tools/list' }));
    expect(res).toEqual({
      v: 1,
      id: 1,
      result: {
        tools: [
          { name: 'search_flights', description: search.description, inputSchema: search.inputSchema },
          { name: 'book_flight', description: book.description, inputSchema: book.inputSchema, confirm: true },
        ],
      },
    });
  });

  it('calls a tool and returns result + compact state diff', async () => {
    const res = await host().handle(req({ id: 2, method: 'tools/call', params: { name: 'search_flights', arguments: { origin: 'TLV' } } }));
    expect(res).toEqual({
      v: 1,
      id: 2,
      result: {
        content: '{"searched":"search_flights","input":{"origin":"TLV"}}',
        diff: [
          ['~', '/data/results', 12],
          ['~', '/route/path', '/results'],
        ],
      },
    });
  });

  it('returns tool errors as isError results', async () => {
    const res = await host({ callAction: async () => { throw new Error('email: invalid'); } }).handle(
      req({ id: 3, method: 'tools/call', params: { name: 'search_flights', arguments: {} } }),
    );
    expect(res).toEqual({ v: 1, id: 3, result: { content: 'email: invalid', isError: true, diff: [] } });
  });

  it('rejects unknown tools and methods with JSON-RPC style errors', async () => {
    const h = host();
    expect(await h.handle(req({ id: 4, method: 'tools/call', params: { name: 'nope', arguments: {} } }))).toEqual({ v: 1, id: 4, error: { code: -32602, message: 'unknown tool "nope"' } });
    expect(await h.handle({ v: 1, id: 5, method: 'bogus' } as never)).toEqual({ v: 1, id: 5, error: { code: -32601, message: 'unknown method "bogus"' } });
  });

  it('returns full state on state/get', async () => {
    const res = await host().handle(req({ id: 6, method: 'state/get' }));
    expect(res).toMatchObject({ result: { state: { route: { path: '/' } } } });
  });

  it('only lists tools that are currently available', async () => {
    const res = await host({ isAvailable: (a) => a.name === 'search_flights' }).handle(req({ id: 7, method: 'tools/list' }));
    expect((res as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name)).toEqual(['search_flights']);
  });
});

describe('parseBridgeMessage', () => {
  it('parses valid requests from strings or objects', () => {
    expect(parseBridgeMessage('{"v":1,"id":1,"method":"tools/list"}')).toEqual({ ok: true, message: { v: 1, id: 1, method: 'tools/list' } });
  });
  it('rejects garbage', () => {
    expect(parseBridgeMessage('{nope')).toEqual({ ok: false, error: { code: -32700, message: 'parse error' } });
    expect(parseBridgeMessage({ v: 2, id: 1, method: 'tools/list' })).toEqual({ ok: false, error: { code: -32600, message: 'unsupported bridge version' } });
    expect(parseBridgeMessage({ v: 1, method: 'tools/list' })).toEqual({ ok: false, error: { code: -32600, message: 'invalid request' } });
  });
  it('round-trips a response through JSON', async () => {
    const res = await host().handle(req({ id: 9, method: 'tools/list' }));
    expect(JSON.parse(JSON.stringify(res))).toEqual(res);
  });
});
