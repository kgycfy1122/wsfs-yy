import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import * as XLSX from 'xlsx'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { importProductImages, parseProductImageFile, productImageHeaders } from '../dist/product-image-import.js'

const row = ['1099699999999', '2026-11-20;毛针织衫', '女装/女士精品>针织>毛针织衫', '199.995', '适用季节：春季;上市年份季节：2026年冬季;品牌：测试', 'https://example.com/image.jpg']
const expected = { productId: row[0], arrivalDate: '2026-11-20', productCategory: '毛针织衫', taobaoCategory: '毛针织衫', price: '200.00', season: '冬季', image: row[5] }

function workbook(data, bookType = 'xlsx') {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(data), '商品数据')
  return XLSX.write(book, { bookType, type: 'buffer' })
}

function parseRow(values, type = 'xlsx') {
  return parseProductImageFile(workbook([productImageHeaders, values], type), type === 'biff8' ? '商品.xls' : `商品.${type}`).rows[0]
}

after(async () => { await database.end() })

test('maps all six source columns for CSV, XLSX and real binary XLS', () => {
  for (const type of ['csv', 'xlsx', 'biff8']) assert.deepEqual(parseRow(row, type), expected, type)
})

test('finds reordered headers after title rows and ignores extra columns and unrelated sheets', () => {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['说明'], ['这不是商品数据']]), '说明')
  const order = [5, 3, 0, 4, 1, 2]
  const data = [['商品导出'], [], ['其他字段', ...order.map((i) => ` ${productImageHeaders[i]} `)], ['忽略', ...order.map((i) => row[i])]]
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(data), '商品数据')
  assert.deepEqual(parseProductImageFile(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), '商品.xlsx').rows[0], expected)
})

test('reads UTF-8 and both UTF-16 CSV byte orders without losing Chinese text or IDs', () => {
  const text = '\uFEFF' + XLSX.utils.sheet_to_csv(XLSX.utils.aoa_to_sheet([productImageHeaders, row]))
  for (const content of [Buffer.from(text), Buffer.from(text, 'utf16le'), Buffer.from(text, 'utf16le').swap16()]) {
    assert.deepEqual(parseProductImageFile(content, '商品.csv').rows[0], expected)
  }
})

test('reads GB18030 Chinese CSV exports', () => {
  const content = Buffer.from('saaxtElELLGmsbS31sDgLMzUsabA4MS/LLGmsbTSu7/avNsswODEv8r00NQs1vfNvM671sMxCjEwOTk2OTk5OTk5OTksMjAyNi0xMS0yMDvDq9LCLMWu17A+w6vSwiwxOTkuOTAsyc/K0MTqt928vr3ao7oyMDI2xOq2rLy+LGh0dHBzOi8vZXhhbXBsZS5jb20vYS5qcGc=', 'base64')
  const parsed = parseProductImageFile(content, '商品.csv').rows[0]
  assert.equal(parsed.productId, row[0])
  assert.equal(parsed.productCategory, '毛衣')
  assert.equal(parsed.taobaoCategory, '毛衣')
  assert.equal(parsed.price, '199.90')
  assert.equal(parsed.season, '冬季')
})

test('extracts calendar dates and the other category across common export formats', () => {
  for (const category of ['2026/11/20;毛针织衫', '毛针织衫|2026.11.20', '2026年11月20日，毛针织衫', '26/11/20/毛针织衫', '20261120;毛针织衫', '上新日期：2026-11-20;毛针织衫']) {
    assert.deepEqual(parseRow([row[0], category, ...row.slice(2)]), expected, category)
  }
})

test('selects the closest product category using the same row Taobao leaf category', () => {
  for (const type of ['csv', 'xlsx', 'biff8']) {
    for (const [categories, taobaoCategory, selected] of [
      ['2026-11-20;衬衫;毛针织衫;短裙', '女装>毛针织衫', '毛针织衫'],
      ['2026-11-20;毛衣;短裙', '女装>毛针织衫', '毛衣'],
      ['2026-11-20;毛衣;棉衣', '女装>棉服', '棉衣'],
      ['2026-11-20;Ｔ恤;衬衫', '女装>T恤', 'Ｔ恤'],
      ['2026-11-20;毛衣;长袖连衣裙', '女装>连衣裙', '长袖连衣裙'],
      ['2026-11-20;休闲套装;衬衫', '女装>运动套装', '休闲套装'],
      ['2026-11-20;毛衣;毛针织衫', '女装>毛针织衫', '毛针织衫'],
      ['2026-11-20;马甲;店铺热卖', '女装>马夹', '马甲'],
      ['2026-11-20;店铺热卖;马甲', '女装>马夹', '马甲'],
      ['2026-11-20;马夹;店铺热卖', '女装>马甲', '马夹'],
      ['2026-11-20;背心马甲;店铺热卖', '女装>背心马夹', '背心马甲'],
    ]) {
      const parsed = parseRow([row[0], categories, taobaoCategory, ...row.slice(3)], type)
      assert.equal(parsed.productCategory, selected, `${type}: ${categories} / ${taobaoCategory}`)
      assert.equal(parsed.arrivalDate, '2026-11-20')
      assert.equal(parsed.taobaoCategory, taobaoCategory.split('>').at(-1))
    }
  }
})

test('applies all 24 user mappings to product categories without renaming stored values', () => {
  const mappings = [
    ['背心/吊带', '背心吊带'], ['马甲', '马夹'],
    ['针织开衫', '毛针织衫'], ['针织上衣', '毛针织衫'],
    ['连衣裙', '连衣裙'], ['T恤', 'T恤'], ['卫衣', '卫衣/绒衫'],
    ['毛衣', '毛衣'], ['套装', '时尚套装'], ['半身裙', '半身裙'],
    ['休闲裤', '休闲裤'], ['牛仔裤', '牛仔裤'], ['短外套', '短外套'],
    ['雪纺衫', '蕾丝衫/雪纺衫'], ['披肩', '围巾/丝巾/披肩'],
    ['西装外套', '西装'], ['西装', '西装'], ['风衣', '风衣'], ['皮衣', '皮衣'],
    ['衬衫', '衬衫'], ['皮草', '皮草'], ['环保皮草', '皮草'],
    ['羽绒服', '羽绒服'], ['棉衣', '棉衣/棉服'],
  ]
  assert.equal(mappings.length, 24)
  for (const type of ['csv', 'xlsx', 'biff8']) {
    for (const [source, target] of mappings) {
      const parsed = parseRow([row[0], `2026-11-20;店铺热卖;${source}`, `女装>${target}`, ...row.slice(3)], type)
      assert.equal(parsed.productCategory, source, `${type}: ${source} -> ${target}`)
      assert.equal(parsed.taobaoCategory, target)
      assert.equal(parsed.arrivalDate, expected.arrivalDate)
    }
  }
})

test('prefers user mappings over generic aliases and uses Taobao category for tied candidates', () => {
  for (const [source, selected] of [
    ['毛衣;针织开衫;店铺热卖', '针织开衫'],
    ['针织上衣;针织衫;店铺热卖', '针织上衣'],
    ['毛针织衫;针织开衫;店铺热卖', '毛针织衫'],
  ]) {
    assert.equal(parseRow([row[0], `2026-11-20;${source}`, '女装>毛针织衫', ...row.slice(3)]).productCategory, selected)
  }
  assert.equal(parseRow([row[0], '2026-11-20;针织开衫;针织上衣', '女装>毛针织衫', ...row.slice(3)]).productCategory, '毛针织衫')
})

test('fills unmatched categories from the reverse user mapping or the Taobao leaf in all formats', () => {
  for (const type of ['csv', 'xlsx', 'biff8']) {
    for (const [categories, taobao, category] of [
      ['马甲;店铺热卖', '棉衣/棉服', '棉衣'],
      ['店铺热卖;马甲', '棉衣/棉服', '棉衣'],
      ['衬衫;短裙', '马夹', '马甲'],
      ['衬衫;短裙', '卫衣/绒衫', '卫衣'],
      ['衬衫;短裙', '蕾丝衫/雪纺衫', '雪纺衫'],
      ['衬衫;短裙', '围巾/丝巾/披肩', '披肩'],
      ['衬衫;短裙', '背心吊带', '背心/吊带'],
      ['衬衫;短裙', '时尚套装', '套装'],
      ['衬衫;短裙', '西装', '西装'],
      ['衬衫;短裙', '皮草', '皮草'],
      ['毛衣;针织衫', '毛针织衫', '毛针织衫'],
      ['衬衫;短裙', '羽绒服', '羽绒服'],
      ['衬衫;短裙', '家居服', '家居服'],
    ]) {
      const parsed = parseRow([row[0], `2026-11-20;${categories}`, `女装>${taobao}`, ...row.slice(3)], type)
      assert.equal(parsed.productCategory, category, `${type}: ${categories} -> ${taobao}`)
      assert.equal(parsed.taobaoCategory, taobao)
      assert.equal(parsed.arrivalDate, expected.arrivalDate)
    }
  }
})

test('still reports the source row when the Taobao category needed for fallback is missing', () => {
  assert.throws(() => parseRow([row[0], '2026-11-20;毛衣;短裙', '', ...row.slice(3)]),
    error => /工作表“商品数据”第 2 行/.test(error.message) && /淘宝类目为空/.test(error.message))
})

test('preserves full text IDs, legitimate zero prices, blank fields and accurate decimal rounding', () => {
  assert.equal(parseRow(['001099699999999', ...row.slice(1)]).productId, '001099699999999')
  assert.equal(parseRow(['="1099699999999"', ...row.slice(1)], 'csv').productId, row[0])
  assert.equal(parseRow([1099699999999, ...row.slice(1)]).productId, row[0])
  assert.equal(parseRow([...row.slice(0, 3), 0, ...row.slice(4)]).price, '0.00')
  assert.equal(parseRow([...row.slice(0, 3), '￥1,299.995', ...row.slice(4)]).price, '1300.00')
  assert.deepEqual(parseRow([row[0], '', '', '', '', '']), { productId: row[0], arrivalDate: null, productCategory: null, taobaoCategory: null, price: null, season: null, image: null })
})

test('identifies missing columns and invalid row values before import', () => {
  assert.throws(() => parseProductImageFile(workbook([productImageHeaders.slice(0, 5), row.slice(0, 5)]), '商品.xlsx'), /缺少字段：主图位置1/)
  const duplicate = parseProductImageFile(workbook([productImageHeaders, row, row]), '商品.xlsx')
  assert.equal(duplicate.rows.length, 1)
  assert.equal(duplicate.duplicates.length, 0)
  assert.equal(duplicate.duplicateRows, 1)
  for (const [column, value, message] of [
    [0, '', /宝贝ID/], [0, '0', /宝贝ID/], [0, 9007199254740992, /数值不完整/], [0, '1.0997E+12', /科学计数法/],
    [1, '2026-02-30;毛衣', /日期.*无效/], [1, '2026-11-20;2026-11-21;毛衣', /多个不同日期/],
    [1, '2026年11月;毛衣', /日期不完整/],
    [1, '11/20;毛衣', /缺少年份/],
    [2, '女装>', /后没有内容/], [3, '-1', /非负金额/], [3, '1,2,3', /千分位/],
    [3, '￥', /非负金额/], [3, '9999999999999999.999', /金额范围/], [4, '上市年份季节：不确定', /无法识别/],
    [4, '上市年份季节：2026年冬季;上市年份季节：2026年夏季', /多个不同/],
  ]) {
    const invalid = [...row]; invalid[column] = value
    assert.throws(() => parseRow(invalid), message, `${column}: ${value}`)
  }
  assert.throws(() => parseProductImageFile(workbook([productImageHeaders]), '商品.xlsx'), /没有可导入/)
})

test('skips empty rows and reads past a configured batch boundary', () => {
  const data = [productImageHeaders, row, [], ['1000000000001', ...row.slice(1)], ['1000000000002', ...row.slice(1)]]
  assert.equal(parseProductImageFile(workbook(data), '商品.xlsx').skippedRows, 1)
  const original = config.uploadImportBatchRows
  config.uploadImportBatchRows = 2
  try { assert.equal(parseProductImageFile(workbook(data), '商品.xlsx').rows.length, 3) }
  finally { config.uploadImportBatchRows = original }
})

test('reads all CSV rows beyond blank lines without truncation', () => {
  const csv = productImageHeaders.join(',') + '\n' + row.join(',') + '\n'.repeat(60) + ['1000000000001', ...row.slice(1)].join(',')
  const parsed = parseProductImageFile(Buffer.from(csv), '商品.csv')
  assert.equal(parsed.rows.length, 2)
  assert.equal(parsed.rows[1].productId, '1000000000001')
})

test('writes only the product image table in batches and rolls back a failed batch', async () => {
  const original = database.getConnection
  const events = []
  let fail = false
  database.getConnection = async () => ({
    beginTransaction: async () => events.push('begin'),
    query: async (sql, values) => {
      assert.match(sql, /^INSERT INTO `商品主图表`/)
      assert.match(sql, /ON DUPLICATE KEY UPDATE.*COALESCE/)
      events.push(values[0].length)
      if (fail && events.filter((item) => typeof item === 'number').length === 2) throw new Error('batch failed')
      return [{ affectedRows: values[0].length }, []]
    },
    commit: async () => events.push('commit'), rollback: async () => events.push('rollback'), release: () => events.push('release'),
  })
  const parsed = { rows: Array.from({ length: 251 }, (_, i) => ({ ...expected, productId: String(1099699999999 + i) })), skippedRows: 0 }
  try {
    assert.deepEqual(await importProductImages(parsed), { table: '商品主图表', rows: 251, skippedRows: 0, batches: 1 })
    assert.deepEqual(events, ['begin', 250, 1, 'commit', 'release'])
    events.length = 0; fail = true
    await assert.rejects(importProductImages(parsed), /batch failed/)
    assert.deepEqual(events, ['begin', 250, 1, 'rollback', 'release'])
  } finally { database.getConnection = original }
})
