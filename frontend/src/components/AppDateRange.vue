<script setup lang='ts'>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useAttrs, useId, watch } from 'vue'
import type { CSSProperties } from 'vue'

defineOptions({ inheritAttrs: false })
const props = withDefaults(defineProps<{ start: string; end: string; label?: string; disabled?: boolean; mode?: 'range' | 'single' }>(), { label: '日期范围', disabled: false, mode: 'range' })
const emit = defineEmits<{ 'update:start': [value: string]; 'update:end': [value: string] }>()
const attrs = useAttrs()
const pickerId = `app-date-range-${useId()}`
const trigger = ref<HTMLButtonElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const isOpen = ref(false)
const panelStyle = ref<CSSProperties>({ visibility: 'hidden' })

function parseDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(`${value}T12:00:00`)
  return Number.isNaN(date.getTime()) ? null : date
}
function monthStart(date: Date) { return new Date(date.getFullYear(), date.getMonth(), 1, 12) }
function toIso(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
function shortDate(value: string) {
  const date = parseDate(value)
  return date ? `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}` : value
}

const visibleMonth = ref(monthStart(parseDate(props.start) ?? new Date()))
const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const monthLabel = computed(() => new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long' }).format(visibleMonth.value))
const monthDays = computed(() => {
  const first = monthStart(visibleMonth.value)
  const offset = (first.getDay() + 6) % 7
  const gridStart = new Date(first.getFullYear(), first.getMonth(), 1 - offset, 12)
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + index, 12)
    return { date, value: toIso(date), inMonth: date.getMonth() === first.getMonth() }
  })
})
const triggerLabel = computed(() => {
  if (props.mode === 'single') return props.start ? props.start.replaceAll('-', '/') : props.label
  if (!props.start && !props.end) return props.label
  if (props.start && !props.end) return `${shortDate(props.start)} 起`
  if (!props.start && props.end) return `至 ${shortDate(props.end)}`
  return `${shortDate(props.start)} 至 ${shortDate(props.end)}`
})
const accessibleLabel = computed(() => {
  const label = String(attrs['aria-label'] ?? props.label)
  if (props.mode === 'single') return props.start ? `${label}，${props.start}` : label
  return props.start || props.end ? `${label}，${props.start || '未设开始日期'} 至 ${props.end || '未设结束日期'}` : label
})

function positionPanel() {
  if (!trigger.value || !panel.value) return
  const rect = trigger.value.getBoundingClientRect()
  const gutter = 10
  const width = Math.min(312, window.innerWidth - gutter * 2)
  const left = Math.min(Math.max(rect.left, gutter), window.innerWidth - width - gutter)
  const height = panel.value.offsetHeight
  const below = window.innerHeight - rect.bottom - 6
  const above = rect.top - 6
  const top = below >= height || below >= above ? rect.bottom + 6 : rect.top - height - 6
  panelStyle.value = { left: `${left}px`, top: `${Math.max(gutter, top)}px`, width: `${width}px`, visibility: 'visible' }
}
async function openPicker() {
  if (props.disabled || isOpen.value) return
  visibleMonth.value = monthStart(parseDate(props.start) ?? new Date())
  panelStyle.value = { visibility: 'hidden' }
  isOpen.value = true
  await nextTick()
  positionPanel()
}
function closePicker(restoreFocus = false) {
  isOpen.value = false
  if (restoreFocus) void nextTick(() => trigger.value?.focus())
}
function moveMonth(step: number) {
  visibleMonth.value = new Date(visibleMonth.value.getFullYear(), visibleMonth.value.getMonth() + step, 1, 12)
}
function chooseDate(value: string) {
  if (props.mode === 'single') {
    emit('update:start', value)
    emit('update:end', '')
    closePicker(true)
    return
  }
  if (!props.start || props.end) {
    emit('update:start', value)
    emit('update:end', '')
    visibleMonth.value = monthStart(parseDate(value) ?? new Date())
  } else if (value < props.start) {
    emit('update:start', value)
    emit('update:end', props.start)
    closePicker()
  } else {
    emit('update:end', value)
    closePicker()
  }
}
function isInRange(value: string) { return Boolean(props.start && props.end && value > props.start && value < props.end) }
function clearRange() {
  emit('update:start', '')
  emit('update:end', '')
  if (props.mode === 'single') closePicker(true)
}
function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && isOpen.value) { event.preventDefault(); closePicker(true) }
}
function handleFocusout() {
  window.setTimeout(() => {
    const active = document.activeElement
    if (active && (panel.value?.contains(active) || trigger.value?.contains(active))) return
    closePicker()
  }, 0)
}
function handleOutsidePointer(event: PointerEvent) {
  const target = event.target
  if (!(target instanceof Node)) return
  if (trigger.value?.contains(target) || panel.value?.contains(target)) return
  closePicker()
}
function updatePosition() { if (isOpen.value) positionPanel() }
watch(() => props.disabled, (disabled) => { if (disabled) closePicker() })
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
  <div class='app-date-range'>
    <button
      ref='trigger'
      v-bind='$attrs'
      type='button'
      class='app-date-range__trigger'
      :aria-label='accessibleLabel'
      aria-haspopup='dialog'
      :aria-expanded='isOpen'
      :aria-controls='isOpen ? pickerId : undefined'
      :title='accessibleLabel'
      :disabled='props.disabled'
      @click='isOpen ? closePicker() : openPicker()'
      @keydown='handleKeydown'
    >
      <span class='app-date-range__value'>{{ triggerLabel }}</span>
      <span class='app-date-range__chevron' aria-hidden='true'></span>
    </button>

    <Teleport to='body'>
      <div v-if='isOpen' :id='pickerId' ref='panel' class='app-date-range__popover' :style='panelStyle' role='dialog' :aria-label='`${props.label}选择器`' @keydown='handleKeydown' @focusout='handleFocusout'>
        <header class='app-date-range__header'>
          <button type='button' class='app-date-range__month-button' aria-label='上个月' @click='moveMonth(-1)'><span class='is-previous'></span></button>
          <strong>{{ monthLabel }}</strong>
          <button type='button' class='app-date-range__month-button' aria-label='下个月' @click='moveMonth(1)'><span class='is-next'></span></button>
        </header>
        <div class='app-date-range__calendar' role='grid' :aria-label='monthLabel'>
          <span v-for='day in weekdays' :key='day' class='app-date-range__weekday' role='columnheader'>{{ day }}</span>
          <button
            v-for='item in monthDays'
            :key='item.value'
            type='button'
            role='gridcell'
            :aria-label='item.value'
            :aria-selected='item.value === props.start || (props.mode === "range" && item.value === props.end)'
            :class='[
              "app-date-range__day",
              { "is-outside": !item.inMonth, "is-start": item.value === props.start, "is-end": props.mode === "range" && item.value === props.end, "is-in-range": props.mode === "range" && isInRange(item.value) },
            ]'
            @click='chooseDate(item.value)'
          >{{ item.date.getDate() }}</button>
        </div>
        <footer class='app-date-range__footer'>
          <button type='button' :disabled='!props.start && !props.end' @click='clearRange'>清除日期</button>
          <span v-if='props.mode === "single" && props.start'>{{ props.start }}</span>
          <span v-else-if='props.mode === "range" && (props.start || props.end)'>{{ props.start || '—' }} 至 {{ props.end || '—' }}</span>
        </footer>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.app-date-range { display: inline-flex; min-width: 0; max-width: 100%; vertical-align: middle; }
.app-date-range__trigger { display: inline-flex; max-width: 100%; min-width: 0; min-height: 30px; align-items: center; justify-content: space-between; gap: 9px; overflow: hidden; padding: 0 10px; color: var(--on-surface-muted); background: var(--surface); border: 1px solid var(--divider); border-radius: 999px; cursor: pointer; font: inherit; font-size: 11px; line-height: 1; text-align: left; transition: border-color 140ms ease, box-shadow 140ms ease; }
.app-date-range__trigger:hover:not(:disabled), .app-date-range__trigger[aria-expanded='true'] { color: var(--on-surface); border-color: color-mix(in srgb, var(--primary) 46%, var(--divider)); }
.app-date-range__trigger:focus-visible { border-color: var(--primary); outline: 0; box-shadow: 0 0 0 3px rgb(34 112 47 / 12%); }
.app-date-range__trigger:disabled { color: var(--on-surface-subtle); background: var(--surface-alt); cursor: not-allowed; }
.app-date-range__value { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.app-date-range__chevron { width: 7px; height: 7px; flex: 0 0 7px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: translateY(-2px) rotate(45deg); transition: transform 140ms ease; }
.app-date-range__trigger[aria-expanded='true'] .app-date-range__chevron { transform: translateY(2px) rotate(225deg); }
.app-date-range__popover { position: fixed; z-index: 100; padding: 10px; color: var(--on-surface); background: var(--surface); border: 1px solid var(--divider); border-radius: 8px; box-shadow: 0 12px 30px rgb(20 21 25 / 14%), 0 2px 6px rgb(20 21 25 / 6%); animation: date-range-in 120ms cubic-bezier(0.2, 0, 0, 1) both; }
.app-date-range__header { display: grid; grid-template-columns: 30px minmax(0, 1fr) 30px; align-items: center; margin-bottom: 8px; }
.app-date-range__header strong { font-size: 12px; font-weight: 600; text-align: center; }
.app-date-range__month-button { display: grid; width: 28px; height: 28px; place-items: center; padding: 0; color: var(--on-surface-muted); background: transparent; border: 0; border-radius: 5px; cursor: pointer; }
.app-date-range__month-button:hover { color: var(--primary); background: var(--surface-alt); }
.app-date-range__month-button span { width: 7px; height: 7px; border-top: 1.5px solid currentColor; border-right: 1.5px solid currentColor; }
.app-date-range__month-button .is-previous { transform: rotate(-135deg); }
.app-date-range__month-button .is-next { transform: rotate(45deg); }
.app-date-range__calendar { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 2px 0; }
.app-date-range__weekday, .app-date-range__day { display: grid; width: 100%; aspect-ratio: 1; place-items: center; }
.app-date-range__weekday { color: var(--on-surface-subtle); font-size: 10px; }
.app-date-range__day { position: relative; padding: 0; color: var(--on-surface); background: transparent; border: 0; border-radius: 50%; cursor: pointer; font: inherit; font-size: 11px; }
.app-date-range__day:hover:not(.is-start):not(.is-end) { background: var(--surface-alt); }
.app-date-range__day.is-outside { color: var(--on-surface-subtle); }
.app-date-range__day.is-in-range { color: var(--on-secondary-soft); background: var(--secondary-soft); border-radius: 0; }
.app-date-range__day.is-start, .app-date-range__day.is-end { z-index: 1; color: var(--on-primary); background: var(--primary); font-weight: 600; }
.app-date-range__footer { display: flex; min-height: 32px; align-items: center; justify-content: space-between; gap: 8px; margin-top: 7px; padding-top: 6px; border-top: 1px solid var(--divider-subtle); }
.app-date-range__footer button { min-height: 26px; padding: 0 6px; color: var(--primary); background: transparent; border: 0; border-radius: 5px; cursor: pointer; font: inherit; font-size: 10px; }
.app-date-range__footer button:hover:not(:disabled) { background: var(--secondary-soft); }
.app-date-range__footer button:disabled { color: var(--on-surface-subtle); cursor: not-allowed; }
.app-date-range__footer span { overflow: hidden; color: var(--on-surface-muted); font-size: 9px; text-overflow: ellipsis; white-space: nowrap; }
@keyframes date-range-in { from { opacity: 0; transform: translateY(-3px) scale(0.99); } to { opacity: 1; transform: translateY(0) scale(1); } }
@media (prefers-reduced-motion: reduce) { .app-date-range__trigger, .app-date-range__chevron { transition: none; } .app-date-range__popover { animation: none; } }
</style>
