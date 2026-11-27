import { isIP } from 'node:net'

export const aiProviders = {
  openai: { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  deepseek: { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com' },
  qwen: {
    id: 'qwen',
    name: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  },
  openaiCompatible: { id: 'openai-compatible', name: 'OpenAI 兼容中转站', baseUrl: '' },
} as const

export type ProviderId = keyof typeof aiProviders

export function isProvider(value: unknown): value is ProviderId {
  return typeof value === 'string' && Object.hasOwn(aiProviders, value)
}

export function getDefaultApiBaseUrl(provider: string): string {
  return provider in aiProviders
    ? aiProviders[provider as ProviderId].baseUrl
    : ''
}

export function resolveApiBaseUrl(provider: ProviderId, value: unknown) {
  const defaultBaseUrl = aiProviders[provider].baseUrl
  if (value === undefined || value === null || value === '') {
    return defaultBaseUrl
      ? { value: defaultBaseUrl } as const
      : { error: '请填写中转站 API 地址。' } as const
  }
  if (typeof value !== 'string' || value.trim().length > 512) {
    return { error: 'API 地址无效，最多支持 512 个字符。' } as const
  }

  const input = value.trim()
  if (!input) {
    return defaultBaseUrl
      ? { value: defaultBaseUrl } as const
      : { error: '请填写中转站 API 地址。' } as const
  }

  let url: URL
  try {
    url = new URL(input)
  } catch {
    return { error: '请输入完整的 API 地址，例如 https://api.example.com/v1。' } as const
  }

  const hostname = url.hostname.toLowerCase()
  const normalizedHost = hostname.replace(/^\[|\]$/g, '')
  const ipVersion = isIP(normalizedHost)
  const loopback = hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || normalizedHost === '127.0.0.1'
    || normalizedHost === '::1'

  if (url.username || url.password || url.search || url.hash) {
    return { error: 'API 地址不能包含账号密码、查询参数或片段。' } as const
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    return { error: 'API 地址必须使用 HTTPS；仅本机回环地址允许 HTTP。' } as const
  }
  if ((ipVersion && !loopback) || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    return { error: 'API 地址不能指向本地或内网主机。' } as const
  }

  url.pathname = url.pathname.replace(/\/+$/, '')
  return { value: url.toString().replace(/\/$/, '') } as const
}
