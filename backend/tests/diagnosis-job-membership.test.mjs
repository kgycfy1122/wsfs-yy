import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deflateRawSync } from 'node:zlib'
import { encodeJobProducts, decodeJobProducts } from '../dist/diagnosis-job-membership.js'

test('large product membership compresses losslessly with its order and case unchanged', () => {
  const ids = Array.from({length:5000},(_,i)=>String(1234500000000+i)).concat(['Case-ID','case-id'])
  const encoded = encodeJobProducts(ids)
  assert.ok(JSON.stringify(encoded).length < JSON.stringify(ids).length / 2)
  assert.deepEqual(decodeJobProducts(encoded), ids)
})
test('legacy, empty and small membership remain readable without mutating their records', () => {
  const original = { product_ids: ['1','2'], status:'pending' }
  assert.deepEqual(decodeJobProducts(original), ['1','2'])
  assert.deepEqual(original, {product_ids:['1','2'],status:'pending'})
  assert.deepEqual(decodeJobProducts(encodeJobProducts([])), [])
  assert.equal(decodeJobProducts({status:'completed'}),null)
})
test('invalid compressed membership fails instead of widening or dropping product scope', () => {
  assert.throws(()=>decodeJobProducts({product_ids_deflate:'invalid'}))
  assert.throws(()=>decodeJobProducts({product_ids_deflate:deflateRawSync(Buffer.from('{"ids":[]}')).toString('base64')}),/membership/)
})
