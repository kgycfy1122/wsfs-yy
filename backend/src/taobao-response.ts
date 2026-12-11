import type { Request, Response } from 'express'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

const compress = promisify(gzip)
const galleryFields = [
  'recordId', 'id', 'name', 'productNo', 'category', 'productCategory', 'season', 'level',
  'salesCoefficient', 'spuOperationStatus', 'cooperationLevel', 'near15dCooperationVolume',
  'near15dPost', 'near15dHitNum', 'designer', 'rankChange', 'salesChange', 'arrivalDate',
  'imageUrl', 'fixedPrice', 'crowdPlan', 'keywordPlan', 'crowdDiagnosis', 'keywordDiagnosis',
  'crowdAdjustment', 'keywordAdjustment', 'crowdDiagnosisDate', 'keywordDiagnosisDate',
  'crowdBagAdjustment', 'keywordBagAdjustment',
  'sales', 'promotions', 'salesPromotions', 'promotionPlans', 'dataLinked', 'refreshedAt',
] as const

interface Dashboard { products: object[] }
interface Encoded { json: Buffer, gzip?: Promise<Buffer> }

// Dashboard generations are immutable. Weak keys let obsolete generations be collected.
export function createTaobaoResponder() {
  const generations = new WeakMap<object, Map<string, Encoded>>()
  return async (request: Request, response: Response, dashboard: Dashboard) => {
    const encoding = request.acceptsEncodings('gzip', 'identity')
    response.vary('Accept-Encoding')
    if (!encoding) { response.sendStatus(406); return }
    const view = request.query.view === 'gallery' ? 'gallery' : 'full'
    let representations = generations.get(dashboard)
    if (!representations) { representations = new Map(); generations.set(dashboard, representations) }
    let encoded = representations.get(view)
    if (!encoded) {
      const payload = view === 'gallery'
        ? { ...dashboard, products: dashboard.products.map((product) => Object.fromEntries(
          galleryFields.filter((field) => field in product).map((field) => [field, (product as Record<string, unknown>)[field]]),
        )) }
        : dashboard
      encoded = { json: Buffer.from(JSON.stringify(payload)) }
      representations.set(view, encoded)
    }
    let body = encoded.json
    if (encoding === 'gzip') {
      const entry = encoded
      entry.gzip ??= compress(entry.json, { level: 3 }).catch((error: unknown) => { entry.gzip = undefined; throw error })
      body = await entry.gzip
      response.setHeader('Content-Encoding', 'gzip')
    }
    response.setHeader('Content-Type', 'application/json; charset=utf-8')
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Content-Length', body.byteLength)
    response.end(body)
  }
}
