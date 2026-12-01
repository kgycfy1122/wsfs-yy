import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export type JushuitanRecord = Record<string, unknown>
export interface JushuitanPage {
  datas?: JushuitanRecord[]
  inventorys?: JushuitanRecord[]
  data_count?: number
  has_next?: boolean
}
export interface JushuitanApi {
  query(path: '/open/sku/query' | '/open/inventory/query', biz: Record<string, unknown>, signal?: AbortSignal): Promise<JushuitanPage>
}
export interface JushuitanClientOptions {
  baseUrl: string
  appKey: string
  appSecret: string
  accessToken: string
  refreshToken?: string
  intervalMs: number
  timeoutMs: number
}

export function redactJushuitanError(error: unknown, secrets: string[]) {
  let message = error instanceof Error ? error.message : String(error)
  for (const secret of secrets.filter(Boolean).sort((a, b) => b.length - a.length)) {
    message = message.replaceAll(secret, '[redacted]').replaceAll(encodeURIComponent(secret), '[redacted]')
  }
  return message.slice(0, 1500)
}

export function parseJushuitanJson(text: string): unknown {
  return JSON.parse(text, (_key: string, value: unknown, context?: { source: string }) => {
    if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)) {
      if (!context?.source || !/^-?\d+$/.test(context.source)) throw new Error('Unsafe integer in Jushuitan response')
      return context.source
    }
    return value
  })
}

export function createJushuitanClient(options: JushuitanClientOptions, dependencies: {
  fetch?: typeof fetch
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>
  now?: () => number
} = {}): JushuitanApi {
  const base = new URL(options.baseUrl)
  if (base.protocol !== 'https:' || !['openapi.jushuitan.com', 'dev-api.jushuitan.com'].includes(base.hostname)
    || base.username || base.password || base.port && base.port !== '443') throw new Error('Unapproved Jushuitan HTTPS origin')
  if (!options.appKey || !options.appSecret || !options.accessToken) throw new Error('聚水潭凭证未配置完整')
  const request = dependencies.fetch ?? fetch
  const wait = dependencies.wait ?? (async (ms, signal) => { if (ms > 0) await delay(ms, undefined, { signal }) })
  const now = dependencies.now ?? Date.now
  const secrets = [options.appKey, options.appSecret, options.accessToken, options.refreshToken ?? '']
  let lastRequest = 0
  return {
    async query(endpoint, biz, signal) {
      if (!['/open/sku/query', '/open/inventory/query'].includes(endpoint)) throw new Error('Unsupported Jushuitan endpoint')
      for (let attempt = 0; attempt < 4; attempt++) {
        signal?.throwIfAborted()
        await wait(Math.max(0, lastRequest + options.intervalMs - now()), signal)
        lastRequest = now()
        const params: Record<string, string> = { app_key: options.appKey, access_token: options.accessToken,
          timestamp: String(Math.floor(now() / 1000)), charset: 'utf-8', version: '2', biz: JSON.stringify(biz) }
        params.sign = createHash('md5').update(options.appSecret + Object.keys(params).sort().map(key => key + params[key]).join('')).digest('hex')
        let response: Response, json: Record<string, unknown>
        try {
          response = await request(new URL(endpoint, base.origin), { method: 'POST', redirect: 'error',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' }, body: new URLSearchParams(params),
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]) : AbortSignal.timeout(options.timeoutMs) })
          json = parseJushuitanJson(await response.text()) as Record<string, unknown>
          if (!json || typeof json !== 'object') throw new Error('Invalid Jushuitan response')
        } catch (error) {
          if (signal?.aborted) throw signal.reason
          if (attempt === 3) throw new Error(redactJushuitanError(error, secrets))
          await wait(2000 * (attempt + 1), signal)
          continue
        }
        if (response.status === 429 || [199, 200].includes(Number(json.code))) {
          if (attempt === 3) throw new Error('聚水潭调用频次限制，稍后从同步断点重试')
          await wait(30_000, signal)
          continue
        }
        if (!response.ok || Number(json.code) !== 0 || !json.data || typeof json.data !== 'object') {
          throw new Error(`聚水潭接口错误 ${String(json.code)}：${redactJushuitanError(json.msg ?? json.message ?? '请求失败', secrets)}`)
        }
        const page = json.data as JushuitanPage
        const rows = endpoint === '/open/sku/query' ? page.datas : page.inventorys
        if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
          throw new Error('聚水潭响应缺少商品记录数组，未推进同步进度')
        }
        return page
      }
      throw new Error('聚水潭接口重试未完成')
    },
  }
}
