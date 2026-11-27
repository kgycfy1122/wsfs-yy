import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { after, test } from 'node:test'
import express from 'express'
import * as XLSX from 'xlsx'
import { promotionHeaders } from '../dist/promotion-import.js'
import { operationsHeaders } from '../dist/operations-import.js'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'

const directory = await mkdtemp(join(tmpdir(), 'operations-uploads-test-'))
config.uploadDirectory = directory
config.uploadMaxBytes = 8192
const originalExecute = database.execute
const originalGetConnection = database.getConnection
const imports = []
let failImport = false
let failAtWrite = null
let commits = 0
let rollbacks = 0
database.execute = async (sql, [id]) => sql.includes('upload_imports') ? [[], []] : [[{ role: id === 'admin' ? 'admin' : 'operator', is_active: 1 }], []]
database.getConnection = async () => ({
  beginTransaction: async () => {},
  query: async (sql, values) => {
    if (failImport || imports.length === failAtWrite) throw new Error('Simulated database failure')
    if (sql.startsWith('SELECT')) return [[], []]
    imports.push({ sql, values })
    return [{ affectedRows: values[0].length }, []]
  },
  commit: async () => { commits++ }, rollback: async () => { rollbacks++ }, release: () => {},
})
const { default: uploadsRouter } = await import('../dist/routes/uploads.js')
const app = express()
app.use((request, _response, next) => {
  request.session = { userId: request.get('X-Test-User') }
  next()
})
app.use('/uploads', uploadsRouter)
app.use((_error, _request, response, _next) => response.status(500).json({ error: { message: '模拟导入失败。' } }))
const server = await new Promise((resolve) => {
  const listener = app.listen(0, '127.0.0.1', () => resolve(listener))
})
const base = `http://127.0.0.1:${server.address().port}/uploads`
const origin = config.allowedOrigins[0]
const csv = Buffer.from('\uFEFF宝贝ID,宝贝分类,淘宝类目,宝贝一口价,类目属性,主图位置1\r\n1099699999999,2026-11-20;毛衣,女装>毛衣,199.90,上市年份季节：2026年冬季,https://example.com/product.jpg\r\n')
const promotionRow = ['2026-11-25', '人群推广', '冬季计划', '1099699999999', 100, 0.2, 2, 4.45, '12.5%', 50, 10, '1%', 500, '2%', 10, 2, 445, '40%', 4, 10, 50000, 100]
const promotionCsv = Buffer.from('\uFEFF' + XLSX.utils.sheet_to_csv(XLSX.utils.aoa_to_sheet([promotionHeaders, promotionRow])))
const operationsRow = ['2026-11-25', '1099699999999', '冬季毛衣', 'K6090540', '在售', 10, 20, 1, 2, 2, 1, 1, 100, '2.5%', 1, 1, 100, '1%', 1, 0, 0, 10, 0, 100, 100, 1]
const operationsCsv = Buffer.from('\uFEFF' + XLSX.utils.sheet_to_csv(XLSX.utils.aoa_to_sheet([operationsHeaders, operationsRow])))
const operationsXlsBook = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(operationsXlsBook, XLSX.utils.aoa_to_sheet([operationsHeaders, operationsRow]), '运营主表')
const operationsXlsBytes = XLSX.write(operationsXlsBook, { bookType: 'biff8', type: 'buffer' })

async function upload(kind, name, body, extraHeaders = {}) {
  return fetch(`${base}/${kind}`, {
    method: 'POST', body,
    headers: { 'X-Test-User': 'admin', Origin: origin, 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(name), ...extraHeaders },
  })
}

after(async () => {
  await new Promise((resolve) => server.close(resolve))
  database.execute = originalExecute
  database.getConnection = originalGetConnection
  await database.end()
  assert.ok(directory.startsWith(join(tmpdir(), 'operations-uploads-test-')))
  await rm(directory, { recursive: true, force: true })
})

test('requires an authenticated administrator for configuration and uploads', async () => {
  assert.equal((await fetch(base)).status, 401)
  assert.equal((await fetch(base, { headers: { 'X-Test-User': 'member' } })).status, 403)
  assert.equal((await upload('operations', '运营.csv', csv, { 'X-Test-User': '' })).status, 401)
  assert.equal((await upload('operations', '运营.csv', csv, { 'X-Test-User': 'member' })).status, 403)
  const response = await fetch(base, { headers: { 'X-Test-User': 'admin' } })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { extensions: ['.csv', '.xls', '.xlsx'], maxBytes: 8192 })
})

test('separates all three categories and preserves Chinese filenames and bytes', async () => {
  for (const kind of ['product-images', 'operations', 'promotion']) {
    const source = kind === 'promotion' ? promotionCsv : kind === 'operations' ? operationsCsv : csv
    const response = await upload(kind, '运营表（最新）.CSV', source)
    assert.equal(response.status, 201)
    const { file, imported } = await response.json()
    assert.equal(file.kind, kind)
    assert.equal(file.originalName, '运营表（最新）.CSV')
    assert.equal(file.size, source.length)
    assert.deepEqual(await readFile(join(directory, kind, `${file.id}.csv`)), source)
    const metadata = JSON.parse(await readFile(join(directory, kind, `${file.id}.json`), 'utf8'))
    assert.equal(metadata.uploadedBy, 'admin')
    assert.equal(metadata.originalName, file.originalName)
    assert.ok(!('path' in file))
    if (kind === 'product-images') {
      assert.deepEqual(imported, { table: '商品主图表', rows: 1, skippedRows: 0, batches: 1 })
      assert.deepEqual(imports.at(-1).values[0][0], ['1099699999999', '2026-11-20', '毛衣', '毛衣', '199.90', '冬季', 'https://example.com/product.jpg'])
    } else if (kind === 'promotion') {
      assert.deepEqual(imported, { table: '推广表', rows: 1, skippedRows: 0, batches: 1 })
      const inserted = imports.at(-1)
      assert.ok(inserted.sql.startsWith('INSERT INTO `推广表`'))
      assert.equal(inserted.values[0][0][3], '1099699999999')
      assert.equal(inserted.values[0][0][8], '0.12500000')
    } else {
      assert.deepEqual(imported, { table: '运营主表', rows: 1, skippedRows: 0, batches: 1 })
      const inserted = imports.at(-1)
      assert.ok(inserted.sql.startsWith('INSERT INTO `运营主表`'))
      assert.deepEqual(inserted.values[0][0], ['2026-11-25', '1099699999999', '冬季毛衣', 'K6090540', '在售', '10', '20', '1', '2', '2', '1', '1', '100.00', '0.02500000', '1', '1', '100.00', '0.01000000', '1', '0', '0.00', '10.0000', '0.00', '100.00', '100.00', '1'])
    }
  }
})

test('accepts Excel XLS exports and keeps same-name uploads separately', async () => {
  const ids = []
  for (let index = 0; index < 2; index++) {
    const response = await upload('operations', '运营主表.xls', operationsXlsBytes)
    assert.equal(response.status, 201)
    const { file } = await response.json()
    ids.push(file.id)
    assert.deepEqual(await readFile(join(directory, 'operations', `${file.id}.xls`)), Buffer.from(operationsXlsBytes))
  }
  assert.notEqual(ids[0], ids[1])
})

test('rejects unsafe names, unsupported types, invalid formats and empty files', async () => {
  for (const [name, body] of [
    ['运行.exe', csv], ['数据.execl', csv], ['../运营.csv', csv], ['..\\运营.csv', csv],
    ['空.csv', Buffer.alloc(0)], ['伪装.xlsx', csv], ['伪装.xls', csv],
    ['二进制.csv', Buffer.from([0x4d, 0x5a, 0x00, 0x00])],
  ]) {
    assert.equal((await upload('operations', name, body)).status, 400, name)
  }
  assert.equal((await upload('invalid-kind', '运营.csv', csv)).status, 400)
  assert.equal((await upload('operations', '运营.csv', csv, { 'X-File-Name': '%bad%' })).status, 400)
})

test('enforces origin, body type and size before storing files', async () => {
  assert.equal((await upload('operations', '运营.csv', csv, { Origin: 'https://untrusted.example' })).status, 403)
  assert.equal((await upload('operations', '运营.csv', csv, { 'Content-Type': 'text/plain' })).status, 415)
  assert.equal((await upload('operations', '运营.csv', csv, { 'Content-Encoding': 'gzip' })).status, 415)
  const response = await upload('promotion', '超大.csv', Buffer.alloc(8193, 0x61))
  assert.equal(response.status, 413)
  assert.equal((await response.json()).error.code, 'FILE_TOO_LARGE')
  const names = await readdir(join(directory, 'promotion'))
  assert.equal(names.filter((name) => extname(name) === '.csv').length, 1)
})

test('validates all product image fields before writing or archiving a file', async () => {
  const before = await readdir(join(directory, 'product-images'))
  const writes = imports.length
  const response = await upload('product-images', '缺列.csv', Buffer.from('宝贝ID,宝贝分类\n123,毛衣'))
  assert.equal(response.status, 400)
  assert.match((await response.json()).error.message, /缺少字段.*淘宝类目.*主图位置1/)
  assert.deepEqual(await readdir(join(directory, 'product-images')), before)
  assert.equal(imports.length, writes)
})

test('removes the new archive if the database import fails', async () => {
  const before = await readdir(join(directory, 'product-images'))
  failImport = true
  try {
    assert.equal((await upload('product-images', '失败.csv', csv)).status, 500)
    assert.deepEqual(await readdir(join(directory, 'product-images')), before)
  } finally { failImport = false }
})

test('promotion upload rejects missing columns before saving and cleans up after a failed import', async () => {
  const before = await readdir(join(directory, 'promotion'))
  const writes = imports.length
  const response = await upload('promotion', '缺列.csv', Buffer.from('日期,主体ID\n2026-11-25,123'))
  assert.equal(response.status, 400)
  assert.match((await response.json()).error.message, /缺少字段.*场景名字/)
  assert.equal(imports.length, writes)
  assert.deepEqual(await readdir(join(directory, 'promotion')), before)
  failImport = true
  try {
    assert.equal((await upload('promotion', '失败.csv', promotionCsv)).status, 500)
    assert.deepEqual(await readdir(join(directory, 'promotion')), before)
  } finally { failImport = false }
})

test('streams batch progress and a final result while preserving ordinary JSON uploads', async () => {
  const originalBatchRows = config.uploadImportBatchRows
  config.uploadImportBatchRows = 2
  const rows = Array.from({ length: 5 }, (_, i) => promotionRow.map((value, c) => c === 3 ? String(1099699999999 + i) : value))
  const content = Buffer.from(XLSX.utils.sheet_to_csv(XLSX.utils.aoa_to_sheet([promotionHeaders, ...rows])))
  const start = imports.length
  try {
    const response = await upload('promotion', '分批.csv', content, { Accept: 'application/x-ndjson' })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /application\/x-ndjson/)
    const events = (await response.text()).trim().split('\n').map((line) => JSON.parse(line))
    const progress = events.filter((event) => event.type === 'progress').map((event) => event.progress)
    assert.deepEqual(progress.map((item) => [item.batch, item.processedRows]), [[1, 0], [1, 2], [2, 2], [2, 4], [3, 4], [3, 5]])
    assert.ok(progress.every((item) => item.totalBatches === 3 && item.totalRows === 5))
    assert.equal(events.at(-1).type, 'complete')
    assert.deepEqual(events.at(-1).result.imported, { table: '推广表', rows: 5, skippedRows: 0, batches: 3 })
    assert.deepEqual(imports.slice(start).map((item) => item.values[0].length), [2, 2, 1])
  } finally { config.uploadImportBatchRows = originalBatchRows }
})

test('streams an error after a later batch fails, rolls back once and removes the file', async () => {
  const originalBatchRows = config.uploadImportBatchRows
  config.uploadImportBatchRows = 2
  const rows = Array.from({ length: 5 }, (_, i) => promotionRow.map((value, c) => c === 3 ? String(1100000000000 + i) : value))
  const content = Buffer.from(XLSX.utils.sheet_to_csv(XLSX.utils.aoa_to_sheet([promotionHeaders, ...rows])))
  const beforeFiles = await readdir(join(directory, 'promotion'))
  const beforeCommits = commits
  const beforeRollbacks = rollbacks
  failAtWrite = imports.length + 1
  try {
    const response = await upload('promotion', '后续失败.csv', content, { Accept: 'application/x-ndjson' })
    const events = (await response.text()).trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(events.at(-1).type, 'error')
    assert.equal(events.at(-1).error.status, 500)
    assert.ok(!events.some((event) => event.type === 'complete'))
    assert.ok(events.some((event) => event.type === 'progress' && event.progress.batch === 2))
    assert.equal(commits, beforeCommits)
    assert.equal(rollbacks, beforeRollbacks + 1)
    assert.deepEqual(await readdir(join(directory, 'promotion')), beforeFiles)
  } finally { config.uploadImportBatchRows = originalBatchRows; failAtWrite = null }
})
