import type { FrontdoorManifest } from '../../src/ir';

/** A small but realistic manifest used across core tests. */
export const flightsManifest: FrontdoorManifest = {
  irVersion: '0.1',
  app: { name: 'SkyBook', description: 'Book flights', framework: 'react' },
  routes: [
    { id: 'route:/', path: '/', title: 'Search flights', params: [] },
    { id: 'route:/results', path: '/results', title: 'Flight results', params: [] },
    { id: 'route:/checkout/:flightId', path: '/checkout/:flightId', title: 'Checkout', params: ['flightId'] },
  ],
  actions: [
    {
      id: 'action:search_flights',
      name: 'search_flights',
      description: 'Search flights by origin, destination and date',
      kind: 'submit',
      routeId: 'route:/',
      bindingId: 'fd-search-form',
      inputSchema: {
        type: 'object',
        properties: {
          origin: { type: 'string', description: 'IATA code', minLength: 3, maxLength: 3 },
          destination: { type: 'string', minLength: 3, maxLength: 3 },
          date: { type: 'string', format: 'date' },
        },
        required: ['origin', 'destination', 'date'],
      },
      guardrails: { confirm: false },
    },
    {
      id: 'action:book_flight',
      name: 'book_flight',
      description: 'Submit the checkout form and pay for the booking',
      kind: 'submit',
      routeId: 'route:/checkout/:flightId',
      bindingId: 'fd-checkout-form',
      inputSchema: {
        type: 'object',
        properties: { fullName: { type: 'string' }, email: { type: 'string', format: 'email' } },
        required: ['fullName', 'email'],
      },
      guardrails: { confirm: true, confirmMessage: 'Confirm booking and payment?' },
    },
  ],
};
