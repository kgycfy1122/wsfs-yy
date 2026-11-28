import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shiftDate } from '../dist/taobao-data.js'
import { diagnoseOnImport, evaluateDiagnosis } from '../dist/taobao-diagnosis-rules.js'

const asOf = '2026-11-28'
const input = (changes = {}) => ({ channel: 'crowd', asOf, plans: [], otherActualBag: null,
  category: '毛衣', season: '冬季', arrivalDate: shiftDate(asOf, -85), sales: 16000, visitors: 5000,
  spend: null, directRevenue: null, directCarts: null, carts: null, new7Sales: null, ...changes })

test('potential mining produces its own report and audit metrics for both empty channels without promotion data', () => {
  for (const channel of ['crowd', 'keyword']) {
    const state = diagnoseOnImport(input({ channel }))
    assert.equal(state.actualBag, null)
    assert.equal(state.decision.action, null)
    assert.equal(state.decision.targetBag, 5)
    assert.equal(state.decision.message, '近7天支付金额16000元，UV价值3.2，上新85天，季节可推，建议入钱袋5')
    assert.equal(state.metrics.uvValue, 3.2)
    assert.equal(state.metrics.listingAgeDays, 85)
    assert.equal(state.metrics.seasonallyPromotable, true)
    assert.equal(state.metrics.otherActualBag, null)
    assert.equal(state.diagnosedOn, asOf)
    assert.equal(state.nextDueOn, null)
    assert.deepEqual(state.groups, [])
  }
})

test('potential mining excludes either occupied channel but permits plans which belong to no bag', () => {
  for (const channel of ['crowd', 'keyword']) {
    for (const otherActualBag of [1, 2, 3, 4, 5]) {
      const state = diagnoseOnImport(input({ channel, otherActualBag }))
      assert.equal(state.decision.status, 'not-applicable')
      assert.equal(state.decision.action, null)
      assert.equal(state.decision.targetBag, null)
      assert.equal(state.decision.message, null)
      assert.equal(state.nextDueOn, null)
    }
    const plans = ['常规运营计划，无钱袋关键词']
    const noBag = diagnoseOnImport(input({ channel, plans }))
    assert.equal(noBag.actualBag, null)
    assert.equal(noBag.decision.targetBag, 5)
    assert.deepEqual(noBag.plans, plans)
    for (const plan of ['新品测款', '新品放量', '新品主推', '常规动销', '品类主推']) {
      assert.equal(evaluateDiagnosis(input({ channel, plans: [plan] })).message?.includes('季节可推，建议入钱袋') ?? false, false)
    }
  }
})

test('potential mining uses strict payment and UV thresholds without rounding eligibility', () => {
  for (const channel of ['crowd', 'keyword']) {
    for (const [sales, targetBag] of [[0, null], [3000, null], [3000.01, 4], [15000, 4], [15000.01, 5], [16000, 5]]) {
      const result = evaluateDiagnosis(input({ channel, sales, visitors: 1000 }))
      assert.equal(result.targetBag, targetBag)
      assert.equal(result.action, null)
      if (targetBag === null) assert.equal(result.message, null)
    }
    for (const visitors of [16000, 20000]) assert.equal(evaluateDiagnosis(input({ channel, visitors })).targetBag, null)
    const justAbove = evaluateDiagnosis(input({ channel, sales: 16000.01, visitors: 16000 }))
    assert.equal(justAbove.targetBag, 5)
    assert.equal(justAbove.message.includes('UV价值1，'), false, 'report must not round an eligible UV value down to the failing boundary')
  }
})

test('potential mining includes age zero through 365 days and respects leap days and calendar dates', () => {
  for (const [age, targetBag] of [[-1, null], [0, 5], [30, 5], [85, 5], [364, 5], [365, 5], [366, null]]) {
    const state = diagnoseOnImport(input({ arrivalDate: shiftDate(asOf, -age) }))
    assert.equal(state.decision.targetBag, targetBag)
    assert.equal(state.metrics.listingAgeDays, age)
    if (targetBag !== null) assert.match(state.decision.message, new RegExp(`上新${age}天`))
  }
  assert.match(evaluateDiagnosis(input({ asOf: '2028-03-01', arrivalDate: '2028-02-29', category: '休闲裤' })).message, /上新1天/)
  assert.match(evaluateDiagnosis(input({ asOf: '2027-01-01', arrivalDate: '2026-12-31' })).message, /上新1天/)
  for (const arrivalDate of [null, '2026-02-30', 'invalid']) {
    const state = diagnoseOnImport(input({ arrivalDate }))
    assert.equal(state.decision.status, 'missing-data')
    assert.equal(state.metrics.listingAgeDays, null)
    assert.equal(state.decision.targetBag, null)
  }
})

test('potential mining prioritizes maintained category months and only falls back for unknown categories', () => {
  assert.equal(evaluateDiagnosis(input({ category: '毛衣', season: '夏季' })).targetBag, 5)
  assert.equal(evaluateDiagnosis(input({ category: '半身裙', season: '冬季' })).targetBag, null)
  assert.equal(evaluateDiagnosis(input({ category: '未知', season: '冬季' })).targetBag, 5)
  assert.equal(evaluateDiagnosis(input({ category: '未知', season: '春季' })).targetBag, null)
  assert.equal(evaluateDiagnosis(input({ category: '未知', season: '四季' })).targetBag, 5)
  assert.equal(evaluateDiagnosis(input({ category: null, season: null })).status, 'missing-data')
})

test('potential mining does not turn missing sales or invalid visitors into fabricated UV values', () => {
  for (const changes of [{ sales: null }, { sales: NaN }, { sales: Infinity }, { visitors: null }, { visitors: 0 },
    { visitors: -1 }, { visitors: NaN }, { visitors: Infinity }]) {
    const state = diagnoseOnImport(input(changes))
    assert.equal(state.decision.status, 'missing-data')
    assert.equal(state.decision.targetBag, null)
    assert.equal(state.decision.action, null)
    assert.equal(state.diagnosedOn, null)
    assert.equal(state.nextDueOn, null)
    assert.equal(state.metrics.uvValue, null)
  }
})

test('potential mining re-evaluates on each effective import without recording a recommended bag as actual', () => {
  const first = diagnoseOnImport(input())
  const next = diagnoseOnImport(input({ asOf: '2026-11-29', sales: 15000 }), first)
  assert.equal(next.decision.targetBag, 4)
  assert.equal(next.actualBag, null)
  assert.equal(next.nextDueOn, null)
  assert.equal(next.diagnosedOn, '2026-11-29')
  const occupied = diagnoseOnImport(input({ asOf: '2026-11-30', otherActualBag: 1 }), next)
  assert.equal(occupied.decision.status, 'not-applicable')
  assert.equal(occupied.decision.targetBag, null)
  assert.equal(occupied.decision.message, null)
})
