import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDecipheriv, createHash } from 'node:crypto'
import { CosySession, jsonSortedCompact, qoderDecode, qoderEncode } from './qoder/sign.js'

test('qoderEncode matches the reference implementation vectors', () => {
  assert.equal(qoderEncode('hello world'), 'YuHp$Hq&J(WPHFru')
  assert.equal(qoderEncode('{"a":1,"b":"hi"}'), 'PHz*ep$$GoK*BMn*mYKiBMn%')
  assert.equal(qoderDecode('YuHp$Hq&J(WPHFru').toString('utf8'), 'hello world')
  assert.equal(qoderDecode(qoderEncode('任意 unicode ✓')).toString('utf8'), '任意 unicode ✓')
})

test('jsonSortedCompact sorts keys and keeps empty strings', () => {
  assert.equal(jsonSortedCompact({ b: '2', a: '1', Z: '' }), '{"Z":"","a":"1","b":"2"}')
})

test('CosySession derives stable identity and builds a verifiable signature', () => {
  const session = new CosySession({
    uid: 'u-123',
    nickname: 'nick',
    accessToken: 'tok-abc',
    refreshToken: 'drt-xyz',
    userType: 'personal_professional_trial',
    orgId: 'org1',
    orgName: 'Org',
  }, { tempKey: '0011223344556677' })
  assert.equal(session.machineId, '98b53497-f10c-4475-a88a-9054ddd676f0')
  assert.equal(session.machineToken, 'PPYDUrtP_l6EVckIdx7U_Rjuv8I8mn4sV5PWCSsJH0r')
  assert.equal(session.machineType, 'e356ad30e72c47faa4')
  assert.equal(session.hostname, 'DESKTOP-A35307F')
  assert.equal(Buffer.from(session.cosyKey, 'base64').length, 128)
  const key = Buffer.from('0011223344556677', 'utf8')
  const decipher = createDecipheriv('aes-128-cbc', key, key)
  const identity = Buffer.concat([decipher.update(Buffer.from(session.info, 'base64')), decipher.final()]).toString('utf8')
  assert.equal(
    identity,
    '{"aid":"u-123","name":"nick","organization_id":"org1","organization_name":"Org","refresh_token":"drt-xyz","security_oauth_token":"tok-abc","uid":"u-123","user_type":"personal_professional_trial","yx_uid":""}',
  )
  const bearer = session.bearer('BODY', 'https://api.qoder.sh/algo/api/v2/service/pro/sse/agent_chat_generation?Encode=1', '00112233-4455-6677-8899-aabbccddeeff', 1700000000000)
  assert.equal(bearer.date, '1700000000')
  const decoded = Buffer.from(bearer.payloadB64, 'base64').toString('utf8')
  assert.ok(decoded.includes(`"info":"${session.info}"`))
  assert.ok(decoded.includes('"requestId":"00112233-4455-6677-8899-aabbccddeeff"'))
  const expectedSig = createHash('md5')
    .update([bearer.payloadB64, session.cosyKey, '1700000000', 'BODY', '/api/v2/service/pro/sse/agent_chat_generation'].join('\n'))
    .digest('hex')
  assert.equal(bearer.authorization, `Bearer COSY.${bearer.payloadB64}.${expectedSig}`)
})

test('CosySession headers carry the expected identity fields', () => {
  const session = new CosySession({ uid: 'u-1', accessToken: 'tok' }, { tempKey: '0123456789abcdef' })
  const h = session.headers('BODY', 'https://api.qoder.sh/algo/x?y=1', 'qmodel')
  assert.equal(h['cosy-business-product'], 'app')
  assert.equal(h['cosy-clienttype'], '10')
  assert.equal(h['cosy-machineid'], session.machineId)
  assert.equal(h['x-model-key'], 'qmodel')
  assert.equal(h.accept, 'text/event-stream')
  assert.ok(h.authorization.startsWith('Bearer COSY.'))
})
