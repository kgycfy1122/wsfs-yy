import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createPool } from 'mysql2/promise'
import { readTestMigration } from './current-schema-helpers.mjs'
import { database } from '../dist/db.js'
import { config } from '../dist/config.js'
import { importPromotion, promotionColumns } from '../dist/promotion-import.js'
import { onTaobaoSourceChanged } from '../dist/taobao-source-events.js'

after(async () => { await database.end() })
test('promotion five-field keys overwrite the same row, including null spend and ordered repeats', {
  skip: process.env.RUN_MYSQL_PROMOTION_TESTS !== '1',
}, async t => {
  const schema = 'promotion_key_test_' + randomUUID().replaceAll('-', '')
  const original = database.getConnection
  let pool, created = false, notifications = 0
  const unsubscribe = onTaobaoSourceChanged(() => notifications++)
  const base = ['2026-12-03','关键词推广','冬日外套','1090599864966','269.66','0.8200','1.9400','9.700000',
    '0.00423780','139','84','0.00156340','328','0.00042680','14','7','2615.34',null,'0','0','2098','1722.50']
  const insert = 'INSERT INTO `推广数据` (' + promotionColumns.map(c => '`' + c + '`').join(',') + ') VALUES ?'
  const migration = await readFile(new URL('../migrations/086_promotion_business_key.sql', import.meta.url), 'utf8')
  const statements = migration.split(';').map(s => s.trim()).filter(Boolean)
  const read = async () => (await pool.query('SELECT CAST(`记录ID` AS CHAR) AS id, CAST(`总成交金额` AS CHAR) AS amount, CAST(`加购成本` AS CHAR) AS cost FROM `推广数据` ORDER BY `记录ID`'))[0]
  const write = rows => importPromotion({ rows, skippedRows: 0 })
  try {
    await database.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci'); created = true
    pool = createPool({ host:config.database.host, port:config.database.port, user:config.database.user,
      password:config.database.password, database: schema, charset:'utf8mb4', connectionLimit: 4 })
    for (const file of ['014_create_promotion_table.sql','016_add_promotion_updated_at.sql','018_promotion_full_row_identity.sql']) {
      await pool.query(await readTestMigration(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    }
    await pool.query('CREATE TABLE `库存下单批次` (id INT PRIMARY KEY, revision BIGINT NOT NULL)')
    await pool.query('INSERT INTO `库存下单批次` VALUES (1,0)')
    database.getConnection = pool.getConnection.bind(pool)
    await t.test('migration keeps latest update and breaks timestamp ties by record ID', async () => {
      const newer = [...base]; newer[16] = '5063.14'
      await pool.query(insert, [[base, newer]])
      await pool.query("UPDATE `推广数据` SET `更新时间`=IF(`总成交金额`=2615.34,'2026-12-07 13:00:00','2026-12-04 13:00:00')")
      const missing = [...base]; missing[4] = null
      const missingNew = [...missing]; missingNew[16] = '123.00'
      await pool.query(insert, [ [missing, missingNew] ])
      await pool.query("UPDATE `推广数据` SET `更新时间`='2026-12-07 13:00:00' WHERE `花费` IS NULL")
      for (const sql of statements) await pool.query(sql)
      const rows = await read()
      assert.equal(rows.length,2); assert.equal(rows[0].amount,'2615.34'); assert.equal(rows[1].amount,'123.00')
      await pool.query('DELETE FROM `推广数据`')
    })
    await t.test('new upload updates all non-key values in place and notifies on changes only', async () => {
      const first = await write([base]); assert.equal(first.uploadedRows,1)
      const id = (await read())[0].id
      const updated = [...base]; updated[6]='1.8300'; updated[16]='5063.14'; updated[17]='0.00823530'; updated[18]='14'
      const second = await write([updated]); assert.equal(second.updatedRows,1); assert.equal(second.uploadedRows,0)
      assert.equal((await read()).length,1); assert.equal((await read())[0].id,id); assert.equal((await read())[0].amount,'5063.14')
      const n = notifications
      const duplicate = await write([updated]); assert.equal(duplicate.duplicateRows,1); assert.equal(duplicate.readRows,1); assert.equal(notifications,n)
      const cleared = [...updated]; cleared[6]=null; cleared[16]='0.00'
      assert.equal((await write([cleared])).updatedRows,1)
      assert.equal((await read())[0].cost,null); assert.equal((await read())[0].amount,'0.00')
    })
    await t.test('same-file A/B/A and cross-fragment repeats leave the last row, with exact counts', async () => {
      await pool.query('DELETE FROM `推广数据`')
      const b=[...base]; b[16]='999.00'
      const result=await write([base,b,base]); assert.equal(result.uploadedRows,1); assert.equal(result.updatedRows,2)
      assert.equal(result.readRows,3); assert.equal((await read())[0].amount,'2615.34')
      const crossing=Array.from({length:251},()=>[...b]); crossing[250]=[...base]
      const repeated=await write(crossing)
      assert.equal(repeated.updatedRows,2); assert.equal(repeated.duplicateRows,249); assert.equal(repeated.readRows,251)
      assert.equal((await read()).length,1); assert.equal((await read())[0].amount,'2615.34')
    })
    await t.test('all five key fields are significant; NULL and zero spend differ; text is case sensitive', async () => {
      await pool.query('DELETE FROM `推广数据`')
      const rows = [base, ...[[3,'0001090599864966'],[0,'2026-12-04'],[1,'人群推广'],[2,'另一计划'],[4,'270.00'],[4,null],[4,'0.00'],[2,'Plan'],[2,'plan']].map(([i,value])=>{const row=[...base];row[i]=value;return row})]
      assert.equal((await write(rows)).uploadedRows,rows.length)
      const nullUpdate=[...base];nullUpdate[4]=null;nullUpdate[16]='42.00'
      assert.equal((await write([nullUpdate])).updatedRows,1); assert.equal((await read()).length,rows.length)
    })
    await t.test('a failed write rolls back every fragment and does not notify', async () => {
      await pool.query('DELETE FROM `推广数据`')
      const n=notifications
      const bad=[...base];bad[3]='9999';bad[9]='-1'
      await assert.rejects(write([...Array.from({length:250},()=>[...base]),bad]))
      assert.equal((await read()).length,0);assert.equal(notifications,n)
    })
    await t.test('concurrent uploads serialize and cannot create duplicate business keys', async () => {
      const updated=[...base];updated[16]='5063.14'
      await Promise.all([write([base]),write([updated])])
      assert.equal((await read()).length,1)
    })
  } finally {
    database.getConnection=original;unsubscribe()
    if(pool)await pool.end()
    if(created)await database.query('DROP DATABASE `' + schema + '`')
  }
})
