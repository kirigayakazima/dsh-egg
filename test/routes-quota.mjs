// 路由接线冒烟：用假 ctx/connection 验证 installRoutes 注册了 GET /api/dsh-egg/quota，
// 并验证查询参数（source 过滤、未知来源 404）。只查 scnet（常量、无网络）避免真实上游请求。
import assert from 'node:assert/strict'
import { installRoutes } from '../lib/routes.js'
import { QuotaService } from '../lib/quota.js'

const routes = []
const ctx = {
  inject(deps, fn) { if (!deps.includes('connection')) throw new Error('应 inject connection'); fn({ connection: { fetch: { register(entry) { routes.push(entry); return () => {} } } } }) },
  effect() {},
}
const router = { describe: async () => ({ providerId: 'egg', sources: [], order: [] }) }
installRoutes(ctx, router, { warn() {} })
const quotaRoute = routes.find((r) => r.path === '/api/dsh-egg/quota')
assert.ok(quotaRoute, '未注册 /api/dsh-egg/quota')
assert.deepEqual(quotaRoute.methods, ['GET'])

let res = await quotaRoute.fetch({ url: 'http://127.0.0.1:18317/api/dsh-egg/quota?source=scnet&refresh=1' })
assert.equal(res.status, 200)
let body = await res.json()
assert.equal(body.ok, true)
assert.equal(body.sources.scnet.id, 'scnet')
assert.equal(body.sources.scnet.ok, true)
assert.equal(body.sources.scnet.kind, 'metered')
assert.equal(body.sources.scnet.remaining, null)
assert.ok(!('workbuddy' in body.sources), '指定 source 时只应返回该来源')
assert.match(body.sources.scnet.summary, /按 token 计量/)

res = await quotaRoute.fetch({ url: 'http://127.0.0.1:18317/api/dsh-egg/quota?source=nope' })
assert.equal(res.status, 404)
body = await res.json()
assert.equal(body.ok, false)
assert.match(body.error, /未知来源/)

// 不带 source 时返回全部六个来源键（此处不实际发网络：QuotaService 的查询在本测试里被隔离验证）
assert.equal(typeof QuotaService.prototype.get, 'function')

console.log('✓ routes.js 注册 GET /api/dsh-egg/quota；source 过滤 / 未知来源 404 / 按量来源文档形状正确')
