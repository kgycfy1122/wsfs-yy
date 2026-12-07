import { Router, type RequestHandler } from 'express'
import { join } from 'node:path'
import { config } from '../config.js'
import { requireActiveUser } from '../middleware/require-active-user.js'
import { requireAllowedOrigin } from '../middleware/origin.js'
import { onTaobaoDashboardPublished, refreshTaobaoDashboard, taobaoCache } from '../taobao-cache.js'
import { createTaobaoResponder } from '../taobao-response.js'
import { createCacheEvents } from '../cache-events.js'

const router = Router()
const sendDashboard = createTaobaoResponder()
const dashboardEvents = createCacheEvents({ current: () => taobaoCache.peek(), subscribe: onTaobaoDashboardPublished })
export const closeTaobaoDashboardEvents = () => dashboardEvents.close()

router.use(requireActiveUser)
router.use((_request, response, next) => {
  response.setHeader('Cache-Control', 'no-store')
  next()
})

router.get('/dashboard', (async (request, response, next) => {
  try { await sendDashboard(request, response, await taobaoCache.get()) } catch (error) { next(error) }
}) as RequestHandler)

router.get('/dashboard/events', dashboardEvents.handle)

router.post('/dashboard/refresh', requireAllowedOrigin, (async (request, response, next) => {
  try { await sendDashboard(request, response, await refreshTaobaoDashboard()) } catch (error) { next(error) }
}) as RequestHandler)

router.get('/product-images/:filename', (request, response, next) => {
  const filename = String(request.params.filename)
  if (!/^[a-f0-9]{64}\.(?:png|webp|jpg|gif)$/.test(filename)) {
    response.status(404).json({ error: { code: 'PRODUCT_IMAGE_NOT_FOUND', message: '商品图片不存在' } }); return
  }
  response.sendFile(filename, { root: join(config.uploadDirectory, '.operations-product-images'), dotfiles: 'deny' }, error => {
    if (!error) return
    if (response.headersSent) { next(error); return }
    if ('statusCode' in error && error.statusCode === 404) {
      response.status(404).json({ error: { code: 'PRODUCT_IMAGE_NOT_FOUND', message: '商品图片不存在' } }); return
    }
    next(error)
  })
})

router.get('/products/:recordId', (async (request, response, next) => {
  const param = request.params.recordId
  const recordId = Array.isArray(param) ? param[0] ?? '' : param
  if (!/^\d{1,128}$/.test(recordId)) {
    response.status(400).json({ error: { code: 'INVALID_PRODUCT_ID', message: '商品记录 ID 无效。' } })
    return
  }
  try {
    const data = await taobaoCache.get()
    const product = data.products.find((item) => item.id === recordId)
    if (!product) {
      response.status(404).json({ error: { code: 'PRODUCT_NOT_FOUND', message: '未找到该商品。' } })
      return
    }
    response.json({ product })
  } catch (error) { next(error) }
}) as RequestHandler)

export default router
