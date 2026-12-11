import { readTestMigration } from './current-schema-helpers.mjs'
import assert from 'node:assert/strict'
import { readFile, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createPool } from 'mysql2/promise'
import { database } from '../dist/db.js'
import { redisClient } from '../dist/redis.js'
import { config } from '../dist/config.js'
import { beginUploadImport, claimUploadImport, createUploadImport, finishArchivedUpload, getUploadImport, getUploadHistory, recoverInterruptedUploadImports, stopUploadImports } from '../dist/upload-history.js'
import { importPromotion, parsePromotionFile, promotionHeaders } from '../dist/promotion-import.js'
import { importProductImages, parseProductImageFile, productImageHeaders } from '../dist/product-image-import.js'
import { importOperations, parseOperationsFile, operationsHeaders } from '../dist/operations-import.js'
import { resolveUploadReview, createUploadReview, importPendingPromotionReview } from '../dist/upload-reviews.js'
import { saveUploadedFile } from '../dist/uploads.js'
import { migrateSummaryDiagnosis } from './summary-diagnosis-helpers.mjs'

test('uploads and stopping work without a rollback journal in an isolated MySQL database', { skip: process.env.RUN_MYSQL_UPLOAD_TESTS !== '1' }, async (t) => {
  const schema = 'operations_upload_test_' + randomUUID().replaceAll('-', '')
  assert.match(schema, /^operations_upload_test_[a-f0-9]{32}$/)
  const original = { execute: database.execute, query: database.query, getConnection: database.getConnection }
  const root = await mkdtemp(join(tmpdir(), 'upload-history-test-'))
  const originalDirectory = config.uploadDirectory
  const originalBatchRows = config.uploadImportBatchRows
  let pool, created = false
  const ids = []
  const q = (name) => '`' + name + '`'
  try {
    await original.query.call(database, 'CREATE DATABASE ' + q(schema) + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    created = true
    pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user, password: config.database.password, database: schema, charset: 'utf8mb4', connectionLimit: 10 })
    for (const file of ['011_create_taobao_operation_table.sql', '013_create_product_main_images.sql', '014_create_promotion_table.sql', '015_add_product_main_images_updated_at.sql', '016_add_promotion_updated_at.sql', '017_create_operations_main_table.sql', '018_promotion_full_row_identity.sql', '019_create_upload_imports.sql', '020_create_upload_import_changes.sql', '021_promotion_upload_id.sql', '028_rename_operations_summary.sql', '029_sync_operations_product_ids.sql', '030_backfill_operations_summary_ids.sql', ...(await readdir(new URL('../migrations/', import.meta.url))).filter(name => /^\d+_create_taobao_diagnosis_(jobs|results)\.sql$/.test(name)).sort(), '034_keep_summary_product_id_only.sql', '035_clear_operations_summary.sql', '036_reload_summary_operations_ids.sql']) {
      await pool.query(await readTestMigration(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    }
    for (const file of ['040_create_taobao_diagnosis_jobs.sql', '041_create_taobao_diagnosis_results.sql', '042_add_summary_promotion_fields.sql']) {
      await pool.query(await readTestMigration(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    }
    await migrateSummaryDiagnosis(pool)
    for (const name of ['073_add_product_style_number.sql','074_allow_style_only_product_information.sql','084_scope_spu_details.sql']) for (const sql of (await readTestMigration(new URL('../migrations/'+name,import.meta.url))).split(';').map(s=>s.trim()).filter(Boolean)) await pool.query(sql)
    for (const statement of (await readTestMigration(new URL('../migrations/072_remove_upload_undo.sql', import.meta.url))).split(';').map(sql => sql.trim()).filter(Boolean)) await pool.query(statement)
    for (const statement of (await readTestMigration(new URL('../migrations/086_promotion_business_key.sql', import.meta.url))).split(';').map(sql => sql.trim()).filter(Boolean)) await pool.query(statement)
    assert.equal((await pool.query("SELECT COUNT(*) total FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '上传导入变更记录'"))[0][0].total, 0)
    database.query = pool.query.bind(pool)
    database.execute = pool.execute.bind(pool)
    database.getConnection = pool.getConnection.bind(pool)
    config.uploadDirectory = root
    config.uploadImportBatchRows = 50000
    if (!redisClient.isOpen) await redisClient.connect()
    const source = ['2026-11-25', '人群推广', '冬季计划', '1099699999999', 100, 0.2, 2, 4.45, '12.5%', 50, 10, '1%', 500, '2%', 10, 2, 445, '40%', 4, 10, 50000, 100]
    const promotion = (id) => source.map((value, index) => index === 3 ? id : value)
    const image = (id, value = 199) => [id,'品类'+value,'冬季','2026-11-20']
    const operation = (id, date, name, sales = 100) => [date, id, name, 'K6090540', '在售', 20, 50, 3, 4, 3, 2, 2, sales, '2.5%', 1, 1, sales, '1.25%', 1, 0, 20, 5, 0, sales, sales, 2]
    const content = (headers, rows) => Buffer.from('\uFEFF' + headers.join(',') + '\n' + rows.map((row) => row.join(',')).join('\n'))
    async function prepare(kind, body, owner = 'test-admin') {
      const name = kind + '.csv'
      const job = await createUploadImport(owner, kind, name); ids.push(job.id)
      const { control } = await claimUploadImport(job.id, owner, kind, name)
      const file = await saveUploadedFile(kind, name, body, owner)
      assert.equal(await beginUploadImport(job.id, owner, file), true)
      return { job, control, file, owner }
    }
    const count = async (table) => (await pool.query('SELECT COUNT(*) total FROM ' + q(table)))[0][0].total

    await t.test('startup closes interrupted sessions without replaying them or changing committed history', async () => {
      const owner = 'startup-recovery-owner'
      const oldFinish = '2026-11-25 12:00:00.000'
      const fixtures = [
        { status: 'uploading', expected: 'failed' },
        { status: 'receiving', expected: 'failed' },
        { status: 'processing', expected: 'failed', archived: true },
        { status: 'processing', expected: 'stopped', stopRequested: true },
        { status: 'stopping', expected: 'stopped', stopRequested: true, archived: true },
        { status: 'processing', expected: 'stopped', finished: true, archived: true, processed: 12 },
        { status: 'completed', expected: 'completed', finished: true, archived: true, processed: 12 },
        { status: 'stopped', expected: 'stopped', finished: true },
        { status: 'failed', expected: 'failed', finished: true },
      ]
      const terminal = new Set(['completed', 'stopped', 'failed'])
      for (const fixture of fixtures) {
        fixture.id = randomUUID()
        fixture.fileId = fixture.archived ? randomUUID() : null
        await pool.execute('INSERT INTO 上传导入记录 (id, user_id, kind, original_name, status, stop_requested, file_id, processed_rows, total_rows, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [fixture.id, owner, 'operations', 'startup.csv', fixture.status, fixture.stopRequested ?? false, fixture.fileId, fixture.processed ?? 0, fixture.processed ?? 0, fixture.finished ? oldFinish : null])
      }
      const committedFinish = (await getUploadImport(fixtures[6].id, owner)).finished_at
      assert.equal((await getUploadHistory(owner)).activeUploads.length, 6)
      assert.equal(await recoverInterruptedUploadImports(), 6)
      assert.equal(await recoverInterruptedUploadImports(), 0)
      assert.deepEqual(await getUploadHistory(owner), { activeUploads: [] })
      for (const fixture of fixtures) {
        const job = await getUploadImport(fixture.id, owner)
        assert.equal(job.status, fixture.expected)
        assert.equal(job.file_id, fixture.fileId)
        assert.equal(job.processed_rows, fixture.processed ?? 0)
        assert.equal(job.total_rows, fixture.processed ?? 0)
        if (terminal.has(fixture.status)) assert.deepEqual(job.finished_at, committedFinish)
        else assert.ok(job.finished_at > committedFinish)
      }
      assert.equal(await count('参谋数据'), 0)
    })

    await t.test('stop commits the processed prefix without recording rollback snapshots', async () => {
      const body = content(promotionHeaders, Array.from({ length: 501 }, (_, i) => promotion(String(1100000000000 + i))))
      const parsed = parsePromotionFile(body, 'promotion.csv')
      const run = await prepare('promotion', body)
      const shouldStop = run.control.shouldStop
      let processed = 0, requested = false
      run.control.shouldStop = async () => {
        if (processed >= 250 && !requested) { requested = true; await stopUploadImports(run.owner) }
        return shouldStop()
      }
      const result = await importPromotion(parsed, (progress) => { processed = progress.processedRows }, run.control)
      assert.equal(result.stopped, true)
      assert.equal(result.rows, 250)
      assert.equal(await count('推广数据'), 250)
      assert.equal(await count('诊断数据'), 0)
      assert.equal((await getUploadImport(run.job.id, run.owner)).status, 'stopped')
      assert.deepEqual(Object.keys(await getUploadHistory(run.owner)), ['activeUploads'])
      assert.equal((await getUploadHistory(run.owner)).activeUploads.length, 0)
    })





    await t.test('SPU uploads preserve explicitly supplied category, season and arrival date', async () => {
      const row = ['1920000000000','衬衫','春季','2026-11-20']
      const body = content(productImageHeaders,[row]),run=await prepare('product-images',body,'category-owner')
      await importProductImages(parseProductImageFile(body,'spu.csv'),undefined,run.control)
      const [saved]=await pool.query('SELECT 产品类目 category,季节 season,CAST(上新日期 AS CHAR) arrival FROM SPU明细 WHERE 款号=?',[row[0]])
      assert.deepEqual({...saved[0]},{category:'衬衫',season:'春季',arrival:'2026-11-20'})
    })
    await t.test('style-only imports preserve existing optional SPU attributes', async () => {
      const body=content(['款号'],[['1920000000000']]),run=await prepare('product-images',body,'category-fallback-owner')
      await importProductImages(parseProductImageFile(body,'spu.csv'),undefined,run.control)
      const [saved]=await pool.query('SELECT 产品类目 category,季节 season,CAST(上新日期 AS CHAR) arrival FROM SPU明细 WHERE 款号=?',['1920000000000'])
      assert.deepEqual({...saved[0]},{category:'衬衫',season:'春季',arrival:'2026-11-20'})
    })

    await t.test('all current sessions stop, including transfers, while another owner is untouched', async () => {
      const first = await createUploadImport('stop-owner', 'promotion', 'one.csv'); ids.push(first.id)
      const second = await createUploadImport('stop-owner', 'product-images', 'two.csv'); ids.push(second.id)
      await claimUploadImport(second.id, 'stop-owner', 'product-images', 'two.csv')
      const other = await createUploadImport('unrelated-owner', 'operations', 'three.csv'); ids.push(other.id)
      const stopped = await stopUploadImports('stop-owner')
      assert.equal(stopped.uploads.length, 2)
      assert.ok(stopped.uploads.every((job) => job.status === 'stopped'))
      assert.equal((await getUploadImport(other.id, 'unrelated-owner')).status, 'uploading')
      await stopUploadImports('unrelated-owner')
    })



    await t.test('blank and dash article numbers insert and update operations normally with no skipped rows', async () => {
      const old = operation('1930000000000', '2026-11-20', 'keep-original', 100)
      await importOperations(parseOperationsFile(content(operationsHeaders, [old]), 'old.csv'))
      const blankUpdate = operation(old[1], old[0], 'updated-blank-article', 999)
      blankUpdate[3] = '  '
      const blankInsert = operation('1930000000001', '2026-11-20', 'inserted-blank-article')
      blankInsert[3] = null
      const dashInsert = operation('1930000000003', '2026-11-20', 'inserted-dash-article')
      dashInsert[3] = ' - '
      const valid = operation('1930000000002', '2026-11-20', 'valid')
      valid[3] = 'K-6090'
      const body = content(operationsHeaders, [blankUpdate, blankInsert, dashInsert, valid])
      const run = await prepare('operations', body, 'blank-article-owner')
      const parsed = parseOperationsFile(body, 'operations.csv')
      const result = await importOperations(parsed, undefined, run.control)
      assert.equal(result.rows, 4)
      assert.equal(result.skippedRows, 0)
      assert.equal(result.uploadedRows, 3); assert.equal(result.updatedRows, 1)
      assert.equal(result.readRows, 4)
      const [saved] = await pool.query('SELECT `商品ID` id, `商品名称` name, `货号` article FROM `参谋数据` WHERE `商品ID` IN (?) ORDER BY `商品ID`', [[old[1], blankInsert[1], dashInsert[1], valid[1]]])
      assert.deepEqual(saved.map(row => ({ ...row })), [{ id: old[1], name: blankUpdate[2], article: null }, { id: blankInsert[1], name: blankInsert[2], article: null }, { id: valid[1], name: valid[2], article: valid[3] }, { id: dashInsert[1], name: dashInsert[2], article: '-' }])
      const emptyBody = content(operationsHeaders, [blankUpdate, blankInsert, dashInsert])
      const emptyRun = await prepare('operations', emptyBody, 'all-blank-article-owner')
      const emptyResult = await importOperations(parseOperationsFile(emptyBody, 'operations.csv'), undefined, emptyRun.control)
      assert.equal(emptyResult.rows, 3)
      assert.equal(emptyResult.skippedRows, 0)
      assert.equal(emptyResult.duplicateRows, 3)
      assert.equal((await getUploadImport(emptyRun.job.id, emptyRun.owner)).status, 'completed')
      await pool.query('DELETE FROM `参谋数据` WHERE `商品ID` = ? AND `统计日期` = ?', [old[1], old[0]])
    })

    await t.test('stopping operations import commits the processed prefix and creates diagnosis jobs', async () => {
      const rows = Array.from({ length: 251 }, (_, i) => operation(String(1910000000000 + i), '2026-11-22', `item-${i}`))
      const body = content(operationsHeaders, rows)
      const run = await prepare('operations', body, 'operations-stop-owner')
      const shouldStop = run.control.shouldStop
      let processed = 0, requested = false
      run.control.shouldStop = async () => {
        if (processed >= 250 && !requested) { requested = true; await stopUploadImports(run.owner) }
        return shouldStop()
      }
      const result = await importOperations(parseOperationsFile(body, 'operations.csv'), progress => { processed = progress.processedRows }, run.control)
      assert.equal(result.stopped, true)
      assert.equal(result.rows, 250)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `参谋数据` WHERE `商品ID` LIKE ?', ['1910000000%']))[0][0].total, 250)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `诊断数据` WHERE `商品ID` LIKE ?', ['1910000000%']))[0][0].total, 250)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `诊断数据` WHERE `商品ID` LIKE ?', ['1910000000%']))[0][0].total, 250)
    })

    await t.test('ordinary failures roll back business rows without a rollback journal', async () => {
      const body = content(promotionHeaders, Array.from({ length: 251 }, (_, i) => promotion(String(1500000000000 + i))))
      const run = await prepare('promotion', body, 'failure-owner')
      const realGet = database.getConnection
      database.getConnection = async () => {
        const connection = await realGet()
        const realQuery = connection.query.bind(connection)
        let writes = 0
        connection.query = (...args) => { if (String(args[0]).startsWith('INSERT INTO `推广数据`') && ++writes === 2) throw new Error('simulated later SQL failure'); return realQuery(...args) }
        const release = connection.release.bind(connection)
        connection.release = () => { connection.query = realQuery; release() }
        return connection
      }
      try { await assert.rejects(importPromotion(parsePromotionFile(body, 'promotion.csv'), undefined, run.control), /later SQL failure/) } finally { database.getConnection = realGet }
      await run.control.fail()
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `推广数据` WHERE `商品ID` LIKE ?', ['1500000000%']))[0][0].total, 0)
      assert.equal((await getUploadImport(run.job.id, run.owner)).status, 'failed')
    })

    await t.test('confirmed image conflicts update their original upload without rollback snapshots', async () => {
      const body = content(productImageHeaders, [image('1600000000000', 100), image('1600000000000', 200)])
      const parsed = parseProductImageFile(body, 'product-images.csv')
      const run = await prepare('product-images', body, 'review-owner')
      await createUploadReview(run.file, run.owner, ['款号','产品类目','季节','上新日期'], parsed.duplicates)
      await importProductImages(parsed, undefined, run.control)
      const group = parsed.duplicates[0]
      await resolveUploadReview('product-images', run.file.id, run.owner, [{ groupId: group.id, rowId: group.candidates[1].id }])
      assert.equal((await pool.query('SELECT `产品类目` category FROM `SPU明细` WHERE `款号` = ?', ['1600000000000']))[0][0].category, '品类200')
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `SPU明细` WHERE `款号` = ?', ['1600000000000']))[0][0].total, 1)
    })
    await t.test('legacy promotion recovery is stoppable and retains its committed rows', async () => {
      const rows = Array.from({ length: 251 }, (_, i) => promotion(String(1700000000000 + i)))
      const body = content(promotionHeaders, rows)
      const file = await saveUploadedFile('promotion', 'legacy.csv', body, 'legacy-owner')
      const parsed = parsePromotionFile(body, 'legacy.csv')
      await createUploadReview(file, 'legacy-owner', promotionHeaders, parsed.rows.map((row, i) => ({ id: `r${i}`, key: [row[3], row[0], row[1], row[2]], candidates: [{ id: `r${i}`, location: `第 ${i + 2} 行`, values: row, row }] })))
      const realGet = database.getConnection
      database.getConnection = async () => {
        const connection = await realGet(), query = connection.query.bind(connection), release = connection.release.bind(connection)
        let inserts = 0
        connection.query = async (...args) => {
          const result = await query(...args)
          if (String(args[0]).startsWith('INSERT INTO `推广数据`') && ++inserts === 1) await stopUploadImports('legacy-owner')
          return result
        }
        connection.release = () => { connection.query = query; release() }
        return connection
      }
      let result
      try { result = await importPendingPromotionReview(file.id, 'legacy-owner', true) } finally { database.getConnection = realGet }
      assert.equal(result.imported.stopped, true)
      assert.equal(result.imported.rows, 250)
      assert.equal(result.review.groups, 1)
      const latest = (await pool.query('SELECT id FROM 上传导入记录 WHERE user_id = ? ORDER BY sequence_number DESC LIMIT 1', ['legacy-owner']))[0][0]
      ids.push(latest.id)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `推广数据` WHERE `商品ID` LIKE ?', ['1700000000%']))[0][0].total, 250)
    })
    await t.test('legacy image confirmation creates a tracked operation without deleting older data', async () => {
      const old = image('1800000000000', 99)
      await importProductImages(parseProductImageFile(content(productImageHeaders, [old]), 'old.csv'))
      const body = content(productImageHeaders, [image(old[0], 100), image(old[0], 200)])
      const file = await saveUploadedFile('product-images', 'legacy-image.csv', body, 'legacy-image-owner')
      const parsed = parseProductImageFile(body, 'legacy-image.csv')
      await createUploadReview(file, 'legacy-image-owner', ['款号','产品类目','季节','上新日期'], parsed.duplicates)
      const group = parsed.duplicates[0]
      await resolveUploadReview('product-images', file.id, 'legacy-image-owner', [{ groupId: group.id, rowId: group.candidates[1].id }], true)
      const latest = (await pool.query('SELECT id FROM 上传导入记录 WHERE user_id = ? ORDER BY sequence_number DESC LIMIT 1', ['legacy-image-owner']))[0][0]
      ids.push(latest.id)
      assert.equal((await pool.query('SELECT `产品类目` category FROM `SPU明细` WHERE `款号` = ?', [old[0]]))[0][0].category, '品类200')
    })
    assert.deepEqual(await getUploadHistory('test-admin'), { activeUploads: [] })
  } finally {
    for (const id of ids) if (redisClient.isOpen) await redisClient.del(`operations:uploads:stop:${id}`)
    if (pool && redisClient.isOpen) {
      const [owners] = await pool.query('SELECT DISTINCT user_id FROM 上传导入记录')
      for (const owner of owners) await redisClient.del(`operations:uploads:stop-version:${owner.user_id}`)
    }
    if (redisClient.isOpen) await redisClient.quit()
    Object.assign(database, original)
    if (pool) await pool.end()
    if (created) { assert.match(schema, /^operations_upload_test_[a-f0-9]{32}$/); await original.query.call(database, 'DROP DATABASE ' + q(schema)) }
    await database.end()
    config.uploadDirectory = originalDirectory; config.uploadImportBatchRows = originalBatchRows
    assert.ok(root.startsWith(join(tmpdir(), 'upload-history-test-')))
    await rm(root, { recursive: true, force: true })
  }
})
