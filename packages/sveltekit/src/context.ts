import { getContext, setContext } from 'svelte';
import type { FrontdoorStatus } from '@front-door/adapter-kit';

/** What Frontdoor is doing. Reactive. */
export interface FrontdoorState {
  readonly status: FrontdoorStatus;
  readonly error: Error | undefined;
  /** Names of the tools usable right now. */
  readonly tools: readonly string[];
}

const KEY = Symbol.for('frontdoor');

export const provideState = (state: FrontdoorState): FrontdoorState => setContext(KEY, state);

/** Frontdoor's status, tools and last error. Call it while a component inside `<FrontdoorProvider>` starts. */
export function useFrontdoor(): FrontdoorState {
  const state = getContext<FrontdoorState | undefined>(KEY);
  if (!state) throw new Error('useFrontdoor() needs a <FrontdoorProvider> around the component.');
  return state;
}
