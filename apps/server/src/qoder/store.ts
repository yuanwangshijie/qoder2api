import { appendFileSync, chmodSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { AccountQuotaView, AccountUsageView, ApiKeyView, Realm, UsageRow } from '@qoder2api/shared'
import { generateApiKey, keyPrefix, randomId, sha256 } from './security.js'

export interface AccountRecord {
  id: string
  realm: Realm
  uid: string
  nickname: string
  source: 'oauth' | 'pat'
  domain: string
  enabled: boolean
  accessToken: string
  refreshToken: string
  personalToken?: string
  expiresAt: number
  lastRefreshAt?: number
  userType: string
  organizationId: string
  organizationName: string
  createdAt: number
  lastError: string
  cooldownUntil: number
  modelCooldowns: Record<string, number>
  failCount: number
  quota?: AccountQuotaView
  quotaError?: string
}

export interface ApiKeyRecord {
  id: string
  name: string
  prefix: string
  keyHash: string
  key?: string
  createdAt: number
  lastUsedAt: number
  enabled: boolean
  realm?: Realm
}

export interface SettingsRecord {
  sessionSecret: string
  adminUser: string
  adminPasswordHash: string
  defaultRealm: Realm
}

function safeWrite(file: string, data: string, mode = 0o600): void {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, data, { mode })
  try {
    chmodSync(tmp, mode)
  } catch {}
  renameSync(tmp, file)
}

function readJson<T>(file: string, fallback: T): T {
  if (!existsSync(file)) return fallback
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    throw new Error(`数据文件损坏：${path.basename(file)}，已拒绝启动以避免覆盖原数据，请先恢复备份`)
  }
}

export class DataStore {
  readonly dir: string
  readonly accounts: AccountRecord[]
  readonly keys: ApiKeyRecord[]
  settings: SettingsRecord

  constructor(dir: string, defaults: { adminUser: string; adminPasswordHash: string; sessionSecret: string }) {
    this.dir = dir
    mkdirSync(dir, { recursive: true })
    this.accounts = readJson<AccountRecord[]>(this.file('accounts.json'), [])
    this.keys = readJson<ApiKeyRecord[]>(this.file('keys.json'), [])
    let keysMigrated = false
    for (const key of this.keys) {
      const safePrefix = key.keyHash.slice(0, 8)
      if (key.prefix !== safePrefix) {
        key.prefix = safePrefix
        keysMigrated = true
      }
    }
    if (keysMigrated) this.saveKeys()
    const existing = readJson<Partial<SettingsRecord>>(this.file('settings.json'), {})
    this.settings = {
      sessionSecret: existing.sessionSecret || defaults.sessionSecret,
      adminUser: existing.adminUser || defaults.adminUser,
      adminPasswordHash: existing.adminPasswordHash || defaults.adminPasswordHash,
      defaultRealm: existing.defaultRealm === 'intl' ? 'intl' : 'cn',
    }
    this.saveSettings()
  }

  file(name: string): string {
    return path.join(this.dir, name)
  }

  saveSettings(): void {
    safeWrite(this.file('settings.json'), JSON.stringify(this.settings, null, 2))
  }

  saveAccounts(): void {
    safeWrite(this.file('accounts.json'), JSON.stringify(this.accounts, null, 2))
  }

  saveKeys(): void {
    safeWrite(this.file('keys.json'), JSON.stringify(this.keys, null, 2))
  }

  findAccount(id: string): AccountRecord | undefined {
    return this.accounts.find((a) => a.id === id)
  }

  addAccount(record: AccountRecord): AccountRecord {
    const existing = this.accounts.find((a) => a.uid === record.uid && a.realm === record.realm)
    if (existing) {
      Object.assign(existing, record, { id: existing.id, createdAt: existing.createdAt })
      this.saveAccounts()
      return existing
    }
    this.accounts.push(record)
    this.saveAccounts()
    return record
  }

  removeAccount(id: string): boolean {
    const index = this.accounts.findIndex((a) => a.id === id)
    if (index < 0) return false
    this.accounts.splice(index, 1)
    this.saveAccounts()
    return true
  }

  createKey(name: string, realm?: Realm): { record: ApiKeyRecord; key: string } {
    const key = generateApiKey()
    const record: ApiKeyRecord = {
      id: randomId(8),
      name: name.trim().slice(0, 60) || 'default',
      prefix: keyPrefix(key),
      keyHash: sha256(key),
      key,
      createdAt: Date.now(),
      lastUsedAt: 0,
      enabled: true,
      ...(realm ? { realm } : {}),
    }
    this.keys.push(record)
    this.saveKeys()
    return { record, key }
  }

  findKeyByHash(hash: string): ApiKeyRecord | undefined {
    return this.keys.find((k) => k.keyHash === hash)
  }

  removeKey(id: string): boolean {
    const index = this.keys.findIndex((k) => k.id === id)
    if (index < 0) return false
    this.keys.splice(index, 1)
    this.saveKeys()
    return true
  }

  appendUsage(row: UsageRow): void {
    const file = this.file('usage.jsonl')
    try {
      mkdirSync(this.dir, { recursive: true })
      const maxBytes = Number(process.env.USAGE_MAX_BYTES) || 20 * 1024 * 1024
      if (existsSync(file) && statSync(file).size > maxBytes) {
        const rotated = `${file}.1`
        if (existsSync(rotated)) unlinkSync(rotated)
        renameSync(file, rotated)
      }
      const line = `${JSON.stringify(row)}\n`
      appendFileSync(file, line, { mode: 0o600 })
    } catch {}
  }

  readUsage(limit = 500): UsageRow[] {
    const file = this.file('usage.jsonl')
    if (!existsSync(file)) return []
    const lines = readTailLines(file, limit)
    const rows: UsageRow[] = []
    for (const line of lines.slice(-limit)) {
      try {
        rows.push(JSON.parse(line) as UsageRow)
      } catch {}
    }
    return rows.reverse()
  }

  accountViews() {
    const usage = this.accountUsageTotals()
    return this.accounts.map((a) => ({
      id: a.id,
      realm: a.realm,
      uid: a.uid,
      nickname: a.nickname,
      source: a.source,
      enabled: a.enabled,
      expiresAt: a.expiresAt,
      userType: a.userType,
      organizationName: a.organizationName,
      createdAt: a.createdAt,
      lastError: a.lastError,
      cooldownUntil: a.cooldownUntil,
      hasRefreshToken: Boolean(a.refreshToken || a.personalToken),
      quota: a.quota,
      quotaError: a.quotaError,
      usage: usage[a.id] || { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    }))
  }

  accountUsageTotals(): Record<string, AccountUsageView> {
    const totals: Record<string, AccountUsageView> = {}
    for (const row of this.readUsage(100_000)) {
      const item = totals[row.accountId] || { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 }
      item.requests += 1
      item.promptTokens += row.promptTokens || 0
      item.completionTokens += row.completionTokens || 0
      item.totalTokens += row.totalTokens || 0
      totals[row.accountId] = item
    }
    return totals
  }

  keyViews(): ApiKeyView[] {
    return this.keys.map((k) => ({
      id: k.id,
      name: k.name,
      prefix: k.prefix,
      key: k.key,
      ...(k.realm ? { realm: k.realm } : {}),
      createdAt: k.createdAt,
      lastUsedAt: k.lastUsedAt,
    }))
  }
}

function readTailLines(file: string, limit: number): string[] {
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size
    let position = size
    let newlines = 0
    const chunks: Buffer[] = []
    while (position > 0 && newlines <= limit) {
      const length = Math.min(64 * 1024, position)
      position -= length
      const buffer = Buffer.allocUnsafe(length)
      const read = readSync(fd, buffer, 0, length, position)
      const chunk = buffer.subarray(0, read)
      chunks.unshift(chunk)
      for (const byte of chunk) if (byte === 10) newlines += 1
    }
    return Buffer.concat(chunks).toString('utf8').trim().split('\n').filter(Boolean).slice(-limit)
  } finally {
    closeSync(fd)
  }
}
