import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { createConnection } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'

test('retiring diagnosis cooperation removes only the old column and preserves product information and diagnosis history', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1',
}, async () => {
  const schema = 'operations_coop_retire_' + randomUUID().replaceAll('-', '')
  const connection = await createConnection({ host: config.database.host, port: config.database.port,
    user: config.database.user, password: config.database.password, charset: 'utf8mb4' })
  let created = false
  try {
    await connection.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci'); created = true
    await connection.query('USE `' + schema + '`')
    await connection.query('CREATE TABLE `诊断数据` (`商品ID` VARCHAR(128) PRIMARY KEY,`合作等级` VARCHAR(80),`人群诊断` LONGTEXT,`人群诊断状态` JSON,`诊断任务记录` JSON)')
    await connection.query('CREATE TABLE `运营商品信息` (`商品ID` VARCHAR(128) PRIMARY KEY,`合作级别` VARCHAR(128))')
    await connection.query("INSERT INTO `诊断数据` VALUES ('001','旧字段','保留报告',JSON_OBJECT('nextDueOn','2026-12-08'),JSON_ARRAY(JSON_OBJECT('status','completed'))),('002',NULL,NULL,NULL,NULL)")
    await connection.query("INSERT INTO `运营商品信息` VALUES ('001','主推'),('002',NULL)")
    const retained = async () => (await connection.query('SELECT `商品ID`,`人群诊断`,`人群诊断状态`,`诊断任务记录` FROM `诊断数据` ORDER BY `商品ID`'))[0]
    const before = await retained(), information = (await connection.query('SELECT * FROM `运营商品信息` ORDER BY `商品ID`'))[0]
    await connection.query(await readFile(new URL('../migrations/089_drop_diagnosis_cooperation_level.sql', import.meta.url), 'utf8'))
    assert.equal((await connection.query("SHOW COLUMNS FROM `诊断数据` LIKE '合作等级'"))[0].length, 0)
    assert.deepEqual(await retained(), before)
    assert.deepEqual((await connection.query('SELECT * FROM `运营商品信息` ORDER BY `商品ID`'))[0], information)
  } finally {
    if (created) await connection.query('DROP DATABASE `' + schema + '`')
    await connection.end(); await database.end()
  }
})
