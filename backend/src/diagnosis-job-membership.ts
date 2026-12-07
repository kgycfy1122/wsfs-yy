import { deflateRawSync, inflateRawSync } from 'node:zlib'

export function encodeJobProducts(ids: string[]): Record<string, unknown> {
  const source = JSON.stringify(ids)
  if (source.length < 256) return { product_ids: ids }
  const compressed = deflateRawSync(Buffer.from(source)).toString('base64')
  return compressed.length < source.length ? { product_ids_deflate: compressed } : { product_ids: ids }
}

export function decodeJobProducts(job: Record<string, unknown>): string[] | null {
  if (Array.isArray(job.product_ids)) return job.product_ids.map(String)
  if (typeof job.product_ids_deflate !== 'string') return null
  const ids: unknown = JSON.parse(inflateRawSync(Buffer.from(job.product_ids_deflate, 'base64'), { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8'))
  if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) throw new Error('Invalid diagnosis product membership')
  return ids
}
