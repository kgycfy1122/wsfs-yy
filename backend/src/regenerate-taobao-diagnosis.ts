import { randomUUID } from 'node:crypto'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { config } from './config.js'
import { database } from './db.js'
import { redisClient } from './redis.js'
import { regenerateDiagnoses } from './taobao-diagnosis-store.js'
import { refreshTaobaoDashboard } from './taobao-cache.js'

const quote = (value: string) => '`' + value.replaceAll('`', '``') + '`'

async function sourceFingerprints(connection: PoolConnection) {
  const result: Record<string, unknown> = {}
  for (const table of ['运营主表', '商品主图表', '推广表']) {
    const [columns] = await connection.query<RowDataPacket[]>(`SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`, [table])
    if (!columns.length) throw new Error(`缺少业务表：${table}`)
    const [rows] = await connection.query<RowDataPacket[]>(`SELECT COUNT(*) AS row_count,
      CAST(MAX(\`更新时间\`) AS CHAR) AS updated_at,
      CAST(BIT_XOR(CRC32(JSON_ARRAY(${columns.map(column => quote(String(column.name))).join(', ')}))) AS CHAR) AS checksum
      FROM ${quote(table)}`)
    result[table] = rows[0]
  }
  return result
}

async function main() {
  if (process.argv[2] !== '--apply') throw new Error('显式重新生成请使用 --apply；该命令会备份并替换当前诊断结果')
  const directory = resolve(config.uploadDirectory, '.diagnosis-regeneration', randomUUID())
  let before: RowDataPacket[] = [], fingerprints: Record<string, unknown> = {}
  const task = await regenerateDiagnoses(async connection => {
    const [rows] = await connection.query<RowDataPacket[]>('SELECT * FROM `运营汇总表` ORDER BY `商品ID`')
    before = rows
    fingerprints = await sourceFingerprints(connection)
    await mkdir(directory, { recursive: true })
    const backup = JSON.stringify({ createdAt: new Date().toISOString(), fingerprints, rows })
    const path = resolve(directory, 'before.json')
    await writeFile(path, backup, { encoding: 'utf8', flag: 'wx' })
    if (await readFile(path, 'utf8') !== backup) throw new Error('诊断备份回读不一致，未运行重新生成')
    console.log(JSON.stringify({ backup: path, products: rows.length, status: 'backup-verified' }))
  })
  const connection = await database.getConnection()
  let after: RowDataPacket[]
  try {
    const [rows] = await connection.query<RowDataPacket[]>('SELECT * FROM `运营汇总表` ORDER BY `商品ID`')
    after = rows
    const sourceUnchanged = JSON.stringify(fingerprints) === JSON.stringify(await sourceFingerprints(connection))
    const oldById = new Map(before.map(row => [String(row['商品ID']), row]))
    const changed = (field: string) => rows.filter(row => JSON.stringify(row[field]) !== JSON.stringify(oldById.get(String(row['商品ID']))?.[field])).length
    const present = (field: string) => rows.filter(row => row[field] != null).length
    const receipt = { ...task, sourceUnchanged, productCountUnchanged: rows.length === before.length,
      changed: Object.fromEntries(['人群诊断', '关键词诊断', '人群调整', '关键词调整', '人群钱袋调整', '关键词钱袋调整',
        '人群计划', '关键词计划', '人群钱袋', '关键词钱袋', '合作等级', '人群入袋日期', '关键词入袋日期',
        '人群诊断日', '关键词诊断日', '人群下次诊断日期', '关键词下次诊断日期'].map(field => [field, changed(field)])),
      reports: { crowd: present('人群诊断'), keyword: present('关键词诊断') },
      examples: rows.filter(row => ['979646520398', '1087470800545'].includes(String(row['商品ID'])))
        .map(row => ({ id: row['商品ID'], crowd: row['人群诊断'], keyword: row['关键词诊断'] })) }
    await writeFile(resolve(directory, 'after.json'), JSON.stringify(rows), { encoding: 'utf8', flag: 'wx' })
    await writeFile(resolve(directory, 'receipt.json'), JSON.stringify(receipt, null, 2), { encoding: 'utf8', flag: 'wx' })
    console.log(JSON.stringify({ directory, ...receipt }))
    if (!sourceUnchanged || !receipt.productCountUnchanged) throw new Error('重新生成前后源数据发生变化，请检查回执')
  } finally { connection.release() }
  await redisClient.connect()
  const dashboard = await refreshTaobaoDashboard()
  const expected = new Map(after.map(row => [String(row['商品ID']), row]))
  const mismatches = dashboard.products.filter(product => {
    const row = expected.get(product.id)
    return product.crowdDiagnosis !== (row?.['人群诊断'] ?? null) || product.keywordDiagnosis !== (row?.['关键词诊断'] ?? null)
  })
  if (mismatches.length || dashboard.products.length !== after.length) throw new Error('看板缓存与重新生成后的诊断结果不一致')
  console.log(JSON.stringify({ status: 'cache-verified', products: dashboard.products.length, statisticsDate: dashboard.statisticsDate }))
}

try { await main() }
catch (error) { console.error(error instanceof Error ? error.message : 'Diagnosis regeneration failed'); process.exitCode = 1 }
finally {
  if (redisClient.isOpen) await redisClient.quit()
  await database.end()
}
