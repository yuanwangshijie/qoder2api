export type Realm = 'cn' | 'intl'

export interface AccountQuotaView {
  remain: number
  used: number
  total: number
  unlimited: boolean
  updatedAt: number
}

export interface AccountUsageView {
  requests: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

export interface AccountView {
  id: string
  realm: Realm
  uid: string
  nickname: string
  source: 'oauth' | 'pat'
  enabled: boolean
  expiresAt: number
  userType: string
  organizationName: string
  createdAt: number
  lastError: string
  cooldownUntil: number
  hasRefreshToken: boolean
  quota?: AccountQuotaView
  quotaError?: string
  usage?: AccountUsageView
}

export interface ApiKeyView {
  id: string
  name: string
  prefix: string
  key?: string
  realm?: Realm
  createdAt: number
  lastUsedAt: number
}

export interface UsageRow {
  ts: number
  keyId: string
  keyName: string
  apiKey?: string
  accountId: string
  realm: Realm
  model: string
  promptTokens: number
  completionTokens: number
  totalTokens: number
  stream: boolean
  ms: number
  ok: boolean
  error?: string
  protocol?: 'chat' | 'responses' | 'anthropic'
  tokensPerSecond?: number
}

export interface DailyStat {
  day: string
  requests: number
  errors: number
  promptTokens: number
  completionTokens: number
}

export interface Overview {
  version: string
  buildId: string
  accounts: { total: number; enabled: number; cn: number; intl: number }
  keys: number
  models: number
  totals: { requests: number; errors: number; promptTokens: number; completionTokens: number }
  today: DailyStat
  daily: DailyStat[]
}

export interface DeviceLoginView {
  state: string
  authUrl: string
  realm: Realm
}

export interface DevicePollView {
  status: 'pending' | 'ok' | 'error' | 'expired' | 'unknown'
  message: string
  account?: AccountView
}

export interface ModelView {
  id: string
  realm: Realm
  reasoning: boolean
  context: number
}
