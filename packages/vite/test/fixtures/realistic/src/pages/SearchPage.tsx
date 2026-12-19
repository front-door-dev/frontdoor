import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useNavigate } from 'react-router';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/Checkbox';
import { Stepper } from '../ui/Stepper';
import { Combobox } from '../ui/Combobox';
import { searchSchema } from '../schemas';

const DEALS = [
  { to: 'ATH', city: 'Athens' },
  { to: 'LIS', city: 'Lisbon' },
];
const AIRLINES = ['LY', 'UA'];

export default function SearchPage() {
  const navigate = useNavigate();
  const [filters, setFilters] = useState({ stops: 'any', airlines: [] as string[], maxPrice: 0, sort: 'best' });
  const [open, setOpen] = useState(false);
  const [adults, setAdults] = useState(1);
  const offers = [{ id: 'o1' }, { id: 'o2' }];
  const { control, register, handleSubmit } = useForm({ resolver: zodResolver(searchSchema) });

  return (
    <div>
      <form onSubmit={handleSubmit((v) => navigate(`/?from=${v.from}`))}>
        <Controller control={control} name="from" render={({ field }) => <Combobox label="From" value={field.value} onChange={field.onChange} />} />
        <Controller control={control} name="to" render={({ field }) => <Combobox label="To" value={field.value} onChange={field.onChange} />} />
        <input type="date" {...register('depart')} />
        <Stepper label="adults" value={adults} onChange={setAdults} />
        <Button type="submit">Search flights</Button>
      </form>

      {DEALS.map((d) => (
        <button key={d.to} type="button" onClick={() => navigate(`/?to=${d.to}`)}>
          <span>{d.city}</span>
          <span>from</span>
        </button>
      ))}

      <aside>
        {(['any', '0', '1'] as const).map((value) => (
          <label key={value}>
            <input type="radio" name="stops" checked={filters.stops === value} onChange={() => setFilters({ ...filters, stops: value })} />
            {value}
          </label>
        ))}
        {AIRLINES.map((code) => (
          <Checkbox key={code} label={code} checked={filters.airlines.includes(code)} onChange={() => setFilters({ ...filters, airlines: [...filters.airlines, code] })} />
        ))}
        <input type="range" aria-label="Maximum price" min={0} max={2000} value={filters.maxPrice} onChange={(e) => setFilters({ ...filters, maxPrice: Number(e.target.value) })} />
        <select aria-label="Sort by" value={filters.sort} onChange={(e) => setFilters({ ...filters, sort: e.target.value })}>
          <option value="best">Best</option>
          <option value="cheapest">Cheapest</option>
        </select>
        <Button variant="primary" onClick={() => setFilters({ stops: 'any', airlines: [], maxPrice: 0, sort: 'best' })}>
          Reset all
        </Button>
      </aside>

      {offers.map((o) => (
        <div key={o.id}>
          <button type="button" onClick={() => setOpen((x) => !x)}>
            {open ? 'Hide details' : 'Flight details'}
          </button>
          <Button onClick={() => navigate(`/checkout/${o.id}`)}>Select</Button>
        </div>
      ))}
    </div>
  );
}
