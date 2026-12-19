import { useState } from 'react';
import { ItemCard } from '../components/ItemCard';
import { CATEGORIES } from '../data';

const ITEMS = ['Boots', 'Sneakers', 'Beanie'];

export function ListPage() {
  const [open, setOpen] = useState<string | null>(null);
  const [cat, setCat] = useState('shoes');
  return (
    <section>
      {CATEGORIES.map((c) => (
        <button key={c.id} type="button" aria-pressed={cat === c.id} onClick={() => setCat(c.id)}>
          {c.label}
        </button>
      ))}
      <ul>
        {ITEMS.map((name) => (
          <li key={name}>
            <ItemCard name={name} onOpen={() => setOpen(name)} />
          </li>
        ))}
      </ul>
      {open && <p>Opened {open}</p>}
    </section>
  );
}
