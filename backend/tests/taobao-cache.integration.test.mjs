import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { migrateSummaryDiagnosis, diagnosisJobs } from './summary-diagnosis-helpers.mjs'
import { createClient } from 'redis'
import { createPool } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { createRedisCacheStore } from '../dist/taobao-cache.js'
import { createVersionedCache } from '../dist/versioned-cache.js'
import { database } from '../dist/db.js'
import { redisClient } from '../dist/redis.js'
import { importOperations } from '../dist/operations-import.js'
import { importProductImages } from '../dist/product-image-import.js'
import { importPromotion } from '../dist/promotion-import.js'

test('Redis cache persists across instances with no expiry and complete atomic replacement', {
  skip: process.env.RUN_REDIS_TAOBAO_TESTS !== '1',
}, async () => {
  const key = 'operations:taobao:test:' + randomUUID()
  const client = createClient({ socket: { host: config.redis.host, port: config.redis.port },
    ...(config.redis.password ? { password: config.redis.password } : {}) })
  client.on('error', () => {})
  await client.connect()
  try {
    const store = createRedisCacheStore(client, key)
    let builds = 0, version = '1'
    const dependencies = { ...store, version: async () => version,
      build: async () => { builds++; return { products: [{ id: '123', name: '商品', revenue: 0, roi: null }] } },
      onError: (error) => { throw error } }
    const first = createVersionedCache(dependencies)
    const expected = await first.get()
    assert.equal(await client.ttl(key), -1)
    assert.deepEqual((await store.read()).data, expected)
    const restarted = createVersionedCache(dependencies)
    assert.deepEqual(await restarted.get(), expected)
    assert.equal(builds, 1)
    version = 'undo-revision-2'
    await restarted.refresh()
    assert.equal(builds, 2)
    assert.equal((await store.read()).version, version)
    await client.set(key, 'invalid-cache')
    const recovered = createVersionedCache({ ...dependencies, onError: () => {} })
    assert.deepEqual(await recovered.get(), expected)
    assert.equal(builds, 3)
  } finally {
    await client.del(key)
    await client.quit()
  }
})

test('committed uploads warm the persisted dashboard without any page request', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1' || process.env.RUN_REDIS_TAOBAO_TESTS !== '1',
}, async () => {
  const schema = 'operations_cache_test_' + randomUUID().replaceAll('-', '')
  assert.match(schema, /^operations_cache_test_[a-f0-9]{32}$/)
  const original = { name: config.database.name, query: database.query,
    execute: database.execute, getConnection: database.getConnection }
  const pool = createPool({ host: config.database.host, port: config.database.port,
    user: config.database.user, password: config.database.password, charset: 'utf8mb4', connectionLimit: 2 })
  let stop, key, created = false
  try {
    await pool.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    created = true
    const isolated = createPool({ host: config.database.host, port: config.database.port,
      user: config.database.user, password: config.database.password, database: schema, charset: 'utf8mb4', connectionLimit: 5 })
    database.query = isolated.query.bind(isolated)
    database.execute = isolated.execute.bind(isolated)
    database.getConnection = isolated.getConnection.bind(isolated)
    try {
      for (const file of ['013_create_product_main_images.sql', '014_create_promotion_table.sql',
        '015_add_product_main_images_updated_at.sql', '016_add_promotion_updated_at.sql',
        '017_create_operations_main_table.sql', '018_promotion_full_row_identity.sql',
        '040_create_taobao_diagnosis_jobs.sql', '041_create_taobao_diagnosis_results.sql']) {
        await isolated.query(await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'))
      }
      await isolated.query("INSERT INTO `运营主表` (`商品ID`,`统计日期`,`货号`,`支付金额`) VALUES ('123','2026-11-26','A',100)")
      await isolated.query('CREATE TABLE `运营汇总表` (`商品ID` VARCHAR(128) NOT NULL PRIMARY KEY)')
      await isolated.query(await readFile(new URL('../migrations/042_add_summary_promotion_fields.sql', import.meta.url), 'utf8'))
      await isolated.query(await readFile(new URL('../migrations/044_add_summary_cooperation_level.sql', import.meta.url), 'utf8'))
      for (const file of ['045_initialize_crowd_bags.sql', '046_crowd_bag_on_insert.sql', '047_crowd_bag_on_plan_change.sql']) {
        await isolated.query(await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'))
      }
      await migrateSummaryDiagnosis(isolated)
      config.database.name = schema
      const runtime = await import('../dist/taobao-cache.js?test=' + randomUUID())
      const namespace = createHash('sha256').update(JSON.stringify([config.database.host,config.database.port,schema])).digest('hex').slice(0,24)
      key = `operations:taobao:${namespace}:dashboard:v7`
      await redisClient.connect()
      stop = runtime.startTaobaoCache()
      await runtime.taobaoCache.refresh()
      const store = createRedisCacheStore(redisClient, key)
      assert.equal((await store.read()).data.products[0].sales.d7.revenue, 100)
      const operations = Array(26).fill(null)
      operations[0] = '2026-11-26'; operations[1] = '123'; operations[3] = 'A'; operations[16] = '200'
      await importOperations({ rows: [operations], skippedRows: 0 })
      await importProductImages({ rows: [{ productId: '123', arrivalDate: '2026-11-20',
        productCategory: '毛衣', taobaoCategory: '毛衣', price: '199.00', season: '冬季', image: 'https://example.com/new.jpg' }], skippedRows: 0 })
      const promotion = Array(22).fill(null)
      promotion[0] = '2026-11-26'; promotion[1] = '人群推广'; promotion[2] = '人群主推'; promotion[3] = '123'; promotion[4] = '10'; promotion[21] = '50'
      await importPromotion({ rows: [promotion], skippedRows: 0 })
      await stop(); stop = undefined
      const saved = await store.read()
      assert.equal(saved.data.products[0].sales.d7.revenue, 200)
      assert.equal(saved.data.products[0].imageUrl, 'https://example.com/new.jpg')
      assert.equal(saved.data.products[0].promotions.d7.crowd.spend, 10)
      assert.equal(await redisClient.ttl(key), -1)
      assert.equal(await redisClient.get(key + ':revision'), '3')
      await isolated.query("UPDATE `运营主表` SET `支付金额` = 300, `更新时间` = `更新时间` WHERE `商品ID` = '123'")
      const manual = await runtime.refreshTaobaoDashboard()
      assert.equal(manual.products[0].sales.d7.revenue, 300)
      assert.equal((await store.read()).data.products[0].sales.d7.revenue, 300)
      assert.equal(await redisClient.get(key + ':revision'), '4')
      await isolated.query('INSERT INTO `运营汇总表` (`商品ID`,`人群调整`,`关键词调整`,`人群诊断`,`关键词诊断`) VALUES (?, ?, ?, ?, ?)',
        ['123', '🤎优化价格', '💚增加预算', '飞书人群诊断\n保留原文', '飞书关键词诊断'])
      const fromSummary = await runtime.refreshTaobaoDashboard()
      const expected = { crowdAdjustment: '🤎优化价格', keywordAdjustment: '💚增加预算',
        crowdDiagnosis: '飞书人群诊断\n保留原文', keywordDiagnosis: '飞书关键词诊断' }
      for (const [field, value] of Object.entries(expected)) {
        assert.equal(fromSummary.products[0][field], value)
        assert.equal((await store.read()).data.products[0][field], value)
      }
      await isolated.query("UPDATE `运营汇总表` SET `人群计划`='人群测款' WHERE `商品ID`='123'")
      const planChanged = await runtime.taobaoCache.refresh()
      assert.equal(planChanged.products[0].crowdBag, '钱袋1:新品测款', 'a real plan change invalidates the cache without a force refresh')
      assert.equal((await store.read()).data.products[0].crowdBag, '钱袋1:新品测款')
      for (const [field, value] of Object.entries(expected)) assert.equal(planChanged.products[0][field], value)
      await isolated.query("UPDATE `运营汇总表` SET `人群钱袋`='钱袋5:品类主推' WHERE `商品ID`='123'")
      assert.equal((await runtime.taobaoCache.refresh()).products[0].crowdBag, '钱袋1:新品测款')
      assert.equal((await diagnosisJobs(isolated)).filter(job => job.status === 'completed').length, 0)
    } finally {
      if (stop) { await stop(); stop = undefined }
      await isolated.end()
    }
  } finally {
    database.query = original.query; database.execute = original.execute
    database.getConnection = original.getConnection; config.database.name = original.name
    if (key && redisClient.isReady) await redisClient.del([key, key + ':revision'])
    if (redisClient.isOpen) await redisClient.quit()
    if (created) await original.query.call(database, 'DROP DATABASE `' + schema + '`')
    await pool.end()
    await database.end()
  }
})
