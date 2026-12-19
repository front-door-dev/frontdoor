import type { FrontdoorManifest } from '@front-door/core';

/** Manifest for the tiny shop used across the React SDK tests. */
export const shopManifest: FrontdoorManifest = {
  irVersion: '0.1',
  app: { name: 'Shop', framework: 'react' },
  routes: [
    { id: 'route:/', path: '/', title: 'Home', params: [] },
    { id: 'route:/items', path: '/items', title: 'Items', params: [] },
    { id: 'route:/pay/:orderId', path: '/pay/:orderId', title: 'Pay', params: ['orderId'] },
  ],
  actions: [
    {
      id: 'action:find',
      name: 'find',
      description: 'Fill in and submit the "Find" form on /.',
      kind: 'submit',
      routeId: 'route:/',
      component: 'Home',
      bindingId: 'fd-find01',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string', minLength: 2 }, size: { type: 'string', enum: ['s', 'm', 'l'] }, express: { type: 'boolean' }, qty: { type: 'integer', minimum: 1 } },
        required: ['query'],
        additionalProperties: false,
      },
      guardrails: { confirm: false },
    },
    {
      id: 'action:open_item',
      name: 'open_item',
      description: 'Click "Open item" for one list item on /items.',
      kind: 'click',
      routeId: 'route:/items',
      component: 'ItemCard',
      bindingId: 'fd-open01',
      inputSchema: { type: 'object', properties: { key: { type: 'string', enum: ['boots', 'hat'] } }, required: ['key'], additionalProperties: false },
      guardrails: { confirm: false },
    },
    {
      id: 'action:pay_now',
      name: 'pay_now',
      description: 'Click "Pay now" on /pay/:orderId.',
      kind: 'click',
      routeId: 'route:/pay/:orderId',
      component: 'Pay',
      bindingId: 'fd-pay001',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      guardrails: { confirm: true, confirmMessage: 'Charge the card?' },
    },
    {
      id: 'action:sign_out',
      name: 'sign_out',
      description: 'Click "Sign out".',
      kind: 'click',
      component: 'Shell',
      bindingId: 'fd-out001',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      guardrails: { confirm: false },
    },
  ],
};
