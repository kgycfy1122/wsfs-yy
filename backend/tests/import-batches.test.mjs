import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { writeImportBatches } from '../dist/import-batches.js'
import { importPromotion, parsePromotionFile, promotionHeaders } from '../dist/promotion-import.js'

after(async () => { await database.end() })

test('splits 100001 records into three logical batches without skipping or duplicating records', async () => {
  const original = config.uploadImportBatchRows
  config.uploadImportBatchRows = 50000
  let processed = 0
  let queries = 0
  const progress = []
  try {
    const rows = Array.from({ length: 100001 }, (_, i) => i)
    const batches = await writeImportBatches(rows, async (values) => {
      queries++
      assert.ok(values.length <= 250)
      for (const value of values) assert.equal(value, processed++)
    }, (value) => progress.push(value))
    assert.equal(batches, 3)
    assert.equal(processed, rows.length)
    assert.equal(queries, 401)
    assert.deepEqual(progress.filter((item) => item.processedRows === (item.batch - 1) * 50000).map((item) => [item.batch, item.processedRows]), [[1, 0], [2, 50000], [3, 100000]])
    assert.deepEqual(progress.at(-1), { batch: 3, totalBatches: 3, processedRows: 100001, totalRows: 100001 })
  } finally { config.uploadImportBatchRows = original }
})

test('reads and imports a complete 50001-row CSV across the former hard limit', async () => {
  const originalConnection = database.getConnection
  const originalBatchRows = config.uploadImportBatchRows
  config.uploadImportBatchRows = 50000
  let processed = 0
  let committed = 0
  let rolledBack = 0
  let failAfter = Infinity
  const progress = []
  database.getConnection = async () => ({
    beginTransaction: async () => {},
    query: async (_sql, [values] = []) => {
      if (_sql.includes('GET_LOCK(')) return [[{ acquired: 1 }], []]
      if (_sql.includes('RELEASE_LOCK(')) return [[{ released: 1 }], []]
      if (_sql.startsWith('UPDATE `库存下单批次`')) return [{ affectedRows: 1 }, []]
      if (_sql.startsWith('SELECT')) return [[], []]
      if (processed >= failAfter) throw new Error('later batch failed')
      for (const value of values) {
        assert.equal(value[3], String(1099700000000 + processed++))
        assert.equal(value[8], '0.12500000')
      }
      return [{ affectedRows: values.length }, []]
    },
    commit: async () => { committed++ }, rollback: async () => { rolledBack++ }, release: () => {},
  })
  try {
    const source = promotionHeaders.join(',') + '\n' + Array.from({ length: 50001 }, (_, i) =>
      `2026-11-25,人群推广,冬季计划,${1099700000000 + i},100,0.2,2,4.45,12.5%,50,10,1%,500,2%,10,2,445,40%,4,10,50000,100`,
    ).join('\n')
    const parsed = parsePromotionFile(Buffer.from(source), '超过五万.csv')
    assert.equal(parsed.rows.length, 50001)
    assert.equal(parsed.rows.at(-1)[3], '1099700050000')
    const result = await importPromotion(parsed, (value) => progress.push(value))
    assert.equal(result.rows, 50001)
    assert.equal(result.batches, 2)
    assert.equal(processed, 50001)
    assert.equal(committed, 1)
    assert.equal(rolledBack, 0)
    assert.equal(progress.at(-1).processedRows, 50001)
    processed = 0; failAfter = 50000
    await assert.rejects(importPromotion(parsed), /later batch failed/)
    assert.equal(committed, 1)
    assert.equal(rolledBack, 1)
  } finally { database.getConnection = originalConnection; config.uploadImportBatchRows = originalBatchRows }
})
