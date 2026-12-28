import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DataStore } from './qoder/store.js'

const defaults = { adminUser: 'admin', adminPasswordHash: 'scrypt$00$00', sessionSecret: 'test-secret' }

test('DataStore refuses to start on corrupt data instead of overwriting it', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'q2a-store-'))
  try {
    writeFileSync(path.join(dir, 'accounts.json'), '{broken')
    assert.throws(() => new DataStore(dir, defaults), /数据文件损坏/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('DataStore reads only the requested tail of usage and rotates large files', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'q2a-usage-'))
  const previous = process.env.USAGE_MAX_BYTES
  try {
    const store = new DataStore(dir, defaults)
    for (let i = 0; i < 3; i += 1) {
      store.appendUsage({ ts: i + 1, keyId: 'k', keyName: 'key', accountId: 'a', realm: 'intl', model: 'm', promptTokens: 0, completionTokens: 0, totalTokens: 0, stream: false, ms: 1, ok: true })
    }
    assert.deepEqual(store.readUsage(2).map((r) => r.ts), [3, 2])

    process.env.USAGE_MAX_BYTES = '120'
    for (let i = 0; i < 5; i += 1) {
      store.appendUsage({ ts: i + 10, keyId: 'k', keyName: 'key', accountId: 'a', realm: 'intl', model: 'm', promptTokens: 0, completionTokens: 0, totalTokens: 0, stream: false, ms: 1, ok: true })
    }
    assert.ok(existsSync(path.join(dir, 'usage.jsonl.1')))
  } finally {
    if (previous === undefined) delete process.env.USAGE_MAX_BYTES
    else process.env.USAGE_MAX_BYTES = previous
    rmSync(dir, { recursive: true, force: true })
  }
})
