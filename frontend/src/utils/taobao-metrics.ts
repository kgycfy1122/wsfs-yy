import type { PromotionMetrics, PromotionRange, SalesPeriod, TaobaoGalleryProduct } from '../api/taobao'

export function taobaoPromotionRoi(metric: PromotionMetrics): number | null {
  return metric.totalRevenue != null && metric.spend != null && metric.spend > 0
    ? metric.totalRevenue / metric.spend : null
}

export function taobaoPromotionMetrics(product: TaobaoGalleryProduct, state: {
  view: 'sales' | 'promotion'
  period: SalesPeriod
  promotionRange: PromotionRange
}) {
  return state.view === 'sales' && product.salesPromotions
    ? product.salesPromotions[state.period] : product.promotions[state.promotionRange]
}
