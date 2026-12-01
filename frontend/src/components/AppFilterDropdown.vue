<script setup lang='ts'>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useAttrs, useId, watch } from 'vue'
import type { CSSProperties } from 'vue'

defineOptions({ inheritAttrs: false })
const props = withDefaults(defineProps<{
  label: string
  appliedCount?: number
  width?: number
  align?: 'start' | 'end'
  disabled?: boolean
  panelLabel?: string
  hideChevron?: boolean
}>(), { appliedCount: 0, width: 340, align: 'end', disabled: false, hideChevron: false })
const emit = defineEmits<{ open: [] }>()

const attrs = useAttrs()
const dropdownId = `app-filter-dropdown-${useId()}`
const trigger = ref<HTMLButtonElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const isOpen = ref(false)
const panelStyle = ref<CSSProperties>({ visibility: 'hidden' })
const triggerLabel = computed(() => {
  const label = String(attrs['aria-label'] ?? props.label)
  return props.appliedCount > 0 ? `${label}，${props.appliedCount} 组筛选已启用` : label
})

function positionPanel() {
  if (!trigger.value || !panel.value) return
  const rect = trigger.value.getBoundingClientRect()
  const gutter = 10
  const width = Math.min(props.width, window.innerWidth - gutter * 2)
  const anchorLeft = props.align === 'start' ? rect.left : rect.right - width
  const left = Math.min(Math.max(anchorLeft, gutter), window.innerWidth - width - gutter)
  const maxHeight = Math.min(480, window.innerHeight - gutter * 2)
  const height = Math.min(panel.value.scrollHeight, maxHeight)
  const below = window.innerHeight - gutter - rect.bottom - 6
  const above = rect.top - gutter - 6
  const openBelow = below >= height || below >= above
  const availableHeight = Math.max(120, Math.min(maxHeight, openBelow ? below : above))
  const top = openBelow ? rect.bottom + 6 : rect.top - Math.min(height, availableHeight) - 6
  panelStyle.value = {
    left: `${left}px`, top: `${Math.max(gutter, top)}px`, width: `${width}px`,
    maxHeight: `${availableHeight}px`, visibility: 'visible',
  }
}

async function openMenu() {
  if (props.disabled || isOpen.value) return
  emit('open')
  panelStyle.value = { visibility: 'hidden' }
  isOpen.value = true
  await nextTick()
  positionPanel()
  panel.value?.querySelector<HTMLElement>('input:not([disabled]), button:not([disabled])')?.focus()
}

function closeMenu(restoreFocus = false) {
  isOpen.value = false
  if (restoreFocus) void nextTick(() => trigger.value?.focus())
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && isOpen.value) {
    event.preventDefault()
    closeMenu(true)
  }
}

function handleFocusout() {
  window.setTimeout(() => {
    const active = document.activeElement
    if (active && (panel.value?.contains(active) || trigger.value?.contains(active))) return
    closeMenu()
  }, 0)
}

function handleOutsidePointer(event: PointerEvent) {
  const target = event.target
  if (!(target instanceof Node)) return
  if (trigger.value?.contains(target) || panel.value?.contains(target)) return
  closeMenu()
}

function updatePosition() { if (isOpen.value) positionPanel() }
watch(() => props.disabled, (disabled) => { if (disabled) closeMenu() })
onMounted(() => {
  document.addEventListener('pointerdown', handleOutsidePointer)
  window.addEventListener('resize', updatePosition)
  window.addEventListener('scroll', updatePosition, true)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleOutsidePointer)
  window.removeEventListener('resize', updatePosition)
  window.removeEventListener('scroll', updatePosition, true)
})
</script>

<template>
  <div class='app-filter-dropdown'>
    <button
      ref='trigger'
      v-bind='$attrs'
      type='button'
      class='app-filter-dropdown__trigger'
      :aria-label='triggerLabel'
      aria-haspopup='dialog'
      :aria-expanded='isOpen'
      :aria-controls='isOpen ? dropdownId : undefined'
      :disabled='props.disabled'
      @click='isOpen ? closeMenu() : openMenu()'
      @keydown='handleKeydown'
    >
      <slot name='trigger'><span>{{ props.label }}</span></slot>
      <span v-if='props.appliedCount > 0' class='app-filter-dropdown__count' aria-hidden='true'>{{ props.appliedCount }}</span>
      <span v-if='!props.hideChevron' class='app-filter-dropdown__chevron' aria-hidden='true'></span>
    </button>

    <Teleport to='body'>
      <div v-if='isOpen' :id='dropdownId' ref='panel' class='app-filter-dropdown__panel' :style='panelStyle' role='dialog' :aria-label='props.panelLabel || (props.label.endsWith("筛选") ? props.label : `${props.label}筛选`)' @keydown='handleKeydown' @focusout='handleFocusout'>
        <slot :close='closeMenu' />
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.app-filter-dropdown { display: inline-flex; min-width: 0; max-width: 100%; vertical-align: middle; }
.app-filter-dropdown__trigger { display: inline-flex; min-width: 0; min-height: 30px; align-items: center; gap: 7px; padding: 0 10px; color: var(--on-surface-muted); background: var(--surface); border: 1px solid var(--divider); border-radius: 999px; cursor: pointer; font: inherit; font-size: 10px; white-space: nowrap; transition: border-color 140ms ease, box-shadow 140ms ease; }
.app-filter-dropdown__trigger:hover:not(:disabled), .app-filter-dropdown__trigger[aria-expanded='true'] { color: var(--on-surface); border-color: color-mix(in srgb, var(--primary) 46%, var(--divider)); }
.app-filter-dropdown__trigger:focus-visible { border-color: var(--primary); outline: 0; box-shadow: 0 0 0 3px rgb(34 112 47 / 12%); }
.app-filter-dropdown__trigger:disabled { color: var(--on-surface-subtle); background: var(--surface-alt); cursor: not-allowed; }
.app-filter-dropdown__count { display: grid; min-width: 17px; height: 17px; place-items: center; padding-inline: 4px; color: var(--on-primary); background: var(--primary); border-radius: 999px; font-size: 9px; font-weight: 600; }
.app-filter-dropdown__chevron { width: 7px; height: 7px; flex: 0 0 7px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: translateY(-2px) rotate(45deg); transition: transform 140ms ease; }
.app-filter-dropdown__trigger[aria-expanded='true'] .app-filter-dropdown__chevron { transform: translateY(2px) rotate(225deg); }
.app-filter-dropdown__panel { position: fixed; z-index: 110; overflow: auto; padding: 8px; color: var(--on-surface); background: var(--surface); border: 1px solid var(--divider); border-radius: 8px; box-shadow: 0 12px 30px rgb(20 21 25 / 14%), 0 2px 6px rgb(20 21 25 / 6%); animation: filter-dropdown-in 120ms cubic-bezier(0.2, 0, 0, 1) both; scrollbar-color: var(--divider) transparent; scrollbar-width: thin; }
@keyframes filter-dropdown-in { from { opacity: 0; transform: translateY(-3px) scale(0.99); } to { opacity: 1; transform: translateY(0) scale(1); } }
@media (prefers-reduced-motion: reduce) { .app-filter-dropdown__trigger, .app-filter-dropdown__chevron { transition: none; } .app-filter-dropdown__panel { animation: none; } }
</style>
