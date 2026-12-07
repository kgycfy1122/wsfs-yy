import { readTestMigration } from './current-schema-helpers.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createPool } from 'mysql2/promise'
import express from 'express'
import { database } from '../dist/db.js'
import { config } from '../dist/config.js'
import router from '../dist/routes/taobao-rules.js'
import { defaultPromotionRules } from '../dist/promotion-rule-config.js'
import { readPromotionSettings } from '../dist/promotion-rule-store.js'
import { appendDiagnosisJob, readDiagnosisJobs } from '../dist/taobao-diagnosis-journal.js'
import { runPendingDiagnoses } from '../dist/taobao-diagnosis-store.js'
import { taobaoCache } from '../dist/taobao-cache.js'
import { migrateSummaryDiagnosis, currentDiagnosis } from './summary-diagnosis-helpers.mjs'

test('saved settings persist, enqueue versioned recalculation and change existing and future diagnoses in isolated MySQL', { skip: process.env.RUN_MYSQL_RULE_TESTS !== '1' }, async () => {
  const schema='operations_rule_test_'+randomUUID().replaceAll('-','')
  const original={query:database.query,execute:database.execute,getConnection:database.getConnection,name:config.database.name}
  let pool, server, created=false
  try {
    await original.query.call(database,'CREATE DATABASE `'+schema+'` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci');created=true
    pool=createPool({host:config.database.host,port:config.database.port,user:config.database.user,password:config.database.password,database:schema,charset:'utf8mb4',connectionLimit:4})
    const migrate=async file=>pool.query(await readTestMigration(new URL('../migrations/'+file,import.meta.url),'utf8'))
    for(const file of ['013_create_product_main_images.sql','014_create_promotion_table.sql','015_add_product_main_images_updated_at.sql','016_add_promotion_updated_at.sql','017_create_operations_main_table.sql','018_promotion_full_row_identity.sql','040_create_taobao_diagnosis_jobs.sql','041_create_taobao_diagnosis_results.sql','063_create_promotion_rule_settings.sql'])await migrate(file)
    await pool.query('CREATE TABLE users(id BIGINT PRIMARY KEY, role VARCHAR(24),is_active TINYINT,session_version INT)')
    await pool.query("INSERT INTO users VALUES(1,'admin',1,0),(2,'operator',1,0)")
    await pool.query('CREATE TABLE `诊断数据` (`商品ID` VARCHAR(128) NOT NULL PRIMARY KEY)')
    for(const file of ['042_add_summary_promotion_fields.sql','044_add_summary_cooperation_level.sql'])await migrate(file)
    await migrateSummaryDiagnosis(pool)
    await pool.query("INSERT INTO `诊断数据` (`商品ID`,`人群计划`,`人群钱袋`) VALUES ('1','常规动销A','钱袋4:常规动销')")
    await pool.query("INSERT INTO `商品信息` (`商品ID`,`上新日期`,`淘宝类目`,`季节`) VALUES('1','2025-12-01','毛衣','冬季')")
    await pool.query("INSERT INTO `参谋数据` (`商品ID`,`统计日期`,`商品名称`,`货号`,`支付金额`,`商品访客数`) VALUES('1','2026-11-27','测试商品','TEST',2000,100)")
    await pool.query("INSERT INTO `推广数据` (`商品ID`,`日期`,`场景名字`,`计划名字`,`花费`,`直接成交金额`) VALUES('1','2026-11-27','人群推广','常规动销A',100,800)")
    database.query=pool.query.bind(pool);database.execute=pool.execute.bind(pool);database.getConnection=pool.getConnection.bind(pool);config.database.name=schema
    const connection=await pool.getConnection();await appendDiagnosisJob(connection);connection.release();await runPendingDiagnoses()
    assert.equal((await currentDiagnosis(pool,'1')).decision.action,'💚增加预算')
    const sourceBefore=(await pool.query('SELECT * FROM `推广数据`'))[0]
    const app=express();app.use(express.json({limit:'64kb'}));app.use((req,_res,next)=>{req.session={userId:req.get('x-test-user')||undefined,userVersion:0};next()});app.use('/rules',router)
    app.use((error,_req,res,_next)=>res.status(500).json({error:{message:error.message}}))
    server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base=`http://127.0.0.1:${server.address().port}/rules`
    const get=(path='',user='1')=>fetch(base+path,{headers:{'x-test-user':user}})
    const put=(body,user='1',origin=config.allowedOrigins[0])=>fetch(base,{method:'PUT',headers:{'content-type':'application/json','x-test-user':user,origin},body:JSON.stringify(body)})
    assert.equal((await get('','')).status,401)
    assert.equal((await get('','2')).status,200)
    const initial=await (await get()).json();const rules=structuredClone(initial.rules);rules.values.crowdRegularRoi2=9;rules.values.interval4=2
    assert.equal((await put({version:initial.version,rules},'2')).status,403)
    assert.equal((await put({version:initial.version,rules},'1','https://untrusted.example')).status,403)
    const invalid=structuredClone(rules);invalid.values.cartLow=100
    assert.equal((await put({version:initial.version,rules:invalid})).status,400)
    const saved=await put({version:initial.version,rules});assert.equal(saved.status,200);const result=await saved.json();assert.equal(result.recalculating,true)
    assert.equal((await readPromotionSettings()).rules.values.crowdRegularRoi2,9)
    assert.equal((await put({version:initial.version,rules})).status,409)
    assert.equal((await (await get('/status')).json()).pending,true)
    const jobs=await readDiagnosisJobs(pool)
    assert.equal(jobs.at(-1).mode,'regenerate');assert.equal(jobs.at(-1).rule_version,result.version)
    await runPendingDiagnoses()
    const state=await currentDiagnosis(pool,'1');assert.equal(state.decision.action,'💛维持预算');assert.equal(state.nextDueOn,'2026-11-29');assert.equal(state.actualBag,4)
    assert.equal((await (await get('/status')).json()).status,'completed')
    assert.equal((await taobaoCache.get()).products.find(p=>p.id==='1').crowdAdjustment,'💛维持预算','completion never precedes the refreshed dashboard cache')
    assert.deepEqual((await pool.query('SELECT * FROM `推广数据`'))[0],sourceBefore)
    const c=await pool.getConnection();await appendDiagnosisJob(c);c.release();await runPendingDiagnoses();assert.equal((await currentDiagnosis(pool,'1')).decision.action,'💛维持预算')
    assert.deepEqual(defaultPromotionRules.values.crowdRegularRoi2,7)
  } finally {
    await new Promise(r=>server?server.close(r):r());database.query=original.query;database.execute=original.execute;database.getConnection=original.getConnection;config.database.name=original.name
    await pool?.end();if(created)await original.query.call(database,'DROP DATABASE `'+schema+'`');await database.end()
  }
})
