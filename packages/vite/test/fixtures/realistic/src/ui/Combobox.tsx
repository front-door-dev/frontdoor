import { useState } from 'react';

export function Combobox({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  return (
    <div>
      <label htmlFor={label}>{label}</label>
      <input id={label} role="combobox" value={text} onChange={(e) => setText(e.target.value)} />
      <ul role="listbox">
        {['TLV', 'JFK'].map((c) => (
          <li key={c} role="option" onMouseDown={() => onChange(c)}>
            {c}
          </li>
        ))}
      </ul>
    </div>
  );
}
