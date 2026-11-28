import { readFile } from 'node:fs/promises'
import { readDiagnosisJobs } from '../dist/taobao-diagnosis-journal.js'

export async function migrateSummaryDiagnosis(connection) {
  for (const file of ['048_consolidate_summary_diagnosis.sql', '049_retire_diagnosis_tables.sql']) {
    const sql = await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8')
    for (const statement of sql.split(';').map(part => part.trim()).filter(Boolean)) await connection.query(statement)
  }
}

export const diagnosisJobs = connection => readDiagnosisJobs(connection)

export async function currentDiagnosis(connection, id, channel = 'crowd') {
  const field = channel === 'crowd' ? '人群诊断状态' : '关键词诊断状态'
  const [rows] = await connection.query(`SELECT \`${field}\` AS state FROM \`运营汇总表\` WHERE \`商品ID\`=?`, [id])
  const value = rows[0]?.state
  return value == null ? undefined : typeof value === 'string' ? JSON.parse(value) : value
}

export function withoutJournal(row) {
  if (!row) return row
  const { 诊断任务记录, 诊断更新时间, ...business } = row
  return business
}
