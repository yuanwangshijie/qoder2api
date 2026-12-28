import { test } from 'node:test'
import assert from 'node:assert/strict'
import { responsesToChat, chatToResponse } from './qoder/responses.js'
import { anthropicToChat, chatToAnthropicMessage } from './qoder/anthropic.js'
import { computeTokensPerSecond } from './qoder/gateway.js'

test('Responses request conversion keeps instructions, tool history and custom tools', () => {
  const { chat, customNames, nsMap } = responsesToChat({
    model: 'Qwen3.8-Max',
    instructions: 'sys',
    input: [
      { role: 'user', content: [{ type: 'input_text', text: 'hi' }] },
      { type: 'function_call', call_id: 'c1', name: 'get_weather', arguments: '{"city":"SH"}' },
      { type: 'function_call_output', call_id: 'c1', output: '20C' },
    ],
    tools: [
      { type: 'function', name: 'get_weather', parameters: { type: 'object' } },
      { type: 'custom', name: 'exec', description: 'run' },
      { type: 'namespace', name: 'ns', tools: [{ type: 'function', name: 'inner', parameters: {} }] },
    ],
    reasoning: { effort: 'high' },
    max_output_tokens: 128,
  })
  assert.equal(chat.model, 'Qwen3.8-Max')
  assert.equal(chat.max_tokens, 128)
  assert.equal(chat.reasoning_effort, 'high')
  assert.equal(chat.messages[0].role, 'system')
  assert.equal(chat.messages[1].role, 'user')
  assert.equal(chat.messages[2].role, 'assistant')
  assert.equal(chat.messages[2].tool_calls?.[0].id, 'c1')
  assert.equal(chat.messages[3].role, 'tool')
  assert.equal(chat.messages[3].tool_call_id, 'c1')
  assert.equal(chat.tools?.length, 3)
  assert.ok(customNames.has('exec'))
  assert.equal(nsMap.inner, 'ns')
})

test('Responses non-stream output maps custom and function calls and usage', () => {
  const chat = {
    choices: [{
      message: {
        content: '',
        tool_calls: [
          { id: 'call_1', type: 'function', function: { name: 'exec', arguments: '{"input":"ls"}' } },
          { id: 'call_2', type: 'function', function: { name: 'get_weather', arguments: '{"city":"SH"}' } },
        ],
      },
      finish_reason: 'tool_calls',
    }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, completion_tokens_details: { reasoning_tokens: 2 }, prompt_tokens_details: { cached_tokens: 3 } },
  }
  const resp = chatToResponse(chat, 'Qwen', new Set(['exec']), { exec: 'ns' })
  const output = resp.output as Array<Record<string, unknown>>
  assert.deepEqual(output.map((o) => o.type), ['custom_tool_call', 'function_call'])
  assert.equal(output[0].input, 'ls')
  assert.equal(output[0].namespace, 'ns')
  assert.equal(output[1].call_id, 'call_2')
  const usage = resp.usage as Record<string, unknown>
  assert.equal(usage.input_tokens, 10)
  assert.deepEqual(usage.input_tokens_details, { cached_tokens: 3 })
  assert.equal(usage.output_tokens, 5)
  assert.deepEqual(usage.output_tokens_details, { reasoning_tokens: 2 })
})

test('Anthropic request conversion maps system, images, tools, tool results and thinking', () => {
  const chat = anthropicToChat({
    model: 'Qwen3.8-Max',
    max_tokens: 100,
    system: 'sys',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } }] },
      { role: 'assistant', content: [{ type: 'text', text: 'calling' }, { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: 'SH' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: '20C' }] }] },
    ],
    tools: [{ name: 'get_weather', description: 'd', input_schema: { type: 'object' } }],
    thinking: { type: 'enabled', budget_tokens: 1024 },
    tool_choice: { type: 'tool', name: 'get_weather' },
  })
  assert.equal(chat.messages[0].role, 'system')
  assert.ok(Array.isArray(chat.messages[1].content))
  assert.equal(chat.messages[2].role, 'assistant')
  assert.equal(chat.messages[2].tool_calls?.[0].id, 'toolu_1')
  assert.equal(chat.messages[3].role, 'tool')
  assert.equal(chat.messages[3].tool_call_id, 'toolu_1')
  const tools = chat.tools as Array<{ function: { name: string; parameters: unknown } }>
  assert.equal(tools[0].function.name, 'get_weather')
  assert.deepEqual(chat.tool_choice, { type: 'function', function: { name: 'get_weather' } })
  assert.equal(chat.reasoning_effort, 'low')
})

test('Anthropic non-stream output maps text, tool use and usage', () => {
  const chat = {
    choices: [{
      message: {
        content: 'hi',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"SH"}' } }],
      },
      finish_reason: 'tool_calls',
    }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, completion_tokens_details: { reasoning_tokens: 2 }, prompt_tokens_details: { cached_tokens: 3 } },
  }
  const msg = chatToAnthropicMessage(chat, 'Qwen')
  const content = msg.content as Array<Record<string, unknown>>
  assert.deepEqual(content.map((c) => c.type), ['text', 'tool_use'])
  assert.deepEqual(content[1].input, { city: 'SH' })
  assert.equal(msg.stop_reason, 'tool_use')
  const usage = msg.usage as Record<string, unknown>
  assert.equal(usage.input_tokens, 7)
  assert.equal(usage.cache_read_input_tokens, 3)
  assert.equal(usage.output_tokens, 5)
  assert.deepEqual(usage.output_tokens_details, { thinking_tokens: 2, reasoning_tokens: 2 })
  assert.equal(computeTokensPerSecond(50, 2000), 25)
  assert.equal(computeTokensPerSecond(0, 2000), 0)
})
