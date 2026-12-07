import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectScope, reactive, shallowRef, toRef, watch } from 'vue'
import type { TaobaoGalleryProduct } from '../src/api/taobao'
import {
  createTaobaoGalleryState, filterTaobaoGalleryProducts,
  reconcileTaobaoGalleryCategories, matchesTaobaoOverview,
} from '../src/utils/taobao-gallery'

const metric = { revenue: 100, promotionCost: 10 }
const product = (id: string, category: string | null) => ({
  id, category, productNo: id, name: id, arrivalDate: null,
  sales: { d7: metric, d30: metric, new7: metric, new30: metric },
}) as unknown as TaobaoGalleryProduct

test('the saved unclassified filter no longer hides every card and overview after categories are imported', () => {
  const rows = [product('1', '毛针织衫'), product('2', '衬衫')]
  const state = createTaobaoGalleryState()
  state.selectedCategories = ['未分类']
  assert.equal(filterTaobaoGalleryProducts(rows, state).length, 0)
  assert.equal(rows.filter(row => matchesTaobaoOverview(row, state)).length, 0)
  assert.equal(reconcileTaobaoGalleryCategories(state, rows), true)
  assert.deepEqual(state.selectedCategories, [])
  assert.equal(filterTaobaoGalleryProducts(rows, state).length, 2)
  assert.equal(rows.filter(row => matchesTaobaoOverview(row, state)).length, 2)
})

test('valid unclassified and category choices remain selected and unrelated filters are preserved', () => {
  const state = createTaobaoGalleryState()
  state.selectedCategories = ['未分类', '毛衣']; state.keyword = 'keep'; state.season = '冬'
  state.minSales = '50'; state.spuStatuses = ['淘汰款']
  const before = JSON.stringify(state), categories = state.selectedCategories
  assert.equal(reconcileTaobaoGalleryCategories(state, [product('1', null), product('2', '毛衣')]), false)
  assert.equal(state.selectedCategories, categories)
  assert.equal(JSON.stringify(state), before)
  state.selectedCategories = ['未分类', '毛衣', '不存在的类目']
  assert.equal(reconcileTaobaoGalleryCategories(state, [product('1', '毛衣')]), true)
  assert.deepEqual(state.selectedCategories, ['毛衣'])
  assert.equal(state.keyword, 'keep'); assert.equal(state.season, '冬')
  assert.equal(state.minSales, '50'); assert.deepEqual(state.spuStatuses, ['淘汰款'])
})

test('loading or an empty source never erases cached categories, and existing hidden-category rules still apply', () => {
  const state = createTaobaoGalleryState()
  state.selectedCategories = ['未分类']
  assert.equal(reconcileTaobaoGalleryCategories(state, []), false)
  assert.deepEqual(state.selectedCategories, ['未分类'])
  state.selectedCategories = ['毛衣', '无效商品']
  assert.equal(reconcileTaobaoGalleryCategories(state, [product('1', '毛衣'), product('2', '无效商品')]), true)
  assert.deepEqual(state.selectedCategories, ['毛衣'])
})

test('loaded rows and history-restored categories both reconcile without a reactive loop', () => {
  const scope = effectScope()
  try {
    scope.run(() => {
      const state = reactive(createTaobaoGalleryState())
      state.selectedCategories = ['未分类']
      const rows = shallowRef<TaobaoGalleryProduct[]>([])
      watch([rows, toRef(state, 'selectedCategories')], () => {
        reconcileTaobaoGalleryCategories(state, rows.value)
      }, { immediate: true, flush: 'sync' })
      assert.deepEqual(state.selectedCategories, ['未分类'])
      rows.value = [product('1', '毛衣')]
      assert.deepEqual(state.selectedCategories, [])
      state.selectedCategories = ['未分类', '毛衣']
      assert.deepEqual(state.selectedCategories, ['毛衣'])
    })
  } finally { scope.stop() }
})
