import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { database } from '../dist/db.js'
import { diagnoseOnImport, evaluateDiagnosis, diagnosisActions as A } from '../dist/taobao-diagnosis-rules.js'
import { addGroupDiagnoses } from '../dist/taobao-diagnosis-store.js'

after(() => database.end())
const date = '2026-11-27', plan = '冬季动销A'
const key = (id, channel) => JSON.stringify([id, channel])
const input = (changes = {}) => ({ channel: 'crowd', asOf: date, plans: [plan], category: '毛衣', season: '冬季',
  arrivalDate: '2025-12-01', sales: 2000, visitors: 100, spend: 100, directRevenue: 800,
  directCarts: 10, carts: 20, new7Sales: 0, ...changes })
const roiFor = (action, channel) => ({ [A.stop]: 0, [A.decrease]: channel === 'crowd' ? 2 : 6,
  [A.maintain]: channel === 'crowd' ? 4 : 10, [A.increase]: channel === 'crowd' ? 8 : 16 })[action]
function fixture(items, channel = 'crowd') {
  const states = new Map(), rows = []
  for (const [index, item] of items.entries()) {
    const id = String(index), spend = item.spend, roi = roiFor(item.action ?? A.maintain, channel)
    const state = diagnoseOnImport(input({ channel, spend, directRevenue: spend === null ? null : spend * roi,
      sales: item.sales ?? 2000, ...item.input }))
    states.set(key(id, channel), state)
    rows.push({ id, scene: channel === 'crowd' ? '人群推广' : '关键词推广', plan, spend, active: 1, ...item.row })
  }
  return { states, rows, state: (index = 0) => states.get(key(String(index), channel)) }
}

test('bag4 prioritizes seasonal exit and uses category months before season fallback', () => {
  for (const channel of ['crowd', 'keyword']) {
    const result = evaluateDiagnosis(input({ channel, category: '半身裙', season: '冬季', spend: null, directRevenue: null, sales: null }))
    assert.equal(result.action, A.stop)
    assert.equal(result.targetBag, null)
    assert.equal(result.message, '超出品类可推月份，建议🚫停止推广退出')
    const missing = evaluateDiagnosis(input({ channel, category: '未知', season: null }))
    assert.equal(missing.status, 'missing-data')
    const known = evaluateDiagnosis(input({ channel, category: '毛衣', season: '夏季' }))
    assert.equal(known.status, 'completed')
    assert.equal(evaluateDiagnosis(input({ channel, category: '未知', season: '春季' })).action, A.stop)
    assert.equal(evaluateDiagnosis(input({ channel, category: '未知', season: '四季' })).status, 'completed')
  }
})

test('bag4 groups exclude promoted products from counts and spend, but report to them without changing single-product fields', () => {
  for (const channel of ['crowd', 'keyword']) {
    const f = fixture([{ spend: 900, action: A.increase, sales: 20000 },
      ...Array.from({ length: 4 }, () => ({ spend: 15, action: A.increase })), { spend: 40, action: A.maintain }], channel)
    f.rows.push({ id: 'exited', scene: channel === 'crowd' ? '人群推广' : '关键词推广', plan, spend: 10000, active: 0 })
    addGroupDiagnoses(f.states, f.rows, date)
    assert.equal(f.state().decision.action, A.increase)
    assert.equal(f.state().decision.targetBag, 5)
    const group = f.state().groups[0]
    assert.equal(group.action, A.increase)
    assert.deepEqual(group.metrics, { productCount: 5, totalSpend: 100, stopCount: 0, decreaseCount: 0, increaseCount: 4,
      stopShare: 0, decreaseShare: 0, increaseShare: .6, maintainCount: 1, maintainShare: .4 })
    assert.match(f.state().decision.message, /单品共4个，占比群组消耗达到60%，建议群组计划💚增加预算/)
    assert.equal(f.state(5).decision.action, A.maintain, 'group increase must not replace the single-product maintain action')
    assert.equal(f.state(5).decision.targetBag, null)
    assert.equal(f.state(5).groups[0].action, A.increase)
    const before = JSON.stringify([...f.states])
    addGroupDiagnoses(f.states, f.rows, date, new Set())
    assert.equal(JSON.stringify([...f.states]), before, 'retained diagnoses cannot append group text again')
  }
})

test('bag4 applies strict stop and inclusive decrease/increase group thresholds by spend, not counts', () => {
  const cases = [
    [[{ spend: 80.01, action: A.stop }, { spend: 19.99 }], A.stop],
    [[{ spend: 80, action: A.stop }, { spend: 20 }], A.decrease],
    [[{ spend: 20, action: A.stop }, { spend: 30, action: A.decrease }, { spend: 50 }], A.decrease],
    [[{ spend: 49.99, action: A.decrease }, { spend: 50.01 }], A.maintain],
    [[{ spend: 60, action: A.increase }, { spend: 40 }], A.increase],
    [[{ spend: 59.99, action: A.increase }, { spend: 40.01 }], A.maintain],
  ]
  for (const channel of ['crowd', 'keyword']) for (const [items, action] of cases) {
    const f = fixture(items, channel)
    addGroupDiagnoses(f.states, f.rows, date)
    assert.equal(f.state().groups[0].action, action)
    assert.match(f.state().decision.message, new RegExp(`建议群组计划${action}`))
  }
})

test('bag4 separates identical plan names by scene, distinguishes case, and skips later diagnosis after seasonal exit', () => {
  const crowd = fixture([{ spend: 100, action: A.increase }])
  const keyword = fixture([{ spend: 100, action: A.stop }], 'keyword')
  const seasonal = fixture([{ spend: 100, input: { category: '半身裙' } }])
  const states = new Map([...crowd.states, ...keyword.states, [key('out', 'crowd'), seasonal.state()]])
  const rows = [...crowd.rows, ...keyword.rows, { ...seasonal.rows[0], id: 'out', plan: '过季动销' },
    { ...crowd.rows[0], id: 'other-case', plan: '冬季动销a' }]
  addGroupDiagnoses(states, rows, date)
  assert.equal(crowd.state().groups[0].action, A.increase)
  assert.equal(keyword.state().groups[0].action, A.stop)
  assert.equal(crowd.state().groups.length, 1)
  assert.deepEqual(seasonal.state().groups, [])
  assert.equal(seasonal.state().decision.message.includes('群组'), false)
})

test('bag4 records why a group cannot be calculated without losing a valid single-product diagnosis', () => {
  for (const item of [{ spend: 100, row: { spend_missing: 1 } }, { spend: null }, { spend: -1 }]) {
    const f = fixture([{ spend: 100, action: A.increase }, item])
    addGroupDiagnoses(f.states, f.rows, date)
    assert.equal(f.state().decision.action, A.increase)
    assert.equal(f.state().groups[0].action, null)
    assert.equal(f.state().decision.message, '近7日ROI 8，近7日支付金额为2000元，建议💚增加预算')
    assert.ok(f.state().groups[0].reason)
  }
  const promoted = fixture([{ spend: 100, action: A.increase, sales: 10000.01 }])
  addGroupDiagnoses(promoted.states, promoted.rows, date)
  assert.equal(promoted.state().groups[0].reason, '剔除升袋商品后无剩余组内商品')
  assert.equal(promoted.state().decision.targetBag, 5)
})

test('bag4 reports every group action using example counts and spend shares, without extra explanations', () => {
  for (const channel of ['crowd', 'keyword']) {
    const f = fixture([{ spend: 17.7, action: A.stop }, { spend: 27.33, action: A.decrease },
      { spend: 1.32, action: A.increase }, { spend: 30 }, { spend: 23.65 }], channel)
    addGroupDiagnoses(f.states, f.rows, date)
    assert.equal(f.state().decision.message,
      `近7日ROI 0，近7日支付金额为2000元，建议🚫停止推广\n群组近7日需要💛维持预算的单品共2个，占比群组消耗达到53.65%，建议群组计划💛维持预算`)
    assert.equal(f.state().groups[0].metrics.maintainCount, 2)
    const decreasing = fixture([{ spend: 20, action: A.stop }, { spend: 30, action: A.decrease }, { spend: 50 }], channel)
    addGroupDiagnoses(decreasing.states, decreasing.rows, date)
    assert.equal(decreasing.state().decision.message.split('\n')[1],
      '群组近7日需要停止推广或下调预算的单品共2个，占比群组消耗达到50%，建议群组计划❤️下调预算')
  }
})

test('bag4 uses independent channel advice and seven-day data-date cycles, without an initial seven-day wait', () => {
  const crowd = diagnoseOnImport(input({ directRevenue: 0, sales: 20000, planDataStart: '2026-11-20' }))
  const keywordInput = input({ channel: 'keyword', directRevenue: 1500, sales: 20000, planDataStart: '2026-11-22' })
  const keyword = diagnoseOnImport(keywordInput)
  assert.equal(crowd.decision.targetBag, null)
  assert.equal(keyword.decision.targetBag, 5)
  assert.equal(keyword.metrics.planDataStart, '2026-11-22')
  assert.equal(keyword.diagnosedOn, date)
  assert.equal(keyword.nextDueOn, '2026-12-04')
  const beforeDue = diagnoseOnImport({ ...keywordInput, asOf: '2026-12-03', directRevenue: 0 }, keyword)
  assert.equal(beforeDue.decision.action, A.increase)
  assert.equal(beforeDue.diagnosedOn, date)
  const due = diagnoseOnImport({ ...keywordInput, asOf: '2026-12-04', directRevenue: 0 }, beforeDue)
  assert.equal(due.decision.action, A.stop)
  assert.equal(due.nextDueOn, '2026-12-11')
  assert.equal(due.enteredOn, date)
})
