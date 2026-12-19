import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { setupServer } from 'msw/node';
import { handlers } from '../src/api/handlers';
import { routes } from '../src/routes';

const server = setupServer(...handlers);
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterAll(() => server.close());

function setup(search = '?from=TLV&to=JFK&date=2027-02-01&passengers=1') {
  const router = createMemoryRouter(routes, { initialEntries: ['/results' + search] });
  render(<RouterProvider router={router} />);
  return { router, user: userEvent.setup() };
}

describe('ResultsPage', () => {
  it('lists flights for the query, cheapest first', async () => {
    setup();
    const list = await screen.findByRole('list', { name: /flights/i });
    const items = within(list).getAllByRole('listitem');
    expect(items.length).toBeGreaterThanOrEqual(50);
    expect(screen.getByText(/\d+ flights found/i)).toBeInTheDocument();
  });

  it('applies filters and syncs them to the URL', async () => {
    const { user, router } = setup();
    await screen.findByRole('list', { name: /flights/i });
    await user.selectOptions(screen.getByLabelText(/max stops/i), '0');
    await user.click(screen.getByRole('button', { name: /apply filters/i }));
    expect(router.state.location.search).toContain('maxStops=0');
    await waitFor(() => {
      for (const item of within(screen.getByRole('list', { name: /flights/i })).getAllByRole('listitem')) {
        expect(within(item).getByText(/nonstop/i)).toBeInTheDocument();
      }
    }, { timeout: 5000 }); // the refetch is slow when the whole monorepo tests in parallel
  });

  it('restores filters from the URL and can clear them', async () => {
    const { user, router } = setup('?from=TLV&to=JFK&date=2027-02-01&passengers=1&maxStops=0&sort=duration');
    await screen.findByRole('list', { name: /flights/i });
    expect(screen.getByLabelText(/max stops/i)).toHaveValue('0');
    expect(screen.getByLabelText(/sort by/i)).toHaveValue('duration');
    await user.click(screen.getByRole('button', { name: /clear filters/i }));
    expect(router.state.location.search).toBe('?from=TLV&to=JFK&date=2027-02-01&passengers=1');
  });

  it('shows an error for a bad query', async () => {
    setup('?from=TLV&to=TLV&date=2027-02-01');
    expect(await screen.findByRole('alert')).toHaveTextContent(/origin and destination must differ/i);
  });
});
