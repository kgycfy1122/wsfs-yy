<script setup lang="ts" generic="T">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{
  items: T[]
  itemKey: (item: T) => string
  activeKey?: string
  itemSize: number
  horizontalItemSize?: number
}>()
const viewport = ref<HTMLElement | null>(null)
const position = ref(0)
const extent = ref(0)
const horizontal = ref(false)
const size = computed(() => horizontal.value ? props.horizontalItemSize! : props.itemSize)
const start = computed(() => Math.max(0, Math.floor(position.value / size.value) - 3))
const end = computed(() => Math.min(props.items.length, Math.ceil((position.value + extent.value) / size.value) + 3))
const visibleItems = computed(() => props.items.slice(start.value, end.value))
const lengthStyle = (length: number) => ({ [horizontal.value ? 'width' : 'height']: `${length}px`, flex: '0 0 auto' })
let observer: ResizeObserver | undefined
let media: MediaQueryList | undefined
let frame = 0

function measure() {
  const element = viewport.value
  if (!element) return
  extent.value = horizontal.value ? element.clientWidth : element.clientHeight
  position.value = horizontal.value ? element.scrollLeft : element.scrollTop
}
function onScroll() {
  if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure() })
}
function reveal(index: number) {
  const element = viewport.value
  if (!element || index < 0) return
  const from = index * size.value, to = from + size.value
  const offset = from < position.value ? from : to > position.value + extent.value ? to - extent.value : position.value
  element.scrollTo(horizontal.value ? { left: offset, behavior: 'instant' } : { top: offset, behavior: 'instant' })
  measure()
}
function revealActive() {
  if (props.activeKey) reveal(props.items.findIndex((item) => props.itemKey(item) === props.activeKey))
}
function updateDirection() {
  const index = Math.floor(position.value / size.value)
  horizontal.value = Boolean(props.horizontalItemSize && media?.matches)
  void nextTick(() => { measure(); reveal(index) })
}
async function onKeydown(event: KeyboardEvent) {
  const row = (event.target as HTMLElement).closest<HTMLElement>('[data-virtual-index]')
  if (!row || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const index = Number(row.dataset.virtualIndex)
  const previous = horizontal.value ? 'ArrowLeft' : 'ArrowUp'
  const next = horizontal.value ? 'ArrowRight' : 'ArrowDown'
  let target: number
  if (event.key === previous) target = index - 1
  else if (event.key === next) target = index + 1
  else if (event.key === 'Home') target = 0
  else if (event.key === 'End') target = props.items.length - 1
  else if (event.key === 'PageDown') target = index + Math.max(1, Math.floor(extent.value / size.value))
  else if (event.key === 'PageUp') target = index - Math.max(1, Math.floor(extent.value / size.value))
  else return
  event.preventDefault()
  target = Math.max(0, Math.min(props.items.length - 1, target))
  reveal(target)
  await nextTick()
  viewport.value?.querySelector<HTMLElement>(`[data-virtual-index="${target}"] button`)?.focus({ preventScroll: true })
}

watch(() => props.items, async () => {
  viewport.value?.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  position.value = 0
  await nextTick()
  measure()
  revealActive()
})
watch(() => props.activeKey, async () => { await nextTick(); revealActive() })
onMounted(() => {
  media = window.matchMedia('(max-width: 720px)')
  horizontal.value = Boolean(props.horizontalItemSize && media.matches)
  media.addEventListener('change', updateDirection)
  observer = new ResizeObserver(measure)
  if (viewport.value) observer.observe(viewport.value)
  measure()
  void nextTick(revealActive)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  media?.removeEventListener('change', updateDirection)
  cancelAnimationFrame(frame)
})
</script>

<template>
  <div ref="viewport" class="virtual-list" :class="{ 'virtual-list--horizontal': horizontal }" role="list" @scroll.passive="onScroll" @keydown="onKeydown">
    <div :style="lengthStyle(start * size)" aria-hidden="true"></div>
    <div v-for="(item, offset) in visibleItems" :key="itemKey(item)" :style="lengthStyle(size)" :data-virtual-index="start + offset" role="listitem" :aria-posinset="start + offset + 1" :aria-setsize="items.length">
      <slot :item="item" :index="start + offset" />
    </div>
    <div :style="lengthStyle(Math.max(0, items.length - end) * size)" aria-hidden="true"></div>
  </div>
</template>

<style scoped>
.virtual-list { min-height: 0; overflow: auto; overflow-anchor: none; }
.virtual-list--horizontal { display: flex; }
</style>
