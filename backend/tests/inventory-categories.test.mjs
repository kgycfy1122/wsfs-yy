import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inventoryCategories } from '../dist/inventory-categories.js'

test('product category mapping preserves exact style identifiers and excludes missing or conflicting categories', () => {
  const result = inventoryCategories([
    { styleCode: ' 001 ', category: ' T恤 ' }, { styleCode: '001', category: 'T恤' },
    { styleCode: 'A', category: '衬衫' }, { styleCode: 'a', category: null },
    { styleCode: 'B', category: '毛衣' }, { styleCode: 'B', category: '背心' },
    { styleCode: '', category: '风衣' }, { styleCode: 'C', category: '' },
  ])
  assert.equal(result.byStyle.get('001'), 'T恤'); assert.equal(result.byStyle.has('1'), false)
  assert.equal(result.byStyle.get('A'), '衬衫'); assert.equal(result.byStyle.has('a'), false)
  assert.equal(result.byStyle.get('B'), null)
  assert.deepEqual(result.categories, ['T恤', '衬衫'])
})
