import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import * as XLSX from 'xlsx'
import { database } from '../dist/db.js'
import { inventoryColumns, parseInventoryFile } from '../dist/inventory-import.js'

after(() => database.end())
function book(sheets, type = 'xlsx') {
  const workbook = XLSX.utils.book_new()
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name)
  return XLSX.write(workbook, { type: 'buffer', bookType: type })
}
const headers = ['商品编码', '款式编码', '实际库存数', '销退在途数', '7天销量', '15天销量', '库存更新时间']
const values = ['0000123', 'STYLE-1', -2, 1.25, 0, 6, '2026-12-03 10:04:38.123']

test('inventory CSV, binary XLS and XLSX use exact column names and preserve SKU, signed stock, zero, decimals and dates', () => {
  assert.equal(new Set(inventoryColumns).size, 44)
  for (const type of ['csv', 'biff8', 'xlsx']) {
    const parsed = parseInventoryFile(book({ 库存: [headers, values] }, type), type === 'biff8' ? '库存.xls' : '库存.' + type)
    const row = Object.fromEntries(parsed.rows[0].columns.map((field, i) => [field, parsed.rows[0].values[i]]))
    assert.deepEqual(row, { 商品编码: '0000123', 款式编码: 'STYLE-1', 实际库存数: '-2', '7天销量': '0', '15天销量': '6', 销退在途数: '1.2500', 库存更新时间: '2026-12-03 10:04:38.123' })
    assert.ok(!parsed.rows[0].columns.includes('颜色'))
    assert.equal(parsed.readRows, 1)
  }
})
test('different sheet column sets retain presence information; removed warehouses and unrelated columns are ignored', () => {
  const bytes = book({ 说明: [['说明']], 库存: [['导出库存'], ['无关', '实际库存数', '商品编码', '返修待质检'], ['无关', 3, 'SKU1', 99]], 销量: [['15天销量', '商品编码'], [5, 'SKU2']] })
  const parsed = parseInventoryFile(bytes, '库存.xlsx')
  assert.deepEqual(parsed.rows.map(r => r.columns), [['商品编码', '实际库存数'], ['商品编码', '15天销量']])
  assert.deepEqual(parsed.rows.map(r => r.values), [['SKU1', '3'], ['SKU2', '5']])
})
test('identical SKU rows are deduplicated while conflicting snapshots fail before import', () => {
  const parsed = parseInventoryFile(book({ 库存: [headers, values, values] }), '库存.xlsx')
  assert.equal(parsed.rows.length, 1); assert.equal(parsed.duplicateRows, 1)
  assert.throws(() => parseInventoryFile(book({ 库存: [headers, values, values.map((v, i) => i === 2 ? 9 : v)] }), '库存.xlsx'), /不同记录/)
})
test('stock precision and identifiers are validated instead of truncating unsafe or malformed values', () => {
  for (const [header, value] of [['实际库存数', 1.5], ['实际库存数', '9223372036854775808'], ['实际库存数', '-9223372036854775809'],
    ['实际库存数', '1,23'], ['商品编码', 9007199254740992], ['商品编码', ''], ['库存更新时间', '2026-02-30 10:00:00'], ['销退在途数', '100000000000000']]) {
    const fields = header === '商品编码' ? ['商品编码', '实际库存数'] : ['商品编码', header]
    const row = header === '商品编码' ? [value, 1] : ['SKU1', value]
    assert.throws(() => parseInventoryFile(book({ 库存: [fields, row] }), '库存.xlsx'), undefined, header + ':' + value)
  }
  assert.throws(() => parseInventoryFile(book({ 库存: [['商品编码'], ['SKU1']] }), '库存.xlsx'), /可识别字段/)
})
test('explicit empty metrics stay null and integer text retains full signed BIGINT range', () => {
  const parsed = parseInventoryFile(book({ 库存: [['商品编码', '实际库存数', '7天销量', '15天销量'], ['SKU1', '-9223372036854775808', '', '9223372036854775807']] }), '库存.xlsx')
  assert.deepEqual(parsed.rows[0].values, ['SKU1', '-9223372036854775808', null, '9223372036854775807'])
})
test('Excel zero-padded identifiers, serial timestamps and full-width header punctuation are supported', () => {
  const workbook = XLSX.utils.book_new(), sheet = XLSX.utils.aoa_to_sheet([['商品编码', '库存更新时间', '安全库存天数下限（交货周期）'], [123, 46359.5, 15]])
  sheet.A2.z = '000000'; sheet.B2.z = 'yyyy-mm-dd hh:mm:ss'
  XLSX.utils.book_append_sheet(workbook, sheet, '库存')
  const row = parseInventoryFile(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), '库存.xlsx').rows[0]
  const mapped = Object.fromEntries(row.columns.map((name, i) => [name, row.values[i]]))
  assert.equal(mapped.商品编码, '000123')
  assert.match(mapped.库存更新时间, /^2026-12-03 12:00:00\.000$/)
  assert.equal(mapped['安全库存天数下限(交货周期)'], '15.0000')
})
