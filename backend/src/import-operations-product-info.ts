import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'
import { config } from './config.js'
import { database } from './db.js'
import { redisClient } from './redis.js'
import { flushTaobaoSourceNotifications, notifyTaobaoSourceChanged } from './taobao-source-events.js'

export const operationsProductInfoFields = ['商品ID', '货号', '上新日期', '季节', '图片', '淘宝类目', 'SPU运营状态', '一口价'] as const
const tableId = 'tblkaJgUIVPt3YZW', viewId = 'vewk0ylJor'
const quote = (value: string) => '`' + value + '`'
type SourceRow = Array<string | null>
interface SourcePage {
  offset: number; rev: number; timezone: string; has_more: boolean
  data: unknown[][]; field_id_list: string[]; record_id_list: string[]
  query_context: { record_scope: string; field_scope: string }
}
interface Snapshot {
  baseToken: string; tableId: string; viewId: string
  metadata: { table: { id: string }; fields: Array<{ id: string; name: string }> }
  pages: SourcePage[]
}
interface Image { filename: string; data: Buffer }
interface ProductSource { rows: SourceRow[]; images: Image[]; readRows: number; duplicates: number; revision: number; nullStyleRows: number }

function optionalText(value: unknown, maximum: number): string | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string') throw new Error('来源不是文本')
  const text = value.trim()
  if (!text || text === '\\N') return null
  if ([...text].length > maximum) throw new Error('来源文本超出字段长度')
  return text
}
export function operationsProductDate(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string') throw new Error('上新日期不是有效日期')
  const inputDay = value.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inputDay) || !Number.isFinite(Date.parse(inputDay + 'T00:00:00Z'))
    || new Date(inputDay + 'T00:00:00Z').toISOString().slice(0, 10) !== inputDay) throw new Error('上新日期无效')
  let date = value
  if (/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value))) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(value))
    const part = (type: string) => parts.find(item => item.type === type)?.value
    date = `${part('year')}-${part('month')}-${part('day')}`
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date + 'T00:00:00Z'))
    || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) throw new Error('上新日期无效')
  return date
}
function price(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isSafeInteger(Math.round(value * 100))
    || Math.abs(value * 100 - Math.round(value * 100)) > 0.00001) throw new Error('一口价不是可精确保存的两位小数金额')
  return value.toFixed(2)
}
export function productImageExtension(data: Buffer): string {
  if (data.length >= 12 && data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP') return '.webp'
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return '.png'
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return '.jpg'
  if (['GIF87a', 'GIF89a'].includes(data.subarray(0, 6).toString())) return '.gif'
  throw new Error('附件不是支持的商品图片')
}

export async function readOperationsProductInfoSource(directory: string): Promise<ProductSource> {
  const source = JSON.parse(await readFile(join(directory, 'source.json'), 'utf8')) as Snapshot
  if (source.baseToken !== 'ShtTbpEyyaqfGmsinKqcSAUanbh' || source.tableId !== tableId || source.viewId !== viewId
    || source.metadata?.table?.id !== tableId || !Array.isArray(source.pages) || !source.pages.length) throw new Error('来源表或视图与本次授权不符')
  const fieldIds = operationsProductInfoFields.map(name => {
    const matches = source.metadata.fields.filter(field => field.name === name)
    if (matches.length !== 1) throw new Error('来源字段不能唯一定位：' + name)
    return matches[0]!.id
  })
  if (new Set(fieldIds).size !== fieldIds.length) throw new Error('来源字段ID重复')
  const records = new Set<string>(), rows = new Map<string, SourceRow>(), images = new Map<string, Image>()
  let offset = 0, revision: number | undefined, duplicates = 0
  for (const [pageIndex, page] of source.pages.entries()) {
    if (page.offset !== offset || page.timezone !== 'Asia/Shanghai' || !Number.isSafeInteger(page.rev)
      || page.has_more !== (pageIndex < source.pages.length - 1) || page.query_context?.record_scope !== 'view_filtered_records'
      || page.query_context?.field_scope !== 'selected_fields' || !Array.isArray(page.data)
      || page.data.length !== page.record_id_list?.length || (!page.data.length && page.has_more)) throw new Error('来源分页不完整或范围不符')
    revision ??= page.rev
    if (revision !== page.rev) throw new Error('来源分页版本不一致')
    const positions = fieldIds.map(id => page.field_id_list.indexOf(id))
    if (positions.some(position => position < 0)) throw new Error('来源分页缺少字段')
    for (const [index, raw] of page.data.entries()) {
      const recordId = page.record_id_list[index]!
      if (!recordId || records.has(recordId) || raw.length !== page.field_id_list.length) throw new Error('来源记录重复或字段不完整')
      records.add(recordId)
      const values = positions.map(position => raw[position])
      try {
        const id = optionalText(values[0], 128)
        if (!id || !/^\d+$/.test(id) || /^0+$/.test(id)) throw new Error('缺少有效商品ID')
        const files = values[4] ?? []
        if (!Array.isArray(files)) throw new Error('图片字段不是附件列表')
        const links: string[] = []
        for (const file of files as Array<{ file_token: string; name: string; size: number }>) {
          const suffix = extname(file.name).toLowerCase()
          if (!/^[A-Za-z0-9]+$/.test(file.file_token) || !['.webp', '.png', '.jpg', '.jpeg', '.gif'].includes(suffix)
            || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > config.uploadMaxBytes) throw new Error('图片附件信息无效')
          const data = await readFile(join(directory, 'attachments', file.file_token + suffix))
          const extension = productImageExtension(data)
          if (data.length !== file.size || (suffix === '.jpeg' ? '.jpg' : suffix) !== extension) throw new Error('图片缺失、大小或格式不符')
          const filename = createHash('sha256').update(data).digest('hex') + extension
          images.set(filename, { filename, data })
          links.push('/api/taobao/product-images/' + filename)
        }
        const state = values[6]
        if (state !== null && state !== undefined && (!Array.isArray(state) || state.length > 1)) throw new Error('SPU运营状态不是单选值')
        const row: SourceRow = [id, optionalText(values[1], 255), operationsProductDate(values[2]), optionalText(values[3], 64),
          links.length > 1 ? JSON.stringify(links) : links[0] ?? null, optionalText(values[5], 255),
          optionalText(Array.isArray(state) ? state[0] : null, 128), price(values[7])]
        const previous = rows.get(id)
        if (previous && JSON.stringify(previous) !== JSON.stringify(row)) throw new Error('同一商品ID存在冲突资料：' + id)
        if (previous) duplicates++
        rows.set(id, row)
      } catch (error) { throw new Error(recordId + '：' + (error as Error).message) }
    }
    offset += page.data.length
  }
  if (!rows.size) throw new Error('来源为空，未导入')
  return { rows: [...rows.values()], images: [...images.values()], readRows: offset, duplicates, revision: revision!,
    nullStyleRows: [...rows.values()].filter(row => row[1] === null).length }
}

export async function importOperationsProductInfo(source: ProductSource, apply: boolean, executor?: PoolConnection) {
  if (!source.rows.length || new Set(source.rows.map(row => row[0])).size !== source.rows.length) throw new Error('导入来源为空或存在重复商品ID')
  for (const image of source.images) {
    if (image.filename !== createHash('sha256').update(image.data).digest('hex') + productImageExtension(image.data)) throw new Error('商品图片文件名校验失败')
  }
  const connection = executor ?? await database.getConnection()
  const columns = operationsProductInfoFields.map(quote).join(', ')
  const different = operationsProductInfoFields.slice(1).map(field => `NOT (CAST(t.${quote(field)} AS BINARY) <=> CAST(s.${quote(field)} AS BINARY))`).join(' OR ')
  const lockName = 'operations-product-import:' + createHash('sha256').update(config.database.name).digest('hex').slice(0, 32)
  let locked = false, transaction = false, filesCreated = 0
  try {
    const [locks] = await connection.query<RowDataPacket[]>('SELECT GET_LOCK(?, 10) acquired', [lockName])
    if (Number(locks[0]?.acquired) !== 1) throw new Error('已有运营商品信息导入正在进行')
    locked = true
    await connection.query('CREATE TEMPORARY TABLE operations_product_info_stage LIKE `运营商品信息`')
    for (let offset = 0; offset < source.rows.length; offset += 200) {
      await connection.query(`INSERT INTO operations_product_info_stage (${columns}) VALUES ?`, [source.rows.slice(offset, offset + 200)])
    }
    await connection.beginTransaction(); transaction = true
    const [before] = await connection.query<RowDataPacket[]>('SELECT `商品ID` FROM `运营商品信息` FOR UPDATE')
    const [matches] = await connection.query<RowDataPacket[]>(`SELECT COUNT(*) matched, COALESCE(SUM(${different}), 0) changed
      FROM \`运营商品信息\` t JOIN operations_product_info_stage s ON s.\`商品ID\`=t.\`商品ID\``)
    const matched = Number(matches[0]!.matched), changed = Number(matches[0]!.changed)
    const receipt = { applied: apply, sourceRows: source.readRows, uniqueProducts: source.rows.length, duplicates: source.duplicates,
      insertedRows: source.rows.length - matched, updatedRows: changed, unchangedRows: matched - changed,
      nullStyleRows: source.nullStyleRows, uniqueImages: source.images.length, sourceRevision: source.revision }
    if (!apply) { await connection.rollback(); transaction = false; return receipt }

    const imageDirectory = join(config.uploadDirectory, '.operations-product-images')
    await mkdir(imageDirectory, { recursive: true })
    for (const image of source.images) {
      try { await writeFile(join(imageDirectory, image.filename), image.data, { flag: 'wx' }); filesCreated++ }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        const existing = await readFile(join(imageDirectory, image.filename))
        if (!existing.equals(image.data)) throw new Error('同名商品图片内容冲突')
      }
    }
    const assignments = operationsProductInfoFields.slice(1).map(field => `${quote(field)}=VALUES(${quote(field)})`).join(', ')
    await connection.query(`INSERT INTO \`运营商品信息\` (${columns}) SELECT ${columns} FROM operations_product_info_stage WHERE TRUE
      ON DUPLICATE KEY UPDATE ${assignments}`)
    const [mismatches] = await connection.query<RowDataPacket[]>(`SELECT COUNT(*) total FROM operations_product_info_stage s
      LEFT JOIN \`运营商品信息\` t ON t.\`商品ID\`=s.\`商品ID\` WHERE t.\`商品ID\` IS NULL OR ${different}`)
    const [after] = await connection.query<RowDataPacket[]>('SELECT COUNT(*) total FROM `运营商品信息`')
    if (Number(mismatches[0]!.total) !== 0 || Number(after[0]!.total) !== before.length + receipt.insertedRows) throw new Error('运营商品信息导入复核失败，已回滚')
    await connection.commit(); transaction = false
    if (receipt.insertedRows + receipt.updatedRows > 0) notifyTaobaoSourceChanged()
    return { ...receipt, filesCreated, targetRows: Number(after[0]!.total), mismatchRows: 0 }
  } catch (error) { if (transaction) await connection.rollback(); throw error }
  finally {
    await connection.query('DROP TEMPORARY TABLE IF EXISTS operations_product_info_stage').catch(() => {})
    if (locked) await connection.query('SELECT RELEASE_LOCK(?)', [lockName]).catch(() => {})
    if (!executor) connection.release()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const index = process.argv.indexOf('--source')
    if (index < 0 || !process.argv[index + 1]) throw new Error('请通过--source指定已完整导出的来源目录')
    const directory = resolve(process.argv[index + 1]!)
    const source = await readOperationsProductInfoSource(directory)
    if (process.argv.includes('--apply')) await redisClient.connect()
    const receipt = await importOperationsProductInfo(source, process.argv.includes('--apply'))
    await writeFile(join(directory, receipt.applied ? 'receipt.json' : 'preview.json'), JSON.stringify(receipt, null, 2))
    console.log(JSON.stringify(receipt, null, 2))
  } catch (error) { console.error((error as Error).message); process.exitCode = 1 }
  finally {
    await flushTaobaoSourceNotifications()
    if (redisClient.isOpen) await redisClient.quit()
    await database.end()
  }
}
