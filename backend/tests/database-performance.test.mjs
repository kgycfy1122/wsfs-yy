import assert from 'node:assert/strict'
import { after,test } from 'node:test'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { configureDatabasePerformance } from '../dist/database-performance.js'

after(()=>database.end())
test('database tuning grows configured buffers without lowering larger administrator settings', async () => {
  const original={...config.database}, calls=[]
  Object.assign(config.database,{bufferPoolMb:512,logBufferMb:64,redoLogMb:512})
  const executor={query:async(sql,values)=>{
    calls.push({sql,values})
    if(sql.startsWith('SHOW'))return [[{Variable_name:'innodb_buffer_pool_size',Value:String(128*1048576)},{Variable_name:'innodb_log_buffer_size',Value:String(16*1048576)},{Variable_name:'innodb_redo_log_capacity',Value:String(1024*1048576)}]]
    return [{}]
  }}
  try{
    await configureDatabasePerformance(executor,()=>3*1024*1048576)
    assert.deepEqual(calls.filter(call=>call.sql.startsWith('SET')).map(call=>call.sql),['SET GLOBAL innodb_buffer_pool_size = ?','SET GLOBAL innodb_log_buffer_size = ?'])
    assert.ok(calls.every(call=>!call.sql.includes('flush_log_at_trx_commit')&&!call.sql.includes('sync_binlog')))
    calls.length=0
    await assert.rejects(configureDatabasePerformance(executor,()=>512*1048576),/Insufficient free RAM/)
    assert.equal(calls.filter(call=>call.sql.startsWith('SET')).length,0)
    Object.assign(config.database,{bufferPoolMb:0,logBufferMb:0,redoLogMb:0});calls.length=0
    await configureDatabasePerformance(executor)
    assert.equal(calls.length,0)
  }finally{Object.assign(config.database,original)}
})
