import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allocateInventoryOrder, calculateInventoryOrder, parseInventoryMinimum } from '../dist/inventory-order-rules.js'
import { inventoryOrderDay } from '../dist/inventory-order-lifecycle.js'

test('minimum-order text identifies a single positive integer without guessing a range or multiple specifications', () => {
  for (const [text, expected] of [['每色20件起订',20],['起订量：１００件',100],['1,000件',1000],['0020',20],['20件/色',20],['每色二十件起订',20],['起订一百二十件',120],['2万件',20000],['2.5万件',25000]]) assert.equal(parseInventoryMinimum(text), expected)
  for (const text of [null,'','待确认','0','-20件','20.5件','20-30件','每色20件 共3色','1000000000']) assert.equal(parseInventoryMinimum(text), null)
})
test('automatic quantities respect minimums, source thresholds and the negative-size-stock exception', () => {
  for (const [need, minimum, source, negative, expected] of [
    [0,20,'外采款',false,0],[1,20,'自研款',false,20],[21,'每色20件起订','外采款',false,40],
    [1,null,null,false,20],[20,null,'外采_市场款',false,20],[21,null,'外采款',false,30],
    [0,null,'跟卖款',false,0],[29,null,'自研款',false,0],[30,null,'调库存_跟卖款',false,100],
    [100,null,'自研款',false,100],[101,null,'自研款',false,150],[151,null,'自研款_外采转',false,200],
    [0,null,null,true,20],[0,null,'自研款',true,100],[0,'40件起订','自研款',true,40],
    [29,null,'跟卖款',true,100],[null,null,null,true,null],
  ]) assert.equal(calculateInventoryOrder(need, minimum, source, negative), expected, JSON.stringify([need,minimum,source,negative]))
})
test('largest remainder preserves the total and final approvals when the parent quantity changes', () => {
  const items = [{sku:'S',gap:3},{sku:'M',gap:2},{sku:'L',gap:1}]
  assert.deepEqual(allocateInventoryOrder(20,items).quantities,[10,7,3])
  assert.deepEqual(allocateInventoryOrder(25,[{...items[0],finalQuantity:10},items[1],items[2]]).quantities,[10,10,5])
  assert.deepEqual(allocateInventoryOrder(0,[{...items[0],finalQuantity:10},items[1],items[2]]),{quantities:[10,0,0],unallocated:0,difference:-10})
  assert.equal(allocateInventoryOrder(20,[{sku:'S',gap:0}]).unallocated,20)
  for(let total=0;total<200;total++) assert.equal(allocateInventoryOrder(total,items).quantities.reduce((sum,value)=>sum+value,0),total)
})
test('daily overrides use the Shanghai date at the midnight boundary', () => {
  assert.equal(inventoryOrderDay(new Date('2026-12-04T15:59:59Z')),'2026-12-04')
  assert.equal(inventoryOrderDay(new Date('2026-12-04T16:00:00Z')),'2026-12-05')
})
