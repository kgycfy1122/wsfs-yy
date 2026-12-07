import { Router } from 'express'
import { requireActiveUser } from '../middleware/require-active-user.js'
import { requireAllowedOrigin } from '../middleware/origin.js'
import { addUserTemplate, FilterTemplateError, mutateUserTemplates, parseFilterTemplate, parseTemplateId, readUserTemplates } from '../user-filter-templates.js'

const router = Router()
router.use(requireActiveUser)
router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next() })
router.get('/', async (req, res, next) => {
  try { res.json({ templates: await readUserTemplates(req.session.userId!) }) } catch (error) { next(error) }
})
router.post('/', requireAllowedOrigin, async (req, res, next) => {
  try {
    const body: unknown = req.body
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['template', 'migrate'].includes(key))) throw new FilterTemplateError(400, 'INVALID_FILTER_TEMPLATE', '模板请求格式无效。')
    const { template, migrate } = body as { template?: unknown; migrate?: unknown }
    if (migrate !== undefined && typeof migrate !== 'boolean') throw new FilterTemplateError(400, 'INVALID_FILTER_TEMPLATE', '迁移参数无效。')
    const item = parseFilterTemplate(template)
    res.json({ templates: await mutateUserTemplates(req.session.userId!, items => addUserTemplate(items, item, migrate === true)) })
  } catch (error) { next(error) }
})
router.delete('/:id', requireAllowedOrigin, async (req, res, next) => {
  try {
    const id = parseTemplateId(req.params.id)
    res.json({ templates: await mutateUserTemplates(req.session.userId!, items => items.filter(item => item.id !== id)) })
  } catch (error) { next(error) }
})
router.use((error: unknown, _req: import('express').Request, res: import('express').Response, next: import('express').NextFunction) => {
  if (error instanceof FilterTemplateError) { res.status(error.status).json({ error: { code: error.code, message: error.message } }); return }
  next(error)
})
export default router
