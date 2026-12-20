// dsh-egg 核心：EggAdapter 对 DSH 暴露单一 provider "egg"，
// 内部按 配置（启停/优先级/权重/偏好）+ 健康（冷却）+ 可用性 动态选择上游来源，并在未产出内容前自动失败转移。
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { SOURCE_DEFAULTS, loadConfig, saveConfig, normalizeConfig, CONFIG_PATH } from './config.js'
import { engineModels, streamViaEngine } from './engine.js'

const CAP_TTL_MS = 15_000
const RETRYABLE = ['MODEL_POOL_BUSY', 'QUEUED', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'UPSTREAM_ERROR']
const CONTENT_CHUNKS = new Set(['text-delta', 'reasoning-delta', 'tool-call-delta'])

// 上下文窗口缺省值。用户要求「能 1M 都 1M」：真实窗口 >= 0 时取真实值，
// 但低于 1M 的（180K/200K 兜底表、960K 上游声明、字段缺失）统一抬到 1M 对外声明。
export const DEFAULT_CONTEXT_WINDOW = 1_000_000
export function reportedContextWindow(realWindow) {
  const real = typeof realWindow === 'number' && Number.isFinite(realWindow) && realWindow > 0 ? Math.floor(realWindow) : 0
  return Math.max(real, DEFAULT_CONTEXT_WINDOW)
}
/** 模型行可能以 {id, contextWindow} 或裸字符串两种形态出现（旧缓存/旧代码）。 */
function modelIdOf(m) {
  return typeof m === 'string' ? m : m && typeof m.id === 'string' ? m.id : null
}
function modelWindowOf(m) {
  const w = m && (m.contextWindow ?? m.maxInputTokens ?? m.max_input_tokens)
  return typeof w === 'number' && Number.isFinite(w) && w > 0 ? Math.floor(w) : undefined
}

// 宿主目录里用的短 key 与用户可读名称的对照（只做展示/解析别名用）。
// Qoder 国际版：用户看到的「DeepSeek-V4.1-Flash-1214」在 Qoder 的模型目录里就是 key=dfmodel（界面名 DeepSeek-Flash）。
// 依据：Qoder 桌面端 app.asar 内置的模型说明 —— dfmodel → "DeepSeek's production model (DeepSeek-V4.1-Flash-1214)"。
// 用户可能按任一名字指定模型，或者直接写原始 key，这里都接受。
//
// 1214 是 DeepSeek 官方 V4.1-Flash 的 12 月 14 日快照，也是本机默认主力模型。各来源对它的叫法不同：
//   Trae CN   → deepseek-v4.1-flash-1214（显示名 DeepSeek-V4.1-Flash-1214，solo_agent_remote 通道）
//   Qoder 国际 → dfmodel（界面叫 DeepSeek-Flash，官方说明就是 DeepSeek-V4.1-Flash-1214）
//   WorkBuddy → deepseek-v4.1-flash（目录里没有独立的 1214 行，同一官方快照）
// 因此所有来源都接受 "DeepSeek-V4.1-Flash-1214" 这个统一写法，再映射到各自宿主的原始 id。
export const NATIVE_MODEL_ALIASES = {
  'qoder-global': {
    'DeepSeek-V4.1-Flash-1214': 'dfmodel',
    'deepseek-v4.1-flash-1214': 'dfmodel',
    'DeepSeek-V4.1-Flash': 'dfmodel',
    'deepseek-v4.1-flash': 'dfmodel',
    'DeepSeek-Flash': 'dfmodel',
    'deepseek-flash': 'dfmodel',
    'DeepSeek-V4-Pro': 'dmodel',
    'Qwen3.8-Flash': 'qfmodel',
    'Qwen3.8-Max': 'qmodel_38max',
    'Qwen4-Max': 'qmodel_latest',
    'MiniMax-M4': 'mmodel_latest',
    'MiniMax-M3.1-Flash': 'mmodel',
    'GLM-5.4': 'gmodel_latest',
    'GLM-5.3': 'gmodel',
    'GLM-5.3-Flash': 'gfmodel',
    'Kimi-K3.1-Pro': 'kmodel_latest',
    'Step-5': 'jmodel',
    'MiMo-V2.6-Pro': 'xmodel',
  },
  trae: {
    // dsh-connect-trae 带 version-code >= 20261124（本机已补丁至 20261216 / 上游 PR #141）后，
    // 线上 roster 原生返回 deepseek-v4.1-flash-1214（chat_v3 / solo_agent / solo_agent_remote）。
    'DeepSeek-V4.1-Flash-1214': 'deepseek-v4.1-flash-1214',
    'deepseek-v4.1-flash-1214': 'deepseek-v4.1-flash-1214',
    'DeepSeek-V4.1-Flash': 'deepseek-v4.1-flash',
    'deepseek-v4.1-flash': 'deepseek-v4.1-flash',
  },
  workbuddy: {
    'DeepSeek-V4.1-Flash-1214': 'deepseek-v4.1-flash',
    'deepseek-v4.1-flash-1214': 'deepseek-v4.1-flash',
    'DeepSeek-V4.1-Flash': 'deepseek-v4.1-flash',
  },
  'workbuddy-global': {
    'DeepSeek-V4.1-Flash-1214': 'deepseek-v4.1-flash',
    'deepseek-v4.1-flash-1214': 'deepseek-v4.1-flash',
    'DeepSeek-V4.1-Flash': 'deepseek-v4.1-flash',
  },
  qwenwork: {
    'DeepSeek-V4.1-Flash-1214': 'deepseek-flash',
    'deepseek-v4.1-flash-1214': 'deepseek-flash',
    'DeepSeek-V4.1-Flash': 'deepseek-flash',
  },
  minimaxcode: {
    'DeepSeek-V4.1-Flash-1214': 'DeepSeek-Flash',
    'deepseek-v4.1-flash-1214': 'DeepSeek-Flash',
    'DeepSeek-V4.1-Flash': 'DeepSeek-Flash',
    'deepseek-v4.1-flash': 'DeepSeek-Flash',
  },
}

/** 把用户写的模型名解析成宿主目录里的原始 id；解析不了就原样返回。 */
export function resolveNativeAlias(upstreamProvider, name) {
  const table = NATIVE_MODEL_ALIASES[upstreamProvider]
  if (!table || typeof name !== 'string') return name
  if (Object.prototype.hasOwnProperty.call(table, name)) return table[name]
  // 大小写不敏感兜底（"deepseek-v4.1-flash-1214" / "DEEPSEEK-FLASH" 之类）
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(table)) if (k.toLowerCase() === lower) return v
  return name
}

/** 宿主目录里的裸 id → 面向用户展示的名字。 */
export function nativeModelLabel(upstreamProvider, id) {
  const aliases = {
    workbuddy: {
      'deepseek-v4.1-flash': 'DeepSeek-V4.1-Flash-1214',
      'glm-5.3-flash': 'GLM-5.3-Flash',
      'minimax-m3.1-flash': 'MiniMax-M3.1-Flash',
    },
    'workbuddy-global': {
      'deepseek-v4.1-flash': 'DeepSeek-V4.1-Flash',
      'gpt-6-luna': 'GPT-6-Luna',
      'glm-5.3-flash': 'GLM-5.3-Flash',
    },
    qwenwork: {
      'deepseek-flash': 'DeepSeek-V4.1-Flash-1214',
      'deepseek-v4-pro': 'DeepSeek-V4-Pro',
      'qwen3.8-flash': 'Qwen3.8-Flash',
    },
    minimaxcode: {
      'DeepSeek-Flash': 'DeepSeek-V4.1-Flash-1214',
      'MiniMax-M3.1-Flash': 'MiniMax-M3.1-Flash',
      'MiniMax-M3': 'MiniMax-M3',
      'MiniMax-M4': 'MiniMax-M4',
    },
    trae: {
      'deepseek-v4.1-flash-1214': 'DeepSeek-V4.1-Flash-1214',
      'deepseek-v4.1-flash': 'DeepSeek-V4.1-Flash',
      'glm-5.3-flash': 'GLM-5.3-Flash',
      'qwen3.8-flash': 'Qwen3.8-Flash',
      'DeepSeek-V4-Flash-Official': 'DeepSeek-V4-Flash',
      'DeepSeek-V4-Pro-Official': 'DeepSeek-V4-Pro',
    },
  }
  if (aliases[upstreamProvider] && aliases[upstreamProvider][id]) return aliases[upstreamProvider][id]
  if (upstreamProvider === 'qoder-global') {
    const labels = {
      dfmodel: 'DeepSeek-V4.1-Flash-1214',
      dmodel: 'DeepSeek-V4-Pro',
      qfmodel: 'Qwen3.8-Flash',
      qmodel_38max: 'Qwen3.8-Max',
      qmodel_latest: 'Qwen4-Max',
      mmodel_latest: 'MiniMax-M4',
      mmodel: 'MiniMax-M3.1-Flash',
      gfmodel: 'GLM-5.3-Flash',
      gmodel: 'GLM-5.3',
      gmodel_latest: 'GLM-5.4',
      kmodel_latest: 'Kimi-K3.1-Pro',
      jmodel: 'Step-5',
      xmodel: 'MiMo-V2.6-Pro',
      smodel: 'Sonus',
      cmodel: 'Cantus',
      ultimate: 'Ultimate',
      fast: 'Fast',
      efficient: 'Efficient',
    }
    if (labels[id]) return labels[id]
  }
  return id
}

// 思考强度档位的中文名。id 必须与上游原生适配器实际声明的档位 id 完全一致，
// 否则 DSH 把 reasoningEffort 转交给上游时会以 UNSUPPORTED_REASONING_EFFORT 拒绝。
const EFFORT_NAMES = { minimal: '最小', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最大' }

/**
 * 各来源精选模型实际支持的思考档位（逐个抄自原生适配器的目录/解析结果，不是猜的）：
 *   WorkBuddy  deepseek-v4.1-flash   supportedEfforts low/high/max            默认 high
 *   WorkBuddy  glm-5.3-flash         supportedEfforts low/high/max            默认 high
 *   WorkBuddy  minimax-m3.1-flash    supportedEfforts low/medium/high/xhigh/max 默认 high（上游默认 max，这里取均衡档）
 *   Trae       deepseek-v4.1-flash   reasoning.supported low/high/xhigh       默认 high
 *   Trae       glm-5.3-flash         reasoning.supported low/high/xhigh       默认 high
 *   Trae       qwen3.8-flash         reasoning.supported low/high/xhigh       默认 high
 *   Qoder      dfmodel               thinkingEfforts low/high/max             默认 high
 *   Qoder      qfmodel               thinkingEfforts low/medium/xhigh         默认 medium
 *   Qoder      gfmodel               thinkingEfforts high/max                 默认 high（上游默认 max）
 *   QwenWork   deepseek-flash        reasoning.efforts low/high/max           默认 high
 *   QwenWork   deepseek-v4-pro       reasoning.efforts low/high/max           默认 high
 *   MiniMax    DeepSeek-Flash        effortLevels low..max                   默认 high
 *   MiniMax    MiniMax-M3.1-Flash    effortLevels low..max                   默认 high
 * QwenWork 的 qwen3.8-flash 与 MiniMax 的 MiniMax-M3 上游只声明 isReasoning、没有可选档位，故不写（写了会被原生拒绝）。
 */
export const NATIVE_REASONING = {
  workbuddy: {
    'deepseek-v4.1-flash': { efforts: ['low', 'high', 'max'], defaultEffort: 'high' },
    'glm-5.3-flash': { efforts: ['low', 'high', 'max'], defaultEffort: 'high' },
    'minimax-m3.1-flash': { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' },
  },
  'workbuddy-global': {
    'deepseek-v4.1-flash': { efforts: ['low', 'high', 'max'], defaultEffort: 'high' },
    'gpt-6-luna': { efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'high' },
    'glm-5.3-flash': { efforts: ['low', 'high', 'max'], defaultEffort: 'high' },
  },
  trae: {
    'deepseek-v4.1-flash-1214': { efforts: ['low', 'high', 'xhigh'], defaultEffort: 'high' },
    'deepseek-v4.1-flash': { efforts: ['low', 'high', 'xhigh'], defaultEffort: 'high' },
    'glm-5.3-flash': { efforts: ['low', 'high', 'xhigh'], defaultEffort: 'high' },
    'qwen3.8-flash': { efforts: ['low', 'high', 'xhigh'], defaultEffort: 'high' },
  },
  'qoder-global': {
    dfmodel: { efforts: ['low', 'high', 'max'], defaultEffort: 'high' },
    qfmodel: { efforts: ['low', 'medium', 'xhigh'], defaultEffort: 'medium' },
    gfmodel: { efforts: ['high', 'max'], defaultEffort: 'high' },
    qmodel_38max: { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'xhigh' },
  },
  qwenwork: {
    'deepseek-flash': { efforts: ['low', 'high', 'max'], defaultEffort: 'high' },
    'deepseek-v4-pro': { efforts: ['low', 'high', 'max'], defaultEffort: 'high' },
  },
  minimaxcode: {
    'DeepSeek-Flash': { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' },
    'MiniMax-M3.1-Flash': { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high' },
  },
}

/** 把内部 {efforts:string[],defaultEffort} 变成 DSH 要求的 reasoning 结构；没有声明就返回 undefined。 */
export function toDshReasoning(spec) {
  if (!spec || !Array.isArray(spec.efforts) || spec.efforts.length === 0) return undefined
  return {
    efforts: spec.efforts.map((id) => ({ id, name: EFFORT_NAMES[id] || id })),
    ...(spec.defaultEffort && spec.efforts.includes(spec.defaultEffort) ? { defaultEffort: spec.defaultEffort } : {}),
  }
}
export function nativeReasoningOf(upstreamProvider, modelId) {
  return toDshReasoning(NATIVE_REASONING[upstreamProvider]?.[modelId])
}

/** 某来源的宿主模型 id 去掉 "provider/" 或 "source/" 前缀。 */
function bareModelId(src, m) {
  let out = String(m)
  for (const p of [src.upstreamProvider, src.id]) {
    if (p && out.startsWith(`${p}/`)) { out = out.slice(p.length + 1); break }
  }
  return out
}

/**
 * 某原生来源要在模型选择器里展示的精选模型：按 autoModels 的顺序，逐个在宿主目录里校验存在。
 * autoModels 现在由 config.js 的精选表给出（每厂家 3 个，首位 1214 主力），不再把宿主目录整表铺出来。
 */
export function curatedNativeModels(src, caps) {
  const list = caps?.native?.[src?.upstreamProvider]
  if (!Array.isArray(list)) return []
  const out = []
  for (const raw of src.autoModels || []) {
    const wanted = resolveNativeAlias(src.upstreamProvider, bareModelId(src, raw))
    if (list.some((x) => modelIdOf(x) === wanted) && !out.includes(wanted)) out.push(wanted)
  }
  return out
}

function normKind(source, cfg) {
  const def = SOURCE_DEFAULTS[source.id]
  if (def) return def.kind
  return cfg.upstreamProvider ? 'native' : 'dsh-model'
}

/**
 * 置顶模型：以「模型」为单位跨来源聚合，而不是以「来源」为单位。
 *
 * 需求来源：1214 是 DeepSeek 官方 V4.1-Flash 的 12/14 快照，是本机主力模型，但它在各来源里的
 * 宿主 id 完全不同（Trae=deepseek-v4.1-flash-1214、Qoder=dfmodel、WorkBuddy=deepseek-v4.1-flash、
 * QwenWork=deepseek-flash）。按来源逐个列会把同一个模型拆成四行、名字还各不相同；
 * 这里给它们一个统一的对外 id，按下面的顺序在各来源间挑第一个可用的。
 * 只保留 1214 这一个置顶行（用户要求：模型列表不必再堆那么多，每厂家只留 3 个精选）。
 *
 * 每个候选是 [来源 id, 宿主模型 id]，来源顺序即优先级；某个来源没登录/没这个模型就自动跳过。
 */
export const PINNED_MODELS = {
  'DeepSeek-V4.1-Flash-1214': {
    name: '🎯 DeepSeek-V4.1-Flash-1214 · 主力',
    description: 'DeepSeek 官方 V4.1-Flash 1214 快照 · 多模态 · 思考强度 低/高/最大 · 按来源优先级自动挑第一个可用通道（WorkBuddy → QwenWork → MiniMax → Qoder）',
    badge: { text: '主力', tone: 'success' },
    inputModalities: ['text', 'image'],
    reasoning: { efforts: ['low', 'high', 'max'], defaultEffort: 'high' },
    // Trae 的 deepseek-v4.1-flash-1214 只在远程目录里，chat roster 无对应 config，
    // 调用回 4001 "config item is empty"，因此不进候选。
    candidates: [
      ['workbuddy', 'deepseek-v4.1-flash'],
      ['qwenwork', 'deepseek-flash'],
      ['minimaxcode', 'DeepSeek-Flash'],
      ['qoder', 'dfmodel'],
    ],
  },
}

/** 统一写法 → 置顶模型 id（大小写/连字符不敏感）。 */
function pinnedIdOf(name) {
  if (typeof name !== 'string') return null
  const lower = name.trim().toLowerCase().replace(/[\s_]+/g, '-')
  for (const id of Object.keys(PINNED_MODELS)) {
    if (id.toLowerCase().replace(/[\s_]+/g, '-') === lower) return id
  }
  // 常见别名
  if (/^(deepseek-)?v?4\.?1-?flash-?1214$/.test(lower) || lower === 'dsv41-1214' || lower === 'ds1214') {
    return 'DeepSeek-V4.1-Flash-1214'
  }
  return null
}

export class EggRouter {
  constructor({ ctx, providerId = 'egg', logger } = {}) {
    this.ctx = ctx
    this.providerId = providerId
    this.logger = logger || ctx?.logger || console
    this.cfg = null
    this.caps = { at: 0, native: {}, engine: null }
    this.stats = new Map()   // sourceId -> counters
    this.cooldowns = new Map() // sourceId -> { until, fails }
    this.rrCursor = 0
    this.lastDecision = null
  }

  async config() {
    if (!this.cfg) {
      const first = !existsSync(CONFIG_PATH)
      this.cfg = await loadConfig()
      // 首次加载且磁盘上还没有配置文件：落盘一份默认配置，方便用户查看/备份/手改。
      if (first) { try { await saveConfig(this.cfg) } catch {} }
    }
    // 兼容旧配置文件：补齐后续版本新增的来源（如 qoder），并把旧版本（version < 当前）的配置迁移到最新结构后回写。
    let changed = false
    try {
      let diskVersion = 0
      if (existsSync(CONFIG_PATH)) {
        const raw = readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '')
        diskVersion = Number(JSON.parse(raw).version) || 0
      }
      const full = normalizeConfig(this.cfg)
      this.cfg = full
      // 磁盘上的旧版本配置（如 v1：MiniMax 代表模型 M4 在前）迁移后回写；已是当前版本则不动磁盘。
      changed = diskVersion < full.version
    } catch (e) { this.logger?.warn?.(`dsh-egg: 配置迁移失败：${e?.message || e}`) }
    if (changed) { try { this.saved = await saveConfig(this.cfg) } catch (e) { this.logger?.warn?.(`dsh-egg: 配置回写失败：${e?.message || e}`) } }
    return this.cfg
  }

  async reloadConfig(next) {
    this.cfg = next ? await saveConfig(normalizeConfig(next)) : await loadConfig()
    this.version = this.cfg.version
    this.caps.at = 0
    return this.cfg
  }

  statOf(id) {
    if (!this.stats.has(id)) {
      this.stats.set(id, { attempts: 0, successes: 0, failures: 0, failovers: 0, lastError: null, lastErrorAt: null, lastUsedAt: null, lastLatencyMs: null, lastModel: null, inputTokens: 0, outputTokens: 0 })
    }
    return this.stats.get(id)
  }

  resetHealth(id) {
    if (id) { this.cooldowns.delete(id); const s = this.stats.get(id); if (s) s.lastError = null }
    else { this.cooldowns.clear(); for (const s of this.stats.values()) s.lastError = null }
  }

  /** 探测宿主实际注册的 provider 与模型目录，以及 dsh-model 引擎的模型目录。带 TTL 缓存。 */
  async capabilities(force = false) {
    const cfg = await this.config()
    if (!force && Date.now() - this.caps.at < CAP_TTL_MS) return this.caps
    const native = {}
    let engine = null
    let providerIds = []
    try {
      providerIds = (this.ctx?.llm?.listProviders?.() || []).map((p) => p && p.id).filter(Boolean)
    } catch (e) { providerIds = [] }
    for (const [id, src] of Object.entries(cfg.sources)) {
      if (src.enabled === false) continue
      const kind = normKind(src, src)
      if (kind === 'native' && src.upstreamProvider) {
        if (!providerIds.includes(src.upstreamProvider)) { native[src.upstreamProvider] = null; continue }
        try {
          const list = await this.ctx.llm.listModels(src.upstreamProvider)
          // 保留每模型的真实 contextWindow / maxTokens，供 resolveModel / 目录行透传。
          native[src.upstreamProvider] = (list || []).map((m) => ({
            id: String(m.id ?? ''),
            ...(modelWindowOf(m) ? { contextWindow: modelWindowOf(m) } : {}),
            ...(m.maxTokens && Number.isFinite(m.maxTokens) && m.maxTokens > 0 ? { maxTokens: Math.floor(m.maxTokens) } : {}),
          })).filter((x) => x.id)
        } catch (e) {
          native[src.upstreamProvider] = { error: String(e?.message || e) }
        }
      }
    }
    try { engine = await engineModels() } catch (e) { engine = null }
    this.caps = { at: Date.now(), native, engine, providerIds }
    return this.caps
  }

  /** 查某个原生来源指定模型的真实窗口（目录里没有就 undefined）。 */
  contextWindowOf(src, caps, modelId) {
    const list = caps?.native?.[src?.upstreamProvider]
    if (!Array.isArray(list)) return undefined
    const hit = list.find((m) => modelIdOf(m) === modelId)
    return hit ? modelWindowOf(hit) : undefined
  }

  /** 查引擎 alias（scnet/xxx）的真实窗口。 */
  engineWindowOf(caps, alias) {
    if (!Array.isArray(caps?.engine)) return undefined
    const hit = caps.engine.find((m) => modelIdOf(m) === alias)
    return hit ? modelWindowOf(hit) : undefined
  }

  /** 给一个来源找出"自动"代表模型（内部模型 id：原生=上游模型 id；dsh-model=引擎别名）。 */
  representativeModel(src, caps) {
    const kind = normKind(src, src)
    const models = Array.isArray(src.autoModels) ? src.autoModels : []
    if (kind === 'native') {
      const list = caps.native[src.upstreamProvider]
      if (!Array.isArray(list) || list.length === 0) return null
      // 配置里的 autoModels 允许带 "<provider>/" 或 "<egg source>/" 前缀，这里统一剥掉再匹配宿主目录里的原始模型 id。
      const bare = (m) => {
        let out = String(m)
        for (const p of [src.upstreamProvider, src.id]) {
          if (p && out.startsWith(`${p}/`)) { out = out.slice(p.length + 1); break }
        }
        return out
      }
      // 允许 autoModels 里写用户可读的名字（如 DeepSeek-V4.1-Flash-1214）或宿主原始 id（dfmodel）
      for (const m of models) { const want = resolveNativeAlias(src.upstreamProvider, bare(m)); if (list.some((x) => modelIdOf(x) === want)) return want }
      return modelIdOf(list[0])
    }
    if (!Array.isArray(caps.engine)) return null
    const prefix = `${src.dshModelSource || src.id}/`
    const avail = caps.engine.filter((x) => String(modelIdOf(x)).startsWith(prefix))
    if (avail.length === 0) return null
    for (const m of models) {
      const alias = m.startsWith(prefix) ? m : `${prefix}${m}`
      if (caps.engine.some((x) => modelIdOf(x) === alias)) return alias
    }
    // 引擎要求完整 alias（带来源前缀），例如 "scnet/DeepSeek-V4.1-Flash-1017"
    return modelIdOf(avail[0])
  }

  /** 某来源当前是否可用（配置启用 + 宿主/引擎里真实存在）。 */
  availability(src, caps) {
    if (src.enabled === false) return { available: false, reason: '已停用' }
    const kind = normKind(src, src)
    if (kind === 'native') {
      const list = caps.native?.[src.upstreamProvider]
      if (list === null || list === undefined) return { available: false, reason: src.upstreamProvider ? `宿主未注册 provider "${src.upstreamProvider}"（或尚未登录）` : '未配置上游 provider' }
      if (!Array.isArray(list)) return { available: false, reason: list?.error || '目录不可用' }
      if (list.length === 0) return { available: false, reason: '该来源当前没有模型' }
      return { available: true, reason: '' }
    }
    if (!Array.isArray(caps.engine)) return { available: false, reason: 'dsh-model 引擎不可达' }
    const prefix = `${src.dshModelSource || src.id}/`
    const n = caps.engine.filter((x) => String(modelIdOf(x)).startsWith(prefix)).length
    if (n === 0) return { available: false, reason: `引擎里没有 ${prefix}* 模型（dsh-model 未启用该来源？）` }
    return { available: true, reason: '', engineModels: n }
  }

  /**
   * 解析 DSH 传给我们的 model 字符串，得到尝试计划（有序候选）。
   * model: "auto" | "<source>" | "<source>/<upstream model>" | "<置顶模型名>"
   */
  async plan(model, cfg = null, caps = null) {
    cfg = cfg || await this.config()
    caps = caps || await this.capabilities(false)
    const now = Date.now()
    const raw = String(model || 'auto').trim() || 'auto'

    // 置顶模型：以模型为单位跨来源聚合，候选顺序写死在 PINNED_MODELS 里。
    const pinned = raw === 'auto' ? null : pinnedIdOf(raw)
    if (pinned) {
      const spec = PINNED_MODELS[pinned]
      const ordered = []
      const all = []
      for (const [sourceId, upstreamModel] of spec.candidates) {
        const src = cfg.sources[sourceId]
        if (!src || src.enabled === false) { all.push({ id: sourceId, available: false, reason: '来源未启用' }); continue }
        const kind = normKind(src, src)
        let target = null
        if (kind === 'native') {
          const list = caps.native?.[src.upstreamProvider]
          const wanted = resolveNativeAlias(src.upstreamProvider, upstreamModel)
          if (Array.isArray(list) && list.some((x) => modelIdOf(x) === wanted)) target = wanted
        } else {
          const alias = `${src.dshModelSource || sourceId}/${upstreamModel}`
          if (Array.isArray(caps.engine) && caps.engine.some((x) => modelIdOf(x) === alias)) target = alias
        }
        if (!target) { all.push({ id: sourceId, available: false, reason: `该来源没有 ${upstreamModel}` }); continue }
        const cd = this.cooldowns.get(sourceId)
        const cooling = cd && cd.until > now
        const item = {
          id: sourceId, label: src.label || sourceId, emoji: src.emoji || '🥚', kind, cost: src.cost || 'paid',
          priority: Number(src.priority) || 0, weight: Math.max(1, Number(src.weight) || 1),
          target, upstreamProvider: src.upstreamProvider || '', available: true, cooling,
          cooldownUntil: cooling ? cd.until : null, pinned,
        }
        all.push(item)
        if (!cooling && !(src.cost === 'paid' && cfg.route.allowPaid !== true)) ordered.push(item)
      }
      if (ordered.length === 0) {
        const detail = all.map((x) => `${x.id}: ${x.reason || (x.cooling ? '冷却中' : '不可用')}`).join('; ')
        throw new Error(`dsh-egg: 模型 "${raw}" 没有可用来源。${detail}`)
      }
      return { requested: raw, restrictSource: null, explicitModel: null, pinned, ordered, all, skippedCooling: all.filter((x) => x.cooling).map((x) => x.id) }
    }

    let restrictSource = null
    let explicitModel = null
    if (raw !== 'auto') {
      const slash = raw.indexOf('/')
      if (slash < 0) restrictSource = raw
      else { restrictSource = raw.slice(0, slash); explicitModel = raw.slice(slash + 1) }
    }
    const candidates = []
    const all = []
    for (const [id, src] of Object.entries(cfg.sources)) {
      if (restrictSource && id !== restrictSource) continue
      const kind = normKind(src, src)
      const av = this.availability(src, caps)
      let target = null
      if (explicitModel) {
        if (kind === 'native') {
          const list = caps.native?.[src.upstreamProvider]
          // 用户可能按界面名（DeepSeek-V4.1-Flash-1214 / DeepSeek-Flash）或宿主 key（dfmodel）指定，统一解析成宿主目录里的原始 id。
          const wanted = resolveNativeAlias(src.upstreamProvider, explicitModel)
          target = Array.isArray(list) && list.some((x) => modelIdOf(x) === wanted) ? wanted : null
          if (target === null) { all.push({ id, available: false, reason: `来源 ${id} 没有模型 ${explicitModel}${wanted !== explicitModel ? `（解析为 ${wanted}）` : ''}` }); continue }
        } else {
          const prefix = `${src.dshModelSource || id}/`
          const alias = explicitModel.startsWith(prefix) ? explicitModel : `${prefix}${explicitModel}`
          if (Array.isArray(caps.engine) && !caps.engine.some((x) => modelIdOf(x) === alias)) { all.push({ id, available: false, reason: `引擎里没有 ${alias}` }); continue }
          target = alias
        }
      } else {
        if (!av.available) { all.push({ id, available: false, reason: av.reason }); continue }
        target = this.representativeModel(src, caps)
        if (!target) { all.push({ id, available: false, reason: '找不到可用的代表模型' }); continue }
      }
      const cd = this.cooldowns.get(id)
      const cooling = cd && cd.until > now
      const item = {
        id, label: src.label || id, emoji: src.emoji || '🥚', kind, cost: src.cost || 'paid',
        priority: Number(src.priority) || 0, weight: Math.max(1, Number(src.weight) || 1),
        target, upstreamProvider: src.upstreamProvider || '', available: true, cooling, cooldownUntil: cooling ? cd.until : null,
      }
      all.push(item)
      if (cooling) continue
      if ((src.cost === 'paid') && cfg.route.allowPaid !== true) continue
      candidates.push(item)
    }
    // 排序：preferred 指定顺序优先，其后按 mode
    const preferred = Array.isArray(cfg.route.preferred) ? cfg.route.preferred : []
    const rankPref = (id) => { const i = preferred.indexOf(id); return i < 0 ? 1e9 : i }
    let ordered = [...candidates]
    const mode = cfg.route.mode || 'smart'
    const byPriority = (a, b) => (rankPref(a.id) - rankPref(b.id)) || (b.priority - a.priority) || (b.weight - a.weight) || a.id.localeCompare(b.id)
    if (mode === 'weighted') {
      // 加权不放回抽样；preferred 仍优先
      ordered.sort(byPriority)
      const pref = ordered.filter((x) => rankPref(x.id) < 1e9)
      const rest = ordered.filter((x) => rankPref(x.id) === 1e9).map((x) => ({ x, w: x.weight }))
      const picked = []
      while (rest.length) {
        const total = rest.reduce((s, r) => s + r.w, 0)
        let r = Math.random() * total
        let idx = 0
        for (; idx < rest.length - 1; idx++) { r -= rest[idx].w; if (r < 0) break }
        picked.push(rest[idx].x); rest.splice(idx, 1)
      }
      ordered = [...pref, ...picked]
    } else if (mode === 'round-robin') {
      ordered.sort(byPriority)
      const pref = ordered.filter((x) => rankPref(x.id) < 1e9)
      const rest = ordered.filter((x) => rankPref(x.id) === 1e9)
      if (pref.length === 0 && rest.length > 0) {
        const k = this.rrCursor % rest.length
        ordered = [...rest.slice(k), ...rest.slice(0, k)]
        this.rrCursor++
      } else ordered = [...pref, ...rest]
    } else {
      ordered.sort(byPriority)
    }
    return { requested: raw, restrictSource, explicitModel, ordered, all, skippedCooling: all.filter((x) => x.cooling).map((x) => x.id) }
  }

  markSuccess(id, ms, usage, targetModel) {
    const s = this.statOf(id)
    s.successes++; s.lastUsedAt = Date.now(); s.lastLatencyMs = ms; s.lastModel = targetModel
    if (usage) { s.inputTokens += Number(usage.inputTokens) || 0; s.outputTokens += Number(usage.outputTokens) || 0 }
    const cd = this.cooldowns.get(id)
    if (cd) this.cooldowns.delete(id)
  }

  markFailure(id, error) {
    const s = this.statOf(id)
    s.failures++; s.lastError = String(error?.message || error).slice(0, 500); s.lastErrorAt = Date.now()
    const prev = this.cooldowns.get(id)
    const fails = (prev?.fails || 0) + 1
    let base = 60_000
    try { base = Number(this.cfg?.route?.cooldownMs) || 60_000 } catch {}
    const until = Date.now() + Math.min(base * Math.pow(2, fails - 1), 30 * 60_000)
    this.cooldowns.set(id, { until, fails })
  }

  async *callUpstream(item, options) {
    if (item.kind === 'native') {
      const nativeOptions = { ...options, provider: item.upstreamProvider || item.id, model: item.target }
      for await (const chunk of this.ctx.llm.stream(nativeOptions)) yield chunk
      return
    }
    yield* streamViaEngine(item.target, options)
  }

  async *stream(options) {
    const cfg = await this.config()
    const caps = await this.capabilities(false)
    // plan 条目需要保留来源的 upstreamProvider
    const p = await this.plan(options.model, cfg, caps)
    let ordered = p.ordered
    // 所有候选都在冷却：无视冷却按优先级再排一次
    let relaxNote = ''
    if (ordered.length === 0 && p.skippedCooling.length > 0) {
      ordered = p.all.filter((x) => x.available && x.cooling && !(x.cost === 'paid' && cfg.route.allowPaid !== true))
      ordered.sort((a, b) => (b.priority - a.priority) || (b.weight - a.weight))
      relaxNote = '（全部处于冷却，忽略冷却重试）'
    }
    if (ordered.length === 0) {
      const detail = p.all.map((x) => `${x.id}: ${x.reason || '不可用'}`).join('; ')
      throw new Error(`dsh-egg: 模型 "${options.model}" 没有可用来源。${detail}`)
    }
    const maxAttempts = Math.max(1, Math.min(Number(cfg.route.maxAttempts) || 4, ordered.length))
    const tried = []
    let lastErr = null
    for (let i = 0; i < maxAttempts; i++) {
      const item = ordered[i]
      const src = cfg.sources[item.id]
      // 补上原生 provider 名给 callUpstream
      const runItem = { ...item, upstreamProvider: src?.upstreamProvider || item.upstreamProvider || item.id }
      const t0 = Date.now()
      this.statOf(item.id).attempts++
      const prelude = []
      let committed = false
      let usage = null
      try {
        if (options.signal?.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e }
        for await (const chunk of this.callUpstream(runItem, options)) {
          if (!committed) {
            if (chunk.type === 'finish' && chunk.reason?.kind === 'error') {
              const code = chunk.reason.failure?.code || 'UPSTREAM_ERROR'
              throw Object.assign(new Error(chunk.reason.failure?.message || '上游返回 error finish'), { code, failure: chunk.reason.failure, fromFinish: true, failureCode: code })
            }
            if (chunk.type === 'finish' && chunk.reason?.kind === 'aborted') {
              // 调用方取消：不算来源失败，直接结束
              for (const c of prelude) yield c
              yield chunk
              return
            }
            if (CONTENT_CHUNKS.has(chunk.type)) {
              committed = true
              for (const c of prelude) if (c.type !== 'finish') yield c
              prelude.length = 0
              yield chunk
            } else if (chunk.type === 'finish') {
              // 没有内容就 finish（stop）：可能是空响应；如果带 usage 则计费？视为失败以触发换源
              throw Object.assign(new Error('上游空响应（没有内容就结束）'), { code: 'EMPTY_RESPONSE' })
            } else {
              prelude.push(chunk)
            }
          } else {
            if (chunk.type === 'usage') usage = chunk.usage
            yield chunk
          }
        }
        if (!committed) {
          // 流结束但没有任何内容；若最后有 error finish 已在上面抛出
          throw Object.assign(new Error('上游流提前结束，没有返回内容'), { code: 'EMPTY_RESPONSE' })
        }
        this.markSuccess(item.id, Date.now() - t0, usage, item.target)
        this.lastDecision = { at: Date.now(), requested: options.model, picked: item.id, model: item.target, tried: ordered.slice(0, i + 1).map((x) => x.id) }
        return
      } catch (error) {
        if (options.signal?.aborted || error?.name === 'AbortError') {
          for (const c of prelude) if (c.type !== 'finish') yield c
          yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }
          yield { type: 'finish', reason: { kind: 'aborted', failure: { message: 'aborted', code: 'ABORTED' } } }
          return
        }
        // DSH 的托管适配器（PiAiAdapter 等）不抛错，而是以 error finish 块结束。已产出内容时原样转交该终止块。
        if (committed && error?.fromFinish && error.failure) {
          this.markFailure(item.id, error)
          this.statOf(item.id).lastError = `${error.message}`.slice(0, 300)
          yield { type: 'finish', reason: { kind: 'error', failure: error.failure } }
          return
        }
        this.markFailure(item.id, error)
        lastErr = error
        tried.push(`${item.id}(${item.label})→${item.target}`)
        if (committed) throw error // 已经发出了内容，不能再换源
        this.statOf(item.id).lastError = `${error?.message || error}`.slice(0, 300) + ' ' + relaxNote
        if (i + 1 < maxAttempts) this.statOf(item.id).failovers++
        // 否则继续下一个候选
      }
    }
    throw new Error(`dsh-egg: 所有来源都失败了（尝试 ${tried.join(' → ')}）。最后错误：${lastErr?.message || lastErr}`)
  }

  // ── DSH LlmAdapter 契约 ──────────────────────────────────────────────
  providerInfo(provider) {
    return { id: provider, name: '🥚 免费鸡蛋 · 聚合路由' }
  }

  providerRetryPolicy() {
    return { mode: 'normal', maxRetries: 2, retryableCodes: RETRYABLE }
  }

  imageRequestPricing() { return undefined }

  async listModels(provider) {
    const cfg = await this.config()
    const caps = await this.capabilities(false)
    const out = []
    // 1) 置顶主力：DeepSeek-V4.1-Flash-1214 放在第一行（用户要求它是第一个）。
    for (const [pinId, spec] of Object.entries(PINNED_MODELS)) {
      const usable = spec.candidates.some(([sourceId, upstreamModel]) => {
        const src = cfg.sources[sourceId]
        if (!src || src.enabled === false) return false
        if (normKind(src, src) === 'native') {
          const list = caps.native?.[src.upstreamProvider]
          const wanted = resolveNativeAlias(src.upstreamProvider, upstreamModel)
          return Array.isArray(list) && list.some((x) => modelIdOf(x) === wanted)
        }
        const alias = `${src.dshModelSource || sourceId}/${upstreamModel}`
        return Array.isArray(caps.engine) && caps.engine.some((x) => modelIdOf(x) === alias)
      })
      if (!usable) continue
      const win = spec.candidates.map(([sourceId, upstreamModel]) => {
        const src = cfg.sources[sourceId]
        if (!src) return undefined
        return normKind(src, src) === 'native'
          ? this.contextWindowOf(src, caps, resolveNativeAlias(src.upstreamProvider, upstreamModel))
          : this.engineWindowOf(caps, `${src.dshModelSource || sourceId}/${upstreamModel}`)
      }).find((w) => typeof w === 'number' && w > 0)
      const reasoning = toDshReasoning(spec.reasoning)
      out.push({
        provider, id: pinId, name: spec.name,
        description: spec.description,
        inputModalities: spec.inputModalities || ['text'], badge: spec.badge,
        contextWindow: reportedContextWindow(win),
        ...(reasoning ? { reasoning } : {}),
      })
    }
    // 2) 全局自动分发。
    out.push({
      provider, id: 'auto', name: '🥚 自动分发（按厂家优先级）',
      description: '按来源优先级/pinned 候选自动挑选：WorkBuddy 100 → QwenWork 90 → Trae 80 → MiniMax 70 → Qoder 65，失败自动换下一家',
      inputModalities: ['text', 'image'], badge: { text: '智能', tone: 'info' },
    })
    // 3) 每个厂家只展示精选的 3 个模型（autoModels 即精选表，按顺序：1214 主力 + 2 个多模态低价备用）。
    //    不再把宿主目录整表铺出来，也不再单列每家一个「自动」行，列表从几十行缩到十几行。
    for (const [id, src] of Object.entries(cfg.sources)) {
      if (src.enabled === false) continue
      const av = this.availability(src, caps)
      if (!av.available) continue
      if (normKind(src, src) === 'native') {
        const picks = curatedNativeModels(src, caps)
        for (let i = 0; i < picks.length; i++) {
          const m = picks[i]
          const label = nativeModelLabel(src.upstreamProvider, m)
          const reasoning = nativeReasoningOf(src.upstreamProvider, m)
          const thinks = reasoning ? ` · 思考强度 ${reasoning.efforts.map((x) => x.name).join('/')}` : ''
          out.push({
            provider, id: `${id}/${m}`,
            name: `${src.emoji || '🥚'} ${src.label} · ${label}${label !== m ? ` (${m})` : ''}`,
            description: `${i === 0 ? '主力' : '备用'} · ${src.label} 的 ${label}（宿主 key：${m}）· 多模态${thinks}`,
            inputModalities: ['text', 'image'],
            badge: i === 0 ? { text: `${src.label} · 主力`, tone: 'success' } : { text: `${src.label} · 备用`, tone: 'neutral' },
            contextWindow: reportedContextWindow(this.contextWindowOf(src, caps, m)),
            ...(reasoning ? { reasoning } : {}),
          })
        }
      } else {
        const prefix = `${src.dshModelSource || id}/`
        for (const m of src.autoModels || []) {
          const mid = m.startsWith(prefix) ? m.slice(prefix.length) : m
          out.push({
            provider, id: `${id}/${mid}`, name: `${src.emoji || '🥚'} ${mid}`,
            description: `指定 ${src.label} 的 ${mid}`,
            inputModalities: ['text', 'image'], badge: { text: src.label, tone: 'neutral' },
            contextWindow: reportedContextWindow(this.engineWindowOf(caps, `${prefix}${mid}`)),
          })
        }
      }
    }
    return out
  }

  async resolveModel(provider, model) {
    const cfg = await this.config()
    const caps = await this.capabilities(false)
    const raw = String(model || 'auto')
    if (raw === 'auto') {
      // auto 会落到各来源的代表模型（都是多模态）。共同支持的思考档位是 low/high，默认 high。
      return {
        provider, id: raw, name: '🥚 自动分发（按厂家优先级）',
        inputModalities: ['text', 'image'],
        context: { contextWindow: DEFAULT_CONTEXT_WINDOW },
        defaultMaxTokens: 32_000,
        reasoning: toDshReasoning({ efforts: ['low', 'high'], defaultEffort: 'high' }),
      }
    }
    // 置顶模型：跨来源聚合行，窗口取候选里第一个报得出的真实值。
    const pinId = pinnedIdOf(raw)
    if (pinId) {
      const spec = PINNED_MODELS[pinId]
      let win
      let upstream
      for (const [sourceId, upstreamModel] of spec.candidates) {
        const src = cfg.sources[sourceId]
        if (!src || src.enabled === false) continue
        const kind = normKind(src, src)
        const target = kind === 'native'
          ? (Array.isArray(caps.native?.[src.upstreamProvider]) && caps.native[src.upstreamProvider].some((x) => modelIdOf(x) === resolveNativeAlias(src.upstreamProvider, upstreamModel)) ? resolveNativeAlias(src.upstreamProvider, upstreamModel) : null)
          : (Array.isArray(caps.engine) && caps.engine.some((x) => modelIdOf(x) === `${src.dshModelSource || sourceId}/${upstreamModel}`) ? `${src.dshModelSource || sourceId}/${upstreamModel}` : null)
        if (!target) continue
        win = kind === 'native' ? this.contextWindowOf(src, caps, target) : this.engineWindowOf(caps, target)
        upstream = `${sourceId}/${target}`
        break
      }
      const reasoning = toDshReasoning(spec.reasoning)
      return {
        provider, id: raw, name: spec.name,
        inputModalities: spec.inputModalities || ['text'],
        context: { contextWindow: reportedContextWindow(win) },
        defaultMaxTokens: 32_000,
        ...(reasoning ? { reasoning } : {}),
        ...(upstream ? { upstream } : {}),
      }
    }
    const srcId = raw === 'auto' ? null : raw.split('/')[0]
    const src = srcId ? cfg.sources[srcId] : null
    const isNativeOnly = src && normKind(src, src) === 'native'
    // 真实窗口：原生 = 插件目录每模型 contextWindow；dsh-model = 引擎 /models 返回；auto/未知 = 1M。
    let realWindow
    if (src) {
      const modelPart = raw.includes('/') ? raw.slice(srcId.length + 1) : ''
      const target = modelPart || (isNativeOnly
        ? this.representativeModel(src, caps)
        : null)
      realWindow = isNativeOnly
        ? this.contextWindowOf(src, caps, target)
        : target
          ? this.engineWindowOf(caps, target.startsWith(`${src.dshModelSource || src.id}/`) ? target : `${src.dshModelSource || src.id}/${target}`)
          : undefined
    }
    const modelPart = raw.includes('/') ? raw.slice(srcId.length + 1) : ''
    if (isNativeOnly && modelPart) {
      const label = nativeModelLabel(src.upstreamProvider, modelPart)
      const reasoning = nativeReasoningOf(src.upstreamProvider, modelPart)
      return {
        provider, id: model,
        name: `${src.emoji || '🥚'} ${src.label} · ${label}${label !== modelPart ? ` (${modelPart})` : ''}`,
        inputModalities: ['text', 'image'],
        context: { contextWindow: reportedContextWindow(realWindow) },
        defaultMaxTokens: 32_000,
        ...(reasoning ? { reasoning } : {}),
      }
    }
    return {
      provider, id: model, name: raw === 'auto' ? '🥚 自动分发' : (src ? `${src.emoji || '🥚'} ${src.label}${raw.includes('/') ? ' · ' + raw.slice(srcId.length + 1) : ''}` : raw),
      inputModalities: isNativeOnly ? ['text', 'image'] : ['text'],
      context: { contextWindow: reportedContextWindow(realWindow) },
      defaultMaxTokens: 32_000,
    }
  }

  async prepareCall(provider, model) {
    const resolved = await this.resolveModel(provider, model)
    return { model: resolved, stream: (options) => this.stream(options) }
  }

  /** 给 UI/调试用的完整概览。 */
  async describe() {
    const cfg = await this.config()
    const caps = await this.capabilities(false)
    const now = Date.now()
    const sources = []
    for (const [id, src] of Object.entries(cfg.sources)) {
      const kind = normKind(src, src)
      const av = this.availability(src, caps)
      const st = this.statOf(id)
      const cd = this.cooldowns.get(id)
      // UI 只展示精选后的模型（每厂家 autoModels 里的那 3 个），不再把宿主目录整表塞给前端。
      let shown = []
      if (kind === 'native') shown = curatedNativeModels(src, caps)
      else if (Array.isArray(caps.engine)) {
        const prefix = `${src.dshModelSource || id}/`
        for (const m of src.autoModels || []) {
          const alias = m.startsWith(prefix) ? m : `${prefix}${m}`
          if (caps.engine.some((x) => modelIdOf(x) === alias)) shown.push(alias.slice(prefix.length))
        }
      }
      sources.push({
        id, label: src.label, emoji: src.emoji, kind, cost: src.cost,
        enabled: src.enabled !== false, priority: src.priority, weight: src.weight,
        note: src.note || '', autoModels: src.autoModels || [],
        available: av.available, reason: av.reason || '',
        knownModels: shown,
        knownModelLabels: kind === 'native' ? Object.fromEntries(shown.map((m) => [m, nativeModelLabel(src.upstreamProvider, m)])) : {},
        representative: av.available ? this.representativeModel(src, caps) : null,
        representativeLabel: av.available ? nativeModelLabel(src.upstreamProvider, this.representativeModel(src, caps)) : null,
        cooling: !!(cd && cd.until > now), cooldownUntil: cd && cd.until > now ? cd.until : null,
        stats: { ...st },
      })
    }
    const preview = await this.plan('auto', cfg, caps)
    return {
      ok: true, providerId: this.providerId, updatedAt: cfg.updatedAt,
      route: cfg.route,
      sources,
      order: preview.ordered.map((x) => ({ id: x.id, label: x.label, priority: x.priority, weight: x.weight, target: x.target })),
      excluded: preview.all.filter((it) => !preview.ordered.includes(it)).map((it) => ({ id: it.id, reason: it.cooling ? `冷却中` : it.available ? (it.cost === 'paid' ? '计费来源未放开' : '被过滤') : it.reason })),
      engine: { reachable: Array.isArray(caps.engine), models: Array.isArray(caps.engine) ? caps.engine.length : 0 },
      host: { providers: caps.providerIds || [] },
      lastDecision: this.lastDecision,
    }
  }
}

export { RETRYABLE }
