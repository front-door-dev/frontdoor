<script>
  import { onMount } from 'svelte';
  import { navigating } from '$app/state';
  import { startFrontdoor } from '@front-door/adapter-kit';
  import { provideState } from './context';

  let { children, manifest, subscribe, ...options } = $props();

  let current = $state.raw({ status: 'loading', error: undefined, tools: [] });
  provideState({
    get status() {
      return current.status;
    },
    get error() {
      return current.error;
    },
    get tools() {
      return current.tools;
    },
  });

  // Runs in the browser only, once the page has hydrated.
  onMount(() => {
    const runtime = startFrontdoor({
      ...options,
      manifest,
      subscribe,
      // `load` functions can take longer than the page stays quiet.
      settle: { ...options.settle, isBusy: () => !!navigating.to || !!options.settle?.isBusy?.() },
    });
    const sync = () => (current = { status: runtime.status, error: runtime.error, tools: runtime.tools });
    sync();
    runtime.onChange(sync);
    return () => runtime.stop();
  });
</script>

{@render children?.()}
