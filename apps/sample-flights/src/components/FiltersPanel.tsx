import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { AIRLINES } from '../data/flights';
import type { Filters } from '../search/filters';

export const filtersFormSchema = z.object({
  sort: z.enum(['price', 'duration', 'departure']).describe('Sort order for results'),
  maxStops: z.enum(['any', '0', '1', '2']).describe('Maximum number of stops, or "any"'),
  maxPrice: z.string().regex(/^\d*$/, 'Enter a whole number').describe('Maximum basic fare in USD; empty for no limit'),
  airlines: z.array(z.enum(AIRLINES)).describe('Only show these airlines; empty for all'),
});
type FiltersForm = z.infer<typeof filtersFormSchema>;

const toForm = (f: Filters): FiltersForm => ({
  sort: f.sort,
  maxStops: f.maxStops === null ? 'any' : (String(Math.min(f.maxStops, 2)) as FiltersForm['maxStops']),
  maxPrice: f.maxPrice === null ? '' : String(f.maxPrice),
  airlines: f.airlines.filter((a): a is (typeof AIRLINES)[number] => (AIRLINES as readonly string[]).includes(a)),
});

const fromForm = (v: FiltersForm): Filters => ({
  sort: v.sort,
  maxStops: v.maxStops === 'any' ? null : Number(v.maxStops),
  maxPrice: v.maxPrice === '' ? null : Number(v.maxPrice),
  airlines: v.airlines,
});

export function FiltersPanel({ value, onApply, onClear }: { value: Filters; onApply: (f: Filters) => void; onClear: () => void }) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<FiltersForm>({ resolver: zodResolver(filtersFormSchema), defaultValues: toForm(value) });

  return (
    <form className="card filters" aria-label="Filters" onSubmit={handleSubmit((v) => onApply(fromForm(v)))}>
      <fieldset>
        <label>
          Sort by
          <select {...register('sort')}>
            <option value="price">Lowest price</option>
            <option value="duration">Shortest duration</option>
            <option value="departure">Earliest departure</option>
          </select>
        </label>
      </fieldset>
      <fieldset>
        <label>
          Max stops
          <select {...register('maxStops')}>
            <option value="any">Any</option>
            <option value="0">Nonstop only</option>
            <option value="1">Up to 1 stop</option>
            <option value="2">Up to 2 stops</option>
          </select>
        </label>
      </fieldset>
      <fieldset>
        <label>
          Max price (USD)
          <input inputMode="numeric" placeholder="No limit" {...register('maxPrice')} aria-invalid={!!errors.maxPrice} />
          {errors.maxPrice && <span className="error">{errors.maxPrice.message}</span>}
        </label>
      </fieldset>
      <fieldset>
        <legend>Airlines</legend>
        {AIRLINES.map((a) => (
          <label key={a} className="check">
            <input type="checkbox" value={a} {...register('airlines')} /> {a}
          </label>
        ))}
      </fieldset>
      <div className="row">
        <button type="submit" className="primary">
          Apply filters
        </button>
        <button type="button" onClick={onClear}>
          Clear filters
        </button>
      </div>
    </form>
  );
}
