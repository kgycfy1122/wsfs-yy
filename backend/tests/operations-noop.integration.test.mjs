import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import {createPool} from 'mysql2/promise'
import {database} from '../dist/db.js'
import {config} from '../dist/config.js'
import {importOperations} from '../dist/operations-import.js'
import {readTestMigration} from './current-schema-helpers.mjs'

test('unchanged imports skip source writes while retaining registration, source ordering and rollback', {skip:process.env.RUN_MYSQL_UPLOAD_TESTS!=='1'},async t=>{
  const schema='operations_noop_test_'+randomUUID().replaceAll('-','')
  const original={getConnection:database.getConnection,name:config.database.name}
  let pool,created=false
  const row=(id,amount='100.00')=>{const values=Array(26).fill(null);values[0]='2026-10-14';values[1]=id;values[3]='STYLE-'+id;values[16]=amount;return values}
  try{
    await database.query('CREATE DATABASE `'+schema+'` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci');created=true
    pool=createPool({host:config.database.host,port:config.database.port,user:config.database.user,password:config.database.password,database:schema,multipleStatements:true,connectionLimit:3})
    await pool.query('CREATE TABLE `库存下单批次` (id INT PRIMARY KEY,revision BIGINT NOT NULL)')
    await pool.query('INSERT INTO `库存下单批次` VALUES (1,0)')
    await pool.query(await readTestMigration(new URL('../migrations/017_create_operations_main_table.sql',import.meta.url)))
    await pool.query('CREATE TABLE `诊断数据` (`商品ID` VARCHAR(128) PRIMARY KEY,`诊断任务记录` JSON NULL,`诊断任务队列` JSON NULL,`人群诊断状态` JSON NULL,`关键词诊断状态` JSON NULL)')
    await pool.query(await readTestMigration(new URL('../migrations/077_skip_existing_product_registration.sql',import.meta.url)))
    await pool.query('CREATE TABLE source_writes (kind VARCHAR(12),id VARCHAR(128))')
    await pool.query("CREATE TRIGGER probe_insert BEFORE INSERT ON `参谋数据` FOR EACH ROW INSERT INTO source_writes VALUES ('insert',NEW.`商品ID`)")
    await pool.query("CREATE TRIGGER probe_update AFTER UPDATE ON `参谋数据` FOR EACH ROW INSERT INTO source_writes VALUES ('update',NEW.`商品ID`)")
    database.getConnection=pool.getConnection.bind(pool);config.database.name=schema
    await importOperations({rows:[row('A'),row('B')],skippedRows:0})
    await pool.query('DELETE FROM source_writes')
    await t.test('fully identical rows perform no source INSERT or UPDATE',async()=>{
      const result=await importOperations({rows:[row('A'),row('B')],skippedRows:0})
      assert.equal(result.duplicateRows,2);assert.equal(result.uploadedRows,0);assert.equal(result.updatedRows,0)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM source_writes'))[0][0].total,0)
    })
    await t.test('missing registration is repaired even when the source row is unchanged',async()=>{
      await pool.query("DELETE FROM `诊断数据` WHERE `商品ID`='B'")
      const result=await importOperations({rows:[row('B')],skippedRows:0})
      assert.equal(result.duplicateRows,1)
      assert.equal((await pool.query("SELECT COUNT(*) total FROM `诊断数据` WHERE `商品ID`='B'"))[0][0].total,1)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM source_writes'))[0][0].total,0)
    })
    await t.test('same-key intermediate updates keep source order and original counter semantics',async()=>{
      const result=await importOperations({rows:[row('A','200.00'),row('A')],skippedRows:0})
      assert.equal(result.duplicateRows,2)
      assert.equal((await pool.query("SELECT CAST(`支付金额` AS CHAR) amount FROM `参谋数据` WHERE `商品ID`='A'"))[0][0].amount,'100.00')
      assert.equal((await pool.query("SELECT COUNT(*) total FROM source_writes WHERE kind='insert'"))[0][0].total,2)
      await pool.query('DELETE FROM source_writes')
    })
    await t.test('mixed rows write only changed and new source keys',async()=>{
      const result=await importOperations({rows:[row('A'),row('B','200.00'),row('C')],skippedRows:0})
      assert.equal(result.duplicateRows,1);assert.equal(result.updatedRows,1);assert.equal(result.uploadedRows,1)
      const [written]=await pool.query("SELECT id FROM source_writes WHERE kind='insert' ORDER BY id")
      assert.deepEqual(written.map(value=>value.id),['B','C'])
    })
    await t.test('failure in a later chunk rolls back new source rows and repaired registrations',async()=>{
      await pool.query("DELETE FROM `诊断数据` WHERE `商品ID`='B'")
      const values=[row('B','200.00'),...Array.from({length:249},(_,i)=>row('new-'+i)),row('invalid')]
      values[250][0]='invalid-date'
      await assert.rejects(importOperations({rows:values,skippedRows:0}),/date/i)
      assert.equal((await pool.query("SELECT COUNT(*) total FROM `诊断数据` WHERE `商品ID`='B' OR `商品ID` LIKE 'new-%'"))[0][0].total,0)
      assert.equal((await pool.query("SELECT COUNT(*) total FROM `参谋数据` WHERE `商品ID` LIKE 'new-%'"))[0][0].total,0)
    })
  }finally{
    database.getConnection=original.getConnection;config.database.name=original.name
    if(pool)await pool.end();if(created)await database.query('DROP DATABASE `'+schema+'`');await database.end()
  }
})
