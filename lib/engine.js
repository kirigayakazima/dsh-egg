// dsh-egg · dsh-model 引擎直连（OpenAI Chat Completions 兼容端点 127.0.0.1:8317/v1）
// 通过 dsh-model 的本地统一端点调用其聚合的来源（SCNET、其它 API key 来源）。
// 只读 keys.json 的 dsh 设备 key；不打印、不持久化到日志。
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

export function dshModelHome() {
  return process.env.DSH_MODEL_HOME || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'dsh-model')
}

export function dshModelBase() {
  return process.env.EGG_ENGINE_BASE || 'http://127.0.0.1:8317/v1'
}

let cachedKey = null
let cachedAt = 0
async function getEngineKey() {
  if (cachedKey && Date.now() - cachedAt < 15_000) return cachedKey
  const raw = await readFile(join(dshModelHome(), 'keys.json'), 'utf8')
  const parsed = JSON.parse(raw)
  const entry = (parsed.keys || []).find((k) => k.name === 'dsh' && !k.revokedAt)
  if (!entry) throw new Error('dsh-egg: dsh-model keys.json 中没有可用的 dsh key（dsh-model setup / repair）')
  cachedKey = entry.key
  cachedAt = Date.now()
  return cachedKey
}

export async function engineModels() {
  const key = await getEngineKey()
  const res = await fetch(`${dshModelBase()}/models`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } })
  if (!res.ok) throw new Error(`dsh-egg: 引擎模型列表 HTTP ${res.status}`)
  const json = await res.json()
  const models = []
  for (const m of json.data || []) {
    if (!m || typeof m.id !== 'string') continue
    const ctx = Number(m.contextWindow) > 0 ? Math.floor(m.contextWindow) : undefined
    const out = Number(m.maxTokens) > 0 ? Math.floor(m.maxTokens) : undefined
    models.push({ id: m.id, ...(ctx ? { contextWindow: ctx } : {}), ...(out ? { maxTokens: out } : {}) })
  }
  return models
}

/** DSH 消息 → OpenAI Chat Completions messages。图片/文件等非文本块降级为占位文字。 */
export function toOpenAIMessages(options) {
  const out = []
  const pushSystem = (text) => {
    if (typeof text !== 'string' || text.trim() === '') return
    out.push({ role: 'system', content: text })
  }
  pushSystem(options.system)
  for (const msg of options.messages || []) {
    const blocks = Array.isArray(msg.content) ? msg.content : typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : []
    const text = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('')
    const images = blocks.filter((b) => b && b.type === 'image').length
    if (msg.role === 'system' || msg.role === 'developer') {
      pushSystem(text)
      continue
    }
    if (msg.role === 'user') {
      let content = text
      if (images > 0) content += `${content && !content.endsWith('\n') ? '\n' : ''}[用户附带了 ${images} 张图片；当前路由仅转发文本，图片已省略]`
      out.push({ role: 'user', content })
      continue
    }
    if (msg.role === 'assistant') {
      const toolCalls = blocks.filter((b) => b && b.type === 'tool-call').map((b) => ({
        id: b.id || `call_${randomUUID().slice(0, 8)}`,
        type: 'function',
        function: { name: b.name, arguments: typeof b.arguments === 'string' ? b.arguments : JSON.stringify(b.arguments ?? {}) },
      }))
      const m = { role: 'assistant', content: text || (toolCalls.length ? null : '') }
      if (toolCalls.length) m.tool_calls = toolCalls
      out.push(m)
      continue
    }
    if (msg.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: msg.toolCallId || msg.tool_call_id || '', content: text })
      continue
    }
  }
  return out
}

export function toOpenAITools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined
  const out = []
  for (const t of tools) {
    if (!t || typeof t.name !== 'string') continue
    out.push({
      type: 'function',
      function: {
        name: t.name,
        description: typeof t.description === 'string' ? t.description : '',
        parameters: t.parameters && typeof t.parameters === 'object' ? t.parameters : { type: 'object', properties: {} },
      },
    })
  }
  return out.length ? out : undefined
}

/**
 * 调 dsh-model 引擎并产出 DSH StreamChunk。
 * @param {string} model 形态为 "<来源>/<上游模型>"，例如 "scnet/DeepSeek-V4.1-Flash-1017"
 */
export async function* streamViaEngine(model, options) {
  const key = await getEngineKey()
  const body = {
    model,
    messages: toOpenAIMessages(options),
    stream: true,
    stream_options: { include_usage: true },
  }
  const tools = toOpenAITools(options.tools)
  if (tools) body.tools = tools
  if (typeof options.temperature === 'number') body.temperature = options.temperature
  if (typeof options.maxTokens === 'number' && options.maxTokens > 0) body.max_tokens = options.maxTokens
  if (Array.isArray(options.stop) && options.stop.length) body.stop = options.stop

  const res = await fetch(`${dshModelBase()}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal: options.signal,
  })
  if (!res.ok) {
    let detail = ''
    try { detail = (await res.text()).slice(0, 400) } catch {}
    const err = new Error(`dsh-model 引擎 HTTP ${res.status}${detail ? ': ' + detail : ''}`)
    err.status = res.status
    err.code = res.status === 429 ? 'RATE_LIMIT' : res.status >= 500 ? 'SERVER' : 'UPSTREAM_ERROR'
    throw err
  }
  if (!res.body) throw new Error('dsh-egg: 引擎未返回流式响应体')
  yield* translateOpenAIStream(res.body, options.signal)
}

/** 把 OpenAI SSE 流翻译成 DSH 的 StreamChunk 序列。单独导出便于测试。 */
export async function* translateOpenAIStream(body, signal) {
  const decoder = new TextDecoder()
  let buffer = ''
  // block index 分配：reasoning / text / 按 tool_call index 的调用各占一个块
  let nextIndex = 0
  const open = new Map() // tag -> { index, blockType }
  const toolSlots = new Map() // upstream tool index -> { index, id, name, args }
  const usageRef = { value: null }
  let finishReason = null
  let ended = false
  let sawTool = false

  const ensureBlock = function* (tag, blockType) {
    if (open.has(tag)) return
    const index = nextIndex++
    open.set(tag, { index, blockType })
    yield { type: 'block-start', index, blockType }
  }
  const closeBlock = function* (tag, block) {
    const slot = open.get(tag)
    if (!slot) return
    open.delete(tag)
    yield { type: 'block-end', index: slot.index, block }
  }

  async function* handleEvent(payload) {
    if (payload === '[DONE]') { ended = true; return }
    let obj
    try { obj = JSON.parse(payload) } catch { return }
    if (obj.error) {
      const msg = typeof obj.error === 'string' ? obj.error : obj.error.message || JSON.stringify(obj.error).slice(0, 300)
      const e = new Error(`上游错误: ${msg}`)
      e.code = 'UPSTREAM_ERROR'
      throw e
    }
    if (obj.usage) usageRef.value = obj.usage
    const choice = Array.isArray(obj.choices) ? obj.choices[0] : undefined
    if (!choice) return
    const delta = choice.delta || {}
    // 1) 思考内容
    const reasoning = delta.reasoning_content ?? delta.reasoning
    if (typeof reasoning === 'string' && reasoning.length > 0) {
      yield* ensureBlock('reasoning', 'reasoning')
      yield { type: 'reasoning-delta', index: open.get('reasoning').index, text: reasoning }
    }
    // 2) 正文
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      yield* ensureBlock('text', 'text')
      yield { type: 'text-delta', index: open.get('text').index, text: delta.content }
    }
    // 3) 工具调用
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const up = typeof tc.index === 'number' ? tc.index : toolSlots.size
        let slot = toolSlots.get(up)
        if (!slot) {
          const index = nextIndex++
          slot = { index, id: tc.id || `call_${up}_${randomUUID().slice(0, 6)}`, name: '', args: '' }
          toolSlots.set(up, slot)
          open.set(`tool:${up}`, { index, blockType: 'tool-call' })
          sawTool = true
          yield { type: 'block-start', index, blockType: 'tool-call' }
        }
        const fn = tc.function || {}
        let nameField
        if (typeof fn.name === 'string' && fn.name.length > 0) {
          if (!slot.name) {
            slot.name = fn.name
            nameField = fn.name
          } else if (fn.name !== slot.name) {
            slot.name += fn.name
            nameField = fn.name
          }
        }
        const argsDelta = typeof fn.arguments === 'string' ? fn.arguments : ''
        slot.args += argsDelta
        if (nameField !== undefined || argsDelta !== '') {
          const chunk = { type: 'tool-call-delta', index: slot.index, id: slot.id, argumentsDelta: argsDelta }
          if (nameField !== undefined) chunk.name = nameField
          yield chunk
        }
      }
    }
    if (choice.finish_reason) finishReason = choice.finish_reason
  }

  try {
    for await (const rawChunk of body) {
      if (signal?.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e }
      buffer += decoder.decode(rawChunk, { stream: true })
      let nl
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/, '')
        buffer = buffer.slice(nl + 1)
        if (line === '') continue
        if (line.startsWith(':')) continue
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trimStart()
        for await (const chunk of handleEvent(payload)) yield chunk
        if (ended) break
      }
      if (ended) break
    }
    if (!ended && buffer.trim().startsWith('data:')) {
      for await (const chunk of handleEvent(buffer.trim().slice(5).trimStart())) yield chunk
    }
  } finally {
    // 关闭仍未结束的块
    if (open.has('reasoning')) yield* closeBlock('reasoning', { type: 'reasoning', text: '' })
    if (open.has('text')) yield* closeBlock('text', { type: 'text', text: '' })
    for (const [up, slot] of toolSlots) {
      if (open.has(`tool:${up}`)) {
        yield* closeBlock(`tool:${up}`, { type: 'tool-call', id: slot.id, name: slot.name, arguments: slot.args })
      }
    }
  }

  // 统一 usage 归一（inputTokens 不含缓存命中）
  const u = usageRef.value
  if (u) {
    const prompt = Number(u.prompt_tokens ?? 0) || 0
    const cached = Number(u.prompt_tokens_details?.cached_tokens ?? 0) || 0
    const usage = {
      inputTokens: Math.max(0, prompt - cached),
      outputTokens: Number(u.completion_tokens ?? 0) || 0,
    }
    if (cached > 0) usage.cacheReadTokens = cached
    yield { type: 'usage', usage }
  } else {
    yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }
  }
  const kind = finishReason === 'length' ? 'max-tokens'
    : (finishReason === 'tool_calls' || finishReason === 'function_call' || sawTool) ? 'tool-calls'
    : finishReason === 'content_filter' ? 'error'
    : 'stop'
  if (kind === 'error') {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: '上游按内容策略终止了输出 (content_filter)', code: 'CONTENT_FILTERED' } } }
  } else {
    yield { type: 'finish', reason: { kind } }
  }
}
