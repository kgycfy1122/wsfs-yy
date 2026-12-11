import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { computed } from 'vue'
import type { TaobaoGalleryProduct, TaobaoPromotionPlan } from '../src/api/taobao'
import { readTaobaoGalleryState } from '../src/utils/taobao-gallery'
import { taobaoPromotionMetrics, taobaoSalesMetrics } from '../src/utils/taobao-metrics'
import { matchesTaobaoPromotionPlan, taobaoPromotionWindow } from '../src/utils/taobao-promotion-plans'
import { dashboardCalculations, dashboardSource } from './helpers/taobao-dashboard'

const ranges = ['yesterday', 'd7', 'd15', 'd30', 'new7', 'new30'] as const
const metric = (spend: number) => ({ spend, revenue: spend * 3, totalRevenue: spend * 6, carts: spend / 5, clicks: spend * 2, impressions: spend * 20, recordCount: 1 })
const plan = (name: string, channel: 'crowd' | 'keyword', spend: number): TaobaoPromotionPlan => ({ name, channel,
  metrics: Object.fromEntries(ranges.map((range, i) => [range, metric(spend * (i + 1))])) as TaobaoPromotionPlan['metrics'] })
function product(id: string, arrivalDate: string, revenue = 100, refundAmount = 20): TaobaoGalleryProduct {
  const sales = { revenue, refundAmount, refundRate: revenue ? refundAmount / revenue : null,
    visitors: 100, buyers: 2, addToCart: 10, quantity: 3, uv: revenue / 100, promotionCost: 270,
    promotionRevenue: 810, promotionTotalRevenue: 1620 }
  const window = { crowd: metric(250), keyword: metric(20), totalSpend: 270 }
  return { id, name: id, productNo: id, category: '毛衣', arrivalDate, season: '冬', level: null,
    crowdPlan: '仅包含动销的诊断标签', keywordPlan: null, cooperationLevel: null, spuOperationStatus: null,
    crowdAdjustment: null, keywordAdjustment: null, rankChange: 0, salesChange: 0,
    sales: { d7: sales, d30: { ...sales, revenue: revenue * 3 }, new7: sales, new30: sales },
    promotions: { yesterday: window, d7: window, d15: window },
    salesPromotions: { d7: window, d30: { ...window, totalSpend: 540, crowd: metric(500), keyword: metric(40) }, new7: window, new30: window },
    promotionPlans: [plan('真实主推', 'crowd', 20), plan('真实动销', 'crowd', 230), plan('真实主推', 'keyword', 20)],
  } as unknown as TaobaoGalleryProduct
}
const products = () => [product('one', '2026-11-01'), product('two', '2026-11-02', 0, 30)]
const headline = (result: any, label: string) => result.summaryMetrics.value.find((m: any) => m.label === label)?.value

test('A1 refund formula stays unchanged as requested, including zero-sales exclusion and genuine zero', () => {
  const { result } = dashboardCalculations(products())
  assert.equal(headline(result, '退货率'), '20.0%')
  const zero = dashboardCalculations([product('zero', '2026-11-01', 100, 0)])
  assert.equal(headline(zero.result, '退货率'), '0.0%')
})

test('maintained cooperation is shared by the card and sales/promotion filters, with empty values kept separate', () => {
  const rows = products()
  rows[0]!.cooperationLevel = '主推'
  const { result, state } = dashboardCalculations(rows, { cooperations: ['主推'] })
  assert.deepEqual(result.filteredProducts.value.map((p: TaobaoGalleryProduct) => p.id), ['one'])
  assert.deepEqual(result.overviewProducts.value.map((p: TaobaoGalleryProduct) => p.id), ['one'])
  result.switchView('promotion')
  assert.deepEqual(result.filteredProducts.value.map((p: TaobaoGalleryProduct) => p.id), ['one'])
  state.cooperations = ['__none__']
  assert.deepEqual(result.filteredProducts.value.map((p: TaobaoGalleryProduct) => p.id), ['two'])
  const source = readFileSync(new URL('../src/components/TaobaoProductCard.vue', import.meta.url), 'utf8')
  const block = source.slice(source.indexOf('const facts ='), source.indexOf('const salesHero ='))
  const facts = new Function('computed', 'props', 'shortDate', 'signed', 'tone', 'percent', block + '\nreturn facts;')(
    computed, { product: rows[0] }, (v: unknown) => v, (v: unknown) => v, () => '', (v: unknown) => v)
  assert.equal(facts.value.find((row: any) => row.label === '合作等级').value, '主推')
  rows[0]!.cooperationLevel = null
  const empty = new Function('computed', 'props', 'shortDate', 'signed', 'tone', 'percent', block + '\nreturn facts;')(
    computed, { product: rows[0] }, (v: unknown) => v, (v: unknown) => v, () => '', (v: unknown) => v)
  assert.equal(empty.value.find((row: any) => row.label === '合作等级').value, '—')
})

test('A2 raw selected plans drive KPI, season, gallery, CPC and both channels together', () => {
  const { state, result } = dashboardCalculations(products(), { view: 'promotion', galleryMetricTab: 'crowd', promotionRange: 'yesterday' })
  result.selectPlan('crowd|主推')
  assert.equal(result.overviewProducts.value.length, 2, 'diagnosis labels must not exclude true main plans')
  assert.equal(result.filteredProducts.value.length, 2)
  assert.equal(headline(result, '人群花费'), '40.0')
  assert.equal(headline(result, '人群CPC'), '¥0.5')
  assert.equal(headline(result, '关键词花费'), '—', 'do not borrow other-channel spend')
  assert.equal(result.promotionPlanPoints.value[0].primary, 40)
  assert.equal(result.promotionSeasonPoints.value.reduce((n: number, p: any) => n + p.primary, 0), 40)
  assert.equal(result.filteredProducts.value.reduce((n: number, p: TaobaoGalleryProduct) => n + (taobaoPromotionMetrics(p, state).totalSpend ?? 0), 0), 40)
})

test('A3 dropdown, pinned dropdown and chart share one plan state, including restored legacy filters', () => {
  const { state, result } = dashboardCalculations(products(), { view: 'promotion', galleryMetricTab: 'keyword', promotionRange: 'yesterday' })
  assert.equal((dashboardSource.match(/v-model='planFilter' :options='adPlanFilterOptions'/g) ?? []).length, 2)
  state.planFilter = 'keyword|主推'
  assert.equal(result.promotionPlanPoints.value.length, 1)
  assert.equal(headline(result, '关键词花费'), '40.0')
  assert.equal(headline(result, '人群花费'), '—')
  result.selectPlan('keyword|主推')
  assert.equal(state.planFilter, '')
  assert.equal(headline(result, '人群花费'), '500.0')
  const restored = readTaobaoGalleryState({ gallery: JSON.stringify({ adPlanFilter: 'crowd|主推', view: 'promotion' }) })
  assert.equal(restored.planFilter, 'crowd|主推')
  assert.equal(restored.adPlanFilter, '')
})

test('A4 hidden arrival controls stop filtering promotion and resume when returning to sales', () => {
  const { state, result } = dashboardCalculations(products(), {
    arrivalDate: '2026-11-01', arrivalFrom: '2026-11-01', arrivalTo: '2026-11-01', promotionRange: 'yesterday',
  })
  assert.equal(result.overviewProducts.value.length, 1)
  result.switchView('promotion')
  assert.equal(result.overviewProducts.value.length, 2)
  assert.equal(result.filteredProducts.value.length, 2)
  assert.equal(headline(result, '人群花费'), '500.0')
  assert.equal(state.arrivalDate, '2026-11-01')
  result.switchView('sales')
  assert.equal(result.overviewProducts.value.length, 1)
  assert.equal(result.filteredProducts.value.length, 1)
})

test('A5 sales-card hero and channel rows share the sales window even for old inconsistent state', () => {
  const p = product('one', '2026-11-01')
  const state = readTaobaoGalleryState({})
  state.view = 'promotion'; state.galleryMetricTab = 'sales'; state.period = 'd30'; state.promotionRange = 'yesterday'
  const window = taobaoPromotionMetrics(p, state)
  assert.equal(window.totalSpend, 540)
  assert.equal(window.totalSpend, window.crowd.spend! + window.keyword.spend!)
  const source = readFileSync(new URL('../src/components/TaobaoProductCard.vue', import.meta.url), 'utf8')
  const block = source.slice(source.indexOf('const salesHero ='), source.indexOf('const salesCrowd ='))
  const hero = new Function('computed', 'sales', 'promotion', 'compactMoney', 'money', block + '\nreturn salesHero;')(
    computed, computed(() => p.sales.d30), computed(() => window), (value: unknown) => value, (value: unknown) => value)
  assert.equal(hero.value.find((row: any) => row.label === '花费').value, window.totalSpend)
})

test('A6 actual view and gallery handlers keep visible periods aligned and remember each period', () => {
  const { state, result } = dashboardCalculations(products(), { period: 'd30', promotionRange: 'yesterday' })
  assert.equal(headline(result, '销售额'), '300')
  result.switchGalleryTab('crowd')
  assert.equal(state.view, 'promotion')
  assert.equal(result.salesPeriodsActive.value, false)
  assert.equal(headline(result, '人群花费'), '500.0')
  state.promotionRange = 'd15'
  result.switchGalleryTab('sales')
  assert.equal(state.view, 'sales')
  assert.equal(result.salesPeriodsActive.value, true)
  assert.equal(state.period, 'd30')
  assert.equal(headline(result, '销售额'), '300')
  result.switchView('promotion')
  assert.equal(state.galleryMetricTab, 'crowd')
  assert.equal(state.promotionRange, 'd15')
  const restored = readTaobaoGalleryState({ gallery: JSON.stringify({ view: 'sales', galleryMetricTab: 'keyword', period: 'd30', promotionRange: 'yesterday' }) })
  assert.equal(restored.view, 'promotion')
  assert.equal(restored.period, 'd30')
  assert.equal(restored.promotionRange, 'yesterday')
})

test('selected plans retain all six windows, valid zero and record-only rows without falling back to channel totals', () => {
  const p = product('one', '2026-11-01')
  for (const [i, range] of ranges.entries()) {
    assert.equal(matchesTaobaoPromotionPlan(p, 'crowd|主推', range), true)
    assert.equal(taobaoPromotionWindow(p, range, 'crowd|主推').totalSpend, 20 * (i + 1))
    if (range !== 'yesterday' && range !== 'd15') {
      assert.equal(taobaoSalesMetrics(p, { period: range, planFilter: 'crowd|主推' }).promotionCost, 20 * (i + 1))
    }
  }
  const empty = { spend: null, revenue: null, totalRevenue: null, carts: null, clicks: null, impressions: null, recordCount: 0 }
  p.promotionPlans![0]!.metrics.yesterday = empty
  assert.equal(matchesTaobaoPromotionPlan(p, 'crowd|主推', 'yesterday'), false)
  empty.recordCount = 1
  assert.equal(matchesTaobaoPromotionPlan(p, 'crowd|主推', 'yesterday'), true)
  p.promotionPlans![0]!.metrics.yesterday = { ...empty, spend: 0 }
  assert.equal(taobaoPromotionMetrics(p, { view: 'promotion', galleryMetricTab: 'crowd', period: 'd7', promotionRange: 'yesterday', planFilter: 'crowd|主推' }).totalSpend, 0)
})

test('unapproved A7/B scopes retain existing chart ROI, footer, hidden categories and gallery amount ranges', () => {
  const p = product('hidden', '2026-11-01'); p.category = '短裤'; p.sales.d7.promotionCost = null
  const { state, result } = dashboardCalculations([p, product('normal', '2026-11-02')])
  assert.equal(result.sellingCount.value, 2)
  assert.equal(result.overviewProducts.value.length, 2)
  assert.equal(result.filteredProducts.value.length, 1)
  state.minSales = '9999'
  assert.equal(result.overviewProducts.value.length, 2)
  assert.equal(result.filteredProducts.value.length, 0)
  assert.equal(result.seasonChartPoints.value.length, 12)
  state.minSales = ''; state.selectedCategories = ['短裤']
  assert.equal(result.seasonChartPoints.value.find((p: any) => p.key === '2026冬').roi, 0)
})
