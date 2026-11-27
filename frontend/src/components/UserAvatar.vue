<script setup lang='ts'>
defineProps<{
  initials: string
}>()
</script>

<template>
  <span class='user-avatar' aria-hidden='true'>{{ initials }}</span>
</template>

<style scoped>
.user-avatar {
  display: grid;
  width: 40px;
  height: 40px;
  flex: 0 0 40px;
  place-items: center;
  color: #6b5638;
  background: #ebe3d5;
  border: 1px solid #dfd5c3;
  border-radius: 50%;
  box-shadow: none;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.02em;
  line-height: 1;
}

@media (max-width: 680px) {
  .user-avatar {
    width: 34px;
    height: 34px;
    flex-basis: 34px;
  }
}
</style>
