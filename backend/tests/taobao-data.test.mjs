import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calendarWindows, shiftDate, divide, safeImageUrl, buildTaobaoProducts, gradeProducts } from '../dist/taobao-data.js'

test('calendar windows include both ends and keep weeks anchored to Monday', () => {
  const windows = calendarWindows('2026-11-26')
  assert.equal(windows.d7, '2026-11-20')
  assert.equal(windows.d30, '2026-10-28')
  assert.equal(windows.previous7Start, '2026-11-13')
  assert.equal(windows.previous7End, '2026-11-19')
  assert.equal(windows.monday, '2026-11-23')
  assert.equal(windows.weekStart, '2026-11-17')
  assert.equal(windows.previousWeekEnd, '2026-11-16')
  assert.equal(shiftDate('2024-03-01', -1), '2024-02-29')
})

test('missing data stays missing, real zero stays zero, and unsafe image schemes are rejected', () => {
  assert.equal(divide(0, 10), 0)
  assert.equal(divide(10, 0), null)
  assert.equal(divide(null, 10), null)
  assert.equal(safeImageUrl('javascript:alert(1)'), null)
  assert.equal(safeImageUrl('/product-images/../secret'), null)
  assert.equal(safeImageUrl('["https://example.com/main.jpg"]'), 'https://example.com/main.jpg')
  const products = buildTaobaoProducts([{ id: '1', product_no: 'A+B+C' }], [{ id: '2', scene: '人群推广', d7_spend: 100 }], '2026-11-26')
  assert.equal(products.length, 1)
  assert.equal(products[0].productNo, 'A+B+C')
  assert.equal(products[0].sales.d7.revenue, null)
  assert.equal(products[0].promotions.d7.crowd.spend, null)
  assert.equal(products[0].designer, null)
  assert.equal(products[0].crowdAdjustment, null)
})

test('ROI uses promotion total revenue while direct revenue remains a separate metric', () => {
  const rows = [{ id: '1', d7_revenue: 200, d7_visitors: 100, d7_buyers: 4, d7_addToCart: 10, d7_refunds: 20,
    d30_revenue: 400, previous7_revenue: 100, weekly_revenue: 10, previousWeekly_revenue: 30 },
    { id: '2', weekly_revenue: 20, previousWeekly_revenue: 20 }]
  const promotion = [{ id: '1', scene: '人群推广', plans: '人群主推', d7_spend: 10, d7_revenue: 20, d7_totalRevenue: 50,
    d30_spend: 20, d30_revenue: 40, d30_totalRevenue: 100, d30_customers: 12, d30_customerRatioSum: 0.5,
    click_cost_sum: 3, click_cost_count: 2 },
    { id: '1', scene: '关键词推广', plans: '关键词动销', d30_spend: 10, d30_revenue: 30,
      d30_totalRevenue: 50, d30_customers: 8, d30_customerRatioSum: 0.5, click_cost_sum: 3, click_cost_count: 1 }]
  const [product] = buildTaobaoProducts(rows, promotion, '2026-11-26')
  assert.equal(product.sales.d7.cartRate, 0.1)
  assert.equal(product.sales.d7.uv, 2)
  assert.equal(product.sales.d7.conversion, 0.04)
  assert.equal(product.sales.d7.refundRate, 0.1)
  assert.equal(product.salesChange, 1)
  assert.equal(product.rankChange, -1)
  assert.equal(product.crowdPlan, '人群主推')
  assert.equal(product.keywordPlan, '关键词动销')
  assert.equal(product.operation.crowdRoi, 5)
  assert.equal(product.operation.paidRoi, 5)
  assert.equal(product.sales.d7.promotionRevenue, 20)
  assert.equal(product.sales.d7.promotionTotalRevenue, 50)
  assert.equal(product.sales.d30.promotionRevenue, 70)
  assert.equal(product.sales.d30.promotionTotalRevenue, 150)
  assert.equal(product.operation.averageClickCost, 2)
  assert.equal(product.operation.newCustomerRatio, 20)
  assert.equal(product.operation.addToCartCost, null)
})

test('sales coefficients use per-category medians and the documented threshold order', () => {
  const product = (quantity, category = '毛衣') => ({ category, level: null, salesCoefficient: null,
    sales: { d30: { revenue: 100, quantity, uv: 1, cartRate: 0.1 } } })
  const products = [product(30), product(30), product(3000), product(30, null)]
  gradeProducts(products)
  assert.equal(products[0].salesCoefficient, 1)
  assert.equal(products[0].level, 'D滞销款')
  assert.equal(products[2].salesCoefficient, 60.4)
  assert.equal(products[2].level, 'A优质款')
  assert.equal(products[3].level, null)
})
