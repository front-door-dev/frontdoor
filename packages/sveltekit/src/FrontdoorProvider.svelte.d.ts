import type { Component, Snippet } from 'svelte';
import type { FrontdoorRuntimeOptions } from '@front-door/adapter-kit';

export interface FrontdoorProviderProps extends FrontdoorRuntimeOptions {
  children?: Snippet;
}

/**
 * Makes the app agent-ready. Put it around the root layout:
 *
 * ```svelte
 * <FrontdoorProvider {manifest} {subscribe}>{@render children()}</FrontdoorProvider>
 * ```
 */
declare const FrontdoorProvider: Component<FrontdoorProviderProps>;
export default FrontdoorProvider;
