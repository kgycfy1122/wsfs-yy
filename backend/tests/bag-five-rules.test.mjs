import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evaluateDiagnosis, diagnoseOnImport, diagnosisActions as A } from '../dist/taobao-diagnosis-rules.js'

const input = (changes = {}) => ({ channel: 'crowd', asOf: '2026-11-28', plans: ['品类主推A'],
  category: '毛衣', season: '冬季', arrivalDate: '2025-01-01', planDataStart: '2026-11-28',
  sales: 35000, previousSales: 35000 / 1.62, growthRate: .62, visitors: 1000,
  spend: 1400, directRevenue: 5740, directCarts: 50, carts: 560, totalCartCost: 2.5, new7Sales: 0, ...changes })

test('bag5 implements both complete trend by direct-ROI matrices without a 30-day launch limit', () => {
  const matrix = [[A.increase, A.increase, A.price, A.decrease],
    [A.increase, A.maintain, A.price, A.decrease], [A.maintain, A.price, A.decrease, A.decrease]]
  for (const channel of ['crowd', 'keyword']) {
    const tiers = channel === 'crowd' ? [3.5, 2.5, 1.5, .5] : [11, 9, 7, 5]
    for (const [trend, growthRate] of [.62, .05, -.6].entries()) for (const [tier, roi] of tiers.entries()) {
      const decision = evaluateDiagnosis(input({ channel, growthRate, directRevenue: roi * 1400, totalCartCost: 1 }))
      const action = matrix[trend][tier]
      assert.equal(decision.status, 'completed')
      assert.equal(decision.action, action)
      assert.equal(decision.targetBag, action === A.decrease ? 4 : null)
      assert.match(decision.message, new RegExp(`同比${growthRate * 100}%`))
      assert.match(decision.message, new RegExp(`直接ROI ${roi}`))
      assert.equal(decision.message.includes('降级至钱袋4:常规动销'), action === A.decrease)
    }
  }
  assert.equal(evaluateDiagnosis(input({ arrivalDate: null })).status, 'completed')
  assert.equal(evaluateDiagnosis(input()).message, '近7天支付金额35000元，同比62%，直接ROI 4.1，总加购成本2.5，建议💚增加预算')
})

test('bag5 prioritizes season and either redline independently, including missing matrix inputs', () => {
  const absent = { growthRate: null, directRevenue: null, totalCartCost: null }
  for (const channel of ['crowd', 'keyword']) {
    const limit = channel === 'crowd' ? 1400 : 700
    const seasonal = evaluateDiagnosis(input({ channel, category: '半身裙', sales: null, spend: null, ...absent }))
    assert.equal(seasonal.action, A.decrease)
    assert.equal(seasonal.targetBag, 4)
    assert.match(seasonal.reason, /超出品类可推月份/)
    const lowSales = evaluateDiagnosis(input({ channel, sales: 9999.99, spend: null, ...absent }))
    assert.equal(lowSales.action, A.decrease)
    assert.equal(lowSales.targetBag, 4)
    assert.match(lowSales.reason, /支付金额低于10000/)
    const lowSpend = evaluateDiagnosis(input({ channel, sales: null, spend: limit - .01, ...absent }))
    assert.equal(lowSpend.action, A.decrease)
    assert.equal(lowSpend.targetBag, 4)
    assert.match(lowSpend.reason, new RegExp(`日耗低于${limit / 7}`))
    assert.equal(evaluateDiagnosis(input({ channel, spend: 0 })).targetBag, 4)
    const exact = evaluateDiagnosis(input({ channel, spend: limit, sales: 10000, directRevenue: limit * (channel === 'crowd' ? 4.1 : 11), totalCartCost: 1 }))
    assert.equal(exact.action, A.increase)
    assert.equal(exact.targetBag, null, 'equal to either redline is not below it')
    assert.equal(evaluateDiagnosis(input({ channel, category: '未知', season: null })).status, 'missing-data')
    assert.equal(evaluateDiagnosis(input({ channel, category: '未知', season: '春季' })).targetBag, 4)
  }
})

test('bag5 classifies every ROI boundary in its own channel independently from bag3', () => {
  for (const [channel, cases] of [
    ['crowd', [[0, A.decrease], [.99, A.decrease], [1, A.price], [1.99, A.price], [2, A.maintain], [2.99, A.maintain], [3, A.increase], [3.01, A.increase]]],
    ['keyword', [[0, A.decrease], [5.99, A.decrease], [6, A.price], [7.99, A.price], [8, A.maintain], [9.99, A.maintain], [10, A.increase], [10.01, A.increase]]],
  ]) for (const [roi, expected] of cases) {
    const decision = evaluateDiagnosis(input({ channel, growthRate: .05, directRevenue: roi * 1400, totalCartCost: 1 }))
    assert.equal(decision.action, expected)
    assert.equal(decision.targetBag, expected === A.decrease ? 4 : null)
  }
  for (const [growthRate, expected] of [[-.5, A.price], [-.1, A.maintain], [.0999, A.maintain], [.1, A.increase], [.4999, A.increase], [.5001, A.increase]]) {
    assert.equal(evaluateDiagnosis(input({ growthRate, directRevenue: 3500, totalCartCost: 1 })).action, expected)
  }
})

test('bag5 only limits increase/maintain to price optimization above the channel cart-cost cap', () => {
  for (const channel of ['crowd', 'keyword']) {
    const cap = channel === 'crowd' ? 5 : 1.5
    const highRoi = channel === 'crowd' ? 4 : 11, middleRoi = channel === 'crowd' ? 2.5 : 9
    for (const [growthRate, roi, normal] of [[.62, highRoi, A.increase], [.05, middleRoi, A.maintain], [-.2, highRoi, A.maintain]]) {
      assert.equal(evaluateDiagnosis(input({ channel, growthRate, directRevenue: roi * 1400, totalCartCost: cap })).action, normal)
      const limited = evaluateDiagnosis(input({ channel, growthRate, directRevenue: roi * 1400, totalCartCost: cap + .0001 }))
      assert.equal(limited.action, A.price)
      assert.equal(limited.targetBag, null, 'cart-cost control is not a bag downgrade')
      assert.match(limited.reason, /总加购成本超出上限/)
      assert.equal(limited.message,
        `近7天支付金额35000元，同比${growthRate * 100}%，直接ROI ${roi}，总加购成本${Number((cap + .0001).toFixed(2))}，建议🤎优化价格`)
    }
    const price = evaluateDiagnosis(input({ channel, directRevenue: (channel === 'crowd' ? 1.5 : 7) * 1400, totalCartCost: cap + 100 }))
    assert.equal(price.action, A.price)
    assert.equal(price.targetBag, null)
    const matrixDown = evaluateDiagnosis(input({ channel, directRevenue: 0, totalCartCost: null }))
    assert.equal(matrixDown.action, A.decrease)
    assert.equal(matrixDown.targetBag, 4)
  }
})

test('explicit regeneration replaces an unexpired report without changing the actual bag or entry date', () => {
  const old = diagnoseOnImport(input())
  old.decision.message = '旧格式报告'
  assert.equal(diagnoseOnImport(input(), old).decision.message, '旧格式报告')
  const regenerated = diagnoseOnImport(input(), old, true)
  assert.equal(regenerated.decision.message,
    '近7天支付金额35000元，同比62%，直接ROI 4.1，总加购成本2.5，建议💚增加预算')
  assert.deepEqual({ ...regenerated, decision: { ...regenerated.decision, message: null } },
    { ...old, decision: { ...old.decision, message: null } })
})

test('bag5 treats its own high endpoints as excellent and keeps missing matrix values empty', () => {
  for (const channel of ['crowd', 'keyword']) {
    const roi = channel === 'crowd' ? 3 : 10
    const exact = evaluateDiagnosis(input({ channel, directRevenue: roi * 1400, totalCartCost: 1 }))
    assert.equal(exact.status, 'completed')
    assert.equal(exact.action, A.increase)
    assert.equal(evaluateDiagnosis(input({ channel, directRevenue: roi * 1400, growthRate: -.2, totalCartCost: 1 })).action, A.maintain)
    for (const changes of [{ sales: null, spend: null }, { directRevenue: null }, { growthRate: null }, { growthRate: Infinity },
      { totalCartCost: undefined }, { totalCartCost: null }, { totalCartCost: NaN }, { totalCartCost: -1 }]) {
      const decision = evaluateDiagnosis(input({ channel, directRevenue: (channel === 'crowd' ? 4.1 : 11) * 1400, ...changes }))
      assert.equal(decision.status, 'missing-data')
      assert.equal(decision.action, null)
      assert.equal(decision.targetBag, null)
    }
    const half = evaluateDiagnosis(input({ channel, growthRate: .5 }))
    assert.equal(half.status, 'pending-rule')
    assert.equal(half.targetBag, null)
  }
})

test('bag5 diagnoses on entry then every three statistics-date days while only recommending bag changes', () => {
  const first = diagnoseOnImport(input())
  assert.equal(first.diagnosedOn, '2026-11-28')
  assert.equal(first.nextDueOn, '2026-12-01')
  assert.equal(first.metrics.totalCartCost, 2.5)
  assert.equal(first.metrics.growthRate, .62)
  assert.equal(first.metrics.planDataStart, '2026-11-28')
  for (const asOf of ['2026-11-29', '2026-11-30']) {
    const retained = diagnoseOnImport(input({ asOf, sales: 0 }), first)
    assert.equal(retained.diagnosedOn, first.diagnosedOn)
    assert.equal(retained.decision.message, first.decision.message)
    assert.equal(retained.decision.action, A.increase)
  }
  const due = diagnoseOnImport(input({ asOf: '2026-12-01', sales: 0 }), first)
  assert.equal(due.diagnosedOn, '2026-12-01')
  assert.equal(due.nextDueOn, '2026-12-04')
  assert.equal(due.decision.action, A.decrease)
  assert.equal(due.decision.targetBag, 4)
  assert.equal(due.actualBag, 5)
  assert.equal(due.enteredOn, first.enteredOn)
})
