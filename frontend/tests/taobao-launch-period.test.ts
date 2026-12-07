import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computed, reactive } from 'vue'
import type { TaobaoGalleryProduct } from '../src/api/taobao'
import { createTaobaoGalleryState, filterTaobaoGalleryProducts, readTaobaoGalleryState, taobaoProductSortValue } from '../src/utils/taobao-gallery'
import { taobaoLaunchDateRequired, taobaoPromotionMetrics } from '../src/utils/taobao-metrics'

const channel = (spend: number | null) => ({ spend, revenue: 0, totalRevenue: 0, carts: 1, clicks: 1, impressions: 1 })
const window = (crowd: number, keyword: number) => ({ crowd: channel(crowd), keyword: channel(keyword), totalSpend: crowd + keyword })
const metric = { revenue: 100, promotionCost: 40 }
const product = {
  id: '001', name: 'test', productNo: '001', arrivalDate: '2026-11-01', category: '毛衣',
  sales: { d7: metric, d30: metric, new7: metric, new30: metric },
  promotions: { d7: window(500, 200), d15: window(800, 300), yesterday: window(50, 20) },
  salesPromotions: { d7: window(500, 200), d30: window(900, 400), new7: window(37, 3), new30: window(107, 15) },
} as unknown as TaobaoGalleryProduct

test('launch dashboard statistics require dates, while gallery products remain visible without dates', () => {
  const state = createTaobaoGalleryState()
  assert.equal(taobaoLaunchDateRequired(state), false)
  for (const period of ['new7', 'new30'] as const) {
    state.period = period
    assert.equal(taobaoLaunchDateRequired(state), true)
    assert.equal(filterTaobaoGalleryProducts([product], state).length, 1)
    state.arrivalDate = '2026-11-01'
    assert.equal(taobaoLaunchDateRequired(state), false)
    assert.equal(filterTaobaoGalleryProducts([product], state).length, 1)
    state.arrivalDate = ''; state.arrivalFrom = '2026-11-01'
    assert.equal(taobaoLaunchDateRequired(state), false)
    state.arrivalTo = '2026-11-30'
    assert.equal(taobaoLaunchDateRequired(state), false)
    state.arrivalFrom = ''
    assert.equal(taobaoLaunchDateRequired(state), false)
    state.arrivalTo = ''
  }
  state.view = 'promotion'
  assert.equal(taobaoLaunchDateRequired(state), false)
  state.view = 'sales'; state.period = 'd30'
  assert.equal(taobaoLaunchDateRequired(state), false)
})

test('gallery remains available for every metric tab without launch dates and still applies explicit filters', () => {
  const state = createTaobaoGalleryState()
  for (const period of ['new7', 'new30'] as const) {
    state.period = period
    for (const tab of ['sales', 'crowd', 'keyword'] as const) {
      state.galleryMetricTab = tab
      assert.equal(filterTaobaoGalleryProducts([product], state).length, 1)
      assert.equal(filterTaobaoGalleryProducts([{ ...product, arrivalDate: null }], state).length, 1)
      state.keyword = 'not-a-product'
      assert.equal(filterTaobaoGalleryProducts([product], state).length, 0)
      state.keyword = ''
      state.arrivalDate = '2026-11-02'
      assert.equal(filterTaobaoGalleryProducts([product], state).length, 0)
      state.arrivalDate = ''
      assert.equal(filterTaobaoGalleryProducts([product], state).length, 1)
    }
  }
})

test('clearing dates immediately restores the gate; season and year alone do not unlock launch data', () => {
  const state = reactive(createTaobaoGalleryState())
  state.period = 'new7'; state.season = '冬'; state.seasonYear = '2026'
  const waiting = computed(() => taobaoLaunchDateRequired(state))
  assert.equal(waiting.value, true)
  state.arrivalDate = '2026-11-01'; assert.equal(waiting.value, false)
  state.arrivalDate = ''; assert.equal(waiting.value, true)
  state.arrivalFrom = '2026-11-01'; state.arrivalTo = '2026-11-30'; assert.equal(waiting.value, false)
  state.arrivalFrom = ''; state.arrivalTo = ''; assert.equal(waiting.value, true)
})

test('restored filters follow the gate and invalid dates cannot unlock launch periods', () => {
  const restore = (values: Record<string, unknown>) => readTaobaoGalleryState({ gallery: JSON.stringify({ period: 'new30', ...values }) })
  assert.equal(taobaoLaunchDateRequired(restore({})), true)
  assert.equal(taobaoLaunchDateRequired(restore({ arrivalDate: '2026-11-01' })), false)
  for (const date of ['invalid', '2026-02-30', '2026-2-1']) {
    assert.equal(taobaoLaunchDateRequired(restore({ arrivalDate: date })), true)
  }
  assert.equal(taobaoLaunchDateRequired(restore({ arrivalFrom: '2026-11-30', arrivalTo: '2026-11-01' })), true)
})

test('gallery spend and both promotion channels follow launch windows independently of the recent range', () => {
  const state = createTaobaoGalleryState()
  state.arrivalDate = '2026-11-01'; state.period = 'new7'
  assert.deepEqual(taobaoPromotionMetrics(product, state), window(37, 3))
  state.promotionRange = 'd15'
  assert.equal(taobaoPromotionMetrics(product, state).totalSpend, 40)
  state.period = 'new30'
  assert.deepEqual(taobaoPromotionMetrics(product, state), window(107, 15))
  const missing = { ...product, salesPromotions: undefined }
  assert.equal(taobaoPromotionMetrics(missing, state).totalSpend, null, 'missing launch sums must not borrow recent spend')
  state.view = 'promotion'
  state.galleryMetricTab = 'crowd'
  assert.equal(taobaoPromotionMetrics(product, state).totalSpend, 1100)
})

test('crowd and keyword metrics, sort and spend filters use yesterday or the selected recent 7 or 15 days', () => {
  const state = createTaobaoGalleryState()
  state.period = 'new7'; state.sortBy = 'spend'
  for (const tab of ['crowd', 'keyword'] as const) {
    state.galleryMetricTab = tab
    for (const range of ['yesterday', 'd7', 'd15'] as const) {
      state.promotionRange = range
      const expected = product.promotions[range][tab].spend!
      assert.equal(taobaoPromotionMetrics(product, state)[tab].spend, expected)
      assert.equal(taobaoProductSortValue(product, state), expected)
      state.minPromotion = String(expected); state.maxPromotion = String(expected)
      assert.equal(filterTaobaoGalleryProducts([product], state).length, 1)
      state.minPromotion = String(expected + 1); state.maxPromotion = ''
      assert.equal(filterTaobaoGalleryProducts([product], state).length, 0)
      state.minPromotion = ''
    }
  }
})

test('restored periods preserve yesterday, recent 7 days and recent 15 days across all metric tabs', () => {
  for (const tab of ['sales', 'crowd', 'keyword'] as const) {
    for (const range of ['yesterday', 'd7', 'd15'] as const) {
      const state = readTaobaoGalleryState({ gallery: JSON.stringify({ galleryMetricTab: tab, promotionRange: range, period: 'new30' }) })
      assert.equal(state.promotionRange, range)
      assert.equal(state.period, 'new30', 'remember the sales period when switching metric tabs')
    }
  }
})
