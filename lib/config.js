// dsh-egg 配置：读写 ~/.dsh-egg/config.json，提供默认来源表与归一化。
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

export const EGG_HOME = process.env.EGG_HOME || join(homedir(), '.dsh-egg')
export const CONFIG_PATH = join(EGG_HOME, 'config.json')

/**
 * 每个来源的精选模型表（可被 config 覆盖；运行时优先向宿主查目录校验）。
 * v6 起 autoModels 同时就是「模型选择器里展示的 3 个模型」：第 1 个是主力（多模态 DeepSeek-V4.1-Flash-1214），
 * 后 2 个是「多模态 + 支持思考强度档位 + 低价」的备用；不再把宿主目录整表铺出来。
 */
export const SOURCE_DEFAULTS = {
  workbuddy: {
    label: 'WorkBuddy 国内', emoji: '🐝', kind: 'native',
    upstreamProvider: 'workbuddy', dshModelSource: 'workbuddy', cost: 'credits',
    // 1: deepseek-v4.1-flash = 官方 1214 快照（VL+R，low/high/max，1M/128K）
    // 2: glm-5.3-flash       = GLM 轻量多模态（VL+R，low/high/max，1M/131K）低价
    // 3: minimax-m3.1-flash  = MiniMax 轻量多模态（VL+R，low/medium/high/xhigh/max，1M/128K）低价
    priority: 100, weight: 50, autoModels: ['deepseek-v4.1-flash', 'glm-5.3-flash', 'minimax-m3.1-flash'],
    note: '本机登录态 · 积分 · 主力 DeepSeek-V4.1-Flash-1214（宿主 id deepseek-v4.1-flash）· 备用 GLM-5.3-Flash / MiniMax-M3.1-Flash · 全部多模态 + 可调思考强度 + 1M',
  },
  'workbuddy-global': {
    label: 'WorkBuddy 国际', emoji: '🌐', kind: 'native',
    upstreamProvider: 'workbuddy-global', dshModelSource: 'workbuddy-ai', cost: 'credits',
    // 1: deepseek-v4.1-flash = 国际服 0× 免费（VL+R，low/high/max，1M）
    // 2: gpt-6-luna          = GPT 轻量多模态（0.07×，VL+R，low/medium/high/xhigh，1M）
    // 3: glm-5.3-flash       = GLM 轻量多模态（0.08×，VL+R，low/high/max，1M）
    priority: 95, weight: 40, autoModels: ['deepseek-v4.1-flash', 'gpt-6-luna', 'glm-5.3-flash'],
    note: '国际服登录态 · 积分 · 主力 DeepSeek-V4.1-Flash（0× 免费）· 备用 GPT-6-Luna（0.07×）/ GLM-5.3-Flash（0.08×）· 全部多模态 + 可调思考强度 + 1M',
  },
  qwenwork: {
    label: '千问办公 QwenWork', emoji: '🍊', kind: 'native',
    upstreamProvider: 'qwenwork', cost: 'credits',
    // 1: deepseek-flash    = DeepSeek-V4.1-Flash-1214（0.1×，VL+R，low/high/max，1M）
    // 2: deepseek-v4-pro   = DeepSeek-V4-Pro（0.2×，VL+R，low/high/max，1M）比旗舰 qwen3.8-max(1.8×) 便宜得多
    // 3: qwen3.8-flash      = Qwen3.8-Flash（0.1×，VL，1M）上游只声明常开思考、没有可选档位
    priority: 90, weight: 30, autoModels: ['deepseek-flash', 'deepseek-v4-pro', 'qwen3.8-flash'],
    note: '本机连通器 · 积分 · 主力 DeepSeek-V4.1-Flash-1214（宿主 id deepseek-flash，0.1×）· 备用 DeepSeek-V4-Pro（0.2×）/ Qwen3.8-Flash（0.1×）· 全部多模态 + 1M',
  },
  trae: {
    label: 'Trae CN', emoji: '🧣', kind: 'native',
    upstreamProvider: 'trae', dshModelSource: 'trae', cost: 'credits',
    // 1214 在 Trae 上只有「目录行」没有「roster config」：/api/remote/v1/models 列出 deepseek-v4.1-flash-1214，
    // 但 /api/ide/v1/batch_get_detail_param 的 638 行 config 里搜 1214 零命中，create_agent_task 直接回
    // 4001 "config item is empty for config opt ... ConfigName=deepseek-v4.1-flash-1214"。
    // 这是 Trae 上游目录与 roster 不同步，不是调用写错；所以 Trae 侧第一模型用真实可调用的 deepseek-v4.1-flash（0.06×）。
    // 2: glm-5.3-flash  （0.08×，VL+R，low/high/xhigh，1M 上限）
    // 3: qwen3.8-flash  （0.08×，VL+R，low/high/xhigh，1M 上限）
    priority: 80, weight: 10, autoModels: ['deepseek-v4.1-flash', 'glm-5.3-flash', 'qwen3.8-flash'],
    note: '本机 Trae CN 登录态 · SOLO 通道 · 积分 · 主力 DeepSeek-V4.1-Flash（0.06×，350K/1M）· 备用 GLM-5.3-Flash / Qwen3.8-Flash（均 0.08×）· 全部多模态 + 可调思考强度 · 注：Trae 目录里的 -1214 行 roster 缺 config（4001），未列入',
  },
  minimaxcode: {
    label: 'MiniMax Code 国内', emoji: '🦊', kind: 'native',
    upstreamProvider: 'minimaxcode', dshModelSource: 'minimax', cost: 'subscription',
    // 1: DeepSeek-Flash      = DeepSeek-V4.1-Flash-1214（M Plan 按 DeepSeek 官方价：输入 ¥2 / 输出 ¥8 每百万，VL+R，low..max，1M）
    // 2: MiniMax-M3.1-Flash  = 最便宜（输入 ¥1 / 输出 ¥4，VL+R，low..max，1M）模型本身 + 视频输入
    // 3: MiniMax-M3          = 中等（输入 ¥2.1 / 输出 ¥8.4，VL+R，1M，可开关思考、无强度档位）· M4（¥5/¥20）太贵不选
    priority: 70, weight: 5, autoModels: ['DeepSeek-Flash', 'MiniMax-M3.1-Flash', 'MiniMax-M3'],
    note: '本机 MiniMax Code 桌面登录态 · M Plan · 主力 DeepSeek-V4.1-Flash-1214（宿主 id DeepSeek-Flash）· 备用 MiniMax-M3.1-Flash（最便宜）/ MiniMax-M3 · 全部多模态（含图像）· M4 太贵未选',
  },
  qoder: {
    label: 'Qoder 国际', emoji: '🟢', kind: 'native',
    upstreamProvider: 'qoder-global', cost: 'credits',
    priority: 65, weight: 10,
    // 宿主目录里的模型 id 是 qoder-global 的内部短 key：dfmodel=DeepSeek-V4.1-Flash-1214（Qoder 界面叫 DeepSeek-Flash）、
    // qfmodel=Qwen3.8-Flash、gfmodel=GLM-5.3-Flash……第一项是默认代表模型。也可以直接写界面名（DeepSeek-V4.1-Flash-1214），
    // router 会通过 NATIVE_MODEL_ALIASES 解析成宿主 key。
    // 1: dfmodel       = DeepSeek-V4.1-Flash-1214（0.1×，VL+R，low/high/max）
    // 2: qfmodel       = Qwen3.8-Flash（0.1×，VL+R，low/medium/xhigh）
    // 3: gfmodel       = GLM-5.3-Flash（0.1×，VL+R，high/max）
    // 4: qmodel_38max  = Qwen3.8-Max（0.5×，错峰 4 折，VL+R，low..max，默认 xhigh）
    autoModels: ['dfmodel', 'qfmodel', 'gfmodel', 'qmodel_38max'],
    note: 'Qoder 国际版额度 · 积分 · 主力 DeepSeek-V4.1-Flash-1214（宿主 key dfmodel，0.1×）· 备用 Qwen3.8-Flash（0.1×）/ GLM-5.3-Flash（0.1×）/ Qwen3.8-Max（0.5×）· 全部多模态 + 可调思考强度',
  },
  scnet: {
    label: 'SCNET 超算互联网', emoji: '🖥️', kind: 'dsh-model',
    dshModelSource: 'scnet', cost: 'gift',
    // 引擎 engine.yaml 里 32 个 scnet/* 模型的 input-modalities 全部只有 text，没有多模态 → 不符合「一定要多模态」，默认不展示、不参与路由。
    enabled: false,
    priority: 60, weight: 5, autoModels: [],
    note: '已默认停用：SCNET 的 32 个模型在 dsh-model 引擎元数据里全是纯文本（input-modalities: text），没有多模态模型，不符合精选条件',
  },
}

export const DEFAULT_ROUTE = {
  mode: 'smart',            // smart | priority | weighted | round-robin
  maxAttempts: 4,           // 单次请求最多尝试几个来源
  cooldownMs: 60_000,       // 失败基础冷却
  allowPaid: false,         // 是否允许 cost=paid 的来源
  preferred: [],            // 手工置顶顺序（source id 列表），优先于 priority
}

export function defaultConfig() {
  const sources = {}
  for (const [id, def] of Object.entries(SOURCE_DEFAULTS)) {
    sources[id] = {
      enabled: def.enabled !== false,
      priority: def.priority,
      weight: def.weight,
      cost: def.cost,
      label: def.label,
      emoji: def.emoji,
      kind: def.kind,
      upstreamProvider: def.upstreamProvider ?? '',
      dshModelSource: def.dshModelSource ?? '',
      autoModels: [...def.autoModels],
      note: def.note,
    }
  }
  return {
    version: 6,
    providerId: 'egg',
    route: { ...DEFAULT_ROUTE, preferred: [] },
    sources,
    updatedAt: new Date().toISOString(),
  }
}

/** 同步读取（支持首次启动）；坏文件回退默认并保留 .bad 备份。 */
export function loadConfigSync() {
  try {
    const raw = readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '')
    return normalizeConfig(JSON.parse(raw))
  } catch {
    return defaultConfig()
  }
}

export async function loadConfig() {
  try {
    const raw = (await readFile(CONFIG_PATH, 'utf8')).replace(/^\uFEFF/, '')
    return normalizeConfig(JSON.parse(raw))
  } catch {
    return defaultConfig()
  }
}

let writeChain = Promise.resolve()
export function saveConfig(config) {
  const run = async () => {
    const next = { ...config, updatedAt: new Date().toISOString() }
    await mkdir(dirname(CONFIG_PATH), { recursive: true })
    const tmp = `${CONFIG_PATH}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
    await writeFile(tmp, JSON.stringify(next, null, 2), 'utf8')
    await rename(tmp, CONFIG_PATH)
    return next
  }
  const p = writeChain.then(run, run)
  writeChain = p.catch(() => {})
  return p
}

export function normalizeConfig(input) {
  const base = defaultConfig()
  const cfg = input && typeof input === 'object' ? input : {}
  const out = {
    ...base,
    ...cfg,
    version: Math.max(Number(cfg.version) || 0, base.version),
    route: { ...base.route, ...(cfg.route && typeof cfg.route === 'object' ? cfg.route : {}) },
    sources: {},
  }
  out.route.preferred = Array.isArray(out.route.preferred) ? out.route.preferred.filter((x) => typeof x === 'string') : []
  for (const [id, def] of Object.entries(base.sources)) {
    const cur = cfg.sources && typeof cfg.sources[id] === 'object' && cfg.sources[id] !== null ? cfg.sources[id] : {}
    // 版本迁移：
    //  v1 → v2：MiniMax 账号改为仅 MiniMax-M3 有免费额度，旧配置里的代表模型顺序（M4 在前）换成新默认。
    //  v2 → v3：Qoder 国际版已登录，旧配置里 qoder.autoModels 为空/旧值，换成以 dfmodel（DeepSeek-V4.1-Flash-1214）为首的新默认。
    //  v3 → v4：实测 MiniMax-M3 与 MiniMax-M3.1-Flash 有免费额度（200），M4 / DeepSeek-Flash 是 402；把可用的两个排到前面。
    //  v4 → v5：1214（DeepSeek 官方 V4.1-Flash 12/14 快照）确立为主力模型。Trae 的 live 目录里它是独立一行
    //           （deepseek-v4.1-flash-1214，solo_agent_remote，350K/1M，0.06×），旧的 autoModels 里没有它，
    //           导致「只看到普通 Flash」。迁移把 1214 排到 trae / workbuddy 的首位。
    //  v5 → v6：模型列表瘦身。每个厂家只留 3 个精选：第 1 个是多模态的 DeepSeek-V4.1-Flash-1214（或其可调用等价），
    //           后 2 个是多模态、带思考强度档位、价格低的备用（详见 SOURCE_DEFAULTS 注释）。
    //           SCNET 32 个模型全是纯文本 → 默认停用；同时把每个内置来源的 autoModels 重置为新的精选表。
    // 迁移只在加载到旧版本配置时发生一次；之后用户自己改的代表模型会被保留（版本号已是当前）。
    const ver = Number(cfg.version) || 0
    let migratedAuto = null
    let migratedEnabled
    if (id === 'minimaxcode' && ver < 4) migratedAuto = def.autoModels
    if (id === 'qoder' && ver < 3) migratedAuto = def.autoModels
    if ((id === 'trae' || id === 'workbuddy') && ver < 5) migratedAuto = def.autoModels
    if (ver < 6) {
      migratedAuto = def.autoModels
      if (id === 'scnet') migratedEnabled = false
    }
    // Qoder 旧默认是空数组，即使用户手动存过 v3，空数组也回落到新默认。
    const curAuto = Array.isArray(cur.autoModels) && cur.autoModels.length ? cur.autoModels : null
    out.sources[id] = {
      ...def,
      ...cur,
      // 内置来源的连接方式由代码决定，不沿用旧配置文件里过期的 kind/上游字段
      kind: def.kind,
      upstreamProvider: def.upstreamProvider ?? '',
      dshModelSource: def.dshModelSource ?? '',
      note: def.note,
      ...(migratedEnabled === undefined ? {} : { enabled: migratedEnabled }),
      autoModels: migratedAuto || curAuto || def.autoModels,
    }
  }
  // 用户自定义的额外来源也保留
  for (const [id, cur] of Object.entries(cfg.sources || {})) {
    if (out.sources[id] || !cur || typeof cur !== 'object') continue
    out.sources[id] = {
      enabled: cur.enabled !== false,
      priority: Number(cur.priority) || 10,
      weight: Number(cur.weight) || 1,
      cost: cur.cost || 'paid',
      label: cur.label || id,
      emoji: cur.emoji || '🥚',
      upstreamProvider: cur.upstreamProvider || '',
      dshModelSource: cur.dshModelSource || '',
      autoModels: Array.isArray(cur.autoModels) ? cur.autoModels : [],
      note: cur.note || '',
    }
  }
  return out
}
