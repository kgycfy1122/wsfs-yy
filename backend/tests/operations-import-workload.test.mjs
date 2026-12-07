import assert from 'node:assert/strict'
import { test } from 'node:test'
import { database } from '../dist/db.js'
import { beginOperationsImport, shouldDeferOperationsDiagnosis } from '../dist/operations-import-workload.js'
import { runPendingDiagnoses } from '../dist/taobao-diagnosis-store.js'

test('background diagnosis yields to overlapping uploads and allows an explicit run after they finish', async () => {
  const original = database.getConnection
  let connections = 0
  let releasedLocks = 0
  database.getConnection = async () => {
    connections++
    return {
      query: async sql => {
        if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }], []]
        if (sql.includes('RELEASE_LOCK')) { releasedLocks++; return [[], []] }
        return [[], []]
      },
      release() {},
    }
  }
  const first = beginOperationsImport(), second = beginOperationsImport()
  try {
    await runPendingDiagnoses()
    assert.equal(connections, 0)
    first(); first()
    await runPendingDiagnoses({ yieldToUploads: true })
    assert.equal(connections, 0, 'another upload is still active')
    second()
    assert.equal(shouldDeferOperationsDiagnosis(), false)
    assert.equal(shouldDeferOperationsDiagnosis(true), true)
    await runPendingDiagnoses({ yieldToUploads: true })
    assert.equal(connections, 0, 'the next queued file gets a quiet interval')
    await runPendingDiagnoses()
    assert.equal(connections, 1)
    assert.equal(releasedLocks, 1)
  } finally {
    first(); second()
    database.getConnection = original
    await database.end()
  }
})
