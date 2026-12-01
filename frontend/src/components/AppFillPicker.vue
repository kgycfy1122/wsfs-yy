<script setup lang='ts'>
import { Check, PaintBucket } from '@lucide/vue'
import AppFilterDropdown from './AppFilterDropdown.vue'

const props = defineProps<{ label: string; value: string | null; colors: { value: string; label: string }[]; disabled?: boolean }>()
const emit = defineEmits<{ change: [value: string | null] }>()
function choose(value: string | null, close: (restoreFocus?: boolean) => void) { emit('change', value); close(true) }
</script>

<template>
  <AppFilterDropdown class='fill-picker-trigger' label='填色' :aria-label='`${props.label}填色`' :title='`${props.label}填色`' :panel-label='`${props.label}填色`' :width='184' :disabled='props.disabled' hide-chevron>
    <template #trigger><PaintBucket :size='13' aria-hidden='true' /></template>
    <template #default='{ close }'>
      <div class='fill-swatches' role='group' :aria-label='`${props.label}颜色`'>
        <button v-for='color in props.colors' :key='color.value' type='button' class='fill-swatch' :style='{ backgroundColor: color.value }' :aria-label='color.label' :title='color.label' :aria-pressed='props.value === color.value' :disabled='props.disabled' @click='choose(color.value, close)'><Check v-if='props.value === color.value' :size='14' aria-hidden='true' /></button>
      </div>
      <button type='button' class='fill-clear' :disabled='props.disabled || !props.value' @click='choose(null, close)'>清除填色</button>
    </template>
  </AppFilterDropdown>
</template>

<style scoped>
:deep(.fill-picker-trigger) { justify-content: center; width: 24px; min-height: 24px; height: 24px; padding: 0; border-color: transparent; border-radius: 8px; color: #6f7078; background: transparent; }
:deep(.fill-picker-trigger:hover:not(:disabled)) { color: #22702f; background: #f0f0f2; }
.fill-swatches { display: grid; grid-template-columns: repeat(6, 1fr); gap: 4px; padding: 4px 0 8px; }
.fill-swatch { display: inline-flex; align-items: center; justify-content: center; height: 24px; min-width: 0; padding: 0; border: 1px solid #1415191a; border-radius: 8px; color: #141519; cursor: pointer; }
.fill-swatch[aria-pressed='true'] { border-color: #22702f; }
.fill-clear { width: 100%; height: 32px; padding: 0 8px; border: 0; border-radius: 8px; color: #3b3c42; background: transparent; font: inherit; font-size: 12px; text-align: left; cursor: pointer; }
.fill-clear:hover:not(:disabled) { background: #f0f0f2; }
button:focus-visible { outline: 2px solid #2f9e4b; outline-offset: 2px; }
button:disabled { opacity: .45; cursor: default; }
</style>
