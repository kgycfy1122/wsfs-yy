import { Router, type RequestHandler } from 'express'
import type { RowDataPacket } from 'mysql2'
import { database } from '../db.js'
import { requireActiveUser } from '../middleware/require-active-user.js'

const router = Router()
const resultLimit = 10001

interface ProductRow extends RowDataPacket {
  record_id: string | number
  app_product_id: string | null
  [column: string]: unknown
}

interface CountRow extends RowDataPacket {
  total: number
}

type SalesPeriod = 'd7' | 'd30' | 'new7' | 'new30'
type PromotionRange = 'yesterday' | 'd7' | 'd15'

const quoteIdentifier = (identifier: string) => String.fromCharCode(96) + identifier + String.fromCharCode(96)

const productFields: Array<[string, string]> = [
  ['product_name', '商品名称'],
  ['product_no', '货号'],
  ['taobao_category', '淘宝类目'],
  ['season', '季节'],
  ['level', '商品等级'],
  ['spu_operation_status', 'SPU运营状态'],
  ['cooperation_level', '合作级别'],
  ['near15d_cooperation_volume', '近15d合作量'],
  ['near15d_post', '近15d发文'],
  ['near15d_hit_num', '近15d爆文数'],
  ['designer', '设计师'],
  ['arrival_date', '上新日期'],
  ['image', '图片'],
  ['taobao_url', '淘宝链接'],
  ['backend_edit_url', '后台编辑'],
  ['crowd_plan_url', '人群链接'],
  ['keyword_plan_url', '关键词链接'],
  ['fixed_price', '一口价'],
  ['pricing', '定价'],
  ['design_selling_point', '设计卖点'],
  ['design_category', '设计分类'],
  ['crowd_plan', '人群计划'],
  ['keyword_plan', '关键词计划'],
  ['crowd_diagnosis', '人群诊断'],
  ['keyword_diagnosis', '关键词诊断'],
  ['crowd_adjustment', '人群调整'],
  ['keyword_adjustment', '关键词调整'],
  ['inventory_sellable', '可售数'],
  ['inventory_future', '未来库存数'],
  ['inventory_estimated_replenishment', '预估补货量'],
  ['inventory_available_turnover', '可售周转'],
  ['inventory_future_turnover', '未来周转'],
  ['inventory_warning', '库存预警'],
  ['inventory_warning_detail', '库存预警明细'],
  ['main_refresh_time', '数据刷新时间'],
  ['main_statistical_interval', '统计区间'],
  ['sales_warning', '销售预警'],
  ['main_average_click_cost', '平均点击花费'],
  ['main_promotion_cost', '推广花费'],
  ['main_add_to_cart_cost', '总加购成本'],
  ['main_add_to_cart_rate', '近30日加购率'],
  ['main_direct_transaction_rate', '推广直接成交率'],
  ['main_uv', 'UV价值'],
  ['main_new7_revenue', '上新7天销售额'],
  ['main_new7_quantity', '上新7天件数'],
  ['main_new30_revenue', '上新30天销售额'],
  ['main_new30_quantity', '上新30天件数'],
]

const metricFields: Array<[string, string]> = [
  ['linked_metrics_product_id', '商品ID'],
  ['metrics_product_name', '商品名称'],
  ['metrics_product_no', '货号'],
  ['metrics_category', '淘宝类目'],
  ['metrics_arrival_date', '上新时间'],
  ['metrics_refreshed_at', '数据刷新时间'],
  ['metrics_statistical_interval', '统计区间'],
  ['metrics_crowd_plan', '人群计划'],
  ['metrics_keyword_plan', '关键词计划'],
  ['metrics_crowd_diagnosis', '人群诊断'],
  ['metrics_keyword_diagnosis', '关键词诊断'],
  ['metrics_crowd_adjustment', '人群调整建议'],
  ['metrics_keyword_adjustment', '关键词钱袋调整'],
  ['metrics_keyword_adjustment_type', '关键词调整类型'],
  ['metrics_rank_change', '7天排名升跌'],
  ['metrics_sales_change', '7天销售升跌'],
  ['d7_revenue', '近7天支付金额'],
  ['d7_quantity', '近7天支付件数'],
  ['d7_buyers', '近7天支付买家数'],
  ['d7_visitors', '近7天商品访客数'],
  ['d7_add_to_cart', '近7天商品加购件数'],
  ['d7_cart_rate', '近7天加购率'],
  ['d7_uv', '近7天UV价值'],
  ['d7_conversion', '近7天支付转化率'],
  ['d7_refund_rate', '近7天退款率'],
  ['d30_revenue', '支付金额'],
  ['d30_quantity', '支付件数'],
  ['d30_buyers', '支付买家数'],
  ['d30_visitors', '商品访客数'],
  ['d30_add_to_cart', '商品加购件数'],
  ['d30_cart_rate', '近30天加购率'],
  ['d30_uv', 'UV价值'],
  ['d30_conversion', '支付转化率'],
  ['d30_refund_rate', '退款率'],
  ['d30_promotion_cost', '推广花费'],
  ['new7_revenue', '上新7天销售额'],
  ['new7_quantity', '上新7天件数'],
  ['new7_promotion_cost', '上新7天推广花费'],
  ['new7_promotion_revenue', '上新7天推广直接成交金额'],
  ['new30_revenue', '上新30天销售额'],
  ['new30_quantity', '上新30天件数'],
  ['new30_promotion_cost', '上新30天推广花费'],
  ['new30_promotion_revenue', '上新30天推广直接成交金额'],
  ['yesterday_crowd_spend', '昨日人群推广花费'],
  ['yesterday_crowd_revenue', '昨日人群总成交金额'],
  ['yesterday_crowd_carts', '昨日人群总购物车数'],
  ['yesterday_crowd_clicks', '昨日人群点击量'],
  ['yesterday_crowd_impressions', '昨日人群展现量'],
  ['yesterday_keyword_spend', '昨日关键词推广花费'],
  ['yesterday_keyword_revenue', '昨日关键词总成交金额'],
  ['yesterday_keyword_carts', '昨日关键词总购物车数'],
  ['yesterday_keyword_clicks', '昨日关键词点击量'],
  ['yesterday_keyword_impressions', '昨日关键词展现量'],
  ['d7_crowd_spend', '近7天人群推广花费'],
  ['d7_crowd_revenue', '近7天人群总成交金额'],
  ['d7_crowd_carts', '近7天人群总购物车数'],
  ['d7_crowd_clicks', '近7天人群点击量'],
  ['d7_crowd_impressions', '近7天人群展现量'],
  ['d7_keyword_spend', '近7天关键词推广花费'],
  ['d7_keyword_revenue', '近7天关键词总成交金额'],
  ['d7_keyword_carts', '近7天关键词总购物车数'],
  ['d7_keyword_clicks', '近7天关键词点击量'],
  ['d7_keyword_impressions', '近7天关键词展现量'],
  ['d15_crowd_spend', '近15天人群推广花费'],
  ['d15_crowd_revenue', '近15天人群总成交金额'],
  ['d15_crowd_carts', '近15天人群总购物车数'],
  ['d15_crowd_clicks', '近15天人群点击量'],
  ['d15_crowd_impressions', '近15天人群展现量'],
  ['d15_keyword_spend', '近15天关键词推广花费'],
  ['d15_keyword_revenue', '近15天关键词总成交金额'],
  ['d15_keyword_carts', '近15天关键词总购物车数'],
  ['d15_keyword_clicks', '近15天关键词点击量'],
  ['d15_keyword_impressions', '近15天关键词展现量'],
  ['direct_carts', '直接购物车数'],
  ['direct_transactions', '直接成交笔数'],
  ['new_customer_ratio', '成交新客占比'],
  ['payment_new_buyers', '支付新买家数'],
  ['monthly_payment_amount', '月累计支付金额'],
  ['monthly_payment_items', '月累计支付件数'],
  ['annual_payment_amount', '年累计支付金额'],
  ['payment_refund_amount', '成功退款金额'],
  ['metrics_average_click_cost', '平均点击花费'],
  ['metrics_add_to_cart_cost', '加购成本'],
]

const selectColumns = [
  'o.' + quoteIdentifier('商品ID') + ' AS record_id',
  'o.' + quoteIdentifier('商品ID') + ' AS app_product_id',
  ...productFields.map(([alias, column]) => 'o.' + quoteIdentifier(column) + ' AS ' + quoteIdentifier(alias)),
  ...metricFields.map(([alias, column]) => 'd.' + quoteIdentifier(column) + ' AS ' + quoteIdentifier(alias)),
]

const productSelect = [
  'SELECT ' + selectColumns.join(',\n  '),
  'FROM ' + quoteIdentifier('运营表') + ' AS o',
  'LEFT JOIN ' + quoteIdentifier('淘宝运营数据表') + ' AS d ON d.' + quoteIdentifier('商品ID') + ' = o.' + quoteIdentifier('商品ID'),
  'WHERE o.' + quoteIdentifier('商品ID') + ' IS NOT NULL AND TRIM(o.' + quoteIdentifier('商品ID') + ") <> ''",
].join('\n')

const galleryCountQuery = [
  'SELECT COUNT(*) AS total FROM ' + quoteIdentifier('运营表'),
  'WHERE ' + quoteIdentifier('商品ID') + " IS NOT NULL AND TRIM(" + quoteIdentifier('商品ID') + ") <> ''",
].join('\n')

const galleryLinkedCountQuery = [
  'SELECT COUNT(*) AS total',
  'FROM ' + quoteIdentifier('运营表') + ' AS o',
  'INNER JOIN ' + quoteIdentifier('淘宝运营数据表') + ' AS d ON d.' + quoteIdentifier('商品ID') + ' = o.' + quoteIdentifier('商品ID'),
].join('\n')

function decodeCell(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const text = value.trim()
  if (!text || (text[0] !== '{' && text[0] !== '[')) return value
  try {
    const parsed = JSON.parse(text) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed
    const wrapper = parsed as { value?: unknown }
    if (!Array.isArray(wrapper.value)) return parsed
    return wrapper.value.map((item: unknown) => {
      if (item && typeof item === 'object') {
        const entry = item as { text?: unknown; name?: unknown; value?: unknown }
        return entry.text ?? entry.name ?? entry.value ?? item
      }
      return item
    })
  } catch {
    return value
  }
}

function cellText(value: unknown): string | null {
  const decoded = decodeCell(value)
  if (decoded === null || decoded === undefined) return null
  if (Array.isArray(decoded)) {
    const values = decoded.map((item) => {
      if (item && typeof item === 'object') {
        const entry = item as { text?: unknown; name?: unknown; value?: unknown }
        return String(entry.text ?? entry.name ?? entry.value ?? '').trim()
      }
      return String(item).trim()
    }).filter(Boolean)
    return values.length ? values.join('、') : null
  }
  if (typeof decoded === 'object') return null
  const text = String(decoded).trim()
  return text || null
}

function cellNumber(value: unknown): number | null {
  const decoded = decodeCell(value)
  const candidate = Array.isArray(decoded) ? decoded[0] : decoded
  if (candidate === null || candidate === undefined || candidate === '') return null
  if (typeof candidate === 'object') return null
  const text = String(candidate).replace(/[ ,¥￥]/g, '').trim()
  const percent = text.endsWith('%')
  const number = Number(percent ? text.slice(0, -1) : text)
  if (!Number.isFinite(number)) return null
  return percent ? number / 100 : number
}

function cellDate(value: unknown): string | null {
  const decoded = decodeCell(value)
  const candidate = Array.isArray(decoded) ? decoded[0] : decoded
  if (candidate instanceof Date) {
    if (Number.isNaN(candidate.valueOf())) return null
    const year = String(candidate.getFullYear())
    const month = String(candidate.getMonth() + 1).padStart(2, '0')
    const day = String(candidate.getDate()).padStart(2, '0')
    return year + '-' + month + '-' + day
  }
  if (typeof candidate === 'number') {
    const date = new Date(candidate)
    return Number.isNaN(date.valueOf()) ? null : date.toISOString()
  }
  if (typeof candidate !== 'string' || !candidate.trim()) return null
  const date = new Date(candidate)
  return Number.isNaN(date.valueOf()) ? candidate : date.toISOString()
}

function firstText(...values: unknown[]): string | null {
  for (const value of values) {
    const text = cellText(value)
    if (text) return text
  }
  return null
}

function safeImageUrl(value: unknown): string | null {
  const decoded = decodeCell(value)
  const candidates = Array.isArray(decoded) ? decoded : [decoded]
  for (const candidate of candidates) {
    const text = typeof candidate === 'string'
      ? candidate.trim()
      : candidate && typeof candidate === 'object'
        ? String((candidate as { url?: unknown }).url ?? '').trim()
        : ''
    try {
      const url = new URL(text)
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.toString()
    } catch {
      if (
        text.startsWith('/product-images/') &&
        !text.startsWith('//') &&
        !text.includes('\\') &&
        !/[?#]/.test(text) &&
        !text.split('/').some((segment) => segment === '..')
      ) return text
      continue
    }
  }
  return null
}

function divide(numerator: unknown, denominator: unknown): number | null {
  const top = cellNumber(numerator)
  const bottom = cellNumber(denominator)
  return top === null || bottom === null || bottom <= 0 ? null : top / bottom
}

function addNullable(left: number | null, right: number | null): number | null {
  return left === null && right === null ? null : (left ?? 0) + (right ?? 0)
}

function mergeProductNos(...values: unknown[]): string | null {
  const productNos = new Set<string>()
  for (const value of values) {
    const text = cellText(value)
    if (!text) continue
    for (const productNo of text.split(/[+、,，;；\s]+/)) {
      const normalized = productNo.trim()
      if (normalized) productNos.add(normalized)
    }
  }
  return productNos.size ? [...productNos].join('+') : null
}

function salesMetric(row: ProductRow, prefix: string) {
  const promotionCost = prefix === 'd7'
    ? addNullable(cellNumber(row.d7_crowd_spend), cellNumber(row.d7_keyword_spend))
    : cellNumber(row[prefix + '_promotion_cost'])
  return {
    revenue: cellNumber(row[prefix + '_revenue']) ?? cellNumber(row['main_' + prefix + '_revenue']),
    quantity: cellNumber(row[prefix + '_quantity']) ?? cellNumber(row['main_' + prefix + '_quantity']),
    buyers: cellNumber(row[prefix + '_buyers']),
    visitors: cellNumber(row[prefix + '_visitors']),
    addToCart: cellNumber(row[prefix + '_add_to_cart']),
    cartRate: cellNumber(row[prefix + '_cart_rate']),
    uv: cellNumber(row[prefix + '_uv']),
    conversion: cellNumber(row[prefix + '_conversion']),
    refundRate: cellNumber(row[prefix + '_refund_rate']),
    promotionCost,
    promotionRevenue: cellNumber(row[prefix + '_promotion_revenue']),
  }
}

function promotionMetric(row: ProductRow, prefix: string) {
  return {
    spend: cellNumber(row[prefix + '_spend']),
    revenue: cellNumber(row[prefix + '_revenue']),
    carts: cellNumber(row[prefix + '_carts']),
    clicks: cellNumber(row[prefix + '_clicks']),
    impressions: cellNumber(row[prefix + '_impressions']),
  }
}

function productLinks(productId: string) {
  const itemId = encodeURIComponent(productId)
  return {
    taobaoUrl: `https://item.taobao.com/item.htm?id=${itemId}`,
    backendEditUrl: `https://item.upload.taobao.com/sell/v2/publish.htm?itemId=${itemId}&fromAIPublish=true`,
    crowdPlanUrl: `https://one.alimama.com/index.html?spm=a21dvs.28490323.cf182d077.de22e78c2.2b022c1bJFTq6l#!/manage/display?spm=a21dvs.28490323.cf182d077.de22e78c2.2b022c1bJFTq6l&offset=0&searchKey=itemId&searchValue=${itemId}`,
    keywordPlanUrl: `https://one.alimama.com/index.html?spm=a21dvs.28490323.cf182d077.de22e78c2.2b02645eWiXqu6#!/manage/search?spm=&mx_bizCode=onebpSearch&bizCode=onebpSearch&tab=campaign&startTime=2026-11-19&endTime=2026-11-19&offset=0&searchKey=itemId&searchValue=${itemId}`,
  }
}

function productFromRow(row: ProductRow) {
  const id = firstText(row.app_product_id) ?? String(row.record_id)
  const links = productLinks(id)
  const promotions = {
    yesterday: {
      crowd: promotionMetric(row, 'yesterday_crowd'),
      keyword: promotionMetric(row, 'yesterday_keyword'),
      totalSpend: addNullable(cellNumber(row.yesterday_crowd_spend), cellNumber(row.yesterday_keyword_spend)),
    },
    d7: {
      crowd: promotionMetric(row, 'd7_crowd'),
      keyword: promotionMetric(row, 'd7_keyword'),
      totalSpend: addNullable(cellNumber(row.d7_crowd_spend), cellNumber(row.d7_keyword_spend)),
    },
    d15: {
      crowd: promotionMetric(row, 'd15_crowd'),
      keyword: promotionMetric(row, 'd15_keyword'),
      totalSpend: addNullable(cellNumber(row.d15_crowd_spend), cellNumber(row.d15_keyword_spend)),
    },
  }

  return {
    recordId: String(row.record_id),
    id,
    name: firstText(row.product_name, row.metrics_product_name) ?? '未命名商品',
    productNo: mergeProductNos(row.product_no, row.metrics_product_no),
    category: firstText(row.taobao_category, row.metrics_category),
    season: firstText(row.season),
    level: firstText(row.level),
    spuOperationStatus: firstText(row.spu_operation_status),
    cooperationLevel: firstText(row.cooperation_level),
    near15dCooperationVolume: cellNumber(row.near15d_cooperation_volume),
    near15dPost: cellNumber(row.near15d_post),
    near15dHitNum: cellNumber(row.near15d_hit_num),
    designer: firstText(row.designer),
    rankChange: cellNumber(row.metrics_rank_change),
    salesChange: cellNumber(row.metrics_sales_change),
    arrivalDate: firstText(row.arrival_date, row.metrics_arrival_date),
    imageUrl: safeImageUrl(row.image),
    ...links,
    fixedPrice: cellNumber(row.fixed_price),
    pricing: firstText(row.pricing),
    designSellingPoint: firstText(row.design_selling_point),
    designCategory: firstText(row.design_category),
    crowdPlan: firstText(row.crowd_plan, row.metrics_crowd_plan),
    keywordPlan: firstText(row.keyword_plan, row.metrics_keyword_plan),
    crowdDiagnosis: firstText(row.crowd_diagnosis, row.metrics_crowd_diagnosis),
    keywordDiagnosis: firstText(row.keyword_diagnosis, row.metrics_keyword_diagnosis),
    crowdAdjustment: firstText(row.crowd_adjustment, row.metrics_crowd_adjustment),
    keywordAdjustment: firstText(row.keyword_adjustment, row.metrics_keyword_adjustment, row.metrics_keyword_adjustment_type),
    sales: {
      d7: salesMetric(row, 'd7'),
      d30: salesMetric(row, 'd30'),
      new7: salesMetric(row, 'new7'),
      new30: salesMetric(row, 'new30'),
    } satisfies Record<SalesPeriod, ReturnType<typeof salesMetric>>,
    promotions: promotions satisfies Record<PromotionRange, {
      crowd: ReturnType<typeof promotionMetric>
      keyword: ReturnType<typeof promotionMetric>
      totalSpend: number | null
    }>,
    inventory: {
      available: null,
      sellable: cellNumber(row.inventory_sellable),
      future: cellNumber(row.inventory_future),
      actual: null,
      estimatedReplenishment: cellNumber(row.inventory_estimated_replenishment),
      availableTurnover: cellNumber(row.inventory_available_turnover),
      futureTurnover: cellNumber(row.inventory_future_turnover),
      warning: firstText(row.inventory_warning),
      warningDetail: firstText(row.inventory_warning_detail),
      syncStatus: firstText(row.metrics_refreshed_at, row.main_refresh_time),
    },
    businessConsult: {
      statisticsDate: cellDate(row.metrics_refreshed_at),
      status: firstText(row.spu_operation_status),
      visitors: cellNumber(row.d30_visitors),
      views: null,
      averageDwellSeconds: null,
      detailBounceRate: null,
      favorites: null,
      cartItems: cellNumber(row.d30_add_to_cart),
      cartBuyers: null,
      orderBuyers: null,
      orderItems: null,
      orderAmount: null,
      orderConversion: null,
      paymentBuyers: cellNumber(row.d30_buyers),
      paymentItems: cellNumber(row.d30_quantity),
      paymentAmount: cellNumber(row.d30_revenue),
      paymentConversion: cellNumber(row.d30_conversion),
      newPaymentBuyers: cellNumber(row.payment_new_buyers),
      oldPaymentBuyers: null,
      oldPaymentAmount: null,
      groupPurchaseAmount: null,
      visitorValue: cellNumber(row.d30_uv),
      refundAmount: cellNumber(row.payment_refund_amount),
      competitiveness: null,
      annualPaymentAmount: cellNumber(row.annual_payment_amount),
      monthlyPaymentAmount: cellNumber(row.monthly_payment_amount),
      monthlyPaymentItems: cellNumber(row.monthly_payment_items),
      searchConversion: null,
      searchVisitors: null,
      searchPaymentBuyers: null,
      detailConversion: null,
      detailDealShare: null,
    },
    operation: {
      crowdRoi: divide(row.d15_crowd_revenue, row.d15_crowd_spend),
      promotionCost30d: cellNumber(row.d30_promotion_cost),
      averageClickCost: cellNumber(row.metrics_average_click_cost) ?? cellNumber(row.main_average_click_cost),
      addToCartCost: cellNumber(row.metrics_add_to_cart_cost) ?? cellNumber(row.main_add_to_cart_cost),
      addToCartRate: cellNumber(row.d30_cart_rate) ?? cellNumber(row.main_add_to_cart_rate),
      directCartCount: cellNumber(row.direct_carts),
      directTransactions: cellNumber(row.direct_transactions),
      directTransactionRate: cellNumber(row.main_direct_transaction_rate),
      newCustomerRatio: cellNumber(row.new_customer_ratio),
      salesWarning: firstText(row.sales_warning),
      cooperationLevel: firstText(row.cooperation_level),
      statisticalInterval: firstText(row.metrics_statistical_interval, row.main_statistical_interval),
    },
    dataLinked: Boolean(row.linked_metrics_product_id),
    refreshedAt: cellDate(row.metrics_refreshed_at) ?? cellDate(row.main_refresh_time),
  }
}

router.use(requireActiveUser)
router.use((_request, response, next) => {
  response.setHeader('Cache-Control', 'no-store')
  next()
})

router.get('/dashboard', (async (_request, response, next) => {
  try {
    const [countRows, linkedRows, rows] = await Promise.all([
      database.query<CountRow[]>(galleryCountQuery),
      database.query<CountRow[]>(galleryLinkedCountQuery),
      database.query<ProductRow[]>(
        productSelect + ' ORDER BY d.' + quoteIdentifier('数据刷新时间') + ' DESC, o.' + quoteIdentifier('上新日期') + ' DESC, o.' + quoteIdentifier('商品ID') + ' LIMIT ' + resultLimit,
      ),
    ])
    const totalCount = Number(countRows[0][0]?.total ?? 0)
    const products = rows[0].slice(0, resultLimit - 1).map(productFromRow)
    response.json({
      products,
      totalCount,
      linkedCount: Number(linkedRows[0][0]?.total ?? 0),
      truncated: totalCount > products.length,
      refreshedAt: products
        .map((product) => product.refreshedAt)
        .filter((value): value is string => Boolean(value))
        .sort((left, right) => Date.parse(left) - Date.parse(right))
        .at(-1) ?? null,
    })
  } catch (error) {
    next(error)
  }
}) as RequestHandler)

router.get('/products/:recordId', (async (request, response, next) => {
  const param = request.params.recordId
  const recordId = Array.isArray(param) ? param[0] ?? '' : param
  if (!/^\d{1,64}$/.test(recordId)) {
    response.status(400).json({ error: { code: 'INVALID_PRODUCT_ID', message: '商品记录 ID 无效。' } })
    return
  }

  try {
    const [rows] = await database.query<ProductRow[]>(
      productSelect + ' AND o.' + quoteIdentifier('商品ID') + ' = ? LIMIT 1',
      [recordId],
    )
    if (!rows[0]) {
      response.status(404).json({ error: { code: 'PRODUCT_NOT_FOUND', message: '未找到该商品。' } })
      return
    }
    response.json({ product: productFromRow(rows[0]) })
  } catch (error) {
    next(error)
  }
}) as RequestHandler)

export default router
