<script setup lang='ts'>
import { computed, ref, watch } from 'vue'
import { ArrowDown, ArrowUp, ArrowUpDown, Check, ChevronLeft, ChevronRight, Download, ImageOff, PackageOpen, RotateCcw, Search, Send, Sparkles, Undo2, X } from '@lucide/vue'
import AppSelect from '../components/AppSelect.vue'
import AppDateRange from '../components/AppDateRange.vue'
import { currentUser } from '../auth/session'
import { inventoryStructureDimensions } from '../data/inventory-structure'
import { columnsForOrderTab, orderTabs, type OrderTab } from '../data/inventory-orders'

const activeTab = ref<OrderTab>('spu')
const columnMode = ref('all')
const search = ref(''), category = ref(''), level = ref(''), season = ref(''), remark = ref('')
const source = ref(''), productAge = ref(''), stockStatus = ref(''), reviewStatus = ref('')
const arrivalFrom = ref(''), arrivalTo = ref('')
const sortKey = ref(''), sortOrder = ref<'ascending' | 'descending'>('descending')
const spuReviewSearch = ref(''), spuReviewStatus = ref('all'), spuReviewPageSize = ref('20')
const spuReviewSortKey = ref(''), spuReviewSortOrder = ref<'ascending' | 'descending'>('descending')
const skuReviewSearch = ref(''), skuReviewPageSize = ref('20')
const spuReviewStatuses = [
  { value: 'all', label: '全部' }, { value: 'pending', label: '待审核' },
  { value: 'approved', label: '已通过' }, { value: 'rejected', label: '已驳回' },
]
const pageSizeOptions = ['20', '50', '100'].map(value => ({ value, label: `${value} 条/页` }))

const metrics = [
  { label: '筛后款数', unit: '款' }, { label: '需下单款数', unit: '款' },
  { label: '缺货款数', unit: '款' }, { label: '筛后需补件数', unit: '件' },
  { label: '理论库存合计', unit: '件' }, { label: '近7天推广花费', unit: '元' },
]
const activeTabLabel = computed(() => orderTabs.find(tab => tab.key === activeTab.value)!.label)
const isSpuReview = computed(() => activeTab.value === 'spu-review')
const isSkuReview = computed(() => activeTab.value === 'sku-review')
const isReview = computed(() => isSpuReview.value || isSkuReview.value)
const isPurchase = computed(() => activeTab.value === 'purchase')
const isGroupedOrder = computed(() => isSkuReview.value || isPurchase.value)
const isDetail = computed(() => activeTab.value === 'spu' || activeTab.value === 'sku')
const availableColumns = computed(() => columnsForOrderTab(activeTab.value))
const visibleColumns = computed(() => availableColumns.value.filter(column => !isDetail.value || columnMode.value === 'all' || column.compact))
const tableWidth = computed(() => visibleColumns.value.reduce((width, column) => width + column.width, isGroupedOrder.value ? 144 : 184))
const activeSortKey = computed(() => isSpuReview.value ? spuReviewSortKey.value : sortKey.value)
const activeSortOrder = computed(() => isSpuReview.value ? spuReviewSortOrder.value : sortOrder.value)
const hasFilters = computed(() => isPurchase.value ? false : isSkuReview.value ? Boolean(skuReviewSearch.value) : isSpuReview.value ? Boolean(spuReviewSearch.value || spuReviewStatus.value !== 'all') : [search.value, category.value, level.value, season.value, remark.value, source.value,
  productAge.value, stockStatus.value, reviewStatus.value, arrivalFrom.value, arrivalTo.value].some(Boolean))
const emptyTitle = computed(() => hasFilters.value ? '暂无符合条件的数据' : `暂无${activeTabLabel.value.replace('明细', '')}数据`)

function dimensionOptions(key: string, label: string) {
  const items = inventoryStructureDimensions.find(dimension => dimension.key === key)?.items ?? []
  return [{ value: '', label }, ...items.filter(item => item.label && item.label !== '其他').map(item => ({ value: item.label, label: item.label }))]
}
const categoryOptions = dimensionOptions('category', '全部类目')
const levelOptions = dimensionOptions('sales-level', '全部层级')
const seasonOptions = dimensionOptions('season', '全部季节')
const sourceOptions = dimensionOptions('source', '全部来源')
const ageOptions = dimensionOptions('new-old', '新老品')
const remarkOptions = [{ value: '', label: '不限备注' }, { value: 'exclude-offline', label: '不含下架' }, { value: 'offline', label: '仅看下架' }]
const stockOptions = [{ value: '', label: '库存状态' }, { value: 'shortage', label: '缺货' }, { value: 'available', label: '有库存' }]
const reviewOptions = [{ value: '', label: '审核状态' }, { value: 'pending', label: '待审核' }, { value: 'approved', label: '已通过' }, { value: 'withdrawn', label: '已撤回' }]

function resetFilters() {
  if (isSkuReview.value) {
    skuReviewSearch.value = ''
    return
  }
  if (isSpuReview.value) {
    spuReviewSearch.value = ''; spuReviewStatus.value = 'all'
    spuReviewSortKey.value = ''; spuReviewSortOrder.value = 'descending'
    return
  }
  search.value = ''; category.value = ''; level.value = ''; season.value = ''; remark.value = ''
  source.value = ''; productAge.value = ''; stockStatus.value = ''; reviewStatus.value = ''
  arrivalFrom.value = ''; arrivalTo.value = ''; sortKey.value = ''; sortOrder.value = 'descending'
}

function sortBy(key: string) {
  if (isSpuReview.value) {
    spuReviewSortOrder.value = spuReviewSortKey.value === key && spuReviewSortOrder.value === 'descending' ? 'ascending' : 'descending'
    spuReviewSortKey.value = key
    return
  }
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
  activeTab.value = tab.key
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
    <section v-if='isDetail' class='order-metrics' aria-label='下单概况'>
      <dl>
        <div v-for='metric in metrics' :key='metric.label' class='order-metric'>
          <dt>{{ metric.label }}</dt>
          <dd><strong aria-label='尚未接入数据'>—</strong><span>{{ metric.unit }}</span></dd>
        </div>
      </dl>
    </section>

    <div class='orders-toolbar'>
      <div class='segmented order-tabs' role='tablist' aria-label='下单看板视图' @keydown='handleTabKeydown'>
        <button v-for='tab in orderTabs' :id='`order-tab-${tab.key}`' :key='tab.key' type='button' role='tab'
          :aria-selected='activeTab === tab.key' :tabindex='activeTab === tab.key ? 0 : -1'
          aria-controls='orders-panel' @click='activeTab = tab.key'>{{ tab.label }}</button>
      </div>
      <div v-if='isDetail' class='table-actions'>
        <button class='action-button' type='button' disabled title='下单数据及建议接口尚未接入'><Sparkles :size='14' aria-hidden='true' />AI 建议</button>
        <button class='action-button primary' type='button' disabled title='暂无可审核数据'><Check :size='14' aria-hidden='true' />批量通过</button>
        <button class='action-button' type='button' disabled title='暂无可撤回数据'><Undo2 :size='14' aria-hidden='true' />批量撤回</button>
        <div class='segmented' role='group' aria-label='表格列模式'>
          <button type='button' :aria-pressed='columnMode === "compact"' @click='columnMode = "compact"'>精简列</button>
          <button type='button' :aria-pressed='columnMode === "all"' @click='columnMode = "all"'>全部列</button>
        </div>
        <button class='action-button' type='button' disabled title='暂无可导出数据'><Download :size='14' aria-hidden='true' />导出 CSV</button>
        <button class='action-button' type='button' disabled title='暂无可导出数据'><Download :size='14' aria-hidden='true' />导出 Excel</button>
      </div>
    </div>

    <form v-if='isSpuReview' class='spu-review-filters' aria-label='SPU审核筛选' @submit.prevent>
      <div class='order-search'><Search :size='15' aria-hidden='true' /><input v-model='spuReviewSearch' type='search' placeholder='搜索款号 / 名称' aria-label='搜索审核款号或名称' /></div>
      <div class='spu-review-counts' role='status' aria-label='审核数量尚未接入'>
        <span>待审核 <strong>—</strong> 款</span><span aria-hidden='true'>/</span>
        <span>已通过 <strong>—</strong> 款</span><span aria-hidden='true'>/</span>
        <span>已驳回 <strong>—</strong> 款</span>
      </div>
      <div class='spu-review-actions'>
        <button class='action-button primary' type='button' disabled title='暂无可审核数据'><Check :size='14' aria-hidden='true' />批量通过</button>
        <button class='action-button' type='button' disabled title='暂无可审核数据'><X :size='14' aria-hidden='true' />批量驳回</button>
        <div class='segmented spu-review-statuses' role='group' aria-label='SPU审核状态'>
          <button v-for='status in spuReviewStatuses' :key='status.value' type='button'
            :aria-pressed='spuReviewStatus === status.value' @click='spuReviewStatus = status.value'>{{ status.label }}</button>
        </div>
      </div>
    </form>

    <form v-else-if='isSkuReview' class='sku-review-filters' aria-label='SKU审核筛选' @submit.prevent>
      <div class='order-search'><Search :size='15' aria-hidden='true' /><input v-model='skuReviewSearch' type='search' placeholder='搜索款号 / 名称' aria-label='搜索SKU审核款号或名称' /></div>
      <div class='sku-review-actions'>
        <label class='sku-review-select-all'><input type='checkbox' disabled />全选全部款</label>
        <span class='sku-review-selection' role='status'>已选 0 / 共 <span aria-label='SKU总数尚未接入'>—</span> 个 SKU</span>
        <button class='action-button primary' type='button' disabled title='暂无可审核SKU'><Check :size='14' aria-hidden='true' />批量通过</button>
        <button class='action-button' type='button' disabled title='暂无可撤回SKU'><Undo2 :size='14' aria-hidden='true' />批量撤回</button>
      </div>
    </form>

    <section v-else-if='isPurchase' class='purchase-summary' aria-label='采购单汇总'>
      <p class='purchase-totals' role='status' aria-label='采购单数量尚未接入'>共 <strong>—</strong> 款 · <strong>—</strong> 个 SKU · 合计 <strong>—</strong> 件</p>
      <div class='purchase-actions'>
        <label class='sku-review-select-all'><input type='checkbox' disabled />全选全部款</label>
        <span class='sku-review-selection' role='status'>已选 0 / 共 <span aria-label='采购单SKU总数尚未接入'>—</span> 个 SKU</span>
        <button class='action-button' type='button' disabled title='暂无可撤回采购明细'><Undo2 :size='14' aria-hidden='true' />批量撤回</button>
        <button class='action-button' type='button' disabled title='采购单发送接口尚未接入'><Send :size='14' aria-hidden='true' />发送采购单</button>
        <button class='action-button' type='button' disabled title='暂无可导出采购数据'><Download :size='14' aria-hidden='true' />导出 CSV</button>
        <button class='action-button' type='button' disabled title='暂无可导出采购数据'><Download :size='14' aria-hidden='true' />导出 Excel</button>
        <button class='action-button primary' type='button' disabled title='暂无可标记采购明细'><Check :size='14' aria-hidden='true' />标记已下单</button>
      </div>
    </section>

    <form v-else class='order-filters' aria-label='下单筛选' @submit.prevent>
      <div class='order-search'><Search :size='15' aria-hidden='true' /><input v-model='search' type='search' placeholder='搜索款号 / 名称' aria-label='搜索款号或名称' /></div>
      <AppSelect v-model='category' :options='categoryOptions' aria-label='筛选类目' />
      <AppSelect v-model='level' :options='levelOptions' aria-label='筛选层级' />
      <AppSelect v-model='season' :options='seasonOptions' aria-label='筛选季节' />
      <AppSelect v-model='remark' :options='remarkOptions' aria-label='筛选备注' />
      <AppSelect v-model='source' :options='sourceOptions' aria-label='筛选款式来源' />
      <AppSelect v-model='productAge' :options='ageOptions' aria-label='筛选新老品' />
      <AppSelect v-model='stockStatus' :options='stockOptions' aria-label='筛选库存状态' />
      <AppSelect v-model='reviewStatus' :options='reviewOptions' aria-label='筛选审核状态' />
      <AppDateRange v-model:start='arrivalFrom' v-model:end='arrivalTo' label='上新日期' aria-label='筛选上新日期' />
      <button class='reset-button' type='button' title='重置全部筛选' aria-label='重置全部筛选' @click='resetFilters'><RotateCcw :size='14' aria-hidden='true' /></button>
      <span class='filter-count' role='status'>当前 0 行</span>
    </form>

    <section id='orders-panel' role='tabpanel' :aria-labelledby='`order-tab-${activeTab}`' tabindex='0' class='orders-table-panel'>
      <header v-if='isGroupedOrder' class='sku-review-product'>
        <div class='sku-review-image' aria-label='商品图片尚未接入'><ImageOff :size='20' aria-hidden='true' /></div>
        <div class='sku-review-product-info'>
          <h2>款式 / 名称 —</h2>
          <div v-if='isPurchase' class='sku-review-product-meta'><span>款号 —</span><span>合计下单 — 件</span><span>— 个 SKU</span></div>
          <div v-else class='sku-review-product-meta'><span>款号 —</span><span>建议整款下单数 —</span><span>待审核 — / —</span></div>
        </div>
        <button v-if='isPurchase' class='action-button' type='button' disabled title='暂无可撤回款式'>整款撤回</button>
        <button v-else class='action-button primary' type='button' disabled title='暂无可审核款式'>整款通过</button>
      </header>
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
          <tbody><tr class='empty-row' :aria-hidden='isGroupedOrder ? undefined : true'><td :colspan='visibleColumns.length + (isGroupedOrder ? 1 : 2)'>
            <div v-if='isGroupedOrder' class='sku-review-empty' aria-live='polite'>
              <PackageOpen :size='32' :stroke-width='1.25' aria-hidden='true' />
              <strong>{{ emptyTitle }}</strong>
              <p>{{ isPurchase ? '接入SKU审核通过的明细后，按款式汇总采购单。' : '接入SKU审核数据后，按款式显示颜色、尺码及下单明细。' }}</p>
              <button v-if='hasFilters' class='action-button' type='button' @click='resetFilters'>重置筛选</button>
            </div>
          </td></tr></tbody>
        </table>
      </div>
      <div v-if='!isGroupedOrder' class='orders-empty' aria-live='polite'>
        <PackageOpen :size='36' :stroke-width='1.25' aria-hidden='true' />
        <strong>{{ emptyTitle }}</strong>
        <p>{{ isSpuReview ? '接入SPU审核数据后查看待审核款式。' : `接入库存、销量及下单规则后查看${activeTabLabel}。` }}</p>
        <button v-if='hasFilters' type='button' class='action-button' @click='resetFilters'>重置筛选</button>
      </div>
      <template v-if='isSkuReview'>
        <dl class='sku-review-totals' aria-label='SKU下单汇总'>
          <div><dt>尺码合计</dt><dd>—</dd></div><div><dt>明细合计</dt><dd>—</dd></div>
          <div><dt>整款下单数</dt><dd>—</dd></div><div><dt>差额</dt><dd>—</dd></div>
        </dl>
        <section class='sku-review-distribution' aria-labelledby='sku-review-distribution-title'>
          <div class='sku-review-distribution-header'>
            <h3 id='sku-review-distribution-title'>颜色结构 · 销量占比 vs 分配占比</h3>
            <span>满足周转目标：— 天 / 目标 — 天</span>
          </div>
          <div class='sku-review-legend' aria-label='颜色结构图例'><span><i class='sales-swatch' aria-hidden='true'></i>销量占比</span><span><i class='allocation-swatch' aria-hidden='true'></i>分配占比</span></div>
          <div class='sku-review-distribution-empty'>接入颜色销量及SKU分配数据后显示对比。</div>
        </section>
      </template>
      <nav v-if='isReview' class='spu-review-pagination' :aria-label='`${activeTabLabel}分页`'>
        <span aria-label='审核总数尚未接入'>共 — 款</span>
        <button type='button' class='pagination-arrow' aria-label='上一页' disabled><ChevronLeft :size='14' aria-hidden='true' /></button>
        <span class='current-page' aria-current='page'>1</span>
        <button type='button' class='pagination-arrow' aria-label='下一页' disabled><ChevronRight :size='14' aria-hidden='true' /></button>
        <AppSelect v-if='isSpuReview' v-model='spuReviewPageSize' :options='pageSizeOptions' aria-label='每页审核款数' />
        <AppSelect v-else v-model='skuReviewPageSize' :options='pageSizeOptions' aria-label='每页SKU审核款数' />
      </nav>
    </section>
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
.order-search input { width: 100%; min-width: 0; padding: 0; color: var(--on-surface); background: transparent; border: 0; outline: 0; font: inherit; font-size: 12px; }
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
