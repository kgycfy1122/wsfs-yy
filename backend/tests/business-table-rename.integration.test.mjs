import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { createConnection } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'

test('business table renames preserve all rows and retarget summary triggers without legacy aliases', {
  skip: process.env.RUN_MYSQL_TABLE_RENAME_TESTS !== '1',
}, async () => {
  const schema = 'operations_rename_test_' + randomUUID().replaceAll('-', '')
  const connection = await createConnection({ host: config.database.host, port: config.database.port,
    user: config.database.user, password: config.database.password, charset: 'utf8mb4' })
  let created = false
  const names = [['推广表','推广数据'],['商品库存表','商品库存'],['商品主图表','商品信息'],['运营汇总表','诊断数据'],['运营主表','参谋数据']]
  const migrate = async file => connection.query(await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'))
  const rows = async table => (await connection.query('SELECT * FROM `' + table + '`'))[0]
  try {
    await connection.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci'); created = true
    await connection.query('USE `' + schema + '`')
    for (const file of ['013_create_product_main_images.sql','014_create_promotion_table.sql',
      '015_add_product_main_images_updated_at.sql','016_add_promotion_updated_at.sql',
      '017_create_operations_main_table.sql','018_promotion_full_row_identity.sql','051_create_product_inventory_table.sql']) await migrate(file)
    await connection.query('CREATE TABLE `运营汇总表` (`商品ID` VARCHAR(128) NOT NULL PRIMARY KEY,`人群计划` TEXT NULL,`人群钱袋` VARCHAR(64) NULL,`诊断任务记录` JSON NULL)')
    for (const file of ['029_sync_operations_product_ids.sql','046_crowd_bag_on_insert.sql','047_crowd_bag_on_plan_change.sql']) await migrate(file)
    await connection.query("INSERT INTO `运营主表` (`商品ID`,`统计日期`,`支付金额`) VALUES ('1','2026-12-02',0)")
    await connection.query("UPDATE `运营汇总表` SET `人群计划`='常规动销A',`诊断任务记录`=JSON_ARRAY(JSON_OBJECT('status','completed','id','retained-history')) WHERE `商品ID`='1'")
    await connection.query("INSERT INTO `商品主图表` (`商品ID`,`上新日期`,`淘宝类目`,`主图`) VALUES('1','2026-12-01','毛衣','https://example.com/1.jpg')")
    await connection.query("INSERT INTO `推广表` (`商品ID`,`日期`,`场景名字`,`计划名字`,`花费`) VALUES('1','2026-12-02','人群推广','常规动销A',0)")
    await connection.query("INSERT INTO `商品库存表` (`商品编码`,`款式编码`,`实际库存数`) VALUES('0001','TEST',-2)")
    const before = await Promise.all(names.map(([oldName]) => rows(oldName)))
    const columns = await Promise.all(names.map(async ([oldName]) => (await connection.query('SHOW COLUMNS FROM `' + oldName + '`'))[0]))
    for (const file of ['065_rename_business_tables.sql','066_drop_legacy_summary_sync_trigger.sql','067_restore_summary_sync_trigger.sql',
      '068_rename_operation_and_diagnosis_data.sql','069_drop_previous_data_sync_trigger.sql','070_restore_data_sync_trigger.sql']) await migrate(file)
    for (let index=0; index<names.length; index++) {
      const [oldName,newName] = names[index]
      assert.deepEqual(await rows(newName),before[index],newName + ' retains exact records including IDs, timestamps and history')
      assert.deepEqual((await connection.query('SHOW COLUMNS FROM `' + newName + '`'))[0],columns[index])
      await assert.rejects(connection.query('SELECT 1 FROM `' + oldName + '` LIMIT 1'),error=>error.code==='ER_NO_SUCH_TABLE')
    }
    const [triggers] = await connection.query('SHOW TRIGGERS')
    assert.equal(triggers.length,3)
    assert.equal(triggers.filter(trigger=>trigger.Table==='诊断数据').length,2)
    assert.equal(triggers.find(trigger=>trigger.Trigger==='sync_operations_product_id_to_summary').Table,'参谋数据')
    assert.match(triggers.find(trigger=>trigger.Trigger==='sync_operations_product_id_to_summary').Statement,/`诊断数据`/)
    assert.equal(triggers.some(trigger=>names.some(([oldName])=>trigger.Statement.includes('`'+oldName+'`'))),false)
    assert.equal(triggers.some(trigger=>trigger.Statement.includes('`运营汇总`')),false)
    await assert.rejects(connection.query('SELECT 1 FROM `运营汇总` LIMIT 1'),error=>error.code==='ER_NO_SUCH_TABLE')
    await connection.query("INSERT INTO `参谋数据` (`商品ID`,`统计日期`,`支付金额`) VALUES('2','2026-12-02',100)")
    assert.equal((await connection.query("SELECT `商品ID` FROM `诊断数据` WHERE `商品ID`='2'"))[0][0].商品ID,'2')
    await connection.query("UPDATE `诊断数据` SET `人群计划`='品类主推B' WHERE `商品ID`='2'")
    assert.equal((await connection.query("SELECT `人群钱袋` FROM `诊断数据` WHERE `商品ID`='2'"))[0][0].人群钱袋,'钱袋5:品类主推')
    await connection.query("INSERT INTO `参谋数据` (`商品ID`,`统计日期`,`支付金额`) VALUES('2','2026-12-02',100) ON DUPLICATE KEY UPDATE `支付金额`=VALUES(`支付金额`)")
    assert.equal((await rows('诊断数据')).length,2)
    assert.equal((await connection.query("SELECT `人群钱袋` FROM `诊断数据` WHERE `商品ID`='2'"))[0][0].人群钱袋,'钱袋5:品类主推')
  } finally {
    if (created) await connection.query('DROP DATABASE `' + schema + '`')
    await connection.end(); await database.end()
  }
})
