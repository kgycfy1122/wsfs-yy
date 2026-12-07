import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPool } from 'mysql2/promise'
import express from 'express'
import * as XLSX from 'xlsx'
import { database } from '../dist/db.js'
import { config } from '../dist/config.js'
import { redisClient } from '../dist/redis.js'
import { jushuitanSalesColumns as headers, parseJushuitanSalesFile, importJushuitanSales } from '../dist/jushuitan-sales-import.js'
import uploadsRouter from '../dist/routes/uploads.js'
import { onJushuitanSalesImported } from '../dist/taobao-source-events.js'

after(() => database.end())
const content = records => Buffer.from(XLSX.utils.sheet_to_csv(XLSX.utils.aoa_to_sheet([headers, ...records.map(record => headers.map(field => record[field] ?? null))])))
const row = { 渠道: '淘宝', 类型: '销售', 日期: '2026-12-04', 商品编码: '000123', 款式编码: '00A', 产品分类: '衬衫', 销售数量: 2, 销售金额: '199.90', 净销量: -1 }

test('sales import persists exact fields, deduplicates safely, stops and rolls back, and uploads through authenticated HTTP', {
  skip: process.env.RUN_MYSQL_SALES_TESTS !== '1',
}, async t => {
  const schema = 'jushuitan_sales_test_' + randomUUID().replaceAll('-', '')
  const original = { query: database.query, execute: database.execute, getConnection: database.getConnection, get: redisClient.get,
    directory: config.uploadDirectory, name: config.database.name }
  let pool, server, directory, created = false
  let notifications = 0
  const unsubscribe = onJushuitanSalesImported(() => { notifications++ })
  try {
    await original.query.call(database, `CREATE DATABASE \`${schema}\` CHARACTER SET utf8mb4`); created = true
    pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user, password: config.database.password, database: schema, charset: 'utf8mb4' })
    await pool.query('CREATE TABLE `库存下单批次` (id INT PRIMARY KEY,revision BIGINT NOT NULL)')
    await pool.query('INSERT INTO `库存下单批次` VALUES (1,0)')
    await pool.query(await readFile(new URL('../migrations/079_create_jushuitan_sales.sql', import.meta.url), 'utf8'))
    config.database.name = schema
    await t.test('schema preserves 33 user fields and precision and repeated uploads do not append', async () => {
      const [fields] = await pool.query('SHOW COLUMNS FROM `聚水潭销售`')
      assert.deepEqual(fields.slice(0, 33).map(field => field.Field), [...headers])
      const parsed = parseJushuitanSalesFile(content([row, row, { ...row, 渠道: '抖音' }, { ...row, 销售数量: 3 }]), '销售.csv')
      const first = await importJushuitanSales(parsed, undefined, undefined, pool)
      assert.equal(first.uploadedRows, 3); assert.equal(first.duplicateRows, 1)
      assert.equal(notifications, 1)
      const [saved] = await pool.query('SELECT * FROM `聚水潭销售` ORDER BY `记录ID`')
      assert.equal(saved[0].商品编码, '000123'); assert.equal(saved[0].款式编码, '00A')
      assert.equal(saved[0].销售金额, '199.9000'); assert.equal(saved[0].实发金额, null); assert.equal(saved[0].净销量, -1)
      const again = await importJushuitanSales(parsed, undefined, undefined, pool)
      assert.equal(again.uploadedRows, 0); assert.equal(again.duplicateRows, 4)
      assert.equal(notifications, 1, 'duplicate-only uploads do not invalidate lifetime-sales caches')
      assert.equal((await pool.query('SELECT COUNT(*) AS n FROM `聚水潭销售`'))[0][0].n, 3)
    })
    await t.test('stopping commits only the completed 250-row chunk', async () => {
      const parsed = parseJushuitanSalesFile(content(Array.from({ length: 260 }, (_, i) => ({ ...row, 商品编码: 'STOP-' + i }))), '销售.csv')
      let checks = 0, finished
      const control = { shouldStop: async () => ++checks > 1, finish: async (_connection, processed, total, stopped) => { finished = { processed, total, stopped } } }
      const result = await importJushuitanSales(parsed, undefined, control, pool)
      assert.equal(result.stopped, true); assert.equal(result.rows, 250)
      assert.deepEqual(finished, { processed: 250, total: 260, stopped: true })
      assert.equal((await pool.query("SELECT COUNT(*) AS n FROM `聚水潭销售` WHERE `商品编码` LIKE 'STOP-%'"))[0][0].n, 250)
      assert.equal(notifications, 2, 'committed stopped chunks refresh lifetime-sales data')
    })
    await t.test('failure in a later chunk rolls the whole upload back', async () => {
      await pool.query("CREATE TRIGGER fail_sales BEFORE INSERT ON `聚水潭销售` FOR EACH ROW BEGIN IF NEW.商品编码='ROLLFAIL' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test rollback'; END IF; END")
      try {
        const records = Array.from({ length: 250 }, (_, i) => ({ ...row, 商品编码: 'ROLL-' + i })); records.push({ ...row, 商品编码: 'ROLLFAIL' })
        await assert.rejects(importJushuitanSales(parseJushuitanSalesFile(content(records), '销售.csv'), undefined, undefined, pool), /test rollback/)
        assert.equal((await pool.query("SELECT COUNT(*) AS n FROM `聚水潭销售` WHERE `商品编码` LIKE 'ROLL%'"))[0][0].n, 0)
        assert.equal(notifications, 2, 'rolled back rows do not invalidate caches')
      } finally { await pool.query('DROP TRIGGER fail_sales') }
    })
    await t.test('HTTP supports sessions, progress, validation and admin/origin protection', async () => {
      await pool.query('CREATE TABLE users (id BIGINT PRIMARY KEY,role VARCHAR(24),is_active TINYINT,session_version INT)')
      await pool.query("INSERT INTO users VALUES (1,'admin',1,0),(2,'operator',1,0)")
      const [definition] = await original.query.call(database, 'SHOW CREATE TABLE `上传导入记录`')
      // Remove only this isolated fixture's foreign keys; the production table is read-only.
      const sql = definition[0]['Create Table'].replace(/,\n\s*CONSTRAINT[^\n]+FOREIGN KEY[^\n]+/g, '')
      await pool.query(sql)
      directory = await mkdtemp(join(tmpdir(), 'jushuitan-sales-')); config.uploadDirectory = directory
      database.query = pool.query.bind(pool); database.execute = pool.execute.bind(pool); database.getConnection = pool.getConnection.bind(pool)
      redisClient.get = async () => null
      const app = express(); app.use((req, _res, next) => { req.session = { userId: req.get('x-test-user'), userVersion: 0 }; next() })
      app.use('/uploads', uploadsRouter); app.use((error, _req, res, _next) => res.status(500).json({ error: { message: error.message } }))
      server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve))
      const url = `http://127.0.0.1:${server.address().port}/uploads`, origin = config.allowedOrigins[0]
      const create = (user = '1') => fetch(url + '/sessions', { method: 'POST', headers: { 'x-test-user': user, origin, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'jushuitan-sales', originalName: '销售.csv' }) })
      assert.equal((await create('')).status, 401); assert.equal((await create('2')).status, 403)
      const created = await create(); assert.equal(created.status, 201)
      const session = (await created.json()).upload
      const bytes = content([{ ...row, 商品编码: 'HTTP-001' }])
      const headers = { 'x-test-user': '1', origin, 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent('销售.csv'), 'x-upload-id': session.id, accept: 'application/x-ndjson' }
      assert.equal((await fetch(url + '/jushuitan-sales', { method: 'POST', headers: { ...headers, origin: 'https://untrusted.example' }, body: bytes })).status, 403)
      const response = await fetch(url + '/jushuitan-sales', { method: 'POST', headers, body: bytes })
      assert.equal(response.status, 200)
      const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line))
      assert.ok(events.some(event => event.type === 'progress'))
      const complete = events.at(-1); assert.equal(complete.type, 'complete')
      assert.equal(complete.result.imported.uploadedRows, 1); assert.equal(complete.result.upload.status, 'completed')
      assert.equal(complete.result.file.kind, 'jushuitan-sales')
      const invalid = await fetch(url + '/jushuitan-sales', { method: 'POST', headers: { ...headers, 'x-upload-id': '' }, body: Buffer.from('商品编码\r\nBAD') })
      assert.equal(invalid.status, 400)
    })
  } finally {
    unsubscribe()
    await new Promise(resolve => server ? server.close(resolve) : resolve())
    database.query = original.query; database.execute = original.execute; database.getConnection = original.getConnection; redisClient.get = original.get
    config.uploadDirectory = original.directory; config.database.name = original.name
    await pool?.end(); if (created) await original.query.call(database, `DROP DATABASE \`${schema}\``)
    if (directory) await rm(directory, { recursive: true, force: true })
  }
})
