import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createConnection } from 'mysql2/promise'
import { config } from '../dist/config.js'
import { database } from '../dist/db.js'
import { operationsDesignerRow, readOperationsDesignerSource, importOperationsDesigners } from '../dist/import-operations-designers.js'
import { onTaobaoSourceChanged } from '../dist/taobao-source-events.js'

after(async () => { await database.end() })
const snapshot = () => ({ baseToken: 'ShtTbpEyyaqfGmsinKqcSAUanbh', tableId: 'tblkaJgUIVPt3YZW', viewId: 'vewk0ylJor',
  metadata: { table: { id: 'tblkaJgUIVPt3YZW' }, fields: [{ id: 'id', name: '商品ID' }, { id: 'designer', name: '设计师' }] },
  viewFilter: { conditions: [], logic: 'and' },
  pages: [{ offset: 0, rev: 1, has_more: true, query_context: { record_scope: 'view_filtered_records', field_scope: 'selected_fields' },
    field_id_list: ['designer', 'id'], record_id_list: ['r1'], data: [['于琪', '001']] },
    { offset: 1, rev: 1, has_more: false, query_context: { record_scope: 'view_filtered_records', field_scope: 'selected_fields' },
      field_id_list: ['id', 'designer'], record_id_list: ['r2'], data: [['1', null]] }] })

test('designer cells preserve exact IDs and real names, missing values and multiple names', () => {
  assert.deepEqual(operationsDesignerRow(['001', ' 于琪 ']), ['001', '于琪'])
  assert.deepEqual(operationsDesignerRow(['1', ['于琪', '李明', '于琪']]), ['1', '于琪、李明'])
  for (const empty of [null, undefined, '', '  ', '\\N', []]) assert.deepEqual(operationsDesignerRow(['1', empty]), ['1', null])
  for (const row of [[1, '于琪'], ['0', '于琪'], ['1', { id: 'ou_id' }], ['1', ['于琪', { id: 'ou_id' }]], ['1', '名'.repeat(256)]]) {
    assert.throws(() => operationsDesignerRow(row))
  }
})

test('designer source requires the complete unfiltered total view, stable revision and conflict-free exact IDs', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'operations-designers-source-'))
  try {
    await writeFile(join(directory, 'source.json'), JSON.stringify(snapshot()))
    const source = await readOperationsDesignerSource(directory)
    assert.deepEqual(source.rows, [['001', '于琪'], ['1', null]])
    assert.equal(source.readRows, 2)
    for (const mutate of [
      value => { value.viewId = 'vewJbY0Hhu' },
      value => { value.viewFilter.conditions = [['商品ID', '==', '001']] },
      value => { value.pages.pop() },
      value => { value.pages[1].offset = 5 },
      value => { value.pages[1].rev++ },
      value => { value.pages[1].record_id_list[0] = 'r1' },
      value => { value.pages[1].data[0] = ['001', '冲突姓名'] },
      value => { value.pages[1].field_id_list.pop() },
    ]) {
      const invalid = snapshot(); mutate(invalid)
      await writeFile(join(directory, 'source.json'), JSON.stringify(invalid))
      await assert.rejects(readOperationsDesignerSource(directory))
    }
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('designer fill is previewable, fills matched blanks only, keeps other fields and rolls back failures', {
  skip: process.env.RUN_MYSQL_TAOBAO_TESTS !== '1',
}, async () => {
  const schema = 'operations_designers_test_' + randomUUID().replaceAll('-', '')
  assert.match(schema, /^operations_designers_test_[a-f0-9]{32}$/)
  const c = await createConnection({ host: config.database.host, port: config.database.port, user: config.database.user, password: config.database.password })
  let created = false, notifications = 0
  const stop = onTaobaoSourceChanged(() => { notifications++ })
  try {
    await c.query('CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci'); created = true
    await c.query('USE `' + schema + '`')
    for (const name of ['085_create_operations_product_info.sql', '087_add_operations_product_designer.sql', '088_add_operations_product_cooperation_level.sql']) await c.query(await readFile(new URL('../migrations/' + name, import.meta.url), 'utf8'))
    await c.query('INSERT INTO `运营商品信息` (`商品ID`,`货号`,`一口价`,`设计师`) VALUES ?', [[['001', '000A', 0, null], ['1', 'SAME', 199, '原负责人'], ['2', 'EMPTY', 29, null], ['3', 'UNRELATED', 30, '不变'], ['5', 'ROLLBACK', 50, null]]])
    await c.query("UPDATE `运营商品信息` SET `合作级别`='次推' WHERE `商品ID`='001'")
    const read = async () => (await c.query('SELECT * FROM `运营商品信息` ORDER BY `商品ID`'))[0]
    const before = await read(), source = { rows: [['001', '于琪'], ['1', '不覆盖'], ['2', null], ['999', '未登记']], readRows: 4, revision: 1, duplicates: 0 }
    const preview = await importOperationsDesigners(source, false, c)
    assert.equal(preview.updatedRows, 1); assert.equal(preview.matchedProducts, 3)
    assert.deepEqual(preview.unmatchedIds, ['999'])
    assert.deepEqual(await read(), before); assert.equal(notifications, 0)
    const receipt = await importOperationsDesigners(source, true, c)
    assert.equal(receipt.updatedRows, 1); assert.equal(receipt.mismatchRows, 0); assert.equal(notifications, 1)
    const after = await read()
    assert.equal(after.find(row => row['商品ID'] === '001')['设计师'], '于琪')
    assert.equal(after.find(row => row['商品ID'] === '001')['合作级别'], '次推', 'designer fill preserves cooperation level')
    assert.equal(after.find(row => row['商品ID'] === '1')['设计师'], '原负责人')
    assert.equal(after.find(row => row['商品ID'] === '2')['设计师'], null)
    assert.deepEqual(after.map(({ 设计师, ...row }) => row), before.map(({ 设计师, ...row }) => row))
    assert.equal((await importOperationsDesigners(source, true, c)).updatedRows, 0)
    assert.equal(notifications, 1)
    const commit = c.commit.bind(c)
    c.commit = async () => { throw new Error('simulated commit failure') }
    try { await assert.rejects(importOperationsDesigners({ ...source, rows: [['5', '回滚姓名']] }, true, c), /simulated commit failure/) }
    finally { c.commit = commit }
    assert.deepEqual(await read(), after); assert.equal(notifications, 1)
  } finally {
    stop()
    if (created) await c.query('DROP DATABASE `' + schema + '`')
    await c.end()
  }
})
