import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { api } from '../api/client';
import { AIRPORTS, type Flight } from '../data/flights';
import { FlightCard } from '../components/FlightCard';
import { FiltersPanel } from '../components/FiltersPanel';
import { FlightDetailsModal } from '../components/FlightDetailsModal';
import { applyFilters, FILTER_PARAMS, filtersFromParams, filtersToParams, type Filters } from '../search/filters';

const city = (code: string | null) => AIRPORTS.find((a) => a.code === code)?.city ?? code ?? '?';

export function ResultsPage() {
  const [params, setParams] = useSearchParams();
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const date = params.get('date') ?? '';
  const [flights, setFlights] = useState<Flight[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Flight | null>(null);
  const passengers = Math.max(1, Number(params.get('passengers')) || 1);

  useEffect(() => {
    let live = true;
    setFlights(null);
    setError(null);
    api()
      .searchFlights({ from, to, date })
      .then((f) => live && setFlights(f))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [from, to, date]);

  const query = params.toString();
  const filters = useMemo(() => filtersFromParams(new URLSearchParams(query)), [query]);
  const visible = useMemo(() => (flights ? applyFilters(flights, filters) : []), [flights, filters]);

  const setFilters = (f: Filters | null) => {
    const next = new URLSearchParams(params);
    for (const k of FILTER_PARAMS) next.delete(k);
    if (f) for (const [k, v] of filtersToParams(f)) next.set(k, v);
    setParams(next);
  };

  return (
    <section>
      <h1>
        Flights from {city(from)} to {city(to)}
      </h1>
      <p className="muted">
        {date} · {passengers} passenger(s)
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!error && !flights && <p>Searching flights…</p>}
      {flights && (
        <div className="layout-results">
          <FiltersPanel key={params.toString()} value={filters} onApply={setFilters} onClear={() => setFilters(null)} />
          <div className="grid">
            <p>
              <strong>{visible.length} flights found</strong>
            </p>
            <ul aria-label="Flights" className="grid" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {visible.map((f) => (
                <li key={f.id}>
                  <FlightCard flight={f} onViewDetails={() => setSelected(f)} />
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {selected && <FlightDetailsModal flight={selected} passengers={passengers} onClose={() => setSelected(null)} />}
    </section>
  );
}
