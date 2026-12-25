<script>
  import FrontdoorProvider from '../../src/FrontdoorProvider.svelte';
  import Counter from './Counter.svelte';

  let { manifest, onstate } = $props();
</script>

<FrontdoorProvider {manifest} modelContext={null}><Counter {onstate} /></FrontdoorProvider>
