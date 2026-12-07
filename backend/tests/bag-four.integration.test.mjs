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
import { runPendingDiagnoses, regenerateDiagnoses } from '../dist/taobao-diagnosis-store.js'
import { migrateSummaryDiagnosis, currentDiagnosis, diagnosisJobs } from './summary-diagnosis-helpers.mjs'

test('bag4 persists own-channel plans, single and group decisions, remaining spend and seven-day schedules', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1',
}, async () => {
  const schema = 'operations_bag_four_' + randomUUID().replaceAll('-', '')
  const original = { query: database.query, execute: database.execute, getConnection: database.getConnection, name: config.database.name }
  let pool, created = false
  const plan = '常规动销A', ids = ['promoted', 'increase', 'maintain', 'keyword-promoted', 'out-of-season', 'partial']
  const promotion = (id, date, channel, spend, direct, changes = {}) => promotionColumns.map(column =>
    ({ 商品ID: id, 日期: date, 场景名字: channel === 'crowd' ? '人群推广' : '关键词推广', 计划名字: plan,
      花费: spend, 直接成交金额: direct, 总成交金额: '999999', ...changes })[column] ?? null)
  const operation = (id, date, amount) => operationsColumns.map(column =>
    ({ 商品ID: id, 统计日期: date, 商品名称: '动销诊断测试', 货号: 'K1', 支付金额: amount })[column] ?? null)
  const latest = (id, channel = 'crowd') => currentDiagnosis(pool, id, channel)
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
    await importProductImages({ rows: ids.map(productId => ({ productId, arrivalDate: '2025-12-01',
      productCategory: productId === 'out-of-season' ? '半身裙' : '毛衣',
      taobaoCategory: productId === 'out-of-season' ? '半身裙' : '毛衣', price: '199', season: '冬季', image: null })), skippedRows: 0 })
    const promotionRows = [promotion('promoted', '2026-11-20', 'crowd', '0', '0'),
      promotion('promoted', '2026-11-22', 'keyword', '0', '0'),
      promotion('promoted', '2026-11-01', 'keyword', '0', '0', { 计划名字: '常规动销a' }),
      promotion('partial', '2026-11-26', 'crowd', null, '100', { 计划名字: '缺失动销' })]
    for (const date of ['2026-11-27', '2026-11-28', '2026-12-04']) {
      const zero = date !== '2026-11-27'
      promotionRows.push(promotion('promoted', date, 'crowd', '900', zero ? '0' : '7200'),
        promotion('increase', date, 'crowd', '60', zero ? '0' : '480'),
        promotion('maintain', date, 'crowd', '40', zero ? '0' : '120'),
        promotion('promoted', date, 'keyword', '85', '0'),
        promotion('increase', date, 'keyword', '10', zero ? '0' : '160'),
        promotion('maintain', date, 'keyword', '5', zero ? '0' : '40'),
        promotion('keyword-promoted', date, 'keyword', '1000', zero ? '0' : '15000'),
        promotion('out-of-season', date, 'crowd', null, null, { 计划名字: '过季动销' }),
        promotion('partial', date, 'crowd', '100', '800', { 计划名字: '缺失动销' }))
    }
    await importPromotion({ rows: promotionRows, skippedRows: 0 })
    assert.equal((await diagnosisJobs(pool)).length, 0, 'promotion imports cannot start a diagnosis')
    await importOperations({ rows: ids.map(id => operation(id, '2026-11-27', ['promoted', 'keyword-promoted'].includes(id) ? '20000' : '2000')), skippedRows: 0 })
    await runPendingDiagnoses()
    const crowd = await latest('promoted'), keyword = await latest('promoted', 'keyword')
    assert.equal(crowd.metrics.planDataStart, '2026-11-20')
    assert.equal(keyword.metrics.planDataStart, '2026-11-22', 'keyword start is not borrowed from crowd or case-different plans')
    assert.equal(crowd.diagnosedOn, '2026-11-27')
    assert.equal(keyword.diagnosedOn, '2026-11-27')
    assert.equal(crowd.decision.targetBag, 5)
    assert.equal(keyword.decision.targetBag, null, 'keyword stop cannot inherit crowd increase or its promotion')
    assert.equal(crowd.groups[0].metrics.totalSpend, 100)
    assert.equal(crowd.groups[0].metrics.productCount, 2)
    assert.equal(crowd.groups[0].metrics.increaseShare, .6)
    assert.equal(crowd.groups[0].action, '💚增加预算')
    assert.equal(keyword.groups[0].metrics.totalSpend, 100)
    assert.equal(keyword.groups[0].metrics.stopShare, .85)
    assert.equal(keyword.groups[0].action, '🚫停止推广')
    assert.equal((await latest('maintain')).decision.action, '💛维持预算', 'crowd ROI exactly 3 is maintain')
    assert.equal((await latest('maintain', 'keyword')).decision.action, '💛维持预算', 'keyword ROI exactly 8 is maintain')
    assert.equal((await latest('keyword-promoted', 'keyword')).decision.targetBag, 5)
    const seasonal = await latest('out-of-season')
    assert.equal(seasonal.decision.action, '🚫停止推广', 'seasonal exit wins even with missing ROI fields')
    assert.deepEqual(seasonal.groups, [])
    assert.equal((await latest('partial')).decision.status, 'missing-data', 'partial null costs must not produce inflated ROI')
    const [saved] = await pool.query('SELECT * FROM `诊断数据` WHERE `商品ID` = ?', ['promoted'])
    assert.equal(saved[0]['人群钱袋调整'], '钱袋5:品类主推')
    assert.equal(saved[0]['关键词钱袋调整'], null)
    assert.equal(saved[0]['人群调整'], '💚增加预算')
    assert.equal(saved[0]['关键词调整'], '🚫停止推广')
    assert.equal(saved[0]['人群诊断'], crowd.decision.message)
    assert.equal(saved[0]['关键词诊断'], keyword.decision.message)
    assert.match(saved[0]['人群诊断'], /单品共1个，占比群组消耗达到60%/)
    assert.match(saved[0]['关键词诊断'], /单品共1个，占比群组消耗达到85%/)
    assert.equal((await pool.query('SELECT `关键词钱袋调整` adjustment FROM `诊断数据` WHERE `商品ID` = ?', ['keyword-promoted']))[0][0].adjustment, '钱袋5:品类主推')
    const sources = async () => {
      const result = []
      for (const table of ['参谋数据', '商品信息', '推广数据']) result.push((await pool.query('SELECT * FROM `' + table + '` ORDER BY 1'))[0])
      return result
    }
    const rawBefore = await sources(), jobsBefore = await diagnosisJobs(pool)
    await assert.rejects(regenerateDiagnoses(async () => { throw new Error('backup failed') }), /backup failed/)
    assert.deepEqual(await diagnosisJobs(pool), jobsBefore, 'backup failure cannot create a task or replace results')
    await pool.query("UPDATE `诊断数据` SET `人群诊断`='旧格式报告', `人群诊断状态`=JSON_SET(`人群诊断状态`, '$.decision.message', '旧格式报告') WHERE `商品ID`='promoted'")
    const realGetConnection = database.getConnection
    database.getConnection = async () => {
      const connection = await realGetConnection.call(database), query = connection.query.bind(connection)
      connection.query = (...args) => {
        if (typeof args[0] === 'string' && args[0].startsWith('UPDATE `诊断数据` s JOIN (')) throw new Error('regeneration write failed')
        return query(...args)
      }
      return connection
    }
    try { await assert.rejects(regenerateDiagnoses(async () => {}), /regeneration write failed/) }
    finally { database.getConnection = realGetConnection }
    assert.equal((await latest('promoted')).decision.message, '旧格式报告', 'failed regeneration rolls back all displayed results')
    assert.equal((await diagnosisJobs(pool)).at(-1).mode, 'regenerate')
    await runPendingDiagnoses()
    assert.deepEqual(await latest('promoted'), crowd, 'retry honors regeneration mode despite an unexpired diagnosis')
    let backedUp = false
    const regenerated = await regenerateDiagnoses(async connection => {
      assert.equal((await diagnosisJobs(connection)).at(-1).status, 'completed')
      backedUp = true
    })
    assert.equal(backedUp, true)
    assert.equal(regenerated.statisticsDate, '2026-11-27')
    assert.deepEqual(await latest('promoted'), crowd)
    assert.deepEqual(await sources(), rawBefore, 'regeneration cannot change the three source tables')
    await importOperations({ rows: ids.map(id => operation(id, '2026-11-28', '0')), skippedRows: 0 })
    await runPendingDiagnoses()
    for (const channel of ['crowd', 'keyword']) {
      const retained = await latest('promoted', channel), old = channel === 'crowd' ? crowd : keyword
      assert.equal(retained.diagnosedOn, '2026-11-27')
      assert.equal(retained.nextDueOn, '2026-12-04')
      assert.equal(retained.decision.message, old.decision.message)
      assert.deepEqual(retained.groups, old.groups)
    }
    await importOperations({ rows: ids.map(id => operation(id, '2026-12-04', '0')), skippedRows: 0 })
    await runPendingDiagnoses()
    for (const channel of ['crowd', 'keyword']) {
      const updated = await latest('promoted', channel)
      assert.equal(updated.diagnosedOn, '2026-12-04')
      assert.equal(updated.enteredOn, '2026-11-27')
      assert.equal(updated.nextDueOn, '2026-12-11')
      assert.equal(updated.decision.action, '🚫停止推广')
      assert.equal(updated.decision.targetBag, null)
      assert.equal(updated.groups.length, 1)
    }
    const jobs = await diagnosisJobs(pool)
    assert.equal(jobs.length, 5)
    assert.equal(jobs.every(job => job.status === 'completed'), true)
    assert.equal((await pool.query('SELECT COUNT(*) count FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (?, ?)',
      [schema, 'taobao_diagnosis_jobs', 'taobao_diagnosis_results']))[0][0].count, 0)
  } finally {
    database.query = original.query; database.execute = original.execute; database.getConnection = original.getConnection
    config.database.name = original.name
    if (pool) await pool.end()
    if (created) await original.query.call(database, 'DROP DATABASE `' + schema + '`')
    await database.end()
  }
})
