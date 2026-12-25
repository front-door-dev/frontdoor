<script setup lang="ts">
import { ref } from 'vue';
import Item from './Item.vue';

const items = ref([{ id: 'a', name: 'Apple' }]);
const remove = (id: string) => {
  items.value = items.value.filter((i) => i.id !== id);
};
</script>

<template>
  <main>
    <Item v-for="i in items" :key="i.id" :item="i" @remove="remove" />
    <button @click="items = []">Clear list</button>
  </main>
</template>
