import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { setupServer } from 'msw/node';
import { handlers } from '../src/api/handlers';
import { routes } from '../src/routes';
import { flightsFor } from '../src/data/flights';

const server = setupServer(...handlers);
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterAll(() => server.close());

const flight = flightsFor('TLV', 'JFK', '2027-02-01')[3]!;

function setup(path = `/checkout/${flight.id}?fare=flex&passengers=2`) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return { router, user: userEvent.setup() };
}

async function fillDetails(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText(/first name/i), 'Ada');
  await user.type(screen.getByLabelText(/last name/i), 'Lovelace');
  await user.type(screen.getByLabelText(/date of birth/i), '1990-12-10');
  await user.type(screen.getByLabelText(/email/i), 'ada@example.com');
  await user.type(screen.getByLabelText(/phone/i), '+972501234567');
  await user.type(screen.getByLabelText(/name on card/i), 'Ada Lovelace');
  await user.type(screen.getByLabelText(/card number/i), '4242424242424242');
  await user.type(screen.getByLabelText(/expiry/i), '12/30');
  await user.type(screen.getByLabelText(/cvc/i), '123');
}

describe('CheckoutPage', () => {
  it('shows the trip summary and total', async () => {
    setup();
    expect(await screen.findByRole('heading', { name: /checkout/i })).toBeInTheDocument();
    expect(screen.getByText(`${flight.airline} ${flight.flightNumber}`)).toBeInTheDocument();
    expect(screen.getByText(`Total: $${flight.fares.flex * 2}`)).toBeInTheDocument();
  });

  it('shows validation errors on the details step', async () => {
    const { user } = setup();
    await user.click(await screen.findByRole('button', { name: /review booking/i }));
    expect(await screen.findByText(/first name is required/i)).toBeInTheDocument();
    expect(screen.getByText(/enter a valid email/i)).toBeInTheDocument();
    expect(screen.getByText(/card number is invalid/i)).toBeInTheDocument();
  });

  it('reviews then confirms the booking and lands on confirmation', async () => {
    const { user, router } = setup();
    await fillDetails(user);
    await user.click(screen.getByRole('button', { name: /review booking/i }));
    expect(await screen.findByRole('heading', { name: /review your booking/i })).toBeInTheDocument();
    expect(screen.getByText(/ada lovelace/i)).toBeInTheDocument();
    expect(screen.getByText(/card ending 4242/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /confirm and pay/i }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/confirmation\/BK-/));
    expect(await screen.findByRole('heading', { name: /booking confirmed/i })).toBeInTheDocument();
    expect(screen.getByText(/BK-[A-Z0-9]{6}/)).toBeInTheDocument();
  });

  it('can go back from review to edit details', async () => {
    const { user } = setup();
    await fillDetails(user);
    await user.click(screen.getByRole('button', { name: /review booking/i }));
    await user.click(await screen.findByRole('button', { name: /edit details/i }));
    expect(await screen.findByLabelText(/first name/i)).toHaveValue('Ada');
  });

  it('shows an error for an unknown flight', async () => {
    setup('/checkout/XXX-YYY-20270201-1?fare=basic');
    expect(await screen.findByRole('alert')).toHaveTextContent(/flight not found/i);
  });
});
