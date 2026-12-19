import type { InputHTMLAttributes, ReactNode } from 'react';

export function Checkbox({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }) {
  return (
    <label>
      <input type="checkbox" {...props} />
      <span>{label}</span>
    </label>
  );
}
