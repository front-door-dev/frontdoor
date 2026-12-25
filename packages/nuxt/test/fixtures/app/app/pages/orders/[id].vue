<script setup lang="ts">
definePageMeta({ layout: 'admin', title: 'Order' });
const lines = ref([{ sku: 'a' }]);
const drop = (sku: string) => {
  lines.value = lines.value.filter((l) => l.sku !== sku);
};
</script>

<template>
  <main>
    <p v-for="line in lines" :key="line.sku">{{ line.sku }} <button @click="drop(line.sku)">Drop line</button></p>
  </main>
</template>
