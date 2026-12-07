import type { PromotionMetrics, PromotionPlanPeriod, PromotionRange, PromotionWindow, TaobaoGalleryProduct, TaobaoPromotionPlan } from '../api/taobao'

export function taobaoSelectedPlan(state: { planFilter?: string, adPlanFilter?: string }) {
  return state.planFilter || state.adPlanFilter || ''
}

const emptyMetric = (): PromotionMetrics => ({ spend: null, revenue: null, totalRevenue: null, carts: null, clicks: null, impressions: null })
const emptyWindow = (): PromotionWindow => ({ crowd: emptyMetric(), keyword: emptyMetric(), totalSpend: null })
const sum = (values: (number | null | undefined)[]) => {
  const present = values.filter((value): value is number => value != null && Number.isFinite(value))
  return present.length ? present.reduce((total, value) => total + value, 0) : null
}
function matchingPlans(product: Pick<TaobaoGalleryProduct, 'promotionPlans'>, range: PromotionPlanPeriod, filter: string) {
  const [channel, kind] = filter.split('|')
  return (product.promotionPlans ?? []).filter(plan => {
    const metric = plan.metrics[range]
    return plan.channel === channel && Boolean(kind && plan.name.includes(kind)) && metric != null
      && ((metric.recordCount ?? 0) > 0 || [metric.spend, metric.revenue, metric.totalRevenue, metric.carts, metric.clicks, metric.impressions].some(value => value != null))
  })
}

export function matchesTaobaoPromotionPlan(product: Pick<TaobaoGalleryProduct, 'promotionPlans'>, filter: string, range: PromotionPlanPeriod) {
  return !filter || matchingPlans(product, range, filter).length > 0
}

export function taobaoPromotionPlanWindow(product: Pick<TaobaoGalleryProduct, 'promotionPlans'>, range: PromotionPlanPeriod, filter: string): PromotionWindow {
  const plans = matchingPlans(product, range, filter)
  const aggregate = (channel: TaobaoPromotionPlan['channel']): PromotionMetrics => {
    const items = plans.filter(plan => plan.channel === channel).map(plan => plan.metrics[range])
    return { spend: sum(items.map(item => item.spend)), revenue: sum(items.map(item => item.revenue)),
      totalRevenue: sum(items.map(item => item.totalRevenue)), carts: sum(items.map(item => item.carts)),
      clicks: sum(items.map(item => item.clicks)), impressions: sum(items.map(item => item.impressions)) }
  }
  const crowd = aggregate('crowd'), keyword = aggregate('keyword')
  return { crowd, keyword, totalSpend: sum([crowd.spend, keyword.spend]) }
}

export function taobaoPromotionWindow(product: TaobaoGalleryProduct, range: PromotionPlanPeriod, filter = ''): PromotionWindow {
  if (filter) return taobaoPromotionPlanWindow(product, range, filter)
  if (range === 'yesterday' || range === 'd15') return product.promotions[range]
  return product.salesPromotions?.[range] ?? (range === 'd7' ? product.promotions.d7 : emptyWindow())
}

const groups = [
  ['crowd', '主推'], ['keyword', '主推'], ['crowd', '动销'], ['keyword', '动销'],
  ['crowd', '测款'], ['crowd', '放量'], ['keyword', '放量'],
] as const

export function taobaoPromotionPlanPoints(
  products: readonly Pick<TaobaoGalleryProduct, 'id' | 'promotionPlans'>[],
  range: PromotionRange,
  selectedPlan = '',
) {
  const seen = new Set<string>()
  const plans = products.filter(product => {
    if (seen.has(product.id)) return false
    seen.add(product.id)
    return true
  }).flatMap(product => product.promotionPlans ?? [])
  return groups.filter(([channel, kind]) => !selectedPlan || selectedPlan === `${channel}|${kind}`)
    .map(([channel, kind]) => {
      const items = plans.filter(plan => plan.channel === channel && plan.name.includes(kind)).map(plan => plan.metrics[range]).filter(item => item != null)
      const spend = sum(items.map(item => item.spend)), revenue = sum(items.map(item => item.totalRevenue))
      const carts = sum(items.map(item => item.carts))
      return { key: `${channel}|${kind}`, label: `${channel === 'crowd' ? '人群' : '关键词'}${kind}`,
        primary: spend ?? 0, secondary: revenue ?? 0, carts,
        roi: revenue != null && spend != null && spend > 0 ? revenue / spend : 0,
        addCost: spend != null && carts != null && carts > 0 ? spend / carts : 0 }
    }).filter(point => point.primary > 0 || point.secondary > 0)
}
