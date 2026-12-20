// dsh-egg HTTP 控制面：注册 /api/dsh-egg/* 到 DSH 的 connection.fetch.register。
import { randomUUID } from 'node:crypto'
import { SOURCE_DEFAULTS, normalizeConfig } from './config.js'
import { engineModels } from './engine.js'
import { QuotaService } from './quota.js'

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

export function installRoutes(ctx, router, logger) {
  const loggerSafe = logger || ctx.logger || console
  // 额度读数服务：六来源只读查询 + 60s 缓存；进程内单例，随宿主生命周期存在。
  const quota = new QuotaService({ logger: loggerSafe })
  let installed = false
  const setup = (cctx) => {
    if (installed) return
    installed = true
    const register = cctx.connection?.fetch?.register
    if (typeof register !== 'function') { loggerSafe.warn?.('dsh-egg: connection.fetch.register 不可用，API 路由未注册'); return }
    const disposers = []
    const add = (path, methods, handler) => {
      try {
        disposers.push(register({ path, methods, requestBody: 'buffered', fetch: handler }))
      } catch (e) { loggerSafe.warn?.(`dsh-egg: 路由 ${path} 注册失败：${e?.message || e}`) }
    }
    const readBody = async (request) => { try { return await request.json() } catch { return {} } }
    // 单个路由抛错时不再让宿主 webserver 回一个空体 HTTP 400：统一包成 JSON 500，界面能看到原因。
    const safe = (fn) => async (request) => {
      try { return await fn(request) } catch (e) {
        const detail = String((e && e.stack) || e || 'unknown error').slice(0, 1800)
        try { loggerSafe.warn?.(`dsh-egg: 路由 ${new URL(request.url).pathname} 失败：${detail.slice(0, 400)}`) } catch {}
        return json(500, { ok: false, error: detail })
      }
    }
    const originalAdd = add
    const addRoute = (path, methods, handler) => originalAdd(path, methods, safe(handler))

    addRoute('/api/dsh-egg/status', ['GET'], async () => json(200, await router.describe()))

    // 各来源剩余额度：GET /api/dsh-egg/quota?refresh=1&source=<id>
    // 不触发模型调用、不写任何登录态；每项独立成败，失败项带上次成功读数（previous.stale=true）。
    addRoute('/api/dsh-egg/quota', ['GET'], async (request) => {
      const url = new URL(request.url, 'http://127.0.0.1')
      const refresh = ['1', 'true', 'yes'].includes(String(url.searchParams.get('refresh') || '').toLowerCase())
      const source = url.searchParams.get('source') || ''
      const out = await quota.get({ id: source || undefined, refresh })
      return json(out.ok ? 200 : 404, out)
    })

    addRoute('/api/dsh-egg/config', ['POST'], async (request) => {
      const body = await readBody(request)
      const cfg = await router.config()
      const next = normalizeConfig({ ...cfg, ...body, route: { ...cfg.route, ...(body.route || {}) }, sources: { ...cfg.sources, ...(body.sources || {}) } })
      await router.reloadConfig(next)
      return json(200, await router.describe())
    })

    addRoute('/api/dsh-egg/source', ['POST'], async (request) => {
      const body = await readBody(request)
      const id = String(body.id || '')
      const cfg = await router.config()
      if (!cfg.sources[id]) return json(404, { ok: false, error: `未知来源 ${id}` })
      const patch = {}
      for (const k of ['enabled', 'priority', 'weight']) if (k in body) patch[k] = body[k]
      if ('enabled' in body) patch.enabled = body.enabled !== false
      if ('priority' in body) patch.priority = Math.max(-100, Math.min(1000, Number(body.priority) || 0))
      if ('weight' in body) patch.weight = Math.max(1, Math.min(1000, Number(body.weight) || 1))
      if ('autoModel' in body && typeof body.autoModel === 'string' && body.autoModel.trim()) {
        patch.autoModels = [body.autoModel.trim(), ...(cfg.sources[id].autoModels || []).filter((m) => m !== body.autoModel.trim())]
      }
      if (body.resetHealth) router.resetHealth(id)
      cfg.sources[id] = { ...cfg.sources[id], ...patch }
      await router.reloadConfig(cfg)
      return json(200, { ok: true, status: await router.describe() })
    })

    addRoute('/api/dsh-egg/route', ['POST'], async (request) => {
      const body = await readBody(request)
      const cfg = await router.config()
      const r = { ...cfg.route }
      if (typeof body.mode === 'string' && ['smart', 'priority', 'weighted', 'round-robin'].includes(body.mode)) r.mode = body.mode
      if ('maxAttempts' in body) r.maxAttempts = Math.max(1, Math.min(8, Number(body.maxAttempts) || 4))
      if ('cooldownMs' in body) r.cooldownMs = Math.max(5000, Math.min(3_600_000, Number(body.cooldownMs) || 60_000))
      if ('allowPaid' in body) r.allowPaid = body.allowPaid === true
      if (Array.isArray(body.preferred)) r.preferred = body.preferred.filter((x) => typeof x === 'string')
      if (body.resetHealth) router.resetHealth()
      cfg.route = r
      await router.reloadConfig(cfg)
      return json(200, { ok: true, status: await router.describe() })
    })

    addRoute('/api/dsh-egg/health-reset', ['POST'], async (request) => {
      const body = await readBody(request)
      router.resetHealth(body.id ? String(body.id) : null)
      return json(200, { ok: true, status: await router.describe() })
    })

    // 手动/定时签到：委托给已安装的 dsh-model 守护进程；失败不影响其它来源
    addRoute('/api/dsh-egg/checkin', ['POST'], async () => {
      const out = []
      const home = process.env.DSH_MODEL_HOME || `${process.env.DSH_HOME || ''}\\dsh-model`
      try {
        const fs = await import('node:fs/promises')
        const path = await import('node:path')
        const os = await import('node:os')
        const base = process.env.DSH_MODEL_HOME || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'dsh-model')
        const bridge = JSON.parse(await fs.readFile(path.join(base, 'bridge.json'), 'utf8'))
        if (bridge.port && bridge.secret) {
          const r = await fetch(`http://127.0.0.1:${bridge.port}/control/checkin`, { method: 'POST', headers: { Authorization: `Bearer ${bridge.secret}`, 'Content-Type': 'application/json' }, body: '{}' })
          const t = await r.text()
          out.push({ source: 'dsh-model', http: r.status, body: t.slice(0, 500) })
        }
      } catch (e) { out.push({ source: 'dsh-model', error: String(e?.message || e).slice(0, 200) }) }
      return json(200, { ok: true, results: out })
    })

    addRoute('/api/dsh-egg/probe', ['POST'], async (request) => {
      const body = await readBody(request)
      const source = String(body.source || 'auto')
      const model = String(body.model || source)
      const wantText = typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt.trim() : '只回复两个字：收到。不要调用任何工具。'
      const options = {
        provider: router.providerId, model,
        messages: [{ role: 'user', content: [{ type: 'text', text: wantText }] }],
        maxTokens: Number(body.maxTokens) || 512,
      }
      const t0 = Date.now()
      let text = '', reasoning = '', toolCalls = 0, usage = null, finish = null
      try {
        for await (const chunk of router.stream(options)) {
          if (chunk.type === 'text-delta') text += chunk.text
          else if (chunk.type === 'reasoning-delta') reasoning += chunk.text
          else if (chunk.type === 'tool-call-delta') toolCalls++
          else if (chunk.type === 'usage') usage = chunk.usage
          else if (chunk.type === 'finish') finish = chunk.reason?.kind
        }
        return json(200, { ok: finish === 'stop' || finish === 'tool-calls' || finish === 'length', elapsedMs: Date.now() - t0, model, source, text: text.slice(0, 600), reasoning: reasoning.slice(0, 200), toolCalls, usage, finish, decision: router.lastDecision })
      } catch (e) {
        return json(200, { ok: false, elapsedMs: Date.now() - t0, model, error: String(e?.message || e).slice(0, 600), decision: router.lastDecision })
      }
    })

    addRoute('/api/dsh-egg/engine/models', ['GET'], async () => {
      try { const list = await engineModels(); return json(200, { ok: true, count: list.length, models: list }) } catch (e) { return json(200, { ok: false, error: String(e?.message || e).slice(0, 300) }) }
    })

    // 诊断用：不触碰模型路由，只回显宿主给到的上下文形状（布尔/键名，不含任何凭据）。
    addRoute('/api/dsh-egg/diag', ['GET'], async () => json(200, {
      ok: true,
      uptimeSec: Math.round(process.uptime()),
      pid: process.pid,
      hasLlm: !!ctx.llm,
      llmKeys: ctx.llm ? Object.keys(ctx.llm).slice(0, 30) : [],
      providerCount: ctx.llm && typeof ctx.llm.listProviders === 'function' ? ctx.llm.listProviders().length : -1,
      cwd: process.cwd(),
    }))

    try { ctx.effect?.(() => () => { for (const d of disposers.reverse()) { try { d?.() } catch {} } }) } catch {}
  }
  try {
    if (typeof ctx.inject === 'function') ctx.inject(['connection'], setup)
  } catch (e) { loggerSafe.warn?.(`dsh-egg: 路由安装失败 ${e?.message || e}`) }
}
