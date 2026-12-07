<script setup lang='ts'>
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, ImageOff, PackageOpen, RotateCcw, Search } from '@lucide/vue'
import AppSelect from '../components/AppSelect.vue'
import InventoryOrderWorkflow from '../components/InventoryOrderWorkflow.vue'
import AppDateRange from '../components/AppDateRange.vue'
import { currentUser } from '../auth/session'
import { fetchInventoryDetails, fetchInventoryOrderVersion, saveInventoryOrderEntry, type InventoryDetails } from '../api/inventory'
import { inventoryStructureDimensions } from '../data/inventory-structure'
import { columnsForOrderTab, orderTabs, type OrderTab } from '../data/inventory-orders'
import { useInventoryOrderSummary } from '../composables/useInventoryOrderSummary'
import { replenishmentBasis } from '../composables/inventoryBasis'
import { isInventoryOrderField, useInventoryOrderEdits } from '../composables/useInventoryOrderEdits'

const activeTab = ref<OrderTab>('spu')
const workflowSearch = ref('')
const details = shallowRef<InventoryDetails | null>(null)
const detailsLoading = ref(true), detailsError = ref(''), detailPage = ref(1), detailPageSize = ref('20')
let detailTimer: ReturnType<typeof setTimeout> | undefined
const detailLifetime = new AbortController()
const detailCache = new Map<string, { data: InventoryDetails; at: number }>()
const pendingDetails = new Map<string, Promise<InventoryDetails>>()
let detailGeneration = 0
const columnMode = ref('all')
const search = ref(''), level = ref(''), season = ref(''), remark = ref('')
const source = ref(''), productAge = ref(''), stockStatus = ref(''), reviewStatus = ref('')
const arrivalFrom = ref(''), arrivalTo = ref('')
const sortKey = ref(''), sortOrder = ref<'ascending' | 'descending'>('descending')
const pageSizeOptions = ['20', '50', '100'].map(value => ({ value, label: `${value} 条/页` }))

const metrics = [
  { key: 'styleCount', label: '筛后款数', unit: '款' }, { key: 'orderStyles', label: '需下单款数', unit: '款' },
  { key: 'outOfStockStyles', label: '缺货款数', unit: '款' }, { key: 'replenishmentUnits', label: '筛后需补件数', unit: '件' },
  { key: 'theoreticalStock', label: '理论库存合计', unit: '件' }, { key: 'promotionSpend', label: '近7天推广花费', unit: '元' },
]
const activeTabLabel = computed(() => orderTabs.find(tab => tab.key === activeTab.value)!.label)
const isSpuReview = computed(() => activeTab.value === 'spu-review')
const isSkuReview = computed(() => activeTab.value === 'sku-review')
const isPurchase = computed(() => activeTab.value === 'purchase')
const isGroupedOrder = computed(() => isSkuReview.value || isPurchase.value)
const isDetail = computed(() => activeTab.value === 'spu' || activeTab.value === 'sku')
const isSpu = computed(() => activeTab.value === 'spu')
const skuSortKeys = ['product', 'actualStock', 'orderLocked', 'purchaseTransit', 'lockedReturn', 'incomingStock', 'returnTransit', 'theoreticalStock', 'taobaoSales', 'totalSales', 'otherSales', 'dailySales', 'returnRate', 'safeDays', 'actualDays']
const spuSortKeys = [...skuSortKeys, 'promotionSpend', 'safetyDemand', 'replenishmentUnits']
const detailLabels: Record<string, string> = { product: '款号 / 名称' }
const availableColumns = computed(() => columnsForOrderTab(activeTab.value).map(column => isDetail.value
  ? { ...column, label: isSpu.value ? column.label : detailLabels[column.key] ?? column.label,
    note: isSpu.value ? column.note : ['trend', 'totalSales', 'dailySales'].includes(column.key) ? column.note : undefined,
    sortable: Boolean(column.sortable && (isSpu.value ? spuSortKeys : skuSortKeys).includes(column.key)) }
  : column))
const detailRows = computed(() => isDetail.value && details.value?.mode === activeTab.value && !detailsError.value ? details.value.rows : [])
const canEditEntries = computed(() => currentUser.value?.role === 'admin' || currentUser.value?.role === 'super_admin')
let entryRefresh = 0
const edits = useInventoryOrderEdits(() => currentUser.value?.id, () => canEditEntries.value, entry => {
  const update = (data: InventoryDetails) => data.mode !== 'spu' ? data : { ...data,
    rows: data.rows.map(row => row.styleCode === entry.styleCode ? { ...row, [entry.field]: entry.value, ...(entry.token ? { orderEntryToken: entry.token } : {}), ...(entry.field === 'orderQuantity' ? { orderManualQuantity: entry.value } : {}) } : row) }
  if (details.value) details.value = update(details.value)
  for (const cached of detailCache.values()) cached.data = update(cached.data)
  entryRefresh++; detailCache.clear(); pendingDetails.clear()
  void loadDetails(true, true)
}, saveInventoryOrderEntry)
const editNotice = edits.notice
function formatDetailValue(value: unknown) {
  if (value === null || value === undefined || value === '') return '—'
  const text = String(value)
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return text
  const [whole, fraction = ''] = text.split('.')
  const decimals = fraction.replace(/0+$/, '')
  return whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (decimals ? '.' + decimals : '')
}
function detailCell(row: InventoryDetails['rows'][number], key: string) {
  if (key === 'trend') return '—'
  const value = row[key]
  if (value === null || value === undefined || value === '') return '—'
  if (key === 'returnRate') return (Number(value) * 100).toFixed(2) + '%'
  if (['dailySales', 'actualDays', 'safetyDemand'].includes(key)) return Number(value).toLocaleString('en-US', { maximumFractionDigits: 0 })
  return formatDetailValue(value)
}
function cellTitle(row: InventoryDetails['rows'][number], key: string) {
  const note = details.value?.notes?.[key]
  return [detailCell(row, key), note].filter(Boolean).join('；')
}
function trendSegments(value: unknown) {
  if (!Array.isArray(value) || !value.some(item => typeof item === 'number') || value.every(item => item === 0)) return []
  const quantities = value.filter((item): item is number => typeof item === 'number')
  const minimum = Math.min(0, ...quantities), maximum = Math.max(0, ...quantities), range = Math.max(1, maximum - minimum)
  const segments: string[] = []; let segment: string[] = []
  value.forEach((item, index) => {
    if (item === null) {
      if (segment.length) segments.push(segment.join(' ')); segment = []; return
    }
    segment.push(`${4 + index * 12},${30 - (Number(item) - minimum) / range * 24}`)
  })
  if (segment.length) segments.push(segment.join(' '))
  return segments
}
function trendTitle(row: InventoryDetails['rows'][number]) {
  return Array.isArray(row.trend) ? '聚水潭销售·淘宝渠道销售数量；' + row.trend.map((value, index) => `${(details.value?.trendDates ?? details.value?.dates)?.[index] ?? ''}：${value === null ? '无数据' : value + '件'}`).join('；') : '暂无聚水潭淘宝渠道销售数量'
}
function detailMetric(key: string) {
  if (!orderSummary.value || !key) return '—'
  return formatDetailValue(orderSummary.value[key as keyof InventoryDetails['summary']]) || '—'
}
function imageUrl(value: unknown) {
  return typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null
}
function detailQuery(mode = activeTab.value as 'spu' | 'sku') {
  const supportedSort = (mode === 'spu' ? spuSortKeys : skuSortKeys).includes(sortKey.value)
  return { mode, basis: replenishmentBasis.value, search: search.value, category: '', sort: supportedSort ? sortKey.value : 'product',
    order: supportedSort ? sortOrder.value : 'ascending', page: detailPage.value, pageSize: Number(detailPageSize.value),
    level: mode === 'spu' ? level.value : '', stockStatus: mode === 'spu' ? stockStatus.value : '', season: mode === 'spu' ? season.value : '',
    arrivalFrom: mode === 'spu' ? arrivalFrom.value : '', arrivalTo: mode === 'spu' ? arrivalTo.value : '' }
}
const detailKey = (query: Parameters<typeof fetchInventoryDetails>[0]) => JSON.stringify(query)
function readDetails(query: Parameters<typeof fetchInventoryDetails>[0]) {
  const key = detailKey(query)
  const cached = detailCache.get(key)
  if (cached && Date.now() - cached.at < 15000) return Promise.resolve(cached.data)
  const pending = pendingDetails.get(key)
  if (pending) return pending
  const refresh = entryRefresh
  const request = fetchInventoryDetails(query, detailLifetime.signal).then(data => {
    if (detailLifetime.signal.aborted || refresh !== entryRefresh) return data
    detailCache.delete(key)
    detailCache.set(key, { data, at: Date.now() })
    if (detailCache.size > 12) detailCache.delete(detailCache.keys().next().value!)
    return data
  }).finally(() => { if (pendingDetails.get(key) === request) pendingDetails.delete(key) })
  pendingDetails.set(key, request)
  return request
}
watch(() => currentUser.value?.id, () => { entryRefresh++; detailCache.clear(); pendingDetails.clear(); queueDetails() })
const { summary: orderSummary, notes: summaryNotes, loading: summaryLoading, error: summaryError, reload: reloadSummary } = useInventoryOrderSummary(
  () => ({ basis: replenishmentBasis.value, search: search.value, category: '', level: level.value, stockStatus: stockStatus.value,
    season: season.value, arrivalFrom: arrivalFrom.value, arrivalTo: arrivalTo.value }),
  () => currentUser.value?.id,
  query => readDetails({ ...detailQuery('spu'), ...query }),
)
function retrySummary() {
  detailCache.delete(detailKey({ ...detailQuery('spu'), sort: 'product', order: 'ascending', page: 1, pageSize: 20 }))
  reloadSummary()
}
async function loadDetails(force = false, keep = false) {
  const generation = ++detailGeneration
  if (!isDetail.value) { detailsLoading.value = false; return }
  const query = detailQuery(), key = detailKey(query)
  if (force) detailCache.delete(key)
  const cached = detailCache.get(key)
  if (!keep) details.value = cached?.data ?? null
  detailsLoading.value = !keep && !cached; detailsError.value = ''
  try {
    const result = await readDetails(query)
    if (!detailLifetime.signal.aborted && generation === detailGeneration) {
      details.value = result
      // Prioritize the visible result before preparing its companion view.
      void readDetails(detailQuery(query.mode === 'spu' ? 'sku' : 'spu')).catch(() => {})
    }
  } catch (error) {
    if (!detailLifetime.signal.aborted && generation === detailGeneration) detailsError.value = error instanceof Error ? error.message : '库存明细读取失败 请重试'
  } finally { if (generation === detailGeneration) detailsLoading.value = false }
}
function queueDetails(delay = 0) {
  detailGeneration += 1; clearTimeout(detailTimer)
  if (!isDetail.value) { detailsLoading.value = false; return }
  if (delay) { detailsLoading.value = true; detailTimer = setTimeout(() => { void loadDetails() }, delay) }
  else void loadDetails()
}
watch([activeTab, search, sortKey, sortOrder, detailPageSize, level, stockStatus, season, arrivalFrom, arrivalTo, replenishmentBasis], (values, previous) => {
  detailPage.value = 1
  const typing = previous && values[0] === previous[0] && values[1] !== previous[1]
  queueDetails(typing ? 120 : 0)
}, { immediate: true })
watch(detailPage, () => queueDetails())
let orderVersion = ''
async function checkOrderVersion() {
  if (!isDetail.value || document.visibilityState === 'hidden') return
  try {
    const result = await fetchInventoryOrderVersion(detailLifetime.signal)
    const token = details.value?.rows[0]?.orderEntryToken
    const previous = orderVersion || (typeof token === 'string' ? token.split(':').slice(0, 2).join(':') : '')
    orderVersion = result.version
    if (previous && previous !== result.version) {
      entryRefresh++; detailCache.clear(); pendingDetails.clear()
      void loadDetails(true, true); reloadSummary()
    }
  } catch { /* 暂时断网时保留当前输入 下次检查重试 */ }
}
const orderVersionTimer = setInterval(() => void checkOrderVersion(), 30000)
window.addEventListener('focus', checkOrderVersion)
onBeforeUnmount(() => { clearInterval(orderVersionTimer); window.removeEventListener('focus', checkOrderVersion); clearTimeout(detailTimer); detailLifetime.abort(); detailCache.clear(); pendingDetails.clear() })
const visibleColumns = computed(() => availableColumns.value.filter(column => !isDetail.value || columnMode.value === 'all' || column.compact))
const tableWidth = computed(() => visibleColumns.value.reduce((width, column) => width + column.width, isGroupedOrder.value ? 144 : 184))
const activeSortKey = computed(() => sortKey.value)
const activeSortOrder = computed(() => sortOrder.value)
const hasFilters = computed(() => [search.value, level.value, season.value, remark.value, source.value, productAge.value, stockStatus.value, reviewStatus.value, arrivalFrom.value, arrivalTo.value].some(Boolean))
const emptyTitle = computed(() => hasFilters.value ? '暂无符合条件的数据' : `暂无${activeTabLabel.value.replace('明细', '')}数据`)

function dimensionOptions(key: string, label: string) {
  const items = inventoryStructureDimensions.find(dimension => dimension.key === key)?.items ?? []
  return [{ value: '', label }, ...items.filter(item => item.label && item.label !== '其他').map(item => ({ value: item.label, label: item.label }))]
}
const levelOptions = [{ value: '', label: '全部层级' }, ...['零动销款', '滞销款', '平销款', '潜力款', '热卖款', '爆款'].map(value => ({ value, label: value }))]
const seasonOptions = computed(() => [{ value: '', label: '全部季节' }, ...(details.value?.seasons ?? []).map(value => ({ value, label: value }))])
const sourceOptions = dimensionOptions('source', '全部来源')
const ageOptions = dimensionOptions('new-old', '新老品')
const remarkOptions = [{ value: '', label: '不限备注' }, { value: 'exclude-offline', label: '不含下架' }, { value: 'offline', label: '仅看下架' }]
const stockOptions = [{ value: '', label: '库存状态' }, { value: 'shortage', label: '缺货' }, { value: 'available', label: '有库存' }]
const reviewOptions = [{ value: '', label: '审核状态' }, { value: 'pending', label: '待审核' }, { value: 'approved', label: '已通过' }, { value: 'withdrawn', label: '已撤回' }]

function resetFilters() {
  search.value = ''; level.value = ''; season.value = ''; remark.value = ''
  source.value = ''; productAge.value = ''; stockStatus.value = ''; reviewStatus.value = ''
  arrivalFrom.value = ''; arrivalTo.value = ''; sortKey.value = ''; sortOrder.value = 'descending'
}

function sortBy(key: string) {
  sortOrder.value = sortKey.value === key && sortOrder.value === 'descending' ? 'ascending' : 'descending'
  sortKey.value = key
}

function handleTabKeydown(event: KeyboardEvent) {
  const index = orderTabs.findIndex(tab => tab.key === activeTab.value)
  const nextIndex = event.key === 'ArrowRight' ? (index + 1) % orderTabs.length
    : event.key === 'ArrowLeft' ? (index - 1 + orderTabs.length) % orderTabs.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? orderTabs.length - 1 : -1
  const tab = orderTabs[nextIndex]
  if (!tab) return
  event.preventDefault()
  workflowSearch.value = ''; activeTab.value = tab.key
  ;(event.currentTarget as HTMLElement).querySelector<HTMLButtonElement>(`#order-tab-${tab.key}`)?.focus()
}

function settingsKey() {
  return currentUser.value?.id ? `operations:inventory-orders:${currentUser.value.id}` : null
}

watch(() => currentUser.value?.id, () => {
  columnMode.value = 'all'
  try {
    const key = settingsKey()
    const saved: unknown = key ? JSON.parse(localStorage.getItem(key) ?? 'null') : null
    if (!saved || typeof saved !== 'object') return
    const settings = saved as Record<string, unknown>
    if (settings.columnMode === 'compact' || settings.columnMode === 'all') columnMode.value = settings.columnMode
  } catch { /* 无可用本地设置时使用默认布局。 */ }
}, { immediate: true })

watch(columnMode, () => {
  try {
    const key = settingsKey()
    if (key) localStorage.setItem(key, JSON.stringify({ columnMode: columnMode.value }))
  } catch { /* 存储不可用不影响本次列设置。 */ }
})
</script>

<template>
  <div class='orders-page' :class='{ "is-spu-review": isSpuReview, "is-sku-review": isSkuReview, "is-purchase": isPurchase }'>
    <section v-if='isDetail' class='order-metrics' aria-label='下单概况' :aria-busy='summaryLoading'>
      <dl>
        <div v-for='metric in metrics' :key='metric.label' class='order-metric'>
          <dt>{{ metric.label }}</dt>
          <dd><strong :title='summaryNotes?.[metric.key]'>{{ detailMetric(metric.key) }}</strong><span>{{ metric.unit }}</span></dd>
        </div>
      </dl>
      <p v-if='summaryError' class='summary-error' role='alert'>{{ summaryError }} <button type='button' class='action-button' :disabled='summaryLoading' @click='retrySummary'>重试</button></p>
    </section>

    <div class='orders-toolbar'>
      <div class='segmented order-tabs' role='tablist' aria-label='下单看板视图' @keydown='handleTabKeydown'>
        <button v-for='tab in orderTabs' :id='`order-tab-${tab.key}`' :key='tab.key' type='button' role='tab'
          :aria-selected='activeTab === tab.key' :tabindex='activeTab === tab.key ? 0 : -1'
          aria-controls='orders-panel' @click='workflowSearch = ""; activeTab = tab.key'>{{ tab.label }}</button>
      </div>
      <div v-if='isDetail' class='table-actions'>
        <div class='segmented' role='group' aria-label='补货计算口径'>
          <button type='button' :aria-pressed='replenishmentBasis === "daily"' @click='replenishmentBasis = "daily"'>日常口径</button>
          <button type='button' :aria-pressed='replenishmentBasis === "promotion"' @click='replenishmentBasis = "promotion"'>大促口径</button>
        </div>
        <div class='segmented' role='group' aria-label='表格列模式'>
          <button type='button' :aria-pressed='columnMode === "compact"' @click='columnMode = "compact"'>精简列</button>
          <button type='button' :aria-pressed='columnMode === "all"' @click='columnMode = "all"'>全部列</button>
        </div>
      </div>
    </div>

    <InventoryOrderWorkflow v-if='!isDetail' :tab='activeTab' :initial-search='workflowSearch' />

    <form v-if='isDetail' class='order-filters' aria-label='下单筛选' @submit.prevent>
      <div class='order-search'><Search :size='15' aria-hidden='true' /><input v-model='search' type='search' :placeholder='activeTab === "sku" ? "搜索款号 / SKU / 名称" : "搜索款号 / 名称"' aria-label='搜索款号或名称' /></div>
      <AppSelect v-model='level' :disabled='!isSpu' :options='levelOptions' aria-label='筛选层级' />
      <AppSelect v-model='season' :disabled='!isSpu' :options='seasonOptions' aria-label='筛选季节' />
      <AppSelect v-model='remark' :disabled='isDetail' title='商品库存暂无已确认的对应字段或规则' :options='remarkOptions' aria-label='筛选备注' />
      <AppSelect v-model='source' :disabled='isDetail' title='商品库存暂无已确认的对应字段或规则' :options='sourceOptions' aria-label='筛选款式来源' />
      <AppSelect v-model='productAge' :disabled='isDetail' title='商品库存暂无已确认的对应字段或规则' :options='ageOptions' aria-label='筛选新老品' />
      <AppSelect v-model='stockStatus' :disabled='!isSpu' :options='stockOptions' aria-label='筛选库存状态' />
      <AppSelect v-model='reviewStatus' :disabled='isDetail' title='商品库存暂无已确认的对应字段或规则' :options='reviewOptions' aria-label='筛选审核状态' />
      <AppDateRange :disabled='!isSpu' v-model:start='arrivalFrom' v-model:end='arrivalTo' label='上新日期' aria-label='筛选上新日期' />
      <button class='reset-button' type='button' title='重置全部筛选' aria-label='重置全部筛选' @click='resetFilters'><RotateCcw :size='14' aria-hidden='true' /></button>
      <span class='filter-count' role='status'>{{ detailsLoading ? '读取中…' : detailsError ? '读取失败' : `共 ${details?.total ?? 0} 行` }}</span>
    </form>

    <p v-if='isDetail && detailsError' class='detail-error' role='alert'>{{ detailsError }} <button class='action-button' type='button' @click='loadDetails(true)'>重试</button></p>
    <section id='orders-panel' role='tabpanel' :aria-labelledby='`order-tab-${activeTab}`' tabindex='0' v-if='isDetail' class='orders-table-panel'>
      <div class='table-scroll' role='region' :aria-label='`${activeTabLabel}数据表格`' tabindex='0'>
        <table class='orders-table' :style='{ minWidth: `${tableWidth}px` }' :aria-label='activeTabLabel'>
          <colgroup><col v-if='!isGroupedOrder' style='width: 40px' /><col v-for='column in visibleColumns' :key='column.key' :style='{ width: `${column.width}px` }' /><col style='width: 144px' /></colgroup>
          <thead><tr>
            <th v-if='!isGroupedOrder' scope='col' class='selection-column'><input type='checkbox' aria-label='选择当前全部数据' disabled /></th>
            <th v-for='column in visibleColumns' :key='column.key' scope='col' :aria-sort='column.sortable ? (activeSortKey === column.key ? activeSortOrder : "none") : undefined'>
              <input v-if='isGroupedOrder && column.key === "size"' class='sku-review-size-checkbox' type='checkbox' aria-label='选择本款全部SKU' disabled />
              <button v-if='column.sortable' type='button' class='column-sort' :aria-label='`按${column.label}排序`' @click='sortBy(column.key)'>
                <span>{{ column.label }}<small v-if='column.note'>{{ column.note }}</small></span>
                <ArrowUp v-if='activeSortKey === column.key && activeSortOrder === "ascending"' :size='12' aria-hidden='true' />
                <ArrowDown v-else-if='activeSortKey === column.key' :size='12' aria-hidden='true' />
                <ArrowUpDown v-else :size='12' aria-hidden='true' />
              </button>
              <span v-else>{{ column.label }}<small v-if='column.note'>{{ column.note }}</small></span>
            </th>
            <th scope='col' class='operation-column'>操作</th>
          </tr></thead>
          <tbody>
          <template v-if='isDetail && !detailsLoading'>
            <tr v-for='row in detailRows' :key='row.id' class='inventory-detail-row' :data-detail-id='row.id'>
              <td class='selection-column'><input type='checkbox' disabled aria-label='请在审核页操作' /></td>
              <td v-for='column in visibleColumns' :key='column.key'><div class='detail-cell' :class='{ "is-numeric": !["image", "product", "sku", "trend", "level", "remark", "status"].includes(column.key) }'>
                <template v-if='column.key === "image"'><img v-if='imageUrl(row.image)' class='detail-image' :src='imageUrl(row.image)!' alt='' loading='lazy' referrerpolicy='no-referrer' /><ImageOff v-else :size='20' class='detail-image-empty' aria-label='暂无图片' /></template>
                <div v-else-if='column.key === "product"' class='detail-product' :title='(isSpu ? [row.category, row.styleCode] : [row.category, row.styleCode, row.name]).filter(Boolean).join(" / ")'><strong>{{ isSpu ? row.category || '—' : row.styleCode || '—' }}</strong><span>{{ isSpu ? row.styleCode || '—' : row.name || '—' }}</span><small v-if='!isSpu'>{{ row.category || '' }}</small></div>
                <div v-else-if='column.key === "sku"' class='detail-product'><strong>{{ row.sku }}</strong><span>{{ [row.color, row.size].filter(Boolean).join(' / ') }}</span></div>
                <svg v-else-if='column.key === "trend" && Array.isArray(row.trend) && trendSegments(row.trend).length' class='detail-trend' viewBox='0 0 80 36' role='img' :aria-label='trendTitle(row)'><title>{{ trendTitle(row) }}</title><polyline v-for='(points, index) in trendSegments(row.trend)' :key='index' :points='points' /><g v-for='(points, index) in trendSegments(row.trend)' :key='`points-${index}`'><circle v-for='point in points.split(" ")' :key='point' :cx='point.split(",")[0]' :cy='point.split(",")[1]' r='1.75' /></g></svg>
                <div v-else-if='isSpu && canEditEntries && isInventoryOrderField(column.key)' class='entry-editor'>
                  <input class='entry-input' :class='{ "is-number": column.key === "orderQuantity" }' type='text'
                    :inputmode='column.key === "orderQuantity" ? "numeric" : "text"' :maxlength='column.key === "remark" ? 2000 : column.key === "minimumOrder" ? 255 : 9'
                    :aria-label='`${row.styleCode} ${column.label}`' :aria-invalid='Boolean(edits.state(row, column.key)?.error)'
                    :aria-busy='edits.state(row, column.key)?.saving' :disabled='edits.state(row, column.key)?.saving'
                    :value='edits.text(row, column.key)' placeholder='—'
                    @input='edits.change(row, column.key, ($event.target as HTMLInputElement).value)'
                    @blur='edits.save(row, column.key)' @keydown.esc.prevent='edits.cancel(row, column.key); ($event.target as HTMLInputElement).blur()' @keydown.enter.prevent='($event.target as HTMLInputElement).blur()' />
                  <div v-if='edits.state(row, column.key)?.error' class='entry-error' role='alert'>
                    <span :title='edits.state(row, column.key)?.error'>{{ edits.state(row, column.key)?.error }}</span>
                    <button type='button' @click='edits.save(row, column.key)'>重试</button>
                  </div>
                </div>
                <span v-else class='detail-value' :class='{ "has-need": column.key === "replenishmentUnits" && Number(row[column.key]) > 0 }' :title='cellTitle(row, column.key)'>{{ detailCell(row, column.key) }}</span>
              </div></td>
              <td class='operation-column'><button v-if='isSpu' class='action-button' type='button' @click='workflowSearch = String(row.styleCode); activeTab = "spu-review"'>审核</button></td>
            </tr>
          </template>
          <template v-if='isDetail && detailsLoading'><tr v-for='index in 5' :key='index' class='detail-skeleton' aria-hidden='true'><td :colspan='visibleColumns.length + 2'><span></span></td></tr></template>
          <tr v-if='!isDetail || (!detailsLoading && !detailRows.length)' class='empty-row' :aria-hidden='isGroupedOrder ? undefined : true'><td :colspan='visibleColumns.length + (isGroupedOrder ? 1 : 2)'>
            <div v-if='isGroupedOrder' class='sku-review-empty' aria-live='polite'>
              <PackageOpen :size='32' :stroke-width='1.25' aria-hidden='true' />
              <strong>{{ emptyTitle }}</strong>
              <p>{{ isPurchase ? '接入SKU审核通过的明细后，按款式汇总采购单。' : '接入SKU审核数据后，按款式显示颜色、尺码及下单明细。' }}</p>
              <button v-if='hasFilters' class='action-button' type='button' @click='resetFilters'>重置筛选</button>
            </div>
          </td></tr></tbody>
        </table>
      </div>
      <div v-if='!isGroupedOrder && (!isDetail || (!detailsLoading && !detailRows.length))' class='orders-empty' aria-live='polite'>
        <PackageOpen :size='36' :stroke-width='1.25' aria-hidden='true' />
        <strong>{{ emptyTitle }}</strong>
        <p>{{ isSpuReview ? '接入SPU审核数据后查看待审核款式。' : detailsError ? '读取失败 请重试' : hasFilters ? '调整搜索或分类后重试' : activeTab === 'spu' ? '商品库存暂无有款式编码的记录 同步库存后查看' : '商品库存暂无记录 同步库存后查看' }}</p>
        <button v-if='hasFilters' type='button' class='action-button' @click='resetFilters'>重置筛选</button>
      </div>
<nav v-if='isDetail' class='spu-review-pagination' aria-label='库存明细分页'>
        <span>共 {{ details?.total ?? 0 }} {{ activeTab === 'spu' ? '款' : '个 SKU' }}</span>
        <button class='pagination-arrow' type='button' aria-label='上一页' :disabled='detailsLoading || !details || details.page <= 1' @click='detailPage = (details?.page ?? 1) - 1'><ChevronLeft :size='14' aria-hidden='true' /></button>
        <span class='current-page' aria-current='page'>{{ details?.page ?? 1 }}</span>
        <button class='pagination-arrow' type='button' aria-label='下一页' :disabled='detailsLoading || !details || details.page >= details.pages' @click='detailPage = (details?.page ?? 1) + 1'><ChevronRight :size='14' aria-hidden='true' /></button>
        <AppSelect v-model='detailPageSize' :options='pageSizeOptions' aria-label='每页明细条数' />
      </nav>

    </section>
    <Teleport to='body'><Transition name='entry-toast'><div v-if='editNotice' class='entry-toast' role='status'>{{ editNotice }}</div></Transition></Teleport>
  </div>
</template>

<style scoped>
.orders-page {
  --order-accent: #0f8e84;
  --order-accent-strong: #076b64;
  display: grid;
  gap: 12px;
  min-width: 0;
}
.detail-error { margin: 0; color: var(--error); font-size: 12px; }
.summary-error { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin: 0; padding: 0 20px 12px; color: var(--error); font-size: 12px; }
.detail-cell { display: flex; height: 48px; min-width: 0; align-items: center; overflow: hidden; }
.detail-cell.is-numeric { justify-content: flex-end; }
.detail-product { display: flex; width: 100%; min-width: 0; max-height: 48px; flex-direction: column; gap: 0; line-height: 16px; }
.detail-product > *, .detail-value { display: block; min-width: 0; max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.detail-product strong { font-weight: 500; }
.detail-product span, .detail-product small { color: var(--on-surface-muted); }
.detail-image { display: block; flex: 0 0 40px; width: 40px; height: 48px; object-fit: contain; border-radius: 8px; }
.detail-image-empty { color: var(--on-surface-subtle); }
.inventory-detail-row { height: 64px; }
.inventory-detail-row td { box-sizing: border-box; height: 64px; padding: 7px 12px; overflow: hidden; vertical-align: middle; border-bottom: 1px solid var(--divider-subtle); background: var(--surface); font-variant-numeric: tabular-nums; }
.inventory-detail-row .selection-column { padding-inline: 0; }
.detail-skeleton td { box-sizing: border-box; height: 64px; padding: 8px 12px; }
.detail-trend { display: block; width: 80px; height: 36px; flex: 0 0 80px; overflow: hidden; color: var(--order-accent); }
.detail-trend polyline { fill: none; stroke: currentColor; stroke-width: 1.5px; }
.detail-trend circle { fill: currentColor; }
.detail-value.has-need { color: #c25a2f; }
.entry-editor { display: flex; flex-direction: column; width: 100%; min-width: 0; gap: 2px; }
.entry-input { box-sizing: border-box; width: 100%; height: 28px; min-width: 0; padding: 0 10px; color: var(--on-surface); background: var(--surface); border: 1px solid var(--divider); border-radius: 18px; font: inherit; outline: none; transition: border-color 120ms ease-out; }
.entry-input.is-number { text-align: right; }
.entry-input:focus { border-color: var(--order-accent); }
.entry-input[aria-invalid='true'] { border-color: var(--error); }
.entry-input:disabled { opacity: .6; }
.entry-error { display: flex; gap: 4px; min-width: 0; color: var(--error); font-size: 10px; line-height: 14px; }
.entry-error span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.entry-error button { flex-shrink: 0; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-decoration: underline; }
.entry-toast { position: fixed; top: 24px; left: 50%; z-index: 1200; padding: 10px 20px; border: 1px solid var(--divider); border-radius: 18px; background: var(--surface); color: var(--on-surface); box-shadow: 0 4px 20px #14151914; transform: translateX(-50%); font-size: 12px; }
.entry-toast-enter-active, .entry-toast-leave-active { transition: opacity 180ms ease-out, transform 180ms ease-out; }
.entry-toast-enter-from, .entry-toast-leave-to { opacity: 0; transform: translate(-50%, -6px); }
@media (prefers-reduced-motion: reduce) { .entry-toast-enter-active, .entry-toast-leave-active { transition: none; } }
.detail-skeleton span { display: block; height: 12px; border-radius: 4px; background: var(--surface-alt); }
.orders-toolbar, .table-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.order-metrics, .orders-toolbar, .order-filters, .orders-table-panel { border-radius: 18px; }
.segmented { display: inline-flex; align-items: center; flex: 0 0 auto; padding: 2px; background: var(--surface); border: 1px solid var(--divider); border-radius: 18px; }
.segmented button { display: inline-flex; min-height: 28px; align-items: center; justify-content: center; padding: 0 12px; color: var(--on-surface-muted); background: transparent; border: 0; border-radius: 999px; font-size: 12px; white-space: nowrap; transition: color 120ms ease-out, background-color 120ms ease-out; }
.segmented button:hover { color: var(--order-accent-strong); background: var(--surface-alt); }
.segmented button[aria-pressed='true'], .segmented button[aria-selected='true'] { color: var(--on-primary); background: var(--primary); font-weight: 600; }
.order-metrics { background: var(--surface); border-block: 1px solid var(--divider-subtle); }
.order-metrics dl { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); margin: 0; padding: 20px 0; }
.order-metric { min-width: 0; padding: 0 20px; }
.order-metric + .order-metric { border-left: 1px solid var(--divider-subtle); }
.order-metric dt { color: var(--on-surface-muted); font-size: 12px; line-height: 20px; }
.order-metric dd { display: flex; align-items: baseline; gap: 8px; margin: 4px 0 0; }
.order-metric strong { color: var(--on-surface); font-size: 25px; font-weight: 600; line-height: 32px; font-variant-numeric: tabular-nums; }
.order-metric dd > span { color: var(--on-surface-subtle); font-size: 11.5px; }
.orders-toolbar { justify-content: space-between; row-gap: 12px; padding: 12px; background: #fff; border-block: 1px solid var(--divider-subtle); }
.table-actions { gap: 8px; }
.action-button, .reset-button { display: inline-flex; min-height: 32px; align-items: center; justify-content: center; gap: 6px; padding: 0 12px; color: var(--on-surface); background: var(--surface); border: 1px solid var(--divider); border-radius: 18px; font-size: 12px; white-space: nowrap; }
.action-button:hover:not(:disabled), .reset-button:hover { color: var(--order-accent-strong); border-color: var(--order-accent); }
.action-button.primary { color: #fcfcfd; background: var(--order-accent); border-color: var(--order-accent); }
.action-button:disabled { color: var(--on-surface-subtle); background: var(--surface-alt); border-color: var(--divider-subtle); cursor: not-allowed; }
.action-button.primary:disabled { color: var(--on-surface-muted); background: #dceeea; border-color: #dceeea; }
.order-filters { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; padding: 12px; background: var(--surface); border-block: 1px solid var(--divider-subtle); }
.order-search { display: flex; width: 204px; max-width: 100%; height: 32px; align-items: center; gap: 8px; padding: 0 12px; color: var(--on-surface-subtle); border: 1px solid var(--divider); border-radius: 18px; }
.order-search:focus-within { border-color: var(--order-accent); }
.order-search input { width: 100%; height: 100%; min-width: 0; padding: 0; color: var(--on-surface); background: transparent; border: 0; outline: 0; font: inherit; font-size: 12px; line-height: 30px; }
.order-search input::placeholder { color: var(--on-surface-subtle); }
.reset-button { width: 32px; padding: 0; }
.filter-count { margin-left: auto; color: var(--on-surface-muted); font-size: 11.5px; white-space: nowrap; }
.orders-page :deep(.app-select__trigger), .orders-page :deep(.app-date-range__trigger) { min-height: 32px; font-size: 12px; }
.orders-table-panel { position: relative; min-width: 0; overflow: hidden; background: var(--surface); border-block: 1px solid var(--divider-subtle); }
.table-scroll { width: 100%; overflow: auto; scrollbar-width: thin; scrollbar-color: var(--divider) transparent; }
.orders-table { width: 100%; table-layout: fixed; border-collapse: separate; border-spacing: 0; color: var(--on-surface); font-size: 11.5px; }
.orders-table th { height: 56px; padding: 8px 12px; color: #3b3c42; background: #faf7f2; border-bottom: 1px solid var(--divider); font-weight: 500; text-align: left; white-space: nowrap; }
.orders-table th + th { border-left: 1px solid var(--divider-subtle); }
.orders-table th small { display: block; margin-top: 3px; color: #6f7078; font-size: 10px; font-weight: 400; }
.column-sort { display: flex; width: 100%; min-height: 32px; align-items: center; justify-content: space-between; gap: 4px; padding: 0; color: inherit; background: transparent; border: 0; text-align: left; font: inherit; }
.column-sort:hover { color: var(--order-accent-strong); }
.column-sort svg { flex-shrink: 0; color: var(--on-surface-subtle); }
.orders-table th[aria-sort='ascending'], .orders-table th[aria-sort='descending'] { color: var(--order-accent-strong); }
.selection-column { position: sticky; left: 0; z-index: 1; text-align: center !important; }
.selection-column input { width: 14px; height: 14px; margin: 0; vertical-align: middle; }
.operation-column { position: sticky; right: 0; z-index: 1; box-shadow: -6px 0 12px rgb(20 21 25 / 3%); }
.empty-row td { height: 320px; padding: 0; }
.orders-empty { position: absolute; inset: 56px 0 16px; display: flex; align-items: center; justify-content: center; flex-direction: column; gap: 12px; padding: 24px; color: var(--on-surface-subtle); pointer-events: none; text-align: center; }
.orders-empty strong { color: var(--on-surface-muted); font-size: 13.5px; font-weight: 500; }
.orders-empty p { margin: 0; font-size: 12px; line-height: 1.7; }
.orders-empty button { pointer-events: auto; }
.orders-page :focus-visible { outline-color: var(--order-accent); }
.spu-review-filters { display: flex; min-width: 0; align-items: center; flex-wrap: wrap; gap: 12px; padding: 12px; background: #fff; border-radius: 18px; }
.spu-review-counts { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; color: var(--on-surface-muted); font-size: 11.5px; }
.spu-review-counts strong { font-weight: 500; font-variant-numeric: tabular-nums; }
.spu-review-counts > span { white-space: nowrap; }
.spu-review-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-left: auto; }
.is-spu-review .orders-table th { height: 40px; }
.is-spu-review .orders-empty { inset: 40px 0 64px; }
.spu-review-pagination { display: flex; min-height: 56px; justify-content: flex-end; align-items: center; flex-wrap: wrap; gap: 8px; padding: 8px 16px; border-top: 1px solid var(--divider-subtle); color: var(--on-surface-muted); font-size: 11.5px; }
.pagination-arrow { display: inline-flex; width: 28px; height: 28px; align-items: center; justify-content: center; padding: 0; color: var(--on-surface-subtle); background: transparent; border: 0; border-radius: 12px; }
.pagination-arrow:disabled { cursor: not-allowed; }
.current-page { display: inline-flex; min-width: 28px; height: 28px; align-items: center; justify-content: center; border: 1px solid var(--primary); border-radius: 12px; color: var(--primary); }
.sku-review-filters { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; padding: 12px; background: #fff; border-radius: 18px; }
.sku-review-actions { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 8px; margin-left: auto; }
.sku-review-select-all, .sku-review-selection { display: inline-flex; align-items: center; gap: 6px; color: var(--on-surface-muted); font-size: 11.5px; white-space: nowrap; }
.sku-review-select-all { cursor: not-allowed; }
.sku-review-select-all input, .sku-review-size-checkbox { width: 14px; height: 14px; margin: 0; vertical-align: middle; }
.sku-review-size-checkbox { margin-right: 8px; }
.sku-review-product { display: flex; min-width: 0; align-items: center; gap: 12px; padding: 16px; }
.sku-review-image { display: flex; width: 40px; height: 40px; flex: 0 0 40px; align-items: center; justify-content: center; color: var(--on-surface-subtle); background: var(--surface-alt); border-radius: 12px; }
.sku-review-product-info { min-width: 0; flex: 1; }
.sku-review-product h2 { margin: 0 0 4px; color: var(--on-surface-muted); font-size: 13.5px; font-weight: 500; }
.sku-review-product-meta { display: flex; flex-wrap: wrap; gap: 4px 12px; color: var(--on-surface-muted); font-size: 11.5px; }
.sku-review-product-meta span { white-space: nowrap; }
:is(.is-sku-review, .is-purchase) .table-scroll { width: calc(100% - 32px); margin: 0 16px; border: 1px solid var(--divider-subtle); border-radius: 12px; container-type: inline-size; }
:is(.is-sku-review, .is-purchase) .orders-table th { height: 40px; padding-block: 8px; }
:is(.is-sku-review, .is-purchase) .empty-row td { height: 180px; }
.sku-review-empty { display: flex; min-height: 180px; flex-direction: column; align-items: center; justify-content: center; gap: 12px; width: 100cqw; max-width: 100%; padding: 24px; color: var(--on-surface-subtle); text-align: center; }
.sku-review-empty strong { color: var(--on-surface-muted); font-size: 13.5px; font-weight: 500; }
.sku-review-empty p { margin: 0; font-size: 12px; line-height: 1.7; }
.sku-review-totals { display: flex; flex-wrap: wrap; gap: 8px 16px; margin: 12px 16px; color: var(--on-surface-muted); font-size: 11.5px; }
.sku-review-totals div { display: flex; gap: 8px; }
.sku-review-totals dd { margin: 0; color: var(--on-surface); font-variant-numeric: tabular-nums; }
.sku-review-distribution { margin: 0 16px 16px; padding: 12px; border: 1px solid var(--divider-subtle); border-radius: 12px; }
.sku-review-distribution-header { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.sku-review-distribution h3 { margin: 0; color: var(--on-surface); font-size: 11.5px; font-weight: 500; }
.sku-review-distribution-header > span { color: var(--on-surface-muted); font-size: 11.5px; }
.sku-review-legend { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 12px; color: var(--on-surface-muted); font-size: 11.5px; }
.sku-review-legend span { display: inline-flex; align-items: center; gap: 6px; }
.sku-review-legend i { width: 16px; height: 4px; border-radius: 2px; }
.sales-swatch { background: #a4a6ae; }
.allocation-swatch { background: var(--order-accent); }
.sku-review-distribution-empty { display: flex; min-height: 64px; align-items: center; justify-content: center; color: var(--on-surface-subtle); font-size: 12px; line-height: 1.7; text-align: center; }
.purchase-summary { display: flex; min-width: 0; align-items: center; flex-wrap: wrap; gap: 12px; padding: 12px; background: #fff; border-radius: 18px; }
.purchase-totals { margin: 0; color: var(--on-surface-muted); font-size: 11.5px; line-height: 20px; }
.purchase-totals strong { color: var(--on-surface); font-weight: 500; font-variant-numeric: tabular-nums; }
.purchase-actions { display: flex; min-width: 0; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 8px; margin-left: auto; }
.is-purchase .table-scroll { margin-bottom: 16px; }
.is-purchase .orders-table th:nth-child(3) { text-align: right; }
@media (max-width: 1100px) {
  .order-metrics dl { grid-template-columns: repeat(3, minmax(0, 1fr)); row-gap: 20px; }
  .order-metric:nth-child(3n + 1) { border-left: 0; }
}
@media (max-width: 680px) {
  .order-metrics dl { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .order-metric { padding-inline: 16px; }
  .order-metric:nth-child(3n + 1) { border-left: 1px solid var(--divider-subtle); }
  .order-metric:nth-child(2n + 1) { border-left: 0; }
  .order-tabs { display: grid; width: 100%; grid-template-columns: repeat(5, minmax(0, 1fr)); }
  .order-tabs button { min-width: 0; padding-inline: 4px; font-size: 11.5px; }
  .table-actions { width: 100%; }
  .order-search { flex: 1 0 100%; width: 100%; }
  .order-filters :deep(.app-select) { flex: 1 1 calc(50% - 4px); }
  .order-filters :deep(.app-select__trigger) { width: 100%; }
  .spu-review-actions { width: 100%; margin-left: 0; }
  .spu-review-statuses { width: 100%; }
  .spu-review-statuses button { flex: 1; padding-inline: 8px; }
  .sku-review-actions { width: 100%; margin-left: 0; justify-content: flex-start; }
  .sku-review-product { flex-wrap: wrap; }
  .sku-review-product > .action-button { margin-left: 52px; }
  .sku-review-empty { padding: 20px; }
  .purchase-actions { width: 100%; margin-left: 0; justify-content: flex-start; }
}
</style>
