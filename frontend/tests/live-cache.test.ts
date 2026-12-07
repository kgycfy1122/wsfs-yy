import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createRevisionUpdater } from '../src/utils/live-cache'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const tick = () => delay(0)

test('published changes update an open page once without resetting its filters', async () => {
  let current = '1', loads = 0
  const state = { filters: ['毛衣'], pageSize: 60, products: ['old'] }
  const updater = createRevisionUpdater({ current: () => current,
    load: async () => { loads++; return { cacheRevision: '2', products: ['new'] } },
    apply: data => { current = data.cacheRevision; state.products = data.products },
  })
  try {
    updater.notify('1'); await tick(); assert.equal(loads, 0)
    updater.notify('2'); updater.notify('2'); await tick()
    assert.equal(loads, 1); assert.deepEqual(state, { filters: ['毛衣'], pageSize: 60, products: ['new'] })
    updater.notify('2'); await tick(); assert.equal(loads, 1)
  } finally { updater.stop() }
})

test('an upload completed during loading discards the older response and reads the newest generation', async () => {
  let current = '1', loads = 0
  const first = deferred<{ cacheRevision: string }>(), applied: string[] = []
  const updater = createRevisionUpdater({ current: () => current,
    load: async () => ++loads === 1 ? first.promise : { cacheRevision: '3' },
    apply: data => { current = data.cacheRevision; applied.push(current) },
  })
  try {
    updater.notify('2'); updater.notify('3'); first.resolve({ cacheRevision: '2' }); await tick()
    assert.equal(loads, 2); assert.deepEqual(applied, ['3'])
  } finally { updater.stop() }
})

test('transient failure retains the old data and retries without another notification or refresh', async () => {
  let current = '1', loads = 0
  const updater = createRevisionUpdater({ current: () => current, retryMs: 5,
    load: async () => { if (++loads === 1) throw new Error('temporary failure'); return { cacheRevision: '2' } },
    apply: data => { current = data.cacheRevision },
  })
  try {
    updater.notify('2'); await tick(); assert.equal(current, '1')
    await delay(30); assert.equal(current, '2'); assert.equal(loads, 2)
  } finally { updater.stop() }
})

test('leaving the page cancels pending work and prevents a late response replacing data', async () => {
  let current = '1', signal: AbortSignal | undefined
  const pending = deferred<{ cacheRevision: string }>()
  const updater = createRevisionUpdater({ current: () => current,
    load: async value => { signal = value; return pending.promise },
    apply: data => { current = data.cacheRevision },
  })
  updater.notify('2'); updater.stop(); pending.resolve({ cacheRevision: '2' }); await tick()
  assert.equal(signal?.aborted, true); assert.equal(current, '1')
})
