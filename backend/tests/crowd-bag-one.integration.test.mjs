import { readTestMigration } from './current-schema-helpers.mjs'
import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createPool } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { importOperations, operationsColumns } from '../dist/operations-import.js'
import { importDiagnosisTestInformation as importProductImages } from './summary-diagnosis-helpers.mjs'
import { importPromotion } from '../dist/promotion-import.js'
import { runPendingDiagnoses } from '../dist/taobao-diagnosis-store.js'
import { migrateSummaryDiagnosis, currentDiagnosis } from './summary-diagnosis-helpers.mjs'

after(async () => { await database.end() })

for (const bag of [1, 2]) test(`crowd bag${bag} uses equal group budgets, actual cost windows and matching sale-stage revenue and spend`, {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1',
}, async () => {
  const schema = 'operations_bag_one_test_' + randomUUID().replaceAll('-', '')
  assert.match(schema, /^operations_bag_one_test_[a-f0-9]{32}$/)
  const original = { query: database.query, execute: database.execute, getConnection: database.getConnection, name: config.database.name }
  let pool, created = false
  const operation = (date, amount, carts = null) => operationsColumns.map(column => ({ 商品ID: '1', 统计日期: date, 支付金额: amount, 商品加购件数: carts })[column] ?? null)
  const plan = bag === 1 ? '冬季人群测款' : '冬季人群新品放量'
  const bagLabel = bag === 1 ? '钱袋1:新品测款' : '钱袋2:新品放量'
  const promotion = (date, changes = {}) => [date, changes.scene ?? '人群推广', changes.plan ?? plan, changes.id ?? '1', changes.spend ?? '100', null, null, null, null, '30', changes.carts ?? '20', null, null, null, null, null, '99999', null, null, null, null, '99999']
  try {
    await database.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    created = true
    pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user,
      password: config.database.password, database: schema, charset: 'utf8mb4', connectionLimit: 3 })
    for (const file of ['013_create_product_main_images.sql', '014_create_promotion_table.sql', '015_add_product_main_images_updated_at.sql',
      '016_add_promotion_updated_at.sql', '017_create_operations_main_table.sql', '018_promotion_full_row_identity.sql',
      '021_promotion_upload_id.sql', '040_create_taobao_diagnosis_jobs.sql', '041_create_taobao_diagnosis_results.sql']) {
      await pool.query(await readTestMigration(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    }
    await pool.query('CREATE TABLE `诊断数据` (`商品ID` VARCHAR(128) NOT NULL PRIMARY KEY)')
    for (const file of ['029_sync_operations_product_ids.sql', '042_add_summary_promotion_fields.sql', '044_add_summary_cooperation_level.sql',
      '045_initialize_crowd_bags.sql', '046_crowd_bag_on_insert.sql', '047_crowd_bag_on_plan_change.sql']) {
      await pool.query(await readTestMigration(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    }
    await migrateSummaryDiagnosis(pool)
    database.query = pool.query.bind(pool); database.execute = pool.execute.bind(pool); database.getConnection = pool.getConnection.bind(pool)
    config.database.name = schema
    await importProductImages({ rows: ['1', 'image-only'].map(productId => ({ productId, arrivalDate: '2026-12-04', productCategory: '毛衣', taobaoCategory: '毛衣', price: '199', season: '冬季', image: null })), skippedRows: 0 })
    const latest = (id = '1') => currentDiagnosis(pool, id)
    await importPromotion({ rows: [promotion('2026-11-27')], skippedRows: 0 })
    await importPromotion({ rows: [promotion('2026-11-29', { id: '2', spend: '25' }), promotion('2026-11-30', { id: '2', spend: '75' }),
      ...['3', '4', '5'].map(id => promotion('2026-11-30', { id, spend: '200' })),
      promotion('2026-11-30', { id: '1', scene: '关键词推广', spend: '99999' }),
      promotion('2026-11-30', { id: 'other-plan', plan: '另一人群测款', spend: '88888' })], skippedRows: 0 })
    for (const [date, status] of [['2026-11-29', 'not-applicable'], ['2026-11-30', 'missing-data']]) {
      await importPromotion({ rows: [promotion(date)], skippedRows: 0 })
      await importOperations({ rows: [operation(date, '10000')], skippedRows: 0 })
      await runPendingDiagnoses()
      const state = await latest()
      assert.equal(state.actualBag, bag)
      assert.equal(state.decision.status, status)
      assert.equal(state.diagnosedOn, null)
      assert.equal(state.metrics.directCartCost, 5)
      if (status === 'missing-data') assert.match(state.decision.reason, /预热总加购/)
      const [rows] = await pool.query('SELECT * FROM `诊断数据`')
      assert.equal(rows[0]['人群钱袋'], bagLabel)
      assert.equal(rows[0]['人群诊断'], null)
    }
    await importOperations({ rows: [operation('2026-11-30', '10000', '40')], skippedRows: 0 })
    await runPendingDiagnoses()
    const preheat = await latest()
    assert.equal(preheat.decision.status, 'completed')
    assert.equal(preheat.decision.action, '🚫停止推广')
    assert.equal(preheat.diagnosedOn, '2026-11-30')
    assert.equal(preheat.decision.message, '近7天花费300元直购成本5.0元快速，预热总加购排名1低质款，建议🚫停止推广')
    const group = preheat.metrics.consumptionGroups[0]
    assert.equal(group.productCount, 5, 'promotion-only products are included and repeated daily records do not double-count members')
    assert.equal(group.budgetShare, .2)
    assert.equal(group.groupSpend, 1000, 'same-name keyword campaigns and different crowd plans are separate groups')
    assert.equal(group.productSpend, 300)
    assert.ok(Math.abs(group.difference - .1) < 1e-12)
    await importProductImages({ rows: [{ productId: 'cohort-peer', arrivalDate: '2026-12-04', productCategory: '毛衣', taobaoCategory: '毛衣', price: '199', season: '冬季', image: null }], skippedRows: 0 })
    await importOperations({ rows: [operationsColumns.map(column => ({ 商品ID: 'cohort-peer', 统计日期: '2026-11-30', 支付金额: '0', 商品加购件数: '80' })[column] ?? null)], skippedRows: 0 })
    await runPendingDiagnoses()
    await importPromotion({ rows: [promotion('2026-12-04')], skippedRows: 0 })
    await importOperations({ rows: [operation('2026-12-04', '2400', '60')], skippedRows: 0 })
    await runPendingDiagnoses()
    const arrivalDay = await latest()
    assert.equal(arrivalDay.diagnosedOn, '2026-12-04')
    assert.equal(arrivalDay.decision.message, '近7天花费300元直购成本5.0元快速，预热总加购排名1一般款，建议❤️下调预算', 'arrival-day carts must contribute to the final preheat ranking: 100 carts beat the cohort peer with 80')
    await importOperations({ rows: [operation('2026-12-05', '2399')], skippedRows: 0 })
    await runPendingDiagnoses()
    const withoutSaleSpend = await latest()
    assert.equal(withoutSaleSpend.decision.status, 'missing-data')
    assert.equal(withoutSaleSpend.metrics.spend, null, 'preheat spending cannot substitute for missing sale-stage spending')
    assert.equal(withoutSaleSpend.actualBag, bag, 'a missing current-day promotion row must not erase the saved plan or bag')
    await importPromotion({ rows: [promotion('2026-12-05', { spend: '400' })], skippedRows: 0 })
    await importOperations({ rows: [operation('2026-12-05', '2400')], skippedRows: 0 })
    await runPendingDiagnoses()
    const state = await latest()
    assert.equal(state.diagnosedOn, '2026-12-05')
    assert.equal(state.decision.action, '💚增加预算')
    assert.equal(state.decision.targetBag, 4)
    assert.equal(state.decision.message, '推广总花费400元，成交期间销售ROI为6，建议💚增加预算')
    assert.equal(state.metrics.sales, 2400, 'arrival-day and earlier preheat payments must not leak into the numerator')
    assert.equal(state.metrics.spend, 400, 'only first-sale-day spending is included; all preheat spending is excluded')
    const [saved] = await pool.query("SELECT * FROM `诊断数据` WHERE `商品ID`='1'")
    assert.equal(saved[0]['人群计划'], '1.' + plan)
    assert.equal(saved[0]['人群钱袋'], bagLabel)
    assert.equal(saved[0]['人群钱袋调整'], '钱袋4:常规动销')
    assert.equal(saved[0]['关键词诊断'], null)
    assert.equal(saved[0]['关键词调整'], null)
    assert.equal(saved[0]['关键词钱袋调整'], null)
    await importPromotion({ rows: [promotion('2026-12-06')], skippedRows: 0 })
    await importOperations({ rows: [operation('2026-12-06', '300')], skippedRows: 0 })
    await runPendingDiagnoses()
    assert.equal((await latest()).decision.message, '推广总花费500元，成交期间销售ROI为5.4，建议💛维持预算')
    await importPromotion({ rows: [promotion('2026-12-07')], skippedRows: 0 })
    await importOperations({ rows: [operation('2026-12-07', '300')], skippedRows: 0 })
    await runPendingDiagnoses()
    assert.equal((await latest()).decision.message, '推广总花费600元，成交期间销售ROI为5，建议💛维持预算')
    await importOperations({ rows: [operation('2026-12-08', '99999')], skippedRows: 0 })
    await runPendingDiagnoses()
    assert.equal((await latest()).decision.status, 'not-applicable')
    const costId = 'cost-window'
    await importProductImages({ rows: [{ productId: costId, arrivalDate: '2026-12-15', productCategory: '毛衣', taobaoCategory: '毛衣', price: '199', season: '冬季', image: null }], skippedRows: 0 })
    await importPromotion({ rows: [promotion('2026-12-07', { id: costId, spend: '900', carts: '1' }),
      ...['2026-12-09', '2026-12-10', '2026-12-11'].map(date => promotion(date, { id: costId, spend: '6.95', carts: '1' })),
      promotion('2026-12-11', { id: costId, scene: '关键词推广', spend: '99999', carts: '1' }),
      promotion('2026-12-11', { id: 'other-id', spend: '4000', carts: '1' })], skippedRows: 0 })
    const costOperation = operationsColumns.map(column => ({ 商品ID: costId, 统计日期: '2026-12-11', 支付金额: '0', 商品加购件数: '10' })[column] ?? null)
    await importOperations({ rows: [costOperation], skippedRows: 0 })
    await runPendingDiagnoses()
    const costResult = await latest(costId)
    assert.equal(costResult.metrics.directCartCost, 7, 'three actual days round to 7.0; preheat-external expense, other scenes and other IDs are excluded')
    assert.match(costResult.decision.message, /直购成本7\.0元低效/)
    const caseId = 'case-sensitive-group'
    await importProductImages({ rows: [{ productId: caseId, arrivalDate: '2026-12-15', productCategory: '毛衣', taobaoCategory: '毛衣', price: '199', season: '冬季', image: null }], skippedRows: 0 })
    await importPromotion({ rows: ['人群测款A', '人群测款a'].map(plan => promotion('2026-12-11', { id: caseId, plan, spend: '10', carts: '2' })), skippedRows: 0 })
    await importOperations({ rows: [operationsColumns.map(column => ({ 商品ID: caseId, 统计日期: '2026-12-11', 支付金额: '0', 商品加购件数: '50' })[column] ?? null)], skippedRows: 0 })
    await runPendingDiagnoses()
    const separateGroups = await latest(caseId)
    assert.equal(separateGroups.metrics.consumptionGroups.length, 2, 'plan names must match exactly, including case')
    assert.equal(separateGroups.decision.status, 'pending-rule')
    assert.match(separateGroups.decision.reason, /组间消耗判断合并规则/)
    await importPromotion({ rows: [promotion('2026-12-16', { id: costId, spend: '40', carts: '10' })], skippedRows: 0 })
    const day2 = operationsColumns.map(column => ({ 商品ID: costId, 统计日期: '2026-12-17', 支付金额: '600', 商品加购件数: '10' })[column] ?? null)
    await importOperations({ rows: [day2], skippedRows: 0 })
    await runPendingDiagnoses()
    assert.equal((await latest(costId)).metrics.directCartCost, 4.3, 'once seven days are available, older preheat dates drop out of this cost metric')
    const recommendationId = 'bag-recommendation'
    const cohortIds = [recommendationId, ...Array.from({ length: 19 }, (_, index) => `recommendation-peer-${index}`)]
    await importProductImages({ rows: cohortIds.map(productId => ({ productId, arrivalDate: '2026-12-24',
      productCategory: '毛衣', taobaoCategory: '毛衣', price: '199', season: '冬季', image: null })), skippedRows: 0 })
    await importPromotion({ rows: [promotion('2026-12-20', { id: recommendationId, spend: '120', carts: '60' }),
      promotion('2026-12-20', { id: recommendationId, scene: '关键词推广', plan: '关键词测款', spend: '9999' })], skippedRows: 0 })
    const recommendationOperation = (date, amount, carts, id = recommendationId) => operationsColumns.map(column =>
      ({ 商品ID: id, 统计日期: date, 支付金额: amount, 商品加购件数: carts })[column] ?? null)
    await importOperations({ rows: cohortIds.map(id => recommendationOperation('2026-12-20', '0', id === recommendationId ? '100' : '0', id)), skippedRows: 0 })
    await runPendingDiagnoses()
    assert.equal((await latest(recommendationId)).decision.action, bag === 1 ? '💚增加预算' : null)
    if (bag === 2) assert.equal((await latest(recommendationId)).decision.status, 'not-applicable', 'the workbook requires three data days before a newly observed bag2 plan is diagnosed')
    assert.equal((await latest(recommendationId)).decision.targetBag, null, 'exactly 100 operations carts does not qualify for bag2')
    await importPromotion({ rows: [promotion('2026-12-21', { id: recommendationId, scene: '关键词推广', plan: '关键词测款', spend: '9999' })], skippedRows: 0 })
    await importOperations({ rows: [recommendationOperation('2026-12-21', '0', '1')], skippedRows: 0 })
    await runPendingDiagnoses()
    assert.equal((await latest(recommendationId)).decision.targetBag, bag === 1 ? 2 : null)
    const [preheatSaved] = await pool.query('SELECT * FROM `诊断数据` WHERE `商品ID`=?', [recommendationId])
    assert.equal(preheatSaved[0]['人群钱袋调整'], bag === 1 ? '钱袋2:新品放量' : null, 'bag2 has no preheat bag recommendation')
    assert.equal(preheatSaved[0]['人群钱袋'], bagLabel)
    for (const field of ['关键词诊断', '关键词调整', '关键词钱袋调整']) assert.equal(preheatSaved[0][field], null)
    await importOperations({ rows: [recommendationOperation('2026-12-24', '10001', '0')], skippedRows: 0 })
    await runPendingDiagnoses()
    await importPromotion({ rows: [promotion('2026-12-25', { id: recommendationId, spend: '100' }),
      promotion('2026-12-25', { id: recommendationId, scene: '关键词推广', plan: '关键词测款', spend: '9999' })], skippedRows: 0 })
    await importOperations({ rows: [recommendationOperation('2026-12-25', '450', '0')], skippedRows: 0 })
    await runPendingDiagnoses()
    const saleRecommendation = await latest(recommendationId)
    assert.equal(saleRecommendation.decision.targetBag, 3)
    assert.equal(saleRecommendation.decision.message, '推广总花费100元，成交期间销售ROI为4.5，建议❤️下调预算')
    const [saleSaved] = await pool.query('SELECT * FROM `诊断数据` WHERE `商品ID`=?', [recommendationId])
    assert.equal(saleSaved[0]['人群钱袋调整'], '钱袋3:新品主推', 'bag3 wins when both sales thresholds match')
    assert.equal(saleSaved[0]['人群钱袋'], bagLabel, 'only a real plan-name change may alter the actual bag')
    for (const field of ['关键词诊断', '关键词调整', '关键词钱袋调整']) assert.equal(saleSaved[0][field], null)
  } finally {
    database.query = original.query; database.execute = original.execute; database.getConnection = original.getConnection
    config.database.name = original.name
    if (pool) await pool.end()
    if (created) await original.query.call(database, 'DROP DATABASE `' + schema + '`')
  }
})
