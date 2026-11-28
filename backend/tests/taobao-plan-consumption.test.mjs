import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildPlanConsumptions, planConsumptionKey } from '../dist/taobao-plan-consumption.js'
import { crowdDirectCartCost, evaluateDiagnosis } from '../dist/taobao-diagnosis-rules.js'

const plan = '冬季人群测款'
const member = (id, spend, scene = '人群推广', name = plan) => ({ id, spend, scene, plan: name })
const get = (result, id, scene = '人群推广', name = plan) => result.get(planConsumptionKey(id, scene, name))

test('plan and scene together identify a group; five distinct products give a budget share of one fifth', () => {
  const result = buildPlanConsumptions([member('1', 170), member('2', 100), member('2', 100), member('3', 230), member('4', 100), member('5', 300),
    member('1', 99999, '关键词推广'), member('other', 88888, '人群推广', '另一人群测款')])
  for (const id of ['1', '2', '3', '4', '5']) {
    const value = get(result, id)
    assert.equal(value.productCount, 5)
    assert.equal(value.budgetShare, .2)
    assert.equal(value.groupSpend, 1000)
    assert.equal(value.reason, null)
  }
  assert.equal(get(result, '2').productSpend, 200, 'multiple dates/rows count once as a product, but all spend is added')
  assert.ok(Math.abs(get(result, '1').difference + .03) < 1e-12)
  assert.ok(Math.abs(get(result, '3').difference - .03) < 1e-12)
  assert.equal(get(result, '1', '关键词推广').productCount, 1)
  assert.equal(get(result, 'other', '人群推广', '另一人群测款').productCount, 1)
  assert.equal(get(result, 'other'), undefined)
})

test('zero spend remains a group member while absent or invalid spend never becomes a false diagnosis', () => {
  const valid = buildPlanConsumptions([member('1', 100), member('2', 0)])
  assert.equal(get(valid, '2').productCount, 2)
  assert.equal(get(valid, '2').budgetShare, .5)
  assert.equal(get(valid, '2').consumptionShare, 0)
  assert.equal(get(valid, '2').difference, -.5)
  for (const value of [null, NaN, Infinity, -1]) {
    const result = buildPlanConsumptions([member('1', 100), member('2', value)])
    assert.equal(get(result, '1').difference, null)
    assert.match(get(result, '1').reason, /缺失或无效/)
  }
  const emptySpend = get(buildPlanConsumptions([member('1', 0), member('2', 0)]), '1')
  assert.equal(emptySpend.difference, null)
  assert.match(emptySpend.reason, /大于0/)
})

test('direct-cart cost divides actual sums and rounds to one decimal before applying thresholds', () => {
  for (const [spend, carts, expected] of [[100, 3, 33.3], [12.15, 3, 4.1], [20.85, 3, 7], [0, 3, 0], [20, 4, 5], [46.95, 11, 4.3]]) {
    assert.equal(crowdDirectCartCost(spend, carts), expected)
  }
  for (const [spend, carts] of [[null, 3], [10, null], [10, 0], [10, -1], [-1, 1], [NaN, 3]]) {
    assert.equal(crowdDirectCartCost(spend, carts), null)
  }
  const input = { channel: 'crowd', asOf: '2026-11-30', arrivalDate: '2026-12-04', plans: ['人群测款'],
    sales: 0, visitors: 0, spend: 20.85, directRevenue: 0, directCarts: 3, carts: 3, new7Sales: 0,
    category: '毛衣', season: '冬季', consumptionDifference: 0, preheatRank: 1, preheatRankRatio: .05 }
  const result = evaluateDiagnosis(input)
  assert.equal(result.action, '🤎优化价格')
  assert.match(result.message, /直购成本7\.0元低效/)
  assert.match(evaluateDiagnosis({ ...input, spend: 3.96, directCarts: 1 }).message, /直购成本4\.0元中速/)
})
