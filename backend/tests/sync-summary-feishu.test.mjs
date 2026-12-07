import { readTestMigration } from './current-schema-helpers.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPool } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { summarySourceRow, summaryFieldMappings, importSummarySource } from '../dist/sync-summary-feishu.js'

const row = (id) => [id, '1.新品主推\n2.新品主推_智能出价', '1.人群动销', '💚增加预算', '升至钱袋5',
  '原始诊断\n第二行', '💛维持预算', null, '人群诊断原文', '2026-11-24', '2026-11-20']
const source = rows => ({ tableId: 'tblkaJgUIVPt3YZW', viewId: 'vewU7IErfj', revision: 1, readRows: rows.length, duplicates: 0, rows })

test('maps exactly ten fields, preserving original text and source dates', () => {
  assert.equal(summaryFieldMappings.length, 11)
  assert.deepEqual(summarySourceRow(row('123')), row('123'))
  assert.deepEqual(summaryFieldMappings.slice(-2), [['关键词诊断日期', '关键词诊断日'], ['人群诊断日期', '人群诊断日']])
  assert.deepEqual(summarySourceRow(['123', ...Array(10).fill('')]), ['123', ...Array(10).fill(null)])
  for (const invalid of ['2026-02-30', '2026/11/24', '2026-11-24\n2026-11-25']) {
    const values = row('123'); values[9] = invalid
    assert.throws(() => summarySourceRow(values), /日期/)
  }
  const unsafe = row(9007199254740992)
  assert.throws(() => summarySourceRow(unsafe), /商品ID/)
  const objects = row('123'); objects[1] = { unexpected: true }
  assert.throws(() => summarySourceRow(objects), /类型/)
})

test('copies matched ten fields, derives crowd bags on plan changes and preserves keyword bags and unmatched products', {
  skip: process.env.RUN_MYSQL_UPLOAD_TESTS !== '1',
}, async () => {
  const schema = 'operations_feishu_test_' + randomUUID().replaceAll('-', '')
  assert.match(schema, /^operations_feishu_test_[a-f0-9]{32}$/)
  const original = database.getConnection
  const directory = await mkdtemp(join(tmpdir(), 'summary-feishu-'))
  let pool, created = false
  try {
    await database.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    created = true
    pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user,
      password: config.database.password, database: schema, charset: 'utf8mb4', connectionLimit: 3 })
    await pool.query('CREATE TABLE `诊断数据` (`商品ID` VARCHAR(128) NOT NULL PRIMARY KEY) ENGINE=InnoDB')
    await pool.query(await readTestMigration(new URL('../migrations/042_add_summary_promotion_fields.sql', import.meta.url), 'utf8'))
    await pool.query('INSERT INTO `诊断数据` (`商品ID`,`关键词钱袋`,`人群钱袋`,`关键词诊断`) VALUES ?', [[
      ['123', '已有关键词钱袋', '已有人群钱袋', '旧诊断'], ['456', null, null, '未匹配商品应保留'],
    ]])
    for (const file of ['045_initialize_crowd_bags.sql', '046_crowd_bag_on_insert.sql', '047_crowd_bag_on_plan_change.sql']) {
      await pool.query(await readTestMigration(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    }
    database.getConnection = pool.getConnection.bind(pool)
    const before = (await pool.query('SELECT * FROM `诊断数据` ORDER BY `商品ID`'))[0]
    const snapshot = source([row('123'), row('789')])
    const preview = await importSummarySource(snapshot, directory, false)
    assert.equal(preview.matchedProductIds, 1)
    assert.equal(preview.unmatchedProductIds, 1)
    assert.deepEqual((await pool.query('SELECT * FROM `诊断数据` ORDER BY `商品ID`'))[0], before)

    const applied = await importSummarySource(snapshot, directory, true)
    assert.equal(applied.changedProductIds, 1)
    const [matched] = await pool.query('SELECT *,CAST(`关键词诊断日` AS CHAR) kd,CAST(`人群诊断日` AS CHAR) cd FROM `诊断数据` WHERE `商品ID`=?', ['123'])
    assert.equal(matched[0]['关键词计划'], row('123')[1])
    assert.equal(matched[0]['关键词调整'], '💚增加预算')
    assert.equal(matched[0].kd, '2026-11-24')
    assert.equal(matched[0].cd, '2026-11-20')
    assert.equal(matched[0]['关键词钱袋'], '已有关键词钱袋')
    assert.equal(matched[0]['人群钱袋'], '钱袋4:常规动销')
    assert.deepEqual((await pool.query('SELECT * FROM `诊断数据` WHERE `商品ID`=?', ['456']))[0][0], before[1])
    assert.equal((await pool.query('SELECT COUNT(*) total FROM `诊断数据`'))[0][0].total, 2)
    assert.deepEqual(JSON.parse(await readFile(join(directory, 'before.json'), 'utf8')), JSON.parse(JSON.stringify(before)))

    const changed = source([row('123')]); changed.rows[0][5] = '应回滚的诊断'
    const rollbackDirectory = join(directory, 'rollback')
    const occupied = await mkdtemp(join(tmpdir(), 'summary-conflict-'))
    try {
      const { writeFile } = await import('node:fs/promises')
      await writeFile(join(occupied, 'receipt.json'), 'occupied')
      await assert.rejects(importSummarySource(changed, occupied, true), /EEXIST/)
      assert.equal((await pool.query('SELECT `关键词诊断` value FROM `诊断数据` WHERE `商品ID`=?', ['123']))[0][0].value, row('123')[5])
    } finally { await rm(occupied, { recursive: true, force: true }) }
    assert.equal((await importSummarySource(snapshot, rollbackDirectory, false)).changedProductIds, 0)
  } finally {
    database.getConnection = original
    if (pool) await pool.end()
    if (created) await database.query('DROP DATABASE `' + schema + '`')
    await database.end()
    await rm(directory, { recursive: true, force: true })
  }
})
