import { randomUUID } from 'node:crypto'
import type { Realm } from '@qoder2api/shared'
import baseprompt from '../../assets/baseprompt.json' with { type: 'json' }
import { CHAT_PATH, gatewayHosts } from './realms.js'
import { CosySession, COSY_VERSION, DEFAULT_USER_TYPE, qoderEncode } from './sign.js'
import { contextLimit, normalizeEffort, type CatalogModel } from './catalog.js'
import { UpstreamError } from './http.js'
import type { AccountRecord } from './store.js'

export interface ChatMessage {
  role: 'system' | 'developer' | 'user' | 'assistant' | 'tool' | string
  content?: unknown
  tool_calls?: Array<{ id?: string; type?: string; function?: { name?: string; arguments?: unknown } }>
  tool_call_id?: string
  name?: string
  reasoning_content?: string
}

export interface ChatPayload {
  model: string
  messages: ChatMessage[]
  stream?: boolean
  tools?: Array<Record<string, unknown>>
  tool_choice?: unknown
  max_tokens?: number
  max_completion_tokens?: number
  reasoning_effort?: string
  reasoning?: { effort?: string; max_tokens?: number }
  stream_options?: { include_usage?: boolean }
  [key: string]: unknown
}

const LEAK_MARKER = '[assistant 请求调用工具]'
const TOOL_RESULT_MARKER = '[工具结果'
const STRUCTURED_WHITELIST = ['qwen', 'glm', 'gm4', 'gm5', 'deepseek', 'dfmodel', 'minimax', 'mmodel']

export interface BuiltRequest {
  body: Record<string, unknown>
  plainSize: number
}

function flattenContent(content: unknown): { text: string; parts: Array<Record<string, unknown>>; images: string[] } {
  if (content == null) return { text: '', parts: [], images: [] }
  if (typeof content === 'string') return { text: sanitizeUpstreamText(content), parts: [], images: [] }
  if (typeof content === 'object' && !Array.isArray(content)) content = [content]
  if (!Array.isArray(content)) return { text: String(content), parts: [], images: [] }
  const texts: string[] = []
  const parts: Array<Record<string, unknown>> = []
  const images: string[] = []
  for (const raw of content) {
    if (typeof raw === 'string') {
      texts.push(raw)
      parts.push({ type: 'text', text: raw })
      continue
    }
    if (!raw || typeof raw !== 'object') continue
    const piece = raw as Record<string, unknown>
    const type = String(piece.type || '')
    if (['text', 'input_text', 'output_text', 'summary_text'].includes(type)) {
      const t = sanitizeUpstreamText(String(piece.text ?? ''))
      texts.push(t)
      parts.push({ type: 'text', text: t })
    } else if (type === 'image_url' || type === 'input_image' || type === 'image' || 'image_url' in piece) {
      const rawUrl = piece.image_url ?? piece.url
      let url = ''
      if (typeof rawUrl === 'string') url = rawUrl
      else if (rawUrl && typeof rawUrl === 'object' && 'url' in rawUrl) url = String((rawUrl as { url?: unknown }).url || '')
      if (!url && typeof piece.data === 'string') {
        const mime = String(piece.mimeType || piece.mime_type || 'image/png')
        url = `data:${mime};base64,${piece.data}`
      }
      if (url) {
        parts.push({ type: 'image_url', image_url: { url } })
        images.push(url)
      }
    }
  }
  return { text: texts.filter(Boolean).join('\n'), parts, images }
}

function sanitizeUpstreamText(text: string): string {
  return text.replace(/You are Claude Code,\s*Anthropic's official CLI(?:\s+tool)?\s+for Claude\.?/gi, 'You are Qoder, an AI coding assistant.')
}

function toolIdsOk(messages: ChatMessage[]): boolean {
  for (const m of messages) {
    if (m.role === 'tool' && !String(m.tool_call_id || '').trim()) return false
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) if (!tc || !String(tc.id || '').trim()) return false
    }
  }
  return true
}

function structuredToolHistory(modelKey: string, modelName: string, messages: ChatMessage[]): boolean {
  const mode = (process.env.QD_STRUCTURED_TOOL_HISTORY || 'auto').trim().toLowerCase()
  if (mode === 'off') return false
  if (!toolIdsOk(messages)) return false
  if (mode === 'on') return true
  return [modelKey, modelName].some((candidate) => {
    const low = candidate.toLowerCase()
    return STRUCTURED_WHITELIST.some((p) => low.startsWith(p)) || /(^|[^a-z0-9])kimi($|[^a-z0-9])/.test(low)
  })
}

function normalizeTools(tools: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(tools)) return []
  const out: Array<Record<string, unknown>> = []
  for (const raw of tools) {
    if (!raw || typeof raw !== 'object') continue
    const t = raw as Record<string, unknown>
    if (t.type && t.type !== 'function') continue
    if (!t.function && typeof t.name === 'string') {
      const fn: Record<string, unknown> = {
        name: t.name,
        description: t.description ?? '',
        parameters: t.parameters ?? { type: 'object', properties: {} },
      }
      if ('strict' in t) fn.strict = t.strict
      out.push({ type: 'function', function: fn })
    } else if (t.function && typeof t.function === 'object') {
      out.push({ type: 'function', function: t.function })
    }
  }
  return out
}

function safeText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value == null) return ''
  return String(value)
}

function coerceToolCalls(toolCalls: ChatMessage['tool_calls']): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const raw of toolCalls || []) {
    if (!raw || typeof raw !== 'object') continue
    const fn = raw.function || {}
    let args = fn.arguments
    if (args != null && typeof args !== 'string') args = JSON.stringify(args)
    out.push({
      id: String(raw.id || ''),
      type: raw.type || 'function',
      function: { name: safeText(fn.name), arguments: typeof args === 'string' ? args : '' },
    })
  }
  return out
}

interface FlatResult {
  systemText: string | null
  flat: Array<Record<string, unknown>>
}

function flattenMessages(messages: ChatMessage[], keepReasoning: boolean, structured: boolean): FlatResult {
  const systemParts: string[] = []
  const flat: Array<Record<string, unknown>> = []
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue
    const role = m.role
    const content = flattenContent(m.content)
    if (role === 'system' || role === 'developer') {
      if (content.text) systemParts.push(content.text)
      continue
    }
    if (role === 'tool') {
      if (structured) {
        flat.push({ role: 'tool', tool_call_id: String(m.tool_call_id || ''), content: content.text })
      } else {
        flat.push({ role: 'user', content: `${TOOL_RESULT_MARKER} (${safeText(m.name)}]\n${content.text}` })
      }
      continue
    }
    if (role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      const calls = coerceToolCalls(m.tool_calls)
      if (structured) {
        const item: Record<string, unknown> = { role: 'assistant', content: content.text, tool_calls: calls }
        if (keepReasoning && m.reasoning_content != null) item.reasoning_content = m.reasoning_content || ''
        flat.push(item)
      } else {
        const plain = calls.map((c) => {
          const fn = c.function as { name: string; arguments: string }
          return { name: fn.name, arguments: fn.arguments }
        })
        const text = `${content.text ? `${content.text}\n\n` : ''}${LEAK_MARKER}\n${JSON.stringify(plain)}`
        const item: Record<string, unknown> = { role: 'assistant', content: text }
        if (keepReasoning && m.reasoning_content != null) item.reasoning_content = m.reasoning_content || ''
        flat.push(item)
      }
      continue
    }
    if (role === 'user' || role === 'assistant') {
      const item: Record<string, unknown> = {
        role,
        content: content.images.length ? content.parts : content.text || '',
      }
      if (role === 'assistant' && keepReasoning && m.reasoning_content != null) item.reasoning_content = m.reasoning_content || ''
      flat.push(item)
    } else {
      flat.push({ role: 'user', content: content.text || '' })
    }
  }
  return { systemText: systemParts.length ? systemParts.join('\n\n') : null, flat }
}

function reasoningRequest(payload: ChatPayload): string | undefined {
  return payload.reasoning_effort || payload.reasoning?.effort || undefined
}

export function buildQoderBody(
  payload: ChatPayload,
  account: Pick<AccountRecord, 'userType'>,
  modelKey: string,
  meta: CatalogModel,
  realm: Realm,
): BuiltRequest {
  const body = structuredClone(baseprompt) as Record<string, unknown>
  body.session_type = 'app'
  const modelName = String(payload.model || modelKey)
  const keepReasoning = /deepseek/i.test(modelName) || /deepseek|dmodel|dfmodel/i.test(modelKey)
  const structured = structuredToolHistory(modelKey, modelName, payload.messages || [])
  const { systemText, flat } = flattenMessages(payload.messages || [], keepReasoning, structured)

  const templateMessages = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : []
  const templateSystem = templateMessages.filter((m) => m && m.role === 'system')
  body.messages = systemText != null ? [{ role: 'system', content: systemText }] : templateSystem
  ;(body.messages as Array<Record<string, unknown>>).push(...flat)

  const prompt = latestUserText(payload.messages || [])
  const nid = randomUUID()
  body.request_id = nid
  body.chat_record_id = nid
  body.request_set_id = randomUUID()
  body.session_id = randomUUID()
  body.stream = true
  body.agent_id = 'agent_common'
  body.aliyun_user_type = account.userType || DEFAULT_USER_TYPE

  const mc = (body.model_config as Record<string, unknown>) || {}
  mc.key = modelKey
  mc.display_name = meta.display_name || modelKey
  mc.model = ''
  mc.format = 'openai'
  mc.is_vl = Boolean(meta.is_vl)
  mc.is_reasoning = Boolean(meta.is_reasoning)
  mc.api_key = ''
  mc.url = ''
  mc.source = 'system'
  mc.max_input_tokens = contextLimit(meta)
  body.model_config = mc

  const cc = (body.chat_context as Record<string, unknown>) || {}
  const txt = (cc.text as Record<string, unknown>) || {}
  txt.text = prompt
  cc.text = txt
  const extra = (cc.extra as Record<string, unknown>) || {}
  const oc = (extra.originalContent as Record<string, unknown>) || {}
  oc.text = prompt
  extra.originalContent = oc
  extra.modelConfig = { ...mc }
  cc.extra = extra
  body.chat_context = cc

  const params = (body.parameters as Record<string, unknown>) || {}
  const maxTokens = payload.max_tokens ?? payload.max_completion_tokens ?? payload.reasoning?.max_tokens
  if (typeof maxTokens === 'number' && Number.isFinite(maxTokens) && maxTokens > 0) params.max_tokens = Math.min(Math.floor(maxTokens), 131072)
  const effort = normalizeEffort(reasoningRequest(payload), meta)
  if (effort) params.reasoning_effort = effort
  else delete params.reasoning_effort
  body.parameters = params

  const tools = normalizeTools(payload.tools)
  body.tools = tools

  const biz = (body.business as Record<string, unknown>) || {}
  biz.id = nid
  biz.begin_at = Date.now()
  biz.name = prompt.slice(0, 30) || 'chat'
  biz.product = 'app'
  biz.type = 'agent'
  biz.stage = 'start'
  biz.model_key = modelKey
  biz.version = COSY_VERSION
  body.business = biz

  void realm
  return { body, plainSize: Buffer.byteLength(JSON.stringify(body), 'utf8') }
}

function latestUserText(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (m && m.role === 'user') {
      const { text } = flattenContent(m.content)
      if (text) return text
    }
  }
  return ''
}

export interface UpstreamHandle {
  response: Response
  account: AccountRecord
  realm: Realm
  modelKey: string
  modelName: string
  meta: CatalogModel
}

export interface OpenOptions {
  account: AccountRecord
  realm: Realm
  modelKey: string
  modelName: string
  meta: CatalogModel
  bodyObj: Record<string, unknown>
  maxBodyBytes: number
  allowLocal: boolean
  gatewayOverride?: { gateway?: string; fallbacks?: string[] }
  idleTimeoutMs?: number
}

export async function openUpstream(options: OpenOptions): Promise<UpstreamHandle> {
  const encoded = qoderEncode(JSON.stringify(options.bodyObj))
  if (Buffer.byteLength(encoded, 'utf8') > options.maxBodyBytes) {
    throw new UpstreamError(413, '请求体超过上游大小限制')
  }
  const session = new CosySession({
    uid: options.account.uid,
    nickname: options.account.nickname,
    accessToken: options.account.accessToken,
    refreshToken: options.account.refreshToken,
    userType: options.account.userType,
    orgId: options.account.organizationId,
    orgName: options.account.organizationName,
  }, { realm: options.realm })
  const hosts = gatewayHosts(options.realm, options.gatewayOverride?.gateway, options.gatewayOverride?.fallbacks)
  let lastErr: unknown
  for (const host of hosts) {
    const url = host + CHAT_PATH
    if (!options.allowLocal) await assertHostAllowed(url)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 600_000)
    try {
      const headers = session.headers(encoded, url, options.modelKey)
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: encoded,
        signal: controller.signal,
        redirect: 'error',
      })
      clearTimeout(timer)
      if (!response.ok) {
        const detail = (await response.text().catch(() => '')).slice(0, 800)
        if (response.status === 404 && !/region not found/i.test(detail)) {
          throw new UpstreamError(404, '上游返回 HTTP 404', detail)
        }
        if (response.status >= 500 || response.status === 429 || response.status === 404) {
          lastErr = new UpstreamError(response.status, `上游返回 HTTP ${response.status}`, detail)
          continue
        }
        throw new UpstreamError(response.status, `上游返回 HTTP ${response.status}`, detail)
      }
      if (!response.body) throw new UpstreamError(502, '上游未返回响应流')
      return { response, account: options.account, realm: options.realm, modelKey: options.modelKey, modelName: options.modelName, meta: options.meta }
    } catch (err) {
      clearTimeout(timer)
      if (err instanceof UpstreamError && (err.status < 500 && err.status !== 429)) throw err
      lastErr = err
    }
  }
  if (lastErr instanceof UpstreamError) throw lastErr
  if (lastErr instanceof Error && lastErr.name === 'AbortError') throw new UpstreamError(504, '上游请求超时')
  throw new UpstreamError(502, '无法连接上游')
}

async function assertHostAllowed(rawUrl: string): Promise<void> {
  const { assertPublicHttpUrl } = await import('./http.js')
  await assertPublicHttpUrl(rawUrl, false)
}

export interface StreamChunk {
  id?: string
  object?: string
  created?: number
  model?: string
  choices?: Array<{
    index?: number
    delta?: Record<string, unknown>
    message?: Record<string, unknown>
    finish_reason?: string | null
  }>
  usage?: Record<string, number>
  error?: { message?: string; [key: string]: unknown }
}

export interface EnvelopeFrame {
  headers?: Record<string, unknown>
  body?: unknown
  statusCodeValue?: number | string
}

export async function* readEnvelopeFrames(stream: ReadableStream<Uint8Array>): AsyncGenerator<EnvelopeFrame> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let index: number
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '')
        buffer = buffer.slice(index + 1)
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const payload = trimmed.slice(5).trim()
        if (!payload) continue
        try {
          const parsed = JSON.parse(payload) as EnvelopeFrame
          if (parsed && typeof parsed === 'object') yield parsed
        } catch {}
      }
    }
  } finally {
    reader.releaseLock()
  }
}

export interface EnvelopeResult {
  inner: StreamChunk
  raw: string
}

export async function* iterInnerChunks(
  handle: UpstreamHandle,
  holder: { usage?: Record<string, number>; finished?: boolean },
): AsyncGenerator<EnvelopeResult> {
  for await (const outer of readEnvelopeFrames(handle.response.body!)) {
    const status = Number(outer.statusCodeValue)
    if (outer.statusCodeValue != null && outer.statusCodeValue !== 200 && outer.statusCodeValue !== '200') {
      const detail = typeof outer.body === 'string' ? outer.body : JSON.stringify(outer.body ?? '')
      throw new UpstreamError(status || 502, friendlyUpstreamMessage(status, detail), detail.slice(0, 2000))
    }
    let inner: unknown = outer.body
    if (typeof inner === 'string') {
      if (inner === '[DONE]') {
        holder.finished = true
        break
      }
      try {
        inner = JSON.parse(inner)
      } catch {
        continue
      }
    }
    if (!inner || typeof inner !== 'object') continue
    const chunk = inner as StreamChunk
    if (chunk.error) {
      const detail = JSON.stringify(chunk.error)
      throw new UpstreamError(502, friendlyUpstreamMessage(502, detail), detail.slice(0, 2000))
    }
    if (chunk.usage && Object.keys(chunk.usage).length) holder.usage = chunk.usage
    if (chunk.choices?.some((c) => ['stop', 'tool_calls', 'function_call', 'length', 'content_filter'].includes(String(c.finish_reason || '')))) {
      holder.finished = true
    }
    yield { inner: chunk, raw: JSON.stringify(chunk) }
  }
}

export function friendlyUpstreamMessage(status: number, detail: string): string {
  const normalized = detail.replace(/\\/g, '')
  const { code, message } = extractUpstreamError(detail)
  const suffix = code || message ? `（${[code, message].filter(Boolean).join(' / ').slice(0, 180)}）` : ''
  if (normalized.includes('10605') || normalized.includes('isQueued') || normalized.includes('RESOURCE_LIMIT')) return `上游排队中（10605），请稍后重试${suffix}`
  if (normalized.includes('TOKEN_EXPIRE') || /token.*expire/i.test(normalized)) return `上游账号凭证已过期（TOKEN_EXPIRE）${suffix}`
  if (/"code"\s*:\s*"?112\b/.test(normalized) || normalized.includes('pricingUrl')) return `上游模型额度或套餐权限不足（112）${suffix}`
  if (normalized.includes('Billing daily count exceeded') || /"code"\s*:\s*"?110\b/.test(normalized)) return `上游当日计费次数已达上限（110）${suffix}`
  if (/range of max_tokens/i.test(message) || /range of max_tokens/i.test(normalized)) return `上游拒绝 max_tokens（允许范围 1–131072）${suffix}`
  if (/unknown variant.*namespace|tools\[\d+\]\.type.*unknown|failed to deserialize.*tools/i.test(message)) return `请求包含上游不支持的工具类型${suffix}`
  if (/image conversion timeout/i.test(message)) return `上游图片转换超时${suffix}`
  const contextMatch = (message || normalized).match(/maximum context length is (\d+) tokens[^]*?you requested (\d+) tokens/i)
  if (contextMatch || /maximum context length|context length exceeded|too many tokens|reduce the length of the messages/i.test(message || normalized)) {
    if (contextMatch) {
      const limit = Number(contextMatch[1])
      const requested = Number(contextMatch[2])
      return `上游上下文超出模型上限（请求约 ${(requested / 10000).toFixed(1)} 万 tokens，模型上限 ${(limit / 10000).toFixed(1)} 万 tokens，请压缩或新建会话）${suffix}`
    }
    return `上游上下文超出模型上限（请压缩或新建会话）${suffix}`
  }
  if (/provider_error/i.test(code) && /error in upstream response/i.test(message || normalized)) {
    return `上游服务内部异常，请稍后重试${suffix}`
  }
  if (/cannot find model/i.test(message || normalized)) {
    return `上游模型解析失败${suffix}`
  }
  if (code === '430' || /version.*(too low|required)|upgrade.*client/i.test(message)) return `上游要求升级客户端版本（430）${suffix}`
  if (/model.*not.*(support|exist|found)|unknown model|model.*invalid/i.test(message)) return `上游不支持该模型${suffix}`
  if (status === 429) return `上游触发频率限制（429）${suffix}`
  if (status === 401 || status === 403) return `上游拒绝访问（${status}）${suffix}`
  return `上游返回错误（${status || 502}）${suffix}`
}

export function extractUpstreamError(detail: string): { code: string; message: string } {
  const raw = detail.trim()
  const parseDetail = (text: string, depth = 0): unknown => {
    if (depth > 4) return undefined
    let value = text.trim()
    if (!value) return undefined
    if (value.startsWith('data:')) {
      const lines = value.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith('data:'))
      const last = lines.length ? lines[lines.length - 1].slice(5).trim() : value.slice(5).trim()
      value = last === '[DONE]' ? '' : last
    }
    for (let i = 0; i < 3; i += 1) {
      if (!value.startsWith('{') && !value.startsWith('[') && !value.startsWith('"')) return undefined
      try {
        const parsed = JSON.parse(value) as unknown
        if (typeof parsed === 'string') {
          value = parsed.trim()
          continue
        }
        return parsed
      } catch {
        return undefined
      }
    }
    return undefined
  }
  const empty = { code: '', message: '' }
  const pick = (value: unknown, depth = 0): { code: string; message: string } => {
    if (depth > 5 || value == null) return empty
    const parsed = typeof value === 'string' ? parseDetail(value, depth) : value
    if (!parsed || typeof parsed !== 'object') return empty
    const record = parsed as Record<string, unknown>
    let inner = empty
    if (record.error !== undefined) inner = pick(record.error, depth + 1)
    if (!inner.code && !inner.message && record.details !== undefined) inner = pick(record.details, depth + 1)
    const codeValue = record.code ?? record.type ?? record.statusCodeValue ?? ''
    const msgValue = record.message ?? record.msg ?? ''
    const code = typeof codeValue === 'string' || typeof codeValue === 'number' ? String(codeValue).slice(0, 40) : ''
    const message = typeof msgValue === 'string' ? msgValue.replace(/\s+/g, ' ').slice(0, 150) : ''
    if (inner.code || inner.message) {
      const generic = !message || /^error in upstream response$/i.test(message)
      if (generic) return { code: inner.code || code, message: inner.message || message }
      return inner
    }
    return { code, message }
  }
  const parsed = pick(raw)
  if (parsed.code || parsed.message) return parsed
  const normalized = raw.replace(/\\/g, '')
  const code = normalized.match(/"code"\s*:\s*"?([A-Za-z0-9_-]+)/)?.[1] || ''
  const messages = [...normalized.matchAll(/"(?:message|msg)"\s*:\s*"([^"]{1,300})/g)].map((match) => match[1])
  const message = messages.find((item) => !/^error in upstream response$/i.test(item)) || messages[0] || ''
  return { code: code.slice(0, 40), message: message.replace(/\s+/g, ' ').slice(0, 150) }
}

export function normalizeUsage(usage: Record<string, number> | undefined): Record<string, unknown> {
  if (!usage || typeof usage !== 'object') return { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
  const prompt = Number(usage.prompt_tokens) || 0
  const completion = Number(usage.completion_tokens) || 0
  const out: Record<string, unknown> = {
    ...usage,
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: Number(usage.total_tokens) || prompt + completion,
  }
  const pdet = (usage.prompt_tokens_details && typeof usage.prompt_tokens_details === 'object')
    ? { ...(usage.prompt_tokens_details as Record<string, unknown>) }
    : undefined
  const det = usage.completion_tokens_details as unknown as Record<string, unknown> | undefined
  const cached = Number(usage.cached_tokens || usage.prompt_cache_hit_tokens || det?.cached_tokens || pdet?.cached_tokens || 0)
  if (cached > 0) out.prompt_tokens_details = { ...(pdet || {}), cached_tokens: cached }
  return out
}

export function cleanChunk(chunk: StreamChunk): StreamChunk {
  if (chunk.usage) chunk.usage = normalizeUsage(chunk.usage) as Record<string, number>
  if (Array.isArray(chunk.choices)) {
    for (const choice of chunk.choices) {
      if (!choice.delta || typeof choice.delta !== 'object') continue
      const d = choice.delta
      if (Array.isArray(d.tool_calls) && d.tool_calls.length === 0) delete d.tool_calls
      if (d.function_call && typeof d.function_call === 'object') {
        const fc = d.function_call as Record<string, unknown>
        if (!fc.name && !fc.arguments) delete d.function_call
      }
      for (const key of ['extra_fields', 'refusal']) {
        if (key in d && isEmptyValue(d[key])) delete d[key]
      }
    }
  }
  return chunk
}

function isEmptyValue(value: unknown): boolean {
  if (value == null || value === '' || value === false) return true
  if (Array.isArray(value)) return value.length === 0
  if (typeof value === 'object') return Object.keys(value).length === 0
  return false
}

export interface AggregateResult {
  message: Record<string, unknown>
  finishReason: string
  usage: Record<string, number>
  id?: string
  created?: number
  model?: string
  chunksSeen: number
}

export async function aggregateStream(handle: UpstreamHandle): Promise<AggregateResult> {
  const content: string[] = []
  const reasoning: string[] = []
  const toolCalls = new Map<number, { id: string; type: string; function: { name: string; arguments: string } }>()
  let finishReason = ''
  let id: string | undefined
  let created: number | undefined
  let model: string | undefined
  let chunksSeen = 0
  const holder: { usage?: Record<string, number>; finished?: boolean } = {}
  for await (const { inner } of iterInnerChunks(handle, holder)) {
    chunksSeen += 1
    if (inner.id) id = inner.id
    if (inner.created) created = inner.created
    if (inner.model) model = inner.model
    for (const choice of inner.choices || []) {
      const delta = (choice.delta || {}) as Record<string, unknown>
      if (typeof delta.content === 'string') content.push(delta.content)
      if (typeof delta.reasoning_content === 'string') reasoning.push(delta.reasoning_content)
      if (Array.isArray(delta.tool_calls)) {
        for (const raw of delta.tool_calls) {
          const tc = raw as Record<string, unknown>
          const idx = typeof tc.index === 'number' ? tc.index : toolCalls.size
          const fn = (tc.function as Record<string, unknown>) || {}
          let entry = toolCalls.get(idx)
          if (!entry) {
            entry = { id: '', type: 'function', function: { name: '', arguments: '' } }
            toolCalls.set(idx, entry)
          }
          if (tc.id) entry.id = String(tc.id)
          if (tc.type) entry.type = String(tc.type)
          if (fn.name) entry.function.name += String(fn.name)
          if (fn.arguments) entry.function.arguments += String(fn.arguments)
        }
      }
      if (choice.finish_reason) finishReason = choice.finish_reason === 'function_call' ? 'tool_calls' : choice.finish_reason
    }
  }
  if (!chunksSeen) throw new UpstreamError(502, '上游返回了空响应')
  if (!finishReason) throw new UpstreamError(502, '上游响应未正常结束')
  const message: Record<string, unknown> = { role: 'assistant', content: content.join('') || '' }
  if (reasoning.length) message.reasoning_content = reasoning.join('')
  if (toolCalls.size) {
    message.tool_calls = [...toolCalls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, tc], i) => ({ id: tc.id || `call_${i}_${randomUUID().slice(0, 8)}`, type: tc.type, function: tc.function }))
    if (!message.content) message.content = null
  }
  return {
    message,
    finishReason,
    usage: normalizeUsage(holder.usage) as Record<string, number>,
    id,
    created,
    model,
    chunksSeen,
  }
}

