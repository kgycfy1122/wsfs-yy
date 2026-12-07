import { readTestMigration } from './current-schema-helpers.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createConnection } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { cooperationRecord, uniqueCooperationRecords, syncSummaryCooperation } from '../dist/sync-summary-cooperation.js'

test('cooperation import validates exact text IDs and rejects conflicting duplicate values', () => {
  assert.deepEqual(cooperationRecord(['1087470800545', ' 主推 ']), ['1087470800545', '主推'])
  assert.deepEqual(cooperationRecord(['1', '']), ['1', null])
  assert.deepEqual(cooperationRecord(['1', null]), ['1', null])
  assert.throws(() => cooperationRecord([1087470800545, '主推']), /完整数字文本/)
  assert.throws(() => cooperationRecord(['1e10', '主推']), /完整数字文本/)
  assert.deepEqual(cooperationRecord(['1', ['主推']]), ['1', '主推'])
  assert.deepEqual(cooperationRecord(['1', []]), ['1', null])
  assert.throws(() => cooperationRecord(['1', ['主推', '次推']]), /只有一个/)
  assert.throws(() => cooperationRecord(['1', { name: '主推' }]), /不是文本/)
  assert.throws(() => cooperationRecord(['1', 'x'.repeat(81)]), /无效/)
  assert.deepEqual(uniqueCooperationRecords([['1', '主推'], ['1', '主推']]), [['1', '主推']])
  assert.throws(() => uniqueCooperationRecords([['1', null], ['1', '主推']]), /不同合作级别/)
})

test('cooperation sync updates only matched summary fields, is atomic and idempotent', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1',
}, async () => {
  const schema = 'operations_cooperation_test_' + randomUUID().replaceAll('-', '')
  assert.match(schema, /^operations_cooperation_test_[a-f0-9]{32}$/)
  const connection = await createConnection({ host: config.database.host, port: config.database.port,
    user: config.database.user, password: config.database.password, charset: 'utf8mb4' })
  let created = false
  try {
    await connection.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    created = true
    await connection.query('USE `' + schema + '`')
    await connection.query('CREATE TABLE `诊断数据` (`商品ID` VARCHAR(128) NOT NULL PRIMARY KEY, `人群诊断` LONGTEXT NULL)')
    await connection.query(await readTestMigration(new URL('../migrations/044_add_summary_cooperation_level.sql', import.meta.url), 'utf8'))
    await connection.query("INSERT INTO `诊断数据` (`商品ID`,`人群诊断`,`合作等级`) VALUES ('1','保留原诊断',NULL),('2',NULL,'暂停'),('3',NULL,'次推')")
    const snapshot = async () => (await connection.query('SELECT * FROM `诊断数据` ORDER BY `商品ID`'))[0]
    const original = await snapshot(), rows = [['1', '主推'], ['2', null], ['4', '爆款']]
    const preview = await syncSummaryCooperation(connection, rows)
    assert.equal(preview.matchedProducts, 2)
    assert.equal(preview.changedProducts, 2)
    assert.deepEqual(preview.unmatchedIds, ['4'])
    assert.deepEqual(await snapshot(), original)
    let backup
    const result = await syncSummaryCooperation(connection, rows, true, async (before) => { backup = before })
    assert.equal(backup.length, 2)
    assert.equal(result.changedProducts, 2)
    assert.deepEqual(await snapshot(), [
      { 商品ID: '1', 人群诊断: '保留原诊断', 合作等级: '主推' },
      { 商品ID: '2', 人群诊断: null, 合作等级: null },
      { 商品ID: '3', 人群诊断: null, 合作等级: '次推' },
    ])
    assert.equal((await syncSummaryCooperation(connection, rows, true)).changedProducts, 0)
    const saved = await snapshot()
    await assert.rejects(syncSummaryCooperation(connection, [['1', '停止']], true, async () => { throw new Error('backup failed') }), /backup failed/)
    assert.deepEqual(await snapshot(), saved)
    const commit = connection.commit.bind(connection)
    connection.commit = async () => { throw new Error('commit failed') }
    try { await assert.rejects(syncSummaryCooperation(connection, [['1', '停止']], true), /commit failed/) } finally { connection.commit = commit }
    assert.deepEqual(await snapshot(), saved)
    await assert.rejects(syncSummaryCooperation(connection, [['1', '主推'], ['1', '停止']], true), /不同合作级别/)
    assert.deepEqual(await snapshot(), saved)
  } finally {
    if (created) await connection.query('DROP DATABASE `' + schema + '`')
    await connection.end(); await database.end()
  }
})
