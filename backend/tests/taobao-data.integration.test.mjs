import { readTestMigration } from './current-schema-helpers.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import express from 'express'
import { createConnection } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { loadTaobaoRows, buildTaobaoProducts } from '../dist/taobao-data.js'
import { database } from '../dist/db.js'
import router from '../dist/routes/taobao.js'
import { taobaoCache } from '../dist/taobao-cache.js'
import { migrateSummaryDiagnosis } from './summary-diagnosis-helpers.mjs'

test('Taobao sales and promotion calendar sums stay independent of legacy product metadata', { skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1' }, async () => {
  const schema = 'operations_taobao_test_' + randomUUID().replaceAll('-', '')
  assert.match(schema, /^operations_taobao_test_[a-f0-9]{32}$/)
  const connection = await createConnection({ host: config.database.host, port: config.database.port,
    user: config.database.user, password: config.database.password, charset: 'utf8mb4' })
  const quote = (value) => '`' + value + '`'
  let created = false
  try {
    await connection.query('CREATE DATABASE ' + quote(schema) + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    created = true
    await connection.query('USE ' + quote(schema))
    for (const file of ['013_create_product_main_images.sql', '014_create_promotion_table.sql',
      '015_add_product_main_images_updated_at.sql', '016_add_promotion_updated_at.sql', '017_create_operations_main_table.sql',
      '040_create_taobao_diagnosis_jobs.sql', '041_create_taobao_diagnosis_results.sql',
      '085_create_operations_product_info.sql']) {
      await connection.query(await readTestMigration(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    }
    await connection.query('CREATE TABLE `诊断数据` (`商品ID` VARCHAR(128) NOT NULL PRIMARY KEY)')
    await connection.query(await readTestMigration(new URL('../migrations/042_add_summary_promotion_fields.sql', import.meta.url), 'utf8'))
    await connection.query(await readTestMigration(new URL('../migrations/044_add_summary_cooperation_level.sql', import.meta.url), 'utf8'))
    await migrateSummaryDiagnosis(connection)
    await connection.query("INSERT INTO `诊断数据` (`商品ID`) VALUES ('1'),('3')")
    await connection.query('INSERT INTO `商品信息` (`商品ID`,`上新日期`,`淘宝类目`,`主图`,`一口价`,`季节`) VALUES ?', [[
      ['1', '2026-10-28', '毛衣', 'https://example.com/main.jpg', '199.00', '冬季'],
      ['3', '2026-01-01', '半身裙', 'https://example.com/orphan.jpg', '100.00', '春季'],
    ]])
    await connection.query("INSERT INTO `运营商品信息` (`商品ID`,`货号`,`上新日期`,`季节`,`图片`,`淘宝类目`,`SPU运营状态`,`一口价`) VALUES ('1','GALLERY-1','2026-10-28','冬季','https://example.com/gallery.jpg','毛衣','主推',199),('2',NULL,NULL,NULL,NULL,NULL,NULL,NULL)")
    await connection.query("UPDATE `运营商品信息` SET `合作级别`='次推' WHERE `商品ID`='1'")
    await connection.query('INSERT INTO `参谋数据` (`商品ID`,`统计日期`,`商品名称`,`货号`,`支付金额`,`支付件数`,`商品访客数`,`商品加购件数`,`支付买家数`,`成功退款金额`) VALUES ?', [[
      ['1','2026-10-27','旧名称','A',1000,10,100,10,10,0],
      ['1','2026-10-28','旧名称','A',300,3,30,3,3,0],
      ['1','2026-11-19','旧名称','A',50,1,10,2,1,0],
      ['1','2026-11-20','旧名称','A',100,1,10,2,1,10],
      ['1','2026-11-26','最新名称','A+B',200,2,20,4,2,20],
      ['2','2026-11-26','无图商品','D',0,0,0,0,0,0],
    ]])
    await connection.query('INSERT INTO `推广数据` (`商品ID`,`日期`,`场景名字`,`计划名字`,`花费`,`直接成交金额`,`总成交金额`) VALUES ?', [[
      ['1','2026-10-28','人群推广','旧计划',10,20,50],
      ['1','2026-11-20','人群推广','旧计划',20,40,100],
      ['1','2026-11-26','人群推广','人群主推',30,60,150],
      ['1','2026-11-26','关键词推广','关键词动销',40,80,200],
      ['4','2026-11-26','人群推广','孤立计划',9999,9999,9999],
    ]])
    const data = await loadTaobaoRows(connection)
    assert.equal(data.asOf, '2026-11-26')
    const products = buildTaobaoProducts(data.rows, data.promotions, data.asOf)
    assert.deepEqual(products.map((p) => p.id), ['1', '2'])
    const first = products[0], missing = products[1]
    assert.equal(first.name, '最新名称')
    assert.equal(first.productNo, 'A+B')
    assert.equal(first.sales.d7.revenue, 300)
    assert.equal(first.sales.d30.revenue, 650)
    assert.equal(first.sales.new7.revenue, null)
    assert.equal(first.sales.new30.revenue, null)
    assert.equal(first.sales.d7.promotionCost, 90)
    assert.equal(first.sales.d30.promotionCost, 100)
    assert.equal(first.sales.new7.promotionCost, null)
    assert.equal(first.sales.d30.promotionRevenue, 200)
    assert.equal(first.sales.d7.promotionTotalRevenue, 450)
    assert.equal(first.sales.d30.promotionTotalRevenue, 500)
    assert.equal(first.sales.new7.promotionTotalRevenue, null)
    assert.equal(first.promotions.d7.crowd.totalRevenue, 250)
    assert.equal(first.promotions.d7.keyword.totalRevenue, 200)
    assert.equal(first.operation.crowdRoi, 5)
    assert.equal(first.businessConsult.monthlyPaymentAmount, 350)
    assert.equal(first.businessConsult.annualPaymentAmount, 1650)
    assert.equal(first.promotions.yesterday.crowd.spend, 30)
    assert.equal(first.crowdPlan, '人群主推')
    assert.equal(missing.imageUrl, null)
    assert.equal(missing.sales.d7.revenue, 0)
    assert.equal(missing.sales.d7.uv, null)
    assert.equal(missing.sales.new7.revenue, null)
    assert.equal(missing.promotions.d7.crowd.spend, null)
    const selected = await loadTaobaoRows(connection, '2026-11-20')
    assert.equal(selected.asOf, '2026-11-20')
    assert.equal(buildTaobaoProducts(selected.rows, selected.promotions, selected.asOf)[0].sales.d7.revenue, 150)
    const original = { query: database.query, getConnection: database.getConnection }
    connection.release = () => {}
    database.query = connection.query.bind(connection)
    database.getConnection = async () => connection
    let server
    try {
      const dashboard = router.stack.find((layer) => layer.route?.path === '/dashboard').route.stack[0].handle
      const app = express(); app.get('/dashboard', dashboard)
      server = app.listen(0, '127.0.0.1')
      await new Promise(resolve => server.once('listening', resolve))
      async function read() {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/dashboard`)
        assert.equal(response.status, 200)
        return response.json()
      }
      const first = await read(), cached = await read()
      assert.deepEqual(first, cached)
      assert.equal(first.products.find((product) => product.id === '1').productNo, 'GALLERY-1')
      assert.equal(first.products.find((product) => product.id === '1').imageUrl, 'https://example.com/gallery.jpg')
      assert.equal(first.products.find((product) => product.id === '1').spuOperationStatus, '主推')
      assert.equal(first.products.find((product) => product.id === '2').productNo, null)
      assert.equal(first.products.find((product) => product.id === '1').cooperationLevel, '次推')
      assert.equal(first.products.find((product) => product.id === '1').operation.cooperationLevel, '次推')
      assert.equal(first.products.find((product) => product.id === '2').cooperationLevel, null)
      assert.equal(first.products.some((product) => product.id === '3'), false)
      assert.equal((await connection.query("SHOW COLUMNS FROM `诊断数据` LIKE '合作等级'"))[0].length, 0)
      await connection.query("UPDATE `运营商品信息` SET `合作级别`='主推' WHERE `商品ID`='1'")
      assert.deepEqual(await read(), first)
      await taobaoCache.refresh()
      const cooperationChanged = await read()
      assert.equal(cooperationChanged.products.find((product) => product.id === '1').cooperationLevel, '主推')
      await connection.query("UPDATE `参谋数据` SET `支付金额`=201,`更新时间`='2030-01-01 00:00:00' WHERE `商品ID`='1' AND `统计日期`='2026-11-26'")
      assert.deepEqual(await read(), cooperationChanged)
      await taobaoCache.refresh()
      const changed = await read()
      assert.notDeepEqual(changed, first)
      assert.equal(changed.products[0].sales.d7.revenue, 301)
      assert.equal(changed.products[0].sales.d30.revenue, 651)
    } finally {
      await new Promise(resolve => server ? server.close(resolve) : resolve())
      await taobaoCache.idle()
      database.query = original.query
      database.getConnection = original.getConnection
    }
  } finally {
    if (created) await connection.query('DROP DATABASE ' + quote(schema))
    await connection.end()
    await database.end()
  }
})
