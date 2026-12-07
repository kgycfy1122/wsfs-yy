import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import express from 'express'
import * as XLSX from 'xlsx'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { parsePromotionFile, promotionColumns, promotionHeaders } from '../dist/promotion-import.js'
import { productImageHeaders } from '../dist/product-image-import.js'
import { createUploadReview } from '../dist/upload-reviews.js'
import { saveUploadedFile } from '../dist/uploads.js'

const directory = await mkdtemp(join(tmpdir(), 'operations-review-test-'))
config.uploadDirectory = directory
config.uploadImportBatchRows = 2
const writes = []
let commits = 0, rollbacks = 0, fail = false, gate, unblock, onQueryStarted
database.execute = async (sql, [id]) => sql.includes('上传导入记录') ? [[], []] : [[{ role: id === 'member' ? 'operator' : 'admin', is_active: 1 }], []]
database.getConnection = async () => ({
  beginTransaction: async () => {},
  query: async (sql, [rows] = []) => {
    if (sql.includes('GET_LOCK(')) return [[{ acquired: 1 }], []]
    if (sql.includes('RELEASE_LOCK(')) return [[{ released: 1 }], []]
      if (sql.startsWith('UPDATE `库存下单批次`')) return [{ affectedRows: 1 }, []]
    if (gate) { onQueryStarted?.(); await gate }
    if (fail) throw new Error('Simulated failure')
    if (sql.startsWith('SELECT')) return [[], []]
    writes.push({ sql, rows })
    return [{ affectedRows: rows.length }, []]
  },
  commit: async () => { commits++ }, rollback: async () => { rollbacks++ }, release: () => {},
})
const { default: router } = await import('../dist/routes/uploads.js')
const app = express()
app.use((request, _response, next) => { request.session = { userId: request.get('X-Test-User') }; next() })
app.use('/uploads', router)
app.use((_error, _request, response, _next) => response.status(500).json({ error: { message: '测试导入失败。' } }))
const server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)) })
const base = `http://127.0.0.1:${server.address().port}/uploads`
const origin = config.allowedOrigins[0]
const source = ['2026-11-25', '人群推广', '冬季计划', '1099699999999', 100, 0.2, 2, 4.45, '12.5%', 50, 10, '1%', 500, '2%', 10, 2, 445, '40%', 4, 10, 50000, 100]
const csv = (headers, rows) => Buffer.from(XLSX.utils.sheet_to_csv(XLSX.utils.aoa_to_sheet([headers, ...rows])))
const promotion = (id = source[3], amount = 100) => source.map((value, c) => c === 3 ? id : c === 4 ? amount : value)
const image = (id, value = 199) => [id, '品类'+value, '冬季', '2026-11-20']
async function legacyPromotion(rows) {
  const file = await saveUploadedFile('promotion', '旧规则记录.csv', csv(promotionHeaders, rows), 'admin')
  const groups = new Map()
  rows.forEach((raw, index) => {
    const row = parsePromotionFile(csv(promotionHeaders, [raw]), '推广.csv').rows[0]
    const key = [row[3], row[0], row[1], row[2]]
    const token = JSON.stringify(key)
    if (!groups.has(token)) groups.set(token, { id: `r${index}`, key, candidates: [] })
    groups.get(token).candidates.push({ id: `r${index}`, location: `工作表“旧数据”第 ${index + 2} 行`, row, values: row })
  })
  await createUploadReview(file, 'admin', promotionColumns, [...groups.values()])
  return file
}
async function reconcile(file, user = 'admin', extraHeaders = {}) {
  return fetch(`${base}/promotion/${file.id}/review`, { method: 'POST', headers: { 'X-Test-User': user, Origin: origin, 'Content-Type': 'application/json', ...extraHeaders }, body: JSON.stringify({ mode: 'all-fields' }) })
}
async function upload(kind, headers, rows, stream = false) {
  const response = await fetch(`${base}/${kind}`, { method: 'POST', headers: { 'X-Test-User': 'admin', Origin: origin, 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent('重复核对.csv'), ...(stream ? { Accept: 'application/x-ndjson' } : {}) }, body: csv(headers, rows) })
  assert.ok(response.ok)
  if (!response.headers.get('content-type').includes('ndjson')) return response.json()
  return (await response.text()).trim().split('\n').map(JSON.parse).at(-1).result
}
async function review(file, query = '', user = 'admin') {
  return fetch(`${base}/${file.kind}/${file.id}/review${query}`, { headers: { 'X-Test-User': user } })
}
async function confirm(file, selections, user = 'admin', extraHeaders = {}) {
  return fetch(`${base}/${file.kind}/${file.id}/review`, { method: 'POST', headers: { 'X-Test-User': user, Origin: origin, 'Content-Type': 'application/json', ...extraHeaders }, body: JSON.stringify({ selections }) })
}
after(async () => {
  unblock?.()
  await new Promise((resolve) => server.close(resolve))
  await database.end()
  assert.ok(directory.startsWith(join(tmpdir(), 'operations-review-test-')))
  await rm(directory, { recursive: true, force: true })
})

test('promotion HTTP uploads preserve every input row in order without manual confirmation', async () => {
  const before = writes.length
  const result = await upload('promotion', promotionHeaders, [promotion(), promotion('1099699999998'), promotion(source[3], 200), promotion(source[3], 300), promotion()], true)
  assert.equal(result.imported.rows, 5)
  assert.equal(result.imported.readRows, 5)
  assert.equal(result.review, undefined)
  assert.deepEqual(writes.slice(before).flatMap((write) => write.rows.map((row) => [row[3], row[4]])), [[source[3], '100.00'], ['1099699999998', '100.00'], [source[3], '200.00'], [source[3], '300.00'], [source[3], '100.00']])
})

test('an entirely identical file imports its first row without manual confirmation', async () => {
  const before = writes.length
  const result = await upload('promotion', promotionHeaders, [promotion(), promotion(), promotion()])
  assert.equal(result.imported.rows, 3)
  assert.equal(result.imported.readRows, 3)
  assert.equal(result.review, undefined)
  assert.equal(writes.length, before + 2)
  assert.equal(writes.at(-1).rows[0][4], '100.00')
})

test('product image duplicates retain both candidate values and import the selected row only', async () => {
  const baseRow = image('2222222222222')
  const other = [...baseRow]; other[1] = '正确品类'
  const result = await upload('product-images', productImageHeaders, [baseRow, other])
  assert.equal(result.imported.rows, 0)
  const data = await (await review(result.file)).json()
  assert.deepEqual(data.group.differentColumns, [1])
  await confirm(result.file, [{ groupId: data.group.id, rowId: data.group.candidates[1].id }])
  assert.ok(writes.at(-1).sql.includes('SPU明细'))
  assert.equal(writes.at(-1).rows[0][1], '正确品类')
})

test('review data is owned by the uploading admin, validates all choices and keeps unresolved groups', async () => {
  const result = await upload('product-images', productImageHeaders, [image('3333333333333'), image('3333333333333', 2), image('4444444444444'), image('4444444444444', 4)])
  const data = await (await review(result.file)).json()
  const selection = { groupId: data.group.id, rowId: data.group.candidates[0].id }
  const before = writes.length
  for (const selections of [[], [selection, selection], [{ groupId: 'missing', rowId: selection.rowId }], [{ ...selection, rowId: 'r2' }], Array(101).fill(selection)]) {
    assert.equal((await confirm(result.file, selections)).status, 400)
  }
  assert.equal((await review(result.file, '', 'other-admin')).status, 400)
  assert.equal((await review(result.file, '', 'member')).status, 403)
  assert.equal((await review(result.file, '', '')).status, 401)
  assert.equal((await confirm(result.file, [selection], 'other-admin')).status, 400)
  assert.equal((await confirm(result.file, [selection], 'admin', { Origin: 'https://untrusted.example' })).status, 403)
  assert.equal(writes.length, before)
  const configResponse = await (await fetch(base, { headers: { 'X-Test-User': 'admin' } })).json()
  assert.ok(configResponse.reviews.some((item) => item.id === result.file.id && item.groups === 2))
  const confirmed = await (await confirm(result.file, [selection])).json()
  assert.equal(confirmed.review.groups, 1)
  const remaining = await (await review(result.file)).json()
  assert.equal(remaining.group.key[0], '4444444444444')
  const other = await (await fetch(base, { headers: { 'X-Test-User': 'other-admin' } })).json()
  assert.equal(other.reviews, undefined)
})

test('paginates a large duplicate group without truncating candidates', async () => {
  const result = await upload('product-images', productImageHeaders, Array.from({ length: 23 }, (_, i) => image('5555555555555', i)))
  const first = await (await review(result.file)).json()
  const last = await (await review(result.file, '?page=2')).json()
  assert.equal(first.group.candidates.length, 20)
  assert.equal(last.group.candidates.length, 3)
  assert.equal(last.group.totalRows, 23)
  assert.equal(last.group.candidates.at(-1).values[1], '品类22')
  assert.equal((await review(result.file, '?group=-1')).status, 400)
})

test('rejects concurrent confirmation for the same file and leaves the chosen row unchanged', async () => {
  const result = await upload('product-images', productImageHeaders, [image('6666666666666'), image('6666666666666', 2)])
  const data = await (await review(result.file)).json()
  const selections = [{ groupId: data.group.id, rowId: data.group.candidates[0].id }]
  gate = new Promise((resolve) => { unblock = resolve })
  const started = new Promise((resolve) => { onQueryStarted = resolve })
  const first = confirm(result.file, selections)
  try {
    await started
    assert.equal((await confirm(result.file, selections)).status, 400)
  } finally { unblock(); gate = undefined; onQueryStarted = undefined }
  assert.equal((await first).status, 200)
})

test('finds duplicates across worksheets and batch boundaries, still validating every row', () => {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([promotionHeaders, promotion(), promotion('7777777777777')]), '第一页')
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([promotionHeaders, promotion(source[3], 200), promotion()]), '第二页')
  const parsed = parsePromotionFile(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), '跨表.xlsx')
  assert.equal(parsed.rows.length, 4)
  assert.equal(parsed.duplicates.length, 0)
  assert.equal(parsed.duplicateRows, undefined)
  const invalid = promotion(source[3], '错误金额')
  assert.throws(() => parsePromotionFile(csv(promotionHeaders, [promotion(), invalid]), '错误.csv'), /有效数值/)
})

test('cleans the review archive too if the initial unique-row import fails', async () => {
  const before = await readdir(join(directory, 'product-images'))
  fail = true
  try {
    const response = await fetch(`${base}/product-images`, {
      method: 'POST', headers: { 'X-Test-User': 'admin', Origin: origin, 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent('初次失败.csv') },
      body: csv(productImageHeaders, [image('8888888888888'), image('8888888888888', 2), image('9999999999999')]),
    })
    assert.equal(response.status, 500)
    assert.deepEqual(await readdir(join(directory, 'product-images')), before)
  } finally { fail = false }
})

test('reconciles old promotion reviews using all fields and keeps every different metric row', async () => {
  const file = await legacyPromotion([promotion(), promotion(source[3], 200), promotion()])
  const before = writes.length
  assert.equal((await reconcile(file, 'other-admin')).status, 400)
  assert.equal((await reconcile(file, 'member')).status, 403)
  assert.equal((await reconcile(file, 'admin', { Origin: 'https://untrusted.example' })).status, 403)
  assert.equal(writes.length, before)
  const response = await reconcile(file)
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.equal(result.imported.rows, 3)
  assert.equal(result.imported.readRows, 3)
  assert.equal(result.review.groups, 0)
  assert.deepEqual(writes.slice(before).flatMap(w => w.rows.map(r => r[4])), ['100.00', '200.00', '100.00'])
  assert.equal((await (await reconcile(file)).json()).imported.rows, 0)
  assert.equal((await confirm(file, [{ groupId: 'r0', rowId: 'r0' }])).status, 400)
})

test('failed legacy promotion reconciliation retains the archive for retry', async () => {
  const file = await legacyPromotion([promotion('1111111111111'), promotion('1111111111111', 222)])
  const beforeCommits = commits, beforeRollbacks = rollbacks
  fail = true
  try { assert.equal((await reconcile(file)).status, 500) } finally { fail = false }
  assert.equal(commits, beforeCommits)
  assert.equal(rollbacks, beforeRollbacks + 1)
  assert.equal((await (await review(file)).json()).groups, 1)
  assert.equal((await reconcile(file)).status, 200)
})

test('a change in any one of the 22 promotion fields prevents full-row deduplication', () => {
  const variants = promotionHeaders.map((_header, column) => {
    const row = [...source]
    row[column] = column === 0 ? '2026-11-24' : column === 1 || column === 2 ? '不同名称' : column === 3 ? '1099699999998'
      : String(row[column]).endsWith('%') ? '99%' : Number(row[column]) + 1
    return row
  })
  const parsed = parsePromotionFile(csv(promotionHeaders, [source, ...variants, source]), '完整字段.csv')
  assert.equal(parsed.rows.length, 24)
  assert.equal(parsed.duplicateRows, undefined)
  assert.deepEqual(parsed.duplicates, [])
})
