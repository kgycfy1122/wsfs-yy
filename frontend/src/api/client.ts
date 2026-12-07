const apiBaseUrl = import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') || '/api'

export function apiUrl(path: string) { return `${apiBaseUrl}/${path.replace(/^\/+/, '')}` }

interface ErrorPayload {
  error?: {
    message?: string
  }
}

export class ApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers)
  if (typeof init?.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  const response = await fetch(apiUrl(path), {
    ...init,
    credentials: 'include',
    headers,
  })

  if (!response.ok) {
    let payload: ErrorPayload = {}
    try {
      payload = (await response.json()) as ErrorPayload
    } catch {
      // Keep a stable error when the server returns a non-JSON response.
    }
    throw new ApiError(
      payload.error?.message || '请求失败，请稍后重试。',
      response.status,
    )
  }

  if (response.status === 204) {
    return undefined as T
  }

  return (await response.json()) as T
}

export interface ImportProgress {
  batch: number
  totalBatches: number
  processedRows: number
  totalRows: number
}

export function uploadFile<T>(path: string, file: File, onProgress: (percent: number) => void, signal: AbortSignal, onImportProgress?: (progress: ImportProgress) => void, importId?: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    let settled = false
    let cursor = 0
    let hasResult = false
    let result: T
    const abort = () => request.abort()
    const cleanup = () => signal.removeEventListener('abort', abort)
    const fail = (error: Error, stop = false) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
      if (stop) request.abort()
    }
    const succeed = (value: T) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }
    const isStream = () => request.getResponseHeader('Content-Type')?.includes('application/x-ndjson') === true
    const readEvents = (final: boolean) => {
      if (settled) return
      const lines = request.responseText.slice(cursor).split('\n')
      if (!final) lines.pop()
      for (const line of lines) {
        cursor += line.length + 1
        if (!line.trim()) continue
        try {
          const event = JSON.parse(line) as { type: string, progress?: ImportProgress, result?: T, error?: { message?: string, status?: number } }
          if (event.type === 'progress' && event.progress) {
            const progress = event.progress
            if (![progress.batch, progress.totalBatches, progress.processedRows, progress.totalRows].every(Number.isSafeInteger)
              || progress.batch < 1 || progress.batch > progress.totalBatches || progress.processedRows < 0 || progress.processedRows > progress.totalRows || progress.totalRows < 1) {
              throw new Error('Invalid import progress')
            }
            onImportProgress?.(progress)
          } else if (event.type === 'complete' && 'result' in event) {
            result = event.result as T
            hasResult = true
          } else if (event.type === 'error') {
            fail(new ApiError(event.error?.message || '导入失败，请重试。', event.error?.status || 500), true)
            return
          } else throw new Error('Invalid import response')
        } catch {
          fail(new ApiError('导入响应异常，请重试。', request.status), true)
          return
        }
      }
      if (final) cursor = request.responseText.length
    }
    request.open('POST', `${apiBaseUrl}/${path.replace(/^\/+/, '')}`)
    request.withCredentials = true
    request.timeout = 10 * 60 * 1000
    request.setRequestHeader('Content-Type', 'application/octet-stream')
    request.setRequestHeader('X-File-Name', encodeURIComponent(file.name))
    if (importId) request.setRequestHeader('X-Upload-Id', importId)
    if (onImportProgress) request.setRequestHeader('Accept', 'application/x-ndjson')
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.min(100, Math.round(event.loaded / event.total * 100)))
    }
    request.onprogress = () => { if (isStream()) readEvents(false) }
    request.onload = () => {
      if (settled) return
      if (isStream()) {
        readEvents(true)
        if (settled) return
        if (!hasResult) fail(new ApiError('导入连接提前结束，请重试。', request.status))
        else succeed(result)
        return
      }
      let payload: T & { error?: { message?: string } }
      try { payload = JSON.parse(request.responseText) } catch {
        fail(new ApiError('上传响应异常，请稍后重试。', request.status))
        return
      }
      if (request.status < 200 || request.status >= 300) {
        fail(new ApiError(payload?.error?.message || '上传失败，请稍后重试。', request.status))
        return
      }
      succeed(payload)
    }
    request.onerror = () => fail(new ApiError('网络连接失败，请检查网络后重试。', 0))
    request.ontimeout = () => fail(new ApiError('上传超时，请重试。', 0))
    request.onabort = () => fail(new DOMException('上传已取消。', 'AbortError'))
    if (signal.aborted) { fail(new DOMException('上传已取消。', 'AbortError')); return }
    signal.addEventListener('abort', abort, { once: true })
    try { request.send(file) } catch { fail(new ApiError('无法开始上传，请重试。', 0)) }
  })
}
