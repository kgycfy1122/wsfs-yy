import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import express from 'express'
import { database } from '../dist/db.js'
import { parseInventoryDetailQuery, readInventoryDetails } from '../dist/inventory-details.js'
import { createInventoryRouter } from '../dist/routes/inventory.js'
import { config } from '../dist/config.js'
import { notifyInventoryImported, notifyOperationsImported, notifyTaobaoSourceChanged, notifyJushuitanSalesImported } from '../dist/taobao-source-events.js'
import { inventoryYesterday } from '../dist/inventory-other-sales.js'

after(async () => { await database.end() })
test('other-channel yesterday follows the Shanghai calendar across midnight, leap days and year boundaries', () => {
  assert.equal(inventoryYesterday(new Date('2026-12-03T15:59:59Z')), '2026-12-02')
  assert.equal(inventoryYesterday(new Date('2026-12-03T16:00:00Z')), '2026-12-03')
  assert.equal(inventoryYesterday(new Date('2026-12-31T16:00:00Z')), '2026-12-31')
  assert.equal(inventoryYesterday(new Date('2024-02-29T16:00:00Z')), '2024-02-29')
})
test('inventory detail filters only allow known modes, numeric pages and approved sort fields', () => {
  assert.equal(parseInventoryDetailQuery({}).mode, 'spu')
  assert.equal(parseInventoryDetailQuery({}).basis, 'daily')
  assert.equal(parseInventoryDetailQuery({ basis: 'promotion' }).basis, 'promotion')
  assert.deepEqual(parseInventoryDetailQuery({ mode: 'sku', search: ' 001 ', category: ' 毛衣 ', page: '3', pageSize: '50', sort: 'actualStock' }),
    { basis: 'daily', mode: 'sku', search: '001', category: '毛衣', page: 3, pageSize: 50, sort: 'actualStock', order: 'ascending',
      level: '', stockStatus: '', season: '', arrivalFrom: '', arrivalTo: '' })
  for (const input of [{ mode: 'spu-review' }, { mode: ['sku'] }, { search: ['A'] }, { category: {} }, { page: '-1' },
    { page: '1.2' }, { pageSize: '1000' }, { sort: 'id;DROP TABLE users' }, { order: 'DESC' }, { level: ['爆款'] },
    { stockStatus: 'anything' }, { arrivalFrom: '2026-02-30' }, { arrivalFrom: '2026-12-03', arrivalTo: '2026-12-02' },
    { mode: 'sku', level: '爆款' }, { mode: 'sku', sort: 'promotionSpend' }, { basis: '' }, { basis: ['daily'] }, { basis: 'invalid' }]) assert.throws(() => parseInventoryDetailQuery(input))
})

test('SPU groups inventory styles while SKU retains each exact product identifier and stock',
  { skip: process.env.RUN_MYSQL_INVENTORY_TESTS !== '1' }, async t => {
    const connection = await database.getConnection()
    let temporary = false, server
    const original = { query: database.query, execute: database.execute, getConnection: database.getConnection }
    try {
      const [definitions] = await connection.query('SHOW CREATE TABLE `商品库存`')
      await connection.query(definitions[0]['Create Table'].replace(/^CREATE TABLE /, 'CREATE TEMPORARY TABLE ')); temporary = true
      await connection.query('CREATE TEMPORARY TABLE `参谋数据` (`商品ID` VARCHAR(128), `货号` VARCHAR(255), `统计日期` DATE, `支付件数` BIGINT, `支付金额` DECIMAL(18,2), `成功退款金额` DECIMAL(18,2), `商品状态` VARCHAR(100), `下单件数` BIGINT, KEY idx_operations_date_product (`统计日期`))')
      await connection.query('CREATE TEMPORARY TABLE `推广数据` (`商品ID` VARCHAR(128), `日期` DATE, `花费` DECIMAL(18,2))')
      await connection.query('CREATE TEMPORARY TABLE `SPU明细` (`款号` VARCHAR(255) COLLATE utf8mb4_0900_bin PRIMARY KEY, `季节` VARCHAR(64), `上新日期` DATE, `产品类目` VARCHAR(255))')
      await connection.query('CREATE TEMPORARY TABLE `聚水潭销售` (`商品编码` VARCHAR(255) COLLATE utf8mb4_0900_bin, `款式编码` VARCHAR(255) COLLATE utf8mb4_0900_bin, `日期` DATE, `渠道` VARCHAR(100), `净销量` BIGINT, `销售数量` BIGINT, `退货数量` BIGINT)')
      await connection.query('CREATE TEMPORARY TABLE `库存下单填写` (`款式编码` VARCHAR(255) COLLATE utf8mb4_0900_bin PRIMARY KEY, `起订量` VARCHAR(255), `整款下单数` BIGINT UNSIGNED, `备注` TEXT, updated_by BIGINT UNSIGNED, `手工日期` DATE, `数据版本` BIGINT UNSIGNED, `填写版本` BIGINT UNSIGNED NOT NULL DEFAULT 0)')
      await connection.query('CREATE TEMPORARY TABLE `库存下单批次` (id INT PRIMARY KEY,revision BIGINT NOT NULL)')
      await connection.query('INSERT INTO `库存下单批次` VALUES (1,0)')
      await t.test('empty inventory returns no fabricated detail or stock', async () => {
        for (const mode of ['spu', 'sku']) {
          const result = await readInventoryDetails(parseInventoryDetailQuery({ mode }), connection)
          assert.equal(result.total, 0); assert.equal(result.rows.length, 0)
          assert.equal(result.summary.theoreticalStock, null)
        }
      })
      await connection.query(`INSERT INTO \`商品库存\` (\`商品编码\`,\`款式编码\`,\`商品名称\`,\`虚拟分类\`,\`颜色\`,\`规格\`,\`实际库存数\`,\`订单占有数\`,\`采购在途数\`,\`销退仓库存\`,\`进货仓库存\`,\`销退在途数\`,\`7天销量\`,\`建议采购数\`,\`库存可售天数\`)
        VALUES ('001-red-S','001','款一','T恤','红','S',10,2,5,1,3,1.25,7,2,4),
        ('001-blue-M','001','款一','T恤','蓝','M',-2,0,NULL,NULL,0,NULL,3,0,8),
        ('case-upper','A','大小写大写','毛衣',NULL,NULL,0,NULL,NULL,NULL,NULL,NULL,0,NULL,NULL),
        ('case-lower','a','大小写小写','毛衣',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL),
        ('missing-style',NULL,'无款号','其它','黑','L',4,NULL,NULL,NULL,NULL,NULL,2,NULL,NULL),
        ('blank-style','  ','空款号','其它',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL),
        ('exact_%','codes_%','百分号下划线','其它',NULL,NULL,9007199254740993,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)`)
      await connection.query('INSERT INTO `参谋数据` VALUES ?', [[
        ['p001', '001', '2026-12-01', 7, 100, 0, '目前在线', 9], ['p001', '001', '2026-12-02', 28, 100, 0, '目前在线', 40],
        ['p001', '001', '2026-10-19', 99, 100, 20, '目前在线', 999], ['pA', 'A', '2026-12-02', 350, 100, 0, '目前在线', 500],
        ['pOld', 'a', '2026-11-10', null, null, null, '目前在线', 2],
      ]])
      await connection.query('INSERT INTO `SPU明细` VALUES ?', [[['001', '冬季', '2026-10-21', 'T恤'], ['A', '秋季', '2026-09-01', '衬衫'], ['a', '冬季', '2025-10-01', null]]])
      await connection.query("UPDATE `商品库存` SET `虚拟分类`='其他_旧款' WHERE `款式编码`='001'")
      await t.test('product categories replace virtual classifications consistently in SPU and SKU rows and filters', async () => {
        for (const mode of ['spu', 'sku']) {
          const result = await readInventoryDetails(parseInventoryDetailQuery({ mode }), connection)
          assert.equal(result.rows.find(row => row.styleCode === '001').category, 'T恤')
          assert.equal(result.rows.find(row => row.styleCode === 'A').category, '衬衫')
          assert.equal(result.rows.find(row => row.styleCode === 'a').category, null, 'exact style mapping preserves case')
          assert.ok(result.categories.includes('T恤')); assert.ok(result.categories.includes('衬衫'))
          assert.ok(!result.categories.includes('其他_旧款'))
          const filtered = await readInventoryDetails(parseInventoryDetailQuery({ mode, category: 'T恤' }), connection)
          assert.equal(filtered.total, mode === 'spu' ? 1 : 2)
          assert.ok(filtered.rows.every(row => row.styleCode === '001'))
          assert.equal((await readInventoryDetails(parseInventoryDetailQuery({ mode, category: '其他_旧款' }), connection)).total, 0)
        }
      })
      await connection.query('INSERT INTO `推广数据` VALUES ?', [[
        ['p001', '2026-11-25', '999.00'], ['p001', '2026-12-01', '1.25'], ['p001', '2026-12-02', '2.35'], ['pA', '2026-12-02', '10.01'],
        ['pOld', '2026-12-01', '5.60'],
      ]])
      await t.test('SPU sums two SKUs once, preserves leading zeros and separates case', async () => {
        const result = await readInventoryDetails(parseInventoryDetailQuery({ mode: 'spu' }), connection)
        assert.equal(result.total, 4); assert.equal(result.summary.styleCount, 4)
        assert.ok(result.rows.some(row => row.styleCode === 'A'))
        assert.ok(result.rows.some(row => row.styleCode === 'a'))
        const row = result.rows.find(row => row.styleCode === '001')
        assert.equal(Number(row.skuCount), 2); assert.equal(row.sku, null)
        assert.equal(row.actualStock, '8'); assert.equal(row.taobaoSales, null, 'missing Jushuitan sales must not fall back to advisor payment units or inventory all-channel sales')
        assert.equal(row.theoreticalStock, '16.2500')
        assert.equal(row.dailySales, null); assert.equal(row.safeDays, null); assert.equal(row.level, null)
        assert.equal(row.actualDays, null); assert.equal(row.replenishmentUnits, null); assert.equal(row.promotionSpend, '3.60')
        assert.equal(row.trend, null, 'advisor order units must not substitute for missing Jushuitan sales')
        assert.equal(row.otherSales, null); assert.equal(row.totalSales, null); assert.equal(row.minimumOrder, null)
        assert.equal(result.rows.find(row => row.styleCode === 'a').actualStock, null)
        assert.equal(result.rows.find(row => row.styleCode === 'a').promotionSpend, '5.60', 'no recent sales must not hide spending linked through a historical exact product/style mapping')
        assert.equal(result.rows.find(row => row.styleCode === 'a').season, '冬季')
        assert.equal(result.rows.find(row => row.styleCode === 'codes_%').actualStock, '9007199254740993')
      })
      await t.test('lifetime sales sum exact SPU/SKU net units across dates and channels without inventory fanout', async () => {
        await connection.query('INSERT INTO `聚水潭销售` (`商品编码`,`款式编码`,`日期`,`渠道`,`净销量`) VALUES ?', [[
          ['001-red-S', '001', '2020-01-01', '淘宝', 10], ['001-red-S', '001', '2026-12-01', '抖音', -2],
          ['001-blue-M', '001', '2027-01-01', '淘宝', 3], ['not-in-inventory', '001', '2026-12-04', '天猫', 4],
          ['case-upper', 'A', '2026-12-04', '淘宝', 0], ['case-lower', 'a', '2026-12-04', '淘宝', -5],
          ['exact_%', 'codes_%', '2026-12-04', '淘宝', '9007199254740993'],
          ['001-red-s', '001', '2026-12-04', '淘宝', 2], ['001-red-S', null, '2026-12-04', '淘宝', 3],
          ['blank-style', null, '2026-12-04', '淘宝', null],
        ]])
        try {
          const spu = await readInventoryDetails(parseInventoryDetailQuery({}), connection)
          assert.equal(spu.rows.find(row => row.styleCode === '001').totalSales, '17')
          assert.equal(spu.rows.find(row => row.styleCode === 'A').totalSales, '0')
          assert.equal(spu.rows.find(row => row.styleCode === 'a').totalSales, '-5')
          assert.equal(spu.rows.find(row => row.styleCode === 'codes_%').totalSales, '9007199254740993')
          const sku = await readInventoryDetails(parseInventoryDetailQuery({ mode: 'sku' }), connection)
          assert.equal(sku.rows.find(row => row.sku === '001-red-S').totalSales, '11', 'SKU ignores other-case IDs and does not require a style in sales')
          assert.equal(sku.rows.find(row => row.sku === '001-blue-M').totalSales, '3')
          assert.equal(sku.rows.find(row => row.sku === 'missing-style').totalSales, null)
          assert.equal(sku.rows.find(row => row.sku === 'blank-style').totalSales, null)
          for (const mode of ['spu', 'sku']) {
            const sorted = await readInventoryDetails(parseInventoryDetailQuery({ mode, sort: 'totalSales', order: 'descending' }), connection)
            assert.equal(sorted.rows[0].totalSales, '9007199254740993')
            assert.ok(sorted.sortableKeys.includes('totalSales'))
            const ascending = await readInventoryDetails(parseInventoryDetailQuery({ mode, sort: 'totalSales', order: 'ascending' }), connection)
            assert.equal(ascending.rows[0].totalSales, '-5')
            const filtered = await readInventoryDetails(parseInventoryDetailQuery({ mode, category: 'T恤', sort: 'totalSales' }), connection)
            assert.equal(filtered.total, mode === 'spu' ? 1 : 2)
            assert.ok(filtered.rows.every(row => row.styleCode === '001'))
          }
        } finally { await connection.query('DELETE FROM `聚水潭销售`') }
      })
      await t.test('Taobao seven-day totals and trends share Jushuitan sales quantities and dates with exact SPU/SKU sorting', async () => {
        await connection.query('INSERT INTO `聚水潭销售` (`商品编码`,`款式编码`,`日期`,`渠道`,`销售数量`) VALUES ?', [[
          ['001-red-S', '001', '2026-11-26', '淘宝', 1000], ['001-red-S', '001', '2026-11-27', '淘宝', 0],
          ['001-red-S', '001', '2026-12-02', '淘宝-吵吵家', 15], ['001-red-S', '001', '2026-12-03', '淘宝-吵吵家', 30],
          ['001-blue-M', '001', '2026-12-03', '淘宝-suuseze', 2], ['case-lower', 'a', '2026-12-02', '淘宝', 5],
          ['001-red-S', '001', '2027-01-01', '抖音-吵吵家', 900],
          ['001-red-S', '001', '2026-12-03', '拼多多', 900],
          ['001-red-S', '001', '2028-01-01', '非淘宝', 999],
          ['exact_%', 'codes_%', '2026-12-03', '淘宝', null], ['case-upper', 'A', '2026-12-03', '淘宝', -3],
          ['blank-style', null, '2026-12-03', '淘宝', 0],
        ]])
        try {
          const result = await readInventoryDetails(parseInventoryDetailQuery({}), connection)
          assert.deepEqual(result.dates, ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'])
          assert.deepEqual(result.trendDates, ['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'])
          assert.equal(result.trendAsOf, '2026-12-03')
          const row = result.rows.find(row => row.styleCode === '001')
          assert.deepEqual(row.trend, [0, 0, 0, 0, 0, 15, 32], 'sum sales SKUs once, include Taobao stores only, exclude the eighth day and fill missing days with zero')
          assert.equal(row.taobaoSales, 47); assert.equal(row.replenishmentUnits, null, 'missing net units must not use gross units or an estimated refund ratio')
          assert.equal(row.taobaoSales, row.trend.reduce((sum, quantity) => sum + quantity, 0))
          assert.equal(row.dailySales, null); assert.equal(row.safeDays, 12)
          assert.equal(row.actualDays, 16.25 / (47 / 7))
          const onlyOrders = result.rows.find(row => row.styleCode === 'a')
          assert.deepEqual(onlyOrders.trend, [0, 0, 0, 0, 0, 5, 0])
          assert.equal(onlyOrders.taobaoSales, 5); assert.equal(onlyOrders.replenishmentUnits, null, 'sales without stock cannot invent a replenishment quantity')
          assert.deepEqual(result.rows.find(row => row.styleCode === 'codes_%').trend, [0, 0, 0, 0, 0, 0, 0], 'all-null sales quantities display a flat zero trend')
          assert.equal(result.rows.find(row => row.styleCode === 'codes_%').taobaoSales, null, 'missing quantity remains missing for replenishment')
          assert.deepEqual(result.rows.find(row => row.styleCode === 'A').trend, [0, 0, 0, 0, 0, 0, -3])
          assert.equal(result.rows.find(row => row.styleCode === 'A').taobaoSales, -3)
          assert.equal(result.rows.find(row => row.styleCode === 'A').replenishmentUnits, null)
          const sku = await readInventoryDetails(parseInventoryDetailQuery({ mode: 'sku' }), connection)
          assert.equal(sku.rows.find(row => row.sku === '001-red-S').taobaoSales, '45')
          assert.equal(sku.rows.find(row => row.sku === '001-blue-M').taobaoSales, '2')
          assert.equal(sku.rows.find(row => row.sku === 'case-lower').taobaoSales, '5')
          assert.equal(sku.rows.find(row => row.sku === 'case-upper').taobaoSales, '-3')
          assert.equal(sku.rows.find(row => row.sku === 'blank-style').taobaoSales, '0')
          assert.equal(sku.rows.find(row => row.sku === 'missing-style').taobaoSales, null)
          assert.equal(sku.rows.find(row => row.sku === 'exact_%').taobaoSales, null)
          assert.deepEqual(sku.trendDates, result.trendDates)
          for (const mode of ['spu', 'sku']) {
            const desc = await readInventoryDetails(parseInventoryDetailQuery({ mode, sort: 'taobaoSales', order: 'descending' }), connection)
            const asc = await readInventoryDetails(parseInventoryDetailQuery({ mode, sort: 'taobaoSales', order: 'ascending' }), connection)
            assert.equal(String(desc.rows[0].taobaoSales), mode === 'spu' ? '47' : '45')
            assert.equal(String(asc.rows[0].taobaoSales), '-3')
            assert.equal(desc.rows.at(-1).taobaoSales, null); assert.equal(asc.rows.at(-1).taobaoSales, null)
            const filtered = await readInventoryDetails(parseInventoryDetailQuery({ mode, category: 'T恤', sort: 'taobaoSales', order: 'descending' }), connection)
            assert.equal(filtered.total, mode === 'spu' ? 1 : 2)
            assert.ok(filtered.rows.every(row => row.styleCode === '001'))
          }
        } finally { await connection.query('DELETE FROM `聚水潭销售`') }
      })
      await t.test('Taobao daily averages use seven-day imported net totals independently of trends, refunds and inventory fanout', async () => {
        await connection.query('INSERT INTO `聚水潭销售` (`商品编码`,`款式编码`,`日期`,`渠道`,`销售数量`,`净销量`) VALUES ?', [[
          ['001-red-S', '001', '2026-11-26', '淘宝', 1000, 999],
          ['001-red-S', '001', '2026-11-27', ' 淘宝 ', 15, 14],
          ['001-blue-M', '001', '2026-12-03', '淘宝-店铺', 20, 14],
          ['001-red-S', '001', '2026-12-03', '淘宝', 10, -7],
          ['not-in-stock', '001', '2026-12-03', '淘宝', 2, 7],
          ['001-red-s', '001', '2026-12-03', '淘宝', 0, 7],
          ['001-red-S', '001', '2026-12-03', '淘宝', 0, null],
          ['001-red-S', '001', '2027-01-01', '抖音', 999, 999],
          ['001-red-S', '001', '2028-01-01', '非淘宝', 999, 999],
          ['case-upper', 'A', '2026-12-03', '淘宝', 350, 0],
          ['case-lower', 'a', '2026-12-03', '淘宝', 7, -7],
          ['missing-style', null, '2026-12-03', '淘宝', null, 1],
          ['exact_%', 'codes_%', '2026-12-03', '淘宝', 1, null],
        ]])
        try {
          const spu = await readInventoryDetails(parseInventoryDetailQuery({}), connection)
          const row = spu.rows.find(row => row.styleCode === '001')
          assert.equal(spu.trendAsOf, '2026-12-03'); assert.equal(row.taobaoSales, 47)
          assert.equal(row.returnRate, null, 'advisor refund amounts cannot substitute for missing return units'); assert.equal(row.dailySales, 5)
          assert.equal(row.level, '平销款'); assert.equal(row.safetyDemand, 60)
          assert.equal(row.replenishmentUnits, 44); assert.equal(row.actualDays, 16.25 / (47 / 7))
          assert.equal(spu.rows.find(row => row.styleCode === 'A').dailySales, 0)
          assert.equal(spu.rows.find(row => row.styleCode === 'A').safetyDemand, 0)
          assert.equal(spu.rows.find(row => row.styleCode === 'A').actualDays, 0)
          assert.equal(spu.rows.find(row => row.styleCode === 'a').dailySales, -1)
          assert.equal(spu.rows.find(row => row.styleCode === 'a').replenishmentUnits, null)
          assert.equal(spu.rows.find(row => row.styleCode === 'codes_%').dailySales, null)
          const sku = await readInventoryDetails(parseInventoryDetailQuery({ mode: 'sku' }), connection)
          assert.equal(sku.rows.find(row => row.sku === '001-red-S').dailySales, 1)
          assert.equal(sku.rows.find(row => row.sku === '001-blue-M').dailySales, 2)
          assert.equal(sku.rows.find(row => row.sku === '001-red-S').actualDays, 18.25 / (25 / 7))
          assert.equal(sku.rows.find(row => row.sku === '001-blue-M').actualDays, -2 / (20 / 7))
          assert.equal(sku.rows.find(row => row.sku === 'missing-style').actualDays, null)
          assert.equal(sku.rows.find(row => row.sku === 'missing-style').level, null, 'net-only sales do not supply gross classification')
          assert.equal(sku.rows.find(row => row.sku === 'case-upper').level, '热卖款')
          assert.equal(sku.rows.find(row => row.sku === 'case-lower').level, '滞销款')
          assert.equal(sku.rows.find(row => row.sku === 'exact_%').level, '滞销款')
          for (const code of ['case-lower', 'blank-style']) assert.equal(sku.rows.find(row => row.sku === code).actualDays, null)
          assert.equal(sku.rows.find(row => row.sku === 'missing-style').dailySales, 1 / 7, 'net-only rows still supply daily sales')
          assert.equal(sku.rows.find(row => row.sku === 'exact_%').dailySales, null)
          assert.equal(sku.rows.find(row => row.sku === 'blank-style').dailySales, null)
          for (const mode of ['spu', 'sku']) {
            const desc = await readInventoryDetails(parseInventoryDetailQuery({ mode, sort: 'dailySales', order: 'descending' }), connection)
            const asc = await readInventoryDetails(parseInventoryDetailQuery({ mode, sort: 'dailySales', order: 'ascending' }), connection)
            assert.equal(desc.rows[0].dailySales, mode === 'spu' ? 5 : 2)
            assert.equal(asc.rows[0].dailySales, -1)
            assert.equal(desc.rows.at(-1).dailySales, null); assert.equal(asc.rows.at(-1).dailySales, null)
            assert.match(desc.notes.dailySales, /净销量合计 ÷ 7/)
            assert.match(desc.notes.dailySales, /2026-11-27至2026-12-03/)
          }
        } finally { await connection.query('DELETE FROM `聚水潭销售`') }
      })
      await t.test('SPU and SKU tiers use gross units while safety demand uses net daily units and is rounded after multiplication', async () => {
        const cases = [[0, '零动销款'], [1, '滞销款'], [7, '滞销款'], [28, '滞销款'], [34, '滞销款'],
          [35, '平销款'], [98, '平销款'], [104, '平销款'], [105, '潜力款'], [343, '潜力款'], [349, '潜力款'],
          [350, '热卖款'], [693, '热卖款'], [699, '热卖款'], [700, '爆款'], [707, '爆款'], [null, null], [-7, null]]
        const codes = cases.map((_, i) => 'tier-check-' + String(i).padStart(2, '0'))
        await connection.query('INSERT INTO `商品库存` (`商品编码`,`款式编码`,`实际库存数`) VALUES ?', [codes.map(code => [code, code, 0])])
        try {
          const sales = cases.flatMap(([total], i) => {
            const first = total === null ? null : Math.floor(total / 2)
            return [[codes[i], codes[i], '2026-11-27', ' 淘宝 ', first, 1],
              [codes[i], codes[i], '2026-12-03', '淘宝-店铺', total === null ? null : total - first, 2],
              [codes[i], codes[i], '2026-11-26', '淘宝', 9999, 9999],
              [codes[i], codes[i], '2027-01-01', '抖音', 9999, 9999]]
          })
          await connection.query('INSERT INTO `聚水潭销售` (`商品编码`,`款式编码`,`日期`,`渠道`,`销售数量`,`净销量`) VALUES ?', [sales])
          const daysByLevel = { 零动销款: [0, 0], 滞销款: [3, 5], 平销款: [12, 18], 潜力款: [15, 23], 热卖款: [20, 30], 爆款: [30, 45] }
          for (const mode of ['spu', 'sku']) for (const basis of ['daily', 'promotion']) {
            const result = await readInventoryDetails(parseInventoryDetailQuery({ mode, basis, search: 'tier-check-', pageSize: '100' }), connection)
            assert.equal(result.basis, basis)
            assert.equal(result.rows.length, cases.length)
            cases.forEach(([total, expected], i) => {
              const row = result.rows.find(row => row.styleCode === codes[i])
              assert.equal(row.level, expected, `${mode}: seven-day gross total ${total} / 7`)
              const days = expected === null ? null : daysByLevel[expected][basis === 'daily' ? 0 : 1]
              assert.equal(row.safeDays, days)
              if (mode === 'spu') {
                assert.equal(row.safetyDemand, days === null ? null : Math.round(days * (3 / 7)))
                assert.equal(row.replenishmentUnits, days === null ? null : Math.round(days * (3 / 7)))
              }
              assert.equal(row.dailySales, 3 / 7)
              assert.equal(row.actualDays, total !== null && total > 0 ? 0 : null)
              assert.equal(row.taobaoSales === null ? null : Number(row.taobaoSales), total, 'gross quantity controls classification independently of net daily sales')
            })
            assert.match(result.notes.level, /销售数量合计 ÷ 7/)
            assert.ok(result.notes.safeDays.includes(basis === 'daily' ? '日常' : '大促'))
            for (const order of ['ascending', 'descending']) {
              const sorted = await readInventoryDetails(parseInventoryDetailQuery({ mode, basis, search: 'tier-check-', sort: 'safeDays', order, pageSize: '100' }), connection)
              const expected = result.rows.map(row => row.safeDays).sort((a, b) => a === null ? b === null ? 0 : 1 : b === null ? -1 : (a - b) * (order === 'ascending' ? 1 : -1))
              assert.deepEqual(sorted.rows.map(row => row.safeDays), expected)
            }
          }
          for (const level of ['零动销款', '滞销款', '平销款', '潜力款', '热卖款', '爆款']) {
            const filtered = await readInventoryDetails(parseInventoryDetailQuery({ search: 'tier-check-', level }), connection)
            assert.equal(filtered.total, cases.filter(([, expected]) => expected === level).length)
            assert.ok(filtered.rows.every(row => row.level === level))
            assert.equal(filtered.summary.styleCount, filtered.total)
          }
        } finally {
          await connection.query('DELETE FROM `聚水潭销售`')
          await connection.query('DELETE FROM `商品库存` WHERE `商品编码` IN (?)', [codes])
        }
      })
      await t.test('net-only SPU data supplies daily sales but does not invent gross tier or safety demand', async () => {
        await connection.query("INSERT INTO `聚水潭销售` (`商品编码`,`款式编码`,`日期`,`渠道`,`净销量`) VALUES ('001-red-S','001','2026-12-03','淘宝',35)")
        try {
          for (const basis of ['daily', 'promotion']) {
            const result = await readInventoryDetails(parseInventoryDetailQuery({ search: '001', basis }), connection)
            const row = result.rows[0]
            assert.equal(row.taobaoSales, null); assert.equal(row.dailySales, 5)
            assert.equal(row.level, null); assert.equal(row.safeDays, null)
            assert.equal(row.actualDays, null)
            assert.equal(row.safetyDemand, null)
            assert.equal(row.replenishmentUnits, null)
          }
        } finally { await connection.query('DELETE FROM `聚水潭销售`') }
      })
      await t.test('daily net averages sort the complete SPU/SKU source before pagination with nulls last', async () => {
        const codes = Array.from({ length: 23 }, (_, i) => 'daily-sort-' + String(i).padStart(2, '0'))
        await connection.query('INSERT INTO `商品库存` (`商品编码`,`款式编码`,`实际库存数`) VALUES ?', [codes.map(code => [code, code, 1])])
        try {
          await connection.query('INSERT INTO `聚水潭销售` (`商品编码`,`款式编码`,`日期`,`渠道`,`净销量`,`销售数量`) VALUES ?',
            [codes.map((code, i) => [code, code, '2026-12-03', '淘宝', i === 22 ? null : 22 - i,
              i === 22 ? null : [0, 7, 35, 105, 350, 700][i % 6]])])
          for (const mode of ['spu', 'sku']) {
            const find = (page, order = 'descending') => readInventoryDetails(parseInventoryDetailQuery({ mode, search: 'daily-sort-', sort: 'dailySales', order, page }), connection)
            const first = await find('1'), second = await find('2'), asc = await find('1', 'ascending')
            assert.equal(first.total, 23); assert.equal(first.rows.length, 20); assert.equal(second.rows.length, 3)
            assert.equal(first.rows[0].dailySales, 22 / 7); assert.equal(second.rows[0].dailySales, 2 / 7)
            assert.equal(second.rows.at(-1).dailySales, null); assert.equal(asc.rows[0].dailySales, 1 / 7)
            for (const basis of ['daily', 'promotion']) for (const order of ['ascending', 'descending']) for (const sort of ['safeDays', 'actualDays']) {
              const query = { mode, basis, order, search: 'daily-sort-', sort }
              const all = await readInventoryDetails(parseInventoryDetailQuery({ ...query, pageSize: '100' }), connection)
              const firstPage = await readInventoryDetails(parseInventoryDetailQuery(query), connection)
              const secondPage = await readInventoryDetails(parseInventoryDetailQuery({ ...query, page: '2' }), connection)
              assert.deepEqual([...firstPage.rows, ...secondPage.rows].map(row => row.id), all.rows.map(row => row.id))
              assert.equal(secondPage.rows.at(-1)[sort], null)
              const values = all.rows.map(row => row[sort])
              assert.deepEqual(values, [...values].sort((a, b) => a === null ? b === null ? 0 : 1 : b === null ? -1 : (a - b) * (order === 'ascending' ? 1 : -1)))
            }
          }
        } finally {
          await connection.query('DELETE FROM `聚水潭销售`')
          await connection.query('DELETE FROM `商品库存` WHERE `商品编码` IN (?)', [codes])
        }
      })
      await t.test('other yesterday sales sum non-Taobao channels on the calendar date with exact matching and numeric sorting', async () => {
        const yesterday = inventoryYesterday()
        const shift = offset => new Date(Date.parse(yesterday + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10)
        await connection.query("UPDATE `商品库存` SET `昨天销量`=888 WHERE `商品编码` IN ('001-red-S','missing-style')")
        await connection.query('INSERT INTO `聚水潭销售` (`商品编码`,`款式编码`,`日期`,`渠道`,`销售数量`) VALUES ?', [[
          ['001-red-S', '001', yesterday, '抖音', 7], ['001-red-S', '001', yesterday, ' 拼多多 ', 3],
          ['001-red-S', '001', yesterday, '非淘宝', 2], ['001-blue-M', '001', yesterday, '天猫', 4],
          [' 001-blue-M ', ' 001 ', yesterday, '小红书', 1], ['not-in-inventory', '001', yesterday, '视频号', 2],
          ['001-red-s', '001', yesterday, '抖音', 1],
          ['001-red-S', '001', yesterday, ' 淘宝 ', 1000], ['001-red-S', '001', yesterday, ' 淘宝-吵吵家 ', 900],
          ['001-red-S', '001', shift(-1), '抖音', 800], ['001-red-S', '001', shift(1), '拼多多', 700],
          ['001-red-S', '001', yesterday, null, 600], ['001-red-S', '001', yesterday, '  ', 500],
          ['case-upper', 'A', yesterday, '抖音', 0], ['case-lower', 'a', yesterday, '拼多多', -5],
          ['blank-style', null, yesterday, '小红书', 6], ['missing-style', null, yesterday, '抖音', null],
          ['exact_%', 'codes_%', yesterday, '抖音', '9007199254740993'],
        ]])
        try {
          const spu = await readInventoryDetails(parseInventoryDetailQuery({}), connection)
          const sku = await readInventoryDetails(parseInventoryDetailQuery({ mode: 'sku' }), connection)
          assert.equal(spu.otherSalesDate, yesterday); assert.equal(sku.otherSalesDate, yesterday)
          assert.equal(spu.rows.find(row => row.styleCode === '001').otherSales, '20', 'aggregate the style once without inventory SKU fanout')
          assert.equal(sku.rows.find(row => row.sku === '001-red-S').otherSales, '12', 'exclude Taobao stores, other days, empty channels and different-case SKU codes')
          assert.equal(sku.rows.find(row => row.sku === '001-blue-M').otherSales, '5')
          assert.equal(sku.rows.find(row => row.sku === 'blank-style').otherSales, '6', 'SKU matching does not require a sales style')
          assert.equal(sku.rows.find(row => row.sku === 'missing-style').otherSales, null, 'never substitute inventory all-channel yesterday quantities')
          for (const result of [spu, sku]) {
            assert.equal(result.rows.find(row => row.styleCode === 'A').otherSales, '0')
            assert.equal(result.rows.find(row => row.styleCode === 'a').otherSales, '-5')
            assert.equal(result.rows.find(row => row.styleCode === 'codes_%').otherSales, '9007199254740993')
            assert.ok(result.sortableKeys.includes('otherSales'))
            assert.ok(result.notes.otherSales.includes(yesterday))
          }
          for (const mode of ['spu', 'sku']) {
            const desc = await readInventoryDetails(parseInventoryDetailQuery({ mode, sort: 'otherSales', order: 'descending' }), connection)
            const asc = await readInventoryDetails(parseInventoryDetailQuery({ mode, sort: 'otherSales', order: 'ascending' }), connection)
            assert.equal(desc.rows[0].otherSales, '9007199254740993'); assert.equal(asc.rows[0].otherSales, '-5')
            if (mode === 'sku') { assert.equal(desc.rows.at(-1).otherSales, null); assert.equal(asc.rows.at(-1).otherSales, null) }
            const filtered = await readInventoryDetails(parseInventoryDetailQuery({ mode, category: 'T恤', search: '001', sort: 'otherSales', order: 'descending' }), connection)
            assert.equal(filtered.total, mode === 'spu' ? 1 : 2)
            assert.deepEqual(filtered.rows.map(row => row.otherSales), mode === 'spu' ? ['20'] : ['12', '5'])
          }
          await connection.query('INSERT INTO `商品库存` (`商品编码`,`款式编码`) VALUES ?', [Array.from({ length: 25 }, (_, i) => ['other-page-' + i, 'other-page-' + i])])
          await connection.query('INSERT INTO `聚水潭销售` (`商品编码`,`款式编码`,`日期`,`渠道`,`销售数量`) VALUES ?',
            [Array.from({ length: 25 }, (_, i) => ['other-page-' + i, 'other-page-' + i, yesterday, '抖音', i])])
          for (const mode of ['spu', 'sku']) {
            const first = await readInventoryDetails(parseInventoryDetailQuery({ mode, search: 'other-page-', sort: 'otherSales', order: 'descending' }), connection)
            const second = await readInventoryDetails(parseInventoryDetailQuery({ mode, search: 'other-page-', sort: 'otherSales', order: 'descending', page: '2' }), connection)
            assert.equal(first.rows[0].otherSales, '24'); assert.equal(first.rows.at(-1).otherSales, '5')
            assert.equal(second.rows[0].otherSales, '4'); assert.equal(second.rows.at(-1).otherSales, '0')
          }
        } finally {
          await connection.query('DELETE FROM `聚水潭销售`')
          await connection.query("DELETE FROM `商品库存` WHERE `商品编码` LIKE 'other-page-%'")
          await connection.query("UPDATE `商品库存` SET `昨天销量`=NULL WHERE `商品编码` IN ('001-red-S','missing-style')")
        }
      })
      await t.test('return rates divide summed returned units by summed sold units across imported dates and channels', async () => {
        const codes = ['rate-zero', 'rate-no-returns', 'rate-null-sales', 'rate-one-third', 'rate-negative']
        await connection.query('INSERT INTO `商品库存` (`商品编码`,`款式编码`) VALUES ?', [codes.map(code => [code, code])])
        await connection.query('INSERT INTO `聚水潭销售` (`商品编码`,`款式编码`,`日期`,`渠道`,`销售数量`,`退货数量`,`净销量`) VALUES ?', [[
          ['001-red-S', '001', '2020-01-01', '淘宝', 10, 1, 9],
          ['001-blue-M', '001', '2026-12-03', '抖音', 30, 9, 21],
          [' 001-red-S ', ' 001 ', '2027-01-01', '拼多多', 5, 1, 4],
          ['001-red-s', '001', '2027-01-01', '淘宝-店铺', 5, 1, 4],
          ['not-in-inventory', '001', '2027-01-01', '小红书', 10, 3, 7],
          ['case-upper', 'A', '2026-12-03', '淘宝', 10, 0, 10],
          ['case-lower', 'a', '2026-12-03', '抖音', 2, 3, -1],
          ['exact_%', 'codes_%', '2026-12-03', '淘宝', '9007199254740993', '4503599627370497', 0],
          ['blank-style', null, '2026-12-03', '淘宝', 3, 1, 2],
          ['rate-zero', 'rate-zero', '2026-12-03', '淘宝', 0, 3, -3],
          ['rate-no-returns', 'rate-no-returns', '2026-12-03', '淘宝', 10, null, 10],
          ['rate-null-sales', 'rate-null-sales', '2026-12-03', '淘宝', null, 2, null],
          ['rate-one-third', 'rate-one-third', '2026-12-03', '淘宝', 3, 1, 2],
          ['rate-negative', 'rate-negative', '2026-12-03', '淘宝', 10, -1, 11],
        ]])
        try {
          const spu = await readInventoryDetails(parseInventoryDetailQuery({}), connection)
          const sku = await readInventoryDetails(parseInventoryDetailQuery({ mode: 'sku' }), connection)
          assert.equal(spu.rows.find(row => row.styleCode === '001').returnRate, .25, 'sum 15 returns / 60 sales instead of averaging row percentages or multiplying by inventory SKUs')
          assert.equal(sku.rows.find(row => row.sku === '001-red-S').returnRate, .133333333333, 'SKU preserves exact case, trimmed codes and historical channel rows')
          assert.equal(sku.rows.find(row => row.sku === '001-blue-M').returnRate, .3)
          assert.equal(sku.rows.find(row => row.sku === 'blank-style').returnRate, .333333333333)
          for (const result of [spu, sku]) {
            assert.equal(result.rows.find(row => row.styleCode === 'A').returnRate, 0)
            assert.equal(result.rows.find(row => row.styleCode === 'a').returnRate, 1.5, 'retain ratios above 100 percent')
            assert.equal(result.rows.find(row => row.styleCode === 'codes_%').returnRate, .5)
            assert.equal(result.rows.find(row => row.styleCode === 'rate-zero').returnRate, null)
            assert.equal(result.rows.find(row => row.styleCode === 'rate-no-returns').returnRate, null)
            assert.equal(result.rows.find(row => row.styleCode === 'rate-null-sales').returnRate, null)
            assert.equal(result.rows.find(row => row.styleCode === 'rate-negative').returnRate, -.1)
            assert.match(result.notes.returnRate, /全部已导入日期和渠道/)
          }
          for (const mode of ['spu', 'sku']) {
            const desc = await readInventoryDetails(parseInventoryDetailQuery({ mode, sort: 'returnRate', order: 'descending' }), connection)
            const asc = await readInventoryDetails(parseInventoryDetailQuery({ mode, sort: 'returnRate', order: 'ascending' }), connection)
            assert.equal(desc.rows[0].returnRate, 1.5); assert.equal(asc.rows[0].returnRate, -.1)
            assert.equal(desc.rows.at(-1).returnRate, null); assert.equal(asc.rows.at(-1).returnRate, null)
            const filtered = await readInventoryDetails(parseInventoryDetailQuery({ mode, category: 'T恤', sort: 'returnRate', order: 'descending' }), connection)
            assert.deepEqual(filtered.rows.map(row => row.returnRate), mode === 'spu' ? [.25] : [.3, .133333333333])
          }
        } finally {
          await connection.query('DELETE FROM `聚水潭销售`')
          await connection.query('DELETE FROM `商品库存` WHERE `商品编码` IN (?)', [codes])
        }
      })
      await connection.query('INSERT INTO `聚水潭销售` (`商品编码`,`款式编码`,`日期`,`渠道`,`销售数量`,`净销量`) VALUES ?', [[
        ['001-red-S', '001', '2026-12-01', '淘宝', 7, 6], ['001-blue-M', '001', '2026-12-02', '淘宝-吵吵家', 28, 22],
        ['case-upper', 'A', '2026-12-02', '淘宝', 350, 350],
      ]])
      await t.test('SKU shows all codes and retains missing styles, zero and negative inventory', async () => {
        const result = await readInventoryDetails(parseInventoryDetailQuery({ mode: 'sku' }), connection)
        assert.equal(result.total, 7)
        const row = result.rows.find(row => row.sku === '001-blue-M')
        assert.equal(row.styleCode, '001'); assert.equal(row.color, '蓝'); assert.equal(row.size, 'M')
        assert.equal(row.actualStock, '-2'); assert.equal(row.actualDays, -2 / (28 / 7))
        assert.equal(result.rows.find(row => row.sku === 'case-upper').actualStock, '0')
        assert.equal(result.rows.find(row => row.sku === 'missing-style').styleCode, null)
        assert.equal(result.rows.find(row => row.sku === 'blank-style').styleCode, null)
      })
      await t.test('filters search exact escaped characters, group before filtering and sort numerically', async () => {
        const find = query => readInventoryDetails(parseInventoryDetailQuery(query), connection)
        const spu = await find({ search: '001' })
        assert.equal(spu.total, 1); assert.equal(spu.rows[0].actualStock, '8')
        assert.equal((await find({ mode: 'sku', search: 'red-S' })).rows[0].color, '红')
        assert.equal((await find({ mode: 'sku', search: '%' })).total, 1)
        assert.equal((await find({ mode: 'sku', search: "' OR 1=1 --" })).total, 0)
        const category = await find({ category: 'T恤' }); assert.equal(category.total, 1)
        assert.equal(category.summary.theoreticalStock, '16.2500')
        assert.equal((await find({ mode: 'sku', sort: 'actualStock', order: 'descending' })).rows[0].sku, 'exact_%')
        assert.equal((await find({ page: '999' })).page, 1)
      })
      await t.test('all active filters scope both rows and all summary values before pagination', async () => {
        const find = query => readInventoryDetails(parseInventoryDetailQuery(query), connection)
        const level = await find({ level: '热卖款' })
        assert.deepEqual(level.rows.map(row => row.styleCode), ['A'])
        assert.equal(level.summary.replenishmentUnits, '1000.0000'); assert.equal(level.summary.promotionSpend, '10.01')
        const selected = await find({ category: 'T恤', season: '冬季', arrivalFrom: '2026-10-01', arrivalTo: '2026-10-31', stockStatus: 'shortage' })
        assert.equal(selected.total, 1); assert.equal(selected.summary.styleCount, 1)
        assert.equal(selected.summary.outOfStockStyles, 1); assert.equal(selected.summary.replenishmentUnits, '32.0000')
        assert.equal(selected.summary.theoreticalStock, '16.2500'); assert.equal(selected.summary.promotionSpend, '3.60')
        assert.equal(selected.summary.orderStyles, 1, 'gross tier and net daily demand determine replenishment independently of imported recommendations')
        assert.equal((await find({ season: '冬季', level: '爆款' })).total, 0)
        assert.equal((await find({ arrivalFrom: '2027-01-01' })).total, 0)
        assert.equal((await find({ sort: 'actualStock', order: 'descending' })).rows[0].styleCode, 'codes_%')
        await connection.query('INSERT INTO `商品库存` (`商品编码`,`款式编码`,`实际库存数`,`建议采购数`) VALUES ?',
          [Array.from({ length: 25 }, (_, i) => ['summary-' + i, 'summary-' + String(i).padStart(2, '0'), i, 1])])
        const first = await find({ search: 'summary-' }), second = await find({ search: 'summary-', page: '2' })
        assert.equal(first.rows.length, 20); assert.equal(second.rows.length, 5)
        assert.deepEqual(first.summary, second.summary)
        assert.equal(first.summary.outOfStockStyles, 25); assert.equal(first.summary.theoreticalStock, '300.0000')
        assert.equal(first.summary.replenishmentUnits, null, 'missing matched sales must not use imported suggested purchasing as safety need')
        await connection.query("DELETE FROM `商品库存` WHERE `商品编码` LIKE 'summary-%'")
      })
      await t.test('pagination includes each SKU exactly once', async () => {
        await connection.query('INSERT INTO `商品库存` (`商品编码`,`款式编码`) VALUES ?',
          [Array.from({ length: 23 }, (_, i) => ['pagination-' + String(i).padStart(2, '0'), 'one-style'])])
        const first = await readInventoryDetails(parseInventoryDetailQuery({ mode: 'sku' }), connection)
        const second = await readInventoryDetails(parseInventoryDetailQuery({ mode: 'sku', page: '2' }), connection)
        assert.equal(first.total, 30); assert.equal(first.rows.length, 20); assert.equal(second.rows.length, 10)
        assert.equal(new Set([...first.rows, ...second.rows].map(row => row.sku)).size, 30)
        assert.equal((await readInventoryDetails(parseInventoryDetailQuery({ search: 'one-style' }), connection)).total, 1)
      })
      await t.test('HTTP details require an active login and reject unsupported query values', async () => {
        database.query = connection.query.bind(connection)
        database.getConnection = async () => ({ query: connection.query.bind(connection), execute: connection.execute.bind(connection), beginTransaction: connection.beginTransaction.bind(connection),
          commit: connection.commit.bind(connection), rollback: connection.rollback.bind(connection), release() {} })
        database.execute = async (sql, values) => sql.includes('FROM users')
          ? [[{ is_active: values[0] === 'disabled' ? 0 : 1, session_version: 0, role: 'admin' }], []] : connection.execute(sql, values)
        const app = express()
        app.use(express.json())
        app.use((request, _response, next) => { request.session = { userId: request.get('X-Test-User') }; next() })
        app.use('/inventory', createInventoryRouter())
        server = await new Promise(resolve => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); })
        const base = 'http://127.0.0.1:' + server.address().port + '/inventory/details'
        assert.equal((await fetch(base)).status, 401)
        assert.equal((await fetch(base, { headers: { 'X-Test-User': 'disabled' } })).status, 401)
        assert.equal((await fetch(base + '?mode=wrong', { headers: { 'X-Test-User': 'test-active' } })).status, 400)
        const response = await fetch(base + '?mode=spu', { headers: { 'X-Test-User': 'test-active', Origin: config.allowedOrigins[0] } })
        assert.equal(response.status, 200)
        const initial = await response.json()
        assert.equal(initial.mode, 'spu'); assert.equal(initial.summary.promotionSpend, '19.21')
        assert.equal((await fetch(base + '?basis=invalid', { headers: { 'X-Test-User': 'test-active' } })).status, 400)
        const fetchBasis = async basis => (await fetch(base + '?mode=spu&basis=' + basis, { headers: { 'X-Test-User': 'test-active' } })).json()
        const promotion = await fetchBasis('promotion')
        assert.equal(promotion.basis, 'promotion')
        assert.equal(promotion.rows.find(row => row.styleCode === 'A').safeDays, 30)
        assert.equal(promotion.rows.find(row => row.styleCode === '001').safeDays, 18)
        assert.equal(promotion.rows.find(row => row.styleCode === '001').safetyDemand, 72)
        assert.equal(Number(promotion.summary.replenishmentUnits), 1556)
        for (const [field, value] of [['minimumOrder', 0], ['orderQuantity', 24], ['remark', '复查尺码']]) {
          const save = await fetch(base.replace('/details', '/order-entry'), { method: 'PATCH',
            headers: { 'X-Test-User': '1', Origin: config.allowedOrigins[0], 'Content-Type': 'application/json' },
            body: JSON.stringify({ styleCode: '001', field, previous: null, value }) })
          assert.equal(save.status, 200)
        }
        for (const basis of ['daily', 'promotion']) {
          const savedRow = (await fetchBasis(basis)).rows.find(row => row.styleCode === '001')
          assert.equal(savedRow.minimumOrder, '0'); assert.equal(String(savedRow.orderQuantity), '24'); assert.equal(savedRow.remark, '复查尺码')
        }
        assert.deepEqual((await fetchBasis('daily')).summary, initial.summary, 'returning to daily must preserve its separate cached result')
        await connection.query('INSERT INTO `聚水潭销售` (`商品编码`,`款式编码`,`日期`,`渠道`,`销售数量`) VALUES (?,?,?,?,?)',
          ['001-blue-M', '001', inventoryYesterday(), '抖音', 13])
        notifyJushuitanSalesImported()
        const changedOther = await (await fetch(base + '?mode=spu', { headers: { 'X-Test-User': 'test-active' } })).json()
        assert.equal(changedOther.rows.find(row => row.styleCode === '001').otherSales, '13', 'sales imports immediately invalidate other-channel quantities in the SPU snapshot')
        assert.deepEqual(changedOther.summary, initial.summary, 'other-channel sales must not change Taobao replenishment')
        const changedOtherSku = await (await fetch(base + '?mode=sku&sort=otherSales&order=descending', { headers: { 'X-Test-User': 'test-active' } })).json()
        assert.equal(changedOtherSku.rows[0].sku, '001-blue-M'); assert.equal(changedOtherSku.rows[0].otherSales, '13')
        await connection.query("UPDATE `聚水潭销售` SET `退货数量`=6 WHERE `商品编码`='001-blue-M' AND `渠道`='淘宝-吵吵家'")
        notifyJushuitanSalesImported()
        const changedReturns = await (await fetch(base + '?mode=spu', { headers: { 'X-Test-User': 'test-active' } })).json()
        assert.equal(changedReturns.rows.find(row => row.styleCode === '001').returnRate, .125, 'aggregate all imported sales: 6 / (35 Taobao + 13 other)')
        assert.deepEqual(changedReturns.summary, initial.summary, 'return ratio changes cannot deduct imported net daily sales again')
        const skuReturns = await (await fetch(base + '?mode=sku&sort=returnRate&order=descending', { headers: { 'X-Test-User': 'test-active' } })).json()
        assert.equal(skuReturns.rows[0].sku, '001-blue-M'); assert.equal(skuReturns.rows[0].returnRate, .146341463415)
        await connection.query("INSERT INTO `聚水潭销售` (`商品编码`,`款式编码`,`日期`,`渠道`,`净销量`) VALUES ('001-red-S','001','2026-12-04','淘宝',7)")
        notifyJushuitanSalesImported()
        const updatedSales = await (await fetch(base + '?mode=spu', { headers: { 'X-Test-User': 'test-active' } })).json()
        assert.equal(updatedSales.rows.find(row => row.styleCode === '001').totalSales, '35', 'new sales invalidate the current SPU snapshot immediately')
        assert.equal(initial.rows.find(row => row.styleCode === '001').dailySales, 4)
        assert.equal(updatedSales.rows.find(row => row.styleCode === '001').dailySales, 5)
        const updatedPromotion = await fetchBasis('promotion')
        assert.equal(updatedPromotion.rows.find(row => row.styleCode === '001').dailySales, 5)
        assert.equal(updatedPromotion.rows.find(row => row.styleCode === '001').replenishmentUnits, 74, 'sales imports must invalidate the promotion cache as well as daily')
        assert.equal(updatedSales.rows.find(row => row.styleCode === '001').level, '平销款')
        assert.equal(initial.rows.find(row => row.styleCode === '001').level, '平销款')
        assert.equal(Number(updatedSales.summary.replenishmentUnits), Number(initial.summary.replenishmentUnits) + 12)
        await connection.query("UPDATE `参谋数据` SET `下单件数`=60 WHERE `商品ID`='p001' AND `统计日期`='2026-12-02'")
        notifyOperationsImported()
        const changedOrders = await (await fetch(base + '?mode=spu', { headers: { 'X-Test-User': 'test-active' } })).json()
        assert.deepEqual(changedOrders.rows.find(row => row.styleCode === '001').trend, [0, 0, 0, 7, 28, 0, 0])
        assert.equal(changedOrders.rows.find(row => row.styleCode === '001').taobaoSales, 35)
        assert.deepEqual(changedOrders.summary, updatedSales.summary, 'advisor order changes must not alter Jushuitan sales based replenishment or spend')
        await connection.query("UPDATE `聚水潭销售` SET `销售数量`=12 WHERE `商品编码`='001-red-S' AND `日期`='2026-12-04'")
        notifyJushuitanSalesImported()
        const changedTrend = await (await fetch(base + '?mode=spu', { headers: { 'X-Test-User': 'test-active' } })).json()
        assert.deepEqual(changedTrend.rows.find(row => row.styleCode === '001').trend, [0, 0, 0, 7, 28, 0, 12])
        assert.equal(changedTrend.rows.find(row => row.styleCode === '001').taobaoSales, 47)
        assert.equal(changedTrend.rows.find(row => row.styleCode === '001').totalSales, '35')
        assert.equal(changedTrend.rows.find(row => row.styleCode === '001').replenishmentUnits, 44)
        assert.equal(changedTrend.rows.find(row => row.styleCode === '001').dailySales, 5)
        assert.deepEqual(changedTrend.summary, updatedSales.summary, 'gross sales updates within the same tier must not change net daily demand')
        await connection.query("UPDATE `推广数据` SET `花费`=20 WHERE `商品ID`='pA'")
        notifyTaobaoSourceChanged()
        const updated = await (await fetch(base + '?mode=spu', { headers: { 'X-Test-User': 'test-active' } })).json()
        assert.equal(updated.summary.promotionSpend, '29.20', 'promotion uploads must invalidate the computed snapshot')
        await connection.query("UPDATE `商品库存` SET `实际库存数`=100 WHERE `商品编码`='case-upper'")
        notifyInventoryImported()
        const changed = await (await fetch(base + '?mode=spu&level=热卖款', { headers: { 'X-Test-User': 'test-active' } })).json()
        assert.equal(changed.summary.replenishmentUnits, '900.0000', 'new inventory must recalculate the need before serving a cached filter')
        for (const method of ['GET', 'POST']) assert.equal((await fetch(base.replace('/details', '/sync'), { method, headers: { 'X-Test-User': 'test-active' } })).status, 404)
      })
    } finally {
      if (server) await new Promise(resolve => server.close(resolve))
      Object.assign(database, original)
      if (temporary) await connection.query('DROP TEMPORARY TABLE IF EXISTS `商品库存`')
      await connection.query('DROP TEMPORARY TABLE IF EXISTS `参谋数据`, `SPU明细`, `推广数据`, `聚水潭销售`')
      await connection.query('DROP TEMPORARY TABLE IF EXISTS `库存下单填写`')
      connection.release()
    }
  })
