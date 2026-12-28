import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import fastifyStatic from '@fastify/static'
import { z } from 'zod'
import type { DailyStat, Overview, Realm } from '@qoder2api/shared'
import type { GatewayConfig } from './qoder/config.js'
import { AccountManager } from './qoder/accounts.js'
import { Gateway, availableModels, type GatewayDeps, type RequestContext } from './qoder/gateway.js'
import { DataStore } from './qoder/store.js'
import { UpstreamError } from './qoder/http.js'
import { cleanChunk, normalizeUsage, type ChatPayload } from './qoder/chat.js'
import { responsesToChat, chatToResponse, createResponsesStreamState, streamResponsesEvents, responsesErrorEvent, responsesFailedEvent, type ResponsesPayload } from './qoder/responses.js'
import { anthropicToChat, chatToAnthropicMessage, createAnthropicStreamState, streamAnthropicEvents, anthropicErrorFrame, type AnthropicPayload } from './qoder/anthropic.js'
import { constantTimeEqual, hmacSha256, randomId, safeEqualString, scryptHash, sha256, verifyPassword } from './qoder/security.js'

const COOKIE = 'q2a_session'
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000

interface LoginAttempt {
  count: number
  first: number
  lockedUntil: number
}

const realmSchema = z.enum(['cn', 'intl'])
const patSchema = z.object({ realm: realmSchema, pat: z.string().min(3).max(4096) })
const loginSchema = z.object({ username: z.string().max(120), password: z.string().max(512) })
const keySchema = z.object({ name: z.string().max(60).optional(), realm: realmSchema.optional() })

export interface BuildOptions {
  config: GatewayConfig
  log?: (message: string, level?: 'info' | 'warn' | 'error') => void
}

export function buildApp({ config, log = defaultLog }: BuildOptions): FastifyInstance {
  const app = Fastify({ logger: false, trustProxy: config.trustProxy, bodyLimit: 24 * 1024 * 1024 })
  const store = new DataStore(config.dataDir, {
    adminUser: config.adminUser,
    adminPasswordHash: config.adminPasswordHash,
    sessionSecret: randomId(32),
  })
  // An explicit ADMIN_PASSWORD (hash) in the environment takes precedence over on-disk settings.
  if (process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD_HASH) {
    store.settings.adminUser = config.adminUser
    store.settings.adminPasswordHash = config.adminPasswordHash
    store.saveSettings()
  }
  const accounts = new AccountManager(store, { allowLocalUpstream: config.allowLocalUpstream })
  const deps: GatewayDeps = {
    store,
    accounts,
    maxBodyBytes: config.maxUpstreamBodyBytes,
    allowLocalUpstream: config.allowLocalUpstream,
    log,
  }
  const gateway = new Gateway(deps, config.publicUrl)
  const attempts = new Map<string, LoginAttempt>()
  const startedAt = Date.now()

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Referrer-Policy', 'no-referrer')
    reply.header('X-Frame-Options', 'DENY')
    if (!req.url.startsWith('/api/') && !req.url.startsWith('/v1/') && req.url !== '/ping') {
      reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
    }
    return payload
  })

  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'OPTIONS' && req.url.startsWith('/v1/')) {
      reply.header('Access-Control-Allow-Origin', '*')
      reply.header('Access-Control-Allow-Headers', 'authorization, content-type, x-api-key, anthropic-version')
      reply.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      return reply.code(204).send()
    }
  })

  app.setErrorHandler((err: unknown, _req, reply) => {
    if (err instanceof UpstreamError) {
      return reply.code(err.status >= 400 && err.status < 600 ? err.status : 502).send({ error: { message: err.message, type: 'upstream_error' } })
    }
    if (err instanceof z.ZodError) {
      return reply.code(400).send({ error: { message: '请求参数无效' } })
    }
    const status = typeof (err as { statusCode?: number }).statusCode === 'number' ? (err as { statusCode: number }).statusCode : 500
    if (status >= 500) log(`请求处理失败：${err instanceof Error ? err.message : '未知错误'}`, 'error')
    return reply.code(status).send({ error: { message: status >= 500 ? '服务内部错误' : '请求无效' } })
  })

  // ----- health -----
  app.get('/ping', async () => ({ status: 'ok' }))
  app.get('/health', async () => ({
    status: 'ok',
    version: config.version,
    buildId: config.buildId,
    uptime: Math.round((Date.now() - startedAt) / 1000),
    accounts: store.accounts.filter((a) => a.enabled).length,
  }))
  app.get('/api/version', async () => ({ version: config.version, buildId: config.buildId }))

  // ----- session helpers -----
  const cookieSecure = (req: FastifyRequest) => req.protocol === 'https' || config.publicUrl.startsWith('https://')
  const issueSession = (req: FastifyRequest, reply: FastifyReply) => {
    const exp = Date.now() + SESSION_TTL_MS
    const value = `${exp}.${hmacSha256(store.settings.sessionSecret, `admin:${exp}`)}`
    reply.header('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${cookieSecure(req) ? '; Secure' : ''}`)
  }
  const clearSession = (req: FastifyRequest, reply: FastifyReply) => {
    reply.header('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${cookieSecure(req) ? '; Secure' : ''}`)
  }
  const isAdmin = (req: FastifyRequest): boolean => {
    const raw = req.headers.cookie || ''
    const match = raw.split(';').map((s) => s.trim()).find((s) => s.startsWith(`${COOKIE}=`))
    if (!match) return false
    const value = decodeURIComponent(match.slice(COOKIE.length + 1))
    const dot = value.indexOf('.')
    if (dot <= 0) return false
    const expRaw = value.slice(0, dot)
    const sig = value.slice(dot + 1)
    const exp = Number(expRaw)
    if (!Number.isFinite(exp) || exp < Date.now()) return false
    return constantTimeEqual(sig, hmacSha256(store.settings.sessionSecret, `admin:${expRaw}`))
  }
  const requireAdmin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isAdmin(req)) return reply.code(401).send({ error: { message: '未登录或会话已过期' } })
  }

  // ----- admin auth -----
  app.post('/api/admin/login', async (req, reply) => {
    const body = loginSchema.parse(req.body ?? {})
    const ip = req.ip || 'unknown'
    const now = Date.now()
    const state = attempts.get(ip) || { count: 0, first: now, lockedUntil: 0 }
    if (state.lockedUntil > now) return reply.code(429).send({ error: { message: '尝试次数过多，请稍后再试' } })
    if (now - state.first > 10 * 60 * 1000) {
      state.count = 0
      state.first = now
    }
    const userOk = safeEqualString(body.username, store.settings.adminUser)
    const passOk = verifyPassword(store.settings.adminPasswordHash, body.password)
    if (!userOk || !passOk) {
      state.count += 1
      if (state.count >= 10) {
        state.lockedUntil = now + 15 * 60 * 1000
        state.count = 0
      }
      attempts.set(ip, state)
      log(`管理后台登录失败：ip=${ip}`, 'warn')
      return reply.code(401).send({ error: { message: '用户名或密码错误' } })
    }
    attempts.delete(ip)
    issueSession(req, reply)
    return { ok: true }
  })
  app.post('/api/admin/logout', async (req, reply) => {
    clearSession(req, reply)
    return { ok: true }
  })
  app.get('/api/admin/me', { preHandler: requireAdmin }, async () => ({ username: store.settings.adminUser }))

  app.post('/api/admin/password', { preHandler: requireAdmin }, async (req) => {
    const body = z.object({ currentPassword: z.string().min(1).max(512), newPassword: z.string().min(10).max(200) }).parse(req.body ?? {})
    if (!verifyPassword(store.settings.adminPasswordHash, body.currentPassword)) {
      throw new UpstreamError(400, '当前密码不正确')
    }
    store.settings.adminPasswordHash = scryptHash(body.newPassword)
    store.settings.sessionSecret = randomId(32)
    store.saveSettings()
    return { ok: true }
  })

  // ----- admin API -----
  app.get('/api/admin/overview', { preHandler: requireAdmin }, async () => {
    const rows = store.readUsage(5000)
    const models = availableModels(deps)
    return computeOverview(config, store.accounts, store.keys.length, models.length, rows)
  })

  app.get('/api/admin/accounts', { preHandler: requireAdmin }, async (req) => {
    const query = z.object({ refresh: z.enum(['1', 'true']).optional() }).parse(req.query ?? {})
    return accounts.views(Boolean(query.refresh))
  })
  app.post('/api/admin/accounts/login/start', { preHandler: requireAdmin }, async (req) => {
    const body = z.object({ realm: realmSchema }).parse(req.body ?? {})
    return accounts.startLogin(body.realm)
  })
  app.get('/api/admin/accounts/login/poll', { preHandler: requireAdmin }, async (req) => {
    const { state } = z.object({ state: z.string().min(1).max(120) }).parse(req.query ?? {})
    return accounts.pollLogin(state)
  })
  app.post('/api/admin/accounts/login/cancel', { preHandler: requireAdmin }, async (req) => {
    const { state } = z.object({ state: z.string().max(120) }).parse(req.body ?? {})
    return { ok: accounts.cancelLogin(state) }
  })
  app.post('/api/admin/accounts/import-pat', { preHandler: requireAdmin }, async (req) => {
    const body = patSchema.parse(req.body ?? {})
    return accounts.importPat(body.pat, body.realm)
  })
  app.patch('/api/admin/accounts/:id', { preHandler: requireAdmin }, async (req) => {
    const { id } = req.params as { id: string }
    const record = store.findAccount(id)
    if (!record) throw new UpstreamError(404, '账号不存在')
    const body = z.object({ enabled: z.boolean().optional(), nickname: z.string().max(60).optional() }).parse(req.body ?? {})
    if (typeof body.enabled === 'boolean') record.enabled = body.enabled
    if (typeof body.nickname === 'string') record.nickname = body.nickname.trim() || record.nickname
    record.lastError = ''
    record.cooldownUntil = 0
    store.saveAccounts()
    return (await accounts.views()).find((a) => a.id === id)
  })
  app.post('/api/admin/accounts/:id/refresh', { preHandler: requireAdmin }, async (req) => {
    const { id } = req.params as { id: string }
    const record = store.findAccount(id)
    if (!record) throw new UpstreamError(404, '账号不存在')
    const ok = await accounts.refresh(record)
    return { ok, lastError: record.lastError }
  })
  app.delete('/api/admin/accounts/:id', { preHandler: requireAdmin }, async (req) => {
    const { id } = req.params as { id: string }
    return { ok: store.removeAccount(id) }
  })

  app.get('/api/admin/keys', { preHandler: requireAdmin }, async () => store.keyViews())
  app.post('/api/admin/keys', { preHandler: requireAdmin }, async (req) => {
    const body = keySchema.parse(req.body ?? {})
    const { record, key } = store.createKey(body.name || 'default', body.realm)
    return { key, record: { id: record.id, name: record.name, prefix: record.prefix, realm: record.realm, createdAt: record.createdAt, lastUsedAt: 0 } }
  })
  app.delete('/api/admin/keys/:id', { preHandler: requireAdmin }, async (req) => {
    const { id } = req.params as { id: string }
    return { ok: store.removeKey(id) }
  })

  app.get('/api/admin/usage', { preHandler: requireAdmin }, async (req) => {
    const query = z.object({ limit: z.coerce.number().int().min(1).max(1000).optional() }).parse(req.query ?? {})
    return store.readUsage(query.limit ?? 200).map((row) => {
      const keyRecord = row.keyId ? store.keys.find((k) => k.id === row.keyId) : undefined
      return { ...row, apiKey: row.apiKey || keyRecord?.key || '' }
    })
  })

  app.get('/api/admin/models', { preHandler: requireAdmin }, async () => availableModels(deps))

  app.get('/api/admin/settings', { preHandler: requireAdmin }, async () => ({ defaultRealm: store.settings.defaultRealm }))
  app.patch('/api/admin/settings', { preHandler: requireAdmin }, async (req) => {
    const body = z.object({ defaultRealm: realmSchema.optional() }).parse(req.body ?? {})
    if (body.defaultRealm) {
      store.settings.defaultRealm = body.defaultRealm
      store.saveSettings()
    }
    return { defaultRealm: store.settings.defaultRealm }
  })

  // ----- OpenAI-compatible API -----
  const sendApiAuthError = (req: FastifyRequest, reply: FastifyReply, message: string) => {
    if (req.url.startsWith('/v1/messages') || req.url.startsWith('/messages')) {
      return reply.code(401).send({ type: 'error', error: { type: 'authentication_error', message } })
    }
    return reply.code(401).send({ error: { message, type: 'invalid_request_error' } })
  }
  const apiAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    const raw = String(req.headers.authorization || '')
    const headerKey = req.headers['x-api-key']
    const supplied = raw.toLowerCase().startsWith('bearer ') ? raw.slice(7).trim() : Array.isArray(headerKey) ? String(headerKey[0] || '') : String(headerKey || '')
    const key = supplied ? store.findKeyByHash(sha256(supplied)) : undefined
    if (key?.enabled) {
      key.lastUsedAt = Date.now()
      ;(req as unknown as { apiKey: { id: string; name: string; realm?: Realm; value?: string } }).apiKey = { id: key.id, name: key.name, value: supplied, ...(key.realm ? { realm: key.realm } : {}) }
      return
    }
    const isLoopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip || '')
    const allowAnonymous = !store.keys.length && isLoopback && process.env.ALLOW_ANONYMOUS === '1'
    if (allowAnonymous) {
      ;(req as unknown as { apiKey: { id: string; name: string; realm?: Realm; value?: string } }).apiKey = { id: 'anonymous', name: 'local' }
      return
    }
    if (store.keys.length || !isLoopback) {
      return sendApiAuthError(req, reply, 'API Key 无效或缺失')
    }
    return sendApiAuthError(req, reply, '尚未创建 API Key，请先在管理后台创建')
  }

  app.get('/v1/models', { preHandler: apiAuth }, async (_req, reply) => {
    reply.header('Access-Control-Allow-Origin', '*')
    return {
      object: 'list',
      data: availableModels(deps).map((m) => ({ id: m.id, object: 'model', created: 0, owned_by: 'qoder', context_window: m.context, reasoning: m.reasoning, realm: m.realm })),
    }
  })

  app.post('/v1/chat/completions', { preHandler: apiAuth }, handleChat)
  app.post('/chat/completions', { preHandler: apiAuth }, handleChat)
  app.post('/v1/responses', { preHandler: apiAuth }, handleResponses)
  app.post('/responses', { preHandler: apiAuth }, handleResponses)
  app.post('/v1/messages', { preHandler: apiAuth }, handleMessages)
  app.post('/messages', { preHandler: apiAuth }, handleMessages)

  async function handleChat(req: FastifyRequest, reply: FastifyReply) {
    reply.header('Access-Control-Allow-Origin', '*')
    const body = req.body as ChatPayload | undefined
    if (!body || typeof body !== 'object' || !Array.isArray(body.messages)) {
      return reply.code(400).send({ error: { message: '请求体必须包含 messages 数组', type: 'invalid_request_error' } })
    }
    if (body.messages.length > 500) return reply.code(400).send({ error: { message: '消息数量过多', type: 'invalid_request_error' } })
    const keyInfo = (req as unknown as { apiKey: { id: string; name: string; realm?: Realm; value?: string } }).apiKey
    const ctx: RequestContext = { keyId: keyInfo.id, keyName: keyInfo.name, apiKey: keyInfo.value, stream: Boolean(body.stream), protocol: 'chat', ...(keyInfo.realm ? { realm: keyInfo.realm } : {}) }
    if (!body.stream) {
      const result = await gateway.complete(body, ctx)
      return result
    }
    const started = Date.now()
    let opened: Awaited<ReturnType<Gateway['openStream']>>
    try {
      opened = await gateway.openStream(body, ctx)
    } catch (err) {
      const error = err instanceof UpstreamError ? err : new UpstreamError(502, '上游请求失败')
      return reply.code(error.status >= 400 && error.status < 600 ? error.status : 502).send({ error: { message: error.message, type: 'upstream_error' } })
    }
    const { first, iterator, holder, account, resolved } = opened
    reply.hijack()
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*',
    })
    let closed = false
    reply.raw.on('close', () => {
      closed = true
      void iterator.return(undefined).catch(() => {})
      void opened.handle.response.body?.cancel().catch(() => {})
    })
    const id = `chatcmpl-${randomUUID()}`
    const created = Math.floor(started / 1000)
    let sawUsage = false
    const send = (chunk: Record<string, unknown>) => {
      if (closed) return
      reply.raw.write(`data: ${JSON.stringify(chunk)}\n\n`)
    }
    const emit = (inner: Record<string, unknown>) => {
      const cleaned = cleanChunk(inner as never) as Record<string, unknown>
      cleaned.id = id
      cleaned.object = 'chat.completion.chunk'
      cleaned.created = created
      cleaned.model = resolved.modelName
      if (cleaned.usage) sawUsage = true
      if (Array.isArray(cleaned.choices)) {
        for (const c of cleaned.choices as Array<Record<string, unknown>>) {
          if (c.finish_reason === 'function_call') c.finish_reason = 'tool_calls'
          if (c.index == null) c.index = 0
        }
      }
      send(cleaned)
    }
    let ok = true
    let errorMessage: string | undefined
    try {
      emit(first.inner as Record<string, unknown>)
      for await (const { inner } of iterator) {
        if (closed) break
        emit(inner as Record<string, unknown>)
      }
      if (!closed && body.stream_options?.include_usage && !sawUsage) {
        send({ id, object: 'chat.completion.chunk', created, model: resolved.modelName, choices: [], usage: normalizeUsage(holder.usage) })
      }
      if (!closed) {
        const hadTerminal = holder.finished
        if (!hadTerminal) {
          ok = false
          errorMessage = '上游响应未正常结束'
          send({ error: { message: errorMessage, type: 'upstream_error' } })
        }
        reply.raw.write('data: [DONE]\n\n')
        reply.raw.end()
      }
    } catch (err) {
      ok = false
      errorMessage = err instanceof UpstreamError ? err.message : '上游流中断'
      gateway.noteFailure(account, resolved.modelKey, err)
      if (!closed) {
        send({ error: { message: errorMessage, type: 'upstream_error' } })
        reply.raw.write('data: [DONE]\n\n')
        reply.raw.end()
      }
    } finally {
      if (ok) accounts.markSuccess(account)
      gateway.recordStreamUsage(account, resolved, ctx, holder.usage || {}, ok, errorMessage, started)
    }
  }

  async function handleResponses(req: FastifyRequest, reply: FastifyReply) {
    reply.header('Access-Control-Allow-Origin', '*')
    const body = req.body as ResponsesPayload | undefined
    if (!body || typeof body !== 'object' || typeof body.model !== 'string' || !body.model.trim()) {
      return reply.code(400).send({ error: { message: '请求体必须包含 model', type: 'invalid_request_error' } })
    }
    const { chat, customNames, nsMap } = responsesToChat(body)
    const keyInfo = (req as unknown as { apiKey: { id: string; name: string; realm?: Realm; value?: string } }).apiKey
    const ctx: RequestContext = { keyId: keyInfo.id, keyName: keyInfo.name, apiKey: keyInfo.value, stream: Boolean(body.stream), protocol: 'responses', ...(keyInfo.realm ? { realm: keyInfo.realm } : {}) }
    if (!body.stream) {
      try {
        const result = await gateway.complete(chat, ctx)
        return reply.send(chatToResponse(result, String(result.model || chat.model || ''), customNames, nsMap))
      } catch (err) {
        const error = err instanceof UpstreamError ? err : new UpstreamError(502, '上游请求失败')
        return reply.code(error.status >= 400 && error.status < 600 ? error.status : 502).send({ error: { message: error.message, type: 'upstream_error' } })
      }
    }
    const started = Date.now()
    let opened: Awaited<ReturnType<Gateway['openStream']>>
    try {
      opened = await gateway.openStream(chat, ctx)
    } catch (err) {
      const error = err instanceof UpstreamError ? err : new UpstreamError(502, '上游请求失败')
      return reply.code(error.status >= 400 && error.status < 600 ? error.status : 502).send({ error: { message: error.message, type: 'upstream_error' } })
    }
    const state = createResponsesStreamState(opened.resolved.modelName, customNames, nsMap)
    openSse(reply)
    let closed = false
    reply.raw.on('close', () => {
      closed = true
      void opened.iterator.return(undefined).catch(() => {})
      const stream = opened.handle.response.body
      if (stream) void stream.cancel().catch(() => {})
    })
    let ok = true
    let errorMessage: string | undefined
    try {
      for await (const frame of streamResponsesEvents(state, opened)) {
        if (closed) break
        reply.raw.write(frame)
      }
      if (!closed) reply.raw.end()
    } catch (err) {
      ok = false
      errorMessage = err instanceof UpstreamError ? err.message : '上游流中断'
      gateway.noteFailure(opened.account, opened.resolved.modelKey, err)
      if (!closed) {
        reply.raw.write(responsesErrorEvent(errorMessage))
        reply.raw.write(responsesFailedEvent(state.responseId, state.model, errorMessage))
        reply.raw.end()
      }
    } finally {
      if (ok) accounts.markSuccess(opened.account)
      gateway.recordStreamUsage(opened.account, opened.resolved, ctx, opened.holder.usage || {}, ok, errorMessage, started)
    }
  }

  async function handleMessages(req: FastifyRequest, reply: FastifyReply) {
    reply.header('Access-Control-Allow-Origin', '*')
    const body = req.body as AnthropicPayload | undefined
    const sendError = (status: number, message: string) => reply.code(status).send({ type: 'error', error: { type: status === 400 ? 'invalid_request_error' : 'api_error', message } })
    if (!body || typeof body !== 'object' || !Array.isArray(body.messages) || typeof body.model !== 'string' || !body.model.trim()) {
      return sendError(400, '请求体必须包含 model 与 messages')
    }
    const chat = anthropicToChat(body)
    const keyInfo = (req as unknown as { apiKey: { id: string; name: string; realm?: Realm; value?: string } }).apiKey
    const ctx: RequestContext = { keyId: keyInfo.id, keyName: keyInfo.name, apiKey: keyInfo.value, stream: Boolean(body.stream), protocol: 'anthropic', ...(keyInfo.realm ? { realm: keyInfo.realm } : {}) }
    if (!body.stream) {
      try {
        const result = await gateway.complete(chat, ctx)
        return reply.send(chatToAnthropicMessage(result, String(result.model || chat.model || '')))
      } catch (err) {
        const error = err instanceof UpstreamError ? err : new UpstreamError(502, '上游请求失败')
        return sendError(error.status >= 400 && error.status < 600 ? error.status : 502, error.message)
      }
    }
    const started = Date.now()
    let opened: Awaited<ReturnType<Gateway['openStream']>>
    try {
      opened = await gateway.openStream(chat, ctx)
    } catch (err) {
      const error = err instanceof UpstreamError ? err : new UpstreamError(502, '上游请求失败')
      return sendError(error.status >= 400 && error.status < 600 ? error.status : 502, error.message)
    }
    const state = createAnthropicStreamState(opened.resolved.modelName)
    openSse(reply)
    let closed = false
    reply.raw.on('close', () => {
      closed = true
      void opened.iterator.return(undefined).catch(() => {})
      const stream = opened.handle.response.body
      if (stream) void stream.cancel().catch(() => {})
    })
    let ok = true
    let errorMessage: string | undefined
    try {
      for await (const frame of streamAnthropicEvents(state, opened)) {
        if (closed) break
        reply.raw.write(frame)
      }
      if (!closed) reply.raw.end()
    } catch (err) {
      ok = false
      errorMessage = err instanceof UpstreamError ? err.message : '上游流中断'
      gateway.noteFailure(opened.account, opened.resolved.modelKey, err)
      if (!closed) {
        reply.raw.write(anthropicErrorFrame(errorMessage))
        reply.raw.end()
      }
    } finally {
      if (ok) accounts.markSuccess(opened.account)
      gateway.recordStreamUsage(opened.account, opened.resolved, ctx, opened.holder.usage || {}, ok, errorMessage, started)
    }
  }

  function openSse(reply: FastifyReply): void {
    reply.hijack()
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*',
    })
  }

  // ----- static web -----
  if (config.webDist && existsSync(config.webDist)) {
    app.register(fastifyStatic, { root: config.webDist, prefix: '/' })
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api') || req.url.startsWith('/v1') || req.url.startsWith('/chat')) {
        return reply.code(404).send({ error: { message: '接口不存在' } })
      }
      return reply.sendFile('index.html')
    })
  } else {
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api') || req.url.startsWith('/v1')) {
        return reply.code(404).send({ error: { message: '接口不存在' } })
      }
      return reply.type('text/plain; charset=utf-8').send(`qoder2api ${config.version} 正在运行。开发模式请访问 Vite 开发服务器，或先执行 pnpm build 生成前端。`)
    })
  }

  return app
}

function defaultLog(message: string, level: 'info' | 'warn' | 'error' = 'info'): void {
  const line = `[${new Date().toISOString()}] [${level}] ${message}`
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}

function computeOverview(
  config: GatewayConfig,
  accounts: Array<{ realm: Realm; enabled: boolean }>,
  keyCount: number,
  modelCount: number,
  rows: Array<{ ts: number; promptTokens: number; completionTokens: number; ok: boolean }>,
): Overview {
  const totals = { requests: 0, errors: 0, promptTokens: 0, completionTokens: 0 }
  const byDay = new Map<string, DailyStat>()
  const dayKey = (ts: number) => {
    const d = new Date(ts)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
  }
  for (const row of rows) {
    totals.requests += 1
    if (!row.ok) totals.errors += 1
    totals.promptTokens += row.promptTokens || 0
    totals.completionTokens += row.completionTokens || 0
    const k = dayKey(row.ts)
    const stat = byDay.get(k) || { day: k, requests: 0, errors: 0, promptTokens: 0, completionTokens: 0 }
    stat.requests += 1
    if (!row.ok) stat.errors += 1
    stat.promptTokens += row.promptTokens || 0
    stat.completionTokens += row.completionTokens || 0
    byDay.set(k, stat)
  }
  const daily: DailyStat[] = []
  for (let i = 6; i >= 0; i -= 1) {
    const k = dayKey(Date.now() - i * 24 * 3600 * 1000)
    daily.push(byDay.get(k) || { day: k, requests: 0, errors: 0, promptTokens: 0, completionTokens: 0 })
  }
  const today = daily[daily.length - 1]
  return {
    version: config.version,
    buildId: config.buildId,
    accounts: {
      total: accounts.length,
      enabled: accounts.filter((a) => a.enabled).length,
      cn: accounts.filter((a) => a.realm === 'cn').length,
      intl: accounts.filter((a) => a.realm === 'intl').length,
    },
    keys: keyCount,
    models: modelCount,
    totals,
    today,
    daily,
  }
}
