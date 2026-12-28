import type { Realm } from '@qoder2api/shared'
import cnRaw from '../../assets/catalog_cn.json' with { type: 'json' }
import intlRaw from '../../assets/catalog_intl.json' with { type: 'json' }

export interface CatalogModel {
  key: string
  display_name?: string
  format?: string
  enable?: boolean
  is_vl?: boolean
  is_reasoning?: boolean
  is_free?: boolean
  is_default?: boolean
  price_factor?: number
  max_input_tokens?: number
  context_config?: Record<string, { token_count?: number; is_default?: boolean }>
  thinking_config?: {
    disabled?: unknown
    enabled?: { efforts?: Record<string, unknown> | string[]; is_default?: boolean }
  }
  [key: string]: unknown
}

const CATALOGS: Record<Realm, CatalogModel[]> = {
  cn: cnRaw as unknown as CatalogModel[],
  intl: intlRaw as unknown as CatalogModel[],
}

export function catalogFor(realm: Realm): CatalogModel[] {
  return CATALOGS[realm].filter((m) => m && m.enable !== false && typeof m.key === 'string')
}

function norm(value: unknown): string {
  return String(value ?? '').trim().toLowerCase()
}

export function displayId(model: CatalogModel): string {
  return String(model.display_name || model.key)
}

export function findModel(realm: Realm, requested: string): CatalogModel | undefined {
  const q = norm(requested)
  if (!q) return undefined
  const models = CATALOGS[realm].filter((m) => m && typeof m.key === 'string')
  return models.find((m) => norm(m.key) === q) ?? models.find((m) => norm(m.display_name) === q)
}

export function resolveModel(requested: string, realms: Realm[]): { realm: Realm; model: CatalogModel } | undefined {
  for (const realm of realms) {
    const model = findModel(realm, requested)
    if (model) return { realm, model }
  }
  return undefined
}

export function supportedEfforts(meta: CatalogModel): string[] {
  const efforts = meta.thinking_config?.enabled?.efforts
  if (!efforts) return []
  return Array.isArray(efforts) ? efforts.map(String) : Object.keys(efforts)
}

const EFFORT_RANK = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export function normalizeEffort(requested: unknown, meta: CatalogModel): string | undefined {
  const raw = norm(requested)
  if (!raw) return undefined
  if (['none', 'off', 'disabled', 'disable', 'false', '0', 'no'].includes(raw)) return 'none'
  const supported = supportedEfforts(meta)
  if (!supported.length) return raw
  const wanted = raw === 'minimal' ? 'low' : raw
  if (supported.includes(wanted)) return wanted
  const wantRank = EFFORT_RANK.indexOf(wanted)
  if (wantRank < 0) return undefined
  let best: string | undefined
  for (const item of supported) {
    const rank = EFFORT_RANK.indexOf(item)
    if (rank >= 0 && rank <= wantRank && (!best || rank > EFFORT_RANK.indexOf(best))) best = item
  }
  return best ?? supported[0]
}

export function contextLimit(meta: CatalogModel): number {
  if (typeof meta.max_input_tokens === 'number' && meta.max_input_tokens > 0) return meta.max_input_tokens
  const ctx = meta.context_config ?? {}
  const def = Object.values(ctx).find((v) => v?.is_default)
  return Number(def?.token_count) || 180000
}

export function modelList(realms: Realm[]): Array<{ id: string; realm: Realm; reasoning: boolean; context: number }> {
  const seen = new Set<string>()
  const out: Array<{ id: string; realm: Realm; reasoning: boolean; context: number }> = []
  for (const realm of realms) {
    for (const m of catalogFor(realm)) {
      const id = displayId(m)
      const lower = id.toLowerCase()
      if (seen.has(lower)) continue
      seen.add(lower)
      out.push({ id, realm, reasoning: Boolean(m.is_reasoning), context: contextLimit(m) })
    }
  }
  return out
}
