import { useEffect, useId, useState } from 'react';
import { useNavigate } from 'react-router';
import { FARE_CLASSES, type FareClass, type Flight } from '../data/flights';
import { duration, stopsLabel, time } from './FlightCard';

export function FlightDetailsModal({ flight, passengers, onClose }: { flight: Flight; passengers: number; onClose: () => void }) {
  const navigate = useNavigate();
  const titleId = useId();
  const [fare, setFare] = useState<FareClass | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const continueToCheckout = () => {
    if (!fare) return;
    navigate(`/checkout/${flight.id}?${new URLSearchParams({ fare, passengers: String(passengers) })}`);
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(e) => e.stopPropagation()}>
        <h2 id={titleId} style={{ marginTop: 0 }}>
          {flight.airline} {flight.flightNumber}
        </h2>
        <p>
          {flight.from} → {flight.to} · {flight.departs.slice(0, 10)}
        </p>
        <p className="muted">
          Departs {time(flight.departs)}, arrives {time(flight.arrives)} · {duration(flight.durationMin)} · {stopsLabel(flight.stops)}
        </p>

        <h3>Choose a fare</h3>
        <div className="fares">
          {FARE_CLASSES.map((f) => (
            <button key={f.id} type="button" className="fare" aria-pressed={fare === f.id} onClick={() => setFare(f.id)}>
              <strong>{f.label}</strong>
              <div className="price">${flight.fares[f.id] * passengers}</div>
              <small className="muted">{f.perks}</small>
            </button>
          ))}
        </div>
        <p className="muted">Total for {passengers} passenger(s).</p>

        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" onClick={onClose}>
            Close
          </button>
          <button type="button" className="primary" disabled={!fare} onClick={continueToCheckout}>
            Continue to checkout
          </button>
        </div>
      </div>
    </div>
  );
}
