import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import * as XLSX from 'xlsx'
import { database } from '../dist/db.js'
import { importPromotion, parsePromotionFile, promotionColumns, promotionHeaders } from '../dist/promotion-import.js'

const row = ['2026-11-25', '人群推广', '冬季毛衣计划', '1099699999999', '￥1,234.565', '0.12556', '10.12345', '4.4512345', '12.5%', '12', '3', '1.25%', '240', '2.5%', '6', '2', '5500.555', '40%', '4', '5', '12000', '2200.555']
const expected = ['2026-11-25', '人群推广', '冬季毛衣计划', '1099699999999', '1234.57', '0.1256', '10.1235', '4.451235', '0.12500000', '12', '3', '0.01250000', '240', '0.02500000', '6', '2', '5500.56', '0.40000000', '4', '5', '12000', '2200.56']
const percentages = [8, 11, 13, 17]

function workbook(data, type = 'xlsx', edit) {
  const book = XLSX.utils.book_new()
  const sheet = XLSX.utils.aoa_to_sheet(data)
  XLSX.utils.book_append_sheet(book, sheet, '推广数据')
  edit?.(sheet, book)
  return XLSX.write(book, { bookType: type, type: 'buffer' })
}

function parseRow(values, type = 'xlsx', edit) {
  return parsePromotionFile(workbook([promotionHeaders, values], type, edit), type === 'biff8' ? '推广.xls' : `推广.${type}`).rows[0]
}

after(async () => { await database.end() })

test('maps all 22 columns in CSV, XLSX and binary XLS, changing only the confirmed ID header', () => {
  assert.equal(promotionHeaders.length, 22)
  assert.deepEqual(promotionColumns, promotionHeaders.map((field) => field === '主体ID' ? '商品ID' : field))
  for (const type of ['csv', 'xlsx', 'biff8']) assert.deepEqual(parseRow(row, type), expected, type)
})

test('converts all four percentage fields and keeps ROI as an ordinary ratio', () => {
  const values = [...row]
  for (const i of percentages) values[i] = '12.5%'
  const parsed = parseRow(values)
  for (const i of percentages) assert.equal(parsed[i], '0.12500000')
  assert.equal(parsed[7], '4.451235')
  for (const i of percentages) values[i] = 12.5
  for (const i of percentages) assert.equal(parseRow(values)[i], '0.12500000')
  values[8] = '0.125'
  assert.equal(parseRow(values)[8], '0.00125000')
  values[8] = '12.5％'
  assert.equal(parseRow(values)[8], '0.12500000')
})

test('uses Excel percentage cell values directly without dividing twice', () => {
  for (const type of ['xlsx', 'biff8']) {
    const values = [...row]
    for (const i of percentages) values[i] = Number(expected[i])
    const parsed = parseRow(values, type, (sheet) => {
      for (const c of percentages) sheet[XLSX.utils.encode_cell({ r: 1, c })].z = '0.00%'
    })
    assert.deepEqual(parsed, expected)
  }
  const literal = [...row]; literal[8] = 12.5
  assert.equal(parseRow(literal, 'xlsx', (sheet) => { sheet.I2.z = '0.0"%"' })[8], '0.12500000')
  assert.equal(parseRow(literal, 'xlsx', (sheet) => { sheet.I2.z = '0.0\\%' })[8], '0.12500000')
})

test('supports calendar strings, Excel date cells and 1904 workbook dates', () => {
  for (const date of ['2026/11/25', '2026.11.25', '2026年11月25日', '20261125', '2026-11-25 00:00:00']) {
    assert.equal(parseRow([date, ...row.slice(1)])[0], '2026-11-25')
  }
  assert.equal(parseRow([new Date(2026, 10, 25), ...row.slice(1)])[0], '2026-11-25')
  const serial = (Date.UTC(2026, 10, 25) - Date.UTC(1904, 0, 1)) / 86400000
  assert.equal(parseRow([serial, ...row.slice(1)], 'xlsx', (sheet, book) => {
    sheet.A2.z = 'yyyy-mm-dd'
    book.Workbook = { WBProps: { date1904: true } }
  })[0], '2026-11-25')
})

test('matches reordered headers and ignores unrelated sheets and extra fields', () => {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['使用说明']]), '说明')
  const order = Array.from({ length: promotionHeaders.length }, (_, i) => promotionHeaders.length - i - 1)
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['推广报告'], [], ['额外字段', ...order.map((i) => ` ${promotionHeaders[i]} `)], ['忽略', ...order.map((i) => row[i])],
  ]), '推广数据')
  assert.deepEqual(parsePromotionFile(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), '推广.xlsx').rows[0], expected)
})

test('preserves zero, null placeholders and unsigned BIGINT counts without precision loss', () => {
  const values = row.map((value, i) => i < 4 ? value : '0')
  const parsed = parseRow(values)
  assert.equal(parsed[4], '0.00'); assert.equal(parsed[8], '0.00000000'); assert.equal(parsed[9], '0')
  for (const missing of ['', '-', '--', '—']) {
    assert.ok(parseRow(row.map((value, i) => i < 4 ? value : missing)).slice(4).every((value) => value === null))
  }
  values[9] = '18446744073709551615'
  assert.equal(parseRow(values)[9], '18446744073709551615')
  values[4] = '-1.235'; values[9] = '1,234'; values[8] = '1e-5%'
  const signed = parseRow(values)
  assert.equal(signed[4], '-1.24'); assert.equal(signed[9], '1234'); assert.equal(signed[8], '0.00000010')
})

test('rejects invalid values and preserves row order for last-upload-wins business keys', () => {
  assert.throws(() => parsePromotionFile(workbook([promotionHeaders.slice(0, -1), row.slice(0, -1)]), '推广.xlsx'), /缺少字段：直接成交金额/)
  const duplicate = parsePromotionFile(workbook([promotionHeaders, row, row]), '推广.xlsx')
  assert.equal(duplicate.rows.length, 2)
  assert.equal(duplicate.duplicates.length, 0)
  assert.equal(duplicate.duplicateRows, undefined)
  const differentMetrics = [...row]; differentMetrics[4] = '200'
  assert.equal(parsePromotionFile(workbook([promotionHeaders, row, differentMetrics, row]), '推广.xlsx').rows.length, 3)
  const changed = [...row]; changed[16] = '8888'
  assert.deepEqual(parsePromotionFile(workbook([promotionHeaders, row, changed, row]), '推广.xlsx').rows.map(r => r[16]), ['5500.56', '8888.00', '5500.56'])
  for (const [column, value, pattern] of [
    [0, '2026-02-30', /日期/], [0, 46351, /日期/], [1, '', /场景名字/], [2, '', /计划名字/],
    [3, '', /主体ID/], [3, '1.0997e12', /主体ID/], [3, 9007199254740992, /主体ID/],
    [4, '1,2,3', /千分位/], [4, '9999999999999999.999', /数值范围/],
    [8, '百分之十二', /有效数值/], [9, '1.25', /非负整数/], [9, '-1', /非负整数/],
    [9, '18446744073709551616', /整数/], [9, 9007199254740992, /完整整数/],
  ]) {
    const values = [...row]; values[column] = value
    assert.throws(() => parseRow(values), pattern, `${promotionHeaders[column]}=${value}`)
  }
  const differentPlan = [...row]; differentPlan[2] = '另一个计划'
  assert.equal(parsePromotionFile(workbook([promotionHeaders, row, differentPlan]), '推广.xlsx').rows.length, 2)
})

test('writes only the promotion table in one transaction and rolls back a failed batch', async () => {
  const original = database.getConnection
  const events = []
  let fail = false
  database.getConnection = async () => ({
    beginTransaction: async () => events.push('begin'),
    query: async (sql, values) => {
      if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }], []]
      if (sql.startsWith('UPDATE `库存下单批次`')) return [{ affectedRows: 1 }, []]
      if (sql.startsWith('SELECT')) return [[], []]
      assert.ok(sql.startsWith('INSERT INTO `推广数据`'))
      assert.ok(sql.includes('`商品ID`')); assert.ok(!sql.includes('`主体ID`'))
      for (const field of promotionColumns) assert.ok(sql.includes('`' + field + '`'))
      assert.match(sql, /ON DUPLICATE KEY UPDATE `平均点击花费`=VALUES\(`平均点击花费`\)/)
      events.push(values[0].length)
      if (fail && events.filter((item) => typeof item === 'number').length === 2) throw new Error('batch failed')
      return [{ affectedRows: values[0].length }, []]
    },
    commit: async () => events.push('commit'), rollback: async () => events.push('rollback'), release: () => events.push('release'),
  })
  const parsed = { rows: Array.from({ length: 251 }, (_, i) => expected.map((value, c) => c === 3 ? String(1099699999999 + i) : value)), skippedRows: 0 }
  try {
    assert.deepEqual(await importPromotion(parsed), { table: '推广数据', rows: 251, readRows: 251, uploadedRows: 251, updatedRows: 0, duplicateRows: 0, skippedRows: 0, batches: 1 })
    assert.deepEqual(events, ['begin', 250, 1, 'commit', 'release'])
    events.length = 0; fail = true
    await assert.rejects(importPromotion(parsed), /batch failed/)
    assert.deepEqual(events, ['begin', 250, 1, 'rollback', 'release'])
  } finally { database.getConnection = original }
})
