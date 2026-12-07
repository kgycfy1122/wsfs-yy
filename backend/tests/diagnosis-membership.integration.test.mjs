import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import {createPool} from 'mysql2/promise'
import {database} from '../dist/db.js'
import {config} from '../dist/config.js'
import {appendDiagnosisJob,updateDiagnosisJob,readDiagnosisJobs} from '../dist/taobao-diagnosis-journal.js'
import {decodeJobProducts} from '../dist/diagnosis-job-membership.js'

test('compressed and legacy jobs snapshot only their original product membership', {skip:process.env.RUN_MYSQL_UPLOAD_TESTS!=='1'}, async()=>{
  const schema='operations_membership_test_'+randomUUID().replaceAll('-','')
  let pool,created=false
  try{
    await database.query('CREATE DATABASE `'+schema+'` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci');created=true
    pool=createPool({host:config.database.host,port:config.database.port,user:config.database.user,password:config.database.password,database:schema})
    await pool.query('CREATE TABLE `参谋数据` (`统计日期` DATE)')
    await pool.query("INSERT INTO `参谋数据` VALUES ('2026-10-14')")
    await pool.query('CREATE TABLE `诊断数据` (`商品ID` VARCHAR(128) PRIMARY KEY,`诊断任务记录` JSON NULL,`诊断任务队列` JSON NULL,`人群诊断状态` JSON NULL,`关键词诊断状态` JSON NULL)')
    const ids=Array.from({length:300},(_,i)=>String(1234000000000+i))
    await pool.query('INSERT INTO `诊断数据` (`商品ID`) VALUES ?',[ids.map(id=>[id])])
    const first=await appendDiagnosisJob(pool,'first-upload')
    let [[row]]=await pool.query('SELECT `诊断任务队列` jobs FROM `诊断数据` WHERE `诊断任务队列` IS NOT NULL')
    const entries=typeof row.jobs==='string'?JSON.parse(row.jobs):row.jobs
    assert.equal(entries[0].product_ids,undefined)
    assert.equal(typeof entries[0].product_ids_deflate,'string')
    assert.deepEqual(decodeJobProducts(entries[0]).sort(),[...ids].sort())
    await pool.query("INSERT INTO `诊断数据` (`商品ID`) VALUES ('added-later')")
    await updateDiagnosisJob(pool,first.id,{status:'running',attempts:1})
    await updateDiagnosisJob(pool,first.id,{status:'completed'},true)
    assert.equal((await pool.query('SELECT COUNT(*) total FROM `诊断数据` WHERE JSON_LENGTH(`诊断任务记录`)=1'))[0][0].total,300)
    assert.equal((await pool.query("SELECT `诊断任务记录` history FROM `诊断数据` WHERE `商品ID`='added-later'"))[0][0].history,null)
    const second=await appendDiagnosisJob(pool,'legacy-upload')
    ;[[row]]=await pool.query('SELECT `商品ID` id,`诊断任务队列` jobs FROM `诊断数据` WHERE `诊断任务队列` IS NOT NULL')
    const jobs=typeof row.jobs==='string'?JSON.parse(row.jobs):row.jobs
    assert.equal(jobs[0].product_ids_deflate,undefined)
    jobs[1].product_ids=decodeJobProducts(jobs[1]);delete jobs[1].product_ids_deflate
    await pool.query('UPDATE `诊断数据` SET `诊断任务队列`=CAST(? AS JSON) WHERE `商品ID`=?',[JSON.stringify(jobs),row.id])
    await updateDiagnosisJob(pool,second.id,{status:'completed'},true)
    assert.equal((await pool.query('SELECT COUNT(*) total FROM `诊断数据` WHERE JSON_LENGTH(`诊断任务记录`)=2'))[0][0].total,300)
    assert.equal((await pool.query("SELECT JSON_LENGTH(`诊断任务记录`) total FROM `诊断数据` WHERE `商品ID`='added-later'"))[0][0].total,1)
    assert.ok((await readDiagnosisJobs(pool)).every(job=>job.status==='completed'))
  }finally{if(pool)await pool.end();if(created)await database.query('DROP DATABASE `'+schema+'`');await database.end()}
})
