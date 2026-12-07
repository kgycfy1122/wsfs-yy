import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { database } from '../dist/db.js'
import { readInventoryOverview } from '../dist/inventory-overview.js'

after(async () => { await database.end() })

test('inventory overview aggregates real SQL without treating missing stock as zero', {
  skip: process.env.RUN_MYSQL_INVENTORY_TESTS !== '1',
}, async t => {
  const connection = await database.getConnection()
  const prefix = `overview-test-${randomUUID()}-`
  try {
    // 临时表仅对本测试连接可见，不修改业务表及其数据。
    const [definitions] = await connection.query('SHOW CREATE TABLE `商品库存`')
    const definition = definitions[0]['Create Table']
    assert.match(definition, /^CREATE TABLE `商品库存`/)
    await connection.query(definition.replace(/^CREATE TABLE /, 'CREATE TEMPORARY TABLE '))
    await connection.query('CREATE TEMPORARY TABLE `参谋数据` (`统计日期` DATE,`货号` VARCHAR(255),`支付件数` BIGINT,`支付金额` DECIMAL(18,2),`成功退款金额` DECIMAL(18,2), KEY idx_operations_date_product (`统计日期`))')
    await t.test('empty source has zero records but null stock and sales totals', async () => {
      const result = await readInventoryOverview(connection)
      assert.equal(result.source.skuCount, 0)
      assert.equal(result.source.styleCount, 0)
      assert.equal(result.source.updatedAt, null)
      assert.equal(result.replenishment.matchedStyles.value, 0)
      assert.equal(result.replenishment.matchedStyles.populatedRows, 0)
      for (const metric of [...Object.values(result.stock), ...Object.entries(result.replenishment).filter(([key]) => key !== 'matchedStyles').map(([, metric]) => metric)]) {
        assert.equal(metric.value, null)
      }
    })

    await connection.query(`INSERT INTO \`商品库存\`
      (\`商品编码\`,\`款式编码\`,\`实际库存数\`,\`订单占有数\`,\`采购在途数\`,\`销退在途数\`,\`进货仓库存\`,\`建议采购数\`,\`7天销量\`,\`库存更新时间\`)
      VALUES (?, 'A', 10, 2, 5, 1.25, 3, 4, 10, '2026-11-30 08:30:00'),
        (?, 'A', -2, 0, NULL, NULL, 0, 0, 0, NULL),
        (?, 'B', 0, 0, 0, 0, NULL, 3, 5, NULL),
        (?, 'b', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
        (?, '0001', 0, 0, 0, 0, 0, NULL, NULL, NULL)`,
    [1, 2, 3, 4, 5].map(index => prefix + index))

    await t.test('negative stock, zero, decimals, style grouping and coverage remain distinct', async () => {
      const result = await readInventoryOverview(connection)
      assert.deepEqual({ skus: result.source.skuCount, styles: result.source.styleCount, stocked: result.source.inventorySkuCount },
        { skus: 5, styles: 4, stocked: 4 })
      assert.equal(result.source.stockUpdatedAt, '2026-11-30 08:30:00')
      assert.equal(result.stock.actualStock.value, 8)
      assert.equal(result.stock.actualStock.populatedRows, 4)
      assert.equal(result.stock.orderOccupied.value, 2)
      assert.equal(result.stock.purchaseInTransit.value, 5)
      assert.equal(result.stock.returnInTransit.value, 1.25)
      assert.equal(result.stock.incomingStock.value, 3)
      assert.equal(result.replenishment.replenishmentUnits.value, null)
      assert.equal(result.replenishment.outOfStockStyles.value, 2)
      assert.equal(result.replenishment.replenishmentStyles.value, null)
      assert.match(result.replenishment.replenishmentStyles.reason, /暂无淘宝销量/)
      assert.equal(result.replenishment.salesLast7Days.value, 15)
      assert.equal(result.stock.theoreticalStock.value, 15.25)
      assert.equal(result.stock.theoreticalStock.populatedRows, 4)
      assert.equal(result.replenishment.matchedStyles.value, 4)
      assert.equal(result.replenishment.matchedStyles.populatedRows, 5)
    })

    await t.test('theoretical stock includes return warehouse independently and treats missing inputs as zero', async () => {
      await connection.query('UPDATE `商品库存` SET `销退仓库存`=7 WHERE `商品编码`=?', [prefix + '1'])
      const result = await readInventoryOverview(connection)
      assert.equal(result.stock.theoreticalStock.value, 22.25)
      assert.equal(result.stock.returnInTransit.value, 1.25)
      assert.equal(result.stock.actualStock.value, 8)
    })

    await t.test('missing style prevents an incomplete out-of-stock style count', async () => {
      await connection.query('INSERT INTO `商品库存` (`商品编码`,`建议采购数`) VALUES (?,2)', [prefix + '6'])
      const result = await readInventoryOverview(connection)
      assert.equal(result.replenishment.replenishmentUnits.value, null)
      assert.equal(result.replenishment.outOfStockStyles.value, null)
      assert.match(result.replenishment.outOfStockStyles.reason, /缺少款式编码/)
    })

    await t.test('SPUs exclude blank codes, trim outer spaces and retain leading zeros and case', async () => {
      await connection.query('INSERT INTO `商品库存` (`商品编码`,`款式编码`) VALUES ?', [[[prefix + 'blank', '   '], [prefix + 'duplicate', ' A '], [prefix + 'leading-zero', '00001']]])
      const result = await readInventoryOverview(connection)
      assert.equal(result.replenishment.matchedStyles.value, 5)
      assert.equal(result.replenishment.matchedStyles.populatedRows, 7)
      assert.equal(result.replenishment.salesLast7Days.value, 15)
    })

    await t.test('out-of-stock styles require a positive recommendation and deduplicate positive SKUs by trimmed style', async () => {
      await connection.query('DELETE FROM `商品库存`')
      await connection.query('INSERT INTO `商品库存` (`商品编码`,`款式编码`,`建议采购数`) VALUES ?', [[
        [prefix + 'a1', 'A', 4], [prefix + 'a2', 'A', 3], [prefix + 'a3', ' A ', 2],
        [prefix + 'b1', 'B', 0], [prefix + 'c1', 'C', -2], [prefix + 'd1', 'D', null],
      ]])
      const result = await readInventoryOverview(connection)
      assert.equal(result.replenishment.outOfStockStyles.value, 1)
      assert.equal(result.replenishment.replenishmentStyles.value, null)
    })

    await t.test('explicit zero remains zero and unsafe totals are rejected', async () => {
      await connection.query('DELETE FROM `商品库存`')
      await connection.query('INSERT INTO `商品库存` (`商品编码`,`款式编码`,`实际库存数`,`建议采购数`,`7天销量`) VALUES (?,\'zero\',0,0,0)', [prefix + 'zero'])
      const result = await readInventoryOverview(connection)
      assert.equal(result.stock.actualStock.value, 0)
      assert.equal(result.stock.theoreticalStock.value, 0)
      assert.equal(result.replenishment.replenishmentUnits.value, null)
      assert.equal(result.replenishment.outOfStockStyles.value, 0)
      assert.equal(result.replenishment.replenishmentStyles.value, null)
      assert.equal(result.replenishment.salesLast7Days.value, 0)
      assert.equal(result.stock.orderOccupied.value, null)
      assert.equal(result.replenishment.matchedStyles.value, 1)
      await connection.query('UPDATE `商品库存` SET `7天销量`=NULL')
      assert.equal((await readInventoryOverview(connection)).replenishment.salesLast7Days.value, null)
      await connection.query('UPDATE `商品库存` SET `实际库存数`=-2,`订单占有数`=5,`销退仓库存`=1')
      assert.equal((await readInventoryOverview(connection)).stock.theoreticalStock.value, -6)
      await connection.query('UPDATE `商品库存` SET `实际库存数`=9223372036854775807')
      await assert.rejects(readInventoryOverview(connection), /超出安全范围/)
    })

    const [original] = await database.query('SELECT COUNT(*) AS fixtures FROM `商品库存` WHERE `商品编码` LIKE ?', [prefix + '%'])
    assert.equal(original[0].fixtures, 0)
  } finally {
    await connection.query('DROP TEMPORARY TABLE IF EXISTS `参谋数据`')
    await connection.query('DROP TEMPORARY TABLE IF EXISTS `商品库存`')
    connection.release()
  }
})
