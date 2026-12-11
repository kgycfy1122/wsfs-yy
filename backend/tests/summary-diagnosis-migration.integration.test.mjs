import { readTestMigration } from './current-schema-helpers.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createPool } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { diagnoseOnImport } from '../dist/taobao-diagnosis-rules.js'
import { readDiagnosisStates } from '../dist/taobao-diagnosis-store.js'
import { readDiagnosisJobs, updateDiagnosisJob, readHistoricalDiagnosisStates } from '../dist/taobao-diagnosis-journal.js'
import { migrateSummaryDiagnosis } from './summary-diagnosis-helpers.mjs'

test('legacy tasks and snapshots migrate into product summaries without changing original business fields', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1',
}, async () => {
  const schema = 'operations_diagnosis_migration_' + randomUUID().replaceAll('-', '')
  let pool, created = false
  try {
    await database.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    created = true
    pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user,
      password: config.database.password, database: schema, charset: 'utf8mb4' })
    await pool.query('CREATE TABLE `诊断数据` (`商品ID` VARCHAR(128) NOT NULL PRIMARY KEY)')
    for (const file of ['040_create_taobao_diagnosis_jobs.sql', '041_create_taobao_diagnosis_results.sql',
      '042_add_summary_promotion_fields.sql', '044_add_summary_cooperation_level.sql']) {
      await pool.query(await readTestMigration(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    }
    await pool.query("INSERT INTO `诊断数据` (`商品ID`,`合作等级`,`人群诊断`,`人群诊断日`) VALUES ('1','主推','保留诊断原文','2026-11-27'),('2',NULL,NULL,NULL),('3','普通款','保留手工内容',NULL)")
    const [before] = await pool.query('SELECT * FROM `诊断数据` ORDER BY `商品ID`')
    const ids = Array.from({ length: 4 }, () => randomUUID())
    for (const [index, status] of ['completed', 'completed', 'failed', 'pending'].entries()) {
      await pool.query('INSERT INTO taobao_diagnosis_jobs (id,upload_id,statistics_date,status,attempts,summary,error_message) VALUES (?,?,?,?,?,?,?)',
        [ids[index], index === 2 ? randomUUID() : null, `2026-11-${20 + index}`, status, status === 'pending' ? 0 : 1,
          status === 'completed' ? JSON.stringify({ completed: 2 }) : null, status === 'failed' ? '原失败原因' : null])
    }
    const base = { channel: 'crowd', asOf: '2026-11-20', plans: ['冬季人群动销'], category: '毛衣', season: '冬季',
      arrivalDate: '2026-11-01', sales: 8000, visitors: 1000, spend: 100, directRevenue: 800,
      directCarts: 10, carts: 20, new7Sales: 2000 }
    const initial = diagnoseOnImport(base)
    const latest = diagnoseOnImport({ ...base, asOf: '2026-11-27' }, initial)
    const keyword = diagnoseOnImport({ ...base, channel: 'keyword', asOf: '2026-11-21', plans: ['品类主推'], sales: 100 })
    for (const row of [[ids[0], '1', 'crowd', initial], [ids[0], '1', 'keyword', keyword],
      [ids[1], '1', 'crowd', latest], [ids[1], '2', 'keyword', keyword]]) {
      await pool.query('INSERT INTO taobao_diagnosis_results (job_id,product_id,channel,state) VALUES (?,?,?,?)', [...row.slice(0, 3), JSON.stringify(row[3])])
    }
    await migrateSummaryDiagnosis(pool)
    const [tables] = await pool.query("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('taobao_diagnosis_jobs','taobao_diagnosis_results')")
    assert.equal(tables.length, 0)
    const [after] = await pool.query('SELECT * FROM `诊断数据` ORDER BY `商品ID`')
    for (const [index, row] of after.entries()) {
      const { 合作等级, ...retained } = before[index]
      assert.deepEqual(Object.fromEntries(Object.keys(retained).map(key => [key, row[key]])), retained)
      assert.equal('合作等级' in row, false)
      assert.equal(row['诊断任务记录'].length, 4)
      assert.equal(row['诊断任务记录'].find(job => job.id === ids[2]).error_message, '原失败原因')
    }
    assert.deepEqual(after[0]['人群诊断状态'], latest)
    assert.equal(after[0]['关键词诊断状态'], null, 'a missing state in the last complete global job must not revive an older state')
    const [dates] = await pool.query('SELECT CAST(`人群入袋日期` AS CHAR) entered,CAST(`人群下次诊断日期` AS CHAR) due FROM `诊断数据` WHERE `商品ID`=\'1\'')
    assert.deepEqual({ ...dates[0] }, { entered: '2026-11-20', due: '2026-12-04' })
    assert.deepEqual((await readDiagnosisStates(pool)).get(JSON.stringify(['1', 'crowd'])), latest)
    assert.deepEqual((await readDiagnosisStates(pool)).get(JSON.stringify(['2', 'keyword'])), keyword)
    assert.deepEqual((await readDiagnosisJobs(pool)).map(job => job.status), ['completed', 'completed', 'failed', 'pending'])
    await updateDiagnosisJob(pool, ids[1], { status: 'invalidated' })
    const restored = await readHistoricalDiagnosisStates(pool)
    assert.deepEqual(restored.get(JSON.stringify(['1', 'crowd'])), initial)
    assert.deepEqual(restored.get(JSON.stringify(['1', 'keyword'])), keyword)
    assert.equal(restored.has(JSON.stringify(['2', 'keyword'])), false)
    await pool.query("UPDATE `诊断数据` SET `人群入袋日期`='2026-11-19' WHERE `商品ID`='1'")
    assert.equal((await readDiagnosisStates(pool)).get(JSON.stringify(['1', 'crowd'])).enteredOn, '2026-11-19', 'the explicit summary date is the date used by the engine')
  } finally {
    if (pool) await pool.end()
    if (created) await database.query('DROP DATABASE `' + schema + '`')
    await database.end()
  }
})
