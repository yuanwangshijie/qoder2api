import { randomUUID } from 'node:crypto'
import type { Realm } from '@qoder2api/shared'
import { AccountManager } from './accounts.js'
import { aggregateStream, buildQoderBody, iterInnerChunks, openUpstream, type ChatPayload, type EnvelopeResult, type UpstreamHandle } from './chat.js'
import { catalogFor, contextLimit, displayId, findModel, type CatalogModel } from './catalog.js'
import { REALMS } from './realms.js'
import { UpstreamError } from './http.js'
import type { AccountRecord, DataStore } from './store.js'

export interface ResolvedModel {
  realm: Realm
  modelKey: string
  modelName: string
  meta: CatalogModel
}

export interface GatewayDeps {
  store: DataStore
  accounts: AccountManager
  maxBodyBytes: number
  allowLocalUpstream: boolean
  log: (message: string, level?: 'info' | 'warn' | 'error') => void
}

export interface RequestContext {
  keyId: string
  keyName: string
  stream: boolean
  realm?: Realm
  protocol: 'chat' | 'responses' | 'anthropic'
  apiKey?: string
}

export function resolveRequestedModel(payload: ChatPayload, deps: GatewayDeps, primaryRealm: Realm, strictRealm = false): ResolvedModel {
  const requested = String(payload.model || '').trim()
  if (!requested) throw new UpstreamError(400, '缺少 model 参数')
  const order: Realm[] = strictRealm ? [primaryRealm] : [primaryRealm, primaryRealm === 'cn' ? 'intl' : 'cn']
  const withAccounts = order.filter((r) => deps.store.accounts.some((a) => a.realm === r && a.enabled))
  const ordered = withAccounts.length ? [...withAccounts, ...order.filter((r) => !withAccounts.includes(r))] : order
  for (const realm of ordered) {
    const meta = findModel(realm, requested)
    if (meta) {
      return { realm, modelKey: meta.key, modelName: displayId(meta), meta }
    }
  }
  const policy = (process.env.QD_UNKNOWN_MODEL || 'pass').trim().toLowerCase()
  if (policy === 'error') throw new UpstreamError(400, `未知模型：${requested.slice(0, 80)}`)
  const realm = withAccounts[0] ?? primaryRealm
  const modelKey = policy === 'auto' ? 'auto' : requested
  const fallbackMeta: CatalogModel = { key: modelKey, display_name: requested, enable: true, is_reasoning: false }
  return { realm, modelKey, modelName: requested, meta: fallbackMeta }
}

export class Gateway {
  constructor(private readonly deps: GatewayDeps, private readonly publicUrl: string) {}

  async complete(payload: ChatPayload, ctx: RequestContext): Promise<Record<string, unknown>> {
    const started = Date.now()
    const resolved = resolveRequestedModel(payload, this.deps, ctx.realm || this.deps.store.settings.defaultRealm, Boolean(ctx.realm))
    const tried = new Set<string>()
    let lastError: UpstreamError | undefined
    let attempts = 0
    for (;;) {
      const account = await this.pickFresh(resolved.realm, tried, resolved.modelKey)
      if (!account) break
      tried.add(account.id)
      attempts += 1
      try {
        const handle = await this.open(payload, resolved, account)
        const result = await aggregateStream(handle)
        this.deps.accounts.markSuccess(account)
        this.recordUsage({ ...ctx, account, resolved, started, ok: true, usage: result.usage })
        return {
          id: result.id || `chatcmpl-${randomUUID()}`,
          object: 'chat.completion',
          created: result.created || Math.floor(started / 1000),
          model: resolved.modelName,
          choices: [{ index: 0, message: result.message, finish_reason: result.finishReason }],
          usage: result.usage,
        }
      } catch (err) {
        const error = enrichContextError(asUpstreamError(err), payload, resolved)
        lastError = error
        if (error.status === 400 || error.status === 413) {
          if (isTransientUpstreamProviderError(error)) {
            this.deps.log(`上游服务暂时异常，切换账号重试：${error.message}`, 'warn')
            continue
          }
          break
        }
        this.deps.accounts.markFailure(account, error.status, error.message, resolved.modelKey)
        this.deps.log(`账号 ${account.nickname || account.id} 请求失败：${error.message}`, 'warn')
      }
    }
    if (!tried.size) {
      throw new UpstreamError(503, `没有可用账号（${REALMS[resolved.realm].name}）`)
    }
    const error = lastError ?? new UpstreamError(503, '没有可用账号')
    this.recordUsage({ ...ctx, account: undefined, resolved, started, ok: false, error: error.message })
    throw error
  }

  /** Opens a stream and reads its first chunk before committing to an account. */
  async openStream(payload: ChatPayload, ctx: RequestContext): Promise<{
    handle: UpstreamHandle
    first: EnvelopeResult
    iterator: AsyncGenerator<EnvelopeResult>
    holder: { usage?: Record<string, number>; finished?: boolean }
    account: AccountRecord
    resolved: ResolvedModel
  }> {
    const started = Date.now()
    const resolved = resolveRequestedModel(payload, this.deps, ctx.realm || this.deps.store.settings.defaultRealm, Boolean(ctx.realm))
    const tried = new Set<string>()
    let lastError: UpstreamError | undefined
    for (;;) {
      const account = await this.pickFresh(resolved.realm, tried, resolved.modelKey)
      if (!account) break
      tried.add(account.id)
      try {
        const handle = await this.open(payload, resolved, account)
        const holder: { usage?: Record<string, number>; finished?: boolean } = {}
        const iterator = iterInnerChunks(handle, holder)
        const first = await iterator.next()
        if (first.done) throw new UpstreamError(502, '上游返回了空响应')
        return { handle, first: first.value, iterator, holder, account, resolved }
      } catch (err) {
        const error = enrichContextError(asUpstreamError(err), payload, resolved)
        lastError = error
        if (error.status === 400 || error.status === 413) {
          if (isTransientUpstreamProviderError(error)) {
            this.deps.log(`上游服务暂时异常，切换账号重试：${error.message}`, 'warn')
            continue
          }
          this.deps.log(`上游拒绝请求：${error.message}`, 'warn')
          break
        }
        this.deps.accounts.markFailure(account, error.status, error.message, resolved.modelKey)
        this.deps.log(`账号 ${account.nickname || account.id} 流式请求失败：${error.message}`, 'warn')
      }
    }
    if (!tried.size) throw new UpstreamError(503, `没有可用账号（${REALMS[resolved.realm].name}）`)
    const error = lastError ?? new UpstreamError(503, '没有可用账号')
    this.recordUsage({ ...ctx, account: undefined, resolved, started, ok: false, error: error.message })
    throw error
  }

  recordStreamUsage(account: AccountRecord, resolved: ResolvedModel, ctx: RequestContext, usage: Record<string, number>, ok: boolean, error?: string, started = Date.now()): void {
    this.recordUsage({ ...ctx, account, resolved, started, ok, usage, error })
  }

  noteFailure(account: AccountRecord, modelKey: string, err: unknown): void {
    const error = asUpstreamError(err)
    this.deps.accounts.markFailure(account, error.status, error.message, modelKey)
  }

  private async pickFresh(realm: Realm, tried: Set<string>, modelKey: string): Promise<AccountRecord | undefined> {
    for (;;) {
      const account = this.deps.accounts.pick(realm, tried, modelKey)
      if (!account) return undefined
      const fresh = await this.deps.accounts.ensureFresh(account)
      if (fresh) return account
      tried.add(account.id)
    }
  }

  private async open(payload: ChatPayload, resolved: ResolvedModel, account: AccountRecord): Promise<UpstreamHandle> {
    const built = buildQoderBody(payload, account, resolved.modelKey, resolved.meta, resolved.realm)
    if (built.plainSize > this.deps.maxBodyBytes) throw new UpstreamError(413, '请求体过大')
    return openUpstream({
      account,
      realm: resolved.realm,
      modelKey: resolved.modelKey,
      modelName: resolved.modelName,
      meta: resolved.meta,
      bodyObj: built.body,
      maxBodyBytes: this.deps.maxBodyBytes,
      allowLocal: this.deps.allowLocalUpstream,
    })
  }

  private recordUsage(input: {
    keyId: string
    keyName: string
    stream: boolean
    protocol: RequestContext['protocol']
    apiKey?: string
    account?: AccountRecord
    resolved: ResolvedModel
    started: number
    ok: boolean
    usage?: Record<string, number>
    error?: string
  }): void {
    const prompt = Number(input.usage?.prompt_tokens) || 0
    const completion = Number(input.usage?.completion_tokens) || 0
    const elapsedMs = Math.max(1, Date.now() - input.started)
    this.deps.store.appendUsage({
      ts: Date.now(),
      keyId: input.keyId,
      keyName: input.keyName,
      apiKey: input.apiKey,
      accountId: input.account?.id || '',
      realm: input.resolved.realm,
      model: input.resolved.modelName,
      promptTokens: prompt,
      completionTokens: completion,
      totalTokens: Number(input.usage?.total_tokens) || prompt + completion,
      stream: input.stream,
      ms: Date.now() - input.started,
      ok: input.ok,
      error: input.error,
      protocol: input.protocol,
      tokensPerSecond: computeTokensPerSecond(completion, elapsedMs),
    })
  }
}

export function computeTokensPerSecond(completionTokens: number, elapsedMs: number): number {
  if (!Number.isFinite(completionTokens) || completionTokens <= 0 || !Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0
  return Math.round((completionTokens / (elapsedMs / 1000)) * 10) / 10
}

function asUpstreamError(err: unknown): UpstreamError {
  if (err instanceof UpstreamError) return err
  if (err instanceof TypeError || (err instanceof Error && err.name === 'AbortError')) {
    return new UpstreamError(502, err.name === 'AbortError' ? '上游请求超时' : '无法连接上游')
  }
  return new UpstreamError(502, err instanceof Error ? err.message : '上游请求失败')
}

function isTransientUpstreamProviderError(error: UpstreamError): boolean {
  if (/上游服务内部异常/.test(error.message)) return true
  if (!/provider_error/i.test(error.detail) || !/error in upstream response/i.test(error.detail)) return false
  return !/invalid_parameter_error|invalid_request_error|range of max_tokens|unknown variant|image conversion timeout/i.test(error.detail)
}

export function estimateInputTokens(payload: ChatPayload): number {
  const text = JSON.stringify({ messages: payload.messages ?? [], tools: payload.tools ?? [] })
  let cjk = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= 0x2e80 && code <= 0x9fff) cjk += 1
  }
  return Math.ceil(cjk * 1.1 + Math.max(0, text.length - cjk) / 4)
}

function enrichContextError(error: UpstreamError, payload: ChatPayload, resolved: ResolvedModel): UpstreamError {
  if (!(isTransientUpstreamProviderError(error) || error.status === 400 || error.status >= 500)) return error
  const limit = contextLimit(resolved.meta)
  const estimated = estimateInputTokens(payload)
  if (!limit || estimated < limit * 0.75) return error
  const hint = `当前请求估算约 ${(estimated / 10000).toFixed(1)} 万 tokens，接近模型上限 ${(limit / 10000).toFixed(0)} 万，长会话请压缩或新建会话`
  if (error.message.includes(hint)) return error
  return new UpstreamError(error.status, `${error.message}；${hint}`, error.detail, error.code)
}

export function availableModels(deps: GatewayDeps): Array<{ id: string; realm: Realm; reasoning: boolean; context: number }> {
  const realms = new Set<Realm>()
  for (const a of deps.store.accounts) if (a.enabled) realms.add(a.realm)
  if (!realms.size) realms.add(deps.store.settings.defaultRealm)
  const seen = new Set<string>()
  const out: Array<{ id: string; realm: Realm; reasoning: boolean; context: number }> = []
  for (const realm of realms) {
    for (const m of catalogFor(realm)) {
      const id = displayId(m)
      if (seen.has(id.toLowerCase())) continue
      seen.add(id.toLowerCase())
      out.push({ id, realm, reasoning: Boolean(m.is_reasoning), context: Number(m.max_input_tokens) || 180000 })
    }
  }
  return out
}
