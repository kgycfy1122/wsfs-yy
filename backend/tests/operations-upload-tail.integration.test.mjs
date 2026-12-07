import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { performance } from 'node:perf_hooks'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import express from 'express'
import { createPool } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { redisClient } from '../dist/redis.js'
import { operationsHeaders, parseOperationsFile } from '../dist/operations-import.js'
import { readDiagnosisJobs } from '../dist/taobao-diagnosis-journal.js'
import { readTestMigration } from './current-schema-helpers.mjs'

test('HTTP upload completes without broadcasting changes to existing product histories', {
  skip: process.env.RUN_MYSQL_UPLOAD_TESTS !== '1',
}, async t => {
  const schema = 'operations_tail_test_' + randomUUID().replaceAll('-', '')
  const original = { query: database.query, execute: database.execute, getConnection: database.getConnection, directory: config.uploadDirectory, name: config.database.name }
  const root = await mkdtemp(join(tmpdir(), 'operations-tail-test-'))
  let pool, server, created = false, historyWrites = 0
  try {
    const file = process.env.OPERATIONS_UPLOAD_BENCHMARK_FILE
    const filename = file ? basename(file) : '参谋数据.csv'
    const content = file ? await readFile(file) : Buffer.from(operationsHeaders.join(',') + '\n' + Array.from({ length: 1508 }, (_, i) => operationsHeaders.map((_, c) => c === 0 ? '2025-10-17' : c === 1 ? String(1230000000000 + i) : c === 3 ? 'STYLE-01' : '').join(',')).join('\n'))
    const expected = parseOperationsFile(content, filename)
    let queueSnapshot
    if (process.env.OPERATIONS_UPLOAD_REAL_QUEUE === '1') {
      const [[snapshot]] = await original.query.call(database, 'SELECT CAST(`诊断任务队列` AS CHAR) jobs FROM `诊断数据` WHERE `诊断任务队列` IS NOT NULL LIMIT 1')
      queueSnapshot = JSON.parse(snapshot.jobs)
    }
    await original.query.call(database, 'CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci'); created = true
    pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user, password: config.database.password, database: schema, charset: 'utf8mb4', connectionLimit: 5, multipleStatements: true })
    await pool.query('CREATE TABLE `库存下单批次` (id INT PRIMARY KEY,revision BIGINT NOT NULL)')
    await pool.query('INSERT INTO `库存下单批次` VALUES (1,0)')
    await pool.query(await readTestMigration(new URL('../migrations/017_create_operations_main_table.sql', import.meta.url)))
    await pool.query(await readTestMigration(new URL('../migrations/019_create_upload_imports.sql', import.meta.url)))
    await pool.query('CREATE TABLE `诊断数据` (`商品ID` VARCHAR(128) PRIMARY KEY,`诊断任务记录` JSON NULL,`人群诊断状态` JSON NULL,`关键词诊断状态` JSON NULL,`人群计划` TEXT NULL,`人群钱袋` TEXT NULL) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    for (const name of ['046_crowd_bag_on_insert.sql','047_crowd_bag_on_plan_change.sql','077_skip_existing_product_registration.sql']) await pool.query(await readTestMigration(new URL('../migrations/' + name, import.meta.url)))
    const history = Array.from({ length: 80 }, (_, i) => ({ id: randomUUID(), sequence_number: String(i + 1), upload_id: null, statistics_date: '2025-10-01', status: 'completed', attempts: 1, crowd: { message: '历史诊断'.repeat(128) }, keyword: { message: '历史诊断'.repeat(128) } }))
    const allIds = [...new Set(expected.rows.map(row => row[1]))]
    const seed = allIds.map((id, i) => [id, i < 100 ? JSON.stringify(history) : null])
    for (let i = 0; i < seed.length; i += 100) await pool.query('INSERT INTO `诊断数据` (`商品ID`,`诊断任务记录`) VALUES ?', [seed.slice(i, i + 100)])
    const migration = await readTestMigration(new URL('../migrations/076_separate_diagnosis_queue_metadata.sql', import.meta.url))
    await pool.query(migration)
    const originalQueueBytes = queueSnapshot ? Buffer.byteLength(JSON.stringify(queueSnapshot)) : null
    if (queueSnapshot) {
      if (process.env.OPERATIONS_UPLOAD_COMPACT_QUEUE === '1') for (const job of queueSnapshot) {
        if (!Array.isArray(job.product_ids)) continue
        const ids = job.product_ids
        job.product_ids_deflate = deflateRawSync(Buffer.from(JSON.stringify(ids))).toString('base64')
        assert.deepEqual(JSON.parse(inflateRawSync(Buffer.from(job.product_ids_deflate,'base64')).toString('utf8')), ids)
        delete job.product_ids
      }
      await pool.query('UPDATE `诊断数据` SET `诊断任务队列`=CAST(? AS JSON) WHERE `诊断任务队列` IS NOT NULL',[JSON.stringify(queueSnapshot)])
    }
    const compactQueueBytes = queueSnapshot ? Buffer.byteLength(JSON.stringify(queueSnapshot)) : null
    await pool.query('CREATE TABLE registry_updates (product_id VARCHAR(128))')
    await pool.query('CREATE TRIGGER probe_registry_updates AFTER UPDATE ON `诊断数据` FOR EACH ROW INSERT INTO registry_updates VALUES (NEW.`商品ID`)')
    const [[before]] = await pool.query('SELECT BIT_XOR(CRC32(CAST(`诊断任务记录` AS CHAR))) checksum FROM `诊断数据`')
    database.query = pool.query.bind(pool)
    database.execute = (sql, values) => sql.includes('FROM users') ? Promise.resolve([[{ role: 'admin', is_active: 1, session_version: 0 }], []]) : pool.execute(sql, values)
    database.getConnection = async () => {
      const connection = await pool.getConnection(), query = connection.query.bind(connection)
      connection.query = (...args) => {
        if (/^UPDATE.*诊断任务记录/s.test(String(args[0]))) historyWrites++
        return query(...args)
      }
      const release = connection.release.bind(connection)
      connection.release = () => { connection.query = query; connection.release = release; release() }
      return connection
    }
    config.uploadDirectory = root; config.database.name = schema
    if (!redisClient.isOpen) await redisClient.connect()
    const { default: router } = await import('../dist/routes/uploads.js')
    const app = express()
    app.use((request, _response, next) => { request.session = { userId: 'tail-test-admin', userVersion: 0 }; next() })
    app.use('/uploads', router)
    app.use((error, _request, response, _next) => response.status(500).json({ error: { message: error.message } }))
    server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)) })
    const base = 'http://127.0.0.1:' + server.address().port + '/uploads'
    const reports = []
    for (const repeat of [false, true]) {
      const started = performance.now()
      const sessionResponse = await fetch(base + '/sessions', { method: 'POST', headers: { Origin: config.allowedOrigins[0], 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'operations', originalName: filename }) })
      assert.equal(sessionResponse.status, 201)
      const { upload } = await sessionResponse.json()
      const response = await fetch(base + '/operations', { method: 'POST', body: content, headers: { Origin: config.allowedOrigins[0], 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(filename), 'X-Upload-Id': upload.id, Accept: 'application/x-ndjson' } })
      assert.equal(response.status, 200)
      let pending = '', lastRowAt = null, result
      for await (const bytes of response.body) {
        pending += Buffer.from(bytes).toString('utf8')
        let newline
        while ((newline = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, newline); pending = pending.slice(newline + 1)
          if (!line) continue
          const event = JSON.parse(line)
          assert.notEqual(event.type, 'error', event.error?.message)
          if (event.type === 'progress' && event.progress.processedRows === event.progress.totalRows) lastRowAt = performance.now()
          if (event.type === 'complete') result = event.result
        }
      }
      const finished = performance.now()
      assert.ok(result, 'completion arrives only after the transaction commits')
      assert.equal(result.upload.status, 'completed')
      assert.equal(result.imported.rows, expected.rows.length)
      assert.equal(result.imported.uploadedRows, repeat ? 0 : expected.rows.length)
      assert.equal(result.imported.duplicateRows, repeat ? expected.rows.length : 0)
      assert.equal(result.imported.skippedRows, expected.skippedRows)
      reports.push({ repeat, totalMs: Math.round(finished - started), tailMs: Math.round(finished - lastRowAt), importedRows: result.imported.rows, skippedRows: result.imported.skippedRows })
    }
    const [[after]] = await pool.query('SELECT BIT_XOR(CRC32(CAST(`诊断任务记录` AS CHAR))) checksum FROM `诊断数据`')
    assert.equal(after.checksum, before.checksum)
    assert.equal(historyWrites, 0)
    assert.equal((await pool.query('SELECT COUNT(*) total FROM registry_updates'))[0][0].total, 1, 'only the canonical queue row is updated; per-product registration performs no updates')
    assert.equal((await readDiagnosisJobs(pool)).length, (queueSnapshot?.length ?? history.length) + 1)
    const [[canonical]] = await pool.query('SELECT CAST(`诊断任务队列` AS CHAR) queue FROM `诊断数据` WHERE `诊断任务队列` IS NOT NULL')
    await pool.query(migration)
    const [[rerun]] = await pool.query('SELECT CAST(`诊断任务队列` AS CHAR) queue FROM `诊断数据` WHERE `诊断任务队列` IS NOT NULL')
    assert.equal(rerun.queue, canonical.queue, 'retrying a migration must not overwrite newly pending work')
    t.diagnostic(JSON.stringify({ reports, historyWrites, historicalSnapshotsUnchanged: true, durableTaskCount: (queueSnapshot?.length ?? history.length) + 1, realSpreadsheet: Boolean(file), originalQueueBytes, compactQueueBytes }))
  } finally {
    if (server) await new Promise(resolve => server.close(resolve))
    database.query = original.query; database.execute = original.execute; database.getConnection = original.getConnection
    config.uploadDirectory = original.directory; config.database.name = original.name
    if (pool) await pool.end()
    if (created) await original.query.call(database, 'DROP DATABASE `' + schema + '`')
    if (redisClient.isOpen) await redisClient.quit()
    await database.end()
    await rm(root, { recursive: true, force: true })
  }
})
