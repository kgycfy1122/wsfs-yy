import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TaobaoProduct } from '../src/api/taobao'
import { yesterdayDiagnosisDate, matchesYesterdayAdjustment } from '../src/utils/taobao-diagnosis-date'
import { createTaobaoGalleryState, filterTaobaoGalleryProducts, taobaoDimensionScope, matchesTaobaoDimensions } from '../src/utils/taobao-gallery'

const date = '2026-11-26'
const adjustment = '🤎优化价格'
function product(id: string, crowdDate: string | null, keywordDate: string | null) {
  return {
    id, name: id, category: '毛衣', crowdDiagnosisDate: crowdDate, keywordDiagnosisDate: keywordDate,
    crowdAdjustment: adjustment, keywordAdjustment: adjustment,
    sales: { d7: { revenue: 100, promotionCost: 10 } },
    promotions: { d7: { crowd: { spend: 10 }, keyword: { spend: 10 } } },
  } as unknown as TaobaoProduct
}

test('yesterday uses Shanghai calendar boundaries, including month/year and leap days', () => {
  for (const [now, expected] of [
    ['2026-11-26T15:59:59Z', '2026-11-25'], ['2026-11-26T16:00:00Z', '2026-11-26'],
    ['2026-12-31T16:00:00Z', '2026-12-31'], ['2024-02-29T16:00:00Z', '2024-02-29'],
    ['2026-02-28T16:00:00Z', '2026-02-28'],
  ]) assert.equal(yesterdayDiagnosisDate(new Date(now!)), expected)
})

test('quick adjustments match only the selected channel diagnosis date, not the other channel or statistics date', () => {
  const value = product('1', date, '2026-11-24')
  assert.equal(matchesYesterdayAdjustment(value, 'crowd', adjustment, date), true)
  assert.equal(matchesYesterdayAdjustment(value, 'keyword', adjustment, date), false)
  assert.equal(matchesYesterdayAdjustment(product('2', null, date), 'crowd', adjustment, date), false)
  assert.equal(matchesYesterdayAdjustment(product('3', '2026-11-27', date), 'crowd', adjustment, date), false)
  assert.equal(matchesYesterdayAdjustment({ ...value, crowdAdjustment: null }, 'crowd', adjustment, date), false)
  assert.equal(matchesYesterdayAdjustment(value, 'crowd', '💚增加预算', date), false)
})

test('quick counts, gallery selection and detail filter scope share the same yesterday restriction', () => {
  const rows = [product('1', date, '2026-11-25'), product('2', '2026-11-25', date), product('3', null, null)]
  const state = createTaobaoGalleryState()
  state.view = 'promotion'; state.galleryMetricTab = 'crowd'
  assert.equal(filterTaobaoGalleryProducts(rows, state, date).length, 3)
  state.adAdjustments = [adjustment]
  const count = rows.filter(row => matchesYesterdayAdjustment(row, 'crowd', adjustment, date)).length
  assert.equal(count, 1)
  assert.deepEqual(filterTaobaoGalleryProducts(rows, state, date).map(row => row.id), ['1'])
  assert.deepEqual(taobaoDimensionScope(rows, state, date).map(row => row.id), ['1'])
  state.galleryMetricTab = 'keyword'
  assert.deepEqual(filterTaobaoGalleryProducts(rows, state, date).map(row => row.id), ['2'])
  assert.deepEqual(taobaoDimensionScope(rows, state, date).map(row => row.id), ['2'])
  assert.equal(filterTaobaoGalleryProducts(rows, state, '2026-11-27').length, 0)
  state.diagnosisStatuses = ['优化']
  assert.equal(matchesTaobaoDimensions(rows[2]!, state), true, 'the separate dimension popup keeps its existing historical filter behavior')
})
