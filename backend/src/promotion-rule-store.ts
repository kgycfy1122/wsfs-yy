import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { database } from './db.js'
import { defaultPromotionRules, RuleSettingsError, validatePromotionRules, type PromotionRuleConfig } from './promotion-rule-config.js'

export async function readPromotionSettings(executor: Pick<PoolConnection, 'query'> = database, version?: number) {
  let rows: RowDataPacket[]
  try {
    ;[rows] = await executor.query<RowDataPacket[]>(`SELECT version, rules, CAST(updated_at AS CHAR) AS updatedAt FROM 推广规则设置 ${version === undefined ? 'ORDER BY version DESC LIMIT 1' : 'WHERE version = ?'}`, version === undefined ? [] : [version])
  } catch (error) {
    if ((error as { code?: string }).code !== 'ER_NO_SUCH_TABLE' || version) throw error
    rows = [] // Older databases keep the existing defaults until the migration is installed.
  }
  const row = rows[0]
  if (!row && version) throw new Error('诊断任务对应的规则版本不存在')
  const rules: PromotionRuleConfig = row ? validatePromotionRules(typeof row.rules === 'string' ? JSON.parse(row.rules) : row.rules) : structuredClone(defaultPromotionRules)
  return { version: row ? Number(row.version) : 0, rules, updatedAt: row?.updatedAt as string | undefined ?? null }
}

export function requireRuleVersion(version: unknown): number {
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0 || version >= 4294967295) throw new RuleSettingsError(400, 'INVALID_RULE_VERSION', '规则版本无效')
  return version
}
