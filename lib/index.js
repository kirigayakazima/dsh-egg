// dsh-egg —— 免费鸡蛋聚合插件宿主入口。
// 注册 DSH LLM provider "egg"：一个模型 "auto" 动态分发到 WorkBuddy / 千问办公 / Trae CN / MiniMax Code / SCNET …
import { EggRouter } from './router.js'
import { installRoutes } from './routes.js'
import { loadConfig } from './config.js'

export const name = 'dsh-egg'
export const inject = ['llm']

export const EGG_PROVIDER_ID = 'egg'

/** 供测试/嵌入：构造 router（不注册）。 */
export function createEggRouter(ctx, opts = {}) {
  return new EggRouter({ ctx, providerId: opts.providerId || EGG_PROVIDER_ID, logger: opts.logger })
}

export function apply(ctx, config = {}) {
  const logger = ctx.logger || console
  const providerId = (config && typeof config.providerId === 'string' && config.providerId.trim()) || EGG_PROVIDER_ID
  const router = new EggRouter({ ctx, providerId, logger })
  let registered = false
  try {
    if (!ctx.llm || typeof ctx.llm.registerAdapter !== 'function') {
      logger.error?.('[dsh-egg] llm 服务不可用，无法注册 provider')
      return
    }
    ctx.llm.registerAdapter([providerId], router)
    registered = true
    logger.info?.(`[dsh-egg] 已注册 provider "${providerId}"（🥚 免费鸡蛋聚合路由）`)
  } catch (e) {
    logger.error?.(`[dsh-egg] provider "${providerId}" 注册失败：${e?.message || e}`)
  }
  installRoutes(ctx, router, logger)
  // 让宿主刷新模型目录（异步、无阻塞）
  Promise.resolve().then(async () => {
    try {
      await loadConfig()
      await router.capabilities(true)
      ctx.emit?.('llm/models-updated', providerId)
      ctx.emit?.('llm/adapters-updated', providerId)
    } catch (e) { logger.warn?.(`[dsh-egg] 初始化模型目录失败：${e?.message || e}`) }
  }).catch(() => {})
  return { ready: Promise.resolve({ version: '0.1.0', registered }) }
}

export default { name, inject, apply }
