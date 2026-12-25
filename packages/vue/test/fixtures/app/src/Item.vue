<script setup lang="ts">
defineProps<{ item: { id: string; name: string } }>();
defineEmits<{ remove: [id: string] }>();
</script>

<template>
  <li>{{ item.name }} <button @click="$emit('remove', item.id)">Remove item</button></li>
</template>
