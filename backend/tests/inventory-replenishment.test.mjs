import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { database } from '../dist/db.js'
import { calculateInventoryNeed, classifyInventorySales, parseInventoryBasis, readInventoryNeeds } from '../dist/inventory-replenishment.js'
import { readInventoryOverview } from '../dist/inventory-overview.js'
import { estimateInventoryReturnRate, inventoryReturnWindow } from '../dist/inventory-return-rate.js'

after(async () => { await database.end() })

test('sales tiers divide seven-day gross totals by seven and compare the unrounded daily average', () => {
  const cases = [
    [0, '零动销款', 0, 0], [1, '滞销款', 3, 5], [7, '滞销款', 3, 5], [28, '滞销款', 3, 5], [34, '滞销款', 3, 5],
    [35, '平销款', 12, 18], [98, '平销款', 12, 18], [104, '平销款', 12, 18], [105, '潜力款', 15, 23],
    [343, '潜力款', 15, 23], [349, '潜力款', 15, 23], [350, '热卖款', 20, 30], [693, '热卖款', 20, 30],
    [699, '热卖款', 20, 30], [700, '爆款', 30, 45], [707, '爆款', 30, 45],
  ]
  for (const [sales, level, daily, promotion] of cases) for (const [basis, days] of [['daily', daily], ['promotion', promotion]]) {
    const result = calculateInventoryNeed(sales, 0, basis)
    assert.deepEqual(classifyInventorySales(String(sales), basis), { grossDailySales: sales / 7, level, safeDays: days })
    assert.equal(result.grossDailySales, sales / 7)
    assert.equal(result.level, level)
    assert.equal(result.safeDays, days)
    assert.equal(result.dailySales, sales / 7)
    assert.equal(result.safetyDemand, sales / 7 * days)
    assert.equal(result.replenishmentUnits, Math.ceil(result.safetyDemand))
  }
  assert.equal(calculateInventoryNeed(350, 1100, 'daily').replenishmentUnits, 0)
  assert.equal(calculateInventoryNeed(0, -3, 'daily').replenishmentUnits, 3)
  assert.equal(calculateInventoryNeed(35, 2.25, 'daily').replenishmentUnits, 58)
  assert.equal(calculateInventoryNeed(1, 0, 'daily').replenishmentUnits, 1)
  for (const value of [-1, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => calculateInventoryNeed(value, 0, 'daily'))
  assert.equal(parseInventoryBasis(undefined), 'daily')
  assert.equal(parseInventoryBasis('promotion'), 'promotion')
  for (const value of ['', 'invalid', ['daily']]) assert.throws(() => parseInventoryBasis(value))
})

test('sales classification preserves missing and invalid quantities rather than assigning zero-sales tiers', () => {
  for (const value of [null, undefined, '', -1, '-7', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(classifyInventorySales(value), null)
  }
  assert.equal(classifyInventorySales(34).level, '滞销款', '34 / 7 must not round up to 5')
  assert.equal(classifyInventorySales(104).level, '平销款', '104 / 7 must not round up to 15')
  assert.equal(classifyInventorySales(349).level, '潜力款', '349 / 7 must not round up to 50')
  assert.equal(classifyInventorySales(699).level, '热卖款', '699 / 7 must not round up to 100')
})

test('return window contains exactly 30 days ending 15 days before the snapshot date, including leap days', () => {
  assert.deepEqual(inventoryReturnWindow('2026-11-16'), { from: '2026-10-03', to: '2026-11-01' })
  assert.deepEqual(inventoryReturnWindow('2026-12-02'), { from: '2026-10-19', to: '2026-11-17' })
  assert.deepEqual(inventoryReturnWindow('2024-03-15'), { from: '2024-01-31', to: '2024-02-29' })
  for (const date of ['2026-02-30', '', '12-03']) assert.throws(() => inventoryReturnWindow(date))
})

test('amount refunds remain a marked estimate; absent denominators use zero and abnormal ratios stay identifiable', () => {
  assert.deepEqual(estimateInventoryReturnRate(25, 100), { rate: .25, rawRate: .25, source: 'consult-amount', adjusted: false })
  assert.equal(estimateInventoryReturnRate(0, 100).source, 'consult-amount')
  for (const pair of [[null, null], [null, 100], [25, null], [25, 0], [25, -1]]) {
    assert.deepEqual(estimateInventoryReturnRate(...pair), { rate: 0, rawRate: null, source: 'default-zero', adjusted: false })
  }
  assert.deepEqual(estimateInventoryReturnRate(150, 100), { rate: 1, rawRate: 1.5, source: 'consult-amount', adjusted: true })
  assert.deepEqual(estimateInventoryReturnRate(-25, 100), { rate: 0, rawRate: -.25, source: 'consult-amount', adjusted: true })
  assert.throws(() => estimateInventoryReturnRate(NaN, 100))
})

test('gross sales determine tiers while net daily sales determine demand without random SKU adjustments', () => {
  const daily = calculateInventoryNeed(350, 20, 'daily', .5)
  assert.equal(daily.level, '热卖款')
  assert.equal(daily.grossDailySales, 50)
  assert.equal(daily.dailySales, 25)
  assert.equal(daily.safetyDemand, 500)
  assert.equal(daily.replenishmentUnits, 480)
  assert.equal(calculateInventoryNeed(350, 20, 'promotion', .5).replenishmentUnits, 730)
  assert.equal(calculateInventoryNeed(350, 0, 'daily', .98).replenishmentUnits, 20)
  assert.equal(calculateInventoryNeed(7, 1.9999, 'daily').replenishmentUnits, 2)
  assert.equal(calculateInventoryNeed(0, -.0001, 'daily').replenishmentUnits, 1)
  assert.equal(calculateInventoryNeed(350, 0, 'daily', 1).replenishmentUnits, 0)
  for (const rate of [-.01, 1.01, NaN]) assert.throws(() => calculateInventoryNeed(350, 0, 'daily', rate))
})

test('explicit imported net units determine daily demand without a second refund deduction', () => {
  const result = calculateInventoryNeed(350, 20, 'daily', .5, 210)
  assert.equal(result.level, '热卖款'); assert.equal(result.dailySales, 30)
  assert.equal(result.safetyDemand, 600); assert.equal(result.replenishmentUnits, 580)
  assert.equal(calculateInventoryNeed(350, 20, 'daily', .5, 0).level, '热卖款')
  assert.equal(calculateInventoryNeed(350, 20, 'daily', 1, 210).dailySales, 30)
  assert.equal(calculateInventoryNeed(350, 20, 'daily', .5, 0).replenishmentUnits, 0)
  for (const net of [-1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => calculateInventoryNeed(350, 20, 'daily', .5, net))
  assert.equal(calculateInventoryNeed(35, 0, 'daily', 0, 3).safetyDemand, 5, 'round only after multiplying 12 by the unrounded 3/7 net daily average')
  assert.equal(calculateInventoryNeed(35, 0, 'daily', 0, 4).safetyDemand, 7)
  assert.equal(calculateInventoryNeed(35, 2.25, 'daily', 0, 4).replenishmentUnits, 5, 'subtract stock from the integer safety demand before rounding the order upward')
})

test('inventory safety demand joins real Taobao sales to SPUs without duplicating SKU sales or substituting stock recommendations', {
  skip: process.env.RUN_MYSQL_INVENTORY_TESTS !== '1',
}, async t => {
  const connection = await database.getConnection()
  try {
    const [definition] = await connection.query('SHOW CREATE TABLE `商品库存`')
    await connection.query(definition[0]['Create Table'].replace(/^CREATE TABLE /, 'CREATE TEMPORARY TABLE '))
    await connection.query('CREATE TEMPORARY TABLE `参谋数据` (`商品ID` VARCHAR(255),`统计日期` DATE,`货号` VARCHAR(255) COLLATE utf8mb4_bin,`支付件数` BIGINT,`支付金额` DECIMAL(18,2),`成功退款金额` DECIMAL(18,2), KEY idx_operations_date_product (`统计日期`,`商品ID`))')
    await connection.query('INSERT INTO `商品库存` (`商品编码`,`款式编码`,`实际库存数`,`建议采购数`,`7天销量`) VALUES ?', [[
      ['test-A-red', 'A', 10, 4, 9000], ['test-A-blue', ' A ', 10, 3, 9000],
      ['test-B', 'B', 1000, 0, 9000], ['test-C', 'C', -3, 0, 9000],
      ['test-D', 'D', 0, 0, 7000], ['test-E', 'E', null, 0, 7000], ['test-a', 'a', 0, 0, 7000],
    ]])
    await t.test('missing Taobao source retains unknown needs instead of using inventory seven-day sales', async () => {
      const result = await readInventoryOverview(connection)
      assert.equal(result.replenishment.replenishmentUnits.value, null)
      assert.equal(result.replenishment.replenishmentStyles.value, null)
      assert.equal(result.replenishment.outOfStockStyles.value, 1)
    })
    await connection.query('INSERT INTO `参谋数据` (`商品ID`,`统计日期`,`货号`,`支付件数`,`成功退款金额`) VALUES ?', [[
      ['old-A', '2026-11-25', 'A', 9999, 0], ['A1', '2026-11-26', 'A', 210, 99999],
      ['A2', '2026-12-02', ' A ', 140, 99999], ['B', '2026-12-02', 'B', 35, 0],
      ['C', '2026-12-02', 'C', 0, 0], ['E', '2026-12-02', 'E', 700, 0], ['a', '2026-12-02', 'a', 14, 0],
    ]])
    await t.test('inclusive latest seven-day window sums Taobao payment units across product IDs exactly once per SPU', async () => {
      const result = await readInventoryNeeds(connection, 'daily')
      assert.equal(result.asOf, '2026-12-02')
      assert.equal(result.matchedStyles, 4)
      assert.equal(result.missingStyles, 2)
      const a = result.styles.find(row => row.styleCode === 'A')
      assert.equal(a.salesLast7Days, 350)
      assert.equal(a.dailySales, 50)
      assert.equal(a.level, '热卖款')
      assert.equal(a.safetyDemand, 1000)
      assert.equal(a.theoreticalStock, 20)
      assert.equal(a.replenishmentUnits, 980)
      assert.equal(result.styles.find(row => row.styleCode === 'a').replenishmentUnits, 6)
      assert.equal(result.styles.find(row => row.styleCode === 'B').replenishmentUnits, 0)
      assert.equal(result.styles.find(row => row.styleCode === 'C').replenishmentUnits, 3)
      assert.ok(!result.styles.some(row => ['D', 'E'].includes(row.styleCode)))
    })
    await t.test('overview separates recommendations for stock shortage from calculated replenishment in both bases', async () => {
      for (const [basis, units] of [['daily', 989], ['promotion', 1493]]) {
        const result = await readInventoryOverview(connection, basis)
        assert.equal(result.replenishmentBasis, basis)
        assert.equal(result.taobaoSalesAsOf, '2026-12-02')
        assert.equal(result.replenishment.replenishmentStyles.value, 3)
        assert.equal(result.replenishment.replenishmentUnits.value, units)
        assert.equal(result.replenishment.replenishmentUnits.populatedRows, 4)
        assert.match(result.replenishment.replenishmentUnits.reason, /2款缺少/)
        assert.equal(result.replenishment.outOfStockStyles.value, 1)
      }
    })
    await t.test('historical amount fallback respects both window boundaries and changes both bases without changing the gross-sales tier', async () => {
      await connection.query('INSERT INTO `参谋数据` (`商品ID`,`统计日期`,`货号`,`支付件数`,`支付金额`,`成功退款金额`) VALUES ?', [[
        ['before-window', '2026-10-18', 'A', 0, 1000, 1000], ['window-start', '2026-10-19', 'A', 0, 20, 0],
        ['window-end', '2026-11-17', ' A ', 0, 180, 100], ['after-window', '2026-11-18', 'A', 0, 1000, 1000],
      ]])
      const result = await readInventoryNeeds(connection, 'daily')
      const a = result.styles.find(row => row.styleCode === 'A')
      assert.deepEqual(result.returnRateWindow, { from: '2026-10-19', to: '2026-11-17' })
      assert.equal(a.returnRate, .5)
      assert.equal(a.returnRateSource, 'consult-amount')
      assert.equal(a.level, '热卖款')
      assert.equal(a.dailySales, 25)
      assert.equal(a.replenishmentUnits, 480)
      assert.match(result.reason, /金额退款比估算/)
      for (const [basis, units] of [['daily', 489], ['promotion', 743]]) {
        const overview = await readInventoryOverview(connection, basis)
        assert.equal(overview.replenishment.replenishmentUnits.value, units)
        assert.equal(overview.replenishment.replenishmentStyles.value, 3)
        assert.equal(overview.replenishment.outOfStockStyles.value, 1)
      }
    })
  } finally {
    await connection.query('DROP TEMPORARY TABLE IF EXISTS `参谋数据`')
    await connection.query('DROP TEMPORARY TABLE IF EXISTS `商品库存`')
    connection.release()
  }
})
