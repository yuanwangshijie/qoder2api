import { randomUUID } from 'node:crypto'
import type { ChatMessage, ChatPayload, StreamChunk } from './chat.js'

export interface ResponsesPayload {
  model?: string
  input?: unknown
  instructions?: string
  tools?: unknown
  tool_choice?: unknown
  max_output_tokens?: number
  temperature?: number
  top_p?: number
  reasoning?: { effort?: string }
  stream?: boolean
  [key: string]: unknown
}

const CUSTOM_TOOL_HINT = 'The input argument must contain the complete raw payload for this tool, verbatim.'

function newId(prefix: string): string {
  return `${prefix}${randomUUID().replace(/-/g, '').slice(0, 24)}`
}

function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content)
  return content
    .map((part) => {
      if (typeof part === 'string') return part
      if (part && typeof part === 'object' && ['text', 'input_text', 'output_text'].includes(String((part as Record<string, unknown>).type))) {
        return String((part as Record<string, unknown>).text ?? '')
      }
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

function contentForChat(content: unknown): unknown {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content)
  const texts: string[] = []
  const parts: Array<Record<string, unknown>> = []
  for (const raw of content) {
    if (typeof raw === 'string') {
      texts.push(raw)
      parts.push({ type: 'text', text: raw })
      continue
    }
    if (!raw || typeof raw !== 'object') continue
    const part = raw as Record<string, unknown>
    const type = String(part.type || '')
    if (['text', 'input_text', 'output_text'].includes(type)) {
      const text = String(part.text ?? '')
      texts.push(text)
      parts.push({ type: 'text', text })
    } else if (type === 'input_image' || type === 'image_url' || type === 'image' || 'image_url' in part) {
      const rawUrl = part.image_url ?? part.url
      let url = ''
      if (typeof rawUrl === 'string') url = rawUrl
      else if (rawUrl && typeof rawUrl === 'object') url = String((rawUrl as { url?: unknown }).url || '')
      if (!url && typeof part.data === 'string') url = `data:${String(part.mimeType || part.mime_type || 'image/png')};base64,${part.data}`
      if (url) parts.push({ type: 'image_url', image_url: { url } })
    }
  }
  return parts.some((p) => p.type === 'image_url') ? parts : texts.filter(Boolean).join('\n')
}

export interface ConvertedResponses {
  chat: ChatPayload
  customNames: Set<string>
  nsMap: Record<string, string>
}

export function responsesToChat(payload: ResponsesPayload): ConvertedResponses {
  const messages: ChatMessage[] = []
  if (typeof payload.instructions === 'string' && payload.instructions.trim()) {
    messages.push({ role: 'system', content: payload.instructions })
  }
  let pendingReasoning = ''
  const pushAssistant = (item: Partial<ChatMessage>) => {
    const last = messages[messages.length - 1]
    if (last && last.role === 'assistant') {
      if (item.tool_calls) last.tool_calls = [...(last.tool_calls || []), ...item.tool_calls]
      if (item.content) last.content = last.content ? `${String(last.content)}\n${item.content}` : item.content
      if (pendingReasoning && !last.reasoning_content) {
        last.reasoning_content = pendingReasoning
        pendingReasoning = ''
      }
      return
    }
    const next: ChatMessage = { role: 'assistant', content: item.content ?? '', ...(item.tool_calls ? { tool_calls: item.tool_calls } : {}) }
    if (pendingReasoning) {
      next.reasoning_content = pendingReasoning
      pendingReasoning = ''
    }
    messages.push(next)
  }
  const pushOutput = (callId: string, name: string, args: string, input?: string) => {
    const call = {
      id: callId,
      type: 'function',
      function: { name, arguments: input != null ? JSON.stringify({ input }) : args },
    }
    pushAssistant({ tool_calls: [call] })
  }
  const inp = payload.input
  if (typeof inp === 'string') {
    messages.push({ role: 'user', content: inp })
  } else if (Array.isArray(inp)) {
    for (const raw of inp) {
      if (typeof raw === 'string') {
        messages.push({ role: 'user', content: raw })
        continue
      }
      if (!raw || typeof raw !== 'object') continue
      const item = raw as Record<string, unknown>
      const type = String(item.type || '')
      if (type === 'additional_tools' || type === 'mcp_tools') continue
      if (!type || type === 'message') {
        const role = String(item.role || 'user')
        const content = contentForChat(item.content)
        if (!content) continue
        if (role === 'assistant') {
          pushAssistant({ content })
        } else {
          messages.push({ role: role === 'developer' ? 'system' : (role as ChatMessage['role']), content })
        }
      } else if (type === 'reasoning') {
        const summary = item.summary
        let reasoning = ''
        if (Array.isArray(summary)) reasoning = summary.map((p) => (p && typeof p === 'object' ? String((p as Record<string, unknown>).text ?? '') : '')).filter(Boolean).join('\n')
        else if (typeof summary === 'string') reasoning = summary
        if (!reasoning) reasoning = textOfContent(item.content)
        if (reasoning) {
          const last = messages[messages.length - 1]
          if (last?.role === 'assistant') last.reasoning_content = reasoning
          else pendingReasoning = reasoning
        }
      } else if (type === 'function_call') {
        pushOutput(String(item.call_id || item.id || ''), String(item.name || ''), String(item.arguments ?? '{}'))
      } else if (type === 'custom_tool_call') {
        pushOutput(String(item.call_id || item.id || ''), String(item.name || ''), '{}', String(item.input ?? ''))
      } else if (type === 'function_call_output' || type === 'custom_tool_call_output') {
        const output = item.output
        const content = typeof output === 'string' ? output : Array.isArray(output) ? contentForChat(output) : JSON.stringify(output ?? '')
        messages.push({ role: 'tool', tool_call_id: String(item.call_id || ''), content: typeof content === 'string' ? content : JSON.stringify(content) })
      }
    }
  }

  const customNames = new Set<string>()
  const nsMap: Record<string, string> = {}
  const tools: Array<Record<string, unknown>> = []
  const addTool = (raw: unknown, namespace?: string) => {
    if (!raw || typeof raw !== 'object') return
    const tool = raw as Record<string, unknown>
    const type = String(tool.type || 'function')
    if (type === 'namespace') {
      const ns = String(tool.name || '')
      for (const inner of Array.isArray(tool.tools) ? tool.tools : []) addTool(inner, ns)
      return
    }
    if (type === 'custom') {
      const name = String(tool.name || '')
      if (!name) return
      customNames.add(name)
      const fmt = tool.format && typeof tool.format === 'object' ? tool.format as Record<string, unknown> : {}
      const extra = typeof fmt.definition === 'string' ? `\n\nGrammar:\n${fmt.definition}` : typeof fmt.syntax === 'string' ? `\n\nGrammar syntax: ${fmt.syntax}` : ''
      tools.push({ type: 'function', function: { name, description: `${String(tool.description || '')}\n\n${CUSTOM_TOOL_HINT}${extra}`.trim(), parameters: { type: 'object', properties: { input: { type: 'string', description: 'Complete raw payload for this tool, verbatim.' } }, required: ['input'] } } })
      if (namespace) nsMap[name] = namespace
      return
    }
    if (type !== 'function') return
    if (tool.function && typeof tool.function === 'object') {
      tools.push({ type: 'function', function: tool.function })
      return
    }
    const name = String(tool.name || '')
    if (!name) return
    tools.push({ type: 'function', function: { name, description: String(tool.description || ''), parameters: tool.parameters ?? { type: 'object', properties: {} }, ...(tool.strict != null ? { strict: tool.strict } : {}) } })
    if (namespace) nsMap[name] = namespace
  }
  if (Array.isArray(payload.tools)) for (const tool of payload.tools) addTool(tool)
  // Some newer clients attach extra tool declarations inside input.
  if (Array.isArray(inp)) {
    for (const item of inp) {
      if (item && typeof item === 'object') {
        const extra = (item as Record<string, unknown>)
        if (extra.type === 'additional_tools' || extra.type === 'mcp_tools') {
          for (const key of ['tools', 'value']) {
            const value = extra[key]
            if (Array.isArray(value)) {
              for (const tool of value) addTool(tool)
              break
            }
          }
        }
      }
    }
  }

  const chat: ChatPayload = { model: String(payload.model || ''), messages, stream: Boolean(payload.stream) }
  if (payload.max_output_tokens != null) chat.max_tokens = payload.max_output_tokens
  if (payload.temperature != null) chat.temperature = payload.temperature
  if (payload.top_p != null) chat.top_p = payload.top_p
  const effort = payload.reasoning?.effort || (typeof payload.reasoning_effort === 'string' ? payload.reasoning_effort : undefined)
  if (effort) chat.reasoning_effort = effort
  if (tools.length) chat.tools = tools
  if (payload.tool_choice != null) chat.tool_choice = payload.tool_choice
  return { chat, customNames, nsMap }
}

function unwrapCustomInput(raw: unknown): string {
  if (typeof raw !== 'string') return JSON.stringify(raw ?? '')
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && 'input' in parsed) {
      const value = (parsed as { input?: unknown }).input
      return typeof value === 'string' ? value : JSON.stringify(value ?? '')
    }
    if (typeof parsed === 'string') return parsed
  } catch {}
  return raw
}

export function responsesUsage(usage: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!usage || typeof usage !== 'object') return undefined
  const n = (v: unknown) => Number(v) || 0
  const det = (usage.completion_tokens_details as Record<string, unknown> | undefined) || {}
  const pdet = (usage.prompt_tokens_details as Record<string, unknown> | undefined) || {}
  return {
    input_tokens: n(usage.prompt_tokens),
    input_tokens_details: { cached_tokens: n(usage.cached_tokens ?? usage.prompt_cache_hit_tokens ?? det.cached_tokens ?? pdet.cached_tokens) },
    output_tokens: n(usage.completion_tokens),
    output_tokens_details: { reasoning_tokens: n(det.reasoning_tokens) },
    total_tokens: n(usage.total_tokens),
  }
}

export function chatToResponse(chat: Record<string, unknown>, modelName: string, customNames: Set<string>, nsMap: Record<string, string>): Record<string, unknown> {
  const choice = ((chat.choices as Array<Record<string, unknown>> | undefined)?.[0]) || {}
  const msg = (choice.message as Record<string, unknown> | undefined) || {}
  const text = typeof msg.content === 'string' ? msg.content : ''
  const reasoning = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : ''
  const finish = String(choice.finish_reason || 'stop')
  const incomplete = finish === 'length' ? 'max_output_tokens' : finish === 'content_filter' ? 'content_filter' : ''
  const status = incomplete ? 'incomplete' : 'completed'
  const output: Array<Record<string, unknown>> = []
  if (reasoning) output.push({ id: newId('rs_'), type: 'reasoning', status: 'completed', summary: [{ type: 'summary_text', text: reasoning }] })
  for (const raw of Array.isArray(msg.tool_calls) ? msg.tool_calls : []) {
    const tc = raw as Record<string, unknown>
    const fn = (tc.function as Record<string, unknown> | undefined) || {}
    const name = String(fn.name || '')
    const callId = String(tc.id || newId('call_'))
    if (!name) continue
    const base: Record<string, unknown> = { status: 'completed', call_id: callId, name }
    if (nsMap[name]) base.namespace = nsMap[name]
    if (customNames.has(name)) output.push({ id: newId('ctc_'), type: 'custom_tool_call', ...base, input: unwrapCustomInput(fn.arguments) })
    else output.push({ id: newId('fc_'), type: 'function_call', ...base, arguments: typeof fn.arguments === 'string' && fn.arguments.trim() ? fn.arguments : '{}' })
  }
  if (text || !output.length) {
    output.push({ id: newId('msg_'), type: 'message', status, role: 'assistant', content: text ? [{ type: 'output_text', text, annotations: [] }] : [] })
  }
  const response: Record<string, unknown> = {
    id: newId('resp_'),
    object: 'response',
    created_at: Math.floor(Date.now() / 1000),
    status,
    model: modelName,
    output,
    output_text: text,
    parallel_tool_calls: true,
    tool_choice: 'auto',
    tools: [],
    metadata: {},
  }
  const usage = responsesUsage(chat.usage as Record<string, unknown> | undefined)
  if (usage) response.usage = usage
  if (incomplete) response.incomplete_details = { reason: incomplete }
  return response
}

interface ResponsesStreamState {
  seq: number
  responseId: string
  createdAt: number
  model: string
  customNames: Set<string>
  nsMap: Record<string, string>
  outputs: Array<Record<string, unknown> | undefined>
  text: string
  reasoning: string
  usage?: Record<string, unknown>
  finishReason: string
  reasoningIndex?: number
  reasoningId: string
  reasoningOpen: boolean
  messageIndex?: number
  messageId: string
  messageStarted: boolean
  tools: Map<number, { index: number; id: string; name: string; args: string; custom: boolean; itemId: string; started: boolean }>
}

function responseObj(s: ResponsesStreamState, status: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: s.responseId,
    object: 'response',
    created_at: s.createdAt,
    status,
    model: s.model,
    output: s.outputs.filter(Boolean),
    output_text: s.text,
    parallel_tool_calls: true,
    tool_choice: 'auto',
    tools: [],
    metadata: {},
    ...(s.usage ? { usage: responsesUsage(s.usage) } : {}),
    ...extra,
  }
}

function event(s: ResponsesStreamState, type: string, payload: Record<string, unknown>): string {
  s.seq += 1
  return `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: s.seq, ...payload })}\n\n`
}

export interface StreamSource {
  first: { inner: StreamChunk }
  iterator: AsyncGenerator<{ inner: StreamChunk }>
  holder: { usage?: Record<string, unknown>; finished?: boolean }
}

export async function* streamResponsesEvents(s: ResponsesStreamState, source: StreamSource): AsyncGenerator<string> {
  const inProgress = () => responseObj(s, 'in_progress')
  yield event(s, 'response.created', { response: inProgress() })
  yield event(s, 'response.in_progress', { response: inProgress() })
  const finishReasoning = () => {
    if (!s.reasoningOpen || s.reasoningIndex == null) return []
    const full = s.reasoning
    const item = { id: s.reasoningId, type: 'reasoning', status: 'completed', summary: [{ type: 'summary_text', text: full }] }
    s.outputs[s.reasoningIndex] = item
    s.reasoningOpen = false
    return [
      event(s, 'response.reasoning_summary_text.done', { item_id: s.reasoningId, output_index: s.reasoningIndex, summary_index: 0, text: full }),
      event(s, 'response.reasoning_summary_part.done', { item_id: s.reasoningId, output_index: s.reasoningIndex, summary_index: 0, part: { type: 'summary_text', text: full } }),
      event(s, 'response.output_item.done', { output_index: s.reasoningIndex, item }),
    ]
  }
  const processChunk = (inner: StreamChunk): string[] => {
    const frames: string[] = []
    if (inner.usage) s.usage = inner.usage
    for (const choice of inner.choices || []) {
      const delta = (choice.delta || {}) as Record<string, unknown>
      const reasoningPiece = delta.reasoning_content
      if (typeof reasoningPiece === 'string' && reasoningPiece) {
        if (s.reasoningIndex == null) {
          s.reasoningIndex = s.outputs.length
          s.outputs.push(undefined)
          frames.push(event(s, 'response.output_item.added', { output_index: s.reasoningIndex, item: { id: s.reasoningId, type: 'reasoning', status: 'in_progress', summary: [] } }))
          frames.push(event(s, 'response.reasoning_summary_part.added', { item_id: s.reasoningId, output_index: s.reasoningIndex, summary_index: 0, part: { type: 'summary_text', text: '' } }))
          s.reasoningOpen = true
        }
        s.reasoning += reasoningPiece
        frames.push(event(s, 'response.reasoning_summary_text.delta', { item_id: s.reasoningId, output_index: s.reasoningIndex, summary_index: 0, delta: reasoningPiece }))
      }
      if (typeof delta.content === 'string' && delta.content) {
        if (s.reasoningOpen) frames.push(...finishReasoning())
        if (s.messageIndex == null) {
          s.messageIndex = s.outputs.length
          s.outputs.push(undefined)
          frames.push(event(s, 'response.output_item.added', { output_index: s.messageIndex, item: { id: s.messageId, type: 'message', status: 'in_progress', role: 'assistant', content: [] } }))
          frames.push(event(s, 'response.content_part.added', { item_id: s.messageId, output_index: s.messageIndex, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } }))
          s.messageStarted = true
        }
        s.text += delta.content
        frames.push(event(s, 'response.output_text.delta', { item_id: s.messageId, output_index: s.messageIndex, content_index: 0, delta: delta.content }))
      }
      for (const raw of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
        const tc = raw as Record<string, unknown>
        const idx = typeof tc.index === 'number' ? tc.index : s.tools.size
        const fn = (tc.function as Record<string, unknown> | undefined) || {}
        const name = String(fn.name || '')
        const args = String(fn.arguments || '')
        let entry = s.tools.get(idx)
        if (!entry) {
          if (s.reasoningOpen) frames.push(...finishReasoning())
          const custom = Boolean(name) && s.customNames.has(name)
          const callId = String(tc.id || newId('call_'))
          const itemId = newId(custom ? 'ctc_' : 'fc_')
          const outIndex = s.outputs.length
          s.outputs.push(undefined)
          entry = { index: outIndex, id: callId, name, args: '', custom, itemId, started: false }
          s.tools.set(idx, entry)
          const item: Record<string, unknown> = { id: itemId, type: custom ? 'custom_tool_call' : 'function_call', status: 'in_progress', call_id: callId, name }
          if (s.nsMap[name]) item.namespace = s.nsMap[name]
          if (custom) item.input = ''
          else item.arguments = ''
          frames.push(event(s, 'response.output_item.added', { output_index: outIndex, item }))
        } else {
          if (!entry.name && name) entry.name = name
          if (tc.id && !entry.id) entry.id = String(tc.id)
        }
        if (args) {
          entry.args += args
          if (!entry.custom) {
            const fragment = entry.started ? args : entry.args
            entry.started = true
            frames.push(event(s, 'response.function_call_arguments.delta', { output_index: entry.index, item_id: entry.itemId, call_id: entry.id, delta: fragment }))
          }
        }
      }
      if (choice.finish_reason) s.finishReason = String(choice.finish_reason)
    }
    return frames
  }
  for (const frame of processChunk(source.first.inner)) yield frame
  for await (const item of source.iterator) {
    for (const frame of processChunk(item.inner)) yield frame
  }
  if (s.reasoningOpen) for (const frame of finishReasoning()) yield frame
  for (const [, entry] of [...s.tools.entries()].sort((a, b) => a[0] - b[0])) {
    if (!entry.name) continue
    if (entry.custom) {
      const input = unwrapCustomInput(entry.args)
      if (input) yield event(s, 'response.custom_tool_call_input.delta', { output_index: entry.index, item_id: entry.itemId, call_id: entry.id, delta: input })
      yield event(s, 'response.custom_tool_call_input.done', { output_index: entry.index, item_id: entry.itemId, call_id: entry.id, input })
      const item: Record<string, unknown> = { id: entry.itemId, type: 'custom_tool_call', status: 'completed', call_id: entry.id, name: entry.name, input }
      if (s.nsMap[entry.name]) item.namespace = s.nsMap[entry.name]
      s.outputs[entry.index] = item
      yield event(s, 'response.output_item.done', { output_index: entry.index, item })
    } else {
      let args = entry.args
      if (!entry.started) {
        args = '{}'
        yield event(s, 'response.function_call_arguments.delta', { output_index: entry.index, item_id: entry.itemId, call_id: entry.id, delta: args })
      }
      yield event(s, 'response.function_call_arguments.done', { output_index: entry.index, item_id: entry.itemId, call_id: entry.id, arguments: args })
      const item: Record<string, unknown> = { id: entry.itemId, type: 'function_call', status: 'completed', call_id: entry.id, name: entry.name, arguments: args }
      if (s.nsMap[entry.name]) item.namespace = s.nsMap[entry.name]
      s.outputs[entry.index] = item
      yield event(s, 'response.output_item.done', { output_index: entry.index, item })
    }
  }
  const incomplete = s.finishReason === 'length' ? 'max_output_tokens' : s.finishReason === 'content_filter' ? 'content_filter' : ''
  const status = incomplete ? 'incomplete' : 'completed'
  if (s.messageStarted || (!s.outputs.some(Boolean))) {
    if (!s.messageStarted) {
      s.messageIndex = s.outputs.length
      s.outputs.push(undefined)
      yield event(s, 'response.output_item.added', { output_index: s.messageIndex, item: { id: s.messageId, type: 'message', status: 'in_progress', role: 'assistant', content: [] } })
      yield event(s, 'response.content_part.added', { item_id: s.messageId, output_index: s.messageIndex, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } })
    }
    const outputIndex = s.messageIndex!
    const full = s.text
    yield event(s, 'response.output_text.done', { item_id: s.messageId, output_index: outputIndex, content_index: 0, text: full })
    yield event(s, 'response.content_part.done', { item_id: s.messageId, output_index: outputIndex, content_index: 0, part: { type: 'output_text', text: full, annotations: [] } })
    const item = { id: s.messageId, type: 'message', status, role: 'assistant', content: full ? [{ type: 'output_text', text: full, annotations: [] }] : [] }
    s.outputs[outputIndex] = item
    yield event(s, 'response.output_item.done', { output_index: outputIndex, item })
  }
  const final = responseObj(s, status, incomplete ? { incomplete_details: { reason: incomplete } } : {})
  yield event(s, `response.${status}`, { response: final })
}

export function createResponsesStreamState(modelName: string, customNames: Set<string>, nsMap: Record<string, string>): ResponsesStreamState {
  return {
    seq: 0,
    responseId: newId('resp_'),
    createdAt: Math.floor(Date.now() / 1000),
    model: modelName,
    customNames,
    nsMap,
    outputs: [],
    text: '',
    reasoning: '',
    finishReason: 'stop',
    reasoningId: newId('rs_'),
    reasoningOpen: false,
    messageId: newId('msg_'),
    messageStarted: false,
    tools: new Map(),
  }
}

export function responsesErrorEvent(message: string): string {
  return `event: error\ndata: ${JSON.stringify({ type: 'error', code: 'upstream_error', message, param: null })}\n\n`
}

export function responsesFailedEvent(id: string, modelName: string, message: string): string {
  return `event: response.failed\ndata: ${JSON.stringify({ type: 'response.failed', response: { id, object: 'response', status: 'failed', model: modelName, error: { code: 'upstream_error', message } } })}\n\n`
}
