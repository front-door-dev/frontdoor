<script setup lang="ts">
const { count, add } = useCart();
</script>

<template>
  <main>
    <p>In cart: {{ count }}</p>
    <BaseButton @click="add">Add to cart</BaseButton>
  </main>
</template>
