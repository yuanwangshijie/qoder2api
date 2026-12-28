import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeQuotaPayload } from './qoder/quota.js'

test('normalizeQuotaPayload combines personal quota and bounded shared quota', () => {
  const quota = normalizeQuotaPayload({
    userQuota: { total: 3000, used: 1000, remaining: 2000 },
    addOnQuota: { total: 500, used: 100, remaining: 400 },
    orgResourcePackage: { cap: 5000, used: 1500, remaining: 3500, available: true },
  })
  assert.deepEqual(quota, { remain: 5900, used: 2600, total: 8500, unlimited: false })
})

test('normalizeQuotaPayload treats unlimited shared pool as unlimited', () => {
  const quota = normalizeQuotaPayload({
    userQuota: { total: 3000, used: 3000, remaining: 0 },
    orgResourcePackage: { cap: -1, used: 3753, remaining: 28139, available: true },
  })
  assert.deepEqual(quota, { remain: 0, used: 6753, total: 3000, unlimited: true })
})

test('normalizeQuotaPayload excludes unavailable shared pools', () => {
  const quota = normalizeQuotaPayload({
    userQuota: { total: 100, used: 20, remaining: 80 },
    orgResourcePackage: { cap: 500, used: 10, remaining: 490, available: false },
  })
  assert.deepEqual(quota, { remain: 80, used: 20, total: 100, unlimited: false })
})

test('normalizeQuotaPayload rejects unrelated responses', () => {
  assert.equal(normalizeQuotaPayload({ message: 'ok' }), null)
})
