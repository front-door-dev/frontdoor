import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useNavigate } from 'react-router';
import { AIRPORTS } from '../data/flights';
import { searchSchema, type SearchValues } from '../search/schema';

export function SearchPage() {
  const navigate = useNavigate();
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<SearchValues>({ resolver: zodResolver(searchSchema), defaultValues: { passengers: 1 } });

  const onSearch = (v: SearchValues) => {
    navigate(`/results?${new URLSearchParams({ from: v.from, to: v.to, date: v.date, passengers: String(v.passengers) })}`);
  };

  return (
    <section>
      <h1>Where to next?</h1>
      <form className="card grid" onSubmit={handleSubmit(onSearch)} noValidate>
        <div className="row">
          <label>
            From
            <select {...register('from')} defaultValue="" aria-invalid={!!errors.from}>
              <option value="" disabled>
                Select airport
              </option>
              {AIRPORTS.map((a) => (
                <option key={a.code} value={a.code}>
                  {a.city} ({a.code})
                </option>
              ))}
            </select>
            {errors.from && <span className="error">{errors.from.message}</span>}
          </label>
          <label>
            To
            <select {...register('to')} defaultValue="" aria-invalid={!!errors.to}>
              <option value="" disabled>
                Select airport
              </option>
              {AIRPORTS.map((a) => (
                <option key={a.code} value={a.code}>
                  {a.city} ({a.code})
                </option>
              ))}
            </select>
            {errors.to && <span className="error">{errors.to.message}</span>}
          </label>
          <label>
            Date
            <input type="date" {...register('date')} aria-invalid={!!errors.date} />
            {errors.date && <span className="error">{errors.date.message}</span>}
          </label>
          <label>
            Passengers
            <input type="number" min={1} max={9} {...register('passengers', { valueAsNumber: true })} aria-invalid={!!errors.passengers} />
            {errors.passengers && <span className="error">{errors.passengers.message}</span>}
          </label>
        </div>
        <div>
          <button type="submit" className="primary">
            Search flights
          </button>
        </div>
      </form>
    </section>
  );
}
