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
import { attachDiagnosisResults, runPendingDiagnoses } from '../dist/taobao-diagnosis-store.js'
import { buildTaobaoProducts, loadTaobaoRows, shiftDate } from '../dist/taobao-data.js'
import { migrateSummaryDiagnosis, currentDiagnosis, diagnosisJobs } from './summary-diagnosis-helpers.mjs'

test('potential mining writes full recommendations only when both channels are outside bags, without changing sources or actual bags', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1',
}, async () => {
  const schema = 'operations_potential_' + randomUUID().replaceAll('-', '')
  const original = { query: database.query, execute: database.execute, getConnection: database.getConnection, name: config.database.name }
  let pool, created = false
  const date = '2026-11-28'
  const ids = ['eligible5', 'eligible4', 'equal3000', 'equal15000', 'age365', 'age366', 'future', 'invalid-visitors',
    'missing-sales', 'uv-one', 'out-season', 'unknown-plan', 'crowd-bag', 'keyword-bag', 'saved-crowd', 'no-image', 'old-sales']
  const operation = (id, day, sales, visitors = '5000') => operationsColumns.map(column =>
    ({ 商品ID: id, 统计日期: day, 商品名称: '潜力挖掘测试', 货号: 'K1', 支付金额: sales,
      商品访客数: visitors, 访客平均价值: '9999' })[column] ?? null)
  const promotion = (id, scene, plan, day = date) => promotionColumns.map(column =>
    ({ 商品ID: id, 日期: day, 场景名字: scene, 计划名字: plan, 花费: '100', 直接成交金额: '1600',
      总购物车数: '100', 加购成本: '1' })[column] ?? null)
  const latest = (id, channel = 'crowd') => currentDiagnosis(pool, id, channel)
  const sources = async () => {
    const result = []
    for (const [table, order] of [['参谋数据', '`商品ID`,`统计日期`'], ['商品信息', '`商品ID`'], ['推广数据', '`商品ID`,`日期`,`场景名字`,`计划名字`']]) {
      result.push((await pool.query('SELECT * FROM `' + table + '` ORDER BY ' + order))[0])
    }
    return result
  }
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
    await importProductImages({ rows: [...ids.filter(id => id !== 'no-image'), 'image-only'].map(productId => ({ productId,
      arrivalDate: shiftDate(date, productId === 'age365' ? -365 : productId === 'age366' ? -366 : productId === 'future' ? 1 : -85),
      productCategory: productId === 'out-season' ? '半身裙' : '毛衣', taobaoCategory: productId === 'out-season' ? '半身裙' : '毛衣',
      price: '199', season: '冬季', image: null })), skippedRows: 0 })
    await importPromotion({ rows: [promotion('crowd-bag', '人群推广', '人群动销'), promotion('keyword-bag', '关键词推广', '关键词动销'),
      promotion('unknown-plan', '人群推广', '品牌常规推广'), promotion('unknown-plan', '关键词推广', '关键词动销', '2026-11-29'),
      promotion('promotion-only', '人群推广', '品牌常规推广')], skippedRows: 0 })
    assert.equal((await diagnosisJobs(pool)).length, 0)
    const currentRows = ids.map(id => operation(id, date, id === 'eligible5' ? '6000' : id === 'eligible4' ? '5000'
      : id === 'equal3000' ? '3000' : id === 'equal15000' ? '15000' : id === 'missing-sales' ? null : id === 'old-sales' ? '0' : '16000',
      id === 'eligible5' ? '2000' : id === 'eligible4' ? '1000' : id === 'invalid-visitors' ? '0' : id === 'uv-one' ? '16000' : '5000'))
    await importOperations({ rows: [operation('eligible5', '2026-11-21', '999999', '1'), operation('eligible5', '2026-11-22', '10000', '3000'),
      operation('old-sales', '2026-11-21', '16000'), ...currentRows], skippedRows: 0 })
    await pool.query("UPDATE `诊断数据` SET `人群计划`='1.已有人群动销' WHERE `商品ID`='saved-crowd'")
    await pool.query("UPDATE `运营商品信息` SET `合作级别`='保留' WHERE `商品ID`='saved-crowd'")
    const before = await sources()
    await runPendingDiagnoses()
    assert.deepEqual(await sources(), before, 'diagnosis must not alter any source record')
    for (const channel of ['crowd', 'keyword']) {
      const result = await latest('eligible5', channel)
      assert.equal(result.actualBag, null)
      assert.equal(result.decision.action, null)
      assert.equal(result.decision.targetBag, 5)
      assert.equal(result.metrics.sales, 16000)
      assert.equal(result.metrics.uvValue, 3.2, 'divide seven-day sums, ignoring misleading daily visitor-value fields')
      assert.equal(result.decision.message, '近7天支付金额16000元，UV价值3.2，上新85天，季节可推，建议入钱袋5')
      assert.equal((await latest('eligible4', channel)).decision.targetBag, 4)
      assert.equal((await latest('equal15000', channel)).decision.targetBag, 4)
      assert.equal((await latest('age365', channel)).decision.targetBag, 5)
      for (const id of ['equal3000', 'age366', 'future', 'uv-one', 'out-season', 'old-sales']) {
        assert.equal((await latest(id, channel)).decision.status, 'not-applicable', id)
        assert.equal((await latest(id, channel)).decision.targetBag, null, id)
      }
      for (const id of ['invalid-visitors', 'missing-sales', 'no-image']) {
        assert.equal((await latest(id, channel)).decision.status, 'missing-data', id)
        assert.equal((await latest(id, channel)).decision.targetBag, null, id)
      }
      assert.equal((await latest('unknown-plan', channel)).decision.targetBag, 5, 'unclassified plans are not occupied money bags')
    }
    for (const [id, channel] of [['crowd-bag', 'keyword'], ['keyword-bag', 'crowd'], ['saved-crowd', 'keyword']]) {
      const result = await latest(id, channel)
      assert.equal(result.decision.status, 'not-applicable')
      assert.equal(result.decision.targetBag, null)
      assert.equal(result.metrics.otherActualBag, 4)
    }
    const [saved] = await pool.query('SELECT *,CAST(`人群入袋日期` AS CHAR) entered,CAST(`关键词入袋日期` AS CHAR) keyword_entered FROM `诊断数据` WHERE `商品ID`=?', ['eligible5'])
    for (const channel of ['人群', '关键词']) {
      assert.equal(saved[0][channel + '钱袋'], null)
      assert.equal(saved[0][channel + '钱袋调整'], '钱袋5:品类主推')
      assert.equal(saved[0][channel + '调整'], null)
      assert.equal(saved[0][channel + '下次诊断日期'], null)
    }
    assert.equal(saved[0].entered, null)
    assert.equal(saved[0].keyword_entered, null)
    const [registry] = await pool.query('SELECT `商品ID` FROM `诊断数据` ORDER BY `商品ID`')
    assert.deepEqual(registry.map(row => row['商品ID']), [...ids].sort())
    const connection = await pool.getConnection()
    try {
      const raw = await loadTaobaoRows(connection, date)
      const products = buildTaobaoProducts(raw.rows, raw.promotions, date)
      await attachDiagnosisResults(connection, products)
      const eligible = products.find(product => product.id === 'eligible5')
      assert.equal(eligible.crowdBagAdjustment, '钱袋5:品类主推')
      assert.equal(eligible.keywordBagAdjustment, '钱袋5:品类主推')
      assert.equal(eligible.crowdBagEnteredOn, null)
      assert.equal(eligible.keywordBagEnteredOn, null)
      assert.equal(eligible.crowdDiagnosis, eligible.keywordDiagnosis)
    } finally { connection.release() }
    await importOperations({ rows: [operation('eligible5', '2026-11-29', '0', '100')], skippedRows: 0 })
    await runPendingDiagnoses()
    for (const channel of ['crowd', 'keyword']) {
      const result = await latest('eligible5', channel)
      assert.equal(result.decision.targetBag, 4, 'the next import re-evaluates the rolling seven days')
      assert.equal(result.actualBag, null)
      assert.equal(result.metrics.sales, 6000)
      assert.equal(result.diagnosedOn, '2026-11-29')
      assert.equal(result.nextDueOn, null)
    }
    const newlyOccupied = await latest('unknown-plan', 'crowd')
    assert.equal(newlyOccupied.decision.status, 'not-applicable', 'a newly occupied other channel clears the old mining recommendation')
    assert.equal(newlyOccupied.decision.targetBag, null)
    const [cleared] = await pool.query('SELECT `人群钱袋调整` target,`人群诊断` report FROM `诊断数据` WHERE `商品ID`=?', ['unknown-plan'])
    assert.equal(cleared[0].target, null)
    assert.equal(cleared[0].report, null)
    assert.equal((await pool.query("SELECT `合作级别` cooperation FROM `运营商品信息` WHERE `商品ID`='saved-crowd'"))[0][0].cooperation, '保留')
    const jobCount = (await diagnosisJobs(pool)).length, snapshot = await latest('eligible5')
    await importOperations({ rows: [operation('eligible5', '2026-11-29', '0', '100')], skippedRows: 0 })
    await runPendingDiagnoses()
    assert.equal((await diagnosisJobs(pool)).length, jobCount, 'duplicate imports cannot schedule mining')
    assert.deepEqual(await latest('eligible5'), snapshot)
    assert.equal((await diagnosisJobs(pool)).every(job => job.status === 'completed'), true)
  } finally {
    database.query = original.query; database.execute = original.execute; database.getConnection = original.getConnection
    config.database.name = original.name
    if (pool) await pool.end()
    if (created) await original.query.call(database, 'DROP DATABASE `' + schema + '`')
    await database.end()
  }
})
