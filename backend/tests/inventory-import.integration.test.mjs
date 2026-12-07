import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { createPool } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { importInventory, parseInventoryFile } from '../dist/inventory-import.js'
import { readTestMigration } from './current-schema-helpers.mjs'
import { onInventoryImported } from '../dist/taobao-source-events.js'

after(() => database.end())
const csv = rows => Buffer.from(rows.map(row => row.map(v => String(v ?? '')).join(',')).join('\r\n'))
test('inventory spreadsheet updates preserve omitted fields, append styles and commit stopped batches in isolated MySQL', {
  skip: process.env.RUN_MYSQL_INVENTORY_TESTS !== '1',
}, async t => {
  const schema = 'inventory_upload_test_' + randomUUID().replaceAll('-', '')
  assert.match(schema, /^inventory_upload_test_[a-f0-9]{32}$/)
  const admin = createPool({ host: config.database.host, port: config.database.port, user: config.database.user, password: config.database.password })
  let pool, created = false
  let notifications = 0
  const unsubscribe = onInventoryImported(() => { notifications++ })
  try {
    await admin.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4'); created = true
    pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user, password: config.database.password, database: schema, charset: 'utf8mb4' })
    await pool.query('CREATE TABLE `库存下单批次` (id INT PRIMARY KEY,revision BIGINT NOT NULL)')
    await pool.query('INSERT INTO `库存下单批次` VALUES (1,0)')
    for (const file of ['013_create_product_main_images.sql', '015_add_product_main_images_updated_at.sql', '073_add_product_style_number.sql',
      '074_allow_style_only_product_information.sql', '051_create_product_inventory_table.sql', '053_inventory_source_modified.sql', '075_drop_unused_inventory_warehouses.sql']) {
      await pool.query(await readTestMigration(new URL('../migrations/' + file, import.meta.url)))
    }
    for (const sql of (await readTestMigration(new URL('../migrations/084_scope_spu_details.sql', import.meta.url))).split(';').map(x => x.trim()).filter(Boolean)) await pool.query(sql)
    await pool.query("INSERT INTO `商品库存` (`商品编码`,`款式编码`,`实际库存数`,`颜色`,`修改时间`,`库存更新时间`) VALUES ('00001','OLD',10,'保留颜色','2026-11-01 08:00:00','2026-11-01 09:00:00'),('untouched','KEEP',3,'原始',NULL,NULL)")
    const file = csv([['商品编码', '款式编码', '实际库存数', '销退在途数', '7天销量'], ['00001', 'OLD', -2, 1.25, 0], ['NEW-001', 'NEW', 5, 0, 7]])
    await t.test('upsert is keyed by exact SKU and does not erase unprovided columns or absent products', async () => {
      const result = await importInventory(parseInventoryFile(file, '库存.csv'), undefined, undefined, pool)
      assert.equal(result.uploadedRows, 1); assert.equal(result.updatedRows, 1); assert.equal(result.duplicateRows, 0)
      assert.equal(notifications, 1)
      const [saved] = await pool.query("SELECT `商品编码`,`颜色`,`实际库存数`,`销退在途数`,`7天销量`,DATE_FORMAT(`修改时间`,'%Y-%m-%d %H:%i:%s') AS modified,DATE_FORMAT(`库存更新时间`,'%Y-%m-%d %H:%i:%s') AS stockModified FROM 商品库存 ORDER BY 商品编码")
      assert.equal(saved.length, 3)
      const old = saved.find(row => row.商品编码 === '00001')
      assert.equal(old.实际库存数, -2); assert.equal(old.销退在途数, '1.2500'); assert.equal(old['7天销量'], 0)
      assert.equal(old.颜色, '保留颜色'); assert.equal(old.modified, '2026-11-01 08:00:00'); assert.equal(old.stockModified, '2026-11-01 09:00:00')
      assert.equal(saved.find(row => row.商品编码 === 'untouched').实际库存数, 3)
      const [styles] = await pool.query('SELECT 款号,产品类目,季节,上新日期 FROM SPU明细 ORDER BY 款号')
      assert.deepEqual(styles.map(row => row.款号), ['KEEP', 'NEW', 'OLD'])
      assert.ok(styles.every(row => row.产品类目 === null && row.季节 === null && row.上新日期 === null))
    })
    await t.test('repeated uploads are counted as duplicates and do not create duplicate styles', async () => {
      const result = await importInventory(parseInventoryFile(file, '库存.csv'), undefined, undefined, pool)
      assert.equal(result.uploadedRows, 0); assert.equal(result.updatedRows, 0); assert.equal(result.duplicateRows, 2)
      assert.equal(notifications, 1, 'identical uploads must not invalidate inventory cache')
      assert.equal((await pool.query('SELECT COUNT(*) AS n FROM SPU明细'))[0][0].n, 3)
    })
    await t.test('explicit blank clears only the supplied field, while timestamp precision remains exact', async () => {
      const parsed = parseInventoryFile(csv([['商品编码', '颜色', '修改时间'], ['00001', '', '2026-12-03 10:00:00.123']]), '库存.csv')
      assert.equal((await importInventory(parsed, undefined, undefined, pool)).updatedRows, 1)
      const [rows] = await pool.query("SELECT 颜色,实际库存数,DATE_FORMAT(修改时间,'%Y-%m-%d %H:%i:%s.%f') AS modified FROM 商品库存 WHERE 商品编码='00001'")
      assert.equal(rows[0].颜色, null); assert.equal(rows[0].实际库存数, -2); assert.equal(rows[0].modified, '2026-12-03 10:00:00.123000')
      assert.equal((await importInventory(parsed, undefined, undefined, pool)).duplicateRows, 1)
      assert.equal(notifications, 2)
    })
    await t.test('stopping retains the completed 250-row chunk and excludes all later rows', async () => {
      let checks = 0, finished
      const control = { shouldStop: async () => ++checks > 1,
        finish: async (_connection, processed, total, stopped) => { finished = { processed, total, stopped } } }
      const rows = Array.from({ length: 260 }, (_, i) => ['STOP-' + i, 1])
      const parsed = parseInventoryFile(csv([['商品编码', '实际库存数'], ...rows]), '库存.csv')
      const result = await importInventory(parsed, undefined, control, pool)
      assert.equal(result.stopped, true); assert.equal(result.rows, 250)
      assert.equal(notifications, 3, 'committed stopped batches must invalidate inventory cache')
      assert.deepEqual(finished, { processed: 250, total: 260, stopped: true })
      assert.equal((await pool.query("SELECT COUNT(*) AS n FROM 商品库存 WHERE 商品编码 LIKE 'STOP-%'"))[0][0].n, 250)
      assert.equal((await pool.query("SELECT 实际库存数 FROM 商品库存 WHERE 商品编码='00001'"))[0][0].实际库存数, -2)
    })
    await t.test('later batch SQL failure rolls back all rows from that upload', async () => {
      await pool.query("CREATE TRIGGER fail_inventory_upload BEFORE INSERT ON 商品库存 FOR EACH ROW BEGIN IF NEW.商品编码='ROLLFAIL' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test failure'; END IF; END")
      try {
        const rows = Array.from({ length: 250 }, (_, i) => ['ROLL-' + i, 5]); rows.push(['ROLLFAIL', 1])
        await assert.rejects(importInventory(parseInventoryFile(csv([['商品编码', '实际库存数'], ...rows]), '库存.csv'), undefined, undefined, pool), /test failure/)
        assert.equal((await pool.query("SELECT COUNT(*) AS n FROM 商品库存 WHERE 商品编码 LIKE 'ROLL%'"))[0][0].n, 0)
        assert.equal(notifications, 3, 'rolled back writes must not invalidate inventory cache')
      } finally { await pool.query('DROP TRIGGER fail_inventory_upload') }
    })
    await t.test('style append and inventory import roll back together if product information rejects an insert', async () => {
      await pool.query("CREATE TRIGGER fail_style_append BEFORE INSERT ON SPU明细 FOR EACH ROW BEGIN IF NEW.款号='BROKEN' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='style failure'; END IF; END")
      try {
        const parsed = parseInventoryFile(csv([['商品编码', '款式编码'], ['BROKEN-SKU', 'BROKEN']]), '库存.csv')
        await assert.rejects(importInventory(parsed, undefined, undefined, pool), /style failure/)
        assert.equal((await pool.query("SELECT COUNT(*) AS n FROM 商品库存 WHERE 商品编码='BROKEN-SKU'"))[0][0].n, 0)
        assert.equal(notifications, 3)
      } finally { await pool.query('DROP TRIGGER fail_style_append') }
    })
  } finally {
    unsubscribe()
    if (pool) await pool.end()
    if (created) await admin.query('DROP DATABASE `' + schema + '`')
    await admin.end()
  }
})
