import { Router, type RequestHandler } from 'express'
import type { ResultSetHeader, RowDataPacket } from 'mysql2'
import { aiProviders as providers, isProvider, resolveApiBaseUrl, type ProviderId } from '../ai/providers.js'
import { database } from '../db.js'
import { requireAdmin } from '../middleware/admin.js'
import { requireAllowedOrigin } from '../middleware/origin.js'
import { decryptAiCredential, encryptAiCredential } from '../security/ai-credentials.js'

const router = Router()

interface AgentRow extends RowDataPacket {
  id: string
  name: string
  provider: ProviderId
  api_base_url: string
  model: string
  api_key_ciphertext: string
  api_key_iv: string
  api_key_auth_tag: string
  is_default: number
  created_at: Date
  updated_at: Date
}

interface ModelCredentialRow extends RowDataPacket {
  provider: ProviderId
  api_base_url: string
  api_key_ciphertext: string
  api_key_iv: string
  api_key_auth_tag: string
}

interface AgentPayload {
  name?: unknown
  provider?: unknown
  apiBaseUrl?: unknown
  model?: unknown
  apiKey?: unknown
  isDefault?: unknown
}

function validAgentId(value: string): boolean {
  return /^\d{1,20}$/.test(value)
}

function routeAgentId(value: string | string[]): string {
  return Array.isArray(value) ? value[0] ?? '' : value
}

function parseAgentFields(body: AgentPayload) {
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const model = typeof body.model === 'string' ? body.model.trim() : ''
  const provider = body.provider

  if (name.length < 1 || name.length > 80) {
    return { error: '名称需为 1 至 80 个字符。' } as const
  }
  if (!isProvider(provider)) {
    return { error: '请选择有效的服务商。' } as const
  }
  const apiBaseUrl = resolveApiBaseUrl(provider, body.apiBaseUrl)
  if ('error' in apiBaseUrl) return { error: apiBaseUrl.error } as const
  if (model.length < 1 || model.length > 255) {
    return { error: '请选择或填写有效的模型 ID。' } as const
  }

  return {
    value: {
      name,
      model,
      provider,
      apiBaseUrl: apiBaseUrl.value,
      isDefault: body.isDefault === true,
    },
  } as const
}

function publicAgent(agent: AgentRow) {
  return {
    id: String(agent.id),
    name: agent.name,
    provider: agent.provider,
    providerName: providers[agent.provider].name,
    apiBaseUrl: agent.api_base_url || providers[agent.provider].baseUrl,
    model: agent.model,
    hasApiKey: Boolean(agent.api_key_ciphertext),
    isDefault: agent.is_default === 1,
    createdAt: agent.created_at,
    updatedAt: agent.updated_at,
  }
}

function isCredential(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 4096
}

router.use(requireAdmin)
router.use((_request, response, next) => {
  response.setHeader('Cache-Control', 'no-store')
  next()
})

router.get('/providers', (_request, response) => {
  response.json({
    providers: Object.values(providers).map(({ id, name, baseUrl }) => ({ id, name, baseUrl })),
  })
})

router.get('/agents', (async (_request, response, next) => {
  try {
    const [rows] = await database.execute<AgentRow[]>(
      `SELECT CAST(id AS CHAR) AS id, name, provider, api_base_url, model, api_key_ciphertext,
              api_key_iv, api_key_auth_tag, is_default, created_at, updated_at
       FROM ai_agents ORDER BY is_default DESC, updated_at DESC, id DESC`,
    )
    response.json({ agents: rows.map(publicAgent) })
  } catch (error) {
    next(error)
  }
}) as RequestHandler)

router.post('/agents/models', requireAllowedOrigin, (async (request, response, next) => {
  const body = request.body as { provider?: unknown; apiBaseUrl?: unknown; apiKey?: unknown; agentId?: unknown }
  if (!isProvider(body?.provider)) {
    response.status(400).json({ error: { code: 'INVALID_PROVIDER', message: '请选择有效的服务商。' } })
    return
  }

  let requestedBaseUrl = body.apiBaseUrl
  try {
    let apiKey = isCredential(body.apiKey) ? body.apiKey.trim() : ''
    if (!apiKey && typeof body.agentId === 'string' && validAgentId(body.agentId)) {
      const [rows] = await database.execute<ModelCredentialRow[]>(
        `SELECT provider, api_base_url, api_key_ciphertext, api_key_iv, api_key_auth_tag
         FROM ai_agents WHERE id = ? LIMIT 1`,
        [body.agentId],
      )
      const stored = rows[0]
      if (!stored) {
        response.status(404).json({ error: { code: 'AGENT_NOT_FOUND', message: '智能体不存在。' } })
        return
      }
      if (stored.provider !== body.provider) {
        response.status(400).json({ error: { code: 'API_KEY_REQUIRED', message: '更换服务商后，请填写新的 API Key。' } })
        return
      }
      if (body.apiBaseUrl === undefined) requestedBaseUrl = stored.api_base_url
      apiKey = decryptAiCredential({
        ciphertext: stored.api_key_ciphertext,
        iv: stored.api_key_iv,
        authTag: stored.api_key_auth_tag,
      })
    }

    if (!isCredential(apiKey)) {
      response.status(400).json({ error: { code: 'API_KEY_REQUIRED', message: '请先填写 API Key。' } })
      return
    }

    const apiBaseUrl = resolveApiBaseUrl(body.provider, requestedBaseUrl)
    if ('error' in apiBaseUrl) {
      response.status(400).json({ error: { code: 'INVALID_API_BASE_URL', message: apiBaseUrl.error } })
      return
    }

    const upstream = await fetch(`${apiBaseUrl.value}/models`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    if (!upstream.ok) {
      const unauthorized = upstream.status === 401 || upstream.status === 403
      const missingEndpoint = upstream.status === 404
      response.status(unauthorized ? 422 : 502).json({
        error: {
          code: unauthorized ? 'PROVIDER_AUTH_FAILED' : missingEndpoint ? 'MODEL_ENDPOINT_NOT_FOUND' : 'PROVIDER_UNAVAILABLE',
          message: unauthorized
            ? 'API Key 无效或无权读取模型。'
            : missingEndpoint
              ? '模型接口不存在，请检查 API 地址是否为兼容接口根地址（通常以 /v1 结尾）。'
              : '无法连接 API 服务，请检查 API 地址和服务状态。',
        },
      })
      return
    }

    let payload: { data?: unknown }
    try {
      payload = await upstream.json() as { data?: unknown }
    } catch {
      response.status(502).json({ error: { code: 'INVALID_PROVIDER_RESPONSE', message: '接口返回格式无效，请确认地址支持 OpenAI 兼容模型接口。' } })
      return
    }
    const models = Array.isArray(payload.data)
      ? payload.data
        .map((item: unknown) => {
          if (!item || typeof item !== 'object' || !('id' in item)) return null
          const id = item.id
          return typeof id === 'string' && id.length > 0 && id.length <= 255
            ? { id, name: id }
            : null
        })
        .filter((model): model is { id: string; name: string } => model !== null)
        .slice(0, 500)
      : []

    response.json({ models })
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      response.status(504).json({ error: { code: 'PROVIDER_TIMEOUT', message: '读取模型超时，请稍后重试。' } })
      return
    }
    if (error instanceof TypeError) {
      response.status(502).json({ error: { code: 'PROVIDER_UNAVAILABLE', message: '无法连接 API 地址，请确认地址正确且服务器网络可访问。' } })
      return
    }
    next(error)
  }
}) as RequestHandler)

router.post('/agents', requireAllowedOrigin, (async (request, response, next) => {
  const body = request.body as AgentPayload
  const parsed = parseAgentFields(body || {})
  if ('error' in parsed) {
    response.status(400).json({ error: { code: 'INVALID_AGENT', message: parsed.error } })
    return
  }
  if (typeof body.apiKey !== 'string' || !isCredential(body.apiKey)) {
    response.status(400).json({ error: { code: 'API_KEY_REQUIRED', message: '请输入有效的 API Key。' } })
    return
  }

  const encrypted = encryptAiCredential(body.apiKey.trim())
  const connection = await database.getConnection()
  try {
    await connection.beginTransaction()
    const [existing] = await connection.query<RowDataPacket[]>('SELECT id FROM ai_agents FOR UPDATE')
    const isDefault = parsed.value.isDefault || existing.length === 0
    if (isDefault) await connection.execute('UPDATE ai_agents SET is_default = 0')

    const [result] = await connection.execute<ResultSetHeader>(
      `INSERT INTO ai_agents (name, provider, api_base_url, model, api_key_ciphertext, api_key_iv, api_key_auth_tag, is_default)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [parsed.value.name, parsed.value.provider, parsed.value.apiBaseUrl, parsed.value.model, encrypted.ciphertext, encrypted.iv, encrypted.authTag, isDefault ? 1 : 0],
    )
    await connection.commit()

    const [createdRows] = await database.execute<AgentRow[]>(
      `SELECT CAST(id AS CHAR) AS id, name, provider, api_base_url, model, api_key_ciphertext,
              api_key_iv, api_key_auth_tag, is_default, created_at, updated_at
       FROM ai_agents WHERE id = ? LIMIT 1`,
      [result.insertId],
    )
    response.status(201).json({ agent: publicAgent(createdRows[0]) })
  } catch (error) {
    await connection.rollback()
    next(error)
  } finally {
    connection.release()
  }
}) as RequestHandler)

router.put('/agents/:id', requireAllowedOrigin, (async (request, response, next) => {
  const id = routeAgentId(request.params.id)
  if (!validAgentId(id)) {
    response.status(400).json({ error: { code: 'INVALID_AGENT_ID', message: '智能体 ID 无效。' } })
    return
  }

  const body = request.body as AgentPayload
  const parsed = parseAgentFields(body || {})
  if ('error' in parsed) {
    response.status(400).json({ error: { code: 'INVALID_AGENT', message: parsed.error } })
    return
  }
  const rawApiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  if (rawApiKey.length > 4096) {
    response.status(400).json({ error: { code: 'INVALID_API_KEY', message: 'API Key 长度无效。' } })
    return
  }

  const connection = await database.getConnection()
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<AgentRow[]>(
      `SELECT CAST(id AS CHAR) AS id, name, provider, api_base_url, model, api_key_ciphertext,
              api_key_iv, api_key_auth_tag, is_default, created_at, updated_at
       FROM ai_agents WHERE id = ? FOR UPDATE`,
      [id],
    )
    const existing = rows[0]
    if (!existing) {
      await connection.rollback()
      response.status(404).json({ error: { code: 'AGENT_NOT_FOUND', message: '智能体不存在。' } })
      return
    }
    if (!rawApiKey && existing.provider !== parsed.value.provider) {
      await connection.rollback()
      response.status(400).json({ error: { code: 'API_KEY_REQUIRED', message: '更换服务商后，请填写新的 API Key。' } })
      return
    }
    if (rawApiKey && !isCredential(rawApiKey)) {
      await connection.rollback()
      response.status(400).json({ error: { code: 'INVALID_API_KEY', message: 'API Key 长度无效。' } })
      return
    }

    if (parsed.value.isDefault) await connection.execute('UPDATE ai_agents SET is_default = 0')
    const encrypted = rawApiKey ? encryptAiCredential(rawApiKey) : null
    if (encrypted) {
      await connection.execute(
        `UPDATE ai_agents
          SET name = ?, provider = ?, api_base_url = ?, model = ?, api_key_ciphertext = ?, api_key_iv = ?, api_key_auth_tag = ?, is_default = ?
         WHERE id = ?`,
        [parsed.value.name, parsed.value.provider, parsed.value.apiBaseUrl, parsed.value.model, encrypted.ciphertext, encrypted.iv, encrypted.authTag, parsed.value.isDefault ? 1 : 0, id],
      )
    } else {
      await connection.execute(
        'UPDATE ai_agents SET name = ?, provider = ?, api_base_url = ?, model = ?, is_default = ? WHERE id = ?',
        [parsed.value.name, parsed.value.provider, parsed.value.apiBaseUrl, parsed.value.model, parsed.value.isDefault ? 1 : 0, id],
      )
    }
    await connection.commit()

    const [updatedRows] = await database.execute<AgentRow[]>(
      `SELECT CAST(id AS CHAR) AS id, name, provider, api_base_url, model, api_key_ciphertext,
              api_key_iv, api_key_auth_tag, is_default, created_at, updated_at
       FROM ai_agents WHERE id = ? LIMIT 1`,
      [id],
    )
    response.json({ agent: publicAgent(updatedRows[0]) })
  } catch (error) {
    await connection.rollback()
    next(error)
  } finally {
    connection.release()
  }
}) as RequestHandler)

router.delete('/agents/:id', requireAllowedOrigin, (async (request, response, next) => {
  const id = routeAgentId(request.params.id)
  if (!validAgentId(id)) {
    response.status(400).json({ error: { code: 'INVALID_AGENT_ID', message: '智能体 ID 无效。' } })
    return
  }

  try {
    const [result] = await database.execute<ResultSetHeader>('DELETE FROM ai_agents WHERE id = ?', [id])
    if (result.affectedRows === 0) {
      response.status(404).json({ error: { code: 'AGENT_NOT_FOUND', message: '智能体不存在。' } })
      return
    }
    response.status(204).end()
  } catch (error) {
    next(error)
  }
}) as RequestHandler)

export default router
