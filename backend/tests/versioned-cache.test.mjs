import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createVersionedCache } from '../dist/versioned-cache.js'

function fixture() {
  const state = { version: '1', builds: 0, stored: null, errors: [], build: null, write: null }
  const dependencies = {
    version: async () => state.version,
    build: async () => { state.builds++; return state.build ? state.build() : { value: state.version } },
    read: async () => state.stored,
    write: async (entry) => { if (state.write) await state.write(entry); state.stored = entry },
    onError: (error) => state.errors.push(error),
  }
  return { state, dependencies, cache: createVersionedCache(dependencies) }
}

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

test('cold concurrent requests share one build; unchanged versions never expire; restart reuses storage', async () => {
  const { state, dependencies, cache } = fixture()
  const gate = deferred()
  state.build = async () => { await gate.promise; return { value: '1' } }
  const first = cache.get(), second = cache.get()
  gate.resolve()
  assert.equal(await first, await second)
  assert.equal(state.builds, 1)
  const now = Date.now
  Date.now = () => now() + 86400_000
  try { assert.equal(await cache.get(), await first) } finally { Date.now = now }
  const restarted = createVersionedCache(dependencies)
  assert.deepEqual(await restarted.get(), { value: '1' })
  assert.equal(state.builds, 1)
})

test('changed sources serve the previous result during refresh, then replace it in full', async () => {
  const { state, cache } = fixture()
  const previous = await cache.get()
  state.version = '2'
  const gate = deferred()
  state.build = async () => { await gate.promise; return { value: '2' } }
  assert.equal(await cache.get(), previous)
  assert.equal(await cache.get(), previous)
  gate.resolve()
  await cache.refresh()
  assert.deepEqual(await cache.get(), { value: '2' })
  assert.equal(state.builds, 2)
})

test('manual refresh rebuilds an unchanged version and coalesces repeated requests', async () => {
  const { state, cache } = fixture()
  const previous = await cache.get()
  const gate = deferred()
  state.build = async () => { await gate.promise; return { value: 'recalculated' } }
  const first = cache.refresh(true), second = cache.refresh(true)
  assert.equal(first, second)
  assert.equal(await cache.get(), previous)
  gate.resolve()
  assert.deepEqual(await first, { value: 'recalculated' })
  assert.deepEqual(await cache.get(), { value: 'recalculated' })
  assert.equal(state.builds, 2)
})

test('failed manual refresh rejects without replacing the last successful data', async () => {
  const { state, cache } = fixture()
  const previous = await cache.get()
  state.build = async () => { throw new Error('manual aggregation failed') }
  await assert.rejects(cache.refresh(true), /manual aggregation failed/)
  assert.equal(await cache.get(), previous)
  assert.equal(state.stored.data, previous)
})

test('imports arriving during a build cannot publish an older version over the latest one', async () => {
  const { state, cache } = fixture()
  await cache.get()
  state.version = '2'
  const started = deferred(), gate = deferred()
  state.build = async () => {
    const value = state.version
    if (value === '2') { started.resolve(); await gate.promise }
    return { value }
  }
  const refresh = cache.refresh()
  await started.promise
  state.version = '3'
  assert.equal(cache.refresh(), refresh)
  gate.resolve()
  assert.deepEqual(await refresh, { value: '3' })
  assert.equal(state.stored.version, '3')
  assert.equal(state.builds, 3)
})

test('failed refresh retains previous results and the next request can retry', async () => {
  const { state, cache } = fixture()
  const previous = await cache.get()
  state.version = '2'
  state.build = async () => { throw new Error('SQL failure') }
  assert.equal(await cache.get(), previous)
  await cache.idle()
  assert.equal(state.stored.data, previous)
  assert.ok(state.errors.some((error) => error.message === 'SQL failure'))
  state.build = null
  await cache.refresh()
  assert.deepEqual(await cache.get(), { value: '2' })
})

test('Redis read/write failures fall back to memory without failing a completed aggregate', async () => {
  const { state, dependencies } = fixture()
  dependencies.read = async () => { throw new Error('Redis read failure') }
  state.write = async () => { throw new Error('Redis write failure') }
  const cache = createVersionedCache(dependencies)
  assert.deepEqual(await cache.get(), { value: '1' })
  assert.deepEqual(await cache.get(), { value: '1' })
  assert.equal(state.builds, 1)
  assert.equal(state.errors.length, 2)
})

test('continually changing sources have bounded retries and never publish mixed results', async () => {
  const { state, cache } = fixture()
  await cache.get()
  state.version = '2'
  state.build = async () => { state.version = String(Number(state.version) + 1); return { incomplete: true } }
  await assert.rejects(cache.refresh(), /kept changing/)
  assert.equal(state.builds, 4)
  assert.deepEqual(state.stored.data, { value: '1' })
})

test('only a stable completed generation is announced, and reused cached data is not announced again', async () => {
  const { state, dependencies } = fixture()
  const published = []
  const cache = createVersionedCache({ ...dependencies, onPublished: data => published.push(data.value) })
  await cache.get(); assert.deepEqual(published, ['1'])
  await cache.get(); assert.deepEqual(published, ['1'])
  state.version = '2'
  state.build = async () => {
    const value = state.version
    if (value === '2') state.version = '3'
    return { value }
  }
  await cache.refresh()
  assert.deepEqual(published, ['1', '3'])
  state.version = '4'; state.build = async () => { throw new Error('failed aggregate') }
  await assert.rejects(cache.refresh(), /failed aggregate/)
  assert.deepEqual(published, ['1', '3'])
})

test('subscribing to the current snapshot never scans sources or starts an aggregate', async () => {
  const { state, dependencies } = fixture()
  let scans = 0
  const cache = createVersionedCache({ ...dependencies, version: async () => { scans++; return state.version } })
  assert.equal(await cache.peek(), null)
  assert.equal(state.builds, 0); assert.equal(scans, 0)
  state.stored = { version: 'old', data: { value: 'old' } }
  const restarted = createVersionedCache({ ...dependencies, version: async () => { scans++; return state.version } })
  assert.deepEqual(await restarted.peek(), { value: 'old' })
  assert.equal(state.builds, 0); assert.equal(scans, 0)
})
