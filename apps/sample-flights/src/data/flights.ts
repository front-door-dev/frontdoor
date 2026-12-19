export interface Airport {
  code: string;
  city: string;
}

export const AIRPORTS: Airport[] = [
  { code: 'TLV', city: 'Tel Aviv' },
  { code: 'JFK', city: 'New York' },
  { code: 'LHR', city: 'London' },
  { code: 'CDG', city: 'Paris' },
  { code: 'FRA', city: 'Frankfurt' },
  { code: 'BCN', city: 'Barcelona' },
  { code: 'ATH', city: 'Athens' },
  { code: 'DXB', city: 'Dubai' },
];

export const AIRLINES = ['El Al', 'United', 'Lufthansa', 'Air France', 'British Airways', 'Delta', 'Wizz Air', 'Aegean'] as const;
export type Airline = (typeof AIRLINES)[number];

export type FareClass = 'basic' | 'standard' | 'flex';
export const FARE_CLASSES: { id: FareClass; label: string; perks: string }[] = [
  { id: 'basic', label: 'Basic', perks: 'Personal item only, no changes' },
  { id: 'standard', label: 'Standard', perks: 'Carry-on + 1 checked bag, change fee applies' },
  { id: 'flex', label: 'Flex', perks: '2 checked bags, free changes, refundable' },
];

export interface Flight {
  id: string;
  airline: Airline;
  flightNumber: string;
  from: string;
  to: string;
  /** Local ISO date-time, e.g. 2027-02-01T08:15 */
  departs: string;
  arrives: string;
  durationMin: number;
  stops: number;
  fares: Record<FareClass, number>;
}

const FLIGHTS_PER_ROUTE = 56;

/** Mulberry32: small seeded PRNG so every search is reproducible. */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const pad = (n: number) => String(n).padStart(2, '0');
function addMinutes(date: string, minutesFromMidnight: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCMinutes(minutesFromMidnight);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export const encodeFlightId = (from: string, to: string, date: string, index: number) => `${from}-${to}-${date.replaceAll('-', '')}-${index}`;

export function decodeFlightId(id: string): { from: string; to: string; date: string; index: number } | undefined {
  const m = /^([A-Z]{3})-([A-Z]{3})-(\d{4})(\d{2})(\d{2})-(\d+)$/.exec(id);
  if (!m) return undefined;
  return { from: m[1]!, to: m[2]!, date: `${m[3]}-${m[4]}-${m[5]}`, index: Number(m[6]) };
}

/** All flights for a route on a date (deterministic). */
export function flightsFor(from: string, to: string, date: string): Flight[] {
  const rand = rng(hash(`${from}|${to}|${date}`));
  const base = 120 + Math.floor(rand() * 400);
  return Array.from({ length: FLIGHTS_PER_ROUTE }, (_, index) => {
    const airline = AIRLINES[Math.floor(rand() * AIRLINES.length)]!;
    const stops = rand() < 0.45 ? 0 : rand() < 0.75 ? 1 : 2;
    const departMin = 5 * 60 + Math.floor(rand() * 17 * 12) * 5;
    const durationMin = 180 + Math.floor(rand() * 360) + stops * (75 + Math.floor(rand() * 90));
    const basic = Math.round(base + rand() * 500 - stops * 40 + (airline === 'Wizz Air' ? -90 : 0));
    const standard = basic + 60 + Math.round(rand() * 80);
    const flex = standard + 120 + Math.round(rand() * 150);
    return {
      id: encodeFlightId(from, to, date, index),
      airline,
      flightNumber: `${airline.slice(0, 2).toUpperCase()}${100 + Math.floor(rand() * 900)}`,
      from,
      to,
      departs: addMinutes(date, departMin),
      arrives: addMinutes(date, departMin + durationMin),
      durationMin,
      stops,
      fares: { basic: Math.max(79, basic), standard: Math.max(79, basic) + (standard - basic), flex: Math.max(79, basic) + (flex - basic) },
    };
  });
}

export const isServedAirport = (code: string) => AIRPORTS.some((a) => a.code === code);

export function findFlight(id: string): Flight | undefined {
  const d = decodeFlightId(id);
  if (!d || !isServedAirport(d.from) || !isServedAirport(d.to) || d.from === d.to) return undefined;
  return flightsFor(d.from, d.to, d.date)[d.index];
}
