import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PromotionMetrics, TaobaoProduct } from '../src/api/taobao'
import { taobaoPromotionRoi } from '../src/utils/taobao-metrics'
import { createTaobaoGalleryState, taobaoProductSortValue } from '../src/utils/taobao-gallery'

const metric = (spend: number | null, totalRevenue: number | null, revenue = 10): PromotionMetrics => ({
  spend, totalRevenue, revenue, carts: 1, clicks: 1, impressions: 10,
})

test('ROI uses total revenue, preserves zero and leaves missing or zero-cost results empty', () => {
  assert.equal(taobaoPromotionRoi(metric(100, 800, 200)), 8)
  assert.equal(taobaoPromotionRoi(metric(100, 0, 200)), 0)
  assert.equal(taobaoPromotionRoi(metric(100, null, 200)), null)
  assert.equal(taobaoPromotionRoi(metric(0, 800)), null)
  assert.equal(taobaoPromotionRoi(metric(null, 800)), null)
  assert.equal(taobaoPromotionRoi({ ...metric(100, 800), totalRevenue: undefined }), null)
})

test('crowd and keyword ROI sorting use the recent promotion period regardless of the dashboard sales period', () => {
  const product = {
    promotions: { d7: { crowd: metric(100, 800, 200), keyword: metric(100, 600, 100) } },
    salesPromotions: { new7: { crowd: metric(10, 90, 20), keyword: metric(10, 70, 10) } },
  } as unknown as TaobaoProduct
  const state = createTaobaoGalleryState()
  state.sortBy = 'roi'; state.view = 'promotion'
  state.galleryMetricTab = 'crowd'
  assert.equal(taobaoProductSortValue(product, state), 8)
  state.galleryMetricTab = 'keyword'
  assert.equal(taobaoProductSortValue(product, state), 6)
  state.view = 'sales'; state.period = 'new7'
  assert.equal(taobaoProductSortValue(product, state), 6)
  state.galleryMetricTab = 'crowd'
  assert.equal(taobaoProductSortValue(product, state), 8)
})
