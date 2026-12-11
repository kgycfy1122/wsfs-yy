import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createConnection } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { loadTaobaoGalleryRows } from '../dist/taobao-gallery-data.js'
import { buildTaobaoProducts } from '../dist/taobao-data.js'
import { loadTaobaoPromotionPlans } from '../dist/taobao-promotion-plans.js'
import { readTestMigration } from './current-schema-helpers.mjs'

test('gallery uses the information registry, matches metrics by exact ID, and handles full launch windows and metadata-only products', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1',
}, async (t) => {
  const schema = 'operations_gallery_test_' + randomUUID().replaceAll('-', '')
  assert.match(schema, /^operations_gallery_test_[a-f0-9]{32}$/)
  const connection = await createConnection({ host: config.database.host, port: config.database.port,
    user: config.database.user, password: config.database.password, charset: 'utf8mb4' })
  let created = false
  const read = async () => {
    const source = await loadTaobaoGalleryRows(connection)
    return { source, products: buildTaobaoProducts(source.rows, source.promotions, source.asOf) }
  }
  try {
    await connection.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    created = true
    await connection.query('USE `' + schema + '`')
    for (const file of ['014_create_promotion_table.sql', '016_add_promotion_updated_at.sql',
      '017_create_operations_main_table.sql', '085_create_operations_product_info.sql', '087_add_operations_product_designer.sql', '088_add_operations_product_cooperation_level.sql']) {
      await connection.query(await readTestMigration(new URL('../migrations/' + file, import.meta.url)))
    }
    await t.test('all ten fields display without any advisor data or legacy metadata tables', async () => {
      await connection.query('INSERT INTO `运营商品信息` (`商品ID`,`货号`,`上新日期`,`季节`,`图片`,`淘宝类目`,`SPU运营状态`,`一口价`) VALUES ?', [[
        ['001', 'INFO-001', '2026-09-01', '冬季', 'https://example.com/first.jpg', '毛衣', '主推', 199.9],
        ['002', null, null, null, null, null, null, null],
        ['003', 'FUTURE', '2026-12-20', '春季', 'javascript:alert(1)', '衬衫', '待上新', 0],
        ['005', 'PROMOTION-ONLY', null, null, null, null, null, null],
        ['006', 'CURRENT', '2026-11-24', null, null, null, null, null],
        ['007', 'INFO-001', null, null, null, null, null, null],
        ['1', 'DIFFERENT-ID', null, null, null, null, null, null],
      ]])
      await connection.query("UPDATE `运营商品信息` SET `设计师`='于琪',`合作级别`='主推' WHERE `商品ID`='001'")
      const { source, products } = await read()
      assert.equal(source.asOf, null)
      assert.equal(products.length, 7)
      const first = products.find(product => product.id === '001')
      assert.equal(first.productNo, 'INFO-001')
      assert.equal(first.designer, '于琪')
      assert.equal(first.cooperationLevel, '主推')
      assert.equal(first.operation.cooperationLevel, '主推')
      assert.equal(products.find(product => product.id === '1').cooperationLevel, null)
      assert.equal(products.find(product => product.id === '1').designer, null, 'exact ID, not style or numeric ID matching')
      assert.equal(first.arrivalDate, '2026-09-01')
      assert.equal(first.season, '冬季')
      assert.equal(first.imageUrl, 'https://example.com/first.jpg')
      assert.equal(first.category, '毛衣')
      assert.equal(first.spuOperationStatus, '主推')
      assert.equal(first.fixedPrice, 199.9)
      assert.equal(first.sales.d7.revenue, null)
      assert.equal(first.operation.statisticalInterval, null)
      assert.equal(products.find(product => product.id === '003').imageUrl, null)
      assert.equal(products.find(product => product.id === '003').fixedPrice, 0)
    })
    await connection.query('INSERT INTO `参谋数据` (`商品ID`,`统计日期`,`商品名称`,`货号`,`支付金额`,`支付件数`) VALUES ?', [[
      ['001', '2026-08-31', '商品', 'WRONG', 99999, 1],
      ['001', '2026-09-01', '商品', 'WRONG', 100, 1],
      ['001', '2026-09-07', '商品', 'WRONG', 200, 2],
      ['001', '2026-09-08', '商品', 'WRONG', 300, 3],
      ['001', '2026-09-30', '商品', 'WRONG', 400, 4],
      ['001', '2026-10-01', '商品', 'WRONG', 999, 9],
      ['001', '2026-11-20', '商品', 'WRONG', 50, 5],
      ['001', '2026-11-26', '商品', 'WRONG', 60, 6],
      ['002', '2026-11-26', '空资料', 'NO-FALLBACK', 0, 0],
      ['006', '2026-11-24', '新商品', 'NO-FALLBACK', 6, 1],
      ['006', '2026-11-26', '新商品', 'NO-FALLBACK', 7, 1],
      ['999', '2026-11-26', '未登记商品', 'ORPHAN', 50000, 500],
    ]])
    await connection.query('INSERT INTO `推广数据` (`商品ID`,`日期`,`场景名字`,`计划名字`,`花费`,`直接成交金额`,`总成交金额`) VALUES ?', [[
      ['001', '2026-08-31', '人群推广', '人群测款', 999, 1, 1],
      ['001', '2026-09-01', '人群推广', '人群测款', 10, 20, 30],
      ['001', '2026-09-07', '人群推广', '人群测款', 20, 40, 60],
      ['001', '2026-09-08', '人群推广', '人群测款', 30, 60, 90],
      ['001', '2026-09-30', '人群推广', '人群测款', 40, 80, 120],
      ['001', '2026-09-01', '人群推广', '另一计划', 3, 6, 9],
      ['001', '2026-09-07', '人群推广', '另一计划', 4, 8, 12],
      ['001', '2026-08-31', '关键词推广', '关键词动销', 999, 1, 1],
      ['001', '2026-09-01', '关键词推广', '关键词动销', 1, 2, 3],
      ['001', '2026-09-07', '关键词推广', '关键词动销', 2, 4, 6],
      ['001', '2026-09-08', '关键词推广', '关键词动销', 4, 8, 12],
      ['001', '2026-09-30', '关键词推广', '关键词动销', 8, 16, 24],
      ['001', '2026-10-01', '关键词推广', '关键词动销', 999, 1, 1],
      ['001', '2026-10-01', '人群推广', '人群测款', 999, 1, 1],
      ['001', '2026-11-26', '人群推广', '人群主推', 5, 10, 15],
      ['001', '2026-11-26', '关键词推广', '关键词动销', 2, 4, 6],
      ['005', '2026-11-26', '人群推广', '人群主推', 8, 16, 24],
      ['999', '2026-11-26', '人群推广', '人群主推', 9999, 9999, 9999],
    ]])
    await t.test('only registered IDs appear and blank registry fields never borrow advisor values', async () => {
      const { source, products } = await read()
      assert.equal(source.asOf, '2026-11-26')
      assert.deepEqual(products.map(product => product.id), ['001', '002', '003', '005', '006', '007', '1'])
      assert.ok(!source.promotions.some(row => row.id === '999'))
      assert.equal(products.find(product => product.id === '002').productNo, null)
      assert.equal(products.find(product => product.id === '002').sales.d7.revenue, 0)
      assert.equal(products.find(product => product.id === '1').sales.d7.revenue, null)
      assert.equal(products.find(product => product.id === '005').sales.d7.revenue, null)
      assert.equal(products.find(product => product.id === '005').promotions.d7.crowd.spend, 8)
      assert.equal(products.find(product => product.id === '007').sales.d7.revenue, null)
    })
    await t.test('launch windows include day 1, day 7, and day 30 without recent-window double counting', async () => {
      const { products } = await read()
      const first = products.find(product => product.id === '001')
      assert.equal(first.sales.d7.revenue, 110)
      assert.equal(first.sales.d30.revenue, 110)
      assert.equal(first.sales.new7.revenue, 300)
      assert.equal(first.sales.new30.revenue, 1000)
      assert.equal(first.sales.new7.quantity, 3)
      assert.equal(first.sales.new30.quantity, 10)
      assert.equal(first.sales.d7.promotionCost, 7)
      assert.equal(first.sales.new7.promotionCost, 40)
      assert.equal(first.sales.new30.promotionCost, 122)
      assert.equal(first.sales.new7.promotionTotalRevenue, 120)
      assert.equal(first.salesPromotions.new7.crowd.spend, 37)
      assert.equal(first.salesPromotions.new7.keyword.spend, 3)
      assert.equal(first.salesPromotions.new30.crowd.spend, 107)
      assert.equal(first.salesPromotions.new30.keyword.spend, 15)
      assert.equal(first.promotions.d7.crowd.spend, 5)
      assert.equal(first.promotions.d7.keyword.spend, 2)
      assert.equal(products.find(product => product.id === '006').sales.new7.revenue, 13)
      assert.equal(products.find(product => product.id === '003').sales.new7.revenue, null)
    })
    await t.test('more than two batches preserve complete recent and launch sums without duplication', async () => {
      const ids = Array.from({ length: 405 }, (_, index) => String(800000 + index))
      await connection.query('INSERT INTO `运营商品信息` (`商品ID`,`上新日期`) VALUES ?', [ids.map(id => [id, '2026-11-20'])])
      await connection.query('INSERT INTO `参谋数据` (`商品ID`,`统计日期`,`支付金额`,`支付件数`) VALUES ?', [ids.flatMap(id => [
        [id, '2026-11-20', '1.01', 1], [id, '2026-11-26', '2.02', 2],
      ])])
      const promoted = [ids[0], ids[199], ids[200], ids[399], ids[404]]
      await connection.query('INSERT INTO `推广数据` (`商品ID`,`日期`,`场景名字`,`计划名字`,`花费`) VALUES ?', [promoted.map(id => [id, '2026-11-26', '人群推广', '批次边界', '0.50'])])
      const { products } = await read()
      for (const id of ids) {
        const matches = products.filter(product => product.id === id)
        assert.equal(matches.length, 1)
        assert.equal(matches[0].sales.d7.revenue, 3.03)
        assert.equal(matches[0].sales.new7.revenue, 3.03)
        assert.equal(matches[0].sales.new30.quantity, 3)
        assert.equal(matches[0].sales.new7.promotionCost, promoted.includes(id) ? 0.5 : null)
      }
      assert.equal(products.length, ids.length + 7)
    })
    await t.test('raw plan metrics preserve plan and channel boundaries and the exact 7/15 day windows', async () => {
      await connection.query('INSERT INTO `运营商品信息` (`商品ID`) VALUES ?', [[['900001'], ['900002'], ['900003']]])
      await connection.query('INSERT INTO `推广数据` (`商品ID`,`日期`,`场景名字`,`计划名字`,`花费`,`总成交金额`,`总购物车数`) VALUES ?', [[
        ['900001', '2026-11-11', '人群推广', '共用主推', 1000, 10000, 100],
        ['900001', '2026-11-12', '人群推广', '共用主推', 1, 10, 1],
        ['900001', '2026-11-19', '人群推广', '共用主推', 2, 20, 2],
        ['900001', '2026-11-20', '人群推广', '共用主推', 3, 30, 3],
        ['900001', '2026-11-26', '人群推广', '共用主推', 20, 120, 4],
        ['900001', '2026-11-26', '人群推广', '另一个动销', 80, 80, 16],
        ['900001', '2026-11-26', '关键词推广', '共用主推', 5, 50, 1],
        ['900001', '2026-11-26', '其他场景', '共用主推', 9999, 99999, 999],
        ['900001', '2026-11-27', '人群推广', '共用主推', 999, 9999, 99],
        ['900002', '2026-11-26', '人群推广', '另一个主推', 70, 700, 7],
        ['900003', '2026-11-11', '人群推广', '过期主推', 1000, 10000, 100],
      ]])
      const { products } = await read()
      const product = products.find(p => p.id === '900001')
      const main = product.promotionPlans.find(p => p.channel === 'crowd' && p.name === '共用主推')
      assert.deepEqual(main.metrics.yesterday, { spend: 20, revenue: null, totalRevenue: 120, carts: 4, clicks: null, impressions: null, recordCount: 1 })
      assert.deepEqual(main.metrics.d7, { spend: 23, revenue: null, totalRevenue: 150, carts: 7, clicks: null, impressions: null, recordCount: 2 })
      assert.deepEqual(main.metrics.d15, { spend: 26, revenue: null, totalRevenue: 180, carts: 10, clicks: null, impressions: null, recordCount: 4 })
      assert.equal(main.metrics.d30.spend, 1026)
      assert.equal(product.promotionPlans.length, 3)
      assert.equal(product.promotionPlans.find(p => p.channel === 'keyword').metrics.yesterday.spend, 5)
      assert.equal(product.promotionPlans.find(p => p.name === '另一个动销').metrics.yesterday.spend, 80)
      assert.equal(product.promotions.yesterday.crowd.spend, 100, 'per-product channel totals remain unchanged')
      assert.equal(products.find(p => p.id === '900002').promotionPlans[0].metrics.yesterday.spend, 70)
      const older = products.find(p => p.id === '900003').promotionPlans
      assert.equal(older.length, 1)
      assert.equal(older[0].metrics.d30.spend, 1000)
      assert.equal(older[0].metrics.d15.recordCount, 0)
      assert.deepEqual(products.find(p => p.id === '1').promotionPlans, [], 'exact IDs must not borrow another product plan')
    })
    await t.test('raw plans retain launch day 1/7/30, exclude prelaunch/day31/future and preserve clicks, zero and null', async () => {
      await connection.query('INSERT INTO `运营商品信息` (`商品ID`,`上新日期`) VALUES ?', [[['910001', '2026-10-01'], ['910002', '2026-12-20']]])
      await connection.query('INSERT INTO `推广数据` (`商品ID`,`日期`,`场景名字`,`计划名字`,`花费`,`直接成交金额`,`总成交金额`,`总购物车数`,`点击量`,`展现量`) VALUES ?', [[
        ['910001', '2026-09-30', '人群推广', '主推', 999, 1, 1, 1, 1, 1],
        ['910001', '2026-10-01', '人群推广', '主推', 1, 2, 3, 4, 5, 6],
        ['910001', '2026-10-07', '人群推广', '主推', 7, 14, 21, 28, 35, 42],
        ['910001', '2026-10-08', '人群推广', '主推', 8, 16, 24, 32, 40, 48],
        ['910001', '2026-10-30', '人群推广', '主推', 30, 60, 90, 120, 150, 180],
        ['910001', '2026-10-31', '人群推广', '主推', 999, 1, 1, 1, 1, 1],
        ['910001', '2026-10-01', '关键词推广', '主推', 0, 0, 0, 0, 0, 0],
        ['910001', '2026-10-01', '人群推广', '空值动销', null, null, null, null, null, null],
        ['910002', '2026-12-20', '人群推广', '主推', 999, 1, 1, 1, 1, 1],
      ]])
      const plans = await loadTaobaoPromotionPlans(connection, '2026-12-06', ['910001', '910002'])
      const main = plans.get('910001').find(plan => plan.channel === 'crowd' && plan.name === '主推')
      assert.deepEqual(main.metrics.new7, { spend: 8, revenue: 16, totalRevenue: 24, carts: 32, clicks: 40, impressions: 48, recordCount: 2 })
      assert.deepEqual(main.metrics.new30, { spend: 46, revenue: 92, totalRevenue: 138, carts: 184, clicks: 230, impressions: 276, recordCount: 4 })
      assert.equal(main.metrics.d30.recordCount, 0)
      const keyword = plans.get('910001').find(plan => plan.channel === 'keyword')
      assert.equal(keyword.metrics.new7.spend, 0)
      assert.equal(keyword.metrics.new7.recordCount, 1)
      const empty = plans.get('910001').find(plan => plan.name === '空值动销')
      assert.equal(empty.metrics.new7.spend, null)
      assert.equal(empty.metrics.new7.recordCount, 1)
      assert.equal(plans.has('910002'), false)
    })
    await t.test('an empty registry yields an empty gallery even with sales and promotions present', async () => {
      await connection.query('DELETE FROM `运营商品信息`')
      const { source, products } = await read()
      assert.equal(source.asOf, '2026-11-26')
      assert.deepEqual(products, [])
      assert.deepEqual(source.promotions, [])
    })
  } finally {
    if (created) await connection.query('DROP DATABASE `' + schema + '`')
    await connection.end()
  }
})
