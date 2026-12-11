import { readTestMigration } from './current-schema-helpers.mjs'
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
    await isolated.query('CREATE TABLE `SPU明细` (`款号` VARCHAR(255) COLLATE utf8mb4_0900_bin PRIMARY KEY,`产品类目` VARCHAR(255),`季节` VARCHAR(64),`上新日期` DATE)')
    database.query = isolated.query.bind(isolated)
    database.execute = isolated.execute.bind(isolated)
    database.getConnection = isolated.getConnection.bind(isolated)
    try {
      for (const file of ['013_create_product_main_images.sql', '014_create_promotion_table.sql',
        '015_add_product_main_images_updated_at.sql', '016_add_promotion_updated_at.sql',
        '017_create_operations_main_table.sql', '018_promotion_full_row_identity.sql',
        '040_create_taobao_diagnosis_jobs.sql', '041_create_taobao_diagnosis_results.sql',
        '085_create_operations_product_info.sql', '087_add_operations_product_designer.sql', '088_add_operations_product_cooperation_level.sql']) {
        await isolated.query(await readTestMigration(new URL('../migrations/' + file, import.meta.url), 'utf8'))
      }
      await isolated.query("INSERT INTO `参谋数据` (`商品ID`,`统计日期`,`货号`,`支付金额`) VALUES ('123','2026-11-26','A',100)")
      await isolated.query("INSERT INTO `运营商品信息` (`商品ID`) VALUES ('123')")
      await isolated.query('CREATE TABLE `诊断数据` (`商品ID` VARCHAR(128) NOT NULL PRIMARY KEY)')
      await isolated.query(await readTestMigration(new URL('../migrations/042_add_summary_promotion_fields.sql', import.meta.url), 'utf8'))
      await isolated.query(await readTestMigration(new URL('../migrations/044_add_summary_cooperation_level.sql', import.meta.url), 'utf8'))
      for (const file of ['045_initialize_crowd_bags.sql', '046_crowd_bag_on_insert.sql', '047_crowd_bag_on_plan_change.sql']) {
        await isolated.query(await readTestMigration(new URL('../migrations/' + file, import.meta.url), 'utf8'))
      }
      await migrateSummaryDiagnosis(isolated)
      config.database.name = schema
      const runtime = await import('../dist/taobao-cache.js?test=' + randomUUID())
      const namespace = createHash('sha256').update(JSON.stringify([config.database.host,config.database.port,schema])).digest('hex').slice(0,24)
      key = `operations:taobao:${namespace}:dashboard:v15`
      await redisClient.connect()
      stop = runtime.startTaobaoCache()
      await runtime.taobaoCache.refresh()
      const store = createRedisCacheStore(redisClient, key)
      assert.equal((await store.read()).data.products[0].sales.d7.revenue, 100)
      const operations = Array(26).fill(null)
      operations[0] = '2026-11-26'; operations[1] = '123'; operations[3] = 'A'; operations[16] = '200'
      await importOperations({ rows: [operations], skippedRows: 0 })
      await importProductImages({ rows: [{ styleCode: 'A', arrivalDate: '2026-11-20', productCategory: '毛衣', season: '冬季' }], skippedRows: 0 })
      const promotion = Array(22).fill(null)
      promotion[0] = '2026-11-26'; promotion[1] = '人群推广'; promotion[2] = '人群主推'; promotion[3] = '123'; promotion[4] = '10'; promotion[21] = '50'
      await importPromotion({ rows: [promotion], skippedRows: 0 })
      let automatic
      const deadline = Date.now() + 5000
      do {
        automatic = await store.read()
        if (automatic?.data.products[0].sales.d7.revenue === 200 && automatic?.data.products[0].promotions.d7.crowd.spend === 10) break
        await new Promise(resolve => setTimeout(resolve, 25))
      } while (Date.now() < deadline)
      assert.equal(automatic.data.products[0].sales.d7.revenue, 200, 'upload commit updates Redis before a page request or shutdown')
      assert.equal(automatic.data.products[0].promotions.d7.crowd.spend, 10)
      await stop(); stop = undefined
      const saved = await store.read()
      assert.equal(saved.data.products[0].sales.d7.revenue, 200)
      assert.equal(saved.data.products[0].imageUrl, null)
      assert.equal(saved.data.products[0].promotions.d7.crowd.spend, 10)
      assert.equal(await redisClient.ttl(key), -1)
      assert.equal(await redisClient.get(key + ':revision'), '2')
      await isolated.query("UPDATE `参谋数据` SET `支付金额` = 300, `更新时间` = `更新时间` WHERE `商品ID` = '123'")
      const manual = await runtime.refreshTaobaoDashboard()
      assert.equal(manual.products[0].sales.d7.revenue, 300)
      assert.equal((await store.read()).data.products[0].sales.d7.revenue, 300)
      assert.equal(await redisClient.get(key + ':revision'), '3')
      await isolated.query('INSERT INTO `诊断数据` (`商品ID`,`人群调整`,`关键词调整`,`人群诊断`,`关键词诊断`) VALUES (?, ?, ?, ?, ?)',
        ['123', '🤎优化价格', '💚增加预算', '飞书人群诊断\n保留原文', '飞书关键词诊断'])
      const fromSummary = await runtime.refreshTaobaoDashboard()
      const expected = { crowdAdjustment: '🤎优化价格', keywordAdjustment: '💚增加预算',
        crowdDiagnosis: '飞书人群诊断\n保留原文', keywordDiagnosis: '飞书关键词诊断' }
      for (const [field, value] of Object.entries(expected)) {
        assert.equal(fromSummary.products[0][field], value)
        assert.equal((await store.read()).data.products[0][field], value)
      }
      await isolated.query("UPDATE `诊断数据` SET `人群计划`='人群测款' WHERE `商品ID`='123'")
      const planChanged = await runtime.taobaoCache.refresh()
      assert.equal(planChanged.products[0].crowdBag, '钱袋1:新品测款', 'a real plan change invalidates the cache without a force refresh')
      assert.equal((await store.read()).data.products[0].crowdBag, '钱袋1:新品测款')
      for (const [field, value] of Object.entries(expected)) assert.equal(planChanged.products[0][field], value)
      await isolated.query("UPDATE `诊断数据` SET `人群钱袋`='钱袋5:品类主推' WHERE `商品ID`='123'")
      assert.equal((await runtime.taobaoCache.refresh()).products[0].crowdBag, '钱袋1:新品测款')
      assert.equal((await diagnosisJobs(isolated)).filter(job => job.status === 'completed').length, 0)
      // A rule saved by another process invalidates this generation without an import or forced refresh.
      await isolated.query(await readTestMigration(new URL('../migrations/064_create_operations_rule_settings.sql', import.meta.url), 'utf8'))
      const beforeRules = await runtime.taobaoCache.refresh()
      assert.equal(beforeRules.products[0].level, null, 'missing Taobao category cannot borrow the SPU category for grading')
      await isolated.query('INSERT INTO 运营规则设置 (version,rules) VALUES (1,?)', [JSON.stringify({productLevel:{low:0,middle:100,high:200}})])
      const regraded = await runtime.taobaoCache.refresh()
      assert.notStrictEqual(regraded, beforeRules, 'the configured rule version still invalidates the cached generation')
      assert.equal(regraded.products[0].level, null)
      assert.equal((await store.read()).data.products[0].level, null)
      await isolated.query("UPDATE `运营商品信息` SET `货号`='GALLERY-A', `图片`='https://example.com/gallery.jpg', `SPU运营状态`='在售', `季节`='冬季', `淘宝类目`='毛衣', `一口价`=188.80, `上新日期`='2026-11-20' WHERE `商品ID`='123'")
      const metadataChanged = await runtime.taobaoCache.refresh()
      assert.equal(metadataChanged.products[0].productNo, 'GALLERY-A')
      assert.equal(metadataChanged.products[0].imageUrl, 'https://example.com/gallery.jpg')
      assert.equal(metadataChanged.products[0].spuOperationStatus, '在售')
      assert.equal(metadataChanged.products[0].fixedPrice, 188.8)
      assert.equal(metadataChanged.products[0].arrivalDate, '2026-11-20')
      assert.equal(metadataChanged.products[0].sales.d7.revenue, 300)
      assert.equal(metadataChanged.products[0].sales.new7.revenue, 300)
      await isolated.query("UPDATE `运营商品信息` SET `设计师`='于琪' WHERE `商品ID`='123'")
      const designerChanged = await runtime.taobaoCache.refresh()
      assert.equal(designerChanged.products[0].designer, '于琪', 'designer alone invalidates cached data without forced refresh')
      assert.equal((await store.read()).data.products[0].designer, '于琪')
      await isolated.query("UPDATE `运营商品信息` SET `设计师`=NULL WHERE `商品ID`='123'")
      assert.equal((await runtime.taobaoCache.refresh()).products[0].designer, null, 'cleared owner stays empty')
      assert.equal((await isolated.query("SHOW COLUMNS FROM `诊断数据` LIKE '合作等级'"))[0].length, 0)
      await isolated.query("UPDATE `运营商品信息` SET `合作级别`='主推' WHERE `商品ID`='123'")
      const cooperationChanged = await runtime.taobaoCache.refresh()
      assert.equal(cooperationChanged.products[0].cooperationLevel, '主推', 'gallery reads maintained cooperation, not diagnosis labels')
      assert.equal(cooperationChanged.products[0].operation.cooperationLevel, '主推')
      assert.equal((await store.read()).data.products[0].cooperationLevel, '主推')
      await isolated.query("UPDATE `运营商品信息` SET `合作级别`='次推' WHERE `商品ID`='123'")
      assert.equal((await runtime.taobaoCache.refresh()).products[0].cooperationLevel, '次推', 'cooperation edits invalidate the cache')
      await isolated.query("UPDATE `运营商品信息` SET `合作级别`=NULL WHERE `商品ID`='123'")
      assert.equal((await runtime.taobaoCache.refresh()).products[0].cooperationLevel, null, 'empty source does not borrow diagnosis cooperation')
      await isolated.query("UPDATE `运营商品信息` SET `货号`=NULL, `图片`=NULL, `SPU运营状态`=NULL, `季节`=NULL, `淘宝类目`=NULL, `一口价`=NULL, `上新日期`=NULL WHERE `商品ID`='123'")
      const clearedMetadata = await runtime.taobaoCache.refresh()
      assert.equal(clearedMetadata.products[0].productNo, null)
      assert.equal(clearedMetadata.products[0].imageUrl, null)
      assert.equal(clearedMetadata.products[0].sales.new7.revenue, null)
      await isolated.query("INSERT INTO `运营商品信息` (`商品ID`,`货号`) VALUES ('456','GALLERY-ONLY')")
      assert.equal((await runtime.taobaoCache.refresh()).products.length, 2)
      await isolated.query("DELETE FROM `运营商品信息` WHERE `商品ID`='123'")
      const removed = await runtime.taobaoCache.refresh()
      assert.deepEqual(removed.products.map(product => product.id), ['456'])
      assert.equal(removed.products[0].productNo, 'GALLERY-ONLY')
      assert.equal(removed.products[0].sales.d7.revenue, null)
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
