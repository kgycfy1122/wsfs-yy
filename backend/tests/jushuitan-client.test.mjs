import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { createJushuitanClient, parseJushuitanJson, redactJushuitanError } from '../dist/jushuitan-client.js'
import { nextInventoryRun } from '../dist/jushuitan-inventory-sync.js'
import { productPatch, stockPatch, integerString, sourceDate } from '../dist/jushuitan-inventory-fields.js'

const settings = { baseUrl: 'https://openapi.jushuitan.com', appKey: 'test-app-key', appSecret: 'test-app-secret',
  accessToken: 'test-access-token', refreshToken: 'test-refresh-token', intervalMs: 1200, timeoutMs: 1000 }

test('Jushuitan client signs only approved HTTPS endpoints and forbids redirects', async () => {
  for (const baseUrl of ['http://openapi.jushuitan.com', 'https://evil.example', 'https://user:pass@openapi.jushuitan.com', 'https://openapi.jushuitan.com:444']) {
    assert.throws(() => createJushuitanClient({ ...settings, baseUrl }), /origin/)
  }
  const calls = [], waits = []
  const client = createJushuitanClient(settings, { now: () => 10000, wait: async ms => { waits.push(ms) },
    fetch: async (url, options) => {
      calls.push({ url, options })
      return new Response(JSON.stringify({ code: 0, data: { inventorys: [] } }))
    } })
  await client.query('/open/inventory/query', { ts: '9007199254740993' })
  await client.query('/open/inventory/query', { ts: '9007199254740993' })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url.origin, 'https://openapi.jushuitan.com')
  assert.equal(calls[0].options.redirect, 'error')
  const params = Object.fromEntries(calls[0].options.body)
  const sign = params.sign; delete params.sign
  assert.equal(sign, createHash('md5').update(settings.appSecret + Object.keys(params).sort().map(key => key + params[key]).join('')).digest('hex'))
  assert.deepEqual(JSON.parse(params.biz), { ts: '9007199254740993' })
  assert.ok(waits.includes(1200))
  await assert.rejects(client.query('https://evil.example', {}), /Unsupported/)
})

test('rate limits retry and errors redact raw and escaped credentials', async () => {
  let calls = 0
  const waits = []
  const client = createJushuitanClient(settings, { wait: async ms => { waits.push(ms) },
    fetch: async () => new Response(JSON.stringify(++calls < 3 ? { code: 200 } : { code: 0, data: { datas: [] } })) })
  assert.deepEqual(await client.query('/open/sku/query', {}), { datas: [] })
  assert.equal(waits.filter(ms => ms === 30000).length, 2)
  const denied = createJushuitanClient(settings, { wait: async () => {},
    fetch: async () => new Response(JSON.stringify({ code: 120, msg: 'expired ' + settings.accessToken })) })
  await assert.rejects(denied.query('/open/sku/query', {}), error => !error.message.includes(settings.accessToken) && error.message.includes('[redacted]'))
  assert.equal(redactJushuitanError(new Error('x=a%2Bb a+b'), ['a+b']), 'x=[redacted] [redacted]')
  const bad = createJushuitanClient(settings, { fetch: async () => new Response('{"code":0,"data":{}}') })
  await assert.rejects(bad.query('/open/sku/query', {}), /数组/)
})

test('64 bit cursors stay exact and invalid source values never become zero', () => {
  assert.equal(parseJushuitanJson('{"ts":9223372036854775807}').ts, '9223372036854775807')
  assert.equal(integerString('9223372036854775807', 'ts', true), '9223372036854775807')
  assert.throws(() => integerString(9007199254740992, 'ts'), /安全/)
  assert.throws(() => stockPatch({ sku_id: '001', qty: '' }), /整数/)
  assert.throws(() => sourceDate('2026-02-30 08:00:00'), /时间/)
  assert.deepEqual(stockPatch({ sku_id: '001', qty: -3, max_qty: null, modified: '2026-11-30 08:00:00' }),
    { 商品编码: '001', 实际库存数: '-3', 安全库存上限: null, 库存更新时间: '2026-11-30 08:00:00' })
})

test('only confirmed mappings are written and omitted fields remain untouched', () => {
  const patch = productPatch({ sku_id: '00001', i_id: 'Style-A', name: '商品', pic: 'https://example.com/a.jpg',
    properties_value: '黑色；L;加长', color: null, stock_disabled: 0, modified: '2026-11-30 08:00:00' })
  assert.equal(patch.商品编码, '00001')
  assert.equal(patch.颜色, '黑色')
  assert.equal(patch.规格, 'L;加长')
  assert.equal(patch.库存同步, '启用同步')
  assert.equal(patch.修改时间, '2026-11-30 08:00:00')
  assert.ok(!Object.hasOwn(patch, '主仓位'))
  const stock = stockPatch({ sku_id: '00001', qty: 0, customize_qty_1: 99, defective_qty: 88 })
  assert.equal(stock.实际库存数, '0')
  for (const field of ['可用数', '昨天销量', '返修待质检', '广州叛逆家服饰有限公司退件报废仓']) assert.ok(!Object.hasOwn(stock, field))
  assert.ok(!Object.hasOwn(stock, '修改时间'), 'stock updates must not replace the product-source modification time')
})

test('08:30 is interpreted in Shanghai independently of the host timezone', () => {
  assert.equal(nextInventoryRun(new Date('2026-11-30T00:29:59Z')), '2026-11-30T00:30:00.000Z')
  assert.equal(nextInventoryRun(new Date('2026-11-30T00:30:00Z')), '2026-12-01T00:30:00.000Z')
  assert.equal(nextInventoryRun(new Date('2026-12-31T23:00:00Z')), '2027-01-01T00:30:00.000Z')
  assert.throws(() => nextInventoryRun(new Date(), '25:30'), /HH:mm/)
})
