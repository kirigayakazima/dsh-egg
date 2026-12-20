// 额度读数单元测试：纯解析函数（样例响应，不碰网络）+ QuotaService 缓存/隔离语义。
import assert from 'node:assert/strict'
import {
  parseWorkBuddyCredits, normalizeQwenAccounts, parseTraeUsage, parseMiniMaxMembership, parseQoderUsage, QuotaService, fmtAmount, fmtDateTime, redact,
} from '../lib/quota.js'

// 1) WorkBuddy：过滤非积分单位、过期的一次性包不计、月包按 CapacityType=4、Precise 字段优先
{
  const env = {
    code: 0, msg: 'OK',
    data: { Response: { Data: { TotalCount: 5, Accounts: [
      { PackageName: '拉新权益包', CapacityType: 1, CapacityUnit: 'credits', CapacitySize: 1500, CapacityRemain: 0, CapacityRemainPrecise: '1419.40000045', ExpiredTime: '2099-01-01 00:00:00' },
      { PackageName: '已过期包', CapacityType: 1, CapacityUnit: 'credits', CapacitySize: 300, CapacityRemain: 300, CapacityRemainPrecise: '300', ExpiredTime: '2020-01-01 00:00:00' },
      { PackageName: '体验版月包', CapacityType: 4, CapacityUnit: 'credits', CycleCapacitySize: 500, CycleCapacityRemain: 250, CycleCapacityRemainPrecise: '250', CycleEndTime: '2099-12-31 23:59:59' },
      { PackageName: '非积分资源点', CapacityType: 1, CapacityUnit: 'resource_points', CapacitySize: 999, CapacityRemain: 999 },
      { PackageName: '空包', CapacityType: 1, CapacityUnit: 'credits', CapacitySize: 100, CapacityRemain: 0, CapacityRemainPrecise: '0', ExpiredTime: '2099-01-01 00:00:00' },
    ] } } },
  }
  const r = parseWorkBuddyCredits(env)
  assert.equal(r.remaining, 1669.4) // 1419.4 + 250
  assert.equal(r.unit, '积分')
  assert.equal(r.kind, 'credits')
  assert.equal(r.parts.find((p) => p.name === '体验版月包').monthly, true)
  assert.ok(!r.parts.some((p) => p.name === '已过期包' || p.name === '非积分资源点'))
  assert.ok(r.nearestExpiryMs > Date.now())
  assert.throws(() => parseWorkBuddyCredits({ code: 6004, msg: 'quota exceeded' }), /业务码 6004/)
  console.log('✓ WorkBuddy 积分包解析')
}

// 2) 千问办公：读连接器账号簿缓存
{
  const r = normalizeQwenAccounts({ accounts: [{ plan: '个人基础版', balance: '475.70', quota: { remaining: 475.6952, exceeded: false }, renewsAt: 1800287169000, syncedAt: 1797680104216 }] })
  assert.equal(r.remaining, 475.7)
  assert.equal(r.plan, '个人基础版')
  assert.equal(r.cached, true)
  assert.throws(() => normalizeQwenAccounts({ accounts: [] }), /尚未同步/)
  console.log('✓ 千问办公账号簿解析')
}

// 3) Trae：套餐包 limit - consumed；工作积分单列；无包时退回 total_balance
{
  const payload = {
    is_credits_billing: true,
    usage_summary: { total_amount: 1800, consumed_amount: 0.2 },
    total_balance: 1799.8, total_quota: 1800,
    user_entitlement_pack_list: [
      { display_desc: '新用户福利', entitlement_base_info: { available_endpoint: 0, end_time: 1893456000, quota: { credits_limit: 1000 } }, usage: {} },
      { display_desc: '每月登录赠送', entitlement_base_info: { available_endpoint: 0, end_time: 1893456000, quota: { credits_limit: 500 } }, usage: { credits_amount: 0.1996 } },
      { display_desc: '工作奖励', entitlement_base_info: { available_endpoint: 1, end_time: 1893456000, quota: { credits_limit: 80 } }, usage: { credits_amount: 30 } },
    ],
  }
  const r = parseTraeUsage(payload)
  assert.equal(r.remaining, 1499.8004) // 1000 + 499.8004（通用积分；工作积分单列不混入）
  assert.equal(r.workRemaining, 50)
  assert.equal(r.total, 1800)
  const fallback = parseTraeUsage({ total_balance: 12.5, usage_summary: { total_amount: 20, consumed_amount: 7.5 }, user_entitlement_pack_list: [] })
  assert.equal(fallback.remaining, 12.5)
  assert.throws(() => parseTraeUsage({ user_entitlement_pack_list: [] }), /没有可读的积分余额/)
  console.log('✓ Trae CN 积分包解析')
}

// 4) MiniMax：优先 op_credit_summary，退回 opcredit_balance / total_remains_credit
{
  const r = parseMiniMaxMembership({ base_resp: { status_code: 0 }, op_credit_summary: { total_remaining_amount: 1199.835, purchased_remaining_amount: 0, free_remaining_amount: 1199.835 }, opcredit_balance: 0 })
  assert.equal(r.remaining, 1199.835)
  assert.equal(r.free, 1199.835)
  assert.equal(r.purchased, 0)
  const flat = parseMiniMaxMembership({ total_remains_credit: 42 })
  assert.equal(flat.remaining, 42)
  const mixed = parseMiniMaxMembership({ op_credit_summary: { total_remaining_amount: 300, purchased_remaining_amount: 100 } })
  assert.equal(mixed.free, 200)
  assert.throws(() => parseMiniMaxMembership({ base_resp: { status_code: 1004, status_msg: 'invalid token' } }), /业务码 1004/)
  console.log('✓ MiniMax Code 会员积分解析')
}

// 5) Qoder：套餐额度 + 加赠额度；试用版套餐名
{
  const r = parseQoderUsage({ userType: 'personal_professional_trial', expiresAt: 1798877432499, isQuotaExceeded: false, userQuota: { total: 300, used: 11, remaining: 289 }, addOnQuota: { total: 100, used: 0, remaining: 100 } })
  assert.equal(r.remaining, 389)
  assert.equal(r.total, 400)
  assert.equal(r.plan, 'Pro 试用')
  assert.equal(r.trial, true)
  assert.equal(r.parts.length, 2)
  assert.throws(() => parseQoderUsage({}), /没有积分字段/)
  console.log('✓ Qoder 国际用量解析')
}

// 6) 格式化 / 脱敏
{
  assert.equal(fmtAmount(1199.835), '1,199.84')
  assert.equal(fmtDateTime(0), '')
  const masked = redact('Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl mmoat_abcdefghijklmnopqrstuvwxyz sk-1234567890abcdef')
  assert.ok(!/abcdefghijklmnopqrstuvwxyz0123456789|mmoat_abc|sk-1234|c2lnbmF0dXJl/.test(masked), masked)
  console.log('✓ 数值格式化与错误脱敏')
}

// 7) QuotaService：并行、单项失败不连累其它、失败保留上次读数、缓存命中不再查
{
  let wbCalls = 0, traeCalls = 0
  let traeDown = false
  const svc = new QuotaService({
    ttlMs: 60000,
    queries: {
      workbuddy: async () => { wbCalls++; return { kind: 'credits', unit: '积分', remaining: 100, total: 500, summary: 'ok' } },
      trae: async () => { traeCalls++; if (traeDown) throw new Error('Trae HTTP 401'); return { kind: 'credits', unit: '积分', remaining: 50, total: 100 } },
    },
  })
  const a = await svc.get({ refresh: true })
  assert.equal(a.ok, true)
  assert.equal(a.sources.workbuddy.remaining, 100)
  assert.equal(a.sources.trae.ok, true)
  assert.equal(wbCalls, 1)
  const b = await svc.get({})
  assert.equal(wbCalls, 1) // 命中缓存
  assert.equal(b.sources.workbuddy.at, a.sources.workbuddy.at)
  traeDown = true
  const c = await svc.get({ refresh: true })
  assert.equal(c.sources.workbuddy.ok, true)
  assert.equal(c.sources.trae.ok, false)
  assert.equal(c.sources.trae.error, 'Trae HTTP 401')
  assert.equal(c.sources.trae.previous.remaining, 50) // 上次成功读数保留
  assert.equal(c.sources.trae.previous.stale, true)
  assert.equal(wbCalls, 2)
  const unknown = await svc.get({ id: 'nope' })
  assert.equal(unknown.ok, false)
  console.log('✓ QuotaService 缓存 / 隔离 / 上次读数')
}

console.log('ALL QUOTA TESTS PASSED')
