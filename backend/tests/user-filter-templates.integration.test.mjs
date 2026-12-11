import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import express from 'express'
import { createPool } from 'mysql2/promise'
import { database } from '../dist/db.js'
import { config } from '../dist/config.js'
import router from '../dist/routes/user-filter-templates.js'
import { parseFilterTemplate, addUserTemplate } from '../dist/user-filter-templates.js'

function template(name = '筛选模板', extra = {}) {
  return { id: randomUUID(), name, state: {
    minSales: '100', maxSales: '20000', minPromotion: '', maxPromotion: '',
    spuStatuses: [], cooperations: ['主推'], diagnosisTab: 'crowd', diagnosisStatuses: [],
    view: 'promotion', galleryMetricTab: 'keyword', period: 'd30', promotionRange: 'd15',
    selectedCategories: ['毛衣'], season: '冬', seasonYear: '2026', level: 'A',
    arrivalDate: '', arrivalFrom: '2026-10-01', arrivalTo: '2026-12-31', planFilter: '', adPlanFilter: '',
    adAdjustments: [], keyword: '外套', sortBy: 'roi', sortOrder: 'asc', ...extra,
  } }
}
test('template validation and idempotent import preserve existing names and content', () => {
  const one = parseFilterTemplate(template())
  assert.deepEqual(parseFilterTemplate(one), one)
  assert.throws(() => parseFilterTemplate({ ...one, userId: '2' }))
  assert.throws(() => parseFilterTemplate(template('', {})))
  assert.throws(() => parseFilterTemplate(template('无效', { minSales: '-1' })))
  assert.throws(() => parseFilterTemplate(template('无效', { sortBy: 'sales' })))
  assert.throws(() => parseFilterTemplate(template('无效', { unknown: 'field' })))
  const two = parseFilterTemplate(template())
  assert.throws(() => addUserTemplate([one], two, false), error => error.status === 409)
  const merged = addUserTemplate([one], two, true)
  assert.equal(merged.length, 2)
  assert.equal(merged[1].name, '筛选模板（本地1）')
  assert.deepEqual(addUserTemplate(merged, two, true), merged)
  assert.throws(() => addUserTemplate(merged, { ...two, state: { ...two.state, keyword: 'different' } }, true))
})

test('bag adjustment templates preserve both channels and remain compatible with older templates', () => {
  const legacy = parseFilterTemplate(template())
  assert.deepEqual(legacy.state.bagAdjustments, [])
  assert.equal(legacy.state.bagAdjustmentTab, 'crowd')
  for (const channel of ['crowd', 'keyword']) {
    const parsed = parseFilterTemplate(template('钱袋筛选', { bagAdjustments: ['钱袋2', '钱袋5'], bagAdjustmentTab: channel }))
    assert.deepEqual(parseFilterTemplate(parsed), parsed)
    assert.deepEqual(parsed.state.bagAdjustments, ['钱袋2', '钱袋5'])
    assert.equal(parsed.state.bagAdjustmentTab, channel)
    assert.deepEqual(parsed.state.cooperations, ['主推'])
  }
  assert.throws(() => parseFilterTemplate(template('无效', { bagAdjustments: ['钱袋20'] })))
  assert.throws(() => parseFilterTemplate(template('无效', { bagAdjustments: null })))
  assert.throws(() => parseFilterTemplate(template('无效', { bagAdjustmentTab: 'sales' })))
})

test('user JSON storage, account isolation, origin checks and concurrent edits in isolated MySQL', { skip: process.env.RUN_MYSQL_TEMPLATE_TESTS !== '1' }, async () => {
  const schema = 'operations_template_test_' + randomUUID().replaceAll('-', '')
  const original = { query: database.query, execute: database.execute, getConnection: database.getConnection }
  let pool, server, created = false
  try {
    await original.query.call(database, `CREATE DATABASE \`${schema}\` CHARACTER SET utf8mb4`); created = true
    pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user, password: config.database.password, database: schema, connectionLimit: 4 })
    for (const migration of ['001_create_users.sql', '043_add_user_profiles.sql', '064_add_user_filter_templates.sql']) await pool.query(await readFile(new URL('../migrations/' + migration, import.meta.url), 'utf8'))
    await pool.execute("INSERT INTO users(id,username,password_hash,is_active) VALUES(1,'template_user_a','not-a-real-password',1),(2,'template_user_b','not-a-real-password',1),(3,'template_inactive','not-a-real-password',0)")
    const before = (await pool.query('SELECT id,username,password_hash,role,is_active,session_version FROM users ORDER BY id'))[0]
    database.query = pool.query.bind(pool); database.execute = pool.execute.bind(pool); database.getConnection = pool.getConnection.bind(pool)
    const app = express(); app.use(express.json())
    app.use((req, _res, next) => { req.session = { userId: req.get('x-test-user') || undefined, userVersion: 0 }; next() })
    app.use('/templates', router)
    app.use((error, _req, res, _next) => res.status(500).json({ error: { message: error.message } }))
    server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve))
    const base = `http://127.0.0.1:${server.address().port}/templates`
    const get = (user = '1', path = '') => fetch(base + path, { headers: { 'x-test-user': user } })
    const send = (body, user = '1', origin = config.allowedOrigins[0]) => fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-user': user, origin }, body: JSON.stringify(body) })
    const del = (id, user = '1') => fetch(base + '/' + id, { method: 'DELETE', headers: { 'x-test-user': user, origin: config.allowedOrigins[0] } })
    assert.equal((await get('')).status, 401); assert.equal((await get('3')).status, 401)
    const first = template('常用筛选', { bagAdjustmentTab: 'keyword', bagAdjustments: ['钱袋2', '钱袋4'] })
    assert.equal((await send({ template: first }, '1', 'https://untrusted.example')).status, 403)
    assert.equal((await send({ template: first, userId: '2' })).status, 400)
    assert.equal((await send({ template: template('无效', { minSales: '-1' }) })).status, 400)
    assert.deepEqual(await (await get()).json(), { templates: [] })
    assert.equal((await send({ template: first })).status, 200)
    assert.equal((await (await get()).json()).templates.length, 1)
    assert.deepEqual((await (await get()).json()).templates[0].state.bagAdjustments, ['钱袋2', '钱袋4'])
    assert.equal((await (await get()).json()).templates[0].state.bagAdjustmentTab, 'keyword')
    assert.equal((await (await get('2', '?userId=1')).json()).templates.length, 0)
    assert.equal((await send({ template: first })).status, 200, 'retrying an acknowledged save is idempotent')
    const [a, b] = await Promise.all([send({ template: template('电脑A') }), send({ template: template('电脑B') })])
    assert.equal(a.status, 200); assert.equal(b.status, 200)
    assert.equal((await (await get()).json()).templates.length, 3, 'concurrent adds never replace the whole stale list')
    const local = template('常用筛选')
    assert.equal((await send({ template: local })).status, 409)
    assert.equal((await send({ template: local, migrate: true })).status, 200)
    assert.equal((await send({ template: local, migrate: true })).status, 200)
    assert.equal((await (await get()).json()).templates.length, 4)
    assert.equal((await del(first.id, '2')).status, 200)
    assert.equal((await (await get()).json()).templates.length, 4, 'another account cannot delete this account data')
    const remote = template('另台电脑')
    const [added, removed] = await Promise.all([send({ template: remote }), del(first.id)])
    assert.equal(added.status, 200); assert.equal(removed.status, 200)
    const final = (await (await get()).json()).templates
    assert.equal(final.length, 4); assert.ok(final.some(t => t.id === remote.id)); assert.ok(!final.some(t => t.id === first.id))
    assert.deepEqual((await pool.query('SELECT id,username,password_hash,role,is_active,session_version FROM users ORDER BY id'))[0], before)
    const [rows] = await pool.execute('SELECT taobao_filter_templates FROM users WHERE id=1')
    const stored = typeof rows[0].taobao_filter_templates === 'string' ? JSON.parse(rows[0].taobao_filter_templates) : rows[0].taobao_filter_templates
    assert.equal(stored.length, 4)
  } finally {
    await new Promise(resolve => server ? server.close(resolve) : resolve())
    database.query = original.query; database.execute = original.execute; database.getConnection = original.getConnection
    await pool?.end()
    if (created) await original.query.call(database, `DROP DATABASE \`${schema}\``)
    await database.end()
  }
})
