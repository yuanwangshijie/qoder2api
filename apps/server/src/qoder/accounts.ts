import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { AccountView, DeviceLoginView, DevicePollView, Realm } from '@qoder2api/shared'
import { REALMS, PATH, openapiCandidates, type RealmConfig } from './realms.js'
import { UpstreamError, fetchPublic } from './http.js'
import { deriveId } from './fingerprint.js'
import { normalizeQuotaPayload } from './quota.js'
import { randomId } from './security.js'
import type { AccountRecord, DataStore } from './store.js'

interface PendingLogin {
  state: string
  realm: Realm
  verifier: string
  nonce: string
  createdAt: number
  config: RealmConfig
}

interface TokenResponse {
  token?: string
  device_token?: string
  refresh_token?: string
  expires_in?: number
  expires_at?: string
  user_id?: string
  id?: string
  name?: string
  user_type?: string
  organization_id?: string
  organizationId?: string
  organization_name?: string
  organizationName?: string
}

const LOGIN_TTL_MS = 10 * 60 * 1000
const REFRESH_BEFORE_MS = 10 * 60 * 1000
const QUOTA_TTL_MS = 60 * 1000
const CLIENT_UA = 'Go-http-client/2.0'

export class AccountManager {
  private readonly logins = new Map<string, PendingLogin>()
  private refreshing = new Map<string, Promise<boolean>>()
  private readonly allowLocal: boolean

  constructor(private readonly store: DataStore, options: { allowLocalUpstream?: boolean } = {}) {
    this.allowLocal = Boolean(options.allowLocalUpstream)
  }

  startLogin(realm: Realm): DeviceLoginView {
    const cfg = REALMS[realm]
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url')
    const nonce = cfg.nonceDashed ? randomUUID() : randomUUID().replace(/-/g, '')
    const params = new URLSearchParams({
      challenge,
      challenge_method: 'S256',
      nonce,
    })
    if (cfg.sendRedirectUri) params.set('redirect_uri', cfg.redirectUri)
    params.set('client_id', cfg.clientId)
    params.set('machine_id', randomUUID())
    const state = `qd-${Date.now()}`
    this.pruneLogins()
    this.logins.set(state, { state, realm, verifier, nonce, createdAt: Date.now(), config: cfg })
    return { state, authUrl: `${cfg.website}/device/selectAccounts?${params.toString()}`, realm }
  }

  cancelLogin(state: string): boolean {
    return this.logins.delete(state)
  }

  async pollLogin(state: string): Promise<DevicePollView> {
    const info = this.logins.get(state)
    if (!info) return { status: 'unknown', message: '登录会话不存在或已取消' }
    if (Date.now() - info.createdAt > LOGIN_TTL_MS) {
      this.logins.delete(state)
      return { status: 'expired', message: '授权窗口已过期，请重新发起登录' }
    }
    const cfg = info.config
    const q = new URLSearchParams({ nonce: info.nonce, verifier: info.verifier, challenge_method: 'S256' })
    let res: Awaited<ReturnType<typeof fetchPublic>> | undefined
    let usedBase = ''
    let lastError: unknown
    for (const base of openapiCandidates(info.realm)) {
      try {
        res = await fetchPublic(`${base}${PATH.devicePoll}?${q.toString()}`, {
          headers: { Accept: 'application/json', 'User-Agent': 'QoderWork' },
          timeoutMs: 20000,
          allowLocal: this.allowLocal,
        })
        usedBase = base
        break
      } catch (err) {
        lastError = err
        if (err instanceof UpstreamError && (err.status === 404 || err.status === 202) && !isRegionalFailure(err)) {
          return { status: 'pending', message: '等待浏览器完成 Qoder 设备授权' }
        }
        if (err instanceof UpstreamError && isRegionalFailure(err)) continue
        if (!(err instanceof UpstreamError)) return { status: 'pending', message: err instanceof Error ? err.message : '轮询失败，请稍后重试' }
        return { status: 'error', message: err.message }
      }
    }
    if (!res) {
      return { status: 'pending', message: lastError instanceof Error ? lastError.message : '轮询失败，请稍后重试' }
    }
    if (res.status === 404 || res.status === 202) return { status: 'pending', message: '等待浏览器完成 Qoder 设备授权' }
    if (res.status < 200 || res.status >= 300) {
      return { status: 'error', message: `授权接口返回 HTTP ${res.status}` }
    }
    let data: TokenResponse
    try {
      data = JSON.parse(res.body.toString('utf8')) as TokenResponse
    } catch {
      return { status: 'pending', message: '等待授权结果' }
    }
    const token = data.token || data.device_token || ''
    if (!token) return { status: 'pending', message: '等待授权结果' }

    let uid = String(data.user_id || '')
    let nickname = ''
    let userType = 'personal_professional_trial'
    let orgId = ''
    let orgName = ''
    try {
      const ui = await this.fetchUserinfo(cfg, token, usedBase)
      uid = String(ui.id || uid)
      nickname = String(ui.name || '')
      userType = String(ui.user_type || '') || userType
      orgId = String(ui.organization_id || ui.organizationId || '')
      orgName = String(ui.organization_name || ui.organizationName || '')
    } catch {}

    if (!this.logins.has(state)) return { status: 'unknown', message: '登录会话已取消' }
    this.logins.delete(state)
    const record: AccountRecord = {
      id: randomId(10),
      realm: info.realm,
      uid: uid || `q-${randomBytes(12).toString('hex')}`,
      nickname: nickname || `u${uid.slice(-6)}`,
      source: 'oauth',
      domain: cfg.domain,
      enabled: true,
      accessToken: token,
      refreshToken: data.refresh_token || '',
      expiresAt: expiryFrom(data),
      userType,
      organizationId: orgId,
      organizationName: orgName,
      createdAt: Date.now(),
      lastError: '',
      cooldownUntil: 0,
      modelCooldowns: {},
      failCount: 0,
    }
    const saved = this.store.addAccount(record)
    return { status: 'ok', message: '账号已添加', account: toView(saved) }
  }

  async importPat(patRaw: string, realm: Realm): Promise<AccountView> {
    const pat = patRaw.trim()
    if (!pat.startsWith('pt-')) throw new UpstreamError(400, 'PAT 必须以 pt- 开头')
    const cfg = REALMS[realm]
    let data: TokenResponse | undefined
    let usedBase = ''
    let lastError: unknown
    for (const base of openapiCandidates(realm)) {
      try {
        data = await this.postJson<TokenResponse>(`${base}${PATH.jobExchange}`, { personal_token: pat }, cfg)
        usedBase = base
        break
      } catch (err) {
        lastError = err
        if (err instanceof UpstreamError && isRegionalFailure(err)) continue
        throw err
      }
    }
    if (!data) throw lastError instanceof Error ? lastError : new UpstreamError(502, '令牌交换失败')
    const token = data.token || ''
    if (!token) throw new UpstreamError(502, '令牌交换未返回 token')
    let uid = ''
    let nickname = ''
    let userType = 'personal_professional_trial'
    let orgId = ''
    let orgName = ''
    try {
      const ui = await this.fetchUserinfo(cfg, token, usedBase)
      uid = String(ui.id || '')
      nickname = String(ui.name || '')
      userType = String(ui.user_type || '') || userType
      orgId = String(ui.organization_id || ui.organizationId || '')
      orgName = String(ui.organization_name || ui.organizationName || '')
    } catch {}
    const record: AccountRecord = {
      id: randomId(10),
      realm,
      uid: uid || `p-${randomBytes(12).toString('hex')}`,
      nickname: nickname || `u${uid.slice(-6)}`,
      source: 'pat',
      domain: cfg.domain,
      enabled: true,
      accessToken: token,
      refreshToken: data.refresh_token || '',
      personalToken: pat,
      expiresAt: expiryFrom(data),
      userType,
      organizationId: orgId,
      organizationName: orgName,
      createdAt: Date.now(),
      lastError: '',
      cooldownUntil: 0,
      modelCooldowns: {},
      failCount: 0,
    }
    return toView(this.store.addAccount(record))
  }

  async ensureFresh(record: AccountRecord): Promise<boolean> {
    if (record.accessToken && Date.now() < record.expiresAt - REFRESH_BEFORE_MS) return true
    if (!record.refreshToken && !record.personalToken) return Date.now() < record.expiresAt
    return this.refresh(record)
  }

  refresh(record: AccountRecord): Promise<boolean> {
    const inflight = this.refreshing.get(record.id)
    if (inflight) return inflight
    const task = this.doRefresh(record).finally(() => this.refreshing.delete(record.id))
    this.refreshing.set(record.id, task)
    return task
  }

  private async doRefresh(record: AccountRecord): Promise<boolean> {
    const cfg = REALMS[record.realm]
    if (!record.refreshToken && !record.personalToken) {
      record.lastError = '没有可用的刷新令牌，请重新添加账号'
      this.store.saveAccounts()
      return false
    }
    let lastError = '刷新返回空令牌'
    for (const base of openapiCandidates(record.realm)) {
      let data: TokenResponse | undefined
      try {
        if (record.refreshToken.startsWith('drt-')) {
          data = await this.postJson<TokenResponse>(`${base}${PATH.deviceRefresh}`, { refresh_token: record.refreshToken }, cfg)
        } else {
          if (record.refreshToken) {
            try {
              data = await this.postJson<TokenResponse>(`${base}${PATH.jobRefresh}`, { refresh_token: record.refreshToken }, cfg)
            } catch (err) {
              if (isSessionDead(err)) {
                record.enabled = false
                record.lastError = '登录已失效，请重新添加账号'
                this.store.saveAccounts()
                return false
              }
              if (isRegionalFailure(err)) {
                lastError = err.message
                continue
              }
              data = undefined
            }
          }
          if (!data?.token && record.personalToken) {
            data = await this.postJson<TokenResponse>(`${base}${PATH.jobExchange}`, { personal_token: record.personalToken }, cfg)
          }
        }
      } catch (err) {
        if (isSessionDead(err)) {
          record.enabled = false
          record.lastError = '登录已失效，请重新添加账号'
          this.store.saveAccounts()
          return false
        }
        lastError = err instanceof Error ? err.message : '未知错误'
        continue
      }
      const token = data?.token || data?.device_token || ''
      if (!token) {
        lastError = '刷新返回空令牌'
        continue
      }
      record.accessToken = token
      record.refreshToken = data?.refresh_token || record.refreshToken
      record.expiresAt = expiryFrom(data ?? {})
      record.lastRefreshAt = Date.now()
      record.lastError = ''
      record.cooldownUntil = 0
      this.store.saveAccounts()
      return true
    }
    record.lastError = `刷新失败：${lastError}`
    this.store.saveAccounts()
    return false
  }

  pick(realm: Realm, exclude?: Set<string>, modelKey?: string): AccountRecord | undefined {
    const now = Date.now()
    const candidates = this.store.accounts.filter((a) => a.realm === realm && a.enabled && a.accessToken)
    const available = candidates.filter((a) => !exclude?.has(a.id))
    const eligible = available.filter((a) => {
      if (a.cooldownUntil > now) return false
      const until = modelKey ? a.modelCooldowns[modelKey] || 0 : 0
      return until <= now
    })
    if (!eligible.length) return undefined
    eligible.sort((a, b) => {
      const aFresh = a.expiresAt > now ? 0 : 1
      const bFresh = b.expiresAt > now ? 0 : 1
      if (aFresh !== bFresh) return aFresh - bFresh
      const aErr = a.lastError ? 1 : 0
      const bErr = b.lastError ? 1 : 0
      if (aErr !== bErr) return aErr - bErr
      return (a.lastRefreshAt || a.createdAt) - (b.lastRefreshAt || b.createdAt)
    })
    return eligible[0]
  }

  hasUsable(realm: Realm, modelKey?: string): boolean {
    const now = Date.now()
    return this.store.accounts.some((a) =>
      a.realm === realm && a.enabled && a.accessToken && a.cooldownUntil <= now &&
      (!modelKey || (a.modelCooldowns[modelKey] || 0) <= now),
    )
  }

  markFailure(record: AccountRecord, status: number, detail: string, modelKey?: string): void {
    record.failCount = (record.failCount || 0) + 1
    record.lastError = detail.slice(0, 240)
    const now = Date.now()
    if (status === 429) {
      const retryAfter = parseRetryAfter(detail)
      if (modelKey) record.modelCooldowns[modelKey] = now + (retryAfter || 60000)
      else record.cooldownUntil = now + (retryAfter || 60000)
    } else if (status === 401 || status === 403) {
      record.cooldownUntil = now + 60000
    } else {
      const backoff = Math.min(5 * 60 * 1000, 5000 * 2 ** Math.min(record.failCount - 1, 6))
      record.cooldownUntil = now + backoff
    }
    this.store.saveAccounts()
  }

  markSuccess(record: AccountRecord): void {
    record.failCount = 0
    record.lastError = ''
    record.cooldownUntil = 0
    record.lastRefreshAt = Date.now()
  }

  async views(refresh = false): Promise<AccountView[]> {
    const now = Date.now()
    await Promise.all(this.store.accounts
      .filter((record) => record.enabled && record.accessToken)
      .map(async (record) => {
        if (!refresh && record.quota && now - record.quota.updatedAt < QUOTA_TTL_MS) return
        await this.refreshQuota(record)
      }))
    return this.store.accountViews()
  }

  private async refreshQuota(record: AccountRecord): Promise<void> {
    try {
      if (!(await this.ensureFresh(record))) throw new UpstreamError(401, record.lastError || '账号凭证不可用')
      const cfg = REALMS[record.realm]
      let lastError: unknown
      for (const base of openapiCandidates(record.realm)) {
        try {
          const res = await fetchPublic(`${base}${PATH.quota}`, {
            headers: {
              Accept: 'application/json, text/plain, */*',
              'User-Agent': cfg.ua || CLIENT_UA,
              Authorization: `Bearer ${record.accessToken}`,
              'X-Request-ID': randomUUID(),
              'X-Machine-ID': deriveId(record.uid, 'machine'),
              'X-Session-ID': deriveId(record.uid, 'session'),
              Origin: cfg.website,
              Referer: `${cfg.website}/`,
            },
            timeoutMs: 15000,
            allowLocal: this.allowLocal,
          })
          if (res.status === 404 && /region not found/i.test(res.body.toString('utf8'))) {
            lastError = new UpstreamError(404, '当前区域不支持额度接口')
            continue
          }
          if (res.status < 200 || res.status >= 300) {
            throw new UpstreamError(res.status, `额度接口返回 HTTP ${res.status}`, res.body.toString('utf8').slice(0, 300))
          }
          let data: unknown
          try {
            data = JSON.parse(res.body.toString('utf8')) as unknown
          } catch {
            throw new UpstreamError(502, '额度接口返回无效 JSON')
          }
          const quota = normalizeQuotaPayload(data)
          if (!quota) throw new UpstreamError(502, '额度接口未返回可识别的额度字段')
          record.quota = { ...quota, updatedAt: Date.now() }
          record.quotaError = ''
          this.store.saveAccounts()
          return
        } catch (err) {
          lastError = err
        }
      }
      throw lastError instanceof Error ? lastError : new UpstreamError(502, '查询额度失败')
    } catch (err) {
      record.quotaError = err instanceof Error ? err.message : '查询额度失败'
      this.store.saveAccounts()
    }
  }

  private pruneLogins(): void {
    const now = Date.now()
    for (const [state, info] of this.logins) {
      if (now - info.createdAt > LOGIN_TTL_MS) this.logins.delete(state)
    }
  }

  private async postJson<T>(url: string, body: Record<string, unknown>, cfg: RealmConfig): Promise<T> {
    const res = await fetchPublic(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': cfg.ua || CLIENT_UA },
      body: JSON.stringify(body),
      timeoutMs: 30000,
      allowLocal: this.allowLocal,
    })
    const text = res.body.toString('utf8')
    if (res.status < 200 || res.status >= 300) {
      throw new UpstreamError(res.status, `账号接口返回 HTTP ${res.status}`, text.slice(0, 300))
    }
    try {
      return JSON.parse(text) as T
    } catch {
      throw new UpstreamError(502, '账号接口返回无效 JSON')
    }
  }

  private async fetchUserinfo(cfg: RealmConfig, token: string, base: string): Promise<TokenResponse> {
    const res = await fetchPublic(`${base}${PATH.userinfo}`, {
      headers: { Accept: 'application/json', 'User-Agent': cfg.ua || CLIENT_UA, Authorization: `Bearer ${token}` },
      timeoutMs: 15000,
      allowLocal: this.allowLocal,
    })
    if (res.status < 200 || res.status >= 300) {
      throw new UpstreamError(res.status, `用户信息接口返回 HTTP ${res.status}`)
    }
    return JSON.parse(res.body.toString('utf8')) as TokenResponse
  }
}

function isRegionalFailure(err: unknown): err is UpstreamError {
  if (!(err instanceof UpstreamError)) return false
  if (err.status === 404) return /region not found/i.test(err.detail) || /region not found/i.test(err.message)
  return err.status >= 500 || err.status === 429
}

function isSessionDead(err: unknown): boolean {
  return err instanceof UpstreamError && (err.status === 401 || err.status === 403) && /TOKEN_EXPIRE|expire/i.test(err.detail)
}

function expiryFrom(data: TokenResponse): number {
  if (typeof data.expires_in === 'number' && data.expires_in > 0) {
    // Qoder returns milliseconds for expires_in.
    return Date.now() + data.expires_in
  }
  if (data.expires_at) {
    const ts = Date.parse(data.expires_at)
    if (Number.isFinite(ts)) return ts
  }
  return Date.now() + 30 * 24 * 3600 * 1000
}

function parseRetryAfter(detail: string): number | undefined {
  const raw = detail.match(/retryAfterSeconds["']?\s*[:=]\s*(\d+)/i) || detail.match(/retry.?after["']?\s*[:=]\s*(\d+)/i)
  if (!raw) return undefined
  const seconds = Number(raw[1])
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) * 1000 : undefined
}

function toView(record: AccountRecord): AccountView {
  return {
    id: record.id,
    realm: record.realm,
    uid: record.uid,
    nickname: record.nickname,
    source: record.source,
    enabled: record.enabled,
    expiresAt: record.expiresAt,
    userType: record.userType,
    organizationName: record.organizationName,
    createdAt: record.createdAt,
    lastError: record.lastError,
    cooldownUntil: record.cooldownUntil,
    hasRefreshToken: Boolean(record.refreshToken || record.personalToken),
    quota: record.quota,
    quotaError: record.quotaError,
  }
}
