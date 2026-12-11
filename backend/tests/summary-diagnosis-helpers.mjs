import { readTestMigration } from './current-schema-helpers.mjs'
import { readFile } from 'node:fs/promises'
import { readDiagnosisJobs } from '../dist/taobao-diagnosis-journal.js'
import { database } from '../dist/db.js'

export async function migrateSummaryDiagnosis(connection) {
  const target = typeof connection.getConnection === 'function' ? await connection.getConnection() : connection
  try {
    await target.query(await readTestMigration(new URL('../migrations/085_create_operations_product_info.sql', import.meta.url)))
    const [designerColumns] = await target.query("SHOW COLUMNS FROM `运营商品信息` LIKE '设计师'")
    if (!designerColumns.length) await target.query(await readTestMigration(new URL('../migrations/087_add_operations_product_designer.sql', import.meta.url)))
    const [cooperationColumns] = await target.query("SHOW COLUMNS FROM `运营商品信息` LIKE '合作级别'")
    if (!cooperationColumns.length) await target.query(await readTestMigration(new URL('../migrations/088_add_operations_product_cooperation_level.sql', import.meta.url)))
    await target.query('CREATE TABLE IF NOT EXISTS `库存下单批次` (id INT PRIMARY KEY,revision BIGINT NOT NULL)')
    await target.query('INSERT IGNORE INTO `库存下单批次` VALUES (1,0)')
    for (const file of ['048_consolidate_summary_diagnosis.sql', '049_retire_diagnosis_tables.sql', '076_separate_diagnosis_queue_metadata.sql']) {
      const sql = await readTestMigration(new URL('../migrations/' + file, import.meta.url), 'utf8')
      for (const statement of sql.split(';').map(part => part.trim()).filter(Boolean)) await target.query(statement)
    }
    const [legacyCooperation] = await target.query("SHOW COLUMNS FROM `诊断数据` LIKE '合作等级'")
    if (legacyCooperation.length) await target.query(await readTestMigration(new URL('../migrations/089_drop_diagnosis_cooperation_level.sql', import.meta.url)))
  } finally { if (target !== connection) target.release() }
}

export const diagnosisJobs = connection => readDiagnosisJobs(connection)

// Metadata fixtures now target the maintained registry, not the retired product-image importer.
export async function importDiagnosisTestInformation(parsed) {
  const rows = parsed.rows.filter(row => row.productId).map(row => [row.productId, row.arrivalDate ?? null,
    row.taobaoCategory ?? row.productCategory ?? null, row.season ?? null])
  if (rows.length) await database.query(`INSERT INTO \`运营商品信息\` (\`商品ID\`,\`上新日期\`,\`淘宝类目\`,\`季节\`) VALUES ?
    ON DUPLICATE KEY UPDATE \`上新日期\`=VALUES(\`上新日期\`),\`淘宝类目\`=VALUES(\`淘宝类目\`),\`季节\`=VALUES(\`季节\`)`, [rows])
  return { table: '运营商品信息', rows: rows.length }
}

export async function currentDiagnosis(connection, id, channel = 'crowd') {
  const field = channel === 'crowd' ? '人群诊断状态' : '关键词诊断状态'
  const [rows] = await connection.query(`SELECT \`${field}\` AS state FROM \`诊断数据\` WHERE \`商品ID\`=?`, [id])
  const value = rows[0]?.state
  return value == null ? undefined : typeof value === 'string' ? JSON.parse(value) : value
}

export function withoutJournal(row) {
  if (!row) return row
  const { 诊断任务记录, 诊断任务队列, 诊断更新时间, ...business } = row
  return business
}
