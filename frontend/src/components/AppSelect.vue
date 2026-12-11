<script setup lang='ts'>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useAttrs, useId, watch } from 'vue'
import type { CSSProperties } from 'vue'

interface SelectOption {
  value: string
  label: string
  disabled?: boolean
}

defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<{
  modelValue: string
  options: SelectOption[]
  size?: 'compact' | 'medium'
  disabled?: boolean
  zIndex?: number
}>(), { size: 'compact', disabled: false, zIndex: 100 })

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const attrs = useAttrs()
const selectId = `app-select-${useId()}`
const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLButtonElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const isOpen = ref(false)
const activeIndex = ref(-1)
const panelStyle = ref<CSSProperties>({ visibility: 'hidden' })
let searchBuffer = ''
let searchTimeout = 0

const selectedOption = computed(() => props.options.find((option) => option.value === props.modelValue))
const activeDescendant = computed(() => isOpen.value && activeIndex.value >= 0 ? optionId(activeIndex.value) : undefined)

function optionId(index: number) {
  return `${selectId}-option-${index}`
}

function enabledIndices() {
  return props.options.flatMap((option, index) => option.disabled ? [] : [index])
}

function scrollActiveOptionIntoView() {
  if (activeIndex.value >= 0) document.getElementById(optionId(activeIndex.value))?.scrollIntoView({ block: 'nearest' })
}

function positionPanel() {
  const anchor = trigger.value
  if (!anchor) return
  const rect = anchor.getBoundingClientRect()
  const gutter = 10
  const maxWidth = Math.max(0, window.innerWidth - gutter * 2)
  const textWidth = Math.max(152, ...props.options.map((option) => Math.min(320, option.label.length * 12 + 42)))
  const width = Math.min(Math.max(rect.width, textWidth), maxWidth)
  const left = Math.min(Math.max(rect.left, gutter), window.innerWidth - width - gutter)
  const maxHeight = Math.min(320, Math.max(0, window.innerHeight - gutter * 2))
  const below = window.innerHeight - rect.bottom - 6
  const above = rect.top - 6
  const openBelow = below >= Math.min(176, maxHeight) || below >= above
  const availableHeight = Math.min(maxHeight, Math.max(0, openBelow ? below : above))
  const top = openBelow ? rect.bottom + 6 : rect.top - availableHeight - 6
  panelStyle.value = {
    left: `${left}px`, top: `${Math.max(gutter, top)}px`, width: `${width}px`,
    maxHeight: `${availableHeight}px`, zIndex: props.zIndex, visibility: 'visible',
  }
}

async function openMenu() {
  if (props.disabled || isOpen.value) return
  const indices = enabledIndices()
  const selected = props.options.findIndex((option) => option.value === props.modelValue && !option.disabled)
  activeIndex.value = selected >= 0 ? selected : (indices[0] ?? -1)
  panelStyle.value = { visibility: 'hidden' }
  isOpen.value = true
  await nextTick()
  positionPanel()
  scrollActiveOptionIntoView()
}

function closeMenu(restoreFocus = false) {
  isOpen.value = false
  if (restoreFocus) void nextTick(() => trigger.value?.focus())
}

function toggleMenu() {
  if (isOpen.value) closeMenu()
  else void openMenu()
}

function setActive(index: number) {
  if (props.options[index]?.disabled) return
  activeIndex.value = index
  void nextTick(scrollActiveOptionIntoView)
}

function moveActive(step: number) {
  const indices = enabledIndices()
  if (!indices.length) return
  const current = indices.indexOf(activeIndex.value)
  const next = current < 0 ? (step > 0 ? 0 : indices.length - 1) : (current + step + indices.length) % indices.length
  setActive(indices[next])
}

function chooseOption(option: SelectOption) {
  if (option.disabled) return
  emit('update:modelValue', option.value)
  closeMenu(true)
}

function findByPrefix(prefix: string) {
  const options = props.options
  if (!options.length) return -1
  const start = Math.max(0, activeIndex.value + 1)
  for (let offset = 0; offset < options.length; offset += 1) {
    const index = (start + offset) % options.length
    if (!options[index].disabled && options[index].label.toLocaleLowerCase().startsWith(prefix)) return index
  }
  return -1
}

function handleKeydown(event: KeyboardEvent) {
  if (props.disabled) return
  if (event.key === 'Tab' && isOpen.value) {
    closeMenu()
    return
  }
  if (event.key === 'Escape' && isOpen.value) {
    event.preventDefault()
    closeMenu(true)
    return
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    if (!isOpen.value) void openMenu()
    else moveActive(event.key === 'ArrowDown' ? 1 : -1)
    return
  }
  if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    if (!isOpen.value) void openMenu()
    else {
      const indices = enabledIndices()
      if (indices.length) setActive(event.key === 'Home' ? indices[0] : indices[indices.length - 1])
    }
    return
  }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    if (!isOpen.value) void openMenu()
    else if (activeIndex.value >= 0) chooseOption(props.options[activeIndex.value])
    return
  }
  if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return
  searchBuffer += event.key.toLocaleLowerCase()
  window.clearTimeout(searchTimeout)
  searchTimeout = window.setTimeout(() => { searchBuffer = '' }, 700)
  const match = findByPrefix(searchBuffer)
  if (match >= 0) {
    event.preventDefault()
    if (!isOpen.value) void openMenu().then(() => setActive(match))
    else setActive(match)
  }
}

function handleOutsidePointer(event: PointerEvent) {
  const target = event.target
  if (!(target instanceof Node)) return
  if (root.value?.contains(target) || panel.value?.contains(target)) return
  closeMenu()
}

function updatePosition() {
  if (isOpen.value) positionPanel()
}

watch(() => props.disabled, (disabled) => {
  if (disabled) closeMenu()
})

watch(() => props.options, () => {
  if (!isOpen.value) return
  const indices = enabledIndices()
  if (!indices.includes(activeIndex.value)) activeIndex.value = indices[0] ?? -1
  void nextTick(() => {
    positionPanel()
    scrollActiveOptionIntoView()
  })
})

onMounted(() => {
  document.addEventListener('pointerdown', handleOutsidePointer)
  window.addEventListener('resize', updatePosition)
  window.addEventListener('scroll', updatePosition, true)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', handleOutsidePointer)
  window.removeEventListener('resize', updatePosition)
  window.removeEventListener('scroll', updatePosition, true)
  window.clearTimeout(searchTimeout)
})
</script>

<template>
  <div ref='root' class='app-select' :class='[`app-select--${props.size}`, { "is-open": isOpen }]'>
    <button
      ref='trigger'
      v-bind='$attrs'
      type='button'
      role='combobox'
      aria-haspopup='listbox'
      aria-autocomplete='none'
      :aria-expanded='isOpen'
      :aria-controls='isOpen ? selectId : undefined'
      :aria-activedescendant='activeDescendant'
      :disabled='props.disabled'
      class='app-select__trigger'
      @click='toggleMenu'
      @keydown='handleKeydown'
    >
      <span class='app-select__value' :class='{ "is-placeholder": !selectedOption }'>
        {{ selectedOption?.label ?? '请选择' }}
      </span>
      <span class='app-select__chevron' aria-hidden='true'></span>
    </button>

    <Teleport to='body'>
      <div
        v-if='isOpen'
        ref='panel'
        class='app-select__popover'
        :data-size='props.size'
        :style='panelStyle'
      >
        <div
          :id='selectId'
          role='listbox'
          :aria-label='typeof attrs["aria-label"] === "string" ? attrs["aria-label"] : undefined'
        >
          <button
            v-for='(option, index) in props.options'
            :id='optionId(index)'
            :key='option.value'
            type='button'
            role='option'
            tabindex='-1'
            :aria-selected='option.value === props.modelValue'
            :disabled='option.disabled'
            :class='[
              "app-select__option",
              { "is-selected": option.value === props.modelValue, "is-active": index === activeIndex },
            ]'
            @mouseenter='setActive(index)'
            @mousedown.prevent
            @click='chooseOption(option)'
          >
            <span class='app-select__option-label'>{{ option.label }}</span>
            <span v-if='option.value === props.modelValue' class='app-select__check' aria-hidden='true'>✓</span>
          </button>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.app-select {
  position: relative;
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  vertical-align: middle;
}

.app-select--medium { display: block; width: 100%; }

.app-select__trigger {
  display: inline-flex;
  width: max-content;
  max-width: 100%;
  min-width: 0;
  min-height: 30px;
  align-items: center;
  justify-content: space-between;
  gap: 9px;
  overflow: hidden;
  padding: 0 10px;
  color: var(--on-surface-muted);
  background: var(--surface);
  border: 1px solid var(--divider);
  border-radius: 999px;
  cursor: pointer;
  font: inherit;
  font-size: 10px;
  line-height: 1;
  text-align: left;
  transition: border-color 140ms ease, box-shadow 140ms ease, background-color 140ms ease;
}

.app-select__trigger:hover:not(:disabled),
.app-select.is-open .app-select__trigger {
  color: var(--on-surface);
  border-color: color-mix(in srgb, var(--primary) 46%, var(--divider));
}

.app-select__trigger:focus-visible {
  border-color: var(--primary);
  outline: 0;
  box-shadow: 0 0 0 3px rgb(34 112 47 / 12%);
}

.app-select__trigger:disabled {
  color: var(--on-surface-subtle);
  background: var(--surface-alt);
  cursor: not-allowed;
}

.app-select--medium .app-select__trigger {
  width: 100%;
  min-height: 42px;
  padding: 0 12px;
  border-radius: 10px;
  color: var(--on-surface);
  font-size: 12px;
}

.app-select__value { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.app-select__value.is-placeholder { color: var(--on-surface-subtle); }

.app-select__chevron {
  width: 7px;
  height: 7px;
  flex: 0 0 7px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: translateY(-2px) rotate(45deg);
  transition: transform 140ms ease;
}

.app-select.is-open .app-select__chevron { transform: translateY(2px) rotate(225deg); }

.app-select__popover {
  position: fixed;
  z-index: 100;
  overflow: auto;
  padding: 4px;
  color: var(--on-surface);
  background: var(--surface);
  border: 1px solid var(--divider);
  border-radius: 8px;
  box-shadow: 0 12px 30px rgb(20 21 25 / 14%), 0 2px 6px rgb(20 21 25 / 6%);
  animation: select-popover-in 120ms cubic-bezier(0.2, 0, 0, 1) both;
  scrollbar-color: var(--divider) transparent;
  scrollbar-width: thin;
}

.app-select__option {
  display: flex;
  width: 100%;
  min-height: 32px;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 0 8px;
  color: var(--on-surface);
  background: transparent;
  border: 0;
  border-radius: 5px;
  cursor: pointer;
  font: inherit;
  font-size: 11px;
  text-align: left;
  transition: color 100ms ease, background-color 100ms ease;
}

.app-select__popover[data-size='medium'] .app-select__option { min-height: 36px; font-size: 12px; }
.app-select__option:hover, .app-select__option.is-active:not(.is-selected) { background: var(--surface-alt); }
.app-select__option.is-selected { color: var(--on-secondary-soft); background: var(--secondary-soft); font-weight: 600; }
.app-select__option.is-selected.is-active { background: var(--secondary-soft-hover); }
.app-select__option:disabled { color: var(--on-surface-subtle); cursor: not-allowed; }
.app-select__option-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.app-select__check { flex: 0 0 auto; color: var(--primary); font-size: 12px; line-height: 1; }

@keyframes select-popover-in {
  from { opacity: 0; transform: translateY(-3px) scale(0.99); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}

@media (prefers-reduced-motion: reduce) {
  .app-select__trigger, .app-select__chevron, .app-select__option { transition: none; }
  .app-select__popover { animation: none; }
}
</style>
