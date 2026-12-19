import { describe, expect, it } from 'vitest';
import { AIRPORTS, decodeFlightId, flightsFor, findFlight } from '../src/data/flights';

describe('flight data', () => {
  const list = flightsFor('TLV', 'JFK', '2027-02-01');

  it('generates a realistic, deterministic list (50+ flights)', () => {
    expect(list.length).toBeGreaterThanOrEqual(50);
    expect(flightsFor('TLV', 'JFK', '2027-02-01')).toEqual(list);
    expect(flightsFor('TLV', 'LHR', '2027-02-01')).not.toEqual(list);
  });

  it('every flight matches the route and date with sane fields', () => {
    for (const f of list) {
      expect(f.from).toBe('TLV');
      expect(f.to).toBe('JFK');
      expect(f.departs.startsWith('2027-02-01T')).toBe(true);
      expect(f.stops).toBeGreaterThanOrEqual(0);
      expect(f.stops).toBeLessThanOrEqual(2);
      expect(f.fares.basic).toBeLessThan(f.fares.standard);
      expect(f.fares.standard).toBeLessThan(f.fares.flex);
      expect(new Date(f.arrives).getTime()).toBeGreaterThan(new Date(f.departs).getTime());
    }
  });

  it('round-trips flight ids', () => {
    const f = list[7]!;
    expect(decodeFlightId(f.id)).toEqual({ from: 'TLV', to: 'JFK', date: '2027-02-01', index: 7 });
    expect(findFlight(f.id)).toEqual(f);
    expect(findFlight('garbage')).toBeUndefined();
    expect(findFlight('XXX-YYY-20270201-1')).toBeUndefined();
  });

  it('knows its airports', () => {
    expect(AIRPORTS.map((a) => a.code)).toContain('JFK');
  });
});
