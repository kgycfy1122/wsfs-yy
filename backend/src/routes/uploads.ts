import express, { Router, type ErrorRequestHandler } from 'express'
import { performance } from 'node:perf_hooks'
import { beginOperationsImport } from '../operations-import-workload.js'
import { config } from '../config.js'
import { requireAdmin } from '../middleware/admin.js'
import { requireAllowedOrigin } from '../middleware/origin.js'
import { discardUploadedFile, isUploadKind, saveUploadedFile, uploadExtensions, UploadValidationError, validateUploadContent, validateUploadName } from '../uploads.js'
import { importSpuDetails, parseSpuDetailsFile, spuDetailColumns } from '../spu-details-import.js'
import { importPromotion, parsePromotionFile } from '../promotion-import.js'
import { importOperations, parseOperationsFile } from '../operations-import.js'
import { importInventory, parseInventoryFile } from '../inventory-import.js'
import { importJushuitanSales, parseJushuitanSalesFile } from '../jushuitan-sales-import.js'
import type { ImportProgress } from '../import-batches.js'
import { createUploadReview, getUploadReview, importPendingPromotionReview, listUploadReviews, resolveUploadReview } from '../upload-reviews.js'
import { beginUploadImport, claimUploadImport, createUploadImport, finishArchivedUpload, getUploadHistory, getUploadImport, stopUploadImports, uploadImportView, type UploadImportControl } from '../upload-history.js'

const router = Router()
router.use(requireAdmin)
router.use((_request, response, next) => {
  response.setHeader('Cache-Control', 'no-store')
  next()
})

router.get('/', async (request, response, next) => {
  try {
    const reviews = await listUploadReviews(String(request.session.userId))
    const history = await getUploadHistory(String(request.session.userId))
    response.json({ extensions: uploadExtensions, maxBytes: config.uploadMaxBytes, ...(reviews.length ? { reviews } : {}), ...(history.activeUploads.length ? { history } : {}) })
  } catch (error) { next(error) }
})

router.post('/sessions', requireAllowedOrigin, express.json({ limit: '16kb' }), async (request, response, next) => {
  try { response.status(201).json({ upload: await createUploadImport(String(request.session.userId), request.body?.kind, request.body?.originalName) }) } catch (error) { next(error) }
})

router.get('/sessions/:id', async (request, response, next) => {
  try { response.json({ upload: uploadImportView(await getUploadImport(request.params.id, String(request.session.userId))) }) } catch (error) { next(error) }
})

router.post('/sessions/stop', requireAllowedOrigin, async (request, response, next) => {
  try { response.json(await stopUploadImports(String(request.session.userId))) } catch (error) { next(error) }
})

router.post('/sessions/:id/stop', requireAllowedOrigin, async (request, response, next) => {
  try { response.json(await stopUploadImports(String(request.session.userId), String(request.params.id))) } catch (error) { next(error) }
})

router.get('/:kind/:id/review', async (request, response, next) => {
  try {
    const index = Number(request.query.group ?? 0)
    const page = Number(request.query.page ?? 1)
    if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(page) || page < 1) throw new UploadValidationError('分页参数无效。')
    response.json(await getUploadReview(request.params.kind, request.params.id, String(request.session.userId), index, page))
  } catch (error) { next(error) }
})

router.post('/:kind/:id/review', requireAllowedOrigin, express.json({ limit: '16kb' }), async (request, response, next) => {
  try {
    const kind = String(request.params.kind)
    const id = String(request.params.id)
    const owner = String(request.session.userId)
    response.json(kind === 'promotion' && request.body?.mode === 'all-fields'
      ? await importPendingPromotionReview(id, owner, request.body?.tracked === true)
      : await resolveUploadReview(kind, id, owner, request.body?.selections, request.body?.tracked === true))
  } catch (error) { next(error) }
})

router.post('/:kind', requireAllowedOrigin, async (request, response, next) => {
  if (!isUploadKind(request.params.kind)) {
    response.status(400).json({ error: { code: 'INVALID_UPLOAD_KIND', message: '请选择有效的上传类型。' } })
    return
  }
  if (!request.is('application/octet-stream')) {
    response.status(415).json({ error: { code: 'INVALID_CONTENT_TYPE', message: '文件上传格式不正确，请重新选择文件。' } })
    return
  }
  try {
    const originalName = decodeURIComponent(request.get('X-File-Name') || '')
    validateUploadName(originalName)
    if (request.params.kind === 'operations') {
      const finish = beginOperationsImport()
      const started = performance.now()
      response.once('finish', () => {
        finish()
        if (response.locals.operationsTiming) console.info('Operations upload timing:', JSON.stringify({
          ...response.locals.operationsTiming, totalMs: Math.round(performance.now() - started),
          tailMs: response.locals.lastOperationsRowAt === undefined ? null : Math.round(performance.now() - response.locals.lastOperationsRowAt),
        }))
      })
      response.once('close', finish)
    }
    response.locals.uploadName = originalName
    const importId = request.get('X-Upload-Id')
    if (importId) {
      const { control } = await claimUploadImport(importId, String(request.session.userId), String(request.params.kind), originalName)
      response.locals.importControl = control
      response.once('close', () => {
        if (response.writableFinished) return
        control.disconnect()
        if (!response.locals.processingStarted) void control.fail().catch((error: unknown) => console.error('Failed to stop upload:', error instanceof Error ? error.message : 'Unknown error'))
      })
    }
  } catch (error) {
    if (!(error instanceof UploadValidationError) && !(error instanceof URIError)) { next(error); return }
    response.status(400).json({ error: { code: 'INVALID_FILE', message: error instanceof UploadValidationError ? error.message : '文件名无效，请重命名后重试。' } })
    return
  }
  next()
}, express.raw({ type: 'application/octet-stream', limit: config.uploadMaxBytes, inflate: false }), async (request, response, next) => {
  const control = response.locals.importControl as UploadImportControl | undefined
  try {
    response.locals.processingStarted = true
    const kind = request.params.kind
    if (!isUploadKind(kind)) return
    if (!Buffer.isBuffer(request.body)) throw new UploadValidationError('未收到文件内容，请重新选择文件。')
    const name = response.locals.uploadName as string
    if (control && await control.shouldStop()) {
      const file = await saveUploadedFile(kind, name, request.body, String(request.session.userId))
      if (await beginUploadImport(control.id, String(request.session.userId), file)) await finishArchivedUpload(control)
      response.json({ file, upload: uploadImportView(await getUploadImport(control.id, String(request.session.userId))), imported: { rows: 0, batches: 0, stopped: true } })
      return
    }
    validateUploadContent(request.body, validateUploadName(name))
    const parsed = kind === 'product-images' ? parseSpuDetailsFile(request.body, name) : null
    const promotion = kind === 'promotion' ? parsePromotionFile(request.body, name) : null
    const operations = kind === 'operations' ? parseOperationsFile(request.body, name) : null
    const inventory = kind === 'inventory' ? parseInventoryFile(request.body, name) : null
    const jushuitanSales = kind === 'jushuitan-sales' ? parseJushuitanSalesFile(request.body, name) : null
    const file = await saveUploadedFile(kind, name, request.body, String(request.session.userId))
    const streaming = request.get('Accept')?.split(',').some((type) => type.trim().split(';')[0] === 'application/x-ndjson') === true
    const progress = streaming ? (value: ImportProgress) => {
      if (kind === 'operations' && value.processedRows === value.totalRows) response.locals.lastOperationsRowAt = performance.now()
      if (response.destroyed) {
        if (control) { control.disconnect(); return }
        throw new Error('Upload connection closed')
      }
      if (!response.headersSent) {
        response.status(200).set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' })
        response.flushHeaders()
      }
      response.write(JSON.stringify({ type: 'progress', progress: value }) + '\n')
    } : undefined
    try {
      if (control && !await beginUploadImport(control.id, String(request.session.userId), file)) {
        response.json({ file, upload: uploadImportView(await getUploadImport(control.id, String(request.session.userId))), imported: { rows: 0, batches: 0, stopped: true } })
        return
      }
      const review = parsed
        ? await createUploadReview(file, String(request.session.userId), spuDetailColumns, parsed.duplicates || [])
        : undefined
      const imported = parsed ? await importSpuDetails(parsed, progress, control) : promotion ? await importPromotion(promotion, progress, control) : operations ? await importOperations(operations, progress, control) : inventory ? await importInventory(inventory, progress, control) : jushuitanSales ? await importJushuitanSales(jushuitanSales, progress, control) : undefined
      if (!imported && control) await finishArchivedUpload(control)
      const upload = control ? uploadImportView(await getUploadImport(control.id, String(request.session.userId))) : undefined
      const result = { file, imported, ...(review ? { review } : {}), ...(upload ? { upload } : {}) }
      if (kind === 'operations') response.locals.operationsTiming = { fileId: file.id, rows: imported?.rows }
      if (streaming && response.headersSent) {
        response.end(JSON.stringify({ type: 'complete', result }) + '\n')
      } else response.status(201).json(result)
    } catch (error) {
      if (control) await control.fail().catch(() => {})
      await discardUploadedFile(file).catch((cleanupError: unknown) => {
        console.error('Failed to remove unsuccessful upload:', cleanupError instanceof Error ? cleanupError.message : 'Unknown error')
      })
      if (streaming && response.headersSent) {
        if (!response.destroyed) response.end(JSON.stringify({ type: 'error', error: { message: '导入失败，请重试。', status: 500 } }) + '\n')
        return
      }
      throw error
    }
  } catch (error) {
    if (control) await control.fail().catch(() => {})
    next(error)
  }
})

const uploadErrorHandler: ErrorRequestHandler = (error: unknown, _request, response, next) => {
  const control = response.locals.importControl as UploadImportControl | undefined
  const type = error && typeof error === 'object' && 'type' in error ? error.type : undefined
  if (control && type === 'request.aborted') {
    control.disconnect()
    void control.fail().catch(() => {})
    return
  }
  if (control && !response.locals.processingStarted) void control.fail().catch(() => {})
  if (error instanceof UploadValidationError) {
    response.status(400).json({ error: { code: 'INVALID_FILE', message: error.message } })
    return
  }
  if (type === 'entity.too.large') {
    response.status(413).json({ error: { code: 'FILE_TOO_LARGE', message: `单个文件不能超过 ${config.uploadMaxBytes / 1024 / 1024} MB。` } })
    return
  }
  if (type === 'encoding.unsupported') {
    response.status(415).json({ error: { code: 'INVALID_ENCODING', message: '请直接上传原文件，不要对上传请求额外压缩。' } })
    return
  }
  next(error)
}
router.use(uploadErrorHandler)

export default router
