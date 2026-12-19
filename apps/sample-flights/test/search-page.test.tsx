import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { routes } from '../src/routes';

function setup() {
  const router = createMemoryRouter(routes, { initialEntries: ['/'] });
  render(<RouterProvider router={router} />);
  return { router, user: userEvent.setup() };
}

describe('SearchPage', () => {
  it('shows Zod validation errors', async () => {
    const { user } = setup();
    await user.click(await screen.findByRole('button', { name: /search flights/i }));
    expect(await screen.findByText(/choose a departure airport/i)).toBeInTheDocument();
    expect(screen.getByText(/choose a destination/i)).toBeInTheDocument();
    expect(screen.getByText(/pick a travel date/i)).toBeInTheDocument();
  });

  it('rejects identical origin and destination', async () => {
    const { user } = setup();
    await user.selectOptions(await screen.findByLabelText(/from/i), 'TLV');
    await user.selectOptions(screen.getByLabelText(/^to$/i), 'TLV');
    await user.type(screen.getByLabelText(/date/i), '2027-02-01');
    await user.click(screen.getByRole('button', { name: /search flights/i }));
    expect(await screen.findByText(/destination must differ/i)).toBeInTheDocument();
  });

  it('navigates to results with the query in the URL', async () => {
    const { user, router } = setup();
    await user.selectOptions(await screen.findByLabelText(/from/i), 'TLV');
    await user.selectOptions(screen.getByLabelText(/^to$/i), 'JFK');
    await user.type(screen.getByLabelText(/date/i), '2027-02-01');
    await user.clear(screen.getByLabelText(/passengers/i));
    await user.type(screen.getByLabelText(/passengers/i), '2');
    await user.click(screen.getByRole('button', { name: /search flights/i }));
    await screen.findByRole('heading', { name: /flights from tel aviv to new york/i });
    expect(router.state.location.pathname).toBe('/results');
    expect(router.state.location.search).toBe('?from=TLV&to=JFK&date=2027-02-01&passengers=2');
  });
});
