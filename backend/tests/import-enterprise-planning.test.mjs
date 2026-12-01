import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { database } from '../dist/db.js'
import { importPlanningSource, planningSourceFields, readPlanningSource } from '../dist/import-enterprise-planning.js'

after(async () => { await database.end() })

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'enterprise-planning-import-'))
  const data = values => planningSourceFields.map(name => values[name] ?? null)
  const snapshot = { sourceUrl: 'test', baseToken: 'ShtTbpEyyaqfGmsinKqcSAUanbh', tableId: 'tbldCVB9T9Ag4Ez0', viewId: 'vew81Ty4yo',
    metadata: { table: { id: 'tbldCVB9T9Ag4Ez0' }, fields: planningSourceFields.map((name, index) => ({ name, id: 'field' + index })) },
    pages: [{ offset: 0, rev: 10, has_more: false, timezone: 'Asia/Shanghai', query_context: { record_scope: 'view_filtered_records' },
      field_id_list: planningSourceFields.map((_, index) => 'field' + index), record_id_list: ['first', 'price', 'empty'],
      data: [data({ 预热时间: '46324', 上新时间: '2026-11-05T00:00:00.000+08:00', 上新总量: '0', 核心季节: ['冬季'], 连衣裙: '159-219', 营销重点: '主题\n保留换行' }),
        data({ 上新总量: '0', 备注: '价格区间', T恤: '长袖119\n短袖79' }), data({ 上新总量: '0' })] }] }
  const save = () => writeFile(join(directory, 'source.json'), JSON.stringify(snapshot))
  await save()
  return { directory, snapshot, save }
}

test('planning source keeps Shanghai dates, price text and images while deriving totals', async () => {
  const { directory, snapshot, save } = await fixture()
  try {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXmcAAAAASUVORK5CYII=', 'base64')
    await mkdir(join(directory, 'attachments'))
    await writeFile(join(directory, 'attachments', 'fileToken.png'), png)
    snapshot.pages[0].data[0][planningSourceFields.indexOf('趋势&需求（上装）')] = [{ file_token: 'fileToken', name: 'image.png', size: png.length }]
    await save()
    const source = await readPlanningSource(directory)
    assert.equal(source.readRows, 3); assert.equal(source.rows.length, 2); assert.deepEqual(source.emptyRecordIds, ['empty'])
    assert.equal(source.rows[0].input.launchDate, '2026-11-05')
    assert.equal(source.rows[0].input.warmupOverride, null)
    assert.equal(source.rows[0].input.launchTotal, 0)
    assert.equal(source.rows[1].input.launchTotal, null)
    assert.equal(source.rows[0].input.categoryPlans['连衣裙'], '159-219')
    assert.equal(source.rows[0].input.marketingFocus, '主题\n保留换行')
    assert.equal(source.rows[1].input.categoryPlans['T恤'], '长袖119\n短袖79')
    assert.equal(source.attachments.length, 1)
    assert.match(source.rows[0].input.trendDemands.tops, /^\[image\.png\]\(\/api\/enterprise-planning\/attachments\/[a-f0-9]{64}\.png\)$/)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('planning source rejects partial views, duplicate records, changed revisions and missing attachments', async () => {
  const { directory, snapshot, save } = await fixture()
  const original = JSON.stringify(snapshot)
  try {
    for (const mutate of [
      value => { value.viewId = 'wrong' },
      value => { value.pages[0].has_more = true },
      value => { value.pages[0].record_id_list[1] = 'first' },
      value => { value.pages.push({ ...value.pages[0], offset: 3, rev: 11 }); value.pages[0].has_more = true },
      value => { value.pages[0].data[0][27] = [{ file_token: 'missing', name: 'image.png', size: 20 }] },
    ]) {
      const changed = JSON.parse(original); mutate(changed)
      await writeFile(join(directory, 'source.json'), JSON.stringify(changed))
      await assert.rejects(readPlanningSource(directory))
    }
    await save()
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('planning import previews without writes, appends, preserves existing records and is repeatable', { skip: process.env.RUN_MYSQL_PLANNING_TESTS !== '1' }, async () => {
  const { directory } = await fixture(), connection = await database.getConnection()
  try {
    const migrations = (await readdir(new URL('../migrations/', import.meta.url))).filter(name => /^0(55|56|57|58|59|60|61|62)_/.test(name)).sort()
    for (const name of migrations) {
      let sql = await readFile(new URL('../migrations/' + name, import.meta.url), 'utf8')
      sql = sql.replace('CREATE TABLE IF NOT EXISTS', 'CREATE TEMPORARY TABLE')
      await connection.query(sql)
    }
    await connection.query('INSERT INTO `企业规划` (`备注`) VALUES (?)', ['原有记录'])
    const [before] = await connection.query('SELECT * FROM `企业规划`')
    const source = await readPlanningSource(directory)
    const preview = await importPlanningSource(source, connection)
    assert.equal(preview.applied, false); assert.equal(preview.addedRows, 2)
    assert.equal((await connection.query('SELECT COUNT(*) AS n FROM `企业规划`'))[0][0].n, 1)
    const result = await importPlanningSource(source, connection, true)
    assert.equal(result.applied, true); assert.equal(result.addedRows, 2); assert.equal(result.afterCount, 3)
    assert.deepEqual((await connection.query('SELECT * FROM `企业规划` WHERE `记录ID`=1'))[0], before)
    const repeated = await importPlanningSource(source, connection, true)
    assert.equal(repeated.addedRows, 0); assert.equal(repeated.alreadyPresent, 2); assert.equal(repeated.afterCount, 3)
    const failed = { ...source, rows: source.rows.map((row, index) => ({ ...row, input: { ...row.input, notes: '本批回滚', ...(index === 1 ? { launchDate: '2026-12-08', categoryPlans: { T恤: '4294967296' } } : {}) } })) }
    await assert.rejects(importPlanningSource(failed, connection, true))
    assert.equal((await connection.query('SELECT COUNT(*) AS n FROM `企业规划`'))[0][0].n, 3)
  } finally {
    await connection.query('DROP TEMPORARY TABLE IF EXISTS `企业规划`')
    await connection.query('DROP TEMPORARY TABLE IF EXISTS `企业规划表格设置`'); connection.release()
    await rm(directory, { recursive: true, force: true })
  }
})
