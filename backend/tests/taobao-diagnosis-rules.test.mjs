import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bagOf, canPromote, evaluateDiagnosis, diagnoseOnImport, groupAction, diagnosisActions as A } from '../dist/taobao-diagnosis-rules.js'

const input = (changes = {}) => ({ channel: 'crowd', asOf: '2026-11-27', plans: ['冬季人群动销'],
  category: '毛衣', season: '冬季', arrivalDate: '2026-11-01', sales: 8000, visitors: 1000,
  spend: 100, directRevenue: 800, directCarts: 10, carts: 20, new7Sales: 2000, ...changes })

test('bag names obey 5 > 3 > 4 > 2 > 1 and seasonal table precedes seasonal fallback', () => {
  assert.equal(bagOf(['新品测款', '新品放量', '常规动销', '新品主推', '品类主推']), 5)
  assert.equal(bagOf(['新品测款', '新品放量', '常规动销', '新品主推']), 3)
  assert.equal(bagOf(['新品测款', '新品放量', '常规动销']), 4)
  assert.equal(bagOf(['新品测款', '新品放量']), 2)
  assert.equal(bagOf([]), null)
  assert.equal(canPromote('半身裙', '冬季', '2026-11-27'), false)
  assert.equal(canPromote('未维护类目', '冬季', '2026-01-01'), true)
  assert.equal(canPromote('未维护类目', '冬季', '2026-03-01'), false)
  assert.equal(canPromote('未维护类目', '四季', '2026-07-01'), true)
  assert.equal(canPromote(null, null, '2026-11-27'), null)
})

test('bag4 uses direct revenue independently of displayed promotion total ROI, with unresolved endpoints empty', () => {
  const cases = [[0, A.stop], [.99, A.stop], [1, A.decrease], [2.99, A.decrease], [3, null], [3.01, A.maintain], [6.99, A.maintain], [7, A.increase]]
  for (const [roi, action] of cases) assert.equal(evaluateDiagnosis(input({ directRevenue: roi * 100 })).action, action)
  for (const [roi, action] of [[4.99, A.stop], [5, A.decrease], [7.99, A.decrease], [8, null], [8.01, A.maintain], [15, A.increase]]) {
    assert.equal(evaluateDiagnosis(input({ channel: 'keyword', directRevenue: roi * 100 })).action, action)
  }
  assert.equal(evaluateDiagnosis(input({ sales: 10000 })).targetBag, null)
  assert.equal(evaluateDiagnosis(input({ sales: 10000.01 })).targetBag, 5)
  assert.equal(evaluateDiagnosis(input({ category: '半身裙', directRevenue: 100000 })).action, A.stop)
  assert.equal(evaluateDiagnosis(input({ category: null, season: null })).status, 'missing-data')
  assert.equal(evaluateDiagnosis(input({ spend: 0 })).action, null)
  assert.equal(evaluateDiagnosis(input({ directRevenue: null })).action, null)
})

test('bag4 diagnoses on entry, retains prior result until seven data days, and resets immediately on a bag change', () => {
  const first = diagnoseOnImport(input())
  assert.equal(first.enteredOn, '2026-11-27')
  assert.equal(first.diagnosedOn, '2026-11-27')
  assert.equal(first.nextDueOn, '2026-12-04')
  const day6 = diagnoseOnImport(input({ asOf: '2026-12-03', directRevenue: 0 }), first)
  assert.equal(day6.decision.action, A.increase)
  assert.equal(day6.diagnosedOn, first.diagnosedOn)
  const day7 = diagnoseOnImport(input({ asOf: '2026-12-04', directRevenue: 0 }), day6)
  assert.equal(day7.decision.action, A.stop)
  assert.equal(day7.nextDueOn, '2026-12-11')
  assert.equal(day7.enteredOn, '2026-11-27')
  const newBag = diagnoseOnImport(input({ asOf: '2026-12-05', plans: ['品类主推'], sales: 100 }), day7)
  assert.equal(newBag.actualBag, 5)
  assert.equal(newBag.enteredOn, '2026-12-05')
  assert.equal(newBag.diagnosedOn, '2026-12-05')
  assert.equal(newBag.nextDueOn, '2026-12-08')
  assert.equal(newBag.decision.targetBag, 4)
  assert.equal(newBag.actualBag, 5, 'recommendations never change the actual bag')
})

test('bag5 diagnoses on entry then after three days; seasonal and strict redlines precede unresolved matrices', () => {
  const first = diagnoseOnImport(input({ plans: ['品类主推'], category: '半身裙' }))
  assert.equal(first.decision.action, A.decrease)
  assert.equal(first.decision.targetBag, 4)
  assert.equal(first.nextDueOn, '2026-11-30')
  assert.equal(diagnoseOnImport(input({ plans: ['品类主推'], asOf: '2026-11-29' }), first).diagnosedOn, '2026-11-27')
  assert.equal(diagnoseOnImport(input({ plans: ['品类主推'], asOf: '2026-11-30' }), first).diagnosedOn, '2026-11-30')
  for (const [channel, cost] of [['crowd', 1400], ['keyword', 700]]) {
    const base = input({ channel, plans: ['品类主推'], sales: 10000, spend: cost, directRevenue: cost * 2.5 })
    assert.equal(evaluateDiagnosis({ ...base, sales: 9999 }).targetBag, 4)
    assert.equal(evaluateDiagnosis({ ...base, spend: cost - .01 }).targetBag, 4)
    assert.equal(evaluateDiagnosis(base).status, 'pending-rule')
    assert.equal(evaluateDiagnosis(base).targetBag, null)
  }
})

test('pending formulas, ROI gaps and absent stage dates do not create budget labels or fake timers', () => {
  for (const plans of [['新品测款'], ['新品放量']]) {
    const state = diagnoseOnImport(input({ plans }))
    assert.equal(state.decision.status, 'missing-data')
    assert.equal(state.decision.action, null)
    assert.equal(state.nextDueOn, null)
  }
  assert.equal(evaluateDiagnosis(input({ plans: ['新品主推'] })).status, 'pending-rule')
  for (const changes of [{ directRevenue: 300 }, { channel: 'keyword', directRevenue: 1000 }, { sales: 30000 }, { growthRate: .5 }]) {
    const result = evaluateDiagnosis(input({ plans: ['新品主推'], growthRate: .2, ...changes }))
    assert.equal(result.status, 'pending-rule')
    assert.equal(result.action, null)
  }
  assert.equal(evaluateDiagnosis(input({ plans: ['新品主推'], growthRate: -.6, directRevenue: 50 })).action, A.stop)
  const preheat = evaluateDiagnosis(input({ plans: ['新品测款'], preheatStart: '2026-11-01', launchDate: '2026-12-01' }))
  assert.equal(preheat.status, 'missing-data')
  assert.match(preheat.reason, /预算/)
})

test('potential mining requires every prerequisite and keeps exact boundaries unresolved or excluded', () => {
  assert.equal(evaluateDiagnosis(input({ plans: [], sales: 16000 })).targetBag, 5)
  assert.equal(evaluateDiagnosis(input({ plans: [], sales: 15000 })).targetBag, 4)
  assert.equal(evaluateDiagnosis(input({ plans: [], sales: 3000 })).targetBag, null)
  assert.equal(evaluateDiagnosis(input({ plans: [], sales: 1000, visitors: 1000 })).targetBag, null)
  assert.equal(evaluateDiagnosis(input({ plans: [], category: '半身裙' })).targetBag, null)
  assert.equal(evaluateDiagnosis(input({ plans: ['无法识别'] })).status, 'pending-rule')
  assert.equal(evaluateDiagnosis(input({ plans: [], arrivalDate: '2025-11-27' })).status, 'pending-rule')
})

test('group-level thresholds follow original strict and inclusive operators', () => {
  assert.equal(groupAction(.801, 0, .199), A.stop)
  assert.equal(groupAction(.8, 0, .2), A.decrease)
  assert.equal(groupAction(.2, .3, .5), A.decrease)
  assert.equal(groupAction(.1, .1, .6), A.increase)
  assert.equal(groupAction(.1, .1, .599), A.maintain)
})
