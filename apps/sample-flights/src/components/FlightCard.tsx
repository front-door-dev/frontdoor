import type { Flight } from '../data/flights';

export const stopsLabel = (n: number) => (n === 0 ? 'Nonstop' : n === 1 ? '1 stop' : `${n} stops`);
export const time = (iso: string) => iso.slice(11, 16);
export const duration = (min: number) => `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`;

export function FlightCard({ flight, onViewDetails }: { flight: Flight; onViewDetails: () => void }) {
  return (
    <article className="card flight">
      <div>
        <strong>{flight.airline}</strong> <span className="muted">{flight.flightNumber}</span>
        <div>
          {time(flight.departs)} → {time(flight.arrives)}
        </div>
      </div>
      <div>
        <div>{duration(flight.durationMin)}</div>
        <span className="badge">{stopsLabel(flight.stops)}</span>
      </div>
      <div>
        <div className="muted">from</div>
        <div className="price">${flight.fares.basic}</div>
      </div>
      <button type="button" onClick={onViewDetails}>
        View details
      </button>
    </article>
  );
}
