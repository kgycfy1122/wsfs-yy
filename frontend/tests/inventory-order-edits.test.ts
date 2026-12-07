import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectScope, nextTick, ref } from 'vue'
import { useInventoryOrderEdits } from '../src/composables/useInventoryOrderEdits.ts'
import type { InventoryOrderEntry } from '../src/api/inventory'

const row = { id: 'spu:001', styleCode: '001', minimumOrder: null, orderQuantity: null, remark: null }
function setup() {
  const user = ref('first'), allowed = ref(true)
  const requests: Array<{ input: InventoryOrderEntry & { previous: string | number | null }; resolve: (value: InventoryOrderEntry) => void; reject: (error: Error) => void }> = []
  const changes: InventoryOrderEntry[] = [], scope = effectScope()
  const state = scope.run(() => useInventoryOrderEdits(() => user.value, () => allowed.value, value => changes.push(value), input => new Promise((resolve, reject) => requests.push({ input, resolve, reject }))))!
  return { state, scope, user, allowed, requests, changes }
}
test('editable cells save zero, skip unchanged values and retain inputs on failed saves for retry', async () => {
  const { state, scope, requests, changes } = setup()
  try {
    state.change(row, 'minimumOrder', '0')
    const saving = state.save(row, 'minimumOrder')
    assert.deepEqual(requests[0]!.input, { styleCode: '001', field: 'minimumOrder', previous: null, value: '0' })
    await state.save(row, 'minimumOrder'); assert.equal(requests.length, 1, 'Enter followed by blur cannot double-submit')
    requests[0]!.resolve({ styleCode: '001', field: 'minimumOrder', value: '0' }); await saving
    assert.equal(state.text(row, 'minimumOrder'), '0'); assert.equal(state.notice.value, '保存成功')
    await state.save(row, 'minimumOrder'); assert.equal(requests.length, 1)
    state.change(row, 'remark', '待确认尺码')
    const failed = state.save(row, 'remark'); requests[1]!.reject(new Error('保存失败')); await failed
    assert.equal(state.text(row, 'remark'), '待确认尺码'); assert.equal(state.state(row, 'remark')?.error, '保存失败')
    const retry = state.save(row, 'remark'); requests[2]!.resolve({ styleCode: '001', field: 'remark', value: '待确认尺码' }); await retry
    assert.equal(changes.length, 2)
    state.change(row, 'minimumOrder', '')
    const clearing = state.save(row, 'minimumOrder')
    assert.equal(requests[3]!.input.previous, '0'); assert.equal(requests[3]!.input.value, null)
    requests[3]!.resolve({ styleCode: '001', field: 'minimumOrder', value: null }); await clearing
    assert.equal(state.text(row, 'minimumOrder'), '')
    state.change(row, 'minimumOrder', '每色20件起订')
    const textSave = state.save(row, 'minimumOrder')
    assert.equal(requests[4]!.input.value, '每色20件起订')
    requests[4]!.resolve({ styleCode: '001', field: 'minimumOrder', value: '每色20件起订' }); await textSave
    assert.equal(state.text(row, 'minimumOrder'), '每色20件起订')
  } finally { scope.stop() }
})
test('validation and permissions prevent invalid edits while cells and user sessions stay isolated', async () => {
  const { state, scope, requests, changes, user, allowed } = setup()
  try {
    for (const text of ['-1', '1.2', '1e3', '1000000000']) {
      state.change(row, 'orderQuantity', text); await state.save(row, 'orderQuantity')
      assert.ok(state.state(row, 'orderQuantity')?.error)
    }
    assert.equal(requests.length, 0)
    allowed.value = false; state.change(row, 'remark', '无权限'); await state.save(row, 'remark'); assert.equal(requests.length, 0)
    allowed.value = true; state.change(row, 'orderQuantity', '24')
    const pending = state.save(row, 'orderQuantity')
    state.change({ ...row, styleCode: 'A' }, 'orderQuantity', '7')
    assert.equal(state.text(row, 'orderQuantity'), '24')
    assert.equal(state.text({ ...row, styleCode: 'A' }, 'orderQuantity'), '7')
    user.value = 'second'; await nextTick()
    requests[0]!.resolve({ styleCode: '001', field: 'orderQuantity', value: 24 }); await pending
    assert.equal(changes.length, 0); assert.equal(state.notice.value, '')
    assert.equal(state.text(row, 'orderQuantity'), '')
  } finally { scope.stop() }
})

test('automatic display values save with the manual baseline, Esc cancels and fresh source tokens expire clean cells', async () => {
  const { state, scope, requests } = setup()
  const automatic = { ...row, orderQuantity: 20, orderManualQuantity: null, orderEntryToken: '0:2026-12-04:0' }
  try {
    state.change(automatic, 'orderQuantity', '31')
    state.cancel(automatic, 'orderQuantity')
    await state.save(automatic, 'orderQuantity')
    assert.equal(requests.length, 0); assert.equal(state.text(automatic, 'orderQuantity'), '20')
    state.change(automatic, 'orderQuantity', '0')
    const save = state.save(automatic, 'orderQuantity')
    assert.deepEqual(requests[0]!.input, { styleCode: '001', field: 'orderQuantity', previous: null, value: 0, token: '0:2026-12-04:0' })
    requests[0]!.resolve({ styleCode: '001', field: 'orderQuantity', value: 0, token: '0:2026-12-04:1' }); await save
    const changed = { ...automatic, orderQuantity: 40, orderEntryToken: '1:2026-12-04:1' }
    assert.equal(state.text(changed, 'orderQuantity'), '40')
    state.change(changed, 'orderQuantity', '50')
    assert.equal(state.text({ ...changed, orderQuantity: 60, orderEntryToken: '2:2026-12-04:1' }, 'orderQuantity'), '50', 'refresh cannot destroy an unsaved input')
  } finally { scope.stop() }
})
