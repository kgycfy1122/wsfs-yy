import { Router } from 'express'
import { requireActiveUser } from '../middleware/require-active-user.js'
import { readInventoryOverview } from '../inventory-overview.js'

const router = Router()
router.use(requireActiveUser)
router.use((_request, response, next) => { response.setHeader('Cache-Control', 'no-store'); next() })

router.get('/overview', async (_request, response, next) => {
  try { response.json(await readInventoryOverview()) } catch (error) { next(error) }
})

export default router
