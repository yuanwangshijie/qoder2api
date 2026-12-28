import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gatewayHosts, openapiCandidates } from './qoder/realms.js'

test('openapiCandidates keeps the official domain first and has fallbacks', () => {
  const intl = openapiCandidates('intl')
  assert.equal(intl[0], 'https://api.qoder.sh')
  assert.ok(intl.includes('https://openapi.qoder.sh'))
  assert.ok(intl.includes('https://center.qoder.sh'))
  assert.equal(new Set(intl).size, intl.length)
  const cn = openapiCandidates('cn')
  assert.equal(cn[0], 'https://openapi.qoder.com.cn')
  assert.ok(cn.includes('https://gateway.qoder.com.cn'))
})

test('gatewayHosts lists inference hosts in failover order', () => {
  const hosts = gatewayHosts('intl')
  assert.deepEqual(hosts.slice(0, 4), ['https://api.qoder.sh', 'https://api3.qoder.sh', 'https://api2.qoder.sh', 'https://api1.qoder.sh'])
  assert.deepEqual(gatewayHosts('cn'), ['https://gateway.qoder.com.cn'])
})
