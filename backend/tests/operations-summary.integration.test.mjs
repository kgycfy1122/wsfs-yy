import { readTestMigration } from './current-schema-helpers.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { test } from 'node:test'
import { createPool } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { importProductImages } from '../dist/product-image-import.js'
import { importOperations } from '../dist/operations-import.js'
import { importPromotion } from '../dist/promotion-import.js'
import { migrateSummaryDiagnosis } from './summary-diagnosis-helpers.mjs'

test('product registry migrations and transactional import synchronization', { skip: process.env.RUN_MYSQL_UPLOAD_TESTS !== '1' }, async (t) => {
  const schema = 'operations_summary_test_' + randomUUID().replaceAll('-', '')
  assert.match(schema, /^operations_summary_test_[a-f0-9]{32}$/)
  const original = { query: database.query, execute: database.execute, getConnection: database.getConnection }
  let pool, created = false
  const migration = async (name) => pool.query(await readTestMigration(new URL('../migrations/' + name, import.meta.url), 'utf8'))
  const summary = async (id) => (await pool.query('SELECT * FROM `诊断数据` WHERE `商品ID` = ?', [id]))[0].map(row => {
    const { 人群入袋日期, 关键词入袋日期, 人群下次诊断日期, 关键词下次诊断日期,
      人群诊断状态, 关键词诊断状态, 诊断任务记录, 诊断更新时间, ...originalFields } = row
    return originalFields
  })
  const image = (productId) => ({ productId, arrivalDate: null, productCategory: null,
    taobaoCategory: null, price: null, season: null, image: 'test.jpg' })
  const operation = (id, date = '2026-11-26') => {
    const row = Array(26).fill(null)
    row[0] = date; row[1] = id; row[3] = 'K1'; row[16] = '100.00'
    return row
  }
  const promotion = (id, date = '2026-11-26') => {
    const row = Array(22).fill(null)
    row[0] = date; row[1] = '人群推广'; row[2] = '主推'; row[3] = id; row[4] = '1.00'
    return row
  }
  try {
    await original.query.call(database, 'CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    created = true
    pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user,
      password: config.database.password, database: schema, charset: 'utf8mb4', connectionLimit: 5 })
    for (const file of ['011_create_taobao_operation_table.sql', '013_create_product_main_images.sql',
      '014_create_promotion_table.sql', '015_add_product_main_images_updated_at.sql',
      '016_add_promotion_updated_at.sql', '017_create_operations_main_table.sql',
      '018_promotion_full_row_identity.sql', '021_promotion_upload_id.sql',
      ...(await readdir(new URL('../migrations/', import.meta.url))).filter(name => /^\d+_create_taobao_diagnosis_(jobs|results)\.sql$/.test(name)).sort()]) await migration(file)
    await pool.query('INSERT INTO `运营表` (`商品ID`,`_base_record_id`,`合作级别`,`人群诊断`,`上新7天销售额`) VALUES (?, ?, ?, ?, ?)',
      ['1', 'record-original', '主推', '原诊断', '123.45'])
    const [before] = await pool.query('SELECT * FROM `运营表`')
    await pool.query('INSERT INTO `商品信息` (`商品ID`) VALUES (?), (?)', ['1', '2'])
    await pool.query('INSERT INTO `参谋数据` (`商品ID`,`统计日期`) VALUES (?, ?)', ['3', '2026-11-26'])
    await pool.query('INSERT INTO `推广数据` (`商品ID`,`日期`,`场景名字`,`计划名字`) VALUES (?, ?, ?, ?)',
      ['4', '2026-11-26', '人群推广', '主推'])
    for (const file of ['028_rename_operations_summary.sql', '029_sync_operations_product_ids.sql',
      '030_backfill_operations_summary_ids.sql', '040_create_taobao_diagnosis_jobs.sql', '041_create_taobao_diagnosis_results.sql']) await migration(file)
    await migrateSummaryDiagnosis(pool)
    database.query = pool.query.bind(pool)
    database.execute = pool.execute.bind(pool)
    database.getConnection = pool.getConnection.bind(pool)

    await t.test('rename preserves all original values and backfill is idempotent', async () => {
      assert.deepEqual(await summary('1'), before)
      const [old] = await pool.query("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='运营表'")
      assert.equal(old.length, 0)
      const [rows] = await pool.query('SELECT `商品ID` id FROM `诊断数据` ORDER BY `商品ID`')
      assert.deepEqual(rows.map(row => row.id), ['1', '3'])
      assert.equal((await summary('3'))[0]._base_record_id, null)
      await migration('030_backfill_operations_summary_ids.sql')
      assert.deepEqual(await summary('1'), before)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `诊断数据`'))[0][0].total, 2)
    })

    await t.test('only operations imports register IDs and existing metadata stays unchanged', async () => {
      await importProductImages({ rows: [image('1'), image('11')], skippedRows: 0 })
      await importOperations({ rows: [operation('1'), operation('12'), operation('12', '2026-11-25')], skippedRows: 0 })
      await importPromotion({ rows: [promotion('1'), promotion('13')], skippedRows: 0 })
      assert.deepEqual(await summary('1'), before)
      for (const id of ['11', '13']) assert.equal((await summary(id)).length, 0)
      for (const id of ['12']) {
        const rows = await summary(id)
        assert.equal(rows.length, 1)
        assert.equal(rows[0]['合作级别'], null)
        assert.equal(rows[0]['人群诊断'], null)
      }
      await pool.query('DELETE FROM `诊断数据` WHERE `商品ID` = ?', ['12'])
      await importProductImages({ rows: [image('11')], skippedRows: 0 })
      await importOperations({ rows: [operation('12')], skippedRows: 0 })
      await importPromotion({ rows: [promotion('13')], skippedRows: 0 })
      assert.equal((await summary('12')).length, 1)
      for (const id of ['11', '13']) assert.equal((await summary(id)).length, 0)
    })

    await t.test('concurrent source inserts of the same ID create only one summary', async () => {
      await Promise.all([
        importProductImages({ rows: [image('20')], skippedRows: 0 }),
        pool.query('INSERT INTO `参谋数据` (`商品ID`,`统计日期`) VALUES (?, ?)', ['20', '2026-11-26']),
        pool.query('INSERT INTO `参谋数据` (`商品ID`,`统计日期`) VALUES (?, ?)', ['20', '2026-11-25']),
        importPromotion({ rows: [promotion('20')], skippedRows: 0 }),
      ])
      assert.equal((await summary('20')).length, 1)
    })

    await t.test('a failed later batch rolls back source data and new registry IDs together', async () => {
      const rows = Array.from({ length: 251 }, (_, index) => operation(String(3000 + index), index === 250 ? 'invalid-date' : '2026-11-26'))
      await assert.rejects(importOperations({ rows, skippedRows: 0 }), /date/i)
      for (const table of ['参谋数据', '诊断数据']) {
        const [saved] = await pool.query('SELECT COUNT(*) total FROM `' + table + '` WHERE `商品ID` IN (?)', [rows.map(row => row[1])])
        assert.equal(saved[0].total, 0)
      }
    })

    await t.test('source deletions preserve standalone summary data', async () => {
      await pool.query('UPDATE `诊断数据` SET `人群诊断` = ? WHERE `商品ID` = ?', ['保留人工资料', '20'])
      for (const table of ['商品信息', '参谋数据', '推广数据']) await pool.query('DELETE FROM `' + table + '` WHERE `商品ID` = ?', ['20'])
      assert.equal((await summary('20'))[0]['人群诊断'], '保留人工资料')
    })

    await t.test('legacy reset removes original metadata and registry reload preserves new diagnosis columns', async () => {
      const [beforeOperations] = await pool.query('SELECT * FROM `参谋数据` ORDER BY `商品ID`,`统计日期`')
      await migration('034_keep_summary_product_id_only.sql')
      const [columns] = await pool.query("SELECT COLUMN_NAME,COLUMN_KEY,IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='诊断数据' ORDER BY ORDINAL_POSITION")
      assert.deepEqual(columns.map(row => ({ ...row })), [
        { COLUMN_NAME: '商品ID', COLUMN_KEY: 'PRI', IS_NULLABLE: 'NO' },
        ...['人群入袋日期', '关键词入袋日期', '人群下次诊断日期', '关键词下次诊断日期',
          '人群诊断状态', '关键词诊断状态', '诊断任务记录', '诊断更新时间'].map(COLUMN_NAME => ({ COLUMN_NAME, COLUMN_KEY: '', IS_NULLABLE: 'YES' })),
      ])
      await migration('035_clear_operations_summary.sql')
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `诊断数据`'))[0][0].total, 0)
      await migration('036_reload_summary_operations_ids.sql')
      const [expected] = await pool.query('SELECT DISTINCT `商品ID` FROM `参谋数据` ORDER BY `商品ID`')
      const [actual] = await pool.query('SELECT `商品ID` FROM `诊断数据` ORDER BY `商品ID`')
      assert.deepEqual(actual, expected)
      for (const id of ['11', '13', '20']) assert.equal((await summary(id)).length, 0)
      assert.deepEqual((await pool.query('SELECT * FROM `参谋数据` ORDER BY `商品ID`,`统计日期`'))[0], beforeOperations)

      await importOperations({ rows: [operation('99'), operation('99', '2026-11-25')], skippedRows: 0 })
      assert.deepEqual((await summary('99')).map(row => ({ ...row })), [{ 商品ID: '99' }])
      await importProductImages({ rows: [image('100')], skippedRows: 0 })
      await importPromotion({ rows: [promotion('101')], skippedRows: 0 })
      assert.equal((await summary('100')).length, 0)
      assert.equal((await summary('101')).length, 0)
    })
  } finally {
    database.query = original.query; database.execute = original.execute; database.getConnection = original.getConnection
    if (pool) await pool.end()
    if (created) await original.query.call(database, 'DROP DATABASE `' + schema + '`')
    await database.end()
  }
})
