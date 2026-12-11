import { apiRequest, apiUrl } from './client'

export type SalesPeriod = 'd7' | 'd30' | 'new7' | 'new30'
export type PromotionRange = 'yesterday' | 'd7' | 'd15'
export type PromotionPlanPeriod = PromotionRange | SalesPeriod

export interface SalesMetrics {
  revenue: number | null
  quantity: number | null
  buyers: number | null
  visitors: number | null
  addToCart: number | null
  cartRate: number | null
  uv: number | null
  conversion: number | null
  refundRate: number | null
  promotionCost: number | null
  promotionRevenue: number | null
  promotionTotalRevenue?: number | null
}

export interface PromotionMetrics {
  spend: number | null
  revenue: number | null
  totalRevenue?: number | null
  carts: number | null
  clicks: number | null
  impressions: number | null
}

export interface PromotionWindow {
  crowd: PromotionMetrics
  keyword: PromotionMetrics
  totalSpend: number | null
}

export interface TaobaoPromotionPlan {
  name: string
  channel: 'crowd' | 'keyword'
  metrics: Record<PromotionPlanPeriod, PromotionMetrics & { recordCount?: number }>
}

export interface TaobaoProduct {
  recordId: string
  id: string
  name: string
  productNo: string | null
  category: string | null
  productCategory?: string | null
  season: string | null
  level: string | null
  salesCoefficient?: number | null
  spuOperationStatus: string | null
  cooperationLevel: string | null
  near15dCooperationVolume: number | null
  near15dPost: number | null
  near15dHitNum: number | null
  designer: string | null
  rankChange: number | null
  salesChange: number | null
  arrivalDate: string | null
  imageUrl: string | null
  taobaoUrl: string | null
  backendEditUrl: string | null
  crowdPlanUrl: string | null
  keywordPlanUrl: string | null
  fixedPrice: number | null
  pricing: string | null
  designSellingPoint: string | null
  designCategory: string | null
  crowdPlan: string | null
  keywordPlan: string | null
  crowdDiagnosis: string | null
  keywordDiagnosis: string | null
  crowdAdjustment: string | null
  keywordAdjustment: string | null
  crowdBagAdjustment?: string | null
  keywordBagAdjustment?: string | null
  crowdDiagnosisDate?: string | null
  keywordDiagnosisDate?: string | null
  sales: Record<SalesPeriod, SalesMetrics>
  promotions: Record<PromotionRange, PromotionWindow>
  salesPromotions?: Record<SalesPeriod, PromotionWindow>
  promotionPlans?: TaobaoPromotionPlan[]
  inventory: {
    available: number | null
    sellable: number | null
    future: number | null
    actual: number | null
    estimatedReplenishment: number | null
    availableTurnover: number | null
    futureTurnover: number | null
    warning: string | null
    warningDetail: string | null
    syncStatus: string | null
  }
  businessConsult: {
    statisticsDate: string | null
    status: string | null
    visitors: number | null
    views: number | null
    averageDwellSeconds: number | null
    detailBounceRate: number | null
    favorites: number | null
    cartItems: number | null
    cartBuyers: number | null
    orderBuyers: number | null
    orderItems: number | null
    orderAmount: number | null
    orderConversion: number | null
    paymentBuyers: number | null
    paymentItems: number | null
    paymentAmount: number | null
    paymentConversion: number | null
    newPaymentBuyers: number | null
    oldPaymentBuyers: number | null
    oldPaymentAmount: number | null
    groupPurchaseAmount: number | null
    visitorValue: number | null
    refundAmount: number | null
    competitiveness: string | null
    annualPaymentAmount: number | null
    monthlyPaymentAmount: number | null
    monthlyPaymentItems: number | null
    searchConversion: number | null
    searchVisitors: number | null
    searchPaymentBuyers: number | null
    detailConversion: number | null
    detailDealShare: number | null
  }
  operation: {
    crowdRoi: number | null
    promotionCost30d: number | null
    averageClickCost: number | null
    addToCartCost: number | null
    addToCartRate: number | null
    directCartCount: number | null
    directTransactions: number | null
    directTransactionRate: number | null
    newCustomerRatio: number | null
    salesWarning: string | null
    cooperationLevel: string | null
    statisticalInterval: string | null
    paidRoi?: number | null
    dailyQuantity30d?: number | null
    revenueShare30d?: number | null
  }
  dataLinked: boolean
  refreshedAt: string | null
}

export type TaobaoGalleryProduct = Omit<TaobaoProduct,
  'inventory' | 'businessConsult' | 'operation' | 'taobaoUrl' | 'backendEditUrl' |
  'crowdPlanUrl' | 'keywordPlanUrl' | 'pricing' | 'designSellingPoint' | 'designCategory'>

export interface TaobaoDashboardResponse {
  cacheRevision: string
  products: TaobaoGalleryProduct[]
  totalCount: number
  linkedCount: number
  truncated: boolean
  refreshedAt: string | null
  statisticsDate?: string | null
}

export function getTaobaoDashboard(signal?: AbortSignal): Promise<TaobaoDashboardResponse> {
  return apiRequest<TaobaoDashboardResponse>('taobao/dashboard?view=gallery', { signal })
}

export function subscribeTaobaoDashboard(listener: (revision: string) => void) {
  const events = new EventSource(apiUrl('taobao/dashboard/events'), { withCredentials: true })
  events.onmessage = event => {
    try {
      const value = JSON.parse(event.data) as { cacheRevision?: unknown }
      if (typeof value.cacheRevision === 'string' && value.cacheRevision) listener(value.cacheRevision)
    } catch { /* A reconnect snapshot will recover a malformed or interrupted event. */ }
  }
  return () => events.close()
}

export function refreshTaobaoDashboard(): Promise<TaobaoDashboardResponse> {
  return apiRequest<TaobaoDashboardResponse>('taobao/dashboard/refresh?view=gallery', { method: 'POST' })
}

export function getTaobaoProduct(recordId: string): Promise<{ product: TaobaoProduct }> {
  return apiRequest<{ product: TaobaoProduct }>('taobao/products/' + encodeURIComponent(recordId))
}
