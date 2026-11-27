<script setup lang='ts'>
import { computed } from 'vue'

interface ChartItem { key: string; label: string; value: number }
const props = withDefaults(defineProps<{
  title: string
  items: ChartItem[]
  selectedKey?: string
  valueLabel?: string
}>(), { selectedKey: '', valueLabel: '' })
const emit = defineEmits<{ select: [key: string] }>()
const rows = computed(() => props.items.slice(0, 7))
const maxValue = computed(() => Math.max(...rows.value.map((item) => item.value), 1))
function displayValue(value: number) {
  const absolute = Math.abs(value)
  if (absolute >= 100_000_000) return `${(value / 100_000_000).toFixed(1)}亿${props.valueLabel}`
  if (absolute >= 10_000) return `${(value / 10_000).toFixed(1)}W${props.valueLabel}`
  return `${value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}${props.valueLabel}`
}
</script>

<template>
  <section class='breakdown-panel'>
    <div class='breakdown-heading'><h3>{{ title }}</h3><span>{{ valueLabel }}</span></div>
    <div v-if='rows.length' class='breakdown-rows' role='list'>
      <button
        v-for='item in rows'
        :key='item.key'
        class='breakdown-row'
        :class='{ selected: item.key === selectedKey }'
        type='button'
        :aria-pressed='item.key === selectedKey'
        :aria-label='`${item.label}，${displayValue(item.value)}，点击筛选`'
        @click='emit("select", item.key)'
      >
        <span class='breakdown-label'>{{ item.label }}</span>
        <span class='breakdown-track'><span class='breakdown-fill' :style='{ width: `${Math.max(item.value / maxValue * 100, item.value > 0 ? 2 : 0)}%` }'></span></span>
        <span class='breakdown-value'>{{ displayValue(item.value) }}</span>
      </button>
    </div>
    <p v-else class='breakdown-empty'>暂无可展示数据</p>
  </section>
</template>

<style scoped>
.breakdown-panel { min-width: 0; padding: 17px 18px 12px; background: var(--surface); border: 1px solid var(--divider-subtle); border-radius: 16px; box-shadow: 0 8px 24px rgb(20 21 25 / 4%); }
.breakdown-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.breakdown-heading h3 { margin: 0; font-size: 14px; font-weight: 600; }
.breakdown-heading span, .breakdown-empty { color: var(--on-surface-muted); font-size: 11px; }
.breakdown-rows { display: grid; min-height: 194px; align-content: center; gap: 12px; }
.breakdown-row { display: grid; grid-template-columns: minmax(76px, 0.55fr) minmax(30px, 1fr) minmax(54px, auto); align-items: center; gap: 10px; width: 100%; min-height: 22px; padding: 0; color: var(--on-surface-muted); background: transparent; border: 0; cursor: pointer; text-align: left; }
.breakdown-row:hover .breakdown-label, .breakdown-row.selected .breakdown-label { color: var(--primary); }
.breakdown-label { overflow: hidden; font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.breakdown-track { display: block; height: 8px; overflow: hidden; background: var(--surface-alt); border-radius: 99px; }
.breakdown-fill { display: block; height: 100%; background: var(--primary); border-radius: inherit; transition: width 220ms ease, background-color 140ms ease; }
.breakdown-row.selected .breakdown-fill { background: var(--primary-variant); }
.breakdown-value { color: var(--on-surface); font-size: 10px; text-align: right; white-space: nowrap; }
.breakdown-empty { display: grid; min-height: 194px; place-items: center; margin: 0; }
</style>
