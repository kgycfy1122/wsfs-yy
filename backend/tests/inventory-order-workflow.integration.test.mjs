import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { randomUUID, createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createPool } from 'mysql2/promise'
import express from 'express'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { createInventoryRouter } from '../dist/routes/inventory.js'
import { readInventorySpuSnapshot } from '../dist/inventory-spu-details.js'
import { inventoryOrderDay } from '../dist/inventory-order-lifecycle.js'
import { importJushuitanSales, parseJushuitanSalesFile, jushuitanSalesColumns } from '../dist/jushuitan-sales-import.js'

after(() => database.end())
test('order overrides, imports, SKU approval snapshots, purchases and export share real quantities in isolated MySQL', { skip:process.env.RUN_MYSQL_INVENTORY_TESTS!=='1' }, async t => {
  const schema='inventory_workflow_test_'+randomUUID().replaceAll('-','')
  const original={query:database.query,execute:database.execute,getConnection:database.getConnection}
  let pool, server, created=false
  try {
    await original.query.call(database,`CREATE DATABASE \`${schema}\` CHARACTER SET utf8mb4`);created=true
    pool=createPool({host:config.database.host,port:config.database.port,user:config.database.user,password:config.database.password,database:schema,charset:'utf8mb4'})
    for(const table of ['商品库存','SPU明细','参谋数据','推广数据','聚水潭销售']) await pool.query(`CREATE TABLE \`${table}\` LIKE \`${config.database.name.replaceAll('`','``')}\`.\`${table}\``)
    for(const name of ['080_create_inventory_order_entries.sql','081_allow_inventory_minimum_order_text.sql','082_inventory_order_workflow.sql']) for(const sql of (await readFile(new URL('../migrations/'+name,import.meta.url),'utf8')).split(';').map(s=>s.trim()).filter(Boolean)) await pool.query(sql)
    await pool.query('CREATE TABLE users(id BIGINT PRIMARY KEY,role VARCHAR(24),is_active TINYINT,session_version INT)')
    await pool.query("INSERT INTO users VALUES (1,'admin',1,0),(2,'operator',1,0)")
    await pool.query("INSERT INTO 商品库存 (商品编码,款式编码,实际库存数,颜色,规格,虚拟分类) VALUES ('001-S','001',-3,'红','S','外采款'),('001-M','001',-1,'红','M','外采款')")
    for(const sku of ['001-S','001-M']) await pool.query('INSERT INTO 聚水潭销售 (渠道,日期,商品编码,款式编码,销售数量,净销量,数据指纹) VALUES (?,?,?,?,?,?,?)',['淘宝','2026-12-04',sku,'001',14,14,createHash('sha256').update(sku).digest()])
    database.query=pool.query.bind(pool);database.execute=pool.execute.bind(pool);database.getConnection=pool.getConnection.bind(pool)
    const app=express();app.use(express.json());app.use((req,_res,next)=>{req.session={userId:req.get('x-test-user'),userVersion:0};next()});app.use('/inventory',createInventoryRouter());app.use((error,_req,res,_next)=>res.status(500).json({error:{message:error.message}}))
    server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve))
    const base=`http://127.0.0.1:${server.address().port}/inventory/`
    const request=(path,body,method='POST',user='1')=>fetch(base+path,{method:body===undefined?'GET':method,headers:{'x-test-user':user,origin:config.allowedOrigins[0],'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})})
    const snapshot=async()=>{const c=await pool.getConnection();try{return(await readInventorySpuSnapshot(c)).rows[0]}finally{c.release()}}
    const workflow=async()=>(await(await request('order-workflow')).json())
    const edit=async(row,value)=>request('order-entry',{styleCode:'001',field:'orderQuantity',value,previous:row.orderManualQuantity===null?null:Number(row.orderManualQuantity),token:row.orderEntryToken},'PATCH')
    const review=async(data,action,sku)=>request('order-review',{batchKey:data.batchKey,styleCode:'001',fingerprint:data.rows[0].fingerprint,action,...(sku?{sku}:{})})
    let frozen
    await t.test('automatic rounding and manual zero are distinct; optimistic tokens reject stale edits',async()=>{
      let row=await snapshot();assert.equal(row.replenishmentUnits,16);assert.equal(row.orderQuantity,20)
      assert.equal((await edit(row,-1)).status,400);assert.equal((await edit(row,0)).status,200)
      assert.equal((await snapshot()).orderQuantity,'0');assert.equal((await edit(row,25)).status,409)
      row=await snapshot();assert.equal((await edit(row,31)).status,200);assert.equal((await snapshot()).orderQuantity,'31')
      row=await snapshot();assert.equal((await edit(row,null)).status,200);assert.equal((await snapshot()).orderQuantity,20)
      row=await snapshot()
      assert.equal((await request('order-entry',{styleCode:'001',field:'minimumOrder',value:'每色50件起订',previous:null},'PATCH')).status,200)
      assert.equal((await snapshot()).orderQuantity,50,'text minimum edits immediately change automatic rounding')
      assert.equal((await request('order-entry',{styleCode:'001',field:'minimumOrder',value:null,previous:'每色50件起订'},'PATCH')).status,200)
      assert.equal((await edit(await snapshot(),31)).status,200)
    })
    await t.test('SKU allocation sums to the order; parent edits affect only unapproved SKU quantities',async()=>{
      let data=await workflow();assert.equal(data.rows[0].skus.reduce((sum,item)=>sum+item.quantity,0),31)
      assert.equal((await review(data,'approve-sku')).status,409)
      assert.equal((await review(data,'approve-spu')).status,200)
      data=await workflow();const first=data.rows[0].skus[0];frozen={sku:first.sku,quantity:first.quantity}
      assert.equal((await review(data,'approve-sku',first.sku)).status,200)
      assert.equal((await edit(await snapshot(),40)).status,200)
      data=await workflow();assert.equal(data.rows[0].status,'pending');assert.equal(data.rows[0].skus.find(item=>item.sku===frozen.sku).finalQuantity,frozen.quantity)
      assert.equal(data.rows[0].skus.reduce((sum,item)=>sum+item.quantity,0),40)
      assert.equal((await review(data,'approve-spu')).status,200);data=await workflow()
      assert.equal((await review(data,'approve-sku')).status,200)
      const purchases=await(await request('purchases')).json();assert.equal(purchases.rows.reduce((sum,row)=>sum+Number(row.quantity),0),40)
      assert.equal(Number(purchases.rows.find(row=>row.sku===frozen.sku).quantity),frozen.quantity)
      const csv=await request('purchases/export?format=csv');assert.equal(csv.status,200);assert.match(await csv.text(),new RegExp(frozen.sku))
      const xlsx=await request('purchases/export?format=xlsx');assert.equal(xlsx.status,200);assert.equal(Buffer.from(await xlsx.arrayBuffer()).subarray(0,2).toString(),'PK')
    })
    await t.test('previous-day overrides expire, imports expire same-day values, duplicates and rollbacks do not',async()=>{
      let row=await snapshot();await pool.query('UPDATE 库存下单填写 SET 手工日期=DATE_SUB(?,INTERVAL 1 DAY)',[inventoryOrderDay()])
      assert.equal((await snapshot()).orderManualQuantity,null);assert.equal((await snapshot()).orderQuantity,20)
      assert.equal((await edit(await snapshot(),55)).status,200);row=await snapshot()
      const importBody=quantity=>Buffer.from(jushuitanSalesColumns.join(',')+'\n'+jushuitanSalesColumns.map(key=>({渠道:'抖音',日期:'2026-12-04',商品编码:'001-S',款式编码:'001',销售数量:quantity,净销量:quantity})[key]??'').join(','))
      const parsed=parseJushuitanSalesFile(importBody(1),'sale.csv')
      await importJushuitanSales(parsed,undefined,undefined,pool)
      assert.equal((await snapshot()).orderManualQuantity,null);assert.equal((await edit(row,60)).status,409)
      assert.equal((await(await request('purchases')).json()).rows.reduce((sum,row)=>sum+Number(row.quantity),0),40)
      assert.equal((await edit(await snapshot(),77)).status,200)
      await importJushuitanSales(parsed,undefined,undefined,pool);assert.equal((await snapshot()).orderQuantity,'77')
      const changed=parseJushuitanSalesFile(importBody(2),'sale.csv')
      await assert.rejects(importJushuitanSales(changed,()=>{throw new Error('cancel test')},undefined,pool),/cancel test/)
      assert.equal((await snapshot()).orderQuantity,'77')
    })
    await t.test('review and purchase writes enforce authentication, admin and request origin',async()=>{
      const data=await workflow(),body={batchKey:data.batchKey,styleCode:'001',fingerprint:data.rows[0].fingerprint,action:'approve-spu'}
      assert.equal((await request('order-review',body,'POST','')).status,401)
      assert.equal((await request('order-review',body,'POST','2')).status,403)
      assert.equal((await fetch(base+'order-review',{method:'POST',headers:{'x-test-user':'1',origin:'https://bad.invalid','content-type':'application/json'},body:JSON.stringify(body)})).status,403)
    })
    await t.test('unknown SKU stock stays unknown and cannot produce an invented final approval',async()=>{
      await pool.query("INSERT INTO 商品库存 (商品编码,款式编码) VALUES ('001-UNKNOWN','001')")
      let data=await workflow();const unknown=data.rows[0].skus.find(item=>item.sku==='001-UNKNOWN')
      assert.equal(unknown.gap,null);assert.equal(unknown.quantity,null)
      assert.equal((await review(data,'approve-spu')).status,200);data=await workflow()
      const before=(await(await request('purchases')).json()).rows.length
      assert.equal((await review(data,'approve-sku')).status,409)
      assert.equal((await(await request('purchases')).json()).rows.length,before,'a failed whole-style approval rolls back every SKU in that request')
    })
  } finally {
    if(server)await new Promise(resolve=>server.close(resolve));Object.assign(database,original)
    if(pool)await pool.end();if(created)await original.query.call(database,`DROP DATABASE \`${schema}\``)
  }
})
