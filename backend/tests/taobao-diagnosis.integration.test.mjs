import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createPool } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { redisClient } from '../dist/redis.js'
import { importOperations, operationsColumns } from '../dist/operations-import.js'
import { importProductImages } from '../dist/product-image-import.js'
import { importPromotion } from '../dist/promotion-import.js'
import { createUploadImport, claimUploadImport, beginUploadImport, undoUploadImport } from '../dist/upload-history.js'
import { runPendingDiagnoses, attachDiagnosisResults, startTaobaoDiagnoses } from '../dist/taobao-diagnosis-store.js'
import { buildTaobaoProducts, loadTaobaoRows } from '../dist/taobao-data.js'
import { migrateSummaryDiagnosis, currentDiagnosis, diagnosisJobs, withoutJournal } from './summary-diagnosis-helpers.mjs'

test('diagnoses run only after committed operations imports and persist data-date schedules and undo invalidation', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1',
}, async (t) => {
  const schema = 'operations_diagnosis_test_' + randomUUID().replaceAll('-', '')
  assert.match(schema, /^operations_diagnosis_test_[a-f0-9]{32}$/)
  const original = { query: database.query, execute: database.execute, getConnection: database.getConnection, name: config.database.name }
  let created = false, isolated
  const operation = (id, date, amount = '2000.00') => {
    const values = Object.fromEntries([['商品ID', id], ['统计日期', date], ['商品名称', '测试商品'], ['货号', 'A+B'], ['商品访客数', '100'], ['支付金额', amount]])
    return operationsColumns.map((column) => values[column] ?? null)
  }
  const promotion = (id, date, channel, plan, direct = '800.00') => [date, channel, plan, id, '100.00', null, null, null, null, '20', '10', null, null, null, null, null, '9000.00', null, null, null, null, direct]
  const image = (id) => ({ productId: id, arrivalDate: '2026-11-01', productCategory: '毛衣', taobaoCategory: '毛衣', price: '199.00', season: '冬季', image: null })
  const countJobs = async () => (await diagnosisJobs(isolated)).length
  const summary = async (id) => withoutJournal((await isolated.query('SELECT *, CAST(`人群诊断日` AS CHAR) AS crowd_date, CAST(`关键词诊断日` AS CHAR) AS keyword_date FROM `运营汇总表` WHERE `商品ID` = ?', [id]))[0][0])
  const latest = (id, channel = 'crowd') => currentDiagnosis(isolated, id, channel)
  async function day(date, plan = '冬季人群动销') {
    await importPromotion({ rows: [promotion('1', date, '人群推广', plan, '0.00'), promotion('2', date, '关键词推广', '品类主推', '0.00')], skippedRows: 0 })
    await importOperations({ rows: [operation('1', date), operation('2', date, '100.00')], skippedRows: 0 })
    await runPendingDiagnoses()
  }
  try {
    await original.query.call(database, 'CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    created = true
    isolated = createPool({ host: config.database.host, port: config.database.port, user: config.database.user, password: config.database.password, database: schema, charset: 'utf8mb4', connectionLimit: 5 })
    for (const file of ['013_create_product_main_images.sql', '014_create_promotion_table.sql', '015_add_product_main_images_updated_at.sql',
      '016_add_promotion_updated_at.sql', '017_create_operations_main_table.sql', '018_promotion_full_row_identity.sql',
      '019_create_upload_imports.sql', '020_create_upload_import_changes.sql', '021_promotion_upload_id.sql',
      '040_create_taobao_diagnosis_jobs.sql', '041_create_taobao_diagnosis_results.sql']) {
      await isolated.query(await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    }
    await isolated.query('CREATE TABLE `运营汇总表` (`商品ID` VARCHAR(128) NOT NULL PRIMARY KEY)')
    for (const file of ['029_sync_operations_product_ids.sql', '042_add_summary_promotion_fields.sql', '044_add_summary_cooperation_level.sql',
      '045_initialize_crowd_bags.sql', '046_crowd_bag_on_insert.sql', '047_crowd_bag_on_plan_change.sql']) {
      await isolated.query(await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    }
    await migrateSummaryDiagnosis(isolated)
    database.query = isolated.query.bind(isolated)
    database.execute = isolated.execute.bind(isolated)
    database.getConnection = isolated.getConnection.bind(isolated)
    config.database.name = schema

    await t.test('startup, image imports and promotion imports create no diagnosis jobs', async () => {
      const stop = startTaobaoDiagnoses()
      await stop()
      await importProductImages({ rows: [image('1'), image('2'), image('3'), image('4')], skippedRows: 0 })
      await importPromotion({ rows: [promotion('1', '2026-11-27', '人群推广', '冬季人群动销'), promotion('2', '2026-11-27', '关键词推广', '品类主推'),
        promotion('4', '2026-11-27', '关键词推广', '关键词测款'), promotion('4', '2026-11-27', '关键词推广', '关键词动销', '1600.00')], skippedRows: 0 })
      await runPendingDiagnoses()
      assert.equal(await countJobs(), 0)
    })

    await t.test('first operations commit creates a durable task and results use the statistics date', async () => {
      await importOperations({ rows: [operation('1', '2026-11-27'), operation('2', '2026-11-27', '100.00'), operation('4', '2026-11-27')], skippedRows: 0 })
      assert.equal(await countJobs(), 1)
      assert.equal(await latest('1'), undefined)
      await runPendingDiagnoses()
      const first = await latest('1')
      assert.equal(first.actualBag, 4)
      assert.equal(first.diagnosedOn, '2026-11-27')
      assert.equal(first.nextDueOn, '2026-12-04')
      assert.equal(first.decision.action, '💚增加预算')
      assert.equal(first.metrics.directRoi, 8, 'diagnosis is direct ROI, not total-revenue ROI 90')
      assert.equal(first.groups[0].action, '💚增加预算')
      const second = await latest('2', 'keyword')
      assert.equal(second.actualBag, 5)
      assert.equal(second.decision.targetBag, 4)
      assert.equal(second.decision.action, '❤️下调预算')
      assert.equal(second.nextDueOn, '2026-11-30')
      const noChannel = await latest('1', 'keyword')
      assert.equal(noChannel.decision.status, 'not-applicable')
      const saved = await summary('1')
      assert.equal(saved['人群计划'], '1.冬季人群动销')
      assert.equal(saved['人群钱袋'], '钱袋4:常规动销')
      assert.equal(saved['人群调整'], '💚增加预算')
      assert.equal(saved['人群诊断'], first.decision.message)
      assert.equal(saved.crowd_date, '2026-11-27')
      assert.equal(saved['关键词诊断'], null, 'the other channel already has a bag, so potential mining is excluded')
      assert.equal(saved.keyword_date, null)
      const [dates] = await isolated.query('SELECT CAST(`人群入袋日期` AS CHAR) entered,CAST(`人群下次诊断日期` AS CHAR) due FROM `运营汇总表` WHERE `商品ID`=\'1\'')
      assert.deepEqual({ ...dates[0] }, { entered: '2026-11-27', due: '2026-12-04' })
      const other = await summary('2')
      assert.equal(other['关键词钱袋'], '5：品类主推')
      assert.equal(other['关键词钱袋调整'], '钱袋4:常规动销')
      assert.equal(other.keyword_date, '2026-11-27')
      const multiplePlans = await summary('4')
      assert.equal(multiplePlans['关键词计划'], '1.关键词动销\n2.关键词测款')
      assert.equal(multiplePlans['关键词钱袋'], '4：常规动销')
      assert.equal(multiplePlans['关键词调整'], '💚增加预算')
      assert.equal(multiplePlans['关键词钱袋调整'], null)
      assert.match(multiplePlans['关键词诊断'], /近7日直接ROI 16，/)
      assert.equal((await summary('3')), undefined, 'image-only products are never added to the summary')
      const connection = await isolated.getConnection()
      try {
        const raw = await loadTaobaoRows(connection)
        const products = buildTaobaoProducts(raw.rows, raw.promotions, raw.asOf)
        await attachDiagnosisResults(connection, products)
        assert.equal(products.find((product) => product.id === '1').crowdAdjustment, '💚增加预算')
        assert.match(products.find((product) => product.id === '1').crowdDiagnosis, /近7日直接ROI 8，/)
        assert.equal(products.find((product) => product.id === '1').crowdDiagnosisDate, '2026-11-27')
        assert.equal(products.find((product) => product.id === '1').crowdBag, '钱袋4:常规动销')
        assert.equal(products.find((product) => product.id === '1').crowdBagEnteredOn, '2026-11-27')
        assert.equal(products.find((product) => product.id === '1').crowdNextDiagnosisDate, '2026-12-04')
        assert.equal(products.find((product) => product.id === '1').keywordDiagnosis, null)
      } finally { connection.release() }
    })

    await t.test('the API reads summary fields without running or replacing diagnoses', async () => {
      const before = await countJobs(), saved = await summary('1')
      await isolated.query('UPDATE `运营汇总表` SET `人群诊断` = ? WHERE `商品ID` = ?', ['汇总字段读取验证', '1'])
      const connection = await isolated.getConnection()
      try {
        const raw = await loadTaobaoRows(connection)
        const products = buildTaobaoProducts(raw.rows, raw.promotions, raw.asOf)
        await attachDiagnosisResults(connection, products)
        assert.equal(products.find((product) => product.id === '1').crowdDiagnosis, '汇总字段读取验证')
        assert.deepEqual(products.map((product) => product.id), ['1', '2', '4'])
        assert.equal(await countJobs(), before)
      } finally {
        connection.release()
        await isolated.query('UPDATE `运营汇总表` SET `人群诊断` = ? WHERE `商品ID` = ?', [saved['人群诊断'], '1'])
      }
    })

    await t.test('duplicate operations rows and failed transactions cannot enqueue or advance diagnosis', async () => {
      const before = await countJobs()
      await importOperations({ rows: [operation('1', '2026-11-27')], skippedRows: 0 })
      assert.equal(await countJobs(), before)
      const old = await latest('1')
      await isolated.query("UPDATE `运营汇总表` SET `合作等级` = '主推' WHERE `商品ID` = '1'")
      await assert.rejects(importOperations({ rows: [operation('3', '2026-11-28')], skippedRows: 0 }, () => { throw new Error('abort test') }), /abort test/)
      assert.equal(await countJobs(), before)
      assert.deepEqual(await latest('1'), old)
      assert.equal((await isolated.query("SELECT COUNT(*) total FROM `运营主表` WHERE `商品ID`='3'"))[0][0].total, 0)
    })

    await t.test('later imports retain the previous result until 7/3 days, then diagnose again', async () => {
      await day('2026-11-28')
      assert.equal((await latest('1')).diagnosedOn, '2026-11-27')
      assert.equal((await latest('1')).decision.action, '💚增加预算')
      assert.equal((await latest('2', 'keyword')).diagnosedOn, '2026-11-27')
      assert.equal((await summary('1')).crowd_date, '2026-11-27')
      await day('2026-11-30')
      assert.equal((await latest('2', 'keyword')).diagnosedOn, '2026-11-30')
      assert.equal((await summary('2')).keyword_date, '2026-11-30')
      await day('2026-12-03')
      assert.equal((await latest('1')).diagnosedOn, '2026-11-27')
      await day('2026-12-04')
      assert.equal((await latest('1')).diagnosedOn, '2026-12-04')
      assert.equal((await latest('1')).decision.action, '🚫停止推广')
      assert.equal((await latest('1')).nextDueOn, '2026-12-11')
      assert.equal((await summary('1')).crowd_date, '2026-12-04')
      assert.equal((await latest('2', 'keyword')).diagnosedOn, '2026-12-03')
      await day('2026-12-05', '品类主推')
      assert.equal((await latest('1')).actualBag, 5)
      assert.equal((await latest('1')).enteredOn, '2026-12-05')
      assert.equal((await latest('1')).diagnosedOn, '2026-12-05')
      assert.equal((await summary('1'))['人群钱袋'], '钱袋5:品类主推')
      assert.equal((await summary('1'))['合作等级'], '主推', 'diagnosis replacement must not clear cooperation levels')
    })

    await t.test('worker failure preserves the completed snapshot and durable work is retried on restart', async () => {
      const old = await latest('1')
      const oldSummary = await summary('1')
      await importOperations({ rows: [operation('1', '2026-12-06')], skippedRows: 0 })
      await isolated.query('RENAME TABLE `商品主图表` TO diagnosis_images_temporarily_missing')
      try { await assert.rejects(runPendingDiagnoses(), /商品主图表/) } finally {
        await isolated.query('RENAME TABLE diagnosis_images_temporarily_missing TO `商品主图表`')
      }
      assert.deepEqual(await latest('1'), old)
      assert.deepEqual(await summary('1'), oldSummary)
      const jobs = await diagnosisJobs(isolated)
      assert.equal(jobs.at(-1).status, 'failed')
      await runPendingDiagnoses()
      assert.equal((await latest('1')).observedOn, '2026-12-06')
    })

    await t.test('undo invalidates the affected diagnosis and does not run a new calculation', async () => {
      if (!redisClient.isOpen) await redisClient.connect()
      const owner = 'diagnosis-test'
      const receipt = { id: randomUUID(), kind: 'operations', originalName: 'diagnosis.csv', size: 0, uploadedAt: '' }
      const job = await createUploadImport(owner, 'operations', receipt.originalName)
      const { control } = await claimUploadImport(job.id, owner, 'operations', receipt.originalName)
      await beginUploadImport(job.id, owner, receipt)
      const old = await latest('1')
      const oldSummary = await summary('1')
      await importOperations({ rows: [operation('1', '2026-12-07')], skippedRows: 0 }, undefined, control)
      await runPendingDiagnoses()
      assert.equal((await latest('1')).observedOn, '2026-12-07')
      const beforeCount = await countJobs()
      await undoUploadImport(job.id, owner)
      assert.equal(await countJobs(), beforeCount)
      assert.deepEqual(await latest('1'), old)
      assert.deepEqual(await summary('1'), oldSummary)
      assert.equal((await diagnosisJobs(isolated)).find(item => item.upload_id === job.id).status, 'invalidated')
    })

    await t.test('a failed job enqueue rolls back the operations data, while the live worker wakes after commit', async () => {
      const before = await countJobs()
      const get = database.getConnection
      database.getConnection = async () => {
        const connection = await get.call(database)
        const query = connection.query.bind(connection)
        connection.query = (...args) => {
          if (String(args[0]).startsWith('UPDATE `运营汇总表` SET `诊断任务记录`')) throw new Error('queue write failed')
          return query(...args)
        }
        const release = connection.release.bind(connection)
        connection.release = () => { connection.query = query; connection.release = release; release() }
        return connection
      }
      try {
        await assert.rejects(importOperations({ rows: [operation('1', '2026-12-08')], skippedRows: 0 }), /queue write failed/)
      } finally { database.getConnection = get }
      assert.equal(await countJobs(), before)
      assert.equal((await isolated.query("SELECT COUNT(*) total FROM `运营主表` WHERE `统计日期` = '2026-12-08'"))[0][0].total, 0)
      const stopWorker = startTaobaoDiagnoses()
      try {
        await importOperations({ rows: [operation('1', '2026-12-08')], skippedRows: 0 })
        for (let attempt = 0; attempt < 150 && (await latest('1'))?.observedOn !== '2026-12-08'; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        assert.equal((await latest('1')).observedOn, '2026-12-08')
        assert.equal(await countJobs(), before + 1)
      } finally { await stopWorker() }
    })

    await t.test('summary write failure rolls back both the cleared fields and the new diagnosis snapshot', async () => {
      const old = await latest('1'), saved = await summary('1')
      await importOperations({ rows: [operation('1', '2026-12-09')], skippedRows: 0 })
      const get = database.getConnection
      database.getConnection = async () => {
        const connection = await get.call(database)
        const query = connection.query.bind(connection)
        connection.query = (...args) => {
          if (String(args[0]).startsWith('UPDATE `运营汇总表` s JOIN')) throw new Error('summary write failed')
          return query(...args)
        }
        const release = connection.release.bind(connection)
        connection.release = () => { connection.query = query; connection.release = release; release() }
        return connection
      }
      try { await assert.rejects(runPendingDiagnoses(), /summary write failed/) } finally { database.getConnection = get }
      assert.deepEqual(await summary('1'), saved)
      assert.deepEqual(await latest('1'), old)
      await runPendingDiagnoses()
      assert.equal((await latest('1')).observedOn, '2026-12-09')
      assert.equal((await summary('1'))['人群诊断'], (await latest('1')).decision.status === 'completed' ? (await latest('1')).decision.message : null)
    })

    await t.test('concurrent operations imports queue distinct ordered tasks and retired tables remain absent', async () => {
      const before = await countJobs()
      await Promise.all([
        importOperations({ rows: [operation('concurrent-a', '2026-12-10')], skippedRows: 0 }),
        importOperations({ rows: [operation('concurrent-b', '2026-12-11')], skippedRows: 0 }),
      ])
      const queued = (await diagnosisJobs(isolated)).slice(-2)
      assert.equal(await countJobs(), before + 2)
      assert.equal(new Set(queued.map(job => job.id)).size, 2)
      assert.equal(BigInt(queued[1].sequence_number), BigInt(queued[0].sequence_number) + 1n)
      assert.deepEqual(queued.map(job => job.status), ['pending', 'pending'])
      await runPendingDiagnoses()
      assert.deepEqual((await diagnosisJobs(isolated)).slice(-2).map(job => job.status), ['completed', 'completed'])
      assert.equal((await latest('concurrent-b')).observedOn, '2026-12-11')
      const [tables] = await isolated.query("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('taobao_diagnosis_jobs','taobao_diagnosis_results')")
      assert.equal(tables.length, 0)
    })
  } finally {
    database.query = original.query; database.execute = original.execute; database.getConnection = original.getConnection
    config.database.name = original.name
    if (isolated) await isolated.end()
    if (created) await original.query.call(database, 'DROP DATABASE `' + schema + '`')
    if (redisClient.isOpen) await redisClient.quit()
    await database.end()
  }
})
