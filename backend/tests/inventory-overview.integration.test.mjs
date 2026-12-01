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
    const [definitions] = await connection.query('SHOW CREATE TABLE `商品库存表`')
    const definition = definitions[0]['Create Table']
    assert.match(definition, /^CREATE TABLE `商品库存表`/)
    await connection.query(definition.replace(/^CREATE TABLE /, 'CREATE TEMPORARY TABLE '))
    await t.test('empty source has zero records but null stock and sales totals', async () => {
      const result = await readInventoryOverview(connection)
      assert.equal(result.source.skuCount, 0)
      assert.equal(result.source.styleCount, 0)
      assert.equal(result.source.updatedAt, null)
      for (const metric of [...Object.values(result.stock), ...Object.values(result.replenishment)]) {
        assert.equal(metric.value, null)
      }
    })

    await connection.query(`INSERT INTO \`商品库存表\`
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
      assert.equal(result.replenishment.replenishmentUnits.value, 7)
      assert.equal(result.replenishment.replenishmentStyles.value, 2)
      assert.equal(result.replenishment.salesLast7Days.value, 15)
      assert.equal(result.stock.theoreticalStock.value, null)
      assert.equal(result.replenishment.matchedStyles.value, null)
      assert.equal(result.replenishment.outOfStockStyles.value, null)
    })

    await t.test('missing style prevents an incomplete recommended-style count', async () => {
      await connection.query('INSERT INTO `商品库存表` (`商品编码`,`建议采购数`) VALUES (?,2)', [prefix + '6'])
      const result = await readInventoryOverview(connection)
      assert.equal(result.replenishment.replenishmentUnits.value, 9)
      assert.equal(result.replenishment.replenishmentStyles.value, null)
      assert.match(result.replenishment.replenishmentStyles.reason, /缺少款式编码/)
    })

    await t.test('explicit zero remains zero and unsafe totals are rejected', async () => {
      await connection.query('DELETE FROM `商品库存表`')
      await connection.query('INSERT INTO `商品库存表` (`商品编码`,`款式编码`,`实际库存数`,`建议采购数`,`7天销量`) VALUES (?,\'zero\',0,0,0)', [prefix + 'zero'])
      const result = await readInventoryOverview(connection)
      assert.equal(result.stock.actualStock.value, 0)
      assert.equal(result.replenishment.replenishmentUnits.value, 0)
      assert.equal(result.replenishment.replenishmentStyles.value, 0)
      assert.equal(result.replenishment.salesLast7Days.value, 0)
      assert.equal(result.stock.orderOccupied.value, null)
      await connection.query('UPDATE `商品库存表` SET `实际库存数`=9223372036854775807')
      await assert.rejects(readInventoryOverview(connection), /超出安全范围/)
    })

    const [original] = await database.query('SELECT COUNT(*) AS fixtures FROM `商品库存表` WHERE `商品编码` LIKE ?', [prefix + '%'])
    assert.equal(original[0].fixtures, 0)
  } finally {
    await connection.query('DROP TEMPORARY TABLE IF EXISTS `商品库存表`')
    connection.release()
  }
})
