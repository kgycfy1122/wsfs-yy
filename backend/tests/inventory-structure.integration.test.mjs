import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import express from 'express'
import { createPool } from 'mysql2/promise'
import { database } from '../dist/db.js'
import { config } from '../dist/config.js'
import { defaultInventoryStructure, validateInventoryStructure } from '../dist/inventory-structure.js'
import { createInventoryRouter } from '../dist/routes/inventory.js'

after(async () => { await database.end() })

test('structure validation preserves zero and the existing unnamed category and rejects malformed input', () => {
  for (const dimension of defaultInventoryStructure) {
    const body = { version: 0, items: dimension.items }
    assert.deepEqual(validateInventoryStructure(dimension.key, body), body)
    for (const value of [-1, 1.2, NaN, Infinity, '', null, 1000000000000]) {
      const invalid = structuredClone(body); invalid.items[0].value = value
      assert.throws(() => validateInventoryStructure(dimension.key, invalid), /数量/)
    }
    assert.throws(() => validateInventoryStructure(dimension.key, { ...body, version: '0' }), /版本/)
    assert.deepEqual(validateInventoryStructure(dimension.key, { ...body, items: [] }), { ...body, items: [] })
    assert.throws(() => validateInventoryStructure(dimension.key, { ...body, items: null }), /列表/)
    const hundred = Array.from({ length: 100 }, (_, i) => ({ label: `分类${i}`, value: i }))
    assert.equal(validateInventoryStructure(dimension.key, { ...body, items: hundred }).items.length, 100)
    assert.throws(() => validateInventoryStructure(dimension.key, { ...body, items: [...hundred, { label: '超出', value: 0 }] }), /100/)
    assert.throws(() => validateInventoryStructure(dimension.key, { ...body, extra: true }), /格式/)
    const duplicates = structuredClone(body); duplicates.items[1].label = duplicates.items[0].label
    assert.throws(() => validateInventoryStructure(dimension.key, duplicates), /重复/)
    const zero = structuredClone(body); zero.items.forEach(item => { item.value = 0 })
    assert.deepEqual(validateInventoryStructure(dimension.key, zero), zero)
  }
  assert.throws(() => validateInventoryStructure('missing', {}), /不存在/)
})

test('all six dimensions persist independently with authenticated reads, admin saves and optimistic concurrency', {
  skip: process.env.RUN_MYSQL_INVENTORY_TESTS !== '1',
}, async t => {
  const schema = `inventory_structure_test_${randomUUID().replaceAll('-', '')}`
  const original = { query: database.query, execute: database.execute }
  let pool, server, created = false
  try {
    await original.query.call(database, `CREATE DATABASE \`${schema}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`); created = true
    pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user, password: config.database.password, database: schema, connectionLimit: 4, charset: 'utf8mb4' })
    await pool.query(await readFile(new URL('../migrations/078_create_inventory_structure_settings.sql', import.meta.url), 'utf8'))
    await pool.query('CREATE TABLE users(id BIGINT PRIMARY KEY,role VARCHAR(24),is_active TINYINT,session_version INT)')
    await pool.query("INSERT INTO users VALUES (1,'admin',1,0),(2,'operator',1,0),(3,'admin',0,0)")
    database.query = pool.query.bind(pool); database.execute = pool.execute.bind(pool)
    const app = express(); app.use(express.json()); app.use((req, _res, next) => { req.session = { userId: req.get('x-test-user'), userVersion: 0 }; next() })
    app.use('/inventory', createInventoryRouter()); app.use((error, _req, res, _next) => res.status(500).json({ error: { message: error.message } }))
    server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve))
    const base = `http://127.0.0.1:${server.address().port}/inventory/structure-settings`
    const get = (user = '1') => fetch(base, { headers: { 'x-test-user': user } })
    const put = (key, body, user = '1', origin = config.allowedOrigins[0]) => fetch(`${base}/${key}`, { method: 'PUT', headers: { 'x-test-user': user, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    await t.test('access and validation protect the settings', async () => {
      assert.equal((await get('')).status, 401); assert.equal((await get('3')).status, 401)
      const initial = await (await get('2')).json()
      assert.deepEqual(initial.dimensions, defaultInventoryStructure.map(d => ({ ...d, version: 0 })))
      const body = { version: 0, items: defaultInventoryStructure[0].items }
      assert.equal((await put('sales-level', body, '2')).status, 403)
      assert.equal((await put('sales-level', body, '1', 'https://untrusted.example')).status, 403)
      assert.equal((await put('sales-level', { ...body, items: {} })).status, 400)
      assert.equal((await put('missing', body)).status, 404)
      assert.equal((await pool.query('SELECT COUNT(*) AS n FROM `库存结构设置`'))[0][0].n, 0)
    })
    for (const [index, dimension] of defaultInventoryStructure.entries()) {
      await t.test(`${dimension.label} saves names and quantities and survives a new read`, async () => {
        const body = { version: 0, items: dimension.items.map((item, i) => ({ label: item.label || '待分类', value: i === 0 ? 0 : (index + 1) * 100 + i })) }
        body.items[0].label += '新'
        const response = await put(dimension.key, body); assert.equal(response.status, 200)
        const saved = await response.json(); assert.deepEqual(saved, { key: dimension.key, label: dimension.label, ...body, version: 1 })
        const read = (await (await get()).json()).dimensions
        assert.deepEqual(read[index], saved)
        for (const untouched of read.slice(index + 1)) assert.equal(untouched.version, 0)
        assert.equal((await put(dimension.key, body)).status, 409)
      })
    }
    await t.test('same-dimension writers conflict and different dimensions save independently', async () => {
      const [a, b] = defaultInventoryStructure
      const aBody = { version: 1, items: a.items.map(item => ({ ...item, value: 0 })) }
      const results = await Promise.all([put(a.key, aBody), put(a.key, aBody)])
      assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
      const separate = await Promise.all([put(a.key, { ...aBody, version: 2 }), put(b.key, { version: 1, items: b.items })])
      assert.deepEqual(separate.map(r => r.status), [200, 200])
      assert.equal((await pool.query('SELECT COUNT(*) AS n FROM `库存结构设置`'))[0][0].n, 6)
      const read = (await (await get()).json()).dimensions
      assert.equal(read[0].items.reduce((sum, item) => sum + item.value, 0), 0)
      assert.equal(read[0].version, 3); assert.equal(read[1].version, 2)
    })
    await t.test('every dimension can add and remove items without changing other dimensions', async () => {
      for (const definition of defaultInventoryStructure) {
        const before = (await (await get()).json()).dimensions
        const current = before.find(item => item.key === definition.key)
        const added = [...current.items, { label: '新增项目', value: 37 }]
        const response = await put(current.key, { version: current.version, items: added })
        assert.equal(response.status, 200)
        const afterAdd = (await (await get()).json()).dimensions
        const actual = afterAdd.find(item => item.key === current.key)
        assert.deepEqual(actual.items, added); assert.equal(actual.version, current.version + 1)
        assert.deepEqual(afterAdd.filter(item => item.key !== current.key), before.filter(item => item.key !== current.key))
        const remaining = added.slice(1)
        const removed = await put(current.key, { version: actual.version, items: remaining })
        assert.equal(removed.status, 200)
        assert.deepEqual((await (await get()).json()).dimensions.find(item => item.key === current.key).items, remaining)
      }
    })
    await t.test('deleting all projects persists an empty list and allows adding again', async () => {
      const key = 'source'
      const current = (await (await get()).json()).dimensions.find(item => item.key === key)
      const empty = await put(key, { version: current.version, items: [] })
      assert.equal(empty.status, 200)
      const reread = (await (await get()).json()).dimensions.find(item => item.key === key)
      assert.deepEqual(reread.items, []); assert.equal(reread.version, current.version + 1)
      const items = [{ label: '重新新增', value: 25 }]
      assert.equal((await put(key, { version: reread.version, items })).status, 200)
      assert.deepEqual((await (await get()).json()).dimensions.find(item => item.key === key).items, items)
    })
  } finally {
    await new Promise(resolve => server ? server.close(resolve) : resolve())
    database.query = original.query; database.execute = original.execute
    await pool?.end()
    if (created) await original.query.call(database, `DROP DATABASE \`${schema}\``)
  }
})
