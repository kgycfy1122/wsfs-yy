import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TaobaoGalleryProduct, TaobaoPromotionPlan } from '../src/api/taobao'
import { taobaoPromotionPlanPoints } from '../src/utils/taobao-promotion-plans'

const plan = (name: string, channel: TaobaoPromotionPlan['channel'], spend: number, revenue: number, carts: number): TaobaoPromotionPlan => ({
  name, channel, metrics: {
    yesterday: { spend, revenue, totalRevenue: revenue, carts, clicks: 1, impressions: 10 },
    d7: { spend: spend * 7, revenue, totalRevenue: revenue * 7, carts: carts * 7, clicks: 7, impressions: 70 },
    d15: { spend: spend * 15, revenue, totalRevenue: revenue * 15, carts: carts * 15, clicks: 15, impressions: 150 },
    d30: { spend: spend * 30, revenue, totalRevenue: revenue * 30, carts: carts * 30, clicks: 30, impressions: 300 },
    new7: { spend, revenue, totalRevenue: revenue, carts, clicks: 1, impressions: 10 },
    new30: { spend, revenue, totalRevenue: revenue, carts, clicks: 1, impressions: 10 },
  },
})
const products = [
  { id: '1', crowdPlan: '商品标签包含主推和动销', promotionPlans: [
    plan('原始主推', 'crowd', 20, 120, 4), plan('原始动销', 'crowd', 80, 80, 16),
    plan('原始主推', 'keyword', 5, 50, 1),
  ] },
  { id: '2', crowdPlan: null, promotionPlans: [plan('缺少商品标签的主推', 'crowd', 70, 700, 7)] },
] as unknown as TaobaoGalleryProduct[]

test('plan charts sum actual plans, exclude other plans of the same product and retain products without plan labels', () => {
  const points = taobaoPromotionPlanPoints(products, 'yesterday')
  assert.deepEqual(points.find(p => p.key === 'crowd|主推'), {
    key: 'crowd|主推', label: '人群主推', primary: 90, secondary: 820, carts: 11,
    roi: 820 / 90, addCost: 90 / 11,
  })
  assert.equal(points.find(p => p.key === 'crowd|动销')?.primary, 80)
  assert.equal(points.find(p => p.key === 'keyword|主推')?.primary, 5)
})

test('yesterday, recent 7 days and recent 15 days stay independent and selected groups use raw plans', () => {
  for (const [range, factor] of [['yesterday', 1], ['d7', 7], ['d15', 15]] as const) {
    const points = taobaoPromotionPlanPoints(products, range, 'crowd|主推')
    assert.equal(points.length, 1)
    assert.equal(points[0]!.primary, 90 * factor)
    assert.equal(points[0]!.secondary, 820 * factor)
    assert.equal(points[0]!.carts, 11 * factor)
  }
})

test('all seven plan groups stay separate and duplicate product IDs do not double count', () => {
  const values = [
    plan('主推', 'crowd', 1, 2, 1), plan('主推', 'keyword', 2, 4, 1),
    plan('动销', 'crowd', 3, 6, 1), plan('动销', 'keyword', 4, 8, 1),
    plan('测款', 'crowd', 5, 10, 1), plan('放量', 'crowd', 6, 12, 1), plan('放量', 'keyword', 7, 14, 1),
  ]
  const product = { id: '1', promotionPlans: values }
  assert.deepEqual(taobaoPromotionPlanPoints([product, product], 'yesterday').map(point => point.primary), [1, 2, 3, 4, 5, 6, 7])
})

test('missing plan data never falls back to product channel totals; valid zero revenue remains zero', () => {
  assert.deepEqual(taobaoPromotionPlanPoints([{ id: '1' }], 'yesterday'), [])
  const zero = plan('主推', 'crowd', 5, 0, 0)
  const points = taobaoPromotionPlanPoints([{ id: '1', promotionPlans: [zero] }], 'yesterday')
  assert.equal(points[0]!.secondary, 0)
  assert.equal(points[0]!.roi, 0)
  assert.equal(points[0]!.addCost, 0)
})
