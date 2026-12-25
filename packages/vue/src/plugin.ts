import { inject, readonly, shallowReactive, type InjectionKey, type Plugin } from 'vue';
import type { Router } from 'vue-router';
import { startFrontdoor, type FrontdoorRuntime, type FrontdoorRuntimeOptions, type FrontdoorStatus } from '@front-door/adapter-kit';

export interface FrontdoorOptions extends FrontdoorRuntimeOptions {
  /** The app's router. Default: the one installed with `app.use(router)`. */
  router?: Router;
  /** Start once this is done, for example hydration. */
  after?: Promise<unknown>;
}

/** What Frontdoor is doing. Reactive. */
export interface FrontdoorState {
  readonly status: FrontdoorStatus;
  readonly error: Error | undefined;
  /** Names of the tools usable right now. */
  readonly tools: readonly string[];
}

const KEY: InjectionKey<FrontdoorState> = Symbol('frontdoor');

/**
 * Make the app agent-ready:
 *
 * ```ts
 * import manifest, { subscribe } from 'virtual:frontdoor/manifest';
 * createApp(App).use(router).use(createFrontdoor({ manifest, subscribe })).mount('#app');
 * ```
 *
 * Does nothing during server rendering.
 */
export function createFrontdoor(options: FrontdoorOptions = {}): Plugin {
  return {
    install(app) {
      const state = shallowReactive<{ status: FrontdoorStatus; error: Error | undefined; tools: readonly string[] }>({ status: 'loading', error: undefined, tools: [] });
      app.provide(KEY, readonly(state) as FrontdoorState);
      if (typeof window === 'undefined') return;

      // Lazy pages and guards can take longer than the DOM stays quiet.
      let navigating = false;
      const router = options.router ?? (app.config.globalProperties.$router as Router | undefined);
      const done = () => void (navigating = false);
      const hooks = router ? [router.beforeEach(() => void (navigating = true)), router.afterEach(done), router.onError(done)] : [];

      const { router: _router, after, ...rest } = options;
      let runtime: FrontdoorRuntime | undefined;
      let unmounted = false;
      const start = () => {
        if (unmounted) return;
        const started = (runtime = startFrontdoor({ ...rest, settle: { ...options.settle, isBusy: () => navigating || !!options.settle?.isBusy?.() } }));
        const sync = () => Object.assign(state, { status: started.status, error: started.error, tools: started.tools });
        sync();
        started.onChange(sync);
      };
      if (after) void after.then(start, start);
      else start();

      const { unmount } = app;
      app.unmount = () => {
        for (const remove of hooks) remove();
        unmounted = true;
        runtime?.stop();
        unmount.call(app);
      };
    },
  };
}

/** Frontdoor's status, tools and last error. */
export function useFrontdoor(): FrontdoorState {
  const state = inject(KEY);
  if (!state) throw new Error('useFrontdoor() needs app.use(createFrontdoor()).');
  return state;
}
