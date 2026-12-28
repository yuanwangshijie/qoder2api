import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { scryptHash } from './security.js'

export interface GatewayConfig {
  port: number
  host: string
  dataDir: string
  webDist?: string
  buildId: string
  version: string
  trustProxy: boolean | string | string[]
  publicUrl: string
  allowLocalUpstream: boolean
  maxUpstreamBodyBytes: number
  adminUser: string
  adminPasswordHash: string
  gatewayOverrides: Partial<Record<'cn' | 'intl', { gateway?: string; fallbacks?: string[] }>>
}

export function defaultDataDir(): string {
  let dir = process.cwd()
  for (let i = 0; i < 6; i += 1) {
    if (existsSync(path.join(dir, 'pnpm-workspace.yaml'))) return path.join(dir, 'data')
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return path.resolve(process.cwd(), 'data')
}

export function parsePort(value: string | undefined, fallback: number): number {
  if (!value) return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`无效端口：${value}`)
  return n
}

function loadDevAdminSecret(dataDir: string): { user: string; passwordHash: string } {
  const file = path.join(dataDir, 'admin.json')
  if (existsSync(file)) {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { user?: string; passwordHash?: string }
    if (parsed.passwordHash) return { user: parsed.user || 'admin', passwordHash: parsed.passwordHash }
  }
  const password = randomBytes(12).toString('base64url')
  const hash = scryptHash(password)
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(file, JSON.stringify({ user: 'admin', passwordHash: hash }, null, 2), { mode: 0o600 })
  console.warn(`[qoder2api] 未设置 ADMIN_PASSWORD，已生成随机管理密码（仅本次显示）：${password}`)
  return { user: 'admin', passwordHash: hash }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const dataDir = env.DATA_DIR ? path.resolve(env.DATA_DIR) : defaultDataDir()
  mkdirSync(dataDir, { recursive: true })
  let adminUser = env.ADMIN_USER || 'admin'
  let adminPasswordHash = env.ADMIN_PASSWORD_HASH || ''
  if (!adminPasswordHash && env.ADMIN_PASSWORD) {
    adminPasswordHash = scryptHash(env.ADMIN_PASSWORD)
  }
  if (!adminPasswordHash) {
    const dev = loadDevAdminSecret(dataDir)
    adminUser = dev.user
    adminPasswordHash = dev.passwordHash
  }
  const trustRaw = env.TRUST_PROXY || 'false'
  const trustProxy: boolean | string | string[] = trustRaw === 'false' || trustRaw === '' ? false : trustRaw === 'true' ? true : trustRaw.split(',').map((s) => s.trim()).filter(Boolean)
  const webDist = env.WEB_DIST ? path.resolve(env.WEB_DIST) : undefined
  return {
    port: parsePort(env.PORT, 8790),
    host: env.HOST || '127.0.0.1',
    dataDir,
    webDist,
    buildId: env.BUILD_ID || 'dev',
    version: '0.1.0',
    trustProxy,
    publicUrl: (env.PUBLIC_URL || '').replace(/\/+$/, ''),
    allowLocalUpstream: env.ALLOW_LOCAL_UPSTREAM === '1',
    maxUpstreamBodyBytes: Number(env.QD_MAX_BODY_MB || 29) * 1024 * 1024,
    adminUser,
    adminPasswordHash,
    gatewayOverrides: {},
  }
}
