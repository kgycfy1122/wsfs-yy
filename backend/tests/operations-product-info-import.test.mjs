import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import express from 'express'
import { createConnection } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { operationsProductInfoFields, operationsProductDate, readOperationsProductInfoSource, importOperationsProductInfo } from '../dist/import-operations-product-info.js'
import { safeImageUrl } from '../dist/taobao-data.js'
import { onTaobaoSourceChanged } from '../dist/taobao-source-events.js'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKXcAAAAASUVORK5CYII=', 'base64')
const filename = createHash('sha256').update(png).digest('hex') + '.png'
function snapshot() {
  return { baseToken: 'ShtTbpEyyaqfGmsinKqcSAUanbh', tableId: 'tblkaJgUIVPt3YZW', viewId: 'vewk0ylJor',
    metadata: { table: { id: 'tblkaJgUIVPt3YZW' }, fields: operationsProductInfoFields.map((name, index) => ({ name, id: 'field' + index })) },
    pages: [{ offset: 0, rev: 10, timezone: 'Asia/Shanghai', has_more: false,
      query_context: { record_scope: 'view_filtered_records', field_scope: 'selected_fields' },
      field_id_list: operationsProductInfoFields.map((_, index) => 'field' + index), record_id_list: ['record1', 'record2'],
      data: [ ['001', '000A', '2026-12-06T16:00:00.000Z', '冬季', [{ file_token: 'file1', name: 'first.png', size: png.length }], '毛衣', ['淘汰款'], 0],
        ['2', '\\N', null, null, null, null, null, null] ] } ] }
}
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'operations-product-info-test-'))
  await mkdir(join(directory, 'attachments'))
  await writeFile(join(directory, 'attachments', 'file1.png'), png)
  await writeFile(join(directory, 'source.json'), JSON.stringify(snapshot()))
  return directory
}
after(async () => { await database.end() })

test('source preserves exact IDs, Shanghai dates, zeros and empty styles and rejects partial or conflicting data', async () => {
  const directory = await fixture()
  try {
    const source = await readOperationsProductInfoSource(directory)
    assert.deepEqual(source.rows, [ ['001', '000A', '2026-12-07', '冬季', '/api/taobao/product-images/' + filename, '毛衣', '淘汰款', '0.00'],
      ['2', null, null, null, null, null, null, null] ])
    assert.equal(source.nullStyleRows, 1)
    assert.equal(source.images.length, 1)
    assert.equal(operationsProductDate('2026-12-07T00:00:00+08:00'), '2026-12-07')
    assert.throws(() => operationsProductDate('2026-02-30'), /日期无效/)
    assert.throws(() => operationsProductDate('2026-02-30T00:00:00+08:00'), /日期无效/)
    assert.equal(safeImageUrl(source.rows[0][4]), source.rows[0][4])
    assert.equal(safeImageUrl('/api/taobao/product-images/../../source.json'), null)
    assert.equal(safeImageUrl('/api/taobao/product-images/' + filename + '?token=hidden'), null)
    for (const mutate of [
      value => { value.pages[0].has_more = true },
      value => { value.pages[0].field_id_list.pop() },
      value => { value.pages[0].data[1][0] = '001'; value.pages[0].data[1][1] = 'CONFLICT' },
      value => { value.pages[0].data[0][0] = 10000000000000001 },
      value => { value.pages[0].data[0][4][0].size++ },
      value => { value.pages[0].data[0][7] = 1.234 },
      value => { value.pages[0].data[0][6] = ['淘汰款', '部分淘汰'] },
      value => { value.viewId = 'OTHER' },
    ]) {
      const invalid = snapshot(); mutate(invalid)
      await writeFile(join(directory, 'source.json'), JSON.stringify(invalid))
      await assert.rejects(readOperationsProductInfoSource(directory))
    }
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('product images require an active login, serve exact bytes, and reject missing or unsafe filenames', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'operations-product-image-route-'))
  const original = { directory: config.uploadDirectory, execute: database.execute }
  let server
  try {
    config.uploadDirectory = directory
    await mkdir(join(directory, '.operations-product-images'))
    await writeFile(join(directory, '.operations-product-images', filename), png)
    database.execute = async (_sql, [id]) => [[{ is_active: id === 'active' ? 1 : 0, session_version: 0 }], []]
    const { default: router } = await import('../dist/routes/taobao.js')
    const app = express()
    app.use((request, _response, next) => { request.session = { userId: request.get('x-test-user'), userVersion: 0 }; next() })
    app.use('/api/taobao', router)
    server = app.listen(0, '127.0.0.1')
    await new Promise(resolve => server.once('listening', resolve))
    const root = 'http://127.0.0.1:' + server.address().port + '/api/taobao/product-images/'
    assert.equal((await fetch(root + filename)).status, 401)
    assert.equal((await fetch(root + filename, { headers: { 'x-test-user': 'revoked' } })).status, 401)
    const response = await fetch(root + filename, { headers: { 'x-test-user': 'active' } })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /image\/png/)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png)
    for (const name of ['0'.repeat(64) + '.webp', '..%2Fsource.json', '0'.repeat(64) + '.svg']) {
      assert.equal((await fetch(root + name, { headers: { 'x-test-user': 'active' } })).status, 404)
    }
  } finally {
    if (server) await new Promise(resolve => server.close(resolve))
    config.uploadDirectory = original.directory; database.execute = original.execute
    await rm(directory, { recursive: true, force: true })
  }
})

test('product import previews without writes, upserts eight fields, preserves unrelated rows, and rolls back failures', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1',
}, async () => {
  const directory = await fixture(), originalDirectory = config.uploadDirectory
  const schema = 'operations_product_info_test_' + randomUUID().replaceAll('-', '')
  assert.match(schema, /^operations_product_info_test_[a-f0-9]{32}$/)
  const connection = await createConnection({ host: config.database.host, port: config.database.port,
    user: config.database.user, password: config.database.password, charset: 'utf8mb4' })
  let created = false
  let notifications = 0
  const stop = onTaobaoSourceChanged(() => { notifications++ })
  try {
    config.uploadDirectory = directory
    await connection.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    created = true
    await connection.query('USE `' + schema + '`')
    await connection.query(await readFile(new URL('../migrations/085_create_operations_product_info.sql', import.meta.url), 'utf8'))
    await connection.query(await readFile(new URL('../migrations/087_add_operations_product_designer.sql', import.meta.url), 'utf8'))
    await connection.query(await readFile(new URL('../migrations/088_add_operations_product_cooperation_level.sql', import.meta.url), 'utf8'))
    await connection.query("INSERT INTO `运营商品信息` (`商品ID`,`货号`,`一口价`) VALUES ('001','OLD',99),('9','UNRELATED',199)")
    await connection.query("UPDATE `运营商品信息` SET `设计师`='于琪' WHERE `商品ID`='001'")
    await connection.query("UPDATE `运营商品信息` SET `合作级别`='主推' WHERE `商品ID`='001'")
    const [levelColumn] = await connection.query("SHOW COLUMNS FROM `运营商品信息` LIKE '合作级别'")
    assert.equal(levelColumn[0].Type, 'varchar(128)'); assert.equal(levelColumn[0].Null, 'YES')
    const read = async () => (await connection.query('SELECT *, CAST(`上新日期` AS CHAR) AS `上新日期` FROM `运营商品信息` ORDER BY `商品ID`'))[0]
    const source = await readOperationsProductInfoSource(directory), before = await read()
    const preview = await importOperationsProductInfo(source, false, connection)
    assert.equal(preview.insertedRows, 1); assert.equal(preview.updatedRows, 1)
    assert.deepEqual(await read(), before)
    assert.equal(notifications, 0, 'preview does not invalidate the published cache')
    await assert.rejects(readdir(join(directory, '.operations-product-images')), /ENOENT/)
    const imported = await importOperationsProductInfo(source, true, connection)
    assert.equal(imported.targetRows, 3); assert.equal(imported.mismatchRows, 0)
    assert.equal(notifications, 1, 'a changed import triggers cache warming after commit')
    const after = await read()
    assert.equal(after.find(row => row['商品ID'] === '001')['货号'], '000A')
    assert.equal(after.find(row => row['商品ID'] === '001')['设计师'], '于琪', 'existing eight-field import preserves the new owner field')
    assert.equal(after.find(row => row['商品ID'] === '001')['合作级别'], '主推', 'existing base import preserves cooperation level')
    assert.equal(after.find(row => row['商品ID'] === '001')['一口价'], '0.00')
    assert.equal(after.find(row => row['商品ID'] === '2')['货号'], null)
    assert.deepEqual(after.find(row => row['商品ID'] === '9'), before.find(row => row['商品ID'] === '9'))
    assert.deepEqual(await readFile(join(directory, '.operations-product-images', filename)), png)
    const repeated = await importOperationsProductInfo(source, true, connection)
    assert.equal(repeated.insertedRows, 0); assert.equal(repeated.updatedRows, 0); assert.equal(repeated.unchangedRows, 2)
    assert.equal(repeated.filesCreated, 0)
    assert.equal(notifications, 1, 'an identical import does not rebuild the cache')
    const commit = connection.commit.bind(connection)
    connection.commit = async () => { throw new Error('simulated commit failure') }
    const changed = { ...source, rows: source.rows.map(row => [...row]) }; changed.rows[0][1] = 'CHANGED'
    try { await assert.rejects(importOperationsProductInfo(changed, true, connection), /simulated commit failure/) }
    finally { connection.commit = commit }
    assert.deepEqual(await read(), after)
    assert.equal(notifications, 1, 'failed commits do not announce new data')
  } finally {
    stop()
    config.uploadDirectory = originalDirectory
    if (created) await connection.query('DROP DATABASE `' + schema + '`')
    await connection.end(); await rm(directory, { recursive: true, force: true })
  }
})
