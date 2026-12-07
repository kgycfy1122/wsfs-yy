import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultPromotionRules, validatePromotionRules, withPromotionRules, ruleValue, ruleParameters } from '../dist/promotion-rule-config.js'
import { evaluateDiagnosis, diagnoseOnImport, canPromote, groupAction, preheatQualityOf, diagnosisActions as A } from '../dist/taobao-diagnosis-rules.js'

const input = (changes = {}) => ({ channel:'crowd', asOf:'2026-11-27', plans:['常规动销A'], category:'毛衣', season:'冬季', arrivalDate:'2025-12-01', sales:2000, visitors:100, spend:100, directRevenue:800, directCarts:20, carts:30, new7Sales:0, ...changes })
test('central workbook defaults validate and every editable parameter has one authoritative value', () => {
  assert.deepEqual(validatePromotionRules(defaultPromotionRules), defaultPromotionRules)
  assert.equal(new Set(ruleParameters.map(p=>p.key)).size, ruleParameters.length)
  assert.equal(ruleParameters.length, Object.keys(defaultPromotionRules.values).length)
})
test('changing configured thresholds, months, schedules and matrices changes actual diagnoses', () => {
  const rules = structuredClone(defaultPromotionRules)
  assert.equal(evaluateDiagnosis(input()).action, A.increase)
  rules.values.crowdRegularRoi2 = 9
  rules.values.interval4 = 2
  rules.values.quality0 = 6
  rules.categoryMonths['半身裙'].push(11)
  withPromotionRules(validatePromotionRules(rules), () => {
    assert.equal(evaluateDiagnosis(input()).action, A.maintain)
    assert.equal(diagnoseOnImport(input()).nextDueOn, '2026-11-29')
    assert.equal(canPromote('半身裙', '冬季', '2026-11-27'), true)
    assert.equal(preheatQualityOf(.06), '优质')
  })
  const main = input({plans:['新品主推A'],arrivalDate:'2026-11-01',planDataStart:'2026-11-01',growthRate:0,directRevenue:150})
  rules.mainMatrix[6][1] = A.increase
  assert.equal(evaluateDiagnosis(main).action,A.decrease)
  assert.equal(withPromotionRules(rules,()=>evaluateDiagnosis(main)).action,A.increase)
  rules.values.groupStop = 90
  assert.equal(groupAction(.85,0,0), A.stop)
  assert.equal(withPromotionRules(rules,()=>groupAction(.85,0,0)), A.decrease)
  assert.equal(evaluateDiagnosis(input()).action, A.increase, 'configured contexts never change defaults or leak between jobs')
})
test('parallel asynchronous jobs keep independent rule snapshots', async () => {
  const first = structuredClone(defaultPromotionRules), second = structuredClone(defaultPromotionRules)
  first.values.crowdRegularRoi2 = 9
  const results = await Promise.all([first,second].map(r=>withPromotionRules(r,async()=>{await new Promise(resolve=>setImmediate(resolve));return evaluateDiagnosis(input()).action})))
  assert.deepEqual(results,[A.maintain,A.increase]);assert.equal(ruleValue('crowdRegularRoi2'),7)
})
test('crowd bag2 follows the workbook first-data waiting rule, including a changed configured wait', () => {
  const early = input({ plans:['人群新品放量'], arrivalDate:'2026-12-04', asOf:'2026-12-05', planDataStart:'2026-12-03' })
  assert.equal(evaluateDiagnosis(early).status,'not-applicable')
  assert.equal(evaluateDiagnosis({...early,asOf:'2026-12-06'}).status,'completed')
  const rules=structuredClone(defaultPromotionRules);rules.values.planWait=1
  assert.equal(withPromotionRules(rules,()=>evaluateDiagnosis(early)).status,'completed')
})
test('invalid values, unordered boundaries, unknown actions and arbitrary rule code are rejected', () => {
  for (const change of [r=>{r.values.cartLow=10},r=>{r.values.quality0=-1},r=>{r.values.interval4=1.5},r=>{r.values.mainSales0=null},r=>{r.categoryMonths['毛衣']=[0]},r=>{r.categoryMatrix[0][0]='eval(1)'},r=>{r.values.growth0=Infinity},r=>{r.values.planWait=1000},r=>{r.code='console.log(1)'},r=>{r.preheatMatrix[0].pop()}]) {
    const rules=structuredClone(defaultPromotionRules);change(rules);assert.throws(()=>validatePromotionRules(rules))
  }
})
