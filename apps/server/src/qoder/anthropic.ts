import { randomUUID } from 'node:crypto'
import type { ChatMessage, ChatPayload, StreamChunk } from './chat.js'

export interface AnthropicPayload {
  model?: string
  max_tokens?: number
  system?: unknown
  messages?: Array<{ role?: string; content?: unknown }>
  tools?: unknown
  tool_choice?: unknown
  thinking?: { type?: string; budget_tokens?: number; effort?: string; level?: string }
  output_config?: { effort?: string }
  stream?: boolean
  temperature?: number
  top_p?: number
  stop_sequences?: string[]
  metadata?: Record<string, unknown>
  [key: string]: unknown
}

function newId(prefix: string): string {
  return `${prefix}${randomUUID().replace(/-/g, '').slice(0, 24)}`
}

function blocksOf(content: unknown): Array<Record<string, unknown>> {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  if (Array.isArray(content)) return content.filter((b): b is Record<string, unknown> => Boolean(b) && typeof b === 'object').map((b) => (b as Record<string, unknown>))
  if (content && typeof content === 'object') return [content as Record<string, unknown>]
  return []
}

function textOfBlocks(content: unknown): string {
  if (typeof content === 'string') return content
  return blocksOf(content)
    .map((b) => (typeof b === 'string' ? b : (b.type === undefined || b.type === 'text' || b.type === 'input_text' || b.type === 'output_text') && typeof b.text === 'string' ? b.text : ''))
    .filter(Boolean)
    .join('\n')
}

function imageUri(block: Record<string, unknown>): string {
  const source = block.source
  if (!source || typeof source !== 'object') return ''
  const src = source as Record<string, unknown>
  if (src.type === 'base64' && typeof src.data === 'string') return `data:${String(src.media_type || 'image/png')};base64,${src.data}`
  if (src.type === 'url' && typeof src.url === 'string') return src.url
  return ''
}

function toolResultText(block: Record<string, unknown>): string {
  const content = block.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content)
  return content
    .map((b) => {
      if (typeof b === 'string') return b
      if (b && typeof b === 'object') {
        const part = b as Record<string, unknown>
        if (part.type === undefined || part.type === 'text') return String(part.text ?? '')
        return `[${String(part.type || 'block')} omitted]`
      }
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

function toolChoiceToChat(choice: unknown): unknown {
  if (typeof choice === 'string') return choice === 'any' ? 'required' : choice === 'none' ? 'none' : 'auto'
  if (choice && typeof choice === 'object') {
    const tc = choice as Record<string, unknown>
    if (tc.type === 'any') return 'required'
    if (tc.type === 'none') return 'none'
    if (tc.type === 'tool' && tc.name) return { type: 'function', function: { name: String(tc.name) } }
  }
  return 'auto'
}

export function anthropicToChat(payload: AnthropicPayload): ChatPayload {
  const systemParts: string[] = []
  const sys = textOfBlocks(payload.system)
  if (sys.trim()) systemParts.push(sys)
  const messages: ChatMessage[] = []
  for (const roleRaw of payload.messages || []) {
    if (!roleRaw || typeof roleRaw !== 'object') continue
    const role = String(roleRaw.role || 'user')
    const blocks = blocksOf(roleRaw.content)
    if (role === 'system') {
      const text = textOfBlocks(blocks)
      if (text.trim()) systemParts.push(text)
      continue
    }
    const texts: string[] = []
    const images: string[] = []
    const toolResults: Array<{ id: string; text: string }> = []
    const toolCalls: Array<{ id: string; type: string; function: { name: string; arguments: string } }> = []
    for (const block of blocks) {
      const type = String(block.type || 'text')
      if (type === 'text') {
        if (typeof block.text === 'string') texts.push(block.text)
      } else if (type === 'image') {
        const uri = imageUri(block)
        if (uri) images.push(uri)
      } else if (type === 'tool_use') {
        let input = block.input
        if (typeof input === 'string') {
          try { input = JSON.parse(input) } catch {}
        }
        toolCalls.push({ id: String(block.id || ''), type: 'function', function: { name: String(block.name || ''), arguments: JSON.stringify(input ?? {}) } })
      } else if (type === 'tool_result') {
        toolResults.push({ id: String(block.tool_use_id || ''), text: toolResultText(block) })
      }
      // thinking 块按兼容策略不进入上游请求。
    }
    for (const result of toolResults) messages.push({ role: 'tool', tool_call_id: result.id, content: result.text })
    const text = texts.join('')
    if (toolCalls.length) {
      messages.push({ role: 'assistant', content: text, tool_calls: toolCalls })
    } else if (role === 'assistant') {
      if (text) messages.push({ role: 'assistant', content: text })
    } else if (images.length) {
      const parts: Array<Record<string, unknown>> = []
      if (text) parts.push({ type: 'text', text })
      for (const url of images) parts.push({ type: 'image_url', image_url: { url } })
      messages.push({ role: 'user', content: parts })
    } else if (text) {
      messages.push({ role: 'user', content: text })
    }
  }
  const chat: ChatPayload = { model: String(payload.model || ''), messages, stream: Boolean(payload.stream) }
  if (systemParts.length) chat.messages = [{ role: 'system', content: systemParts.join('\n\n') }, ...messages]
  if (typeof payload.max_tokens === 'number') chat.max_tokens = payload.max_tokens
  if (payload.temperature != null) chat.temperature = payload.temperature
  if (payload.top_p != null) chat.top_p = payload.top_p
  if (Array.isArray(payload.stop_sequences)) chat.stop = payload.stop_sequences
  const tools: Array<Record<string, unknown>> = []
  for (const raw of Array.isArray(payload.tools) ? payload.tools : []) {
    if (!raw || typeof raw !== 'object') continue
    const t = raw as Record<string, unknown>
    if (t.function && typeof t.function === 'object') {
      tools.push({ type: 'function', function: t.function })
      continue
    }
    const name = String(t.name || '')
    if (!name) continue
    tools.push({
      type: 'function',
      function: {
        name,
        description: String(t.description || ''),
        parameters: t.input_schema && typeof t.input_schema === 'object' ? t.input_schema : { type: 'object', properties: {} },
      },
    })
  }
  if (tools.length) chat.tools = tools
  if (payload.tool_choice != null) chat.tool_choice = toolChoiceToChat(payload.tool_choice)
  const effort = thinkingEffort(payload)
  if (effort) chat.reasoning_effort = effort
  return chat
}

function thinkingEffort(payload: AnthropicPayload): string | undefined {
  const th = payload.thinking && typeof payload.thinking === 'object' ? payload.thinking : {}
  const kind = String(th.type || '').toLowerCase()
  if (kind === 'disabled') return 'none'
  for (const value of [th.effort, th.level, payload.output_config?.effort]) {
    if (typeof value === 'string' && value.trim()) return value.trim().toLowerCase()
  }
  if (typeof th.budget_tokens === 'number' && th.budget_tokens > 0) {
    if (th.budget_tokens <= 2048) return 'low'
    if (th.budget_tokens <= 8192) return 'medium'
    return 'high'
  }
  if (kind === 'enabled' || kind === 'adaptive') return 'high'
  return undefined
}

export function anthropicUsage(usage: Record<string, unknown> | undefined): Record<string, unknown> {
  const u = usage && typeof usage === 'object' ? usage : {}
  const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? Math.max(0, x) : 0 }
  const det = (u.completion_tokens_details as Record<string, unknown> | undefined) || {}
  const pdet = (u.prompt_tokens_details as Record<string, unknown> | undefined) || {}
  const prompt = n(u.prompt_tokens)
  const cached = Math.min(prompt, n(u.cached_tokens ?? u.prompt_cache_hit_tokens ?? det.cached_tokens ?? pdet.cached_tokens))
  const thinking = n(det.reasoning_tokens)
  return {
    input_tokens: prompt - cached,
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: 0,
    output_tokens: n(u.completion_tokens),
    output_tokens_details: { thinking_tokens: thinking, reasoning_tokens: thinking },
  }
}

function stopReason(finish: unknown): string {
  if (finish === 'length') return 'max_tokens'
  if (finish === 'tool_calls' || finish === 'function_call') return 'tool_use'
  return 'end_turn'
}

export function chatToAnthropicMessage(chat: Record<string, unknown>, modelName?: string): Record<string, unknown> {
  const choice = ((chat.choices as Array<Record<string, unknown>> | undefined)?.[0]) || {}
  const msg = (choice.message as Record<string, unknown> | undefined) || {}
  const content: Array<Record<string, unknown>> = []
  if (process.env.QD_ANTHROPIC_THINKING === 'empty' && typeof msg.reasoning_content === 'string' && msg.reasoning_content) {
    content.push({ type: 'thinking', thinking: msg.reasoning_content, signature: '' })
  }
  if (typeof msg.content === 'string' && msg.content) content.push({ type: 'text', text: msg.content })
  for (const raw of Array.isArray(msg.tool_calls) ? msg.tool_calls : []) {
    const tc = raw as Record<string, unknown>
    const fn = (tc.function as Record<string, unknown> | undefined) || {}
    const name = String(fn.name || '')
    if (!name) continue
    let input: unknown = {}
    if (typeof fn.arguments === 'string' && fn.arguments.trim()) {
      try { input = JSON.parse(fn.arguments) } catch { input = {} }
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) input = { value: input }
    content.push({ type: 'tool_use', id: String(tc.id || newId('toolu_')), name, input })
  }
  return {
    id: newId('msg_'),
    type: 'message',
    role: 'assistant',
    model: String(modelName || chat.model || ''),
    content,
    stop_reason: stopReason(choice.finish_reason),
    stop_sequence: null,
    usage: anthropicUsage(chat.usage as Record<string, unknown> | undefined),
  }
}

export interface AnthropicStreamState {
  msgId: string
  model: string
  nextIndex: number
  textIndex?: number
  thinkingIndex?: number
  usage?: Record<string, unknown>
  finishReason: string
  tools: Map<number, { id: string; name: string; args: string }>
  visibleStarted: boolean
}

function sse(type: string, data: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
}

export function createAnthropicStreamState(modelName: string): AnthropicStreamState {
  return { msgId: newId('msg_'), model: modelName, nextIndex: 0, finishReason: 'stop', tools: new Map(), visibleStarted: false }
}

export function anthropicStreamStart(state: AnthropicStreamState): string {
  return sse('message_start', {
    message: {
      id: state.msgId, type: 'message', role: 'assistant', model: state.model, content: [],
      stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 },
    },
  })
}

export interface AnthropicStreamSource {
  first: { inner: StreamChunk }
  iterator: AsyncGenerator<{ inner: StreamChunk }>
  holder: { usage?: Record<string, unknown>; finished?: boolean }
}

export async function* streamAnthropicEvents(state: AnthropicStreamState, source: AnthropicStreamSource): AsyncGenerator<string> {
  yield anthropicStreamStart(state)
  const wantThinking = process.env.QD_ANTHROPIC_THINKING === 'empty'
  const closeThinking = (): string[] => {
    if (state.thinkingIndex == null) return []
    const index = state.thinkingIndex
    state.thinkingIndex = undefined
    return [
      sse('content_block_delta', { index, delta: { type: 'signature_delta', signature: '' } }),
      sse('content_block_stop', { index }),
    ]
  }
  const processChunk = (chunk: StreamChunk): string[] => {
    const out: string[] = []
    if (chunk.usage) state.usage = chunk.usage as Record<string, unknown>
    for (const choice of chunk.choices || []) {
      const delta = (choice.delta || {}) as Record<string, unknown>
      if (wantThinking && typeof delta.reasoning_content === 'string' && delta.reasoning_content && !state.visibleStarted) {
        if (state.thinkingIndex == null) {
          state.thinkingIndex = state.nextIndex
          state.nextIndex += 1
          out.push(sse('content_block_start', { index: state.thinkingIndex, content_block: { type: 'thinking', thinking: '', signature: '' } }))
        }
        out.push(sse('content_block_delta', { index: state.thinkingIndex, delta: { type: 'thinking_delta', thinking: delta.reasoning_content } }))
      }
      if (typeof delta.content === 'string' && delta.content) {
        if (state.thinkingIndex != null) out.push(...closeThinking())
        state.visibleStarted = true
        if (state.textIndex == null) {
          state.textIndex = state.nextIndex
          state.nextIndex += 1
          out.push(sse('content_block_start', { index: state.textIndex, content_block: { type: 'text', text: '' } }))
        }
        out.push(sse('content_block_delta', { index: state.textIndex, delta: { type: 'text_delta', text: delta.content } }))
      }
      for (const raw of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
        const tc = raw as Record<string, unknown>
        const idx = typeof tc.index === 'number' ? tc.index : state.tools.size
        const fn = (tc.function as Record<string, unknown> | undefined) || {}
        const slot = state.tools.get(idx) || { id: '', name: '', args: '' }
        if (!slot.id && tc.id) slot.id = String(tc.id)
        if (!slot.name && fn.name) slot.name = String(fn.name)
        if (fn.arguments) slot.args += String(fn.arguments)
        state.tools.set(idx, slot)
      }
      if (choice.finish_reason) state.finishReason = choice.finish_reason === 'function_call' ? 'tool_calls' : choice.finish_reason
    }
    return out
  }
  for (const frame of processChunk(source.first.inner)) yield frame
  for await (const item of source.iterator) for (const frame of processChunk(item.inner)) yield frame
  for (const frame of closeThinking()) yield frame
  if (state.textIndex != null) {
    yield sse('content_block_stop', { index: state.textIndex })
    state.textIndex = undefined
  }
  let droppedTools = 0
  for (const [, slot] of [...state.tools.entries()].sort((a, b) => a[0] - b[0])) {
    if (!slot.name) { droppedTools += 1; continue }
    const index = state.nextIndex
    state.nextIndex += 1
    const id = slot.id || newId('toolu_')
    yield sse('content_block_start', { index, content_block: { type: 'tool_use', id, name: slot.name, input: {} } })
    yield sse('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: slot.args || '{}' } })
    yield sse('content_block_stop', { index })
  }
  if (droppedTools && state.finishReason === 'tool_calls' && !state.visibleStarted && !state.thinkingIndex) state.finishReason = 'stop'
  const usage = anthropicUsage(state.usage)
  yield sse('message_delta', {
    delta: { stop_reason: stopReason(state.finishReason), stop_sequence: null },
    usage: {
      input_tokens: usage.input_tokens,
      cache_read_input_tokens: usage.cache_read_input_tokens,
      cache_creation_input_tokens: usage.cache_creation_input_tokens,
      output_tokens: usage.output_tokens,
      output_tokens_details: usage.output_tokens_details,
    },
  })
  yield sse('message_stop', {})
}

export function anthropicErrorFrame(message: string, kind = 'api_error'): string {
  return sse('error', { error: { type: kind, message } })
}
