import type { PromotionMetrics, PromotionRange, SalesPeriod, TaobaoGalleryProduct } from '../api/taobao'
import { taobaoPromotionWindow, taobaoSelectedPlan } from './taobao-promotion-plans'

export function taobaoLaunchDateRequired(state: {
  view: 'sales' | 'promotion'; period: SalesPeriod; arrivalDate: string; arrivalFrom: string; arrivalTo: string
}) {
  if (state.view !== 'sales' || !['new7', 'new30'].includes(state.period)) return false
  const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
    && new Date(value + 'T00:00:00Z').toISOString().slice(0,10) === value
  const dates = [state.arrivalDate, state.arrivalFrom, state.arrivalTo].filter(Boolean)
  return !dates.length || dates.some(value => !validDate(value))
    || Boolean(state.arrivalFrom && state.arrivalTo && state.arrivalFrom > state.arrivalTo)
}

export function taobaoPromotionRoi(metric: PromotionMetrics): number | null {
  return metric.totalRevenue != null && metric.spend != null && metric.spend > 0
    ? metric.totalRevenue / metric.spend : null
}

export function taobaoPromotionMetrics(product: TaobaoGalleryProduct, state: {
  view: 'sales' | 'promotion'
  galleryMetricTab?: 'sales' | 'crowd' | 'keyword'
  period: SalesPeriod
  promotionRange: PromotionRange
  planFilter?: string
  adPlanFilter?: string
}) {
  const sales = state.galleryMetricTab === 'sales' || (!state.galleryMetricTab && state.view === 'sales')
  return taobaoPromotionWindow(product, sales ? state.period : state.promotionRange, taobaoSelectedPlan(state))
}

export function taobaoSalesMetrics(product: TaobaoGalleryProduct, state: { period: SalesPeriod, planFilter?: string, adPlanFilter?: string }) {
  const sales = product.sales[state.period], filter = taobaoSelectedPlan(state)
  if (!filter) return sales
  const window = taobaoPromotionWindow(product, state.period, filter)
  const add = (values: (number | null | undefined)[]) => {
    const present = values.filter((value): value is number => value != null && Number.isFinite(value))
    return present.length ? present.reduce((total, value) => total + value, 0) : null
  }
  return { ...sales, promotionCost: window.totalSpend,
    promotionRevenue: add([window.crowd.revenue, window.keyword.revenue]),
    promotionTotalRevenue: add([window.crowd.totalRevenue, window.keyword.totalRevenue]) }
}
