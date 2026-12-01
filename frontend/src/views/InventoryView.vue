<script setup lang='ts'>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { RefreshCw } from '@lucide/vue'
import { PieChart } from 'echarts/charts'
import { TooltipComponent } from 'echarts/components'
import { init, use, type ECharts } from 'echarts/core'
import type { EChartsOption } from 'echarts'
import { CanvasRenderer } from 'echarts/renderers'
import { inventoryStructureDimensions } from '../data/inventory-structure'
import { fetchInventoryOverview, type InventoryMetric, type InventoryOverview } from '../api/inventory'

use([PieChart, TooltipComponent, CanvasRenderer])

const overview = shallowRef<InventoryOverview | null>(null)
const loading = ref(true)
const loadError = ref('')
let requestController: AbortController | null = null
let disposed = false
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
  if (!overview.value?.source.skuCount) return '商品库存表暂无数据'
  const source = overview.value.source
  return `${formatCount(source.styleCount)} 款 · ${formatCount(source.skuCount)} 个SKU`
})

async function loadInventory() {
  if (requestController) return
  const controller = new AbortController()
  requestController = controller
  loading.value = true
  loadError.value = ''
  try {
    const result = await fetchInventoryOverview(controller.signal)
    if (!disposed) overview.value = result
  } catch {
    if (!disposed && !controller.signal.aborted) loadError.value = '库存读取失败，请重试。'
  } finally {
    requestController = null
    if (!disposed) loading.value = false
  }
}

function metricValue(metric: InventoryMetric | undefined) {
  if (metric?.value === null || metric?.value === undefined) return '—'
  return formatCount(metric.value)
}

function metricDescription(metric: InventoryMetric | undefined) {
  if (!metric) return loadError.value || (loading.value ? '正在读取库存数据' : '暂无数据')
  if (metric.value === null) return metric.reason || '暂无数据'
  return `${formatCount(metric.value)}；汇总 ${formatCount(metric.populatedRows)} 条有值记录，空值不作为0计入。`
}
const structureDimensions = inventoryStructureDimensions
const activeStructure = ref<(typeof structureDimensions)[number]['key']>('sales-level')
const activeDimension = computed(() => structureDimensions.find((item) => item.key === activeStructure.value)!)
const structureTotal = computed(() => activeDimension.value.items.reduce((total, item) => total + item.value, 0))
const structureColors = ['#0f8e84', '#4776c5', '#e5a124', '#9670ad', '#cf735e']
const chartElement = ref<HTMLDivElement | null>(null)
let chart: ECharts | null = null
let resizeObserver: ResizeObserver | null = null

async function handleStructureKeydown(event: KeyboardEvent) {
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

function formatPercent(value: number) {
  return `${(value / structureTotal.value * 100).toFixed(1)}%`
}

function renderStructureChart() {
  if (!chartElement.value) return
  if (!chart) chart = init(chartElement.value)
  const option: EChartsOption = {
    animation: true,
    color: structureColors,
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

watch(activeStructure, renderStructureChart)

onMounted(() => {
  void loadInventory()
  renderStructureChart()
  if (!chartElement.value) return
  resizeObserver = new ResizeObserver(() => chart?.resize())
  resizeObserver.observe(chartElement.value)
})

onBeforeUnmount(() => {
  disposed = true
  requestController?.abort()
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
          <span class='data-status' :role='loadError ? "alert" : "status"'>{{ inventoryStatus }}</span>
          <button class='inventory-refresh' type='button' :aria-label='loadError ? "重试读取库存" : "刷新库存数据"' :title='loadError ? "重试读取库存" : "刷新库存数据"' :disabled='loading' @click='loadInventory'><RefreshCw :size='14' aria-hidden='true' /></button>
        </div>
      </header>
      <dl class='stock-metrics' :aria-busy='loading'>
        <div v-for='metric in stockMetrics' :key='metric.key' class='stock-metric'>
          <dt>{{ metric.label }}</dt>
          <dd :title='metricDescription(overview?.stock[metric.key])'><strong :aria-label='metricDescription(overview?.stock[metric.key])'>{{ metricValue(overview?.stock[metric.key]) }}</strong><span class='metric-unit'>件</span></dd>
        </div>
      </dl>
    </section>

    <section class='replenishment-section' aria-label='补货概况'>
      <dl class='replenishment-metrics' :aria-busy='loading'>
        <div v-for='metric in replenishmentMetrics' :key='metric.label' class='replenishment-metric'>
          <dt>{{ metric.label }}</dt>
          <dd :title='metricDescription(overview?.replenishment[metric.key])'><strong :aria-label='metricDescription(overview?.replenishment[metric.key])'>{{ metricValue(overview?.replenishment[metric.key]) }}</strong><span class='metric-unit'>{{ metric.unit }}</span></dd>
        </div>
      </dl>
    </section>

    <section class='inventory-section structure-section' aria-labelledby='stock-structure-title'>
      <header class='inventory-section-heading structure-heading'>
        <h2 id='stock-structure-title'>理论库存结构</h2>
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
            @click='activeStructure = dimension.key'
          >{{ dimension.label }}</button>
        </div>
      </header>
      <div
        id='stock-structure-panel'
        class='structure-layout'
        role='tabpanel'
        :aria-labelledby='`stock-tab-${activeStructure}`'
        tabindex='0'
      >
        <div class='structure-chart-wrap' aria-hidden='true'>
          <div ref='chartElement' class='structure-chart'></div>
        </div>
        <table class='structure-legend' :aria-label='`${activeDimension.label}库存数量与占比`'>
          <tbody>
            <tr v-for='(item, index) in activeDimension.items' :key='`${activeStructure}-${index}`'>
              <th scope='row' :aria-label='item.label || "未命名分类"'>
                <span class='legend-dot' :style='{ backgroundColor: structureColors[index] }' aria-hidden='true'></span>
                <span>{{ item.label }}</span>
              </th>
              <td>{{ formatCount(item.value) }}</td>
              <td>{{ formatPercent(item.value) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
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

.inventory-data-status { display: flex; align-items: center; gap: 8px; min-width: 0; }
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
  display: flex;
  align-items: center;
  gap: 8px;
  text-align: left;
  font-weight: 400;
}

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
