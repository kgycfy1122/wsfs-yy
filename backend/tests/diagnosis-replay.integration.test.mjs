import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createPool } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { loadTaobaoDiagnosisRows } from '../dist/taobao-diagnosis-data.js'
import { enqueueHistoricalDiagnosisReplay } from '../dist/taobao-diagnosis-replay.js'
import { runPendingDiagnoses, enqueueOperationsDiagnosis } from '../dist/taobao-diagnosis-store.js'
import { readDiagnosisJobs } from '../dist/taobao-diagnosis-journal.js'
import { readTestMigration } from './current-schema-helpers.mjs'

test('historical replay uses each day, authoritative metadata and independent channels; preserves cycles and resumes imports', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1',
}, async () => {
  const schema = 'operations_replay_' + randomUUID().replaceAll('-', '')
  const original = { query: database.query, execute: database.execute, getConnection: database.getConnection, name: config.database.name }
  let pool, created = false
  const getJobs = async () => { const c = await pool.getConnection(); try { return await readDiagnosisJobs(c) } finally { c.release() } }
  const getState = async (id, field = '人群诊断状态') => {
    const [rows] = await pool.query('SELECT `' + field + '` AS state FROM `诊断数据` WHERE `商品ID` = ?', [id])
    return typeof rows[0].state === 'string' ? JSON.parse(rows[0].state) : rows[0].state
  }
  try {
    await database.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci'); created = true
    pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user,
      password: config.database.password, database: schema, charset: 'utf8mb4' })
    for (const file of ['014_create_promotion_table.sql', '016_add_promotion_updated_at.sql',
      '017_create_operations_main_table.sql', '085_create_operations_product_info.sql', '087_add_operations_product_designer.sql', '088_add_operations_product_cooperation_level.sql']) {
      await pool.query(await readTestMigration(new URL('../migrations/' + file, import.meta.url)))
    }
    await pool.query('CREATE TABLE `诊断数据` (`商品ID` VARCHAR(128) PRIMARY KEY)')
    await pool.query(await readTestMigration(new URL('../migrations/042_add_summary_promotion_fields.sql', import.meta.url)))
    await pool.query(`ALTER TABLE \`诊断数据\` ADD \`人群入袋日期\` DATE NULL, ADD \`关键词入袋日期\` DATE NULL,
      ADD \`人群下次诊断日期\` DATE NULL, ADD \`关键词下次诊断日期\` DATE NULL,
      ADD \`人群诊断状态\` JSON NULL, ADD \`关键词诊断状态\` JSON NULL,
      ADD \`诊断任务记录\` JSON NULL, ADD \`诊断任务队列\` JSON NULL, ADD \`诊断更新时间\` DATETIME(3) NULL`)
    database.query = pool.query.bind(pool); database.execute = pool.execute.bind(pool); database.getConnection = pool.getConnection.bind(pool); config.database.name = schema
    const dates = ['2026-11-28', '2026-11-20', '2026-11-27', '2026-11-21']
    await pool.query('INSERT INTO `运营商品信息` (`商品ID`,`上新日期`,`淘宝类目`,`季节`) VALUES ?', [[
      ['both', '2026-11-17', '毛衣', '冬季'], ['mining', '2026-11-17', '毛衣', '冬季'], ['info-only', '2026-11-01', '毛衣', '冬季'],
    ]])
    await pool.query('INSERT INTO `诊断数据` (`商品ID`,`人群计划`) VALUES ?', [[['both', null], ['mining', '1.未来人群主推'], ['missing', null]]])
    await pool.query('INSERT INTO `参谋数据` (`商品ID`,`统计日期`,`支付金额`,`商品访客数`) VALUES ?', [dates.flatMap(date => ['both', 'mining', 'missing'].map(id => [id, date, 4000, 1000]))])
    await pool.query('INSERT INTO `推广数据` (`商品ID`,`日期`,`场景名字`,`计划名字`,`花费`,`直接成交金额`) VALUES ?', [dates.flatMap(date => [
      ['both', date, '人群推广', '人群动销', 100, 800], ['both', date, '关键词推广', '关键词动销', 100, 10],
    ]).concat([['both', '2026-12-05', '人群推广', '未来品类主推', 99999, 1]])])
    const old = { id: randomUUID(), sequence_number: '1', statistics_date: '2026-12-06', status: 'completed', attempts: 1, marker: 'preserved' }
    await pool.query('UPDATE `诊断数据` SET `诊断任务队列` = CAST(? AS JSON), `诊断任务记录` = CAST(? AS JSON) WHERE `商品ID` = ?',
      [JSON.stringify([old, { id: randomUUID(), sequence_number: '2', statistics_date: '2026-12-06', status: 'pending', attempts: 0, product_ids: ['both'] }]), JSON.stringify([old]), 'both'])
    const before = (await pool.query('SELECT * FROM `参谋数据` ORDER BY `商品ID`,`统计日期`'))[0]
    const c = await pool.getConnection()
    try {
      const data = await loadTaobaoDiagnosisRows(c, '2026-11-20')
      assert.deepEqual(data.rows.map(row => row.id).sort(), ['both', 'mining', 'missing'])
      assert.equal(Number(data.rows.find(row => row.id === 'both').d7_revenue), 4000, 'no future-day revenue')
      assert.equal(Number(data.rows.find(row => row.id === 'both').new7_revenue), 4000, 'launch capped to current date')
    } finally { c.release() }
    const receipt = await enqueueHistoricalDiagnosisReplay()
    assert.equal(receipt.pendingDates, 4); assert.equal(receipt.superseded, 1)
    assert.equal((await enqueueHistoricalDiagnosisReplay()).resumed, true)
    const concurrentImport = await pool.getConnection()
    try { await enqueueOperationsDiagnosis(concurrentImport, undefined, ['2026-11-20']) } finally { concurrentImport.release() }
    await runPendingDiagnoses()
    const jobs = await getJobs()
    assert.deepEqual(jobs.filter(job => job.mode === 'replay').map(job => job.statistics_date), [...dates].sort())
    assert.ok(jobs.filter(job => job.mode === 'replay').every(job => job.status === 'completed'))
    assert.equal(jobs.filter(job => job.mode === 'import' && job.status === 'superseded').length, 1, 'pending replay absorbs imports for not-yet-computed dates')
    const crowd = await getState('both'), keyword = await getState('both', '关键词诊断状态')
    assert.equal(crowd.actualBag, 4); assert.equal(crowd.diagnosedOn, '2026-11-27'); assert.equal(crowd.nextDueOn, '2026-12-04')
    assert.equal(crowd.observedOn, '2026-11-28', 'final replay date brings observation-only states up to date')
    assert.equal(crowd.decision.action, '💚增加预算'); assert.equal(keyword.decision.action, '🚫停止推广')
    assert.equal((await getState('mining')).actualBag, null, 'never borrow future saved crowd plans')
    assert.equal((await getState('mining')).decision.targetBag, 4)
    assert.equal((await getState('missing')).decision.status, 'missing-data')
    const [history] = await pool.query('SELECT `诊断任务记录` AS history FROM `诊断数据` WHERE `商品ID` = ?', ['both'])
    const entries = typeof history[0].history === 'string' ? JSON.parse(history[0].history) : history[0].history
    assert.equal(entries[0].marker, 'preserved')
    assert.deepEqual(entries.filter(entry => entry.mode === 'replay').map(entry => entry.statistics_date), ['2026-11-20', '2026-11-27'])
    assert.deepEqual((await pool.query('SELECT * FROM `参谋数据` ORDER BY `商品ID`,`统计日期`'))[0], before)
    const upload = await pool.getConnection()
    try { await enqueueOperationsDiagnosis(upload, undefined, ['2026-11-21']) } finally { upload.release() }
    await runPendingDiagnoses()
    assert.equal((await getJobs()).filter(job => job.mode === 'replay' && job.status === 'completed').length, 8, 'backdated imports replay chronology')
    await enqueueHistoricalDiagnosisReplay()
    const [anchors] = await pool.query('SELECT `商品ID` AS id,`诊断任务队列` AS queue FROM `诊断数据` WHERE `诊断任务队列` IS NOT NULL')
    const queue = typeof anchors[0].queue === 'string' ? JSON.parse(anchors[0].queue) : anchors[0].queue
    const first = queue.find(entry => entry.status === 'pending'); first.status = 'failed'; first.attempts = 3
    await pool.query('UPDATE `诊断数据` SET `诊断任务队列` = CAST(? AS JSON) WHERE `商品ID` = ?', [JSON.stringify(queue), anchors[0].id])
    await runPendingDiagnoses()
    assert.equal((await getJobs()).filter(job => job.status === 'pending').length, 3, 'failed earlier day blocks later days')
  } finally {
    database.query = original.query; database.execute = original.execute; database.getConnection = original.getConnection; config.database.name = original.name
    if (created) await original.query.call(database, 'DROP DATABASE `' + schema + '`')
    if (pool) await pool.end()
    await database.end()
  }
})
