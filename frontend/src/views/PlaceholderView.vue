<script setup lang='ts'>
defineProps<{ title: string; description: string }>()
</script>

<template>
  <section class='empty-state' aria-live='polite'>
    <p>{{ description }}</p>
  </section>
</template>
