import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { startCacheRefreshSchedule } from '../dist/cache-refresh-schedule.js'
import { startInventoryCache } from '../dist/inventory-cache.js'
import { database } from '../dist/db.js'

test('the cache refresh schedule runs every hour and stops on service shutdown', t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let calls = 0
  const stop = startCacheRefreshSchedule(() => { calls++ }, 60)
  try {
    t.mock.timers.tick(3_599_999); assert.equal(calls, 0)
    t.mock.timers.tick(1); assert.equal(calls, 1)
    t.mock.timers.tick(3_600_000); assert.equal(calls, 2)
    stop(); t.mock.timers.tick(3_600_000); assert.equal(calls, 2)
  } finally { stop() }
})

test('inventory overview schedules a real refresh every hour without a page or upload', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let calls = 0
  const stop = startInventoryCache(async () => { calls++ })
  try {
    await delay(0); assert.equal(calls, 1)
    t.mock.timers.tick(3_600_000)
    await delay(0); assert.equal(calls, 2)
    await stop(); t.mock.timers.tick(3_600_000)
    await delay(0); assert.equal(calls, 2)
  } finally { await stop(); await database.end() }
})
