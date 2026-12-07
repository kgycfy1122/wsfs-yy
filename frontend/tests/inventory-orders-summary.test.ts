import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectScope, nextTick, reactive, ref } from 'vue'
import { useInventoryOrderSummary } from '../src/composables/useInventoryOrderSummary.ts'
import type { InventoryBasis, InventoryDetails, fetchInventoryDetails } from '../src/api/inventory'

const result = (count: number, stock = '100'): InventoryDetails => ({
  mode: 'spu', rows: [], total: count, page: 1, pageSize: 20, pages: 1, categories: [], sortableKeys: [],
  summary: { styleCount: count, theoreticalStock: stock, replenishmentUnits: '10', orderStyles: 3, outOfStockStyles: 2, promotionSpend: '50' },
  notes: { promotionSpend: '按款号汇总' },
})
const wait = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms))
function setup() {
  const filters = reactive({ basis: 'daily' as InventoryBasis, search: '', category: '', level: '', stockStatus: '', season: '', arrivalFrom: '', arrivalTo: '' })
  const user = ref('first')
  const requests: Array<{ query: Parameters<typeof fetchInventoryDetails>[0]; resolve: (result: InventoryDetails) => void; reject: (error: Error) => void }> = []
  const scope = effectScope()
  const state = scope.run(() => useInventoryOrderSummary(() => ({ ...filters }), () => user.value, query => new Promise((resolve, reject) => { requests.push({ query, resolve, reject }) })))!
  return { filters, user, requests, scope, state }
}

test('overview always requests one style summary and stays available while detail modes and pages change', async () => {
  const { requests, scope, state } = setup()
  try {
    assert.equal(requests.length, 1)
    assert.deepEqual({ mode: requests[0]!.query.mode, page: requests[0]!.query.page, pageSize: requests[0]!.query.pageSize, sort: requests[0]!.query.sort }, { mode: 'spu', page: 1, pageSize: 20, sort: 'product' })
    requests[0]!.resolve(result(18237)); await wait()
    const summary = state.summary.value
    const table = reactive({ mode: 'spu', page: 1, sort: 'product', loading: false })
    table.mode = 'sku'; table.loading = true; await nextTick()
    assert.equal(state.summary.value, summary); assert.equal(state.loading.value, false)
    table.page = 4; table.sort = 'actualStock'; await nextTick()
    table.mode = 'spu'; table.loading = false; await nextTick()
    assert.equal(state.summary.value, summary); assert.equal(requests.length, 1)
    assert.equal(state.notes.value?.promotionSpend, '按款号汇总')
  } finally { scope.stop() }
})

test('filters update the shared summary and late responses cannot overwrite newer filters', async () => {
  const { requests, filters, scope, state } = setup()
  try {
    requests[0]!.resolve(result(10)); await wait()
    filters.category = '毛衣'; filters.level = '潜力款'; await nextTick()
    assert.equal(state.summary.value, null)
    await wait(140); assert.equal(requests.length, 2)
    assert.equal(requests[1]!.query.category, '毛衣'); assert.equal(requests[1]!.query.level, '潜力款')
    filters.search = '001'; await nextTick(); await wait(140)
    requests[2]!.resolve(result(1, '0')); await wait()
    requests[1]!.resolve(result(99)); await wait()
    assert.equal(state.summary.value?.styleCount, 1); assert.equal(state.summary.value?.theoreticalStock, '0')
  } finally { scope.stop() }
})

test('failed summary can retry independently of the detail table', async () => {
  const { requests, scope, state } = setup()
  try {
    requests[0]!.reject(new Error('读取失败')); await wait()
    assert.equal(state.error.value, '读取失败'); assert.equal(state.loading.value, false)
    state.reload(); assert.equal(requests.length, 2)
    requests[1]!.resolve(result(0)); await wait()
    assert.equal(state.error.value, ''); assert.equal(state.summary.value?.styleCount, 0)
  } finally { scope.stop() }
})

test('basis switches refresh summary and ignore stale responses from the previous basis', async () => {
  const { requests, filters, scope, state } = setup()
  try {
    assert.equal(requests[0]!.query.basis, 'daily')
    requests[0]!.resolve(result(10)); await wait()
    filters.basis = 'promotion'; await nextTick()
    assert.equal(state.summary.value, null)
    await wait(140)
    assert.equal(requests[1]!.query.basis, 'promotion')
    filters.basis = 'daily'; await nextTick(); await wait(140)
    assert.equal(requests[2]!.query.basis, 'daily')
    requests[2]!.resolve({ ...result(10), summary: { ...result(10).summary, replenishmentUnits: '100' } }); await wait()
    requests[1]!.resolve({ ...result(10), summary: { ...result(10).summary, replenishmentUnits: '200' } }); await wait()
    assert.equal(state.summary.value?.replenishmentUnits, '100')
  } finally { scope.stop() }
})

test('switching users clears the prior summary and disposing ignores pending results', async () => {
  const { requests, user, scope, state } = setup()
  requests[0]!.resolve(result(10)); await wait()
  user.value = 'second'; await nextTick()
  assert.equal(state.summary.value, null); assert.equal(requests.length, 2)
  scope.stop(); requests[1]!.resolve(result(20)); await wait()
  assert.equal(state.summary.value, null)
})
