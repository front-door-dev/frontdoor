import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setupServer } from 'msw/node';
import { handlers, resetBookings } from '../src/api/handlers';
import { api } from '../src/api/client';

const server = setupServer(...handlers);
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => resetBookings());
afterAll(() => server.close());

const base = 'http://localhost';

describe('mock flights API', () => {
  it('searches flights', async () => {
    const flights = await api(base).searchFlights({ from: 'TLV', to: 'JFK', date: '2027-02-01' });
    expect(flights.length).toBeGreaterThanOrEqual(50);
  });

  it('rejects invalid searches', async () => {
    await expect(api(base).searchFlights({ from: 'TLV', to: 'TLV', date: '2027-02-01' })).rejects.toThrow('origin and destination must differ');
  });

  it('fetches a single flight and 404s unknown ids', async () => {
    const [first] = await api(base).searchFlights({ from: 'TLV', to: 'LHR', date: '2027-03-03' });
    expect(await api(base).getFlight(first!.id)).toEqual(first);
    await expect(api(base).getFlight('nope')).rejects.toThrow('flight not found');
  });

  it('creates and reads back a booking', async () => {
    const [f] = await api(base).searchFlights({ from: 'TLV', to: 'JFK', date: '2027-02-01' });
    const booking = await api(base).createBooking({
      flightId: f!.id,
      fare: 'standard',
      passenger: { firstName: 'Ada', lastName: 'Lovelace', dateOfBirth: '1990-12-10' },
      contact: { email: 'ada@example.com', phone: '+972501234567' },
      payment: { cardholder: 'Ada Lovelace', last4: '4242' },
    });
    expect(booking.id).toMatch(/^BK-[A-Z0-9]{6}$/);
    expect(booking.total).toBe(f!.fares.standard);
    expect(await api(base).getBooking(booking.id)).toEqual(booking);
  });
});
