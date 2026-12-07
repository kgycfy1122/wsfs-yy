import { readTestMigration } from './current-schema-helpers.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createPool } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { importOperations, operationsColumns } from '../dist/operations-import.js'
import { importDiagnosisTestInformation as importProductImages } from './summary-diagnosis-helpers.mjs'
import { importPromotion, promotionColumns } from '../dist/promotion-import.js'
import { runPendingDiagnoses } from '../dist/taobao-diagnosis-store.js'
import { migrateSummaryDiagnosis, currentDiagnosis } from './summary-diagnosis-helpers.mjs'

test('bag3 persists independent channel clocks, sales growth rates and three-day diagnosis cycles in the summary', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1',
}, async () => {
  const schema = 'operations_bag_three_' + randomUUID().replaceAll('-', '')
  const original = { query: database.query, execute: database.execute, getConnection: database.getConnection, name: config.database.name }
  let pool, created = false
  const crowdPlan = '人群新品主推A', keywordPlan = '关键词新品主推K'
  const promotion = (id, date, direct, changes = {}) => promotionColumns.map(column =>
    ({ 商品ID: id, 日期: date, 场景名字: '人群推广', 计划名字: crowdPlan, 花费: '100',
      直接成交金额: direct, 总成交金额: '999999', ...changes })[column] ?? null)
  const operation = (id, date, amount) => operationsColumns.map(column =>
    ({ 商品ID: id, 统计日期: date, 商品名称: '主推阶段测试', 货号: 'K1', 支付金额: amount })[column] ?? null)
  const latest = (id = 'independent', channel = 'crowd') => currentDiagnosis(pool, id, channel)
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
    const ids = ['independent', 'boundary', 'zero-previous', 'missing-previous', 'partial-cost']
    await importProductImages({ rows: ids.map(productId => ({ productId, arrivalDate: productId === 'boundary' ? '2026-11-15' : '2026-12-01',
      productCategory: '毛衣', taobaoCategory: '毛衣', price: '199', season: '冬季', image: null })), skippedRows: 0 })
    const promotions = [promotion('independent', '2026-11-01', '99999', { 计划名字: '人群新品主推a' }),
      promotion('independent', '2026-11-01', '99999', { 场景名字: '关键词推广' }),
      promotion('other-id', '2026-11-01', '99999'), promotion('boundary', '2026-11-16', '1000')]
    for (let day = 7; day <= 16; day++) {
      const date = `2026-12-${String(day).padStart(2, '0')}`
      promotions.push(promotion('independent', date, day <= 12 ? '50' : '1500', { 计划名字: day <= 12 ? crowdPlan : '人群新品主推B' }),
        promotion('boundary', date, '1000'), promotion('zero-previous', date, '500'), promotion('missing-previous', date, '500'),
        promotion('partial-cost', date, '500', { 花费: day === 8 ? null : '100' }))
      if (day >= 8) promotions.push(promotion('independent', date, day <= 10 ? '2000' : '0', { 场景名字: '关键词推广', 计划名字: keywordPlan }))
    }
    await importPromotion({ rows: promotions, skippedRows: 0 })
    await importOperations({ rows: ids.map(id => operation(id, '2026-12-03', id === 'zero-previous' ? '0' : id === 'missing-previous' ? null : '14000')), skippedRows: 0 })
    await runPendingDiagnoses()
    for (let day = 7; day <= 16; day++) {
      const date = `2026-12-${String(day).padStart(2, '0')}`
      await importOperations({ rows: ids.map(id => operation(id, date, day === 10 ? ['independent', 'boundary'].includes(id) ? '15000' : '5000' : '0')), skippedRows: 0 })
      await runPendingDiagnoses()
      const crowd = await latest(), keyword = await latest('independent', 'keyword')
      if (day <= 9) assert.equal(crowd.decision.status, 'not-applicable', 'other IDs, scenes and case-different plans cannot shorten the crowd wait')
      if (day === 10) {
        assert.equal(crowd.metrics.planDataStart, '2026-12-07')
        assert.equal(crowd.metrics.sales, 15000)
        assert.equal(crowd.metrics.previousSales, 14000)
        assert.equal(crowd.metrics.growthRate, 15000 / 14000 - 1, 'use current / previous minus one for both diagnosis and display')
        assert.equal(crowd.decision.message, '近7天支付金额15000元，同比7.14%，直接ROI为0.5，建议🚫停止推广')
        assert.equal(crowd.decision.targetBag, 4)
        assert.equal(crowd.nextDueOn, '2026-12-13')
        assert.equal(keyword.metrics.planDataStart, '2026-12-08')
        assert.equal(keyword.decision.status, 'not-applicable', 'keyword uses its own first data date, not the earlier crowd start')
        for (const id of ['zero-previous', 'missing-previous', 'partial-cost']) {
          assert.equal((await latest(id)).decision.status, 'missing-data')
          assert.equal((await latest(id)).decision.action, null)
        }
      }
      if (day === 11) {
        assert.equal(crowd.diagnosedOn, '2026-12-10')
        assert.equal(keyword.decision.action, '💚增加预算')
        assert.equal(keyword.decision.targetBag, 5, 'keyword changes bags from its own action even when crowd recommends stopping')
        assert.equal(keyword.nextDueOn, '2026-12-14')
        const [saved] = await pool.query('SELECT *,CAST(`人群入袋日期` AS CHAR) crowd_entered,CAST(`关键词入袋日期` AS CHAR) keyword_entered FROM `诊断数据` WHERE `商品ID`=\'independent\'')
        assert.equal(saved[0]['人群钱袋调整'], '钱袋4:常规动销')
        assert.equal(saved[0]['关键词钱袋调整'], '钱袋5:品类主推')
        assert.equal(saved[0]['人群钱袋'], '钱袋3:新品主推')
        assert.equal(saved[0]['关键词钱袋'], '3：新品主推')
        assert.equal(saved[0].crowd_entered, '2026-12-07')
        assert.equal(saved[0].keyword_entered, '2026-12-08')
      }
      if (day === 13) {
        assert.equal(crowd.metrics.planDataStart, '2026-12-13')
        assert.equal(crowd.decision.action, null, 'new crowd plan starts its own three-day wait')
        assert.equal(crowd.enteredOn, '2026-12-07')
        assert.equal(keyword.diagnosedOn, '2026-12-11')
        assert.equal(keyword.decision.action, '💚增加预算', 'an import before the three-day due date retains the last full decision')
      }
      if (day === 14) {
        assert.equal(keyword.diagnosedOn, '2026-12-14')
        assert.equal(keyword.decision.action, '💛维持预算')
        assert.equal(keyword.decision.targetBag, null)
        assert.equal((await latest('boundary')).decision.status, 'completed', 'the 30th day is still in range')
      }
      if (day === 15) {
        assert.equal((await latest('boundary')).decision.status, 'not-applicable', 'an unexpired cycle cannot extend beyond the 30-day main stage')
        assert.equal((await latest('boundary')).decision.action, null)
      }
      if (day === 16) {
        assert.equal(crowd.decision.action, '💚增加预算')
        assert.equal(crowd.decision.targetBag, 5)
        assert.equal(crowd.actualBag, 3)
        assert.equal(crowd.metrics.planDataStart, '2026-12-13')
        assert.equal(crowd.nextDueOn, '2026-12-19')
      }
    }
  } finally {
    database.query = original.query; database.execute = original.execute; database.getConnection = original.getConnection
    config.database.name = original.name
    if (pool) await pool.end()
    if (created) await original.query.call(database, 'DROP DATABASE `' + schema + '`')
    await database.end()
  }
})
