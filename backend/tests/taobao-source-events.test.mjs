import assert from 'node:assert/strict'
import { test } from 'node:test'
import { database } from '../dist/db.js'
import { importOperations } from '../dist/operations-import.js'
import { importPromotion } from '../dist/promotion-import.js'
import { importProductImages } from '../dist/product-image-import.js'
import { onInventoryImported, onOperationsImported, onTaobaoSourceChanged } from '../dist/taobao-source-events.js'

test('each source notifies only after commit; rollback and skipped rows do not trigger cache rebuilds', async () => {
  const original = database.getConnection
  const calls = []
  let failed = false
  database.getConnection = async () => ({
    beginTransaction: async () => { calls.push('begin') },
    query: async (sql) => {
      if (sql.includes('GET_LOCK(')) return [[{ acquired: 1 }], []]
      if (sql.includes('RELEASE_LOCK(')) return [[{ released: 1 }], []]
      if (failed) throw new Error('write failure')
      if (sql.startsWith('SELECT CAST(MAX(`统计日期`)')) return [[{ as_of: null }], []]
      return sql.startsWith('SELECT') ? [[], []] : [{ affectedRows: 1 }, []]
    },
    commit: async () => { calls.push('commit') },
    rollback: async () => { calls.push('rollback') },
    release: () => { calls.push('release') },
  })
  const stop = onTaobaoSourceChanged(() => { calls.push('notify') })
  const stopInventory = onInventoryImported(() => { calls.push('inventory-imported') })
  const stopImport = onOperationsImported(() => { calls.push('operations-imported') })
  const operations = Array(26).fill(null)
  operations[0] = '2026-11-26'; operations[1] = '123'
  const promotion = Array(22).fill(null)
  promotion[0] = '2026-11-26'; promotion[1] = '人群推广'; promotion[2] = '人群主推'; promotion[3] = '123'
  const images = { styleCode: '123', arrivalDate: null, productCategory: null, season: null }
  try {
    for (const [run, row] of [[importOperations, operations], [importPromotion, promotion], [importProductImages, images]]) {
      calls.length = 0
      await run({ rows: [row], skippedRows: 0 })
      assert.deepEqual(calls, run === importProductImages ? ['begin', 'commit', 'inventory-imported', 'release'] : ['begin', 'commit', 'release', 'notify', ...(run === importOperations ? ['operations-imported'] : [])])
      calls.length = 0
      failed = true
      await assert.rejects(run({ rows: [row], skippedRows: 0 }), /write failure/)
      assert.deepEqual(calls, ['begin', 'rollback', 'release'])
      failed = false
      calls.length = 0
      await run({ rows: [], skippedRows: 1 })
      assert.deepEqual(calls, [])
    }
  } finally {
    stop()
    stopImport(); stopInventory()
    database.getConnection = original
  }
})
