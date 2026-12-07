import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isDiagnosisReplayPending, setDiagnosisReplayPending } from '../dist/diagnosis-workload.js'
import { setTimeout as delay } from 'node:timers/promises'
import { startTaobaoCache, taobaoCache } from '../dist/taobao-cache.js'
import { notifyTaobaoSourceChanged } from '../dist/taobao-source-events.js'
import { database } from '../dist/db.js'

test('cache deferral stays active until the replay queue is drained', () => {
  assert.equal(isDiagnosisReplayPending(), false)
  setDiagnosisReplayPending(true)
  assert.equal(isDiagnosisReplayPending(), true)
  setDiagnosisReplayPending(false)
  assert.equal(isDiagnosisReplayPending(), false)
})

test('startup, hourly signals and source events defer aggregates until replay finishes', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const original = { refresh: taobaoCache.refresh, idle: taobaoCache.idle }
  let builds = 0, stop
  taobaoCache.refresh = async () => { builds++; return {} }
  taobaoCache.idle = async () => {}
  try {
    setDiagnosisReplayPending(true)
    stop = startTaobaoCache()
    notifyTaobaoSourceChanged(); notifyTaobaoSourceChanged()
    t.mock.timers.tick(3_600_000)
    await delay(1100)
    assert.equal(builds, 0, 'replay must not race repeated whole-dashboard aggregations')
    setDiagnosisReplayPending(false); notifyTaobaoSourceChanged()
    await delay(20)
    assert.equal(builds, 1, 'completion merges pending signals into one final aggregate')
    await stop(); stop = undefined
  } finally {
    setDiagnosisReplayPending(false)
    if (stop) await stop()
    taobaoCache.refresh = original.refresh; taobaoCache.idle = original.idle
    await database.end()
  }
})
