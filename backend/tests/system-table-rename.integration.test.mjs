import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { createConnection } from 'mysql2/promise'
import { config } from '../dist/config.js'

const runFile = promisify(execFile)
const maps = [
  ['jushuitan_sync_state', '聚水潭同步状态'],
  ['operations_rule_settings', '运营规则设置'],
  ['promotion_rule_settings', '推广规则设置'],
  ['schema_migrations', '数据库迁移记录'],
  ['upload_import_changes', '上传导入变更记录'],
  ['upload_imports', '上传导入记录'],
]
const migrationName = '071_rename_system_tables_to_chinese.sql'
const migrationUrl = new URL('../migrations/', import.meta.url)
const migrationRunner = new URL('../dist/migrate.js', import.meta.url)
const quote = n => '`' + n.replaceAll('`', '``') + '`'
const options = { host: config.database.host, port: config.database.port, user: config.database.user,
  password: config.database.password, charset: 'utf8mb4', multipleStatements: true }

test('system table rename preserves history and migration runner handles new, existing and interrupted databases',
  { skip: process.env.RUN_MYSQL_TABLE_RENAME_TESTS !== '1', timeout: 120000 }, async t => {
    const admin = await createConnection(options)
    const migrationNames = (await readdir(migrationUrl)).filter(n => /^\d+_[\w-]+\.sql$/.test(n)).sort()
    const schemas = []
    async function schema() {
      const name='ops_sys_rename_'+randomUUID().replaceAll('-','')
      await admin.query('CREATE DATABASE '+quote(name)+' CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
      schemas.push(name)
      return { name, connection: await createConnection({ ...options, database: name }) }
    }
    async function run(name) {
      return runFile(process.execPath, [fileURLToPath(migrationRunner)], {
        env: { ...process.env, DB_NAME: name }, windowsHide: true, timeout: 90000,
      })
    }
    async function fixture(connection) {
      await connection.query('CREATE TABLE schema_migrations (migration_name VARCHAR(255) NOT NULL PRIMARY KEY, applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci')
      for (const f of ['019_create_upload_imports.sql','020_create_upload_import_changes.sql',
        '052_create_jushuitan_sync_state.sql','063_create_promotion_rule_settings.sql','064_create_operations_rule_settings.sql']) {
        await connection.query(await readFile(new URL(f,migrationUrl),'utf8'))
      }
      await connection.query('INSERT INTO schema_migrations (migration_name) VALUES ?', [migrationNames.filter(n=>n!==migrationName).map(n=>[n])])
      await connection.query("INSERT INTO jushuitan_sync_state(sync_key,source_sku,payload) VALUES('pending:1','sku-1',JSON_OBJECT('qty',2,'cursor','old'))")
      await connection.query("INSERT INTO operations_rule_settings(version,rules,updated_by) VALUES(3,JSON_OBJECT('level',5),1)")
      await connection.query("INSERT INTO promotion_rule_settings(version,rules,updated_by) VALUES(2,JSON_OBJECT('roi',7),1)")
      await connection.query("INSERT INTO upload_imports(id,user_id,kind,original_name,status,processed_rows) VALUES('job-1','1','operations','old.csv','completed',1)")
      await connection.query("INSERT INTO upload_import_changes(import_id,kind,record_key,before_state,after_state) VALUES('job-1','operations','product-1',JSON_OBJECT('amount',1),JSON_OBJECT('amount',2))")
    }
    async function snapshot(connection, useCurrent=false) {
      const results={}
      for(const [oldName,newName] of maps) {
        const name=useCurrent?newName:oldName
        const filter=oldName==='schema_migrations'?' WHERE migration_name <> ?':''
        const [rows]=await connection.query('SELECT * FROM '+quote(name)+filter,filter?[migrationName]:[])
        const [columns]=await connection.query('SHOW COLUMNS FROM '+quote(name))
        results[oldName]={rows,columns}
      }
      return results
    }
    async function assertRenamed(connection,before) {
      assert.deepEqual(await snapshot(connection,true),before)
      for(const [oldName] of maps) await assert.rejects(connection.query('SELECT 1 FROM '+quote(oldName)),e=>e.code==='ER_NO_SUCH_TABLE')
      const [history]=await connection.query('SELECT migration_name FROM `数据库迁移记录` WHERE migration_name=?',[migrationName])
      assert.equal(history.length,1)
    }
    try {
      await t.test('upgrade existing records, then rerun without changes',async()=>{
        const {name,connection}=await schema()
        try {await fixture(connection); const before=await snapshot(connection); await run(name); await assertRenamed(connection,before); await run(name); await assertRenamed(connection,before)}
        finally {await connection.end()}
      })
      await t.test('resume if atomic rename completed before its history entry was written',async()=>{
        const {name,connection}=await schema()
        try {await fixture(connection); const before=await snapshot(connection);await connection.query(await readFile(new URL(migrationName,migrationUrl),'utf8'));await run(name);await assertRenamed(connection,before)}
        finally {await connection.end()}
      })
      await t.test('reject dual migration history tables without changing data',async()=>{
        const {name,connection}=await schema()
        try {await fixture(connection); const before=await snapshot(connection);await connection.query('CREATE TABLE `数据库迁移记录` LIKE schema_migrations');
          await assert.rejects(run(name),error=>error.code===1&&error.stderr.includes('Both legacy and current migration history tables exist'))
          assert.deepEqual(await snapshot(connection),before)}
        finally {await connection.end()}
      })
      await t.test('reject mixed table names without further renames',async()=>{
        const {name,connection}=await schema()
        try {await fixture(connection);await connection.query('RENAME TABLE jushuitan_sync_state TO `聚水潭同步状态`');
          await assert.rejects(run(name),error=>error.code===1&&error.stderr.includes('inconsistent state'))
          const [tables]=await connection.query('SHOW TABLES');const text=JSON.stringify(tables)
          assert.ok(text.includes('聚水潭同步状态'));assert.ok(text.includes('upload_imports'));assert.ok(text.includes('schema_migrations'));assert.ok(!text.includes('上传导入记录'))}
        finally {await connection.end()}
      })
      await t.test('fresh installation runs historical multi-statement migrations then uses Chinese tables',async()=>{
        const {name,connection}=await schema()
        try {await run(name);for(const [oldName,newName] of maps) {if(newName==='上传导入变更记录') {await assert.rejects(connection.query('SELECT 1 FROM '+quote(newName)),e=>e.code==='ER_NO_SUCH_TABLE');continue} await connection.query('SELECT 1 FROM '+quote(newName)+' LIMIT 1');await assert.rejects(connection.query('SELECT 1 FROM '+quote(oldName)),e=>e.code==='ER_NO_SUCH_TABLE')}
          const [rows]=await connection.query('SELECT COUNT(*) n FROM `数据库迁移记录`');assert.equal(rows[0].n,migrationNames.length);await run(name)}
        finally {await connection.end()}
      })
    } finally {
      for(const name of schemas) await admin.query('DROP DATABASE '+quote(name))
      await admin.end()
    }
  })
