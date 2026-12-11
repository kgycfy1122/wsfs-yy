import express, { Router, type ErrorRequestHandler } from 'express'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { config } from '../config.js'
import { requireActiveUser } from '../middleware/require-active-user.js'
import { requireAllowedOrigin } from '../middleware/origin.js'
import { attachPlanImage, createPlan, deletePlan, getPlan, getPlanningSettings, listPlans, parseCategoryColumns, parseColumnFills, parsePlan, PlanningError, seasons, setPlanPinned, updateCategoryColumns, updatePlan, updatePlans } from '../enterprise-planning.js'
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
    const settings = await getPlanningSettings()
    const parsed = parsePlanningFile(request.body, name, settings.categoryOrder, settings.launchTotalCategories)
    response.status(201).json(await importPlanningFile(parsed))
  } catch (error) { next(error) }
})

router.get('/attachments/:filename', (request, response, next) => {
  const filename = String(request.params.filename)
  if (!/^[a-f0-9]{64}\.(?:png|jpg|webp)$/.test(filename)) {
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

router.post('/:id/attachments/:field', requireAllowedOrigin, (request, response, next) => {
  if (!request.is('application/octet-stream')) {
    response.status(415).json({ error: { code: 'INVALID_ATTACHMENT', message: '请选择 PNG、JPG 或 WebP 图片。' } }); return
  }
  express.raw({ type: 'application/octet-stream', limit: Math.min(config.uploadMaxBytes, 15 * 1024 * 1024), inflate: false })(request, response, next)
}, async (request, response, next) => {
  try {
    const id = String(request.params.id), field = String(request.params.field), content: unknown = request.body
    const version = Number(request.get('X-Plan-Version'))
    if (!/^[1-9]\d{0,18}$/.test(id) || !['tops', 'bottoms', 'outerwear'].includes(field)
      || !Number.isInteger(version) || version < 1 || version > 4294967294 || !Buffer.isBuffer(content) || !content.length) {
      throw new PlanningError(400, 'INVALID_ATTACHMENT', '附件或规划版本无效。')
    }
    const png = content.length >= 8 && content.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    const jpeg = content.length >= 3 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff
    const webp = content.length >= 12 && content.toString('ascii', 0, 4) === 'RIFF' && content.toString('ascii', 8, 12) === 'WEBP'
    if (!png && !jpeg && !webp) throw new PlanningError(400, 'INVALID_ATTACHMENT', '图片格式无效，仅支持 PNG、JPG 或 WebP。')
    const ext = png ? '.png' : jpeg ? '.jpg' : '.webp'
    let suppliedName = '图片'
    try { suppliedName = decodeURIComponent(request.get('X-File-Name') || '图片') } catch { throw new PlanningError(400, 'INVALID_ATTACHMENT', '图片文件名无效。') }
    if (!suppliedName || suppliedName.length > 240 || /[\x00-\x1f\x7f/\\]/.test(suppliedName)) throw new PlanningError(400, 'INVALID_ATTACHMENT', '图片文件名无效。')
    const label = suppliedName.replace(/\.[^.]+$/, '').replace(/[\[\]()\\\r\n]/g, '_').slice(0, 80).trim() || '图片'
    const filename = createHash('sha256').update(content).digest('hex') + ext
    const markdown = `[${label}](/api/enterprise-planning/attachments/${filename})`
    const existingPlan = await getPlan(id)
    if (existingPlan.version !== version) throw new PlanningError(409, 'PLAN_CONFLICT', '此规划已被其他人修改，请刷新后重试。')
    const existingText = existingPlan.trendDemands[field as keyof typeof existingPlan.trendDemands]
    if (existingText.length + (existingText ? 1 : 0) + markdown.length > 1000) {
      throw new PlanningError(400, 'ATTACHMENT_LIMIT', '该趋势字段内容已达上限，请先精简文字或附件。')
    }
    const directory = join(config.uploadDirectory, '.enterprise-planning-attachments')
    await mkdir(directory, { recursive: true })
    try { await writeFile(join(directory, filename), content, { flag: 'wx', mode: 0o600 }) }
    catch (error) { if ((error as { code?: string }).code !== 'EEXIST') throw error }
    response.status(201).json({ plan: await attachPlanImage(id, version, field, markdown) })
  } catch (error) {
    if (error instanceof PlanningError) { response.status(error.status).json({ error: { code: error.code, message: error.message } }); return }
    next(error)
  }
})

router.get('/', async (request, response, next) => {
  const { search = '', year = '', season = '' } = request.query
  if (typeof search !== 'string' || search.length > 200 || typeof year !== 'string' || (year && !/^[1-9]\d{3}$/.test(year))
    || typeof season !== 'string' || (season && !seasons.includes(season))) {
    response.status(400).json({ error: { code: 'INVALID_FILTER', message: '搜索或筛选条件无效。' } }); return
  }
  try { response.json(await listPlans({ search: search.trim(), year, season })) } catch (error) { next(error) }
})

router.patch('/columns', requireAllowedOrigin, async (request, response, next) => {
  try {
    const body: unknown = request.body
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['categories', 'launchTotalCategories', 'renames', 'version'].includes(key))) throw new PlanningError(400, 'INVALID_COLUMNS', '品类列配置无效。')
    const payload = body as Record<string, unknown>
    const change = parseCategoryColumns(payload.categories, payload.version, payload.launchTotalCategories)
    if (!payload.renames || typeof payload.renames !== 'object' || Array.isArray(payload.renames)) throw new PlanningError(400, 'INVALID_COLUMNS', '列名变更映射无效。')
    const currentCategories = (await getPlanningSettings()).categoryOrder
    const renames: Record<string, string> = {}
    for (const [from, to] of Object.entries(payload.renames)) {
      if (!currentCategories.includes(from) || typeof to !== 'string' || from.length > 40 || to.length > 40 || !change.categories.includes(to)) throw new PlanningError(400, 'INVALID_COLUMNS', '列名变更映射无效。')
      renames[from] = to
    }
    response.json(await updateCategoryColumns({ ...change, renames }))
  } catch (error) {
    if (error instanceof PlanningError) { response.status(error.status).json({ error: { code: error.code, message: error.message } }); return }
    next(error)
  }
})

router.patch('/:id/pin', requireAllowedOrigin, async (request, response, next) => {
  const id = String(request.params.id), body: unknown = request.body
  const payload = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  if (!/^[1-9]\d{0,18}$/.test(id) || !body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(payload).some(key => !['version', 'pinned'].includes(key)) || typeof payload.version !== 'number'
    || !Number.isInteger(payload.version) || payload.version < 1 || payload.version > 4294967294 || typeof payload.pinned !== 'boolean') {
    response.status(400).json({ error: { code: 'INVALID_PLAN', message: '置顶状态或规划版本无效。' } }); return
  }
  try { response.json({ plan: await setPlanPinned(id, payload.version, payload.pinned) }) }
  catch (error) {
    if (error instanceof PlanningError) { response.status(error.status).json({ error: { code: error.code, message: error.message } }); return }
    next(error)
  }
})

router.post('/', requireAllowedOrigin, async (request, response, next) => {
  try {
    const settings = await getPlanningSettings()
    response.status(201).json({ plan: await createPlan(parsePlan(request.body, settings.categoryOrder, settings.launchTotalCategories)) })
  }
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
    const settings = await getPlanningSettings()
    const availableCategories = settings.categoryOrder
    const fills = Object.hasOwn(payload, 'columnFills') || Object.hasOwn(payload, 'fillVersion')
      ? parseColumnFills(payload.columnFills, payload.fillVersion, availableCategories) : undefined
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
      return { id, version, input: parsePlan(input, availableCategories, settings.launchTotalCategories) }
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
  try {
    const settings = await getPlanningSettings()
    response.json({ plan: await updatePlan(id, version, parsePlan(request.body, settings.categoryOrder, settings.launchTotalCategories)) })
  }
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

const importErrorHandler: ErrorRequestHandler = (error: unknown, request, response, next) => {
  if (error instanceof UploadValidationError || error instanceof PlanningError) {
    response.status(error instanceof PlanningError ? error.status : 400).json({ error: {
      code: error instanceof PlanningError ? error.code : 'INVALID_FILE', message: error.message,
    } }); return
  }
  const type = error && typeof error === 'object' && 'type' in error ? error.type : ''
  if (type === 'entity.too.large' || type === 'encoding.unsupported') {
    const attachmentLimit = Math.min(config.uploadMaxBytes, 15 * 1024 * 1024)
    const maxBytes = request.path.includes('/attachments/') ? attachmentLimit : config.uploadMaxBytes
    response.status(type === 'entity.too.large' ? 413 : 415).json({ error: { code: 'INVALID_FILE',
      message: type === 'entity.too.large' ? `文件不能超过${maxBytes / 1024 / 1024}MB` : '请直接上传原文件',
    } }); return
  }
  next(error)
}
router.use(importErrorHandler)

export default router
