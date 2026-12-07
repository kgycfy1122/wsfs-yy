import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as XLSX from 'xlsx'
import { parseSpuDetailsFile, importSpuDetails, spuDetailHeaders } from '../dist/spu-details-import.js'
import { database } from '../dist/db.js'
import { config } from '../dist/config.js'

const row = ['001A', 'T恤', '夏季', '2026-12-07']
const expected = { styleCode:'001A', productCategory:'T恤', season:'夏季', arrivalDate:'2026-12-07' }
function file(rows, type='xlsx', change) {
  const book=XLSX.utils.book_new(), sheet=XLSX.utils.aoa_to_sheet(rows);change?.(sheet)
  XLSX.utils.book_append_sheet(book,sheet,'SPU明细')
  return type==='csv'?Buffer.from(XLSX.utils.sheet_to_csv(sheet)):XLSX.write(book,{type:'buffer',bookType:type})
}
const parse=(rows,type='xlsx',change)=>parseSpuDetailsFile(file(rows,type,change),type==='biff8'?'spu.xls':'spu.'+type)

test('SPU CSV, XLSX and XLS imports retain the four confirmed fields and exact style identifiers',()=>{
  for(const type of ['csv','xlsx','biff8']) assert.deepEqual(parse([spuDetailHeaders,row],type).rows,[expected])
  const result=parse([['说明'],[],['季节','款式编码','上新时间','品类','主图'],['夏季','001A','2026/12/7','T恤','ignored.jpg']])
  assert.deepEqual(result.rows,[expected]);assert.equal('image' in result.rows[0],false)
})
test('style-only registration and missing optional columns do not invent attributes',()=>{
  assert.deepEqual(parse([['款号'],[' 001A '],['A'],['a'],['0']]).rows.map(r=>r.styleCode),['001A','A','a','0'])
  assert.deepEqual(parse([['款号'],['001A']]).rows[0],{styleCode:'001A',productCategory:null,season:null,arrivalDate:null})
  assert.equal(parse([['款号'],[12]],'xlsx',s=>{s.A2.z='000000'}).rows[0].styleCode,'000012')
  assert.throws(()=>parse([['宝贝ID','主图位置1'],['123','old.jpg']]),/款号/)
})
test('date cells and explicit natural dates work without extracting dates from unrelated category text',()=>{
  for(const date of ['2026/12/7','2026.12.7','2026年12月7日','20261207']) assert.equal(parse([spuDetailHeaders,[...row.slice(0,3),date]]).rows[0].arrivalDate,'2026-12-07')
  const serial=XLSX.SSF.parse_date_code(46363);assert.ok(serial)
  assert.equal(parse([spuDetailHeaders,[...row.slice(0,3),46363]],'xlsx',s=>{s.D2.z='yyyy-mm-dd'}).rows[0].arrivalDate,'2026-12-07')
  assert.equal(parse([spuDetailHeaders,['A','2026-12-07;T恤','夏季',null]]).rows[0].arrivalDate,null)
})
test('invalid keys, dates and text fail before writes; duplicate style conflicts remain reviewable',()=>{
  for(const bad of ['',null,'-','—','A\u0000','A'.repeat(256),9007199254740992]) assert.throws(()=>parse([spuDetailHeaders,[bad,...row.slice(1)]]))
  for(const bad of ['2026-02-30','12-07','2026-13-01','2026-12','not a date']) assert.throws(()=>parse([spuDetailHeaders,[...row.slice(0,3),bad]]),/日期|日历/)
  assert.throws(()=>parse([spuDetailHeaders,['A','x'.repeat(256),'夏季',null]]),/产品类目/)
  const result=parse([spuDetailHeaders,row,row,[row[0],'衬衫',...row.slice(2)]])
  assert.equal(result.rows.length,0);assert.equal(result.duplicateRows,1);assert.equal(result.duplicates[0].candidates.length,2)
  assert.deepEqual(result.duplicates[0].candidates[1].values,['001A','衬衫','夏季','2026-12-07'])
})
test('UTF-8 and UTF-16 CSV files preserve Chinese SPU attributes',()=>{
  const raw='\uFEFF款号,产品类目,季节,上新日期\n001A,T恤,夏季,2026-12-07'
  for(const bytes of [Buffer.from(raw),Buffer.from(raw,'utf16le')]) assert.deepEqual(parseSpuDetailsFile(bytes,'spu.csv').rows,[expected])
})
test('SPU writes preserve blank optional values, use only the dedicated table and roll back failures',async()=>{
  const original=database.getConnection,events=[];let fail=false
  database.getConnection=async()=>({
    beginTransaction:async()=>events.push('begin'),
    query:async(sql,values)=>{
      if(sql.includes('GET_LOCK('))return [[{acquired:1}],[]]
      if(sql.includes('RELEASE_LOCK('))return [[{released:1}],[]]
      if(sql.startsWith('SELECT'))return [[],[]]
      if(sql.startsWith('UPDATE `库存下单批次`'))return [{affectedRows:1},[]]
      assert.match(sql,/^INSERT INTO `SPU明细`/);assert.doesNotMatch(sql,/商品ID|主图|一口价|淘宝类目/)
      events.push(['write',values[0].length]);if(fail)throw new Error('batch failed')
      return [{affectedRows:values[0].length},[]]
    },commit:async()=>events.push('commit'),rollback:async()=>events.push('rollback'),release:()=>events.push('release'),
  })
  try{
    const result=await importSpuDetails({rows:[expected],skippedRows:0});assert.equal(result.table,'SPU明细');assert.equal(result.uploadedRows,1)
    assert.deepEqual(events,['begin',['write',1],'commit','release'])
    events.length=0;fail=true;await assert.rejects(importSpuDetails({rows:[expected],skippedRows:0}),/batch failed/)
    assert.deepEqual(events,['begin',['write',1],'rollback','release'])
  }finally{database.getConnection=original}
})
