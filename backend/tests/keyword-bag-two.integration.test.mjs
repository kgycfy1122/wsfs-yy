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
import { migrateSummaryDiagnosis, currentDiagnosis, diagnosisJobs } from './summary-diagnosis-helpers.mjs'

test('keyword bag2 waits for its exact plan data and accumulates only matching sale-stage direct revenue and spend', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1',
}, async () => {
  const schema = 'operations_keyword_bag_two_' + randomUUID().replaceAll('-', '')
  const original = { query: database.query, execute: database.execute, getConnection: database.getConnection, name: config.database.name }
  let pool, created = false
  const plan = '冬季关键词新品放量'
  const promotion = (id, date, spend, direct, changes = {}) => promotionColumns.map(column =>
    ({ 商品ID: id, 日期: date, 场景名字: '关键词推广', 计划名字: plan, 花费: spend,
      直接成交金额: direct, 总成交金额: '999999', ...changes })[column] ?? null)
  const operation = (id, date, sales) => operationsColumns.map(column =>
    ({ 商品ID: id, 统计日期: date, 商品名称: '关键词测试商品', 货号: 'K1', 支付金额: sales })[column] ?? null)
  const latest = id => currentDiagnosis(pool, id, 'keyword')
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
    const ids = ['late', 'preheated', 'changed', 'missing']
    await importProductImages({ rows: ids.map(productId => ({ productId, arrivalDate: '2026-12-04', productCategory: '毛衣',
      taobaoCategory: '毛衣', price: '199', season: '冬季', image: null })), skippedRows: 0 })
    const rows = [promotion('late', '2026-11-01', '99999', '99999', { 计划名字: '旧关键词新品放量' }),
      promotion('late', '2026-11-02', '99999', '99999', { 场景名字: '人群推广' }),
      promotion('other-id', '2026-11-01', '99999', '99999'),
      promotion('preheated', '2026-11-27', '9999', '999999'), promotion('preheated', '2026-12-04', '9999', '999999'),
      promotion('changed', '2026-12-01', '100', '900', { 计划名字: '关键词新品放量A' }),
      promotion('changed', '2026-11-01', '9000', '0', { 计划名字: '关键词新品放量b' })]
    const spending = ['100', '200', '100', '100', '100', '100', '100', '100']
    const revenues = ['500', '1800', '900', '700', '800', '800', '800', '800']
    for (let day = 5; day <= 12; day++) {
      const date = `2026-12-${String(day).padStart(2, '0')}`
      rows.push(promotion('late', date, spending[day - 5], revenues[day - 5]), promotion('preheated', date, '100', '1100'),
        promotion('changed', date, '100', day === 5 ? '900' : '2000', { 计划名字: day === 5 ? '关键词新品放量A' : '关键词新品放量B' }),
        promotion('missing', date, day === 8 ? null : '100', '900'))
    }
    rows.push(promotion('late', '2026-12-05', '0', '0'), promotion('late', '2026-12-08', '99999', '99999', { 计划名字: '关键词测款' }))
    await importPromotion({ rows, skippedRows: 0 })
    assert.equal((await diagnosisJobs(pool)).length, 0)
    for (let day = 5; day <= 12; day++) {
      const date = `2026-12-${String(day).padStart(2, '0')}`
      await importOperations({ rows: ids.map(id => operation(id, date, id === 'preheated' ? day === 5 ? '4000' : day === 6 ? '9000' : '0' : '4000')), skippedRows: 0 })
      await runPendingDiagnoses()
      const late = await latest('late'), preheated = await latest('preheated'), changed = await latest('changed')
      if (day <= 7) {
        assert.equal(late.decision.status, 'not-applicable', 'older unrelated plans, scenes and IDs must not shorten the three-day wait')
        assert.equal(late.decision.action, null)
      }
      if (day === 5) {
        assert.equal(preheated.metrics.keywordDataStart, '2026-11-27', 'the start date is not truncated to the last seven days')
        assert.equal(preheated.metrics.spend, 100, 'preheat expense is excluded from the sale-stage denominator')
        assert.equal(preheated.metrics.directRoi, 11, 'direct revenue is used, not total promotional or operations revenue')
        assert.equal(preheated.decision.targetBag, 4)
      }
      if (day === 6) {
        assert.equal(preheated.decision.targetBag, 3)
        assert.equal(changed.decision.action, null, 'a newly selected plan has its own first-data date')
        assert.equal(changed.metrics.keywordDataStart, '2026-12-06', 'case-different plan names must not be merged')
        assert.equal(changed.enteredOn, '2026-12-05')
      }
      if (day === 8) {
        assert.equal(late.metrics.spend, 500)
        assert.equal(late.metrics.directRoi, 7.8, 'divide cumulative amounts rather than averaging row or daily ROI')
        assert.equal(late.decision.message, '关键词推广总花费500元，成交阶段直接ROI为7.8，建议❤️下调预算')
        assert.equal(late.decision.targetBag, 4)
        assert.equal((await latest('missing')).decision.status, 'missing-data', 'partially missing expense must not be silently treated as zero')
        const [saved] = await pool.query('SELECT *,CAST(`关键词入袋日期` AS CHAR) entered,CAST(`关键词下次诊断日期` AS CHAR) due FROM `诊断数据` WHERE `商品ID`=\'late\'')
        assert.equal(saved[0]['关键词调整'], '❤️下调预算')
        assert.equal(saved[0]['关键词钱袋调整'], '钱袋4:常规动销')
        assert.equal(saved[0]['关键词钱袋'], '2：新品放量')
        assert.equal(saved[0].entered, '2026-12-05')
        assert.equal(saved[0].due, '2026-12-09')
      }
      if (day === 9) {
        assert.equal(changed.metrics.keywordDataStart, '2026-12-06')
        assert.equal(changed.metrics.spend, 400)
        assert.equal(changed.metrics.directRoi, 20)
        assert.equal(changed.decision.targetBag, 3)
      }
      if (day === 11) assert.equal(late.decision.status, 'completed', 'sale day seven is included')
      if (day === 12) {
        for (const state of [late, preheated, changed]) {
          assert.equal(state.decision.status, 'not-applicable', 'sale day eight is excluded')
          assert.equal(state.decision.action, null)
          assert.equal(state.decision.targetBag, null)
        }
      }
    }
    const [retired] = await pool.query("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('taobao_diagnosis_jobs','taobao_diagnosis_results')")
    assert.equal(retired.length, 0)
  } finally {
    database.query = original.query; database.execute = original.execute; database.getConnection = original.getConnection
    config.database.name = original.name
    if (pool) await pool.end()
    if (created) await original.query.call(database, 'DROP DATABASE `' + schema + '`')
    await database.end()
  }
})
