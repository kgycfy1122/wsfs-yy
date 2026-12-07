import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import * as XLSX from 'xlsx'
import { database } from '../dist/db.js'
import { importOperations, operationsColumns, operationsHeaders, parseOperationsFile } from '../dist/operations-import.js'

const source = ['2026-11-25', '1099699999999', '冬季毛衣', 'K6090540', '在售', 120, 500, 8, 20, 15, 6, 10, 1200.555, '2.5%', 5, 8, 1000, '4.125%', 3, 2, 400.45, 8.12678, 20.555, 5000, 1400.11, 12]
const expected = ['2026-11-25', '1099699999999', '冬季毛衣', 'K6090540', '在售', '120', '500', '8', '20', '15', '6', '10', '1200.56', '0.02500000', '5', '8', '1000.00', '0.04125000', '3', '2', '400.45', '8.1268', '20.56', '5000.00', '1400.11', '12']

function workbook(data, type = 'xlsx', edit) {
  const book = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet(data)
  XLSX.utils.book_append_sheet(book, sheet, '运营数据')
  edit?.(sheet, book)
  return XLSX.write(book, { bookType: type, type: 'buffer' })
}
const parseRow = (row = source, type = 'xlsx', edit) => parseOperationsFile(workbook([operationsHeaders, row], type, edit), `运营.${type}`).rows[0]

after(async () => { await database.end() })

test('maps all 26 operations headers directly to same-name columns for CSV, XLSX and XLS', () => {
  assert.equal(operationsHeaders.length, 26)
  assert.deepEqual(operationsColumns, operationsHeaders)
  for (const type of ['csv', 'xlsx', 'biff8']) assert.deepEqual(parseRow(source, type), expected, type)
})

test('converts percentage cells, dates, amounts and integer metrics without losing precision', () => {
  const values = [...source]
  values[13] = 12.5
  values[17] = 0.04125
  assert.equal(parseRow(values)[13], '0.12500000')
  assert.equal(parseRow(values, 'xlsx', sheet => { sheet.R2.z = '0.00%' })[17], '0.04125000')
  values[5] = '18446744073709551615'
  assert.equal(parseRow(values)[5], '18446744073709551615')
  for (const date of ['2026/11/25', '20261125', '2026年11月25日']) {
    values[0] = date
    assert.equal(parseRow(values)[0], '2026-11-25')
  }
})

test('skips only fully identical source rows and rejects invalid data before writing', () => {
  const identical = workbook([operationsHeaders, source, source])
  const parsed = parseOperationsFile(identical, '运营.xlsx')
  assert.equal(parsed.rows.length, 1)
  assert.equal(parsed.duplicateRows, 1)
  const changed = [...source]; changed[12] = 2000
  assert.equal(parseOperationsFile(workbook([operationsHeaders, source, changed]), '运营.xlsx').rows.length, 2)
  for (const [column, value, pattern] of [
    [0, '2026-02-30', /日期/], [1, '', /商品ID/], [5, '-1', /非负整数/],
    [5, '1.5', /非负整数/], [12, 'abc', /有效数值/], [13, '百分之十', /有效数值/],
  ]) {
    const row = [...source]; row[column] = value
    assert.throws(() => parseOperationsFile(workbook([operationsHeaders, row]), '运营.xlsx'), pattern)
  }
})

test('blank and dash article numbers import in CSV, XLS and XLSX', () => {
  for (const type of ['csv', 'xlsx', 'biff8']) {
    const articles = [null, '', '   ', '\t\r\n', '\u3000', '\u00a0', '\ufeff', '-', ' - ', '\u3000-\t']
    const emptyRows = articles.map((article, index) => {
      const row = [...source]
      row[1] = String(1099600000000 + index); row[3] = article
      return row
    })
    const zeroArticle = [...source]; zeroArticle[1] = '1099699999998'; zeroArticle[3] = 0
    const paddedArticle = [...source]; paddedArticle[1] = '1099699999997'; paddedArticle[3] = ' K-6090541 '
    const parsed = parseOperationsFile(workbook([operationsHeaders, ...emptyRows, source, zeroArticle, paddedArticle], type), `运营.${type}`)
    assert.equal(parsed.skippedRows, 0, type)
    assert.equal(parsed.rows.length, emptyRows.length + 3, type)
    assert.deepEqual(parsed.rows.map(row => row[3]), [...articles.map(article => String(article ?? '').trim() || null), 'K6090540', '0', 'K-6090541'], type)
  }
})

test('blank article numbers still validate IDs, dates and metrics rather than bypassing invalid data', () => {
  for (const article of [null, '', '   ', '-', ' - ']) {
    for (const [column, value, pattern] of [[0, 'not-a-date', /日期/], [1, '', /商品ID/], [5, 'invalid-count', /有效数值/]]) {
      const row = [...source]; row[3] = article; row[column] = value
      assert.throws(() => parseOperationsFile(workbook([operationsHeaders, row]), '运营.xlsx'), pattern)
    }
  }
  const row = [...source]; row[3] = ''
  const parsed = parseOperationsFile(workbook([operationsHeaders, row, Array(26).fill(null), source]), '运营.xlsx')
  assert.equal(parsed.rows.length, 2); assert.equal(parsed.skippedRows, 1, 'fully blank rows still skip')
})

test('writes new operations transactionally without rereading newly inserted keys', async () => {
  const original = database.getConnection
  const events = []
  database.getConnection = async () => ({
    beginTransaction: async () => events.push('begin'),
    query: async (sql, params) => {
      if (sql.startsWith('UPDATE `库存下单批次`')) return [{ affectedRows: 1 }, []]
      if (sql.includes('GET_LOCK(')) return [[{ acquired: 1 }], []]
      if (sql.includes('RELEASE_LOCK(')) return [[{ released: 1 }], []]
      if (sql.startsWith('SELECT * FROM (SELECT DISTINCT j.id')) return [[], []]
      if (sql.startsWith('SELECT CAST(MAX(`统计日期`)')) return [[{ as_of: '2026-11-26' }], []]
      if (sql.startsWith('SELECT `商品ID` AS id FROM `诊断数据`')) return [[{ id: '1099699999999' }], []]
      if (sql.startsWith('SELECT')) { assert.match(sql, /`参谋数据`/); events.push(['snapshot', params[0]]); return [[], []] }
      if (sql.startsWith('UPDATE `诊断数据` SET `诊断任务队列`')) { assert.match(sql, /WHERE `商品ID` = \?/); events.push('queue'); return [{ affectedRows: 1 }, []] }
      assert.ok(sql.startsWith('INSERT INTO `参谋数据`'))
      assert.match(sql, /ON DUPLICATE KEY UPDATE/)
      for (const field of operationsColumns) assert.ok(sql.includes('`' + field + '`'))
      events.push(['write', params[0].length])
      return [{ affectedRows: params[0].length }, []]
    },
    commit: async () => events.push('commit'), rollback: async () => events.push('rollback'), release: () => events.push('release'),
  })
  const control = { id: 'test-upload', shouldStop: async () => false, finish: async () => events.push('finish') }
  try {
    assert.deepEqual(await importOperations({ rows: [expected], skippedRows: 0 }, undefined, control), { table: '参谋数据', rows: 1, readRows: 1, uploadedRows: 1, updatedRows: 0, duplicateRows: 0, skippedRows: 0, batches: 1 })
    assert.deepEqual(events.map(event => Array.isArray(event) ? event[0] : event), ['begin', 'snapshot', 'write', 'finish', 'queue', 'commit', 'release'])
  } finally { database.getConnection = original }
})
