import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evaluateDiagnosis, diagnoseOnImport, diagnosisActions as A } from '../dist/taobao-diagnosis-rules.js'

const main = (changes = {}) => ({ channel: 'crowd', asOf: '2026-12-10', plans: ['冬季人群新品主推'],
  category: '毛衣', season: '冬季', arrivalDate: '2026-12-01', planDataStart: '2026-12-07',
  sales: 15000, previousSales: 15000 / 1.05, growthRate: .05, visitors: 1000,
  spend: 100, directRevenue: 800, directCarts: 10, carts: 20, new7Sales: 2000, ...changes })
const matrix = [
  [A.stop, A.stop, A.stop, A.stop], [A.stop, A.decrease, A.decrease, A.price], [A.stop, A.decrease, A.price, A.price],
  [A.stop, A.stop, A.price, A.price], [A.stop, A.decrease, A.price, A.price], [A.stop, A.decrease, A.price, A.price],
  [A.stop, A.decrease, A.maintain, A.maintain], [A.stop, A.maintain, A.maintain, A.increase], [A.stop, A.maintain, A.maintain, A.increase],
  [A.price, A.maintain, A.increase, A.increase], [A.price, A.maintain, A.increase, A.increase], [A.price, A.increase, A.increase, A.increase],
  [A.price, A.maintain, A.increase, A.increase], [A.price, A.increase, A.increase, A.increase], [A.price, A.increase, A.increase, A.increase],
]

test('bag3 implements all 15 by 4 matrix cells independently for crowd and keyword channels', () => {
  for (const channel of ['crowd', 'keyword']) {
    const roiValues = channel === 'crowd' ? [.5, 1.5, 2.5, 3.5] : [5, 7, 9, 11]
    for (const [growthIndex, growthRate] of [-.6, -.2, 0, .2, .6].entries()) {
      for (const [salesIndex, sales] of [5000, 15000, 25000].entries()) {
        for (const [roiIndex, roi] of roiValues.entries()) {
          const result = evaluateDiagnosis(main({ channel, plans: ['本渠道新品主推'], growthRate, sales, directRevenue: roi * 100 }))
          const expected = matrix[growthIndex * 3 + salesIndex][roiIndex]
          assert.equal(result.status, 'completed')
          assert.equal(result.action, expected)
          assert.equal(result.targetBag, expected === A.stop ? 4 : expected === A.increase ? 5 : null)
          assert.equal(result.message, `近7天支付金额${sales}元，同比${growthRate * 100}%，直接ROI为${roi}，建议${expected}`)
        }
      }
    }
  }
})

test('bag3 preserves unresolved exact endpoints and classifies all explicitly defined threshold edges', () => {
  for (const [channel, values] of [['crowd', [[.99, A.stop], [1, A.decrease], [1.99, A.decrease], [2, A.price], [2.99, A.price], [3, null], [3.01, A.price]]],
    ['keyword', [[5.99, A.stop], [6, A.decrease], [7.99, A.decrease], [8, A.price], [9.99, A.price], [10, null], [10.01, A.price]]]]) {
    for (const [roi, action] of values) {
      const result = evaluateDiagnosis(main({ channel, growthRate: -.6, sales: 25000, directRevenue: roi * 100 }))
      assert.equal(result.action, action)
      if (action === null) assert.equal(result.status, 'pending-rule')
    }
  }
  for (const [sales, action] of [[9999, A.stop], [10000, A.decrease], [19999, A.decrease], [20000, A.price], [29999, A.price], [30000, null], [40000, null]]) {
    assert.equal(evaluateDiagnosis(main({ sales, growthRate: -.6, directRevenue: 250 })).action, action)
  }
  assert.equal(evaluateDiagnosis(main({ sales: 5000, growthRate: -.5, directRevenue: 250 })).action, A.price)
  assert.equal(evaluateDiagnosis(main({ growthRate: -.1, directRevenue: 250 })).action, A.maintain)
  assert.equal(evaluateDiagnosis(main({ growthRate: .1, directRevenue: 250 })).action, A.increase)
  const exactHalf = evaluateDiagnosis(main({ growthRate: .5 }))
  assert.equal(exactHalf.status, 'pending-rule')
  assert.equal(exactHalf.targetBag, null)
})

test('bag3 waits three days from plan data, repeats every three data days and clears advice outside 30 days', () => {
  for (const asOf of ['2026-12-07', '2026-12-08', '2026-12-09']) {
    assert.equal(evaluateDiagnosis(main({ asOf })).status, 'not-applicable')
  }
  const first = diagnoseOnImport(main())
  assert.equal(first.diagnosedOn, '2026-12-10')
  assert.equal(first.nextDueOn, '2026-12-13')
  assert.equal(first.decision.action, A.increase)
  for (const asOf of ['2026-12-11', '2026-12-12']) {
    const state = diagnoseOnImport(main({ asOf, directRevenue: 0 }), first)
    assert.equal(state.diagnosedOn, '2026-12-10')
    assert.equal(state.decision.action, A.increase)
  }
  const next = diagnoseOnImport(main({ asOf: '2026-12-13', directRevenue: 0 }), first)
  assert.equal(next.diagnosedOn, '2026-12-13')
  assert.equal(next.decision.action, A.stop)
  assert.equal(next.decision.targetBag, 4)
  assert.equal(next.actualBag, 3)
  const last = diagnoseOnImport(main({ asOf: '2026-12-29' }))
  assert.equal(last.nextDueOn, '2027-01-01')
  assert.equal(diagnoseOnImport(main({ asOf: '2026-12-30' }), last).decision.action, A.increase)
  assert.equal(diagnoseOnImport(main({ asOf: '2026-12-31' }), last).decision.status, 'not-applicable', 'an unexpired three-day timer cannot extend the main stage')
  assert.equal(evaluateDiagnosis(main({ arrivalDate: '2026-12-20', planDataStart: '2027-01-10', asOf: '2027-01-18' })).status, 'completed')
  assert.equal(evaluateDiagnosis(main({ arrivalDate: '2026-12-20', planDataStart: '2027-01-10', asOf: '2027-01-19' })).status, 'not-applicable')
})

test('bag3 uses its own changed plan start without changing same-bag entry or applying extra seasonal restrictions', () => {
  for (const channel of ['crowd', 'keyword']) {
    const first = diagnoseOnImport(main({ channel }))
    const changed = diagnoseOnImport(main({ channel, plans: ['另一新品主推'], planDataStart: '2026-12-11', asOf: '2026-12-11' }), first)
    assert.equal(changed.decision.action, null)
    assert.equal(changed.diagnosedOn, null)
    assert.equal(changed.enteredOn, first.enteredOn)
    assert.equal(changed.metrics.planDataStart, '2026-12-11')
  }
  assert.equal(evaluateDiagnosis(main({ category: '半身裙' })).status, 'completed')
  for (const changes of [{ arrivalDate: null }, { arrivalDate: '2026-02-30' }, { planDataStart: null }, { planDataStart: 'invalid' },
    { sales: null }, { spend: 0 }, { directRevenue: null }, { growthRate: null }, { growthRate: Infinity }]) {
    const state = diagnoseOnImport(main(changes))
    assert.equal(state.decision.status, 'missing-data')
    assert.equal(state.decision.action, null)
    assert.equal(state.decision.targetBag, null)
    assert.equal(state.nextDueOn, null)
  }
})
