import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { startTaobaoCache, taobaoCache } from '../dist/taobao-cache.js'
import { beginOperationsImport } from '../dist/operations-import-workload.js'
import { notifyTaobaoSourceChanged } from '../dist/taobao-source-events.js'
import { database } from '../dist/db.js'

test('dashboard warming yields throughout sequential uploads and coalesces their final refresh', async () => {
  const original = { refresh: taobaoCache.refresh, idle: taobaoCache.idle }
  let builds = 0, stop
  const finishes = []
  taobaoCache.refresh = async () => { builds++; return {} }
  taobaoCache.idle = async () => {}
  try {
    const first = beginOperationsImport(); finishes.push(first)
    stop = startTaobaoCache()
    notifyTaobaoSourceChanged(); notifyTaobaoSourceChanged()
    await delay(1100)
    assert.equal(builds, 0, 'startup and repeated changes cannot start a scan while importing')
    first()
    await delay(100)
    const second = beginOperationsImport(); finishes.push(second)
    notifyTaobaoSourceChanged()
    await delay(1100)
    assert.equal(builds, 0, 'the next file retains import priority')
    second()
    await delay(100)
    assert.equal(builds, 0, 'allow the next queued file a quiet interval')
    const deadline = Date.now() + 3500
    while (!builds && Date.now() < deadline) await delay(50)
    assert.equal(builds, 1, 'the final dashboard version is eventually built without a page request')
    await delay(150)
    assert.equal(builds, 1, 'repeated import events produce one final scan')
    await stop(); stop = undefined
    notifyTaobaoSourceChanged()
    await delay(20)
    assert.equal(builds, 1, 'shutdown removes timers and source listeners')
  } finally {
    for (const finish of finishes) finish()
    if (stop) await stop()
    taobaoCache.refresh = original.refresh; taobaoCache.idle = original.idle
    await database.end()
  }
})

test('a failed background aggregation retries without any page request or second upload', async () => {
  const original = { refresh: taobaoCache.refresh, idle: taobaoCache.idle }
  let builds = 0, stop
  taobaoCache.refresh = async () => { if (++builds === 1) throw new Error('simulated transient aggregate failure'); return {} }
  taobaoCache.idle = async () => {}
  try {
    stop = startTaobaoCache()
    const deadline = Date.now() + 3500
    while (builds < 2 && Date.now() < deadline) await delay(50)
    assert.equal(builds, 2)
    await delay(100); assert.equal(builds, 2, 'a successful retry ends the retry loop')
  } finally {
    if (stop) await stop()
    taobaoCache.refresh = original.refresh; taobaoCache.idle = original.idle
  }
})

test('hourly refreshes force a new generation and coalesce overlapping ticks', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const original = { refresh: taobaoCache.refresh, idle: taobaoCache.idle }
  const calls = []
  let release, active = 0, maxActive = 0, stop
  const pending = new Promise(resolve => { release = resolve })
  taobaoCache.refresh = async force => {
    calls.push(force); active++; maxActive = Math.max(maxActive, active)
    if (calls.length === 2) await pending
    active--; return {}
  }
  taobaoCache.idle = async () => {}
  try {
    stop = startTaobaoCache(); await delay(0)
    assert.deepEqual(calls, [false])
    t.mock.timers.tick(3_600_000); await delay(0)
    assert.deepEqual(calls, [false, true])
    t.mock.timers.tick(7_200_000); await delay(0)
    assert.equal(calls.length, 2, 'ticks cannot start a parallel aggregate')
    release(); await delay(0)
    assert.deepEqual(calls, [false, true, true], 'overlapping ticks merge into one follow-up generation')
    assert.equal(maxActive, 1)
    await stop(); stop = undefined
    t.mock.timers.tick(3_600_000); await delay(0); assert.equal(calls.length, 3)
  } finally {
    release(); if (stop) await stop()
    taobaoCache.refresh = original.refresh; taobaoCache.idle = original.idle
  }
})
