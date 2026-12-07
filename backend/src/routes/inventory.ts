import { Router } from 'express'
import { requireActiveUser } from '../middleware/require-active-user.js'
import { readCachedInventoryOverview } from '../inventory-cache.js'
import { InventoryBasisError, parseInventoryBasis } from '../inventory-replenishment.js'
import { InventoryDetailsError, parseInventoryDetailQuery, readInventoryDetails } from '../inventory-details.js'
import { requireAdmin } from '../middleware/admin.js'
import { requireAllowedOrigin } from '../middleware/origin.js'
import { InventoryStructureError, readInventoryStructure, saveInventoryStructure, validateInventoryStructure } from '../inventory-structure.js'
import { InventoryOrderEntryError, saveInventoryOrderEntry, validateInventoryOrderEntry } from '../inventory-order-entries.js'
import { invalidateInventoryOrderEntries } from '../inventory-spu-details.js'
import { getInventoryWorkflow, readInventoryPurchases, saveInventoryReview, validateInventoryReview } from '../inventory-order-workflow.js'
import * as XLSX from 'xlsx'
import { inventoryOrderDay, readInventoryOrderRevision } from '../inventory-order-lifecycle.js'
import { database } from '../db.js'

export function createInventoryRouter() {
  const router = Router()
  router.use(requireActiveUser)
  router.use((_request, response, next) => { response.setHeader('Cache-Control', 'no-store'); next() })

  router.get('/structure-settings', async (_request, response, next) => {
    try { response.json({ dimensions: await readInventoryStructure() }) }
    catch (error) { next(error) }
  })

  router.put('/structure-settings/:key', requireAdmin, requireAllowedOrigin, async (request, response, next) => {
    try {
      const key = String(request.params.key)
      response.json(await saveInventoryStructure(key, validateInventoryStructure(key, request.body), request.session.userId))
    } catch (error) {
      if (error instanceof InventoryStructureError) { response.status(error.status).json({ error: { message: error.message } }); return }
      next(error)
    }
  })

  router.get('/overview', async (request, response, next) => {
    try {
      const basis = parseInventoryBasis(request.query.basis)
      if (request.query.refresh !== undefined && request.query.refresh !== '1') throw new InventoryBasisError('刷新参数无效。')
      response.json(await readCachedInventoryOverview(basis, request.query.refresh === '1'))
    }
    catch (error) {
      if (error instanceof InventoryBasisError) { response.status(400).json({ error: { message: error.message } }); return }
      next(error)
    }
  })

  router.get('/details', async (request, response, next) => {
    try { response.json(await readInventoryDetails(parseInventoryDetailQuery(request.query))) }
    catch (error) {
      if (error instanceof InventoryDetailsError) { response.status(400).json({ error: { message: error.message } }); return }
      next(error)
    }
  })
  router.get('/order-version', async (_request, response, next) => {
    try { response.json({ version: `${await readInventoryOrderRevision(database)}:${inventoryOrderDay()}` }) } catch (error) { next(error) }
  })

  router.get('/order-workflow', async (request, response, next) => {
    try {
      const basis = parseInventoryBasis(request.query.basis)
      const search = typeof request.query.search === 'string' ? request.query.search.slice(0, 255) : ''
      const page = Number(request.query.page ?? 1)
      if (!Number.isSafeInteger(page) || page < 1) throw new InventoryOrderEntryError(400, '页码无效')
      response.json(await getInventoryWorkflow(basis, search, page))
    } catch (error) {
      if (error instanceof InventoryOrderEntryError || error instanceof InventoryBasisError) { response.status(error instanceof InventoryOrderEntryError ? error.status : 400).json({ error: { message: error.message } }); return }
      next(error)
    }
  })
  router.post('/order-review', requireAdmin, requireAllowedOrigin, async (request, response, next) => {
    try { response.json(await saveInventoryReview(validateInventoryReview(request.body), request.session.userId)) }
    catch (error) {
      if (error instanceof InventoryOrderEntryError) { response.status(error.status).json({ error: { message: error.message } }); return }
      next(error)
    }
  })
  router.get('/purchases', async (_request, response, next) => {
    try { response.json({ rows: await readInventoryPurchases() }) } catch (error) { next(error) }
  })
  router.get('/purchases/export', async (request, response, next) => {
    try {
      if (!['csv', 'xlsx'].includes(String(request.query.format))) throw new InventoryOrderEntryError(400, '导出格式无效')
      const format = request.query.format as 'csv' | 'xlsx'
      const rows = await readInventoryPurchases()
      const data = [['批次', '款式编码', '商品编码', '颜色', '规格', '终审数量', '审核时间', '下单时间'],
        ...rows.map(row => [row.batchKey, row.styleCode, row.sku, row.color ?? '', row.size ?? '', Number(row.quantity), row.approvedAt, row.orderedAt ?? ''])]
      if (format === 'csv') for (const row of data) for (let i = 0; i < row.length; i++) if (typeof row[i] === 'string' && /^[\s]*[=+\-@]/.test(row[i])) row[i] = "'" + row[i]
      const sheet = XLSX.utils.aoa_to_sheet(data), book = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(book, sheet, '采购单')
      response.setHeader('Content-Disposition', `attachment; filename="inventory-purchases.${format}"`)
      response.type(format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      response.send(format === 'csv' ? '\uFEFF' + XLSX.utils.sheet_to_csv(sheet) : XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }))
    } catch (error) {
      if (error instanceof InventoryOrderEntryError) { response.status(error.status).json({ error: { message: error.message } }); return }
      next(error)
    }
  })

  router.patch('/order-entry', requireAdmin, requireAllowedOrigin, async (request, response, next) => {
    try {
      const saved = await saveInventoryOrderEntry(validateInventoryOrderEntry(request.body), request.session.userId)
      invalidateInventoryOrderEntries()
      response.json(saved)
    } catch (error) {
      if (error instanceof InventoryOrderEntryError) { response.status(error.status).json({ error: { message: error.message } }); return }
      next(error)
    }
  })

  return router
}

export default createInventoryRouter()
