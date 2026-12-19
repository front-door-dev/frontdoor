import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api/client';
import type { Booking } from '../api/types';

export function ConfirmationPage() {
  const { bookingId = '' } = useParams();
  const [booking, setBooking] = useState<Booking | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api()
      .getBooking(bookingId)
      .then(setBooking)
      .catch((e: Error) => setError(e.message));
  }, [bookingId]);

  if (error)
    return (
      <p role="alert" className="error">
        {error}
      </p>
    );
  if (!booking) return <p>Loading booking…</p>;

  return (
    <section className="card grid">
      <h1>Booking confirmed</h1>
      <p>
        Reference <strong>{booking.id}</strong>
      </p>
      <p>
        {booking.flight.airline} {booking.flight.flightNumber} · {booking.flight.from} → {booking.flight.to} · {booking.flight.departs.replace('T', ' ')}
      </p>
      <p>
        {booking.passenger.firstName} {booking.passenger.lastName} · total charged ${booking.total}
      </p>
      <p className="muted">An e-ticket was sent to {booking.contact.email}.</p>
      <Link to="/">Book another flight</Link>
    </section>
  );
}
