import type { HistoryState, LocationQuery } from 'vue-router'
import { useRoute, useRouter } from 'vue-router'
import { computed, reactive, watch } from 'vue'
import type { PromotionRange, SalesPeriod, TaobaoGalleryProduct } from '../api/taobao'
import { taobaoPromotionMetrics, taobaoPromotionRoi, taobaoSalesMetrics } from './taobao-metrics'
import { matchesTaobaoPromotionPlan, taobaoSelectedPlan } from './taobao-promotion-plans'
import { adjustmentText, bagAdjustmentOptions, bagAdjustmentValue, spuStatusValue, taobaoSortOptions, withinRange } from './taobao-filters'
import { matchesYesterdayAdjustment, yesterdayDiagnosisDate } from './taobao-diagnosis-date'

export type TaobaoMetricTab = 'sales' | 'crowd' | 'keyword'

export interface TaobaoDimensionFilters {
  minSales: string
  maxSales: string
  minPromotion: string
  maxPromotion: string
  spuStatuses: string[]
  cooperations: string[]
  diagnosisTab: 'crowd' | 'keyword'
  diagnosisStatuses: string[]
  bagAdjustmentTab: 'crowd' | 'keyword'
  bagAdjustments: string[]
}

export interface TaobaoGalleryState extends TaobaoDimensionFilters {
  view: 'sales' | 'promotion'
  galleryMetricTab: TaobaoMetricTab
  period: SalesPeriod
  promotionRange: PromotionRange
  selectedCategories: string[]
  season: string
  seasonYear: string
  level: string
  arrivalDate: string
  arrivalFrom: string
  arrivalTo: string
  planFilter: string
  adPlanFilter: string
  adAdjustments: string[]
  keyword: string
  sortBy: string
  sortOrder: 'asc' | 'desc'
}

export const hiddenTaobaoCategories = new Set(['无效商品', '短裤', '打底裤', '休闲运动套装'])

export function emptyTaobaoDimensionFilters(): TaobaoDimensionFilters {
  return {
    minSales: '', maxSales: '', minPromotion: '', maxPromotion: '',
    spuStatuses: [], cooperations: [], diagnosisTab: 'crowd', diagnosisStatuses: [],
    bagAdjustmentTab: 'crowd', bagAdjustments: [],
  }
}

export function createTaobaoGalleryState(): TaobaoGalleryState {
  return {
    ...emptyTaobaoDimensionFilters(),
    view: 'sales', galleryMetricTab: 'sales', period: 'd7', promotionRange: 'd7',
    selectedCategories: [], season: '', seasonYear: '', level: '',
    arrivalDate: '', arrivalFrom: '', arrivalTo: '', planFilter: '', adPlanFilter: '',
    adAdjustments: [], keyword: '', sortBy: 'sales', sortOrder: 'desc',
  }
}

export function setTaobaoGalleryMetricTab(state: TaobaoGalleryState, next: TaobaoMetricTab) {
  state.galleryMetricTab = next
  state.view = next === 'sales' ? 'sales' : 'promotion'
  state.adAdjustments = []
  state.sortBy = next === 'sales' ? 'sales' : 'spend'
}

export function setTaobaoDashboardView(state: TaobaoGalleryState, view: TaobaoGalleryState['view']) {
  setTaobaoGalleryMetricTab(state, view === 'sales' ? 'sales' : state.galleryMetricTab === 'sales' ? 'crowd' : state.galleryMetricTab)
}

export function reconcileTaobaoGalleryCategories(
  state: Pick<TaobaoGalleryState, 'selectedCategories'>,
  products: readonly Pick<TaobaoGalleryProduct, 'category'>[],
) {
  if (!products.length || !state.selectedCategories.length) return false
  const available = new Set(products.filter(product => !hiddenTaobaoCategories.has(product.category ?? ''))
    .map(product => product.category || '未分类'))
  const selected = state.selectedCategories.filter(category => available.has(category))
  if (selected.length === state.selectedCategories.length) return false
  state.selectedCategories = selected
  return true
}

export function readTaobaoGalleryState(query: LocationQuery): TaobaoGalleryState {
  const state = createTaobaoGalleryState()
  if (typeof query.gallery !== 'string') return state
  let value: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(query.gallery)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return state
    value = parsed as Record<string, unknown>
  } catch { return state }

  for (const key of ['season', 'seasonYear', 'level', 'arrivalDate', 'arrivalFrom', 'arrivalTo', 'planFilter', 'adPlanFilter', 'keyword'] as const) {
    if (typeof value[key] === 'string') state[key] = value[key]
  }
  for (const key of ['selectedCategories', 'adAdjustments', 'cooperations', 'spuStatuses', 'diagnosisStatuses'] as const) {
    const values = value[key]
    if (Array.isArray(values)) state[key] = values.filter((item): item is string => typeof item === 'string')
  }
  if (Array.isArray(value.bagAdjustments)) state.bagAdjustments = bagAdjustmentOptions
    .filter(option => (value.bagAdjustments as unknown[]).includes(option.value)).map(option => option.value)
  for (const key of ['minSales', 'maxSales', 'minPromotion', 'maxPromotion'] as const) {
    const amount = value[key]
    if (typeof amount === 'string' && amount.trim() && Number.isFinite(Number(amount)) && Number(amount) >= 0) state[key] = amount.trim()
  }
  if (value.view === 'promotion') state.view = value.view
  if (value.galleryMetricTab === 'crowd' || value.galleryMetricTab === 'keyword') state.galleryMetricTab = value.galleryMetricTab
  if (value.period === 'd30' || value.period === 'new7' || value.period === 'new30') state.period = value.period
  if (value.promotionRange === 'yesterday' || value.promotionRange === 'd15') state.promotionRange = value.promotionRange
  if (state.galleryMetricTab !== 'sales') state.view = 'promotion'
  else if (state.view === 'promotion') state.galleryMetricTab = 'crowd'
  state.planFilter = taobaoSelectedPlan(state)
  state.adPlanFilter = ''
  if (value.diagnosisTab === 'keyword') state.diagnosisTab = value.diagnosisTab
  if (value.bagAdjustmentTab === 'keyword') state.bagAdjustmentTab = value.bagAdjustmentTab
  if (value.sortOrder === 'asc') state.sortOrder = value.sortOrder
  state.sortBy = taobaoSortOptions(state.galleryMetricTab).find((option) => option.value === value.sortBy)?.value
    ?? (state.galleryMetricTab === 'sales' ? 'sales' : 'spend')
  return state
}

const galleryStorageKey = 'taobao.gallery.filters.v1'
const galleryHistoryKey = 'taobaoGallery'
let lastGallerySnapshot: string | undefined

export function useTaobaoGalleryState() {
  const route = useRoute()
  const router = useRouter()

  function cachedSnapshot() {
    for (const storage of ['sessionStorage', 'localStorage'] as const) {
      try {
        const value = window[storage].getItem(galleryStorageKey)
        if (value) return value
      } catch { /* Keep navigation working when browser storage is unavailable. */ }
    }
    return lastGallerySnapshot
  }

  function restore() {
    const historySnapshot: unknown = window.history.state?.[galleryHistoryKey]
    const value = typeof route.query.gallery === 'string' ? route.query.gallery
      : typeof historySnapshot === 'string' ? historySnapshot : cachedSnapshot()
    return readTaobaoGalleryState({ gallery: value ?? null })
  }

  const state = reactive(restore())
  watch(() => state.galleryMetricTab, tab => { state.view = tab === 'sales' ? 'sales' : 'promotion' }, { flush: 'sync' })
  const serialized = computed(() => JSON.stringify(state))
  const navigationState = computed<HistoryState>(() => ({ [galleryHistoryKey]: serialized.value }))

  function persist(value: string) {
    lastGallerySnapshot = value
    for (const storage of ['sessionStorage', 'localStorage'] as const) {
      try { window[storage].setItem(galleryStorageKey, value) } catch { /* The current page still keeps its reactive state. */ }
    }
    // A back/forward navigation may already point history at another entry.
    if (window.history.state?.current !== route.fullPath) return
    try {
      window.history.replaceState({ ...window.history.state, [galleryHistoryKey]: value }, '')
    } catch { /* Storage remains available for a later page refresh. */ }
  }

  function cleanLegacyQuery() {
    if (!Object.prototype.hasOwnProperty.call(route.query, 'gallery')) return
    const query = { ...route.query }
    delete query.gallery
    void router.replace({ query, state: navigationState.value })
  }

  watch(serialized, persist, { immediate: true, flush: 'sync' })
  watch(() => route.fullPath, () => {
    Object.assign(state, restore())
    cleanLegacyQuery()
  }, { flush: 'post' })
  cleanLegacyQuery()
  return { state, navigationState }
}

export function taobaoDetailTab(tab: TaobaoMetricTab) {
  return tab === 'sales' ? 'detail' : tab
}

export function matchesTaobaoAdjustment(product: TaobaoGalleryProduct, tab: TaobaoMetricTab, value: string) {
  const adjustment = tab === 'keyword' ? product.keywordAdjustment : product.crowdAdjustment
  return Boolean(adjustment?.includes(adjustmentText(value)))
}

export function matchesTaobaoOverview(product: TaobaoGalleryProduct, state: TaobaoGalleryState, includePlan = true) {
  const date = product.arrivalDate?.slice(0, 10) ?? ''
  if (state.selectedCategories.length && !state.selectedCategories.includes(product.category || '未分类')) return false
  if (state.season && product.season?.match(/[春夏秋冬]/)?.[0] !== state.season) return false
  if (state.seasonYear && date.slice(0, 4) !== state.seasonYear) return false
  if (state.level && product.level !== state.level) return false
  if (state.view === 'sales') {
    if (state.arrivalFrom && date < state.arrivalFrom) return false
    if (state.arrivalTo && date > state.arrivalTo) return false
    if (state.arrivalDate && date !== state.arrivalDate) return false
  }
  return !includePlan || matchesTaobaoPromotionPlan(product, taobaoSelectedPlan(state), state.view === 'sales' ? state.period : state.promotionRange)
}

export function matchesTaobaoDimensions(product: TaobaoGalleryProduct, state: TaobaoDimensionFilters) {
  if (state.cooperations.length && !state.cooperations.includes(product.cooperationLevel?.trim() || '__none__')) return false
  if (state.spuStatuses.length && !state.spuStatuses.includes(spuStatusValue(product.spuOperationStatus))) return false
  if (state.bagAdjustments.length && !state.bagAdjustments.includes(bagAdjustmentValue(
    state.bagAdjustmentTab === 'keyword' ? product.keywordBagAdjustment : product.crowdBagAdjustment,
  ))) return false
  return !state.diagnosisStatuses.length || state.diagnosisStatuses.some((value) => matchesTaobaoAdjustment(product, state.diagnosisTab, value))
}

export function taobaoBagAdjustmentCounts(products: readonly TaobaoGalleryProduct[], channel: 'crowd' | 'keyword') {
  const counts: Record<string, number> = Object.fromEntries(bagAdjustmentOptions.map(option => [option.value, 0]))
  for (const product of products) {
    const value = bagAdjustmentValue(channel === 'keyword' ? product.keywordBagAdjustment : product.crowdBagAdjustment)
    if (value) counts[value] = (counts[value] ?? 0) + 1
  }
  return counts
}

export function matchesTaobaoGalleryBase(product: TaobaoGalleryProduct, state: TaobaoGalleryState, includeRanges = true) {
  if (hiddenTaobaoCategories.has(product.category ?? '')) return false
  if (!matchesTaobaoPromotionPlan(product, taobaoSelectedPlan(state), state.view === 'sales' ? state.period : state.promotionRange)) return false
  const query = state.keyword.trim().toLocaleLowerCase()
  if (query && !`${product.name} ${product.productNo ?? ''} ${product.id}`.toLocaleLowerCase().includes(query)) return false
  if (!includeRanges) return true
  const promotion = state.galleryMetricTab === 'sales'
    ? taobaoSalesMetrics(product, state).promotionCost : taobaoPromotionMetrics(product, state)[state.galleryMetricTab].spend
  return withinRange(product.sales[state.period].revenue, state.minSales, state.maxSales)
    && withinRange(promotion, state.minPromotion, state.maxPromotion)
}

export function taobaoDimensionScope(products: TaobaoGalleryProduct[], state: TaobaoGalleryState, diagnosisDate = yesterdayDiagnosisDate()) {
  return products.filter((product) => matchesTaobaoOverview(product, state)
    && matchesTaobaoGalleryBase(product, state, false)
    && (!state.adAdjustments.length || state.adAdjustments.some((value) => matchesYesterdayAdjustment(product, state.galleryMetricTab, value, diagnosisDate))))
}

function ratio(numerator: number | null, denominator: number | null) {
  return numerator !== null && denominator !== null && denominator > 0 ? numerator / denominator : null
}

export function taobaoProductSortValue(product: TaobaoGalleryProduct, state: TaobaoGalleryState) {
  if (state.galleryMetricTab === 'sales') {
    const item = taobaoSalesMetrics(product, state)
    if (state.sortBy === 'rankChange') return product.rankChange
    if (state.sortBy === 'salesChange') return product.salesChange
    if (state.sortBy === 'visitors') return item.visitors
    if (state.sortBy === 'uvValue') return item.uv
    if (state.sortBy === 'refundRate') return item.refundRate
    if (state.sortBy === 'promotionCost') return item.promotionCost
    if (state.sortBy === 'crowdSpend') return taobaoPromotionMetrics(product, state).crowd.spend
    if (state.sortBy === 'keywordSpend') return taobaoPromotionMetrics(product, state).keyword.spend
    return item.revenue
  }
  const metric = taobaoPromotionMetrics(product, state)[state.galleryMetricTab]
  if (state.sortBy === 'addToCartCost') return ratio(metric.spend, metric.carts)
  if (state.sortBy === 'roi') return taobaoPromotionRoi(metric)
  return metric.spend
}

export function filterTaobaoGalleryProducts(products: TaobaoGalleryProduct[], state: TaobaoGalleryState, diagnosisDate = yesterdayDiagnosisDate()) {
  const rows = products.filter((product) => matchesTaobaoOverview(product, state)
    && matchesTaobaoDimensions(product, state) && matchesTaobaoGalleryBase(product, state)
    && (!state.adAdjustments.length || state.adAdjustments.some((value) => matchesYesterdayAdjustment(product, state.galleryMetricTab, value, diagnosisDate))))
  const direction = state.sortOrder === 'desc' ? -1 : 1
  return rows.sort((left, right) => {
    const a = taobaoProductSortValue(left, state)
    const b = taobaoProductSortValue(right, state)
    if (a === null) return b === null ? 0 : 1
    if (b === null) return -1
    return direction * (a - b)
  })
}
