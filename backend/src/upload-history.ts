import { createHash, randomUUID } from 'node:crypto'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { database } from './db.js'
import { redisClient } from './redis.js'
import { notifyTaobaoSourceChanged } from './taobao-source-events.js'
import { invalidateUploadDiagnoses } from './taobao-diagnosis-store.js'
import { acquireDiagnosisLock, releaseDiagnosisLock } from './taobao-diagnosis-journal.js'
import { discardUploadedFile, isUploadKind, UploadValidationError, validateUploadName, type UploadKind, type UploadReceipt } from './uploads.js'

const promotionFields = ['日期', '场景名字', '计划名字', '商品ID', '花费', '平均点击花费', '加购成本', '投入产出比', '加购率', '总购物车数', '直接购物车数', '点击率', '点击量', '点击转化率', '总成交笔数', '直接成交笔数', '总成交金额', '成交新客占比', '成交新客数', '成交人数', '展现量', '直接成交金额']
const imageFields = ['商品ID', '上新日期', '产品类目', '淘宝类目', '一口价', '季节', '主图']
const operationsFields = ['统计日期', '商品ID', '商品名称', '货号', '商品状态', '商品访客数', '商品浏览量', '商品收藏人数', '商品加购件数', '商品加购人数', '下单买家数', '下单件数', '下单金额', '下单转化率', '支付买家数', '支付件数', '支付金额', '商品支付转化率', '支付新买家数', '支付老买家数', '老买家支付金额', '访客平均价值', '成功退款金额', '年累计支付金额', '月累计支付金额', '月累计支付件数']
const quote = (name: string) => '`' + name + '`'
const stopKey = (id: string) => `operations:uploads:stop:${id}`
const stopVersionKey = (owner: string) => `operations:uploads:stop-version:${owner}`
const localStops = new Set<string>()

interface ImportRow extends RowDataPacket {
  id: string
  user_id: string
  kind: UploadKind
  original_name: string
  status: string
  file_id: string | null
  processed_rows: number
  total_rows: number
  reverted_rows: number
  protected_rows: number
}
interface Snapshot { values: Array<string | null>, updated: string }
interface Change extends RowDataPacket {
  change_id: string
  kind: 'promotion' | 'product-images' | 'operations'
  record_key: string
  before_state: Snapshot | string | null
  after_state: Snapshot | string
}
const snapshot = (value: Snapshot | string): Snapshot => typeof value === 'string' ? JSON.parse(value) as Snapshot : value
const sameSnapshot = (left: Snapshot, right: Snapshot) => left.updated === right.updated && JSON.stringify(left.values) === JSON.stringify(right.values)
const publicImport = (row: ImportRow) => ({ id: row.id, kind: row.kind, originalName: row.original_name, status: row.status, processedRows: row.processed_rows, totalRows: row.total_rows, revertedRows: row.reverted_rows, protectedRows: row.protected_rows })
const validateId = (id: string) => {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)) throw new UploadValidationError('上传记录不存在。')
}

export async function getUploadImport(id: string, owner: string) {
  validateId(id)
  const [rows] = await database.execute<ImportRow[]>('SELECT * FROM upload_imports WHERE id = ? AND user_id = ?', [id, owner])
  if (!rows[0]) throw new UploadValidationError('上传记录不存在。')
  return rows[0]
}

export async function getUploadHistory(owner: string) {
  const [last] = await database.execute<ImportRow[]>("SELECT * FROM upload_imports WHERE user_id = ? AND status IN ('completed', 'stopped') ORDER BY sequence_number DESC LIMIT 1", [owner])
  const [running] = await database.execute<ImportRow[]>("SELECT * FROM upload_imports WHERE user_id = ? AND status IN ('uploading', 'receiving', 'processing', 'stopping') ORDER BY sequence_number", [owner])
  return {
    lastUpload: last[0] ? publicImport(last[0]) : null,
    activeUploads: running.map(publicImport),
  }
}

export async function createUploadImport(owner: string, kind: unknown, originalName: unknown) {
  if (!isUploadKind(kind) || typeof originalName !== 'string') throw new UploadValidationError('请选择有效的上传类型和文件。')
  validateUploadName(originalName)
  const id = randomUUID()
  await database.execute('INSERT INTO upload_imports (id, user_id, kind, original_name) VALUES (?, ?, ?, ?)', [id, owner, kind, originalName])
  return publicImport(await getUploadImport(id, owner))
}

export async function stopUploadImports(owner: string, onlyId?: string) {
  if (onlyId) await getUploadImport(onlyId, owner)
  else {
    await redisClient.incr(stopVersionKey(owner))
    await redisClient.expire(stopVersionKey(owner), 86400)
  }
  const [rows] = await database.execute<ImportRow[]>(`SELECT * FROM upload_imports WHERE user_id = ? AND status IN ('uploading', 'receiving', 'processing', 'stopping')${onlyId ? ' AND id = ?' : ''}`, onlyId ? [owner, onlyId] : [owner])
  for (const row of rows) {
    localStops.add(row.id)
    await redisClient.set(stopKey(row.id), '1', { EX: 86400 })
    await database.execute("UPDATE upload_imports SET stop_requested = TRUE, finished_at = IF(status IN ('uploading', 'receiving'), CURRENT_TIMESTAMP(3), finished_at), status = IF(status IN ('uploading', 'receiving'), 'stopped', 'stopping') WHERE id = ? AND status IN ('uploading', 'receiving', 'processing', 'stopping')", [row.id])
  }
  const uploads = await Promise.all(rows.map(async (row) => {
    const current = await getUploadImport(row.id, owner)
    if (!['processing', 'stopping'].includes(current.status)) localStops.delete(row.id)
    return publicImport(current)
  }))
  return { ...await getUploadHistory(owner), uploads }
}

export interface UploadImportControl {
  id: string
  disconnect: () => void
  shouldStop: () => Promise<boolean>
  fail: () => Promise<void>
  finish: (connection: PoolConnection, processed: number, total: number, stopped: boolean) => Promise<void>
}

export const uploadStopVersion = (owner: string) => redisClient.get(stopVersionKey(owner))

function makeControl(row: ImportRow): UploadImportControl {
  let disconnected = false
  return {
    id: row.id,
    disconnect: () => { disconnected = true },
    shouldStop: async () => disconnected || localStops.has(row.id) || await redisClient.get(stopKey(row.id)) === '1',
    fail: async () => {
      const previous = row.status === 'completed' || row.status === 'stopped' ? row.status : 'failed'
      await database.execute("UPDATE upload_imports SET status = IF(stop_requested OR ?, 'stopped', ?), finished_at = CURRENT_TIMESTAMP(3) WHERE id = ? AND status IN ('uploading', 'receiving', 'processing', 'stopping')", [disconnected || localStops.has(row.id), previous, row.id])
      localStops.delete(row.id)
    },
    finish: async (connection, processed, total, stopped) => {
      await connection.execute('UPDATE upload_imports SET status = ?, processed_rows = ?, total_rows = GREATEST(total_rows, ?), finished_at = CURRENT_TIMESTAMP(3) WHERE id = ?', [stopped || row.status === 'stopped' ? 'stopped' : 'completed', row.processed_rows + processed, row.processed_rows + total, row.id])
      localStops.delete(row.id)
    },
  }
}

export async function claimUploadImport(id: string, owner: string, kind: string, name: string) {
  const row = await getUploadImport(id, owner)
  if (row.kind !== kind || row.original_name !== name || !['uploading', 'stopped'].includes(row.status)) throw new UploadValidationError('上传记录与文件不匹配，或本次上传已经结束。')
  if (row.status === 'stopped' && (row.file_id || row.processed_rows)) throw new UploadValidationError('这次上传已经停止，请重新选择文件。')
  if (row.status === 'uploading') {
    const [claimed] = await database.execute<import('mysql2').ResultSetHeader>("UPDATE upload_imports SET status = 'receiving' WHERE id = ? AND status = 'uploading'", [id])
    if (!claimed.affectedRows) throw new UploadValidationError('本次上传已开始处理或已经停止。')
  }
  return { row, control: makeControl(row) }
}

export async function beginUploadImport(id: string, owner: string, file: UploadReceipt) {
  const row = await getUploadImport(id, owner)
  if (row.status === 'stopped' || row.status === 'stopping') {
    await database.execute('UPDATE upload_imports SET file_id = COALESCE(file_id, ?) WHERE id = ?', [file.id, id])
    return false
  }
  if (row.status !== 'receiving') throw new UploadValidationError('本次上传已经处理，请勿重复提交。')
  const [result] = await database.execute<import('mysql2').ResultSetHeader>("UPDATE upload_imports SET status = 'processing', file_id = ? WHERE id = ? AND status = 'receiving'", [file.id, id])
  return result.affectedRows === 1
}

export async function archivedImportControl(fileId: string, owner: string) {
  const [rows] = await database.execute<ImportRow[]>('SELECT * FROM upload_imports WHERE file_id = ? AND user_id = ? LIMIT 1', [fileId, owner])
  const row = rows[0]
  if (!row) return undefined
  if (row.status !== 'completed' && row.status !== 'stopped') throw new UploadValidationError('这次上传正在处理或已经撤回。')
  localStops.delete(row.id)
  await redisClient.del(stopKey(row.id))
  const [result] = await database.execute<import('mysql2').ResultSetHeader>("UPDATE upload_imports SET status = 'processing', stop_requested = FALSE WHERE id = ? AND status IN ('completed', 'stopped')", [row.id])
  if (!result.affectedRows) throw new UploadValidationError('这次上传正在处理或已经撤回。')
  return makeControl(row)
}

const projection = (fields: string[]) => fields.map((field, index) => `CAST(${quote(field)} AS CHAR) AS v${index}`).join(', ') + ", DATE_FORMAT(`更新时间`, '%Y-%m-%d %H:%i:%s.%f') AS updated"
const fromRow = (row: RowDataPacket, fields: string[]): Snapshot => ({ values: fields.map((_field, i) => row[`v${i}`] as string | null), updated: String(row.updated) })
export const operationsKey = (values: Array<string | null>) => createHash('sha256').update(JSON.stringify([values[1], values[0]])).digest('hex')

async function saveChanges(connection: PoolConnection, id: string, kind: string, changes: Array<{ key: string, before: Snapshot | null, after: Snapshot }>) {
  if (!changes.length) return
  await connection.query('INSERT INTO upload_import_changes (import_id, kind, record_key, before_state, after_state) VALUES ? ON DUPLICATE KEY UPDATE after_state = VALUES(after_state)', [changes.map((change) => [id, kind, change.key, change.before === null ? null : JSON.stringify(change.before), JSON.stringify(change.after)])])
}

export async function imageSnapshots(connection: PoolConnection, ids: string[]) {
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT ${projection(imageFields)} FROM \`商品主图表\` WHERE \`商品ID\` IN (?) FOR UPDATE`, [ids])
  return new Map(rows.map((row) => [String(row.v0), fromRow(row, imageFields)]))
}

export async function auditImages(connection: PoolConnection, control: UploadImportControl, ids: string[], before: Map<string, Snapshot>) {
  const after = await imageSnapshots(connection, ids)
  await saveChanges(connection, control.id, 'product-images', [...after].map(([key, state]) => ({ key, before: before.get(key) ?? null, after: state })))
}

export async function auditPromotion(connection: PoolConnection, control: UploadImportControl, values: Array<Array<string | null>>) {
  const keys = values.map((row) => [row[3], row[0], row[1], row[2]])
  const expected = new Set(values.map((row) => JSON.stringify(row)))
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT CAST(\`记录ID\` AS CHAR) AS record_key, \`上传批次ID\` AS import_id, ${projection(promotionFields)} FROM \`推广表\` WHERE (\`商品ID\`, \`日期\`, \`场景名字\`, \`计划名字\`) IN (?) FOR UPDATE`, [keys])
  await saveChanges(connection, control.id, 'promotion', rows.flatMap((row) => {
    const after = fromRow(row, promotionFields)
    return expected.has(JSON.stringify(after.values)) ? [{ key: String(row.record_key), before: row.import_id === control.id ? null : after, after }] : []
  }))
}

export async function promotionSnapshots(connection: PoolConnection, values: Array<Array<string | null>>) {
  const keys = values.map((row) => [row[3], row[0], row[1], row[2]])
  if (!keys.length) return []
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT ${projection(promotionFields)} FROM \`推广表\` WHERE (\`商品ID\`, \`日期\`, \`场景名字\`, \`计划名字\`) IN (?) FOR UPDATE`, [keys])
  return rows.map((row) => fromRow(row, promotionFields).values)
}

export async function operationSnapshots(connection: PoolConnection, values: Array<Array<string | null>>) {
  const keys = values.map((row) => [row[1], row[0]])
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT ${projection(operationsFields)} FROM \`运营主表\` WHERE (\`商品ID\`, \`统计日期\`) IN (?) FOR UPDATE`, [keys])
  return new Map(rows.map((row) => {
    const state = fromRow(row, operationsFields)
    return [operationsKey(state.values), state]
  }))
}

export async function auditOperations(connection: PoolConnection, control: UploadImportControl, values: Array<Array<string | null>>, before: Map<string, Snapshot>) {
  const after = await operationSnapshots(connection, values)
  await saveChanges(connection, control.id, 'operations', [...after].map(([key, state]) => ({ key, before: before.get(key) ?? null, after: state })))
}

export async function finishArchivedUpload(control: UploadImportControl) {
  const connection = await database.getConnection()
  try {
    await connection.beginTransaction()
    const stopped = await control.shouldStop()
    await control.finish(connection, 0, 0, stopped)
    await connection.commit()
    return stopped
  } catch (error) { await connection.rollback(); throw error } finally { connection.release() }
}

export async function undoUploadImport(id: string, owner: string) {
  const existing = await getUploadImport(id, owner)
  const connection = await database.getConnection()
  let receipt: UploadReceipt | undefined
  let dataChanged = false
  let locked = false
  try {
    if (existing.kind === 'operations') {
      locked = await acquireDiagnosisLock(connection)
      if (!locked) throw new UploadValidationError('诊断数据正在处理，请稍后重新撤回。')
    }
    await connection.beginTransaction()
    const [jobs] = await connection.execute<ImportRow[]>('SELECT * FROM upload_imports WHERE id = ? AND user_id = ? FOR UPDATE', [id, owner])
    const job = jobs[0]!
    if (!['completed', 'stopped', 'reverted'].includes(job.status)) throw new UploadValidationError('请先停止正在进行的上传，再撤回。')
    if (job.status !== 'reverted') {
      const [running] = await connection.execute<ImportRow[]>("SELECT * FROM upload_imports WHERE user_id = ? AND status IN ('uploading', 'receiving', 'processing', 'stopping') LIMIT 1 FOR UPDATE", [owner])
      if (running.length) throw new UploadValidationError('请先停止正在进行的上传，再撤回。')
      const [latest] = await connection.execute<ImportRow[]>("SELECT * FROM upload_imports WHERE user_id = ? AND status IN ('completed', 'stopped') ORDER BY sequence_number DESC LIMIT 1 FOR UPDATE", [owner])
      if (latest[0]?.id !== id) throw new UploadValidationError('只能撤回上一次上传，请刷新后重试。')
      let removed = 0, protectedRows = 0, offset = 0
      for (;;) {
        const [changes] = await connection.execute<Change[]>('SELECT * FROM upload_import_changes WHERE import_id = ? ORDER BY change_id LIMIT 250 OFFSET ? FOR UPDATE', [id, offset])
        if (!changes.length) break
        for (const kind of ['promotion', 'product-images', 'operations'] as const) {
          const group = changes.filter((change) => change.kind === kind)
          if (!group.length) continue
          const fields = kind === 'promotion' ? promotionFields : kind === 'product-images' ? imageFields : operationsFields
          const table = kind === 'promotion' ? '推广表' : kind === 'product-images' ? '商品主图表' : '运营主表'
          const key = kind === 'promotion' ? '记录ID' : kind === 'product-images' ? '商品ID' : null
          const keys = group.map((change) => change.record_key)
          let currentByKey: Map<string, Snapshot>
          if (kind === 'operations') {
            const pairs = group.map((change) => {
              const after = snapshot(change.after_state)
              return [after.values[1], after.values[0]]
            })
            const [current] = await connection.query<RowDataPacket[]>(`SELECT ${projection(fields)} FROM ${quote(table)} WHERE (\`商品ID\`, \`统计日期\`) IN (?) FOR UPDATE`, [pairs])
            currentByKey = new Map(current.map((row) => {
              const state = fromRow(row, fields)
              return [operationsKey(state.values), state]
            }))
          } else {
            const [current] = await connection.query<RowDataPacket[]>(`SELECT CAST(${quote(key!)} AS CHAR) AS record_key, ${projection(fields)} FROM ${quote(table)} WHERE ${quote(key!)} IN (?) FOR UPDATE`, [keys])
            currentByKey = new Map(current.map((row) => [String(row.record_key), fromRow(row, fields)]))
          }
          const [usage] = await connection.query<RowDataPacket[]>("SELECT c.record_key, CAST(c.change_id AS CHAR) AS change_id FROM upload_import_changes c JOIN upload_imports u ON u.id = c.import_id WHERE c.kind = ? AND c.record_key IN (?) AND c.import_id <> ? AND u.status NOT IN ('reverted', 'failed') FOR SHARE", [kind, keys, id])
          const laterUse = new Map<string, bigint>()
          for (const use of usage) {
            const order = BigInt(String(use.change_id)), recordKey = String(use.record_key)
            if (order > (laterUse.get(recordKey) ?? 0n)) laterUse.set(recordKey, order)
          }
          const deleteKeys: string[] = []
          const deleteOperations: Array<[string | null, string | null]> = []
          for (const change of group) {
            const before = change.before_state === null ? null : snapshot(change.before_state)
            const after = snapshot(change.after_state)
            if (before && sameSnapshot(before, after)) continue
            const state = currentByKey.get(change.record_key)
            if (!state) { if (before) protectedRows++; continue }
            if ((laterUse.get(change.record_key) ?? 0n) > BigInt(change.change_id) || !sameSnapshot(state, after)) { protectedRows++; continue }
            if (before === null) {
              if (kind === 'operations') deleteOperations.push([after.values[1], after.values[0]])
              else deleteKeys.push(change.record_key)
            } else if (kind === 'operations') {
              await connection.execute(`UPDATE ${quote(table)} SET ${fields.map((field) => `${quote(field)} = ?`).join(', ')}, \`更新时间\` = ? WHERE \`商品ID\` = ? AND \`统计日期\` = ?`, [...before.values, before.updated, before.values[1], before.values[0]])
            } else {
              await connection.execute(`UPDATE ${quote(table)} SET ${fields.map((field) => `${quote(field)} = ?`).join(', ')}, \`更新时间\` = ? WHERE ${quote(key!)} = ?`, [...before.values, before.updated, change.record_key])
            }
            removed++
          }
          if (deleteKeys.length) await connection.query(`DELETE FROM ${quote(table)} WHERE ${quote(key!)} IN (?)`, [deleteKeys])
          for (const [productId, date] of deleteOperations) await connection.execute('DELETE FROM `运营主表` WHERE `商品ID` = ? AND `统计日期` = ?', [productId, date])
        }
        offset += changes.length
      }
      await connection.execute("UPDATE upload_imports SET status = 'reverted', reverted_rows = ?, protected_rows = ?, finished_at = CURRENT_TIMESTAMP(3) WHERE id = ?", [removed, protectedRows, id])
      job.status = 'reverted'; job.reverted_rows = removed; job.protected_rows = protectedRows
      dataChanged = removed > 0
      if (dataChanged && job.kind === 'operations') await invalidateUploadDiagnoses(connection, id)
    }
    if (job.file_id) receipt = { id: job.file_id, kind: job.kind, originalName: job.original_name, size: 0, uploadedAt: '' }
    await connection.commit()
    if (dataChanged) notifyTaobaoSourceChanged()
    if (receipt) await discardUploadedFile(receipt).catch((error: unknown) => console.error('Upload archive cleanup failed:', error instanceof Error ? error.message : 'Unknown error'))
    return publicImport(job)
  } catch (error) { await connection.rollback(); throw error } finally {
    if (locked) await releaseDiagnosisLock(connection).catch(() => {})
    connection.release()
  }
}

export const uploadImportView = publicImport
