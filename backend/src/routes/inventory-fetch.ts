import { Router } from 'express'
import { requireAdmin } from '../middleware/admin.js'
import { requireAllowedOrigin } from '../middleware/origin.js'
import { getInventoryFetchState, saveInventoryFetchSchedule, startInventoryFetch } from '../inventory-fetch.js'

const router = Router()
router.use(requireAdmin)
router.get('/', async (_request, response, next) => {
  try { response.setHeader('Cache-Control', 'no-store'); response.json(await getInventoryFetchState()) } catch (error) { next(error) }
})
router.post('/run', requireAllowedOrigin, async (_request, response, next) => {
  try { response.status(202).json(await startInventoryFetch()) } catch (error) { next(error) }
})
router.put('/schedule', requireAllowedOrigin, async (request, response, next) => {
  try { response.json(await saveInventoryFetchSchedule(request.body)) } catch (error) { next(error) }
})

export default router
