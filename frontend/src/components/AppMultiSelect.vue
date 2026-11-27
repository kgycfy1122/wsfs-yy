<script setup lang='ts'>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useAttrs, useId, watch } from 'vue'
import type { CSSProperties } from 'vue'

interface MultiSelectOption {
  value: string
  label: string
}

defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<{
  modelValue: string[]
  options: MultiSelectOption[]
  label: string
  disabled?: boolean
}>(), { disabled: false })

const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>()
const attrs = useAttrs()
const selectId = `app-multi-select-${useId()}`
const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLButtonElement | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const isOpen = ref(false)
const query = ref('')
const activeIndex = ref(-1)
const panelStyle = ref<CSSProperties>({ visibility: 'hidden' })

const filteredOptions = computed(() => {
  const search = query.value.trim().toLocaleLowerCase()
  return search
    ? props.options.filter((option) => option.label.toLocaleLowerCase().includes(search))
    : props.options
})
const activeDescendant = computed(() =>
  isOpen.value && activeIndex.value >= 0 ? optionId(activeIndex.value) : undefined,
)

function optionId(index: number) {
  return `${selectId}-option-${index}`
}

function positionPanel() {
  const anchor = trigger.value
  if (!anchor) return
  const rect = anchor.getBoundingClientRect()
  const gutter = 10
  const maxWidth = Math.max(0, window.innerWidth - gutter * 2)
  const labelWidth = Math.max(220, ...props.options.map((option) => Math.min(320, option.label.length * 12 + 46)))
  const width = Math.min(Math.max(rect.width, labelWidth), maxWidth)
  const left = Math.min(Math.max(rect.left, gutter), window.innerWidth - width - gutter)
  const below = window.innerHeight - rect.bottom - 6
  const above = rect.top - 6
  const openBelow = below >= Math.min(260, window.innerHeight - gutter * 2) || below >= above
  const availableHeight = Math.max(120, Math.min(360, openBelow ? below : above))
  const top = openBelow ? rect.bottom + 6 : rect.top - availableHeight - 6
  panelStyle.value = {
    left: `${left}px`, top: `${Math.max(gutter, top)}px`, width: `${width}px`,
    maxHeight: `${Math.min(availableHeight, window.innerHeight - gutter * 2)}px`, visibility: 'visible',
  }
}

async function openMenu() {
  if (props.disabled || isOpen.value) return
  query.value = ''
  activeIndex.value = filteredOptions.value.length ? 0 : -1
  panelStyle.value = { visibility: 'hidden' }
  isOpen.value = true
  await nextTick()
  positionPanel()
  searchInput.value?.focus()
}

function closeMenu(restoreFocus = false) {
  isOpen.value = false
  if (restoreFocus) void nextTick(() => trigger.value?.focus())
}

function toggleOption(value: string) {
  const next = props.modelValue.includes(value)
    ? props.modelValue.filter((item) => item !== value)
    : [...props.modelValue, value]
  emit('update:modelValue', next)
}

function clearSelection() {
  emit('update:modelValue', [])
}

function selectAll() {
  emit('update:modelValue', props.options.map((option) => option.value))
}

function setActive(index: number) {
  if (index < 0 || index >= filteredOptions.value.length) return
  activeIndex.value = index
  void nextTick(() => document.getElementById(optionId(index))?.scrollIntoView({ block: 'nearest' }))
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    closeMenu(true)
    return
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    if (!filteredOptions.value.length) return
    const delta = event.key === 'ArrowDown' ? 1 : -1
    const next = activeIndex.value < 0
      ? (delta > 0 ? 0 : filteredOptions.value.length - 1)
      : (activeIndex.value + delta + filteredOptions.value.length) % filteredOptions.value.length
    setActive(next)
    return
  }
  if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    if (filteredOptions.value.length) setActive(event.key === 'Home' ? 0 : filteredOptions.value.length - 1)
    return
  }
  if (event.key === 'Enter' && activeIndex.value >= 0) {
    event.preventDefault()
    const option = filteredOptions.value[activeIndex.value]
    if (option) toggleOption(option.value)
  }
}

function handleFocusout() {
  window.setTimeout(() => {
    const active = document.activeElement
    if (active && (root.value?.contains(active) || panel.value?.contains(active))) return
    closeMenu()
  }, 0)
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

watch(query, () => {
  activeIndex.value = filteredOptions.value.length ? 0 : -1
})

watch(() => props.disabled, (disabled) => {
  if (disabled) closeMenu()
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
})
</script>

<template>
  <div ref='root' class='app-multi-select'>
    <button
      ref='trigger'
      v-bind='$attrs'
      type='button'
      class='app-multi-select__trigger'
      aria-haspopup='listbox'
      :aria-expanded='isOpen'
      :aria-controls='isOpen ? selectId : undefined'
      :disabled='props.disabled'
      @click='isOpen ? closeMenu() : openMenu()'
    >
      <span class='app-multi-select__label'>{{ props.label }}</span>
      <span class='app-multi-select__chevron' aria-hidden='true'></span>
    </button>

    <Teleport to='body'>
      <div v-if='isOpen' ref='panel' class='app-multi-select__popover' :style='panelStyle' @focusout='handleFocusout'>
        <div class='app-multi-select__search-wrap'>
          <span class='app-multi-select__search-icon' aria-hidden='true'></span>
          <input
            ref='searchInput'
            v-model='query'
            type='search'
            role='searchbox'
            :aria-label='`${String(attrs["aria-label"] ?? props.label)}搜索`'
            :aria-controls='selectId'
            :aria-activedescendant='activeDescendant'
            placeholder='搜索类目'
            class='app-multi-select__search'
            @keydown='handleKeydown'
          />
        </div>
        <div :id='selectId' class='app-multi-select__options' role='listbox' aria-multiselectable='true' :aria-label='String(attrs["aria-label"] ?? props.label)'>
          <button
            v-for='(option, index) in filteredOptions'
            :id='optionId(index)'
            :key='option.value'
            type='button'
            role='option'
            tabindex='-1'
            :aria-selected='props.modelValue.includes(option.value)'
            :class='[
              "app-multi-select__option",
              { "is-active": index === activeIndex, "is-selected": props.modelValue.includes(option.value) },
            ]'
            @mouseenter='setActive(index)'
            @mousedown.prevent
            @click='toggleOption(option.value)'
          >
            <span class='app-multi-select__checkbox' aria-hidden='true'>
              <span v-if='props.modelValue.includes(option.value)' class='app-multi-select__check'></span>
            </span>
            <span class='app-multi-select__option-label'>{{ option.label }}</span>
          </button>
          <p v-if='filteredOptions.length === 0' class='app-multi-select__empty'>没有匹配的类目</p>
        </div>
        <footer class='app-multi-select__footer'>
          <button type='button' :disabled='props.modelValue.length === 0' @click='clearSelection'>清除筛选</button>
          <button type='button' :disabled='props.options.length === 0 || props.modelValue.length === props.options.length' @click='selectAll'>全选</button>
        </footer>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.app-multi-select { position: relative; display: inline-flex; min-width: 0; max-width: 100%; vertical-align: middle; }
.app-multi-select__trigger { display: inline-flex; max-width: 100%; min-height: 30px; align-items: center; justify-content: space-between; gap: 9px; overflow: hidden; padding: 0 10px; color: var(--on-surface-muted); background: var(--surface); border: 1px solid var(--divider); border-radius: 999px; cursor: pointer; font: inherit; font-size: 11px; line-height: 1; text-align: left; transition: border-color 140ms ease, box-shadow 140ms ease; }
.app-multi-select__trigger:hover:not(:disabled), .app-multi-select__trigger[aria-expanded='true'] { color: var(--on-surface); border-color: color-mix(in srgb, var(--primary) 46%, var(--divider)); }
.app-multi-select__trigger:focus-visible { border-color: var(--primary); outline: 0; box-shadow: 0 0 0 3px rgb(34 112 47 / 12%); }
.app-multi-select__trigger:disabled { color: var(--on-surface-subtle); background: var(--surface-alt); cursor: not-allowed; }
.app-multi-select__label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.app-multi-select__chevron { width: 7px; height: 7px; flex: 0 0 7px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: translateY(-2px) rotate(45deg); transition: transform 140ms ease; }
.app-multi-select__trigger[aria-expanded='true'] .app-multi-select__chevron { transform: translateY(2px) rotate(225deg); }
.app-multi-select__popover { position: fixed; z-index: 100; display: grid; grid-template-rows: auto minmax(0, 1fr) auto; overflow: hidden; padding: 5px; color: var(--on-surface); background: var(--surface); border: 1px solid var(--divider); border-radius: 8px; box-shadow: 0 12px 30px rgb(20 21 25 / 14%), 0 2px 6px rgb(20 21 25 / 6%); animation: multi-select-in 120ms cubic-bezier(0.2, 0, 0, 1) both; }
.app-multi-select__search-wrap { position: relative; display: flex; min-height: 34px; align-items: center; margin-bottom: 4px; }
.app-multi-select__search-icon { position: absolute; left: 10px; width: 11px; height: 11px; border: 1.4px solid var(--on-surface-subtle); border-radius: 50%; pointer-events: none; }
.app-multi-select__search-icon::after { position: absolute; right: -4px; bottom: -2px; width: 5px; height: 1.4px; background: currentColor; content: ''; transform: rotate(45deg); transform-origin: left center; }
.app-multi-select__search { width: 100%; height: 34px; padding: 0 10px 0 29px; color: var(--on-surface); background: var(--surface-alt); border: 1px solid transparent; border-radius: 6px; outline: 0; font: inherit; font-size: 11px; }
.app-multi-select__search:focus { border-color: var(--primary); box-shadow: 0 0 0 2px rgb(34 112 47 / 10%); }
.app-multi-select__search::placeholder { color: var(--on-surface-subtle); }
.app-multi-select__options { min-height: 0; overflow: auto; padding: 2px 0; scrollbar-color: var(--divider) transparent; scrollbar-width: thin; }
.app-multi-select__option { display: flex; width: 100%; min-height: 32px; align-items: center; gap: 8px; padding: 0 7px; color: var(--on-surface); background: transparent; border: 0; border-radius: 5px; cursor: pointer; font: inherit; font-size: 11px; text-align: left; }
.app-multi-select__option:hover, .app-multi-select__option.is-active { background: var(--surface-alt); }
.app-multi-select__option.is-selected { color: var(--on-secondary-soft); font-weight: 600; }
.app-multi-select__checkbox { display: grid; width: 14px; height: 14px; flex: 0 0 14px; place-items: center; background: var(--surface); border: 1px solid var(--divider); border-radius: 4px; }
.app-multi-select__option.is-selected .app-multi-select__checkbox { background: var(--primary); border-color: var(--primary); }
.app-multi-select__check { width: 7px; height: 4px; border-bottom: 1.5px solid var(--on-primary); border-left: 1.5px solid var(--on-primary); transform: translateY(-1px) rotate(-45deg); }
.app-multi-select__option-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.app-multi-select__empty { margin: 0; padding: 16px 8px; color: var(--on-surface-muted); font-size: 11px; text-align: center; }
.app-multi-select__footer { display: flex; justify-content: space-between; gap: 8px; margin-top: 4px; padding: 6px 2px 1px; border-top: 1px solid var(--divider-subtle); }
.app-multi-select__footer button { min-height: 28px; padding: 0 6px; color: var(--primary); background: transparent; border: 0; border-radius: 5px; cursor: pointer; font: inherit; font-size: 10px; }
.app-multi-select__footer button:hover:not(:disabled) { background: var(--secondary-soft); }
.app-multi-select__footer button:disabled { color: var(--on-surface-subtle); cursor: not-allowed; }
@keyframes multi-select-in { from { opacity: 0; transform: translateY(-3px) scale(0.99); } to { opacity: 1; transform: translateY(0) scale(1); } }
@media (prefers-reduced-motion: reduce) { .app-multi-select__trigger, .app-multi-select__chevron { transition: none; } .app-multi-select__popover { animation: none; } }
</style>
