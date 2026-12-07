import { readTestMigration } from './current-schema-helpers.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createPool } from 'mysql2/promise'
import express from 'express'
import { database } from '../dist/db.js'
import { config } from '../dist/config.js'
import rulesRouter from '../dist/routes/taobao-rules.js'
import taobaoRouter from '../dist/routes/taobao.js'
import { taobaoCache } from '../dist/taobao-cache.js'
import { migrateSummaryDiagnosis } from './summary-diagnosis-helpers.mjs'

test('operations grade settings persist independently and immediately refresh list/detail results in isolated MySQL', {skip:process.env.RUN_MYSQL_RULE_TESTS!=='1'}, async () => {
  const schema='operations_grade_test_'+randomUUID().replaceAll('-','')
  const original={query:database.query,execute:database.execute,getConnection:database.getConnection,name:config.database.name,refresh:taobaoCache.refresh}
  let pool,server,created=false
  try {
    await original.query.call(database,'CREATE DATABASE `'+schema+'` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci');created=true
    pool=createPool({host:config.database.host,port:config.database.port,user:config.database.user,password:config.database.password,database:schema,charset:'utf8mb4',connectionLimit:4})
    const migrate=async file=>pool.query(await readTestMigration(new URL('../migrations/'+file,import.meta.url),'utf8'))
    for (const file of ['013_create_product_main_images.sql','014_create_promotion_table.sql','015_add_product_main_images_updated_at.sql','016_add_promotion_updated_at.sql','017_create_operations_main_table.sql','018_promotion_full_row_identity.sql','040_create_taobao_diagnosis_jobs.sql','041_create_taobao_diagnosis_results.sql','063_create_promotion_rule_settings.sql','064_create_operations_rule_settings.sql']) await migrate(file)
    await pool.query('CREATE TABLE users(id BIGINT PRIMARY KEY,role VARCHAR(24),is_active TINYINT,session_version INT)')
    await pool.query("INSERT INTO users VALUES(1,'admin',1,0),(2,'operator',1,0)")
    await pool.query('CREATE TABLE `诊断数据` (`商品ID` VARCHAR(128) NOT NULL PRIMARY KEY)')
    for (const file of ['042_add_summary_promotion_fields.sql','044_add_summary_cooperation_level.sql']) await migrate(file)
    await migrateSummaryDiagnosis(pool)
    for (const [id,quantity] of [['1',30],['2',30],['3',3000]]) {
      await pool.query('INSERT INTO `诊断数据` (`商品ID`) VALUES (?)',[id])
      await pool.query("INSERT INTO `商品信息` (`商品ID`,`淘宝类目`) VALUES(?,'毛衣')",[id])
      await pool.query("INSERT INTO `参谋数据` (`商品ID`,`统计日期`,`商品名称`,`支付金额`,`支付件数`,`商品访客数`,`商品加购件数`) VALUES(?,'2026-12-02','测试商品',2000,?,100,10)",[id,quantity])
    }
    const sourceBefore=(await pool.query('SELECT * FROM `参谋数据` ORDER BY `商品ID`'))[0]
    database.query=pool.query.bind(pool);database.execute=pool.execute.bind(pool);database.getConnection=pool.getConnection.bind(pool);config.database.name=schema
    const app=express();app.use(express.json());app.use((req,_res,next)=>{req.session={userId:req.get('x-test-user')||undefined,userVersion:0};next()})
    app.use('/rules',rulesRouter);app.use('/taobao',taobaoRouter);app.use((error,_req,res,_next)=>res.status(500).json({error:{message:error.message}}))
    server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base=`http://127.0.0.1:${server.address().port}`
    const get=(path,user='1')=>fetch(base+path,{headers:{'x-test-user':user}})
    const put=(body,user='1',origin=config.allowedOrigins[0])=>fetch(base+'/rules/operations',{method:'PUT',headers:{'x-test-user':user,'content-type':'application/json',origin},body:JSON.stringify(body)})
    assert.equal((await get('/rules/operations','')).status,401)
    const initial=await(await get('/rules/operations','2')).json();assert.equal(initial.version,0);assert.deepEqual(initial.rules,{productLevel:{low:5,middle:10,high:20}})
    await taobaoCache.refresh();assert.equal((await taobaoCache.get()).products.find(p=>p.id==='3').level,'A优质款')
    const rules={productLevel:{low:0.5,middle:2,high:100}}
    assert.equal((await put({version:0,rules},'2')).status,403)
    assert.equal((await put({version:0,rules},'1','https://untrusted.example')).status,403)
    assert.equal((await put({version:0,rules:{productLevel:{low:10,middle:5,high:20}}})).status,400)
    assert.equal((await put({version:0,rules,other:true})).status,400)
    const response=await put({version:0,rules});assert.equal(response.status,200);const saved=await response.json();assert.equal(saved.refreshed,true);assert.equal(saved.version,1)
    assert.deepEqual((await(await get('/rules/operations')).json()).rules,rules)
    assert.equal((await put({version:0,rules})).status,409)
    const gallery=await(await get('/taobao/dashboard?view=gallery')).json()
    assert.equal(gallery.products.find(p=>p.id==='1').level,'C慢销款');assert.equal(gallery.products.find(p=>p.id==='3').level,'B潜力款')
    const detail=await(await get('/taobao/products/3')).json();assert.equal(detail.product.level,'B潜力款');assert.equal(detail.product.salesCoefficient,60.4)
    const lowOne={productLevel:{low:1,middle:2,high:100}}
    assert.equal((await put({version:1,rules:lowOne})).status,200)
    assert.equal((await(await get('/taobao/products/1')).json()).product.level,null,'equality at the configured low boundary remains blank')
    const concurrent=await Promise.all([put({version:2,rules}),put({version:2,rules})]);assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,409])
    assert.equal((await(await get('/rules/operations')).json()).version,3)
    taobaoCache.refresh=async()=>{throw new Error('simulated cache failure')}
    const partial=await(await put({version:3,rules:lowOne})).json();assert.equal(partial.version,4);assert.equal(partial.refreshed,false)
    taobaoCache.refresh=original.refresh;await taobaoCache.refresh()
    assert.equal((await(await get('/taobao/products/1')).json()).product.level,null)
    assert.equal((await pool.query('SELECT COUNT(*) AS n FROM 运营规则设置'))[0][0].n,4)
    assert.equal((await pool.query('SELECT COUNT(*) AS n FROM 推广规则设置'))[0][0].n,0,'operations rules never overwrite promotion settings')
    assert.deepEqual((await pool.query('SELECT * FROM `参谋数据` ORDER BY `商品ID`'))[0],sourceBefore)
  } finally {
    await new Promise(r=>server?server.close(r):r());taobaoCache.refresh=original.refresh;database.query=original.query;database.execute=original.execute;database.getConnection=original.getConnection;config.database.name=original.name
    await pool?.end();if(created)await original.query.call(database,'DROP DATABASE `'+schema+'`');await database.end()
  }
})
