import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import express from 'express'
import * as XLSX from 'xlsx'
import { createPool } from 'mysql2/promise'
import { database } from '../dist/db.js'
import { config } from '../dist/config.js'
import { createPlan, listPlans, parsePlan } from '../dist/enterprise-planning.js'
import { importPlanningFile, parsePlanningFile, planningFileHeaders } from '../dist/planning-file-import.js'

after(async () => { await database.end() })
const csv = rows => Buffer.from('\uFEFF' + XLSX.utils.sheet_to_csv(XLSX.utils.aoa_to_sheet(rows)))
function book(rows, type = 'xlsx', date1904 = false) {
  const workbook = XLSX.utils.book_new()
  workbook.Workbook = { WBProps: { date1904 } }
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), '规划')
  return XLSX.write(workbook, { type: 'buffer', bookType: type })
}

test('planning files recognize reordered optional headers and keep every identical record', () => {
  const headers = ['备注', '上新日期', 'T恤', '马甲', '核心季节', '营销重点', '趋势&需求（上装）', '上新总量', '额外字段']
  const row = ['首批', '2026/12/08', 3, '2款', '春夏', '主题\n第二行', '上装需求', 999, '忽略']
  for (const type of ['csv', 'xlsx', 'biff8']) {
    const rows = [['企业规划'], headers, row, row, [], ['价格行', '', '长袖119\n短袖79', '139/189', '', '', '', 200]]
    const parsed = parsePlanningFile(type === 'csv' ? csv(rows) : book(rows, type), type === 'csv' ? '规划.csv' : type === 'biff8' ? '规划.xls' : '规划.xlsx')
    assert.equal(parsed.inputs.length, 3)
    assert.deepEqual(parsed.inputs[0], parsed.inputs[1])
    assert.equal(parsed.inputs[0].launchDate, '2026-12-08')
    assert.equal(parsed.inputs[0].warmupOverride, null)
    assert.equal(parsed.inputs[0].launchTotal, 5)
    assert.deepEqual(parsed.inputs[0].seasons, ['春季', '夏季'])
    assert.equal(parsed.inputs[0].marketingFocus, '主题\n第二行')
    assert.equal(parsed.inputs[0].trendDemands.tops, '上装需求')
    assert.equal(parsed.inputs[2].launchTotal, null)
    assert.equal(parsed.inputs[2].categoryPlans.T恤, '长袖119\n短袖79')
  }
})

test('planning supports Excel date serials, zero counts, full category order and multiple worksheets', () => {
  for (const date1904 of [false, true]) {
    const serial = 46364 - (date1904 ? 1462 : 0)
    const parsed = parsePlanningFile(book([['预热日期', '上新时间', 'T恤', '季节'], [serial - 7, serial, 0, '四季']], 'xlsx', date1904), '日期.xlsx')
    assert.equal(parsed.inputs[0].launchDate, '2026-12-08')
    assert.equal(parsed.inputs[0].warmupOverride, '2026-12-01')
    assert.equal(parsed.inputs[0].categoryPlans.T恤, '0')
    assert.equal(parsed.inputs[0].launchTotal, 0)
  }
  const workbook = XLSX.utils.book_new()
  for (const name of ['第一批', '第二批']) XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([planningFileHeaders,
    planningFileHeaders.map(header => header === '上新时间' ? '2026-12-08' : header === 'T恤' ? 1 : '')]), name)
  assert.equal(parsePlanningFile(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), '多表.xlsx').inputs.length, 2)
})

test('planning file parsing follows the configured category columns', () => {
  const parsed = parsePlanningFile(csv([['新品类', '赠品', '上新时间', '备注'], [4, 8, '2026-12-08', '测试']]), '自定义品类.csv', ['新品类', '赠品'], ['新品类'])
  assert.deepEqual(parsed.inputs[0].categoryPlans, { 新品类: '4', 赠品: '8' })
  assert.equal(parsed.inputs[0].launchTotal, 4)
})

test('planning rejects invalid dates, duplicate aliases, Excel errors, excessive rows and invalid cell lengths', () => {
  for (const [rows, pattern] of [
    [[['未知列', '其它列'], ['x', 'y']], /表头/],
    [[['上新日期', '上新时间', '备注'], ['2026-12-08', '2026-12-08', 'x']], /重复/],
    [[['上新时间', 'T恤'], ['2026-02-30', 3]], /第 2 行.*日期/],
    [[['核心季节', '备注'], ['雨季', 'x']], /第 2 行.*季节/],
    [[['T恤', '备注'], ['字'.repeat(201), 'x']], /第 2 行.*200/],
    [[['上新时间', '备注'], [null, null]], /没有/],
    [[['T恤', '备注'], ...Array.from({ length: 5001 }, () => [1, '相同内容'])], /5000/],
  ]) assert.throws(() => parsePlanningFile(csv(rows), '规划.csv'), pattern)
  const workbook = XLSX.utils.book_new(), sheet = XLSX.utils.aoa_to_sheet([['上新时间', '备注'], ['2026-12-08', 'x']])
  sheet.B2 = { t: 'e', v: 7 }
  XLSX.utils.book_append_sheet(workbook, sheet, '错误')
  assert.throws(() => parsePlanningFile(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), '错误.xlsx'), /错误值/)
})

test('planning upload appends duplicates, validates before writing, rolls back batches and protects access',
  { skip: process.env.RUN_MYSQL_PLANNING_TESTS !== '1' }, async t => {
    const schema = 'planning_upload_test_' + randomUUID().replaceAll('-', '')
    const original = { query: database.query, execute: database.execute, getConnection: database.getConnection }
    let pool, server, created = false
    const maximum = config.uploadMaxBytes
    config.uploadMaxBytes = 8192
    try {
      assert.match(schema, /^planning_upload_test_[a-f0-9]{32}$/)
      await original.query.call(database, 'CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci'); created = true
      pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user,
        password: config.database.password, database: schema, charset: 'utf8mb4' })
      const directory = new URL('../migrations/', import.meta.url)
      for (const name of (await readdir(directory)).filter(name => /^0(55|56|57|58|59|60|61|62)_/.test(name)).sort()) {
        await pool.query(await readFile(new URL(name, directory), 'utf8'))
      }
      for (const migration of ['090_add_enterprise_planning_columns_and_pins.sql', '091_add_enterprise_planning_total_columns.sql']) {
        for (const statement of (await readFile(new URL('../migrations/' + migration, import.meta.url), 'utf8')).split(';').map(value => value.trim()).filter(Boolean)) await pool.query(statement)
      }
      database.getConnection = pool.getConnection.bind(pool)
      database.query = pool.query.bind(pool)
      database.execute = async (sql, values) => sql.includes('FROM users')
        ? [[{ is_active: 1, session_version: 0 }], []] : pool.execute(sql, values)
      const old = await createPlan(parsePlan({ notes: '原有记录', rowFill: '#E9F6ED' }), pool)
      const { default: planningRouter } = await import('../dist/routes/enterprise-planning.js?planning-upload-test')
      const app = express()
      app.use(express.json({ limit: '16kb' }))
      app.use((request, _response, next) => { request.session = { userId: request.get('X-Test-User') }; next() })
      app.use('/planning', planningRouter)
      app.use((_error, _request, response, _next) => response.status(500).json({ error: { message: 'test failure' } }))
      server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)) })
      const base = `http://127.0.0.1:${server.address().port}/planning/import`
      const body = csv([['上新时间', 'T恤', '备注'], ['2026-12-08', 2, '新增'], ['2026-12-08', 2, '新增']])
      const upload = (content = body, headers = {}) => fetch(base, { method: 'POST', body: content, headers: {
        'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent('企业规划.csv'),
        'X-Test-User': 'test-active', Origin: config.allowedOrigins[0], ...headers,
      } })
      const count = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM `企业规划`'))[0][0].n)
      await t.test('every upload appends identical rows in source order', async () => {
        for (let i = 0; i < 2; i++) {
          const response = await upload(); assert.equal(response.status, 201)
          assert.deepEqual(await response.json(), { addedRows: 2, emptyRows: 0, readRows: 2 })
        }
        assert.equal(await count(), 5)
        const plans = (await listPlans({ search: '', year: '', season: '' }, pool)).plans
        assert.deepEqual(plans[0], old)
        assert.ok(plans.slice(1).every(plan => plan.launchTotal === 2 && plan.warmupDate === '2026-12-01'))
      })
      await t.test('invalid files and requests create no records', async () => {
        assert.equal((await upload(body, { 'X-Test-User': '' })).status, 401)
        assert.equal((await upload(body, { Origin: 'https://untrusted.example' })).status, 403)
        assert.equal((await upload(body, { 'Content-Type': 'text/plain' })).status, 415)
        assert.equal((await upload(body, { 'X-File-Name': 'fake.xlsx' })).status, 400)
        assert.equal((await upload(body, { 'X-File-Name': '../bad.csv' })).status, 400)
        assert.equal((await upload(Buffer.alloc(0))).status, 400)
        assert.equal((await upload(csv([['上新时间', 'T恤'], ['2026-12-08', 1], ['2026-02-30', 2]]))).status, 400)
        assert.equal((await upload(Buffer.alloc(8193))).status, 413)
        assert.equal(await count(), 5)
      })
      await t.test('a later SQL batch failure rolls back the whole file', async () => {
        const parsed = parsePlanningFile(csv([['T恤', '备注'], ...Array.from({ length: 251 }, () => [1, '重复也新增'])]), '批量.csv')
        const connection = await pool.getConnection(), realQuery = connection.query.bind(connection)
        let writes = 0
        connection.query = (...args) => String(args[0]).startsWith('INSERT INTO `企业规划`') && ++writes === 2
          ? Promise.reject(new Error('later batch failure')) : realQuery(...args)
        try { await assert.rejects(importPlanningFile(parsed, connection), /later batch failure/) }
        finally { connection.query = realQuery; connection.release() }
        assert.equal(await count(), 5)
        const done = await importPlanningFile(parsed)
        assert.equal(done.addedRows, 251); assert.equal(await count(), 256)
      })
    } finally {
      config.uploadMaxBytes = maximum
      if (server) await new Promise(resolve => server.close(resolve))
      Object.assign(database, original)
      if (pool) await pool.end()
      if (created) { assert.match(schema, /^planning_upload_test_[a-f0-9]{32}$/); await original.query.call(database, 'DROP DATABASE `' + schema + '`') }
    }
  })
