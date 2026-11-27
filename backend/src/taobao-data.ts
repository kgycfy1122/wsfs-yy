import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

export type SalesPeriod = 'd7' | 'd30' | 'new7' | 'new30'
export type PromotionPeriod = 'yesterday' | 'd7' | 'd15' | 'd30' | 'new7' | 'new30'
type DataRow = Record<string, unknown>
const quote = (name: string) => '`' + name + '`'
const salesPeriods: SalesPeriod[] = ['d7', 'd30', 'new7', 'new30']
const promotionPeriods: PromotionPeriod[] = ['yesterday', 'd7', 'd15', 'd30', 'new7', 'new30']
const salesFields = {
  revenue: '支付金额', quantity: '支付件数', buyers: '支付买家数', visitors: '商品访客数',
  addToCart: '商品加购件数', refunds: '成功退款金额', views: '商品浏览量', favorites: '商品收藏人数',
  cartBuyers: '商品加购人数', orderBuyers: '下单买家数', orderItems: '下单件数',
  orderAmount: '下单金额', newPaymentBuyers: '支付新买家数', oldPaymentBuyers: '支付老买家数',
  oldPaymentAmount: '老买家支付金额',
}
const promotionFields = {
  spend: '花费', revenue: '直接成交金额', totalRevenue: '总成交金额', carts: '总购物车数',
  directCarts: '直接购物车数', clicks: '点击量', impressions: '展现量', transactions: '总成交笔数',
  directTransactions: '直接成交笔数', customers: '成交人数', newCustomers: '成交新客数',
  customerRatioSum: '成交新客占比',
}

export function numberValue(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const result = Number(value)
  return Number.isFinite(result) ? result : null
}
export function divide(top: number | null, bottom: number | null) {
  return top !== null && bottom !== null && bottom > 0 ? top / bottom : null
}
function add(...values: Array<number | null>) {
  const present = values.filter((value): value is number => value !== null)
  return present.length ? present.reduce((total, value) => total + value, 0) : null
}
function text(value: unknown) { return typeof value === 'string' && value.trim() ? value.trim() : null }
export function shiftDate(date: string, days: number) {
  const result = new Date(date + 'T00:00:00Z')
  result.setUTCDate(result.getUTCDate() + days)
  return result.toISOString().slice(0, 10)
}
export function calendarWindows(asOf: string) {
  const weekday = new Date(asOf + 'T00:00:00Z').getUTCDay()
  const monday = shiftDate(asOf, -((weekday + 6) % 7))
  return { asOf, d7: shiftDate(asOf, -6), d30: shiftDate(asOf, -29), d15: shiftDate(asOf, -14),
    previous7Start: shiftDate(asOf, -13), previous7End: shiftDate(asOf, -7),
    monday, weekStart: shiftDate(monday, -6), previousWeekStart: shiftDate(monday, -13), previousWeekEnd: shiftDate(monday, -7),
    yearStart: asOf.slice(0, 4) + '-01-01', monthStart: asOf.slice(0, 7) + '-01' }
}
function periodCondition(period: SalesPeriod | PromotionPeriod, column: string, asOf: string) {
  if (period === 'new7' || period === 'new30') {
    const days = period === 'new7' ? 6 : 29
    return `${column} BETWEEN m.\`上新日期\` AND LEAST(DATE_ADD(m.\`上新日期\`, INTERVAL ${days} DAY), '${asOf}')`
  }
  if (period === 'yesterday') return `${column} = '${asOf}'`
  const length = period === 'd7' ? 7 : period === 'd15' ? 15 : 30
  return `${column} BETWEEN '${shiftDate(asOf, 1 - length)}' AND '${asOf}'`
}
function conditionalSum(condition: string, column: string, alias: string) {
  return `SUM(CASE WHEN ${condition} THEN ${column} END) AS ${quote(alias)}`
}

export async function loadTaobaoRows(connection: PoolConnection, requestedDate?: string) {
  const [bounds] = await connection.query<RowDataPacket[]>(
    'SELECT CAST(MAX(`统计日期`) AS CHAR) AS as_of FROM `运营主表`' + (requestedDate ? ' WHERE `统计日期` <= ?' : ''),
    requestedDate ? [requestedDate] : [],
  )
  const asOf = requestedDate ?? text(bounds[0]?.as_of)
  if (!asOf) return { asOf: null, rows: [] as DataRow[], promotions: [] as DataRow[] }
  const dates = calendarWindows(asOf)
  const aggregates = salesPeriods.flatMap((period) => Object.entries(salesFields).map(([key, field]) =>
    conditionalSum(periodCondition(period, 'o.`统计日期`', asOf), 'o.' + quote(field), `${period}_${key}`)))
  const extraRanges = {
    previous7: `o.\`统计日期\` BETWEEN '${dates.previous7Start}' AND '${dates.previous7End}'`,
    weekly: `o.\`统计日期\` BETWEEN '${dates.weekStart}' AND '${dates.monday}'`,
    previousWeekly: `o.\`统计日期\` BETWEEN '${dates.previousWeekStart}' AND '${dates.previousWeekEnd}'`,
    annual: `o.\`统计日期\` BETWEEN '${dates.yearStart}' AND '${asOf}'`,
    monthly: `o.\`统计日期\` BETWEEN '${dates.monthStart}' AND '${asOf}'`,
  }
  for (const [key, condition] of Object.entries(extraRanges)) if (key !== 'annual' && key !== 'monthly') {
    aggregates.push(conditionalSum(condition, 'o.`支付金额`', key + '_revenue'))
  }
  const extraAggregates = Object.entries(extraRanges).filter(([key]) => key === 'annual' || key === 'monthly')
    .map(([key, condition]) => conditionalSum(condition, 'o.`支付金额`', key + '_revenue'))
  extraAggregates.push(conditionalSum(extraRanges.monthly, 'o.`支付件数`', 'monthly_quantity'))
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT a.*, latest.\`商品名称\` AS name,
    latest.\`货号\` AS product_no, latest.\`商品状态\` AS status,
    CAST(m.\`上新日期\` AS CHAR) AS arrival_date, m.\`产品类目\` AS product_category,
    m.\`淘宝类目\` AS category, m.\`季节\` AS season, m.\`主图\` AS image, m.\`一口价\` AS price,
    CAST(GREATEST(a.operation_updated, COALESCE(m.\`更新时间\`, a.operation_updated)) AS CHAR) AS refreshed_at
    FROM (SELECT o.\`商品ID\` AS id, MAX(o.\`统计日期\`) AS latest_date,
      MAX(o.\`更新时间\`) AS operation_updated, SUM(o.\`支付金额\`) AS all_revenue,
      ${extraAggregates.join(',\n      ')}
      FROM \`运营主表\` o
      WHERE o.\`统计日期\` <= ? AND TRIM(o.\`商品ID\`) <> '' GROUP BY o.\`商品ID\`) a
    JOIN \`运营主表\` latest ON latest.\`商品ID\` = a.id AND latest.\`统计日期\` = a.latest_date
    LEFT JOIN \`商品主图表\` m ON m.\`商品ID\` = a.id ORDER BY a.id`, [asOf])
  const recentStart = [dates.d30, dates.previousWeekStart].sort()[0]!
  const dailyColumns = ['商品ID', '统计日期', ...new Set(Object.values(salesFields))].map((field) => 'daily.' + quote(field)).join(', ')
  const [periodRows] = await connection.query<RowDataPacket[]>(`SELECT o.\`商品ID\` AS id, ${aggregates.join(',\n    ')}
    FROM (
      SELECT ${dailyColumns} FROM \`运营主表\` daily WHERE daily.\`统计日期\` BETWEEN ? AND ?
      UNION ALL
      SELECT ${dailyColumns} FROM \`商品主图表\` images JOIN \`运营主表\` daily ON daily.\`商品ID\` = images.\`商品ID\`
      WHERE daily.\`统计日期\` BETWEEN images.\`上新日期\` AND LEAST(DATE_ADD(images.\`上新日期\`, INTERVAL 29 DAY), ?)
        AND daily.\`统计日期\` < ?
    ) o LEFT JOIN \`商品主图表\` m ON m.\`商品ID\` = o.\`商品ID\` GROUP BY o.\`商品ID\``, [recentStart, asOf, asOf, recentStart])
  const periodsById = new Map(periodRows.map((row) => [String(row.id), row]))
  for (const row of rows) {
    const values = periodsById.get(String(row.id))
    if (values) Object.assign(row, values)
  }
  const promotionAggregates = promotionPeriods.flatMap((period) => {
    const condition = periodCondition(period, 'p.`日期`', asOf)
    return [
      ...Object.entries(promotionFields).map(([key, field]) => conditionalSum(condition, 'p.' + quote(field), `${period}_${key}`)),
      `AVG(CASE WHEN ${condition} THEN NULLIF(p.\`平均点击花费\`, 0) END) AS ${quote(period + '_averageClickCost')}`,
    ]
  })
  const promotionColumns = ['商品ID', '日期', '场景名字', '计划名字', '更新时间', '平均点击花费',
    ...new Set(Object.values(promotionFields))].map((field) => 'daily.' + quote(field)).join(', ')
  const [promotions] = await connection.query<RowDataPacket[]>(`SELECT p.\`商品ID\` AS id, p.\`场景名字\` AS scene,
    CAST(MAX(p.\`更新时间\`) AS CHAR) AS refreshed_at,
    SUM(CASE WHEN p.\`日期\` BETWEEN '${dates.d30}' AND '${asOf}' THEN NULLIF(p.\`平均点击花费\`, 0) END) AS click_cost_sum,
    COUNT(CASE WHEN p.\`日期\` BETWEEN '${dates.d30}' AND '${asOf}' THEN NULLIF(p.\`平均点击花费\`, 0) END) AS click_cost_count,
    JSON_ARRAYAGG(CASE WHEN p.\`日期\` = '${asOf}' THEN p.\`计划名字\` END) AS plans,
    ${promotionAggregates.join(',\n    ')}
    FROM (
      SELECT ${promotionColumns} FROM \`推广表\` daily WHERE daily.\`日期\` BETWEEN ? AND ?
      UNION ALL
      SELECT ${promotionColumns} FROM \`商品主图表\` images JOIN \`推广表\` daily ON daily.\`商品ID\` = images.\`商品ID\`
      WHERE daily.\`日期\` BETWEEN images.\`上新日期\` AND LEAST(DATE_ADD(images.\`上新日期\`, INTERVAL 29 DAY), ?)
        AND daily.\`日期\` < ?
    ) p LEFT JOIN \`商品主图表\` m ON m.\`商品ID\` = p.\`商品ID\`
    WHERE p.\`场景名字\` IN ('人群推广', '关键词推广')
    GROUP BY p.\`商品ID\`, p.\`场景名字\``, [dates.d30, asOf, asOf, dates.d30])
  return { asOf, rows: rows as DataRow[], promotions: promotions as DataRow[] }
}

export function safeImageUrl(value: unknown): string | null {
  let candidates: unknown[] = [value]
  if (typeof value === 'string' && value.trim().startsWith('[')) {
    try { const parsed: unknown = JSON.parse(value); if (Array.isArray(parsed)) candidates = parsed } catch { /* Treat non-JSON values as URLs. */ }
  }
  for (const candidate of candidates) {
    const url = text(typeof candidate === 'object' && candidate ? (candidate as { url?: unknown }).url : candidate)
    if (!url) continue
    try { const parsed = new URL(url); if (['http:', 'https:'].includes(parsed.protocol)) return parsed.href } catch {
      if (url.startsWith('/product-images/') && !/[\\?#]/.test(url) && !url.split('/').some((segment) => segment === '..')) return url
    }
  }
  return null
}
function promotionMetric(row: DataRow | undefined, period: PromotionPeriod) {
  const value = (key: string) => numberValue(row?.[period + '_' + key])
  return { spend: value('spend'), revenue: value('revenue'), totalRevenue: value('totalRevenue'),
    carts: value('carts'), clicks: value('clicks'), impressions: value('impressions') }
}
function planNames(value: unknown): string | null {
  let names = value
  if (typeof value === 'string' && value.startsWith('[')) {
    try { names = JSON.parse(value) } catch { return null }
  }
  return Array.isArray(names) ? [...new Set(names.map(text).filter((name): name is string => Boolean(name)))].sort().join('、') || null : text(value)
}
function salesMetric(row: DataRow, period: SalesPeriod, promotion: ReturnType<typeof promotionWindow>) {
  const value = (key: string) => numberValue(row[period + '_' + key])
  return { revenue: value('revenue'), quantity: value('quantity'), buyers: value('buyers'), visitors: value('visitors'),
    addToCart: value('addToCart'), cartRate: divide(value('addToCart'), value('visitors')),
    uv: divide(value('revenue'), value('visitors')), conversion: divide(value('buyers'), value('visitors')),
    refundRate: divide(value('refunds'), value('revenue')), promotionCost: promotion.totalSpend,
    promotionRevenue: add(promotion.crowd.revenue, promotion.keyword.revenue),
    promotionTotalRevenue: add(promotion.crowd.totalRevenue, promotion.keyword.totalRevenue) }
}
function promotionWindow(crowd: DataRow | undefined, keyword: DataRow | undefined, period: PromotionPeriod) {
  const crowdMetric = promotionMetric(crowd, period), keywordMetric = promotionMetric(keyword, period)
  return { crowd: crowdMetric, keyword: keywordMetric, totalSpend: add(crowdMetric.spend, keywordMetric.spend) }
}
function rankings(rows: DataRow[], key: string) {
  const ranked = rows.filter((row) => numberValue(row[key]) !== null).sort((a, b) => Number(b[key]) - Number(a[key]))
  const result = new Map<string, number>()
  let rank = 0, previous: number | null = null
  ranked.forEach((row, index) => { const value = Number(row[key]); if (value !== previous) rank = index + 1
    previous = value; result.set(String(row.id), rank) })
  return result
}
function median(values: Array<number | null>) {
  const sorted = values.filter((value): value is number => value !== null).sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length ? sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2 : null
}
export function gradeProducts(products: Array<{ category: string | null, sales: Record<SalesPeriod, ReturnType<typeof salesMetric>>, level: string | null, salesCoefficient: number | null }>) {
  const groups = new Map<string, typeof products>()
  for (const product of products) if (product.category) {
    const group = groups.get(product.category) ?? []; group.push(product); groups.set(product.category, group)
  }
  for (const group of groups.values()) {
    const quantityMedian = median(group.map((p) => p.sales.d30.quantity === null ? null : p.sales.d30.quantity / 30))
    const uvMedian = median(group.map((p) => p.sales.d30.uv)), cartMedian = median(group.map((p) => p.sales.d30.cartRate))
    for (const product of group) {
      if (product.sales.d30.revenue === null) continue
      const metric = product.sales.d30
      const coefficient = Math.max(0.01, Number((0.6 * (divide(metric.quantity === null ? null : metric.quantity / 30, quantityMedian) ?? 0)
        + 0.25 * (divide(metric.uv, uvMedian) ?? 0) + 0.15 * (divide(metric.cartRate, cartMedian) ?? 0)).toFixed(4)))
      product.salesCoefficient = coefficient
      product.level = coefficient < 5 ? 'D滞销款' : coefficient > 20 ? 'A优质款' : coefficient > 10 ? 'B潜力款' : coefficient > 5 ? 'C慢销款' : null
    }
  }
}
export function buildTaobaoProducts(rows: DataRow[], promotionRows: DataRow[], asOf: string) {
  const promotionsById = new Map<string, { crowd?: DataRow, keyword?: DataRow }>()
  for (const row of promotionRows) {
    const id = String(row.id), group = promotionsById.get(id) ?? {}
    if (row.scene === '人群推广') group.crowd = row
    if (row.scene === '关键词推广') group.keyword = row
    promotionsById.set(id, group)
  }
  const currentRanks = rankings(rows, 'weekly_revenue'), previousRanks = rankings(rows, 'previousWeekly_revenue')
  const products = rows.map((row) => {
    const id = String(row.id), { crowd, keyword } = promotionsById.get(id) ?? {}
    const promotions = { yesterday: promotionWindow(crowd, keyword, 'yesterday'), d7: promotionWindow(crowd, keyword, 'd7'), d15: promotionWindow(crowd, keyword, 'd15') }
    const salesPromotions = { d7: promotions.d7, d30: promotionWindow(crowd, keyword, 'd30'), new7: promotionWindow(crowd, keyword, 'new7'), new30: promotionWindow(crowd, keyword, 'new30') }
    const sales = { d7: salesMetric(row, 'd7', salesPromotions.d7), d30: salesMetric(row, 'd30', salesPromotions.d30),
      new7: salesMetric(row, 'new7', salesPromotions.new7), new30: salesMetric(row, 'new30', salesPromotions.new30) }
    const value = (key: string) => numberValue(row[key])
    const promotionTotal = (key: string) => add(numberValue(crowd?.['d30_' + key]), numberValue(keyword?.['d30_' + key]))
    const previousSales = value('previous7_revenue'), itemId = encodeURIComponent(id)
    const rank = currentRanks.get(id), previousRank = previousRanks.get(id)
    return {
      id, recordId: id, name: text(row.name) ?? '未命名商品', productNo: text(row.product_no),
      category: text(row.category), productCategory: text(row.product_category), season: text(row.season),
      arrivalDate: text(row.arrival_date), imageUrl: safeImageUrl(row.image), fixedPrice: value('price'),
      level: null as string | null, salesCoefficient: null as number | null,
      spuOperationStatus: null, cooperationLevel: null as string | null, near15dCooperationVolume: null, near15dPost: null, near15dHitNum: null,
      designer: null, pricing: null, designSellingPoint: null, designCategory: null,
      rankChange: rank !== undefined && previousRank !== undefined ? previousRank - rank : null,
      salesChange: previousSales !== null && previousSales > 0 && sales.d7.revenue !== null ? (sales.d7.revenue - previousSales) / previousSales : null,
      taobaoUrl: `https://item.taobao.com/item.htm?id=${itemId}`,
      backendEditUrl: `https://item.upload.taobao.com/sell/v2/publish.htm?itemId=${itemId}&fromAIPublish=true`,
      crowdPlanUrl: `https://one.alimama.com/index.html?spm=a21dvs.28490323.cf182d077.de22e78c2.2b022c1bJFTq6l#!/manage/display?spm=a21dvs.28490323.cf182d077.de22e78c2.2b022c1bJFTq6l&offset=0&searchKey=itemId&searchValue=${itemId}`,
      keywordPlanUrl: `https://one.alimama.com/index.html?spm=a21dvs.28490323.cf182d077.de22e78c2.2b02645eWiXqu6#!/manage/search?spm=&mx_bizCode=onebpSearch&bizCode=onebpSearch&tab=campaign&startTime=2026-11-19&endTime=2026-11-19&offset=0&searchKey=itemId&searchValue=${itemId}`,
      crowdPlan: planNames(crowd?.plans), keywordPlan: planNames(keyword?.plans), crowdDiagnosis: null as string | null, keywordDiagnosis: null as string | null,
      crowdAdjustment: null as string | null, keywordAdjustment: null as string | null, sales, promotions, salesPromotions,
      inventory: { available: null, sellable: null, future: null, actual: null, estimatedReplenishment: null,
        availableTurnover: null, futureTurnover: null, warning: null, warningDetail: null, syncStatus: null },
      businessConsult: { statisticsDate: asOf, status: text(row.status), visitors: sales.d30.visitors, views: value('d30_views'),
        averageDwellSeconds: null, detailBounceRate: null, favorites: value('d30_favorites'), cartItems: sales.d30.addToCart,
        cartBuyers: value('d30_cartBuyers'), orderBuyers: value('d30_orderBuyers'), orderItems: value('d30_orderItems'),
        orderAmount: value('d30_orderAmount'), orderConversion: divide(value('d30_orderBuyers'), sales.d30.visitors),
        paymentBuyers: sales.d30.buyers, paymentItems: sales.d30.quantity, paymentAmount: sales.d30.revenue,
        paymentConversion: sales.d30.conversion, newPaymentBuyers: value('d30_newPaymentBuyers'), oldPaymentBuyers: value('d30_oldPaymentBuyers'),
        oldPaymentAmount: value('d30_oldPaymentAmount'), groupPurchaseAmount: null, visitorValue: sales.d30.uv,
        refundAmount: value('d30_refunds'), competitiveness: null, annualPaymentAmount: value('annual_revenue'),
        monthlyPaymentAmount: value('monthly_revenue'), monthlyPaymentItems: value('monthly_quantity'), searchConversion: null,
        searchVisitors: null, searchPaymentBuyers: null, detailConversion: null, detailDealShare: null },
      operation: { crowdRoi: divide(salesPromotions.d30.crowd.totalRevenue, salesPromotions.d30.crowd.spend), promotionCost30d: salesPromotions.d30.totalSpend,
        averageClickCost: divide(add(numberValue(crowd?.click_cost_sum), numberValue(keyword?.click_cost_sum)),
          add(numberValue(crowd?.click_cost_count), numberValue(keyword?.click_cost_count))), addToCartCost: null, addToCartRate: null,
        directCartCount: promotionTotal('directCarts'), directTransactions: promotionTotal('directTransactions'),
        directTransactionRate: divide(promotionTotal('directTransactions'), promotionTotal('directCarts')),
        newCustomerRatio: divide(promotionTotal('customers'), promotionTotal('customerRatioSum')),
        salesWarning: null, cooperationLevel: null as string | null, statisticalInterval: `${shiftDate(asOf, -29)} ~ ${asOf}`,
        paidRoi: divide(promotionTotal('totalRevenue'), salesPromotions.d30.totalSpend),
        dailyQuantity30d: sales.d30.quantity === null ? null : sales.d30.quantity / 30,
        revenueShare30d: divide(sales.d30.revenue, value('all_revenue')) },
      dataLinked: Boolean(crowd || keyword),
      refreshedAt: [text(row.refreshed_at), text(crowd?.refreshed_at), text(keyword?.refreshed_at)].filter((v): v is string => Boolean(v)).sort().at(-1) ?? null,
    }
  })
  gradeProducts(products)
  return products
}
