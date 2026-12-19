import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { routes } from '../src/routes';

const renderAt = (path: string) => render(<RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />);

describe('app shell', () => {
  it('renders the layout and search page at /', async () => {
    renderAt('/');
    expect(screen.getByRole('link', { name: /skybook/i })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 1, name: /where to next/i })).toBeInTheDocument();
  });

  it('shows a not-found page for unknown routes', async () => {
    renderAt('/nope');
    expect(await screen.findByRole('heading', { name: /page not found/i })).toBeInTheDocument();
  });
});
