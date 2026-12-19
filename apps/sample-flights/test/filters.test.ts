import { describe, expect, it } from 'vitest';
import { applyFilters, filtersFromParams, filtersToParams, DEFAULT_FILTERS } from '../src/search/filters';
import { flightsFor } from '../src/data/flights';

const flights = flightsFor('TLV', 'JFK', '2027-02-01');

describe('applyFilters', () => {
  it('defaults to all flights sorted by price', () => {
    const out = applyFilters(flights, DEFAULT_FILTERS);
    expect(out).toHaveLength(flights.length);
    expect(out.map((f) => f.fares.basic)).toEqual([...flights.map((f) => f.fares.basic)].sort((a, b) => a - b));
  });

  it('filters by max stops, max price and airlines', () => {
    const out = applyFilters(flights, { ...DEFAULT_FILTERS, maxStops: 0, maxPrice: 600, airlines: ['El Al', 'United'] });
    expect(out.length).toBeGreaterThan(0);
    for (const f of out) {
      expect(f.stops).toBe(0);
      expect(f.fares.basic).toBeLessThanOrEqual(600);
      expect(['El Al', 'United']).toContain(f.airline);
    }
  });

  it('sorts by duration and departure time', () => {
    const byDur = applyFilters(flights, { ...DEFAULT_FILTERS, sort: 'duration' }).map((f) => f.durationMin);
    expect(byDur).toEqual([...byDur].sort((a, b) => a - b));
    const byDep = applyFilters(flights, { ...DEFAULT_FILTERS, sort: 'departure' }).map((f) => f.departs);
    expect(byDep).toEqual([...byDep].sort());
  });
});

describe('URL <-> filters', () => {
  it('round-trips through search params', () => {
    const f = { sort: 'duration' as const, maxStops: 1, maxPrice: 750, airlines: ['Delta', 'El Al'] };
    const params = filtersToParams(f);
    expect(params.toString()).toBe('sort=duration&maxStops=1&maxPrice=750&airlines=Delta%2CEl+Al');
    expect(filtersFromParams(params)).toEqual(f);
  });

  it('ignores junk params', () => {
    expect(filtersFromParams(new URLSearchParams('sort=zzz&maxStops=x&maxPrice=-5'))).toEqual(DEFAULT_FILTERS);
  });
});
