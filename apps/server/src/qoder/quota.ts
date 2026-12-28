import type { AccountQuotaView } from '@qoder2api/shared'

type BucketKind = 'personal' | 'shared'

interface QuotaBucket {
  kind: BucketKind
  remain: number
  used: number
  total: number
  available: boolean
  unlimited: boolean
}

const QUOTA_KEYS = new Map<string, BucketKind>([
  ['userquota', 'personal'], ['planquota', 'personal'], ['subscriptionquota', 'personal'], ['basequota', 'personal'],
  ['addonquota', 'personal'], ['resourcepackage', 'personal'], ['resourcepackages', 'personal'], ['bonus', 'personal'],
  ['sota', 'personal'], ['sotacredits', 'personal'], ['sotaquota', 'personal'], ['sotaspecial', 'personal'],
  ['dedicatedresourcepackages', 'personal'], ['dedicatedresourcepackage', 'personal'], ['exclusivepackages', 'personal'], ['sotapackages', 'personal'],
  ['orgresourcepackage', 'shared'], ['sharedquota', 'shared'], ['teamquota', 'shared'], ['poolquota', 'shared'], ['sharedcredits', 'shared'], ['sharedcredit', 'shared'],
])

export function normalizeQuotaPayload(payload: unknown): Omit<AccountQuotaView, 'updatedAt'> | null {
  const buckets: QuotaBucket[] = []
  const queue: unknown[] = [payload]
  while (queue.length) {
    const node = queue.shift()
    if (Array.isArray(node)) {
      queue.push(...node)
      continue
    }
    if (!node || typeof node !== 'object') continue
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      const kind = QUOTA_KEYS.get(key.toLowerCase())
      if (kind) {
        for (const item of Array.isArray(value) ? value : [value]) {
          const bucket = toBucket(item, kind)
          if (bucket) buckets.push(bucket)
        }
      }
      if (value && typeof value === 'object') queue.push(value)
    }
  }
  if (!buckets.length) return null

  const personal = buckets.filter((b) => b.kind === 'personal')
  const shared = buckets.find((b) => b.kind === 'shared' && b.available)
  const personalRemain = personal.reduce((sum, b) => sum + b.remain, 0)
  const personalUsed = personal.reduce((sum, b) => sum + b.used, 0)
  const personalTotal = personal.reduce((sum, b) => sum + b.total, 0)
  if (!shared) return { remain: personalRemain, used: personalUsed, total: personalTotal, unlimited: false }

  if (shared.unlimited) {
    return { remain: personalRemain, used: personalUsed + shared.used, total: personalTotal, unlimited: true }
  }
  return {
    remain: personalRemain + shared.remain,
    used: personalUsed + shared.used,
    total: personalTotal + shared.total,
    unlimited: false,
  }
}

function toBucket(value: unknown, kind: BucketKind): QuotaBucket | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const amount = Math.max(0, Math.round(value))
    return { kind, remain: amount, used: 0, total: amount, available: true, unlimited: false }
  }
  if (!value || typeof value !== 'object') return null
  const src = value as Record<string, unknown>
  const num = (...keys: string[]): number | undefined => {
    for (const key of keys) {
      const n = Number(src[key])
      if (src[key] !== null && src[key] !== '' && Number.isFinite(n)) return n
    }
    return undefined
  }
  let remain = num('remaining', 'remain', 'balance')
  let used = num('used')
  let total = kind === 'shared' ? num('cap') : undefined
  if (total === undefined) total = num('total', 'size', 'cap')
  if (total === undefined && remain !== undefined && used !== undefined) total = remain + used
  if (remain === undefined && total !== undefined && used !== undefined) remain = Math.max(0, total - used)
  if (remain === undefined && total === undefined) return null
  const unlimited = kind === 'shared' && total !== undefined && total < 0
  if (unlimited) total = 0
  const rawAvailable = src.available
  const available = rawAvailable === undefined || ![false, 0, 'false', '0', 'no', 'off'].includes(rawAvailable as never)
  return {
    kind,
    remain: Math.max(0, Math.round(remain || 0)),
    used: Math.max(0, Math.round(used || 0)),
    total: Math.max(0, Math.round(total || 0)),
    available,
    unlimited,
  }
}
