import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import express from 'express'
import { createTaobaoResponder } from '../dist/taobao-response.js'

test('dashboard representations preserve full details, project gallery fields, and update by generation', async () => {
  let serializations = 0
  let dashboard = { products: [{ id: '1', name: '商品', sales: { d7: { revenue: 0 } },
    promotions: { d7: { crowd: { spend: null } } }, promotionPlans: [{ name: '原始主推', channel: 'crowd', metrics: { yesterday: { spend: 10 } } }],
    crowdDiagnosis: '保留诊断', crowdDiagnosisDate: '2026-12-01', designer: '于琪', cooperationLevel: '主推',
    crowdBagAdjustment: '钱袋3:新品主推', keywordBagAdjustment: null,
    businessConsult: { visitors: 100 }, diagnosis: { internal: true }, taobaoUrl: 'https://example.com' }],
    totalCount: 1, statisticsDate: '2026-12-01', toJSON() { serializations++; const { toJSON, ...data } = this; return data } }
  const send = createTaobaoResponder()
  const app = express()
  app.get('/', (req, res, next) => { send(req, res, dashboard).catch(next) })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}/`
  try {
    const identity = await fetch(base, { headers: { 'Accept-Encoding': 'identity' } })
    assert.equal(identity.headers.get('content-encoding'), null)
    assert.equal(identity.headers.get('cache-control'), 'no-store')
    assert.match(identity.headers.get('vary'), /Accept-Encoding/)
    assert.deepEqual((await identity.json()).products[0].businessConsult, { visitors: 100 })
    const compressed = await Promise.all(Array.from({ length: 5 }, () => fetch(base, { headers: { 'Accept-Encoding': 'gzip' } })))
    for (const response of compressed) { assert.equal(response.headers.get('content-encoding'), 'gzip'); assert.equal((await response.json()).products[0].sales.d7.revenue, 0) }
    assert.equal(serializations, 1, 'same generation serializes once across concurrent requests')
    const gallery = await fetch(base + '?view=gallery', { headers: { 'Accept-Encoding': 'gzip' } })
    const data = await gallery.json()
    assert.equal(data.totalCount, 1)
    assert.equal(data.products[0].crowdDiagnosis, '保留诊断')
    assert.equal(data.products[0].designer, '于琪', 'gallery owner survives response projection')
    assert.equal(data.products[0].cooperationLevel, '主推', 'gallery cooperation survives response projection')
    assert.equal(data.products[0].crowdDiagnosisDate, '2026-12-01')
    assert.equal(data.products[0].crowdBagAdjustment, '钱袋3:新品主推')
    assert.equal(data.products[0].keywordBagAdjustment, null)
    assert.equal(data.products[0].promotions.d7.crowd.spend, null)
    assert.equal(data.products[0].promotionPlans[0].metrics.yesterday.spend, 10)
    assert.equal('businessConsult' in data.products[0], false)
    assert.equal('diagnosis' in data.products[0], false)
    assert.equal('taobaoUrl' in data.products[0], false)
    const forbidden = await fetch(base, { headers: { 'Accept-Encoding': 'identity;q=0, gzip;q=0, *;q=0' } })
    assert.equal(forbidden.status, 406)
    dashboard = { ...dashboard, products: [{ ...dashboard.products[0], name: '更新商品' }] }
    assert.equal((await (await fetch(base + '?view=gallery')).json()).products[0].name, '更新商品')
  } finally { await new Promise(resolve => server.close(resolve)) }
})
