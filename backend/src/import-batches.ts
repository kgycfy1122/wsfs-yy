import { config } from './config.js'

export interface ImportProgress {
  batch: number
  totalBatches: number
  processedRows: number
  totalRows: number
}

export async function writeImportBatches<T>(
  rows: T[],
  write: (rows: T[]) => Promise<unknown>,
  onProgress?: (progress: ImportProgress) => void,
  shouldStop?: () => Promise<boolean>,
): Promise<number> {
  const batchRows = config.uploadImportBatchRows
  const totalBatches = Math.ceil(rows.length / batchRows)
  let processed = 0
  for (let start = 0; start < rows.length; start += batchRows) {
    const batch = Math.floor(start / batchRows) + 1
    const end = Math.min(start + batchRows, rows.length)
    onProgress?.({ batch, totalBatches, processedRows: start, totalRows: rows.length })
    for (let offset = start; offset < end; offset += 250) {
      if (await shouldStop?.()) return Math.ceil(processed / batchRows)
      const next = Math.min(offset + 250, end)
      await write(rows.slice(offset, next))
      processed = next
      onProgress?.({ batch, totalBatches, processedRows: next, totalRows: rows.length })
    }
  }
  return totalBatches
}
