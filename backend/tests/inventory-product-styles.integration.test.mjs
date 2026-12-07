import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import {createPool} from 'mysql2/promise'
import {config} from '../dist/config.js'
import {database} from '../dist/db.js'
import {appendInventoryProductStyles} from '../dist/inventory-product-styles.js'

test('inventory registers unique exact styles in SPU details without copying attributes or overwriting existing metadata',{skip:process.env.RUN_MYSQL_INVENTORY_TESTS!=='1'},async()=>{
  const schema='spu_registry_test_'+randomUUID().replaceAll('-','')
  let pool,created=false
  try{
    await database.query('CREATE DATABASE `'+schema+'` CHARACTER SET utf8mb4');created=true
    pool=createPool({host:config.database.host,port:config.database.port,user:config.database.user,password:config.database.password,database:schema,charset:'utf8mb4'})
    for(const table of ['SPU明细','商品库存'])await pool.query('CREATE TABLE `'+table+'` LIKE `'+config.database.name.replaceAll('`','``')+'`.`'+table+'`')
    await pool.query("INSERT INTO SPU明细 (款号,产品类目,季节,上新日期) VALUES ('existing','毛衣','冬季','2026-11-01')")
    await pool.query("INSERT INTO 商品库存 (商品编码,款式编码,商品名称,图片,颜色,规格) VALUES ('sku1','existing','不复制','ignore.jpg','黑','M'),('sku2','001A',NULL,NULL,NULL,NULL),('sku3','001A',NULL,NULL,NULL,NULL),('sku4','001a',NULL,NULL,NULL,NULL),('sku5',NULL,NULL,NULL,NULL,NULL),('sku6','   ',NULL,NULL,NULL,NULL),('sku7',' padded ',NULL,NULL,NULL,NULL),('sku8','padded',NULL,NULL,NULL,NULL),('sku9','0',NULL,NULL,NULL,NULL)")
    const c=await pool.getConnection();try{
      const before=(await c.query("SELECT * FROM SPU明细 WHERE 款号='existing'"))[0]
      await c.beginTransaction();assert.equal(await appendInventoryProductStyles(c),4);await c.commit()
      const [styles]=await c.query("SELECT * FROM SPU明细 WHERE 款号<>'existing' ORDER BY BINARY 款号")
      assert.deepEqual(styles.map(row=>row.款号),['0','001A','001a','padded'])
      for(const row of styles)for(const field of ['上新日期','产品类目','季节'])assert.equal(row[field],null)
      assert.deepEqual((await c.query("SELECT * FROM SPU明细 WHERE 款号='existing'"))[0],before)
      assert.equal(await appendInventoryProductStyles(c),0)
      await assert.rejects(c.query("INSERT INTO SPU明细 (款号) VALUES ('existing')"),error=>error.code==='ER_DUP_ENTRY')
    }finally{c.release()}
  }finally{
    if(pool)await pool.end();if(created)await database.query('DROP DATABASE `'+schema+'`');await database.end()
  }
})
