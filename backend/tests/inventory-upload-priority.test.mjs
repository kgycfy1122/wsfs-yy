import assert from 'node:assert/strict'
import {test} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {startInventoryCache} from '../dist/inventory-cache.js'
import {beginOperationsImport} from '../dist/operations-import-workload.js'
import {notifyOperationsImported,notifyInventoryImported} from '../dist/taobao-source-events.js'
import {database} from '../dist/db.js'

test('inventory aggregates yield throughout sequential uploads and refresh once at the end',async()=>{
  let builds=0,stop;const finishes=[]
  try{
    const first=beginOperationsImport();finishes.push(first)
    stop=startInventoryCache(async()=>{builds++})
    notifyOperationsImported();notifyInventoryImported()
    await delay(1100);assert.equal(builds,0)
    first();await delay(100)
    const second=beginOperationsImport();finishes.push(second);notifyOperationsImported()
    await delay(1100);assert.equal(builds,0)
    second();await delay(100);assert.equal(builds,0)
    const deadline=Date.now()+3500
    while(!builds&&Date.now()<deadline)await delay(50)
    assert.equal(builds,1)
    await stop();stop=undefined;notifyOperationsImported();await delay(20);assert.equal(builds,1)
  }finally{for(const finish of finishes)finish();if(stop)await stop();await database.end()}
})
