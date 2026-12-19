import type { Flight } from '../data/flights';
import type { Booking, BookingRequest, SearchParams } from './types';

async function json<T>(res: Response): Promise<T> {
  const body = await res.json();
  if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
  return body as T;
}

/** Tiny typed API client. `base` is only needed outside the browser (tests). */
export function api(base = '') {
  return {
    searchFlights: (p: SearchParams) => fetch(`${base}/api/flights?${new URLSearchParams({ ...p })}`).then((r) => json<Flight[]>(r)),
    getFlight: (id: string) => fetch(`${base}/api/flights/${encodeURIComponent(id)}`).then((r) => json<Flight>(r)),
    createBooking: (b: BookingRequest) =>
      fetch(`${base}/api/bookings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => json<Booking>(r)),
    getBooking: (id: string) => fetch(`${base}/api/bookings/${encodeURIComponent(id)}`).then((r) => json<Booking>(r)),
  };
}
