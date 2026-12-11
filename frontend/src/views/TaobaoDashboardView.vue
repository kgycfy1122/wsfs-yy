<script setup lang='ts'>
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, toRefs, watch } from 'vue'
import type { CSSProperties } from 'vue'
import { CalendarClock, RefreshCw } from '@lucide/vue'
import TaobaoDimensionFilter from '../components/TaobaoDimensionFilter.vue'
import TaobaoFilterTemplates from '../components/TaobaoFilterTemplates.vue'
import AppDateRange from '../components/AppDateRange.vue'
import AppMultiSelect from '../components/AppMultiSelect.vue'
import AppSelect from '../components/AppSelect.vue'
import AppYearSeasonFilter from '../components/AppYearSeasonFilter.vue'
import TaobaoProductCard from '../components/TaobaoProductCard.vue'
import TaobaoRulesDialog from '../components/TaobaoRulesDialog.vue'
import TaobaoTrendChart, { type TaobaoTrendPoint } from '../components/TaobaoTrendChart.vue'
import { getTaobaoDashboard, refreshTaobaoDashboard, subscribeTaobaoDashboard, type TaobaoDashboardResponse, type PromotionRange, type SalesPeriod, type TaobaoGalleryProduct } from '../api/taobao'
import { createRevisionUpdater } from '../utils/live-cache'
import { compareTaobaoCategories } from '../utils/taobao-categories'
import { taobaoLaunchDateRequired, taobaoPromotionMetrics, taobaoSalesMetrics } from '../utils/taobao-metrics'
import { matchesTaobaoPromotionPlan, taobaoPromotionPlanPoints, taobaoPromotionWindow } from '../utils/taobao-promotion-plans'
import { matchesYesterdayAdjustment, useYesterdayDiagnosisDate } from '../utils/taobao-diagnosis-date'
import { adjustmentOptions, cooperationOptions, diagnosisOptions, emptyDimensionFilters, toggleValue, adjustmentMatchesStatus, withinRange, dimensionRangeHint, taobaoSortOptions, type DimensionFilterDraft } from '../utils/taobao-filters'
import { taobaoPlanFilterOptions as adPlanFilterOptions } from '../utils/taobao-plans'
import {
  useTaobaoGalleryState, filterTaobaoGalleryProducts, taobaoDimensionScope, reconcileTaobaoGalleryCategories,
  matchesTaobaoOverview, matchesTaobaoDimensions, taobaoBagAdjustmentCounts, setTaobaoDashboardView, setTaobaoGalleryMetricTab,
  hiddenTaobaoCategories as hiddenDisplayCategories,
} from '../utils/taobao-gallery'

type DashboardView = 'sales' | 'promotion'
type GalleryMetricTab = 'sales' | 'crowd' | 'keyword'

const { state: galleryState, navigationState: galleryNavigationState } = useTaobaoGalleryState()
const yesterdayDiagnosis = useYesterdayDiagnosisDate()
const {
  view, galleryMetricTab, period, promotionRange, selectedCategories, season, seasonYear, level,
  arrivalDate, arrivalFrom, arrivalTo, planFilter, adPlanFilter, adAdjustments, cooperations,
  spuStatuses, diagnosisTab, diagnosisStatuses, keyword, minSales, maxSales, minPromotion, maxPromotion,
  bagAdjustmentTab, bagAdjustments,
  sortBy, sortOrder,
} = toRefs(galleryState)
const dimensionDraft = reactive<DimensionFilterDraft>(emptyDimensionFilters())
const dimensionError = ref('')
const chartPage = ref(0)
const pageSize = ref(12)
const products = shallowRef<TaobaoGalleryProduct[]>([])
watch([products, selectedCategories], () => {
  reconcileTaobaoGalleryCategories(galleryState, products.value)
}, { immediate: true, flush: 'sync' })
const totalCount = ref(0)
const linkedCount = ref(0)
const truncated = ref(false)
const refreshedAt = ref<string | null>(null)
const loading = ref(true)
const errorMessage = ref('')
const refreshing = ref(false)
const refreshError = ref('')
const rulesOpen = ref(false)
const gallerySentinel = ref<HTMLElement | null>(null)
const quickFiltersRef = ref<HTMLElement | null>(null)
const quickFiltersPinnedRef = ref<HTMLElement | null>(null)
const quickFiltersPinned = ref(false)
const quickFiltersPinnedStyle = ref<CSSProperties>({})
const galleryToolbarRef = ref<HTMLElement | null>(null)
const galleryToolbarPinned = ref(false)
const galleryToolbarPlaceholderHeight = ref(0)
const mergedLeadingRef = ref<HTMLElement | null>(null)
const mergedSortRef = ref<HTMLElement | null>(null)
const mergedAdjustmentsRef = ref<HTMLElement | null>(null)
const mergedSearchRef = ref<HTMLElement | null>(null)
let quickFiltersScroller: HTMLElement | null = null
let quickFiltersResizeObserver: ResizeObserver | null = null
let quickFiltersUpdateFrame = 0
let galleryObserver: IntersectionObserver | null = null

const periodOptions: { value: SalesPeriod; label: string }[] = [
  { value: 'd7', label: '近 7 天' }, { value: 'd30', label: '近 30 天' },
  { value: 'new7', label: '上新 7 天' }, { value: 'new30', label: '上新 30 天' },
]
const promotionOptions: { value: PromotionRange; label: string }[] = [
  { value: 'yesterday', label: '昨日' }, { value: 'd7', label: '近 7 天' }, { value: 'd15', label: '近 15 天' },
]
const salesPeriodsActive = computed(() => view.value === 'sales')
const sortOptions = computed(() => taobaoSortOptions(galleryMetricTab.value))

const displayableCategoryProducts = computed(() => products.value.filter((product) => !hiddenDisplayCategories.has(product.category ?? '')))
const categories = computed(() => unique(displayableCategoryProducts.value.map((product) => product.category)).sort(compareTaobaoCategories))
const categoryOptions = computed(() => [
  ...categories.value,
  ...(displayableCategoryProducts.value.some((product) => !product.category) ? ['未分类'] : []),
].map((value) => ({ value, label: value })))
const seasons = computed(() => unique(products.value.map((product) => seasonName(product.season))))
const years = computed(() => unique(products.value.map((product) => yearOf(product.arrivalDate))).sort((a, b) => b.localeCompare(a)))
const arrivalDates = computed(() => unique(products.value.map((product) => dateValue(product.arrivalDate)))
  .filter((date) => (!arrivalFrom.value || date >= arrivalFrom.value) && (!arrivalTo.value || date <= arrivalTo.value))
  .sort((a, b) => b.localeCompare(a)))
const levelFilterOptions = computed(() => [
  { value: '', label: '商品等级' },
  ...unique(products.value.map((product) => product.level)).map((item) => ({ value: item, label: item })),
])
const arrivalDateFilterOptions = computed(() => [
  { value: '', label: '上新日期' },
  ...arrivalDates.value.map((item) => ({ value: item, label: item })),
])
const salesDimensionFilterCount = computed(() => [
  Boolean(minSales.value || maxSales.value),
  Boolean(minPromotion.value || maxPromotion.value),
  spuStatuses.value.length > 0,
  cooperations.value.length > 0,
  diagnosisStatuses.value.length > 0,
  bagAdjustments.value.length > 0,
].filter(Boolean).length)
const categoryFilterLabel = computed(() => {
  if (selectedCategories.value.length === 0) return '类目'
  if (selectedCategories.value.length === 1) return selectedCategories.value[0]
  return `类目 · ${selectedCategories.value.length}`
})
const periodLabel = computed(() => periodOptions.find((option) => option.value === period.value)?.label ?? '')
const promotionRangeLabel = computed(() => promotionOptions.find((option) => option.value === promotionRange.value)?.label ?? '')
const awaitingLaunchDate = computed(() => taobaoLaunchDateRequired(galleryState))
const overviewFilterProducts = computed(() => products.value.filter(product => matchesTaobaoOverview(product, galleryState, false)))
const overviewDimensionProducts = computed(() => overviewFilterProducts.value.filter(product => matchesTaobaoDimensions(product, galleryState)))
const overviewProducts = computed(() => overviewDimensionProducts.value.filter(product => matchesTaobaoPromotionPlan(product, planFilter.value, view.value === 'sales' ? period.value : promotionRange.value)))

const dimensionScopeProducts = computed(() => taobaoDimensionScope(products.value, galleryState, yesterdayDiagnosis.value))
const cooperationCounts = computed(() => Object.fromEntries(cooperationOptions.map((option) => [
  option.value,
  dimensionScopeProducts.value.filter((product) => (product.cooperationLevel?.trim() || '__none__') === option.value).length,
])))
const bagAdjustmentCounts = computed(() => taobaoBagAdjustmentCounts(dimensionScopeProducts.value, dimensionDraft.bagAdjustmentTab))
const diagnosisCounts = computed(() => Object.fromEntries(diagnosisOptions.map((option) => [
  option.value,
  dimensionScopeProducts.value.filter((product) => adjustmentMatchesStatus(
    dimensionDraft.diagnosisTab === 'crowd' ? product.crowdAdjustment : product.keywordAdjustment,
    option.value,
  )).length,
])))
const dimensionPromotionLabel = computed(() => galleryMetricTab.value === 'sales'
  ? '推广花费' : galleryMetricTab.value === 'crowd' ? '人群花费' : '关键词花费')
const salesRangeHint = computed(() => dimensionRangeHint(dimensionScopeProducts.value.map((product) => product.sales[period.value].revenue)))
const promotionRangeHint = computed(() => dimensionRangeHint(dimensionScopeProducts.value.map((product) => galleryMetricTab.value === 'sales'
  ? taobaoSalesMetrics(product, galleryState).promotionCost : taobaoPromotionMetrics(product, galleryState)[galleryMetricTab.value].spend)))

const galleryBaseProducts = computed(() => {
  const query = keyword.value.trim().toLocaleLowerCase()
  return overviewProducts.value.filter((product) => {
    if (hiddenDisplayCategories.has(product.category ?? '')) return false
    if (query && !`${product.name} ${product.productNo ?? ''} ${product.id}`.toLocaleLowerCase().includes(query)) return false
    const salesValue = product.sales[period.value].revenue
    const promotionValue = galleryMetricTab.value === 'sales'
      ? taobaoSalesMetrics(product, galleryState).promotionCost
      : taobaoPromotionMetrics(product, galleryState)[galleryMetricTab.value].spend
    if (!withinRange(salesValue, minSales.value, maxSales.value)) return false
    if (!withinRange(promotionValue, minPromotion.value, maxPromotion.value)) return false
    return true
  })
})
const adjustmentCounts = computed(() => Object.fromEntries(adjustmentOptions.map((option) => [
  option.value,
  galleryBaseProducts.value.filter((product) => matchesPromotionAdjustment(product, option.value)).length,
])))
const filteredProducts = computed(() => filterTaobaoGalleryProducts(products.value, galleryState, yesterdayDiagnosis.value))
const visibleProducts = computed(() => filteredProducts.value.slice(0, pageSize.value))
const sellingCount = computed(() => uniqueProductIds(products.value.filter((product) => (product.sales.d7.revenue ?? 0) > 0)).length)

const summaryMetrics = computed(() => {
  if (awaitingLaunchDate.value) return ['销售额', '访客数', '加购数', '加购率', 'UV价值', '转化率', '客单价', '退货率']
    .map(label => ({ label, value: '—', detail: '请选择上新时间' }))
  const rows = uniqueProductIds(overviewProducts.value)
  if (view.value === 'sales') {
    const metrics = rows.map((product) => taobaoSalesMetrics(product, galleryState))
    const sales = sum(metrics.map((item) => item.revenue))
    if (period.value === 'new7' || period.value === 'new30') {
      const quantity = sum(metrics.map((item) => item.quantity))
      const promotionCost = sum(metrics.map((item) => item.promotionCost))
      const promotionRevenue = sum(metrics.map((item) => item.promotionRevenue))
      const promotionTotalRevenue = sum(metrics.map((item) => item.promotionTotalRevenue ?? null))
      return [
        { label: '销售额', value: compactMoney(sales), detail: `${periodLabel.value}销售额合计` },
        { label: '支付件数', value: compactCount(quantity), detail: `${periodLabel.value}支付件数合计` },
        { label: '推广花费', value: compactMoney(promotionCost), detail: `${periodLabel.value}推广花费合计` },
        { label: '推广直接成交', value: compactMoney(promotionRevenue), detail: '推广直接成交金额合计' },
        { label: '推广ROI', value: decimal(ratioOf(promotionTotalRevenue, promotionCost), 2), detail: '推广总成交金额 / 推广花费' },
        { label: '件单价', value: money(ratioOf(sales, quantity)), detail: '销售额 / 支付件数' },
      ]
    }
    const visitors = sum(metrics.map((item) => item.visitors))
    const carts = sum(metrics.map((item) => item.addToCart))
    const buyers = sum(metrics.map((item) => item.buyers))
    const refunds = sum(metrics.map((item) => item.refundRate !== null && item.revenue !== null ? item.refundRate * item.revenue : null))
    return [
      { label: '销售额', value: compactMoney(sales), detail: '支付金额合计' },
      { label: '访客数', value: compactCount(visitors), detail: '商品访客合计' },
      { label: '加购数', value: compactCount(carts), detail: '加购件数合计' },
      { label: '加购率', value: percent(ratioOf(carts, visitors), 1), detail: '加购 / 访客' },
      { label: 'UV价值', value: decimal(ratioOf(sales, visitors), 2), detail: '销售额 / 访客' },
      { label: '转化率', value: percent(ratioOf(buyers, visitors), 2), detail: '买家 / 访客' },
      { label: '客单价', value: money(ratioOf(sales, buyers)), detail: '销售额 / 买家' },
      { label: '退货率', value: percent(ratioOf(refunds, sales), 1), detail: '退款金额 / 销售额' },
    ]
  }

  const crowd = promotionTotals(rows, 'crowd', promotionRange.value)
  const keywordTotals = promotionTotals(rows, 'keyword', promotionRange.value)
  return [
    { label: '人群花费', value: compactMoney(crowd.spend, 1), detail: `${promotionRangeLabel.value}人群推广总花费` },
    { label: '人群加购成本', value: money(ratioOf(crowd.spend, crowd.carts), 1), detail: '花费 / 加购数' },
    { label: '人群CPC', value: money(ratioOf(crowd.spend, crowd.clicks), 1), detail: '花费 / 点击量' },
    { label: '人群ROI', value: decimal(ratioOf(crowd.totalRevenue, crowd.spend), 1), detail: '推广总成交金额 / 推广花费' },
    { label: '关键词花费', value: compactMoney(keywordTotals.spend, 1), detail: `${promotionRangeLabel.value}关键词推广总花费` },
    { label: '关键词加购成本', value: money(ratioOf(keywordTotals.spend, keywordTotals.carts), 1), detail: '花费 / 加购数' },
    { label: '关键词CPC', value: money(ratioOf(keywordTotals.spend, keywordTotals.clicks), 1), detail: '花费 / 点击量' },
    { label: '关键词ROI', value: decimal(ratioOf(keywordTotals.totalRevenue, keywordTotals.spend), 1), detail: '推广总成交金额 / 推广花费' },
  ]
})

const categoryChartPoints = computed(() => aggregateSales(
  overviewProducts.value.filter((product) => !hiddenDisplayCategories.has(product.category ?? '')),
  (product) => product.category || '未分类',
))
const arrivalChartPoints = computed(() => {
  const points = aggregateSales(overviewProducts.value.filter((product) => product.arrivalDate), (product) => dateValue(product.arrivalDate))
  return points.sort((a, b) => a.key.localeCompare(b.key)).slice(-12).map((point) => ({ ...point, label: point.label.slice(5) }))
})
const seasonChartPoints = computed(() => {
  const currentYear = new Date().getFullYear()
  const map = new Map<string, TaobaoTrendPoint>()
  for (const product of uniqueProductIds(overviewProducts.value)) {
    const productSeason = seasonName(product.season)
    const productYear = yearOf(product.arrivalDate)
    if (!productSeason || !productYear) continue
    const key = `${productYear}${productSeason}`
    const point = map.get(key) ?? { key, label: key, primary: 0, secondary: 0, roi: 0 }
    addSalesToPoint(point, product)
    map.set(key, point)
  }
  return Array.from({ length: 12 }, (_, index) => {
    const year = currentYear - 2 + Math.floor(index / 4)
    const seasonNameValue = ['春', '夏', '秋', '冬'][index % 4]
    const key = `${year}${seasonNameValue}`
    return finishPoint(map.get(key) ?? { key, label: key, primary: 0, secondary: 0, roi: 0 })
  })
})
const promotionPlanPoints = computed(() => taobaoPromotionPlanPoints(overviewDimensionProducts.value, promotionRange.value, planFilter.value))
const promotionSeasonPoints = computed(() => seasonChartPoints.value.map((point) => {
  const seasonPoint: TaobaoTrendPoint = { ...point, primary: 0, secondary: 0, roi: 0, addCost: 0 }
  const rows = overviewProducts.value.filter((product) => `${yearOf(product.arrivalDate)}${seasonName(product.season)}` === point.key)
  const crowd = promotionTotals(rows, 'crowd', promotionRange.value)
  const keywordTotals = promotionTotals(rows, 'keyword', promotionRange.value)
  seasonPoint.primary = (crowd.spend ?? 0) + (keywordTotals.spend ?? 0)
  seasonPoint.secondary = (crowd.totalRevenue ?? 0) + (keywordTotals.totalRevenue ?? 0)
  seasonPoint.roi = ratioOf(seasonPoint.secondary, seasonPoint.primary) ?? 0
  seasonPoint.addCost = ratioOf(seasonPoint.primary, (crowd.carts ?? 0) + (keywordTotals.carts ?? 0)) ?? 0
  return seasonPoint
}))

const chartPages = computed(() => view.value === 'sales'
  ? [
      { label: '类目趋势 · 新品趋势', firstTitle: '类目趋势', secondTitle: '新品', firstPoints: categoryChartPoints.value, secondPoints: arrivalChartPoints.value },
      { label: '年份季节', firstTitle: '年份季节', firstPoints: seasonChartPoints.value },
    ]
  : [
      { label: '计划类型表', firstTitle: '计划类型', firstPoints: promotionPlanPoints.value },
      { label: '推广季节表', firstTitle: '推广季节', firstPoints: promotionSeasonPoints.value },
    ])
const currentChartPage = computed(() => chartPages.value[chartPage.value] ?? chartPages.value[0])
const chartPrimaryHint = computed(() => view.value === 'sales' ? '销售额 / 推广花费 / 投入产出比' : '推广花费 / 总成交金额 / 加购成本 / ROI')
const categoryChartSelected = computed(() => selectedCategories.value.length === 1 ? selectedCategories.value[0] : '')
const footerCount = computed(() => `${compactCount(sellingCount.value)} / ${compactCount(totalCount.value)} 款在售`)

function unique(values: Array<string | null>) {
  return [...new Set(values.filter((value): value is string => Boolean(value)))].sort((a, b) => a.localeCompare(b, 'zh-CN'))
}
function uniqueProductIds(rows: TaobaoGalleryProduct[]) {
  const seen = new Set<string>()
  return rows.filter((row) => {
    if (seen.has(row.id)) return false
    seen.add(row.id)
    return true
  })
}
function sum(values: Array<number | null>) {
  const present = values.filter((value): value is number => value !== null && Number.isFinite(value))
  return present.length ? present.reduce((total, value) => total + value, 0) : null
}
function ratioOf(numerator: number | null, denominator: number | null) {
  return numerator !== null && denominator !== null && denominator > 0 ? numerator / denominator : null
}
function compactMoney(value: number | null, digits = 0) {
  if (value === null) return '—'
  if (Math.abs(value) >= 100_000_000) return `${(value / 100_000_000).toFixed(1)}亿`
  if (Math.abs(value) >= 10_000) return `${(value / 10_000).toFixed(1)}W`
  return value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}
function compactCount(value: number | null) { return compactMoney(value) }
function money(value: number | null, digits = 0) { return value === null ? '—' : `¥${compactMoney(value, digits)}` }
function decimal(value: number | null, digits = 2) { return value === null ? '—' : value.toFixed(digits) }
function percent(value: number | null, digits = 1) { return value === null ? '—' : `${(value * 100).toFixed(digits)}%` }
function dateValue(value: string | null) { return value?.slice(0, 10) ?? '' }
function yearOf(value: string | null) { return dateValue(value).slice(0, 4) }
function seasonName(value: string | null) { return value?.match(/[春夏秋冬]/)?.[0] ?? '' }
function matchesPromotionAdjustment(product: TaobaoGalleryProduct, value: string) {
  return matchesYesterdayAdjustment(product, galleryMetricTab.value, value, yesterdayDiagnosis.value)
}
function promotionTotals(rows: TaobaoGalleryProduct[], channel: 'crowd' | 'keyword', range: PromotionRange) {
  const items = uniqueProductIds(rows).map((product) => taobaoPromotionWindow(product, range, planFilter.value)[channel])
  return {
    spend: sum(items.map((item) => item.spend)),
    totalRevenue: sum(items.map((item) => item.totalRevenue ?? null)),
    carts: sum(items.map((item) => item.carts)),
    clicks: sum(items.map((item) => item.clicks)),
  }
}
function addSalesToPoint(point: TaobaoTrendPoint, product: TaobaoGalleryProduct) {
  point.primary += product.sales[period.value].revenue ?? 0
  point.secondary += taobaoSalesMetrics(product, galleryState).promotionCost ?? 0
}
function finishPoint(point: TaobaoTrendPoint): TaobaoTrendPoint {
  return { ...point, roi: point.secondary > 0 ? point.primary / point.secondary : 0 }
}
function aggregateSales(rows: TaobaoGalleryProduct[], labelOf: (product: TaobaoGalleryProduct) => string) {
  const map = new Map<string, TaobaoTrendPoint>()
  for (const product of uniqueProductIds(rows)) {
    const label = labelOf(product)
    if (!label) continue
    const point = map.get(label) ?? { key: label, label, primary: 0, secondary: 0, roi: 0 }
    addSalesToPoint(point, product)
    map.set(label, point)
  }
  return [...map.values()].map(finishPoint).sort((a, b) => b.primary - a.primary)
}

function selectCategory(value: string) {
  const categoryValue = value === '未分类' ? '' : value
  selectedCategories.value = categoryValue && selectedCategories.value.length === 1 && selectedCategories.value[0] === categoryValue
    ? []
    : categoryValue ? [categoryValue] : []
}
function selectSeason(value: string) {
  const match = /^(\d{4})([春夏秋冬])$/.exec(value)
  if (!match) return
  seasonYear.value = seasonYear.value === match[1] && season.value === match[2] ? '' : match[1]
  season.value = seasonYear.value ? match[2] : ''
}
function selectArrival(value: string) { arrivalDate.value = arrivalDate.value === value ? '' : value }
function selectPlan(value: string) { planFilter.value = planFilter.value === value ? '' : value }
function switchView(next: DashboardView) { setTaobaoDashboardView(galleryState, next); chartPage.value = 0; pageSize.value = 12 }
function switchGalleryTab(next: GalleryMetricTab) {
  setTaobaoGalleryMetricTab(galleryState, next)
  chartPage.value = 0
  pageSize.value = 12
}
function editDimensionFilters() {
  Object.assign(dimensionDraft, {
    minSales: minSales.value, maxSales: maxSales.value,
    minPromotion: minPromotion.value, maxPromotion: maxPromotion.value,
    spuStatuses: [...spuStatuses.value], cooperations: [...cooperations.value],
    diagnosisTab: diagnosisTab.value, diagnosisStatuses: [...diagnosisStatuses.value],
    bagAdjustmentTab: bagAdjustmentTab.value, bagAdjustments: [...bagAdjustments.value],
  })
  dimensionError.value = ''
}
function resetDimensionDraft() {
  Object.assign(dimensionDraft, emptyDimensionFilters())
  dimensionError.value = ''
}
function applyDimensionFilters(close: (restoreFocus?: boolean) => void) {
  const salesMin = String(dimensionDraft.minSales).trim()
  const salesMax = String(dimensionDraft.maxSales).trim()
  const promotionMin = String(dimensionDraft.minPromotion).trim()
  const promotionMax = String(dimensionDraft.maxPromotion).trim()
  dimensionError.value = ''
  if ([salesMin, salesMax, promotionMin, promotionMax].some((value) => value !== '' && (!Number.isFinite(Number(value)) || Number(value) < 0))) {
    dimensionError.value = '请输入大于或等于 0 的有效金额'
    return
  }
  if ((salesMin && salesMax && Number(salesMin) > Number(salesMax)) || (promotionMin && promotionMax && Number(promotionMin) > Number(promotionMax))) {
    dimensionError.value = '最小值不能大于最大值'
    return
  }
  minSales.value = salesMin
  maxSales.value = salesMax
  minPromotion.value = promotionMin
  maxPromotion.value = promotionMax
  spuStatuses.value = [...dimensionDraft.spuStatuses]
  cooperations.value = [...dimensionDraft.cooperations]
  diagnosisTab.value = dimensionDraft.diagnosisTab
  diagnosisStatuses.value = [...dimensionDraft.diagnosisStatuses]
  bagAdjustmentTab.value = dimensionDraft.bagAdjustmentTab
  bagAdjustments.value = [...dimensionDraft.bagAdjustments]
  close(true)
}
function resetFilters() {
  selectedCategories.value = []
  season.value = ''
  seasonYear.value = ''
  level.value = ''
  arrivalDate.value = ''
  arrivalFrom.value = ''
  arrivalTo.value = ''
  planFilter.value = ''
  adPlanFilter.value = ''
  adAdjustments.value = []
  cooperations.value = []
  spuStatuses.value = []
  diagnosisStatuses.value = []
  diagnosisTab.value = 'crowd'
  bagAdjustmentTab.value = 'crowd'
  bagAdjustments.value = []
  keyword.value = ''
  minSales.value = ''
  maxSales.value = ''
  minPromotion.value = ''
  maxPromotion.value = ''
  period.value = 'd7'
  promotionRange.value = 'd7'
  sortBy.value = galleryMetricTab.value === 'sales' ? 'sales' : 'spend'
  sortOrder.value = 'desc'
  pageSize.value = 12
  resetDimensionDraft()
}
function applyFilterTemplate(state: typeof galleryState) {
  Object.assign(galleryState, state)
  chartPage.value = 0
  pageSize.value = 12
  resetDimensionDraft()
}
watch(arrivalDates, (dates) => {
  if (arrivalDate.value && !dates.includes(arrivalDate.value)) arrivalDate.value = ''
})
watch(filteredProducts, () => { pageSize.value = 12 })
watch(gallerySentinel, (element) => {
  galleryObserver?.disconnect()
  if (element && typeof IntersectionObserver !== 'undefined') {
    galleryObserver = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && pageSize.value < filteredProducts.value.length) pageSize.value += 12
    }, { rootMargin: '240px' })
    galleryObserver.observe(element)
  }
})
function compactDate(value: string | null) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? value.slice(0, 10) : new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(date)
}

function updateQuickFiltersPinned() {
  const element = quickFiltersRef.value
  if (!element) return
  const scrollRect = quickFiltersScroller?.getBoundingClientRect()
  const filterRect = element.getBoundingClientRect()
  const toolbarRect = galleryToolbarRef.value?.getBoundingClientRect()
  const top = scrollRect?.top ?? 0
  const isPinned = filterRect.bottom <= top && filterRect.top < top
  if (toolbarRect && !galleryToolbarPinned.value) galleryToolbarPlaceholderHeight.value = toolbarRect.height
  quickFiltersPinnedStyle.value = {
    top: `${top}px`,
    left: `${toolbarRect?.left ?? scrollRect?.left ?? 0}px`,
    width: `${toolbarRect?.width ?? scrollRect?.width ?? window.innerWidth}px`,
  }
  quickFiltersPinned.value = isPinned
  // Use the original row height so merging cannot move its own scroll threshold.
  galleryToolbarPinned.value = Boolean(isPinned && toolbarRect && toolbarRect.top <= top + filterRect.height + 0.5)
}

function scheduleQuickFiltersPinnedUpdate() {
  if (quickFiltersUpdateFrame) return
  quickFiltersUpdateFrame = requestAnimationFrame(() => {
    quickFiltersUpdateFrame = 0
    updateQuickFiltersPinned()
  })
}

watch(quickFiltersPinnedRef, (element, previous) => {
  if (previous) quickFiltersResizeObserver?.unobserve(previous)
  if (element) {
    quickFiltersResizeObserver?.observe(element)
    scheduleQuickFiltersPinnedUpdate()
  }
})

let dashboardRequestId = 0, dashboardDisposed = false
let cacheRevision = ''
let stopDashboardEvents: (() => void) | undefined
const liveDashboard = createRevisionUpdater({
  current: () => cacheRevision,
  load: async signal => {
    const requestId = ++dashboardRequestId
    return { ...await getTaobaoDashboard(signal), requestId }
  },
  apply: data => { if (!dashboardDisposed && data.requestId === dashboardRequestId) applyDashboard(data) },
})
function applyDashboard(data: TaobaoDashboardResponse) {
  cacheRevision = data.cacheRevision
  errorMessage.value = ''
  products.value = data.products
  totalCount.value = data.totalCount
  linkedCount.value = data.linkedCount
  truncated.value = data.truncated
  refreshedAt.value = data.refreshedAt
}

async function refreshDashboard() {
  if (loading.value || refreshing.value) return
  refreshing.value = true
  refreshError.value = ''
  const requestId = ++dashboardRequestId
  try {
    const data = await refreshTaobaoDashboard()
    if (dashboardDisposed || requestId !== dashboardRequestId) return
    applyDashboard(data)
    errorMessage.value = ''
  } catch (error) {
    if (!dashboardDisposed && requestId === dashboardRequestId) refreshError.value = `刷新失败，已保留当前数据。${error instanceof Error ? error.message : '请重试。'}`
  } finally {
    refreshing.value = false
  }
}

async function loadDashboard() {
  const requestId = ++dashboardRequestId
  loading.value = true
  errorMessage.value = ''
  try {
    const data = await getTaobaoDashboard()
    if (dashboardDisposed || requestId !== dashboardRequestId) return
    applyDashboard(data)
  } catch (error) {
    if (!dashboardDisposed && requestId === dashboardRequestId) errorMessage.value = error instanceof Error ? error.message : '淘宝经营数据加载失败。'
  } finally {
    loading.value = false
  }
}
onMounted(() => {
  void loadDashboard().finally(() => {
    if (!dashboardDisposed) stopDashboardEvents = subscribeTaobaoDashboard(liveDashboard.notify)
  })
  quickFiltersScroller = quickFiltersRef.value?.closest('.main-content') ?? null
  updateQuickFiltersPinned()
  quickFiltersScroller?.addEventListener('scroll', scheduleQuickFiltersPinnedUpdate, { passive: true })
  window.addEventListener('resize', scheduleQuickFiltersPinnedUpdate)
  if (typeof ResizeObserver !== 'undefined' && quickFiltersScroller) {
    quickFiltersResizeObserver = new ResizeObserver(scheduleQuickFiltersPinnedUpdate)
    quickFiltersResizeObserver.observe(quickFiltersScroller)
    if (quickFiltersRef.value) quickFiltersResizeObserver.observe(quickFiltersRef.value)
    if (galleryToolbarRef.value) quickFiltersResizeObserver.observe(galleryToolbarRef.value)
  }
})
onBeforeUnmount(() => {
  dashboardDisposed = true
  dashboardRequestId++
  stopDashboardEvents?.()
  liveDashboard.stop()
  galleryObserver?.disconnect()
  quickFiltersResizeObserver?.disconnect()
  cancelAnimationFrame(quickFiltersUpdateFrame)
  quickFiltersScroller?.removeEventListener('scroll', scheduleQuickFiltersPinnedUpdate)
  window.removeEventListener('resize', scheduleQuickFiltersPinnedUpdate)
})
</script>

<template>
  <div class='taobao-page'>
    <section class='dashboard-panel' aria-labelledby='dashboard-title'>
      <header class='dashboard-heading'>
        <div class='dashboard-title-row'>
          <h1 id='dashboard-title'>运营看板</h1>
          <div class='dashboard-view-tabs' role='tablist' aria-label='看板视角'>
            <button type='button' role='tab' :aria-selected='view === "sales"' :class='{ active: view === "sales" }' @click='switchView("sales")'>销售</button>
            <button type='button' role='tab' :aria-selected='view === "promotion"' :class='{ active: view === "promotion" }' @click='switchView("promotion")'>推广</button>
          </div>
        </div>
        <div class='dashboard-actions'>
          <button type='button' class='dashboard-rules' aria-haspopup='dialog' :aria-expanded='rulesOpen' @click='rulesOpen = true'>规则设定</button>
          <button type='button' class='dashboard-refresh' aria-label='刷新运营数据' :title='refreshing ? "正在重新计算" : "重新计算并刷新数据"' :aria-busy='refreshing' :disabled='loading || refreshing' @click='refreshDashboard'>
            <RefreshCw :size='16' :class='{ spinning: refreshing }' aria-hidden='true' />
          </button>
        </div>
      </header>
      <p v-if='refreshError' class='refresh-error' role='alert'>{{ refreshError }} <button type='button' :disabled='refreshing' @click='refreshDashboard'>重试</button></p>

      <div ref='quickFiltersRef' class='quick-filters' aria-label='看板筛选'>
        <AppMultiSelect v-model='selectedCategories' :options='categoryOptions' :label='categoryFilterLabel' aria-label='按类目筛选' />
        <AppYearSeasonFilter v-model:year='seasonYear' v-model:season='season' :years='years' :seasons='seasons' />
        <AppSelect v-model='level' :options='levelFilterOptions' aria-label='商品等级筛选' />
        <AppSelect v-model='planFilter' :options='adPlanFilterOptions' aria-label='按推广计划筛选' />
        <div class='quick-filter-trailing'>
          <AppDateRange v-if='view === "sales"' v-model:start='arrivalFrom' v-model:end='arrivalTo' label='上新时间' aria-label='按上新时间筛选' />
          <AppSelect v-if='view === "sales"' v-model='arrivalDate' :options='arrivalDateFilterOptions' aria-label='上新日期筛选' />
          <div class='cycle-tabs quick-filter-periods' role='tablist' :aria-label='salesPeriodsActive ? "销售周期" : "推广周期"'>
            <template v-if='salesPeriodsActive'>
              <button v-for='option in periodOptions' :key='option.value' type='button' role='tab' :aria-selected='period === option.value' :class='{ active: period === option.value }' @click='period = option.value'>{{ option.label }}</button>
            </template>
            <template v-else>
              <button v-for='option in promotionOptions' :key='option.value' type='button' role='tab' :aria-selected='promotionRange === option.value' :class='{ active: promotionRange === option.value }' @click='promotionRange = option.value'>{{ option.label }}</button>
            </template>
          </div>
          <button type='button' class='reset-button' aria-label='重置所有筛选' @click='resetFilters'>重置</button>
        </div>
      </div>

      <div v-if='errorMessage' class='dashboard-state dashboard-error' role='alert'><span>{{ errorMessage }}</span><button type='button' @click='loadDashboard'>重新加载</button></div>
      <div v-else-if='loading' class='dashboard-state' role='status'>正在读取运营数据…</div>
      <template v-else>
        <div class='kpi-grid' :class='{ "kpi-grid--new-period": !awaitingLaunchDate && view === "sales" && (period === "new7" || period === "new30") }' :aria-label='view === "sales" ? `${periodLabel}销售指标` : `${promotionRangeLabel}推广指标`'>
          <article v-for='item in summaryMetrics' :key='item.label' class='kpi-item'>
            <strong>{{ item.value }}</strong><span>{{ item.label }}</span><small>{{ item.detail }}</small>
          </article>
        </div>

        <div v-if='awaitingLaunchDate' class='dashboard-state launch-date-empty' role='status'>
          <CalendarClock :size='20' aria-hidden='true' /><span>请选择上新时间</span>
        </div>
        <div v-else class='chart-section'>
          <div class='chart-toolbar'>
            <div class='chart-tabs' role='tablist' aria-label='趋势图视图'>
              <button v-for='(page, index) in chartPages' :key='page.label' type='button' role='tab' :aria-selected='chartPage === index' :class='{ active: chartPage === index }' @click='chartPage = index'>{{ page.label }}</button>
            </div>
          </div>
          <div class='trend-grid' :class='{ single: !currentChartPage.secondPoints }'>
            <section class='trend-panel'>
              <div class='trend-heading'><h2>{{ currentChartPage.firstTitle }}</h2><span>{{ chartPrimaryHint }}</span></div>
              <TaobaoTrendChart :points='currentChartPage.firstPoints' :mode='view' :selected-key='view === "sales" && currentChartPage.firstTitle === "类目趋势" ? categoryChartSelected : ""' :rotate-label='currentChartPage.firstTitle === "类目趋势" || currentChartPage.firstTitle.includes("季节")' @select='view === "promotion" && chartPage === 0 ? selectPlan($event) : currentChartPage.firstTitle.includes("季节") ? selectSeason($event) : selectCategory($event)' />
            </section>
            <section v-if='currentChartPage.secondPoints' class='trend-panel'>
              <div class='trend-heading'><h2>{{ currentChartPage.secondTitle }}</h2><span>按上新日期汇总销售与推广表现</span></div>
              <TaobaoTrendChart :points='currentChartPage.secondPoints' mode='sales' :selected-key='arrivalDate' @select='selectArrival' />
            </section>
          </div>
        </div>

        <footer class='dashboard-footer'>
          <span>{{ footerCount }}<span v-if='linkedCount < totalCount'> · 两表匹配 {{ compactCount(linkedCount) }} 款</span></span>
          <span>数据刷新 {{ compactDate(refreshedAt) }}</span>
        </footer>
      </template>
    </section>

    <div v-if='quickFiltersPinned' ref='quickFiltersPinnedRef' class='quick-filters quick-filters-pinned' :class='{ "is-merged": galleryToolbarPinned }' :style='quickFiltersPinnedStyle' aria-label='看板快捷筛选'>
      <div v-show='galleryToolbarPinned' ref='mergedLeadingRef' class='merged-leading-slot'></div>
      <div class='quick-filter-leading'>
        <AppMultiSelect v-model='selectedCategories' :options='categoryOptions' :label='categoryFilterLabel' aria-label='按类目筛选' />
        <AppYearSeasonFilter v-model:year='seasonYear' v-model:season='season' :years='years' :seasons='seasons' />
        <AppSelect v-model='level' :options='levelFilterOptions' aria-label='商品等级筛选' />
        <AppSelect v-model='planFilter' :options='adPlanFilterOptions' aria-label='按推广计划筛选' />
        <div v-show='galleryToolbarPinned' ref='mergedSortRef' class='merged-sort-slot'></div>
      </div>
      <div v-show='galleryToolbarPinned' ref='mergedAdjustmentsRef' class='merged-adjustments-slot'></div>
      <div class='quick-filter-trailing'>
        <AppDateRange v-if='view === "sales"' v-model:start='arrivalFrom' v-model:end='arrivalTo' label='上新时间' aria-label='按上新时间筛选' />
        <AppSelect v-if='view === "sales"' v-model='arrivalDate' :options='arrivalDateFilterOptions' aria-label='上新日期筛选' />
        <div class='cycle-tabs quick-filter-periods' role='tablist' :aria-label='salesPeriodsActive ? "销售周期" : "推广周期"'>
          <template v-if='salesPeriodsActive'>
            <button v-for='option in periodOptions' :key='option.value' type='button' role='tab' :aria-selected='period === option.value' :class='{ active: period === option.value }' @click='period = option.value'>{{ option.label }}</button>
          </template>
          <template v-else>
            <button v-for='option in promotionOptions' :key='option.value' type='button' role='tab' :aria-selected='promotionRange === option.value' :class='{ active: promotionRange === option.value }' @click='promotionRange = option.value'>{{ option.label }}</button>
          </template>
        </div>
        <div v-show='galleryToolbarPinned' ref='mergedSearchRef' class='merged-search-slot'></div>
        <button type='button' class='reset-button' aria-label='重置所有筛选' @click='resetFilters'>重置</button>
      </div>
    </div>

    <section class='product-gallery' aria-labelledby='product-gallery-title'>
      <div class='gallery-heading'>
        <div><h2 id='product-gallery-title'>商品画廊</h2><span>{{ compactCount(filteredProducts.length) }} 款商品</span></div>
      </div>

      <div ref='galleryToolbarRef' class='gallery-toolbar' :class='{ "is-merged-placeholder": galleryToolbarPinned }' :style='galleryToolbarPinned ? { height: `${galleryToolbarPlaceholderHeight}px` } : undefined'>
        <Teleport :to='mergedLeadingRef ?? "body"' :disabled='!galleryToolbarPinned || !mergedLeadingRef'>
          <div class='gallery-filter-leading'>
        <div class='gallery-tabs' role='tablist' aria-label='商品指标类型'>
          <button type='button' role='tab' :aria-selected='galleryMetricTab === "sales"' :class='{ active: galleryMetricTab === "sales" }' @click='switchGalleryTab("sales")'>销售</button>
          <button type='button' role='tab' :aria-selected='galleryMetricTab === "crowd"' :class='{ active: galleryMetricTab === "crowd" }' @click='switchGalleryTab("crowd")'>人群</button>
          <button type='button' role='tab' :aria-selected='galleryMetricTab === "keyword"' :class='{ active: galleryMetricTab === "keyword" }' @click='switchGalleryTab("keyword")'>关键词</button>
        </div>
        <TaobaoDimensionFilter
          :dimension-draft='dimensionDraft'
          :sales-dimension-filter-count='salesDimensionFilterCount'
          :sales-range-hint='salesRangeHint'
          :promotion-range-hint='promotionRangeHint'
          :dimension-promotion-label='dimensionPromotionLabel'
          :cooperation-options='cooperationOptions'
          :cooperation-counts='cooperationCounts'
          :diagnosis-options='diagnosisOptions'
          :diagnosis-counts='diagnosisCounts'
          :bag-adjustment-counts='bagAdjustmentCounts'
          :dimension-error='dimensionError'
          @open='editDimensionFilters'
          @reset='resetDimensionDraft'
          @apply='applyDimensionFilters'
        />
        <AppSelect v-model='sortBy' :options='sortOptions' aria-label='排序指标' />
          </div>
        </Teleport>
        <Teleport :to='mergedSortRef ?? "body"' :disabled='!galleryToolbarPinned || !mergedSortRef'>
          <button type='button' class='sort-order' :aria-label='sortOrder === "desc" ? "当前降序，点击切换升序" : "当前升序，点击切换降序"' :title='sortOrder === "desc" ? "降序" : "升序"' @click='sortOrder = sortOrder === "desc" ? "asc" : "desc"'>{{ sortOrder === 'desc' ? '↓ 降序' : '↑ 升序' }}</button>
        </Teleport>
        <Teleport :to='mergedAdjustmentsRef ?? "body"' :disabled='!galleryToolbarPinned || !mergedAdjustmentsRef'>
        <div v-if='galleryMetricTab !== "sales"' class='adjustment-filter' aria-label='推广调整建议' :aria-busy='loading'>
          <button v-for='option in adjustmentOptions' :key='option.value' type='button' :aria-pressed='adAdjustments.includes(option.value)' :aria-label='`${option.label}，${adjustmentCounts[option.value]}款商品`' :class='{ active: adAdjustments.includes(option.value) }' @click='adAdjustments = toggleValue(adAdjustments, option.value)' :title='`${option.label}：${adjustmentCounts[option.value]}款商品`'>
            <span aria-hidden='true'>{{ option.value.match(/^\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/u)?.[0] }}</span>
            <span class='adjustment-label'>{{ option.label.slice(0, 2) }}</span>
            <span class='adjustment-count'>{{ loading || errorMessage ? '—' : adjustmentCounts[option.value] ?? 0 }}</span>
          </button>
        </div>
        </Teleport>
        <Teleport :to='mergedSearchRef ?? "body"' :disabled='!galleryToolbarPinned || !mergedSearchRef'>
        <div class='gallery-search-tools'>
        <TaobaoFilterTemplates :state='galleryState' @apply='applyFilterTemplate' />
        <label class='gallery-search'><span class='search-icon' aria-hidden='true'></span><input v-model='keyword' type='search' placeholder='输入商品 ID 或货号' aria-label='搜索商品 ID 或货号' /></label>
        </div>
        </Teleport>
      </div>

      <div v-if='errorMessage' class='gallery-state' role='alert'>商品列表暂不可用</div>
      <div v-else-if='loading' class='gallery-state' role='status'>正在读取商品…</div>
      <div v-else-if='filteredProducts.length' class='product-grid'>
          <TaobaoProductCard v-for='product in visibleProducts' :key='product.recordId' :product='product' :period='period' :promotion-range='promotionRange' :promotion-window='taobaoPromotionMetrics(product, galleryState)' :metric-tab='galleryMetricTab' :detail-state='galleryNavigationState' />
      </div>
      <div v-else class='gallery-state'>没有符合当前筛选条件的商品</div>
      <div v-if='visibleProducts.length < filteredProducts.length' ref='gallerySentinel' class='gallery-sentinel' role='status'>继续下滑加载更多</div>
      <p v-if='truncated' class='truncated-note'>当前读取 {{ compactCount(products.length) }} 款商品；共 {{ compactCount(totalCount) }} 款</p>
    </section>
  </div>
  <TaobaoRulesDialog :open='rulesOpen' @close='rulesOpen = false' @updated='loadDashboard' />
</template>

<style scoped>
.taobao-page { display: grid; gap: 20px; min-width: 0; padding-bottom: 24px; }
.dashboard-panel { min-width: 0; overflow: hidden; background: var(--surface); border: 1px solid var(--divider-subtle); border-radius: 16px; box-shadow: 0 8px 24px rgb(20 21 25 / 4%); }
.dashboard-heading { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 18px 20px 14px; }
.dashboard-actions { display: flex; flex: 0 0 auto; align-items: center; gap: 8px; }
.dashboard-rules { display: inline-flex; height: 32px; align-items: center; justify-content: center; padding: 0 12px; color: var(--on-surface-muted); background: var(--surface); border: 1px solid var(--divider); border-radius: 999px; cursor: pointer; font: inherit; font-size: 12px; white-space: nowrap; transition: color 120ms ease-out, border-color 120ms ease-out; }
.dashboard-rules:hover { color: var(--primary); border-color: var(--primary); }
.dashboard-rules:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.dashboard-refresh { display: inline-flex; flex: 0 0 32px; width: 32px; height: 32px; align-items: center; justify-content: center; padding: 0; color: var(--on-surface-muted); background: var(--surface); border: 1px solid var(--divider); border-radius: 999px; cursor: pointer; }
.dashboard-refresh:hover:not(:disabled) { color: var(--primary); border-color: var(--primary); }
.dashboard-refresh:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.dashboard-refresh:disabled { cursor: wait; opacity: .6; }
.dashboard-refresh .spinning { animation: dashboard-refresh-spin 1s linear infinite; }
.refresh-error { margin: 0; padding: 0 20px 12px; color: var(--error); font-size: 12px; overflow-wrap: anywhere; }
.refresh-error button { padding: 3px 6px; color: inherit; background: transparent; border: 0; cursor: pointer; text-decoration: underline; }
@keyframes dashboard-refresh-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .dashboard-refresh .spinning { animation: none; } }
.dashboard-title-row { display: flex; min-width: 0; align-items: center; gap: 14px; }
.dashboard-title-row h1 { margin: 0; font-size: 18px; font-weight: 600; line-height: 1.35; }
.dashboard-view-tabs, .cycle-tabs, .gallery-tabs { display: inline-flex; align-items: center; gap: 3px; padding: 3px; background: var(--surface-alt); border-radius: 999px; }
.dashboard-view-tabs button, .cycle-tabs button, .gallery-tabs button { min-height: 28px; padding: 0 11px; color: var(--on-surface-muted); background: transparent; border: 0; border-radius: 999px; cursor: pointer; font-size: 11px; white-space: nowrap; }
.dashboard-view-tabs button.active, .cycle-tabs button.active, .gallery-tabs button.active { color: var(--on-primary); background: var(--primary); font-weight: 600; }
.cycle-tabs { flex: 0 0 auto; }
.quick-filter-trailing { display: flex; min-width: 0; max-width: 100%; align-items: center; flex-wrap: wrap; gap: 8px; margin-left: auto; }
.quick-filter-leading, .gallery-filter-leading { display: flex; min-width: 0; max-width: 100%; align-items: center; flex-wrap: wrap; gap: 7px; }
.merged-leading-slot, .merged-sort-slot, .merged-adjustments-slot, .merged-search-slot { display: contents; }
.quick-filters { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 10px 18px; background: var(--surface); border: 1px solid var(--divider-subtle); border-radius: 0; }
.quick-filters-pinned { position: fixed; z-index: 40; box-sizing: border-box; box-shadow: 0 5px 14px rgb(20 21 25 / 5%); }
.quick-filters-pinned.is-merged { gap: 7px; padding: 8px; }
.quick-filters-pinned.is-merged .gallery-search { width: 160px; flex: 0 1 160px; margin-left: 0; }
.quick-filters :deep(.app-select__trigger), .gallery-toolbar :deep(.app-select__trigger) { min-height: 30px; padding-inline: 10px; font-size: 11px; }
.quick-filters :deep(.app-select__trigger:focus-visible), .gallery-toolbar :deep(.app-select__trigger:focus-visible), .gallery-search:focus-within { border-color: var(--secondary); outline: 0; box-shadow: 0 0 0 2px rgb(34 112 47 / 14%); }
.kpi-grid { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); border-top: 1px solid var(--divider-subtle); }
.kpi-grid--new-period { grid-template-columns: repeat(6, minmax(0, 1fr)); }
.kpi-item { display: grid; min-width: 0; min-height: 94px; align-content: center; gap: 3px; padding: 12px 14px; }
.kpi-item + .kpi-item { border-left: 1px solid var(--divider-subtle); }
.kpi-item strong { overflow: hidden; color: var(--on-surface); font-size: 19px; font-weight: 700; line-height: 1.2; text-overflow: ellipsis; white-space: nowrap; }
.kpi-item > span { color: var(--on-surface-muted); font-size: 10px; line-height: 1.4; }
.kpi-item small { overflow: hidden; color: var(--on-surface-subtle); font-size: 9px; line-height: 1.4; text-overflow: ellipsis; white-space: nowrap; }
.chart-section { padding: 12px 16px 10px; border-top: 1px solid var(--divider-subtle); }
.chart-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 8px; }
.chart-tabs { display: flex; align-items: center; gap: 4px; }
.chart-tabs button { min-height: 27px; padding: 0 10px; color: var(--on-surface-muted); background: transparent; border: 0; border-radius: 999px; cursor: pointer; font-size: 10px; }
.chart-tabs button.active { color: var(--on-secondary-soft); background: var(--secondary-soft); font-weight: 600; }
.trend-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }
.trend-grid.single { grid-template-columns: minmax(0, 1fr); }
.trend-panel { min-width: 0; }
.trend-heading { display: flex; min-width: 0; align-items: baseline; justify-content: space-between; gap: 8px; margin: 0 2px; }
.trend-heading h2 { margin: 0; color: var(--on-surface); font-size: 11px; font-weight: 600; }
.trend-heading span { overflow: hidden; color: var(--on-surface-subtle); font-size: 9px; text-overflow: ellipsis; white-space: nowrap; }
.dashboard-footer { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 18px; color: var(--on-surface-muted); border-top: 1px solid var(--divider-subtle); font-size: 10px; }
.dashboard-state, .gallery-state { display: grid; min-height: 150px; place-items: center; padding: 20px; color: var(--on-surface-muted); font-size: 12px; }
.launch-date-empty { display: flex; min-height: 340px; flex-direction: column; justify-content: center; align-items: center; gap: 8px; border-top: 1px solid var(--divider-subtle); }
.dashboard-error { gap: 10px; color: var(--error); }
.dashboard-error button { min-height: 30px; padding: 0 10px; color: var(--on-primary); background: var(--primary); border: 0; border-radius: 6px; cursor: pointer; font-size: 11px; }
.product-gallery { min-width: 0; }
.gallery-heading { display: flex; min-height: 24px; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; }
.gallery-heading > div { display: flex; align-items: baseline; gap: 10px; }
.gallery-heading h2 { margin: 0; font-size: 16px; font-weight: 600; }
.gallery-heading span { color: var(--on-surface-muted); font-size: 10px; }
.reset-button, .sort-order { min-height: 30px; padding: 0 10px; color: var(--on-surface-muted); background: var(--surface); border: 1px solid var(--divider); border-radius: 999px; cursor: pointer; font-size: 10px; }
.sort-order { flex-shrink: 0; white-space: nowrap; }
.reset-button:hover, .sort-order:hover { color: var(--primary); border-color: var(--primary); }
.gallery-toolbar { position: relative; z-index: 35; display: flex; align-items: center; flex-wrap: wrap; gap: 7px; margin-bottom: 12px; padding: 8px; background: var(--surface); border: 1px solid var(--divider-subtle); border-radius: 8px; box-shadow: 0 5px 14px rgb(20 21 25 / 5%); }
.gallery-toolbar.is-merged-placeholder { visibility: hidden; pointer-events: none; }
.gallery-toolbar :deep(.app-select) { max-width: 170px; }
.gallery-toolbar :deep(.app-select__trigger) { min-height: 28px; padding-inline: 9px; font-size: 10px; }
.gallery-toolbar :deep(.app-filter-dropdown__trigger) { min-height: 28px; padding-inline: 9px; font-size: 10px; }
.gallery-tabs { margin-right: 3px; }
.gallery-tabs button { min-height: 25px; padding: 0 9px; font-size: 10px; }
.gallery-search-tools { display: flex; min-width: 0; max-width: 100%; align-items: center; gap: 7px; margin-left: auto; }
.gallery-search-tools :deep(.app-filter-dropdown) { flex-shrink: 0; max-width: 150px; }
.gallery-search-tools .gallery-search { width: 200px; min-width: 0; flex: 0 1 200px; margin-left: 0; }
.gallery-search { position: relative; display: flex; width: min(200px, 100%); height: 28px; align-items: center; margin-left: auto; background: var(--surface); border: 1px solid var(--divider); border-radius: 999px; }
.gallery-search .search-icon { position: absolute; top: 7px; left: 9px; }
.gallery-search input { width: 100%; height: 100%; padding: 0 10px 0 28px; color: var(--on-surface); background: transparent; border: 0; outline: 0; font: inherit; font-size: 10px; }
.gallery-search input::placeholder { color: var(--on-surface-subtle); }
.adjustment-filter { display: flex; flex-wrap: wrap; gap: 4px; }
.adjustment-filter button { display: inline-flex; min-height: 26px; align-items: center; gap: 3px; padding: 0 7px; color: var(--on-surface-muted); background: var(--surface); border: 1px solid var(--divider); border-radius: 999px; cursor: pointer; font-size: 9px; }
.adjustment-filter button.active { color: var(--on-primary); background: var(--primary); border-color: var(--primary); }
.adjustment-label { white-space: nowrap; }
.adjustment-count { font-variant-numeric: tabular-nums; white-space: nowrap; }
.product-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 302px)); justify-content: space-between; gap: 12px 10px; }
.gallery-sentinel { min-height: 28px; display: grid; place-items: center; color: var(--on-surface-subtle); font-size: 10px; }
.truncated-note { margin: 10px 0 0; color: var(--on-surface-subtle); font-size: 10px; text-align: center; }
@media (max-width: 1200px) { .kpi-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } .kpi-grid--new-period { grid-template-columns: repeat(3, minmax(0, 1fr)); } .kpi-item:nth-child(5) { border-left: 0; border-top: 1px solid var(--divider-subtle); } .kpi-item:nth-child(n + 6) { border-top: 1px solid var(--divider-subtle); } .kpi-grid--new-period .kpi-item:nth-child(4) { border-left: 0; border-top: 1px solid var(--divider-subtle); } .kpi-grid--new-period .kpi-item:nth-child(n + 4) { border-top: 1px solid var(--divider-subtle); } .kpi-grid--new-period .kpi-item:nth-child(5) { border-left: 1px solid var(--divider-subtle); } }
@media (max-width: 760px) { .dashboard-heading { gap: 8px; } .trend-grid { grid-template-columns: minmax(0, 1fr); } .gallery-search-tools { width: 100%; margin-left: 0; } .gallery-search-tools .gallery-search { flex-grow: 1; } .gallery-search { width: 100%; margin-left: 0; } .product-grid { grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr)); } }
@media (max-width: 520px) { .taobao-page { gap: 14px; } .dashboard-panel { border-radius: 12px; } .dashboard-heading { padding: 14px 12px 10px; } .dashboard-title-row { width: 100%; justify-content: space-between; } .cycle-tabs { max-width: 100%; } .dashboard-view-tabs button, .cycle-tabs button { padding: 0 8px; font-size: 10px; } .quick-filters { gap: 6px; padding: 9px 10px; } .quick-filters :deep(.app-select__trigger) { min-height: 28px; padding-inline: 8px; font-size: 10px; } .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .kpi-item { min-height: 78px; padding: 10px; } .kpi-item:nth-child(odd) { border-left: 0; } .kpi-item:nth-child(n + 3) { border-top: 1px solid var(--divider-subtle); } .kpi-item strong { font-size: 16px; } .chart-section { padding: 10px 8px 6px; } .trend-grid { gap: 10px; } .trend-heading span { max-width: 58%; } .dashboard-footer { align-items: flex-start; flex-direction: column; padding: 8px 10px; } .gallery-toolbar { gap: 6px; padding: 7px; } .gallery-toolbar :deep(.app-select) { flex: 1 1 calc(50% - 6px); max-width: none; } .gallery-heading h2 { font-size: 14px; } }
</style>
