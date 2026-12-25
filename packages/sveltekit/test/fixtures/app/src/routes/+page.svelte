<script>
  import Item from '$lib/Item.svelte';

  let items = $state([{ id: 'milk', name: 'Milk' }]);
</script>

<main>
  <ul>
    {#each items as item (item.id)}
      <Item {item} onremove={() => (items = items.filter((x) => x.id !== item.id))} />
    {/each}
  </ul>
  <button onclick={() => (items = [])}>Clear list</button>
  <a href="/items">All items</a>
</main>
