import { Router } from 'express'
import type { RowDataPacket } from 'mysql2/promise'
import { database } from '../db.js'
import { requireActiveUser } from '../middleware/require-active-user.js'
import { requireAdmin } from '../middleware/admin.js'
import { requireAllowedOrigin } from '../middleware/origin.js'
import { defaultPromotionRules, RuleSettingsError, ruleActions, ruleParameters, validatePromotionRules } from '../promotion-rule-config.js'
import { readPromotionSettings, requireRuleVersion } from '../promotion-rule-store.js'
import { acquireDiagnosisLock, appendDiagnosisJob, readDiagnosisJobs, releaseDiagnosisLock } from '../taobao-diagnosis-journal.js'
import { notifyOperationsImported } from '../taobao-source-events.js'
import { promotionRuleSource } from '../promotion-rule-source.js'
import { refreshTaobaoDashboard, taobaoCache } from '../taobao-cache.js'
import { validateOperationsRules } from '../operations-rule-config.js'
import { readOperationsSettings, saveOperationsSettings } from '../operations-rule-store.js'

const router = Router()
router.use(requireActiveUser)
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next() })
router.get('/operations', async (_req, res, next) => {
  try { res.json(await readOperationsSettings()) } catch (error) { next(error) }
})
router.put('/operations', requireAdmin, requireAllowedOrigin, async (req, res, next) => {
  try {
    if (!req.body || Object.keys(req.body).some(k => !['version', 'rules'].includes(k))) throw new RuleSettingsError(400, 'INVALID_RULES', '规则请求格式无效')
    const version = requireRuleVersion(req.body.version), rules = validateOperationsRules(req.body.rules)
    const saved = await saveOperationsSettings(version, rules, req.session.userId)
    let refreshed = true
    try { await refreshTaobaoDashboard() }
    catch (error) { refreshed = false; console.error('商品等级缓存刷新失败', error instanceof Error ? error.message : 'Unknown error') }
    res.json({ ...saved, refreshed })
  } catch (error) {
    if (error instanceof RuleSettingsError) { res.status(error.status).json({ error: { code: error.code, message: error.message } }); return }
    next(error)
  }
})
router.get('/', async (_req, res, next) => {
  try { res.json({ ...await readPromotionSettings(), parameters: ruleParameters, actions: ruleActions, defaults: defaultPromotionRules, source: promotionRuleSource }) } catch (error) { next(error) }
})
router.get('/status', async (_req, res, next) => {
  const connection = await database.getConnection()
  try {
    const settings = await readPromotionSettings(connection)
    const jobs = await readDiagnosisJobs(connection)
    const job = jobs.filter(j => j.rule_version === settings.version).at(-1)
    // Do not report completion while the gallery can still return its previous snapshot.
    if (job?.status === 'completed') await taobaoCache.refresh()
    res.json({ version: settings.version, status: job?.status ?? 'idle', pending: job ? ['pending', 'running', 'failed'].includes(job.status) && job.attempts < 3 : false })
  } catch (error) { next(error) } finally { connection.release() }
})
router.put('/', requireAdmin, requireAllowedOrigin, async (req, res, next) => {
  let connection: Awaited<ReturnType<typeof database.getConnection>> | undefined
  let locked = false, transaction = false, notify = false
  try {
    if (!req.body || Object.keys(req.body).some(k => !['version','rules'].includes(k))) throw new RuleSettingsError(400,'INVALID_RULES','规则请求格式无效')
    const version = requireRuleVersion(req.body.version), rules = validatePromotionRules(req.body.rules)
    connection = await database.getConnection()
    locked = await acquireDiagnosisLock(connection, 0)
    if (!locked) throw new RuleSettingsError(409, 'DIAGNOSIS_BUSY', '诊断或导入正在运行 请稍后重试')
    await connection.beginTransaction(); transaction = true
    const current = await readPromotionSettings(connection)
    if (current.version !== version) throw new RuleSettingsError(409, 'RULE_CONFLICT', '规则已被其他人修改 请保留当前输入并重新加载后重试')
    const jobs = await readDiagnosisJobs(connection)
    if (jobs.some(j => ['pending','running','failed'].includes(j.status) && j.attempts < 3)) throw new RuleSettingsError(409, 'DIAGNOSIS_BUSY', '还有未完成的诊断任务 请稍后重试')
    await connection.query('INSERT INTO 推广规则设置 (version,rules,updated_by) VALUES (?,?,?)', [version+1, JSON.stringify(rules),req.session.userId])
    const [counts] = await connection.query<RowDataPacket[]>('SELECT COUNT(*) AS count FROM `诊断数据`')
    const job = Number(counts[0]?.count) ? await appendDiagnosisJob(connection, undefined, 'regenerate', version+1) : undefined
    await connection.commit(); transaction = false
    const saved = await readPromotionSettings(connection)
    res.json({ ...saved, recalculating: Boolean(job) })
    notify = Boolean(job)
  } catch (error) {
    if (transaction) await connection?.rollback()
    if (error instanceof RuleSettingsError) { res.status(error.status).json({error:{code:error.code,message:error.message}}); return }
    next(error)
  } finally {
    try { if (locked && connection) await releaseDiagnosisLock(connection) }
    finally { connection?.release(); if (notify) notifyOperationsImported() }
  }
})
export default router
