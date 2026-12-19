import type { Flight } from '../data/flights';

export type SortKey = 'price' | 'duration' | 'departure';
export const SORT_KEYS: SortKey[] = ['price', 'duration', 'departure'];

export interface Filters {
  sort: SortKey;
  maxStops: number | null;
  maxPrice: number | null;
  airlines: string[];
}

export const DEFAULT_FILTERS: Filters = { sort: 'price', maxStops: null, maxPrice: null, airlines: [] };
export const FILTER_PARAMS = ['sort', 'maxStops', 'maxPrice', 'airlines'] as const;

const comparators: Record<SortKey, (a: Flight, b: Flight) => number> = {
  price: (a, b) => a.fares.basic - b.fares.basic,
  duration: (a, b) => a.durationMin - b.durationMin,
  departure: (a, b) => a.departs.localeCompare(b.departs),
};

export function applyFilters(flights: Flight[], f: Filters): Flight[] {
  return flights
    .filter((x) => f.maxStops === null || x.stops <= f.maxStops)
    .filter((x) => f.maxPrice === null || x.fares.basic <= f.maxPrice)
    .filter((x) => f.airlines.length === 0 || f.airlines.includes(x.airline))
    .sort((a, b) => comparators[f.sort](a, b) || a.id.localeCompare(b.id));
}

const nonNegInt = (v: string | null) => (v !== null && /^\d+$/.test(v) ? Number(v) : null);

export function filtersFromParams(p: URLSearchParams): Filters {
  const sort = p.get('sort') as SortKey | null;
  return {
    sort: sort && SORT_KEYS.includes(sort) ? sort : 'price',
    maxStops: nonNegInt(p.get('maxStops')),
    maxPrice: nonNegInt(p.get('maxPrice')),
    airlines: p.get('airlines')?.split(',').filter(Boolean) ?? [],
  };
}

export function filtersToParams(f: Filters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.sort !== 'price') p.set('sort', f.sort);
  if (f.maxStops !== null) p.set('maxStops', String(f.maxStops));
  if (f.maxPrice !== null) p.set('maxPrice', String(f.maxPrice));
  if (f.airlines.length) p.set('airlines', f.airlines.join(','));
  return p;
}
