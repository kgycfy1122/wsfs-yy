import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { config } from './config.js'

export const uploadKinds = ['product-images', 'operations', 'promotion', 'inventory', 'jushuitan-sales'] as const
export type UploadKind = typeof uploadKinds[number]
export const uploadExtensions = ['.csv', '.xls', '.xlsx'] as const

export interface UploadReceipt {
  id: string
  kind: UploadKind
  originalName: string
  size: number
  uploadedAt: string
}

export class UploadValidationError extends Error {}

export function isUploadKind(value: unknown): value is UploadKind {
  return typeof value === 'string' && uploadKinds.some((kind) => kind === value)
}

export function validateUploadName(name: string): string {
  if (!name || name.length > 240 || /[\x00-\x1f\x7f/\\]/.test(name)) {
    throw new UploadValidationError('文件名无效，请重命名后重试。')
  }
  const extension = extname(name).toLowerCase()
  if (!uploadExtensions.some((allowed) => allowed === extension)) {
    throw new UploadValidationError('请选择 CSV、XLS 或 XLSX 文件。')
  }
  return extension
}

export function validateUploadContent(content: Buffer, extension: string) {
  if (!content.length) throw new UploadValidationError('文件为空，请选择包含内容的文件。')
  const zipSignature = Buffer.from([0x50, 0x4b, 0x03, 0x04])
  const oleSignature = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  const sample = content.subarray(0, 4096)
  const utf16 = sample[0] === 0xff && sample[1] === 0xfe
  const utf16BigEndian = sample[0] === 0xfe && sample[1] === 0xff
  const text = sample.toString(utf16 ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '').trimStart()
  const htmlOrXml = /^(?:<\?xml\b|<!doctype\s+html\b|<html\b|<table\b)/i.test(text)
  if (extension === '.xlsx' && !content.subarray(0, 4).equals(zipSignature)) {
    throw new UploadValidationError('XLSX 文件格式不正确，请使用 Excel 重新保存后上传。')
  }
  if (extension === '.xls' && !content.subarray(0, 8).equals(oleSignature) && !htmlOrXml) {
    throw new UploadValidationError('XLS 文件格式不正确，请使用 Excel 重新保存后上传。')
  }
  if (extension === '.csv' && ((!utf16 && !utf16BigEndian && sample.includes(0)) || content.subarray(0, 4).equals(zipSignature) || content.subarray(0, 8).equals(oleSignature))) {
    throw new UploadValidationError('CSV 文件应为文本表格，请检查文件格式后重试。')
  }
}

export async function saveUploadedFile(
  kind: UploadKind,
  originalName: string,
  content: Buffer,
  uploadedBy: string,
  rootDirectory = config.uploadDirectory,
): Promise<UploadReceipt> {
  const extension = validateUploadName(originalName)
  validateUploadContent(content, extension)
  const receipt: UploadReceipt = {
    id: randomUUID(), kind, originalName, size: content.length, uploadedAt: new Date().toISOString(),
  }
  const directory = join(rootDirectory, kind)
  const filePath = join(directory, receipt.id + extension)
  const metadataPath = join(directory, receipt.id + '.json')
  await mkdir(directory, { recursive: true })
  try {
    await writeFile(filePath, content, { flag: 'wx', mode: 0o600 })
    await writeFile(metadataPath, JSON.stringify({ ...receipt, uploadedBy }), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    await Promise.allSettled([rm(filePath, { force: true }), rm(metadataPath, { force: true })])
    throw error
  }
  return receipt
}

export async function discardUploadedFile(receipt: UploadReceipt) {
  const directory = join(config.uploadDirectory, receipt.kind)
  const extension = validateUploadName(receipt.originalName)
  await Promise.all([
    rm(join(directory, receipt.id + extension), { force: true }),
    rm(join(directory, receipt.id + '.json'), { force: true }),
    rm(join(directory, receipt.id + '.review.json'), { force: true }),
  ])
}
