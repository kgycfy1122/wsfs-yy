import { randomUUID } from 'node:crypto'
import { readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { config } from './config.js'
import type { DuplicateGroup } from './import-duplicates.js'
import { importSpuDetails, type SpuDetailRow } from './spu-details-import.js'
import { importPromotion } from './promotion-import.js'
import { UploadValidationError, type UploadReceipt } from './uploads.js'
import { archivedImportControl, beginUploadImport, claimUploadImport, createUploadImport, uploadStopVersion, type UploadImportControl } from './upload-history.js'

type ReviewKind = 'product-images' | 'promotion'
interface Review {
  file: UploadReceipt
  uploadedBy: string
  headers: string[]
  groups: Array<DuplicateGroup<SpuDetailRow | Array<string | null>>>
}
const activeReviews = new Set<string>()
const kinds: ReviewKind[] = ['product-images', 'promotion']
const reviewPath = (kind: ReviewKind, id: string) => join(config.uploadDirectory, kind, id + '.review.json')
const isMissingFile = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'ENOENT'
const pending = (review: Review) => review.groups.filter((group) => !group.resolved)
const summary = (review: Review) => {
  const groups = pending(review)
  return { id: review.file.id, kind: review.file.kind, originalName: review.file.originalName, groups: groups.length, rows: groups.reduce((sum, group) => sum + group.candidates.length, 0) }
}

async function saveReview(review: Review) {
  const path = reviewPath(review.file.kind as ReviewKind, review.file.id)
  const temporary = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temporary, JSON.stringify(review), { mode: 0o600, flag: 'wx' })
    await rename(temporary, path)
  } finally { await rm(temporary, { force: true }) }
}

export async function createUploadReview<T extends SpuDetailRow | Array<string | null>>(
  file: UploadReceipt, uploadedBy: string, headers: readonly string[], groups: Array<DuplicateGroup<T>>,
) {
  if (!groups.length) return undefined
  const review: Review = { file, uploadedBy, headers: [...headers], groups }
  await saveReview(review)
  return summary(review)
}

export async function listUploadReviews(uploadedBy: string) {
  const reviews: ReturnType<typeof summary>[] = []
  for (const kind of kinds) {
    let names: string[]
    try { names = await readdir(join(config.uploadDirectory, kind)) } catch (error) {
      if (isMissingFile(error)) continue
      throw error
    }
    for (const name of names.filter((name) => /^[a-f0-9-]{36}\.review\.json$/.test(name))) {
      let review: Review
      try { review = JSON.parse(await readFile(join(config.uploadDirectory, kind, name), 'utf8')) as Review } catch (error) {
        if (isMissingFile(error)) continue
        throw error
      }
      if ((kind !== 'product-images' || review.headers.join('|') === '款号|产品类目|季节|上新日期') && review.uploadedBy === uploadedBy && pending(review).length) reviews.push(summary(review))
    }
  }
  return reviews
}

async function loadReview(kind: string, id: string, uploadedBy: string): Promise<Review> {
  if (!kinds.includes(kind as ReviewKind) || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)) {
    throw new UploadValidationError('重复数据记录不存在。')
  }
  let review: Review
  try { review = JSON.parse(await readFile(reviewPath(kind as ReviewKind, id), 'utf8')) as Review } catch (error) {
    if (isMissingFile(error)) throw new UploadValidationError('重复数据记录不存在。')
    throw error
  }
  if (kind === 'product-images' && review.headers.join('|') !== '款号|产品类目|季节|上新日期') throw new UploadValidationError('旧商品资料上传已停用 请按SPU明细表头重新上传')
  if (review.uploadedBy !== uploadedBy) throw new UploadValidationError('重复数据记录不存在。')
  return review
}

export async function getUploadReview(kind: string, id: string, uploadedBy: string, groupIndex: number, page: number) {
  const review = await loadReview(kind, id, uploadedBy)
  const groups = pending(review)
  const index = Math.max(0, Math.min(groupIndex, groups.length - 1))
  const group = groups[index]
  const candidatePage = group ? Math.max(1, Math.min(page, Math.ceil(group.candidates.length / 20))) : 1
  return {
    ...summary(review), headers: review.headers, groupIndex: index,
    group: group ? {
      id: group.id, key: group.key, totalRows: group.candidates.length, candidatePage, candidatePages: Math.ceil(group.candidates.length / 20),
      candidates: group.candidates.slice((candidatePage - 1) * 20, candidatePage * 20).map(({ id, location, values }) => ({ id, location, values })),
      differentColumns: review.headers.flatMap((_header, column) => new Set(group.candidates.map((candidate) => candidate.values[column])).size > 1 ? [column] : []),
    } : null,
  }
}

export async function resolveUploadReview(kind: string, id: string, uploadedBy: string, selections: unknown, tracked = false) {
  if (kind === 'promotion') throw new UploadValidationError('推广记录已改为商品ID、日期、场景名字、计划名字、花费相同则自动更新，请按新规则导入。')
  if (!Array.isArray(selections) || !selections.length || selections.length > 100) throw new UploadValidationError('请选择 1 至 100 组正确记录后确认。')
  const lock = `${kind}/${id}`
  if (activeReviews.has(lock)) throw new UploadValidationError('这些记录正在导入，请稍后重试。')
  activeReviews.add(lock)
  let control: UploadImportControl | undefined
  try {
    const stopVersion = tracked ? await uploadStopVersion(uploadedBy) : undefined
    const review = await loadReview(kind, id, uploadedBy)
    const groupsById = new Map(review.groups.map((group) => [group.id, group]))
    const selected = selections.map((selection: unknown) => {
      if (!selection || typeof selection !== 'object' || !('groupId' in selection) || !('rowId' in selection)) throw new UploadValidationError('请选择有效的重复记录。')
      const group = groupsById.get(String(selection.groupId))
      const candidate = group?.candidates.find((row) => row.id === selection.rowId)
      if (!group || !candidate) throw new UploadValidationError('所选行不属于对应的重复组。')
      if (group.resolved && group.resolved !== candidate.id) throw new UploadValidationError('这组记录已经确认，请刷新后查看。')
      return { group, candidate }
    })
    if (new Set(selected.map(({ group }) => group.id)).size !== selected.length) throw new UploadValidationError('同一组重复数据只能选择一条。')
    const fresh = selected.filter(({ group }) => !group.resolved)
    if (fresh.length) {
      control = await archivedImportControl(id, uploadedBy)
      if (!control && tracked) {
        const job = await createUploadImport(uploadedBy, 'product-images', review.file.originalName)
        control = (await claimUploadImport(job.id, uploadedBy, 'product-images', review.file.originalName)).control
        await beginUploadImport(job.id, uploadedBy, review.file)
      }
      if (tracked && control && await uploadStopVersion(uploadedBy) !== stopVersion) control.disconnect()
    }
    const imported = await importSpuDetails({ rows: fresh.map(({ candidate }) => candidate.row as SpuDetailRow), skippedRows: 0 }, undefined, control)
    for (const { group, candidate } of fresh.slice(0, imported.rows)) group.resolved = candidate.id
    await saveReview(review)
    return { imported, review: summary(review), resolvedGroupIds: selected.filter(({ group }) => group.resolved).map(({ group }) => group.id) }
  } catch (error) {
    if (control) await control.fail().catch(() => {})
    throw error
  } finally { activeReviews.delete(lock) }
}

export async function importPendingPromotionReview(id: string, uploadedBy: string, tracked = false) {
  const lock = `promotion/${id}`
  if (activeReviews.has(lock)) throw new UploadValidationError('这些记录正在导入，请稍后重试。')
  activeReviews.add(lock)
  let control: UploadImportControl | undefined
  try {
    const stopVersion = tracked ? await uploadStopVersion(uploadedBy) : undefined
    const review = await loadReview('promotion', id, uploadedBy)
    const groups = pending(review)
    const candidates = groups.flatMap(group => group.candidates).sort((a,b) => {
      const left = /^r(\d+)$/.exec(a.id), right = /^r(\d+)$/.exec(b.id)
      return left && right ? Number(left[1]) - Number(right[1]) : 0
    })
    const parsed = { rows: candidates.map(candidate => candidate.row as Array<string | null>) }
    if (tracked && parsed.rows.length) {
      control = await archivedImportControl(id, uploadedBy)
      if (!control) {
        const job = await createUploadImport(uploadedBy, 'promotion', review.file.originalName)
        control = (await claimUploadImport(job.id, uploadedBy, 'promotion', review.file.originalName)).control
        await beginUploadImport(job.id, uploadedBy, review.file)
      }
      if (await uploadStopVersion(uploadedBy) !== stopVersion) control.disconnect()
    }
    const imported = await importPromotion({ ...parsed, skippedRows: 0 }, undefined, control)
    const processed = new Set(parsed.rows.slice(0, imported.rows).map((row) => JSON.stringify(row)))
    for (const group of groups) {
      if (group.candidates.every((candidate) => processed.has(JSON.stringify(candidate.row)))) group.resolved = 'all-fields'
    }
    await saveReview(review)
    return { imported, review: summary(review) }
  } catch (error) {
    if (control) await control.fail().catch(() => {})
    throw error
  } finally { activeReviews.delete(lock) }
}
