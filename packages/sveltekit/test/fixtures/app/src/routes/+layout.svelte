<script>
  import { FrontdoorProvider } from '@front-door/sveltekit';
  import manifest, { subscribe } from 'virtual:frontdoor/manifest';

  let { children } = $props();
</script>

<FrontdoorProvider {manifest} {subscribe}>{@render children()}</FrontdoorProvider>
