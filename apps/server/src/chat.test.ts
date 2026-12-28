import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildQoderBody, normalizeUsage, cleanChunk, friendlyUpstreamMessage } from './qoder/chat.js'
import { catalogFor, findModel } from './qoder/catalog.js'

const meta = catalogFor('cn').find((m) => m.key === 'auto')!

test('buildQoderBody writes a valid upstream request shell', () => {
  assert.equal(findModel('intl', 'DeepSeek-Flash')?.key, 'dfmodel')
  const { body } = buildQoderBody({
    model: 'Auto',
    messages: [
      { role: 'system', content: 'first' },
      { role: 'developer', content: 'second' },
      { role: 'user', content: 'hello' },
    ],
    max_tokens: 1234,
  }, { userType: 'personal_professional_trial' }, 'auto', meta, 'cn')
  assert.equal(body.session_type, 'app')
  assert.equal(body.stream, true)
  assert.equal(body.agent_id, 'agent_common')
  const messages = body.messages as Array<{ role: string; content: unknown }>
  assert.equal(messages[0].role, 'system')
  assert.equal(messages[0].content, 'first\n\nsecond')
  assert.equal(messages[1].role, 'user')
  assert.equal(messages[1].content, 'hello')
  const parameters = body.parameters as Record<string, unknown>
  assert.equal(parameters.max_tokens, 1234)
  const biz = body.business as Record<string, unknown>
  assert.equal(biz.product, 'app')
  assert.equal(biz.model_key, 'auto')
  const cc = body.chat_context as { text: { text: string }; extra: { originalContent: { text: string } } }
  assert.equal(cc.text.text, 'hello')
  assert.equal(cc.extra.originalContent.text, 'hello')
  assert.equal(typeof body.request_id, 'string')
  assert.equal(typeof body.session_id, 'string')
})

test('buildQoderBody normalizes flat Responses-style tools and drops unsupported ones', () => {
  const { body } = buildQoderBody({
    model: 'Auto',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [
      { type: 'function', name: 'get_weather', description: 'd', parameters: { type: 'object', properties: {} } },
      { type: 'web_search' },
      { type: 'function', function: { name: 'nested', parameters: {} } },
    ],
  }, { userType: 'u' }, 'auto', meta, 'cn')
  const tools = body.tools as Array<{ type: string; function: { name: string } }>
  assert.equal(tools.length, 2)
  assert.equal(tools[0].function.name, 'get_weather')
  assert.equal(tools[1].function.name, 'nested')
})

test('buildQoderBody serializes tool history for non-whitelisted models and keeps structured for DeepSeek', () => {
  const messages = [
    { role: 'user', content: 'weather?' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"SH"}' } }] },
    { role: 'tool', tool_call_id: 'call_1', name: 'get_weather', content: '{"temp":20}' },
  ]
  const autoMeta = findModel('cn', 'Auto')!
  const plain = buildQoderBody({ model: 'Auto', messages }, { userType: 'u' }, 'auto', autoMeta, 'cn').body
  const plainMsgs = plain.messages as Array<Record<string, unknown>>
  const plainAssistant = plainMsgs.find((m) => m.role === 'assistant')!
  const plainTool = plainMsgs.find((m) => m.role === 'user' && String(m.content).includes('工具结果'))!
  assert.match(String(plainAssistant.content), /\[assistant 请求调用工具\]/)
  assert.equal(plainTool.role, 'user')
  assert.match(String(plainTool.content), /\[工具结果 \(get_weather\]\n\{"temp":20\}/)

  const deepseekMeta = catalogFor('cn').find((m) => /DeepSeek/.test(String(m.display_name)))!
  const deepseekName = String(deepseekMeta.display_name || deepseekMeta.key)
  const structured = buildQoderBody({ model: deepseekName, messages }, { userType: 'u' }, deepseekMeta.key, deepseekMeta, 'cn').body
  const dsMsgs = structured.messages as Array<Record<string, unknown>>
  const dsAssistant = dsMsgs.find((m) => m.role === 'assistant')!
  const dsTool = dsMsgs.find((m) => m.role === 'tool')!
  assert.ok(Array.isArray(dsAssistant.tool_calls))
  assert.equal(dsTool.tool_call_id, 'call_1')
})

test('buildQoderBody maps reasoning effort to the model supported levels', () => {
  const m = findModel('cn', 'Qwen3.8-Max')!
  const { body } = buildQoderBody({ model: 'Qwen3.8-Max', messages: [{ role: 'user', content: 'hi' }], reasoning_effort: 'minimal' }, { userType: 'u' }, m.key, m, 'cn')
  const parameters = body.parameters as Record<string, unknown>
  assert.equal(parameters.reasoning_effort, 'low')
})

test('normalizeUsage fills standard cached tokens and cleanChunk drops empty noise', () => {
  const u = normalizeUsage({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, prompt_cache_hit_tokens: 7 } as never)
  assert.deepEqual(u.prompt_tokens_details, { cached_tokens: 7 })
  const chunk = cleanChunk({ choices: [{ index: 0, delta: { content: '', refusal: '', extra_fields: {}, tool_calls: [] } }] })
  const delta = chunk.choices![0].delta!
  assert.deepEqual(Object.keys(delta), ['content'])
})

test('provider_error summaries stay distinct from model and version errors', () => {
  const internal = friendlyUpstreamMessage(400, '{"code":"provider_error","message":"Error in upstream response"}')
  assert.match(internal, /上游服务内部异常/)
  assert.match(internal, /Error in upstream response/)
  assert.doesNotMatch(internal, /不支持该模型|430/)
  assert.match(friendlyUpstreamMessage(400, '{"code":"provider_error","message":"Cannot find model"}'), /上游模型解析失败/)
  const nestedRange = JSON.stringify({
    code: 'provider_error',
    message: 'Error in upstream response',
    details: `data: ${JSON.stringify({ error: { code: 'invalid_parameter_error', message: 'Range of max_tokens should be [1, 131072]' } })}`,
  })
  const range = friendlyUpstreamMessage(400, nestedRange)
  assert.match(range, /max_tokens/)
  assert.match(range, /131072/)
  const nestedTools = JSON.stringify({
    code: 'provider_error',
    message: 'Error in upstream response',
    details: JSON.stringify({ error: { code: 'invalid_request_error', message: 'Failed to deserialize: tools[7].type: unknown variant `namespace`' } }),
  })
  assert.match(friendlyUpstreamMessage(400, nestedTools), /工具类型/)
  const context = friendlyUpstreamMessage(400, JSON.stringify({
    error: {
      code: 'invalid_request_error',
      message: "This model's maximum context length is 1048576 tokens. However, you requested 1477223 tokens (1348823 in the messages, 128400 in the completion). Please reduce the length of the messages or completion.",
    },
  }))
  assert.match(context, /上下文超出模型上限/)
  assert.match(context, /147\.7 万/)
  assert.match(context, /104\.9 万/)
  assert.doesNotMatch(context, /不支持该模型/)
})

