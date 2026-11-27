<script setup lang='ts'>
import { computed } from 'vue'
import AppFilterDropdown from './AppFilterDropdown.vue'

const props = defineProps<{
  year: string
  season: string
  years: string[]
  seasons: string[]
}>()
const emit = defineEmits<{
  'update:year': [value: string]
  'update:season': [value: string]
}>()

const label = computed(() => [
  props.year ? `${props.year}年` : '',
  props.season ? `${props.season}季` : '',
].filter(Boolean).join(' · ') || '年份季节')
const columns = computed(() => [
  {
    key: 'year' as const,
    label: '年份',
    selected: props.year,
    options: [{ value: '', label: '不限年份' }, ...props.years.map((year) => ({ value: year, label: year }))],
  },
  {
    key: 'season' as const,
    label: '季节',
    selected: props.season,
    options: [
      { value: '', label: '不限季节' },
      ...['春', '夏', '秋', '冬'].filter((season) => props.seasons.includes(season)).map((season) => ({ value: season, label: `${season}季` })),
    ],
  },
])

function select(key: 'year' | 'season', value: string) {
  if (key === 'year') emit('update:year', value)
  else emit('update:season', value)
}
</script>

<template>
  <AppFilterDropdown :label='label' :width='220' align='start' aria-label='按年份和季节筛选'>
    <div class='year-season-options'>
      <div v-for='column in columns' :key='column.key' class='year-season-column' role='group' :aria-label='column.label'>
        <button
          v-for='option in column.options'
          :key='option.value'
          type='button'
          :aria-pressed='column.selected === option.value'
          :class='{ "is-selected": column.selected === option.value }'
          @click='select(column.key, option.value)'
        >
          <span>{{ option.label }}</span>
          <span v-if='column.selected === option.value' class='year-season-check' aria-hidden='true'>✓</span>
        </button>
      </div>
    </div>
  </AppFilterDropdown>
</template>

<style scoped>
:deep(.app-filter-dropdown__trigger) { gap: 9px; font-size: 11px; line-height: 1; }
.year-season-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.year-season-column { min-width: 0; padding: 0 4px; }
.year-season-column + .year-season-column { border-left: 1px solid var(--divider-subtle); }
.year-season-column button { display: flex; width: 100%; min-height: 30px; align-items: center; justify-content: space-between; gap: 8px; padding: 0 8px; color: var(--on-surface-muted); background: transparent; border: 0; border-radius: 5px; cursor: pointer; font: inherit; font-size: 11px; text-align: left; }
.year-season-column button:hover, .year-season-column button:focus-visible { color: var(--on-surface); background: var(--surface-alt); }
.year-season-column button.is-selected { color: var(--on-secondary-soft); font-weight: 600; }
.year-season-check { flex: 0 0 auto; color: var(--primary); font-size: 12px; line-height: 1; }
</style>
