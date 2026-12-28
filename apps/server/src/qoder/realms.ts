import type { Realm } from '@qoder2api/shared'

export interface RealmConfig {
  realm: Realm
  name: string
  openapi: string
  openapiFallbacks: string[]
  gateway: string
  gatewayFallbacks: string[]
  website: string
  domain: string
  clientId: string
  redirectUri: string
  ua: string
  sendRedirectUri: boolean
  nonceDashed: boolean
}

export const REALMS: Record<Realm, RealmConfig> = {
  cn: {
    realm: 'cn',
    name: '国内版',
    openapi: 'https://openapi.qoder.com.cn',
    openapiFallbacks: ['https://gateway.qoder.com.cn'],
    gateway: 'https://gateway.qoder.com.cn',
    gatewayFallbacks: [],
    website: 'https://qoder.com.cn',
    domain: 'qoder.com.cn',
    clientId: '1c5e33e1-364d-4ce6-b02c-acaa81274a5c',
    redirectUri: 'qoder-work-cn://',
    ua: 'QoderWork/1.1.75',
    sendRedirectUri: true,
    nonceDashed: true,
  },
  intl: {
    realm: 'intl',
    name: '国际版',
    openapi: 'https://api.qoder.sh',
    openapiFallbacks: ['https://openapi.qoder.sh'],
    gateway: 'https://api.qoder.sh',
    gatewayFallbacks: ['https://api3.qoder.sh', 'https://api2.qoder.sh', 'https://api1.qoder.sh'],
    website: 'https://qoder.com',
    domain: 'qoder.com',
    clientId: 'e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb',
    redirectUri: 'qoder://aicoding.aicoding-agent/login-success',
    ua: 'Qoder/1.1.75',
    sendRedirectUri: false,
    nonceDashed: false,
  },
}

export const CHAT_PATH = '/algo/api/v2/service/pro/sse/agent_chat_generation?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1'

export const PATH = {
  devicePoll: '/api/v1/deviceToken/poll',
  deviceRefresh: '/api/v1/deviceToken/refresh',
  jobExchange: '/api/v1/jobToken/exchange',
  jobRefresh: '/api/v1/jobToken/refresh',
  userinfo: '/api/v1/userinfo',
  quota: '/api/v2/quota/usage',
} as const

export function gatewayHosts(realm: Realm, gatewayOverride?: string, fallbacksOverride?: string[]): string[] {
  const cfg = REALMS[realm]
  const envKey = realm === 'cn' ? 'QD_CN_GATEWAY' : 'QD_INTL_GATEWAY'
  const envHost = (process.env[envKey] || '').trim().replace(/\/+$/, '')
  const hosts: string[] = []
  const push = (value: string | undefined) => {
    const clean = (value || '').trim().replace(/\/+$/, '')
    if (clean && !hosts.includes(clean)) hosts.push(clean)
  }
  push(envHost)
  push(gatewayOverride || cfg.gateway)
  for (const host of fallbacksOverride ?? cfg.gatewayFallbacks) push(host)
  return hosts
}

export function openapiCandidates(realm: Realm): string[] {
  const cfg = REALMS[realm]
  const envKey = realm === 'cn' ? 'QD_CN_OPENAPI' : 'QD_INTL_OPENAPI'
  const out: string[] = []
  const push = (value: string | undefined) => {
    const clean = (value || '').trim().replace(/\/+$/, '')
    if (clean && !out.includes(clean)) out.push(clean)
  }
  push(process.env[envKey])
  push(cfg.openapi)
  for (const host of cfg.openapiFallbacks) push(host)
  if (realm === 'intl') push('https://center.qoder.sh')
  push(`https://openapi.${cfg.domain}`)
  push(cfg.website)
  return out
}
