import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TaobaoGalleryProduct } from '../src/api/taobao'
import { bagAdjustmentOptions, bagAdjustmentValue, emptyDimensionFilters } from '../src/utils/taobao-filters'
import { createTaobaoGalleryState, filterTaobaoGalleryProducts, readTaobaoGalleryState, taobaoBagAdjustmentCounts, taobaoDimensionScope } from '../src/utils/taobao-gallery'
import { dashboardCalculations } from './helpers/taobao-dashboard'

function product(id: string, crowd: string | null, keyword: string | null, cooperation: string | null = null) {
  const sales = { revenue: 100, promotionCost: 10 }
  return { id, name: id, productNo: id, category: '毛衣', arrivalDate: '2026-11-01', season: '冬',
    cooperationLevel: cooperation, crowdBagAdjustment: crowd, keywordBagAdjustment: keyword,
    crowdAdjustment: '💚增加预算', keywordAdjustment: '❤️下调预算',
    sales: { d7: sales, d30: sales, new7: sales, new30: sales },
  } as unknown as TaobaoGalleryProduct
}
const products = () => [
  product('a', '钱袋2:新品放量', '钱袋5:品类主推', '主推'),
  product('b', '钱袋3:新品主推', null, '主推'),
  product('c', '钱袋4：常规动销', '钱袋2:新品放量', '次推'),
  product('d', '钱袋5:品类主推', '钱袋4:常规动销', null),
  product('e', null, null, '  '),
]

test('bag labels use only adjustment targets 2 through 5 and reject unrelated numbers and empty values', () => {
  assert.deepEqual(bagAdjustmentOptions.map(option => option.label), ['钱袋2', '钱袋3', '钱袋4', '钱袋5'])
  for (const value of ['钱袋2:新品放量', ' 钱袋2：新品放量 ', '钱袋 2', '钱袋2']) assert.equal(bagAdjustmentValue(value), '钱袋2')
  for (const value of [null, undefined, '', '钱袋1:新品测款', '钱袋20:其他', '建议钱袋2', '2：新品放量', '钱袋2x']) assert.equal(bagAdjustmentValue(value), '')
  const actualOnly = { ...product('actual', null, null), crowdBag: '钱袋2:新品放量' }
  assert.deepEqual(taobaoBagAdjustmentCounts([actualOnly], 'crowd'), { 钱袋2: 0, 钱袋3: 0, 钱袋4: 0, 钱袋5: 0 })
})

test('bag filtering supports multiple options and independent channels combined with cooperation and diagnosis', () => {
  const state = createTaobaoGalleryState(), rows = products()
  state.bagAdjustments = ['钱袋2', '钱袋3']
  assert.deepEqual(filterTaobaoGalleryProducts(rows, state).map(p => p.id), ['a', 'b'])
  state.cooperations = ['主推']; state.diagnosisTab = 'keyword'; state.diagnosisStatuses = ['下调']
  assert.deepEqual(filterTaobaoGalleryProducts(rows, state).map(p => p.id), ['a', 'b'])
  state.bagAdjustmentTab = 'keyword'
  assert.deepEqual(filterTaobaoGalleryProducts(rows, state).map(p => p.id), [])
  state.cooperations = []; state.diagnosisStatuses = []
  assert.deepEqual(filterTaobaoGalleryProducts(rows, state).map(p => p.id), ['c'])
  state.bagAdjustments = ['钱袋4']; state.cooperations = ['__none__']
  assert.deepEqual(filterTaobaoGalleryProducts(rows, state).map(p => p.id), ['d'])
})

test('counts use the same base scope as diagnosis and remain stable when options are selected', () => {
  const rows = products()
  rows.push({ ...product('hidden', '钱袋2:新品放量', null), category: '无效商品' })
  const state = createTaobaoGalleryState()
  assert.deepEqual(taobaoBagAdjustmentCounts(taobaoDimensionScope(rows, state), 'crowd'), { 钱袋2: 1, 钱袋3: 1, 钱袋4: 1, 钱袋5: 1 })
  assert.deepEqual(taobaoBagAdjustmentCounts(taobaoDimensionScope(rows, state), 'keyword'), { 钱袋2: 1, 钱袋3: 0, 钱袋4: 1, 钱袋5: 1 })
  state.bagAdjustments = ['钱袋2']; state.cooperations = ['主推']
  assert.equal(taobaoBagAdjustmentCounts(taobaoDimensionScope(rows, state), 'crowd')['钱袋5'], 1)
  state.keyword = 'c'
  assert.deepEqual(taobaoBagAdjustmentCounts(taobaoDimensionScope(rows, state), 'keyword'), { 钱袋2: 1, 钱袋3: 0, 钱袋4: 0, 钱袋5: 0 })
  state.selectedCategories = ['衬衫']
  assert.deepEqual(taobaoBagAdjustmentCounts(taobaoDimensionScope(rows, state), 'crowd'), { 钱袋2: 0, 钱袋3: 0, 钱袋4: 0, 钱袋5: 0 })
})

test('history and templates retain new filters while old or malformed state safely defaults', () => {
  const state = createTaobaoGalleryState()
  state.bagAdjustmentTab = 'keyword'; state.bagAdjustments = ['钱袋2', '钱袋5']; state.cooperations = ['主推']
  const restored = readTaobaoGalleryState({ gallery: JSON.stringify(state) })
  assert.deepEqual(restored, state)
  const { bagAdjustmentTab, bagAdjustments, ...legacy } = state
  const old = readTaobaoGalleryState({ gallery: JSON.stringify(legacy) })
  assert.equal(old.bagAdjustmentTab, 'crowd'); assert.deepEqual(old.bagAdjustments, [])
  assert.deepEqual(old.cooperations, ['主推'])
  const invalid = readTaobaoGalleryState({ gallery: JSON.stringify({ ...state, bagAdjustmentTab: 'sales', bagAdjustments: ['钱袋20', null, '钱袋3', '钱袋3'] }) })
  assert.equal(invalid.bagAdjustmentTab, 'crowd'); assert.deepEqual(invalid.bagAdjustments, ['钱袋3'])
  const draft = emptyDimensionFilters(); draft.bagAdjustments.push('钱袋2')
  assert.deepEqual(emptyDimensionFilters().bagAdjustments, [])
  assert.deepEqual(createTaobaoGalleryState().bagAdjustments, [])
})

test('dashboard counts switch by draft channel and applied bag filters affect overview and gallery together', () => {
  const { state, result } = dashboardCalculations(products())
  assert.equal(result.cooperationCounts.value['主推'], 2)
  assert.equal(result.cooperationCounts.value['__none__'], 2)
  assert.equal(result.bagAdjustmentCounts.value['钱袋3'], 1)
  result.dimensionDraft.bagAdjustmentTab = 'keyword'
  assert.equal(result.bagAdjustmentCounts.value['钱袋3'], 0)
  assert.equal(result.filteredProducts.value.length, 5, 'draft changes wait for apply')
  state.bagAdjustments = ['钱袋2', '钱袋3']; state.cooperations = ['主推']
  assert.deepEqual(result.overviewProducts.value.map((p: TaobaoGalleryProduct) => p.id), ['a', 'b'])
  assert.deepEqual(result.filteredProducts.value.map((p: TaobaoGalleryProduct) => p.id), ['a', 'b'])
  assert.equal(result.salesDimensionFilterCount.value, 2)
  assert.equal(result.bagAdjustmentCounts.value['钱袋5'], 1)
})
