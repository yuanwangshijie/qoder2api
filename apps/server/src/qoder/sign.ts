import { constants, createCipheriv, createHash, publicEncrypt, randomBytes, randomUUID } from 'node:crypto'
import { deriveHostname, deriveId, deriveMachineToken, deriveMachineType, machineOs } from './fingerprint.js'

export const QODER_CUSTOM_ALPHABET = '_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!'
export const QODER_STD_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

const TO_CUSTOM = new Map<string, string>()
const TO_STD = new Map<string, string>()
for (let i = 0; i < QODER_STD_ALPHABET.length; i += 1) {
  TO_CUSTOM.set(QODER_STD_ALPHABET[i], QODER_CUSTOM_ALPHABET[i])
  TO_STD.set(QODER_CUSTOM_ALPHABET[i], QODER_STD_ALPHABET[i])
}
TO_CUSTOM.set('=', '$')
TO_STD.set('$', '=')

export function qoderEncode(plain: Buffer | string): string {
  const std = Buffer.from(plain).toString('base64')
  const n = std.length
  const a = Math.floor(n / 3)
  const rearranged = std.slice(n - a) + std.slice(a, n - a) + std.slice(0, a)
  let out = ''
  for (const ch of rearranged) out += TO_CUSTOM.get(ch) ?? ch
  return out
}

export function qoderDecode(encoded: string): Buffer {
  let std = ''
  for (const ch of encoded) std += TO_STD.get(ch) ?? ch
  const n = std.length
  const a = Math.floor(n / 3)
  const r1 = std.slice(0, a)
  const r2 = std.slice(a, n - a)
  const r3 = std.slice(n - a)
  return Buffer.from(r3 + r2 + r1, 'base64')
}

export function jsonSortedCompact(obj: Record<string, string | null | undefined>): string {
  const keys = Object.keys(obj).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(obj[k] ?? '')}`).join(',')}}`
}

export const COSY_VERSION = (process.env.QD_COSY_VERSION || '1.2.2-hotfix.2').trim() || '1.2.2-hotfix.2'
export const COSY_USER_AGENT = (process.env.QD_COSY_UA || 'undici').trim() || 'undici'
export const COSY_CLIENT_TYPE = (process.env.QD_COSY_CLIENTTYPE || '10').trim() || '10'
export const DEFAULT_USER_TYPE = 'personal_professional_trial'

export const SERVER_PUB_PEM = [
  '-----BEGIN PUBLIC KEY-----',
  'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDA8iMH5c02LilrsERw9t6Pv5Nc',
  '4k6Pz1EaDicBMpdpxKduSZu5OANqUq8er4GM95omAGIOPOh+Nx0spthYA2BqGz+l',
  '6HRkPJ7S236FZz73In/KVuLnwI8JJ2CbuJap8kvheCCZpmAWpb/cPx/3Vr/J6I17',
  'XcW+ML9FoCI6AOvOzwIDAQAB',
  '-----END PUBLIC KEY-----',
  '',
].join('\n')

export interface CosyIdentity {
  uid: string
  nickname?: string
  accessToken: string
  refreshToken?: string
  userType?: string
  orgId?: string
  orgName?: string
}

export interface CosyOptions {
  tempKey?: string
  realm?: string
}

export class CosySession {
  readonly uid: string
  readonly realm: string
  readonly machineId: string
  readonly machineToken: string
  readonly machineType: string
  readonly hostname: string
  readonly cosyKey: string
  readonly info: string

  constructor(identity: CosyIdentity, opts: CosyOptions = {}) {
    this.uid = identity.uid || ''
    this.realm = opts.realm || ''
    this.machineId = deriveId(this.uid, 'machine')
    this.machineToken = deriveMachineToken(this.uid)
    this.machineType = deriveMachineType(this.uid)
    this.hostname = deriveHostname(this.uid)

    const tempKey = opts.tempKey ?? randomBytes(8).toString('hex')
    const key = Buffer.from(tempKey, 'utf8')
    this.cosyKey = publicEncrypt({ key: SERVER_PUB_PEM, padding: constants.RSA_PKCS1_PADDING }, key).toString('base64')

    const identityDoc = jsonSortedCompact({
      name: identity.nickname ?? '',
      aid: this.uid,
      uid: this.uid,
      yx_uid: '',
      organization_id: identity.orgId ?? '',
      organization_name: identity.orgName ?? '',
      user_type: identity.userType || DEFAULT_USER_TYPE,
      security_oauth_token: identity.accessToken || '',
      refresh_token: identity.refreshToken ?? '',
    })
    const cipher = createCipheriv('aes-128-cbc', key, key)
    this.info = Buffer.concat([cipher.update(identityDoc, 'utf8'), cipher.final()]).toString('base64')
  }

  bearer(body: string, rawUrl: string, requestId: string = randomUUID(), nowMs: number = Date.now()) {
    let path = safePath(rawUrl)
    if (path.startsWith('/algo')) path = path.slice('/algo'.length)
    const payload = {
      cosyVersion: COSY_VERSION,
      ideVersion: '',
      info: this.info,
      requestId,
      version: 'v1',
    }
    const payloadB64 = Buffer.from(jsonSortedCompact(payload), 'utf8').toString('base64')
    const date = String(Math.floor(nowMs / 1000))
    const raw = [payloadB64, this.cosyKey, date, body, path].join('\n')
    const sig = createHash('md5').update(raw, 'utf8').digest('hex')
    return { payloadB64, date, authorization: `Bearer COSY.${payloadB64}.${sig}` }
  }

  headers(body: string, rawUrl: string, modelKey = ''): Record<string, string> {
    const { date, authorization } = this.bearer(body, rawUrl)
    const h: Record<string, string> = {
      'cosy-data-policy': 'disagree',
      'content-type': 'application/json',
      'cosy-business-product': 'app',
      'cosy-business-type': 'agent',
      'cosy-scene': 'app',
      'cosy-clienttype': COSY_CLIENT_TYPE,
      'cosy-date': date,
      'cosy-user': this.uid,
      'cosy-key': this.cosyKey,
      accept: 'text/event-stream',
      authorization,
      'accept-encoding': 'identity',
      'cosy-version': COSY_VERSION,
      'cosy-machineid': this.machineId,
      'login-version': 'v2',
      'user-agent': COSY_USER_AGENT,
      'cosy-machinetoken': this.machineToken,
      'cosy-machinetype': this.machineType,
      'cosy-machineos': machineOs(),
      'cosy-machinehostname': this.hostname,
      'cache-control': 'no-cache',
    }
    if (modelKey) {
      h['x-model-key'] = modelKey
      h['x-model-source'] = 'system'
    }
    return h
  }
}

function safePath(rawUrl: string): string {
  try {
    return new URL(rawUrl).pathname || '/'
  } catch {
    return '/'
  }
}
