import { describe, expect, it } from 'vitest';
import { createBridgeHost, generateAiCatalog, toWebMcpTool, declarativeFormAttributes, validateManifest } from '../src/index';
import { flightsManifest } from './fixtures/flights.manifest';

/** One fixture IR → every standards output, pinned as golden files. */
describe('golden: flights manifest → all emitters', () => {
  it('manifest is valid', () => {
    expect(validateManifest(flightsManifest).errors).toEqual([]);
  });

  it('WebMCP tool definitions', async () => {
    const tools = flightsManifest.actions.map((a) => {
      const { execute: _execute, ...def } = toWebMcpTool(a, () => undefined);
      return { ...def, declarative: declarativeFormAttributes(a) };
    });
    await expect(JSON.stringify(tools, null, 2) + '\n').toMatchFileSnapshot('./__golden__/webmcp-tools.json');
  });

  it('ai-catalog.json (no origin, build-time)', async () => {
    await expect(JSON.stringify(generateAiCatalog(flightsManifest), null, 2) + '\n').toMatchFileSnapshot('./__golden__/ai-catalog.relative.json');
  });

  it('bridge transcript', async () => {
    let state = { route: { path: '/', params: {}, query: {} }, tools: ['search_flights'], data: { flights: [] as string[] } };
    const host = createBridgeHost({
      listActions: () => flightsManifest.actions,
      getState: () => state,
      callAction: async () => {
        state = { route: { path: '/results', params: {}, query: { from: 'TLV' } }, tools: ['search_flights'], data: { flights: ['LY001', 'UA084'] } };
        return 'found 2 flights';
      },
    });
    const transcript = [
      await host.handle({ v: 1, id: 1, method: 'tools/list' }),
      await host.handle({ v: 1, id: 2, method: 'tools/call', params: { name: 'search_flights', arguments: { origin: 'TLV', destination: 'JFK', date: '2027-02-01' } } }),
      await host.handle({ v: 1, id: 3, method: 'state/get' }),
    ];
    await expect(JSON.stringify(transcript, null, 2) + '\n').toMatchFileSnapshot('./__golden__/bridge-transcript.json');
  });
});
