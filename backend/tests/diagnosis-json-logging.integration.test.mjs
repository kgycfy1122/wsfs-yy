import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { database } from '../dist/db.js'

test('compact JSON patches preserve every diagnosis history entry and reduce row log bytes', {
  skip: process.env.RUN_MYSQL_UPLOAD_TESTS !== '1',
}, async t => {
  const schema = 'operations_logging_test_' + randomUUID().replaceAll('-', '')
  const connection = await database.getConnection()
  let created = false
  try {
    await connection.query('CREATE DATABASE `' + schema + '`'); created = true
    for (const table of ['baseline', 'optimized']) await connection.query('CREATE TABLE `' + schema + '`.`' + table + '` (id INT PRIMARY KEY,journal JSON NULL)')
    const history = Array.from({ length: 25 }, (_, i) => ({ id: String(i), status: 'completed', crowd: { message: 'history'.repeat(150) }, keyword: { message: 'history'.repeat(150) } }))
    const seed = Array.from({ length: 100 }, (_, i) => [i, JSON.stringify(history)])
    for (const table of ['baseline', 'optimized']) await connection.query('INSERT INTO `' + schema + '`.`' + table + '` (id,journal) VALUES ?', [seed])
    const job = JSON.stringify({ id: 'new-upload', status: 'pending', statistics_date: '2026-12-03', attempts: 0 })
    const measures = []
    for (const table of ['baseline', 'optimized']) {
      await connection.query(table === 'baseline' ? "SET SESSION binlog_row_image='FULL', SESSION binlog_row_value_options=''" : "SET SESSION binlog_row_image='MINIMAL', SESSION binlog_row_value_options='PARTIAL_JSON'")
      const [[start]] = await connection.query('SHOW MASTER STATUS')
      const begun = performance.now()
      if (table === 'baseline') await connection.query('UPDATE `' + schema + '`.`' + table + "` SET journal=JSON_ARRAY_APPEND(COALESCE(journal,JSON_ARRAY()),'$',CAST(? AS JSON))", [job])
      else await connection.query('UPDATE `' + schema + '`.`' + table + "` SET journal=JSON_SET(journal,CONCAT('$[',JSON_LENGTH(journal),']'),CAST(? AS JSON))", [job])
      const ms = performance.now() - begun
      const [[end]] = await connection.query('SHOW MASTER STATUS')
      assert.equal(end.File, start.File)
      const [events] = await connection.query('SHOW BINLOG EVENTS IN ? FROM ' + Number(start.Position) + ' LIMIT 10000', [start.File])
      const ownEvents = events.filter(e => Number(e.Pos) < Number(end.Position))
      const maps = ownEvents.filter(e => e.Event_type === 'Table_map' && e.Info.replaceAll('`', '').includes(schema + '.' + table))
      const tableIds = new Set(maps.map(e => /table_id:\s*(\d+)/.exec(e.Info)?.[1]))
      const rowEvents = ownEvents.filter(e => /rows/i.test(e.Event_type) && tableIds.has(/table_id:\s*(\d+)/.exec(e.Info)?.[1]))
      assert.ok(rowEvents.length, JSON.stringify(ownEvents.slice(0, 5).map(e => ({ type: e.Event_type, info: e.Info }))))
      measures.push({ variant: table, rows: seed.length, ms: Number(ms.toFixed(2)), rowLogBytes: rowEvents.reduce((n, e) => n + Number(e.End_log_pos) - Number(e.Pos), 0), eventTypes: [...new Set(rowEvents.map(e => e.Event_type))] })
    }
    const [a] = await connection.query('SELECT id,journal FROM `' + schema + '`.`baseline` ORDER BY id')
    const [b] = await connection.query('SELECT id,journal FROM `' + schema + '`.`optimized` ORDER BY id')
    assert.deepEqual(a, b)
    assert.ok(measures[1].rowLogBytes < measures[0].rowLogBytes / 10)
    t.diagnostic(JSON.stringify({ measures, identicalHistories: true, reductionPercent: Number((100 * (1 - measures[1].rowLogBytes / measures[0].rowLogBytes)).toFixed(3)) }))
  } finally {
    if (created) await connection.query('DROP DATABASE `' + schema + '`')
    connection.release()
    await database.end()
  }
})
