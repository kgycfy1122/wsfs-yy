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
import { beginUploadImport, claimUploadImport, createUploadImport, finishArchivedUpload, getUploadImport, getUploadHistory, stopUploadImports, undoUploadImport } from '../dist/upload-history.js'
import { importPromotion, parsePromotionFile, promotionHeaders } from '../dist/promotion-import.js'
import { importProductImages, parseProductImageFile, productImageHeaders } from '../dist/product-image-import.js'
import { importOperations, parseOperationsFile, operationsHeaders } from '../dist/operations-import.js'
import { resolveUploadReview, createUploadReview, importPendingPromotionReview } from '../dist/upload-reviews.js'
import { saveUploadedFile } from '../dist/uploads.js'
import { migrateSummaryDiagnosis } from './summary-diagnosis-helpers.mjs'

test('upload stop and undo against an isolated MySQL database', { skip: process.env.RUN_MYSQL_UPLOAD_TESTS !== '1' }, async (t) => {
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
      await pool.query(await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    }
    for (const file of ['040_create_taobao_diagnosis_jobs.sql', '041_create_taobao_diagnosis_results.sql', '042_add_summary_promotion_fields.sql']) {
      await pool.query(await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    }
    await migrateSummaryDiagnosis(pool)
    database.query = pool.query.bind(pool)
    database.execute = pool.execute.bind(pool)
    database.getConnection = pool.getConnection.bind(pool)
    config.uploadDirectory = root
    config.uploadImportBatchRows = 50000
    if (!redisClient.isOpen) await redisClient.connect()
    const source = ['2026-11-25', '人群推广', '冬季计划', '1099699999999', 100, 0.2, 2, 4.45, '12.5%', 50, 10, '1%', 500, '2%', 10, 2, 445, '40%', 4, 10, 50000, 100]
    const promotion = (id) => source.map((value, index) => index === 3 ? id : value)
    const image = (id, price = 199, url = 'first.jpg') => [id, '2026-11-20;毛衣', '女装>毛衣', price, '上市年份季节：2026年冬季', url]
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

    await t.test('stop commits the processed prefix and undo removes only that prefix', async () => {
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
      assert.equal(await count('推广表'), 250)
      assert.equal(await count('运营汇总表'), 0)
      assert.equal(await count('upload_import_changes'), 250)
      assert.equal((await getUploadImport(run.job.id, run.owner)).status, 'stopped')
      const undone = await undoUploadImport(run.job.id, run.owner)
      assert.equal(undone.revertedRows, 250)
      assert.equal(await count('推广表'), 0)
      assert.equal(await count('运营汇总表'), 0)
      assert.deepEqual(await readdir(join(root, 'promotion')), [])
      assert.equal((await undoUploadImport(run.job.id, run.owner)).revertedRows, 250)
    })

    await t.test('undo does not delete a full-row duplicate that already existed before upload', async () => {
      const existing = promotion('1200000000000'), added = promotion('1200000000001')
      await importPromotion(parsePromotionFile(content(promotionHeaders, [existing]), 'old.csv'))
      const body = content(promotionHeaders, [existing, added])
      const run = await prepare('promotion', body)
      await importPromotion(parsePromotionFile(body, 'promotion.csv'), undefined, run.control)
      assert.equal(await count('推广表'), 2)
      const undone = await undoUploadImport(run.job.id, run.owner)
      assert.equal(undone.revertedRows, 1)
      assert.equal(await count('推广表'), 1)
      assert.equal((await pool.query('SELECT `商品ID` id FROM `推广表`'))[0][0].id, existing[3])
    })

    await t.test('image undo restores all old values and removes only newly inserted products', async () => {
      const old = image('1300000000000', 199, 'old.jpg')
      await importProductImages(parseProductImageFile(content(productImageHeaders, [old]), 'old.csv'))
      const [originalRows] = await pool.query('SELECT *, CAST(`更新时间` AS CHAR) changed FROM `商品主图表` WHERE `商品ID` = ?', [old[0]])
      const body = content(productImageHeaders, [image(old[0], 299, 'new.jpg'), image('1300000000001')])
      const run = await prepare('product-images', body)
      await importProductImages(parseProductImageFile(body, 'product-images.csv'), undefined, run.control)
      const undone = await undoUploadImport(run.job.id, run.owner)
      assert.equal(undone.revertedRows, 2)
      const [restored] = await pool.query('SELECT *, CAST(`更新时间` AS CHAR) changed FROM `商品主图表` WHERE `商品ID` = ?', [old[0]])
      assert.deepEqual(restored, originalRows)
      assert.equal(await count('商品主图表'), 1)
    })

    await t.test('multiple image categories select the nearest Taobao category before import and undo', async () => {
      const row = image('1920000000000')
      row[1] = '2026-11-20;衬衫;毛衣;短裙'
      row[2] = '女装>毛针织衫'
      const body = content(productImageHeaders, [row])
      const run = await prepare('product-images', body, 'category-owner')
      await importProductImages(parseProductImageFile(body, 'product-images.csv'), undefined, run.control)
      const [saved] = await pool.query('SELECT `产品类目` category, `淘宝类目` taobao, CAST(`上新日期` AS CHAR) arrival FROM `商品主图表` WHERE `商品ID` = ?', [row[0]])
      assert.deepEqual({ ...saved[0] }, { category: '毛衣', taobao: '毛针织衫', arrival: '2026-11-20' })
      assert.equal((await undoUploadImport(run.job.id, run.owner)).revertedRows, 1)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `商品主图表` WHERE `商品ID` = ?', [row[0]]))[0][0].total, 0)
    })

    await t.test('unmatched image categories use the Taobao mapping and remain undoable', async () => {
      const row = image('1940000000000')
      row[1] = '2026-11-20;马甲;店铺热卖'
      row[2] = '女装>棉衣/棉服'
      const body = content(productImageHeaders, [row])
      const run = await prepare('product-images', body, 'category-fallback-owner')
      await importProductImages(parseProductImageFile(body, 'product-images.csv'), undefined, run.control)
      const [saved] = await pool.query('SELECT `产品类目` category, `淘宝类目` taobao, CAST(`上新日期` AS CHAR) arrival FROM `商品主图表` WHERE `商品ID` = ?', [row[0]])
      assert.deepEqual({ ...saved[0] }, { category: '棉衣', taobao: '棉衣/棉服', arrival: '2026-11-20' })
      assert.equal((await undoUploadImport(run.job.id, run.owner)).revertedRows, 1)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `商品主图表` WHERE `商品ID` = ?', [row[0]]))[0][0].total, 0)
    })

    await t.test('later edits and later uploads using the same row are protected', async () => {
      const body = content(productImageHeaders, [image('1400000000000')])
      const run = await prepare('product-images', body)
      await importProductImages(parseProductImageFile(body, 'product-images.csv'), undefined, run.control)
      await pool.query('UPDATE `商品主图表` SET `主图` = ? WHERE `商品ID` = ?', ['edited-after.jpg', '1400000000000'])
      assert.equal((await undoUploadImport(run.job.id, run.owner)).protectedRows, 1)
      assert.equal((await pool.query('SELECT `主图` image FROM `商品主图表` WHERE `商品ID` = ?', ['1400000000000']))[0][0].image, 'edited-after.jpg')
      const promotionBody = content(promotionHeaders, [promotion('1400000000001')])
      const first = await prepare('promotion', promotionBody, 'first-owner')
      await importPromotion(parsePromotionFile(promotionBody, 'promotion.csv'), undefined, first.control)
      const second = await prepare('promotion', promotionBody, 'second-owner')
      await importPromotion(parsePromotionFile(promotionBody, 'promotion.csv'), undefined, second.control)
      assert.equal((await undoUploadImport(first.job.id, first.owner)).protectedRows, 1)
      assert.equal((await undoUploadImport(second.job.id, second.owner)).revertedRows, 0)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `推广表` WHERE `商品ID` = ?', ['1400000000001']))[0][0].total, 1)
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
      await assert.rejects(undoUploadImport(first.id, 'second-owner'), /不存在/)
      await assert.rejects(undoUploadImport(first.id, 'stop-owner'), /上一次/)
    })

    await t.test('operations upsert undo restores previous composite-key rows and removes newly inserted rows', async () => {
      const old = operation('1900000000000', '2026-11-20', 'old-name', 100)
      await importOperations(parseOperationsFile(content(operationsHeaders, [old]), 'old.csv'))
      const [before] = await pool.query('SELECT * FROM `运营主表` WHERE `商品ID` = ?', [old[1]])
      const body = content(operationsHeaders, [operation(old[1], old[0], 'new-name', 200), operation('1900000000001', '2026-11-21', 'new-product', 300)])
      const run = await prepare('operations', body, 'operations-owner')
      await importOperations(parseOperationsFile(body, 'operations.csv'), undefined, run.control)
      assert.equal(await count('运营主表'), 2)
      assert.equal((await undoUploadImport(run.job.id, run.owner)).revertedRows, 2)
      const [restored] = await pool.query('SELECT * FROM `运营主表` WHERE `商品ID` = ?', [old[1]])
      assert.deepEqual(restored, before)
      assert.equal(await count('运营主表'), 1)
      assert.deepEqual(await readdir(join(root, 'operations')), [])
    })

    await t.test('blank and dash article numbers never insert or overwrite operations rows and are counted as skipped', async () => {
      const old = operation('1930000000000', '2026-11-20', 'keep-original', 100)
      await importOperations(parseOperationsFile(content(operationsHeaders, [old]), 'old.csv'))
      const blankUpdate = operation(old[1], old[0], 'must-not-overwrite', 999)
      blankUpdate[3] = '  '
      const blankInsert = operation('1930000000001', '2026-11-20', 'must-not-insert')
      blankInsert[3] = null
      const dashInsert = operation('1930000000003', '2026-11-20', 'must-not-insert-dash')
      dashInsert[3] = ' - '
      const valid = operation('1930000000002', '2026-11-20', 'valid')
      valid[3] = 'K-6090'
      const body = content(operationsHeaders, [blankUpdate, blankInsert, dashInsert, valid])
      const run = await prepare('operations', body, 'blank-article-owner')
      const parsed = parseOperationsFile(body, 'operations.csv')
      const result = await importOperations(parsed, undefined, run.control)
      assert.equal(result.rows, 1)
      assert.equal(result.skippedRows, 3)
      assert.equal(result.readRows, 4)
      const [saved] = await pool.query('SELECT `商品ID` id, `商品名称` name FROM `运营主表` WHERE `商品ID` IN (?) ORDER BY `商品ID`', [[old[1], blankInsert[1], dashInsert[1], valid[1]]])
      assert.deepEqual(saved.map(row => ({ ...row })), [{ id: old[1], name: old[2] }, { id: valid[1], name: valid[2] }])
      assert.equal((await undoUploadImport(run.job.id, run.owner)).revertedRows, 1)
      const emptyBody = content(operationsHeaders, [blankUpdate, blankInsert, dashInsert])
      const emptyRun = await prepare('operations', emptyBody, 'all-blank-article-owner')
      const emptyResult = await importOperations(parseOperationsFile(emptyBody, 'operations.csv'), undefined, emptyRun.control)
      assert.equal(emptyResult.rows, 0)
      assert.equal(emptyResult.skippedRows, 3)
      assert.equal((await getUploadImport(emptyRun.job.id, emptyRun.owner)).status, 'completed')
      assert.equal((await undoUploadImport(emptyRun.job.id, emptyRun.owner)).revertedRows, 0)
      await pool.query('DELETE FROM `运营主表` WHERE `商品ID` = ? AND `统计日期` = ?', [old[1], old[0]])
    })

    await t.test('stopping operations import commits processed rows and undo removes only that prefix', async () => {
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
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `运营主表` WHERE `商品ID` LIKE ?', ['1910000000%']))[0][0].total, 250)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `运营汇总表` WHERE `商品ID` LIKE ?', ['1910000000%']))[0][0].total, 250)
      assert.equal((await undoUploadImport(run.job.id, run.owner)).revertedRows, 250)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `运营主表` WHERE `商品ID` LIKE ?', ['1910000000%']))[0][0].total, 0)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `运营汇总表` WHERE `商品ID` LIKE ?', ['1910000000%']))[0][0].total, 250)
    })

    await t.test('ordinary failures roll back both business rows and the undo journal', async () => {
      const body = content(promotionHeaders, Array.from({ length: 251 }, (_, i) => promotion(String(1500000000000 + i))))
      const run = await prepare('promotion', body, 'failure-owner')
      const realGet = database.getConnection
      database.getConnection = async () => {
        const connection = await realGet()
        const realQuery = connection.query.bind(connection)
        let writes = 0
        connection.query = (...args) => { if (String(args[0]).startsWith('INSERT INTO `推广表`') && ++writes === 2) throw new Error('simulated later SQL failure'); return realQuery(...args) }
        const release = connection.release.bind(connection)
        connection.release = () => { connection.query = realQuery; release() }
        return connection
      }
      try { await assert.rejects(importPromotion(parsePromotionFile(body, 'promotion.csv'), undefined, run.control), /later SQL failure/) } finally { database.getConnection = realGet }
      await run.control.fail()
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `推广表` WHERE `上传批次ID` = ?', [run.job.id]))[0][0].total, 0)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM upload_import_changes WHERE import_id = ?', [run.job.id]))[0][0].total, 0)
      assert.equal((await getUploadImport(run.job.id, run.owner)).status, 'failed')
    })

    await t.test('confirmed image conflicts belong to their original upload and are undone too', async () => {
      const body = content(productImageHeaders, [image('1600000000000', 100), image('1600000000000', 200)])
      const parsed = parseProductImageFile(body, 'product-images.csv')
      const run = await prepare('product-images', body, 'review-owner')
      await createUploadReview(run.file, run.owner, ['商品ID', '上新日期', '产品类目', '淘宝类目', '一口价', '季节', '主图'], parsed.duplicates)
      await importProductImages(parsed, undefined, run.control)
      const group = parsed.duplicates[0]
      await resolveUploadReview('product-images', run.file.id, run.owner, [{ groupId: group.id, rowId: group.candidates[1].id }])
      assert.equal((await pool.query('SELECT `一口价` price FROM `商品主图表` WHERE `商品ID` = ?', ['1600000000000']))[0][0].price, '200.00')
      assert.equal((await undoUploadImport(run.job.id, run.owner)).revertedRows, 1)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `商品主图表` WHERE `商品ID` = ?', ['1600000000000']))[0][0].total, 0)
    })
    await t.test('legacy promotion recovery is stoppable and its new records can be undone', async () => {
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
          if (String(args[0]).startsWith('INSERT INTO upload_import_changes') && ++inserts === 1) await stopUploadImports('legacy-owner')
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
      const latest = (await getUploadHistory('legacy-owner')).lastUpload
      ids.push(latest.id)
      assert.equal((await undoUploadImport(latest.id, 'legacy-owner')).revertedRows, 250)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM `推广表` WHERE `商品ID` LIKE ?', ['1700000000%']))[0][0].total, 0)
    })
    await t.test('legacy image confirmation creates a tracked operation without deleting older data', async () => {
      const old = image('1800000000000', 99, 'original.jpg')
      await importProductImages(parseProductImageFile(content(productImageHeaders, [old]), 'old.csv'))
      const body = content(productImageHeaders, [image(old[0], 100), image(old[0], 200)])
      const file = await saveUploadedFile('product-images', 'legacy-image.csv', body, 'legacy-image-owner')
      const parsed = parseProductImageFile(body, 'legacy-image.csv')
      await createUploadReview(file, 'legacy-image-owner', ['商品ID', '上新日期', '产品类目', '淘宝类目', '一口价', '季节', '主图'], parsed.duplicates)
      const group = parsed.duplicates[0]
      await resolveUploadReview('product-images', file.id, 'legacy-image-owner', [{ groupId: group.id, rowId: group.candidates[1].id }], true)
      const latest = (await getUploadHistory('legacy-image-owner')).lastUpload
      ids.push(latest.id)
      await undoUploadImport(latest.id, 'legacy-image-owner')
      assert.equal((await pool.query('SELECT `一口价` price, `主图` image FROM `商品主图表` WHERE `商品ID` = ?', [old[0]]))[0][0].price, '99.00')
    })
    assert.ok((await getUploadHistory('test-admin')).lastUpload === null)
  } finally {
    for (const id of ids) if (redisClient.isOpen) await redisClient.del(`operations:uploads:stop:${id}`)
    if (pool && redisClient.isOpen) {
      const [owners] = await pool.query('SELECT DISTINCT user_id FROM upload_imports')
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
