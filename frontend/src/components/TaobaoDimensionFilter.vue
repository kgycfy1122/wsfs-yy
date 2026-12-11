<script setup lang='ts'>
import AppFilterDropdown from './AppFilterDropdown.vue'
import { bagAdjustmentOptions, toggleValue, type DimensionFilterDraft } from '../utils/taobao-filters'

defineProps<{
  dimensionDraft: DimensionFilterDraft
  salesDimensionFilterCount: number
  salesRangeHint: string
  promotionRangeHint: string
  dimensionPromotionLabel: string
  cooperationOptions: Array<{ value: string; label: string }>
  cooperationCounts: Record<string, number>
  diagnosisOptions: Array<{ value: string; label: string; icon: string }>
  diagnosisCounts: Record<string, number>
  bagAdjustmentCounts: Record<string, number>
  dimensionError: string
}>()
const emit = defineEmits<{
  open: []
  reset: []
  apply: [close: (restoreFocus?: boolean) => void]
}>()
</script>

<template>
        <AppFilterDropdown v-slot='{ close }' label='筛选' :applied-count='salesDimensionFilterCount' :width='320' align='start' aria-label='筛选' @open='emit("open")'>
          <form class='advanced-filter-menu' @submit.prevent='emit("apply", close)'>
            <div class='advanced-filter-title'>销售维度筛选</div>
            <div class='filter-range-group'>
              <div class='filter-section-heading'><span>销售额</span><span class='filter-range-hint'>{{ salesRangeHint }}</span></div>
              <div class='range-inputs'>
                <input v-model='dimensionDraft.minSales' type='number' min='0' step='0.01' placeholder='最小值' aria-label='销售额最小值' />
                <span aria-hidden='true'>—</span>
                <input v-model='dimensionDraft.maxSales' type='number' min='0' step='0.01' placeholder='最大值' aria-label='销售额最大值' />
              </div>
            </div>
            <div class='filter-range-group'>
              <div class='filter-section-heading'><span>{{ dimensionPromotionLabel }}</span><span class='filter-range-hint'>{{ promotionRangeHint }}</span></div>
              <div class='range-inputs'>
                <input v-model='dimensionDraft.minPromotion' type='number' min='0' step='0.01' placeholder='最小值' :aria-label='`${dimensionPromotionLabel}最小值`' />
                <span aria-hidden='true'>—</span>
                <input v-model='dimensionDraft.maxPromotion' type='number' min='0' step='0.01' placeholder='最大值' :aria-label='`${dimensionPromotionLabel}最大值`' />
              </div>
            </div>
            <div class='filter-choice-group' role='group' aria-label='SPU状态'>
              <div class='filter-section-heading'><span>SPU状态</span></div>
              <div class='filter-choice-list'>
                <button v-for='option in [{ value: "__none__", label: "空" }, { value: "部分淘汰", label: "部分淘汰" }, { value: "淘汰款", label: "淘汰" }]' :key='option.value' type='button' :aria-pressed='dimensionDraft.spuStatuses.includes(option.value)' :class='{ active: dimensionDraft.spuStatuses.includes(option.value) }' @click='dimensionDraft.spuStatuses = toggleValue(dimensionDraft.spuStatuses, option.value)'>{{ option.label }}</button>
              </div>
            </div>
            <div class='filter-choice-group' role='group' aria-label='合作级别'>
              <div class='filter-section-heading'><span>合作级别</span></div>
              <div class='filter-choice-list'>
                <button v-for='option in cooperationOptions' :key='option.value' type='button' :aria-pressed='dimensionDraft.cooperations.includes(option.value)' :class='{ active: dimensionDraft.cooperations.includes(option.value) }' @click='dimensionDraft.cooperations = toggleValue(dimensionDraft.cooperations, option.value)'>
                  <span>{{ option.label }}</span><span class='filter-choice-count'>{{ cooperationCounts[option.value] }}</span>
                </button>
              </div>
            </div>
            <div class='filter-choice-group' role='group' aria-label='诊断状态'>
              <div class='filter-section-heading'>
                <span>诊断状态</span>
                <div class='diagnosis-switch' role='tablist' aria-label='诊断渠道'>
                  <button v-for='option in [{ value: "crowd", label: "人群" }, { value: "keyword", label: "关键词" }]' :key='option.value' type='button' role='tab' :aria-selected='dimensionDraft.diagnosisTab === option.value' :class='{ active: dimensionDraft.diagnosisTab === option.value }' @click='dimensionDraft.diagnosisTab = option.value as "crowd" | "keyword"'>{{ option.label }}</button>
                </div>
              </div>
              <div class='filter-choice-list'>
                <button v-for='option in diagnosisOptions' :key='option.value' type='button' :aria-pressed='dimensionDraft.diagnosisStatuses.includes(option.value)' :class='{ active: dimensionDraft.diagnosisStatuses.includes(option.value) }' @click='dimensionDraft.diagnosisStatuses = toggleValue(dimensionDraft.diagnosisStatuses, option.value)'>
                  <span aria-hidden='true'>{{ option.icon }}</span><span>{{ option.label }}</span><span class='filter-choice-count'>{{ diagnosisCounts[option.value] }}</span>
                </button>
              </div>
            </div>
            <div class='filter-choice-group' role='group' aria-label='钱袋调整'>
              <div class='filter-section-heading'>
                <span>钱袋调整</span>
                <div class='diagnosis-switch' role='tablist' aria-label='钱袋调整渠道'>
                  <button v-for='option in [{ value: "crowd", label: "人群" }, { value: "keyword", label: "关键词" }]' :key='option.value' type='button' role='tab' :aria-selected='dimensionDraft.bagAdjustmentTab === option.value' :class='{ active: dimensionDraft.bagAdjustmentTab === option.value }' @click='dimensionDraft.bagAdjustmentTab = option.value as "crowd" | "keyword"'>{{ option.label }}</button>
                </div>
              </div>
              <div class='filter-choice-list'>
                <button v-for='option in bagAdjustmentOptions' :key='option.value' type='button' :aria-pressed='dimensionDraft.bagAdjustments.includes(option.value)' :class='{ active: dimensionDraft.bagAdjustments.includes(option.value) }' @click='dimensionDraft.bagAdjustments = toggleValue(dimensionDraft.bagAdjustments, option.value)'>
                  <span>{{ option.label }}</span><span class='filter-choice-count'>{{ bagAdjustmentCounts[option.value] }}</span>
                </button>
              </div>
            </div>
            <p v-if='dimensionError' class='filter-error' role='alert'>{{ dimensionError }}</p>
            <footer class='advanced-filter-footer'>
              <button type='button' @click='emit("reset")'>重置</button>
              <button type='submit' class='is-primary'>应用筛选</button>
            </footer>
          </form>
        </AppFilterDropdown>
</template>

<style scoped>
.advanced-filter-menu { display: grid; width: 100%; gap: 10px; margin: 0; padding: 2px 4px; }
.advanced-filter-title { color: var(--on-surface-muted); font-size: 10px; letter-spacing: 0; }
.filter-range-group { display: grid; min-width: 0; gap: 5px; }
.filter-section-heading { display: flex; min-width: 0; min-height: 18px; align-items: center; justify-content: space-between; gap: 8px; color: var(--on-surface-muted); font-size: 10px; }
.filter-range-hint { color: var(--on-surface-subtle); font-size: 9px; font-variant-numeric: tabular-nums; }
.advanced-filter-menu input { width: 100%; min-width: 0; height: 28px; padding: 0 8px; color: var(--on-surface); background: var(--surface); border: 1px solid var(--divider); border-radius: 4px; font: inherit; font-size: 11px; }
.advanced-filter-menu input:focus-visible { border-color: var(--primary); outline: 0; box-shadow: 0 0 0 2px rgb(34 112 47 / 10%); }
.range-inputs { display: grid; min-width: 0; grid-template-columns: minmax(0, 1fr) 10px minmax(0, 1fr); align-items: center; gap: 6px; }
.range-inputs > span { color: var(--on-surface-subtle); font-size: 10px; text-align: center; }
.filter-choice-group { display: grid; gap: 5px; padding-top: 8px; border-top: 1px solid var(--divider-subtle); }
.filter-choice-list, .diagnosis-switch { display: flex; flex-wrap: wrap; gap: 4px; }
.filter-choice-list button, .diagnosis-switch button { display: inline-flex; min-height: 22px; align-items: center; gap: 3px; padding: 0 7px; color: var(--on-surface-muted); background: var(--surface); border: 1px solid var(--divider); border-radius: 999px; cursor: pointer; font: inherit; font-size: 10px; white-space: nowrap; }
.filter-choice-list button { align-items: baseline; line-height: 20px; }
.filter-choice-list button:hover { color: var(--on-surface); background: var(--surface-alt); }
.filter-choice-list button.active { color: var(--on-secondary-soft); background: var(--secondary-soft); border-color: var(--primary); }
.filter-choice-count { color: var(--on-surface-subtle); font-size: inherit; line-height: inherit; font-variant-numeric: tabular-nums; }
.diagnosis-switch { padding: 2px; background: var(--surface-alt); border-radius: 999px; }
.diagnosis-switch button { min-height: 20px; padding-inline: 8px; border-color: transparent; background: transparent; }
.diagnosis-switch button.active { color: var(--on-primary); background: var(--primary); border-color: var(--primary); }
.advanced-filter-footer { position: sticky; bottom: -8px; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; padding: 10px 0 2px; background: var(--surface); border-top: 1px solid var(--divider-subtle); }
.advanced-filter-footer button { min-height: 30px; padding: 0 8px; color: var(--on-surface-muted); background: var(--surface); border: 1px solid var(--divider); border-radius: 4px; cursor: pointer; font: inherit; font-size: 11px; }
.advanced-filter-footer button:hover { background: var(--surface-alt); }
.advanced-filter-footer button.is-primary { color: var(--on-primary); background: var(--primary); border-color: var(--primary); font-weight: 600; }
.advanced-filter-footer button.is-primary:hover { background: var(--primary-variant); }
.filter-error { margin: 0; color: var(--error); font-size: 11px; }
</style>
