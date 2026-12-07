import assert from 'node:assert/strict'
import { once, EventEmitter } from 'node:events'
import { test } from 'node:test'
import express from 'express'
import { createCacheEvents } from '../dist/cache-events.js'
import { createVersionedCache } from '../dist/versioned-cache.js'

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
async function fixture(current) {
  const publications = new EventEmitter()
  const events = createCacheEvents({ current, subscribe(listener) {
    publications.on('published', listener)
    return () => publications.off('published', listener)
  } })
  const app = express()
  app.get('/', (req, res, next) => { if (req.get('x-test-user') !== 'active') res.sendStatus(401); else next() }, events.handle)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { publications, url: `http://127.0.0.1:${server.address().port}/`,
    async connect() {
      const controller = new AbortController()
      const response = await fetch(`http://127.0.0.1:${server.address().port}/`, { signal: controller.signal, headers: { 'x-test-user': 'active' } })
      const reader = response.body.getReader()
      let buffer = ''
      return { response, close: () => controller.abort(), async next() {
        for (;;) {
          const boundary = buffer.indexOf('\n\n')
          if (boundary >= 0) {
            const message = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2)
            if (message.startsWith('data: ')) return JSON.parse(message.slice(6))
          } else {
            const value = await reader.read()
            if (value.done) return null
            buffer += new TextDecoder().decode(value.value)
          }
        }
      } }
    }, async close() { events.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) },
  }
}

test('an authenticated open page receives a newly published cache without another page request', { timeout: 5000 }, async () => {
  let source = '1', stored = null, builds = 0, gate
  const ready = deferred()
  const cache = createVersionedCache({ version: async () => source,
    read: async () => stored, write: async entry => { stored = entry },
    build: async () => { builds++; const value = source; if (gate) { ready.resolve(); await gate.promise }; return { cacheRevision: value } },
    onError: error => { throw error }, onPublished: data => runtime.publications.emit('published', data.cacheRevision),
  })
  const runtime = await fixture(() => cache.get())
  let stream, reconnect
  try {
    assert.equal((await fetch(runtime.url)).status, 401)
    stream = await runtime.connect()
    assert.match(stream.response.headers.get('content-type'), /text\/event-stream/)
    assert.equal(stream.response.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await stream.next(), { cacheRevision: '1' })
    source = '2'; gate = deferred()
    const building = cache.refresh(); await ready.promise
    let announced = false
    const next = stream.next().then(value => { announced = true; return value })
    await Promise.resolve(); assert.equal(announced, false, 'a partially built generation cannot be announced')
    gate.resolve(); await building
    assert.deepEqual(await next, { cacheRevision: '2' })
    assert.equal(builds, 2)
    reconnect = await runtime.connect()
    assert.deepEqual(await reconnect.next(), { cacheRevision: '2' }, 'reconnect recovers updates missed while offline')
    assert.equal(builds, 2, 'reconnecting does not rebuild unchanged data')
  } finally { stream?.close(); reconnect?.close(); await runtime.close() }
  assert.equal(runtime.publications.listenerCount('published'), 0)
})

test('connection setup cannot send an old snapshot after a newer publication', { timeout: 5000 }, async () => {
  const snapshot = deferred()
  const runtime = await fixture(() => snapshot.promise)
  let stream
  try {
    stream = await runtime.connect()
    runtime.publications.emit('published', 'new')
    snapshot.resolve({ cacheRevision: 'old' })
    assert.deepEqual(await stream.next(), { cacheRevision: 'new' })
  } finally { stream?.close(); await runtime.close() }
})
