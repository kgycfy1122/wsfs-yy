import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPool } from 'mysql2/promise'
import express from 'express'
import { database } from '../dist/db.js'
import { config } from '../dist/config.js'
import { applySpuDetailsSchema } from '../dist/spu-details-schema.js'
import { appendInventoryProductStyles } from '../dist/inventory-product-styles.js'
import { readInventoryDetails, parseInventoryDetailQuery } from '../dist/inventory-details.js'
import { loadTaobaoRows, buildTaobaoProducts } from '../dist/taobao-data.js'
import { enqueueOperationsDiagnosis, runPendingDiagnoses, readDiagnosisStates } from '../dist/taobao-diagnosis-store.js'
import { readTestMigration } from './current-schema-helpers.mjs'

after(() => database.end())
test('SPU migration preserves styles, uploads by style, supports inventory filters and stays isolated from Taobao and diagnosis', {skip:process.env.RUN_MYSQL_INVENTORY_TESTS!=='1'},async t=>{
  const schema='spu_scope_test_'+randomUUID().replaceAll('-','')
  const original={query:database.query,execute:database.execute,getConnection:database.getConnection,name:config.database.name,directory:config.uploadDirectory}
  let pool,server,root,created=false
  try{
    await original.query.call(database,`CREATE DATABASE \`${schema}\` CHARACTER SET utf8mb4`);created=true
    pool=createPool({host:config.database.host,port:config.database.port,user:config.database.user,password:config.database.password,database:schema,charset:'utf8mb4'})
    for(const name of ['013_create_product_main_images.sql','015_add_product_main_images_updated_at.sql','073_add_product_style_number.sql','074_allow_style_only_product_information.sql']) await pool.query(await readTestMigration(new URL('../migrations/'+name,import.meta.url)))
    for(const table of ['商品库存','参谋数据','推广数据','聚水潭销售','库存下单填写','库存下单批次','诊断数据','运营规则设置','推广规则设置']) await pool.query(`CREATE TABLE \`${table}\` LIKE \`${original.name.replaceAll('`','``')}\`.\`${table}\``)
    await pool.query('INSERT INTO 库存下单批次 (id,revision) VALUES (1,0)')
    await pool.query('CREATE TABLE users(id BIGINT PRIMARY KEY,role VARCHAR(24),is_active TINYINT,session_version INT)')
    await pool.query("INSERT INTO users VALUES (1,'admin',1,0),(2,'operator',1,0)")
    await pool.query("INSERT INTO 商品信息 (商品ID,款号,产品类目,季节,上新日期,淘宝类目,一口价,主图) VALUES ('9','001A','T恤','夏季','2026-12-01','女装',99,'unused.jpg'),('10','001a','衬衫','春季','2026-12-02',NULL,NULL,NULL)")
    const migration=await readFile(new URL('../migrations/084_scope_spu_details.sql',import.meta.url),'utf8')
    await t.test('migration refuses ambiguous keys before DDL and preserves every retained field on success',async()=>{
      await pool.query("INSERT INTO 商品信息 (商品ID) VALUES ('bad')")
      await assert.rejects(applySpuDetailsSchema(pool,migration),/空款号|重复款号/)
      assert.equal((await pool.query('SELECT COUNT(*) n FROM 商品信息'))[0][0].n,3)
      await pool.query("DELETE FROM 商品信息 WHERE 商品ID='bad'")
      const [before]=await pool.query('SELECT 款号,产品类目,季节,CAST(上新日期 AS CHAR) 日期,更新时间 FROM 商品信息 ORDER BY BINARY 款号')
      await applySpuDetailsSchema(pool,migration)
      const [after]=await pool.query('SELECT 款号,产品类目,季节,CAST(上新日期 AS CHAR) 日期,更新时间 FROM SPU明细 ORDER BY BINARY 款号')
      assert.deepEqual(after,before)
      const [columns]=await pool.query('SHOW COLUMNS FROM SPU明细')
      assert.deepEqual(columns.map(row=>row.Field).sort(),['款号','产品类目','季节','上新日期','更新时间'].sort())
      assert.equal(columns.find(row=>row.Field==='款号').Key,'PRI')
      await applySpuDetailsSchema(pool,migration)
      assert.deepEqual((await pool.query('SELECT 款号,产品类目,季节,CAST(上新日期 AS CHAR) 日期,更新时间 FROM SPU明细 ORDER BY BINARY 款号'))[0],before)
    })
    database.query=pool.query.bind(pool);database.execute=pool.execute.bind(pool);database.getConnection=pool.getConnection.bind(pool);config.database.name=schema
    root=await mkdtemp(join(tmpdir(),'spu-upload-test-'));config.uploadDirectory=root
    const {default:uploadsRouter}=await import('../dist/routes/uploads.js')
    const app=express();app.use((req,_res,next)=>{req.session={userId:req.get('x-test-user'),userVersion:0};next()});app.use('/uploads',uploadsRouter);app.use((error,_req,res,_next)=>res.status(500).json({error:{message:error.message}}))
    server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve))
    const upload=(body,user='1')=>fetch(`http://127.0.0.1:${server.address().port}/uploads/product-images`,{method:'POST',headers:{'x-test-user':user,origin:config.allowedOrigins[0],'content-type':'application/octet-stream','x-file-name':encodeURIComponent('SPU明细.csv')},body:Buffer.from(body)})
    await t.test('SPU upload updates the same style, keeps case separate and no longer accepts ID/image-only data',async()=>{
      const body='款号,产品类目,季节,上新日期\n001A,连衣裙,春季,2026-12-07'
      assert.equal((await upload(body,'2')).status,403)
      const first=await upload(body);assert.equal(first.status,201);assert.equal((await first.json()).imported.updatedRows,1)
      assert.equal((await(await upload(body)).json()).imported.duplicateRows,1)
      assert.equal((await upload('宝贝ID,主图位置1\n9,old.jpg')).status,400)
      const [rows]=await pool.query('SELECT 款号,产品类目 FROM SPU明细 ORDER BY BINARY 款号')
      assert.deepEqual(rows.map(row=>[row.款号,row.产品类目]),[['001A','连衣裙'],['001a','衬衫']])
    })
    await pool.query("INSERT INTO 商品库存 (商品编码,款式编码,实际库存数) VALUES ('001A-S','001A',10),('001a-S','001a',2),('NEW-S','NEW',1),('NEW-M',' NEW ',2)")
    await t.test('inventory appends only missing style keys and uses SPU category, season and date for filters',async()=>{
      const c=await pool.getConnection()
      try{
        await c.beginTransaction();assert.equal(await appendInventoryProductStyles(c),1);await c.commit()
        assert.equal(await appendInventoryProductStyles(c),0)
        const [rows]=await c.query("SELECT 产品类目,季节,上新日期 FROM SPU明细 WHERE 款号='NEW'");assert.deepEqual({...rows[0]},{产品类目:null,季节:null,上新日期:null})
        const details=await readInventoryDetails(parseInventoryDetailQuery({mode:'spu',category:'连衣裙',season:'春季',arrivalFrom:'2026-12-07',arrivalTo:'2026-12-07'}),c)
        assert.equal(details.total,1);assert.equal(details.rows[0].styleCode,'001A');assert.equal(details.rows[0].arrivalDate,'2026-12-07')
      }finally{c.release()}
    })
    await pool.query("INSERT INTO 参谋数据 (商品ID,统计日期,货号,商品名称,支付金额,支付件数,商品访客数) VALUES ('9','2026-12-07','001A','测试商品',100,2,10)")
    await pool.query("INSERT INTO 推广数据 (商品ID,日期,场景名字,计划名字,花费,直接成交金额) VALUES ('9','2026-12-07','人群推广','人群测款',10,20)")
    await pool.query("INSERT INTO 诊断数据 (商品ID) VALUES ('9')")
    await t.test('Taobao reads sales and promotion without using or substituting SPU metadata',async()=>{
      const c=await pool.getConnection()
      try{
        const data=await loadTaobaoRows(c), product=buildTaobaoProducts(data.rows,data.promotions,data.asOf)[0]
        assert.equal(product.sales.d7.revenue,100);assert.equal(product.sales.d7.promotionCost,10)
        assert.equal(product.arrivalDate,null);assert.equal(product.category,null);assert.equal(product.imageUrl,null)
        assert.equal(product.sales.new7.revenue,null);assert.equal(product.sales.new30.revenue,null)
        await c.query("UPDATE SPU明细 SET 上新日期='2026-12-01',产品类目='毛衣',季节='冬季' WHERE 款号='001A'")
        assert.deepEqual(await loadTaobaoRows(c),data)
        await enqueueOperationsDiagnosis(c)
      }finally{c.release()}
      await runPendingDiagnoses()
      const finalConnection=await pool.getConnection();try{const states=await readDiagnosisStates(finalConnection);assert.ok(states.size>0);assert.match(JSON.stringify([...states.values()]),/上新日期|缺少|未匹配/)}finally{finalConnection.release()}
    })
  }finally{
    if(server)await new Promise(resolve=>server.close(resolve));Object.assign(database,{query:original.query,execute:original.execute,getConnection:original.getConnection});config.database.name=original.name;config.uploadDirectory=original.directory
    if(pool)await pool.end();if(created)await original.query.call(database,`DROP DATABASE \`${schema}\``)
    if(root)await rm(root,{recursive:true,force:true})
  }
})
