import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createPool } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { createInventorySync } from '../dist/jushuitan-inventory-sync.js'

after(async () => { await database.end() })

test('inventory sync persists atomic checkpoints, daily timing, SKU mapping and recovery in isolated MySQL', {
  skip: process.env.RUN_MYSQL_JUSHUITAN_TESTS !== '1',
}, async t => {
  const schema = 'operations_jst_test_' + randomUUID().replaceAll('-', '')
  assert.match(schema, /^operations_jst_test_[a-f0-9]{32}$/)
  let pool, created = false
  const admin = createPool({ host: config.database.host, port: config.database.port, user: config.database.user, password: config.database.password })
  try {
    await admin.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci'); created = true
    pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user,
      password: config.database.password, database: schema, charset: 'utf8mb4', connectionLimit: 5 })
    for (const file of ['051_create_product_inventory_table.sql', '052_create_jushuitan_sync_state.sql',
      '053_inventory_source_modified.sql', '054_backfill_inventory_source_modified.sql']) {
      await pool.query(await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    }
    let clock = new Date('2026-11-30T01:00:00Z')
    const products = [
      { autoid: 1, sku_id: '00001', i_id: 'A', name: '商品一', properties_value: '黑色;M', pic: 'https://example.com/1.jpg', modified: '2026-11-29 09:00:00' },
      { autoid: 2, sku_id: '123456789012345678', i_id: 'A', name: '商品二', modified: '2026-11-29 10:00:00' },
    ]
    let inventory = [
      { sku_id: '00001', qty: 10, order_lock: 0, lock_qty: 0, ts: '9007199254740993', modified: '2026-11-30 08:00:00' },
      { sku_id: '123456789012345678', qty: -2, ts: '9007199254740994', modified: '2026-11-30 08:01:00' },
      { sku_id: 'orphan', qty: 3, ts: '9007199254740995', modified: '2026-11-30 08:02:00' },
    ]
    const requests = []
    let barrier
    const api = { async query(endpoint, biz) {
      requests.push({ endpoint, biz: structuredClone(biz) })
      if (barrier) { const current = barrier; barrier = undefined; await current }
      if (endpoint === '/open/sku/query') {
        const rows = products.filter(p => (!biz.modified_begin || p.modified >= biz.modified_begin && p.modified <= biz.modified_end)
          && (!biz.sku_ids || biz.sku_ids.split(',').includes(p.sku_id)))
          .slice().sort((a, b) => a.modified.localeCompare(b.modified) || a.autoid - b.autoid)
        return { datas: rows.slice((biz.page_index - 1) * biz.page_size, biz.page_index * biz.page_size),
          data_count: rows.length, has_next: rows.length > biz.page_index * biz.page_size }
      }
      return { inventorys: inventory.filter(row => BigInt(row.ts) > BigInt(biz.ts)).slice(0, 100), has_next: false, data_count: 0 }
    } }
    const options = { pool, api, lockName: schema, now: () => clock }
    const sync = createInventorySync(options)
    const rows = async () => (await pool.query('SELECT * FROM `商品库存表` ORDER BY `商品编码`'))[0]
    const checkpoint = async key => (await pool.execute('SELECT payload FROM jushuitan_sync_state WHERE sync_key=?', [key]))[0][0]?.payload

    await t.test('first registration schedules the next 08:30 and starts no API call early', async () => {
      assert.equal((await sync.run()).outcome, 'not_due')
      assert.equal(requests.length, 0)
      assert.equal((await sync.status()).daily.nextRunAt, '2026-12-01T00:30:00.000Z')
      clock = new Date('2026-12-01T00:29:59Z')
      assert.equal((await sync.run()).outcome, 'not_due')
    })
    await t.test('first due execution builds profiles then reads inventory until empty despite false has_next', async () => {
      clock = new Date('2026-12-01T00:30:00Z')
      const result = await sync.run()
      assert.equal(result.outcome, 'completed')
      const saved = await rows()
      assert.equal(saved.length, 2)
      assert.equal(saved[0].商品编码, '00001')
      assert.equal(saved[0].实际库存数, 10)
      assert.equal(saved[0].颜色, '黑色')
      assert.equal(saved[0].规格, 'M')
      assert.equal(saved[0].可用数, null)
      assert.equal(saved[1].商品编码, '123456789012345678')
      assert.equal(saved[1].实际库存数, -2)
      const [times] = await pool.query("SELECT DATE_FORMAT(`修改时间`,'%Y-%m-%d %H:%i:%s') AS productModified,DATE_FORMAT(`库存更新时间`,'%Y-%m-%d %H:%i:%s') AS stockModified FROM `商品库存表` WHERE `商品编码`='00001'")
      assert.equal(times[0].productModified, '2026-11-29 09:00:00')
      assert.equal(times[0].stockModified, '2026-11-30 08:00:00')
      const status = await sync.status()
      assert.equal(status.inventory.ts, '9007199254740995')
      assert.equal(status.unmatchedInventory, 1)
      assert.equal(status.daily.nextRunAt, '2026-12-02T00:30:00.000Z')
      assert.equal((await sync.run()).outcome, 'not_due')
    })
    await t.test('next day uses modified windows and the saved inventory cursor; omitted/manual fields survive', async () => {
      await pool.query("UPDATE `商品库存表` SET `可用数`=777 WHERE `商品编码`='00001'")
      const before = (await rows())[0].修改时间.getTime()
      requests.length = 0
      clock = new Date('2026-12-02T00:30:00Z')
      assert.equal((await sync.run()).outcome, 'completed')
      assert.ok(requests.filter(r => r.endpoint === '/open/sku/query').every(r => r.biz.modified_begin))
      assert.equal(requests.find(r => r.endpoint === '/open/inventory/query').biz.ts, '9007199254740995')
      assert.equal((await rows())[0].可用数, 777)
      assert.equal((await rows())[0].修改时间.getTime(), before, 'local writes do not replace the product-source modification time')
    })
    await t.test('page data and cursor roll back together if checkpoint persistence fails; retry resumes', async () => {
      inventory.push({ sku_id: '00001', qty: 18, ts: '9007199254740996', modified: '2026-12-02 08:30:00' })
      await pool.query("CREATE TRIGGER fail_jst_checkpoint BEFORE INSERT ON jushuitan_sync_state FOR EACH ROW BEGIN IF NEW.sync_key='inventory' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='checkpoint write failed'; END IF; END")
      try {
        assert.equal((await sync.run(true)).outcome, 'failed')
        assert.equal((await rows())[0].实际库存数, 10)
        assert.equal((await checkpoint('inventory')).ts, '9007199254740995')
      } finally { await pool.query('DROP TRIGGER fail_jst_checkpoint') }
      const restarted = createInventorySync(options)
      assert.equal((await restarted.run(true)).outcome, 'completed')
      assert.equal((await rows())[0].实际库存数, 18)
      assert.equal((await checkpoint('inventory')).ts, '9007199254740996')
    })
    await t.test('new master data recovers pending stock and stable IDs preserve row data when a SKU is renamed', async () => {
      products.push({ autoid: 3, sku_id: 'orphan', name: '补充资料', modified: '2026-12-03 08:00:00' })
      products[0] = { ...products[0], sku_id: '00001-new', modified: '2026-12-03 08:01:00' }
      clock = new Date('2026-12-03T00:30:00Z')
      assert.equal((await sync.run()).outcome, 'completed')
      const saved = await rows()
      assert.equal(saved.find(row => row.商品编码 === 'orphan').实际库存数, 3)
      assert.equal(saved.find(row => row.商品编码 === '00001-new').可用数, 777)
      assert.ok(!saved.some(row => row.商品编码 === '00001'))
      assert.equal((await sync.status()).unmatchedInventory, 0)
    })
    await t.test('multiple stock versions in one response retain the highest cursor even when records arrive out of order', async () => {
      inventory.push(
        { sku_id: '00001-new', qty: 25, ts: '9007199254740998', modified: '2026-12-03 08:03:00' },
        { sku_id: '00001-new', qty: 20, ts: '9007199254740997', modified: '2026-12-03 08:02:00' },
      )
      assert.equal((await sync.run(true)).outcome, 'completed')
      assert.equal((await rows()).find(row => row.商品编码 === '00001-new').实际库存数, 25)
      assert.equal((await sync.status()).inventory.ts, '9007199254740998')
    })
    await t.test('a database lock prevents concurrent instances from running the same sync', async () => {
      let release
      barrier = new Promise(resolve => { release = resolve })
      const first = sync.run(true)
      try {
        for (let i = 0; i < 100; i++) {
          if ((await sync.status()).daily.status === 'running') break
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        assert.equal((await createInventorySync(options).run(true)).outcome, 'busy')
      } finally { release() }
      assert.equal((await first).outcome, 'completed')
    })
    await t.test('failures back off durably and stop automatic retries after three attempts that day', async () => {
      clock = new Date('2026-12-04T00:30:00Z')
      const failed = createInventorySync({ ...options, api: { async query() { throw new Error('simulated source failure') } } })
      const before = (await sync.status()).products.watermark
      assert.equal((await failed.run()).outcome, 'failed')
      assert.equal((await failed.status()).daily.nextRunAt, '2026-12-04T00:45:00.000Z')
      assert.equal((await failed.run()).outcome, 'not_due')
      clock = new Date('2026-12-04T00:45:00Z')
      assert.equal((await failed.run()).outcome, 'failed')
      clock = new Date('2026-12-04T01:00:00Z')
      assert.equal((await failed.run()).outcome, 'failed')
      assert.equal((await failed.status()).daily.nextRunAt, '2026-12-05T00:30:00.000Z')
      assert.equal((await failed.status()).products.watermark, before)
    })
    await t.test('a restart catches up an overdue persisted job once; cancellation keeps its resume point', async () => {
      clock = new Date('2026-12-06T00:30:00Z')
      assert.equal((await createInventorySync(options).run()).outcome, 'completed')
      assert.equal((await sync.run()).outcome, 'not_due')
      const before = (await sync.status()).inventory.ts
      assert.equal((await sync.run(true, AbortSignal.abort(new Error('shutdown')))).outcome, 'failed')
      assert.equal((await sync.status()).daily.status, 'interrupted')
      assert.equal((await sync.status()).inventory.ts, before)
      assert.equal((await createInventorySync(options).run()).outcome, 'completed')
    })
    await t.test('full listing continues by date at the page cap instead of requesting an invalid page', async () => {
      await pool.query('DELETE FROM `商品库存表`')
      await pool.query('DELETE FROM jushuitan_sync_state')
      products.splice(0, products.length, ...Array.from({ length: 201 }, (_, i) => ({ autoid: i + 1, sku_id: 'SKU' + i,
        name: '商品' + i, modified: '2026-11-30 08:' + String(Math.floor(i / 60)).padStart(2, '0') + ':' + String(i % 60).padStart(2, '0') })))
      inventory = []
      requests.length = 0
      const capped = createInventorySync({ ...options, pageLimit: 2 })
      assert.equal((await capped.run(true)).outcome, 'completed')
      assert.equal((await rows()).length, 201)
      assert.ok(requests.every(r => r.biz.page_index <= 2))
      assert.ok(requests.some(r => r.endpoint === '/open/sku/query' && r.biz.modified_begin))
    })
    await t.test('legacy local timestamps are backfilled exactly from source metadata and no longer auto-update', async () => {
      const [before] = await pool.query("SELECT `商品编码`,DATE_FORMAT(`修改时间`,'%Y-%m-%d %H:%i:%s') AS modified FROM `商品库存表` ORDER BY `商品编码`")
      await pool.query("UPDATE `商品库存表` SET `修改时间`='2026-11-30 23:59:59'")
      await pool.query("INSERT INTO `商品库存表` (`商品编码`,`修改时间`) VALUES ('unknown-source','2026-11-30 23:59:59')")
      for (const file of ['053_inventory_source_modified.sql', '054_backfill_inventory_source_modified.sql']) {
        await pool.query(await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'))
      }
      const [after] = await pool.query("SELECT `商品编码`,DATE_FORMAT(`修改时间`,'%Y-%m-%d %H:%i:%s') AS modified FROM `商品库存表` WHERE `商品编码`<>'unknown-source' ORDER BY `商品编码`")
      assert.deepEqual(after, before)
      const [unknown] = await pool.query("SELECT `修改时间` FROM `商品库存表` WHERE `商品编码`='unknown-source'")
      assert.equal(unknown[0].修改时间, null)
      const [column] = await pool.query("SELECT COLUMN_DEFAULT,EXTRA,IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='商品库存表' AND COLUMN_NAME='修改时间'")
      assert.equal(column[0].COLUMN_DEFAULT, null)
      assert.equal(column[0].EXTRA, '')
      assert.equal(column[0].IS_NULLABLE, 'YES')
    })
    await t.test('exact SKU repair fetches fresh source records without resetting the completed listing or fabricating missing products', async () => {
      const before = await checkpoint('products')
      products.push({ autoid: 900, sku_id: 'repair-0001', name: '补查商品', modified: '2026-11-30 14:00:00' })
      const result = await sync.reconcileSkus(['repair-0001', 'not-in-source'])
      assert.deepEqual(result, { outcome: 'completed', requested: 2, found: 1, missing: ['not-in-source'] })
      assert.deepEqual(await checkpoint('products'), before)
      const saved = (await rows()).find(row => row.商品编码 === 'repair-0001')
      assert.equal(saved.商品名称, '补查商品')
      const [time] = await pool.query("SELECT DATE_FORMAT(`修改时间`,'%Y-%m-%d %H:%i:%s') AS modified FROM `商品库存表` WHERE `商品编码`='repair-0001'")
      assert.equal(time[0].modified, '2026-11-30 14:00:00')
      assert.ok(!(await rows()).some(row => row.商品编码 === 'not-in-source'))
    })
  } finally {
    if (pool) await pool.end()
    if (created) {
      assert.match(schema, /^operations_jst_test_[a-f0-9]{32}$/)
      await admin.query('DROP DATABASE `' + schema + '`')
    }
    await admin.end()
  }
})
