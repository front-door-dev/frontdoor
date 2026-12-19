import { describe, expect, it } from 'vitest';
import { IR_VERSION, isValidToolName, validateManifest, manifestJsonSchema } from '../src/index';
import { flightsManifest } from './fixtures/flights.manifest';

const clone = <T>(v: T): T => structuredClone(v);

describe('IR', () => {
  it('declares the IR version', () => {
    expect(IR_VERSION).toBe('0.1');
  });

  it('accepts a valid manifest', () => {
    expect(validateManifest(flightsManifest)).toEqual({ ok: true, errors: [] });
  });

  it('rejects non-objects', () => {
    expect(validateManifest(null).ok).toBe(false);
    expect(validateManifest('x').ok).toBe(false);
  });

  it('rejects a wrong irVersion', () => {
    const m = clone(flightsManifest) as unknown as Record<string, unknown>;
    m.irVersion = '9';
    expect(validateManifest(m).errors).toContain('irVersion: expected "0.1"');
  });

  it('requires app.name', () => {
    const m = clone(flightsManifest);
    m.app.name = '';
    expect(validateManifest(m).errors).toContain('app.name: required non-empty string');
  });

  it('rejects duplicate route and action ids', () => {
    const m = clone(flightsManifest);
    m.routes.push(clone(m.routes[0]!));
    m.actions.push(clone(m.actions[0]!));
    const { errors } = validateManifest(m);
    expect(errors).toContain('routes[3].id: duplicate "route:/"');
    expect(errors).toContain('actions[2].id: duplicate "action:search_flights"');
  });

  it('rejects duplicate tool names', () => {
    const m = clone(flightsManifest);
    m.actions[1]!.name = 'search_flights';
    expect(validateManifest(m).errors).toContain('actions[1].name: duplicate tool name "search_flights"');
  });

  it('rejects actions that reference unknown routes', () => {
    const m = clone(flightsManifest);
    m.actions[0]!.routeId = 'route:/nope';
    expect(validateManifest(m).errors).toContain('actions[0].routeId: unknown route "route:/nope"');
  });

  it('accepts a navigate target and rejects an empty one', () => {
    const m = clone(flightsManifest);
    m.actions[0]!.target = '/trips/:reference';
    expect(validateManifest(m).ok).toBe(true);
    m.actions[0]!.target = '';
    expect(validateManifest(m).errors).toContain('actions[0].target: must be a non-empty string');
  });

  it('requires an object input schema', () => {
    const m = clone(flightsManifest);
    (m.actions[0]!.inputSchema as unknown as Record<string, unknown>).type = 'string';
    expect(validateManifest(m).errors).toContain('actions[0].inputSchema.type: must be "object"');
  });

  it('rejects unknown action kinds and missing guardrails', () => {
    const m = clone(flightsManifest) as unknown as { actions: Record<string, unknown>[] };
    m.actions[0]!.kind = 'teleport';
    delete m.actions[1]!.guardrails;
    const { errors } = validateManifest(m);
    expect(errors).toContain('actions[0].kind: must be one of click, submit, navigate, input');
    expect(errors).toContain('actions[1].guardrails: required object');
  });

  it('requires route params to appear in the path', () => {
    const m = clone(flightsManifest);
    m.routes[0]!.params = ['ghost'];
    expect(validateManifest(m).errors).toContain('routes[0].params: "ghost" not in path "/"');
  });

  it('validates tool names (WebMCP-safe)', () => {
    expect(isValidToolName('book_flight')).toBe(true);
    expect(isValidToolName('book-flight-2')).toBe(true);
    expect(isValidToolName('book flight')).toBe(false);
    expect(isValidToolName('')).toBe(false);
    expect(isValidToolName('a'.repeat(65))).toBe(false);
  });

  it('exposes a JSON Schema describing the manifest', () => {
    expect(manifestJsonSchema.$schema).toContain('json-schema.org');
    expect(manifestJsonSchema.required).toEqual(['irVersion', 'app', 'routes', 'actions']);
  });

  it('keeps the core free of framework imports', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const dir = new URL('../src/', import.meta.url);
    for (const f of readdirSync(dir)) {
      const src = readFileSync(new URL(f, dir), 'utf8');
      expect(src, f).not.toMatch(/from ['"](react|vite|vue|@angular|next)/);
    }
  });
});
