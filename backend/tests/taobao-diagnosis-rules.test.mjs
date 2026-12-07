import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bagOf, crowdBagLabel, crowdBagOneDates, preheatQualityOf, rankPreheatProducts, canPromote, evaluateDiagnosis, diagnoseOnImport, groupAction, diagnosisActions as A } from '../dist/taobao-diagnosis-rules.js'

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

test('bag4 uses direct revenue independently of displayed promotion total ROI, including confirmed endpoints', () => {
  const cases = [[0, A.stop], [.99, A.stop], [1, A.decrease], [2.99, A.decrease], [3, A.maintain], [3.01, A.maintain], [6.99, A.maintain], [7, A.increase]]
  for (const [roi, action] of cases) assert.equal(evaluateDiagnosis(input({ directRevenue: roi * 100 })).action, action)
  for (const [roi, action] of [[4.99, A.stop], [5, A.decrease], [7.99, A.decrease], [8, A.maintain], [8.01, A.maintain], [15, A.increase]]) {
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

test('bag5 diagnoses on entry then after three days; seasonal and strict redlines precede matrix inputs', () => {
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
    assert.equal(evaluateDiagnosis(base).status, 'missing-data')
    assert.equal(evaluateDiagnosis(base).targetBag, null)
  }
})

test('pending formulas, ROI gaps and absent stage dates do not create budget labels or fake timers', () => {
  for (const plans of [['新品放量'], ['新品测款']]) {
    const state = diagnoseOnImport(input({ plans, arrivalDate: null }))
    assert.equal(state.decision.status, 'missing-data')
    assert.equal(state.decision.action, null)
    assert.equal(state.nextDueOn, null)
  }
  assert.equal(evaluateDiagnosis(input({ plans: ['新品主推'] })).status, 'missing-data')
  for (const changes of [{ directRevenue: 300 }, { channel: 'keyword', directRevenue: 1000 }, { sales: 30000 }, { growthRate: .5 }]) {
    const result = evaluateDiagnosis(input({ plans: ['新品主推'], planDataStart: '2026-11-01', growthRate: .2, ...changes }))
    assert.equal(result.status, 'pending-rule')
    assert.equal(result.action, null)
  }
  assert.equal(evaluateDiagnosis(input({ plans: ['新品主推'], planDataStart: '2026-11-01', growthRate: -.6, directRevenue: 50 })).action, A.stop)
  const preheat = evaluateDiagnosis(input({ plans: ['新品测款'], arrivalDate: '2026-12-01' }))
  assert.equal(preheat.status, 'missing-data')
  assert.match(preheat.reason, /计划组/)
})

const bagOne = (changes = {}) => input({ plans: ['人群测款'], arrivalDate: '2026-12-04', asOf: '2026-11-30',
  consumptionDifference: 0, directCartCost: 5, preheatRank: 40, preheatQuality: '低质', ...changes })

test('crowd bag1 includes arrival day in preheat and diagnoses sales on arrival plus one through three', () => {
  assert.deepEqual(crowdBagOneDates('2026-12-04'), { preheatStart: '2026-11-27', firstDiagnosis: '2026-11-30', preheatEnd: '2026-12-04', launchDate: '2026-12-05', lastDiagnosis: '2026-12-07' })
  assert.equal(crowdBagOneDates('2026-02-30'), null)
  assert.equal(crowdBagOneDates(null), null)
  assert.equal(crowdBagOneDates('2028-03-03').preheatStart, '2028-02-25')
  assert.equal(crowdBagOneDates('2027-01-04').preheatStart, '2026-12-28')
  assert.equal(crowdBagOneDates('2026-12-31').launchDate, '2027-01-01')
  assert.equal(crowdBagOneDates('2028-02-28').lastDiagnosis, '2028-03-02')
  for (const asOf of ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-12-08']) {
    assert.equal(evaluateDiagnosis(bagOne({ asOf })).status, 'not-applicable')
  }
  for (const asOf of ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']) {
    assert.match(evaluateDiagnosis(bagOne({ asOf })).message, /预热总加购排名40低质款/)
  }
  for (const asOf of ['2026-12-05', '2026-12-06', '2026-12-07']) {
    const result = evaluateDiagnosis(bagOne({ asOf, sales: 3100, spend: 1000, new7Sales: null, preheatQuality: undefined }))
    assert.equal(result.message, '推广总花费1000元，成交期间销售ROI为3.1，建议🚫停止推广')
    assert.equal(result.targetBag, null)
  }
  assert.equal(evaluateDiagnosis(bagOne({ arrivalDate: null, launchDate: '2026-12-04', preheatStart: '2026-11-01' })).status, 'missing-data')
})

test('bag1 preheat implements all 25 efficiency/potential combinations and both official report templates', () => {
  for (const [ratio, quality] of [[.01, '优质'], [.05, '优质'], [.051, '潜力'], [.1, '潜力'], [.101, '常规'], [.3, '常规'], [.301, '一般'], [.7, '一般'], [.701, '低质'], [1, '低质']]) {
    assert.equal(preheatQualityOf(ratio), quality)
  }
  for (const ratio of [null, undefined, NaN, Infinity, -.01, 1.01]) assert.equal(preheatQualityOf(ratio), undefined)
  const cases = [[0, 12, '低效', [A.price, A.price, A.price, A.decrease, A.stop]],
    [-.04, 5, '慢速', [A.consume, A.consume, A.maintain, A.maintain, A.stop]],
    [0, 5, '中速', [A.consume, A.consume, A.maintain, A.decrease, A.stop]],
    [.04, 5, '快速', [A.increase, A.increase, A.maintain, A.decrease, A.stop]],
    [.04, 3, '高效', [A.increase, A.increase, A.maintain, A.decrease, A.stop]]]
  for (const [difference, cost, efficiency, actions] of cases) {
    for (const [index, quality] of ['优质', '潜力', '常规', '一般', '低质'].entries()) {
      const result = evaluateDiagnosis(bagOne({ consumptionDifference: difference, directCartCost: cost, preheatQuality: quality, spend: 60 }))
      assert.equal(result.status, 'completed')
      assert.equal(result.action, actions[index])
      assert.equal(result.targetBag, null, 'a recommendation cannot change the actual money bag')
      assert.equal(result.message, `近7天花费60元直购成本${cost.toFixed(1)}元${efficiency}，预热总加购排名40${quality}款，建议${actions[index]}`)
    }
  }
  const efficiency = (difference, cost) => evaluateDiagnosis(bagOne({ consumptionDifference: difference, directCartCost: cost })).message
  for (const difference of [-.04, 0, .04]) for (const cost of [7, 10, 10.01]) assert.match(efficiency(difference, cost), /低效/)
  assert.match(efficiency(-.04, 3), /慢速/)
  assert.match(efficiency(0, 3), /快速/)
  assert.match(efficiency(.04, 3), /高效/)
  assert.match(efficiency(0, 4), /中速/)
  assert.match(efficiency(-.03, 5), /中速/)
  assert.match(efficiency(.03, 5), /中速/)
  assert.equal(evaluateDiagnosis(bagOne({ consumptionDifference: undefined })).status, 'missing-data')
  const deferred = evaluateDiagnosis(bagOne({ consumptionDifference: undefined, consumptionPendingReason: '商品属于多个人群测款计划组，组间消耗判断合并规则待确认' }))
  assert.equal(deferred.status, 'pending-rule')
  assert.equal(deferred.action, null)
  assert.equal(deferred.targetBag, null)
  assert.equal(evaluateDiagnosis(bagOne({ preheatQuality: undefined })).status, 'pending-rule')
  assert.equal(evaluateDiagnosis(bagOne({ preheatRank: null })).status, 'missing-data')
  assert.equal(evaluateDiagnosis(bagOne({ directCartCost: null })).status, 'missing-data')
})

test('bag1 sales ROI endpoints, daily data-date schedule and separate bag recommendations', () => {
  for (const [roi, action, target] of [[0, A.stop, null], [3.99, A.stop, 4], [4, A.decrease, 4], [4.99, A.decrease, 3], [5, A.maintain, 3], [5.99, A.maintain, 3], [6, A.increase, 3]]) {
    const result = evaluateDiagnosis(bagOne({ asOf: '2026-12-05', sales: roi * 100, spend: 100, directRevenue: 999999, new7Sales: 999999 }))
    assert.equal(result.action, action)
    assert.equal(result.targetBag, target)
  }
  for (const changes of [{ spend: 0 }, { spend: null }, { sales: null }]) {
    assert.equal(evaluateDiagnosis(bagOne({ asOf: '2026-12-05', ...changes })).status, 'missing-data')
  }
  const first = diagnoseOnImport(bagOne())
  assert.equal(first.diagnosedOn, '2026-11-30')
  assert.equal(first.nextDueOn, '2026-12-01')
  assert.equal(diagnoseOnImport(bagOne({ asOf: '2026-12-01' }), first).diagnosedOn, '2026-12-01')
  assert.equal(crowdBagLabel(bagOf(['测款', '新品放量', '动销', '新品主推'])), '钱袋3:新品主推')
  assert.equal(crowdBagLabel(null), null)
  const bagTwo = evaluateDiagnosis(bagOne({ plans: ['新品放量'], planDataStart: '2026-11-27', preheatStart: '2026-11-27', launchDate: '2026-12-04', spend: 70, directCarts: 10 }))
  assert.equal(bagTwo.status, 'completed')
  assert.equal(bagTwo.message, '近7天花费70元直购成本5.0元中速，预热总加购排名40低质款，建议🚫停止推广')
})

test('bag1 preheat recommends bag2 only for increased budgets and more than 100 operations carts', () => {
  const profitable = bagOne({ consumptionDifference: .1, directCartCost: 3, preheatRankRatio: .01 })
  for (const carts of [undefined, null, 0, 99, 100, NaN, Infinity]) {
    const decision = evaluateDiagnosis({ ...profitable, preheatCarts: carts, carts: 99999, directCarts: 99999 })
    assert.equal(decision.action, A.increase)
    assert.equal(decision.targetBag, null)
  }
  const state = diagnoseOnImport({ ...profitable, preheatCarts: 101 })
  assert.equal(state.decision.targetBag, 2)
  assert.equal(state.actualBag, 1)
  assert.equal(crowdBagLabel(state.decision.targetBag), '钱袋2:新品放量')
  for (const changes of [{ preheatRankRatio: .2 }, { directCartCost: 12 }, { consumptionDifference: -.1 }]) {
    const decision = evaluateDiagnosis({ ...profitable, preheatCarts: 1000, ...changes })
    assert.notEqual(decision.action, A.increase)
    assert.equal(decision.targetBag, null)
  }
})

test('bag1 sale-stage bag recommendations use strict thresholds and prefer bag3 when both match', () => {
  for (const [new7Sales, roi, target] of [[3000, 4, null], [3000.01, 3, null], [3000.01, 3.01, 4],
    [10000, 5, 4], [10000.01, 4, 4], [10000.01, 4.01, 3], [null, 6, null], [NaN, 6, null]]) {
    const state = diagnoseOnImport(bagOne({ asOf: '2026-12-06', sales: roi * 100, spend: 100, new7Sales }))
    assert.equal(state.decision.targetBag, target)
    assert.equal(state.actualBag, 1, 'bag recommendations must never change the actual money bag')
  }
  for (const asOf of ['2026-11-29', '2026-12-08']) {
    assert.equal(evaluateDiagnosis(bagOne({ asOf, new7Sales: 20000, sales: 10000, preheatCarts: 1000 })).targetBag, null)
  }
})

test('crowd bag2 shares bag1 diagnostics and only recommends a new bag in the sale stage', () => {
  for (const difference of [-.04, 0, .04]) for (const directCartCost of [3, 5, 7, 12]) {
    for (const preheatQuality of ['优质', '潜力', '常规', '一般', '低质']) {
      const base = bagOne({ consumptionDifference: difference, directCartCost, preheatQuality, preheatCarts: 1000 })
      const first = evaluateDiagnosis(base)
      const second = evaluateDiagnosis({ ...base, planDataStart: '2026-11-01', plans: ['人群新品放量'] })
      assert.equal(second.action, first.action)
      assert.equal(second.message, first.message)
      assert.equal(second.targetBag, null)
    }
  }
  for (const [sales, spend, new7Sales, target] of [[3500, 1000, 3500, 4], [4500, 1000, 12000, 3],
    [4000, 1000, 12000, 4], [3000, 1000, 12000, null], [6000, 1000, 3000, null]]) {
    const base = bagOne({ asOf: '2026-12-06', sales, spend, new7Sales })
    const second = diagnoseOnImport({ ...base, planDataStart: '2026-11-01', plans: ['人群新品放量'] })
    assert.equal(second.decision.message, evaluateDiagnosis(base).message)
    assert.equal(second.decision.targetBag, target)
    assert.equal(second.actualBag, 2)
    assert.equal(second.nextDueOn, '2026-12-07')
  }
  assert.equal(evaluateDiagnosis(bagOne({ plans: ['人群新品放量'], asOf: '2026-12-08' })).status, 'not-applicable')
})

const keywordTwo = (changes = {}) => input({ channel: 'keyword', plans: ['冬季关键词新品放量'],
  arrivalDate: '2026-12-04', asOf: '2026-12-08', keywordDataStart: '2026-12-05',
  spend: 1000, directRevenue: 8000, new7Sales: 5000, ...changes })

test('keyword bag2 waits three calendar days after its own first data and stays within sale days one to seven', () => {
  for (const asOf of ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-12']) {
    const state = diagnoseOnImport(keywordTwo({ asOf }))
    assert.equal(state.decision.status, 'not-applicable')
    assert.equal(state.decision.action, null)
    assert.equal(state.decision.targetBag, null)
    assert.equal(state.nextDueOn, null)
  }
  for (const asOf of ['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']) {
    const state = diagnoseOnImport(keywordTwo({ asOf }))
    assert.equal(state.decision.status, 'completed')
    assert.equal(state.nextDueOn, new Date(Date.parse(asOf + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10))
    assert.equal(state.metrics.keywordDataStart, '2026-12-05')
  }
  assert.equal(evaluateDiagnosis(keywordTwo({ asOf: '2026-12-05', keywordDataStart: '2026-11-27' })).status, 'completed')
  assert.equal(evaluateDiagnosis(keywordTwo({ arrivalDate: '2026-12-31', keywordDataStart: '2026-12-30', asOf: '2027-01-02' })).status, 'completed')
  for (const keywordDataStart of [undefined, null, 'invalid', '2026-02-30']) {
    assert.equal(evaluateDiagnosis(keywordTwo({ keywordDataStart })).status, 'missing-data')
  }
})

test('keyword bag2 uses direct ROI with explicit budget endpoints and its dedicated report template', () => {
  for (const [roi, action] of [[0, A.stop], [5.99, A.stop], [6, A.decrease], [7.99, A.decrease],
    [8, A.maintain], [9.99, A.maintain], [10.01, A.increase]]) {
    const result = evaluateDiagnosis(keywordTwo({ directRevenue: roi * 1000, sales: 999999 }))
    assert.equal(result.status, 'completed')
    assert.equal(result.action, action)
    assert.equal(result.message, `关键词推广总花费1000元，成交阶段直接ROI为${roi}，建议${action}`)
  }
  const exact = evaluateDiagnosis(keywordTwo({ directRevenue: 10000 }))
  assert.equal(exact.status, 'pending-rule')
  assert.equal(exact.action, null)
  assert.equal(exact.targetBag, 4, 'the independently defined money-bag condition remains valid at ROI 10')
  for (const changes of [{ spend: null }, { spend: 0 }, { directRevenue: null }]) {
    const result = evaluateDiagnosis(keywordTwo(changes))
    assert.equal(result.status, 'missing-data')
    assert.equal(result.targetBag, null)
  }
  assert.equal(evaluateDiagnosis(keywordTwo({ new7Sales: null })).action, A.maintain)
  assert.equal(evaluateDiagnosis(keywordTwo({ new7Sales: null })).targetBag, null)
})

test('keyword bag2 recommendations use strict sales and ROI thresholds and never change the actual bag', () => {
  for (const [new7Sales, roi, target] of [[3000, 8, null], [3000.01, 6, null], [3000.01, 6.01, 4],
    [10000, 11, 4], [10000.01, 10, 4], [10000.01, 10.01, 3]]) {
    const state = diagnoseOnImport(keywordTwo({ new7Sales, directRevenue: roi * 1000 }))
    assert.equal(state.decision.targetBag, target)
    assert.equal(state.actualBag, 2)
  }
})

test('a new keyword bag2 plan starts its own waiting period without resetting same-bag entry', () => {
  const previous = diagnoseOnImport(keywordTwo())
  const changed = diagnoseOnImport(keywordTwo({ plans: ['另一关键词新品放量'], keywordDataStart: '2026-12-08' }), previous)
  assert.equal(changed.decision.status, 'not-applicable')
  assert.equal(changed.decision.action, null)
  assert.equal(changed.decision.targetBag, null)
  assert.equal(changed.enteredOn, previous.enteredOn)
  assert.equal(changed.diagnosedOn, null)
  assert.equal(changed.metrics.keywordDataStart, '2026-12-08')
})

test('keyword bag1 has no diagnosis, budget adjustment or bag adjustment in either stage', () => {
  for (const asOf of ['2026-11-30', '2026-12-04', '2026-12-05', '2026-12-07']) {
    const state = diagnoseOnImport(bagOne({ channel: 'keyword', asOf, new7Sales: 99999,
      sales: 99999, preheatCarts: 99999, consumptionDifference: .1, directCartCost: 3, preheatRankRatio: .01 }))
    assert.equal(state.decision.status, 'not-applicable')
    assert.equal(state.decision.message, null)
    assert.equal(state.decision.action, null)
    assert.equal(state.decision.targetBag, null)
    assert.equal(state.diagnosedOn, null)
  }
})

test('preheat ranks use the same arrival date, competition ties and actual cohort sizes without inventing missing carts', () => {
  const products = Array.from({ length: 20 }, (_, index) => ({ id: String(index), arrivalDate: '2026-12-04', carts: 100 - index }))
  products[1].carts = 100
  const ranked = rankPreheatProducts([...products, { id: 'other', arrivalDate: '2026-12-05', carts: 999 }])
  assert.deepEqual(ranked.get('0'), { rank: 1, ratio: .05 })
  assert.deepEqual(ranked.get('1'), { rank: 1, ratio: .05 })
  assert.deepEqual(ranked.get('2'), { rank: 3, ratio: .15 })
  assert.deepEqual(ranked.get('19'), { rank: 20, ratio: 1 })
  assert.deepEqual(ranked.get('other'), { rank: 1, ratio: 1 })
  const incomplete = rankPreheatProducts([...products, { id: 'missing', arrivalDate: '2026-12-04', carts: null }])
  assert.deepEqual(incomplete.get('0'), { rank: null, ratio: null })
  assert.deepEqual(incomplete.get('missing'), { rank: null, ratio: null })
})

test('potential mining requires both channels outside bags and includes the confirmed 365-day boundary', () => {
  assert.equal(evaluateDiagnosis(input({ plans: [], sales: 16000 })).targetBag, 5)
  assert.equal(evaluateDiagnosis(input({ plans: [], sales: 15000 })).targetBag, 4)
  assert.equal(evaluateDiagnosis(input({ plans: [], sales: 3000 })).targetBag, null)
  assert.equal(evaluateDiagnosis(input({ plans: [], sales: 1000, visitors: 1000 })).targetBag, null)
  assert.equal(evaluateDiagnosis(input({ plans: [], category: '半身裙' })).targetBag, null)
  assert.equal(evaluateDiagnosis(input({ plans: ['无法识别'] })).targetBag, 4)
  assert.equal(evaluateDiagnosis(input({ plans: [], arrivalDate: '2025-11-27' })).targetBag, 4)
  assert.equal(evaluateDiagnosis(input({ plans: [], otherActualBag: 4, sales: 16000 })).targetBag, null)
})

test('group-level thresholds follow original strict and inclusive operators', () => {
  assert.equal(groupAction(.801, 0, .199), A.stop)
  assert.equal(groupAction(.8, 0, .2), A.decrease)
  assert.equal(groupAction(.2, .3, .5), A.decrease)
  assert.equal(groupAction(.1, .1, .6), A.increase)
  assert.equal(groupAction(.1, .1, .599), A.maintain)
})
