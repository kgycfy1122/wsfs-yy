import express, { Router, type ErrorRequestHandler } from 'express'
import { join } from 'node:path'
import { config } from '../config.js'
import { requireActiveUser } from '../middleware/require-active-user.js'
import { requireAllowedOrigin } from '../middleware/origin.js'
import { createPlan, deletePlan, listPlans, parseColumnFills, parsePlan, PlanningError, seasons, updatePlan, updatePlans } from '../enterprise-planning.js'
import { importPlanningFile, parsePlanningFile } from '../planning-file-import.js'
import { UploadValidationError, validateUploadContent, validateUploadName } from '../uploads.js'

const router = Router()
router.use(requireActiveUser)
router.use((_request, response, next) => { response.setHeader('Cache-Control', 'no-store'); next() })

router.post('/import', requireAllowedOrigin, (request, response, next) => {
  if (!request.is('application/octet-stream')) {
    response.status(415).json({ error: { code: 'INVALID_CONTENT_TYPE', message: '请选择 Excel 或 CSV 文件上传' } }); return
  }
  try { validateUploadName(decodeURIComponent(request.get('X-File-Name') || '')); next() }
  catch { response.status(400).json({ error: { code: 'INVALID_FILE', message: '请选择 CSV、XLS 或 XLSX 文件' } }) }
}, express.raw({ type: 'application/octet-stream', limit: config.uploadMaxBytes, inflate: false }), async (request, response, next) => {
  try {
    if (!Buffer.isBuffer(request.body)) throw new UploadValidationError('未收到文件内容 请重新选择文件')
    const name = decodeURIComponent(request.get('X-File-Name') || '')
    validateUploadContent(request.body, validateUploadName(name))
    const parsed = parsePlanningFile(request.body, name)
    response.status(201).json(await importPlanningFile(parsed))
  } catch (error) { next(error) }
})

router.get('/attachments/:filename', (request, response, next) => {
  const filename = String(request.params.filename)
  if (!/^[a-f0-9]{64}\.png$/.test(filename)) {
    response.status(404).json({ error: { code: 'ATTACHMENT_NOT_FOUND', message: '图片不存在。' } }); return
  }
  response.sendFile(filename, { root: join(config.uploadDirectory, '.enterprise-planning-attachments'), dotfiles: 'deny' }, error => {
    if (!error) return
    if (response.headersSent) { next(error); return }
    if ('statusCode' in error && error.statusCode === 404) {
      response.status(404).json({ error: { code: 'ATTACHMENT_NOT_FOUND', message: '图片不存在。' } }); return
    }
    next(error)
  })
})

router.get('/', async (request, response, next) => {
  const { search = '', year = '', season = '' } = request.query
  if (typeof search !== 'string' || search.length > 200 || typeof year !== 'string' || (year && !/^[1-9]\d{3}$/.test(year))
    || typeof season !== 'string' || (season && !seasons.includes(season))) {
    response.status(400).json({ error: { code: 'INVALID_FILTER', message: '搜索或筛选条件无效。' } }); return
  }
  try { response.json(await listPlans({ search: search.trim(), year, season })) } catch (error) { next(error) }
})

router.post('/', requireAllowedOrigin, async (request, response, next) => {
  try { response.status(201).json({ plan: await createPlan(parsePlan(request.body)) }) }
  catch (error) {
    if (error instanceof PlanningError) { response.status(error.status).json({ error: { code: error.code, message: error.message } }); return }
    next(error)
  }
})

router.patch('/batch', requireAllowedOrigin, async (request, response, next) => {
  try {
    const body: unknown = request.body
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['plans', 'columnFills', 'fillVersion'].includes(key))) {
      throw new PlanningError(400, 'INVALID_PLAN', '批量规划格式无效。')
    }
    const payload = body as Record<string, unknown>
    const fills = Object.hasOwn(payload, 'columnFills') || Object.hasOwn(payload, 'fillVersion')
      ? parseColumnFills(payload.columnFills, payload.fillVersion) : undefined
    const items: unknown = payload.plans
    if (!Array.isArray(items) || (!items.length && !fills)) throw new PlanningError(400, 'INVALID_PLAN', '请选择要保存的规划或列填色。')
    const ids = new Set<string>()
    const changes = items.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw new PlanningError(400, 'INVALID_PLAN', '规划格式无效。')
      const { id, version, ...input } = item as Record<string, unknown>
      if (typeof id !== 'string' || !/^[1-9]\d{0,18}$/.test(id) || ids.has(id) || typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > 4294967294) {
        throw new PlanningError(400, 'INVALID_PLAN', '规划标识或版本无效，且不能重复。')
      }
      ids.add(id)
      return { id, version, input: parsePlan(input) }
    })
    response.json(await updatePlans(changes, undefined, fills))
  } catch (error) {
    if (error instanceof PlanningError) { response.status(error.status).json({ error: { code: error.code, message: error.message } }); return }
    next(error)
  }
})

router.patch('/:id', requireAllowedOrigin, async (request, response, next) => {
  const id = String(request.params.id), version: unknown = request.body?.version
  if (!/^[1-9]\d{0,18}$/.test(id) || typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > 4294967294) {
    response.status(400).json({ error: { code: 'INVALID_PLAN', message: '规划标识或版本无效，请刷新后重试。' } }); return
  }
  try { response.json({ plan: await updatePlan(id, version, parsePlan(request.body)) }) }
  catch (error) {
    if (error instanceof PlanningError) { response.status(error.status).json({ error: { code: error.code, message: error.message } }); return }
    next(error)
  }
})

router.delete('/:id', requireAllowedOrigin, async (request, response, next) => {
  const id = String(request.params.id), body: unknown = request.body
  const version: unknown = (body as { version?: unknown } | null)?.version
  if (!/^[1-9]\d{0,18}$/.test(id) || !body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(key => key !== 'version') || typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > 4294967295) {
    response.status(400).json({ error: { code: 'INVALID_PLAN', message: '规划标识或版本无效，请刷新后重试。' } }); return
  }
  try { await deletePlan(id, version); response.status(204).end() }
  catch (error) {
    if (error instanceof PlanningError) { response.status(error.status).json({ error: { code: error.code, message: error.message } }); return }
    next(error)
  }
})

const importErrorHandler: ErrorRequestHandler = (error: unknown, _request, response, next) => {
  if (error instanceof UploadValidationError || error instanceof PlanningError) {
    response.status(error instanceof PlanningError ? error.status : 400).json({ error: {
      code: error instanceof PlanningError ? error.code : 'INVALID_FILE', message: error.message,
    } }); return
  }
  const type = error && typeof error === 'object' && 'type' in error ? error.type : ''
  if (type === 'entity.too.large' || type === 'encoding.unsupported') {
    response.status(type === 'entity.too.large' ? 413 : 415).json({ error: { code: 'INVALID_FILE',
      message: type === 'entity.too.large' ? `文件不能超过${config.uploadMaxBytes / 1024 / 1024}MB` : '请直接上传原文件',
    } }); return
  }
  next(error)
}
router.use(importErrorHandler)

export default router
