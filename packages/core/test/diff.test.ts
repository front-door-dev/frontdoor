import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { applyDiff, diffState, encodeDiff, estimateTokens, escapePointer, type JsonValue } from '../src/index';

const json: fc.Arbitrary<JsonValue> = fc.jsonValue({ maxDepth: 4 }) as fc.Arbitrary<JsonValue>;

describe('diffState', () => {
  it('returns no ops for equal values', () => {
    expect(diffState({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toEqual({ ops: [] });
  });

  it('emits add/remove/replace with JSON pointers in stable key order', () => {
    const d = diffState({ z: 1, a: 1, gone: true }, { z: 2, a: 1, b: { c: 3 } });
    expect(d.ops).toEqual([
      { op: 'add', path: '/b', value: { c: 3 } },
      { op: 'remove', path: '/gone' },
      { op: 'replace', path: '/z', value: 2 },
    ]);
  });

  it('diffs arrays by index, removing from the end first', () => {
    const L = 'x'.repeat(40);
    expect(diffState({ l: [L, L, 'b', 'c'] }, { l: [L, L] }).ops).toEqual([
      { op: 'remove', path: '/l/3' },
      { op: 'remove', path: '/l/2' },
    ]);
    expect(diffState({ l: [L, 1] }, { l: [L, 9, 10] }).ops).toEqual([
      { op: 'replace', path: '/l/1', value: 9 },
      { op: 'add', path: '/l/2', value: 10 },
    ]);
    expect(diffState({ l: [1] }, { l: [1, 2] }).ops).toEqual([{ op: 'add', path: '/l/1', value: 2 }]);
  });

  it('collapses to one replace when that is cheaper than many small ops', () => {
    const d = diffState({ l: [1, 2, 3, 4, 5, 6] }, { l: [7, 8, 9, 10, 11, 12] });
    expect(d.ops).toEqual([{ op: 'replace', path: '/l', value: [7, 8, 9, 10, 11, 12] }]);
  });

  it('escapes pointer segments', () => {
    expect(escapePointer('a/b~c')).toBe('a~1b~0c');
    expect(diffState({}, { 'a/b': 1 }).ops).toEqual([{ op: 'add', path: '/a~1b', value: 1 }]);
  });

  it('replaces the root when types differ', () => {
    expect(diffState(1, 'x').ops).toEqual([{ op: 'replace', path: '', value: 'x' }]);
  });

  it('round-trips: applyDiff(a, diffState(a, b)) equals b (property)', () => {
    fc.assert(
      fc.property(json, json, (a, b) => {
        expect(applyDiff(a, diffState(a, b))).toEqual(b);
      }),
      { numRuns: 500 },
    );
  });

  it('is deterministic (property)', () => {
    fc.assert(
      fc.property(json, json, (a, b) => {
        expect(diffState(a, b)).toEqual(diffState(structuredClone(a), structuredClone(b)));
      }),
    );
  });

  it('does not mutate inputs in applyDiff', () => {
    const a = { x: [1, 2] };
    applyDiff(a, { ops: [{ op: 'add', path: '/x/2', value: 3 }] });
    expect(a).toEqual({ x: [1, 2] });
  });
});

describe('encodeDiff', () => {
  it('serializes compactly', () => {
    expect(encodeDiff({ ops: [{ op: 'replace', path: '/a', value: 1 }, { op: 'remove', path: '/b' }, { op: 'add', path: '/c', value: [1] }] })).toBe(
      '[["~","/a",1],["-","/b"],["+","/c",[1]]]',
    );
  });

  it('keeps a typical page change under 10% of the full state token count', () => {
    const flights = Array.from({ length: 40 }, (_, i) => ({ id: `F${i}`, airline: 'Acme Air', from: 'TLV', to: 'JFK', price: 400 + i * 7, stops: i % 3, departs: `2027-01-1${i % 9}T08:00` }));
    const before = { route: { path: '/results', params: {}, query: { sort: 'price' } }, tools: ['filter_flights', 'open_flight'], data: { flights, filters: { maxStops: null }, selected: null } };
    const after = structuredClone(before) as typeof before & { data: { selected: unknown } };
    (after.data as Record<string, unknown>).selected = 'F3';
    after.tools.push('select_fare');
    const full = estimateTokens(JSON.stringify(after));
    const diff = estimateTokens(encodeDiff(diffState(before as unknown as JsonValue, after as unknown as JsonValue)));
    expect(diff / full).toBeLessThan(0.1);
  });
});
