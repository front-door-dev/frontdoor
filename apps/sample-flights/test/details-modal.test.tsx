import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { setupServer } from 'msw/node';
import { handlers } from '../src/api/handlers';
import { routes } from '../src/routes';
import { flightsFor } from '../src/data/flights';
import { applyFilters, DEFAULT_FILTERS } from '../src/search/filters';

const server = setupServer(...handlers);
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterAll(() => server.close());

const cheapest = applyFilters(flightsFor('TLV', 'JFK', '2027-02-01'), DEFAULT_FILTERS)[0]!;

async function openFirst() {
  const router = createMemoryRouter(routes, { initialEntries: ['/results?from=TLV&to=JFK&date=2027-02-01&passengers=2'] });
  render(<RouterProvider router={router} />);
  const user = userEvent.setup();
  const first = within(await screen.findByRole('list', { name: /flights/i })).getAllByRole('listitem')[0]!;
  await user.click(within(first).getByRole('button', { name: /view details/i }));
  return { router, user, dialog: await screen.findByRole('dialog') };
}

describe('FlightDetailsModal', () => {
  it('opens with the flight details', async () => {
    const { dialog } = await openFirst();
    expect(dialog).toHaveAccessibleName(`${cheapest.airline} ${cheapest.flightNumber}`);
    expect(within(dialog).getByText(/TLV → JFK/)).toBeInTheDocument();
  });

  it('shows three fares priced for all passengers', async () => {
    const { dialog } = await openFirst();
    const fares = within(dialog).getAllByRole('button', { pressed: false });
    expect(fares.map((b) => b.textContent)).toEqual([
      expect.stringContaining('Basic$' + cheapest.fares.basic * 2),
      expect.stringContaining('Standard$' + cheapest.fares.standard * 2),
      expect.stringContaining('Flex$' + cheapest.fares.flex * 2),
    ]);
  });

  it('requires a fare before continuing, then goes to checkout', async () => {
    const { dialog, user, router } = await openFirst();
    const cont = within(dialog).getByRole('button', { name: /continue to checkout/i });
    expect(cont).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: /standard/i }));
    expect(within(dialog).getByRole('button', { name: /standard/i })).toHaveAttribute('aria-pressed', 'true');
    await user.click(cont);
    await waitFor(() => expect(router.state.location.pathname).toBe('/checkout/' + cheapest.id));
    expect(router.state.location.search).toBe('?fare=standard&passengers=2');
  });

  it('closes with the close button and with Escape', async () => {
    const { dialog, user } = await openFirst();
    await user.click(within(dialog).getByRole('button', { name: /close/i }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const first = within(screen.getByRole('list', { name: /flights/i })).getAllByRole('listitem')[0]!;
    await user.click(within(first).getByRole('button', { name: /view details/i }));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
