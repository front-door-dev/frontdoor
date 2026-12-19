import { http, HttpResponse } from 'msw';
import { findFlight, flightsFor, isServedAirport } from '../data/flights';
import type { Booking, BookingRequest } from './types';

const bookings = new Map<string, Booking>();
export const resetBookings = () => bookings.clear();

const bad = (error: string, status = 400) => HttpResponse.json({ error }, { status });
let counter = 0;
const bookingId = () => `BK-${(Date.now().toString(36) + (counter++).toString(36)).toUpperCase().slice(-6).padStart(6, '0')}`;

export const handlers = [
  http.get('*/api/flights', ({ request }) => {
    const q = new URL(request.url).searchParams;
    const from = q.get('from') ?? '';
    const to = q.get('to') ?? '';
    const date = q.get('date') ?? '';
    if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) return bad('from and to must be IATA codes');
    if (!isServedAirport(from) || !isServedAirport(to)) return bad('we do not fly to that airport');
    if (from === to) return bad('origin and destination must differ');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return bad('date must be YYYY-MM-DD');
    return HttpResponse.json(flightsFor(from, to, date));
  }),

  http.get('*/api/flights/:id', ({ params }) => {
    const f = findFlight(String(params.id));
    return f ? HttpResponse.json(f) : bad('flight not found', 404);
  }),

  http.post('*/api/bookings', async ({ request }) => {
    const body = (await request.json()) as BookingRequest;
    const flight = findFlight(body.flightId);
    if (!flight) return bad('flight not found', 404);
    if (!['basic', 'standard', 'flex'].includes(body.fare)) return bad('invalid fare');
    if (!body.passenger?.firstName || !body.contact?.email) return bad('missing passenger or contact details');
    const booking: Booking = { ...body, id: bookingId(), flight, total: flight.fares[body.fare], createdAt: new Date().toISOString() };
    bookings.set(booking.id, booking);
    return HttpResponse.json(booking, { status: 201 });
  }),

  http.get('*/api/bookings/:id', ({ params }) => {
    const b = bookings.get(String(params.id));
    return b ? HttpResponse.json(b) : bad('booking not found', 404);
  }),
];
