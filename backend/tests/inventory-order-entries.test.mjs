import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createPool } from 'mysql2/promise'
import express from 'express'
import { database } from '../dist/db.js'
import { config } from '../dist/config.js'
import { validateInventoryOrderEntry, readInventoryOrderEntries } from '../dist/inventory-order-entries.js'
import { createInventoryRouter } from '../dist/routes/inventory.js'

after(async () => { await database.end() })

test('order entries accept zero, cleared values and remarks while rejecting computed fields and invalid quantities', () => {
  const body = { styleCode: ' 001 ', field: 'minimumOrder', previous: null, value: 0 }
  assert.deepEqual(validateInventoryOrderEntry(body), { ...body, styleCode: '001', value: '0' })
  assert.equal(validateInventoryOrderEntry({ ...body, value: ' 每色20件起订 ' }).value, '每色20件起订')
  assert.equal(validateInventoryOrderEntry({ ...body, value: '0020' }).value, '0020')
  assert.equal(validateInventoryOrderEntry({ ...body, field: 'orderQuantity', value: null, previous: 15 }).value, null)
  assert.equal(validateInventoryOrderEntry({ ...body, field: 'remark', value: '  留意颜色\n尺码  ' }).value, '留意颜色\n尺码')
  assert.equal(validateInventoryOrderEntry({ ...body, field: 'remark', value: '  ' }).value, null)
  for (const value of [-1, 1.5, '5', NaN, Infinity, 1000000000, undefined]) {
    assert.throws(() => validateInventoryOrderEntry({ ...body, field: 'orderQuantity', value }))
  }
  for (const input of [{ ...body, field: 'safetyDemand' }, { ...body, previous: undefined }, { ...body, extra: true },
    { ...body, styleCode: '' }, { ...body, styleCode: 'a\n' }, { ...body, styleCode: 'a'.repeat(256) },
    { ...body, field: 'remark', value: '字'.repeat(2001) }, { ...body, field: '__proto__' }]) {
    assert.throws(() => validateInventoryOrderEntry(input))
  }
})

test('editable inventory fields persist exact style codes, isolate cells and reject stale edits through authenticated HTTP', {
  skip: process.env.RUN_MYSQL_INVENTORY_TESTS !== '1',
}, async t => {
  const schema = 'inventory_entries_test_' + randomUUID().replaceAll('-', '')
  const original = { query: database.query, execute: database.execute, getConnection: database.getConnection }
  let pool, server, created = false
  try {
    await original.query.call(database, `CREATE DATABASE \`${schema}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`); created = true
    pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user, password: config.database.password,
      database: schema, charset: 'utf8mb4', connectionLimit: 4 })
    await pool.query(await readFile(new URL('../migrations/080_create_inventory_order_entries.sql', import.meta.url), 'utf8'))
    await pool.query(await readFile(new URL('../migrations/081_allow_inventory_minimum_order_text.sql', import.meta.url), 'utf8'))
    for (const statement of (await readFile(new URL('../migrations/082_inventory_order_workflow.sql', import.meta.url), 'utf8')).split(';').map(s => s.trim()).filter(Boolean)) await pool.query(statement)
    await pool.query('CREATE TABLE `商品库存` (`款式编码` VARCHAR(255) COLLATE utf8mb4_0900_bin)')
    await pool.query("INSERT INTO `商品库存` VALUES ('001'),(' 001 '),('A'),('a')")
    await pool.query('CREATE TABLE users(id BIGINT PRIMARY KEY,role VARCHAR(24),is_active TINYINT,session_version INT)')
    await pool.query("INSERT INTO users VALUES (1,'admin',1,0),(2,'operator',1,0),(3,'admin',0,0)")
    database.getConnection = pool.getConnection.bind(pool); database.query = pool.query.bind(pool); database.execute = pool.execute.bind(pool)
    const app = express(); app.use(express.json()); app.use((req, _res, next) => { req.session = { userId: req.get('x-test-user'), userVersion: 0 }; next() })
    app.use('/inventory', createInventoryRouter()); app.use((error, _req, res, _next) => res.status(500).json({ error: { message: error.message } }))
    server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve))
    const base = `http://127.0.0.1:${server.address().port}/inventory/order-entry`
    const patch = (body, user = '1', origin = config.allowedOrigins[0]) => fetch(base, { method: 'PATCH',
      headers: { 'x-test-user': user, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const input = { styleCode: '001', field: 'minimumOrder', value: 0, previous: null }
    await t.test('permission, origin, existence and validation checks run before saving', async () => {
      assert.equal((await patch(input, '')).status, 401)
      assert.equal((await patch(input, '3')).status, 401)
      assert.equal((await patch(input, '2')).status, 403)
      assert.equal((await patch(input, '1', 'https://untrusted.example')).status, 403)
      assert.equal((await patch({ ...input, field: 'theoreticalStock' })).status, 400)
      assert.equal((await patch({ ...input, field: 'orderQuantity', value: -1 })).status, 400)
      assert.equal((await patch({ ...input, value: '字'.repeat(256) })).status, 400)
      assert.equal((await patch({ ...input, styleCode: 'missing' })).status, 404)
      assert.equal((await pool.query('SELECT COUNT(*) AS n FROM `库存下单填写`'))[0][0].n, 0)
    })
    await t.test('zero and quantities persist per style and remarks do not overwrite other cells', async () => {
      assert.equal((await patch(input)).status, 200)
      assert.equal((await patch({ ...input, field: 'orderQuantity', value: 45 })).status, 200)
      assert.equal((await patch({ ...input, field: 'remark', value: ' 留意颜色 ' })).status, 200)
      const read = await readInventoryOrderEntries(pool)
      assert.equal(read.get('001').minimumOrder, '0'); assert.equal(read.get('001').orderQuantity, '45'); assert.equal(read.get('001').remark, '留意颜色')
      const changes = await Promise.all([
        patch({ ...input, field: 'orderQuantity', value: 50, previous: 45 }),
        patch({ ...input, field: 'remark', value: '复查尺码', previous: '留意颜色' }),
      ])
      assert.deepEqual(changes.map(response => response.status), [200, 200])
      assert.equal((await readInventoryOrderEntries(pool)).get('001').orderQuantity, '50'); assert.equal((await readInventoryOrderEntries(pool)).get('001').remark, '复查尺码')
    })
    await t.test('concurrent writes to the same cell conflict without clobbering and clearing remains distinct from zero', async () => {
      const writes = await Promise.all([patch({ ...input, previous: 0, value: 8 }), patch({ ...input, previous: 0, value: 12 })])
      assert.deepEqual(writes.map(r => r.status).sort(), [200, 409])
      const saved = await (writes.find(r => r.status === 200)).json()
      assert.equal((await patch({ ...input, previous: saved.value, value: null })).status, 200)
      assert.equal((await readInventoryOrderEntries(pool)).get('001').minimumOrder, null)
      assert.equal((await patch({ ...input, field: 'remark', previous: '复查尺码', value: '' })).status, 200)
      assert.equal((await readInventoryOrderEntries(pool)).get('001').remark, null)
      assert.equal((await patch({ ...input, styleCode: 'A', value: 7 })).status, 200)
      assert.equal((await patch({ ...input, styleCode: 'a', value: 9 })).status, 200)
      const read = await readInventoryOrderEntries(pool)
      assert.equal(read.get('A').minimumOrder, '7'); assert.equal(read.get('a').minimumOrder, '9')
      assert.equal((await patch({ ...input, value: '每色20件起订' })).status, 200)
      assert.equal((await readInventoryOrderEntries(pool)).get('001').minimumOrder, '每色20件起订')
    })
  } finally {
    if (server) await new Promise(resolve => server.close(resolve))
    Object.assign(database, original)
    if (pool) await pool.end()
    if (created) await original.query.call(database, `DROP DATABASE \`${schema}\``)
  }
})
