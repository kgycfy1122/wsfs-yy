<script setup lang='ts'>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { Plus, RefreshCw, Trash2 } from '@lucide/vue'
import { PieChart } from 'echarts/charts'
import { TooltipComponent } from 'echarts/components'
import { init, use, type ECharts } from 'echarts/core'
import type { EChartsOption } from 'echarts'
import { CanvasRenderer } from 'echarts/renderers'
import { inventoryStructureDimensions, type InventoryStructureDimension, type InventoryStructureItem } from '../data/inventory-structure'
import { fetchInventoryOverview, fetchInventoryStructure, saveInventoryStructure, type InventoryMetric, type InventoryOverview } from '../api/inventory'
import { replenishmentBasis } from '../composables/inventoryBasis'
import { currentUser } from '../auth/session'
import InventoryUploadButton from '../components/InventoryUploadButton.vue'

use([PieChart, TooltipComponent, CanvasRenderer])

const overview = shallowRef<InventoryOverview | null>(null)
const loading = ref(true)
const loadError = ref('')
let requestController: AbortController | null = null
let disposed = false
const canUpload = computed(() => currentUser.value?.role === 'admin' || currentUser.value?.role === 'super_admin')
const stockMetrics = [
  { key: 'actualStock', label: '实际库存' }, { key: 'orderOccupied', label: '订单占有' },
  { key: 'purchaseInTransit', label: '采购在途' }, { key: 'returnInTransit', label: '销退在途' },
  { key: 'incomingStock', label: '进货仓' }, { key: 'theoreticalStock', label: '理论库存' },
] as const
const replenishmentMetrics = [
  { key: 'matchedStyles', label: '匹配款数', unit: '款' },
  { key: 'replenishmentStyles', label: '需补款数', unit: '款' },
  { key: 'replenishmentUnits', label: '需补总件数', unit: '件' },
  { key: 'outOfStockStyles', label: '缺货款数', unit: '款' },
  { key: 'salesLast7Days', label: '近7天销量', unit: '件' },
] as const
const inventoryStatus = computed(() => {
  if (loading.value) return '正在读取库存数据…'
  if (loadError.value) return loadError.value
  if (!overview.value?.source.skuCount) return '商品库存暂无数据'
  const source = overview.value.source
  return `${formatCount(source.styleCount)} 款 · ${formatCount(source.skuCount)} 个SKU`
})

function withBasis(value: InventoryOverview): InventoryOverview {
  const metrics = value.replenishmentByBasis?.[replenishmentBasis.value]
  return metrics ? { ...value, replenishmentBasis: replenishmentBasis.value, replenishment: { ...value.replenishment, ...metrics } } : value
}

async function loadInventory(force = false) {
  if (requestController) return
  const controller = new AbortController()
  requestController = controller
  loading.value = true
  loadError.value = ''
  try {
    const result = await fetchInventoryOverview(controller.signal, replenishmentBasis.value, force)
    if (!disposed && !controller.signal.aborted) overview.value = withBasis(result)
  } catch {
    if (!disposed && !controller.signal.aborted) loadError.value = '库存读取失败，请重试。'
  } finally {
    if (requestController === controller) {
      requestController = null
      if (!disposed) loading.value = false
    }
  }
}
watch(replenishmentBasis, () => {
  if (overview.value?.replenishmentByBasis) { overview.value = withBasis(overview.value); return }
  requestController?.abort(); requestController = null; overview.value = null
  void loadInventory()
})

function metricValue(metric: InventoryMetric | undefined, emptyAsZero = false) {
  if (!metric) return '—'
  if (metric.value === null) return emptyAsZero ? '0' : '—'
  return formatCount(metric.value)
}

function metricDescription(metric: InventoryMetric | undefined) {
  if (!metric) return loadError.value || (loading.value ? '正在读取库存数据' : '暂无数据')
  if (metric.value === null) return metric.reason || '暂无数据'
  return `${formatCount(metric.value)}；汇总 ${formatCount(metric.populatedRows)} 条有值记录，空值不作为0计入。${metric.reason ?? ''}`
}
const structureDimensions = inventoryStructureDimensions
const activeStructure = ref<(typeof structureDimensions)[number]['key']>('sales-level')
const savedStructure = ref<InventoryStructureDimension[]>([])
const activeDimension = computed(() => savedStructure.value.find(item => item.key === activeStructure.value)
  ?? { key: activeStructure.value, label: structureDimensions.find(item => item.key === activeStructure.value)!.label, items: [], version: 0 })
const structureLoading = ref(true), structureEditing = ref(false), structureSaving = ref(false)
const canEditStructure = computed(() => canUpload.value && !structureLoading.value && !structureEditing.value && !structureSaving.value && savedStructure.value.length > 0)
const structureError = ref(''), structureNotice = ref('')
const structureDraft = ref<InventoryStructureItem[]>([])
const visibleStructureItems = computed(() => structureEditing.value ? structureDraft.value : activeDimension.value.items)
const addStructureButton = ref<HTMLButtonElement | null>(null)
let structureController: AbortController | undefined
let noticeTimer: ReturnType<typeof setTimeout> | undefined
async function loadStructure() {
  if (structureLoading.value && structureController) return
  const controller = new AbortController()
  structureController = controller; structureLoading.value = true; structureError.value = ''
  try {
    const result = await fetchInventoryStructure(controller.signal)
    if (!disposed) savedStructure.value = result.dimensions
  } catch (error) {
    if (!disposed && !controller.signal.aborted) structureError.value = error instanceof Error ? error.message : '库存结构读取失败 请重试'
  } finally { if (!disposed) structureLoading.value = false; structureController = undefined }
}
async function editStructure() {
  if (!canEditStructure.value) return
  structureDraft.value = activeDimension.value.items.map(item => ({ ...item }))
  structureError.value = ''; structureEditing.value = true
  await nextTick()
  const firstInput = document.querySelector<HTMLInputElement>('.structure-label-input')
  if (firstInput) firstInput.focus({ preventScroll: true })
  else addStructureButton.value?.focus({ preventScroll: true })
}
async function addStructureItem() {
  if (!structureEditing.value || structureSaving.value || structureDraft.value.length >= 100) return
  structureDraft.value.push({ label: '', value: 0 }); structureError.value = ''
  await nextTick()
  document.querySelectorAll<HTMLInputElement>('.structure-label-input').item(structureDraft.value.length - 1)?.focus({ preventScroll: true })
}
async function removeStructureItem(index: number) {
  if (!structureEditing.value || structureSaving.value) return
  structureDraft.value.splice(index, 1); structureError.value = ''
  await nextTick()
  const inputs = document.querySelectorAll<HTMLInputElement>('.structure-label-input')
  if (inputs.length) inputs.item(Math.min(index, inputs.length - 1))?.focus({ preventScroll: true })
  else addStructureButton.value?.focus({ preventScroll: true })
}
function cancelStructureEditing() {
  structureEditing.value = false; structureDraft.value = []; structureError.value = ''
  void loadStructure()
}
async function saveStructure() {
  if (structureSaving.value || !structureEditing.value) return
  if (structureDraft.value.some(item => typeof item.value !== 'number' || !Number.isSafeInteger(item.value) || item.value < 0 || item.value > 999999999999)) {
    structureError.value = '数量须为0至999999999999之间的整数'; return
  }
  structureSaving.value = true; structureError.value = ''
  const key = activeStructure.value
  try {
    const saved = await saveInventoryStructure(key, activeDimension.value.version, structureDraft.value)
    if (disposed) return
    savedStructure.value = savedStructure.value.map(item => item.key === key ? saved : item)
    structureEditing.value = false; structureDraft.value = []
    structureNotice.value = '保存成功'; clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => { structureNotice.value = '' }, 2400)
  } catch (error) {
    if (!disposed) structureError.value = error instanceof Error ? error.message : '保存失败 请重试'
  } finally { if (!disposed) structureSaving.value = false }
}
const structureTotal = computed(() => activeDimension.value.items.reduce((total, item) => total + item.value, 0))
const structureColors = ['#0f8e84', '#4776c5', '#e5a124', '#9670ad', '#cf735e']
function structureItemColor(index: number) {
  return structureColors[index] ?? `hsl(${Math.round((184 + (index - structureColors.length) * 137.508) % 360)} 44% 48%)`
}
const chartElement = ref<HTMLDivElement | null>(null)
let chart: ECharts | null = null
let resizeObserver: ResizeObserver | null = null

async function handleStructureKeydown(event: KeyboardEvent) {
  if (structureEditing.value || structureSaving.value) return
  const index = structureDimensions.findIndex((item) => item.key === activeStructure.value)
  let nextIndex: number
  switch (event.key) {
    case 'ArrowRight': nextIndex = (index + 1) % structureDimensions.length; break
    case 'ArrowLeft': nextIndex = (index - 1 + structureDimensions.length) % structureDimensions.length; break
    case 'Home': nextIndex = 0; break
    case 'End': nextIndex = structureDimensions.length - 1; break
    default: return
  }
  const nextDimension = structureDimensions[nextIndex]
  if (!nextDimension) return
  event.preventDefault()
  const tabList = event.currentTarget as HTMLElement
  activeStructure.value = nextDimension.key
  await nextTick()
  tabList.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus()
}

function formatCount(value: number) {
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 4 })
}

function formatPercent(value: number, total = structureTotal.value) {
  return `${(total > 0 && typeof value === 'number' && Number.isFinite(value) ? value / total * 100 : 0).toFixed(1)}%`
}

function renderStructureChart() {
  if (!chartElement.value) return
  if (!chart) chart = init(chartElement.value)
  const option: EChartsOption = {
    animation: true,
    color: activeDimension.value.items.map((_item, index) => structureItemColor(index)),
    tooltip: {
      trigger: 'item',
      confine: true,
      renderMode: 'richText',
      formatter: (params) => {
        const point = Array.isArray(params) ? params[0] : params
        const item = point ? activeDimension.value.items[point.dataIndex] : undefined
        if (!item) return ''
        return [item.label, `${formatCount(item.value)} 件  ${formatPercent(item.value)}`].filter(Boolean).join('\n')
      },
    },
    series: [{
      type: 'pie',
      stillShowZeroSum: false,
      animationDuration: 0,
      animationDurationUpdate: 0,
      name: activeDimension.value.label,
      radius: ['50%', '77%'],
      label: { show: false },
      labelLine: { show: false },
      emphasis: { scale: true, scaleSize: 4 },
      stateAnimation: { duration: 180, easing: 'cubicOut' },
      data: activeDimension.value.items.map((item) => ({ name: item.label, value: item.value })),
    }],
  }
  chart.setOption(option, true)
}

watch(activeDimension, renderStructureChart)

onMounted(() => {
  void loadInventory()
  void loadStructure()
  renderStructureChart()
  if (!chartElement.value) return
  resizeObserver = new ResizeObserver(() => chart?.resize())
  resizeObserver.observe(chartElement.value)
})

onBeforeUnmount(() => {
  disposed = true
  requestController?.abort()
  structureController?.abort()
  clearTimeout(noticeTimer)
  resizeObserver?.disconnect()
  chart?.dispose()
})
</script>

<template>
  <div class='inventory-page'>
    <nav class='inventory-scenarios' aria-label='库存监控场景'>
      <span class='scenario-label'>库存监控场景</span>
      <RouterLink to='/inventory/orders' class='scenario-chip'>下单看板</RouterLink>
    </nav>

    <section class='inventory-section' aria-labelledby='stock-overview-title'>
      <header class='inventory-section-heading'>
        <h2 id='stock-overview-title'>库存总览</h2>
        <div class='inventory-data-status'>
          <button class='inventory-refresh' type='button' :aria-label='loadError ? "重试读取库存" : "刷新库存数据"' :title='loadError ? "重试读取库存" : "刷新库存数据"' :disabled='loading' @click='loadInventory(true)'><RefreshCw :size='14' aria-hidden='true' /></button>
          <InventoryUploadButton v-if='canUpload' @uploaded='loadInventory(true)' />
          <span class='data-status' role='status' :title='inventoryStatus'>{{ overview ? formatCount(overview.source.skuCount) : '—' }} 个SKU</span>
        </div>
      </header>
      <p v-if='loadError' class='inventory-sync-error' role='alert'>{{ loadError }}</p>
      <dl class='stock-metrics' :aria-busy='loading'>
        <div v-for='metric in stockMetrics' :key='metric.key' class='stock-metric'>
          <dt>{{ metric.label }}</dt>
            <dd :title='metricDescription(overview?.stock[metric.key])'><strong :aria-label='metricDescription(overview?.stock[metric.key])'>{{ metricValue(overview?.stock[metric.key], metric.key === "returnInTransit") }}</strong><span class='metric-unit'>件</span></dd>
        </div>
      </dl>
    </section>

    <section class='replenishment-section' aria-label='补货概况'>
      <dl class='replenishment-metrics' :aria-busy='loading'>
        <div v-for='metric in replenishmentMetrics' :key='metric.label' class='replenishment-metric'>
          <dt>{{ metric.label }}</dt>
          <dd :title='metricDescription(overview?.replenishment[metric.key])'><strong :class='{ "needs-replenishment": metric.key === "replenishmentUnits" && (overview?.replenishment[metric.key].value ?? 0) > 0 }' :aria-label='metricDescription(overview?.replenishment[metric.key])'>{{ metricValue(overview?.replenishment[metric.key]) }}</strong><span class='metric-unit'>{{ metric.unit }}</span></dd>
        </div>
      </dl>
    </section>

    <section class='inventory-section structure-section' aria-labelledby='stock-structure-title'>
      <header class='inventory-section-heading structure-heading'>
        <h2 id='stock-structure-title'>理论库存结构</h2>
        <div class='structure-controls'>
        <div class='structure-tabs' role='tablist' aria-label='库存结构维度' @keydown='handleStructureKeydown'>
          <button
            v-for='dimension in structureDimensions'
            :id='`stock-tab-${dimension.key}`'
            :key='dimension.key'
            type='button'
            role='tab'
            :aria-selected='activeStructure === dimension.key'
            aria-controls='stock-structure-panel'
            :tabindex='activeStructure === dimension.key ? 0 : -1'
            :disabled='structureEditing || structureSaving'
            @click='activeStructure = dimension.key'
          >{{ dimension.label }}</button>
        </div>
        <div v-if='canUpload && structureEditing' class='structure-actions'>
            <button type='button' class='structure-button' :disabled='structureSaving' @click='cancelStructureEditing'>取消</button>
            <button type='submit' form='structure-edit-form' class='structure-button structure-save' :disabled='structureSaving'>{{ structureSaving ? '保存中' : '保存' }}</button>
        </div>
        </div>
      </header>
      <p v-if='structureError' class='inventory-sync-error' role='alert'>{{ structureError }} <button v-if='!structureEditing' type='button' class='structure-button' :disabled='structureLoading' @click='loadStructure'>重试</button></p>
      <div
        id='stock-structure-panel'
        class='structure-layout'
        role='tabpanel'
        :aria-labelledby='`stock-tab-${activeStructure}`'
        tabindex='0'
        :aria-busy='structureLoading || structureSaving'
      >
        <div class='structure-chart-wrap' :class='{ "can-edit": canEditStructure }'
          :role='canUpload ? "button" : "img"' :tabindex='canEditStructure ? 0 : -1'
          :aria-label='`${activeDimension.label}库存结构图${canUpload ? " 双击或按回车编辑" : ""}`'
          :aria-disabled='canUpload ? !canEditStructure : undefined'
          @dblclick='editStructure' @keydown.enter.prevent='editStructure' @keydown.space.prevent='editStructure'>
          <div ref='chartElement' class='structure-chart' aria-hidden='true'></div>
        </div>
        <form id='structure-edit-form' class='structure-edit-form' @submit.prevent='saveStructure'>
        <p v-if='structureLoading && !activeDimension.items.length' class='data-status' role='status'>正在读取库存结构</p>
        <p v-else-if='!visibleStructureItems.length' class='data-status'>暂无项目</p>
        <table v-else class='structure-legend' :class='{ "is-editing": structureEditing }' :aria-label='`${activeDimension.label}库存数量与占比`'>
          <tbody>
            <tr v-for='(item, index) in visibleStructureItems' :key='`${activeStructure}-${index}`'>
              <th scope='row' :aria-label='item.label || "未命名分类"'>
                <div class='structure-name'>
                <span class='legend-dot' :style='{ backgroundColor: structureItemColor(index) }' aria-hidden='true'></span>
                <input v-if='structureEditing' v-model='item.label' class='structure-label-input' :aria-label='`${activeDimension.label}第${index + 1}项名称`' maxlength='40' :disabled='structureSaving' />
                <span v-else>{{ item.label }}</span>
                </div>
              </th>
              <td><input v-if='structureEditing' v-model.number='item.value' class='structure-value-input' type='number' min='0' max='999999999999' step='1' required :aria-label='`${item.label || "未命名分类"}数量`' :disabled='structureSaving' /><template v-else>{{ formatCount(item.value) }}</template></td>
              <td v-if='!structureEditing'>{{ formatPercent(item.value) }}</td>
              <td v-else class='structure-item-actions'><button type='button' class='structure-remove' :aria-label='`删除${item.label || `第${index + 1}项`}`' :title='`删除${item.label || "项目"}`' :disabled='structureSaving' @click='removeStructureItem(index)'><Trash2 :size='14' aria-hidden='true' /></button></td>
            </tr>
          </tbody>
        </table>
        <button v-if='structureEditing' ref='addStructureButton' type='button' class='structure-button structure-add' :disabled='structureSaving || structureDraft.length >= 100' @click='addStructureItem'><Plus :size='14' aria-hidden='true' />新增项目</button>
        </form>
      </div>
    </section>
    <Teleport to='body'><Transition name='structure-toast'><div v-if='structureNotice' class='structure-toast' role='status'>{{ structureNotice }}</div></Transition></Teleport>
  </div>
</template>

<style scoped>
.inventory-page {
  --inventory-accent: #0f8e84;
  --inventory-accent-strong: #076b64;
  display: block;
}

.inventory-page > section + section {
  margin-top: 16px;
}

.inventory-scenarios {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: 2px 0 14px;
}

.scenario-label, .scenario-chip {
  color: var(--on-surface-muted);
  font-size: 12px;
  white-space: nowrap;
}

.scenario-chip {
  display: inline-flex;
  height: 28px;
  align-items: center;
  padding: 0 12px;
  background: var(--surface);
  border: 1px solid var(--divider-subtle);
  border-radius: 999px;
  transition: color 120ms ease-out, border-color 120ms ease-out;
}

.scenario-chip:hover {
  color: var(--inventory-accent-strong);
  border-color: var(--inventory-accent);
}

.inventory-section, .replenishment-section {
  min-width: 0;
  background: var(--surface);
  border-block: 1px solid var(--divider-subtle);
  border-radius: 18px;
}

.inventory-section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  min-height: 52px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--divider-subtle);
}

.inventory-section-heading h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 16.5px;
  font-weight: 600;
}

.inventory-section-heading h2::before {
  width: 3px;
  height: 16px;
  background: var(--inventory-accent);
  border-radius: 2px;
  content: '';
}

.data-status {
  color: var(--on-surface-subtle);
  font-size: 11.5px;
}

.inventory-data-status { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }
.inventory-sync-error { margin: 0; padding: 8px 20px; color: var(--error); font-size: 12px; overflow-wrap: anywhere; }
.inventory-data-status .data-status { overflow-wrap: anywhere; }
.inventory-refresh { display: inline-flex; width: 28px; height: 28px; flex: 0 0 28px; align-items: center; justify-content: center; padding: 0; color: var(--on-surface-muted); background: transparent; border: 1px solid var(--divider); border-radius: 999px; }
.inventory-refresh:hover:not(:disabled) { color: var(--inventory-accent-strong); border-color: var(--inventory-accent); }
.inventory-refresh:disabled { opacity: .5; cursor: wait; }

.stock-metrics, .replenishment-metrics {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  margin: 0;
  padding: 20px 0;
}

.stock-metric, .replenishment-metric {
  min-width: 0;
  padding: 0 20px;
}

.stock-metric + .stock-metric, .replenishment-metric + .replenishment-metric {
  border-left: 1px solid var(--divider-subtle);
}

dt {
  color: var(--on-surface-muted);
  font-size: 12px;
  line-height: 20px;
}

dd {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  margin: 8px 0 0;
}

dd strong {
  color: var(--on-surface);
  font-size: 25px;
  font-weight: 600;
  line-height: 32px;
  font-variant-numeric: tabular-nums;
}

.metric-unit {
  color: var(--on-surface-subtle);
  font-size: 11.5px;
}

.replenishment-metrics {
  grid-template-columns: repeat(5, minmax(0, 1fr));
  padding-block: 16px;
}

.replenishment-metric dd {
  margin-top: 4px;
}

.replenishment-metric strong {
  font-size: 19px;
  line-height: 24px;
}
.replenishment-metric strong.needs-replenishment { color: #c25a2f; }

.structure-tabs {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  padding: 2px;
  background: var(--surface);
  border: 1px solid var(--divider);
  border-radius: 18px;
}

.structure-tabs button {
  display: inline-flex;
  min-height: 28px;
  align-items: center;
  justify-content: center;
  padding: 0 12px;
  color: var(--on-surface-muted);
  background: transparent;
  border: 0;
  border-radius: 999px;
  font-size: 12px;
  white-space: nowrap;
  transition: background-color 120ms ease-out, color 120ms ease-out;
}

.structure-tabs button:hover {
  color: var(--inventory-accent-strong);
  background: var(--surface-alt);
}

.structure-tabs button[aria-selected='true'] {
  color: var(--on-primary);
  background: var(--primary);
  font-weight: 600;
}

.structure-controls, .structure-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.structure-button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; height: 32px; padding: 0 12px; color: var(--on-surface-muted); background: var(--surface); border: 1px solid var(--divider); border-radius: 18px; font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer; }
.structure-button:hover:not(:disabled) { color: var(--inventory-accent-strong); border-color: var(--inventory-accent); }
.structure-button:disabled { opacity: .55; cursor: default; }
.structure-save, .structure-save:hover:not(:disabled) { color: #fff; background: var(--inventory-accent-strong); border-color: var(--inventory-accent-strong); }
.structure-tabs button:disabled { cursor: default; }
.structure-tabs button:disabled:hover { background: transparent; color: var(--on-surface-muted); }
.structure-tabs button[aria-selected='true']:disabled:hover { background: var(--primary); color: var(--on-primary); }
.structure-edit-form { min-width: 0; }
.structure-legend.is-editing { table-layout: fixed; }
.structure-legend.is-editing th { width: 48%; }
.structure-legend.is-editing td:nth-child(2) { width: 38%; }
.structure-legend.is-editing td:last-child { width: 14%; padding-left: 4px; }
.structure-add { margin-top: 12px; }
.structure-remove { display: inline-flex; width: 32px; height: 32px; align-items: center; justify-content: center; padding: 0; color: var(--on-surface-muted); background: transparent; border: 0; border-radius: 12px; cursor: pointer; }
.structure-remove:hover:not(:disabled) { color: var(--error); background: var(--surface-alt); }
.structure-remove:disabled { opacity: .55; cursor: default; }
.structure-legend.is-editing th, .structure-legend.is-editing td { height: 40px; }
.structure-legend input { box-sizing: border-box; width: 100%; min-width: 0; height: 32px; padding: 0 8px; border: 1px solid var(--divider); border-radius: 12px; color: var(--on-surface); background: var(--surface); font: inherit; }
.structure-legend .structure-value-input { text-align: right; appearance: textfield; }
.structure-value-input::-webkit-inner-spin-button, .structure-value-input::-webkit-outer-spin-button { appearance: none; margin: 0; }
.structure-legend input:disabled { opacity: .6; }
.structure-toast { position: fixed; z-index: 3000; top: 24px; left: 50%; transform: translateX(-50%); padding: 12px 20px; border: 1px solid var(--divider); border-radius: 12px; color: #076b64; background: #fcfcfd; box-shadow: 0 8px 24px #1415191a; font-size: 13.5px; pointer-events: none; }
.structure-toast-enter-active, .structure-toast-leave-active { transition: opacity 180ms ease-out, translate 180ms ease-out; }
.structure-toast-enter-from, .structure-toast-leave-to { opacity: 0; translate: 0 -8px; }
@media (prefers-reduced-motion: reduce) { .structure-toast-enter-active, .structure-toast-leave-active { transition: none; } }

.inventory-page :focus-visible {
  outline-color: var(--inventory-accent);
}

.structure-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(200px, 280px);
  align-items: center;
  gap: 40px;
  min-height: 328px;
  padding: 20px 40px;
}

.structure-chart-wrap {
  position: relative;
  width: min(100%, 320px);
  justify-self: center;
}

.structure-chart-wrap.can-edit { cursor: pointer; }

.structure-chart {
  width: 100%;
  height: 288px;
}

.structure-legend {
  width: 100%;
  border-collapse: collapse;
  color: var(--on-surface);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.structure-legend th, .structure-legend td {
  height: 24px;
  padding: 0;
  vertical-align: middle;
  white-space: nowrap;
}

.structure-legend th {
  text-align: left;
  font-weight: 400;
}

.structure-name { display: flex; align-items: center; gap: 8px; min-width: 0; }
.structure-name > span:last-child { overflow: hidden; text-overflow: ellipsis; }

.structure-legend td {
  padding-left: 12px;
  text-align: right;
}

.legend-dot {
  flex: 0 0 8px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

@media (max-width: 1100px) {
  .stock-metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    row-gap: 24px;
  }

  .stock-metric:nth-child(2n + 1) {
    border-left: 0;
  }

  .structure-heading {
    align-items: flex-start;
  }

  .structure-layout {
    gap: 16px;
    padding-inline: 20px;
  }
}

@media (max-width: 680px) {
  .inventory-section-heading {
    padding-inline: 16px;
  }

  .stock-metric, .replenishment-metric {
    padding-inline: 16px;
  }

  .replenishment-metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    row-gap: 20px;
  }

  .replenishment-metric:nth-child(2n + 1) {
    border-left: 0;
  }

  .structure-tabs {
    width: 100%;
  }

  .structure-tabs button {
    padding-inline: 8px;
  }

  .structure-layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
    padding: 8px 16px 24px;
  }

  .structure-chart {
    height: 240px;
  }

  .structure-legend {
    max-width: 320px;
    justify-self: center;
  }
}
@media (max-width: 480px) {
  .stock-metrics { grid-template-columns: minmax(0, 1fr); }
  .stock-metric + .stock-metric { border-left: 0; }
}
</style>
