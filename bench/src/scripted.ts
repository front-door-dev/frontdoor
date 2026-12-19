import type * as Beta from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { CreateMessage } from './agent';
import { TRAVELER, type BookingTask } from './task';

/**
 * Scripted stand-ins for Claude: the steps a competent agent takes for a task,
 * reading what it needs (list keys, button names) from the observations.
 * Used by e2e tests and by the benchmark's reproducible `scripted` mode.
 */
/** A step may ask to run again next turn (`retry`), e.g. after reading state it lacked. */
type Step = (obs: string) => [string, Record<string, unknown>] | [string, Record<string, unknown>, 'retry'];

function scripted(steps: Step[]): CreateMessage {
  let i = 0;
  return async (params) => {
    const last = params.messages.at(-1)!.content;
    const obs = Array.isArray(last) && last[0]?.type === 'tool_result' ? String(last[0].content) : '';
    const step = steps[i];
    const base = { id: `scripted_${i}`, type: 'message', role: 'assistant', model: 'scripted', stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } };
    if (!step) return { ...base, content: [{ type: 'text', text: `Done. ${obs.split('\n')[0]}` }], stop_reason: 'end_turn' } as unknown as Beta.BetaMessage;
    const [name, input, retry] = step(obs);
    if (!retry) i++;
    return { ...base, content: [{ type: 'tool_use', id: `toolu_${i}`, name, input }], stop_reason: 'tool_use' } as unknown as Beta.BetaMessage;
  };
}

/** First list-item key reported for `tool` in a tool result (diff or state). */
function firstKey(obs: string, tool: string): string | undefined {
  return new RegExp(`${tool}"[^{]*\\{"key":"([^"]+)"`).exec(obs)?.[1];
}

const s = (name: string, input: Record<string, unknown> = {}): Step => () => [name, input];

export function scriptedFrontdoor(t: BookingTask): CreateMessage {
  return scripted([
    s('search_flights', { from: t.from, to: t.to, date: t.date, passengers: t.passengers }),
    s('apply_filters', { sort: 'price', maxStops: t.nonstop ? '0' : 'any', maxPrice: '', airlines: [] }),
    // The filter result's diff already lists the flights: no extra state read.
    (obs) => {
      const key = firstKey(obs, 'view_details');
      return key ? ['view_details', { key }] : ['frontdoor_state', {}, 'retry'];
    },
    s('set_fare', { key: t.fare }),
    s('continue_to_checkout'),
    s('review_booking', TRAVELER),
    s('confirm_and_pay'),
  ]);
}

const fareName = (fare: string) => (obs: string) => {
  const label = fare[0]!.toUpperCase() + fare.slice(1);
  const m = new RegExp(`button "(${label}[^"]*)"`).exec(obs) ?? new RegExp(`<button[^>]*>\\s*(?:<[^>]+>\\s*)*(${label})\\b`).exec(obs);
  if (!m) throw new Error(`fare button ${label} not found in observation`);
  return m[1]!.trim();
};

export function scriptedBaseline(t: BookingTask): CreateMessage {
  const f = (name: string, value: string): Step => s('fill', { role: 'textbox', name, value });
  return scripted([
    s('read_page'),
    s('select_option', { role: 'combobox', name: 'From', value: t.from }),
    s('select_option', { role: 'combobox', name: 'To', value: t.to }),
    f('Date', t.date),
    s('fill', { role: 'spinbutton', name: 'Passengers', value: String(t.passengers) }),
    s('click', { role: 'button', name: 'Search flights' }),
    s('select_option', { role: 'combobox', name: 'Sort by', value: 'price' }),
    s('select_option', { role: 'combobox', name: 'Max stops', value: t.nonstop ? '0' : 'any' }),
    s('click', { role: 'button', name: 'Apply filters' }),
    s('click', { role: 'button', name: 'View details' }),
    (obs) => ['click', { role: 'button', name: fareName(t.fare)(obs) }],
    s('click', { role: 'button', name: 'Continue to checkout' }),
    f('First name', TRAVELER.firstName),
    f('Last name', TRAVELER.lastName),
    f('Date of birth', TRAVELER.dateOfBirth),
    f('Email', TRAVELER.email),
    f('Phone', TRAVELER.phone),
    f('Name on card', TRAVELER.cardholder),
    f('Card number', TRAVELER.cardNumber),
    f('Expiry (MM/YY)', TRAVELER.expiry),
    f('CVC', TRAVELER.cvc),
    s('click', { role: 'button', name: 'Review booking' }),
    s('click', { role: 'button', name: 'Confirm and pay' }),
  ]);
}
