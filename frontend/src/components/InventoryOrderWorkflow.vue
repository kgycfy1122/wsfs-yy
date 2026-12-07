<script setup lang='ts'>
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Check, ChevronLeft, ChevronRight, Download, RotateCcw, Search, X } from '@lucide/vue'
import { currentUser } from '../auth/session'
import { replenishmentBasis } from '../composables/inventoryBasis'
import { fetchInventoryPurchases, fetchInventoryWorkflow, inventoryPurchaseExportUrl, saveInventoryReview, type InventoryPurchase, type InventoryWorkflow, type InventoryWorkflowStyle } from '../api/inventory'
import type { OrderTab } from '../data/inventory-orders'

const props = defineProps<{ tab: OrderTab; initialSearch?: string }>()
const data = shallowRef<InventoryWorkflow | null>(null), purchases = shallowRef<InventoryPurchase[]>([])
const search = ref(''), page = ref(1), loading = ref(false), busy = ref(false), error = ref(''), notice = ref('')
const allowed = computed(() => ['admin', 'super_admin'].includes(currentUser.value?.role ?? ''))
const statuses: Record<string, string> = { pending: '待审核', approved: '已通过', rejected: '已驳回' }
let controller: AbortController | undefined, version = 0, timer: ReturnType<typeof setTimeout> | undefined, toast: ReturnType<typeof setTimeout> | undefined
const purchaseRows = computed(() => purchases.value.filter(row => [row.styleCode, row.sku].some(value => value.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()))))
const purchaseTotal = computed(() => purchaseRows.value.reduce((sum, row) => sum + Number(row.quantity), 0))
async function load() {
  const generation = ++version
  controller?.abort(); controller = new AbortController(); loading.value = true; error.value = ''
  try {
    if (props.tab === 'purchase') {
      const result = await fetchInventoryPurchases(controller.signal)
      if (generation === version) purchases.value = result.rows
    } else {
      const result = await fetchInventoryWorkflow(replenishmentBasis.value, search.value, page.value, controller.signal)
      if (generation === version) data.value = result
    }
  } catch (cause) { if (generation === version) error.value = cause instanceof Error ? cause.message : '读取失败 请重试' }
  finally { if (generation === version) loading.value = false }
}
function queue() { clearTimeout(timer); timer = setTimeout(() => void load(), 120) }
watch([() => props.tab, replenishmentBasis, () => currentUser.value?.id], () => { search.value = props.initialSearch ?? ''; page.value = 1; data.value = null; purchases.value = []; void load() }, { immediate: true })
watch(search, () => { page.value = 1; if (props.tab !== 'purchase') queue() })
watch(page, queue)
async function review(row: InventoryWorkflowStyle, action: string, sku?: string) {
  if (!data.value || busy.value) return
  busy.value = true; error.value = ''
  try {
    await saveInventoryReview({ batchKey: data.value.batchKey, styleCode: row.styleCode, fingerprint: row.fingerprint, action, ...(sku ? { sku } : {}) })
    notice.value = '保存成功'; clearTimeout(toast); toast = setTimeout(() => { notice.value = '' }, 2200)
    await load()
  } catch (cause) { error.value = cause instanceof Error ? cause.message : '保存失败 请重试' }
  finally { busy.value = false }
}
async function markOrdered(row: InventoryPurchase) {
  if (busy.value) return
  busy.value = true; error.value = ''
  try { await saveInventoryReview({ batchKey: row.batchKey, styleCode: row.styleCode, fingerprint: '0'.repeat(64), action: 'order', sku: row.sku }); await load() }
  catch (cause) { error.value = cause instanceof Error ? cause.message : '保存失败 请重试' }
  finally { busy.value = false }
}
onBeforeUnmount(() => { version++; controller?.abort(); clearTimeout(timer); clearTimeout(toast) })
</script>

<template>
  <section id='orders-panel' role='tabpanel' :aria-labelledby='`order-tab-${tab}`' tabindex='0' class='workflow' :aria-busy='loading'>
    <header class='workflow-toolbar'>
      <label class='workflow-search'><Search :size='15' aria-hidden='true' /><input v-model='search' type='search' placeholder='搜索款号 / 名称' aria-label='搜索审核及采购数据' /></label>
      <span v-if='tab === "purchase"'>共 {{ purchaseRows.length }} 个 SKU · {{ purchaseTotal.toLocaleString() }} 件</span>
      <span v-else>共 {{ data?.total ?? 0 }} 款</span>
      <div v-if='tab !== "purchase"' class='basis'>
        <button :aria-pressed='replenishmentBasis === "daily"' @click='replenishmentBasis = "daily"'>日常口径</button>
        <button :aria-pressed='replenishmentBasis === "promotion"' @click='replenishmentBasis = "promotion"'>大促口径</button>
      </div>
      <template v-else><a :href='inventoryPurchaseExportUrl("csv")' download><Download :size='14' />导出 CSV</a><a :href='inventoryPurchaseExportUrl("xlsx")' download><Download :size='14' />导出 Excel</a></template>
      <button :disabled='loading || busy' aria-label='刷新审核数据' @click='load'><RotateCcw :size='14' /></button>
    </header>
    <p v-if='error' class='workflow-error' role='alert'>{{ error }} <button @click='load'>刷新</button></p>
    <div v-if='loading && !data && !purchases.length' class='workflow-empty'>正在读取</div>
    <template v-else-if='tab === "purchase"'>
      <div class='workflow-scroll'><table><thead><tr><th>批次</th><th>款号</th><th>SKU</th><th>颜色</th><th>尺码</th><th>终审数量</th><th>状态</th><th v-if='allowed'>操作</th></tr></thead>
        <tbody><tr v-for='row in purchaseRows' :key='JSON.stringify([row.batchKey,row.styleCode,row.sku])'><td>{{ row.batchKey }}</td><td>{{ row.styleCode }}</td><td>{{ row.sku }}</td><td>{{ row.color }}</td><td>{{ row.size }}</td><td>{{ row.quantity }}</td><td>{{ row.orderedAt ? '已下单' : '待下单' }}</td><td v-if='allowed'><button :disabled='busy || Boolean(row.orderedAt)' @click='markOrdered(row)'>标记已下单</button></td></tr></tbody>
      </table></div><div v-if='!purchaseRows.length' class='workflow-empty'>暂无已通过 SKU 审核的采购明细</div>
    </template>
    <template v-else>
      <div v-if='tab === "spu-review"' class='workflow-scroll'><table><thead><tr><th>款号</th><th>名称</th><th>需补件数</th><th>整款下单数</th><th>状态</th><th v-if='allowed'>操作</th></tr></thead><tbody>
        <tr v-for='row in data?.rows ?? []' :key='row.styleCode'><td>{{ row.styleCode }}</td><td>{{ row.name }}</td><td>{{ row.replenishmentUnits ?? '—' }}</td><td>{{ row.orderQuantity }}</td><td>{{ statuses[row.status] }}</td><td v-if='allowed' class='row-actions'><button :disabled='busy || row.status === "approved"' @click='review(row,"approve-spu")'><Check :size='14' />通过</button><button :disabled='busy || row.status === "rejected"' @click='review(row,"reject-spu")'><X :size='14' />驳回</button></td></tr>
      </tbody></table></div>
      <template v-else><article v-for='row in data?.rows ?? []' :key='row.styleCode' class='style-group'>
        <header><strong>{{ row.styleCode }}</strong><span>{{ row.name }}</span><span>整款下单 {{ row.orderQuantity }} 件</span><span>{{ statuses[row.status] }}</span><button v-if='allowed' :disabled='busy || row.status !== "approved" || Boolean(row.unallocated || row.difference) || (row.skus.every(item => item.finalQuantity !== null) || row.skus.some(item => item.quantity === null))' @click='review(row,"approve-sku")'>整款通过</button></header>
        <p v-if='row.unallocated || row.difference' class='workflow-error'>{{ row.unallocated ? `尚有 ${row.unallocated} 件无库存缺口可分配` : `已终审数量超过整款下单数 ${-row.difference} 件` }}</p>
        <p v-else-if='row.skus.some(item => item.quantity === null)' class='workflow-error'>部分 SKU 缺少销量或库存数据 补齐后可审核</p>
        <div class='workflow-scroll'><table><thead><tr><th>SKU</th><th>颜色</th><th>尺码</th><th>理论库存</th><th>库存缺口</th><th>下单明细</th><th>终审数量</th><th>状态</th><th v-if='allowed'>操作</th></tr></thead><tbody>
          <tr v-for='sku in row.skus' :key='sku.sku'><td>{{ sku.sku }}</td><td>{{ sku.color }}</td><td>{{ sku.size }}</td><td>{{ sku.theoreticalStock ?? '—' }}</td><td>{{ sku.gap ?? "—" }}</td><td>{{ sku.quantity ?? '—' }}</td><td>{{ sku.finalQuantity ?? '—' }}</td><td>{{ sku.finalQuantity === null ? '待审核' : '已通过' }}</td><td v-if='allowed'><button :disabled='busy || row.status !== "approved" || sku.finalQuantity !== null || sku.quantity === null || Boolean(row.unallocated || row.difference)' @click='review(row,"approve-sku",sku.sku)'>通过</button></td></tr>
        </tbody></table></div>
      </article></template>
      <div v-if='!data?.rows.length' class='workflow-empty'>暂无可审核的下单数据</div>
      <nav class='workflow-pagination' aria-label='审核数据分页'><button :disabled='loading || (data?.page ?? 1) <= 1' aria-label='上一页' @click='page = (data?.page ?? 1) - 1'><ChevronLeft :size='14' /></button><span>{{ data?.page ?? 1 }} / {{ data?.pages ?? 1 }}</span><button :disabled='loading || (data?.page ?? 1) >= (data?.pages ?? 1)' aria-label='下一页' @click='page = (data?.page ?? 1) + 1'><ChevronRight :size='14' /></button></nav>
    </template>
    <Teleport to='body'><Transition name='workflow-toast'><div v-if='notice' class='workflow-toast' role='status'>{{ notice }}</div></Transition></Teleport>
  </section>
</template>

<style scoped>
.workflow { min-width: 0; overflow: hidden; background: var(--surface, #fcfcfd); border-radius: 18px; }
.workflow-toolbar,.style-group>header { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; padding: 12px 16px; font-size: 12px; }
.workflow-search { display: flex; align-items: center; gap: 8px; width: 240px; padding: 0 12px; border: 1px solid var(--divider-subtle); border-radius: 18px; }
.workflow-search input { width: 100%; min-width: 0; height: 32px; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; line-height: normal; outline: 0; }
.workflow-search:focus-within { border-color: var(--order-accent, #0f8e84); }
button,a { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 32px; padding: 0 12px; border: 1px solid var(--divider-subtle); border-radius: 18px; background: transparent; color: inherit; font: inherit; text-decoration: none; cursor: pointer; }
button:disabled { opacity: .4; cursor: not-allowed; }
button[aria-pressed=true] { background: var(--order-accent, #0f8e84); color: #fff; }
.basis { display: flex; gap: 4px; margin-left: auto; }.basis button { font-size: 12px; }
.workflow-scroll { overflow: auto; max-height: 65vh; }table { width: 100%; border-collapse: collapse; font-size: 12px; }th,td { padding: 8px 12px; border-bottom: 1px solid var(--divider-subtle); text-align: left; white-space: nowrap; font-variant-numeric: tabular-nums; }th { position: sticky; top: 0; z-index: 1; background: var(--surface-alt, #f7f7f9); color: var(--on-surface-muted); font-weight: 500; }
.row-actions { display: flex; gap: 8px; }.style-group { margin: 0 16px 16px; border: 1px solid var(--divider-subtle); border-radius: 12px; overflow: hidden; }.style-group>header button { margin-left: auto; }
.workflow-empty { padding: 48px 20px; color: var(--on-surface-muted); text-align: center; font-size: 12px; }.workflow-error { margin: 8px 16px; color: #b93c1c; font-size: 12px; }.workflow-pagination { display: flex; align-items: center; justify-content: flex-end; gap: 12px; padding: 12px 16px; font-size: 12px; }
.workflow-toast { position: fixed; top: 24px; left: 50%; z-index: 1500; transform: translateX(-50%); padding: 10px 18px; border-radius: 12px; background: #141519; color: #fff; font-size: 12px; box-shadow: 0 4px 16px #0002; }.workflow-toast-enter-active,.workflow-toast-leave-active { transition: opacity 180ms ease-out, translate 180ms ease-out; }.workflow-toast-enter-from,.workflow-toast-leave-to { opacity: 0; translate: 0 -8px; }
</style>
