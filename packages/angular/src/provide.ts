import { DOCUMENT, DestroyRef, InjectionToken, PLATFORM_ID, inject, makeEnvironmentProviders, provideEnvironmentInitializer, signal, type EnvironmentProviders, type Signal } from '@angular/core';
import { NavigationCancel, NavigationEnd, NavigationError, NavigationSkipped, NavigationStart, Router } from '@angular/router';
import { startFrontdoor, type FrontdoorRuntimeOptions, type FrontdoorStatus } from '@front-door/adapter-kit';

export type FrontdoorOptions = FrontdoorRuntimeOptions;

/** What Frontdoor is doing, as signals: `inject(FRONTDOOR).tools()`. */
export interface FrontdoorState {
  status: Signal<FrontdoorStatus>;
  error: Signal<Error | undefined>;
  /** Names of the tools usable right now. */
  tools: Signal<readonly string[]>;
}

interface WritableState {
  status: ReturnType<typeof signal<FrontdoorStatus>>;
  error: ReturnType<typeof signal<Error | undefined>>;
  tools: ReturnType<typeof signal<readonly string[]>>;
}

const STATE = new InjectionToken<WritableState>('frontdoor.state');
export const FRONTDOOR = new InjectionToken<FrontdoorState>('frontdoor');

function start(options: FrontdoorOptions): void {
  if (inject(PLATFORM_ID).toString() !== 'browser' || !inject(DOCUMENT).defaultView) return;
  const state = inject(STATE);
  const router = inject(Router, { optional: true });

  // Lazy pages, guards and resolvers can take longer than the DOM stays quiet.
  let navigating = false;
  const events = router?.events.subscribe((e) => {
    if (e instanceof NavigationStart) navigating = true;
    else if (e instanceof NavigationEnd || e instanceof NavigationCancel || e instanceof NavigationError || e instanceof NavigationSkipped) navigating = false;
  });

  const runtime = startFrontdoor({ ...options, settle: { ...options.settle, isBusy: () => navigating || !!options.settle?.isBusy?.() } });
  const sync = () => {
    state.status.set(runtime.status);
    state.error.set(runtime.error);
    state.tools.set(runtime.tools);
  };
  sync();
  runtime.onChange(sync);
  inject(DestroyRef).onDestroy(() => {
    events?.unsubscribe();
    runtime.stop();
  });
}

/**
 * Make the app agent-ready. Add to the application's providers:
 *
 * ```ts
 * import manifest from 'virtual:frontdoor/manifest';
 * bootstrapApplication(App, { providers: [provideRouter(routes), provideFrontdoor({ manifest })] });
 * ```
 *
 * Does nothing during server rendering.
 */
export function provideFrontdoor(options: FrontdoorOptions = {}): EnvironmentProviders {
  return makeEnvironmentProviders([
    { provide: STATE, useFactory: (): WritableState => ({ status: signal<FrontdoorStatus>('loading'), error: signal<Error | undefined>(undefined), tools: signal<readonly string[]>([]) }) },
    { provide: FRONTDOOR, useExisting: STATE },
    provideEnvironmentInitializer(() => start(options)),
  ]);
}
