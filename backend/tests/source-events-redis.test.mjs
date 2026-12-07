import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { config } from '../dist/config.js'
import { redisClient } from '../dist/redis.js'
import { startTaobaoSourceEvents, onTaobaoSourceChanged, notifyTaobaoSourceChanged, flushTaobaoSourceNotifications } from '../dist/taobao-source-events.js'

test('a committed independent import notifies the API across Redis without duplicating local events', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1', timeout: 15000,
}, async () => {
  const original = config.database.name
  config.database.name = 'source_events_test_' + randomUUID().replaceAll('-', '')
  let stop, events = 0
  const remove = onTaobaoSourceChanged(() => { events++ })
  try {
    await redisClient.connect()
    stop = await startTaobaoSourceEvents()
    notifyTaobaoSourceChanged(); await flushTaobaoSourceNotifications()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(events, 1, 'the publisher does not receive a duplicate of its own event')
    const script = `const {redisClient}=await import('./dist/redis.js');
      const {notifyTaobaoSourceChanged,flushTaobaoSourceNotifications}=await import('./dist/taobao-source-events.js');
      await redisClient.connect(); notifyTaobaoSourceChanged(); await flushTaobaoSourceNotifications(); await redisClient.quit();`
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], {
      cwd: new URL('../', import.meta.url), env: { ...process.env, DB_NAME: config.database.name }, timeout: 10000,
    })
    const deadline = Date.now() + 2000
    while (events < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(events, 2, 'a different process reaches the running service without an HTTP refresh')
  } finally {
    remove(); if (stop) await stop()
    if (redisClient.isOpen) await redisClient.quit()
    config.database.name = original
  }
})
