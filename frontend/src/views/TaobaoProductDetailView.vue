<script setup lang='ts'>
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, toRefs, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppDateRange from '../components/AppDateRange.vue'
import AppSelect from '../components/AppSelect.vue'
import AppMultiSelect from '../components/AppMultiSelect.vue'
import AppYearSeasonFilter from '../components/AppYearSeasonFilter.vue'
import TaobaoDimensionFilter from '../components/TaobaoDimensionFilter.vue'
import AppVirtualList from '../components/AppVirtualList.vue'
import { getTaobaoDashboard, getTaobaoProduct, subscribeTaobaoDashboard, type PromotionRange, type SalesPeriod, type TaobaoProduct, type TaobaoGalleryProduct } from '../api/taobao'
import { createRevisionUpdater } from '../utils/live-cache'
import { compareTaobaoCategories } from '../utils/taobao-categories'
import { taobaoPromotionMetrics, taobaoSalesMetrics } from '../utils/taobao-metrics'
import { matchesYesterdayAdjustment, useYesterdayDiagnosisDate } from '../utils/taobao-diagnosis-date'
import { taobaoPlanFilterOptions as planFilterOptions } from '../utils/taobao-plans'
import { adjustmentOptions, cooperationOptions, diagnosisOptions, emptyDimensionFilters, toggleValue, adjustmentMatchesStatus, spuStatusValue, withinRange, dimensionRangeHint, taobaoSortOptions, type DimensionFilterDraft } from '../utils/taobao-filters'

import {
  useTaobaoGalleryState, createTaobaoGalleryState, filterTaobaoGalleryProducts, reconcileTaobaoGalleryCategories,
  setTaobaoGalleryMetricTab,
  matchesTaobaoOverview, matchesTaobaoGalleryBase, taobaoDetailTab, taobaoDimensionScope,
  hiddenTaobaoCategories as hiddenDisplayCategories,
} from '../utils/taobao-gallery'
type DetailTab = 'detail' | 'backend' | 'crowd' | 'keyword'
const route = useRoute()
const router = useRouter()
const { state: galleryState, navigationState: galleryNavigationState } = useTaobaoGalleryState()
const yesterdayDiagnosis = useYesterdayDiagnosisDate()
const {
  galleryMetricTab: metricView, period: salesPeriod, promotionRange, selectedCategories, season, seasonYear,
  level: levelFilter, arrivalDate, arrivalFrom, arrivalTo, planFilter, sortBy, sortOrder,
  keyword: productQuery, adAdjustments,
} = toRefs(galleryState)
const product = shallowRef<TaobaoProduct | null>(null)
const products = shallowRef<TaobaoGalleryProduct[]>([])
watch([products, selectedCategories], () => {
  reconcileTaobaoGalleryCategories(galleryState, products.value)
}, { immediate: true, flush: 'sync' })
const loading = ref(true)
const listLoading = ref(true)
const errorMessage = ref('')
const listError = ref('')
const detailTab = ref<DetailTab>(taobaoDetailTab(metricView.value))
const dimensionFilters = computed<DimensionFilterDraft>({
  get: () => galleryState,
  set: (value) => Object.assign(galleryState, {
    ...value, minSales: String(value.minSales), maxSales: String(value.maxSales),
    minPromotion: String(value.minPromotion), maxPromotion: String(value.maxPromotion),
  }),
})
const dimensionDraft = reactive<DimensionFilterDraft>(emptyDimensionFilters())
const dimensionError = ref('')
let productRequestId = 0

const salesPeriods: { value: SalesPeriod; label: string }[] = [
  { value: 'd7', label: '近7天' },
  { value: 'd30', label: '近30天' },
  { value: 'new7', label: '上新7天' },
  { value: 'new30', label: '上新30天' },
]
const promotionPeriods: { value: PromotionRange; label: string }[] = [
  { value: 'yesterday', label: '昨日' },
  { value: 'd7', label: '近7天' },
  { value: 'd15', label: '近15天' },
]

const displayableProducts = computed(() => products.value.filter((item) => !hiddenDisplayCategories.has(item.category ?? '')))
const categories = computed(() => unique(displayableProducts.value.map((item) => item.category)).sort(compareTaobaoCategories))
const levels = computed(() => unique(products.value.map((item) => item.level)))
const years = computed(() => unique(products.value.map((item) => item.arrivalDate?.slice(0, 4) ?? null)).sort((a, b) => b.localeCompare(a)))
const seasons = computed(() => unique(products.value.map((item) => item.season?.match(/[春夏秋冬]/)?.[0] ?? null)))
const categoryFilterOptions = computed(() => [
  ...categories.value,
  ...(displayableProducts.value.some((item) => !item.category) ? ['未分类'] : []),
].map((value) => ({ value, label: value })))
const categoryFilterLabel = computed(() => selectedCategories.value.length === 0 ? '类目'
  : selectedCategories.value.length === 1 ? selectedCategories.value[0]! : `类目 · ${selectedCategories.value.length}`)
const arrivalDates = computed(() => unique(products.value.map((item) => item.arrivalDate?.slice(0, 10) ?? null))
  .filter((date) => (!arrivalFrom.value || date >= arrivalFrom.value) && (!arrivalTo.value || date <= arrivalTo.value))
  .sort((a, b) => b.localeCompare(a)))
const arrivalDateFilterOptions = computed(() => [
  { value: '', label: '上新日期' },
  ...arrivalDates.value.map((value) => ({ value, label: value })),
])
const levelFilterOptions = computed(() => [
  { value: '', label: '商品等级' },
  ...levels.value.map((level) => ({ value: level, label: level })),
])
const sortOptions = computed(() => taobaoSortOptions(metricView.value))

const baseProducts = computed(() => products.value.filter((item) => matchesTaobaoOverview(item, galleryState)
  && matchesTaobaoGalleryBase(item, galleryState, false)))
const dimensionScopeProducts = computed(() => taobaoDimensionScope(products.value, galleryState, yesterdayDiagnosis.value))
const galleryBaseProducts = computed(() => baseProducts.value.filter((item) => {
  const filters = dimensionFilters.value
  if (filters.spuStatuses.length && !filters.spuStatuses.includes(spuStatusValue(item.spuOperationStatus))) return false
  if (filters.cooperations.length && !filters.cooperations.includes(item.cooperationLevel?.trim() || '__none__')) return false
  const diagnosis = filters.diagnosisTab === 'keyword' ? item.keywordAdjustment : item.crowdAdjustment
  if (filters.diagnosisStatuses.length && !filters.diagnosisStatuses.some((status) => adjustmentMatchesStatus(diagnosis, status))) return false
  if (!withinRange(item.sales[salesPeriod.value].revenue, filters.minSales, filters.maxSales)) return false
  const promotion = metricView.value === 'sales' ? taobaoSalesMetrics(item, galleryState).promotionCost : taobaoPromotionMetrics(item, galleryState)[metricView.value].spend
  return withinRange(promotion, filters.minPromotion, filters.maxPromotion)
}))
const adjustmentCounts = computed(() => Object.fromEntries(adjustmentOptions.map((option) => [
  option.value, galleryBaseProducts.value.filter((item) => matchesPromotionAdjustment(item, option.value)).length,
])))
const cooperationCounts = computed(() => Object.fromEntries(cooperationOptions.map((option) => [
  option.value, dimensionScopeProducts.value.filter((item) => (item.cooperationLevel?.trim() || '__none__') === option.value).length,
])))
const diagnosisCounts = computed(() => Object.fromEntries(diagnosisOptions.map((option) => [
  option.value, dimensionScopeProducts.value.filter((item) => adjustmentMatchesStatus(
    dimensionDraft.diagnosisTab === 'keyword' ? item.keywordAdjustment : item.crowdAdjustment, option.value,
  )).length,
])))
const salesDimensionFilterCount = computed(() => {
  const f = dimensionFilters.value
  return [Boolean(f.minSales !== '' || f.maxSales !== ''), Boolean(f.minPromotion !== '' || f.maxPromotion !== ''),
    f.spuStatuses.length > 0, f.cooperations.length > 0, f.diagnosisStatuses.length > 0].filter(Boolean).length
})
const dimensionPromotionLabel = computed(() => metricView.value === 'sales' ? '推广花费' : metricView.value === 'crowd' ? '人群花费' : '关键词花费')
const salesRangeHint = computed(() => dimensionRangeHint(dimensionScopeProducts.value.map((item) => item.sales[salesPeriod.value].revenue)))
const promotionRangeHint = computed(() => dimensionRangeHint(dimensionScopeProducts.value.map((item) => metricView.value === 'sales'
  ? taobaoSalesMetrics(item, galleryState).promotionCost : taobaoPromotionMetrics(item, galleryState)[metricView.value].spend)))
const filteredProducts = computed(() => filterTaobaoGalleryProducts(products.value, galleryState, yesterdayDiagnosis.value))

const activePageUrl = computed(() => {
  if (!product.value) return ''
  const rawUrl = detailTab.value === 'detail'
    ? product.value.taobaoUrl
    : detailTab.value === 'backend'
      ? product.value.backendEditUrl
      : detailTab.value === 'crowd'
        ? product.value.crowdPlanUrl
        : product.value.keywordPlanUrl
  return safeExternalUrl(rawUrl)
})

const externalTitle = computed(() => ({
  detail: '淘宝商品详情',
  backend: '淘宝后台编辑',
  crowd: '人群推广',
  keyword: '关键词推广',
}[detailTab.value]))

function unique(values: Array<string | null>) {
  return [...new Set(values.map((value) => value?.trim()).filter((value): value is string => Boolean(value)))].sort((a, b) => a.localeCompare(b, 'zh-CN'))
}

function safeExternalUrl(value: string | null) {
  if (!value) return ''
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : ''
  } catch {
    return ''
  }
}


function matchesPromotionAdjustment(item: TaobaoGalleryProduct, value: string) {
  return matchesYesterdayAdjustment(item, metricView.value, value, yesterdayDiagnosis.value)
}

function diagnosisAdjustment(item: TaobaoGalleryProduct, channel: 'crowd' | 'keyword') {
  const adjustment = channel === 'crowd' ? item.crowdAdjustment : item.keywordAdjustment
  const diagnosis = channel === 'crowd' ? item.crowdDiagnosis : item.keywordDiagnosis
  if (adjustment?.trim()) return adjustment.trim()
  const mark = diagnosis?.match(/\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/u)?.[0]
  if (mark) return adjustmentOptions.find((option) => option.value.startsWith(mark))?.value ?? mark
  return ''
}


function resetFilters() {
  const defaults = createTaobaoGalleryState()
  defaults.view = galleryState.view
  defaults.galleryMetricTab = metricView.value
  defaults.sortBy = metricView.value === 'sales' ? 'sales' : 'spend'
  Object.assign(galleryState, defaults)
  resetDimensionDraft()
}

function editDimensionFilters() {
  const filters = dimensionFilters.value
  Object.assign(dimensionDraft, { ...filters, spuStatuses: [...filters.spuStatuses], cooperations: [...filters.cooperations], diagnosisStatuses: [...filters.diagnosisStatuses] })
  dimensionError.value = ''
}
function resetDimensionDraft() {
  Object.assign(dimensionDraft, emptyDimensionFilters())
  dimensionError.value = ''
}
function applyDimensionFilters(close: (restoreFocus?: boolean) => void) {
  const minSales = String(dimensionDraft.minSales).trim(), maxSales = String(dimensionDraft.maxSales).trim()
  const minPromotion = String(dimensionDraft.minPromotion).trim(), maxPromotion = String(dimensionDraft.maxPromotion).trim()
  dimensionError.value = ''
  if ([minSales, maxSales, minPromotion, maxPromotion].some((value) => value !== '' && (!Number.isFinite(Number(value)) || Number(value) < 0))) {
    dimensionError.value = '请输入大于或等于 0 的有效金额'
    return
  }
  if ((minSales && maxSales && Number(minSales) > Number(maxSales)) || (minPromotion && maxPromotion && Number(minPromotion) > Number(maxPromotion))) {
    dimensionError.value = '最小值不能大于最大值'
    return
  }
  dimensionFilters.value = { minSales, maxSales, minPromotion, maxPromotion, spuStatuses: [...dimensionDraft.spuStatuses],
    cooperations: [...dimensionDraft.cooperations], diagnosisTab: dimensionDraft.diagnosisTab, diagnosisStatuses: [...dimensionDraft.diagnosisStatuses] }
  close(true)
}

watch(metricView, (next) => { detailTab.value = taobaoDetailTab(next) })
function switchMetricView(next: 'sales' | 'crowd' | 'keyword') {
  setTaobaoGalleryMetricTab(galleryState, next)
}
watch(arrivalDates, (dates) => { if (arrivalDate.value && !dates.includes(arrivalDate.value)) arrivalDate.value = '' })

function selectTab(tab: DetailTab) {
  detailTab.value = tab
}

function openCurrentPage() {
  if (activePageUrl.value) window.open(activePageUrl.value, '_blank', 'noopener,noreferrer')
}

function selectProduct(recordId: string) {
  if (recordId === String(route.params.recordId ?? '')) return
  void router.push({ name: 'taobao-product-detail', params: { recordId }, state: galleryNavigationState.value })
}

let cacheRevision = '', detailDisposed = false
let stopDashboardEvents: (() => void) | undefined
const liveDashboard = createRevisionUpdater({
  current: () => cacheRevision,
  load: signal => getTaobaoDashboard(signal),
  apply: async data => {
    products.value = data.products
    listError.value = ''
    await loadProduct(true)
    cacheRevision = data.cacheRevision
  },
})
async function loadProducts() {
  listLoading.value = true
  listError.value = ''
  try {
    const result = await getTaobaoDashboard()
    if (detailDisposed) return
    products.value = result.products
    cacheRevision = result.cacheRevision
  } catch (error) {
    listError.value = error instanceof Error ? error.message : '商品列表加载失败。'
  } finally {
    listLoading.value = false
  }
}

async function loadProduct(quiet = false) {
  const requestId = ++productRequestId
  const recordId = String(route.params.recordId ?? '')
  if (!quiet) { loading.value = true; errorMessage.value = '' }
  try {
    const result = await getTaobaoProduct(recordId)
    if (requestId === productRequestId) { product.value = result.product; errorMessage.value = '' }
  } catch (error) {
    if (quiet) throw error
    if (requestId === productRequestId) errorMessage.value = error instanceof Error ? error.message : '商品详情加载失败。'
  } finally {
    if (requestId === productRequestId) loading.value = false
  }
}

watch(() => String(route.params.recordId ?? ''), () => {
  void loadProduct()
}, { immediate: true })
onMounted(() => {
  void loadProducts().finally(() => {
    if (!detailDisposed) stopDashboardEvents = subscribeTaobaoDashboard(liveDashboard.notify)
  })
})
onBeforeUnmount(() => {
  detailDisposed = true
  productRequestId++
  stopDashboardEvents?.()
  liveDashboard.stop()
})
</script>

<template>
  <div class='product-detail-page'>
    <section class='filter-bar' aria-label='商品筛选'>
      <div class='filter-leading'>
      <div class='metric-switch' role='tablist' aria-label='商品数据视角'>
        <button type='button' role='tab' :aria-selected='metricView === "sales"' :class='{ active: metricView === "sales" }' @click='switchMetricView("sales")'>销售</button>
        <button type='button' role='tab' :aria-selected='metricView === "crowd"' :class='{ active: metricView === "crowd" }' @click='switchMetricView("crowd")'>人群</button>
        <button type='button' role='tab' :aria-selected='metricView === "keyword"' :class='{ active: metricView === "keyword" }' @click='switchMetricView("keyword")'>关键词</button>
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
        :dimension-error='dimensionError'
        @open='editDimensionFilters'
        @reset='resetDimensionDraft'
        @apply='applyDimensionFilters'
      />
      <AppSelect v-model='sortBy' :options='sortOptions' aria-label='排序指标' />
      <AppMultiSelect v-model='selectedCategories' :options='categoryFilterOptions' :label='categoryFilterLabel' aria-label='按类目筛选' />
      <AppYearSeasonFilter v-model:year='seasonYear' v-model:season='season' :years='years' :seasons='seasons' />
      <AppSelect v-model='levelFilter' :options='levelFilterOptions' aria-label='商品等级筛选' />
      <AppSelect v-model='planFilter' :options='planFilterOptions' aria-label='按计划类型筛选' />
      <button class='sort-direction' type='button' :aria-label='sortOrder === "desc" ? "当前降序，点击切换升序" : "当前升序，点击切换降序"' :title='sortOrder === "desc" ? "降序" : "升序"' @click='sortOrder = sortOrder === "desc" ? "asc" : "desc"'>{{ sortOrder === 'desc' ? '↓ 降序' : '↑ 升序' }}</button>
      <div v-if='metricView !== "sales"' class='adjustment-filter' aria-label='推广调整建议' :aria-busy='listLoading'>
        <button v-for='option in adjustmentOptions' :key='option.value' type='button' :aria-pressed='adAdjustments.includes(option.value)' :aria-label='`${option.label}，${adjustmentCounts[option.value]}款商品`' :class='{ active: adAdjustments.includes(option.value) }' :title='`${option.label}：${adjustmentCounts[option.value]}款商品`' @click='adAdjustments = toggleValue(adAdjustments, option.value)'>
          <span aria-hidden='true'>{{ option.value.match(/^\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/u)?.[0] }}</span>
          <span class='adjustment-label'>{{ option.label.slice(0, 2) }}</span>
          <span class='adjustment-count'>{{ listLoading || listError ? '—' : adjustmentCounts[option.value] ?? 0 }}</span>
        </button>
      </div>
      </div>
      <div class='filter-trailing'>
      <AppDateRange v-if='metricView === "sales"' v-model:start='arrivalFrom' v-model:end='arrivalTo' label='上新时间' aria-label='按上新时间筛选' />
      <AppSelect v-if='metricView === "sales"' v-model='arrivalDate' :options='arrivalDateFilterOptions' aria-label='上新日期筛选' />
      <div class='period-switch' role='tablist' aria-label='商品指标周期'>
        <template v-if='galleryState.view === "promotion"'>
          <button v-for='period in promotionPeriods' :key='period.value' type='button' role='tab' :aria-selected='promotionRange === period.value' :class='{ active: promotionRange === period.value }' @click='promotionRange = period.value'>{{ period.label }}</button>
        </template>
        <template v-else>
          <button v-for='period in salesPeriods' :key='period.value' type='button' role='tab' :aria-selected='salesPeriod === period.value' :class='{ active: salesPeriod === period.value }' @click='salesPeriod = period.value'>{{ period.label }}</button>
        </template>
      </div>
      <label class='product-search'>
        <span class='search-glyph' aria-hidden='true'></span>
        <input v-model='productQuery' type='search' placeholder='输入商品 ID 或货号' aria-label='搜索商品 ID 或货号' />
      </label>
      <button class='reset-button' type='button' aria-label='重置所有筛选' @click='resetFilters'>重置</button>
      </div>
    </section>

    <div class='detail-workspace'>
      <aside class='product-rail' aria-label='商品列表'>
        <header class='rail-heading'>
          <RouterLink :to='{ name: "taobao-dashboard", state: galleryNavigationState }' class='return-link'>‹ 返回画廊</RouterLink>
          <span>{{ filteredProducts.length }} / {{ products.length }} 个</span>
        </header>
        <p v-if='listLoading' class='rail-state'>正在读取商品列表…</p>
        <p v-else-if='listError' class='rail-state rail-error' :title='listError'>列表读取失败</p>
        <p v-else-if='filteredProducts.length === 0' class='rail-state'>没有匹配的商品</p>
        <AppVirtualList v-else class='product-list' :items='filteredProducts' :item-key='(item) => item.recordId' :active-key='product?.recordId' :item-size='108' :horizontal-item-size='236'>
          <template #default='{ item }'>
          <button type='button' class='product-row' :class='{ selected: item.recordId === product?.recordId }' :aria-current='item.recordId === product?.recordId ? "true" : undefined' @click='selectProduct(item.recordId)'>
            <span class='product-thumb'>
              <img v-if='item.imageUrl' :src='item.imageUrl' :alt='item.name' loading='lazy' />
              <span v-else aria-hidden='true'>淘</span>
            </span>
            <span class='product-row-content'>
              <span class='product-row-diagnosis'>
                <span class='product-row-label'>人群</span>
                <span class='product-row-mark' :title='item.crowdAdjustment || "暂无调整建议"'>{{ diagnosisAdjustment(item, 'crowd') }}</span>
                <span class='product-row-result' :title='item.crowdDiagnosis || "暂无诊断"'>{{ item.crowdDiagnosis || '暂无诊断' }}</span>
              </span>
              <span class='product-row-diagnosis'>
                <span class='product-row-label'>关键词</span>
                <span class='product-row-mark' :title='item.keywordAdjustment || "暂无调整建议"'>{{ diagnosisAdjustment(item, 'keyword') }}</span>
                <span class='product-row-result' :title='item.keywordDiagnosis || "暂无诊断"'>{{ item.keywordDiagnosis || '暂无诊断' }}</span>
              </span>
              <span class='product-row-footer'>
                <span :title='`上新日期：${item.arrivalDate?.slice(0, 10) || "—"}`'><span class='product-row-label'>上新日期</span>{{ item.arrivalDate?.slice(2, 10).replace(/-/g, '/') || '—' }}</span>
                <span :title='`设计师：${item.designer || "—"}`'><span class='product-row-label'>设计师</span>{{ item.designer || '—' }}</span>
              </span>
            </span>
          </button>
          </template>
        </AppVirtualList>
      </aside>

      <section class='product-browser' aria-label='商品页面'>
        <header class='browser-toolbar'>
          <nav class='detail-tabs' aria-label='商品内容'>
            <button v-for='item in [
              { key: "detail", label: "商品详情" },
              { key: "backend", label: "后台编辑" },
              { key: "crowd", label: "人群推广" },
              { key: "keyword", label: "关键词推广" },
            ]' :key='item.key' type='button' :class='{ active: detailTab === item.key }' @click='selectTab(item.key as DetailTab)'>{{ item.label }}</button>
          </nav>
          <span class='browser-url' :title='activePageUrl'>{{ activePageUrl }}</span>
          <button class='open-page' type='button' :disabled='!activePageUrl' @click='openCurrentPage'>新窗口打开</button>
        </header>

        <div v-if='loading' class='browser-state' role='status'>正在读取商品…</div>
        <div v-else-if='errorMessage' class='browser-state browser-error' role='alert'>{{ errorMessage }}</div>
        <div v-else-if='!product' class='browser-state'>没有找到这个商品</div>
        <iframe v-else-if='activePageUrl' :key='product.recordId + ":" + detailTab + ":" + activePageUrl' class='product-iframe' :src='activePageUrl' :title='product.name + " - " + externalTitle' referrerpolicy='strict-origin-when-cross-origin' loading='lazy'></iframe>
        <div v-else class='browser-state'>该商品尚未配置{{ externalTitle }}链接</div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.product-detail-page { display: flex; min-width: 0; height: max(420px, calc(100dvh - 164px)); flex-direction: column; gap: 9px; }
.filter-bar { display: flex; min-width: 0; flex: 0 0 auto; flex-wrap: wrap; align-items: center; gap: 7px; padding: 8px; background: var(--surface); border: 1px solid var(--divider-subtle); border-radius: 0; }
.filter-leading { display: contents; }
.filter-trailing { display: flex; min-width: 0; max-width: 100%; flex-wrap: wrap; align-items: center; gap: 8px; margin-left: auto; }
.metric-switch, .period-switch { display: inline-flex; flex: 0 0 auto; align-items: center; gap: 3px; padding: 3px; background: var(--surface-alt); border-radius: 999px; }
.metric-switch { margin-right: 3px; }
.metric-switch button, .period-switch button { min-height: 25px; padding: 0 9px; color: var(--on-surface-muted); background: transparent; border: 0; border-radius: 999px; cursor: pointer; font: inherit; font-size: 10px; white-space: nowrap; }
.period-switch button { min-height: 28px; font-size: 11px; }
.metric-switch button.active, .period-switch button.active { color: var(--on-primary); background: var(--primary); }
.filter-bar :deep(.app-select) { max-width: 170px; flex: 0 0 auto; }
.filter-bar :deep(.app-select__trigger) { min-height: 30px; padding-inline: 10px; font-size: 11px; }
.filter-bar .sort-direction, .filter-bar .reset-button { min-width: 0; min-height: 30px; padding: 0 10px; color: var(--on-surface-muted); background: var(--surface); border: 1px solid var(--divider); border-radius: 999px; font: inherit; font-size: 10px; white-space: nowrap; }
.sort-direction { flex: 0 0 auto; cursor: pointer; }
.adjustment-filter { display: flex; flex-wrap: wrap; gap: 4px; }
.adjustment-filter button { display: inline-flex; min-height: 26px; align-items: center; gap: 3px; padding: 0 7px; color: var(--on-surface-muted); background: var(--surface); border: 1px solid var(--divider); border-radius: 999px; cursor: pointer; font-size: 9px; }
.adjustment-filter button.active { color: var(--on-primary); background: var(--primary); border-color: var(--primary); }
.adjustment-label { white-space: nowrap; }
.adjustment-count { font-variant-numeric: tabular-nums; white-space: nowrap; }
.product-search { display: flex; width: 160px; height: 28px; flex: 0 1 160px; align-items: center; gap: 7px; padding: 0 9px; background: var(--surface); border: 1px solid var(--divider); border-radius: 999px; }
.search-glyph { position: relative; width: 12px; height: 12px; flex: 0 0 12px; border: 1px solid var(--on-surface-subtle); border-radius: 50%; }
.search-glyph::after { position: absolute; right: -4px; bottom: -3px; width: 5px; height: 1px; background: var(--on-surface-subtle); content: ''; transform: rotate(45deg); }
.product-search input { width: 100%; min-width: 0; padding: 0; color: var(--on-surface); background: transparent; border: 0; outline: 0; font: inherit; font-size: 10px; }
.product-search input::placeholder { color: var(--on-surface-subtle); }
.product-search input::-webkit-search-cancel-button { cursor: pointer; }
.reset-button { flex: 0 0 auto; cursor: pointer; }
.sort-direction:focus-visible, .reset-button:focus-visible, .metric-switch button:focus-visible, .period-switch button:focus-visible, .adjustment-filter button:focus-visible, .product-search:focus-within { outline: 2px solid var(--primary); outline-offset: 1px; }
.reset-button:hover, .sort-direction:hover { border-color: var(--primary); }
.detail-workspace { display: grid; min-width: 0; min-height: 0; flex: 1 1 auto; grid-template-columns: minmax(218px, 254px) minmax(0, 1fr); gap: 9px; }
.product-rail, .product-browser { min-width: 0; min-height: 0; overflow: hidden; background: var(--surface); border: 1px solid var(--divider-subtle); border-radius: 10px; }
.product-rail { display: flex; flex-direction: column; }
.rail-heading { display: flex; min-height: 41px; flex: 0 0 auto; align-items: center; justify-content: space-between; gap: 8px; padding: 0 10px; border-bottom: 1px solid var(--divider-subtle); }
.return-link, .rail-heading > span { color: var(--on-surface-muted); font-size: 10px; }
.return-link:hover { color: var(--primary); }
.product-list { min-height: 0; flex: 1 1 auto; overflow: auto; scrollbar-width: thin; scrollbar-color: var(--divider) transparent; }
.product-row { display: flex; width: 100%; height: 100%; align-items: stretch; gap: 8px; padding: 7px; color: var(--on-surface); background: transparent; border: 0; border-bottom: 1px solid var(--divider-subtle); cursor: pointer; text-align: left; }
.product-row:hover { background: var(--surface-alt); }
.product-row.selected { background: var(--primary-soft); box-shadow: inset 2px 0 var(--primary); }
.product-thumb { display: grid; width: 48px; height: 68px; flex: 0 0 48px; place-items: center; overflow: hidden; color: var(--on-surface-muted); background: var(--surface-alt); border: 1px solid var(--divider-subtle); border-radius: 5px; font-size: 11px; }
.product-thumb img { display: block; width: 100%; height: 100%; object-fit: cover; }
.product-row-content { display: grid; min-width: 0; flex: 1; align-content: start; gap: 4px; }
.product-row-diagnosis { display: grid; min-width: 0; grid-template-columns: 27px max-content minmax(0, 1fr); align-items: start; gap: 4px; font-size: 9px; line-height: 13px; }
.product-row-label { color: var(--on-surface-subtle); font-weight: 400; }
.product-row-diagnosis > .product-row-label { text-align: right; }
.product-row-mark { min-width: 0; font-size: 9px; line-height: 13px; text-align: center; white-space: nowrap; }
.product-row-result { display: -webkit-box; min-width: 0; overflow: hidden; color: var(--on-surface); overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.product-row-footer { display: flex; min-width: 0; flex-wrap: wrap; gap: 2px 7px; margin-top: 1px; color: var(--on-surface-muted); font-size: 8px; line-height: 12px; }
.product-row-footer > span { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.product-row-footer .product-row-label { margin-right: 3px; }
.rail-state { display: grid; min-height: 110px; margin: 0; padding: 12px; place-items: center; color: var(--on-surface-muted); font-size: 11px; text-align: center; }
.rail-error { color: var(--error); }
.product-browser { display: flex; flex-direction: column; }
.browser-toolbar { display: flex; min-width: 0; min-height: 42px; flex: 0 0 auto; align-items: center; gap: 10px; padding: 4px 8px; border-bottom: 1px solid var(--divider-subtle); }
.detail-tabs { display: flex; min-width: 0; flex: 0 0 auto; align-items: center; gap: 2px; }
.detail-tabs button { min-height: 30px; padding: 0 8px; color: var(--on-surface-muted); background: transparent; border: 0; border-radius: 5px; cursor: pointer; font: inherit; font-size: 10px; white-space: nowrap; }
.detail-tabs button:hover { background: var(--surface-alt); }
.detail-tabs button.active { color: var(--on-surface); background: var(--surface-alt); font-weight: 600; }
.browser-url { overflow: hidden; min-width: 0; flex: 1 1 auto; color: var(--on-surface-subtle); font-size: 9px; text-align: right; text-overflow: ellipsis; white-space: nowrap; }
.open-page { min-height: 28px; flex: 0 0 auto; padding: 0 9px; color: var(--on-surface-muted); background: var(--surface); border: 1px solid var(--divider); border-radius: 6px; cursor: pointer; font: inherit; font-size: 9px; }
.open-page:hover:not(:disabled) { color: var(--primary); border-color: var(--primary); }
.open-page:disabled { cursor: not-allowed; opacity: .45; }
.product-iframe { display: block; width: 100%; min-height: 0; flex: 1 1 auto; border: 0; background: #fff; }
.browser-state { display: grid; min-height: 0; flex: 1 1 auto; place-items: center; padding: 24px; color: var(--on-surface-muted); font-size: 12px; text-align: center; }
.browser-error { color: var(--error); }
@media (max-width: 720px) {
  .product-detail-page { height: auto; min-height: 680px; }
  .filter-bar { gap: 5px; padding: 6px; }
  .filter-trailing { margin-left: 0; }
  .detail-workspace { grid-template-columns: minmax(0, 1fr); grid-template-rows: 192px minmax(430px, 1fr); }
  .product-list { display: flex; overflow-x: auto; overflow-y: hidden; }
  .product-row { width: 236px; min-width: 236px; min-height: 100%; border-right: 1px solid var(--divider-subtle); border-bottom: 0; }
  .browser-toolbar { gap: 4px; padding-inline: 5px; }
  .detail-tabs { gap: 0; }
  .detail-tabs button { padding-inline: 5px; font-size: 9px; }
  .browser-url { display: none; }
  .open-page { margin-left: auto; }
}
@media (max-width: 390px) {
  .metric-switch button, .period-switch button { padding-inline: 8px; }
  .detail-tabs button { padding-inline: 4px; font-size: 8px; }
  .open-page { padding-inline: 6px; font-size: 8px; }
}
</style>
