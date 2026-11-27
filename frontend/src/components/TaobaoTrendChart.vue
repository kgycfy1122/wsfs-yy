<script setup lang='ts'>
import { BarChart, LineChart, type BarSeriesOption, type LineSeriesOption } from 'echarts/charts'
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components'
import { init, use, type ECharts } from 'echarts/core'
import type { EChartsOption } from 'echarts'
import { CanvasRenderer } from 'echarts/renderers'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

export interface TaobaoTrendPoint {
  key: string
  label: string
  primary: number
  secondary: number
  roi: number
  addCost?: number
}

const props = withDefaults(defineProps<{
  points: TaobaoTrendPoint[]
  mode: 'sales' | 'promotion'
  selectedKey?: string
  rotateLabels?: boolean
}>(), { selectedKey: '', rotateLabels: false })
const emit = defineEmits<{ select: [key: string] }>()

use([BarChart, LineChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer])

const chartElement = ref<HTMLDivElement | null>(null)
let chart: ECharts | null = null
let resizeObserver: ResizeObserver | null = null

function compactMoney(value: number) {
  if (Math.abs(value) >= 100_000_000) return `${(value / 100_000_000).toFixed(1)}亿`
  if (Math.abs(value) >= 10_000) return `${(value / 10_000).toFixed(1)}W`
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 0 })
}

function formatTooltipValue(value: unknown) {
  const amount = Number(value)
  if (!Number.isFinite(amount)) return String(value)
  const absolute = Math.abs(amount)
  if (absolute >= 100_000_000) return `${(amount / 100_000_000).toFixed(2)}亿`
  if (absolute >= 10_000) return `${(amount / 10_000).toFixed(2)}W`
  return amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function token(name: string, fallback: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
}

function renderChart() {
  if (!chartElement.value || props.points.length === 0) return
  const colors = {
    primary: token('--primary', '#22702f'),
    secondary: token('--brand-mark-background', '#1565c0'),
    text: token('--on-surface-muted', '#777a82'),
    subtle: token('--divider-subtle', '#e9eaed'),
    surface: token('--surface', '#fcfcfd'),
    foreground: token('--on-surface', '#141519'),
  }
  const activeData = (value: number, key: string) => key === props.selectedKey
    ? { value, itemStyle: { borderColor: colors.foreground, borderWidth: 2 } }
    : value
  const isPromotion = props.mode === 'promotion'
  const series: (BarSeriesOption | LineSeriesOption)[] = [
    {
      name: isPromotion ? '推广花费' : '销售额',
      type: 'bar',
      barMaxWidth: 18,
      itemStyle: { color: colors.primary, borderRadius: [2, 2, 0, 0] },
      data: props.points.map((point) => activeData(point.primary, point.key)),
    },
    {
      name: isPromotion ? '推广总成交' : '推广花费',
      type: 'bar',
      barMaxWidth: 10,
      barGap: '15%',
      itemStyle: { color: colors.secondary, borderRadius: [2, 2, 0, 0] },
      data: props.points.map((point) => activeData(point.secondary, point.key)),
    },
    {
      name: '投入产出比',
      type: 'line',
      yAxisIndex: 1,
      smooth: true,
      symbol: 'circle',
      symbolSize: 5,
      lineStyle: { color: '#b45309', width: 2 },
      itemStyle: { color: '#b45309' },
      data: props.points.map((point) => point.roi),
    },
  ]
  if (isPromotion) {
    series.push({
      name: '加购成本',
      type: 'line',
      yAxisIndex: 1,
      smooth: true,
      symbol: 'circle',
      symbolSize: 4,
      lineStyle: { color: '#777a82', width: 1.5 },
      itemStyle: { color: '#777a82' },
      data: props.points.map((point) => point.addCost ?? 0),
    })
  }

  const option: EChartsOption = {
    backgroundColor: 'transparent',
    animationDuration: 220,
    tooltip: {
      trigger: 'axis',
      backgroundColor: colors.surface,
      borderColor: colors.subtle,
      textStyle: { color: colors.foreground, fontSize: 12 },
      axisPointer: { type: 'shadow' },
      valueFormatter: formatTooltipValue,
    },
    legend: {
      bottom: 0,
      icon: 'roundRect',
      itemWidth: 10,
      itemHeight: 7,
      itemGap: 16,
      textStyle: { color: colors.text, fontSize: 11 },
    },
    grid: { left: 8, right: 12, top: 18, bottom: 48, containLabel: true },
    xAxis: {
      type: 'category',
      boundaryGap: true,
      data: props.points.map((point) => point.label),
      axisLine: { lineStyle: { color: colors.subtle } },
      axisTick: { show: false },
      axisLabel: {
        color: colors.text,
        fontSize: 10,
        interval: 'auto',
        rotate: props.rotateLabels ? 48 : 0,
      },
    },
    yAxis: [
      {
        type: 'value',
        splitLine: { lineStyle: { color: colors.subtle, type: 'dashed' } },
        axisLabel: { color: colors.text, fontSize: 10, formatter: (value: number) => compactMoney(value) },
      },
      {
        type: 'value',
        splitLine: { show: false },
        axisLabel: { color: colors.text, fontSize: 10, formatter: (value: number) => value.toFixed(1) },
      },
    ],
    series,
  }

  if (!chart) {
    chart = init(chartElement.value)
    chart.on('click', (event) => {
      const index = typeof event.dataIndex === 'number' ? event.dataIndex : -1
      const point = props.points[index]
      if (point) emit('select', point.key)
    })
  }
  chart.setOption(option, true)
}

onMounted(() => {
  renderChart()
  if (chartElement.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => chart?.resize())
    resizeObserver.observe(chartElement.value)
  }
})

watch(() => [props.points, props.mode, props.selectedKey, props.rotateLabels], renderChart, { deep: true })

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  chart?.dispose()
  chart = null
})
</script>

<template>
  <div v-if='points.length' ref='chartElement' class='trend-chart-canvas' role='img' aria-label='经营数据组合趋势图'></div>
  <div v-else class='trend-chart-empty'>暂无可展示数据</div>
</template>

<style scoped>
.trend-chart-canvas, .trend-chart-empty { width: 100%; height: 300px; }
.trend-chart-empty { display: grid; place-items: center; color: var(--on-surface-muted); font-size: 12px; }
</style>
