import { onScopeDispose, shallowRef, watch } from 'vue'
import type { InventoryDetails, fetchInventoryDetails } from '../api/inventory'

type DetailQuery = Parameters<typeof fetchInventoryDetails>[0]
type SummaryFilters = Pick<DetailQuery, 'basis' | 'search' | 'category' | 'level' | 'stockStatus' | 'season' | 'arrivalFrom' | 'arrivalTo'>

// The overview describes styles, regardless of which detail table is currently visible.
export function useInventoryOrderSummary(
  filters: () => SummaryFilters,
  user: () => unknown,
  read: (query: DetailQuery) => Promise<InventoryDetails>,
) {
  const summary = shallowRef<InventoryDetails['summary'] | null>(null)
  const notes = shallowRef<InventoryDetails['notes']>()
  const loading = shallowRef(false), error = shallowRef('')
  let generation = 0, disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined

  async function load(query: DetailQuery, version: number) {
    try {
      const result = await read(query)
      if (disposed || version !== generation) return
      summary.value = result.summary; notes.value = result.notes
    } catch (cause) {
      if (!disposed && version === generation) error.value = cause instanceof Error ? cause.message : '下单概况读取失败 请重试'
    } finally { if (!disposed && version === generation) loading.value = false }
  }
  function reload(delay = 0) {
    clearTimeout(timer)
    const version = ++generation
    const query: DetailQuery = { ...filters(), mode: 'spu', sort: 'product', order: 'ascending', page: 1, pageSize: 20 }
    summary.value = null; notes.value = undefined; loading.value = true; error.value = ''
    if (delay) timer = setTimeout(() => { void load(query, version) }, delay)
    else void load(query, version)
  }
  watch([() => JSON.stringify(filters()), user], (values, previous) => {
    reload(previous && values[1] === previous[1] ? 120 : 0)
  }, { immediate: true })
  onScopeDispose(() => { disposed = true; generation++; clearTimeout(timer) })
  return { summary, notes, loading, error, reload }
}
