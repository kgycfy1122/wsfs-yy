import assert from 'node:assert/strict'
import { test } from 'node:test'
import express from 'express'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import router from '../dist/routes/taobao.js'
import { taobaoCache } from '../dist/taobao-cache.js'

test('refresh endpoint requires login and allowed origin, then waits for the completed calculation', async () => {
  const original = { execute: database.execute, get: taobaoCache.get, refresh: taobaoCache.refresh }
  const previous = { products: [{ id: '123', revenue: 100 }] }
  const next = { products: [{ id: '123', revenue: 200 }] }
  let release, started, calls = 0, fail = false
  const gate = new Promise((resolve) => { release = resolve })
  const computing = new Promise((resolve) => { started = resolve })
  database.execute = async () => [[{ is_active: 1 }], []]
  taobaoCache.get = async () => previous
  taobaoCache.refresh = async (force) => {
    assert.equal(force, true)
    calls++
    if (fail) throw new Error('failed')
    started()
    await gate
    return next
  }
  const app = express()
  app.use((request, _response, next) => { request.session = { userId: request.get('X-Test-User') }; next() })
  app.use('/taobao', router)
  app.use((_error, _request, response, _next) => response.status(500).json({ error: { message: 'failed' } }))
  const server = await new Promise((resolve) => { const server = app.listen(0, '127.0.0.1', () => resolve(server)) })
  const url = `http://127.0.0.1:${server.address().port}/taobao/dashboard`
  const headers = { 'X-Test-User': 'test-user', Origin: config.allowedOrigins[0] }
  try {
    assert.equal((await fetch(url + '/refresh', { method: 'POST' })).status, 401)
    assert.equal((await fetch(url + '/refresh', { method: 'POST', headers: { 'X-Test-User': 'test-user', Origin: 'https://untrusted.invalid' } })).status, 403)
    assert.equal(calls, 0)
    let completed = false
    const response = fetch(url + '/refresh', { method: 'POST', headers }).then((value) => { completed = true; return value })
    await computing
    assert.equal(completed, false)
    assert.deepEqual(await (await fetch(url, { headers })).json(), previous)
    release()
    assert.deepEqual(await (await response).json(), next)
    assert.equal(calls, 1)
    fail = true
    assert.equal((await fetch(url + '/refresh', { method: 'POST', headers })).status, 500)
    assert.deepEqual(await (await fetch(url, { headers })).json(), previous)
  } finally {
    release()
    database.execute = original.execute
    taobaoCache.get = original.get; taobaoCache.refresh = original.refresh
    await new Promise((resolve) => server.close(resolve))
  }
})
