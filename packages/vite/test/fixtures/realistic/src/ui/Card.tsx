import type { ReactNode } from 'react';

/** Doesn't pass extra props on: a key attribute on <Card> never reaches the DOM. */
export function Card({ children }: { children: ReactNode }) {
  return <div className="card">{children}</div>;
}
