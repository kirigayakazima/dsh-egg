// 不接触真实上游的冒烟测试：SSE 翻译、路由顺序、失败转移、冷却、精选模型展示、思考强度、1M 窗口。
import assert from 'node:assert/strict'
import { translateOpenAIStream } from '../lib/engine.js'
import { EggRouter, PINNED_MODELS, NATIVE_REASONING, nativeModelLabel, nativeReasoningOf, resolveNativeAlias, toDshReasoning, curatedNativeModels } from '../lib/router.js'
import { defaultConfig, SOURCE_DEFAULTS } from '../lib/config.js'

function sse(events) {
  const enc = new TextEncoder()
  return new ReadableStream({
    start(c) {
      for (const e of events) c.enqueue(enc.encode(`data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`))
      c.close()
    },
  })
}

async function collect(gen) {
  const out = []
  for await (const c of gen) out.push(c)
  return out
}

// 1) 文本 + 思考 + usage
{
  const body = sse([
    { choices: [{ delta: { reasoning_content: '想一想' } }] },
    { choices: [{ delta: { content: '你好' } }] },
    { choices: [{ delta: { content: '，鸡蛋' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 40 } } },
    '[DONE]',
  ])
  const chunks = await collect(translateOpenAIStream(body))
  const types = chunks.map((c) => c.type)
  assert.deepEqual(chunks.filter((c) => c.type === 'reasoning-delta').map((c) => c.text), ['想一想'])
  assert.deepEqual(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text), ['你好', '，鸡蛋'])
  const usage = chunks.find((c) => c.type === 'usage').usage
  assert.equal(usage.inputTokens, 60)
  assert.equal(usage.outputTokens, 5)
  assert.equal(usage.cacheReadTokens, 40)
  assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'stop' } })
  assert.ok(types.lastIndexOf('usage') < types.indexOf('finish'))
  console.log('✓ text/reasoning/usage 翻译')
}

// 2) 工具调用（分片 arguments）
{
  const body = sse([
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'bash', arguments: '{"cmd":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"ls"}' } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    '[DONE]',
  ])
  const chunks = await collect(translateOpenAIStream(body))
  const end = chunks.find((c) => c.type === 'block-end' && c.block.type === 'tool-call')
  assert.ok(end, '应有 tool-call block-end')
  assert.equal(end.block.id, 'call_a')
  assert.equal(end.block.name, 'bash')
  assert.equal(end.block.arguments, '{"cmd":"ls"}')
  assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'tool-calls' } })
  console.log('✓ tool-call 翻译')
}

// 完整模拟宿主目录：每个来源只放精选模型（真实 id），并带 contextWindow。
const CATALOG = {
  workbuddy: [
    { id: 'deepseek-v4.1-flash', contextWindow: 1_000_000 },
    { id: 'glm-5.3-flash', contextWindow: 1_000_000 },
    { id: 'minimax-m3.1-flash', contextWindow: 1_000_000 },
    // 以下是宿主目录里真实存在、但不应被展示的其它模型
    { id: 'deepseek-v4-pro', contextWindow: 1_000_000 },
    { id: 'hy4std', contextWindow: 960_000 },
    { id: 'minimax-m4', contextWindow: 1_000_000 },
  ],
  trae: [
    { id: 'deepseek-v4.1-flash', contextWindow: 350_000, maxTokens: 1_000_000 },
    { id: 'glm-5.3-flash', contextWindow: 350_000, maxTokens: 1_000_000 },
    { id: 'qwen3.8-flash', contextWindow: 350_000, maxTokens: 1_000_000 },
    { id: 'deepseek-v4.1-flash-1214', contextWindow: 350_000, maxTokens: 1_000_000 },
    { id: 'DeepSeek-V4-Flash-Official', contextWindow: 200_000 },
    { id: 'glm-5.2', contextWindow: 200_000 },
  ],
  'qoder-global': [
    { id: 'dfmodel', contextWindow: 180_000, maxTokens: 64_000 },
    { id: 'qfmodel', contextWindow: 1_000_000 },
    { id: 'gfmodel', contextWindow: 180_000, maxTokens: 64_000 },
    { id: 'mmodel', contextWindow: 180_000 },
    { id: 'efficient', contextWindow: 200_000 },
  ],
  qwenwork: [
    { id: 'deepseek-flash', contextWindow: 1_000_000 },
    { id: 'deepseek-v4-pro', contextWindow: 1_000_000 },
    { id: 'qwen3.8-flash', contextWindow: 1_000_000 },
    { id: 'pro', contextWindow: 1_000_000 },
    { id: 'qwen3.8-max-preview', contextWindow: 1_000_000 },
    { id: 'glm-5.3-flash', contextWindow: 1_000_000 },
  ],
  minimaxcode: [
    { id: 'DeepSeek-Flash', contextWindow: 1_000_000 },
    { id: 'MiniMax-M3.1-Flash', contextWindow: 1_000_000 },
    { id: 'MiniMax-M3', contextWindow: 1_000_000 },
    { id: 'MiniMax-M4', contextWindow: 1_000_000 },
  ],
}

function makeRouter({ failProviders = [], calls = [] } = {}) {
  const fail = new Set(failProviders)
  const mockCtx = {
    llm: {
      listProviders: () => Object.keys(CATALOG).map((id) => ({ id })),
      listModels: async (p) => (CATALOG[p] || []).map((m) => ({ ...m, name: m.id })),
      async *stream(opts) {
        calls.push({ provider: opts.provider, model: opts.model, reasoningEffort: opts.reasoningEffort })
        if (fail.has(opts.provider)) {
          yield { type: 'finish', reason: { kind: 'error', failure: { message: '模拟上游失败', code: 'UPSTREAM_ERROR' } } }
          return
        }
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: '来自 ' + opts.provider + '/' + opts.model }
        yield { type: 'text-end', index: 0 }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: '来自 ' + opts.provider } }
        yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 2 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }
  const router = new EggRouter({ ctx: mockCtx, logger: { info() {}, warn() {}, error() {} } })
  router.cfg = defaultConfig()
  router.cfg.route.mode = 'priority'
  return router
}

// 3) 路由：优先级、失败转移、冷却、指定来源/模型
{
  const calls = []
  const router = makeRouter({ failProviders: ['workbuddy'], calls })
  const out = await collect(router.stream({ provider: 'egg', model: 'auto', messages: [] }))
  // WorkBuddy(P100) 失败后，按优先级下一个是 QwenWork(P90)，不是 Trae(P80)
  assert.deepEqual(calls.map((c) => c.provider + ':' + c.model), ['workbuddy:deepseek-v4.1-flash', 'qwenwork:deepseek-flash'])
  assert.equal(out.filter((c) => c.type === 'text-delta')[0].text, '来自 qwenwork/deepseek-flash')
  assert.equal(out.at(-1).type, 'finish')
  assert.equal(out.at(-1).reason.kind, 'stop')
  assert.equal(router.lastDecision.picked, 'qwenwork')
  assert.equal(router.cooldowns.has('workbuddy'), true)
  // 冷却后再次 auto 不应再打 workbuddy
  calls.length = 0
  await collect(router.stream({ provider: 'egg', model: 'auto', messages: [] }))
  assert.deepEqual(calls.map((c) => c.provider + ':' + c.model), ['qwenwork:deepseek-flash'])
  console.log('✓ 失败转移 + 冷却')

  // preferred 置顶 MiniMax：代表模型是 DeepSeek-Flash（1214），不是旧的 M3
  const live = router.cfg
  calls.length = 0
  live.route.preferred = ['minimaxcode']
  const out2 = await collect(router.stream({ provider: 'egg', model: 'auto', messages: [] }))
  assert.deepEqual(calls.map((c) => c.provider + ':' + c.model), ['minimaxcode:DeepSeek-Flash'])
  assert.equal(out2.filter((c) => c.type === 'text-delta')[0].text, '来自 minimaxcode/DeepSeek-Flash')
  calls.length = 0
  await collect(router.stream({ provider: 'egg', model: 'trae', messages: [] }))
  assert.deepEqual(calls.map((c) => c.provider + ':' + c.model), ['trae:deepseek-v4.1-flash-1214'])
  calls.length = 0
  await collect(router.stream({ provider: 'egg', model: 'trae/glm-5.3-flash', messages: [] }))
  assert.deepEqual(calls.map((c) => c.provider + ':' + c.model), ['trae:glm-5.3-flash'])
  console.log('✓ 置顶 + 指定来源/模型')

  // 规划：preferred=['minimaxcode'] 置顶；workbuddy 冷却中；其后按优先级 QwenWork(90) → Trae(80) → Qoder(65)；scnet 已停用不参与
  const plan = await router.plan('auto', router.cfg, router.caps)
  assert.deepEqual(plan.ordered.map((x) => x.id), ['minimaxcode', 'qwenwork', 'trae', 'qoder'])
  assert.equal(plan.all.find((x) => x.id === 'workbuddy').cooling, true)
  assert.equal(plan.all.find((x) => x.id === 'scnet').available, false)
  assert.equal(plan.all.find((x) => x.id === 'scnet').reason, '已停用')
  console.log('✓ 规划：', plan.ordered.map((x) => x.id + '→' + x.target).join(' , '))
}

// 4) 1M 窗口：真实窗口低于 1M 或缺失一律对外声明 1M；精选模型的真实窗口透传进目录行与 resolveModel
{
  const { reportedContextWindow } = await import('../lib/router.js')
  assert.equal(reportedContextWindow(1_000_000), 1_000_000)
  assert.equal(reportedContextWindow(1_500_000), 1_500_000)
  assert.equal(reportedContextWindow(960_000), 1_000_000)
  assert.equal(reportedContextWindow(350_000), 1_000_000)
  assert.equal(reportedContextWindow(200_000), 1_000_000)
  assert.equal(reportedContextWindow(180_000), 1_000_000)
  assert.equal(reportedContextWindow(undefined), 1_000_000)
  assert.equal(reportedContextWindow(0), 1_000_000)
  console.log('✓ reportedContextWindow 抬升策略')

  const router = makeRouter()
  const caps = await router.capabilities(true)
  assert.equal(router.contextWindowOf(router.cfg.sources.trae, caps, 'deepseek-v4.1-flash'), 350_000)
  assert.equal(router.contextWindowOf(router.cfg.sources.qoder, caps, 'dfmodel'), 180_000)
  const rows = await router.listModels('egg')
  for (const r of rows.filter((x) => x.id.includes('/'))) assert.equal(r.contextWindow, 1_000_000, `${r.id} 应声明 1M`)
  assert.equal(rows.find((r) => r.id === 'trae/deepseek-v4.1-flash').contextWindow, 1_000_000)
  assert.equal(rows.find((r) => r.id === 'trae/glm-5.3-flash').contextWindow, 1_000_000)
  assert.equal(rows.find((r) => r.id === 'qoder/dfmodel').contextWindow, 1_000_000)
  assert.equal(rows.find((r) => r.id === 'qoder/qfmodel').contextWindow, 1_000_000)
  for (const id of ['auto', 'DeepSeek-V4.1-Flash-1214', 'trae/deepseek-v4.1-flash', 'workbuddy/deepseek-v4.1-flash', 'qoder/dfmodel', 'qwenwork/deepseek-flash', 'minimaxcode/DeepSeek-Flash']) {
    assert.equal((await router.resolveModel('egg', id)).context.contextWindow, 1_000_000, `${id} resolveModel 应为 1M`)
  }
  console.log('✓ 全部模型对外 1M')

  // 引擎模型对象兼容（SCNET 默认停用，但引擎窗口查询仍需能处理对象数组）
  router.caps = { ...router.caps, engine: [{ id: 'scnet/SCNet-Max', contextWindow: 1e6 }, { id: 'scnet/GLM-5.3-Flash', contextWindow: 1e6 }] }
  assert.equal(router.engineWindowOf(router.caps, 'scnet/GLM-5.3-Flash'), 1_000_000)
  console.log('✓ 引擎对象兼容')
}

// 5) 1214 主力：置顶第一行，跨来源按 pinned 候选顺序自动挑选
{
  assert.equal(nativeModelLabel('trae', 'deepseek-v4.1-flash-1214'), 'DeepSeek-V4.1-Flash-1214')
  assert.equal(nativeModelLabel('workbuddy', 'deepseek-v4.1-flash'), 'DeepSeek-V4.1-Flash-1214')
  assert.equal(nativeModelLabel('qwenwork', 'deepseek-flash'), 'DeepSeek-V4.1-Flash-1214')
  assert.equal(nativeModelLabel('qoder-global', 'dfmodel'), 'DeepSeek-V4.1-Flash-1214')
  assert.equal(nativeModelLabel('minimaxcode', 'DeepSeek-Flash'), 'DeepSeek-V4.1-Flash-1214')
  assert.equal(resolveNativeAlias('workbuddy', 'DeepSeek-V4.1-Flash-1214'), 'deepseek-v4.1-flash')
  assert.equal(resolveNativeAlias('qwenwork', 'DeepSeek-V4.1-Flash-1214'), 'deepseek-flash')
  assert.equal(resolveNativeAlias('minimaxcode', 'DeepSeek-V4.1-Flash-1214'), 'DeepSeek-Flash')
  assert.equal(resolveNativeAlias('qoder-global', 'DeepSeek-V4.1-Flash-1214'), 'dfmodel')
  console.log('✓ 1214 各来源名称映射')

  // 置顶候选必须按配置里的优先级：WorkBuddy → QwenWork → MiniMax → Qoder（Trae 的 -1214 无 roster config，不在内）
  assert.deepEqual(PINNED_MODELS['DeepSeek-V4.1-Flash-1214'].candidates.map((x) => x[0]), ['workbuddy', 'qwenwork', 'minimaxcode', 'qoder'])
  assert.deepEqual(PINNED_MODELS['DeepSeek-V4.1-Flash-1214'].reasoning, { efforts: ['low', 'high', 'max'], defaultEffort: 'high' })
  assert.deepEqual(Object.keys(PINNED_MODELS), ['DeepSeek-V4.1-Flash-1214'])

  const calls = []
  const router = makeRouter({ failProviders: ['workbuddy'], calls })
  await router.capabilities(true)
  const rows = await router.listModels('egg')
  assert.equal(rows[0].id, 'DeepSeek-V4.1-Flash-1214')
  assert.equal(rows[1].id, 'auto')
  const pin = rows[0]
  assert.equal(pin.name, PINNED_MODELS['DeepSeek-V4.1-Flash-1214'].name)
  assert.deepEqual(pin.inputModalities, ['text', 'image'])
  assert.deepEqual(pin.reasoning, { efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }, { id: 'max', name: '最大' }], defaultEffort: 'high' })
  assert.equal(pin.contextWindow, 1_000_000)
  console.log('✓ 1214 置顶第一行、多模态、思考档位齐全')

  // WorkBuddy 失败 → QwenWork 的 deepseek-flash（1214）；并验证 reasoningEffort 原样传给原生通道
  const out = await collect(router.stream({ provider: 'egg', model: 'DeepSeek-V4.1-Flash-1214', messages: [], reasoningEffort: 'max' }))
  assert.deepEqual(calls.map((c) => c.provider + ':' + c.model), ['workbuddy:deepseek-v4.1-flash', 'qwenwork:deepseek-flash'])
  assert.deepEqual(calls.map((c) => c.reasoningEffort), ['max', 'max'])
  assert.equal(out.filter((c) => c.type === 'text-delta')[0].text, '来自 qwenwork/deepseek-flash')
  console.log('✓ 1214 跨来源失败转移（并按所选思考强度发送）')

  // 写死别名/大小写都要命中 pinned：后续依次失败时继续沿候选往后走
  calls.length = 0
  router.cooldowns.clear()
  await collect(router.stream({ provider: 'egg', model: 'deepseek-v4.1-flash-1214', messages: [] }))
  assert.equal(calls.at(-1).provider + ':' + calls.at(-1).model, 'qwenwork:deepseek-flash')
  calls.length = 0
  router.cooldowns.clear()
  await collect(router.stream({ provider: 'egg', model: 'ds1214', messages: [] }))
  assert.equal(calls.at(-1).provider + ':' + calls.at(-1).model, 'qwenwork:deepseek-flash')
  console.log('✓ 1214 别名解析')

  const p = await router.resolveModel('egg', 'DeepSeek-V4.1-Flash-1214')
  assert.equal(p.id, 'DeepSeek-V4.1-Flash-1214')
  assert.deepEqual(p.inputModalities, ['text', 'image'])
  assert.equal(p.reasoning.defaultEffort, 'high')
  assert.equal(p.context.contextWindow, 1_000_000)
  console.log('✓ resolveModel 置顶行（多模态 + 思考强度 + 1M）')
}

// 6) 每厂家只展示 3 个精选：1214 主力 + 2 个多模态低价备用；思考档位取自原生适配器真实声明
{
  const router = makeRouter()
  await router.capabilities(true)
  const rows = await router.listModels('egg')
  const modelRows = rows.filter((r) => r.id.includes('/'))
  // 1 置顶 + 1 自动 + 5 厂家（trae 4 个含 1214，其余 3 个）= 18 行（SCNET 已停用）
  assert.equal(rows.length, 18)
  assert.equal(modelRows.length, 16)
  assert.deepEqual(rows.slice(0, 2).map((r) => r.id), ['DeepSeek-V4.1-Flash-1214', 'auto'])

  const expected = {
    workbuddy: ['workbuddy/deepseek-v4.1-flash', 'workbuddy/glm-5.3-flash', 'workbuddy/minimax-m3.1-flash'],
    qwenwork: ['qwenwork/deepseek-flash', 'qwenwork/deepseek-v4-pro', 'qwenwork/qwen3.8-flash'],
    trae: ['trae/deepseek-v4.1-flash-1214', 'trae/deepseek-v4.1-flash', 'trae/glm-5.3-flash', 'trae/qwen3.8-flash'],
    minimaxcode: ['minimaxcode/DeepSeek-Flash', 'minimaxcode/MiniMax-M3.1-Flash', 'minimaxcode/MiniMax-M3'],
    qoder: ['qoder/dfmodel', 'qoder/qfmodel', 'qoder/gfmodel'],
  }
  assert.deepEqual(modelRows.map((r) => r.id), Object.values(expected).flat())
  // 非精选的宿主模型（Trae 旧 Flash、Qoder mmodel、WorkBuddy hy4std 等）一律不展示
  for (const hidden of ['trae/DeepSeek-V4-Flash-Official', 'trae/glm-5.2', 'qoder/mmodel', 'qoder/efficient', 'workbuddy/hy4std', 'workbuddy/deepseek-v4-pro', 'qwenwork/pro', 'minimaxcode/MiniMax-M4', 'trae', 'workbuddy', 'qoder', 'scnet/SCNet-Max']) {
    assert.equal(rows.some((r) => r.id === hidden), false, `${hidden} 不应出现在模型列表`)
  }
  console.log('✓ 每个厂家恰好 3 个：', Object.entries(expected).map(([k, v]) => k + '(' + v.map((x) => x.split('/')[1]).join(', ') + ')').join(' | '))

  // 所有展示行都是多模态（inputModalities 含 image），窗口 1M
  for (const r of rows) {
    assert.ok(Array.isArray(r.inputModalities) && r.inputModalities.includes('image'), `${r.id} 必须声明 image 多模态`)
    if (r.id !== 'auto') assert.equal(r.contextWindow, 1_000_000, `${r.id} 窗应 1M`)
  }
  console.log('✓ 全部展示模型：多模态 + 1M')

  // 逐模型核对思考档位与默认档（必须与原生适配器声明一致）
  const expectReasoning = {
    'workbuddy/deepseek-v4.1-flash': [['low', 'high', 'max'], 'high'],
    'workbuddy/glm-5.3-flash': [['low', 'high', 'max'], 'high'],
    'workbuddy/minimax-m3.1-flash': [['low', 'medium', 'high', 'xhigh', 'max'], 'high'],
    'trae/deepseek-v4.1-flash': [['low', 'high', 'xhigh'], 'high'],
    'trae/glm-5.3-flash': [['low', 'high', 'xhigh'], 'high'],
    'trae/qwen3.8-flash': [['low', 'high', 'xhigh'], 'high'],
    'qoder/dfmodel': [['low', 'high', 'max'], 'high'],
    'qoder/qfmodel': [['low', 'medium', 'xhigh'], 'medium'],
    'qoder/gfmodel': [['high', 'max'], 'high'],
    'qwenwork/deepseek-flash': [['low', 'high', 'max'], 'high'],
    'qwenwork/deepseek-v4-pro': [['low', 'high', 'max'], 'high'],
    'minimaxcode/DeepSeek-Flash': [['low', 'medium', 'high', 'xhigh', 'max'], 'high'],
    'minimaxcode/MiniMax-M3.1-Flash': [['low', 'medium', 'high', 'xhigh', 'max'], 'high'],
  }
  for (const [id, [efforts, def]] of Object.entries(expectReasoning)) {
    const r = await router.resolveModel('egg', id)
    assert.ok(r.reasoning, `${id} 应带 reasoning`)
    assert.deepEqual(r.reasoning.efforts.map((x) => x.id), efforts, `${id} 档位`)
    assert.equal(r.reasoning.defaultEffort, def, `${id} 默认档`)
    assert.ok(r.reasoning.efforts.every((x) => x.name && x.name !== x.id), `${id} 档位应有中文名`)
    assert.ok(r.reasoning.efforts.some((x) => x.id === r.reasoning.defaultEffort), `${id} 默认档必须在档位内`)
    const row = rows.find((x) => x.id === id)
    assert.deepEqual(row.reasoning, r.reasoning, `${id} 目录行与 resolveModel 的 reasoning 一致`)
  }
  console.log('✓ 13 个模型带可调思考强度，档位/默认档逐项核对')

  // 上游没有可选档位的两个模型：仍然多模态、仍然 1M，但不谎报强度档位
  for (const id of ['qwenwork/qwen3.8-flash', 'minimaxcode/MiniMax-M3']) {
    const r = await router.resolveModel('egg', id)
    assert.equal(r.reasoning, undefined, `${id} 上游未声明可选档位，不应伪造`)
    assert.deepEqual(r.inputModalities, ['text', 'image'])
    assert.equal(r.context.contextWindow, 1_000_000)
    assert.equal(rows.find((x) => x.id === id).reasoning, undefined)
  }
  console.log('✓ 无档位的 2 个模型不伪造 reasoning（Qwen3.8-Flash、MiniMax-M3）')

  // 思考强度随请求下传到原生适配器：显式 max；非默认档；默认由 DSH 按 defaultEffort=high materialize
  const calls = []
  const r2 = makeRouter({ calls })
  await collect(r2.stream({ provider: 'egg', model: 'workbuddy/minimax-m3.1-flash', messages: [], reasoningEffort: 'xhigh' }))
  assert.deepEqual(calls.map((c) => [c.provider, c.model, c.reasoningEffort]), [['workbuddy', 'minimax-m3.1-flash', 'xhigh']])
  calls.length = 0
  await collect(r2.stream({ provider: 'egg', model: 'qoder/qfmodel', messages: [], reasoningEffort: 'xhigh' }))
  assert.deepEqual(calls.map((c) => [c.provider, c.model, c.reasoningEffort]), [['qoder-global', 'qfmodel', 'xhigh']])
  console.log('✓ reasoningEffort 原样传给原生通道')

  // Natives alias 映射（精选表里对每个来源都成立）
  assert.equal(resolveNativeAlias('minimaxcode', 'DeepSeek-V4.1-Flash-1214'), 'DeepSeek-Flash')
  assert.equal(nativeModelLabel('workbuddy', 'minimax-m3.1-flash'), 'MiniMax-M3.1-Flash')
  assert.equal(nativeModelLabel('trae', 'qwen3.8-flash'), 'Qwen3.8-Flash')
  assert.equal(nativeModelLabel('qoder-global', 'gfmodel'), 'GLM-5.3-Flash')
  console.log('✓ 展示名全部正确')
}

// 7) 配置 v6：默认每厂家 3 个（1214 首位），SCNET 默认停用；旧 v5 配置迁移后也如此
{
  const def = defaultConfig()
  assert.equal(def.version, 6)
  assert.deepEqual(SOURCE_DEFAULTS.workbuddy.autoModels, ['deepseek-v4.1-flash', 'glm-5.3-flash', 'minimax-m3.1-flash'])
  assert.deepEqual(SOURCE_DEFAULTS.trae.autoModels, ['deepseek-v4.1-flash-1214', 'deepseek-v4.1-flash', 'glm-5.3-flash', 'qwen3.8-flash'])
  assert.deepEqual(SOURCE_DEFAULTS.qoder.autoModels, ['dfmodel', 'qfmodel', 'gfmodel', 'qmodel_38max'])
  assert.deepEqual(SOURCE_DEFAULTS.qwenwork.autoModels, ['deepseek-flash', 'deepseek-v4-pro', 'qwen3.8-flash'])
  assert.deepEqual(SOURCE_DEFAULTS.minimaxcode.autoModels, ['DeepSeek-Flash', 'MiniMax-M3.1-Flash', 'MiniMax-M3'])
  for (const id of ['workbuddy', 'qwenwork', 'minimaxcode']) assert.equal(def.sources[id].autoModels.length, 3, id + ' 应 3 个')
  assert.equal(def.sources.trae.autoModels.length, 4, 'trae 应 4 个（含 deepseek-v4.1-flash-1214）')
  assert.equal(def.sources.qoder.autoModels.length, 4, 'qoder 应 4 个（含 qmodel_38max）')
  assert.equal(def.sources.scnet.enabled, false)
  assert.deepEqual(def.sources.scnet.autoModels, [])
  console.log('✓ v6 默认精选表')

  // 模拟磁盘上的 v5 旧配置：每个来源都是一大串旧 autoModels，SCNET 启用
  const { normalizeConfig } = await import('../lib/config.js')
  const old = JSON.parse(JSON.stringify(def))
  old.version = 5
  old.sources.workbuddy.autoModels = ['deepseek-v4.1-flash', 'deepseek-v4-pro', 'hy4std', 'glm-5.4', 'minimax-m4']
  old.sources.trae.autoModels = ['deepseek-v4.1-flash', 'DeepSeek-V4-Flash-Official', 'DeepSeek-V4-Pro-Official', 'glm-5.2', 'kimi-k2.6']
  old.sources.qoder.autoModels = ['dfmodel', 'qfmodel', 'gfmodel', 'mmodel', 'efficient', 'qmodel_38max', 'jmodel', 'mmodel_latest', 'qmodel_latest', 'gmodel', 'gmodel_latest', 'dmodel', 'kmodel_latest', 'fast', 'ultimate', 'smodel', 'cmodel', 'xmodel']
  old.sources.scnet.enabled = true
  old.sources.scnet.autoModels = ['SCNet-Max', 'GLM-5.3-Flash']
  const migrated = normalizeConfig(old)
  assert.equal(migrated.version, 6)
  for (const id of ['workbuddy', 'trae', 'qoder', 'qwenwork', 'minimaxcode']) assert.deepEqual(migrated.sources[id].autoModels, SOURCE_DEFAULTS[id].autoModels, id + ' 迁移后应为 v6 精选表')
  assert.equal(migrated.sources.scnet.enabled, false)
  assert.deepEqual(migrated.sources.scnet.autoModels, [])
  // 再读一次（已是 v6）：用户自己改过的 autoModels 应被保留
  const edited = JSON.parse(JSON.stringify(migrated))
  edited.sources.trae.autoModels = ['qwen3.8-flash', 'glm-5.3-flash', 'deepseek-v4.1-flash']
  const kept = normalizeConfig(edited)
  assert.deepEqual(kept.sources.trae.autoModels, ['qwen3.8-flash', 'glm-5.3-flash', 'deepseek-v4.1-flash'])
  console.log('✓ v5 → v6 迁移 + 用户自定义顺序保留')
}

console.log('ALL SMOKE TESTS PASSED')
