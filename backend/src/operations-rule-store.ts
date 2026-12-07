import { createHash } from 'node:crypto'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { config } from './config.js'
import { database } from './db.js'
import { RuleSettingsError } from './promotion-rule-config.js'
import { defaultOperationsRules, validateOperationsRules, type OperationsRuleConfig } from './operations-rule-config.js'

export async function readOperationsSettings(executor: Pick<PoolConnection, 'query'> = database) {
  let rows: RowDataPacket[]
  try {
    ;[rows] = await executor.query<RowDataPacket[]>('SELECT version, rules, CAST(updated_at AS CHAR) AS updatedAt FROM 运营规则设置 ORDER BY version DESC LIMIT 1')
  } catch (error) {
    if ((error as { code?: string }).code !== 'ER_NO_SUCH_TABLE') throw error
    rows = []
  }
  const row = rows[0]
  const rules = row ? validateOperationsRules(typeof row.rules === 'string' ? JSON.parse(row.rules) : row.rules) : structuredClone(defaultOperationsRules)
  return { version: row ? Number(row.version) : 0, rules, updatedAt: row?.updatedAt as string | undefined ?? null }
}

export async function saveOperationsSettings(version: number, rules: OperationsRuleConfig, userId: unknown) {
  const connection = await database.getConnection()
  const lockName = 'operations-rules:' + createHash('sha256').update(config.database.name).digest('hex').slice(0, 40)
  let locked = false, transaction = false
  try {
    const [locks] = await connection.query<RowDataPacket[]>('SELECT GET_LOCK(?, 0) AS acquired', [lockName])
    locked = Number(locks[0]?.acquired) === 1
    if (!locked) throw new RuleSettingsError(409, 'OPERATIONS_RULES_BUSY', '运营规则正在保存 请稍后重试')
    await connection.beginTransaction(); transaction = true
    const current = await readOperationsSettings(connection)
    if (current.version !== version) throw new RuleSettingsError(409, 'RULE_CONFLICT', '运营规则已被其他人修改 请保留当前输入并重新加载后重试')
    await connection.query('INSERT INTO 运营规则设置 (version,rules,updated_by) VALUES (?,?,?)', [version + 1, JSON.stringify(rules), userId])
    const saved = await readOperationsSettings(connection)
    await connection.commit(); transaction = false
    return saved
  } catch (error) {
    if (transaction) await connection.rollback()
    throw error
  } finally {
    try { if (locked) await connection.query('SELECT RELEASE_LOCK(?)', [lockName]) }
    finally { connection.release() }
  }
}
