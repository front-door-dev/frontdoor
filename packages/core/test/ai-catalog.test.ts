import { describe, expect, it } from 'vitest';
import { generateAiCatalog, validateAiCatalog, AI_CATALOG_PATH } from '../src/index';
import { flightsManifest } from './fixtures/flights.manifest';

const manifest = { ...flightsManifest, representativeQueries: ['Find a flight from TLV to JFK next Friday', 'Book the cheapest nonstop flight'] };

describe('generateAiCatalog', () => {
  const catalog = generateAiCatalog(manifest, { origin: 'https://skybook.example' });

  it('is served from the well-known path', () => {
    expect(AI_CATALOG_PATH).toBe('/.well-known/ai-catalog.json');
  });

  it('has spec version and host', () => {
    expect(catalog.specVersion).toBe('1.0');
    expect(catalog.host).toEqual({ displayName: 'SkyBook', identifier: 'skybook.example' });
  });

  it('publishes a WebMCP entry with capabilities and representative queries', () => {
    const webmcp = catalog.entries.find((e) => e.mediaType === 'application/vnd.frontdoor.webmcp+json')!;
    expect(webmcp.identifier).toBe('urn:frontdoor:skybook.example:webmcp');
    expect(webmcp.url).toBe('https://skybook.example/');
    expect(webmcp.representativeQueries).toEqual(manifest.representativeQueries);
    expect(webmcp.capabilities).toEqual([
      { name: 'search_flights', description: 'Search flights by origin, destination and date', route: '/' },
      { name: 'book_flight', description: 'Submit the checkout form and pay for the booking', route: '/checkout/:flightId', requiresConfirmation: true },
    ]);
  });

  it('publishes a headless bridge entry pointing at the manifest', () => {
    const bridge = catalog.entries.find((e) => e.mediaType === 'application/vnd.frontdoor.bridge+json')!;
    expect(bridge.identifier).toBe('urn:frontdoor:skybook.example:bridge');
    expect(bridge.url).toBe('https://skybook.example/.well-known/frontdoor/manifest.json');
  });

  it('omits ignored actions', () => {
    const m = structuredClone(manifest);
    m.actions[0]!.guardrails.ignore = true;
    const c = generateAiCatalog(m, { origin: 'https://skybook.example' });
    expect(c.entries[0]!.capabilities!.map((x) => x.name)).toEqual(['book_flight']);
  });

  it('falls back to derived queries when none are given', () => {
    const c = generateAiCatalog(flightsManifest, { origin: 'https://skybook.example' });
    expect(c.entries[0]!.representativeQueries).toEqual(['Search flights by origin, destination and date', 'Submit the checkout form and pay for the booking']);
  });

  it('works without an origin (relative URLs) for build-time output', () => {
    const c = generateAiCatalog(flightsManifest);
    expect(c.host.identifier).toBe('skybook');
    expect(c.entries[0]!.url).toBe('/');
  });

  it('matches the golden file', async () => {
    await expect(JSON.stringify(catalog, null, 2) + '\n').toMatchFileSnapshot('./__golden__/ai-catalog.json');
  });

  it('produces catalogs that validate', () => {
    expect(validateAiCatalog(catalog)).toEqual({ ok: true, errors: [] });
  });
});

describe('validateAiCatalog', () => {
  it('reports missing required fields', () => {
    expect(validateAiCatalog({}).errors).toEqual(['specVersion: required string', 'host: required object', 'entries: required array']);
  });
  it('requires URN identifiers, mediaType and url or data on entries', () => {
    const { errors } = validateAiCatalog({ specVersion: '1.0', host: { displayName: 'x', identifier: 'x' }, entries: [{ identifier: 'nope' }] });
    expect(errors).toEqual(['entries[0].identifier: must be a URN', 'entries[0].displayName: required string', 'entries[0].mediaType: required string', 'entries[0]: needs url or data']);
  });
});
