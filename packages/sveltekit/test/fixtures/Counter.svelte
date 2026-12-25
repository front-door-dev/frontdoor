<script>
  import { onMount } from 'svelte';
  import { useFrontdoor } from '../../src/context';
  import { navigating } from '../app-state';

  let { onstate } = $props();
  let n = $state(0);
  let page = $state('');
  const frontdoor = useFrontdoor();
  onMount(() => onstate(frontdoor));

  // Like a page whose `load` takes a while.
  function go() {
    navigating.to = {};
    setTimeout(() => {
      page = 'Slow page';
      navigating.to = null;
    }, 400);
  }
</script>

<p>Count {n}</p>
<button data-fd-id="fd-add" onclick={() => n++}>Add</button>
<button data-fd-id="fd-go" onclick={go}>Go</button>
<p>{page}</p>
