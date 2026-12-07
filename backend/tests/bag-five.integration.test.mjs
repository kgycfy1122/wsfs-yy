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

test('bag5 stores independent channel diagnoses, actual seven-day inputs and three-day data-date cycles', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1',
}, async () => {
  const schema = 'operations_bag_five_' + randomUUID().replaceAll('-', '')
  const original = { query: database.query, execute: database.execute, getConnection: database.getConnection, name: config.database.name }
  let pool, created = false
  const ids = ['normal', 'expensive', 'sum-source', 'exact-cost', 'season', 'low-sales', 'low-spend', 'partial',
    'missing-cost', 'partial-cart-cost', 'partial-high-cost', 'zero-cart-cost', 'zero-previous',
    'flat-growth', 'rising-growth', 'falling-growth', 'example-growth']
  const plan = '品类主推A'
  const promotion = (id, date, channel, changes = {}) => promotionColumns.map(column =>
    ({ 商品ID: id, 日期: date, 场景名字: channel === 'crowd' ? '人群推广' : '关键词推广', 计划名字: plan,
      花费: channel === 'crowd' ? '1400' : '700', 直接成交金额: channel === 'crowd' ? '5740' : '7700',
      总购物车数: channel === 'crowd' ? '560' : '700', 直接购物车数: '1', 加购成本: channel === 'crowd' ? '2.5' : '1',
      总成交金额: '999999', ...changes })[column] ?? null)
  const operation = (id, date, amount) => operationsColumns.map(column =>
    ({ 商品ID: id, 统计日期: date, 商品名称: '品类主推诊断测试', 货号: 'K1', 支付金额: amount })[column] ?? null)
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
    await importProductImages({ rows: ids.map(productId => ({ productId, arrivalDate: '2025-01-01',
      productCategory: productId === 'season' ? '半身裙' : '毛衣', taobaoCategory: productId === 'season' ? '半身裙' : '毛衣',
      price: '199', season: '冬季', image: null })), skippedRows: 0 })
    const previousAmounts = { 'zero-previous': '0', 'flat-growth': '35000', 'rising-growth': '17500',
      'falling-growth': '70000', 'example-growth': '109086.35' }
    await importOperations({ rows: ids.map(id => operation(id, '2026-11-20', previousAmounts[id] ?? '20000')), skippedRows: 0 })
    await runPendingDiagnoses()
    const promotions = [promotion('normal', '2026-11-01', 'crowd', { 计划名字: '品类主推a' }),
      promotion('normal', '2026-11-21', 'crowd', { 花费: '999999', 直接成交金额: '0', 总购物车数: '1', 加购成本: '999999' }),
      promotion('partial', '2026-11-27', 'crowd', { 花费: null }),
      promotion('missing-cost', '2026-11-27', 'crowd', { 总购物车数: null, 加购成本: null }),
      promotion('partial-cart-cost', '2026-11-27', 'crowd', { 计划名字: '无加购的测款计划', 花费: '9.41', 总购物车数: '0', 加购成本: null }),
      promotion('partial-high-cost', '2026-11-25', 'crowd', { 花费: '9.41', 总购物车数: '0', 加购成本: null }),
      promotion('partial-high-cost', '2026-11-27', 'crowd', { 花费: '10.66', 总购物车数: '0', 加购成本: null }),
      promotion('zero-cart-cost', '2026-11-27', 'crowd', { 花费: '9.41', 总购物车数: '0', 加购成本: null }),
      promotion('sum-source', '2026-11-28', 'crowd', { 计划名字: '另一人群测款计划', 加购成本: '3', 花费: '9999', 总购物车数: '99999' }),
      promotion('sum-source', '2026-11-28', 'keyword', { 计划名字: '另一关键词测款计划', 加购成本: '0.6', 花费: '9999', 总购物车数: '99999' }),
      promotion('normal', '2026-11-28', 'crowd', { 场景名字: '全站推广', 加购成本: '9999' }),
      promotion('other-id', '2026-11-28', 'crowd', { 加购成本: '9999' })]
    for (let i = 0; i < 20; i++) for (const channel of ['crowd', 'keyword']) {
      promotions.push(promotion('exact-cost', '2026-11-28', channel, { 计划名字: `测款${i}`, 加购成本: channel === 'crowd' ? '0.2' : '0.05' }))
    }
    for (const date of ['2026-11-28', '2026-11-29', '2026-12-01']) for (const id of ids) for (const channel of ['crowd', 'keyword']) {
      const changes = date === '2026-11-28' ? {} : { 直接成交金额: '0' }
      if (id === 'low-spend' && channel === 'crowd') changes.花费 = '1399.99'
      if (id === 'expensive') Object.assign(changes, channel === 'crowd'
        ? { 总购物车数: '200', 加购成本: '7' } : { 总购物车数: '400', 加购成本: '1.75' })
      if (id === 'exact-cost') changes.加购成本 = channel === 'crowd' ? '1' : '0.5'
      if (id === 'missing-cost') changes.加购成本 = null
      if (id === 'partial-high-cost' && channel === 'crowd') changes.加购成本 = '192.74'
      if (id === 'zero-cart-cost' && channel === 'crowd') changes.加购成本 = '0'
      if (id === 'season') Object.assign(changes, { 花费: null, 直接成交金额: null, 总购物车数: null, 加购成本: null })
      promotions.push(promotion(id, date, channel, changes))
    }
    await importPromotion({ rows: promotions, skippedRows: 0 })
    const jobsBefore = (await diagnosisJobs(pool)).length
    assert.equal(jobsBefore, 1, 'promotion and image imports do not add diagnosis tasks')
    await importOperations({ rows: ids.map(id => operation(id, '2026-11-28',
      id === 'low-sales' ? '9999.99' : id === 'example-growth' ? '128583.09' : '35000')), skippedRows: 0 })
    await runPendingDiagnoses()
    const firstCrowd = await latest('normal'), firstKeyword = await latest('normal', 'keyword')
    assert.equal(firstCrowd.metrics.planDataStart, '2026-11-21')
    assert.equal(firstKeyword.metrics.planDataStart, '2026-11-28')
    assert.equal(firstCrowd.metrics.spend, 1400, 'older than seven days is excluded even for the same plan')
    assert.equal(firstCrowd.metrics.directRoi, 4.1)
    assert.equal(firstKeyword.metrics.directRoi, 11)
    assert.equal(firstCrowd.metrics.growthRate, .75, 'use current / previous minus one')
    for (const channel of ['crowd', 'keyword']) {
      for (const [id, growth] of [['flat-growth', 0], ['rising-growth', 1], ['falling-growth', -.5]]) {
        const state = await latest(id, channel)
        assert.equal(state.metrics.growthRate, growth)
        assert.match(state.decision.message, new RegExp(`同比${growth * 100}%`))
        assert.equal(state.decision.action, id === 'falling-growth' ? '💛维持预算' : '💚增加预算',
          'the diagnosis matrix must use the corrected trend, rather than only changing report text')
      }
      const example = await latest('example-growth', channel)
      assert.equal(example.metrics.growthRate, 128583.09 / 109086.35 - 1)
      assert.match(example.decision.message, /同比17.87%/)
      assert.equal(example.decision.message.includes('同比117.87%'), false)
    }
    assert.equal(firstCrowd.metrics.totalCartCost, 2.5)
    assert.equal(firstKeyword.metrics.totalCartCost, 1)
    assert.equal(firstCrowd.decision.action, '💚增加预算')
    assert.equal(firstKeyword.decision.action, '💚增加预算')
    assert.equal(firstKeyword.diagnosedOn, '2026-11-28', 'bag5 has no extra initial three-day waiting period')
    for (const channel of ['crowd', 'keyword']) {
      assert.equal((await latest('expensive', channel)).decision.action, '🤎优化价格')
      assert.equal((await latest('expensive', channel)).decision.targetBag, null)
      assert.equal((await latest('season', channel)).decision.action, '❤️下调预算')
      assert.equal((await latest('season', channel)).decision.targetBag, 4)
      assert.equal((await latest('low-sales', channel)).decision.targetBag, 4)
      assert.equal((await latest('zero-previous', channel)).decision.status, 'missing-data')
    }
    assert.equal((await latest('low-spend')).decision.targetBag, 4)
    assert.equal((await latest('low-spend', 'keyword')).decision.action, '💚增加预算', 'crowd downgrade cannot change keyword advice')
    assert.equal((await latest('partial')).decision.status, 'missing-data')
    assert.equal((await latest('missing-cost')).decision.status, 'missing-data')
    for (const channel of ['crowd', 'keyword']) assert.equal((await latest('missing-cost', channel)).metrics.totalCartCost, null)
    const partialCost = await latest('partial-cart-cost'), partialHighCost = await latest('partial-high-cost'), zeroCost = await latest('zero-cart-cost')
    assert.equal(partialCost.metrics.totalCartCost, 2.5, 'NULL cost in another plan cannot erase the existing valid scene sum')
    assert.equal(partialCost.decision.action, '💚增加预算')
    assert.equal(partialHighCost.metrics.totalCartCost, 192.74, 'two zero-cart records with NULL costs do not block diagnosis')
    assert.equal(partialHighCost.decision.status, 'completed')
    assert.equal(partialHighCost.decision.action, '🤎优化价格')
    assert.equal(partialHighCost.nextDueOn, '2026-12-01')
    assert.equal(zeroCost.metrics.totalCartCost, 0, 'a valid zero plus NULL remains zero, unlike an entirely missing sum')
    assert.equal(zeroCost.decision.action, '💚增加预算')
    const summedCrowd = await latest('sum-source'), summedKeyword = await latest('sum-source', 'keyword')
    assert.equal(summedCrowd.metrics.totalCartCost, 5.5, 'sum raw cost values across all plans of the same product and scene')
    assert.equal(summedKeyword.metrics.totalCartCost, 1.6, 'keyword costs are not mixed with crowd costs')
    assert.equal(summedCrowd.metrics.spend, 1400, 'the separately defined direct ROI still uses current bag5 plans')
    assert.equal(summedCrowd.decision.action, '🤎优化价格')
    assert.equal(summedKeyword.decision.action, '🤎优化价格')
    for (const channel of ['crowd', 'keyword']) {
      const exact = await latest('exact-cost', channel)
      assert.equal(exact.metrics.totalCartCost, channel === 'crowd' ? 5 : 1.5)
      assert.equal(exact.decision.action, '💚增加预算', 'summing decimal costs must not spuriously exceed an exact cap')
    }
    const [saved] = await pool.query('SELECT * FROM `诊断数据` WHERE `商品ID` = ?', ['low-spend'])
    assert.equal(saved[0]['人群钱袋'], '钱袋5:品类主推')
    assert.equal(saved[0]['人群钱袋调整'], '钱袋4:常规动销')
    assert.equal(saved[0]['关键词钱袋调整'], null)
    assert.match(saved[0]['人群诊断'], /降级至钱袋4:常规动销/)
    await importOperations({ rows: ids.map(id => operation(id, '2026-11-29', '0')), skippedRows: 0 })
    await runPendingDiagnoses()
    for (const channel of ['crowd', 'keyword']) {
      const old = channel === 'crowd' ? firstCrowd : firstKeyword, retained = await latest('normal', channel)
      assert.equal(retained.diagnosedOn, '2026-11-28')
      assert.equal(retained.nextDueOn, '2026-12-01')
      assert.equal(retained.decision.message, old.decision.message)
    }
    await importOperations({ rows: ids.map(id => operation(id, '2026-12-01', '0')), skippedRows: 0 })
    await runPendingDiagnoses()
    const nextCrowd = await latest('normal'), nextKeyword = await latest('normal', 'keyword')
    assert.equal(nextCrowd.decision.action, '🤎优化价格')
    assert.equal(nextCrowd.decision.targetBag, null)
    assert.equal(nextKeyword.decision.action, '❤️下调预算')
    assert.equal(nextKeyword.decision.targetBag, 4)
    assert.equal(nextKeyword.diagnosedOn, '2026-12-01')
    assert.equal(nextKeyword.nextDueOn, '2026-12-04')
    assert.equal(nextKeyword.enteredOn, firstKeyword.enteredOn)
    const [updated] = await pool.query('SELECT * FROM `诊断数据` WHERE `商品ID` = ?', ['normal'])
    assert.equal(updated[0]['关键词钱袋调整'], '钱袋4:常规动销')
    assert.equal(updated[0]['关键词钱袋'], '5：品类主推')
    assert.equal(updated[0]['关键词诊断'], nextKeyword.decision.message)
    assert.equal((await diagnosisJobs(pool)).every(job => job.status === 'completed'), true)
  } finally {
    database.query = original.query; database.execute = original.execute; database.getConnection = original.getConnection
    config.database.name = original.name
    if (pool) await pool.end()
    if (created) await original.query.call(database, 'DROP DATABASE `' + schema + '`')
    await database.end()
  }
})
