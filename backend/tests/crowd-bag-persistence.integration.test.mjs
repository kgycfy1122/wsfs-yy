import { readTestMigration } from './current-schema-helpers.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createConnection } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { bagOf, crowdBagLabel } from '../dist/taobao-diagnosis-rules.js'

test('crowd bags initialize from plans and change only when plan text changes', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1',
}, async () => {
  const schema = 'operations_crowd_bag_test_' + randomUUID().replaceAll('-', '')
  assert.match(schema, /^operations_crowd_bag_test_[a-f0-9]{32}$/)
  const connection = await createConnection({ host: config.database.host, port: config.database.port,
    user: config.database.user, password: config.database.password, charset: 'utf8mb4' })
  let created = false
  const get = async id => (await connection.query('SELECT * FROM `诊断数据` WHERE `商品ID`=?', [id]))[0][0]
  try {
    await connection.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    created = true
    await connection.query('USE `' + schema + '`')
    await connection.query('CREATE TABLE `诊断数据` (`商品ID` VARCHAR(128) NOT NULL PRIMARY KEY)')
    const migrate = async file => connection.query(await readTestMigration(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    await migrate('042_add_summary_promotion_fields.sql')
    const plans = ['测款', '新品放量', '新品主推', '动销', '品类主推', '测款 新品放量 动销 新品主推 品类主推',
      '1.测款\n2.新品放量\n3.动销\n4.新品主推', '测款 新品放量 动销', '测款 新品放量', '未识别计划', '', null]
    for (const [index, plan] of plans.entries()) {
      await connection.query('INSERT INTO `诊断数据` (`商品ID`,`人群计划`,`关键词钱袋`,`人群诊断`) VALUES (?,?,?,?)', [String(index), plan, '保留关键词钱袋', '保留诊断原文'])
    }
    await migrate('045_initialize_crowd_bags.sql')
    await migrate('046_crowd_bag_on_insert.sql')
    await migrate('047_crowd_bag_on_plan_change.sql')
    for (const [index, plan] of plans.entries()) {
      const row = await get(String(index))
      assert.equal(row['人群钱袋'], crowdBagLabel(bagOf([plan ?? ''])))
      assert.equal(row['人群计划'], plan)
      assert.equal(row['关键词钱袋'], '保留关键词钱袋')
      assert.equal(row['人群诊断'], '保留诊断原文')
    }
    await connection.query("INSERT INTO `诊断数据` (`商品ID`,`人群计划`,`人群钱袋`) VALUES ('new','人群新品主推','钱袋1:新品测款')")
    assert.equal((await get('new'))['人群钱袋'], '钱袋3:新品主推')
    await connection.query("UPDATE `诊断数据` SET `人群钱袋`='钱袋5:品类主推', `人群调整`='💚增加预算', `人群钱袋调整`='5：品类主推' WHERE `商品ID`='new'")
    assert.equal((await get('new'))['人群钱袋'], '钱袋3:新品主推')
    await connection.query("UPDATE `诊断数据` SET `人群计划`='人群新品主推', `人群钱袋`=NULL WHERE `商品ID`='new'")
    assert.equal((await get('new'))['人群钱袋'], '钱袋3:新品主推')
    await connection.query("UPDATE `诊断数据` SET `人群计划`='人群动销' WHERE `商品ID`='new'")
    assert.equal((await get('new'))['人群钱袋'], '钱袋4:常规动销')
    await connection.beginTransaction()
    await connection.query("UPDATE `诊断数据` SET `人群计划`='人群品类主推' WHERE `商品ID`='new'")
    assert.equal((await get('new'))['人群钱袋'], '钱袋5:品类主推')
    await connection.rollback()
    assert.equal((await get('new'))['人群钱袋'], '钱袋4:常规动销')
    await connection.query("UPDATE `诊断数据` SET `人群计划`=NULL WHERE `商品ID`='new'")
    assert.equal((await get('new'))['人群钱袋'], null)
    await connection.query("UPDATE `诊断数据` SET `人群计划`='人群未知计划' WHERE `商品ID`='new'")
    assert.equal((await get('new'))['人群钱袋'], null)
  } finally {
    if (created) await connection.query('DROP DATABASE `' + schema + '`')
    await connection.end()
  }
})
