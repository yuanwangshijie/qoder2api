import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

export class UpstreamError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly detail = '',
    readonly code = '',
  ) {
    super(message)
    this.name = 'UpstreamError'
  }
}

export function isPrivateAddress(address: string): boolean {
  const ip = address.toLowerCase()
  if (ip === '::1' || ip === '::' || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true
  if (ip.startsWith('::ffff:')) return isPrivateAddress(ip.slice(7))
  const v4 = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (!v4) return false
  const [a, b] = [Number(v4[1]), Number(v4[2])]
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 0) ||
    a >= 224
  )
}

export async function assertPublicHttpUrl(rawUrl: string, allowLocal: boolean): Promise<URL> {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new UpstreamError(500, '网关配置错误：地址无效')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new UpstreamError(500, '网关配置错误：仅支持 http/https')
  }
  if (url.username || url.password) throw new UpstreamError(500, '网关配置错误：地址不能包含认证信息')
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!allowLocal) {
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) {
      throw new UpstreamError(500, '出站地址不被允许')
    }
    if (isIP(host)) {
      if (isPrivateAddress(host)) throw new UpstreamError(500, '出站地址不被允许')
    } else {
      let results: Array<{ address: string }>
      try {
        results = await lookup(host, { all: true })
      } catch {
        throw new UpstreamError(502, `无法解析上游地址：${host}`)
      }
      if (!results.length || results.some((r) => isPrivateAddress(r.address))) {
        throw new UpstreamError(500, '出站地址不被允许')
      }
    }
  }
  return url
}

export interface HttpOptions {
  method?: string
  headers?: Record<string, string>
  body?: string | Buffer
  timeoutMs?: number
  allowLocal?: boolean
  maxBytes?: number
}

export interface HttpResponse {
  status: number
  headers: Headers
  body: Buffer
}

export async function fetchPublic(rawUrl: string, options: HttpOptions = {}): Promise<HttpResponse> {
  const url = await assertPublicHttpUrl(rawUrl, options.allowLocal ?? false)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 30000)
  try {
    const res = await fetch(url, {
      method: options.method ?? 'GET',
      headers: options.headers,
      body: options.body as BodyInit | undefined,
      redirect: 'error',
      signal: controller.signal,
    })
    const max = options.maxBytes ?? 8 * 1024 * 1024
    const declared = Number(res.headers.get('content-length') || 0)
    if (declared > max) {
      controller.abort()
      throw new UpstreamError(502, '上游响应过大')
    }
    const reader = res.body?.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > max) {
          await reader.cancel()
          throw new UpstreamError(502, '上游响应过大')
        }
        chunks.push(value)
      }
    }
    return { status: res.status, headers: res.headers, body: Buffer.concat(chunks) }
  } catch (err) {
    if (err instanceof UpstreamError) throw err
    if (controller.signal.aborted) throw new UpstreamError(504, '上游请求超时')
    throw new UpstreamError(502, `无法连接上游：${err instanceof Error ? err.message : '未知错误'}`)
  } finally {
    clearTimeout(timeout)
  }
}

export async function fetchJson<T = Record<string, unknown>>(rawUrl: string, options: HttpOptions = {}): Promise<T> {
  const res = await fetchPublic(rawUrl, options)
  const text = res.body.toString('utf8')
  if (res.status < 200 || res.status >= 300) {
    throw new UpstreamError(res.status, `上游返回 HTTP ${res.status}`, text.slice(0, 400))
  }
  try {
    return JSON.parse(text) as T
  } catch {
    throw new UpstreamError(502, '上游返回了无效的 JSON', text.slice(0, 200))
  }
}
