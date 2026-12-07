import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { database } from '../dist/db.js'
import { readCachedInventoryOverview, startInventoryCache } from '../dist/inventory-cache.js'
import { notifyInventoryImported, notifyOperationsImported } from '../dist/taobao-source-events.js'

after(async () => { await database.end() })

test('inventory overview caches both bases and updates after imports or an explicit refresh without touching business data', {
  skip: process.env.RUN_MYSQL_INVENTORY_TESTS !== '1',
}, async t => {
  const connection = await database.getConnection()
  const originalQuery = database.query
  let queries = 0, stop
  try {
    const [definition] = await connection.query('SHOW CREATE TABLE `商品库存`')
    await connection.query(definition[0]['Create Table'].replace(/^CREATE TABLE /, 'CREATE TEMPORARY TABLE '))
    await connection.query('CREATE TEMPORARY TABLE `参谋数据` (`统计日期` DATE,`货号` VARCHAR(255),`支付件数` BIGINT,`支付金额` DECIMAL(18,2),`成功退款金额` DECIMAL(18,2), KEY idx_operations_date_product (`统计日期`))')
    await connection.query('INSERT INTO `商品库存` (`商品编码`,`款式编码`,`实际库存数`,`建议采购数`) VALUES ?', [[
      ['cache-A', 'A', 0, 0], ['cache-B', 'B', 0, 0], ['cache-S', 'S', 0, 0],
    ]])
    await connection.query('INSERT INTO `参谋数据` (`统计日期`,`货号`,`支付件数`) VALUES ?', [[
      ['2026-12-02', 'A', 1], ['2026-12-02', 'B', 1], ['2026-12-02', 'S', 35],
    ]])
    database.query = async (...args) => { queries++; return connection.query(...args) }
    stop = startInventoryCache()

    await t.test('one aggregate builds both bases and rounds each style before summing', async () => {
      const daily = await readCachedInventoryOverview('daily')
      assert.equal(daily.replenishment.replenishmentUnits.value, 62)
      assert.equal(daily.replenishmentByBasis.promotion.replenishmentUnits.value, 92)
      assert.equal(daily.replenishment.replenishmentStyles.value, 3)
      const before = queries
      const promotion = await readCachedInventoryOverview('promotion')
      assert.equal(promotion.replenishmentBasis, 'promotion')
      assert.equal(promotion.replenishment.replenishmentUnits.value, 92)
      assert.equal(queries, before, 'cached visits and basis switches must not aggregate SQL again')
    })
    await t.test('Taobao uploads invalidate the previous revision immediately', async () => {
      await connection.query('UPDATE `参谋数据` SET `支付件数`=350 WHERE `货号`=\'S\'')
      notifyOperationsImported()
      assert.equal((await readCachedInventoryOverview('daily')).replenishment.replenishmentUnits.value, 1002)
    })
    await t.test('inventory uploads rebuild the cached calculations for both bases', async () => {
      await connection.query('UPDATE `商品库存` SET `实际库存数`=10 WHERE `商品编码`=\'cache-S\'')
      notifyInventoryImported()
      const result = await readCachedInventoryOverview('promotion')
      assert.equal(result.replenishment.replenishmentUnits.value, 1492)
      assert.equal(result.replenishmentByBasis.daily.replenishmentUnits.value, 992)
    })
    await t.test('refresh bypasses cache and concurrent refreshes share a single rebuild', async () => {
      await connection.query('UPDATE `商品库存` SET `实际库存数`=20 WHERE `商品编码`=\'cache-S\'')
      const before = queries
      const results = await Promise.all(Array.from({ length: 5 }, () => readCachedInventoryOverview('daily', true)))
      assert.ok(results.every(result => result.replenishment.replenishmentUnits.value === 982))
      assert.equal(queries - before, 5)
    })
  } finally {
    await stop?.()
    database.query = originalQuery
    await connection.query('DROP TEMPORARY TABLE IF EXISTS `参谋数据`')
    await connection.query('DROP TEMPORARY TABLE IF EXISTS `商品库存`')
    connection.release()
  }
})
