import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import * as XLSX from 'xlsx'
import { database } from '../dist/db.js'
import { jushuitanSalesColumns as headers, parseJushuitanSalesFile } from '../dist/jushuitan-sales-import.js'

after(() => database.end())
export const base = { 渠道: '淘宝', 类型: '销售', 日期: '2026-12-04', 商品编码: '000123', 款式编码: '00A', 国标码: '00000691',
  供应商: '供货商甲', 颜色规格: '红色/M', 商品名称: '冬季\n衬衫', 商品简称: '衬衫', 产品分类: '衬衫', 虚拟分类: '自研款', 品牌: 'KAOKA',
  基本售价: '199.90', 市场吊牌价: 299, 渠道编码: '0002', 实发单数: 1, 销售单数: 2, 退货单数: 0,
  销售数量: 3, 实发数量: 2, 实发金额: '399.80', 销售金额: '599.70', 退货数量: 1, 实退数量: 0,
  退货金额: '199.90', 实退金额: '', 净销量: -1, 净销售额: '-19.99', 已付金额: 0, 优惠金额: '0.1234', 运费收入: 6, 运费支出: 0 }
export function book(records, type = 'xlsx', columns = headers) {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([columns, ...records.map(record => columns.map(field => record[field] ?? null))]), '销售')
  return XLSX.write(wb, { type: 'buffer', bookType: type })
}

test('33 sales fields import CSV, XLS and XLSX preserving codes, dates, null, zero, signed integers and decimal precision', () => {
  assert.equal(headers.length, 33); assert.equal(new Set(headers).size, 33)
  for (const type of ['csv', 'biff8', 'xlsx']) {
    const parsed = parseJushuitanSalesFile(book([base], type), type === 'biff8' ? '销售.xls' : '销售.' + type)
    const saved = Object.fromEntries(headers.map((field, i) => [field, parsed.rows[0].values[i]]))
    assert.equal(saved.日期, '2026-12-04'); assert.equal(saved.商品编码, '000123'); assert.equal(saved.国标码, '00000691')
    assert.equal(saved.渠道编码, '0002'); assert.equal(saved.基本售价, '199.9000'); assert.equal(saved.优惠金额, '0.1234')
    assert.equal(saved.净销量, '-1'); assert.equal(saved.净销售额, '-19.9900'); assert.equal(saved.实退金额, null)
    assert.equal(saved.已付金额, '0.0000'); assert.equal(saved.商品名称, '冬季\n衬衫'); assert.equal(parsed.readRows, 1)
  }
})

test('header order is flexible, repeated identical rows skip, and changed records remain independent', () => {
  const parsed = parseJushuitanSalesFile(book([base, base, { ...base, 销售数量: 4 }], 'xlsx', [...headers].reverse()), '销售.xlsx')
  assert.equal(parsed.rows.length, 2); assert.equal(parsed.duplicateRows, 1); assert.equal(parsed.readRows, 3)
  assert.notEqual(parsed.rows[0].hash, parsed.rows[1].hash)
  assert.throws(() => parseJushuitanSalesFile(book([base], 'xlsx', headers.slice(0, -1)), '销售.xlsx'), /运费支出/)
})

test('invalid numeric identifiers, dates and numbers fail before writing with row locations', () => {
  for (const [field, value] of [['商品编码', ''], ['商品编码', 9007199254740992], ['国标码', 9007199254740992],
    ['日期', '2026-02-30'], ['销售数量', '1.1'], ['销售数量', '9223372036854775808'], ['实发金额', '不是金额'], ['净销售额', '100000000000000']]) {
    assert.throws(() => parseJushuitanSalesFile(book([{ ...base, [field]: value }]), '销售.xlsx'), /第 2 行/, field)
  }
})

test('Excel serial dates and zero-filled code formats survive and summary rows skip', () => {
  const wb = XLSX.utils.book_new(), sheet = XLSX.utils.aoa_to_sheet([headers, headers.map(field => base[field])])
  sheet.D2 = { t: 'n', v: 123, z: '000000' }; sheet.C2 = { t: 'n', v: 46360, z: 'yyyy-mm-dd' }
  XLSX.utils.sheet_add_aoa(sheet, [['合计']], { origin: 'A3' }); XLSX.utils.book_append_sheet(wb, sheet, '销售')
  const parsed = parseJushuitanSalesFile(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), '销售.xlsx')
  assert.equal(parsed.rows[0].values[3], '000123'); assert.equal(parsed.rows[0].values[2], '2026-12-04')
  assert.equal(parsed.skippedRows, 1); assert.equal(parsed.readRows, 2)
})
