import type { RowDataPacket } from 'mysql2/promise'
import { freemem } from 'node:os'
import { config } from './config.js'
import { database } from './db.js'

export async function configureDatabasePerformance(executor = database, freeBytes = freemem) {
  const targets = [
    ['innodb_buffer_pool_size', config.database.bufferPoolMb],
    ['innodb_log_buffer_size', config.database.logBufferMb],
    ['innodb_redo_log_capacity', config.database.redoLogMb],
  ] as const
  const enabled = targets.filter(([, mb]) => mb > 0)
  if (!enabled.length) return
  const [rows] = await executor.query<RowDataPacket[]>('SHOW GLOBAL VARIABLES WHERE Variable_name IN (?)', [enabled.map(([name]) => name)])
  const current = new Map(rows.map(row => [String(row.Variable_name), Number(row.Value)]))
  const memoryGrowth = enabled.reduce((sum, [name, mb]) => name === 'innodb_redo_log_capacity' ? sum : sum + Math.max(0, mb * 1048576 - (current.get(name) ?? 0)), 0)
  if (memoryGrowth > 0 && freeBytes() - memoryGrowth < 768 * 1048576) throw new Error('Insufficient free RAM for configured database buffers')
  for (const [name, mb] of enabled) {
    if (!current.has(name)) throw new Error('Database does not support ' + name)
    if (current.get(name)! < mb * 1048576) await executor.query('SET GLOBAL ' + name + ' = ?', [mb * 1048576])
  }
}
