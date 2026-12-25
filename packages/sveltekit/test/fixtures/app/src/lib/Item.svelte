<script>
  let { item, onremove } = $props();
</script>

<li>{item.name} <button onclick={onremove}>Remove item</button></li>
