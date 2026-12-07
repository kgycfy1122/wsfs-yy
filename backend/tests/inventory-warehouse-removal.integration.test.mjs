import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { database } from '../dist/db.js'
import { readTestMigration } from './current-schema-helpers.mjs'

after(() => database.end())

test('warehouse removal drops only the five selected columns and preserves other inventory data', {
  skip: process.env.RUN_MYSQL_INVENTORY_TESTS !== '1',
}, async () => {
  const connection = await database.getConnection()
  const removed = ['广州叛逆家服饰有限公司退件报废仓', '返修待质检', '样衣管理', '错版仓', '仓库生产版衣仓']
  try {
    const ddl = await readTestMigration(new URL('../migrations/051_create_product_inventory_table.sql', import.meta.url))
    await connection.query(ddl.replace('CREATE TABLE IF NOT EXISTS', 'CREATE TEMPORARY TABLE'))
    await connection.query("INSERT INTO `商品库存` (`商品编码`,`款式编码`,`实际库存数`,`销退在途数`,`广州叛逆家服饰有限公司退件报废仓`,`返修待质检`,`样衣管理`,`错版仓`,`仓库生产版衣仓`) VALUES ('001','Style',10,135,1,2,3,4,5),('002','Style',NULL,NULL,NULL,NULL,NULL,NULL,NULL)")
    const [before] = await connection.query('SELECT * FROM `商品库存` ORDER BY `商品编码`')
    const expected = before.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => !removed.includes(key))))
    await connection.query(await readTestMigration(new URL('../migrations/075_drop_unused_inventory_warehouses.sql', import.meta.url)))
    const [columns] = await connection.query('SHOW COLUMNS FROM `商品库存`')
    assert.equal(columns.length, 44)
    assert.ok(removed.every(name => !columns.some(column => column.Field === name)))
    const [after] = await connection.query('SELECT * FROM `商品库存` ORDER BY `商品编码`')
    assert.deepEqual(after, expected)
    assert.equal(after[0].销退在途数, '135.0000')
  } finally {
    await connection.query('DROP TEMPORARY TABLE IF EXISTS `商品库存`')
    connection.release()
  }
})
