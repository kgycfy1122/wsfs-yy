import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultOperationsRules, productLevel, validateOperationsRules } from '../dist/operations-rule-config.js'
import { buildTaobaoProducts, gradeProducts } from '../dist/taobao-data.js'

for (const [value, expected] of [[0,'D滞销款'],[4.9999,'D滞销款'],[5,null],[5.0001,'C慢销款'],[10,'C慢销款'],[10.0001,'B潜力款'],[20,'B潜力款'],[20.0001,'A优质款'],[null,null],[NaN,null],[Infinity,null]]) {
  test(`supplied grade formula at ${value} returns ${expected}`, () => assert.equal(productLevel(value), expected))
}

test('configured boundaries drive both grading and product construction without changing coefficients', () => {
  const rules = validateOperationsRules({ productLevel: { low: 0.5, middle: 2, high: 100 } })
  const product = quantity => ({ category:'毛衣', level:null, salesCoefficient:null, sales:{d30:{revenue:100,quantity,uv:1,cartRate:0.1}} })
  const products = [product(30),product(30),product(3000)]
  gradeProducts(products, rules)
  assert.equal(products[0].salesCoefficient,1);assert.equal(products[0].level,'C慢销款')
  assert.equal(products[2].salesCoefficient,60.4);assert.equal(products[2].level,'B潜力款')
  const rows = [{id:'1',category:'毛衣',d30_revenue:100,d30_quantity:30,d30_visitors:100,d30_addToCart:10}]
  assert.equal(buildTaobaoProducts(rows,[],'2026-12-02',rules)[0].level,'C慢销款')
  assert.equal(buildTaobaoProducts(rows,[],'2026-12-02')[0].level,'D滞销款')
  assert.deepEqual(defaultOperationsRules.productLevel,{low:5,middle:10,high:20})
})

test('missing category and missing sales remain blank with custom thresholds', () => {
  const rows = [{id:'1',d30_revenue:100,d30_quantity:30},{id:'2',category:'毛衣'}]
  for (const product of buildTaobaoProducts(rows,[],'2026-12-02',{productLevel:{low:0.5,middle:2,high:100}})) {
    assert.equal(product.level,null);assert.equal(product.salesCoefficient,null)
  }
})

for (const value of [null,[],{}, {productLevel:{low:5,middle:10,high:20,extra:1}},
  {productLevel:{low:'5',middle:10,high:20}}, {productLevel:{low:-1,middle:10,high:20}},
  {productLevel:{low:10,middle:10,high:20}}, {productLevel:{low:5,middle:21,high:20}},
  {productLevel:{low:5,middle:10,high:Infinity}}, {productLevel:{low:5,middle:10,high:1000001}},
  {productLevel:{low:5,middle:10,high:20},other:true}]) {
  test(`invalid grading configuration is rejected: ${JSON.stringify(value)}`, () => assert.throws(()=>validateOperationsRules(value),error=>error.status===400))
}
