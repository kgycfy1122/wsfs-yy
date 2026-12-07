import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createPool } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { operationsColumns, parseOperationsFile } from '../dist/operations-import.js'
import { readTestMigration } from './current-schema-helpers.mjs'

test('existing product registration skips diagnosis updates while preserving insert and rollback semantics', {
  skip: process.env.RUN_MYSQL_UPLOAD_TESTS !== '1',
}, async t => {
  const schema = 'operations_registration_test_' + randomUUID().replaceAll('-', '')
  let pool, created = false
  try {
    await database.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    created = true
    pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user,
      password: config.database.password, database: schema, charset: 'utf8mb4', connectionLimit: 4, multipleStatements: true })
    await pool.query(await readTestMigration(new URL('../migrations/017_create_operations_main_table.sql', import.meta.url)))
    await pool.query('CREATE TABLE `诊断数据` (`商品ID` VARCHAR(128) PRIMARY KEY,`诊断任务记录` JSON NULL,`诊断任务队列` JSON NULL,`人群计划` TEXT NULL,`人群钱袋` TEXT NULL) ENGINE=InnoDB CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    for (const name of ['046_crowd_bag_on_insert.sql','047_crowd_bag_on_plan_change.sql']) await pool.query(await readTestMigration(new URL('../migrations/' + name, import.meta.url)))
    await pool.query('CREATE TABLE update_probes (product_id VARCHAR(128))')
    await pool.query('CREATE TRIGGER probe_summary_update AFTER UPDATE ON `诊断数据` FOR EACH ROW INSERT INTO update_probes VALUES (NEW.`商品ID`)')
    const file = process.env.OPERATIONS_UPLOAD_BENCHMARK_FILE
    const rows = file ? parseOperationsFile(await readFile(file), file).rows : Array.from({ length: 300 }, (_, i) => {
      const row = Array(26).fill(null); row[0] = '2025-11-16'; row[1] = String(1230000000000 + i); row[3] = 'STYLE-1'; return row
    })
    const history = JSON.stringify(Array.from({ length: 80 }, (_, i) => ({ id: String(i), status: 'completed', crowd: '历史诊断'.repeat(64), keyword: '历史诊断'.repeat(64) })))
    const ids = [...new Set(rows.map(row => row[1]))]
    for (let i = 0; i < ids.length; i += 100) await pool.query('INSERT INTO `诊断数据` (`商品ID`,`诊断任务记录`) VALUES ?', [ids.slice(i, i + 100).map(id => [id, history])])
    const checksum = async () => (await pool.query('SELECT BIT_XOR(CRC32(CAST(`诊断任务记录` AS CHAR))) value FROM `诊断数据`'))[0][0].value
    const before = await checksum()
    const sql = 'INSERT INTO `参谋数据` (' + operationsColumns.map(c => '`' + c + '`').join(',') + ') VALUES ? ON DUPLICATE KEY UPDATE `货号`=VALUES(`货号`)'
    const reports = []
    for (const [label, migration] of [['before', '070_restore_data_sync_trigger.sql'], ['after', '077_skip_existing_product_registration.sql']]) {
      await pool.query(await readTestMigration(new URL('../migrations/' + migration, import.meta.url)))
      if (label === 'after') await pool.query(await readTestMigration(new URL('../migrations/' + migration, import.meta.url)))
      const connection = await pool.getConnection()
      try {
        await connection.query("SET SESSION binlog_row_image='MINIMAL', SESSION binlog_row_value_options='PARTIAL_JSON'")
        await connection.beginTransaction()
        const started = performance.now()
        for (let offset = 0; offset < rows.length; offset += 250) await connection.query(sql, [rows.slice(offset, offset + 250)])
        const writeMs = Math.round(performance.now() - started)
        const [[probes]] = await connection.query('SELECT COUNT(*) total FROM update_probes')
        reports.push({ label, rows: rows.length, writeMs, summaryUpdates: probes.total })
        assert.equal(probes.total, label === 'before' ? rows.length : 0)
        await connection.rollback()
      } finally { connection.release() }
      assert.equal(await checksum(), before)
    }
    await t.test('new IDs register and missing IDs are restored on duplicate source writes', async () => {
      await pool.query("INSERT INTO `参谋数据` (`商品ID`,`统计日期`) VALUES ('new-product','2025-11-16')")
      await pool.query("UPDATE `诊断数据` SET `诊断任务记录`=CAST(? AS JSON) WHERE `商品ID`='new-product'", [history])
      await pool.query("INSERT INTO `参谋数据` (`商品ID`,`统计日期`) VALUES ('new-product','2025-11-17')")
      assert.deepEqual(JSON.parse((await pool.query("SELECT CAST(`诊断任务记录` AS CHAR) value FROM `诊断数据` WHERE `商品ID`='new-product'"))[0][0].value), JSON.parse(history))
      await pool.query("DELETE FROM `诊断数据` WHERE `商品ID`='new-product'")
      await pool.query("INSERT INTO `参谋数据` (`商品ID`,`统计日期`) VALUES ('new-product','2025-11-16') ON DUPLICATE KEY UPDATE `货号`='changed'")
      assert.equal((await pool.query("SELECT COUNT(*) total FROM `诊断数据` WHERE `商品ID`='new-product'"))[0][0].total, 1)
    })
    await t.test('concurrent same-product inserts preserve a single registry row', async () => {
      await Promise.all(['2025-11-18', '2025-11-19'].map(date => pool.query('INSERT INTO `参谋数据` (`商品ID`,`统计日期`) VALUES (?,?)', ['concurrent-product', date])))
      assert.equal((await pool.query("SELECT COUNT(*) total FROM `诊断数据` WHERE `商品ID`='concurrent-product'"))[0][0].total, 1)
    })
    await t.test('rollback removes newly registered IDs and blank IDs are ignored', async () => {
      const connection = await pool.getConnection()
      try {
        await connection.beginTransaction()
        await connection.query("INSERT INTO `参谋数据` (`商品ID`,`统计日期`) VALUES ('rolled-back','2025-11-16')")
        await connection.rollback()
      } finally { connection.release() }
      await pool.query("INSERT INTO `参谋数据` (`商品ID`,`统计日期`) VALUES ('   ','2025-11-16')")
      assert.equal((await pool.query("SELECT COUNT(*) total FROM `诊断数据` WHERE `商品ID` IN ('rolled-back','   ')"))[0][0].total, 0)
    })
    t.diagnostic(JSON.stringify({ reports, historicalSnapshotsUnchanged: true }))
  } finally {
    if (pool) await pool.end()
    if (created) await database.query('DROP DATABASE `' + schema + '`')
    await database.end()
  }
})
