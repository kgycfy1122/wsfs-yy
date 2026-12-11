import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import express from 'express'
import { database } from '../dist/db.js'
import { config } from '../dist/config.js'
import { calculateLaunchTotal, categoryOrder, fillColumnKeys, fillPalette, getPlan, parseCategoryColumns, parseColumnFills, parsePlan, updatePlan, validDate } from '../dist/enterprise-planning.js'
import planningRouter from '../dist/routes/enterprise-planning.js'

after(async () => { await database.end() })

test('planning validates dates and preserves text category arrangements rather than summing prices', () => {
  const plan = parsePlan({ launchDate: '2028-02-29', seasons: ['春季', '春季'],
    categoryPlans: { 连衣裙: '159-219', T恤: '8款，待确认', 风衣: ' ' } })
  for (const key of ['title', 'description', 'review']) assert.equal(key in plan, false)
  assert.equal(parsePlan({}).launchDate, null)
  assert.equal(parsePlan({}).warmupOverride, null)
  assert.equal(parsePlan({ warmupOverride: '2026-12-01' }).warmupOverride, '2026-12-01')
  assert.equal(parsePlan({}).launchTotal, null)
  assert.equal(parsePlan({ launchTotal: 0 }).launchTotal, null)
  assert.equal(parsePlan({ launchDate: '2026-12-08', launchTotal: 99 }).launchTotal, 0)
  assert.deepEqual(parsePlan({ trendDemands: { tops: ' 上装方向 ' } }).trendDemands, { tops: '上装方向', bottoms: '', outerwear: '' })
  assert.deepEqual(plan.seasons, ['春季'])
  assert.deepEqual(plan.categoryPlans, { 连衣裙: '159-219', T恤: '8款，待确认' })
  assert.equal(validDate('2026-02-29'), false)
  assert.equal(validDate('2026-04-31'), false)
  for (const input of [null, [], { title: '不再支持名称' }, { description: '已停用正文' }, { review: '已停用复盘' }, { launchDate: '2026-02-29' }, { warmupOverride: '2026-04-31' },
    { seasons: ['雨季'] }, { categoryPlans: { 未知品类: '1' } },
    { categoryPlans: { T恤: 12 } }, { categoryPlans: [] },
    { version: 1, role: 'admin' }, { notes: '字'.repeat(1001) },
    { launchTotal: -1 }, { launchTotal: 1.5 }, { launchTotal: '3' }, { launchTotal: 4294967296 },
    { trendDemands: [] }, { trendDemands: { unknown: 'x' } }, { trendDemands: { tops: '字'.repeat(1001) } }]) {
    assert.throws(() => parsePlan(input), { status: 400 })
  }
})

test('launch totals sum only the 21 categories when a launch date exists', () => {
  const categoryPlans = Object.fromEntries(categoryOrder.map((name, index) => [name, String(index + 1)]))
  assert.equal(categoryOrder.length, 21)
  assert.equal(calculateLaunchTotal({ launchDate: null, categoryPlans }), null)
  assert.equal(parsePlan({ launchDate: '2026-12-08', categoryPlans, launchTotal: 999 }).launchTotal, 231)
  assert.equal(calculateLaunchTotal({ launchDate: '2026-12-08', categoryPlans: { ...categoryPlans, 其他: '999' } }), 231)
  const mixed = { 连衣裙: ' 4\n厚度适合冬转春', 时尚套装: '3款', T恤: '2 件', 针织开衫: '0', 针织上衣: '159-219',
    背心吊带: '109/139', 衬衫: '/', 卫衣: '长袖119\n短袖79', 毛衣: ' ', 风衣: '1.5', 西装: '-2' }
  assert.equal(parsePlan({ launchDate: '2026-12-08', categoryPlans: mixed }).launchTotal, 9)
  assert.equal(parsePlan({ categoryPlans: mixed }).launchTotal, null)
  assert.equal(parsePlan({ launchDate: '2026-12-08', categoryPlans: {} }).launchTotal, 0)
  assert.equal(parsePlan({ launchDate: '2026-12-08', categoryPlans: { T恤: '4294967295' } }).launchTotal, 4294967295)
  for (const categoryPlans of [{ T恤: '4294967295', 衬衫: '1' }, { T恤: '9'.repeat(200) }]) {
    assert.throws(() => parsePlan({ launchDate: '2026-12-08', categoryPlans }), { status: 400 })
  }
})

test('row and column fills accept only known columns and palette colors', () => {
  assert.equal(fillColumnKeys.length, 31)
  for (const color of fillPalette) assert.equal(parsePlan({ rowFill: color.value.toLowerCase() }).rowFill, color.value)
  assert.equal(parsePlan({ rowFill: null }).rowFill, null)
  assert.equal(Object.hasOwn(parsePlan({}), 'rowFill'), false)
  assert.deepEqual(parseColumnFills({ launchDate: '#e9f6ed', notes: null }, 0), { columnFills: { launchDate: '#E9F6ED' }, version: 0 })
  for (const value of ['red', '#000000', 'url(x)', '', 1, {}, undefined]) assert.throws(() => parsePlan({ rowFill: value }), { status: 400 })
  for (const [fills, version] of [[[], 0], [null, 0], [{ unknown: '#E9F6ED' }, 0], [{ notes: 'red' }, 0], [{}, -1], [{}, '1'], [{}, 4294967295]]) {
    assert.throws(() => parseColumnFills(fills, version), { status: 400 })
  }
})

test('planning category columns can be renamed, reordered, and added with validation', () => {
  const parsed = parseCategoryColumns(['T恤', '新品类'], 3, ['新品类'])
  assert.deepEqual(parsed.categories, ['T恤', '新品类'])
  assert.deepEqual(parsed.launchTotalCategories, ['新品类'])
  assert.equal(parsed.version, 3)
  assert.throws(() => parsePlan({ categoryPlans: { 新品类: '4' } }), { status: 400 })
  assert.equal(parsePlan({ launchDate: '2026-12-08', categoryPlans: { 新品类: '4', T恤: '10' } }, parsed.categories, parsed.launchTotalCategories).launchTotal, 4)
  assert.throws(() => parseCategoryColumns(['T恤'], 1, ['不存在']), { status: 400 })
  for (const values of [[], [''], ['重复', '重复'], ['a'.repeat(41)], Array.from({ length: 61 }, (_, i) => `列${i}`)]) {
    assert.throws(() => parseCategoryColumns(values, 0), { status: 400 })
  }
})

test('planning API persists, filters, lists all records and prevents conflicting writes in temporary tables', {
  skip: process.env.RUN_MYSQL_PLANNING_TESTS !== '1',
}, async t => {
  const connection = await database.getConnection()
  const original = { execute: database.execute, query: database.query, getConnection: database.getConnection }
  const originalUploadDirectory = config.uploadDirectory
  const attachmentDirectory = await mkdtemp(join(tmpdir(), 'planning-attachments-'))
  config.uploadDirectory = attachmentDirectory
  let server
  try {
    await connection.query((await readFile(new URL('../migrations/055_create_enterprise_planning.sql', import.meta.url), 'utf8')).replace('CREATE TABLE IF NOT EXISTS', 'CREATE TEMPORARY TABLE'))
    await connection.query(await readFile(new URL('../migrations/056_extend_enterprise_planning.sql', import.meta.url), 'utf8'))
    await connection.query('INSERT INTO `企业规划` (`规划名称`,`规划内容`,`复盘说明`,`上新日期`,`备注`,`品类计划`) VALUES (?,?,?,?,?,?)', ['废弃名称', '废弃正文', '废弃复盘', '2026-12-03', '保留的备注', JSON.stringify({ 连衣裙: '8款' })])
    await connection.query(await readFile(new URL('../migrations/057_retire_enterprise_plan_title.sql', import.meta.url), 'utf8'))
    await connection.query(await readFile(new URL('../migrations/058_add_enterprise_planning_fields.sql', import.meta.url), 'utf8'))
    await connection.query(await readFile(new URL('../migrations/059_add_enterprise_planning_warmup.sql', import.meta.url), 'utf8'))
    await t.test('cleanup migration drops retired columns while preserving records and active data', async () => {
      const [before] = await connection.query('SELECT `记录ID`,`预热日期`,`上新日期`,`上新总量`,`核心季节`,`营销重点`,`品类计划`,`趋势需求`,`趋势备注`,`备注`,`创建时间`,`更新时间`,`版本` FROM `企业规划` ORDER BY `记录ID`')
      await connection.query(await readFile(new URL('../migrations/060_drop_unused_enterprise_planning_fields.sql', import.meta.url), 'utf8'))
      const [fields] = await connection.query('SHOW COLUMNS FROM `企业规划`')
      assert.equal(fields.length, 13)
      for (const field of ['规划名称', '规划内容', '复盘说明']) assert.equal(fields.some(column => column.Field === field), false)
      const [after] = await connection.query('SELECT * FROM `企业规划` ORDER BY `记录ID`')
      assert.deepEqual(after.map(row => ({ ...row })), before.map(row => ({ ...row })))
      await connection.query(await readFile(new URL('../migrations/061_add_enterprise_planning_row_fill.sql', import.meta.url), 'utf8'))
      await connection.query((await readFile(new URL('../migrations/062_create_enterprise_planning_format.sql', import.meta.url), 'utf8')).replace('CREATE TABLE IF NOT EXISTS', 'CREATE TEMPORARY TABLE'))
      for (const migration of ['090_add_enterprise_planning_columns_and_pins.sql', '091_add_enterprise_planning_total_columns.sql']) {
        for (const statement of (await readFile(new URL('../migrations/' + migration, import.meta.url), 'utf8')).split(';').map(value => value.trim()).filter(Boolean)) await connection.query(statement)
      }
      const legacy = await getPlan('1', connection)
      assert.equal(legacy.rowFill, null)
      for (const key of ['title', 'description', 'review']) assert.equal(key in legacy, false)
      assert.equal(legacy.notes, '保留的备注')
      assert.deepEqual(legacy.categoryPlans, { 连衣裙: '8款' })
      const [indexes] = await connection.query('SHOW INDEX FROM `企业规划`')
      assert.ok(indexes.some(index => index.Key_name === 'PRIMARY'))
      assert.ok(indexes.some(index => index.Key_name === '企业规划_上新日期'))
      await connection.query('DELETE FROM `企业规划` WHERE `记录ID`=1')
    })
    await connection.query('CREATE TEMPORARY TABLE users (id BIGINT PRIMARY KEY, is_active TINYINT, session_version INT)')
    await connection.query('INSERT INTO users VALUES (1,1,0),(2,0,0)')
    database.execute = connection.execute.bind(connection)
    database.query = connection.query.bind(connection)
    database.getConnection = async () => new Proxy(connection, { get(target, property) {
      if (property === 'release') return () => {}
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    } })
    const app = express()
    app.use('/planning/batch', express.json({ limit: '768kb' }))
    app.use(express.json({ limit: '16kb' }))
    app.use((request, _response, next) => {
      request.session = { userId: request.get('x-test-user'), userVersion: 0 }; next()
    })
    app.use('/planning', planningRouter)
    app.use((_error, _request, response, _next) => response.status(500).json({ error: 'test failure' }))
    server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)) })
    const base = `http://127.0.0.1:${server.address().port}/planning`
    const request = (path = '', method = 'GET', body, user = '1', origin = 'http://localhost:5173') => fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', ...(user ? { 'x-test-user': user } : {}), ...(origin ? { Origin: origin } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    let plan
    await t.test('requires active login and allowed origins', async () => {
      assert.equal((await request('', 'GET', undefined, '')).status, 401)
      assert.equal((await request('', 'GET', undefined, '2')).status, 401)
      assert.equal((await request('', 'POST', { notes: '拒绝写入' }, '1', '')).status, 403)
      assert.equal((await request('', 'POST', { notes: '拒绝写入' }, '1', 'https://other.example')).status, 403)
      assert.equal((await request('', 'POST', { launchDate: '2026-02-29' })).status, 400)
      assert.equal((await request('/attachments/' + 'a'.repeat(64) + '.png', 'GET', undefined, '')).status, 401)
      assert.equal((await request('/attachments/' + 'a'.repeat(64) + '.png')).status, 404)
      assert.equal((await request('/attachments/invalid.png')).status, 404)
    })
    await t.test('preserves arrangements, sums quantities and computes warmup across the year boundary', async () => {
      const response = await request('', 'POST', { launchDate: '2027-01-03', seasons: ['春季'],
        categoryPlans: { 连衣裙: '159-219', 衬衫: '8款' }, marketingFocus: "首发%_测试'", launchTotal: 999,
        trendDemands: { tops: '上装需求', bottoms: '下装需求', outerwear: '外套需求' } })
      assert.equal(response.status, 201)
      plan = (await response.json()).plan
      assert.equal(plan.warmupDate, '2026-12-27')
      assert.equal(plan.categoryCount, 2)
      assert.equal(plan.version, 1)
      assert.equal(plan.launchTotal, 8)
      assert.deepEqual(plan.trendDemands, { tops: '上装需求', bottoms: '下装需求', outerwear: '外套需求' })
      for (const key of ['title', 'description', 'review']) assert.equal(key in plan, false)
      const stored = (await connection.query('SELECT `品类计划` AS categories, `上新总量` AS total, `趋势需求` AS demands FROM `企业规划`'))[0][0]
      assert.equal(stored.total, 8)
      assert.deepEqual(stored.demands, { tops: '上装需求', bottoms: '下装需求', outerwear: '外套需求' })
      assert.deepEqual(stored.categories, { 连衣裙: '159-219', 衬衫: '8款' })
      const list = await request()
      assert.equal(list.headers.get('cache-control'), 'no-store')
      assert.equal((await list.json()).total, 1)
    })
    await t.test('filters literal search, year and season and rejects invalid queries', async () => {
      assert.equal((await (await request('?search=%25_')).json()).total, 1)
      assert.equal((await (await request('?year=2027&season=' + encodeURIComponent('春季'))).json()).total, 1)
      assert.equal((await (await request('?year=2026')).json()).total, 0)
      assert.equal((await request('?search=a&search=b')).status, 400)
      assert.equal((await request('?year=2027%27')).status, 400)
    })
    await t.test('updates and clears fields while stale versions and missing IDs cannot overwrite data', async () => {
      const payload = { launchDate: null, launchTotal: 12, trendDemands: { tops: '更新上装' }, seasons: [], categoryPlans: {}, marketingFocus: '<script>literal</script>', notes: '已修改', version: 1 }
      const updated = await request('/' + plan.id, 'PATCH', payload)
      assert.equal(updated.status, 200)
      const saved = (await updated.json()).plan
      assert.equal(saved.version, 2)
      assert.equal(saved.launchTotal, null)
      assert.deepEqual(saved.trendDemands, { tops: '更新上装', bottoms: '', outerwear: '' })
      assert.equal(saved.launchDate, null)
      assert.equal(saved.warmupDate, null)
      assert.deepEqual(saved.categoryPlans, {})
      assert.equal(saved.marketingFocus, '<script>literal</script>')
      assert.equal((await request('/' + plan.id, 'PATCH', { ...payload, notes: '冲突' })).status, 409)
      assert.equal((await request('/9999999', 'PATCH', payload)).status, 404)
      assert.equal((await request('/invalid', 'PATCH', payload)).status, 400)
      assert.equal((await request('/' + plan.id, 'PATCH', { ...payload, version: null })).status, 400)
      assert.equal((await (await request()).json()).plans[0].notes, '已修改')
      assert.equal((await (await request('?search=' + encodeURIComponent('已修改'))).json()).total, 1)
      const cleared = await request('/' + plan.id, 'PATCH', { ...payload, version: 2, launchTotal: null, trendDemands: {} })
      assert.equal(cleared.status, 200)
      const clearedPlan = (await cleared.json()).plan
      assert.equal(clearedPlan.launchTotal, null)
      assert.deepEqual(clearedPlan.trendDemands, { tops: '', bottoms: '', outerwear: '' })
    })
    await t.test('recalculates totals for legacy reads, single edits, batch edits and date clearing', async () => {
      const current = await getPlan(plan.id, connection)
      const categoryPlans = Object.fromEntries(categoryOrder.map(name => [name, '1']))
      const response = await request('/' + current.id, 'PATCH', { version: current.version, launchDate: '2026-12-08', categoryPlans, launchTotal: 999 })
      assert.equal(response.status, 200)
      const saved = (await response.json()).plan
      assert.equal(saved.launchTotal, 21)
      const storedTotal = async () => (await connection.execute('SELECT `上新总量` AS total FROM `企业规划` WHERE `记录ID`=?', [current.id]))[0][0].total
      assert.equal(await storedTotal(), 21)
      await connection.execute('UPDATE `企业规划` SET `上新总量`=999 WHERE `记录ID`=?', [current.id])
      assert.equal((await getPlan(current.id, connection)).launchTotal, 21)
      assert.equal((await (await request()).json()).plans.find(row => row.id === current.id).launchTotal, 21)
      const batch = await request('/batch', 'PATCH', { plans: [{ id: saved.id, version: saved.version,
        launchDate: saved.launchDate, categoryPlans: { ...categoryPlans, 牛仔裤: '10\n保留备注' }, launchTotal: 1 }] })
      assert.equal(batch.status, 200)
      const changed = (await batch.json()).plans[0]
      assert.equal(changed.launchTotal, 30)
      assert.equal(await storedTotal(), 30)
      const cleared = await request('/' + current.id, 'PATCH', { version: changed.version, launchDate: null, categoryPlans, launchTotal: 555 })
      assert.equal(cleared.status, 200)
      assert.equal((await cleared.json()).plan.launchTotal, null)
      assert.equal(await storedTotal(), null)
    })
    await t.test('batch edits validate before writing and roll back every row on a stale version', async () => {
      assert.equal((await request('/batch', 'PATCH', { plans: [] })).status, 400)
      const second = (await (await request('', 'POST', { notes: '批量第二行', launchDate: '2020-01-01' })).json()).plan
      const current = await getPlan(plan.id, connection)
      const payload = { plans: [
        { id: current.id, version: current.version, notes: '整表修改第一行', warmupOverride: '2026-12-02' },
        { id: second.id, version: second.version + 1, notes: '整表修改第二行', launchTotal: 0 },
      ] }
      assert.equal((await request('/batch', 'PATCH', payload, '', '')).status, 401)
      assert.equal((await request('/batch', 'PATCH', payload, '1', '')).status, 403)
      assert.equal((await request('/batch', 'PATCH', payload)).status, 409)
      assert.equal((await getPlan(current.id, connection)).notes, current.notes)
      assert.equal((await getPlan(current.id, connection)).version, current.version)
      assert.equal((await getPlan(current.id, connection)).warmupOverride, null)
      payload.plans[1].version = second.version
      assert.equal((await request('/batch', 'PATCH', { plans: [payload.plans[0], payload.plans[0]] })).status, 400)
      assert.equal((await request('/batch', 'PATCH', { plans: [payload.plans[0], { ...payload.plans[1], launchTotal: -1 }] })).status, 400)
      assert.equal((await getPlan(current.id, connection)).notes, current.notes)
      const saved = await request('/batch', 'PATCH', payload)
      assert.equal(saved.status, 200)
      assert.equal((await saved.json()).plans.length, 2)
      assert.equal((await getPlan(current.id, connection)).warmupDate, '2026-12-02')
      assert.equal((await getPlan(second.id, connection)).launchTotal, null)
      const listed = (await (await request()).json()).plans
      assert.deepEqual(listed.map(row => row.id), [current.id, second.id])
      // Reset the explicit preheat date to restore the automatic seven-day default.
      const reset = await request('/' + current.id, 'PATCH', { version: current.version + 1, launchDate: '2027-01-03', warmupOverride: null })
      assert.equal((await reset.json()).plan.warmupDate, '2026-12-27')
      await connection.execute('DELETE FROM `企业规划` WHERE `记录ID`=?', [second.id])
    })
    await t.test('persists row fills and global column fills atomically, including format-only saves', async () => {
      const initial = await (await request()).json()
      assert.deepEqual(initial.columnFills, {})
      assert.equal(initial.fillVersion, 0)
      assert.deepEqual(initial.fillPalette, fillPalette)
      const current = await getPlan(plan.id, connection)
      const input = { id: current.id, version: current.version, launchDate: current.launchDate, categoryPlans: current.categoryPlans, rowFill: '#FFF5D6', notes: current.notes }
      const formatted = await request('/batch', 'PATCH', { plans: [input], columnFills: { 'category:T恤': '#E9F6ED', launchDate: '#EAF0FF' }, fillVersion: 0 })
      assert.equal(formatted.status, 200)
      const saved = await formatted.json()
      assert.equal(saved.plans[0].rowFill, '#FFF5D6')
      assert.equal(saved.fillVersion, 1)
      assert.deepEqual(saved.columnFills, { 'category:T恤': '#E9F6ED', launchDate: '#EAF0FF' })
      const listed = await (await request('?year=1000')).json()
      assert.equal(listed.plans.length, 0)
      assert.deepEqual(listed.columnFills, saved.columnFills)
      assert.equal((await getPlan(current.id, connection)).rowFill, '#FFF5D6')
      const staleRow = await request('/batch', 'PATCH', { plans: [input], columnFills: { notes: '#F0F0F2' }, fillVersion: 1 })
      assert.equal(staleRow.status, 409)
      assert.equal((await (await request()).json()).fillVersion, 1)
      assert.deepEqual((await (await request()).json()).columnFills, saved.columnFills)
      const staleFormat = await request('/batch', 'PATCH', { plans: [{ ...input, version: saved.plans[0].version, rowFill: '#F1EDFF' }], columnFills: {}, fillVersion: 0 })
      assert.equal(staleFormat.status, 409)
      assert.equal((await getPlan(current.id, connection)).rowFill, '#FFF5D6')
      const legacyUpdate = await request('/' + current.id, 'PATCH', { version: saved.plans[0].version, launchDate: current.launchDate, categoryPlans: current.categoryPlans, notes: '旧客户端保留填色' })
      assert.equal(legacyUpdate.status, 200)
      assert.equal((await legacyUpdate.json()).plan.rowFill, '#FFF5D6')
      const before = await getPlan(current.id, connection)
      const columnOnly = await request('/batch', 'PATCH', { plans: [], columnFills: { 'trend:outerwear': '#F1EDFF' }, fillVersion: 1 })
      assert.equal(columnOnly.status, 200)
      assert.equal((await columnOnly.json()).fillVersion, 2)
      assert.deepEqual(await getPlan(current.id, connection), before)
      for (const invalid of [{ plans: [], columnFills: { notes: 'red' }, fillVersion: 2 }, { plans: [], columnFills: { title: '#FFF5D6' }, fillVersion: 2 }, { plans: [], fillVersion: 2 }]) {
        assert.equal((await request('/batch', 'PATCH', invalid)).status, 400)
      }
      const clear = await request('/batch', 'PATCH', { plans: [{ ...input, version: before.version, rowFill: null }], columnFills: {}, fillVersion: 2 })
      assert.equal(clear.status, 200)
      assert.equal((await clear.json()).plans[0].rowFill, null)
      assert.deepEqual((await (await request()).json()).columnFills, {})
    })
    await t.test('returns all 33 records together and saves edits beyond the old page boundary', async () => {
      await connection.query('INSERT INTO `企业规划` (`备注`) VALUES ?', [Array.from({ length: 32 }, (_, index) => ['整页测试' + index])])
      const all = await (await request()).json()
      assert.equal(all.total, 33)
      assert.equal(all.plans.length, 33)
      assert.equal('page' in all, false)
      assert.equal('pageSize' in all, false)
      const payload = all.plans.map(({ id, version, warmupOverride, launchDate, launchTotal, seasons, marketingFocus, categoryPlans, trendDemands, trendNotes }, index) => ({
        id, version, warmupOverride, launchDate, launchTotal, seasons, marketingFocus, categoryPlans, trendDemands, trendNotes, notes: '整表修改-' + index,
      }))
      const saved = await request('/batch', 'PATCH', { plans: payload })
      assert.equal(saved.status, 200)
      assert.equal((await saved.json()).plans.length, 33)
      const refreshed = await (await request()).json()
      assert.deepEqual(refreshed.plans.map(row => row.notes), payload.map(row => row.notes))
      assert.equal((await (await request('?search=' + encodeURIComponent('整表修改-'))).json()).plans.length, 33)
    })
    await t.test('deletes only the selected unchanged record with active login and a valid origin', async () => {
      const [before] = await connection.query('SELECT * FROM `企业规划` ORDER BY `记录ID`')
      const target = (await (await request('', 'POST', { launchDate: '2026-12-08', notes: '待删除记录' })).json()).plan
      const path = '/' + target.id
      const payload = { version: target.version }
      assert.equal((await request(path, 'DELETE', payload, '')).status, 401)
      assert.equal((await request(path, 'DELETE', payload, '2')).status, 401)
      assert.equal((await request(path, 'DELETE', payload, '1', '')).status, 403)
      assert.equal((await request(path, 'DELETE', payload, '1', 'https://other.example')).status, 403)
      for (const invalid of [undefined, {}, [], { version: 0 }, { version: -1 }, { version: 1.5 }, { version: '1' }, { version: 4294967296 }, { version: 1, all: true }]) {
        assert.equal((await request(path, 'DELETE', invalid)).status, 400)
      }
      assert.equal((await request('/invalid', 'DELETE', payload)).status, 400)
      const changed = await request(path, 'PATCH', { ...payload, notes: '已更新，不可按旧版本误删' })
      assert.equal(changed.status, 200)
      assert.equal((await request(path, 'DELETE', payload)).status, 409)
      assert.equal((await getPlan(target.id, connection)).notes, '已更新，不可按旧版本误删')
      const deleted = await request(path, 'DELETE', { version: target.version + 1 })
      assert.equal(deleted.status, 204)
      assert.equal(await deleted.text(), '')
      assert.equal((await request(path, 'DELETE', { version: target.version + 1 })).status, 404)
      await assert.rejects(getPlan(target.id, connection), { status: 404 })
      const [after] = await connection.query('SELECT * FROM `企业规划` ORDER BY `记录ID`')
      assert.deepEqual(after, before)
    })
    await t.test('selects persisted total columns, migrates renamed category data, and recomputes saved totals', async () => {
      const existing = (await (await request('', 'POST', { launchDate: '2026-12-08', categoryPlans: { 连衣裙: '5', T恤: '7' } })).json()).plan
      const categories = [...categoryOrder.filter(name => name !== '连衣裙'), '连身裙', '新品类']
      const saved = await request('/columns', 'PATCH', { categories, launchTotalCategories: ['T恤'], renames: { 连衣裙: '连身裙' }, version: 0 })
      assert.equal(saved.status, 200)
      const settings = await saved.json()
      assert.deepEqual(settings.categoryOrder, categories)
      assert.deepEqual(settings.launchTotalCategories, ['T恤'])
      assert.equal(settings.categoryVersion, 1)
      const migrated = await getPlan(existing.id, connection)
      assert.deepEqual(migrated.categoryPlans, { 连身裙: '5', T恤: '7' })
      assert.equal(migrated.launchTotal, 7)
      assert.equal(migrated.version, existing.version + 1)
      assert.equal((await request('/columns', 'PATCH', { categories, launchTotalCategories: ['不存在'], renames: {}, version: 1 })).status, 400)
    })
    await t.test('uploads supported trend images to an authenticated field', async () => {
      const target = (await (await request('', 'POST', { launchDate: '2026-12-08', notes: '图片附件测试' })).json()).plan
      const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9p8AAAAASUVORK5CYII=', 'base64')
      const upload = (content, field = 'tops', headers = {}) => fetch(`${base}/${target.id}/attachments/${field}`, {
        method: 'POST', body: content, headers: { 'Content-Type': 'application/octet-stream', 'X-Plan-Version': String(target.version),
          'X-File-Name': encodeURIComponent('趋势参考.png'), 'x-test-user': '1', Origin: 'http://localhost:5173', ...headers },
      })
      assert.equal((await upload(Buffer.from('not image'))).status, 400)
      assert.equal((await upload(image, 'marketingFocus')).status, 400)
      assert.equal((await upload(image, 'tops', { Origin: 'https://other.example' })).status, 403)
      const response = await upload(image)
      assert.equal(response.status, 201)
      const saved = (await response.json()).plan
      assert.match(saved.trendDemands.tops, /^\[趋势参考\]\(\/api\/enterprise-planning\/attachments\/[a-f0-9]{64}\.png\)$/)
      assert.equal(saved.version, target.version + 1)
      const files = await readdir(join(attachmentDirectory, '.enterprise-planning-attachments'))
      assert.equal(files.length, 1)
      const imageName = /\/([a-f0-9]{64}\.png)\)$/.exec(saved.trendDemands.tops)?.[1]
      const served = await fetch(`${base}/attachments/${imageName}`, { headers: { 'x-test-user': '1' } })
      assert.equal(served.status, 200)
      assert.match(served.headers.get('content-type') || '', /image\/png/)
      assert.deepEqual(Buffer.from(await served.arrayBuffer()), image)
    })
  } finally {
    if (server) await new Promise(resolve => server.close(resolve))
    database.execute = original.execute; database.query = original.query; database.getConnection = original.getConnection
    config.uploadDirectory = originalUploadDirectory
    await rm(attachmentDirectory, { recursive: true, force: true })
    await connection.query('DROP TEMPORARY TABLE IF EXISTS `企业规划`')
    await connection.query('DROP TEMPORARY TABLE IF EXISTS `企业规划表格设置`')
    await connection.query('DROP TEMPORARY TABLE IF EXISTS users')
    connection.release()
  }
})
