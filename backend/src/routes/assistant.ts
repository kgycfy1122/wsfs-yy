import { Router, type RequestHandler } from 'express'
import type { RowDataPacket } from 'mysql2'
import { database } from '../db.js'
import { requireActiveUser } from '../middleware/require-active-user.js'
import { requireAllowedOrigin } from '../middleware/origin.js'
import { redisClient } from '../redis.js'
import { getDefaultApiBaseUrl, isProvider, resolveApiBaseUrl } from '../ai/providers.js'
import { decryptAiCredential } from '../security/ai-credentials.js'

const router = Router()
const assistantRateLimitScript = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
  return count
`

interface DefaultAgentRow extends RowDataPacket {
  name: string
  provider: string
  api_base_url: string
  model: string
  api_key_ciphertext: string
  api_key_iv: string
  api_key_auth_tag: string
}

interface ChatResponse {
  choices?: Array<{
    message?: {
      content?: unknown
    }
  }>
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .map((part: unknown) => {
      if (!part || typeof part !== 'object' || !('text' in part)) return ''
      return typeof part.text === 'string' ? part.text : ''
    })
    .filter(Boolean)
    .join('\n')
    .trim()
}

router.use(requireActiveUser)
router.use((_request, response, next) => {
  response.setHeader('Cache-Control', 'no-store')
  next()
})

router.post('/query', requireAllowedOrigin, (async (request, response, next) => {
  const body = request.body as { question?: unknown }
  const question = typeof body?.question === 'string' ? body.question.trim() : ''
  if (!question || Array.from(question).length > 2_000 || Buffer.byteLength(question, 'utf8') > 8_000) {
    response.status(400).json({
      error: { code: 'INVALID_QUESTION', message: '请输入问题，长度不超过 2000 个字符。' },
    })
    return
  }

  const userId = request.session.userId
  if (!userId) {
    response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: '请先登录。' } })
    return
  }

  try {
    const count = Number(await redisClient.eval(assistantRateLimitScript, {
      keys: [`operations:ai-query:${userId}`],
      arguments: ['60'],
    }))
    if (count > 20) {
      response.status(429).json({
        error: { code: 'AI_RATE_LIMITED', message: 'AI 查询过于频繁，请稍后再试。' },
      })
      return
    }

    const [agents] = await database.execute<DefaultAgentRow[]>(
      `SELECT name, provider, api_base_url, model, api_key_ciphertext, api_key_iv, api_key_auth_tag
       FROM ai_agents WHERE is_default = 1 ORDER BY updated_at DESC, id DESC LIMIT 1`,
    )
    const agent = agents[0]
    if (!agent) {
      response.status(409).json({
        error: { code: 'AI_NOT_CONFIGURED', message: '请先在系统设置中添加智能体并设为默认。' },
      })
      return
    }

    if (!isProvider(agent.provider)) {
      response.status(409).json({
        error: { code: 'AI_PROVIDER_INVALID', message: '默认智能体的服务商配置无效。' },
      })
      return
    }
    const apiBaseUrl = resolveApiBaseUrl(
      agent.provider,
      agent.api_base_url || getDefaultApiBaseUrl(agent.provider),
    )
    if ('error' in apiBaseUrl) {
      response.status(409).json({
        error: { code: 'AI_ENDPOINT_NOT_CONFIGURED', message: '默认智能体尚未配置有效的 API 地址。' },
      })
      return
    }

    const apiKey = decryptAiCredential({
      ciphertext: agent.api_key_ciphertext,
      iv: agent.api_key_iv,
      authTag: agent.api_key_auth_tag,
    })
    const upstream = await fetch(`${apiBaseUrl.value}/chat/completions`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: agent.model,
        messages: [
          {
            role: 'system',
            content: [
              '你是威思服饰 AI 经营助手，用简洁、清晰的中文回答并进行数据分析。',
              '当前系统尚未接入淘宝、抖音等平台的经营数据，也没有商品、订单、流量、营销或财务业务数据表。',
              '只能分析用户在本次对话中明确提供的数据；不得声称查到了实时店铺数据，不得编造指标、趋势、排行或结论。',
              '用户询问实时经营数据时，明确说明数据源尚未接入，并指出需要连接平台数据或提供导出数据后才能查询分析。',
              '对用户提供的数据，注明依据、计算口径和必要假设；数据不足时先指出缺项。',
            ].join('\n'),
          },
          { role: 'user', content: question },
        ],
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    })

    if (!upstream.ok) {
      const unauthorized = upstream.status === 401 || upstream.status === 403
      const endpointMissing = upstream.status === 404
      const rateLimited = upstream.status === 429
      response.status(unauthorized ? 422 : endpointMissing ? 502 : rateLimited ? 429 : 502).json({
        error: {
          code: unauthorized
            ? 'AI_AUTH_FAILED'
            : endpointMissing
              ? 'AI_ENDPOINT_NOT_FOUND'
              : rateLimited
                ? 'AI_PROVIDER_RATE_LIMITED'
                : 'AI_PROVIDER_UNAVAILABLE',
          message: unauthorized
            ? '默认智能体的 API Key 无效或无权调用模型。'
            : endpointMissing
              ? '默认智能体的 API 地址不支持兼容的对话接口。'
              : rateLimited
                ? 'AI 服务商请求过于频繁，请稍后再试。'
                : 'AI 服务暂时不可用，请稍后重试。',
        },
      })
      return
    }

    let payload: ChatResponse
    try {
      payload = await upstream.json() as ChatResponse
    } catch {
      response.status(502).json({
        error: { code: 'AI_INVALID_RESPONSE', message: 'AI 服务返回格式无效，请检查 API 地址是否兼容。' },
      })
      return
    }
    const answer = textFromContent(payload.choices?.[0]?.message?.content)
    if (!answer) {
      response.status(502).json({
        error: { code: 'AI_EMPTY_RESPONSE', message: 'AI 未返回可显示的回答，请检查模型配置。' },
      })
      return
    }

    response.json({
      answer,
      agentName: agent.name,
      source: 'AI分析',
      answeredAt: new Date().toISOString(),
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      response.status(504).json({ error: { code: 'AI_TIMEOUT', message: 'AI 分析超时，请稍后重试。' } })
      return
    }
    if (error instanceof TypeError) {
      response.status(502).json({ error: { code: 'AI_UNAVAILABLE', message: '无法连接默认智能体，请检查 API 地址和服务器网络。' } })
      return
    }
    next(error)
  }
}) as RequestHandler)

export default router
