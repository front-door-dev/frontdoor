import { createContext, useContext } from 'react';
import type { FrontdoorManifest } from '@front-door/core';

export type FrontdoorStatus = 'disabled' | 'loading' | 'ready' | 'error';

export interface FrontdoorContextValue {
  status: FrontdoorStatus;
  manifest?: FrontdoorManifest;
  error?: Error;
  /** Names of the WebMCP tools available right now (route active + element mounted). */
  tools: string[];
}

export const FrontdoorContext = createContext<FrontdoorContextValue>({ status: 'disabled', tools: [] });

/** Current Frontdoor state. Outside a provider it is inert (`status: 'disabled'`). */
export function useFrontdoor(): FrontdoorContextValue {
  return useContext(FrontdoorContext);
}
